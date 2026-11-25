/* Rackwalk hall-renderer spike - settings, controls, frame loop, benchmark runner and report.
 * Throwaway feasibility code, not product code. */
(function () {
  'use strict';
  var RW = window.RW, C = RW.C;
  function $(id) { return document.getElementById(id); }
  function setState(s) { document.body.setAttribute('data-state', s); }

  // ------------------------------------------------------------------ settings (every one settable by query parameter)
  var q = new URLSearchParams(location.search);
  function isOff(v) { v = String(v).toLowerCase(); return v === '0' || v === 'false' || v === 'off' || v === 'no' || v === 'none'; }
  function qb(name, def) { return q.has(name) ? !isOff(q.get(name)) : def; }
  function qn(name, def, lo, hi) {
    if (!q.has(name)) return def;
    var v = parseFloat(q.get(name));
    return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def;
  }
  var S = {
    scale: qn('scale', 1, 0.01, 4), seed: Math.round(qn('seed', 1337, 0, 2147483647)),
    duration: qn('duration', 60, 1, 3600), auto: qb('auto', false),
    cables: true, ribbons: true, components: true, labels: true, blink: true, cull: true,
    reduced: qb('reduced', false), dist: 10,
    fixedres: qb('fixedres', false), aa: qb('aa', true), sync: qb('sync', false), hud: qb('hud', true),
    gpu: ({ low: 'low-power', 'low-power': 'low-power', high: 'high-performance', 'high-performance': 'high-performance' })[(q.get('gpu') || '').toLowerCase()] || 'default'
  };
  if (S.reduced) { S.ribbons = false; S.dist = 5; S.labels = false; }       // preset first, explicit parameters override it
  if (q.has('cables')) {
    var cv = q.get('cables').toLowerCase();
    if (cv === 'lines' || cv === 'line') { S.cables = true; S.ribbons = false; }
    else if (cv === 'ribbons' || cv === 'ribbon' || cv === 'tubes') { S.cables = true; S.ribbons = true; }
    else S.cables = !isOff(cv);
  }
  if (q.has('cablestyle')) S.ribbons = q.get('cablestyle').toLowerCase().indexOf('line') !== 0;
  S.components = qb('components', S.components);
  S.labels = qb('labels', S.labels);
  S.blink = qb('blink', S.blink);
  S.cull = qb('cull', S.cull);
  S.dist = Math.round(qn('dist', S.dist, 5, 40));

  function settingsQuery(extra) {
    var o = {
      scale: S.scale, seed: S.seed, duration: S.duration, cables: S.cables ? (S.ribbons ? 'ribbons' : 'lines') : 'off',
      cablestyle: S.ribbons ? 'ribbons' : 'lines', components: S.components ? 1 : 0, labels: S.labels ? 1 : 0,
      blink: S.blink ? 1 : 0, cull: S.cull ? 1 : 0, dist: S.dist, fixedres: S.fixedres ? 1 : 0, aa: S.aa ? 1 : 0,
      sync: S.sync ? 1 : 0, reduced: S.reduced ? 1 : 0, hud: S.hud ? 1 : 0, gpu: S.gpu === 'default' ? 'default' : S.gpu
    }, k, parts = [];
    if (extra) for (k in extra) o[k] = extra[k];
    for (k in o) parts.push(k + '=' + encodeURIComponent(o[k]));
    return '?' + parts.join('&');
  }

  // ------------------------------------------------------------------ WebGL 2 context
  var canvas = $('gl');
  var gl = null;
  try {
    gl = canvas.getContext('webgl2', { antialias: S.aa, alpha: false, depth: true, stencil: false, powerPreference: S.gpu,
      preserveDrawingBuffer: false, failIfMajorPerformanceCaveat: false });
  } catch (e) { gl = null; }
  if (!gl) {
    RW.fail('WebGL 2 context could not be created. This spike needs WebGL 2 (Chrome or Edge with hardware acceleration enabled).');
    $('stats').textContent = 'no WebGL 2';
    return;
  }
  canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); RW.fail('WebGL context lost.'); });
  var dbg = gl.getExtension('WEBGL_debug_renderer_info');
  var gpuStr = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER)) + ' (WEBGL_debug_renderer_info unavailable)';
  var gpuVendor = dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)) : String(gl.getParameter(gl.VENDOR));
  var softwareGpu = /swiftshader|llvmpipe|software|basic render|warp|softpipe/i.test(gpuStr);
  var headless = /Headless/i.test(navigator.userAgent) || navigator.webdriver === true;

  // ------------------------------------------------------------------ build everything (synchronous, timed)
  var timing = { scriptStartMs: performance.now() };
  var scene = RW.generateScene(S.scale, S.seed);
  timing.sceneMs = performance.now() - timing.scriptStartMs;
  var tR = performance.now();
  var R = RW.createRenderer(gl, scene, timing);
  if (!R) { setState('error'); $('stats').textContent = 'renderer setup failed'; return; }
  timing.rendererTotalMs = performance.now() - tR;
  timing.buildDoneMs = performance.now();
  var path = RW.buildPath(scene);

  // ------------------------------------------------------------------ camera
  var SPEED = 1.5, FOVY = 60 * Math.PI / 180, NEAR = 0.12, FAR = 170;
  var cam = { x: 0, y: C.EYE, z: 0, yaw: 0, pitch: 0, near: NEAR, vw: 1, vh: 1,
              view: new Float32Array(16), proj: new Float32Array(16), vp: new Float32Array(16) };
  RW.pathCamera(path, 0, SPEED, cam);
  cam.yaw = Math.PI / 2; cam.pitch = 0;

  function updateCamera() {
    var cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch), cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    var fx = cp * sy, fy = sp, fz = cp * cy;             // forward
    var rx = -cy, rz = sy;                               // right (horizontal)
    var ux = -sy * sp, uy = cp, uz = -cy * sp;           // up
    var v = cam.view, p = cam.proj, m = cam.vp, px = cam.x, py = cam.y, pz = cam.z;
    v[0] = rx; v[1] = ux; v[2] = -fx; v[3] = 0;
    v[4] = 0; v[5] = uy; v[6] = -fy; v[7] = 0;
    v[8] = rz; v[9] = uz; v[10] = -fz; v[11] = 0;
    v[12] = -(rx * px + rz * pz); v[13] = -(ux * px + uy * py + uz * pz); v[14] = fx * px + fy * py + fz * pz; v[15] = 1;
    var f = 1 / Math.tan(FOVY / 2), nf = 1 / (NEAR - FAR), aspect = cam.vw / cam.vh;
    p[0] = f / aspect; p[1] = 0; p[2] = 0; p[3] = 0;
    p[4] = 0; p[5] = f; p[6] = 0; p[7] = 0;
    p[8] = 0; p[9] = 0; p[10] = (FAR + NEAR) * nf; p[11] = -1;
    p[12] = 0; p[13] = 0; p[14] = 2 * FAR * NEAR * nf; p[15] = 0;
    for (var c = 0; c < 4; c++) {
      var b0 = v[c * 4], b1 = v[c * 4 + 1], b2 = v[c * 4 + 2], b3 = v[c * 4 + 3];
      m[c * 4] = p[0] * b0 + p[4] * b1 + p[8] * b2 + p[12] * b3;
      m[c * 4 + 1] = p[1] * b0 + p[5] * b1 + p[9] * b2 + p[13] * b3;
      m[c * 4 + 2] = p[2] * b0 + p[6] * b1 + p[10] * b2 + p[14] * b3;
      m[c * 4 + 3] = p[3] * b0 + p[7] * b1 + p[11] * b2 + p[15] * b3;
    }
  }

  function blocked(x, z) {     // outside the hall, or inside a row of racks (camera radius 0.25 m)
    if (x < 0.35 || x > scene.hallW - 0.35 || z < 0.35 || z > scene.hallD - 0.35) return true;
    for (var k = 0; k < scene.nRows; k++) {
      if (x > scene.rowX0[k] - 0.3 && x < scene.rowX1[k] + 0.3 && z > scene.rowZ[k] - 0.85 && z < scene.rowZ[k] + 0.85) return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ canvas size
  function resize() {
    var dpr = window.devicePixelRatio || 1, w, h;
    if (S.fixedres) {
      w = 1920; h = 1080;
      var s = Math.min(window.innerWidth / w, window.innerHeight / h);
      canvas.style.width = (w * s) + 'px'; canvas.style.height = (h * s) + 'px';
      canvas.style.left = ((window.innerWidth - w * s) / 2) + 'px'; canvas.style.top = ((window.innerHeight - h * s) / 2) + 'px';
    } else {
      canvas.style.width = '100vw'; canvas.style.height = '100vh'; canvas.style.left = '0'; canvas.style.top = '0';
      w = Math.max(1, Math.round(window.innerWidth * dpr)); h = Math.max(1, Math.round(window.innerHeight * dpr));
    }
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    cam.vw = gl.drawingBufferWidth; cam.vh = gl.drawingBufferHeight;
  }
  window.addEventListener('resize', resize);
  resize();

  // Run the once-per-frame camera and culling math a few thousand times now (about a millisecond) so the
  // JIT has optimised it before the first frame; unoptimised code boxes every intermediate double.
  var tW = performance.now();
  for (var w = 0; w < 4000; w++) { RW.pathCamera(path, w * 0.02, SPEED, cam); updateCamera(); R.warm(cam); }
  RW.pathCamera(path, 0, SPEED, cam);
  cam.yaw = Math.PI / 2; cam.pitch = 0;
  timing.jitWarmMs = performance.now() - tW;

  // ------------------------------------------------------------------ controls
  var ui = { cables: $('cCables'), ribbons: $('cRibbons'), components: $('cComponents'), labels: $('cLabels'), blink: $('cBlink'),
             cull: $('cCull'), reduced: $('cReduced'), fixedres: $('cFixed'), sync: $('cSync'), aa: $('cAA'), dist: $('rDist') };
  var savedDetail = null;
  function syncUI() {
    ui.cables.checked = S.cables; ui.ribbons.checked = S.ribbons; ui.components.checked = S.components; ui.labels.checked = S.labels;
    ui.blink.checked = S.blink; ui.cull.checked = S.cull; ui.reduced.checked = S.reduced; ui.fixedres.checked = S.fixedres;
    ui.sync.checked = S.sync; ui.aa.checked = S.aa; ui.dist.value = S.dist; $('distVal').textContent = S.dist;
    $('btnBench').textContent = bench.state === 'idle' || bench.state === 'done' ? 'Run ' + S.duration + ' s benchmark (G)' : 'Abort benchmark (Esc)';
    document.body.classList.toggle('nohud', !S.hud);
  }
  function setReduced(on) {
    if (on) { savedDetail = { ribbons: S.ribbons, dist: S.dist, labels: S.labels }; S.ribbons = false; S.dist = 5; S.labels = false; }
    else if (savedDetail) { S.ribbons = savedDetail.ribbons; S.dist = savedDetail.dist; S.labels = savedDetail.labels; }
    else { S.ribbons = true; S.dist = 10; S.labels = true; }
    S.reduced = on;
  }
  function toggle(key) {
    if (benchBusy()) return;                 // settings are frozen while a benchmark runs
    if (key === 'reduced') setReduced(!S.reduced);
    else if (key === 'aa') { location.search = settingsQuery({ aa: S.aa ? 0 : 1 }); return; }
    else S[key] = !S[key];
    if (key === 'fixedres') resize();
    syncUI();
  }
  function setDist(v) { if (benchBusy()) return; S.dist = Math.min(40, Math.max(5, Math.round(v))); syncUI(); }
  ['cables', 'ribbons', 'components', 'labels', 'blink', 'cull', 'reduced', 'fixedres', 'sync', 'aa'].forEach(function (key) {
    ui[key].addEventListener('change', function () { toggle(key); ui[key].blur(); });
  });
  ui.dist.addEventListener('input', function () { setDist(parseFloat(ui.dist.value)); });
  ui.dist.addEventListener('change', function () { ui.dist.blur(); });
  $('btnBench').addEventListener('click', function () { if (benchBusy()) abortBench(); else startBench(); $('btnBench').blur(); });
  $('btnClose').addEventListener('click', function () { $('resultPanel').classList.remove('show'); });
  $('btnSelect').addEventListener('click', function () { window.getSelection().selectAllChildren($('result')); });
  $('btnCopy').addEventListener('click', function () {
    window.getSelection().selectAllChildren($('result'));
    try { if (navigator.clipboard) navigator.clipboard.writeText($('result').textContent).catch(function () {}); else document.execCommand('copy'); } catch (e) { /* selection is enough */ }
  });

  var keys = {};
  var KEYMAP = { KeyC: 'cables', KeyV: 'ribbons', KeyP: 'components', KeyL: 'labels', KeyB: 'blink', KeyU: 'cull', KeyR: 'reduced', KeyF: 'fixedres', KeyY: 'sync', KeyM: 'aa' };
  window.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    keys[e.code] = true;
    if (e.code.indexOf('Arrow') === 0 || e.code === 'Space') e.preventDefault();
    if (e.repeat) return;
    if (KEYMAP[e.code]) toggle(KEYMAP[e.code]);
    else if (e.code === 'BracketRight') setDist(S.dist + 1);
    else if (e.code === 'BracketLeft') setDist(S.dist - 1);
    else if (e.code === 'KeyG') { if (!benchBusy()) startBench(); }
    else if (e.code === 'Escape') { if (benchBusy()) abortBench(); else $('resultPanel').classList.remove('show'); }
    else if (e.code === 'KeyH') { S.hud = !S.hud; syncUI(); }
  });
  window.addEventListener('keyup', function (e) { keys[e.code] = false; });
  window.addEventListener('blur', function () { for (var k in keys) keys[k] = false; });

  var dragging = false, lastX = 0, lastY = 0;
  canvas.addEventListener('pointerdown', function (e) { dragging = true; lastX = e.clientX; lastY = e.clientY; canvas.classList.add('drag'); try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ } });
  canvas.addEventListener('pointermove', function (e) {
    if (!dragging || benchBusy()) return;
    cam.yaw -= (e.clientX - lastX) * 0.0035;
    cam.pitch = Math.max(-1.45, Math.min(1.45, cam.pitch - (e.clientY - lastY) * 0.0035));
    lastX = e.clientX; lastY = e.clientY;
  });
  function endDrag() { dragging = false; canvas.classList.remove('drag'); }
  canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag);

  // ------------------------------------------------------------------ benchmark
  var bench = { state: 'idle', warm: 0, warmStart: 0, t0: 0, n: 0, times: null, tpose: null, duration: 60, overflow: false, hidden: 0,
                paused: 0, resumed: false, pauses: [], lastTb: 0,
                cpu: null, nc: 0, agg: null, streamedRacks: 0, streamedBytes: 0 };
  var AGG = ['draws', 'inst', 'verts', 'comps', 'labels', 'glyphs', 'racksVis'];
  function benchBusy() { return bench.state === 'warmup' || bench.state === 'run'; }
  function startBench() {
    if (RW.failed) return;
    bench.duration = S.duration;
    bench.times = new Float32Array(Math.ceil(bench.duration * 1000) + 2000);
    bench.cpu = new Float32Array(bench.times.length);
    bench.tpose = new Float32Array(bench.times.length);
    bench.n = 0; bench.nc = 0; bench.overflow = false; bench.hidden = 0; bench.streamedRacks = 0; bench.streamedBytes = 0;
    bench.paused = 0; bench.resumed = false; bench.pauses = []; bench.lastTb = 0;
    bench.agg = {};
    for (var i = 0; i < AGG.length; i++) bench.agg[AGG[i]] = { sum: 0, max: 0 };
    bench.warm = 0; bench.warmStart = 0; bench.state = 'warmup';
    $('resultPanel').classList.remove('show');
    setState('warmup'); syncUI();
  }
  function abortBench() { bench.state = 'idle'; setState('ready'); $('benchState').textContent = 'benchmark aborted'; syncUI(); }
  // A hidden tab gets no animation frames. The benchmark clock is paused for as long as the tab is hidden (see the
  // frame loop), so the walk continues where it stopped: no part of the route is skipped, and the pause is not in
  // the frame statistics.
  document.addEventListener('visibilitychange', function () {
    if (!benchBusy()) return;
    if (document.hidden) {
      bench.hidden++;
      if (bench.state === 'run') bench.pauses.push({ atSec: RW.round(bench.lastTb, 1), lengthSec: 0 });
    } else bench.resumed = true;
  });

  function finishBench(now) {
    var elapsed = now - bench.t0, st = RW.computeStats(bench.times, bench.n, elapsed), n = Math.max(1, bench.n), k;
    var passAvg = st.averageFps >= 30, passDrop = st.longestStretchBelow20FpsSec < 10;
    var per = {};
    for (k = 0; k < AGG.length; k++) per[AGG[k]] = { avg: Math.round(bench.agg[AGG[k]].sum / n), max: bench.agg[AGG[k]].max };
    var warnings = [];
    var glErr = gl.getError();       // one check at the end, so the frame loop itself never waits on the GPU process
    if (glErr !== gl.NO_ERROR) RW.fail('WebGL error raised during the benchmark: 0x' + glErr.toString(16));
    if (softwareGpu) warnings.push('SOFTWARE RENDERER (' + gpuStr + '): the frame rates below say nothing about the target GPU.');
    if (headless) warnings.push('Headless / automated browser: frame pacing is not representative.');
    var pausedSec = RW.round(bench.paused / 1000, 2);
    for (k = 0; k < bench.pauses.length; k++) bench.pauses[k].lengthSec = RW.round(bench.pauses[k].lengthSec, 2);
    if (bench.hidden) warnings.push('The tab was hidden ' + bench.hidden + ' time(s), ' + pausedSec + ' s in total. The benchmark clock was paused meanwhile, so no part of the route was skipped and the pause is not in the statistics' +
      (pausedSec > 10 ? '. That is too long for a continuous run: rerun with the tab visible.' : '.'));
    if (bench.overflow) warnings.push('Frame-time buffer overflowed; statistics cover only the first ' + bench.n + ' frames.');
    if (!/intel/i.test(gpuStr) && !softwareGpu) warnings.push('GPU string does not mention Intel; the target is an Intel Iris Xe class integrated GPU.');
    if (cam.vw !== 1920 || cam.vh !== 1080) warnings.push('Canvas is ' + cam.vw + 'x' + cam.vh + ', the target is 1920x1080 (use fixedres=1).');
    if (S.scale !== 1) warnings.push('scale=' + S.scale + ', the target is scale=1.');
    if (bench.duration < 60) warnings.push('duration=' + bench.duration + ' s, the target is 60 s.');
    if (S.sync) warnings.push('GPU sync timing was on (one readPixels per frame): frame rates are lower than in normal use.');
    if (!S.cables || !S.components || !S.labels || S.dist < 10) warnings.push('Reduced content (cables/components/labels/draw distance): this run does not cover the full spec scene.');
    var HZ = [60, 75, 90, 120, 144, 165, 240], capHz = 0;
    for (k = 0; k < HZ.length; k++) if (Math.abs(st.medianFrameMs - 1000 / HZ[k]) < 0.035 * 1000 / HZ[k]) capHz = HZ[k];
    if (capHz) warnings.push('Median frame time matches a ' + capHz + ' Hz display: the run is probably capped by vsync, so the headroom above ' + capHz + ' FPS is not visible. Rerun with sync=1 to see the real cost per frame.');
    var cs = RW.computeStats(bench.cpu, bench.nc, 0);
    var invalid = softwareGpu || headless || pausedSec > 10;
    var legs = RW.computeLegStats(bench.times, bench.tpose, bench.n, path, SPEED, scene.xC), slowLeg = null;
    for (k = 0; k < legs.length; k++) if (legs[k].frames > 0 && (!slowLeg || legs[k].averageFps < slowLeg.averageFps)) slowLeg = legs[k];
    var fullSpec = S.scale === 1 && bench.duration >= 60 && cam.vw === 1920 && cam.vh === 1080 && S.cables && S.components && S.labels && S.dist >= 10;
    var verdict = (invalid ? 'INVALID ' : '') + (passAvg && passDrop ? 'PASS' : 'FAIL');
    var res = {
      spike: 'rackwalk-hall-renderer', verdict: verdict,
      validMeasurement: !invalid, fullSpecConfiguration: fullSpec,
      pass: { averageFpsAtLeast30: passAvg, neverBelow20FpsFor10ConsecutiveSeconds: passDrop },
      averageFps: st.averageFps, medianFrameMs: st.medianFrameMs, p95FrameMs: st.p95FrameMs, p99FrameMs: st.p99FrameMs,
      onePercentLowFps: st.onePercentLowFps, longestStretchBelow20FpsSec: st.longestStretchBelow20FpsSec,
      minRolling1sFps: st.minRolling1sFps, maxFrameMs: st.maxFrameMs, meanFrameMs: st.meanFrameMs,
      frames: st.frames, elapsedSec: st.elapsedSec, pausedSec: pausedSec, pauses: bench.pauses,
      cpuFrameMs: { mean: cs.meanFrameMs, median: cs.medianFrameMs, p95: cs.p95FrameMs, max: cs.maxFrameMs,
                    note: S.sync ? 'time from frame start until readPixels returned: JavaScript + GPU work for the frame (sync=1)'
                                 : 'JavaScript time per frame (update + draw submission) only; GPU time is not included' },
      estimatedUncappedFps: S.sync && cs.meanFrameMs > 0 ? RW.round(1000 / cs.meanFrameMs, 1) : null,
      perFrame: { drawCalls: per.draws, instances: per.inst, vertices: per.verts, componentsDrawn: per.comps, labelsDrawn: per.labels,
                  labelGlyphsDrawn: per.glyphs, racksInView: per.racksVis },
      streaming: { rackSlicesUploadedDuringRun: bench.streamedRacks, bytesUploadedDuringRun: bench.streamedBytes },
      legs: legs,
      warnings: warnings,
      settings: { cables: S.cables, cableStyle: S.ribbons ? 'ribbons' : 'lines', components: S.components, labels: S.labels,
                  blink: S.blink, cull: S.cull, reducedPreset: S.reduced, componentDrawDistanceM: S.dist, fixedres: S.fixedres,
                  antialiasRequested: S.aa, gpuSync: S.sync, hud: S.hud, powerPreference: S.gpu, durationSec: bench.duration,
                  walkSpeedMps: SPEED, fovYDeg: 60 },
      scale: S.scale, seed: S.seed,
      counts: scene.counts, buffers: R.info,
      canvas: { width: cam.vw, height: cam.vh, cssWidth: canvas.clientWidth, cssHeight: canvas.clientHeight,
                devicePixelRatio: window.devicePixelRatio || 1, antialiasActual: !!(gl.getContextAttributes() || {}).antialias,
                samples: gl.getParameter(gl.SAMPLES) },
      gpu: gpuStr, gpuVendor: gpuVendor, userAgent: navigator.userAgent,
      timeToNavigableMs: RW.round(timing.timeToNavigableMs || 0, 1),
      loadBreakdownMs: {
        scriptStart: RW.round(timing.scriptStartMs, 1), sceneGeneration: RW.round(timing.sceneMs, 1), shaders: RW.round(timing.shadersMs, 1),
        glyphAtlas: RW.round(timing.atlasMs, 1), staticBuffers: RW.round(timing.staticBuffersMs, 1), cableBuffers: RW.round(timing.cableBuffersMs, 1),
        componentDryRun: RW.round(timing.componentDryRunMs, 1), jitWarmUp: RW.round(timing.jitWarmMs, 1), firstFrameIncludingGpuSync: RW.round(timing.firstFrameMs || 0, 1)
      },
      rerunQuery: settingsQuery({ auto: 1 }), url: location.href, finishedAt: new Date().toISOString()
    };
    bench.state = 'done';
    var vEl = $('verdict');
    vEl.textContent = verdict + '  -  ' + st.averageFps + ' FPS average';
    vEl.className = invalid ? 'invalid' : (passAvg && passDrop ? 'pass' : 'fail');
    $('summary').textContent =
      'average >= 30 FPS: ' + (passAvg ? 'PASS' : 'FAIL') + ' (' + st.averageFps + ' FPS = ' + st.frames + ' frames / ' + st.elapsedSec + ' s)\n' +
      'never below 20 FPS for 10 consecutive s: ' + (passDrop ? 'PASS' : 'FAIL') + ' (longest stretch ' + st.longestStretchBelow20FpsSec + ' s)\n' +
      'frame time median ' + st.medianFrameMs + ' ms, p95 ' + st.p95FrameMs + ' ms, p99 ' + st.p99FrameMs + ' ms, max ' + st.maxFrameMs + ' ms; 1% low ' + st.onePercentLowFps + ' FPS\n' +
      (slowLeg ? 'slowest part of the route: leg ' + slowLeg.leg + ', ' + slowLeg.name + ': ' + slowLeg.averageFps + ' FPS average, worst second ' + slowLeg.minRolling1sFps + ' frames\n' : '') +
      'canvas ' + cam.vw + 'x' + cam.vh + ', scale ' + S.scale + ', ' + (fullSpec ? 'full spec configuration' : 'NOT the full spec configuration') + '\n' +
      'GPU: ' + gpuStr + (warnings.length ? '\n\nWarnings:\n - ' + warnings.join('\n - ') : '');
    $('result').textContent = JSON.stringify(res, null, 1);
    $('resultPanel').classList.add('show');
    document.title = verdict + ' avg ' + st.averageFps + ' fps, p95 ' + st.p95FrameMs + ' ms, 1% low ' + st.onePercentLowFps + ' fps - Rackwalk spike';
    $('benchState').textContent = 'benchmark finished: ' + verdict;
    RW.lastResult = res;
    setState('done'); syncUI();
  }

  // ------------------------------------------------------------------ frame loop
  var st = { draws: 0, inst: 0, verts: 0, comps: 0, labels: 0, glyphs: 0, racksVis: 0, streamed: 0, streamBytes: 0 };
  var lastNow = 0, frameNo = 0, hudNext = 0, lastDt = 0, lastCpu = 0, streamedTotal = 0;
  var ring = new Float64Array(1024), ringHead = 0, ringTail = 0, fps1 = 0;
  var px1 = new Uint8Array(4);
  var cnt = scene.counts;
  var staticHud = 'scale ' + S.scale + ' | ' + cnt.racks + ' racks in ' + cnt.rows + ' rows | ' + cnt.servers + ' servers, ' + cnt.switches + ' switches | ' +
    cnt.ports + ' ports, ' + cnt.virtualInterfaces + ' vifs | ' + cnt.cables + ' cables (' + R.info.cableLineVertices + ' line verts)';

  function fmt(n) { return n.toLocaleString('en-US'); }
  function updateHud(now) {
    var a = gl.getContextAttributes() || {};
    $('stats').textContent =
      'FPS ' + (lastDt > 0 ? (1000 / lastDt).toFixed(1) : '-') + ' | 1 s avg ' + fps1 + ' | frame ' + lastDt.toFixed(1) + ' ms | js ' + lastCpu.toFixed(2) + ' ms' + (S.sync ? ' (incl. GPU sync)' : '') + '\n' +
      'draw calls ' + st.draws + ' | instances ' + fmt(st.inst) + ' | vertices ' + fmt(st.verts) + '\n' +
      'components ' + fmt(st.comps) + ' | labels ' + fmt(st.labels) + ' (' + fmt(st.glyphs) + ' glyphs) | racks in view ' + st.racksVis + '/' + cnt.racks + ' | rack slices streamed ' + streamedTotal + '\n' +
      'canvas ' + cam.vw + 'x' + cam.vh + ' | dpr ' + (window.devicePixelRatio || 1) + ' | msaa ' + (a.antialias ? 'on' : 'off') + '\n' +
      'GPU: ' + gpuStr + (softwareGpu ? '  ** SOFTWARE RENDERER - timings meaningless **' : '') + '\n' +
      'time to navigable ' + (timing.timeToNavigableMs ? timing.timeToNavigableMs.toFixed(0) + ' ms' : '...') +
      ' (scene ' + timing.sceneMs.toFixed(0) + ', GL setup ' + timing.rendererTotalMs.toFixed(0) + ', first frame ' + (timing.firstFrameMs || 0).toFixed(0) + ')\n' +
      staticHud;
    if (bench.state === 'run') $('benchState').textContent = 'benchmark ' + ((now - bench.t0) / 1000).toFixed(1) + ' / ' + bench.duration + ' s';
    else if (bench.state === 'warmup') $('benchState').textContent = 'benchmark warm-up...';
  }

  function frame() {
    var now = performance.now();
    var dt = lastNow ? now - lastNow : 16.7;
    lastNow = now; lastDt = dt; frameNo++;
    if (frameNo === 2 && !timing.timeToNavigableMs) {
      // the first complete frame (every buffer built, GPU work forced to finish) has been handed to the compositor
      timing.timeToNavigableMs = now;
      setState('ready');
      if (S.auto) startBench();
    }
    ring[ringHead] = now; ringHead = (ringHead + 1) & 1023;
    while (ringTail !== ringHead && now - ring[ringTail] > 1000) ringTail = (ringTail + 1) & 1023;
    fps1 = Math.max(0, ((ringHead - ringTail) & 1023) - 1);

    var time = now / 1000;
    if (bench.state === 'warmup') {
      // warm-up at the start pose (not recorded): 30 frames, or at least 5 frames once a second has passed
      RW.pathCamera(path, 0, SPEED, cam);
      time = 0;
      if (bench.warm === 0) bench.warmStart = now;
      bench.warm++;
      if (bench.warm > 30 || (bench.warm > 5 && now - bench.warmStart >= 1000)) { bench.state = 'run'; bench.t0 = now; bench.n = 0; bench.lastTb = 0; bench.resumed = false; setState('running'); }
    } else if (bench.state === 'run') {
      if (document.hidden || bench.resumed) {
        // Paused: this interval is not a rendered frame. Shift the clock by it, so the walk continues where it stopped.
        bench.resumed = false; bench.t0 += dt; bench.paused += dt;
        if (!bench.pauses.length) bench.pauses.push({ atSec: RW.round(bench.lastTb, 1), lengthSec: 0 });
        bench.pauses[bench.pauses.length - 1].lengthSec += dt / 1000;
      } else if (bench.n < bench.times.length) {
        bench.tpose[bench.n] = bench.lastTb;       // the pose that was on screen during this interval
        bench.times[bench.n++] = dt;
      } else bench.overflow = true;
      var tb = (now - bench.t0) / 1000;
      if (tb >= bench.duration) finishBench(now);
      else { RW.pathCamera(path, tb, SPEED, cam); time = tb; bench.lastTb = tb; }
    } else {
      var sec = Math.min(dt, 250) / 1000, mv = 0, sd = 0;
      if (keys.KeyW || keys.ArrowUp) mv += 1;
      if (keys.KeyS || keys.ArrowDown) mv -= 1;
      if (keys.KeyD || keys.ArrowRight) sd += 1;
      if (keys.KeyA || keys.ArrowLeft) sd -= 1;
      if (keys.KeyQ) cam.yaw += 1.6 * sec;
      if (keys.KeyE) cam.yaw -= 1.6 * sec;
      if (mv !== 0 || sd !== 0) {
        var sp = SPEED * ((keys.ShiftLeft || keys.ShiftRight) ? 4 : 1) * sec * (mv !== 0 && sd !== 0 ? 0.7071 : 1);
        var sy = Math.sin(cam.yaw), cy = Math.cos(cam.yaw);
        var nx = cam.x + (sy * mv - cy * sd) * sp, nz = cam.z + (cy * mv + sy * sd) * sp;
        if (!blocked(nx, cam.z)) cam.x = nx;
        if (!blocked(cam.x, nz)) cam.z = nz;
      }
    }
    cam.y = C.EYE;
    updateCamera();
    R.draw(cam, time, S, st);
    if (S.sync || frameNo === 1) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px1);
    var cpu = performance.now() - now;
    lastCpu = cpu;
    streamedTotal += st.streamed;
    if (frameNo === 1) {
      timing.firstFrameMs = cpu;
      var err = gl.getError();
      if (err !== gl.NO_ERROR) RW.fail('WebGL error after the first frame: 0x' + err.toString(16));
    }
    if (bench.state === 'run') {
      if (bench.nc < bench.cpu.length) bench.cpu[bench.nc++] = cpu;
      for (var i = 0; i < AGG.length; i++) { var a = bench.agg[AGG[i]], v = st[AGG[i]]; a.sum += v; if (v > a.max) a.max = v; }
      bench.streamedRacks += st.streamed; bench.streamedBytes += st.streamBytes;
    }
    if (now >= hudNext) { hudNext = now + 250; if (S.hud) updateHud(now); }     // text overlay refreshed 4 times a second
    RW.debug.frame = frameNo;
    if (!RW.failed || frameNo < 3) requestAnimationFrame(frame);
  }

  syncUI();
  RW.debug = { scene: scene, renderer: R, settings: S, cam: cam, path: path, gl: gl, stats: st, frame: 0, syncUI: syncUI, timing: timing };
  requestAnimationFrame(frame);
})();

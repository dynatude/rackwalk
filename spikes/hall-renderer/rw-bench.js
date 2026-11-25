/* Rackwalk hall-renderer spike - deterministic benchmark walk and frame-time statistics.
 * Throwaway feasibility code, not product code. */
(function () {
  'use strict';
  var RW = window.RW;

  // A closed loop through the aisles, built from the generated layout so it works at any scale:
  // front (cold) aisle -> round the row end -> rear (hot) aisle close to the ports -> along the outer
  // aisle across several rows -> a hot aisle past the leaf-switch racks, through both columns -> more
  // rows -> back to the centre -> up the centre aisle (the long sightline) to the spine rack -> home.
  RW.buildPath = function (scene) {
    var C = RW.C, R = scene.kSpine;
    function rowZ(k) { return C.MARGIN + C.RACK_D / 2 + k * C.ROW_PITCH; }
    function aisleZ(j) { return rowZ(j) - C.ROW_PITCH / 2; }   // aisle j lies on the low-Z side of row j; odd j = front aisle, even j = rear aisle
    function odd(v) { v = Math.round(v); return v % 2 === 0 ? v + 1 : v; }
    function even(v) { v = Math.round(v); return v % 2 === 1 ? v + 1 : v; }
    var Rodd = R % 2 === 1 ? R : R - 1, Reven = R % 2 === 0 ? R : R - 1;
    var c = Math.max(1, Math.min(odd(R * 0.2), Rodd));
    var h1 = Math.min(c + 1, Reven);
    var h2 = Math.max(h1, Math.min(even(R * 0.5), Reven));
    var h3 = Math.max(h2, Math.min(even(R * 0.75), Reven));
    var xL = C.MARGIN / 2, xR = scene.hallW - C.MARGIN / 2, xC = scene.xC;
    var raw = [
      xL, aisleZ(c), xC, aisleZ(c),
      xC, aisleZ(h1) - 0.3, xL, aisleZ(h1) - 0.3,         // 0.6 m from the rear faces (ports) of the row on the low-Z side
      xL, aisleZ(h2), xC, aisleZ(h2), xR, aisleZ(h2),
      xR, aisleZ(h3), xC, aisleZ(h3),
      xC, aisleZ(R) - 0.2, xL, aisleZ(R) - 0.2
    ];
    var pts = [], i;
    for (i = 0; i < raw.length; i += 2) {
      var n = pts.length;
      if (n >= 2 && Math.abs(raw[i] - pts[n - 2]) + Math.abs(raw[i + 1] - pts[n - 1]) < 0.5) continue;   // drop degenerate legs at tiny scales
      pts.push(raw[i], raw[i + 1]);
    }
    var np = pts.length / 2, P = new Float32Array(pts), cum = new Float32Array(np + 1), total = 0;
    for (i = 0; i < np; i++) {
      var j = (i + 1) % np, dx = P[j * 2] - P[i * 2], dz = P[j * 2 + 1] - P[i * 2 + 1];
      cum[i] = total; total += Math.sqrt(dx * dx + dz * dz);
    }
    cum[np] = total;
    return { pts: P, n: np, cum: cum, total: total, aisles: { front: c, rear: h1, mid: h2, far: h3 }, px: 0, pz: 0, lastYaw: 0 };
  };

  function pathPos(path, s) {
    s = s % path.total; if (s < 0) s += path.total;
    var i = 0, n = path.n, cum = path.cum, P = path.pts;
    while (i < n - 1 && cum[i + 1] <= s) i++;
    var j = (i + 1) % n, len = cum[i + 1] - cum[i], t = len > 0 ? (s - cum[i]) / len : 0;
    path.px = P[i * 2] + (P[j * 2] - P[i * 2]) * t;
    path.pz = P[i * 2 + 1] + (P[j * 2 + 1] - P[i * 2 + 1]) * t;
  }

  // Camera pose is a pure function of benchmark time: constant walking speed, heading towards a point
  // 4 m ahead on the path (gives slow turns at corners) plus a slow side-to-side and up-down sweep.
  RW.pathCamera = function (path, t, speed, cam) {
    var s = t * speed;
    pathPos(path, s);
    var x = path.px, z = path.pz;
    pathPos(path, s + 4.0);
    var dx = path.px - x, dz = path.pz - z, yaw = path.lastYaw;
    if (dx * dx + dz * dz > 1e-4) yaw = Math.atan2(dx, dz);
    path.lastYaw = yaw;
    cam.x = x; cam.z = z;
    cam.yaw = yaw + 0.32 * Math.sin(t * 2 * Math.PI / 10);
    cam.pitch = 0.04 + 0.10 * Math.sin(t * 2 * Math.PI / 14);
  };

  function round(v, d) { var m = Math.pow(10, d); return Math.round(v * m) / m; }
  RW.round = round;

  // times: Float32Array of n frame durations in ms (interval between consecutive animation frames)
  RW.computeStats = function (times, n, elapsedMs) {
    var i, sorted = new Float32Array(n), sum = 0;
    for (i = 0; i < n; i++) { sorted[i] = times[i]; sum += times[i]; }
    sorted.sort();
    function pct(p) { return n ? sorted[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))] : 0; }
    var k = Math.max(1, Math.ceil(n * 0.01)), slow = 0;
    for (i = n - k; i < n; i++) slow += sorted[i];
    // Rolling 1-second FPS, evaluated at the end of every frame = number of frames that ended in the
    // preceding 1000 ms (during the first second: frames so far / time so far). A stretch "below 20" is
    // a run of consecutive frames whose rolling value is < 20; its length is the sum of their durations.
    var ends = new Float64Array(n), acc = 0, j = 0, cur = 0, worst = 0, minRoll = Infinity;
    for (i = 0; i < n; i++) { acc += times[i]; ends[i] = acc; }
    for (i = 0; i < n; i++) {
      while (ends[i] - ends[j] > 999.5) j++;        // half a millisecond of tolerance against float rounding
      var cnt = ends[i] >= 999.5 ? i - j + 1 : (i + 1) * 1000 / ends[i];
      if (ends[i] >= 999.5 && cnt < minRoll) minRoll = cnt;
      if (cnt < 20) { cur += times[i]; if (cur > worst) worst = cur; } else cur = 0;
    }
    var avg = elapsedMs > 0 ? n / (elapsedMs / 1000) : 0;
    return {
      frames: n,
      elapsedSec: round(elapsedMs / 1000, 3),
      averageFps: round(avg, 2),
      medianFrameMs: round(pct(0.5), 2),
      p95FrameMs: round(pct(0.95), 2),
      p99FrameMs: round(pct(0.99), 2),
      maxFrameMs: round(n ? sorted[n - 1] : 0, 2),
      meanFrameMs: round(n ? sum / n : 0, 2),
      onePercentLowFps: round(slow > 0 ? 1000 / (slow / k) : 0, 2),
      minRolling1sFps: minRoll === Infinity ? null : minRoll,
      longestStretchBelow20FpsSec: round(worst / 1000, 2)
    };
  };

  // The same statistics for each leg of the walk path. tPose[i] is the benchmark time of the pose that frame i
  // showed, so a frame counts towards the leg that the camera was on while that frame was on screen. The rolling
  // 1-second FPS is computed over the whole run, as in computeStats, and each leg reports its lowest value.
  RW.computeLegStats = function (times, tPose, n, path, speed, xC) {
    var np = path.n, P = path.pts, i, k, acc = 0, j = 0, zMax = -Infinity, out = [];
    var ends = new Float64Array(n), ms = new Float64Array(np), mx = new Float32Array(np), minRoll = new Float32Array(np), lists = [];
    for (k = 0; k < np; k++) { minRoll[k] = Infinity; lists.push([]); if (P[k * 2 + 1] > zMax) zMax = P[k * 2 + 1]; }
    for (i = 0; i < n; i++) { acc += times[i]; ends[i] = acc; }
    for (i = 0; i < n; i++) {
      var s = (tPose[i] * speed) % path.total, leg = 0;
      while (leg < np - 1 && path.cum[leg + 1] <= s) leg++;
      while (ends[i] - ends[j] > 999.5) j++;
      var roll = i - j + 1;
      ms[leg] += times[i]; lists[leg].push(times[i]);
      if (times[i] > mx[leg]) mx[leg] = times[i];
      if (ends[i] >= 999.5 && roll < minRoll[leg]) minRoll[leg] = roll;
    }
    for (k = 0; k < np; k++) {
      var k2 = (k + 1) % np, x0 = P[k * 2], z0 = P[k * 2 + 1], x1 = P[k2 * 2], z1 = P[k2 * 2 + 1], name;
      if (Math.abs(x1 - x0) >= Math.abs(z1 - z0)) name = (z0 >= zMax - 0.01 ? 'spine row aisle, leaving the spine rack' : 'along a row aisle') + ' (z ' + z0.toFixed(1) + ' m)';
      else if (Math.abs(x0 - xC) < 0.5) name = 'centre aisle under the full cable bundle' + (z1 >= zMax - 0.01 ? ', ending in front of the spine rack ports' : '') + ' (x ' + x0.toFixed(1) + ' m)';
      else name = 'outer aisle across the rows (x ' + x0.toFixed(1) + ' m)';
      var list = lists[k].sort(function (a, b) { return a - b; }), m = list.length;
      out.push({
        leg: k + 1, name: name,
        loopSec: [round(path.cum[k] / speed, 1), round(path.cum[k + 1] / speed, 1)],
        lengthM: round(path.cum[k + 1] - path.cum[k], 1),
        frames: m, seconds: round(ms[k] / 1000, 2),
        averageFps: m && ms[k] > 0 ? round(m / (ms[k] / 1000), 1) : null,
        p95FrameMs: m ? round(list[Math.min(m - 1, Math.max(0, Math.ceil(0.95 * m) - 1))], 1) : null,
        maxFrameMs: m ? round(mx[k], 1) : null,
        minRolling1sFps: minRoll[k] === Infinity ? null : minRoll[k]
      });
    }
    return out;
  };
})();

/* Rackwalk hall-renderer spike - GPU buffers, component streaming, culling and drawing.
 * Throwaway feasibility code, not product code.
 *
 * Instance buffers are laid out rack by rack in row order. WebGL 2 has no base-instance draw, so a
 * contiguous run of racks is drawn by re-pointing the instanced attributes at the run's first
 * instance and issuing one instanced draw ("range"). With culling off there is one range. */
(function () {
  'use strict';
  var RW = window.RW;

  RW.HEALTH_RGB = [[0.20, 0.86, 0.36], [1.00, 0.70, 0.10], [1.00, 0.18, 0.15], [0.56, 0.58, 0.62]];
  var FOG = [0.045, 0.055, 0.075];

  RW.createRenderer = function (gl, scene, timing) {
    var C = RW.C, G = RW.glutil, SH = RW.shaders;
    var R = { info: {} };
    var t0 = performance.now(), t1;
    var i, j, r, k;

    // ------------------------------------------------------------------ programs
    var pBox = G.program(gl, SH.boxVS, SH.boxFS, 'box');
    var pQuad = G.program(gl, SH.quadVS, SH.quadFS, 'quad');
    var pGlyph = G.program(gl, SH.glyphVS, SH.glyphFS, 'glyph');
    var pLine = G.program(gl, SH.lineVS, SH.cableFS(false), 'cable-line');
    var pLineDash = G.program(gl, SH.lineVS, SH.cableFS(true), 'cable-line-dash');
    var pRibbon = G.program(gl, SH.ribbonVS, SH.cableFS(false), 'cable-ribbon');
    var pRibbonDash = G.program(gl, SH.ribbonVS, SH.cableFS(true), 'cable-ribbon-dash');
    var pFloor = G.program(gl, SH.floorVS, SH.floorFS, 'floor');
    if (!pBox || !pQuad || !pGlyph || !pLine || !pLineDash || !pRibbon || !pRibbonDash || !pFloor) return null;
    t1 = performance.now(); timing.shadersMs = t1 - t0; t0 = t1;

    var atlas = RW.buildAtlas(gl);
    t1 = performance.now(); timing.atlasMs = t1 - t0; t0 = t1;

    // ------------------------------------------------------------------ shared meshes
    var cube = new Float32Array(36 * 6), cn = 0;
    (function () {
      var faces = [   // normal, u, v with u x v = normal (counter-clockwise seen from outside)
        [1, 0, 0, 0, 1, 0, 0, 0, 1], [-1, 0, 0, 0, 0, 1, 0, 1, 0],
        [0, 1, 0, 0, 0, 1, 1, 0, 0], [0, -1, 0, 1, 0, 0, 0, 0, 1],
        [0, 0, 1, 1, 0, 0, 0, 1, 0], [0, 0, -1, 0, 1, 0, 1, 0, 0]];
      var sg = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
      for (var f = 0; f < 6; f++) {
        var F = faces[f];
        for (var v = 0; v < 6; v++) {
          var a = sg[v][0], b = sg[v][1];
          cube[cn++] = F[0] + a * F[3] + b * F[6];
          cube[cn++] = F[1] + a * F[4] + b * F[7];
          cube[cn++] = F[2] + a * F[5] + b * F[8];
          cube[cn++] = F[0]; cube[cn++] = F[1]; cube[cn++] = F[2];
        }
      }
    })();
    var cubeVBO = G.staticBuffer(gl, cube);
    var quadCenteredVBO = G.staticBuffer(gl, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
    var quad01VBO = G.staticBuffer(gl, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]));
    var ribbonCornerVBO = G.staticBuffer(gl, new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]));

    var nR = scene.nRacks, nRows = scene.nRows, nItems = scene.nItems;
    var rackX0 = scene.rackX0, rackZ = scene.rackZ, rackFacing = scene.rackFacing, rackKind = scene.rackKind;
    var rackRow = scene.rackRow, rackItem0 = scene.rackItem0, rowRack0 = scene.rowRack0, rowN = scene.rowN;
    var itemKind = scene.itemKind, itemHealth = scene.itemHealth, itemY = scene.itemY, itemH = scene.itemH;
    var HRGB = RW.HEALTH_RGB;

    // ------------------------------------------------------------------ boxes (28 bytes per instance)
    var boxFirst = new Int32Array(nR + 1), nBoxes = 0, nExtraBoxes = 0, boxInst;
    (function () {
      var maxBoxes = nR * 5 + nItems + nRows * 28 + Math.ceil(scene.hallD / 0.6) + 16;
      var ab = new ArrayBuffer(maxBoxes * 28), f = new Float32Array(ab), u8 = new Uint8Array(ab);
      function put(cx, cy, cz, hx, hy, hz, cr, cg, cb, flags) {
        var o = nBoxes * 7, q = nBoxes * 28 + 24;
        f[o] = cx; f[o + 1] = cy; f[o + 2] = cz; f[o + 3] = hx; f[o + 4] = hy; f[o + 5] = hz;
        u8[q] = cr * 255; u8[q + 1] = cg * 255; u8[q + 2] = cb * 255; u8[q + 3] = flags;
        nBoxes++;
      }
      var frameRGB = [[0.31, 0.33, 0.36], [0.26, 0.29, 0.35], [0.21, 0.31, 0.33], [0.29, 0.25, 0.36]];
      var srvRGB = [[0.21, 0.22, 0.24], [0.15, 0.16, 0.19], [0.10, 0.15, 0.21], [0.15, 0.12, 0.21]];
      var hd = C.RACK_D / 2;
      for (r = 0; r < nR; r++) {
        boxFirst[r] = nBoxes;
        var x0 = rackX0[r], zc = rackZ[r], fc = frameRGB[rackKind[r]], w = scene.rackWorst[r], hc = HRGB[w];
        put(x0 + 0.01, 1.0, zc, 0.01, 1.0, hd, fc[0], fc[1], fc[2], 0);                 // left side panel
        put(x0 + 0.59, 1.0, zc, 0.01, 1.0, hd, fc[0], fc[1], fc[2], 0);                 // right side panel
        put(x0 + 0.30, 1.95, zc, 0.28, 0.05, hd, fc[0], fc[1], fc[2], 0);               // top cap (carries the rack label)
        put(x0 + 0.30, 0.05, zc, 0.28, 0.05, hd, fc[0] * 0.6, fc[1] * 0.6, fc[2] * 0.6, 0);  // plinth
        put(x0 + 0.30, 2.07, zc, 0.07, 0.07, 0.07, hc[0], hc[1], hc[2], w === 2 ? 2 : 1);    // beacon: worst health in the rack
        for (i = rackItem0[r]; i < rackItem0[r + 1]; i++) {
          var sc = srvRGB[itemKind[i]], sh = (i & 1) ? 1.0 : 0.88;
          put(x0 + 0.30, itemY[i], zc, 0.27, itemH[i] / 2, hd - C.FACE_INSET, sc[0] * sh, sc[1] * sh, sc[2] * sh, 0);
        }
      }
      boxFirst[nR] = nBoxes;
      // extras: cable trays (two rails plus rungs, so cables stay visible from below), row signs, walls
      var TY = C.TRAY_Y, zMin = 1e9, zMax = -1e9, x, z;
      for (k = 0; k < nRows; k++) {
        var nz = -scene.rowFacing[k], zT = scene.rowZ[k] + nz * 0.65;
        var xa = Math.min(scene.rowX0[k], scene.xC - 0.3), xb = Math.max(scene.rowX1[k], scene.xC + 0.3);
        if (zT < zMin) zMin = zT; if (zT > zMax) zMax = zT;
        put((xa + xb) / 2, TY + 0.03, zT - 0.115, (xb - xa) / 2, 0.035, 0.006, 0.46, 0.47, 0.50, 0);
        put((xa + xb) / 2, TY + 0.03, zT + 0.115, (xb - xa) / 2, 0.035, 0.006, 0.46, 0.47, 0.50, 0);
        for (x = xa + 0.3; x < xb; x += 0.6) put(x, TY, zT, 0.012, 0.008, 0.115, 0.40, 0.41, 0.44, 0);
        // signs at both ends of the row
        put(scene.rowX0[k] - 0.015, 1.72, scene.rowZ[k], 0.015, 0.15, 0.45, 0.07, 0.09, 0.14, 0);
        put(scene.rowX1[k] + 0.015, 1.72, scene.rowZ[k], 0.015, 0.15, 0.45, 0.07, 0.09, 0.14, 0);
      }
      zMin -= 0.12; zMax += 0.12;
      put(scene.xC - 0.3, TY + 0.03, (zMin + zMax) / 2, 0.006, 0.035, (zMax - zMin) / 2, 0.46, 0.47, 0.50, 0);   // cross tray
      put(scene.xC + 0.3, TY + 0.03, (zMin + zMax) / 2, 0.006, 0.035, (zMax - zMin) / 2, 0.46, 0.47, 0.50, 0);
      for (z = zMin + 0.3; z < zMax; z += 0.6) put(scene.xC, TY, z, 0.3, 0.008, 0.012, 0.40, 0.41, 0.44, 0);
      var W = scene.hallW, D = scene.hallD;
      put(W / 2, 1.6, -0.05, W / 2 + 0.1, 1.6, 0.05, 0.17, 0.18, 0.21, 0);
      put(W / 2, 1.6, D + 0.05, W / 2 + 0.1, 1.6, 0.05, 0.17, 0.18, 0.21, 0);
      put(-0.05, 1.6, D / 2, 0.05, 1.6, D / 2 + 0.1, 0.17, 0.18, 0.21, 0);
      put(W + 0.05, 1.6, D / 2, 0.05, 1.6, D / 2 + 0.1, 0.17, 0.18, 0.21, 0);
      if (nBoxes > maxBoxes) RW.fail('box buffer overflow');
      nExtraBoxes = nBoxes - boxFirst[nR];
      boxInst = G.staticBuffer(gl, new Uint8Array(ab, 0, nBoxes * 28));
    })();

    // ------------------------------------------------------------------ LED and VM-marker quads (16 bytes per instance)
    var quadFirst = new Int32Array(nR + 1), nQuads = 0, nLeds = 0, nVmMarkers = 0, quadInst;
    (function () {
      var maxQ = nItems * 4, ab = new ArrayBuffer(maxQ * 16), f = new Float32Array(ab), u8 = new Uint8Array(ab);
      function put(x, y, z, kind, health, hw, hh) {
        var o = nQuads * 4, q = nQuads * 16 + 12;
        f[o] = x; f[o + 1] = y; f[o + 2] = z;
        u8[q] = kind; u8[q + 1] = health; u8[q + 2] = hw; u8[q + 3] = hh;
        nQuads++;
      }
      for (r = 0; r < nR; r++) {
        quadFirst[r] = nQuads;
        var x0 = rackX0[r], zc = rackZ[r];
        for (i = rackItem0[r]; i < rackItem0[r + 1]; i++) {
          var hh = itemH[i] > 0.06 ? 8 : 6, sh = Math.max(4, Math.round(itemH[i] * 500 - 4));
          for (var side = 0; side < 2; side++) {         // 0 front face, 1 rear face
            var nz = side === 0 ? rackFacing[r] : -rackFacing[r];
            var z = zc + nz * (C.RACK_D / 2 - C.FACE_INSET + 0.004);
            put(nz > 0 ? x0 + 0.548 : x0 + 0.052, itemY[i], z, 0, itemHealth[i], 9, hh); nLeds++;
            if (itemKind[i] === C.VM) { put(nz > 0 ? x0 + 0.05 : x0 + 0.55, itemY[i], z, 1, 0, 14, sh); nVmMarkers++; }
          }
        }
      }
      quadFirst[nR] = nQuads;
      quadInst = G.staticBuffer(gl, new Uint8Array(ab, 0, Math.max(16, nQuads * 16)));
    })();

    // ------------------------------------------------------------------ glyph instances (16 bytes): static text
    // layout: float32 x,y,z | uint8 code | uint8 colour+flags | uint16 height in 0.1 mm
    var nStaticGlyphs = 0, staticTextBuf;
    (function () {
      var chars = 0;
      for (r = 0; r < nR; r++) chars += scene.rackLabel[r].length * 2;
      for (k = 0; k < nRows; k++) chars += scene.rowName[k].length * 2;
      var ab = new ArrayBuffer(Math.max(16, chars * 16)), f = new Float32Array(ab), u8 = new Uint8Array(ab), u16 = new Uint16Array(ab);
      function text(s, x, y, z, dirIdx, h, colour) {
        var adv = h / 2, dx = dirIdx === 0 ? adv : dirIdx === 1 ? -adv : 0, dz = dirIdx === 2 ? adv : dirIdx === 3 ? -adv : 0;
        for (var n = 0; n < s.length; n++) {
          var code = s.charCodeAt(n);
          if (code !== 32) {
            var o = nStaticGlyphs * 4, q = nStaticGlyphs * 16 + 12;
            f[o] = x + dx * n; f[o + 1] = y; f[o + 2] = z + dz * n;
            u8[q] = code; u8[q + 1] = colour | (dirIdx << 4); u16[nStaticGlyphs * 8 + 7] = Math.round(h * 10000);
            nStaticGlyphs++;
          }
        }
      }
      for (r = 0; r < nR; r++) {            // rack id and kind on the front and on the rear of the top cap
        var s = scene.rackLabel[r], h = 0.056, u = (C.RACK_W - s.length * h / 2) / 2;
        for (var side = 0; side < 2; side++) {
          var nz = side === 0 ? rackFacing[r] : -rackFacing[r];
          text(s, nz > 0 ? rackX0[r] + u : rackX0[r] + C.RACK_W - u, 1.922, rackZ[r] + nz * (C.RACK_D / 2 + 0.003), nz > 0 ? 0 : 1, h, 5);
        }
      }
      for (k = 0; k < nRows; k++) {         // a sign at each end of each row, facing along the row
        var nm = scene.rowName[k], hs = Math.min(0.2, 0.84 / (nm.length * 0.5)), tw = nm.length * hs / 2;
        text(nm, scene.rowX0[k] - 0.033, 1.72 - hs / 2, scene.rowZ[k] - tw / 2, 2, hs, 6);
        text(nm, scene.rowX1[k] + 0.033, 1.72 - hs / 2, scene.rowZ[k] + tw / 2, 3, hs, 6);
      }
      staticTextBuf = G.staticBuffer(gl, new Uint8Array(ab, 0, Math.max(16, nStaticGlyphs * 16)));
    })();
    t1 = performance.now(); timing.staticBuffersMs = t1 - t0; t0 = t1;

    // ------------------------------------------------------------------ cables
    // lines: 20 bytes per vertex (pos, rgba, distance). ribbons: 36 bytes per segment instance.
    // "Down" cables are written at the end of both buffers so they can use the dashed program.
    var nSegSolid = 0, nSegDash = 0, lineVBO, ribbonInst;
    (function () {
      var pts = new Float32Array(24), c, n, nC = scene.nCables, ch = scene.cableHealth, ci;
      var level = new Float32Array(nC), order = [];
      for (c = 0; c < nC; c++) {
        n = scene.cablePath(c, pts) - 1; level[c] = pts[7]; order.push(c);
        if (ch[c] === 2) nSegDash += n; else nSegSolid += n;
      }
      // Lowest tray level first: seen from the floor, lower cables hide higher ones, so drawing them
      // first lets the depth test reject most of the bundle before shading (free front-to-back order).
      order.sort(function (a, b) { return level[a] - level[b] || a - b; });
      var nSeg = nSegSolid + nSegDash;
      var lab = new ArrayBuffer(Math.max(1, nSeg) * 40), lf = new Float32Array(lab), lu = new Uint8Array(lab);
      var rab = new ArrayBuffer(Math.max(1, nSeg) * 36), rf = new Float32Array(rab), ru = new Uint8Array(rab);
      var sSolid = 0, sDash = nSegSolid;
      var base = [[0.17, 0.60, 0.44], [0.98, 0.66, 0.10], [1.00, 0.22, 0.16], [0.56, 0.57, 0.62]];
      for (ci = 0; ci < nC; ci++) {
        c = order[ci];
        n = scene.cablePath(c, pts);
        var hlt = ch[c], b = base[hlt], vary = hlt === 0 ? 0.62 + 0.55 * (RW.hash2(c, 21) / 4294967296) : 1.0;
        var cr = Math.min(255, b[0] * vary * 255), cg = Math.min(255, b[1] * vary * 255), cb = Math.min(255, b[2] * vary * 255);
        var dist = 0;
        for (var s = 0; s < n - 1; s++) {
          var ax = pts[s * 3], ay = pts[s * 3 + 1], az = pts[s * 3 + 2], bx = pts[s * 3 + 3], by = pts[s * 3 + 4], bz = pts[s * 3 + 5];
          var len = Math.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay) + (bz - az) * (bz - az));
          var si = hlt === 2 ? sDash++ : sSolid++;
          var o = si * 10, q = si * 40;
          lf[o] = ax; lf[o + 1] = ay; lf[o + 2] = az; lu[q + 12] = cr; lu[q + 13] = cg; lu[q + 14] = cb; lu[q + 15] = 255; lf[o + 4] = dist;
          lf[o + 5] = bx; lf[o + 6] = by; lf[o + 7] = bz; lu[q + 32] = cr; lu[q + 33] = cg; lu[q + 34] = cb; lu[q + 35] = 255; lf[o + 9] = dist + len;
          o = si * 9; q = si * 36;
          rf[o] = ax; rf[o + 1] = ay; rf[o + 2] = az; rf[o + 3] = bx; rf[o + 4] = by; rf[o + 5] = bz;
          ru[q + 24] = cr; ru[q + 25] = cg; ru[q + 26] = cb; ru[q + 27] = 255; rf[o + 7] = dist; rf[o + 8] = dist + len;
          dist += len;
        }
      }
      lineVBO = G.staticBuffer(gl, lab);
      ribbonInst = G.staticBuffer(gl, rab);
    })();
    t1 = performance.now(); timing.cableBuffersMs = t1 - t0; t0 = t1;

    var floorVBO = G.staticBuffer(gl, new Float32Array([-6, -6, scene.hallW + 6, -6, -6, scene.hallD + 6, scene.hallW + 6, scene.hallD + 6]));

    // ------------------------------------------------------------------ components: streamed per rack
    // Each rack owns a fixed slice of its row's two dynamic buffers (markers, label glyphs). A dry run
    // sizes the slices; a slice is generated and uploaded when the rack comes within the draw distance
    // and forgotten when it leaves, so walking pays the real build + bufferSubData cost.
    var compCount = new Int32Array(nR), glyphCount = new Int32Array(nR), compOff = new Int32Array(nR), glyphOff = new Int32Array(nR);
    var rowCompBuf = [], rowGlyphBuf = [];
    var lab = new Uint8Array(32), lay = scene.lay;
    var scratchC = null, scratchCf = null, scratchCu8 = null, scratchCu16 = null;
    var scratchG = null, scratchGf = null, scratchGu8 = null, scratchGu16 = null;
    var builtC = 0, builtG = 0;
    function buildRack(rk, write, withGlyphs) {
      var nC = 0, nG = 0, x0 = rackX0[rk];
      for (var it = rackItem0[rk]; it < rackItem0[rk + 1]; it++) {
        scene.setLayout(it);
        var n = lay.n, nz = lay.nz, z = lay.faceZ + nz * 0.003, dirBits = (nz > 0 ? 0 : 1) << 4;
        var iconCode = itemKind[it] === C.VM ? 2 : 1, gh = lay.gh, adv = gh / 2;
        var iconH = Math.round(lay.icon * 10000), glyphH = Math.round(gh * 10000);
        for (var jj = 0; jj < n; jj++) {
          var len = scene.compInfo(it, jj, lab);
          if (write) {
            scene.compCell(jj);
            var o = nC * 4, q = nC * 16 + 12;
            scratchCf[o] = nz > 0 ? x0 + lay.iconU : x0 + C.RACK_W - lay.iconU; scratchCf[o + 1] = lay.iconY; scratchCf[o + 2] = z;
            scratchCu8[q] = iconCode; scratchCu8[q + 1] = scene.cHealth | dirBits | 64; scratchCu16[nC * 8 + 7] = iconH;
            if (withGlyphs) {
              var lu = lay.over ? lay.cellU + (lay.cw - len * adv) / 2 : lay.labelU, ly = lay.labelY;
              for (var m = 0; m < len; m++) {
                var code = lab[m];
                if (code !== 32) {
                  var uu = lu + m * adv;
                  o = nG * 4; q = nG * 16 + 12;
                  scratchGf[o] = nz > 0 ? x0 + uu : x0 + C.RACK_W - uu; scratchGf[o + 1] = ly; scratchGf[o + 2] = z;
                  scratchGu8[q] = code; scratchGu8[q + 1] = 4 | dirBits; scratchGu16[nG * 8 + 7] = glyphH;
                  nG++;
                }
              }
            }
          } else {
            for (var mm = 0; mm < len; mm++) if (lab[mm] !== 32) nG++;
          }
          nC++;
        }
      }
      builtC = nC; builtG = nG;
    }
    var totalComps = 0, totalGlyphs = 0, maxC = 1, maxG = 1;
    (function () {
      for (r = 0; r < nR; r++) {
        buildRack(r, false, false);
        compCount[r] = builtC; glyphCount[r] = builtG;
        totalComps += builtC; totalGlyphs += builtG;
        if (builtC > maxC) maxC = builtC; if (builtG > maxG) maxG = builtG;
      }
      for (k = 0; k < nRows; k++) {
        var oc = 0, og = 0;
        for (r = rowRack0[k]; r < rowRack0[k] + rowN[k]; r++) { compOff[r] = oc; glyphOff[r] = og; oc += compCount[r]; og += glyphCount[r]; }
        var bc = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bc); gl.bufferData(gl.ARRAY_BUFFER, Math.max(16, oc * 16), gl.DYNAMIC_DRAW);
        var bg = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bg); gl.bufferData(gl.ARRAY_BUFFER, Math.max(16, og * 16), gl.DYNAMIC_DRAW);
        rowCompBuf.push(bc); rowGlyphBuf.push(bg);
      }
      scratchC = new ArrayBuffer(maxC * 16); scratchCf = new Float32Array(scratchC); scratchCu8 = new Uint8Array(scratchC); scratchCu16 = new Uint16Array(scratchC);
      scratchG = new ArrayBuffer(maxG * 16); scratchGf = new Float32Array(scratchG); scratchGu8 = new Uint8Array(scratchG); scratchGu16 = new Uint16Array(scratchG);
    })();
    t1 = performance.now(); timing.componentDryRunMs = t1 - t0; t0 = t1;

    var loaded = new Uint8Array(nR);     // bit 0: markers uploaded, bit 1: label glyphs uploaded
    function ensureRack(rk, wantLabels, st) {
      var needC = (loaded[rk] & 1) === 0, needG = wantLabels && (loaded[rk] & 2) === 0;
      if (!needC && !needG) return;
      buildRack(rk, true, needG);
      var row = rackRow[rk];
      if (needC) {
        gl.bindBuffer(gl.ARRAY_BUFFER, rowCompBuf[row]);
        gl.bufferSubData(gl.ARRAY_BUFFER, compOff[rk] * 16, scratchCu8, 0, compCount[rk] * 16);
        loaded[rk] |= 1; st.streamBytes += compCount[rk] * 16;
      }
      if (needG) {
        if (builtG !== glyphCount[rk]) RW.fail('glyph count mismatch in rack ' + rk);
        gl.bindBuffer(gl.ARRAY_BUFFER, rowGlyphBuf[row]);
        gl.bufferSubData(gl.ARRAY_BUFFER, glyphOff[rk] * 16, scratchGu8, 0, glyphCount[rk] * 16);
        loaded[rk] |= 2; st.streamBytes += glyphCount[rk] * 16;
      }
      st.streamed++;
    }

    // ------------------------------------------------------------------ vertex array objects
    function attr(loc, size, type, norm, stride, off, divisor) {
      gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, type, norm, stride, off); gl.vertexAttribDivisor(loc, divisor);
    }
    var vaoBox = gl.createVertexArray(); gl.bindVertexArray(vaoBox);
    gl.bindBuffer(gl.ARRAY_BUFFER, cubeVBO); attr(0, 3, gl.FLOAT, false, 24, 0, 0); attr(1, 3, gl.FLOAT, false, 24, 12, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, boxInst); attr(2, 3, gl.FLOAT, false, 28, 0, 1); attr(3, 3, gl.FLOAT, false, 28, 12, 1); attr(4, 4, gl.UNSIGNED_BYTE, true, 28, 24, 1);

    var vaoQuad = gl.createVertexArray(); gl.bindVertexArray(vaoQuad);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadCenteredVBO); attr(0, 2, gl.FLOAT, false, 8, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadInst); attr(1, 3, gl.FLOAT, false, 16, 0, 1); attr(2, 4, gl.UNSIGNED_BYTE, true, 16, 12, 1);

    var vaoGlyph = gl.createVertexArray(); gl.bindVertexArray(vaoGlyph);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad01VBO); attr(0, 2, gl.FLOAT, false, 8, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, staticTextBuf); attr(1, 3, gl.FLOAT, false, 16, 0, 1); attr(2, 4, gl.UNSIGNED_BYTE, true, 16, 12, 1);

    var vaoLine = gl.createVertexArray(); gl.bindVertexArray(vaoLine);
    gl.bindBuffer(gl.ARRAY_BUFFER, lineVBO); attr(0, 3, gl.FLOAT, false, 20, 0, 0); attr(1, 4, gl.UNSIGNED_BYTE, true, 20, 12, 0); attr(2, 1, gl.FLOAT, false, 20, 16, 0);

    var vaoRibbon = gl.createVertexArray(); gl.bindVertexArray(vaoRibbon);
    gl.bindBuffer(gl.ARRAY_BUFFER, ribbonCornerVBO); attr(0, 2, gl.FLOAT, false, 8, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, ribbonInst); attr(1, 3, gl.FLOAT, false, 36, 0, 1); attr(2, 3, gl.FLOAT, false, 36, 12, 1);
    attr(3, 4, gl.UNSIGNED_BYTE, true, 36, 24, 1); attr(4, 2, gl.FLOAT, false, 36, 28, 1);

    var vaoFloor = gl.createVertexArray(); gl.bindVertexArray(vaoFloor);
    gl.bindBuffer(gl.ARRAY_BUFFER, floorVBO); attr(0, 2, gl.FLOAT, false, 8, 0, 0);
    gl.bindVertexArray(null);
    t1 = performance.now(); timing.vaoMs = t1 - t0; t0 = t1;

    // ------------------------------------------------------------------ per-frame state (all preallocated)
    var planes = new Float32Array(24), vis = new Uint8Array(nR), compDraw = new Uint8Array(nR);
    var brA = new Int32Array(nR + 1), brB = new Int32Array(nR + 1), brD = new Float32Array(nR + 1), nBR = 0;
    var crRow = new Int32Array(nR + 1), crA = new Int32Array(nR + 1), crB = new Int32Array(nR + 1), nCR = 0;
    var palHealth = new Float32Array(12), palGlyph = new Float32Array(24);
    for (i = 0; i < 4; i++) for (j = 0; j < 3; j++) { palHealth[i * 3 + j] = HRGB[i][j]; palGlyph[i * 3 + j] = HRGB[i][j]; }
    palGlyph.set([0.93, 0.95, 0.97], 12);   // 4: component label text
    palGlyph.set([0.80, 0.86, 0.95], 15);   // 5: rack label text
    palGlyph.set([1.00, 0.86, 0.35], 18);   // 6: row sign text
    palGlyph.set([0.60, 0.62, 0.66], 21);   // 7: spare
    var ST = null;

    function extractPlanes(m) {
      var p = planes;
      p[0] = m[3] + m[0]; p[1] = m[7] + m[4]; p[2] = m[11] + m[8]; p[3] = m[15] + m[12];        // left
      p[4] = m[3] - m[0]; p[5] = m[7] - m[4]; p[6] = m[11] - m[8]; p[7] = m[15] - m[12];        // right
      p[8] = m[3] + m[1]; p[9] = m[7] + m[5]; p[10] = m[11] + m[9]; p[11] = m[15] + m[13];      // bottom
      p[12] = m[3] - m[1]; p[13] = m[7] - m[5]; p[14] = m[11] - m[9]; p[15] = m[15] - m[13];    // top
      p[16] = m[3] + m[2]; p[17] = m[7] + m[6]; p[18] = m[11] + m[10]; p[19] = m[15] + m[14];   // near
      p[20] = m[3] - m[2]; p[21] = m[7] - m[6]; p[22] = m[11] - m[10]; p[23] = m[15] - m[14];   // far
    }
    function rackVisible(rk) {
      var x0 = rackX0[rk], x1 = x0 + 0.6, z0 = rackZ[rk] - 0.62, z1 = rackZ[rk] + 0.62;
      for (var n = 0; n < 24; n += 4) {
        var a = planes[n], b = planes[n + 1], c = planes[n + 2];
        if (a * (a > 0 ? x1 : x0) + b * (b > 0 ? 2.16 : 0) + c * (c > 0 ? z1 : z0) + planes[n + 3] < 0) return 0;
      }
      return 1;
    }
    // Distance (in the floor plane) from the camera to a rack's rear face, against the component draw
    // distance. 2: in range and the camera is on the rear side, 1: in range but the rear face is turned
    // away, 0: just outside (keep the uploaded slice), -1: beyond the unload distance.
    // Kept as a small per-rack function so the JIT optimises it early and it allocates nothing.
    function compRange(rk, cx, cz, r2, u2) {
      var x0 = rackX0[rk], f = rackFacing[rk], dz = cz - (rackZ[rk] - f * 0.6);
      var dx = cx < x0 ? x0 - cx : cx > x0 + 0.6 ? cx - x0 - 0.6 : 0, d2 = dx * dx + dz * dz;
      if (d2 <= r2) return dz * f < 0 ? 2 : 1;
      return d2 > u2 ? -1 : 0;
    }
    function drawBoxRange(first, count) {
      if (count <= 0) return;
      var off = first * 28;
      gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 28, off);
      gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 28, off + 12);
      gl.vertexAttribPointer(4, 4, gl.UNSIGNED_BYTE, true, 28, off + 24);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, count);
      ST.draws++; ST.inst += count; ST.verts += count * 36;
    }
    function drawQuadRange(first, count) {
      if (count <= 0) return;
      var off = first * 16;
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 16, off);
      gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, 16, off + 12);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      ST.draws++; ST.inst += count; ST.verts += count * 4;
    }
    function drawGlyphRange(buf, first, count) {
      if (count <= 0) return;
      var off = first * 16;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 16, off);
      gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, 16, off + 12);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      ST.draws++; ST.inst += count; ST.verts += count * 4;
    }
    function drawRibbonRange(first, count) {
      if (count <= 0) return;
      var off = first * 36;
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, off);
      gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 36, off + 12);
      gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, 36, off + 24);
      gl.vertexAttribPointer(4, 2, gl.FLOAT, false, 36, off + 28);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      ST.draws++; ST.inst += count; ST.verts += count * 4;
    }
    function addRange(a, b, cx, cz) {
      var mx = (rackX0[a] + rackX0[b - 1] + 0.6) * 0.5 - cx, mz = rackZ[a] - cz, d = mx * mx + mz * mz, n = nBR++;
      while (n > 0 && brD[n - 1] > d) { brA[n] = brA[n - 1]; brB[n] = brB[n - 1]; brD[n] = brD[n - 1]; n--; }   // keep sorted near to far
      brA[n] = a; brB[n] = b; brD[n] = d;
    }

    // ------------------------------------------------------------------ draw one frame
    // cam: { x, y, z, view, proj, vp (Float32Array 16), vw, vh, near }; S: settings; st: stats (written)
    R.draw = function (cam, time, S, st) {
      var rk, n, row, a, b, start, v;
      ST = st;
      st.draws = 0; st.inst = 0; st.verts = 0; st.comps = 0; st.labels = 0; st.glyphs = 0; st.racksVis = 0; st.streamed = 0; st.streamBytes = 0;
      var cull = S.cull, cx = cam.x, cz = cam.z;

      // --- visibility: racks against the view frustum, merged into runs per row, nearest run first
      nBR = 0;
      if (cull) {
        extractPlanes(cam.vp);
        for (row = 0; row < nRows; row++) {
          a = rowRack0[row]; b = a + rowN[row]; start = -1;
          for (rk = a; rk < b; rk++) {
            v = rackVisible(rk); vis[rk] = v;
            if (v) { st.racksVis++; if (start < 0) start = rk; }
            else if (start >= 0) { addRange(start, rk, cx, cz); start = -1; }
          }
          if (start >= 0) addRange(start, b, cx, cz);
        }
      } else {
        st.racksVis = nR;
      }

      // --- components: stream racks within the draw distance, pick the ones to draw
      nCR = 0;
      if (S.components) {
        var dist = S.dist, r2 = dist * dist, u2 = (dist + 1) * (dist + 1), wantLabels = S.labels;
        for (row = 0; row < nRows; row++) {
          a = rowRack0[row]; b = a + rowN[row]; start = -1;
          for (rk = a; rk < b; rk++) {
            var cs = compRange(rk, cx, cz, r2, u2), on = 0;
            if (cs > 0) {
              ensureRack(rk, wantLabels, st);
              on = cull ? (cs === 2 && vis[rk] ? 1 : 0) : 1;        // culled: off-screen, or rear face turned away
            } else if (cs < 0) loaded[rk] = 0;
            compDraw[rk] = on;
            if (on) { st.comps += compCount[rk]; if (wantLabels) { st.labels += compCount[rk]; st.glyphs += glyphCount[rk]; } if (start < 0) start = rk; }
            else if (start >= 0) { crRow[nCR] = row; crA[nCR] = start; crB[nCR] = rk; nCR++; start = -1; }
          }
          if (start >= 0) { crRow[nCR] = row; crA[nCR] = start; crB[nCR] = b; nCR++; }
        }
      }

      gl.viewport(0, 0, cam.vw, cam.vh);
      gl.clearColor(FOG[0], FOG[1], FOG[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND);

      // --- 1. boxes
      gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
      gl.useProgram(pBox.prog);
      gl.uniformMatrix4fv(pBox.u.u_vp, false, cam.vp);
      gl.uniform3f(pBox.u.u_cam, cam.x, cam.y, cam.z);
      gl.uniform3f(pBox.u.u_fog, FOG[0], FOG[1], FOG[2]);
      gl.uniform1f(pBox.u.u_time, time);
      gl.uniform1f(pBox.u.u_blink, S.blink ? 1 : 0);
      gl.bindVertexArray(vaoBox);
      gl.bindBuffer(gl.ARRAY_BUFFER, boxInst);
      if (cull) {
        for (n = 0; n < nBR; n++) drawBoxRange(boxFirst[brA[n]], boxFirst[brB[n]] - boxFirst[brA[n]]);
        drawBoxRange(boxFirst[nR], nExtraBoxes);
      } else drawBoxRange(0, nBoxes);
      gl.disable(gl.CULL_FACE);

      // --- 2. cables: every cable, every frame, no distance or frustum culling
      if (S.cables) {
        var pS, pD;
        if (S.ribbons) {
          pS = pRibbon; pD = pRibbonDash;
          gl.bindVertexArray(vaoRibbon);
          gl.bindBuffer(gl.ARRAY_BUFFER, ribbonInst);
          for (n = 0; n < 2; n++) {
            var pr = n === 0 ? pS : pD;
            if (n === 1 && nSegDash === 0) break;
            gl.useProgram(pr.prog);
            gl.uniformMatrix4fv(pr.u.u_view, false, cam.view);
            gl.uniformMatrix4fv(pr.u.u_proj, false, cam.proj);
            gl.uniform2f(pr.u.u_viewport, cam.vw, cam.vh);
            gl.uniform1f(pr.u.u_width, 0.006);
            gl.uniform1f(pr.u.u_minPx, 1.5);
            gl.uniform1f(pr.u.u_near, cam.near);
            gl.uniform3f(pr.u.u_fog, FOG[0], FOG[1], FOG[2]);
            if (n === 0) drawRibbonRange(0, nSegSolid); else drawRibbonRange(nSegSolid, nSegDash);
          }
        } else {
          gl.bindVertexArray(vaoLine);
          gl.useProgram(pLine.prog);
          gl.uniformMatrix4fv(pLine.u.u_vp, false, cam.vp);
          gl.uniform3f(pLine.u.u_fog, FOG[0], FOG[1], FOG[2]);
          if (nSegSolid > 0) { gl.drawArrays(gl.LINES, 0, nSegSolid * 2); st.draws++; st.verts += nSegSolid * 2; }
          if (nSegDash > 0) {
            gl.useProgram(pLineDash.prog);
            gl.uniformMatrix4fv(pLineDash.u.u_vp, false, cam.vp);
            gl.uniform3f(pLineDash.u.u_fog, FOG[0], FOG[1], FOG[2]);
            gl.drawArrays(gl.LINES, nSegSolid * 2, nSegDash * 2); st.draws++; st.verts += nSegDash * 2;
          }
        }
      }

      // --- 3. floor (after the opaque geometry so early depth rejection saves fill)
      gl.useProgram(pFloor.prog);
      gl.uniformMatrix4fv(pFloor.u.u_vp, false, cam.vp);
      gl.uniform3f(pFloor.u.u_cam, cam.x, cam.y, cam.z);
      gl.uniform3f(pFloor.u.u_fog, FOG[0], FOG[1], FOG[2]);
      gl.bindVertexArray(vaoFloor);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); st.draws++; st.verts += 4;

      // --- 4. LEDs and VM markers
      gl.useProgram(pQuad.prog);
      gl.uniformMatrix4fv(pQuad.u.u_vp, false, cam.vp);
      gl.uniform2f(pQuad.u.u_viewport, cam.vw, cam.vh);
      gl.uniform1f(pQuad.u.u_pxScale, cam.proj[5] * cam.vh * 0.5);
      gl.uniform1f(pQuad.u.u_minPx, 1.0);
      gl.uniform1f(pQuad.u.u_time, time);
      gl.uniform1f(pQuad.u.u_blink, S.blink ? 1 : 0);
      gl.uniform3fv(pQuad.u.u_pal, palHealth);
      gl.uniform3f(pQuad.u.u_fog, FOG[0], FOG[1], FOG[2]);
      gl.bindVertexArray(vaoQuad);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadInst);
      if (cull) { for (n = 0; n < nBR; n++) drawQuadRange(quadFirst[brA[n]], quadFirst[brB[n]] - quadFirst[brA[n]]); }
      else drawQuadRange(0, nQuads);

      // --- 5. text and component markers (alpha blended decals, depth tested, no depth writes)
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      gl.useProgram(pGlyph.prog);
      gl.uniformMatrix4fv(pGlyph.u.u_vp, false, cam.vp);
      gl.uniform3fv(pGlyph.u.u_pal, palGlyph);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, atlas); gl.uniform1i(pGlyph.u.u_atlas, 0);
      gl.bindVertexArray(vaoGlyph);
      drawGlyphRange(staticTextBuf, 0, nStaticGlyphs);
      if (S.components) {
        for (n = 0; n < nCR; n++) {
          a = crA[n]; b = crB[n] - 1;
          drawGlyphRange(rowCompBuf[crRow[n]], compOff[a], compOff[b] + compCount[b] - compOff[a]);
        }
        if (S.labels) {
          for (n = 0; n < nCR; n++) {
            a = crA[n]; b = crB[n] - 1;
            drawGlyphRange(rowGlyphBuf[crRow[n]], glyphOff[a], glyphOff[b] + glyphCount[b] - glyphOff[a]);
          }
        }
      }
      gl.depthMask(true); gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
    };

    R.warm = function (cam) { extractPlanes(cam.vp); return rackVisible(0) + compRange(0, cam.x, cam.z, 100, 121); };

    R.info = {
      boxInstances: nBoxes, ledQuads: nLeds, vmMarkerQuads: nVmMarkers, staticGlyphs: nStaticGlyphs,
      cableSegments: nSegSolid + nSegDash, cableSegmentsDashed: nSegDash,
      cableLineVertices: (nSegSolid + nSegDash) * 2, cableRibbonVertices: (nSegSolid + nSegDash) * 4,
      cableLineBufferBytes: (nSegSolid + nSegDash) * 40, cableRibbonBufferBytes: (nSegSolid + nSegDash) * 36,
      componentMarkersTotal: totalComps, componentLabelGlyphsTotal: totalGlyphs,
      componentBufferBytesReserved: (totalComps + totalGlyphs) * 16,
      maxComponentsInOneRack: maxC, maxLabelGlyphsInOneRack: maxG
    };
    return R;
  };
})();

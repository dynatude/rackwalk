/* Rackwalk hall-renderer spike - deterministic scene generation.
 * Throwaway feasibility code, not product code. Classic script (works from file://).
 * Everything here is plain data in typed arrays; no rendering. */
(function () {
  'use strict';
  var RW = window.RW = window.RW || {};

  var C = RW.C = {
    RACK_W: 0.6, RACK_D: 1.2, RACK_H: 2.0,
    ROW_MAX: 20,          // racks per row at most
    ROW_PITCH: 3.0,       // rack depth 1.2 m + shared aisle 1.8 m
    MARGIN: 2.0,          // perimeter aisle
    CENTER_AISLE: 2.4,    // cross aisle between the two columns of rows
    SLOT_Y0: 0.1, SLOT_SPAN: 1.8,
    FACE_INSET: 0.02,     // server faces sit 2 cm inside the rack frame
    TRAY_Y: 2.30,         // underside of the overhead cable trays
    EYE: 1.7,
    HOST: 0, VM: 1, LEAF: 2, SPINE: 3,
    COMP_U0: 0.09, COMP_UW: 0.43   // area of a rear face used by components (metres from the viewer's left edge)
  };

  function mulberry32(a) {
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash2(a, b) {
    var h = Math.imul(a | 0, 0x9E3779B1) ^ Math.imul((b | 0) + 0x7F4A7C15, 0x85EBCA77);
    h ^= h >>> 15; h = Math.imul(h, 0x2C1B3C6D);
    h ^= h >>> 12; h = Math.imul(h, 0x297A2D39);
    h ^= h >>> 15;
    return h >>> 0;
  }
  RW.hash2 = hash2;

  // 97% healthy (0), 2% degraded (1), 0.5% critical (2), 0.5% unknown (3)
  function healthFromUnit(r) { return r < 0.97 ? 0 : r < 0.99 ? 1 : r < 0.995 ? 2 : 3; }
  var H_RANK = [0, 2, 3, 1];   // healthy < unknown < degraded < critical

  function codes(s) { var a = []; for (var i = 0; i < s.length; i++) a.push(s.charCodeAt(i)); return a; }
  function putCodes(buf, p, arr) { for (var i = 0; i < arr.length; i++) buf[p++] = arr[i]; return p; }
  function putInt(buf, p, v) {
    if (v >= 100) { buf[p++] = 48 + ((v / 100) | 0); v %= 100; buf[p++] = 48 + ((v / 10) | 0); buf[p++] = 48 + (v % 10); }
    else if (v >= 10) { buf[p++] = 48 + ((v / 10) | 0); buf[p++] = 48 + (v % 10); }
    else buf[p++] = 48 + v;
    return p;
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  var STATE_PORT = [codes('Up'), codes('Degr'), codes('Down'), codes('Unk')];
  var STATE_VIF = [codes('Conn'), codes('Degr'), codes('Disc'), codes('Unk')];
  var SPEEDS = [codes('10G'), codes('25G'), codes('100G')];

  RW.generateScene = function (scale, seed) {
    var HOST = C.HOST, VM = C.VM, LEAF = C.LEAF, SPINE = C.SPINE;
    var rnd = mulberry32(seed >>> 0);
    var nAZ = 4, PPH = 8, VPV = 4;
    var hostsTotal = Math.max(nAZ, Math.round(2000 * scale));
    var vmsTotal = Math.max(nAZ, Math.round(20000 * scale));
    var L = Math.max(8, Math.round(100 * scale));     // leaf switches per AZ (>= 8 so a host's 8 ports reach 8 different leaves)
    var S = Math.max(2, Math.round(16 * scale));      // spine switches
    var nLeaf = L * nAZ;
    var i, j, az, rem;

    // ---------------------------------------------------------------- racks and rows
    var rackList = [], rowList = [], colRows = [0, 0], hostsAZ = [], vmsAZ = [];
    function addRows(azId, col, racks) {
      for (var a = 0; a < racks.length; a += C.ROW_MAX) {
        var n = Math.min(C.ROW_MAX, racks.length - a);
        var row = { col: col, k: col < 2 ? colRows[col]++ : 0, az: azId, rack0: rackList.length, n: n };
        for (var b = 0; b < n; b++) { var rk = racks[a + b]; rk.row = rowList.length; rk.pos = b; rackList.push(rk); }
        rowList.push(row);
      }
    }
    for (az = 0; az < nAZ; az++) {
      var nh = Math.floor(hostsTotal / nAZ) + (az < hostsTotal % nAZ ? 1 : 0);
      var nv = Math.floor(vmsTotal / nAZ) + (az < vmsTotal % nAZ ? 1 : 0);
      hostsAZ.push(nh); vmsAZ.push(nv);
      var racks = [];
      for (rem = nh; rem > 0; rem -= 20) racks.push({ kind: HOST, az: az, n: Math.min(20, rem) });
      for (rem = nv; rem > 0; rem -= 40) racks.push({ kind: VM, az: az, n: Math.min(40, rem) });
      var nNet = Math.max(1, Math.ceil(L / 40));
      for (i = 0; i < nNet; i++) racks.push({ kind: LEAF, az: az, n: Math.floor(L / nNet) + (i < L % nNet ? 1 : 0) });
      addRows(az, az >> 1, racks);     // AZ 0,1 stack in column 0; AZ 2,3 in column 1
    }
    var kSpine = Math.max(colRows[0], colRows[1]);
    var spineRacks = [];
    for (rem = S; rem > 0; rem -= 20) spineRacks.push({ kind: SPINE, az: -1, n: Math.min(20, rem) });   // a spine takes two slots
    var spineRow0 = rowList.length;
    addRows(-1, 2, spineRacks);
    for (i = spineRow0; i < rowList.length; i++) rowList[i].k = kSpine + (i - spineRow0);
    var kLast = rowList[rowList.length - 1].k;

    var nRows = rowList.length, nRacks = rackList.length;
    var rowLenMax = C.ROW_MAX * C.RACK_W;
    var hallW = 2 * C.MARGIN + 2 * rowLenMax + C.CENTER_AISLE;
    var hallD = C.MARGIN + C.RACK_D + kLast * C.ROW_PITCH + C.MARGIN;
    var xC = C.MARGIN + rowLenMax + C.CENTER_AISLE / 2;

    var rowCol = new Int8Array(nRows), rowK = new Int16Array(nRows), rowAZ = new Int8Array(nRows);
    var rowX0 = new Float32Array(nRows), rowX1 = new Float32Array(nRows), rowZ = new Float32Array(nRows);
    var rowFacing = new Int8Array(nRows), rowRack0 = new Int32Array(nRows), rowN = new Int32Array(nRows);
    var rowName = [];
    for (i = 0; i < nRows; i++) {
      var rw = rowList[i], len = rw.n * C.RACK_W;
      rowCol[i] = rw.col; rowK[i] = rw.k; rowAZ[i] = rw.az; rowRack0[i] = rw.rack0; rowN[i] = rw.n;
      rowX0[i] = rw.col === 0 ? C.MARGIN : rw.col === 1 ? C.MARGIN + rowLenMax + C.CENTER_AISLE : xC - len / 2;
      rowX1[i] = rowX0[i] + len;
      rowZ[i] = C.MARGIN + C.RACK_D / 2 + rw.k * C.ROW_PITCH;
      rowFacing[i] = (rw.k % 2 === 0) ? 1 : -1;      // even rows face +Z, odd rows face -Z: fronts share an aisle, rears share an aisle
      rowName.push((rw.az < 0 ? 'SPINE' : 'AZ' + (rw.az + 1)) + ' R' + pad2(i + 1));
    }

    var rackX0 = new Float32Array(nRacks), rackZ = new Float32Array(nRacks), rackFacing = new Int8Array(nRacks);
    var rackKind = new Uint8Array(nRacks), rackAZ = new Int8Array(nRacks), rackRow = new Int32Array(nRacks);
    var rackPos = new Int32Array(nRacks), rackItem0 = new Int32Array(nRacks + 1), rackWorst = new Uint8Array(nRacks);
    var rackLabel = [];
    var nItems = 0;
    for (i = 0; i < nRacks; i++) nItems += rackList[i].n;

    var itemRack = new Int32Array(nItems), itemKind = new Uint8Array(nItems), itemHealth = new Uint8Array(nItems);
    var itemY = new Float32Array(nItems), itemH = new Float32Array(nItems), itemIdx = new Int32Array(nItems);
    var hostItem = new Int32Array(hostsTotal), hostAZ = new Uint8Array(hostsTotal), hostAZ0 = new Int32Array(nAZ);
    var vmItem = new Int32Array(vmsTotal), leafItem = new Int32Array(nLeaf), spineItem = new Int32Array(S);
    var leafInAZ = new Int32Array(nAZ);
    var nHost = 0, nVm = 0, nSp = 0, it = 0;
    var healthCount = [0, 0, 0, 0];
    var KIND_NAME = ['HOST', 'VM', 'NET', 'NET'];
    var hostAZseen = [false, false, false, false];
    var nHostRacks = 0, nVmRacks = 0, nNetRacks = 0;

    for (i = 0; i < nRacks; i++) {
      var rk = rackList[i], row = rk.row;
      rackX0[i] = rowX0[row] + rk.pos * C.RACK_W;
      rackZ[i] = rowZ[row]; rackFacing[i] = rowFacing[row];
      rackKind[i] = rk.kind; rackAZ[i] = rk.az; rackRow[i] = row; rackPos[i] = rk.pos;
      rackItem0[i] = it;
      rackLabel.push((rk.az < 0 ? 'SP' : 'A' + (rk.az + 1)) + '-R' + pad2(row + 1) + '-' + pad2(rk.pos + 1) + ' ' + KIND_NAME[rk.kind]);
      if (rk.kind === HOST) nHostRacks++; else if (rk.kind === VM) nVmRacks++; else nNetRacks++;
      var slotH = (rk.kind === HOST || rk.kind === SPINE) ? C.SLOT_SPAN / 20 : C.SLOT_SPAN / 40;
      var worst = 0;
      for (j = 0; j < rk.n; j++) {
        var h = healthFromUnit(rnd());
        itemRack[it] = i; itemKind[it] = rk.kind; itemHealth[it] = h;
        itemH[it] = slotH - 0.004;
        itemY[it] = C.SLOT_Y0 + C.SLOT_SPAN - (j + 0.5) * slotH;     // filled from the top of the rack
        if (rk.kind === HOST) {
          if (!hostAZseen[rk.az]) { hostAZseen[rk.az] = true; hostAZ0[rk.az] = nHost; }
          itemIdx[it] = nHost; hostItem[nHost] = it; hostAZ[nHost] = rk.az; nHost++;
        } else if (rk.kind === VM) { itemIdx[it] = nVm; vmItem[nVm] = it; nVm++; }
        else if (rk.kind === LEAF) { var lg = rk.az * L + leafInAZ[rk.az]++; itemIdx[it] = lg; leafItem[lg] = it; }
        else { itemIdx[it] = nSp; spineItem[nSp] = it; nSp++; }
        healthCount[h]++;
        if (H_RANK[h] > H_RANK[worst]) worst = h;
        it++;
      }
      rackWorst[i] = worst;
    }
    rackItem0[nRacks] = it;

    // ---------------------------------------------------------------- ports and cables (topology is arithmetic, nothing stored per port)
    // Host i of an AZ, port p: g = i*8+p goes to leaf (g mod L) of that AZ, leaf port floor(g / L).
    // Leaf lg, uplink u goes to spine u, spine port lg.
    var leafHostPorts = new Int32Array(nLeaf);
    var hostPorts = hostsTotal * PPH, leafPorts = 0;
    for (az = 0; az < nAZ; az++) {
      var G = hostsAZ[az] * PPH;
      for (i = 0; i < L; i++) {
        var cnt = i < G ? Math.floor((G - 1 - i) / L) + 1 : 0;
        leafHostPorts[az * L + i] = cnt; leafPorts += cnt + S;
      }
    }
    var spinePorts = S * nLeaf;
    var nHostCables = hostPorts, nCables = hostPorts + nLeaf * S;
    var cableHealth = new Uint8Array(nCables), cablesDown = 0;
    for (i = 0; i < nCables; i++) {
      cableHealth[i] = healthFromUnit(hash2(seed ^ 0xCAB1E5, i) / 4294967296);
      if (cableHealth[i] === 2) cablesDown++;
    }

    function compCount(item) {
      var k = itemKind[item];
      return k === HOST ? PPH : k === VM ? VPV : k === LEAF ? leafHostPorts[itemIdx[item]] + S : nLeaf;
    }

    // ---------------------------------------------------------------- component layout on a rear face
    // 'u' is measured in metres from the viewer's left edge of the rack when looking at that face.
    var lay = { cols: 1, rows: 1, cw: 0, ch: 0, icon: 0, gh: 0, over: false, n: 0, nz: 1, x0: 0, faceZ: 0, yTop: 0,
                iconU: 0, iconY: 0, labelU: 0, labelY: 0, cellU: 0 };
    function setLayout(item) {
      var kind = itemKind[item], n = compCount(item), h = itemH[item];
      var rows, maxChars = 8, over = false;
      if (kind === HOST) rows = 2;
      else if (kind === VM) { rows = 1; maxChars = 17; }
      else if (kind === LEAF) { rows = 2; over = true; }
      else { rows = 8; over = true; }
      var cols = Math.max(1, Math.ceil(n / rows));
      var cw = C.COMP_UW / cols, ch = (h - 0.006) / rows, icon, gh;
      if (over) { icon = Math.min(ch * 0.45, cw * 0.8); gh = Math.min(ch * 0.42, cw * 0.95 / (maxChars * 0.5)); }
      else { icon = Math.min(ch * 0.7, cw * 0.22); gh = Math.min(ch * 0.55, (cw - icon - 0.008) / (maxChars * 0.5)); }
      lay.gh = Math.max(1, Math.round(gh * 10000)) / 10000;       // stored on the GPU in 0.1 mm units
      lay.icon = Math.max(1, Math.round(icon * 10000)) / 10000;
      lay.cols = cols; lay.rows = rows; lay.cw = cw; lay.ch = ch; lay.over = over; lay.n = n;
      var r = itemRack[item], nz = -rackFacing[r];
      lay.nz = nz; lay.x0 = rackX0[r];
      lay.faceZ = rackZ[r] + nz * (C.RACK_D / 2 - C.FACE_INSET);
      lay.yTop = itemY[item] + h / 2 - 0.003;
    }
    function compCell(jj) {
      var col = jj % lay.cols, row = (jj / lay.cols) | 0;
      var u0 = C.COMP_U0 + col * lay.cw, yTop = lay.yTop - row * lay.ch;
      lay.cellU = u0;
      if (lay.over) {            // icon at the bottom of the cell, label centred above it
        lay.iconU = u0 + (lay.cw - lay.icon) / 2; lay.iconY = yTop - lay.ch + 0.0005;
        lay.labelY = lay.iconY + lay.icon + 0.0006; lay.labelU = u0;
      } else {                   // icon at the left of the cell, label to its right
        lay.iconU = u0 + 0.002; lay.iconY = yTop - lay.ch / 2 - lay.icon / 2;
        lay.labelU = lay.iconU + lay.icon + 0.004; lay.labelY = yTop - lay.ch / 2 - lay.gh / 2;
      }
    }

    // health + two-field label of component jj of an item; writes char codes into buf, returns the length
    var scene = {};
    function compInfo(item, jj, buf) {
      var kind = itemKind[item], idx = itemIdx[item], c, h, p;
      if (kind === VM) {
        var hs = hash2(seed ^ 0x51F1F, idx * VPV + jj), r = itemRack[item];
        h = healthFromUnit(hs / 4294967296);
        p = putCodes(buf, 0, STATE_VIF[h]); buf[p++] = 32;
        buf[p++] = 49; buf[p++] = 48; buf[p++] = 46;                 // "10."
        p = putInt(buf, p, rackAZ[r] + 1); buf[p++] = 46;
        p = putInt(buf, p, r % 250); buf[p++] = 46;
        p = putInt(buf, p, 1 + ((hs >>> 9) % 254));
      } else {
        if (kind === HOST) c = idx * PPH + jj;
        else if (kind === LEAF) {
          var hp = leafHostPorts[idx];
          if (jj < hp) c = hostAZ0[(idx / L) | 0] * PPH + jj * L + (idx % L);
          else c = nHostCables + idx * S + (jj - hp);
        } else c = nHostCables + jj * S + idx;
        h = cableHealth[c];
        p = putCodes(buf, 0, STATE_PORT[h]); buf[p++] = 32;
        p = putCodes(buf, p, c >= nHostCables ? SPEEDS[2] : SPEEDS[hash2(c, 77) & 1]);
      }
      scene.cHealth = h;
      return p;
    }

    // ---------------------------------------------------------------- cable routing
    var EA = { x: 0, y: 0, u: 0, nz: 1, x0: 0, faceZ: 0, row: 0 }, EB = { x: 0, y: 0, u: 0, nz: 1, x0: 0, faceZ: 0, row: 0 };
    function portEnd(item, jj, e) {
      setLayout(item); compCell(jj);
      var u = lay.iconU + lay.icon / 2;
      e.u = u; e.nz = lay.nz; e.x0 = lay.x0; e.faceZ = lay.faceZ;
      e.x = lay.nz > 0 ? lay.x0 + u : lay.x0 + C.RACK_W - u;
      e.y = lay.iconY; e.row = rackRow[itemRack[item]];
    }
    // Writes the polyline of cable c into out (x,y,z triples), returns the number of points (6 or 8).
    // port -> riser at the nearer rear corner of the rack -> up into the row tray -> along the row tray
    // -> (cross tray -> other row's tray) -> down the riser -> port.
    function cablePath(c, out) {
      var itemA, portA, itemB, portB;
      if (c < nHostCables) {
        var h = (c / PPH) | 0, p = c % PPH, a = hostAZ[h], g = (h - hostAZ0[a]) * PPH + p;
        itemA = hostItem[h]; portA = p;
        itemB = leafItem[a * L + (g % L)]; portB = (g / L) | 0;
      } else {
        var e = c - nHostCables, lg = (e / S) | 0, u = e % S;
        itemA = leafItem[lg]; portA = leafHostPorts[lg] + u;
        itemB = spineItem[u]; portB = lg;
      }
      portEnd(itemA, portA, EA); portEnd(itemB, portB, EB);
      var h1 = hash2(c, 11) / 4294967296, h2 = hash2(c, 12) / 4294967296, h3 = hash2(c, 13) / 4294967296;
      var h4 = hash2(c, 14) / 4294967296, h5 = hash2(c, 15) / 4294967296;
      var d = 0.035 + h1 * 0.075, yT = C.TRAY_Y + 0.02 + h2 * 0.12;
      var uA = EA.u < 0.3 ? 0.006 + h4 * 0.016 : 0.594 - h4 * 0.016;
      var uB = EB.u < 0.3 ? 0.006 + h5 * 0.016 : 0.594 - h5 * 0.016;
      var xrA = EA.nz > 0 ? EA.x0 + uA : EA.x0 + C.RACK_W - uA;
      var xrB = EB.nz > 0 ? EB.x0 + uB : EB.x0 + C.RACK_W - uB;
      var zA = EA.faceZ + EA.nz * d, zB = EB.faceZ + EB.nz * d, n = 0;
      out[n++] = EA.x; out[n++] = EA.y; out[n++] = EA.faceZ + EA.nz * 0.004;
      out[n++] = xrA; out[n++] = EA.y; out[n++] = zA;
      out[n++] = xrA; out[n++] = yT; out[n++] = zA;
      if (EA.row !== EB.row) {
        var xc = xC + (h3 - 0.5) * 0.5;
        out[n++] = xc; out[n++] = yT; out[n++] = zA;
        out[n++] = xc; out[n++] = yT; out[n++] = zB;
      }
      out[n++] = xrB; out[n++] = yT; out[n++] = zB;
      out[n++] = xrB; out[n++] = EB.y; out[n++] = zB;
      out[n++] = EB.x; out[n++] = EB.y; out[n++] = EB.faceZ + EB.nz * 0.004;
      return n / 3;
    }

    scene.scale = scale; scene.seed = seed; scene.nAZ = nAZ;
    scene.hallW = hallW; scene.hallD = hallD; scene.xC = xC; scene.kSpine = kSpine; scene.kLast = kLast;
    scene.nRows = nRows; scene.rowCol = rowCol; scene.rowK = rowK; scene.rowAZ = rowAZ; scene.rowX0 = rowX0; scene.rowX1 = rowX1;
    scene.rowZ = rowZ; scene.rowFacing = rowFacing; scene.rowRack0 = rowRack0; scene.rowN = rowN; scene.rowName = rowName;
    scene.nRacks = nRacks; scene.rackX0 = rackX0; scene.rackZ = rackZ; scene.rackFacing = rackFacing; scene.rackKind = rackKind;
    scene.rackAZ = rackAZ; scene.rackRow = rackRow; scene.rackPos = rackPos; scene.rackItem0 = rackItem0; scene.rackWorst = rackWorst;
    scene.rackLabel = rackLabel;
    scene.nItems = nItems; scene.itemRack = itemRack; scene.itemKind = itemKind; scene.itemHealth = itemHealth;
    scene.itemY = itemY; scene.itemH = itemH; scene.itemIdx = itemIdx;
    scene.nCables = nCables; scene.nHostCables = nHostCables; scene.cableHealth = cableHealth;
    scene.lay = lay; scene.setLayout = setLayout; scene.compCell = compCell; scene.compInfo = compInfo;
    scene.compCount = compCount; scene.cablePath = cablePath; scene.cHealth = 0;
    scene.counts = {
      availabilityZones: nAZ, rows: nRows, rowsPerColumn: [colRows[0], colRows[1]],
      racks: nRacks, hostRacks: nHostRacks, vmRacks: nVmRacks, networkRacks: nNetRacks,
      hosts: hostsTotal, vms: vmsTotal, servers: hostsTotal + vmsTotal,
      leafSwitches: nLeaf, spineSwitches: S, switches: nLeaf + S,
      hostPorts: hostPorts, leafSwitchPorts: leafPorts, spineSwitchPorts: spinePorts,
      ports: hostPorts + leafPorts + spinePorts,
      virtualInterfaces: vmsTotal * VPV,
      components: hostPorts + leafPorts + spinePorts + vmsTotal * VPV,
      cablesHostToLeaf: nHostCables, cablesLeafToSpine: nLeaf * S, cables: nCables, cablesDown: cablesDown,
      itemHealth: { healthy: healthCount[0], degraded: healthCount[1], critical: healthCount[2], unknown: healthCount[3] },
      hallMetres: [Math.round(hallW * 10) / 10, Math.round(hallD * 10) / 10]
    };
    return scene;
  };
})();

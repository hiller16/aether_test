(function () {
  'use strict';
  // Blueprint (plan 9.1): copy a rectangular selection of buildings, rotate it in quarter turns
  // and paste it as one block. A single slot, integer arithmetic only, and the paste is all or
  // nothing: either every building passes canBuild and N BUILD commands go into the journal, or
  // the world is not touched by a single bit (W12).
  //
  // Rotation never resamples anything. An offset is remapped inside the selection box and the
  // stored orientation of each building advances by the same amount, which is exactly what a
  // splitter needs (W11). Items and machine slots are not copied (W10).
  const AF = globalThis.AF, L = AF.LAYOUT, D = AF.DEFS, G = AF.GRID;
  const BP_MAX = L.BP_MAX, NC = L.NC;

  // Scratch. Allocated once when the module loads: a paste never allocates, and nothing here is
  // touched by the per tick path (Z01).
  const want = new Uint8Array(NC);
  const tgt = new Int32Array(2);
  const done = new Uint8Array(BP_MAX);          // entry placed in the simulated order
  const order = new Int32Array(BP_MAX);         // the order a paste would record
  let orderLen = 0;

  const bp = { count: 0, w: 0, h: 0, z: 0, turn: 0, dropped: 0, fail: 0, failCell: -1 };

  // The entry arrays of the sim the blueprint belongs to, plus the paste being planned.
  let kind = null, dx = null, dy = null, rot = null;
  let px = 0, py = 0, pz = 0, pt = 0;

  function bind(sim) {
    const s = sim.s;
    kind = s.bpKind; dx = s.bpDx; dy = s.bpDy; rot = s.bpRot;
    return s;
  }

  // ---- select ---------------------------------------------------------------
  // Collect every non empty cell of the box (both corners inclusive) on one height level. Offsets
  // are stored relative to the lower corner, so a rotation only needs the box size.
  function select(sim, x0, y0, z, x1, y1) {
    const s = bind(sim);
    let ax = x0 < x1 ? x0 : x1, bx = x0 < x1 ? x1 : x0;
    let ay = y0 < y1 ? y0 : y1, by = y0 < y1 ? y1 : y0;
    if (ax < 0) ax = 0;
    if (ay < 0) ay = 0;
    if (bx > L.GRID_X - 1) bx = L.GRID_X - 1;
    if (by > L.GRID_Y - 1) by = L.GRID_Y - 1;
    bp.count = 0; bp.dropped = 0; bp.z = z; bp.turn = 0; bp.fail = G.R.OK; bp.failCell = -1;
    bp.w = bx - ax + 1; bp.h = by - ay + 1;
    for (let y = ay; y <= by; y++) {
      for (let x = ax; x <= bx; x++) {
        const c = D.cellOf(x, y, z), k = s.cellKind[c] & 15;
        if (k === 0) continue;
        if (bp.count >= BP_MAX) { bp.dropped++; continue; }
        const i = bp.count++;
        kind[i] = k; dx[i] = x - ax; dy[i] = y - ay; rot[i] = (s.cellKind[c] >> 4) & 3;
      }
    }
    return bp.count;
  }

  function clearBP() {
    bp.count = 0; bp.w = 0; bp.h = 0; bp.turn = 0; bp.fail = G.R.OK; bp.failCell = -1;
    return 0;
  }

  // The held blueprint is rotated in place; the ghost and the paste both read bp.turn.
  function rotate(turn) {
    bp.turn = (bp.turn + (turn & 3)) & 3;
    return bp.turn;
  }

  // The box swaps its sides at 90 and 270 degrees.
  function outW() { return (bp.turn & 1) ? bp.h : bp.w; }
  function outH() { return (bp.turn & 1) ? bp.w : bp.h; }

  // ---- mapping --------------------------------------------------------------
  // Where entry i of the box lands when the lower corner is placed at (x, y, z) after t quarter
  // turns. The rotated coordinate goes into tgt so the caller can range check it.
  function targetAt(i, x, y, z, t) {
    const ddx = dx[i], ddy = dy[i];
    if (t === 1) { tgt[0] = x + bp.h - 1 - ddy; tgt[1] = y + ddx; }
    else if (t === 2) { tgt[0] = x + bp.w - 1 - ddx; tgt[1] = y + bp.h - 1 - ddy; }
    else if (t === 3) { tgt[0] = x + ddy; tgt[1] = y + bp.w - 1 - ddx; }
    else { tgt[0] = x + ddx; tgt[1] = y + ddy; }
    return D.cellOf(tgt[0], tgt[1], z);
  }

  // ---- plan -----------------------------------------------------------------
  // Work out where every building would land and whether it may stand there, without changing the
  // world. The block is checked in the order a journal would apply it: a cell may only be placed
  // once whatever supports it either already stands in the world or was placed earlier in the same
  // block. That is what makes a paste all-or-nothing (W12) - if no order exists, the block has a
  // support cycle and no sequence of single BUILD commands could have built it either.
  function plan(sim, x, y, z, turn) {
    const s = bind(sim), R = G.R, n = bp.count;
    bp.fail = R.OK; bp.failCell = -1;
    if (n === 0) { bp.fail = R.NOT_BUILDABLE; return 0; }
    pt = (turn === undefined ? bp.turn : turn) & 3;
    px = x; py = y; pz = z;
    for (let i = 0; i < n; i++) {
      targetAt(i, x, y, z, pt);
      if (tgt[0] < 0 || tgt[0] >= L.GRID_X || tgt[1] < 0 || tgt[1] >= L.GRID_Y ||
          z < 0 || z >= L.GRID_Z) {
        bp.fail = R.OUT; bp.failCell = -1; clearMark(); return 0;
      }
    }
    let placed = 0, progress = 1;
    orderLen = 0;
    while (placed < n && progress) {
      progress = 0;
      for (let i = 0; i < n; i++) {
        if (done[i] !== 0) continue;
        const cell = targetAt(i, x, y, z, pt);
        if (G.canBuild(s, cell, kind[i], (rot[i] + pt) & 3, want) !== R.OK) continue;
        done[i] = 1; want[cell] = 1; order[orderLen++] = i; placed++; progress = 1;
      }
    }
    if (placed < n) {                    // report the first cell the order could never satisfy
      for (let i = 0; i < n; i++) {
        if (done[i] !== 0) continue;
        const cell = targetAt(i, x, y, z, pt);
        bp.fail = G.canBuild(s, cell, kind[i], (rot[i] + pt) & 3, want);
        bp.failCell = cell;
        break;
      }
      clearMark();
      return 0;
    }
    clearMark();                         // a preview call leaves nothing behind either
    return n;
  }

  // Drop every mark the current plan left behind (the marks are only ever this block's cells).
  function clearMark() {
    for (let i = 0; i < orderLen; i++) want[targetAt(order[i], px, py, pz, pt)] = 0;
    for (let i = 0; i < orderLen; i++) done[order[i]] = 0;
    orderLen = 0;
  }

  // ---- paste ----------------------------------------------------------------
  // commit = 0 only checks (the ghost preview calls it every frame), commit = 1 records the
  // commands, in the order plan() proved works. The journal is the only way the world is written,
  // so a paste rewinds like any other build (W04).
  function paste(sim, x, y, z, turn, commit) {
    const t = (turn === undefined ? bp.turn : turn) & 3;
    const n = plan(sim, x, y, z, t);
    if (n === 0) return 0;
    if (commit) {
      for (let i = 0; i < n; i++) {
        const e = order[i], cell = targetAt(e, x, y, z, t);
        AF.SIM.pushCommand(sim, AF.SIM.CMD.BUILD, cell, (((rot[e] + t) & 3) << 4) | kind[e]);
      }
    }
    return n;
  }

  // The cells a paste would fill (the ghost preview and the tests both want them).
  function targets(sim, x, y, z, turn, out) {
    bind(sim);
    const t = (turn === undefined ? bp.turn : turn) & 3;
    for (let i = 0; i < bp.count; i++) out[i] = targetAt(i, x, y, z, t);
    return bp.count;
  }

  const BP = {
    select: select, clear: clearBP, rotate: rotate, plan: plan, paste: paste,
    targets: targets, outW: outW, outH: outH, info: function () { return bp; },
    BP_MAX: BP_MAX
  };
  AF.BLUEPRINT = BP;
  if (typeof module !== 'undefined' && module.exports) module.exports = BP;
})();

(function () {
  'use strict';
  // The deterministic logic core: 30 TPS, Structure of Arrays, no allocation per tick.
  //
  // Tick order (fixed, and part of the determinism contract):
  //   1 drainCommands   commands issued for this tick (build / remove)
  //   2 advanceItems    belt lanes to the fix-point, deliveries, machine slots, portal
  //   3 solveFluid      pressure (Jacobi) -> edge flow -> machine buffers
  //   4 runMachines     recipe cycles, consumes slot/buffer, spawns output into lanes
  //   5 updateHeat      temperature, overheat latch, statistics peaks
  //   6 history         keyframe every KF_INTERVAL ticks
  //
  // Belt rule (plan section 6.2): every item wants dist + v; applying it is clamped by the
  // item ahead (dist - spacing) and by the exit. Repeated passes reach the least fix-point,
  // which for this monotone map is independent of the visit order, so the result cannot
  // depend on processing order, and a cleared exit moves the whole queue in one tick.
  const AF = globalThis.AF, L = AF.LAYOUT, D = AF.DEFS, G = AF.GRID;
  const K = D.K, ITEM = D.ITEM, ST = D.ST, FLUID = D.FLUID;
  const NC = L.NC, LANES = L.LANES, SP = L.ITEM_SPACING, TPS = L.TPS;
  const ZS = D.Z_STRIDE, EPS = 1e-9;
  const INV_DT = 1 / TPS;

  const CMD = { BUILD: 1, REMOVE: 2, PASTE_MARK: 3 };
  const FLAG = { OVERHEAT: 1, MIXED: 2, ACCEPTED: 4, PRODUCING: 8, LIFT_OPEN: 16 };
  const PIPE_FULL = 100;

  // ---------------------------------------------------------------- create ------
  function create(seed) {
    const s = L.alloc(L);
    s.cellTemp.fill(D.AMB);            // the whole island starts at ambient, boot only
    const sim = {
      s: s, seed: seed | 0, tick: 0, rng: (seed | 0) || 1,
      passesLast: 0, passesMax: 0, solverGapMax: 0, solverGapLast: 0,
      kfHead: -1, kfCount: 0, cmdWrite: 0, cmdFirst: 0, cmdTail: 0, forked: 0,
      views: [], kfViews: [],
      hash: 0, reactorCell: -1, portalCell: -1, rebuilds: 0, ticksDone: 0
    };
    G.genWorld(s, seed | 0);
    G.stampResources(s, seed | 0, 6, 2, 2);
    for (const a of L.arrays) {
      if (a.group === 'state') sim.views.push(new Uint8Array(s[a.name].buffer, 0, a.bytes));
    }
    buildSlotViews(sim);
    G.rebuildTopology(s);
    sim.hash = stateHash(sim);
    saveKeyframe(sim);                         // tick 0: the earliest state a rewind can reach
    return sim;
  }

  // ------------------------------------------------------------ commands ------
  function journalRoom(sim) { return sim.cmdWrite < L.CMD_JOURNAL; }

  // A command issued after a rewind forks the timeline: whatever was recorded further ahead is
  // discarded first (plan 9.1, no branch history), so the journal stays sorted by tick and the
  // drain loop can never get stuck behind an entry from the future it threw away.
  function pushCommand(sim, type, cell, arg) {
    if (!journalRoom(sim)) return 0;
    if (sim.forked) { sim.cmdWrite = sim.cmdFirst; sim.cmdTail = sim.cmdFirst; sim.forked = 0; }
    const i = sim.cmdWrite++;
    if (sim.cmdWrite > sim.cmdTail) sim.cmdTail = sim.cmdWrite;
    sim.s.cmdType[i] = type; sim.s.cmdArg0[i] = cell; sim.s.cmdArg1[i] = arg;
    sim.s.cmdTick[i] = sim.tick + 1;
    return 1;
  }

  // Commands recorded so far, applied or not (W01 compares this with what the player did).
  function journalLength(sim) { return sim.cmdWrite; }

  // Commands are applied by their journal tick, so live play and a replay apply exactly the
  // same sequence. Returns the number of commands applied.
  function drainCommands(sim) {
    const s = sim.s;
    let n = 0;
    while (sim.cmdFirst < sim.cmdWrite && s.cmdTick[sim.cmdFirst] <= sim.tick) {
      const i = sim.cmdFirst++;
      if (applyCommand(sim, s.cmdType[i], s.cmdArg0[i], s.cmdArg1[i])) n++;
    }
    return n;
  }

  function applyCommand(sim, type, cell, arg) {
    const s = sim.s;
    if (cell < 0 || cell >= NC) return 0;
    if (type === CMD.BUILD || type === CMD.PASTE_MARK) {
      const kind = arg & 15, rot = (arg >> 4) & 3;
      if (G.canBuild(s, cell, kind, rot) !== G.R.OK) return 0;
      s.cellKind[cell] = kind | (rot << 4);
      s.cellProg[cell] = 0; s.cellTemp[cell] = D.AMB; s.cellFluid[cell] = 0;
      s.cellPress[cell] = 0; s.cellFlow[cell] = 0;
      s.cellSlotKind[cell] = 0; s.cellSlotCount[cell] = 0; s.cellLaneCount[cell] = 0;
      s.cellFlags[cell] = 0;
      s.stats[ST.BUILT]++;
      if (kind === K.REACTOR) sim.reactorCell = cell;
      if (kind === K.PORTAL) sim.portalCell = cell;
      G.rebuildTopology(s); sim.rebuilds++;
      return 1;
    }
    if (type === CMD.REMOVE) {
      if ((s.cellKind[cell] & 15) === 0) return 0;
      let lost = s.cellLaneCount[cell] + s.cellSlotCount[cell];
      s.stats[ST.DISCARDED] += lost;
      s.stats[ST.REMOVED]++;
      s.cellKind[cell] = 0; s.cellProg[cell] = 0; s.cellTemp[cell] = D.AMB;
      s.cellFluid[cell] = 0; s.cellPress[cell] = 0; s.cellFlow[cell] = 0;
      s.cellSlotKind[cell] = 0; s.cellSlotCount[cell] = 0; s.cellLaneCount[cell] = 0;
      s.cellFlags[cell] = 0;
      if (cell === sim.reactorCell) sim.reactorCell = -1;
      if (cell === sim.portalCell) sim.portalCell = -1;
      G.rebuildTopology(s); sim.rebuilds++;
      return 1;
    }
    return 0;
  }

  function build(sim, cell, kind, rot) { return applyCommand(sim, CMD.BUILD, cell, (rot << 4) | kind); }
  function remove(sim, cell) { return applyCommand(sim, CMD.REMOVE, cell, 0); }

  // HOT-BEGIN: everything between these markers runs on the per-tick path and must not
  // allocate (tools/hotscan.js checks it, tests/alloc.js measures the consequence).
  // ------------------------------------------------------------- lane utils ----
  function laneCount(s, c) { return s.cellLaneCount[c]; }

  // Insert at the rear of a lane cell; the caller supplies the entry distance.
  function pushRear(s, c, dist, kind) {
    const m = s.cellLaneCount[c];
    if (m >= LANES) return false;
    const base = c * LANES;
    if (m > 0 && s.itemDist[base + m - 1] - dist < SP - EPS) return false;
    s.itemDist[base + m] = dist; s.itemKind[base + m] = kind;
    s.wantDist[base + m] = dist;
    s.cellLaneCount[c] = m + 1;
    return true;
  }

  function shiftOut(s, c) {
    const base = c * LANES;
    const m = s.cellLaneCount[c];
    for (let k = 0; k + 1 < m; k++) {
      s.itemDist[base + k] = s.itemDist[base + k + 1];
      s.itemKind[base + k] = s.itemKind[base + k + 1];
      s.wantDist[base + k] = s.wantDist[base + k + 1];
    }
    if (m > 0) s.itemKind[base + m - 1] = 0;
    s.cellLaneCount[c] = m - 1;
  }

  function speedT(s, c) {
    const k = s.cellKind[c] & 15;
    if (k === K.RAMP) {
      const n = s.cellNext[c];
      if (n >= 0) return (((n / ZS) | 0) > ((c / ZS) | 0)) ? D.SPEED[K.RAMP] : D.SPEED_RAMP_DOWN;
      return D.SPEED[K.RAMP];
    }
    if (k === K.CHUTE) return D.SPEED[K.CHUTE];
    if (k === K.LIFT) return D.SPEED[K.LIFT];
    return D.SPEED[K.BELT];
  }

  function slotCapOf(s, c) {
    const k = s.cellKind[c] & 15;
    const r = D.RECIPE[k];
    return r ? r.slotCap : 0;
  }

  // ------------------------------------------------------------- delivery ------
  // Can the front item of `f` be taken by a merger right now? Only from the direction the
  // merger's turn points at; empty feeders are skipped so one input is never starved.
  function mergerTurn(s, m) { return (s.cellProg[m] | 0) % 3; }

  function mergeDirAt(s, m, idx) { return ((s.cellKind[m] >> 4) + 1 + idx) & 3; }

  function feedsInto(s, f, m) { return s.cellNext[f] === m || s.cellNext2[f] === m; }

  function feederReady(s, f, m) {
    if (f < 0 || s.cellLaneCount[f] === 0) return false;
    if (!feedsInto(s, f, m)) return false;
    return s.itemDist[f * LANES] >= 1 - EPS;
  }

  function feederOccupied(s, f) { return f >= 0 && s.cellLaneCount[f] > 0; }

  function mergerSettle(s, m) {
    let turn = mergerTurn(s, m);
    if (feederOccupied(s, G.nbDir(m, mergeDirAt(s, m, turn)))) return turn;
    for (let i = 1; i < 3; i++) {
      const idx = (turn + i) % 3;
      const f = G.nbDir(m, mergeDirAt(s, m, idx));
      if (feedsInto(s, f, m) && feederOccupied(s, f)) { turn = idx; break; }
    }
    s.cellProg[m] = turn;
    return turn;
  }

  // Put one item into a target cell (lane cell, machine slot or portal).
  function putInto(s, t, dist, kind, srcCell) {
    const tk = s.cellKind[t] & 15;
    if (tk === 0) return false;
    if (tk === K.PORTAL) {
      if (kind === ITEM.ORE) s.stats[ST.DEL_ORE]++;
      else if (kind === ITEM.PLATE) s.stats[ST.DEL_PLATE]++;
      else if (kind === ITEM.CORE) s.stats[ST.DEL_CORE]++;
      s.cellFlags[t] |= FLAG.ACCEPTED;
      return true;
    }
    if (D.IS_MACHINE[tk]) {
      const cap = slotCapOf(s, t);
      if (cap <= 0) return false;
      if (s.cellSlotCount[t] >= cap) return false;
      const sk = s.cellSlotKind[t];
      if (sk !== 0 && sk !== kind) return false;
      if (sk === 0) s.cellSlotKind[t] = kind;
      s.cellSlotCount[t]++;
      if (tk === K.REACTOR && (s.cellFlags[t] & FLAG.OVERHEAT) !== 0) { s.cellSlotCount[t]--; if (s.cellSlotCount[t] === 0) s.cellSlotKind[t] = 0; return false; }
      s.cellFlags[t] |= FLAG.ACCEPTED;
      // the reactor burns the core the moment it lands: no cycle, only heat
      if (tk === K.REACTOR) s.stats[ST.DEL_CORE]++;
      return true;
    }
    if (tk === K.MERGER) {
      const arrDir = arrivalDir(s, srcCell, t);
      if (arrDir < 0) return false;
      const turn = mergerSettle(s, t);
      if (mergeDirAt(s, t, turn) !== arrDir) return false;
      if (!pushRear(s, t, dist, kind)) return false;
      // hand the turn to the next feeder that holds something, so equal inputs alternate
      let next = (turn + 1) % 3;
      for (let i = 1; i < 3; i++) {
        const idx = (turn + i) % 3;
        const f = G.nbDir(t, mergeDirAt(s, t, idx));
        if (feedsInto(s, f, t) && feederOccupied(s, f)) { next = idx; break; }
      }
      s.cellProg[t] = next;
      return true;
    }
    return pushRear(s, t, dist, kind);
  }

  // Direction of src as seen from dst (dst + dir = src), or -1 when not adjacent.
  function arrivalDir(s, src, dst) {
    if (src < 0 || dst < 0) return -1;
    const dd = src - dst;
    const zDiff = ((src / ZS) | 0) - ((dst / ZS) | 0);
    if (zDiff !== 0) return -1;
    for (let d = 0; d < 4; d++) if (G.nbDir(dst, d) === src) return d;
    return -1;
  }

  // Try to hand the front item of c to its output. Splitter alternates between its two ports.
  function deliver(s, c) {
    const k = s.cellKind[c] & 15;
    const base = c * LANES;
    const rem = s.wantDist[base] - 1;
    const kind = s.itemKind[base];
    if (k === K.SPLITTER) {
      let turn = (s.cellProg[c] | 0) & 1;
      for (let i = 0; i < 2; i++) {
        const idx = (turn + i) & 1;
        const t = idx === 0 ? s.cellNext[c] : s.cellNext2[c];
        if (t < 0) continue;
        if (!liftGate(s, t)) continue;
        if (putInto(s, t, rem, kind, c)) {
          s.cellProg[c] = 1 - idx;      // next item goes to the other port
          shiftOut(s, c);
          return true;
        }
      }
      return false;
    }
    const t = s.cellNext[c];
    if (t < 0) return false;
    if (!liftGate(s, t)) return false;
    if (!putInto(s, t, rem, kind, c)) return false;
    if ((s.cellKind[t] & 15) === K.LIFT) s.cellFlags[t] &= ~FLAG.LIFT_OPEN;
    shiftOut(s, c);
    return true;
  }

  // A lift hoists one item per LIFT_PERIOD ticks; runMachines opens the gate with a flag that
  // the next tick's advanceItems consumes, so the cadence never depends on visit order.
  const LIFT_PERIOD = 67;
  function liftGate(s, t) {
    if ((s.cellKind[t] & 15) !== K.LIFT) return true;
    return (s.cellFlags[t] & FLAG.LIFT_OPEN) !== 0;
  }

  // --------------------------------------------------------- advance items -----
  function advanceItems(sim) {
    const s = sim.s, lp = s.listPath, n = s.listCount[0];
    for (let i = 0; i < n; i++) {
      const c = lp[i], base = c * LANES, m = s.cellLaneCount[c], v = speedT(s, c) * INV_DT;
      for (let k = 0; k < m; k++) s.wantDist[base + k] = s.itemDist[base + k] + v;
    }
    let passes = 0;
    for (let p = 0; p < L.MAX_PASSES; p++) {
      let changed = false;
      for (let i = 0; i < n; i++) {
        const c = lp[i];
        if (s.cellLaneCount[c] === 0) continue;
        const base = c * LANES;
        const w = s.wantDist[base];
        if (w >= 1) {
          if (deliver(s, c)) changed = true;
          else if (s.itemDist[base] < 1) { s.itemDist[base] = 1; changed = true; }
        } else if (s.itemDist[base] < w) { s.itemDist[base] = w; changed = true; }
        const m = s.cellLaneCount[c];
        for (let k = 1; k < m; k++) {
          const j = base + k;
          let cap = s.itemDist[base + k - 1] - SP;
          if (cap < 0) cap = 0;
          let w2 = s.wantDist[j];
          if (w2 > cap) w2 = cap;
          if (s.itemDist[j] < w2) { s.itemDist[j] = w2; changed = true; }
        }
      }
      passes++;
      if (!changed) break;
    }
    sim.passesLast = passes;
    if (passes > sim.passesMax) sim.passesMax = passes;
  }

  // --------------------------------------------------------------- fluid -------
  function isBoundary(s, c) {
    const k = s.cellKind[c] & 15;
    return k === K.PUMP || D.IS_FLUID_SINK[k] === 1;
  }

  function boundaryPressure(s, src, c) {
    const k = s.cellKind[c] & 15;
    if (k === K.PUMP) { const pf = G.pumpFluid(s, c); return pf ? D.PRESSURE[pf] : 0; }
    // a sink draws at zero pressure; a full buffer stops drawing (no gradient)
    if (s.cellFluid[c] >= D.BUFFER_CAP - EPS) {
      let sum = 0, cnt = 0, net = s.fluidNet[c];
      for (let d = 0; d < 4; d++) {
        const t = G.nbDir(c, d);
        if (t >= 0 && s.fluidNet[t] === net) { sum += src[t]; cnt++; }
      }
      const u = G.nbUp(c); if (u >= 0 && s.fluidNet[u] === net) { sum += src[u]; cnt++; }
      const w = G.nbDown(c); if (w >= 0 && s.fluidNet[w] === net) { sum += src[w]; cnt++; }
      return cnt > 0 ? sum / cnt : 0;
    }
    return 0;
  }

  // 8 Jacobi sweeps per network (read src, write dst), then edge flows and the machine
  // buffers. Order is fixed: networks in id order, cells in listFluid order. The double
  // buffer is swapped through locals and the newest values are copied back into cellPress
  // (the state array), so the store never changes which array a name refers to.
  function solveFluid(sim) {
    const s = sim.s, list = s.netList, nNets = s.netCount[0];
    for (let i = 0, n = s.listCount[3]; i < n; i++) s.cellFlow[list[i]] = 0;
    let gap = 0;
    for (let net = 0; net < nNets; net++) {
      const start = s.netStart[net], size = s.netSize[net];
      const fluid = s.netFluid[net];
      const conflict = (s.netFlags[net] & 1) !== 0;      // two sources of different fluids
      const mixed = conflict || fluid === 0;             // nothing to solve in either case
      let src = s.pressPrev, dst = s.cellPress;
      for (let i = 0; i < size; i++) {
        const c = list[start + i];
        s.cellFlags[c] &= ~FLAG.MIXED;
        src[c] = mixed ? 0 : s.cellPress[c];
      }
      if (mixed) { markMixed(s, list, start, size); continue; }
      for (let it = 0; it < D.SOLVER_ITERS; it++) {
        for (let i = 0; i < size; i++) {
          const c = list[start + i];
          if (isBoundary(s, c)) { dst[c] = boundaryPressure(s, src, c); continue; }
          let sum = 0, cnt = 0;
          for (let d = 0; d < 4; d++) {
            const t = G.nbDir(c, d);
            if (t >= 0 && s.fluidNet[t] === net) { sum += src[t]; cnt++; }
          }
          const u = G.nbUp(c); if (u >= 0 && s.fluidNet[u] === net) { sum += src[u]; cnt++; }
          const w = G.nbDown(c); if (w >= 0 && s.fluidNet[w] === net) { sum += src[w]; cnt++; }
          dst[c] = cnt > 0 ? sum / cnt : 0;
        }
        if (it === D.SOLVER_ITERS - 1) {
          // change between the last two sweeps: A20 asserts this is tiny
          for (let i = 0; i < size; i++) {
            const c = list[start + i];
            const dl = Math.abs(dst[c] - src[c]);
            if (dl > gap) gap = dl;
          }
        }
        const t2 = src; src = dst; dst = t2;
      }
      if (src !== s.cellPress) {
        for (let i = 0; i < size; i++) { const c = list[start + i]; s.cellPress[c] = src[c]; }
      }
      flowAndBuffers(sim, net, fluid);
    }
    sim.solverGapLast = gap;
    if (gap > sim.solverGapMax) sim.solverGapMax = gap;
  }

  function markMixed(s, list, start, size) {
    for (let i = 0; i < size; i++) s.cellFlags[list[start + i]] |= FLAG.MIXED;
  }

  function flowAndBuffers(sim, net, fluid) {
    const s = sim.s, list = s.netList, start = s.netStart[net], size = s.netSize[net];
    for (let i = 0; i < size; i++) {
      const c = list[start + i];
      const pc = s.cellPress[c];
      let best = 0;
      for (let d = 0; d < 4; d++) {
        const t = G.nbDir(c, d);
        if (t < 0 || s.fluidNet[t] !== net) continue;
        const dl = pc - s.cellPress[t];
        if (dl <= 0) continue;
        let q = D.EDGE_G * dl; if (q > D.EDGE_CAP) q = D.EDGE_CAP;
        if (q > best) best = q;
        if (q > s.cellFlow[t]) s.cellFlow[t] = q;
      }
      const u = G.nbUp(c);
      if (u >= 0 && s.fluidNet[u] === net) {
        const dl = pc - s.cellPress[u];
        if (dl > 0) { let q = D.EDGE_G * dl; if (q > D.EDGE_CAP) q = D.EDGE_CAP; if (q > best) best = q; if (q > s.cellFlow[u]) s.cellFlow[u] = q; }
      }
      const w = G.nbDown(c);
      if (w >= 0 && s.fluidNet[w] === net) {
        const dl = pc - s.cellPress[w];
        if (dl > 0) { let q = D.EDGE_G * dl; if (q > D.EDGE_CAP) q = D.EDGE_CAP; if (q > best) best = q; if (q > s.cellFlow[w]) s.cellFlow[w] = q; }
      }
      if (best > s.cellFlow[c]) s.cellFlow[c] = best;
    }
    // buffers: pass-through machines snapshot the drawn rate, the forge accumulates
    for (let i = 0; i < size; i++) {
      const c = list[start + i];
      const k = s.cellKind[c] & 15;
      if (D.IS_FLUID_SINK[k] === 1) {
        const drawn = s.cellFlow[c] * INV_DT;
        if (k === K.FORGE) {
          let f = s.cellFluid[c] + drawn;
          if (f > D.BUFFER_CAP) f = D.BUFFER_CAP;
          s.cellFluid[c] = f;
        } else {
          s.cellFluid[c] = Math.min(drawn * TPS, D.BUFFER_CAP);
        }
        if (fluid === FLUID.AETHER) s.stats[ST.AETHER_IN] += drawn;
        else if (fluid === FLUID.WATER) s.stats[ST.WATER_IN] += drawn;
      } else {
        s.cellFluid[c] = s.cellFlow[c] > 0 ? PIPE_FULL : s.cellFluid[c] * 0.5;
      }
    }
  }

  // ------------------------------------------------------------- machines ------
  // A finished cycle queues its batch into the machine's own lane cell, one item per tick at the
  // discharge point (dist 0). spawnOutput reports whether the slot was free, so the counter below
  // only ever moves together with a real item.
  function spawnOutput(s, c, item) {
    return pushRear(s, c, 0, item);
  }

  function countMade(s, item) {
    if (item === ITEM.ORE) s.stats[ST.MADE_ORE]++;
    else if (item === ITEM.PLATE) s.stats[ST.MADE_PLATE]++;
    else s.stats[ST.MADE_CORE]++;
  }

  function runMachines(sim) {
    const s = sim.s, lm = s.listMachine, n = s.listCount[2];
    for (let i = 0; i < n; i++) {
      const c = lm[i];
      const k = s.cellKind[c] & 15;
      const hot = (s.cellFlags[c] & FLAG.OVERHEAT) !== 0;
      if (k === K.LIFT) {
        // the gate opens when the counter rolls and stays open until an item has gone up,
        // so the cadence is exactly one item per LIFT_PERIOD ticks
        let p = s.cellProg[c] + 1;
        if (p >= LIFT_PERIOD) { p = 0; s.cellFlags[c] |= FLAG.LIFT_OPEN; }
        s.cellProg[c] = p;
        continue;
      }
      if (k === K.PUMP || k === K.PORTAL) continue;
      const rec = D.RECIPE[k];
      if (!rec) continue;
      if (k === K.REACTOR) {
        // the reactor burns whatever it is handed; heat is applied in updateHeat
        continue;
      }
      // cellProg is an exact tick counter, never a float fraction: 0 = idle, 1..cycle = working,
      // negative = the cycle finished and n = -prog items are still waiting to leave the machine.
      // Counting only successful pushes means an item can neither be lost nor created here.
      let prog = s.cellProg[c];
      // an overheat resets the work in progress (the inputs stay in the slot) but keeps a batch
      // that was produced and has not finished discharging, so no item disappears
      if (hot) { s.cellProg[c] = prog < 0 ? prog : 0; continue; }
      if (prog < 0) {
        if (spawnOutput(s, c, rec.out)) { countMade(s, rec.out); prog++; }
        s.cellFlags[c] |= FLAG.PRODUCING;
        s.cellProg[c] = prog;
        continue;
      }
      if (prog === 0) {
        const readyItems = s.cellSlotCount[c] >= rec.inAN && s.cellSlotKind[c] === rec.inA;
        const readyFluid = rec.fluidN === 0 || s.cellFluid[c] >= rec.fluidN;
        if (!readyItems || !readyFluid) continue;
        s.cellSlotCount[c] -= rec.inAN;
        if (s.cellSlotCount[c] === 0) s.cellSlotKind[c] = 0;
        if (rec.fluidN !== 0) s.cellFluid[c] -= rec.fluidN;
        prog = 1;
      } else {
        prog++;
      }
      if (prog >= rec.cycle) {
        // hold the finished cycle (prog stays at cycle) until the whole batch can queue up
        if (s.cellLaneCount[c] + rec.outN > LANES) { prog = rec.cycle; }
        else {
          s.cellFlags[c] |= FLAG.PRODUCING;
          let pending = rec.outN;
          while (pending > 0 && spawnOutput(s, c, rec.out)) { countMade(s, rec.out); pending--; }
          prog = pending === 0 ? 0 : -pending;
        }
      } else {
        s.cellFlags[c] |= FLAG.PRODUCING;
      }
      s.cellProg[c] = prog;
    }
  }

  // ------------------------------------------------------------------ heat -----
  function updateHeat(sim) {
    const s = sim.s, lm = s.listMachine, n = s.listCount[2];
    for (let i = 0; i < n; i++) {
      const c = lm[i];
      const k = s.cellKind[c] & 15;
      const h = D.HEAT[k];
      if (!h) { s.cellFlags[c] &= ~(FLAG.PRODUCING | FLAG.ACCEPTED); continue; }
      let t = s.cellTemp[c];
      const producing = (s.cellFlags[c] & FLAG.PRODUCING) !== 0;
      const accepted = (s.cellFlags[c] & FLAG.ACCEPTED) !== 0;
      const net = s.fluidNet[c];
      const rightFluid = net >= 0 && s.netFluid[net] === h.fluid;
      const flow = rightFluid ? s.cellFlow[c] : 0;
      let coolFlow = flow > 3 * h.flowNeed ? 3 * h.flowNeed : flow;
      const rate = h.passive + h.coolK * (coolFlow / h.flowNeed);
      // rate is degrees/s while producing, impulse is a one-off jump when an item is taken in
      let gain = producing ? h.rate : 0;
      let cool = (t - D.AMB) * rate;
      if (cool < 0) cool = 0;
      t = t + (gain - cool) * INV_DT + (accepted ? h.impulse : 0);
      if (t < D.AMB) t = D.AMB;
      s.cellTemp[c] = t;
      const fl = s.cellFlags[c];
      if (!(fl & FLAG.OVERHEAT) && t > h.over) { s.cellFlags[c] = fl | FLAG.OVERHEAT; s.stats[ST.OVERHEAT]++; }
      else if ((fl & FLAG.OVERHEAT) && t < h.restart) s.cellFlags[c] = fl & ~FLAG.OVERHEAT;
      if (k === K.REACTOR && t > s.stats[ST.PEAK_REACTOR]) s.stats[ST.PEAK_REACTOR] = t;
      else if (k === K.FORGE && t > s.stats[ST.PEAK_FORGE]) s.stats[ST.PEAK_FORGE] = t;
      else if (k === K.FURNACE && t > s.stats[ST.PEAK_FURNACE]) s.stats[ST.PEAK_FURNACE] = t;
      s.cellFlags[c] &= ~(FLAG.PRODUCING | FLAG.ACCEPTED);
    }
  }

  // ------------------------------------------------------------------ step -----
  function stepRaw(sim) {
    sim.tick++;
    drainCommands(sim);
    advanceItems(sim);
    solveFluid(sim);
    runMachines(sim);
    updateHeat(sim);
    sim.ticksDone++;
  }

  // step() is the per-tick entry point of the game loop and stays cheap: stateHash walks every
  // state byte (3.4 MB), so it is computed on demand (determinism checks, the HUD, rewinds)
  // rather than 30 times a second.
  function step(sim) {
    stepRaw(sim);
    if (sim.tick % L.KF_INTERVAL === 0) saveKeyframe(sim);
  }

  // HOT-END

  // -------------------------------------------------------------- keyframes ----
  function saveKeyframe(sim) {
    sim.kfHead = (sim.kfHead + 1) % L.KF_DEPTH;
    if (sim.kfCount < L.KF_DEPTH) sim.kfCount++;
    const row = sim.kfViews[sim.kfHead];
    for (let i = 0; i < sim.views.length; i++) row[i].set(sim.views[i]);
    row.meta[0] = sim.tick; row.meta[1] = sim.rng;      // rng keeps its 32 bits, read back with |0
    row.meta[2] = sim.cmdFirst; row.meta[3] = sim.cmdWrite;
  }

  // Byte views of every keyframe slot, built once at boot: save and load are then plain
  // TypedArray copies, even while rewinding at 8x (a load per frame).
  function buildSlotViews(sim) {
    const store = sim.s.histStore, all = [];
    for (let slot = 0; slot < L.KF_DEPTH; slot++) {
      const row = [];
      let o = slot * L.KF_BYTES;
      for (let i = 0; i < sim.views.length; i++) {
        row.push(new Uint8Array(store.buffer, store.byteOffset + o, sim.views[i].length));
        o += sim.views[i].length;
      }
      row.meta = new Uint32Array(store.buffer, store.byteOffset + o, 4);
      all.push(row);
    }
    sim.kfViews = all;
  }

  function loadKeyframe(sim, slot) {
    const row = sim.kfViews[slot];
    for (let i = 0; i < sim.views.length; i++) sim.views[i].set(row[i]);
    sim.tick = row.meta[0]; sim.rng = row.meta[1] | 0; sim.cmdFirst = row.meta[2];
    G.rebuildTopology(sim.s); sim.rebuilds++;
    sim.hash = stateHash(sim);
    return sim;
  }

  // newest slot whose tick <= target, or -1
  function findKeyframe(sim, target) {
    let best = -1, bestTick = -1;
    for (let i = 0; i < sim.kfCount; i++) {
      const slot = (sim.kfHead - i + L.KF_DEPTH) % L.KF_DEPTH;
      const t = sim.kfViews[slot].meta[0];
      if (t <= target && t > bestTick) { best = slot; bestTick = t; }
    }
    return best;
  }

  // Replay forward from the newest keyframe at or before target. Used by the rewind (M4) and
  // by the determinism tests; the caller must not mutate the journal while replaying.
  function replayTo(sim, target) {
    const slot = findKeyframe(sim, target);
    if (slot < 0) return -1;
    const startTick = sim.kfViews[slot].meta[0];
    loadKeyframe(sim, slot);
    sim.kfHead = slot;
    sim.kfCount = Math.min(sim.kfCount, L.KF_DEPTH);
    sim.cmdWrite = sim.cmdFirst;
    while (sim.tick < target) stepRaw(sim);
    sim.hash = stateHash(sim);
    return sim.tick - startTick;
  }

  // ---- rewind (plan 9.1) -------------------------------------------------------
  // Unlike replayTo this keeps every journal entry: rewinding must be able to walk forward
  // again and meet the same commands at the same ticks (W04). The future entries are dropped
  // only when a new command is issued after the rewind, which is the fork (W13).
  // Returns the number of ticks replayed, or -1 when no keyframe reaches the target.
  function rewindTo(sim, target) {
    const slot = findKeyframe(sim, target);
    if (slot < 0) return -1;
    const startTick = sim.kfViews[slot].meta[0];
    if (target > startTick + L.KF_INTERVAL) return -1;   // never replay more than one window
    loadKeyframe(sim, slot);
    sim.cmdWrite = sim.cmdTail;
    sim.forked = 1;
    while (sim.tick < target) stepRaw(sim);
    return sim.tick - startTick;
  }

  // The tick a rewind may not pass: the rewind window, but never older than the oldest
  // keyframe still in the ring (KF_DEPTH x KF_INTERVAL = 960 > REWIND_TICKS = 900).
  function rewindFloor(sim) {
    let oldest = sim.tick;
    for (let i = 0; i < sim.kfCount; i++) {
      const slot = (sim.kfHead - i + L.KF_DEPTH) % L.KF_DEPTH;
      const t = sim.kfViews[slot].meta[0];
      if (t < oldest) oldest = t;
    }
    const back = sim.tick - L.REWIND_TICKS;
    return back > oldest ? back : oldest;
  }

  // Drop the newest command and put the world back to the tick just before it (W01). Repeating
  // it until the journal is empty walks all the way back to tick 0, because undoing the first
  // command of a timeline returns the moment the world was created.
  function undoLast(sim) {
    if (sim.cmdWrite <= 0) return 0;
    const i = sim.cmdWrite - 1;
    const t = i > 0 ? sim.s.cmdTick[i] - 1 : 0;
    sim.cmdWrite = i;
    sim.cmdTail = i;
    return rewindTo(sim, t) >= 0 ? 1 : 0;
  }

  // ---- scripted runs (cross environment determinism, W03) ----------------------
  // Data driven so Node and the page execute the same table instead of two hand written
  // scripts. Each op is [tick, what, x, y, z, arg, arg2]; terrain ops happen before the tick,
  // a BUILD/REMOVE becomes a journal entry with the same tick, exactly like a click would.
  const OP = { FLATTEN: 1, TAG: 2, BUILD: 3, REMOVE: 4 };

  function runOps(seed, ops, ticks) {
    const sim = create(seed);
    for (let t = 1; t <= ticks; t++) {
      let terrain = 0;
      for (let i = 0; i < ops.length; i++) {
        const o = ops[i];
        if (o[0] !== t) continue;
        const what = o[1], x = o[2], y = o[3], z = o[4], arg = o[5], arg2 = o[6];
        if (what === OP.FLATTEN) { G.flatten(sim.s, x, y, arg, arg2, z); terrain = 1; }
        else if (what === OP.TAG) { sim.s.terrainTag[y * L.GRID_X + x] = arg; terrain = 1; }
        else if (what === OP.BUILD) pushCommand(sim, CMD.BUILD, D.cellOf(x, y, z), (arg2 << 4) | arg);
        else if (what === OP.REMOVE) pushCommand(sim, CMD.REMOVE, D.cellOf(x, y, z), 0);
      }
      if (terrain) G.rebuildTopology(sim.s);
      step(sim);
    }
    sim.hash = stateHash(sim);
    return sim;
  }

  // --------------------------------------------------------------- hashing -----
  // FNV-1a over every state byte, then the tick and the rng: the whole game state.
  function stateHash(sim) {
    const s = sim.s;
    let h = 2166136261 >>> 0;
    for (let i = 0; i < sim.views.length; i++) {
      const v = sim.views[i];
      for (let j = 0; j < v.length; j++) {
        h ^= v[j];
        h = Math.imul(h, 16777619) >>> 0;
      }
    }
    let t = sim.tick;
    for (let j = 0; j < 8; j++) { h = (h ^ (t & 255)) >>> 0; h = Math.imul(h, 16777619) >>> 0; t = Math.floor(t / 256); }
    h = (h ^ (sim.rng & 255)) >>> 0; h = Math.imul(h, 16777619) >>> 0;
    return h >>> 0;
  }

  // ------------------------------------------------------------- inspection ----
  // Total items alive: lane items plus machine slots (item conservation checks read this).
  function countItems(sim) {
    const s = sim.s;
    let n = 0;
    for (let c = 0; c < NC; c++) n += s.cellLaneCount[c] + s.cellSlotCount[c];
    return n;
  }

  function frontDist(sim, c) {
    const s = sim.s;
    return s.cellLaneCount[c] > 0 ? s.itemDist[c * LANES] : -1;
  }

  AF.SIM = {
    CMD: CMD, FLAG: FLAG, OP: OP, LIFT_PERIOD: LIFT_PERIOD, PIPE_FULL: PIPE_FULL,
    create: create, step: step, stepRaw: stepRaw, build: build, remove: remove,
    pushCommand: pushCommand, drainCommands: drainCommands, applyCommand: applyCommand,
    advanceItems: advanceItems, solveFluid: solveFluid, runMachines: runMachines,
    updateHeat: updateHeat, stateHash: stateHash, countItems: countItems,
    saveKeyframe: saveKeyframe, loadKeyframe: loadKeyframe, replayTo: replayTo,
    findKeyframe: findKeyframe, pushRear: pushRear, speedT: speedT, frontDist: frontDist,
    buildSlotViews: buildSlotViews, mergerTurn: mergerTurn,
    rewindTo: rewindTo, rewindFloor: rewindFloor, undoLast: undoLast,
    journalLength: journalLength, runOps: runOps
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = AF.SIM;
})();

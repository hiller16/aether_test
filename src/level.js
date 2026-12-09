(function () {
  'use strict';
  // Levels (plan 12.2) and the numbers the interface shows: goal progress, peak temperature,
  // the rolling throughput window of level 3, and the settlement statistics.
  //
  // Nothing here changes what the simulation does. It reads `stats[]` (which is part of the state,
  // so a rewind takes the counters back with everything else) and keeps the monotonic goal
  // progress, the win tick and the throughput window, none of which the logic depends on.
  const AF = globalThis.AF, L = AF.LAYOUT, D = AF.DEFS, G = AF.GRID, S = AF.SIM;
  const K = D.K, ITEM = D.ITEM, TAG = D.TAG;
  const GX = L.GRID_X, GY = L.GRID_Y;
  const TPS = L.TPS;
  const WINDOW = 20;                 // level 3's rolling throughput window, in seconds
  const DRAWS = 30;                  // the per frame draw call budget of plan 8 / acceptance R03
  const RING = 64;                   // one sample per second, so 64 s of history
  const cell = (x, y, z) => x + GX * (y + GY * z);

  // Resource cells are listed here instead of being rolled from the seed: the acceptance scripts
  // (K01..K04) place their buildings at fixed cells, so they have to know where the ore is. The
  // terrain still comes from the seed (genWorld), the shape entries then flatten the bench each
  // level needs, and only after that are the tags stamped, so a vein always sits on flat ground.
  //   shape  : [x0, y0, w, h, z] passed to GRID.flatten
  //   veins  : the upper left corner of a 3x3 field (same convention as stampResources)
  //   portal : where delivered items count, pre placed as part of the level
  const LEVELS = [null,
    {
      id: 1, name: 'Ore and Plate', seed: 1, limit: 300,
      target: { item: ITEM.PLATE, count: 20 },
      goal: 'Deliver 20 plates: miner -> belt -> furnace -> belt -> portal',
      teach: ['Build a miner on an ore field, run a belt into a furnace, then a belt from the furnace to the portal.',
        'Press R to turn a piece; a belt climbs a one step ledge with a ramp.'],
      extra: [],
      shape: [[5, 8, 22, 14, 3]],
      veins: [[7, 10], [7, 16]],
      geysers: [[13, 20]], springs: [],
      portal: [23, 10, 3], portalRot: 0,
      cam: { tx: 14, ty: 14, tz: 3, dist: 30, yaw: 126, pitch: 32 }
    },
    {
      id: 2, name: 'Split and Rise', seed: 2, limit: 420,
      target: { item: ITEM.CORE, count: 12 },
      goal: 'Deliver 12 cores over the ridge: split the ore, run a pipe, forge at the far end',
      teach: ['A 4 m ridge cuts the island in two: lift the line over it or route around it.',
        'A splitter feeds two runs at once; keep the aether pipe short, pressure falls with distance.'],
      extra: [],
      shape: [[4, 6, 24, 20, 3], [15, 6, 3, 20, 4], [8, 24, 12, 4, 3]],
      veins: [[6, 9], [6, 18], [21, 13]],
      geysers: [[22, 10], [11, 12]], springs: [[19, 14]],
      portal: [24, 16, 3], portalRot: 3,
      cam: { tx: 15, ty: 15, tz: 3, dist: 36, yaw: 126, pitch: 38 }
    },
    {
      id: 3, name: 'Cool and Throughput', seed: 3, limit: 600,
      target: { item: ITEM.CORE, count: 40 },
      goal: 'Deliver 40 cores, keep the reactor under 85 C, hold 30 cores/min for 20 s',
      teach: ['Two forges, two cloud water pumps: the reactor only stays cool while the pipes keep up.',
        'Watch the two sub goals: peak temperature and the 20 second throughput window.'],
      extra: ['peak reactor temperature <= 85 C',
        '30 cores/min over a rolling 20 s window, held for 20 s'],
      shape: [[4, 5, 24, 22, 3], [10, 10, 14, 12, 4]],
      veins: [[6, 8], [6, 18], [20, 8], [20, 20]],
      geysers: [[12, 8], [13, 22]], springs: [[9, 15], [24, 20]],
      portal: [22, 14, 4], portalRot: 0,
      cam: { tx: 15, ty: 15, tz: 4, dist: 40, yaw: 126, pitch: 42 }
    }];

  // Level 3 is the only one with the temperature and throughput conditions.
  function hasExtra(lv) { return lv.extra.length > 0; }

  // The bookkeeping a level needs on top of the state. Allocated once per sim and then reused,
  // so sample() never allocates.
  function state(sim) {
    let v = sim.lv;
    if (!v) {
      v = sim.lv = {
        idx: 0, best: 0, goalTick: -1, hot: 0, hotTick: -1, streak: 0, held: 0,
        ring: new Float32Array(RING), ringAt: 0, lastSample: -1, rate: 0
      };
    }
    return v;
  }

  function stamp(s, lv) {
    for (let i = 0; i < lv.veins.length; i++) {
      const x = lv.veins[i][0], y = lv.veins[i][1];
      for (let dy = 0; dy < 3; dy++) {
        for (let dx = 0; dx < 3; dx++) s.terrainTag[(y + dy) * GX + x + dx] = TAG.VEIN;
      }
    }
    for (let i = 0; i < lv.geysers.length; i++) s.terrainTag[lv.geysers[i][1] * GX + lv.geysers[i][0]] = TAG.GEYSER;
    for (let i = 0; i < lv.springs.length; i++) s.terrainTag[lv.springs[i][1] * GX + lv.springs[i][0]] = TAG.SPRING;
  }

  // Replace the world with a level. Called at boot and by __aether.loadLevel(n); the sim is
  // expected to be either brand new or about to be rewarmed, so everything that is not terrain
  // goes back to zero, including the keyframe ring and the command journal.
  // The optional third argument replaces the authored seed for the terrain noise and the item rng
  // (the start menu offers it). The plateau, the resource cells and the portal stay where the
  // level was drawn, so a new seed gives another island under the same tutorial.
  function loadLevel(sim, n, seed) {
    const lv = LEVELS[n] || LEVELS[1], s = sim.s;
    const sd = seed > 0 ? (seed | 0) : lv.seed;
    s.cellKind.fill(0);
    G.genWorld(s, sd);
    for (let i = 0; i < lv.shape.length; i++) {
      const q = lv.shape[i];
      G.flatten(s, q[0], q[1], q[2], q[3], q[4]);
    }
    s.terrainTag.fill(0);
    stamp(s, lv);
    s.stats.fill(0);
    s.cellTemp.fill(D.AMB);
    sim.tick = 0; sim.rng = sd | 0; sim.seed = sd;
    sim.cmdWrite = 0; sim.cmdFirst = 0; sim.cmdTail = 0; sim.forked = 0;
    sim.kfHead = -1; sim.kfCount = 0;
    sim.reactorCell = -1; sim.portalCell = -1; sim.rebuilds = 0; sim.ticksDone = 0;
    G.rebuildTopology(s);
    // The portal is part of the level: "delivered" means an item reached it.
    S.build(sim, cell(lv.portal[0], lv.portal[1], lv.portal[2]), K.PORTAL, lv.portalRot);
    G.rebuildTopology(s);
    const v = state(sim);
    v.idx = lv.id; v.best = 0; v.goalTick = -1; v.hot = 0; v.hotTick = -1;
    v.streak = 0; v.held = 0; v.ringAt = 0; v.lastSample = -1; v.rate = 0;
    v.ring.fill(0);
    S.saveKeyframe(sim);              // a level's own tick 0 is the earliest a rewind can reach
    sim.hash = S.stateHash(sim);
    return lv;
  }

  function delivered(sim, item) {
    const st = sim.s.stats;
    return item === ITEM.ORE ? st[D.ST.DEL_ORE] : item === ITEM.PLATE ? st[D.ST.DEL_PLATE]
      : st[D.ST.DEL_CORE];
  }

  // The hottest thing the acceptance criteria care about is the reactor (its cut out is 85 C).
  function peakReactor(sim) { return sim.s.stats[D.ST.PEAK_REACTOR]; }
  function peakAny(sim) {
    const st = sim.s.stats;
    return Math.max(st[D.ST.PEAK_REACTOR], st[D.ST.PEAK_FORGE], st[D.ST.PEAK_FURNACE]);
  }

  // One second of the throughput window: cores per minute over the last WINDOW seconds.
  function windowRate(sim, v) {
    const now = sim.s.stats[D.ST.DEL_CORE];
    const ago = v.ring[(v.ringAt + RING - WINDOW) % RING];
    return (now - ago) * 60 / WINDOW;
  }

  // Called once per tick by the caller that owns the clock (the page every frame, the tests every
  // step). It never allocates: everything it touches was made in state().
  function sample(sim) {
    const v = state(sim), lv = current(sim);
    if (!lv) return v;                 // a sandbox scene has no goal to track
    const got = delivered(sim, lv.target.item);
    const p = lv.target.count > 0 ? got / lv.target.count : 0;
    if (p > v.best) v.best = p;
    if (v.goalTick < 0 && v.best >= 1) v.goalTick = sim.tick;
    if (!v.hot && peakReactor(sim) > 85) { v.hot = 1; v.hotTick = sim.tick; }
    if (sim.tick % TPS === 0) {
      v.ring[v.ringAt] = sim.s.stats[D.ST.DEL_CORE];
      v.ringAt = (v.ringAt + 1) % RING;
      v.rate = windowRate(sim, v);
      if (v.rate >= 30) { v.streak++; if (v.streak >= WINDOW && !v.held) v.held = 1; }
      else v.streak = 0;
    }
    return v;
  }

  // 0..1, monotonic except for nothing: the value only ever follows the best count so far, and a
  // rewind lowers the counters but not the best (K06). A sandbox scene has no level at all, so
  // every reader here tolerates a state without one (the showcase and pressure worlds).
  function current(sim) { const v = sim.lv; return v ? LEVELS[v.idx] : null; }
  function progress(sim) { const v = sim.lv; return v ? Math.min(1, v.best) : 0; }
  function won(sim) { const v = sim.lv; return !!v && !!LEVELS[v.idx] && v.goalTick >= 0; }

  // Every condition of the level, in the order the HUD lists them.
  function conditions(sim) {
    const lv = current(sim) || LEVELS[1], v = state(sim);
    const out = [won(sim)];
    if (lv.id === 3) out.push(!v.hot, v.held === 1);
    return out;
  }

  // How many different building kinds are standing. The panel shows this next to the total.
  function kinds(per) {
    let n = 0;
    for (let i = 1; i < per.length; i++) if (per[i] > 0) n++;
    return n;
  }

  // The settlement and __aether.stats() read the same object, so K08 really compares the
  // panel with the numbers behind it. Allocated on purpose: it is built on demand, not per frame.
  function statsOf(sim, extra) {
    const lv = current(sim) || LEVELS[1], v = state(sim), s = sim.s, st = s.stats;
    const seconds = (v.goalTick >= 0 ? v.goalTick : sim.tick) / TPS;
    const per = new Int32Array(16);
    let buildings = 0;
    for (let c = 0; c < L.NC; c++) {
      const kind = s.cellKind[c] & 15;
      if (kind !== 0) { per[kind]++; buildings++; }
    }
    const out = {
      level: lv.id, name: lv.name, goal: lv.goal,
      seconds: Math.round(seconds * 10) / 10,
      limit: lv.limit,
      target: lv.target.count,
      delivered: Math.round(delivered(sim, lv.target.item)),
      produced: Math.round(st[D.ST.MADE_ORE] + st[D.ST.MADE_PLATE] + st[D.ST.MADE_CORE]),
      kinds: kinds(per),
      deliveredOre: Math.round(st[D.ST.DEL_ORE]),
      deliveredPlate: Math.round(st[D.ST.DEL_PLATE]),
      deliveredCore: Math.round(st[D.ST.DEL_CORE]),
      madePlate: Math.round(st[D.ST.MADE_PLATE]),
      madeCore: Math.round(st[D.ST.MADE_CORE]),
      perMin: seconds > 0 ? Math.round(delivered(sim, lv.target.item) / seconds * 600) / 10 : 0,
      buildings: buildings,
      byKind: per,
      peakTemp: Math.round(peakAny(sim) * 10) / 10,
      peakReactor: Math.round(peakReactor(sim) * 10) / 10,
      overheats: Math.round(st[D.ST.OVERHEAT]),
      discarded: Math.round(st[D.ST.DISCARDED]),
      built: Math.round(st[D.ST.BUILT]), removed: Math.round(st[D.ST.REMOVED]),
      rewinds: extra ? extra.rewinds | 0 : 0,
      draws: extra ? extra.draws | 0 : 0,
      maxDraws: DRAWS,
      won: won(sim) ? 1 : 0,
      hot: v.hot, held: v.held, rate: Math.round(v.rate * 10) / 10,
      progress: Math.round(progress(sim) * 1000) / 1000
    };
    return out;
  }

  // The fields the settlement panel renders, in order. hud.js builds one fixed node per entry
  // from this list and K08 walks the same list against statsOf(), so a field cannot be missing
  // from the panel without the test noticing.
  const PANEL = ['seconds', 'delivered', 'target', 'produced', 'perMin',
    'buildings', 'kinds', 'peakTemp', 'rewinds', 'draws', 'maxDraws', 'won'];
  const PANEL_LABEL = {
    seconds: 'time (s)', delivered: 'delivered', target: 'goal', produced: 'produced',
    perMin: 'per minute', buildings: 'buildings', kinds: 'kinds', peakTemp: 'peak temp (C)',
    rewinds: 'rewinds', draws: 'draw calls', maxDraws: 'draw budget', won: 'level cleared'
  };

  // The HUD line: goal text, n / N, and the two sub conditions for level 3.
  function goalText(sim, out) {
    const lv = current(sim), v = state(sim);
    if (!lv) {
      out.text = 'sandbox'; out.count = ''; out.pct = 0; out.sub = '';
      return out;
    }
    const got = Math.round(delivered(sim, lv.target.item));
    out.text = lv.goal;
    out.count = got + ' / ' + lv.target.count;
    out.pct = Math.round(progress(sim) * 100);
    out.sub = lv.id === 3
      ? 'peak ' + peakReactor(sim).toFixed(1) + ' C' + (v.hot ? ' OVER' : '') +
        '   ' + v.rate.toFixed(1) + ' core/min' + (v.held ? ' held' : '')
      : '';
    return out;
  }

  // Run a level with a scripted op list (tests/script.js). Same op semantics as SIM.runOps, but
  // it starts from the level's own world, samples the goal every tick, and can stop the moment
  // every condition is met. Returns the sim, so the caller reads stats/hash off it.
  function runLevel(n, ops, ticks, stopAtWin) {
    const sim = S.create(LEVELS[n] ? LEVELS[n].seed : 1);
    loadLevel(sim, n);
    for (let t = 1; t <= ticks; t++) {
      let terrain = 0;
      for (let i = 0; i < ops.length; i++) {
        const o = ops[i];
        if (o[0] !== t) continue;
        const what = o[1], x = o[2], y = o[3], z = o[4], arg = o[5], arg2 = o[6];
        if (what === S.OP.FLATTEN) { G.flatten(sim.s, x, y, arg, arg2, z); terrain = 1; }
        else if (what === S.OP.TAG) { sim.s.terrainTag[y * GX + x] = arg; terrain = 1; }
        else if (what === S.OP.BUILD) S.pushCommand(sim, S.CMD.BUILD, D.cellOf(x, y, z), (arg2 << 4) | arg);
        else if (what === S.OP.REMOVE) S.pushCommand(sim, S.CMD.REMOVE, D.cellOf(x, y, z), 0);
      }
      if (terrain) G.rebuildTopology(sim.s);
      S.step(sim);
      sample(sim);
      if (stopAtWin && won(sim)) {
        const c = conditions(sim);
        let all = true;
        for (let i = 0; i < c.length; i++) if (!c[i]) all = false;
        if (all) break;
      }
    }
    sim.hash = S.stateHash(sim);
    return sim;
  }

  const LV = {
    LEVELS: LEVELS, current: current, loadLevel: loadLevel, sample: sample, state: state,
    runLevel: runLevel,
    progress: progress, won: won, conditions: conditions,
    delivered: delivered, peakReactor: peakReactor, peakAny: peakAny,
    statsOf: statsOf, goalText: goalText, hasExtra: hasExtra,
    PANEL: PANEL, PANEL_LABEL: PANEL_LABEL,
    WINDOW: WINDOW, RING: RING, DRAWS: DRAWS
  };
  AF.LEVEL = LV;
  if (typeof module !== 'undefined' && module.exports) module.exports = LV;
})();

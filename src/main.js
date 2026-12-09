(function () {
  'use strict';
  // Boot and the main loop (plan section 10). The simulation runs on a fixed 30 TPS step that is
  // completely independent of the render rate; rendering interpolates between the last two ticks.
  // Right drag orbits, middle drag pans, the wheel zooms, left click builds (shift = remove).
  // The DOM is written at most 4 times a second and the frame path allocates nothing.
  const AF = globalThis.AF, L = AF.LAYOUT, D = AF.DEFS;
  const K = D.K, TAG = D.TAG;
  const canvas = document.getElementById('view');
  const boot = document.getElementById('boot');
  const DT = 1 / L.TPS;

  const PALETTE = [K.BELT, K.RAMP, K.BELT_EL, K.SPLITTER, K.MERGER, K.CHUTE, K.LIFT,
    K.MINE, K.FURNACE, K.FORGE, K.PIPE, K.PUMP, K.REACTOR, K.PORTAL];
  const NAMES = ['belt', 'ramp belt', 'elevated belt', 'splitter', 'merger', 'drop tube', 'lift',
    'miner', 'furnace', 'forge', 'pipe', 'pump', 'reactor', 'portal'];
  // The build bar shows the short form so a button never has to cut a name in half; the full name
  // stays in the selection line, in the tooltip and in the status readout.
  const SHORTS = ['belt', 'ramp', 'elevated', 'splitter', 'merger', 'drop tube', 'lift',
    'miner', 'furnace', 'forge', 'pipe', 'pump', 'reactor', 'portal'];
  const REASONS = ['ok', 'occupied', 'outside', 'too high', 'no support',
    'needs an ore vein', 'needs a spring or geyser', 'reactor already placed', 'nothing to remove'];

  const api = {
    version: AF.VERSION, gpu: 'pending', adapter: '', frames: 0, draws: 0, scene: 'showcase',
    layoutTotalBytes: L.total, tick: 0, items: 0, cpuMs: 0, cpuP95: 0, error: '',
    freeze: 0,                       // test hook: stop the simulation and the clock (R13)
    rewinding: 0,                    // 1 while the world is being run backwards (W07/W09)
    stateHash: function () { return sim ? AF.SIM.stateHash(sim) : 0; },
    // Test hooks: the journal length (W01/W09) and a build issued without a mouse (W09). A build
    // during a rewind is ignored, so the journal is the thing to look at.
    journal: function () { return sim ? AF.SIM.journalLength(sim) : 0; },
    buildAt: function (cell, kind, r) {
      if (rewinding) return 0;
      return AF.SIM.pushCommand(sim, AF.SIM.CMD.BUILD, cell, (((r | 0) & 3) << 4) | (kind & 15));
    },
    // Hold or release the rewind without a key event (W07/W09 drive the same code path as Z).
    rewindHold: function (on) {
      on = on ? 1 : 0;
      if (on && !rewindHeld) rewindTicks = 0;
      rewindHeld = on;
      return rewinding;
    },
    rewindFloor: function () { return sim ? AF.SIM.rewindFloor(sim) : 0; },
    // Blueprint hooks (W10-W12): the same calls the mouse drives, without a mouse.
    bp: function () {
      const i = BP.info();
      return { count: i.count, w: i.w, h: i.h, turn: i.turn, fail: i.fail, anchor: bpAnchor };
    },
    bpSelect: function (x0, y0, x1, y1, z) {
      bpAnchor = -1;
      return sim ? BP.select(sim, x0, y0, z, x1, y1) : 0;
    },
    bpRotate: function (n) { return BP.rotate(n | 0); },
    bpPaste: function (x, y, z, turn) {
      if (!sim || rewinding) return 0;
      return BP.paste(sim, x, y, z, turn === undefined ? undefined : (turn | 0), 1);
    },

    // Level hooks (K05, K08, S06): which level is loaded, whether it is cleared, the settlement
    // numbers the panel shows, and a way to change level without reloading the page.
    level: 0,
    levelInfo: function () {
      const lv = sim ? LV.current(sim) : null;
      return lv ? { id: lv.id, name: lv.name, goal: lv.goal, limit: lv.limit,
        target: lv.target.count, extra: lv.extra.length } : null;
    },
    progress: function () { return sim ? LV.progress(sim) : 0; },
    won: function () { return sim ? LV.won(sim) ? 1 : 0 : 0; },
    conditions: function () { return sim ? LV.conditions(sim).join(',') : ''; },
    stats: function () {
      if (!sim || !LV.current(sim)) return null;
      return LV.statsOf(sim, { rewinds: hud ? hud.rewinds : 0, draws: ren ? ren.drawsLast : 0 });
    },
    loadLevel: function (n, seed) { return doLoadLevel(n, seed); },
    // The start menu (plan 13, M6): the same buttons the mouse uses, plus the seed box.
    menu: {
      open: function () { return menu ? menu.open() : 0; },
      close: function () { return menu ? menu.close() : 0; },
      toggle: function () { return menu ? menu.toggle() : 0; },
      pick: function (n) { return menu ? menu.pick(n | 0) : 0; },
      isOpen: function () { return menu ? menu.isOpen : 0; },
      seed: function () { return menu ? menu.seed() : ''; },
      // Typing a seed and pressing Enter: the level is rebuilt on top of another world.
      setSeed: function (txt) {
        if (!menu) return 0;
        menu.input.value = String(txt === undefined ? '' : txt);
        return doLoadLevel(api.level, txt);
      }
    },
    // The particle pool (R15): how many slots are alive, the ceiling, and what was drawn last
    // frame. rate is the emission rate, so a test can switch it to zero and watch the pool drain.
    particles: function () {
      if (!ren || !ren.pt) return null;
      const p = ren.pt;
      return { active: p.active, max: p.max, drawn: ren.nParticles, rate: p.rate,
        spawned: p.spawned, dropped: p.dropped, free: p.freeTop, on: ren.particleOn };
    },
    // P01: the timestamp ledger. issued is how many frames asked for a query, read how many came
    // back, skipped how many frames had to be drawn without one because the ring was still full.
    timestamps: function () {
      const t = gpu && gpu.ts;
      if (!t) return null;
      return { on: t.on, issued: t.issued, read: t.read, skipped: t.skipped, maps: t.maps,
        failed: t.mapsFailed, last: t.last, max: t.max };
    },
    // P08: the world clock and the ticks a long frame cost it.
    clock: function () { return { tick: sim ? sim.tick : 0, dropped: tickDrop }; },
    // The island shell in the geometry buffer: how wide it is, how much of it is in use and a
    // fingerprint of its contents, so a test can prove a level load replaced it (S06/S07).
    island: function () {
      return ren ? { count: ren.islandCount, cap: ren.islandCap, hash: ren.islandHash } : null;
    },
    // Run the live world forward without drawing (K08 needs a finished level inside the page).
    // ops uses the same seven fields SIM.runOps takes, keyed on the absolute tick; the loop stops
    // as soon as every condition of the level is met. Returns the tick it stopped at.
    fastForward: function (n, ops) { return fastForward(n | 0, ops); },

    // R08 (docs/acceptance.md) measures the bloom around a reactor core, so it needs one that is
    // definitely glowing instead of whatever the earlier checks left in the world. Pin the two
    // inputs the core emissive reads - its temperature and the overheat latch - plus the clock the
    // glow pulses with, then freeze. Returns the core's world position from the instance list, so
    // the camera and the measurement rings sit on the thing that is actually lighting the frame.
    bloomScene: function (temp) {
      if (!sim || !ren) return null;
      const s = sim.s;
      let c = AF.RENDER.findCell(ren, K.REACTOR);
      if (c < 0) {                        // a world without one gets it built here
        const spot = D.cellOf(16, 16, AF.GRID.surfaceZ(s, D.cellOf(16, 16, 0)));
        if (!AF.SIM.build(sim, spot, K.REACTOR, 0)) return null;
        c = spot;
      }
      api.freeze = 1;                    // no tick may move the state between the two frames
      s.cellTemp[c] = temp > 0 ? temp : 72;
      s.cellFlags[c] &= ~AF.SIM.FLAG.OVERHEAT;
      gameT = (Math.PI / 2 + Math.PI * 2) / 3.1;   // the pulse at its brightest, then stopped
      AF.RENDER.snapshotPrev(ren);
      AF.FIELD.upload(gpu.field, sim.s);
      return { cell: c, temp: s.cellTemp[c], flags: s.cellFlags[c], time: gameT,
        core: AF.RENDER.partAnchor(ren, AF.MESH.PART.CORE) };
    },
    // The instance position of the reactor core (null when none is standing). Read one frame after
    // bloomScene, because a core built there only reaches the instance list on the next frame.
    coreAnchor: function () {
      return ren ? AF.RENDER.partAnchor(ren, AF.MESH.PART.CORE) : null;
    },
    // One cell of every resource the world has, plus a plain grass cell to compare it with, as
    // world positions on top of the deck. The interface check uses these to prove the ore field,
    // the geysers and the springs can be told apart on screen.
    resourceCells: function () {
      if (!sim) return null;
      const s = sim.s, ZS = L.GRID_X * L.GRID_Y, out = {};
      const TAG = D.TAG;
      const first = (tag) => {
        for (let i = 0; i < ZS; i++) {
          if (s.terrainTag[i] === tag) {
            return [i % L.GRID_X + 0.5, ((i / L.GRID_X) | 0) + 0.5, s.terrainH[i]];
          }
        }
        return null;
      };
      out[TAG.VEIN] = first(TAG.VEIN);
      out[TAG.GEYSER] = first(TAG.GEYSER);
      out[TAG.SPRING] = first(TAG.SPRING);
      out[TAG.PLAIN] = null;
      for (let y = 6; y < 26 && !out[TAG.PLAIN]; y++) {
        for (let x = 6; x < 26; x++) {
          const i = y * L.GRID_X + x;
          if (s.terrainTag[i] === TAG.PLAIN) {
            out[TAG.PLAIN] = [x + 0.5, y + 0.5, s.terrainH[i]];
            break;
          }
        }
      }
      return out;
    },

    // Test hooks: world to canvas pixels and canvas NDC to a build cell. Both allocate a
    // string, which is fine because the frame path never calls them.
    project: function (x, y, z) {
      const m = cam.viewProj;
      const w = (m[3] * x + m[7] * y + m[11] * z + m[15]) || 1;
      return (((m[0] * x + m[4] * y + m[8] * z + m[12]) / w * 0.5 + 0.5) * canvas.clientWidth).toFixed(1) + ',' +
        (((1 - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / w * 0.5 + 0.5))) * canvas.clientHeight).toFixed(1);
    },
    // "hit voxel|placement cell|kind|reason for a belt", all resolved against the live world
    pick: function (nx, ny) {
      const p = AF.RAYCAST.pick(sim.s, AF.RAYCAST.makeRay(cam, nx, ny, ray));
      if (p[8] === 0) return '-|-|0|-';
      const cell = p[3] + L.GRID_X * (p[4] + L.GRID_Y * p[5]);
      return p[0] + ',' + p[1] + ',' + p[2] + '|' + p[3] + ',' + p[4] + ',' + p[5] + '|'
        + p[8] + '|' + AF.GRID.canBuild(sim.s, cell, PALETTE[slot], rot);
    }
  };
  globalThis.__aether = api;

  let sim = null, cam = null, gpu = null, ren = null, hud = null, audio = null, menu = null;
  const HUD = AF.HUD;                  // src/hud.js: goal, dashboard, build bar, settlement
  const AU = AF.AUDIO;                  // src/audio.js: the node graph built at boot (plan 13)
  const ray = new Float32Array(6);
  const mouse = { nx: 0, ny: 0, has: false, drag: 0, lx: 0, ly: 0 };
  let slot = 0, rot = 0, reason = 0, shiftKey = false;
  const BP = AF.BLUEPRINT;              // src/blueprint.js: select, rotate, paste a block
  const LV = AF.LEVEL;                  // src/level.js: goals, progress and the settlement numbers
  const ghostXYZ = new Int32Array(3);   // placement cell of the ghost, for the paste anchor
  let bpAnchor = -1;                    // first corner of a selection, -1 while marking
  let acc = 0, last = 0, gameT = 0, hudAt = 0, fpsAt = 0, framesMark = 0, fps = 0;
  let tickDrop = 0;                   // ticks the world could not run because one frame was long
  const HUD_PERIOD = 250;              // the interface clock: 4 Hz (acceptance Z05)
  // Hold Z runs the world backwards (plan 9.1). REWIND_RATE is in game ticks per real tick, so 9
  // means a little over nine times realtime: the acceptance gate is 8x and the measurement of a
  // two second hold carries up to one frame of phase error, so the design speed sits above it. A
  // frame longer than ~22 ms drops to half, because a rewind replay costs more than a step (plan 16).
  const REWIND_RATE = 9, REWIND_SLOW = 1 / 45;
  let rewindHeld = 0, rewinding = 0, rAcc = 0, rewindTicks = 0;
  // frame time ring, kept in a preallocated pair of arrays so the statistics allocate nothing
  const RING = 256, ring = new Float32Array(RING), sorted = new Float32Array(RING);
  let ringAt = 0, ringFill = 0;

  // The status line is a HUD node too, so its writes are counted with every other one (Z05).
  function show(text) {
    if (hud) HUD.setText('status', text);
    else if (boot) boot.textContent = text;
  }

  // Fixed drawing buffer regardless of devicePixelRatio (spec section 3).
  function fit() {
    const w = 1920, h = 1200;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const scale = Math.min(window.innerWidth / w, window.innerHeight / h);
    canvas.style.width = Math.round(w * scale) + 'px';
    canvas.style.height = Math.round(h * scale) + 'px';
  }

  // ---- levels (M5) ---------------------------------------------------------------
  // Load one of the levels: the world, the camera, the clock and the interface all start over.
  // The warm-up runs the world a little so the first frame is not an empty island.
  // A seed typed into the start menu: digits are the seed itself, anything else is folded into one
  // so a word works too. Empty or "level" keeps the seed the level was authored with.
  function seedOf(text) {
    if (!text) return 0;
    const t = String(text).trim();
    if (t === '' || t === 'level') return 0;
    if (/^\d+$/.test(t)) return (Number(t) | 0) || 0;
    let h = 2166136261;
    for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619);
    return (h >>> 0) || 1;
  }

  function doLoadLevel(n, seed) {
    if (!sim) return 0;
    const lv = LV.loadLevel(sim, n | 0, seedOf(seed));
    api.level = lv.id;
    // The status line names the world that is loaded, so a level change shows up top left too
    // (it used to keep whatever the address bar asked for at boot).
    api.scene = 'level ' + lv.id;
    gameT = 0; acc = 0;
    if (hud) {
      HUD.hidePanel(hud);
      hud.rewinds = 0; hud.lastSec = -1; hud.ringAt = 0; hud.rate = 0;
      hud.tickMark = 0; hud.tickMarkSec = 0;
      hud.tickRate = 0;
    }
    if (cam) {
      cam.tx = lv.cam.tx; cam.ty = lv.cam.ty; cam.tz = lv.cam.tz;
      cam.dist = lv.cam.dist; cam.yaw = lv.cam.yaw; cam.pitch = lv.cam.pitch;
      cam.sTx = cam.tx; cam.sTy = cam.ty; cam.sYaw = cam.yaw; cam.sPitch = cam.pitch;
      cam.sDist = cam.dist;
    }
    rewindHeld = 0; rewinding = 0; rewindTicks = 0; rAcc = 0;
    if (ren) { AF.RENDER.refreshIsland(ren); AF.PARTICLE.reset(ren.pt); }
    AF.FIELD.upload(gpu.field, sim.s);
    return lv.id;
  }

  // The scripted ops of tests/scripts/*.js applied to the live world, tick by tick, with no
  // rendering in between. Terrain ops rebuild the topology the way SIM.runOps does.
  function fastForward(n, ops) {
    const S = AF.SIM, G = AF.GRID;
    let shaped = 0;
    for (let t = 0; t < n; t++) {
      const tick = sim.tick + 1;
      let terrain = 0;
      if (ops) {
        for (let i = 0; i < ops.length; i++) {
          const o = ops[i];
          // The script counts ticks from the level load, the page clock does not stop between the
          // load and this call, so the first round takes every op that is already due (in script
          // order) instead of matching one tick exactly.
          if (t === 0 ? o[0] > tick : o[0] !== tick) continue;
          const what = o[1], x = o[2], y = o[3], z = o[4], arg = o[5], arg2 = o[6];
          if (what === S.OP.FLATTEN) { G.flatten(sim.s, x, y, arg, arg2, z); terrain = 1; }
          else if (what === S.OP.TAG) { sim.s.terrainTag[y * L.GRID_X + x] = arg; terrain = 1; }
          else if (what === S.OP.BUILD) S.pushCommand(sim, S.CMD.BUILD, D.cellOf(x, y, z), (arg2 << 4) | arg);
          else if (what === S.OP.REMOVE) S.pushCommand(sim, S.CMD.REMOVE, D.cellOf(x, y, z), 0);
        }
      }
      if (terrain) { G.rebuildTopology(sim.s); shaped = 1; }
      S.step(sim);
      LV.sample(sim);
      const c = LV.conditions(sim);
      let all = true;
      for (let i = 0; i < c.length; i++) if (!c[i]) all = false;
      if (all && LV.won(sim)) break;
    }
    if (shaped && ren) AF.RENDER.refreshIsland(ren);
    AF.FIELD.upload(gpu.field, sim.s);
    return sim.tick;
  }

  // ---- the showcase world (M2) -------------------------------------------------
  // Four lines that exercise every building at once: the full chain (miner, furnace, forge,
  // reactor with both fluids), a splitter/merger pair, a lift with an elevated section crossing
  // a ground line plus a drop tube, and a ramp up onto the high terrace.
  function buildShowcase(sim) {
    const s = sim.s, G = AF.GRID, GX = L.GRID_X, GY = L.GRID_Y;
    const at = (x, y, z) => x + GX * (y + GY * z);
    G.flatten(s, 4, 4, 24, 24, 3);
    G.flatten(s, 20, 20, 8, 8, 4);
    const put = (x, y, z, kind, r) => { s.cellKind[at(x, y, z)] = kind | ((r || 0) << 4); };
    const tag = (x, y, t) => { s.terrainTag[y * GX + x] = t; };
    const line = (x, y, z, n, kind, r) => { for (let i = 0; i < n; i++) put(x + i, y, z, kind, r); };

    // A: miner -> furnace -> forge -> reactor, cooled by cloud water, fed with aether
    tag(5, 8, TAG.VEIN); put(5, 8, 3, K.MINE, 0);
    line(6, 8, 3, 3, K.BELT, 0); put(9, 8, 3, K.FURNACE, 0);
    line(10, 8, 3, 2, K.BELT, 0); put(12, 8, 3, K.FORGE, 0);
    line(13, 8, 3, 2, K.BELT, 0); put(15, 8, 3, K.REACTOR, 0);
    tag(5, 10, TAG.SPRING); put(5, 10, 3, K.PUMP, 0);
    line(6, 10, 3, 4, K.PIPE, 0); put(9, 9, 3, K.PIPE, 0);
    tag(5, 6, TAG.GEYSER); put(5, 6, 3, K.PUMP, 0);
    line(6, 6, 3, 10, K.PIPE, 0); put(12, 7, 3, K.PIPE, 0); put(15, 7, 3, K.PIPE, 0);

    // B: splitter feeds two routes of different length, merger burns the plates
    tag(4, 14, TAG.VEIN); put(4, 14, 3, K.MINE, 0);
    put(5, 14, 3, K.BELT, 0); put(6, 14, 3, K.SPLITTER, 0);
    line(7, 14, 3, 3, K.BELT, 0);
    put(6, 15, 3, K.BELT, 1); put(6, 16, 3, K.BELT, 0);
    line(7, 16, 3, 4, K.BELT, 0); put(10, 16, 3, K.BELT, 3); put(10, 15, 3, K.BELT, 3);
    put(10, 14, 3, K.MERGER, 0); put(11, 14, 3, K.BELT, 0);
    put(12, 14, 3, K.FURNACE, 0); put(13, 14, 3, K.BELT, 0); put(14, 14, 3, K.PORTAL, 0);
    tag(12, 16, TAG.SPRING); put(12, 16, 3, K.PUMP, 0); put(12, 15, 3, K.PIPE, 0);

    // C: lift up to an elevated line that crosses a ground line, then a drop tube down
    tag(5, 19, TAG.VEIN); put(5, 19, 3, K.MINE, 0);
    put(6, 19, 3, K.BELT, 0); put(7, 19, 3, K.LIFT, 0);
    put(7, 19, 4, K.BELT_EL, 0); put(8, 19, 4, K.BELT_EL, 0);
    put(9, 19, 4, K.BELT_EL, 0); put(10, 19, 4, K.CHUTE, 0);
    put(10, 19, 3, K.BELT, 0); put(11, 19, 3, K.BELT, 0); put(12, 19, 3, K.PORTAL, 0);
    tag(8, 16, TAG.VEIN); put(8, 16, 3, K.MINE, 1);
    put(8, 17, 3, K.BELT, 1); put(8, 18, 3, K.BELT, 1);
    put(8, 19, 3, K.BELT, 1); put(8, 20, 3, K.BELT, 1); put(8, 21, 3, K.PORTAL, 0);

    // D: ramp from the plateau onto the high terrace
    tag(17, 21, TAG.VEIN); put(17, 21, 3, K.MINE, 0);
    put(18, 21, 3, K.BELT, 0); put(19, 21, 3, K.RAMP, 0);
    put(20, 21, 4, K.BELT, 0); put(21, 21, 4, K.FURNACE, 0);
    put(22, 21, 4, K.BELT, 0); put(23, 21, 4, K.PORTAL, 0);
    G.rebuildTopology(s);
  }

  // ---- pressure scene (?scene=pressure, spec section 3, acceptance P07) ---------
  // Item, machine and fluid load at once, so a measured frame carries all of them:
  //   serpentine  27 rows of 27 belts, a miner on each free end and one furnace at the tail.
  //               Inflow is ten times the sink, so every belt packs to the 0.25 m minimum gap
  //               and the frame carries over 2000 items (2450 measured at HEAD of M5).
  //   bank        four rows of seven self fed [miner, belt, furnace, forge] units south of it,
  //               plus a column of forges on the east side. The bank is what P07's machine
  //               count asks for; a unit makes 1 ore per 27 ticks against 3 ore per 60 for its
  //               furnace, so it idles between cycles, which is exactly the on/off heat pattern
  //               the heat model costs per tick.
  //   pipe rack   the leftover columns at ground level and a deck one level above the bank and
  //               the east column, fed by pumps standing on tagged cells. A pipe stack links the
  //               two tiers through the vertical neighbour, so the solver carries pressure the
  //               length of the island instead of around one corner.
  function buildPressure(sim) {
    const s = sim.s, G = AF.GRID;
    const at = (x, y, z) => x + L.GRID_X * (y + L.GRID_Y * z);
    const put = (x, y, z, kind, r) => { s.cellKind[at(x, y, z)] = kind | ((r || 0) << 4); };
    const tag = (x, y, t) => { s.terrainTag[y * L.GRID_X + x] = t; };
    G.flatten(s, 0, 0, 32, 32, 3);
    for (let i = 0; i < 27; i++) {
      const y = 1 + i, westEnd = (i & 1) === 1;
      for (let x = 2; x <= 28; x++) put(x, y, 3, K.BELT, westEnd ? 2 : 0);
      put(westEnd ? 2 : 28, y, 3, K.BELT, 1);          // the turn that feeds the next row
      tag(westEnd ? 29 : 1, y, TAG.VEIN);
      put(westEnd ? 29 : 1, y, 3, K.MINE, westEnd ? 2 : 0);
    }
    put(28, 28, 3, K.FURNACE, 0);
    put(29, 28, 3, K.PORTAL, 0);
    // The bank: rows 28..31, seven units of four cells each (x = 0..27). The forge of every
    // unit sits one cell under the rack, so it draws the fluid the pumps up there push.
    for (let r = 0; r < 4; r++) {
      const y = 28 + r;
      for (let u = 0; u < 7; u++) {
        const x = u * 4;
        tag(x, y, TAG.VEIN);
        put(x, y, 3, K.MINE, 0); put(x + 1, y, 3, K.BELT, 0);
        put(x + 2, y, 3, K.FURNACE, 0); put(x + 3, y, 3, K.FORGE, 0);
      }
    }
    for (let y = 1; y <= 27; y++) put(30, y, 3, K.FORGE, 0);
    // Ground pipes: the two columns and the two rows the serpentine and the bank left free, each
    // with a pump on a tagged cell at its head.
    for (let y = 1; y <= 27; y++) {
      put(0, y, 3, K.PIPE, 1);
      put(31, y, 3, K.PIPE, 3);
      if ((y & 1) === 0) put(29, y, 3, K.PIPE, 0);
    }
    for (let x = 1; x <= 27; x++) put(x, 0, 3, K.PIPE, 0);
    tag(0, 0, TAG.GEYSER); put(0, 0, 3, K.PUMP, 0);
    tag(28, 0, TAG.SPRING); put(28, 0, 3, K.PUMP, 0);
    // One short run cools the bottleneck furnace from the side (the network R04 counts).
    tag(26, 29, TAG.SPRING); put(26, 29, 3, K.PUMP, 0);
    put(27, 29, 3, K.PIPE, 0); put(28, 29, 3, K.PIPE, 3);
    // The rack: one level above the bank and above the two free columns, joined to the pumps by
    // the pipe directly over each of them. Two holes keep it from shorting out the world: over
    // (28,28) it would hand the bottleneck furnace the big network, and over the spring run in
    // row 29 it would merge the two sources into one - R04 wants at least two networks.
    for (let y = 28; y <= 31; y++) for (let x = 0; x <= 31; x++) {
      if (y === 29 && x >= 26) continue;
      if (y === 28 && x === 28) continue;
      put(x, y, 4, K.PIPE, 0);
    }
    for (let y = 1; y <= 27; y++) {
      put(29, y, 4, K.PIPE, 0); put(30, y, 4, K.PIPE, 0); put(31, y, 4, K.PIPE, 0);
    }
    for (let x = 0; x <= 31; x++) put(x, 0, 4, K.PIPE, 0);
    // A second forge row stands in the middle of the north end of the rack: P07 wants 140
    // machines, and these take the aether the pumps push without needing anything else.
    for (let x = 1; x <= 28; x++) put(x, 31, 4, K.FORGE, 0);
    G.rebuildTopology(s);
  }

  // ---- picking and the ghost ---------------------------------------------------
  function toNdc(ev) {
    const b = canvas.getBoundingClientRect();
    mouse.nx = ((ev.clientX - b.left) / b.width) * 2 - 1;
    mouse.ny = 1 - ((ev.clientY - b.top) / b.height) * 2;
    mouse.has = true;
  }

  function updateGhost() {
    if (!mouse.has || mouse.drag) { ren.ghostCell = -1; return; }
    const p = AF.RAYCAST.pick(sim.s, AF.RAYCAST.makeRay(cam, mouse.nx, mouse.ny, ray));
    const gx = p[3], gy = p[4], gz = p[5];
    if (p[8] === 0 || gx < 0 || gy < 0 || gz < 0 ||
        gx >= L.GRID_X || gy >= L.GRID_Y || gz >= L.GRID_Z) { ren.ghostCell = -1; return; }
    const c = gx + L.GRID_X * (gy + L.GRID_Y * gz);
    ghostXYZ[0] = gx; ghostXYZ[1] = gy; ghostXYZ[2] = gz;
    ren.ghostCell = c;
    const taken = (sim.s.cellKind[c] & 15) !== 0;
    if (BP.info().count > 0 && !shiftKey) {
      // A held blueprint turns the click into a paste, so the ghost previews the block: the anchor
      // piece is drawn and tinted by whether the whole block would fit here (plan 9.1).
      ren.ghostKind = sim.s.bpKind[0];
      ren.ghostRot = sim.s.bpRot[0];
      reason = BP.plan(sim, gx, gy, gz) > 0 ? 0 : BP.info().fail;
    } else {
      ren.ghostKind = shiftKey && taken ? (sim.s.cellKind[c] & 15) : PALETTE[slot];
      ren.ghostRot = shiftKey && taken ? (sim.s.cellKind[c] >> 4) : rot;
      reason = shiftKey ? (taken ? 0 : 8) : AF.GRID.canBuild(sim.s, c, PALETTE[slot], rot);
    }
    AF.RENDER.setGhostTint(ren, reason === 0);
  }

  // B marks the first corner of a selection, B again takes the box between the two marks as the
  // blueprint; Escape drops whatever is held (plan 9.1).
  function bpMark() {
    updateGhost();
    const c = ren.ghostCell;
    if (c < 0) return 0;
    if (bpAnchor < 0) { bpAnchor = c; return 1; }
    const ax = bpAnchor % L.GRID_X, ay = ((bpAnchor / L.GRID_X) | 0) % L.GRID_Y;
    const az = (bpAnchor / (L.GRID_X * L.GRID_Y)) | 0;
    const n = BP.select(sim, ax, ay, az, ghostXYZ[0], ghostXYZ[1]);
    bpAnchor = -1;
    return n;
  }

  // A world change is always a journal entry, never an immediate mutation: the click lands at the
  // next tick (33 ms), applyCommand checks canBuild again, and the journal is what a rewind and a
  // replay both walk (plan 9.1). While the world runs backwards nothing is recorded (W09).
  function act() {
    const c = ren.ghostCell;
    if (c < 0 || rewinding) return;
    if (BP.info().count > 0 && bpAnchor < 0 && !shiftKey) {
      // A held blueprint pastes as a block: one BUILD per building, in the order the plan proved
      // works, so a paste rewinds and replays like any other build (plan 9.1, W04).
      if (BP.paste(sim, ghostXYZ[0], ghostXYZ[1], ghostXYZ[2], undefined, 1) > 0) AU.play(audio, 'thunk');
      return;
    }
    const put = shiftKey ? AF.SIM.pushCommand(sim, AF.SIM.CMD.REMOVE, c, 0)
      : (reason === 0 ? AF.SIM.pushCommand(sim, AF.SIM.CMD.BUILD, c, (rot << 4) | PALETTE[slot]) : 0);
    if (put) AU.play(audio, shiftKey ? 'click' : 'thunk');
  }

  // ---- input -------------------------------------------------------------------
  function bindInput() {
    canvas.addEventListener('pointerdown', (ev) => {
      AU.wake(audio);                   // the browser lets the clock start on this click
      toNdc(ev); updateGhost();
      if (ev.button === 2) mouse.drag = 1;
      else if (ev.button === 1) mouse.drag = 2;
      else if (ev.button === 0) act();
      mouse.lx = ev.clientX; mouse.ly = ev.clientY;
      if (canvas.setPointerCapture) canvas.setPointerCapture(ev.pointerId);
      ev.preventDefault();
    });
    canvas.addEventListener('pointermove', (ev) => {
      const dx = ev.clientX - mouse.lx, dy = ev.clientY - mouse.ly;
      mouse.lx = ev.clientX; mouse.ly = ev.clientY;
      if (mouse.drag === 1) AF.CAMERA.orbit(cam, dx, dy);
      else if (mouse.drag === 2) AF.CAMERA.pan(cam, dx, dy);
      toNdc(ev);
    });
    window.addEventListener('pointerup', () => { mouse.drag = 0; });
    canvas.addEventListener('wheel', (ev) => {
      toNdc(ev);
      AF.CAMERA.zoom(cam, ev.deltaY > 0 ? 1 : -1);
      ev.preventDefault();
    }, { passive: false });
    canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());
    window.addEventListener('keydown', (ev) => {
      AU.wake(audio);
      shiftKey = ev.shiftKey;
      const code = ev.code;
      // While the start menu is open it owns the keyboard, so a level cannot be built through it
      // and a digit is a level number instead of a build slot. Typing in the seed box stops the
      // event before it reaches here.
      if (menu && menu.isOpen) {
        if (document.activeElement === menu.input) return;
        if (code === 'KeyH' || code === 'Escape' || code === 'Enter') menu.close();
        else if (code === 'Digit1' || code === 'Digit2' || code === 'Digit3') {
          menu.pick(Number(code.charAt(5)));
        }
        ev.preventDefault();
        return;
      }
      if (code === 'KeyH' && menu) { menu.open(); ev.preventDefault(); return; }
      if (code === 'KeyR') {
        // With a blueprint held, R turns the block instead of the piece being placed (W11)
        if (BP.info().count > 0) BP.rotate(1); else rot = (rot + 1) & 3;
      }
      else if (code === 'KeyB') bpMark();
      else if (code === 'Escape') { BP.clear(); bpAnchor = -1; }
      else if (code === 'KeyE') slot = (slot + 1) % PALETTE.length;
      else if (code === 'KeyQ') slot = (slot + PALETTE.length - 1) % PALETTE.length;
      else if (code === 'KeyV') ren.shadowOn = ren.shadowOn ? 0 : 1;
      else if (code === 'KeyM') AU.toggle(audio);
      else if (code === 'KeyX') {
        updateGhost();
        if (ren.ghostCell >= 0 && !rewinding) AF.SIM.pushCommand(sim, AF.SIM.CMD.REMOVE, ren.ghostCell, 0);
      } else if (code === 'KeyZ') { if (!rewindHeld) rewindTicks = 0; rewindHeld = 1; }
      // Enter walks on to the next level once this one is cleared (plan 13).
      else if (code === 'Enter') { if (LV.won(sim)) doLoadLevel((api.level % 3) + 1); }
      else if (code.indexOf('Digit') === 0) {
        const n = Number(code.charAt(5));
        if (n >= 1 && n <= 9) slot = n - 1;
        else if (n === 0) slot = 9;
        else return;
      } else return;
      ev.preventDefault();
    });
    window.addEventListener('keyup', (ev) => {
      shiftKey = ev.shiftKey;
      if (ev.code === 'KeyZ') rewindHeld = 0;
    });
  }

  // ---- hud ---------------------------------------------------------------------
  function percentile(p) {
    const n = ringFill;
    if (n === 0) return 0;
    for (let i = 0; i < n; i++) sorted[i] = ring[i];
    for (let i = 1; i < n; i++) {                     // insertion sort, n <= 256
      const v = sorted[i];
      let j = i - 1;
      while (j >= 0 && sorted[j] > v) { sorted[j + 1] = sorted[j]; j--; }
      sorted[j + 1] = v;
    }
    return sorted[(p * (n - 1)) | 0];
  }

  const pickCell = new Int32Array(3);
  function cellText() {
    if (ren.ghostCell < 0) return '';
    const c = ren.ghostCell;
    pickCell[0] = c % L.GRID_X;
    pickCell[1] = ((c / L.GRID_X) | 0) % L.GRID_Y;
    pickCell[2] = (c / (L.GRID_X * L.GRID_Y)) | 0;
    return '   @ ' + pickCell[0] + ',' + pickCell[1] + ',' + pickCell[2];
  }

  // The blueprint part of the HUD line: the box that is held, or how far the selection got.
  function bpText() {
    const i = BP.info();
    if (i.count > 0) return '   BP ' + i.count + ' (' + i.w + 'x' + i.h + ') turn ' + (i.turn * 90);
    if (bpAnchor >= 0) return '   BP corner 1 of 2';
    return '';
  }

  // The sounds that follow a level instead of an event, sampled on the interface clock: how much
  // the furnaces and the forge are really making, how hot the reactor core is, and how fast the
  // world runs backwards. The counters are read instead of the per-tick flags on purpose, because
  // updateHeat clears those at the end of every tick and between two frames they are always zero.
  // A negative temperature tells the module this map has no reactor at all.
  let madeMark = 0, hotMark = 0, wonMark = 0;
  function soundUpdate(back) {
    const s = sim.s, st = s.stats;
    const made = st[D.ST.MADE_ORE] + st[D.ST.MADE_PLATE] + st[D.ST.MADE_CORE];
    const perSec = (made - madeMark) * (1000 / HUD_PERIOD);
    madeMark = made;
    const lm = s.listMachine, n = s.listCount[2];
    let makers = 0, cores = 0, heat = 0;
    for (let i = 0; i < n; i++) {
      const c = lm[i], k = s.cellKind[c] & 15;
      if (k === D.K.FURNACE || k === D.K.FORGE) makers++;
      else if (k === D.K.REACTOR) { cores++; heat += s.cellTemp[c]; }
    }
    // A furnace at full rate makes 0.5 plate/s, a forge 0.33 core/s; 0.45 is between the two, so a
    // line that runs flat out holds the hiss at its ceiling instead of clipping past it.
    const busy = makers > 0 ? perSec / (0.45 * makers) : 0;
    const temp = cores > 0 ? (heat / cores - D.AMB) / (90 - D.AMB) : -1;
    AU.levels(audio, busy, temp, back);
    const over = st[D.ST.OVERHEAT];
    if (over !== hotMark) { hotMark = over; AU.play(audio, 'beep'); }
    const w = LV.won(sim) ? 1 : 0;
    if (w !== wonMark) { wonMark = w; if (w) AU.play(audio, 'chord'); }
  }

  // The object the HUD reads. Filled in place so the 4 Hz update allocates nothing either; the
  // only allocation left in the interface is the statistics object of a finished level.
  const hudCtx = {
    sim: null, scene: '', fps: 0, cpuP50: 0, cpuP95: 0, gpuMs: 0, draws: 0, instances: 0,
    reason: 0, reasons: REASONS, names: NAMES, rot: 0, shift: false, bp: '', cell: '',
    stats: null, hint: 'Enter next level'
  };

  function updateHud(now) {
    let sum = 0;
    for (let i = 0; i < ringFill; i++) sum += ring[i];
    const avg = sum / (ringFill || 1);
    api.cpuP95 = percentile(0.95);
    hudCtx.sim = sim;
    hudCtx.scene = api.scene;
    hudCtx.fps = fps;
    hudCtx.cpuP50 = percentile(0.50);
    hudCtx.cpuP95 = api.cpuP95;
    hudCtx.gpuMs = gpu && gpu.ts ? gpu.ts.last : 0;
    // 0 = timestamps not switched on, 1 = on but nothing read back yet, 2 = adapter lacks the
    // feature. The dashboard picks one fixed string for each case, so the row never allocates.
    hudCtx.gpuNote = gpu ? (gpu.ts ? (gpu.ts.on > 0 ? 1 : 0) : 2) : 2;
    hudCtx.draws = ren.drawsLast;
    hudCtx.instances = ren.nParts + ren.nItems + ren.nClouds + ren.islandCount;
    hudCtx.reason = reason;
    hudCtx.rot = rot;
    hudCtx.shift = shiftKey;
    hudCtx.bp = bpText();
    hudCtx.cell = cellText();
    hudCtx.stats = LV.won(sim) ? LV.statsOf(sim, { rewinds: hud.rewinds, draws: ren.drawsLast }) : null;
    hud.slot = slot;                      // the highlight follows the keyboard as well as the mouse
    if (hud) HUD.update(hud, hudCtx);
    show('Aether Forge ' + api.version + '   ' + api.scene + '   ' + fps.toFixed(0) + ' fps' +
      '   cpu ' + avg.toFixed(2) + ' / p50 ' + hudCtx.cpuP50.toFixed(2) + ' / p95 ' +
      api.cpuP95.toFixed(2) + ' ms   draw ' + ren.drawsLast + '\n' +
      'tick ' + sim.tick + ' (' + (sim.tick / L.TPS).toFixed(1) + ' s)   items ' + api.items +
      '   machines ' + sim.s.listCount[2] + '   nets ' + sim.s.netCount[0] +
      '   passes ' + sim.passesLast +
      (rewinding ? '   REWIND -' + (rewindTicks / L.TPS).toFixed(1) + ' s of ' +
        ((sim.tick - AF.SIM.rewindFloor(sim)) / L.TPS).toFixed(0) : '') + '\n' +
      NAMES[slot] + '  rot ' + rot + bpText() + '   -> ' + REASONS[reason] + cellText() + '\n' +
      'right drag orbit   middle drag pan   wheel zoom   1-0 / Q E select   R rotate\n' +
      'B blueprint   X remove   shift-click removes   V shadows   Z rewind   M sound   ' +
      'Enter next level');
  }

  // ---- frame -------------------------------------------------------------------
  function frame(now) {
    const t0 = performance.now();
    const rawMs = last ? now - last : 0;      // the wall clock gap this frame is judged on (P06)
    let dt = rawMs * 0.001;
    last = now;
    if (!(dt > 0)) dt = 0.001;
    if (dt > 0.25) dt = 0.25;
    // A frame longer than a quarter second costs the world real game time: the accumulator is
    // clamped, so those ticks are never run. P08 counts them instead of hiding them in fps.
    if (dt === 0.25 && !api.freeze && !rewindHeld) tickDrop += (rawMs - 250) * 0.001 * L.TPS;
    acc += dt;
    // The particle clock: the same span the game clock advanced, so a frozen or rewinding world
    // holds its smoke in place instead of animating on top of a still picture (R13, R15).
    let pdt = 0;
    if (api.freeze) {
      acc = 0;                         // frozen frame: same sim state, same clock, pixel stable
    } else if (rewindHeld) {
      // Hold Z (plan 9.1): run the world backwards at REWIND_RATE realtime until the 30 s window
      // runs out. Nothing steps forward, so the clock, the journal and the game time all stand
      // still; the field and the interpolation base are refreshed once per frame instead.
      rewinding = 1;
      rAcc += (dt > REWIND_SLOW ? REWIND_RATE * 0.5 : REWIND_RATE) * dt * L.TPS;
      let back = rAcc | 0;
      if (back > 32) back = 32;        // one frame never replays more than a keyframe window
      if (back > 0) {
        rAcc -= back;
        const floor = AF.SIM.rewindFloor(sim);
        const target = sim.tick - back > floor ? sim.tick - back : floor;
        if (target < sim.tick) {
          const from = sim.tick;
          AF.SIM.rewindTo(sim, target);
          rewindTicks += from - sim.tick;      // how far this hold has pulled the world back
          AF.RENDER.snapshotPrev(ren);
          AF.FIELD.upload(gpu.field, sim.s);
        }
      }
      acc = 0;
    } else {
      if (rewinding) {
        // Released: carry nothing over. One hold counts once in the settlement panel (K08).
        if (rewindTicks > 0 && hud) hud.rewinds++;
        rewinding = 0; rAcc = 0; acc = 0;
      }
      while (acc >= DT) {
        AF.RENDER.snapshotPrev(ren);
        AF.SIM.step(sim);
        LV.sample(sim);                          // goal progress, peak temperature, throughput
        AF.FIELD.upload(gpu.field, sim.s);     // one writeBuffer of the boundary conditions (G05)
        acc -= DT;
      }
      gameT += dt;
      pdt = dt;
    }
    AF.CAMERA.update(cam, dt);
    updateGhost();
    AF.RENDER.frame(ren, cam, gameT, acc / DT, pdt);

    api.frames++;
    api.rewinding = rewinding;
    api.tick = sim.tick;
    api.draws = ren.drawsLast;
    api.items = AF.SIM.countItems(sim);
    const cost = performance.now() - t0;
    api.cpuMs = cost;
    // P01/P02/P06: one row of the measurement ring - the CPU span of this frame and the wall clock
    // gap to the previous one. The GPU column is filled a few frames later by the timestamp read
    // back (ts.index points at this row), which is why nothing here ever waits for the GPU.
    if (gpu && gpu.perf) {
      const perfIdx = gpu.perf.push(cost, rawMs);
      if (ren.tsSlot >= 0 && gpu.ts) gpu.ts.index[ren.tsSlot] = perfIdx;
    }
    ring[ringAt] = cost;
    ringAt = (ringAt + 1) % RING;
    if (ringFill < RING) ringFill++;
    if (now - fpsAt >= 500) {
      fps = (api.frames - framesMark) / ((now - fpsAt) * 0.001);
      fpsAt = now; framesMark = api.frames;
    }
    // The interface runs on its own 4 Hz clock, anchored instead of reset, so a fast frame never
    // squeezes a fifth update into the same second (Z05 counts writes per node per second).
    if (now - hudAt >= HUD_PERIOD) {
      hudAt += HUD_PERIOD;
      if (now - hudAt >= HUD_PERIOD) hudAt = now;   // a long stall: catch up by skipping, not twice
      soundUpdate(rewinding ? (dt > REWIND_SLOW ? 1 : 2) : 0);
      updateHud(now);
    }
    requestAnimationFrame(frame);
  }

  async function bootup() {
    fit();
    window.addEventListener('resize', fit);
    if (!navigator.gpu) {
      api.gpu = 'unavailable';
      show('Aether Forge ' + api.version + '\nWebGPU unavailable - Chrome/Edge 158 with WebGPU is required');
      return;
    }
    try {
      gpu = await AF.GPU.create(canvas);
      api.adapter = gpu.info ? (gpu.info.device || gpu.info.description || '') : '';
      sim = AF.SIM.create(20261208);
      // A scene is picked once at boot from the URL; nothing else may read location at runtime.
      // Double clicking the file starts a game (S06): the level scene is the default, and the two
      // worlds the rendering measurements are built on stay reachable through ?scene=.
      const query = typeof location !== 'undefined' ? location.search : '';
      const scene = query.indexOf('pressure') >= 0 ? 'pressure'
        : (query.indexOf('showcase') >= 0 ? 'showcase' : 'level');
      // ?level=2 and ?level=3 pick another level; anything else is the tutorial one.
      const levelNo = query.indexOf('level=') >= 0 ? Number(query.split('level=')[1].charAt(0)) : 1;
      api.scene = scene === 'level' ? 'level ' + levelNo : scene;
      if (scene === 'pressure') buildPressure(sim);
      else if (scene === 'showcase') buildShowcase(sim);
      // The level goes in before the assets: the island shell is baked from the terrain it shapes.
      else { LV.loadLevel(sim, levelNo); api.level = levelNo; }
      const assets = AF.RENDER.makeAssets(sim);
      AF.GPU.init(gpu, assets);
      ren = AF.RENDER.attach(gpu, sim, assets);
      // GPU timestamps cost a resolve and a map every few frames, so the measurement runs only
      // when the address bar asks for it (?ts=1, tests/perf.js); every other group then keeps
      // the production path untouched, which is exactly what G04 counts.
      if (gpu.ts) gpu.ts.on = query.indexOf('ts=1') >= 0 ? 1 : 0;
      ren.ghostOn = 1;
      // The particle pool (R15) is allocated once here, next to every other boot time buffer.
      ren.pt = AF.PARTICLE.create();
      cam = AF.CAMERA.create();
      cam.tx = 12; cam.ty = 13; cam.tz = 3.4; cam.dist = 30; cam.yaw = 126; cam.pitch = 32;
      if (scene === 'pressure') { cam.tx = 16; cam.ty = 15; cam.tz = 3; cam.dist = 44; cam.pitch = 54; }
      else if (scene === 'level') {
        const lv = LV.current(sim);
        cam.tx = lv.cam.tx; cam.ty = lv.cam.ty; cam.tz = lv.cam.tz;
        cam.dist = lv.cam.dist; cam.yaw = lv.cam.yaw; cam.pitch = lv.cam.pitch;
      }
      cam.sTx = cam.tx; cam.sTy = cam.ty; cam.sYaw = cam.yaw; cam.sPitch = cam.pitch;
      cam.sDist = cam.dist;
      // warm the world up so the first rendered frame is already a running factory; a level starts
      // at tick 0 because its own script is what builds it
      // The pressure world has to show a jammed factory the moment it opens: with the tail
      // furnace eating 3 ore a minute, over 2000 items (P07) need two minutes of inflow.
      const warm = scene === 'pressure' ? 3300 : (scene === 'showcase' ? 600 : 0);
      for (let i = 0; i < warm; i++) AF.SIM.step(sim);
      bindInput();
      // The interface exists once the world does: every node it will ever own is made here.
      hud = HUD.create(document, { palette: PALETTE, names: NAMES, shorts: SHORTS,
        onPick: function (i) { slot = i; } });
      HUD.show(hud, 1);
      // The start menu (M6, plan 13) is built from the same node set, so its buttons are counted
      // by the Z05 watcher like every other interface node.
      menu = HUD.menu(document, {
        levels: LV.LEVELS, onLevel: function (n) { doLoadLevel(n); },
        onSeed: function (txt) { return doLoadLevel(api.level, txt); }
      });
      // A player who double clicks the file is met by the menu; a page opened with ?scene= is an
      // acceptance or a measurement run and wants the world on screen instead of a card in front.
      if (scene === 'level' && query.indexOf('menu=0') < 0) menu.open(); else menu.close();
      // Sound is built the same way as the interface: every node at boot, before the first frame,
      // so playing anything afterwards only moves a gain or a frequency (Z06).
      audio = AU.attach();
      api.debug = { ren: ren, cam: cam, gpu: gpu, sim: sim, hud: hud };
      api.field = AF.FIELD.hooks(gpu.field, sim);   // acceptance probes (docs/acceptance.md G/Z)
      api.hud = HUD.hooks(hud);                     // Z05 counters, K05/K08 panel reads
      api.sound = AU.hooks(audio);                  // Z06 counters and a mouse-free way to play
      api.gpu = 'ok';
      if (boot && boot.classList) boot.classList.add('live');
      last = performance.now();
      fpsAt = last;
      requestAnimationFrame(frame);
    } catch (e) {
      api.gpu = 'failed';
      api.error = String(e && e.message ? e.message : e);
      api.errorStack = String(e && e.stack ? e.stack.split('\n').slice(0, 4).join(' / ') : '');
      show('Aether Forge ' + api.version + '\nWebGPU init failed: ' + api.error);
    }
  }

  if (typeof window !== 'undefined') window.addEventListener('DOMContentLoaded', bootup);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();

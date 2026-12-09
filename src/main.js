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

  let sim = null, cam = null, gpu = null, ren = null;
  const ray = new Float32Array(6);
  const mouse = { nx: 0, ny: 0, has: false, drag: 0, lx: 0, ly: 0 };
  let slot = 0, rot = 0, reason = 0, shiftKey = false;
  const BP = AF.BLUEPRINT;              // src/blueprint.js: select, rotate, paste a block
  const ghostXYZ = new Int32Array(3);   // placement cell of the ghost, for the paste anchor
  let bpAnchor = -1;                    // first corner of a selection, -1 while marking
  let acc = 0, last = 0, gameT = 0, hudAt = 0, fpsAt = 0, framesMark = 0, fps = 0;
  // Hold Z runs the world backwards (plan 9.1). REWIND_RATE is in game ticks per real tick, so 9
  // means a little over nine times realtime: the acceptance gate is 8x and the measurement of a
  // two second hold carries up to one frame of phase error, so the design speed sits above it. A
  // frame longer than ~22 ms drops to half, because a rewind replay costs more than a step (plan 16).
  const REWIND_RATE = 9, REWIND_SLOW = 1 / 45;
  let rewindHeld = 0, rewinding = 0, rAcc = 0, rewindTicks = 0;
  // frame time ring, kept in a preallocated pair of arrays so the statistics allocate nothing
  const RING = 256, ring = new Float32Array(RING), sorted = new Float32Array(RING);
  let ringAt = 0, ringFill = 0;

  function show(text) { if (boot) boot.textContent = text; }

  // Fixed drawing buffer regardless of devicePixelRatio (spec section 3).
  function fit() {
    const w = 1920, h = 1200;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const scale = Math.min(window.innerWidth / w, window.innerHeight / h);
    canvas.style.width = Math.round(w * scale) + 'px';
    canvas.style.height = Math.round(h * scale) + 'px';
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

  // ---- pressure scene (?scene=pressure, spec section 3) -------------------------
  // One serpentine of 27 rows snakes across the island and 54 miners pour onto it from the two
  // free edges, while a single furnace at the end is the bottleneck. Inflow is ten times the sink,
  // so every belt packs to the 0.25 m minimum gap and the frame ends up carrying over 2000 items.
  function buildPressure(sim) {
    const s = sim.s, G = AF.GRID;
    const at = (x, y, z) => x + L.GRID_X * (y + L.GRID_Y * z);
    const put = (x, y, z, kind, r) => { s.cellKind[at(x, y, z)] = kind | ((r || 0) << 4); };
    G.flatten(s, 1, 0, 30, 30, 3);
    for (let i = 0; i < 27; i++) {
      const y = 1 + i, westEnd = (i & 1) === 1;
      for (let x = 2; x <= 28; x++) put(x, y, 3, K.BELT, westEnd ? 2 : 0);
      put(westEnd ? 2 : 28, y, 3, K.BELT, 1);          // the turn that feeds the next row
      s.terrainTag[y * L.GRID_X + (westEnd ? 29 : 1)] = TAG.VEIN;
      put(westEnd ? 29 : 1, y, 3, K.MINE, westEnd ? 2 : 0);
    }
    put(28, 28, 3, K.FURNACE, 0);
    put(29, 28, 3, K.PORTAL, 0);
    // Fluids stay busy as well: one water run cools the bottleneck furnace, one water and one
    // aether run end in a closed cell so the solver has to hold pressure in a full network.
    const tag = (x, y, t) => { s.terrainTag[y * L.GRID_X + x] = t; };
    tag(25, 29, TAG.SPRING); put(25, 29, 3, K.PUMP, 0);
    for (let x = 26; x <= 27; x++) put(x, 29, 3, K.PIPE, 0);
    put(28, 29, 3, K.PIPE, 3);                     // turns south into the furnace
    tag(1, 0, TAG.SPRING); put(1, 0, 3, K.PUMP, 0);
    for (let x = 2; x <= 14; x++) put(x, 0, 3, K.PIPE, 0);
    tag(16, 30, TAG.GEYSER); put(16, 30, 3, K.PUMP, 0);
    for (let x = 17; x <= 24; x++) put(x, 30, 3, K.PIPE, 0);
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
      BP.paste(sim, ghostXYZ[0], ghostXYZ[1], ghostXYZ[2], undefined, 1);
      return;
    }
    if (shiftKey) AF.SIM.pushCommand(sim, AF.SIM.CMD.REMOVE, c, 0);
    else if (reason === 0) AF.SIM.pushCommand(sim, AF.SIM.CMD.BUILD, c, (rot << 4) | PALETTE[slot]);
  }

  // ---- input -------------------------------------------------------------------
  function bindInput() {
    canvas.addEventListener('pointerdown', (ev) => {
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
      shiftKey = ev.shiftKey;
      const code = ev.code;
      if (code === 'KeyR') {
        // With a blueprint held, R turns the block instead of the piece being placed (W11)
        if (BP.info().count > 0) BP.rotate(1); else rot = (rot + 1) & 3;
      }
      else if (code === 'KeyB') bpMark();
      else if (code === 'Escape') { BP.clear(); bpAnchor = -1; }
      else if (code === 'KeyE') slot = (slot + 1) % PALETTE.length;
      else if (code === 'KeyQ') slot = (slot + PALETTE.length - 1) % PALETTE.length;
      else if (code === 'KeyV') ren.shadowOn = ren.shadowOn ? 0 : 1;
      else if (code === 'KeyX') {
        updateGhost();
        if (ren.ghostCell >= 0 && !rewinding) AF.SIM.pushCommand(sim, AF.SIM.CMD.REMOVE, ren.ghostCell, 0);
      } else if (code === 'KeyZ') { if (!rewindHeld) rewindTicks = 0; rewindHeld = 1; }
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

  function updateHud(now) {
    let sum = 0;
    for (let i = 0; i < ringFill; i++) sum += ring[i];
    api.cpuP95 = percentile(0.95);
    show('Aether Forge ' + api.version + '   ' + fps.toFixed(0) + ' fps   cpu ' +
      (sum / (ringFill || 1)).toFixed(2) + ' / p95 ' + api.cpuP95.toFixed(2) +
      ' ms   draw ' + ren.drawsLast + '\n' +
      'tick ' + sim.tick + ' (' + (sim.tick / L.TPS).toFixed(1) + ' s)   items ' + api.items +
      '   machines ' + sim.s.listCount[2] + '   nets ' + sim.s.netCount[0] +
      '   passes ' + sim.passesLast +
      (rewinding ? '   REWIND -' + (rewindTicks / L.TPS).toFixed(1) + ' s of ' +
        ((sim.tick - AF.SIM.rewindFloor(sim)) / L.TPS).toFixed(0) : '') + '\n' +
      (shiftKey ? 'shift-click removes' : NAMES[slot] + '  rot ' + rot) + bpText() +
      '   -> ' + REASONS[reason] + cellText() + '\n' +
      'right drag orbit   middle drag pan   wheel zoom   1-9 / Q E select   R rotate   ' +
      'B blueprint   shift-click remove   X remove   V shadows   Z rewind');
    hudAt = now;
  }

  // ---- frame -------------------------------------------------------------------
  function frame(now) {
    const t0 = performance.now();
    let dt = (now - last) * 0.001;
    last = now;
    if (!(dt > 0)) dt = 0.001;
    if (dt > 0.25) dt = 0.25;
    acc += dt;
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
      if (rewinding) { rewinding = 0; rAcc = 0; acc = 0; }   // released: carry nothing over
      while (acc >= DT) {
        AF.RENDER.snapshotPrev(ren);
        AF.SIM.step(sim);
        AF.FIELD.upload(gpu.field, sim.s);     // one writeBuffer of the boundary conditions (G05)
        acc -= DT;
      }
      gameT += dt;
    }
    AF.CAMERA.update(cam, dt);
    updateGhost();
    AF.RENDER.frame(ren, cam, gameT, acc / DT);

    api.frames++;
    api.rewinding = rewinding;
    api.tick = sim.tick;
    api.draws = ren.drawsLast;
    api.items = AF.SIM.countItems(sim);
    const cost = performance.now() - t0;
    api.cpuMs = cost;
    ring[ringAt] = cost;
    ringAt = (ringAt + 1) % RING;
    if (ringFill < RING) ringFill++;
    if (now - fpsAt >= 500) {
      fps = (api.frames - framesMark) / ((now - fpsAt) * 0.001);
      fpsAt = now; framesMark = api.frames;
    }
    if (now - hudAt >= 250) updateHud(now);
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
      const scene = typeof location !== 'undefined' && location.search.indexOf('pressure') >= 0
        ? 'pressure' : 'showcase';
      if (scene === 'pressure') buildPressure(sim); else buildShowcase(sim);
      api.scene = scene;
      const assets = AF.RENDER.makeAssets(sim);
      AF.GPU.init(gpu, assets);
      ren = AF.RENDER.attach(gpu, sim, assets);
      ren.ghostOn = 1;
      cam = AF.CAMERA.create();
      cam.tx = 12; cam.ty = 13; cam.tz = 3.4; cam.dist = 30; cam.yaw = 126; cam.pitch = 32;
      if (scene === 'pressure') { cam.tx = 16; cam.ty = 15; cam.tz = 3; cam.dist = 44; cam.pitch = 54; }
      // warm the world up so the first rendered frame is already a running factory
      const warm = scene === 'pressure' ? 2400 : 600;
      for (let i = 0; i < warm; i++) AF.SIM.step(sim);
      bindInput();
      api.debug = { ren: ren, cam: cam, gpu: gpu, sim: sim };
      api.field = AF.FIELD.hooks(gpu.field, sim);   // acceptance probes (docs/acceptance.md G/Z)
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

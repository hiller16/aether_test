(function () {
  'use strict';
  // The particle pool (plan 11, acceptance R15): one fixed pool of 1024 slots for the smoke of a
  // furnace, the sparks of a forge and the embers of a reactor. Everything is allocated here once
  // at boot; the frame path only writes into these arrays, so R15 can be answered with a count
  // rather than with a memory profile.
  //
  // Slots are handed out from a free list, so the pool never moves and a slot that died is
  // immediately reusable. Instances are written in the same 12 float layout every other drawn
  // object uses (AF.LAYOUT.INSTANCE_BYTES), which means the particle draw reuses the billboard
  // vertex shader and costs exactly one extra draw call in the scene pass.
  const AF = globalThis.AF;
  const P = AF.PRNG;
  const MAX = 1024;
  const IFLOATS = 12;
  const K = AF.DEFS ? AF.DEFS.K : { FURNACE: 9, FORGE: 10, REACTOR: 13 };
  // Which buildings let something rise off them: the ones with a heat model. The machine list of the
  // simulation also carries belts and pipes, so the kind is checked instead of assumed.
  const EMITS = new Uint8Array(16);
  EMITS[K.FURNACE] = 1; EMITS[K.FORGE] = 1; EMITS[K.REACTOR] = 1;
  // sim.updateHeat clears the PRODUCING flag again at the end of every tick, so the frame path
  // cannot read it: a machine counts as working while it is mid cycle, or while its own heat model
  // holds it well above the baseline a cold idle machine sits at.
  const HOT_BASE = (AF.DEFS ? AF.DEFS.AMB : 20) + 25;
  function working(s, c) {
    return s.cellProg[c] !== 0 || s.cellTemp[c] > HOT_BASE;
  }

  // Emission kinds, carried to the shader in the material slot of the instance.
  const SMOKE = 0, SPARK = 1, DUST = 2, EMBER = 3;
  // A puff of smoke lives long, a spark is gone in a blink. None of them outlives a level.
  const LIFE = new Float32Array([2.6, 0.7, 1.4, 1.1]);
  const GROW = new Float32Array([0.9, -0.6, 0.5, -0.3]);
  const RISE = new Float32Array([0.85, 1.6, 0.5, 1.9]);
  const SPRAY = new Float32Array([0.20, 0.9, 0.25, 0.6]);

  function create() {
    const p = {
      max: MAX, active: 0, spawned: 0, dropped: 0, rate: 45, acc: 0, cursor: 0, rng: 0x9e3779b9,
      px: new Float32Array(MAX), py: new Float32Array(MAX), pz: new Float32Array(MAX),
      vx: new Float32Array(MAX), vy: new Float32Array(MAX), vz: new Float32Array(MAX),
      life: new Float32Array(MAX), span: new Float32Array(MAX),
      size: new Float32Array(MAX), grow: new Float32Array(MAX),
      kind: new Uint8Array(MAX), alive: new Uint8Array(MAX),
      free: new Int32Array(MAX), freeTop: MAX,
      inst: new Float32Array(MAX * IFLOATS)
    };
    for (let i = 0; i < MAX; i++) p.free[i] = MAX - 1 - i;   // slot 0 is handed out first
    return p;
  }

  // Drop every particle: a level load must not carry smoke from the world that was just replaced.
  function reset(p) {
    if (!p) return;                     // a level load can happen before the pool is attached
    p.active = 0; p.freeTop = MAX; p.acc = 0; p.cursor = 0; p.spawned = 0; p.dropped = 0;
    for (let i = 0; i < MAX; i++) { p.alive[i] = 0; p.free[i] = MAX - 1 - i; }
  }

  // HOT-BEGIN emit, update and write run on every rendered frame (see tools/hotscan.js).
  // One random [0,1) sample, written straight into p.u so nothing has to be returned.
  function rand(p) {
    p.rng = P.nextFloat(p.rng);
    return P.out[0];
  }

  function spawn(p, x, y, z, kind) {
    if (p.freeTop === 0) { p.dropped++; return -1; }
    const i = p.free[--p.freeTop];
    p.alive[i] = 1;
    p.px[i] = x; p.py[i] = y; p.pz[i] = z;
    p.vx[i] = (rand(p) - 0.5) * SPRAY[kind];
    p.vy[i] = (rand(p) - 0.5) * SPRAY[kind];
    p.vz[i] = RISE[kind] * (0.6 + 0.8 * rand(p));
    p.span[i] = LIFE[kind] * (0.75 + 0.5 * rand(p));
    p.life[i] = p.span[i];
    p.size[i] = kind === SPARK ? 0.07 : 0.16 + 0.12 * rand(p);
    p.kind[i] = kind;
    p.active++; p.spawned++;
    return i;
  }

  // Walk the machine list from a cursor and emit from the next machine that is actually working,
  // so the puff appears across the whole world instead of always at the first cell.
  function emit(p, s, dt) {
    const n = s.listCount[2];
    if (p.rate <= 0 || n === 0 || dt <= 0) { p.acc = 0; return 0; }
    p.acc += p.rate * dt;                       // rate is particles per second of game clock
    let made = 0;
    while (p.acc >= 1) {
      p.acc -= 1;
      // Look in at most 24 list entries: a world where nothing works emits nothing, and a busy
      // world never pays for a full scan per particle.
      let c = -1, tries = n < 24 ? n : 24;
      while (tries-- > 0) {
        p.cursor = (p.cursor + 1) % n;
        c = s.listMachine[p.cursor];
        if (EMITS[s.cellKind[c] & 15] === 1 && working(s, c)) break;
        c = -1;
      }
      if (c < 0) { p.acc = 0; break; }
      const k = s.cellKind[c] & 15;
      const x = (c % AF.LAYOUT.GRID_X) + 0.5 + (rand(p) - 0.5) * 0.3;
      const y = (((c / AF.LAYOUT.GRID_X) | 0) % AF.LAYOUT.GRID_Y) + 0.5 + (rand(p) - 0.5) * 0.3;
      const z = ((c / (AF.LAYOUT.GRID_X * AF.LAYOUT.GRID_Y)) | 0) + 1.05;
      if (k === K.FORGE) spawn(p, x, y, z, rand(p) < 0.75 ? SPARK : EMBER);
      else if (k === K.REACTOR) spawn(p, x, y, z + 0.35, EMBER);
      else spawn(p, x, y, z, rand(p) < 0.8 ? SMOKE : EMBER);
      made++;
      if (made >= 6) { p.acc = 0; break; }      // a long frame must not stampede the pool
    }
    return made;
  }

  // dt is the game clock, so a frozen world freezes the smoke with everything else (R13).
  function update(p, dt) {
    if (dt <= 0) return p.active;
    const drag = 1 - 0.6 * dt;
    for (let i = 0; i < MAX; i++) {
      if (p.alive[i] === 0) continue;
      const l = p.life[i] - dt;
      if (l <= 0) { p.alive[i] = 0; p.active--; p.free[p.freeTop++] = i; continue; }
      p.life[i] = l;
      const k = p.kind[i];
      p.vz[i] += (k === SPARK || k === EMBER ? -2.2 : 0.35) * dt;
      p.vx[i] *= drag; p.vy[i] *= drag;
      p.px[i] += p.vx[i] * dt; p.py[i] += p.vy[i] * dt; p.pz[i] += p.vz[i] * dt;
    }
    return p.active;
  }

  // Fill the instance buffer with the live particles. matEm.x of the shader carries the kind and
  // matEm.y the fade, so the fragment stage can pick a colour and an opacity without a table.
  function write(p, a, partBase) {
    let n = 0;
    for (let i = 0; i < MAX; i++) {
      if (p.alive[i] === 0) continue;
      const f = p.life[i] / p.span[i];
      const k = p.kind[i];
      const size = p.size[i] + GROW[k] * (1 - f);
      const o = n * IFLOATS;
      a[o] = p.px[i]; a[o + 1] = p.py[i]; a[o + 2] = p.pz[i];
      a[o + 3] = size < 0.01 ? 0.01 : size;
      a[o + 4] = 0; a[o + 5] = 0; a[o + 6] = 0; a[o + 7] = 1;
      a[o + 8] = partBase; a[o + 9] = 0;
      a[o + 10] = k === SPARK ? f : (f > 0.75 ? (1 - f) * 4 : f * 1.33);   // fade in, then out
      a[o + 11] = k + 1;
      n++;
    }
    return n;
  }
  // HOT-END

  const PARTICLE = {
    create: create, reset: reset, emit: emit, update: update, write: write, spawn: spawn,
    MAX: MAX, SMOKE: SMOKE, SPARK: SPARK, DUST: DUST, EMBER: EMBER
  };
  AF.PARTICLE = PARTICLE;
  if (typeof module !== 'undefined' && module.exports) module.exports = PARTICLE;
})();

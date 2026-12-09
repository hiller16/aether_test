'use strict';
// A group: logistics, fluid and heat logic on Node, no browser (docs/acceptance.md).
//
//   node tests/logic.js          run standalone, TAP on stdout
//   require('./logic.js').run(add)   from tests/verify.js
//
// Every scenario builds a fresh simulation from a seed, so a failure is reproducible.
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

function load() {
  globalThis.AF = globalThis.AF || {};
  for (const f of ['ns.js', 'layout.js', 'defs.js', 'prng.js', 'grid.js', 'sim.js', 'blueprint.js']) {
    require(path.join(ROOT, 'src', f));
  }
  return globalThis.AF;
}

function run(add, AF) {
  AF = AF || load();
  const L = AF.LAYOUT, D = AF.DEFS, G = AF.GRID, S = AF.SIM, BP = AF.BLUEPRINT;
  const K = D.K, ITEM = D.ITEM, TAG = D.TAG, ST = D.ST, LANES = L.LANES, SP = L.ITEM_SPACING;
  const cell = (x, y, z) => x + 32 * (y + 32 * z);
  const xOf = c => c % 32;
  const zOf = c => Math.floor(c / 1024);
  const V = (a, b, tol) => Math.abs(a - b) <= (tol === undefined ? 1e-6 : tol);
  const mk = seed => S.create(seed);
  const flat = (sim, x0, y0, w, h, z) => G.flatten(sim.s, x0, y0, w, h, z);
  const tag = (sim, x, y, t) => { sim.s.terrainTag[x + 32 * y] = t; };
  const B = (sim, x, y, z, kind, rot) => S.build(sim, cell(x, y, z), kind, rot | 0);
  const lanes = (sim, c) => sim.s.cellLaneCount[c];
  const dist = (sim, c, k) => sim.s.itemDist[c * LANES + k];
  const run_ = (sim, n) => { for (let i = 0; i < n; i++) S.step(sim); };
  function beltLine(sim, x0, y, z, len, rot) {
    let n = 0;
    for (let i = 0; i < len; i++) if (B(sim, x0 + i, y, z, K.BELT, rot)) n++;
    return n;
  }
  function countIn(sim, x0, y, z, len) {
    let n = 0;
    for (let i = 0; i < len; i++) n += lanes(sim, cell(x0 + i, y, z));
    return n;
  }
  function pathTotal(sim) {
    const s = sim.s;
    let sum = 0;
    for (let c = 0; c < L.NC; c++) {
      const n = s.cellLaneCount[c];
      for (let k = 0; k < n; k++) sum += xOf(c) + s.itemDist[c * LANES + k];
    }
    return sum;
  }

  // ---- A01 fixed 30 TPS step, boot-time allocation, tick budget ----------------
  const t0 = Date.now();
  const s01 = mk(1337);
  run_(s01, 1800);
  const ms01 = Date.now() - t0;
  add('A01 1800 ticks run on the generated island inside the budget',
    s01.tick === 1800 && ms01 < 2000, 'tick ' + s01.tick + ' in ' + ms01 + ' ms');

  // ---- A02 straight belt transport ------------------------------------------
  {
    const sim = mk(11);
    flat(sim, 4, 8, 12, 2, 2);
    tag(sim, 4, 8, TAG.VEIN);
    B(sim, 4, 8, 2, K.MINE, 0);
    beltLine(sim, 5, 8, 2, 8, 0);
    B(sim, 13, 8, 2, K.PORTAL, 0);
    let first = -1;
    for (let t = 1; t <= 900 && first < 0; t++) { S.step(sim); if (sim.s.stats[ST.DEL_ORE] > 0) first = t; }
    // mine cycle 27 ticks, then 9 cells at 0.02 m/tick = 450 ticks of travel
    add('A02 the first item reaches the portal on the analytic schedule',
      first === 478, 'tick ' + first + ' (analytic 478)');
    run_(sim, 600);
    const made = sim.s.stats[ST.MADE_ORE], got = sim.s.stats[ST.DEL_ORE];
    add('A02 throughput matches the recipe cycle and items are conserved',
      got >= 20 && made - got === S.countItems(sim),
      'made ' + made + ', delivered ' + got + ', still on belts ' + S.countItems(sim));
  }

  // ---- A03 jammed queue keeps the exact minimum gap ---------------------------
  {
    const sim = mk(11);
    flat(sim, 4, 8, 12, 2, 2);
    tag(sim, 4, 8, TAG.VEIN);
    B(sim, 4, 8, 2, K.MINE, 0);
    beltLine(sim, 5, 8, 2, 9, 0);                 // dead end at x=13
    run_(sim, 1800);
    let bad = 0, full = 0;
    for (let x = 5; x <= 13; x++) {
      const c = cell(x, 8, 2), n = lanes(sim, c);
      if (n < LANES) continue;
      full++;
      for (let k = 0; k < LANES; k++) if (!V(dist(sim, c, k), 1 - k * SP)) bad++;
    }
    add('A03 a blocked line packs at exactly the spacing',
      bad === 0 && full === 9, bad + ' wrong slots across ' + full + ' full cells');
    add('A03 the head item sits flush at the exit', V(dist(sim, cell(13, 8, 2), 0), 1),
      'dist ' + dist(sim, cell(13, 8, 2), 0));
  }

  // ---- A04 a cleared exit moves the whole queue in the same tick -------------
  {
    const sim = mk(23);
    flat(sim, 2, 20, 26, 2, 2);
    for (let x = 2; x <= 25; x++) sim.s.cellKind[cell(x, 20, 2)] = K.BELT;
    for (let x = 2; x <= 25; x++) {
      const c = cell(x, 20, 2);
      for (let k = 0; k < LANES; k++) S.pushRear(sim.s, c, 1 - k * SP, ITEM.ORE);
    }
    G.rebuildTopology(sim.s);
    S.advanceItems(sim);
    let shifted = 0;
    for (let x = 2; x <= 25; x++) if (!V(dist(sim, cell(x, 20, 2), 0), 1)) shifted++;
    add('A04 a blocked line does not move at all',
      shifted === 0 && S.countItems(sim) === 96, shifted + ' cells left their slot');
    // clear the exit: every queue member has to advance inside the very same tick
    sim.s.cellKind[cell(26, 20, 2)] = K.PORTAL;
    G.rebuildTopology(sim.s);
    const before = pathTotal(sim), n0 = S.countItems(sim);
    S.advanceItems(sim);
    const gained = pathTotal(sim) - before + 26;   // +26: the delivered item left x=25 at dist 1
    add('A04 all 95 survivors travel a full tick in that one tick',
      n0 === 96 && S.countItems(sim) === 95 && V(gained, (n0 - 1) * 0.02, 2e-3),
      'gained ' + gained.toFixed(4) + ' m (expect ' + ((n0 - 1) * 0.02).toFixed(4) + ')');
    add('A04 the fix point converges inside the pass cap', sim.passesLast < L.MAX_PASSES,
      'passes ' + sim.passesLast + ' of ' + L.MAX_PASSES);
  }

  // ---- A15/A16 ring networks --------------------------------------------------
  function ring(sim, x0, y0, w, h, z) {
    const s = sim.s;
    for (let i = 0; i < w; i++) s.cellKind[cell(x0 + i, y0, z)] = i === w - 1 ? K.BELT | (1 << 4) : K.BELT;
    for (let j = 1; j < h; j++) s.cellKind[cell(x0 + w - 1, y0 + j, z)] = j === h - 1 ? K.BELT | (2 << 4) : K.BELT | (1 << 4);
    for (let i = w - 2; i >= 0; i--) s.cellKind[cell(x0 + i, y0 + h - 1, z)] = i === 0 ? K.BELT | (3 << 4) : K.BELT | (2 << 4);
    for (let j = h - 2; j >= 1; j--) s.cellKind[cell(x0, y0 + j, z)] = K.BELT | (3 << 4);
  }
  function ringCells(x0, y0, w, h, z) {
    const out = [];
    for (let i = 0; i < w; i++) out.push(cell(x0 + i, y0, z));
    for (let j = 1; j < h; j++) out.push(cell(x0 + w - 1, y0 + j, z));
    for (let i = w - 2; i >= 0; i--) out.push(cell(x0 + i, y0 + h - 1, z));
    for (let j = h - 2; j >= 1; j--) out.push(cell(x0, y0 + j, z));
    return out;
  }
  {
    const sim = mk(91);
    flat(sim, 2, 18, 12, 8, 2);
    ring(sim, 4, 20, 6, 5, 2);
    G.rebuildTopology(sim.s);
    const cs = ringCells(4, 20, 6, 5, 2);
    add('A15 the ring closes back on itself',
      sim.s.cellNext[cs[cs.length - 1]] === cs[0], 'cells ' + cs.length);
    for (const c of cs) S.pushRear(sim.s, c, 0.1, ITEM.ORE);
    run_(sim, 1499);
    const snap = new Float32Array(L.NI);
    snap.set(sim.s.itemDist);
    S.step(sim);
    let frozen = 0, seen = 0;
    for (const c of cs) {
      for (let k = 0; k < lanes(sim, c); k++) {
        seen++;
        if (sim.s.itemDist[c * LANES + k] === snap[c * LANES + k]) frozen++;
      }
    }
    add('A15 18 items in an 18 cell ring keep circulating for 1500 ticks',
      seen === 18 && frozen === 0 && sim.passesLast < L.MAX_PASSES,
      seen + ' items, ' + frozen + ' frozen, passes ' + sim.passesLast);

    // a saturated ring with a mine feeding it and a portal tapping it
    const sim2 = mk(92);
    flat(sim2, 2, 6, 12, 8, 2);
    ring(sim2, 4, 8, 6, 5, 2);
    const cs2 = ringCells(4, 8, 6, 5, 2);
    sim2.s.cellKind[cs2[3]] = K.PORTAL;                     // tap
    tag(sim2, 3, 8, TAG.VEIN);
    sim2.s.cellKind[cell(3, 8, 2)] = K.MINE;                // injected into cs2[0]
    G.rebuildTopology(sim2.s);
    let i0 = 0;
    for (const c of cs2) {
      if ((sim2.s.cellKind[c] & 15) === K.PORTAL) continue;
      for (let k = 0; k < LANES; k++) if (S.pushRear(sim2.s, c, 1 - k * SP, ITEM.ORE)) i0++;
    }
    run_(sim2, 1500);
    const tap = sim2.s.stats[ST.DEL_ORE], mine = sim2.s.stats[ST.MADE_ORE];
    add('A16 a saturated ring still drains through the tap (no deadlock)',
      tap > 10 && mine > 10, 'tap ' + tap + ', mine ' + mine + ', on ring ' + S.countItems(sim2));
    add('A16 the ring conserves every item',
      i0 + mine === tap + S.countItems(sim2),
      i0 + ' seeded + ' + mine + ' mined != ' + tap + ' tapped + ' + S.countItems(sim2) + ' alive');
  }

  // ---- A18/A17 furnace recipe and conservation, A19 heat ----------------------
  {
    // mine -> belt -> furnace -> belt -> portal, optionally cooled by a spring pump beside it
    const rig = (seed, water) => {
      const sim = mk(seed);
      flat(sim, 2, 24, 16, 3, 2);
      tag(sim, 3, 24, TAG.VEIN);
      B(sim, 3, 24, 2, K.MINE, 0);
      B(sim, 4, 24, 2, K.BELT, 0);
      B(sim, 5, 24, 2, K.FURNACE, 0);
      B(sim, 6, 24, 2, K.BELT, 0);
      B(sim, 7, 24, 2, K.PORTAL, 0);
      if (water) { tag(sim, 5, 25, TAG.SPRING); B(sim, 5, 25, 2, K.PUMP, 0); }
      return sim;
    };
    const sim = rig(101, true);
    run_(sim, 9000);
    const F = cell(5, 24, 2);
    let oreAlive = 0;
    for (let c = 0; c < L.NC; c++) {
      for (let k = 0; k < lanes(sim, c); k++) if (sim.s.itemKind[c * LANES + k] === ITEM.ORE) oreAlive++;
    }
    if (sim.s.cellSlotKind[F] === ITEM.ORE) oreAlive += sim.s.cellSlotCount[F];
    const oreMade = sim.s.stats[ST.MADE_ORE], plateMade = sim.s.stats[ST.MADE_PLATE];
    // the mine runs 1 ore / 27 ticks and the furnace eats 3 per cycle: 9000 ticks is 333 ore
    // -> at most 111 cycles -> 222 plate. The mine, not the furnace, is the limit.
    add('A18 a cooled furnace keeps the 3 ore -> 2 plate ratio for 5 minutes',
      plateMade >= 200 && plateMade <= 222 && oreMade >= 320,
      oreMade + ' ore -> ' + plateMade + ' plate, delivered ' + sim.s.stats[ST.DEL_PLATE]);
    add('A17 nothing vanishes in the furnace chain',
      Math.abs(oreMade - oreAlive - 1.5 * plateMade) <= 3,
      oreMade + ' ore made, ' + oreAlive + ' alive, ' + plateMade + ' plate made (spent ' + (oreMade - oreAlive) + ')');
    add('A18 cooling water holds the furnace far below its limit',
      sim.s.stats[ST.PEAK_FURNACE] < 45 && sim.s.cellTemp[F] < 45,
      'peak ' + sim.s.stats[ST.PEAK_FURNACE].toFixed(1) + ' C, now ' + sim.s.cellTemp[F].toFixed(1) + ' C');

    const hot = rig(102, false);
    let cooled = false, tripped = 0, peak = 0, madeBefore = 0, madeAfter = 0;
    for (let t = 1; t <= 9000; t++) {
      S.step(hot);
      const c = cell(5, 24, 2);
      if (hot.s.cellTemp[c] > peak) peak = hot.s.cellTemp[c];
      if ((hot.s.cellFlags[c] & S.FLAG.OVERHEAT) && tripped === 0) tripped = t;
    }
    madeBefore = hot.s.stats[ST.DEL_PLATE];
    // now feed it cooling water: the latch has to release below 75 C and production resumes
    tag(hot, 5, 25, TAG.SPRING);
    B(hot, 5, 25, 2, K.PUMP, 0);
    for (let t = 1; t <= 900; t++) {
      S.step(hot);
      const c = cell(5, 24, 2);
      if (!(hot.s.cellFlags[c] & S.FLAG.OVERHEAT) && hot.s.cellTemp[c] < 75) cooled = true;
    }
    madeAfter = hot.s.stats[ST.DEL_PLATE];
    add('A19 a furnace without cooling water trips its limit inside two minutes',
      tripped > 0 && tripped < 3600, 'first trip at tick ' + tripped);
    add('A19 the overheat latch tops out at the limit and releases with water',
      peak <= 90.5 && cooled && madeAfter > madeBefore &&
      D.HEAT[K.FURNACE].over - D.HEAT[K.FURNACE].restart >= 15,
      'peak ' + peak.toFixed(2) + ' C, released ' + cooled + ', plate ' + madeBefore + ' -> ' + madeAfter);
  }


  {
    const buildNet = (sim) => {
      flat(sim, 1, 2, 30, 8, 2);
      tag(sim, 2, 4, TAG.VEIN);
      B(sim, 2, 4, 2, K.MINE, 0);
      B(sim, 3, 4, 2, K.BELT, 0);
      B(sim, 4, 4, 2, K.SPLITTER, 0);
      B(sim, 5, 4, 2, K.BELT, 0); B(sim, 6, 4, 2, K.BELT, 0);
      B(sim, 5, 3, 2, K.BELT, 3); B(sim, 5, 2, 2, K.BELT, 3);
      B(sim, 5, 5, 2, K.MERGER, 3);
      B(sim, 6, 5, 2, K.BELT, 0);
      B(sim, 7, 4, 2, K.MERGER, 0);
      B(sim, 8, 4, 2, K.BELT, 0); B(sim, 9, 4, 2, K.PORTAL, 0);
    };
    const base = mk(51);
    buildNet(base);
    run_(base, 400);
    const reference = S.stateHash(base);
    let same = 0, tries = 0, listN = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const sim = mk(51);
      buildNet(sim);
      // permute the walk order of the item pass; the fix point must not care
      let r = (seed * 2654435761) | 0;
      const n = sim.s.listCount[0];
      if (seed === 1) listN = n;
      for (let i = n - 1; i > 0; i--) {
        r = AF.PRNG.next(r);
        const j = ((r >>> 8) % (i + 1)) | 0;
        const t = sim.s.listPath[i]; sim.s.listPath[i] = sim.s.listPath[j]; sim.s.listPath[j] = t;
      }
      run_(sim, 400);
      tries++;
      if (S.stateHash(sim) === reference) same++;
    }
    add('A05 six shuffled walk orders reach the same state hash',
      same === tries && listN > 6, same + '/' + tries + ' identical, hash ' + reference);
  }

  // ---- W02 same seed + same ops => bit identical state -------------------------
  {
    // a scripted round: build a mine line, tap it with water, smelt, tear a cell out and
    // put it back at another height; the hash is taken at three checkpoints
    const script = (sim) => {
      const out = new Int32Array(3);
      for (let t = 1; t <= 900; t++) {
        if (t === 30) { flat(sim, 6, 12, 20, 2, 2); tag(sim, 7, 12, TAG.VEIN); B(sim, 7, 12, 2, K.MINE, 0); }
        if (t === 90) for (let x = 8; x <= 18; x++) B(sim, x, 12, 2, x === 18 ? K.PORTAL : K.BELT, 0);
        if (t === 150) { B(sim, 8, 12, 2, K.FURNACE, 0); }
        if (t === 240) { tag(sim, 8, 13, TAG.SPRING); B(sim, 8, 13, 2, K.PUMP, 0); }
        if (t === 420) S.remove(sim, cell(14, 12, 2));
        if (t === 480) { flat(sim, 13, 12, 3, 1, 3); B(sim, 14, 12, 3, K.BELT, 0); }
        if (t === 640) { B(sim, 10, 12, 2, K.SPLITTER, 0); B(sim, 10, 11, 2, K.BELT, 1); }
        S.step(sim);
        if (t === 300 || t === 600 || t === 900) out[(t / 300 | 0) - 1] = S.stateHash(sim);
      }
      return out;
    };
    const a = script(mk(4242)), b = script(mk(4242)), c = script(mk(4243));
    let equal = 0;
    for (let i = 0; i < 3; i++) if (a[i] === b[i]) equal++;
    add('W02 the same seed and ops reach the same hash at every checkpoint',
      equal === 3 && a[2] !== 0, 'hash ' + a[0] + ' / ' + a[1] + ' / ' + a[2]);
    add('W02 the hash is sensitive to the world seed',
      c[2] !== a[2] && c[2] !== b[2], 'other seed ' + c[2] + ' vs ' + a[2]);
  }

  // ---- A09/A10 merger fairness ------------------------------------------------
  {
    const rig = (sim) => {
      flat(sim, 4, 5, 10, 8, 2);
      B(sim, 8, 8, 2, K.MERGER, 0);          // accepts from +y, -x, -y; outputs +x
      B(sim, 8, 9, 2, K.BELT, 3);            // feeder A
      B(sim, 7, 8, 2, K.BELT, 0);            // feeder B
      beltLine(sim, 9, 8, 2, 3, 0);
      B(sim, 12, 8, 2, K.PORTAL, 0);
    };
    const sim = mk(41);
    rig(sim);
    let inj = 0;
    for (let t = 1; t <= 800; t++) {
      if (t % 16 === 1 && S.pushRear(sim.s, cell(8, 9, 2), 0, ITEM.ORE)) inj++;
      if (t % 16 === 9 && S.pushRear(sim.s, cell(7, 8, 2), 0, ITEM.PLATE)) inj++;
      S.step(sim);
    }
    const ore = sim.s.stats[ST.DEL_ORE], plate = sim.s.stats[ST.DEL_PLATE];
    add('A09 two equal inputs are taken alternately',
      ore > 10 && Math.abs(ore - plate) <= 1 && ore + plate + S.countItems(sim) === inj,
      'ore ' + ore + ', plate ' + plate + ', alive ' + S.countItems(sim) + ', injected ' + inj);

    const sim2 = mk(42);
    rig(sim2);
    let inj2 = 0;
    for (let t = 1; t <= 800; t++) {
      if (t % 16 === 1 && S.pushRear(sim2.s, cell(7, 8, 2), 0, ITEM.PLATE)) inj2++;
      S.step(sim2);
    }
    run_(sim2, 400);                                  // let the last one arrive
    add('A10 a single input is not starved by the fairness rule',
      sim2.s.stats[ST.DEL_PLATE] === inj2 && sim2.s.stats[ST.DEL_ORE] === 0,
      sim2.s.stats[ST.DEL_PLATE] + ' of ' + inj2 + ' plates passed');
  }

  // ---- A11 ramps connect across heights --------------------------------------
  {
    const sim = mk(61);
    flat(sim, 3, 4, 12, 2, 2);
    sim.s.cellKind[cell(4, 4, 2)] = K.BELT;
    sim.s.cellKind[cell(5, 4, 2)] = K.RAMP;                    // uphill, faces +x
    sim.s.cellKind[cell(7, 4, 3)] = K.BELT;
    sim.s.cellKind[cell(6, 4, 3)] = K.BELT;
    sim.s.cellKind[cell(8, 4, 3)] = K.PORTAL;
    sim.s.cellKind[cell(10, 4, 3)] = K.RAMP;                   // downhill, faces +x
    sim.s.cellKind[cell(11, 4, 2)] = K.BELT;
    G.rebuildTopology(sim.s);
    add('A11 an uphill ramp links to the cell one level above',
      sim.s.cellNext[cell(5, 4, 2)] === cell(6, 4, 3),
      'next ' + sim.s.cellNext[cell(5, 4, 2)] + ' want ' + cell(6, 4, 3));
    add('A11 a downhill ramp links to the cell one level below',
      sim.s.cellNext[cell(10, 4, 3)] === cell(11, 4, 2),
      'next ' + sim.s.cellNext[cell(10, 4, 3)] + ' want ' + cell(11, 4, 2));
    let inj = 0;
    for (let t = 1; t <= 900; t++) {
      if (t % 20 === 1 && S.pushRear(sim.s, cell(4, 4, 2), 0, ITEM.ORE)) inj++;
      S.step(sim);
    }
    add('A11 items cross the height change and reach the portal',
      sim.s.stats[ST.DEL_ORE] > 0 && inj === sim.s.stats[ST.DEL_ORE] + S.countItems(sim),
      'delivered ' + sim.s.stats[ST.DEL_ORE] + ' of ' + inj);
  }

  // ---- A12 elevated belts cross ground belts without linking ------------------
  {
    const sim = mk(67);
    flat(sim, 3, 6, 12, 10, 2);
    for (let x = 4; x <= 10; x++) sim.s.cellKind[cell(x, 10, 3)] = K.BELT_EL;
    for (let y = 7; y <= 13; y++) sim.s.cellKind[cell(7, y, 2)] = K.BELT | (1 << 4);
    G.rebuildTopology(sim.s);
    add('A12 the elevated line stays on its own height',
      sim.s.cellNext[cell(6, 10, 3)] === cell(7, 10, 3) &&
      sim.s.cellNext[cell(7, 10, 3)] === cell(8, 10, 3),
      'next ' + sim.s.cellNext[cell(7, 10, 3)]);
    add('A12 the ground line under the crossing keeps going',
      sim.s.cellNext[cell(7, 9, 2)] === cell(7, 10, 2) &&
      sim.s.cellNext[cell(7, 10, 2)] === cell(7, 11, 2),
      'next ' + sim.s.cellNext[cell(7, 10, 2)]);
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        S.pushRear(sim.s, cell(4 + i, 10, 3), 0.9 - 0.3 * j, ITEM.ORE);
        S.pushRear(sim.s, cell(7, 9 + i, 2), 0.9 - 0.3 * j, ITEM.PLATE);
      }
    }
    run_(sim, 400);
    let wrongLayer = 0, seen = 0;
    for (let c = 0; c < L.NC; c++) {
      for (let k = 0; k < lanes(sim, c); k++) {
        const kd = sim.s.itemKind[c * LANES + k];
        if (kd === 0) continue;
        seen++;
        if (kd === ITEM.ORE && zOf(c) !== 3) wrongLayer++;
        if (kd === ITEM.PLATE && zOf(c) !== 2) wrongLayer++;
      }
    }
    add('A12 no item jumps between the two layers', seen === 18 && wrongLayer === 0,
      wrongLayer + ' misplaced of ' + seen);
  }

  // ---- A13 vertical drop tube -------------------------------------------------
  {
    const sim = mk(71);
    flat(sim, 3, 14, 10, 2, 3);
    sim.s.cellKind[cell(4, 14, 3)] = K.BELT;
    sim.s.cellKind[cell(5, 14, 3)] = K.CHUTE;
    sim.s.cellKind[cell(5, 14, 2)] = K.BELT;
    sim.s.cellKind[cell(6, 14, 2)] = K.PORTAL;
    G.rebuildTopology(sim.s);
    add('A13 the chute points at the cell below it',
      sim.s.cellNext[cell(5, 14, 3)] === cell(5, 14, 2),
      'next ' + sim.s.cellNext[cell(5, 14, 3)] + ' want ' + cell(5, 14, 2));
    let inj = 0;
    for (let t = 1; t <= 700; t++) {
      if (t % 30 === 1 && S.pushRear(sim.s, cell(4, 14, 3), 0, ITEM.ORE)) inj++;
      S.step(sim);
    }
    run_(sim, 200);                                    // the last injections are still travelling
    add('A13 items fall through the chute into the lower line',
      sim.s.stats[ST.DEL_ORE] === inj, 'delivered ' + sim.s.stats[ST.DEL_ORE] + ' of ' + inj);

    // blocked below: the item has to wait inside the chute, never beyond the exit
    const sim2 = mk(72);
    flat(sim2, 3, 16, 10, 2, 3);
    sim2.s.cellKind[cell(4, 16, 3)] = K.BELT;
    sim2.s.cellKind[cell(5, 16, 3)] = K.CHUTE;      // nothing below -> dead end
    G.rebuildTopology(sim2.s);
    for (let t = 1; t <= 300; t++) {
      if (t % 30 === 1 && S.pushRear(sim2.s, cell(4, 16, 3), 0, ITEM.ORE)) break;
      S.step(sim2);
    }
    let parked = 0, over = 0, alive = 0;
    for (let t = 1; t <= 300; t++) { S.step(sim2); }
    for (let c = 0; c < L.NC; c++) {
      for (let k = 0; k < lanes(sim2, c); k++) {
        alive++;
        if (sim2.s.itemDist[c * LANES + k] > 1 + 1e-6) over++;
        if (c === cell(5, 16, 3)) parked++;
      }
    }
    add('A13 with the landing spot taken the item waits inside the chute',
      alive === 1 && over === 0 && parked === 1 && dist(sim2, cell(5, 16, 3), 0) === 1,
      'alive ' + alive + ', in chute ' + parked + ', dist ' + dist(sim2, cell(5, 16, 3), 0));
  }

  // ---- A14 the lift hoists one item every 67 ticks ---------------------------
  {
    const sim = mk(81);
    flat(sim, 3, 20, 12, 2, 2);
    tag(sim, 4, 20, TAG.VEIN);
    B(sim, 4, 20, 2, K.MINE, 0);
    sim.s.cellKind[cell(5, 20, 2)] = K.LIFT;
    sim.s.cellKind[cell(5, 20, 3)] = K.BELT;
    sim.s.cellKind[cell(6, 20, 3)] = K.BELT;
    sim.s.cellKind[cell(7, 20, 3)] = K.PORTAL;
    G.rebuildTopology(sim.s);
    const ticks = [];
    let last = -1;
    for (let t = 1; t <= 2200; t++) {
      S.step(sim);
      const d = sim.s.stats[ST.DEL_ORE];
      if (d !== last) { ticks.push(t); last = d; }
    }
    let worst = 0;
    for (let i = 6; i < ticks.length; i++) worst = Math.max(worst, Math.abs(ticks[i] - ticks[i - 1] - 67));
    add('A14 the lift releases exactly one item per 67 ticks',
      ticks.length >= 20 && worst === 0, ticks.length + ' lifts, worst drift ' + worst + ' tick(s) after start-up');
  }


  // ---- A06 the splitter alternates strictly between its two ports -------------
  {
    const sim = mk(31);
    flat(sim, 1, 12, 12, 6, 2);
    const sc = cell(3, 12, 2);
    B(sim, 3, 12, 2, K.SPLITTER, 0);                // port A = +x, port B = +y
    B(sim, 4, 12, 2, K.BELT, 0);                    // both ports dead end, so they count items
    B(sim, 3, 13, 2, K.BELT, 1);
    let injected = 0;
    for (let t = 1; t <= 900 && injected < 2 * LANES; t++) {
      if (lanes(sim, sc) === 0 && S.pushRear(sim.s, sc, 0, ITEM.ORE)) injected++;
      S.step(sim);
    }
    run_(sim, 80);                                     // let the last item reach its port
    const a = lanes(sim, cell(4, 12, 2)), b = lanes(sim, cell(3, 13, 2));
    const own = lanes(sim, sc);
    add('A06 the two ports take the same number of items',
      injected === 2 * LANES && a === LANES && b === LANES, 'A ' + a + ', B ' + b + ' of ' + injected);
    add('A06 nothing is lost at the splitter', a + b + own === injected,
      (a + b + own) + ' of ' + injected + ' injected');
  }

  // ---- A07/A08 blocked ports -------------------------------------------------
  {
    const sim = mk(37);
    flat(sim, 1, 14, 26, 12, 2);
    B(sim, 6, 14, 2, K.SPLITTER, 0);
    B(sim, 7, 14, 2, K.BELT, 0);                    // port A: one cell, dead end
    for (let y = 15; y <= 24; y++) B(sim, 6, y, 2, K.BELT, 1);   // port B: long
    beltLine(sim, 2, 14, 2, 4, 0);                  // feed heading +x into the splitter
    let injected = 0;
    for (let t = 1; t <= 600; t++) {
      if (t % 4 === 0 && S.pushRear(sim.s, cell(2, 14, 2), 0, ITEM.ORE)) injected++;
      S.step(sim);
    }
    const a = lanes(sim, cell(7, 14, 2));
    let b = 0;
    for (let y = 15; y <= 24; y++) b += lanes(sim, cell(6, y, 2));
    const stored = a + b + lanes(sim, cell(6, 14, 2)) + countIn(sim, 2, 14, 2, 4);
    add('A07 a saturated port takes no more, the other keeps flowing',
      a === LANES && b > LANES, 'A ' + a + ' (full), B ' + b + ', injected ' + injected);
    add('A07 a blocked port does not swallow items', stored === injected,
      stored + ' stored of ' + injected + ' injected');

    // both ports blocked: the input must queue at the minimum gap behind the splitter
    const sim2 = mk(38);
    flat(sim2, 1, 16, 26, 4, 2);
    B(sim2, 6, 16, 2, K.SPLITTER, 0);
    B(sim2, 7, 16, 2, K.BELT, 0);
    B(sim2, 6, 17, 2, K.BELT, 1);                   // both ports are one cell, dead ends
    beltLine(sim2, 2, 16, 2, 4, 0);
    let inj2 = 0;
    for (let t = 1; t <= 900; t++) {
      if (t % 4 === 0 && S.pushRear(sim2.s, cell(2, 16, 2), 0, ITEM.ORE)) inj2++;
      S.step(sim2);
    }
    let bad = 0;
    for (let x = 2; x <= 6; x++) {
      const c = cell(x, 16, 2), n = lanes(sim2, c);
      if (n !== LANES) bad += 100;                  // every feed cell has to be packed solid
      for (let k = 1; k < n; k++) if (!V(dist(sim2, c, k - 1) - dist(sim2, c, k), SP)) bad++;
    }
    add('A08 with both ports blocked the upstream packs tight at the gap',
      bad === 0 && lanes(sim2, cell(7, 16, 2)) === LANES && lanes(sim2, cell(6, 17, 2)) === LANES,
      bad + ' slots off the packing, port A ' + lanes(sim2, cell(7, 16, 2)) +
      ', port B ' + lanes(sim2, cell(6, 17, 2)));
    // open port A by adding a cell, everything must drain away
    B(sim2, 8, 16, 2, K.BELT, 0);
    run_(sim2, 60);
    add('A08 unblocking restarts the flow within 60 ticks',
      lanes(sim2, cell(8, 16, 2)) > 0 && lanes(sim2, cell(7, 16, 2)) === LANES,
      'drained into x=8: ' + lanes(sim2, cell(8, 16, 2)) + ' items');
  }

  // ---- A20/A21 the pressure solver and the flow it produces -------------------
  {
    // pump at x=1 standing on a source tile, n pipe cells, water consumer at x=n+2
    const chain = (seed, y, n, tagKind, sinkKind) => {
      const sim = mk(seed);
      flat(sim, 0, y, 32, 2, 2);
      tag(sim, 1, y, tagKind);
      S.build(sim, cell(1, y, 2), K.PUMP, 0);
      for (let i = 2; i <= n + 1; i++) S.build(sim, cell(i, y, 2), K.PIPE, 0);
      S.build(sim, cell(n + 2, y, 2), sinkKind, 0);
      return sim;
    };
    // each edge is one unit of flow resistance, so a series chain of n pipes carries
    // min(EDGE_CAP, P_SRC / (n + 1)) u/s once the sweep has converged
    const qAnalytic = (n) => Math.min(D.EDGE_CAP, D.PRESSURE[D.FLUID.WATER] / (n + 1));
    const c8 = chain(61, 3, 8, TAG.SPRING, K.FURNACE);
    const c20 = chain(62, 6, 20, TAG.SPRING, K.FURNACE);
    const c28 = chain(63, 9, 28, TAG.SPRING, K.FURNACE);
    run_(c8, 600); run_(c20, 600); run_(c28, 600);
    const sinkOf = (n, y) => cell(n + 2, y, 2);
    let minFlow = 1e9;
    for (let i = 2; i <= 21; i++) if (c20.s.cellFlow[cell(i, 6, 2)] < minFlow) minFlow = c20.s.cellFlow[cell(i, 6, 2)];
    const q8 = c8.s.cellFlow[sinkOf(8, 3)], q20 = c20.s.cellFlow[sinkOf(20, 6)], q28 = c28.s.cellFlow[sinkOf(28, 9)];
    add('A20 the 8-sweep Jacobi solve sits on its fixed point',
      c20.solverGapLast < 0.01 && c28.solverGapLast < 0.01,
      'largest sweep delta ' + Math.max(c20.solverGapLast, c28.solverGapLast).toExponential(2));
    add('A20 a series chain carries the same flow in every cell',
      Math.abs(minFlow - q20) <= q20 * 0.01, 'pipe minimum ' + minFlow.toFixed(4) + ', sink ' + q20.toFixed(4));
    add('A21 delivered flow matches min(cap, P/(N+1)) for 8/20/28 pipes',
      Math.abs(q8 - qAnalytic(8)) <= q8 * 0.01 && Math.abs(q20 - qAnalytic(20)) <= q20 * 0.01 &&
      Math.abs(q28 - qAnalytic(28)) <= q28 * 0.01,
      'q ' + q8.toFixed(2) + ' / ' + q20.toFixed(2) + ' / ' + q28.toFixed(2) +
      ' want ' + qAnalytic(8).toFixed(2) + ' / ' + qAnalytic(20).toFixed(2) + ' / ' + qAnalytic(28).toFixed(2));
    add('A21 a longer chain delivers less', q20 > q28 && q28 < q20 * 0.75,
      q20.toFixed(2) + ' -> ' + q28.toFixed(2) + ' u/s (' + (100 * q28 / q20).toFixed(1) + ' %)');
  }

  // ---- A22 reactor temperature depends on the cooling water -------------------
  {
    const rig = (seed, y, water) => {
      const sim = mk(seed);
      flat(sim, 0, y, 32, 6, 2);
      S.build(sim, cell(7, y, 2), K.BELT, 0);
      S.build(sim, cell(8, y, 2), K.REACTOR, 0);
      if (water) {
        tag(sim, 2, y + 2, TAG.SPRING);
        S.build(sim, cell(2, y + 2, 2), K.PUMP, 0);
        for (let x = 3; x <= 8; x++) S.build(sim, cell(x, y + 2, 2), K.PIPE, 0);
        S.build(sim, cell(8, y + 1, 2), K.PIPE, 0);    // touches the reactor column
      }
      return sim;
    };
    const dry = rig(71, 14, false), wet = rig(72, 22, true);
    let dryPeak = 0, wetPeak = 0;
    for (let t = 1; t <= 3600; t++) {
      if (t % 60 === 1) {                            // 30 core / min into each reactor
        S.pushRear(dry.s, cell(7, 14, 2), 0, ITEM.CORE);
        S.pushRear(wet.s, cell(7, 22, 2), 0, ITEM.CORE);
      }
      S.step(dry); S.step(wet);
      if (dry.s.stats[ST.PEAK_REACTOR] > dryPeak) dryPeak = dry.s.stats[ST.PEAK_REACTOR];
      if (wet.s.stats[ST.PEAK_REACTOR] > wetPeak) wetPeak = wet.s.stats[ST.PEAK_REACTOR];
    }
    add('A22 a reactor without water passes its limit at 30 core/min',
      dryPeak > D.HEAT[K.REACTOR].over && dry.s.stats[ST.OVERHEAT] > 0 &&
      dryPeak <= D.HEAT[K.REACTOR].over + D.HEAT[K.REACTOR].impulse,
      'dry peak ' + dryPeak.toFixed(1) + ' C, trips ' + dry.s.stats[ST.OVERHEAT]);
    add('A22 cooling water holds the same reactor inside its limit the whole run',
      wetPeak <= D.HEAT[K.REACTOR].over && wet.s.stats[ST.OVERHEAT] === 0,
      'wet peak ' + wetPeak.toFixed(1) + ' C, trips ' + wet.s.stats[ST.OVERHEAT]);
    add('A22 an uncooled reactor throttles its own throughput',
      wet.s.stats[ST.DEL_CORE] === 60 && dry.s.stats[ST.DEL_CORE] <= 20 &&
      wet.s.stats[ST.DEL_CORE] - dry.s.stats[ST.DEL_CORE] >= 40,
      'cores burned ' + dry.s.stats[ST.DEL_CORE] + ' (dry) vs ' + wet.s.stats[ST.DEL_CORE] + ' (wet) of 60 fed');
  }

  // ---- A23 the 30 TPS step is independent of the render cadence ---------------
  {
    const rig = (seed) => {
      const sim = mk(seed);
      flat(sim, 4, 8, 14, 2, 2);
      tag(sim, 4, 8, TAG.VEIN);
      B(sim, 4, 8, 2, K.MINE, 0);
      beltLine(sim, 5, 8, 2, 8, 0);
      B(sim, 13, 8, 2, K.PORTAL, 0);
      return sim;
    };
    const straight = rig(81), framed = rig(81);
    run_(straight, 90);
    let acc = 0, frames = 0;
    while (framed.tick < 90 && frames < 2000) {
      acc += 1 / 144; frames++;
      while (acc >= 1 / L.TPS) { S.step(framed); acc -= 1 / L.TPS; }
    }
    const alpha = acc * L.TPS;
    const hA = S.stateHash(straight), hB = S.stateHash(framed);
    add('A23 90 ticks arrive on the clock whatever the frame rate',
      framed.tick === 90 && Math.abs(frames - 90 / L.TPS * 144) <= 1,
      'tick ' + framed.tick + ' after ' + frames + ' frames at 144 fps');
    add('A23 the interpolation factor stays in [0,1) and never touches the state',
      alpha >= 0 && alpha < 1 && hA === hB,
      'alpha ' + alpha.toFixed(4) + ', hash ' + hA + ' vs ' + hB);
  }

  // ---- A24 build rules reject illegal placements without touching state -------
  {
    const sim = mk(45);
    const s = sim.s;
    let cx = -1, cy = -1;
    for (let y = 4; y < 28 && cx < 0; y++) {
      for (let x = 4; x < 28 && cx < 0; x++) {
        const col = y * 32 + x;
        if (s.terrainTag[col] === TAG.PLAIN && s.terrainH[col] <= 3) { cx = x; cy = y; }
      }
    }
    const hz = s.terrainH[cy * 32 + cx];
    const tooHigh = G.canBuild(s, cell(cx, cy, hz + 4), K.BELT, 0);
    const noSupport = G.canBuild(s, cell(cx, cy, hz + 1), K.BELT, 0);
    const needsVein = G.canBuild(s, cell(cx, cy, hz), K.MINE, 0);
    const needsSource = G.canBuild(s, cell(cx, cy, hz), K.PUMP, 0);
    const twin = mk(45);                              // same world, no attempted builds
    flat(twin, 0, 0, 32, 32, twin.s.terrainH[cy * 32 + cx]);
    const rejected = S.build(sim, cell(cx, cy, hz + 4), K.BELT, 0) +
      S.build(sim, cell(cx, cy, hz + 1), K.BELT, 0) +
      S.build(sim, cell(cx, cy, hz), K.MINE, 0) +
      S.build(sim, cell(cx, cy, hz), K.PUMP, 0);
    run_(sim, 3); run_(twin, 3);
    add('A24 too high, unsupported, mine off a vein and pump off a source are rejected',
      cx > 0 && tooHigh === G.R.TOO_HIGH && noSupport === G.R.NO_SUPPORT &&
      needsVein === G.R.NEEDS_VEIN && needsSource === G.R.NEEDS_SOURCE && rejected === 0,
      '(' + cx + ',' + cy + ') h=' + hz + ': ' + tooHigh + ' ' + noSupport + ' ' + needsVein + ' ' + needsSource);
    add('A24 a rejected build leaves the state hash untouched',
      S.stateHash(sim) === S.stateHash(twin), S.stateHash(sim) + ' vs ' + S.stateHash(twin));
  }

  // ---- A25 one fluid per network ---------------------------------------------
  {
    const sim = mk(55);
    flat(sim, 0, 20, 32, 8, 2);
    tag(sim, 2, 20, TAG.GEYSER);                     // aether and cloud water joined
    tag(sim, 2, 21, TAG.SPRING);
    S.build(sim, cell(2, 20, 2), K.PUMP, 0);
    S.build(sim, cell(2, 21, 2), K.PUMP, 0);
    for (let x = 3; x <= 8; x++) S.build(sim, cell(x, 20, 2), K.PIPE, 0);
    S.build(sim, cell(9, 20, 2), K.FURNACE, 0);
    tag(sim, 2, 25, TAG.SPRING);                     // a clean water network next to it
    S.build(sim, cell(2, 25, 2), K.PUMP, 0);
    for (let x = 3; x <= 22; x++) S.build(sim, cell(x, 25, 2), K.PIPE, 0);
    S.build(sim, cell(23, 25, 2), K.FURNACE, 0);
    run_(sim, 300);
    const qClean = Math.min(D.EDGE_CAP, D.PRESSURE[D.FLUID.WATER] / 21);
    const mixedNet = sim.s.fluidNet[cell(5, 20, 2)];
    const cleanFlow = sim.s.cellFlow[cell(23, 25, 2)];
    add('A25 two source fluids in one network stop the flow and raise the mixed flag',
      mixedNet >= 0 && (sim.s.netFlags[mixedNet] & 1) === 1 &&
      (sim.s.cellFlags[cell(5, 20, 2)] & S.FLAG.MIXED) !== 0 &&
      sim.s.cellFlow[cell(5, 20, 2)] === 0 && sim.s.cellFlow[cell(9, 20, 2)] === 0,
      'net ' + mixedNet + ' flags ' + sim.s.netFlags[mixedNet] + ', flow ' + sim.s.cellFlow[cell(5, 20, 2)]);
    add('A25 the networks beside it still flow normally',
      sim.s.netCount[0] === 2 && sim.s.fluidNet[cell(23, 25, 2)] !== mixedNet &&
      Math.abs(cleanFlow - qClean) <= cleanFlow * 0.01,
      'nets ' + sim.s.netCount[0] + ', clean sink ' + cleanFlow.toFixed(2) + ' want ' + qClean.toFixed(2));
  }

  // ---- A26 remove / rebuild leaves nothing behind ----------------------------
  {
    const world = (sim) => {                            // every state array but the counters
      const s = sim.s;
      let h = 2166136261 >>> 0;
      const mix = (v) => { h = (h ^ (v & 255)) >>> 0; h = Math.imul(h, 16777619) >>> 0; };
      const part = (arr) => {
        const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
        for (let i = 0; i < bytes.length; i++) mix(bytes[i]);
      };
      part(s.cellKind); part(s.cellFlags); part(s.cellProg); part(s.cellTemp);
      part(s.cellFluid); part(s.cellPress); part(s.cellFlow); part(s.cellSlotKind);
      part(s.cellSlotCount); part(s.cellLaneCount); part(s.itemDist); part(s.itemKind);
      for (let c = 0; c < L.NC; c++) { mix(s.cellNext[c] & 255); mix((s.cellNext[c] >> 8) & 255); }
      return h >>> 0;
    };
    const sim = mk(57);
    const c0 = cell(9, 9, 2);
    flat(sim, 6, 6, 8, 8, 2);
    const empty0 = world(sim);
    B(sim, 9, 9, 2, K.BELT, 0);
    run_(sim, 1);
    const built = world(sim);
    add('A26 a belt really changes the world', built !== empty0, empty0 + ' vs ' + built);
    S.remove(sim, c0);
    run_(sim, 1);
    add('A26 removing it restores the world exactly (counters aside)',
      world(sim) === empty0, empty0 + ' vs ' + world(sim));
    B(sim, 9, 9, 2, K.BELT, 0);
    run_(sim, 1);
    add('A26 rebuilding the same cell reaches the same world again',
      world(sim) === built, built + ' vs ' + world(sim));
  }

  // ==========================================================================
  // W group: the command journal, the rewind and the blueprint (plan 9.1).
  //
  // Everything here is issued through the journal, the only path the browser uses as well: a
  // click records a command that is applied at the next tick. That is what makes a rewind able
  // to walk forward again and meet the same commands at the same ticks.
  // ==========================================================================
  const cB = (sim, x, y, z, kind, rot) =>
    S.pushCommand(sim, S.CMD.BUILD, cell(x, y, z), (((rot | 0) << 4) | (kind & 15)));
  const cR = (sim, x, y, z) => S.pushCommand(sim, S.CMD.REMOVE, cell(x, y, z), 0);
  const runTo = (sim, t) => { while (sim.tick < t) S.step(sim); };
  // A flat 24 x 12 bench at z = 2, far from the generated terrain so nothing else can interfere.
  const bench = (seed) => { const sim = mk(seed); flat(sim, 2, 8, 24, 12, 2); return sim; };
  // mine -> belt -> furnace -> belt -> forge, cooled by a water pump under the furnace and an
  // aether geyser pump under the forge: items, fluid and heat all move, which is what W08 needs.
  function factory(sim) {
    tag(sim, 4, 10, TAG.VEIN); tag(sim, 7, 11, TAG.SPRING); tag(sim, 10, 11, TAG.GEYSER);
    cB(sim, 4, 10, 2, K.MINE, 0);
    cB(sim, 5, 10, 2, K.BELT, 0); cB(sim, 6, 10, 2, K.BELT, 0);
    cB(sim, 7, 10, 2, K.FURNACE, 0);
    cB(sim, 8, 10, 2, K.BELT, 0); cB(sim, 9, 10, 2, K.BELT, 0);
    cB(sim, 10, 10, 2, K.FORGE, 0);
    cB(sim, 7, 11, 2, K.PUMP, 0); cB(sim, 10, 11, 2, K.PUMP, 0);
  }
  // FNV-1a over one array's bytes: the sub-hash W08 compares.
  function partHash(arr) {
    const b = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    let h = 2166136261 >>> 0;
    for (let i = 0; i < b.length; i++) { h = (h ^ b[i]) >>> 0; h = Math.imul(h, 16777619) >>> 0; }
    return h >>> 0;
  }

  // ---- W01 the journal holds what was issued, and undo empties it --------------
  {
    const sim = bench(71);
    const h0 = S.stateHash(sim);
    runTo(sim, 60);
    cB(sim, 4, 10, 2, K.BELT, 0); cB(sim, 5, 10, 2, K.BELT, 0);
    runTo(sim, 90);
    cB(sim, 6, 10, 2, K.FURNACE, 0);
    runTo(sim, 120);
    cR(sim, 5, 10, 2);
    runTo(sim, 150);
    add('W01 the journal records build and remove with their ticks',
      S.journalLength(sim) === 4 && sim.s.cmdType[0] === S.CMD.BUILD &&
      sim.s.cmdType[3] === S.CMD.REMOVE && sim.s.cmdTick[0] === 61 && sim.s.cmdTick[3] === 121,
      'journal ' + S.journalLength(sim) + ' entries, ticks ' + sim.s.cmdTick[0] + '/' +
      sim.s.cmdTick[3] + ' at tick ' + sim.tick);
    let undone = 0;
    while (S.undoLast(sim) && undone < 8) undone++;
    add('W01 undoing every command in reverse order returns the initial hash',
      undone === 4 && S.journalLength(sim) === 0 && sim.tick === 0 && S.stateHash(sim) === h0,
      undone + ' undos, tick ' + sim.tick + ', hash ' + S.stateHash(sim) + ' want ' + h0);
  }

  // ---- W04 rewind and replay without new input --------------------------------
  {
    const base = bench(83); factory(base); runTo(base, 600);
    const h600 = S.stateHash(base);
    const sim = bench(83); factory(sim); runTo(sim, 600);
    const replayed = S.rewindTo(sim, 300);
    const at300 = sim.tick;
    runTo(sim, 600);
    add('W04 rewinding to 300 and replaying with no input reaches the 600 tick baseline',
      replayed >= 0 && at300 === 300 && S.stateHash(sim) === h600,
      'replayed ' + replayed + ' ticks from the keyframe, hash ' + S.stateHash(sim) +
      ' want ' + h600);
  }

  // ---- W05 a rewind covers builds and removals --------------------------------
  {
    // Built at 200, three of them removed at 400, so a rewind to 300 has to show all eight.
    const rig = (sim) => {
      runTo(sim, 199);
      for (let x = 12; x <= 19; x++) cB(sim, x, 16, 2, K.BELT, 0);
      runTo(sim, 399);
      for (let x = 14; x <= 16; x++) cR(sim, x, 16, 2);
    };
    const stripAt = (sim) => {
      let n = 0;
      for (let x = 12; x <= 19; x++) if ((sim.s.cellKind[cell(x, 16, 2)] & 15) !== 0) n++;
      return n;
    };
    const base = bench(89); rig(base); runTo(base, 700);
    const h700base = S.stateHash(base);
    const sim = bench(89); rig(sim);
    runTo(sim, 420);
    const at420 = stripAt(sim);                       // the three removals have happened
    const replayed = S.rewindTo(sim, 300);
    const at300 = stripAt(sim);
    runTo(sim, 700);
    add('W05 rewinding to 300 brings the three removed belts back',
      replayed >= 0 && at420 === 5 && at300 === 8,
      '8 built at 200, ' + at420 + ' standing at 420 (removes came at 400), ' +
      at300 + ' after the rewind');
    add('W05 walking on from 300 reaches the 700 tick baseline',
      S.stateHash(sim) === h700base, S.stateHash(sim) + ' want ' + h700base);
  }

  // ---- W06 the rewind window is 30 s deep -------------------------------------
  {
    const sim = bench(97); factory(sim); runTo(sim, 1500);
    const floor = S.rewindFloor(sim);
    // the hold-Z driver of the browser: a few ticks back per frame until the window runs out
    let frames = 0;
    while (sim.tick > floor && frames < 600) {
      const target = sim.tick - 4 > floor ? sim.tick - 4 : floor;
      if (S.rewindTo(sim, target) < 0) break;
      frames++;
    }
    add('W06 holding Z from t=1500 stops at the far end of the 900 tick window',
      sim.tick - floor === 0 && 1500 - sim.tick >= 899 && 1500 - sim.tick <= 901,
      'floor ' + floor + ', stopped at ' + sim.tick + ' after ' + frames +
      ' frames (back ' + (1500 - sim.tick) + ' ticks)');
  }

  // ---- W08 fluid and heat are rewound too -------------------------------------
  {
    const base = bench(103); factory(base); runTo(base, 600);
    const flow0 = partHash(base.s.cellFlow), temp0 = partHash(base.s.cellTemp);
    let flowSum = 0, tempMax = 0;
    for (let y = 8; y < 20; y++) {
      for (let x = 2; x < 26; x++) {
        const c = cell(x, y, 2);
        flowSum += base.s.cellFlow[c];
        if (base.s.cellTemp[c] > tempMax) tempMax = base.s.cellTemp[c];
      }
    }
    const forgeT = base.s.cellTemp[cell(10, 10, 2)], furnT = base.s.cellTemp[cell(7, 10, 2)];
    const sim = bench(103); factory(sim); runTo(sim, 600);
    S.rewindTo(sim, 300);
    runTo(sim, 600);
    add('W08 cellFlow is bit identical after a rewind to 300 and a replay to 600',
      partHash(sim.s.cellFlow) === flow0 && flowSum > 0,
      partHash(sim.s.cellFlow) + ' want ' + flow0 + ', ' + flowSum.toFixed(1) + ' u/s on the bench');
    add('W08 cellTemp is bit identical, over a bench with a real forge and furnace gradient',
      partHash(sim.s.cellTemp) === temp0 && forgeT > D.AMB + 2 && furnT > D.AMB + 2 &&
      tempMax > D.AMB + 4,
      partHash(sim.s.cellTemp) + ' want ' + temp0 + ', forge ' + forgeT.toFixed(1) +
      ' C, furnace ' + furnT.toFixed(1) + ' C, hottest ' + tempMax.toFixed(1) +
      ' C, ambient ' + D.AMB);
  }

  // ---- W13 forking after a rewind stays deterministic -------------------------
  {
    // The same world twice: one runs the original sequence, the other rewinds to 300 and issues
    // three different builds, which throw everything recorded after 300 away.
    const ops = [];
    for (let x = 12; x <= 16; x++) ops.push([1, S.OP.BUILD, x, 12, 2, K.BELT, 0]);
    ops.push([120, S.OP.BUILD, 17, 12, 2, K.FURNACE, 0]);
    ops.push([210, S.OP.BUILD, 18, 12, 2, K.BELT, 0]);
    ops.push([330, S.OP.REMOVE, 13, 12, 2, 0, 0]);
    ops.push([420, S.OP.BUILD, 19, 12, 2, K.BELT, 0]);
    const fork = ops.slice(0, 8);                     // everything up to and including tick 210
    fork.push([301, S.OP.BUILD, 20, 12, 2, K.PIPE, 0]);
    fork.push([301, S.OP.BUILD, 21, 12, 2, K.PIPE, 0]);
    fork.push([302, S.OP.BUILD, 22, 12, 2, K.PIPE, 0]);
    const straight = S.runOps(113, fork, 600);
    const sim = S.runOps(113, ops, 400);
    S.rewindTo(sim, 300);
    cB(sim, 20, 12, 2, K.PIPE, 0); cB(sim, 21, 12, 2, K.PIPE, 0); cB(sim, 22, 12, 2, K.PIPE, 0);
    runTo(sim, 600);
    add('W13 three builds issued after a rewind match a fresh run of the new sequence',
      sim.s.cmdWrite === straight.s.cmdWrite && S.stateHash(sim) === S.stateHash(straight),
      'journal ' + sim.cmdWrite + ' vs ' + straight.cmdWrite + ', hash ' +
      S.stateHash(sim) + ' want ' + S.stateHash(straight));
  }

  // ==========================================================================
  // W10-W12: the blueprint (plan 9.1). A 5 x 4 box holding 18 buildings is copied, rotated and
  // pasted. Every check compares against offsets and orientations worked out here by hand, so a
  // rotation that merely looks self-consistent inside src/blueprint.js still fails.
  // ==========================================================================
  const BOX = [
    [0, 0, K.BELT, 1], [1, 0, K.BELT, 1], [2, 0, K.BELT, 1], [3, 0, K.SPLITTER, 2], [4, 0, K.PIPE, 0],
    [0, 1, K.BELT, 2], [1, 1, K.PIPE, 1], [2, 1, K.MERGER, 3], [3, 1, K.BELT, 0], [4, 1, K.PIPE, 2],
    [0, 2, K.FURNACE, 1], [1, 2, K.FORGE, 2], [2, 2, K.BELT, 3], [3, 2, K.PIPE, 3], [4, 2, K.CHUTE, 0],
    [0, 3, K.BELT, 0], [1, 3, K.LIFT, 1], [2, 3, K.PIPE, 1]
  ];
  const BOX_W = 5, BOX_H = 4;
  function buildBox(sim, x0, y0, z) {
    let n = 0;
    for (const e of BOX) if (B(sim, x0 + e[0], y0 + e[1], z, e[2], e[3])) n++;
    return n;
  }
  // Where an offset of a w x h box goes after t quarter turns, worked out by hand: 90 degrees
  // takes (dx, dy) to (h-1-dy, dx), which swaps the sides of a box that is not square.
  function turnMap(dx, dy, w, h, t) {
    if (t === 1) return [h - 1 - dy, dx];
    if (t === 2) return [w - 1 - dx, h - 1 - dy];
    if (t === 3) return [dy, w - 1 - dx];
    return [dx, dy];
  }
  const kindAt = (sim, x, y, z) => sim.s.cellKind[cell(x, y, z)] & 15;
  const rotAt = (sim, x, y, z) => (sim.s.cellKind[cell(x, y, z)] >> 4) & 3;
  function itemsIn(sim, x0, y0, z, w, h) {
    let n = 0;
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) n += sim.s.cellLaneCount[cell(x, y, z)];
    }
    return n;
  }

  // ---- W10 copy a running block onto empty ground ----------------------------
  {
    const sim = bench(127);
    tag(sim, 5, 10, TAG.VEIN);
    B(sim, 5, 10, 2, K.MINE, 0);                    // feeds the box from the west
    const built = buildBox(sim, 6, 10, 2);
    run_(sim, 300);
    const srcItems = itemsIn(sim, 6, 10, 2, BOX_W, BOX_H);
    const totalBefore = S.countItems(sim);
    const picked = BP.select(sim, 6, 10, 2, 10, 13);
    const j0 = S.journalLength(sim);
    const n = BP.paste(sim, 16, 10, 2, 0, 1);
    run_(sim, 3);
    let ok = 0;
    for (const e of BOX) {
      if (kindAt(sim, 16 + e[0], 10 + e[1], 2) === e[2] && rotAt(sim, 16 + e[0], 10 + e[1], 2) === e[3]) ok++;
    }
    add('W10 a 5x4 box of 18 buildings copies onto empty ground cell for cell',
      built === 18 && picked === 18 && BP.info().w === BOX_W && BP.info().h === BOX_H &&
      n === 18 && ok === 18 && S.journalLength(sim) === j0 + 18,
      built + ' built, selected ' + picked + ' (' + BP.info().w + 'x' + BP.info().h + '), pasted ' +
      n + ', ' + ok + '/18 kinds and orientations match, journal ' + (S.journalLength(sim) - j0));
    add('W10 the copy carries no items while the source still runs',
      srcItems > 0 && itemsIn(sim, 16, 10, 2, BOX_W, BOX_H) === 0 &&
      S.countItems(sim) === totalBefore,
      'source ' + srcItems + ' items on its lines, copy ' +
      itemsIn(sim, 16, 10, 2, BOX_W, BOX_H) + ', world total ' + totalBefore + ' before and ' +
      S.countItems(sim) + ' after');
  }

  // ---- W11 a turn moves every piece and turns its ports ----------------------
  {
    const sim = mk(131);
    flat(sim, 2, 6, 24, 24, 2);        // one big pad: the source plus a strip per turn
    buildBox(sim, 6, 10, 2);
    run_(sim, 2);
    BP.select(sim, 6, 10, 2, 10, 13);
    let allOk = 0, detail = [];
    for (let t = 1; t <= 3; t++) {
      const ox = 12, oy = 8 + 5 * t;                // one empty strip per turn
      const n = BP.paste(sim, ox, oy, 2, t, 1);
      run_(sim, 1);
      let ok = 0;
      for (const e of BOX) {
        const p = turnMap(e[0], e[1], BOX_W, BOX_H, t);
        if (kindAt(sim, ox + p[0], oy + p[1], 2) !== e[2] ||
            rotAt(sim, ox + p[0], oy + p[1], 2) !== ((e[3] + t) & 3)) {
          detail.push('t' + t + ' ' + e[0] + ',' + e[1] + '->' + p[0] + ',' + p[1]);
        } else ok++;
      }
      if (n === 18 && ok === 18) allOk++;
    }
    add('W11 pasting at 90/180/270 puts every piece at the hand computed cell and orientation',
      allOk === 3, allOk + '/3 turns complete, ' + detail.slice(0, 3).join(' ') +
      ' (5x4 box, 18 pieces, rot advanced by the turn)');

    // The splitter is the piece that proves a rotation is not just a shuffle: its two output
    // ports have to follow the turn, so a copied run routes items where the original did.
    const s2 = bench(137);
    B(s2, 6, 10, 2, K.SPLITTER, 0);                 // port A = +x, port B = +y
    B(s2, 7, 10, 2, K.BELT, 0); B(s2, 6, 11, 2, K.BELT, 0);
    run_(s2, 1);
    const ports0 = [s2.s.cellNext[cell(6, 10, 2)], s2.s.cellNext2[cell(6, 10, 2)]];
    BP.select(s2, 6, 10, 2, 7, 11);                 // 2x2 box: the splitter and both belts
    let portOk = 0, pDetail = [];
    for (let t = 0; t <= 3; t++) {
      const ox = 12 + 3 * t, oy = 10;
      BP.paste(s2, ox, oy, 2, t, 1);
      run_(s2, 1);
      const sp = turnMap(0, 0, 2, 2, t);
      const c = cell(ox + sp[0], oy + sp[1], 2);
      const wantA = cell(ox + sp[0] + D.DX[t], oy + sp[1] + D.DY[t], 2);
      const wantB = cell(ox + sp[0] + D.DX[(t + 1) & 3], oy + sp[1] + D.DY[(t + 1) & 3], 2);
      if (kindAt(s2, ox + sp[0], oy + sp[1], 2) === K.SPLITTER &&
          rotAt(s2, ox + sp[0], oy + sp[1], 2) === t &&
          s2.s.cellNext[c] === wantA && s2.s.cellNext2[c] === wantB) portOk++;
      else pDetail.push('t' + t + ' next ' + s2.s.cellNext[c] + '/' + s2.s.cellNext2[c] +
        ' want ' + wantA + '/' + wantB);
    }
    add('W11 a copied splitter keeps both output ports pointing at the copied belts',
      portOk === 4 && ports0[0] === cell(7, 10, 2) && ports0[1] === cell(6, 11, 2),
      portOk + '/4 turns, original ports ' + ports0[0] + '/' + ports0[1] +
      (pDetail.length ? ', ' + pDetail.slice(0, 2).join(' ') : ''));

    // What the acceptance row actually asks for: a hash of the topology arrays, of a world holding
    // the pasted block against a world where the rotated layout was placed by hand.
    let hashOk = 0, hDetail = [];
    for (let t = 1; t <= 3; t++) {
      const a = mk(149); flat(a, 2, 6, 24, 24, 2); buildBox(a, 6, 10, 2); run_(a, 1);
      BP.select(a, 6, 10, 2, 10, 13); BP.paste(a, 16, 18, 2, t, 1); run_(a, 2);
      const b = mk(149); flat(b, 2, 6, 24, 24, 2); buildBox(b, 6, 10, 2);
      for (const e of BOX) {
        const p = turnMap(e[0], e[1], BOX_W, BOX_H, t);
        B(b, 16 + p[0], 18 + p[1], 2, e[2], (e[3] + t) & 3);
      }
      run_(b, 2);
      const same = partHash(a.s.cellNext) === partHash(b.s.cellNext) &&
        partHash(a.s.cellNext2) === partHash(b.s.cellNext2) &&
        partHash(a.s.cellInMask) === partHash(b.s.cellInMask);
      if (same) hashOk++;
      else hDetail.push('t' + t + ' ' + partHash(a.s.cellNext) + ' vs ' + partHash(b.s.cellNext));
    }
    add('W11 the pasted block carries the same topology hash as the same layout placed by hand',
      hashOk === 3, hashOk + '/3 turns have identical cellNext, cellNext2 and cellInMask hashes' +
      (hDetail.length ? ', ' + hDetail.join(' ') : '') + ' (18 pieces, 5x4 box rotated)');
  }

  // ---- W12 a rejected block leaves the world alone ---------------------------
  {
    const sim = bench(139);
    buildBox(sim, 6, 10, 2);
    run_(sim, 30);
    BP.select(sim, 6, 10, 2, 10, 13);
    const h0 = S.stateHash(sim), j0 = S.journalLength(sim);
    const stillClean = (tag_, why, cell0) => {
      const same = S.stateHash(sim) === h0 && S.journalLength(sim) === j0 &&
        BP.info().count === 18;
      return same;
    };
    // 1 overlap: the destination already holds the middle of the block
    const o1 = BP.paste(sim, 8, 11, 2, 0, 1);
    const f1 = BP.info().fail;
    const c1 = stillClean('overlap');
    // 2 out of bounds: a 5 wide box hung off x = 30 leaves the island
    const o2 = BP.paste(sim, 30, 10, 2, 0, 1);
    const f2 = BP.info().fail;
    const c2 = stillClean('out');
    // 3 support: a hole two levels below the paste gives the block nothing to stand on
    flat(sim, 2, 4, 9, 4, 0);
    const o3 = BP.paste(sim, 3, 4, 2, 0, 1);
    const f3 = BP.info().fail;
    const c3 = stillClean('support');
    // The acceptance row names all three reject codes, so each one is read straight after the
    // paste that produced it rather than only at the end of the run.
    add('W12 overlap, out of bounds and missing support each reject the whole block',
      o1 === 0 && o2 === 0 && o3 === 0 && c1 && c2 && c3 &&
      f1 === G.R.OCCUPIED && f2 === G.R.OUT && f3 === G.R.NO_SUPPORT,
      'overlap ' + o1 + ' (reason ' + f1 + '), out of bounds ' + o2 + ' (reason ' + f2 +
      '), support ' + o3 + ' (reason ' + f3 + '); wanted ' + G.R.OCCUPIED + '/' + G.R.OUT + '/' +
      G.R.NO_SUPPORT + '; hash and journal unchanged after all three: ' + (c1 && c2 && c3));
    // and the block is still in hand afterwards, so the next attempt can succeed
    const n = BP.paste(sim, 16, 14, 2, 2, 1);
    run_(sim, 2);
    let ok = 0;
    for (const e of BOX) {
      const p = turnMap(e[0], e[1], BOX_W, BOX_H, 2);
      if (kindAt(sim, 16 + p[0], 14 + p[1], 2) === e[2]) ok++;
    }
    add('W12 after three rejections the held block still pastes normally',
      n === 18 && ok === 18 && S.journalLength(sim) === j0 + 18 && S.stateHash(sim) !== h0,
      'pasted ' + n + ' with turn 2, ' + ok + '/18 cells filled, journal ' +
      (S.journalLength(sim) - j0));
  }
}

if (require.main === module) {
  const tests = [];
  const add = (name, ok, diag) => { tests.push({ name: name, ok: !!ok, diag: diag || '' }); };
  run(add);
  console.log('TAP version 13');
  console.log('1..' + tests.length);
  tests.forEach((t, i) => {
    console.log((t.ok ? 'ok ' : 'not ok ') + (i + 1) + ' - ' + t.name);
    if (t.diag) console.log('  # ' + t.diag);
  });
  const failed = tests.filter(t => !t.ok).length;
  console.log('# ' + (tests.length - failed) + '/' + tests.length + ' passed' +
    (failed ? '  ' + failed + ' FAILED' : ''));
  process.exitCode = failed ? 1 : 0;
}

module.exports = { run: run };

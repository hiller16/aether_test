'use strict';
// M5 level module: the benches of the three levels, the goal bookkeeping and the settlement
// numbers that the HUD and the settlement panel read (docs/plans/04-m5-levels-hud.md WP1).
//
//   node tests/levels.js                 standalone, TAP on stdout
//   require('./levels.js').run(add)      from tests/verify.js
//
// K01..K04 run the real scripts and live in tests/script.js; this file only checks the machinery
// those scripts rely on, so it stays fast.
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

function load() {
  globalThis.AF = globalThis.AF || {};
  for (const f of ['ns.js', 'layout.js', 'defs.js', 'prng.js', 'grid.js', 'sim.js', 'level.js']) {
    require(path.join(ROOT, 'src', f));
  }
  return globalThis.AF;
}

function run(add, AF) {
  AF = AF || load();
  const L = AF.LAYOUT, D = AF.DEFS, S = AF.SIM, LV = AF.LEVEL;
  const K = D.K, ST = D.ST, OP = S.OP, TPS = L.TPS;
  const cell = (x, y, z) => x + 32 * (y + 32 * z);
  const tagCount = (s, t) => { let n = 0; for (let i = 0; i < 1024; i++) if (s.terrainTag[i] === t) n++; return n; };

  // A miner feeding a furnace feeding the portal: the shape every level script starts from.
  function line(t0, x0, y, z, n, kind, rot) {
    const out = [];
    for (let i = 0; i < n; i++) out.push([t0 + i, OP.BUILD, x0 + i, y, z, kind, rot]);
    return out;
  }
  function l1ops() {
    return [[1, OP.BUILD, 7, 10, 3, K.MINE, 0]]
      .concat(line(2, 8, 10, 3, 4, K.BELT, 0))
      .concat([[6, OP.BUILD, 12, 10, 3, K.FURNACE, 0]])
      .concat(line(7, 13, 10, 3, 10, K.BELT, 0));
  }

  // ---- the three benches -------------------------------------------------------
  for (const n of [1, 2, 3]) {
    const lv = LV.LEVELS[n], sim = S.create(lv.seed);
    LV.loadLevel(sim, n);
    const s = sim.s;
    // A later shape may cover an earlier one (that is the point of the ridge and the terraces),
    // so the bench is checked the way flatten writes it: replay the rects and demand that every
    // covered cell ended at the height of the last rect that touched it, and that every rect kept
    // at least one cell of its own (a fully covered entry would be a data mistake, not a design).
    const wantH = new Int16Array(1024).fill(-1);
    for (const q of lv.shape) {
      for (let y = q[1]; y < q[1] + q[3]; y++) {
        for (let x = q[0]; x < q[0] + q[2]; x++) wantH[y * 32 + x] = q[4];
      }
    }
    let bench = 0, wrong = 0, lost = 0;
    const heights = {};
    for (let i = 0; i < 1024; i++) {
      if (wantH[i] < 0) continue;
      bench++;
      heights[wantH[i]] = 1;
      if (s.terrainH[i] !== wantH[i]) wrong++;
    }
    for (const q of lv.shape) {
      let own = 0;
      for (let y = q[1]; y < q[1] + q[3]; y++) {
        for (let x = q[0]; x < q[0] + q[2]; x++) if (wantH[y * 32 + x] === q[4]) own++;
      }
      if (own === 0) lost++;
    }
    const layers = Object.keys(heights).length;
    const benchWant = lv.shape.length;
    const pc = cell(lv.portal[0], lv.portal[1], lv.portal[2]);
    const bad = [];
    if ((s.cellKind[pc] & 15) !== K.PORTAL) bad.push('portal at ' + lv.portal + ' is ' + (s.cellKind[pc] & 15));
    if (tagCount(s, D.TAG.VEIN) !== lv.veins.length * 9) bad.push('vein cells ' + tagCount(s, D.TAG.VEIN));
    if (tagCount(s, D.TAG.GEYSER) !== lv.geysers.length) bad.push('geysers ' + tagCount(s, D.TAG.GEYSER));
    if (tagCount(s, D.TAG.SPRING) !== lv.springs.length) bad.push('springs ' + tagCount(s, D.TAG.SPRING));
    if (wrong) bad.push('bench height wrong at ' + wrong + '/' + bench + ' cells');
    if (lost) bad.push(lost + ' shape(s) fully covered by a later one');
    if (benchWant === 1 && layers !== 1) bad.push('level 1 needs one layer, has ' + layers);
    if (n === 2 && layers < 2) bad.push('level 2 needs a ridge (2 layers), has ' + layers);
    if (sim.tick !== 0 || sim.kfCount !== 1) bad.push('tick ' + sim.tick + ' keyframes ' + sim.kfCount);
    if (LV.progress(sim) !== 0 || LV.won(sim)) bad.push('progress starts at 0');
    add('L' + n + ' loads its bench, resources and portal (' + lv.name + ')',
      bad.length === 0, bad.length ? bad.join(', ')
        : 'veins ' + lv.veins.length + ', geysers ' + lv.geysers.length + ', springs ' +
          lv.springs.length + ', bench ' + bench + ' cells at ' + layers + ' layer(s), target ' +
          lv.target.count + ' over ' + lv.limit + ' s');
  }

  // ---- the goal bookkeeping ----------------------------------------------------
  const sim = LV.runLevel(1, l1ops(), 300 * TPS, true);
  const v = LV.state(sim);
  add('L1 delivers 20 plates and stops at the goal well inside its 300 s limit',
    LV.won(sim) && v.goalTick > 0 && v.goalTick <= 300 * TPS && LV.progress(sim) === 1,
    'won at tick ' + v.goalTick + ' (' + (v.goalTick / TPS).toFixed(1) + ' s of ' +
      LV.LEVELS[1].limit + ' s), ' +
      sim.s.stats[ST.DEL_PLATE] + ' plates delivered, ' + sim.s.stats[ST.MADE_PLATE] + ' made');

  // A rewind lowers the delivered counters (they are state) but must not lower the progress bar.
  const seq = [];
  const sim2 = LV.runLevel(1, l1ops(), 1200, false);
  seq.push(LV.progress(sim2));
  S.rewindTo(sim2, 300);
  seq.push(LV.progress(sim2));
  for (let t = 301; t <= 900; t++) { S.step(sim2); LV.sample(sim2); seq.push(LV.progress(sim2)); }
  let mono = true, dip = -1;
  for (let i = 1; i < seq.length; i++) if (seq[i] < seq[i - 1] - 1e-9) { mono = false; dip = i; break; }
  add('goal progress never goes down, not even across a rewind (K06)', mono,
    mono ? seq.length + ' samples, max ' + Math.max.apply(null, seq).toFixed(3) + ', rewound at 1200 -> 300'
      : 'dropped at sample ' + dip + ': ' + seq[dip - 1].toFixed(4) + ' -> ' + seq[dip].toFixed(4));

  // Level 3 carries two extra conditions; the temperature one is armed by the reactor peak.
  const s3 = LV.runLevel(3, [], 600, false);
  const c0 = LV.conditions(s3);
  s3.s.stats[ST.PEAK_REACTOR] = 86;
  LV.sample(s3);
  const c1 = LV.conditions(s3);
  add('L1/L2 have one goal, L3 has the temperature and throughput sub goals',
    LV.conditions(LV.runLevel(2, [], 60, false)).length === 1 &&
      c0.length === 3 && c1[1] === false && LV.state(s3).hot === 1,
    'L3 conditions ' + JSON.stringify(c0) + ' then ' + JSON.stringify(c1) +
      ' after a reactor peak of 86 C');

  // ---- settlement statistics ---------------------------------------------------
  // The panel is built from LV.PANEL, so the acceptance check (K08) is exactly: every field of
  // that list exists in statsOf and holds a number a cleared level can show.
  const st = LV.statsOf(sim, { rewinds: 3, draws: 18 });
  const missing = [], zero = [];
  for (const k of LV.PANEL) {
    if (!(k in st)) { missing.push(k); continue; }
    if (!(typeof st[k] === 'number' ? st[k] !== 0 : !!st[k])) zero.push(k);
  }
  let anyKind = 0;
  for (let i = 0; i < st.byKind.length; i++) anyKind += st.byKind[i];
  add('settlement panel fields all exist in statsOf and are all filled (K08)',
    missing.length === 0 && zero.length === 0 && anyKind === st.buildings && st.won === 1,
    (missing.length ? 'missing ' + missing.join(',') + '; ' : '') +
      (zero.length ? 'zero ' + zero.join(',') + '; ' : '') +
      st.delivered + ' delivered in ' + st.seconds + ' s, ' + st.perMin + '/min, ' +
      st.buildings + ' buildings of ' + st.kinds + ' kinds, peak ' + st.peakTemp +
      ' C, rewinds ' + st.rewinds + ', draws ' + st.draws + '/' + st.maxDraws);
}

if (require.main === module) {
  const AFx = load();
  const tests = [];
  const add = (name, ok, diag) => { tests.push({ name: name, ok: !!ok, diag: diag || '' }); };
  run(add, AFx);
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

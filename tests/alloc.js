'use strict';
// Z02 (docs/acceptance.md): the 30 TPS tick path must not allocate.
//
//   node tests/alloc.js          re-executes itself with --expose-gc and measures
//
// A busy island (mines, belts, splitter, merger, furnace, pump, portal) is stepped for two
// 10,000 tick windows; the heapUsed growth of the second, fully warmed window is the result.
const path = require('path'), cp = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const WINDOW = 10000, LIMIT = 256 * 1024;

if (process.execArgv.indexOf('--expose-gc') < 0) {
  const r = cp.spawnSync(process.execPath, ['--expose-gc', __filename], { stdio: 'inherit' });
  process.exit(r.status === null || r.status === undefined ? 1 : r.status);
}

globalThis.AF = {};
for (const f of ['ns.js', 'layout.js', 'defs.js', 'prng.js', 'grid.js', 'sim.js']) require(path.join(ROOT, 'src', f));
const AF = globalThis.AF, D = AF.DEFS, G = AF.GRID, S = AF.SIM;
const K = D.K, ITEM = D.ITEM, TAG = D.TAG, ST = D.ST;
const cell = (x, y, z) => x + 32 * (y + 32 * z);

// Five identical lines y = 3, 9, 15, 21, 27:
//   mine -> 19 belts -> splitter -> (A) belt -> portal  /  (B) 2 belts -> portal
// every other line has a furnace in the middle fed by a spring pump through 8 pipes.
function busyWorld() {
  const sim = S.create(90210);
  G.flatten(sim.s, 0, 0, 32, 32, 2);
  let rejects = 0;
  const put = (x, y, kind, rot) => {
    const r = S.build(sim, cell(x, y, 2), kind, rot);
    if (!r) { rejects++; console.log('  rejected (' + x + ',' + y + ',2) kind ' + kind + ' reason ' + G.canBuild(sim.s, cell(x, y, 2), kind, rot)); }
  };
  for (let y = 3; y <= 27; y += 6) {
    sim.s.terrainTag[1 + 32 * y] = TAG.VEIN;
    const furnace = y % 12 === 3;
    if (furnace) put(8, y, K.FURNACE, 0);
    put(1, y, K.MINE, 0);
    for (let x = 2; x <= 20; x++) if (x !== 8) put(x, y, K.BELT, 0);
    put(21, y, K.SPLITTER, 0);
    put(22, y, K.BELT, 0);                    // port A
    put(23, y, K.PORTAL, 0);
    put(21, y + 1, K.BELT, 1);                // port B
    put(21, y + 2, K.BELT, 1);
    put(21, y + 3, K.PORTAL, 0);
    if (furnace) {
      sim.s.terrainTag[1 + 32 * (y + 4)] = TAG.SPRING;
      put(1, y + 4, K.PUMP, 0);
      for (let x = 2; x <= 8; x++) put(x, y + 4, K.PIPE, 0);
      for (let d = 1; d <= 3; d++) put(8, y + d, K.PIPE, 0);   // riser down onto the furnace
    }
  }
  sim.rejects = rejects;
  return sim;
}

function step(sim, n) {
  for (let i = 0; i < n; i++) S.step(sim);
}
function sample() {
  global.gc(); global.gc(); global.gc();
  return process.memoryUsage().heapUsed;
}

function countItems(sim) {
  let n = 0;
  for (let c = 0; c < 8192; c++) n += sim.s.cellLaneCount[c];
  return n;
}
function pathSum(sim) {
  let sum = 0;
  for (let c = 0; c < 8192; c++) {
    const n = sim.s.cellLaneCount[c];
    for (let k = 0; k < n; k++) sum += sim.s.itemDist[c * 4 + k];
  }
  return sum;
}

const sim = busyWorld();
if (sim.rejects !== 0) { console.log('alloc: ' + sim.rejects + ' build(s) rejected, world is not the busy one'); process.exit(1); }
// seed every line solid so the measured windows start with packed queues, then let it flow
for (let y = 3; y <= 27; y += 6) {
  for (let x = 2; x <= 20; x++) {
    const c = cell(x, y, 2);
    if ((sim.s.cellKind[c] & 15) !== D.K.BELT) continue;
    for (let k = 0; k < 4; k++) S.pushRear(sim.s, c, 1 - k * 0.25, ITEM.ORE);
  }
}
step(sim, 200);                                   // settle into a steady flow
const items = countItems(sim);
const tap0 = sim.s.stats[ST.DEL_ORE];
step(sim, 30);
const tapped = sim.s.stats[ST.DEL_ORE] - tap0;    // proves the queues are actually flowing
if (items < 150 || tapped <= 0) {
  console.log('alloc: ' + items + ' items but only ' + tapped + ' delivered in 30 ticks');
  process.exit(1);
}

step(sim, WINDOW);                                  // warm window: JIT settles here
const before = sample();
step(sim, WINDOW);                                  // measured window
const after = sample();
const growth = after - before;

console.log('alloc: ' + items + ' items on the lines (' + tapped + ' delivered / 30 ticks), ' +
  sim.s.listCount[2] + ' machines, ' + sim.s.netCount[0] + ' fluid network(s), heapUsed ' +
  before + ' -> ' + after);
console.log('alloc: growth over ' + WINDOW + ' ticks = ' + growth + ' B (' +
  (growth / WINDOW).toFixed(3) + ' B/tick)');
const ok = growth < LIMIT;
console.log('alloc: ' + (ok ? 'PASS' : 'FAIL') + ' (limit ' + LIMIT + ' B)');
if (!ok) console.log('alloc: the tick path allocates, see tools/hotscan.js for the culprit');
process.exit(ok ? 0 : 1);

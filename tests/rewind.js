'use strict';
// The browser side of the W group: W03 (cross environment determinism), W07 (the rewind is
// visibly faster than realtime), W09 (nothing is built while the world runs backwards) and the
// blueprint wiring (W10/W12 through the page's own select/paste calls).
// docs/acceptance.md rows W03, W07, W09; the rest of the group is proven on Node (tests/logic.js).
//
//   node tests/verify.js --full          (this file runs as part of the harness)
//   node tests/rewind.js                 (standalone, prints its own lines)
//
// W03 runs the table in tests/ops.js twice: once here in Node, once in the page. Both go through
// SIM.runOps, so the comparison is the same data through the same code in two environments.
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const cdp = require(path.join(ROOT, 'tools', 'cdp.js'));
const TABLE = require('./ops.js');

function loadSim() {
  globalThis.AF = globalThis.AF || {};
  for (const f of ['ns.js', 'layout.js', 'defs.js', 'prng.js', 'grid.js', 'sim.js']) {
    require(path.join(ROOT, 'src', f));
  }
  return globalThis.AF.SIM;
}

const TPS = 30;
const BELT_A = 10 + 32 * (12 + 32 * 3);       // two free bench cells in the showcase world
const BELT_B = 11 + 32 * (12 + 32 * 3);

async function run(add, opts) {
  const out = (opts && opts.out) || path.join(ROOT, '_test');
  fs.mkdirSync(out, { recursive: true });
  const S = loadSim();
  const nodeHex = (S.stateHash(S.runOps(TABLE.SEED, TABLE.OPS, TABLE.TICKS)) >>> 0).toString(16);
  const b = await cdp.launch({
    width: 1280, height: 800, budgetLabel: 'W group', budgetMs: 300000
  });
  const js = (s) => b.eval(s);
  try {
    await b.open(path.resolve(ROOT, 'dist', 'index.html') + '?scene=showcase', 2500);
    await b.waitFor("__aether && __aether.gpu === 'ok'", 40000);
    await b.waitFor('__aether.frames > 120', 60000);

    // ---- W03 the same ops reach the same hash in Chrome ---------------------------
    await js('window.__ops = ' + JSON.stringify(TABLE.OPS) + ';1');
    const pageHex = await js('(function(){var s = AF.SIM.runOps(' + TABLE.SEED +
      ', window.__ops, ' + TABLE.TICKS + '); window.__opsSim = s;' +
      ' return (AF.SIM.stateHash(s) >>> 0).toString(16);})()');
    add('W03 Node and Chrome reach the same hash on the same ops at tick 600',
      pageHex === nodeHex,
      'chrome 0x' + pageHex + ' / node 0x' + nodeHex + ' (seed ' + TABLE.SEED + ', ' +
      TABLE.OPS.length + ' ops, ' + TABLE.TICKS + ' ticks)');
    const ran = await js('String(window.__opsSim.tick) + "|" + window.__opsSim.s.listCount[2] +' +
      ' "|" + window.__opsSim.s.stats[AF.DEFS.ST.BUILT]');
    const r = ran.split('|');
    let wantBuilds = 0;
    for (let i = 0; i < TABLE.OPS.length; i++) if (TABLE.OPS[i][1] === TABLE.OP.BUILD) wantBuilds++;
    add('W03 the page run really simulated the scripted factory',
      r[0] === String(TABLE.TICKS) && Number(r[1]) >= 4 && Number(r[2]) === wantBuilds,
      'tick ' + r[0] + ', machines ' + r[1] + ', builds ' + r[2] + ' of ' + wantBuilds);

    // ---- W07 two seconds of holding Z rewinds several game seconds ---------------
    const t0 = JSON.parse(await js('JSON.stringify([__aether.tick, performance.now()])'));
    await js('__aether.rewindHold(1);1');
    await cdp.sleep(2000);
    const t1 = JSON.parse(await js('JSON.stringify([__aether.tick, performance.now(),'
      + '__aether.rewinding, __aether.rewindFloor()])'));
    const ticks = t0[0] - t1[0], secs = (t1[1] - t0[1]) / 1000, rate = ticks / secs / TPS;
    add('W07 holding Z for 2 real seconds rewinds at 8x realtime or more',
      t1[2] === 1 && ticks > 0 && rate >= 8 && t1[0] > t1[3],
      ticks + ' ticks in ' + secs.toFixed(3) + ' s = ' + rate.toFixed(2) + 'x realtime, ' +
      'tick ' + t0[0] + ' -> ' + t1[0] + ' (window floor ' + t1[3] + ')');

    // ---- W09 nothing is recorded while the world runs backwards -------------------
    await cdp.sleep(120);
    const j0 = Number(await js('__aether.journal()'));
    const holding = Number(await js('__aether.rewinding'));
    await js('__aether.buildAt(' + BELT_A + ', 2, 0);1');
    const j1 = Number(await js('__aether.journal()'));
    await js('__aether.rewindHold(0);1');
    await cdp.sleep(150);
    const j2 = Number(await js('__aether.journal()'));
    await js('__aether.buildAt(' + BELT_B + ', 2, 0);1');
    await cdp.sleep(400);
    const j3 = Number(await js('__aether.journal()'));
    const kind = await js('String(__aether.debug.sim.s.cellKind[' + BELT_B + '] & 15)');
    add('W09 a build during the rewind is ignored, the first one after it lands',
      holding === 1 && j1 === j0 && j3 === j2 + 1 && kind === '2',
      'journal ' + j0 + ' -> ' + j1 + ' while held, ' + j2 + ' -> ' + j3 + ' after release,' +
      ' cell ' + BELT_B + ' kind ' + kind);

    // ---- the blueprint in the running page (W10/W12 wiring) -------------------
    // The logic group proves the arithmetic; this proves the page really goes through the same
    // calls: a strip of the showcase factory is copied at 90 degrees, and a paste that overlaps
    // what it just made records nothing at all.
    const pick = JSON.parse(await js('(function(){var s = __aether.debug.sim, o = [], free = 0;' +
      'for (var x = 10; x <= 14; x++) {' +
      '  var k = s.s.cellKind[x + 32 * (14 + 32 * 3)];' +
      '  if ((k & 15) !== 0) o.push((k & 15) + ":" + ((k >> 4) & 3));' +
      '}' +
      'for (var y = 8; y <= 12; y++) if ((s.s.cellKind[21 + 32 * (y + 32 * 3)] & 15) === 0) free++;' +
      'return JSON.stringify({n: __aether.bpSelect(10, 14, 14, 14, 3), box: __aether.bp(),' +
      '  src: o, free: free});})()'));
    const pj0 = Number(await js('__aether.journal()'));
    const nPaste = Number(await js('__aether.bpPaste(21, 8, 3, 1)'));
    await cdp.sleep(450);
    const dst = JSON.parse(await js('(function(){var s = __aether.debug.sim, o = [];' +
      'for (var d = 0; d < 5; d++) {' +
      '  var k = s.s.cellKind[21 + 32 * ((8 + d) + 32 * 3)];' +
      '  o.push((k & 15) + ":" + ((k >> 4) & 3));' +
      '}return JSON.stringify(o);})()'));
    // a 5 x 1 strip turned 90 degrees becomes a 1 x 5 column, one cell per source piece
    let want = [];
    for (let i = 0; i < pick.src.length; i++) {
      const f = pick.src[i].split(':');
      want.push(f[0] + ':' + (((Number(f[1]) + 1) & 3)));
    }
    const pj1 = Number(await js('__aether.journal()'));
    add('W10 the page copies a strip of the factory and turns it 90 degrees',
      pick.n === pick.src.length && pick.src.length >= 4 && pick.free === 5 &&
      nPaste === pick.n && pj1 === pj0 + pick.n && dst.join(' ') === want.join(' '),
      pick.src.length + ' pieces at y=14 (box ' + pick.box.w + 'x' + pick.box.h + '), pasted ' +
      nPaste + ' onto ' + pick.free + '/5 free cells at x=21, journal ' + pj0 + ' -> ' + pj1 +
      ': got ' + dst.join(' ') + ' want ' + want.join(' '));
    const jr0 = Number(await js('__aether.journal()'));
    const nOver = Number(await js('__aether.bpPaste(21, 9, 3, 0)'));
    const jr1 = Number(await js('__aether.journal()'));
    add('W12 a paste that overlaps the block it just made records nothing',
      nOver === 0 && jr1 === jr0,
      'paste returned ' + nOver + ', journal ' + jr0 + ' -> ' + jr1);

    add('W group finished with no page errors', b.errors.length === 0,
      b.errors.slice(0, 2).join(' / ') || '0 errors');
  } catch (e) {
    add('W group browser run completed', false, String(e && e.message || e));
  } finally {
    await b.close();
  }
}

if (require.main === module) {
  const rows = [];
  run((name, ok, diag) => {
    rows.push((ok ? 'ok   ' : 'FAIL ') + name + (diag ? '   # ' + diag : ''));
  }, {}).then(() => {
    console.log(rows.join('\n'));
    const bad = rows.filter(s => s.indexOf('FAIL') === 0).length;
    console.log('# ' + (rows.length - bad) + '/' + rows.length + ' passed' +
      (bad ? ' ' + bad + ' FAILED' : ''));
    process.exitCode = bad ? 1 : 0;
  }).catch(e => { console.log('CRASH ' + (e && e.stack || e)); process.exitCode = 2; });
}

module.exports = { run: run };

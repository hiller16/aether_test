'use strict';
// The browser side of the W group: W03 (cross environment determinism), W07 (the rewind is
// visibly faster than realtime) and W09 (nothing is built while the world runs backwards).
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
    await b.open(path.resolve(ROOT, 'dist', 'index.html'), 2500);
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

'use strict';
// The interface group of M5: Z05 (the interface is throttled), K05 (the teaching line of each
// level is the text level.js holds), S05 (every button of the build bar reacts) and K08 (the
// settlement panel shows exactly what __aether.stats() returns).
// docs/acceptance.md rows Z05, K05, S05, K08.
//
//   node tests/verify.js --full          (this file runs as part of the harness)
//   node tests/hud.js                    (standalone, prints its own lines)
//
// The page opens with ?scene=showcase so the dashboard has real numbers to write, and each level
// is then loaded through the page's own hook instead of by reloading a 260 kB file.
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const cdp = require(path.join(ROOT, 'tools', 'cdp.js'));
const L1 = require('./scripts/l1.js');

function loadLevels() {
  globalThis.AF = globalThis.AF || {};
  for (const f of ['ns.js', 'layout.js', 'defs.js', 'prng.js', 'grid.js', 'mesh.js',
    'sim.js', 'level.js']) {
    require(path.join(ROOT, 'src', f));
  }
  return globalThis.AF.LEVEL;
}

// The island shell a level needs, built here in Node so the page is compared against an
// independent answer instead against itself: the same recipe level.js uses (genWorld, then the
// listed flatten shapes), then the mesh builder.
function shellCount(lv) {
  const A = globalThis.AF, L = A.LAYOUT, G = A.GRID, M = A.MESH;
  const s = {
    terrainH: new Uint8Array(L.GRID_X * L.GRID_Y),
    terrainTag: new Uint8Array(L.GRID_X * L.GRID_Y),
    noisePerm: new Uint8Array(512)
  };
  G.genWorld(s, lv.seed);
  for (let i = 0; i < lv.shape.length; i++) {
    const q = lv.shape[i];
    G.flatten(s, q[0], q[1], q[2], q[3], q[4]);
  }
  return M.buildIsland(s.terrainH, L.GRID_X, L.GRID_Y, s.noisePerm).count;
}

const PAGE = 'file:///' + path.resolve(ROOT, 'dist', 'index.html').replace(/\\/g, '/');

async function run(add, opts) {
  const out = (opts && opts.out) || path.join(ROOT, '_test');
  fs.mkdirSync(out, { recursive: true });
  const LV = loadLevels();
  const b = await cdp.launch({ width: 1280, height: 800, budgetLabel: 'interface', budgetMs: 300000 });
  const js = (s) => b.eval(s);
  try {
    await b.open(PAGE + '?scene=showcase', 2500);
    await b.waitFor("__aether && __aether.gpu === 'ok'", 40000);
    await b.waitFor('__aether.frames > 60 && __aether.hud', 60000);

    // ---- Z05 four updates a second, no more --------------------------------------
    const fr0 = Number(await js('String(__aether.frames)'));
    await js('__aether.hud.reset();1');
    await cdp.sleep(6000);
    const w = JSON.parse(await js('JSON.stringify(__aether.hud.writes())'));
    const fr1 = Number(await js('String(__aether.frames)'));
    add('Z05 no interface node is written more than 4 times in one second',
      w.maxPerSec <= 4 && w.total > 0 && w.nodes >= 20 && fr1 > fr0,
      'worst node "' + w.worst + '" at ' + w.worstPerSec + '/s, ' + w.total + ' writes over ' +
      (fr1 - fr0) + ' frames (' + (fr1 - fr0) / 6 + ' fps) across ' + w.nodes + ' nodes');

    // ---- K05 the goal and the teaching line come from level.js --------------------
    const isl = {};
    for (let n = 1; n <= 3; n++) {
      await js('__aether.loadLevel(' + n + ');1');
      await cdp.sleep(420);
      isl[n] = JSON.parse(await js('JSON.stringify(__aether.island())'));
      const g = JSON.parse(await js('JSON.stringify(['
        + '__aether.hud.text("goal.title"), __aether.hud.text("goal.text"),'
        + '__aether.hud.text("goal.teach"),'
        + 'getComputedStyle(document.querySelector("#hud .pan.left")).visibility])'));
      const lv = LV.LEVELS[n];
      const wantTeach = lv.teach.join('\n');
      const ok = g[3] === 'visible' && g[0] === 'Level ' + lv.id + ' - ' + lv.name &&
        g[1] === lv.goal && g[2] === wantTeach;
      add('K05 level ' + n + ' shows its own goal and teaching line', ok,
        'visible ' + g[3] + ', "' + g[1] + '" vs level.goal, ' +
        g[2].split('\n').length + '/' + lv.teach.length + ' teaching lines' +
        (ok ? '' : ' | got "' + g[2].slice(0, 60) + '" want "' + wantTeach.slice(0, 60) + '"'));
    }

    // ---- the terrain in the geometry buffer follows the level ---------------------
    // The island shell is baked geometry, so loading a level has to rewrite it: a stale shell
    // shows the island of the previous world (and holes where the new one is higher).
    const stale = [], over = [], repeated = [], counts = [];
    for (let n = 1; n <= 3; n++) {
      const want = shellCount(LV.LEVELS[n]), got = isl[n];
      counts.push(n + '=' + (got ? got.count : 'null') + '/' + want);
      if (!got || got.count !== want) stale.push(n + ':' + (got ? got.count : 'null') + ' want ' + want);
      else if (got.count > got.cap) over.push(n + ':' + got.count + '>' + got.cap);
      else if (n > 1 && isl[n - 1] && isl[n - 1].hash === got.hash) repeated.push(n);
    }
    add('a level load rewrites the island shell instead of keeping the old one',
      stale.length === 0 && over.length === 0 && repeated.length === 0,
      counts.join(' ') + ' (verts, page/Node)' +
      (stale.length ? ' STALE ' + stale.join(',') : '') +
      (over.length ? ' OVER CAPACITY ' + over.join(',') : '') +
      (repeated.length ? ' UNCHANGED ' + repeated.join(',') : ''));

    // ---- S05 every button of the build bar reacts ---------------------------------
    const nb = Number(await js('String(document.querySelectorAll("#hud .btn").length)'));
    const inert = [], noRecipe = [];
    for (let i = 0; i < nb; i++) {
      await js('document.querySelectorAll("#hud .btn")[' + i + '].click();1');
      await cdp.sleep(320);
      const r = JSON.parse(await js('JSON.stringify([__aether.hud.slot(),'
        + '__aether.hud.text("build.sel"),__aether.hud.recipe(' + i + ')])'));
      if (r[0] !== i) inert.push(i + '->' + r[0]);
      if (!r[2] || r[2].length < 3) noRecipe.push(i);
    }
    const names = JSON.parse(await js('JSON.stringify(AF.MAIN ? [] : [])'));
    add('S05 all ' + nb + ' build bar buttons select their piece and carry a live recipe',
      nb === 14 && inert.length === 0 && noRecipe.length === 0,
      'selected ' + nb + '/' + nb + (inert.length ? ' inert: ' + inert.join(',') : '') +
      (noRecipe.length ? ' without recipe: ' + noRecipe.join(',') : '') +
      ', e.g. "' + (await js('__aether.hud.recipe(6)')) + '"');

    // ---- K08 the settlement panel is the statistics object ------------------------
    await js('__aether.loadLevel(1); window.__ops = ' + JSON.stringify(L1.ops) + ';1');
    await cdp.sleep(320);
    const ft = Number(await js('String(__aether.fastForward(' + (L1.until * 30) + ', window.__ops))'));
    // one rewind hold, so the panel also has a nonzero rewind count to show
    await js('__aether.rewindHold(1);1');
    await cdp.sleep(450);
    await js('__aether.rewindHold(0);1');
    await cdp.sleep(500);
    await js('__aether.freeze = 1;1');
    await cdp.sleep(500);
    const st = JSON.parse(await js('JSON.stringify(__aether.stats())'));
    const fields = (await js('__aether.hud.panelFields()')).split(',');
    const shown = await js('String(__aether.hud.panelShown())');
    const mismatch = [], zeros = [];
    for (let i = 0; i < fields.length; i++) {
      const key = fields[i];
      const txt = await js('__aether.hud.panelText(' + i + ')');
      if (txt !== String(st[key])) mismatch.push(key + ' "' + txt + '" vs ' + String(st[key]));
      if (!(Number(st[key]) > 0)) zeros.push(key + '=' + String(st[key]));
    }
    add('K08 the settlement panel matches __aether.stats() field by field',
      shown === '1' && fields.length === LV.PANEL.length && fields.join(',') === LV.PANEL.join(',') &&
      mismatch.length === 0 && zeros.length === 0 && st.won === 1,
      fields.length + ' fields' + (mismatch.length ? ', mismatch: ' + mismatch.join('; ') : '') +
      (zeros.length ? ', zero: ' + zeros.join(' ') : '') +
      ' | cleared at tick ' + ft + ' (' + st.seconds + ' s, ' + st.delivered + '/' + st.target +
      ', ' + st.buildings + ' buildings, peak ' + st.peakTemp + ' C, rewinds ' + st.rewinds + ')');

    const errs = b.pageErrors.concat(b.consoleErrors || []);
    add('interface group finished with no page errors', errs.length === 0,
      errs.length + ' errors');
  } finally {
    await b.close();
  }
}

module.exports = { run: run };

if (require.main === module) {
  const tests = [];
  const add = (name, ok, diag) => { tests.push({ name: name, ok: !!ok, diag: diag || '' }); };
  run(add, {}).then(() => {
    let bad = 0;
    tests.forEach((t, i) => {
      console.log((t.ok ? 'ok   ' : 'FAIL ') + (i + 1) + ' - ' + t.name +
        (t.diag ? '  # ' + t.diag : ''));
      if (!t.ok) bad++;
    });
    console.log('# ' + (tests.length - bad) + '/' + tests.length + ' passed' +
      (bad ? ' ' + bad + ' FAILED' : ''));
    process.exitCode = bad ? 1 : 0;
  }).catch((e) => { console.log('CRASH', e && e.stack || e); process.exitCode = 1; });
}

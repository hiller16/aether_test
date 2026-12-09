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
const { decode } = require(path.join(ROOT, 'tools', 'png.js'));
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

// What the interface review measures without looking at a picture: the texts the user reads and
// the boxes they sit in. Kept as one page expression so a check is one round trip.
const GEO_DUMP = '(function(){'
  + 'var g=function(s){var e=document.querySelector(s);if(!e)return null;'
  + 'var r=e.getBoundingClientRect();'
  + 'return {x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),'
  + 'h:Math.round(r.height),bottom:Math.round(r.bottom)};};'
  + 'var clipped=[];var btns=document.querySelectorAll("#hud .btn");'
  + 'for(var i=0;i<btns.length;i++){var n=btns[i].querySelector(".n");'
  + 'if(n.scrollWidth>n.clientWidth+1)clipped.push(n.textContent);}'
  + 'var goal=g("#hud .pan.left"),build=g("#hud .build");'
  + 'var ov=(goal&&build)?Math.max(0,Math.min(goal.bottom,build.y)-Math.max(goal.y,build.y)):0;'
  + 'var v=document.getElementById("view");'
  + 'return JSON.stringify({version:__aether.version,level:__aether.level,'
  + 'status:(document.getElementById("boot").textContent||"").split("\\n")[0],'
  + 'goal:goal,build:build,overlapPx:ov,buttons:btns.length,clipped:clipped,'
  + 'view:[v.clientWidth,v.clientHeight]});})()';

// Newest milestone the project has a plan for: the version string has to agree with it.
function milestone() {
  let newest = 0;
  for (const f of fs.readdirSync(path.join(ROOT, 'docs', 'plans'))) {
    const m = /-m(\d+)-/.exec(f);
    if (m && Number(m[1]) > newest) newest = Number(m[1]);
  }
  return newest;
}

// Average colour of a small block of the screenshot, used by the resource visibility check.
function block(file, x, y, n) {
  const im = decode(file), half = (n / 2) | 0;
  let r = 0, g = 0, b = 0, k = 0;
  for (let j = y - half; j <= y + half; j++) {
    for (let i = x - half; i <= x + half; i++) {
      if (i < 0 || j < 0 || i >= im.w || j >= im.h) continue;
      const o = (j * im.w + i) * im.ch;
      r += im.data[o]; g += im.data[o + 1]; b += im.data[o + 2]; k++;
    }
  }
  return k ? [Math.round(r / k), Math.round(g / k), Math.round(b / k)] : [0, 0, 0];
}

const PAGE = 'file:///' + path.resolve(ROOT, 'dist', 'index.html').replace(/\\/g, '/');

async function run(add, opts) {
  const out = (opts && opts.out) || path.join(ROOT, '_test');
  fs.mkdirSync(out, { recursive: true });
  const LV = loadLevels();
  const OVERHEAT_AT = globalThis.AF.DEFS.ST.OVERHEAT;    // the counter that drives the beep
  // The autoplay flag lets the audio clock run without a mouse: without one a real browser leaves
  // the context suspended, and a suspended clock would freeze the voice pool rather than reuse it.
  const b = await cdp.launch({
    width: 1280, height: 800, budgetLabel: 'interface', budgetMs: 300000,
    flags: ['--autoplay-policy=no-user-gesture-required']
  });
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

    // ---- S05 the interface fits the window it is played in (1280x800) --------------
    // The user read both problems off a 1280x800 screenshot: the build bar sat on the last line
    // of the goal panel, three piece names were cut in half, and the status line still said
    // "level 1" after a level change. Measured here instead of by eye.
    const geo = JSON.parse(await js(GEO_DUMP));
    add('S05 at 1280x800 the build bar clears the goal panel and no piece name is cut',
      geo.buttons === 14 && geo.overlapPx === 0 && geo.clipped.length === 0 &&
      geo.goal && geo.build && geo.build.y > geo.goal.bottom,
      'build bar ' + (geo.build ? geo.build.y + '..' + geo.build.bottom : 'none') +
      ', goal panel ' + (geo.goal ? geo.goal.y + '..' + geo.goal.bottom : 'none') +
      ' (overlap ' + geo.overlapPx + ' px), ' + geo.buttons + ' buttons, cut: ' +
      (geo.clipped.length ? geo.clipped.join(' / ') : 'none') + ' (window ' + geo.view.join('x') + ')');
    const wantVersion = '0.0.0-m' + milestone();
    const statusLevel = /level (\d+)/.exec(geo.status);
    add('S05 the status line names the loaded level and the milestone version',
      geo.version === wantVersion && !!statusLevel &&
      Number(statusLevel[1]) === geo.level && new RegExp('^Aether Forge ' + wantVersion + '\\s')
        .test(geo.status),
      'top left reads "' + geo.status.slice(0, 46) + '" with level ' + geo.level +
      ', page version ' + geo.version + ' (plans go up to m' + milestone() + ')');

    // ---- Z06 the node graph is built at boot and playing spends nothing ------------
    const s0 = JSON.parse(await js('JSON.stringify(__aether.sound.stats())'));
    const c0 = Date.now();
    // Take every voice the pool has, then four more: the overflow has to be refused, not built.
    const burst = await js('(function () { var s = __aether.sound, got = 0, shut = 0;'
      + ' for (var i = 0; i < 12; i++) { if (s.play("beep")) got++; else shut++; }'
      + ' return got + " " + shut + " " + s.stats().free; })()');
    await cdp.sleep(1500);
    // Then every sound the game knows, while the world keeps running behind the interface clock.
    const rest = await js('(function () { var s = __aether.sound, n = 0;'
      + ' n += s.play("thunk"); n += s.play("thunk"); n += s.play("click");'
      + ' n += s.play("chord"); n += s.play("beep"); n += s.play("nope"); return String(n); })()');
    await cdp.sleep(2500);
    const s1 = JSON.parse(await js('JSON.stringify(__aether.sound.stats())'));
    const secs = (Date.now() - c0) / 1000;
    const perSec = (s1.created - s0.created) / secs;
    add('Z06 the sound graph is built at boot and playing creates no node',
      s0.ok === 1 && s0.created >= 20 && s1.state === 'running' && s1.voices === 8
      && perSec <= 8 && s1.updates - s0.updates >= 12,
      s0.created + ' nodes at boot, ' + (s1.created - s0.created) + ' created while playing over ' +
      secs.toFixed(1) + ' s = ' + perSec.toFixed(2) + '/s (ceiling 8), pool ' + s1.voices +
      ', clock ' + s1.state + ', ' + (s1.updates - s0.updates) + ' level updates at 4 Hz');
    const got = burst.split(' ');
    add('Z06 the eight voice pool is shared: a burst past the end is refused and voices come back',
      got[0] === '8' && got[1] === '4' && got[2] === '0' && rest === '5' && s1.drops >= 4,
      'burst took ' + got[0] + ' refused ' + got[1] + ' (free ' + got[2] + '), after 1.5 s ' +
      rest + ' of 5 sounds played again, ' + s1.drops + ' refused in total, ' +
      s1.hits + ' hits');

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

    // ---- Z06 the world fires its own sounds, without a mouse or a new node ---------
    // Between the earlier read and this one the page cleared level 1 on its own, so the chord came
    // from the game and not from a test clicking.
    const s2 = JSON.parse(await js('JSON.stringify(__aether.sound.stats())'));
    add('Z06 clearing a level sounds the chord through the pool and creates no node',
      s2.hits > s1.hits && s2.created === s1.created && s2.free > 0,
      (s2.hits - s1.hits) + ' sound came from the world clearing itself, ' +
      (s2.created - s1.created) + ' node created, ' + s2.free + '/' + s2.voices + ' voices free again');
    // The overheat latch is the other event sound. Nudging the counter the module reads proves the
    // detection path - the interface tick notices and spends one voice on it.
    await js('__aether.debug.sim.s.stats[' + OVERHEAT_AT + ']++;1');
    await cdp.sleep(420);
    const s3 = JSON.parse(await js('JSON.stringify(__aether.sound.stats())'));
    add('Z06 an overheat latch is heard on the next interface tick',
      s3.hits === s2.hits + 1 && s3.created === s2.created,
      (s3.hits - s2.hits) + ' hit for one latch within 420 ms, ' +
      (s3.created - s2.created) + ' node created, ' + s3.drops + ' refused in total');

    // ---- the resource fields can be seen from orbit ---------------------------------
    // The first level tells the player to "build a miner on the ore field", so an ore vein, an
    // aether geyser and a cloud spring have to read differently from ordinary grass at a glance.
    // Seen from the standard orbit pose, the deck pixel of each cell is compared with a plain one.
    await js('__aether.loadLevel(3);1');       // the world that has all three resources
    await cdp.sleep(600);
    const rc = JSON.parse(await js('JSON.stringify(__aether.resourceCells() || {})'));
    await js('var c=__aether.debug.cam;c.yaw=118;c.pitch=56;c.dist=34;c.tx=16;c.ty=16;c.tz=3;'
      + 'c.sYaw=c.yaw;c.sPitch=c.pitch;c.sDist=c.dist;c.sTx=16;c.sTy=16;c.sTz=3;1');
    await cdp.sleep(900);
    const rcFile = path.join(out, 'hud-resources.png');   // png: tools/png.js decodes that
    await b.screenshot(rcFile);
    const view = JSON.parse(await js('JSON.stringify([document.getElementById("view").clientWidth,'
      + 'document.getElementById("view").clientHeight])'));
    const at = async (p) => {
      if (!p) return null;
      const q = (await js('__aether.project(' + p[0] + ',' + p[1] + ',' + (p[2] + 0.02) + ')')).split(',');
      return [Math.round(Number(q[0]) * 1280 / (view[0] || 1280)),
        Math.round(Number(q[1]) * 800 / (view[1] || 800))];
    };
    const spot = {};
    for (const tag of ['1', '2', '3', '0']) spot[tag] = await at(rc[tag]);
    const col = {};
    for (const tag of ['1', '2', '3', '0']) col[tag] = spot[tag] ? block(rcFile, spot[tag][0], spot[tag][1], 7) : null;
    const warm = (c) => (c ? c[0] - c[2] : 0);
    const lit = (c) => (c ? 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] : 0);
    const seen = ['0', '1', '2', '3'].filter((t) => !!col[t]).length;
    const cool = (c) => (c ? c[2] - c[0] : 0);
    add('the ore field, the geysers and the springs read differently from grass on screen',
      seen === 4 && warm(col[1]) - warm(col[0]) >= 25 && cool(col[2]) - cool(col[0]) >= 25 &&
      cool(col[3]) - cool(col[0]) >= 15 && lit(col[2]) - lit(col[0]) >= 10,
      'grass rgb ' + col[0] + ' (warm ' + warm(col[0]) + ', cool ' + cool(col[0]) + ') vs vein ' +
      col[1] + ' (warm ' + warm(col[1]) + '), geyser ' + col[2] + ' (cool ' + cool(col[2]) +
      ', luma ' + lit(col[2]).toFixed(0) + ' vs ' + lit(col[0]).toFixed(0) + '), spring ' + col[3] +
      ' (cool ' + cool(col[3]) + ') at ' +
      [spot[1], spot[2], spot[3]].map((p) => (p ? p.join(',') : '-')).join(' / ') +
      ', shot ' + rcFile);

    // ---- S06 double clicking the file lands in level 1 -----------------------------
    // The same page with nothing in the address bar: no scene, no level, no test hook called.
    const s6At = Date.now();
    await b.open(PAGE, 2500);
    await b.waitFor("__aether && __aether.gpu === 'ok' && __aether.level === 1", 10000);
    const s6Ready = Date.now() - s6At;
    await b.waitFor('__aether.frames > 4', 10000);
    const s6 = JSON.parse(await js('JSON.stringify((function () {'
      + ' var s = __aether.debug.sim.s, L = AF.LAYOUT, D = AF.DEFS;'
      + ' var v = AF.LEVEL.LEVELS[1].veins[0];'
      + ' var z = s.terrainH[v[1] * L.GRID_X + v[0]];'
      + ' var n0 = s.listCount[2];'
      + ' var put = __aether.buildAt(D.cellOf(v[0], v[1], z), D.K.MINE, 0);'
      + ' return { scene: __aether.scene, level: __aether.level, goal: __aether.levelInfo().goal,'
      + ' before: n0, put: put, at: v[0] + "," + v[1] + "," + z }; })());'));
    await cdp.sleep(600);
    s6.after = Number(await js('String(__aether.debug.sim.s.listCount[2])'));
    s6.tick = Number(await js('String(__aether.tick)'));
    add('S06 opening the file plays level 1 inside 10 s and the world takes a building',
      s6Ready <= 10000 && s6.scene === 'level 1' && s6.level === 1 && s6.put === 1 &&
      s6.after > s6.before && s6.tick > 4 && s6.goal.length > 0,
      'ready in ' + s6Ready + ' ms (ceiling 10000), scene "' + s6.scene + '", goal "' +
      s6.goal.slice(0, 34) + '...", miner on the vein at ' + s6.at + ' took ' + s6.put +
      ', buildings ' + s6.before + ' -> ' + s6.after + ' at tick ' + s6.tick);

    // ---- the start menu (plan 13, M6): pick a level, hand over a seed -----------------
    // The clean page above is also what a double click shows, so the menu has to be measured here:
    // it is open at boot, its three buttons load that level, and the seed box rebuilds the world.
    const m0 = JSON.parse(await js('JSON.stringify((function () {'
      + ' var m = document.querySelector("#hud .menu");'
      + ' var r = m ? m.getBoundingClientRect() : null;'
      + ' return { open: __aether.menu.isOpen(), cls: m ? m.className : "",'
      + ' h: r ? Math.round(r.height) : 0,'
      + ' levels: document.querySelectorAll("#hud .menu .lvb").length,'
      + ' seed: !!document.querySelector("#hud .menu .seed") }; })());'));
    const hash0 = Number(await js('String(__aether.island().hash)'));
    await js('document.querySelectorAll("#hud .menu .lvb")[2].click();1');
    await cdp.sleep(800);
    const m1 = JSON.parse(await js('JSON.stringify({ level: __aether.level,'
      + ' open: __aether.menu.isOpen(), title: __aether.hud.text("goal.title") })'));
    await js('__aether.menu.setSeed("m6 probe");1');
    await cdp.sleep(800);
    const m2 = JSON.parse(await js('JSON.stringify({ level: __aether.level,'
      + ' hash: __aether.island().hash, seed: __aether.menu.seed() })'));
    await js('window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyH" }));1');
    await cdp.sleep(400);
    const mOpen = Number(await js('String(__aether.menu.isOpen())'));
    await js('__aether.menu.close();1');
    add('the start menu is open at boot and its buttons load another level',
      m0.open === 1 && m0.cls === 'menu' && m0.h > 40 && m0.levels === 3 && m0.seed &&
      m1.level === 3 && m1.open === 0 &&
      m1.title === 'Level 3 - ' + LV.LEVELS[3].name,
      'at boot: open ' + m0.open + ' class "' + m0.cls + '" ' + m0.h + ' px tall, ' + m0.levels +
      ' level buttons, seed box ' + m0.seed + '; clicking button 3 -> level ' + m1.level +
      ' "' + m1.title + '", menu ' + (m1.open ? 'still open' : 'closed'));
    add('the seed box rebuilds the level on another world and H brings the menu back',
      m2.level === 3 && m2.hash !== hash0 && m2.seed === 'm6 probe' && mOpen === 1,
      'seed "m6 probe" on level ' + m2.level + ': island hash ' + hash0 + ' -> ' + m2.hash +
      ', box reads "' + m2.seed + '", H re-opened the menu (' + mOpen + ')');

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

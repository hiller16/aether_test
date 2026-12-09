'use strict';
// G group (GPU field), R09 (heat haze) and Z03/Z04 (no growth, no rebuilds).
// docs/acceptance.md rows G01..G06, R09, Z03, Z04.
//
//   node tests/verify.js --full          (this file runs as part of the harness)
//   node tests/field.js                  (standalone, prints its own lines)
//
// The probes drive the field by hand through window.__aether.field (src/field.js), so the numbers
// do not depend on when a frame happened to land. Screenshots go to _test/.
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const cdp = require(path.join(ROOT, 'tools', 'cdp.js'));
const { decode } = require(path.join(ROOT, 'tools', 'png.js'));

const VIEW = { w: 1280, h: 800 };
const UPLOAD_BYTES = 98304;                 // 8192 cells x 3 float (docs/plans 5)
const SRC = 16 + 32 * (16 + 32 * 6);        // a free cell in the middle of the volume (G02/G06)

function imgOf(file) {
  const im = decode(file), n = im.w * im.h, L = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * im.ch;
    L[i] = (im.data[o] * 0.2126 + im.data[o + 1] * 0.7152 + im.data[o + 2] * 0.0722) / 255;
  }
  return { w: im.w, h: im.h, ch: im.ch, d: im.data, L: L, sx: im.w / VIEW.w, sy: im.h / VIEW.h };
}

// share of the pixels of a view space rect that moved between two frames
function movedPixels(a, b, rect) {
  const x0 = Math.max(0, Math.round(rect[0] * a.sx)), x1 = Math.min(a.w, Math.round(rect[2] * a.sx));
  const y0 = Math.max(0, Math.round(rect[1] * a.sy)), y1 = Math.min(a.h, Math.round(rect[3] * a.sy));
  let n = 0, moved = 0, sum = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const d = Math.abs(a.L[y * a.w + x] - b.L[y * b.w + x]);
      sum += d; if (d > 0.02) moved++; n++;
    }
  }
  return { frac: n ? moved / n : 0, mean: sum / Math.max(1, n), n: n };
}

function meanOf(list, from, to) {
  let s = 0, n = 0;
  for (let i = from; i < to && i < list.length; i++) { s += list[i]; n++; }
  return n ? s / n : 0;
}

async function run(add, opts) {
  const out = (opts && opts.out) || path.join(ROOT, '_test');
  fs.mkdirSync(out, { recursive: true });
  const dist = path.resolve(ROOT, 'dist', 'index.html');
  const b = await cdp.launch({
    width: VIEW.w, height: VIEW.h, budgetLabel: 'G group', budgetMs: 420000,
    flags: ['--enable-precise-memory-info']       // Z03 wants a heap number that is not rounded
  });
  const js = (s) => b.eval(s);
  const shot = async (name) => {
    const file = path.join(out, name + '.png');
    await b.screenshot(file, 'png');
    await cdp.sleep(60);
    return imgOf(file);
  };
  try {
    await b.send('Network.enable');
    await b.open(dist + '?scene=showcase', 2500);
    await b.waitFor("__aether && __aether.gpu === 'ok'", 40000);
    await b.waitFor('__aether.frames > 130', 60000);

    // ---- Z04 no GPU object is created once the world is warm -----------------------
    const z0 = JSON.parse(await js('JSON.stringify({f:__aether.frames,c:__aether.field.creates()})'));
    await cdp.sleep(2500);
    const z1 = JSON.parse(await js('JSON.stringify({f:__aether.frames,c:__aether.field.creates()})'));
    let grew = [];
    for (const k in z0.c) if (z1.c[k] !== z0.c[k]) grew.push(k + '+' + (z1.c[k] - z0.c[k]));
    add('Z04 nothing is created on the GPU after frame 100',
      z0.f >= 100 && grew.length === 0,
      'frames ' + z0.f + '->' + z1.f + ': ' + (grew.length ? grew.join(', ') : 'all create* counters still')
        + ' | ' + JSON.stringify(z1.c));

    // ---- Z07 a frame only makes the calls it has to ---------------------------------
    // The same window reads the whitelist ledger: every call belongs to one of six names, the total
    // per frame stays inside the budget, and no object creator joined them (Z04 watches those).
    const LEDGER = '__aether.debug.gpu.calls';
    const READ = 'JSON.stringify({f:' + LEDGER + '.frames,n:' + LEDGER + '.byName,'
      + 'c:__aether.field.creates()})';
    const q0 = JSON.parse(await js(READ));
    await cdp.sleep(2500);
    const q1 = JSON.parse(await js(READ));
    const ALLOWED = ['createCommandEncoder', 'submit', 'writeBuffer', 'getCurrentTexture',
      'beginRenderPass', 'beginComputePass'];
    const qf = q1.f - q0.f;
    let qTotal = 0;
    const qEach = [], qOff = [];
    for (const k in q1.n) {
      const d = q1.n[k] - (q0.n[k] || 0);
      qTotal += d;
      qEach.push(k + ' ' + (d / qf).toFixed(1));
      if (ALLOWED.indexOf(k) < 0) qOff.push(k);
    }
    let qGrew = [];
    for (const k in q0.c) if (q1.c[k] !== q0.c[k]) qGrew.push(k + '+' + (q1.c[k] - q0.c[k]));
    add('Z07 every call a frame makes is on the whitelist and there are at most 40 of them',
      qf >= 60 && qTotal / qf <= 40 && qOff.length === 0 && qGrew.length === 0,
      (qTotal / qf).toFixed(1) + ' calls per frame over ' + qf + ' frames (ceiling 40): ' +
      qEach.join(', ') + (qOff.length ? ', off the list: ' + qOff.join(',') : ', nothing off the list') +
      '; create* while measuring: ' + (qGrew.length ? qGrew.join(', ') : 'none'));

    // ---- G01 compute really runs, on a field that is not zero ----------------------
    const st = JSON.parse(await js('JSON.stringify(__aether.field.stats())'));
    const g01sum = await js('__aether.field.checksum()');
    add('G01 every frame runs its compute passes (3 or more) and 4 dispatches over a non zero field',
      st.frames >= 150 && st.minPasses >= 3 && st.minDispatches >= 4 && g01sum > 0,
      st.frames + ' frames, worst frame ' + st.minPasses + ' passes / ' + st.minDispatches +
        ' dispatches, field checksum ' + g01sum);

    // ---- G04 / G05 the production path only ever writes ---------------------------
    await js('__aether.freeze=0; __aether.field.live(1); __aether.field.mapStart();1');
    await cdp.sleep(4000);
    const w = JSON.parse(await js('JSON.stringify(__aether.field.mapStop())'));
    const rate = w.ticks / (w.ms / 1000);
    add('G04 the simulation path maps nothing back (test hooks are counted apart)',
      w.mapCalls === 0,
      w.mapCalls + ' mapAsync while counting, ' + w.mapCallsAll + ' in total, ' +
        Math.round(w.ms) + ' ms of live frames');
    add('G05 every tick uploads one 98304 byte block of boundary conditions',
      w.uploadBytes === UPLOAD_BYTES && Math.abs(w.uploads - w.ticks) <= 2 &&
        Math.abs(rate - 30) <= 1,
      w.uploads + ' uploads for ' + w.ticks + ' ticks at ' + rate.toFixed(1) + ' tick/s, ' +
        w.uploadBytes + ' B each');

    // ---- G02 one hot cell, ten steps, monotonic away from the source ---------------
    await js('__aether.freeze=1; __aether.field.unstallAll(); __aether.field.reset([[' + SRC + ',100]]);1');
    await js('__aether.field.step(10);1');
    const hv = await js('(function(){var S=' + SRC + ';return __aether.field.values([S,S+1,S+2,S+4]);})()');
    const h0 = hv[0][1], h1 = hv[1][1], h2 = hv[2][1], h4 = hv[3][1];
    add('G02 a 100 C cell leaves the neighbour above 0.1x and four cells below 0.01x',
      h1 > 0.1 * h0 && h1 > h2 && h2 > h4 && h4 < 0.01 * h0 && h0 > 0.5,
      '10 steps: ' + h0.toFixed(3) + ' / ' + h1.toFixed(3) + ' (' + (h1 / h0).toFixed(3) +
        'x) / ' + h2.toFixed(3) + ' / ' + h4.toFixed(5) + ' (' + (h4 / h0).toExponential(1) + 'x)');

    // ---- G06 the result cannot depend on the workgroup size ------------------------
    const sums = [];
    for (const wg of [8, 16, 64]) {
      await js('__aether.field.reset([[' + SRC + ',100],[' + (SRC + 3) + ',70],[' + (SRC + 96) + ',55]]);1');
      await js('__aether.field.setWorkgroup(' + wg + '); __aether.field.step(60);1');
      sums.push(await js('__aether.field.checksum()'));
    }
    await js('__aether.field.setWorkgroup(8);1');
    add('G06 the same field gives the same checksum at workgroup 8, 16 and 64',
      sums[0] > 0 && sums[0] === sums[1] && sums[1] === sums[2],
      '60 steps each: ' + sums.join(' / '));

    // ---- G03 a stalled pipe darkens, its neighbour run does not --------------------
    await js('__aether.field.unstallAll(); __aether.field.reset([]);1');
    await js('__aether.field.run(240);1');
    const pair = JSON.parse(await js('JSON.stringify(__aether.field.pipePair())'));
    let lit = 'no pipe pair with flow >= 30';
    let g03 = false;
    if (pair) {
      const cells = '[' + pair[0] + ',' + pair[1] + ']';
      const before = await js('__aether.field.values(' + cells + ')');
      await js('__aether.field.stall(' + pair[0] + ',1); __aether.field.run(30);1');
      const after = await js('__aether.field.values(' + cells + ')');
      const decay = before[0][0] > 0 ? (before[0][0] - after[0][0]) / before[0][0] : 0;
      const keep = before[1][0] > 0 ? after[1][0] / before[1][0] : 0;
      g03 = before[0][0] > 0.2 && before[1][0] > 0.2 && decay > 0.5 && keep >= 0.8;
      lit = 'cells ' + pair[0] + '/' + pair[1] + ': stalled ' + before[0][0].toFixed(3) + '->' +
        after[0][0].toFixed(3) + ' (-' + (decay * 100).toFixed(1) + '%), neighbour ' +
        before[1][0].toFixed(3) + '->' + after[1][0].toFixed(3) + ' (' + (keep * 100).toFixed(1) + '%)';
      await js('__aether.field.unstallAll();1');
    }
    add('G03 the fluid field follows the CPU flow: a stalled pipe fades, its neighbour stays lit',
      g03, lit);

    // ---- R09 the haze moves the hot region and nothing else ------------------------
    const hot = JSON.parse(await js('JSON.stringify(__aether.field.hotCell())'));
    await js('var c=__aether.debug.cam;c.tx=' + hot[2] + ';c.ty=' + hot[3] + ';c.tz=' + hot[4] +
      ';c.dist=7;c.yaw=138;c.pitch=16;c.sYaw=c.yaw;c.sPitch=c.pitch;c.sDist=c.dist;c.sTx=c.tx;' +
      'c.sTy=c.ty;c.sTz=c.tz;__aether.freeze=1;1');
    await cdp.sleep(500);
    await js('document.getElementById("hud").style.visibility="hidden";1');
    await cdp.sleep(500);
    const px = (await js('__aether.project(' + hot[2] + ',' + hot[3] + ',' + hot[4] + ')'))
      .split(',').map(Number);
    const hotRect = [px[0] - 70, px[1] - 70, px[0] + 70, px[1] + 70];
    const coldRect = [8, 8, 208, 128];
    // One hot cell, worked out by the compute field itself, so the test does not depend on what
    // the world happens to be burning this second. The clock is frozen, so the two frames differ
    // by the haze and nothing else.
    await js('__aether.field.reset([[' + hot[0] + ', 95]]); __aether.field.step(40);1');
    await cdp.sleep(450);
    const hazeOn = await shot('r09-haze');
    await js('__aether.debug.ren.hazeOn=0;1');
    await cdp.sleep(450);
    const hazeOff = await shot('r09-clear');
    await js('__aether.debug.ren.hazeOn=1;1');
    const dHot = movedPixels(hazeOn, hazeOff, hotRect);
    const dCold = movedPixels(hazeOn, hazeOff, coldRect);
    add('R09 the haze displaces the hot region (>5%) and leaves the cold one alone (<1%)',
      dHot.frac > 0.05 && dCold.frac < 0.01,
      'cell ' + hot[0] + ' driven to 95 C (world ' + hot[1].toFixed(1) + ' C): hot rect ' +
        (dHot.frac * 100).toFixed(1) + '% moved (mean ' + (dHot.mean * 255).toFixed(2) +
        '/255, ' + dHot.n + ' px), cold rect ' + (dCold.frac * 100).toFixed(2) + '% moved');
    await js('document.getElementById("hud").style.visibility="";'
      + '__aether.field.live(1); __aether.freeze=0;1');

    // ---- Z03 60 s of the pressure scene, watched by the heap -----------------------
    await b.open(dist + '?scene=pressure', 3000);
    await b.waitFor("__aether && __aether.gpu === 'ok'", 90000);
    await b.waitFor('__aether.frames > 60', 60000);
    const heap = [];
    for (let i = 0; i < 31; i++) {
      heap.push(Number(await js('__aether.field.heap()')));
      await cdp.sleep(1900);
    }
    const usable = heap[0] > 0;
    let growth = 0, sawtooth = 0;
    const q = Math.max(1, Math.floor(heap.length / 4));
    if (usable) {
      growth = meanOf(heap, heap.length - q, heap.length) - meanOf(heap, 0, q);
      for (let i = 1; i < heap.length; i++) sawtooth = Math.max(sawtooth, heap[i] - heap[i - 1]);
    }
    add('Z03 60 s of the pressure scene neither grows the heap nor sawtooths',
      usable && growth < 4 * 1048576 && sawtooth < 2 * 1048576,
      usable
        ? (growth / 1048576).toFixed(2) + ' MB growth between the first and last quarter, worst jump '
          + (sawtooth / 1048576).toFixed(2) + ' MB, ' + heap.length + ' samples ' +
          (heap[0] / 1048576).toFixed(1) + '->' + (heap[heap.length - 1] / 1048576).toFixed(1) + ' MB'
        : 'no heap source: performance.memory and measureUserAgentSpecificMemory both unavailable');

    add('G group finished with no page errors', b.errors.length === 0,
      b.errors.slice(0, 2).join(' / ') || '0 errors');
  } catch (e) {
    add('G group browser run completed', false, String(e && e.message || e));
  } finally {
    await b.close();
  }
}

module.exports = { run: run };

if (require.main === module) {
  const rows = [];
  run((name, ok, diag) => {
    rows.push((ok ? 'ok   ' : 'FAIL ') + name + (diag ? '   # ' + diag : ''));
  }, {}).then(() => {
    console.log(rows.join('\n'));
    const bad = rows.filter(s => s.indexOf('FAIL') === 0).length;
    console.log('# ' + (rows.length - bad) + '/' + rows.length + ' passed' + (bad ? ' ' + bad + ' FAILED' : ''));
    process.exitCode = bad ? 1 : 0;
  }).catch(e => { console.log('CRASH ' + (e && e.stack || e)); process.exitCode = 2; });
}

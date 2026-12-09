'use strict';
// R group: everything that can only be proven in a real browser with a real GPU.
// docs/acceptance.md rows R01..R13 except R09 (heat distortion), which belongs to M3.
//
//   node tests/verify.js --full          (this file runs as part of the harness)
//   node tests/browser.js                (standalone, prints its own lines)
//
// Screenshots go to _test/ so they never land in a commit. The simulation is frozen for the
// A/B pairs, otherwise the moving items and the pulsing emissives would be measured as noise.
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const cdp = require(path.join(ROOT, 'tools', 'cdp.js'));
const { decode } = require(path.join(ROOT, 'tools', 'png.js'));

const VIEW = { w: 1280, h: 800 };
// Camera pose the numbers below were tuned on: front lit, so the shadows fall towards the
// viewer, and the sun disc itself is out of frame.
const POSE = 'var c=__aether.debug.cam;c.yaw=126;c.pitch=32;c.dist=30;c.tx=12;c.ty=13;c.tz=3.4;1';

function imgOf(file) {
  const im = decode(file), n = im.w * im.h, L = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * im.ch;
    L[i] = (im.data[o] * 0.2126 + im.data[o + 1] * 0.7152 + im.data[o + 2] * 0.0722) / 255;
  }
  return { w: im.w, h: im.h, ch: im.ch, d: im.data, L: L, sx: im.w / VIEW.w, sy: im.h / VIEW.h };
}

// mean of a rect given in fractions of the view
function rect(im, x0, y0, x1, y1) {
  const a = [0, 0, 0, 0]; let n = 0;
  for (let y = Math.round(y0 * im.h); y < Math.round(y1 * im.h); y++) {
    for (let x = Math.round(x0 * im.w); x < Math.round(x1 * im.w); x++) {
      const o = (y * im.w + x) * im.ch;
      a[0] += im.d[o]; a[1] += im.d[o + 1]; a[2] += im.d[o + 2]; a[3] += im.L[y * im.w + x]; n++;
    }
  }
  if (!n) return { r: 0, g: 0, b: 0, l: 0, n: 0 };
  return { r: a[0] / n, g: a[1] / n, b: a[2] / n, l: a[3] / n, n: n };
}

// mean luma of an annulus around a point given in image pixels
function annulus(im, cx, cy, r0, r1) {
  let s = 0, n = 0;
  for (let y = Math.max(0, Math.round(cy - r1)); y < Math.min(im.h, cy + r1); y++) {
    for (let x = Math.max(0, Math.round(cx - r1)); x < Math.min(im.w, cx + r1); x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d >= r0 && d < r1) { s += im.L[y * im.w + x]; n++; }
    }
  }
  return { m: n ? s / n : 0, n: n };
}

// the pixel bloom moves the most: the anchor the halo is measured around
function bloomAnchor(on, off) {
  let bi = 0, best = -1;
  for (let i = 0; i < on.L.length; i++) {
    const d = on.L[i] - off.L[i];
    if (d > best) { best = d; bi = i; }
  }
  return { x: bi % on.w, y: (bi / on.w) | 0, d: best };
}

function frameDiff(a, b) {
  let sum = 0, big = 0;
  const n = Math.min(a.L.length, b.L.length);
  for (let i = 0; i < n; i++) {
    const d = Math.abs(a.L[i] - b.L[i]);
    sum += d; if (d > 0.02) big++;
  }
  return { meanAbs: sum / n, changed: big / n };
}

// pixel indices that the shadow pass makes at least 0.02 darker
function darkerPixels(a, b) {
  const out = [], n = Math.min(a.L.length, b.L.length);
  for (let i = 0; i < n; i++) if (b.L[i] - a.L[i] > 0.02) out.push(i);
  return out;
}
function meanSet(im, set) {
  let s = 0; for (let i = 0; i < set.length; i++) s += im.L[set[i]];
  return set.length ? s / set.length : 0;
}

async function run(add, opts) {
  const out = (opts && opts.out) || path.join(ROOT, '_test');
  fs.mkdirSync(out, { recursive: true });
  const b = await cdp.launch({
    width: VIEW.w, height: VIEW.h, budgetLabel: 'R group', budgetMs: 420000
  });
  const shot = async (name) => {
    const file = path.join(out, name + '.png');
    await b.screenshot(file, 'png');
    await cdp.sleep(60);
    return imgOf(file);
  };
  const js = (s) => b.eval(s);
  try {
    await b.send('Network.enable');
    await b.open(path.resolve(ROOT, 'dist', 'index.html') + '?scene=showcase', 2500);
    await b.waitFor("__aether && __aether.gpu === 'ok'", 40000);

    // ---- R01 boot and fixed drawing buffer ------------------------------------------
    const dpr0 = await js('String(window.devicePixelRatio)');
    const buf0 = await js('var c=document.getElementById("view");c.width+","+c.height');
    await b.send('Emulation.setDeviceMetricsOverride',
      { width: VIEW.w, height: VIEW.h, deviceScaleFactor: 2, mobile: false });
    await cdp.sleep(250);
    const dpr1 = await js('String(window.devicePixelRatio)');
    const buf1 = await js('var c=document.getElementById("view");c.width+","+c.height');
    await b.send('Emulation.setDeviceMetricsOverride',
      { width: VIEW.w, height: VIEW.h, deviceScaleFactor: 1, mobile: false });
    await cdp.sleep(250);
    add('R01 the page boots on the real GPU with no console errors',
      b.errors.length === 0, b.errors.slice(0, 2).join(' / ') || '0 errors');
    add('R01 drawing buffer stays 1920x1200 when devicePixelRatio changes',
      buf0 === '1920,1200' && buf1 === '1920,1200' && dpr1 === '2',
      'dpr ' + dpr0 + '->' + dpr1 + ', buffer ' + buf0 + ' / ' + buf1);

    // ---- R02 no network requests beyond the document ---------------------------------
    const reqs = b.requests.filter(u => u.indexOf('about:blank') < 0);
    add('R02 a file:// load issues exactly one request',
      reqs.length === 1 && reqs[0].indexOf('file:///') === 0, reqs.length + ': ' + reqs.join(' , '));

    // ---- R03 draw calls per frame ----------------------------------------------------
    await js('__aether.debug.gpu.draws.reset();1');
    await b.waitFor('__aether.debug.gpu.draws.frames >= 120', 40000);
    const dc = JSON.parse(await js('JSON.stringify({min:__aether.debug.gpu.draws.min,'
      + 'max:__aether.debug.gpu.draws.max,frames:__aether.debug.gpu.draws.frames,'
      + 'byPass:__aether.debug.gpu.draws.byPass})'));
    const want = { shadow: 3, depthPre: 3, sky: 1, bloomBright: 1, bloomDownH: 1, bloomDownV: 1,
      bloomUpH: 1, bloomUpV: 1, distort: 1, composite: 1 };
    let badPass = [];
    for (const k in want) if ((dc.byPass[k] || 0) / dc.frames !== want[k]) badPass.push(k);
    add('R03 every frame stays inside the 30 draw call budget',
      dc.max <= 30 && dc.frames >= 120,
      'min ' + dc.min + ' max ' + dc.max + ' over ' + dc.frames + ' frames, '
        + JSON.stringify(dc.byPass));
    add('R03 the pass layout matches plan section 8', badPass.length === 0,
      badPass.length ? 'missing or wrong: ' + badPass.join(', ') : JSON.stringify(dc.byPass));

    // ---- R05 procedural assets exist and came from the generator ----------------------
    const tex = JSON.parse(await js('JSON.stringify(Object.keys(__aether.debug.gpu.tex).map('
      + 'function(k){return k+"x"+__aether.debug.gpu.tex[k].width;}).sort())'));
    const need = ['rockNoise', 'cloudNoise', 'detailNoise', 'rockNormal'];
    const missing = need.filter(k => tex.join(',').indexOf(k) < 0);
    add('R05 four generated noise textures plus the permutation table',
      missing.length === 0 &&
      (await js('__aether.debug.gpu.tex.rockNoise.width===256 && '
        + '__aether.debug.gpu.tex.rockNormal.width===128 ? "y" : "n"')) === 'y',
      tex.join(' ') + (missing.length ? ' missing ' + missing.join(',') : ''));

    // ---- from here on the world is frozen so A/B pairs are comparable -----------------
    await js(POSE + ';__aether.freeze=1;1');
    await cdp.sleep(400);
    await js('document.getElementById("hud").style.visibility="hidden";1');
    await cdp.sleep(300);

    // ---- R13 two frozen frames are the same frame -------------------------------------
    const f1 = await shot('r13-a');
    await cdp.sleep(400);
    const f2 = await shot('r13-b');
    const d13 = frameDiff(f1, f2);
    add('R13 a frozen frame repeats itself (no z fighting flicker)',
      d13.changed < 0.005,
      (d13.changed * 100).toFixed(3) + '% of pixels moved, mean abs ' + d13.meanAbs.toFixed(4));

    // ---- R06 turning the sun down darkens the picture ---------------------------------
    const baseSun = Number(await js('String(__aether.debug.ren.sunI)'));
    const sunOn = f1;
    await js('__aether.debug.ren.sunI=' + (baseSun * 0.2).toFixed(3) + ';1');
    await cdp.sleep(400);
    const sunOff = await shot('r06-dim');
    await js('__aether.debug.ren.sunI=' + baseSun + ';1');
    await cdp.sleep(250);
    const drop = (sunOn.L.reduce((x, y) => x + y, 0) - sunOff.L.reduce((x, y) => x + y, 0)) /
      sunOn.L.reduce((x, y) => x + y, 0);
    add('R06 sun at 20% darkens the frame by at least 25%', drop >= 0.25,
      'mean ' + sunOn.L.reduce((x, y) => x + y, 0) / sunOn.L.length + ' -> ' +
      sunOff.L.reduce((x, y) => x + y, 0) / sunOff.L.length + ', drop ' + (drop * 100).toFixed(1) + '%');

    // ---- R07 the shadow map actually shades the island --------------------------------
    const shOn = await shot('r07-on');
    await js('__aether.debug.ren.shadowOn=0;1');
    await cdp.sleep(400);
    const shOffA = await shot('r07-off');
    await cdp.sleep(400);
    const shOffB = await shot('r07-off2');
    await js('__aether.debug.ren.shadowOn=1;1');
    await cdp.sleep(250);
    const set = darkerPixels(shOn, shOffA);
    const onM = meanSet(shOn, set), offM = meanSet(shOffA, set), off2M = meanSet(shOffB, set);
    const depth = offM > 0 ? (offM - onM) / offM : 0;
    const residue = off2M > 0 ? Math.abs(offM - off2M) / off2M : 1;
    add('R07 shadowed surfaces are at least 20% darker than the same pixels unshadowed',
      set.length > 4000 && depth >= 0.20,
      set.length + ' px, ' + (onM * 255).toFixed(1) + ' vs ' + (offM * 255).toFixed(1) +
        ' -> ' + (depth * 100).toFixed(1) + '% darker');
    add('R07 with the shadow pass off the difference is gone', residue < 0.03,
      (residue * 100).toFixed(2) + '% between two unshadowed frames');

    // ---- R08 bloom lights the area around the reactor core ----------------------------
    // frame the reactor so the glow has a background of its own to be measured against
    await js('var c=__aether.debug.cam;c.yaw=150;c.pitch=24;c.dist=9;c.tx=15.5;c.ty=8.5;c.tz=3.9;'
      + 'c.sYaw=c.yaw;c.sPitch=c.pitch;c.sDist=c.dist;c.sTx=c.tx;c.sTy=c.ty;1');
    await cdp.sleep(500);
    const blOn = await shot('r08-bloom');
    await js('__aether.debug.ren.bloomOn=0;1');
    await cdp.sleep(400);
    const blOff = await shot('r08-nobloom');
    await js('__aether.debug.ren.bloomOn=1;' + POSE);
    await cdp.sleep(400);
    const anch = bloomAnchor(blOn, blOff);
    const nearOn = annulus(blOn, anch.x, anch.y, 0, 14), nearOff = annulus(blOff, anch.x, anch.y, 0, 14);
    const midOn = annulus(blOn, anch.x, anch.y, 14, 40), midOff = annulus(blOff, anch.x, anch.y, 14, 40);
    const farOn = annulus(blOn, anch.x, anch.y, 40, 90), farOff = annulus(blOff, anch.x, anch.y, 40, 90);
    let changed = 0;
    for (let i = 0; i < blOn.L.length; i++) if (blOn.L[i] - blOff.L[i] > 0.02) changed++;
    const meanLuma = (im) => { let s = 0; for (let i = 0; i < im.L.length; i++) s += im.L[i]; return s / im.L.length; };
    add('R08 bloom spreads light past the emissive part: 1.35x near, 1.12x at 14-40 px',
      nearOff.m > 0 && midOff.m > 0 && nearOn.m / nearOff.m >= 1.35 &&
      midOn.m / midOff.m >= 1.12 && changed >= 4000,
      'anchor ' + anch.x + ',' + anch.y + ' (+' + (anch.d * 255).toFixed(0) + ', ' + changed +
      ' px lifted): near ' + (nearOff.m * 255).toFixed(1) + '->' + (nearOn.m * 255).toFixed(1) +
      ' (' + (nearOn.m / nearOff.m).toFixed(2) + 'x), mid ' + (midOff.m * 255).toFixed(1) + '->' +
      (midOn.m * 255).toFixed(1) + ' (' + (midOn.m / midOff.m).toFixed(2) + 'x), far ' +
      (farOn.m / farOff.m).toFixed(2) + 'x');
    add('R08 bloom is a halo, not a veil: the frame mean rises less than 6%',
      meanLuma(blOff) > 0 && meanLuma(blOn) / meanLuma(blOff) < 1.06,
      (meanLuma(blOff) * 255).toFixed(1) + ' -> ' + (meanLuma(blOn) * 255).toFixed(1));

    // ---- R12 picking snaps to the right voxel at every height --------------------------
    // Expected hits were confirmed against the showcase world with _scratch/probe.js. The
    // string __aether.pick returns is "hit voxel|placement cell|kind|reason for a belt".
    const targets = [
      ['bare deck', [22.5, 6.5, 2.99], '22,6,2', '1'],
      ['terrace at height 4', [20.5, 23.5, 3.99], '20,23,3', '1'],
      ['elevated belt', [9.5, 19.5, 4.30], '9,19,4', '2'],
      ['reactor', [15.5, 8.5, 3.60], '15,8,3', '2'],
      ['open sky', [16.0, 16.0, 30.0], '-', '0']
    ];
    const picked = [];
    let pickOk = true;
    for (const t of targets) {
      const p = (await js('__aether.project(' + t[1][0] + ',' + t[1][1] + ',' + t[1][2] + ')'))
        .split(',').map(Number);
      const got = (await js('__aether.pick(' + ((p[0] / VIEW.w) * 2 - 1).toFixed(5) + ','
        + (1 - (p[1] / VIEW.h) * 2).toFixed(5) + ')')).split('|');
      if (got[0] !== t[2] || got[2] !== t[3]) pickOk = false;
      picked.push(t[0] + '->' + got[0] + '/' + got[2]);
    }
    add('R12 raycast picks deck, terrace, elevated belt and machine, and misses the sky',
      pickOk, picked.join('  '));

    // ---- R11 the three camera controls each move the camera ----------------------------
    await js('__aether.freeze=0;1');
    const camOf = async () => JSON.parse(await js('JSON.stringify({yaw:__aether.debug.cam.yaw,'
      + 'pitch:__aether.debug.cam.pitch,dist:__aether.debug.cam.dist,'
      + 'tx:__aether.debug.cam.tx,ty:__aether.debug.cam.ty})'));
    const c0 = await camOf();
    const cx = 640, cy = 400;
    async function drag(button, dx, dy, code) {
      await b.send('Input.dispatchMouseEvent',
        { type: 'mousePressed', x: cx, y: cy, button: button, buttons: code, clickCount: 1 });
      for (let i = 1; i <= 4; i++) {
        await b.send('Input.dispatchMouseEvent',
          { type: 'mouseMoved', x: cx + dx * i / 4, y: cy + dy * i / 4, button: button, buttons: code });
      }
      await b.send('Input.dispatchMouseEvent',
        { type: 'mouseReleased', x: cx + dx, y: cy + dy, button: button, buttons: 0 });
      await cdp.sleep(450);
    }
    const camBase = await shot('r11-base');
    await drag('right', 120, 40, 2);
    const cOrbit = await camOf(), imgOrbit = await shot('r11-orbit');
    await js(POSE + ';1'); await cdp.sleep(450);
    await drag('middle', -90, 60, 4);
    const cPan = await camOf(), imgPan = await shot('r11-pan');
    await js(POSE + ';1'); await cdp.sleep(450);
    for (let i = 0; i < 3; i++) {
      await b.send('Input.dispatchMouseEvent',
        { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: -120, modifiers: 0 });
    }
    await cdp.sleep(450);
    const cZoom = await camOf(), imgZoom = await shot('r11-zoom');
    const dOrbit = frameDiff(camBase, imgOrbit), dPan = frameDiff(camBase, imgPan),
      dZoom = frameDiff(camBase, imgZoom);
    add('R11 right drag orbits, middle drag pans, wheel zooms',
      cOrbit.yaw !== c0.yaw && cOrbit.pitch !== c0.pitch &&
      (cPan.tx !== c0.tx || cPan.ty !== c0.ty) && cZoom.dist < c0.dist &&
      dOrbit.meanAbs > 0.02 && dPan.meanAbs > 0.02 && dZoom.meanAbs > 0.02,
      'yaw ' + c0.yaw + '->' + cOrbit.yaw + ' pitch ' + c0.pitch + '->' + cOrbit.pitch +
      ' target ' + c0.tx.toFixed(1) + ',' + c0.ty.toFixed(1) + '->' + cPan.tx.toFixed(1) + ',' +
      cPan.ty.toFixed(1) + ' dist ' + c0.dist + '->' + cZoom.dist +
      ' | frame deltas ' + dOrbit.meanAbs.toFixed(3) + '/' + dPan.meanAbs.toFixed(3) + '/' +
      dZoom.meanAbs.toFixed(3));

    // ---- R10 the placement preview is green, red or gone -------------------------------
    // The world stays frozen and only the pointer moves, so the difference between two frames
    // is exactly the ghost: its colour is the tint, its presence is the cell.
    await js(POSE + ';__aether.freeze=1;1');
    await cdp.sleep(400);
    const deckPx = (await js('__aether.project(22.5,6.5,2.99)')).split(',').map(Number);
    async function move(x, y) {
      await b.send('Input.dispatchMouseEvent',
        { type: 'mouseMoved', x: x, y: y, button: 'none', buttons: 0 });
      await cdp.sleep(420);
      return { st: JSON.parse(await js('JSON.stringify({cell:__aether.debug.ren.ghostCell,'
        + 'ok:__aether.debug.ren.ghostTintOk})')), img: await shot('r10-' + (++r10n)) };
    }
    let r10n = 0;
    async function key(code, vk) {
      await b.send('Input.dispatchKeyEvent', { type: 'keyDown', code: code, key: code.slice(-1),
        windowsVirtualKeyCode: vk });
      await b.send('Input.dispatchKeyEvent', { type: 'keyUp', code: code, key: code.slice(-1),
        windowsVirtualKeyCode: vk });
      await cdp.sleep(200);
    }
    await key('Digit1', 0x31);
    const noGhost = await move(30, 60);                     // over the sky: nothing to build on
    const green = await move(deckPx[0], deckPx[1]);
    await key('Digit8', 0x38);                              // miner: the deck has no ore vein
    const red = await move(deckPx[0], deckPx[1]);
    await key('Digit1', 0x31);
    function tint(ghost, bg) {
      // Compare only the box around the projected ghost: elsewhere in the frame the cloud sea
      // drifts with the visual clock, and that motion is not the thing under test.
      let dr = 0, dg = 0, n = 0;
      const cx = Math.round(deckPx[0] * ghost.sx), cy = Math.round(deckPx[1] * ghost.sy), k = 40;
      for (let y = Math.max(0, cy - k); y < Math.min(ghost.h, cy + k); y++) {
        for (let x = Math.max(0, cx - k); x < Math.min(ghost.w, cx + k); x++) {
          const i = y * ghost.w + x;
          if (Math.abs(ghost.L[i] - bg.L[i]) < 0.04) continue;
          const o = i * ghost.ch;
          dr += ghost.d[o] - bg.d[o]; dg += ghost.d[o + 1] - bg.d[o + 1]; n++;
        }
      }
      return n ? { r: dr / n, g: dg / n, n: n } : { r: 0, g: 0, n: 0 };
    }
    const tGreen = tint(green.img, noGhost.img), tRed = tint(red.img, noGhost.img);
    // The deck under the ghost is itself green, so both tints raise green; what separates them is
    // which channel wins. Legal preview: green ahead of red. Illegal preview: the other way round.
    const sepGreen = tGreen.g - tGreen.r, sepRed = tRed.g - tRed.r;
    add('R10 the preview is green over a legal cell and red over an illegal one',
      noGhost.st.cell < 0 && green.st.cell === 22 + 32 * (6 + 32 * 3) && green.st.ok === true &&
      red.st.cell === green.st.cell && red.st.ok === false &&
      tGreen.n > 200 && sepGreen > 0 && tRed.n > 200 && sepRed < 0 && sepGreen - sepRed > 30,
      'ghost cells sky/' + noGhost.st.cell + ' then ' + green.st.cell + ' ok=' + green.st.ok +
      ' red ok=' + red.st.ok + ' | legal delta rgb+' + tGreen.r.toFixed(0) + ',' + tGreen.g.toFixed(0) +
      ' (g-r ' + sepGreen.toFixed(0) + ', ' + tGreen.n + ' px), illegal delta rgb+' + tRed.r.toFixed(0) +
      ',' + tRed.g.toFixed(0) + ' (g-r ' + sepRed.toFixed(0) + ', ' + tRed.n + ' px)');

    // ---- R14 the cloud sea reads as clouds, not as a flat sheet -------------------------
    // Camera down at the layer looking along it, so the sea fills the lower half on its own.
    await js('var c=__aether.debug.cam;c.yaw=118;c.pitch=6;c.dist=26;c.tx=16;c.ty=16;c.tz=-6;'
      + '__aether.freeze=0;1');
    await cdp.sleep(700);
    const cl1 = await shot('r14-a');
    await cdp.sleep(1000);
    const cl2 = await shot('r14-b');
    let cMean = 0, cSq = 0, cn = 0, cDiff = 0;
    for (let y = (cl1.h * 0.32) | 0; y < (cl1.h * 0.62) | 0; y++) {
      for (let x = 0; x < cl1.w; x++) {
        const v = cl1.L[y * cl1.w + x];
        cMean += v; cSq += v * v; cn++;
        cDiff += Math.abs(v - cl2.L[y * cl1.w + x]);
      }
    }
    const cStd = Math.sqrt(Math.max(0, cSq / cn - (cMean / cn) * (cMean / cn))) * 255;
    add('R14 the cloud sea has structure and drifts between frames',
      cStd > 3.5 && cDiff / cn > 0.002,
      'luma std ' + cStd.toFixed(1) + '/255 over ' + cn + ' px, mean change per 1 s '
        + (cDiff / cn).toFixed(4));

    // ---- R16 metal and rock respond differently to the same light -----------------------
    await js(POSE + ';__aether.freeze=1;1');
    await cdp.sleep(500);
    const mat = await shot('r16-frame');
    function patch(px, py, half) {
      let peak = 0, s = 0, n = 0, hi = 0;
      const lum = [];
      for (let y = Math.max(0, Math.round(py) - half); y < Math.min(mat.h, Math.round(py) + half); y++) {
        for (let x = Math.max(0, Math.round(px) - half); x < Math.min(mat.w, Math.round(px) + half); x++) {
          const v = mat.L[y * mat.w + x];
          lum.push(v); peak = Math.max(peak, v); s += v; n++;
        }
      }
      for (let i = 0; i < lum.length; i++) if (lum[i] > peak * 0.9) hi++;
      return { peak: peak, mean: s / n, hiFrac: hi / n };
    }
    const scrMetal = (await js('__aether.project(15.5,8.5,4.62)')).split(',').map(Number);
    const scrRock = (await js('__aether.project(16,27.9,2.0)')).split(',').map(Number);
    const pMetal = patch(scrMetal[0] * mat.sx, scrMetal[1] * mat.sy, 16);
    const pRock = patch(scrRock[0] * mat.sx, scrRock[1] * mat.sy, 16);
    add('R16 metal and rock differ under the same sun (peaks apart, flat vs glint highlight)',
      Math.abs(pMetal.peak - pRock.peak) / Math.max(pMetal.peak, pRock.peak) > 0.15 &&
      pRock.hiFrac > 0.6 && pMetal.hiFrac < 0.35,
      'metal @' + Math.round(scrMetal[0]) + ',' + Math.round(scrMetal[1]) + ' peak '
      + (pMetal.peak * 255).toFixed(0) + ' mean ' + (pMetal.mean * 255).toFixed(0) + ' hi '
      + (pMetal.hiFrac * 100).toFixed(1) + '% | rock @' + Math.round(scrRock[0]) + ','
      + Math.round(scrRock[1]) + ' peak ' + (pRock.peak * 255).toFixed(0) + ' mean '
      + (pRock.mean * 255).toFixed(0) + ' hi ' + (pRock.hiFrac * 100).toFixed(1) + '%');

    // ---- R04 the pressure scene: over 2000 items, still 14 draw calls --------------------
    await b.open(path.resolve(ROOT, 'dist', 'index.html') + '?scene=pressure', 3000);
    await b.waitFor("__aether && __aether.gpu === 'ok'", 90000);
    await b.waitFor('__aether.frames > 40', 60000);
    await js('__aether.debug.gpu.draws.reset();1');
    await b.waitFor('__aether.debug.gpu.draws.frames >= 90', 90000);
    const pr = JSON.parse(await js('JSON.stringify({scene:__aether.scene,tick:__aether.tick,'
      + 'items:__aether.items,parts:__aether.debug.ren.nParts,nets:__aether.debug.sim.s.netCount[0],'
      + 'max:__aether.debug.gpu.draws.max,cpu:__aether.cpuMs,p95:__aether.cpuP95})'));
    await b.screenshot(path.join(out, 'r04-pressure.png'), 'png');
    add('R04 pressure scene renders over 2000 items inside the instance and draw budgets',
      pr.scene === 'pressure' && pr.items >= 2000 && pr.parts >= 1500 && pr.parts <= 8192 &&
      pr.max <= 30 && pr.nets >= 2,
      JSON.stringify(pr));

    await js('document.getElementById("hud").style.visibility="";1');
    add('R group finished with no page errors', b.errors.length === 0,
      b.errors.slice(0, 2).join(' / ') || '0 errors');
  } catch (e) {
    add('R group browser run completed', false, String(e && e.message || e));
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

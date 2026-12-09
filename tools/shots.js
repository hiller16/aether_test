'use strict';
// Interface review shots (M6). Opens the delivered file at 1280x800 - the size the interface
// problems were reported on - and writes two JPEGs plus a dump of the numbers behind them:
//
//   node tools/shots.js                level 1 at boot, then level 3 after a load
//   node tools/shots.js --level 2      only that level
//
// The screenshots go to _shots/ (never committed); they are kept under 960 px wide so reading
// one back into a conversation stays cheap (.clinerules 20-看圖).
const path = require('path');
const fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
const cdp = require(path.join(ROOT, 'tools', 'cdp.js'));
const OUT = path.join(ROOT, '_shots');
const VIEW = { w: 1280, h: 800 };

// Everything the interface review needs in one round trip: the texts the user reads, and the
// boxes they sit in (so an overlap is a number rather than an opinion).
const DUMP = '(function(){'
  + 'var g=function(s){var e=document.querySelector(s);if(!e)return null;'
  + 'var r=e.getBoundingClientRect();'
  + 'return {x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),'
  + 'h:Math.round(r.height),bottom:Math.round(r.bottom),text:(e.textContent||"").slice(0,40)};};'
  + 'var btns=[].slice.call(document.querySelectorAll("#hud .btn")).map(function(e){'
  + 'var n=e.querySelector(".n");'
  + 'return {name:n.textContent,scroll:n.scrollWidth,box:n.clientWidth,'
  + 'clipped:n.scrollWidth>n.clientWidth+1};});'
  + 'var clipped=btns.filter(function(b){return b.clipped;}).map(function(b){return b.name;});'
  + 'var goal=g("#hud .pan.left"),build=g("#hud .build"),sel=g("#hud .sel");'
  + 'var overlap=goal&&build?Math.max(0,Math.min(goal.bottom,build.y)-Math.max(goal.y,build.y)):0;'
  + 'var st=document.getElementById("boot");'
  + 'return JSON.stringify({version:__aether.version,scene:__aether.scene,level:__aether.level,'
  + 'status:(st.textContent||"").split("\\n")[0],goal:goal,build:build,sel:sel,'
  + 'overlapPx:overlap,buttons:btns.length,clipped:clipped});})()';

async function shoot(b, file) {
  await b.screenshot(path.join(OUT, file), 'jpeg');
  return file;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const only = process.argv.indexOf('--level');
  const want = only >= 0 ? [Number(process.argv[only + 1])] : [1, 3];
  // dsf 0.75 keeps the CSS layout at 1280x800 (the size the problems were reported on) while the
  // image itself comes out at 960x600, which is what .clinerules 20-看圖 allows reading back.
  const b = await cdp.launch({ width: VIEW.w, height: VIEW.h, dsf: 0.75, budgetMs: 200000,
    budgetLabel: 'interface shots' });
  const shots = [];
  try {
    await b.open(path.resolve(ROOT, 'dist', 'index.html') + '?level=' + want[0], 2500);
    await b.waitFor("__aether && __aether.gpu === 'ok'", 40000);
    for (let i = 0; i < want.length; i++) {
      const n = want[i];
      if (i > 0) {
        await b.eval('__aether.loadLevel(' + n + ');1');
        await cdp.sleep(1200);
      }
      // the start menu is part of the interface, but a review shot of the level is not
      await b.eval('__aether.menu ? __aether.menu.close() : 1');
      await cdp.sleep(500);
      const info = JSON.parse(await b.eval(DUMP));
      const file = 'm6-l' + n + '.jpg';
      await shoot(b, file);
      shots.push(file);
      console.log('level ' + n + ': ' + JSON.stringify(info, null, 1));
    }
    console.log('errors: ' + (b.errors.length ? b.errors.slice(0, 3).join(' / ') : 'none'));
    console.log('shots: ' + shots.map((f) => path.join(OUT, f)).join(' '));
  } catch (e) {
    console.log('CRASH ' + (e && e.message));
    process.exitCode = 1;
  }
  await b.close();
})();
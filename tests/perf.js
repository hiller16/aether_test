'use strict';
// The P group of M6 (docs/acceptance.md P01..P08): frame time measured on the real GPU.
//
//   node tests/perf.js                        P01..P05 + P07 + P08: warm-up 30 s, then 3 x 60 s
//   node tests/perf.js --vsync                P06: the same windows with vsync and frame limiting on
//   node tests/perf.js --runs=1 --seconds=8   short plumbing check (not a measurement)
//
// Chrome runs with --disable-gpu-vsync --disable-frame-rate-limit, so every frame is drawn as fast
// as the GPU allows (plan 12.3). One window writes _perf/runN.csv:
//   frame,cpuMs,gpuMs,gapMs   plus one "# sample" line per 5 s with the world content (P07) and
// the tick clock (P08). Percentiles are computed per run, the verdict takes the median of the runs.
// The measurement must not share the machine with anything else: npm test does NOT run this file.
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const cdp = require(path.join(ROOT, 'tools', 'cdp.js'));

const WARM_S = 30;                      // discarded: shaders, caches, the packed belts
const PAGE = 'file:///' + path.resolve(ROOT, 'dist', 'index.html').replace(/\\/g, '/') +
  '?scene=pressure&ts=1';

// Everything the window has to report, read in one round trip so the frame loop is not watched
// through a dozen small evals. Percentiles are nearest-rank over the frames of this window.
const STATS = ['(function(){var p=__aether.debug.gpu.perf,n=p.n;',
  'if(n>p.cap)n=p.cap;var m=[],c=[];',
  'for(var i=0;i<n;i++){var g=p.gpu[i];m.push(g>p.cpu[i]?g:p.cpu[i]);c.push(p.cpu[i]);}',
  'function q(a,f){var s=a.slice().sort(function(x,y){return x-y;});',
  'var md=s[Math.ceil(0.50*s.length)-1],d=0;',
  'for(var k=0;k<s.length;k++)if(s[k]>2.5*md)d++;',
  'return {avg:s.reduce(function(x,y){return x+y;},0)/s.length,d25:d/s.length,',
  'p50:md,p95:s[Math.ceil(0.95*s.length)-1],',
  'p99:s[Math.ceil(0.99*s.length)-1],p999:s[Math.ceil(0.999*s.length)-1],',
  'p100:s[s.length-1]};}',
  'return JSON.stringify({n:n,wrapped:p.wrapped,max:q(m,0),cpu:q(c,0),',
  'gaps:(function(){var a=[];for(var j=0;j<n;j++)a.push(p.gap[j]);return q(a,0);})()});})()'].join('');

function med(a) { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; }
function pct(a, f) { const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(f * s.length) - 1)]; }

async function run(add, opts) {
  const o = opts || {};
  const out = o.out || path.join(ROOT, '_perf');
  const runs = o.runs || 3, seconds = o.seconds || 60, vsync = !!o.vsync;
  fs.mkdirSync(out, { recursive: true });
  const flags = vsync ? ['--enable-unsafe-webgpu']
    : ['--enable-unsafe-webgpu', '--disable-gpu-vsync', '--disable-frame-rate-limit'];
  const b = await cdp.launch({
    width: 1920, height: 1200, flags: flags,
    budgetMs: 120000 + runs * (WARM_S + seconds + 25) * 1000,
    budgetLabel: vsync ? 'perf P06' : 'perf P group'
  });
  const js = (s) => b.eval(s);
  try {
    await b.open(PAGE, 4000);
    await b.waitFor("__aether && __aether.gpu === 'ok'", 90000);
    await b.waitFor('__aether.tick > 3300 && __aether.frames > 120', 150000);
    const caps = JSON.parse(await js('JSON.stringify({ts: !!__aether.debug.gpu.ts,'
      + 'inside: __aether.debug.gpu.device.features.has('
      + "'chromium-experimental-timestamp-query-inside-passes')})"));

    const per = [], samples = [], clocks = [];
    for (let run = 1; run <= runs; run++) {
      // The warm-up window runs the same world at the same speed, then everything is reset so
      // the measured window contains nothing but measured frames.
      await js('__aether.debug.gpu.perf.reset();'
        + 'var t=__aether.debug.gpu.ts; if(t){t.read=0;t.issued=0;t.skipped=0;t.maps=0;t.mapsFailed=0;}'
        + 'window.__sm={rows:[],t0:performance.now(),t1:__aether.tick,d1:(__aether.debug.clock||0)};1');
      const sm = ['var s=window.__sm;var st=__aether.debug.sim.s,pipes=0;',
        'for(var i=0;i<st.listCount[1];i++)if((st.cellKind[st.listFluid[i]]&15)===AF.DEFS.K.PIPE)pipes++;',
        's.rows.push([Math.round((performance.now()-s.t0)/1000),__aether.items,pipes,st.listCount[2],',
        '__aether.debug.ren.bloomOn,__aether.debug.ren.shadowOn,__aether.debug.ren.hazeOn,__aether.tick,0]);'].join('');
      const wall0 = Date.now();
      while (Date.now() - wall0 < WARM_S * 1000) { await cdp.sleep(2000); await js(sm); }
      await js('__aether.debug.gpu.perf.reset();var t=__aether.debug.gpu.ts;'
        + 'if(t){t.read=0;t.issued=0;t.skipped=0;}window.__sm={rows:[],t0:performance.now()};1');
      const clk0 = JSON.parse(await js('JSON.stringify([__aether.tick,'
        + '__aether.clock ? __aether.clock().dropped : 0])'));
      const w0 = Date.now();
      while (Date.now() - w0 < seconds * 1000) { await cdp.sleep(2500); await js(sm); }
      const wall = (Date.now() - w0) / 1000;
      const clk1 = JSON.parse(await js('JSON.stringify([__aether.tick,'
        + '__aether.clock ? __aether.clock().dropped : 0])'));
      const st = JSON.parse(await js(STATS));
      const t = JSON.parse(await js('JSON.stringify((function(){var t=__aether.debug.gpu.ts;'
        + 'if(!t)return {on:0};return {on:1,issued:t.issued,read:t.read,skipped:t.skipped,'
        + 'maps:t.maps,failed:t.mapsFailed,max:t.max};})())'));
      const cl = JSON.parse(await js('JSON.stringify(window.__sm.rows)'));
      per.push({ st, t }); samples.push(cl);
      clocks.push({ ticks: clk1[0] - clk0[0], dropped: clk1[1] - clk0[1], wall });
      // csv: raw frames first, then one # comment per 5 s sample (items, pipes, machines, post)
      const raw = JSON.parse(await js(['(function(){var p=__aether.debug.gpu.perf;',
        'var o=[];for(var i=0;i<p.n&&i<p.cap;i++)o.push([i,+p.cpu[i].toFixed(3),',
        '+p.gpu[i].toFixed(3),+p.gap[i].toFixed(3)]);return JSON.stringify(o);})()'].join('')));
      const lines = ['frame,cpuMs,gpuMs,gapMs'];
      for (const r of raw) lines.push(r.join(','));
      for (const s of cl[0]) {
        lines.push('# sample t=' + s[0] + 's items=' + s[1] + ' pipes=' + s[2] +
          ' machines=' + s[3] + ' post=' + (s[4] && s[5] && s[6] ? 'on' : 'OFF') + ' tick=' + s[7]);
      }
      fs.writeFileSync(path.join(out, 'run' + run + '.csv'), lines.join('\n') + '\n');
      if (!o.quiet) {
        console.log('run ' + run + ': ' + st.n + ' frames in ' + wall.toFixed(1) + ' s (' +
          (st.n / wall).toFixed(0) + ' fps), max p50 ' + st.max.p50.toFixed(2) +
          ' p99 ' + st.max.p99.toFixed(2) + ' p99.9 ' + st.max.p999.toFixed(2) +
          ' p100 ' + st.max.p100.toFixed(2) + ' ms, ts read ' + (t.on ? t.read + '/' + t.issued : 'off'));
      }
    }
    // tick clock across all measured windows (P08): ticks and drops between two reads, over the
    // wall clock of the window itself
    let ticks = 0, dropped = 0, secs = 0;
    for (const c of clocks) { ticks += c.ticks; dropped += c.dropped; secs += c.wall; }
    const tps = secs > 0 ? ticks / secs : 0;
    const dropFrac = ticks + dropped > 0 ? dropped / (ticks + dropped) : 1;

    // ---- verdicts ----------------------------------------------------------------
    const worst = { items: 1e9, pipes: 1e9, machines: 1e9, post: 1 };
    for (const rows of samples) for (const s of rows) {
      worst.items = Math.min(worst.items, s[1]);
      worst.pipes = Math.min(worst.pipes, s[2]);
      worst.machines = Math.min(worst.machines, s[3]);
      worst.post = worst.post && s[4] && s[5] && s[6];
    }
    if (!vsync) {
      // read is clamped: a stamp issued before the window reset can still land inside it
      const readRate = per.length && per[0].t.on
        ? Math.min(1, per.reduce((a, p) => a + p.t.read, 0) /
            Math.max(1, per.reduce((a, p) => a + p.t.issued, 0)))
        : 0;
      add('P01 GPU timestamps are read back on ≥ 95% of the stamped frames',
        !!caps.ts && caps.inside && per.length > 0 && per[0].t.on === 1 && readRate >= 0.95,
        caps.ts ? (readRate * 100).toFixed(1) + '% read back (' +
          per.map((p) => p.t.read + '/' + p.t.issued).join(', ') + ', ' +
          per.reduce((a, p) => a + p.t.skipped, 0) + ' frames drawn without a stamp, ' +
          per.reduce((a, p) => a + p.t.failed, 0) + ' maps failed)'
          : 'no timestamp query set (adapter lacks the feature)');
      add('P02 ' + runs + ' x ' + seconds + ' s windows finished with a csv each',
        per.length === runs && per.every((p) => p.st.n > seconds * 10),
        per.map((p, i) => 'run' + (i + 1) + '=' + p.st.n + (p.st.wrapped ? '!' : '')).join(' ') +
        ' frames, csv in _perf/runN.csv (! = ring wrapped)');
      const p50 = med(per.map((p) => p.st.max.p50));
      const p99 = med(per.map((p) => p.st.max.p99));
      const p999 = med(per.map((p) => p.st.max.p999));
      add('P03 p50 of max(CPU,GPU) ≤ 11 ms (median of ' + runs + ' runs)', p50 <= 11,
        p50.toFixed(2) + ' ms, per run ' + per.map((p) => p.st.max.p50.toFixed(2)).join(' / '));
      add('P04 p99 of max(CPU,GPU) ≤ 16 ms (median of ' + runs + ' runs)', p99 <= 16,
        p99.toFixed(2) + ' ms, per run ' + per.map((p) => p.st.max.p99.toFixed(2)).join(' / ') +
        ', cpu p99 ' + per.map((p) => p.st.cpu.p99.toFixed(2)).join(' / '));
      add('P05 p99.9 of max(CPU,GPU) ≤ 30 ms (median of ' + runs + ' runs)', p999 <= 30,
        p999.toFixed(2) + ' ms, worst single frame p100 ' +
        Math.max(...per.map((p) => p.st.max.p100)).toFixed(2) + ', per run ' +
        per.map((p) => p.st.max.p999.toFixed(2)).join(' / '));
      add('P07 every 5 s sample stays above the content thresholds',
        worst.items >= 2000 && worst.pipes >= 300 && worst.machines >= 140 && worst.post === 1,
        'worst sample: items ' + worst.items + ', pipe cells ' + worst.pipes +
        ', machines ' + worst.machines + ', post chain ' + (worst.post ? 'all on' : 'OFF'));
      add('P08 the world keeps 29.5 ticks/s with less than 1% dropped',
        tps >= 29.5 && dropFrac < 0.01,
        tps.toFixed(2) + ' ticks/s over ' + secs.toFixed(0) + ' s, ' + dropped +
        ' ticks dropped (' + (dropFrac * 100).toFixed(2) + '%)');
    } else {
      const gaps = per.map((p) => p.st.gaps);
      const refresh = med(gaps.map((g) => g.p50));
      const worstDrop = Math.max(...gaps.map((g) => g.d25));
      const worstP99 = Math.max(...gaps.map((g) => g.p99));
      add('P06 with vsync on the pacing holds: < 0.5% drops, p99 ≤ 1.5x the period',
        per.length === runs && refresh > 0 && worstDrop < 0.005 && worstP99 <= 1.5 * refresh,
        runs + ' windows at ' + refresh.toFixed(2) + ' ms (' + (1000 / refresh).toFixed(0) +
        ' Hz), worst drop share ' + (worstDrop * 100).toFixed(3) + '% (> 2.5x the median), ' +
        'worst p99 ' + worstP99.toFixed(2) + ' ms (ceiling ' + (1.5 * refresh).toFixed(1) +
        ' ms), p100 ' + Math.max(...gaps.map((g) => g.p100)).toFixed(1) + ' ms');
    }
  } finally {
    await b.close();
  }
}

module.exports = { run: run };

if (require.main === module) {
  const argv = process.argv.slice(2);
  // flags arrive as --runs=3, so the argument is matched by prefix rather than by indexOf
  const num = (k, d) => {
    const a = argv.find((s) => s.indexOf(k + '=') === 0);
    return a ? Number(a.split('=')[1]) : d;
  };
  const tests = [];
  const add = (name, ok, diag) => { tests.push({ name, ok: !!ok, diag }); };
  run(add, {
    vsync: argv.indexOf('--vsync') >= 0,
    runs: num('--runs', 3), seconds: num('--seconds', 60)
  }).then(() => {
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

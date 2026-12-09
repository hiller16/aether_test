'use strict';
// Aether Forge acceptance harness. TAP on stdout, exit 1 when anything fails.
//
//   node tests/verify.js              fast: documents, build, delivered file, Node logic
//   node tests/verify.js --full       adds the browser run (headless Chrome, real GPU)
//   node tests/verify.js --perf       adds the 3 x 60 s frame-time measurement
//
// The fast path is what the workspace harness runs on every file change, so it must
// stay well under 30 s: no browser is started unless asked.
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const PLAN = path.join(ROOT, 'docs', 'plans', '01-aether-forge.md');
const ACCEPT = path.join(ROOT, 'docs', 'acceptance.md');
const REVIEW = path.join(ROOT, 'docs', 'reviews', 'selfreview-01.md');

const argv = process.argv.slice(2);
const WANT_BROWSER = argv.includes('--full') || envOn('VERIFY_BROWSER');
const WANT_PERF = argv.includes('--perf') || envOn('VERIFY_PERF');

function envOn(n) { return process.env[n] === '1' || process.env[n] === 'true'; }

const tests = [];
const add = (name, ok, diag) => { tests.push({ name: name, ok: !!ok, diag: diag || '' }); };
const bytesOf = (s) => Number(String(s).replace(/[,\s]/g, ''));

// The text between a "## n." heading and the next heading of the same or higher level.
function section(text, heading) {
  const start = text.search(heading);
  if (start < 0) return '';
  const rest = text.slice(start + 1);
  const next = rest.search(/^## (?!#)/m);
  return next < 0 ? rest : rest.slice(0, next);
}

// Rows of a markdown table as arrays of trimmed cells; only pipe lines count.
function tableRows(text, headerFirstCell) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim()[0] !== '|') continue;
    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(s => s.trim());
    if (cells[0] === headerFirstCell || /^-{2,}$/.test(cells[0])) continue;
    rows.push(cells);
  }
  return rows;
}

// ---------- documents exist and carry the sections the spec asks for ----------
function docChecks(plan, accept, review) {
  const need = [
    [/^## 5\. SoA/m, 'SoA memory table'],
    [/^## 8\. WebGPU pipeline/m, 'WebGPU pipeline'],
    [/^## 9\. Raycast/m, 'raycast algorithm'],
    [/^## 6\. Logistics/m, 'logistics design'],
    [/^## 12\. Level design/m, 'level numbers'],
    [/^## 15\. Milestones/m, 'milestones']
  ];
  for (const [re, label] of need) {
    add('plan has the ' + label + ' section', re.test(plan), 'docs/plans/01-aether-forge.md');
  }
  add('plan states the rewind window (900 ticks)', /900/.test(plan) && /REWIND|rewind/i.test(plan));
  add('plan states the 2000 item pressure scenario', /2[,，]?000/.test(plan));

  const groups = ['A', 'W', 'R', 'G', 'Z', 'P', 'S', 'K'];
  for (const g of groups) {
    const n = (accept.match(new RegExp('^\\|\\s*' + g + '\\d\\d\\s*\\|', 'gm')) || []).length;
    add('acceptance has group ' + g + ' items', n >= 3, n + ' rows');
  }
  let accRows = 0, accBad = 0;
  for (const line of accept.split(/\r?\n/)) {
    if (!/^\|\s*[AWRGZPSK]\d\d\s*\|/.test(line)) continue;
    accRows++;
    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
    if (cells.length !== 5 || !cells[2].includes('node ') || !cells[4].trim()) accBad++;
  }
  add('acceptance rows all carry a command and a threshold', accRows >= 40 && accBad === 0,
    accRows + ' rows, malformed=' + accBad);

  const findings = (review.match(/^\|\s*F\d+\s*\|/gm) || []).length;
  add('self-review lists at least 12 findings', findings >= 12, findings + ' findings');
}

// The version string in the delivered file is the milestone the project is working on, taken from
// the newest docs/plans/0N-mK-*.md. It sat at 0.0.0-m2 for four milestones, which is what M6 was
// asked to fix, so the two are now checked against each other.
function versionChecks(ns, planFiles) {
  const declared = /AF\.VERSION = '(\d+\.\d+\.\d+)-m(\d+)'/.exec(ns);
  let newest = 0, from = '';
  for (const f of planFiles) {
    const m = /-m(\d+)-/.exec(f);
    if (m && Number(m[1]) > newest) { newest = Number(m[1]); from = f; }
  }
  add('the version string follows the milestone',
    !!declared && Number(declared[2]) === newest && newest > 0,
    declared ? declared[1] + '-m' + declared[2] + ' vs ' + from + ' (m' + newest + ')'
      : 'no AF VERSION x.y.z-mN in src/ns.js');
}

// ---------- the SoA table in the plan is the table in src/layout.js ----------
function layoutChecks(plan, L) {
  const rows = tableRows(section(plan, /^## 5\. SoA/m), 'array').filter(r => r[4]);
  const byName = {};
  for (const a of L.arrays) byName[a.name] = a;
  let seen = 0, bad = [];
  for (const r of rows) {
    const [name, type, len, bytes, group] = r;
    if (name === '_subtotal_') {
      const want = L.totals[group];
      if (want !== bytesOf(bytes)) bad.push('subtotal ' + group + ' doc=' + bytes + ' code=' + want);
      continue;
    }
    if (name === 'TOTAL') {
      if (L.total !== bytesOf(bytes)) bad.push('TOTAL doc=' + bytes + ' code=' + L.total);
      continue;
    }
    const a = byName[name];
    if (!a) { bad.push('unknown array ' + name); continue; }
    seen++;
    if (a.type !== type) bad.push(name + ' type doc=' + type + ' code=' + a.type);
    if (a.len !== bytesOf(len)) bad.push(name + ' len doc=' + len + ' code=' + a.len);
    if (a.bytes !== bytesOf(bytes)) bad.push(name + ' bytes doc=' + bytes + ' code=' + a.bytes);
    if (a.group !== group) bad.push(name + ' group doc=' + group + ' code=' + a.group);
  }
  add('SoA table: every array in src/layout.js is documented', seen === L.arrays.length,
    seen + ' of ' + L.arrays.length + ' arrays');
  add('SoA table matches src/layout.js cell by cell', bad.length === 0, bad.slice(0, 6).join('; '));
  add('SoA table total equals the sum of its groups',
    L.totals.state + L.totals.derived + L.totals.history + L.totals.logic +
    L.totals.render + L.totals.boot === L.total,
    'total ' + L.total + ' B = ' + (L.total / 1048576).toFixed(2) + ' MiB');
  add('rewind window is covered by the keyframe ring',
    L.KF_DEPTH * L.KF_INTERVAL >= L.REWIND_TICKS,
    L.KF_DEPTH + ' x ' + L.KF_INTERVAL + ' ticks >= ' + L.REWIND_TICKS);
  add('item capacity covers the pressure scenario', L.NI >= 2000 && L.MAX_RENDER_ITEMS >= 2000,
    'lanes ' + L.NI + ', rendered instances ' + L.MAX_RENDER_ITEMS);
  add('keyframe block is 8-byte aligned for the copy loops', L.KF_BYTES % 8 === 0,
    'KF_BYTES ' + L.KF_BYTES);
}

// ---------- the pipeline table respects the 30 draw call ceiling ----------
function pipelineChecks(plan) {
  const rows = tableRows(section(plan, /^## 8\. WebGPU pipeline/m), '#').filter(r => r.length >= 5);
  let sum = 0, totalRow = null, computes = 0;
  for (const r of rows) {
    const draws = bytesOf(r[4]);
    if (r[1] === 'TOTAL') { totalRow = draws; continue; }
    if (r[2] === 'compute') computes++;
    if (r[2] === 'render' || r[2] === 'compute') sum += draws;
  }
  add('pipeline table sums to its TOTAL row', totalRow === sum,
    'rows ' + sum + ', TOTAL ' + totalRow);
  add('pipeline stays inside the 30 draw call ceiling', sum <= 30 && totalRow !== null,
    totalRow + ' draw calls per frame, ' + computes + ' compute passes');
}

// ---------- the delivered file itself ----------
function deliveryChecks(build) {
  add('build produces dist/index.html', fs.existsSync(path.join(ROOT, 'dist', 'index.html')),
    'raw ' + build.raw + ' B, gzip ' + build.gz + ' B');
  add('assembled script parses', build.syntax.ok,
    build.syntax.ok ? 'node --check clean' : build.syntax.message.split('\n')[0]);
  const html = fs.readFileSync(path.join(ROOT, 'dist', 'index.html'), 'utf8');
  add('delivered file is self-contained',
    !/<script[^>]+\bsrc\s*=/i.test(html) && !/<link[\s>]/i.test(html) &&
    !/\bfetch\s*\(/.test(html) && !/url\(\s*['"]?[^)]/i.test(html),
    'no script src / link / fetch / css url()');
  add('delivered file pulls in no third-party engine',
    !/\bthree\b|\bbabylon\b|gl-matrix|jsdelivr|unpkg/i.test(html), 'name scan clean');
  add('delivered file has no TODO or placeholder text',
    !/TODO|FIXME|not implemented/i.test(html), 'marker scan clean');
  add('raw size inside the 1,500,000 B budget', build.raw <= 1500000, build.raw + ' B');
  add('gzip size inside the 450,000 B budget', build.gz <= 450000, build.gz + ' B');
}

// R02 (docs/acceptance.md): the modules are one classic script, so a module that captures another
// namespace into a const at load time must not run before the module that defines it.
function moduleChecks() {
  const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'manifest.json'), 'utf8'));
  const bad = [];
  const defined = {};
  for (const name of man.scripts) {
    const text = fs.readFileSync(path.join(ROOT, 'src', name), 'utf8');
    const own = {};
    for (const token of text.match(/AF\.[A-Z][A-Z0-9_]* =/g) || []) own[token.slice(3, -2)] = name;
    const head = text.split(/\r?\n/).slice(0, 20).join('\n');
    for (const token of head.match(/AF\.[A-Z][A-Z0-9_]*/g) || []) {
      const ns = token.slice(3);
      if (!defined[ns] && !own[ns]) bad.push(name + ' reads AF.' + ns);
    }
    for (const ns of Object.keys(own)) defined[ns] = name;
  }
  add('R02 delivered modules load in dependency order', bad.length === 0,
    bad.length ? bad.join(', ') + ' before it is exported' : man.scripts.length + ' modules, manifest order');
}

// Z01/Z02 (docs/acceptance.md): the tick path is scanned for allocation syntax and then run for
// 10,000 ticks in a child process to see whether the heap actually grows.
function allocChecks() {
  const cp = require('child_process');
  const hot = cp.spawnSync(process.execPath, [path.join(ROOT, 'tools', 'hotscan.js')], { encoding: 'utf8' });
  const hotOut = ((hot.stdout || '') + (hot.stderr || '')).trim();
  const hits = /(\d+) hit\(s\)/.exec(hotOut);
  add('Z01 the hot region scan finds no allocation',
    hot.status === 0 && !!hits && hits[1] === '0',
    hits ? hits[1] + ' hit(s), exit ' + hot.status : hotOut.split('\n').slice(0, 3).join(' / '));

  const alloc = cp.spawnSync(process.execPath, [path.join(ROOT, 'tests', 'alloc.js')], { encoding: 'utf8' });
  const aOut = ((alloc.stdout || '') + (alloc.stderr || '')).trim();
  const growth = /growth over \d+ ticks = (-?\d+) B/.exec(aOut);
  add('Z02 10000 ticks grow the Node heap by less than 256 KB',
    alloc.status === 0 && !!growth && Number(growth[1]) < 262144,
    growth ? growth[1] + ' B (limit 262144)' : aOut.split('\n').slice(0, 3).join(' / '));
}

(async () => {
  require('../src/ns.js');            // defines globalThis.AF for every module below
  const L = require('../src/layout.js');
  const plan = fs.existsSync(PLAN) ? fs.readFileSync(PLAN, 'utf8') : '';
  const accept = fs.existsSync(ACCEPT) ? fs.readFileSync(ACCEPT, 'utf8') : '';
  const review = fs.existsSync(REVIEW) ? fs.readFileSync(REVIEW, 'utf8') : '';

  docChecks(plan, accept, review);
  versionChecks(fs.readFileSync(path.join(ROOT, 'src', 'ns.js'), 'utf8'),
    fs.readdirSync(path.join(ROOT, 'docs', 'plans')));
  layoutChecks(plan, L);
  pipelineChecks(plan);

  const build = require('../tools/build.js').build();
  deliveryChecks(build);
  moduleChecks();
  allocChecks();

  if (fs.existsSync(path.join(ROOT, 'tests', 'logic.js'))) {
    require('./logic.js').run(add);
  }
  if (fs.existsSync(path.join(ROOT, 'tests', 'levels.js'))) {
    require('./levels.js').run(add);
  }
  if (fs.existsSync(path.join(ROOT, 'tests', 'script.js'))) {
    require('./script.js').run(add);
  }
  if (WANT_BROWSER && fs.existsSync(path.join(ROOT, 'tests', 'browser.js'))) {
    await require('./browser.js').run(add, { out: path.join(ROOT, '_test') });
  }
  if (WANT_BROWSER && fs.existsSync(path.join(ROOT, 'tests', 'field.js'))) {
    await require('./field.js').run(add, { out: path.join(ROOT, '_test') });
  }
  if (WANT_BROWSER && fs.existsSync(path.join(ROOT, 'tests', 'rewind.js'))) {
    await require('./rewind.js').run(add, { out: path.join(ROOT, '_test') });
  }
  if (WANT_BROWSER && fs.existsSync(path.join(ROOT, 'tests', 'hud.js'))) {
    await require('./hud.js').run(add, { out: path.join(ROOT, '_test') });
  }
  if (WANT_PERF && fs.existsSync(path.join(ROOT, 'tests', 'perf.js'))) {
    await require('./perf.js').run(add, { out: path.join(ROOT, '_perf') });
  }

  console.log('TAP version 13');
  console.log('1..' + tests.length);
  tests.forEach((t, i) => {
    console.log((t.ok ? 'ok ' : 'not ok ') + (i + 1) + ' - ' + t.name);
    if (t.diag) console.log('  # ' + t.diag);
  });
  const failed = tests.filter(t => !t.ok).length;
  console.log('# ' + (tests.length - failed) + '/' + tests.length + ' passed' +
    (WANT_BROWSER ? ' (with browser)' : ' (fast, no browser)') +
    (WANT_PERF ? ' + perf' : '') + (failed ? '  ' + failed + ' FAILED' : ''));
  process.exitCode = failed ? 1 : 0;
})().catch(e => {
  console.log('TAP version 13');
  console.log('1..1');
  console.log('not ok 1 - aether verification harness could not run');
  console.log('  # ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' / ') : e));
  process.exitCode = 1;
});

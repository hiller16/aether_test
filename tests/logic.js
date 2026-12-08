'use strict';
// Node-only logic assertions (no browser, no GPU).
//
//   node tests/logic.js          run standalone, TAP on stdout
//
// M0 carries the scaffold assertions below (A00x). M1 replaces them with the belt,
// fluid, heat and determinism assertions A01-A26 of docs/acceptance.md.
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

function run(add, L) {
  require(path.join(ROOT, 'src', 'ns.js'));
  L = L || require(path.join(ROOT, 'src', 'layout.js'));

  const store = L.alloc(L);
  let bytes = 0, wrong = [];
  for (const a of L.arrays) {
    const t = store[a.name];
    if (!t) { wrong.push(a.name + ' missing'); continue; }
    if (t.length !== a.len) wrong.push(a.name + ' length ' + t.length + ' != ' + a.len);
    if (t.BYTES_PER_ELEMENT !== a.bytes / a.len) wrong.push(a.name + ' element size');
    if (t[0] !== 0) wrong.push(a.name + ' not zero filled');
    bytes += a.bytes;
  }
  add('SoA arrays allocate with the documented type, length and zero fill',
    wrong.length === 0, wrong.slice(0, 5).join('; ') || (L.arrays.length + ' arrays'));
  add('allocated bytes match the table total', bytes === L.total,
    bytes + ' B of ' + L.total + ' B');
  add('keyframe block holds the whole state plus its meta header',
    L.KF_BYTES - L.KF_META_BYTES === L.stateBytes,
    'KF_BYTES ' + L.KF_BYTES + ' = state ' + L.stateBytes + ' + meta ' + L.KF_META_BYTES);
  add('item lanes fill a belt cell exactly at the minimum spacing',
    Math.abs(L.LANES * L.ITEM_SPACING - 1) < 1e-9,
    L.LANES + ' lanes x ' + L.ITEM_SPACING + ' m = 1 m of belt');
  add('rewind window fits the tick table and the command journal',
    L.TICK_HISTORY > L.REWIND_TICKS && L.CMD_JOURNAL >= L.REWIND_TICKS,
    'ticks ' + L.TICK_HISTORY + ' >= ' + L.REWIND_TICKS + ', commands ' + L.CMD_JOURNAL);
  add('instance stride is a multiple of the 16 byte WebGPU uniform alignment',
    L.INSTANCE_BYTES % 16 === 0, L.INSTANCE_BYTES + ' B per instance');
  add('simulation upload covers fluid, heat and flow for every cell',
    L.SIM_UPLOAD_FLOATS === L.NC * 3, L.SIM_UPLOAD_FLOATS + ' floats = ' +
    (L.SIM_UPLOAD_FLOATS * 4) + ' B per tick');
}

if (require.main === module) {
  const tests = [];
  const add = (name, ok, diag) => { tests.push({ name: name, ok: !!ok, diag: diag || '' }); };
  run(add);
  console.log('TAP version 13');
  console.log('1..' + tests.length);
  tests.forEach((t, i) => {
    console.log((t.ok ? 'ok ' : 'not ok ') + (i + 1) + ' - ' + t.name);
    if (t.diag) console.log('  # ' + t.diag);
  });
  const failed = tests.filter(t => !t.ok).length;
  console.log('# ' + (tests.length - failed) + '/' + tests.length + ' passed' +
    (failed ? '  ' + failed + ' FAILED' : ''));
  process.exitCode = failed ? 1 : 0;
}

module.exports = { run: run };

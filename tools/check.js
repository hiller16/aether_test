'use strict';
// Delivery audit for dist/index.html (spec 0: one self-contained file, no third party).
// usage: node tools/check.js [path/to/index.html]
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const ROOT = path.resolve(__dirname, '..');
const FILE = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, 'dist', 'index.html');
const RAW_BUDGET = 1500000, GZIP_BUDGET = 450000;   // plan 12/S3

const fails = [];
function check(ok, label, detail) {
  console.log((ok ? 'ok   ' : 'FAIL ') + label + (detail ? '  (' + detail + ')' : ''));
  if (!ok) fails.push(label);
}

if (!fs.existsSync(FILE)) {
  console.log('FAIL ' + FILE + ' missing - run node tools/build.js');
  process.exit(1);
}
const src = fs.readFileSync(FILE, 'utf8');

const external = [];
if (/<script[^>]+\bsrc\s*=/i.test(src)) external.push('<script src>');
if (/<link[\s>]/i.test(src)) external.push('<link>');
if (/<img|<video|<audio|<iframe/i.test(src)) external.push('media element');
if (/\bfetch\s*\(/.test(src)) external.push('fetch()');
if (/XMLHttpRequest/.test(src)) external.push('XMLHttpRequest');
if (/^\s*(?:import|export)[\s{*]/m.test(src)) external.push('ES module syntax');
if (/url\(\s*['"]?[^)]/i.test(src)) external.push('css url()');
check(external.length === 0, 'self-contained (no external references)',
  external.length ? external.join(', ') : 'no src/href/fetch/import/url()');

const libs = [];
for (const lib of ['three', 'babylon', 'playcanvas', 'gl-matrix', 'cdn.', 'unpkg', 'jsdelivr']) {
  if (new RegExp(lib.replace('.', '\\.'), 'i').test(src)) libs.push(lib);
}
check(libs.length === 0, 'no third-party engine or CDN reference', libs.length ? libs.join(', ') : 'clean');

const stubs = [];
for (const tag of ['TODO', 'FIXME', 'placeholder', 'not implemented']) {
  if (src.includes(tag)) stubs.push(tag);
}
check(stubs.length === 0, 'no TODO / placeholder markers', stubs.length ? stubs.join(', ') : 'clean');
check(/navigator\.gpu/.test(src), 'uses the native WebGPU API');
check(!/WebGLRenderingContext|getContext\(['"]webgl/.test(src), 'no WebGL fallback code');

const raw = fs.statSync(FILE).size;
const gz = zlib.gzipSync(fs.readFileSync(FILE), { level: 9 }).length;
check(raw <= RAW_BUDGET, 'raw size inside budget', raw + ' B of ' + RAW_BUDGET + ' B');
check(gz <= GZIP_BUDGET, 'gzip size inside budget', gz + ' B of ' + GZIP_BUDGET + ' B');

let minPath = path.join(path.dirname(FILE), 'index.min.html');
if (fs.existsSync(minPath)) {
  const minRaw = fs.statSync(minPath).size;
  const minGz = zlib.gzipSync(fs.readFileSync(minPath), { level: 9 }).length;
  console.log('size: raw ' + raw + ' B | gzip ' + gz + ' B | min ' + minRaw + ' B | min+gzip ' + minGz + ' B');
  check(minRaw < raw, 'minified reference build is smaller', minRaw + ' < ' + raw);
} else {
  console.log('size: raw ' + raw + ' B | gzip ' + gz + ' B (no minified reference build present)');
}

process.exitCode = fails.length ? 1 : 0;

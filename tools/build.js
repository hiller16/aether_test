'use strict';
// Aether Forge build: src/*.js + src/shaders/*.wgsl -> dist/index.html.
// The build itself uses Node built-ins only (fs/path/zlib/child_process/os), as the
// spec demands. esbuild is reached for optionally, purely to produce the reference
// build dist/index.min.html; the delivered file never depends on it.
//
//   node tools/build.js            -> dist/index.html (+ index.min.html when esbuild is there)
//   node tools/build.js --nomin    -> skip the minified reference build
//   node tools/build.js --quiet    -> one summary line
const fs = require('fs'), path = require('path'), zlib = require('zlib'), os = require('os');
const cp = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
const QUIET = process.argv.indexOf('--quiet') >= 0;

function readList(dir, names) {
  // Missing entries are reported, not fatal: the manifest is written ahead of the
  // milestone that creates each module.
  const out = [], missing = [];
  for (const n of names) {
    const p = path.join(dir, n);
    if (fs.existsSync(p)) out.push({ name: n, text: fs.readFileSync(p, 'utf8') });
    else missing.push(n);
  }
  return { items: out, missing: missing };
}

// WGSL is embedded as a template literal so the delivered file stays readable.
function embedShader(text) {
  return text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
}

function assemble() {
  const template = fs.readFileSync(path.join(SRC, MANIFEST.template), 'utf8');
  const js = readList(SRC, MANIFEST.scripts);
  const wg = readList(path.join(SRC, 'shaders'), MANIFEST.shaders);

  // The shaders are plain assignments that run before src/ns.js, so they open the namespace
  // themselves; ns.js then keeps what is already there instead of overwriting it.
  let shaderBlock = 'globalThis.AF = globalThis.AF || { SHADERS: {} };\n';
  for (const s of wg.items) {
    shaderBlock += 'AF.SHADERS["' + s.name.replace(/\.wgsl$/, '') + '"] = `' + embedShader(s.text) + '`;\n';
  }
  let jsBlock = '';
  for (const s of js.items) {
    jsBlock += '/* ---- src/' + s.name + ' ---- */\n' + s.text + '\n';
  }
  // One body string for both builds: shaders first (they are plain assignments), then
  // the modules in manifest order. render() drops it into the template.
  const body = shaderBlock + jsBlock;
  return {
    template: template,
    body: body,
    js: body,
    missing: js.missing.concat(wg.missing.map(n => 'shaders/' + n))
  };
}

// Line endings are normalised to LF so the delivered byte count does not depend on
// how the sources happened to be checked out (git autocrlf) or which editor saved them.
function render(template, body) {
  return template.replace('<!--@WGSL@-->', '').replace('<!--@JS@-->', body).replace(/\r\n/g, '\n');
}

// A generated file must parse before anyone opens it in a browser.
function syntaxCheck(js) {
  const tmp = path.join(os.tmpdir(), 'aether-build-' + process.pid + '.js');
  fs.writeFileSync(tmp, js);
  try {
    cp.execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: (e.stderr ? e.stderr.toString() : String(e)).split('\n').slice(0, 6).join('\n') };
  } finally {
    try { fs.unlinkSync(tmp); } catch (e) { /* temp */ }
  }
}

function minifiedJs(js) {
  try {
    const esbuild = require('esbuild');
    return esbuild.transformSync(js, { loader: 'js', minify: true, target: 'es2022' }).code;
  } catch (e) {
    return null;
  }
}

function build() {
  const a = assemble();
  const chk = syntaxCheck(a.js);
  const html = render(a.template, a.body);
  fs.mkdirSync(DIST, { recursive: true });
  const file = path.join(DIST, 'index.html');
  fs.writeFileSync(file, html);
  const raw = Buffer.byteLength(html);
  const gz = zlib.gzipSync(Buffer.from(html), { level: 9 }).length;

  let min = null;
  if (process.argv.indexOf('--nomin') < 0) {
    const m = minifiedJs(a.body);
    if (m !== null) {
      const minHtml = render(a.template, m);
      fs.writeFileSync(path.join(DIST, 'index.min.html'), minHtml);
      min = {
        raw: Buffer.byteLength(minHtml),
        gz: zlib.gzipSync(Buffer.from(minHtml), { level: 9 }).length,
        differs: minHtml.length < html.length
      };
    }
  }
  return { file: file, raw: raw, gz: gz, min: min, missing: a.missing, syntax: chk };
}

if (require.main === module) {
  const r = build();
  if (!r.syntax.ok) {
    console.log('FAIL syntax of the assembled script:\n' + r.syntax.message);
    process.exitCode = 1;
  } else if (!QUIET) {
    console.log('dist/index.html  raw ' + r.raw + ' B (' + (r.raw / 1024).toFixed(1) + ' KiB)' +
      ' | gzip ' + r.gz + ' B (' + (r.gz / 1024).toFixed(1) + ' KiB)');
    if (r.min) {
      console.log('dist/index.min.html  raw ' + r.min.raw + ' B | gzip ' + r.min.gz + ' B' +
        (r.min.differs ? '' : '  (WARNING: minifier made no difference)'));
    } else {
      console.log('dist/index.min.html  skipped (esbuild unavailable)');
    }
    if (r.missing.length) console.log('not written yet: ' + r.missing.join(', '));
  } else {
    console.log(r.raw + ' ' + r.gz);
  }
}

module.exports = { build: build, ROOT: ROOT, DIST: DIST };

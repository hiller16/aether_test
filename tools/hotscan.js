'use strict';
// Z01: static scan of the per-tick code path.
//
//   node tools/hotscan.js [file ...]
//
// Anything between // HOT-BEGIN and // HOT-END in src/*.js runs 30 times a second, so the
// spec (§1.6) forbids new, object/array literals, callback methods, template strings and
// spread there. This script reports every hit with file:line and exits 1 when there is one.
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');

// Each rule is [label, regex]. Comments and string literals are stripped before matching so
// that prose inside the hot region cannot trip the scan and a quoted key cannot hide a real one.
const RULES = [
  ['new', /\bnew\s+[A-Za-z_$]/],
  ['arrow closure', /=>/],
  ['object/array literal', /[(,=]\s*[\[{]/],
  ['empty literal', /[\[{]\s*[\]}]/],
  ['destructuring', /\b(?:const|let|var)\s*[\[{]/],
  ['callback method', /\.(map|filter|forEach|reduce|some|every|find|findIndex|sort|slice|splice|concat|join|split)\s*\(/],
  ['template string', /`/],
  ['spread', /\.\.\./],
  ['arguments object', /\barguments\b/],
  // a function expression created per call closes over the frame; a top-level declaration does not
  ['function expression', /\bfunction\b/, /^\s*function\b/],
  // any string at all in the tick path allocates; checked against the comment-free but string-keeping text
  ['string literal', /['"]/, null, true]
];

function strip(line) {
  let out = '', inS = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inS) {
      if (ch === '\\') i++;
      else if (ch === inS) inS = 0;
      continue;
    }
    if (ch === '"' || ch === "'") { inS = ch; out += ' '; continue; }
    if (ch === '/' && line[i + 1] === '/') break;
    out += ch;
  }
  return out;
}

// The same pass without dropping the string bodies: any string at all in the tick path means a
// string was built or compared, and §1.6 forbids new strings there too.
function cutComment(line) {
  let out = '', inS = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inS) { out += ch; if (ch === '\\') { out += line[++i]; } else if (ch === inS) inS = 0; continue; }
    if (ch === '"' || ch === "'") { inS = ch; out += ch; continue; }
    if (ch === '/' && line[i + 1] === '/') break;
    out += ch;
  }
  return out;
}

const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => 'src/' + f);

let hits = 0, regions = 0, scanned = 0;
for (const rel of files) {
  const abs = path.isAbsolute(rel) ? rel : path.join(ROOT, rel);
  if (!fs.existsSync(abs)) { console.error('missing ' + rel); process.exitCode = 2; continue; }
  const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
  let open = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/HOT-BEGIN/.test(line)) { open++; regions++; continue; }
    if (/HOT-END/.test(line)) {
      open--;
      if (open < 0) { console.error(rel + ':' + (i + 1) + ': HOT-END without HOT-BEGIN'); hits++; open = 0; }
      continue;
    }
    if (open === 0) continue;
    scanned++;
    const code = strip(line), kept = cutComment(line);
    for (const [label, re, allowed, useKept] of RULES) {
      if (allowed && allowed.test(code)) continue;
      if (re.test(useKept ? kept : code)) {
        console.log('HIT ' + rel + ':' + (i + 1) + ' [' + label + '] ' + line.trim());
        hits++;
      }
    }
  }
  if (open !== 0) { console.error(rel + ': ' + open + ' unclosed HOT-BEGIN'); hits++; }
}

console.log('hotscan: ' + regions + ' region(s), ' + scanned + ' line(s) checked, ' + hits + ' hit(s)');
if (hits) process.exitCode = 1;
else if (regions < 2) { console.error('hotscan: expected hot regions in both sim.js and grid.js'); process.exitCode = 1; }

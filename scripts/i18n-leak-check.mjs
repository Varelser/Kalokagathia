#!/usr/bin/env node
/**
 * Stage 7 leak detector (prototype tooling, not part of the product):
 * lists hard-coded Japanese display strings still present in source
 * files, per file, after stripping comments. A "leak" is a string
 * literal (single/double/backtick) or JSX text containing Japanese
 * characters that is NOT resolved through lib/i18n.ts.
 *
 * Usage: node scripts/i18n-leak-check.mjs [dir ...]
 * Default dirs: components lib (relative to the project root).
 * Exit code is always 0 — this is a measuring instrument; the stage
 * report records the measured remainder.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const roots = process.argv.slice(2).length ? process.argv.slice(2) : ['components', 'lib'];
const JP = /[぀-ゟ゠-ヿ一-鿿]/;

const stripComments = (src) => {
  let out = '';
  let i = 0;
  let state = 'code'; // code | sq | dq | tpl | line | block
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1] ?? '';
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; i += 2; continue; }
      if (c === '/' && n === '*') { state = 'block'; i += 2; continue; }
      if (c === "'") state = 'sq';
      else if (c === '"') state = 'dq';
      else if (c === '`') state = 'tpl';
      out += c; i += 1; continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += c; }
      i += 1; continue;
    }
    if (state === 'block') {
      if (c === '*' && n === '/') { state = 'code'; i += 2; continue; }
      if (c === '\n') out += c;
      i += 1; continue;
    }
    // inside a string: keep content, watch for the closer / escapes
    out += c;
    if (c === '\\') { out += n; i += 2; continue; }
    if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) state = 'code';
    i += 1;
  }
  return out;
};

const walk = (dir, acc = []) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) walk(path, acc);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) acc.push(path);
  }
  return acc;
};

let totalFiles = 0;
let totalHits = 0;
const rows = [];
for (const root of roots) {
  for (const file of walk(root)) {
    const src = stripComments(readFileSync(file, 'utf8'));
    const hits = [];
    src.split('\n').forEach((line, idx) => {
      // string literals with Japanese, or JSX text (>...<) with Japanese
      const stringHit = /(['"`])(?:(?!\1)[^\\]|\\.)*\1/.test(line) && JP.test(line) && /['"`]/.test(line)
        && [...line.matchAll(/(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g)].some((m) => JP.test(m[2]));
      const jsxHit = />[^<]*</.test(line) && JP.test(line.replace(/<[^>]*>/g, ''));
      if (stringHit || jsxHit) hits.push(idx + 1);
    });
    if (hits.length) {
      rows.push({ file: relative('.', file), count: hits.length });
      totalFiles += 1;
      totalHits += hits.length;
    }
  }
}
rows.sort((a, b) => b.count - a.count);
for (const row of rows) console.log(`${String(row.count).padStart(4)}  ${row.file}`);
console.log(`\nfiles with Japanese display strings: ${totalFiles}`);
console.log(`lines with Japanese display strings: ${totalHits}`);

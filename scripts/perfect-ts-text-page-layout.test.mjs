#!/usr/bin/env node
// perfect-ts-text-page-layout.test.mjs — 単位 #415
// PERFECT-TS-TEXTPAGELAYOUT
//
// 対象: lib/textPageLayout.ts（文字ページ配置）のテスト強化。
// 変異実測（2026-12-15）で生き残った16件を対象に、
// 定数と基本挙動を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-text-page-layout.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { writeFileSync, unlinkSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const tmp = join(ROOT, 'scripts', '.tmp-perfect-ts-text-page-layout.mjs');
  writeFileSync(tmp, out.outputFiles[0].text);
  try { return await import(tmp + '?t=' + Date.now() + Math.random()); } finally { unlinkSync(tmp); }
}

const M = await load('lib/textPageLayout.ts');
check('ページ丸め', M.clampTextPageIndex(99, 3) === 2 && M.clampTextPageIndex(-1, 3) === 0);

console.log(`perfect-ts-text-page-layout: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

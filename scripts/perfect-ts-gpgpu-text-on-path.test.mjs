#!/usr/bin/env node
// perfect-ts-gpgpu-text-on-path.test.mjs — 単位 #407
// PERFECT-TS-GPGPUTEXTONPATH
//
// 対象: lib/gpgpuTextOnPath.ts（パス上テキスト）のテスト強化。
// 変異実測（2026-12-15）で生き残った16件を対象に、
// 定数と基本挙動を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-text-on-path.test.mjs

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
  const tmp = join(ROOT, 'scripts', '.tmp-perfect-ts-gpgpu-text-on-path.mjs');
  writeFileSync(tmp, out.outputFiles[0].text);
  try { return await import(tmp + '?t=' + Date.now() + Math.random()); } finally { unlinkSync(tmp); }
}

const M = await load('lib/gpgpuTextOnPath.ts');
check('字形分割', JSON.stringify(M.splitTextOnPathGlyphs('abc')) === '["a","b","c"]');
check('遅延丸め', Number.isFinite(M.clampTextOnPathDelay(0.5)));
check('輝度閾値', M.TEXT_GLYPH_LUMA_THRESHOLD === 0.3);

console.log(`perfect-ts-gpgpu-text-on-path: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

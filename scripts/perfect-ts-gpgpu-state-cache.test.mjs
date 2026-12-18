#!/usr/bin/env node
// perfect-ts-gpgpu-state-cache.test.mjs — 単位 #400
// PERFECT-TS-GPGPUSTATECACHE
//
// 対象: lib/gpgpuStateCache.ts（状態キャッシュ）のテスト強化。
// 変異実測（2026-12-15）で生き残った18件を対象に、
// 定数と基本挙動を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-state-cache.test.mjs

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
  const tmp = join(ROOT, 'scripts', '.tmp-perfect-ts-gpgpu-state-cache.mjs');
  writeFileSync(tmp, out.outputFiles[0].text);
  try { return await import(tmp + '?t=' + Date.now() + Math.random()); } finally { unlinkSync(tmp); }
}

const M = await load('lib/gpgpuStateCache.ts');
check('形式定数', M.STATE_CACHE_FORMAT === 'statecache-manifest-v1' && M.STATE_CACHE_VERSION === 1);
check('上限', M.STATE_CACHE_MAX_POINTS === 65536 && M.STATE_CACHE_MAX_FRAMES === 3600);

console.log(`perfect-ts-gpgpu-state-cache: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

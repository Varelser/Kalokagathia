#!/usr/bin/env node
// perfect-ts-webgpu-diag-snapshot.test.mjs — 単位 #404
// PERFECT-TS-WEBGPUDIAGSNAPSHOT
//
// 対象: lib/webgpuDiagSnapshot.ts（診断スナップショット）のテスト強化。
// 変異実測（2026-12-15）で生き残った9件を対象に、
// 定数と基本挙動を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-webgpu-diag-snapshot.test.mjs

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
  const tmp = join(ROOT, 'scripts', '.tmp-perfect-ts-webgpu-diag-snapshot.mjs');
  writeFileSync(tmp, out.outputFiles[0].text);
  try { return await import(tmp + '?t=' + Date.now() + Math.random()); } finally { unlinkSync(tmp); }
}

const M = await load('lib/webgpuDiagSnapshot.ts');
check('陳腐化定数', M.WEBGPU_DIAG_STALE_FRAME_LAG === 2 && M.WEBGPU_DIAG_STALE_AGE_MS === 500);
check('読み戻し解決', M.resolveDiagReadback(null, 0, 0).kind === 'webgl');

console.log(`perfect-ts-webgpu-diag-snapshot: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

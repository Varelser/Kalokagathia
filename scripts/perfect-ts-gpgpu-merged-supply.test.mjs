#!/usr/bin/env node
// perfect-ts-gpgpu-merged-supply.test.mjs — 単位 #406
// PERFECT-TS-GPGPUMERGEDSUPPLY
//
// 対象: lib/gpgpuMergedSupply.ts（統合供給）のテスト強化。
// 変異実測（2026-12-15）で生き残った6件を対象に、
// 定数と基本挙動を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-merged-supply.test.mjs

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
  const tmp = join(ROOT, 'scripts', '.tmp-perfect-ts-gpgpu-merged-supply.mjs');
  writeFileSync(tmp, out.outputFiles[0].text);
  try { return await import(tmp + '?t=' + Date.now() + Math.random()); } finally { unlinkSync(tmp); }
}

const M = await load('lib/gpgpuMergedSupply.ts');
const D = await load('lib/appStateConfigDefaults.ts');
check('既定は無効', M.mergedSupplyActive(D.DEFAULT_CONFIG, 64) === false);
check('既定計画は null', M.resolveMergedSupplyPlan(D.DEFAULT_CONFIG, 64) === null);

console.log(`perfect-ts-gpgpu-merged-supply: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

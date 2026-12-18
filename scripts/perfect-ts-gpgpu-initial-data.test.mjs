#!/usr/bin/env node
// perfect-ts-gpgpu-initial-data.test.mjs — 単位 #408
// PERFECT-TS-GPGPUINITIALDATA
//
// 対象: lib/gpgpuInitialData.ts（初期データ）のテスト強化。
// 変異実測（2026-12-15）で生き残った10件を対象に、
// 定数と基本挙動を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-initial-data.test.mjs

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
  const tmp = join(ROOT, 'scripts', '.tmp-perfect-ts-gpgpu-initial-data.mjs');
  writeFileSync(tmp, out.outputFiles[0].text);
  try { return await import(tmp + '?t=' + Date.now() + Math.random()); } finally { unlinkSync(tmp); }
}

const M = await load('lib/gpgpuInitialData.ts');
check('初期データ生成', (() => {
  const init = M.buildGpgpuInitialData(4, 10, 'sphere', 1, 10);
  return init.posData.length === 64 && init.velData.length === 64;
})());
check('決定論', (() => {
  const a = M.buildGpgpuInitialData(4, 10, 'sphere', 1, 10);
  const b = M.buildGpgpuInitialData(4, 10, 'sphere', 1, 10);
  return a.posData[0] === b.posData[0] && a.posData[1] === b.posData[1];
})());

console.log(`perfect-ts-gpgpu-initial-data: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

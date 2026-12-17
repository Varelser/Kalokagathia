#!/usr/bin/env node
// perfect-ts-gpgpu-density-repel.test.mjs — テスト強化単位 #350
// PERFECT-TS-GPGPUDENSITYREPEL
//
// 目的: lib/gpgpuDensityRepel.ts の resolveDensityRepelPlan
// （密度反発演算子の実行計画の解決）のうち、変異実測で
// 「本物の穴」と確定した4件を殺す。残り1件はコメント中の
// 数字（アーティファクト）のため対象外。
//
// 対象: count の下限 Math.max(1, …) → 2（texSize 0 のときだけ
// 観測可能）、strength / radius / restDensity の ?? 既定値
// （1 / 40 / 2）の num_shift。
//
// 殺す形: キー未設定の config と texSize 0 を含む境界入力での
// 計画値の固定。
//
// 仕様の正は実装の現行挙動。
// Run: node scripts/perfect-ts-gpgpu-density-repel.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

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
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/gpgpuDensityRepel.ts');
const EMPTY = {};

// ---- ?? 既定値（L61 / L62 / L63） ------------------------------------
{
  const plan = M.resolveDensityRepelPlan(EMPTY, 16);
  check('strength の既定値は 1', plan.strength === 1);
  check('radius の既定値は 40', plan.radius === 40);
  check('restDensity の既定値は 2', plan.restDensity === 2);
  check('samples は DENSITY_SAMPLES(256) で頭打ち', plan.samples === 256);
  check('stride は count / samples', plan.stride === 256 / 256);
  check('sampleScale は 256 / samples', plan.sampleScale === 1);
}

// ---- 設定値がそのまま通ること（既定値との取り違え防止） ---------------
{
  const plan = M.resolveDensityRepelPlan({
    gpgpuDensityRepelStrength: 0.25,
    gpgpuDensityRepelRadius: 12.5,
    gpgpuSphRestDensity: 3.5,
  }, 8);
  check('strength の設定値', plan.strength === 0.25);
  check('radius の設定値', plan.radius === 12.5);
  check('restDensity の設定値', plan.restDensity === 3.5);
  check('samples は count(64) まで', plan.samples === 64);
  check('sampleScale は 256 / 64', plan.sampleScale === 4);
}

// ---- count の下限（L58）: texSize 0 の境界 ----------------------------
{
  const plan = M.resolveDensityRepelPlan(EMPTY, 0);
  check('texSize 0 では samples は 1（count の下限 1）', plan.samples === 1);
  check('texSize 0 では stride は 1', plan.stride === 1);
  check('texSize 0 では sampleScale は 256', plan.sampleScale === 256);
}

// ---- 有効判定 ----------------------------------------------------------
check('densityRepelActive は未設定で false', M.densityRepelActive(EMPTY) === false);
check('densityRepelActive は有効で true',
  M.densityRepelActive({ gpgpuDensityRepelEnabled: true }) === true);

console.log(`perfect-ts-gpgpu-density-repel: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

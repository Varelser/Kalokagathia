#!/usr/bin/env node
// perfect-ts-gpgpu-lifecycle.test.mjs — 単位 #366
// PERFECT-TS-GPGPULIFECYCLE
//
// 対象: lib/gpgpuLifecycle.ts（スポーンゲートとパルス）の
// テスト強化。変異実測（2026-12-15）で生き残った21件を対象に、
// 定数・丸め・パルス時間の参照値を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-lifecycle.test.mjs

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
const near = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps;

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/gpgpuLifecycle.ts');

// ---- 定数と丸め ---------------------------------------------------------------------
check('抗力率', M.GPGPU_LEGACY_DRAG_RATE === 1.1);
check('速度上限', M.GPGPU_LEGACY_SPEED_LIMIT === 350);
check('rate 非有限は 1', M.clampSpawnRate(NaN) === 1 && M.clampSpawnRate(Infinity) === 1);
check('burst 非有限は 1', M.clampSpawnBurst(NaN) === 1);
check('rate 丸め', M.clampSpawnRate(0) === 0.01 && M.clampSpawnRate(2) === 1 && M.clampSpawnRate(0.5) === 0.5);
check('burst 丸め', M.clampSpawnBurst(-1) === 0 && M.clampSpawnBurst(2) === 1);

// ---- ゲートと閾値 ---------------------------------------------------------------------
check('ゲート burst 1 は無効', M.isSpawnGateActive(0.5, 1) === false);
check('ゲート burst 0.5 は有効', M.isSpawnGateActive(0.5, 0.5) === true);
check('閾値 burst のみ', M.spawnThresholdAt(0, 0.25, 0.5) === 0.5);
check('閾値 線形', M.spawnThresholdAt(1, 0.25, 0.5) === 0.75);
check('閾値 上限 1', M.spawnThresholdAt(10, 0.25, 0.5) === 1);

// ---- パルス時間 -------------------------------------------------------------------------
check('パルス時間', M.spawnPulseTime(5, 2, 0.5) === 3);
check('パルス間隔 0 は恒等', M.spawnPulseTime(5, 0, 0.5) === 5);
check('パルス duty 1 は恒等', M.spawnPulseTime(5, 2, 1) === 5);
check('閾値パルス間隔 0', M.spawnThresholdWithPulse(1, 0.25, 0.5, 0, 0.5) === 0.75);
check('サイクルハッシュ', near(M.spawnPulseCycleHash(0), 0.5420858571160352));
check('発火は厳密に未満', M.spawnPulseCycleFires(0, M.spawnPulseCycleHash(0)) === false);
check('発火 確率 1', M.spawnPulseCycleFires(0, 1) === true);
check('拡張 既定は委譲', M.spawnPulseTimeExtended(5, 2, 0.5, 0, 1) === 3);
check('拡張 間隔 0', M.spawnPulseTimeExtended(5, 0, 0.5, 2, 0.5) === 5);
check('拡張 サイクル上限', M.spawnPulseTimeExtended(10, 2, 0.5, 2, 1) === 2);
check('拡張 確率 0', M.spawnPulseTimeExtended(10, 2, 0.5, 0, 0) === 0);
check('拡張 確率 0.5', M.spawnPulseTimeExtended(20, 2, 0.5, 0, 0.5) === 3);
check('拡張 多サイクル', M.spawnPulseTimeExtended(200, 2, 0.5, 0, 0.5) === 51);
check('拡張 上限内の端数', M.spawnPulseTimeExtended(5, 2, 0.5, 5, 1) === 3);
check('拡張 ちょうど上限', M.spawnPulseTimeExtended(4, 2, 0.5, 10, 1) === 2);

// ---- スポーン順序 -------------------------------------------------------------------------
check('順序 distance', M.resolveSpawnOrderMode('distance') === 'distance');
check('順序 distanceFar', M.resolveSpawnOrderMode('distanceFar') === 'distanceFar');
check('順序 既定 hash', M.resolveSpawnOrderMode('bogus') === 'hash' && M.resolveSpawnOrderMode(undefined) === 'hash');

console.log(`perfect-ts-gpgpu-lifecycle: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

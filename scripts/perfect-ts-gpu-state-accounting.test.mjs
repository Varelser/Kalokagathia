#!/usr/bin/env node
// perfect-ts-gpu-state-accounting.test.mjs — 単位 #361
// PERFECT-TS-GPUSTATEACCOUNTING
//
// 対象: lib/gpuStateAccounting.ts（GPU 状態の登録簿と入力遅延
// サンプラ）のテスト強化。変異実測（2026-12-15）で生き残った
// 21件を対象に、登録・集計・遅延統計の境界を固定する。
// 仕様の正は実装の現行挙動。状態を持つモジュールなので、
// 実施順序そのものが前提になる。
//
// Run: node scripts/perfect-ts-gpu-state-accounting.test.mjs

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

const M = await load('lib/gpuStateAccounting.ts');

// ---- 初期状態とインスタンス接尾辞 --------------------------------------------------
check('初期は未武装', M.gpuStateAccountingArmed() === false);
check('接尾辞は #1 から', M.claimGpuStateInstanceSuffix() === '#1');
check('接尾辞は単調増加', M.claimGpuStateInstanceSuffix() === '#2');
check('初期スナップショット', (() => {
  const s = M.getGpuStateAccountingSnapshot();
  return s.totalBytes === 0 && s.entries === 0 && s.pointerDelay === null && s.updatedAtMs === null;
})());

// ---- 登録の境界 ---------------------------------------------------------------------
M.registerGpuState('pos', 'position', 100);
M.registerGpuState('static', 'static-input', 50);
M.registerGpuState('tiny', 'grid', 1);
M.registerGpuState('zero', 'grid', 0);
M.registerGpuState('neg', 'grid', -5);
M.registerGpuState('nan', 'grid', NaN);
M.registerGpuState('', 'grid', 999);
const snap = M.getGpuStateAccountingSnapshot();
check('有効な登録だけ数える', snap.entries === 3 && snap.totalBytes === 151);
check('evolving は static を除く', snap.evolvingBytes === 101);
check('カテゴリ別集計', snap.byCategory.position === 100 && snap.byCategory['static-input'] === 50 && snap.byCategory.grid === 1);
check('更新時刻は performance 基準', typeof snap.updatedAtMs === 'number' && snap.updatedAtMs < Date.now() / 2);
M.registerGpuState('pos', 'position', 200);
check('再登録は置き換え', M.getGpuStateAccountingSnapshot().totalBytes === 251
  && M.getGpuStateAccountingSnapshot().entries === 3);
M.unregisterGpuState('tiny');
check('登録解除', M.getGpuStateAccountingSnapshot().entries === 2);

// ---- バイト数ヘルパー ------------------------------------------------------------------
check('RGB Float は 12', M.texelByteSize(1022, 1015) === 12);
check('RG Float は 8', M.texelByteSize(1030, 1015) === 8);
check('Red Float は 4', M.texelByteSize(1028, 1015) === 4);
check('RGBA Float は 16', M.texelByteSize(1023, 1015) === 16);
check('未知フォーマットは 4ch', M.texelByteSize(9999, 1015) === 16);
check('UnsignedByte は 1', M.texelByteSize(1023, 1009) === 4);
check('レンダーターゲットのバイト数', M.renderTargetBytes({ width: 10, height: 5, texture: { format: 1023, type: 1016 } }) === 400);
check('テクスチャのバイト数', M.textureBytes({ format: 1028, type: 1009, image: { width: 8, height: 8 } }) === 64);

// ---- 入力遅延サンプラ ---------------------------------------------------------------------
M.resetGpuStateAccounting();
M.recordPointerArrival(1000);
M.consumePointerArrivals(1016);
check('未武装では記録しない', M.getGpuStateAccountingSnapshot().pointerDelay === null);
M.armGpuStateAccounting();
check('武装できる', M.gpuStateAccountingArmed() === true);
M.recordPointerArrival(1000);
M.consumePointerArrivals(1016);
const delay = M.getGpuStateAccountingSnapshot().pointerDelay;
check('遅延サンプル', delay !== null && delay.n === 1 && delay.p50 === 16 && delay.p95 === 16 && delay.max === 16);
M.recordPointerArrival(NaN);
M.recordPointerArrival('2000');
M.recordPointerArrival(Infinity);
M.consumePointerArrivals(2016);
check('不正な時刻は記録しない', M.getGpuStateAccountingSnapshot().pointerDelay.n === 1);
M.resetGpuStateAccounting();
M.recordPointerArrival(3000);
M.consumePointerArrivals(2990);
check('負の遅延は 0 に丸める', M.getGpuStateAccountingSnapshot().pointerDelay.n === 1
  && M.getGpuStateAccountingSnapshot().pointerDelay.p50 === 0);
M.disarmGpuStateAccounting();
check('武装解除できる', M.gpuStateAccountingArmed() === false);
M.recordPointerArrival(4000);
M.consumePointerArrivals(4016);
check('解除後は記録しない', M.getGpuStateAccountingSnapshot().pointerDelay.n === 1);

// ---- リセット -------------------------------------------------------------------------------
M.resetGpuStateAccounting();
const afterReset = M.getGpuStateAccountingSnapshot();
check('リセットで空になる', afterReset.entries === 0 && afterReset.totalBytes === 0
  && afterReset.pointerDelay === null && afterReset.updatedAtMs === null);
check('接尾辞は巻き戻らない', M.claimGpuStateInstanceSuffix() === '#3');

console.log(`perfect-ts-gpu-state-accounting: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

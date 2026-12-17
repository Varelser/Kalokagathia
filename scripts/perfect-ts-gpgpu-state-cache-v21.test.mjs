#!/usr/bin/env node
// perfect-ts-gpgpu-state-cache-v21.test.mjs — 単位 #390
// PERFECT-TS-GPGPUSTATECACHEV21
//
// 対象: lib/gpgpuStateCacheV21.ts（ベイク形式 2.1）の
// テスト強化。変異実測（2026-12-15）で生き残った18件を対象に、
// 定数・ハッシュ・半精度変換・活性区間を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-state-cache-v21.test.mjs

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

const M = await load('lib/gpgpuStateCacheV21.ts');

check('形式版', M.BAKE_FORMAT_VERSION_V21 === '2.1');
check('四元数誤差定数', M.BAKE_V21_QUAT_U48_MEASURED_MAX_ANGLE_ERROR_RAD === 0.00008246141582827246);
check('ハッシュ 空', M.fnv1aBytes(new Uint8Array(0)) === '811c9dc5');
check('ハッシュ a', M.fnv1aBytes(new Uint8Array([97])) === 'e40c292c');
check('半精度 1', M.float32ToFloat16Bits(1) === 0x3c00);
check('半精度 0', M.float32ToFloat16Bits(0) === 0);
check('半精度 無限', M.float32ToFloat16Bits(Infinity) === 0x7c00);
check('半精度 NaN', M.float32ToFloat16Bits(NaN) === 0x7e00);
check('半精度 往復', M.float16BitsToFloat32(M.float32ToFloat16Bits(1.5)) === 1.5);
check('活性区間 正規化', (() => {
  const r = M.normalizeBakeV21ActivityIntervals([[[5, 10], [0, 3], [2, 4]]], 20);
  return r.ok === true && JSON.stringify(r.activity.intervals) === '[[[0,4],[5,10]]]'
    && r.activity.intervalCount === 2;
})());
check('活性区間 不正', M.normalizeBakeV21ActivityIntervals([[[5, 5]]], 20).ok === false);
check('活性区間 範囲外', M.normalizeBakeV21ActivityIntervals([[[0, 21]]], 20).ok === false);

console.log(`perfect-ts-gpgpu-state-cache-v21: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

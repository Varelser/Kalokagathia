#!/usr/bin/env node
// weak13-gpgpu-group-material-glsl.test.mjs — テスト強化単位 #338
// WEAK13-GPGPUGROUPMATERIALGLSL
//
// 目的: lib/gpgpuGroupMaterialGlsl.ts（グループマテリアル変種が
// 有効な時に実シェーダへ接合される製品シェーダ本体）のうち、
// 変異実測（WEAK13-TRIAGE）で「本物の穴」と確定した5件を殺す。
//
// 対象の変異:
// - gmVertCompute の varying 初期値4件（vGm0 / vGm1 / vGm2 =
//   vec4(0.0)、vGmMask = 0.0 の num_shift）。uGmEnabled が切れて
//   いる間はこの初期値がそのままフラグメント側へ渡るため、
//   vGmMask = 1.0 では gmBit(…, 0) = 1 になり gmMix が場面の値を
//   保持せず vGm0（= vec4(1.0)）側へ混ぜてしまう。
// - gmBit の mod(…, 2.0) → mod(…, 3.0)。Z3 裏取りで非等価を
//   証明済み（q = floor(m * 2^-b) = 4 のとき mod 2 = 0、
//   mod 3 = 1 で混ぜ率が変わる）。
//
// 殺す形はチャンク単体の文字列固定＋gmBit の意味論の数値照合
// （チャンクから抽出した mod 基数で TS 側に再実装し、ビット
// 抽出の真理表を照合する）。コメント中の数字（L70 / L74）は
// アーティファクトとして対象外。
//
// 仕様の正は実装の現行挙動。
// Run: node scripts/weak13-gpgpu-group-material-glsl.test.mjs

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

const M = await load('lib/gpgpuGroupMaterialGlsl.ts');

// ---- 頂点側の初期値（4件の変異） ----------------------------------
const vert = M.gmVertCompute('vUv');
check('vGm0 の初期値は vec4(0.0)', vert.includes('vGm0 = vec4(0.0);'));
check('vGm1 の初期値は vec4(0.0)', vert.includes('vGm1 = vec4(0.0);'));
check('vGm2 の初期値は vec4(0.0)', vert.includes('vGm2 = vec4(0.0);'));
check('vGmMask の初期値は 0.0', vert.includes('vGmMask = 0.0;'));
check('初期化は uGmEnabled の分岐より前にある',
  vert.indexOf('vGmMask = 0.0;') >= 0
  && vert.indexOf('vGmMask = 0.0;') < vert.indexOf('if (uGmEnabled)'));

// ---- gmBit の mod 基数と意味論 ------------------------------------
const frag = M.GM_FRAG_VARYING;
const bitMatch = frag.match(/float gmBit\(float m, float b\) \{ return mod\(floor\(m \* exp2\(-b\)\), ([0-9.]+)\); \}/);
check('gmBit の定義行が想定形で抽出できる', bitMatch !== null);
const modBase = bitMatch ? Number(bitMatch[1]) : NaN;
check('gmBit の mod 基数は 2.0', modBase === 2.0);

// 抽出した基数で再実装し、ビット抽出の真理表（b = 0..8、
// マスク標本）と照合する。mod 3.0 では m=4, b=0 で 1 になり落ちる。
const gmBit = (m, b) => {
  const q = Math.floor(m * Math.pow(2, -b));
  return ((q % modBase) + modBase) % modBase;
};
for (const m of [0, 1, 2, 3, 4, 5, 7, 8, 16, 255, 256, 511]) {
  for (let b = 0; b <= 8; b++) {
    const expected = (Math.floor(m / Math.pow(2, b)) % 2 + 2) % 2;
    check(`gmBit(${m}, ${b}) = ${expected}`, gmBit(m, b) === expected);
  }
}

// gmMix の形（gmBit の結果で mix する）も固定する。
check('gmMix は gmBit の結果で mix する',
  frag.includes('float gmMix(float scene, float gm, float m, float b) { return mix(scene, gm, gmBit(m, b)); }'));

console.log(`weak13-gpgpu-group-material-glsl: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

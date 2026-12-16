#!/usr/bin/env node
// weak13-ibl-glsl.test.mjs — テスト強化単位 #337 WEAK13-IBLGLSL
//
// 目的: lib/iblGlsl.ts の IBL_GLSL_HELPERS（GEOM フラグメントへ接合
// される製品シェーダ本体）のうち、変異実測（WEAK13-TRIAGE）で
// 「本物の穴」と確定した1件を殺す。
//
// 対象の変異: kaloEquirectUv の u 係数 0.15915494309（= 1/(2π)）の
// num_shift。係数がずれると u が [0,1] をはみ出し equirect
// サンプリングがずれる。TS 側の双子 equirectUvForDirection
// （lib/iblEnvironment.ts、正本）が同じ式を持つため、本テストは
// (1) チャンク文字列から係数を抽出して 1/(2π)・1/π と照合し、
// (2) 抽出した係数で GLSL 式を数値評価して双子の出力と突き合わせる。
//
// 対象外（前提条件つき等価）: L23 の clamp 下限 -1.0 → -2.0 は
// 殺す対象ではない。等価性は「呼び出し側は単位方向を渡す」という
// 契約に依存する: 呼び出しは2箇所とも、正規化済みの法線（WN）と
// 単位ベクトルの reflect 結果を渡し、いずれも kaloIblRotYaw
// （直交回転、長さ保存）を通るため dir.y ∈ [-1, 1] の範囲では
// 両 clamp は恒等写像として一致する（Z3 裏取り済み: 前提の下で
// UNSAT、前提を外すと反例 y = -3/2 で SAT）。将来、単位でない
// ベクトルを渡す呼び出しが増えると等価性は崩れ、変異側は asin の
// 定義域外を食わせる形になる。この前提をここに記録し、clamp 行
// 自体は固定しない（前提が崩れたら本テストの前提記録ごと見直す）。
//
// 仕様の正は実装の現行挙動。Run: node scripts/weak13-ibl-glsl.test.mjs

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

const G = await load('lib/iblGlsl.ts');
const T = await load('lib/iblEnvironment.ts');
const chunk = G.IBL_GLSL_HELPERS;

// ---- 係数の抽出と解析値との照合 ----------------------------------
const uMatch = chunk.match(/atan\(dir\.z, dir\.x\) \* ([0-9.]+)/);
const vMatch = chunk.match(/asin\(clamp\(dir\.y, -1\.0, 1\.0\)\) \* ([0-9.]+)/);
check('u 係数がチャンクから抽出できる', uMatch !== null);
check('v 係数がチャンクから抽出できる', vMatch !== null);
const uCoef = uMatch ? Number(uMatch[1]) : NaN;
const vCoef = vMatch ? Number(vMatch[1]) : NaN;
check('u 係数は 1/(2π)（許容 1e-9）', Math.abs(uCoef - 1 / (2 * Math.PI)) < 1e-9);
check('v 係数は 1/π（許容 1e-9）', Math.abs(vCoef - 1 / Math.PI) < 1e-9);

// ---- 双子との数値照合（単位方向の標本） ---------------------------
const dirs = [
  [1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1],
  [0, 1, 0], [0, -1, 0],
  [Math.SQRT1_2, 0, Math.SQRT1_2], [0.2672612419124244, 0.5345224838248488, 0.8017837257372732],
  [-0.5773502691896258, -0.5773502691896258, 0.5773502691896258],
];
for (const [x, y, z] of dirs) {
  const [tu, tv] = T.equirectUvForDirection(x, y, z);
  const gu = Math.atan2(z, x) * uCoef + 0.5;
  const gv = Math.asin(Math.min(1, Math.max(-1, y))) * vCoef + 0.5;
  check(`双子照合 u (${x},${y},${z})`, Math.abs(gu - tu) < 1e-6);
  check(`双子照合 v (${x},${y},${z})`, Math.abs(gv - tv) < 1e-6);
  check(`u は [0,1] の内側 (${x},${y},${z})`, gu >= -1e-9 && gu <= 1 + 1e-9);
}

// ---- チャンクの構造（接合先が前提とする関数形） -------------------
check('kaloEquirectUv の定義がある', chunk.includes('vec2 kaloEquirectUv(vec3 dir)'));
check('kaloIblRotYaw の定義がある', chunk.includes('vec3 kaloIblRotYaw(vec3 d, float yaw)'));
check('u 行の式形（atan の引数順）', chunk.includes('atan(dir.z, dir.x)'));

console.log(`weak13-ibl-glsl: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

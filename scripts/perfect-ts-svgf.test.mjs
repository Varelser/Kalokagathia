#!/usr/bin/env node
// perfect-ts-svgf.test.mjs — 単位 #371
// PERFECT-TS-SVGF
//
// 対象: lib/svgf.ts（SVGF デノイズの定数とシェーダー）の
// テスト強化。変異実測（2026-12-15）で生き残った20件を対象に、
// 定数・有効化判定・GLSL の判定行を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-svgf.test.mjs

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

const M = await load('lib/svgf.ts');

// ---- 定数と有効化 ---------------------------------------------------------------------
check('深度棄却 相対', M.SVGF_DEPTH_REJECT_REL === 0.05);
check('深度棄却 絶対', M.SVGF_DEPTH_REJECT_ABS === 0.01);
check('à-trous 深度係数', M.SVGF_ATROUS_PHI_DEPTH_REL === 0.05);
check('à-trous 回数', M.SVGF_ATROUS_ITERATIONS === 3);
check('有効化は literal true のみ', M.svgfOn({ postSvgfEnabled: true }) === true
  && M.svgfOn({ postSvgfEnabled: 1 }) === false
  && M.svgfOn({}) === false);

// ---- 蓄積シェーダーの判定行 ---------------------------------------------------------------
const A = M.SVGF_ACCUM_FRAG;
check('深度読み出し条件', A.includes('float depth01 = uDepthReady > 0.5 ? texture2D(tDepth, vUv).r : 1.0;'));
check('近傍ループ dy', A.includes('for (int dy = -1; dy <= 1; dy++) {'));
check('近傍ループ dx', A.includes('for (int dx = -1; dx <= 1; dx++) {'));
check('受理の初期値', A.includes('bool accepted = false;'));
check('履歴参照条件', A.includes('if (uReset < 0.5 && uDepthReady > 0.5) {'));
check('速度条件', A.includes('if (uVelocityReady > 0.5) {'));
check('クリップ w 条件', A.includes('if (prevClip.w > 0.0) {'));
check('履歴 UV 範囲', A.includes('if (histUv.x >= 0.0 && histUv.x <= 1.0 && histUv.y >= 0.0 && histUv.y <= 1.0) {'));
check('深度一致条件', A.includes('if (h.a >= 0.5 && abs(expectedPrevDepth - hm.b) <= tolerance) {'));
check('受理の確定', A.includes('accepted = true;'));
check('出力モード条件', A.includes('if (uOutputMode < 0.5) {'));

// ---- à-trous シェーダーの判定行 --------------------------------------------------------------
const T = M.SVGF_ATROUS_FRAG;
check('à-trous 深度読み出し', T.includes('float z0 = uDepthReady > 0.5'));
check('à-trous 近傍ループ', T.includes('for (int dy = -1; dy <= 1; dy++) {'));

console.log(`perfect-ts-svgf: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

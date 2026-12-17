#!/usr/bin/env node
// perfect-ts-optical-flow.test.mjs — 単位 #372
// PERFECT-TS-OPTICALFLOW
//
// 対象: lib/opticalFlow.ts（Lucas-Kanade オプティカルフロー）の
// テスト強化。変異実測（2026-12-15）で生き残った16件を対象に、
// 定数と既知入力に対するフロー参照値を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-optical-flow.test.mjs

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
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/opticalFlow.ts');

// ---- 定数 ---------------------------------------------------------------------
check('LK 窓は 5', M.FLOW_LK_WINDOW === 5);
check('ピラミッド段数は 3', M.FLOW_PYRAMID_LEVELS === 3);
check('行列式フロア', M.FLOW_DET_FLOOR === 1e-4);
check('ワープ回数は 2', M.FLOW_WARP_ITERS === 2);
check('最大速度正規化は 8', M.FLOW_FIELD_MAX_SPEED === 8);

// ---- 既知入力のフロー参照値 -------------------------------------------------------
const W = 32, H = 32;
const tex = (x, y) => 0.5 + 0.3 * Math.sin(x * 0.7 + y * 0.3) + 0.2 * Math.cos(y * 0.9 - x * 0.2);
const f0 = new Float32Array(W * H), f1 = new Float32Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  f0[y * W + x] = tex(x, y);
  f1[y * W + x] = tex(x - 1, y);
}
const flow = M.estimateOpticalFlow(f0, f1, W, H);
const at = (x, y) => [flow.u[y * W + x], flow.v[y * W + x]];
check('中心のフロー', near(at(16, 16)[0], -1.27856922, 1e-6) && near(at(16, 16)[1], 6.344069, 1e-6));
check('左上隅のフロー', near(at(0, 0)[0], 1.08926928, 1e-6) && near(at(0, 0)[1], -1.35180795, 1e-6));
check('上辺のフロー', near(at(1, 0)[0], 1.13311255, 1e-6) && near(at(1, 0)[1], -0.784290314, 1e-6));
check('左辺のフロー', near(at(0, 1)[0], 1.06213474, 1e-6) && near(at(0, 1)[1], -0.919956386, 1e-6));
check('右下隅のフロー', near(at(31, 31)[0], 2.67804384, 1e-6) && near(at(31, 31)[1], 0.13612783, 1e-6));
check('決定性', (() => {
  const again = M.estimateOpticalFlow(f0, f1, W, H);
  return again.u.every((v, i) => v === flow.u[i]);
})());
const flat = M.estimateOpticalFlow(new Float32Array(W * H).fill(0.5), new Float32Array(W * H).fill(0.5), W, H);
check('平坦な入力はゼロフロー', flat.u.every((v) => v === 0) && flat.v.every((v) => v === 0));

console.log(`perfect-ts-optical-flow: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

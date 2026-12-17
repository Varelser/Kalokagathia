#!/usr/bin/env node
// perfect-ts-gpgpu-crowd-orca.test.mjs — 単位 #358
// PERFECT-TS-GPGPUCROWDORCA
//
// 対象: lib/gpgpuCrowdOrca.ts（ORCA 群衆回避の CPU 双子）の
// テスト強化。変異実測（2026-12-15）で生き残った24件を対象に、
// 対の半平面・引数境界・LP の結果を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-crowd-orca.test.mjs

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
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const vecNear = (v, x, y, eps = 1e-9) => near(v[0], x, eps) && near(v[1], y, eps);

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/gpgpuCrowdOrca.ts');
const agent = (position, velocity, preferredVelocity, radius = 0.5, maxSpeed = 2, extra = {}) =>
  ({ position, velocity, preferredVelocity, radius, maxSpeed, ...extra });

// ---- 正面衝突の対 ----------------------------------------------------------------
const a = agent([0, 0], [1, 0], [1, 0]);
const b = agent([4, 0], [-1, 0], [-1, 0]);
const line = M.orcaLineForPair(a, b, 2, 0.1);
check('正面の半平面 point', vecNear(line.point, 0.9375, -0.24206145913796356));
check('正面の半平面 direction', vecNear(line.direction, -0.9682458365518543, 0.25));
check('正面の回避速度', vecNear(M.orcaComputeVelocity(0, [a, b], { timeHorizon: 2 }, 0.1), 0.9375, -0.24206145913796356));

// ---- 非対称な対（det/dot/sub の固定） --------------------------------------------------
const c = agent([0, 0], [1, 2], [1, 2], 0.5, 3);
const d = agent([3, 4], [-1, 1], [-1, 1], 0.7, 3);
const asym = M.orcaLineForPair(c, d, 2, 0.1);
check('非対称の半平面 point', vecNear(asym.point, 0.8841640786499874, 2.2316718427000253));
check('非対称の半平面 direction', vecNear(asym.direction, -0.8944271909999159, -0.4472135954999579));

// ---- 引数境界（tau / dtSafe のフォールバック） ---------------------------------------------
const lineJson = (x, y, tau, dt) => JSON.stringify(M.orcaLineForPair(x, y, tau, dt));
check('tau=0 は 2.0 へ', lineJson(a, b, 0, 0.1) === lineJson(a, b, 2, 0.1));
check('tau=NaN は 2.0 へ', lineJson(a, b, NaN, 0.1) === lineJson(a, b, 2, 0.1));
check('tau 負は 2.0 へ', lineJson(a, b, -1, 0.1) === lineJson(a, b, 2, 0.1));
const stillA = agent([0, 0], [0, 0], [0, 0]);
const stillB = agent([4, 0], [0, 0], [0, 0]);
check('静止対の円切断面', vecNear(M.orcaLineForPair(stillA, stillB, 2, 0.1).point, 0.75, 0));
check('静止対 tau=0 は 2.0 へ', lineJson(stillA, stillB, 0, 0.1) === lineJson(stillA, stillB, 2, 0.1));
check('静止対 tau 負は 2.0 へ', lineJson(stillA, stillB, -1, 0.1) === lineJson(stillA, stillB, 2, 0.1));
const e = agent([0, 0], [1, 0], [1, 0]);
const f = agent([0.8, 0.2], [-1, 0], [-1, 0]);
check('dt=0 は 1e-6 へ', lineJson(e, f, 2, 0) === lineJson(e, f, 2, 1e-6));
check('dt=NaN は 1e-6 へ', lineJson(e, f, 2, NaN) === lineJson(e, f, 2, 1e-6));
check('dt 負は 1e-6 へ', lineJson(e, f, 2, -1) === lineJson(e, f, 2, 1e-6));
check('重なりの回避速度', vecNear(M.orcaComputeVelocity(0, [e, f], { timeHorizon: 2 }, 0.1), -0.7434164902525688, -0.5811388300841897));

// ---- 境界の幾何 ---------------------------------------------------------------------
const touching = agent([1, 0], [-1, 0], [-1, 0]);
const touchLine = M.orcaLineForPair(a, touching, 2, 0.1);
check('ちょうど接触は重なり側', vecNear(touchLine.point, 0, 0) && vecNear(touchLine.direction, 0, 1));
const touchTangential = M.orcaLineForPair(agent([0, 0], [0, 1], [0, 1]), agent([1, 0], [0, -1], [0, -1]), 2, 0.1);
check('接触＋接線速度も重なり側', vecNear(touchTangential.point, 0.09709662154539887, 0.9805806756909202)
  && vecNear(touchTangential.direction, 0.19611613513818404, 0.9805806756909202));
const det0 = agent([4, 0], [-2, 0], [-2, 0]);
const det0Line = M.orcaLineForPair(a, det0, 2, 0.1);
check('det=0 は右脚', vecNear(det0Line.point, 0.90625, -0.3630921887069454) && vecNear(det0Line.direction, -0.9682458365518543, 0.25));
const still = agent([0, 0], [0, 0], [0, 0]);
const tiny = agent([0, 0], [0, -1e-12], [0, 0]);
const tinyLine = M.orcaLineForPair(still, tiny, 2, 1);
check('同位置・微小相対速度のガード', vecNear(tinyLine.direction, 0, -1) && near(tinyLine.point[0], 0.4999999999995, 1e-12));
const selfTiny = agent([0, 0], [1e-12, 0], [0, 0]);
const otherTiny = agent([1e-12, 0], [0, 0], [0, 0]);
const w0Line = M.orcaLineForPair(selfTiny, otherTiny, 2, 1);
check('w=0・d=1e-12 のガード', vecNear(w0Line.direction, 0, -1) && near(w0Line.point[0], 0.500000000001, 1e-12));

// ---- LP の実行不能・緩和 ---------------------------------------------------------------
const self = agent([0, 0], [0, 0], [1, 0], 0.5, 1);
const others = [agent([1.2, 0], [-1, 0], [-1, 0]), agent([-1.2, 0], [1, 0], [1, 0]),
  agent([0, 1.2], [0, -1], [0, -1]), agent([0, -1.2], [0, 1], [0, 1])];
check('四方を塞がれたら静止', vecNear(M.orcaComputeVelocity(0, [self, ...others], { timeHorizon: 2 }, 0.1), 0, 0));
check('同一近傍が重複しても同じ', vecNear(
  M.orcaComputeVelocity(0, [a, b, agent([4, 0], [-1, 0], [-1, 0])], { timeHorizon: 2 }, 0.1),
  0.9375, -0.24206145913796356));
check('左右から挟まれた回避', vecNear(
  M.orcaComputeVelocity(0, [agent([0, 0], [0, 0], [1, 0], 0.5, 1),
    agent([1.2, 0], [-1, 0], [-1, 0]), agent([-1.2, 0], [1, 0], [1, 0])], { timeHorizon: 2 }, 0.1),
  0.552770798, -0.833333333, 1e-9));
check('重なり＋小さい最大速度', vecNear(
  M.orcaComputeVelocity(0, [agent([0, 0], [1, 0], [1, 0], 0.5, 0.5),
    agent([0.8, 0.2], [-1, 0], [-1, 0], 0.5, 0.5)], { timeHorizon: 2 }, 0.1),
  -0.474341649, -0.158113883, 1e-9));
check('三方から挟まれた回避', vecNear(
  M.orcaComputeVelocity(0, [agent([0, 0], [0, 0], [1, 1], 0.5, 1),
    agent([1.1, 0], [-1, 0], [-1, 0]), agent([-0.55, 0.95], [0.5, -0.87], [0, -1]),
    agent([-0.55, -0.95], [0.5, 0.87], [0, 1])], { timeHorizon: 2 }, 0.1),
  0.00107457932, 0, 1e-9));

// ---- reciprocates と horizon の切り捨て ---------------------------------------------------
const bNo = agent([4, 0], [-1, 0], [-1, 0], 0.5, 2, { reciprocates: false });
check('reciprocates=false は全負担', vecNear(M.orcaComputeVelocity(0, [a, bNo], { timeHorizon: 2 }, 0.1), 0.875, -0.4841229182759271));
const fast = agent([0, 0], [10, 0], [10, 0], 0.5, 10);
const fastB = agent([10, 0], [-10, 0], [-10, 0], 0.5, 10);
check('遠方の高速接近は回避', vecNear(M.orcaComputeVelocity(0, [fast, fastB], { timeHorizon: 2 }, 0.1), 9.9, -0.99498743710662, 1e-9));
check('horizon 負でも同じ回避', vecNear(M.orcaComputeVelocity(0, [fast, fastB], { timeHorizon: -1 }, 0.1), 9.9, -0.99498743710662, 1e-9));
check('遠方でも horizon 負は 2.0 扱い', vecNear(
  M.orcaComputeVelocity(0, [agent([0, 0], [0, 0], [10, 0], 0.5, 10),
    agent([30, 0], [0, 0], [0, 0], 0.5, 10)], { timeHorizon: -1 }, 0.1),
  7.25, 0));

// ---- 全員ステップ ------------------------------------------------------------------------
const stepped = M.orcaStepAgents([a, b], { timeHorizon: 2 }, 0.1);
check('ステップ後の位置', vecNear(stepped[0].position, 0.09375, -0.024206145913796356));
check('入力は変更しない', a.position[0] === 0 && a.velocity[0] === 1);

console.log(`perfect-ts-gpgpu-crowd-orca: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

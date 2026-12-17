#!/usr/bin/env node
// perfect-ts-whitewater.test.mjs — 単位 #353 PERFECT-TS-WHITEWATER
//
// 対象: lib/whitewater.ts（白波フォーム層、2D/3D）のテスト強化。
// 変異実測（2026-12-15）で生き残った20件を対象に、定数・場の
// 演算子・スポーン判定の境界を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-whitewater.test.mjs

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

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/whitewater.ts');
const N = M.WHITEWATER_FIELD_SIZE;

// ---- 定数 -------------------------------------------------------------------
check('TEX_SIZE', M.WHITEWATER_TEX_SIZE === 64);
check('FIELD_SIZE', M.WHITEWATER_FIELD_SIZE === 64);
check('POP_SPEED', M.WHITEWATER_POP_SPEED === 5.0);
check('SPREAD_SPEED', M.WHITEWATER_SPREAD_SPEED === 4.0);
check('SHEET_FRACTION', M.WHITEWATER_SHEET_FRACTION === 0.06);
check('CARRY_RATE', M.WHITEWATER_CARRY_RATE === 4.0);
check('3D SURFACE_BAND', M.WHITEWATER3D_SURFACE_BAND === 1.5);

// ---- 2D 場の演算子 -------------------------------------------------------------
const field = new Float32Array(N * N * 2);
for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
  field[(j * N + i) * 2] = i;       // vx = i
  field[(j * N + i) * 2 + 1] = j;   // vz = j
}
check('fieldAt 原点セル', M.whitewaterFieldAt(field, 0, 0).x === 0 && M.whitewaterFieldAt(field, 0, 0).y === 0);
check('fieldAt クランプ', M.whitewaterFieldAt(field, -5, 999).x === 0 && M.whitewaterFieldAt(field, -5, 999).y === 63);
check('渦度: 線形場は 0', near(M.whitewaterVorticity(field, 32, 32), 0));
const shear = new Float32Array(N * N * 2);
for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) shear[(j * N + i) * 2 + 1] = i * 2;
check('渦度: せん断場は 2', near(M.whitewaterVorticity(shear, 32, 32), 2));
check('渦度: 端でも span 補正で 2', near(M.whitewaterVorticity(shear, 0, 32), 2));
check('渦度: 範囲外 i でも有限', Number.isFinite(M.whitewaterVorticity(shear, -1, 32)));
check('発散: 線形場は 2', near(M.whitewaterDivergence(field, 32, 32), 2));
check('ソース: 静水は 0', M.whitewaterSource(new Float32Array(N * N * 2), 10, 10) === 0);
check('フォーム因子', M.whitewaterFoamFactor(0, 1) === 0 && M.whitewaterFoamFactor(1, 1) === 0
  && M.whitewaterFoamFactor(1.5, 1) === 0.5 && M.whitewaterFoamFactor(3, 1) === 1);
check('候補セルは範囲内', (() => {
  const c = M.whitewaterCandidateCell(7, 100);
  return c.i >= 0 && c.i < 64 && c.j >= 0 && c.j < 64;
})());
check('期待スポーン数: 静水は 0', M.whitewaterExpectedSpawns({
  field: new Float32Array(N * N * 2), tick: 1, threshold: 0.1, amount: 1, slots: 16,
}) === 0);
check('期待スポーン数: 強い場ではスロット数', M.whitewaterExpectedSpawns({
  field: shear, tick: 1, threshold: 0.1, amount: 1, slots: 16,
}) === 16);
check('uv 往復', (() => {
  const w = M.whitewaterWorldFromFieldUv(0.25, 0.75, 2, 3);
  const uv = M.whitewaterFieldUvFromWorld(w.x, w.z, 2, 3);
  return near(uv.u, 0.25) && near(uv.v, 0.75);
})());
check('スポーン寿命の範囲', (() => {
  const life = M.whitewaterSpawnLife(3, 10, 100);
  return life >= 60 && life < 140;
})());

// ---- 3D 演算子 ------------------------------------------------------------------
const n3 = 4;
const vel = new Float32Array(n3 * n3 * n3 * 3);
for (let z = 0; z < n3; z++) for (let y = 0; y < n3; y++) for (let x = 0; x < n3; x++) {
  vel[((z * n3 + y) * n3 + x) * 3 + 2] = x * 10; // vz = 10x
}
const curl = M.whitewater3dCurl(vel, n3, 1, 1, 1);
check('3D curl: y 成分は -10', near(curl.y, -10) && near(curl.x, 0) && near(curl.z, 0));
const curl1 = M.whitewater3dCurl(new Float32Array(3), 1, 0, 0, 0);
check('3D curl: 単一セルでも有限', Number.isFinite(curl1.x) && Number.isFinite(curl1.y) && Number.isFinite(curl1.z));
const phiRamp = new Float32Array(n3 * n3 * n3);
for (let z = 0; z < n3; z++) for (let y = 0; y < n3; y++) for (let x = 0; x < n3; x++) {
  phiRamp[(z * n3 + y) * n3 + x] = x;
}
const normal = M.whitewater3dNormal(phiRamp, n3, 1, 1, 1);
check('3D 法線は +X', near(normal.x, 1) && near(normal.y, 0) && near(normal.z, 0));
const normal1 = M.whitewater3dNormal(new Float32Array([5]), 1, 0, 0, 0);
check('3D 法線: 単一セルはゼロ', normal1.x === 0 && normal1.y === 0 && normal1.z === 0);
check('3D ソース', near(M.whitewater3dSource(vel, n3, 1, 1, 1), 10));

// ---- 3D スポーン判定の境界 ---------------------------------------------------------
const spawnArgs = (phiVal, chiVal, amount) => ({
  vel,
  phi: new Float32Array(n3 * n3 * n3).fill(phiVal),
  chi: new Float32Array(n3 * n3 * n3).fill(chiVal),
  n: n3, wwIdx: 5, tick: 10, threshold: 1, amount, halfExtent: 2, velScale: 1,
});
check('帯の端 phi=1.5 は帯内', M.whitewater3dSpawnDecision(spawnArgs(1.5, 1, 1)).factor === 1);
check('帯の外 phi=10 は factor 0', M.whitewater3dSpawnDecision(spawnArgs(10, 1, 1)).factor === 0);
check('chi 不足は factor 0', M.whitewater3dSpawnDecision(spawnArgs(0, 0.4, 1)).factor === 0);
check('ゲートちょうどではスポーンしない', (() => {
  const gate = M.whitewaterSpawnGate(5, 10);
  return M.whitewater3dSpawnDecision(spawnArgs(0, 1, gate)).spawned === false;
})());
check('ゲートより大きければスポーン', M.whitewater3dSpawnDecision(spawnArgs(0, 1, 1)).spawned === (M.whitewaterSpawnGate(5, 10) < 1));
check('3D 期待スポーン数: 帯内・強い場', M.whitewater3dExpectedSpawns({
  vel, phi: new Float32Array(n3 * n3 * n3).fill(0), chi: new Float32Array(n3 * n3 * n3).fill(1),
  n: n3, tick: 1, threshold: 1, amount: 1, slots: 8,
}) === 8);
check('3D 期待スポーン数: 帯外は 0', M.whitewater3dExpectedSpawns({
  vel, phi: new Float32Array(n3 * n3 * n3).fill(10), chi: new Float32Array(n3 * n3 * n3).fill(1),
  n: n3, tick: 1, threshold: 1, amount: 1, slots: 8,
}) === 0);

console.log(`perfect-ts-whitewater: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

#!/usr/bin/env node
// perfect-ts-particle-life-behavior.test.mjs — 単位 #364
// PERFECT-TS-PARTICLELIFEBEHAVIOR
//
// 対象: lib/particleLifeBehavior.ts（捕食/逃避の行動力）の
// テスト強化。変異実測（2026-12-15）で生き残った19件を対象に、
// 既定値・種の循環・視界ゲートの境界・行動力を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-particle-life-behavior.test.mjs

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

const M = await load('lib/particleLifeBehavior.ts');
const D = M.DEFAULT_PARTICLE_LIFE_BEHAVIOR;

// ---- 既定値とクランプ -------------------------------------------------------------
check('既定 pursue/evade は 0', D.pursue === 0 && D.evade === 0);
check('既定 visionRange は 120', D.visionRange === 120);
check('既定 visionAngleDeg は 360', D.visionAngleDeg === 360);
check('clamp pursue', M.clampBehaviorPursue(-1) === 0 && M.clampBehaviorPursue(NaN) === 0 && M.clampBehaviorPursue(2) === 2);
check('clamp visionAngle', M.clampVisionAngle(NaN) === 360 && M.clampVisionAngle(0) === 1 && M.clampVisionAngle(999) === 360);

// ---- 種の循環と係数 ------------------------------------------------------------------
check('prey は次', M.preySpeciesOf(0, 5) === 1 && M.preySpeciesOf(1, 5) === 2 && M.preySpeciesOf(4, 5) === 0);
check('predator は前', M.predatorSpeciesOf(0, 5) === 4 && M.predatorSpeciesOf(3, 5) === 2);
check('種数 0/1 は 2 扱い', M.preySpeciesOf(0, 0) === 1 && M.preySpeciesOf(1, 1) === 0);
check('pursue 係数', M.pursueCoefficient(0, 1, 5) === 1 && M.pursueCoefficient(0, 2, 5) === 0 && M.pursueCoefficient(0, 0, 5) === 0);
check('evade 係数', M.evadeCoefficient(0, 4, 5) === 1 && M.evadeCoefficient(0, 1, 5) === 0);

// ---- 視界ゲート ------------------------------------------------------------------------
const sees = M.visionSees;
check('正面は見える', sees({ x: 5, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 120, 90, 10) === true);
check('真後ろは見えない', sees({ x: -5, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 120, 90, 10) === false);
check('360度は真後ろも見える', sees({ x: -5, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 120, 360, 10) === true);
check('visionRange 0 は fallback を使う', sees({ x: 5, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 0, 360, 10) === true);
check('fallback の外は見えない', sees({ x: 15, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 0, 360, 10) === false);
check('距離ちょうど 0.001 は見えない', sees({ x: 0.001, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 120, 360, 10) === false);
check('距離 0 は見えない', sees({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 120, 360, 10) === false);
check('静止時は円錐を飛ばす', sees({ x: -5, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 120, 90, 10) === true);
check('速度ちょうど 0.01 は円錐判定する', sees({ x: -5, y: 0, z: 0 }, { x: 0.01, y: 0, z: 0 }, 120, 90, 10) === false);
check('円錐の境界ちょうどは見える', (() => {
  const t = Math.cos(Math.PI / 2); // angle 180 の閾値 cos(90°)
  return sees({ x: t, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 120, 180, 10) === true;
})());
check('円錐の外は見えない', sees({ x: 1, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 120, 90, 10) === false);

// ---- 行動力 -----------------------------------------------------------------------------
const self = { pos: { x: 0, y: 0, z: 0 }, vel: { x: 1, y: 0, z: 0 }, species: 0 };
const opts = { pursue: 2, evade: 0, visionRange: 120, visionAngleDeg: 360, meanderAmount: 0, meanderScale: 1 };
const force = (others, o) => M.particleLifeBehaviorForce(self, others, 5, 10, o);
check('獲物へ引かれる', near(force([{ pos: { x: 6.5, y: 0, z: 0 }, species: 1 }], opts).x, 2));
check('捕食者から逃げる', near(force([{ pos: { x: 6.5, y: 0, z: 0 }, species: 4 }], { ...opts, pursue: 0, evade: 3 }).x, -3));
check('無関係な種は無視', force([{ pos: { x: 6.5, y: 0, z: 0 }, species: 2 }], { ...opts, evade: 3 }).x === 0);
check('両方 0 はゼロ', force([{ pos: { x: 6.5, y: 0, z: 0 }, species: 1 }], { ...opts, pursue: 0 }).x === 0);
check('近すぎる（beta 内）は無視', force([{ pos: { x: 2, y: 0, z: 0 }, species: 1 }], opts).x === 0);
check('半径の外は無視', force([{ pos: { x: 10, y: 0, z: 0 }, species: 1 }], opts).x === 0);

console.log(`perfect-ts-particle-life-behavior: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

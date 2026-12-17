#!/usr/bin/env node
// perfect-ts-adaptive-step-control.test.mjs — 単位 #362
// PERFECT-TS-ADAPTIVESTEPCONTROL
//
// 対象: lib/adaptiveStepControl.ts（誤差推定と dt 決定）の
// テスト強化。変異実測（2026-12-15）で生き残った27件を対象に、
// 推定器とパラメータ検証の境界を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-adaptive-step-control.test.mjs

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
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/adaptiveStepControl.ts');

// ---- 残差誤差の推定 -----------------------------------------------------------------
check('空履歴は例外', throws(() => M.estimateResidualError([])));
check('単一残差は収縮証拠なし', (() => {
  const r = M.estimateResidualError([2]);
  return r.sampleCount === 1 && r.finalResidual === 2 && r.reductionRatio === 1
    && r.estimatedRemainingError === Infinity && r.contracting === false;
})());
check('半減履歴', (() => {
  const r = M.estimateResidualError([4, 2, 1]);
  return r.finalResidual === 1 && near(r.reductionRatio, 0.5)
    && near(r.estimatedRemainingError, 1) && r.contracting === true;
})());
check('最終残差 0', (() => {
  const r = M.estimateResidualError([1, 0]);
  return r.reductionRatio === 0 && r.estimatedRemainingError === 0 && r.contracting === true;
})());
check('途中の 0 は組に数えない', (() => {
  const r = M.estimateResidualError([0, 1]);
  return r.reductionRatio === 1 && r.contracting === false && r.estimatedRemainingError === Infinity;
})());
check('比 1 は収縮でない', (() => {
  const r = M.estimateResidualError([1, 1]);
  return r.reductionRatio === 1 && r.contracting === false;
})());
check('負の残差は例外', throws(() => M.estimateResidualError([-1, 0.5])));
check('NaN 残差は例外', throws(() => M.estimateResidualError([NaN, 0.5])));
check('無限大残差は例外', throws(() => M.estimateResidualError([1, Infinity])));
check('1 未満の残差は有効', M.estimateResidualError([0.5]).finalResidual === 0.5);

// ---- 状態差とステップ二重化 -------------------------------------------------------------
const diff = M.estimateStateDifferenceError([0, 0], [3, 4]);
check('状態差 RMS', near(diff.rmsDifference, Math.sqrt(12.5)) && diff.maxDifference === 4 && diff.count === 2);
check('状態差 相対 RMS', near(diff.relativeRms, 1));
check('長さ不一致は例外', throws(() => M.estimateStateDifferenceError([1], [1, 2])));
check('空状態は例外', throws(() => M.estimateStateDifferenceError([], [])));
const doubling = M.estimateStepDoublingError([0, 0], [3, 4], 2);
check('ステップ二重化の割算', near(doubling.rmsDifference, Math.sqrt(12.5) / 3) && near(doubling.maxDifference, 4 / 3));
check('order 0 は例外', throws(() => M.estimateStepDoublingError([0], [1], 0)));
check('order NaN は例外', throws(() => M.estimateStepDoublingError([0], [1], NaN)));

// ---- パラメータ検証 -----------------------------------------------------------------------
const resolve = (p) => M.resolveAdaptiveStepParams({ tolerance: 1, ...p });
check('既定値', (() => {
  const p = resolve({});
  return p.safety === 0.9 && p.minFactor === 0.2 && p.maxFactor === 2 && p.order === 2 && p.deadband === 1.1;
})());
check('tolerance 0 は例外', throws(() => M.resolveAdaptiveStepParams({ tolerance: 0 })));
check('tolerance NaN は例外', throws(() => M.resolveAdaptiveStepParams({ tolerance: NaN })));
check('safety 0 は例外', throws(() => resolve({ safety: 0 })));
check('safety NaN は例外', throws(() => resolve({ safety: NaN })));
check('minFactor 0 は例外', throws(() => resolve({ minFactor: 0 })));
check('minFactor NaN は例外', throws(() => resolve({ minFactor: NaN })));
check('maxFactor 0.5 は例外', throws(() => resolve({ maxFactor: 0.5 })));
check('maxFactor NaN は例外', throws(() => resolve({ maxFactor: NaN })));

// ---- dt 決定 --------------------------------------------------------------------------------
const decide = (errorEstimate) => M.decideAdaptiveStep({
  errorEstimate, dt: 0.1, params: { tolerance: 1 },
});
check('誤差 0 は最大成長', (() => {
  const d = decide(0);
  return d.accepted === true && d.action === 'grow' && d.factor === 2 && near(d.nextDt, 0.2);
})());
check('許容超過は棄却', (() => {
  const d = decide(2);
  return d.accepted === false && d.action === 'reject' && d.factor < 1;
})());
check('小さい誤差は成長', decide(0.5).action === 'grow');
check('境界付近は縮小', decide(1).action === 'shrink');

console.log(`perfect-ts-adaptive-step-control: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

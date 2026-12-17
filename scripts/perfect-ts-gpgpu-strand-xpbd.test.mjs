#!/usr/bin/env node
// perfect-ts-gpgpu-strand-xpbd.test.mjs — 単位 #352
// PERFECT-TS-GPGPUSTRANDXPBD
//
// 対象: lib/gpgpuStrandXpbd.ts（ストランド束 XPBD ツイン）の
// テスト強化。変異実測（2026-12-15）で生き残った23件を対象に、
// 既定値・パラメータ境界・ステップの不変条件を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-strand-xpbd.test.mjs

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

const M = await load('lib/gpgpuStrandXpbd.ts');
const D = M.STRAND_BUNDLE_DEFAULTS;

// ---- 既定値 -------------------------------------------------------------------
check('既定 strandCount', D.strandCount === 64);
check('既定 particlesPerStrand', D.particlesPerStrand === 9);
check('既定 segmentLength', D.segmentLength === 10);
check('既定 rootSpacing', D.rootSpacing === 12);
check('既定 rootY', D.rootY === 0);
check('既定 stretchStiffness', D.stretchStiffness === 1.0);

// ---- 生成 -----------------------------------------------------------------------
const st = M.createStrandBundle({ strandCount: 1, particlesPerStrand: 3, segmentLength: 1, substeps: 1, iterations: 1, damping: 0 });
check('count', st.count === 3);
check('根は固定・他は自由', st.invMasses[0] === 0 && st.invMasses[1] === 1 && st.invMasses[2] === 1);
check('初期の根と先端', M.strandRootPosition(st, 0).join(',') === '0,0,0' && M.strandTipPosition(st, 0).join(',') === '0,-2,0');
check('初期ひずみは 0', M.strandMaxStrain(st) === 0);
const grid = M.createStrandBundle({ strandCount: 4, particlesPerStrand: 2 });
check('根グリッド配置', M.strandRootPosition(grid, 0).join(',') === '-6,0,-6' && M.strandRootPosition(grid, 3).join(',') === '6,0,6');
check('segmentLength 0 は既定へ', M.createStrandBundle({ strandCount: 1, particlesPerStrand: 2, segmentLength: 0 }).params.segmentLength === 10);
check('segmentLength NaN は既定へ', M.createStrandBundle({ strandCount: 1, particlesPerStrand: 2, segmentLength: NaN }).params.segmentLength === 10);
check('segmentLength 負は既定へ', M.createStrandBundle({ strandCount: 1, particlesPerStrand: 2, segmentLength: -3 }).params.segmentLength === 10);

// ---- ステップ ---------------------------------------------------------------------
M.stepStrandBundle(st, { wind: [0, 0, 0], gravityY: -10 }, 0.1);
check('重力で先端が下がる（参照値）', near(M.strandTipPosition(st, 0)[1], -2.00500011));
check('根は動かない', M.strandRootPosition(st, 0).join(',') === '0,0,0');
check('全て有限', M.strandAllFinite(st) === true);
check('ハッシュ参照値', M.strandBundleHash(st) === 'da415431');
const before = Array.from(st.positions);
M.stepStrandBundle(st, { wind: [0, 0, 0], gravityY: -10 }, 0);
check('dt=0 は無操作', st.positions.every((v, i) => v === before[i]));
M.stepStrandBundle(st, { wind: [0, 0, 0], gravityY: -10 }, NaN);
check('dt=NaN は無操作で有限', st.positions.every((v, i) => v === before[i]) && M.strandAllFinite(st));

// ---- スクラッチ再利用 ---------------------------------------------------------------
const scratch = new Float32Array(st.count);
st.distLambda = scratch;
M.stepStrandBundle(st, { wind: [0, 0, 0], gravityY: -10 }, 0.1);
check('distLambda は再利用される', st.distLambda === scratch);
st.jointLambda = new Float32Array(1);
M.stepStrandBundle(st, { wind: [0, 0, 0], gravityY: -10 }, 0.1);
check('長さ違いの jointLambda は張り替わる', st.jointLambda.length === st.count);
const fresh = M.createStrandBundle({ strandCount: 1, particlesPerStrand: 2 });
M.stepStrandBundle(fresh, { wind: [0, 0, 0], gravityY: -10 }, 0.1);
check('スクラッチは遅延生成される', fresh.distLambda.length === fresh.count && fresh.jointLambda.length === fresh.count);

// ---- 両端固定の制約 -------------------------------------------------------------------
const pinned = M.createStrandBundle({ strandCount: 1, particlesPerStrand: 3, segmentLength: 1 });
pinned.invMasses.fill(0);
pinned.positions[4] = -3; // 中間粒子を引き伸ばす
M.stepStrandBundle(pinned, { wind: [0, 0, 0], gravityY: -10 }, 0.1);
check('両端固定でも NaN にならない', M.strandAllFinite(pinned) === true && near(pinned.positions[4], -3));

// ---- ひずみと有限性 ---------------------------------------------------------------------
const badRest = M.createStrandBundle({ strandCount: 1, particlesPerStrand: 2 });
badRest.params.segmentLength = NaN;
check('rest NaN のひずみは 0', M.strandMaxStrain(badRest) === 0);
badRest.params.segmentLength = -5;
check('rest 負のひずみは 0', M.strandMaxStrain(badRest) === 0);
const nanState = M.createStrandBundle({ strandCount: 1, particlesPerStrand: 2 });
nanState.positions[0] = NaN;
check('NaN 位置は有限でない', M.strandAllFinite(nanState) === false);

console.log(`perfect-ts-gpgpu-strand-xpbd: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

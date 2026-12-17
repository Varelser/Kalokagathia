#!/usr/bin/env node
// perfect-ts-terrain-heightfield.test.mjs — 単位 #367
// PERFECT-TS-TERRAINHEIGHTFIELD
//
// 対象: lib/terrainHeightfield.ts（侵食地形の公開高さ場）の
// テスト強化。変異実測（2026-12-15）で生き残った9件を対象に、
// 公開条件・キャッシュ・双線形サンプルの境界を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-terrain-heightfield.test.mjs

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

const M = await load('lib/terrainHeightfield.ts');
const D = await load('lib/appStateConfigDefaults.ts');

// ---- 双線形サンプル（手組みの場） ---------------------------------------------------------
const heights = new Float32Array(16);
for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) heights[row * 4 + col] = col * col + row * 10;
const field = { size: 4, extent: 3, step: 2, heights, worldScale: 1 };
check('左下隅', M.sampleTerrainHeightfield(field, -3, -3) === 0);
check('右上隅', M.sampleTerrainHeightfield(field, 3, 3) === 39);
check('左上隅', M.sampleTerrainHeightfield(field, -3, 3) === 30);
check('右下隅', M.sampleTerrainHeightfield(field, 3, -3) === 9);
check('中心は双線形', near(M.sampleTerrainHeightfield(field, 0, 0), 17.5));
check('範囲外は端へクランプ', M.sampleTerrainHeightfield(field, -100, -100) === 0
  && M.sampleTerrainHeightfield(field, 100, 100) === 39);
const flat = { size: 4, extent: 3, step: 2, heights: new Float32Array(16).fill(5), worldScale: 1 };
check('平坦な場の法線', JSON.stringify(M.terrainHeightfieldNormal(flat, 0, 0)) === '[0,1,0]');

// ---- 公開条件とキャッシュ -------------------------------------------------------------------
const base = {
  ...D.DEFAULT_CONFIG,
  gpgpuMorphTerrainErosionWater: 0.5,
  gpgpuMorphTerrainErosionDroplets: 10,
  gpgpuTerrainMeshTunnel: false,
  gpgpuMorphScale: 1,
  gpgpuBounceRadius: 1,
};
const published = M.getTerrainHeightfield(base);
check('侵食ありで公開される', published !== null && published.size === 129);
check('worldScale は 0.48', published !== null && near(published.worldScale, 0.48));
check('同じ設定はキャッシュ同一物', M.getTerrainHeightfield(base) === published);
check('スケール 0 は null', M.getTerrainHeightfield({ ...base, gpgpuMorphScale: 0 }) === null);
check('スケール NaN は null', M.getTerrainHeightfield({ ...base, gpgpuMorphScale: NaN }) === null);
check('トンネルは null', M.getTerrainHeightfield({ ...base, gpgpuTerrainMeshTunnel: true }) === null);
const doubled = M.getTerrainHeightfield({ ...base, gpgpuBounceRadius: 2 });
check('スケール倍で高さも倍', doubled !== null && published !== null
  && near(doubled.heights[8000], published.heights[8000] * 2, 1e-6)
  && near(doubled.heights[0], published.heights[0] * 2, 1e-6)
  && near(doubled.extent, published.extent * 2));

console.log(`perfect-ts-terrain-heightfield: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

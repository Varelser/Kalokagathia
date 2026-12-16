#!/usr/bin/env node
// perfect-ts-noise-field-map.test.mjs — 単位 #360 PERFECT-TS-NOISEFIELDMAP
//
// 対象: lib/noiseFieldMap.ts（ノイズ場マップ）のテスト強化。
// 変異実測（2026-12-15）で生き残った22件を対象に、ハッシュと
// 場の参照値・種類の読み替え・クランプ群を固定する。
// 参照値は製品形の実測値（決定的な純関数）。
//
// Run: node scripts/perfect-ts-noise-field-map.test.mjs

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

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/noiseFieldMap.ts');

// ---- 定数とオフセット ---------------------------------------------------------
check('EVOLVE_DIR', M.NOISE_FIELD_EVOLVE_DIR[0] === 0.31 && M.NOISE_FIELD_EVOLVE_DIR[1] === 0.47 && M.NOISE_FIELD_EVOLVE_DIR[2] === 0.19);
check('オフセット参照値', (() => {
  const o = M.noiseFieldOffset(10, 2);
  return near(o[0], 6.2) && near(o[1], 9.4) && near(o[2], 3.8);
})());
check('evolve 0 はゼロ', M.noiseFieldOffset(100, 0).every((v) => v === 0));
check('負の時刻は 0 に丸まる', M.noiseFieldOffset(-5, 2).every((v) => v === 0));

// ---- ハッシュと場の参照値 -------------------------------------------------------
check('hash3 原点', M.noiseFieldHash3(0, 0, 0).every((v) => v === -1));
check('hash3 参照値', (() => {
  const h = M.noiseFieldHash3(1, 2, 3);
  return near(h[0], -0.19458209106778668) && near(h[1], -0.1598211893106054) && near(h[2], -0.09330172589443464);
})());
check('格子点では場は 0', M.noiseFieldValue(2, 3, 4) === 0 && M.noiseFieldValue(0, 0, 0) === 0);
check('場の参照値1', near(M.noiseFieldValue(0.3, 0.7, 0.1), 0.18420803806908723));
check('場の参照値2', near(M.noiseFieldValue(1.25, 2.5, 3.75), 0.29777656613370102));

// ---- 種類 ----------------------------------------------------------------------
check('種類の一覧', JSON.stringify(M.NOISE_MAP_KINDS) === JSON.stringify(['perlin', 'ridge', 'turbulence']));
check('normalize', M.normalizeNoiseMapKind('ridge') === 'ridge'
  && M.normalizeNoiseMapKind('turbulence') === 'turbulence'
  && M.normalizeNoiseMapKind('bogus') === 'perlin'
  && M.normalizeNoiseMapKind(undefined) === 'perlin');
check('種類インデックス', M.noiseMapKindIndex('perlin') === 0 && M.noiseMapKindIndex('turbulence') === 1 && M.noiseMapKindIndex('ridge') === 2);
check('octave 読み替え', M.noiseFieldOctaveValue(-0.3, 'perlin') === -0.3
  && M.noiseFieldOctaveValue(-0.3, 'turbulence') === 0.3
  && near(M.noiseFieldOctaveValue(-0.3, 'ridge'), 0.7)
  && near(M.noiseFieldOctaveValue(0.3, 'ridge'), 0.7));

// ---- サンプル ---------------------------------------------------------------------
check('格子点 perlin は 0.5', M.sampleNoiseField01(200, 300, 400, 0.01, 0, 0) === 0.5);
check('格子点 turbulence は 0', M.sampleNoiseField01(200, 300, 400, 0.01, 0, 0, 'turbulence') === 0);
check('格子点 ridge は 1', M.sampleNoiseField01(200, 300, 400, 0.01, 0, 0, 'ridge') === 1);
check('サンプル参照値 perlin 1oct', near(M.sampleNoiseField01(30, 70, 10, 0.01, 0, 0), 0.5921040190345437));
check('サンプル参照値 perlin 2oct', near(M.sampleNoiseField01(30, 70, 10, 0.01, 0, 0, 'perlin', 2), 0.5627546431765576));
check('サンプル参照値 turbulence', near(M.sampleNoiseField01(30, 70, 10, 0.01, 0, 0, 'turbulence', 1), 0.18420803806908734));
check('未知の種類は perlin 扱い', near(M.sampleNoiseField01(30, 70, 10, 0.01, 0, 0, 'bogus'), 0.5921040190345437));

// ---- クランプ群 ---------------------------------------------------------------------
const clampCases = [
  ['clampNoiseMapScale', M.clampNoiseMapScale, 0.01, 0.05, 0.1, 0.0005],
  ['clampNoiseMapEvolve', M.clampNoiseMapEvolve, 0, 2, 4, 0],
  ['clampNoiseFieldSupplyTime', M.clampNoiseFieldSupplyTime, 0, 100, 3600, 0],
  ['clampNoiseMapAmount', M.clampNoiseMapAmount, 0, 0.5, 1, 0],
  ['clampNoiseMapOctaves', M.clampNoiseMapOctaves, 1, 3, 5, 1],
];
for (const [name, fn, dflt, mid, hi, lo] of clampCases) {
  check(`${name} undefined は既定`, fn(undefined) === dflt);
  check(`${name} NaN は既定`, fn(NaN) === dflt);
  check(`${name} 文字列は既定`, fn('1') === dflt);
  check(`${name} 範囲内はそのまま`, fn(mid) === mid);
  check(`${name} 上限`, fn(1e9) === hi);
  check(`${name} 下限`, fn(-1e9) === lo);
}
check('octaves は丸める', M.clampNoiseMapOctaves(2.6) === 3 && M.clampNoiseMapOctaves(2.4) === 2);

console.log(`perfect-ts-noise-field-map: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

#!/usr/bin/env node
// perfect-ts-gpgpurandom.test.mjs — テスト強化単位 PERFECT-TS-GPGPURANDOM（仮名称）
//
// 目的: lib/gpgpuRandom.ts の公開関数 dmHash11 / mulberry32 /
// channelHash / shaderSeedActive / resolveShaderSeedPhase と
// GLSL 正本文 (DM_HASH11_GLSL / DM_HASH11_GLSL_INDENTED) の
// 振る舞いを固定する新規テスト。変異実測 (strata-apply-readonly-2)
// で本モジュールのスコアは 0.286 (4/14) で、dmHash11 の定数
// (0.1031 / 0.1030 / 0.0973 / 33.33) と mulberry32 の内部定数
// (>>> 0 / | 0 / >>> 15) を変える変異が、乱数列を固定するテストが
// 対応テスト側に無いため生き残っていた。本テストは現行実装の
// 出力を正確な数値で固定する (ハッシュと PRNG は「値を変えない」
// ことがモジュール冒頭で契約として明記されている)。
// shaderSeedActive の NaN / Infinity の扱いも押さえる。
//
// 固定値は 2026-12-15 に現行実装 (本家ツリーと sha256 一致を
// 確認した mini 隔離コピー) で実測したもの。
//
// Run: node scripts/perfect-ts-gpgpurandom.test.mjs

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

const R = await load('lib/gpgpuRandom.ts');

// ---- dmHash11: 出力の正確な固定 (定数 0.1031 / 0.1030 / 0.0973 / 33.33) --
{
  check('dmHash11(0) は 0', R.dmHash11(0) === 0);
  check('dmHash11(1) の固定値', R.dmHash11(1) === 0.84639436015868341);
  check('dmHash11(2) の固定値', R.dmHash11(2) === 0.42554683308890162);
  check('dmHash11(0.5) の固定値', R.dmHash11(0.5) === 0.30445311590574420);
  check('dmHash11(123.456) の固定値', R.dmHash11(123.456) === 0.16744907837801293);
  check('dmHash11(1000) の固定値', R.dmHash11(1000) === 0.72556799998420729);
  check('dmHash11(-3.25) の固定値 (負入力は fract で [0,1) に畳まれる)',
    R.dmHash11(-3.25) === 0.89173686009962694);
  let inRange = true;
  let deterministic = true;
  for (let i = -50; i <= 200; i++) {
    const v = R.dmHash11(i * 0.37);
    if (!(v >= 0 && v < 1)) inRange = false;
    if (R.dmHash11(i * 0.37) !== v) deterministic = false;
  }
  check('dmHash11: グリッド上で常に [0, 1)', inRange);
  check('dmHash11: 同一入力は同一出力 (決定的)', deterministic);
}

// ---- mulberry32: ストリームの正確な固定 (>>> 0 / | 0 / >>> 15) ----
{
  const stream = (seed, n) => {
    const r = R.mulberry32(seed);
    return Array.from({ length: n }, () => r());
  };
  check('mulberry32(0) の先頭5件',
    JSON.stringify(stream(0, 5)) === JSON.stringify([
      0.26642920868471265, 0.00032974570058286190, 0.22327202744781971,
      0.14620214793831110, 0.46732782293111086,
    ]));
  check('mulberry32(1) の先頭5件',
    JSON.stringify(stream(1, 5)) === JSON.stringify([
      0.62707394058816135, 0.0027357211802154779, 0.52744703995995224,
      0.98105096747167408, 0.96837789821438491,
    ]));
  check('mulberry32(42) の先頭5件',
    JSON.stringify(stream(42, 5)) === JSON.stringify([
      0.60110375192016363, 0.44829055899754167, 0.85246579349040985,
      0.66973404143936932, 0.17481389874592423,
    ]));
  check('mulberry32(-1) の先頭5件 (負シードは >>> 0 で符号なし化)',
    JSON.stringify(stream(-1, 5)) === JSON.stringify([
      0.89642261411063373, 0.18947825673967600, 0.71565267816185951,
      0.94405990932136774, 0.84523643157444894,
    ]));
  check('mulberry32(123456789) の先頭5件',
    JSON.stringify(stream(123456789, 5)) === JSON.stringify([
      0.25779074383899570, 0.97077211155556142, 0.78532801428809762,
      0.20616457983851433, 0.30307188746519387,
    ]));
  const r = R.mulberry32(7);
  let inRange = true;
  for (let i = 0; i < 10000; i++) {
    const v = r();
    if (!(v >= 0 && v < 1)) inRange = false;
  }
  check('mulberry32: 10000 件すべて [0, 1)', inRange);
  check('mulberry32: 同じシードの2系統は一致する',
    JSON.stringify(stream(99, 10)) === JSON.stringify(stream(99, 10)));
  check('mulberry32: 違うシードは違う流れになる',
    JSON.stringify(stream(1, 5)) !== JSON.stringify(stream(2, 5)));
}

// ---- channelHash --------------------------------------------------
{
  check('channelHash(0, n) は dmHash11(n) と一致', R.channelHash(0, 5) === R.dmHash11(5));
  check('channelHash(1, 0) の固定値 (塩 1013.77)', R.channelHash(1, 0) === 0.22852595579024637);
  check('channelHash(2, 5) の固定値', R.channelHash(2, 5) === 0.74712156440455146);
  check('channelHash: チャンネルが違えば値が違う', R.channelHash(1, 3) !== R.channelHash(2, 3));
}

// ---- shaderSeedActive / resolveShaderSeedPhase --------------------
{
  check('shaderSeedActive: キー無しは false', R.shaderSeedActive({}) === false);
  check('shaderSeedActive: 0 は false (既定=レガシー)', R.shaderSeedActive({ gpgpuShaderSeed: 0 }) === false);
  check('shaderSeedActive: 正の有限値は true', R.shaderSeedActive({ gpgpuShaderSeed: 5 }) === true);
  check('shaderSeedActive: 負の有限値も true', R.shaderSeedActive({ gpgpuShaderSeed: -2.5 }) === true);
  check('shaderSeedActive: NaN は false', R.shaderSeedActive({ gpgpuShaderSeed: NaN }) === false);
  check('shaderSeedActive: Infinity は false', R.shaderSeedActive({ gpgpuShaderSeed: Infinity }) === false);
  check('shaderSeedActive: -Infinity は false', R.shaderSeedActive({ gpgpuShaderSeed: -Infinity }) === false);
  check('resolveShaderSeedPhase: 無効時は 0', R.resolveShaderSeedPhase({}) === 0);
  check('resolveShaderSeedPhase: シード 0 では 0', R.resolveShaderSeedPhase({ gpgpuShaderSeed: 0 }) === 0);
  check('resolveShaderSeedPhase: NaN では 0', R.resolveShaderSeedPhase({ gpgpuShaderSeed: NaN }) === 0);
  check('resolveShaderSeedPhase: シード 2 は 2 * 17.1717 = 34.3434',
    R.resolveShaderSeedPhase({ gpgpuShaderSeed: 2 }) === 34.3434);
  check('resolveShaderSeedPhase: シード 0.5 は 8.58585',
    R.resolveShaderSeedPhase({ gpgpuShaderSeed: 0.5 }) === 8.58585);
}

// ---- GLSL 正本文 ---------------------------------------------------
{
  const expected = 'float dmHash11(float n) {\n'
    + '  vec3 p3 = fract(vec3(n) * vec3(0.1031, 0.1030, 0.0973));\n'
    + '  p3 += dot(p3, p3.yxz + 33.33);\n'
    + '  return fract((p3.x + p3.y) * p3.z);\n'
    + '}\n';
  check('DM_HASH11_GLSL は正本文とバイト一致', R.DM_HASH11_GLSL === expected);
  const expectedIndented = expected.split('\n')
    .map((line) => (line.length > 0 ? `  ${line}` : line)).join('\n');
  check('DM_HASH11_GLSL_INDENTED は正本の字下げ導出と一致',
    R.DM_HASH11_GLSL_INDENTED === expectedIndented);
  check('DM_HASH11_GLSL_INDENTED は字下げ行で始まる',
    R.DM_HASH11_GLSL_INDENTED.startsWith('  float dmHash11(float n) {'));
}

// ---- summary ------------------------------------------------------
if (failures > 0) {
  console.error(`perfect-ts-gpgpurandom: ${checks - failures}/${checks} checks passed, ${failures} FAILED`);
  process.exit(1);
}
console.log(`perfect-ts-gpgpurandom: ${checks}/${checks} checks passed`);
console.log('ALL PASS');

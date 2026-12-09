#!/usr/bin/env node
// perfect-ts-presetpartial.test.mjs — テスト強化単位 PERFECT-TS-PRESETPARTIAL
// (単位IDは採番待ち・仮名称)
//
// 目的: lib/presetPartial.ts の変異テスト生き残り (変異 17 件中検出 5 件、
// スコア 0.294) を殺すための追加テスト。既存テスト
// layer1-wp10-reuse-units はグループ ID と gpgpu グループ適用しか
// 押さえておらず、以下が無検証だった:
//  (a) PARTIAL_GROUPS の label / description の正確な文言
//      (num_shift が 'Layer 1' -> 'Layer 2' 等へ書き換えても素通り)
//  (b) layer1 / audio グループの matches の || 結合
//      (logic_swap で && 化しても素通り)
//  (c) blendConfigs の数値判定・片側 undefined・境界 t = 0.5
//      (cmp_flip / logic_swap / num_shift が素通り)
//
// Run: node scripts/perfect-ts-presetpartial.test.mjs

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

const P = await load('lib/presetPartial.ts');

const groupById = (id) => P.PARTIAL_GROUPS.find((g) => g.id === id);

// ---- (a) group label / description wording (exact) -------------
check('layer1 label is exact', groupById('layer1').label === 'Layer 1 全体');
check('layer1 description is exact',
  groupById('layer1').description === 'Layer 1 の全パラメータ（共有の球半径・基本サイズ含む）');
check('layer2 label is exact', groupById('layer2').label === 'Layer 2 全体');
check('layer2 description is exact',
  groupById('layer2').description === 'Layer 2 の全パラメータ');
check('layer3 label is exact', groupById('layer3').label === 'Layer 3 全体');
check('layer3 description is exact',
  groupById('layer3').description === 'Layer 3 の全パラメータ');
check('all group labels are exact', JSON.stringify(P.PARTIAL_GROUPS.map((g) => g.label)) === JSON.stringify([
  '色・質感', '動き', '形・配置', 'ポストFX・画面',
  'Layer 1 全体', 'Layer 2 全体', 'Layer 3 全体', 'GPGPU 全体', '音反応',
]));
check('all group descriptions are exact', JSON.stringify(P.PARTIAL_GROUPS.map((g) => g.description)) === JSON.stringify([
  '色、不透明度、グロー、コントラストなど見た目の質感だけ',
  '流れ、速度、渦、重力、アトラクタなど運動だけ',
  '発生源、半径、広がり、粒子数、サイズなど形だけ',
  'ブルーム、ビネット、ノイズ、走査線など画面効果だけ',
  'Layer 1 の全パラメータ（共有の球半径・基本サイズ含む）',
  'Layer 2 の全パラメータ',
  'Layer 3 の全パラメータ',
  'GPGPU システムの全パラメータ',
  'オーディオ反応とシンセの設定',
]));

// ---- (b) group matches: || unions -------------------------------
const layer1 = groupById('layer1');
check('layer1 matches a layer1-prefixed key alone', layer1.matches('layer1Speed') === true);
check('layer1 matches a shared key alone (sphereRadius)', layer1.matches('sphereRadius') === true);
check('layer1 matches a shared key alone (baseSize)', layer1.matches('baseSize') === true);
check('layer1 matches a shared key alone (pulseAmplitude)', layer1.matches('pulseAmplitude') === true);
check('layer1 matches a shared key alone (pulseSpeed)', layer1.matches('pulseSpeed') === true);
check('layer1 matches a shared key alone (jitter)', layer1.matches('jitter') === true);
check('layer1 rejects an unrelated key', layer1.matches('layer2Speed') === false);

const audio = groupById('audio');
check('audio matches an audio-prefixed key alone', audio.matches('audioGain') === true);
check('audio matches an ambient-prefixed key alone', audio.matches('ambientLevel') === true);
check('audio matches a synth-prefixed key alone', audio.matches('synthPattern') === true);
check('audio rejects an unrelated key', audio.matches('layer1Speed') === false);

// groupKeyCount over the layer1 union: layer1-prefixed + shared keys
// count, unrelated keys do not.
check('groupKeyCount counts the layer1 union',
  P.groupKeyCount(
    { layer1Speed: 1, sphereRadius: 2, layer2Speed: 3 },
    new Set(['layer1']),
  ) === 2);
check('groupKeyCount counts the audio union',
  P.groupKeyCount(
    { audioGain: 1, ambientLevel: 2, synthPattern: 3, layer1Speed: 4 },
    new Set(['audio']),
  ) === 3);

// ---- (c) blendConfigs -------------------------------------------
// Custom (non-default) keys are used so that one-sided keys stay
// one-sided after normalizeConfig merges the defaults, and a
// number/string pair stays a mixed pair.

// Both numbers: linear interpolation (kills the typeof cmp_flip
// and the t num_shift on the discrete branch is irrelevant here).
{
  const out = P.blendConfigs({ zzNum: 10 }, { zzNum: 30 }, 0.25);
  check('blend lerps two numbers at t=0.25', out.zzNum === 15);
  const out2 = P.blendConfigs({ zzNum: 10 }, { zzNum: 30 }, 0.75);
  check('blend lerps two numbers at t=0.75', out2.zzNum === 25);
  const out3 = P.blendConfigs({ zzNum: 10 }, { zzNum: 30 }, 0);
  check('blend of two numbers at t=0 is A', out3.zzNum === 10);
  const out4 = P.blendConfigs({ zzNum: 10 }, { zzNum: 30 }, 1);
  check('blend of two numbers at t=1 is B', out4.zzNum === 30);
}

// Mixed number/string pair: NOT numeric interpolation; the
// discrete t < 0.5 rule applies (kills the typeof logic_swap,
// which would compute NaN).
{
  const lo = P.blendConfigs({ zzMix: 10 }, { zzMix: 'hello' }, 0.25);
  check('blend of number/string at t=0.25 takes A', lo.zzMix === 10);
  const hi = P.blendConfigs({ zzMix: 10 }, { zzMix: 'hello' }, 0.75);
  check('blend of number/string at t=0.75 takes B', hi.zzMix === 'hello');
}

// One-sided keys: the present side always wins, at any t
// (kills both undefined cmp_flips).
{
  const onlyB = P.blendConfigs({}, { zzOnlyB: 'B-value' }, 0.25);
  check('blend takes B for a B-only key at t=0.25', onlyB.zzOnlyB === 'B-value');
  const onlyB2 = P.blendConfigs({}, { zzOnlyB: 'B-value' }, 0.75);
  check('blend takes B for a B-only key at t=0.75', onlyB2.zzOnlyB === 'B-value');
  const onlyA = P.blendConfigs({ zzOnlyA: 'A-value' }, {}, 0.75);
  check('blend takes A for an A-only key at t=0.75', onlyA.zzOnlyA === 'A-value');
  const onlyA2 = P.blendConfigs({ zzOnlyA: 'A-value' }, {}, 0.25);
  check('blend takes A for an A-only key at t=0.25', onlyA2.zzOnlyA === 'A-value');
}

// Discrete boundary: t < 0.5 takes A, t >= 0.5 takes B — the
// exact boundary t = 0.5 belongs to B (kills the t <= 0.5
// cmp_flip and the t < 1.5 num_shift).
{
  const below = P.blendConfigs({ zzStr: 'A' }, { zzStr: 'B' }, 0.49);
  check('blend of strings at t=0.49 takes A', below.zzStr === 'A');
  const at = P.blendConfigs({ zzStr: 'A' }, { zzStr: 'B' }, 0.5);
  check('blend of strings at exactly t=0.5 takes B', at.zzStr === 'B');
  const above = P.blendConfigs({ zzStr: 'A' }, { zzStr: 'B' }, 0.75);
  check('blend of strings at t=0.75 takes B', above.zzStr === 'B');
}

// ---- summary ------------------------------------------------------
if (failures > 0) {
  console.error(`perfect-ts-presetpartial: ${checks - failures}/${checks} checks passed, ${failures} FAILED`);
  process.exit(1);
}
console.log(`perfect-ts-presetpartial: ${checks}/${checks} checks passed`);
console.log('ALL PASS');

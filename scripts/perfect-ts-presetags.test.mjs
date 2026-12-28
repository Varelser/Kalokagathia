#!/usr/bin/env node
// perfect-ts-presetags.test.mjs — テスト強化単位 PERFECT-TS-PRESETAGS
//
// 目的: lib/presetTags.ts の公開関数 getPresetTags /
// getPresetTagCounts の振る舞いを固定する新規テスト。本モジュールは
// 従来、製品のテスト群のどこからも import されておらず
// (変異実測 strata-apply-readonly で判明)、検証の当て先が無かった。
// 本テストは導出規則の全分岐・順序・重複排除と、
// getPresetTagCounts の集計・並び替え (件数降順、同数は名前順) を押さえる。
// 上限 4 件は表示側の規則 (getPresetDisplayTags) に限定され、導出は
// 全体を返す (#498・判定 2026-12-24 で再ピン。旧ピンは「導出が先頭
// 4 件に切る」形を固定していたが、その意味は表示へ移した。守る事実は
// 導出の全体の並びと表示の先頭 4 件で、assert の削除・弱化はない)。
//
// 仕様の正は実装の現行挙動。疑問点は直さず実施記録に残す。
//
// Run: node scripts/perfect-ts-presetags.test.mjs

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
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const T = await load('lib/presetTags.ts');

// PresetRecord の最小形: presetTags が読むのは config だけ。
// 既定は「どのタグ条件にも当たらない」設定で、overrides で差し替える。
const preset = (overrides = {}) => ({
  id: 'p-test',
  name: 'test',
  createdAt: '',
  updatedAt: '',
  config: {
    layer2Type: 'none',
    layer3Type: 'none',
    gpgpuSphEnabled: false,
    gpgpuGrainsEnabled: false,
    gpgpuVellumEnabled: false,
    gpgpuPyroEnabled: false,
    gpgpuFlipEnabled: false,
    gpgpuRigidEnabled: false,
    gpgpuFluidEnabled: false,
    gpgpuEnabled: false,
    gpgpuWebGPUEnabled: false,
    postKaleidoscopeEnabled: false,
    postSlitScanEnabled: false,
    postFeedbackEnabled: false,
    layer2GhostTrailEnabled: false,
    layer3GhostTrailEnabled: false,
    audioEnabled: false,
    postBloomEnabled: false,
    ...overrides,
  },
});
const tags = (overrides) => T.getPresetTags(preset(overrides));
const dispTags = (overrides) => T.getPresetDisplayTags(preset(overrides));

// ---- (a) 該当なし・空・欠けた項目 -------------------------------
check('no matching feature gives no tags', sameJson(tags({}), []));
check('an empty config object gives no tags',
  sameJson(T.getPresetTags({ id: 'x', name: 'x', config: {} }), []));
check('flags present while layer types are missing still tag',
  sameJson(T.getPresetTags({ id: 'x', name: 'x', config: { gpgpuSphEnabled: true } }), ['SPH']));
check('a preset without config throws (current behaviour)',
  (() => { try { T.getPresetTags({ id: 'x', name: 'x' }); return false; } catch { return true; } })());
check('a null preset throws (current behaviour)',
  (() => { try { T.getPresetTags(null); return false; } catch { return true; } })());

// ---- (b) Reaction: layer2 / layer3 のどちらでも -----------------
check('reaction_diffusion on layer2 gives Reaction',
  sameJson(tags({ layer2Type: 'reaction_diffusion' }), ['Reaction']));
check('reaction_diffusion on layer3 gives Reaction',
  sameJson(tags({ layer3Type: 'reaction_diffusion' }), ['Reaction']));
check('reaction_diffusion on both layers gives Reaction once',
  sameJson(tags({ layer2Type: 'reaction_diffusion', layer3Type: 'reaction_diffusion' }), ['Reaction']));

// ---- (c) Deposition: 対象タイプ全件・重複排除 --------------------
const DEPOSITION_TYPES = [
  'deposition_field',
  'stipple_field',
  'capillary_sheet',
  'percolation_sheet',
  'ink_bleed',
  'drift_glyph_dust',
  'sigil_dust',
  'seep_fracture',
  'corrosion_front',
  'biofilm_skin',
];
for (const type of DEPOSITION_TYPES) {
  check(`deposition type ${type} on layer2 gives Deposition`,
    sameJson(tags({ layer2Type: type }), ['Deposition']));
}
check('a deposition type on layer3 gives Deposition',
  sameJson(tags({ layer3Type: 'corrosion_front' }), ['Deposition']));
check('deposition types on both layers give Deposition once',
  sameJson(tags({ layer2Type: 'ink_bleed', layer3Type: 'biofilm_skin' }), ['Deposition']));
check('an unknown layer type gives no tags',
  sameJson(tags({ layer2Type: 'some_other_type', layer3Type: 'another_type' }), []));
check('Reaction precedes Deposition regardless of layer assignment',
  sameJson(tags({ layer2Type: 'ink_bleed', layer3Type: 'reaction_diffusion' }),
    ['Reaction', 'Deposition']));

// ---- (d) 各フラグ単独のタグ名 (正確なラベル) ----------------------
const FLAG_TAGS = [
  ['gpgpuSphEnabled', 'SPH'],
  ['gpgpuGrainsEnabled', 'Grains'],
  ['gpgpuVellumEnabled', 'Hypha'],
  ['gpgpuPyroEnabled', 'Phlox'],
  ['gpgpuFlipEnabled', 'FLIP'],
  ['gpgpuRigidEnabled', 'Stereos'],
  ['gpgpuFluidEnabled', 'Fluid Sim'],
  ['gpgpuEnabled', 'GPGPU'],
  ['gpgpuWebGPUEnabled', 'WebGPU'],
  ['postKaleidoscopeEnabled', 'Kaleidoscope'],
  ['postSlitScanEnabled', 'Slit Scan'],
  ['postFeedbackEnabled', 'Feedback'],
  ['audioEnabled', 'Audio'],
  ['postBloomEnabled', 'Bloom'],
];
for (const [key, label] of FLAG_TAGS) {
  check(`${key} alone gives exactly '${label}'`, sameJson(tags({ [key]: true }), [label]));
}
// Ghost Trails は layer2 / layer3 の OR 結合 (logic_swap の当て先)
check('layer2 ghost trail alone gives Ghost Trails',
  sameJson(tags({ layer2GhostTrailEnabled: true }), ['Ghost Trails']));
check('layer3 ghost trail alone gives Ghost Trails',
  sameJson(tags({ layer3GhostTrailEnabled: true }), ['Ghost Trails']));
check('both ghost trails give Ghost Trails once',
  sameJson(tags({ layer2GhostTrailEnabled: true, layer3GhostTrailEnabled: true }), ['Ghost Trails']));

// ---- (e) 順序と表示上限 4 件 --------------------------------------
const ALL_ON = {
  layer2Type: 'reaction_diffusion',
  layer3Type: 'ink_bleed',
  gpgpuSphEnabled: true,
  gpgpuGrainsEnabled: true,
  gpgpuVellumEnabled: true,
  gpgpuPyroEnabled: true,
  gpgpuFlipEnabled: true,
  gpgpuRigidEnabled: true,
  gpgpuFluidEnabled: true,
  gpgpuEnabled: true,
  gpgpuWebGPUEnabled: true,
  postKaleidoscopeEnabled: true,
  postSlitScanEnabled: true,
  postFeedbackEnabled: true,
  layer2GhostTrailEnabled: true,
  audioEnabled: true,
  postBloomEnabled: true,
};
check('all features on: derivation returns the full list in rule order',
  sameJson(tags(ALL_ON), [
    'Reaction', 'Deposition', 'SPH', 'Grains', 'Hypha', 'Phlox', 'FLIP',
    'Stereos', 'Fluid Sim', 'GPGPU', 'WebGPU', 'Kaleidoscope', 'Slit Scan',
    'Feedback', 'Ghost Trails', 'Audio', 'Bloom',
  ]));
check('all features on: display tags are capped at the first four in rule order',
  sameJson(dispTags(ALL_ON), ['Reaction', 'Deposition', 'SPH', 'Grains']));
check('a single tag is returned whole (slice lower bound is 0)',
  sameJson(tags({ layer2Type: 'reaction_diffusion' }), ['Reaction']));
check('exactly four tags are returned whole',
  sameJson(tags({
    gpgpuSphEnabled: true, gpgpuGrainsEnabled: true,
    gpgpuVellumEnabled: true, gpgpuPyroEnabled: true,
  }), ['SPH', 'Grains', 'Hypha', 'Phlox']));
check('five tags derive in full, in rule order',
  sameJson(tags({
    gpgpuEnabled: true, gpgpuWebGPUEnabled: true, postFeedbackEnabled: true,
    audioEnabled: true, postBloomEnabled: true,
  }), ['GPGPU', 'WebGPU', 'Feedback', 'Audio', 'Bloom']));
check('display cuts five tags to four, dropping the last in rule order',
  sameJson(dispTags({
    gpgpuEnabled: true, gpgpuWebGPUEnabled: true, postFeedbackEnabled: true,
    audioEnabled: true, postBloomEnabled: true,
  }), ['GPGPU', 'WebGPU', 'Feedback', 'Audio']));
check('later flags keep rule order (not config key order)',
  sameJson(tags({ postBloomEnabled: true, audioEnabled: true, postKaleidoscopeEnabled: true }),
    ['Kaleidoscope', 'Audio', 'Bloom']));
check('Ghost Trails sits between Feedback and Audio in rule order',
  sameJson(tags({
    postFeedbackEnabled: true, layer3GhostTrailEnabled: true, audioEnabled: true,
  }), ['Feedback', 'Ghost Trails', 'Audio']));

// ---- (f) getPresetTagCounts: 集計・並び替え -----------------------
check('counts of an empty library is empty', sameJson(T.getPresetTagCounts([]), []));
check('counts of one preset: each of its tags counts once',
  sameJson(T.getPresetTagCounts([preset({ gpgpuSphEnabled: true, audioEnabled: true })]),
    [{ tag: 'Audio', count: 1 }, { tag: 'SPH', count: 1 }]));
check('a tag shared by two presets counts twice',
  sameJson(T.getPresetTagCounts([
    preset({ audioEnabled: true }),
    preset({ audioEnabled: true, postBloomEnabled: true }),
  ]), [{ tag: 'Audio', count: 2 }, { tag: 'Bloom', count: 1 }]));
check('higher count sorts before lower count even against name order',
  sameJson(T.getPresetTagCounts([
    preset({ gpgpuSphEnabled: true }),
    preset({ gpgpuSphEnabled: true }),
    preset({ audioEnabled: true }),
  ]), [{ tag: 'SPH', count: 2 }, { tag: 'Audio', count: 1 }]));
check('equal counts sort by tag name ascending',
  sameJson(T.getPresetTagCounts([
    preset({ postBloomEnabled: true }),
    preset({ audioEnabled: true }),
    preset({ gpgpuSphEnabled: true }),
  ]), [
    { tag: 'Audio', count: 1 },
    { tag: 'Bloom', count: 1 },
    { tag: 'SPH', count: 1 },
  ]));
check('counts include every derived tag of each preset (no display cap)',
  sameJson(T.getPresetTagCounts([preset(ALL_ON)]), [
    { tag: 'Audio', count: 1 },
    { tag: 'Bloom', count: 1 },
    { tag: 'Deposition', count: 1 },
    { tag: 'Feedback', count: 1 },
    { tag: 'FLIP', count: 1 },
    { tag: 'Fluid Sim', count: 1 },
    { tag: 'Ghost Trails', count: 1 },
    { tag: 'GPGPU', count: 1 },
    { tag: 'Grains', count: 1 },
    { tag: 'Hypha', count: 1 },
    { tag: 'Kaleidoscope', count: 1 },
    { tag: 'Phlox', count: 1 },
    { tag: 'Reaction', count: 1 },
    { tag: 'Slit Scan', count: 1 },
    { tag: 'SPH', count: 1 },
    { tag: 'Stereos', count: 1 },
    { tag: 'WebGPU', count: 1 },
  ]));
check('presets with no tags contribute nothing to counts',
  sameJson(T.getPresetTagCounts([preset({}), preset({ audioEnabled: true })]),
    [{ tag: 'Audio', count: 1 }]));
check('counts aggregate Reaction and Deposition across presets',
  sameJson(T.getPresetTagCounts([
    preset({ layer2Type: 'reaction_diffusion' }),
    preset({ layer3Type: 'ink_bleed' }),
    preset({ layer2Type: 'reaction_diffusion', layer3Type: 'ink_bleed' }),
  ]), [
    { tag: 'Deposition', count: 2 },
    { tag: 'Reaction', count: 2 },
  ]));

// ---- summary ------------------------------------------------------
if (failures > 0) {
  console.error(`perfect-ts-presetags: ${checks - failures}/${checks} checks passed, ${failures} FAILED`);
  process.exit(1);
}
console.log(`perfect-ts-presetags: ${checks}/${checks} checks passed`);
console.log('ALL PASS');

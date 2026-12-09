#!/usr/bin/env node
// perfect-ts-normalization.test.mjs — テスト強化単位
// PERFECT-TS-NORMALIZATION (単位IDは採番待ち・仮名称)
//
// 目的: lib/appStateConfigNormalization.ts の変異テスト生き残り
// (変異 32 件中検出 12 件、スコア 0.375) を殺すための追加テスト。
// 既存の対応テスト (user-presets / layer1-wp7-color-master /
// review2-zoom-fix / fix-s2-config-apply) が押さえていなかった:
//  (a) SYNTH_SCALE_INTERVALS の全音階の正確な音程表
//      (num_shift が各音階の先頭 0 を 1 に書き換えても素通り)
//  (b) DEFAULT_SEQUENCE_DRIVE_MULTIPLIER = 1 という値そのもの
//  (c) normalizeSynthPattern の数値判定 (typeof / 有限性)
//      (cmp_flip / logic_swap が素通り)
//  (d) normalizeParticleContrast の反転処理の条件
//      (cmp_flip 2 件が素通り)
//  (e) resolveColorMaster の「全機能オフ」早期 return の && 連結
//      (logic_swap 5 件が素通り) と、解決後出力の
//      gpgpuNodeColorEnabled: false (bool_flip が素通り)
//  (f) splatFastPathEligible の gpgpuSplatEnabled === true 判定
//  (g) resolveAuxRulesLineage の rulesOn 判定
//      (typeof / !== 0 / lineage === 1 の cmp_flip 3 件が素通り)
//
// Run: node scripts/perfect-ts-normalization.test.mjs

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

const N = await load('lib/appStateConfigNormalization.ts');
const C = await load('lib/appStateConfig.ts');
const DEFAULTS = C.DEFAULT_CONFIG;

// ---- (a) synth scale interval tables (exact) ---------------------
const EXPECTED_SCALES = {
  'minor-pentatonic': [0, 3, 5, 7, 10],
  'natural-minor': [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
};
for (const [scale, intervals] of Object.entries(EXPECTED_SCALES)) {
  check(`${scale}: degree 0 is the root (0)`,
    N.resolveSynthSemitoneOffset(scale, 0) === 0);
  const got = intervals.map((_, degree) => N.resolveSynthSemitoneOffset(scale, degree));
  check(`${scale}: full interval table is exact`, sameJson(got, intervals));
  check(`${scale}: one octave up is +12`,
    N.resolveSynthSemitoneOffset(scale, intervals.length) === 12);
  check(`${scale}: octave + degree 1 keeps the interval`,
    N.resolveSynthSemitoneOffset(scale, intervals.length + 1) === intervals[1] + 12);
}

// ---- (b) default sequence drive multiplier -----------------------
check('DEFAULT_SEQUENCE_DRIVE_MULTIPLIER is exactly 1',
  N.DEFAULT_SEQUENCE_DRIVE_MULTIPLIER === 1);
check('invalid drive multiplier falls back to the default (1)',
  N.normalizeSequenceDriveMultiplier('loud') === 1);
check('NaN drive multiplier falls back to the default (1)',
  N.normalizeSequenceDriveMultiplier(Number.NaN) === 1);
check('undefined drive multiplier falls back to the default (1)',
  N.normalizeSequenceDriveMultiplier(undefined) === 1);
check('a valid drive multiplier passes through',
  N.normalizeSequenceDriveMultiplier(0.5) === 0.5);
check('drive multiplier clamps at 2', N.normalizeSequenceDriveMultiplier(3) === 2);
check('drive multiplier clamps at 0', N.normalizeSequenceDriveMultiplier(-1) === 0);

// ---- (c) normalizeSynthPattern numeric guard ----------------------
// Default pattern (lib/appStateDefaultAudioSynth.ts):
// [0, 2, 4, 5, 3, 1, 4, 6] (length 8).
check('a numeric pattern passes through (rounded/clamped per step)',
  sameJson(N.normalizeSynthPattern([5, 5, 5, 5, 5, 5, 5, 5]), [5, 5, 5, 5, 5, 5, 5, 5]));
check('pattern values round and clamp to 0..15',
  sameJson(N.normalizeSynthPattern([7.6, -2, 99, 0, 0, 0, 0, 0]), [8, 0, 15, 0, 0, 0, 0, 0]));
check('NaN steps fall back to the default pattern steps',
  sameJson(
    N.normalizeSynthPattern([Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN]),
    [0, 2, 4, 5, 3, 1, 4, 6]));
check('Infinity steps fall back to the default pattern steps',
  sameJson(
    N.normalizeSynthPattern([Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity]),
    [0, 2, 4, 5, 3, 1, 4, 6]));
check('string steps fall back to the default pattern steps',
  sameJson(
    N.normalizeSynthPattern(['3', '3', '3', '3', '3', '3', '3', '3']),
    [0, 2, 4, 5, 3, 1, 4, 6]));
check('a non-array pattern returns a copy of the default',
  sameJson(N.normalizeSynthPattern('nope'), [0, 2, 4, 5, 3, 1, 4, 6]));

// ---- (d) normalizeParticleContrast --------------------------------
{
  const black = { particleColor: 'black', backgroundColor: 'black' };
  const fixedBlack = N.normalizeParticleContrast(black);
  check('black on black flips the background to white',
    fixedBlack.backgroundColor === 'white' && fixedBlack.particleColor === 'black');
  const white = { particleColor: 'white', backgroundColor: 'white' };
  const fixedWhite = N.normalizeParticleContrast(white);
  check('white on white flips the background to black',
    fixedWhite.backgroundColor === 'black' && fixedWhite.particleColor === 'white');
  const red = { particleColor: 'red', backgroundColor: 'red' };
  check('red on red flips the background to black',
    N.normalizeParticleContrast(red).backgroundColor === 'black');
  const distinct = { particleColor: 'red', backgroundColor: 'blue' };
  check('distinct colours are returned untouched (same object)',
    N.normalizeParticleContrast(distinct) === distinct);
  const distinct2 = { particleColor: 'black', backgroundColor: 'white' };
  check('black on white is returned untouched (same object)',
    N.normalizeParticleContrast(distinct2) === distinct2);
}

// ---- (e) resolveColorMaster ---------------------------------------
const FEATURE_KEYS = [
  'gpgpuVelColorEnabled',
  'gpgpuAgeColorEnabled',
  'gpgpuGradEnabled',
  'gpgpuNodeColorEnabled',
  'gpgpuAttrColorEnabled',
  'gpgpuGroupColorEnabled',
  'gpgpuRigidClusterColorEnabled',
  'gpgpuSplatSh1Enabled',
];
const masterOffBase = () => ({
  ...DEFAULTS,
  gpgpuColorMasterEnabled: false,
  gpgpuVelColorEnabled: false,
  gpgpuAgeColorEnabled: false,
  gpgpuGradEnabled: false,
  gpgpuNodeColorEnabled: false,
  gpgpuAttrColorEnabled: false,
  gpgpuGroupColorEnabled: false,
  gpgpuRigidClusterColorEnabled: false,
  gpgpuSplatSh1Enabled: false,
  gpgpuAuxInheritColor: 0,
});

// Every feature on + aux mix > 0: resolution forces all of them
// off, including gpgpuNodeColorEnabled (bool_flip target).
{
  const cfg = masterOffBase();
  for (const k of FEATURE_KEYS) cfg[k] = true;
  cfg.gpgpuAuxInheritColor = 0.7;
  const resolved = N.resolveColorMaster(cfg);
  check('master off resolves to a new object when features are on', resolved !== cfg);
  for (const k of FEATURE_KEYS) {
    check(`master off forces ${k} to false`, resolved[k] === false);
  }
  check('master off forces gpgpuAuxInheritColor to 0', resolved.gpgpuAuxInheritColor === 0);
}

// Junction pins for the all-off early return: for each junction
// position j, the features before the junction are ON and every
// feature from the junction onward is OFF. The original && chain
// is false (not all off), so resolution must still happen and
// force the early features off. A logic_swap (&& -> ||) at that
// junction makes the chain true and returns the input untouched,
// leaving the early features on.
for (let j = 1; j < FEATURE_KEYS.length; j += 1) {
  const cfg = masterOffBase();
  FEATURE_KEYS.forEach((k, idx) => { cfg[k] = idx < j; });
  const resolved = N.resolveColorMaster(cfg);
  check(`junction ${j}: resolution still happens (new object)`, resolved !== cfg);
  check(`junction ${j}: the first feature is forced off`,
    resolved.gpgpuVelColorEnabled === false);
  check(`junction ${j}: feature ${FEATURE_KEYS[j - 1]} is forced off`,
    resolved[FEATURE_KEYS[j - 1]] === false);
}

// All-off input resolves to itself; master-on input is untouched.
{
  const off = masterOffBase();
  check('an all-off config resolves to itself', N.resolveColorMaster(off) === off);
  const on = { ...masterOffBase(), gpgpuColorMasterEnabled: true, gpgpuVelColorEnabled: true };
  check('a master-on config is returned untouched', N.resolveColorMaster(on) === on);
}

// ---- (f) splatFastPathEligible -------------------------------------
check('splat on + master off is fast-path eligible',
  N.splatFastPathEligible({ gpgpuSplatEnabled: true, gpgpuColorMasterEnabled: false }) === true);
check('splat on + master on is not eligible',
  N.splatFastPathEligible({ gpgpuSplatEnabled: true, gpgpuColorMasterEnabled: true }) === false);
check('splat off + master off is not eligible',
  N.splatFastPathEligible({ gpgpuSplatEnabled: false, gpgpuColorMasterEnabled: false }) === false);
check('splat absent is not eligible',
  N.splatFastPathEligible({ gpgpuColorMasterEnabled: false }) === false);

// ---- (g) resolveAuxRulesLineage ------------------------------------
{
  const onCfg = { ...DEFAULTS, gpgpuAuxRulesEnabled: 1, gpgpuAuxLineageEnabled: 0 };
  const resolved = N.resolveAuxRulesLineage(onCfg);
  check('rules on (1) forces lineage on', resolved !== onCfg && resolved.gpgpuAuxLineageEnabled === 1);
  const onCfg2 = { ...DEFAULTS, gpgpuAuxRulesEnabled: 2, gpgpuAuxLineageEnabled: 0 };
  check('rules on (2, non-zero) forces lineage on',
    N.resolveAuxRulesLineage(onCfg2).gpgpuAuxLineageEnabled === 1);
  const offCfg = { ...DEFAULTS, gpgpuAuxRulesEnabled: 0, gpgpuAuxLineageEnabled: 0 };
  check('rules off (0) returns the config untouched',
    N.resolveAuxRulesLineage(offCfg) === offCfg);
  const satisfied = { ...DEFAULTS, gpgpuAuxRulesEnabled: 1, gpgpuAuxLineageEnabled: 1 };
  check('rules on + lineage already on returns the config itself',
    N.resolveAuxRulesLineage(satisfied) === satisfied);
  const absent = { ...DEFAULTS, gpgpuAuxRulesEnabled: undefined, gpgpuAuxLineageEnabled: 0 };
  check('an absent rules key does not force lineage on',
    N.resolveAuxRulesLineage(absent) === absent);
  const nanCfg = { ...DEFAULTS, gpgpuAuxRulesEnabled: Number.NaN, gpgpuAuxLineageEnabled: 0 };
  check('a NaN rules key does not force lineage on',
    N.resolveAuxRulesLineage(nanCfg) === nanCfg);
  const strCfg = { ...DEFAULTS, gpgpuAuxRulesEnabled: '1', gpgpuAuxLineageEnabled: 0 };
  check('a string rules key does not force lineage on',
    N.resolveAuxRulesLineage(strCfg) === strCfg);
}

// ---- summary --------------------------------------------------------
if (failures > 0) {
  console.error(`perfect-ts-normalization: ${checks - failures}/${checks} checks passed, ${failures} FAILED`);
  process.exit(1);
}
console.log(`perfect-ts-normalization: ${checks}/${checks} checks passed`);
console.log('ALL PASS');

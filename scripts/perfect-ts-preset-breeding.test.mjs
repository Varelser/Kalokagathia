#!/usr/bin/env node
// perfect-ts-preset-breeding.test.mjs — 単位 #363
// PERFECT-TS-PRESETBREEDING
//
// 対象: lib/presetBreeding.ts（プリセット交配・突然変異）の
// テスト強化。変異実測（2026-12-15）で生き残った27件を対象に、
// 交叉の分岐・キュレーション調整・摂動を固定する。
// 仕様の正は実装の現行挙動。乱数は列で固定する。
//
// Run: node scripts/perfect-ts-preset-breeding.test.mjs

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
const seq = (vals) => { let i = 0; return () => vals[Math.min(i++, vals.length - 1)]; };

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/presetBreeding.ts');
const breed = (a, b, rngVals = [0.5]) => M.breedConfigs(a, b, 0.5, seq(rngVals));

// ---- 交叉の分岐 ---------------------------------------------------------------------
check('数値は補間', breed({ customNum: 10 }, { customNum: 20 }).customNum === 15);
check('数値と文字列は継承', breed({ customMixed: 10 }, { customMixed: 'x' }).customMixed === 'x');
check('文字列は継承（rng=0.5 は B）', breed({ customStr: 'a' }, { customStr: 'b' }).customStr === 'b');
check('文字列は継承（rng=0.9 は B）', breed({ customStr: 'a' }, { customStr: 'b' }, [0.9]).customStr === 'b');
check('同長配列は要素補間', JSON.stringify(breed({ customArr: [0, 10] }, { customArr: [10, 20] }).customArr) === '[5,15]');
check('異長配列は継承（rng=0.5 は B）', JSON.stringify(breed({ customArr: [1] }, { customArr: [2, 3] }).customArr) === '[2,3]');
check('異長配列は継承（rng=0.9 は B）', JSON.stringify(breed({ customArr: [1] }, { customArr: [2, 3] }, [0.9]).customArr) === '[2,3]');
check('継承専用キーは丸ごと継承', JSON.stringify(
  breed({ layer2MediaLumaMap: [1, 2] }, { layer2MediaLumaMap: [3, 4] }).layer2MediaLumaMap) === '[3,4]');
check('継承専用キー rng=0.9 も B', JSON.stringify(
  breed({ layer2MediaLumaMap: [1, 2] }, { layer2MediaLumaMap: [3, 4] }, [0.9]).layer2MediaLumaMap) === '[3,4]');
check('オブジェクトは再帰交叉', (() => {
  const child = breed({ customObj: { x: 0, y: 'a' } }, { customObj: { x: 10, y: 'b' } });
  return child.customObj.x === 5 && child.customObj.y === 'b';
})());
check('オブジェクトと文字列は継承', breed({ customObj: { x: 1 } }, { customObj: 'x' }).customObj === 'x');
check('文字列と配列は継承', breed({ customArr: 'ab' }, { customArr: [10, 20] }, [0]).customArr === 'ab');

// ---- キュレーション調整 ------------------------------------------------------------------
const curated = (out, rngVals = [0.9]) => { M.applyCuratedAdjustments(out, seq(rngVals)); return out; };
check('GPGPU 無効は触らない', curated({ gpgpuEnabled: false, gpgpuMorphEnabled: true, gpgpuCurlSymmetry: 'mirror' }).gpgpuCurlSymmetry === 'mirror');
check('モーフ時は対称性を消す', curated({ gpgpuEnabled: true, gpgpuMorphEnabled: true, gpgpuCurlSymmetry: 'mirror' }).gpgpuCurlSymmetry === 'none');
check('モーフ無効なら対称性を残す', curated({ gpgpuEnabled: true, gpgpuMorphEnabled: false, gpgpuCurlSymmetry: 'mirror' }).gpgpuCurlSymmetry === 'mirror');
check('deathBurst は Life を入れる', (() => {
  const out = curated({ gpgpuEnabled: true, gpgpuAuxMode: 'deathBurst', gpgpuAgeEnabled: false, gpgpuAgeMax: 0 });
  return out.gpgpuAgeEnabled === true && out.gpgpuAgeMax === 4;
})());
check('ageMax 0.5 は保持', curated({ gpgpuEnabled: true, gpgpuAuxMode: 'deathBurst', gpgpuAgeEnabled: false, gpgpuAgeMax: 0.5 }).gpgpuAgeMax === 0.5);
check('Life 有効なら ageMax に触らない', curated({ gpgpuEnabled: true, gpgpuAuxMode: 'deathBurst', gpgpuAgeEnabled: true, gpgpuAgeMax: 0 }).gpgpuAgeMax === 0);
check('deathBurst 以外は Life を入れない', curated({ gpgpuEnabled: true, gpgpuAuxMode: 'none', gpgpuAgeEnabled: false }).gpgpuAgeEnabled === false);
check('グラデーション確率外は触らない', curated(
  { gpgpuEnabled: true, gpgpuGradEnabled: true, gpgpuGradPreset: 'keep' }, [0.9, 0]).gpgpuGradPreset === 'keep');
check('グラデーション無効は触らない', curated(
  { gpgpuEnabled: true, gpgpuGradEnabled: false, gpgpuGradPreset: 'keep' }, [0, 0]).gpgpuGradPreset === 'keep');
check('グラデーション確率内はパレット適用', curated(
  { gpgpuEnabled: true, gpgpuGradEnabled: true, gpgpuGradPreset: 'keep' }, [0, 0]).gpgpuGradPreset !== 'keep');

// ---- 突然変異 --------------------------------------------------------------------------------
check('摂動の上限側', M.mutateConfig({ gpgpuAgeMax: 10, gpgpuEnabled: false }, 0.5, 1, seq([0, 1])).gpgpuAgeMax === 15);
check('摂動の中央は不変', M.mutateConfig({ gpgpuAgeMax: 10, gpgpuEnabled: false }, 0.5, 1, seq([0, 0.5])).gpgpuAgeMax === 10);
check('amount 0 は不変', M.mutateConfig({ gpgpuAgeMax: 10, gpgpuEnabled: false }, 0, 1, seq([0, 1])).gpgpuAgeMax === 10);
check('子世代の名前と数', (() => {
  const kids = M.generateOffspring('Alpha', { gpgpuAgeMax: 2 }, 'Beta', { gpgpuAgeMax: 6 }, 42);
  return kids.length === 6 && kids[0].name === 'Alpha × Beta 1' && kids[5].name === 'Alpha × Beta 6';
})());

console.log(`perfect-ts-preset-breeding: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

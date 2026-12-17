#!/usr/bin/env node
// perfect-ts-l-system.test.mjs — 単位 #354 PERFECT-TS-LSYSTEM
//
// 対象: lib/lSystem.ts（L-system 生成とカスタム規則文法）の
// テスト強化。変異実測（2026-12-15）で生き残った24件を対象に、
// 規則テキストのパース境界・プリセット定数・切り捨て報告を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-l-system.test.mjs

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

const M = await load('lib/lSystem.ts');
const base = M.L_SYSTEM_RULE_SETS.plant;
const parse = (t) => M.parseLSystemRuleText(t, base);

// ---- 定数とプリセット ---------------------------------------------------------
check('MAX_SEGMENTS', M.L_SYSTEM_MAX_SEGMENTS === 60000);
check('plant baseLength', M.L_SYSTEM_RULE_SETS.plant.baseLength === 0.16);
check('fern baseLength', M.L_SYSTEM_RULE_SETS.fern.baseLength === 0.16);
check('tree baseLength', M.L_SYSTEM_RULE_SETS.tree.baseLength === 0.13);
check('plant axiom/productions', base.axiom === 'X' && base.productions.F === 'FF');

// ---- parseLSystemRuleText --------------------------------------------------------
const full = parse('axiom = FX; X = X+YF+; Y = -FX-Y');
check('完全な規則が通る', full !== null && full.axiom === 'FX' && full.productions.X === 'X+YF+' && full.productions.Y === '-FX-Y');
check('anchor 等は base から継承', full.anchor === base.anchor && full.baseLength === base.baseLength);
const axiomOnly = parse('axiom = FFF');
check('axiom のみでも通る', axiomOnly !== null && axiomOnly.axiom === 'FFF' && Object.keys(axiomOnly.productions).length === 0);
const prodOnly = parse('F = FF');
check('生成規則のみでも通る（axiom は base）', prodOnly !== null && prodOnly.axiom === base.axiom && prodOnly.productions.F === 'FF');
const stoch = parse('axiom = F; F = FF|F+F');
check('確率的代替は配列になる', stoch !== null && Array.isArray(stoch.productions.F) && stoch.productions.F.length === 2);
check('改行区切りも通る', parse('axiom = F\nF = FF') !== null);
check('大文字 Axiom も通る', parse('Axiom = F') !== null);
check('空文字は null', parse('') === null);
check('空白のみは null', parse('   \n  ') === null);
check('非文字列は null', parse(42) === null && parse(null) === null);
check('長すぎるテキストは null', parse('axiom = F; F = ' + 'F'.repeat(5000)) === null);
check('有効だが長すぎるテキストも null', parse('axiom = F; ' + 'F = FF; '.repeat(600)) === null);
check('等号なしは null', parse('axiom F') === null);
check('axiom 空は null', parse('axiom =') === null);
check('axiom 不正文字は null', parse('axiom = F!') === null);
check('axiom 長すぎは null', parse('axiom = ' + 'F'.repeat(65)) === null);
check('左辺2文字は null', parse('FF = FF') === null);
check('左辺記号は null', parse('+ = FF') === null);
check('生成規則 空は null', parse('F =') === null);
check('生成規則 長すぎは null', parse('F = ' + 'F'.repeat(257)) === null);
check('代替の空は null', parse('F = FF|') === null);
check('代替の不正文字は null', parse('F = FF|F!') === null);
check('重複キーは1件と数える', parse(Array(25).fill('F = FF').join('; ')) !== null);
check('生成規則25種は null', parse('abcdefghijklmnopqrstuvwxyz'.slice(0, 25).split('').map((c) => `${c} = F`).join('; ')) === null);
check('フラクタル規則集が全てパースできる',
  Object.values(M.L_SYSTEM_FRACTAL_RULES).every((r) => parse(r.rules) !== null));

// ---- generateLSystem ---------------------------------------------------------------
const params = { preset: 'plant', depth: 3, angleDeg: 25, lengthDecay: 0.8, seed: 1, curvatureDeg: 0 };
const gen = M.generateLSystem(params);
check('通常生成は切り捨てなし', gen.truncated === false && gen.segmentCount > 0);
check('positions の長さ', gen.positions.length === gen.segmentCount * 6);
check('anchor は bottom', gen.anchor === 'bottom');
check('決定性', (() => {
  const again = M.generateLSystem(params);
  return again.segmentCount === gen.segmentCount
    && again.positions.every((v, i) => v === gen.positions[i]);
})());
check('正規化の広がりは FIT=0.92', (() => {
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
  for (let i = 0; i < gen.positions.length; i += 3) {
    minX = Math.min(minX, gen.positions[i]); maxX = Math.max(maxX, gen.positions[i]);
    minY = Math.min(minY, gen.positions[i + 1]); maxY = Math.max(maxY, gen.positions[i + 1]);
  }
  return Math.abs(Math.max(maxX - minX, maxY - minY) - 0.92) < 1e-5;
})());
const segCap = M.generateLSystem({ ...params, depth: 8, customRules: 'axiom = F; F = FFFF' });
check('セグメント上限で切り捨て', segCap.truncated === true && segCap.segmentCount === 60000);
const strCap = M.generateLSystem({ ...params, depth: 8, customRules: 'axiom = F; F = FFFFFFFFFF' });
check('文字列上限で切り捨て', strCap.truncated === true);
const strCapNoSeg = M.generateLSystem({ ...params, depth: 8, customRules: 'axiom = X; X = XXXXXXXXXX' });
check('文字列上限のみでも切り捨て報告', strCapNoSeg.truncated === true && strCapNoSeg.segmentCount === 0);
const lightning = M.generateLSystem({ preset: 'lightning', depth: 4, angleDeg: 20, lengthDecay: 0.85, seed: 7, curvatureDeg: 0 });
check('lightning は top anchor', lightning.anchor === 'top' && lightning.segmentCount > 0);

console.log(`perfect-ts-l-system: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

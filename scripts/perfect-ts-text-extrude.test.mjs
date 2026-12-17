#!/usr/bin/env node
// perfect-ts-text-extrude.test.mjs — 単位 #369
// PERFECT-TS-TEXTEXTRUDE
//
// 対象: lib/textExtrude.ts（テキスト押し出しの輪郭平坦化と禁則）の
// テスト強化。変異実測（2026-12-15）で生き残った26件を対象に、
// 定数・フォント解析の拒否・平坦化・禁則処理を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-text-extrude.test.mjs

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

const M = await load('lib/textExtrude.ts');

// ---- 定数とファイル名 ---------------------------------------------------------------------
check('行高', M.TEXT_EXTRUDE_LINE_HEIGHT_EM === 1.2);
check('フォント名 ttf', M.isTextExtrudeFontFileName('a.TTF') === true);
check('フォント名 otf', M.isTextExtrudeFontFileName('a.otf') === true);
check('フォント名 woff2 は不可', M.isTextExtrudeFontFileName('a.woff2') === false);

// ---- フォント解析の拒否 ---------------------------------------------------------------------
check('空ファイルは拒否', (await M.parseTextExtrudeFont(new ArrayBuffer(0))).ok === false);
check('null は拒否', (await M.parseTextExtrudeFont(null)).ok === false);
check('1バイトは空扱いしない', (await M.parseTextExtrudeFont(new Uint8Array([1]).buffer)).reason.includes('フォントとして'));
check('ゴミは拒否', (await M.parseTextExtrudeFont(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer)).ok === false);

// ---- 輪郭平坦化 -----------------------------------------------------------------------------
check('直線は2点', JSON.stringify(M.flattenGlyphCommands(
  [{ type: 'M', x: 0, y: 0 }, { type: 'L', x: 3, y: 4 }], 0.1)) === '[[[0,0],[3,4]]]');
check('三次曲線の平坦化', (() => {
  const sub = M.flattenGlyphCommands([
    { type: 'M', x: 0, y: 0 },
    { type: 'C', x1: 0, y1: 10, x2: 10, y2: 10, x: 10, y: 0 },
    { type: 'Z' },
  ], 0.1);
  return sub.length === 1 && sub[0].length === 17
    && JSON.stringify(sub[0][0]) === '[0,0]'
    && JSON.stringify(sub[0][sub[0].length - 1]) === '[10,0]';
})());
check('二次曲線の平坦化', M.flattenGlyphCommands([
  { type: 'M', x: 0, y: 0 },
  { type: 'Q', x1: 5, y1: 10, x: 10, y: 0 },
], 0.1)[0].length === 9);
check('粗い許容では直線化', M.flattenGlyphCommands([
  { type: 'M', x: 0, y: 0 },
  { type: 'C', x1: 0, y1: 10, x2: 10, y2: 10, x: 10, y: 0 },
], 100)[0].length === 2);
check('許容ちょうどでは分割しない', M.flattenGlyphCommands([
  { type: 'M', x: 0, y: 0 },
  { type: 'C', x1: 0, y1: 10, x2: 10, y2: 10, x: 10, y: 0 },
], 7.5)[0].length === 2);
check('単位長セグメントの偏差', M.flattenGlyphCommands([
  { type: 'M', x: 0, y: 0 },
  { type: 'C', x1: 0, y1: 10, x2: 1, y2: 10, x: 1, y: 0 },
], 0.1)[0].length > 2);
check('複数サブパス', M.flattenGlyphCommands([
  { type: 'M', x: 0, y: 0 }, { type: 'L', x: 1, y: 0 },
  { type: 'M', x: 5, y: 5 }, { type: 'L', x: 6, y: 5 },
], 0.1).length === 2);

// ---- 禁則 -----------------------------------------------------------------------------------
check('行頭禁則は前列へ', JSON.stringify(M.applyTextKinsoku(['あい', '。う'])) === '["あい。","う"]');
check('行末禁則は次列へ', JSON.stringify(M.applyTextKinsoku(['あ（', 'いう'])) === '["あ","（いう"]');
check('列を空にしない', JSON.stringify(M.applyTextKinsoku(['あ', '。'])) === '["あ","。"]');
check('禁則なしは不変', JSON.stringify(M.applyTextKinsoku(['あい', 'うえ'])) === '["あい","うえ"]');

console.log(`perfect-ts-text-extrude: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

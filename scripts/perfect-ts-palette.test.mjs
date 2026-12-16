#!/usr/bin/env node
// perfect-ts-palette.test.mjs — テスト強化単位 PERFECT-TS-PALETTE（仮名称）
//
// 目的: lib/keyRegistry/palette.ts の公開関数 buildSearchIndex /
// searchPalette の振る舞いを固定する新規テスト。変異実測
// (strata-apply-readonly-2) で本モジュールのスコアは 0.091 (1/11) と
// 最弱で、検索スコアの値そのもの・並び順・既定 limit・disclosureTier
// の既定値が無検証だった。本テストはスコア表 (label 前方一致 100 /
// alias 80 / key 前方一致 70 / key 部分一致 60 / keyword 40) の正確な
// 値、優先順位 (else-if の先勝ち)、同点時の key 昇順タイブレーク、
// 既定 limit 20、disclosureTier の ?? 2 を押さえる。
//
// 仕様の正は実装の現行挙動。疑問点は直さず実施記録に残す。
//
// Run: node scripts/perfect-ts-palette.test.mjs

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

const P = await load('lib/keyRegistry/palette.ts');

// KeyRegistryEntry の最小形: palette が読むのは key / module /
// ui.{label,aliases,keywords,disclosureTier} だけ。
const entry = (key, ui, module = 'mod') => ({ key, module, ...(ui === undefined ? {} : { ui }) });

// ---- buildSearchIndex: 導出規則 ----------------------------------
{
  const idx = P.buildSearchIndex([
    entry('alpha', { label: 'Alpha', aliases: ['a1'], keywords: ['kw'], disclosureTier: 0 }),
    entry('beta', { label: 'Beta', disclosureTier: 5 }),
    entry('gamma', {}),
    entry('delta', undefined),
    entry('epsilon', { label: null }),
  ]);
  check('index: 件数', idx.length === 5);
  check('index: key と module がそのまま写る',
    idx[0].key === 'alpha' && idx[0].module === 'mod' && idx[4].key === 'epsilon');
  check('index: label / aliases / keywords が写る',
    idx[0].label === 'Alpha' && sameJson(idx[0].aliases, ['a1']) && sameJson(idx[0].keywords, ['kw']));
  check('index: disclosureTier 0 は ?? で潰れない (0 のまま)', idx[0].disclosureTier === 0);
  check('index: disclosureTier 明示値 5 が保たれる', idx[1].disclosureTier === 5);
  check('index: disclosureTier 未指定は既定 2', idx[2].disclosureTier === 2);
  check('index: ui 自体が無い項目も既定 2', idx[3].disclosureTier === 2);
  check('index: label 未指定は null、aliases / keywords は空配列',
    idx[2].label === null && sameJson(idx[2].aliases, []) && sameJson(idx[2].keywords, []));
  check('index: label が null の項目は null のまま', idx[4].label === null);
  check('index: 空入力は空配列', sameJson(P.buildSearchIndex([]), []));
}

// ---- searchPalette: スコア表の正確な値 ---------------------------
const S = P.buildSearchIndex([
  entry('zzlabel', { label: 'Spectral Bloom' }),                    // label 前方一致
  entry('zzalias', { label: 'Other', aliases: ['spectral-x'] }),    // alias 部分一致
  entry('spectralKey', { label: 'Other' }),                         // key 前方一致
  entry('mySpectralKey', { label: 'Other' }),                       // key 部分一致
  entry('zzkw', { label: 'Other', keywords: ['spectral'] }),        // keyword 部分一致
  entry('nomatch', { label: 'Other', aliases: ['zzz'], keywords: ['zzz'] }),
]);
{
  const hits = P.searchPalette(S, 'spectral');
  check('search: 不一致の項目は結果に入らない', hits.length === 5 && !hits.some((h) => h.key === 'nomatch'));
  const byKey = Object.fromEntries(hits.map((h) => [h.key, h.score]));
  check('search: label 前方一致は 100', byKey.zzlabel === 100);
  check('search: alias 部分一致は 80', byKey.zzalias === 80);
  check('search: key 前方一致は 70', byKey.spectralKey === 70);
  check('search: key 部分一致は 60', byKey.mySpectralKey === 60);
  check('search: keyword 部分一致は 40', byKey.zzkw === 40);
  check('search: 並びは score 降順',
    sameJson(hits.map((h) => h.key), ['zzlabel', 'zzalias', 'spectralKey', 'mySpectralKey', 'zzkw']));
  check('search: hit には元の項目フィールドが付く', hits[0].label === 'Spectral Bloom' && hits[0].module === 'mod');
}

// ---- searchPalette: 優先順位 (else-if の先勝ち) -------------------
{
  const idx = P.buildSearchIndex([
    entry('both', { label: 'Spectral', aliases: ['spectral'], keywords: ['spectral'] }),
    entry('aliaskey', { label: 'Other', aliases: ['spectral'] }),
    entry('keykw', { label: 'Other', keywords: ['spectral'] }),
  ]);
  // aliaskey は key 自体も 'spectral' を含まないので alias のみ。
  const hits = P.searchPalette(idx, 'spectral');
  const byKey = Object.fromEntries(hits.map((h) => [h.key, h.score]));
  check('優先: label が alias / keyword に勝つ (100)', byKey.both === 100);
  check('優先: alias が立つ項目は 80', byKey.aliaskey === 80);
  check('優先: keyword のみの項目は 40', byKey.keykw === 40);

  const idx2 = P.buildSearchIndex([
    entry('spectralThing', { label: 'Other', keywords: ['spectral'] }),
  ]);
  check('優先: key 前方一致が keyword に勝つ (70)',
    P.searchPalette(idx2, 'spectral')[0].score === 70);

  // label は前方一致のみ: label の途中一致は label 枠に当たらない。
  const idx3 = P.buildSearchIndex([entry('k1', { label: 'My Spectral' })]);
  check('label の部分一致 (前方でない) は当たらない', P.searchPalette(idx3, 'spectral').length === 0);
}

// ---- searchPalette: 同点タイブレークと limit ---------------------
{
  // 同点 (両方とも keyword 40) は key 昇順。挿入順は逆にしてある。
  const idx = P.buildSearchIndex([
    entry('bstar', { keywords: ['glow'] }),
    entry('astar', { keywords: ['glow'] }),
  ]);
  check('同点は key 昇順 (挿入順に依らない)',
    sameJson(P.searchPalette(idx, 'glow').map((h) => h.key), ['astar', 'bstar']));

  // score が違えば key の辞書順より score が優先する。
  const idx2 = P.buildSearchIndex([
    entry('zzz', { label: 'Glow' }),
    entry('aaa', { keywords: ['glow'] }),
  ]);
  check('score 降順が key 昇順に優先する',
    sameJson(P.searchPalette(idx2, 'glow').map((h) => h.key), ['zzz', 'aaa']));
}
{
  // 既定 limit は 20: 25 件全件一致でも 20 件で切れる。
  const many = [];
  for (let i = 0; i < 25; i++) many.push(entry(`k${String(i).padStart(2, '0')}`, { label: 'Common' }));
  const idx = P.buildSearchIndex(many);
  check('既定 limit は 20 件', P.searchPalette(idx, 'common').length === 20);
  check('明示 limit が効く (3)', P.searchPalette(idx, 'common', 3).length === 3);
  check('明示 limit が効く (25)', P.searchPalette(idx, 'common', 25).length === 25);
  check('limit 0 は空', P.searchPalette(idx, 'common', 0).length === 0);
}

// ---- searchPalette: クエリ正規化と異常系 -------------------------
{
  check('空クエリは空', sameJson(P.searchPalette(S, ''), []));
  check('null クエリは空', sameJson(P.searchPalette(S, null), []));
  check('undefined クエリは空', sameJson(P.searchPalette(S, undefined), []));
  check('大文字クエリは小文字化されて当たる (label)',
    P.searchPalette(S, 'SPECTRAL').some((h) => h.key === 'zzlabel' && h.score === 100));
  check('大文字クエリは小文字化されて当たる (key)',
    P.searchPalette(S, 'SPECTRALKEY').some((h) => h.key === 'spectralKey'));
  check('label 側の大文字も小文字化されて当たる',
    P.searchPalette(P.buildSearchIndex([entry('kk', { label: 'GLOW Worm' })]), 'glow').length === 1);
  check('空の index では空', sameJson(P.searchPalette([], 'x'), []));
}

// ---- summary ------------------------------------------------------
if (failures > 0) {
  console.error(`perfect-ts-palette: ${checks - failures}/${checks} checks passed, ${failures} FAILED`);
  process.exit(1);
}
console.log(`perfect-ts-palette: ${checks}/${checks} checks passed`);
console.log('ALL PASS');

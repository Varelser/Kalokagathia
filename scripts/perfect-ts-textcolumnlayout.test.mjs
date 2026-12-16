#!/usr/bin/env node
// perfect-ts-textcolumnlayout.test.mjs — テスト強化単位 PERFECT-TS-TEXTCOLUMNLAYOUT（仮名称）
//
// 目的: lib/textColumnLayout.ts の公開関数の振る舞いを固定する
// 新規テスト。変異実測 (strata-apply-readonly-2) で本モジュールの
// スコアは 0.188 (6/32) で、禁則 (kinsoku) の境界調整、
// columnLength / 比率の正規化、縦中横の advance モデル、
// layoutTextColumns の adjustments 振り分けが無検証だった。
// 本テストは禁則の head 引き込み / tail 送り (末尾では送らない
// ことを含む)、NaN の正規化、advance モデルの境界グリフ
// ('9' / 'Z' / 小文字)、token 化とルビの境界処理を押さえる。
//
// 仕様の正は実装の現行挙動とモジュール冒頭の規則文。疑問点は
// 直さず実施記録に残す。
//
// Run: node scripts/perfect-ts-textcolumnlayout.test.mjs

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
const near = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps;

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const T = await load('lib/textColumnLayout.ts');
const M = { width: 100, height: 200, padding: 0, pxSize: 10, columnGap: 0.5, letterSpacing: 0.5 };

// ---- splitTextGlyphs -------------------------------------------------
{
  check('splitTextGlyphs: サロゲートペアは1グリフ', T.splitTextGlyphs('𐮷野').length === 2);
  check('splitTextGlyphs: 空文字は空', sameJson(T.splitTextGlyphs(''), []));
  check('splitTextGlyphs: 通常分離', sameJson(T.splitTextGlyphs('あいう'), ['あ', 'い', 'う']));
}

// ---- layoutTextColumns: 基本の分割 ----------------------------------
{
  check('折り返しなし (columnLength 0) は改行だけが区切り',
    sameJson(T.layoutTextColumns('あいう\nえお', 0), ['あいう', 'えお']));
  check('空セグメントは空の段を保つ', sameJson(T.layoutTextColumns('あ\n\nい', 0), ['あ', '', 'い']));
  check('通常の折り返し', sameJson(T.layoutTextColumns('あいうえお', 2), ['あい', 'うえ', 'お']));
  check('columnLength 負数は 0 扱い (折り返しなし)',
    sameJson(T.layoutTextColumns('あいう', -5), ['あいう']));
  check('columnLength 小数 2.9 は floor で 2',
    sameJson(T.layoutTextColumns('あいうえお', 2.9), ['あい', 'うえ', 'お']));
  check('columnLength NaN は 0 扱い (折り返しなし)',
    sameJson(T.layoutTextColumns('あいう', NaN), ['あいう']));
  check('空テキストは空の段1つ', sameJson(T.layoutTextColumns('', 3), ['']));
}

// ---- 禁則: head 引き込み ---------------------------------------------
{
  check('禁則: 段頭禁止グリフは前の段に引き込まれる',
    sameJson(T.layoutTextColumns('あ。', 1, true), ['あ。']));
  check('禁則: 連続する段頭禁止グリフは続けて引き込まれる',
    sameJson(T.layoutTextColumns('あ。、', 1, true), ['あ。、']));
  check('禁則なしでは引き込まれない', sameJson(T.layoutTextColumns('あ。', 1), ['あ', '。']));
  check('禁則: 1グリフだけのセグメントも段が残る',
    sameJson(T.layoutTextColumns('あ', 5, true), ['あ']));
  check('禁則: 引き込み先の段は limit を超えてよい',
    sameJson(T.layoutTextColumns('あいう。', 3, true), ['あいう。']));
}

// ---- 禁則: tail 送り ---------------------------------------------------
{
  check('禁則: 段末禁止グリフは次の段の頭へ送られる',
    sameJson(T.layoutTextColumns('あ（い', 2, true), ['あ', '（い']));
  check('禁則: セグメント末尾では送らない (送り先の境界が無い)',
    sameJson(T.layoutTextColumns('あい（', 3, true), ['あい（']));
  check('禁則: 1グリフだけの段からは送らない',
    sameJson(T.layoutTextColumns('（あ', 1, true), ['（', 'あ']));
  check('禁則: 改行の区切りは調整されない',
    sameJson(T.layoutTextColumns('あ。\nい', 1, true), ['あ。', 'い']));
}

// ---- layoutTextColumns: adjustments の振り分け ------------------------
{
  check('縦中横: 数字列は run に畳まれて段の割れ方が変わる (run は1セル)',
    sameJson(T.layoutTextColumns('12345', 2, false, { tatechuyoko: true }), ['12345']));
  check('縦中横なしではグリフ単位で割れる',
    sameJson(T.layoutTextColumns('12345', 2), ['12', '34', '5']));
  check('縦中横: adjustments の kinsoku=true は token 経路でも効く',
    sameJson(T.layoutTextColumns('あ。', 1, false, { tatechuyoko: true, kinsoku: true }), ['あ。']));
  check('縦中横: 引数 kinsoku と adjustments の OR が効く',
    sameJson(T.layoutTextColumns('あ。', 1, true, { tatechuyoko: true }), ['あ。']));
  check('tokenized: kinsoku=true (adjustments) で引き込む',
    sameJson(
      T.layoutTextColumnsTokenized('あ。', 1, { tatechuyoko: true, kinsoku: true })
        .map((col) => col.map((t) => t.text).join('')),
      ['あ。']));
  check('tokenized: kinsoku=false では引き込まない',
    sameJson(
      T.layoutTextColumnsTokenized('あ。', 1, { tatechuyoko: true, kinsoku: false })
        .map((col) => col.map((t) => t.text).join('')),
      ['あ', '。']));
  check('tokenized: 空テキストは空の段1つ',
    sameJson(T.layoutTextColumnsTokenized('', 3), [[]]));
}

// ---- tatechuyokoModelAdvance / RunSqueeze ------------------------------
{
  check('advance: 数字 0 は 0.56', T.tatechuyokoModelAdvance('0') === 0.56);
  check('advance: 数字 9 は 0.56 (範囲の上限側)', T.tatechuyokoModelAdvance('9') === 0.56);
  check('advance: 小数点は 0.56', T.tatechuyokoModelAdvance('.') === 0.56);
  check('advance: 大文字 A は 0.75', T.tatechuyokoModelAdvance('A') === 0.75);
  check('advance: 大文字 Z は 0.75 (範囲の上限側)', T.tatechuyokoModelAdvance('Z') === 0.75);
  check('advance: 小文字 a は 0.58', T.tatechuyokoModelAdvance('a') === 0.58);
  check('advance: 小文字 z は 0.58', T.tatechuyokoModelAdvance('z') === 0.58);
  check('advance: かなは 0.58', T.tatechuyokoModelAdvance('あ') === 0.58);
  check('squeeze: 空 run は 1', T.tatechuyokoRunSqueeze('') === 1);
  check('squeeze: 収まる run は 1', T.tatechuyokoRunSqueeze('1') === 1);
  check('squeeze: WW は 1 / 1.5', near(T.tatechuyokoRunSqueeze('WW'), 1 / 1.5));
  check('squeeze: 11 は 1 / 1.12', near(T.tatechuyokoRunSqueeze('11'), 1 / 1.12));
  check('squeeze: WWWW は 1 / 3', near(T.tatechuyokoRunSqueeze('WWWW'), 1 / 3));
  check('定数: TATECHUYOKO_MAX_RUN は 4', T.TATECHUYOKO_MAX_RUN === 4);
  check('定数: RUBY_SCALE は 0.5 / RUBY_OFFSET_EM は 0.75',
    T.RUBY_SCALE === 0.5 && T.RUBY_OFFSET_EM === 0.75);
  check('定数: YAKUMONO_OFFSET_EM は 0.3', T.YAKUMONO_OFFSET_EM === 0.3);
}

// ---- tokenizeSegment -----------------------------------------------------
{
  const toks = (s, on = true) => T.tokenizeSegment(T.splitTextGlyphs(s), [], on);
  check('tokenize: 5桁は run4 + 単独1',
    sameJson(toks('12345').map((t) => t.text), ['1234', '5']));
  check('tokenize: 6桁は run4 + run2',
    sameJson(toks('123456').map((t) => t.text), ['1234', '56']));
  check('tokenize: 1桁は run にならない (squeeze なし)',
    (() => { const t = toks('7'); return t.length === 1 && t[0].text === '7' && t[0].squeeze === undefined; })());
  check('tokenize: run には squeeze が付く',
    (() => { const t = toks('WW'); return t.length === 1 && near(t[0].squeeze, 1 / 1.5); })());
  check('tokenize: 縦中横 off では畳まない',
    sameJson(toks('12345', false).map((t) => t.text), ['1', '2', '3', '4', '5']));
  check('tokenize: かなは run の対象でない',
    sameJson(toks('あ1い').map((t) => t.text), ['あ', '1', 'い']));
}

// ---- parseRubyMarkup -------------------------------------------------------
{
  const full = T.parseRubyMarkup('｜漢字《かんじ》');
  check('ruby: 完全形のグリフと注釈',
    sameJson(full.glyphs, ['漢', '字'])
      && sameJson(full.annotations, [{ start: 0, length: 2, ruby: 'かんじ' }]));
  const abbr = T.parseRubyMarkup('漢《かん》字');
  check('ruby: 略式は直前1グリフが親になる',
    sameJson(abbr.glyphs, ['漢', '字'])
      && sameJson(abbr.annotations, [{ start: 0, length: 1, ruby: 'かん' }]));
  const unclosed = T.parseRubyMarkup('｜漢《かん');
  check('ruby: 閉じていない markup は素通し',
    sameJson(unclosed.glyphs, ['｜', '漢', '《', 'か', 'ん']) && unclosed.annotations.length === 0);
  const emptyRuby = T.parseRubyMarkup('｜漢《》');
  check('ruby: 空ルビは無効で素通し',
    sameJson(emptyRuby.glyphs, ['｜', '漢', '《', '》']) && emptyRuby.annotations.length === 0);
  const emptyParent = T.parseRubyMarkup('｜《るび》');
  check('ruby: 空の親は無効で素通し',
    sameJson(emptyParent.glyphs, ['｜', '《', 'る', 'び', '》']) && emptyParent.annotations.length === 0);
  const twice = T.parseRubyMarkup('漢《かん》《じ》');
  check('ruby: 注釈済みグリフは二重に注釈されない',
    sameJson(twice.glyphs, ['漢', '《', 'じ', '》']) && twice.annotations.length === 1);
  check('ruby 経由の段組みでは親グループが段を跨がない',
    sameJson(T.layoutTextColumns('｜あいう《るび》', 2, false, { ruby: true }), ['あいう']));
  check('ruby 記法は ruby off では素通し',
    sameJson(T.layoutTextColumns('｜漢《かん》', 0), ['｜漢《かん》']));
}

// ---- メトリクス ------------------------------------------------------------
{
  check('verticalColumnStep: pxSize * (1 + gap)', T.verticalColumnStep(M) === 15);
  check('verticalColumnStep: 負の gap は 0 に落ちる',
    T.verticalColumnStep({ ...M, columnGap: -1 }) === 10);
  check('verticalColumnStep: NaN の gap は 0 に落ちる',
    T.verticalColumnStep({ ...M, columnGap: NaN }) === 10);
  check('verticalColumnsWidth: 0 列は 0', T.verticalColumnsWidth(0, M) === 0);
  check('verticalColumnsWidth: 1 列は pxSize', T.verticalColumnsWidth(1, M) === 10);
  check('verticalColumnsWidth: 3 列は 3*10 + 2*5 = 40', T.verticalColumnsWidth(3, M) === 40);
  check('verticalColumnHeight: 0 グリフは 0', T.verticalColumnHeight(0, M) === 0);
  check('verticalColumnHeight: 3 グリフは 40', T.verticalColumnHeight(3, M) === 40);
  check('verticalGlyphAdvance: pxSize * (1 + spacing)', T.verticalGlyphAdvance(M) === 15);
  check('verticalColumnCenterX: 中央の列はキャンバス中央',
    T.verticalColumnCenterX(1, 3, M) === 50);
  check('verticalColumnCenterX: 0 列目は右端側',
    T.verticalColumnCenterX(0, 3, M) === 65 && T.verticalColumnCenterX(2, 3, M) === 35);
  check('verticalGlyphCenterY: 1グリフだけなら中央',
    T.verticalGlyphCenterY(0, 1, M) === 100);
}

// ---- verticalGlyphPlacements --------------------------------------------------
{
  const places = T.verticalGlyphPlacements('あい', 0, M);
  check('placements: 2件が1列目に上から並ぶ',
    places.length === 2 && places[0].glyph === 'あ' && places[1].glyph === 'い'
      && places[0].column === 0 && places[0].index === 0 && places[1].index === 1
      && places[0].y < places[1].y);
  const yak = T.verticalGlyphPlacements('、', 0, M, { yakumono: true });
  const plain = T.verticalGlyphPlacements('、', 0, M);
  check('約物: yakumono で右上へずれる (+0.3em, -0.3em)',
    near(yak[0].x - plain[0].x, 3) && near(yak[0].y - plain[0].y, -3));
  check('約物: 対象外グリフは yakumono でもずれない', (() => {
    const a = T.verticalGlyphPlacements('あ', 0, M, { yakumono: true });
    const b = T.verticalGlyphPlacements('あ', 0, M);
    return a[0].x === b[0].x && a[0].y === b[0].y;
  })());
}

// ---- fitVerticalTextMetrics ------------------------------------------------------
{
  check('fit: 収まる場合は同じオブジェクトが返る (identity)',
    T.fitVerticalTextMetrics('あい', 0, M) === M);
  check('fit: ruby 有効時は columnGap が最低 0.6 まで上がる',
    T.fitVerticalTextMetrics('あい', 0, M, { ruby: true }).columnGap === 0.6);
  check('fit: ruby 有効時でも gap 0.8 はそのまま',
    T.fitVerticalTextMetrics('あい', 0, { ...M, columnGap: 0.8 }, { ruby: true }).columnGap === 0.8);
  check('fit: 定数 RUBY_MIN_COLUMN_GAP は 0.6', T.RUBY_MIN_COLUMN_GAP === 0.6);
  const tall = { ...M, height: 100 };
  const fitted = T.fitVerticalTextMetrics('あいうえおかきくけこ', 0, tall);
  check('fit: はみ出す場合は pxSize が縮む',
    fitted.pxSize < 10 && near(T.verticalColumnHeight(10, fitted), 100, 1e-9));
}

// ---- textLayoutOptionsFromTextMap ---------------------------------------------------
{
  const src = {
    layer2TextMapVertical: true, layer2TextMapColumnLength: 12,
    layer2TextMapColumnGap: 0.4, layer2TextMapLetterSpacing: 0.1,
    layer2TextMapKinsoku: true, layer2TextMapYakumono: false,
    layer2TextMapTateChuYoko: true, layer2TextMapRuby: false,
    layer2TextMapPageEnabled: true, layer2TextMapColumnBalance: false,
    layer2TextMapPageIndex: 3,
  };
  check('optionsFromTextMap: 全フィールドが対応するキーから写る',
    sameJson(T.textLayoutOptionsFromTextMap(src), {
      vertical: true, columnLength: 12, columnGap: 0.4, letterSpacing: 0.1,
      kinsoku: true, yakumono: false, tatechuyoko: true, ruby: false,
      pageEnabled: true, columnBalance: false, pageIndex: 3,
    }));
}

// ---- summary ------------------------------------------------------
if (failures > 0) {
  console.error(`perfect-ts-textcolumnlayout: ${checks - failures}/${checks} checks passed, ${failures} FAILED`);
  process.exit(1);
}
console.log(`perfect-ts-textcolumnlayout: ${checks}/${checks} checks passed`);
console.log('ALL PASS');

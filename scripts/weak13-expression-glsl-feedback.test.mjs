#!/usr/bin/env node
// weak13-expression-glsl-feedback.test.mjs — テスト強化単位 #340
// WEAK13-EXPRESSIONGLSLFEEDBACK
//
// 目的: lib/expressionGlslFeedback.ts（フィードバック版フラグ
// メント生成器＋LRU キャッシュ）のうち、変異実測
// （WEAK13-TRIAGE）で「本物の穴」と確定した13件を殺す。
//
// 対象と殺す形:
// - FRAGMENT_CACHE_MAX 64 → 65（L94）: 定数の直接固定と、
//   追い出しの境界挙動（65件投入後に最古が落ちていること）。
// - 統計 hits 初期値 0 → 1（L96）: 初期状態の deep-equal。
// - キャッシュキーの ext 成分（L106）: ext 名集合だけが違う
//   2回の構築が衝突せず、2回目も miss になること。
// - hits / misses の += 1 → += 2（L112 / L115）: 増分の実測。
// - 追い出し条件 >= → >（L117）と oldest 判定反転（L119）:
//   境界挙動（最古が落ちる）で両方とも検出する。
// - 空判定 > 0 → > 1（L132）: 1文字の式 'p' が全空扱いされず
//   フラグメントを返すこと。
// - ext 名の登録（L152 / L154 / L159）: ext 名を使った式で
//   uSrc2 行が出ること、ext スロット0の名前が使えること、
//   主スロットと同名の ext 名は登録されず uSrc2 行が出ないこと。
// - usesSim / usesExt の bool_flip（L203 / L207）: sim 変数・
//   ext 名を使う式で、対応する uniform / main 行が省略されず
//   フラグメントに含まれること。
//
// L141 / L154 の cmp_flip（ループ境界）は等価（正規化関数が
// 常に4件を返すため観測不能）として対象外。L91 のコメント中
// 数字はアーティファクトとして対象外。
//
// キャッシュと統計はモジュール全体で共有されるため、本テスト
// 内のケースはキー（式・名前の組）を全て相異なるものにし、
// 統計は増分で測る。
//
// 仕様の正は実装の現行挙動。
// Run: node scripts/weak13-expression-glsl-feedback.test.mjs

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

const F = await load('lib/expressionGlslFeedback.ts');
const stats = F.buildAttrFeedbackFragmentCacheStats;
const NAMES = ['a', 'b', 'c', 'd'];

// ---- 定数と統計の初期状態（L94 / L96） ------------------------------
check('FRAGMENT_CACHE_MAX は 64', F.FRAGMENT_CACHE_MAX === 64);
check('統計の初期値は hits 0 / misses 0', stats.hits === 0 && stats.misses === 0);

// ---- 1文字の式（L132）と統計の増分（L112 / L115） -------------------
{
  const m0 = stats.misses;
  const frag = F.buildAttrFeedbackFragment(['p'], NAMES);
  check("1文字の式 'p' がフラグメントを返す", typeof frag === 'string' && frag.includes('prev.r'));
  check('miss はちょうど +1', stats.misses === m0 + 1);
  const h0 = stats.hits;
  const again = F.buildAttrFeedbackFragment(['p'], NAMES);
  check('同一キーの再構築はキャッシュから同じ文字列', again === frag);
  check('hit はちょうど +1', stats.hits === h0 + 1);
}

// ---- キャッシュキーの ext 成分（L106） ------------------------------
{
  const a = F.buildAttrFeedbackFragment(['p + foo'], NAMES, ['foo', 'e1', 'e2', 'e3']);
  const m0 = stats.misses;
  const b = F.buildAttrFeedbackFragment(['p + bar'], NAMES, ['bar', 'e1', 'e2', 'e3']);
  check('ext 名集合が違う構築は miss になる（キー衝突なし）', stats.misses === m0 + 1);
  check('ext 構築 A は uSrc2 を含む', typeof a === 'string' && a.includes('uniform sampler2D uSrc2;'));
  check('ext 構築 B は uSrc2 を含む', typeof b === 'string' && b.includes('uniform sampler2D uSrc2;'));
}

// ---- キャッシュキーの ext 成分・同一式での照合（L106） ----------------
// 式と主名が同じで ext 名集合だけが違う2回は、別々に計算されな
// ければならない。キーの ext 成分が潰れる変異では、2回目が
// 1回目のフラグメントをキャッシュから返してしまう。
{
  const withFoo = F.buildAttrFeedbackFragment(['p + foo'], NAMES, ['foo', 'e1', 'e2', 'e3']);
  const m0 = stats.misses;
  const withZzz = F.buildAttrFeedbackFragment(['p + foo'], NAMES, ['zzz', 'e1', 'e2', 'e3']);
  check('ext ありの構築はフラグメントを返す', typeof withFoo === 'string');
  check('ext 名集合が違えば再計算される（miss）', stats.misses === m0 + 1);
  check('foo が ext に無い構築は null（キャッシュの混線なし）', withZzz === null);
}

// ---- ext 名の登録（L152 / L154 / L207） ------------------------------
{
  const frag = F.buildAttrFeedbackFragment(['p + foo'], NAMES, ['foo', 'e1', 'e2', 'e3']);
  check('ext スロット0の名前が w0 として解決される',
    typeof frag === 'string' && frag.includes('float w0 = src2.r;'));
  check('ext を使う式では ATTR_EXT の main 行が出る',
    typeof frag === 'string' && frag.includes('vec4 src2 = texture2D(uSrc2, vUv);'));
}

// ---- 主スロットと同名の ext 名は登録されない（L159） ------------------
{
  const frag = F.buildAttrFeedbackFragment(['p + foo'], ['foo', 'b', 'c', 'd'], ['foo', 'e1', 'e2', 'e3']);
  check('同名は主スロット（v0）で解決される', typeof frag === 'string' && frag.includes('v0'));
  check('同名の ext 名では uSrc2 行が出ない',
    typeof frag === 'string' && !frag.includes('uniform sampler2D uSrc2;'));
}

// ---- sim 変数を使う式（L203） ---------------------------------------
{
  const frag = F.buildAttrFeedbackFragment(['p + age'], NAMES);
  check('sim を使う式では uPosTex 行が出る',
    typeof frag === 'string' && frag.includes('uniform sampler2D uPosTex;'));
  check('sim を使う式では simAgeN が出る',
    typeof frag === 'string' && frag.includes('simAgeN'));
}

// ---- 追い出しの境界（L117 / L119） -----------------------------------
// 64件の上限に対し、相異なるキーを 65 件入れた後では最古の
// キーは落ちていなければならない（再構築が miss になる）。
{
  const first = ['p * 1.000001'];
  F.buildAttrFeedbackFragment(first, NAMES);
  for (let i = 2; i <= 65; i++) {
    F.buildAttrFeedbackFragment([`p * ${(1 + i * 0.000001).toFixed(6)}`], NAMES);
  }
  const m0 = stats.misses;
  F.buildAttrFeedbackFragment(first, NAMES);
  check('上限超過後は最古のキーが追い出されている（miss）', stats.misses === m0 + 1);
}

console.log(`weak13-expression-glsl-feedback: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

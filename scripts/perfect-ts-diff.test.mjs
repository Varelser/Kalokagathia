#!/usr/bin/env node
// perfect-ts-diff.test.mjs — テスト強化単位 PERFECT-TS-DIFF（仮名称）
//
// 目的: lib/keyRegistry/diff.ts の isChanged の数値閾値境界、
// オブジェクト／配列の既定値比較、CATEGORY_RANK の順位と
// resolveLayers の適用順、cloneConfigValue の複製規則を固定する
// 新規テスト。変異実測 (strata-apply-readonly-2) で本モジュールの
// スコアは 0.727 (16/22)、生き残り6件は数値変更判定の閾値近傍と
// 型ガードの論理演算子、カテゴリ順位、複製の plain 判定に集中して
// いた。本テストはその6件を殺すために書いた。
//
// あわせて、Z3 証明 (strata-z3-registry) で「定義上成り立たない
// 期待」として反例確定した2性質を、現行挙動の固定として記録する:
//  (a) 数値変更判定は非対称である (閾値が default 側依存)。
//  (b) computeDiff (isChanged 基準) と recipeHash (float32 正規化
//      後の厳密比較) は、小さい乖離で食い違うことがある。
// どちらも現行仕様の固定であり、製品コードの欠陥とは扱わない。
//
// 仕様の正は実装の現行挙動。疑問点は直さず実施記録に残す。
//
// Run: node scripts/perfect-ts-diff.test.mjs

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

const D = await load('lib/keyRegistry/diff.ts');

// KeyRegistryEntry の最小形: diff.ts が読むのは key / default /
// persistence.emptySentinelConfirmed だけ。
const entry = (key, def, extra = {}) => ({ key, default: def, ...extra });

// ---- isChanged: 数値分岐の型ガード (L17 &&) ------------------------
{
  const e = entry('n', 5);
  check('number: 同値は不変', D.isChanged(e, 5) === false);
  check('number: 変化は検出', D.isChanged(e, 6) === true);
  // 片方だけ数値のときは数値分岐に入らない (文字列は厳密比較)。
  check('number: 文字列 "5" は数値 5 と別物 (変更)', D.isChanged(e, '5') === true);
  check('number: 文字列 "abc" は変更', D.isChanged(e, 'abc') === true);
  check('number: NaN は変更として扱う', D.isChanged(e, NaN) === true);
  check('number: null は変更', D.isChanged(e, null) === true);
}

// ---- isChanged: 閾値の境界 (L20 > と絶対下限 1e-6) ------------------
{
  const e = entry('z', 0);
  // |diff| が閾値ちょうどのときは「不変」(厳密 > )。
  check('threshold: +1e-6 ちょうどは不変', D.isChanged(e, 1e-6) === false);
  check('threshold: -1e-6 ちょうどは不変', D.isChanged(e, -1e-6) === false);
  // 絶対下限 1e-6 が効く領域: 下限未満の乖離は不変。
  check('threshold: 5e-7 は下限未満で不変', D.isChanged(e, 5e-7) === false);
  check('threshold: 2e-7 は下限未満で不変', D.isChanged(e, 2e-7) === false);
  check('threshold: 1.5e-6 は検出', D.isChanged(e, 1.5e-6) === true);
  check('threshold: 0 は不変', D.isChanged(e, 0) === false);
  // 相対項 1e-6*|d| が支配する領域。
  const big = entry('big', 1e6);
  check('threshold: 相対項支配で 0.5 の乖離は不変', D.isChanged(big, 1e6 + 0.5) === false);
  check('threshold: 相対項支配で 2 の乖離は検出', D.isChanged(big, 1e6 + 2) === true);
  // 非対称性の固定 (Z3 反例の現行挙動): 閾値は default 側で決まる。
  check('threshold: 非対称 (default=1e6 側では検出)',
    D.isChanged(entry('a', 1e6), 1000001.0000005) === true);
  check('threshold: 非対称 (入れ替えると不変)',
    D.isChanged(entry('a', 1000001.0000005), 1e6) === false);
}

// ---- isChanged: オブジェクト／配列分岐の型ガード (L28) --------------
{
  const nul = entry('nul', null);
  // 欠落 (undefined) は null 既定値と別物として「変更」になる現行挙動。
  check('null default: undefined は変更', D.isChanged(nul, undefined) === true);
  check('null default: null は不変', D.isChanged(nul, null) === false);
  check('null default: 0 は変更', D.isChanged(nul, 0) === true);
  const arr = entry('arr', [1, 2]);
  check('array default: 同一内容は不変', D.isChanged(arr, [1, 2]) === false);
  check('array default: 内容違いは変更', D.isChanged(arr, [1, 3]) === true);
  check('array default: 欠落は既定値へ落ちて不変', D.isChanged(arr, undefined) === false);
  const obj = entry('obj', { a: 1 });
  check('object default: 同一内容は不変', D.isChanged(obj, { a: 1 }) === false);
  check('object default: 内容違いは変更', D.isChanged(obj, { a: 2 }) === true);
  check('object default: 明示 null は実値として変更', D.isChanged(obj, null) === true);
  const str = entry('str', 'x');
  check('string default: 同値は不変', D.isChanged(str, 'x') === false);
  check('string default: 違いは変更', D.isChanged(str, 'y') === true);
}

// ---- isChanged: emptySentinel 分岐の前提 ---------------------------
{
  const e = entry('s', '', { persistence: { emptySentinelConfirmed: true } });
  check('sentinel: raw 空文字は不変', D.isChanged(e, 'anything', '') === false);
  check('sentinel: raw 非空は変更', D.isChanged(e, '', 'x') === true);
  check('sentinel: raw 無しは値比較へ落ちる', D.isChanged(e, 'zzz') === true);
  check('sentinel: raw 無し・同値は不変', D.isChanged(e, '') === false);
}

// ---- computeDiff ----------------------------------------------------
{
  const entries = [entry('n', 5), entry('z', 0), entry('s', 'x')];
  check('computeDiff: 変更キーだけが残る',
    sameJson(D.computeDiff({ n: 5, z: 5e-7, s: 'y', unknown: 1 }, entries), ['s']));
  check('computeDiff: 型違いは変更として拾う',
    sameJson(D.computeDiff({ n: '5' }, entries), ['n']));
  check('computeDiff: 結果はキー順ソート',
    sameJson(D.computeDiff({ s: 'y', n: 9 }, entries), ['n', 's']));
  check('computeDiff: レジストリ外キーは無視',
    sameJson(D.computeDiff({ unknown: 1 }, entries), []));
}

// ---- recipeHash と computeDiff の見えの違い (現行挙動の固定) --------
{
  const entries = [entry('k', 1)];
  // 5e-7 の乖離: isChanged の閾値 (1e-6) 未満なので computeDiff には
  // 載らないが、recipeHash は float32 正規化後の厳密比較なので載る。
  check('views: 小さい乖離は computeDiff に載らない',
    sameJson(D.computeDiff({ k: 1.0000005 }, entries), []));
  check('views: 小さい乖離は recipeHash に載る',
    Object.prototype.hasOwnProperty.call(D.recipeHash({ k: 1.0000005 }, entries).diff, 'k'));
  check('views: 同値はどちらにも載らない',
    sameJson(D.computeDiff({ k: 1 }, entries), []) &&
    sameJson(D.recipeHash({ k: 1 }, entries).diff, {}));
}

// ---- CATEGORY_RANK と resolveLayers の適用順 (L85) ------------------
{
  check('CATEGORY_RANK: 正確な順位表', sameJson(D.CATEGORY_RANK,
    { geometry: 0, physics: 1, field: 2, optics: 3, camera: 4, composite: 5 }));
  const entries = [entry('k', 'dflt')];
  // geometry (rank 0) が physics (rank 1) より先に適用され、後勝ちで
  // physics が残る。id の辞書順 (aaa < zzz) に引っ張られない。
  const r = D.resolveLayers(entries, {}, [
    { id: 'zzz', category: 'geometry', ops: { k: 'geo' } },
    { id: 'aaa', category: 'physics', ops: { k: 'phys' } },
  ], {});
  check('layers: カテゴリ順で後勝ち', r.state.k === 'phys');
  check('layers: provenance は最後の適用元', r.provenance.k === 'patch:aaa');
  check('layers: 競合が記録される',
    sameJson(r.conflicts, [{ key: 'k', from: 'patch:zzz', to: 'patch:aaa' }]));
  // 未知カテゴリは既知の全カテゴリより後。
  const r2 = D.resolveLayers(entries, {}, [
    { id: 'a', category: 'composite', ops: { k: 'comp' } },
    { id: 'b', category: 'mystery', ops: { k: 'mys' } },
  ], {});
  check('layers: 未知カテゴリは最後', r2.state.k === 'mys' && r2.provenance.k === 'patch:b');
  // user が最後に勝つ。
  const r3 = D.resolveLayers(entries, {}, [
    { id: 'p', category: 'geometry', ops: { k: 'patch' } },
  ], { k: 'user' });
  check('layers: user が最後に勝つ', r3.state.k === 'user' && r3.provenance.k === 'user');
  // 既定値オブジェクトは複製されて入る (解決結果を壊しても既定値は無事)。
  const oEntries = [entry('o', { x: 1 })];
  const r4 = D.resolveLayers(oEntries, {}, [], {});
  check('layers: 既定値オブジェクトは複製される', r4.state.o !== oEntries[0].default);
  r4.state.o.x = 99;
  check('layers: 解決結果の変更が既定値へ漏れない', oEntries[0].default.x === 1);
}

// ---- cloneConfigValue の複製規則 (L113) ------------------------------
{
  const src = { a: { b: 1 }, arr: [{ c: 2 }] };
  const cl = D.cloneConfigValue(src);
  check('clone: plain object は別参照', cl !== src);
  check('clone: ネストも別参照', cl.a !== src.a && cl.arr !== src.arr && cl.arr[0] !== src.arr[0]);
  cl.a.b = 99;
  check('clone: 複製側の変更が元へ漏れない', src.a.b === 1);
  const np = Object.create(null);
  np.x = { y: 1 };
  const cl2 = D.cloneConfigValue(np);
  check('clone: null-prototype も複製される', cl2 !== np && cl2.x !== np.x && cl2.x.y === 1);
  class Foo { constructor() { this.v = { n: 1 }; } }
  const f = new Foo();
  check('clone: plain でないオブジェクトは共有される', D.cloneConfigValue(f) === f);
  check('clone: プリミティブはそのまま',
    D.cloneConfigValue(5) === 5 && D.cloneConfigValue(null) === null && D.cloneConfigValue('s') === 's');
}

// ---- summary ---------------------------------------------------------
if (failures > 0) {
  console.error(`perfect-ts-diff: ${checks - failures}/${checks} checks passed, ${failures} FAILED`);
  process.exit(1);
}
console.log(`perfect-ts-diff: ${checks}/${checks} checks passed`);
console.log('ALL PASS');

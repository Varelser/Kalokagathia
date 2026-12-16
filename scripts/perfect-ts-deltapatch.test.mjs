#!/usr/bin/env node
// perfect-ts-deltapatch.test.mjs — テスト強化単位 PERFECT-TS-DELTAPATCH（仮名称）
//
// 目的: lib/keyRegistry/deltaPatch.ts の validatePatch の入口ガード
// (patch 自体と id の検査)、typeOk のユニオン解釈 (リテラルのみの
// ユニオンと、'|' を含まない型文字列の扱い)、serializePatch の
// 正確な整形 (インデント2) を固定する新規テスト。変異実測
// (strata-apply-readonly-2) で本モジュールのスコアは 0.793 (23/29)、
// 生き残り実変異5件はこの3か所に集中していた。本テストはその5件を
// 殺すために書いた (残る1件はコメント内の § 記号への num_shift で、
// 原理的に殺害不能なアーティファクト)。
//
// 仕様の正は実装の現行挙動。疑問点は直さず実施記録に残す。
//
// Run: node scripts/perfect-ts-deltapatch.test.mjs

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

const P = await load('lib/keyRegistry/deltaPatch.ts');

// KeyRegistryEntry の最小形: deltaPatch が読むのは key / type /
// range / persistence.emptySentinelConfirmed だけ。
const ENTRIES = [
  { key: 'numKey', type: 'number', range: { min: 0, max: 10 } },
  { key: 'strKey', type: 'string' },
  { key: 'litOnly', type: "'a' | 'b'" },
  { key: 'bareLit', type: "'a'" },
  { key: 'primUnion', type: 'number|boolean' },
  { key: 'namedType', type: 'SomeNamedType' },
  { key: 'noType' },
];
const patch = (ops, extra = {}) => ({
  format: 'kalokagathia-delta-patch', version: 1, id: 't', category: 'physics',
  explicitEmptySentinels: [], ops, ...extra,
});
const hasErr = (v, frag) => v.errors.some((e) => e.includes(frag));

// ---- validatePatch: patch 自体のガード (L94) ------------------------
{
  check('guard: null は not an object の1件だけ',
    sameJson(P.validatePatch(null, ENTRIES), { ok: false, errors: ['patch is not an object'] }));
  check('guard: undefined も同じ',
    sameJson(P.validatePatch(undefined, ENTRIES), { ok: false, errors: ['patch is not an object'] }));
  check('guard: 文字列は not an object の1件だけ',
    sameJson(P.validatePatch('a string', ENTRIES), { ok: false, errors: ['patch is not an object'] }));
  check('guard: 数値も not an object の1件だけ',
    sameJson(P.validatePatch(42, ENTRIES), { ok: false, errors: ['patch is not an object'] }));
}

// ---- validatePatch: id のガード (L97) --------------------------------
{
  const numId = P.validatePatch(patch({ numKey: 5 }, { id: 42 }), ENTRIES);
  check('id: 数値 id は id エラー', !numId.ok && hasErr(numId, 'id is required (string)'));
  const emptyId = P.validatePatch(patch({ numKey: 5 }, { id: '' }), ENTRIES);
  check('id: 空文字 id は id エラー', !emptyId.ok && hasErr(emptyId, 'id is required (string)'));
  const noId = P.validatePatch(patch({ numKey: 5 }, { id: undefined }), ENTRIES);
  check('id: 欠落は id エラー', !noId.ok && hasErr(noId, 'id is required (string)'));
  check('id: 正常な id は通る', P.validatePatch(patch({ numKey: 5 }), ENTRIES).ok);
}

// ---- typeOk: リテラルのみのユニオン (L71) -----------------------------
{
  check('union-lit: メンバー値は通る', P.validatePatch(patch({ litOnly: 'a' }), ENTRIES).ok);
  check('union-lit: もう一方のメンバーも通る', P.validatePatch(patch({ litOnly: 'b' }), ENTRIES).ok);
  const bad = P.validatePatch(patch({ litOnly: 'c' }), ENTRIES);
  check('union-lit: 非メンバーは type mismatch',
    !bad.ok && hasErr(bad, 'type mismatch: litOnly'));
  const badNum = P.validatePatch(patch({ litOnly: 7 }), ENTRIES);
  check('union-lit: 数値も type mismatch', !badNum.ok && hasErr(badNum, 'type mismatch: litOnly'));
}

// ---- typeOk: '|' を含まない型文字列と型なし (L62) ---------------------
{
  // '|' を含まない型文字列はユニオン解釈に入らず、解釈不能として
  // 検証を委ねる (現行挙動の固定)。単独リテラル型も同じ。
  check('bare-lit: 一致値は通る', P.validatePatch(patch({ bareLit: 'a' }), ENTRIES).ok);
  check('bare-lit: 不一致値も委ねられて通る (現行挙動)',
    P.validatePatch(patch({ bareLit: 'b' }), ENTRIES).ok);
  // 型が無いエントリは例外にならず委ねられる。
  let threw = false;
  let v;
  try { v = P.validatePatch(patch({ noType: 123 }), ENTRIES); } catch { threw = true; }
  check('no-type: 例外にならず通る', !threw && v !== undefined && v.ok);
  // 名前だけの型 (解釈不能) も委ねられる。
  check('named: 解釈不能な型名は委ねられる',
    P.validatePatch(patch({ namedType: { anything: true } }), ENTRIES).ok);
  // プリミティブ・ユニオンはメンバー単位で判定される。
  check('prim-union: 数値は通る', P.validatePatch(patch({ primUnion: 3 }), ENTRIES).ok);
  check('prim-union: 真偽値は通る', P.validatePatch(patch({ primUnion: true }), ENTRIES).ok);
  const badPrim = P.validatePatch(patch({ primUnion: 'x' }), ENTRIES);
  check('prim-union: 文字列は type mismatch',
    !badPrim.ok && hasErr(badPrim, 'type mismatch: primUnion'));
}

// ---- validatePatch: 範囲検査の前提 (周辺の固定) -----------------------
{
  check('range: 範囲内は通る', P.validatePatch(patch({ numKey: 10 }), ENTRIES).ok);
  const oor = P.validatePatch(patch({ numKey: 11 }), ENTRIES);
  check('range: 範囲外は out of range', !oor.ok && hasErr(oor, 'out of range: numKey'));
  const unk = P.validatePatch(patch({ nope: 1 }), ENTRIES);
  check('unknown: 未知キーは unknown key', !unk.ok && hasErr(unk, 'unknown key: nope'));
}

// ---- serializePatch の正確な整形 (L150) ------------------------------
{
  const created = P.createPatch(
    { id: 's1', category: 'geometry', ops: { numKey: 3 } }, ENTRIES);
  check('serialize: createPatch は hash を持つ',
    typeof created.hash === 'string' && created.hash === P.patchHash(created));
  const out = P.serializePatch(created);
  const expected = JSON.stringify({
    format: 'kalokagathia-delta-patch', version: 1, id: 's1', category: 'geometry',
    explicitEmptySentinels: [], ops: { numKey: 3 }, hash: created.hash,
  }, null, 2) + '\n';
  check('serialize: インデント2の正規形と完全一致', out === expected);
  check('serialize: 2スペースのインデント行がある',
    out.includes('\n  "format": "kalokagathia-delta-patch",'));
  check('serialize: 3スペースにはならない', !out.includes('\n   "format"'));
  check('serialize: 末尾は改行1つ', out.endsWith('}\n') && !out.endsWith('}\n\n'));
  const round = P.parsePatch(out, ENTRIES);
  check('serialize: 読み戻しで hash が保たれる', round.hash === created.hash);
}

// ---- summary ---------------------------------------------------------
if (failures > 0) {
  console.error(`perfect-ts-deltapatch: ${checks - failures}/${checks} checks passed, ${failures} FAILED`);
  process.exit(1);
}
console.log(`perfect-ts-deltapatch: ${checks}/${checks} checks passed`);
console.log('ALL PASS');

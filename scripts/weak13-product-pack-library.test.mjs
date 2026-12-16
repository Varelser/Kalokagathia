#!/usr/bin/env node
// weak13-product-pack-library.test.mjs — テスト強化単位 #345
// WEAK13-PRODUCTPACKLIBRARY
//
// 目的: lib/productPackLibrary.ts のロジック（signature 照合と
// 参照バンドル／ファミリーの収集フィルタ）のうち、変異実測
// （WEAK13-TRIAGE）で「本物の穴」と確定した7件を殺す。
//
// 対象:
// - matchesSignature の === → !==（L29）: signature と異なる
//   config が一致扱いになり、inferProductPackBundleId が誤った
//   バンドルを返す。
// - getReferencedProductPackBundleIds のフィルタ述語（L62）と
//   families 側フィルタ（L68）の同型3件ずつ（typeof 反転、
//   && → ||、length > 0 → > 1）。
//
// 殺す形: 実バンドルの signature から組み立てた config での
// 推論・収集の振る舞い assert。
//
// 仕様の正は実装の現行挙動。
// Run: node scripts/weak13-product-pack-library.test.mjs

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

const M = await load('lib/productPackLibrary.ts');
const A = await load('lib/appStateConfig.ts');
const BASE = A.DEFAULT_CONFIG;
const bundles = M.PRODUCT_PACK_BUNDLES;
check('バンドルが1件以上ある', bundles.length > 0);

// signature を満たす config と、1キーだけ外した config を作る。
const target = bundles[0];
const sigKeys = Object.keys(target.signature);
check('先頭バンドルの signature が空でない', sigKeys.length > 0);
const matching = { ...BASE, ...target.signature };
const offKey = sigKeys[0];
const offValue = typeof target.signature[offKey] === 'number'
  ? target.signature[offKey] + 1
  : '__weak13_off__';
const nonMatching = { ...matching, [offKey]: offValue };

// ---- matchesSignature / inferProductPackBundleId（L29） --------------
check('signature を満たす config はそのバンドルと推論される',
  M.inferProductPackBundleId(matching) === target.id);
check('signature を1キー外すと推論は null',
  M.inferProductPackBundleId(nonMatching) === null);

// ---- getReferencedProductPackBundleIds（L62） -------------------------
check('参照バンドル収集: 一致分だけが返る',
  sameJson(M.getReferencedProductPackBundleIds([matching, nonMatching]), [target.id]));
check('参照バンドル収集: 一致なしは空配列',
  sameJson(M.getReferencedProductPackBundleIds([nonMatching]), []));
check('参照バンドル収集: 重複は1件に畳まれる',
  sameJson(M.getReferencedProductPackBundleIds([matching, matching]), [target.id]));

// ---- getReferencedProductPackFamilies（L68） ---------------------------
check('参照ファミリー収集: バンドルの family が返る',
  sameJson(M.getReferencedProductPackFamilies([matching]), [target.family]));
check('参照ファミリー収集: 一致なしは空配列',
  sameJson(M.getReferencedProductPackFamilies([nonMatching]), []));

console.log(`weak13-product-pack-library: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

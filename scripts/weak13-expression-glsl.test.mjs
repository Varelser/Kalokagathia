#!/usr/bin/env node
// weak13-expression-glsl.test.mjs — テスト強化単位 #339
// WEAK13-EXPRESSIONGLSL
//
// 目的: lib/expressionGlsl.ts の astToGlsl（式言語から GLSL への
// 変換器）のうち、変異実測（WEAK13-TRIAGE）で「本物の穴」と
// 確定した19件を殺す。生存変異は生成文字列の定数ではなく変換
// ロジックそのもの（単項・三項・二項の null ガード、演算子の
// 選択、比較の生成形と真値、剰余のゼロ割ガード、&& / || の
// 入れ替わり、ATTR_SIM_MAIN_LINES の clamp 下限）にあった。
//
// 殺す形: 対象の演算子を使う式を compileExpression / 手組み AST
// で astToGlsl に通し、生成文字列の完全一致と、変換不能時は
// null が返ることを assert する。L56 の型エイリアス bool_flip
// はアーティファクト（型レベルのみ）のため対象外。
//
// 仕様の正は実装の現行挙動。
// Run: node scripts/weak13-expression-glsl.test.mjs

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

const E = await load('lib/expression.ts');
const G = await load('lib/expressionGlsl.ts');

const resolveSelf = (name) => (['x', 't', 'age', 'vel', 'rad'].includes(name) ? name : null);
const resolveNull = () => null;
const glsl = (text, resolve = resolveSelf) => {
  const c = E.compileExpression(text, ['x', 't', 'age', 'vel', 'rad']);
  if (!c.ok) return 'COMPILE_FAIL';
  return G.astToGlsl(c.ast, resolve);
};
const num = (value) => ({ type: 'num', value });
const vr = (name) => ({ type: 'var', name });

// ---- 単項（L204 / L205） -------------------------------------------
check('単項マイナス', glsl('-x') === '(-x)');
check('論理否定は == 0.0 の形', glsl('!x') === '((x) == 0.0 ? 1.0 : 0.0)');
check('単項マイナス: 引数が変換不能なら null',
  G.astToGlsl({ type: 'unary', op: '-', arg: vr('x') }, resolveNull) === null);
check('論理否定: 引数が変換不能なら null',
  G.astToGlsl({ type: 'unary', op: '!', arg: vr('x') }, resolveNull) === null);

// ---- 三項（L211 / L212） -------------------------------------------
check('三項の条件は != 0.0', glsl('x ? 1 : 2') === '((x) != 0.0 ? (1.0) : (2.0))');
check('三項: 条件が変換不能なら null',
  // oxlint-disable-next-line unicorn/no-thenable -- AST の実フィールド名 then（対象モジュールの仕様）
  G.astToGlsl({ type: 'ternary', cond: vr('x'), then: num(1), else: num(2) }, resolveNull) === null);
check('三項: then が変換不能なら null',
  // oxlint-disable-next-line unicorn/no-thenable -- AST の実フィールド名 then（対象モジュールの仕様）
  G.astToGlsl({ type: 'ternary', cond: num(1), then: vr('x'), else: num(2) }, resolveNull) === null);
check('三項: else が変換不能なら null',
  // oxlint-disable-next-line unicorn/no-thenable -- AST の実フィールド名 then（対象モジュールの仕様）
  G.astToGlsl({ type: 'ternary', cond: num(1), then: num(1), else: vr('x') }, resolveNull) === null);

// ---- 二項の null ガード（L217） ------------------------------------
check('二項: 片側が変換不能なら null',
  G.astToGlsl({ type: 'binary', op: '+', left: vr('x'), right: num(1) }, resolveNull) === null);
check('二項: 両側が変換不能なら null',
  G.astToGlsl({ type: 'binary', op: '+', left: vr('x'), right: vr('t') }, resolveNull) === null);

// ---- 剰余のゼロ割ガード（L230） ------------------------------------
check('剰余は == 0.0 ガード付きの形',
  glsl('x % 2') === '((2.0) == 0.0 ? 0.0 : ((x) - (2.0) * floor(((x) / (2.0)))))');

// ---- 比較の生成形と真値（L234 / L235 / L236 / L238） ----------------
check('"<" の生成形', glsl('x < 2') === '((x) < (2.0) ? 1.0 : 0.0)');
check('"<=" の生成形（default に落ちない）', glsl('x <= 2') === '((x) <= (2.0) ? 1.0 : 0.0)');
check('">" の生成形', glsl('x > 2') === '((x) > (2.0) ? 1.0 : 0.0)');
check('">=" の生成形', glsl('x >= 2') === '((x) >= (2.0) ? 1.0 : 0.0)');
check('"==" の生成形', glsl('x == 2') === '((x) == (2.0) ? 1.0 : 0.0)');
check('"!=" の生成形', glsl('x != 2') === '((x) != (2.0) ? 1.0 : 0.0)');

// ---- && / || の生成（L245 / L246 / L247 / L248） ---------------------
check('"&&" の生成形',
  G.astToGlsl({ type: 'binary', op: '&&', left: vr('x'), right: vr('t') }, resolveSelf)
    === '(((x) != 0.0 && (t) != 0.0) ? 1.0 : 0.0)');
check('"||" の生成形',
  G.astToGlsl({ type: 'binary', op: '||', left: vr('x'), right: vr('t') }, resolveSelf)
    === '(((x) != 0.0 || (t) != 0.0) ? 1.0 : 0.0)');

// ---- ATTR_SIM_MAIN_LINES の clamp 下限（L157 / L158） ----------------
check('simAgeN の clamp 下限は 0.0',
  G.ATTR_SIM_MAIN_LINES.includes('  float simAgeN = clamp(simPos.w / uAgeDenom, 0.0, 1.0);'));
check('simRadN の clamp 下限は 0.0',
  G.ATTR_SIM_MAIN_LINES.includes('  float simRadN = clamp(length(simPos.xyz) / uRadiusDenom, 0.0, 1.0);'));

console.log(`weak13-expression-glsl: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

#!/usr/bin/env node
// perfect-ts-gpgpu-bind-constraints.test.mjs — 単位 #394
// PERFECT-TS-GPGPUBINDCONSTRAINTS
//
// 対象: lib/gpgpuBindConstraints.ts（拘束定義）の
// テスト強化。変異実測（2026-12-15）で生き残った13件を対象に、
// 定数・解析・直列化を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-bind-constraints.test.mjs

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

const M = await load('lib/gpgpuBindConstraints.ts');

check('定数', M.BIND_CONSTRAINT_MAX_DEFS === 16
  && M.BIND_CONSTRAINT_MAX_CHARS === 262144 && M.BIND_GOAL_MAX === 65536);
check('空は空', M.parseBindConstraints(null).defs.length === 0
  && M.parseBindConstraints('').issues.length === 0);
check('正常解析', (() => {
  const r = M.parseBindConstraints(JSON.stringify(
    [{ id: 'a', groupId: 'g', maxRadius: 2, name: 'n' }]));
  return r.defs.length === 1 && r.defs[0].name === 'n' && r.issues.length === 0;
})());
check('1文字id', M.parseBindConstraints(JSON.stringify(
  [{ id: 'x', groupId: 'y', maxRadius: 1 }])).defs.length === 1);
check('不正id', M.parseBindConstraints(JSON.stringify(
  [{ id: 'a b', groupId: 'g', maxRadius: 1 }])).defs.length === 0);
check('非オブジェクト行', M.parseBindConstraints(JSON.stringify(['x'])).issues.length === 1);
check('名前なしは空文字', M.parseBindConstraints(JSON.stringify(
  [{ id: 'a', groupId: 'g', maxRadius: 1 }])).defs[0].name === '');
check('往復', (() => {
  const defs = M.parseBindConstraints(JSON.stringify(
    [{ id: 'a', groupId: 'g', maxRadius: 2 }])).defs;
  return M.parseBindConstraints(M.serializeBindConstraints(defs)).defs.length === 1;
})());
check('空の直列化', M.serializeBindConstraints([]) === '');

console.log(`perfect-ts-gpgpu-bind-constraints: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

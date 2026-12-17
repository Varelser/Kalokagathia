#!/usr/bin/env node
// perfect-ts-coupling.test.mjs — 単位 #373
// PERFECT-TS-COUPLING
//
// 対象: lib/coupling.ts（連成登録簿と双子計算）の
// テスト強化。変異実測（2026-12-15）で生き残った22件を対象に、
// ベクトル演算・登録順序・製品配線・接触双子を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-coupling.test.mjs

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

const M = await load('lib/coupling.ts');

// ---- ベクトル演算 ---------------------------------------------------------------------
check('add', JSON.stringify(M.add([1, 2, 3], [10, 20, 30])) === '[11,22,33]');
check('sub', JSON.stringify(M.sub([1, 2, 3], [10, 20, 30])) === '[-9,-18,-27]');
check('scale', JSON.stringify(M.scale([1, 2, 3], 2)) === '[2,4,6]');
check('dot', M.dot([1, 2, 3], [10, 20, 30]) === 140);
check('cross', JSON.stringify(M.cross([1, 2, 3], [4, 5, 6])) === '[-3,6,-3]');
check('norm', M.norm([3, 4, 0]) === 5);

// ---- 登録簿の順序 -----------------------------------------------------------------------
const reg = (id, stageOrder) => ({
  id, a: 'field', b: 'rigid', direction: 'one-way',
  exchanged: [{ kind: 'force', to: 'rigid', hasReaction: false }],
  dtPolicy: { mode: 'independent' }, stageOrder, enabled: true,
  calibration: { scale: 1, note: '' },
});
const registry = new M.CouplingRegistry();
registry.register(reg('b-pair', 1));
registry.register(reg('a-pair', 1));
registry.register(reg('c-pair', 0));
check('実行順は stageOrder 昇順・同順は id 順',
  JSON.stringify(registry.list().map((p) => p.id)) === '["c-pair","a-pair","b-pair"]');

// ---- 製品配線 -----------------------------------------------------------------------------
const pairs = M.productPairsAsRegistered();
const byId = new Map(pairs.map((p) => [p.id, p]));
check('field-rigid-curl は反作用なし・有効', (() => {
  const p = byId.get('field-rigid-curl');
  return p.enabled === true && p.exchanged.every((e) => e.hasReaction === false);
})());
check('legacy 接触は反作用なし・有効', (() => {
  const p = byId.get('rigid-particle-contact-legacy');
  return p.enabled === true && p.exchanged[0].hasReaction === false;
})());
check('grid-particle は反作用なし・有効', (() => {
  const p = byId.get('grid-particle-flip-pyro');
  return p.enabled === true && p.exchanged[0].hasReaction === false;
})());

// ---- 接触双子 -----------------------------------------------------------------------------
const body = () => ({ pos: [0, 0, 0], vel: [0, 0, 0], angVel: [0, 0, 0], mass: 10, radius: 2 });
const opts = { bounce: 0.5, reaction: false, pairId: 'test', step: 0 };
check('表面ちょうどは接触なし', (() => {
  const p = { pos: [2, 0, 0], vel: [-1, 0, 0], mass: 1 };
  const ex = M.collideParticleWithBodiesTwin(p, 0, [body()], opts);
  return ex.length === 0 && p.vel[0] === -1;
})());
check('接近接触は反射', (() => {
  const p = { pos: [1, 0, 0], vel: [-2, 0, 0], mass: 1 };
  const ex = M.collideParticleWithBodiesTwin(p, 0, [body()], opts);
  return ex.length === 1 && p.pos[0] === 2 && p.vel[0] === 1;
})());
check('接線速度は交換なし', (() => {
  const p = { pos: [1, 0, 0], vel: [0, 3, 0], mass: 1 };
  const ex = M.collideParticleWithBodiesTwin(p, 0, [body()], opts);
  return ex.length === 0 && p.vel[1] === 3;
})());
check('中心一致は +Y へ', (() => {
  const p = { pos: [0, 0, 0], vel: [0, -1, 0], mass: 1 };
  M.collideParticleWithBodiesTwin(p, 0, [body()], opts);
  return p.pos[1] === 2;
})());

check('距離ちょうど 1e-6 は +Y へ', (() => {
  const p = { pos: [1e-6, 0, 0], vel: [0, -1, 0], mass: 1 };
  M.collideParticleWithBodiesTwin(p, 0, [body()], opts);
  return p.pos[0] === 0 && p.pos[1] === 2;
})());

console.log(`perfect-ts-coupling: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

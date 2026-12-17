#!/usr/bin/env node
// perfect-ts-gpgpu-path-follow.test.mjs — 単位 #370
// PERFECT-TS-GPGPUPATHFOLLOW
//
// 対象: lib/gpgpuPathFollow.ts（パス追従フォース）の
// テスト強化。変異実測（2026-12-15）で生き残った21件を対象に、
// 速度の正規化・解決・双子計算を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-path-follow.test.mjs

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

const M = await load('lib/gpgpuPathFollow.ts');
const D = await load('lib/appStateConfigDefaults.ts');

// ---- 定数と速度 ---------------------------------------------------------------------
check('先読み秒', M.PATH_FOLLOW_LOOKAHEAD_SECONDS === 0.25);
check('既定速度', M.PATH_FOLLOW_DEFAULT_SPEED === 2);
check('速度リスト正規化', JSON.stringify(M.parsePathFollowSpeeds([0.5, -1, 'x', NaN, 3])) === '[0.5,-1,-1,-1,3]');
check('速度リスト上限8', M.parsePathFollowSpeeds([1, 2, 3, 4, 5, 6, 7, 8, 9]).length === 8);
check('速度リスト非配列', JSON.stringify(M.parsePathFollowSpeeds('x')) === '[]');
check('速度取得', M.pathFollowSpeedAt([0.5, -1], 0) === 0.5);
check('速度取得 既定', M.pathFollowSpeedAt([0.5, -1], 1) === 2 && M.pathFollowSpeedAt([], 0) === 2);

// ---- 解決 -----------------------------------------------------------------------------
const base = { ...D.DEFAULT_CONFIG };
check('資産なしは無効', (() => {
  const r = M.resolvePathFollow(base);
  return r.active === false && r.pathIndex === 0 && r.path === null && r.speed === 2 && r.lookAhead === 0.5;
})());
const withPath = { ...base, gpgpuPathFollowEnabled: true, gpgpuSteerSeekPath: '0,0,0;10,0,0' };
check('資産ありで有効', (() => {
  const r = M.resolvePathFollow(withPath);
  return r.active === true && r.path !== null && r.pathIndex === 0;
})());
check('複数パス既定は先頭・指定は丸め', (() => {
  const cfg = { ...base, gpgpuPathFollowEnabled: true, gpgpuPathFollowPathIndex: undefined,
    gpgpuSteerSeekPaths: JSON.stringify([{ points: '0,0,0;10,0,0' }, { points: '0,5,0;10,5,0' }]) };
  return M.resolvePathFollow(cfg).pathIndex === 0
    && M.resolvePathFollow({ ...cfg, gpgpuPathFollowPathIndex: 1 }).pathIndex === 1
    && M.resolvePathFollow({ ...cfg, gpgpuPathFollowPathIndex: 99 }).pathIndex === 1;
})());
check('無効なら資産があっても無効', M.resolvePathFollow({ ...withPath, gpgpuPathFollowEnabled: false }).active === false);
check('付着スロット0でも有効', (() => {
  const r = M.resolvePathFollow({
    ...withPath,
    gpgpuPathFollowAttachEnabled: true,
    gpgpuAttrNames: ['pathAttachPath', 'pathAttachArc'],
  });
  return r.attach.active === true && r.attach.pathSlot === 0 && r.attach.arcSlot === 1;
})());

// ---- 双子計算と付着状態 -------------------------------------------------------------------
check('目標点上では速度ゼロへ', JSON.stringify(M.pathFollowForceTwin(
  { x: 0, y: 0, z: 0 }, { x: 1, y: 2, z: 3 },
  { points: [{ x: 0, y: 0, z: 0 }], closed: false }, 2, 0, 1, 1 / 60)) === '{"x":0,"y":0,"z":0}');
check('付着復号 境界0.5', (() => {
  const d = M.decodePathAttachState(3, 0.5);
  return d !== null && d.arc === 3 && d.pathIndex === 0;
})());
check('付着復号 未付着', M.decodePathAttachState(0, 0) === null);
check('付着符号化', JSON.stringify(M.encodePathAttachState(3, 2)) === '{"arcValue":3,"pathValue":3}');
check('付着点 空', JSON.stringify(M.pathAttachPoint({ points: [], closed: false }, 1)) === '{"x":0,"y":0,"z":0}');
check('付着点 単点', JSON.stringify(M.pathAttachPoint({ points: [{ x: 1, y: 2, z: 3 }], closed: false }, 1)) === '{"x":1,"y":2,"z":3}');
check('付着点 中点', JSON.stringify(M.pathAttachPoint(
  { points: [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }], closed: false }, 5)) === '{"x":5,"y":0,"z":0}');

console.log(`perfect-ts-gpgpu-path-follow: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

#!/usr/bin/env node
// perfect-ts-source-editor.test.mjs — 単位 #357 PERFECT-TS-SOURCEEDITOR
//
// 対象: lib/sourceEditor.ts（放射源エディタの位置計算）のテスト強化。
// 変異実測（2026-12-15）で生き残った10件を対象に、リング配置の
// ガード条件・パッド座標の往復とスナップ・配列の穴埋めを固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-source-editor.test.mjs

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
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/sourceEditor.ts');

// ---- 定数 -------------------------------------------------------------------
check('SOURCE_EDITOR_RANGE = 5000', M.SOURCE_EDITOR_RANGE === 5000);

// ---- ringComponent のガードと配置 --------------------------------------------
const zero = (r) => r.x === 0 && r.z === 0;
check('spread 0 では原点', zero(M.ringComponent(0, 4, 0)));
check('spread 負では原点', zero(M.ringComponent(0, 4, -10)));
check('count 1 では原点（spread あり）', zero(M.ringComponent(0, 1, 100)));
check('count 0 では原点（spread あり）', zero(M.ringComponent(0, 0, 100)));
// 小さな正の spread でもリングは有効（<= 1 への変異を殺す）
check('spread 0.5 は有効', near(M.ringComponent(0, 4, 0.5).x, 0.5));
// 4分割: index 0 は +X、1 は +Z、2 は -X
check('index 0 は +X', near(M.ringComponent(0, 4, 100).x, 100) && near(M.ringComponent(0, 4, 100).z, 0));
check('index 1 は +Z', near(M.ringComponent(1, 4, 100).x, 0) && near(M.ringComponent(1, 4, 100).z, 100));
check('index 2 は -X', near(M.ringComponent(2, 4, 100).x, -100));

// ---- effective / offset の往復 ------------------------------------------------
const off = { x: 10, y: 20, z: 30 };
const eff = M.effectivePosition(off, 1, 4, 100);
check('effective はリングを加える', near(eff.x, 10) && eff.y === 20 && near(eff.z, 130));
const back = M.offsetFromEffective(eff, 1, 4, 100);
check('offset へ往復する', near(back.x, 10) && back.y === 20 && near(back.z, 30));

// ---- worldToPad / padToWorld --------------------------------------------------
check('原点はパッド中央', M.worldToPad({ x: 0, y: 0, z: 0 }).rx === 0.5 && M.worldToPad({ x: 0, y: 0, z: 0 }).ry === 0.5);
check('範囲の端は 0 と 1', M.worldToPad({ x: -5000, y: 0, z: 5000 }).rx === 0 && M.worldToPad({ x: -5000, y: 0, z: 5000 }).ry === 1);
check('範囲外はクランプ', M.worldToPad({ x: 99999, y: 0, z: -99999 }).rx === 1 && M.worldToPad({ x: 99999, y: 0, z: -99999 }).ry === 0);
check('4分の1位置', M.worldToPad({ x: -2500, y: 0, z: 2500 }).rx === 0.25 && M.worldToPad({ x: -2500, y: 0, z: 2500 }).ry === 0.75);
check('パッド中央は原点', M.padToWorld(0.5, 0.5).x === 0 && M.padToWorld(0.5, 0.5).z === 0);
check('パッド端は範囲の端', M.padToWorld(0, 1).x === -5000 && M.padToWorld(0, 1).z === 5000);
check('パッド比率のクランプ下', M.padToWorld(-1, -1).x === -5000 && M.padToWorld(-1, -1).z === -5000);
check('パッド比率のクランプ上', M.padToWorld(2, 2).x === 5000 && M.padToWorld(2, 2).z === 5000);
// スナップ粒度10: rx=0.5004 は 4 → 0 に、rx=0.5006 は 6 → 10 に丸まる
check('スナップ下側', M.padToWorld(0.5004, 0.5).x === 0);
check('スナップ上側', M.padToWorld(0.5006, 0.5).x === 10);
check('往復（スナップ内）', M.padToWorld(M.worldToPad({ x: 1230, y: 0, z: -4560 }).rx, M.worldToPad({ x: 1230, y: 0, z: -4560 }).ry).x === 1230);

// ---- withPosition ---------------------------------------------------------------
const base = [{ x: 1, y: 2, z: 3 }];
const replaced = M.withPosition(base, 3, 2, { x: 9, y: 9, z: 9 });
check('長さは count まで穴埋め', replaced.length === 3);
check('既存は複写される', replaced[0].x === 1 && replaced[0] !== base[0]);
check('穴はゼロ', replaced[1].x === 0 && replaced[1].y === 0 && replaced[1].z === 0);
check('対象が置き換わる', replaced[2].x === 9);
check('元配列は不変', base.length === 1 && base[0].x === 1);
const grown = M.withPosition(undefined, 2, 4, { x: 5, y: 5, z: 5 });
check('index が長さを決める', grown.length === 5 && grown[4].x === 5 && grown[0].x === 0);
check('長さちょうどで余分なし', M.withPosition(base, 1, 0, { x: 7, y: 7, z: 7 }).length === 1);

console.log(`perfect-ts-source-editor: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

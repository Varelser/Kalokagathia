#!/usr/bin/env node
// perfect-ts-gpgpu-spawn-collide.test.mjs — 単位 #384
// PERFECT-TS-GPGPUSPAWNCOLLIDE
//
// 対象: lib/gpgpuSpawnCollide.ts（スポーン衝突判定）の
// テスト強化。変異実測（2026-12-15）で生き残った18件を対象に、
// 定数と衝突量の計算を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-spawn-collide.test.mjs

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

const M = await load('lib/gpgpuSpawnCollide.ts');
const col = (over = {}) => ({
  bounceRadius: 10, sdfEnabled: false, sdfShape: 'sphere',
  sdfCenter: [0, 0, 0], sdfSize: 1, ...over,
});

check('接触帯', M.SPAWN_COLLIDE_CONTACT_BAND === 0.05);
check('衝突下限', M.SPAWN_COLLIDE_IMPACT_MIN === 1.2);
check('境界球への衝突', Math.abs(M.spawnCollideImpactAt([10.5, 0, 0], [2, 0, 0], col()) - 2) < 1e-12);
check('内側は衝突なし', M.spawnCollideImpactAt([5, 0, 0], [2, 0, 0], col()) === 0);
check('帯の境界ちょうど', M.spawnCollideImpactAt([10.45, 0, 0], [2, 0, 0], col()) > 0);
check('SDF球への衝突', Math.abs(M.spawnCollideImpactAt(
  [1, 0, 0], [-3, 0, 0], col({ bounceRadius: 0, sdfEnabled: true, sdfSize: 1 })) - 3) < 1e-12);
check('SDF箱への衝突', M.spawnCollideImpactAt(
  [1, 0, 0], [-3, 0, 0], col({ bounceRadius: 0, sdfEnabled: true, sdfShape: 'box', sdfSize: 1 })) > 0);
check('SDFトーラスへの衝突', M.spawnCollideImpactAt(
  [1.35, 0, 0], [-3, 0, 0], col({ bounceRadius: 0, sdfEnabled: true, sdfShape: 'torus', sdfSize: 1 })) > 0);
check('SDFカプセルへの衝突', M.spawnCollideImpactAt(
  [0.4, 0, 0], [-3, 0, 0], col({ bounceRadius: 0, sdfEnabled: true, sdfShape: 'capsule', sdfSize: 1 })) > 0);
check('資格判定', M.spawnCollideQualifies([10.5, 0, 0], [2, 0, 0], col()) === true
  && M.spawnCollideQualifies([10.5, 0, 0], [0.5, 0, 0], col()) === false);

console.log(`perfect-ts-gpgpu-spawn-collide: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

#!/usr/bin/env node
// perfect-ts-cpu-particle-sim.test.mjs — 単位 #389
// PERFECT-TS-CPUPARTICLESIM
//
// 対象: lib/cpuParticleSim.ts（CPU 粒子シミュレーション）の
// テスト強化。変異実測（2026-12-15）で生き残った17件を対象に、
// 粒子数・レプリカ判定・初期状態を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-cpu-particle-sim.test.mjs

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

const M = await load('lib/cpuParticleSim.ts');
const D = await load('lib/appStateConfigDefaults.ts');
const cfg = {
  ...D.DEFAULT_CONFIG, layer1Enabled: true, layer1Count: 300,
  layer2Enabled: false, layer3Enabled: false, gpgpuEnabled: false, gpgpuSeed: 0,
};

check('上限', M.CPU_PARTICLE_CAP === 4000);
check('粒子数', M.resolveCpuParticleCount(cfg) === 300);
check('粒子数 既定1200', M.resolveCpuParticleCount({ ...cfg, layer1Enabled: false }) === 1200);
check('粒子数 上限', M.resolveCpuParticleCount({ ...cfg, layer1Count: 99999 }) === 4000);
check('粒子数 下限240', M.resolveCpuParticleCount({ ...cfg, layer1Count: 10 }) === 240);
check('粒子数 合算', M.resolveCpuParticleCount({
  ...cfg, layer2Enabled: true, layer2Count: 200, layer3Enabled: true, layer3Count: 100,
}) === 600);
const morph = {
  ...cfg, gpgpuEnabled: true, gpgpuMorphEnabled: true,
  gpgpuMorphReplicaCount: 2, gpgpuMorphReplicaAgeStep: 0.5, gpgpuAgeMax: 10,
};
check('レプリカ年齢位相 有効', M.isCpuReplicaAgePhaseActive(morph) === true);
check('レプリカ1では無効', M.isCpuReplicaAgePhaseActive({ ...morph, gpgpuMorphReplicaCount: 1 }) === false);
check('ステップ0では無効', M.isCpuReplicaAgePhaseActive({ ...morph, gpgpuMorphReplicaAgeStep: 0 }) === false);
check('再開年齢 後半', M.cpuAgeRestartAge(morph, 3000) === 5);
check('再開年齢 前半', M.cpuAgeRestartAge(morph, 0) === 0);
check('再開年齢 レプリカ1', M.cpuAgeRestartAge({ ...morph, gpgpuMorphReplicaCount: 1 }, 3000) === 0);
check('初期状態', (() => {
  const st = M.createCpuParticleState(cfg);
  return st.count === 300
    && Math.abs(st.pos[0] - 0.31785473227500916) < 1e-6
    && Math.abs(st.pos[1] - -0.8928195834159851) < 1e-6;
})());

console.log(`perfect-ts-cpu-particle-sim: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

#!/usr/bin/env node
// perfect-ts-deterministic-render.test.mjs — 単位 #383
// PERFECT-TS-DETERMINISTICRENDER
//
// 対象: lib/deterministicRender.ts（決定論レンダーのマニフェスト）の
// テスト強化。変異実測（2026-12-15）で生き残った16件を対象に、
// 背景モード・注記・マニフェスト生成を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-deterministic-render.test.mjs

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

const M = await load('lib/deterministicRender.ts');

check('最大フレーム', M.MAX_DETERMINISTIC_FRAMES === 3600);
check('背景 transparent', M.resolveDeterministicBackgroundMode({ backgroundMode: 'transparent' }) === 'transparent');
check('背景 unmult', M.resolveDeterministicBackgroundMode({ backgroundMode: 'unmult' }) === 'unmult');
check('背景 既定 opaque', M.resolveDeterministicBackgroundMode({}) === 'opaque'
  && M.resolveDeterministicBackgroundMode({ backgroundMode: 'bogus' }) === 'opaque');
check('ループ注記', M.LOOP_BOUNDARY_NOTE.includes('one period after frame 0')
  && M.LOOP_BOUNDARY_NOTE.includes('measure ~0 drift'));
check('ループでなければ null', M.buildDeterministicLoopManifest({ fps: 30, frames: 60 }, null) === null);
check('ループ未測定', (() => {
  const m = M.buildDeterministicLoopManifest({ fps: 30, frames: 60, loopMode: true }, null);
  return m.enabled === true && m.measured === false && m.periodFrames === 60 && m.periodSeconds === 2
    && m.seamDriftMeanAbsDiff === null;
})());
check('ループ測定済み', (() => {
  const meas = { seamDriftMeanAbsDiff: 0.1, seamDriftMismatchRatio: 0.2, seamJumpMeanAbsDiff: 0.3, seamJumpMismatchRatio: 0.4, seamMaxAbsDiff: 0.5 };
  const m = M.buildDeterministicLoopManifest({ fps: 30, frames: 60, loopMode: true }, meas);
  return m.measured === true && m.seamMaxAbsDiff === 0.5;
})());
const manifestArgs = (job) => ({
  job, format: 'png', totalFrames: 60, width: 640, height: 480,
  warmupFrames: 30, createdAt: '2026-12-16T00:00:00Z', part: 1, partCount: 1,
  partFirstFrame: 0, partFrames: 60,
});
check('マニフェスト unmult', (() => {
  const m = M.buildDeterministicRenderManifest(manifestArgs({ fps: 30, frames: 60, backgroundMode: 'unmult' }));
  return m.unmult === true && m.unmultSmoothstep !== null && m.backgroundMode === 'unmult';
})());
check('マニフェスト opaque', (() => {
  const m = M.buildDeterministicRenderManifest(manifestArgs({ fps: 30, frames: 60 }));
  return m.unmult === false && m.unmultSmoothstep === null && m.app === 'Kalokagathia' && m.loop === null;
})());

console.log(`perfect-ts-deterministic-render: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

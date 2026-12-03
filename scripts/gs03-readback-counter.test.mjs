#!/usr/bin/env node
// gs03-readback-counter.test.mjs — Golden Showcase GS-03
// stage 1, preregistration premise (2): the CPU readback
// counter.
//
// Background: SPEC §GS-03's layer-1 gate includes "CPU
// readbacks during evaluation = 0 (proven by the runner's
// measurement)", and the GS-03 S1 preregistration §3 fixes
// the proof's shape — a runner-side counter — with the
// counter's provision itself a product-side prerequisite
// (§3 / §6 item 6). This change provides it, diag-side
// only, in the readback port's manner (layer1-wp3-s0b):
//
// (a) lib/gpgpuReadbackCounter.ts holds the counts: an
//     enabled flag (off by default), a total, and a
//     per-kind breakdown. noteCpuReadback is a no-op while
//     disabled, so every non-diag run is untouched.
// (b) WebGL route: the ?diag=1 effect in sceneGpgpuSystem
//     enables the counter and wraps the renderer's
//     readRenderTargetPixels — the single method every
//     WebGL readback in the app goes through — noting kind
//     'webgl' per call; the cleanup restores the original
//     method and disables counting.
// (c) WebGPU route: the readback helpers in
//     lib/webgpuCompute.ts note their kinds at the point a
//     mapAsync is actually issued (positions / velocities /
//     diag snapshot pair / DEM stats); an early-return
//     fallback performs no readback and is not counted.
// (d) the hook gains getReadbackCounts /
//     resetReadbackCounts inside the same ?diag=1 hook
//     object, so a gate script proves item (iv) by
//     resetting at the evaluation window's start and
//     reading at its end.
// (e) invariance: no product key is added (the counter
//     module touches neither the key registry nor the
//     config defaults), and the enable + wrap sit strictly
//     after the ?diag=1 gate in the effect.
//
// The functional half bundles the counter module with
// esbuild and exercises the enable / note / reset /
// snapshot contract directly.
//
// Run: node scripts/gs03-readback-counter.test.mjs

import { build } from 'esbuild';
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const scene = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
const webgpu = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
const counterSrc = readFileSync(join(ROOT, 'lib', 'gpgpuReadbackCounter.ts'), 'utf8');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const count = (src, needle) => src.split(needle).length - 1;
const idx = (src, needle) => src.indexOf(needle);

// (a) counter module surface
for (const fn of [
  'export function setCpuReadbackCounterEnabled(enabled: boolean): void {',
  'export function noteCpuReadback(kind: string): void {',
  'export function resetCpuReadbackCounts(): void {',
  'export function getCpuReadbackCounts(): CpuReadbackCounts {',
]) {
  check(`counter module exports ${fn.slice(0, 44)}...`, counterSrc.includes(fn));
}
check('counter starts disabled', counterSrc.includes('let counterEnabled = false;'));
check('note is gated on the enabled flag', counterSrc.includes('if (!counterEnabled) return;'));
check('snapshot returns a copy of byKind', counterSrc.includes('byKind: { ...kindCounts },'));

// (e) no product key / registry involvement
check('counter module does not touch the key registry', !counterSrc.includes('keyRegistry') && !counterSrc.includes('key_registry'));
check('counter module does not touch config defaults', !counterSrc.includes('appStateDefault'));
check('scene gains no new config key for the counter', !scene.includes('gpgpuReadbackCounterEnabled'));

// (b) WebGL wrap inside the diag effect, after the ?diag=1 gate
const gateIdx = idx(scene, "new URLSearchParams(window.location.search).get('diag') !== '1') return;");
const enableIdx = idx(scene, 'setCpuReadbackCounterEnabled(true);');
const wrapIdx = idx(scene, "noteCpuReadback('webgl');");
check('diag gate precedes counter enable', gateIdx >= 0 && enableIdx > gateIdx);
check('counter enabled exactly once', count(scene, 'setCpuReadbackCounterEnabled(true);') === 1);
check('wrap notes webgl readbacks', wrapIdx > enableIdx);
check('wrap delegates to the captured original', scene.includes('return originalReadRenderTargetPixels(...args);'));
check('cleanup restores the original method', scene.includes('gl.readRenderTargetPixels = originalReadRenderTargetPixels;'));
check('cleanup disables counting', scene.includes('setCpuReadbackCounterEnabled(false);'));
check('scene imports the counter module', scene.includes("from '../lib/gpgpuReadbackCounter';"));

// (d) hook surface
check('hook has getReadbackCounts', count(scene, 'getReadbackCounts: () => getCpuReadbackCounts(),') === 1);
check('hook has resetReadbackCounts', count(scene, 'resetReadbackCounts: () => {') === 1);
check('hook still gated on ?diag=1', scene.includes("new URLSearchParams(window.location.search).get('diag') !== '1') return;"));

// (c) WebGPU helpers note at the issued mapAsync
check('webgpuCompute imports the counter', webgpu.includes("import { noteCpuReadback } from './gpgpuReadbackCounter';"));
for (const kind of ['webgpu-positions', 'webgpu-velocities', 'webgpu-diag-snapshot', 'webgpu-dem-stats']) {
  check(`webgpuCompute notes ${kind}`, count(webgpu, `noteCpuReadback('${kind}');`) >= 1);
}
check('positions note precedes its mapAsync', idx(webgpu, "noteCpuReadback('webgpu-positions');") < idx(webgpu, 'state.stagingBuf.mapAsync(GPUMapMode.READ'));
check('velocities note precedes its mapAsync', idx(webgpu, "noteCpuReadback('webgpu-velocities');") < idx(webgpu, 'state.velStagingBuf.mapAsync(GPUMapMode.READ'));

// functional: exercise the bundled counter module
const OUTDIR = join(ROOT, 'scripts', `.gs03-readback-counter-bundle-${process.pid}`);
try {
  await build({
    entryPoints: [join(ROOT, 'lib', 'gpgpuReadbackCounter.ts')],
    bundle: true, format: 'esm', platform: 'node',
    outfile: join(OUTDIR, 'counter.mjs'),
  });
  const mod = await import(pathToFileURL(join(OUTDIR, 'counter.mjs')).href);
  const snap0 = mod.getCpuReadbackCounts();
  check('functional: starts disabled and zero', snap0.enabled === false && snap0.total === 0);
  mod.noteCpuReadback('webgl');
  check('functional: note while disabled is a no-op', mod.getCpuReadbackCounts().total === 0);
  mod.setCpuReadbackCounterEnabled(true);
  mod.noteCpuReadback('webgl');
  mod.noteCpuReadback('webgl');
  mod.noteCpuReadback('webgpu-positions');
  const snap1 = mod.getCpuReadbackCounts();
  check('functional: counts total and kinds', snap1.enabled === true && snap1.total === 3 && snap1.byKind.webgl === 2 && snap1.byKind['webgpu-positions'] === 1);
  snap1.byKind.webgl = 999;
  check('functional: snapshot is a copy', mod.getCpuReadbackCounts().byKind.webgl === 2);
  mod.resetCpuReadbackCounts();
  const snap2 = mod.getCpuReadbackCounts();
  check('functional: reset zeroes but keeps enabled', snap2.total === 0 && snap2.enabled === true && Object.keys(snap2.byKind).length === 0);
  mod.setCpuReadbackCounterEnabled(false);
  mod.noteCpuReadback('webgl');
  check('functional: disabled again stops counting', mod.getCpuReadbackCounts().total === 0);
} finally {
  rmSync(OUTDIR, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`gs03-readback-counter: ${failures}/${checks} checks FAILED`);
  process.exit(1);
}
console.log(`gs03-readback-counter: ALL ${checks} checks PASS`);

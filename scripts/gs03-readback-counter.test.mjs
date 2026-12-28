#!/usr/bin/env node
// gs03-readback-counter.test.mjs — Golden Showcase GS-03
// stage 1, preregistration premise (2): the CPU readback
// counter, in its GS-03R incorporated form (unit #427,
// judgment-gs03r-incorporation-20261216: dot 追316's
// recommended form (b) — same build, counting only while
// the diag mode is on; no new registry key).
//
// (a) lib/gpgpuReadbackCounter.ts holds the counts: an
//     enabled flag (off by default), a total, and a
//     per-kind breakdown. noteCpuReadback is a no-op while
//     disabled, so every non-diag run is untouched.
// (b) WebGL route: the ?diag=1 effect in sceneGpgpuSystem
//     enables the counter and installs the counting wrap
//     on the renderer's readRenderTargetPixels through
//     installCpuReadbackWrap — the single method every
//     WebGL readback in the app goes through — noting
//     kind 'webgl' per call; the cleanup calls the
//     install's restore and disables counting.
// (c) Remount guard (incorporation condition 2): the
//     install keeps an installed flag (a WeakSet of
//     wrapped renderers in the counter module). A second
//     install on the same renderer — a second diag hook
//     mounting over the first one's wrap before its
//     cleanup ran — returns a no-op restore and leaves
//     the existing wrap in place, so one readback is
//     never noted twice and the non-owner's cleanup
//     cannot restore the wrapper instead of the original.
// (d) WebGPU route (incorporation conditions 1 and 3):
//     the readback helpers in lib/webgpuCompute.ts note
//     their kinds at the point a mapAsync is actually
//     issued. The counted scope is enumerated here and
//     pinned below — 12 kinds: webgpu-positions,
//     webgpu-velocities, webgpu-fx-carrier,
//     webgpu-dem-stats, webgpu-mpm-stats,
//     webgpu-sph-grid-stats, webgpu-sph-judge-counters,
//     webgpu-diag-snapshot (per buffer), the three
//     paths incorporated by #427 condition 1:
//     webgpu-diag-snapshot-ondemand (per buffer),
//     webgpu-placement-readback (per device readback),
//     webgpu-clump-quats, and webgpu-liquid-measure
//     (unit #479's DFSPH measurement readback, noted at
//     its consume point). An early-return fallback
//     performs no readback and is not counted. Readbacks
//     issued by separate diagnostic instruments outside
//     the simulation readback surface (GPU timestamp
//     diag, the PBR renderer's own readback, the perf
//     kit) are outside this counter's scope by design.
// (e) the hook gains getReadbackCounts /
//     resetReadbackCounts inside the same ?diag=1 hook
//     object, so a gate script proves item (iv) by
//     resetting at the evaluation window's start and
//     reading at its end.
// (f) invariance: no product key is added (the counter
//     module touches neither the key registry nor the
//     config defaults), and the enable + wrap sit
//     strictly after the ?diag=1 gate in the effect.
//     While disabled the wrap delegates with identical
//     arguments and return value and counts nothing —
//     the diag-off form is the pre-incorporation
//     behaviour, which the functional half exercises
//     against a fake renderer.
//
// The functional half bundles the counter module with
// esbuild and exercises the enable / note / reset /
// snapshot contract and the install guard directly.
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
const span = (src, startNeedle, endNeedle) => {
  const s = src.indexOf(startNeedle);
  const e = src.indexOf(endNeedle, s + startNeedle.length);
  return s >= 0 && e > s ? src.slice(s, e) : '';
};

// (a) counter module surface
for (const fn of [
  'export function setCpuReadbackCounterEnabled(enabled: boolean): void {',
  'export function noteCpuReadback(kind: string): void {',
  'export function resetCpuReadbackCounts(): void {',
  'export function getCpuReadbackCounts(): CpuReadbackCounts {',
  'export function installCpuReadbackWrap(',
]) {
  check(`counter module exports ${fn.slice(0, 44)}...`, counterSrc.includes(fn));
}
check('counter starts disabled', counterSrc.includes('let counterEnabled = false;'));
check('note is gated on the enabled flag', counterSrc.includes('if (!counterEnabled) return;'));
check('snapshot returns a copy of byKind', counterSrc.includes('byKind: { ...kindCounts },'));

// (c) the installed-flag guard lives in the counter module
check('guard keeps a WeakSet of wrapped renderers', counterSrc.includes('const wrappedRenderers = new WeakSet<object>();'));
check('install refuses a second wrap on the same renderer', counterSrc.includes('if (wrappedRenderers.has(renderer)) {'));
check('install registers the renderer in the guard set', counterSrc.includes('wrappedRenderers.add(renderer);'));
check('restore releases the renderer from the guard set', counterSrc.includes('wrappedRenderers.delete(renderer);'));
check('the wrap notes webgl per call', counterSrc.includes("noteCpuReadback('webgl');"));

// (f) no product key / registry involvement
check('counter module does not touch the key registry', !counterSrc.includes('keyRegistry') && !counterSrc.includes('key_registry'));
check('counter module does not touch config defaults', !counterSrc.includes('appStateDefault'));
check('scene gains no new config key for the counter', !scene.includes('gpgpuReadbackCounterEnabled'));

// (b) WebGL wrap installed inside the diag effect, after the ?diag=1 gate
const gateIdx = idx(scene, "new URLSearchParams(window.location.search).get('diag') !== '1') return;");
const enableIdx = idx(scene, 'setCpuReadbackCounterEnabled(true);');
const installIdx = idx(scene, 'const restoreReadbackWrap = installCpuReadbackWrap(gl);');
check('diag gate precedes counter enable', gateIdx >= 0 && enableIdx > gateIdx);
check('counter enabled exactly once', count(scene, 'setCpuReadbackCounterEnabled(true);') === 1);
check('wrap installed through the guarded install, after the enable', installIdx > enableIdx);
check('wrap installed exactly once', count(scene, 'installCpuReadbackWrap(gl)') === 1);
check('scene no longer wraps the method inline', !scene.includes('gl.readRenderTargetPixels = (('));
check('cleanup calls the install restore', scene.includes('restoreReadbackWrap();'));
check('cleanup disables counting', scene.includes('setCpuReadbackCounterEnabled(false);'));
check('scene imports the counter module', scene.includes("from '../lib/gpgpuReadbackCounter';"));
check('scene imports the guarded install', scene.includes('installCpuReadbackWrap,'));

// (e) hook surface
check('hook has getReadbackCounts', count(scene, 'getReadbackCounts: () => getCpuReadbackCounts(),') === 1);
check('hook has resetReadbackCounts', count(scene, 'resetReadbackCounts: () => {') === 1);
check('hook still gated on ?diag=1', scene.includes("new URLSearchParams(window.location.search).get('diag') !== '1') return;"));

// (d) WebGPU counted scope: 12 kinds, each noted at its issuance point
// (the 12th, webgpu-liquid-measure, arrived with #479's DFSPH
// D-5 measurement readback — a deliberate, noted issuance).
check('webgpuCompute imports the counter', webgpu.includes("import { noteCpuReadback } from './gpgpuReadbackCounter';"));
const WEBGPU_KINDS = [
  'webgpu-positions',
  'webgpu-velocities',
  'webgpu-fx-carrier',
  'webgpu-dem-stats',
  'webgpu-mpm-stats',
  'webgpu-sph-grid-stats',
  'webgpu-sph-judge-counters',
  'webgpu-diag-snapshot',
  'webgpu-diag-snapshot-ondemand',
  'webgpu-placement-readback',
  'webgpu-clump-quats',
  'webgpu-liquid-measure',
];
for (const kind of WEBGPU_KINDS) {
  check(`webgpuCompute notes ${kind}`, count(webgpu, `noteCpuReadback('${kind}');`) >= 1);
}
check('webgpuCompute has exactly 12 note call sites', count(webgpu, "noteCpuReadback('") === 12);
check('webgpuCompute has exactly 9 local mapAsync READ issuance sites', count(webgpu, '.mapAsync(GPUMapMode.READ') === 9);
check('positions note precedes its mapAsync', idx(webgpu, "noteCpuReadback('webgpu-positions');") < idx(webgpu, 'state.stagingBuf.mapAsync(GPUMapMode.READ'));
check('velocities note precedes its mapAsync', idx(webgpu, "noteCpuReadback('webgpu-velocities');") < idx(webgpu, 'state.velStagingBuf.mapAsync(GPUMapMode.READ'));
check('fx-carrier note precedes its mapAsync', idx(webgpu, "noteCpuReadback('webgpu-fx-carrier');") < idx(webgpu, 'fx.stagingBuf.mapAsync(GPUMapMode.READ'));
check('dem-stats note precedes its mapAsync', idx(webgpu, "noteCpuReadback('webgpu-dem-stats');") < idx(webgpu, 'ds.statsStagingBuf.mapAsync(GPUMapMode.READ'));
check('mpm-stats note precedes its mapAsync', idx(webgpu, "noteCpuReadback('webgpu-mpm-stats');") < idx(webgpu, 'ms.statsStagingBuf.mapAsync(GPUMapMode.READ'));
check('sph-grid-stats note precedes its consume call', idx(webgpu, "noteCpuReadback('webgpu-sph-grid-stats');") < idx(webgpu, 'consumeSphGridStatsReadback('));
check('sph-judge-counters note precedes its consume call', idx(webgpu, "noteCpuReadback('webgpu-sph-judge-counters');") < idx(webgpu, 'consumeSphJudgeCountersReadback('));
check('diag-snapshot note precedes its mapAsync', idx(webgpu, "noteCpuReadback('webgpu-diag-snapshot');") < idx(webgpu, 'return buf.mapAsync(GPUMapMode.READ'));

// (d) condition 1: the three formerly uninstrumented paths now note,
// inside their own function bodies, before the mapAsync issuance
const ondemand = span(webgpu, 'export async function captureWebGPUDiagSnapshotOnDemand(', 'export async function readbackWebGPUDiagSnapshotPair(');
check('on-demand snapshot span found', ondemand.length > 0);
check('on-demand snapshot notes its kind', ondemand.includes("noteCpuReadback('webgpu-diag-snapshot-ondemand');"));
check('on-demand note precedes its mapAsync', idx(ondemand, "noteCpuReadback('webgpu-diag-snapshot-ondemand');") >= 0
  && idx(ondemand, "noteCpuReadback('webgpu-diag-snapshot-ondemand');") < idx(ondemand, 'await buf.mapAsync(GPUMapMode.READ'));
const placement = span(webgpu, 'export async function writeWebGPUParticlePlacement(', 'export function ensureWebGPUFreeList(');
check('placement write span found', placement.length > 0);
check('placement readback notes its kind', placement.includes("noteCpuReadback('webgpu-placement-readback');"));
check('placement note precedes its mapAsync', idx(placement, "noteCpuReadback('webgpu-placement-readback');") >= 0
  && idx(placement, "noteCpuReadback('webgpu-placement-readback');") < idx(placement, 'await staging.mapAsync(GPUMapMode.READ, 0, count * 16)'));
const clump = span(webgpu, 'export async function readbackWebGPUClumpPositions(', 'export function destroyWebGPUCompute(');
check('clump positions span found', clump.length > 0);
check('clump positions notes its kind', clump.includes("noteCpuReadback('webgpu-clump-quats');"));
check('clump note precedes its mapAsync', idx(clump, "noteCpuReadback('webgpu-clump-quats');") >= 0
  && idx(clump, "noteCpuReadback('webgpu-clump-quats');") < idx(clump, 'await staging.mapAsync(GPUMapMode.READ, 0, N * 16)'));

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

  // (c) functional: the remount guard, against a fake renderer
  const fake = {
    calls: [],
    readRenderTargetPixels(...args) {
      this.calls.push(args);
      return 'orig-result';
    },
  };
  const origRef = fake.readRenderTargetPixels;
  mod.setCpuReadbackCounterEnabled(true);
  mod.resetCpuReadbackCounts();
  const restore1 = mod.installCpuReadbackWrap(fake);
  check('guard: install replaces the method', fake.readRenderTargetPixels !== origRef);
  const r1 = fake.readRenderTargetPixels('a', 1, 2);
  check('guard: wrapped call delegates with identical args and return', r1 === 'orig-result' && fake.calls.length === 1 && fake.calls[0][0] === 'a' && fake.calls[0][1] === 1 && fake.calls[0][2] === 2);
  check('guard: wrapped call counts once', mod.getCpuReadbackCounts().byKind.webgl === 1);
  const restore2 = mod.installCpuReadbackWrap(fake);
  fake.readRenderTargetPixels('b');
  check('guard: second install does not double count', mod.getCpuReadbackCounts().byKind.webgl === 2 && fake.calls.length === 2);
  restore2();
  fake.readRenderTargetPixels('c');
  check('guard: non-owner restore leaves the wrap in place', mod.getCpuReadbackCounts().byKind.webgl === 3 && fake.calls.length === 3);
  restore1();
  check('guard: owner restore puts the original method back', fake.readRenderTargetPixels === origRef);
  const restore3 = mod.installCpuReadbackWrap(fake);
  fake.readRenderTargetPixels('d');
  check('guard: reinstall after restore counts once per call', mod.getCpuReadbackCounts().byKind.webgl === 4 && fake.calls.length === 4);
  restore3();
  check('guard: second owner restore puts the original back', fake.readRenderTargetPixels === origRef);

  // (f) functional: diag-off invariance — the installed wrap
  // delegates identically and counts nothing while disabled
  mod.setCpuReadbackCounterEnabled(false);
  const restore4 = mod.installCpuReadbackWrap(fake);
  const totalBefore = mod.getCpuReadbackCounts().total;
  const r2 = fake.readRenderTargetPixels('e', 5);
  check('guard: disabled wrap delegates identically and counts nothing', r2 === 'orig-result' && fake.calls.length === 5 && fake.calls[4][0] === 'e' && mod.getCpuReadbackCounts().total === totalBefore);
  restore4();
  check('guard: restore after a disabled install restores the original', fake.readRenderTargetPixels === origRef);
} finally {
  rmSync(OUTDIR, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`gs03-readback-counter: ${failures}/${checks} checks FAILED`);
  process.exit(1);
}
console.log(`gs03-readback-counter: ALL ${checks} checks PASS`);

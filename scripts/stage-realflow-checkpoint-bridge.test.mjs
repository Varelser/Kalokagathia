/**
 * stage-realflow-checkpoint-bridge.test.mjs — RealFlow
 * option 4 (A6 solver-hook checkpoint): the checkpoint
 * bridge (lib/gpgpuCheckpointBridge.ts) against the
 * unmodified bake v2.1 checkpoint format.
 *
 * Coverage: live → checkpoint → bytes → plan round trip at
 * bit equality (positions / velocities incl. the Kuramoto
 * phase lane / age / posture), the q_den → kappa /
 * q_div → kappaV correspondence, the derived life / mass /
 * volume fills, the save-refusal rule matrix, the restore
 * refusals (particle count, WebGPU route, unsupported
 * sections, partial posture), and the full orchestration
 * through fake live hooks + a fake initial-state applier
 * (save → restore → records / clock / q injection).
 *
 * Run: node scripts/stage-realflow-checkpoint-bridge.test.mjs
 */
import { build } from 'esbuild';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
let passes = 0;
const check = (name, cond, detail = '') => {
  if (cond) { passes++; console.log(`PASS  ${name}`); }
  else { failures++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};

const BUNDLE = join(mkdtempSync(join(tmpdir(), 'realflow-ckpt-bridge-')), 'bundle.mjs');
await build({
  stdin: {
    contents: `
      export * from './lib/gpgpuCheckpointBridge.ts';
      export * from './lib/bakeV21Checkpoint.ts';
      export * from './lib/gpgpuInitialState.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  buildCheckpointFromLiveState,
  planCheckpointRestore,
  evaluateCheckpointSaveRefusal,
  saveLiveCheckpoint,
  restoreLiveCheckpoint,
  registerCheckpointLiveHooks,
  noteCheckpointFrame,
  noteCheckpointLiquidSubsteps,
  getCheckpointClock,
  resetCheckpointClock,
  getLastRestoredCheckpoint,
  reapplyLastRestoredCheckpoint,
  checkpointRecipeHash,
  checkpointEnvFingerprint,
  CHECKPOINT_EXTRA_KURAMOTO_PHASE,
  CHECKPOINT_PRNG_ALGORITHM,
  serializeBakeV21Checkpoint,
  parseBakeV21Checkpoint,
  registerStateCacheInitialStateApplier,
  getLastAppliedInitialState,
  clearLastAppliedInitialState,
} = lib;

const TEX = 4;
const COUNT = TEX * TEX;
const eqF32 = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// Synthetic live state with exactly representable values.
const positions = new Float32Array(COUNT * 4);
const velocities = new Float32Array(COUNT * 4);
const orientations = new Float32Array(COUNT * 4);
for (let i = 0; i < COUNT; i++) {
  positions[i * 4] = i * 0.5 - 4;
  positions[i * 4 + 1] = (i % 4) * 0.25;
  positions[i * 4 + 2] = -i * 0.125;
  positions[i * 4 + 3] = i * 0.0625; // age
  velocities[i * 4] = 1.5 - i * 0.25;
  velocities[i * 4 + 1] = i * 0.5;
  velocities[i * 4 + 2] = -0.75 + i * 0.0625;
  velocities[i * 4 + 3] = (i % 5) * 0.5 - 1; // Kuramoto phase
  orientations[i * 4] = 0.5;
  orientations[i * 4 + 1] = -0.5;
  orientations[i * 4 + 2] = 0.25 * (i % 3);
  orientations[i * 4 + 3] = 1;
}
const qDen = Float32Array.from({ length: COUNT }, (_, i) => 0.125 * i - 1);
const qDiv = Float32Array.from({ length: COUNT }, (_, i) => -0.0625 * i + 0.5);

const baseInput = {
  snapshot: { texSize: TEX, positions, velocities, orientations },
  qDen,
  qDiv,
  simTimeSec: 12.345,
  dtPrev: 1 / 60,
  frameIndex: 731,
  totalSubsteps: 2193,
  seed: 7,
  ageMax: 4.5,
  sphRadius: 0.3,
  recipeHash: 'recipe-test',
  envFingerprint: 'env-test',
};

// ---------------------------------------------------------------------------
// Build: field mapping and derived fills
// ---------------------------------------------------------------------------
const ckpt = buildCheckpointFromLiveState(baseInput);
check('meta: warm start mode is the product stored mode', ckpt.meta.dfsphWarmStartMode === 'stored');
check('meta: frame / substeps / time carried', ckpt.meta.frameIndex === 731 && ckpt.meta.totalSubsteps === 2193 && ckpt.meta.simTimeSec === 12.345);
check('meta: residual time is 0 (planner is a pure splitter)', ckpt.meta.substepResidualTime === 0);
check('meta: dtPrev carried', ckpt.meta.dtPrev === 1 / 60);
check('prng: stateless label, config seed, zero counters',
  ckpt.prng.algorithm === CHECKPOINT_PRNG_ALGORITHM
  && ckpt.prng.seed === 7 && ckpt.prng.counterHi === 0 && ckpt.prng.counterLo === 0);
check('particles: ids are the pool indices',
  ckpt.particles.particleId.length === COUNT && ckpt.particles.particleId.every((v, i) => v === i));
check('particles: position xyz split from RGBA',
  eqF32(ckpt.particles.position.subarray(0, 3), positions.subarray(0, 3)));
check('particles: age is the position w lane', ckpt.particles.age[5] === positions[5 * 4 + 3]);
check('particles: phase carried as the kuramotoPhase extra',
  !!ckpt.particles.extra[CHECKPOINT_EXTRA_KURAMOTO_PHASE]
  && ckpt.particles.extra[CHECKPOINT_EXTRA_KURAMOTO_PHASE][3] === velocities[3 * 4 + 3]);
const spacing = 0.4 * 0.3; // LIQUID_SPACING_PER_SUPPORT (lib/gpgpuLiquid.ts) x sphRadius
const cellVolume = Math.fround(spacing * spacing * spacing); // stored as f32
check('particles: life filled with ageMax', ckpt.particles.life.every((v) => v === 4.5));
check('particles: mass / volume derived as spacing^3',
  ckpt.particles.mass.every((v) => v === cellVolume) && ckpt.particles.volume.every((v) => v === cellVolume));
check('posture: orient extras split per lane',
  ckpt.particles.extra.orientX[2] === orientations[2 * 4]
  && ckpt.particles.extra.orientY[2] === orientations[2 * 4 + 1]
  && ckpt.particles.extra.orientZ[2] === orientations[2 * 4 + 2]
  && ckpt.particles.extra.orientW[2] === orientations[2 * 4 + 3]);
check('dfsph: kappa is q_den, kappaV is q_div (bit equal)',
  eqF32(ckpt.solvers.dfsph.kappa, qDen) && eqF32(ckpt.solvers.dfsph.kappaV, qDiv));

// No liquid pass at save: the mandatory stored section is zeroed.
const ckptNoLiquid = buildCheckpointFromLiveState({ ...baseInput, qDen: null, qDiv: null });
check('dfsph: no liquid pass writes a zeroed stored section',
  !!ckptNoLiquid.solvers.dfsph && ckptNoLiquid.solvers.dfsph.kappa.every((v) => v === 0) && ckptNoLiquid.solvers.dfsph.kappaV.every((v) => v === 0));
// No posture at save: no orient extras at all.
const ckptNoOrient = buildCheckpointFromLiveState({
  ...baseInput,
  snapshot: { texSize: TEX, positions, velocities },
});
check('posture: absent channel writes no orient extras',
  !('orientX' in ckptNoOrient.particles.extra) && !('orientW' in ckptNoOrient.particles.extra));

// ---------------------------------------------------------------------------
// Round trip: build → serialize → parse → plan, bit equal
// ---------------------------------------------------------------------------
const bytes = serializeBakeV21Checkpoint(ckpt);
const parsed = parseBakeV21Checkpoint(bytes, COUNT);
check('round trip: parse accepts the bridge bytes', parsed.ok, parsed.ok ? '' : parsed.error);
const planned = parsed.ok
  ? planCheckpointRestore(parsed.checkpoint, { texSize: TEX, route: 'webgl' })
  : { ok: false, error: 'parse failed' };
check('round trip: plan accepts', planned.ok, planned.ok ? '' : planned.error);
if (planned.ok) {
  const { initialData, qDen: planQDen, qDiv: planQDiv } = planned.plan;
  check('round trip: posData bit-equal to the live RGBA', eqF32(initialData.posData, positions));
  check('round trip: velData bit-equal incl. phase lane', eqF32(initialData.velData, velocities));
  check('round trip: orientData bit-equal', !!initialData.orientData && eqF32(initialData.orientData, orientations));
  check('round trip: plan q is the saved q', eqF32(planQDen, qDen) && eqF32(planQDiv, qDiv));
  check('round trip: clock fields carried',
    planned.plan.simTimeSec === 12.345 && planned.plan.frameIndex === 731 && planned.plan.totalSubsteps === 2193);
}
const plannedNoOrient = planCheckpointRestore(ckptNoOrient, { texSize: TEX, route: 'webgl' });
check('round trip: no-posture checkpoint plans without orientData',
  plannedNoOrient.ok && plannedNoOrient.plan.initialData.orientData === undefined);

// A checkpoint without the phase extra restores the lane as 0.
const ckptNoPhase = buildCheckpointFromLiveState(baseInput);
delete ckptNoPhase.particles.extra[CHECKPOINT_EXTRA_KURAMOTO_PHASE];
const plannedNoPhase = planCheckpointRestore(ckptNoPhase, { texSize: TEX, route: 'webgl' });
check('round trip: missing phase extra seeds the w lane with 0',
  plannedNoPhase.ok && plannedNoPhase.plan.initialData.velData.every((v, i) => i % 4 !== 3 || v === 0));

// ---------------------------------------------------------------------------
// Save refusals
// ---------------------------------------------------------------------------
const clearCtx = {
  route: 'webgl', seed: 1, ageMax: 4, sphRadius: 0.3,
  cflEnabled: false, adaptiveEnabled: false,
  spawnEpochRestarted: false, spawnEnvelopeEnabled: false,
  unextractableAttributes: [], recipeHash: 'r', envFingerprint: 'e',
};
check('save refusal: clear context passes', evaluateCheckpointSaveRefusal(clearCtx) === null);
check('save refusal: WebGPU route', /WebGPU/.test(evaluateCheckpointSaveRefusal({ ...clearCtx, route: 'webgpu' }) ?? ''));
check('save refusal: CFL enabled', /CFL/.test(evaluateCheckpointSaveRefusal({ ...clearCtx, cflEnabled: true }) ?? ''));
check('save refusal: adaptive enabled', /適応制御/.test(evaluateCheckpointSaveRefusal({ ...clearCtx, adaptiveEnabled: true }) ?? ''));
check('save refusal: spawn epoch restarted', /エポック/.test(evaluateCheckpointSaveRefusal({ ...clearCtx, spawnEpochRestarted: true }) ?? ''));
check('save refusal: spawn envelope enabled', /エンベロープ/.test(evaluateCheckpointSaveRefusal({ ...clearCtx, spawnEnvelopeEnabled: true }) ?? ''));
check('save refusal: unextractable attributes are named',
  /属性フィードバック/.test(evaluateCheckpointSaveRefusal({ ...clearCtx, unextractableAttributes: ['属性フィードバック'] }) ?? ''));

// ---------------------------------------------------------------------------
// Restore refusals
// ---------------------------------------------------------------------------
const wrongCount = planCheckpointRestore(ckpt, { texSize: 5, route: 'webgl' });
check('restore refusal: particle count mismatch', !wrongCount.ok && /粒子数/.test(wrongCount.error));
const webgpuPlan = planCheckpointRestore(ckpt, { texSize: TEX, route: 'webgpu' });
check('restore refusal: WebGPU route', !webgpuPlan.ok && /WebGPU/.test(webgpuPlan.error));
const ckptMpm = buildCheckpointFromLiveState(baseInput);
ckptMpm.solvers.mpm = {
  fp: new Float32Array(COUNT * 9), cp: new Float32Array(COUNT * 9), jp: new Float32Array(COUNT),
};
const mpmPlan = planCheckpointRestore(ckptMpm, { texSize: TEX, route: 'webgl' });
check('restore refusal: mpm section is never dropped silently', !mpmPlan.ok && /mpm/.test(mpmPlan.error));
const ckptPartialOrient = buildCheckpointFromLiveState(baseInput);
delete ckptPartialOrient.particles.extra.orientY;
delete ckptPartialOrient.particles.extra.orientZ;
delete ckptPartialOrient.particles.extra.orientW;
const partialPlan = planCheckpointRestore(ckptPartialOrient, { texSize: TEX, route: 'webgl' });
check('restore refusal: partial posture extras', !partialPlan.ok && /姿勢/.test(partialPlan.error));
// The format's parser validates the structure against the
// caller's count (MED-02): every per-particle section's
// length is an exact function of the count, so a file
// written for a different count fails to parse at this
// count. The count gate therefore lives in the parser
// itself, and the bridge's restore delegates to the parse
// result (exercised in the orchestration section below).
const parsedWrongCount = parseBakeV21Checkpoint(bytes, 25);
check('format note: parse rejects a mismatched caller count (parser gates it)',
  parsedWrongCount.ok === false);
const lyingCheckpoint = {
  meta: {
    frameIndex: 0, totalSubsteps: 0, simTimeSec: 0, dtPrev: 0, substepResidualTime: 0,
    recipeHash: 'r', envFingerprint: 'e', dfsphWarmStartMode: 'stored',
  },
  prng: { algorithm: 'x', seed: 0, counterHi: 0, counterLo: 0 },
  particles: ckpt.particles,
  solvers: {},
};
const parsedLying = parseBakeV21Checkpoint(serializeBakeV21Checkpoint(lyingCheckpoint), COUNT);
check('restore refusal: stored mode without the dfsph section fails the parse', !parsedLying.ok);

// ---------------------------------------------------------------------------
// Provenance hashes
// ---------------------------------------------------------------------------
check('hash: recipe hash is stable and seed-sensitive',
  checkpointRecipeHash({ a: 1, seed: 7 }) === checkpointRecipeHash({ seed: 7, a: 1 })
  && checkpointRecipeHash({ seed: 7 }) !== checkpointRecipeHash({ seed: 8 }));
check('hash: env fingerprint separates pool sizes',
  checkpointEnvFingerprint(4) !== checkpointEnvFingerprint(5));

// ---------------------------------------------------------------------------
// Orchestration through fake hooks + a fake applier
// ---------------------------------------------------------------------------
clearLastAppliedInitialState();
resetCheckpointClock();
let appliedRequest = null;
const unregisterApplier = registerStateCacheInitialStateApplier((request) => {
  appliedRequest = request;
  return { ok: true };
});
let simTime = 12.345;
let injected = null;
let liquidStands = true;
let ensureCalls = 0;
let ensureCanStand = false;
let saveCtx = { ...clearCtx, seed: 7, ageMax: 4.5, sphRadius: 0.3, recipeHash: 'recipe-test', envFingerprint: 'env-test' };
let fakeTexSize = TEX;
const unregisterHooks = registerCheckpointLiveHooks({
  captureFrame: () => ({ texSize: TEX, positions, velocities, orientations }),
  readLiquidQ: () => ({ qDen, qDiv }),
  hasLiquidPass: () => liquidStands,
  injectLiquidQ: (den, div) => { injected = { den, div }; return true; },
  ensureLiquidPass: () => {
    ensureCalls += 1;
    if (ensureCanStand) liquidStands = true;
    return liquidStands;
  },
  getTexSize: () => fakeTexSize,
  getSimTimeSec: () => simTime,
  setSimTimeSec: (value) => { simTime = value; },
  getSaveContext: () => saveCtx,
});
noteCheckpointFrame(1 / 60);
noteCheckpointFrame(1 / 60);
noteCheckpointFrame(1 / 60);
noteCheckpointLiquidSubsteps(2);
noteCheckpointLiquidSubsteps(2);
noteCheckpointLiquidSubsteps(2);
const savedLive = saveLiveCheckpoint();
check('orchestration: save succeeds through the hooks', savedLive.ok, savedLive.ok ? '' : savedLive.error);
if (savedLive.ok) {
  check('orchestration: summary counts frames and substeps from the notes',
    savedLive.summary.frameIndex === 3 && savedLive.summary.totalSubsteps === 6);
  check('orchestration: summary lists the sections',
    savedLive.summary.sections.join(',') === 'meta,prng,particles,dfsph');
  simTime = 0;
  const restoredLive = restoreLiveCheckpoint(savedLive.bytes, 'test-checkpoint');
  check('orchestration: restore succeeds', restoredLive.ok, restoredLive.ok ? '' : restoredLive.error);
  check('orchestration: applier received the restored arrays',
    !!appliedRequest && eqF32(appliedRequest.initialData.posData, positions) && eqF32(appliedRequest.initialData.velData, velocities));
  check('orchestration: applied-state record kept for the capture job',
    !!getLastAppliedInitialState() && getLastAppliedInitialState().texSize === TEX);
  check('orchestration: q injected into the pass port',
    !!injected && eqF32(injected.den, qDen) && eqF32(injected.div, qDiv));
  check('orchestration: sim clock restored', simTime === 12.345);
  check('orchestration: bridge clock follows the checkpoint meta',
    getCheckpointClock().frameIndex === 3 && getCheckpointClock().totalSubsteps === 6);
  check('orchestration: bridge restore record kept', !!getLastRestoredCheckpoint());
  // Remount case (the capture job's onSceneReady wiring):
  // the restore landed in a scene the capture job then
  // discarded; the bridge re-applies the whole checkpoint
  // against the current hooks. Resetting the observation
  // points first proves the reapply did the work.
  injected = null;
  appliedRequest = null;
  simTime = 0;
  const reapplied = reapplyLastRestoredCheckpoint();
  check('orchestration: reapply for the remounted scene succeeds',
    !!reapplied && reapplied.ok, reapplied && !reapplied.ok ? reapplied.error : '');
  check('orchestration: reapply re-injects the q into the fresh pass',
    !!injected && eqF32(injected.den, qDen) && eqF32(injected.div, qDiv));
  check('orchestration: reapply re-applies the particles and the clock',
    !!appliedRequest && eqF32(appliedRequest.initialData.posData, positions) && simTime === 12.345);
}
// DFSPH-carrying checkpoint with nowhere for the q to go:
// refused BEFORE the applier is touched. The bridge first
// asks the scene to stand the pass early (the lazy pass
// stands inside the first solver frame, which a restore at
// onSceneReady precedes); with the scene unable to stand
// it, the refusal stands.
appliedRequest = null;
liquidStands = false;
ensureCanStand = false;
ensureCalls = 0;
if (savedLive.ok) {
  const refused = restoreLiveCheckpoint(savedLive.bytes, 'test-checkpoint');
  check('orchestration: dfsph restore without a liquid pass refuses first',
    !refused.ok && /液体ソルバ/.test(refused.error) && appliedRequest === null);
  check('orchestration: the refusal came after an early-stand attempt',
    ensureCalls === 1);
}
// The remount ordering case (the field failure this fixes):
// the pass has not stood yet because no solver frame ran,
// but the scene can stand it early — the restore then goes
// through and the q lands in the fresh pass.
appliedRequest = null;
injected = null;
liquidStands = false;
ensureCanStand = true;
ensureCalls = 0;
if (savedLive.ok) {
  const ensured = restoreLiveCheckpoint(savedLive.bytes, 'test-checkpoint');
  check('orchestration: restore stands the liquid pass early and succeeds',
    ensured.ok && ensureCalls === 1 && liquidStands,
    ensured.ok ? '' : ensured.error);
  check('orchestration: early-stood pass receives the q',
    !!injected && eqF32(injected.den, qDen) && eqF32(injected.div, qDiv));
  check('orchestration: early-stand restore still applies the particles first',
    !!appliedRequest && eqF32(appliedRequest.initialData.posData, positions));
  // And the capture job's reapply hits the same ordering
  // after its remount discards the scene again.
  appliedRequest = null;
  injected = null;
  liquidStands = false;
  ensureCalls = 0;
  const reEnsured = reapplyLastRestoredCheckpoint();
  check('orchestration: reapply after remount also stands the pass early',
    !!reEnsured && reEnsured.ok && ensureCalls === 1
      && !!injected && eqF32(injected.den, qDen)
      && !!appliedRequest && eqF32(appliedRequest.initialData.posData, positions),
    reEnsured && !reEnsured.ok ? reEnsured.error : '');
}
liquidStands = false;
ensureCanStand = false;
// An all-zero q loses nothing with no pass to land in:
// the same refusal must NOT fire for a solver-less scene.
appliedRequest = null;
const zeroQRestored = restoreLiveCheckpoint(serializeBakeV21Checkpoint(ckptNoLiquid), 'test-checkpoint-zeroq');
check('orchestration: zero-q checkpoint restores without a liquid pass',
  zeroQRestored.ok && appliedRequest !== null, zeroQRestored.ok ? '' : zeroQRestored.error);
liquidStands = true;
// Save-side refusal flows through the orchestration too.
saveCtx = { ...saveCtx, cflEnabled: true };
const refusedSave = saveLiveCheckpoint();
check('orchestration: save refusal surfaces the reason', !refusedSave.ok && /CFL/.test(refusedSave.error));
saveCtx = { ...saveCtx, cflEnabled: false };
// Particle-count gate: the same bytes against a pool of a
// different size refuse in the bridge (the parser's
// structural count validation, delegated by the bridge),
// before the applier is touched.
fakeTexSize = 5;
appliedRequest = null;
if (savedLive.ok) {
  const refusedCount = restoreLiveCheckpoint(savedLive.bytes, 'test-checkpoint');
  check('orchestration: foreign particle count refuses in the bridge',
    !refusedCount.ok && /粒子数/.test(refusedCount.error) && appliedRequest === null);
}
fakeTexSize = TEX;
unregisterHooks();
unregisterApplier();
const noHooks = saveLiveCheckpoint();
check('orchestration: no scene hooks refuses the save', !noHooks.ok);

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures > 0 ? 1 : 0);

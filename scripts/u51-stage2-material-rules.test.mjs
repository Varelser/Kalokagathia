// U5-1 stage 2 — the material-number rules of
// determination-u51-stage2-20261223.md: hole 1-b (invalid
// preset values resolve inactive), hole 2-a (the material
// number is never interpolated or bred), hole 3-a (the
// state signature carries the material id and the state
// version), item 2-C (the checkpoint record carries the
// resolved constitutive id and formula version), and d-2
// (the tensile-cutoff description states its dead range).
//
// What is pinned here:
//  (1) resolveMpm: negative values and fractions below
//      0.5 resolve INACTIVE with the invalid-value reason
//      (they used to clamp / round onto sand); fractions
//      of 0.5 and above keep the legacy rounding and land
//      on unregistered integers (inactive, out-of-scope
//      reason); the registered path (0 = sand active,
//      1 / 999 / 1000 unregistered-inactive, unspecified
//      defaults to sand) is unchanged.
//  (5) The stage-1 verification-A digests (resolved plans
//      over the stage-1 battery, and the twin column
//      scene) are byte-identical to the base tree's: the
//      sand path did not move.
//  (2) Transitions (plain and shaped) switch the material
//      number once, at the midpoint, and never produce a
//      third value; breeding inherits the number whole
//      from one parent (the nearer parent by t).
//  (3) The registry identity the state signature is fed
//      with (sand / state schema 1), and the wiring: the
//      simulation passes hand the identity to the WebGPU
//      params, and ensureMpmState's signature includes it
//      (source pins — lib/webgpuCompute.ts is exercised
//      through its source in this repo's node tests).
//  (4) A checkpoint stamped from a resolved plan keeps
//      the constitutive id and formula version through a
//      serialize / parse round trip; unstamped checkpoints
//      still parse; a non-string stamp is rejected.
//  (d2) The preset description states the 0-999 integer
//      target; the tensile-cutoff description states the
//      phi <= 30 degree dead range.
// Run: node scripts/u51-stage2-material-rules.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u51s2-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { resolveMpm, mpmCheckpointConstitutiveRecord, createMpmTwinState, stepMpmTwin, buildMpmColumnScene } from './lib/gpgpuMpm.ts';
      export { MPM_MATERIAL_REGISTRY, mpmMaterialByPreset } from './lib/gpgpuMpmMaterials.ts';
      export { interpolateConfig, interpolateConfigShaped } from './lib/appStateInterpolation.ts';
      export { breedConfigs, createSeededRng } from './lib/presetBreeding.ts';
      export {
        createBakeV21CheckpointMeta, serializeBakeV21Checkpoint, parseBakeV21Checkpoint,
        bakeV21CheckpointSerializedLength,
      } from './lib/bakeV21Checkpoint.ts';
      export { getParameterDescription } from './lib/parameterDescriptions.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const dc = M.DEFAULT_CONFIG;
const on = { ...dc, gpgpuMpmEnabled: true };
const INVALID_REASON = 'material preset value invalid (integers 0-999 only)';
const SCOPE_REASON = 'material preset out of scope (sand only)';
const preset = (v) => M.resolveMpm({ ...on, gpgpuMpmMaterialPreset: v });

// ── (1) Hole 1-b: invalid values resolve inactive ─────
check('1: negative preset resolves inactive with the invalid reason',
  preset(-1).active === false && preset(-1).inactiveReason === INVALID_REASON);
check('1: negative fraction resolves inactive with the invalid reason',
  preset(-0.4).active === false && preset(-0.4).inactiveReason === INVALID_REASON);
check('1: fraction below 0.5 (0.4) resolves inactive with the invalid reason',
  preset(0.4).active === false && preset(0.4).inactiveReason === INVALID_REASON);
check('1: fraction below 0.5 (0.25) resolves inactive with the invalid reason',
  preset(0.25).active === false && preset(0.25).inactiveReason === INVALID_REASON);
check('1: fraction of exactly 0.5 keeps the legacy rounding (lands on 1 — snow since U5-2 #531, resolves active)',
  preset(0.5).active === true && preset(0.5).inactiveReason === ''
  && preset(0.5).materialPreset === 1);
check('1: fraction above 0.5 (0.6) rounds to 1 — snow since U5-2 #531, resolves active',
  preset(0.6).active === true && preset(0.6).inactiveReason === ''
  && preset(0.6).materialPreset === 1);
check('1: sand (0) still resolves active',
  preset(0).active === true && preset(0).inactiveReason === '');
check('1: unregistered integers still resolve out of scope (2 / 999 / 1000; 1 is snow since U5-2 #531)',
  preset(2).inactiveReason === SCOPE_REASON && preset(999).inactiveReason === SCOPE_REASON
  && preset(1000).inactiveReason === SCOPE_REASON);
check('1: the enable key verdict still wins over the value verdict',
  M.resolveMpm({ ...dc, gpgpuMpmMaterialPreset: -1 }).inactiveReason === 'enable key off');
check('1: unspecified preset still defaults to sand and resolves active',
  M.resolveMpm({ gpgpuMpmEnabled: true }).active === true);

// ── (5) Sand output is unchanged (stage-1 digests) ────
// The stage-1 battery, verbatim: the resolved-plan digest
// and the twin digest must equal the base tree's values
// (measured on the base tree before this unit's edits;
// the stage-1 record's cross-machine values agree).
const battery = [
  dc, on,
  { ...on, gpgpuMpmPhi: 5 }, { ...on, gpgpuMpmPhi: 60 }, { ...on, gpgpuMpmPhi: 100 },
  { ...on, gpgpuMpmYoungsModulus: 1e4, gpgpuMpmPoissonRatio: 0 },
  { ...on, gpgpuMpmYoungsModulus: 1e7, gpgpuMpmPoissonRatio: 0.49 },
  { ...on, gpgpuMpmAlphaScale: 0.5 }, { ...on, gpgpuMpmAlphaScale: 3 },
  { ...on, gpgpuMpmGridResolution: 32 }, { ...on, gpgpuMpmGridResolution: 256 },
  { ...on, gpgpuMpmTensileCutoff: 100 }, { ...on, gpgpuMpmHardening: 10 },
  { ...on, gpgpuMpmFloorNoslipLowest: true },
  { ...on, gpgpuMpmMaterialPreset: 1 }, { ...on, gpgpuMpmMaterialPreset: 999 },
  { ...on, gpgpuMpmDensity: 5000, gpgpuMpmDomainSize: 0.1 },
];
const planDigest = createHash('sha256')
  .update(JSON.stringify(battery.map((c) => M.resolveMpm(c))))
  .digest('hex');
console.log(`DIGEST-PLANS ${planDigest}`);
// Re-derived for U5-2 #531: the resolved plan gained the
// foundation / snow fields and preset 1 now resolves as
// snow, so the digest of the battery moves; every sand
// NUMERIC output is unchanged — the twin digest below
// still equals the base tree value, which is the numeric
// invariance evidence.
check('5: resolved-plan digest equals the #531 tree value (re-derived)',
  planDigest === '68797cf13856d670a7863c67b8512f7f0cd121bb45766275716ee09ddd1bb4bd',
  planDigest);
{
  const plan = M.resolveMpm(on);
  const ge = plan.gridResolutionEffective;
  const grid = { dim: { x: ge, y: ge, z: ge }, min: { ...plan.domainMin }, dx: plan.dx };
  const scene = M.buildMpmColumnScene({ grid, halfWidth: 0.25, aspect: 1.6, zLayers: 4 });
  const state = M.createMpmTwinState(scene.positions, grid);
  const params = {
    dt: 2.5e-4, mu: plan.mu, bulkK: plan.bulkK, eta: plan.eta, etaPsi: plan.etaPsi,
    tensileCutoff: plan.tensileCutoff, hardening: plan.hardening,
    particleMass: plan.particleMass, particleVolume: plan.particleVolume,
    fixedScale: plan.fixedScale, gravityAccel: -9.8,
  };
  for (let s = 0; s < 20; s++) M.stepMpmTwin(state, params);
  const h = createHash('sha256');
  for (const arr of [state.pos, state.F, state.C, state.Jp]) {
    h.update(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength));
  }
  const twinDigest = h.digest('hex');
  console.log(`DIGEST-TWIN ${twinDigest}`);
  check('5: twin digest equals the base tree value',
    twinDigest === '990d9dff9351eaaf80dfa1710bb5cab7884c61e7bf4aaedbc91b3332670cda6d',
    twinDigest);
}

// ── (2) Hole 2-a: transitions never blend the number ──
const tFrom = { gpgpuMpmMaterialPreset: 0, gpgpuMpmPhi: 30 };
const tTo = { gpgpuMpmMaterialPreset: 2, gpgpuMpmPhi: 40 };
const at = (p) => M.interpolateConfig(tFrom, tTo, p);
check('2: transition endpoints are exact',
  at(0).gpgpuMpmMaterialPreset === 0 && at(1).gpgpuMpmMaterialPreset === 2);
check('2: before the midpoint the number is the start value, other keys still blend',
  at(0.25).gpgpuMpmMaterialPreset === 0 && Math.abs(at(0.25).gpgpuMpmPhi - 32.5) < 1e-12);
check('2: at and after the midpoint the number is the end value',
  at(0.5).gpgpuMpmMaterialPreset === 2 && at(0.75).gpgpuMpmMaterialPreset === 2);
{
  const seen = new Set();
  for (let i = 0; i <= 20; i++) seen.add(at(i / 20).gpgpuMpmMaterialPreset);
  check('2: a transition sweep only ever resolves the two endpoint materials',
    seen.size === 2 && seen.has(0) && seen.has(2), [...seen].join(','));
}
{
  // Shaped morphs: the number still switches exactly once
  // and only ever holds an endpoint value.
  let switches = 0;
  let prev = null;
  let onlyEndpoints = true;
  for (let i = 0; i <= 40; i++) {
    const v = M.interpolateConfigShaped(tFrom, tTo, i / 40, 'wipe').gpgpuMpmMaterialPreset;
    if (v !== 0 && v !== 2) onlyEndpoints = false;
    if (prev !== null && v !== prev) switches += 1;
    prev = v;
  }
  check('2: a shaped transition switches the number exactly once, endpoints only',
    onlyEndpoints && switches === 1, `switches=${switches} onlyEndpoints=${onlyEndpoints}`);
  check('2: shaped endpoints are exact',
    M.interpolateConfigShaped(tFrom, tTo, 0, 'wipe').gpgpuMpmMaterialPreset === 0
    && M.interpolateConfigShaped(tFrom, tTo, 1, 'wipe').gpgpuMpmMaterialPreset === 2);
}

// ── (2) Hole 2-a: breeding inherits the number whole ──
const bA = { ...dc, gpgpuMpmMaterialPreset: 0, gpgpuMpmPhi: 30 };
const bB = { ...dc, gpgpuMpmMaterialPreset: 2, gpgpuMpmPhi: 40 };
const breed = (t) => M.breedConfigs(bA, bB, t, M.createSeededRng(42));
check('2: breeding takes the nearer parent material whole (t < 0.5 → parent A)',
  breed(0.25).gpgpuMpmMaterialPreset === 0);
check('2: breeding takes the nearer parent material whole (t >= 0.5 → parent B)',
  breed(0.5).gpgpuMpmMaterialPreset === 2 && breed(0.75).gpgpuMpmMaterialPreset === 2);
check('2: breeding still blends ordinary numeric keys',
  Math.abs(breed(0.5).gpgpuMpmPhi - 35) < 1e-9, String(breed(0.5).gpgpuMpmPhi));
{
  const seen = new Set();
  for (let i = 0; i <= 10; i++) seen.add(breed(i / 10).gpgpuMpmMaterialPreset);
  check('2: a breeding sweep only ever yields an endpoint material',
    seen.size === 2 && seen.has(0) && seen.has(2), [...seen].join(','));
}

// ── (3) Hole 3-a: the state signature identity ────────
const sand = M.mpmMaterialByPreset(0);
check('3: the registry identity for the signature is sand / state schema 1',
  sand !== undefined && sand.id === 'sand' && sand.stateSchemaVersion === '1');
{
  const computeSrc = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
  check('3: WebGPUMpmParams carries the material identity fields',
    computeSrc.includes('materialId?: string') && computeSrc.includes('stateSchemaVersion?: string'));
  check('3: the ensureMpmState signature includes the material id and state version',
    computeSrc.includes("mpm.materialId ?? ''") && computeSrc.includes("mpm.stateSchemaVersion ?? ''"));
  const passesSrc = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
  check('3: the simulation passes hand the resolved material identity to the params',
    passesSrc.includes('mpmMaterialByPreset(mpmPlan.materialPreset)')
    && passesSrc.includes("materialId: mpmMaterial?.id ?? ''")
    && passesSrc.includes("stateSchemaVersion: mpmMaterial?.stateSchemaVersion ?? ''"));
}

// ── (4) Item 2-C: the checkpoint record ───────────────
const record = M.mpmCheckpointConstitutiveRecord(M.resolveMpm(on));
check('4: the record for a resolved sand plan is the registry constitutive id and version',
  record !== undefined && record.mpmConstitutiveId === 'drucker-prager-stress-space'
  && record.mpmFormulaVersion === 'dpv=6');
check('4: no record for an inactive plan (unregistered preset / disabled)',
  M.mpmCheckpointConstitutiveRecord(preset(2)) === undefined
  && M.mpmCheckpointConstitutiveRecord(M.resolveMpm(dc)) === undefined);
const baseMeta = {
  frameIndex: 3, totalSubsteps: 10, simTimeSec: 0.5, dtPrev: 1 / 60,
  substepResidualTime: 0, recipeHash: 'recipe-x', envFingerprint: 'env-y',
  // 'zeroed-at-boundary': this fixture carries no dfsph
  // section, so the stored-warm-start mode would (rightly)
  // be rejected on parse.
  dfsphWarmStartMode: 'zeroed-at-boundary',
};
const mkCheckpoint = (metaFields) => ({
  meta: M.createBakeV21CheckpointMeta({ ...baseMeta, ...metaFields }),
  prng: { algorithm: 'philox4x32', seed: 7, counterHi: 0, counterLo: 0 },
  particles: {
    count: 2,
    position: new Float32Array(6), velocity: new Float32Array(6),
    particleId: new Uint32Array([0, 1]), age: new Float32Array(2),
    life: new Float32Array(2), mass: new Float32Array(2), volume: new Float32Array(2),
  },
  solvers: {
    mpm: { fp: new Float32Array(18), cp: new Float32Array(18), jp: new Float32Array(2) },
  },
});
{
  const ckpt = mkCheckpoint(record);
  const bytes = M.serializeBakeV21Checkpoint(ckpt);
  check('4: the serialized length helper agrees with the serializer',
    bytes.length === M.bakeV21CheckpointSerializedLength(ckpt));
  const back = M.parseBakeV21Checkpoint(bytes, 2);
  check('4: the constitutive record survives a serialize / parse round trip',
    back.ok === true && back.checkpoint.meta.mpmConstitutiveId === 'drucker-prager-stress-space'
    && back.checkpoint.meta.mpmFormulaVersion === 'dpv=6'
    && back.checkpoint.solvers.mpm !== undefined,
    back.ok ? '' : back.error);
}
{
  const back = M.parseBakeV21Checkpoint(M.serializeBakeV21Checkpoint(mkCheckpoint({})), 2);
  check('4: a checkpoint without the record still parses (backward compatible)',
    back.ok === true && back.checkpoint.meta.mpmConstitutiveId === undefined,
    back.ok ? '' : back.error);
}
{
  const bad = mkCheckpoint({ mpmConstitutiveId: 42 });
  const back = M.parseBakeV21Checkpoint(M.serializeBakeV21Checkpoint(bad), 2);
  check('4: a non-string constitutive stamp is rejected on parse',
    back.ok === false, back.ok ? 'parsed' : back.error);
}

// ── (d2) Descriptions ─────────────────────────────────
const dPreset = M.getParameterDescription('gpgpuMpmMaterialPreset') ?? '';
check('d2: the preset description states the 0-999 integer target',
  dPreset.includes('0〜999') && dPreset.includes('整数'));
const dCutoff = M.getParameterDescription('gpgpuMpmTensileCutoff') ?? '';
check('d2: the tensile-cutoff description states the phi <= 30 degree dead range',
  dCutoff.includes('30°') && dCutoff.includes('結果を変えない'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

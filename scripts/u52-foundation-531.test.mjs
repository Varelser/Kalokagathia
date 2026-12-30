// U5-2 stage 1 (#531) — the foundation (H-4): registry and
// resolution rules, the Q-08 pre-registered lines, and the
// twin-side completion conditions of brief stage 1 §4:
//  (1) candidate separation — after an injected failure the
//      committed generation is bit-identical;
//  (2) whole stop — one inverted particle keeps every
//      particle on the old generation;
//  (3) mid-flight failure — a failed substep leaves no
//      residue: after retry + fixing the cause, the state
//      is bit-identical to a reference run that never
//      attempted the failing substep (the grid accumulation
//      is rebuilt from zero at every substep start, so
//      nothing of the failed attempt leaks);
//  (4) stopped behaviour — a stopped state steps no
//      further, the committed positions do not move, and
//      the history is not initialised (N1's twin form);
//  (5) reason record — the same input reproduces the same
//      bits / particle index / substep ordinal every time.
// The GPU-side forms of (1)-(5) are exercised by the
// stage's real-GPU harness (the implementation record
// carries its result); this file pins the CPU twin, which
// the design requires to be checkable first (M-1 §5).
// Run: node scripts/u52-foundation-531.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u52-foundation-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        resolveMpm, createMpmSnowTwinState, stepMpmTwinSnow,
        mpmSnowTwinRetryFromCommitted, mpmSnowTwinReinitialize,
        buildMpmColumnScene,
        MPM_REASON_S1_NONFINITE, MPM_REASON_S2_INVERSION,
        MPM_REASON_S3_DEGENERATE, MPM_REASON_S4_DECOMP,
        MPM_REASON_S5_MATERIAL, MPM_REASON_S6_OUT_OF_DOMAIN,
        MPM_REASON_S7_GRID_SATURATION, MPM_STOP_MASK,
        MPM_S3_SIGMA_MIN, MPM_S4_RESIDUAL_MAX,
        MPM_SNOW_E_DEFAULT, MPM_SNOW_NU_DEFAULT, MPM_SNOW_DENSITY_DEFAULT,
        MPM_SNOW_THETA_C, MPM_SNOW_THETA_S, MPM_SNOW_XI,
      } from './lib/gpgpuMpm.ts';
      export {
        MPM_MATERIAL_REGISTRY, MPM_MATERIAL_SAND, MPM_MATERIAL_SNOW,
        mpmMaterialByPreset, mpmMaterialById,
      } from './lib/gpgpuMpmMaterials.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const dc = M.DEFAULT_CONFIG;
const snowCfg = { ...dc, gpgpuMpmEnabled: true, gpgpuMpmMaterialPreset: 1 };
const sandCfg = { ...dc, gpgpuMpmEnabled: true, gpgpuMpmMaterialPreset: 0 };

// ── Registry ────────────────────────────────────────────
check('registry holds exactly sand + snow, in preset order',
  M.MPM_MATERIAL_REGISTRY.length === 2
  && M.MPM_MATERIAL_REGISTRY[0].id === 'sand'
  && M.MPM_MATERIAL_REGISTRY[1].id === 'snow');
check('snow registration identity (preset 1, stomakhin-2013-snow, snow=1, schema 1)',
  M.MPM_MATERIAL_SNOW.preset === 1
  && M.MPM_MATERIAL_SNOW.constitutiveId === 'stomakhin-2013-snow'
  && M.MPM_MATERIAL_SNOW.formulaVersion === 'snow=1'
  && M.MPM_MATERIAL_SNOW.stateSchemaVersion === '1');
check('snow state contract is the complete form (Fe / Fp / C / Jp)',
  JSON.stringify(M.MPM_MATERIAL_SNOW.state.map((s) => s.name))
  === JSON.stringify(['Fe', 'Fp', 'C', 'Jp']));
check('identification by preset and by id resolves snow; sand is untouched',
  M.mpmMaterialByPreset(1)?.id === 'snow' && M.mpmMaterialById('snow')?.preset === 1
  && M.mpmMaterialByPreset(0)?.id === 'sand'
  && M.MPM_MATERIAL_SAND.constitutiveId === 'drucker-prager-stress-space'
  && M.MPM_MATERIAL_SAND.formulaVersion === 'dpv=6'
  && JSON.stringify(M.MPM_MATERIAL_SAND.state.map((s) => s.name))
    === JSON.stringify(['F', 'C', 'Jp']));

// ── Resolution rules ────────────────────────────────────
const plan = M.resolveMpm(snowCfg);
check('snow resolves active on the foundation path',
  plan.active === true && plan.constitutiveKind === 'stomakhin-snow' && plan.foundation === true);
check('snow defaults are Table 2 (E 1.4e5, nu 0.2, density 400)',
  Math.abs(plan.mu - 1.4e5 / (2 * 1.2)) < 1e-6
  && Math.abs(plan.lambda - (1.4e5 * 0.2) / (1.2 * 0.6)) < 1e-6
  && plan.density === 400,
  `mu=${plan.mu} lambda=${plan.lambda} density=${plan.density}`);
check('snow law constants ride the plan (thetaC 2.5e-2, thetaS 7.5e-3, xi 10)',
  plan.snowThetaC === 0.025 && plan.snowThetaS === 0.0075 && plan.snowXi === 10);
const explicit = M.resolveMpm({ ...snowCfg, gpgpuMpmYoungsModulus: 2.0e5, gpgpuMpmDensity: 900, gpgpuMpmPoissonRatio: 0.25 });
check('explicit user values are kept, not replaced by the snow defaults',
  Math.abs(explicit.mu - 2.0e5 / (2 * 1.25)) < 1e-6 && explicit.density === 900,
  `mu=${explicit.mu} density=${explicit.density}`);
const sand = M.resolveMpm(sandCfg);
check('sand resolution is unchanged (drucker-prager, no foundation, sand defaults)',
  sand.active === true && sand.constitutiveKind === 'drucker-prager'
  && sand.foundation === false && sand.density === 1000 && sand.snowThetaC === 0);
check('an unregistered preset still resolves inactive with the shipped reason',
  M.resolveMpm({ ...snowCfg, gpgpuMpmMaterialPreset: 7 }).active === false
  && M.resolveMpm({ ...snowCfg, gpgpuMpmMaterialPreset: 7 }).inactiveReason
    === 'material preset out of scope (sand only)');

// ── Q-08 pre-registered lines ───────────────────────────
check('reason bits are the registered values (S1..S7 = 1,2,4,8,16,32,64)',
  M.MPM_REASON_S1_NONFINITE === 1 && M.MPM_REASON_S2_INVERSION === 2
  && M.MPM_REASON_S3_DEGENERATE === 4 && M.MPM_REASON_S4_DECOMP === 8
  && M.MPM_REASON_S5_MATERIAL === 16 && M.MPM_REASON_S6_OUT_OF_DOMAIN === 32
  && M.MPM_REASON_S7_GRID_SATURATION === 64);
check('the stop mask is S1|S2|S4|S5 (S3 and S7 are diagnostics only)',
  M.MPM_STOP_MASK === (1 | 2 | 8 | 16), `${M.MPM_STOP_MASK}`);
check('Q-08 lines: S-3 sigma threshold 1e-3, S-4 residual 1e-4',
  M.MPM_S3_SIGMA_MIN === 1e-3 && M.MPM_S4_RESIDUAL_MAX === 1e-4);
check('Table 2 constants are the registered module constants',
  M.MPM_SNOW_E_DEFAULT === 1.4e5 && M.MPM_SNOW_NU_DEFAULT === 0.2
  && M.MPM_SNOW_DENSITY_DEFAULT === 400 && M.MPM_SNOW_THETA_C === 0.025
  && M.MPM_SNOW_THETA_S === 0.0075 && M.MPM_SNOW_XI === 10);

// ── Twin foundation conditions ──────────────────────────
const grid = { dim: { x: 40, y: 20, z: 8 }, min: { x: -1, y: 0, z: -0.2 }, dx: 0.05 };
const scene = M.buildMpmColumnScene({ grid, halfWidth: 0.25, aspect: 1.0, zLayers: 6 });
const p = {
  dt: 2.5e-4, mu: plan.mu, lambda: plan.lambda,
  thetaC: plan.snowThetaC, thetaS: plan.snowThetaS, xi: plan.snowXi,
  particleVolume: plan.particleVolume, particleMass: plan.particleMass,
  gravityAccel: -9.8,
};
const GOOD = 20;
const runGood = (steps) => {
  const st = M.createMpmSnowTwinState(scene.positions, grid);
  let ok = true;
  for (let s = 0; s < steps; s++) ok = M.stepMpmTwinSnow(st, p) && ok;
  return { st, ok };
};
const snapshot = (st) => ({
  pos: Float64Array.from(st.pos), vel: Float64Array.from(st.vel),
  C: Float64Array.from(st.C), Fe: Float64Array.from(st.Fe),
  Fp: Float64Array.from(st.Fp), Jp: Float64Array.from(st.Jp),
});
const sameBits = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const injectInversion = (st, k) => { st.Fe[k * 9 + 0] = -st.Fe[k * 9 + 0]; };

// Baseline: the good run commits and stays finite.
{
  const { st, ok } = runGood(GOOD);
  check('baseline: 20 substeps commit, generation 20, not stopped',
    ok && st.generation === GOOD && st.stopped === false);
  let finite = true;
  for (const v of st.pos) finite &&= Number.isFinite(v);
  for (const v of st.Fe) finite &&= Number.isFinite(v);
  check('baseline: state stays finite', finite);
}

// (1)+(2): candidate separation and the whole stop.
{
  const { st } = runGood(GOOD);
  const snap = snapshot(st);
  const k = 3;
  injectInversion(st, k);
  const returned = M.stepMpmTwinSnow(st, p);
  check('(2) the failing substep does not commit (returns false, generation stands)',
    returned === false && st.generation === GOOD && st.stopped === true);
  check('(2) the reason is S-2 only, at the injected particle, one failure',
    st.stopReason !== null && st.stopReason.bits === M.MPM_REASON_S2_INVERSION
    && st.stopReason.minParticle === k && st.stopReason.failCount === 1
    && st.stopReason.committedGeneration === GOOD
    && st.stopReason.failedSubstepOrdinal === GOOD + 1,
    JSON.stringify(st.stopReason));
  check('(1) committed pos/vel/C/Fp/Jp are bit-identical after the failure',
    sameBits(st.pos, snap.pos) && sameBits(st.vel, snap.vel)
    && sameBits(st.C, snap.C) && sameBits(st.Fp, snap.Fp) && sameBits(st.Jp, snap.Jp));
  let feUntouched = true;
  for (let i = 0; i < st.Fe.length; i++) {
    if (i === k * 9) continue;
    feUntouched &&= st.Fe[i] === snap.Fe[i];
  }
  check('(1) committed Fe is untouched apart from the test\u2019s own injection', feUntouched);

  // (4): stopped behaviour.
  const r = M.stepMpmTwinSnow(st, p);
  check('(4) a stopped state steps no further and does not move',
    r === false && st.generation === GOOD && sameBits(st.pos, snap.pos));
  check('(4) retry on a stopped state releases it (explicit operation only)',
    M.mpmSnowTwinRetryFromCommitted(st) === true && st.stopped === false
    && st.stopReason === null);
  check('(4) retry on a running state is a no-op (false)',
    M.mpmSnowTwinRetryFromCommitted(st) === false);

  // (3): no residue — fix the cause, step once, compare
  // bit-exact against a reference that never attempted the
  // failing substep.
  injectInversion(st, k); // undo the injection (restore)
  const r2 = M.stepMpmTwinSnow(st, p);
  const { st: ref } = runGood(GOOD + 1);
  check('(3) after retry + fix the run resumes and matches the reference bit-exact',
    r2 === true && st.generation === GOOD + 1
    && sameBits(st.pos, ref.pos) && sameBits(st.vel, ref.vel)
    && sameBits(st.C, ref.C) && sameBits(st.Fe, ref.Fe)
    && sameBits(st.Fp, ref.Fp) && sameBits(st.Jp, ref.Jp),
    `gen=${st.generation}/${ref.generation}`);
}

// (3) at the boundaries: failure on the FIRST substep and
// failure after several commits leave the same shape.
for (const [label, goodBefore] of [['first', 0], ['middle', 7], ['after-19', 19]]) {
  const { st } = runGood(goodBefore);
  const snap = snapshot(st);
  injectInversion(st, 5);
  const returned = M.stepMpmTwinSnow(st, p);
  check(`(3) failure at the ${label} substep: no commit, committed state intact`,
    returned === false && st.generation === goodBefore
    && sameBits(st.pos, snap.pos) && sameBits(st.Fp, snap.Fp)
    && st.stopReason !== null
    && st.stopReason.failedSubstepOrdinal === goodBefore + 1
    && st.stopReason.committedGeneration === goodBefore,
    JSON.stringify(st.stopReason));
}

// (5): reason-record reproducibility.
{
  const runOnce = () => {
    const { st } = runGood(4);
    injectInversion(st, 9);
    M.stepMpmTwinSnow(st, p);
    return st.stopReason;
  };
  const a = runOnce();
  const b = runOnce();
  check('(5) the same input reproduces the same reason record',
    a !== null && b !== null
    && a.bits === b.bits && a.minParticle === b.minParticle
    && a.failCount === b.failCount
    && a.failedSubstepOrdinal === b.failedSubstepOrdinal
    && a.committedGeneration === b.committedGeneration,
    `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
}

// Release operation (1): reinitialise resets the history.
{
  const { st } = runGood(3);
  injectInversion(st, 1);
  M.stepMpmTwinSnow(st, p);
  M.mpmSnowTwinReinitialize(st, scene.positions);
  let identity = st.generation === 0 && st.stopped === false && st.stopReason === null;
  for (let i = 0; i < st.count; i++) {
    identity &&= st.Fe[i * 9] === 1 && st.Fe[i * 9 + 4] === 1 && st.Fe[i * 9 + 8] === 1
      && st.Jp[i] === 1;
  }
  check('release (1): reinitialise resets generation, stop and history', identity);
  check('release (1): the reinitialised state steps again',
    M.stepMpmTwinSnow(st, p) === true && st.generation === 1);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

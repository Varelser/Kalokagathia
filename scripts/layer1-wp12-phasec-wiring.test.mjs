#!/usr/bin/env node
// layer1-wp12-phasec-wiring.test.mjs — Layer 1 WP12, phase C
// (minimal form): the diagnostic wiring of the phase-A
// grammar pair (LAYER1_WP12_PHASEC_SCOPE.md §5).
//
//   (1) Conservation diagnostics → the ?diag=1 hook's
//       captureConservation: the captureParticleAggregates
//       readback pair (published posOut / velOut) reduced on
//       the CPU by computeConservationTotals, with the
//       hook-closure sample series feeding
//       analyzeConservationDrift. Frame-boundary granularity
//       only; nothing runs unless the hook is invoked.
//   (2) The liquid pass's mean density-error reduction
//       (LIQUID_DENSITY_ERROR_FRAG + measureMeanDensityError,
//       built in measureMaxSpeed's shape), callable on
//       demand from the diag side only — the runner never
//       calls it, so the solve's pass ledger is unchanged.
//   (3) The adaptive control's diagnostic consumption →
//       captureLiquidAdaptiveReport measures the density
//       error, resolves gpgpuLiquidErrorTolerance through
//       adaptiveStepParamsFromTolerance and returns
//       decideAdaptiveStep's judgment of the FIXED plan's
//       substep dt as a report only (applied: false). This
//       is the first consumption of the key; the applied
//       form (an opt-in key + next-frame control) is phase
//       C's full shape and is NOT implemented here.
//
// No new config keys. The gated path is untouched:
// planLiquidSubsteps, runLiquidSolveStep's plan
// determination and the liquid block in
// gpgpuSimulationPasses.ts are pinned below (block sha +
// fingerprint record).
//
// Amendment 2026-11-29 (WP12 phase C FULL form): the full
// form has since wired the adaptive control into the
// runner under the opt-in key gpgpuLiquidAdaptiveEnabled.
// Three pins below were updated for that authorized change
// (each carries its own dated note): the (b) runner check
// (the measurement is now called at exactly one guarded
// site), the (e) liquid block sha, and the (e) fingerprint
// record (1,714 keys at the isolated base; 1,760 in the product). Everything else in this file still
// pins the minimal form exactly as written.
//
// Pins:
// (a) the reduction's formula against a CPU twin (analytic
//     fields + an fp32-accumulation simulation of the
//     shader's walk), and the fragment's defining operations
//     as text;
// (b) the pass-side wiring shape: stateB read-side density
//     port, lazy resources, the NaN discipline, dispose
//     coverage — and the runner's abstinence;
// (c) the diagnostic consumption chain, functionally: the
//     real resolveLiquid / planLiquidSubsteps /
//     adaptiveStepParamsFromTolerance / decideAdaptiveStep
//     composed exactly as the hook composes them, over
//     known errors (half tolerance grows, five-times
//     tolerance rejects, exact tolerance accepts with the
//     safety-factor shrink, a deadband error keeps);
// (d) the scene-side wiring shape: imports, the two hook
//     methods + reset, the publish of the resolved scalars,
//     the report's error vocabulary and its applied: false;
// (e) invariance: the liquid block sha and the fingerprint
//     record (1,713 keys, no new keys), and the gated runner
//     consuming none of the grammar modules;
// (f) the conservation drift shape the hook returns, over
//     analytic samples through the real lib functions.
//
// Run: node scripts/layer1-wp12-phasec-wiring.test.mjs

import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wp12phasec-')), 'bundle.mjs');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const approx = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));

await build({
  stdin: {
    contents: `
      export { LIQUID_DENSITY_ERROR_FRAG, LIQUID_MAXSPEED_FRAG } from './components/gpgpuLiquidPass.ts';
      export { resolveLiquid, planLiquidSubsteps } from './lib/gpgpuLiquid.ts';
      export { adaptiveStepParamsFromTolerance, decideAdaptiveStep } from './lib/adaptiveStepControl.ts';
      export { computeConservationTotals, analyzeConservationDrift, listConservationQuantityIds } from './lib/conservationDiagnostics.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const {
    LIQUID_DENSITY_ERROR_FRAG, LIQUID_MAXSPEED_FRAG,
    resolveLiquid, planLiquidSubsteps,
    adaptiveStepParamsFromTolerance, decideAdaptiveStep,
    computeConservationTotals, analyzeConservationDrift, listConservationQuantityIds,
  } = m;

  // ── (a) the reduction formula vs a CPU twin ────────────
  {
    // The twin: the shader's definition, computed in fp64 —
    // mean over all texels of |rho / rho0 - 1|.
    const twin = (rho, rho0) => {
      let sum = 0;
      for (let i = 0; i < rho.length; i += 1) sum += Math.abs(rho[i] / rho0 - 1);
      return sum / rho.length;
    };
    check('a twin: a uniform rest-density field has zero error',
      twin(new Float32Array([2, 2, 2, 2]), 2) === 0);
    check('a twin: a uniform double-density field has error 1',
      twin(new Float32Array([4, 4, 4, 4]), 2) === 1);
    check('a twin: a mixed field matches the hand-computed mean',
      approx(twin(new Float32Array([2, 4, 0, 1]), 2), (0 + 1 + 1 + 0.5) / 4, 1e-12));
    // The shader accumulates in fp32 along a fixed row-major
    // walk; simulate exactly that (fround after each add)
    // over a larger deterministic field and confirm the
    // fp32 walk stays within fp32 noise of the fp64 twin.
    let seed = 0x1234567;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const rho0 = 2;
    const field = new Float32Array(256 * 256);
    for (let i = 0; i < field.length; i += 1) field[i] = rho0 * (0.9 + 0.2 * rnd());
    let acc = 0;
    for (let i = 0; i < field.length; i += 1) {
      acc = Math.fround(acc + Math.fround(Math.abs(Math.fround(field[i] / rho0) - 1)));
    }
    const fp32Mean = Math.fround(acc / field.length);
    check('a twin: the fp32 row-major walk tracks the fp64 mean',
      Math.abs(fp32Mean - twin(field, rho0)) < 1e-4,
      `fp32=${fp32Mean} fp64=${twin(field, rho0)}`);
    // The fragment text carries the same definition.
    check('a frag: reads the stateB density channel (.w)',
      LIQUID_DENSITY_ERROR_FRAG.includes('texture2D(uStateBTex, (vec2(x, y) + 0.5) / uTexSizeF).w'));
    check('a frag: accumulates |rho / rho0 - 1| over the full walk',
      LIQUID_DENSITY_ERROR_FRAG.includes('sum += abs(rho / uRestDensity - 1.0);')
      && LIQUID_DENSITY_ERROR_FRAG.includes('for (float y = 0.0; y < uTexSizeF; y += 1.0)')
      && LIQUID_DENSITY_ERROR_FRAG.includes('for (float x = 0.0; x < uTexSizeF; x += 1.0)'));
    check('a frag: emits the mean over the pool',
      LIQUID_DENSITY_ERROR_FRAG.includes('gl_FragColor = vec4(sum / (uTexSizeF * uTexSizeF), 0.0, 0.0, 1.0);'));
    check('a frag: one sampler (the pass group budget), like the max-speed precedent',
      (LIQUID_DENSITY_ERROR_FRAG.match(/uniform sampler2D/g) || []).length === 1
      && LIQUID_MAXSPEED_FRAG.includes('for (float y = 0.0; y < uTexSizeF; y += 1.0)'));
  }

  // ── (b) the pass-side wiring shape ─────────────────────
  {
    const pass = read('components/gpgpuLiquidPass.ts');
    check('b pass: the measurement entry point exists with the diag signature',
      pass.includes('measureMeanDensityError(gl: THREE.WebGLRenderer, restDensity: number): number'));
    check('b pass: the reduction reads stateB\'s read side (the density port)',
      pass.includes('this.densityErrorMat.uniforms.uStateBTex.value = this.stateB[this.bReadIdx].texture;'));
    check('b pass: the NaN discipline (unseeded state / bad rest density / failed readback)',
      pass.includes('if (!this.hasState || !Number.isFinite(restDensity) || restDensity <= 0)')
      && pass.includes('return Number.NaN;'));
    check('b pass: the resources stand lazily (nothing renders until a diag call)',
      pass.includes('if (!this.densityErrorMat || !this.densityErrorTarget)'));
    check('b pass: dispose covers the new resources',
      pass.includes('this.densityErrorMat?.dispose();') && pass.includes('this.densityErrorTarget?.dispose();'));
    const passes = read('components/gpgpuSimulationPasses.ts');
    // Check amended 2026-11-29 (WP12 phase C full form): the minimal
    // form's premise — the runner never calls the measurement — was
    // superseded by the full form's authorized wiring. The runner now
    // calls it in exactly one place: the final substep, under the
    // opt-in adaptive key. The full form's own test
    // (layer1-wp12-phasec-fullform) pins the wiring in detail; here
    // the amended check pins that the call stands nowhere else.
    check('b runner: the measurement is called only at the adaptive final-substep site (full form)',
      passes.includes('const densityError = liquidPass.measureMeanDensityError(gl, restDensity);')
      && passes.includes('if (liquid.adaptiveEnabled && s === plan.count - 1) {')
      && passes.split('measureMeanDensityError').length - 1 === 1
      && !passes.includes('LIQUID_DENSITY_ERROR'));
  }

  // ── (c) the diagnostic consumption chain, functionally ──
  {
    const resolved = resolveLiquid({ gpgpuLiquidErrorTolerance: 0.01 });
    check('c chain: the tolerance resolves verbatim at a stated value',
      resolved.errorTolerance === 0.01);
    check('c chain: a zero tolerance resolves to the lower bound (0 is not "unset")',
      resolveLiquid({ gpgpuLiquidErrorTolerance: 0 }).errorTolerance === 0.0001);
    check('c chain: an over-range tolerance clamps to the upper bound',
      resolveLiquid({ gpgpuLiquidErrorTolerance: 5 }).errorTolerance === 1);
    const plan = planLiquidSubsteps(1 / 60, resolved);
    check('c chain: the fixed plan at 60 fps is 9 substeps of (1/60)/9',
      plan.count === 9 && approx(plan.subDt, (1 / 60) / 9, 1e-12),
      `count=${plan.count} subDt=${plan.subDt}`);
    const params = adaptiveStepParamsFromTolerance(resolved.errorTolerance);
    check('c chain: the receptacle carries the resolved tolerance',
      params.tolerance === 0.01 && params.safety === 0.9 && params.deadband === 1.1);
    const grow = decideAdaptiveStep({ errorEstimate: 0.005, dt: plan.subDt, params });
    check('c chain: half the tolerance accepts and grows',
      grow.accepted && grow.action === 'grow' && grow.errorRatio === 0.5 && grow.nextDt > plan.subDt,
      JSON.stringify(grow));
    const reject = decideAdaptiveStep({ errorEstimate: 0.05, dt: plan.subDt, params });
    check('c chain: five times the tolerance rejects and shrinks',
      !reject.accepted && reject.action === 'reject' && approx(reject.errorRatio, 5, 1e-9) && reject.nextDt < plan.subDt,
      JSON.stringify(reject));
    // At exactly the tolerance the step stands, but the
    // safety factor (0.9) prices the NEXT step at 0.9x —
    // the grammar's designed margin, not a keep.
    const atTol = decideAdaptiveStep({ errorEstimate: 0.01, dt: plan.subDt, params });
    check('c chain: exactly at tolerance accepts and shrinks the next step by the safety factor',
      atTol.accepted && atTol.action === 'shrink' && approx(atTol.factor, 0.9, 1e-12)
      && approx(atTol.nextDt, plan.subDt * 0.9, 1e-12),
      JSON.stringify(atTol));
    const keep = decideAdaptiveStep({ errorEstimate: 0.0073, dt: plan.subDt, params });
    check('c chain: an error inside the deadband keeps dt exactly',
      keep.accepted && keep.action === 'keep' && keep.factor === 1 && keep.nextDt === plan.subDt,
      JSON.stringify(keep));
  }

  // ── (d) the scene-side wiring shape ────────────────────
  {
    const scene = read('components/sceneGpgpuSystem.tsx');
    check('d scene: the hook imports the grammar pair and the pass registry',
      scene.includes("from '../lib/conservationDiagnostics'")
      && scene.includes("from '../lib/adaptiveStepControl'")
      && scene.includes('getActiveLiquidPass'));
    check('d scene: the hook carries both captures and the series reset',
      scene.includes('captureConservation: (params?: ConservationParams) => {')
      && scene.includes('resetConservationSamples: () => {')
      && scene.includes('captureLiquidAdaptiveReport: () => {'));
    check('d scene: the conservation capture reduces the readback pair through the lib',
      scene.includes('computeConservationTotals({ positions: pos, velocities: vel }, params ?? {})')
      && scene.includes('analyzeConservationDrift(conservationSamples)'));
    check('d scene: the adaptive report composes measure -> receptacle -> decision',
      scene.includes('pass.measureMeanDensityError(gl, liquidDiag.restDensity)')
      && scene.includes('adaptiveStepParamsFromTolerance(liquidDiag.errorTolerance)')
      && scene.includes('decideAdaptiveStep({'));
    check('d scene: the report is marked report-only (applied: false)',
      scene.includes('applied: false,'));
    check('d scene: the report\'s error vocabulary is complete',
      scene.includes("return { error: 'liquid-off' }")
      && scene.includes("return { error: 'liquid-not-started' }")
      && scene.includes("return { error: 'density-readback-failed' }")
      && scene.includes("return { error: 'no-positive-step' }"));
    check('d scene: the resolved scalars are published at the frame publish point',
      scene.includes('const liquidResolved = resolveLiquid(simConfig);')
      && scene.includes('const liquidPlan = planLiquidSubsteps(dt, liquidResolved);')
      && scene.includes('diagLiquidRef.current = {'));
  }

  // ── (e) invariance ─────────────────────────────────────
  {
    const passes = read('components/gpgpuSimulationPasses.ts');
    const liquidStart = passes.lastIndexOf(' // Liquid solver (Limit plan stage 6, L1-2)');
    const liquidBlock = passes.slice(liquidStart, passes.indexOf('export const SDF_SHAPE_IDS'));
    // Pin updated 2026-11-29 (WP12 phase C full form: the adaptive
    // substep control was wired into runLiquidSolveStep's plan
    // determination under the opt-in key — the minimal form's
    // "untouched" premise is superseded by that authorized change;
    // new block sha pinned here).
    // Pin updated 2026-12-01 (GS-17 stage 2): the resolved effective
    // clamp (ResolvedLiquid.maxSpeed) is handed to the pass right
    // after resolveLiquid in runLiquidSolveStep
    // (liquidPass.setMaxSpeed) — the GS-17 pin follow-up reached
    // stage6-liquid-fps (d) but missed this test; same value as
    // that pin.
    check('e invariance: the stage-6 liquid block keeps its sha256 pin (full-form value)',
      // Pin updated 2026-12-11 (GPUTIMER-02-WEBGL2 landed: the liquid block's cell-sort call was renamed to the timed wrapper runGrainsCellSortPassTimed (instrumentation only, same arguments); new block sha pinned here).
      sha256(liquidBlock) === '04437f3f717be57bfbf0c3a5e88ccb97eb6f6971713769d3fea0c9ecdadf0823',
      sha256(liquidBlock));
    check('e invariance: the gated runner consumes none of the grammar modules',
      !passes.includes('decideAdaptiveStep') && !passes.includes('adaptiveStepParamsFromTolerance')
      && !passes.includes('conservationDiagnostics') && !passes.includes('computeConservationTotals'));
    const record = JSON.parse(read('scripts/validate-keys.fingerprint.json'));
    // Pin updated 2026-11-29: WP12 phase C full form added the opt-in
    // key gpgpuLiquidAdaptiveEnabled; 1,713 -> 1,714 keys,
    // fingerprint 730e2426 -> 00a3f49f.
    // Pin updated 2026-11-30 (product integration): the same key was
    // transplanted into the product tree; 1,759 -> 1,760 keys,
    // fingerprint 864159b4 -> b9cf2a08.
    // Pin updated 2026-11-30 (phase C re-integration): merged onto
    // the product state carrying the liquid sort-reuse key
    // (gpgpuLiquidSortReuseXFrame); 1,760 -> 1,761 keys,
    // fingerprint b9cf2a08 -> 16b0dc5f.
    // Pin updated 2026-11-30 (GS-01 integration): the audio swirl
    // pair (gpgpuAudioSwirl / gpgpuAudioTrebleBlast) joined;
    // 1,761 -> 1,763 keys, fingerprint 16b0dc5f -> d9bf16fa.
    // Pin updated 2026-12-02 (GS-06R integration): the record was
    // re-recorded (the GS-06 seven registered);
    // 1,763 -> 1,890 keys, fingerprint d9bf16fa -> e18dbfa8.
    // Pin updated 2026-12-03 (E03-S1b integration): the record was
    // re-recorded (the eight gpgpuStrand keys registered);
    // 1,890 -> 1,898 keys, fingerprint e18dbfa8 -> 83775d44;
  // re-pinned by GS-18-FLOOR (2026-12-03): 1,898 -> 1,899 keys, fingerprint 83775d44 -> a6fb8b10.
  // re-pinned by E03-S2B (2026-12-04): 1,899 -> 1,902 keys, fingerprint a6fb8b10 -> 373352aa.
  // re-pinned by E03-S2C (2026-12-04): 1,902 -> 1,907 keys, fingerprint 373352aa -> 79c491ef.
  // re-pinned by GS-03-A5 (2026-12-04): 1,907 -> 1,908 keys, fingerprint 79c491ef -> 38073cdd.
  // re-pinned by RULE-BIND (2026-12-04): 1,908 -> 1,909 keys, fingerprint 38073cdd -> 6440933c.
  // re-pinned by SCANLINE-TOGGLE (2026-12-05): 1,909 -> 1,910 keys, fingerprint 6440933c -> 052e3a66.
  // re-pinned by SURFACE-FORCE (2026-12-05): 1,910 -> 1,914 keys, fingerprint 052e3a66 -> e2bfc54e.
  // re-pinned by GS-13-3CD (2026-12-05): 1,914 -> 1,916 keys, fingerprint e2bfc54e -> ea4ecb50.
  // re-pinned by PM-3 (2026-12-05): 1,916 -> 1,917 keys, fingerprint ea4ecb50 -> 94b7209b.
  // re-pinned by F2-APIC-CONSUMPTION (2026-12-06): 1,919 -> 1,920 keys, fingerprint 3269ec43 -> 3a2609e5.
  // re-pinned by SHAPE-AUTHOR (2026-12-06): 1,920 -> 1,921 keys, fingerprint 3a2609e5 -> dd8e5ad3.
  // re-pinned by SPAWN-S3 (2026-12-06): 1,921 -> 1,922 keys, fingerprint dd8e5ad3 -> 25f90843.
  // re-pinned by SPAWN-COLLIDE (2026-12-06): 1,922 -> 1,923 keys, fingerprint 25f90843 -> 450c9578.
  // re-pinned by TEXT-ASSET (2026-12-06): 1,924 -> 1,925 keys, fingerprint 72b95217 -> 1fc888cd.
  // re-pinned by FLIP-BOUNDARY (2026-12-06): 1,931 -> 1,931 keys, fingerprint 133adb0d -> 46b16f07.
  // re-pinned by GS-19S2 (2026-12-06): 1,931 -> 1,932 keys, fingerprint 46b16f07 -> d05a2715.
  // re-pinned by SHAPE-STACK-WIRE (2026-12-06): 1,932 -> 1,933 keys, fingerprint d05a2715 -> fd96d7d2.
  // re-pinned by SPECIES-PLACEMENT-WIRE (2026-12-06): 1,933 -> 1,935 keys, fingerprint fd96d7d2 -> ee9c5736.
  // re-pinned by LIFECYCLE-DEMON (2026-12-06): 1,935 -> 1,936 keys, fingerprint ee9c5736 -> ed11ebcb.
  // re-pinned by BLACKBOX-RELATIONS (2026-12-06): 1,936 -> 1,938 keys, fingerprint ed11ebcb -> b05e0198.
  // re-pinned by MODULE-STACK (2026-12-06): 1,938 -> 1,939 keys, fingerprint b05e0198 -> 3a6c9303.
  // re-pinned by MATERIAL-LAYER-STACK (2026-12-06): 1,939 -> 1,940 keys, fingerprint 3a6c9303 -> b1df87a0.
  // re-pinned by PARAM-KEYFRAME (2026-12-06): 1,940 -> 1,941 keys, fingerprint b1df87a0 -> bd7016da.
  // re-pinned by SECONDARY-EMISSION (2026-12-06): 1,941 -> 1,946 keys, fingerprint bd7016da -> 90b30795.
  // re-pinned by PATH-STEERING (2026-12-06): 1,946 -> 1,948 keys, fingerprint 90b30795 -> d9274ed3.
  // re-pinned by EXT-2 (2026-12-06): 1,954 -> 1,955 keys, fingerprint 9b916500 -> dd07dee2.
// re-pinned by XP208-DENSITY-REPEL (2026-12-07): 1,955 -> 1,958 keys, fingerprint dd07dee2 -> d008a241.
// re-pinned by PBR-W2-BUNDLE-A (2026-12-07): 1,958 -> 1,965 keys, fingerprint d008a241 -> ce602416.
// re-pinned by PBR-W2-24 (2026-12-07): 1,965 -> 1,967 keys, fingerprint ce602416 -> 119996bf.
// re-pinned by PBR-W2-BUNDLE-B (2026-12-07): 1,967 -> 1,971 keys, fingerprint 119996bf -> a248113b.
// re-pinned by DATAMOSH-CORE (2026-12-07): 1,971 -> 1,974 keys, fingerprint a248113b -> 246b101f.
// re-pinned by WC-KI9P2-SVGF (integration, 2026-12-08): 1,974 -> 1,975 keys, fingerprint 246b101f -> 05d46c33.
// re-pinned by SPLAT-S5-STREAM (landing integration, 2026-12-09): 1,978 -> 1,980 keys, fingerprint 8f2d78ce -> f47b4eee.
// re-pinned by NP2-TAA-T2 (landing integration, 2026-12-09): 1,981 -> 1,982 keys, fingerprint 328582f0 -> 5cc4d257.
// re-pinned by PBR-NEXT1-STAGE1 (landing integration, 2026-12-09): 1,982 -> 1,984 keys, fingerprint 5cc4d257 -> 025cac26.
// re-pinned by GS14-10M-RA (landing integration, 2026-12-09): 1,984 -> 1,985 keys, fingerprint 025cac26 -> 8b4550fd.
// re-pinned by BATCH3-U1-BLENDER-DYNAMIC-PAINT (landing integration, 2026-12-10): 1,985 -> 1,993 keys, fingerprint 8b4550fd -> 4d1e743b.
// re-pinned by BATCH3-U6-NEURAL-MATERIAL (landing integration, 2026-12-10): 1,993 -> 1,995 keys, fingerprint 4d1e743b -> 81625a54.
// re-pinned by E04-S1B (landing integration, 2026-12-11): 1,995 -> 1,998 keys, fingerprint 81625a54 -> 9fda9214.
// re-pinned by CGROUP-C7-SLEEPSPEED-KEY (landing integration, 2026-12-11): 1,998 -> 1,999 keys, fingerprint 9fda9214 -> 8d7f17df.
// re-pinned by PBR-EXPORT4 (landing integration, 2026-12-11): 1,999 -> 2,000 keys, fingerprint 8d7f17df -> dc2e93fd.
// re-pinned by CGROUP-C6-SPH-GRID-AUTO (landing integration, 2026-12-11): 2,000 -> 2,001 keys, fingerprint dc2e93fd -> d1471b2d.
// re-pinned by CAND43-SPEC-CORE (landing integration, 2026-12-13): 2,001 -> 2,002 keys, fingerprint d1471b2d -> 3c1ecf93.
    check('e invariance: the fingerprint record reads 1,899 keys / a6fb8b10 (GS-18-FLOOR added the opt-in floor key)',
      record.keyCount === 2074 && record.keyCount === record.keys.length // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-FOGGRID-G: 2,014 -> 2,015 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
      && record.fingerprint === 'bad6c4e54d02d923da729d7965a9bfaf0916494794147a72ee8fa8e45eb85bcf', // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): fingerprint b54ff74d… -> 4de1a3ee… // re-pinned by PBR-MESH-K (#229): fingerprint c9c92544… -> 6c9cb05e… // re-pinned by PBR-CAUSTICS-I (#231): fingerprint 6c9cb05e… -> 275c17f3… // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): fingerprint 275c17f3… -> 2b57cb2c… // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): fingerprint 2b57cb2c… -> c11ce0f6… // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): fingerprint c11ce0f6… -> abf5a1de… // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): fingerprint abf5a1de… -> 3de82e3a… // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): fingerprint 3de82e3a… -> e023dca5… // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): fingerprint 5379a084… -> ed919c1e… // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): fingerprint ed919c1e… -> bad6c4e5…
      `keyCount=${record.keyCount} fingerprint=${record.fingerprint}`);
  }

  // ── (f) the conservation drift shape ───────────────────
  {
    const state = (pos, vel) => ({
      positions: new Float32Array(pos.flatMap((p) => [...p, 0])),
      velocities: new Float32Array(vel.flatMap((v) => [...v, 0])),
    });
    // One particle in free fall under g = (0, -10, 0) from
    // rest at height 5: at t=0 KE 0 / U 50; at t=1 v=-10,
    // y=0: KE 50 / U 0. Total energy constant to the digit.
    const s0 = computeConservationTotals(state([[0, 5, 0]], [[0, 0, 0]]), { gravity: [0, -10, 0] });
    const s1 = computeConservationTotals(state([[0, 0, 0]], [[0, -10, 0]]), { gravity: [0, -10, 0] });
    const drift = analyzeConservationDrift([
      { time: 0, snapshot: s0 },
      { time: 1, snapshot: s1 },
    ]);
    const byId = Object.fromEntries(drift.entries.map((e) => [e.quantity, e]));
    check('f drift: the report covers the five registered quantities in order',
      drift.entries.map((e) => e.quantity).join(',') === listConservationQuantityIds().join(','));
    check('f drift: total energy is constant across the fall',
      byId['total-energy'].trend === 'constant' && approx(byId['total-energy'].absoluteChange, 0, 1e-12));
    check('f drift: kinetic energy increases, potential decreases',
      byId['kinetic-energy'].trend === 'increasing' && byId['potential-energy'].trend === 'decreasing');
  }
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(`layer1-wp12-phasec-wiring: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error(`${failures} FAILURES`); process.exit(1); }
console.log('ALL PASS');

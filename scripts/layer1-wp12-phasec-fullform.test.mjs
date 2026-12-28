#!/usr/bin/env node
// layer1-wp12-phasec-fullform.test.mjs — Layer 1 WP12,
// phase C (full form): the adaptive substep control applied
// under the opt-in key gpgpuLiquidAdaptiveEnabled
// (LAYER1_WP12_PHASEC_SCOPE.md §5, recovery note).
//
// The wiring under test:
//   - The key (bool, default false) is registered in the
//     CFL key's own shape (types / defaults / descriptions
//     / AI catalog / resolveLiquid) and resolves to
//     ResolvedLiquid.adaptiveEnabled.
//   - runLiquidSolveStep's plan determination composes
//     fixed → CFL → adaptive: while the key stands, the
//     settled base plan is handed to the pass's
//     LiquidAdaptiveSubstepController, which applies the
//     target stored by the previous frame's verdict. The
//     verdict judges the mean density error measured at
//     the frame's final substep (the minimal form's
//     reduction) against gpgpuLiquidErrorTolerance through
//     decideAdaptiveStep. No reject-and-restep exists in
//     the runner, so a rejection lands as the strongest
//     shrink on the next frame.
//   - Bounds: the applied count never drops below the
//     settled base plan's count (the fixed / CFL plan is
//     the floor — the substepMaxDt cap and the registered
//     CFL floor keep their meanings) and never exceeds
//     maxSubsteps.
//
// Pins:
// (a) key off ⇒ the derivation is the pre-full-form one,
//     frame for frame: a twin of the runner's plan
//     determination WITH the adaptive段 present but the
//     key off (and, separately, with the key on but every
//     measurement unjudgeable / NaN) agrees with the
//     legacy twin (fixed → CFL only) over seeded frame
//     sequences, with the CFL keys both off and on;
// (b) key on ⇒ a driven sequence grows / keeps / shrinks:
//     a 5×-tolerance error shrinks the next frame's count
//     upward, a deadband error keeps the raised count, a
//     small error grows it back down, and a zero error
//     grows at the factor cap but stops at the base plan
//     (the floor);
// (c) bounds: an extreme error clamps at maxSubsteps, a
//     capped base plan stays capped at maxSubsteps, and a
//     seeded sweep keeps count ≤ maxSubsteps, count ≥ the
//     legacy base count, and subDt ≤ substepMaxDt whenever
//     the count is below the cap;
// (d) CFL composition: with the CFL estimation standing
//     (its count reduced below the fixed plan), the
//     adaptive段 raises the count above the CFL count on
//     a large error and never below the CFL count on a
//     grow — the bounds of (c) hold throughout;
// (e) registration and wiring shape, textually: the key's
//     five registration sites, resolveLiquid's mapping,
//     planLiquidSubsteps' own text untouched (sha pin),
//     the pass's controller home + reset beside the CFL
//     controller's, the plan段's order (CFL before
//     adaptive) and guards in the passes file, the
//     measurement at the final substep after
//     evaluateDensity, and the fingerprint record
//     (1,714 keys at the isolated base; 1,760 in the product, the new key present).
//
// Run: node scripts/layer1-wp12-phasec-fullform.test.mjs

import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import {mkdtempSync,  readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'layer1-wp12-phasec-fullform-')), 'bundle.mjs');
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
      export {
        resolveLiquid, planLiquidSubsteps, planLiquidSubstepsCfl,
        LiquidCflSubstepController, LiquidAdaptiveSubstepController,
        LIQUID_SPACING_PER_SUPPORT,
      } from './lib/gpgpuLiquid.ts';
      export { decideAdaptiveStep, adaptiveStepParamsFromTolerance } from './lib/adaptiveStepControl.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const {
    resolveLiquid, planLiquidSubsteps, planLiquidSubstepsCfl,
    LiquidCflSubstepController, LiquidAdaptiveSubstepController,
    LIQUID_SPACING_PER_SUPPORT,
  } = m;

  const baseConfig = {
    gpgpuLiquidDensityIterations: 2,
    gpgpuLiquidDivergenceIterations: 2,
    gpgpuLiquidSubstepMaxDt: 0.002,
    gpgpuLiquidMaxSubsteps: 12,
    gpgpuLiquidErrorTolerance: 0.01,
    gpgpuLiquidCflEnabled: false,
    gpgpuLiquidCflNumber: 0.4,
    gpgpuLiquidCflMinSubsteps: 1,
    gpgpuLiquidAdaptiveEnabled: false,
  };

  // Twins of the runner's plan determination. The legacy
  // twin is the pre-full-form composition (fixed → CFL);
  // the full twin adds the adaptive段 exactly where
  // runLiquidSolveStep puts it, with the final-substep
  // measurement feeding the controller after the plan is
  // settled. vMax / error are the frame's measured inputs.
  const legacyPlan = (liquid, cflCtl, frame) => {
    let plan = planLiquidSubsteps(frame.dt, liquid);
    if (liquid.cflEnabled && plan.subDt > 0) {
      const pure = planLiquidSubstepsCfl(frame.dt, liquid, frame.vMax, LIQUID_SPACING_PER_SUPPORT * frame.radius);
      const count = cflCtl.observe(frame.dt, pure.dtCfl, pure.required, plan.count, liquid.cflMinSubsteps);
      if (count !== plan.count) {
        plan = { count, subDt: frame.dt / count, capped: plan.capped && count >= plan.count };
      }
    }
    return plan;
  };
  const fullPlan = (liquid, cflCtl, adpCtl, frame) => {
    let plan = legacyPlan(liquid, cflCtl, frame);
    if (liquid.adaptiveEnabled && plan.subDt > 0) {
      plan = adpCtl.apply(frame.dt, plan, liquid);
    }
    if (liquid.adaptiveEnabled && plan.subDt > 0) {
      adpCtl.observe(frame.error, plan.subDt, liquid);
    }
    return plan;
  };
  const samePlan = (a, b) => a.count === b.count && a.subDt === b.subDt && a.capped === b.capped;

  // Deterministic frame sequences (seeded LCG).
  const seededFrames = (n, seedInit) => {
    let seed = seedInit;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const frames = [];
    for (let i = 0; i < n; i += 1) {
      frames.push({
        dt: 0.004 + rnd() * 0.03,
        vMax: rnd() * 30,
        radius: 0.5,
        error: rnd() * 0.2,
      });
    }
    return frames;
  };

  // ── (a) key off ⇒ identical derivation ────────────────
  {
    const off = resolveLiquid(baseConfig);
    check('a resolve: the key off (and absent) resolves adaptiveEnabled false',
      off.adaptiveEnabled === false
      && resolveLiquid({ ...baseConfig, gpgpuLiquidAdaptiveEnabled: true }).adaptiveEnabled === true
      && resolveLiquid({ ...baseConfig, gpgpuLiquidAdaptiveEnabled: undefined }).adaptiveEnabled === false);

    for (const cfl of [false, true]) {
      const liquid = resolveLiquid({ ...baseConfig, gpgpuLiquidCflEnabled: cfl });
      const frames = seededFrames(60, cfl ? 0x2b992dd : 0x1234567);
      const legacyCtl = new LiquidCflSubstepController();
      const fullCflCtl = new LiquidCflSubstepController();
      const adpCtl = new LiquidAdaptiveSubstepController();
      let identical = true;
      let detail = '';
      for (let i = 0; i < frames.length; i += 1) {
        const a = legacyPlan(liquid, legacyCtl, frames[i]);
        const b = fullPlan(liquid, fullCflCtl, adpCtl, frames[i]);
        if (!samePlan(a, b)) { identical = false; detail = `frame ${i}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`; break; }
      }
      check(`a identity: key off, CFL ${cfl ? 'on' : 'off'} — the full twin matches the legacy twin for 60 frames`,
        identical, detail);
    }

    // Key on but every measurement unjudgeable (NaN): the
    // controller drops its pending target each frame, so
    // the derivation still matches the legacy twin.
    {
      const liquid = resolveLiquid({ ...baseConfig, gpgpuLiquidAdaptiveEnabled: true });
      const frames = seededFrames(30, 0x51ab3).map((f) => ({ ...f, error: Number.NaN }));
      const legacyCtl = new LiquidCflSubstepController();
      const fullCflCtl = new LiquidCflSubstepController();
      const adpCtl = new LiquidAdaptiveSubstepController();
      let identical = true;
      for (let i = 0; i < frames.length; i += 1) {
        if (!samePlan(legacyPlan(liquid, legacyCtl, frames[i]), fullPlan(liquid, fullCflCtl, adpCtl, frames[i]))) {
          identical = false; break;
        }
      }
      check('a identity: key on with NaN measurements — no adjustment is justified, derivation unchanged',
        identical && adpCtl.pending === null);
    }
  }

  // ── (b) key on ⇒ grow / keep / shrink ─────────────────
  {
    const liquid = resolveLiquid({ ...baseConfig, gpgpuLiquidAdaptiveEnabled: true });
    const adp = new LiquidAdaptiveSubstepController();
    const dt = 0.01;
    const frame = (error) => ({ dt, vMax: 0, radius: 0.5, error });

    // Frame 1: no pending target — the base plan stands.
    let plan = fullPlan(liquid, new LiquidCflSubstepController(), adp, frame(0.05));
    check('b shrink setup: frame 1 runs the base plan (5) and the 5x-tolerance error is rejected',
      plan.count === 5 && adp.current?.action === 'reject' && adp.current?.accepted === false,
      `count=${plan.count} action=${adp.current?.action}`);
    // Frame 2: the rejection's shrink factor (0.9 * 0.2^(1/3)
    // ≈ 0.526) lifts the count to ceil(0.01 / (0.002*0.526)).
    plan = fullPlan(liquid, new LiquidCflSubstepController(), adp, frame(0.009));
    check('b shrink: frame 2 count rises to 10 under the stored target',
      plan.count === 10 && approx(plan.subDt, 0.001, 1e-12), `count=${plan.count}`);
    check('b keep setup: the deadband error at the raised step keeps (factor exactly 1)',
      adp.current?.action === 'keep' && adp.current?.factor === 1, `action=${adp.current?.action}`);
    // Frame 3: the kept target holds the raised count.
    plan = fullPlan(liquid, new LiquidCflSubstepController(), adp, frame(0.001));
    check('b keep: frame 3 holds the raised count (10)',
      plan.count === 10, `count=${plan.count}`);
    check('b grow setup: the 0.1x-tolerance error grows (factor ≈ 1.939)',
      adp.current?.action === 'grow' && approx(adp.current?.factor ?? 0, 0.9 * Math.pow(10, 1 / 3), 1e-9),
      `action=${adp.current?.action} factor=${adp.current?.factor}`);
    // Frame 4: the grown target walks the count back down.
    plan = fullPlan(liquid, new LiquidCflSubstepController(), adp, frame(0));
    check('b grow: frame 4 count walks back down to 6',
      plan.count === 6, `count=${plan.count}`);
    check('b grow setup: a zero error grows at the factor cap (2)',
      adp.current?.action === 'grow' && adp.current?.factor === 2, `factor=${adp.current?.factor}`);
    // Frame 5: the capped grow would want 3 — the base
    // plan (5) is the floor and stops it.
    plan = fullPlan(liquid, new LiquidCflSubstepController(), adp, frame(0.01));
    check('b floor: frame 5 stops at the base plan (5), never below it',
      plan.count === 5, `count=${plan.count}`);
  }

  // ── (c) bounds ────────────────────────────────────────
  {
    const liquid = resolveLiquid({ ...baseConfig, gpgpuLiquidAdaptiveEnabled: true });
    const adp = new LiquidAdaptiveSubstepController();
    const dt = 0.01;
    adp.observe(1e6, 0.002, liquid);
    const extreme = adp.apply(dt, planLiquidSubsteps(dt, liquid), liquid);
    check('c ceiling: an extreme error clamps at maxSubsteps (12), subDt within the cap',
      extreme.count === 12 && extreme.subDt <= liquid.substepMaxDt && extreme.capped === false,
      `count=${extreme.count} subDt=${extreme.subDt}`);

    const cappedLiquid = resolveLiquid({ ...baseConfig, gpgpuLiquidAdaptiveEnabled: true });
    const cappedBase = planLiquidSubsteps(0.1, cappedLiquid);
    const adp2 = new LiquidAdaptiveSubstepController();
    adp2.observe(1e6, cappedBase.subDt, cappedLiquid);
    const cappedApplied = adp2.apply(0.1, cappedBase, cappedLiquid);
    check('c capped base: the fixed plan already at the cap stays at the cap, still flagged capped',
      cappedBase.count === 12 && cappedBase.capped === true
      && cappedApplied.count === 12 && cappedApplied.capped === true,
      `applied=${JSON.stringify(cappedApplied)}`);

    // Seeded sweep: the (c) invariants hold on every frame.
    const sweepLiquid = resolveLiquid({ ...baseConfig, gpgpuLiquidAdaptiveEnabled: true });
    const frames = seededFrames(120, 0x77c2a1);
    const legacyCtl = new LiquidCflSubstepController();
    const fullCflCtl = new LiquidCflSubstepController();
    const adp3 = new LiquidAdaptiveSubstepController();
    let holds = true;
    let detail = '';
    for (let i = 0; i < frames.length; i += 1) {
      const base = legacyPlan(sweepLiquid, legacyCtl, frames[i]);
      const applied = fullPlan(sweepLiquid, fullCflCtl, adp3, frames[i]);
      if (!(applied.count <= sweepLiquid.maxSubsteps
        && applied.count >= base.count
        && (applied.count === sweepLiquid.maxSubsteps || applied.subDt <= sweepLiquid.substepMaxDt + 1e-12))) {
        holds = false;
        detail = `frame ${i}: base=${JSON.stringify(base)} applied=${JSON.stringify(applied)}`;
        break;
      }
    }
    check('c sweep: 120 seeded frames keep count in [base, maxSubsteps] and subDt within the cap below the ceiling',
      holds, detail);
  }

  // ── (d) CFL composition ───────────────────────────────
  {
    const liquid = resolveLiquid({
      ...baseConfig,
      gpgpuLiquidCflEnabled: true,
      gpgpuLiquidAdaptiveEnabled: true,
    });
    const cflCtl = new LiquidCflSubstepController();
    const adp = new LiquidAdaptiveSubstepController();
    const dt = 0.01;
    // vMax 1.0 at spacing 0.2: dtCfl = 0.4*0.2/1.0 = 0.08,
    // required 1 — the CFL段 settles on a single substep.
    const frame = (error) => ({ dt, vMax: 1.0, radius: 0.5, error });

    let plan = fullPlan(liquid, cflCtl, adp, frame(0.05));
    check('d setup: frame 1 settles on the CFL count (1), the fixed plan (5) reduced away',
      plan.count === 1, `count=${plan.count}`);
    plan = fullPlan(liquid, cflCtl, adp, frame(0));
    check('d raise: a 5x-tolerance error raises the next frame above the CFL count (2), within bounds',
      plan.count === 2 && plan.count <= liquid.maxSubsteps && plan.subDt <= dt,
      `count=${plan.count}`);
    plan = fullPlan(liquid, cflCtl, adp, frame(0.01));
    check('d floor: a zero-error grow never drops below the CFL-settled count (1)',
      plan.count === 1, `count=${plan.count}`);
  }

  // ── (e) registration and wiring shape ─────────────────
  {
    const types = read('types/configGpgpu.ts');
    const defaults = read('lib/appStateDefaultGpgpu.ts');
    const descriptions = read('lib/parameterDescriptions.ts');
    const aiCatalog = read('lib/aiControlCatalog.ts');
    const liquidLib = read('lib/gpgpuLiquid.ts');
    const pass = read('components/gpgpuLiquidPass.ts');
    const passes = read('components/gpgpuSimulationPasses.ts');

    check('e registration: the key stands at the five CFL-shaped sites',
      types.includes('gpgpuLiquidAdaptiveEnabled: boolean;')
      && defaults.includes('gpgpuLiquidAdaptiveEnabled: false,')
      && descriptions.includes('gpgpuLiquidAdaptiveEnabled:')
      && aiCatalog.includes("['gpgpuLiquidAdaptiveEnabled',")
      && liquidLib.includes("'gpgpuLiquidCflMinSubsteps' | 'gpgpuLiquidAdaptiveEnabled'"));
    check('e registration: resolveLiquid maps the key to adaptiveEnabled',
      liquidLib.includes('adaptiveEnabled: !!config.gpgpuLiquidAdaptiveEnabled,'));
    const planStart = liquidLib.indexOf('export function planLiquidSubsteps');
    const planSlice = liquidLib.slice(planStart, liquidLib.indexOf('// ── CFL substep estimation'));
    check('e invariance: planLiquidSubsteps\' own text is untouched (sha pin)',
      sha256(planSlice) === 'a3959e9f8d83888d87869d58f4f7d944d04cdce4c7f6ef8877f6b2512cdf29a6',
      sha256(planSlice));
    check('e pass: the adaptive controller stands beside the CFL controller and resets with it',
      pass.includes('readonly adaptiveController = new LiquidAdaptiveSubstepController();')
      && pass.includes('this.cflController.reset();')
      && pass.includes('this.adaptiveController.reset();'));
    const cflIdx = passes.indexOf('liquidPass.cflController.observe');
    const applyIdx = passes.indexOf('liquidPass.adaptiveController.apply');
    check('e wiring: the adaptive段 runs after the CFL段, guarded by the opt-in key',
      cflIdx > -1 && applyIdx > cflIdx
      && passes.includes('if (liquid.adaptiveEnabled && plan.subDt > 0) {\n    plan = liquidPass.adaptiveController.apply(dt, plan, liquid);'));
    const evalIdx = passes.indexOf('liquidPass.evaluateDensity(gl, {');
    const observeIdx = passes.indexOf('liquidPass.adaptiveController.observe');
    check('e wiring: the measurement feeds the controller at the final substep, after evaluateDensity',
      evalIdx > -1 && observeIdx > evalIdx
      && passes.includes('if (liquid.adaptiveEnabled && s === plan.count - 1) {')
      && passes.includes('const densityError = liquidPass.measureMeanDensityError(gl, restDensity);'));
    const record = JSON.parse(read('scripts/validate-keys.fingerprint.json'));
    // Pin updated 2026-11-30 (product integration): 1,759 -> 1,760
    // keys, fingerprint 864159b4 -> b9cf2a08 (isolated tree read
    // 1,714 keys / 00a3f49f at its own base).
    // Pin updated 2026-11-30 (phase C re-integration): merged onto
    // the product state carrying the liquid sort-reuse key;
    // 1,760 -> 1,761 keys, fingerprint b9cf2a08 -> 16b0dc5f.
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
    check('e record: the fingerprint record reads 1,898 keys including the new key',
      record.keyCount === 2074 && record.keyCount === record.keys.length // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-FOGGRID-G: 2,014 -> 2,015 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
      && record.keys.includes('gpgpuLiquidAdaptiveEnabled')
      && record.fingerprint === 'bad6c4e54d02d923da729d7965a9bfaf0916494794147a72ee8fa8e45eb85bcf', // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): fingerprint b54ff74d… -> 4de1a3ee… // re-pinned by PBR-MESH-K (#229): fingerprint c9c92544… -> 6c9cb05e… // re-pinned by PBR-CAUSTICS-I (#231): fingerprint 6c9cb05e… -> 275c17f3… // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): fingerprint 275c17f3… -> 2b57cb2c… // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): fingerprint 2b57cb2c… -> c11ce0f6… // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): fingerprint c11ce0f6… -> abf5a1de… // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): fingerprint abf5a1de… -> 3de82e3a… // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): fingerprint 3de82e3a… -> e023dca5… // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): fingerprint 5379a084… -> ed919c1e… // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): fingerprint ed919c1e… -> bad6c4e5…
      `keyCount=${record.keyCount} fingerprint=${record.fingerprint}`);
  }

  console.log(`\nlayer1-wp12-phasec-fullform: ${checks - failures}/${checks} checks passed`);
  if (failures > 0) {
    console.log('FAILURES PRESENT');
    process.exit(1);
  }
  console.log('ALL PASS');
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}

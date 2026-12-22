// Dedicated tests for #463 (D233): the PBF-only wiring.
// The defect: with gpgpuPbfDensityEnabled on and the grains
// pile off, the shared lambda target was never allocated
// (its only allocation condition was the pile plan), the
// cell-sort pool did not stand for PBF either, and the PBF
// block's guard failed with no else, no log and no
// diagnostic — the density pass was skipped silently and
// the Compliance slider did nothing.
//
// These tests pin, in order:
//   1. the enable predicate is the plan's single definition
//      (the runtime's allocation conditions read the same
//      predicate the plan resolves from);
//   2. the plan itself is unchanged for every configuration
//      (it never depended on the grains/pile keys);
//   3. the guard diagnosis names exactly the missing
//      prerequisites, and an inactive plan is never
//      reported as blocked;
//   4. the diag state records run / blocked frames and the
//      last missing set;
//   5. the source wiring: both allocation conditions in
//      useGpgpuRuntime carry the PBF term, the pile-start
//      snapshot stays pile-only, the runner's guard is the
//      pre-#463 guard verbatim with a recording else-branch,
//      and the diag hook exposes the state.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(join(root, 'package.json'));
const esbuild = req('esbuild');

async function bundle(rel) {
  const out = await esbuild.build({
    entryPoints: [join(root, rel)],
    bundle: true, format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const PBF = await bundle('lib/gpgpuPbfDensity.ts');
const DIAG = await bundle('lib/pbfDensityPassDiag.ts');
const { resolvePbfDensityPlan, pbfDensityEnabled, missingPbfDensityPrerequisites } = PBF;
const { notePbfDensityPassRun, notePbfDensityPassBlocked, getPbfDensityPassDiagState, resetPbfDensityPassDiag } = DIAG;

let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failures++;
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 1. The enable predicate is the plan's `active`, for every
// key combination (this is what lets the runtime's
// allocation conditions and the runner's plan agree by
// construction rather than by parallel re-derivation).
{
  const configs = [
    {},
    { gpgpuPbfDensityEnabled: false },
    { gpgpuPbfDensityEnabled: true },
    { gpgpuPbfDensityEnabled: true, gpgpuPbfDensityCompliance: 0.5 },
    { gpgpuGrainsEnabled: true, gpgpuGrainsPileEnabled: true },
    { gpgpuGrainsEnabled: true, gpgpuGrainsPileEnabled: false, gpgpuPbfDensityEnabled: true },
  ];
  check('predicate matches plan.active on all key combinations',
    configs.every((c) => pbfDensityEnabled(c) === resolvePbfDensityPlan(c, 2).active));
  check('predicate is false by default', pbfDensityEnabled({}) === false);
  check('predicate is true only on the enable key', pbfDensityEnabled({ gpgpuPbfDensityEnabled: true }) === true);
}

// 2. The plan is byte-identical to its pre-#463 resolution:
// it never read the grains/pile keys, and its fields are
// pinned for the representative configurations.
{
  const bare = resolvePbfDensityPlan({ gpgpuPbfDensityEnabled: true, gpgpuPbfDensityCompliance: 0.25 }, 2);
  const withGrains = resolvePbfDensityPlan({
    gpgpuPbfDensityEnabled: true, gpgpuPbfDensityCompliance: 0.25,
    gpgpuGrainsEnabled: true, gpgpuGrainsPileEnabled: true,
  }, 2);
  check('plan does not depend on the grains/pile keys', eq(bare, withGrains));
  const off = resolvePbfDensityPlan({}, 2);
  check('default plan is inactive with the pinned fields',
    off.active === false && off.h === 2 && off.alpha === 0 && off.relaxation === 0.5 && off.sCorrK === 0.001);
  check('enabled plan carries the clamped alpha', bare.active === true && bare.alpha === 0.25 && bare.h === 2);
}

// 3. Guard diagnosis: an inactive plan is never blocked;
// an active plan names exactly the missing prerequisites,
// in guard order.
{
  const on = resolvePbfDensityPlan({ gpgpuPbfDensityEnabled: true }, 2);
  const off = resolvePbfDensityPlan({}, 2);
  const all = { lambdaMaterial: true, deltaMaterial: true, lambdaTarget: true, spareTarget: true, blitMaterial: true };
  const none = { lambdaMaterial: false, deltaMaterial: false, lambdaTarget: false, spareTarget: false, blitMaterial: false };
  check('inactive plan reports no missing prerequisites', eq(missingPbfDensityPrerequisites(off, none), []));
  check('active plan with every prerequisite reports []', eq(missingPbfDensityPrerequisites(on, all), []));
  check('active plan with nothing supplied names all five in guard order',
    eq(missingPbfDensityPrerequisites(on, none),
      ['pbfDensityLambdaMat', 'pbfDensityDeltaMat', 'grainsLambdaRT', 'grainsPileSpareRT', 'blitMat']));
  check('the D233 case names only the lambda target',
    eq(missingPbfDensityPrerequisites(on, { ...all, lambdaTarget: false }), ['grainsLambdaRT']));
  check('a missing material is named on its own',
    eq(missingPbfDensityPrerequisites(on, { ...all, deltaMaterial: false }), ['pbfDensityDeltaMat']));
}

// 4. Diag state: counters and the last missing set.
{
  resetPbfDensityPassDiag();
  const s0 = getPbfDensityPassDiagState();
  check('diag state starts empty', s0.activeFrames === 0 && s0.runFrames === 0 && s0.blockedFrames === 0 && eq(s0.lastMissing, []));
  notePbfDensityPassRun();
  notePbfDensityPassRun();
  notePbfDensityPassBlocked(['grainsLambdaRT']);
  const s1 = getPbfDensityPassDiagState();
  check('diag state counts active / run / blocked frames',
    s1.activeFrames === 3 && s1.runFrames === 2 && s1.blockedFrames === 1);
  check('diag state keeps the last missing set', eq(s1.lastMissing, ['grainsLambdaRT']));
  s1.lastMissing.push('tampered');
  check('the returned state is a copy', eq(getPbfDensityPassDiagState().lastMissing, ['grainsLambdaRT']));
  notePbfDensityPassRun();
  check('a later run does not clear the last missing set',
    eq(getPbfDensityPassDiagState().lastMissing, ['grainsLambdaRT']));
  resetPbfDensityPassDiag();
  check('reset clears the diag state', getPbfDensityPassDiagState().blockedFrames === 0);
}

// 5. Source wiring.
{
  const runtime = readFileSync(join(root, 'components/useGpgpuRuntime.ts'), 'utf8');
  check('runtime reads the shared enable predicate', runtime.includes("import { pbfDensityEnabled } from '../lib/gpgpuPbfDensity';"));
  check('runtime defines pbfDensityOn from the predicate', runtime.includes('const pbfDensityOn = pbfDensityEnabled(config);'));
  check('cell-sort allocation condition carries the PBF term',
    runtime.includes('const grainsCellOn = resolveGrainsCellSortActive(config, getMaxTextureImageUnits()) || grainsPileOn || liquidOn || pbfDensityOn;'));
  check('lambda allocation condition is pile-or-PBF', runtime.includes('const grainsLambdaOn = grainsPileOn || pbfDensityOn;'));
  check('lambda effect early-returns on the widened condition', runtime.includes('if (!grainsLambdaOn) return;'));
  check('the old pile-only early return is gone', !runtime.includes('if (!grainsPileOn) return;'));
  check('pile-start snapshot stays pile-only',
    runtime.includes("if (grainsPileOn) {\n      grainsPileBaseRTRef.current = makeRT(texSize);"));
  check('lambda effect deps carry both conditions', runtime.includes('}, [gl, texSize, grainsPileOn, grainsLambdaOn]);'));

  const passes = readFileSync(join(root, 'components/gpgpuSimulationPasses.ts'), 'utf8');
  check('the PBF guard is the pre-#463 guard verbatim',
    passes.includes('if (pbfPlan.active && args.pbfDensityLambdaMat && args.pbfDensityDeltaMat && args.grainsLambdaRT && args.grainsPileSpareRT && args.blitMat) {'));
  check('a run is recorded inside the guard', passes.includes('notePbfDensityPassRun();'));
  check('a blocked frame is recorded with its diagnosis',
    passes.includes('notePbfDensityPassBlocked(missingPbfDensityPrerequisites(pbfPlan, {'));
  check('the blocked branch is an else-if on the active plan', passes.includes('} else if (pbfPlan.active) {'));

  const scene = readFileSync(join(root, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  check('the diag hook exposes the PBF pass state',
    scene.includes('capturePbfDensityPassStats: () => getPbfDensityPassDiagState(),'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

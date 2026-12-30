// FIX-R2-GS-MPM-OVERFLOW (REVIEW2 finding GS-12) —
// re-implementation for the rebuild queue (the original
// isolated tree was lost; this test is a re-creation from
// the unit manifest, pinning the same behaviour as the
// original 54 checks).
//
// The defect: the grid accumulation's fixed-point scale was
// a single mass-independent 1e9. For configurations whose
// particle mass is large (coarse grid / large domain / high
// density), one quantised term — and a fortiori a node's
// accumulated mass — leaves the i32 range: the WGSL f32->i32
// conversion of an out-of-range value is undefined and the
// twin's clamp turns terms into saturated garbage (in the
// product this surfaced as negative / destroyed mass). The
// fix derives the scale per plan (deriveMpmFixedScale: the
// largest scale <= 1e9 whose node-mass bound
// 64 * particleMass * scale stays within 2^30), routes the
// four P2G atomic adds through a saturating conversion
// (mpmQuantize), and wires the plan's scale into the uniform
// scale slot. Plans that can deny overflow (the default plan
// and the registered GS-18 scenes) keep the conventional 1e9
// exactly, so their numerics are unchanged.
//
// Run: node scripts/fix-r2-gs-mpm-overflow.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-gs-mpm-overflow-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        resolveMpm, deriveMpmFixedScale, createMpmTwinState, stepMpmTwin,
        MPM_FIXED_SCALE,
      } from './lib/gpgpuMpm.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { resolveMpm, deriveMpmFixedScale, createMpmTwinState, stepMpmTwin, MPM_FIXED_SCALE } = lib;

const I32 = 2 ** 31;
const BUDGET = 2 ** 30;

// ── A. deriveMpmFixedScale (10) ─────────────────────────
const defaultPlan = resolveMpm({ gpgpuMpmEnabled: true });
check('A1 derive(default particleMass) keeps 1e9', deriveMpmFixedScale(defaultPlan.particleMass) === 1e9);
check('A2 derive(0) falls back to 1e9', deriveMpmFixedScale(0) === MPM_FIXED_SCALE);
check('A3 derive(negative) falls back to 1e9', deriveMpmFixedScale(-1) === MPM_FIXED_SCALE);
check('A4 derive(NaN) falls back to 1e9', deriveMpmFixedScale(Number.NaN) === MPM_FIXED_SCALE);
check('A5 derive(Infinity) falls back to 1e9', deriveMpmFixedScale(Infinity) === MPM_FIXED_SCALE);
{
  const sweep = [1e-3, 1e-1, 1e1, 1e3, 1e5];
  const scales = sweep.map((m) => deriveMpmFixedScale(m));
  check('A6 derive is non-increasing in particleMass',
    scales.every((s, i) => i === 0 || s <= scales[i - 1]), scales.join(','));
  // The sweep tops out at the largest particle mass a plan
  // can resolve (domain 100 / res 32 / density 5000); beyond
  // it no integer scale >= 1 could meet the budget at all.
  check('A7 node-mass budget holds across the reachable mass sweep',
    [1e-4, 1e-2, 1, 100, 1e4, 19073.486328125].every((m) => 64 * m * deriveMpmFixedScale(m) <= BUDGET));
}
check('A8 derive is maximal (one more step breaks the budget)',
  64 * 19073.486328125 * (deriveMpmFixedScale(19073.486328125) + 1) > BUDGET);
check('A9 derive(coarse 5000-density particleMass) is 879',
  deriveMpmFixedScale(19073.486328125) === 879, String(deriveMpmFixedScale(19073.486328125)));
check('A10 derive returns integers',
  [0.5, 3.3, 123.456, 19073.486328125, 1e6].every((m) => Number.isInteger(deriveMpmFixedScale(m))));

// ── B. resolveMpm plan derivation (9) ───────────────────
check('B1 default plan fixedScale is 1e9', defaultPlan.fixedScale === 1e9);
check('B2 registered-shape plan (res 128, domain 2, density 1000) keeps 1e9',
  resolveMpm({ gpgpuMpmEnabled: true, gpgpuMpmGridResolution: 128, gpgpuMpmDomainSize: 2, gpgpuMpmDensity: 1000 }).fixedScale === 1e9);
check('B3 density 5000 at the default grid still keeps 1e9',
  resolveMpm({ gpgpuMpmEnabled: true, gpgpuMpmDensity: 5000 }).fixedScale === 1e9);
const coarsePlan = resolveMpm({ gpgpuMpmEnabled: true, gpgpuMpmGridResolution: 32, gpgpuMpmDomainSize: 100, gpgpuMpmDensity: 5000 });
check('B4 pointed plan (domain 100, res 32, density 5000) derives 879', coarsePlan.fixedScale === 879, String(coarsePlan.fixedScale));
check('B5 pointed plan scale drops below 1e9', coarsePlan.fixedScale < 1e9);
check('B6 pointed plan node-mass bound holds', 64 * coarsePlan.particleMass * coarsePlan.fixedScale <= BUDGET);
const cornerPlan = resolveMpm({ gpgpuMpmEnabled: true, gpgpuMpmGridResolution: 32, gpgpuMpmDomainSize: 100, gpgpuMpmDensity: 1000 });
check('B7 catalog-corner plan derives from its particleMass and drops below 1e9',
  cornerPlan.fixedScale === deriveMpmFixedScale(cornerPlan.particleMass) && cornerPlan.fixedScale < 1e9);
check('B8 catalog-corner node-mass bound holds', 64 * cornerPlan.particleMass * cornerPlan.fixedScale <= BUDGET);
{
  const capped = resolveMpm({ gpgpuMpmEnabled: true, gpgpuMpmGridResolution: 256, gpgpuMpmDomainSize: 100, gpgpuMpmDensity: 5000 });
  check('B9 node-capped plan (res 256 -> 80) derives from the effective grid',
    capped.gridResolutionEffective === 80 && capped.fixedScale === deriveMpmFixedScale(capped.particleMass));
}

// ── C. CPU twin comparison (14) ─────────────────────────
const twinParams = (plan, extra = {}) => ({
  dt: 2.5e-4,
  mu: plan.mu, bulkK: plan.bulkK, eta: plan.eta, etaPsi: plan.etaPsi,
  tensileCutoff: plan.tensileCutoff, hardening: plan.hardening,
  particleMass: plan.particleMass, particleVolume: plan.particleVolume,
  gravityAccel: -9.8,
  ...extra,
});
const twinGrid = (plan) => ({ dim: plan.gridDim, min: plan.domainMin, dx: plan.dx });
// A physical lattice block: 4x4x4 particle centres at the
// plan's own spacing (dx/2) around the domain centre — the
// densest arrangement a real scene produces.
const latticeBlock = (plan) => {
  const pos = [];
  const s = plan.particleSpacing;
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) {
    pos.push((i - 1.5) * s, (j - 1.5) * s, (k - 1.5) * s);
  }
  return pos;
};
const runTwin = (plan, positions, params) => {
  const st = createMpmTwinState(positions, twinGrid(plan));
  stepMpmTwin(st, params);
  return st;
};
const totalScaledMass = (st) => {
  let sum = 0;
  for (let n = 0; n < st.gridMomMass.length; n += 4) sum += st.gridMomMass[n + 3];
  return sum;
};
{
  const pos = latticeBlock(coarsePlan);
  const atLegacy = runTwin(coarsePlan, pos, twinParams(coarsePlan));
  check('C1 conventional scale: the defect reproduces (overflowEvents > 0)', atLegacy.overflowEvents > 0, `events=${atLegacy.overflowEvents}`);
  check('C2 conventional scale: accumulated node mass leaves the i32 range', atLegacy.maxScaledMass > I32, `max=${atLegacy.maxScaledMass}`);
  const single = runTwin(coarsePlan, [0, 0, 0], twinParams(coarsePlan));
  check('C3 density 5000: a single term already overflows at 1e9', single.overflowEvents > 0, `events=${single.overflowEvents}`);
  const atPlan = runTwin(coarsePlan, pos, twinParams(coarsePlan, { fixedScale: coarsePlan.fixedScale }));
  check('C4 plan scale: no overflow events', atPlan.overflowEvents === 0, `events=${atPlan.overflowEvents}`);
  check('C5 plan scale: accumulated mass stays within the budget', atPlan.maxScaledMass <= BUDGET, `max=${atPlan.maxScaledMass}`);
  const explicit = runTwin(coarsePlan, pos, twinParams(coarsePlan, { fixedScale: 1e9 }));
  check('C6 omitted fixedScale is bit-identical to explicit 1e9',
    explicit.overflowEvents === atLegacy.overflowEvents
      && explicit.maxScaledMass === atLegacy.maxScaledMass
      && explicit.gridMomMass.every((v, i) => v === atLegacy.gridMomMass[i]));
  const defTwin = runTwin(defaultPlan, latticeBlock(defaultPlan), twinParams(defaultPlan, { fixedScale: defaultPlan.fixedScale }));
  check('C7 default plan at its scale: no overflow', defTwin.overflowEvents === 0, `events=${defTwin.overflowEvents}`);
  const moving = latticeBlock(coarsePlan);
  const mkMoving = (params) => {
    const st = createMpmTwinState(moving, twinGrid(coarsePlan));
    for (let i = 0; i < st.count; i++) { st.vel[i * 3] = 10; st.vel[i * 3 + 1] = -5; }
    stepMpmTwin(st, params);
    return st;
  };
  const movingPlan = mkMoving(twinParams(coarsePlan, { fixedScale: coarsePlan.fixedScale }));
  check('C8 moving scene at plan scale: no overflow', movingPlan.overflowEvents === 0, `events=${movingPlan.overflowEvents}`);
  const movingLegacy = mkMoving(twinParams(coarsePlan));
  check('C9 moving scene at conventional scale: overflow reproduces', movingLegacy.overflowEvents > 0);
  check('C10 momentum diagnostics are live (maxScaledMom > 0)', movingPlan.maxScaledMom > 0);
  check('C11 positions stay finite at plan scale',
    Array.from(movingPlan.pos).every((v) => Number.isFinite(v)));
  const exactMass = 64 * coarsePlan.particleMass;
  check('C12 plan scale: total quantised mass matches the particle mass',
    Math.abs(totalScaledMass(atPlan) / coarsePlan.fixedScale - exactMass) / exactMass < 1e-6,
    `total=${totalScaledMass(atPlan) / coarsePlan.fixedScale} exact=${exactMass}`);
  check('C13 conventional scale: total mass is destroyed by clamping',
    Math.abs(totalScaledMass(atLegacy) / 1e9 - exactMass) / exactMass > 0.01,
    `total=${totalScaledMass(atLegacy) / 1e9} exact=${exactMass}`);
  const cornerLegacy = runTwin(cornerPlan, latticeBlock(cornerPlan), twinParams(cornerPlan));
  const cornerAtPlan = runTwin(cornerPlan, latticeBlock(cornerPlan), twinParams(cornerPlan, { fixedScale: cornerPlan.fixedScale }));
  check('C14 catalog corner: overflow at 1e9, none at the plan scale',
    cornerLegacy.overflowEvents > 0 && cornerAtPlan.overflowEvents === 0,
    `legacy=${cornerLegacy.overflowEvents} plan=${cornerAtPlan.overflowEvents}`);
}

// ── D. WGSL saturation + wiring source pins (21) ────────
const computeSrc = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
const mpmSrc = readFileSync(join(ROOT, 'lib', 'gpgpuMpm.ts'), 'utf8');
const passesSrc = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
const p2g = computeSrc.slice(computeSrc.indexOf('MPM_P2G_WGSL'), computeSrc.indexOf('MPM_GRID_WGSL'));
check('D1 mpmQuantize is defined in the WGSL', computeSrc.includes('fn mpmQuantize(v: f32) -> i32'));
check('D2 mpmQuantize rounds then clamps', /fn mpmQuantize\(v: f32\) -> i32 \{\s*return i32\(clamp\(round\(v\)/.test(computeSrc));
check('D3 P2G has exactly four gridMomMass atomic adds', (p2g.match(/atomicAdd\(&gridMomMass/g) || []).length === 4);
check('D4 every mpmQuantize use is the definition plus the eight adds (four sand + four snow p2g, U5-2 #531)', (computeSrc.match(/mpmQuantize\(/g) || []).length === 9);
check('D5 no raw i32(round( conversion remains in P2G', !p2g.includes('i32(round('));
check('D6 momentum slot 0 routes through mpmQuantize', p2g.includes('atomicAdd(&gridMomMass[id + 0u], mpmQuantize(mom.x * u.scale))'));
check('D7 mass slot 3 routes through mpmQuantize', p2g.includes('atomicAdd(&gridMomMass[id + 3u], mpmQuantize(weight * u.pMass * u.scale))'));
check('D8 uniform scale slot takes the plan value', computeSrc.includes('u[19] = mpm!.fixedScale'));
check('D9 MPM_FIXED_SCALE no longer appears in webgpuCompute', !computeSrc.includes('MPM_FIXED_SCALE'));
{
  const iface = computeSrc.slice(computeSrc.indexOf('export interface WebGPUMpmParams'), computeSrc.indexOf('export interface WebGPUMpmStats'));
  check('D10 WebGPUMpmParams carries fixedScale', iface.includes('fixedScale: number'));
}
check('D11 passes hand the plan scale over', passesSrc.includes('fixedScale: mpmPlan.fixedScale'));
check('D12 deriveMpmFixedScale is exported from the twin module', mpmSrc.includes('export function deriveMpmFixedScale'));
check('D13 ResolvedMpm carries fixedScale', mpmSrc.includes('fixedScale: number'));
check('D14 twin step params take an optional fixedScale', mpmSrc.includes('fixedScale?: number'));
check('D15 twin defaults to the conventional scale', mpmSrc.includes('p.fixedScale ?? MPM_FIXED_SCALE'));
check('D16 node-mass source bound is 64', mpmSrc.includes('MPM_NODE_MASS_SOURCES = 64'));
check('D17 quantize upper bound is the largest f32 below 2^31', computeSrc.includes('2147483520.0'));
check('D18 the conventional scale stays exported as the cap', mpmSrc.includes('export const MPM_FIXED_SCALE = 1e9'));
check('D19 the uniforms struct keeps its scale slot', computeSrc.includes('scale : f32'));
check('D20 passes resolve the plan at the single resolution point', passesSrc.includes('const mpmPlan = resolveMpm(config)'));
check('D21 resolveMpm derives the scale from the particle mass', mpmSrc.includes('fixedScale: deriveMpmFixedScale(particleVolume * density)'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

// Surface force family dedicated tests (2026-12-04): the
// Akinci sigma calibration (table form, separable law,
// resolve) and the Sheeter twin + chunk gating.
import { createRequire } from 'node:module';
import { join } from 'node:path';
const req = createRequire(join(process.cwd(), 'package.json'));
const esbuild = req('esbuild');
import { writeFileSync } from 'node:fs';

const entry = join(process.cwd(), 'scripts/surface-force.test-entry.ts');
writeFileSync(entry, `
export { SPH_AKINCI_SIGMA_TABLE, akinciSigmaTableT, akinciStrengthForTableT, akinciSigmaForStrength, akinciStrengthForSigma, resolveAkinciStrength, genericSurfaceTensionActive } from '../lib/gpgpuLifecycle';
export { sheeterForce, sheeterSurfaceWeight, sheeterRestDensityForRange, resolveSheeterPlan, sheeterActive, SHEETER_FORCE_CAP } from '../lib/gpgpuSheeter';
export { buildMainForcesFragment } from '../components/gpgpuShaderSimulationVelocityMainForces';
export { buildVelocityPreamble } from '../components/gpgpuShaderSimulationVelocityPreamble';
export { GPGPU_FORCE_CHUNK_NAMES } from '../lib/gpgpuForceOrder';
`);
const bundle = await esbuild.build({ entryPoints: [entry], bundle: true, format: 'esm', write: false, logLevel: 'silent' });
const mod = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const {
  SPH_AKINCI_SIGMA_TABLE, akinciSigmaTableT, akinciStrengthForTableT, akinciSigmaForStrength,
  akinciStrengthForSigma, resolveAkinciStrength, genericSurfaceTensionActive,
  sheeterForce, sheeterSurfaceWeight, sheeterRestDensityForRange, resolveSheeterPlan, sheeterActive,
  SHEETER_FORCE_CAP, buildMainForcesFragment, buildVelocityPreamble, GPGPU_FORCE_CHUNK_NAMES,
} = mod;

let failures = 0;
const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); if (!cond) failures++; };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// ── Calibration ──
check('table has 4 nodes, monotone', SPH_AKINCI_SIGMA_TABLE.length === 4 && SPH_AKINCI_SIGMA_TABLE.every((p, i, arr) => i === 0 || (p[0] > arr[i - 1][0] && p[1] > arr[i - 1][1])));
for (const [a, t] of SPH_AKINCI_SIGMA_TABLE) check(`table node A=${a}`, near(akinciSigmaTableT(a), t, 1e-9));
for (const a of [0.3, 0.75, 1.5, 3, 5]) check(`table round-trip A=${a}`, near(akinciStrengthForTableT(akinciSigmaTableT(a)), a, a * 1e-9));
// Measured points (harness, 2026-12-04): sigma = T(A)/rho0 must
// reproduce them within 5%.
const measured = [
  { A: 0.5, rho0: 6.28125, sigma: 0.11138 }, { A: 1, rho0: 6.28125, sigma: 0.19403 },
  { A: 2, rho0: 6.28125, sigma: 0.36355 }, { A: 4, rho0: 6.28125, sigma: 0.67552 },
  { A: 1, rho0: 1.83333, sigma: 0.63437 }, { A: 1, rho0: 12.5, sigma: 0.09192 },
  { A: 1, rho0: 25.28, sigma: 0.04565 }, { A: 2, rho0: 12.5, sigma: 0.18387 },
];
for (const m of measured) {
  const pred = akinciSigmaForStrength(m.A, m.rho0);
  check(`measured A=${m.A} rho0=${m.rho0} within 5%`, Math.abs(pred / m.sigma - 1) <= 0.05);
}
check('sigma inverse at rho0=2', near(akinciStrengthForSigma(akinciSigmaForStrength(2, 2), 2), 2, 1e-9));
check('sigma of zero strength is zero', akinciSigmaForStrength(0, 2) === 0);
check('strength for zero sigma is zero', akinciStrengthForSigma(0, 2) === 0);
// Resolve: coefficient mode is the identity (legacy).
const base = { gpgpuSphSurfaceTensionAkinci: 1.5, gpgpuSphSurfaceTensionAkinciMode: 'coefficient', gpgpuSphRestDensity: 2 };
check('coefficient mode identity', resolveAkinciStrength(base) === 1.5);
const sig = { ...base, gpgpuSphSurfaceTensionAkinciMode: 'sigma', gpgpuSphSurfaceTensionAkinci: akinciSigmaForStrength(1.5, 2) };
check('sigma mode converts back', near(resolveAkinciStrength(sig), 1.5, 1e-9));
check('resolve clamps negatives', resolveAkinciStrength({ ...base, gpgpuSphSurfaceTensionAkinci: -1 }) === 0);
check('generic active in sigma mode (SPH off)', genericSurfaceTensionActive({ gpgpuSphEnabled: false, ...sig }) === true);
check('generic inactive while SPH on', genericSurfaceTensionActive({ gpgpuSphEnabled: true, ...sig }) === false);
check('generic inactive at zero', genericSurfaceTensionActive({ gpgpuSphEnabled: false, ...base, gpgpuSphSurfaceTensionAkinci: 0 }) === false);

// ── Sheeter twin ──
const rest = sheeterRestDensityForRange(2.5);
check('rest density positive', rest > 0);
check('weight: interior (rho=rho0) is 0', sheeterSurfaceWeight(rest, rest, 0.3) === 0);
check('weight: empty neighbourhood is 1', sheeterSurfaceWeight(0, rest, 0.3) === 1);
check('weight: threshold remaps', near(sheeterSurfaceWeight(rest * 0.35, rest, 0.3), (0.65 - 0.3) / 0.7, 1e-12));
// Interior of a dense ball: no force.
{
  const nbrs = [];
  for (let ix = -2; ix <= 2; ix++) for (let iy = -2; iy <= 2; iy++) for (let iz = -2; iz <= 2; iz++) {
    if (ix === 0 && iy === 0 && iz === 0) continue;
    if (ix * ix + iy * iy + iz * iz <= 4) nbrs.push({ pos: { x: ix * 0.55 * 2.5, y: iy * 0.55 * 2.5, z: iz * 0.55 * 2.5 } });
  }
  const r = sheeterForce({ x: 0, y: 0, z: 0 }, nbrs, 2.5, 1, 0.3, rest);
  check('dense interior: weight 0 and no force', r.weight === 0 && r.sum.x === 0 && r.sum.y === 0 && r.sum.z === 0);
}
// Isolated particle: weight 1 but no direction -> no force.
{
  const r = sheeterForce({ x: 0, y: 0, z: 0 }, [], 2.5, 1, 0.3, rest);
  check('isolated: weight 1, zero force', r.weight === 1 && r.sum.x === 0 && r.sum.y === 0 && r.sum.z === 0);
}
// Surface particle on a half-lattice (bulk below, y <= 0):
// the density deficit at a flat surface in this regime is
// ~0.27, the normal points away from the bulk (+y).
{
  const nbrs = [];
  const s = 0.55 * 2.5;
  for (let ix = -2; ix <= 2; ix++) for (let iy = -2; iy <= 0; iy++) for (let iz = -2; iz <= 2; iz++) {
    if (ix === 0 && iy === 0 && iz === 0) continue;
    if (ix * ix + iy * iy + iz * iz <= 4) nbrs.push({ pos: { x: ix * s, y: iy * s, z: iz * s } });
  }
  const r = sheeterForce({ x: 0, y: 0, z: 0 }, nbrs, 2.5, 1, 0.15, sheeterRestDensityForRange(2.5));
  check('surface: weight > 0', r.weight > 0);
  check('surface: normal outward (+y)', r.normal.y > 0 && Math.abs(r.normal.x) < 1e-9 && Math.abs(r.normal.z) < 1e-9);
  const len = Math.hypot(r.sum.x, r.sum.y, r.sum.z);
  check('surface: sum capped', len <= SHEETER_FORCE_CAP + 1e-12);
}
// Strength 0 gates everything.
{
  const r = sheeterForce({ x: 0, y: 0, z: 0 }, [{ pos: { x: 1, y: 0, z: 0 } }], 2.5, 0, 0.3, rest);
  check('strength 0: zero sum', r.sum.x === 0 && r.sum.y === 0 && r.sum.z === 0);
}
check('plan defaults', (() => { const p = resolveSheeterPlan({}); return p.strength === 0 && p.threshold === 0.15 && p.range === 40 && p.restDensity > 0; })());
check('active gate', sheeterActive({ gpgpuSheeterStrength: 0 }) === false && sheeterActive({ gpgpuSheeterStrength: 0.5 }) === true);

// ── Chunk gating / byte identity ──
check('order ends with group-force (unit U2-2 appended last, 2026-12-20; density-repel and sheeter keep the places they appended to)', GPGPU_FORCE_CHUNK_NAMES[GPGPU_FORCE_CHUNK_NAMES.length - 1] === 'group-force' && GPGPU_FORCE_CHUNK_NAMES[GPGPU_FORCE_CHUNK_NAMES.length - 2] === 'density-repel' && GPGPU_FORCE_CHUNK_NAMES[GPGPU_FORCE_CHUNK_NAMES.length - 3] === 'sheeter');
const stock = buildMainForcesFragment(undefined, {});
check('default assembly has no sheeter uniforms', !stock.includes('uSheeter'));
const withSheeter = buildMainForcesFragment(undefined, { sheeter: true });
check('sheeter variant splices the chunk', withSheeter.includes('uSheeterStrength') && withSheeter.includes('shTangent'));
const stockPre = buildVelocityPreamble({});
check('default preamble has no sheeter uniforms', !stockPre.includes('uSheeter'));
check('sheeter preamble splices', buildVelocityPreamble({ sheeter: true }).includes('uniform float uSheeterStrength;'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

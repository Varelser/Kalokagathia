// #426 (REVIEW2B-S8 residual #1) dedicated tests: the
// trendTolerance guard of analyzeConservationDrift.
// Spec (manifests/2026-12-04-review2b-s8.md, residual #1): a
// non-finite trendTolerance falls back to the default 1e-6, and
// a negative one is floored to 0. Without the guard, NaN makes
// every flat-band comparison false, so a changing series reads
// as 'constant'; a negative tolerance inverts the band, so even
// a constant series reads as 'increasing'. Run from the tree
// root: node scripts/review2b-s8-residual1-trend-tolerance.test.mjs
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const BUNDLE = join(ROOT, 'scripts', `.review2b-s8-residual1-bundle-${process.pid}.mjs`);
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { analyzeConservationDrift } from './lib/conservationDiagnostics.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
let M;
try {
  M = await import(pathToFileURL(BUNDLE).href);
} finally {
  try { unlinkSync(BUNDLE); } catch {}
}

const snap = (ke) => ({
  particleCount: 1,
  totalMass: 1,
  kineticEnergy: ke,
  potentialEnergy: 0,
  totalEnergy: ke,
  momentum: [0, 0, 0],
  momentumMagnitude: 0,
  angularMomentum: [0, 0, 0],
  angularMomentumMagnitude: 0,
});
const series = (values) => values.map((v, i) => ({ time: i, snapshot: snap(v) }));
const keTrend = (values, options) =>
  M.analyzeConservationDrift(series(values), options).entries
    .find((e) => e.quantity === 'kinetic-energy').trend;

// Successive diffs of 1e-3 on a scale of ~100: relative 1e-5,
// above the default 1e-6 flat band.
const RISING = [100, 100.001, 100.002];
// Successive diffs of 5e-5: relative 5e-7, inside the default band.
const NEAR_FLAT = [100, 100.00005, 100.0001];

// -- baseline behaviour (the guard must not change it) --
check('default: rising series above the band reads increasing',
  keTrend(RISING) === 'increasing', keTrend(RISING));
check('default: near-flat series inside the band reads constant',
  keTrend(NEAR_FLAT) === 'constant', keTrend(NEAR_FLAT));
check('explicit undefined behaves as the default',
  keTrend(RISING, { trendTolerance: undefined }) === 'increasing',
  keTrend(RISING, { trendTolerance: undefined }));
check('valid tolerance honoured: a 0.5 relative band swallows a 10% rise',
  keTrend([100, 110], { trendTolerance: 0.5 }) === 'constant',
  keTrend([100, 110], { trendTolerance: 0.5 }));
check('zero tolerance stays zero: any rise counts',
  keTrend([100, 100.0000001], { trendTolerance: 0 }) === 'increasing',
  keTrend([100, 100.0000001], { trendTolerance: 0 }));

// -- non-finite falls back to the default 1e-6 --
check('NaN tolerance: rising series reads increasing, not constant',
  keTrend(RISING, { trendTolerance: NaN }) === 'increasing',
  keTrend(RISING, { trendTolerance: NaN }));
check('NaN tolerance: near-flat series still reads constant (fallback is 1e-6, not 0)',
  keTrend(NEAR_FLAT, { trendTolerance: NaN }) === 'constant',
  keTrend(NEAR_FLAT, { trendTolerance: NaN }));
check('+Infinity tolerance falls back to the default',
  keTrend(RISING, { trendTolerance: Infinity }) === 'increasing',
  keTrend(RISING, { trendTolerance: Infinity }));
check('-Infinity tolerance falls back to the default',
  keTrend(RISING, { trendTolerance: -Infinity }) === 'increasing',
  keTrend(RISING, { trendTolerance: -Infinity }));

// -- negative is floored to 0 --
check('negative tolerance: a constant series stays constant',
  keTrend([100, 100, 100], { trendTolerance: -0.5 }) === 'constant',
  keTrend([100, 100, 100], { trendTolerance: -0.5 }));
check('negative tolerance: a slow fall reads decreasing, not increasing',
  keTrend([100, 99.9999999], { trendTolerance: -0.5 }) === 'decreasing',
  keTrend([100, 99.9999999], { trendTolerance: -0.5 }));
check('negative tolerance: a slow rise reads increasing',
  keTrend([100, 100.0000001], { trendTolerance: -0.5 }) === 'increasing',
  keTrend([100, 100.0000001], { trendTolerance: -0.5 }));

// -- the guard never masks a diverged series --
check('non-finite values still report non-finite under a NaN tolerance',
  keTrend([100, NaN], { trendTolerance: NaN }) === 'non-finite',
  keTrend([100, NaN], { trendTolerance: NaN }));

console.log(`review2b-s8-residual1-trend-tolerance: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error(`${failures} FAILURES`); process.exit(1); }
console.log('ALL PASS');

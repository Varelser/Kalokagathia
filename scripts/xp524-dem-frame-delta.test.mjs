// XP section 5-24 product track (2026-12-11) — the DEM frame
// delta cap and the certified cell capacity.
//
// Background: the DEM receives gravity only through the
// velocity pass (operator splitting; the substeps add none)
// and the lifecycle converts product velocity with the fixed
// (speed x 60) factor, while grainsDemAccumulate caps the
// substeps per frame at maxSubsteps and DROPS the excess
// time. A caller passing a live rAF delta (the app loop
// clamps it to 0.05 s) therefore delivered delta / (1/60)
// times the gravity impulse per unit of DEM time — on the
// product path the pile was over-driven every frame and
// crept into the shallow single slope of XP 5-24 stage 2
// (surface angle 14.12 deg), while the certified harness
// (fixed 1/60 step) held the two-tier profile (stage 3).
// The fix caps the step's delta at the DEM frame quantum
// (maxSubsteps x GRAINS_DEM_DT) while the DEM plan is
// active; at or below the quantum it is a no-op.
//
// The cell capacity pin is the other half of the same
// attribution: the certified configuration (plan-10 r025,
// run on the cohesion-7 tree) carries
// GRAINS_DEM_CELL_CAPACITY = 24; the product tree carried
// 16, under which the harness A/B measured 13,211 dropped
// grid candidates in one pour (0 at 24).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.xp524-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const grainsSrc = readFileSync(join(ROOT, 'lib', 'gpgpuGrains.ts'), 'utf8');
const computeSrc = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');

check('cell capacity matches the certified configuration (24)',
  grainsSrc.includes('export const GRAINS_DEM_CELL_CAPACITY = 24;'));

check('step takes deltaIn and derives the capped frame delta',
  computeSrc.includes('  deltaIn: number,')
  && computeSrc.includes('const delta = dem && dem.active')
  && computeSrc.includes('Math.min(deltaIn, Math.max(1, Math.floor(dem.maxSubsteps)) * GRAINS_DEM_DT)'));

await build({
  entryPoints: [join(ROOT, 'lib', 'gpgpuGrains.ts')],
  bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const grains = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// The accumulator contract the cap relies on: at the quantum
// (64 substeps x 1/3840 s = 1/60 s) the whole delta is
// consumed; above it the excess is dropped, not stretched —
// which is exactly why the velocity pass must not be fed
// the uncapped delta while DEM owns the frame.
const atQuantum = grains.grainsDemAccumulate(0, 1 / 60, 64);
check('accumulator consumes the full quantum at delta = 1/60',
  atQuantum.substeps === 64 && Math.abs(atQuantum.accumulator) < 1e-9,
  JSON.stringify(atQuantum));
const above = grains.grainsDemAccumulate(0, 0.05, 64);
check('accumulator caps at maxSubsteps and drops the excess time',
  above.substeps === 64 && above.accumulator === 0,
  JSON.stringify(above));
check('DEM frame quantum is 1/60 s at 64 substeps',
  Math.abs(64 * grains.GRAINS_DEM_DT - 1 / 60) < 1e-12);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

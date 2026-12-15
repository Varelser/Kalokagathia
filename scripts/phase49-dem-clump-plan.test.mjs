// Grains DEM model 5 (sphere clump / two-sphere dumbbell) —
// the product-side PLAN checks, carried in by the DEM-M5 unit
// (2026-12-01). Source of record: the plan section of
// scripts/phase49-dem-cohesion5.test.mjs in the isolated tree
// project-dem-cohesion7. Split, by the integration decisions
// of 2026-12-01:
//  - the phase49 WGSL / layout pins (which pin the same
//    webgpuCompute.ts source and do not depend on the model-5
//    key) were carried in by DEM plan-10 stage 2 at the end of
//    scripts/phase51-dem-clumpshape-plan.test.mjs;
//  - this file carries the plan-resolution and config
//    round-trip checks, which need the gpgpuGrainsDemClump key
//    registered (DEM-M5).
// Identity: clump key 0 (the default) resolves to one
// sub-sphere, the legacy total mass and the legacy scalar
// inertia on both body axes, so the solver reduces to the
// shipped form.
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'p49m5-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));

await build({
  stdin: {
    contents: `
      export { resolveGrainsDemPlan } from './lib/gpgpuGrains.ts';
      export { normalizeConfig } from './lib/appStateConfigNormalization.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { resolveGrainsDemPlan, normalizeConfig } = lib;

const cfg = (over = {}) => ({
  gpgpuGrainsEnabled: true, gpgpuGrainsFriction: 0.6, gpgpuGrainsReposeAngle: 0,
  gpgpuGrainsSize: 8, gpgpuGrainsRestitution: 0, gpgpuGravity: 0.3,
  gpgpuGrainsDemEnabled: true, gpgpuGrainsDemSubsteps: 64,
  gpgpuGrainsDemStiffness: 1, gpgpuGrainsDemTangentialRatio: 0.5,
  gpgpuGrainsDemRollingFriction: 0.46, gpgpuGrainsDemLocalDamping: 0,
  gpgpuGrainsDemHistorySlots: 12, gpgpuGrainsDemAutoQuality: true,
  gpgpuGrainsDemClump: 0, gpgpuGrainsDemClumpShape: 0,
  gpgpuRigidEnabled: false, gpgpuVerletEnabled: false,
  ...over,
});
// Size 8 -> R = 4, legacy single-sphere mass (4 / 0.5)^3 = 512.
const R = 4;
const M1 = 512;

// --- plan resolution: OFF identity ---
const off = resolveGrainsDemPlan(cfg());
check('default plan: clump 0 (off)', off.clumpOffset === 0);
check('off: subCount 1', off.subCount === 1);
check('off: mass is the legacy value', near(off.mass, M1), `${off.mass}`);
check('off: inertiaPar = inertiaPerp = legacy inertia',
  near(off.inertiaPar, 0.4 * M1 * R * R) && near(off.inertiaPerp, off.inertiaPar)
  && near(off.inertia, off.inertiaPar));
check('off: circumRadius = R', near(off.circumRadius, R));
check('off: kn is the legacy value', near(off.kn, 20000 * M1), `${off.kn}`);

// --- plan resolution: dumbbell closed forms ---
for (const o of [0.5, 0.75, 1.0]) {
  const p = resolveGrainsDemPlan(cfg({ gpgpuGrainsDemClump: o }));
  const M = 2 * M1;
  check(`o=${o}: subCount 2`, p.subCount === 2);
  check(`o=${o}: total mass = 2 sub-sphere masses`, near(p.mass, M), `${p.mass}`);
  check(`o=${o}: I_par = 0.4 * M * R^2`, near(p.inertiaPar, 0.4 * M * R * R), `${p.inertiaPar}`);
  check(`o=${o}: I_perp = M * R^2 * (0.4 + o^2)`,
    near(p.inertiaPerp, M * R * R * (0.4 + o * o)), `${p.inertiaPerp}`);
  check(`o=${o}: circumRadius = R * (1 + o)`, near(p.circumRadius, R * (1 + o)), `${p.circumRadius}`);
  check(`o=${o}: kn follows the total mass`, near(p.kn, 20000 * M), `${p.kn}`);
}
check('clamp high (<= 1)', resolveGrainsDemPlan(cfg({ gpgpuGrainsDemClump: 99 })).clumpOffset === 1);
check('clamp low (>= 0, back to sphere)',
  resolveGrainsDemPlan(cfg({ gpgpuGrainsDemClump: -1 })).clumpOffset === 0
  && resolveGrainsDemPlan(cfg({ gpgpuGrainsDemClump: -1 })).subCount === 1);
// The repose table must NOT drive the clump (no table column by
// design): with ReposeAngle 40 the table supplies mu/rolling but
// the clump stays the direct key's value.
const shim = resolveGrainsDemPlan(cfg({ gpgpuGrainsReposeAngle: 40, gpgpuGrainsDemClump: 0.75 }));
check('repose shim: clump stays direct-key', shim.clumpOffset === 0.75 && shim.subCount === 2, `${shim.clumpOffset}`);
check('repose shim: mu/rolling from table', shim.muS === 0.6 && shim.rollingFriction === 0.46);

// --- template precedence: while a clump shape is selected the
// offset key is inert (the template derivation rules) ---
const shaped = resolveGrainsDemPlan(cfg({ gpgpuGrainsDemClump: 0.75, gpgpuGrainsDemClumpShape: 1 }));
check('shape 1: template rules (subCount 4, offset inert in the table)',
  shaped.clumpShape === 1 && shaped.subCount === 4 && near(shaped.circumRadius, R),
  `${shaped.subCount}/${shaped.circumRadius}`);

// --- config round-trip ---
const norm = normalizeConfig({ gpgpuGrainsDemClump: 0.75 });
check('normalizeConfig keeps clump', norm.gpgpuGrainsDemClump === 0.75, `${norm.gpgpuGrainsDemClump}`);
check('normalizeConfig default clump 0', normalizeConfig({}).gpgpuGrainsDemClump === 0);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

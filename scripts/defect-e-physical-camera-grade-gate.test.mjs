// Defect E regression pin (2026-12-01): the physical camera
// model resolved the exposure correctly and the grade pass
// consumed the resolution, but the output-grade STAGE's
// existence gate read only the authored values — so a
// physical-only configuration (authored postExposure 1.0,
// legacy tone mapping) never inserted the stage, and the
// physical settings silently changed nothing on screen
// (column-11 item 11: fast shutter ×0.125 and slow shutter
// ×31 both rendered identically to physical-off, while an
// authored postExposure 0.1 — which opens the gate itself —
// rendered). The gate now also opens while the physical
// camera is active and its resolved exposure would change
// a pixel. This test pins the gate's truth table around the
// physical term and the unchanged authored behaviour.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.defect-e-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { getActivePostFxStageIds } from './lib/postFxStack.ts';
      export { resolvePhysicalCamera } from './lib/cameraPhysicalModel.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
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

const grade = (over) => M.getActivePostFxStageIds({ ...M.DEFAULT_CONFIG, ...over }).includes('output-grade');
const PHYS = { cameraPhysicalEnabled: true, cameraAperture: 2.8, cameraIso: 100 };

// -- the resolver's own numbers (the expectations below rest on them) ------------
check('resolver: fast shutter resolves to 0.125',
  Math.abs(M.resolvePhysicalCamera({ ...PHYS, cameraShutterSeconds: 0.001 }).exposure - 0.125) < 1e-9);
check('resolver: reference settings resolve to exactly 1',
  M.resolvePhysicalCamera({ ...PHYS, cameraShutterSeconds: 0.008 }).exposure === 1);

// -- the gate ----------------------------------------------------------------------
check('defaults: no grade stage', grade({}) === false);
check('authored exposure 0.1: grade stage (unchanged)', grade({ postExposure: 0.1 }) === true);
check('physical fast shutter: grade stage (the defect)',
  grade({ ...PHYS, cameraShutterSeconds: 0.001 }) === true);
check('physical slow shutter: grade stage',
  grade({ ...PHYS, cameraShutterSeconds: 0.25 }) === true);
check('physical high ISO alone: grade stage',
  grade({ ...PHYS, cameraShutterSeconds: 0.008, cameraIso: 800 }) === true);
check('physical at the reference settings: no stage (resolved exposure is 1)',
  grade({ ...PHYS, cameraShutterSeconds: 0.008 }) === false);
check('physical OFF with fast shutter values: no stage',
  grade({ cameraPhysicalEnabled: false, cameraAperture: 2.8, cameraIso: 100, cameraShutterSeconds: 0.001 }) === false);
check('physical at reference + authored 1.08: stage via the authored term, pass resolves to 1',
  grade({ ...PHYS, cameraShutterSeconds: 0.008, postExposure: 1.08 }) === true);

// -- the physical term, pinned by behaviour (MED-22; verified review
// S7 B-6 replaced the old source-string pin, which broke on legitimate
// reformatting and passed on a comment even if the code broke) -------
// The gate opens while |resolved exposure - 1| > 0.001. Shutter times
// just inside and just outside that band pin BOTH the term's presence
// (deleting it turns the "opens" cases off) and its threshold (moving
// it to 0.01 turns them off; moving it to 0.0001 turns the "stays
// shut" cases on). Exposure is linear in shutter seconds around the
// reference 0.008 (asserted first, like the resolver checks above).
check('resolver: shutter for exposure 1.0005', Math.abs(M.resolvePhysicalCamera({ ...PHYS, cameraShutterSeconds: 0.008004 }).exposure - 1.0005) < 1e-6);
check('resolver: shutter for exposure 1.002', Math.abs(M.resolvePhysicalCamera({ ...PHYS, cameraShutterSeconds: 0.008016 }).exposure - 1.002) < 1e-6);
check('resolver: shutter for exposure 0.9995', Math.abs(M.resolvePhysicalCamera({ ...PHYS, cameraShutterSeconds: 0.007996 }).exposure - 0.9995) < 1e-6);
check('resolver: shutter for exposure 0.998', Math.abs(M.resolvePhysicalCamera({ ...PHYS, cameraShutterSeconds: 0.007984 }).exposure - 0.998) < 1e-6);
check('physical exposure 1.0005 (inside the band): no stage',
  grade({ ...PHYS, cameraShutterSeconds: 0.008004 }) === false);
check('physical exposure 1.002 (outside the band): grade stage',
  grade({ ...PHYS, cameraShutterSeconds: 0.008016 }) === true);
check('physical exposure 0.9995 (inside the band): no stage',
  grade({ ...PHYS, cameraShutterSeconds: 0.007996 }) === false);
check('physical exposure 0.998 (outside the band): grade stage',
  grade({ ...PHYS, cameraShutterSeconds: 0.007984 }) === true);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

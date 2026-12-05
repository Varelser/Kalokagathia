// Layer-1 test: physical camera model (rendering family,
// camera unit) — OFF returns the authored post values
// exactly; ON resolves the exposure from the EV relation
// (reference settings = exactly 1.0) and the DOF bokeh
// scale from the aperture; each leg of the relation moves
// the resolved values the photographic way; inputs clamp.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'camera-physical-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.camera-physical-entry.ts'), `
export {
  resolvePhysicalCamera, resolvePhysicalExposure, resolvePhysicalBokehScale, CAMERA_REFERENCE_EV,
} from '${ROOT}/lib/cameraPhysicalModel';
export { APP_STATE_DEFAULT_VIEW_DISPLAY } from '${ROOT}/lib/appStateDefaultViewDisplay';
export { APP_STATE_DEFAULT_POST_AMBIENT } from '${ROOT}/lib/appStateDefaultPostAmbient';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.camera-physical-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

const base = {
  cameraPhysicalEnabled: false, cameraAperture: 2.8, cameraIso: 100, cameraShutterSeconds: 0.008,
  postExposure: 1.7, postDofBokehScale: 3.0,
};

// ── Defaults + OFF identity ────────────────────────────
{
  const vd = M.APP_STATE_DEFAULT_VIEW_DISPLAY;
  ok(vd.cameraPhysicalEnabled === false && vd.cameraAperture === 2.8 && vd.cameraIso === 100
    && vd.cameraShutterSeconds === 0.008, 'the defaults are OFF at the reference settings');
  ok(M.resolvePhysicalExposure(base) === 1.7 && M.resolvePhysicalBokehScale(base) === 3.0,
    'OFF returns the authored exposure and bokeh scale exactly');
}

// ── The EV relation ────────────────────────────────────
{
  const on = { ...base, cameraPhysicalEnabled: true, postExposure: 1.7 };
  ok(near(M.resolvePhysicalExposure(on), 1.0, 1e-12), 'the reference settings resolve to exposure 1.0');
  ok(near(M.resolvePhysicalBokehScale(on), 3.0, 1e-12), 'the reference aperture keeps the authored bokeh scale');
  const wide = { ...on, cameraAperture: 1.4 };
  ok(near(M.resolvePhysicalExposure(wide), 4.0, 1e-9), 'opening two stops (f/2.8 to f/1.4) quadruples the exposure');
  ok(near(M.resolvePhysicalBokehScale(wide), 6.0, 1e-9), 'opening to f/1.4 doubles the bokeh scale (shallower DOF)');
  const narrow = { ...on, cameraAperture: 5.6 };
  ok(near(M.resolvePhysicalExposure(narrow), 0.25, 1e-9) && near(M.resolvePhysicalBokehScale(narrow), 1.5, 1e-9),
    'stopping down to f/5.6 quarters the exposure and halves the bokeh scale');
  ok(near(M.resolvePhysicalExposure({ ...on, cameraShutterSeconds: 0.016 }), 2.0, 1e-9),
    'doubling the shutter time doubles the exposure (more light in)');
  ok(near(M.resolvePhysicalExposure({ ...on, cameraShutterSeconds: 0.004 }), 0.5, 1e-9),
    'halving the shutter time halves the exposure');
  ok(near(M.resolvePhysicalExposure({ ...on, cameraIso: 200 }), 2.0, 1e-9),
    'doubling the ISO doubles the exposure');
  const r = M.resolvePhysicalCamera({ ...on, cameraAperture: 2, cameraShutterSeconds: 0.004 });
  ok(near(r.ev, Math.log2(4 / 0.004), 1e-12) && r.active, 'the resolution reports the EV of the settings');
}

// ── Clamps ─────────────────────────────────────────────
{
  const wild = M.resolvePhysicalCamera({ cameraPhysicalEnabled: true, cameraAperture: 0.1, cameraIso: 1e9, cameraShutterSeconds: 500 });
  ok(wild.aperture === 0.95 && wild.iso === 102400 && wild.shutterSeconds === 30, 'out-of-range settings clamp to the authored bounds');
  const nan = M.resolvePhysicalCamera({ cameraPhysicalEnabled: true, cameraAperture: Number.NaN, cameraIso: Number.NaN, cameraShutterSeconds: Number.NaN });
  ok(nan.aperture === 2.8 && nan.iso === 100 && nan.shutterSeconds === 0.008, 'non-finite settings fall back to the reference');
}

// ── Consumption pins ───────────────────────────────────
{
  const post = readFileSync(join(ROOT, 'components', 'AppScenePostFx.tsx'), 'utf8');
  ok(post.includes('outputGradePass.exposure = resolvePhysicalExposure(config)'), 'the output grade consumes the resolved exposure');
  ok(post.includes('dofEffect.bokehScale = resolvePhysicalBokehScale(config)'), 'the DOF stage consumes the resolved bokeh scale');
  ok(post.includes('focalLength: config.postDofFocalLength'), 'the focal length stays authored (not part of the linkage)');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');

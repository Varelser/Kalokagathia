// Wave C, foundation item 6 stage 1 — the Weighted Blended
// OIT base (K6-2 / K6-3 / K6-6 / K6-7 stage-1 part).
//
// Stage 1 builds ONLY the base: the composite store + size
// policy + float probe + weight math in lib/oitComposite.ts,
// the accumulation capture component, the vViewDepth variant
// wiring in the points / splat vertex builders, and the
// AppScene mount conditions. The accumulation draws and the
// composite quad are stage 2. This suite pins
//   - oitTargetSize: under/at cap identity, isotropic shrink
//     over the cap (aspect preserved, pixels within cap),
//     degenerate input, tier cap ordering.
//   - oitFloatSupportFromExtensions: either extension
//     suffices, neither means unsupported (the legacy-route
//     fallback decision).
//   - oitDepthRange / oitNormalizedDepth / oitWeight: the
//     centre-based tent definition (peak at the pool centre,
//     0.01 floor at one bounce radius, linear in alpha and
//     scale, radius guard) and the GLSL twin's presence.
//   - the composite store: null at rest, publish / dedupe /
//     clear round-trips.
//   - the shader builders: the default strings stay
//     byte-identical (sha256 pins measured before the stage),
//     the oitDepth variants splice the varying declaration
//     and the write at the anchored lines, and the legacy
//     variants are untouched.
//   - AppScene / capture wiring: the OIT key mounts the
//     accumulation capture and joins the depth capture's
//     mount condition.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wavec-ki6-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps;
const sha = (s) => createHash('sha256').update(s).digest('hex');

await build({
  stdin: {
    contents: `
      export { OIT_TIER_PIXEL_CAPS, oitTargetSize, oitFloatSupportFromExtensions, oitDepthRange, oitNormalizedDepth, oitWeight, OIT_WEIGHT_GLSL, getOitCompositeSource, setOitCompositeSource } from './lib/oitComposite.ts';
      export { buildDrawVert, buildDrawFrag, DRAW_VERT, DRAW_FRAG } from './components/gpgpuShaderPoints.ts';
      export { buildSplatVert, SPLAT_VERT, SPLAT_FRAG } from './components/gpgpuShaderSplats.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  OIT_TIER_PIXEL_CAPS, oitTargetSize, oitFloatSupportFromExtensions,
  oitDepthRange, oitNormalizedDepth, oitWeight, OIT_WEIGHT_GLSL,
  getOitCompositeSource, setOitCompositeSource,
  buildDrawVert, buildDrawFrag, DRAW_VERT, DRAW_FRAG,
  buildSplatVert, SPLAT_VERT, SPLAT_FRAG,
} = lib;

// ----------------------------------------------------------------
// oitTargetSize
{
  const a = oitTargetSize(1920, 1080, 'entry');
  check('size: 1080p at entry cap is identity', a.width === 1920 && a.height === 1080 && a.scale === 1, JSON.stringify(a));
  const b = oitTargetSize(2560, 1440, 'standard');
  check('size: 1440p exactly at the standard cap is identity', b.width === 2560 && b.height === 1440 && b.scale === 1, JSON.stringify(b));
  const c = oitTargetSize(3840, 2160, 'entry');
  check('size: 4K at entry shrinks by exactly 1/2', c.width === 1920 && c.height === 1080 && near(c.scale, 0.5), JSON.stringify(c));
  const d = oitTargetSize(3840, 2160, 'standard');
  check('size: 4K at standard shrinks by 2/3', d.width === 2560 && d.height === 1440 && near(d.scale, 2 / 3, 1e-9), JSON.stringify(d));
  const e = oitTargetSize(3000, 2000, 'entry');
  check('size: over-cap result stays within the cap', e.width * e.height <= OIT_TIER_PIXEL_CAPS.entry, `${e.width}x${e.height}`);
  check('size: over-cap shrink preserves aspect', near(e.width / e.height, 1.5, 0.01), `${e.width}/${e.height}`);
  const f = oitTargetSize(10000000, 2, 'entry');
  check('size: extreme aspect clamps the small axis to >= 1', f.height === 1 && f.width >= 1, JSON.stringify(f));
  const g = oitTargetSize(0, 1080, 'high');
  check('size: zero width is degenerate 1x1', g.width === 1 && g.height === 1 && g.scale === 1, JSON.stringify(g));
  const h = oitTargetSize(Number.NaN, 100, 'high');
  check('size: NaN width is degenerate 1x1', h.width === 1 && h.height === 1, JSON.stringify(h));
  check(
    'size: tier caps are ordered entry < standard < high < flagship',
    OIT_TIER_PIXEL_CAPS.entry < OIT_TIER_PIXEL_CAPS.standard
      && OIT_TIER_PIXEL_CAPS.standard < OIT_TIER_PIXEL_CAPS.high
      && OIT_TIER_PIXEL_CAPS.high < OIT_TIER_PIXEL_CAPS.flagship,
  );
  const i = oitTargetSize(1920, 1080, 'flagship');
  check('size: 1080p under the flagship cap is identity', i.width === 1920 && i.height === 1080 && i.scale === 1, JSON.stringify(i));
}

// ----------------------------------------------------------------
// oitFloatSupportFromExtensions
{
  check('float: half only is supported', oitFloatSupportFromExtensions(true, false).supported === true);
  check('float: full only is supported', oitFloatSupportFromExtensions(false, true).supported === true);
  check('float: both is supported', oitFloatSupportFromExtensions(true, true).supported === true);
  const none = oitFloatSupportFromExtensions(false, false);
  check('float: neither is unsupported (legacy fallback)', none.supported === false && none.colorBufferHalfFloat === false && none.colorBufferFloat === false);
}

// ----------------------------------------------------------------
// oitDepthRange / oitNormalizedDepth / oitWeight
{
  const r1 = oitDepthRange({ x: 0, y: 0, z: 1000 }, { x: 0, y: 0, z: -1 }, 300);
  check('range: camera on +Z looking -Z centres the origin at 1000', near(r1.centerViewDepth, 1000) && r1.radius === 300, JSON.stringify(r1));
  const r2 = oitDepthRange({ x: 100, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }, 50);
  check('range: camera on +X looking -X centres the origin at 100', near(r2.centerViewDepth, 100), JSON.stringify(r2));
  const r3 = oitDepthRange({ x: 0, y: 0, z: 1000 }, { x: 0, y: 0, z: -2 }, 300);
  check('range: non-unit forward is normalised', near(r3.centerViewDepth, 1000), JSON.stringify(r3));
  const r4 = oitDepthRange({ x: 5, y: 5, z: 5 }, { x: 0, y: 0, z: 0 }, 300);
  check('range: zero forward degrades the centre to 0', r4.centerViewDepth === 0, JSON.stringify(r4));
  check('range: radius 0 is guarded to 1', oitDepthRange({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 }, 0).radius === 1);
  check('range: negative radius is guarded to 1', oitDepthRange({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 }, -5).radius === 1);

  check('z: centre is 0', oitNormalizedDepth(1000, 1000, 300) === 0);
  check('z: one radius fore is +1', near(oitNormalizedDepth(1300, 1000, 300), 1));
  check('z: one radius aft is -1', near(oitNormalizedDepth(700, 1000, 300), -1));
  check('z: beyond the radius clamps', oitNormalizedDepth(5000, 1000, 300) === 1 && oitNormalizedDepth(-5000, 1000, 300) === -1);

  check('weight: peak at the centre is alpha * scale', near(oitWeight(0.8, 1000, 1000, 300, 1), 0.8) && near(oitWeight(0.8, 1000, 1000, 300, 2), 1.6));
  check('weight: at |z| = 1 the floor 0.01 applies', near(oitWeight(0.8, 1300, 1000, 300, 1), 0.008));
  check('weight: beyond the radius keeps the floor', near(oitWeight(0.8, 9000, 1000, 300, 1), 0.008));
  check('weight: at |z| = 0.5 the tent is 0.25', near(oitWeight(0.8, 1150, 1000, 300, 1), 0.2));
  check('weight: linear in scale', near(oitWeight(0.5, 1100, 1000, 300, 3), 3 * oitWeight(0.5, 1100, 1000, 300, 1)));
  check('weight: radius guard matches the range guard', near(oitWeight(0.8, 1000.5, 1000, 0, 1), 0.2));

  check('glsl twin: declares both functions', OIT_WEIGHT_GLSL.includes('kaloOitNormalizedDepth') && OIT_WEIGHT_GLSL.includes('kaloOitWeight'));
  check('glsl twin: carries the 0.01 floor and the clamp', OIT_WEIGHT_GLSL.includes('max(0.01') && OIT_WEIGHT_GLSL.includes('clamp((viewDepth - centerViewDepth) / r, -1.0, 1.0)'));
}

// ----------------------------------------------------------------
// Composite store
{
  check('store: null at rest', getOitCompositeSource() === null);
  const texA = { id: 'accum' };
  const texR = { id: 'reveal' };
  const source = { accumTexture: texA, revealTexture: texR, width: 1920, height: 1080, scale: 1 };
  setOitCompositeSource(source);
  check('store: publish round-trips', getOitCompositeSource() === source);
  setOitCompositeSource({ accumTexture: texA, revealTexture: texR, width: 1920, height: 1080, scale: 1 });
  check('store: equal fields dedupe to the same object', getOitCompositeSource() === source);
  const resized = { accumTexture: texA, revealTexture: texR, width: 1280, height: 720, scale: 2 / 3 };
  setOitCompositeSource(resized);
  check('store: a size change replaces the source', getOitCompositeSource() === resized);
  setOitCompositeSource(null);
  check('store: clear returns to null', getOitCompositeSource() === null);
}

// ----------------------------------------------------------------
// Shader builders — byte identity of the defaults, variant shape
{
  check('points vert: default hash pinned (byte-identical)', sha(DRAW_VERT) === '24ad38d4b2840ab2a41d4b9ee7e40727b6ded006a3cd8ac525ad2367b780b529', sha(DRAW_VERT));
// re-pinned by FIX-AGE-FLICKER: stock draw fragment changed (age-fade windows doubled); pins follow the measured current values. Design-value follow-up, not an assertion weakening.
  check('points frag: default hash pinned (byte-identical)', sha(DRAW_FRAG) === '3675efb509019cda1c4993066cc552f7478637cbcd077f7f327e289bdb1b5fb6', sha(DRAW_FRAG));
  check('splat vert: default hash pinned (byte-identical)', sha(SPLAT_VERT) === 'c5792ac88f553f01692f55055efce202bea44431f5a36f67cfef11fb49e80f7f', sha(SPLAT_VERT));
  check('splat frag: default hash pinned (byte-identical)', sha(SPLAT_FRAG) === 'a0aa266887491c1930533efbac350988dfbf677200d8d6aca2865b2d3ff6503a', sha(SPLAT_FRAG));
  check('points: default strings carry no vViewDepth', !DRAW_VERT.includes('vViewDepth') && !DRAW_FRAG.includes('vViewDepth') && !SPLAT_VERT.includes('vViewDepth'));

  const vertOit = buildDrawVert({ oitDepth: true });
  check('points vert oit: declares the varying', vertOit.includes('varying float vViewDepth;'));
  check('points vert oit: writes dist', vertOit.includes('vViewDepth = dist;'));
  check(
    'points vert oit: the write stands immediately before gl_Position',
    vertOit.includes('vViewDepth = dist;\n    gl_Position  = projectionMatrix * mvPos;'),
  );
  const fragOit = buildDrawFrag({ oitDepth: true });
  check('points frag oit: declares the varying', fragOit.includes('varying float vViewDepth;'));

  const splatSpin = buildSplatVert({ spinChannel: true });
  check('splat vert: legacy spin variant hash pinned', sha(splatSpin) === '23d35acf488542a1b4f48be65ab6f172df7d672881215af0b1170fedb75eea2e', sha(splatSpin));
  const splatOit = buildSplatVert({ oitDepth: true });
  check('splat vert oit: declares the varying', splatOit.includes('varying float vViewDepth;'));
  check(
    'splat vert oit: writes -mvCenter.z right after the clip line',
    splatOit.includes('vec4 clip = projectionMatrix * mvCenter;\n    vViewDepth = -mvCenter.z;'),
  );
  const splatBoth = buildSplatVert({ oitDepth: true, spinChannel: true });
  check('splat vert oit+spin: both variants compose', splatBoth.includes('uSpinTex') && splatBoth.includes('vViewDepth = -mvCenter.z;'));
  const splatFastOit = buildSplatVert({ oitDepth: true, monochromeFastPath: true });
  check('splat vert oit+fast: the write lands in the fast body too', splatFastOit.includes('vViewDepth = -mvCenter.z;'));
}

// ----------------------------------------------------------------
// Wiring (source-level pins)
{
  const appScene = readFileSync(join(ROOT, 'components', 'AppScene.tsx'), 'utf8');
  check(
    'appscene: the depth capture mount condition includes the OIT key',
    appScene.includes('effectiveConfig.gpgpuLightVolumeDepthIntersect > 0 || effectiveConfig.gpgpuOitEnabled'),
  );
  check('appscene: the accumulation capture mounts on the OIT key', appScene.includes('{effectiveConfig.gpgpuOitEnabled && <OitAccumulationCapture />}'));
  const capture = readFileSync(join(ROOT, 'components', 'OitAccumulationCapture.tsx'), 'utf8');
  check('capture: probes the real context float support', capture.includes('probeOitFloatSupport(gl.getContext())'));
  check('capture: subscribes and holds the scene depth source', capture.includes('useSceneDepthSource()'));
  check('capture: unmount clears the store', capture.includes('setOitCompositeSource(null)'));
  check('capture: publishes through the store', capture.includes('setOitCompositeSource({'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

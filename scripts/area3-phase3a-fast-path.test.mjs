// Area 3 Phase 3A — Monochrome Fast Path (splat draw
// specialisation, plan B: specialisation only, no RG target).
//
// Design: kalokagathia-pro/AREA3_PHASE3A_IMPL_DESIGN.md.
// The design document (Gemini area 3) specifies a WGSL
// `override ENABLE_COLOR` specialisation; this tree's draw
// is WebGL2 / GLSL, so the equivalent mechanism is the
// tree's own builder-variant discipline (the spin channel's
// form). What is pinned here (node side):
//  (a) Stock identity: the default splat strings keep the
//      WP7 sha256 pins byte-identically, with and without
//      the fast-path option explicitly off, and the spin
//      variant still composes on the stock head/body.
//  (b) The fast variant's shape: no colour uniforms, no
//      attribute channel picker, no colour texture fetches;
//      the Rec.709 luminance projection of the tint is
//      present; the geometry core (covariance, Jacobian,
//      ellipse) is untouched; the fragment is the stock one.
//  (c) Fast + spin composition: the spin segment composes
//      on the fast body exactly as on the stock body.
//  (d) Eligibility (lib): splat on + colour master off is
//      the only eligible state; no new persistent keys are
//      involved (the validate-keys fingerprint is checked
//      separately and must stay at the Phase D record).
//  (e) Wiring: the draw assets build the initial variant
//      from the resolved config and swap on the master /
//      splat keys through the combined variant effect.
// The real-GPU equivalence check (gate 1: RMS < 0.002
// against the colour path's Rec.709 luminance) is a
// gate-side item, NOT judged here.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'area3p3a-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

// Stock splat pins (the same ones layer1-wp7-splat-primitive
// pins on this tree).
const SPLAT_VERT_SHA256 = 'c5792ac88f553f01692f55055efce202bea44431f5a36f67cfef11fb49e80f7f';
const SPLAT_FRAG_SHA256 = 'a0aa266887491c1930533efbac350988dfbf677200d8d6aca2865b2d3ff6503a';

await build({
  stdin: {
    contents: `
      export { buildSplatVert, buildSplatFrag, SPLAT_VERT, SPLAT_FRAG } from './components/gpgpuShaderSplats.ts';
      export { splatFastPathEligible, colorMasterEnabled } from './lib/appStateConfigNormalization.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: BUNDLE,
  logLevel: 'silent',
});

const {
  buildSplatVert, buildSplatFrag, SPLAT_VERT, SPLAT_FRAG,
  splatFastPathEligible, DEFAULT_CONFIG,
} = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// (a) Stock identity.
check('stock splat vert pin unchanged', sha256(SPLAT_VERT) === SPLAT_VERT_SHA256, sha256(SPLAT_VERT));
check('stock splat frag pin unchanged', sha256(SPLAT_FRAG) === SPLAT_FRAG_SHA256, sha256(SPLAT_FRAG));
check('default build is the stock string',
  buildSplatVert() === SPLAT_VERT && buildSplatVert({}) === SPLAT_VERT
  && buildSplatVert({ monochromeFastPath: false }) === SPLAT_VERT
  && buildSplatFrag() === SPLAT_FRAG);
const spinVert = buildSplatVert({ spinChannel: true });
check('spin variant still composes on the stock string',
  spinVert.includes('uniform sampler2D uSpinTex;')
  && spinVert.includes('uAttrColorEnabled')
  && spinVert.length > SPLAT_VERT.length);

// (b) Fast variant shape.
const fastVert = buildSplatVert({ monochromeFastPath: true });
check('fast variant drops the colour uniforms',
  !fastVert.includes('uAttrTex') && !fastVert.includes('uAttrColorEnabled')
  && !fastVert.includes('uSplatColorTex') && !fastVert.includes('uSplatColorEnabled')
  && !fastVert.includes('uAttrColorSlotR'));
check('fast variant drops the channel picker',
  !fastVert.includes('kaloAttrChannel'));
check('fast variant projects the tint to Rec.709 luminance',
  fastVert.includes('dot(uColor, vec3(0.2126, 0.7152, 0.0722))'));
check('fast variant keeps the geometry core',
  fastVert.includes('kaloQuatMat3') && fastVert.includes('splatProjectionJacobian')
  && fastVert.includes('uSplatParamTex') && fastVert.includes('uSortEnabled'));
check('fast variant is shorter than the stock string', fastVert.length < SPLAT_VERT.length,
  `${fastVert.length} vs ${SPLAT_VERT.length}`);
check('fast variant shares the stock fragment', buildSplatFrag() === SPLAT_FRAG);

// (c) Fast + spin composition.
const fastSpinVert = buildSplatVert({ monochromeFastPath: true, spinChannel: true });
check('fast + spin composes',
  fastSpinVert.includes('uniform sampler2D uSpinTex;')
  && fastSpinVert.includes('spinA')
  && !fastSpinVert.includes('uAttrColorEnabled')
  && fastSpinVert.includes('dot(uColor, vec3(0.2126, 0.7152, 0.0722))'));

// (d) Eligibility.
const cfg = (over) => ({ ...DEFAULT_CONFIG, ...over });
check('eligible: splat on + master off (the defaults’ master state)',
  splatFastPathEligible(cfg({ gpgpuSplatEnabled: true })) === true);
check('not eligible: colour master on',
  splatFastPathEligible(cfg({ gpgpuSplatEnabled: true, gpgpuColorMasterEnabled: true })) === false);
check('not eligible: splat off',
  splatFastPathEligible(cfg({ gpgpuSplatEnabled: false })) === false
  && splatFastPathEligible(cfg({})) === (DEFAULT_CONFIG.gpgpuSplatEnabled === true && !DEFAULT_CONFIG.gpgpuColorMasterEnabled));

// (e) Wiring (source pins).
const drawAssets = readFileSync(join(ROOT, 'components', 'useGpgpuDrawAssets.ts'), 'utf8');
check('draw assets import the eligibility predicate',
  drawAssets.includes('splatFastPathEligible'));
check('initial splat variant is built with the fast-path option',
  drawAssets.includes('monochromeFastPath: splatFastPathEligible(drawConfig)'));
check('variant swap effect follows master and splat keys',
  drawAssets.includes('config.gpgpuColorMasterEnabled, config.gpgpuSplatEnabled'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

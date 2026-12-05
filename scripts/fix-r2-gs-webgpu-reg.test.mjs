// FIX-R2-GS-WEBGPU-REG (REVIEW2 finding GS-1 = cross-
// cutting 3) — re-implementation for the rebuild queue
// (the original isolated tree was lost; this test is a
// re-creation from the unit manifest, pinning the same
// behaviour as the original 20 checks).
//
// The GS-06 group (FLIP reseeding / parked hold /
// boundary clamp) had no request entries in
// getRequestedGpgpuFeatures, so a config enabling them
// silently stayed on the WebGPU route and lost the
// behaviour. The fix declares the gap (form B): the
// three keys request 'flip-reseed' / 'flip-parked-hold'
// / 'boundary-clamp', none of which joins the supported
// list, so those configs fall back to WebGL with the
// feature named in the capability report. The reseed
// firing guard rides on 'flip-reseed' (the runner reads
// it only once reseeding is established) and declares
// nothing on its own — case I below. At the defaults
// (all GS-06 keys off / radius 0) the report must be
// exactly the base behaviour, pinned here from values
// measured on the unfixed base.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-gs-webgpu-reg-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { getWebgpuComputeCapabilityReport, WEBGPU_COMPUTE_SUPPORTED_FEATURES } from './lib/webgpuComputeFoundation.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { getWebgpuComputeCapabilityReport, WEBGPU_COMPUTE_SUPPORTED_FEATURES, DEFAULT_CONFIG } = lib;

const report = (overrides) => getWebgpuComputeCapabilityReport({ ...DEFAULT_CONFIG, ...overrides });

// ── Defaults: identical to the base (measured there) ──
{
  const base = report({});
  check('default config requests only the base feature', JSON.stringify(base.requestedFeatures) === '["particles"]',
    JSON.stringify(base.requestedFeatures));
  check('default: flip-reseed not requested', !base.requestedFeatures.includes('flip-reseed'));
  check('default: flip-parked-hold not requested', !base.requestedFeatures.includes('flip-parked-hold'));
  check('default: boundary-clamp not requested', !base.requestedFeatures.includes('boundary-clamp'));
  check('default: config can run on WebGPU', base.canRunRequestedConfig === true
    && base.unsupportedFeatures.length === 0,
  JSON.stringify(base.unsupportedFeatures));
}

// ── Each GS-06 key declares its gap ────────────────────
{
  const reseed = report({ gpgpuFlipReseedEnabled: true });
  check('reseed on: flip-reseed is requested', reseed.requestedFeatures.includes('flip-reseed'),
    JSON.stringify(reseed.requestedFeatures));
  check('reseed on: flip-reseed is named unsupported', reseed.unsupportedFeatures.includes('flip-reseed'),
    JSON.stringify(reseed.unsupportedFeatures));
  check('reseed on: config routes away from WebGPU', reseed.canRunRequestedConfig === false);

  const parked = report({ gpgpuFlipParkedHoldEnabled: true });
  check('parked hold on: flip-parked-hold is requested', parked.requestedFeatures.includes('flip-parked-hold'),
    JSON.stringify(parked.requestedFeatures));
  check('parked hold on: flip-parked-hold is named unsupported', parked.unsupportedFeatures.includes('flip-parked-hold'),
    JSON.stringify(parked.unsupportedFeatures));
  check('parked hold on: config routes away from WebGPU', parked.canRunRequestedConfig === false);

  const clamp = report({ gpgpuBoundaryClampRadius: 0.5 });
  check('clamp radius > 0: boundary-clamp is requested', clamp.requestedFeatures.includes('boundary-clamp'),
    JSON.stringify(clamp.requestedFeatures));
  check('clamp radius > 0: boundary-clamp is named unsupported', clamp.unsupportedFeatures.includes('boundary-clamp'),
    JSON.stringify(clamp.unsupportedFeatures));
  check('clamp radius > 0: config routes away from WebGPU', clamp.canRunRequestedConfig === false);

  const clamp0 = report({ gpgpuBoundaryClampRadius: 0 });
  check('clamp radius 0: boundary-clamp not requested', !clamp0.requestedFeatures.includes('boundary-clamp'));
}

// ── Case I: the firing guard declares nothing alone ───
{
  const guardOnly = report({ gpgpuFlipReseedGuardEnabled: true });
  check('case I: guard alone (reseed off) requests no flip-reseed',
    !guardOnly.requestedFeatures.includes('flip-reseed'),
    JSON.stringify(guardOnly.requestedFeatures));
  const guardWithReseed = report({ gpgpuFlipReseedEnabled: true, gpgpuFlipReseedGuardEnabled: true });
  check('guard with reseed: flip-reseed requested exactly once',
    guardWithReseed.requestedFeatures.filter((f) => f === 'flip-reseed').length === 1,
    JSON.stringify(guardWithReseed.requestedFeatures));
}

// ── Combined + supported-list discipline ───────────────
{
  const all = report({
    gpgpuFlipReseedEnabled: true,
    gpgpuFlipParkedHoldEnabled: true,
    gpgpuBoundaryClampRadius: 0.25,
  });
  check('all three on: all three gaps are named and the config routes away',
    ['flip-reseed', 'flip-parked-hold', 'boundary-clamp'].every((f) => all.unsupportedFeatures.includes(f))
    && all.canRunRequestedConfig === false,
  JSON.stringify(all.unsupportedFeatures));
  check('none of the three joins the supported list',
    !WEBGPU_COMPUTE_SUPPORTED_FEATURES.includes('flip-reseed')
    && !WEBGPU_COMPUTE_SUPPORTED_FEATURES.includes('flip-parked-hold')
    && !WEBGPU_COMPUTE_SUPPORTED_FEATURES.includes('boundary-clamp'));
  const reseedNoFlip = report({ gpgpuFlipEnabled: false, gpgpuFlipReseedEnabled: true });
  check('reseed declaration is per-key (stands without the flip master switch)',
    reseedNoFlip.requestedFeatures.includes('flip-reseed'),
    JSON.stringify(reseedNoFlip.requestedFeatures));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

// U4-1p dedicated test T1+T2 (design §4-3 / §4-4 / §6):
// the resolution decision record (decideFlip3dResolution) and
// the 128 non-adoption pins.
//
// T1: for every tier x override {0,32,48,64,96,50,999,128,-5}
// the decision's resolved value equals the CURRENT shared rule
// (resolveFlip3dResolution) — the legacy domain delegates by
// construction, and 128 with the S3 switch off falls back to
// the tier default with reason 'extended-disabled'. The pure
// extended branch (switch passed explicitly as a test input)
// is pinned separately: device-limit and budget gates fire
// with explicit reasons, and the asset list matches §3-5.
// T2: PYRO_GRID_RESOLUTIONS stays [32,48,64,96]; the shared
// rule maps 128 to the tier default on every tier (full table
// pinned); the Phlox state cache keeps rejecting 128.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(join(tmpdir(), 'u41-decision-'));
const bundlePath = join(outDir, 'bundle.mjs');
const entryPath = join(outDir, 'entry.ts');
writeFileSync(entryPath, `
export {
  decideFlip3dResolution, flip3dResolutionAssets, resolveFlip3dResolution,
  flip3dActive, FLIP3D_EXTENDED_RESOLUTION_ENABLED,
} from ${JSON.stringify(join(root, 'lib/flip3d.ts'))};
export {
  resolvePyroGridResolution, pyroGridAtlasSize, pyroGridMergedLayout,
  PYRO_GRID_LAYOUTS, PYRO_GRID_RESOLUTIONS, PYRO_GRID_TIER_DEFAULTS,
} from ${JSON.stringify(join(root, 'lib/pyroGrid.ts'))};
export { pyroSeedFromGridPackage } from ${JSON.stringify(join(root, 'lib/stateCacheGridPackage.ts'))};
`);
execFileSync(join(root, 'node_modules/.bin/esbuild'), [
  entryPath, '--bundle', '--format=esm', '--platform=node', `--outfile=${bundlePath}`,
], { stdio: 'inherit' });
const M = await import(bundlePath);

let checks = 0;
const eq = (a, b, msg) => { assert.equal(a, b, msg); checks += 1; };
const deepEq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks += 1; };
const ok = (v, msg) => { assert.ok(v, msg); checks += 1; };

const TIERS = ['entry', 'standard', 'high', 'flagship'];
const ACTIVE = { gpgpuFlipMode: '3d', gpgpuFlipEnabled: true, gpgpuFluidEnabled: true };
const SUPPORT_OK = { ready: true, colorBufferFloat: true };

// ---- S3 switch is closed in the product -------------------------
eq(M.FLIP3D_EXTENDED_RESOLUTION_ENABLED, false, 'S3 switch constant must be false');

// ---- T1: resolved === current shared rule, all tiers/overrides -
const OVERRIDES = [0, 32, 48, 64, 96, 50, 999, 128, -5];
for (const tier of TIERS) {
  for (const override of OVERRIDES) {
    const expected = M.resolveFlip3dResolution(tier, override);
    for (const route of ['webgpu', 'webgl']) {
      const d = M.decideFlip3dResolution({
        config: { ...ACTIVE, gpgpuFlip3dResolution: override },
        tier,
        route,
        ...(route === 'webgl' ? { support: SUPPORT_OK } : {}),
      });
      eq(d.resolved, expected, `T1 resolved tier=${tier} override=${override} route=${route}`);
      eq(d.requested, override, `T1 requested echo tier=${tier} override=${override}`);
      eq(d.route, route, 'T1 route echo');
      // assets always describe the RESOLVED value
      deepEq(d.assets, M.flip3dResolutionAssets(d.resolved),
        `T1 assets follow resolved tier=${tier} override=${override}`);
    }
    // explicit switch-off input must not change anything either
    const dOff = M.decideFlip3dResolution({
      config: { ...ACTIVE, gpgpuFlip3dResolution: override },
      tier, route: 'webgpu', extendedEnabled: false,
    });
    eq(dOff.resolved, expected, `T1 switch-off resolved tier=${tier} override=${override}`);
  }
}

// ---- T1: reason vocabulary on the legacy domain -----------------
const reasonOf = (tier, override, extra = {}) => M.decideFlip3dResolution({
  config: { ...ACTIVE, gpgpuFlip3dResolution: override }, tier, route: 'webgpu', ...extra,
}).reason;
for (const tier of TIERS) {
  eq(reasonOf(tier, 0), 'auto-tier-default', `reason auto tier=${tier}`);
  eq(reasonOf(tier, 50), 'unknown-override', `reason unknown tier=${tier}`);
  eq(reasonOf(tier, 999), 'unknown-override', `reason unknown 999 tier=${tier}`);
  eq(reasonOf(tier, 128), 'extended-disabled', `reason extended-disabled tier=${tier}`);
  eq(M.decideFlip3dResolution({
    config: { ...ACTIVE, gpgpuFlip3dResolution: 128 }, tier, route: 'webgpu',
  }).resolved, M.PYRO_GRID_TIER_DEFAULTS[tier], `128 falls back to tier default tier=${tier}`);
}
eq(reasonOf('entry', 96), 'over-tier-cap', 'reason over-cap entry/96');
eq(reasonOf('standard', 96), 'over-tier-cap', 'reason over-cap standard/96');
eq(reasonOf('high', 96), 'over-tier-cap', 'reason over-cap high/96');
eq(reasonOf('flagship', 96), '', 'reason honoured flagship/96');
eq(reasonOf('entry', 32), '', 'reason honoured entry/32');
eq(reasonOf('flagship', 64), '', 'reason honoured flagship/64');

// ---- T1: inactive / support gates --------------------------------
for (const cfg of [
  { gpgpuFlipMode: '2d', gpgpuFlipEnabled: true, gpgpuFluidEnabled: true },
  { gpgpuFlipMode: '3d', gpgpuFlipEnabled: false, gpgpuFluidEnabled: true },
  { gpgpuFlipMode: '3d', gpgpuFlipEnabled: true, gpgpuFluidEnabled: false },
]) {
  const d = M.decideFlip3dResolution({
    config: { ...cfg, gpgpuFlip3dResolution: 64 }, tier: 'high', route: 'webgpu',
  });
  eq(d.resolved, 0, 'inactive resolves 0');
  eq(d.reason, 'inactive', 'inactive reason');
  deepEq(d.assets, [], 'inactive assets empty');
}
{
  const notReady = M.decideFlip3dResolution({
    config: { ...ACTIVE, gpgpuFlip3dResolution: 64 }, tier: 'high', route: 'webgl',
    support: { ready: false, colorBufferFloat: true },
  });
  eq(notReady.resolved, 0, 'webgl not-ready resolves 0');
  eq(notReady.reason, 'inactive', 'webgl not-ready reason');
  const noFloat = M.decideFlip3dResolution({
    config: { ...ACTIVE, gpgpuFlip3dResolution: 64 }, tier: 'high', route: 'webgl',
    support: { ready: true, colorBufferFloat: false },
  });
  eq(noFloat.resolved, 0, 'webgl no-float resolves 0');
  eq(noFloat.reason, 'unsupported-float', 'webgl no-float reason');
  // the WebGPU call site does not consult support today (§3-2):
  // the decision keeps that asymmetry.
  const wgpu = M.decideFlip3dResolution({
    config: { ...ACTIVE, gpgpuFlip3dResolution: 64 }, tier: 'high', route: 'webgpu',
    support: { ready: false, colorBufferFloat: false },
  });
  eq(wgpu.resolved, 64, 'webgpu route ignores support gate');
}

// ---- T1: pure extended branch (switch as an explicit input) -----
// These pin the pure form only; the product constant stays off.
{
  const d = M.decideFlip3dResolution({
    config: { ...ACTIVE, gpgpuFlip3dResolution: 128 }, tier: 'flagship', route: 'webgl',
    support: SUPPORT_OK, extendedEnabled: true, deviceLimits: { maxTexture2D: 16384 },
  });
  eq(d.resolved, 128, 'extended: 128 honoured under the G1-measured limit');
  eq(d.reason, '', 'extended: no fallback reason');
  eq(d.assets.length, 10, 'extended: 10 assets');
  const total = d.assets.reduce((s, a) => s + a.bytes, 0);
  eq(total, 369098752, 'extended: total bytes = 352 MiB (§3-5)');
  const single = d.assets.find((a) => a.role === 'velA');
  eq(single.width, 2048, 'extended: single face width');
  eq(single.height, 1024, 'extended: single face height');
  eq(single.bytes, 33554432, 'extended: single face bytes');
  const merged = d.assets.find((a) => a.role === 'atlasVelBase');
  eq(merged.width, 2048, 'extended: merged width');
  eq(merged.height, 2048, 'extended: merged height');
  eq(merged.bytes, 67108864, 'extended: merged bytes');
}
{
  const over = M.decideFlip3dResolution({
    config: { ...ACTIVE, gpgpuFlip3dResolution: 128 }, tier: 'high', route: 'webgpu',
    extendedEnabled: true, deviceLimits: { maxTexture2D: 1024 },
  });
  eq(over.resolved, M.PYRO_GRID_TIER_DEFAULTS.high, 'device-limit falls back');
  eq(over.reason, 'over-device-limit', 'device-limit reason is explicit');
  const noLimit = M.decideFlip3dResolution({
    config: { ...ACTIVE, gpgpuFlip3dResolution: 128 }, tier: 'high', route: 'webgpu',
    extendedEnabled: true, deviceLimits: { maxTexture2D: null },
  });
  eq(noLimit.resolved, 128, 'null device limit does not fire the gate');
  const overBudget = M.decideFlip3dResolution({
    config: { ...ACTIVE, gpgpuFlip3dResolution: 128 }, tier: 'high', route: 'webgpu',
    extendedEnabled: true, deviceLimits: { maxTexture2D: 16384 },
    budget: { totalBytes: 369098751 },
  });
  eq(overBudget.resolved, M.PYRO_GRID_TIER_DEFAULTS.high, 'budget gate falls back');
  eq(overBudget.reason, 'over-budget', 'budget reason is explicit');
  const atBudget = M.decideFlip3dResolution({
    config: { ...ACTIVE, gpgpuFlip3dResolution: 128 }, tier: 'high', route: 'webgpu',
    extendedEnabled: true, deviceLimits: { maxTexture2D: 16384 },
    budget: { totalBytes: 369098752 },
  });
  eq(atBudget.resolved, 128, 'budget equal to the total does not fire');
}

// ---- T1: asset list shape for a legacy resolution (§3-5) --------
{
  const assets = M.flip3dResolutionAssets(96);
  eq(assets.length, 10, '96: 10 assets');
  eq(assets.reduce((s, a) => s + a.bytes, 0), 162201600, '96: total = 154.6875 MiB (§3-5)');
  deepEq(M.flip3dResolutionAssets(0), [], 'assets(0) empty');
  deepEq(M.flip3dResolutionAssets(50), [], 'assets(unknown) empty');
}

// ---- T2: 128 is not adopted anywhere ----------------------------
deepEq([...M.PYRO_GRID_RESOLUTIONS], [32, 48, 64, 96], 'candidate set unchanged');
const EXPECTED_TABLE = {
  entry:    { 0: 32, 32: 32, 48: 48, 64: 64, 96: 32, 128: 32, 999: 32 },
  standard: { 0: 48, 32: 32, 48: 48, 64: 64, 96: 48, 128: 48, 999: 48 },
  high:     { 0: 64, 32: 32, 48: 48, 64: 64, 96: 64, 128: 64, 999: 64 },
  flagship: { 0: 64, 32: 32, 48: 48, 64: 64, 96: 96, 128: 64, 999: 64 },
};
for (const tier of TIERS) {
  for (const [ov, expected] of Object.entries(EXPECTED_TABLE[tier])) {
    eq(M.resolvePyroGridResolution(tier, Number(ov)), expected,
      `T2 shared rule tier=${tier} override=${ov}`);
    eq(M.resolveFlip3dResolution(tier, Number(ov)), expected,
      `T2 flip rule tier=${tier} override=${ov}`);
  }
}
{
  const r = M.pyroSeedFromGridPackage({}, 0, {}, {
    resolution: 128, halfExtent: 1, temperatureScale: 1,
  });
  eq(r.ok, false, 'state cache rejects 128');
  ok(String(r.error).includes('128'), 'state cache rejection names the value');
}

console.log(`u41-flip3d-resolution-decision: ALL PASS (${checks} checks)`);

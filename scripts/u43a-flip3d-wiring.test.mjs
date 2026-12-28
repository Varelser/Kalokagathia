// U4-3a dedicated test: the resolution wiring (design §4-4 /
// §4-5, determination H-3 / H-5 / H-6 / H-9).
//
// Pins, in order:
//  - the S3 constant stays false. The tier budget slot carries
//    the flagship number (J-3, re-determined by U4-3a2 to
//    1,993,220,784 together with the standing-asset items); the
//    other tiers' slots stay EMPTY (null): fail-closed for them.
//    The numbers were determined separately from the G2 / G4
//    measurements; when a further tier's number lands, THIS pin
//    is the one that changes, together with the slot table in
//    lib/flip3d.ts.
//  - N-3: with the S2 key off, both call-site routes resolve
//    exactly as the legacy shared rule for every tier x
//    override, and no blocked reason is recorded.
//  - N-1: with the key on, a 128 request does NOT pass on a
//    tier whose budget number is unavailable: the wiring hands
//    the decision extendedEnabled=false, the resolved value is
//    the tier default, and the blocked reason 'budget-unavailable'
//    is kept apart from the decision's own reason. On flagship
//    the J-3 number is available and both gates pass in this
//    fixture, so 128 resolves there.
//  - the guards never refuse a legacy request (flagship manual
//    96 stays 96 with the key on — the atlas merged height is
//    not a budget input).
//  - N-2 / N-4: the pre-allocation estimate counts every asset
//    of the design §4-2 table; each toggle (reseed / ribbon /
//    route) moves the total by exactly its own item, and the
//    registered / unregistered split matches the registry's
//    actual coverage.
//  - T4: the two product call sites decide through the wiring
//    helper and no longer call resolveFlip3dResolution
//    directly; the WebGPU site reads the created device's
//    limit; the WebGL site reads the probed MAX_TEXTURE_SIZE.
//  - the decision record: set/get roundtrip, the status fields
//    helper mirrors it, the narrow-band fields ride separately
//    (raw count + state, never inside the estimate totals),
//    and context loss is its own field.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(join(tmpdir(), 'u43a-wiring-'));
const bundlePath = join(outDir, 'bundle.mjs');
const entryPath = join(outDir, 'entry.ts');
writeFileSync(entryPath, `
export {
  decideFlip3dResolution, resolveFlip3dResolution, flip3dResolutionAssets,
  resolveFlip3dResolutionWiring, estimateFlip3dBudgetAssets, flip3dTierBudgetBytes,
  setFlip3dDecisionRecord, getFlip3dDecisionRecord, setFlip3dNarrowBandCells,
  setFlip3dContextLost, flip3dDecisionStatusFields, getFlip3dRuntimeStatus,
  FLIP3D_EXTENDED_RESOLUTION_ENABLED,
} from ${JSON.stringify(join(root, 'lib/flip3d.ts'))};
export { geometryBytes } from ${JSON.stringify(join(root, 'lib/gpuStateAccounting.ts'))};
`);
execFileSync(join(root, 'node_modules/.bin/esbuild'), [
  entryPath, '--bundle', '--format=esm', '--platform=node', `--outfile=${bundlePath}`,
], { stdio: 'inherit' });
const M = await import(bundlePath);

let checks = 0;
const eq = (a, b, msg) => { assert.equal(a, b, msg); checks += 1; };
const ok = (v, msg) => { assert.ok(v, msg); checks += 1; };

const TIERS = ['entry', 'standard', 'high', 'flagship'];
const ACTIVE = { gpgpuFlipMode: '3d', gpgpuFlipEnabled: true, gpgpuFluidEnabled: true };
const SUPPORT_OK = { ready: true, colorBufferFloat: true };
const wire = (over) => M.resolveFlip3dResolutionWiring({
  config: { ...ACTIVE, gpgpuFlip3dResolution: 0 },
  tier: 'flagship',
  route: 'webgl',
  support: SUPPORT_OK,
  maxTexture2D: 16384,
  particleTexSize: 1024,
  extendedEnabled: false,
  ...over,
});

// ---- fail-closed state -------------------------------------------
eq(M.FLIP3D_EXTENDED_RESOLUTION_ENABLED, false, 'S3 constant stays false (the S2 key is the switch now)');
for (const tier of TIERS) {
  eq(M.flip3dTierBudgetBytes(tier), tier === 'flagship' ? 1993220784 : null,
    `tier budget slot (J-3: flagship only): ${tier}`);
}

// ---- N-3: key off = the legacy rule, both routes ------------------
for (const tier of TIERS) {
  for (const override of [0, 32, 48, 50, 64, 96, 97, 128, 999]) {
    const expected = M.resolveFlip3dResolution(tier, override);
    for (const route of ['webgl', 'webgpu']) {
      const w = wire({
        config: { ...ACTIVE, gpgpuFlip3dResolution: override },
        tier,
        route,
        ...(route === 'webgpu' ? { support: undefined } : {}),
      });
      eq(w.decision.resolved, expected, `N-3 resolved tier=${tier} override=${override} route=${route}`);
      eq(w.extendedEnabled, false, 'N-3 extended stays off');
      eq(w.extendedBlockedReason, '', 'N-3 no blocked reason while the key is off');
      eq(w.tierBudgetBytes, tier === 'flagship' ? 1993220784 : null,
        'N-3 tier budget slot (J-3: flagship only)');
      eq(w.remainingBudgetBytes,
        tier === 'flagship' ? 1993220784 - w.estimate.otherBytes : null,
        'N-3 remaining budget (J-3: flagship only)');
    }
  }
}

// ---- N-1: key on + 128: blocked without a budget number; -------
// ---- flagship opens now that J-3 landed its number -------------
for (const tier of TIERS) {
  const w = wire({
    config: { ...ACTIVE, gpgpuFlip3dResolution: 128 },
    tier,
    extendedEnabled: true,
  });
  if (tier === 'flagship') {
    // J-3 landed the flagship budget: in this fixture the
    // remaining budget (1,993,220,784 - 1,059,848,192 =
    // 933,372,592) clears the grid faces (369,098,752) and the
    // device limit is 16384, so both gates pass and 128 opens.
    eq(w.extendedEnabled, true, 'N-1 flagship: wiring opens the extended path (J-3)');
    eq(w.extendedBlockedReason, '', 'N-1 flagship: no blocked reason (J-3)');
    eq(w.decision.resolved, 128, 'N-1 flagship: resolved = 128 (J-3)');
    eq(w.decision.reason, '', 'N-1 flagship: decision reason (J-3)');
  } else {
    eq(w.extendedEnabled, false, `N-1 wiring closes the extended path tier=${tier}`);
    eq(w.extendedBlockedReason, 'budget-unavailable', `N-1 blocked reason tier=${tier}`);
    eq(w.decision.resolved, M.resolveFlip3dResolution(tier, 128), `N-1 resolved = tier default tier=${tier}`);
    eq(w.decision.reason, 'extended-disabled', `N-1 decision reason tier=${tier}`);
  }
}
// The WebGPU route (no support consulted, J-5): flagship opens
// there too — the H-8 both-routes estimate still leaves
// 1,993,220,784 - 1,529,610,240 = 463,610,544 of remaining
// budget, above the grid faces (369,098,752).
{
  const w = wire({
    config: { ...ACTIVE, gpgpuFlip3dResolution: 128 },
    route: 'webgpu',
    support: undefined,
    maxTexture2D: 8192,
    extendedEnabled: true,
  });
  eq(w.extendedBlockedReason, '', 'N-1 webgpu: no blocked reason (J-3)');
  eq(w.decision.resolved, 128, 'N-1 webgpu resolved = 128 (J-3)');
}
// An unknown >96 value is not an extended candidate: its own
// reason stands, no budget blockage is claimed.
{
  const w = wire({
    config: { ...ACTIVE, gpgpuFlip3dResolution: 999 },
    extendedEnabled: true,
  });
  eq(w.extendedBlockedReason, '', 'unknown override: no blocked reason');
  eq(w.decision.reason, 'unknown-override', 'unknown override: decision reason');
  eq(w.decision.resolved, 64, 'unknown override: tier default');
}

// ---- the guards never refuse a legacy request ---------------------
{
  const w = wire({
    config: { ...ACTIVE, gpgpuFlip3dResolution: 96 },
    extendedEnabled: true,
  });
  eq(w.decision.resolved, 96, 'flagship manual 96 stays 96 with the key on');
  eq(w.decision.reason, '', 'flagship manual 96: no reason');
  eq(w.extendedBlockedReason, '', 'flagship manual 96: no blocked reason');
}

// ---- N-2 / N-4: the estimate counts the whole §4-2 table ---------
const est = (over) => M.estimateFlip3dBudgetAssets({
  resolution: 128, particleTexSize: 1024, route: 'webgl',
  reseedEnabled: false, ribbonEnabled: false, ...over,
});
const item = (e, role) => e.items.find((i) => i.role === role);
{
  const base = est({});
  const gridBytes = M.flip3dResolutionAssets(128).reduce((s, a) => s + a.bytes, 0);
  eq(gridBytes, 369098752, '§4-2 grid faces at 128 = 352 MiB');
  eq(base.items.filter((i) => i.countedByDecision).reduce((s, i) => s + i.bytes, 0), gridBytes,
    'countedByDecision = the grid faces only');
  eq(item(base, 'affine').bytes, 100663296, 'affine pair at texSize 1024 = 96 MiB');
  eq(item(base, 'main-pools').bytes, 83886080, 'main pools at texSize 1024 = 80 MiB');
  eq(item(base, 'tube-trajectory').bytes, 1048576 * 704, 'tube + trajectory ring = 704 B per particle');
  eq(item(base, 'secondary-pools').bytes, 1310720, 'secondary pools = 1.25 MiB');
  // U4-3a2: the standing assets, group A (already registered).
  eq(item(base, 'sort').bytes, 33554432, 'sort pair at texSize 1024 = 32 MiB');
  eq(item(base, 'aux-pool').bytes, 1048576, 'aux pool = 1 MiB');
  eq(item(base, 'fluid-2d').bytes, 131072, '2D fluid pair = 128 KiB');
  eq(item(base, 'flip-2d').bytes, 131072, '2D FLIP pair = 128 KiB');
  eq(item(base, 'aux-inherit').bytes, 262144, 'aux inheritance target = 256 KiB');
  // Group B (registered from U4-3a2 on).
  eq(item(base, 'birth-tag').bytes, 33554432, 'birth tag pair at texSize 1024 = 32 MiB');
  eq(item(base, 'init-pos').bytes, 16777216, 'initial positions at texSize 1024 = 16 MiB');
  eq(item(base, 'spawn-order').bytes, 16777216, 'spawn order at texSize 1024 = 16 MiB');
  eq(item(base, 'draw-points').bytes, 20971520, 'point-draw geometry = 20 B per particle');
  eq(item(base, 'flip3d-splat-points').bytes, 12582912, '3D FLIP deposit points = 12 B per particle');
  const sumOf = (roles) => roles.reduce((s, role) => s + item(base, role).bytes, 0);
  const GROUP_A = ['sort', 'aux-pool', 'fluid-2d', 'flip-2d', 'aux-inherit'];
  const GROUP_B = ['birth-tag', 'init-pos', 'spawn-order', 'draw-points', 'flip3d-splat-points'];
  eq(sumOf(GROUP_A), 35127296, 'group A total');
  eq(sumOf(GROUP_B), 100663296, 'group B total');
  for (const role of [...GROUP_A, ...GROUP_B]) {
    eq(item(base, role).registered, true, `standing asset is registered: ${role}`);
    eq(item(base, role).countedByDecision, false, `standing asset is not a grid face: ${role}`);
  }
  eq(base.totalBytes, 1428946944, 'base estimate total');
  eq(base.otherBytes, base.totalBytes - gridBytes, 'otherBytes = total - grid faces');
  // N-4: the registered / unregistered split.
  eq(base.registeredBytes + base.unregisteredBytes, base.totalBytes, 'split sums to the total');
  eq(base.unregisteredBytes, item(base, 'tube-trajectory').bytes, 'only the tube/ring is unregistered in the base set');
  eq(base.unregisteredBytes, 738197504, 'unregistered amount in the base set');
  eq(base.registeredBytes, 690749440, 'registered amount in the base set');
  eq(item(base, 'grid:velA').registered, true, 'grid faces are registered');
  eq(item(base, 'tube-trajectory').registered, false, 'tube/ring is NOT in the registry');
  // N-2: each toggle moves the total by exactly its own item.
  const reseed = est({ reseedEnabled: true });
  eq(item(reseed, 'reseed').bytes, 471999152, 'reseed helper at 128 / texSize 1024 = 450.13 MiB');
  eq(reseed.totalBytes - base.totalBytes, 471999152, 'reseed toggle adds exactly its item');
  eq(item(reseed, 'reseed').registered, true, 'reseed helper is registered');
  const ribbon = est({ ribbonEnabled: true });
  eq(item(ribbon, 'ribbon').bytes, 1048576 * 88, 'ribbon = 88 B per particle');
  eq(ribbon.totalBytes - base.totalBytes, 1048576 * 88, 'ribbon toggle adds exactly its item');
  const gpu = est({ route: 'webgpu' });
  eq(item(gpu, 'webgpu-grid').bytes, 469762048, 'webgpu grid duplication = 14 single faces');
  eq(gpu.totalBytes - base.totalBytes, 469762048, 'webgpu route adds exactly its item');
  eq(item(gpu, 'webgpu-grid').registered, true, 'webgpu grid is registered');
  // The wiring carries the same estimate (at the requested size).
  const w = wire({ config: { ...ACTIVE, gpgpuFlip3dResolution: 128, gpgpuFlipReseedEnabled: true } });
  eq(w.estimate.totalBytes, reseed.totalBytes, 'wiring estimate = estimate at the requested resolution');
}

// ---- U4-3a2: the budget and the estimate move together -----------
{
  const judge = (route, reseedOn, ribbonOn) => wire({
    config: {
      ...ACTIVE, gpgpuFlip3dResolution: 128,
      gpgpuFlipReseedEnabled: reseedOn, gpgpuRibbonEnabled: ribbonOn,
    },
    route,
    ...(route === 'webgpu' ? { support: undefined } : {}),
    extendedEnabled: true,
  });
  const full = judge('webgl', true, true);
  eq(full.estimate.totalBytes, 1993220784, 'WebGL full load: estimate total');
  eq(full.estimate.totalBytes, full.tierBudgetBytes, 'WebGL full load: estimate = budget (slack 0)');
  eq(full.decision.resolved, 128, 'WebGL full load: 128 passes');
  eq(full.decision.reason, '', 'WebGL full load: no reason');
  for (const ribbonOn of [false, true]) {
    const closed = judge('webgpu', true, ribbonOn);
    eq(closed.decision.resolved, 64, `WebGPU + reseed stays closed ribbon=${ribbonOn}`);
    eq(closed.decision.reason, 'over-budget', `WebGPU + reseed reason ribbon=${ribbonOn}`);
  }
}

const read = (p) => readFileSync(join(root, p), 'utf8');

// ---- U4-3a2: group B is in the registry, paired with disposal ----
{
  const sources = {
    'components/useGpgpuRuntime.ts': ['birthTag:a', 'birthTag:b', 'seed:initPos', 'seed:spawnOrder'],
    'components/useGpgpuDrawAssets.ts': ['draw:points'],
    'components/sceneGpgpuSystem.tsx': ['flip3d:splatPoints'],
  };
  for (const [path, ids] of Object.entries(sources)) {
    const src = read(path);
    for (const id of ids) {
      ok(src.includes(`registerGpuState('${id}', `), `registered: ${id}`);
      ok(src.includes(`unregisterGpuState('${id}')`), `unregistered: ${id}`);
    }
  }
  eq(M.geometryBytes({
    attributes: { position: { array: new Float32Array(30) }, aTexCoord: { array: new Float32Array(20) } },
    index: null,
  }), 200, 'geometryBytes: attributes, no index');
  eq(M.geometryBytes({
    attributes: { position: { array: new Float32Array(9) } },
    index: { array: new Uint16Array(3) },
  }), 42, 'geometryBytes: attributes plus index');
}

// ---- T4: the call sites decide through the wiring -----------------
{
  const runtime = read('components/useGpgpuRuntime.ts');
  ok(runtime.includes('resolveFlip3dResolutionWiring('), 'T4 webgl call site uses the wiring');
  ok(!runtime.includes('resolveFlip3dResolution('), 'T4 webgl call site: no direct legacy-rule call');
  ok(runtime.includes('getMaxTextureSize()'), 'T4 webgl call site reads the probed MAX_TEXTURE_SIZE');
  ok(runtime.includes('setFlip3dDecisionRecord(flip3dWiring'), 'T4 webgl call site publishes the decision record');
  ok(runtime.includes('Boolean(config.gpgpuFlip3dExtendedResolutionEnabled)'), 'T4 webgl call site reads the S2 key');
  const passes = read('components/gpgpuSimulationPasses.ts');
  ok(passes.includes('resolveFlip3dResolutionWiring('), 'T4 webgpu call site uses the wiring');
  ok(!passes.includes('resolveFlip3dResolution('), 'T4 webgpu call site: no direct legacy-rule call');
  ok(passes.includes('getLatestWebgpuDevice()?.limits.maxTextureDimension2D'), 'T4 webgpu limit = the created device limit');
  ok(passes.includes('Boolean(config.gpgpuFlip3dExtendedResolutionEnabled)'), 'T4 webgpu call site reads the S2 key');
}

// ---- W-3: the 128 opening -----------------------------------------
{
  const catalog = read('lib/parameterCatalog.ts');
  ok(/gpgpuFlip3dResolution'[^}]*max: 128/.test(catalog), 'catalog max is 128');
  const panel = read('components/controlPanelGlobalDisplayGpgpuForcesMaps.tsx');
  ok(panel.includes('max={128}'), 'panel slider max is 128');
  ok(panel.includes("updateConfig('gpgpuFlip3dExtendedResolutionEnabled'"), 'panel has the extended toggle');
  ok(read('lib/appStateDefaultGpgpu.ts').includes('gpgpuFlip3dExtendedResolutionEnabled: false'),
    'the S2 key defaults to false');
  ok(read('types/configGpgpu.ts').includes('gpgpuFlip3dExtendedResolutionEnabled: boolean'),
    'the S2 key is typed');
  ok(read('lib/parameterDescriptions.ts').includes('gpgpuFlip3dExtendedResolutionEnabled'),
    'the S2 key has a JA description');
  ok(read('lib/parameterDescriptionsEn.ts').includes('gpgpuFlip3dExtendedResolutionEnabled'),
    'the S2 key has an EN description');
}

// ---- the decision record & the status fields -----------------------
{
  const initial = M.getFlip3dRuntimeStatus();
  eq(initial.narrowBandCells, null, 'status: narrow-band count starts null');
  eq(initial.narrowBandState, 'unobserved', 'status: narrow-band state starts unobserved');
  eq(initial.contextLost, null, 'status: context loss starts unobserved (null)');
  const w = wire({ config: { ...ACTIVE, gpgpuFlip3dResolution: 128 }, extendedEnabled: true });
  M.setFlip3dDecisionRecord(w, w.decision.resolved);
  const rec = M.getFlip3dDecisionRecord();
  eq(rec.requested, 128, 'record: requested');
  eq(rec.resolved, 128, 'record: resolved');
  eq(rec.allocated, 128, 'record: allocated');
  eq(rec.route, 'webgl', 'record: route');
  eq(rec.reason, '', 'record: decision reason');
  eq(rec.extendedBlockedReason, '', 'record: blocked reason kept apart');
  eq(rec.estimateTotalBytes, w.estimate.totalBytes, 'record: estimate total');
  eq(rec.estimateRegisteredBytes + rec.estimateUnregisteredBytes, rec.estimateTotalBytes,
    'record: estimate split sums');
  const fields = M.flip3dDecisionStatusFields();
  eq(fields.requested, 128, 'status fields mirror the record (requested)');
  eq(fields.narrowBandCells, null, 'status fields: narrow-band still unobserved');
  // The narrow-band receiving side: raw count + state, and the
  // estimate totals do not move (the count never enters them).
  M.setFlip3dNarrowBandCells(12345, 'observed');
  const after = M.flip3dDecisionStatusFields();
  eq(after.narrowBandCells, 12345, 'narrow-band count is the raw cell number');
  eq(after.narrowBandState, 'observed', 'narrow-band state rides beside the count');
  eq(after.estimateTotalBytes, rec.estimateTotalBytes, 'narrow-band never enters the estimate totals');
  M.setFlip3dNarrowBandCells(null, 'off');
  eq(M.getFlip3dDecisionRecord().narrowBandState, 'off', 'narrow-band off state');
  M.setFlip3dContextLost(true);
  eq(M.getFlip3dDecisionRecord().contextLost, true, 'context loss is its own field');
}

console.log(`u43a-flip3d-wiring: ${checks} checks ALL PASS`);

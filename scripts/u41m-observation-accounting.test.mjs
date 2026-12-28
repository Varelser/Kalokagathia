// U4-1m dedicated test: the quantity-B record, the reseed
// accounting and the FLIP 3D residency readout.
//
//  - quantity B: four values kept apart per route; allocation is
//    not a step; a rebuild or teardown restarts the stepped side;
//    counted only when all four agree with no fallback reason; an
//    automatic request (0) is compared by its effective value.
//    An anisotropic grid carries its three axes and their product
//    side by side; equal axes give exactly the cubic record.
//  - the scene's quantity B: one value out of a list of readings;
//    a grid is counted once whichever routes stepped it, and only
//    for steps inside the interval. 96 is checked against its
//    atlas (the size where empty tiles tell cells from pixels),
//    and a 2D run does not reach.
//  - reseed: the REAL ensure / dispose functions register one
//    entry per live target, together equal to the budget estimate;
//    a pool size change replaces them; the disposal removes them.
//  - residency: both routes' bytes are told apart, and the G4
//    frame's recorded figures are reproduced from the product's
//    own layout tables.
//  - G3: the FLIP target effect does not depend on texSize, so
//    the affine pair keeps its size (measured in the running app;
//    pinned here so that a change of the dependency list also
//    reopens the accounting scope).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = join(mkdtempSync(join(tmpdir(), 'u41m-')), 'bundle.mjs');
await build({
  stdin: {
    contents: `
      export * from './lib/flip3dQuantityB.ts';
      export * from './lib/gpuStateAccounting.ts';
      export {
        resolveFlip3dResolutionWiring, estimateFlip3dBudgetAssets, flip3dResolutionAssets,
        flip3dDecisionStatusFields, setFlip3dDecisionRecord, getFlip3dRuntimeStatus,
      } from './lib/flip3d.ts';
      export { pyroGridAtlasSize } from './lib/pyroGrid.ts';
      export { installBenchSurface, uninstallBenchSurface } from './lib/benchPack.ts';
      export { ensureFlip3dReseedTargets, disposeFlip3dReseedTargets, flip3dReseedTargetEntries } from './components/gpgpuFlip3dReseedPasses.ts';
      export { disposeFlip3dTargets } from './components/gpgpuFlip3dPasses.ts';
    `,
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
const M = await import(pathToFileURL(outfile).href);

let checks = 0;
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks += 1; };
const ok = (v, msg) => { assert.ok(v, msg); checks += 1; };

const wire = (resolution, route, over = {}) => M.resolveFlip3dResolutionWiring({
  config: { gpgpuFlipMode: '3d', gpgpuFlipEnabled: true, gpgpuFluidEnabled: true, gpgpuFlip3dResolution: resolution },
  tier: 'flagship', route, maxTexture2D: 16384, particleTexSize: 256, extendedEnabled: false, ...over,
});
const four = (r) => [r.requested, r.resolved, r.allocated, r.stepped];

// ---- quantity B ----------------------------------------------------
eq(four(M.getFlip3dQuantityB('webgl')), [0, 0, 0, 0], 'the record starts empty');
eq(M.flip3dQuantityBCounted(M.getFlip3dQuantityB('webgl')), false, 'an empty record does not count (0 = 0 = 0 = 0)');
{
  const w = wire(96, 'webgl');
  ok(M.recordFlip3dGridDecision(w) === w, 'recording hands the same wiring back');
  eq(four(M.getFlip3dQuantityB('webgl')), [96, 96, 0, 0], 'a decision is not an allocation');
  M.noteFlip3dGridAllocated('webgl', 96);
  eq(four(M.getFlip3dQuantityB('webgl')), [96, 96, 96, 0], 'an allocation is not a step');
  eq(M.flip3dQuantityBCounted(M.getFlip3dQuantityB('webgl')), false, 'an allocation-only run does not count');
  M.noteFlip3dGridStepped('webgl', 96, 3);
  const r = M.getFlip3dQuantityB('webgl');
  eq(four(r), [96, 96, 96, 96], 'the step completes the four values');
  eq(r.framesStepped, 3, 'the step counter is carried');
  eq(M.flip3dQuantityBCounted(r), true, 'four equal values without a reason count');
  for (const key of ['requested', 'resolved', 'allocated', 'stepped']) {
    eq(M.flip3dQuantityBCounted({ ...r, [key]: 64 }), false, `a differing ${key} does not count`);
  }
  eq(M.flip3dQuantityBCounted({ ...r, reason: 'over-budget' }), false, 'a decision reason does not count');
  eq(M.flip3dQuantityBCounted({ ...r, extendedBlockedReason: 'budget-unavailable' }), false, 'a blocked reason does not count');
  eq(four(M.getFlip3dQuantityB('webgpu')), [0, 0, 0, 0], 'the other route is untouched');
  M.noteFlip3dGridAllocated('webgl', 64);
  eq([M.getFlip3dQuantityB('webgl').stepped, M.getFlip3dQuantityB('webgl').framesStepped], [0, 0], 'a rebuilt grid has not stepped');
  r.allocated = 1;
  eq(M.getFlip3dQuantityB('webgl').allocated, 64, 'a reading is a copy');
}
{
  // Automatic: resolved by the tier rule, with its reason.
  M.recordFlip3dGridDecision(wire(0, 'webgl'));
  M.noteFlip3dGridAllocated('webgl', 64);
  M.noteFlip3dGridStepped('webgl', 64, 1);
  const r = M.getFlip3dQuantityB('webgl');
  eq(four(r), [0, 64, 64, 64], 'automatic: the request stays 0');
  eq(r.reason, 'auto-tier-default', 'automatic: the reason is recorded');
  eq(M.flip3dQuantityBCounted(r), true, 'automatic counts by its effective value');
}
// Automatic on both routes and every tier (J-2: 32 / 48 / 64).
for (const route of ['webgl', 'webgpu']) {
  for (const [tier, n] of [['entry', 32], ['standard', 48], ['high', 64], ['flagship', 64]]) {
    const at = `automatic ${route}/${tier}`;
    const counted = () => M.flip3dQuantityBCounted(M.getFlip3dQuantityB(route));
    M.noteFlip3dGridAllocated(route, 0);
    M.recordFlip3dGridDecision(wire(0, route, { tier }));
    eq([...four(M.getFlip3dQuantityB(route)), counted()], [0, n, 0, 0, false], `${at}: a decision alone does not count`);
    M.noteFlip3dGridAllocated(route, n);
    eq(counted(), false, `${at}: an allocation alone does not count`);
    M.noteFlip3dGridStepped(route, n, 1);
    const r = M.getFlip3dQuantityB(route);
    eq([...four(r), r.reason, counted()], [0, n, n, n, 'auto-tier-default', true], `${at}: the tier default counts once stepped`);
    const side = M.buildFlip3dStateReport([], M.getGpuStateAccountingSnapshot()).quantityB[route];
    eq([side.requested, side.steppedCells, side.counted], [0, n ** 3, true], `${at}: the report counts it and keeps the request at 0`);
    for (const key of ['resolved', 'allocated', 'stepped']) {
      eq(M.flip3dQuantityBCounted({ ...r, [key]: 96 }), false, `${at}: a differing ${key} does not count`);
    }
    for (const reason of ['', 'inactive', 'unsupported-float', 'unknown-override', 'over-tier-cap', 'over-device-limit', 'over-budget', 'extended-disabled']) {
      eq(M.flip3dQuantityBCounted({ ...r, reason }), false, `${at}: reason '${reason}' does not count`);
    }
    eq(M.flip3dQuantityBCounted({ ...r, extendedBlockedReason: 'budget-unavailable' }), false, `${at}: a blocked reason does not count`);
    eq(M.flip3dQuantityBCounted({ ...r, requested: n }), false, `${at}: the automatic reason does not excuse an explicit request`);
    M.noteFlip3dGridAllocated(route, 0);
    eq(counted(), false, `${at}: a teardown stops the count`);
  }
}
eq([M.flip3dLogicalCells(48), M.flip3dLogicalCells(0)], [110592, 0], 'logical cells = N^3');

// ---- quantity B: anisotropic grids ----------------------------------
{
  // The product decides cubes only, so the decision is spelled by hand.
  const decide = (requested, resolved = requested) => M.recordFlip3dGridDecision({
    decision: { requested, resolved, route: 'webgl', reason: '' }, extendedBlockedReason: '',
  });
  const report = () => M.buildFlip3dStateReport([], M.getGpuStateAccountingSnapshot()).quantityB.webgl;
  const run = (size) => {
    decide(size);
    M.noteFlip3dGridAllocated('webgl', size);
    M.noteFlip3dGridStepped('webgl', size, 2);
    return report();
  };
  const axes = [128, 64, 96];
  decide(axes);
  M.noteFlip3dGridAllocated('webgl', axes);
  eq([report().allocated, report().stepped, report().steppedCells, report().counted], [[128, 64, 96], 0, 0, false], 'anisotropic: an allocation is not a step');
  const r = run(axes);
  eq([r.stepped, r.steppedCells], [[128, 64, 96], 786432], 'anisotropic: the three axes and their product side by side');
  eq(four(r), [axes, axes, axes, axes], 'anisotropic: each of the four values keeps its axes');
  eq(r.counted, true, 'anisotropic: four equal triples count');
  eq(M.flip3dDecisionStatusFields('webgl').stepped, [128, 64, 96], 'anisotropic: the status carries the axes too');
  for (const key of ['requested', 'resolved', 'allocated', 'stepped']) {
    eq(M.flip3dQuantityBCounted({ ...r, [key]: [64, 128, 96] }), false, `anisotropic: ${key} with the same product on other axes does not count`);
    eq(M.flip3dQuantityBCounted({ ...r, [key]: 128 }), false, `anisotropic: ${key} as a cube of the longest axis does not count`);
  }
  for (const axis of [0, 1, 2]) {
    const other = axes.map((n, i) => (i === axis ? n + 32 : n));
    eq(M.flip3dQuantityBCounted({ ...r, stepped: other }), false, `anisotropic: a difference on axis ${axis} alone does not count`);
    const flat = axes.map((n, i) => (i === axis ? 0 : n));
    eq([M.flip3dLogicalCells(flat), run(flat).counted], [0, false], `a zero axis ${axis} has no cells and does not count`);
  }
  // A recorded triple is a copy, on the way in and on the way out.
  run(axes);
  axes[0] = 1;
  eq(report().stepped, [128, 64, 96], 'anisotropic: the record does not follow the caller\'s array');
  assert.throws(() => { report().stepped[0] = 1; }, TypeError);
  eq(report().stepped, [128, 64, 96], 'anisotropic: a reading cannot change the record');
  // Equal axes are the cubic form, field for field.
  const cube = run(96);
  eq([cube.stepped, cube.steppedCells, cube.counted], [96, 884736, true], 'a cube stays a plain number');
  eq(run([96, 96, 96]), cube, 'three equal axes give exactly the cubic report');
  eq(Object.keys(cube), ['route', 'requested', 'resolved', 'allocated', 'stepped', 'framesStepped', 'reason', 'extendedBlockedReason', 'steppedCells', 'counted'], 'the report has no new column');
}

// ---- quantity B: empty tiles are not cells ---------------------------
{
  // 32 / 48 / 64 / 128 fill their atlas exactly; only 96 leaves
  // tiles empty, so only 96 can catch a count taken in pixels.
  const atlas = M.pyroGridAtlasSize(96);
  eq([M.flip3dLogicalCells(96), atlas.width * atlas.height], [884736, 921600], '96: the logical cells, not the atlas pixels');
  M.recordFlip3dGridDecision(wire(96, 'webgl'));
  M.noteFlip3dGridAllocated('webgl', 96);
  const before = M.getFlip3dQuantityB('webgl');
  M.noteFlip3dGridStepped('webgl', 96, 1);
  const side = M.buildFlip3dStateReport([], M.getGpuStateAccountingSnapshot()).quantityB.webgl;
  eq([side.steppedCells, side.counted], [884736, true], '96: the report counts cells');
  eq(M.flip3dSceneQuantityB([before, M.getFlip3dQuantityB('webgl')]), { grid: 96, cells: 884736 }, '96: so does the scene value');
}

// ---- quantity B: one value per scene ---------------------------------
{
  const NONE = { grid: 0, cells: 0 };
  const read = () => [M.getFlip3dQuantityB('webgl'), M.getFlip3dQuantityB('webgpu')];
  const build = (route, n) => {
    M.recordFlip3dGridDecision(wire(n, route));
    M.noteFlip3dGridAllocated(route, n);
  };
  const step = (route, n, frames) => M.noteFlip3dGridStepped(route, n, frames);
  const clear = () => { M.noteFlip3dGridAllocated('webgl', 0); M.noteFlip3dGridAllocated('webgpu', 0); };

  eq(M.flip3dSceneQuantityB([]), NONE, 'scene: no reading, no value');

  // Both routes step the same grid: both sides are counted, and a
  // reader who adds them gets double. The scene value does not.
  clear();
  build('webgl', 48);
  build('webgpu', 48);
  const start = read();
  step('webgl', 48, 4);
  const middle = read();
  step('webgpu', 48, 7);
  const end = read();
  eq(end.map((r) => M.flip3dQuantityBCounted(r)), [true, true], 'dual: both routes read as counted');
  eq(end.reduce((sum, r) => sum + M.flip3dLogicalCells(r.stepped), 0), 2 * 110592, 'dual: adding the routes would double');
  const dual = [...start, ...middle, ...end];
  const frozen = JSON.stringify(dual);
  eq(M.flip3dSceneQuantityB(dual), { grid: 48, cells: 110592 }, 'dual: the scene counts the grid once');
  eq(M.flip3dSceneQuantityB([...start, ...end]), { grid: 48, cells: 110592 }, 'dual: once also when both stepped between two readings');
  eq(M.flip3dSceneQuantityB([...start, ...end].reverse().sort((a, b) => a.framesStepped - b.framesStepped)), { grid: 48, cells: 110592 }, 'dual: the order of the routes does not matter');
  eq(JSON.stringify(dual), frozen, 'scene: the readings are not modified');
  step('webgl', 48, 5);
  step('webgpu', 48, 8);
  eq(M.flip3dSceneQuantityB([...dual, ...read()]), { grid: 48, cells: 110592 }, 'scene: more readings of the same grid add nothing');

  // Only steps inside the interval count.
  eq(M.flip3dSceneQuantityB(end), NONE, 'interval: one reading per route shows no step');
  eq(M.flip3dSceneQuantityB([...end, ...end]), NONE, 'interval: a counter that stands still is not a step');
  build('webgl', 96);
  step('webgl', 96, 3);
  const idle = read();
  step('webgpu', 48, 9);
  eq(M.flip3dSceneQuantityB([...idle, ...read()]), { grid: 48, cells: 110592 }, 'interval: the larger grid that stepped earlier and idles now is not taken');

  // Grids of different sizes: the largest one, never the sum.
  const both = read();
  step('webgl', 96, 4);
  step('webgpu', 48, 10);
  const sizes = [...both, ...read()];
  eq(M.flip3dSceneQuantityB(sizes), { grid: 96, cells: 884736 }, 'different sizes: the largest, not the sum');
  eq(M.flip3dSceneQuantityB([sizes[1], sizes[0], sizes[3], sizes[2]]), { grid: 96, cells: 884736 }, 'different sizes: in either order');

  // A rebuild restarts the counter below, or on another size at,
  // the old count; both are steps of the new grid.
  const old = read();
  build('webgl', 64);
  eq(M.flip3dSceneQuantityB([...old, ...read()]), NONE, 'rebuild: an allocation alone does not reach');
  step('webgl', 64, 2);
  eq(M.flip3dSceneQuantityB([...old, ...read()]), { grid: 64, cells: 262144 }, 'rebuild: a lower counter is the new grid stepping');
  step('webgl', 64, 4);
  eq(M.flip3dSceneQuantityB([...old, ...read()]), { grid: 64, cells: 262144 }, 'rebuild: so is the same count on another size');

  // An automatic run reaches by its effective value.
  clear();
  M.recordFlip3dGridDecision(wire(0, 'webgl'));
  M.noteFlip3dGridAllocated('webgl', 64);
  const auto = read();
  step('webgl', 64, 5);
  eq(M.flip3dSceneQuantityB([...auto, ...read()]), { grid: 64, cells: 262144 }, 'automatic: stepping on the tier default reaches by its effective value');

  // Anisotropic: the axes and the product side by side.
  const axes = [128, 64, 96];
  const rec = (framesStepped) => ({
    route: 'webgl', requested: axes, resolved: axes, allocated: axes, stepped: framesStepped ? axes : 0,
    framesStepped, reason: '', extendedBlockedReason: '',
  });
  eq(M.flip3dSceneQuantityB([rec(0), rec(1)]), { grid: [128, 64, 96], cells: 786432 }, 'scene, anisotropic: the three axes and their product');

  // ---- 2D does not reach ----
  // The real decision for a 2D config: nothing is resolved.
  clear();
  const flat = wire(48, 'webgl', { config: { gpgpuFlipMode: '2d', gpgpuFlipEnabled: true, gpgpuFluidEnabled: true, gpgpuFlip3dResolution: 48 } });
  M.recordFlip3dGridDecision(flat);
  const twoD = M.getFlip3dQuantityB('webgl');
  eq([...four(twoD), twoD.reason], [48, 0, 0, 0, 'inactive'], '2D: requested, but nothing resolved, built or stepped');
  eq(M.flip3dQuantityBCounted(twoD), false, '2D: the route does not count');
  eq(M.flip3dSceneQuantityB([twoD, twoD]), NONE, '2D: the scene does not reach');
  // 3D first, then 2D. The WebGPU route stops recording in 2D, so
  // its last 3D record stays complete; it must not be taken.
  build('webgpu', 48);
  step('webgpu', 48, 6);
  const left = read();
  eq(M.flip3dQuantityBCounted(left[1]), true, '2D after 3D: the left-over WebGPU record still reads as counted');
  eq(M.flip3dSceneQuantityB([...left, ...read()]), NONE, '2D after 3D: a 2D interval does not reach');
  // Even a grid that somehow steps under a 2D decision is refused.
  M.noteFlip3dGridAllocated('webgl', 48);
  step('webgl', 48, 1);
  eq(M.flip3dSceneQuantityB([...left, ...read()]), NONE, '2D: a 2D decision never reaches');
  clear();
}

// ---- the status fields follow the stepping route --------------------
{
  M.setFlip3dDecisionRecord(wire(96, 'webgl'), 96);
  M.recordFlip3dGridDecision(wire(96, 'webgl'));
  M.noteFlip3dGridAllocated('webgl', 96);
  M.recordFlip3dGridDecision(wire(48, 'webgpu'));
  M.noteFlip3dGridAllocated('webgpu', 48);
  M.noteFlip3dGridStepped('webgpu', 48, 5);
  const gpu = M.flip3dDecisionStatusFields('webgpu');
  eq([...four(gpu), gpu.route], [48, 48, 48, 48, 'webgpu'], 'WebGPU status carries the WebGPU grid');
  const gl = M.flip3dDecisionStatusFields('webgl');
  eq([...four(gl), gl.route], [96, 96, 96, 0, 'webgl'], 'the idle WebGL grid reads as allocated, not stepped');
  const plain = M.flip3dDecisionStatusFields();
  eq([plain.requested, plain.resolved, plain.allocated, plain.route], [96, 96, 96, 'webgl'], 'no route = the decision record');
  const initial = M.getFlip3dRuntimeStatus();
  eq([initial.resolved, initial.stepped], [0, 0], 'the status starts with both new values at 0');
}

// ---- reseed accounting (real allocation functions) ------------------
const PREFIX = M.FLIP3D_RESEED_ACCOUNTING_PREFIX;
eq(PREFIX, 'flip3d:reseed:', 'the reseed id prefix');
const entry = () => {
  const own = M.listGpuStateEntries().filter((e) => e.id.startsWith(PREFIX));
  return own.length ? { count: own.length, bytes: own.reduce((s, e) => s + e.bytes, 0) } : null;
};
const estimate = (resolution, tex) => M.estimateFlip3dBudgetAssets({
  resolution, particleTexSize: tex, route: 'webgl', reseedEnabled: true, ribbonEnabled: false,
}).items.find((i) => i.role === 'reseed').bytes;
for (const n of [32, 48, 64, 96, 128]) {
  M.resetGpuStateAccounting();
  const size = M.pyroGridAtlasSize(n);
  const targets = { atlasWidth: size.width, atlasHeight: size.height, reseed: null };
  eq(entry(), null, `${n}: nothing is registered before the first enabled call`);
  const set = M.ensureFlip3dReseedTargets(targets, 64);
  const live = Object.values(set).flat().filter((v) => v && v.isWebGLRenderTarget);
  const shared = M.flip3dReseedTargetEntries(set);
  eq(new Set(shared.map(([, t]) => t)).size, live.length, `${n}: the shared list holds every target of the set`);
  eq(M.listGpuStateEntries(), shared.map(([role, t]) => ({ id: `${PREFIX}${role}`, category: 'solver-state', bytes: t.width * t.height * 16 })), `${n}: one entry per target, with its own bytes`);
  eq(entry().count, live.length, `${n}: no two targets share an id`);
  eq(entry().bytes, live.reduce((s, t) => s + t.width * t.height * 16, 0), `${n}: total = the live targets`);
  eq(entry().bytes, estimate(n, 64), `${n}: total = the budget estimate`);
  ok(M.ensureFlip3dReseedTargets(targets, 64) === set, `${n}: the same pool size keeps the set`);
  let disposed = 0;
  for (const t of live) t.addEventListener('dispose', () => { disposed += 1; });
  M.ensureFlip3dReseedTargets(targets, 128);
  eq(disposed, live.length, `${n}: a pool size change disposes the whole old set`);
  eq(entry().bytes, estimate(n, 128), `${n}: and the entries are replaced at the new size`);
  eq(M.listGpuStateEntries().length, live.length, `${n}: still one entry per target, no double count`);
  M.disposeFlip3dReseedTargets(targets);
  eq([entry(), targets.reseed], [null, null], `${n}: the disposal removes the entries`);
  eq(M.listGpuStateEntries(), [], `${n}: every one of them`);
}

// ---- residency and the G4 figures -----------------------------------
{
  M.resetGpuStateAccounting();
  const none = M.flip3dResidency([]);
  eq([none.dual, none.webgl.bytes, none.webgpu.bytes], [false, 0, 0], 'empty registry');
  for (const a of M.flip3dResolutionAssets(48)) M.registerGpuState(`flip3d:${a.role}`, 'field', a.bytes);
  const affine = 256 * 3 * 256 * 16;
  M.registerGpuState('flip3d:affineA', 'solver-state', affine);
  M.registerGpuState('flip3d:affineB', 'solver-state', affine);
  M.registerGpuState('main:posA', 'position', 1000);
  const gl = M.flip3dResidency(M.listGpuStateEntries());
  eq([gl.dual, gl.webgl.entries], [false, 12], 'WebGL alone is not dual');
  eq([gl.webgl.gridBytes, gl.webgl.affineBytes, gl.webgl.reseedBytes], [19464192, 6291456, 0], 'WebGL split at 48 / texSize 256');
  const size = M.pyroGridAtlasSize(48);
  M.registerGpuState('wgpu:flipGrid', 'grid', 14 * size.width * size.height * 16);
  M.registerGpuState(`${PREFIX}count`, 'solver-state', 70);
  M.registerGpuState(`${PREFIX}reduce0`, 'solver-state', 7);
  const both = M.flip3dResidency(M.listGpuStateEntries());
  eq([both.dual, both.webgl.reseedBytes], [true, 77], 'both grids at once = dual; reseed has its own column');
  eq(both.webgl.bytes, both.webgl.gridBytes + both.webgl.affineBytes + both.webgl.reseedBytes, 'the WebGL split sums');
  // G4: gridBytes main 30,212,096 - control 5,439,488.
  eq(both.webgpu.bytes, 30212096 - 5439488, 'wgpu:flipGrid = the G4 grid-category difference');
  const wgpuOnly = M.flip3dResidency([{ id: 'wgpu:flipGrid', category: 'grid', bytes: 5 }]);
  eq(wgpuOnly.dual, false, 'WebGPU alone is not dual');
  // The product surface returns the same reading.
  globalThis.window = {};
  M.installBenchSurface();
  const report = globalThis.window.__kaloBench.flip3dState();
  const snap = globalThis.window.__kaloBench.stateAccounting();
  eq(report.residency, both, 'bench surface: residency');
  eq([report.accounting.entries, report.accounting.totalBytes], [snap.entries, snap.totalBytes], 'bench surface: same totals as stateAccounting()');
  eq([report.quantityB.webgpu.steppedCells, report.quantityB.webgpu.counted], [110592, true], 'bench surface: quantity B');
  M.uninstallBenchSurface();
  delete globalThis.window;
}

// ---- wiring pins ----------------------------------------------------
{
  const read = (p) => readFileSync(join(root, p), 'utf8');
  const runtime = read('components/useGpgpuRuntime.ts');
  const at = runtime.indexOf('flip3dRef.current = createFlip3dTargets(');
  const deps = /\}, \[([^\]]*)\]\);/.exec(runtime.slice(at))[1];
  eq(deps, 'gl, flip3dResolution, pyroSupport.floatLinearFiltering', 'G3: the FLIP target effect does not follow texSize');
  ok(runtime.includes('recordFlip3dGridDecision(flip3dWiring)'), 'WebGL decision is recorded');
  ok(runtime.includes("noteFlip3dGridAllocated('webgl', targets.resolution)"), 'WebGL allocation is recorded from the built targets');
  ok(runtime.includes("noteFlip3dGridAllocated('webgl', 0)"), 'WebGL teardown is recorded');
  ok(read('components/gpgpuFlip3dPasses.ts').includes("noteFlip3dGridStepped('webgl', targets.resolution, targets.framesStepped)"), 'WebGL step is recorded');
  ok(read('components/gpgpuSimulationPasses.ts').includes('recordFlip3dGridDecision(resolveFlip3dResolutionWiring('), 'WebGPU decision is recorded');
  const wgpu = read('lib/webgpuCompute.ts');
  ok(wgpu.includes("noteFlip3dGridAllocated('webgpu', resolution)"), 'WebGPU allocation is recorded');
  ok(wgpu.includes("noteFlip3dGridAllocated('webgpu', 0)"), 'WebGPU teardown is recorded');
  ok(wgpu.includes("noteFlip3dGridStepped('webgpu', grid.resolution, grid.framesStepped)"), 'WebGPU step is recorded');
}

console.log(`u41m-observation-accounting: ${checks} checks ALL PASS`);

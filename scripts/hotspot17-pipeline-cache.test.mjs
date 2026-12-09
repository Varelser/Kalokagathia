// HOTSPOT-17 tests: per-device WebGPU pipeline cache.
//
// (a) Key identity: identical (device, WGSL, entry point,
//     layout) requests return the SAME pipeline object; a
//     request differing in any single element returns a
//     DIFFERENT object. Layout keys are derived canonically
//     from the descriptor data, so field order in the source
//     object does not matter but every field value does.
// (b) State recreation: repeated initWebGPUCompute / DEM /
//     MPM state recreation / createPbrRenderer on one mock
//     device performs createShaderModule /
//     createComputePipeline (and layout creation) only for
//     the first creation.
// (c) Device loss clears the cache; the entry cap evicts.
//
// Run on Mac mini inside a product-tree copy with the unit's
// files overlaid:  node tests/hotspot17-pipeline-cache.test.mjs
// (ROOT is the tree root = this file's parent directory's parent
// when placed in tests/ of the gate copy; HS17_ROOT can point
// at the tree root explicitly.)
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = process.env.HS17_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, `.hs17-test-bundle-${process.pid}.mjs`);
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures++;
};

// NOTE (integration fix, HOTSPOT-17 landing): the stub must
// carry the FULL GPUBufferUsage flag set. With allowJs, tsc
// infers the global's type from this assignment; a partial
// stub made GPUBufferUsage.INDIRECT "possibly undefined"
// program-wide and broke tsc on pre-existing product lines
// (the HS-03 sparse buffer and webgpuFreeList). Values are
// the WebGPU spec constants.
globalThis.GPUBufferUsage = { MAP_READ: 0x01, MAP_WRITE: 0x02, COPY_SRC: 0x04, COPY_DST: 0x08, INDEX: 0x10, VERTEX: 0x20, UNIFORM: 0x40, STORAGE: 0x80, INDIRECT: 0x100, QUERY_RESOLVE: 0x200 };
globalThis.GPUTextureUsage = { TEXTURE_BINDING: 0x02, COPY_DST: 0x08, COPY_SRC: 0x04, RENDER_ATTACHMENT: 0x10 };
globalThis.GPUShaderStage = { COMPUTE: 0x4, VERTEX: 0x1, FRAGMENT: 0x2 };
globalThis.GPUMapMode = { READ: 0x1, WRITE: 0x2 };

function makeMockDevice() {
  const counts = { createShaderModule: 0, createComputePipeline: 0, createBindGroupLayout: 0, createPipelineLayout: 0, createBuffer: 0, createTexture: 0, createBindGroup: 0 };
  let nextId = 1;
  const device = {
    counts,
    lost: new Promise(() => {}),
    limits: { maxStorageBuffersPerShaderStage: 8192, maxStorageBufferBindingSize: 1 << 30 },
    onuncapturederror: null,
    queue: { writeBuffer() {}, writeTexture() {}, submit() {}, onSubmittedWorkDone: () => Promise.resolve() },
    createBuffer: () => { counts.createBuffer++; return { destroy() {}, mapAsync: () => Promise.resolve(), getMappedRange: () => new ArrayBuffer(16), unmap() {} }; },
    createTexture: () => { counts.createTexture++; return { createView: () => ({}), destroy() {} }; },
    createBindGroupLayout: (desc) => { counts.createBindGroupLayout++; return { __bglId: nextId++, desc }; },
    createPipelineLayout: (desc) => { counts.createPipelineLayout++; return { __plId: nextId++, desc }; },
    createShaderModule: (desc) => { counts.createShaderModule++; return { __moduleId: nextId++, code: desc.code }; },
    createComputePipeline: (desc) => { counts.createComputePipeline++; const id = nextId++; return { __pipelineId: id, desc, getBindGroupLayout: () => ({ __fromPipeline: id }) }; },
    createBindGroup: () => { counts.createBindGroup++; return {}; },
    createCommandEncoder: () => ({
      beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, dispatchWorkgroupsIndirect() {}, end() {} }),
      copyBufferToBuffer() {}, copyBufferToTexture() {}, copyTextureToBuffer() {}, clearBuffer() {}, finish: () => ({}),
    }),
  };
  return device;
}

await build({
  stdin: {
    contents: `
      export { getOrCreateComputePipeline, getOrCreateShaderModule, clearWebgpuPipelineCache, getWebgpuPipelineCacheStats, canonicalDescriptorKey, pipelineLayoutKey, WEBGPU_PIPELINE_CACHE_MAX_ENTRIES } from './lib/webgpuPipelineCache.ts';
      export { initWebGPUCompute, stepWebGPUCompute } from './lib/webgpuCompute.ts';
      export { createPbrRenderer } from './lib/gpgpuPbrRender.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch { /* gone */ }

const WGSL_A = '@compute @workgroup_size(1) fn main() {}';
const WGSL_B = '@compute @workgroup_size(2) fn main() {}';
const bgl = (type, binding = 0, visibility = 4) => ({
  entries: [{ binding, visibility, buffer: { type } }],
});
const explicit = (desc) => ({ kind: 'explicit', bindGroupLayoutDescriptors: [desc] });

// ── (a) key identity ──────────────────────────────────────
{
  const dev = makeMockDevice();
  const req = { code: WGSL_A, entryPoint: 'main', layout: explicit(bgl('uniform')) };
  const p1 = M.getOrCreateComputePipeline(dev, req);
  const p2 = M.getOrCreateComputePipeline(dev, { code: WGSL_A, entryPoint: 'main', layout: explicit(bgl('uniform')) });
  check('(a) identical request returns the same pipeline object', p1 === p2);
  check('(a) identical request creates only one pipeline', dev.counts.createComputePipeline === 1);
  check('(a) identical request creates only one module', dev.counts.createShaderModule === 1);
  check('(a) identical request creates layouts only once',
    dev.counts.createBindGroupLayout === 1 && dev.counts.createPipelineLayout === 1);

  const variants = [
    ['WGSL differs by one character', { code: WGSL_B, entryPoint: 'main', layout: explicit(bgl('uniform')) }],
    ['entry point differs', { code: WGSL_A, entryPoint: 'other', layout: explicit(bgl('uniform')) }],
    ['buffer type differs', { code: WGSL_A, entryPoint: 'main', layout: explicit(bgl('storage')) }],
    ['binding number differs', { code: WGSL_A, entryPoint: 'main', layout: explicit(bgl('uniform', 1)) }],
    ['visibility differs', { code: WGSL_A, entryPoint: 'main', layout: explicit(bgl('uniform', 0, 1)) }],
    ['auto layout instead of explicit', { code: WGSL_A, entryPoint: 'main', layout: { kind: 'auto' } }],
    ['second bind group layout added', { code: WGSL_A, entryPoint: 'main', layout: { kind: 'explicit', bindGroupLayoutDescriptors: [bgl('uniform'), bgl('storage')] } }],
    ['texture entry instead of buffer entry', { code: WGSL_A, entryPoint: 'main', layout: explicit({ entries: [{ binding: 0, visibility: 4, texture: { sampleType: 'float', viewDimension: '2d' } }] }) }],
    ['texture sampleType differs', { code: WGSL_A, entryPoint: 'main', layout: explicit({ entries: [{ binding: 0, visibility: 4, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } }] }) }],
    ['entry order differs (conservative: distinct)', { code: WGSL_A, entryPoint: 'main', layout: explicit({ entries: [{ binding: 0, visibility: 4, buffer: { type: 'uniform' } }, { binding: 1, visibility: 4, buffer: { type: 'storage' } }] }) },
    ],
  ];
  for (const [name, v] of variants) {
    const pv = M.getOrCreateComputePipeline(dev, v);
    check(`(a) ${name} → different pipeline object`, pv !== p1);
  }
  // The two-entry layout in the other order is a third object.
  const ordered = M.getOrCreateComputePipeline(dev, { code: WGSL_A, entryPoint: 'main', layout: explicit({ entries: [{ binding: 1, visibility: 4, buffer: { type: 'storage' } }, { binding: 0, visibility: 4, buffer: { type: 'uniform' } }] }) });
  const ordered2 = M.getOrCreateComputePipeline(dev, { code: WGSL_A, entryPoint: 'main', layout: explicit({ entries: [{ binding: 1, visibility: 4, buffer: { type: 'storage' } }, { binding: 0, visibility: 4, buffer: { type: 'uniform' } }] }) });
  check('(a) reordered-entries layout is stable for an identical reordered request', ordered === ordered2);

  // Field order inside a descriptor object must NOT matter.
  const reorderedFields = { entries: [{ buffer: { type: 'uniform' }, visibility: 4, binding: 0 }] };
  check('(a) descriptor field order does not change identity',
    M.getOrCreateComputePipeline(dev, { code: WGSL_A, entryPoint: 'main', layout: explicit(reorderedFields) }) === p1);
  check('(a) canonical key ignores object field order',
    M.canonicalDescriptorKey({ a: 1, b: { c: 2, d: 3 } }) === M.canonicalDescriptorKey({ b: { d: 3, c: 2 }, a: 1 }));
  check('(a) canonical key drops undefined fields',
    M.canonicalDescriptorKey({ a: 1, b: undefined }) === M.canonicalDescriptorKey({ a: 1 }));
  check('(a) canonical key separates numbers from strings',
    M.canonicalDescriptorKey({ a: 1 }) !== M.canonicalDescriptorKey({ a: '1' }));

  // Module cache identity.
  const m1 = M.getOrCreateShaderModule(dev, WGSL_A);
  check('(a) same WGSL returns the same module object', M.getOrCreateShaderModule(dev, WGSL_A) === m1);
  check('(a) different WGSL returns a different module object', M.getOrCreateShaderModule(dev, WGSL_B) !== m1);

  // A second device never shares.
  const dev2 = makeMockDevice();
  const q1 = M.getOrCreateComputePipeline(dev2, req);
  check('(a) same request on a second device is a different object', q1 !== p1);
  check('(a) second device performed its own creation', dev2.counts.createComputePipeline === 1);

  // Custom layout: key change separates, factory runs only on miss.
  let factoryRuns = 0;
  const custom = (key) => ({ kind: 'custom', key, createLayout: () => { factoryRuns++; return { __custom: key }; } });
  const c1 = M.getOrCreateComputePipeline(dev, { code: WGSL_A, entryPoint: 'main', layout: custom('k1') });
  const c2 = M.getOrCreateComputePipeline(dev, { code: WGSL_A, entryPoint: 'main', layout: custom('k1') });
  const runsAfterC2 = factoryRuns;
  const c3 = M.getOrCreateComputePipeline(dev, { code: WGSL_A, entryPoint: 'main', layout: custom('k2') });
  check('(a) custom layout: same key → same pipeline, factory ran once', c1 === c2 && runsAfterC2 === 1);
  check('(a) custom layout: different key → different pipeline', c3 !== c1 && factoryRuns === 2);
}

// ── (c) device loss + explicit clear + cap ───────────────
{
  let resolveLost;
  const dev = makeMockDevice();
  dev.lost = new Promise((res) => { resolveLost = res; });
  const req = { code: WGSL_A, entryPoint: 'main', layout: { kind: 'auto' } };
  const p1 = M.getOrCreateComputePipeline(dev, req);
  resolveLost({ reason: 'unknown', message: 'mock loss' });
  await new Promise((r) => setTimeout(r, 10));
  const p2 = M.getOrCreateComputePipeline(dev, req);
  check('(c) device loss clears the cache (next request recreates)', p2 !== p1 && dev.counts.createComputePipeline === 2);
  M.clearWebgpuPipelineCache(dev);
  const p3 = M.getOrCreateComputePipeline(dev, req);
  check('(c) explicit clear forces recreation', p3 !== p2 && dev.counts.createComputePipeline === 3);

  const devCap = makeMockDevice();
  for (let i = 0; i < M.WEBGPU_PIPELINE_CACHE_MAX_ENTRIES + 5; i++) {
    M.getOrCreateComputePipeline(devCap, { code: `${WGSL_A}/*${i}*/`, entryPoint: 'main', layout: { kind: 'auto' } });
  }
  const stats = M.getWebgpuPipelineCacheStats(devCap);
  check('(c) pipeline cache is capped', stats && stats.pipelines === M.WEBGPU_PIPELINE_CACHE_MAX_ENTRIES,
    `pipelines=${stats && stats.pipelines}`);
}

// ── (b) state recreation counts ───────────────────────────
{
  const dev = makeMockDevice();
  const adapter = {
    limits: new Proxy({}, { get: () => 8192 }),
    features: new Set(),
    info: { vendor: 'mock', architecture: 'mock', isFallbackAdapter: false },
    requestDevice: async () => dev,
  };
  Object.defineProperty(globalThis, 'navigator', { value: { gpu: { requestAdapter: async () => adapter } }, configurable: true });
  const pos = new Float32Array(16);
  const vel = new Float32Array(16);
  const snap = () => ({ ...dev.counts });
  const delta = (a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, b[k] - a[k]]));

  const s0 = snap();
  const st1 = await M.initWebGPUCompute(2, pos, vel);
  const d1 = delta(s0, snap());
  check('(b) first init creates pipelines (vel/pos/fluid + FLIP set)', d1.createComputePipeline >= 14, JSON.stringify(d1));
  check('(b) first init compiles modules', d1.createShaderModule === d1.createComputePipeline,
    `modules=${d1.createShaderModule} pipelines=${d1.createComputePipeline}`);
  const s1 = snap();
  const st2 = await M.initWebGPUCompute(2, pos, vel);
  const d2 = delta(s1, snap());
  check('(b) second init (state recreation) creates zero pipelines', d2.createComputePipeline === 0, JSON.stringify(d2));
  check('(b) second init compiles zero modules', d2.createShaderModule === 0, JSON.stringify(d2));
  check('(b) second init creates zero layouts', d2.createBindGroupLayout === 0 && d2.createPipelineLayout === 0, JSON.stringify(d2));
  check('(b) recreated state reuses the same pipeline objects',
    st1.velPipeline === st2.velPipeline && st1.posPipeline === st2.posPipeline && st1.fluidPipeline === st2.fluidPipeline
    && st1.flip3dPipelines.jacobi === st2.flip3dPipelines.jacobi);
  const s2 = snap();
  const st3 = await M.initWebGPUCompute(2, pos, vel);
  const d3 = delta(s2, snap());
  check('(b) third init still creates nothing', d3.createComputePipeline === 0 && d3.createShaderModule === 0);
  check('(b) third state shares pipelines too', st3.velPipeline === st1.velPipeline);

  // DEM + MPM: first step builds both solver states; a step
  // on a fresh compute state (same device) must rebuild
  // neither solver's pipelines.
  const demParams = {
    active: true, radius: 0.05, mass: 1, inertia: 1, clumpOffset: 0, clumpShape: 0,
    subCount: 1, subTable: [{ x: 0, y: 0, z: 0, r: 0.05 }], inertiaPar: 1, inertiaPerp: 1, inertiaZ: 1,
    circumRadius: 0.05, kn: 1, kt: 1, cn: 0, ct: 0, muS: 0.5, muFloor: 0.5, rollingFriction: 0,
    localDamping: 0, historySlots: 4, maxSubsteps: 1, autoQuality: false, cellSize: 0.1, gridDim: 4,
    floorEnabled: false, floorY: 0, sdfEnabled: false, sdfShape: 0, sdfX: 0, sdfY: 0, sdfZ: 0, sdfSize: 1,
    mouseEnabled: false, mousePos: { x: 0, y: 0, z: 0 }, mouseRadius: 1, mouseMode: 0, mousePaintRate: 0,
    ageEnabled: false, ageMax: 0, ageReplicaCount: 0, ageReplicaStep: 0, replicaAgeBase: 0,
    emitLightEnabled: false, emitLightPos: { x: 0, y: 0, z: 0 },
  };
  const mpmParams = {
    active: true, substeps: 1, subDt: 0.001, mu: 1, bulkK: 1, eta: 0, etaPsi: 0, tensileCutoff: 0,
    hardening: 0, particleMass: 1, particleVolume: 1, fixedScale: 1e9,
    gridDimX: 4, gridDimY: 4, gridDimZ: 4, domainMinX: 0, domainMinY: 0, domainMinZ: 0, dx: 0.25,
    floorNoslipLowest: false,
  };
  try {
    const b0 = snap();
    // DEM and MPM are mutually exclusive within one step
    // (mpmWanted = mpm.active && !demWanted), so step them
    // separately: DEM first (6 pipelines incl. boundary),
    // then MPM (5 pipelines incl. HS03's prepGrid).
    M.stepWebGPUCompute(st1, true, 0.016, 0, 9.8, 0, 10, 0.5, 1, null, null, null, null, demParams, null);
    const ddDem = delta(b0, snap());
    check('(b) first DEM step creates its 6 pipelines', ddDem.createComputePipeline === 6, JSON.stringify(ddDem));
    const bM = snap();
    M.stepWebGPUCompute(st1, false, 0.016, 0.016, 9.8, 0, 10, 0.5, 1, null, null, null, null, null, mpmParams);
    const ddMpm = delta(bM, snap());
    check('(b) first MPM step creates its 5 pipelines', ddMpm.createComputePipeline === 5, JSON.stringify(ddMpm));
    const demPipelines1 = st1.dem.pipelines;
    const demBoundary1 = st1.dem.boundaryPipeline;
    const mpmPipelines1 = st1.mpm.pipelines;
    const b1 = snap();
    M.stepWebGPUCompute(st3, true, 0.016, 0, 9.8, 0, 10, 0.5, 1, null, null, null, null, demParams, null);
    M.stepWebGPUCompute(st3, false, 0.016, 0.016, 9.8, 0, 10, 0.5, 1, null, null, null, null, null, mpmParams);
    const dd2 = delta(b1, snap());
    check('(b) DEM+MPM on a recreated state creates zero pipelines', dd2.createComputePipeline === 0, JSON.stringify(dd2));
    check('(b) DEM+MPM on a recreated state compiles zero modules', dd2.createShaderModule === 0, JSON.stringify(dd2));
    check('(b) recreated DEM state reuses the same pipeline objects',
      st3.dem.pipelines.grid === demPipelines1.grid && st3.dem.pipelines.force === demPipelines1.force
      && st3.dem.boundaryPipeline === demBoundary1);
    check('(b) recreated MPM state reuses the same pipeline objects',
      st3.mpm.pipelines.p2g === mpmPipelines1.p2g && st3.mpm.pipelines.prepGrid === mpmPipelines1.prepGrid);
  } catch (e) {
    check('(b) DEM+MPM step ran on the mock device', false, String(e && e.stack || e));
  }

  // PBR renderer: three pipelines, first renderer only.
  const pb0 = snap();
  M.createPbrRenderer(dev, 4, 4);
  const pd1 = delta(pb0, snap());
  check('(b) first PBR renderer creates 3 pipelines / 3 modules',
    pd1.createComputePipeline === 3 && pd1.createShaderModule === 3, JSON.stringify(pd1));
  const pb1 = snap();
  M.createPbrRenderer(dev, 4, 4);
  M.createPbrRenderer(dev, 8, 8);
  const pd2 = delta(pb1, snap());
  check('(b) later PBR renderers create zero pipelines / modules',
    pd2.createComputePipeline === 0 && pd2.createShaderModule === 0, JSON.stringify(pd2));
}

console.log(`\n${checks - failures}/${checks} checks, ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

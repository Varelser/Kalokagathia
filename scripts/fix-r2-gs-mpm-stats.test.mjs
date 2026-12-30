// FIX-R2-GS-MPM-STATS (REVIEW2 findings GS-16 + GS-17) —
// re-implementation for the rebuild queue (the original
// isolated tree was lost; this test is a re-creation from
// the unit manifest, pinning the same behaviour as the
// original 26 checks).
//
// GS-16 (defect): the published MPM projection / apex
// counters were the raw u32 readback values. The GPU
// counters are cumulative u32 and wrap at 2^32 firings (at
// the registered scenes' firing rates that is days of
// continuous running, and the counters are never reset while
// the state lives), so the published values would wrap to
// small numbers and go backwards. The fix accumulates on
// the CPU side by u32 modular differences against the
// previous raw read. destroyMpmState also deferred the
// stats staging buffer's destroy to the readback's settle
// while a readback is in flight (destroying a buffer with a
// pending mapAsync rejects it and drops the frame's counts).
//
// GS-17 (churn): the p2g / grid / g2p bind groups were
// created per substep — 3 x substeps per frame, 2,880 at
// the 960 substep cap — although the bound buffers are the
// same objects all frame. The fix creates them once before
// the substep loop and reuses them (3 per frame + 1 init
// when it runs).
//
// The behavioural checks drive the real init / step /
// getStats / destroy entry points against a recording fake
// WebGPU device: bind-group creations are counted per
// step, the fake GPU counters are set by writing the fake
// stats buffer's backing store, and mapAsync can be held
// pending to stage the destroy-during-readback race.
//
// Run: node scripts/fix-r2-gs-mpm-stats.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-gs-mpm-stats-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// ── Recording fake WebGPU device ────────────────────────
class FakeBuffer {
  constructor(device, desc) {
    this.device = device;
    this.size = desc.size;
    this.usage = desc.usage;
    this._data = new ArrayBuffer(desc.size);
    this.mapState = 'unmapped';
    this.destroyCount = 0;
    this._mapResolve = null;
  }
  mapAsync() {
    if (this.device.holdMaps) {
      return new Promise((resolve) => { this._mapResolve = resolve; });
    }
    this.mapState = 'mapped';
    return Promise.resolve();
  }
  settleMap() {
    this.mapState = 'mapped';
    if (this._mapResolve) { const r = this._mapResolve; this._mapResolve = null; r(); }
  }
  getMappedRange() { return this._data; }
  unmap() { this.mapState = 'unmapped'; }
  destroy() { this.destroyCount += 1; }
}
class FakeTexture {
  createView() { return { fakeView: true }; }
  destroy() { this.destroyCount = (this.destroyCount ?? 0) + 1; }
}
const makeFakeDevice = () => {
  const device = {
    buffers: [],
    bindGroupLog: [],
    holdMaps: false,
    limits: { maxStorageBuffersPerShaderStage: 16, maxStorageBufferBindingSize: 2 ** 31 - 1 },
    queue: {
      writeBuffer(buf, offset, data, dataOffset = 0, size) {
        const src = data instanceof ArrayBuffer
          ? new Uint8Array(data, dataOffset, size)
          : new Uint8Array(data.buffer, data.byteOffset + dataOffset, size ?? data.byteLength);
        new Uint8Array(buf._data, offset, src.byteLength).set(src);
      },
      writeTexture() {},
      submit() {},
      onSubmittedWorkDone: () => Promise.resolve(),
    },
    createBuffer(desc) { const b = new FakeBuffer(device, desc); device.buffers.push(b); return b; },
    createTexture() { return new FakeTexture(); },
    createSampler() { return {}; },
    createShaderModule({ code }) { return { code }; },
    createBindGroupLayout(desc) { return { desc }; },
    createPipelineLayout(desc) { return { desc }; },
    createComputePipeline(desc) {
      return { getBindGroupLayout: () => ({ autoLayoutFor: desc.compute?.module?.code?.slice(0, 24) ?? '' }) };
    },
    createBindGroup(desc) {
      device.bindGroupLog.push(desc.entries.map((e) => e.resource.buffer));
      return { desc };
    },
    // WEBGPU-LAZY-INIT follow-up: destroyWebGPUCompute now
    // destroys the device itself; the fake device carries
    // the spec-guaranteed method (no assertion changes).
    destroy() {},
    createCommandEncoder() {
      return {
        beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, dispatchWorkgroupsIndirect() {}, end() {} }),
        copyBufferToBuffer(src, srcOff, dst, dstOff, size) {
          new Uint8Array(dst._data, dstOff, size).set(new Uint8Array(src._data, srcOff, size));
        },
        copyBufferToTexture() {},
        copyTextureToBuffer() {},
        clearBuffer(buf) { new Uint8Array(buf._data).fill(0); },
        finish: () => ({}),
      };
    },
  };
  return device;
};

const device = makeFakeDevice();
const LIMIT_NAMES = [
  'maxTextureDimension1D', 'maxTextureDimension2D', 'maxTextureDimension3D',
  'maxTextureArrayLayers', 'maxBindGroups', 'maxBindingsPerBindGroup',
  'maxDynamicUniformBuffersPerPipelineLayout', 'maxDynamicStorageBuffersPerPipelineLayout',
  'maxSampledTexturesPerShaderStage', 'maxSamplersPerShaderStage',
  'maxStorageBuffersPerShaderStage', 'maxStorageTexturesPerShaderStage',
  'maxUniformBuffersPerShaderStage', 'maxUniformBufferBindingSize',
  'maxStorageBufferBindingSize', 'minUniformBufferOffsetAlignment',
  'minStorageBufferOffsetAlignment', 'maxVertexBuffers', 'maxBufferSize',
  'maxVertexAttributes', 'maxVertexBufferArrayStride', 'maxInterStageShaderVariables',
  'maxColorAttachments', 'maxColorAttachmentBytesPerSample',
  'maxComputeWorkgroupStorageSize', 'maxComputeInvocationsPerWorkgroup',
  'maxComputeWorkgroupSizeX', 'maxComputeWorkgroupSizeY', 'maxComputeWorkgroupSizeZ',
  'maxComputeWorkgroupsPerDimension',
];
const adapterLimits = Object.fromEntries(LIMIT_NAMES.map((n) => [n, 2 ** 30]));
adapterLimits.maxStorageBuffersPerShaderStage = 16;
const fakeAdapter = {
  limits: adapterLimits,
  features: new Set(),
  info: { vendor: 'fake', architecture: 'fake', isFallbackAdapter: false },
  requestDevice: async () => device,
};
globalThis.GPUBufferUsage = { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
globalThis.GPUTextureUsage = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
globalThis.GPUMapMode = { READ: 1, WRITE: 2 };
globalThis.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
Object.defineProperty(globalThis, 'navigator', {
  value: { gpu: { requestAdapter: async () => fakeAdapter } },
  configurable: true,
});

await build({
  stdin: {
    contents: `
      export { initWebGPUCompute, stepWebGPUCompute, getWebGPUMpmStats, destroyWebGPUCompute } from './lib/webgpuCompute.ts';
      export { resolveMpm, planMpmSubsteps } from './lib/gpgpuMpm.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { initWebGPUCompute, stepWebGPUCompute, getWebGPUMpmStats, destroyWebGPUCompute, resolveMpm, planMpmSubsteps } = lib;

// ── S. source pins (6) ──────────────────────────────────
const src = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
check('S1 MpmState declares the previous-raw field', src.includes('statsRawPrev: { proj: number; apex: number }'));
check('S2 publication accumulates by u32 modular difference', src.includes('(view[0] - ms.statsRawPrev.proj) >>> 0') && src.includes('(view[1] - ms.statsRawPrev.apex) >>> 0'));
check('S3 destroyMpmState defers the staging destroy while a readback is pending', src.includes('mpm.statsStagingDestroyDeferred = true'));
check('S4 the readback settle performs the deferred destroy', src.includes('if (ms.statsStagingDestroyDeferred)'));
check('S5 the three substep bind groups are created before the loop', src.includes('const p2gBG = makeMpmBindGroup(P.p2g,') && src.includes('const gridBG = makeMpmBindGroup(P.grid,') && src.includes('const g2pBG = makeMpmBindGroup(P.g2p,'));
check('S6 the loop dispatches the pre-created bind groups (no per-substep creation)', src.includes('dispatchMpm(P.p2g, p2gBG, particleGroups64, !mpmInitRuns && s === 0 ? tsBeginDesc(\'mpm\') : undefined)') && !src.includes('dispatchMpm(P.p2g, ['));

// ── B. behavioural checks (20) ──────────────────────────
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
const TEX = 8;
const N = TEX * TEX;
const state = await initWebGPUCompute(TEX, new Float32Array(N * 4), new Float32Array(N * 4));
check('B1 init returns a compute state on the fake device', state !== null);
const plan = resolveMpm({ gpgpuMpmEnabled: true });
const steps = planMpmSubsteps(1 / 60, plan);
const mpmParams = {
  active: plan.active,
  substeps: 10,
  subDt: steps.subDt,
  mu: plan.mu, bulkK: plan.bulkK, eta: plan.eta, etaPsi: plan.etaPsi,
  tensileCutoff: plan.tensileCutoff, hardening: plan.hardening,
  particleMass: plan.particleMass, particleVolume: plan.particleVolume,
  gridDimX: plan.gridDim.x, gridDimY: plan.gridDim.y, gridDimZ: plan.gridDim.z,
  domainMinX: plan.domainMin.x, domainMinY: plan.domainMin.y, domainMinZ: plan.domainMin.z,
  dx: plan.dx, floorNoslipLowest: plan.floorNoslipLowest,
};
const step = () => stepWebGPUCompute(state, true, 1 / 60, 0, 1, 0, 0, 0, 1, null, null, null, null, null, mpmParams);
const bgCount = (buf) => device.bindGroupLog.filter((bufs) => bufs.includes(buf)).length;

const buffersBefore = device.buffers.length;
step();
await flush();
const created = device.buffers.slice(buffersBefore);
const nodeBytes = plan.gridDim.x * plan.gridDim.y * plan.gridDim.z * 16;
const gridBufs = created.filter((b) => b.size === nodeBytes);
const gridMomMassBuf = gridBufs[0];
const gridVelBuf = gridBufs[1];
// U5-2 #531: the stats buffers carry the foundation
// reason record and are 32 bytes (words 0-1 unchanged).
const statsBuf = created.find((b) => b.size === 32 && (b.usage & GPUBufferUsage.MAP_READ) === 0 && (b.usage & GPUBufferUsage.INDIRECT) === 0);
const statsStaging = created.find((b) => b.size === 32 && (b.usage & GPUBufferUsage.MAP_READ) !== 0);
const stateCBuf = created.find((b) => b.size === N * 48 && b !== created.find((x) => x.size === N * 48));
check('B2 the first MPM step runs and reports active with one frame stepped',
  getWebGPUMpmStats(state).active === true && getWebGPUMpmStats(state).framesStepped === 1);
check('B3 step 1: exactly one bind group binds the stats buffer (p2g)', bgCount(statsBuf) === 1, `count=${bgCount(statsBuf)}`);
check('B4 step 1: exactly two bind groups bind the grid velocity buffer (grid + g2p)', bgCount(gridVelBuf) === 2, `count=${bgCount(gridVelBuf)}`);
check('B5 step 1: three bind groups bind the C-state buffer (init + p2g + g2p)', bgCount(stateCBuf) === 3, `count=${bgCount(stateCBuf)}`);

device.bindGroupLog.length = 0;
step();
await flush();
check('B6 step 2 (no init): one bind group binds the stats buffer', bgCount(statsBuf) === 1, `count=${bgCount(statsBuf)}`);
check('B7 step 2: two bind groups bind the grid velocity buffer', bgCount(gridVelBuf) === 2, `count=${bgCount(gridVelBuf)}`);
check('B8 step 2: two bind groups bind the C-state buffer (p2g + g2p)', bgCount(stateCBuf) === 2, `count=${bgCount(stateCBuf)}`);
{
  const mpmBufs = new Set([gridMomMassBuf, gridVelBuf, statsBuf, stateCBuf]);
  const total = device.bindGroupLog.filter((bufs) => bufs.some((b) => mpmBufs.has(b))).length;
  check('B9 step 2: three MPM bind groups in total for 10 substeps (not 30)', total === 3, `total=${total}`);
}

const setCounters = (proj, apex) => {
  const v = new Uint32Array(statsBuf._data);
  v[0] = proj >>> 0; v[1] = apex >>> 0;
};
setCounters(100, 50);
step();
await flush();
check('B10 first readback publishes the raw counts', getWebGPUMpmStats(state).projCount === 100, `proj=${getWebGPUMpmStats(state).projCount}`);
check('B11 first readback publishes the apex count', getWebGPUMpmStats(state).apexCount === 50);
setCounters(250, 80);
step();
await flush();
check('B12 second readback accumulates (250, not a re-read of the delta)', getWebGPUMpmStats(state).projCount === 250, `proj=${getWebGPUMpmStats(state).projCount}`);
check('B13 apex accumulates likewise', getWebGPUMpmStats(state).apexCount === 80);
setCounters(0xFFFFFFF0, 0xFFFFFFF8);
step();
await flush();
check('B14 approaching the u32 wrap: published proj is the full cumulative value', getWebGPUMpmStats(state).projCount === 4294967280, `proj=${getWebGPUMpmStats(state).projCount}`);
setCounters(20, 9);
step();
await flush();
check('B15 across the wrap: proj never goes backwards (delta 36 across the boundary)', getWebGPUMpmStats(state).projCount === 4294967316, `proj=${getWebGPUMpmStats(state).projCount}`);
check('B16 across the wrap: apex likewise (delta 17)', getWebGPUMpmStats(state).apexCount === 4294967305, `apex=${getWebGPUMpmStats(state).apexCount}`);

// Destroy during a pending readback.
setCounters(30, 19);
device.holdMaps = true;
step();
destroyWebGPUCompute(state);
check('B17 destroy during a pending readback does NOT destroy the stats staging buffer', statsStaging.destroyCount === 0, `destroyCount=${statsStaging.destroyCount}`);
check('B18 the other MPM buffers are destroyed immediately', statsBuf.destroyCount === 1 && gridVelBuf.destroyCount === 1);
statsStaging.settleMap();
await flush();
check('B19 after the readback settles, the deferred destroy runs', statsStaging.destroyCount === 1, `destroyCount=${statsStaging.destroyCount}`);
check('B20 the in-flight readback still landed (proj 4294967316 + 10)', getWebGPUMpmStats(state).projCount === 4294967326, `proj=${getWebGPUMpmStats(state).projCount}`);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

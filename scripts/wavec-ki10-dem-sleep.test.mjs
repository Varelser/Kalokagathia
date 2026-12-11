// Wave C Ki-10 remainder — DEM sleep mask.
//
// The Ki-10 consumption stage (lib/webgpuSleepingConsumer.ts,
// scripts/wavec-ki10-sleeping-consumer.test.mjs) zeroes a
// sleeping particle's velocity in velOut after the velocity
// pass, so every downstream reader sees it as present but
// motionless. While the Grains DEM engine owns a frame,
// though, that guarantee had a hole: the DEM group runs
// AFTER the consumption block, and its integrate pass writes
// velOut / posOut again from the contact forces — a sleeper
// could be re-moved by DEM forces (the consumer record's
// remainder 2). This stage closes the hole inside the DEM
// group itself:
//
//   - the DEM lifecycle pass zeroes a sleeper's spin before
//     the substeps, so the force pass never reads a stale
//     spin from a sleeping neighbour (spin is part of the
//     velocity state the contract zeroes downstream);
//   - the DEM integrate pass skips the force / torque
//     integration for a sleeper: velocity and spin are
//     written back as zero (the .w channels — the velocity
//     pass's phase state and the generation counter — are
//     preserved) and position / orientation keep the values
//     the lifecycle pass wrote this frame.
//
// Both passes read the Sleeping state through one extra
// read-only storage binding (dSleep, the read-only twin of
// SleepState), gated by a new DemUniforms.flags bit
// (DEM_FLAG_SLEEP_MASK) that the host sets only while the
// consumption gate's own condition holds — so while the
// gate is off the buffer is never read and DEM behaviour is
// unchanged. The grid still registers sleepers (neighbours'
// contacts see them), the force pass still evaluates their
// contacts (its per-particle contributions are consumed only
// by the masked integrate), and the finalize valves stay
// positional backstops for already-invalid positions.
// Per-pass storage counts after the change: grid 5, force
// 10, integrate 6, lifecycle 9, finalize 5 — the widest
// pass (force) is untouched, so DEM_REQUIRED_STORAGE_
// BUFFERS (10), and with it DEM's device requirement, does
// not move.
//
// Checks: source pins for the WGSL mask + host wiring, a JS
// transcription of the integrate / lifecycle mask semantics,
// and a recording-fake-device run of the real step function
// (the fix-r2-gs-mpm-stats harness shape) proving the bind
// groups carry the sleep buffer (or the zero dummy) at the
// last binding and the uniform flag follows the gate.
//
// Run: node scripts/wavec-ki10-dem-sleep.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ki10dem-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const src = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
const sleepSrc = readFileSync(join(ROOT, 'lib', 'webgpuSleeping.ts'), 'utf8');
const section = (from, to) => src.slice(src.indexOf(from), src.indexOf(to));
const commonWgsl = section('const DEM_COMMON_WGSL', 'const DEM_GRID_WGSL');
const gridWgsl = section('const DEM_GRID_WGSL', 'const DEM_FORCE_WGSL');
const forceWgsl = section('const DEM_FORCE_WGSL', 'const DEM_INTEGRATE_WGSL');
const integrateWgsl = section('const DEM_INTEGRATE_WGSL', 'const DEM_LIFECYCLE_WGSL');
const lifecycleWgsl = section('const DEM_LIFECYCLE_WGSL', 'const DEM_FINALIZE_WGSL');
const finalizeWgsl = section('const DEM_FINALIZE_WGSL', 'const MPM_COMMON_WGSL');

// ── S. WGSL source pins ─────────────────────────────────
check('S1 the sleep-mask flag bit is declared next to clear-history',
  commonWgsl.includes('const DEM_FLAG_CLEAR_HISTORY : u32 = 1u;')
  && commonWgsl.includes('const DEM_FLAG_SLEEP_MASK : u32 = 2u;'));
check('S2 the read-only sleep slot struct is declared once, in the common block',
  commonWgsl.includes('struct DemSleepSlot { timer : f32, sleeping : u32, woken : u32, };')
  && src.split('struct DemSleepSlot').length - 1 === 1);
check('S3 the slot layout twins SleepState (f32 + 2 x u32 = 12 bytes)',
  sleepSrc.includes('struct SleepState {\n  timer: f32,\n  sleeping: atomic<u32>,\n  woken: atomic<u32>,\n}'));
check('S4 integrate binds dSleep read-only at binding 6',
  integrateWgsl.includes('@group(0) @binding(6) var<storage, read>       dSleep  : array<DemSleepSlot>;'));
check('S5 lifecycle binds dSleep read-only at binding 9',
  lifecycleWgsl.includes('@group(0) @binding(9) var<storage, read>       dSleep  : array<DemSleepSlot>;'));
check('S6 grid / force / finalize declare no dSleep binding of their own',
  !gridWgsl.includes('dSleep') && !forceWgsl.includes('dSleep') && !finalizeWgsl.includes('dSleep'));
{
  const maskAt = integrateWgsl.indexOf('if ((du.flags & DEM_FLAG_SLEEP_MASK) != 0u && dSleep[i].sleeping == 1u) {');
  const boundsAt = integrateWgsl.indexOf('if (i >= du.nPart) { return; }');
  const loadAt = integrateWgsl.indexOf('var p = dPos[i];');
  check('S7 the integrate mask sits after the bounds check and before the state loads',
    boundsAt >= 0 && maskAt > boundsAt && loadAt > maskAt,
    `bounds=${boundsAt} mask=${maskAt} load=${loadAt}`);
  const maskBlock = maskAt >= 0 ? integrateWgsl.slice(maskAt, integrateWgsl.indexOf('var p = dPos[i];', maskAt)) : '';
  check('S8 the integrate mask zeroes velocity and spin, preserving both .w channels, and returns',
    maskBlock.includes('dVel[i] = vec4f(vec3f(0.0), dVel[i].w);')
    && maskBlock.includes('dAngVel[i] = vec4f(vec3f(0.0), dAngVel[i].w);')
    && maskBlock.includes('return;')
    && !maskBlock.includes('dPos[i] =') && !maskBlock.includes('dQuat[i] ='),
    maskBlock.slice(0, 120));
}
{
  const maskAt = lifecycleWgsl.indexOf('if ((du.flags & DEM_FLAG_SLEEP_MASK) != 0u && dSleep[idx].sleeping == 1u) {');
  const clearAt = lifecycleWgsl.indexOf('if (clearAll) { w = vec3f(0.0); }');
  const writeAt = lifecycleWgsl.indexOf('dAngVel[idx] = vec4f(w, gen);');
  check('S9 the lifecycle spin mask sits after the respawn / clear-all zeroing and before the angVel write',
    clearAt >= 0 && maskAt > clearAt && writeAt > maskAt,
    `clear=${clearAt} mask=${maskAt} write=${writeAt}`);
  const maskBlock = maskAt >= 0 ? lifecycleWgsl.slice(maskAt, lifecycleWgsl.indexOf('}', maskAt) + 1) : '';
  check('S10 the lifecycle mask zeroes only the spin (the generation counter flows on)',
    maskBlock.includes('w = vec3f(0.0);') && !maskBlock.includes('gen'),
    maskBlock);
}

// ── S. binding-layout pins ──────────────────────────────
const layouts = {};
for (const m of src.matchAll(/(\w+): makePipeline\(DEM_(\w+)_WGSL, \[([^\]]+)\]\)/g)) {
  layouts[m[1]] = m[3].split(',').map((t) => t.trim());
}
const storageCount = (pass) => (layouts[pass] ?? []).filter((t) => t !== 'UN').length;
const required = Number((src.match(/const DEM_REQUIRED_STORAGE_BUFFERS = (\d+);/) ?? [])[1]);
check('S11 all five DEM pipeline layouts are present', ['grid', 'force', 'integrate', 'lifecycle', 'finalize'].every((p) => layouts[p]));
check('S12 per-pass storage counts: grid 6 / force 10 / integrate 7 / lifecycle 10 / finalize 6 (WC-KI1 wiring appended the read-only kind binding to grid / integrate / lifecycle / finalize; force untouched)',
  storageCount('grid') === 6 && storageCount('force') === 10 && storageCount('integrate') === 7
  && storageCount('lifecycle') === 10 && storageCount('finalize') === 6,
  JSON.stringify(Object.fromEntries(Object.keys(layouts).map((p) => [p, storageCount(p)]))));
check('S13 no pass exceeds the DEM storage requirement, which itself stays 10',
  required === 10 && ['grid', 'force', 'integrate', 'lifecycle', 'finalize'].every((p) => storageCount(p) <= required));
check('S14 the sleep bindings are read-only and land on the WGSL binding numbers (integrate 6 / lifecycle 9); the WC-KI1 kind bindings append after them, also read-only (integrate 7 / lifecycle 10)',
  layouts.integrate?.[6] === 'RO' && layouts.integrate?.[7] === 'RO'
  && layouts.lifecycle?.[9] === 'RO' && layouts.lifecycle?.[10] === 'RO');

// ── S. host wiring pins ─────────────────────────────────
check('S15 the mask gate is the consumption block condition, verbatim',
  src.includes('const demSleepMask = Boolean(\n          state.sleepingConsumption && state.sleeping && state.sleepingConsumer && delta > 0,\n        );')
  && src.includes('if (state.sleepingConsumption && state.sleeping && state.sleepingConsumer && delta > 0) {'));
check('S16 the flag lands in the DEM uniform flags word alongside clear-history',
  src.includes('u32[7] = (clearHistory ? 1 : 0) | (demSleepMask ? 2 : 0);'));
check('S17 the bound buffer is the Sleeping state when one exists, the DEM dummy otherwise',
  src.includes('const sleepBuf = state.sleeping ? state.sleeping.sleepStateBuf : ds.sleepDummyBuf;'));
check('S18 lifecycle and integrate dispatches append the sleep buffer, then the WC-KI1 kind buffer',
  src.includes('ds.prevPosBuf, ds.quatBuf, sleepBuf, state.demKindBuf]), particleGroups256, tsBeginDesc(\'dem\'));')
  && src.includes('ds.contribBuf, ds.quatBuf, sleepBuf, state.demKindBuf]);'));
check('S19 the dummy is a 12-byte storage buffer, created / typed / destroyed with the DEM state',
  src.includes('sleepDummyBuf: device.createBuffer({ size: 12, usage: GPUBufferUsage.STORAGE }),')
  && src.includes('sleepDummyBuf: GPUBuffer;')
  && src.includes('dem.sleepDummyBuf.destroy();'));

// ── T. JS transcription of the mask semantics ───────────
// The integrate main for one particle (S = 1), transcribed
// from DEM_INTEGRATE_WGSL with the quaternion helpers of
// DEM_COMMON_WGSL. localDamping is 0 in the scenario.
const quatMul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const quatConj = (q) => [-q[0], -q[1], -q[2], q[3]];
const quatRotate = (q, v) => {
  const t = [0, 1, 2].map((k) => 2 * (q[(k + 1) % 3] * v[(k + 2) % 3] - q[(k + 2) % 3] * v[(k + 1) % 3]));
  return v.map((vk, k) => vk + q[3] * t[k] + (q[(k + 1) % 3] * t[(k + 2) % 3] - q[(k + 2) % 3] * t[(k + 1) % 3]));
};
function integrateTwin(p, v, w, q, F, Tq, u, sleeping, maskOn) {
  if (maskOn && sleeping === 1) {
    // The mask block: velocity / spin zeroed (.w kept),
    // position and orientation untouched.
    return { p: [...p], v: [0, 0, 0, v[3]], w: [0, 0, 0, w[3]], q: [...q] };
  }
  const vn = v.slice(0, 3).map((vk, k) => vk + (F[k] / u.mass) * u.dt);
  const qc = quatConj(q);
  const wBody = quatRotate(qc, w.slice(0, 3));
  const tBody = quatRotate(qc, Tq);
  const inv = [1 / u.inertiaPar, 1 / u.inertiaPerp, 1 / u.inertiaZ];
  const wn = quatRotate(q, wBody.map((wk, k) => wk + tBody[k] * inv[k] * u.dt));
  const pn = [p[0] + vn[0] * u.dt, p[1] + vn[1] * u.dt, p[2] + vn[2] * u.dt, p[3]];
  const dq = quatMul([...wn, 0], q);
  let qn = q.map((qk, k) => qk + 0.5 * u.dt * dq[k]);
  const len = Math.hypot(...qn);
  if (len > 1e-12) qn = qn.map((qk) => qk / len);
  return { p: pn, v: [...vn, v[3]], w: [...wn, w[3]], q: qn };
}
{
  const u = { mass: 2, dt: 0.01, inertiaPar: 0.5, inertiaPerp: 0.5, inertiaZ: 0.5 };
  const p0 = [1, 2, 3, 0.5];
  const v0 = [0.25, -0.5, 0.75, 7];
  const w0 = [3, 4, 5, 2];
  const s = Math.sin(0.3), c = Math.cos(0.3);
  const q0 = [0, 0, s, c];
  const F = [40, -20, 10];
  const Tq = [10, 20, 30];
  const masked = integrateTwin(p0, v0, w0, q0, F, Tq, u, 1, true);
  check('T1 masked sleeper: position and orientation are bit-identical to the inputs',
    masked.p.every((x, k) => x === p0[k]) && masked.q.every((x, k) => x === q0[k]));
  check('T2 masked sleeper: velocity and spin read as zero, .w channels preserved',
    masked.v[0] === 0 && masked.v[1] === 0 && masked.v[2] === 0 && masked.v[3] === 7
    && masked.w[0] === 0 && masked.w[1] === 0 && masked.w[2] === 0 && masked.w[3] === 2);
  const awake = integrateTwin(p0, v0, w0, q0, F, Tq, u, 0, true);
  check('T3 awake particle under the same forces integrates (velocity gains F/m*dt)',
    Math.abs(awake.v[0] - (0.25 + 20 * 0.01)) < 1e-12 && awake.p[0] !== p0[0]);
  const unmasked = integrateTwin(p0, v0, w0, q0, F, Tq, u, 1, false);
  check('T4 with the mask flag off, the sleeper integrates exactly like the awake particle (the hole the mask closes)',
    unmasked.p.every((x, k) => x === awake.p[k]) && unmasked.v.every((x, k) => x === awake.v[k]));
  const spinTwin = (w, sleeping, maskOn) => (maskOn && sleeping === 1 ? [0, 0, 0] : [...w]);
  check('T5 lifecycle spin twin: sleeper spin zeroed, awake spin flows on',
    spinTwin([3, 4, 5], 1, true).every((x) => x === 0)
    && spinTwin([3, 4, 5], 0, true).every((x, k) => x === [3, 4, 5][k])
    && spinTwin([3, 4, 5], 1, false).every((x, k) => x === [3, 4, 5][k]));
}

// ── B. recording-fake-device host wiring ───────────────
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
    if (this.device.holdMaps) return new Promise((resolve) => { this._mapResolve = resolve; });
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
        const view = data instanceof ArrayBuffer
          ? new Uint8Array(data, dataOffset, size)
          : new Uint8Array(data.buffer, data.byteOffset + dataOffset, size ?? data.byteLength);
        new Uint8Array(buf._data, offset, view.byteLength).set(view);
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
        beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
        copyBufferToBuffer(s, so, d, doff, size) {
          new Uint8Array(d._data, doff, size).set(new Uint8Array(s._data, so, size));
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
      export { initWebGPUCompute, stepWebGPUCompute, destroyWebGPUCompute,
        enableWebGPUSleepingConsumption, disableWebGPUSleepingConsumption,
        getWebGPUSleeping } from './lib/webgpuCompute.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  initWebGPUCompute, stepWebGPUCompute, destroyWebGPUCompute,
  enableWebGPUSleepingConsumption, disableWebGPUSleepingConsumption, getWebGPUSleeping,
} = lib;

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
const TEX = 8;
const N = TEX * TEX;
const state = await initWebGPUCompute(TEX, new Float32Array(N * 4), new Float32Array(N * 4));
check('B1 init returns a compute state on the fake device', state !== null);
const demParams = {
  active: true, radius: 4, mass: 512, inertia: 3276.8,
  clumpOffset: 0, clumpShape: 0, subCount: 1,
  subTable: [{ x: 0, y: 0, z: 0, r: 4 }],
  inertiaPar: 3276.8, inertiaPerp: 3276.8, inertiaZ: 3276.8, circumRadius: 4,
  kn: 1e6, kt: 5e5, cn: 100, ct: 50, muS: 0.6, muFloor: 0.6,
  rollingFriction: 0.46, localDamping: 0, historySlots: 12,
  maxSubsteps: 64, autoQuality: false, cellSize: 8, gridDim: 8,
  floorEnabled: false, floorY: -50, sdfEnabled: false, sdfShape: 0,
  sdfX: 0, sdfY: 0, sdfZ: 0, sdfSize: 1,
  mouseEnabled: false, mousePos: { x: 0, y: 0, z: 0 }, mouseRadius: 0, mouseMode: 0, mousePaintRate: 0,
  ageEnabled: false, ageMax: 1, ageReplicaCount: 0, ageReplicaStep: 0, replicaAgeBase: 0,
  emitLightEnabled: false, emitLightPos: { x: 0, y: 0, z: 0 },
};
const step = () => stepWebGPUCompute(state, true, 1 / 60, 0, 1, 0, 0, 0, 1, null, null, null, null, demParams, null);
const demFlags = (bg) => new Uint32Array(bg[0]._data)[7];

// Step 1: consumption gate OFF — the dummy is bound, flag 0.
device.bindGroupLog.length = 0;
step();
await flush();
const dummy = device.buffers.find((b) => b.size === 12 && b.usage === GPUBufferUsage.STORAGE);
check('B2 the DEM state created its 12-byte zero dummy buffer', dummy !== undefined);
const dummyBgs = device.bindGroupLog.filter((bufs) => bufs.includes(dummy));
// WC-KI1 wiring appended the kind buffer after the sleep buffer:
// lifecycle = 11 entries (sleep at 9, kind last), integrate = 8
// entries (sleep at 6, kind last). Force stays 11 entries and is
// told apart from lifecycle by the sleep buffer's absence.
const lifeBgOff = dummyBgs.find((bufs) => bufs.length === 11);
const integBgsOff = dummyBgs.filter((bufs) => bufs.length === 8);
check('B3 gate off: the lifecycle bind group carries the dummy at 9, the kind buffer last (11 entries)',
  lifeBgOff !== undefined && lifeBgOff[9] === dummy && lifeBgOff.at(-1) === state.demKindBuf);
check('B4 gate off: every integrate bind group carries the dummy at 6, the kind buffer last (8 entries)',
  integBgsOff.length >= 1 && integBgsOff.every((bufs) => bufs[6] === dummy && bufs.at(-1) === state.demKindBuf),
  `integrateBgs=${integBgsOff.length}`);
check('B5 gate off: the force bind groups (11 entries, no sleep buffer at 9) never carry the dummy',
  device.bindGroupLog.filter((bufs) => bufs.length === 11 && bufs[9] !== dummy).every((bufs) => !bufs.includes(dummy)));
check('B6 gate off: the DEM uniform flags word has the sleep-mask bit clear (clear-history set on the first frame)',
  lifeBgOff !== undefined && demFlags(lifeBgOff) === 1,
  lifeBgOff ? `flags=${demFlags(lifeBgOff)}` : 'no lifecycle bg');

// Step 2: consumption gate ON — the real sleep state is bound, flag set.
enableWebGPUSleepingConsumption(state);
const sleepStateBuf = getWebGPUSleeping(state)?.sleepStateBuf;
check('B7 enabling consumption creates the Sleeping state', sleepStateBuf != null);
device.bindGroupLog.length = 0;
step();
await flush();
const sleepBgs = device.bindGroupLog.filter((bufs) => bufs.includes(sleepStateBuf));
const lifeBgOn = sleepBgs.find((bufs) => bufs.length === 11);
const integBgsOn = sleepBgs.filter((bufs) => bufs.length === 8);
check('B8 gate on: the lifecycle bind group carries the sleep state at 9, the kind buffer last',
  lifeBgOn !== undefined && lifeBgOn[9] === sleepStateBuf && lifeBgOn.at(-1) === state.demKindBuf);
check('B9 gate on: every integrate bind group carries the sleep state at 6, the kind buffer last',
  integBgsOn.length >= 1 && integBgsOn.every((bufs) => bufs[6] === sleepStateBuf && bufs.at(-1) === state.demKindBuf),
  `integrateBgs=${integBgsOn.length}`);
check('B10 gate on: the DEM uniform flags word has the sleep-mask bit set',
  lifeBgOn !== undefined && (demFlags(lifeBgOn) & 2) === 2,
  lifeBgOn ? `flags=${demFlags(lifeBgOn)}` : 'no lifecycle bg');
check('B11 gate on: the force bind groups never carry the sleep state',
  device.bindGroupLog.filter((bufs) => bufs.length === 11 && bufs[9] !== sleepStateBuf).every((bufs) => !bufs.includes(sleepStateBuf)));

// Step 3: gate OFF again — buffer still bound (state exists), flag clear.
disableWebGPUSleepingConsumption(state);
device.bindGroupLog.length = 0;
step();
await flush();
const sleepBgsOff = device.bindGroupLog.filter((bufs) => bufs.includes(sleepStateBuf));
const lifeBgOff2 = sleepBgsOff.find((bufs) => bufs.length === 11);
check('B12 gate off again: the sleep state stays bound but the mask bit is clear (never read)',
  lifeBgOff2 !== undefined && lifeBgOff2[9] === sleepStateBuf && demFlags(lifeBgOff2) === 0,
  lifeBgOff2 ? `flags=${demFlags(lifeBgOff2)}` : 'no lifecycle bg');

destroyWebGPUCompute(state);
check('B13 destroy covers the DEM dummy buffer', dummy.destroyCount === 1, `destroyCount=${dummy.destroyCount}`);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

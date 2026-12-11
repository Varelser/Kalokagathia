// Wave C Ki-1 — DEM⇄FLIP wiring (the second pair's wiring
// unit, after WC-KI1-DEM-FLIP-PRIOR registered the pair and
// its CPU twin).
//
// The wiring connects the two product solvers that the
// registration's twin models: the Grains DEM group owns the
// DEM-designated particles, the FLIP 3D grid owns the liquid
// set, and the two exchange momentum at frame-step
// boundaries through the grid — DEM deposits its momentum
// into a dedicated fixed-point channel (never into the
// liquid's own transfer, never into phi), the composite
// mass-weights the three ledgers (liquid transfer × liquid
// mass, DEM channel, boundary reaction), and the boundary
// application pushes DEM particles with the couple pair's
// evaluation while depositing the exact opposite impulse
// into the reaction channel for the next step's composite.
//
// Checks: source pins for the WGSL / host wiring (S), a JS
// transcription of the composite / deposit / boundary
// semantics cross-checked against the registration twin's
// definitions (T), and a recording-fake-device run of the
// real step function proving the engaged / disengaged
// orchestration (B).
//
// Run: node scripts/wavec-ki1-dem-flip-wiring.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.ki1wire-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const src = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
const couplingSrc = readFileSync(join(ROOT, 'lib', 'coupling.ts'), 'utf8');
const groupsSrc = readFileSync(join(ROOT, 'lib', 'gpgpuGroups.ts'), 'utf8');
const runtimeSrc = readFileSync(join(ROOT, 'components', 'useGpgpuRuntime.ts'), 'utf8');
const section = (from, to) => src.slice(src.indexOf(from), src.indexOf(to));
const flipCommon = section('const FLIP3D_WGSL_COMMON', 'const FLIP3D_SPLAT_WGSL');
const splatWgsl = section('const FLIP3D_SPLAT_WGSL', 'const FLIP3D_DEPOSIT_WGSL');
const depositWgsl = section('const FLIP3D_DEPOSIT_WGSL', 'const FLIP3D_TRANSFER_READ');
const transferReadWgsl = section('const FLIP3D_TRANSFER_READ', 'const FLIP3D_COMPOSITE_WGSL');
const compositeWgsl = section('const FLIP3D_COMPOSITE_WGSL', 'const FLIP3D_PHI_WGSL');
const phiWgsl = section('const FLIP3D_PHI_WGSL', 'const FLIP3D_PHI_ADVECT_WGSL');
const velWgsl = section('const VEL_WGSL', 'const POS_WGSL');
const boundaryWgsl = section('const DEM_BOUNDARY_WGSL', 'const MPM_COMMON_WGSL');
const gridWgsl = section('const DEM_GRID_WGSL', 'const DEM_FORCE_WGSL');
const forceWgsl = section('const DEM_FORCE_WGSL', 'const DEM_INTEGRATE_WGSL');
const integrateWgsl = section('const DEM_INTEGRATE_WGSL', 'const DEM_LIFECYCLE_WGSL');
const lifecycleWgsl = section('const DEM_LIFECYCLE_WGSL', 'const DEM_FINALIZE_WGSL');
const finalizeWgsl = section('const DEM_FINALIZE_WGSL', 'const DEM_BOUNDARY_WGSL');

// ── S. WGSL / host source pins ──────────────────────────
check('S1 the FlipU pads are the coupling fields (liquidMass / demCouple / demMass), layout unchanged',
  flipCommon.includes('liquidMass   : f32,')
  && flipCommon.includes('demCouple    : u32,')
  && flipCommon.includes('demMass      : f32,'));
check('S2 the host constants pin the density anchor and the fixed-point scale',
  src.includes('const DEM_FLIP_LIQUID_DENSITY = 6.0 / Math.PI;')
  && src.includes('const FLIP3D_DEM_FIXED_SCALE = 256.0;'));
check('S3 the splat binds the kind mask at 4 and skips DEM-owned particles while coupled',
  splatWgsl.includes('@group(0) @binding(4) var<storage, read>       kindIn')
  && splatWgsl.includes('if (u.demCouple != 0u && kindIn[idx] != 0u) { return; }'));
check('S4 the deposit pass exists, writes the DEM channel only, and quantises the mass-weight first',
  depositWgsl.includes('@group(0) @binding(3) var<storage, read_write> demTransferI : array<atomic<i32>>;')
  && depositWgsl.includes('@binding(4)')
  && depositWgsl.includes('if (kindIn[idx] == 0u) { return; }')
  && depositWgsl.includes('let mq = i32(round(u.demMass * w * ${FLIP3D_DEM_FIXED_SCALE}));')
  && depositWgsl.includes('atomicAdd(&demTransferI[t + 0u], i32(round(vel.x * f32(mq))));')
  && depositWgsl.includes('atomicAdd(&demTransferI[t + 3u], mq);'));
check('S5 the composite mass-weights liquid + DEM + reaction, coverage stays the liquid one',
  compositeWgsl.includes('@group(0) @binding(3) var<storage, read_write> demTransferI : array<atomic<i32>>;')
  && compositeWgsl.includes('@group(0) @binding(4) var<storage, read_write> reactionI : array<atomic<i32>>;')
  && compositeWgsl.includes('if (u.demCouple != 0u) {')
  && compositeWgsl.includes('let mLiq = w * u.liquidMass;')
  && compositeWgsl.includes('let mTot = mLiq + dm.w;')
  && compositeWgsl.includes('vel = (tr.xyz * u.liquidMass + dm.xyz + rx.xyz) / mTot;'));
check('S6 phi never reads the DEM channel (DEM occupancy cannot inflate the liquid surface)',
  !phiWgsl.includes('demTransferI') && !phiWgsl.includes('flipDemAt'));
check('S7 the velocity pass samples the kind texture at 19 and skips DEM-owned particles in the couple',
  velWgsl.includes('@binding(19)')
  && velWgsl.includes('var demKindTex : texture_2d<f32>;')
  && velWgsl.includes('let coupleDemOwned = f3u.couple > 1.5')
  && velWgsl.includes('textureLoad(demKindTex, vec2i(i32(idx % texSizeU), i32(idx / texSizeU)), 0).r > 0.5;')
  && velWgsl.includes('if (f3u.couple > 0.5 && !coupleDemOwned) {'));
check('S8 the kind-mask flag and the four masked DEM passes (force untouched)',
  src.includes('const DEM_FLAG_KIND_MASK : u32 = 4u;')
  && gridWgsl.includes('@binding(6)') && gridWgsl.includes('dKind')
  && integrateWgsl.includes('@binding(7)') && integrateWgsl.includes('dKind')
  && lifecycleWgsl.includes('@binding(10)') && lifecycleWgsl.includes('dKind')
  && finalizeWgsl.includes('@binding(6)') && finalizeWgsl.includes('dKind')
  && gridWgsl.includes('if ((du.flags & DEM_FLAG_KIND_MASK) != 0u && dKind[i] == 0u) { return; }')
  && integrateWgsl.includes('if ((du.flags & DEM_FLAG_KIND_MASK) != 0u && dKind[i] == 0u) { return; }')
  && lifecycleWgsl.includes('if ((du.flags & DEM_FLAG_KIND_MASK) != 0u && dKind[idx] == 0u) { return; }')
  && finalizeWgsl.includes('if ((du.flags & DEM_FLAG_KIND_MASK) != 0u && dKind[idx] == 0u) { return; }')
  && !forceWgsl.includes('dKind'));
check('S9 the boundary pass converts through the lifecycle factor and deposits the opposite impulse',
  boundaryWgsl.includes('let dv = (targetVel - vProd) * (bu.transfer * fade);')
  && boundaryWgsl.includes('dVel[i] = vec4f(vPhys + dv * bu.speedFactor, dVel[i].w);')
  && boundaryWgsl.includes('let mq = i32(round(bu.demMass * w * bu.fixedScale));')
  && boundaryWgsl.includes('atomicAdd(&reactionI[t + 0u], i32(round(-dv.x * f32(mq))));')
  && !boundaryWgsl.includes('reactionI[t + 3u]'));
check('S10 the step derives one engagement condition and drives every consumer from it',
  src.includes('const demFlipGridSide = Boolean(f3Active && f3Grid && f3Dt > 0 && demStatePre && demKindPresent);')
  && src.includes('const demFlipPairSide = demFlipGridSide && f3Grid!.framesStepped > 0 && speed !== 0;')
  && src.includes('flipVelU[0] = demFlipPairSide ? 2 : (f3Active && f3Grid && f3Grid.framesStepped > 0 ? 1 : 0);')
  && src.includes('if (demFlipGridSide) u32[7] |= 4;')
  && src.includes('if (demFlipGridSide) runPositionPass();')
  && src.includes('bPass.setPipeline(ds.boundaryPipeline);')
  && src.includes('if (grid.reactionDirty) {'));
check('S11 the registration moved into the product list and the runtime publishes the kind designation',
  couplingSrc.includes('\n    demFlipGridPair(),')
  && groupsSrc.includes("export const DEM_KIND_MATERIAL_ID = 'dem';")
  && groupsSrc.includes('export function resolveDemKindMembership(')
  && runtimeSrc.includes('updateWebGPUDemKindData(state, wgDemKindRef.current)')
  && runtimeSrc.includes('const demKindAttrStands = parseGpgpuGroups('));

// ── T. JS transcription of the exchange semantics ───────
// The composite, transcribed from FLIP3D_COMPOSITE_WGSL's
// coupled branch, over one cell. Liquid deposits are the
// splat's own sums (weights and weight × velocity); the DEM
// channel and the reaction are momentum / mass ledgers.
const compositeTwin = (tr, dm, rx, liquidMass, coupled) => {
  if (!coupled) return [tr[0] / tr[3], tr[1] / tr[3], tr[2] / tr[3]];
  const mLiq = tr[3] * liquidMass;
  const mTot = mLiq + dm[3];
  if (mTot <= 1e-6) return [0, 0, 0];
  return [0, 1, 2].map((k) => (tr[k] * liquidMass + dm[k] + rx[k]) / mTot);
};
{
  // The liquid mass anchor: rho = 6/pi makes a radius-0.5
  // sphere exactly unit mass — the DEM plan's convention.
  const rho = 6.0 / Math.PI;
  const sphereVol = (4 / 3) * Math.PI * 0.5 ** 3;
  check('T1 the density anchor makes the reference sphere unit mass',
    Math.abs(rho * sphereVol - 1) < 1e-15, `rho*V=${rho * sphereVol}`);
  // One cell: two liquid particles, one DEM particle, one
  // reaction deposit. The composite must equal the
  // particle-level momentum / mass ratio.
  const E = 8, count = 64;
  const mL = rho * (2 * E) ** 3 / count;
  const liq = [
    { w: 0.6, v: [2, 0, 0] },
    { w: 0.3, v: [0, 4, 0] },
  ];
  const dem = [{ w: 0.5, m: 3, v: [1, 1, 1] }];
  const rx = [-0.75, 0, 0, 0];
  const tr = [0, 0, 0, 0];
  for (const p of liq) { tr[3] += p.w; p.v.forEach((vk, k) => { tr[k] += p.w * vk; }); }
  const dm = [0, 0, 0, 0];
  for (const p of dem) { dm[3] += p.w * p.m; p.v.forEach((vk, k) => { dm[k] += p.w * p.m * vk; }); }
  const got = compositeTwin(tr, dm, rx, mL, true);
  let P = [0, 0, 0], M = 0;
  for (const p of liq) { M += p.w * mL; p.v.forEach((vk, k) => { P[k] += p.w * mL * vk; }); }
  for (const p of dem) { M += p.w * p.m; p.v.forEach((vk, k) => { P[k] += p.w * p.m * vk; }); }
  P = P.map((pk, k) => pk + rx[k]);
  check('T2 the composite equals the particle-level momentum / mass ratio',
    got.every((gk, k) => Math.abs(gk - P[k] / M) < 1e-12),
    `got=${got} want=${P.map((pk) => pk / M)}`);
  const legacy = compositeTwin(tr, dm, rx, mL, false);
  check('T3 uncoupled, the composite is the liquid transfer ratio (legacy form)',
    Math.abs(legacy[0] - tr[0] / tr[3]) < 1e-15 && Math.abs(legacy[1] - tr[1] / tr[3]) < 1e-15);
}
{
  // The deposit pass's quantisation, transcribed: the
  // mass-weight is rounded FIRST (mq), momentum is rounded
  // against it — so the read-back ratio can never leave
  // the deposited velocities' range.
  let seed = 123456789;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  let momQ = [0, 0, 0], massQ = 0, P = [0, 0, 0], M = 0, bound = [0, 0, 0], massBound = 0, maxV = 0, n = 0;
  for (let i = 0; i < 200; i++) {
    const w = 0.05 + 0.95 * rnd();
    const m = [0.5, 3, 27][i % 3];
    const v = [0, 1, 2].map(() => (rnd() * 2 - 1) * 8);
    const mq = Math.round(m * w * 256);
    if (mq <= 0) continue;
    n += 1;
    massQ += mq;
    v.forEach((vk, k) => { momQ[k] += Math.round(vk * mq); });
    M += m * w;
    v.forEach((vk, k) => { P[k] += vk * m * w; });
    v.forEach((vk, k) => { bound[k] += (Math.abs(vk) * 0.5 + 0.5) / 256; maxV = Math.max(maxV, Math.abs(vk)); });
    massBound += 0.5 / 256;
  }
  const Pq = momQ.map((x) => x / 256), Mq = massQ / 256;
  check('T4 the quantised deposit closes against the exact sums within the rounding bound',
    Pq.every((pk, k) => Math.abs(pk - P[k]) <= bound[k]) && Math.abs(Mq - M) <= massBound,
    `dP=${Pq.map((pk, k) => Math.abs(pk - P[k]))} bound=${bound}`);
  check('T5 the quantised channel ratio stays inside the deposited velocity range',
    Pq.every((pk) => Math.abs(pk / Mq) <= maxV + 1e-9),
    `ratio=${Pq.map((pk) => pk / Mq)} maxV=${maxV}`);
}
{
  // The boundary application, transcribed from
  // DEM_BOUNDARY_WGSL over a constant couple field, with
  // the reaction deposited over the particle's own stencil:
  // the grid side must receive exactly the opposite of the
  // particles' momentum gain (within quantisation).
  const gridN = 8, velScale = 0.5, blend = 0.25, transfer = 0.8, factor = 60;
  const G = [0.5, -0.25, 1], B = [0.25, 0, 0.5];
  const parts = [
    { pos: [0, 0, 0], v: [1, 2, 3], m: 2 },
    { pos: [0.5, -0.5, 0.25], v: [-2, 0.5, 1], m: 5 },
    { pos: [-1, 1, -0.5], v: [0.25, -1, 2], m: 0.75 },
  ];
  let sumJ = [0, 0, 0], sumR = [0, 0, 0], bound = [0, 0, 0];
  for (const p of parts) {
    const vProd = p.v.map((vk) => vk / factor);
    const pic = G.map((gk) => gk * velScale);
    const flip = vProd.map((vk, k) => vk + (G[k] - B[k]) * velScale);
    const target = pic.map((pk, k) => pk + (flip[k] - pk) * blend);
    const dv = target.map((tk, k) => (tk - vProd[k]) * transfer);
    dv.forEach((dk, k) => { sumJ[k] += p.m * dk; });
    // The velocity write-back round trip: vProd + dv.
    const back = p.v.map((vk, k) => (vk + dv[k] * factor) / factor);
    check('T6 boundary conversion round trip is exact for one particle',
      back.every((bk, k) => Math.abs(bk - (vProd[k] + dv[k])) < 1e-12));
    // Stencil of the particle (cellPos basis, all corners in
    // range for these positions).
    const cellPos = p.pos.map((pk) => (pk / 16 + 0.5) * gridN - 0.5);
    const base = cellPos.map((ck) => Math.floor(ck));
    const frac = cellPos.map((ck, k) => ck - base[k]);
    const mq = Math.round(p.m * 256); // w folded below per corner
    for (let dz = 0; dz <= 1; dz++) for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
      const w = (dx ? frac[0] : 1 - frac[0]) * (dy ? frac[1] : 1 - frac[1]) * (dz ? frac[2] : 1 - frac[2]);
      const mqc = Math.round(p.m * w * 256);
      dv.forEach((dk, k) => {
        sumR[k] += Math.round(-dk * mqc) / 256;
        bound[k] += (Math.abs(dk) * 0.5 + 0.5) / 256;
      });
      void mq;
    }
  }
  check('T7 the reaction channel closes against the particles\' momentum gain',
    sumR.every((rk, k) => Math.abs(rk + sumJ[k]) <= bound[k]),
    `sumR=${sumR} sumJ=${sumJ} bound=${bound}`);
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
        updateWebGPUDemKindData } from './lib/webgpuCompute.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { initWebGPUCompute, stepWebGPUCompute, destroyWebGPUCompute, updateWebGPUDemKindData } = lib;

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
const TEX = 8;
const N = TEX * TEX;
const state = await initWebGPUCompute(TEX, new Float32Array(N * 4), new Float32Array(N * 4));
check('B1 init returns a state with the kind carriers and no designation',
  state !== null && state.demKindData === null && state.demKindBuf != null && state.demKindTex != null);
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
const flipParams = {
  active: true, resolution: 32, pressureIterations: 2, viscosity: 0,
  surfaceTension: 0, vorticityEnabled: false, vorticityEpsilon: 0,
  blend: 0.5, transfer: 0.5, bounceRadius: 50, fluidScale: 1, count: N,
};
const step = () => stepWebGPUCompute(state, true, 1 / 60, 0, 1, 0, 50, 0, 1, null, null, null, flipParams, demParams, null);
const lifeBg = () => device.bindGroupLog.find((bufs) => bufs.length === 11 && bufs.includes(state.dem.sleepDummyBuf));
const lifeIdx = () => device.bindGroupLog.findIndex((bufs) => bufs.length === 11 && bufs.includes(state.dem.sleepDummyBuf));
const posIdx = () => device.bindGroupLog.findIndex((bufs) => bufs.length === 7 && bufs[0] === state.posUBuf && bufs[3] === state.posBBuf);
const demFlags = () => new Uint32Array(lifeBg()[0]._data)[7];

// Step A: no designation — the coupling never engages.
device.bindGroupLog.length = 0;
step();
await flush();
const grid = state.flipGrid;
check('B2 disengaged: no deposit bind group is created',
  grid !== null && !device.bindGroupLog.some((bufs) => bufs.includes(grid.demTransferI) && bufs.includes(state.demKindBuf)));
check('B3 disengaged: the couple flag is 0 on the first FLIP step',
  state.flipVelUData[0] === 0, `couple=${state.flipVelUData[0]}`);
check('B4 disengaged: the DEM flags word is clear-history only (no kind-mask bit)',
  lifeBg() !== undefined && demFlags() === 1, `flags=${lifeBg() ? demFlags() : 'none'}`);
check('B5 disengaged: no position pass runs at all while the DEM group owns the frame',
  posIdx() === -1 && lifeIdx() >= 0, `pos=${posIdx()} life=${lifeIdx()}`);

// Publish a designation: the first ten particles are DEM-owned.
const kind = new Uint32Array(N);
for (let i = 0; i < 10; i++) kind[i] = 1;
updateWebGPUDemKindData(state, kind);
check('B6 the designation lands in the host mask and the GPU buffer',
  state.demKindData !== null && state.demKindData[0] === 1 && state.demKindData[63] === 0
  && new Uint32Array(state.demKindBuf._data)[0] === 1 && new Uint32Array(state.demKindBuf._data)[10] === 0);

// Step B: engaged — deposit, boundary, couple value 2.
device.bindGroupLog.length = 0;
step();
await flush();
check('B7 engaged: the deposit pass is dispatched (DEM channel + kind, no reaction)',
  device.bindGroupLog.some((bufs) => bufs.length === 5 && bufs.includes(grid.demTransferI) && bufs.includes(state.demKindBuf) && !bufs.includes(grid.reactionI)));
check('B8 engaged: the composite carries both extra channels',
  device.bindGroupLog.some((bufs) => bufs.length === 5 && bufs.includes(grid.reactionI) && bufs.includes(grid.demTransferI) && !bufs.includes(state.demKindBuf)));
check('B9 engaged: the couple flag carries 2 (DEM-owned particles skip the couple)',
  state.flipVelUData[0] === 2, `couple=${state.flipVelUData[0]}`);
check('B10 engaged: the boundary pass is dispatched (kind + reaction in one group)',
  device.bindGroupLog.some((bufs) => bufs.length === 7 && bufs.includes(state.demKindBuf) && bufs.includes(grid.reactionI)));
check('B11 engaged: the DEM flags word carries the kind-mask bit',
  lifeBg() !== undefined && (demFlags() & 4) === 4 && (demFlags() & 2) === 0, `flags=${lifeBg() ? demFlags() : 'none'}`);
check('B12 engaged: the position pass runs before the DEM group',
  posIdx() >= 0 && posIdx() < lifeIdx(), `pos=${posIdx()} life=${lifeIdx()}`);
check('B13 engaged: the reaction channel is marked dirty for the next step',
  grid.reactionDirty === true);

// Clear the designation — everything falls back to legacy.
updateWebGPUDemKindData(state, null);
check('B14 clearing the designation zeroes the buffer and drops the host mask',
  state.demKindData === null && new Uint32Array(state.demKindBuf._data).every((x) => x === 0));
device.bindGroupLog.length = 0;
step();
await flush();
check('B15 cleared: the couple flag is back to the legacy 1',
  state.flipVelUData[0] === 1, `couple=${state.flipVelUData[0]}`);
check('B16 cleared: no deposit and no boundary bind group',
  !device.bindGroupLog.some((bufs) => bufs.includes(grid.demTransferI) && bufs.includes(state.demKindBuf))
  && !device.bindGroupLog.some((bufs) => bufs.length === 7 && bufs.includes(state.demKindBuf) && bufs.includes(grid.reactionI)));
check('B17 cleared: the kind-mask bit is clear and no early position pass runs',
  lifeBg() !== undefined && (demFlags() & 4) === 0 && posIdx() === -1,
  `flags=${lifeBg() ? demFlags() : 'none'} pos=${posIdx()} life=${lifeIdx()}`);
check('B18 cleared: the stale reaction was consumed and cleared by the composite step',
  grid.reactionDirty === false);

destroyWebGPUCompute(state);
check('B19 destroy covers the kind buffer', state.demKindBuf.destroyCount === 1, `destroyCount=${state.demKindBuf.destroyCount}`);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

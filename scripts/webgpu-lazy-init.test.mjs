// WEBGPU-LAZY-INIT dedicated test: WebGPU initialization is
// gated on selection intent (stage 1) instead of running on
// every mount, and teardown destroys the device.
//
// (a) source pins for the wiring in the three changed files;
// (b) the two-stage decision as a pure function — every
//     combination of requested backend × environment ×
//     initialized state;
// (c) init-call counting through the real gate: WebGL-selecting
//     configs call init 0 times, WebGPU-selecting configs once;
// (d) a real init on a mock device: the state shape and the
//     routing resolution after completion match the pre-lazy
//     behaviour, and destroyWebGPUCompute now destroys the
//     device and releases the latest-device reference;
// (e) destroying a non-latest state leaves the latest device
//     standing.
import { build } from 'esbuild';
import fs from 'node:fs';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.webgpu-lazy-init-bundle-${process.pid}.mjs`);
const read = (rel) => fs.readFileSync(join(ROOT, rel), 'utf8');
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures++;
};

// GPU enum stubs — the FULL spec flag sets (a partial stub
// makes tsc infer "possibly undefined" for the missing flags
// program-wide; see the HOTSPOT-17 landing note).
globalThis.GPUBufferUsage = { MAP_READ: 0x01, MAP_WRITE: 0x02, COPY_SRC: 0x04, COPY_DST: 0x08, INDEX: 0x10, VERTEX: 0x20, UNIFORM: 0x40, STORAGE: 0x80, INDIRECT: 0x100, QUERY_RESOLVE: 0x200 };
globalThis.GPUTextureUsage = { TEXTURE_BINDING: 0x02, COPY_DST: 0x08, COPY_SRC: 0x04, RENDER_ATTACHMENT: 0x10 };
globalThis.GPUShaderStage = { COMPUTE: 0x4, VERTEX: 0x1, FRAGMENT: 0x2 };
globalThis.GPUMapMode = { READ: 0x1, WRITE: 0x2 };

await build({
  stdin: {
    contents: `
      export { resolveWebgpuInitDecision, resolveWebgpuInitGate, detectWebgpuEnvironmentSupported, resolveGpgpuExecutionFoundation } from './lib/gpgpuExecutionFoundation.ts';
      export { initWebGPUCompute, destroyWebGPUCompute, getLatestWebgpuDevice, getWebGPUInitCallCount } from './lib/webgpuCompute.ts';
      export { resolveGpgpuFrameRouting } from './components/gpgpuExecutionRouting.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch { /* gone */ }

// ---------- (a) source pins ----------
{
  const foundation = read('lib/gpgpuExecutionFoundation.ts');
  check('(a) foundation exports the two-stage decision', foundation.includes('export function resolveWebgpuInitDecision'));
  check('(a) foundation exports the init gate', foundation.includes('export function resolveWebgpuInitGate'));
  check('(a) foundation exports the environment probe', foundation.includes('export function detectWebgpuEnvironmentSupported'));
  check('(a) gate is stage-1 only (initialized enters as false)',
    foundation.includes('initialized: false'));

  const runtime = read('components/useGpgpuRuntime.ts');
  const startIdx = runtime.indexOf('const startWebgpuInit = (');
  const callIdx = runtime.indexOf('initWebGPUCompute(');
  check('(a) runtime has exactly one init call site',
    runtime.split('initWebGPUCompute(').length - 1 === 1,
    `count=${runtime.split('initWebGPUCompute(').length - 1}`);
  check('(a) the one call site lives inside startWebgpuInit', startIdx > -1 && callIdx > startIdx);
  const gateIdx = runtime.indexOf('resolveWebgpuInitGate(config, detectWebgpuEnvironmentSupported()).shouldInitialize');
  check('(a) seed effect is gated on stage 1', gateIdx > callIdx);
  const gateSeg = runtime.slice(gateIdx, gateIdx + 1400);
  check('(a) seed skip branch still settles the backend wait',
    gateSeg.includes('} else {') && gateSeg.includes('noteGpgpuBackendSettled(getSceneGeneration());'));
  check('(a) seed gate branch starts the shared init',
    gateSeg.includes('startWebgpuInit(wgPos, wgVel,'));
  const intentIdx = runtime.indexOf('const webgpuIntentShouldInit');
  check('(a) intent trigger exists', intentIdx > gateIdx);
  const intentSeg = runtime.slice(intentIdx, intentIdx + 1800);
  check('(a) intent trigger is guarded by state + in-flight',
    intentSeg.includes('if (webgpuStateRef.current || webgpuInitInFlightRef.current) return;'));
  check('(a) intent trigger seeds from the current initial arrays',
    intentSeg.includes('initDataRef.current') && intentSeg.includes('startWebgpuInit('));
  check('(a) in-flight flag is set at init start',
    runtime.includes('webgpuInitInFlightRef.current = true;'));

  const compute = read('lib/webgpuCompute.ts');
  const destroyIdx = compute.indexOf('export function destroyWebGPUCompute');
  const destroySeg = compute.slice(destroyIdx);
  const releaseIdx = destroySeg.indexOf('if (latestWebgpuDevice === state.device) latestWebgpuDevice = null;');
  const deviceDestroyIdx = destroySeg.indexOf('state.device.destroy();');
  check('(a) destroy releases the latest-device reference', releaseIdx > -1);
  check('(a) destroy destroys the device, after the release', deviceDestroyIdx > releaseIdx && releaseIdx > -1);
  check('(a) init counts its calls', compute.includes('webgpuInitCallCount++;'));
  check('(a) latest-device getter is exported', compute.includes('export function getLatestWebgpuDevice()'));
  check('(a) init-call counter getter is exported', compute.includes('export function getWebGPUInitCallCount()'));
}

// ---------- (b) two-stage decision, all combinations ----------
{
  const rows = [
    // [requestedBackend, environmentSupported, initialized, shouldInitialize, webgpuReady]
    ['webgpu-compute', true, false, true, false],
    ['webgpu-compute', true, true, false, true],
    ['webgpu-compute', false, false, false, false],
    ['webgpu-compute', false, true, false, true],
    ['webgl-gpgpu', true, false, false, false],
    ['webgl-gpgpu', true, true, false, false],
    ['webgl-gpgpu', false, false, false, false],
    ['webgl-gpgpu', false, true, false, false],
    ['disabled', true, false, false, false],
    ['disabled', true, true, false, false],
    ['disabled', false, false, false, false],
    ['disabled', false, true, false, false],
  ];
  for (const [requestedBackend, environmentSupported, initialized, shouldInitialize, webgpuReady] of rows) {
    const d = M.resolveWebgpuInitDecision({ requestedBackend, environmentSupported, initialized });
    check(`(b) decision ${requestedBackend}/env=${environmentSupported}/init=${initialized}`,
      d.shouldInitialize === shouldInitialize && d.webgpuReady === webgpuReady,
      JSON.stringify(d));
  }
}

// ---------- (c) init-call counting through the gate ----------
{
  const cfg = (overrides) => ({ ...M.DEFAULT_CONFIG, gpgpuEnabled: true, ...overrides });
  const runSeed = (config, env) => {
    // Twin of the seed effect's gate: the effect calls the
    // shared starter only when the gate opens.
    let calls = 0;
    if (M.resolveWebgpuInitGate(config, env).shouldInitialize) calls++;
    return calls;
  };
  check('(c) default config (auto + toggle off) initializes 0 times', runSeed(cfg({}), true) === 0);
  check('(c) preference webgl initializes 0 times', runSeed(cfg({ gpgpuExecutionPreference: 'webgl' }), true) === 0);
  check('(c) auto + toggle off initializes 0 times',
    runSeed(cfg({ gpgpuExecutionPreference: 'auto', gpgpuWebGPUEnabled: false }), true) === 0);
  check('(c) gpgpu disabled initializes 0 times',
    runSeed(cfg({ gpgpuEnabled: false, gpgpuExecutionPreference: 'webgpu' }), true) === 0);
  check('(c) webgpu requested but environment unsupported initializes 0 times',
    runSeed(cfg({ gpgpuExecutionPreference: 'webgpu' }), false) === 0);
  check('(c) preference webgpu initializes once', runSeed(cfg({ gpgpuExecutionPreference: 'webgpu' }), true) === 1);
  check('(c) auto + toggle on initializes once',
    runSeed(cfg({ gpgpuExecutionPreference: 'auto', gpgpuWebGPUEnabled: true }), true) === 1);
  check('(c) gate reports the requested backend',
    M.resolveWebgpuInitGate(cfg({ gpgpuExecutionPreference: 'webgpu' }), true).requestedBackend === 'webgpu-compute'
    && M.resolveWebgpuInitGate(cfg({}), true).requestedBackend === 'webgl-gpgpu');

  Object.defineProperty(globalThis, 'navigator', { value: { gpu: {} }, configurable: true });
  check('(c) environment probe sees navigator.gpu', M.detectWebgpuEnvironmentSupported() === true);
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  check('(c) environment probe reports a missing API', M.detectWebgpuEnvironmentSupported() === false);
}

// ---------- mock GPU ----------
function makeMockDevice() {
  const counts = {
    createShaderModule: 0, createComputePipeline: 0, createBindGroupLayout: 0,
    createPipelineLayout: 0, createBuffer: 0, createTexture: 0, destroy: 0,
    bufferDestroy: 0, textureDestroy: 0,
  };
  let nextId = 1;
  const device = {
    counts,
    lost: new Promise(() => {}),
    features: new Set(),
    onuncapturederror: null,
    queue: { writeBuffer() {}, writeTexture() {}, submit() {}, onSubmittedWorkDone: () => Promise.resolve() },
    createBuffer: () => { counts.createBuffer++; return { destroy() { counts.bufferDestroy++; }, mapAsync: () => Promise.resolve(), getMappedRange: () => new ArrayBuffer(16), unmap() {} }; },
    createTexture: () => { counts.createTexture++; return { createView: () => ({}), destroy() { counts.textureDestroy++; } }; },
    createBindGroupLayout: (desc) => { counts.createBindGroupLayout++; return { __bglId: nextId++, desc }; },
    createPipelineLayout: (desc) => { counts.createPipelineLayout++; return { __plId: nextId++, desc }; },
    createShaderModule: (desc) => { counts.createShaderModule++; return { __moduleId: nextId++, code: desc.code }; },
    createComputePipeline: (desc) => { counts.createComputePipeline++; const id = nextId++; return { __pipelineId: id, desc, getBindGroupLayout: () => ({ __fromPipeline: id }) }; },
    createBindGroup: () => ({}),
    destroy() { counts.destroy++; },
  };
  return device;
}
let currentDevice = null;
{
  const adapter = {
    limits: new Proxy({}, { get: () => 8192 }),
    features: new Set(),
    info: { vendor: 'mock', architecture: 'mock', isFallbackAdapter: false },
    requestDevice: async () => currentDevice,
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: { gpu: { requestAdapter: async () => adapter } },
    configurable: true,
  });
}

// ---------- (d) real init, routing shape, destroy ----------
{
  const cfg = { ...M.DEFAULT_CONFIG, gpgpuEnabled: true, gpgpuExecutionPreference: 'webgpu' };
  const dev = makeMockDevice();
  currentDevice = dev;
  const pos = new Float32Array(16);
  const vel = new Float32Array(16);
  const before = M.getWebGPUInitCallCount();
  const state = await M.initWebGPUCompute(2, pos, vel, null, null);
  check('(d) init returns a state on a WebGPU-selecting scene', state !== null);
  check('(d) init call count increments by exactly one', M.getWebGPUInitCallCount() === before + 1);
  check('(d) state carries the mock device', state && state.device === dev);
  check('(d) latest device is the new device', M.getLatestWebgpuDevice() === dev);
  check('(d) state shape matches the pre-lazy form',
    !!state && state.texSize === 2 && !!state.velPipeline && !!state.posPipeline && !!state.posABuf && !!state.attrTexture);

  const readyFoundation = M.resolveGpgpuExecutionFoundation(cfg, { webgpuAvailable: true });
  check('(d) foundation resolves webgpu-compute once initialized',
    readyFoundation.backend === 'webgpu-compute' && readyFoundation.requestedBackend === 'webgpu-compute');
  const pendingFoundation = M.resolveGpgpuExecutionFoundation(cfg, { webgpuAvailable: false });
  check('(d) foundation still falls back while unavailable (pre-lazy semantics)',
    pendingFoundation.backend === 'webgl-gpgpu' && pendingFoundation.reason.includes('unavailable'));

  const posTex = { __posTex: true };
  const fallbackTex = { __fallbackTex: true };
  const routingReady = M.resolveGpgpuFrameRouting({
    config: cfg, webgpuState: state, webgpuPosTexture: posTex, fallbackPosTexture: fallbackTex,
  });
  check('(d) frame routing uses WebGPU once the state stands',
    routingReady.useWebGPU === true && routingReady.outputPosTexture === posTex);
  const routingPending = M.resolveGpgpuFrameRouting({
    config: cfg, webgpuState: null, webgpuPosTexture: null, fallbackPosTexture: fallbackTex,
  });
  check('(d) frame routing stays on the fallback texture before init lands',
    routingPending.useWebGPU === false && routingPending.outputPosTexture === fallbackTex);

  M.destroyWebGPUCompute(state);
  check('(d) destroy destroys the device exactly once', dev.counts.destroy === 1, `destroy=${dev.counts.destroy}`);
  check('(d) destroy releases the latest-device reference', M.getLatestWebgpuDevice() === null);
  check('(d) destroy still destroys the pool buffers', dev.counts.bufferDestroy > 0, `bufferDestroy=${dev.counts.bufferDestroy}`);
}

// ---------- (e) non-latest destroy keeps the latest device ----------
{
  const dev2 = makeMockDevice();
  currentDevice = dev2;
  const state2 = await M.initWebGPUCompute(2, new Float32Array(16), new Float32Array(16), null, null);
  check('(e) second init stands as latest', M.getLatestWebgpuDevice() === dev2);

  let device3Destroys = 0;
  const buf = () => ({ destroy() {} });
  const fakeState = {
    device: { destroy() { device3Destroys++; } },
    posABuf: buf(), posBBuf: buf(), velABuf: buf(), velBBuf: buf(),
    morphBuf: buf(), morphNormalBuf: buf(), initPosBuf: buf(), prevPosBuf: buf(),
    particleLifeBuf: buf(), velUBuf: buf(), posUBuf: buf(),
    stagingBuf: buf(), velStagingBuf: buf(), fluidUBuf: buf(), fluidDummyBuf: buf(),
    fluidABuf: null, fluidBBuf: null, flipUBuf: buf(), flipVelUBuf: buf(),
    flipDummyTex: buf(), attrTexture: buf(), demKindBuf: buf(), demKindTex: buf(),
    liveDummyTex: buf(),
    liveRep: null, liveFx: null, flipGrid: null, dem: null, mpm: null,
    freeList: null, sleepingConsumer: null, sleeping: null, sphGrid: null, sphState: null,
  };
  M.destroyWebGPUCompute(fakeState);
  check('(e) non-latest state device is destroyed', device3Destroys === 1);
  check('(e) latest device survives a non-latest destroy', M.getLatestWebgpuDevice() === dev2);
  check('(e) latest device itself is not destroyed', dev2.counts.destroy === 0);

  M.destroyWebGPUCompute(state2);
  check('(e) cleanup: latest released after its own destroy',
    M.getLatestWebgpuDevice() === null && dev2.counts.destroy === 1);
}

// ---------- (f) race: stale flight + gate-closed reseed ----------
{
  const runtime = read('components/useGpgpuRuntime.ts');
  // The seed cleanup is the only place the generation advances
  // without a new init starting. Its bump is written as the
  // statement `webgpuInitGenRef.current++;` (the starter uses
  // the prefix form inside startWebgpuInit), so it can be
  // located exactly. The completion handlers lower the
  // in-flight flag only on a generation match, so a flight
  // orphaned by this cleanup never lowers the flag itself:
  // whether the flag comes down at all is decided here.
  const bumpIdx = runtime.indexOf('webgpuInitGenRef.current++;');
  check('(f) seed cleanup generation bump is locatable', bumpIdx > -1);
  const cleanupSeg = runtime.slice(bumpIdx, bumpIdx + 400);
  const cleanupResetsFlag = cleanupSeg.includes('webgpuInitInFlightRef.current = false;');
  check('(f) seed cleanup lowers the in-flight flag it orphans', cleanupResetsFlag);
  // The other half of the discipline: a stale landing must NOT
  // lower the flag — by then it belongs to the newer flight.
  check('(f) completion lowers the flag only on a generation match',
    runtime.includes('if (initGen === webgpuInitGenRef.current) webgpuInitInFlightRef.current = false;'));
  const catchIdx = runtime.indexOf('if (initGen !== webgpuInitGenRef.current) return;');
  check('(f) failure path returns before lowering the flag on a mismatch',
    catchIdx > -1 && runtime.slice(catchIdx, catchIdx + 200).includes('webgpuInitInFlightRef.current = false;'));

  // Sequence walk over a model whose steps mirror the product
  // statements pinned above (the cleanup step follows the
  // product source as measured): start a flight, reseed into
  // a gate-closed run (cleanup, then no new start), and let
  // the orphaned flight land. The flag must be down and the
  // intent trigger unblocked afterwards — on the success
  // landing and on the failure landing alike. Before the fix
  // the cleanup step did not lower the flag, the stale
  // landings could not lower it either, and the intent
  // trigger stayed blocked for the rest of the session.
  const makeModel = () => {
    let gen = 0;
    let inFlight = false;
    let state = null;
    return {
      start() { const g = ++gen; inFlight = true; return g; },
      cleanup() { gen++; if (cleanupResetsFlag) inFlight = false; },
      complete(g) { if (g === gen) inFlight = false; if (g !== gen) return; state = {}; },
      fail(g) { if (g !== gen) return; inFlight = false; },
      intentBlocked() { return state !== null || inFlight; },
      get inFlight() { return inFlight; },
    };
  };
  {
    const m = makeModel();
    const gA = m.start();
    m.cleanup();
    // Gate-closed seed run: no start() call.
    m.complete(gA);
    check('(f) stale success after a gate-closed reseed leaves the flag down', m.inFlight === false);
    check('(f) intent trigger is unblocked after the stale success', m.intentBlocked() === false);
  }
  {
    const m = makeModel();
    const gA = m.start();
    m.cleanup();
    m.fail(gA);
    check('(f) stale failure after a gate-closed reseed leaves the flag down', m.inFlight === false);
    check('(f) intent trigger is unblocked after the stale failure', m.intentBlocked() === false);
  }
  {
    // No-clobber: a gate-open reseed starts flight B; flight
    // A's stale landing must not lower B's flag.
    const m = makeModel();
    const gA = m.start();
    m.cleanup();
    const gB = m.start();
    m.complete(gA);
    check('(f) stale landing does not lower the newer flight flag', m.inFlight === true);
    m.complete(gB);
    check('(f) current flight landing lowers the flag', m.inFlight === false);
  }
}

console.log(`\n${checks - failures}/${checks} checks, ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

// FIX-458 dedicated test: the WebGPU device-health
// notification ownership (latestWebgpuDevice in
// lib/webgpuCompute.ts) follows init CALL order, not
// device-acquisition COMPLETION order.
//
// The defect (Astra full-audit C1, verified in real code):
// initWebGPUCompute assigned latestWebgpuDevice
// unconditionally when its requestDevice resolved. Two
// inits in flight can complete out of order — the runtime
// (components/useGpgpuRuntime.ts) adopts the device of the
// LATEST-CALLED init by generation and destroys a stale
// init's state when it lands late. With completion-order
// assignment, the stale init's late completion overwrote
// the slot (live device -> stale device), and the runtime's
// destroy of the stale state then released the reference
// (stale -> null). For the rest of the session the LIVE
// device's lost / uncaptured-error handlers failed the
// identity check and its failure notifications were
// silently discarded.
//
// (a) source pins for the guarded claim;
// (b) inverted completion order (the reproduction): the
//     late stale init must not take the slot, the live
//     device's uncaptured error and loss must report, the
//     stale device's must not, and destroying the stale
//     state must leave the live device standing;
// (c) forward completion order (control): the later call
//     takes the slot as before;
// (d) after the owner is destroyed, a still-older in-flight
//     init completing late must not claim the empty slot.
import { build } from 'esbuild';
import fs from 'node:fs';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-458-bundle-${process.pid}.mjs`);
const read = (rel) => fs.readFileSync(join(ROOT, rel), 'utf8');
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures++;
};

// GPU enum stubs — the FULL spec flag sets (see the
// webgpu-lazy-init test's note on partial stubs).
globalThis.GPUBufferUsage = { MAP_READ: 0x01, MAP_WRITE: 0x02, COPY_SRC: 0x04, COPY_DST: 0x08, INDEX: 0x10, VERTEX: 0x20, UNIFORM: 0x40, STORAGE: 0x80, INDIRECT: 0x100, QUERY_RESOLVE: 0x200 };
globalThis.GPUTextureUsage = { TEXTURE_BINDING: 0x02, COPY_DST: 0x08, COPY_SRC: 0x04, RENDER_ATTACHMENT: 0x10 };
globalThis.GPUShaderStage = { COMPUTE: 0x4, VERTEX: 0x1, FRAGMENT: 0x2 };
globalThis.GPUMapMode = { READ: 0x1, WRITE: 0x2 };

await build({
  stdin: {
    contents: `
      export { initWebGPUCompute, destroyWebGPUCompute, getLatestWebgpuDevice } from './lib/webgpuCompute.ts';
      export { getGpuDeviceHealthState } from './lib/gpuDeviceHealth.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch { /* gone */ }

const flush = () => new Promise((r) => setTimeout(r, 0));

// ---------- (a) source pins ----------
{
  const compute = read('lib/webgpuCompute.ts');
  const initIdx = compute.indexOf('export async function initWebGPUCompute');
  const initSeg = compute.slice(initIdx, initIdx + 9000);
  check('(a) init captures its entry sequence', initSeg.includes('const initSeq = ++webgpuInitSeq;'));
  check('(a) the latest-device claim is guarded by entry sequence',
    initSeg.includes('if (initSeq > latestWebgpuDeviceSeq)'));
  const claimIdx = initSeg.indexOf('if (initSeq > latestWebgpuDeviceSeq)');
  const claimSeg = initSeg.slice(claimIdx, claimIdx + 200);
  check('(a) the guarded claim assigns the device and its sequence together',
    claimSeg.includes('latestWebgpuDevice = device;') && claimSeg.includes('latestWebgpuDeviceSeq = initSeq;'));
  check('(a) handlers still gate on the latest-device identity',
    initSeg.includes('if (device !== latestWebgpuDevice) return;'));
}

// ---------- mock GPU with controllable acquisition order ----------
function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
function makeMockDevice() {
  const counts = { destroy: 0, bufferDestroy: 0, textureDestroy: 0 };
  let nextId = 1;
  const lostCtl = deferred();
  const device = {
    counts,
    lostCtl,
    lost: lostCtl.promise,
    features: new Set(),
    onuncapturederror: null,
    queue: { writeBuffer() {}, writeTexture() {}, submit() {}, onSubmittedWorkDone: () => Promise.resolve() },
    createBuffer: () => ({ destroy() { counts.bufferDestroy++; }, mapAsync: () => Promise.resolve(), getMappedRange: () => new ArrayBuffer(16), unmap() {} }),
    createTexture: () => ({ createView: () => ({}), destroy() { counts.textureDestroy++; } }),
    createBindGroupLayout: (desc) => ({ __bglId: nextId++, desc }),
    createPipelineLayout: (desc) => ({ __plId: nextId++, desc }),
    createShaderModule: (desc) => ({ __moduleId: nextId++, code: desc.code }),
    createComputePipeline: (desc) => { const id = nextId++; return { __pipelineId: id, desc, getBindGroupLayout: () => ({ __fromPipeline: id }) }; },
    createBindGroup: () => ({}),
    destroy() { counts.destroy++; },
  };
  return device;
}
// One flight per init call, in call order. requestAdapter
// hands out the next flight's adapter; that adapter's
// requestDevice waits on the flight's deferred, so the test
// decides which init's acquisition completes first.
const flights = [];
let adapterCalls = 0;
Object.defineProperty(globalThis, 'navigator', {
  value: {
    gpu: {
      requestAdapter: async () => {
        const flight = flights[adapterCalls++];
        return {
          limits: new Proxy({}, { get: () => 8192 }),
          features: new Set(),
          info: { vendor: 'mock', architecture: 'mock', isFallbackAdapter: false },
          requestDevice: () => flight.deviceCtl.promise,
        };
      },
    },
  },
  configurable: true,
});
function startInit() {
  const flight = { deviceCtl: deferred(), device: makeMockDevice() };
  flights.push(flight);
  const promise = M.initWebGPUCompute(2, new Float32Array(16), new Float32Array(16), null, null);
  return { flight, promise };
}
async function completeInit(started) {
  started.flight.deviceCtl.resolve(started.flight.device);
  return started.promise;
}
const health = () => M.getGpuDeviceHealthState();

// ---------- (b) inverted completion order (reproduction) ----------
{
  const a = startInit(); // called first (older generation)
  const b = startInit(); // called second (the generation the runtime adopts)
  const stateB = await completeInit(b); // B's acquisition completes FIRST
  check('(b) after B completes first, latest is B', M.getLatestWebgpuDevice() === b.flight.device);
  const stateA = await completeInit(a); // A's acquisition completes LATE
  check('(b) stale A completing late does not take the slot',
    M.getLatestWebgpuDevice() === b.flight.device,
    `latest is ${M.getLatestWebgpuDevice() === a.flight.device ? 'A (stale)' : 'other'}`);

  const epochBefore = health().epoch;
  b.flight.device.onuncapturederror({ error: { message: 'live-device error (b)' } });
  check('(b) live device B uncaptured error is reported',
    health().lastUncapturedError?.message === 'live-device error (b)' && health().epoch === epochBefore + 1,
    `epoch ${epochBefore} -> ${health().epoch}, last=${JSON.stringify(health().lastUncapturedError)}`);
  a.flight.device.onuncapturederror({ error: { message: 'stale-device error (a)' } });
  check('(b) stale device A uncaptured error stays unreported',
    health().epoch === epochBefore + 1 && health().lastUncapturedError?.message === 'live-device error (b)');

  // The runtime destroys a stale init's state when it lands.
  M.destroyWebGPUCompute(stateA);
  check('(b) destroying the stale state leaves the live device standing',
    M.getLatestWebgpuDevice() === b.flight.device,
    `latest after stale destroy: ${M.getLatestWebgpuDevice() === null ? 'null' : 'other'}`);

  b.flight.device.lostCtl.resolve({ reason: 'unknown', message: 'live device lost (b)' });
  await flush();
  check('(b) live device B loss is reported after the stale destroy',
    health().webgpuLost?.message === 'live device lost (b)',
    `webgpuLost=${JSON.stringify(health().webgpuLost)}`);

  M.destroyWebGPUCompute(stateB);
  check('(b) cleanup: latest released after the live state is destroyed',
    M.getLatestWebgpuDevice() === null);
}

// ---------- (c) forward completion order (control) ----------
{
  const c = startInit();
  const stateC = await completeInit(c);
  check('(c) forward order: first init takes the slot', M.getLatestWebgpuDevice() === c.flight.device);
  const d = startInit();
  const stateD = await completeInit(d);
  check('(c) forward order: second init takes the slot', M.getLatestWebgpuDevice() === d.flight.device);
  const epochBefore = health().epoch;
  c.flight.device.onuncapturederror({ error: { message: 'superseded-device error (c)' } });
  check('(c) superseded device C error stays unreported', health().epoch === epochBefore);
  d.flight.device.onuncapturederror({ error: { message: 'current-device error (d)' } });
  check('(c) current device D error is reported',
    health().lastUncapturedError?.message === 'current-device error (d)' && health().epoch === epochBefore + 1);
  M.destroyWebGPUCompute(stateC);
  M.destroyWebGPUCompute(stateD);
  check('(c) cleanup: latest released', M.getLatestWebgpuDevice() === null);
}

// ---------- (d) no resurrection after the owner is destroyed ----------
{
  const e = startInit(); // older call, stays in flight
  const f = startInit(); // newer call
  const stateF = await completeInit(f);
  check('(d) newer init F takes the slot', M.getLatestWebgpuDevice() === f.flight.device);
  M.destroyWebGPUCompute(stateF);
  check('(d) owner destroy releases the slot', M.getLatestWebgpuDevice() === null);
  const stateE = await completeInit(e); // E completes only now
  check('(d) older in-flight init does not claim the released slot',
    M.getLatestWebgpuDevice() === null,
    `latest is ${M.getLatestWebgpuDevice() === e.flight.device ? 'E (stale)' : 'other'}`);
  const epochBefore = health().epoch;
  e.flight.device.onuncapturederror({ error: { message: 'orphan-device error (e)' } });
  check('(d) orphan device E error stays unreported', health().epoch === epochBefore);
  M.destroyWebGPUCompute(stateE);
}

console.log(`\n${checks - failures}/${checks} checks, ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

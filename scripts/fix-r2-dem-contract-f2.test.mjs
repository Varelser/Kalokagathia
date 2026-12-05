// FIX-R2-DEM-CONTRACT-F2 (REVIEW2 DEM-8, follow-up) —
// the generation-side guard of
// captureWebGPUDiagSnapshotOnDemand must follow the
// frame contract fixed by FIX-R2-DEM-CONTRACT on the
// assembly side: the frame counter is 1-based (0-init,
// pre-incremented per step), so frame 0 names no step
// and -1 is the unstaged mark.
//
// Background: the function read the raw
// state.diagFrameCounter, which never goes negative,
// so the old guard `if (frame < 0)` never fired. A kick
// before the first step could store the pre-step
// initial buffers as a frame-0 snapshot, mislabelling
// the initial state with a frame label. The fix
// tightens the guard to `frame < 1` and documents the
// contract basis in the code comment. The normal
// on-demand path (post-step capture, pending fold,
// existing-snapshot short-circuit, replacement of an
// older snapshot) is unchanged.
//
// Behavioural checks drive the real
// captureWebGPUDiagSnapshotOnDemand against fake
// devices / states. On the unmodified tree exactly 7
// checks FAIL (the pre-step capture and its traces);
// the 8 guard checks pass there too. (Re-created
// 2026-12-05 for the re-implementation; the original
// file was lost with the isolated tree.)
// Run: node scripts/fix-r2-dem-contract-f2.test.mjs   (from the project root)
import { build } from 'esbuild';
import { unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-dem-contract-f2-bundle-${process.pid}.mjs`);
const ENTRY = join(ROOT, 'scripts', `.fix-r2-dem-contract-f2-entry-${process.pid}.ts`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// Node has no WebGPU globals; the lib reads them at call
// time. Installed via Reflect.set on purpose (see the
// pairlatch test for why a plain assignment is avoided).
Reflect.set(globalThis, 'GPUBufferUsage', { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, STORAGE: 128 });
Reflect.set(globalThis, 'GPUMapMode', { READ: 1, WRITE: 2 });

writeFileSync(ENTRY, `export { captureWebGPUDiagSnapshotOnDemand } from '${join(ROOT, 'lib/webgpuCompute.ts')}';\n`);
await build({
  entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm',
  outfile: BUNDLE, logLevel: 'silent',
});
const { captureWebGPUDiagSnapshotOnDemand } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
unlinkSync(ENTRY);

// ── Fake device / state ────────────────────────────────
// texSize 2 → N = 4 particles → N*16 = 64 bytes = 16 floats.
const pat = (base) => Float32Array.from({ length: 16 }, (_, i) => base + i);
const eq = (a, b) => !!a && a.length === b.length && a.every((v, i) => v === b[i]);

function makeDevice(opts = {}) {
  const device = {
    createBufferCalls: 0,
    submitCalls: 0,
    copies: [],
    fillQueue: [],
    failCreate: !!opts.failCreate,
    createBuffer() {
      device.createBufferCalls += 1;
      if (device.failCreate) throw new Error('createBuffer failed');
      const fill = device.fillQueue.length ? device.fillQueue.shift() : pat(0);
      const ab = new ArrayBuffer(64);
      new Float32Array(ab).set(fill);
      return {
        _ab: ab,
        mapState: 'unmapped',
        async mapAsync() { this.mapState = 'mapped'; },
        getMappedRange() { return this._ab; },
        unmap() { this.mapState = 'unmapped'; },
        destroy() {},
      };
    },
    createCommandEncoder() {
      return {
        copyBufferToBuffer(src, _so, dst, _do, _size) { device.copies.push({ src, dst }); },
        finish() { return {}; },
      };
    },
    queue: {
      submit() { device.submitCalls += 1; },
      writeBuffer() {},
    },
  };
  return device;
}

function makeState(device, frame) {
  return {
    diagOnDemandPending: false,
    diagFrameCounter: frame,
    diagSnapshot: null,
    texSize: 2,
    device,
    posABuf: { id: 'posA' }, posBBuf: { id: 'posB' },
    velABuf: { id: 'velA' }, velBBuf: { id: 'velB' },
  };
}

// ── The defect: a kick before the first step (frame 0) ──
{
  const device = makeDevice();
  const state = makeState(device, 0);
  const result = await captureWebGPUDiagSnapshotOnDemand(state, true);
  check('A1 pre-step kick (ping A) returns no snapshot', result === null,
    `got ${result && result.frame}`);
  check('A2 pre-step kick (ping A) stores nothing', state.diagSnapshot === null);
  check('A3 pre-step kick creates no staging buffers', device.createBufferCalls === 0,
    `createBufferCalls=${device.createBufferCalls}`);
}
{
  const device = makeDevice();
  const state = makeState(device, 0);
  const result = await captureWebGPUDiagSnapshotOnDemand(state, false);
  check('A4 pre-step kick (ping B) returns no snapshot', result === null,
    `got ${result && result.frame}`);
  check('A5 pre-step kick (ping B) stores nothing', state.diagSnapshot === null);
}
{
  const device = makeDevice();
  const state = makeState(device, 0);
  await captureWebGPUDiagSnapshotOnDemand(state, true);
  check('A6 pre-step kick submits no capture', device.submitCalls === 0,
    `submitCalls=${device.submitCalls}`);
  const again = await captureWebGPUDiagSnapshotOnDemand(state, true);
  check('A7 repeated pre-step kick still yields no snapshot', again === null,
    `got ${again && again.frame}`);
}

// ── Guard checks (pass on both trees) ──────────────────
{
  const device = makeDevice();
  device.fillQueue = [pat(100), pat(200)];
  const state = makeState(device, 3);
  const snap = await captureWebGPUDiagSnapshotOnDemand(state, true);
  check('G1 post-step capture stores and returns the stepped frame',
    !!snap && snap.frame === 3 && state.diagSnapshot === snap && state.diagOnDemandPending === false);
  check('G2 stored contents are the captured position / velocity bytes',
    !!snap && eq(snap.positions, pat(100)) && eq(snap.velocities, pat(200)));
  check('G3 ping A reads the A buffers',
    device.copies.length === 2 && device.copies[0].src === state.posABuf && device.copies[1].src === state.velABuf);
}
{
  const device = makeDevice();
  const state = makeState(device, 4);
  await captureWebGPUDiagSnapshotOnDemand(state, false);
  check('G4 ping B reads the B buffers',
    device.copies.length === 2 && device.copies[0].src === state.posBBuf && device.copies[1].src === state.velBBuf);
}
{
  const device = makeDevice();
  const state = makeState(device, 3);
  const existing = { positions: pat(1), velocities: pat(2), frame: 5, capturedAtMs: 0 };
  state.diagSnapshot = existing;
  const result = await captureWebGPUDiagSnapshotOnDemand(state, true);
  check('G5 a snapshot covering the frame short-circuits without capture',
    result === existing && device.createBufferCalls === 0);
}
{
  const device = makeDevice();
  device.fillQueue = [pat(300), pat(400)];
  const state = makeState(device, 5);
  state.diagSnapshot = { positions: pat(1), velocities: pat(2), frame: 2, capturedAtMs: 0 };
  const result = await captureWebGPUDiagSnapshotOnDemand(state, true);
  check('G6 an older snapshot is replaced by the current frame',
    !!result && result.frame === 5 && eq(result.positions, pat(300)));
}
{
  const device = makeDevice();
  const state = makeState(device, 3);
  const existing = { positions: pat(1), velocities: pat(2), frame: 1, capturedAtMs: 0 };
  state.diagSnapshot = existing;
  state.diagOnDemandPending = true;
  const result = await captureWebGPUDiagSnapshotOnDemand(state, true);
  check('G7 a pending capture folds to the current snapshot',
    result === existing && device.createBufferCalls === 0);
}
{
  const device = makeDevice({ failCreate: true });
  const state = makeState(device, 3);
  const result = await captureWebGPUDiagSnapshotOnDemand(state, true);
  check('G8 capture failure degrades to the previous snapshot and clears pending',
    result === null && state.diagOnDemandPending === false);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

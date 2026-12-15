// DEM S62 follow-up (snapshot freshness defect) — the
// on-demand paired capture. Functional checks run the
// real captureWebGPUDiagSnapshotOnDemand against a fake
// device whose encoder applies copies at submit time:
// (1) the pair comes from the ping-selected buffers and
// is labelled with diagFrameCounter, (2) the other ping
// side is selected when pingIsA is false, (3) concurrent
// kicks collapse into one capture, (4) an already-current
// snapshot short-circuits without touching the device,
// (5) a failed map keeps the previous snapshot. Source
// pins cover the wiring (pair waiter floor, provider
// ping pass-through, stale kick in readDiagFramePair).
import { build } from 'esbuild';
import { readFileSync, writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', `.fresh-entry-${process.pid}.ts`);
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'fresh-')), 'bundle.mjs');
writeFileSync(ENTRY, `
export { captureWebGPUDiagSnapshotOnDemand } from ${JSON.stringify(join(ROOT, 'lib/webgpuCompute.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

// Node has no WebGPU globals; the capture reads them at
// call time, so provide the standard values. Installed
// via Reflect.set on purpose: a plain assignment (or a
// defineProperty call) in an included JS file augments
// the global's declared type for the whole program and
// breaks tsc in unrelated files.
Reflect.set(globalThis, 'GPUBufferUsage', { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, STORAGE: 128 });
Reflect.set(globalThis, 'GPUMapMode', { READ: 1, WRITE: 2 });

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };

const N = 4; // texSize 2
const seq = (base) => Float32Array.from({ length: N * 4 }, (_, i) => base + i);

function makeState() {
  const stats = { buffersCreated: 0, submits: 0 };
  const srcBuf = (data) => ({ _data: data });
  const device = {
    createBuffer: () => {
      stats.buffersCreated++;
      const buf = {
        _data: new Float32Array(N * 4),
        mapState: 'unmapped',
        destroyed: false,
        async mapAsync() { this.mapState = 'mapped'; },
        getMappedRange() { return this._data.buffer; },
        unmap() { this.mapState = 'unmapped'; },
        destroy() { this.destroyed = true; },
      };
      return buf;
    },
    createCommandEncoder: () => {
      const copies = [];
      return {
        copyBufferToBuffer: (src, _so, dst, _do, _size) => copies.push([src, dst]),
        finish: () => ({ copies }),
      };
    },
    queue: {
      submit: (cmds) => {
        stats.submits++;
        for (const cmd of cmds) for (const [src, dst] of cmd.copies) dst._data.set(src._data);
      },
    },
  };
  const state = {
    texSize: 2,
    device,
    posABuf: srcBuf(seq(1)), posBBuf: srcBuf(seq(101)),
    velABuf: srcBuf(seq(201)), velBBuf: srcBuf(seq(301)),
    diagFrameCounter: 42,
    diagSnapshot: null,
    diagOnDemandPending: false,
  };
  return { state, stats };
}

{
  const { state, stats } = makeState();
  const snap = await M.captureWebGPUDiagSnapshotOnDemand(state, true);
  ok(snap !== null && snap.frame === 42, 'capture stores a snapshot labelled with diagFrameCounter', `${snap && snap.frame}`);
  ok(snap && snap.positions[0] === 1 && snap.positions[15] === 16, 'positions come from the ping-A buffer', `${snap && snap.positions[0]}`);
  ok(snap && snap.velocities[0] === 201 && snap.velocities[15] === 216, 'velocities come from the ping-A buffer', `${snap && snap.velocities[0]}`);
  ok(state.diagSnapshot === snap, 'the snapshot is stored on the state');
  ok(stats.buffersCreated === 2 && stats.submits === 1, 'exactly one paired capture ran', `${stats.buffersCreated}/${stats.submits}`);
  ok(state.diagOnDemandPending === false, 'the pending flag clears after the capture');
}
{
  const { state } = makeState();
  const snap = await M.captureWebGPUDiagSnapshotOnDemand(state, false);
  ok(snap && snap.positions[0] === 101 && snap.velocities[0] === 301, 'pingIsA=false selects the B buffers', `${snap && snap.positions[0]}/${snap && snap.velocities[0]}`);
}
{
  const { state, stats } = makeState();
  const p1 = M.captureWebGPUDiagSnapshotOnDemand(state, true);
  const p2 = M.captureWebGPUDiagSnapshotOnDemand(state, true);
  const [r1, r2] = await Promise.all([p1, p2]);
  ok(stats.buffersCreated === 2, 'concurrent kicks collapse into one capture', `${stats.buffersCreated}`);
  ok(r1 !== null && r1.frame === 42, 'the first kick resolves with the captured pair');
  ok(r2 === null || r2.frame === 42, 'the collapsed kick returns the current snapshot state', `${r2 && r2.frame}`);
}
{
  const { state, stats } = makeState();
  state.diagSnapshot = { positions: seq(7), velocities: seq(9), frame: 42, capturedAtMs: 1 };
  const snap = await M.captureWebGPUDiagSnapshotOnDemand(state, true);
  ok(snap === state.diagSnapshot && stats.buffersCreated === 0, 'an already-current snapshot short-circuits (no device work)', `${stats.buffersCreated}`);
}
{
  const { state } = makeState();
  state.diagSnapshot = { positions: seq(7), velocities: seq(9), frame: 10, capturedAtMs: 1 };
  state.device.createBuffer = () => { throw new Error('device lost'); };
  const snap = await M.captureWebGPUDiagSnapshotOnDemand(state, true);
  ok(snap === state.diagSnapshot && snap.frame === 10, 'a failed capture keeps the previous snapshot', `${snap && snap.frame}`);
  ok(state.diagOnDemandPending === false, 'the pending flag clears after a failure');
}

// Source pins for the wiring.
const computeSrc = readFileSync(join(ROOT, 'lib/webgpuCompute.ts'), 'utf8');
ok(computeSrc.includes('await captureWebGPUDiagSnapshotOnDemand(state, pingIsA)'), 'the pair waiter drives the on-demand floor when ping is known');
ok(computeSrc.includes('usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ'), 'the capture uses throwaway staging buffers');
const sceneSrc = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
ok(sceneSrc.includes('readbackWebGPUDiagSnapshotPair(wg, 20000, ctx.webgpuPingIsA)'), 'the state-cache provider passes the ping side to the pair waiter');
ok(sceneSrc.includes('void captureWebGPUDiagSnapshotOnDemand(wg, ctx.webgpuPingIsA)'), 'readDiagFramePair kicks the on-demand capture when stale');

console.log(fail === 0 ? `ALL PASS (${pass} checks)` : `${fail} FAIL / ${pass} pass`);
process.exit(fail === 0 ? 0 : 1);

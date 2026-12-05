// FIX-R2-DEM-SPIN (REVIEW2 DEM-1, confirmed part) — the
// pair wait loop in readbackWebGPUDiagSnapshotPair must
// yield to the task queue on every iteration, not only
// on the no-ping polling path.
//
// Background: while an on-demand capture is in flight
// (diagOnDemandPending), captureWebGPUDiagSnapshotOnDemand
// collapses to an immediately-resolved return, so on the
// pingIsA path the wait's await yielded only a single
// microtask per iteration. The loop then spun without
// ever reaching the task queue until the deadline,
// occupying the main thread for the whole timeout — and
// starving the mapAsync completions it was waiting for,
// which are themselves delivered as tasks, so the wait
// ended in null. The fix moves the 5ms timer wait out of
// the else branch so it runs every iteration; the
// completion condition, the deadline's position and
// meaning, the return values, the per-iteration refresh
// kick and the on-demand call itself are unchanged.
//
// Behavioural checks drive the real
// readbackWebGPUDiagSnapshotPair against fake states;
// pair delivery is simulated through timers (the task
// queue). On the unmodified tree 5 checks FAIL (a pair
// arriving via the task queue is never obtained, timers
// and intervals starve for the whole wait, and the wait
// burns the full deadline); the guard checks pass there
// too. (Re-created 2026-12-05 for the re-implementation;
// the original file was lost with the isolated tree.)
// Run: node scripts/fix-r2-dem-spin.test.mjs   (from the project root)
import { build } from 'esbuild';
import { unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-dem-spin-bundle-${process.pid}.mjs`);
const ENTRY = join(ROOT, 'scripts', `.fix-r2-dem-spin-entry-${process.pid}.ts`);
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

writeFileSync(ENTRY, `export { readbackWebGPUDiagSnapshotPair } from '${join(ROOT, 'lib/webgpuCompute.ts')}';\n`);
await build({
  entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm',
  outfile: BUNDLE, logLevel: 'silent',
});
const { readbackWebGPUDiagSnapshotPair } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
unlinkSync(ENTRY);

// ── Fake state ─────────────────────────────────────────────
const pat = (base) => Float32Array.from({ length: 16 }, (_, i) => base + i);
const snap = (frame) => ({ positions: pat(1), velocities: pat(2), frame, capturedAtMs: 0 });
const stubBuf = () => ({
  mapState: 'unmapped',
  async mapAsync() { this.mapState = 'mapped'; },
  getMappedRange() { return new ArrayBuffer(64); },
  unmap() { this.mapState = 'unmapped'; },
  destroy() {},
});

function makeState(over = {}) {
  return {
    texSize: 2,
    diagPairWanted: false,
    diagReadbackPending: false,
    readbackPending: false,
    velReadbackPending: false,
    diagStagedFrame: -1,
    diagFrameCounter: 5,
    diagSnapshot: null,
    diagOnDemandPending: false,
    stagingBuf: stubBuf(),
    velStagingBuf: stubBuf(),
    device: undefined,
    posABuf: {},
    velABuf: {},
    posBBuf: {},
    velBBuf: {},
    ...over,
  };
}

// A capture is "in flight elsewhere": the on-demand call
// collapses to an immediate return of the current (null)
// snapshot, which is exactly the spin condition.
const inFlight = () => makeState({ diagOnDemandPending: true });
const deliverAt = (s, ms, frame = 5) => setTimeout(() => {
  s.diagSnapshot = snap(frame);
  s.diagOnDemandPending = false;
}, ms);

// ── Defect checks (FAIL on the unmodified tree) ───────────
{
  const s = inFlight();
  deliverAt(s, 50);
  const r = await readbackWebGPUDiagSnapshotPair(s, 2000, true);
  check('a pair delivered via the task queue is obtained on the on-demand path',
    !!r && r.frame === 5, `returned ${r && r.frame}`);
}
{
  const s = inFlight();
  deliverAt(s, 50);
  let fired = false;
  setTimeout(() => { fired = true; }, 30);
  await readbackWebGPUDiagSnapshotPair(s, 2000, true);
  check('a timer scheduled during the wait fires before the wait returns', fired);
}
{
  const s = inFlight();
  deliverAt(s, 50);
  let ticks = 0;
  const iv = setInterval(() => { ticks += 1; }, 10);
  await readbackWebGPUDiagSnapshotPair(s, 2000, true);
  clearInterval(iv);
  check('an interval keeps firing during the wait', ticks >= 2, `ticks=${ticks}`);
}
{
  const s = inFlight();
  deliverAt(s, 50);
  const t0 = performance.now();
  await readbackWebGPUDiagSnapshotPair(s, 2000, true);
  const elapsed = performance.now() - t0;
  check('the wait returns promptly once the pair lands, not at the deadline',
    elapsed < 1000, `elapsed=${Math.round(elapsed)}ms`);
}
{
  const s = inFlight();
  let fired = false;
  setTimeout(() => { fired = true; }, 50);
  const r = await readbackWebGPUDiagSnapshotPair(s, 300, true);
  check('timers fire during an unmet wait on the on-demand path',
    r === null && fired, `returned ${r}, timer fired: ${fired}`);
}

// ── Guard checks (pass on both trees) ─────────────────────
{
  const s = makeState({ diagSnapshot: snap(5) });
  const t0 = performance.now();
  const r = await readbackWebGPUDiagSnapshotPair(s, 2000, true);
  check('an already-stored pair returns immediately',
    r === s.diagSnapshot && performance.now() - t0 < 200);
}
{
  const s = makeState();
  const t0 = performance.now();
  const r = await readbackWebGPUDiagSnapshotPair(s, 150, undefined);
  const elapsed = performance.now() - t0;
  check('no pair within the deadline returns null (polling path)',
    r === null && elapsed >= 140 && elapsed < 1500, `elapsed=${Math.round(elapsed)}ms`);
}
{
  const s = makeState({ diagFrameCounter: -1 });
  const r = await readbackWebGPUDiagSnapshotPair(s, 2000, true);
  check('no stepped frame yet: immediate null', r === null);
}
{
  // The on-demand capture this call itself starts must be
  // able to serve the wait (fake device, immediate maps).
  const device = {
    createBuffer: () => ({
      mapState: 'unmapped',
      async mapAsync() { this.mapState = 'mapped'; },
      getMappedRange() {
        const ab = new ArrayBuffer(64);
        new Float32Array(ab).set(pat(7));
        return ab;
      },
      unmap() { this.mapState = 'unmapped'; },
      destroy() {},
    }),
    createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish() { return {}; } }),
    queue: { submit() {} },
  };
  const s = makeState({ device });
  const r = await readbackWebGPUDiagSnapshotPair(s, 2000, true);
  check('an on-demand capture started by this call itself serves the wait',
    !!r && r.frame === 5, `returned ${r && r.frame}`);
}
{
  const s = makeState();
  deliverAt(s, 40);
  const r = await readbackWebGPUDiagSnapshotPair(s, 2000, undefined);
  check('the polling path obtains a pair delivered by a timer',
    !!r && r.frame === 5, `returned ${r && r.frame}`);
}
{
  const s = makeState({ diagStagedFrame: 7, diagFrameCounter: 9 });
  deliverAt(s, 40, 7);
  const r = await readbackWebGPUDiagSnapshotPair(s, 2000, undefined);
  check('the target is the staged frame when one is staged',
    !!r && r.frame === 7, `returned ${r && r.frame}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

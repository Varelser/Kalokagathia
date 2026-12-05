// FIX-R2-DEM-REFRESH (REVIEW2 DEM-5) — the staged-pair
// refresh store in refreshWebGPUDiagSnapshot: (1) a pair
// whose maps complete late must never rewind a newer
// snapshot stored meanwhile, and (2) a map read that
// throws must still unmap its buffer.
//
// Background: the refresh stored its pair with an
// unconditional assignment, so a slow map of an older
// frame could land after the on-demand route had stored
// a newer snapshot and rewind state.diagSnapshot to the
// older frame. And mapOne only unmapped on the success
// path: when getMappedRange / slice threw, the buffer
// stayed mapped, and the entry mapState guard then made
// every later refresh return early — the snapshot froze
// forever. The fix adds the same monotonicity guard the
// on-demand store already carries, and wraps the read in
// try/finally so unmap always runs (mapAsync has
// resolved, so the buffer is mapped and unmap is valid).
//
// Behavioural checks drive the real
// refreshWebGPUDiagSnapshot against fake states and
// buffers. On the unmodified tree 6 checks FAIL (the
// rewind, the two left-mapped exceptions, the permanent
// stall that follows, and the two fixed-form source
// pins); the 10 guard checks pass there too.
// (Re-created 2026-12-05 for the re-implementation; the
// original file was lost with the isolated tree.)
// Run: node scripts/fix-r2-dem-refresh.test.mjs   (from the project root)
import { build } from 'esbuild';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-dem-refresh-bundle-${process.pid}.mjs`);
const ENTRY = join(ROOT, 'scripts', `.fix-r2-dem-refresh-entry-${process.pid}.ts`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const settle = () => new Promise((r) => setTimeout(r, 10));

// Node has no WebGPU globals; the lib reads them at call
// time. Installed via Reflect.set on purpose (see the
// pairlatch test for why a plain assignment is avoided).
Reflect.set(globalThis, 'GPUBufferUsage', { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, STORAGE: 128 });
Reflect.set(globalThis, 'GPUMapMode', { READ: 1, WRITE: 2 });

writeFileSync(ENTRY, `export { refreshWebGPUDiagSnapshot } from '${join(ROOT, 'lib/webgpuCompute.ts')}';\n`);
await build({
  entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm',
  outfile: BUNDLE, logLevel: 'silent',
});
const { refreshWebGPUDiagSnapshot } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
unlinkSync(ENTRY);

// ── Fake state / buffers ───────────────────────────────────
// texSize 2 → N = 4 particles → N*16 = 64 bytes = 16 floats.
const pat = (base) => Float32Array.from({ length: 16 }, (_, i) => base + i);
const eq = (a, b) => !!a && a.length === b.length && a.every((v, i) => v === b[i]);

function makeBuf(p, opts = {}) {
  const ab = new ArrayBuffer(64);
  new Float32Array(ab).set(p);
  return {
    _ab: ab,
    mapState: 'unmapped',
    mapCalls: 0,
    mode: opts.mode || 'immediate', // 'immediate' | 'deferred' | 'reject'
    throwOnRange: !!opts.throwOnRange,
    throwOnSlice: !!opts.throwOnSlice,
    _release: null,
    mapAsync() {
      this.mapCalls += 1;
      if (this.mode === 'reject') return Promise.reject(new Error('mapAsync failed'));
      this.mapState = 'mapped';
      if (this.mode === 'deferred') return new Promise((res) => { this._release = res; });
      return Promise.resolve();
    },
    getMappedRange() {
      if (this.throwOnRange) throw new Error('getMappedRange failed');
      if (this.throwOnSlice) return { slice() { throw new Error('slice failed'); } };
      return this._ab;
    },
    unmap() { this.mapState = 'unmapped'; },
    destroy() {},
  };
}

function makeState(over = {}) {
  return {
    texSize: 2,
    diagPairWanted: false,
    diagReadbackPending: false,
    readbackPending: false,
    velReadbackPending: false,
    diagStagedFrame: -1,
    diagSnapshot: null,
    stagingBuf: makeBuf(pat(100)),
    velStagingBuf: makeBuf(pat(200)),
    ...over,
  };
}

const snap = (frame, base = 900) => ({ positions: pat(base), velocities: pat(base + 50), frame, capturedAtMs: 0 });

// ── Guard checks (pass on both trees) ─────────────────────
{
  const s = makeState({ diagStagedFrame: 5 });
  refreshWebGPUDiagSnapshot(s);
  await settle();
  check('normal store: the staged pair becomes the snapshot',
    !!s.diagSnapshot && s.diagSnapshot.frame === 5 && eq(s.diagSnapshot.positions, pat(100)) && eq(s.diagSnapshot.velocities, pat(200)));
  check('stored bytes are copies of the staged bytes',
    !!s.diagSnapshot && s.diagSnapshot.positions.buffer !== s.stagingBuf._ab && eq(s.diagSnapshot.positions, pat(100)));
  check('both buffers are unmapped after a normal store',
    s.stagingBuf.mapState === 'unmapped' && s.velStagingBuf.mapState === 'unmapped');
  check('the pending flags are all cleared after settle',
    !s.diagReadbackPending && !s.readbackPending && !s.velReadbackPending);
}
{
  const s = makeState({ diagStagedFrame: 5, diagSnapshot: snap(3) });
  refreshWebGPUDiagSnapshot(s);
  await settle();
  check('a newer staged frame replaces an older snapshot',
    !!s.diagSnapshot && s.diagSnapshot.frame === 5 && eq(s.diagSnapshot.positions, pat(100)));
}
{
  const s = makeState({ diagStagedFrame: 5, diagSnapshot: snap(5) });
  refreshWebGPUDiagSnapshot(s);
  await settle();
  check('the staged frame already stored: no-op, no map starts',
    s.stagingBuf.mapCalls === 0 && s.velStagingBuf.mapCalls === 0 && s.diagSnapshot.frame === 5);
}
{
  const s = makeState({ diagStagedFrame: 5, diagSnapshot: snap(3) });
  s.stagingBuf.mode = 'reject';
  refreshWebGPUDiagSnapshot(s);
  await settle();
  check('a failed map keeps the previous snapshot',
    !!s.diagSnapshot && s.diagSnapshot.frame === 3);
  check('a failed map still clears the pending flags',
    !s.diagReadbackPending && !s.readbackPending && !s.velReadbackPending);
}
{
  const s = makeState({ diagStagedFrame: 3 });
  s.stagingBuf.throwOnRange = true;
  refreshWebGPUDiagSnapshot(s);
  await settle();
  check('the healthy half is unmapped when the other half throws',
    s.velStagingBuf.mapState === 'unmapped');
}
{
  const s = makeState({ diagStagedFrame: -1 });
  refreshWebGPUDiagSnapshot(s);
  await settle();
  check('nothing staged: no-op',
    s.stagingBuf.mapCalls === 0 && s.velStagingBuf.mapCalls === 0 && s.diagSnapshot === null);
}

// ── Defect checks (FAIL on the unmodified tree) ───────────
{
  // A1: the refresh's maps are still in flight when a
  // newer pair (frame 8) is stored by another route; the
  // older pair (frame 5) completing afterwards must not
  // rewind the snapshot.
  const s = makeState({ diagStagedFrame: 5 });
  s.stagingBuf.mode = 'deferred';
  s.velStagingBuf.mode = 'deferred';
  refreshWebGPUDiagSnapshot(s);
  const newer = snap(8);
  s.diagSnapshot = newer;
  s.stagingBuf._release();
  s.velStagingBuf._release();
  await settle();
  check('A1: a late-completing older pair never rewinds a newer snapshot',
    s.diagSnapshot === newer && s.diagSnapshot.frame === 8,
    `snapshot frame is ${s.diagSnapshot && s.diagSnapshot.frame}`);
}
{
  // B1: getMappedRange throws → the buffer must still be
  // unmapped by the finally.
  const s = makeState({ diagStagedFrame: 3 });
  s.stagingBuf.throwOnRange = true;
  refreshWebGPUDiagSnapshot(s);
  await settle();
  check('B1: getMappedRange throwing still unmaps the buffer',
    s.stagingBuf.mapState === 'unmapped', `mapState is ${s.stagingBuf.mapState}`);
}
{
  // B3: slice throws → the buffer must still be unmapped.
  const s = makeState({ diagStagedFrame: 3 });
  s.velStagingBuf.throwOnSlice = true;
  refreshWebGPUDiagSnapshot(s);
  await settle();
  check('B3: slice throwing still unmaps the buffer',
    s.velStagingBuf.mapState === 'unmapped', `mapState is ${s.velStagingBuf.mapState}`);
}
{
  // B2: after an exception, the next refresh must be able
  // to proceed and store the next staged frame (on the
  // unmodified tree the left-mapped buffer makes every
  // later refresh return early at the mapState guard).
  const s = makeState({ diagStagedFrame: 3 });
  s.stagingBuf.throwOnRange = true;
  refreshWebGPUDiagSnapshot(s);
  await settle();
  s.stagingBuf.throwOnRange = false;
  s.diagStagedFrame = 4;
  refreshWebGPUDiagSnapshot(s);
  await settle();
  check('B2: refresh recovers after an exception and stores the next frame',
    !!s.diagSnapshot && s.diagSnapshot.frame === 4,
    `snapshot is ${s.diagSnapshot && s.diagSnapshot.frame}`);
}

// ── Fixed-form source pins (FAIL on the unmodified tree) ──
const computeSrc = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
const refreshBlock = computeSrc.slice(
  computeSrc.indexOf('export function refreshWebGPUDiagSnapshot'),
  computeSrc.indexOf('export async function captureWebGPUDiagSnapshotOnDemand'),
);
check('P1: the refresh store carries the monotonicity guard',
  refreshBlock.includes('if (!state.diagSnapshot || frame >= state.diagSnapshot.frame) {'));
const mapOneBlock = refreshBlock.slice(
  refreshBlock.indexOf('const mapOne'),
  refreshBlock.indexOf('Promise.all'),
);
check('P2: mapOne unmaps in a finally',
  mapOneBlock.includes('try {') && mapOneBlock.includes('finally {') && mapOneBlock.includes('buf.unmap();'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

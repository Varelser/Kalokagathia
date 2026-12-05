// FIX-R2-DEM-PAIRLATCH (REVIEW2 DEM-7) — release
// conditions for the diagnostic pair request flag
// diagPairWanted.
//
// Background: diagPairWanted is raised at the entry of
// refreshWebGPUDiagSnapshot and
// readbackWebGPUDiagSnapshotPair, and while it stands the
// display mirror site takes a velocity readback every
// frame so the pair can be assembled. Before the fix
// nothing ever released it: once any diagnostic consumer
// had asked, the velocity mirror readback kept running
// every frame for the rest of the session. The fix
// releases the flag (1) whenever a new pair is stored
// into diagSnapshot — all three store routes (staged
// refresh, mirror assembly promotion, on-demand capture)
// — and (2) when a pair wait ends, on fulfillment or
// timeout alike; a wait with no target (nothing stepped
// yet) never raises it, because the raise now sits after
// the target determination. While a pair is still
// undelivered the flag persists (the pair wait loop
// re-raises it through refresh each iteration, so a
// delivery to another consumer cannot starve a live
// wait).
//
// Behavioural checks drive the real functions (refresh /
// mirror readbacks / on-demand capture / pair readback)
// against fake states and a fake device. On the
// unmodified tree 10 checks FAIL (the 6 release
// behavioural checks + 4 source pins); the mechanism
// checks pass there too.
// Run: node scripts/fix-r2-dem-pairlatch.test.mjs   (from the project root)
import { build } from 'esbuild';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-dem-pairlatch-bundle-${process.pid}.mjs`);
const ENTRY = join(ROOT, 'scripts', `.fix-r2-dem-pairlatch-entry-${process.pid}.ts`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const settle = () => new Promise((r) => setTimeout(r, 10));

// Node has no WebGPU globals; the lib reads them at call
// time. Installed via Reflect.set on purpose: a plain
// assignment in an included JS file augments the global's
// declared type for the whole program and breaks tsc in
// unrelated files.
Reflect.set(globalThis, 'GPUBufferUsage', { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, STORAGE: 128 });
Reflect.set(globalThis, 'GPUMapMode', { READ: 1, WRITE: 2 });

writeFileSync(ENTRY, `export { refreshWebGPUDiagSnapshot, readbackWebGPUDiagSnapshotPair, captureWebGPUDiagSnapshotOnDemand, readbackWebGPUPositions, readbackWebGPUVelocities } from '${join(ROOT, 'lib/webgpuCompute.ts')}';\n`);
await build({
  entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm',
  outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
unlinkSync(ENTRY);

// ── Fake state / device ────────────────────────────────────
const N = 4; // texSize 2
const pat = (base) => Float32Array.from({ length: N * 4 }, (_, i) => base + i);
const eq = (a, b) => a !== null && a !== undefined && a.length === b.length && a.every((v, i) => v === b[i]);

function makeState() {
  const stats = { buffersCreated: 0 };
  const makeBuf = (data) => ({
    _data: data,
    mapState: 'unmapped',
    async mapAsync() { this.mapState = 'mapped'; },
    getMappedRange() { return this._data.buffer; },
    unmap() { this.mapState = 'unmapped'; },
    destroy() {},
  });
  const device = {
    createBuffer: ({ size }) => {
      stats.buffersCreated += 1;
      return makeBuf(new Float32Array(size / 4));
    },
    createCommandEncoder: () => {
      const copies = [];
      return {
        copyBufferToBuffer: (src, so, dst, dofs, size) => copies.push([src, so, dst, dofs, size]),
        finish: () => ({ copies }),
      };
    },
    queue: {
      submit: (cmds) => {
        for (const cmd of cmds) {
          for (const [src, so, dst, dofs, size] of cmd.copies) {
            dst._data.set(src._data.subarray(so / 4, so / 4 + size / 4), dofs / 4);
          }
        }
      },
      writeBuffer: (buf, byteOffset, data, dataOffset, size) => {
        buf._data.set(new Float32Array(data, dataOffset, size / 4), byteOffset / 4);
      },
    },
  };
  const state = {
    texSize: 2,
    device,
    posABuf: makeBuf(pat(1000)), posBBuf: makeBuf(pat(3000)),
    velABuf: makeBuf(pat(2000)), velBBuf: makeBuf(pat(4000)),
    stagingBuf: makeBuf(pat(100)), velStagingBuf: makeBuf(pat(200)),
    readbackPending: false, velReadbackPending: false, diagReadbackPending: false,
    diagFrameCounter: 0, diagStagedFrame: -1, diagPosFrame: -1, diagVelFrame: -1,
    diagMirrorPos: null, diagMirrorVel: null, diagSnapshot: null,
    diagPairWanted: false, diagOnDemandPending: false,
  };
  return { state, stats };
}

// ── Staged refresh: raise, store, release ──────────────────
{
  const { state } = makeState();
  state.diagStagedFrame = 7;
  state.diagFrameCounter = 7;
  M.refreshWebGPUDiagSnapshot(state);
  check('refresh raises the pair request at entry', state.diagPairWanted === true);
  await settle();
  check('staged refresh stores the pair', state.diagSnapshot !== null && state.diagSnapshot.frame === 7, `${state.diagSnapshot && state.diagSnapshot.frame}`);
  check('release: the staged store releases the pair request', state.diagPairWanted === false);
}
{
  const { state } = makeState();
  M.refreshWebGPUDiagSnapshot(state);
  await settle();
  check('refresh with nothing staged stores nothing', state.diagSnapshot === null);
  check('the pair request persists while no pair has been delivered', state.diagPairWanted === true);
}
{
  const { state } = makeState();
  const existing = { positions: pat(1), velocities: pat(2), frame: 7, capturedAtMs: 1 };
  state.diagSnapshot = existing;
  state.diagStagedFrame = 7;
  M.refreshWebGPUDiagSnapshot(state);
  await settle();
  check('refresh keeps a same-frame snapshot (no re-store)', state.diagSnapshot === existing);
}

// ── Mirror assembly: promotion releases ────────────────────
{
  const { state } = makeState();
  state.diagPosFrame = 9;
  state.diagVelFrame = 9;
  state.diagPairWanted = true; // a consumer is waiting
  const outPos = await M.readbackWebGPUPositions(state);
  check('position mirror returns the staged positions', eq(outPos, pat(100)));
  check('one mirror half alone does not promote a pair', state.diagSnapshot === null);
  const outVel = await M.readbackWebGPUVelocities(state);
  check('velocity mirror returns the staged velocities', eq(outVel, pat(200)));
  check('matching mirror halves promote into the snapshot', state.diagSnapshot !== null && state.diagSnapshot.frame === 9, `${state.diagSnapshot && state.diagSnapshot.frame}`);
  check('release: the mirror promotion releases the pair request', state.diagPairWanted === false);
}

// ── On-demand capture: store releases ──────────────────────
{
  const { state, stats } = makeState();
  state.diagFrameCounter = 11;
  state.diagPairWanted = true;
  const snap = await M.captureWebGPUDiagSnapshotOnDemand(state, true);
  check('on-demand capture stores the pair', snap !== null && snap.frame === 11 && state.diagSnapshot === snap);
  check('release: the on-demand store releases the pair request', state.diagPairWanted === false);
  const created = stats.buffersCreated;
  const again = await M.captureWebGPUDiagSnapshotOnDemand(state, true);
  check('an already-current snapshot short-circuits (no device work)', again === snap && stats.buffersCreated === created);
}

// ── Pair readback: fulfillment / timeout / no target ───────
{
  const { state } = makeState();
  const existing = { positions: pat(1), velocities: pat(2), frame: 12, capturedAtMs: 1 };
  state.diagSnapshot = existing;
  state.diagFrameCounter = 12;
  const snap = await M.readbackWebGPUDiagSnapshotPair(state, 500);
  check('pair readback returns the covering snapshot', snap === existing);
  check('release: fulfillment releases the pair request', state.diagPairWanted === false);
}
{
  const { state } = makeState();
  state.diagSnapshot = { positions: pat(1), velocities: pat(2), frame: 3, capturedAtMs: 1 };
  state.diagFrameCounter = 20;
  const snap = await M.readbackWebGPUDiagSnapshotPair(state, 60);
  check('pair readback times out to null when the target never lands', snap === null);
  check('release: timeout releases the pair request', state.diagPairWanted === false);
}
{
  const { state } = makeState();
  state.diagFrameCounter = -1; // nothing stepped yet
  const snap = await M.readbackWebGPUDiagSnapshotPair(state, 50);
  check('no target (unstepped): returns null and never raises the pair request', snap === null && state.diagPairWanted === false);
}

// ── Source pins ────────────────────────────────────────────
const src = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
const block = (from, to) => src.slice(src.indexOf(from), src.indexOf(to));
const refreshBlock = block('export function refreshWebGPUDiagSnapshot', 'export async function captureWebGPUDiagSnapshotOnDemand');
const mirrorBlock = block('function captureDiagMirrorHalf(', 'export async function readbackWebGPUPositions(');
const onDemandBlock = block('export async function captureWebGPUDiagSnapshotOnDemand', 'export async function readbackWebGPUDiagSnapshotPair');
const pairBlock = block('export async function readbackWebGPUDiagSnapshotPair(', 'export async function writeWebGPUParticlePlacement(');
check('pin: the staged refresh store releases the request', refreshBlock.includes('state.diagPairWanted = false;'));
check('pin: the mirror promotion releases the request', mirrorBlock.includes('state.diagPairWanted = false;'));
check('pin: the on-demand store releases the request', onDemandBlock.includes('state.diagPairWanted = false;'));
check('pin: the pair wait raises only after the target exists and releases on return',
  pairBlock.indexOf('if (target < 0) return null;') >= 0
  && pairBlock.indexOf('state.diagPairWanted = true;') > pairBlock.indexOf('if (target < 0) return null;')
  && pairBlock.includes('state.diagPairWanted = false;'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

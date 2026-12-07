// GS-18 product path — the initial-state entry on the
// WebGPU route (premise fix for the GS-18 product-path
// registration: the state-cache apply form could not run on
// the WebGPU MPM product path because the live applier
// refused the webgpu-compute request outright).
//
// What is pinned here (node side):
//  (a) seedWebGPUComputeState (lib/webgpuCompute.ts)
//      behaviour, against a recording fake device: with
//      pingIsA true the restored positions land in posA,
//      the velocities in velA, and the positions again in
//      the spawn-position and Verlet previous-position
//      buffers — the same writes initWebGPUCompute seeds a
//      fresh state with; with pingIsA false the B side is
//      the input side. The output side is never written.
//  (b) A standing MPM / DEM state is flagged needsInit, so
//      its next step re-derives its per-particle state from
//      the seeded positions (the config-epoch discipline);
//      absent solver states are simply skipped.
//  (c) A size mismatch refuses (false) and writes nothing —
//      no partial apply.
//  (d) Applier wiring (source pins on
//      components/useGpgpuRuntime.ts): the webgpu-compute
//      branch seeds the live state through
//      seedWebGPUComputeState with the runtime's ping flag,
//      adopts the restored arrays as the initial arrays,
//      and refuses — with a reason — an apply carrying
//      posture or the liquid q (no WebGPU counterpart) and
//      an apply while no WebGPU state stands. The outright
//      refusal text is gone.
//  (e) WebGL invariance (source pins): the WebGL route's
//      write path lines are byte-identical to before — the
//      branch sits before them and returns only on the
//      webgpu-compute request.
// The real-GPU agreement (apply a mountain on the product
// MPM path and match the step-0 read against the twin) is
// the premise stage's re-run after integration, not part
// of this suite.
// Run: node scripts/gs18-webgpu-seed.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.gs18-webgpu-seed-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { seedWebGPUComputeState } from './lib/webgpuCompute.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { seedWebGPUComputeState } = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch { /* gone */ }

// ── Fake WebGPU state with a recording queue ──────────────
const TEX = 2; // 2x2 pool: byteSize = 2*2*16 = 64
const BYTE_SIZE = TEX * TEX * 16;
const makeState = () => {
  const writes = [];
  const bufs = {
    posABuf: { id: 'posA' }, posBBuf: { id: 'posB' },
    velABuf: { id: 'velA' }, velBBuf: { id: 'velB' },
    initPosBuf: { id: 'initPos' }, prevPosBuf: { id: 'prevPos' },
  };
  const state = {
    device: {
      queue: {
        writeBuffer(buffer, offset, data, dataOffset, size) {
          writes.push({
            id: buffer.id, offset,
            bytes: Array.from(new Uint8Array(data, dataOffset, size)),
          });
        },
      },
    },
    texSize: TEX,
    ...bufs,
    mpm: { needsInit: false },
    dem: { needsInit: false },
  };
  return { state, writes };
};
const filled = (base) => {
  const a = new Float32Array(TEX * TEX * 4);
  for (let i = 0; i < a.length; i++) a[i] = base + i;
  return a;
};
const pos = filled(100);
const vel = filled(200);
const bytesOf = (a) => Array.from(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
const sameBytes = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);

// (a) pingIsA = true: A side is the input side.
{
  const { state, writes } = makeState();
  const ok = seedWebGPUComputeState(state, true, pos, vel);
  check('seed (ping A) returns true', ok === true);
  check('seed (ping A) writes exactly 4 buffers', writes.length === 4, `got ${writes.length}`);
  const byId = Object.fromEntries(writes.map((w) => [w.id, w]));
  check('positions land in posA', byId.posA && sameBytes(byId.posA.bytes, bytesOf(pos)));
  check('velocities land in velA', byId.velA && sameBytes(byId.velA.bytes, bytesOf(vel)));
  check('positions land in the spawn-position buffer', byId.initPos && sameBytes(byId.initPos.bytes, bytesOf(pos)));
  check('positions land in the Verlet previous-position buffer', byId.prevPos && sameBytes(byId.prevPos.bytes, bytesOf(pos)));
  check('output side (posB / velB) is never written', !byId.posB && !byId.velB);
  check('all writes are at offset 0 with the full byte size',
    writes.every((w) => w.offset === 0 && w.bytes.length === BYTE_SIZE));
  // (b) solver re-initialisation flags.
  check('standing MPM state is flagged needsInit', state.mpm.needsInit === true);
  check('standing DEM state is flagged needsInit', state.dem.needsInit === true);
}

// (a) pingIsA = false: B side is the input side.
{
  const { state, writes } = makeState();
  const ok = seedWebGPUComputeState(state, false, pos, vel);
  const byId = Object.fromEntries(writes.map((w) => [w.id, w]));
  check('seed (ping B) returns true', ok === true);
  check('positions land in posB', byId.posB && sameBytes(byId.posB.bytes, bytesOf(pos)));
  check('velocities land in velB', byId.velB && sameBytes(byId.velB.bytes, bytesOf(vel)));
  check('input side A is never written', !byId.posA && !byId.velA);
}

// (b) Absent solver states are skipped, seed still applies.
{
  const { state, writes } = makeState();
  state.mpm = null;
  state.dem = null;
  const ok = seedWebGPUComputeState(state, true, pos, vel);
  check('seed with no solver states returns true', ok === true);
  check('seed with no solver states still writes 4 buffers', writes.length === 4);
}

// (c) Size mismatch refuses and writes nothing.
{
  const { state, writes } = makeState();
  const short = new Float32Array(4);
  check('short positions refuse', seedWebGPUComputeState(state, true, short, vel) === false);
  check('short velocities refuse', seedWebGPUComputeState(state, true, pos, short) === false);
  check('a refused seed writes nothing', writes.length === 0);
  check('a refused seed leaves the solver flags untouched',
    state.mpm.needsInit === false && state.dem.needsInit === false);
}

// ── (d)/(e) Applier wiring pins ───────────────────────────
const runtime = readFileSync(join(ROOT, 'components', 'useGpgpuRuntime.ts'), 'utf8');
const uiStrings = readFileSync(join(ROOT, 'lib', 'uiStrings.ts'), 'utf8');
check('applier imports seedWebGPUComputeState',
  runtime.includes('seedWebGPUComputeState,'));
check('webgpu branch seeds the live state with the runtime ping flag',
  runtime.includes('seedWebGPUComputeState(wgState, webgpuPingIsARef.current, posData, velData)'));
check('webgpu branch adopts the restored arrays as the initial arrays',
  runtime.includes('initDataRef.current = { posData, velData };'));
check('the outright refusal text is gone',
  !runtime.includes('WebGPU 経路では初期状態の適用は未対応です'));
check('webgpu branch refuses posture with a reason (never dropped silently)',
  runtime.includes('WebGPU 経路には姿勢の受け口（Orient パス）が無いため'));
check('webgpu branch refuses the liquid q with a reason (never dropped silently)',
  runtime.includes('WebGPU 経路には q の受け口（液体パス）が無いため'));
check('webgpu branch refuses while no WebGPU state stands',
  runtime.includes('WebGPU 経路の状態がまだ初期化されていないため'));
check('the branch still keys on the requested backend',
  runtime.includes("foundation.requestedBackend === 'webgpu-compute'"));

// (e) WebGL invariance: the WebGL write path below the
// branch keeps its historical lines byte for byte.
check('WebGL path still resolves the ping-pong targets as before',
  runtime.includes('const { posIn, velIn } = resolvePingPongTargets(rt, pingIsA.current);'));
check('WebGL path still copies into posIn / prevPos / velIn as before',
  runtime.includes('gl.setRenderTarget(posIn);') &&
  runtime.includes('gl.setRenderTarget(prevPos);') &&
  runtime.includes('gl.setRenderTarget(velIn);'));
// F1-U11 pin transfer (2026-12-07): the missing-pool refusal
// message moved into the UI dictionary (runtime.gpgpu.
// poolNotInitialized); the refusal line and its message are
// pinned in their new homes, with the ja text unchanged.
check('WebGL path still refuses a missing pool as before',
  runtime.includes("return { ok: false, error: t('runtime.gpgpu.poolNotInitialized') };")
  && uiStrings.includes("'runtime.gpgpu.poolNotInitialized': {\n    ja: 'GPGPU プールがまだ初期化されていません。',"));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

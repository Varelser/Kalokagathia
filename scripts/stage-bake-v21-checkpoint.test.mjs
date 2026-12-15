/**
 * stage-bake-v21-checkpoint.test.mjs — Phase 2D tests that
 * do not need a browser: checkpoint bit-exact round-trip
 * (both DFSPH warm-start modes), corruption refusal, the
 * two-generation commit/recovery protocol against an
 * in-memory store with the OPFS store's shape, orphan
 * discard, and the quota guard rule.
 *
 * Run: node scripts/stage-bake-v21-checkpoint.test.mjs
 */
import { build } from 'esbuild';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
let passes = 0;
const check = (name, cond, detail = '') => {
  if (cond) { passes++; console.log(`PASS  ${name}`); }
  else { failures++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};

const BUNDLE = join(mkdtempSync(join(tmpdir(), 'bakev21-ckpt-')), 'bundle.mjs');
await build({
  stdin: {
    contents: `
      export * from './lib/gpgpuStateCacheV21.ts';
      export * from './lib/bakeV21Chunks.ts';
      export * from './lib/bakeV21Checkpoint.ts';
      export * from './lib/bakeV21Opfs.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  serializeBakeV21Checkpoint, parseBakeV21Checkpoint,
  recoverBakeV21, commitBakeV21Generation, checkBakeV21Quota,
  BAKE_V21_PRODUCT_DFSH_WARM_START_MODE, createBakeV21CheckpointMeta,
} = lib;

let seed = 42;
const rand = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const rf32 = (n) => Float32Array.from({ length: n }, () => rand() * 2 - 1);

const COUNT = 5;
const mkCheckpoint = (mode) => ({
  meta: {
    frameIndex: 48, totalSubsteps: 1234, simTimeSec: 123.45678901234567,
    dtPrev: 0.016666667, substepResidualTime: 0.000123,
    recipeHash: 'recipe-abc', envFingerprint: 'env-xyz',
    dfsphWarmStartMode: mode,
  },
  prng: { algorithm: 'philox4x32', seed: 0xdeadbeef, counterHi: 123, counterLo: 456 },
  particles: {
    count: COUNT,
    position: rf32(COUNT * 3), velocity: rf32(COUNT * 3),
    particleId: Uint32Array.from({ length: COUNT }, (_, i) => 1000 + i),
    age: rf32(COUNT), life: rf32(COUNT), mass: rf32(COUNT), volume: rf32(COUNT),
    extra: { temperature: rf32(COUNT) },
  },
  solvers: {
    dfsph: { kappa: rf32(COUNT), kappaV: rf32(COUNT) },
    mpm: { fp: rf32(COUNT * 9), cp: rf32(COUNT * 9), jp: rf32(COUNT) },
    flip: { cp: rf32(COUNT * 9), gridU: rf32(24), gridV: rf32(24), gridW: rf32(24) },
    xpbd: { lambda: rf32(7), rigidQuat: rf32(8), rigidOmega: rf32(6) },
  },
});

const f32BitEqual = (a, b) => a.length === b.length
  && new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
    .every((v, i) => v === new Uint8Array(b.buffer, b.byteOffset, b.byteLength)[i]);

function deepCheck(name, original, restored) {
  let ok = restored.meta.simTimeSec === original.meta.simTimeSec
    && restored.meta.frameIndex === original.meta.frameIndex
    && restored.meta.dfsphWarmStartMode === original.meta.dfsphWarmStartMode
    && restored.prng.seed === original.prng.seed
    && restored.prng.counterHi === original.prng.counterHi
    && restored.prng.counterLo === original.prng.counterLo
    && restored.prng.algorithm === original.prng.algorithm
    && restored.particles.particleId.every((v, i) => v === original.particles.particleId[i]);
  for (const key of ['position', 'velocity', 'age', 'life', 'mass', 'volume']) {
    if (!f32BitEqual(restored.particles[key], original.particles[key])) ok = false;
  }
  if (!f32BitEqual(restored.particles.extra.temperature, original.particles.extra.temperature)) ok = false;
  if (!f32BitEqual(restored.solvers.mpm.fp, original.solvers.mpm.fp)) ok = false;
  if (!f32BitEqual(restored.solvers.mpm.cp, original.solvers.mpm.cp)) ok = false;
  if (!f32BitEqual(restored.solvers.mpm.jp, original.solvers.mpm.jp)) ok = false;
  if (!f32BitEqual(restored.solvers.flip.cp, original.solvers.flip.cp)) ok = false;
  if (!f32BitEqual(restored.solvers.flip.gridU, original.solvers.flip.gridU)) ok = false;
  if (!f32BitEqual(restored.solvers.xpbd.lambda, original.solvers.xpbd.lambda)) ok = false;
  if (!f32BitEqual(restored.solvers.xpbd.rigidQuat, original.solvers.xpbd.rigidQuat)) ok = false;
  if (!f32BitEqual(restored.solvers.xpbd.rigidOmega, original.solvers.xpbd.rigidOmega)) ok = false;
  check(name, ok);
}

/* ---- checkpoint: stored mode ---- */
{
  const ckpt = mkCheckpoint('stored');
  const bytes = serializeBakeV21Checkpoint(ckpt);
  const back = parseBakeV21Checkpoint(bytes, COUNT);
  check('E1 stored-mode checkpoint parses', back.ok, back.error ?? '');
  if (back.ok) {
    deepCheck('E1 stored-mode round-trip is bit-exact (incl. f64 simTime)', ckpt, back.checkpoint);
    check('E1 stored-mode kappa restored as stored',
      f32BitEqual(back.checkpoint.solvers.dfsph.kappa, ckpt.solvers.dfsph.kappa));
  }
  const corrupt = new Uint8Array(bytes);
  corrupt[corrupt.length - 1] ^= 0xff;
  check('E2 corrupted checkpoint refused (section CRC32)',
    parseBakeV21Checkpoint(corrupt, COUNT).ok === false);
}

/* ---- checkpoint: zeroed-at-boundary mode ---- */
{
  const ckpt = mkCheckpoint('zeroed-at-boundary');
  const bytes = serializeBakeV21Checkpoint(ckpt);
  const storedBytes = serializeBakeV21Checkpoint(mkCheckpoint('stored'));
  check('E3 zeroed mode omits kappa sections (file is smaller)',
    bytes.length < storedBytes.length, `${bytes.length} vs ${storedBytes.length}`);
  const back = parseBakeV21Checkpoint(bytes, COUNT);
  check('E3 zeroed-mode checkpoint parses', back.ok, back.error ?? '');
  if (back.ok) {
    check('E3 zeroed mode restores kappa as explicit zeros',
      back.checkpoint.solvers.dfsph.kappa.every((v) => v === 0)
      && back.checkpoint.solvers.dfsph.kappaV.every((v) => v === 0));
    deepCheck('E3 zeroed-mode non-DFSPH state is bit-exact', ckpt, back.checkpoint);
  }
  // stored mode declared but no dfsph section present -> refuse.
  const lying = mkCheckpoint('stored');
  delete lying.solvers.dfsph;
  const lyingBytes = serializeBakeV21Checkpoint(lying);
  check('E4 stored mode without dfsph section is refused',
    parseBakeV21Checkpoint(lyingBytes, COUNT).ok === false);
}

/* ---- product default mode (decision 2026-11-29) ---- */
{
  check('E4b product default warm-start mode is stored',
    BAKE_V21_PRODUCT_DFSH_WARM_START_MODE === 'stored');
  const metaDefault = createBakeV21CheckpointMeta({
    frameIndex: 1, totalSubsteps: 1, simTimeSec: 0, dtPrev: 0.016,
    substepResidualTime: 0, recipeHash: 'r', envFingerprint: 'e',
  });
  check('E4b meta factory defaults to stored', metaDefault.dfsphWarmStartMode === 'stored');
  const metaOptOut = createBakeV21CheckpointMeta({
    frameIndex: 1, totalSubsteps: 1, simTimeSec: 0, dtPrev: 0.016,
    substepResidualTime: 0, recipeHash: 'r', envFingerprint: 'e',
    dfsphWarmStartMode: 'zeroed-at-boundary',
  });
  check('E4b explicit opt-out to zeroed-at-boundary still works',
    metaOptOut.dfsphWarmStartMode === 'zeroed-at-boundary');
}

/* ---- two-generation protocol on an in-memory store ---- */
function fakeStore(bakeId) {
  const chunks = new Map();
  const ckpts = new Map();
  const slots = { a: null, b: null };
  return {
    bakeId,
    _chunks: chunks, _slots: slots,
    writeChunk: async (i, b) => { chunks.set(i, new Uint8Array(b)); },
    readChunk: async (i) => {
      const d = chunks.get(i);
      if (!d) throw new Error('missing');
      return d;
    },
    listChunks: async () => [...chunks.keys()].sort((x, y) => x - y),
    deleteChunk: async (i) => { chunks.delete(i); },
    writeCheckpoint: async (f, b) => { ckpts.set(f, new Uint8Array(b)); },
    readCheckpoint: async (f) => ckpts.get(f),
    listCheckpoints: async () => [...ckpts.keys()],
    deleteCheckpoint: async (f) => { ckpts.delete(f); },
    writeManifestSlot: async (slot, text) => { slots[slot] = text; },
    readManifestSlot: async (slot) => slots[slot],
  };
}
const dummyManifest = { format: 'statecache-manifest-v2' };
{
  const store = fakeStore('bake-proto');
  const fresh = await recoverBakeV21(store);
  check('E5 fresh store recovers as no generation', fresh.adopted === null);

  const g1 = await commitBakeV21Generation(store, {
    chunks: new Map([[0, new Uint8Array([1])], [1, new Uint8Array([2])]]),
    committedFrames: 4, chunkCount: 2, framesPerChunk: 2, v21Manifest: dummyManifest,
  });
  check('E5 first commit is generation 1', g1.generation === 1);
  const g2 = await commitBakeV21Generation(store, {
    chunks: new Map([[2, new Uint8Array([3])]]),
    checkpoint: { frame: 48, bytes: new Uint8Array([9]) },
    committedFrames: 6, chunkCount: 3, framesPerChunk: 2, v21Manifest: dummyManifest,
  });
  check('E5 second commit is generation 2 with checkpoint frame kept',
    g2.generation === 2 && g2.checkpointFrame === 48);
  const rec = await recoverBakeV21(store);
  check('E5 recovery adopts generation 2', rec.adopted?.generation === 2 && rec.adoptedSlot === 'b',
    `${rec.adopted?.generation}/${rec.adoptedSlot}`);

  // Corrupt the newer slot: recovery must fall back to gen 1.
  await store.writeManifestSlot('b', '{"generation":999,"sha256":"bogus"}');
  const recFallback = await recoverBakeV21(store);
  check('E6 corrupted newer slot falls back to generation 1',
    recFallback.adopted?.generation === 1 && recFallback.adoptedSlot === 'a',
    `${recFallback.adopted?.generation}/${recFallback.adoptedSlot}`);

  // Orphan chunk beyond committed range is listed + discarded.
  await store.writeChunk(7, new Uint8Array([7]));
  const recOrphan = await recoverBakeV21(store, { discardOrphans: true });
  check('E7 orphan chunk beyond committed frames is discarded',
    recOrphan.orphanChunks.includes(7) && recOrphan.discardedChunks.includes(7)
    && !(await store.listChunks()).includes(7),
    recOrphan.orphanChunks.join(','));
}

/* ---- quota guard ---- */
{
  const low = checkBakeV21Quota({ usage: 900, quota: 1000 }, 10);
  check('E8 quota: remaining below 512MB floor pauses', low.pausedQuotaLow === true
    && low.thresholdBytes === 512 * 1024 * 1024);
  const chunkDriven = checkBakeV21Quota({ usage: 0, quota: 600 * 1024 * 1024 }, 400 * 1024 * 1024);
  check('E8 quota: 2x chunk estimate dominates when larger',
    chunkDriven.thresholdBytes === 800 * 1024 * 1024 && chunkDriven.pausedQuotaLow === true);
  const fine = checkBakeV21Quota({ usage: 0, quota: 2 * 1024 * 1024 * 1024 }, 1024);
  check('E8 quota: ample remaining does not pause', fine.pausedQuotaLow === false);
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURES`} (${passes} passed)`);
process.exit(failures === 0 ? 0 : 1);

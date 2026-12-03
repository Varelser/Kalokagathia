/**
 * opfs-entry.ts — Phase 2D in-browser test entry.
 * Runs against REAL OPFS in Chromium and publishes results
 * on window.__OPFS_RESULTS__ / window.__OPFS_DONE__ for the
 * Playwright driver (scripts/run-bake-v21-opfs-browser.mjs).
 */
import { assembleBakeV21, decodeBakeV21 } from '../lib/gpgpuStateCacheV21';
import { writeBakeV21Chunks, memoryChunkSource } from '../lib/bakeV21Chunks';
import { createBakeV21StreamPlayer } from '../lib/gpgpuStateCacheV21Playback';
import {
  openBakeV21OpfsStore, opfsChunkSource, commitBakeV21Generation,
  recoverBakeV21, currentBakeV21Quota,
} from '../lib/bakeV21Opfs';
import { serializeBakeV21Checkpoint, parseBakeV21Checkpoint } from '../lib/bakeV21Checkpoint';

interface Result { name: string; pass: boolean; detail?: string }
const results: Result[] = [];
const check = (name: string, pass: boolean, detail = ''): void => {
  results.push({ name, pass, detail });
};

const W = window as unknown as { __OPFS_RESULTS__: Result[]; __OPFS_DONE__: boolean };
W.__OPFS_RESULTS__ = results;

const COUNT = 16;
const FPS = 10;
const mkFrames = (n: number) => Array.from({ length: n }, (_, f) => {
  const positions = new Float32Array(COUNT * 3);
  const velocities = new Float32Array(COUNT * 3);
  const orientations = new Float32Array(COUNT * 4);
  const age = new Float32Array(COUNT);
  const theta = f * 0.2;
  for (let i = 0; i < COUNT; i++) {
    positions.set([i + f * 0.5, i * 0.25 - f * 0.1, f * 0.25 - i * 0.1], i * 3);
    velocities.set([f * 0.1, i * 0.05, 0.5], i * 3);
    orientations.set([0, 0, Math.sin(theta / 2), Math.cos(theta / 2)], i * 4);
    age[i] = f * 0.1 + i * 0.01;
  }
  return { positions, velocities, orientations, attributes: { age } };
});

async function main(): Promise<void> {
  const bakeId = `test-${Date.now()}`;
  const store = await openBakeV21OpfsStore(bakeId);
  check('F1 real OPFS store opened', !!store);

  const asm = assembleBakeV21({
    fps: FPS, texSize: 4, frames: mkFrames(6),
    attributeDecls: [{ name: 'age', components: 1, source: 'sim-age' }],
    scalarKinds: { age: 'u16-normalized' },
    provenance: { settingsHash: 'browser-test', seed: 3, generator: 'monosphere', generatorVersion: 'v21-opfs-test' },
  });
  if (!asm.ok) { check('F2 assemble', false, asm.error); return; }
  check('F2 assemble in browser', true);
  const { manifest, binary } = asm;
  const full = decodeBakeV21(manifest, binary);
  const chunks = writeBakeV21Chunks(manifest, binary, 2);

  // Checkpoint bytes committed alongside generation 2.
  const ckptCount = 4;
  const ckptBytes = serializeBakeV21Checkpoint({
    meta: {
      frameIndex: 4, totalSubsteps: 96, simTimeSec: 0.4, dtPrev: 1 / 60,
      substepResidualTime: 0, recipeHash: 'r', envFingerprint: 'e',
      dfsphWarmStartMode: 'stored',
    },
    prng: { algorithm: 'philox4x32', seed: 7, counterHi: 1, counterLo: 2 },
    particles: {
      count: ckptCount,
      position: Float32Array.from({ length: ckptCount * 3 }, (_, i) => i * 0.5),
      velocity: Float32Array.from({ length: ckptCount * 3 }, (_, i) => -i * 0.25),
      particleId: Uint32Array.from({ length: ckptCount }, (_, i) => i),
      age: new Float32Array(ckptCount), life: new Float32Array(ckptCount),
      mass: new Float32Array(ckptCount).fill(1), volume: new Float32Array(ckptCount).fill(0.5),
    },
    solvers: { dfsph: { kappa: Float32Array.from([0.1, 0.2, 0.3, 0.4]), kappaV: Float32Array.from([0.5, 0.6, 0.7, 0.8]) } },
  });

  const g1 = await commitBakeV21Generation(store, {
    chunks: new Map([[0, chunks[0]], [1, chunks[1]]]),
    committedFrames: 4, chunkCount: 3, framesPerChunk: 2, v21Manifest: manifest,
  });
  check('F3 generation 1 committed to OPFS', g1.generation === 1);
  const g2 = await commitBakeV21Generation(store, {
    chunks: new Map([[2, chunks[2]]]),
    checkpoint: { frame: 4, bytes: ckptBytes },
    committedFrames: 6, chunkCount: 3, framesPerChunk: 2, v21Manifest: manifest,
  });
  check('F3 generation 2 committed with checkpoint', g2.generation === 2 && g2.checkpointFrame === 4);

  // Streaming over the OPFS source must match the memory one.
  const player = createBakeV21StreamPlayer(manifest, opfsChunkSource(store, 3), { prefetch: false });
  let exact = full.ok;
  if (full.ok) {
    for (let f = 0; f < 6; f++) {
      const s = await player.sampleAt(f / FPS);
      const ref = full.decoded.positions[f];
      for (let i = 0; i < ref.length; i++) if (s.positions[i] !== ref[i]) exact = false;
    }
  }
  check('F4 OPFS-backed streaming equals full decode at integer frames', exact);
  const memPlayer = createBakeV21StreamPlayer(manifest, memoryChunkSource(chunks), { prefetch: false });
  const midOpfs = await player.sampleAt(0.5 / FPS);
  const midMem = await memPlayer.sampleAt(0.5 / FPS);
  check('F4 OPFS midpoint sample equals memory-source midpoint',
    midOpfs.positions.every((v, i) => v === midMem.positions[i]));

  // Checkpoint read back from OPFS, bit-exact.
  const ckptBack = await store.readCheckpoint(4);
  const parsed = parseBakeV21Checkpoint(ckptBack, ckptCount);
  check('F5 checkpoint round-trips through OPFS bit-exactly',
    parsed.ok
    && parsed.checkpoint.solvers.dfsph?.kappa[2] === 0.30000001192092896
    && parsed.checkpoint.particles.position[5] === 2.5,
    parsed.ok ? '' : parsed.error);

  // Recovery: gen2 adopted; corrupt it -> gen1 fallback.
  const rec = await recoverBakeV21(store);
  check('F6 recovery adopts generation 2 from OPFS', rec.adopted?.generation === 2);
  await store.writeManifestSlot(rec.adoptedSlot ?? 'b', '{"generation":999,"sha256":"bogus"}');
  const recFallback = await recoverBakeV21(store);
  check('F6 corrupted active slot falls back to generation 1',
    recFallback.adopted?.generation === 1, `${recFallback.adopted?.generation}`);

  // Orphan discard on real OPFS.
  await store.writeChunk(9, new Uint8Array([1, 2, 3]));
  const recOrphan = await recoverBakeV21(store, { discardOrphans: true });
  check('F7 orphan chunk discarded on OPFS',
    recOrphan.discardedChunks.includes(9) && !(await store.listChunks()).includes(9));

  const quota = await currentBakeV21Quota(1024);
  check('F8 storage.estimate quota verdict available in browser',
    quota !== null && typeof quota.pausedQuotaLow === 'boolean',
    quota ? `remaining=${quota.remainingBytes}` : 'null');
}

main()
  .catch((e: unknown) => {
    results.push({ name: 'FATAL', pass: false, detail: e instanceof Error ? e.message : String(e) });
  })
  .finally(() => { W.__OPFS_DONE__ = true; });

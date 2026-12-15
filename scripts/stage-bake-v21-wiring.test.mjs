// Bake wiring (v2.1) — the product connection of the v2.1
// bake layer: the capture session's v2.1 finish, the file
// set (manifest + chunk files), the format dispatch, the
// streamed dedicated-playback store, the OPFS save /
// recovery round trip, and the Hermite sampler wiring
// (foundation Ki-4 M-1 + M-2). The live GPU readback and
// the real OPFS in a browser are NOT covered here — they
// are the real-machine gate's subject.
// Design: kalokagathia-pro/BAKE_WIRING_PREP.md,
// expanded-ruler/foundation-closing/lane4-cache.md (M-1/M-2).
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'stage-bake-v21-wiring-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-4) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
const arrNear = (a, b, eps = 1e-4) => a.length === b.length && [...a].every((v, i) => near(v, b[i], eps));

await build({
  stdin: {
    contents: `
      export {
        createStateCacheCaptureSession, pushStateCacheCaptureFrame,
        finishStateCacheCaptureV2, finishStateCacheCaptureV21,
        buildStateCacheFilesV2, buildStateCacheFilesV21,
        buildStateCacheCaptureProvenance, detectStateCacheFormat,
        loadStateCacheFromFilesV21, BAKE_V21_FILES_FRAMES_PER_CHUNK,
      } from './lib/gpgpuStateCacheCapture.ts';
      export {
        assembleBakeV21, parseBakeV21Manifest, decodeBakeV21,
      } from './lib/gpgpuStateCacheV21.ts';
      export { createBakeV21StreamPlayer } from './lib/gpgpuStateCacheV21Playback.ts';
      export {
        setBakeV21PlaybackCache, clearBakeV21PlaybackCache, getBakeV21Playback,
        prepareBakeV21PlaybackFrame, startBakeV21Playback, stopBakeV21Playback,
        resolveBakeV21PlaybackFrame,
      } from './lib/gpgpuStateCacheV21Playback.ts';
      export {
        setStateCachePlaybackCache, clearStateCachePlaybackCache,
        resolveActiveStateCachePlaybackFrame, stopStateCachePlayback,
      } from './lib/gpgpuStateCachePlayback.ts';
      export {
        openBakeV21OpfsStore, commitBakeV21Generation, recoverBakeV21, opfsChunkSource,
      } from './lib/bakeV21Opfs.ts';
      export { writeBakeV21Chunks, memoryChunkSource } from './lib/bakeV21Chunks.ts';
      export { assembleStateCacheV2, sampleStateCacheV2AtFrame } from './lib/gpgpuStateCacheV2.ts';
      export { sampleHermiteAtFrame } from './lib/hermiteSampler.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  createStateCacheCaptureSession, pushStateCacheCaptureFrame,
  finishStateCacheCaptureV2, finishStateCacheCaptureV21,
  buildStateCacheFilesV2, buildStateCacheFilesV21,
  buildStateCacheCaptureProvenance, detectStateCacheFormat,
  loadStateCacheFromFilesV21,
  assembleBakeV21, parseBakeV21Manifest, decodeBakeV21,
  setBakeV21PlaybackCache, clearBakeV21PlaybackCache, getBakeV21Playback,
  prepareBakeV21PlaybackFrame, startBakeV21Playback,
  resolveBakeV21PlaybackFrame,
  setStateCachePlaybackCache, clearStateCachePlaybackCache,
  resolveActiveStateCachePlaybackFrame,
  openBakeV21OpfsStore, commitBakeV21Generation, recoverBakeV21, opfsChunkSource,
  writeBakeV21Chunks, memoryChunkSource,
  assembleStateCacheV2, sampleStateCacheV2AtFrame,
  sampleHermiteAtFrame,
} = lib;

const TEX = 2; const COUNT = TEX * TEX; const FRAMES = 5; const FPS = 30;
// Curved trajectory so Hermite != linear mid-frame:
// particle i of frame f at (i + 0.1 f^2, i*2 + f, -i), velocity
// is the analytic derivative (0.2 f, 1, 0); age = i + f * 10.
const snapshot = (f) => {
  const positions = new Float32Array(COUNT * 4);
  const velocities = new Float32Array(COUNT * 4);
  const q = new Float32Array(COUNT * 4);
  for (let i = 0; i < COUNT; i++) {
    positions.set([i + 0.1 * f * f, i * 2 + f, -i, i + f * 10], i * 4);
    velocities.set([0.2 * f, 1, 0, 0], i * 4);
    const half = (f * 0.25 + i * 0.1) / 2;
    q.set([0, Math.sin(half), 0, Math.cos(half)], i * 4);
  }
  return { texSize: TEX, positions, velocities, orientations: q };
};
const PROV = buildStateCacheCaptureProvenance({
  settingsSnapshot: { gpgpuSeed: 42 }, seed: 42, generatorVersion: 'wiring-test',
});
const takeSession = () => {
  const s = createStateCacheCaptureSession({ fps: FPS });
  for (let f = 0; f < FRAMES; f++) {
    const pushed = pushStateCacheCaptureFrame(s, snapshot(f));
    if (!pushed.ok) throw new Error(pushed.error);
  }
  return s;
};

// ── 1. v2.1 finish from a capture session ──────────────
const finished = finishStateCacheCaptureV21(takeSession(), PROV);
check('1a v2.1 finish ok', finished.ok, finished.error ?? '');
check('1b manifest is v2.1 with posture + age decl',
  finished.ok && finished.manifest.formatVersion === '2.1'
  && finished.manifest.orientation?.encoding === 'smallest-three-u48'
  && finished.manifest.attributes.some((a) => a.name === 'age' && a.source === 'sim-age'));
const decodedAll = finished.ok ? decodeBakeV21(finished.manifest, finished.binary) : null;
check('1c whole-bake decode round-trips the take',
  !!decodedAll?.ok && arrNear(decodedAll.decoded.positions[3], (() => {
    const out = new Float32Array(COUNT * 3);
    for (let i = 0; i < COUNT; i++) out.set([i + 0.1 * 9, i * 2 + 3, -i], i * 3);
    return out;
  })(), 2e-3));

// ── 2. File set + format dispatch ──────────────────────
const filesV21 = buildStateCacheFilesV21(finished.manifest, finished.binary, 2);
check('2a file set chunks the bake (5 frames / 2 per chunk = 3)',
  filesV21.chunkFiles.length === 3 && filesV21.chunkFiles[0].fileName === 'chunk_0000.bin');
const fileMap = new Map();
fileMap.set(filesV21.manifestFileName, new TextEncoder().encode(filesV21.manifestText).buffer);
for (const c of filesV21.chunkFiles) fileMap.set(c.fileName, c.bytes.buffer.slice(c.bytes.byteOffset, c.bytes.byteOffset + c.bytes.byteLength));
check('2b dispatch reads the set as v2.1', detectStateCacheFormat(fileMap) === 'v2.1');
const finishedV2 = finishStateCacheCaptureV2(takeSession(), PROV);
const filesV2 = buildStateCacheFilesV2(finishedV2.cache);
const fileMapV2 = new Map([
  [filesV2.manifestFileName, new TextEncoder().encode(filesV2.manifestText).buffer],
  [filesV2.framesFileName, filesV2.framesBuffer],
]);
check('2c dispatch still reads a v2 pair as v2', detectStateCacheFormat(fileMapV2) === 'v2');

// ── 3. Load + streamed playback store ──────────────────
const loaded = loadStateCacheFromFilesV21(fileMap);
check('3a load from files ok', loaded.ok, loaded.error ?? '');
setBakeV21PlaybackCache(loaded.manifest, loaded.source, 'test');
const prep = await prepareBakeV21PlaybackFrame(2);
check('3b prepare frame 2 ok', prep.ok, prep.error ?? '');
check('3c resolve is null before start', resolveBakeV21PlaybackFrame() === null
  && resolveActiveStateCachePlaybackFrame() === null);
const started = await startBakeV21Playback({ targetTexSize: TEX });
const resolved = resolveActiveStateCachePlaybackFrame();
check('3d start + resolve through the shared resolver',
  started.ok && !!resolved && resolved.frameIndex === 2
  && resolved.positionData.length === COUNT * 4 && resolved.orientationData.length === COUNT * 4);
check('3e resolved frame carries frame 2 positions + age w lane',
  !!resolved && near(resolved.positionData[0], 0.1 * 4, 2e-3)
  && near(resolved.positionData[3], 0 + 2 * 10, 2e-3));
const wrongPool = await startBakeV21Playback({ targetTexSize: 99 });
check('3f wrong pool texSize refuses', !wrongPool.ok);
clearBakeV21PlaybackCache();

// ── 4. Chunk gap refusal ───────────────────────────────
const gapMap = new Map(fileMap);
gapMap.delete('chunk_0001.bin');
const gapLoaded = loadStateCacheFromFilesV21(gapMap);
check('4 missing chunk refuses with the reason', !gapLoaded.ok && /チャンク 1/.test(gapLoaded.error));

// ── 5. OPFS round trip (in-memory fake) ────────────────
class FakeFile {
  constructor() { this.bytes = new Uint8Array(0); }
  async getFile() { const b = this.bytes; return { arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }; }
  async createWritable() {
    const file = this; let buf = new Uint8Array(0);
    return {
      write: async (data) => { const next = new Uint8Array(buf.length + data.length); next.set(buf); next.set(data, buf.length); buf = next; },
      close: async () => { file.bytes = buf; },
      abort: async () => {},
    };
  }
}
class FakeDir {
  constructor() { this.files = new Map(); this.dirs = new Map(); }
  // NOTE (FIX-S2-OPFS integration): the real OPFS API rejects a missing
  // handle with a DOMException named 'NotFoundError', and bakeV21Opfs now
  // keys on that name (only NotFoundError reads as absent). This fake
  // models the real contract, same as fix-s2-opfs-recovery.test.mjs.
  async getDirectoryHandle(name, options) {
    if (!this.dirs.has(name)) {
      if (!options?.create) { const e = new Error('not found'); e.name = 'NotFoundError'; throw e; }
      this.dirs.set(name, new FakeDir());
    }
    return this.dirs.get(name);
  }
  async getFileHandle(name, options) {
    if (!this.files.has(name)) {
      if (!options?.create) { const e = new Error('not found'); e.name = 'NotFoundError'; throw e; }
      this.files.set(name, new FakeFile());
    }
    return this.files.get(name);
  }
  async removeEntry(name) { this.files.delete(name); this.dirs.delete(name); }
  async *keys() { yield* this.files.keys(); yield* this.dirs.keys(); }
}
const fakeRoot = new FakeDir();
const store = await openBakeV21OpfsStore('test-bake', fakeRoot);
const chunks = writeBakeV21Chunks(finished.manifest, finished.binary, 2);
const sealed = await commitBakeV21Generation(store, {
  chunks: new Map(chunks.map((c, i) => [i, c])),
  committedFrames: FRAMES, chunkCount: chunks.length, framesPerChunk: 2,
  v21Manifest: finished.manifest,
});
const recovery = await recoverBakeV21(store);
check('5a OPFS commit + recovery adopts generation 1',
  sealed.generation === 1 && recovery.adopted?.generation === 1);
const opfsPlayer = lib.createBakeV21StreamPlayer(recovery.adopted.v21Manifest, opfsChunkSource(store, recovery.adopted.chunkCount));
const opfsFrame = await opfsPlayer.getFrame(3);
check('5b OPFS-sourced frame matches the whole-bake decode',
  arrNear(opfsFrame.positions, decodedAll.decoded.positions[3], 1e-6));

// ── 6. Hermite wiring (v2.1 player + v2 sampler) ──────
const hermiteFrames = [];
for (let f = 0; f < FRAMES; f++) {
  const s = snapshot(f);
  const pos = new Float32Array(COUNT * 3); const vel = new Float32Array(COUNT * 3);
  for (let i = 0; i < COUNT; i++) {
    pos.set([s.positions[i * 4], s.positions[i * 4 + 1], s.positions[i * 4 + 2]], i * 3);
    vel.set([s.velocities[i * 4], s.velocities[i * 4 + 1], s.velocities[i * 4 + 2]], i * 3);
  }
  hermiteFrames.push({ positions: pos, velocities: vel, attributes: { age: Float32Array.from({ length: COUNT }, (_, i) => i + f * 10) }, orientations: s.orientations });
}
const hermiteBake = assembleBakeV21({
  fps: FPS, texSize: TEX, frames: hermiteFrames,
  attributeDecls: [{ name: 'age', components: 1, source: 'sim-age' }],
  provenance: PROV, interpolation: 'hermite',
});
check('6a hermite bake assembles', hermiteBake.ok, hermiteBake.error ?? '');
const hermiteChunks = writeBakeV21Chunks(hermiteBake.manifest, hermiteBake.binary, 2);
const hermitePlayer = lib.createBakeV21StreamPlayer(hermiteBake.manifest, memoryChunkSource(hermiteChunks));
const hermiteSample = await hermitePlayer.sampleAt(0.5 / FPS);
const hermiteDecoded = decodeBakeV21(hermiteBake.manifest, hermiteBake.binary);
const hermiteExpect = sampleHermiteAtFrame({
  fps: FPS, count: COUNT, ordering: 'id_preserved', interpolation: 'hermite',
  positions: hermiteDecoded.decoded.positions, velocities: hermiteDecoded.decoded.velocities,
  orientations: null, attrFrames: hermiteDecoded.decoded.attrFrames,
}, 0.5);
check('6b player hermite sample matches the sampler on decoded frames',
  arrNear(hermiteSample.positions, hermiteExpect.positions, 1e-5)
  && arrNear(hermiteSample.velocities, hermiteExpect.velocities, 1e-4));
const mortonHermite = assembleBakeV21({
  fps: FPS, texSize: TEX, frames: hermiteFrames,
  attributeDecls: [{ name: 'age', components: 1, source: 'sim-age' }],
  provenance: PROV, interpolation: 'hermite', ordering: 'morton_sorted',
});
check('6c morton + hermite refused at assembly', !mortonHermite.ok);
const noVelHermite = assembleBakeV21({
  fps: FPS, texSize: TEX, frames: hermiteFrames,
  attributeDecls: [{ name: 'age', components: 1, source: 'sim-age' }],
  provenance: PROV, interpolation: 'hermite', includeVelocity: false,
});
check('6d hermite without velocity refused at assembly', !noVelHermite.ok);
const tampered = JSON.parse(JSON.stringify(hermiteBake.manifest));
tampered.encoding.velocity = null;
const tamperedParse = parseBakeV21Manifest(JSON.stringify(tampered));
check('6e hermite + velocity-null manifest refused at parse',
  tamperedParse.kind === 'error' && /hermite/.test(tamperedParse.error));
const v2Hermite = assembleStateCacheV2({
  fps: FPS, texSize: TEX,
  frames: hermiteFrames.map((fr) => {
    const pos = new Float32Array(COUNT * 4); const vel = new Float32Array(COUNT * 4);
    for (let i = 0; i < COUNT; i++) {
      pos.set([fr.positions[i * 3], fr.positions[i * 3 + 1], fr.positions[i * 3 + 2], fr.attributes.age[i]], i * 4);
      vel.set([fr.velocities[i * 3], fr.velocities[i * 3 + 1], fr.velocities[i * 3 + 2], 0], i * 4);
    }
    return { positions: pos, velocities: vel, attributes: fr.attributes };
  }),
  attributeDecls: [{ name: 'age', components: 1, source: 'sim-age' }],
  orientations: hermiteFrames.map((fr) => fr.orientations),
  provenance: PROV, interpolation: 'hermite',
});
check('6f v2 hermite cache assembles', v2Hermite.ok, v2Hermite.error ?? '');
if (v2Hermite.ok) {
  const sampled = sampleStateCacheV2AtFrame(v2Hermite.cache, 0.5);
  const expectV2 = sampleHermiteAtFrame({
    fps: FPS, count: COUNT, ordering: 'id_preserved', interpolation: 'hermite',
    positions: v2Hermite.cache.positions, velocities: v2Hermite.cache.velocities,
    orientations: null,
  }, 0.5);
  check('6g v2 sampler hermite branch matches the sampler',
    arrNear(sampled.positions, expectV2.positions, 1e-6));
}

// ── 7. Mutual exclusion of the two playback stores ────
setBakeV21PlaybackCache(loaded.manifest, loaded.source, 'test');
await startBakeV21Playback({});
check('7a v2.1 presentation resolves', resolveActiveStateCachePlaybackFrame()?.frameIndex === 0);
setStateCachePlaybackCache(finishedV2.cache, 'v2');
check('7b pointing the v2 store stops the v2.1 presentation',
  getBakeV21Playback()?.active === false && resolveActiveStateCachePlaybackFrame() === null);
clearStateCachePlaybackCache();
clearBakeV21PlaybackCache();

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

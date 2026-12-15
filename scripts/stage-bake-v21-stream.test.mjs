/**
 * stage-bake-v21-stream.test.mjs — Phase 2C tests: chunk
 * container round-trip + corruption detection, and the
 * streaming player's sampling semantics (linear / slerp /
 * nearest), cache behaviour, loop wrap, and parked-tail
 * preservation on a thinned bake.
 *
 * Run: node scripts/stage-bake-v21-stream.test.mjs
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

const BUNDLE = join(mkdtempSync(join(tmpdir(), 'bakev21-stream-')), 'bundle.mjs');
await build({
  stdin: {
    contents: `
      export * from './lib/gpgpuStateCacheV21.ts';
      export * from './lib/bakeV21Chunks.ts';
      export * from './lib/gpgpuStateCacheV21Playback.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  assembleBakeV21, decodeBakeV21,
  writeBakeV21Chunks, readBakeV21Chunk, memoryChunkSource, crc32Bytes,
  createBakeV21StreamPlayer,
} = lib;
const PROV = { settingsHash: 'scene-hash-v21-stream', seed: 11, generator: 'monosphere', generatorVersion: 'v21-stream-test' };

const TEX = 4;
const COUNT = TEX * TEX;
const FPS = 10;
const NFRAMES = 6;

const mkFrames = (n = NFRAMES) => Array.from({ length: n }, (_, f) => {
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

const asm = assembleBakeV21({
  fps: FPS, texSize: TEX, frames: mkFrames(),
  attributeDecls: [{ name: 'age', components: 1, source: 'sim-age' }],
  scalarKinds: { age: 'u16-normalized' }, provenance: PROV,
});
check('D0 assemble for streaming', asm.ok, asm.error ?? '');

if (asm.ok) {
  const { manifest, binary } = asm;
  const full = decodeBakeV21(manifest, binary);
  check('D0 full decode ok', full.ok, full.error ?? '');
  const chunks = writeBakeV21Chunks(manifest, binary, 2);
  check('D1 chunk count = 3 for 6 frames / 2 per chunk', chunks.length === 3, String(chunks.length));

  /* ---- container ---- */
  const r0 = readBakeV21Chunk(chunks[0]);
  check('D1 chunk0 parses', r0.ok, r0.error ?? '');
  if (r0.ok) {
    check('D1 header: u48 orientation profile recorded in reserved slot',
      r0.chunk.orientationProfile === 'smallest-three-u48', r0.chunk.orientationProfile);
    check('D1 header: ordering id_preserved', r0.chunk.ordering === 'id_preserved');
    check('D1 directory: offsets and lengths are 16B aligned',
      r0.chunk.directory.every((e) => e.frameByteOffset % 16 === 0 && e.frameByteLength % 16 === 0));
    check('D1 directory: aabb matches manifest frameTable',
      Math.abs(r0.chunk.directory[0].aabbMin[0] - manifest.encoding.frameTable[0].aabbMin[0]) < 1e-6);
  }
  // Logical bytes round-trip, every frame of every chunk.
  let roundTrip = true;
  const frameBytes = manifest.encoding.bytesPerParticle * manifest.count;
  const srcBytes = new Uint8Array(binary);
  for (let c = 0; c < chunks.length; c++) {
    const r = readBakeV21Chunk(chunks[c]);
    if (!r.ok) { roundTrip = false; break; }
    for (let j = 0; j < r.chunk.frameCount; j++) {
      const logical = r.chunk.frameLogicalBytes(j, manifest);
      const expect = srcBytes.subarray((r.chunk.startFrame + j) * frameBytes, (r.chunk.startFrame + j + 1) * frameBytes);
      if (logical.byteLength !== expect.byteLength
        || !logical.every((v, i) => v === expect[i])) roundTrip = false;
    }
  }
  check('D2 chunk logical bytes round-trip byte-identically', roundTrip);

  const corruptPayload = new Uint8Array(chunks[0]);
  corruptPayload[corruptPayload.length - 1] ^= 0xff;
  check('D3 payload corruption refused (payload CRC32)',
    readBakeV21Chunk(corruptPayload).ok === false);
  const corruptHeader = new Uint8Array(chunks[0]);
  corruptHeader[0x08] ^= 0xff;
  check('D3 header corruption refused (header CRC32)',
    readBakeV21Chunk(corruptHeader).ok === false);
  check('D3 crc32 known vector "123456789" = 0xCBF43926',
    crc32Bytes(new TextEncoder().encode('123456789')) === 0xcbf43926);

  /* ---- player: integer times are exact ---- */
  const source = memoryChunkSource(chunks);
  const player = createBakeV21StreamPlayer(manifest, source, { prefetch: false });
  let exact = true;
  for (let f = 0; f < NFRAMES; f++) {
    const s = await player.sampleAt(f / FPS);
    const ref = full.decoded.positions[f];
    for (let i = 0; i < ref.length; i++) if (s.positions[i] !== ref[i]) exact = false;
  }
  check('D4 sampleAt at integer frames equals full decode exactly', exact);
  check('D4 chunk reads bounded by chunk count', player.stats.chunkReads <= 3,
    String(player.stats.chunkReads));

  /* ---- player: midpoint interpolation ---- */
  const mid = await player.sampleAt(0.5 / FPS);
  const p0 = full.decoded.positions[0]; const p1 = full.decoded.positions[1];
  let midOk = true;
  for (let i = 0; i < p0.length; i++) {
    if (Math.abs(mid.positions[i] - (p0[i] + p1[i]) / 2) > 1e-5) midOk = false;
  }
  check('D5 midpoint positions are the linear midpoint', midOk);
  // Orientation: frame0 identity, frame1 rotZ(0.2) -> midpoint rotZ(0.1).
  const q = mid.orientations;
  check('D5 midpoint orientation is slerp half-angle',
    q !== null
    && Math.abs(q[0]) < 2e-3 && Math.abs(q[1]) < 2e-3
    && Math.abs(q[2] - Math.sin(0.05)) < 2e-3
    && Math.abs(q[3] - Math.cos(0.05)) < 2e-3,
    q ? Array.from(q.slice(0, 4)).join(',') : 'null');

  /* ---- player: cache behaviour ---- */
  const source2 = memoryChunkSource(chunks);
  const player2 = createBakeV21StreamPlayer(manifest, source2, { prefetch: false });
  await player2.sampleAt(0);
  const readsAfterFirst = player2.stats.chunkReads;
  const decodedAfterFirst = player2.stats.framesDecoded;
  await player2.sampleAt(0);
  await player2.sampleAt(0.5 / FPS); // frames 0+1, chunk 0 already read
  check('D6 repeated / same-chunk samples do not re-read chunks',
    player2.stats.chunkReads === readsAfterFirst,
    `${readsAfterFirst} -> ${player2.stats.chunkReads}`);
  check('D6 cache hits recorded', player2.stats.cacheHits >= 1, String(player2.stats.cacheHits));
  check('D6 frames decoded once each', player2.stats.framesDecoded <= decodedAfterFirst + 1,
    String(player2.stats.framesDecoded));

  /* ---- player: prefetch ---- */
  const source3 = memoryChunkSource(chunks);
  const player3 = createBakeV21StreamPlayer(manifest, source3, { prefetch: true });
  await player3.sampleAt(0);
  await new Promise((r) => setTimeout(r, 20));
  check('D7 prefetch decoded the next frame', player3.stats.framesDecoded >= 2,
    String(player3.stats.framesDecoded));

  /* ---- player: loop wrap ---- */
  const looped = await player.sampleAt(NFRAMES / FPS, 'loop');
  check('D8 loop wrap at duration returns frame 0',
    looped.positions.every((v, i) => v === full.decoded.positions[0][i]));
  const seam = await player.sampleAt(5.5 / FPS, 'loop');
  let seamOk = true;
  for (let i = 0; i < p0.length; i++) {
    const expect = (full.decoded.positions[5][i] + full.decoded.positions[0][i]) / 2;
    if (Math.abs(seam.positions[i] - expect) > 1e-5) seamOk = false;
  }
  check('D8 loop seam interpolates last -> first frame', seamOk);

  /* ---- nearest (morton) ---- */
  const asmM = assembleBakeV21({
    fps: FPS, texSize: TEX, frames: mkFrames(),
    attributeDecls: [{ name: 'age', components: 1, source: 'sim-age' }],
    ordering: 'morton_sorted', interpolation: 'nearest', provenance: PROV,
  });
  check('D9 morton assemble ok (nearest enforced)', asmM.ok, asmM.error ?? '');
  if (asmM.ok) {
    const fullM = decodeBakeV21(asmM.manifest, asmM.binary);
    const chunksM = writeBakeV21Chunks(asmM.manifest, asmM.binary, 2);
    check('D9 morton chunk header ordering byte = morton_sorted',
      readBakeV21Chunk(chunksM[0]).ok
      && readBakeV21Chunk(chunksM[0]).chunk.ordering === 'morton_sorted');
    const playerM = createBakeV21StreamPlayer(asmM.manifest, memoryChunkSource(chunksM), { prefetch: false });
    const s14 = await playerM.sampleAt(1.4 / FPS);
    const s16 = await playerM.sampleAt(1.6 / FPS);
    check('D9 nearest sampling picks frame 1 at t=1.4, frame 2 at t=1.6',
      s14.positions.every((v, i) => v === fullM.decoded.positions[1][i])
      && s16.positions.every((v, i) => v === fullM.decoded.positions[2][i]));
  }

  /* ---- thinned bake: parked tail survives streaming ---- */
  const asmT = assembleBakeV21({
    fps: FPS, texSize: TEX, frames: mkFrames(3),
    attributeDecls: [{ name: 'age', components: 1, source: 'sim-age' }],
    validCount: 5, provenance: PROV,
  });
  check('D10 thinned assemble ok', asmT.ok, asmT.error ?? '');
  if (asmT.ok) {
    const chunksT = writeBakeV21Chunks(asmT.manifest, asmT.binary, 2);
    const playerT = createBakeV21StreamPlayer(asmT.manifest, memoryChunkSource(chunksT), { prefetch: false });
    const s = await playerT.sampleAt(0.5 / FPS); // interpolated, tail must stay parked
    let tailOk = true;
    for (let i = 5; i < COUNT; i++) {
      if (!(s.positions[i * 3] === 0 && s.positions[i * 3 + 1] === -99999 && s.positions[i * 3 + 2] === 0)) tailOk = false;
      if (!(s.orientations[i * 4 + 3] === 1)) tailOk = false;
    }
    check('D10 thinned bake streams with parked tail at interpolated times', tailOk);
  }
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURES`} (${passes} passed)`);
process.exit(failures === 0 ? 0 : 1);

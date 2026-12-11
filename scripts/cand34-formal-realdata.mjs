// CAND34-FORMAL-A — real-data verification on the preserved
// GS-06 capture (on-v21: 65,536 particles x 240 frames,
// id_preserved, full profile 20 B/particle).
//   R1. Re-bake the captured frames (position+velocity
//       only) as codecVersion 1 and as codecVersion 2
//       (KEY/60): the v2 decode must be BIT-IDENTICAL to
//       the v1 decode on every frame, and the capacity
//       ratio must sit at the measured channel level
//       (0.6795 @ KEY/60).
//   R2. Full-profile re-bake (orientation + age): total
//       capacity ratio against the material's measured
//       whole-bake level (0.8077 @ KEY/60); position and
//       velocity bit-identity asserted, orientation /
//       scalar equality reported as measured.
//   R3. Cold random jump at KEY/60 on the real-data v2
//       bake: the INTEGER chain advance 180 -> 239 must
//       stay within the measured level (~557 ms); the
//       full player cold getFrame(239) is reported.
// Run: node scripts/cand34-formal-realdata.mjs [datasetDir]
// (default dataset: /Users/varelser_mini/fix-work/c34-realdata/on-v21)
import { build } from 'esbuild';
import { unlinkSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATASET = process.argv[2] ?? '/Users/varelser_mini/fix-work/c34-realdata/on-v21';
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const BUNDLE = join(ROOT, 'scripts', `.cand34formalrd-bundle-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `
      export * from './lib/gpgpuStateCacheV21.ts';
      export * from './lib/gpgpuStateCacheV21Delta.ts';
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
  assembleBakeV21, parseBakeV21Manifest, decodeBakeV21,
  createBakeV21DeltaChain, decodeBakeV21FrameDeltaIntegers,
  writeBakeV21Chunks, memoryChunkSource, createBakeV21StreamPlayer,
} = lib;

const bitEqual = (a, b) => {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  const ua = new Uint32Array(a.buffer, a.byteOffset, a.byteLength / 4);
  const ub = new Uint32Array(b.buffer, b.byteOffset, b.byteLength / 4);
  for (let i = 0; i < ua.length; i++) if (ua[i] !== ub[i]) return false;
  return true;
};
const median = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/* Load the capture through the product path. */
const manifestText = readFileSync(join(DATASET, 'monosphere-state-cache.json'), 'utf8');
const parsed = parseBakeV21Manifest(manifestText);
check('R0 capture manifest parses as v2.1', parsed.kind === 'v21', parsed.kind);
const srcManifest = parsed.manifest;
const chunkFiles = readdirSync(DATASET).filter((n) => /^chunk_\d+\.bin$/.test(n)).sort();
const chunks = chunkFiles.map((n) => new Uint8Array(readFileSync(join(DATASET, n))));
const srcPlayer = createBakeV21StreamPlayer(srcManifest, memoryChunkSource(chunks));
const FRAMES = srcManifest.frameCount;
const srcFrames = [];
for (let f = 0; f < FRAMES; f++) srcFrames.push(await srcPlayer.getFrame(f));
console.log(`INFO  capture loaded: ${srcManifest.count} particles x ${FRAMES} frames, bpp=${srcManifest.encoding.bytesPerParticle}, scalar kind=${srcManifest.encoding.scalars[0]?.kind}`);

const provenance = { settingsHash: 'cand34-formal-realdata', seed: 1, generator: 'test', generatorVersion: '1' };

/* ---- R1: position+velocity re-bake ---- */
{
  const frames = srcFrames.map((fr) => ({ positions: fr.positions, velocities: fr.velocities }));
  const args = { fps: srcManifest.fps, texSize: srcManifest.texSize, frames, provenance };
  const b1 = assembleBakeV21(args);
  const b2 = assembleBakeV21({ ...args, frameCoding: 'delta' });
  check('R1a re-bake assembles (v1 + v2)', b1.ok && b2.ok, (b1.ok ? '' : b1.error) + (b2.ok ? '' : b2.error));
  const d1 = decodeBakeV21(b1.manifest, b1.binary);
  const d2 = decodeBakeV21(b2.manifest, b2.binary);
  let ok = d1.ok && d2.ok;
  if (ok) {
    for (let f = 0; f < FRAMES && ok; f++) {
      ok = bitEqual(d1.decoded.positions[f], d2.decoded.positions[f])
        && bitEqual(d1.decoded.velocities[f], d2.decoded.velocities[f]);
    }
  }
  check('R1b v2 decode bit-identical to v1 (240 frames, pos+vel)', ok);
  const ratio = b2.binary.byteLength / b1.binary.byteLength;
  console.log(`INFO  R1 capacity ratio (pos+vel only) = ${ratio.toFixed(4)} (material level 0.6795)`);
  check('R1c capacity ratio at the measured channel level', Math.abs(ratio - 0.6795) < 0.01, `${ratio}`);

  /* ---- R3: cold jump at KEY/60 ---- */
  const v2chunks = writeBakeV21Chunks(b2.manifest, b2.binary, 60);
  // Integer-layer chain advance, measured directly over the
  // reassembled stored bytes of frames 180..239.
  const { readBakeV21Chunk } = lib;
  const readChunks = v2chunks.map((c) => {
    const r = readBakeV21Chunk(c);
    if (!r.ok) throw new Error(r.error);
    return r.chunk;
  });
  const storedOf = (f) => readChunks[Math.floor(f / 60)].frameLogicalBytes(f % 60, b2.manifest);
  // The ruler (~557 ms) is the INTEGER LAYER as the
  // reference measurement defined it (segment decode only).
  // Measure that layer directly over the packed stream,
  // and report the product chain step (which adds the
  // per-frame FNV check and the chunk reassembly) alongside.
  const { bakeV21StoredFrameByteLength, decodeBakeV21DeltaSegment } = lib;
  const packed = new Uint8Array(b2.binary);
  const offsets = [0];
  for (let f = 0; f < FRAMES; f++) {
    offsets.push(offsets[f] + bakeV21StoredFrameByteLength(b2.manifest, packed, offsets[f]));
  }
  const pureTimes = [];
  for (let trial = 0; trial < 5; trial++) {
    let prevPos = null; let prevVel = null;
    const t0 = performance.now();
    for (let f = 180; f <= 239; f++) {
      const pos = decodeBakeV21DeltaSegment(packed, offsets[f], 65536 * 3, prevPos);
      if (!pos.ok) throw new Error(pos.error);
      const vel = decodeBakeV21DeltaSegment(packed, offsets[f] + pos.byteLength, 65536 * 3, prevVel);
      if (!vel.ok) throw new Error(vel.error);
      prevPos = pos.words; prevVel = vel.words;
    }
    pureTimes.push(performance.now() - t0);
  }
  const pureMs = median(pureTimes);
  console.log(`INFO  R3 pure integer layer 180->239 = ${pureMs.toFixed(1)} ms (material level ~557 ms)`);
  check('R3a cold-jump integer layer within the measured level', pureMs <= 557, `${pureMs.toFixed(1)} ms`);
  const intTimes = [];
  for (let trial = 0; trial < 3; trial++) {
    const chain = createBakeV21DeltaChain();
    const t0 = performance.now();
    for (let f = 180; f <= 239; f++) {
      const adv = decodeBakeV21FrameDeltaIntegers(b2.manifest, f, storedOf(f), chain);
      if (!adv.ok) throw new Error(adv.error);
    }
    intTimes.push(performance.now() - t0);
  }
  const intMs = median(intTimes);
  console.log(`INFO  R3 product chain step (FNV + reassembly included) 180->239 = ${intMs.toFixed(1)} ms`);
  // Full player path, cold.
  const player = createBakeV21StreamPlayer(b2.manifest, memoryChunkSource(v2chunks));
  const t0 = performance.now();
  const got = await player.getFrame(239);
  const fullMs = performance.now() - t0;
  console.log(`INFO  R3 player cold getFrame(239) = ${fullMs.toFixed(1)} ms (includes chunk CRC + one float decode)`);
  check('R3b player cold frame bit-identical',
    bitEqual(got.positions, d2.decoded.positions[239]) && bitEqual(got.velocities, d2.decoded.velocities[239]));
}

/* ---- R2: full-profile re-bake ---- */
{
  const scalarKind = srcManifest.encoding.scalars[0]?.kind ?? 'f16';
  const frames = srcFrames.map((fr) => ({
    positions: fr.positions,
    velocities: fr.velocities,
    orientations: fr.orientations,
    attributes: { age: fr.attrFrames[0] },
  }));
  const args = {
    fps: srcManifest.fps, texSize: srcManifest.texSize, frames, provenance,
    attributeDecls: [{ name: 'age', components: 1, source: 'capture' }],
    scalarKinds: { age: scalarKind },
  };
  const b1 = assembleBakeV21(args);
  const b2 = assembleBakeV21({ ...args, frameCoding: 'delta' });
  check('R2a full-profile re-bake assembles', b1.ok && b2.ok, (b1.ok ? '' : b1.error) + (b2.ok ? '' : b2.error));
  const ratio = b2.binary.byteLength / b1.binary.byteLength;
  console.log(`INFO  R2 capacity ratio (full profile) = ${ratio.toFixed(4)} (material level 0.8077)`);
  check('R2b whole-bake ratio at the measured level', Math.abs(ratio - 0.8077) < 0.005, `${ratio}`);
  const d1 = decodeBakeV21(b1.manifest, b1.binary);
  const d2 = decodeBakeV21(b2.manifest, b2.binary);
  let pvOk = d1.ok && d2.ok;
  let oriEqual = 0; let ageEqual = 0;
  if (pvOk) {
    for (let f = 0; f < FRAMES; f++) {
      if (!bitEqual(d1.decoded.positions[f], d2.decoded.positions[f])
        || !bitEqual(d1.decoded.velocities[f], d2.decoded.velocities[f])) { pvOk = false; break; }
      if (bitEqual(d1.decoded.orientations[f], d2.decoded.orientations[f])) oriEqual++;
      if (bitEqual(d1.decoded.attrFrames[0][f], d2.decoded.attrFrames[0][f])) ageEqual++;
    }
  }
  check('R2c full-profile v2 decode bit-identical (pos+vel)', pvOk);
  console.log(`INFO  R2 orientation frames bit-identical: ${oriEqual}/${FRAMES}; age frames bit-identical: ${ageEqual}/${FRAMES}`);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

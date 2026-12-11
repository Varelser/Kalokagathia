// CAND34-FORMAL-A — codecVersion 2 (delta segments) formal
// integration tests. Plan A as amended (commander decision
// 2026-12-09): the delta specification lives in
// encoding.codecVersion (1 -> 2), KEY frames are forced at
// the head of every 60-frame interval, no format fork.
//   A. codecVersion 1 path is byte-for-byte the old form.
//   B. codecVersion 2 round trip: decode is BIT-IDENTICAL
//      to the codecVersion 1 decode of the same bake, via
//      decodeBakeV21, via chunks + the stream player
//      (cold jumps and sequential walks), and under
//      validCount thinning.
//   C. KEY discipline: frames 0 / 60 / 120 are KEY.
//   D. Refusals: delta+morton, delta+u21 at assemble;
//      codecVersion 2 + morton at parse; codecVersion 3;
//      the fixed-length frame decoder refuses version 2
//      by name; the delta decoder refuses version 1.
//   E. Corruption is refused, never silently mis-decoded.
// Run: node scripts/cand34-formal-a.test.mjs
import { build } from 'esbuild';
import { unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const rng = (seed) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const BUNDLE = join(ROOT, 'scripts', `.cand34formala-bundle-${process.pid}.mjs`);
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
  assembleBakeV21, parseBakeV21Manifest, decodeBakeV21, decodeBakeV21Frame,
  decodeBakeV21FrameDelta, createBakeV21DeltaChain, isBakeV21DeltaKeyFrame,
  bakeV21StoredFrameByteLength, writeBakeV21Chunks, readBakeV21Chunk,
  memoryChunkSource, createBakeV21StreamPlayer,
} = lib;

const bitEqual = (a, b) => {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  const ua = new Uint32Array(a.buffer, a.byteOffset, a.byteLength / 4);
  const ub = new Uint32Array(b.buffer, b.byteOffset, b.byteLength / 4);
  for (let i = 0; i < ua.length; i++) if (ua[i] !== ub[i]) return false;
  return true;
};
const framesBitEqual = (x, y) => bitEqual(x.positions, y.positions)
  && bitEqual(x.velocities, y.velocities)
  && bitEqual(x.orientations, y.orientations)
  && x.attrFrames.length === y.attrFrames.length
  && x.attrFrames.every((col, c) => bitEqual(col, y.attrFrames[c]));

/* Smooth-motion bake: texSize 32 (1024 particles), 130
 * frames (crosses the KEY boundaries at 60 and 120),
 * orientation + velocity + one scalar (age). */
function makeFrames(texSize, frameCount, rand) {
  const count = texSize * texSize;
  const base = new Float32Array(count * 3);
  for (let i = 0; i < count * 3; i++) base[i] = rand() * 40 - 20;
  const frames = [];
  for (let f = 0; f < frameCount; f++) {
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    const orientations = new Float32Array(count * 4);
    const age = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const ph = i * 0.017 + f * 0.11;
      positions[i * 3] = base[i * 3] + Math.sin(ph) * 1.5;
      positions[i * 3 + 1] = base[i * 3 + 1] + Math.cos(ph * 0.9) * 1.2;
      positions[i * 3 + 2] = base[i * 3 + 2] + Math.sin(ph * 0.7 + 1) * 0.8;
      velocities[i * 3] = Math.cos(ph) * 0.4;
      velocities[i * 3 + 1] = -Math.sin(ph * 0.9) * 0.3;
      velocities[i * 3 + 2] = Math.cos(ph * 0.7 + 1) * 0.2;
      const ang = f * 0.02 + i * 0.001;
      const s = Math.sin(ang / 2);
      orientations[i * 4] = s * 0.577;
      orientations[i * 4 + 1] = s * 0.577;
      orientations[i * 4 + 2] = s * 0.577;
      orientations[i * 4 + 3] = Math.cos(ang / 2);
      age[i] = Math.min(1, f / frameCount + (i % 7) * 0.01);
    }
    frames.push({ positions, velocities, orientations, attributes: { age } });
  }
  return frames;
}

const provenance = { settingsHash: 'cand34-formal-a', seed: 7, generator: 'test', generatorVersion: '1' };
const decls = [{ name: 'age', components: 1, source: 'test' }];
const frames = makeFrames(32, 130, rng(1234));
const common = {
  fps: 60, texSize: 32, frames, attributeDecls: decls,
  scalarKinds: { age: 'u16-normalized' }, provenance,
};

/* ---- A. version 1 form is unchanged ---- */
const v1 = assembleBakeV21(common);
check('A1 v1 assemble ok', v1.ok === true, v1.ok ? '' : v1.error);
check('A2 v1 codecVersion is 1', v1.manifest.encoding.codecVersion === 1);
check(
  'A3 v1 binary is fixed-length',
  v1.binary.byteLength === v1.manifest.encoding.bytesPerParticle * 1024 * 130,
  `${v1.binary.byteLength}`,
);
const parsedV1 = parseBakeV21Manifest(JSON.stringify(v1.manifest));
check('A4 v1 parse accepts', parsedV1.kind === 'v21');
const decV1 = decodeBakeV21(v1.manifest, v1.binary);
check('A5 v1 decode ok', decV1.ok === true, decV1.ok ? '' : decV1.error);

/* ---- B. version 2 round trip ---- */
const v2 = assembleBakeV21({ ...common, frameCoding: 'delta' });
check('B1 v2 assemble ok', v2.ok === true, v2.ok ? '' : v2.error);
check('B2 v2 codecVersion is 2', v2.manifest.encoding.codecVersion === 2);
check('B3 v2 formatVersion stays 2.1', v2.manifest.formatVersion === '2.1');
check('B4 v2 binary is smaller', v2.binary.byteLength < v1.binary.byteLength,
  `${v2.binary.byteLength} vs ${v1.binary.byteLength}`);
const parsedV2 = parseBakeV21Manifest(JSON.stringify(v2.manifest));
check('B5 v2 parse accepts', parsedV2.kind === 'v21',
  parsedV2.kind === 'error' ? parsedV2.error : parsedV2.kind);
const decV2 = decodeBakeV21(v2.manifest, v2.binary);
check('B6 v2 decode ok', decV2.ok === true, decV2.ok ? '' : decV2.error);
let allEqual = decV1.ok && decV2.ok;
if (allEqual) {
  for (let f = 0; f < 130; f++) {
    const a = {
      positions: decV1.decoded.positions[f], velocities: decV1.decoded.velocities[f],
      orientations: decV1.decoded.orientations[f], attrFrames: decV1.decoded.attrFrames.map((c) => c[f]),
    };
    const b = {
      positions: decV2.decoded.positions[f], velocities: decV2.decoded.velocities[f],
      orientations: decV2.decoded.orientations[f], attrFrames: decV2.decoded.attrFrames.map((c) => c[f]),
    };
    if (!framesBitEqual(a, b)) { allEqual = false; console.log(`  first mismatch at frame ${f}`); break; }
  }
}
check('B7 v2 decode bit-identical to v1 (130 frames, all channels)', allEqual);

/* ---- C. KEY discipline over the packed stream ---- */
{
  const bytes = new Uint8Array(v2.binary);
  let off = 0;
  const keyAt = [];
  for (let f = 0; f < 130; f++) {
    if (isBakeV21DeltaKeyFrame(bytes.subarray(off))) keyAt.push(f);
    const len = bakeV21StoredFrameByteLength(v2.manifest, bytes, off);
    if (len < 0) break;
    off += len;
  }
  check('C1 stream walk consumes the binary exactly', off === bytes.byteLength, `${off} vs ${bytes.byteLength}`);
  check('C2 KEY at 0 / 60 / 120', keyAt.includes(0) && keyAt.includes(60) && keyAt.includes(120),
    keyAt.join(','));
  check('C3 frames 1 / 59 / 61 are DELTA', !keyAt.includes(1) && !keyAt.includes(59) && !keyAt.includes(61),
    keyAt.join(','));
}

/* ---- B (cont). chunks + stream player ---- */
{
  const chunks = writeBakeV21Chunks(v2.manifest, v2.binary, 60);
  check('P1 chunk count', chunks.length === 3, `${chunks.length}`);
  for (let i = 0; i < chunks.length; i++) {
    const r = readBakeV21Chunk(chunks[i]);
    check(`P2 chunk ${i} reads back`, r.ok === true, r.ok ? '' : r.error);
  }
  const player = createBakeV21StreamPlayer(v2.manifest, memoryChunkSource(chunks));
  const ref = (f) => ({
    positions: decV2.decoded.positions[f], velocities: decV2.decoded.velocities[f],
    orientations: decV2.decoded.orientations[f], attrFrames: decV2.decoded.attrFrames.map((c) => c[f]),
  });
  let playerOk = true;
  // Cold jumps first (chain scan-back path), then a sequential walk.
  for (const f of [129, 0, 61, 60, 119, 3]) {
    const got = await player.getFrame(f);
    if (!framesBitEqual(got, ref(f))) { playerOk = false; console.log(`  player mismatch (cold) frame ${f}`); break; }
  }
  if (playerOk) {
    for (let f = 0; f < 130; f++) {
      const got = await player.getFrame(f);
      if (!framesBitEqual(got, ref(f))) { playerOk = false; console.log(`  player mismatch (walk) frame ${f}`); break; }
    }
  }
  check('P3 player frames bit-identical (cold jumps + sequential walk)', playerOk);
  const sampled = await player.sampleAt(61.5 / 60, 'clamp');
  check('P4 sampleAt returns a frame', sampled && sampled.positions.length === 1024 * 3);
}

/* ---- B (cont). validCount thinning + no-velocity ---- */
{
  const thinFrames = makeFrames(32, 70, rng(99));
  const t1 = assembleBakeV21({ fps: 60, texSize: 32, frames: thinFrames, provenance, validCount: 512 });
  const t2 = assembleBakeV21({
    fps: 60, texSize: 32, frames: thinFrames, provenance, validCount: 512, frameCoding: 'delta',
  });
  const d1 = t1.ok && decodeBakeV21(t1.manifest, t1.binary);
  const d2 = t2.ok && decodeBakeV21(t2.manifest, t2.binary);
  let ok = !!(d1 && d2 && d1.ok && d2.ok);
  if (ok) {
    for (let f = 0; f < 70 && ok; f++) {
      ok = bitEqual(d1.decoded.positions[f], d2.decoded.positions[f])
        && bitEqual(d1.decoded.velocities[f], d2.decoded.velocities[f]);
    }
  }
  check('B8 thinned (validCount) v2 decode bit-identical to v1', ok);

  const nvFrames = makeFrames(16, 65, rng(5)).map((fr) => ({ positions: fr.positions, velocities: fr.velocities }));
  const n1 = assembleBakeV21({ fps: 60, texSize: 16, frames: nvFrames, provenance, includeVelocity: false, interpolation: 'nearest' });
  const n2 = assembleBakeV21({
    fps: 60, texSize: 16, frames: nvFrames, provenance, includeVelocity: false, interpolation: 'nearest', frameCoding: 'delta',
  });
  const nd1 = n1.ok && decodeBakeV21(n1.manifest, n1.binary);
  const nd2 = n2.ok && decodeBakeV21(n2.manifest, n2.binary);
  let nok = !!(nd1 && nd2 && nd1.ok && nd2.ok);
  if (nok) {
    for (let f = 0; f < 65 && nok; f++) {
      nok = bitEqual(nd1.decoded.positions[f], nd2.decoded.positions[f]);
    }
  }
  check('B9 no-velocity v2 decode bit-identical to v1', nok);
}

/* ---- D. refusals ---- */
{
  const morton = assembleBakeV21({ ...common, frameCoding: 'delta', ordering: 'morton_sorted', interpolation: 'nearest' });
  check('D1 assemble delta+morton refused', morton.ok === false);
  const u21 = assembleBakeV21({ ...common, frameCoding: 'delta', positionProfile: 'aabb-u21x3-packed' });
  check('D2 assemble delta+u21 refused', u21.ok === false);

  const mortonManifest = JSON.parse(JSON.stringify(v2.manifest));
  mortonManifest.encoding.ordering = 'morton_sorted';
  mortonManifest.interpolation = 'nearest';
  const pm = parseBakeV21Manifest(JSON.stringify(mortonManifest));
  check('D3 parse codecVersion2+morton refused', pm.kind === 'error', pm.kind);

  const v3 = JSON.parse(JSON.stringify(v2.manifest));
  v3.encoding.codecVersion = 3;
  const p3 = parseBakeV21Manifest(JSON.stringify(v3));
  check('D4 parse codecVersion 3 refused', p3.kind === 'error', p3.kind);

  const fixed = decodeBakeV21Frame(v2.manifest, 0, new Uint8Array(16));
  check('D5 fixed-length frame decoder refuses v2 by name',
    fixed.ok === false && fixed.error.includes('連鎖復号'), fixed.ok ? '' : fixed.error);
  const chain = createBakeV21DeltaChain();
  const wrongVersion = decodeBakeV21FrameDelta(v1.manifest, 0, new Uint8Array(16), chain);
  check('D6 delta decoder refuses v1 manifest', wrongVersion.ok === false);
}

/* ---- E. corruption is refused ---- */
{
  const bytes = new Uint8Array(v2.binary);
  // Corrupt one byte inside frame 30's position DELTA payload.
  let off = 0;
  for (let f = 0; f < 30; f++) off += bakeV21StoredFrameByteLength(v2.manifest, bytes, off);
  const corrupted = new Uint8Array(bytes);
  corrupted[off + 5 + 10] ^= 0xff;
  const dec = decodeBakeV21(v2.manifest, corrupted.buffer);
  check('E1 corrupted delta payload refused', dec.ok === false, dec.ok ? 'silently decoded' : dec.error);
  // Corrupt the frame hash domain: flip a byte in frame 0's orientation block.
  let off0 = 0;
  const posLen = bakeV21StoredFrameByteLength(v2.manifest, bytes, 0);
  void posLen; void off0;
  const corrupted2 = new Uint8Array(bytes);
  corrupted2[corrupted2.byteLength - 1] ^= 0x01;
  const dec2 = decodeBakeV21(v2.manifest, corrupted2.buffer);
  check('E2 corrupted tail byte refused', dec2.ok === false);
}

/* Manifests for the old-reader cross-check (run separately
 * against the pre-change tree). */
writeFileSync('/tmp/cand34-formal-manifest-v2.json', JSON.stringify(v2.manifest));
writeFileSync('/tmp/cand34-formal-manifest-v1.json', JSON.stringify(v1.manifest));
console.log(`INFO  synthetic capacity ratio v2/v1 = ${(v2.binary.byteLength / v1.binary.byteLength).toFixed(4)}`);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

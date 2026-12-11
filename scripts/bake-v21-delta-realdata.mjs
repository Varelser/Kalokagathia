// Candidate 34 residual — REAL captured bake data measurement:
// capacity ratio of the v2.1 delta layer (frame-to-frame delta +
// variable-length encoding over the quantized integer sequences)
// and decode identity, on REAL captured bake v2.1 file sets
// (id_preserved, position aabb-u16x3 + velocity f16x3 channels).
//
// Ground truth is the product's own code path:
//   parseBakeV21Manifest -> readBakeV21Chunk (CRC32 verified)
//   -> chunk.frameLogicalBytes (per-frame CRC32 verified)
//   -> decodeBakeV21Frame (FNV frame-hash verified) for floats.
// The integer sequences are extracted from the logical frame
// bytes by the documented block layout, and the extraction is
// itself proven: floats decoded from the extracted codes must
// be bit-identical to decodeBakeV21Frame's floats, every frame.
//
// Usage: node scripts/bake-v21-delta-realdata.mjs <dataDir> [<dataDir> ...]
//   dataDir holds monosphere-state-cache.json + chunk_*.bin.
import { build } from 'esbuild';
import { readFileSync, readdirSync, unlinkSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, basename } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const BUNDLE = join(ROOT, 'scripts', `.bakev21delta-realdata-bundle-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `
      export * from './lib/gpgpuStateCacheV21.ts';
      export * from './lib/bakeV21Chunks.ts';
      export * from './lib/gpgpuStateCacheV21Delta.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  parseBakeV21Manifest, readBakeV21Chunk, bakeV21FrameBlockSizes,
  decodeBakeV21Frame, decodePositionsAabbU16, float16BitsToFloat32,
  encodeBakeV21DeltaFrames, decodeBakeV21DeltaFrames,
} = lib;

const wordsEqual = (a, b) => {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};
const floatsBitEqual = (a, b) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
};

let totalFailures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) totalFailures += 1;
};

async function measureDataset(dataDir) {
  const label = basename(dataDir);
  console.log(`\n===== dataset: ${label} (${dataDir}) =====`);
  const names = readdirSync(dataDir);
  const manifestName = names.find((n) => n.toLowerCase().endsWith('.json'));
  const manifestText = readFileSync(join(dataDir, manifestName), 'utf8');
  const parsed = parseBakeV21Manifest(manifestText);
  check('manifest parses as v2.1', parsed.kind === 'v21', parsed.kind === 'error' ? parsed.error : `kind=${parsed.kind}`);
  if (parsed.kind !== 'v21') return null;
  const manifest = parsed.manifest;
  const enc = manifest.encoding;
  const stored = manifest.validCount ?? manifest.count;
  const frameCount = manifest.frameCount;
  console.log(`formatVersion=${manifest.formatVersion} ordering=${enc.ordering} count=${manifest.count} stored=${stored} frames=${frameCount} texSize=${manifest.texSize} bytesPerParticle=${enc.bytesPerParticle}`);
  check('ordering is id_preserved', enc.ordering === 'id_preserved', enc.ordering);
  check('position kind is aabb-u16x3', enc.position.kind === 'aabb-u16x3', enc.position.kind);
  check('velocity channel present (f16x3)', !!enc.velocity, 'no velocity');

  const blockSizes = bakeV21FrameBlockSizes(manifest);
  const posBlockBytes = blockSizes[0];
  let velBlockOffset = posBlockBytes;
  if (manifest.orientation) velBlockOffset += blockSizes[1];
  console.log(`blockSizes=${JSON.stringify(blockSizes)} velBlockOffset=${velBlockOffset}`);

  const chunkNames = names.filter((n) => /^chunk_\d+\.bin$/i.test(n)).sort();
  let onDiskBytes = statSync(join(dataDir, manifestName)).size;
  const frames = []; // { stored, positions, velocities }
  let extractPosOk = 0;
  let extractVelOk = 0;
  let productDecodeOk = 0;
  for (const chunkName of chunkNames) {
    const chunkPath = join(dataDir, chunkName);
    onDiskBytes += statSync(chunkPath).size;
    const chunkBytes = new Uint8Array(readFileSync(chunkPath));
    const read = readBakeV21Chunk(chunkBytes);
    if (!read.ok) { check(`chunk ${chunkName} reads (CRC)`, false, read.error); return null; }
    const chunk = read.chunk;
    for (let local = 0; local < chunk.frameCount; local++) {
      const globalIndex = chunk.startFrame + local;
      const logical = chunk.frameLogicalBytes(local, manifest);
      const dec = decodeBakeV21Frame(manifest, globalIndex, logical);
      if (!dec.ok) { check(`frame ${globalIndex} product decode`, false, dec.error); return null; }
      productDecodeOk += 1;
      // Extract integer sequences by block layout.
      const posCodes = new Uint16Array(stored * 3);
      posCodes.set(new Uint16Array(logical.buffer, logical.byteOffset, stored * 3));
      const velBits = new Uint16Array(stored * 3);
      velBits.set(new Uint16Array(logical.buffer, logical.byteOffset + velBlockOffset, stored * 3));
      // Extraction proof: floats from extracted codes == product decode floats, bit-exact.
      const table = enc.frameTable[globalIndex];
      const posFloats = decodePositionsAabbU16(
        { aabbMin: table.aabbMin, aabbMax: table.aabbMax, data: posCodes }, stored,
      );
      if (floatsBitEqual(posFloats, dec.frame.positions)) extractPosOk += 1;
      let velOk = true;
      for (let i = 0; i < stored * 3; i++) {
        if (!Object.is(float16BitsToFloat32(velBits[i]), dec.frame.velocities[i])) { velOk = false; break; }
      }
      if (velOk) extractVelOk += 1;
      frames.push({ stored, positions: posCodes, velocities: velBits });
    }
  }
  check(`product decode ok for all frames (${productDecodeOk}/${frameCount})`, productDecodeOk === frameCount);
  check(`position extraction bit-exact for all frames (${extractPosOk}/${frameCount})`, extractPosOk === frameCount);
  check(`velocity extraction bit-exact for all frames (${extractVelOk}/${frameCount})`, extractVelOk === frameCount);
  check('frame count matches manifest', frames.length === frameCount, `${frames.length} vs ${frameCount}`);

  // Delta encode over the real integer sequences.
  const t0 = Date.now();
  const encResult = encodeBakeV21DeltaFrames(frames);
  const encodeMs = Date.now() - t0;
  check('delta encode ok', encResult.ok, encResult.ok ? '' : encResult.error);
  if (!encResult.ok) return null;
  const deltaBytes = encResult.bytes.byteLength;
  const absoluteBytes = encResult.absoluteBytes;
  const channelRatio = deltaBytes / absoluteBytes;
  const totalLogicalBytes = frameCount * stored * enc.bytesPerParticle;
  const otherChannelBytes = totalLogicalBytes - absoluteBytes;
  const effectiveWholeRatio = (deltaBytes + otherChannelBytes) / totalLogicalBytes;
  const onDiskAfter = onDiskBytes - absoluteBytes + deltaBytes;
  console.log(`deltaBytes=${deltaBytes} absoluteBytes(pos+vel)=${absoluteBytes} keyframes=${encResult.keyframes} deltaFrames=${encResult.deltaFrames} encodeMs=${encodeMs}`);
  console.log(`RATIO channel(pos+vel) = ${channelRatio.toFixed(4)}`);
  console.log(`RATIO whole-logical-bake = ${effectiveWholeRatio.toFixed(4)} (other channels ${otherChannelBytes} B of ${totalLogicalBytes} B unchanged)`);
  console.log(`onDiskBytes=${onDiskBytes} -> hypothetical ${onDiskAfter} (ratio ${(onDiskAfter / onDiskBytes).toFixed(4)}, container overhead unchanged assumed)`);

  // Decode identity.
  const t1 = Date.now();
  const decResult = decodeBakeV21DeltaFrames(encResult.bytes);
  const decodeMs = Date.now() - t1;
  check('delta decode ok', decResult.ok, decResult.ok ? '' : decResult.error);
  if (!decResult.ok) return null;
  let wordIdentical = 0;
  let posFloatIdentical = 0;
  for (let f = 0; f < frameCount; f++) {
    const got = decResult.frames[f];
    if (got.stored === frames[f].stored
      && wordsEqual(got.positions, frames[f].positions)
      && wordsEqual(got.velocities, frames[f].velocities)) wordIdentical += 1;
    const table = enc.frameTable[f];
    const posFloats = decodePositionsAabbU16(
      { aabbMin: table.aabbMin, aabbMax: table.aabbMax, data: got.positions }, stored,
    );
    // Compare against floats decoded from the ORIGINAL codes.
    const origFloats = decodePositionsAabbU16(
      { aabbMin: table.aabbMin, aabbMax: table.aabbMax, data: frames[f].positions }, stored,
    );
    if (floatsBitEqual(posFloats, origFloats)) posFloatIdentical += 1;
  }
  console.log(`decodeMs=${decodeMs}`);
  check(`decoded integer sequences word-identical for all frames (${wordIdentical}/${frameCount})`, wordIdentical === frameCount);
  check(`positions from recovered codes bit-identical for all frames (${posFloatIdentical}/${frameCount})`, posFloatIdentical === frameCount);

  return {
    dataset: label, frames: frameCount, stored, bytesPerParticle: enc.bytesPerParticle,
    deltaBytes, absoluteBytes, channelRatio,
    totalLogicalBytes, otherChannelBytes, effectiveWholeRatio,
    onDiskBytes, onDiskAfter, keyframes: encResult.keyframes, deltaFrames: encResult.deltaFrames,
  };
}

const results = [];
for (const dir of process.argv.slice(2)) {
  const r = await measureDataset(dir);
  if (r) results.push(r);
}
console.log('\n===== SUMMARY (JSON) =====');
console.log(JSON.stringify({ results, failures: totalFailures }, null, 2));
process.exit(totalFailures === 0 && results.length > 0 ? 0 : 1);

// Candidate 34 open point 3: small decode-performance measurement
// on REAL captured bake data (on-v21: 65,536 particles x 240
// frames, id_preserved, position aabb-u16x3 + velocity f16x3 are
// the delta target channels; orientation u48 + age f16 are not).
//
// Compared paths (all through the product's own code):
//   ABS-ALL      decodeBakeV21Frame x240 on the absolute logical
//                frame bytes (the current format's decode).
//   DELTA-INT    decodeBakeV21DeltaFrames on the delta stream
//                (integer reconstruction of pos+vel only).
//   DELTA-E2E    DELTA-INT + rebuild of the logical frame bytes
//                + decodeBakeV21Frame x240 (the end-to-end cost a
//                delta integration would pay per full pass; the
//                rebuilt bytes are asserted bit-identical to the
//                original logical bytes outside the timing).
//   ABS-1FRAME   decodeBakeV21Frame for frame 239 alone
//                (absolute random access).
// Plus DELTA-INT totals for streams with a forced KEY every 60 /
// every 30 frames (keyframe-density effect on decode time).
//
// Run on mini: node scripts/c34-openpoints-decodeperf.mjs [dataDir]
import { build } from 'esbuild';
import { readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, basename } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.argv[2] ?? join(process.env.HOME, 'fix-work/c34-realdata/on-v21');
const REPS = 5;

const BUNDLE = join(ROOT, 'scripts', `.c34perf-bundle-${process.pid}.mjs`);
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
  decodeBakeV21Frame, encodeBakeV21DeltaFrames, decodeBakeV21DeltaFrames,
} = lib;

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const bench = (label, fn) => {
  fn(); // warm-up, untimed
  const times = [];
  for (let r = 0; r < REPS; r++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  const med = median(times);
  console.log(`${label}: median ${med.toFixed(1)} ms  (reps: ${times.map((t) => t.toFixed(1)).join(', ')})`);
  return med;
};

/* ---------------- load real data through the product path ----- */
const names = readdirSync(DATA_DIR);
const manifestText = readFileSync(join(DATA_DIR, names.find((n) => n.toLowerCase().endsWith('.json'))), 'utf8');
const parsed = parseBakeV21Manifest(manifestText);
if (parsed.kind !== 'v21') { console.log(`manifest did not parse as v21: ${parsed.kind}`); process.exit(1); }
const manifest = parsed.manifest;
const stored = manifest.validCount ?? manifest.count;
const frameCount = manifest.frameCount;
const blockSizes = bakeV21FrameBlockSizes(manifest);
const posBytes = blockSizes[0];
let velOffset = posBytes;
if (manifest.orientation) velOffset += blockSizes[1];
const velBytes = manifest.encoding.velocity ? stored * 6 : 0;

const logicalFrames = [];
for (const chunkName of names.filter((n) => /^chunk_\d+\.bin$/i.test(n)).sort()) {
  const read = readBakeV21Chunk(new Uint8Array(readFileSync(join(DATA_DIR, chunkName))));
  if (!read.ok) { console.log(`chunk ${chunkName} failed: ${read.error}`); process.exit(1); }
  for (let local = 0; local < read.chunk.frameCount; local++) {
    logicalFrames.push(read.chunk.frameLogicalBytes(local, manifest));
  }
}
console.log(`dataset ${basename(DATA_DIR)}: stored=${stored} frames=${logicalFrames.length} frameBytes=${logicalFrames[0].byteLength} blockSizes=${JSON.stringify(blockSizes)}`);
console.log(`runtime: node ${process.version} ${process.platform}/${process.arch}, reps=${REPS} (median reported, 1 warm-up)`);

/* ---------------- extract integer sequences ------------------- */
const seq = logicalFrames.map((logical) => {
  const posSlice = logical.slice(0, posBytes);
  const velSlice = logical.slice(velOffset, velOffset + velBytes);
  return {
    stored,
    positions: new Uint16Array(posSlice.buffer, 0, stored * 3),
    velocities: velBytes ? new Uint16Array(velSlice.buffer, 0, stored * 3) : null,
  };
});
const encFull = encodeBakeV21DeltaFrames(seq);
if (!encFull.ok) { console.log(`delta encode failed: ${encFull.error}`); process.exit(1); }
const withKeys = (every) => seq.map((f, i) => (i > 0 && i % every === 0 ? { ...f, breakCorrespondence: true } : f));
const enc60 = encodeBakeV21DeltaFrames(withKeys(60));
const enc30 = encodeBakeV21DeltaFrames(withKeys(30));
console.log(`delta streams: KEY1/${frameCount} = ${encFull.bytes.byteLength}B (keyframes=${encFull.keyframes}); KEY/60 = ${enc60.bytes.byteLength}B (keyframes=${enc60.keyframes}); KEY/30 = ${enc30.bytes.byteLength}B (keyframes=${enc30.keyframes}); absolute pos+vel = ${encFull.absoluteBytes}B`);

/* ---------------- correctness anchor (untimed) ---------------- */
const decFull = decodeBakeV21DeltaFrames(encFull.bytes);
if (!decFull.ok) { console.log(`delta decode failed: ${decFull.error}`); process.exit(1); }
let rebuildOk = true;
for (let f = 0; f < frameCount && rebuildOk; f++) {
  const rebuilt = new Uint8Array(logicalFrames[f]);
  const dv = new DataView(rebuilt.buffer);
  const df = decFull.frames[f];
  for (let i = 0; i < stored * 3; i++) dv.setUint16(i * 2, df.positions[i], true);
  if (df.velocities) for (let i = 0; i < stored * 3; i++) dv.setUint16(velOffset + i * 2, df.velocities[i], true);
  for (let i = 0; i < rebuilt.byteLength; i++) if (rebuilt[i] !== logicalFrames[f][i]) { rebuildOk = false; break; }
}
console.log(`rebuilt logical frames bit-identical to originals: ${rebuildOk}`);

/* ---------------- benchmarks ---------------------------------- */
const rss0 = Math.round(process.memoryUsage().rss / 1048576);
const absAll = bench('ABS-ALL     decodeBakeV21Frame x240 (absolute)', () => {
  for (let f = 0; f < frameCount; f++) {
    const r = decodeBakeV21Frame(manifest, f, logicalFrames[f]);
    if (!r.ok) throw new Error(r.error);
  }
});
const deltaInt = bench('DELTA-INT   delta integer decode x240 frames (pos+vel)', () => {
  const r = decodeBakeV21DeltaFrames(encFull.bytes);
  if (!r.ok) throw new Error(r.error);
});
const deltaE2E = bench('DELTA-E2E   delta int decode + rebuild + product frame decode x240', () => {
  const r = decodeBakeV21DeltaFrames(encFull.bytes);
  if (!r.ok) throw new Error(r.error);
  for (let f = 0; f < frameCount; f++) {
    const rebuilt = new Uint8Array(logicalFrames[f]);
    const dv = new DataView(rebuilt.buffer);
    const df = r.frames[f];
    for (let i = 0; i < stored * 3; i++) dv.setUint16(i * 2, df.positions[i], true);
    if (df.velocities) for (let i = 0; i < stored * 3; i++) dv.setUint16(velOffset + i * 2, df.velocities[i], true);
    const dec = decodeBakeV21Frame(manifest, f, rebuilt);
    if (!dec.ok) throw new Error(dec.error);
  }
});
const absOne = bench('ABS-1FRAME  decodeBakeV21Frame frame 239 only (absolute random access)', () => {
  const r = decodeBakeV21Frame(manifest, frameCount - 1, logicalFrames[frameCount - 1]);
  if (!r.ok) throw new Error(r.error);
});
const deltaInt60 = bench('DELTA-INT   delta integer decode, KEY every 60', () => {
  const r = decodeBakeV21DeltaFrames(enc60.bytes);
  if (!r.ok) throw new Error(r.error);
});
const deltaInt30 = bench('DELTA-INT   delta integer decode, KEY every 30', () => {
  const r = decodeBakeV21DeltaFrames(enc30.bytes);
  if (!r.ok) throw new Error(r.error);
});
const rss1 = Math.round(process.memoryUsage().rss / 1048576);

/* ---------------- derived seek figures ------------------------ */
const perFrameDelta = deltaInt / frameCount;
console.log('\n----- derived (from the measured per-frame delta decode average) -----');
console.log(`per-frame delta integer decode: ${(perFrameDelta).toFixed(2)} ms`);
for (const interval of [60, 30, 10]) {
  console.log(`worst-case seek chain inside a ${interval}-frame keyframe interval: up to ${interval - 1} delta decodes ~= ${(perFrameDelta * (interval - 1)).toFixed(1)} ms (integer layer only; float decode of the target frame adds the ABS-1FRAME-scale cost)`);
}
console.log(`summary: ABS-ALL=${absAll.toFixed(1)}ms DELTA-INT=${deltaInt.toFixed(1)}ms DELTA-E2E=${deltaE2E.toFixed(1)}ms ABS-1FRAME=${absOne.toFixed(1)}ms DELTA-INT(KEY/60)=${deltaInt60.toFixed(1)}ms DELTA-INT(KEY/30)=${deltaInt30.toFixed(1)}ms`);
console.log(`process RSS: start ${rss0} MiB, end ${rss1} MiB (reference only; includes the held dataset)`);
console.log('done');

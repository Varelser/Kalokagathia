/**
 * stage-bake-v21-activity.test.mjs — 4D unit 1 (supply
 * side): the bake v2.1 activity chunk, its manifest
 * declaration, the chunk reader/writer, the assemble grant,
 * the parked-position derivation, and the capture/file-set
 * wiring. The witness is an independent group definition:
 * every (element, frame) membership the chunk reports is
 * compared against the fixture's own activity pattern,
 * never against the implementation's output.
 *
 * Run: node scripts/stage-bake-v21-activity.test.mjs
 */
import { build } from 'esbuild';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unlinkSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
let passes = 0;
const check = (name, cond, detail = '') => {
  if (cond) { passes++; console.log(`PASS  ${name}`); }
  else { failures++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const BUNDLE = join(ROOT, 'scripts', `.bakev21-activity-bundle-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `
      export * from './lib/gpgpuStateCacheV21.ts';
      export * from './lib/bakeV21Chunks.ts';
      export {
        createStateCacheCaptureSession, pushStateCacheCaptureFrame,
        finishStateCacheCaptureV21, buildStateCacheFilesV21,
        loadStateCacheFromFilesV21, buildStateCacheCaptureProvenance,
      } from './lib/gpgpuStateCacheCapture.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  assembleBakeV21, parseBakeV21Manifest,
  deriveBakeV21ActivityIntervals, normalizeBakeV21ActivityIntervals,
  writeBakeV21ActivityChunk, readBakeV21ActivityChunk, readBakeV21Chunk,
  bakeV21ActivityIsActive, crc32Bytes, BAKE_V21_ACTIVITY_FILE_NAME,
  createStateCacheCaptureSession, pushStateCacheCaptureFrame,
  finishStateCacheCaptureV21, buildStateCacheFilesV21,
  loadStateCacheFromFilesV21, buildStateCacheCaptureProvenance,
} = lib;
const PROV = { settingsHash: 'scene-hash-v21-activity', seed: 7, generator: 'monosphere', generatorVersion: 'v21-activity-test' };

/* ---- fixture: unit-0 design (64 elements, 12 frames) ---- */
const TEX = 8;
const COUNT = TEX * TEX;
const FPS = 10;
const NFRAMES = 12;
// Group definitions are the witness. Element e is active
// exactly on these intervals.
const witnessIntervals = (e) => {
  if (e < 16) return [[0, 12]];
  if (e < 32) return [[3, 8]];
  if (e < 48) return [[1, 4], [7, 11]];
  return [];
};
const witnessActive = (e, f) => witnessIntervals(e).some(([t0, t1]) => f >= t0 && f < t1);
const EXPECTED_INTERVAL_COUNT = 16 * 1 + 16 * 1 + 16 * 2 + 0; // 64

const mkFrames = () => Array.from({ length: NFRAMES }, (_, f) => {
  const positions = new Float32Array(COUNT * 3);
  const velocities = new Float32Array(COUNT * 3);
  const activity = new Float32Array(COUNT);
  const age = new Float32Array(COUNT);
  for (let e = 0; e < COUNT; e++) {
    positions.set([e * 0.1 + f * 0.01, e * 0.05 - f * 0.02, f * 0.03 + e * 0.001], e * 3);
    velocities.set([0.1, 0, 0], e * 3);
    activity[e] = witnessActive(e, f) ? 1 : 0;
    age[e] = f * 0.1 + e * 0.001;
  }
  return { positions, velocities, attributes: { activity, age } };
});
const DECLS = [
  { name: 'activity', components: 1, source: 'sim-attribute' },
  { name: 'age', components: 1, source: 'sim-age' },
];
const activityInput = Array.from({ length: COUNT }, (_, e) => witnessIntervals(e));

const asm = assembleBakeV21({
  fps: FPS, texSize: TEX, frames: mkFrames(),
  attributeDecls: DECLS, provenance: PROV,
  activityIntervals: activityInput,
});
check('A1 assemble with activity ok', asm.ok, asm.error ?? '');

if (asm.ok) {
  const { manifest, binary, activity } = asm;
  check('A1 manifest declares the activity (elementCount 64, intervalCount 64)',
    eq(manifest.activity, { kind: 'interval-list', elementCount: 64, intervalCount: EXPECTED_INTERVAL_COUNT }),
    JSON.stringify(manifest.activity));
  check('A1 result carries the normalized spec',
    !!activity && activity.intervalCount === EXPECTED_INTERVAL_COUNT
    && eq(activity.intervals, activityInput));

  /* ---- manifest parse: declaration survives + is policed ---- */
  const parsed = parseBakeV21Manifest(JSON.stringify(manifest));
  check('A2 manifest round-trips through the parser with its declaration',
    parsed.kind === 'v21' && eq(parsed.manifest.activity, manifest.activity));
  const tamper = (mutate) => {
    const m = JSON.parse(JSON.stringify(manifest));
    mutate(m);
    return parseBakeV21Manifest(JSON.stringify(m)).kind;
  };
  check('A3 declaration with wrong elementCount refused',
    tamper((m) => { m.activity.elementCount = 63; }) === 'error');
  check('A3 declaration null refused (never reinterpreted)',
    tamper((m) => { m.activity = null; }) === 'error');
  check('A3 declaration with negative intervalCount refused',
    tamper((m) => { m.activity.intervalCount = -1; }) === 'error');
  check('A3 declaration with unknown kind refused',
    tamper((m) => { m.activity.kind = 'single-interval'; }) === 'error');

  /* ---- chunk round trip + membership witness ---- */
  const chunkBytes = writeBakeV21ActivityChunk(manifest, activity);
  const read = readBakeV21ActivityChunk(chunkBytes, manifest);
  check('A4 activity chunk round-trips', read.ok, read.error ?? '');
  if (read.ok) {
    check('A4 read intervals identical to the witness groups',
      eq(read.activity.intervals, activityInput)
      && read.activity.intervalCount === EXPECTED_INTERVAL_COUNT);
    let all = true;
    for (let e = 0; e < COUNT; e++) {
      for (let f = 0; f < NFRAMES; f++) {
        if (bakeV21ActivityIsActive(read.activity, e, f) !== witnessActive(e, f)) all = false;
      }
    }
    check('A5 membership matches the witness for all 768 (element, frame) pairs', all);
    check('A5 fractional positions are a hard cut at the interval edges',
      bakeV21ActivityIsActive(read.activity, 16, 2.5) === false
      && bakeV21ActivityIsActive(read.activity, 16, 3.0) === true
      && bakeV21ActivityIsActive(read.activity, 16, 7.999) === true
      && bakeV21ActivityIsActive(read.activity, 16, 8.0) === false
      && bakeV21ActivityIsActive(read.activity, 48, 5) === false
      && bakeV21ActivityIsActive(read.activity, 999, 0) === false);
  }
  check('A6 the frame reader refuses the activity chunk',
    readBakeV21Chunk(chunkBytes).ok === false);

  /* ---- corruption ---- */
  const corruptPayload = new Uint8Array(chunkBytes);
  corruptPayload[corruptPayload.length - 1] ^= 0xff;
  check('A7 payload corruption refused (payload CRC32)',
    readBakeV21ActivityChunk(corruptPayload, manifest).ok === false);
  const corruptHeader = new Uint8Array(chunkBytes);
  corruptHeader[0x0c] ^= 0xff;
  check('A7 header corruption refused (header CRC32)',
    readBakeV21ActivityChunk(corruptHeader, manifest).ok === false);

  /* ---- file set round trip ---- */
  const files = buildStateCacheFilesV21(manifest, binary, 5, activity);
  check('A14 file set carries activity.bin',
    !!files.activityFile && files.activityFile.fileName === BAKE_V21_ACTIVITY_FILE_NAME
    && BAKE_V21_ACTIVITY_FILE_NAME === 'activity.bin');
  const toBuf = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
  const fileMap = new Map();
  fileMap.set(files.manifestFileName, new TextEncoder().encode(files.manifestText).buffer);
  for (const c of files.chunkFiles) fileMap.set(c.fileName, toBuf(c.bytes));
  fileMap.set(files.activityFile.fileName, toBuf(files.activityFile.bytes));
  const loaded = loadStateCacheFromFilesV21(fileMap);
  check('A14 declared + present loads with its activity',
    loaded.ok && !!loaded.activity && eq(loaded.activity.intervals, activityInput),
    loaded.error ?? '');
  const missingMap = new Map(fileMap);
  missingMap.delete(BAKE_V21_ACTIVITY_FILE_NAME);
  check('A14 declared + missing activity.bin refuses the load',
    loadStateCacheFromFilesV21(missingMap).ok === false);

  /* ---- no-activity regression: bytes untouched ---- */
  const asmPlain = assembleBakeV21({
    fps: FPS, texSize: TEX, frames: mkFrames(),
    attributeDecls: DECLS, provenance: PROV,
  });
  check('A12 assemble without activity ok, no declaration, no spec',
    asmPlain.ok && !('activity' in asmPlain.manifest) && asmPlain.activity === undefined,
    asmPlain.error ?? '');
  if (asmPlain.ok) {
    check('A12 frame hashes identical with and without the grant',
      eq(asmPlain.manifest.frameHashes, manifest.frameHashes));
    check('A12 frame bytes identical with and without the grant',
      eq([...new Uint8Array(asmPlain.binary)], [...new Uint8Array(binary)]));
    const plainFiles = buildStateCacheFilesV21(asmPlain.manifest, asmPlain.binary, 5);
    check('A14 file set without activity has no activity file',
      plainFiles.activityFile === undefined);
    const strayMap = new Map();
    strayMap.set(plainFiles.manifestFileName, new TextEncoder().encode(plainFiles.manifestText).buffer);
    for (const c of plainFiles.chunkFiles) strayMap.set(c.fileName, toBuf(c.bytes));
    strayMap.set(BAKE_V21_ACTIVITY_FILE_NAME, toBuf(files.activityFile.bytes));
    const strayLoaded = loadStateCacheFromFilesV21(strayMap);
    check('A14 undeclared bake ignores a stray activity.bin',
      strayLoaded.ok && strayLoaded.activity === undefined, strayLoaded.error ?? '');
    check('A9 writer refuses a manifest without the declaration',
      (() => { try { writeBakeV21ActivityChunk(asmPlain.manifest, activity); return false; } catch { return true; } })());
    check('A9 reader refuses a chunk against an undeclared manifest',
      readBakeV21ActivityChunk(chunkBytes, asmPlain.manifest).ok === false);
    check('A14 builder refuses a declared manifest without the data',
      (() => { try { buildStateCacheFilesV21(manifest, binary, 5); return false; } catch { return true; } })());
  }
}

/* ---- hand-crafted invalid chunks (CRCs fixed) ---- */
const craftActivityChunk = (frameCount, intervals) => {
  const elementCount = intervals.length;
  const intervalCount = intervals.reduce((a, l) => a + l.length, 0);
  const payloadBytes = 8 + 4 * (elementCount + 1) + 8 * intervalCount;
  const out = new Uint8Array(64 + payloadBytes);
  const view = new DataView(out.buffer);
  let p = 64;
  view.setUint32(p, elementCount, true); p += 4;
  view.setUint32(p, intervalCount, true); p += 4;
  let offset = 0;
  for (const list of intervals) { view.setUint32(p, offset, true); p += 4; offset += list.length; }
  view.setUint32(p, offset, true); p += 4;
  for (const list of intervals) {
    for (const [t0, t1] of list) { view.setUint32(p, t0, true); view.setUint32(p + 4, t1, true); p += 8; }
  }
  out.set([0x4d, 0x53, 0x42, 0x4b], 0);
  view.setUint16(0x04, 2, true);
  view.setUint16(0x06, 1, true);
  view.setUint32(0x08, 0xffffffff, true);
  view.setUint32(0x10, frameCount, true);
  view.setUint8(0x18, 1);
  view.setUint8(0x25, 1);
  const headerCrc = crc32Bytes(out.subarray(0, 64));
  view.setUint32(0x20, crc32Bytes(out.subarray(64)), true);
  view.setUint32(0x1c, headerCrc, true);
  return out;
};
{
  // A manifest declaring exactly elementCount 1 / intervalCount 2.
  const small = assembleBakeV21({
    fps: FPS, texSize: 2, frames: Array.from({ length: NFRAMES }, () => {
      const positions = new Float32Array(4 * 3);
      const velocities = new Float32Array(4 * 3);
      for (let e = 0; e < 4; e++) positions.set([e, e * 0.5, 0], e * 3);
      return { positions, velocities };
    }),
    provenance: PROV, validCount: 1,
    activityIntervals: [[[0, 5], [6, 7]]],
  });
  check('A8 small declared bake assembles', small.ok, small.error ?? '');
  if (small.ok) {
    check('A8 crafted valid chunk accepted',
      readBakeV21ActivityChunk(craftActivityChunk(NFRAMES, [[[0, 5], [6, 7]]]), small.manifest).ok === true);
    check('A8 crafted overlapping intervals refused despite valid CRCs',
      readBakeV21ActivityChunk(craftActivityChunk(NFRAMES, [[[0, 5], [3, 7]]]), small.manifest).ok === false);
    check('A8 crafted out-of-bake interval refused despite valid CRCs',
      readBakeV21ActivityChunk(craftActivityChunk(NFRAMES, [[[0, 5], [6, 13]]]), small.manifest).ok === false);
    check('A8 crafted unsorted intervals refused despite valid CRCs',
      readBakeV21ActivityChunk(craftActivityChunk(NFRAMES, [[[6, 7], [0, 5]]]), small.manifest).ok === false);
  }
}

/* ---- assemble refusals + normalization ---- */
{
  const base = { fps: FPS, texSize: TEX, frames: mkFrames(), attributeDecls: DECLS, provenance: PROV };
  check('A10 morton_sorted + activity refused',
    assembleBakeV21({ ...base, ordering: 'morton_sorted', interpolation: 'nearest', activityIntervals: activityInput }).ok === false);
  check('A10 wrong element count refused',
    assembleBakeV21({ ...base, activityIntervals: activityInput.slice(0, 63) }).ok === false);
  check('A10 out-of-bake interval refused',
    assembleBakeV21({ ...base, activityIntervals: activityInput.map((l, e) => (e === 0 ? [[0, 13]] : l)) }).ok === false);
  check('A10 zero-length interval refused',
    assembleBakeV21({ ...base, activityIntervals: activityInput.map((l, e) => (e === 0 ? [[4, 4]] : l)) }).ok === false);
  check('A10 element count beyond validCount refused',
    assembleBakeV21({ ...base, validCount: 32, activityIntervals: activityInput }).ok === false);

  const merged = normalizeBakeV21ActivityIntervals(
    [[[4, 6], [0, 2], [1, 3]], [[0, 6]], [], [[5, 6], [0, 1]]], 6,
  );
  check('A11 normalization sorts and merges overlaps/touches',
    merged.ok && eq(merged.activity.intervals, [[[0, 3], [4, 6]], [[0, 6]], [], [[0, 1], [5, 6]]])
    && merged.activity.intervalCount === 5,
    merged.error ?? '');
}

/* ---- derivation from the parked predicate ---- */
{
  const F = 6;
  // e0 always alive; e1 born at 2; e2 alive/parked/alive; e3 never.
  const aliveAt = (e, f) => (e === 0) || (e === 1 && f >= 2) || (e === 2 && (f < 2 || f >= 4));
  const frames = Array.from({ length: F }, (_, f) => {
    const positions = new Float32Array(4 * 3);
    const velocities = new Float32Array(4 * 3);
    for (let e = 0; e < 4; e++) {
      // Parked elements keep an arbitrary frozen age in real
      // captures; the derivation reads positions only, so the
      // fixture needs no age channel at all.
      if (aliveAt(e, f)) positions.set([e + f * 0.1, e * 0.5, 0], e * 3);
      else positions.set([0, -99999, 0], e * 3);
    }
    return { positions, velocities };
  });
  const derived = deriveBakeV21ActivityIntervals(frames, 4);
  check('A13 derivation recovers births, deaths and rebirths from positions',
    eq(derived.intervals, [[[0, 6]], [[2, 6]], [[0, 2], [4, 6]], []])
    && derived.intervalCount === 4,
    JSON.stringify(derived.intervals));
  const derivedPrefix = deriveBakeV21ActivityIntervals(frames, 2);
  check('A13 derivation reads only the stored prefix',
    eq(derivedPrefix.intervals, [[[0, 6]], [[2, 6]]]) && derivedPrefix.intervalCount === 2);
}

/* ---- capture finish wiring ---- */
{
  const CTEX = 2; const CCOUNT = 4; const CF = 6;
  const aliveAt = (e, f) => (e === 0) || (e === 1 && f >= 2) || (e === 2 && (f < 2 || f >= 4));
  const prov = buildStateCacheCaptureProvenance({
    settingsSnapshot: { gpgpuSeed: 3 }, seed: 3, generatorVersion: 'activity-test',
  });
  const takeSession = () => {
    const s = createStateCacheCaptureSession({ fps: FPS });
    for (let f = 0; f < CF; f++) {
      const positions = new Float32Array(CCOUNT * 4);
      const velocities = new Float32Array(CCOUNT * 4);
      const q = new Float32Array(CCOUNT * 4);
      for (let e = 0; e < CCOUNT; e++) {
        if (aliveAt(e, f)) positions.set([e + f * 0.1, e * 0.5, 0, f * 0.5], e * 4);
        else positions.set([0, -99999, 0, 3.25], e * 4); // frozen age: NOT the witness
        velocities.set([0, 0, 0, 0], e * 4);
        q.set([0, 0, 0, 1], e * 4);
      }
      const pushed = pushStateCacheCaptureFrame(s, { texSize: CTEX, positions, velocities, orientations: q });
      if (!pushed.ok) throw new Error(pushed.error);
    }
    return s;
  };
  const withAct = finishStateCacheCaptureV21(takeSession(), prov, { deriveActivity: true });
  check('A15 finish with deriveActivity ok', withAct.ok, withAct.error ?? '');
  if (withAct.ok) {
    check('A15 finish declares and returns the derived activity',
      eq(withAct.manifest.activity, { kind: 'interval-list', elementCount: 4, intervalCount: 4 })
      && !!withAct.activity
      && eq(withAct.activity.intervals, [[[0, 6]], [[2, 6]], [[0, 2], [4, 6]], []]),
      JSON.stringify(withAct.manifest.activity));
  }
  const without = finishStateCacheCaptureV21(takeSession(), prov);
  check('A15 finish without the option carries no activity',
    without.ok && !('activity' in without.manifest) && without.activity === undefined,
    without.error ?? '');
  if (withAct.ok && without.ok) {
    check('A15 the grant leaves frame hashes untouched',
      eq(withAct.manifest.frameHashes, without.manifest.frameHashes));
  }
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURES`} (${passes} passed)`);
process.exit(failures === 0 ? 0 : 1);

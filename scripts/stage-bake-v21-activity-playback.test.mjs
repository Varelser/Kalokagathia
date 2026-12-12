/**
 * stage-bake-v21-activity-playback.test.mjs — 4D unit 2
 * (playback side): the V21 stream player applies the time
 * activity mask inside the validCount prefix.
 *
 * The witness is the fixture's own interval definition
 * (the unit-0/unit-1 group pattern), never the
 * implementation's output: masked frames are compared
 * against the whole-bake decode (the raw truth) and against
 * the parked representation decodeBakeV21Frame itself uses
 * for the parked tail. Pinned rules:
 *   - membership is evaluated at the sample position
 *     p = t * fps (half-open [t0, t1), transition width 0),
 *     uniformly on the getFrame / linear / hermite /
 *     nearest paths;
 *   - interpolation runs on the RAW endpoint frames first,
 *     so a boundary never drags a position toward the
 *     parked sentinel;
 *   - a bake with no declaration resolves exactly as before
 *     (same cached object, byte-identical samples);
 *   - a declared bake without its spec (or with counts that
 *     disagree) is refused at player construction.
 * The OPFS half pins the consumer wiring: the activity
 * chunk is committed with the generation, sealed by sha256,
 * and read back only when it verifies.
 *
 * Run: node scripts/stage-bake-v21-activity-playback.test.mjs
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
const bytesEq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const PARKED = [0, -99999, 0];
const isParkedAt = (frame, e) => frame.positions[e * 3] === PARKED[0]
  && frame.positions[e * 3 + 1] === PARKED[1] && frame.positions[e * 3 + 2] === PARKED[2];
const parkedShape = (frame, e) => isParkedAt(frame, e)
  && frame.velocities[e * 3] === 0 && frame.velocities[e * 3 + 1] === 0 && frame.velocities[e * 3 + 2] === 0
  && frame.attrFrames.every((col) => col[e] === 0)
  && (!frame.orientations || (frame.orientations[e * 4] === 0 && frame.orientations[e * 4 + 1] === 0
    && frame.orientations[e * 4 + 2] === 0 && frame.orientations[e * 4 + 3] === 1));
const sameElem = (fa, fb, e) => fa.positions[e * 3] === fb.positions[e * 3]
  && fa.positions[e * 3 + 1] === fb.positions[e * 3 + 1] && fa.positions[e * 3 + 2] === fb.positions[e * 3 + 2]
  && fa.velocities[e * 3] === fb.velocities[e * 3]
  && fa.attrFrames.every((col, c) => col[e] === fb.attrFrames[c][e])
  && ((!fa.orientations && !fb.orientations) || (fa.orientations && fb.orientations
    && fa.orientations[e * 4] === fb.orientations[e * 4] && fa.orientations[e * 4 + 3] === fb.orientations[e * 4 + 3]));

const BUNDLE = join(ROOT, 'scripts', `.bakev21-activity-playback-bundle-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `
      export * from './lib/gpgpuStateCacheV21.ts';
      export * from './lib/bakeV21Chunks.ts';
      export * from './lib/gpgpuStateCacheV21Playback.ts';
      export * from './lib/bakeV21Opfs.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  assembleBakeV21, decodeBakeV21,
  writeBakeV21Chunks, writeBakeV21ActivityChunk, memoryChunkSource,
  createBakeV21StreamPlayer,
  setBakeV21PlaybackCache, clearBakeV21PlaybackCache,
  prepareBakeV21PlaybackFrame, startBakeV21Playback, resolveBakeV21PlaybackFrame, stopBakeV21Playback,
  openBakeV21OpfsStore, commitBakeV21Generation, recoverBakeV21, readBakeV21OpfsActivity,
} = lib;
const PROV = { settingsHash: 'scene-hash-v21-activity-playback', seed: 13, generator: 'monosphere', generatorVersion: 'v21-activity-playback-test' };

/* ---- fixture: unit-0 design (64 elements, 12 frames, 4 groups) ---- */
const TEX = 8;
const COUNT = TEX * TEX;
const FPS = 10;
const NFRAMES = 12;
const witnessIntervals = (e) => {
  if (e < 16) return [[0, 12]];
  if (e < 32) return [[3, 8]];
  if (e < 48) return [[1, 4], [7, 11]];
  return [];
};
const witnessActive = (e, p) => witnessIntervals(e).some(([t0, t1]) => p >= t0 && p < t1);

const mkFrames = () => Array.from({ length: NFRAMES }, (_, f) => {
  const positions = new Float32Array(COUNT * 3);
  const velocities = new Float32Array(COUNT * 3);
  const orientations = new Float32Array(COUNT * 4);
  const age = new Float32Array(COUNT);
  const theta = f * 0.2;
  for (let e = 0; e < COUNT; e++) {
    positions.set([e + f * 0.5, e * 0.25 - f * 0.1, f * 0.25 - e * 0.1], e * 3);
    velocities.set([f * 0.1, e * 0.05, 0.5], e * 3);
    orientations.set([0, 0, Math.sin(theta / 2), Math.cos(theta / 2)], e * 4);
    age[e] = f * 0.1 + e * 0.01;
  }
  return { positions, velocities, orientations, attributes: { age } };
});
const DECLS = [{ name: 'age', components: 1, source: 'sim-age' }];
const activityInput = Array.from({ length: COUNT }, (_, e) => witnessIntervals(e));

const assembleWith = (extra = {}) => assembleBakeV21({
  fps: FPS, texSize: TEX, frames: mkFrames(),
  attributeDecls: DECLS, scalarKinds: { age: 'u16-normalized' }, provenance: PROV,
  activityIntervals: activityInput, ...extra,
});

const asm = assembleWith();
check('P0 assemble with activity ok', asm.ok, asm.error ?? '');
if (!asm.ok) { console.log(`\n${passes} passed, ${failures} failed`); process.exit(1); }
const { manifest, binary, activity } = asm;
const rawAll = decodeBakeV21(manifest, binary);
check('P0 whole-bake decode ok (raw truth)', rawAll.ok, rawAll.error ?? '');
const rawFrame = (f) => ({
  positions: rawAll.decoded.positions[f],
  velocities: rawAll.decoded.velocities[f],
  attrFrames: rawAll.decoded.attrFrames.map((cols) => cols[f]),
  orientations: rawAll.decoded.orientations ? rawAll.decoded.orientations[f] : null,
});
const chunks = writeBakeV21Chunks(manifest, binary, 5);
const player = createBakeV21StreamPlayer(manifest, memoryChunkSource(chunks), { activity });

/* ---- P1: construction refusals ---- */
{
  let threw = false;
  try { createBakeV21StreamPlayer(manifest, memoryChunkSource(chunks)); } catch { threw = true; }
  check('P1 declared bake without its spec is refused at construction', threw);
  threw = false;
  try {
    createBakeV21StreamPlayer(manifest, memoryChunkSource(chunks),
      { activity: { intervals: activity.intervals, intervalCount: activity.intervalCount + 1 } });
  } catch { threw = true; }
  check('P1 spec whose intervalCount disagrees with the declaration is refused', threw);
  threw = false;
  try {
    createBakeV21StreamPlayer(manifest, memoryChunkSource(chunks),
      { activity: { intervals: activity.intervals.slice(0, 63), intervalCount: activity.intervalCount } });
  } catch { threw = true; }
  check('P1 spec whose element count disagrees with the declaration is refused', threw);
}

/* ---- P2: getFrame at integer frames ---- */
{
  const f0 = await player.getFrame(0);
  check('P2 frame 0: always-active group equals the raw decode', sameElem(f0, rawFrame(0), 0) && sameElem(f0, rawFrame(0), 15));
  check('P2 frame 0: [3,8) group is parked (before t0)', parkedShape(f0, 16) && parkedShape(f0, 31));
  check('P2 frame 0: two-interval group is parked (starts at 1)', parkedShape(f0, 32));
  check('P2 frame 0: never-active group is parked', parkedShape(f0, 48) && parkedShape(f0, 63));
  const f2 = await player.getFrame(2);
  check('P2 frame 2: [3,8) group still parked (t0 - 1)', parkedShape(f2, 20));
  const f3 = await player.getFrame(3);
  check('P2 frame 3: [3,8) group active at t0, equals raw', sameElem(f3, rawFrame(3), 20));
  const f7 = await player.getFrame(7);
  check('P2 frame 7: [3,8) group active at t1 - 1', sameElem(f7, rawFrame(7), 20));
  check('P2 frame 7: two-interval group active at its second t0', sameElem(f7, rawFrame(7), 40));
  const f8 = await player.getFrame(8);
  check('P2 frame 8: [3,8) group parked at t1 (hard cut)', parkedShape(f8, 20));
  const f4 = await player.getFrame(4);
  check('P2 frame 4: two-interval group parked in the gap', parkedShape(f4, 40));
  const f10 = await player.getFrame(10);
  check('P2 frame 10: two-interval group active at second t1 - 1', sameElem(f10, rawFrame(10), 40));
  const f11 = await player.getFrame(11);
  check('P2 frame 11: two-interval group parked at second t1', parkedShape(f11, 40));

  const again5a = await player.getFrame(5);
  const again5b = await player.getFrame(5);
  check('P2 determinism: repeated getFrame(5) is byte-identical',
    bytesEq(again5a.positions, again5b.positions) && bytesEq(again5a.attrFrames[0], again5b.attrFrames[0]));
  const f0again = await player.getFrame(0);
  check('P2 raw cache is never mutated by masking (frame 0 re-resolves identically)',
    bytesEq(f0again.positions, f0.positions) && bytesEq(f0again.velocities, f0.velocities));
  check('P2 masked frame is a copy (not the raw decode arrays)',
    f0.positions !== rawFrame(0).positions);
}

/* ---- P3: sampleAt, linear — mask evaluated at p, after interpolation ---- */
{
  const lerp3 = (a, b, t) => a + (b - a) * t;
  const s35 = await player.sampleAt(0.35); // p = 3.5, inside [3,8)
  const e = 20;
  const expX = lerp3(rawFrame(3).positions[e * 3], rawFrame(4).positions[e * 3], 0.5);
  check('P3 p=3.5: [3,8) element is the interpolated position, not parked',
    !isParkedAt(s35, e) && Math.abs(s35.positions[e * 3] - expX) < 1e-6,
    `got ${s35.positions[e * 3]}, want ~${expX}`);
  const s79 = await player.sampleAt(0.79); // p = 7.9, still inside
  const expX79 = lerp3(rawFrame(7).positions[e * 3], rawFrame(8).positions[e * 3], 0.9);
  check('P3 p=7.9: still active, position is the raw lerp (no drag toward the sentinel)',
    !isParkedAt(s79, e) && Math.abs(s79.positions[e * 3] - expX79) < 1e-6,
    `got ${s79.positions[e * 3]}, want ~${expX79}`);
  const s80 = await player.sampleAt(0.8); // p = 8.0 = t1
  check('P3 p=8.0 (= t1): parked, hard cut', parkedShape(s80, e));
  const s29 = await player.sampleAt(0.29); // p = 2.9 < t0
  check('P3 p=2.9 (< t0): parked', parkedShape(s29, e));
  const s30 = await player.sampleAt(0.3); // p = 3.0 = t0, frac == 0
  check('P3 p=3.0 (= t0): active, equals the raw frame', sameElem(s30, rawFrame(3), e));
  check('P3 always-active group interpolates untouched', (() => {
    const a0 = 0;
    const exp = lerp3(rawFrame(7).positions[a0 * 3], rawFrame(8).positions[a0 * 3], 0.9);
    return Math.abs(s79.positions[a0 * 3] - exp) < 1e-6;
  })());
  check('P3 never-active group stays parked at fractional positions', parkedShape(s35, 50));
}

/* ---- P4: sampleAt, nearest — the set is evaluated at p, not at the rounded frame ---- */
{
  const asmN = assembleWith({ interpolation: 'nearest' });
  check('P4 assemble (nearest) ok', asmN.ok, asmN.error ?? '');
  if (asmN.ok) {
    const chunksN = writeBakeV21Chunks(asmN.manifest, asmN.binary, 5);
    const playerN = createBakeV21StreamPlayer(asmN.manifest, memoryChunkSource(chunksN), { activity: asmN.activity });
    const e = 20;
    const s76 = await playerN.sampleAt(0.76); // p = 7.6 -> nearest frame 8, set at 7.6 = active
    check('P4 nearest p=7.6: data is frame 8 (nearest) but the set is evaluated at p -> active',
      sameElem(s76, rawFrame(8), e) && !isParkedAt(s76, e));
    const s84 = await playerN.sampleAt(0.84); // p = 8.4 -> nearest frame 8, set at 8.4 = inactive
    check('P4 nearest p=8.4: same data frame, set at p -> parked', parkedShape(s84, e));
  }
}

/* ---- P5: sampleAt, hermite — same rule on the hermite path ---- */
{
  const asmH = assembleWith({ interpolation: 'hermite' });
  check('P5 assemble (hermite) ok', asmH.ok, asmH.error ?? '');
  if (asmH.ok) {
    const chunksH = writeBakeV21Chunks(asmH.manifest, asmH.binary, 5);
    const playerH = createBakeV21StreamPlayer(asmH.manifest, memoryChunkSource(chunksH), { activity: asmH.activity });
    const s35 = await playerH.sampleAt(0.35);
    check('P5 hermite p=3.5: [3,8) element is supplied (not parked)', !isParkedAt(s35, 20));
    const s80 = await playerH.sampleAt(0.8);
    check('P5 hermite p=8.0 (= t1): parked', parkedShape(s80, 20));
  }
}

/* ---- P6: validCount fixture — the mask stops at the stored prefix ---- */
{
  const storedIntervals = Array.from({ length: 40 }, (_, e) => (e < 20 ? [[0, 12]] : [[2, 5]]));
  const asmV = assembleBakeV21({
    fps: FPS, texSize: TEX, frames: mkFrames(), validCount: 40,
    attributeDecls: DECLS, scalarKinds: { age: 'u16-normalized' }, provenance: PROV,
    activityIntervals: storedIntervals,
  });
  check('P6 assemble (validCount 40) ok', asmV.ok, asmV.error ?? '');
  if (asmV.ok) {
    const rawV = decodeBakeV21(asmV.manifest, asmV.binary);
    const chunksV = writeBakeV21Chunks(asmV.manifest, asmV.binary, 5);
    const playerV = createBakeV21StreamPlayer(asmV.manifest, memoryChunkSource(chunksV), { activity: asmV.activity });
    const f0 = await playerV.getFrame(0);
    check('P6 frame 0: stored [2,5) element is parked by the mask', parkedShape(f0, 25));
    let tailSame = true;
    for (let e = 40; e < COUNT; e++) {
      const rp = rawV.decoded.positions[0];
      if (f0.positions[e * 3] !== rp[e * 3] || f0.positions[e * 3 + 1] !== rp[e * 3 + 1] || f0.positions[e * 3 + 2] !== rp[e * 3 + 2]) tailSame = false;
    }
    check('P6 parked tail (index >= validCount) is byte-identical to the raw decode', tailSame);
    const f3 = await playerV.getFrame(3);
    check('P6 frame 3: stored [2,5) element active, equals raw', (() => {
      const rp = rawV.decoded.positions[3];
      return f3.positions[25 * 3] === rp[25 * 3] && f3.positions[25 * 3 + 1] === rp[25 * 3 + 1];
    })());
  }
}

/* ---- P7: no declaration — behaviour is exactly the pre-unit-2 one ---- */
{
  const asmPlain = assembleBakeV21({
    fps: FPS, texSize: TEX, frames: mkFrames(),
    attributeDecls: DECLS, scalarKinds: { age: 'u16-normalized' }, provenance: PROV,
  });
  check('P7 assemble (no activity) ok', asmPlain.ok, asmPlain.error ?? '');
  if (asmPlain.ok) {
    const chunksP = writeBakeV21Chunks(asmPlain.manifest, asmPlain.binary, 5);
    const playerP = createBakeV21StreamPlayer(asmPlain.manifest, memoryChunkSource(chunksP));
    const g1 = await playerP.getFrame(4);
    const g2 = await playerP.getFrame(4);
    check('P7 undeclared bake: getFrame returns the cached object itself (identity preserved)', g1 === g2);
    check('P7 undeclared bake: getFrame equals the raw decode byte-for-byte',
      bytesEq(g1.positions, rawFrame(4).positions) && bytesEq(g1.velocities, rawFrame(4).velocities));
    let threw = false;
    try { createBakeV21StreamPlayer(asmPlain.manifest, memoryChunkSource(chunksP), { activity }); } catch { threw = true; }
    check('P7 a spec supplied for an undeclared bake is refused', threw);
  }
}

/* ---- P8: the product store path presents masked frames ---- */
{
  clearBakeV21PlaybackCache();
  setBakeV21PlaybackCache(manifest, memoryChunkSource(chunks), 'unit2-test', activity);
  const started = await startBakeV21Playback({ frameIndex: 0 });
  check('P8 store: start ok', started.ok, started.error ?? '');
  const presented = resolveBakeV21PlaybackFrame();
  check('P8 store: a frame is presented', !!presented);
  if (presented) {
    const e = 20; // inactive at frame 0
    check('P8 store: inactive element presents parked (sentinel position, age 0)',
      presented.positionData[e * 4] === 0 && presented.positionData[e * 4 + 1] === -99999
      && presented.positionData[e * 4 + 2] === 0 && presented.positionData[e * 4 + 3] === 0);
    check('P8 store: inactive element orientation is the identity',
      presented.orientationData[e * 4] === 0 && presented.orientationData[e * 4 + 1] === 0
      && presented.orientationData[e * 4 + 2] === 0 && presented.orientationData[e * 4 + 3] === 1);
    const a = 0; // active at frame 0
    const rp = rawFrame(0);
    check('P8 store: active element presents its raw position and age',
      presented.positionData[a * 4] === rp.positions[a * 3]
      && presented.positionData[a * 4 + 1] === rp.positions[a * 3 + 1]
      && presented.positionData[a * 4 + 3] === rp.attrFrames[0][a]);
  }
  const prep = await prepareBakeV21PlaybackFrame(3);
  check('P8 store: prepare at a boundary frame ok', prep.ok, prep.error ?? '');
  stopBakeV21Playback();
  clearBakeV21PlaybackCache();
}

/* ---- P9: OPFS consumer wiring (fake OPFS handles, real store code) ---- */
{
  const files = new Map();
  const makeDir = (path) => ({
    getDirectoryHandle: async (name) => makeDir(`${path}/${name}`),
    getFileHandle: async (name) => {
      const p = `${path}/${name}`;
      return {
        getFile: async () => {
          if (!files.has(p)) { const e = new Error('not found'); e.name = 'NotFoundError'; throw e; }
          const bytes = files.get(p);
          return { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
        },
        createWritable: async () => {
          let buf = null;
          return {
            write: async (data) => { buf = data; },
            close: async () => { files.set(p, buf); },
            abort: async () => {},
          };
        },
      };
    },
    removeEntry: async (name) => { files.delete(`${path}/${name}`); },
    keys: async function* () {
      const prefix = `${path}/`;
      for (const k of files.keys()) {
        if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) yield k.slice(prefix.length);
      }
    },
  });
  const fakeRoot = makeDir('');
  const store = await openBakeV21OpfsStore('unit2-activity', fakeRoot);
  const activityBytes = writeBakeV21ActivityChunk(manifest, activity);
  const plan = {
    chunks: new Map(chunks.map((bytes, i) => [i, bytes])),
    committedFrames: NFRAMES, chunkCount: chunks.length, framesPerChunk: 5,
    v21Manifest: manifest, activity: activityBytes,
  };
  const sealed = await commitBakeV21Generation(store, plan);
  check('P9 commit with activity seals its sha256', typeof sealed.activitySha256 === 'string' && sealed.activitySha256.length === 64);
  const recovery = await recoverBakeV21(store);
  check('P9 recovery adopts the generation', !!recovery.adopted);
  const specBack = await readBakeV21OpfsActivity(store, recovery.adopted);
  check('P9 adopted activity reads back identical to the fixture spec',
    !!specBack && eq(specBack.intervals, activity.intervals) && specBack.intervalCount === activity.intervalCount);

  // Crash window: new activity bytes under the OLD adopted generation.
  const shifted = Array.from({ length: COUNT }, (_, e) => {
    if (e < 16) return [[0, 12]];
    if (e < 32) return [[4, 9]];
    if (e < 48) return [[1, 4], [7, 11]];
    return [];
  });
  const shiftedAsm = assembleWith({});
  const tamperedBytes = writeBakeV21ActivityChunk(manifest, { intervals: shifted, intervalCount: activity.intervalCount });
  check('P9 tamper fixture has the same counts (the seal is what catches it)',
    tamperedBytes.length === activityBytes.length && shiftedAsm.ok);
  await store.writeActivity(tamperedBytes);
  let threw = false;
  try { await readBakeV21OpfsActivity(store, recovery.adopted); } catch { threw = true; }
  check('P9 activity bytes that fail the sealed sha256 are refused', threw);
  await store.writeActivity(activityBytes);
  const specAgain = await readBakeV21OpfsActivity(store, recovery.adopted);
  check('P9 restored activity bytes verify again', !!specAgain && specAgain.intervalCount === activity.intervalCount);

  await store.deleteActivity();
  threw = false;
  try { await readBakeV21OpfsActivity(store, recovery.adopted); } catch { threw = true; }
  check('P9 declared generation with the activity file missing is refused', threw);

  const store2 = await openBakeV21OpfsStore('unit2-activity-refusals', fakeRoot);
  threw = false;
  try {
    await commitBakeV21Generation(store2, {
      chunks: plan.chunks, committedFrames: NFRAMES, chunkCount: chunks.length,
      framesPerChunk: 5, v21Manifest: manifest,
    });
  } catch { threw = true; }
  check('P9 commit of a declared bake without activity bytes is refused', threw);
  threw = false;
  try {
    const plain = assembleBakeV21({
      fps: FPS, texSize: TEX, frames: mkFrames(),
      attributeDecls: DECLS, scalarKinds: { age: 'u16-normalized' }, provenance: PROV,
    });
    await commitBakeV21Generation(store2, {
      chunks: plan.chunks, committedFrames: NFRAMES, chunkCount: chunks.length,
      framesPerChunk: 5, v21Manifest: plain.manifest, activity: activityBytes,
    });
  } catch { threw = true; }
  check('P9 commit of activity bytes for an undeclared bake is refused', threw);
  const plainRecovery = await recoverBakeV21(store2);
  check('P9 refused commits leave no generation behind', plainRecovery.adopted === null);
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);

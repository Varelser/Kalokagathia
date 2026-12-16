// Candidate 34 event KEY wiring (#284, U2) tests:
// the event KEY plan reaches the v2.1 bake through the
// Capture-side entries only —
//   (a) StateCacheCaptureJobArgs.eventKeyFrames ->
//       runStateCacheCaptureJobV21 -> finishStateCacheCaptureV21
//       options -> assembleBakeV21, and
//   (b) declarations collected on the session during the
//       take via declareStateCacheCaptureEventKey, merged
//       by the v2.1 finish.
// Explicit specification with 'delta' must yield a
// codecVersion 2 bake whose declared frames are KEYs in
// both channels and whose manifest records the normalized
// eventKeys declaration; an omitted plan must yield
// exactly the pre-#284 bake; a plan named without 'delta'
// must be refused by the finish (never silently dropped).
// The driver is run through its own dependency seam
// (StateCacheCaptureDeps) and the session through its
// pure collector API, while the finish and the assembler
// run for real. The live GPU readback is NOT covered
// here — it is the real-machine gate's subject.
// Design: #282 (judgment-282 five points); U1 = #283.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.cand34eku2-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const bytesEqual = (a, b) => {
  const x = new Uint8Array(a); const y = new Uint8Array(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
};
const decl = (frame) => ({ frame, reason: 'correspondence-break' });

await build({
  stdin: {
    contents: `
      export * from './lib/gpgpuStateCacheCapture.ts';
      export * from './lib/gpgpuStateCacheV21.ts';
      export * from './lib/gpgpuStateCacheV21Delta.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  createStateCacheCaptureSession, pushStateCacheCaptureFrame,
  finishStateCacheCaptureV21, runStateCacheCaptureJobV21,
  buildStateCacheCaptureProvenance,
  parseBakeV21Manifest, decodeBakeV21,
  bakeV21DeltaSegmentByteLength, bakeV21DeltaSegmentIsKey,
  decodeBakeV21DeltaSegment,
} = lib;
const declareEventKey = lib.declareStateCacheCaptureEventKey;

const TEX = 8; const COUNT = TEX * TEX; const FRAMES = 65; const FPS = 30;
// Smooth bounded motion (the #283 shape): the delta
// coding has small real differences to encode, so only
// the periodic frames and the declared event frames are
// KEYs. Snapshots carry no posture and the sessions
// declare no attributes, so a stored frame is exactly
// position segment + velocity segment (the walk below).
const snapshot = (f) => {
  const positions = new Float32Array(COUNT * 4);
  const velocities = new Float32Array(COUNT * 4);
  const t = f / 60;
  for (let i = 0; i < COUNT; i++) {
    positions.set([
      6 * Math.sin(0.31 * t + i * 1.3),
      4 * Math.sin(0.23 * t + i * 0.7),
      6 * Math.cos(0.27 * t + i * 1.1),
      0,
    ], i * 4);
    velocities.set([
      1.9 * Math.cos(0.31 * t + i * 1.3),
      0.92 * Math.cos(0.23 * t + i * 0.7),
      -1.62 * Math.sin(0.27 * t + i * 1.1),
      0,
    ], i * 4);
  }
  return { texSize: TEX, positions, velocities };
};
const PROV = buildStateCacheCaptureProvenance({
  settingsSnapshot: { gpgpuSeed: 42 }, seed: 42, generatorVersion: 'cand34-eventkey-u2-test',
});

/** Walk a v2 binary whose frames carry no posture and no
 *  scalar channels: frame = position segment + velocity
 *  segment. Returns per-frame { posKey, velKey, posOff }. */
function walkFrames(manifest, binary) {
  const bytes = new Uint8Array(binary);
  const out = [];
  let off = 0;
  for (let f = 0; f < manifest.frameCount; f++) {
    const posOff = off;
    const posLen = bakeV21DeltaSegmentByteLength(bytes, off);
    const posKey = bakeV21DeltaSegmentIsKey(bytes, off);
    off += posLen;
    const velKey = bakeV21DeltaSegmentIsKey(bytes, off);
    const velLen = bakeV21DeltaSegmentByteLength(bytes, off);
    off += velLen;
    out.push({ posKey, velKey, posOff });
  }
  return { frames: out, end: off };
}
const keyFrames = (walk) => walk.frames
  .map((w, f) => (w.posKey && w.velKey ? f : -1)).filter((f) => f >= 0);

const makeDeps = () => {
  let next = 0;
  const provider = () => snapshot(next++);
  return {
    getProvider: () => provider,
    runSequence: async (job) => {
      if (job.onSceneReady) await job.onSceneReady();
      for (let i = 0; i < job.frames; i++) {
        await job.onSimFrame({ index: i });
      }
    },
  };
};
const runDriver = (extra) => runStateCacheCaptureJobV21(
  { fps: FPS, frames: FRAMES, provenance: PROV, attributeNames: [], ...extra },
  undefined,
  makeDeps(),
);
const takeSession = () => {
  const s = createStateCacheCaptureSession({ fps: FPS, attributeNames: [] });
  for (let f = 0; f < FRAMES; f++) {
    const pushed = pushStateCacheCaptureFrame(s, snapshot(f));
    if (!pushed.ok) throw new Error(pushed.error);
  }
  return s;
};

/* ===== driver bakes (delta family) ====================== */
const noPlanDelta = await runDriver({ frameCoding: 'delta' });
const evDelta = await runDriver({
  frameCoding: 'delta',
  eventKeyFrames: [decl(62), decl(37), decl(37)],
});
const emptyPlanDelta = await runDriver({ frameCoding: 'delta', eventKeyFrames: [] });

// ── 1. Driver, explicit plan: event KEYs come out ──
check('1a driver with delta + event plan ok', evDelta.ok, evDelta.error ?? '');
check('1b manifest is v2.1 with codecVersion 2',
  evDelta.ok && evDelta.manifest.formatVersion === '2.1'
  && evDelta.manifest.encoding.codecVersion === 2);
check('1c declaration normalized (ascending, duplicate folded)',
  evDelta.ok && JSON.stringify(evDelta.manifest.encoding.eventKeys)
  === JSON.stringify([decl(37), decl(62)]),
  evDelta.ok ? JSON.stringify(evDelta.manifest.encoding.eventKeys) : '');
let evWalk = null;
if (evDelta.ok) {
  evWalk = walkFrames(evDelta.manifest, evDelta.binary);
  check('1d walk consumes the whole binary', evWalk.end === evDelta.binary.byteLength,
    `${evWalk.end} vs ${evDelta.binary.byteLength}`);
  check('1e KEY frames are the union {0,37,60,62} in both channels',
    JSON.stringify(keyFrames(evWalk)) === '[0,37,60,62]',
    JSON.stringify(keyFrames(evWalk)));
}
const evDecoded = evDelta.ok ? decodeBakeV21(evDelta.manifest, evDelta.binary) : null;
const noDecoded = noPlanDelta.ok ? decodeBakeV21(noPlanDelta.manifest, noPlanDelta.binary) : null;
let decodeSame = !!evDecoded?.ok && !!noDecoded?.ok;
if (decodeSame) {
  outer: for (let f = 0; f < FRAMES; f++) {
    for (let i = 0; i < COUNT * 3; i++) {
      if (!Object.is(evDecoded.decoded.positions[f][i], noDecoded.decoded.positions[f][i])
        || !Object.is(evDecoded.decoded.velocities[f][i], noDecoded.decoded.velocities[f][i])) {
        decodeSame = false; break outer;
      }
    }
  }
}
check('1f event bake decodes to exactly the plan-less frames', decodeSame);
const evParsed = evDelta.ok ? parseBakeV21Manifest(JSON.stringify(evDelta.manifest)) : null;
check('1g manifest parses as v21 with the declaration intact',
  evParsed?.kind === 'v21'
  && JSON.stringify(evParsed.manifest.encoding.eventKeys) === JSON.stringify([decl(37), decl(62)]));

// ── 2. Driver, omitted plan: exactly the pre-#284 delta bake ──
check('2a driver with delta and no plan ok', noPlanDelta.ok, noPlanDelta.error ?? '');
check('2b manifest has no eventKeys field',
  noPlanDelta.ok && noPlanDelta.manifest.encoding.eventKeys === undefined);
if (noPlanDelta.ok) {
  const w = walkFrames(noPlanDelta.manifest, noPlanDelta.binary);
  check('2c KEY frames are exactly the periodic {0,60}',
    JSON.stringify(keyFrames(w)) === '[0,60]', JSON.stringify(keyFrames(w)));
}
check('2d event-plan binary differs from the plan-less binary (the plan is real)',
  evDelta.ok && noPlanDelta.ok && !bytesEqual(evDelta.binary, noPlanDelta.binary));

// ── 3. Driver, explicit empty plan: a confirmed empty declaration ──
check('3a driver with delta + empty plan ok', emptyPlanDelta.ok, emptyPlanDelta.error ?? '');
check('3b manifest records eventKeys: []',
  emptyPlanDelta.ok && Array.isArray(emptyPlanDelta.manifest.encoding.eventKeys)
  && emptyPlanDelta.manifest.encoding.eventKeys.length === 0);
check('3c empty-plan binary is bit-identical to the plan-less binary',
  emptyPlanDelta.ok && noPlanDelta.ok && bytesEqual(emptyPlanDelta.binary, noPlanDelta.binary));

// ── 4. A plan without 'delta' is refused, never dropped ──
const noCoding = await runDriver({ eventKeyFrames: [decl(37)] });
check('4a plan without frameCoding is refused', noCoding.ok === false,
  noCoding.ok ? 'unexpectedly ok' : '');
check('4b refusal names the event plan',
  noCoding.ok === false && noCoding.error.includes('eventKeyFrames'),
  noCoding.ok ? '' : noCoding.error);
const absCoding = await runDriver({ frameCoding: 'absolute', eventKeyFrames: [decl(37)] });
check('4c plan with frameCoding absolute is refused', absCoding.ok === false,
  absCoding.ok ? 'unexpectedly ok' : '');
const outOfRange = await runDriver({ frameCoding: 'delta', eventKeyFrames: [decl(FRAMES)] });
check('4d out-of-range event frame is refused', outOfRange.ok === false,
  outOfRange.ok ? 'unexpectedly ok' : '');

// ── 5. Omission identity at the finish and driver levels ──
const finPlain = finishStateCacheCaptureV21(takeSession(), PROV);
check('5a finish without options is codecVersion 1',
  finPlain.ok && finPlain.manifest.encoding.codecVersion === 1, finPlain.error ?? '');
const finAbs = finishStateCacheCaptureV21(takeSession(), PROV, { frameCoding: 'absolute' });
check('5b finish explicit absolute is byte-identical to no options',
  finAbs.ok && finPlain.ok
  && JSON.stringify(finAbs.manifest) === JSON.stringify(finPlain.manifest)
  && bytesEqual(finAbs.binary, finPlain.binary));
const finDeltaNoPlan = finishStateCacheCaptureV21(takeSession(), PROV, { frameCoding: 'delta' });
check('5c finish delta without a plan has no eventKeys field',
  finDeltaNoPlan.ok && finDeltaNoPlan.manifest.encoding.eventKeys === undefined,
  finDeltaNoPlan.error ?? '');
const drvOmitted = await runDriver({});
const drvAbs = await runDriver({ frameCoding: 'absolute' });
check('5d driver omission is codecVersion 1, byte-identical to explicit absolute',
  drvOmitted.ok && drvAbs.ok
  && drvOmitted.manifest.encoding.codecVersion === 1
  && JSON.stringify(drvOmitted.manifest) === JSON.stringify(drvAbs.manifest)
  && bytesEqual(drvOmitted.binary, drvAbs.binary));

// ── 6. Session intake: declarations collected during the take ──
check('6a declare export exists', typeof declareEventKey === 'function');
if (typeof declareEventKey === 'function') {
  const sDecl = takeSession();
  const d1 = declareEventKey(sDecl, 37);
  check('6b declaration is recorded on the session',
    d1.ok && JSON.stringify(sDecl.eventKeyFrames) === JSON.stringify([decl(37)]),
    d1.ok ? JSON.stringify(sDecl.eventKeyFrames) : d1.error);
  const dBad = declareEventKey(sDecl, -1);
  const dBad2 = declareEventKey(sDecl, 2.5);
  check('6c negative / non-integer frames are refused and not recorded',
    dBad.ok === false && dBad2.ok === false && sDecl.eventKeyFrames.length === 1);
  const finDecl = finishStateCacheCaptureV21(sDecl, PROV, { frameCoding: 'delta' });
  check('6d declared frame reaches the bake (declaration + KEY union)',
    finDecl.ok && JSON.stringify(finDecl.manifest.encoding.eventKeys)
    === JSON.stringify([decl(37)])
    && JSON.stringify(keyFrames(walkFrames(finDecl.manifest, finDecl.binary))) === '[0,37,60]',
    finDecl.ok ? JSON.stringify(finDecl.manifest.encoding.eventKeys) : finDecl.error);
  // Cold decode at the declared KEY (design's two-way
  // check): starting at frame 37 with no previous words
  // reproduces the frame's absolute words exactly.
  if (finDecl.ok && finPlain.ok) {
    const stored = finPlain.manifest.validCount ?? finPlain.manifest.count;
    const bpp = finPlain.manifest.encoding.bytesPerParticle;
    const view = new DataView(finPlain.binary);
    const wordsAt = (f, channelOff) => {
      const w = new Uint16Array(stored * 3);
      const off = f * bpp * stored + channelOff;
      for (let i = 0; i < stored * 3; i++) w[i] = view.getUint16(off + i * 2, true);
      return w;
    };
    const w37 = walkFrames(finDecl.manifest, finDecl.binary).frames[37];
    const bytes = new Uint8Array(finDecl.binary);
    const coldPos = decodeBakeV21DeltaSegment(bytes, w37.posOff, stored * 3, null);
    let posSame = coldPos.ok && coldPos.keyframe === true;
    if (posSame) {
      const ref = wordsAt(37, 0);
      posSame = coldPos.words.length === ref.length
        && [...ref].every((v, i) => coldPos.words[i] === v);
    }
    check('6e cold position decode at the declared frame 37 is a KEY, words exact', posSame,
      coldPos.ok ? '' : coldPos.error);
    const velOff = w37.posOff + bakeV21DeltaSegmentByteLength(bytes, w37.posOff);
    const coldVel = decodeBakeV21DeltaSegment(bytes, velOff, stored * 3, null);
    let velSame = coldVel.ok && coldVel.keyframe === true;
    if (velSame) {
      const ref = wordsAt(37, stored * 6);
      velSame = coldVel.words.length === ref.length
        && [...ref].every((v, i) => coldVel.words[i] === v);
    }
    check('6f cold velocity decode at the declared frame 37 is a KEY, words exact', velSame,
      coldVel.ok ? '' : coldVel.error);
  } else {
    check('6e cold position decode at the declared frame 37 is a KEY, words exact', false, 'finish failed');
    check('6f cold velocity decode at the declared frame 37 is a KEY, words exact', false, 'finish failed');
  }
  const sMerge = takeSession();
  declareEventKey(sMerge, 37);
  const finMerge = finishStateCacheCaptureV21(sMerge, PROV, {
    frameCoding: 'delta', eventKeyFrames: [decl(62)],
  });
  check('6g session declarations merge with the finish option plan',
    finMerge.ok && JSON.stringify(finMerge.manifest.encoding.eventKeys)
    === JSON.stringify([decl(37), decl(62)])
    && JSON.stringify(keyFrames(walkFrames(finMerge.manifest, finMerge.binary))) === '[0,37,60,62]',
    finMerge.ok ? JSON.stringify(finMerge.manifest.encoding.eventKeys) : finMerge.error);
  const sDeclOnly = takeSession();
  declareEventKey(sDeclOnly, 37);
  const finDeclNoDelta = finishStateCacheCaptureV21(sDeclOnly, PROV);
  check('6h declarations without delta coding are refused, not dropped',
    finDeclNoDelta.ok === false, finDeclNoDelta.ok ? 'unexpectedly ok' : '');
} else {
  for (const n of ['6b', '6c', '6d', '6e', '6f', '6g', '6h']) {
    check(`${n} session intake`, false, 'declareStateCacheCaptureEventKey export missing');
  }
}

// ── 7. The plan composes with deriveActivity ──
const both = await runStateCacheCaptureJobV21(
  { fps: FPS, frames: FRAMES, provenance: PROV, frameCoding: 'delta', deriveActivity: true, eventKeyFrames: [decl(37)] },
  undefined,
  makeDeps(),
);
check('7a driver with delta + deriveActivity + event plan ok', both.ok, both.error ?? '');
check('7b bake is codecVersion 2, carries activity and the declaration',
  both.ok && both.manifest.encoding.codecVersion === 2 && !!both.manifest.activity
  && JSON.stringify(both.manifest.encoding.eventKeys) === JSON.stringify([decl(37)]));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

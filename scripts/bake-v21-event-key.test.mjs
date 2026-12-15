// Bake v2.1 event KEY plan (#283, U1) tests:
// assembleBakeV21 accepts an explicit eventKeyFrames plan
// only with frameCoding 'delta', unions the declared
// frames with the periodic KEYs (without restarting the
// periodic schedule), records the normalized plan as the
// manifest encoding.eventKeys declaration, and leaves a
// plan-less bake byte-identical to the pre-#283 form.
//   A. Plan-less delta bake: KEY frames are exactly the
//      periodic set; no eventKeys field in the manifest.
//   B. Empty plan: binary bit-identical to plan-less;
//      manifest records eventKeys: [] (a confirmed empty
//      plan, distinct from an absent plan).
//   C. Event plan (unsorted, with a duplicate): manifest
//      declaration is normalized; KEY frames are the
//      union {periodic} + {events}; the periodic schedule
//      is NOT restarted by an event (frame 120 stays KEY,
//      121 does not become one).
//   D. Round-trip: the event bake decodes to exactly the
//      same frames as the plan-less bake, and a cold
//      decode starting AT an event KEY (no previous
//      words) reproduces that frame's words exactly
//      (the two-way check of the #282 design).
//   E. Refusals: plan with frameCoding omitted or
//      'absolute'; unknown reason; out-of-range and
//      non-integer frames.
//   F. Parser: a manifest carrying the declaration parses
//      as v21 with the declaration intact; tampered
//      declarations (descending order, declaration on a
//      codecVersion 1 manifest) are refused; an unknown
//      extra field inside encoding is ignored (the
//      measured pre-#283 parser attitude).
// Run: node scripts/bake-v21-event-key.test.mjs
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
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

const BUNDLE = join(ROOT, 'scripts', `.bakev21eventkey-bundle-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `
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
  assembleBakeV21, decodeBakeV21, parseBakeV21Manifest,
  bakeV21DeltaSegmentByteLength, bakeV21DeltaSegmentIsKey,
  decodeBakeV21DeltaSegment,
} = lib;
const PROV = { settingsHash: 'scene-hash-eventkey', seed: 7, generator: 'monosphere', generatorVersion: 'event-key-test' };

function makeSmoothFrames(texSize, frameCount, seed) {
  const rand = rng(seed);
  const count = texSize * texSize;
  const base = new Float32Array(count * 3);
  const phase = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    base[i * 3] = (rand() - 0.5) * 90;
    base[i * 3 + 1] = (rand() - 0.5) * 60;
    base[i * 3 + 2] = (rand() - 0.5) * 90;
    phase[i * 3] = rand() * Math.PI * 2;
    phase[i * 3 + 1] = rand() * Math.PI * 2;
    phase[i * 3 + 2] = rand() * Math.PI * 2;
  }
  const frames = [];
  for (let f = 0; f < frameCount; f++) {
    const t = f / 60;
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = base[i * 3] + 6 * Math.sin(0.31 * t + phase[i * 3]);
      positions[i * 3 + 1] = base[i * 3 + 1] + 4 * Math.sin(0.23 * t + phase[i * 3 + 1]);
      positions[i * 3 + 2] = base[i * 3 + 2] + 6 * Math.cos(0.27 * t + phase[i * 3 + 2]);
      velocities[i * 3] = 1.9 * Math.cos(0.31 * t + phase[i * 3]) + 2.5;
      velocities[i * 3 + 1] = 0.92 * Math.cos(0.23 * t + phase[i * 3 + 1]) + 1.4;
      velocities[i * 3 + 2] = -1.62 * Math.sin(0.27 * t + phase[i * 3 + 2]) - 2.2;
    }
    frames.push({ positions, velocities });
  }
  return frames;
}

/** Walk a v2 binary with no orientation / no scalars:
 *  frame = position segment + velocity segment. Returns
 *  per-frame { posKey, velKey, posOff }. */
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

const TEX = 8; const FRAMES = 130; const COUNT = TEX * TEX;
const frames = makeSmoothFrames(TEX, FRAMES, 55);
const baseArgs = {
  fps: 60, texSize: TEX, frames, ordering: 'id_preserved', provenance: PROV,
};

/* ============ A. plan-less delta bake ==================== */
const noPlan = assembleBakeV21({ ...baseArgs, frameCoding: 'delta' });
check('A: plan-less delta assemble succeeds', noPlan.ok, noPlan.ok ? '' : noPlan.error);
let noPlanWalk = null;
if (noPlan.ok) {
  check('A: manifest has no eventKeys field', noPlan.manifest.encoding.eventKeys === undefined);
  noPlanWalk = walkFrames(noPlan.manifest, noPlan.binary);
  check('A: walk consumes the whole binary', noPlanWalk.end === noPlan.binary.byteLength,
    `${noPlanWalk.end} vs ${noPlan.binary.byteLength}`);
  const posKeys = noPlanWalk.frames.map((w, f) => (w.posKey ? f : -1)).filter((f) => f >= 0);
  const velKeys = noPlanWalk.frames.map((w, f) => (w.velKey ? f : -1)).filter((f) => f >= 0);
  check('A: position KEY frames are exactly {0,60,120}',
    JSON.stringify(posKeys) === '[0,60,120]', JSON.stringify(posKeys));
  check('A: velocity KEY frames are exactly {0,60,120}',
    JSON.stringify(velKeys) === '[0,60,120]', JSON.stringify(velKeys));
}

/* ============ B. empty plan ============================== */
const emptyPlan = assembleBakeV21({ ...baseArgs, frameCoding: 'delta', eventKeyFrames: [] });
check('B: empty-plan assemble succeeds', emptyPlan.ok, emptyPlan.ok ? '' : emptyPlan.error);
if (emptyPlan.ok && noPlan.ok) {
  check('B: manifest records eventKeys: []',
    Array.isArray(emptyPlan.manifest.encoding.eventKeys)
    && emptyPlan.manifest.encoding.eventKeys.length === 0);
  const a = new Uint8Array(noPlan.binary); const b = new Uint8Array(emptyPlan.binary);
  let same = a.length === b.length;
  if (same) for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { same = false; break; }
  check('B: binary is bit-identical to the plan-less bake', same);
}

/* ============ C. event plan ============================== */
const plan = [
  { frame: 61, reason: 'correspondence-break' },
  { frame: 37, reason: 'correspondence-break' },
  { frame: 37, reason: 'correspondence-break' },
];
const ev = assembleBakeV21({ ...baseArgs, frameCoding: 'delta', eventKeyFrames: plan });
check('C: event-plan assemble succeeds', ev.ok, ev.ok ? '' : ev.error);
let evWalk = null;
if (ev.ok) {
  check('C: declaration normalized (ascending, duplicate folded)',
    JSON.stringify(ev.manifest.encoding.eventKeys)
    === JSON.stringify([
      { frame: 37, reason: 'correspondence-break' },
      { frame: 61, reason: 'correspondence-break' },
    ]), JSON.stringify(ev.manifest.encoding.eventKeys));
  evWalk = walkFrames(ev.manifest, ev.binary);
  const posKeys = evWalk.frames.map((w, f) => (w.posKey ? f : -1)).filter((f) => f >= 0);
  const velKeys = evWalk.frames.map((w, f) => (w.velKey ? f : -1)).filter((f) => f >= 0);
  check('C: position KEY frames are the union {0,37,60,61,120}',
    JSON.stringify(posKeys) === '[0,37,60,61,120]', JSON.stringify(posKeys));
  check('C: velocity KEY frames are the union {0,37,60,61,120}',
    JSON.stringify(velKeys) === '[0,37,60,61,120]', JSON.stringify(velKeys));
  check('C: periodic schedule not restarted (121 is not a KEY)',
    evWalk.frames[121].posKey === false && evWalk.frames[120].posKey === true);
}

/* ============ D. round-trip + cold decode ================ */
if (ev.ok && noPlan.ok) {
  const dEv = decodeBakeV21(ev.manifest, ev.binary);
  const dNo = decodeBakeV21(noPlan.manifest, noPlan.binary);
  check('D: both bakes decode', dEv.ok && dNo.ok, (dEv.ok ? '' : dEv.error) + (dNo.ok ? '' : dNo.error));
  if (dEv.ok && dNo.ok) {
    let same = true;
    for (let f = 0; f < FRAMES && same; f++) {
      for (let i = 0; i < COUNT * 3; i++) {
        if (!Object.is(dEv.decoded.positions[f][i], dNo.decoded.positions[f][i])
          || !Object.is(dEv.decoded.velocities[f][i], dNo.decoded.velocities[f][i])) { same = false; break; }
      }
    }
    check('D: event bake decodes to exactly the plan-less frames', same);
  }
  // Cold decode at the event KEY frame 37: no previous words.
  const abs = assembleBakeV21({ ...baseArgs });
  check('D: absolute reference bake assembles', abs.ok, abs.ok ? '' : abs.error);
  if (abs.ok && evWalk) {
    const stored = abs.manifest.validCount ?? abs.manifest.count;
    const bpp = abs.manifest.encoding.bytesPerParticle;
    const view = new DataView(abs.binary);
    const wordsAt = (f, channelOff) => {
      const w = new Uint16Array(stored * 3);
      const off = f * bpp * stored + channelOff;
      for (let i = 0; i < stored * 3; i++) w[i] = view.getUint16(off + i * 2, true);
      return w;
    };
    const bytes = new Uint8Array(ev.binary);
    const posOff = evWalk.frames[37].posOff;
    const coldPos = decodeBakeV21DeltaSegment(bytes, posOff, stored * 3, null);
    check('D: cold position decode at frame 37 is a KEY and succeeds',
      coldPos.ok && coldPos.keyframe === true, coldPos.ok ? '' : coldPos.error);
    if (coldPos.ok) {
      const ref = wordsAt(37, 0);
      let same = coldPos.words.length === ref.length;
      if (same) for (let i = 0; i < ref.length; i++) if (coldPos.words[i] !== ref[i]) { same = false; break; }
      check('D: cold position words equal the absolute bake words', same);
    }
    const velOff = posOff + bakeV21DeltaSegmentByteLength(bytes, posOff);
    const coldVel = decodeBakeV21DeltaSegment(bytes, velOff, stored * 3, null);
    check('D: cold velocity decode at frame 37 is a KEY and succeeds',
      coldVel.ok && coldVel.keyframe === true, coldVel.ok ? '' : coldVel.error);
    if (coldVel.ok) {
      const ref = wordsAt(37, stored * 6);
      let same = coldVel.words.length === ref.length;
      if (same) for (let i = 0; i < ref.length; i++) if (coldVel.words[i] !== ref[i]) { same = false; break; }
      check('D: cold velocity words equal the absolute bake words', same);
    }
  }
}

/* ============ E. refusals ================================ */
const refuse = (name, args) => {
  const r = assembleBakeV21(args);
  check(`E: ${name}`, r.ok === false, r.ok ? 'unexpectedly ok' : '');
};
refuse('plan without frameCoding is refused', { ...baseArgs, eventKeyFrames: plan });
refuse('plan with frameCoding absolute is refused', { ...baseArgs, frameCoding: 'absolute', eventKeyFrames: plan });
refuse('unknown reason is refused', {
  ...baseArgs, frameCoding: 'delta',
  eventKeyFrames: [{ frame: 5, reason: 'periodic' }],
});
refuse('out-of-range frame is refused', {
  ...baseArgs, frameCoding: 'delta',
  eventKeyFrames: [{ frame: FRAMES, reason: 'correspondence-break' }],
});
refuse('negative frame is refused', {
  ...baseArgs, frameCoding: 'delta',
  eventKeyFrames: [{ frame: -1, reason: 'correspondence-break' }],
});
refuse('non-integer frame is refused', {
  ...baseArgs, frameCoding: 'delta',
  eventKeyFrames: [{ frame: 3.5, reason: 'correspondence-break' }],
});

/* ============ F. parser ================================== */
if (ev.ok) {
  const parsed = parseBakeV21Manifest(JSON.stringify(ev.manifest));
  check('F: event manifest parses as v21', parsed.kind === 'v21', parsed.kind);
  if (parsed.kind === 'v21') {
    check('F: declaration survives the parse',
      JSON.stringify(parsed.manifest.encoding.eventKeys)
      === JSON.stringify(ev.manifest.encoding.eventKeys));
  }
  const descending = JSON.parse(JSON.stringify(ev.manifest));
  descending.encoding.eventKeys = [
    { frame: 61, reason: 'correspondence-break' },
    { frame: 37, reason: 'correspondence-break' },
  ];
  check('F: descending declaration is refused',
    parseBakeV21Manifest(JSON.stringify(descending)).kind === 'error');
  const onV1 = JSON.parse(JSON.stringify(ev.manifest));
  onV1.encoding.codecVersion = 1;
  check('F: declaration on a codecVersion 1 manifest is refused',
    parseBakeV21Manifest(JSON.stringify(onV1)).kind === 'error');
  const badReason = JSON.parse(JSON.stringify(ev.manifest));
  badReason.encoding.eventKeys = [{ frame: 37, reason: 'other' }];
  check('F: unknown reason in declaration is refused',
    parseBakeV21Manifest(JSON.stringify(badReason)).kind === 'error');
}
if (noPlan.ok) {
  const withUnknown = JSON.parse(JSON.stringify(noPlan.manifest));
  withUnknown.encoding.futureField = { anything: 1 };
  check('F: unknown extra field inside encoding is ignored (measured parser attitude)',
    parseBakeV21Manifest(JSON.stringify(withUnknown)).kind === 'v21');
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

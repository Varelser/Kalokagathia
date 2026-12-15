// BK-RF-FIX — the liquid q channel of the v1 state cache
// (lib/gpgpuStateCache.ts), its capture collection
// (lib/gpgpuStateCacheCapture.ts), the initial-data lane
// (lib/gpgpuInitialData.ts) and the v1 apply driver
// (lib/gpgpuInitialState.ts).
//
// The defect (triage:
// kalokagathia-pro/REALFLOW_RESUME_DIVERGENCE_TRIAGE_RECORD.md):
// the DFSPH liquid solver's only frame-crossing state — the
// parked q pair (stateB.y = q_den, stateB.z = q_div) — was
// carried neither by the v1 state-cache format nor by its
// apply path, so a resume re-solved from q = 0 and diverged
// from the uninterrupted run at the first step. The fix
// carries q as an optional, whole-or-absent channel end to
// end. Pinned here:
// - format: assembly declares the channel, encode -> decode
//   is bit-exact INCLUDING q, the frame hash covers q while
//   the channel is present, a partial / mis-sized channel
//   refuses, an unknown encoding refuses, a corrupted q tail
//   fails the hash check;
// - backward compatibility: a cache without the channel
//   assembles / encodes / decodes byte-identically to the
//   pre-channel format, a serialized manifest WITHOUT the
//   liquidQ field (every cache written before the channel
//   existed) still parses, and applying such a cache hands
//   the applier NO liquidQData (the solver restarts from
//   q = 0, the pre-existing behaviour);
// - builder + driver: the q lane rides into the initial
//   data bit-exactly and detached, a mis-sized lane refuses
//   the conversion, a manifest that declares the channel
//   but carries no data refuses the apply (the applier is
//   never called), and the applied-state record carries the
//   lane into a re-apply (the capture job's carry-over);
// - session: snapshots carrying q on every frame finish
//   into a q-carrying v1 cache, snapshots without it finish
//   into a channel-less cache, a channel vanishing mid-take
//   refuses the push, a mis-sized snapshot q refuses.
// NOT covered here (real-machine gate): the live provider's
// stateB readback and the live applier's injection into a
// real liquid pass, and the determinism gate "a liquid sim
// resumed from frame N matches the uninterrupted sim".
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'stage3-liquid-q-resume-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { assembleStateCache, parseStateCacheManifest, serializeStateCacheManifest, encodeStateCacheFrames, decodeStateCacheFrames, hashStateCacheFrame, stateCacheFrameFloatCount, STATE_CACHE_LIQUID_Q_ENCODING } from './lib/gpgpuStateCache.ts';
      export { buildGpgpuInitialDataFromStateFrame } from './lib/gpgpuInitialData.ts';
      export { applyStateCacheFrameAsInitialState, reapplyLastAppliedInitialState, clearLastAppliedInitialState } from './lib/gpgpuInitialState.ts';
      export { createStateCacheCaptureSession, pushStateCacheCaptureFrame, finishStateCacheCapture } from './lib/gpgpuStateCacheCapture.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  assembleStateCache, parseStateCacheManifest, serializeStateCacheManifest,
  encodeStateCacheFrames, decodeStateCacheFrames, hashStateCacheFrame,
  stateCacheFrameFloatCount, STATE_CACHE_LIQUID_Q_ENCODING,
  buildGpgpuInitialDataFromStateFrame,
  applyStateCacheFrameAsInitialState, reapplyLastAppliedInitialState,
  clearLastAppliedInitialState,
  createStateCacheCaptureSession, pushStateCacheCaptureFrame,
  finishStateCacheCapture,
} = lib;

const bits = (arr) => Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
const bitEqual = (a, b) => a && b && a.length === b.length && bits(a).equals(bits(b));

const TEX = 2;
const COUNT = TEX * TEX;
// Readback-shaped frames (count x 4): particle i of frame f
// at (i + f, i * 2, -i), age (w) = i + f * 10, velocity
// (f, -1, i * 0.5). Parked q for frame f: q_den = 0.25 * (i + 1)
// + f, q_div = -0.5 * i + f * 2, interleaved.
const frameInput = (f) => {
  const positions = new Float32Array(COUNT * 4);
  const velocities = new Float32Array(COUNT * 4);
  for (let i = 0; i < COUNT; i++) {
    positions.set([i + f, i * 2, -i, i + f * 10], i * 4);
    velocities.set([f, -1, i * 0.5, 0], i * 4);
  }
  return { positions, velocities, attributes: { age: new Float32Array(COUNT).map((_, i) => i + f * 10) } };
};
const qFrame = (f) => {
  const q = new Float32Array(COUNT * 2);
  for (let i = 0; i < COUNT; i++) {
    q[i * 2] = 0.25 * (i + 1) + f;
    q[i * 2 + 1] = -0.5 * i + f * 2;
  }
  return q;
};
const FRAMES = [0, 1, 2].map(frameInput);
const QS = [0, 1, 2].map(qFrame);

// ── 1. Format: assembly with the channel ────────────────────
const withQ = assembleStateCache({
  fps: 60, texSize: TEX, frames: FRAMES, attributeNames: ['age'], liquidQ: QS,
});
check('1 assemble with liquidQ ok', withQ.ok === true, withQ.error ?? '');
if (withQ.ok) {
  const { cache } = withQ;
  check('1 manifest declares the channel',
    cache.manifest.liquidQ?.encoding === STATE_CACHE_LIQUID_Q_ENCODING);
  check('1 data carries the channel bit-exactly',
    cache.liquidQ !== null && cache.liquidQ.every((q, f) => bitEqual(q, QS[f])));
  check('1 frame hash covers q',
    cache.manifest.frameHashes[0] === hashStateCacheFrame(cache.positions[0], cache.velocities[0], QS[0])
    && cache.manifest.frameHashes[0] !== hashStateCacheFrame(cache.positions[0], cache.velocities[0]));
  check('1 frame float count includes the channel',
    stateCacheFrameFloatCount(cache.manifest) === COUNT * (6 + 1 + 2));

  // ── 2. Encode -> decode round trip ──
  const parsed = parseStateCacheManifest(serializeStateCacheManifest(cache));
  check('2 manifest round trip keeps the declaration',
    !('error' in parsed) && parsed.manifest.liquidQ?.encoding === STATE_CACHE_LIQUID_Q_ENCODING);
  const decoded = decodeStateCacheFrames(parsed.manifest, encodeStateCacheFrames(cache));
  check('2 decode round trip ok', decoded.ok === true, decoded.error ?? '');
  if (decoded.ok) {
    check('2 q bit-identical after round trip',
      decoded.cache.liquidQ !== null && decoded.cache.liquidQ.every((q, f) => bitEqual(q, QS[f])));
    check('2 positions bit-identical after round trip',
      decoded.cache.positions.every((p, f) => bitEqual(p, cache.positions[f])));
  }
  // A corrupted q tail byte fails the frame hash.
  const corrupted = new Uint8Array(encodeStateCacheFrames(cache).slice(0));
  corrupted[corrupted.length - 1] ^= 0xff;
  const badDecode = decodeStateCacheFrames(parsed.manifest, corrupted.buffer);
  check('2 corrupted q tail refused by hash', badDecode.ok === false);
}

// ── 3. Format: backward compatibility (no channel) ──────────
const noQ = assembleStateCache({
  fps: 60, texSize: TEX, frames: FRAMES, attributeNames: ['age'],
});
check('3 assemble without liquidQ ok', noQ.ok === true, noQ.error ?? '');
if (noQ.ok) {
  const { cache } = noQ;
  check('3 manifest declares no channel', cache.manifest.liquidQ === null);
  check('3 data carries no channel', cache.liquidQ === null);
  check('3 frame float count is the legacy count',
    stateCacheFrameFloatCount(cache.manifest) === COUNT * (6 + 1));
  check('3 frame hash is the legacy hash',
    cache.manifest.frameHashes[0] === hashStateCacheFrame(cache.positions[0], cache.velocities[0]));
  const decoded = decodeStateCacheFrames(cache.manifest, encodeStateCacheFrames(cache));
  check('3 legacy round trip ok', decoded.ok === true && decoded.cache.liquidQ === null);
  // Every cache written before the channel existed has NO
  // liquidQ field in its serialized manifest at all.
  const legacyManifest = JSON.parse(serializeStateCacheManifest(cache));
  delete legacyManifest.liquidQ;
  const parsedLegacy = parseStateCacheManifest(JSON.stringify(legacyManifest));
  check('3 manifest without the field still parses',
    !('error' in parsedLegacy) && parsedLegacy.manifest.liquidQ === null);
  const decodedLegacy = !('error' in parsedLegacy)
    ? decodeStateCacheFrames(parsedLegacy.manifest, encodeStateCacheFrames(cache))
    : { ok: false };
  check('3 legacy manifest decodes the legacy binary', decodedLegacy.ok === true);
}

// ── 4. Format: channel refusal discipline ───────────────────
{
  const partial = assembleStateCache({
    fps: 60, texSize: TEX, frames: FRAMES, attributeNames: ['age'], liquidQ: [QS[0]],
  });
  check('4 partial channel refused', partial.ok === false);
  const misSized = assembleStateCache({
    fps: 60, texSize: TEX, frames: FRAMES, attributeNames: ['age'],
    liquidQ: [QS[0], new Float32Array(COUNT), QS[2]],
  });
  check('4 mis-sized q frame refused', misSized.ok === false);
  const badManifest = JSON.parse(serializeStateCacheManifest(withQ.ok ? withQ.cache : noQ.cache));
  badManifest.liquidQ = { encoding: 'float64x9' };
  const parsedBad = parseStateCacheManifest(JSON.stringify(badManifest));
  check('4 unknown encoding refused', 'error' in parsedBad);
}

// ── 5. Builder: the initial-data lane ───────────────────────
{
  const pos3 = new Float32Array(COUNT * 3).map((_, i) => i * 1.5);
  const vel3 = new Float32Array(COUNT * 3).map((_, i) => -i);
  const ages = new Float32Array(COUNT).map((_, i) => i + 0.5);
  const built = buildGpgpuInitialDataFromStateFrame({
    count: COUNT, positions: pos3, velocities: vel3, ages, liquidQ: QS[1],
  });
  check('5 builder carries the lane bit-exactly',
    built !== null && bitEqual(built.liquidQData, QS[1]));
  check('5 builder lane is a detached copy',
    built !== null && built.liquidQData !== QS[1]);
  const misSized = buildGpgpuInitialDataFromStateFrame({
    count: COUNT, positions: pos3, velocities: vel3, ages, liquidQ: new Float32Array(COUNT),
  });
  check('5 mis-sized lane refuses the conversion', misSized === null);
  const plain = buildGpgpuInitialDataFromStateFrame({
    count: COUNT, positions: pos3, velocities: vel3, ages,
  });
  check('5 no lane without the channel',
    plain !== null && plain.liquidQData === undefined);
}

// ── 6. Driver: apply + carry-over record ────────────────────
{
  clearLastAppliedInitialState();
  let received = null;
  const stubApplier = (request) => { received = request; return { ok: true }; };
  const applied = applyStateCacheFrameAsInitialState({
    cache: withQ.cache, frameIndex: 1, applier: stubApplier,
  });
  check('6 apply with channel ok', applied.ok === true, applied.error ?? '');
  check('6 applier received the frame q bit-exactly',
    received !== null && bitEqual(received.initialData.liquidQData, QS[1]));
  // The applied-state record carries the lane into a
  // re-apply (the deterministic capture job's carry-over).
  let reReceived = null;
  const reapplied = reapplyLastAppliedInitialState((request) => { reReceived = request; return { ok: true }; });
  check('6 re-apply carries the lane',
    reapplied.ok === true && reReceived !== null && bitEqual(reReceived.initialData.liquidQData, QS[1]));

  received = null;
  const appliedLegacy = applyStateCacheFrameAsInitialState({
    cache: noQ.cache, frameIndex: 0, applier: stubApplier,
  });
  check('6 apply without channel ok (legacy path)',
    appliedLegacy.ok === true && received !== null && received.initialData.liquidQData === undefined);

  // A manifest that declares the channel but carries no
  // data refuses BEFORE the applier is consulted.
  received = null;
  const ghost = {
    manifest: { ...noQ.cache.manifest, liquidQ: { encoding: STATE_CACHE_LIQUID_Q_ENCODING } },
    positions: noQ.cache.positions,
    velocities: noQ.cache.velocities,
    attrFrames: noQ.cache.attrFrames,
    liquidQ: null,
  };
  const ghostApplied = applyStateCacheFrameAsInitialState({
    cache: ghost, frameIndex: 0, applier: stubApplier,
  });
  check('6 declared-but-missing channel refused, applier untouched',
    ghostApplied.ok === false && received === null);
  clearLastAppliedInitialState();
}

// ── 7. Session: capture collection ──────────────────────────
const snapshot = (f, withChannel = true) => {
  const { positions, velocities } = frameInput(f);
  return {
    texSize: TEX, positions, velocities,
    ...(withChannel ? { liquidQ: qFrame(f) } : {}),
  };
};
{
  const session = createStateCacheCaptureSession({ fps: 60 });
  let allOk = true;
  for (let f = 0; f < 3; f++) {
    if (!pushStateCacheCaptureFrame(session, snapshot(f)).ok) allOk = false;
  }
  check('7 pushes with q all ok', allOk);
  const finished = finishStateCacheCapture(session);
  check('7 finish carries the channel',
    finished.ok === true && finished.cache.liquidQ !== null
    && finished.cache.liquidQ.every((q, f) => bitEqual(q, QS[f])));
}
{
  const session = createStateCacheCaptureSession({ fps: 60 });
  for (let f = 0; f < 3; f++) pushStateCacheCaptureFrame(session, snapshot(f, false));
  const finished = finishStateCacheCapture(session);
  check('7 finish without q has no channel',
    finished.ok === true && finished.cache.liquidQ === null);
}
{
  const session = createStateCacheCaptureSession({ fps: 60 });
  pushStateCacheCaptureFrame(session, snapshot(0));
  const vanished = pushStateCacheCaptureFrame(session, snapshot(1, false));
  check('7 channel vanishing mid-take refused', vanished.ok === false);
  const session2 = createStateCacheCaptureSession({ fps: 60 });
  const misSized = pushStateCacheCaptureFrame(session2, {
    texSize: TEX, positions: frameInput(0).positions, velocities: frameInput(0).velocities,
    liquidQ: new Float32Array(COUNT),
  });
  check('7 mis-sized snapshot q refused', misSized.ok === false);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

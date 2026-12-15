// Candidate 34 wiring (#281 CAND34-FRAMECODING-WIRING) —
// the frameCoding choice reaches the v2.1 bake through the
// Capture-side entry only: StateCacheCaptureJobArgs ->
// runStateCacheCaptureJobV21 -> finishStateCacheCaptureV21
// options -> assembleBakeV21. Explicit 'delta' must yield
// a codecVersion 2 bake out of the product driver, and an
// omitted choice must yield codecVersion 1 exactly as
// before this wiring (the assembler's own default at
// gpgpuStateCacheV21.ts is untouched). The driver is run
// through its own dependency seam (StateCacheCaptureDeps):
// a scripted sequence driver + frame provider stand in for
// the deterministic render and the GPU readback channel,
// while the session collection, the finish and the
// assembler all run for real. The live GPU readback is NOT
// covered here — it is the real-machine gate's subject.
// Registration: showcase-stage1/plan-cand34-rejudgment-
// units1-2-registration-proposals-20261214.md (item 1).
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.cand34fcw-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-4) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
const arrNear = (a, b, eps = 1e-4) => a.length === b.length && [...a].every((v, i) => near(v, b[i], eps));
const bytesEqual = (a, b) => {
  const x = new Uint8Array(a); const y = new Uint8Array(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

await build({
  stdin: {
    contents: `
      export {
        createStateCacheCaptureSession, pushStateCacheCaptureFrame,
        finishStateCacheCaptureV21, runStateCacheCaptureJobV21,
        buildStateCacheCaptureProvenance,
      } from './lib/gpgpuStateCacheCapture.ts';
      export {
        parseBakeV21Manifest, decodeBakeV21,
      } from './lib/gpgpuStateCacheV21.ts';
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
} = lib;

const TEX = 2; const COUNT = TEX * TEX; const FRAMES = 5; const FPS = 30;
// Same curved trajectory as the bake wiring test: particle
// i of frame f at (i + 0.1 f^2, i*2 + f, -i), velocity the
// analytic derivative (0.2 f, 1, 0); age = i + f * 10 rides
// the position w lane. Frames genuinely move, so the delta
// coding has real frame-to-frame differences to encode.
const snapshot = (f) => {
  const positions = new Float32Array(COUNT * 4);
  const velocities = new Float32Array(COUNT * 4);
  const q = new Float32Array(COUNT * 4);
  for (let i = 0; i < COUNT; i++) {
    positions.set([i + 0.1 * f * f, i * 2 + f, -i, i + f * 10], i * 4);
    velocities.set([0.2 * f, 1, 0, 0], i * 4);
    const half = (f * 0.25 + i * 0.1) / 2;
    q.set([0, Math.sin(half), 0, Math.cos(half)], i * 4);
  }
  return { texSize: TEX, positions, velocities, orientations: q };
};
const expectedPositions = (f) => {
  const out = new Float32Array(COUNT * 3);
  for (let i = 0; i < COUNT; i++) out.set([i + 0.1 * f * f, i * 2 + f, -i], i * 3);
  return out;
};
const PROV = buildStateCacheCaptureProvenance({
  settingsSnapshot: { gpgpuSeed: 42 }, seed: 42, generatorVersion: 'cand34-wiring-test',
});

// The product driver's own seams: a sequence driver that
// steps the job exactly as the deterministic render manager
// does (scene-ready hook, then one sim-frame hook per
// frame), and a provider that serves the take's snapshots
// in order. Everything between (session collection, plan,
// finish, assembly) is the real product code.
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
  { fps: FPS, frames: FRAMES, provenance: PROV, ...extra },
  undefined,
  makeDeps(),
);
const takeSession = () => {
  const s = createStateCacheCaptureSession({ fps: FPS });
  for (let f = 0; f < FRAMES; f++) {
    const pushed = pushStateCacheCaptureFrame(s, snapshot(f));
    if (!pushed.ok) throw new Error(pushed.error);
  }
  return s;
};

// ── 1. Driver, explicit 'delta': codecVersion 2 comes out ──
const delta = await runDriver({ frameCoding: 'delta' });
check('1a driver with frameCoding delta ok', delta.ok, delta.error ?? '');
check('1b manifest is v2.1 with codecVersion 2',
  delta.ok && delta.manifest.formatVersion === '2.1'
  && delta.manifest.encoding.codecVersion === 2);
const deltaDecoded = delta.ok ? decodeBakeV21(delta.manifest, delta.binary) : null;
check('1c delta bake decodes back to the take (frame 3)',
  !!deltaDecoded?.ok && arrNear(deltaDecoded.decoded.positions[3], expectedPositions(3), 2e-3));
const deltaParsed = delta.ok ? parseBakeV21Manifest(JSON.stringify(delta.manifest)) : null;
check('1d manifest parses as v21 / codecVersion 2',
  deltaParsed?.kind === 'v21' && deltaParsed.manifest.encoding.codecVersion === 2);

// ── 2. Driver, omitted: codecVersion 1, exactly as before ──
const omitted = await runDriver({});
check('2a driver without frameCoding ok', omitted.ok, omitted.error ?? '');
check('2b manifest is codecVersion 1',
  omitted.ok && omitted.manifest.encoding.codecVersion === 1);
const omittedDecoded = omitted.ok ? decodeBakeV21(omitted.manifest, omitted.binary) : null;
check('2c absolute bake decodes back to the take (frame 3)',
  !!omittedDecoded?.ok && arrNear(omittedDecoded.decoded.positions[3], expectedPositions(3), 2e-3));
check('2d delta and absolute stored bytes differ (the choice is real)',
  delta.ok && omitted.ok && !bytesEqual(delta.binary, omitted.binary));

// ── 3. Driver, explicit 'absolute' == omitted, byte for byte ──
const explicitAbs = await runDriver({ frameCoding: 'absolute' });
check('3a driver with frameCoding absolute ok', explicitAbs.ok, explicitAbs.error ?? '');
check('3b explicit absolute is codecVersion 1',
  explicitAbs.ok && explicitAbs.manifest.encoding.codecVersion === 1);
check('3c explicit absolute is byte-identical to omitted',
  explicitAbs.ok && omitted.ok
  && JSON.stringify(explicitAbs.manifest) === JSON.stringify(omitted.manifest)
  && bytesEqual(explicitAbs.binary, omitted.binary));

// ── 4. Finish level: the options layer carries the choice ──
const finDelta = finishStateCacheCaptureV21(takeSession(), PROV, { frameCoding: 'delta' });
check('4a finish with frameCoding delta is codecVersion 2',
  finDelta.ok && finDelta.manifest.encoding.codecVersion === 2, finDelta.error ?? '');
const finPlain = finishStateCacheCaptureV21(takeSession(), PROV);
check('4b finish without options is codecVersion 1',
  finPlain.ok && finPlain.manifest.encoding.codecVersion === 1, finPlain.error ?? '');
const finAbs = finishStateCacheCaptureV21(takeSession(), PROV, { frameCoding: 'absolute' });
check('4c finish explicit absolute is byte-identical to no options',
  finAbs.ok && finPlain.ok
  && JSON.stringify(finAbs.manifest) === JSON.stringify(finPlain.manifest)
  && bytesEqual(finAbs.binary, finPlain.binary));

// ── 5. The choice composes with the existing deriveActivity option ──
const both = await runDriver({ frameCoding: 'delta', deriveActivity: true });
check('5a driver with delta + deriveActivity ok', both.ok, both.error ?? '');
check('5b bake is codecVersion 2 and carries activity info',
  both.ok && both.manifest.encoding.codecVersion === 2 && !!both.manifest.activity);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

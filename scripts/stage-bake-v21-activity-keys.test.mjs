/**
 * stage-bake-v21-activity-keys.test.mjs — 4D unit 3
 * (placement sheet + key wiring): the two activity choices
 * the sheet placed in the Play tab's panel-local state.
 *
 * The lib-level seams pinned here:
 *   - the stream player's applyActivity option (default
 *     true = the unit 2 form). Opting out is the caller's
 *     explicit decision: the spec is still required and
 *     still validated, only the masking is skipped, and
 *     the resolved frames are the bake's raw frames;
 *   - the store's hold-time option and the flip
 *     (setBakeV21PlaybackApplyActivity), which rebuilds
 *     the player under the store's re-pointing discipline
 *     (presentation stops, frame position resets);
 *   - a bake with no declaration is invariant under every
 *     state of the choice.
 * The panel wiring itself is pinned by source shape (the
 * capture call passes the derive state, the hold passes
 * the apply state, both labels resolve in uiStrings with
 * ja/en text). Registry keys are NOT pinned here — the
 * sheet added none, and validate-keys (1,993 keys,
 * fingerprint unchanged) is the gate for that.
 *
 * The fixture is the unit-0 design (64 elements, 12
 * frames, 4 activity groups), the same witness as units
 * 1-2: the interval definition is the truth, never the
 * implementation's output.
 *
 * Run: node scripts/stage-bake-v21-activity-keys.test.mjs
 */
import { build } from 'esbuild';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync, unlinkSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
let passes = 0;
const check = (name, cond, detail = '') => {
  if (cond) { passes++; console.log(`PASS  ${name}`); }
  else { failures++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};
const arrEq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const framesEq = (fa, fb) => arrEq(fa.positions, fb.positions)
  && arrEq(fa.velocities, fb.velocities)
  && fa.attrFrames.length === fb.attrFrames.length
  && fa.attrFrames.every((col, c) => arrEq(col, fb.attrFrames[c]))
  && ((!fa.orientations && !fb.orientations)
    || (fa.orientations && fb.orientations && arrEq(fa.orientations, fb.orientations)));

const BUNDLE = join(ROOT, 'scripts', `.bakev21-activity-keys-bundle-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `
      export * from './lib/gpgpuStateCacheV21.ts';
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
  assembleBakeV21, decodeBakeV21,
  writeBakeV21Chunks, memoryChunkSource,
  createBakeV21StreamPlayer,
  setBakeV21PlaybackCache, clearBakeV21PlaybackCache, getBakeV21Playback,
  setBakeV21PlaybackApplyActivity,
  prepareBakeV21PlaybackFrame, startBakeV21Playback, resolveBakeV21PlaybackFrame,
} = lib;
const PROV = { settingsHash: 'scene-hash-v21-activity-keys', seed: 17, generator: 'monosphere', generatorVersion: 'v21-activity-keys-test' };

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

const asm = assembleBakeV21({
  fps: FPS, texSize: TEX, frames: mkFrames(),
  attributeDecls: DECLS, scalarKinds: { age: 'u16-normalized' }, provenance: PROV,
  activityIntervals: activityInput,
});
check('K0 assemble with activity ok', asm.ok, asm.error ?? '');
if (!asm.ok) { console.log(`\n${passes} passed, ${failures} failed`); process.exit(1); }
const { manifest, binary, activity } = asm;
const rawAll = decodeBakeV21(manifest, binary);
check('K0 whole-bake decode ok (raw truth)', rawAll.ok, rawAll.error ?? '');
const rawFrame = (f) => ({
  positions: rawAll.decoded.positions[f],
  velocities: rawAll.decoded.velocities[f],
  attrFrames: rawAll.decoded.attrFrames.map((cols) => cols[f]),
  orientations: rawAll.decoded.orientations ? rawAll.decoded.orientations[f] : null,
});
const chunks = writeBakeV21Chunks(manifest, binary, 5);
const src = () => memoryChunkSource(chunks);

/* A no-declaration bake over the same frames: the raw
 * reference for fractional sampling (its player resolves
 * exactly the pre-feature form). */
const asmPlain = assembleBakeV21({
  fps: FPS, texSize: TEX, frames: mkFrames(),
  attributeDecls: DECLS, scalarKinds: { age: 'u16-normalized' }, provenance: PROV,
});
check('K0 assemble without activity ok', asmPlain.ok, asmPlain.error ?? '');
const chunksPlain = writeBakeV21Chunks(asmPlain.manifest, asmPlain.binary, 5);
const playerPlain = createBakeV21StreamPlayer(asmPlain.manifest, memoryChunkSource(chunksPlain));

/* ---- K1: the default and explicit true are the unit 2 form ---- */
{
  const pDefault = createBakeV21StreamPlayer(manifest, src(), { activity });
  const pTrue = createBakeV21StreamPlayer(manifest, src(), { activity, applyActivity: true });
  let allEq = true;
  for (let f = 0; f < NFRAMES; f++) {
    if (!framesEq(await pDefault.getFrame(f), await pTrue.getFrame(f))) allEq = false;
  }
  check('K1 default == applyActivity:true at every integer frame', allEq);
  let sEq = true;
  for (const t of [0, 0.05, 0.25, 0.35, 0.72, 1.1]) {
    if (!framesEq(await pDefault.sampleAt(t), await pTrue.sampleAt(t))) sEq = false;
  }
  check('K1 default == applyActivity:true at fractional sample positions', sEq);
  // And the default still masks (it is the unit 2 form, not the raw form):
  const f0 = await pDefault.getFrame(0);
  check('K1 default masks: never-active element is parked at frame 0',
    f0.positions[48 * 3 + 1] === -99999 && !framesEq(f0, rawFrame(0)));
}

/* ---- K2: opting out resolves the raw frames ---- */
{
  const pOff = createBakeV21StreamPlayer(manifest, src(), { activity, applyActivity: false });
  let allRaw = true;
  for (let f = 0; f < NFRAMES; f++) {
    if (!framesEq(await pOff.getFrame(f), rawFrame(f))) allRaw = false;
  }
  check('K2 applyActivity:false == raw decode at every integer frame', allRaw);
  let sRaw = true;
  for (const t of [0, 0.05, 0.25, 0.35, 0.72, 1.1]) {
    if (!framesEq(await pOff.sampleAt(t), await playerPlain.sampleAt(t))) sRaw = false;
  }
  check('K2 applyActivity:false == no-declaration player at fractional positions', sRaw);
  const f0 = await pOff.getFrame(0);
  check('K2 opted-out frame 0 keeps the never-active element at its raw position',
    f0.positions[48 * 3 + 1] === rawFrame(0).positions[48 * 3 + 1]);
}

/* ---- K3: the declaration discipline survives the opt-out ---- */
{
  let threw = false;
  try { createBakeV21StreamPlayer(manifest, src(), { applyActivity: false }); } catch { threw = true; }
  check('K3 declared bake without its spec is refused even with applyActivity:false', threw);
  threw = false;
  try {
    createBakeV21StreamPlayer(manifest, src(),
      { activity: { intervals: activity.intervals, intervalCount: activity.intervalCount + 1 }, applyActivity: false });
  } catch { threw = true; }
  check('K3 count mismatch is refused even with applyActivity:false', threw);
}

/* ---- K4: a bake with no declaration is invariant ---- */
{
  const pOffPlain = createBakeV21StreamPlayer(asmPlain.manifest, memoryChunkSource(chunksPlain), { applyActivity: false });
  const pOnPlain = createBakeV21StreamPlayer(asmPlain.manifest, memoryChunkSource(chunksPlain), { applyActivity: true });
  let allEq = true;
  for (let f = 0; f < NFRAMES; f++) {
    const a = await playerPlain.getFrame(f);
    if (!framesEq(a, await pOffPlain.getFrame(f)) || !framesEq(a, await pOnPlain.getFrame(f))) allEq = false;
  }
  let sEq = true;
  for (const t of [0.25, 0.72]) {
    const a = await playerPlain.sampleAt(t);
    if (!framesEq(a, await pOffPlain.sampleAt(t)) || !framesEq(a, await pOnPlain.sampleAt(t))) sEq = false;
  }
  check('K4 no-declaration bake resolves identically under every applyActivity state', allEq && sEq);
}

/* ---- K5: the store seam (hold-time choice + flip) ---- */
{
  clearBakeV21PlaybackCache();
  check('K5 flip with nothing held returns false', setBakeV21PlaybackApplyActivity(true) === false);

  setBakeV21PlaybackCache(manifest, src(), 'keys-test', activity, { applyActivity: false });
  check('K5 hold records the opt-out', getBakeV21Playback()?.applyActivity === false);
  const prepOff = await prepareBakeV21PlaybackFrame(0);
  check('K5 prepare under the opt-out ok', prepOff.ok, prepOff.error ?? '');
  const offPos = Float32Array.from(getBakeV21Playback().prepared.positionData);

  setBakeV21PlaybackCache(asmPlain.manifest, memoryChunkSource(chunksPlain), 'keys-test-plain');
  const prepPlain = await prepareBakeV21PlaybackFrame(0);
  check('K5 prepare of the no-declaration bake ok', prepPlain.ok, prepPlain.error ?? '');
  const plainPos = Float32Array.from(getBakeV21Playback().prepared.positionData);
  check('K5 opted-out presentation == no-declaration presentation, byte for byte', arrEq(offPos, plainPos));

  setBakeV21PlaybackCache(manifest, src(), 'keys-test', activity);
  check('K5 hold with no option records the default (apply)', getBakeV21Playback()?.applyActivity === true);
  const prepOn = await prepareBakeV21PlaybackFrame(0);
  check('K5 prepare under the default ok', prepOn.ok, prepOn.error ?? '');
  const onPos = Float32Array.from(getBakeV21Playback().prepared.positionData);
  check('K5 default presentation parks the never-active element (sentinel in positionData)',
    onPos[48 * 4 + 1] === -99999);
  check('K5 default presentation keeps the always-active element identical to the raw form',
    onPos[0] === plainPos[0] && onPos[1] === plainPos[1] && onPos[2] === plainPos[2]);
  check('K5 default presentation differs from the opted-out one', !arrEq(onPos, offPos));

  const started = await startBakeV21Playback({ frameIndex: 0 });
  check('K5 start ok', started.ok, started.error ?? '');
  check('K5 presentation resolves while active', resolveBakeV21PlaybackFrame() !== null);
  check('K5 flip returns true while a bake is held', setBakeV21PlaybackApplyActivity(false) === true);
  const afterFlip = getBakeV21Playback();
  check('K5 flip records the new choice and stops the presentation',
    afterFlip?.applyActivity === false && afterFlip?.active === false && afterFlip?.frameIndex === 0);
  check('K5 nothing resolves after the flip (position reset)', resolveBakeV21PlaybackFrame() === null);
  const prepFlipped = await prepareBakeV21PlaybackFrame(0);
  check('K5 prepare after the flip ok', prepFlipped.ok, prepFlipped.error ?? '');
  check('K5 flipped presentation == the opted-out presentation, byte for byte',
    arrEq(Float32Array.from(getBakeV21Playback().prepared.positionData), offPos));
  clearBakeV21PlaybackCache();
}

/* ---- K6: the panel wiring, pinned by source shape ---- */
{
  const panel = readFileSync(join(ROOT, 'components', 'controlPanelPlayTabTools.tsx'), 'utf8');
  check('K6 capture passes the derive choice from panel state',
    panel.includes('deriveActivity: bakeActivityDerive'));
  check('K6 derive choice defaults off in panel state',
    /const \[bakeActivityDerive, setBakeActivityDerive\] = React\.useState\(false\)/.test(panel));
  check('K6 hold passes the apply choice from panel state',
    panel.includes('{ applyActivity: playbackActivityApply }'));
  check('K6 apply choice defaults on in panel state',
    /const \[playbackActivityApply, setPlaybackActivityApply\] = React\.useState\(true\)/.test(panel));
  check('K6 held-bake flip is wired to the store setter',
    panel.includes('setBakeV21PlaybackApplyActivity(apply)'));
  check('K6 both controls render with their display keys',
    panel.includes("t('play.tools.bakeActivityDeriveLabel')")
    && panel.includes("t('play.tools.playbackActivityApplyLabel')"));
  const strings = readFileSync(join(ROOT, 'lib', 'uiStrings.ts'), 'utf8');
  const entry = (key) => {
    const m = strings.match(new RegExp(`'${key.replace(/\./g, '\\.')}': \\{ ja: '([^']*)', en: '([^']*)' \\}`));
    return m ? { ja: m[1], en: m[2] } : null;
  };
  const derive = entry('play.tools.bakeActivityDeriveLabel');
  const apply = entry('play.tools.playbackActivityApplyLabel');
  check('K6 derive label exists with ja/en text', !!derive && derive.ja.length > 0 && derive.en.length > 0);
  check('K6 apply label exists with ja/en text', !!apply && apply.ja.length > 0 && apply.en.length > 0);
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);

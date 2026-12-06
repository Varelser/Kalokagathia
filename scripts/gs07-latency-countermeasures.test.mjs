// GS-07 latency countermeasures (2026-12-06) — C1 / C5 / C8
// behaviour and the C2 / C5 / C8 wiring.
//
// What this pins:
//  (1) C1 (duplicate pairs): two luma frames within one 8-bit
//      step are the same presented frame; at the flush, an
//      isolated duplicate pair does NOT overwrite the last
//      real field (the step that would bind it stays powered),
//      duplicates up to FLOW_DUPLICATE_HOLD_MAX in a row are
//      held, and past the hold the estimator's zero field is
//      published exactly once (a still picture), after which
//      the zero is held while duplicates last.
//  (2) C5 (same-frame ordering): feedMediaFlowSample alone
//      registers nothing; the step-head flush estimates and
//      publishes the pending pair. The demand discipline is
//      unchanged: a pair fed while the key is off is never
//      marked pending, and a pending pair whose demand went
//      off before the flush is dropped unestimated.
//  (3) C8 (diagnostic snapshot): getFlowFieldDiag reports the
//      publication sequence and the published field's mean
//      vectors (full frame and a clamped texel ROI), and
//      mirrors the cleared state after registerFlowField(null).
//  (4) Wiring: the sampler's callbacks are ref-held (C2), the
//      scene step flushes immediately before runSimulationPasses
//      (C5), and the diag hook exposes captureFlowField (C8).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.gs07lat-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { registerFlowField, getFlowFieldTextureState, getFlowFieldDiag } from './lib/mapSourceSupply.ts';
      export { feedMediaFlowSample, flushMediaFlowField, clearMediaFlowSamples, lumaFramesNearlyIdentical, FLOW_DUPLICATE_EPSILON, FLOW_DUPLICATE_HOLD_MAX } from './components/controlPanelPartsSourceMediaFlow.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const {
  registerFlowField, getFlowFieldTextureState, getFlowFieldDiag,
  feedMediaFlowSample, flushMediaFlowField, clearMediaFlowSamples,
  lumaFramesNearlyIdentical, FLOW_DUPLICATE_EPSILON, FLOW_DUPLICATE_HOLD_MAX,
} = M;

const W = 64;
const H = 64;
const cfgOn = { gpgpuFlowForceEnabled: true };
const cfgOff = { gpgpuFlowForceEnabled: false };
const frame = (shift) => {
  const f = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      f[y * W + x] = 0.5 + 0.4 * Math.sin((x - shift) * 0.3) * Math.cos(y * 0.2);
    }
  }
  return f;
};
const A = frame(0);
const B = frame(1.5);
const C = frame(3.0);

// ----------------------------------------------------------------
// (1) C1: the duplicate predicate.
{
  const same = Float32Array.from(B);
  check('C1: an exact copy is a duplicate pair', lumaFramesNearlyIdentical(B, same) === true);
  const within = Float32Array.from(B);
  within[100] += FLOW_DUPLICATE_EPSILON / 2;
  check('C1: a sub-epsilon difference is still a duplicate pair', lumaFramesNearlyIdentical(B, within) === true);
  const beyond = Float32Array.from(B);
  beyond[100] += 0.01;
  check('C1: a difference beyond the epsilon is a real pair', lumaFramesNearlyIdentical(B, beyond) === false);
  check('C1: a length mismatch is a real pair', lumaFramesNearlyIdentical(B, new Float32Array(8)) === false);
  check('C1: the hold line is pinned at 2 consecutive duplicates', FLOW_DUPLICATE_HOLD_MAX === 2);
  check('C1: the epsilon is one 8-bit luma step', FLOW_DUPLICATE_EPSILON === 1 / 255);
}

// ----------------------------------------------------------------
// (2) C5 ordering + C1 hold / zero-publish sequence.
{
  clearMediaFlowSamples('layer2');
  feedMediaFlowSample('layer2', A, W, H, cfgOn);
  flushMediaFlowField(cfgOn);
  check('C5: the first sample has no pair — nothing is published', getFlowFieldTextureState().ready === false);
  feedMediaFlowSample('layer2', B, W, H, cfgOn);
  check('C5: a demanded sample alone registers nothing before the flush', getFlowFieldTextureState().ready === false);
  flushMediaFlowField(cfgOn);
  const d1 = getFlowFieldDiag();
  check('C5: the flush estimates and publishes the pending pair', d1.ready === true && d1.seq >= 1, `seq=${d1.seq}`);
  check('C1/C5: the published field carries the pair motion (+x)', d1.meanU > 0.5 && Math.abs(d1.meanV) < 0.5,
    `mean=(${d1.meanU.toFixed(3)}, ${d1.meanV.toFixed(3)})`);
  const seqReal = d1.seq;

  feedMediaFlowSample('layer2', B, W, H, cfgOn);
  flushMediaFlowField(cfgOn);
  let d = getFlowFieldDiag();
  check('C1: an isolated duplicate pair holds the last real field', d.seq === seqReal && d.meanU === d1.meanU,
    `seq=${d.seq} vs ${seqReal}`);
  feedMediaFlowSample('layer2', B, W, H, cfgOn);
  flushMediaFlowField(cfgOn);
  d = getFlowFieldDiag();
  check('C1: the second consecutive duplicate is still held (streak = HOLD_MAX)', d.seq === seqReal, `seq=${d.seq}`);
  feedMediaFlowSample('layer2', B, W, H, cfgOn);
  flushMediaFlowField(cfgOn);
  d = getFlowFieldDiag();
  check('C1: past the hold the still picture publishes the zero field once', d.seq === seqReal + 1 && d.meanSpeed === 0,
    `seq=${d.seq}, meanSpeed=${d.meanSpeed}`);
  feedMediaFlowSample('layer2', B, W, H, cfgOn);
  flushMediaFlowField(cfgOn);
  d = getFlowFieldDiag();
  check('C1: further duplicates hold the published zero (no re-publish)', d.seq === seqReal + 1, `seq=${d.seq}`);
  feedMediaFlowSample('layer2', C, W, H, cfgOn);
  flushMediaFlowField(cfgOn);
  d = getFlowFieldDiag();
  check('C1: motion after the still stretch publishes a real field again', d.seq === seqReal + 2 && d.meanU > 0.5,
    `seq=${d.seq}, meanU=${d.meanU.toFixed(3)}`);
}

// ----------------------------------------------------------------
// (3) Demand discipline under the C5 contract.
{
  clearMediaFlowSamples('layer2');
  feedMediaFlowSample('layer2', A, W, H, cfgOff);
  feedMediaFlowSample('layer2', B, W, H, cfgOff);
  flushMediaFlowField(cfgOn);
  check('C5: a pair fed while demand is off is never marked pending', getFlowFieldTextureState().ready === false);
  feedMediaFlowSample('layer2', A, W, H, cfgOn);
  flushMediaFlowField(cfgOff);
  check('C5: a pending pair whose demand went off is dropped unestimated', getFlowFieldTextureState().ready === false);
  flushMediaFlowField(cfgOn);
  check('C5: the dropped pair does not resurface at a later flush', getFlowFieldTextureState().ready === false);
  clearMediaFlowSamples('layer2');
}

// ----------------------------------------------------------------
// (4) C8: the diagnostic snapshot.
{
  const before = getFlowFieldDiag();
  check('C8: no field published — not ready, zero means', before.ready === false && before.meanU === 0 && before.meanSpeed === 0 && before.roi === null);
  const constField = { width: W, height: H, u: new Float32Array(W * H).fill(2.0), v: new Float32Array(W * H).fill(0.5) };
  registerFlowField(constField);
  const d = getFlowFieldDiag();
  check('C8: publication advances the sequence by exactly one', d.seq === before.seq + 1, `${before.seq} -> ${d.seq}`);
  check('C8: full-frame means report the published field', d.ready === true && d.width === W && d.height === H
    && Math.abs(d.meanU - 2.0) < 1e-6 && Math.abs(d.meanV - 0.5) < 1e-6
    && Math.abs(d.meanSpeed - Math.hypot(2.0, 0.5)) < 1e-6,
  `mean=(${d.meanU}, ${d.meanV}, ${d.meanSpeed})`);
  const gradField = { width: W, height: H, u: new Float32Array(W * H), v: new Float32Array(W * H) };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) gradField.u[y * W + x] = x;
  registerFlowField(gradField);
  const dg = getFlowFieldDiag({ x0: 0, y0: 0, x1: 32, y1: 64 });
  check('C8: the ROI means cover exactly the requested texels', dg.roi !== null && dg.roi.meanU === 15.5 && dg.roi.meanV === 0,
    `roi.meanU=${dg.roi && dg.roi.meanU}`);
  check('C8: the full-frame mean spans the whole field', dg.meanU === 31.5, `meanU=${dg.meanU}`);
  const dc = getFlowFieldDiag({ x0: -5, y0: 0, x1: 1000, y1: 64 });
  check('C8: the ROI is clamped to the field', dc.roi !== null && dc.roi.x0 === 0 && dc.roi.x1 === W && dc.roi.meanU === 31.5,
    `roi=${JSON.stringify(dc.roi)}`);
  const seqBeforeClear = getFlowFieldDiag().seq;
  registerFlowField(null);
  const da = getFlowFieldDiag();
  check('C8: clearing the supply clears the snapshot (sequence kept)', da.ready === false && da.width === 0 && da.seq === seqBeforeClear);
}

// ----------------------------------------------------------------
// (5) Wiring: C2 refs, C5 flush placement, C8 hook entry.
{
  const sampler = readFileSync(join(ROOT, 'components/controlPanelPartsSourceMedia.tsx'), 'utf8');
  check('C2: the sampler holds the latest callbacks in refs',
    sampler.includes('const onMapChangeRef = useRef(onMapChange);') && sampler.includes('const onFlowSampleRef = useRef(onFlowSample);'));
  check('C2: the video effect calls through the refs',
    sampler.includes('onMapChangeRef.current(map, sampleSize.width, sampleSize.height);')
    && sampler.includes('onFlowSampleRef.current?.(map, sampleSize.width, sampleSize.height);')
    && !sampler.includes('onFlowSample?.(map'));
  check('C2: the video effect depends only on the playback state',
    sampler.includes('}, [mode, isPlaying, isCameraLive, frameRate, sampleSize]);'));
  check('C2: the text effect no longer depends on callback identity',
    !sampler.includes('textPageIndex, onMapChange, sampleSize]);'));
  const scene = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  const flushAt = scene.indexOf('flushMediaFlowField(config);');
  const passesAt = scene.indexOf('runSimulationPasses({');
  check('C5: the step flushes the flow field immediately before runSimulationPasses',
    flushAt >= 0 && passesAt >= 0 && flushAt < passesAt, `flush@${flushAt} passes@${passesAt}`);
  check('C8: the diag hook exposes captureFlowField', scene.includes('captureFlowField:'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

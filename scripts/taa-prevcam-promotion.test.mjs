// FIX-TAA-PREVCAM-PROMOTION (provisional ID) — the previous-
// camera store's promotion under TAA jitter, and the temporal
// passes reaching non-reset frames.
// Defect (NP2-TAA-T4, confirmed by the measurement-form check
// work-np2-taa-t4-aliasing-config-check-20261209.md and the
// definition lead's correction
// judgment-np2-taa-t4-collation-correction-20261209.md): the
// store promoted a sample only when the projection matched in
// all 16 elements, but the TAA jitter hook rewrites elements
// [8] / [9] on every frame, so promotion never happened while
// TAA was on — getPrevCameraMatrix() stayed null, and TaaPass
// (and SvgfPass in simultaneous-on sessions) reset on every
// frame, never presenting an accumulated frame.
// What this test pins:
//   (a) store level, jitter on: promotion happens on the
//       second frame and keeps happening while the jitter
//       sequence advances; the promoted snapshot keeps the
//       captured frame's JITTERED projection / view-projection
//       verbatim (the reprojection target is the previous
//       frame as it was actually drawn);
//   (b) the exclusion is by element, not magnitude: a sample
//       differing only in [8] / [9] by far more than any
//       jitter offset still promotes; a change in any other
//       projection element (fov / aspect slots) still breaks
//       the chain, and the chain rebuilds at the new
//       projection; deterministic-job holding still applies
//       under jitter;
//   (c) pass level: TaaPass driven the way the live loop
//       drives it (capture note, then composite) presents the
//       input on the priming frame and the accumulated history
//       from the second frame on (uReset 0 — the accumulation
//       reaches sample count 2), and a projection break puts
//       it back to reset for exactly one frame;
//   (d) SVGF, the store's other consumer: with no jitter
//       (SVGF alone) its behaviour is unchanged (prime, then
//       accumulate); with jitter on (TAA + SVGF simultaneous)
//       it now also reaches non-reset frames instead of
//       resetting forever.
// GPU-side image behaviour stays the real-GPU gate's
// territory (the T4 re-measurement after this fix integrates);
// it is not judged here.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import * as THREE from 'three';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.taa-prevcam-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { notePrevCameraFrame, getPrevCameraMatrix, resetPrevCameraMatrix } from './lib/prevCameraMatrix.ts';
      export { taaJitterOffsetPx } from './lib/taa.ts';
      export { setSharedFrameIndex, resetSharedFrameIndex } from './lib/frameIndex.ts';
      export { setSceneDepthSource } from './lib/sceneDepth.ts';
      export { TaaPass } from './components/taaPass.ts';
      export { SvgfPass } from './components/svgfPass.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: BUNDLE,
  logLevel: 'silent',
});
try {
  const M = await import(pathToFileURL(BUNDLE).href);

  // --- shared fixtures ---------------------------------------------------
  const W = 320;
  const H = 180;
  const camera = new THREE.PerspectiveCamera(55, W / H, 0.1, 500);
  camera.position.set(3, 2, 6);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  const BASE_PROJECTION = Float64Array.from(camera.projectionMatrix.elements);
  const VIEW = Float64Array.from(new THREE.Matrix4().copy(camera.matrixWorld).invert().elements);
  const ctx = (overrides = {}) => ({ camera, generation: 3, deterministicActive: false, ...overrides });

  // A camera sample built the way the live loop builds it:
  // TaaJitterCapture adds the frame's Halton offset into the
  // projection's [8] / [9] (scaled by the drawing-buffer
  // size), then PrevCameraMatrixCapture samples the camera in
  // that state and composes the VP from it.
  const makeSample = (frameIndex, opts = {}) => {
    const proj = Float64Array.from(BASE_PROJECTION);
    if (opts.jitter !== false) {
      const offset = M.taaJitterOffsetPx(frameIndex);
      proj[8] += (2 * offset.x) / W;
      proj[9] += (2 * offset.y) / H;
    }
    if (opts.projAdd) {
      for (const [i, d] of Object.entries(opts.projAdd)) proj[Number(i)] += d;
    }
    const vp = new THREE.Matrix4().fromArray(proj).multiply(new THREE.Matrix4().fromArray(VIEW));
    return {
      viewProjection: vp.elements,
      view: Float64Array.from(VIEW),
      projection: proj,
      position: [3, 2, 6],
      frameIndex,
      width: W,
      height: H,
    };
  };
  const eqArr = (a, b) => {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
    return true;
  };

  // --- (a) promotion under jitter -----------------------------------------
  M.resetPrevCameraMatrix();
  const s1 = makeSample(1);
  check('(a) first jittered frame publishes null', M.notePrevCameraFrame(ctx(), s1) === null);
  const s2 = makeSample(2);
  const prevAt2 = M.notePrevCameraFrame(ctx(), s2);
  check('(a) second jittered frame promotes the first', prevAt2 !== null && prevAt2.frameIndex === 1,
    JSON.stringify(prevAt2 && prevAt2.frameIndex));
  check('(a) promoted snapshot keeps the JITTERED projection verbatim',
    prevAt2 !== null && eqArr(prevAt2.projection, s1.projection),
    prevAt2 ? `slot8 ${prevAt2.projection[8]} vs fed ${s1.projection[8]}` : 'null');
  check('(a) promoted snapshot keeps the JITTERED view-projection verbatim',
    prevAt2 !== null && eqArr(prevAt2.viewProjection, s1.viewProjection));
  check('(a) the jitter really is in the promoted projection (slots differ from the base)',
    prevAt2 !== null && (prevAt2.projection[8] !== BASE_PROJECTION[8] || prevAt2.projection[9] !== BASE_PROJECTION[9]));
  const s3 = makeSample(3);
  const prevAt3 = M.notePrevCameraFrame(ctx(), s3);
  check('(a) promotion continues as the jitter sequence advances', prevAt3 !== null && prevAt3.frameIndex === 2);
  const s4 = makeSample(4);
  check('(a) fourth frame promotes the third', M.notePrevCameraFrame(ctx(), s4)?.frameIndex === 3);

  // --- (b) exclusion scope --------------------------------------------------
  // A difference confined to the jitter slots, far larger than
  // any Halton offset, still promotes (exclusion is by element
  // index, not by magnitude) — and that sample is itself
  // promoted on the next frame.
  const s5 = makeSample(5, { projAdd: { 8: 5, 9: -3 } });
  check('(b) large jitter-slot-only difference still promotes', M.notePrevCameraFrame(ctx(), s5)?.frameIndex === 4);
  const s6 = makeSample(6);
  check('(b) the large-jitter sample is itself promoted next frame', M.notePrevCameraFrame(ctx(), s6)?.frameIndex === 5);

  // A change in any other projection element still breaks the
  // chain (fov slot [5] here), and the chain rebuilds at the
  // new projection — still under jitter.
  M.resetPrevCameraMatrix();
  M.notePrevCameraFrame(ctx(), makeSample(1));
  const fovChanged = makeSample(2, { projAdd: { 5: 0.25 } });
  check('(b) non-jitter projection change publishes null', M.notePrevCameraFrame(ctx(), fovChanged) === null);
  const rebuilt = M.notePrevCameraFrame(ctx(), makeSample(3, { projAdd: { 5: 0.25 } }));
  check('(b) chain rebuilds at the new projection under jitter', rebuilt !== null && rebuilt.frameIndex === 2);

  // Deterministic-job holding is unchanged under jitter.
  M.resetPrevCameraMatrix();
  M.notePrevCameraFrame(ctx(), makeSample(1));
  check('(b) chain is live before the job', M.notePrevCameraFrame(ctx(), makeSample(2)) !== null);
  check('(b) job frame publishes null', M.notePrevCameraFrame(ctx({ deterministicActive: true }), makeSample(3)) === null);
  check('(b) first live frame after the job still null', M.notePrevCameraFrame(ctx(), makeSample(4)) === null);
  check('(b) chain rebuilds after the job', M.notePrevCameraFrame(ctx(), makeSample(5))?.frameIndex === 4);

  // --- pass-level drive -----------------------------------------------------
  // The passes read their supplies from the shared stores at
  // composite time; the fake renderer only records the
  // sub-renders (no GL exists in this environment — what is
  // pinned here is the pass's decision path: reset vs
  // accumulate, and which texture gets presented).
  const fakeRenderer = { setRenderTarget() {}, render() {} };
  const inputRT = new THREE.WebGLRenderTarget(W, H);
  const outputRT = new THREE.WebGLRenderTarget(W, H);
  M.setSceneDepthSource({ texture: new THREE.Texture(), near: 0.1, far: 500 });
  const drive = (pass, i, sampleOpts) => {
    M.setSharedFrameIndex(i);
    M.notePrevCameraFrame(ctx(), makeSample(i, sampleOpts));
    pass.render(fakeRenderer, inputRT, outputRT);
    return {
      uReset: pass.accumMaterial.uniforms.uReset.value,
      presented: pass.copyMaterial.uniforms.tDiffuse.value,
    };
  };

  // --- (c) TaaPass reaches non-reset frames under jitter --------------------
  M.resetPrevCameraMatrix();
  M.resetSharedFrameIndex();
  const taaPass = new M.TaaPass();
  taaPass.viewCamera = camera;
  const t1 = drive(taaPass, 1);
  check('(c) TAA frame 1 primes (reset, input presented)', t1.uReset === 1 && t1.presented === inputRT.texture);
  const t2 = drive(taaPass, 2);
  check('(c) TAA frame 2 accumulates (uReset 0)', t2.uReset === 0, `uReset=${t2.uReset}`);
  check('(c) TAA frame 2 presents the accumulated history, not the input',
    t2.presented === taaPass.history.colorRead.texture && t2.presented !== inputRT.texture);
  const t3 = drive(taaPass, 3);
  check('(c) TAA frame 3 keeps accumulating', t3.uReset === 0 && t3.presented === taaPass.history.colorRead.texture);
  const t4 = drive(taaPass, 4, { projAdd: { 0: 0.25 } });
  check('(c) a projection break resets TAA for that frame', t4.uReset === 1 && t4.presented === inputRT.texture);
  const t5 = drive(taaPass, 5, { projAdd: { 0: 0.25 } });
  check('(c) TAA accumulates again at the new projection', t5.uReset === 0);

  // --- (d) SvgfPass: unchanged without jitter, fixed with it ----------------
  M.resetPrevCameraMatrix();
  M.resetSharedFrameIndex();
  const svgfAlone = new M.SvgfPass();
  svgfAlone.viewCamera = camera;
  const a1 = drive(svgfAlone, 1, { jitter: false });
  check('(d) SVGF alone frame 1 primes', a1.uReset === 1 && a1.presented === inputRT.texture);
  const a2 = drive(svgfAlone, 2, { jitter: false });
  check('(d) SVGF alone frame 2 accumulates (unchanged behaviour)', a2.uReset === 0 && a2.presented !== inputRT.texture);

  M.resetPrevCameraMatrix();
  M.resetSharedFrameIndex();
  const svgfJoint = new M.SvgfPass();
  svgfJoint.viewCamera = camera;
  const j1 = drive(svgfJoint, 1);
  check('(d) SVGF with jitter frame 1 primes', j1.uReset === 1 && j1.presented === inputRT.texture);
  const j2 = drive(svgfJoint, 2);
  check('(d) SVGF with jitter frame 2 accumulates (was reset-forever before the fix)',
    j2.uReset === 0 && j2.presented !== inputRT.texture, `uReset=${j2.uReset}`);
  const j3 = drive(svgfJoint, 3);
  check('(d) SVGF with jitter frame 3 keeps accumulating', j3.uReset === 0);

  console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
} finally {
  try {
    unlinkSync(BUNDLE);
  } catch {
    /* bundle already gone */
  }
}

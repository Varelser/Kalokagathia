// GS-14 product fix — recipe / link application resets the
// accumulated auto-rotation (GS14-AUTOROT-RESET).
//
// Defect (GS-14 axis-1 origin identification, H6): SceneGroup
// accumulates config.rotationSpeedX/Y into a ref on every live
// frame, and nothing but a scene remount ever cleared it. Applying
// a recipe / shared link therefore started the new config from the
// previous config's accumulated rotation: the #c= initial
// application is asynchronous (decode in an effect), so the
// DEFAULT config's speeds (0.0005 / 0.001) accumulated from the
// first frame until the morph landed, and a speed-0 recipe kept
// the leftover offset forever — a per-registration sub-pixel shift
// of the rendered scene.
//
// Decided form (Sugi, 2026-12-11): both apply paths of the preset
// transition (instant and morph) request a reset of the
// accumulated auto-rotation at application time; each SceneGroup
// restarts its accumulation from zero on its next live frame. The
// #c= async shape is unchanged (the reset rides its morph), and a
// morph's own interpolated speeds re-accumulate from zero during
// the morph, as decided.
//
// #292 (2026-12-14): the request moved from the apply paths to
// the apply call sites, so undo / redo restores — which also pass
// through the apply paths — keep the accumulated rotation. The
// receiver and SceneGroup are unchanged; the behavioural pins
// below simulate the call-site pattern (a request at application
// time) and are unaffected.
//
// Pins: (1) an instant application does not carry the accumulated
// rotation over, (2) a morph application does not either (only
// the morph's own interpolated speeds accumulate), (3) a reset
// request is consumed exactly once per SceneGroup cursor and
// requests coalesce, (4) while the deterministic feed is active
// the derived value is never disturbed and a pending request is
// absorbed (nothing fires when the job ends), (5) a speed-0
// recipe clears the residual offset — including while paused,
// (6) with no request pending the frame step is bit-identical to
// the legacy inline accumulation, (7) the wiring: both apply
// paths keep the DEM epoch bump, the reset request no longer
// lives in the transition (#292: it moved to the apply call
// sites, pinned by fix-autorot-undo-exception.test.mjs), and
// SceneGroup steps through the shared advance function.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.gs14-autorot-reset-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export {
        advanceSceneAutoRotation,
        createSceneAutoRotationResetCursor,
        getSceneAutoRotationResetEpoch,
        requestSceneAutoRotationReset,
        takeSceneAutoRotationReset,
      } from './lib/sceneAutoRotationReset.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const {
  advanceSceneAutoRotation,
  createSceneAutoRotationResetCursor,
  getSceneAutoRotationResetEpoch,
  requestSceneAutoRotationReset,
  takeSceneAutoRotationReset,
} = lib;

const live = (acc, cursor, sx, sy, isPlaying = true) =>
  advanceSceneAutoRotation(acc, cursor, { rotationSpeedX: sx, rotationSpeedY: sy, isPlaying, detFrame: null });
const det = (acc, cursor, sx, sy, step) =>
  advanceSceneAutoRotation(acc, cursor, { rotationSpeedX: sx, rotationSpeedY: sy, isPlaying: true, detFrame: step });

// (1) instant application: accumulation does not carry over
{
  const acc = { x: 0, y: 0 };
  const cursor = createSceneAutoRotationResetCursor();
  for (let i = 0; i < 100; i++) live(acc, cursor, 0.0005, 0.001);
  check('pre-apply accumulation is the legacy sum', near(acc.x, 100 * 0.0005) && near(acc.y, 100 * 0.001), `${acc.x},${acc.y}`);
  requestSceneAutoRotationReset(); // applyConfigInstant
  live(acc, cursor, 0.002, 0.003); // first frame of the new config
  check('instant apply: first frame holds only the new config\u2019s first accumulation',
    acc.x === 0.002 && acc.y === 0.003, `${acc.x},${acc.y}`);
  live(acc, cursor, 0.002, 0.003);
  check('instant apply: accumulation restarts and continues normally',
    acc.x === 0.004 && acc.y === 0.006, `${acc.x},${acc.y}`);
}

// (2) morph application: reset at morph start; the morph's own
// interpolated speeds re-accumulate from zero
{
  const acc = { x: 0, y: 0 };
  const cursor = createSceneAutoRotationResetCursor();
  for (let i = 0; i < 50; i++) live(acc, cursor, 0.004, 0.002);
  const before = { ...acc };
  requestSceneAutoRotationReset(); // applyConfigMorph, at morph start
  const from = { x: 0.004, y: 0.002 };
  const to = { x: 0.001, y: 0.005 };
  let expectedX = 0, expectedY = 0;
  const steps = 10;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const sx = from.x + (to.x - from.x) * t;
    const sy = from.y + (to.y - from.y) * t;
    expectedX += sx; expectedY += sy;
    live(acc, cursor, sx, sy);
  }
  check('morph apply: accumulation is exactly the morph\u2019s own interpolated sum',
    near(acc.x, expectedX) && near(acc.y, expectedY), `${acc.x} vs ${expectedX}`);
  check('morph apply: the pre-morph accumulation is gone',
    !near(acc.x, before.x + expectedX, 1e-9) && !near(acc.y, before.y + expectedY, 1e-9));
}

// (3) consumption: exactly once per cursor; requests coalesce;
// cursors are independent (main scene vs Compare Preview)
{
  const epochBefore = getSceneAutoRotationResetEpoch();
  const returned = requestSceneAutoRotationReset();
  check('request advances the epoch by one', returned === epochBefore + 1 && getSceneAutoRotationResetEpoch() === epochBefore + 1);
  const c1 = createSceneAutoRotationResetCursor(); // mounted after the request: does not replay it
  check('a cursor created after a request does not replay it', takeSceneAutoRotationReset(c1) === false);
  const c2 = createSceneAutoRotationResetCursor();
  c2.epoch = epochBefore; // a group that was mounted before the request
  check('pending request is taken once', takeSceneAutoRotationReset(c2) === true);
  check('the same request is not taken twice', takeSceneAutoRotationReset(c2) === false);
  requestSceneAutoRotationReset();
  requestSceneAutoRotationReset();
  check('two requests between frames coalesce into one take', takeSceneAutoRotationReset(c2) === true);
  check('coalesced requests leave nothing pending', takeSceneAutoRotationReset(c2) === false);
  const c3 = createSceneAutoRotationResetCursor();
  c3.epoch = epochBefore;
  check('an independent cursor still takes the requests on its own schedule', takeSceneAutoRotationReset(c3) === true);
}

// (4) deterministic feed: derivation is never disturbed; a
// request made mid-job is absorbed and does not fire afterwards
{
  const acc = { x: 0, y: 0 };
  const cursor = createSceneAutoRotationResetCursor();
  det(acc, cursor, 0.0005, 0.001, 5);
  check('det derivation matches speed x (step + 1)', acc.x === 0.0005 * 6 && acc.y === 0.001 * 6, `${acc.x},${acc.y}`);
  requestSceneAutoRotationReset(); // an application lands mid-job (edge case)
  det(acc, cursor, 0.0005, 0.001, 6);
  check('det derivation is undisturbed by a pending request', acc.x === 0.0005 * 7 && acc.y === 0.001 * 7, `${acc.x},${acc.y}`);
  live(acc, cursor, 0.0005, 0.001); // job over: live accumulation resumes from the derived value
  check('no stale reset fires when the job ends', acc.x === 0.0005 * 7 + 0.0005 && acc.y === 0.001 * 7 + 0.001, `${acc.x},${acc.y}`);
}

// (5) speed-0 recipe: the residual offset is cleared, also while
// paused (the frame still consumes the request)
{
  const acc = { x: 0, y: 0 };
  const cursor = createSceneAutoRotationResetCursor();
  for (let i = 0; i < 200; i++) live(acc, cursor, 0.001, 0.002);
  check('residual offset accumulated', acc.x > 0.19 && acc.y > 0.39, `${acc.x},${acc.y}`);
  requestSceneAutoRotationReset(); // apply a speed-0 recipe
  live(acc, cursor, 0, 0);
  check('speed-0 apply clears the residual offset', acc.x === 0 && acc.y === 0, `${acc.x},${acc.y}`);
  for (let i = 0; i < 10; i++) live(acc, cursor, 0, 0);
  check('speed-0 recipe keeps the offset at zero', acc.x === 0 && acc.y === 0);
  // paused variant: accumulate, pause, apply, one stopped frame
  for (let i = 0; i < 30; i++) live(acc, cursor, 0.001, 0.001);
  requestSceneAutoRotationReset();
  live(acc, cursor, 0.003, 0.003, false);
  check('apply while paused still clears the offset on the next frame', acc.x === 0 && acc.y === 0, `${acc.x},${acc.y}`);
}

// (6) no request pending: bit-identical to the legacy inline form
{
  const legacy = (acc, sx, sy, isPlaying, detFrame) => {
    if (detFrame !== null) {
      acc.x = sx * (detFrame + 1);
      acc.y = sy * (detFrame + 1);
    } else if (isPlaying) {
      acc.x += sx;
      acc.y += sy;
    }
  };
  const a = { x: 0, y: 0 };
  const b = { x: 0, y: 0 };
  const cursor = createSceneAutoRotationResetCursor();
  let seed = 123456789;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  let identical = true;
  for (let i = 0; i < 500; i++) {
    const sx = (rnd() - 0.5) * 0.01;
    const sy = (rnd() - 0.5) * 0.01;
    const mode = rnd();
    const isPlaying = mode < 0.7;
    const detFrame = mode >= 0.85 ? Math.floor(rnd() * 40) : null;
    advanceSceneAutoRotation(a, cursor, { rotationSpeedX: sx, rotationSpeedY: sy, isPlaying, detFrame });
    legacy(b, sx, sy, isPlaying, detFrame);
    if (a.x !== b.x || a.y !== b.y) { identical = false; break; }
  }
  check('500 mixed frames with no request are bit-identical to the legacy form', identical);
}

// (7) wiring pins
{
  const transition = readFileSync(join(ROOT, 'lib/usePresetTransition.ts'), 'utf8');
  const sceneGroup = readFileSync(join(ROOT, 'components/sceneGroup.tsx'), 'utf8');
  const epochCalls = [...transition.matchAll(/bumpGrainsDemConfigEpoch\(\);/g)].map((m) => m.index);
  check('both apply paths bump the DEM epoch (2 call sites)', epochCalls.length === 2, `${epochCalls.length}`);
  check('transition no longer requests the reset (#292: issuing moved to the apply call sites)',
    !transition.includes('requestSceneAutoRotationReset'));
  check('SceneGroup steps through the shared advance function',
    sceneGroup.includes('advanceSceneAutoRotation(autoRot.current, cursor, {'));
  check('SceneGroup reads the deterministic feed as before',
    sceneGroup.includes('detFrame: getDeterministicRotationFrame(),'));
  check('SceneGroup no longer accumulates inline',
    !sceneGroup.includes('autoRot.current.x +=') && !sceneGroup.includes('autoRot.current.x = config.rotationSpeedX *'));
  check('SceneGroup still applies manual + accumulated rotation to the group',
    sceneGroup.includes('config.manualRotationX + autoRot.current.x') &&
    sceneGroup.includes('config.manualRotationY + autoRot.current.y') &&
    sceneGroup.includes('groupRef.current.rotation.z = config.manualRotationZ;'));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

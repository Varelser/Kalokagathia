// D-3 stage 2: the reserved live frame that survives
// setFrameloop('never').
//
// Part 1 drives the INSTALLED @react-three/fiber (real root,
// real store, real loop; only rAF and the renderer are
// stand-ins) and shows both halves: without the guard a
// reserved frame still reaches useFrame after the switch, with
// a delta equal to the raw rAF timestamp; with
// internal.frames = 0 it does not. internal is an R3F internal,
// so this part must be re-run on every R3F upgrade.
//
// Part 2 pins the source shape of DeterministicRenderManager
// (the component needs a browser; codebase precedent:
// fix-r2-gs-detready). Real-browser behaviour is NOT covered.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// ── Part 1: the installed R3F ──────────────────────────
let rafQueue = [];
let rafId = 0;
globalThis.requestAnimationFrame = (cb) => { rafId += 1; rafQueue.push({ id: rafId, cb }); return rafId; };
globalThis.cancelAnimationFrame = (id) => { rafQueue = rafQueue.filter((r) => r.id !== id); };
const fireRaf = (ts) => { const due = rafQueue; rafQueue = []; for (const r of due) r.cb(ts); };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import('react')).default;
const { createRoot, useFrame, act } = await import('@react-three/fiber');

async function mountRoot() {
  const canvas = { style: {}, width: 64, height: 64, addEventListener() {}, removeEventListener() {} };
  const gl = {
    domElement: canvas, shadowMap: {}, xr: { addEventListener() {}, removeEventListener() {} },
    render() {}, setSize() {}, setPixelRatio() {}, dispose() {}, forceContextLoss() {},
  };
  const deltas = [];
  const Probe = () => { useFrame((_state, delta) => { deltas.push(delta); }); return null; };
  const root = createRoot(canvas);
  await root.configure({ gl, size: { width: 64, height: 64, top: 0, left: 0 }, dpr: 1, frameloop: 'always' });
  let store;
  await act(async () => { store = root.render(React.createElement(Probe)); });
  fireRaf(100);
  return { root, store, deltas };
}

async function switchToManual(guard) {
  const { root, store, deltas } = await mountRoot();
  const liveBefore = deltas.length;
  const state = store.getState();
  state.invalidate();
  const reservedBefore = state.internal.frames;
  state.setFrameloop('never');
  const reservedAfterSwitch = store.getState().internal.frames;
  if (guard) store.getState().internal.frames = 0;
  store.getState().invalidate();
  const reservedAfterInvalidate = store.getState().internal.frames;
  deltas.length = 0;
  const loopScheduled = rafQueue.length > 0;
  fireRaf(5000);
  fireRaf(5016);
  const strayDeltas = [...deltas];
  deltas.length = 0;
  store.getState().clock.elapsedTime = 0;
  store.getState().advance(0.25);
  const stepDeltas = [...deltas];
  deltas.length = 0;
  store.getState().setFrameloop('always');
  fireRaf(6000);
  const resumed = deltas.length;
  await act(async () => { root.unmount(); });
  // Let the loop stop by itself: dropping the queue would leave
  // R3F's module-level running flag set, the next root's loop
  // would never start, and 'no live frame' would pass vacuously.
  for (let i = 0; i < 10 && rafQueue.length > 0; i += 1) fireRaf(7000 + i);
  return { liveBefore, loopScheduled, reservedBefore, reservedAfterSwitch, reservedAfterInvalidate, strayDeltas, stepDeltas, resumed };
}

{
  const bare = await switchToManual(false);
  check('1 control: the reservation survives setFrameloop(never)',
    bare.reservedBefore > 0 && bare.reservedAfterSwitch > 0, JSON.stringify(bare));
  check('1 control: without the guard the reserved frame runs with the raw rAF timestamp as its delta',
    bare.strayDeltas.length > 0 && bare.strayDeltas[0] === 5000, JSON.stringify(bare));
  check('1 control: the live loop resumes after setFrameloop(always)', bare.resumed > 0, JSON.stringify(bare));

  const guarded = await switchToManual(true);
  check('1 guard: same starting point — live loop running, rAF scheduled, frame reserved',
    guarded.liveBefore > 0 && guarded.loopScheduled && guarded.reservedAfterSwitch > 0, JSON.stringify(guarded));
  check('1 guard: no live frame reaches useFrame after internal.frames = 0',
    guarded.strayDeltas.length === 0, JSON.stringify(guarded));
  check('1 guard: invalidate() adds no reservation while the frameloop is never',
    guarded.reservedAfterInvalidate === 0, JSON.stringify(guarded));
  check('1 guard: advance() still steps with the exact delta',
    guarded.stepDeltas.length === 1 && guarded.stepDeltas[0] === 0.25, JSON.stringify(guarded));
  check('1 guard: the live loop resumes after setFrameloop(always)',
    guarded.resumed > 0, JSON.stringify(guarded));
}

// ── Part 2: source shape ───────────────────────────────
{
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  const src = readFileSync(join(ROOT, 'components', 'DeterministicRenderManager.tsx'), 'utf8');
  const neverAt = src.indexOf("setFrameloop('never');");
  const dropAt = src.indexOf('store.getState().internal.frames = 0;');
  const bumpAt = src.indexOf('bumpSceneGeneration();');
  check('2 the reservation is dropped after the switch and before the remount',
    neverAt >= 0 && dropAt > neverAt && bumpAt > dropAt, `never@${neverAt} drop@${dropAt} bump@${bumpAt}`);
  check('2 no await between the switch and the drop',
    dropAt > neverAt && !/\bawait\s/.test(src.slice(neverAt, dropAt)));
  check('2 both the warmup loop and the capture loop check the time origin right before advance()',
    /checkTimeOriginOnce\(\);\s*advance\(\(warm \+ 1\) \* dt\);/.test(src)
    && /checkTimeOriginOnce\(\);\s*advance\(step \* dt\);/.test(src));
  const fnAt = src.indexOf('function assertParticleTimeOrigin');
  const fn = fnAt >= 0 ? src.slice(fnAt, src.indexOf('\n}\n', fnAt)) : '';
  check('2 the origin check reads the particle uTime, throws, and does not consult the clock',
    fn.includes('uniforms.uTime') && fn.includes('throw new Error(') && !/clock\./.test(fn));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

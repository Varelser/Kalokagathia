// R5-V1 dedicated checks (audit R5 finding V1, medium):
// the zoom HUD must only appear when the zoom value actually
// changed during the gesture.
//
// Defect: HudCameraProbe's `start` / `end` listeners fire for every
// OrbitControls gesture (rotate, pan, a plain click), and while a
// gesture is active the probe published once the value had held for
// two frames (lastPercent === null) — the value did not have to
// change. A rotate drag, a pan or a click therefore flashed the zoom
// HUD with an unchanged percentage. Wheel gestures at a zoom limit
// (no change) did the same.
//
// Fix: the probe remembers the percentage of the last idle frame
// (the pre-gesture baseline) and latches a gesture as a "zoom
// gesture" only once the percentage has moved by one point or more
// from that baseline (pure helper zoomGestureMoved). Nothing is
// published, and no closing-frame value is pending, until the latch
// is set. The wheel path (first-publish hold, 160ms silence, 300ms
// cap), the one-point change rule and the HUD timing are unchanged.
// F21 (R5): the per-frame `new THREE.Vector3` when `controls` is
// null is replaced by one scratch vector held in a ref.
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = process.cwd();
let failures = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) failures++; };

const stubPlugin = {
  name: 'r5v1-stubs',
  setup(b) {
    const stubs = {
      react: 'export default { useRef: (v) => ({ current: v }), useEffect: () => {} };\n'
        + 'export const useRef = (v) => ({ current: v });\nexport const useEffect = () => {};',
      fiber: 'export const useFrame = () => {};\nexport const useThree = () => ({});',
      three: 'export class Vector3 {}\nexport class OrthographicCamera {}',
      hudState: 'export const hudDistanceFromOrthoZoom = () => 0;\n'
        + 'export const hudZoomPercent = () => 0;\nexport const publishHud = () => {};',
      i18n: 'export const t = (id) => id;',
    };
    b.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'stub' }));
    b.onResolve({ filter: /^@react-three\/fiber$/ }, () => ({ path: 'fiber', namespace: 'stub' }));
    b.onResolve({ filter: /^three(-stdlib)?$/ }, () => ({ path: 'three', namespace: 'stub' }));
    b.onResolve({ filter: /lib\/hudState$/ }, () => ({ path: 'hudState', namespace: 'stub' }));
    b.onResolve({ filter: /lib\/i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({ contents: stubs[args.path], loader: 'js' }));
  },
};

let probe = null;
const entry = 'scripts/.r5v1-entry.mjs';
writeFileSync(
  ROOT + '/' + entry,
  `export * from ${JSON.stringify(ROOT + '/components/AppSceneHudProbe.tsx')};\n`,
);
try {
  const bundled = await build({
    entryPoints: [ROOT + '/' + entry], bundle: true, format: 'esm',
    platform: 'node', write: false, logLevel: 'silent', plugins: [stubPlugin],
  });
  probe = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
} catch (err) {
  console.log('FAIL module load: ' + (err && err.message ? err.message : err));
  failures++;
} finally {
  rmSync(ROOT + '/' + entry, { force: true });
}

const moved = probe && probe.zoomGestureMoved;
check('the module exports the pure zoom-moved decision', typeof moved === 'function');

if (typeof moved === 'function') {
  check('unchanged percentage is not a zoom gesture', moved(100, 100) === false);
  check('a sub-point change is not a zoom gesture', moved(100, 100.4) === false);
  check('one point up is a zoom gesture', moved(100, 101) === true);
  check('one point down is a zoom gesture', moved(100, 99) === true);
  check('a first wheel notch (100 -> 105) is a zoom gesture', moved(100, 105) === true);
  check('no baseline: not a zoom gesture (the caller seeds the baseline)', moved(null, 120) === false);

  // Timeline replay of the component's gate (mirrors the source):
  // the latch decides whether the percentage becomes `pending` and
  // whether a publish is allowed.
  function replay({ baseline, percents }) {
    let latched = false; let pending = null; let published = 0;
    for (const p of percents) {
      if (!latched && moved(baseline, p)) latched = true;
      if (!latched) continue;
      pending = p;
      published += 1;
    }
    return { latched, pending, published };
  }
  const rotate = replay({ baseline: 100, percents: [100, 100, 100, 100, 100] });
  check('rotate / pan drag at constant zoom: never latched, nothing pending',
    rotate.latched === false && rotate.pending === null && rotate.published === 0);
  const click = replay({ baseline: 173, percents: [173, 173] });
  check('a plain click: never latched', click.latched === false && click.pending === null);
  const wheel = replay({ baseline: 100, percents: [105, 105, 110, 110] });
  check('wheel zoom: latched from the first frame and keeps reporting',
    wheel.latched === true && wheel.pending === 110 && wheel.published === 4);
  const jitter = replay({ baseline: 100, percents: [100, 100.4, 99.7, 100] });
  check('sub-point jitter during a drag stays unlatched', jitter.latched === false);
}

const src = readFileSync(ROOT + '/components/AppSceneHudProbe.tsx', 'utf8');
check('source: a baseline ref is kept from idle frames',
  src.includes('baselinePercentRef'));
check('source: the zoom latch ref exists and is reset on the closing frame',
  src.includes('zoomMovedRef') && src.includes('zoomMovedRef.current = false'));
check('source: pending value is only recorded after the latch',
  /if \(!zoomMovedRef\.current\) return;\s*pendingPercentRef\.current = percent;/.test(src));
check('source: the frame loop asks the pure moved decision',
  src.includes('zoomGestureMoved(baselinePercentRef.current, percent)'));
check('source: F21 — no per-frame Vector3 allocation in the frame loop',
  !src.includes('controls?.target ?? new THREE.Vector3') && src.includes('scratchTargetRef'));
check('source: first-publish hold and the closing-frame cap are intact',
  src.includes('firstPublishHeld({') && src.includes('publish it once so the gesture still reports its result'));

console.log(failures === 0 ? 'R5-V1: ALL PASS' : `R5-V1: ${failures} FAILURES`);
if (failures > 0) process.exit(1);

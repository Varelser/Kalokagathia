// WZ1-FIX dedicated checks: the wheel-zoom HUD first publish
// now waits for BOTH the two-frame value stability (the
// WHEEL-ZOOM-PROBE-FIX condition) AND a fixed window of wheel
// silence, because the first computed percentage is the first
// notch's own settled value (the dolly is stepwise and immediate)
// and the frame-count stability alone released it after ~33ms at
// 60fps, long before the next notch of a 150ms-spaced gesture
// (real-GPU WZ-1: first 128%, settled 173%, gap 45pt).
//
// The pure hold decision is exercised behaviourally against the
// real module (heavy imports stubbed — the component body never
// runs here); the component's frame loop is then replayed in a
// timeline simulation that calls the real decision function, so
// the WZ-1 / WZ-3 series are checked end to end at the logic
// level. The wiring is pinned structurally. The end-to-end
// browser contrast (base vs fixed) is covered by
// wz1-probe/probe-wz1.mini.mjs on the Mac mini (ANGLE Metal
// rehearsal); the decisive real-GPU re-run stays with the
// definition owner's stage-1 slot.
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = process.cwd();
let failures = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) failures++; };

/* ---------- load the real module with heavy imports stubbed ---------- */
const stubPlugin = {
  name: 'wz1-stubs',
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
const entry = 'scripts/.wz1-entry.mjs';
writeFileSync(
  ROOT + '/' + entry,
  `export { firstPublishHeld, FIRST_PUBLISH_WHEEL_SILENCE_MS, GESTURE_WINDOW_MS } from ${JSON.stringify(ROOT + '/components/AppSceneHudProbe.tsx')};\n`,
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

const held = probe && probe.firstPublishHeld;
check('the module exports the pure hold decision', typeof held === 'function');
check('wheel silence window is fixed at 160ms', probe && probe.FIRST_PUBLISH_WHEEL_SILENCE_MS === 160);
check('gesture window (max-wait cap) is 300ms', probe && probe.GESTURE_WINDOW_MS === 300);

if (held) {
  /* ---------- the hold decision, unit level ---------- */
  check('no hold once the first value is out',
    held({ lastPercent: 128, stableRun: 0, wheelSeen: true, lastWheelAt: 1000, now: 1000 }) === false);
  check('unstable value is held even with the silence satisfied',
    held({ lastPercent: null, stableRun: 0, wheelSeen: true, lastWheelAt: 0, now: 10000 }) === true);
  check('stable value inside the silence window is held',
    held({ lastPercent: null, stableRun: 1, wheelSeen: true, lastWheelAt: 1000, now: 1159 }) === true);
  check('stable value at exactly 160ms of silence is released',
    held({ lastPercent: null, stableRun: 1, wheelSeen: true, lastWheelAt: 1000, now: 1160 }) === false);
  check('pinch-only gesture keeps the stability-only hold',
    held({ lastPercent: null, stableRun: 1, wheelSeen: false, lastWheelAt: null, now: 42 }) === false);
  check('pinch-only gesture still holds an unstable value',
    held({ lastPercent: null, stableRun: 0, wheelSeen: false, lastWheelAt: null, now: 42 }) === true);

  /* ---------- timeline simulation of the component frame loop ---------- */
  // Mirrors the component: wheel events extend the gesture window
  // and stamp lastWheelAt; each active frame updates the stability
  // run and asks the real hold decision; the first inactive frame
  // publishes an unpublished pending value once (the cap).
  const FRAME = 50 / 3; // 60fps
  function simulate({ wheelTimes, percentAt, until = 2000 }) {
    let lastPercent = null, prevPercent = null, stableRun = 0, pending = null;
    let gestureUntil = 0, lastWheelAt = null, wheelSeen = false;
    const publishes = [];
    const wheels = [...wheelTimes].sort((a, b) => a - b);
    let wi = 0;
    let frame = 0;
    for (let t = 0; t <= until; t += FRAME, frame++) {
      while (wi < wheels.length && wheels[wi] <= t + 1e-9) {
        gestureUntil = wheels[wi] + probe.GESTURE_WINDOW_MS;
        lastWheelAt = wheels[wi];
        wheelSeen = true;
        wi++;
      }
      if (!(t < gestureUntil)) {
        if (pending !== null && (lastPercent === null || Math.abs(pending - lastPercent) >= 1)) {
          publishes.push({ t, percent: pending, route: 'closing' });
        }
        lastPercent = null; prevPercent = null; stableRun = 0; pending = null;
        lastWheelAt = null; wheelSeen = false;
        if (wi >= wheels.length) break;
        continue;
      }
      const percent = percentAt(t, frame);
      pending = percent;
      if (prevPercent !== null && Math.abs(percent - prevPercent) < 1) stableRun += 1; else stableRun = 0;
      prevPercent = percent;
      const isHeld = held({ lastPercent, stableRun, wheelSeen, lastWheelAt, now: t });
      if (!isHeld && (lastPercent === null || Math.abs(percent - lastPercent) >= 1)) {
        lastPercent = percent;
        publishes.push({ t, percent, route: 'gate' });
      }
    }
    return publishes;
  }

  // WZ-1: two notches 150ms apart at 60fps (128% then 173%).
  const wz1 = simulate({ wheelTimes: [0, 150], percentAt: (t) => (t < 150 ? 128 : 173) });
  check('WZ-1: the first notch value (128%) never publishes', wz1.every((p) => p.percent !== 128));
  check('WZ-1: the first publish is the settled value (173%)',
    wz1.length >= 1 && wz1[0].percent === 173);
  check('WZ-1: the first publish lands within 300ms of the last wheel',
    wz1.length >= 1 && wz1[0].t - 150 <= 300);
  check('WZ-1: the first publish waits out the silence window',
    wz1.length >= 1 && wz1[0].t - 150 >= 150);

  // Contrast: the stability-only path (the pre-fix rule, reached
  // here through the pinch branch) releases 128% on the second
  // frame — the silence leg is the difference.
  const wz1StabilityOnly = (() => {
    let prevPercent = null, stableRun = 0;
    for (let t = 0; t <= 200; t += FRAME) {
      const percent = t < 150 ? 128 : 173;
      if (prevPercent !== null && Math.abs(percent - prevPercent) < 1) stableRun += 1; else stableRun = 0;
      prevPercent = percent;
      if (!held({ lastPercent: null, stableRun, wheelSeen: false, lastWheelAt: null, now: t })) {
        return { t, percent };
      }
    }
    return null;
  })();
  check('contrast: stability alone would release 128% within two frames',
    wz1StabilityOnly !== null && wz1StabilityOnly.percent === 128 && wz1StabilityOnly.t <= 2 * FRAME + 1);

  // Single notch: the gesture reports its own settled value.
  const single = simulate({ wheelTimes: [0], percentAt: () => 128 });
  check('single notch: publishes its settled value (128%)',
    single.length >= 1 && single[0].percent === 128);
  check('single notch: publish waits for the silence window but lands within the cap',
    single.length >= 1 && single[0].t >= 150 && single[0].t <= 300);

  // WZ-3 continuous: small deltas every 16ms x40, value moving
  // every frame; nothing may publish during input, and the first
  // publish must land within 300ms of the last wheel.
  const wz3Wheels = Array.from({ length: 40 }, (_, i) => i * 16);
  const wz3Last = wz3Wheels[wz3Wheels.length - 1];
  const wz3 = simulate({
    wheelTimes: wz3Wheels,
    percentAt: (t) => 100 + 4 * wz3Wheels.filter((w) => w <= t + 1e-9).length,
  });
  check('WZ-3 continuous: nothing publishes while input keeps arriving',
    wz3.every((p) => p.t > wz3Last));
  check('WZ-3 continuous: the first publish lands within 300ms of the last wheel',
    wz3.length >= 1 && wz3[0].t - wz3Last <= 300);

  // WZ-3 spaced: notches every 100ms — the value steadies between
  // notches, so only the silence leg holds the first publish back
  // while input continues.
  const spacedWheels = Array.from({ length: 10 }, (_, i) => i * 100);
  const spacedLast = spacedWheels[spacedWheels.length - 1];
  const spaced = simulate({
    wheelTimes: spacedWheels,
    percentAt: (t) => 100 + 28 * spacedWheels.filter((w) => w <= t + 1e-9).length,
  });
  check('WZ-3 spaced (100ms): the silence leg holds the first publish during input',
    spaced.every((p) => p.t > spacedLast));
  check('WZ-3 spaced (100ms): the first publish lands within 300ms of the last wheel',
    spaced.length >= 1 && spaced[0].t - spacedLast <= 300);

  // Cap: the value never steadies after the last wheel (drift) —
  // the closing publish at the gesture window's end is the only
  // release, and it must still land within 300ms of the last wheel.
  const cap = simulate({
    wheelTimes: [0],
    percentAt: (t, frame) => 100 + 2 * frame,
    until: 600,
  });
  check('cap: an unsteady value is still published once, via the closing path',
    cap.length === 1 && cap[0].route === 'closing');
  check('cap: the closing publish lands within 300ms (+1 frame) of the last wheel',
    cap.length === 1 && cap[0].t <= 300 + FRAME);
}

/* ---------- structural pins on the wiring ---------- */
const src = readFileSync(ROOT + '/components/AppSceneHudProbe.tsx', 'utf8');
check('source: silence constant is named and fixed at 160',
  src.includes('FIRST_PUBLISH_WHEEL_SILENCE_MS = 160'));
check('source: gesture window constant is named and fixed at 300',
  src.includes('GESTURE_WINDOW_MS = 300'));
check('source: the wheel handler stamps the last wheel time',
  src.includes('lastWheelAtRef.current = now'));
check('source: the wheel handler extends the window by the named constant',
  src.includes('gestureUntilRef.current = now + GESTURE_WINDOW_MS'));
check('source: the frame loop asks the pure hold decision',
  src.includes('firstPublishHeld({'));
check('source: the closing publish (the cap) is intact',
  src.includes('publish it once so the gesture still reports its result'));
check('source: gesture state resets on the closing frame',
  src.includes('wheelSeenRef.current = false'));
check('source: the stale pre-dolly premise is gone from the header',
  !src.includes('still carry the pre-dolly radius') && !src.includes('can still show the pre-dolly radius'));
check('source: the corrected premise is recorded in the header',
  src.includes("the first computed percentage IS the first notch's"));

console.log(failures === 0 ? 'WZ1-FIX: ALL PASS' : `WZ1-FIX: ${failures} FAILURES`);
if (failures > 0) process.exit(1);

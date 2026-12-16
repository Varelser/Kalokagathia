// #293 FIX-TAKE-INTERP-AUTOROT — take playback ticks do not reset
// the accumulated auto-rotation.
//
// Design: showcase-stage1/design-293-take-interp-autorot-20261214.md.
// On the #292 form (issuing moved to the apply call sites), the
// playback effect of the Play tab's PerformanceSection applied
// every 50ms tick through the issuing onApplyConfig bridge, so a
// playing take's rotation speeds never accumulated past one tick
// (measured on the real receiver: the accumulation caps at exactly
// 3 frames — record-293-take-interp-autorot-confirmation-20261214).
// This unit splits the bridge: App provides a non-issuing variant
// (onApplyConfigSilent) next to onApplyConfig, and ONLY the
// playback effect's ticks use it. Playback start and loop-wrap
// base applies keep the issuing entry (a take is a new document
// there), scrub keeps it (a discrete user operation), and the
// deterministic export keeps it (out of scope, design section 2).
// The receiver, SceneGroup and the accumulation mechanics are
// unchanged.
//
// Pins (design section 5):
//   (1) playback tick applies do not advance the reset epoch;
//   (2) playback start and loop base applies still issue;
//   (3) scrub still issues;
//   (4) ticks issue in neither mode (interpolated / keyframe);
//   (5) under a tick sequence the accumulation keeps growing at
//       the take's speed (the confirmation record's control arm),
//       while the pre-#293 wiring pattern (issuing ticks) caps it
//       at exactly 3 frames (the record's playback arm).
//
// The tick/base distinction lives in React component wiring, which
// cannot be driven from node; as with #292, the behaviour of each
// wiring pattern is driven here against the real receiver and the
// real transition driver, and the wiring itself is pinned on the
// sources.
import { build } from 'esbuild';
import { readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, `.fix-take-interp-autorot-bundle-${process.pid}.mjs`);
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

const entry = join(ROOT, `.fix-take-interp-autorot-entry-${process.pid}.ts`);
writeFileSync(entry, `
export { createPresetMorphDriver } from './lib/usePresetTransition';
export {
  advanceSceneAutoRotation,
  createSceneAutoRotationResetCursor,
  getSceneAutoRotationResetEpoch,
  requestSceneAutoRotationReset,
} from './lib/sceneAutoRotationReset';
`);
await build({
  entryPoints: [entry], bundle: true, platform: 'node', format: 'esm',
  outfile: BUNDLE, logLevel: 'silent', external: ['react', 'react-dom'],
  define: { __LIBRARY_SCOPE__: '"private"' },
});
unlinkSync(entry);
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  createPresetMorphDriver,
  advanceSceneAutoRotation,
  createSceneAutoRotationResetCursor,
  getSceneAutoRotationResetEpoch,
  requestSceneAutoRotationReset,
} = M;

/* ---------------- corpus configs ---------------- */
const presetFiles = readdirSync(ROOT).filter((f) => /^(generated-presets|frontier-presets).*\.json$/.test(f)).sort();
const corpus = [];
for (const f of presetFiles) {
  const doc = JSON.parse(readFileSync(join(ROOT, f), 'utf8'));
  for (const p of doc.presets ?? []) corpus.push(p.config);
}
check('corpus loads (shipped presets)', corpus.length > 100, `only ${corpus.length}`);
const rotating = corpus.filter((c) => c.rotationSpeedX !== 0 && c.rotationSpeedY !== 0);
check('corpus has configs with non-zero rotation speeds', rotating.length >= 2, `only ${rotating.length}`);
const cfgA = rotating[0];
const cfgB = rotating[1] ?? rotating[0];

/* ---------------- fake driver environment ---------------- */
function makeEnv(seedConfig) {
  let latest = seedConfig;
  let nowValue = 1000;
  const rafQueue = new Map();
  let nextRafId = 1;
  const driver = createPresetMorphDriver({
    commitConfig: (c) => { latest = c; },
    setActivePresetId: () => {},
    setTransitioning: () => {},
    requestFrame: (cb) => { const id = nextRafId++; rafQueue.set(id, cb); return id; },
    cancelFrame: (id) => { rafQueue.delete(id); },
    now: () => nowValue,
    getLatestConfig: () => latest,
    setLatestConfig: (c) => { latest = c; },
  });
  return { driver };
}

const live = (acc, cursor, sx, sy) =>
  advanceSceneAutoRotation(acc, cursor, { rotationSpeedX: sx, rotationSpeedY: sy, isPlaying: true, detFrame: null });

// The two bridge bodies, simulated exactly as wired in App.tsx:
// the issuing entry requests a reset, then applies instantly; the
// silent variant (#293) applies instantly with no request.
function makeBridges(driver) {
  return {
    issuing: (cfg) => { requestSceneAutoRotationReset(); driver.applyInstant(cfg, null); },
    silent: (cfg) => { driver.applyInstant(cfg, null); },
  };
}

/* (1) + (4) tick applies through the silent entry never advance
 * the epoch — interpolated mode (an apply on every tick, configs
 * changing continuously) and keyframe mode (an apply only when
 * the frame index changes) alike. */
{
  const { driver } = makeEnv(cfgA);
  const { silent } = makeBridges(driver);
  const epochBefore = getSceneAutoRotationResetEpoch();
  for (let i = 0; i < 200; i++) silent(i % 2 === 0 ? cfgA : cfgB); // interpolated ticks
  check('(1)(4) interpolated playback ticks (silent entry) do not advance the reset epoch',
    getSceneAutoRotationResetEpoch() === epochBefore,
    `${epochBefore} -> ${getSceneAutoRotationResetEpoch()}`);
  let lastIndex = -2;
  for (let i = 0; i < 200; i++) {
    const index = Math.floor(i / 7); // keyframe index changes rarely
    if (index !== lastIndex) { lastIndex = index; silent(cfgB); }
  }
  check('(4) keyframe playback ticks (silent entry, index-gated) do not advance the reset epoch',
    getSceneAutoRotationResetEpoch() === epochBefore,
    `${epochBefore} -> ${getSceneAutoRotationResetEpoch()}`);
}

/* (2) playback start and loop-wrap base applies still issue:
 * each base apply through the issuing entry advances the epoch
 * by exactly one, and the accumulation restarts there. */
{
  const { driver } = makeEnv(cfgA);
  const { issuing } = makeBridges(driver);
  const acc = { x: 0, y: 0 };
  const cursor = createSceneAutoRotationResetCursor();
  for (let i = 0; i < 30; i++) live(acc, cursor, 0.002, 0.002);
  const epochBefore = getSceneAutoRotationResetEpoch();
  issuing(cfgA); // playback start: base apply
  check('(2) playback start base apply advances the epoch by exactly one',
    getSceneAutoRotationResetEpoch() === epochBefore + 1,
    `${epochBefore} -> ${getSceneAutoRotationResetEpoch()}`);
  live(acc, cursor, 0.002, 0.002);
  check('(2) the start base restarts the accumulation (first frame holds one frame of rotation)',
    near(acc.x, 0.002) && near(acc.y, 0.002), `${acc.x},${acc.y}`);
  for (let i = 0; i < 30; i++) live(acc, cursor, 0.002, 0.002);
  issuing(cfgA); // loop wrap: base apply again
  check('(2) loop-wrap base apply advances the epoch by exactly one more',
    getSceneAutoRotationResetEpoch() === epochBefore + 2,
    `${epochBefore} -> ${getSceneAutoRotationResetEpoch()}`);
  live(acc, cursor, 0.002, 0.002);
  check('(2) the loop base restarts the accumulation again',
    near(acc.x, 0.002) && near(acc.y, 0.002), `${acc.x},${acc.y}`);
}

/* (3) scrub still issues (a discrete user operation through the
 * issuing entry). */
{
  const { driver } = makeEnv(cfgA);
  const { issuing } = makeBridges(driver);
  const epochBefore = getSceneAutoRotationResetEpoch();
  issuing(cfgB); // scrub apply
  check('(3) a scrub apply (issuing entry) advances the epoch by exactly one',
    getSceneAutoRotationResetEpoch() === epochBefore + 1,
    `${epochBefore} -> ${getSceneAutoRotationResetEpoch()}`);
}

/* (5) a 10-second playback at 60fps with a tick every 50ms
 * (every 3rd frame), the confirmation record's setup: with
 * silent ticks the accumulation grows linearly at the take's
 * speed (the record's control arm); with issuing ticks (the
 * pre-#293 wiring) it caps at exactly 3 frames (the record's
 * playback arm). Speeds 0.002 and 0.01, as measured there. */
for (const speed of [0.002, 0.01]) {
  {
    const { driver } = makeEnv(cfgA);
    const { silent } = makeBridges(driver);
    const acc = { x: 0, y: 0 };
    const cursor = createSceneAutoRotationResetCursor();
    const epochBefore = getSceneAutoRotationResetEpoch();
    for (let f = 0; f < 600; f++) {
      if (f % 3 === 0) silent(cfgA);
      live(acc, cursor, speed, speed);
    }
    check(`(5) silent ticks at speed ${speed}: the epoch never advances across 600 frames`,
      getSceneAutoRotationResetEpoch() === epochBefore);
    check(`(5) silent ticks at speed ${speed}: accumulation grows linearly to 600 frames' worth (no cap)`,
      near(acc.x, 600 * speed, 1e-6) && near(acc.y, 600 * speed, 1e-6), `${acc.x},${acc.y}`);
    for (let f = 0; f < 60; f++) live(acc, cursor, speed, speed);
    check(`(5) silent ticks at speed ${speed}: after playback the grown accumulation simply continues`,
      near(acc.x, 660 * speed, 1e-6), `${acc.x}`);
  }
  {
    const { driver } = makeEnv(cfgA);
    const { issuing } = makeBridges(driver);
    const acc = { x: 0, y: 0 };
    const cursor = createSceneAutoRotationResetCursor();
    let maxAcc = 0;
    for (let f = 0; f < 600; f++) {
      if (f % 3 === 0) issuing(cfgA);
      live(acc, cursor, speed, speed);
      if (acc.x > maxAcc) maxAcc = acc.x;
    }
    check(`(5) contrast (pre-#293 issuing ticks) at speed ${speed}: accumulation caps at exactly 3 frames`,
      near(maxAcc, 3 * speed, 1e-9) && acc.x <= 3 * speed + 1e-12, `max=${maxAcc}, final=${acc.x}`);
  }
}

/* Wiring pins: the bridge split and the playback effect. */
{
  const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
  const countCalls = (src) => [...src.matchAll(/requestSceneAutoRotationReset\(\)/g)].length;

  const app = read('App.tsx');
  const bridgeStart = app.indexOf('onApplyConfig: (nextConfig: ParticleConfig) => {');
  const bridge = app.slice(bridgeStart, bridgeStart + 160);
  check('pin: App\u2019s onApplyConfig bridge still requests the reset, then applies instantly',
    bridge.includes('requestSceneAutoRotationReset();') && bridge.includes('applyConfigInstant(nextConfig, null);'),
    bridge.slice(0, 120));
  const silentStart = app.indexOf('onApplyConfigSilent: (nextConfig: ParticleConfig) => {');
  check('pin: App provides the non-issuing bridge variant (onApplyConfigSilent)', silentStart >= 0);
  const silentBridge = silentStart >= 0 ? app.slice(silentStart, silentStart + 160) : '';
  check('pin: the silent bridge applies instantly with NO reset request',
    silentBridge.includes('applyConfigInstant(nextConfig, null);') && !silentBridge.includes('requestSceneAutoRotationReset'),
    silentBridge.slice(0, 120));
  check('pin: App\u2019s total reset requests stay at #292\u2019s eight (the variant adds none)',
    countCalls(app) === 8, `found ${countCalls(app)}`);

  check('pin: ControlPanelContentProps declares onApplyConfigSilent',
    read('components/controlPanelTabsShared.tsx').includes('onApplyConfigSilent?: (config: ParticleConfig) => void;'));
  check('pin: the ControlPanel props type declares onApplyConfigSilent',
    read('components/controlPanelTypes.ts').includes('onApplyConfigSilent?: (config: ParticleConfig) => void;'));
  check('pin: ControlPanel passes the silent variant through',
    read('components/ControlPanel.tsx').includes('onApplyConfigSilent={props.onApplyConfigSilent}'));
  check('pin: the Play tab passes the silent variant to PerformanceSection',
    read('components/controlPanelPlayTab.tsx').includes(
      '<PerformanceSection config={props.config} onApplyConfig={props.onApplyConfig} onApplyConfigSilent={props.onApplyConfigSilent} />'));

  const render = read('components/controlPanelPlayTabRender.tsx');
  check('pin: PerformanceSection accepts the silent variant prop',
    render.includes("onApplyConfigSilent?: ControlPanelContentProps['onApplyConfigSilent'];")
      && render.includes('}> = ({ config, onApplyConfig, onApplyConfigSilent }) => {'));
  const effectStart = render.indexOf('if (!isPlaying || !take || !onApplyConfig) return;');
  const effectEnd = render.indexOf('}, [isPlaying, take, loop, onApplyConfig, onApplyConfigSilent, interpolate]);');
  check('pin: the playback effect subscribes to the silent variant', effectStart >= 0 && effectEnd > effectStart);
  const effect = effectStart >= 0 && effectEnd > effectStart ? render.slice(effectStart, effectEnd) : '';
  check('pin: ticks resolve to the silent variant (fallback to the issuing entry only when unwired)',
    effect.includes('const applyTick = onApplyConfigSilent ?? onApplyConfig;'));
  check('pin: the interpolated tick applies through the silent path',
    effect.includes('applyTick(reconstructInterpolatedAt(take, t))'));
  check('pin: the keyframe tick applies through the silent path',
    effect.includes('applyTick(reconstructAt(take, t))'));
  check('pin: no tick inside the playback effect applies through the issuing entry',
    !effect.includes('onApplyConfig(reconstruct'));
  check('pin: start and loop base applies inside the effect keep the issuing entry (exactly two)',
    [...effect.matchAll(/onApplyConfig\(take\.base\)/g)].length === 2,
    `found ${[...effect.matchAll(/onApplyConfig\(take\.base\)/g)].length}`);
  check('pin: scrub keeps the issuing entry',
    render.includes('onApplyConfig(interpolate ? reconstructInterpolatedAt(take, value) : reconstructAt(take, value));'));
  check('pin: the deterministic export keeps the issuing entry (out of scope, design section 2)',
    render.includes('applyAt: (tSec: number) => onApplyConfig(reconstructInterpolatedAt(take, Math.max(0, (tSec - warmupSeconds) * 1000)))'));

  // Non-regression of the neighbouring #292 wiring this unit
  // must not disturb: the kiosk judgment point and the sequence
  // playback call sites keep issuing from their own files.
  check('pin: the transition still never references the reset request (#292)',
    !read('lib/usePresetTransition.ts').includes('requestSceneAutoRotationReset'));
  check('pin: kiosk advance still issues from its own file (#292 judgment point untouched)',
    countCalls(read('lib/useKioskMode.ts')) === 1);
  check('pin: sequence playback helpers still issue at their four call sites (#292)',
    countCalls(read('lib/sequencePlaybackHelpers.ts')) === 4);
}

console.log(`\n${checks} checks, ${failures} failures`);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

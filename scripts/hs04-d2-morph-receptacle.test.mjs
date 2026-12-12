// HS04-D2-MORPH-RECEPTACLE tests.
//
// Run on Mac mini inside the unit's isolated tree:
//   node scripts/hs04-d2-morph-receptacle.test.mjs
//
// The morph driver (lib/usePresetTransition.ts) is framework-free:
// the test injects a fake rAF + clock and records every app-state
// commit. Yardsticks:
//   T1 per-tick composite identity: at every sampled progress, the
//      overlay-composed config (app-state `from` ⊕ morph patch)
//      deep-equals the legacy per-tick interpolated config, with
//      numbers bit-identical — for crossfade and shaped morphs,
//      across shipped-preset pairs (HS-04 corpus).
//   T2 completion: zero app-state commits during the morph, exactly
//      one commit at completion, carrying `to` verbatim.
//   T3 interruption: a second morph (or stop) materializes the
//      current intermediate into app state exactly once, and the
//      value deep-equals the legacy intermediate at that progress.
//   T4 instant apply mid-morph: patch cleared, exactly one commit
//      (the normalized target), no materialize commit.
//   T5 DEM epoch bumps: exactly one per morph start and per instant
//      apply, as in the legacy hook.
import { build } from 'esbuild';
import { readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, `.hs04-d2-test-bundle-${process.pid}.mjs`);
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures++;
};

const entry = join(ROOT, '.hs04-d2-test-entry.ts');
writeFileSync(entry, `
export { createPresetMorphDriver } from './lib/usePresetTransition';
export { interpolateConfig, normalizeConfig, applyTransitionEasing, DEFAULT_SEQUENCE_EASING } from './lib/appState';
export { interpolateConfigShaped } from './lib/appStateInterpolation';
export { getLiveConfigStore } from './lib/liveConfigOverlay';
export { resolveTransitionShape } from './lib/transitionShape';
export { grainsDemConfigEpochValue } from './lib/gpgpuGrains';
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
  interpolateConfig,
  normalizeConfig,
  applyTransitionEasing,
  DEFAULT_SEQUENCE_EASING,
  interpolateConfigShaped,
  getLiveConfigStore,
  resolveTransitionShape,
  grainsDemConfigEpochValue,
} = M;

function deepEqual(a, b, path = '') {
  if (Object.is(a, b)) return null;
  if (typeof a === 'number' && typeof b === 'number') return `${path}: ${a} !== ${b}`;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${path}: array length ${a.length} !== ${b.length}`;
    for (let i = 0; i < a.length; i++) {
      const r = deepEqual(a[i], b[i], `${path}[${i}]`);
      if (r) return r;
    }
    return null;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      const r = deepEqual(a[k], b[k], path ? `${path}.${k}` : k);
      if (r) return r;
    }
    return null;
  }
  return `${path}: ${String(a)} !== ${String(b)}`;
}

/* ---------------- corpus ---------------- */
const presetFiles = readdirSync(ROOT).filter((f) => /^(generated-presets|frontier-presets).*\.json$/.test(f)).sort();
const corpus = [];
for (const f of presetFiles) {
  const doc = JSON.parse(readFileSync(join(ROOT, f), 'utf8'));
  for (const p of doc.presets ?? []) corpus.push(p.config);
}
check('corpus loads (shipped presets)', corpus.length > 100, `only ${corpus.length}`);

/* ---------------- fake environment ---------------- */
function makeEnv(seedConfig) {
  const store = getLiveConfigStore();
  const commits = [];
  let latest = seedConfig;
  let transitioning = null;
  // The driver bumps the real DEM epoch counter (as the legacy hook
  // did); observe it through the counter itself, relative to the
  // value at environment creation.
  const epochBase = grainsDemConfigEpochValue();
  let activePreset = undefined;
  let nowValue = 1000;
  const rafQueue = new Map();
  let nextRafId = 1;
  const driver = createPresetMorphDriver({
    commitConfig: (c) => { commits.push(c); latest = c; store.setBaseConfig(c); },
    setActivePresetId: (id) => { activePreset = id; },
    setTransitioning: (on) => { transitioning = on; },
    requestFrame: (cb) => { const id = nextRafId++; rafQueue.set(id, cb); return id; },
    cancelFrame: (id) => { rafQueue.delete(id); },
    now: () => nowValue,
    getLatestConfig: () => latest,
    setLatestConfig: (c) => { latest = c; },
  });
  store.setBaseConfig(seedConfig);
  return {
    store, driver, commits,
    get latest() { return latest; },
    get transitioning() { return transitioning; },
    get epochBumps() { return grainsDemConfigEpochValue() - epochBase; },
    get activePreset() { return activePreset; },
    setNow: (v) => { nowValue = v; },
    frame: (t) => {
      const cbs = [...rafQueue.values()];
      rafQueue.clear();
      for (const cb of cbs) cb(t);
    },
    pendingFrames: () => rafQueue.size,
  };
}

/* ---------------- T1/T2 crossfade morph, full run ---------------- */
{
  const from = corpus[0];
  const to = corpus[1];
  const env = makeEnv(normalizeConfig(from));
  const legacyFrom = normalizeConfig(env.latest);
  const legacyTo = normalizeConfig(to);
  env.driver.applyMorph(to, 2, 'preset-b');
  check('T5 morph start bumps the DEM epoch exactly once', env.epochBumps === 1, `bumps=${env.epochBumps}`);
  check('T2 no commit at morph start', env.commits.length === 0, `commits=${env.commits.length}`);
  let mismatch = null;
  for (let i = 0; i <= 10; i++) {
    const t = 1000 + i * 200;
    env.frame(t);
    const p = Math.min(1, (t - 1000) / 2000);
    const eased = applyTransitionEasing(p, DEFAULT_SEQUENCE_EASING);
    // At p = 1 the legacy tick commits interpolate(1) and then `to`
    // verbatim in the same tick; the end state is `to` (lerp at
    // exactly 1 can differ from `to` by an ulp), so the twin's end
    // state is `to` as well.
    const legacy = p >= 1 ? legacyTo : interpolateConfig(legacyFrom, legacyTo, eased);
    const bad = deepEqual(env.store.getComposedConfig(), legacy);
    if (bad) { mismatch = `step ${i}: ${bad}`; break; }
    if (p < 1 && env.commits.length !== 0) { mismatch = `commit during morph at step ${i}`; break; }
  }
  check('T1 composed deep-equals legacy interpolation at every tick (crossfade)', !mismatch, mismatch ?? '');
  check('T2 completion commits exactly once', env.commits.length === 1, `commits=${env.commits.length}`);
  check('T2 completion commit is `to` verbatim', env.commits.length === 1 && deepEqual(env.commits[0], legacyTo) === null);
  check('T2 transitioning cleared at completion', env.transitioning === false);
  check('T2 morph patch cleared at completion', Object.keys(env.store.getChannelPatch('morph')).length === 0);
  env.driver.dispose();
}

/* ---------------- T1 shaped morph ---------------- */
{
  const from = corpus[2];
  const shapedTo = { ...corpus[3], presetTransitionShape: 'wipe' };
  const shape = resolveTransitionShape(shapedTo.presetTransitionShape);
  check('T1 shaped fixture resolves to a non-crossfade shape', shape !== 'crossfade', `shape=${shape}`);
  if (shape !== 'crossfade') {
    const env = makeEnv(normalizeConfig(from));
    const legacyFrom = normalizeConfig(env.latest);
    const legacyTo = normalizeConfig(shapedTo);
    env.driver.applyMorph(shapedTo, 2, null);
    let mismatch = null;
    for (let i = 0; i <= 10; i++) {
      const t = 1000 + i * 200;
      env.frame(t);
      const p = Math.min(1, (t - 1000) / 2000);
      const eased = applyTransitionEasing(p, DEFAULT_SEQUENCE_EASING);
      const legacy = p >= 1 ? legacyTo : interpolateConfigShaped(legacyFrom, legacyTo, eased, shape);
      const bad = deepEqual(env.store.getComposedConfig(), legacy);
      if (bad) { mismatch = `step ${i}: ${bad}`; break; }
    }
    check('T1 composed deep-equals legacy interpolation at every tick (shaped)', !mismatch, mismatch ?? '');
    check('T2 shaped completion commits exactly once with `to`', env.commits.length === 1 && deepEqual(env.commits[0], legacyTo) === null,
      `commits=${env.commits.length}`);
    env.driver.dispose();
  }
}

/* ---------------- T3 interruption by a second morph ---------------- */
{
  const from = corpus[4];
  const mid = corpus[5];
  const target = corpus[6];
  const env = makeEnv(normalizeConfig(from));
  const legacyFrom = normalizeConfig(env.latest);
  const legacyMid = normalizeConfig(mid);
  env.driver.applyMorph(mid, 2, null);
  env.frame(1000);
  env.frame(1200);
  env.frame(1400); // progress 0.2 -> wait: (1400-1000)/2000 = 0.2
  const easedAtInterrupt = applyTransitionEasing(0.2, DEFAULT_SEQUENCE_EASING);
  const legacyIntermediate = interpolateConfig(legacyFrom, legacyMid, easedAtInterrupt);
  env.setNow(1400);
  env.driver.applyMorph(target, 2, null);
  check('T3 interruption materializes exactly one commit', env.commits.length === 1, `commits=${env.commits.length}`);
  check('T3 materialized commit deep-equals the legacy intermediate',
    env.commits.length === 1 && deepEqual(env.commits[0], legacyIntermediate) === null,
    env.commits.length === 1 ? (deepEqual(env.commits[0], legacyIntermediate) ?? '') : '');
  // The second morph now runs from normalizeConfig(intermediate).
  const legacyFrom2 = normalizeConfig(legacyIntermediate);
  const legacyTarget = normalizeConfig(target);
  let mismatch = null;
  for (let i = 0; i <= 10; i++) {
    const t = 1400 + i * 200;
    env.frame(t);
    const p = Math.min(1, (t - 1400) / 2000);
    const eased = applyTransitionEasing(p, DEFAULT_SEQUENCE_EASING);
    const legacy = p >= 1 ? legacyTarget : interpolateConfig(legacyFrom2, legacyTarget, eased);
    const bad = deepEqual(env.store.getComposedConfig(), legacy);
    if (bad) { mismatch = `step ${i}: ${bad}`; break; }
  }
  check('T3 second morph tracks its legacy twin from the materialized start', !mismatch, mismatch ?? '');
  check('T3 second morph completes with a single further commit', env.commits.length === 2 && deepEqual(env.commits[1], legacyTarget) === null,
    `commits=${env.commits.length}`);
  env.driver.dispose();
}

/* ---------------- T3b stop mid-morph ---------------- */
{
  const from = corpus[7];
  const to = corpus[8];
  const env = makeEnv(normalizeConfig(from));
  const legacyFrom = normalizeConfig(env.latest);
  const legacyTo = normalizeConfig(to);
  env.driver.applyMorph(to, 2, null);
  env.frame(1000);
  env.frame(1600); // progress 0.3
  const eased = applyTransitionEasing(0.3, DEFAULT_SEQUENCE_EASING);
  const legacyIntermediate = interpolateConfig(legacyFrom, legacyTo, eased);
  env.driver.stop();
  check('T3b stop materializes the intermediate exactly once',
    env.commits.length === 1 && deepEqual(env.commits[0], legacyIntermediate) === null,
    `commits=${env.commits.length} ${env.commits.length ? (deepEqual(env.commits[0], legacyIntermediate) ?? '') : ''}`);
  check('T3b stop clears transitioning and the patch',
    env.transitioning === false && Object.keys(env.store.getChannelPatch('morph')).length === 0);
  env.driver.dispose();
}

/* ---------------- T4 instant apply mid-morph ---------------- */
{
  const from = corpus[9];
  const to = corpus[10];
  const instant = corpus[11];
  const env = makeEnv(normalizeConfig(from));
  env.driver.applyMorph(to, 2, null);
  env.frame(1000);
  env.frame(1200);
  const bumpsBefore = env.epochBumps;
  env.driver.applyInstant(instant, 'preset-x');
  check('T4 instant commits exactly once (no materialize commit)', env.commits.length === 1, `commits=${env.commits.length}`);
  check('T4 instant commit is the normalized target',
    env.commits.length === 1 && deepEqual(env.commits[0], normalizeConfig(instant)) === null);
  check('T4 instant clears the morph patch and transitioning',
    Object.keys(env.store.getChannelPatch('morph')).length === 0 && env.transitioning === false);
  check('T5 instant bumps the DEM epoch exactly once', env.epochBumps === bumpsBefore + 1, `bumps=${env.epochBumps}`);
  check('T4 no frames remain queued after instant', env.pendingFrames() === 0);
  env.driver.dispose();
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures === 0 ? 0 : 1);

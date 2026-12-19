// FIX #443 (FIX-RENDER-PHASE-PUBLISH) tests — the render-phase
// publish of the shared live-config store is removed: a render-pass
// evaluation only *stages* its temporal patch, and the publish is
// flushed after commit (layout effect in the hook) by
// DeferredLivePublish (lib/liveConfigOverlay.ts).
//
// Design: showcase-stage1/registration-443-fix-render-phase-publish-20261218.md
// Identification: ~/workspace/exp185-staging/EXP185_RECORD.md §4.5/§6
// (modulation state on the real GPU: 432 of 459 structural-version
// advances originated in the render-pass evaluation; disabling only
// the render-phase publish made the advances and the React
// render-phase warning disappear).
//
// Run on Mac mini inside the unit's isolated tree:
//   node scripts/fix-render-phase-publish.test.mjs
//
// Coverage, mapped to the design's §3 conditions:
//   S1 source shape: the hook's render pass stages (never calls the
//      immediate evaluate), a no-deps layout effect flushes, the
//      tick path still publishes immediately, and no diagnostic
//      flag (__kalo185…) exists in the shipped sources (§3-5).
//   P0 livePatchesEqual: field-wise Object.is identity of patches.
//   B1 (§3-2) staging touches nothing: no store write, no version
//      advance, no notification while staged; the flush publishes
//      exactly once and advances the structural version exactly
//      once for a structural difference.
//   B2 (§3-2) an identical re-evaluation flushes to nothing: no
//      publish, no patch-version advance, no notification.
//   B3 (§3-2/§3-4) a continuous-only staged patch publishes without
//      a structural-version advance and mutates the composed
//      config in place (identity stable), as the legacy publish did.
//   B4 (§3-3) the final staged evaluation is delivered by the
//      flush even when nothing ever stages again (input stopped);
//      a second flush is a no-op.
//   B5 (§3-1/§3-4) over a patch series that includes the EXP185
//      boundary-crossing alternation (structural patch in/out) and
//      a real temporal evaluation series, the deferred flow's
//      subscriber-observed series of distinct composed configs and
//      the final published config deep-equal the legacy immediate
//      flow's, and no notification ever fires while a patch is
//      being staged.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, `.fix-render-phase-publish-bundle-${process.pid}.mjs`);
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures++;
};

/* ---------------- S1 source shape ---------------- */
const hookSrc = readFileSync(join(ROOT, 'components/useAppSceneTemporalConfig.ts'), 'utf8');
const overlaySrc = readFileSync(join(ROOT, 'lib/liveConfigOverlay.ts'), 'utf8');
check('S1 no diagnostic publish flag in the hook source', !/__kalo185/.test(hookSrc));
check('S1 no diagnostic publish flag in the overlay source', !/__kalo185/.test(overlaySrc));
const renderPassSeg = hookSrc.slice(hookSrc.indexOf('// Render pass:'), hookSrc.indexOf('// Commit phase'));
check('S1 render pass stages the evaluation', renderPassSeg.includes('deferredPublish.stage(computeTemporalPatch())'));
check('S1 render pass never calls the immediate evaluate', !renderPassSeg.includes('evaluate()'));
check('S1 render pass never publishes directly', !renderPassSeg.includes('setChannelPatch'));
const commitSeg = hookSrc.slice(hookSrc.indexOf('// Commit phase'), hookSrc.indexOf('// Structural changes'));
check('S1 a layout effect flushes after commit', /useLayoutEffect\(\(\) => \{\s*deferredPublish\.flush\(\);/.test(commitSeg));
const tickSeg = hookSrc.slice(hookSrc.indexOf('// Tick loop:'), hookSrc.indexOf('// Sequence clock publishes'));
check('S1 tick loop still publishes via the immediate evaluate', tickSeg.includes('evaluate();'));
check('S1 the immediate evaluate still publishes to the store', /const evaluate = React\.useCallback\(\(\) => \{\s*store\.setChannelPatch\('temporal', computeTemporalPatch\(\)\);/.test(hookSrc));

/* ---------------- bundle the store machinery ---------------- */
const entry = join(ROOT, `.fix-render-phase-publish-entry-${process.pid}.ts`);
writeFileSync(entry, `
export { LiveConfigStore, DeferredLivePublish, diffConfigPatch, livePatchesEqual } from './lib/liveConfigOverlay';
export { applyTemporalProfiles } from './lib/temporalProfiles';
`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
unlinkSync(entry);
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { LiveConfigStore, DeferredLivePublish, diffConfigPatch, livePatchesEqual, applyTemporalProfiles } = M;

/* ---------------- P0 patch identity ---------------- */
check('P0 empty patches are equal', livePatchesEqual({}, {}));
check('P0 same keys and values are equal', livePatchesEqual({ a: 1, b: 'x' }, { b: 'x', a: 1 }));
check('P0 a moved value is not equal', !livePatchesEqual({ a: 1 }, { a: 2 }));
check('P0 a dropped key is not equal', !livePatchesEqual({ a: 1, b: 2 }, { a: 1 }));
check('P0 an added key is not equal', !livePatchesEqual({ a: 1 }, { a: 1, b: 2 }));
check('P0 NaN values compare by Object.is', livePatchesEqual({ a: NaN }, { a: NaN }));

/* ---------------- helpers ---------------- */
const baseConfig = () => ({
  layer2Enabled: true,
  layer2Count: 1200,
  layer2BaseSize: 2.0,
  layer2Complexity: 4,
  layer3Enabled: false,
});
function deepEqualConfig(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if (!Object.is(a[k], b[k])) return false;
  return true;
}
function observe(store) {
  const log = { notifies: 0, versionsAtNotify: [] };
  store.subscribe(() => {
    log.notifies++;
    log.versionsAtNotify.push(store.getStructuralVersion());
  });
  return log;
}

/* ---------------- B1 staging isolation + single publish ---------------- */
{
  const store = new LiveConfigStore();
  const base = baseConfig();
  store.setBaseConfig(base);
  const log = observe(store);
  const deferred = new DeferredLivePublish(store, 'temporal');
  const version0 = store.getStructuralVersion();
  const patchVersion0 = store.getPatchVersion('temporal');

  deferred.stage({ layer2Count: 1500 });
  check('B1 staging does not notify', log.notifies === 0, `${log.notifies}`);
  check('B1 staging does not advance the structural version', store.getStructuralVersion() === version0);
  check('B1 staging does not advance the patch version', store.getPatchVersion('temporal') === patchVersion0);
  check('B1 staging leaves the published patch untouched', livePatchesEqual(store.getChannelPatch('temporal'), {}));
  check('B1 staging leaves the composed config untouched', store.getComposedConfig() === base);
  check('B1 the staged patch stays readable for the render preview', deferred.stagedPatch !== null && deferred.stagedPatch.layer2Count === 1500);

  const published = deferred.flush();
  check('B1 flush reports the publish', published === true);
  check('B1 flush advances the structural version exactly once', store.getStructuralVersion() === version0 + 1,
    `${version0} -> ${store.getStructuralVersion()}`);
  check('B1 flush delivers the staged value', store.getComposedConfig().layer2Count === 1500);
  check('B1 the stage is cleared by the flush', deferred.stagedPatch === null);
}

/* ---------------- B2 identical re-evaluation publishes nothing ---------------- */
{
  const store = new LiveConfigStore();
  store.setBaseConfig(baseConfig());
  const deferred = new DeferredLivePublish(store, 'temporal');
  deferred.stage({ layer2Count: 1500 });
  deferred.flush();
  const log = observe(store);
  const version = store.getStructuralVersion();
  const patchVersion = store.getPatchVersion('temporal');

  deferred.stage({ layer2Count: 1500 }); // same content, fresh object
  const published = deferred.flush();
  check('B2 identical staged patch is not published', published === false);
  check('B2 no notification for the identical result', log.notifies === 0, `${log.notifies}`);
  check('B2 structural version does not advance', store.getStructuralVersion() === version);
  check('B2 patch version does not advance', store.getPatchVersion('temporal') === patchVersion);
}

/* ---------------- B3 continuous-only publish ---------------- */
{
  const store = new LiveConfigStore();
  store.setBaseConfig(baseConfig());
  const deferred = new DeferredLivePublish(store, 'temporal');
  deferred.stage({ layer2Count: 1500 });
  deferred.flush();
  const composedBefore = store.getComposedConfig();
  const version = store.getStructuralVersion();

  deferred.stage({ layer2Count: 1500, layer2BaseSize: 3.25 });
  const published = deferred.flush();
  check('B3 continuous-only difference is published', published === true);
  check('B3 continuous-only publish does not advance the structural version', store.getStructuralVersion() === version);
  check('B3 composed identity is stable (mutated in place)', store.getComposedConfig() === composedBefore);
  check('B3 composed carries the continuous value', store.getComposedConfig().layer2BaseSize === 3.25);
}

/* ---------------- B4 final delivery after input stops ---------------- */
{
  const store = new LiveConfigStore();
  const base = baseConfig();
  store.setBaseConfig(base);
  const deferred = new DeferredLivePublish(store, 'temporal');
  deferred.stage({ layer2Complexity: 6 });
  deferred.flush();
  // Input stops here: one last evaluation is staged and nothing
  // ever stages again. The commit-phase flush must still deliver.
  deferred.stage({ layer2Complexity: 9 });
  const published = deferred.flush();
  check('B4 the final staged evaluation is delivered', published === true);
  check('B4 composed reflects the final evaluation', store.getComposedConfig().layer2Complexity === 9);
  check('B4 a second flush is a no-op', deferred.flush() === false);
  check('B4 flush with nothing staged is a no-op', new DeferredLivePublish(store, 'temporal').flush() === false);
}

/* ---------------- B5 series equivalence with the legacy flow ---------------- */
function runLegacy(base, patches) {
  const store = new LiveConfigStore();
  store.setBaseConfig(base);
  const series = [];
  let lastSnapshot = null;
  for (const patch of patches) {
    store.setChannelPatch('temporal', patch);
    const composed = store.getComposedConfig();
    const snapshot = composed === base ? { __base: true } : { ...composed };
    if (!lastSnapshot || !deepEqualConfig(snapshot, lastSnapshot)) series.push(snapshot);
    lastSnapshot = snapshot;
  }
  return { series, final: store.getComposedConfig(), version: store.getStructuralVersion() };
}
function runDeferred(base, patches) {
  const store = new LiveConfigStore();
  store.setBaseConfig(base);
  const deferred = new DeferredLivePublish(store, 'temporal');
  const series = [];
  let lastSnapshot = null;
  let notifiesWhileStaging = 0;
  let staging = false;
  store.subscribe(() => { if (staging) notifiesWhileStaging++; });
  for (const patch of patches) {
    staging = true;
    deferred.stage(patch);
    staging = false;
    deferred.flush();
    const composed = store.getComposedConfig();
    const snapshot = composed === base ? { __base: true } : { ...composed };
    if (!lastSnapshot || !deepEqualConfig(snapshot, lastSnapshot)) series.push(snapshot);
    lastSnapshot = snapshot;
  }
  return { series, final: store.getComposedConfig(), version: store.getStructuralVersion(), notifiesWhileStaging };
}
function seriesEqual(a, b) {
  if (a.length !== b.length) return `length ${a.length} vs ${b.length}`;
  for (let i = 0; i < a.length; i++) {
    if (!deepEqualConfig(a[i], b[i])) return `index ${i}`;
  }
  return null;
}
{
  // The EXP185 alternation shape: a structural key's patch flips
  // in and out as the modulation value crosses its integer step,
  // with a duplicate evaluation in between (identical result).
  const base = baseConfig();
  const patches = [
    { layer2Complexity: 5 },
    {},
    { layer2Complexity: 5 },
    { layer2Complexity: 5 },
    { layer2Complexity: 7, layer2BaseSize: 1.5 },
    {},
  ];
  const legacy = runLegacy(base, patches);
  const deferred = runDeferred(base, patches);
  const mismatch = seriesEqual(legacy.series, deferred.series);
  check('B5 distinct composed series match the legacy flow (alternation)', mismatch === null, mismatch ?? '');
  check('B5 final published config matches the legacy flow', deepEqualConfig(legacy.final, deferred.final));
  check('B5 structural version ends where the legacy flow ends', legacy.version === deferred.version,
    `${legacy.version} vs ${deferred.version}`);
  check('B5 no notification fires while a patch is being staged', deferred.notifiesWhileStaging === 0);
}
{
  // A real evaluation series: temporal 'growth' (rounded counts —
  // structural) over the HS-04 sample times, patches built with
  // the store's own diff, exactly as the hook computes them.
  const base = {
    ...baseConfig(),
    layer2TemporalProfile: 'growth',
    layer2TemporalStrength: 1,
    layer2TemporalSpeed: 1.3,
  };
  const patches = [0, 0.37, 1.9, 4.2, 11.75].map((t) => diffConfigPatch(base, applyTemporalProfiles(base, t, true)));
  const legacy = runLegacy(base, patches);
  const deferred = runDeferred(base, patches);
  const mismatch = seriesEqual(legacy.series, deferred.series);
  check('B5 distinct composed series match the legacy flow (temporal/growth)', mismatch === null, mismatch ?? '');
  check('B5 final published config matches (temporal/growth)', deepEqualConfig(legacy.final, deferred.final));
  check('B5 the growth series actually moves structural values', legacy.version > 0, `version ${legacy.version}`);
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures === 0 ? 0 : 1);

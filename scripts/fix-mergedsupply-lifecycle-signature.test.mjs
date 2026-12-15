// FIX-MERGEDSUPPLY-LIFECYCLE-SIGNATURE — dedicated tests.
//
// The defect: the merged supply plan (lib/gpgpuMergedSupply.ts)
// is the single resolution point for "the merged supply
// stands", cached by mergedSignature. The plan's own
// computation reads the lifecycle-merged rule list
// (buildRuleEvalFragment over resolveLiveRulesWithLifecycle),
// so a lifecycle-only edit — adding or removing a daemon
// (kill) through the lifecycle panel, which updates
// gpgpuLifecycle alone — can flip whether the REP stands,
// and with it whether the plan stands. But mergedSignature
// omitted gpgpuLifecycle, so the single-entry plan cache kept
// returning the pre-edit plan: the merged supply silently
// never engaged (scene B), or a stale plan kept standing
// after the REP was gone (scene A), for every consumer,
// including the per-frame uniform supplies that re-ask every
// frame. No other path invalidates the cache.
//
// The fix: one signature ingredient (config.gpgpuLifecycle)
// plus the slice type field. Part 1 pins the signature's
// ingredient set (the new ingredient present, every prior
// ingredient kept). Part 2 pins the cache's discipline
// (still a cache; keys the plan does not read still do not
// move it). Part 3 pins the behaviour with the real lib:
// the plan follows lifecycle-only edits in both directions
// and agrees with a fresh, uncached recomputation of the
// plan's own inputs at every step of an alternating
// sequence.
//
// This supersedes the observation pin in
// fix-g3-vel-lifecycle-deps.test.mjs Part 3 (f), which
// recorded the pre-fix behaviour and stated it was expected
// to be revisited if the lib signature were ever fixed.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fmls-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { resolveMergedSupplyPlan, mergedSupplyActive, liveRepFragmentStands } from './lib/gpgpuMergedSupply.ts';
      export { getColumnSupply } from './lib/gpgpuPathAssets.ts';
      export { buildRuleEvalFragment } from './lib/gpgpuParticleRulesLive.ts';
      export { resolveLiveRulesWithLifecycle } from './lib/gpgpuLifecycleRules.ts';
      export { parseGpgpuGroups } from './lib/gpgpuGroups.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  resolveMergedSupplyPlan, mergedSupplyActive, liveRepFragmentStands,
  getColumnSupply, buildRuleEvalFragment, resolveLiveRulesWithLifecycle,
  parseGpgpuGroups, APP_STATE_DEFAULT_GPGPU,
} = lib;

const base = { ...APP_STATE_DEFAULT_GPGPU };
const T = 256;
const INSTANCES = JSON.stringify([
  { kind: 'vortex', pos: [10, 0, 0], radius: 100, strength: 2, tilt: 0 },
  { kind: 'well', pos: [-20, 5, 0], radius: 60, strength: 1 },
]);
// The lifecycle test document (scripts/lifecycle-rules.test.mjs):
// birth = set-state, death = kill, three kill daemons.
const DOC_FULL = JSON.stringify({
  birth: { condition: 'age < 0.05', action: { type: 'set-state', state: 1 } },
  life: null,
  death: { condition: '', action: { type: 'kill' } },
  daemons: [
    { kind: 'age', mode: 'above', threshold: 0.9 },
    { kind: 'density', mode: 'below', threshold: 0.05 },
    { kind: 'speed', mode: 'above', threshold: 30 },
  ],
});
// Same document with only a daemon threshold moved: the REP
// still stands, the plan geometry must not move.
const DOC_FULL_TUNED = JSON.stringify({
  birth: { condition: 'age < 0.05', action: { type: 'set-state', state: 1 } },
  life: null,
  death: { condition: '', action: { type: 'kill' } },
  daemons: [
    { kind: 'age', mode: 'above', threshold: 0.8 },
    { kind: 'density', mode: 'below', threshold: 0.05 },
    { kind: 'speed', mode: 'above', threshold: 30 },
  ],
});
// An fx-only lifecycle document (a vel-scale stage, nothing
// with a consumed action).
const DOC_FX = JSON.stringify({
  birth: { condition: '', action: { type: 'vel-scale', factor: 0.5 } },
  life: null, death: null, daemons: [],
});
const USER_FX = JSON.stringify([
  { id: 'fx1', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-scale', factor: 0.5 } },
]);
const USER_KILL = JSON.stringify([
  { id: 'k1', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'kill' } },
]);
// The plan's own fragment test, recomputed fresh (the plan
// call's exact options: no aggregate-bindings term).
const planFragmentStands = (cfg) => buildRuleEvalFragment(resolveLiveRulesWithLifecycle(cfg), {
  names: cfg.gpgpuAttrNames ?? [], names2: cfg.gpgpuAttrNames2 ?? [],
  groupDefs: parseGpgpuGroups(cfg.gpgpuGroupsData ?? ''), densityAvailable: true,
}) !== null;
const oracle = (cfg) => planFragmentStands(cfg) && getColumnSupply(cfg) !== null;
const sameGeometry = (a, b) => a === b
  || (a !== null && b !== null
    && a.texelCount === b.texelCount && a.stripRows === b.stripRows
    && a.totalHeight === b.totalHeight && a.yScale === b.yScale);

// ── Part 1: the signature's ingredient set (source pins) ──
{
  const src = readFileSync(join(ROOT, 'lib/gpgpuMergedSupply.ts'), 'utf8');
  const sigStart = src.indexOf('function mergedSignature');
  const sigEnd = src.indexOf('}', src.indexOf("join('\\n')", sigStart));
  const sig = src.slice(sigStart, sigEnd);
  check('1 signature carries the lifecycle ingredient exactly once',
    sig.split('config.gpgpuLifecycle').length - 1 === 1);
  const prior = [
    'config.gpgpuParticleRulesLive', 'config.gpgpuPredationEnabled',
    'config.gpgpuPredationOutcome', 'config.gpgpuPredationBirth',
    'config.gpgpuPredationStrike', 'config.gpgpuPredationStrikeFrames',
    'config.gpgpuPredationGraceSeconds', 'config.gpgpuGroupsData',
    'config.gpgpuAttrNames', 'config.gpgpuAttrNames2',
    'config.gpgpuFieldInstances', 'config.gpgpuFieldLayers',
    'config.gpgpuSteerSeekPath', 'config.gpgpuSteerSeekPaths',
    'config.gpgpuSteerSeekPathSvg', 'config.gpgpuSteerSeekPathSvgScale',
    'config.gpgpuEmitters', 'texSize',
  ];
  check('1 every prior signature ingredient is kept',
    prior.every((p) => sig.includes(p)),
    prior.filter((p) => !sig.includes(p)).join(', '));
  check('1 lifecycle ingredient sits in merge order (after the predation block, before groups)',
    sig.indexOf('config.gpgpuPredationGraceSeconds') < sig.indexOf('config.gpgpuLifecycle')
    && sig.indexOf('config.gpgpuLifecycle') < sig.indexOf('config.gpgpuGroupsData'));
  check('1 slice type declares the lifecycle field exactly once',
    src.split('gpgpuLifecycle?: string;').length - 1 === 1);
  check('1 cache discipline retained (single-entry, signature-keyed)',
    src.includes('planCache.signature === signature')
    && src.includes('planCache = { signature, plan }'));
  check('1 plan computation still reads the lifecycle-merged list',
    src.includes('buildRuleEvalFragment(resolveLiveRulesWithLifecycle(config)'));
}

// ── Part 2: cache discipline and non-inputs ───────────────
{
  const standing = { ...base, gpgpuFieldInstances: INSTANCES, gpgpuLifecycle: DOC_FULL };
  const p1 = resolveMergedSupplyPlan(standing, T);
  const p2 = resolveMergedSupplyPlan(standing, T);
  check('2 the cache still caches (identical plan object on a repeat call)',
    p1 !== null && p1 === p2);
  const tuned = resolveMergedSupplyPlan({ ...standing, gpgpuLifecycle: DOC_FULL_TUNED }, T);
  check('2 content-only lifecycle change (threshold) keeps the plan geometry',
    sameGeometry(p1, tuned));
  const plBase = resolveMergedSupplyPlan(standing, T);
  const plVaried = resolveMergedSupplyPlan({
    ...standing,
    gpgpuParticleLifeSpecies: 6, gpgpuParticleLifeVisionRange: 120, gpgpuParticleLifeRadius: 90,
  }, T);
  check('2 ParticleLife keys (not plan inputs) do not move the plan',
    sameGeometry(plBase, plVaried));
  const viaUser = { ...base, gpgpuFieldInstances: INSTANCES, gpgpuParticleRulesLive: USER_KILL, gpgpuLifecycle: '' };
  const viaUserPlan = resolveMergedSupplyPlan(viaUser, T);
  const viaUserFxDoc = resolveMergedSupplyPlan({ ...viaUser, gpgpuLifecycle: DOC_FX }, T);
  check('2 while the REP stands on user rules alone, an fx-only document changes nothing',
    viaUserPlan !== null && sameGeometry(viaUserPlan, viaUserFxDoc));
}

// ── Part 3: lifecycle-only edits flip the plan ────────────
{
  // Scene B: fx-only user rules, no lifecycle — the REP is
  // down. Adding the daemon document through the lifecycle
  // key alone must stand the merged supply.
  const b0 = { ...base, gpgpuFieldInstances: INSTANCES, gpgpuParticleRulesLive: USER_FX, gpgpuLifecycle: '' };
  check('3 B: fx-only rules and no document — no plan (oracle agrees)',
    mergedSupplyActive(b0, T) === false && oracle(b0) === false);
  const b1 = { ...b0, gpgpuLifecycle: DOC_FULL };
  check('3 B: adding the daemon document alone stands the merged supply',
    mergedSupplyActive(b1, T) === true && oracle(b1) === true);
  // Scene A: the document alone stands the REP; clearing the
  // document alone must drop the plan.
  const a0 = { ...base, gpgpuFieldInstances: INSTANCES, gpgpuLifecycle: DOC_FULL };
  check('3 A: the document alone stands the merged supply',
    mergedSupplyActive(a0, T) === true && oracle(a0) === true);
  const a1 = { ...a0, gpgpuLifecycle: '' };
  check('3 A: clearing the document alone drops the merged supply',
    mergedSupplyActive(a1, T) === false && oracle(a1) === false
    && liveRepFragmentStands(a1) === false);
  // Geometry of the plan the flip produces.
  const plan = resolveMergedSupplyPlan(a0, T);
  const supply = getColumnSupply(a0);
  const texelCount = supply.width * supply.height;
  check('3 flipped plan geometry matches the column supply',
    plan !== null
    && plan.texelCount === texelCount
    && plan.stripRows === Math.max(1, Math.ceil(texelCount / T))
    && plan.totalHeight === T + plan.stripRows
    && Math.abs(plan.yScale - T / plan.totalHeight) < 1e-12);
  // Alternating sweep: every step must agree with a fresh
  // recomputation of the plan's own inputs, in sequence, so
  // a stale cache entry fails at the first alternation.
  const seqBase = { ...base, gpgpuFieldInstances: INSTANCES, gpgpuParticleRulesLive: USER_FX };
  let agree = true;
  for (const doc of ['', DOC_FULL, '', DOC_FX, DOC_FULL, '']) {
    const cfg = { ...seqBase, gpgpuLifecycle: doc };
    if (mergedSupplyActive(cfg, T) !== oracle(cfg)) agree = false;
  }
  check('3 alternating lifecycle edits agree with the fresh oracle at every step', agree);
  // No column supply: the document alone never stands a plan.
  const noSupply = { ...base, gpgpuLifecycle: DOC_FULL };
  check('3 document without a column supply — no plan',
    mergedSupplyActive(noSupply, T) === false && oracle(noSupply) === false);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

// FIX-FX-LIFECYCLE-MERGE — dedicated tests.
//
// The defect (found as the adjacent observation of
// FIX-RULELIVE-SIGNATURE-LIFECYCLE (#270), triaged as real
// harm by the fxtriage memo): a velocity-effects action
// (vel-scale / vel-cap / vel-align / pose / rand — and
// switch) authored as a LIFECYCLE STAGE reached the merged
// live rule list (resolveLiveRulesWithLifecycle) and took
// effect in the CPU twin / bake, but the GPU velocity-
// effects resolution (lib/gpgpuRuleVelEffects.ts) resolved
// its rules through resolveLiveRulesWithPredation ONLY, so
// the stage's fx action never reached the fx pass — it was
// silently inert on the GPU route. The scene's fxv
// signature likewise carried no lifecycle ingredient, and
// the module's own caches (fragments / WGSL / speed bound)
// had no lifecycle input either, so even a rebuilt pass
// would have kept returning the pre-edit result.
//
// The fix, in one unit:
// - lib/gpgpuRuleVelEffects.ts resolves the lifecycle-
//   merged list in both fragment routes (GLSL trio and
//   WGSL source); its slice type gains gpgpuLifecycle.
// - the module's fragmentsSignature gains the lifecycle
//   document (right after the predation grace ingredient,
//   the placement the scene's REP signature uses), so both
//   caches track lifecycle-only edits.
// - resolveRuleVelEffectsSpeedBound resolves over the
//   merged list and is memoised on the fragments
//   signature: a stage's vel-scale / vel-cap now enters
//   the sort-reuse speed bound (the predation generated
//   rules still carry no vel actions, but lifecycle stages
//   can, so the user list is no longer the whole input).
// - the scene's ruleVelFxSignature gains the lifecycle
//   ingredient in the same position (#270's test pins 1e /
//   1f were flipped by this unit; its Part 4a moved here in
//   positive form as Part 1 below).
//
// The double-consumption question is NOT "the stage's fx
// must not act twice" but path symmetry: a stage fx action
// must act through the same route, the same number of
// times, as the same action authored as a user rule
// (Duet's duet-272fx-memo framing). Parts 3, 4 and 8 pin
// that symmetry structurally (fragment occurrence counts),
// at the resolution level (standing / REP route pairs) and
// numerically (the twin's composed vel-scale: user 2x,
// stage 2x, both 4x — the multiplicative composition, not
// a double application of one rule).
//
// On the pre-fix tree Parts 1, 3 (stage counts), 6, 7 and 9
// fail and the rest pass; on the fixed tree everything
// passes.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fflm-bundle-${process.pid}.mjs`);
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// ---------------------------------------------------------------------------
// Part 9 (run first) — source pins for the wiring
// ---------------------------------------------------------------------------
const fxModule = readFileSync(join(ROOT, 'lib', 'gpgpuRuleVelEffects.ts'), 'utf8');
check('9a the fx module resolves the lifecycle-merged list',
  fxModule.includes('resolveLiveRulesWithLifecycle'));
check('9b the fx module slice type carries gpgpuLifecycle',
  fxModule.includes('gpgpuLifecycle?: string'));
check('9c the fragments signature carries the lifecycle ingredient',
  fxModule.includes("config.gpgpuLifecycle ?? ''"));

const scene = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
const statementOf = (decl) => {
  const start = scene.indexOf(decl);
  if (start < 0) return '';
  const end = scene.indexOf(": '';", start);
  return end < 0 ? '' : scene.slice(start, end);
};
const ING = "${config.gpgpuPredationGraceSeconds}|${config.gpgpuLifecycle ?? ''}|${config.gpgpuGroupsData ?? ''}";
check('9d the scene fxv signature carries the lifecycle ingredient after the predation ingredients (T8)',
  statementOf('const ruleVelFxSignature').includes(ING));

// ---------------------------------------------------------------------------
// Lib-level checks with the real modules
// ---------------------------------------------------------------------------
await build({
  stdin: {
    contents: `
      export { buildRuleVelEffectsFragments, buildRuleVelEffectsWgslSource, resolveRuleVelEffectsSpeedBound, ruleVelEffectsActive } from './lib/gpgpuRuleVelEffects.ts';
      export { buildRuleVelEffectsFragment, buildRuleVelEffectsWgsl, buildRuleEvalFragment, classifyLiveRules, evaluateLiveRuleStep } from './lib/gpgpuParticleRulesLive.ts';
      export { resolveLiveRulesWithPredation } from './lib/gpgpuPredation.ts';
      export { resolveLiveRulesWithLifecycle } from './lib/gpgpuLifecycleRules.ts';
      export { parseGpgpuGroups } from './lib/gpgpuGroups.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const {
  buildRuleVelEffectsFragments, buildRuleVelEffectsWgslSource, resolveRuleVelEffectsSpeedBound,
  ruleVelEffectsActive,
  buildRuleVelEffectsFragment, buildRuleVelEffectsWgsl, buildRuleEvalFragment,
  classifyLiveRules, evaluateLiveRuleStep,
  resolveLiveRulesWithPredation, resolveLiveRulesWithLifecycle, parseGpgpuGroups,
  APP_STATE_DEFAULT_GPGPU,
} = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const NAMES = APP_STATE_DEFAULT_GPGPU.gpgpuAttrNames;
const NAMES2 = APP_STATE_DEFAULT_GPGPU.gpgpuAttrNames2;
const FX_OPTS = { names: NAMES, names2: NAMES2, groupDefs: [], densityAvailable: true, aggregateBindings: [], aggregatesAvailable: false };
const REP_OPTS = { names: NAMES, names2: NAMES2, groupDefs: [], densityAvailable: true, aggregateBindings: [], aggregatesAvailable: false };

const doc = (over) => JSON.stringify({ birth: null, life: null, death: null, daemons: [], ...over });
const stage = (action) => doc({ life: { condition: '', action } });
const userRule = (id, action) => JSON.stringify([{ id, enabled: true, target: { type: 'all' }, condition: '', action }]);
const cfg = (over) => ({ ...APP_STATE_DEFAULT_GPGPU, gpgpuParticleRulesLive: '', gpgpuLifecycle: '', ...over });

const STAGE_VS2 = stage({ type: 'vel-scale', factor: 2 });
const STAGE_VS3 = stage({ type: 'vel-scale', factor: 3 });
const STAGE_VS2375 = stage({ type: 'vel-scale', factor: 2.375 });
const STAGE_VC = stage({ type: 'vel-cap', max: 1.5 });
const DAEMON = doc({ daemons: [{ kind: 'age', mode: 'above', threshold: 3 }] });
const USER_KILL = userRule('u-kill', { type: 'kill' });
const USER_VS2 = userRule('u-vs', { type: 'vel-scale', factor: 2 });
const USER_VS2375 = userRule('u-vs2', { type: 'vel-scale', factor: 2.375 });

const FX_ACTIONS = [
  ['vel-scale', { type: 'vel-scale', factor: 2 }],
  ['vel-cap', { type: 'vel-cap', max: 1.5 }],
  ['vel-align', { type: 'vel-align', direction: [1, 0, 0], amount: 0.5 }],
  ['pose', { type: 'pose', size: 2, align: true }],
  ['rand', { type: 'rand', amount: 0.3 }],
  ['switch', { type: 'switch', pinned: true }],
];

// --- Part 1 (T1): a stage's fx action alone stands the fx pass --------------
{
  for (const [name, action] of FX_ACTIONS) {
    const c = cfg({ gpgpuLifecycle: stage(action) });
    check(`1-${name} a lifecycle ${name} stage alone stands the fx pass (trio + active)`,
      buildRuleVelEffectsFragments(c) !== null && ruleVelEffectsActive(c) === true);
  }
  check('1-wgsl a lifecycle vel-scale stage alone stands the WGSL fx program',
    buildRuleVelEffectsWgslSource(cfg({ gpgpuLifecycle: STAGE_VS2 })) !== null);
  check('1-none no rules at all, no fx pass',
    buildRuleVelEffectsFragments(cfg({})) === null && ruleVelEffectsActive(cfg({})) === false);
}

// --- Part 2 (T2): the REP route is untouched by stage fx --------------------
{
  check('2a a vel-scale stage alone builds no REP fragment (fx is not REP-consumed)',
    buildRuleEvalFragment(resolveLiveRulesWithLifecycle(cfg({ gpgpuLifecycle: STAGE_VS2 })), REP_OPTS) === null);
  // T2 as literally phrased in the review memo ("the REP
  // string is identical with and without the stage") does
  // not hold for ANY added live rule: the REP publishes a
  // condBits term per live rule, so an added rule — user or
  // stage — always moves the string by its own block. The
  // symmetry form is the correct yardstick (verified on the
  // real modules): the stage's fx rule moves the REP
  // fragment by exactly the block the same user rule moves
  // it by, and the two results are byte-identical.
  const USER_KILL_VS = JSON.stringify([
    { id: 'u-kill', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'kill' } },
    { id: 'u-vs', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-scale', factor: 2 } },
  ]);
  const repStage = buildRuleEvalFragment(resolveLiveRulesWithLifecycle(cfg({ gpgpuParticleRulesLive: USER_KILL, gpgpuLifecycle: STAGE_VS2 })), REP_OPTS);
  const repUser = buildRuleEvalFragment(resolveLiveRulesWithLifecycle(cfg({ gpgpuParticleRulesLive: USER_KILL_VS })), REP_OPTS);
  check('2b the REP fragment with a vel-scale stage added is byte-identical to the one with the same user rule added (fx contributes only its condBits block on both routes)',
    typeof repStage === 'string' && repStage === repUser);
}

// --- Part 3 (T3): exactly once — the marker coefficient's occurrence count --
{
  const countIn = (c) => {
    const f = buildRuleVelEffectsFragments(c);
    return f === null ? 0 : f.fragmentA.split('2.375').length - 1;
  };
  check('3a the stage vel-scale 2.375 appears exactly once in fragment A',
    countIn(cfg({ gpgpuLifecycle: STAGE_VS2375 })) === 1);
  check('3b the user vel-scale 2.375 appears exactly once (the symmetric reference)',
    countIn(cfg({ gpgpuParticleRulesLive: USER_VS2375 })) === 1);
  check('3c user + stage at the same coefficient appear twice (two rules, one application each)',
    countIn(cfg({ gpgpuParticleRulesLive: USER_VS2375, gpgpuLifecycle: STAGE_VS2375 })) === 2);
}

// --- Part 4 (T4): the route pair is symmetric between user and stage --------
{
  for (const [name, action] of FX_ACTIONS) {
    const userCfg = cfg({ gpgpuParticleRulesLive: userRule(`u-${name}`, action) });
    const stageCfg = cfg({ gpgpuLifecycle: stage(action) });
    const userFx = buildRuleVelEffectsFragments(userCfg) !== null;
    const stageFx = buildRuleVelEffectsFragments(stageCfg) !== null;
    const userRep = buildRuleEvalFragment(resolveLiveRulesWithLifecycle(userCfg), REP_OPTS);
    const stageRep = buildRuleEvalFragment(resolveLiveRulesWithLifecycle(stageCfg), REP_OPTS);
    check(`4-${name} route pair symmetric (fx stands on both routes; REP result identical)`,
      userFx === true && stageFx === true && userRep === stageRep,
      `userFx=${userFx} stageFx=${stageFx} repEqual=${userRep === stageRep}`);
  }
}

// --- Part 5 (T5): existing configurations are byte-unaffected ---------------
{
  const directFromPredation = (c) => {
    const rules = resolveLiveRulesWithPredation(c);
    const opts = { ...FX_OPTS, groupDefs: parseGpgpuGroups(c.gpgpuGroupsData ?? '') };
    const a = buildRuleVelEffectsFragment(rules, { ...opts, part: 0 });
    const b = a ? buildRuleVelEffectsFragment(rules, { ...opts, part: 1 }) : null;
    const d = b ? buildRuleVelEffectsFragment(rules, { ...opts, part: 2 }) : null;
    return a && b && d ? { fragmentA: a, fragmentB: b, fragmentC: d } : null;
  };
  const userCfg = cfg({ gpgpuParticleRulesLive: USER_VS2 });
  check('5a empty lifecycle: the module trio equals the predation-resolution trio byte for byte',
    JSON.stringify(buildRuleVelEffectsFragments(userCfg)) === JSON.stringify(directFromPredation(userCfg)));
  check('5b a daemon-only lifecycle (no fx stage) leaves the trio byte-identical',
    JSON.stringify(buildRuleVelEffectsFragments(cfg({ gpgpuParticleRulesLive: USER_VS2, gpgpuLifecycle: DAEMON })))
    === JSON.stringify(buildRuleVelEffectsFragments(userCfg)));
  const wgslDirect = buildRuleVelEffectsWgsl(resolveLiveRulesWithPredation(userCfg), FX_OPTS);
  const wgslModule = buildRuleVelEffectsWgslSource(userCfg);
  check('5c empty lifecycle: the module WGSL equals the predation-resolution WGSL byte for byte',
    wgslModule !== null && wgslModule.wgsl === wgslDirect);
  check('5d a daemon-only lifecycle leaves the WGSL byte-identical',
    buildRuleVelEffectsWgslSource(cfg({ gpgpuParticleRulesLive: USER_VS2, gpgpuLifecycle: DAEMON }))?.wgsl === wgslDirect);
}

// --- Part 6 (T6): a stage coefficient edit moves the signature + fragments --
{
  const src2 = buildRuleVelEffectsWgslSource(cfg({ gpgpuLifecycle: STAGE_VS2 }));
  const src3 = buildRuleVelEffectsWgslSource(cfg({ gpgpuLifecycle: STAGE_VS3 }));
  check('6a a stage vel-scale edit (2 -> 3) changes the resolution signature (no stale cache)',
    src2 !== null && src3 !== null && src2.signature !== src3.signature);
  check('6b the same edit changes the WGSL itself',
    src2 !== null && src3 !== null && src2.wgsl !== src3.wgsl);
  const f2 = buildRuleVelEffectsFragments(cfg({ gpgpuLifecycle: STAGE_VS2 }));
  const f3 = buildRuleVelEffectsFragments(cfg({ gpgpuLifecycle: STAGE_VS3 }));
  const f2again = buildRuleVelEffectsFragments(cfg({ gpgpuLifecycle: STAGE_VS2 }));
  check('6c the fragment cache follows the lifecycle edits back and forth',
    f2 !== null && f3 !== null && f2.fragmentA !== f3.fragmentA
    && JSON.stringify(f2again) === JSON.stringify(f2));
}

// --- Part 7 (T7): the speed bound reads the merged list ---------------------
{
  check('7a identity bound with no rules', resolveRuleVelEffectsSpeedBound(cfg({})).scaleBound === 1);
  check('7b a stage vel-scale enters the bound (scaleBound 2)',
    resolveRuleVelEffectsSpeedBound(cfg({ gpgpuLifecycle: STAGE_VS2 })).scaleBound === 2);
  check('7c a user vel-scale enters the bound identically (symmetry)',
    resolveRuleVelEffectsSpeedBound(cfg({ gpgpuParticleRulesLive: USER_VS2 })).scaleBound === 2);
  check('7d an every-particle stage vel-cap enters the cap floor (1.5)',
    resolveRuleVelEffectsSpeedBound(cfg({ gpgpuLifecycle: STAGE_VC })).capFloor === 1.5);
  check('7e the bound cache follows lifecycle edits (2 -> 3 -> 2)',
    resolveRuleVelEffectsSpeedBound(cfg({ gpgpuLifecycle: STAGE_VS2 })).scaleBound === 2
    && resolveRuleVelEffectsSpeedBound(cfg({ gpgpuLifecycle: STAGE_VS3 })).scaleBound === 3
    && resolveRuleVelEffectsSpeedBound(cfg({ gpgpuLifecycle: STAGE_VS2 })).scaleBound === 2);
}

// --- Part 8: the vel-scale ratio run (twin composition, mini) ---------------
{
  const scaleOf = (c) => {
    const classified = classifyLiveRules(resolveLiveRulesWithLifecycle(c), FX_OPTS);
    return evaluateLiveRuleStep(classified, { slots: [], vars: {} }).effects.velScale;
  };
  const base = scaleOf(cfg({}));
  const user = scaleOf(cfg({ gpgpuParticleRulesLive: USER_VS2 }));
  const stageOnly = scaleOf(cfg({ gpgpuLifecycle: STAGE_VS2 }));
  const both = scaleOf(cfg({ gpgpuParticleRulesLive: USER_VS2, gpgpuLifecycle: STAGE_VS2 }));
  check('8a twin vel-scale ratios: baseline 1, user 2x, stage 2x, user+stage 4x (composition, not double application)',
    base === 1 && user === 2 && stageOnly === 2 && both === 4,
    `base=${base} user=${user} stage=${stageOnly} both=${both}`);
}

console.log(`\n${checks} checks, ${failures} failures`);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

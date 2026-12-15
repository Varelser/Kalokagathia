// FIX-G3-POS-EFFECT-DEPS dedicated test.
//
// The defect: the position shader swap effect in
// components/useGpgpuSimulationAssets.ts re-runs only when
// a key in its dependency array changes, and rebuilds the
// position fragment only when posVariantKey moves. The
// variant resolves (with FIX-R2-G3-SPAWNORDER) through the
// velocity pass's shared spawn-order predicate, whose
// inputs are seven flags the assets layer computes from
// config keys that were almost entirely missing from the
// position effect's deps — so a lone toggle of one of those
// keys switched the velocity pass while the position pass
// kept its baked-assignment string (the G3-4 mismatch).
// The same hole existed for gpgpuRuleSets, which
// posVariantKey already reads today through
// hasEffectiveRulesWithSets.
//
// This test proves the fix at the mechanism level:
//   Part 1 — every determined key is in the deps array.
//   Part 2 — React's deps comparison (Object.is per entry)
//     over the array extracted from the source: changing
//     exactly one determined key changes the projection,
//     so the effect re-runs. (On the pre-fix source this
//     part fails for every determined key: the recurrence.)
//   Part 3 — under the reproduction condition (emitter
//     list standing, no live rules, no field instances,
//     every predicate input off), lone toggles flip the
//     shared predicate / the position variant terms built
//     from the real lib predicates, in the exact option
//     shape FIX-R2-G3-SPAWNORDER's edit script installs.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'fix-g3-pos-effect-deps-entry.ts');
fs.writeFileSync(entry, `
export { velocitySpawnOrderSamplerReturned } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderSimulationVelocityPreamble.ts'))};
export { steeringPathAssetActive, steeringCrowdPathAssetActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuPathAssets.ts'))};
export { ruleVelEffectsActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuRuleVelEffects.ts'))};
export { pathFollowActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuPathFollow.ts'))};
export { crowdBehaviorSupplyStands } from ${JSON.stringify(join(ROOT, 'lib/gpgpuCrowdBehavior.ts'))};
export { oceanActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuOcean.ts'))};
export { hasEffectiveRulesWithSets } from ${JSON.stringify(join(ROOT, 'lib/gpgpuRuleSets.ts'))};
export { emitterListActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuEmitterList.ts'))};
export { lifecycleRepStands, resolveLiveRulesWithLifecycle } from ${JSON.stringify(join(ROOT, 'lib/gpgpuLifecycleRules.ts'))};
export { buildRuleEvalFragment } from ${JSON.stringify(join(ROOT, 'lib/gpgpuParticleRulesLive.ts'))};
export { parseGpgpuGroups } from ${JSON.stringify(join(ROOT, 'lib/gpgpuGroups.ts'))};
`);
const out = join(tmpdir(), 'fix-g3-pos-effect-deps-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// ── The deps array, extracted from the source ──────────
const assets = fs.readFileSync(join(ROOT, 'components/useGpgpuSimulationAssets.ts'), 'utf8');
const refAt = assets.indexOf('const posProjectionRef');
ok('position variant ref located', refAt >= 0);
const depsOpen = assets.indexOf('}, [', refAt);
const depsClose = assets.indexOf(']);', depsOpen);
ok('position effect deps array located', depsOpen >= 0 && depsClose > depsOpen);
const depEntries = assets.slice(depsOpen + 4, depsClose).split(',').map((s) => s.trim()).filter(Boolean);
const depKeys = depEntries.filter((e) => e.startsWith('config.')).map((e) => e.slice('config.'.length));
ok('deps array extracted (60+ entries)', depKeys.length >= 60);

// The determined key set: the config keys that can move
// the seven variant flags FIX-R2-G3-SPAWNORDER adds
// (flowForce / ocean read their Enabled keys directly;
// pathFollow reads its Enabled + Attach keys, the attach
// attr-name slots and the path asset; crowdBehavior reads
// the variation + the states document; the steering pair
// reads the steer enable/mode, the crowd switch and the
// path asset incl. curve assets; ruleVelEffects reads its
// fragments signature — live rules text, predation slice,
// groups, attr names, pipeline graph — plus the flow key
// for the downgrade), and gpgpuRuleSets, which
// posVariantKey already reads today.
const TARGET_KEYS = [
  'gpgpuFlowForceEnabled',
  'gpgpuOceanEnabled',
  'gpgpuPathFollowEnabled',
  'gpgpuPathFollowAttachEnabled',
  'gpgpuCrowdEnabled',
  'gpgpuCrowdVariation',
  'gpgpuCrowdStates',
  'gpgpuSteerSeekEnabled',
  'gpgpuSteerSeekMode',
  'gpgpuCurveAssets',
  'gpgpuAttrNames',
  'gpgpuAttrNames2',
  'gpgpuPipelineGraph',
  'gpgpuPredationStrikeFrames',
  'gpgpuPredationGraceSeconds',
  'gpgpuRuleSets',
];

// ── Part 1: coverage ───────────────────────────────────
for (const key of TARGET_KEYS) {
  ok(`deps cover ${key}`, depKeys.includes(key));
}
// No pre-existing dep was dropped, and the tail another
// test pins (layer1-wp4) is byte-identical.
ok('pre-existing dep kept: gpgpuEmitters', depKeys.includes('gpgpuEmitters'));
ok('pre-existing dep kept: gpgpuParticleRulesLive', depKeys.includes('gpgpuParticleRulesLive'));
ok('pinned deps tail intact', assets.includes('config.gpgpuEmitters, config.gpgpuFlipParkedHoldEnabled, config.gpgpuBoundaryClampRadius, config.gpgpuFlipMode, config.gpgpuFlipEnabled, config.gpgpuFluidEnabled, config.gpgpuNBodyEnabled, config.gpgpuNBodyPhysicsMode, posSimMat]'));

// ── Part 2: React deps semantics over the projection ──
// The reproduction condition as a config: an emitter list
// stands, no live rules, no field instances, and every
// shared-predicate input is off.
const STATES_DOC = JSON.stringify({
  states: [{ name: 'hunt', pursue: 2, evade: 0, meander: 0.5 }],
  transitions: [],
});
const SETS_DOC = JSON.stringify({
  sets: [{ name: 'sel', rules: [{ id: 's1', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'kill' } }] }],
});
const CURVE_DOC = JSON.stringify({
  v: 1,
  curves: [{
    name: 'arc', closed: false,
    anchors: [
      { p: [0, 0, 0], in: [0, 0, 0], out: [0, 0, 0] },
      { p: [5, 2, 0], in: [0, 0, 0], out: [0, 0, 0] },
      { p: [10, 4, 0], in: [0, 0, 0], out: [0, 0, 0] },
    ],
  }],
});
const base = {
  gpgpuEmitters: JSON.stringify([{ shape: 'sphere', pos: [0, 0, 0] }]),
  gpgpuParticleRules: '',
  gpgpuParticleRulesLive: '',
  gpgpuRuleSets: '',
  gpgpuFieldInstances: false,
  gpgpuFlowForceEnabled: false,
  gpgpuOceanEnabled: false,
  gpgpuPathFollowEnabled: false,
  gpgpuPathFollowAttachEnabled: false,
  gpgpuCrowdEnabled: false,
  gpgpuCrowdVariation: 0,
  gpgpuCrowdStates: '',
  gpgpuSteerSeekEnabled: false,
  gpgpuSteerSeekMode: 'seek',
  gpgpuSteerSeekPath: '',
  gpgpuSteerSeekPaths: '',
  gpgpuSteerSeekPathSvg: '',
  gpgpuCurveAssets: '',
  gpgpuAttrNames: [],
  gpgpuAttrNames2: [],
  gpgpuPipelineGraph: '',
  gpgpuPredationEnabled: false,
  gpgpuPredationBirth: true,
  gpgpuPredationOutcome: '',
  gpgpuPredationStrike: '',
  gpgpuPredationStrikeFrames: 1,
  gpgpuPredationGraceSeconds: 0,
  gpgpuGroupsData: '',
  gpgpuShaderSeed: '',
};
const TOGGLES = {
  gpgpuFlowForceEnabled: true,
  gpgpuOceanEnabled: true,
  gpgpuPathFollowEnabled: true,
  gpgpuPathFollowAttachEnabled: true,
  gpgpuCrowdEnabled: true,
  gpgpuCrowdVariation: 0.5,
  gpgpuCrowdStates: STATES_DOC,
  gpgpuSteerSeekEnabled: true,
  gpgpuSteerSeekMode: 'path',
  gpgpuCurveAssets: CURVE_DOC,
  gpgpuAttrNames: ['pathAttachArc', 'pathAttachPath'],
  gpgpuAttrNames2: ['extra'],
  gpgpuPipelineGraph: '{"nodes":[]}',
  gpgpuPredationStrikeFrames: 2,
  gpgpuPredationGraceSeconds: 1,
  gpgpuRuleSets: SETS_DOC,
};
const projection = (c) => depEntries.map((e) => (e.startsWith('config.') ? c[e.slice('config.'.length)] : '<mat>'));
const differs = (a, b) => a.some((v, i) => !Object.is(v, b[i]));
const baseProj = projection(base);
for (const key of TARGET_KEYS) {
  const toggled = { ...base, [key]: TOGGLES[key] };
  ok(`lone change of ${key} re-runs the position effect`, differs(baseProj, projection(toggled)));
}
// Controls: the simulation discriminates — a covered key
// outside the target set re-runs, an unrelated key does not.
ok('control: covered non-target key re-runs', differs(baseProj, projection({ ...base, gpgpuShaderSeed: 'seed-1' })));
ok('control: unrelated key does not re-run', !differs(baseProj, projection({ ...base, gpgpuGravity: 9 })));

// ── Part 3: the flags actually flip ────────────────────
// The position options in the shape the SPAWNORDER edit
// installs, resolved through the real predicates.
const posOptions162 = (c) => ({
  particleRulesLive: false,
  fieldInstances: false,
  pathAssets: M.steeringPathAssetActive(c),
  crowdPathAssets: M.steeringCrowdPathAssetActive(c),
  flowForce: !!c.gpgpuFlowForceEnabled,
  ruleVelEffects: M.ruleVelEffectsActive(c),
  pathFollow: M.pathFollowActive(c),
  crowdBehavior: M.crowdBehaviorSupplyStands(c),
  ocean: M.oceanActive(c),
});
const key162 = (c) => {
  const o = posOptions162(c);
  return [o.pathAssets, o.crowdPathAssets, o.flowForce, o.ruleVelEffects, o.pathFollow, o.crowdBehavior, o.ocean].join(':');
};
ok('reproduction condition: emitter list stands', M.emitterListActive(base));
ok('reproduction condition: shared predicate off at base', M.velocitySpawnOrderSamplerReturned(posOptions162(base)) === false);
ok('lone flowForce ON flips the shared predicate', M.velocitySpawnOrderSamplerReturned(posOptions162({ ...base, gpgpuFlowForceEnabled: true })) === true);
ok('lone ocean ON flips the shared predicate', M.velocitySpawnOrderSamplerReturned(posOptions162({ ...base, gpgpuOceanEnabled: true })) === true);
ok('lone crowd variation flips crowdBehavior and the predicate',
  M.crowdBehaviorSupplyStands({ ...base, gpgpuCrowdVariation: 0.5 })
  && M.velocitySpawnOrderSamplerReturned(posOptions162({ ...base, gpgpuCrowdVariation: 0.5 })) === true);

// Steering pair: an extended asset is authored; steering
// mode is already 'path'. Only the enable toggles.
const ASSET_PATHS = JSON.stringify([{ name: 'p', points: [[0, 0, 0], [10, 0, 0], [20, 0, 0]], closed: true }]);
const steerBase = { ...base, gpgpuSteerSeekMode: 'path', gpgpuSteerSeekPaths: ASSET_PATHS };
ok('steering off: neither asset variant stands', !M.steeringPathAssetActive(steerBase) && !M.steeringCrowdPathAssetActive(steerBase));
ok('lone steer enable stands pathAssets and flips the predicate',
  M.steeringPathAssetActive({ ...steerBase, gpgpuSteerSeekEnabled: true })
  && M.velocitySpawnOrderSamplerReturned(posOptions162({ ...steerBase, gpgpuSteerSeekEnabled: true })) === true);
// The crowd switch swaps which asset variant stands: the
// variant key moves even though the predicate stays true.
const steerOn = { ...steerBase, gpgpuSteerSeekEnabled: true };
ok('lone crowd enable swaps pathAssets for crowdPathAssets (variant key moves)',
  M.steeringCrowdPathAssetActive({ ...steerOn, gpgpuCrowdEnabled: true })
  && !M.steeringPathAssetActive({ ...steerOn, gpgpuCrowdEnabled: true })
  && key162(steerOn) !== key162({ ...steerOn, gpgpuCrowdEnabled: true }));
// Curve assets alone extend the asset (variant key moves).
ok('curve assets extend the path asset (variant key moves)',
  key162({ ...steerBase, gpgpuSteerSeekEnabled: true, gpgpuSteerSeekPaths: '' })
  !== key162({ ...steerBase, gpgpuSteerSeekEnabled: true, gpgpuSteerSeekPaths: '', gpgpuCurveAssets: CURVE_DOC }));

// Path follow: the asset stands; only the follow enable
// toggles. The attach half flips on the attr-name slots.
const followBase = { ...base, gpgpuSteerSeekPaths: ASSET_PATHS };
ok('follow off: pathFollow down', !M.pathFollowActive(followBase));
ok('lone follow enable stands pathFollow and flips the predicate',
  M.pathFollowActive({ ...followBase, gpgpuPathFollowEnabled: true })
  && M.velocitySpawnOrderSamplerReturned(posOptions162({ ...followBase, gpgpuPathFollowEnabled: true })) === true);
ok('attach stands only with its attr-name slots authored',
  !M.pathFollowActive({ ...followBase, gpgpuPathFollowAttachEnabled: true })
  && M.pathFollowActive({ ...followBase, gpgpuPathFollowAttachEnabled: true, gpgpuAttrNames: ['pathAttachArc', 'pathAttachPath'] }));

// Crowd states: an assignment resolves only when the
// states document names the group's state.
const GROUPS_WITH_STATE = JSON.stringify([
  { id: 'g1', name: 'G1', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } }, behaviorState: 'hunt' },
]);
ok('crowd states document alone stands the supply (groups already authored)',
  !M.crowdBehaviorSupplyStands({ ...base, gpgpuGroupsData: GROUPS_WITH_STATE })
  && M.crowdBehaviorSupplyStands({ ...base, gpgpuGroupsData: GROUPS_WITH_STATE, gpgpuCrowdStates: STATES_DOC }));

// Rule sets: posVariantKey already reads this term today —
// a rules document that only references a set flips when
// the sets document alone changes.
const RULES_WITH_REF = JSON.stringify([{ set: 'sel' }]);
ok('rule-set reference resolves only when the sets document lands',
  M.hasEffectiveRulesWithSets(RULES_WITH_REF, '') === false
  && M.hasEffectiveRulesWithSets(RULES_WITH_REF, SETS_DOC) === true);

// ruleVelEffects: every ingredient of the lib's own
// fragments signature must be covered by the deps.
const rve = fs.readFileSync(join(ROOT, 'lib/gpgpuRuleVelEffects.ts'), 'utf8');
const sigAt = rve.indexOf('function fragmentsSignature');
const sigBody = rve.slice(sigAt, rve.indexOf('join', sigAt));
const sigKeys = [...new Set([...sigBody.matchAll(/config\.(gpgpu\w+)/g)].map((m) => m[1]))];
ok('fragments signature ingredients found', sigKeys.length >= 8);
for (const key of sigKeys) {
  ok(`deps cover ruleVelEffects signature ingredient ${key}`, depKeys.includes(key));
}
ok('fx rule stands ruleVelEffects (control: live text already covered)',
  M.ruleVelEffectsActive({ gpgpuParticleRulesLive: JSON.stringify([{ id: 'v', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-cap', max: 1 } }]) }) === true);

// ── Part 4: the lifecycle term (FIX-G3-POS-LIFECYCLE-DEPS) ──
// posVariantKey's fifth term is mergedSupplyActive(c, texSize):
// whether the merged supply plan stands. The plan's own
// computation runs its fragment test over the lifecycle-merged
// rule list (resolveLiveRulesWithLifecycle), so the plan's
// null-ness already depends on the lifecycle document — the
// transitive read the velocity-side memo's §5 did not trace.
// While mergedSignature omitted the document, the plan cache
// shielded this term (both sides stale together); once the
// signature carries it (FIX-MERGEDSUPPLY-LIFECYCLE-SIGNATURE),
// a lone lifecycle edit recomputes the plan and can flip this
// term, while the position fragment's live section
// (particleRulesLiveMerged) is chosen by this effect alone.
// The deps must therefore carry gpgpuLifecycle itself.
ok('posVariantKey reads mergedSupplyActive (the transitive term)',
  assets.slice(assets.indexOf('const posVariantKey'), assets.indexOf('const posProjectionRef')).includes('mergedSupplyActive(c, texSize)'));
ok('deps cover gpgpuLifecycle', depKeys.includes('gpgpuLifecycle'));
const LC_DOC_FULL = JSON.stringify({
  birth: { condition: 'age < 0.05', action: { type: 'set-state', state: 1 } },
  life: null,
  death: { condition: '', action: { type: 'kill' } },
  daemons: [
    { kind: 'age', mode: 'above', threshold: 0.9 },
    { kind: 'density', mode: 'below', threshold: 0.05 },
    { kind: 'speed', mode: 'above', threshold: 30 },
  ],
});
const LC_USER_FX = JSON.stringify([
  { id: 'fx1', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-scale', factor: 0.5 } },
]);
const baseLc = { ...base, gpgpuLifecycle: '' };
ok('lone change of gpgpuLifecycle re-runs the position effect',
  differs(projection(baseLc), projection({ ...baseLc, gpgpuLifecycle: LC_DOC_FULL })));
// The transitive read, at the plan's own fragment test (the
// plan call's exact options, recomputed fresh — independent
// of the plan cache and its signature): a lifecycle-only
// edit flips whether the merged REP fragment stands, in
// both directions of the #254 scenes.
const planFragmentStands = (c) => M.buildRuleEvalFragment(M.resolveLiveRulesWithLifecycle(c), {
  names: c.gpgpuAttrNames ?? [], names2: c.gpgpuAttrNames2 ?? [],
  groupDefs: M.parseGpgpuGroups(c.gpgpuGroupsData ?? ''), densityAvailable: true,
}) !== null;
const lcFx = { ...baseLc, gpgpuParticleRulesLive: LC_USER_FX };
ok('plan fragment test: fx-only rules and no document — REP down',
  planFragmentStands(lcFx) === false);
ok('plan fragment test: adding the daemon document alone stands the REP',
  planFragmentStands({ ...lcFx, gpgpuLifecycle: LC_DOC_FULL }) === true);
const lcDocOnly = { ...baseLc, gpgpuLifecycle: LC_DOC_FULL };
ok('plan fragment test: the document alone stands the REP',
  planFragmentStands(lcDocOnly) === true);
ok('plan fragment test: clearing the document alone drops the REP',
  planFragmentStands({ ...lcDocOnly, gpgpuLifecycle: '' }) === false);
ok('lifecycleRepStands flips on the document alone (the lib standing check)',
  M.lifecycleRepStands(lcDocOnly, { names: [], names2: [], groupDefs: [], densityAvailable: true }) === true
  && M.lifecycleRepStands({ ...lcDocOnly, gpgpuLifecycle: '' }, { names: [], names2: [], groupDefs: [], densityAvailable: true }) === false);

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);

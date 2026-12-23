#!/usr/bin/env node
// layer1-u36c2-split-authoring.test.mjs — U3-6c2 (#473):
// split authoring and birth. The spawn grammar gains mode
// 'split' plus the `rule` field naming a reserved lifecycle
// split by its primary id (lifecycle-split-<n>); the level
// plan binds the level to the reserved split of the
// lifecycle document; lib/auxSplitSpawn.ts carries the
// junction's granted set to the level's tick decision.
//
// Pins (determination-u36c-20261223, the c2 form — design
// sheet §7 items 20 / 21 and draft §5's c2 additions):
//  S1  grammar: 'split' parses as itself (never sanitised
//      to 'none'), the rule field round-trips through
//      serialize / parse unchanged
//  S2  item 21 surface: documents without split serialise
//      byte-identically to the pre-c2 form (pinned strings)
//  S3  a split with no rule reference is reported
//      spawn-split-missing-rule and stays out of the plan
//  S4  a rule reference that is not a reserved-split id
//      (bad form / out of range) is spawn-split-unknown-rule
//  S5  a `from` on a split element is unsupported topology
//  S6  split below level 1 is spawn-split-not-level1
//  S7  a well-formed split reference passes the emitter
//      list's own validation (the document check is the
//      plan's, not this layer's)
//  P1  a bound split level stands: params mode 'ruleSpawn',
//      the binding on the source, no issues; the runtime
//      readers see the ruleSpawn surface
//  P2  no lifecycle document => the level does not stand
//      (spawn-split-unknown-rule from the plan)
//  P3  an UNRESERVED split (no count) does not bind either
//  P4  the binding reads the reserved row by its index id
//  P5  an unbound head takes the whole chain down
//  P6  a non-split plan is untouched by a lifecycle
//      document, and its sources carry no binding keys
//  P7  item 21: spawn-less plans equal resolveAuxChainLevels
//      with and without lifecycle documents
//  T1  the pair predicate: bits 6 + 13 together, or neither
//  T2  a granted parent: −1 parent, exactly +N children in
//      the granted slots, lineage .r = the parent, gen +1
//      (item 20, lineage explicitly enabled — see L1)
//  T3  a refused parent survives the split, births 0
//  T4  request order: a later parent is refused whole when
//      only the first fits; ranges disjoint, total = N
//  T5  parents the pair does not stand for are not decided
//  T6  a parent with its own lineage texel passes the
//      cohort down and advances the generation
//  T7  the tick outcome's decisions ARE the junction's
//      (consumed, never re-decided)
//  R1  decision point 10: granted parents leave the
//      ordinary candidate list; refused parents stay
//  L1  with lineage explicitly enabled the split level's
//      state requests carry the lineage channel; without
//      it they do not (the item-20 lineage test design)
//  W1  WebGPU routing: a split element requests 'aux'
//      (the config falls back to WebGL whole — point 8)
//
// Run: node scripts/layer1-u36c2-split-authoring.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}`); }
}

// One bundle: gpgpuEmitterList holds a module-level presence
// WeakMap, so every module under test shares the same copy
// (the layer1-u36a form).
const ENTRIES = {
  EL: 'lib/gpgpuEmitterList.ts',
  AC: 'lib/auxChain.ts',
  LC: 'lib/gpgpuLifecycleRules.ts',
  SR: 'lib/auxSplitReservation.ts',
  SS: 'lib/auxSplitSpawn.ts',
  AR: 'lib/auxRuleSpawn.ts',
  WG: 'lib/webgpuComputeFoundation.ts',
  D: 'lib/appStateConfigDefaults.ts',
};
async function loadAll() {
  const { build } = await import('esbuild');
  const contents = Object.entries(ENTRIES)
    .map(([k, rel]) => `export * as ${k} from ${JSON.stringify(join(ROOT, rel))};`).join('\n');
  const out = await build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts' },
    bundle: true, format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}
const { EL, AC, LC, SR, SS, AR, WG, D } = await loadAll();

const BASE = D.DEFAULT_CONFIG;
const cfg = (over = {}) => ({ ...BASE, ...over });
const el = (over = {}) => ({ shape: 'sphere', ...over });
const sp = (over = {}) => ({ mode: 'deathBurst', ...over });
const list = (...items) => JSON.stringify(items);
const kinds = (items) => EL.validateEmitterSpawnPlan(EL.parseEmitterList(list(...items)))
  .map((i) => `${i.index}:${i.kind}`);
const plan = (items, over = {}) => AC.resolveAuxLevelPlan(cfg({ gpgpuEmitters: list(...items), ...over }));
const lifecycleDoc = (splits) => LC.serializeLifecycle({
  birth: null, life: null, death: null, daemons: [], splits,
});
const RESERVED3 = lifecycleDoc([{ condition: '', count: 3 }]);
const PAIR = 64 + 8192; // LIVE_RULE_TRUE_KILL_BIT + LIVE_RULE_SPAWN_BIT

// ── S1. grammar ────────────────────────────────────────────
{
  const parsed = EL.parseEmitterList(list(el({ id: 's', spawn: sp({ mode: 'split', rule: 'lifecycle-split-0' }) })));
  check('S1 split mode parses as itself, rule kept as authored',
    parsed.length === 1 && parsed[0].spawn.mode === 'split' && parsed[0].spawn.rule === 'lifecycle-split-0');
  const once = EL.serializeEmitterList(parsed);
  const reparsed = EL.parseEmitterList(once);
  check('S1 serialize / parse round-trip is stable for a split element',
    isDeepStrictEqual(reparsed[0].spawn, parsed[0].spawn)
    && EL.serializeEmitterList(reparsed) === once);
  const noRule = EL.parseEmitterList(list(el({ spawn: sp({ mode: 'split' }) })));
  check('S1 a split without a rule field still parses (validation reports it, parse does not repair it)',
    noRule[0].spawn.mode === 'split' && noRule[0].spawn.rule === undefined);
}

// ── S2. item 21: pre-c2 serialisation is byte-identical ────
{
  const plain = EL.serializeEmitterList(EL.parseEmitterList(list(
    el({ weight: 2 }),
    el({ shape: 'box', parentId: undefined }),
    el({ id: 'kid', parentId: 'root', shape: 'disc' }),
    el({ id: 'root' }),
    el({ id: 'sp1', spawn: sp({ mode: 'ruleSpawn', intensity: 0.5 }) }),
  )));
  check('S2 a split-free list serialises byte-identically to the pre-c2 form',
    plain === '[{"shape":"sphere","respawnShape":"auto","pos":[0,0,0],"rot":[0,0,0],"scale":1,"velMode":"cube","velDir":[0,1,0],"srcKind":"shape","srcRef":"","velSpeed":2,"velSpread":0.5,"velConeAngle":0,"velSpeedWidth":0,"weight":2,"lightUnit":1,"weightFromLight":false},{"shape":"box","respawnShape":"auto","pos":[0,0,0],"rot":[0,0,0],"scale":1,"velMode":"cube","velDir":[0,1,0],"srcKind":"shape","srcRef":"","velSpeed":2,"velSpread":0.5,"velConeAngle":0,"velSpeedWidth":0,"weight":1,"lightUnit":1,"weightFromLight":false},{"shape":"disc","id":"kid","parentId":"root"},{"shape":"sphere","respawnShape":"auto","pos":[0,0,0],"rot":[0,0,0],"scale":1,"velMode":"cube","velDir":[0,1,0],"srcKind":"shape","srcRef":"","velSpeed":2,"velSpread":0.5,"velConeAngle":0,"velSpeedWidth":0,"weight":1,"lightUnit":1,"weightFromLight":false,"id":"root"},{"shape":"sphere","respawnShape":"auto","pos":[0,0,0],"rot":[0,0,0],"scale":1,"velMode":"cube","velDir":[0,1,0],"srcKind":"shape","srcRef":"","velSpeed":2,"velSpread":0.5,"velConeAngle":0,"velSpeedWidth":0,"weight":0,"lightUnit":1,"weightFromLight":false,"id":"sp1","spawn":{"mode":"ruleSpawn","intensity":0.5,"life":0.75,"speed":26,"size":1.1,"gravityScale":1,"drag":0,"curl":0,"emitRate":30,"emitShape":"sphere","emitSpread":0.5,"color":""}}]');
}

// ── S3–S7. validation ──────────────────────────────────────
{
  check('S3 split with no rule => spawn-split-missing-rule',
    isDeepStrictEqual(kinds([el({ spawn: sp({ mode: 'split' }) })]), ['0:spawn-split-missing-rule']));
  check('S3 split with an empty rule => spawn-split-missing-rule',
    isDeepStrictEqual(kinds([el({ spawn: sp({ mode: 'split', rule: '' }) })]), ['0:spawn-split-missing-rule']));
  for (const bad of ['lifecycle-split-x', 'lifecycle-split-16', 'lifecycle-split-01', 'split-1', 'lifecycle-split-0-spawn']) {
    check(`S4 rule '${bad}' => spawn-split-unknown-rule`,
      isDeepStrictEqual(kinds([el({ spawn: sp({ mode: 'split', rule: bad }) })]), ['0:spawn-split-unknown-rule']));
  }
  check('S5 a from on a split element => spawn-topology-unsupported',
    isDeepStrictEqual(
      kinds([el({ id: 'b' }), el({ spawn: sp({ mode: 'split', rule: 'lifecycle-split-0', from: 'b' }) })]),
      ['1:spawn-topology-unsupported']));
  check('S6 split at level 2 => spawn-split-not-level1, level 1 stands',
    isDeepStrictEqual(
      kinds([el({ id: 'a', spawn: sp() }), el({ spawn: sp({ from: 'a', mode: 'split', rule: 'lifecycle-split-0' }) })]),
      ['1:spawn-split-not-level1'])
    && plan([el({ id: 'a', spawn: sp() }), el({ spawn: sp({ from: 'a', mode: 'split', rule: 'lifecycle-split-0' }) })]).levels.length === 1);
  check('S7 a well-formed split reference passes emitter-list validation',
    isDeepStrictEqual(kinds([el({ spawn: sp({ mode: 'split', rule: 'lifecycle-split-0' }) })]), []));
}

// ── P1–P7. the plan binding ────────────────────────────────
{
  const items = [el({ id: 's', spawn: sp({ mode: 'split', rule: 'lifecycle-split-0' }) })];
  const p = plan(items, { gpgpuLifecycle: RESERVED3 });
  check('P1 a bound split level stands as ruleSpawn with the binding on its source',
    p.levels.length === 1 && p.levels[0].mode === 'ruleSpawn'
    && p.sources.length === 1 && p.sources[0].splitRuleId === 'lifecycle-split-0' && p.sources[0].splitCount === 3
    && p.issues.length === 0 && p.fromSpawn === true);
  const c = cfg({ gpgpuEmitters: list(...items), gpgpuLifecycle: RESERVED3 });
  check('P1 the runtime readers see the ruleSpawn surface for a split level',
    AC.auxLevelMode(c, 1) === 'ruleSpawn' && AR.auxRuleSpawnLevel1Active(c) === true);
  check('P2 no lifecycle document => the split level does not stand',
    (() => { const q = plan(items); return q.levels.length === 0
      && isDeepStrictEqual(q.issues.map((i) => `${i.index}:${i.kind}`), ['0:spawn-split-unknown-rule']); })());
  check('P3 an unreserved split (no count) does not bind',
    (() => { const q = plan(items, { gpgpuLifecycle: lifecycleDoc([{ condition: '' }]) });
      return q.levels.length === 0 && q.issues.some((i) => i.kind === 'spawn-split-unknown-rule'); })());
  const twoRows = lifecycleDoc([{ condition: '' }, { condition: '', count: 2 }]);
  check('P4 the binding reads the reserved row by its index id',
    (() => { const q = plan([el({ spawn: sp({ mode: 'split', rule: 'lifecycle-split-1' }) })], { gpgpuLifecycle: twoRows });
      return q.levels.length === 1 && q.sources[0].splitCount === 2; })()
    && plan([el({ spawn: sp({ mode: 'split', rule: 'lifecycle-split-0' }) })], { gpgpuLifecycle: twoRows }).levels.length === 0);
  check('P5 an unbound head takes the whole chain down',
    (() => { const q = plan([
        el({ id: 's', spawn: sp({ mode: 'split', rule: 'lifecycle-split-0' }) }),
        el({ spawn: sp({ from: 's', mode: 'sparkTrail' }) }),
      ]);
      return q.levels.length === 0 && q.sources.length === 0; })());
  check('P6 a non-split plan is untouched by a lifecycle document, sources carry no binding',
    (() => { const q = plan([
        el({ id: 'a', spawn: sp() }),
        el({ spawn: sp({ from: 'a', mode: 'sparkTrail' }) }),
      ], { gpgpuLifecycle: RESERVED3 });
      return q.levels.length === 2 && q.issues.length === 0
        && !('splitRuleId' in q.sources[0]) && !('splitCount' in q.sources[0]); })());
  let legacyEqual = true;
  for (const m1 of ['none', 'deathBurst', 'ruleSpawn', 'emit']) {
    for (const doc of ['', RESERVED3, lifecycleDoc([{ condition: '' }])]) {
      const c = cfg({ gpgpuAuxMode: m1, gpgpuEmitters: '', gpgpuLifecycle: doc });
      const q = AC.resolveAuxLevelPlan(c);
      if (!isDeepStrictEqual(q.levels, AC.resolveAuxChainLevels(c)) || q.fromSpawn !== false) legacyEqual = false;
    }
  }
  check('P7 item 21: spawn-less plans equal the legacy resolution with any lifecycle document', legacyEqual);
}

// ── T1–T7. the tick decision (item 20) ─────────────────────
{
  check('T1 the pair stands only with bits 6 + 13 together',
    SS.splitPairStands(PAIR) === true && SS.splitPairStands(8192) === false
    && SS.splitPairStands(64) === false && SS.splitPairStands(0) === false
    && SS.splitPairStands(NaN) === false);
  const binding = { ruleId: 'lifecycle-split-0', count: 3 };
  const granted = SS.decideSplitTick(binding, [{ index: 5, mask: PAIR, repG: 7 }], 10);
  check('T2 a granted parent: kill confirmed, exactly N births in the granted slots',
    isDeepStrictEqual(granted.confirmedKills, [5]) && granted.births.length === 3
    && isDeepStrictEqual(granted.births.map((b) => b.slot), [0, 1, 2])
    && granted.births.every((b) => b.parent === 5));
  check('T2 lineage of a granted child: .r = the killed parent, generation 1, snapshot carried',
    granted.births.every((b) => isDeepStrictEqual(b.lineage, [5, 7, 7, 1])));
  const refused = SS.decideSplitTick(binding, [{ index: 5, mask: PAIR, repG: 7 }], 2);
  check('T3 a refused parent survives the split and births nothing',
    refused.confirmedKills.length === 0 && refused.births.length === 0
    && refused.decisions.length === 1 && refused.decisions[0].granted === false);
  const two = SS.decideSplitTick(binding, [
    { index: 5, mask: PAIR, repG: 0 },
    { index: 9, mask: PAIR, repG: 0 },
  ], 4);
  check('T4 request order: the first parent is granted whole, the second refused whole',
    isDeepStrictEqual(two.confirmedKills, [5]) && two.births.length === 3
    && two.decisions[1].granted === false && two.decisions[1].births === 0);
  const mixed = SS.decideSplitTick(binding, [
    { index: 5, mask: 0, repG: 0 },
    { index: 9, mask: PAIR, repG: 0 },
  ], 10);
  check('T5 a parent the pair does not stand for is not decided at all',
    mixed.decisions.length === 1 && isDeepStrictEqual(mixed.confirmedKills, [9]));
  const chained = SS.decideSplitTick(binding, [
    { index: 4, mask: PAIR, repG: 0, lineage: [2, 11, 13, 2] },
  ], 10);
  check('T6 a parent with its own lineage texel: cohort propagates, generation advances by one',
    chained.births.length === 3
    && chained.births.every((b) => isDeepStrictEqual(b.lineage, [4, 11, 13, 3])));
  const direct = SR.decideSplitReservations([{ id: 'lifecycle-split-0', parent: 5, count: 3 }], 10);
  check('T7 the tick decisions are the junction\u2019s own (consumed, not re-decided)',
    isDeepStrictEqual(granted.decisions, direct));
}

// ── R1. priority (decision point 10) ───────────────────────
{
  const outcome = SS.decideSplitTick({ ruleId: 'lifecycle-split-0', count: 3 }, [
    { index: 5, mask: PAIR, repG: 0 },
    { index: 9, mask: PAIR, repG: 0 },
  ], 4);
  const candidates = [{ index: 5 }, { index: 9 }, { index: 12 }];
  check('R1 granted parents leave the ordinary candidates; refused parents stay, order preserved',
    isDeepStrictEqual(SS.applySplitPriority(candidates, outcome).map((c) => c.index), [9, 12]));
  check('R1 with no grants the ordinary candidates are untouched',
    isDeepStrictEqual(
      SS.applySplitPriority(candidates, { confirmedKills: [] }).map((c) => c.index), [5, 9, 12]));
}

// ── L1. lineage standing (item 20's test design) ───────────
{
  const items = [el({ id: 's', spawn: sp({ mode: 'split', rule: 'lifecycle-split-0' }) })];
  const on = AC.auxLevelStateRequests(
    plan(items, { gpgpuLifecycle: RESERVED3 }),
    cfg({ gpgpuAuxLineageEnabled: 1, gpgpuAuxRulesEnabled: 0 }));
  const off = AC.auxLevelStateRequests(
    plan(items, { gpgpuLifecycle: RESERVED3 }),
    cfg({ gpgpuAuxLineageEnabled: 0, gpgpuAuxRulesEnabled: 0 }));
  check('L1 lineage explicitly enabled => the split level requests the lineage channel',
    on.length === 1 && on[0].channels.includes('lineage'));
  check('L1 lineage off (the default) => no lineage channel',
    off.length === 1 && !off[0].channels.includes('lineage'));
}

// ── W1. WebGPU routing (decision point 8) ──────────────────
{
  const report = WG.getWebgpuComputeCapabilityReport(
    cfg({ gpgpuAuxMode: 'none', gpgpuEmitters: list(el({ spawn: sp({ mode: 'split', rule: 'lifecycle-split-0' }) })) }));
  check('W1 a split element requests aux and routes the config off WebGPU',
    report.requestedFeatures.includes('aux') && report.canRunRequestedConfig === false);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

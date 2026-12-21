// Dedicated tests for U2-1 (lifecycle composition): the
// kill-kind selection for daemons and stages, and the
// split composition convention — one authored row that
// becomes a true-kill + spawn rule pair sharing one
// condition, whose REP mask carries both bits in a single
// evaluation (the composition U3-6c refers to by the
// primary id lifecycle-split-<n>).
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}`); }
}

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const LC = await loadFile('lib/gpgpuLifecycleRules.ts');
const LIVE = await loadFile('lib/gpgpuParticleRulesLive.ts');

const classify = (rules) => LIVE.classifyLiveRules(rules, {
  names: [], names2: [], groupDefs: [], densityAvailable: true,
});
const VARS = { vel: 0, age: 0, rad: 0, t: 0, state: 0, den: 0 };
const SLOTS = [0, 0, 0, 0, 0, 0, 0, 0];

// --- kill-kind selection: daemons ---
const legacyDaemon = LC.parseLifecycle(JSON.stringify({
  daemons: [{ kind: 'age', mode: 'above', threshold: 3 }],
}));
check('legacy daemon (no kill field) parses as ordinary',
  legacyDaemon !== null && legacyDaemon.daemons[0].kill === 'ordinary');
check('legacy daemon still builds an ordinary kill rule',
  LC.buildLifecycleRules(legacyDaemon)[0].action.type === 'kill');

const trueDaemon = LC.parseLifecycle(JSON.stringify({
  daemons: [{ kind: 'speed', mode: 'below', threshold: 2, kill: 'true' }],
}));
check('daemon kill:true parses', trueDaemon !== null && trueDaemon.daemons[0].kill === 'true');
const trueDaemonRules = LC.buildLifecycleRules(trueDaemon);
check('daemon kill:true builds a true-kill rule with the synthesized condition',
  trueDaemonRules.length === 1 && trueDaemonRules[0].action.type === 'true-kill'
  && trueDaemonRules[0].condition === 'vel < 2' && trueDaemonRules[0].id === 'lifecycle-daemon-0');

const bogusKill = LC.parseLifecycle(JSON.stringify({
  daemons: [{ kind: 'age', mode: 'above', threshold: 1, kill: 'sometimes' }],
}));
check('an unknown kill value falls back to ordinary',
  bogusKill !== null && bogusKill.daemons[0].kill === 'ordinary'
  && LC.buildLifecycleRules(bogusKill)[0].action.type === 'kill');

check('the kill selection survives a serialize round-trip',
  LC.parseLifecycle(LC.serializeLifecycle(trueDaemon)).daemons[0].kill === 'true'
  && LC.parseLifecycle(LC.serializeLifecycle(legacyDaemon)).daemons[0].kill === 'ordinary');

// --- kill-kind selection: stages (the live vocabulary itself) ---
const trueStage = LC.parseLifecycle(JSON.stringify({
  death: { condition: 'age > 0.8', action: { type: 'true-kill' } },
}));
const trueStageRules = LC.buildLifecycleRules(trueStage);
check('a stage can select the true-kill',
  trueStageRules.length === 1 && trueStageRules[0].id === 'lifecycle-death'
  && trueStageRules[0].action.type === 'true-kill');

// --- split composition: document discipline ---
const splitDoc = LC.parseLifecycle(JSON.stringify({
  splits: [{ condition: 'age > 0.5' }, { condition: '' }],
}));
check('a splits-only document is a definition',
  splitDoc !== null && splitDoc.splits.length === 2 && splitDoc.daemons.length === 0);

const brokenSplits = LC.parseLifecycle(JSON.stringify({
  splits: [
    { condition: 'age > 0.5' },
    'not-a-row',
    42,
    null,
    { condition: 42 },
  ],
}));
check('non-row split entries drop individually; a non-string condition becomes always-true',
  brokenSplits !== null && brokenSplits.splits.length === 2
  && brokenSplits.splits[0].condition === 'age > 0.5' && brokenSplits.splits[1].condition === '');

// Condition compilability is a classification-time matter in
// this grammar (validateLiveParticleRule is structural) — a
// stage keeps an unparseable condition verbatim, and a split
// row follows exactly the same discipline.
const stageBadCond = LC.parseLifecycle(JSON.stringify({
  death: { condition: 'age >>', action: { type: 'kill' } },
}));
const splitBadCond = LC.parseLifecycle(JSON.stringify({
  splits: [{ condition: 'age >>' }],
}));
check('split rows follow the stage discipline for conditions (kept verbatim)',
  stageBadCond !== null && stageBadCond.death !== null
  && splitBadCond !== null && splitBadCond.splits.length === 1
  && splitBadCond.splits[0].condition === 'age >>');

const manySplits = LC.parseLifecycle(JSON.stringify({
  splits: Array.from({ length: 20 }, () => ({ condition: '' })),
}));
check('the split cap holds', manySplits !== null && manySplits.splits.length === LC.LIFECYCLE_MAX_SPLITS);

check('split definitions survive a serialize round-trip',
  JSON.stringify(LC.parseLifecycle(LC.serializeLifecycle(splitDoc)).splits)
  === JSON.stringify(splitDoc.splits));
check('a legacy-shaped def object without splits serializes to empty',
  LC.serializeLifecycle({ birth: null, life: null, death: null, daemons: [] }) === '');

// --- split composition: translation into the rule pair ---
const pair = LC.buildLifecycleRules(LC.parseLifecycle(JSON.stringify({
  splits: [{ condition: 'age > 0.5' }],
})));
check('one split row becomes exactly two rules', pair.length === 2);
check('the pair carries the reserved ids',
  pair[0].id === LC.lifecycleSplitRuleId(0) && pair[0].id === 'lifecycle-split-0'
  && pair[1].id === LC.lifecycleSplitSpawnRuleId(0) && pair[1].id === 'lifecycle-split-0-spawn');
check('the pair shares one condition', pair[0].condition === 'age > 0.5' && pair[1].condition === 'age > 0.5');
check('the pair is true-kill + spawn',
  pair[0].action.type === 'true-kill' && pair[1].action.type === 'spawn');
check('both halves validate and classify live',
  pair.every((r) => LIVE.validateLiveParticleRule(r) !== null)
  && classify(pair).every((c) => c.route === 'live'));

const ordered = LC.buildLifecycleRules(LC.parseLifecycle(JSON.stringify({
  birth: { condition: '', action: { type: 'set-state', state: 1 } },
  daemons: [{ kind: 'age', mode: 'above', threshold: 3, kill: 'true' }],
  splits: [{ condition: '' }, { condition: 'vel > 9' }],
})));
check('generated order stays stages, daemons, then split pairs',
  ordered.map((r) => r.id).join(',') === [
    'lifecycle-birth', 'lifecycle-daemon-0',
    'lifecycle-split-0', 'lifecycle-split-0-spawn',
    'lifecycle-split-1', 'lifecycle-split-1-spawn',
  ].join(','));

// --- split composition: the mask carries both bits in one evaluation ---
const splitCls = classify(pair);
const hit = LIVE.evaluateLiveRuleMask(splitCls, { slots: SLOTS, vars: { ...VARS, age: 0.9 } });
check('a matched parent raises the true-kill bit and the spawn bit together',
  (hit.mask & LIVE.LIVE_RULE_TRUE_KILL_BIT) !== 0 && (hit.mask & LIVE.LIVE_RULE_SPAWN_BIT) !== 0
  && hit.matched.includes('lifecycle-split-0') && hit.matched.includes('lifecycle-split-0-spawn'));
check('a matched parent does NOT raise the ordinary kill bit from the split',
  (hit.mask & LIVE.LIVE_RULE_KILL_BIT) === 0);
const miss = LIVE.evaluateLiveRuleMask(splitCls, { slots: SLOTS, vars: { ...VARS, age: 0.2 } });
check('an unmatched parent raises neither bit',
  (miss.mask & LIVE.LIVE_RULE_TRUE_KILL_BIT) === 0 && (miss.mask & LIVE.LIVE_RULE_SPAWN_BIT) === 0);

// --- merge discipline and REP standing ---
const mergedSplit = LC.resolveLiveRulesWithLifecycle({
  gpgpuParticleRulesLive: JSON.stringify([
    { id: 'mine', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'kill' } },
  ]),
  gpgpuLifecycle: JSON.stringify({ splits: [{ condition: '' }] }),
});
check('split rules merge after user rules',
  mergedSplit.length === 3 && mergedSplit[0].id === 'mine'
  && mergedSplit[1].id === 'lifecycle-split-0' && mergedSplit[2].id === 'lifecycle-split-0-spawn');
const ownedSplit = LC.resolveLiveRulesWithLifecycle({
  gpgpuParticleRulesLive: JSON.stringify([
    { id: 'lifecycle-split-0', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'kill' } },
  ]),
  gpgpuLifecycle: JSON.stringify({ splits: [{ condition: '' }] }),
});
check('a user-owned split id is not duplicated (per-id skip, as for stages and daemons)',
  ownedSplit.filter((r) => r.id === 'lifecycle-split-0').length === 1 && ownedSplit.length === 2);

check('a split-only config stands the REP',
  LC.lifecycleRepStands(
    { gpgpuLifecycle: JSON.stringify({ splits: [{ condition: '' }] }) },
    { names: [], names2: [], groupDefs: [], densityAvailable: true },
  ) === true);
check('an empty config does not stand the REP through splits',
  LC.lifecycleRepStands({ gpgpuLifecycle: '' }, { names: [], names2: [], groupDefs: [], densityAvailable: true }) === false);

// --- no-definition and legacy documents are untouched ---
check('no definition builds no rules', LC.buildLifecycleRules(null).length === 0);
const legacyDoc = {
  birth: { condition: 'age < 0.05', action: { type: 'set-state', state: 1 } },
  life: null,
  death: { condition: '', action: { type: 'kill' } },
  daemons: [{ kind: 'age', mode: 'above', threshold: 0.9 }],
};
const legacyBuilt = LC.buildLifecycleRules(LC.parseLifecycle(JSON.stringify(legacyDoc)));
check('a legacy document builds exactly the legacy rule list',
  legacyBuilt.map((r) => `${r.id}:${r.action.type}`).join(',')
  === 'lifecycle-birth:set-state,lifecycle-death:kill,lifecycle-daemon-0:kill');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);

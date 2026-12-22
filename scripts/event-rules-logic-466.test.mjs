// #466 — event-driven logic small set (UE5 #48 visual scripting,
// scoped form): SetParameter / retained state / If-Else / typed
// internal events (timer, scene) on top of lib/eventRules.ts.
// Identity: rules that use none of the new vocabulary evaluate
// exactly as before (the x > 0.5 baseline from the track-2
// verification: fires at x=0.9, silent at x=0.1), and a legacy
// payload round-trips byte-identically.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'er466-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const storageData = new Map();
globalThis.window = {
  localStorage: {
    getItem: (k) => (storageData.has(k) ? storageData.get(k) : null),
    setItem: (k, v) => { storageData.set(k, String(v)); },
    removeItem: (k) => { storageData.delete(k); },
  },
  history: { replaceState: () => {} },
  location: { pathname: '/', search: '' },
};

await build({
  stdin: {
    contents: `
      export {
        validateEventRule, validateEventRules, parseEventRulesData, serializeEventRules,
        loadEventRules, saveEventRules, evaluateEventRules, evaluatePredicateTransitions,
        eventRuleMatches, dispatchEventRuleActions, createEventRuleState, sharedEventRuleState,
        resetEventRuleState, applySetParameterToConfig, applyEventRuleParameterAction,
        createEventRuleEvaluationLog, loadEventRulesPreserved, saveEventRulesPreserving,
        setEventRuleParameterSink, getEventRuleParameterSink, setEventRuleActionPerformer,
        fireEventRulesLive, findEventRuleSettableParameter,
        EVENT_RULE_SETTABLE_PARAMETERS, EVENT_RULE_VARIABLES, EVENT_RULE_SCENE_EVENTS,
        EVENT_RULES_STORAGE_KEY,
      } from './lib/eventRules.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
  define: { __LIBRARY_SCOPE__: '"private"' },
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  validateEventRule, validateEventRules, parseEventRulesData, serializeEventRules,
  loadEventRules, saveEventRules, evaluateEventRules, evaluatePredicateTransitions,
  dispatchEventRuleActions, createEventRuleState, sharedEventRuleState,
  resetEventRuleState, applySetParameterToConfig, applyEventRuleParameterAction,
  setEventRuleParameterSink, getEventRuleParameterSink, setEventRuleActionPerformer,
  createEventRuleEvaluationLog, loadEventRulesPreserved, saveEventRulesPreserving,
  fireEventRulesLive, findEventRuleSettableParameter,
  EVENT_RULE_SETTABLE_PARAMETERS, EVENT_RULE_VARIABLES, EVENT_RULE_SCENE_EVENTS,
  EVENT_RULES_STORAGE_KEY,
} = lib;

const rule = (over = {}) => ({ id: 'r1', event: 'beat', actions: [{ type: 'synth-note', note: 60 }], ...over });
const storage = globalThis.window.localStorage;

// --- A. legacy baseline invariance -----------------------------------
{
  const baseline = rule({ condition: 'x > 0.5' });
  check('A1 baseline fires at x=0.9', evaluateEventRules([baseline], { type: 'beat' }, { x: 0.9 }).length === 1);
  check('A2 baseline silent at x=0.1', evaluateEventRules([baseline], { type: 'beat' }, { x: 0.1 }).length === 0);
  const rules = [rule(), rule({ id: 'b', actions: [{ type: 'synth-note', note: 62 }, { type: 'synth-note', note: 64 }] })];
  check('A3 legacy order preserved', evaluateEventRules(rules, { type: 'beat' }).map((a) => a.note).join(',') === '60,62,64');
  const legacy = [rule(), rule({ id: 'r2', event: 'pattern-boundary', condition: 'step == 0', actions: [{ type: 'synth-note', semitoneOffset: 7, gain: 0.5 }] })];
  check('A4 legacy payload round-trips byte-identically',
    JSON.stringify(parseEventRulesData(serializeEventRules(legacy))) === JSON.stringify(validateEventRules(legacy)));
  check('A5 unknown variable still rejected', validateEventRule(rule({ condition: 'bogus > 1' })) === null);
  check('A6 state variables registered', EVENT_RULE_VARIABLES.slice(-4).join(',') === 'state0,state1,state2,state3'
    && validateEventRule(rule({ condition: 'state0 > 1' })) !== null
    && validateEventRule(rule({ condition: 'state9 > 1' })) === null);
}

// --- B. set-parameter validation --------------------------------------
{
  const sp = (over = {}) => rule({ actions: [{ type: 'set-parameter', key: 'gpgpuGravity', value: 1, ...over }] });
  check('B1 numeric key accepted', validateEventRule(sp()) !== null);
  check('B2 numeric value clamped high', validateEventRule(sp({ key: 'timeScale', value: 99 })).actions[0].value === 3);
  check('B3 numeric value clamped low', validateEventRule(sp({ key: 'gpgpuSize', value: -1 })).actions[0].value === 0.5);
  check('B4 unknown key rejected', validateEventRule(sp({ key: 'bogus' })) === null
    && validateEventRule(sp({ key: 'gpgpuCount' })) === null);
  check('B5 boolean for numeric key rejected', validateEventRule(sp({ value: true })) === null);
  check('B6 number for boolean key rejected', validateEventRule(sp({ key: 'gpgpuTrailEnabled', value: 1 })) === null);
  check('B7 boolean key accepted', validateEventRule(sp({ key: 'gpgpuTrailEnabled', value: true })) !== null);
  check('B8 non-finite value rejected', validateEventRule(sp({ value: NaN })) === null);
  check('B9 stateInit validated', validateEventRule(rule({ stateInit: [1, 2] }))?.stateInit?.join(',') === '1,2'
    && validateEventRule(rule({ stateInit: [NaN] })) === null
    && validateEventRule(rule({ stateInit: 'x' })) === null);
}

// --- C. set-parameter evaluation / application ------------------------
{
  const rules = [
    rule({ id: 'a', actions: [{ type: 'set-parameter', key: 'gpgpuGravity', value: 0.2 }] }),
    rule({ id: 'b', actions: [{ type: 'set-parameter', key: 'timeScale', value: 1.5 }] }),
  ];
  const out = evaluateEventRules(rules, { type: 'beat' });
  check('C1 evaluated in rule order', out.length === 2 && out[0].value === 0.2 && out[1].value === 1.5);
  let paramSeen = 0;
  let noteSeen = 0;
  dispatchEventRuleActions(out, { setParameter: () => { paramSeen += 1; }, synthNote: () => { noteSeen += 1; } });
  check('C2 dispatch routes set-parameter only', paramSeen === 2 && noteSeen === 0);
  let threw = false;
  try { dispatchEventRuleActions(out, {}); } catch { threw = true; }
  check('C3 dispatch without handler is a no-op', !threw);

  const baseCfg = { gpgpuGravity: 0.5, timeScale: 1, gpgpuTrailEnabled: false };
  const next = applySetParameterToConfig(baseCfg, { type: 'set-parameter', key: 'gpgpuGravity', value: 1.25 });
  check('C4 apply returns new config with the value', next !== baseCfg && next.gpgpuGravity === 1.25 && baseCfg.gpgpuGravity === 0.5);
  check('C5 next-step reader sees the new value', ((cfg) => cfg.gpgpuGravity)(next) === 1.25 && ((cfg) => cfg.gpgpuGravity)(baseCfg) === 0.5);
  check('C6 same value returns the same object', applySetParameterToConfig(baseCfg, { type: 'set-parameter', key: 'gpgpuGravity', value: 0.5 }) === baseCfg);
  check('C7 unknown key returns the same object', applySetParameterToConfig(baseCfg, { type: 'set-parameter', key: 'nope', value: 1 }) === baseCfg);
  check('C8 type mismatch returns the same object', applySetParameterToConfig(baseCfg, { type: 'set-parameter', key: 'gpgpuTrailEnabled', value: 1 }) === baseCfg);
  const applied = out.reduce((cfg, a) => applySetParameterToConfig(cfg, a), { ...baseCfg });
  check('C9 distinct keys both apply', applied.gpgpuGravity === 0.2 && applied.timeScale === 1.5);

  // 追494: competing writes in one step are rejected with a
  // diagnostic — the first write stands, never last-wins.
  const clash = [
    rule({ id: 'a', actions: [{ type: 'set-parameter', key: 'gpgpuGravity', value: 0.2 }] }),
    rule({ id: 'b', actions: [{ type: 'set-parameter', key: 'gpgpuGravity', value: 1.5 }] }),
  ];
  const clashLog = createEventRuleEvaluationLog();
  const clashOut = evaluateEventRules(clash, { type: 'beat' }, {}, undefined, clashLog);
  check('C13 competing write rejected: first stands', clashOut.length === 1 && clashOut[0].value === 0.2);
  check('C14 rejection is diagnosed', clashLog.diagnostics.length === 1
    && clashLog.diagnostics[0].kind === 'conflicting-parameter-write'
    && clashLog.diagnostics[0].key === 'gpgpuGravity' && clashLog.diagnostics[0].ruleId === 'b');
  const clashOut2 = evaluateEventRules(clash, { type: 'beat' }, {}, undefined, clashLog);
  check('C15 a shared log makes the rejection step-wide', clashOut2.length === 0 && clashLog.diagnostics.length === 3,
    `out=${clashOut2.length} diag=${clashLog.diagnostics.length}`);
  const freshLog = createEventRuleEvaluationLog();
  const freshOut = evaluateEventRules(clash, { type: 'beat' }, {}, undefined, freshLog);
  check('C16 a new step starts with a clean write set',
    freshOut.length === 1 && freshLog.diagnostics.length === 1 && freshLog.diagnostics[0].ruleId === 'b');
  const selfClash = [rule({ id: 's', actions: [
    { type: 'set-parameter', key: 'gpgpuGravity', value: 0.2 },
    { type: 'set-parameter', key: 'gpgpuGravity', value: 1.5 },
  ] })];
  const selfLog = createEventRuleEvaluationLog();
  const selfOut = evaluateEventRules(selfClash, { type: 'beat' }, {}, undefined, selfLog);
  check('C17 competing writes inside one list are rejected too',
    selfOut.length === 1 && selfOut[0].value === 0.2 && selfLog.diagnostics[0]?.ruleId === 's');

  setEventRuleParameterSink(null);
  check('C10 no sink: action dropped, returns false', applyEventRuleParameterAction(out[0]) === false);
  const sunk = [];
  setEventRuleParameterSink((a) => sunk.push(a));
  check('C11 sink receives the action', applyEventRuleParameterAction(out[0]) === true && sunk.length === 1 && sunk[0] === out[0]);
  setEventRuleParameterSink(null);
  check('C12 sink cleared', getEventRuleParameterSink() === null);
}

// --- D. retained state (per rule, declared initials) --------------
{
  const counter = [
    rule({ id: 'count', actions: [
      { type: 'set-state', slot: 0, expr: 'state0 + 1' },
      { type: 'if', condition: 'state0 >= 2', then: [{ type: 'synth-note', note: 60 }] },
    ] }),
  ];
  const state = createEventRuleState();
  const e1 = evaluateEventRules(counter, { type: 'beat' }, {}, state);
  check('D1 first event: counter at 1, gate silent', e1.length === 0 && state.entries.count.values[0] === 1);
  const e2 = evaluateEventRules(counter, { type: 'beat' }, {}, state);
  check('D2 second event: same input now fires on retained state', e2.length === 1 && e2[0].note === 60 && state.entries.count.values[0] === 2);
  const e3 = evaluateEventRules(counter, { type: 'beat' }, {}, state);
  check('D3 third event: keeps firing, state keeps counting', e3.length === 1 && state.entries.count.values[0] === 3);

  const iso = [rule({ id: 'other', condition: 'state0 >= 1', actions: [{ type: 'synth-note', note: 63 }] })];
  check('D4 state is per rule: a fresh rule does not see the counter',
    evaluateEventRules(iso, { type: 'beat' }, {}, state).length === 0);

  const declared = [rule({ id: 'decl', stateInit: [2], condition: 'state0 >= 2', actions: [{ type: 'synth-note', note: 64 }] })];
  const dState = createEventRuleState();
  check('D5 declared initial value applies from the first event', evaluateEventRules(declared, { type: 'beat' }, {}, dState).length === 1);
  const redeclared = [rule({ id: 'decl', stateInit: [0], condition: 'state0 >= 2', actions: [{ type: 'synth-note', note: 64 }] })];
  check('D6 changing the declaration restarts from the new initials',
    evaluateEventRules(redeclared, { type: 'beat' }, {}, dState).length === 0 && dState.entries.decl.values[0] === 0);
  check('D7 stateInit survives a persistence round-trip',
    JSON.stringify(parseEventRulesData(serializeEventRules(declared))) === JSON.stringify(validateEventRules(declared)));

  const pure = [
    rule({ id: 'p1', stateInit: [2], actions: [
      { type: 'set-state', slot: 0, expr: 'state0 + 1' },
      { type: 'if', condition: 'state0 >= 3', then: [{ type: 'synth-note', note: 61 }] },
    ] }),
  ];
  const r1 = evaluateEventRules(pure, { type: 'beat' });
  const r2 = evaluateEventRules(pure, { type: 'beat' });
  check('D8 no-state evaluation is deterministic (initials + within-call sequence only)',
    JSON.stringify(r1) === JSON.stringify(r2) && r1.length === 1 && r1[0].note === 61);

  const velState = createEventRuleState();
  evaluateEventRules([rule({ id: 'v', actions: [{ type: 'set-state', slot: 3, expr: 'vel * 2' }] })], { type: 'beat' }, { vel: 0.4 }, velState);
  check('D9 set-state expr reads the event context', Math.abs(velState.entries.v.values[3] - 0.8) < 1e-12, String(velState.entries.v?.values[3]));

  const nfState = createEventRuleState();
  evaluateEventRules([rule({ id: 'nf', stateInit: [7], actions: [{ type: 'set-state', slot: 0, expr: '1 / (vel - vel)' }] })], { type: 'beat' }, { vel: 1 }, nfState);
  check('D10 non-finite expr result stores 0 (was initialised to 7)', nfState.entries.nf.values[0] === 0);

  // predicate path: set-state applies on the rising edge only
  const pState = createEventRuleState();
  const pred = [rule({ id: 'pp', event: 'predicate', condition: 'step >= 4', actions: [{ type: 'set-state', slot: 1, expr: 'state1 + 1' }] })];
  const t1 = evaluatePredicateTransitions(pred, { step: 5 }, new Map(), pState);
  const t2 = evaluatePredicateTransitions(pred, { step: 6 }, t1.next, pState);
  check('D11 predicate set-state applies once per rising edge', pState.entries.pp.values[1] === 1 && t2.actions.length === 0);

  // live path shares the module state across events
  resetEventRuleState();
  saveEventRules(storage, counter.map((r) => ({ ...r, event: 'midi-note' })));
  const performed = [];
  setEventRuleActionPerformer((actions) => performed.push(...actions));
  const f1 = fireEventRulesLive({ type: 'midi-note', note: 60 }, { note: 60 });
  const f2 = fireEventRulesLive({ type: 'midi-note', note: 60 }, { note: 60 });
  const f3 = fireEventRulesLive({ type: 'midi-note', note: 60 }, { note: 60 });
  check('D12 live path retains state across events', f1 === 0 && f2 === 1 && f3 === 1 && performed.length === 2 && sharedEventRuleState.entries.count.values[0] === 3,
    `${f1}/${f2}/${f3} state=${sharedEventRuleState.entries.count?.values[0]}`);
  setEventRuleActionPerformer(null);
  resetEventRuleState();
  check('D13 reset clears every rule entry', Object.keys(sharedEventRuleState.entries).length === 0);
}

// --- E. if / else --------------------------------------------------------
{
  const branch = (cond) => rule({ actions: [{ type: 'if', condition: cond, then: [{ type: 'synth-note', note: 62 }], else: [{ type: 'synth-note', note: 64 }] }] });
  check('E1 if true takes then', evaluateEventRules([branch('vel > 0.5')], { type: 'beat' }, { vel: 0.8 })[0]?.note === 62);
  check('E2 if false takes else', evaluateEventRules([branch('vel > 0.5')], { type: 'beat' }, { vel: 0.2 })[0]?.note === 64);
  const noElse = rule({ actions: [{ type: 'if', condition: 'vel > 0.5', then: [{ type: 'synth-note', note: 62 }] }] });
  check('E3 if false without else yields nothing', evaluateEventRules([noElse], { type: 'beat' }, { vel: 0.2 }).length === 0);
  const mixed = rule({ actions: [{ type: 'synth-note', note: 60 }, { type: 'if', condition: '1', then: [{ type: 'synth-note', note: 62 }] }, { type: 'synth-note', note: 64 }] });
  check('E4 branch splices in place, order preserved', evaluateEventRules([mixed], { type: 'beat' }).map((a) => a.note).join(',') === '60,62,64');
  const nested = rule({ actions: [{ type: 'if', condition: '1', then: [{ type: 'if', condition: 'vel > 0.5', then: [{ type: 'synth-note', note: 65 }] }] }] });
  check('E5 nested if (depth 2) resolves', evaluateEventRules([nested], { type: 'beat' }, { vel: 0.9 })[0]?.note === 65);
  const deep = rule({ actions: [{ type: 'if', condition: '1', then: [{ type: 'if', condition: '1', then: [{ type: 'if', condition: '1', then: [{ type: 'synth-note' }] }] }] }] });
  check('E6 depth 3 rejected at validation', validateEventRule(deep) === null);
  check('E7 broken if condition rejected', validateEventRule(rule({ actions: [{ type: 'if', condition: 'vel >>', then: [{ type: 'synth-note' }] }] })) === null);
  check('E8 empty then rejected', validateEventRule(rule({ actions: [{ type: 'if', condition: '1', then: [] }] })) === null);
  check('E9 empty if condition rejected', validateEventRule(rule({ actions: [{ type: 'if', condition: '', then: [{ type: 'synth-note' }] }] })) === null);

  const stateBranch = [
    rule({ id: 'sb', actions: [
      { type: 'set-state', slot: 0, expr: 'vel' },
      { type: 'if', condition: 'state0 > 0.5', then: [{ type: 'synth-note', note: 66 }], else: [{ type: 'synth-note', note: 67 }] },
    ] }),
  ];
  const sbState = createEventRuleState();
  check('E10 if condition reads state written earlier in the same list',
    evaluateEventRules(stateBranch, { type: 'beat' }, { vel: 0.9 }, sbState)[0]?.note === 66
    && evaluateEventRules(stateBranch, { type: 'beat' }, { vel: 0.1 }, sbState)[0]?.note === 67);
  const branchState = [
    rule({ id: 'bs', actions: [{ type: 'if', condition: 'vel > 0.5', then: [{ type: 'set-state', slot: 2, expr: '9' }] }] }),
  ];
  const bsState = createEventRuleState();
  evaluateEventRules(branchState, { type: 'beat' }, { vel: 0.1 }, bsState);
  check('E11 set-state in an untaken branch does not apply', bsState.entries.bs.values[2] === 0);
  evaluateEventRules(branchState, { type: 'beat' }, { vel: 0.9 }, bsState);
  check('E12 set-state in the taken branch applies', bsState.entries.bs.values[2] === 9);
}

// --- F. typed internal events -------------------------------------------
{
  const timerRule = rule({ id: 'tm', event: 'timer', condition: 'step >= 3', actions: [{ type: 'synth-note', note: 70 }] });
  check('F1 timer rule fires on its tick', evaluateEventRules([timerRule], { type: 'timer', tick: 3, step: 3 }, { step: 3 }).length === 1);
  check('F2 timer rule silent before the tick', evaluateEventRules([timerRule], { type: 'timer', tick: 2, step: 2 }, { step: 2 }).length === 0);
  check('F3 timer rule does not fire on beat', evaluateEventRules([timerRule], { type: 'beat' }, { step: 9 }).length === 0);

  const sceneRule = rule({ id: 'sc', event: 'scene', sceneEvent: 'preset-applied', actions: [{ type: 'synth-note', note: 71 }] });
  check('F4 scene rule fires on its scene event', evaluateEventRules([sceneRule], { type: 'scene', sceneEvent: 'preset-applied' }).length === 1);
  check('F5 scene rule silent on another scene event', evaluateEventRules([sceneRule], { type: 'scene', sceneEvent: 'something-else' }).length === 0);
  check('F6 unspecified event name does not filter', evaluateEventRules([sceneRule], { type: 'scene' }).length === 1);
  const anyScene = rule({ id: 'sc2', event: 'scene', actions: [{ type: 'synth-note', note: 72 }] });
  check('F7 scene rule without a name fires on any scene event', evaluateEventRules([anyScene], { type: 'scene', sceneEvent: 'preset-applied' }).length === 1);
  check('F8 unknown scene event name rejected', validateEventRule(rule({ event: 'scene', sceneEvent: 'bogus' })) === null);
  check('F9 scene vocabulary is exactly preset-applied', EVENT_RULE_SCENE_EVENTS.join(',') === 'preset-applied');

  saveEventRules(storage, [timerRule, sceneRule]);
  const performed = [];
  setEventRuleActionPerformer((actions) => performed.push(...actions));
  const tf = fireEventRulesLive({ type: 'timer', tick: 3, step: 3 }, { step: 3 });
  const sf = fireEventRulesLive({ type: 'scene', sceneEvent: 'preset-applied' });
  check('F10 live path fires timer and scene rules', tf === 1 && sf === 1 && performed.map((a) => a.note).join(',') === '70,71',
    `${tf}/${sf} ${JSON.stringify(performed)}`);
  setEventRuleActionPerformer(null);
  storage.removeItem(EVENT_RULES_STORAGE_KEY);
}

// --- G. persistence with the new vocabulary ------------------------------
{
  const mixed = [
    rule(),
    rule({ id: 'n1', event: 'timer', actions: [
      { type: 'set-parameter', key: 'gpgpuGravity', value: 1.5 },
      { type: 'set-state', slot: 0, expr: 'state0 + 1' },
      { type: 'if', condition: 'state0 > 2', then: [{ type: 'synth-note', note: 65 }], else: [{ type: 'set-parameter', key: 'autoLod', value: true }] },
    ] }),
    rule({ id: 'n2', event: 'scene', sceneEvent: 'preset-applied', actions: [{ type: 'synth-note', note: 66 }] }),
  ];
  check('G1 mixed payload round-trips byte-identically',
    JSON.stringify(parseEventRulesData(serializeEventRules(mixed))) === JSON.stringify(validateEventRules(mixed)));
  const stored = JSON.stringify([
    rule({ id: 'bad', actions: [{ type: 'set-parameter', key: 'bogus', value: 1 }] }),
    rule({ id: 'ok' }),
  ]);
  check('G2 broken new-action rule dropped, legacy kept', parseEventRulesData(stored).map((r) => r.id).join(',') === 'ok');
  saveEventRules(storage, mixed);
  check('G3 save/load preserves the mixed rules', JSON.stringify(loadEventRules(storage)) === JSON.stringify(validateEventRules(mixed)));
  storage.removeItem(EVENT_RULES_STORAGE_KEY);
}

// --- I. preserved unknown-vocabulary rules (追494) ------------------------
{
  const unknownRule = { id: 'future-1', event: 'beat', actions: [{ type: 'teleport', amount: 3 }] };
  const validRule = { id: 'ok-1', event: 'beat', actions: [{ type: 'synth-note', note: 60 }] };
  const garbage = [42, null, { noId: true }, { id: 'bad id!', event: 'beat', actions: [] }];
  storage.setItem(EVENT_RULES_STORAGE_KEY, JSON.stringify([unknownRule, validRule, ...garbage]));
  const loaded = loadEventRulesPreserved(storage);
  check('I1 preserved loader keeps the valid rule', loaded.rules.length === 1 && loaded.rules[0].id === 'ok-1');
  check('I2 unknown-vocabulary rule preserved verbatim',
    loaded.preserved.length === 1 && JSON.stringify(loaded.preserved[0]) === JSON.stringify(unknownRule));
  check('I3 non-rule garbage is not preserved',
    loaded.preserved.every((p) => p !== null && typeof p === 'object' && typeof p.id === 'string'));
  check('I4 the execution view excludes the unknown rule', loadEventRules(storage).length === 1);
  saveEventRulesPreserving(storage, loaded.rules, loaded.preserved);
  const reloaded = loadEventRulesPreserved(storage);
  check('I5 preserved rule survives an editor save round-trip',
    reloaded.preserved.length === 1 && JSON.stringify(reloaded.preserved[0]) === JSON.stringify(unknownRule) && reloaded.rules.length === 1);
  check('I6 raw storage still contains the unknown action type',
    (storage.getItem(EVENT_RULES_STORAGE_KEY) ?? '').includes('"teleport"'));
  saveEventRulesPreserving(storage, [], []);
  check('I7 an empty save clears the key', storage.getItem(EVENT_RULES_STORAGE_KEY) === null);
}

// --- H. settable table pins against the sources ---------------------------
{
  const catalog = readFileSync(join(ROOT, 'lib/parameterCatalog.ts'), 'utf8');
  const typeSources = ['configCore.ts', 'configGpgpu.ts', 'configLayer1.ts', 'configLayer2.ts', 'configLayer3.ts', 'configAudio.ts', 'configAmbient.ts']
    .map((f) => readFileSync(join(ROOT, 'types', f), 'utf8')).join('\n');
  check('H1 table has 13 entries with unique keys',
    EVENT_RULE_SETTABLE_PARAMETERS.length === 13
    && new Set(EVENT_RULE_SETTABLE_PARAMETERS.map((e) => e.key)).size === 13);
  for (const entry of EVENT_RULE_SETTABLE_PARAMETERS) {
    if (entry.kind === 'number') {
      const m = catalog.match(new RegExp(`key: '${entry.key}', label: [^,]+, tab: '[^']+', min: (-?[0-9.]+), max: (-?[0-9.]+)`));
      check(`H2 catalog range matches for ${entry.key}`, !!m && Number(m[1]) === entry.min && Number(m[2]) === entry.max,
        m ? `${m[1]}..${m[2]} vs ${entry.min}..${entry.max}` : 'no catalog entry');
      check(`H3 ${entry.key} is a number field`, new RegExp(`\\b${entry.key}: number;`).test(typeSources));
    } else {
      check(`H3 ${entry.key} is a boolean field`, new RegExp(`\\b${entry.key}: boolean;`).test(typeSources));
    }
  }
  const presetActions = readFileSync(join(ROOT, 'lib/useAppPresetActions.ts'), 'utf8');
  check('H4 preset actions fire the scene event', presetActions.includes("fireEventRulesLive({ type: 'scene', sceneEvent: 'preset-applied' })"));
  const controller = readFileSync(join(ROOT, 'lib/useAudioController.ts'), 'utf8');
  check('H5 controller drives timer rules and registers the sink',
    controller.includes("type: 'timer'") && controller.includes('setEventRuleParameterSink'));
  const synth = readFileSync(join(ROOT, 'lib/audioSynth.ts'), 'utf8');
  check('H6 step boundary routes set-parameter through the sink',
    synth.includes('applyEventRuleParameterAction') && synth.includes('sharedEventRuleState'));
  check('H7 every table key resolves', EVENT_RULE_SETTABLE_PARAMETERS.every((e) => findEventRuleSettableParameter(e.key) === e));
  const editor = readFileSync(join(ROOT, 'components/controlPanelEventRules.tsx'), 'utf8');
  check('H8 editor preserves unknown-vocabulary rules on save',
    editor.includes('loadEventRulesPreserved') && editor.includes('saveEventRulesPreserving'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

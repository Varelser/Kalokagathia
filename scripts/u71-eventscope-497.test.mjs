#!/usr/bin/env node
// u71-eventscope-497.test.mjs — Unit 497: U7-1 EVENT-SCOPE
// (determination M-13, 2026-12-24). Pins the five
// determination items of EVENT-SCOPE on the routes that
// consume them:
//   S-1 scoped force permits: a state-bound force-gate
//     touches only the particles inside its scope (target
//     ∧ state binding). A particle outside the scope keeps
//     its permit; a particle in scope without a covering
//     permit loses the force. Checked on the CPU twin
//     (value-exact) and in the generated GLSL / WGSL REP
//     text (the scoped accumulator form).
//   S-2 a force-chunk (global force order) inside a
//     state-bound container is refused at validation:
//     a state-bound rule-box (own condition text or a
//     wired state condition), anything nested in it, and
//     a sim-zone's interior. A plain cluster and an
//     unbound box stay valid.
//   S-3 save capacity: a graph whose compiled rules
//     exceed the row-list store is refused wholesale with
//     the excess ids in the reason — never a partial save
//     reported as success. The row-list save refuses the
//     same way (patch null).
//   S-4 state diagnostics: analyzePipelineGraphStates
//     lists bound states and transitions, and reports a
//     transition whose destination no event binds
//     ('transition-destination-unbound').
//   S-5 group / state independence (CPU model): a matched
//     set-group writes the returned group only, a matched
//     set-state the returned state only; neither
//     overwrites the other, in both rule orders, on the
//     main twin and the Aux twin.
//   Condition consumption (completion condition 6): two
//     conditions wired directly into one action both take
//     effect (AND); a condition wired into a rule-box
//     takes effect; group-is / prev / data-match wired
//     into a condition report 'condition-not-representable'
//     instead of silently becoming always-true; math-*,
//     group-aggregate, slot-read and channel-read
//     synthesize to their live variables.
//
// Run: node scripts/u71-eventscope-497.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond, extra = '') => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name} ${extra}`); }
};

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const C = await load('lib/pipelineCompiler.ts');
const P = await load('lib/pipelineGraph.ts');
const L = await load('lib/gpgpuParticleRulesLive.ts');
const PS = await load('lib/pipelinePersist.ts');

const OPTS = { names: ['a', 'b', 'c', 'd'], names2: ['i', 'j', 'k', 'l'], groupDefs: [], densityAvailable: false };
const J = (v) => JSON.stringify(v);
const classify = (rules) => L.classifyLiveRules(L.resolveLiveParticleRules(J(rules)), OPTS);
const graphOf = (nodes, edges = []) => P.validatePipelineGraph({ format: 'pipeline-graph-v1', nodes, edges });
const node = (id, kind, params = {}, extra = {}) => ({ id, kind, label: id, enabled: true, params, ...extra });
const WIND = L.LIVE_RULE_FORCE_BITS.wind;
const GRAV = L.LIVE_RULE_FORCE_BITS.gravity;
// The CPU twin's full permit: every force bit the mask
// carries (the G10 five + the extension four + custom +
// meander), summed from the exported bit constants.
const FULL = Object.values(L.LIVE_RULE_FORCE_BITS).reduce((a, b) => a + b, 0)
  + Object.values(L.LIVE_RULE_EXT_FORCE_BITS).reduce((a, b) => a + b, 0)
  + L.LIVE_RULE_CUSTOM_FORCE_BIT + L.LIVE_RULE_MEANDER_FORCE_BIT;

// ---- S-1: scoped permits on the CPU twin --------------------------------
{
  const rules = [
    { id: 'gate-wind-s1', enabled: true, target: { type: 'all' }, condition: '(state == 1) * (vel > 2)', action: { type: 'force-gate', force: 'wind' } },
  ];
  const classified = classify(rules);
  const at = (state, vel) => L.evaluateLiveRuleStep(classified, {
    slots: [0, 0, 0, 0, 0, 0, 0, 0],
    vars: { vel, age: 0, rad: 0, t: 0, state, den: 0 },
  });
  check('s1-1 out-of-scope particle keeps the wind permit (state 0, fast)',
    (at(0, 9).mask & WIND) !== 0, `mask=${at(0, 9).mask}`);
  check('s1-2 in-scope matched particle keeps the wind permit (state 1, fast)',
    (at(1, 9).mask & WIND) !== 0, `mask=${at(1, 9).mask}`);
  check('s1-3 in-scope unmatched particle loses wind only (state 1, slow)',
    (at(1, 1).mask & WIND) === 0 && (at(1, 1).mask & GRAV) !== 0, `mask=${at(1, 1).mask}`);
  check('s1-4 out-of-scope slow particle keeps the full permit',
    at(0, 1).mask === FULL, `mask=${at(0, 1).mask}`);
}
{
  // The two-scope case: a gate bound to state 1 and a gate
  // bound to state 2 both name wind. "Outside scope A"
  // must not read as "permitted" for a particle inside
  // scope B whose B-condition fails.
  const rules = [
    { id: 'gate-a', enabled: true, target: { type: 'all' }, condition: 'state == 1', action: { type: 'force-gate', force: 'wind' } },
    { id: 'gate-b', enabled: true, target: { type: 'all' }, condition: '(state == 2) * (vel > 5)', action: { type: 'force-gate', force: 'wind' } },
  ];
  const classified = classify(rules);
  const at = (state, vel) => L.evaluateLiveRuleStep(classified, {
    slots: [0, 0, 0, 0, 0, 0, 0, 0],
    vars: { vel, age: 0, rad: 0, t: 0, state, den: 0 },
  }).mask;
  check('s1-5 state 2 slow: inside scope B, unmatched -> wind denied',
    (at(2, 1) & WIND) === 0, `mask=${at(2, 1)}`);
  check('s1-6 state 2 fast: scope B matched -> wind permitted',
    (at(2, 9) & WIND) !== 0, `mask=${at(2, 9)}`);
  check('s1-7 state 1: scope A matched by binding alone -> wind permitted',
    (at(1, 1) & WIND) !== 0, `mask=${at(1, 1)}`);
  check('s1-8 state 0: outside every scope -> wind permitted',
    (at(0, 1) & WIND) !== 0, `mask=${at(0, 1)}`);
}
{
  // Legacy equivalence: an unbound gate keeps the exact
  // pre-S-1 semantics (denied wherever it does not match).
  const rules = [
    { id: 'gate-u', enabled: true, target: { type: 'all' }, condition: 'vel > 2', action: { type: 'force-gate', force: 'wind' } },
  ];
  const classified = classify(rules);
  const at = (vel) => L.evaluateLiveRuleStep(classified, {
    slots: [0, 0, 0, 0, 0, 0, 0, 0],
    vars: { vel, age: 0, rad: 0, t: 0, state: 0, den: 0 },
  }).mask;
  check('s1-9 unbound gate unmatched -> wind denied (legacy)', (at(1) & WIND) === 0);
  check('s1-10 unbound gate matched -> wind permitted (legacy)', (at(9) & WIND) !== 0);
  check('s1-11 no gate rules at all -> full permit',
    L.evaluateLiveRuleStep(classify([]), {
      slots: [0, 0, 0, 0, 0, 0, 0, 0],
      vars: { vel: 0, age: 0, rad: 0, t: 0, state: 0, den: 0 },
    }).mask === FULL);
}
{
  // Scope extraction itself.
  const scopeOf = (text) => {
    const compiled = L.classifyLiveRules(L.resolveLiveParticleRules(J([
      { id: 'x', enabled: true, target: { type: 'all' }, condition: text, action: { type: 'force-gate', force: 'wind' } },
    ])), OPTS);
    return L.liveRuleStateScope(compiled[0].conditionAst);
  };
  check('s1-12 scope of "(state == 1) * (vel > 2)" is [1]', J(scopeOf('(state == 1) * (vel > 2)')) === '[1]');
  check('s1-13 scope of "vel > 2" is null (unbound)', scopeOf('vel > 2') === null);
  check('s1-14 scope of "(state == 1) * (state == 2)" is [] (unsatisfiable)',
    J(scopeOf('(state == 1) * (state == 2)')) === '[]');
  check('s1-15 scope of no condition is null', L.liveRuleStateScope(null) === null);
}
{
  // Shader text: the scoped accumulator form is what the
  // REP builders emit (the GPU twins of the CPU semantics).
  const rules = L.resolveLiveParticleRules(J([
    { id: 'gate-wind-s1', enabled: true, target: { type: 'all' }, condition: '(state == 1) * (vel > 2)', action: { type: 'force-gate', force: 'wind' } },
  ]));
  const frag = L.buildRuleEvalFragment(rules, OPTS);
  check('s1-16 GLSL REP carries the scoped wind accumulators',
    typeof frag === 'string' && frag.includes('fgScopeWind') && frag.includes('fgPermitWind')
    && frag.includes('fgWind = (fgScopeWind > 0.5 && fgPermitWind < 0.5) ? 0.0 : 1.0'),
    typeof frag === 'string' ? '' : 'fragment null');
  const wgsl = L.buildRuleEvalWgsl(rules, OPTS);
  check('s1-17 WGSL REP carries the scoped wind accumulators',
    typeof wgsl === 'string' && wgsl.includes('fgScopeWind') && wgsl.includes('fgPermitWind')
    && wgsl.includes('select(1.0, 0.0, (fgScopeWind > 0.5) && (fgPermitWind < 0.5))'),
    typeof wgsl === 'string' ? '' : 'wgsl null');
  const noGate = L.buildRuleEvalFragment(L.resolveLiveParticleRules(J([
    { id: 'k', enabled: true, target: { type: 'all' }, condition: 'vel > 2', action: { type: 'kill' } },
  ])), OPTS);
  check('s1-18 a gate-free fragment still resolves permits (no fgScope denial)',
    typeof noGate === 'string' && noGate.includes('fgWind = (fgScopeWind > 0.5 && fgPermitWind < 0.5) ? 0.0 : 1.0'));
}

// ---- S-5: group / state independence on the CPU twins -------------------
{
  const rules = [
    { id: 'to-group', enabled: true, target: { type: 'all' }, condition: 'vel > 1', action: { type: 'set-group', id: 'g1' } },
    { id: 'to-state', enabled: true, target: { type: 'all' }, condition: 'vel > 1', action: { type: 'set-state', state: 3 } },
  ];
  const classified = classify(rules);
  const proxy = L.liveGroupStateValue(L.resolveLiveParticleRules(J(rules)), 'g1');
  check('s5-0 group proxy derivation is 1 for the first group', proxy === 1);
  const step = L.evaluateLiveRuleStep(classified, {
    slots: [0, 0, 0, 0, 0, 0, 0, 0],
    vars: { vel: 2, age: 0, rad: 0, t: 0, state: 7, den: 0 },
  });
  check('s5-1 set-state lands in state', step.state === 3, `state=${step.state}`);
  check('s5-2 set-group lands in group, not state', step.group === 1, `group=${step.group}`);
  const reversed = classify([rules[1], rules[0]]);
  const stepR = L.evaluateLiveRuleStep(reversed, {
    slots: [0, 0, 0, 0, 0, 0, 0, 0],
    vars: { vel: 2, age: 0, rad: 0, t: 0, state: 7, den: 0 },
  });
  check('s5-3 rule order does not cross the storages', stepR.state === 3 && stepR.group === 1,
    `state=${stepR.state} group=${stepR.group}`);
  const groupOnly = L.evaluateLiveRuleStep(classify([rules[0]]), {
    slots: [0, 0, 0, 0, 0, 0, 0, 0],
    vars: { vel: 2, age: 0, rad: 0, t: 0, state: 7, den: 0 },
  });
  check('s5-4 a group change alone leaves the state untouched',
    groupOnly.state === 7 && groupOnly.group === 1, `state=${groupOnly.state} group=${groupOnly.group}`);
  const carried = L.evaluateLiveRuleStep(classify([rules[1]]), {
    slots: [0, 0, 0, 0, 0, 0, 0, 0],
    vars: { vel: 2, age: 0, rad: 0, t: 0, state: 7, den: 0 },
    prevGroup: 2,
  });
  check('s5-5 the carried group survives a state transition',
    carried.state === 3 && carried.group === 2, `state=${carried.state} group=${carried.group}`);
  const aux = L.evaluateAuxRuleStep(classified, {
    slots: [0, 0, 0],
    vars: { vel: 2, age: 0, rad: 0, t: 0, state: 7, den: 0 },
  }, OPTS);
  check('s5-6 Aux twin keeps the storages separate too',
    aux.state === 3 && aux.group === 1, `state=${aux.state} group=${aux.group}`);
}

// ---- S-2: force-chunk inside a state-bound container --------------------
{
  const chunk = node('chunk1', 'force-chunk', { chunk: 'wind' });
  const boundBox = node('box1', 'rule-box',
    { condition: 'state == 1', actionKind: 'kill' }, { children: ['chunk1'] });
  const r1 = graphOf([boundBox, chunk]);
  check('s2-1 state-bound rule-box holding a force-chunk is refused',
    !r1.ok && r1.reason === 'force-chunk-in-state-bound-container', r1.ok ? 'ok' : r1.reason);

  const freeBox = node('box1', 'rule-box',
    { condition: 'age > 1', actionKind: 'kill' }, { children: ['chunk1'] });
  const r2 = graphOf([freeBox, chunk]);
  check('s2-2 an unbound rule-box may hold a force-chunk', r2.ok, r2.ok ? '' : r2.reason);

  const stateIs = node('cond1', 'state-is', { state: 1 });
  const wiredBox = node('box1', 'rule-box',
    { condition: '', actionKind: 'kill' }, { children: ['chunk1'] });
  const r3 = graphOf([wiredBox, chunk, stateIs],
    [{ id: 'e1', from: 'cond1', to: 'box1', kind: 'data', toPort: 'condition' }]);
  check('s2-3 a box bound by a wired state-is is refused',
    !r3.ok && r3.reason === 'force-chunk-in-state-bound-container', r3.ok ? 'ok' : r3.reason);

  const zone = node('zone1', 'sim-zone', {
    graph: {
      format: 'pipeline-graph-v1',
      nodes: [
        node('in_e', 'sim-zone-input', { name: 'energy', type: 'Scalar' }),
        node('out_e', 'sim-zone-output', { name: 'energy', type: 'Scalar' }),
        node('chunk1', 'force-chunk', { chunk: 'wind' }),
      ],
      edges: [],
    },
  });
  const r4 = graphOf([zone]);
  check('s2-4 a force-chunk inside a sim-zone is refused',
    !r4.ok && r4.reason.includes('force-chunk-in-state-bound-container'), r4.ok ? 'ok' : r4.reason);

  const cluster = node('cl1', 'cluster', {
    graph: {
      format: 'pipeline-graph-v1',
      nodes: [node('chunk', 'force-chunk', { chunk: 'curl' })],
      edges: [],
    },
  });
  const r5 = graphOf([cluster]);
  check('s2-5 a plain cluster may hold a force-chunk (inline expansion is its meaning)',
    r5.ok, r5.ok ? '' : r5.reason);

  const r6 = graphOf([chunk]);
  check('s2-6 a top-level force-chunk is valid', r6.ok, r6.ok ? '' : r6.reason);
}

// ---- S-3: save capacity --------------------------------------------------
{
  const nodes = [];
  for (let i = 0; i < 20; i++) {
    nodes.push(node(`box${i}`, 'rule-box', {
      rule: { id: `r${i}`, enabled: true, target: { type: 'all' }, condition: 'vel > 1', action: { type: 'kill' } },
    }));
  }
  const g = graphOf(nodes);
  check('s3-0 the 20-box graph itself validates', g.ok, g.ok ? '' : g.reason);
  const saved = PS.savePipelineGraphToConfig(g.graph);
  check('s3-1 a 20-rule graph save is refused, not partially saved',
    saved.ok === false && saved.patch === null, `ok=${saved.ok}`);
  check('s3-2 the reason names the counts and the excess rule ids',
    typeof saved.reason === 'string' && saved.reason.startsWith('too-many-rules-for-save:20>16')
    && saved.reason.includes('r16') && saved.reason.includes('r19'), saved.reason ?? '');

  const small = graphOf([node('box0', 'rule-box', {
    rule: { id: 'r0', enabled: true, target: { type: 'all' }, condition: '(state == 1) * (vel > 1)', action: { type: 'set-state', state: 2 } },
  })]);
  const savedSmall = PS.savePipelineGraphToConfig(small.graph);
  check('s3-3 an in-capacity save succeeds', savedSmall.ok === true && savedSmall.patch !== null);
  const back = PS.loadPipelineCore({
    gpgpuPipelineGraph: savedSmall.patch.gpgpuPipelineGraph,
    gpgpuParticleRulesLive: savedSmall.patch.gpgpuParticleRulesLive,
    gpgpuForceOrder: savedSmall.patch.gpgpuForceOrder,
  });
  const recompiled = C.compilePipelineGraphToLiveRules(back.graph);
  check('s3-4 save -> load round trip keeps the event, operator and transition',
    recompiled.rules.length === 1
    && recompiled.rules[0].condition.includes('state == 1')
    && recompiled.rules[0].action.type === 'set-state'
    && recompiled.rules[0].action.state === 2);

  const many = [];
  for (let i = 0; i < 20; i++) {
    many.push({ id: `m${i}`, enabled: true, target: { type: 'all' }, condition: '', action: { type: 'kill' } });
  }
  const rowSave = PS.savePipelineRowListToConfig(J(many), '');
  check('s3-5 a 20-rule row-list save is refused with patch null',
    rowSave.ok === false && rowSave.patch === null
    && typeof rowSave.reason === 'string' && rowSave.reason.startsWith('too-many-rules-for-save:20>16'),
    rowSave.reason ?? '');
  const rowOk = PS.savePipelineRowListToConfig(J(many.slice(0, 3)), '');
  check('s3-6 an in-capacity row-list save succeeds', rowOk.ok !== false && rowOk.patch !== null);
}

// ---- S-4: state diagnostics ----------------------------------------------
{
  const g = graphOf([
    node('cond1', 'state-is', { state: 1 }),
    node('act1', 'kill', { ruleId: 'in-state-1' }),
    node('cond2', 'state-is', { state: 2 }),
    node('act4', 'kill', { ruleId: 'in-state-2' }),
    node('act2', 'set-state', { state: 2, ruleId: 'to-2' }),
    node('act3', 'set-state', { state: 5, ruleId: 'to-5' }),
  ], [
    { id: 'e1', from: 'cond1', to: 'act1', kind: 'data', toPort: 'condition' },
    { id: 'e2', from: 'cond2', to: 'act4', kind: 'data', toPort: 'condition' },
  ]);
  check('s4-0 the diagnostics graph validates', g.ok, g.ok ? '' : g.reason);
  const analysis = C.analyzePipelineGraphStates(g.graph);
  check('s4-1 bound states list the authored events', J(analysis.boundStates) === '[1,2]',
    J(analysis.boundStates));
  check('s4-2 transitions list both destinations',
    analysis.transitions.length === 2
    && analysis.transitions.some((t) => t.destination === 2)
    && analysis.transitions.some((t) => t.destination === 5), J(analysis.transitions));
  check('s4-3 the unbound destination is reported, the bound one is not',
    analysis.issues.length === 1
    && analysis.issues[0].reason === 'transition-destination-unbound'
    && analysis.issues[0].nodeId === 'act3', J(analysis.issues));
}

// ---- Condition consumption (completion condition 6) -----------------------
{
  // Two conditions wired directly into one action: both count.
  const g = graphOf([
    node('c1', 'expression', { expr: 'vel > 2' }),
    node('c2', 'expression', { expr: 'age > 1' }),
    node('act', 'kill', { ruleId: 'both-must-hold' }),
  ], [
    { id: 'e1', from: 'c1', to: 'act', kind: 'data', toPort: 'condition' },
    { id: 'e2', from: 'c2', to: 'act', kind: 'data', toPort: 'condition' },
  ]);
  const compiled = C.compilePipelineGraphToLiveRules(g.graph);
  check('cc-1 both wired conditions reach the compiled rule',
    compiled.rules.length === 1
    && compiled.rules[0].condition.includes('vel > 2')
    && compiled.rules[0].condition.includes('age > 1')
    && compiled.rules[0].condition.includes(' * '), compiled.rules[0]?.condition ?? 'no rule');
  const classified = classify(compiled.rules);
  const hit = (vel, age) => L.evaluateLiveRuleStep(classified, {
    slots: [0, 0, 0, 0, 0, 0, 0, 0],
    vars: { vel, age, rad: 0, t: 0, state: 0, den: 0 },
  }).matched;
  check('cc-2 the rule fires only when both hold',
    hit(9, 2).length === 1 && hit(9, 0).length === 0 && hit(0, 2).length === 0);
}
{
  // A condition wired into a rule-box takes effect.
  const g = graphOf([
    node('c1', 'state-is', { state: 1 }),
    node('box', 'rule-box', { condition: 'vel > 2', actionKind: 'kill', ruleId: 'boxed' }),
  ], [
    { id: 'e1', from: 'c1', to: 'box', kind: 'data', toPort: 'condition' },
  ]);
  const compiled = C.compilePipelineGraphToLiveRules(g.graph);
  check('cc-3 the wired condition reaches the box rule',
    compiled.rules.length === 1
    && compiled.rules[0].condition.includes('state == 1')
    && compiled.rules[0].condition.includes('vel > 2'), compiled.rules[0]?.condition ?? 'no rule');
}
{
  // Non-representable kinds report instead of vanishing.
  for (const [kind, params] of [['group-is', { groupId: 'g1' }], ['prev', {}], ['data-match', {}]]) {
    const g = graphOf([
      node('c1', kind, params),
      node('act', 'kill', { ruleId: `via-${kind}` }),
    ], [
      { id: 'e1', from: 'c1', to: 'act', kind: 'data', toPort: 'condition' },
    ]);
    const compiled = C.compilePipelineGraphToLiveRules(g.graph);
    check(`cc-4 ${kind} wired into a condition reports condition-not-representable`,
      compiled.issues.some((i) => i.nodeId === 'c1' && i.reason === 'condition-not-representable'),
      J(compiled.issues));
  }
}
{
  // Representable kinds synthesize to their live forms.
  const agg = C.synthesizePipelineCondition(
    (() => { const g = graphOf([node('agg1', 'group-aggregate', {})]); return g.graph; })(), 'agg1');
  check('cc-5 group-aggregate synthesizes to its agg variable', agg === 'agg_agg1', agg ?? 'null');
  const g = graphOf([
    node('m1', 'math-add', {}),
    node('n1', 'input-number', { name: 'two', value: 2, min: 0, max: 10 }),
    node('n2', 'input-number', { name: 'three', value: 3, min: 0, max: 10 }),
    node('act', 'kill', { ruleId: 'math-cond' }),
  ], [
    { id: 'e1', from: 'n1', to: 'm1', kind: 'data', toPort: 'a' },
    { id: 'e2', from: 'n2', to: 'm1', kind: 'data', toPort: 'b' },
    { id: 'e3', from: 'm1', to: 'act', kind: 'data', toPort: 'condition' },
  ]);
  check('cc-6 the math graph validates', g.ok, g.ok ? '' : g.reason);
  const compiled = C.compilePipelineGraphToLiveRules(g.graph);
  check('cc-7 a math-* chain synthesizes into the condition',
    compiled.rules.length === 1 && compiled.rules[0].condition.includes('+'),
    compiled.rules[0]?.condition ?? 'no rule');
  const slot = C.synthesizePipelineCondition(
    (() => { const gg = graphOf([node('sr', 'slot-read', { slot: 2 })]); return gg.graph; })(), 'sr');
  check('cc-8 slot-read synthesizes to slot2', slot === 'slot2', slot ?? 'null');
  const chan = C.synthesizePipelineCondition(
    (() => { const gg = graphOf([node('cr', 'channel-read', { channel: 'energy' })]); return gg.graph; })(), 'cr');
  check('cc-9 channel-read synthesizes to the channel variable', chan === 'energy', chan ?? 'null');
}

console.log(`u71-eventscope-497: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);

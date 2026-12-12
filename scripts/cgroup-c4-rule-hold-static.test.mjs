// CGROUP-C4-RULE-HOLD-STATIC — static live rule sets:
// the integrated hold classification (incl. the `t` and
// `state` reads that existed nowhere as scans), the hold
// gate, a twin verification against the REAL
// evaluateLiveRuleStep, and a logic-level twin of the
// wiring fold.
//
// The classifier checks are a fixed example matrix: every
// row's expected class is hand-derived from the variable
// nature table (t -> uTime, vel/age/rad -> sim textures,
// den -> density supply, sdf -> analytic bundle, hit/hits
// -> contact record, prey/pred/predhold/predage ->
// predation supplies, centroid aggregates -> position
// readback, slots 0..3 -> the pre-write attribute texture
// whose staticness the CGROUP-C3 composition supplies,
// state -> the REP's own previous output).
//
// The twin drives the REAL twin step: for hold-safe sets
// with invariant inputs, the held form (evaluate once) must
// equal the every-frame form at every frame — REP output
// (mask / state / display), the attribute writes, the fx
// effects aggregate and the downstream velocity — and the
// fracture gate must activate the identical set.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.cgroup-c4-bundle-${process.pid}.mjs`);
let failures = 0;
let total = 0;
const check = (name, cond, detail = '') => {
  total += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        classifyLiveRules, classifyLiveRuleSetHold, liveRuleHoldShouldRun,
        liveConditionUsesTimeVar, liveConditionUsesStateVar,
        evaluateLiveRuleStep, applyLiveRuleEffectsToVelocity,
        liveAggregateVariableNames,
      } from './lib/gpgpuParticleRulesLive.ts';
      export { createLiveFractureTriggerGate, extractLiveFractureTriggerSet } from './lib/gpgpuLiveFracture.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  classifyLiveRules, classifyLiveRuleSetHold, liveRuleHoldShouldRun,
  evaluateLiveRuleStep, applyLiveRuleEffectsToVelocity, liveAggregateVariableNames,
} = M;

const NAMES = ['alpha', 'beta', 'gamma', 'delta'];
const NAMES2 = ['eps', 'zeta', 'eta', 'theta'];
const ALL_STATIC = [true, true, true, true];

const rule = (id, condition, action, target = { type: 'all' }) => ({
  id, enabled: true, target, condition, action,
});

const classifySet = (rules, opts = {}) => {
  const classified = classifyLiveRules(rules, {
    names: NAMES,
    names2: NAMES2,
    groupDefs: opts.groupDefs ?? [],
    densityAvailable: true,
    aggregateBindings: opts.bindings,
    aggregatesAvailable: !!opts.bindings?.length,
  });
  return classifyLiveRuleSetHold(classified, {
    names: NAMES,
    names2: NAMES2,
    aggregateBindings: opts.bindings,
    dynamicAggregateNames: opts.dynamicAggregateNames,
    attrSlotStatic: opts.attrSlotStatic ?? ALL_STATIC,
    twoPhase: opts.twoPhase ?? false,
  });
};

// ----------------------------------------------------------------
// (a) Classifier example matrix.
// ----------------------------------------------------------------
let c = classifySet([]);
check('(a) empty set: no live entry, not hold-safe', !c.anyLive && !c.holdSafe);

c = classifySet([rule('r1', '', { type: 'kill' })]);
check('(a) unconditional kill: hold-safe', c.holdSafe && c.anyLive);

c = classifySet([rule('r1', '1', { type: 'kill' })]);
check('(a) constant-only condition: hold-safe', c.holdSafe);

c = classifySet([rule('r1', 't > 1', { type: 'kill' })]);
check('(a) t read: dynamic, not hold-safe', c.readsTime && !c.holdSafe);

c = classifySet([rule('r1', 'age > 0.5', { type: 'kill' })]);
check('(a) age read: sim, not hold-safe', c.readsSim && !c.holdSafe);

c = classifySet([rule('r1', 'vel > 1', { type: 'kill' })]);
check('(a) vel read: sim, not hold-safe', c.readsSim && !c.holdSafe);

c = classifySet([rule('r1', 'den > 0.1', { type: 'kill' })]);
check('(a) den read: density, not hold-safe', c.readsDensity && !c.holdSafe);

c = classifySet([rule('r1', 'sdf < 3', { type: 'kill' })]);
check('(a) sdf read: not hold-safe', c.readsSdf && !c.holdSafe);

c = classifySet([rule('r1', 'hit > 0', { type: 'kill' })]);
check('(a) hit read: contact, not hold-safe', c.readsContact && !c.holdSafe);

c = classifySet([rule('r1', 'prey > 0', { type: 'kill' })]);
check('(a) prey read: predation, not hold-safe', c.readsPredation && !c.holdSafe);

c = classifySet([rule('r1', 'predhold > 2', { type: 'kill' })]);
check('(a) predhold read: not hold-safe', c.readsPredHold && !c.holdSafe);

c = classifySet([rule('r1', 'predage > 1', { type: 'kill' })]);
check('(a) predage read: not hold-safe', c.readsPredAge && !c.holdSafe);

c = classifySet([rule('r1', 'state == 0', { type: 'kill' })]);
check('(a) state read without a writer: frozen input, hold-safe',
  c.readsState && !c.hasStateWriter && c.holdSafe);

c = classifySet([
  rule('r1', 'state == 0', { type: 'kill' }),
  rule('r2', '', { type: 'set-state', state: 1 }),
]);
check('(a) state read + state writer: autonomous transition, not hold-safe',
  c.readsState && c.hasStateWriter && !c.holdSafe);

c = classifySet([rule('r1', '', { type: 'set-state', state: 2 })]);
check('(a) state writer alone: hold-safe', c.hasStateWriter && !c.readsState && c.holdSafe);

c = classifySet([rule('r1', '', { type: 'set-group', id: 'g1' })], {
  groupDefs: [{ id: 'g1', name: 'G1', source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } } }],
});
check('(a) set-group counts as a state writer', c.hasStateWriter && c.holdSafe);

c = classifySet([rule('r1', '', { type: 'set-attr', slot: 'beta', expr: '0.5' })]);
check('(a) set-attr with a constant value: hold-safe', c.holdSafe);

c = classifySet([rule('r1', '', { type: 'set-attr', slot: 'beta', expr: 'age' })]);
check('(a) set-attr with a sim value expression: not hold-safe', c.readsSim && !c.holdSafe);

c = classifySet([rule('r1', '', { type: 'set-attr', slot: 'beta', expr: 't' })]);
check('(a) set-attr with a t value expression: not hold-safe', c.readsTime && !c.holdSafe);

const bakeBinding = [{ nodeId: 'n1', varName: 'agg_n1', index: 0 }];
c = classifySet([rule('r1', 'agg_n1 > 0.5', { type: 'kill' })], {
  bindings: bakeBinding, dynamicAggregateNames: [],
});
check('(a) bake aggregate read: static, hold-safe',
  c.readsAggregate && !c.readsDynamicAggregate && c.holdSafe);

const centroidBinding = [{ nodeId: 'c1', varName: 'agg_c1', index: 0 }];
c = classifySet([rule('r1', 'aggx_c1 > 0.1', { type: 'kill' })], {
  bindings: centroidBinding,
  dynamicAggregateNames: liveAggregateVariableNames(centroidBinding),
});
check('(a) centroid aggregate read: dynamic, not hold-safe',
  c.readsAggregate && c.readsDynamicAggregate && !c.holdSafe);

c = classifySet([rule('r1', 'agg_n1 > 0.5', { type: 'kill' })], { bindings: bakeBinding });
check('(a) aggregate kinds not supplied: safe-side dynamic, not hold-safe',
  c.readsDynamicAggregate && !c.holdSafe);

c = classifySet([rule('r1', 'slot5 > 0.2', { type: 'kill' })]);
check('(a) ext slot read by index: static input, hold-safe', c.readsExtSlot && c.holdSafe);

c = classifySet([rule('r1', 'zeta > 0.2', { type: 'kill' })]);
check('(a) ext slot read by channel name: static input, hold-safe', c.readsExtSlot && c.holdSafe);

c = classifySet([rule('r1', 'slot0 > 0.5', { type: 'kill' })]);
check('(a) slot read on a static slot: hold-safe', c.readsAttrSlot[0] && !c.readsDynamicAttrSlot && c.holdSafe);

c = classifySet([rule('r1', 'slot0 > 0.5', { type: 'kill' })], {
  attrSlotStatic: [false, true, true, true],
});
check('(a) slot read on a dynamic slot: not hold-safe', c.readsDynamicAttrSlot && !c.holdSafe);

c = classifySet([rule('r1', 'alpha > 0.5', { type: 'kill' })]);
check('(a) slot read by channel name counts as that slot', c.readsAttrSlot[0] && c.holdSafe);

c = classifySet([
  rule('r1', '', { type: 'kill' }, { type: 'predicate', slot: 2, mode: 'above', low: 0.5, high: 1, invert: false }),
]);
check('(a) predicate target reads its slot (static): hold-safe', c.readsAttrSlot[2] && c.holdSafe);

c = classifySet([
  rule('r1', '', { type: 'kill' }, { type: 'predicate', slot: 2, mode: 'above', low: 0.5, high: 1, invert: false }),
], { attrSlotStatic: [true, true, false, true] });
check('(a) predicate target on a dynamic slot: not hold-safe', c.readsDynamicAttrSlot && !c.holdSafe);

const groupDefs = [{
  id: 'g1', name: 'G1',
  source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } },
}];
c = classifySet([rule('r1', '', { type: 'kill' }, { type: 'group', id: 'g1' })], { groupDefs });
check('(a) group target reads every slot (all static): hold-safe',
  c.readsAttrSlot.every(Boolean) && c.holdSafe);

c = classifySet([rule('r1', '', { type: 'kill' }, { type: 'group', id: 'g1' })], {
  groupDefs, attrSlotStatic: [true, true, true, false],
});
check('(a) group target with one dynamic slot: not hold-safe', !c.holdSafe);

c = classifySet([rule('r1', '', { type: 'kill' })], { twoPhase: true });
check('(a) same-evaluation designation: never held', c.twoPhase && !c.holdSafe);

c = classifySet([rule('r1', 'slot0 > 0.5', { type: 'switch', pinned: true })]);
check('(a) switch latch under a static condition: hold-safe', c.holdSafe);

c = classifySet([rule('r1', '', { type: 'true-kill' })]);
check('(a) true-kill latch alone: hold-safe', c.holdSafe);

c = classifySet([rule('r1', 'age > 0.5', { type: 'color', color: [1, 0, 0] })]);
check('(a) dynamic read on an unconsumed action still counts (set granularity)',
  c.readsSim && !c.holdSafe);

// ----------------------------------------------------------------
// (b) Gate.
// ----------------------------------------------------------------
{
  const runs = [];
  for (let f = 0; f < 10; f++) {
    if (liveRuleHoldShouldRun({ frame: f, interval: 3, holdSafe: false, hasOutput: f > 0, inputChanged: f === 5 })) {
      runs.push(f);
    }
  }
  check('(b) non-hold-safe gate is the legacy cadence exactly (input flags ignored)',
    JSON.stringify(runs) === JSON.stringify([0, 3, 6, 9]), runs.join(','));
}
{
  let hasOutput = false;
  const runs = [];
  for (let f = 0; f < 10; f++) {
    if (liveRuleHoldShouldRun({ frame: f, interval: 1, holdSafe: true, hasOutput, inputChanged: f === 6 })) {
      runs.push(f);
      hasOutput = true;
    }
  }
  check('(b) hold-safe gate: first frame + input changes only',
    JSON.stringify(runs) === JSON.stringify([0, 6]), runs.join(','));
}

// ----------------------------------------------------------------
// (c) Twin verification against the real evaluateLiveRuleStep.
// ----------------------------------------------------------------
const FRAMES = 12;
const deepEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function twinScene(name, rules, particles, opts = {}) {
  const classified = classifyLiveRules(rules, {
    names: NAMES,
    names2: NAMES2,
    groupDefs: opts.groupDefs ?? [],
    densityAvailable: true,
    aggregateBindings: opts.bindings,
    aggregatesAvailable: !!opts.bindings?.length,
  });
  const cls = classifyLiveRuleSetHold(classified, {
    names: NAMES,
    names2: NAMES2,
    aggregateBindings: opts.bindings,
    dynamicAggregateNames: opts.dynamicAggregateNames,
    attrSlotStatic: opts.attrSlotStatic ?? ALL_STATIC,
    twoPhase: false,
  });
  check(`(c) ${name}: set is hold-safe`, cls.holdSafe,
    JSON.stringify({ ...cls, readsAttrSlot: [...cls.readsAttrSlot] }));
  const count = particles.length;
  const attrData = new Float32Array(count * 4);
  particles.forEach((p, i) => {
    for (let s = 0; s < 4; s++) attrData[i * 4 + s] = p.slots[s] ?? 0;
  });
  const makeInput = (p, i, carry) => ({
    slots: p.slots,
    vars: {
      state: carry.state,
      alpha: p.slots[0] ?? 0, beta: p.slots[1] ?? 0,
      gamma: p.slots[2] ?? 0, delta: p.slots[3] ?? 0,
      ...(p.vars ?? {}),
    },
    prevMask: carry.prevMask,
    prevPinned: carry.prevPinned,
    attrData,
    index: i,
    count,
  });
  let allEqual = true;
  let velEqual = true;
  const heldOutputs = [];
  particles.forEach((p, i) => {
    let carry = { state: p.initialState ?? 0, prevMask: undefined, prevPinned: undefined };
    let held = null;
    for (let f = 0; f < FRAMES; f++) {
      const out = evaluateLiveRuleStep(classified, makeInput(p, i, carry), opts.groupDefs ?? []);
      if (f === 0) held = out;
      if (!deepEq(out, held)) allEqual = false;
      const velA = applyLiveRuleEffectsToVelocity(out.effects, [0.3, -0.4, 0.5], i);
      const velB = applyLiveRuleEffectsToVelocity(held.effects, [0.3, -0.4, 0.5], i);
      if (!deepEq(velA, velB)) velEqual = false;
      carry = {
        state: out.state,
        prevMask: out.mask,
        prevPinned: out.effects.pinned,
      };
      if (f === FRAMES - 1) heldOutputs.push(held);
    }
  });
  check(`(c) ${name}: held output equals every-frame output at all ${FRAMES} frames`, allEqual);
  check(`(c) ${name}: downstream velocity identical`, velEqual);
  return heldOutputs;
}

// T1: state writer (no state reader), display, vel-scale and a
// set-attr with a static value expression over slot conditions.
twinScene('T1 transitions + set-attr + fx', [
  rule('w1', 'alpha > 0.5', { type: 'set-state', state: 3 }),
  rule('d1', 'beta < 0.25', { type: 'display', size: 2, opacity: 1 }),
  rule('v1', 'gamma > 0.1', { type: 'vel-scale', factor: 2 }),
  rule('a1', 'alpha > 0.5', { type: 'set-attr', slot: 'beta', expr: 'gamma * 0.5' }),
  rule('k1', 'delta > 0.9', { type: 'kill' }),
], [
  { slots: [0.8, 0.1, 0.4, 0.2] },
  { slots: [0.2, 0.5, 0.05, 0.95] },
  { slots: [0.6, 0.2, 0.3, 0.3] },
]);

// T2: state read with no writer — the carried state is frozen
// at its initial value, so the read is a constant read.
twinScene('T2 state read, no writer', [
  rule('k1', 'state == 0', { type: 'kill' }),
  rule('d1', 'state == 2', { type: 'display', size: 1, opacity: 1 }),
], [
  { slots: [0, 0, 0, 0], initialState: 0 },
  { slots: [0, 0, 0, 0], initialState: 2 },
  { slots: [0, 0, 0, 0], initialState: 5 },
]);

// T4: group target (membership from the attribute values) and
// the switch pin latch.
twinScene('T4 group target + switch latch', [
  rule('g1r', '', { type: 'set-state', state: 7 }, { type: 'group', id: 'g1' }),
  rule('s1', 'beta > 0.4', { type: 'switch', pinned: true }),
  rule('tk', 'gamma > 0.8', { type: 'true-kill' }),
], [
  { slots: [0.9, 0.5, 0.1, 0] },
  { slots: [0.3, 0.2, 0.9, 0] },
], { groupDefs });

// T3: fracture — the runtime gate must activate the identical
// set from the held form's single presentation as from the
// every-frame form's twelve presentations.
{
  const rules = [
    rule('f1', 'alpha > 0.5', { type: 'fracture' }),
    rule('k1', 'beta > 0.7', { type: 'kill' }),
  ];
  const particles = [
    { slots: [0.9, 0.1, 0, 0] },
    { slots: [0.2, 0.9, 0, 0] },
    { slots: [0.7, 0.8, 0, 0] },
    { slots: [0.1, 0.1, 0, 0] },
  ];
  const classified = classifyLiveRules(rules, {
    names: NAMES, names2: NAMES2, groupDefs: [], densityAvailable: true,
  });
  const cls = classifyLiveRuleSetHold(classified, {
    names: NAMES, names2: NAMES2, attrSlotStatic: ALL_STATIC, twoPhase: false,
  });
  check('(c) T3 fracture set is hold-safe (fracture is a pulse)', cls.holdSafe);
  const count = particles.length;
  const masksPerFrame = [];
  particles.forEach((p, i) => {
    let carry = { state: 0, prevMask: undefined, prevPinned: undefined };
    for (let f = 0; f < FRAMES; f++) {
      const out = evaluateLiveRuleStep(classified, {
        slots: p.slots,
        vars: { state: carry.state, alpha: p.slots[0], beta: p.slots[1], gamma: 0, delta: 0 },
        prevMask: carry.prevMask, prevPinned: carry.prevPinned,
        index: i, count,
      }, []);
      (masksPerFrame[f] ??= new Float32Array(count * 4))[i * 4] = out.mask;
      carry = { state: out.state, prevMask: out.mask, prevPinned: out.effects.pinned };
    }
  });
  const gateEvery = M.createLiveFractureTriggerGate();
  const gateHeld = M.createLiveFractureTriggerGate();
  for (let f = 0; f < FRAMES; f++) {
    gateEvery.consider(M.extractLiveFractureTriggerSet(masksPerFrame[f], count), f);
  }
  gateHeld.consider(M.extractLiveFractureTriggerSet(masksPerFrame[0], count), 0);
  const setEvery = [...gateEvery.fractured].sort((a, b) => a - b);
  const setHeld = [...gateHeld.fractured].sort((a, b) => a - b);
  check('(c) T3 fracture firing set identical (held vs every-frame)',
    deepEq(setEvery, setHeld) && setHeld.length === 2, `${setEvery} vs ${setHeld}`);
  check('(c) T3 fracture activation count identical',
    gateEvery.activationCount === gateHeld.activationCount,
    `${gateEvery.activationCount} vs ${gateHeld.activationCount}`);
}

// ----------------------------------------------------------------
// (d) Wiring fold twin: run counts under the scene's stamp
// fold (bake / ext identity + final-stage signature).
// ----------------------------------------------------------------
{
  const bakeA = { id: 'bakeA' };
  const bakeB = { id: 'bakeB' };
  const ext = { id: 'ext' };
  let stamp = { bake: bakeA, ext, stageSig: 'stage|1' };
  let prev = null;
  let hasOutput = false;
  let runs = 0;
  for (let f = 0; f < 12; f++) {
    if (f === 5) stamp = { bake: bakeB, ext, stageSig: 'stage|1' };
    if (f === 9) stamp = { bake: bakeB, ext, stageSig: 'stage|2' };
    const changed = !prev || prev.bake !== stamp.bake || prev.ext !== stamp.ext || prev.stageSig !== stamp.stageSig;
    if (liveRuleHoldShouldRun({ frame: f, interval: 1, holdSafe: true, hasOutput, inputChanged: changed })) {
      runs += 1;
      hasOutput = true;
      prev = stamp;
    }
  }
  check('(d) hold-safe fold: 1 run + 1 per bake change + 1 per stage-signature change over 12 frames',
    runs === 3, `runs=${runs}`);
}
{
  let runs = 0;
  for (let f = 0; f < 12; f++) {
    if (liveRuleHoldShouldRun({ frame: f, interval: 3, holdSafe: false, hasOutput: f > 0, inputChanged: f === 4 })) runs += 1;
  }
  check('(d) dynamic fold keeps the cadence count (interval 3 over 12 frames = 4)', runs === 4, `runs=${runs}`);
}

// ----------------------------------------------------------------
// (e) Wiring pins (source).
// ----------------------------------------------------------------
{
  const scene = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
  const count = (needle) => scene.split(needle).length - 1;
  check('(e) scene imports the classifier + gate on their own line',
    scene.includes("import { classifyLiveRuleSetHold, liveAggregateVariableNames, liveRuleHoldShouldRun } from '../lib/gpgpuParticleRulesLive';"));
  check('(e) scene derives the hold classification once',
    count('classifyLiveRuleSetHold(') === 1);
  check('(e) both gates (REP + fx) run through the hold gate',
    count('liveRuleHoldShouldRun({') === 2);
  check('(e) the legacy cadence conditions are gone from both gates',
    !scene.includes('ruleEvalFrameRef.current % ruleLiveInterval === 0')
    && !scene.includes('ruleVelFxFrameRef.current % ruleLiveInterval === 0'));
  check('(e) the Aux REP gate is untouched',
    scene.includes('auxRepFrameRef.current % ruleLiveInterval !== 0'));
  check('(e) the hold marker rides both signatures (REP + fx)',
    count("ruleLiveHoldSafe ? '|hold' : ''") === 2);
  check('(e) the user interval resolution is unchanged',
    scene.includes('const ruleLiveInterval = resolveAttrDynInterval(config.gpgpuRuleEvalInterval);'));
  check('(e) each gate records its own stamp after evaluating',
    scene.includes('ruleHoldStampRef.current = ruleHoldStamp;')
    && scene.includes('ruleFxHoldStampRef.current = ruleHoldStamp;'));
}

console.log(`\n${total - failures}/${total} checks passed`);
if (failures > 0) process.exit(1);

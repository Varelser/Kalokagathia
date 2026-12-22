// Phase 18 stage 4 — event rules: event -> condition (expression) -> actions.
//
// Until this stage the scene had four disconnected firing sources
// (modulation envelopes, the MIDI note actions' fixed five, GPU
// particle events, and time/step drivers) and no shared
// "event -> condition -> action" home. This module is that home:
// a pure rule model + validator + evaluator. It owns NO side
// effects — evaluation returns the actions to perform and the
// caller decides how to perform them (stage 4 wires exactly one
// action, `synth-note`, at exactly one place: the synth sequencer
// step boundary in lib/audioSynth.ts).
//
// Persistence follows the modulation / MIDI localStorage discipline
// (lib/modulation.ts, lib/midiControl.ts): rules are a property of
// the user's setup, stored under one localStorage key, and NEVER
// enter the config — this stage adds zero config keys. A missing /
// empty / corrupt payload means "no rules", which is exactly the
// legacy behaviour.
//
// Broken rules are dropped individually (unlike the PCG graph's
// whole-payload fallback in stage 3): one malformed rule disables
// only itself and can never take the evaluator — or the scene —
// down with it.
//
// #466 (UE5 #48 visual scripting, the scoped form the disposition
// fixed) extends the action vocabulary beyond synth-note:
// set-parameter (write a public parameter), set-state (retained
// rule state) and if (typed branching inside an ordered action
// list), and adds two typed internal event kinds — 'timer' and
// 'scene' — so rules can be driven by more than particle / audio
// events. Everything new is opt-in by construction: a stored
// payload that uses none of it evaluates exactly as before, and
// with no rules stored every path in this module stays inert.
// The shape follows the 追494 design cross-check: retained state
// is keyed by rule id (per rule, per slot) with declared initial
// values and is never cleared by a respawn; a second write to
// the same parameter inside one evaluation is rejected with a
// diagnostic instead of silently winning; rules whose vocabulary
// this build does not know are preserved as authored on save and
// simply never execute.

import {
  compileExpression,
  evaluateCompiledExpressionWithVars,
} from './expression';
import type { ParticleConfig } from '../types';

export type EventRuleEventType =
  | 'beat'
  | 'midi-note'
  | 'predicate'
  | 'pattern-boundary'
  | 'rigid-contact'
  | 'timer'
  | 'scene';

export const EVENT_RULE_EVENT_TYPES: readonly EventRuleEventType[] = [
  'beat',
  'midi-note',
  'predicate',
  'pattern-boundary',
  'rigid-contact',
  'timer',
  'scene',
];

/** Scene event names a 'scene' rule can match (the typed payload
 *  of a scene event). 'preset-applied' is fired from the preset
 *  actions (lib/useAppPresetActions.ts) when a preset lands. */
export const EVENT_RULE_SCENE_EVENTS: readonly string[] = ['preset-applied'];

export interface SynthNoteAction {
  type: 'synth-note';
  /** MIDI note number 0..127; takes precedence over semitoneOffset. */
  note?: number;
  /** Semitones above the synth base frequency (when note is unset). */
  semitoneOffset?: number;
  /** Note length in seconds, clamped 0.05..2 (default 0.28). */
  durationSec?: number;
  /** Velocity / gain multiplier 0..1 (default 1). */
  gain?: number;
}

/**
 * #466: write one public parameter. The target must be one of
 * EVENT_RULE_SETTABLE_PARAMETERS — a curated mirror of the public
 * parameter surface (numeric ranges mirror lib/parameterCatalog.ts,
 * the same sliders the panel renders; boolean entries mirror the
 * boolean fields of the config types). Keeping the table here
 * keeps this module free of UI imports; the dedicated test pins
 * the mirror against the catalog / type sources.
 */
export interface SetParameterAction {
  type: 'set-parameter';
  /** Key of the public parameter to write. */
  key: string;
  /** Number for numeric parameters (clamped to the declared
   *  range), boolean for boolean parameters. */
  value: number | boolean;
}

/**
 * #466: write one retained-state slot. `expr` is evaluated with
 * the rule variables (state0..state3 included) at fire time, so
 * `state0 + 1` is a counter. The state lives in an EventRuleState
 * handed to the evaluator; the same input can then produce
 * different results depending on what earlier rules retained.
 */
export interface SetStateAction {
  type: 'set-state';
  /** Retained-state slot, 0..EVENT_RULE_STATE_SLOTS-1. */
  slot: number;
  /** Expression for the new value. */
  expr: string;
}

/**
 * #466: typed branching inside one rule's ordered action list.
 * `condition` uses the same expression language and variables as
 * a rule condition; the taken branch's actions are spliced into
 * the evaluation in place. Nesting is capped at validation
 * (EVENT_RULES_MAX_IF_DEPTH) so resolution always terminates.
 */
export interface IfAction {
  type: 'if';
  condition: string;
  then: EventRuleAction[];
  else?: EventRuleAction[];
}

export type EventRuleAction = SynthNoteAction | SetParameterAction | SetStateAction | IfAction;

export const EVENT_RULE_ACTION_TYPES: readonly string[] = ['synth-note', 'set-parameter', 'set-state', 'if'];

export interface EventRuleSettableParameter {
  key: string;
  kind: 'number' | 'boolean';
  min?: number;
  max?: number;
}

export const EVENT_RULE_SETTABLE_PARAMETERS: readonly EventRuleSettableParameter[] = [
  { key: 'timeScale', kind: 'number', min: -2, max: 3 },
  { key: 'opacity', kind: 'number', min: 0.1, max: 1 },
  { key: 'gpgpuGravity', kind: 'number', min: 0, max: 2 },
  { key: 'gpgpuTurbulence', kind: 'number', min: 0, max: 1 },
  { key: 'gpgpuBounce', kind: 'number', min: 0, max: 1 },
  { key: 'gpgpuSize', kind: 'number', min: 0.5, max: 10 },
  { key: 'gpgpuSpeed', kind: 'number', min: 0.1, max: 5 },
  { key: 'gpgpuOpacity', kind: 'number', min: 0, max: 1 },
  { key: 'gpgpuTrailLength', kind: 'number', min: 2, max: 16 },
  { key: 'gpgpuTrailEnabled', kind: 'boolean' },
  { key: 'gpgpuSplatEnabled', kind: 'boolean' },
  { key: 'interLayerCollisionEnabled', kind: 'boolean' },
  { key: 'autoLod', kind: 'boolean' },
];

export function findEventRuleSettableParameter(key: string): EventRuleSettableParameter | null {
  return EVENT_RULE_SETTABLE_PARAMETERS.find((entry) => entry.key === key) ?? null;
}

/** Retained-state slots, readable in conditions as state0..state3. */
export const EVENT_RULE_STATE_SLOTS = 4;

/** Maximum nesting of 'if' actions (an if inside an if is depth 2). */
export const EVENT_RULES_MAX_IF_DEPTH = 2;

export interface EventRule {
  id: string;
  event: EventRuleEventType;
  /** For midi-note rules only: only fire for this note number. */
  note?: number;
  /** For scene rules only: only fire for this scene event name
   *  (one of EVENT_RULE_SCENE_EVENTS). */
  sceneEvent?: string;
  /** Declared initial values for this rule's retained-state
   *  slots (state0..state3). The runtime values themselves are
   *  never persisted — a reload replays from these initials. */
  stateInit?: number[];
  /** Condition expression; empty / absent = always fires. Evaluated
   *  with lib/expression.ts against EVENT_RULE_VARIABLES. */
  condition?: string;
  enabled?: boolean;
  actions: EventRuleAction[];
}

/** An event occurrence fed to the evaluator. */
export interface EventRuleEvent {
  type: EventRuleEventType;
  /** MIDI note number for midi-note events. */
  note?: number;
  /** Step / beat index within the driving pattern, when known. */
  step?: number;
  /** Timer tick count for timer events (1-based). */
  tick?: number;
  /** Scene event name for scene events (EVENT_RULE_SCENE_EVENTS). */
  sceneEvent?: string;
}

/**
 * Context values the condition expression may read. Every field is
 * optional; missing values read as 0. `slots` carries attribute
 * slot values by index (slot0..slot7 — stage 1's 8 slots).
 */
export interface EventRuleContext {
  /** Primary 0..1 input (x in the expression language). */
  x?: number;
  /** Time in seconds (t in the expression language). */
  t?: number;
  vel?: number;
  age?: number;
  rad?: number;
  note?: number;
  velocity?: number;
  step?: number;
  beat?: number;
  slots?: readonly number[];
}

export const EVENT_RULE_VARIABLES: readonly string[] = [
  'vel', 'age', 'rad', 'note', 'velocity', 'step', 'beat',
  'slot0', 'slot1', 'slot2', 'slot3', 'slot4', 'slot5', 'slot6', 'slot7',
  'state0', 'state1', 'state2', 'state3',
];

export const EVENT_RULES_STORAGE_KEY = 'kalokagathia.eventRules.v1';
export const EVENT_RULES_MAX_RULES = 64;
export const EVENT_RULES_MAX_ACTIONS = 8;
export const EVENT_RULES_MAX_CHARS = 100_000;

const RULE_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function validateActionList(raw: unknown, depth: number): EventRuleAction[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > EVENT_RULES_MAX_ACTIONS) return null;
  const out: EventRuleAction[] = [];
  for (const item of raw) {
    const action = validateAction(item, depth);
    if (!action) return null;
    out.push(action);
  }
  return out;
}

function validateAction(raw: unknown, depth = 0): EventRuleAction | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const a = raw as Record<string, unknown>;
  if (a.type === 'set-parameter') {
    if (typeof a.key !== 'string') return null;
    const param = findEventRuleSettableParameter(a.key);
    if (!param) return null;
    if (param.kind === 'number') {
      if (typeof a.value !== 'number' || !Number.isFinite(a.value)) return null;
      const value = Math.max(param.min ?? -Infinity, Math.min(param.max ?? Infinity, a.value));
      return { type: 'set-parameter', key: param.key, value };
    }
    if (typeof a.value !== 'boolean') return null;
    return { type: 'set-parameter', key: param.key, value: a.value };
  }
  if (a.type === 'set-state') {
    if (typeof a.slot !== 'number' || !Number.isFinite(a.slot)) return null;
    if (typeof a.expr !== 'string' || a.expr === '') return null;
    if (!compileExpression(a.expr, EVENT_RULE_VARIABLES).ok) return null;
    return {
      type: 'set-state',
      slot: Math.max(0, Math.min(EVENT_RULE_STATE_SLOTS - 1, Math.floor(a.slot))),
      expr: a.expr,
    };
  }
  if (a.type === 'if') {
    if (depth >= EVENT_RULES_MAX_IF_DEPTH) return null;
    if (typeof a.condition !== 'string' || a.condition === '') return null;
    if (!compileExpression(a.condition, EVENT_RULE_VARIABLES).ok) return null;
    const then = validateActionList(a.then, depth + 1);
    if (!then) return null;
    const out: IfAction = { type: 'if', condition: a.condition, then };
    if (a.else !== undefined) {
      const elseBranch = validateActionList(a.else, depth + 1);
      if (!elseBranch) return null;
      out.else = elseBranch;
    }
    return out;
  }
  if (a.type !== 'synth-note') return null;
  const out: SynthNoteAction = { type: 'synth-note' };
  if (a.note !== undefined) {
    if (typeof a.note !== 'number' || !Number.isFinite(a.note)) return null;
    out.note = Math.max(0, Math.min(127, Math.floor(a.note)));
  }
  if (a.semitoneOffset !== undefined) {
    if (typeof a.semitoneOffset !== 'number' || !Number.isFinite(a.semitoneOffset)) return null;
    out.semitoneOffset = Math.max(-48, Math.min(48, a.semitoneOffset));
  }
  if (a.durationSec !== undefined) {
    if (typeof a.durationSec !== 'number' || !Number.isFinite(a.durationSec)) return null;
    out.durationSec = Math.max(0.05, Math.min(2, a.durationSec));
  }
  if (a.gain !== undefined) {
    if (typeof a.gain !== 'number' || !Number.isFinite(a.gain)) return null;
    out.gain = Math.max(0, Math.min(1, a.gain));
  }
  return out;
}

/**
 * Validate one untrusted rule. Returns the normalised rule, or
 * null when the rule is malformed in any way (bad id, unknown
 * event / action, un-compilable condition, no actions) — the
 * caller drops just this rule.
 */
export function validateEventRule(raw: unknown): EventRule | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !RULE_ID_RE.test(r.id)) return null;
  if (typeof r.event !== 'string' || !EVENT_RULE_EVENT_TYPES.includes(r.event as EventRuleEventType)) return null;
  if (r.enabled !== undefined && typeof r.enabled !== 'boolean') return null;
  if (r.note !== undefined) {
    if (typeof r.note !== 'number' || !Number.isFinite(r.note)) return null;
  }
  if (r.sceneEvent !== undefined) {
    if (typeof r.sceneEvent !== 'string' || !EVENT_RULE_SCENE_EVENTS.includes(r.sceneEvent)) return null;
  }
  if (r.stateInit !== undefined) {
    if (!Array.isArray(r.stateInit)) return null;
    for (const v of r.stateInit) {
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    }
  }
  let condition: string | undefined;
  if (r.condition !== undefined && r.condition !== null && r.condition !== '') {
    if (typeof r.condition !== 'string') return null;
    const compiled = compileExpression(r.condition, EVENT_RULE_VARIABLES);
    if (!compiled.ok) return null;
    condition = r.condition;
  }
  const actions = validateActionList(r.actions, 0);
  if (!actions) return null;
  const out: EventRule = { id: r.id, event: r.event as EventRuleEventType, actions };
  if (r.note !== undefined) out.note = Math.max(0, Math.min(127, Math.floor(r.note as number)));
  if (r.sceneEvent !== undefined) out.sceneEvent = r.sceneEvent as string;
  if (r.stateInit !== undefined) out.stateInit = (r.stateInit as number[]).slice(0, EVENT_RULE_STATE_SLOTS);
  if (condition !== undefined) out.condition = condition;
  if (r.enabled !== undefined) out.enabled = r.enabled;
  return out;
}

/** Validate a list, dropping broken rules individually. */
export function validateEventRules(raw: unknown): EventRule[] {
  if (!Array.isArray(raw)) return [];
  const out: EventRule[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= EVENT_RULES_MAX_RULES) break;
    const rule = validateEventRule(item);
    if (!rule || seen.has(rule.id)) continue;
    seen.add(rule.id);
    out.push(rule);
  }
  return out;
}

/** Parse a serialised payload; broken payload -> no rules. */
export function parseEventRulesData(data: string | null | undefined): EventRule[] {
  if (!data || typeof data !== 'string' || data.length > EVENT_RULES_MAX_CHARS) return [];
  try {
    return validateEventRules(JSON.parse(data) as unknown);
  } catch {
    return [];
  }
}

export function serializeEventRules(rules: readonly EventRule[]): string {
  const valid = validateEventRules(rules);
  return valid.length === 0 ? '' : JSON.stringify(valid);
}

export function loadEventRules(storage: Pick<Storage, 'getItem'> | undefined): EventRule[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(EVENT_RULES_STORAGE_KEY);
    if (!raw) return [];
    return parseEventRulesData(raw);
  } catch {
    return [];
  }
}

export function saveEventRules(
  storage: Pick<Storage, 'setItem'> | undefined,
  rules: readonly EventRule[],
): void {
  if (!storage) return;
  try {
    const text = serializeEventRules(rules);
    if (text) storage.setItem(EVENT_RULES_STORAGE_KEY, text);
    else if (typeof (storage as Storage).removeItem === 'function') {
      (storage as Storage).removeItem(EVENT_RULES_STORAGE_KEY);
    }
  } catch {
    // Storage full/blocked: the rules simply won't persist.
  }
}

// ---------------------------------------------------------------------------
// Evaluation (pure: event + context -> actions, no side effects)

function buildEnv(event: EventRuleEvent, ctx: EventRuleContext, stateValues?: readonly number[]): Record<string, number> {
  const env: Record<string, number> = {
    x: finiteOr(ctx.x, 0),
    t: finiteOr(ctx.t, 0),
    vel: finiteOr(ctx.vel, 0),
    age: finiteOr(ctx.age, 0),
    rad: finiteOr(ctx.rad, 0),
    note: finiteOr(event.note ?? ctx.note, 0),
    velocity: finiteOr(ctx.velocity, 0),
    step: finiteOr(event.step ?? ctx.step, 0),
    beat: finiteOr(ctx.beat ?? event.step ?? ctx.step, 0),
  };
  for (let i = 0; i < 8; i += 1) {
    env[`slot${i}`] = finiteOr(ctx.slots?.[i], 0);
  }
  for (let i = 0; i < EVENT_RULE_STATE_SLOTS; i += 1) {
    env[`state${i}`] = finiteOr(stateValues?.[i], 0);
  }
  return env;
}

/** Does one rule fire for this event + context? */
export function eventRuleMatches(
  rule: EventRule,
  event: EventRuleEvent,
  ctx: EventRuleContext = {},
  stateValues?: readonly number[],
): boolean {
  if (rule.enabled === false) return false;
  if (rule.event !== event.type) return false;
  if (rule.event === 'midi-note' && rule.note !== undefined && event.note !== undefined && rule.note !== event.note) return false;
  if (rule.event === 'scene' && rule.sceneEvent !== undefined && event.sceneEvent !== undefined && rule.sceneEvent !== event.sceneEvent) return false;
  if (!rule.condition) return true;
  const compiled = compileExpression(rule.condition, EVENT_RULE_VARIABLES);
  if (!compiled.ok) return false;
  const value = evaluateCompiledExpressionWithVars(compiled.ast, buildEnv(event, ctx, stateValues));
  return Number.isFinite(value) && value !== 0;
}

/**
 * Retained rule state (#466): the values rules keep between
 * events, keyed by (execution instance, rule id, slot) — the
 * instance is the EventRuleState object itself, and one state is
 * shared by every evaluation site (the sequencer step boundary
 * and the live path), so a rule keeps its values across event
 * kinds. Nothing in the wiring clears it on a respawn (sequencer
 * restart, particle respawn): it lives until an explicit
 * resetEventRuleState or until the owning page goes away. Each
 * entry also remembers the declared initials it started from;
 * when a rule's stateInit declaration changes, its runtime
 * values are discarded and restart from the new initials.
 */
export interface EventRuleState {
  entries: Record<string, { init: number[]; values: number[] }>;
}

export function createEventRuleState(): EventRuleState {
  return { entries: {} };
}

/** The one state shared by the live path and the step boundary. */
export const sharedEventRuleState: EventRuleState = createEventRuleState();

export function resetEventRuleState(state: EventRuleState = sharedEventRuleState): void {
  state.entries = {};
}

function normalisedStateValues(source: readonly number[] | undefined): number[] {
  const out = Array.from({ length: EVENT_RULE_STATE_SLOTS }, () => 0);
  if (source) {
    for (let i = 0; i < EVENT_RULE_STATE_SLOTS; i += 1) out[i] = finiteOr(source[i], 0);
  }
  return out;
}

/** The live slot array for one rule, (re)initialised from the
 *  rule's declared initials when absent or when the declaration
 *  changed since the entry was created. */
function stateSlotsForRule(state: EventRuleState, rule: EventRule): number[] {
  const init = normalisedStateValues(rule.stateInit);
  const existing = state.entries[rule.id];
  if (!existing || existing.init.some((v, i) => v !== init[i])) {
    state.entries[rule.id] = { init, values: [...init] };
  }
  return state.entries[rule.id].values;
}

/** A rejected-write diagnostic recorded during one evaluation. */
export interface EventRuleDiagnostic {
  kind: 'conflicting-parameter-write';
  /** The parameter whose competing write was rejected. */
  key: string;
  /** The rule whose write was rejected (the first write stands). */
  ruleId: string;
}

/**
 * Per-evaluation log shared by the caller across the evaluations
 * that make up one step, so competing set-parameter writes are
 * detected step-wide, not just within a single call.
 */
export interface EventRuleEvaluationLog {
  diagnostics: EventRuleDiagnostic[];
  writtenKeys: Set<string>;
}

export function createEventRuleEvaluationLog(): EventRuleEvaluationLog {
  return { diagnostics: [], writtenKeys: new Set() };
}

/**
 * Resolve one matched rule's ordered action list into the flat
 * list of performable actions (synth-note / set-parameter).
 * set-state applies to the rule's own slots immediately — later
 * actions and later branch conditions in the same list see the
 * new value (sequential semantics within the rule). A second
 * set-parameter write to a key already written in this step is
 * REJECTED and recorded in the evaluation log: the first write
 * stands, the rejected one is never performed and never treated
 * as a success. 'if' splices the taken branch in place. Neither
 * set-state nor if ever appears in the output, so the performers
 * only ever see the action kinds they already route.
 */
function resolveRuleActions(
  rule: EventRule,
  actions: readonly EventRuleAction[],
  env: Record<string, number>,
  slots: number[],
  out: EventRuleAction[],
  log: EventRuleEvaluationLog,
): void {
  for (const action of actions) {
    if (action.type === 'synth-note') {
      out.push(action);
    } else if (action.type === 'set-parameter') {
      if (log.writtenKeys.has(action.key)) {
        log.diagnostics.push({ kind: 'conflicting-parameter-write', key: action.key, ruleId: rule.id });
        continue;
      }
      log.writtenKeys.add(action.key);
      out.push(action);
    } else if (action.type === 'set-state') {
      const compiled = compileExpression(action.expr, EVENT_RULE_VARIABLES);
      if (!compiled.ok) continue;
      const value = evaluateCompiledExpressionWithVars(compiled.ast, env);
      const next = Number.isFinite(value) ? value : 0;
      slots[action.slot] = next;
      env[`state${action.slot}`] = next;
    } else if (action.type === 'if') {
      const compiled = compileExpression(action.condition, EVENT_RULE_VARIABLES);
      if (!compiled.ok) continue;
      const value = evaluateCompiledExpressionWithVars(compiled.ast, env);
      const branch = Number.isFinite(value) && value !== 0 ? action.then : action.else;
      if (branch) resolveRuleActions(rule, branch, env, slots, out, log);
    }
  }
}

/**
 * Evaluate all rules for one event occurrence. Matching rules
 * contribute their actions in rule order (and action order within
 * a rule). Retained state is per rule: a rule reads and writes
 * only its own slots. With `state` given, values persist across
 * calls; without it, a throwaway state is used (initials apply,
 * set-state sequences within this call only), so for rules that
 * use no new action kinds the result is exactly the legacy list.
 * `log` collects rejected competing writes; pass the same log
 * across the evaluations of one step to make the rejection
 * step-wide.
 */
export function evaluateEventRules(
  rules: readonly EventRule[],
  event: EventRuleEvent,
  ctx: EventRuleContext = {},
  state?: EventRuleState,
  log?: EventRuleEvaluationLog,
): EventRuleAction[] {
  const store = state ?? createEventRuleState();
  const evalLog = log ?? createEventRuleEvaluationLog();
  const out: EventRuleAction[] = [];
  for (const rule of rules) {
    const slots = stateSlotsForRule(store, rule);
    if (!eventRuleMatches(rule, event, ctx, slots)) continue;
    resolveRuleActions(rule, rule.actions, buildEnv(event, ctx, slots), slots, out, evalLog);
  }
  return out;
}

/**
 * Dispatch evaluated actions to caller-supplied handlers. This is
 * the only place action types are routed, and it performs no side
 * effect of its own beyond the handlers it is given.
 */
export function dispatchEventRuleActions(
  actions: readonly EventRuleAction[],
  handlers: {
    synthNote?: (action: SynthNoteAction) => void;
    setParameter?: (action: SetParameterAction) => void;
  },
): void {
  for (const action of actions) {
    if (action.type === 'synth-note') handlers.synthNote?.(action);
    else if (action.type === 'set-parameter') handlers.setParameter?.(action);
  }
}

// ---------------------------------------------------------------------------
// #466 — set-parameter performance. The evaluator is pure and the
// step-boundary site (lib/audioSynth.ts) owns no config setter, so
// performed parameters route through a sink the audio controller
// registers (the same registration pattern as the live performer
// below). With no sink registered, set-parameter actions are
// dropped — never queued — exactly like live actions with no
// performer.

export type EventRuleParameterSink = (action: SetParameterAction) => void;

let parameterSink: EventRuleParameterSink | null = null;

export function setEventRuleParameterSink(sink: EventRuleParameterSink | null): void {
  parameterSink = sink;
}

export function getEventRuleParameterSink(): EventRuleParameterSink | null {
  return parameterSink;
}

/** Hand one set-parameter action to the registered sink. */
export function applyEventRuleParameterAction(action: SetParameterAction): boolean {
  if (!parameterSink) return false;
  parameterSink(action);
  return true;
}

/**
 * Pure config application of one set-parameter action: returns a
 * new config carrying the value (the config the caller's next
 * execution step reads), or the SAME config object when the key
 * is not settable, the value type does not match the parameter
 * kind, or the value already equals the clamped target. Numeric
 * values clamp to the declared range, mirroring validation.
 */
export function applySetParameterToConfig(config: ParticleConfig, action: SetParameterAction): ParticleConfig {
  const param = findEventRuleSettableParameter(action.key);
  if (!param) return config;
  const record = config as unknown as Record<string, unknown>;
  if (param.kind === 'number') {
    if (typeof action.value !== 'number' || !Number.isFinite(action.value)) return config;
    const value = Math.max(param.min ?? -Infinity, Math.min(param.max ?? Infinity, action.value));
    if (record[param.key] === value) return config;
    return { ...config, [param.key]: value };
  }
  if (typeof action.value !== 'boolean') return config;
  if (record[param.key] === action.value) return config;
  return { ...config, [param.key]: action.value };
}

// ---------------------------------------------------------------------------
// Phase 21 stage 2 — live wiring for the two event types stage 4
// defined but never fired: 'midi-note' (external, arrives whenever a
// MIDI note-on lands) and 'predicate' (a condition polled at the
// sequencer step boundary, fired on its rising edge only).

/**
 * Rising-edge evaluation for predicate rules. A predicate rule's
 * "event" is its condition becoming true: it fires once when the
 * condition turns true and not again until it has been false in
 * between. Pure: pass the previous truth map in, get the actions
 * and the next truth map out. Rules that are absent, disabled or
 * non-predicate are pruned from the next map, so a rule edited or
 * deleted between polls can never wedge in the "true" state.
 */
export function evaluatePredicateTransitions(
  rules: readonly EventRule[],
  ctx: EventRuleContext,
  previous: ReadonlyMap<string, boolean>,
  state?: EventRuleState,
  log?: EventRuleEvaluationLog,
): { actions: EventRuleAction[]; next: Map<string, boolean> } {
  const store = state ?? createEventRuleState();
  const evalLog = log ?? createEventRuleEvaluationLog();
  const actions: EventRuleAction[] = [];
  const next = new Map<string, boolean>();
  for (const rule of rules) {
    if (rule.event !== 'predicate' || rule.enabled === false) continue;
    const slots = stateSlotsForRule(store, rule);
    const nowTrue = eventRuleMatches(rule, { type: 'predicate' }, ctx, slots);
    next.set(rule.id, nowTrue);
    if (nowTrue && previous.get(rule.id) !== true) {
      resolveRuleActions(rule, rule.actions, buildEnv({ type: 'predicate' }, ctx, slots), slots, actions, evalLog);
    }
  }
  return { actions, next };
}

/**
 * Live action performer: the one registered sink for actions from
 * events that occur outside the synth sequencer (MIDI note-ons,
 * rigid-body contacts). The audio controller registers a performer
 * that plays synth-note actions on the live engine; with no
 * performer registered (audio never started, standalone window),
 * live events are evaluated and dropped — never queued.
 */
export type EventRuleActionPerformer = (actions: readonly EventRuleAction[]) => void;

let livePerformer: EventRuleActionPerformer | null = null;

export function setEventRuleActionPerformer(performer: EventRuleActionPerformer | null): void {
  livePerformer = performer;
}

export function getEventRuleActionPerformer(): EventRuleActionPerformer | null {
  return livePerformer;
}

/**
 * Evaluate the stored rules for one live event occurrence and hand
 * the resulting actions to the registered performer. Returns the
 * number of actions fired (0 when there are no rules, no matches,
 * or no performer). Never throws: a storage or evaluation failure
 * must not break the caller's own event handling.
 */
export function fireEventRulesLive(event: EventRuleEvent, ctx: EventRuleContext = {}): number {
  try {
    if (!livePerformer) return 0;
    const rules = loadEventRules(typeof window !== 'undefined' ? window.localStorage : undefined);
    if (rules.length === 0) return 0;
    const log = createEventRuleEvaluationLog();
    const actions = evaluateEventRules(rules, event, ctx, sharedEventRuleState, log);
    for (const d of log.diagnostics) {
      console.warn(`[eventRules] rejected competing set-parameter write to ${d.key} from rule ${d.ruleId} (first write in this step stands)`);
    }
    if (actions.length === 0) return 0;
    livePerformer(actions);
    return actions.length;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// #466 — preservation of rules this build cannot validate (e.g.
// authored with a newer vocabulary). Execution always goes
// through loadEventRules, so such rules never run; but a plain
// save would silently erase the authored text. The editor loads
// through loadEventRulesPreserved and saves through
// saveEventRulesPreserving so unknown rules ride along verbatim.
// An entry counts as a preservable rule when it is an object with
// a well-formed id; non-objects and id-less entries are not rules
// and are not preserved.

export function loadEventRulesPreserved(
  storage: Pick<Storage, 'getItem'> | undefined,
): { rules: EventRule[]; preserved: unknown[] } {
  if (!storage) return { rules: [], preserved: [] };
  try {
    const raw = storage.getItem(EVENT_RULES_STORAGE_KEY);
    if (!raw || raw.length > EVENT_RULES_MAX_CHARS) return { rules: [], preserved: [] };
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return { rules: [], preserved: [] };
    const rules = validateEventRules(parsed);
    const validIds = new Set(rules.map((r) => r.id));
    const preserved: unknown[] = [];
    for (const item of parsed) {
      if (preserved.length >= EVENT_RULES_MAX_RULES) break;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const id = (item as Record<string, unknown>).id;
      if (typeof id !== 'string' || !RULE_ID_RE.test(id) || validIds.has(id)) continue;
      if (validateEventRule(item) !== null) continue;
      preserved.push(item);
    }
    return { rules, preserved };
  } catch {
    return { rules: [], preserved: [] };
  }
}

export function saveEventRulesPreserving(
  storage: Pick<Storage, 'setItem'> | undefined,
  rules: readonly EventRule[],
  preserved: readonly unknown[],
): void {
  if (!storage) return;
  try {
    const valid = validateEventRules(rules);
    const combined = [...valid, ...preserved];
    if (combined.length > 0) {
      storage.setItem(EVENT_RULES_STORAGE_KEY, JSON.stringify(combined));
    } else if (typeof (storage as Storage).removeItem === 'function') {
      (storage as Storage).removeItem(EVENT_RULES_STORAGE_KEY);
    }
  } catch {
    // Storage full/blocked: the rules simply won't persist.
  }
}

/* ---------------- editor helpers (Phase 21 stage 2 UI) ---------------- */

let eventRuleIdCounter = 0;
export function createEventRuleId(): string {
  eventRuleIdCounter += 1;
  return `rule-${Date.now().toString(36)}-${eventRuleIdCounter.toString(36)}`;
}

/** A fresh, valid rule with one default synth-note action. */
export function createEventRule(event: EventRuleEventType = 'midi-note'): EventRule {
  return {
    id: createEventRuleId(),
    event,
    enabled: true,
    actions: [{ type: 'synth-note' }],
  };
}

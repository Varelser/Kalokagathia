import React from 'react';
import { Zap } from 'lucide-react';
import {
  EVENT_RULE_EVENT_TYPES,
  EVENT_RULE_SCENE_EVENTS,
  EVENT_RULE_SETTABLE_PARAMETERS,
  EVENT_RULE_STATE_SLOTS,
  EVENT_RULE_VARIABLES,
  EVENT_RULES_MAX_ACTIONS,
  EVENT_RULES_MAX_RULES,
  createEventRule,
  findEventRuleSettableParameter,
  loadEventRulesPreserved,
  saveEventRulesPreserving,
  validateEventRule,
  type EventRule,
  type EventRuleAction,
  type EventRuleEventType,
  type IfAction,
  type SetParameterAction,
  type SynthNoteAction,
} from '../lib/eventRules';
import { compileExpression } from '../lib/expression';
import { useT } from '../lib/i18n';
import { SectionTitle } from './controlPanelPlayTabShared';

/**
 * Event Rules editor (Phase 21 stage 2).
 *
 * Until this stage the rule model in lib/eventRules.ts could only
 * be fed by hand-written localStorage JSON: there was no editor,
 * and two of its four event types were never fired. This section is
 * the editor: rules persist through saveEventRules under the same
 * storage key the evaluators already read, so an edit takes effect
 * on the next event with no other wiring. With zero rules the
 * section is inert and every evaluator keeps its legacy behaviour.
 *
 * Editing discipline mirrors the model: a rule whose condition does
 * not compile is shown with its error and is dropped by validation
 * on save (it simply never fires), never blocking the other rules.
 *
 * #466: the editor covers the full action list (not just the first
 * action) and the extended vocabulary — set-parameter (target key
 * from the settable table, value clamped to its range), set-state
 * (slot + expression), and if (condition + then / else branches;
 * the editor edits the first action of each branch, the model
 * accepts lists). The event select gains timer / scene, and scene
 * rules pick their scene event name.
 */
/** #466: does this rule read or write retained state anywhere
 *  (condition, set-state, branch conditions)? Decides whether
 *  the stateInit editor is shown for the rule. */
function ruleUsesState(rule: EventRule): boolean {
  if (rule.condition?.includes('state')) return true;
  const scan = (list: readonly EventRuleAction[]): boolean => list.some((a) =>
    a.type === 'set-state'
    || (a.type === 'if' && (a.condition.includes('state') || scan(a.then) || (a.else ? scan(a.else) : false))));
  return scan(rule.actions);
}

export const EventRulesSection: React.FC<{ isPublicLibrary: boolean }> = ({ isPublicLibrary }) => {
  const t = useT();
  // #466: rules this build cannot validate (unknown vocabulary)
  // are kept verbatim and ride along on every save, so editing
  // never erases their authored text. They are not rendered and
  // never execute (evaluation always goes through loadEventRules).
  const [initial] = React.useState(() =>
    loadEventRulesPreserved(typeof window !== 'undefined' ? window.localStorage : undefined));
  const [preserved] = React.useState<unknown[]>(initial.preserved);
  const [stateInitText, setStateInitText] = React.useState<Record<string, string>>({});
  const [rules, setRules] = React.useState<EventRule[]>(initial.rules);

  const commit = React.useCallback((next: EventRule[]) => {
    setRules(next);
    saveEventRulesPreserving(typeof window !== 'undefined' ? window.localStorage : undefined, next, preserved);
  }, [preserved]);

  const patchRule = (id: string, patch: Partial<EventRule>) => {
    commit(rules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)));
  };

  const replaceAction = (id: string, index: number, next: EventRuleAction) => {
    commit(rules.map((rule) => (rule.id === id
      ? { ...rule, actions: rule.actions.map((a, i) => (i === index ? next : a)) }
      : rule)));
  };

  const addAction = (id: string) => {
    commit(rules.map((rule) => (rule.id === id && rule.actions.length < EVENT_RULES_MAX_ACTIONS
      ? { ...rule, actions: [...rule.actions, { type: 'synth-note' } as EventRuleAction] }
      : rule)));
  };

  const removeAction = (id: string, index: number) => {
    commit(rules.map((rule) => (rule.id === id && rule.actions.length > 1
      ? { ...rule, actions: rule.actions.filter((_, i) => i !== index) }
      : rule)));
  };

  const moveRuleAction = (id: string, index: number, delta: number) => {
    commit(rules.map((rule) => {
      if (rule.id !== id) return rule;
      const target = index + delta;
      if (target < 0 || target >= rule.actions.length) return rule;
      const actions = [...rule.actions];
      [actions[index], actions[target]] = [actions[target], actions[index]];
      return { ...rule, actions };
    }));
  };

  const freshAction = (kind: EventRuleAction['type']): EventRuleAction => {
    switch (kind) {
      case 'set-parameter': return { type: 'set-parameter', key: 'gpgpuGravity', value: 0.5 };
      case 'set-state': return { type: 'set-state', slot: 0, expr: 'state0 + 1' };
      case 'if': return { type: 'if', condition: 'x > 0.5', then: [{ type: 'synth-note' }] };
      default: return { type: 'synth-note' };
    }
  };

  const conditionError = (rule: EventRule): string | null => {
    if (!rule.condition) return null;
    const compiled = compileExpression(rule.condition, EVENT_RULE_VARIABLES);
    return compiled.ok ? null : t('event.conditionError');
  };

  const inputCls = 'bg-white/10 rounded px-2 py-1 text-[11px] text-white/90 w-full';
  const labelCls = 'block text-[10px] uppercase tracking-wider text-white/50 mb-1';
  const selectCls = 'bg-white/10 rounded px-2 py-1 text-[11px] text-white/90';

  /** Fields for one action. `allowIf` is false inside if-branches:
   *  the editor nests at most one level (the model accepts two). */
  const renderActionFields = (
    action: EventRuleAction,
    replace: (next: EventRuleAction) => void,
    allowIf: boolean,
  ): React.ReactNode => {
    const kindSelect = (
      <select
        className={selectCls}
        value={action.type}
        onChange={(e) => replace(freshAction(e.target.value as EventRuleAction['type']))}
      >
        <option value="synth-note">{t('event.actionSynthNote')}</option>
        <option value="set-parameter">{t('event.actionSetParameter')}</option>
        <option value="set-state">{t('event.actionSetState')}</option>
        {allowIf && <option value="if">{t('event.actionIf')}</option>}
      </select>
    );
    if (action.type === 'synth-note') {
      const note: SynthNoteAction = action;
      return (
        <div className="flex items-start gap-2">
          {kindSelect}
          <div className="grid grid-cols-4 gap-2 flex-1">
            <div>
              <label className={labelCls}>{t('event.noteLabel')}</label>
              <input
                type="number"
                min={0}
                max={127}
                placeholder={t('event.notePlaceholder')}
                className={inputCls}
                value={note.note ?? ''}
                onChange={(e) => replace({ ...note, note: e.target.value === '' ? undefined : Math.max(0, Math.min(127, Number(e.target.value))) })}
              />
            </div>
            <div>
              <label className={labelCls}>{t('event.semitoneLabel')}</label>
              <input
                type="number"
                className={inputCls}
                value={note.semitoneOffset ?? ''}
                placeholder="0"
                onChange={(e) => replace({ ...note, semitoneOffset: e.target.value === '' ? undefined : Number(e.target.value) })}
              />
            </div>
            <div>
              <label className={labelCls}>{t('event.durationLabel')}</label>
              <input
                type="number"
                min={0.05}
                max={2}
                step={0.01}
                className={inputCls}
                value={note.durationSec ?? ''}
                placeholder="0.28"
                onChange={(e) => replace({ ...note, durationSec: e.target.value === '' ? undefined : Number(e.target.value) })}
              />
            </div>
            <div>
              <label className={labelCls}>{t('event.gainLabel')}</label>
              <input
                type="number"
                min={0}
                max={1}
                step={0.05}
                className={inputCls}
                value={note.gain ?? ''}
                placeholder="1"
                onChange={(e) => replace({ ...note, gain: e.target.value === '' ? undefined : Number(e.target.value) })}
              />
            </div>
          </div>
        </div>
      );
    }
    if (action.type === 'set-parameter') {
      const param = findEventRuleSettableParameter(action.key) ?? EVENT_RULE_SETTABLE_PARAMETERS[0];
      const setParam: SetParameterAction = action;
      return (
        <div className="flex items-start gap-2">
          {kindSelect}
          <div className="grid grid-cols-2 gap-2 flex-1">
            <div>
              <label className={labelCls}>{t('event.paramKey')}</label>
              <select
                className={`${selectCls} w-full`}
                value={param.key}
                onChange={(e) => {
                  const next = findEventRuleSettableParameter(e.target.value) ?? EVENT_RULE_SETTABLE_PARAMETERS[0];
                  replace({ type: 'set-parameter', key: next.key, value: next.kind === 'number' ? (next.min ?? 0) : false });
                }}
              >
                {EVENT_RULE_SETTABLE_PARAMETERS.map((entry) => (
                  <option key={entry.key} value={entry.key}>{entry.key}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>{t('event.paramValue')}</label>
              {param.kind === 'number' ? (
                <input
                  type="number"
                  min={param.min}
                  max={param.max}
                  step={0.05}
                  className={inputCls}
                  value={typeof setParam.value === 'number' ? setParam.value : ''}
                  onChange={(e) => replace({ ...setParam, value: e.target.value === '' ? (param.min ?? 0) : Number(e.target.value) })}
                />
              ) : (
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={setParam.value === true}
                  onChange={(e) => replace({ ...setParam, value: e.target.checked })}
                />
              )}
            </div>
          </div>
        </div>
      );
    }
    if (action.type === 'set-state') {
      return (
        <div className="flex items-start gap-2">
          {kindSelect}
          <div className="grid grid-cols-2 gap-2 flex-1">
            <div>
              <label className={labelCls}>{t('event.stateSlot')}</label>
              <select
                className={`${selectCls} w-full`}
                value={action.slot}
                onChange={(e) => replace({ ...action, slot: Number(e.target.value) })}
              >
                {Array.from({ length: EVENT_RULE_STATE_SLOTS }, (_, i) => (
                  <option key={i} value={i}>{`state${i}`}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>{t('event.stateExpr')}</label>
              <input
                type="text"
                className={inputCls}
                placeholder={t('event.stateExprPlaceholder')}
                value={action.expr}
                onChange={(e) => replace({ ...action, expr: e.target.value })}
              />
            </div>
          </div>
        </div>
      );
    }
    const ifAction: IfAction = action;
    const branchEditor = (branch: 'then' | 'else') => {
      const list = branch === 'then' ? ifAction.then : ifAction.else;
      if (!list || list.length === 0) return null;
      const head = list[0];
      return renderActionFields(head, (next) => {
        const replaced = [next, ...list.slice(1)];
        replace(branch === 'then' ? { ...ifAction, then: replaced } : { ...ifAction, else: replaced });
      }, false);
    };
    return (
      <div className="flex items-start gap-2">
        {kindSelect}
        <div className="flex-1">
          <label className={labelCls}>{t('event.ifCondition')}</label>
          <input
            type="text"
            className={inputCls}
            placeholder={t('event.conditionPlaceholder')}
            value={ifAction.condition}
            onChange={(e) => replace({ ...ifAction, condition: e.target.value })}
          />
          <label className={`${labelCls} mt-2`}>{t('event.thenLabel')}</label>
          {branchEditor('then')}
          {ifAction.else ? (
            <>
              <div className="flex items-center gap-2 mt-2">
                <label className={labelCls}>{t('event.elseLabel')}</label>
                <button
                  type="button"
                  className="text-[11px] text-white/60 hover:text-white"
                  onClick={() => {
                    const next: IfAction = { type: 'if', condition: ifAction.condition, then: ifAction.then };
                    replace(next);
                  }}
                >
                  {t('event.removeElse')}
                </button>
              </div>
              {branchEditor('else')}
            </>
          ) : (
            <button
              type="button"
              className="text-[11px] text-white/60 hover:text-white mt-2"
              onClick={() => replace({ ...ifAction, else: [{ type: 'synth-note' }] })}
            >
              {t('event.addElse')}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <section>
      <SectionTitle icon={<Zap size={12} />}>{t('event.heading')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/50 mb-3">
        {t('event.description', { variables: EVENT_RULE_VARIABLES.join(', ') })}
      </p>
      {preserved.length > 0 && (
        <p className="text-[11px] leading-relaxed text-white/50 mb-3">
          {t('event.preservedNote', { count: preserved.length })}
        </p>
      )}
      {rules.map((rule) => {
        const error = conditionError(rule);
        const valid = validateEventRule(rule) !== null;
        return (
          <div key={rule.id} className="mb-3 rounded-lg border border-white/10 p-3">
            <div className="flex items-center gap-2 mb-2">
              <label className="flex items-center gap-1 text-[11px] text-white/80">
                <input
                  type="checkbox"
                  checked={rule.enabled !== false}
                  onChange={(e) => patchRule(rule.id, { enabled: e.target.checked })}
                />
                {t('event.enabled')}
              </label>
              <select
                className="bg-white/10 rounded px-2 py-1 text-[11px] text-white/90"
                value={rule.event}
                onChange={(e) => patchRule(rule.id, { event: e.target.value as EventRuleEventType })}
              >
                {EVENT_RULE_EVENT_TYPES.map((type) => (
                  <option key={type} value={type}>{type}</option>
                ))}
              </select>
              {rule.event === 'midi-note' && (
                <label className="flex items-center gap-1 text-[11px] text-white/70">
                  {t('event.noteNumber')}
                  <input
                    type="number"
                    min={0}
                    max={127}
                    placeholder={t('event.noteAllPlaceholder')}
                    className="bg-white/10 rounded px-2 py-1 text-[11px] text-white/90 w-16"
                    value={rule.note ?? ''}
                    onChange={(e) => patchRule(rule.id, { note: e.target.value === '' ? undefined : Math.max(0, Math.min(127, Number(e.target.value))) })}
                  />
                </label>
              )}
              {rule.event === 'scene' && (
                <label className="flex items-center gap-1 text-[11px] text-white/70">
                  {t('event.sceneEvent')}
                  <select
                    className="bg-white/10 rounded px-2 py-1 text-[11px] text-white/90"
                    value={rule.sceneEvent ?? ''}
                    onChange={(e) => patchRule(rule.id, { sceneEvent: e.target.value === '' ? undefined : e.target.value })}
                  >
                    <option value="">{t('event.sceneEventAll')}</option>
                    {EVENT_RULE_SCENE_EVENTS.map((name) => (
                      <option key={name} value={name}>{name}</option>
                    ))}
                  </select>
                </label>
              )}
              <button
                type="button"
                className="ml-auto text-[11px] text-white/60 hover:text-white"
                onClick={() => commit(rules.filter((r) => r.id !== rule.id))}
              >
                {t('settings.delete')}
              </button>
            </div>
            <label className={labelCls}>{t('event.conditionLabel')}</label>
            <input
              type="text"
              className={inputCls}
              placeholder={t('event.conditionPlaceholder')}
              value={rule.condition ?? ''}
              onChange={(e) => patchRule(rule.id, { condition: e.target.value === '' ? undefined : e.target.value })}
            />
            {error && <p className="text-[11px] text-red-300 mt-1">{error}</p>}
            {!error && !valid && <p className="text-[11px] text-red-300 mt-1">{t('event.invalidRule')}</p>}
            {ruleUsesState(rule) && (
              <div className="mt-2">
                <label className={labelCls}>{t('event.stateInit')}</label>
                <input
                  type="text"
                  className={inputCls}
                  placeholder={t('event.stateInitPlaceholder')}
                  value={stateInitText[rule.id] ?? (rule.stateInit ?? []).join(', ')}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setStateInitText((prev) => ({ ...prev, [rule.id]: raw }));
                    const parts = raw.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
                    const nums = parts.map((s) => Number(s));
                    patchRule(rule.id, { stateInit: nums.length > 0 && nums.every((n) => Number.isFinite(n)) ? nums : undefined });
                  }}
                />
              </div>
            )}
            <div className="mt-2 flex flex-col gap-3">
              {rule.actions.map((action, index) => (
                <div key={index} className="flex items-start gap-2">
                  <div className="flex-1">
                    {renderActionFields(action, (next) => replaceAction(rule.id, index, next), true)}
                  </div>
                  {rule.actions.length > 1 && (
                    <>
                      <button
                        type="button"
                        disabled={index === 0}
                        className="text-[11px] text-white/60 hover:text-white disabled:opacity-40"
                        onClick={() => moveRuleAction(rule.id, index, -1)}
                      >
                        {t('event.moveUp')}
                      </button>
                      <button
                        type="button"
                        disabled={index === rule.actions.length - 1}
                        className="text-[11px] text-white/60 hover:text-white disabled:opacity-40"
                        onClick={() => moveRuleAction(rule.id, index, 1)}
                      >
                        {t('event.moveDown')}
                      </button>
                      <button
                        type="button"
                        className="text-[11px] text-white/60 hover:text-white"
                        onClick={() => removeAction(rule.id, index)}
                      >
                        {t('settings.delete')}
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
            <button
              type="button"
              disabled={isPublicLibrary || rule.actions.length >= EVENT_RULES_MAX_ACTIONS}
              className="text-[11px] text-white/60 hover:text-white mt-2 disabled:opacity-40"
              onClick={() => addAction(rule.id)}
            >
              {t('event.addAction')}
            </button>
          </div>
        );
      })}
      <button
        type="button"
        disabled={isPublicLibrary || rules.length >= EVENT_RULES_MAX_RULES}
        className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
        onClick={() => commit([...rules, createEventRule('midi-note')])}
      >
        {t('event.addRule')}
      </button>
      {isPublicLibrary && (
        <p className="text-[11px] text-white/50 mt-2">{t('event.publicLocked')}</p>
      )}
    </section>
  );
};

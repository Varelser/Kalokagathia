import React from 'react';

import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import {
  PARTICLE_RULES_MAX_RULES,
  createParticleRule,
  particleRuleConditionVariables,
  validateParticleRule,
  type ParticleRule,
  type ParticleRuleAction,
  type ParticleRuleForceTarget,
  type ParticleRuleTarget,
} from '../lib/gpgpuParticleRules';
import { parseGpgpuGroups } from '../lib/gpgpuGroups';
import {
  LIFECYCLE_MAX_DAEMONS,
  LIFECYCLE_MAX_SPLITS,
  parseLifecycle,
  serializeLifecycle,
  type GpgpuLifecycleDef,
  type LifecycleDaemonDef,
  type LifecycleStageDef,
  type LifecycleStageName,
} from '../lib/gpgpuLifecycleRules';
import type { LiveParticleRuleAction } from '../lib/gpgpuParticleRulesLive';
import { pipelineLiveRulesForGroupSplit } from '../lib/pipelinePersist';
import { Toggle } from './controlPanelParts';
import {
  isRuleSetRef,
  parseRuleListEntries,
  parseRuleSets,
  serializeRuleListEntries,
  serializeRuleSets,
  type RuleListEntry,
} from '../lib/gpgpuRuleSets';
import { normalizeAttrNames, normalizeAttrNames2 } from '../lib/gpgpuAttributes';
import { compileExpression } from '../lib/expression';
import { useT, type UiStringId } from '../lib/i18n';

/**
 * Particle Rules editor (G10 stage 2): the row-list authoring
 * surface for the "condition -> application" grammar whose model
 * and baked evaluator live in lib/gpgpuParticleRules.ts (stage 1).
 *
 * The shape mirrors the Event Rules editor (one card per rule,
 * inline condition errors, add/remove, cap on the add button);
 * the persistence mirrors the named-groups editor instead:
 * every edit round-trips through the lib's parser/serializer
 * into the serialised config key `gpgpuParticleRules`, so the
 * stored form always stays valid and a preset/link carries the
 * rules with the rest of the scene. Broken rows never block the
 * others: a rule whose condition does not compile is kept, shown
 * with its error, and simply never matches (evaluator discipline,
 * design 2.3). Row order matters only for colour (last match
 * wins), hence the plain up/down buttons.
 */

const FORCE_OPTIONS: { label: UiStringId; val: ParticleRuleForceTarget }[] = [
  { label: 'global.gpgpuParticleRules.forceAll', val: 'all' },
  { label: 'global.gpgpuParticleRules.forceGravity', val: 'gravity' },
  { label: 'global.gpgpuParticleRules.forceTurbulence', val: 'turbulence' },
  { label: 'global.gpgpuParticleRules.forceCurl', val: 'curl' },
  { label: 'global.gpgpuParticleRules.forceWind', val: 'wind' },
  { label: 'global.gpgpuParticleRules.forceMorph', val: 'morph' },
];

const MODE_OPTIONS: { label: UiStringId; val: string }[] = [
  { label: 'global.gpgpuParticleRules.modeAbove', val: 'above' },
  { label: 'global.gpgpuParticleRules.modeBelow', val: 'below' },
  { label: 'global.gpgpuParticleRules.modeBand', val: 'band' },
];

const rgbToHex = (color: [number, number, number]): string =>
  '#' + color.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');

const hexToRgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

const RuleSelect: React.FC<{
  value: string;
  options: { label: string; val: string }[];
  onChange: (value: string) => void;
}> = ({ value, options, onChange }) => (
  <select
    value={value}
    onChange={(e) => onChange(e.target.value)}
    className="cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
  >
    {options.map((option) => (
      <option key={option.val} value={option.val}>{option.label}</option>
    ))}
  </select>
);

/** Decimal field with a local draft: typing "0.85" must not be
 *  fought by the controlled value snapping back to "0" mid-type.
 *  Only finite parses commit (clamped to 0..1, the predicate
 *  range); the draft resyncs from the value on blur. */
const RuleNumField: React.FC<{
  value: number;
  onCommit: (value: number) => void;
}> = ({ value, onCommit }) => {
  const [text, setText] = React.useState(() => String(value));
  const focused = React.useRef(false);
  React.useEffect(() => {
    if (!focused.current) setText(String(value));
  }, [value]);
  return (
    <input
      type="text"
      inputMode="decimal"
      className="w-16 rounded border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-white/90 outline-none focus:border-white/40"
      value={text}
      onFocus={() => { focused.current = true; }}
      onBlur={() => { focused.current = false; setText(String(value)); }}
      onChange={(e) => {
        setText(e.target.value);
        const parsed = Number(e.target.value);
        if (e.target.value.trim() !== '' && Number.isFinite(parsed)) {
          onCommit(Math.min(1, Math.max(0, parsed)));
        }
      }}
    />
  );
};


const LIFECYCLE_ACTION_OPTIONS = [
  { label: '消す（キル）', val: 'kill' },
  { label: '完全に消す（リスポーンなし）', val: 'true-kill' },
  { label: '状態を変える', val: 'set-state' },
  { label: 'フォースを許可', val: 'force-gate' },
  { label: '色を付ける', val: 'color' },
  { label: '速度の倍率', val: 'vel-scale' },
  { label: '速度の上限', val: 'vel-cap' },
  { label: '時間の倍率', val: 'time-scale' },
  { label: '大きさ・姿勢', val: 'pose' },
  { label: '速度をランダム化', val: 'rand' },
  { label: '固定／解放', val: 'switch' },
  { label: '破砕', val: 'fracture' },
];

function defaultLifecycleAction(type: string): LiveParticleRuleAction {
  switch (type) {
    case 'true-kill': return { type: 'true-kill' };
    case 'set-state': return { type: 'set-state', state: 1 };
    case 'force-gate': return { type: 'force-gate', force: 'all' };
    case 'color': return { type: 'color', color: [1, 0.3, 0.1] };
    case 'vel-scale': return { type: 'vel-scale', factor: 0.5 };
    case 'vel-cap': return { type: 'vel-cap', max: 20 };
    case 'time-scale': return { type: 'time-scale', factor: 0.5 };
    case 'pose': return { type: 'pose', size: 1, align: false };
    case 'rand': return { type: 'rand', amount: 0.5 };
    case 'switch': return { type: 'switch', pinned: true };
    case 'fracture': return { type: 'fracture' };
    default: return { type: 'kill' };
  }
}

const LIFECYCLE_STAGE_LABELS: Record<LifecycleStageName, string> = {
  birth: '誕生', life: '寿命', death: '死',
};

/**
 * Lifecycle & daemon section (unit LIFECYCLE-DEMON): the
 * stages and daemon rows of the gpgpuLifecycle document.
 * The definition is translated into ordinary live rules
 * and merged into the live evaluation (see
 * lib/gpgpuLifecycleRules.ts); this section is collapsed
 * to its summary by default.
 */
const LifecycleSection: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const [open, setOpen] = React.useState(false);
  const def = React.useMemo(() => parseLifecycle(config.gpgpuLifecycle ?? ''), [config.gpgpuLifecycle]);
  const base: GpgpuLifecycleDef = def ?? { birth: null, life: null, death: null, daemons: [], splits: [] };
  const commit = (next: GpgpuLifecycleDef) => updateConfig('gpgpuLifecycle', serializeLifecycle(next));
  const stageCount = (['birth', 'life', 'death'] as const).filter((n) => base[n]).length;

  const setStage = (name: LifecycleStageName, stage: LifecycleStageDef | null) => {
    commit({ ...base, [name]: stage });
  };
  const stageScalar = (stage: LifecycleStageDef): { value: number; set: (v: number) => LiveParticleRuleAction } | null => {
    const a = stage.action;
    switch (a.type) {
      case 'vel-scale': return { value: a.factor, set: (v) => ({ type: 'vel-scale', factor: v }) };
      case 'vel-cap': return { value: a.max, set: (v) => ({ type: 'vel-cap', max: v }) };
      case 'time-scale': return { value: a.factor, set: (v) => ({ type: 'time-scale', factor: v }) };
      case 'rand': return { value: a.amount, set: (v) => ({ type: 'rand', amount: v }) };
      case 'pose': return { value: a.size, set: (v) => ({ type: 'pose', size: v, align: a.align }) };
      case 'set-state': return { value: a.state, set: (v) => ({ type: 'set-state', state: Math.round(v) }) };
      default: return null;
    }
  };

  return (
    <div className="mt-4 rounded border border-white/10 bg-white/5 p-2">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between text-left"
      >
        <span className="text-[9px] uppercase tracking-widest opacity-60">Lifecycle / Daemon （ライフサイクル）</span>
        <span className="text-[9px] text-white/50">
          {def ? `段階 ${stageCount}/3・デーモン ${base.daemons.length} 件・分割 ${base.splits.length} 件` : '未設定'} {open ? '▲' : '▼'}
        </span>
      </button>
      {open && (
        <div className="mt-2">
          {(['birth', 'life', 'death'] as const).map((name) => {
            const stage = base[name];
            return (
              <div key={name} className="mb-2 rounded border border-white/10 p-2">
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-[10px] font-bold text-white/80">{LIFECYCLE_STAGE_LABELS[name]}の段階</span>
                  {stage ? (
                    <button type="button" onClick={() => setStage(name, null)} className="rounded border border-white/25 px-2 py-0.5 text-[9px] uppercase tracking-widest text-white/70 hover:bg-white/10">外す</button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setStage(name, { condition: '', action: name === 'death' ? { type: 'kill' } : name === 'birth' ? { type: 'set-state', state: 1 } : { type: 'vel-scale', factor: 1 } })}
                      className="rounded border border-white/25 px-2 py-0.5 text-[9px] uppercase tracking-widest text-white/70 hover:bg-white/10"
                    >
                      設定する
                    </button>
                  )}
                </div>
                {stage && (
                  <>
                    <input
                      value={stage.condition}
                      onChange={(e) => setStage(name, { ...stage, condition: e.target.value })}
                      placeholder="条件（ライブルールの式、空＝常に）"
                      className="mb-1 w-full rounded bg-black/40 border border-white/15 px-1.5 py-1 font-mono text-[10px] outline-none focus:border-white/40"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <RuleSelect
                        value={stage.action.type}
                        options={LIFECYCLE_ACTION_OPTIONS}
                        onChange={(v) => setStage(name, { ...stage, action: defaultLifecycleAction(v) })}
                      />
                      {(() => {
                        const scalar = stageScalar(stage);
                        return scalar ? (
                          <input
                            type="number"
                            value={scalar.value}
                            step={0.1}
                            onChange={(e) => setStage(name, { ...stage, action: scalar.set(Number(e.target.value)) })}
                            className="w-20 rounded bg-black/40 border border-white/15 px-1.5 py-1 text-[10px] outline-none focus:border-white/40"
                          />
                        ) : null;
                      })()}
                    </div>
                  </>
                )}
              </div>
            );
          })}
          <div className="mb-1 text-[10px] font-bold text-white/80">デーモン（条件で消す）</div>
          {base.daemons.map((daemon, i) => (
            <div key={i} className="mb-1 flex flex-wrap items-center gap-2">
              <RuleSelect
                value={daemon.kind}
                options={[
                  { label: '年齢', val: 'age' },
                  { label: '速度', val: 'speed' },
                  { label: '密度', val: 'density' },
                  { label: '半径', val: 'radius' },
                ]}
                onChange={(v) => commit({ ...base, daemons: base.daemons.map((d, j) => (j === i ? { ...d, kind: v as LifecycleDaemonDef['kind'] } : d)) })}
              />
              <RuleSelect
                value={daemon.mode}
                options={[
                  { label: '以上で消す', val: 'above' },
                  { label: '以下で消す', val: 'below' },
                ]}
                onChange={(v) => commit({ ...base, daemons: base.daemons.map((d, j) => (j === i ? { ...d, mode: v as LifecycleDaemonDef['mode'] } : d)) })}
              />
              <RuleSelect
                value={daemon.kill ?? 'ordinary'}
                options={[
                  { label: '消す（リスポーン）', val: 'ordinary' },
                  { label: '完全に消す', val: 'true' },
                ]}
                onChange={(v) => commit({ ...base, daemons: base.daemons.map((d, j) => (j === i ? { ...d, kill: v as LifecycleDaemonDef['kill'] } : d)) })}
              />
              <input
                type="number"
                value={daemon.threshold}
                step={0.05}
                onChange={(e) => commit({ ...base, daemons: base.daemons.map((d, j) => (j === i ? { ...d, threshold: Number(e.target.value) } : d)) })}
                className="w-20 rounded bg-black/40 border border-white/15 px-1.5 py-1 text-[10px] outline-none focus:border-white/40"
              />
              <button
                type="button"
                onClick={() => commit({ ...base, daemons: base.daemons.filter((_, j) => j !== i) })}
                className="rounded border border-white/25 px-2 py-1 text-[9px] uppercase tracking-widest text-white/70 hover:bg-white/10"
              >
                削除
              </button>
            </div>
          ))}
          <button
            type="button"
            disabled={base.daemons.length >= LIFECYCLE_MAX_DAEMONS}
            onClick={() => commit({ ...base, daemons: [...base.daemons, { kind: 'age', mode: 'above', threshold: 0.9, kill: 'ordinary' }] })}
            className="mt-1 rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10 disabled:opacity-40"
          >
            デーモンを追加
          </button>
          <div className="mb-1 mt-3 text-[10px] font-bold text-white/80">分割（親を完全に消して子を出す）</div>
          {base.splits.map((split, i) => (
            <div key={i} className="mb-1 flex flex-wrap items-center gap-2">
              <input
                value={split.condition}
                onChange={(e) => commit({ ...base, splits: base.splits.map((s, j) => (j === i ? { condition: e.target.value } : s)) })}
                placeholder="条件（ライブルールの式、空＝常に）"
                className="w-64 rounded bg-black/40 border border-white/15 px-1.5 py-1 font-mono text-[10px] outline-none focus:border-white/40"
              />
              <button
                type="button"
                onClick={() => commit({ ...base, splits: base.splits.filter((_, j) => j !== i) })}
                className="rounded border border-white/25 px-2 py-1 text-[9px] uppercase tracking-widest text-white/70 hover:bg-white/10"
              >
                削除
              </button>
            </div>
          ))}
          <button
            type="button"
            disabled={base.splits.length >= LIFECYCLE_MAX_SPLITS}
            onClick={() => commit({ ...base, splits: [...base.splits, { condition: '' }] })}
            className="mt-1 rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10 disabled:opacity-40"
          >
            分割を追加
          </button>
          <p className="mt-2 text-[9px] leading-relaxed text-white/40">
            定義は通常のライブルールへ変換され、ライブ評価に合流します（設定キー gpgpuLifecycle）。段階の条件はライブルールの式で書き、デーモンは量が閾値を超えた（または下回った）粒を消します。分割は条件に合った粒を完全に消し（リスポーンなし）、同じ評価で子を出す合図を立てます。子が実際に生まれるには Aux レベル1のモードが ruleSpawn である必要があり、子の数と継承は Aux 側（intensity と継承の書き込み）で決まります。Phase AB のスポーンタイミング（lib/gpgpuLifecycle）とは別の文法です。
          </p>
        </div>
      )}
    </div>
  );
};

/**
 * Rule sets section (unit BLACKBOX-RELATIONS): save the
 * current rule entries (rules only; references are not
 * stored inside a set) as a named set, insert a reference
 * to a set into the list, and delete sets. The sets live
 * in the gpgpuRuleSets entity key; references expand at
 * resolution (lib/gpgpuRuleSets.ts).
 */
const RuleSetsSection: React.FC<{
  config: GlobalDisplayEffectsSharedProps['config'];
  updateConfig: GlobalDisplayEffectsSharedProps['updateConfig'];
  entries: RuleListEntry[];
  commit: (next: RuleListEntry[]) => void;
}> = ({ config, updateConfig, entries, commit }) => {
  const [name, setName] = React.useState('');
  const sets = React.useMemo(() => parseRuleSets(config.gpgpuRuleSets ?? ''), [config.gpgpuRuleSets]);
  const ownRules = entries.filter((e): e is ParticleRule => !isRuleSetRef(e));
  const saveSets = (next: typeof sets) => updateConfig('gpgpuRuleSets', serializeRuleSets(next));
  return (
    <div className="mt-4 rounded border border-white/10 bg-white/5 p-2">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Rule Sets （ルールセット）</div>
      {sets.map((set) => (
        <div key={set.name} className="mb-1 flex items-center gap-2">
          <span className="flex-1 truncate text-[11px] text-white/85">{set.name}<span className="text-white/50"> — {set.rules.length} 件</span></span>
          <button type="button" onClick={() => commit([...entries, { set: set.name }])} className="rounded border border-white/25 px-2 py-1 text-[9px] uppercase tracking-widest text-white/75 hover:bg-white/10">参照を挿入</button>
          <button type="button" onClick={() => saveSets(sets.filter((s) => s.name !== set.name))} className="rounded border border-white/25 px-2 py-1 text-[9px] uppercase tracking-widest text-white/75 hover:bg-white/10">削除</button>
        </div>
      ))}
      <div className="mt-1 flex items-center gap-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="セット名"
          className="min-w-0 flex-1 rounded bg-black/40 border border-white/15 px-1.5 py-1 text-[10px] outline-none focus:border-white/40"
        />
        <button
          type="button"
          disabled={name.trim().length === 0 || ownRules.length === 0}
          onClick={() => {
            const trimmed = name.trim();
            saveSets([...sets.filter((s) => s.name !== trimmed), { name: trimmed, rules: ownRules }]);
            setName('');
          }}
          className="rounded border border-white/25 px-2 py-1 text-[9px] uppercase tracking-widest text-white/75 hover:bg-white/10 disabled:opacity-40"
        >
          現在のルールをセットとして保存
        </button>
      </div>
      <p className="mt-1 text-[9px] leading-relaxed text-white/40">
        セットはルールだけの束です（参照はセットの中には入りません）。同じ名前で保存すると差し替えになります。参照は解決時にその位置へ展開されます（設定キー gpgpuRuleSets）。
      </p>
    </div>
  );
};


export const GlobalDisplayGpgpuParticleRulesSection: React.FC<GlobalDisplayEffectsSharedProps> = ({
  config,
  updateConfig,
}) => {
  const t = useT();
  const names = normalizeAttrNames(config.gpgpuAttrNames);
  const names2 = normalizeAttrNames2(config.gpgpuAttrNames2);
  const groupDefs = parseGpgpuGroups(config.gpgpuGroupsData ?? '');
  const stored = config.gpgpuParticleRules ?? '';

  const [entries, setEntries] = React.useState<RuleListEntry[]>(() => parseRuleListEntries(stored));
  const [note, setNote] = React.useState('');
  const lastWritten = React.useRef<string | null>(null);

  // Resync when the stored string changes from outside this
  // editor (preset load, scene link): anything that is not the
  // exact string this editor last wrote itself.
  React.useEffect(() => {
    if (lastWritten.current !== null && stored === lastWritten.current) return;
    setEntries(parseRuleListEntries(stored));
  }, [stored]);

  const commit = React.useCallback((next: RuleListEntry[]) => {
    setEntries(next);
    const text = serializeRuleListEntries(next);
    if (next.length > 0 && text === '') {
      // Over the character cap: keep the on-screen edit, refuse
      // the save, say so (the named-groups precedent).
      setNote(t('global.gpgpuParticleRules.saveCapNote'));
      return;
    }
    setNote('');
    lastWritten.current = text;
    updateConfig('gpgpuParticleRules', text);
  }, [updateConfig, t]);

  const patchRule = (id: string, patch: Partial<ParticleRule>) => {
    commit(entries.map((entry) => (isRuleSetRef(entry) ? entry : entry.id === id ? { ...entry, ...patch } : entry)));
  };
  const patchTarget = (id: string, target: ParticleRuleTarget) => patchRule(id, { target });
  const patchAction = (id: string, action: ParticleRuleAction) => patchRule(id, { action });
  const moveRule = (index: number, delta: number) => {
    const next = [...entries];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item);
    commit(next);
  };

  const switchTarget = (rule: ParticleRule, type: string) => {
    if (type === 'all') patchTarget(rule.id, { type: 'all' });
    else if (type === 'predicate') {
      patchTarget(rule.id, { type: 'predicate', slot: 0, mode: 'above', low: 0.5, high: 1, invert: false });
    } else {
      patchTarget(rule.id, { type: 'group', id: groupDefs[0]?.id ?? '' });
    }
  };
  const switchAction = (rule: ParticleRule, type: string) => {
    if (type === 'force-gate') {
      patchAction(rule.id, {
        type: 'force-gate',
        force: rule.action.type === 'force-gate' ? rule.action.force : 'all',
      });
    } else if (type === 'kill') patchAction(rule.id, { type: 'kill' });
    else if (type === 'vel-scale') patchAction(rule.id, { type: 'vel-scale', factor: 0.5 });
    else if (type === 'vel-cap') patchAction(rule.id, { type: 'vel-cap', max: 20 });
    else if (type === 'vel-align') patchAction(rule.id, { type: 'vel-align', direction: [0, 1, 0], amount: 0.5 });
    else if (type === 'time-scale') patchAction(rule.id, { type: 'time-scale', factor: 0.5 });
    else if (type === 'pose') patchAction(rule.id, { type: 'pose', size: 1, align: false });
    else if (type === 'rand') patchAction(rule.id, { type: 'rand', amount: 0.5 });
    else if (type === 'switch') patchAction(rule.id, { type: 'switch', pinned: true });
    else if (type === 'fracture') patchAction(rule.id, { type: 'fracture' });
    else patchAction(rule.id, { type: 'color', color: [1, 0.3, 0.1] });
  };

  const conditionError = (rule: ParticleRule): string | null => {
    if (!rule.condition.trim()) return null;
    const compiled = compileExpression(rule.condition, particleRuleConditionVariables(names, names2));
    return compiled.ok ? null : t('global.gpgpuParticleRules.conditionError');
  };

  const forceOptions = FORCE_OPTIONS.map((o) => ({ label: t(o.label), val: o.val }));
  const modeOptions = MODE_OPTIONS.map((o) => ({ label: t(o.label), val: o.val }));
  const slotOptions = names.map((name, i) => ({ label: t('global.gpgpuParticleRules.slotLabel', { index: i + 1, name }), val: String(i) }));
  const groupOptions = groupDefs.map((def) => ({ label: def.name || def.id, val: def.id }));
  const inputCls = 'rounded border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-white/90 outline-none focus:border-white/40';

  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="text-[9px] uppercase tracking-widest opacity-60">
        {t('global.gpgpuParticleRules.heading')}
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-white/50">
        {t('global.gpgpuParticleRules.intro')}
      </p>
      <div className="mt-3">
        {entries.map((entry, index) => {
          if (isRuleSetRef(entry)) {
            return (
              <div key={`setref-${index}`} className="mb-3 flex items-center gap-2 rounded-lg border border-dashed border-white/20 p-3">
                <span className="flex-1 text-[11px] text-white/85">
                  ルールセット参照: <span className="font-bold">{entry.set}</span>
                  <span className="text-white/50">（解決時にこの位置へ展開されます）</span>
                </span>
                <button type="button" disabled={index === 0} onClick={() => moveRule(index, -1)} className="rounded border border-white/25 px-2 py-1 text-[10px] text-white/80 hover:bg-white/10 disabled:opacity-30">▲</button>
                <button type="button" disabled={index === entries.length - 1} onClick={() => moveRule(index, 1)} className="rounded border border-white/25 px-2 py-1 text-[10px] text-white/80 hover:bg-white/10 disabled:opacity-30">▼</button>
                <button type="button" onClick={() => commit(entries.filter((_, i) => i !== index))} className="rounded border border-white/25 px-2 py-1 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10">削除</button>
              </div>
            );
          }
          const rule = entry;
          const error = conditionError(rule);
          const structurallyValid = validateParticleRule(rule) !== null;
          const targetGroupId = rule.target.type === 'group' ? rule.target.id : null;
          const danglingGroup =
            targetGroupId !== null && targetGroupId !== '' && !groupDefs.some((d) => d.id === targetGroupId);
          return (
            <div key={rule.id} className="mb-3 rounded-lg border border-white/10 p-3">
              <div className="mb-2 flex items-center gap-2">
                <label className="flex items-center gap-1 text-[11px] text-white/80">
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    onChange={(e) => patchRule(rule.id, { enabled: e.target.checked })}
                  />
                  {t('global.gpgpuParticleRules.enabled')}
                </label>
                <input
                  type="text"
                  className={`${inputCls} w-40`}
                  placeholder={t('global.gpgpuParticleRules.namePlaceholder')}
                  value={rule.name ?? ''}
                  onChange={(e) => patchRule(rule.id, { name: e.target.value })}
                />
                <span className="ml-auto flex items-center gap-1">
                  <button
                    type="button"
                    disabled={index === 0}
                    className="px-1 text-[11px] text-white/60 hover:text-white disabled:opacity-30"
                    onClick={() => moveRule(index, -1)}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    disabled={index === entries.length - 1}
                    className="px-1 text-[11px] text-white/60 hover:text-white disabled:opacity-30"
                    onClick={() => moveRule(index, 1)}
                  >
                    ▼
                  </button>
                  <button
                    type="button"
                    className="text-[11px] text-white/60 hover:text-white"
                    onClick={() => commit(entries.filter((e) => isRuleSetRef(e) || e.id !== rule.id))}
                  >
                    {t('global.gpgpuParticleRules.delete')}
                  </button>
                </span>
              </div>

              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="text-[10px] uppercase tracking-wider text-white/50">{t('global.gpgpuParticleRules.targetLabel')}</span>
                <RuleSelect
                  value={rule.target.type}
                  options={[
                    { label: t('global.gpgpuParticleRules.targetAll'), val: 'all' },
                    { label: t('global.gpgpuParticleRules.targetPredicate'), val: 'predicate' },
                    { label: t('global.gpgpuParticleRules.targetGroup'), val: 'group' },
                  ]}
                  onChange={(v) => switchTarget(rule, v)}
                />
                {rule.target.type === 'predicate' && (
                  <>
                    <RuleSelect
                      value={String(rule.target.slot)}
                      options={slotOptions}
                      onChange={(v) =>
                        patchTarget(rule.id, { ...(rule.target as Extract<ParticleRuleTarget, { type: 'predicate' }>), slot: Number(v) })
                      }
                    />
                    <RuleSelect
                      value={rule.target.mode}
                      options={modeOptions}
                      onChange={(v) =>
                        patchTarget(rule.id, {
                          ...(rule.target as Extract<ParticleRuleTarget, { type: 'predicate' }>),
                          mode: v as 'above' | 'below' | 'band',
                        })
                      }
                    />
                    <label className="flex items-center gap-1 text-[11px] text-white/70">
                      low
                      <RuleNumField
                        value={rule.target.low}
                        onCommit={(v) =>
                          patchTarget(rule.id, { ...(rule.target as Extract<ParticleRuleTarget, { type: 'predicate' }>), low: v })
                        }
                      />
                    </label>
                    {rule.target.mode === 'band' && (
                      <label className="flex items-center gap-1 text-[11px] text-white/70">
                        high
                        <RuleNumField
                          value={rule.target.high}
                          onCommit={(v) =>
                            patchTarget(rule.id, { ...(rule.target as Extract<ParticleRuleTarget, { type: 'predicate' }>), high: v })
                          }
                        />
                      </label>
                    )}
                    <label className="flex items-center gap-1 text-[11px] text-white/80">
                      <input
                        type="checkbox"
                        checked={rule.target.invert}
                        onChange={(e) =>
                          patchTarget(rule.id, {
                            ...(rule.target as Extract<ParticleRuleTarget, { type: 'predicate' }>),
                            invert: e.target.checked,
                          })
                        }
                      />
                      {t('global.gpgpuParticleRules.invert')}
                    </label>
                  </>
                )}
                {rule.target.type === 'group' && (
                  <>
                    {groupDefs.length > 0 ? (
                      <RuleSelect
                        value={rule.target.id}
                        options={groupOptions}
                        onChange={(v) => patchTarget(rule.id, { type: 'group', id: v })}
                      />
                    ) : (
                      <span className="text-[11px] text-amber-200/80">
                        {t('global.gpgpuParticleRules.groupUndefined')}
                      </span>
                    )}
                  </>
                )}
              </div>
              {danglingGroup && (
                <p className="mb-2 text-[11px] text-red-300">
                  {t('global.gpgpuParticleRules.danglingGroup')}
                </p>
              )}

              <label className="mb-1 block text-[10px] uppercase tracking-wider text-white/50">
                {t('global.gpgpuParticleRules.conditionLabel')}
              </label>
              <input
                type="text"
                className={`${inputCls} w-full`}
                placeholder={t('global.gpgpuParticleRules.conditionPlaceholder')}
                value={rule.condition}
                onChange={(e) => patchRule(rule.id, { condition: e.target.value })}
              />
              {error && <p className="mt-1 text-[11px] text-red-300">{error}</p>}
              {!error && !structurallyValid && (
                <p className="mt-1 text-[11px] text-red-300">{t('global.gpgpuParticleRules.invalidRule')}</p>
              )}

              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-[10px] uppercase tracking-wider text-white/50">{t('global.gpgpuParticleRules.actionLabel')}</span>
                <RuleSelect
                  value={rule.action.type}
                  options={[
                    { label: t('global.gpgpuParticleRules.actionForceGate'), val: 'force-gate' },
                    { label: t('global.gpgpuParticleRules.actionKill'), val: 'kill' },
                    { label: t('global.gpgpuParticleRules.actionColor'), val: 'color' },
                    { label: t('global.gpgpuParticleRules.actionVelScale'), val: 'vel-scale' },
                    { label: t('global.gpgpuParticleRules.actionVelCap'), val: 'vel-cap' },
                    { label: t('global.gpgpuParticleRules.actionVelAlign'), val: 'vel-align' },
                    { label: t('global.gpgpuParticleRules.actionTimeScale'), val: 'time-scale' },
                    { label: t('global.gpgpuParticleRules.actionPose'), val: 'pose' },
                    { label: '速度をランダム化', val: 'rand' },
                    { label: '固定／解放', val: 'switch' },
                    { label: '破砕する', val: 'fracture' },
                  ]}
                  onChange={(v) => switchAction(rule, v)}
                />
                {rule.action.type === 'force-gate' && (
                  <RuleSelect
                    value={rule.action.force}
                    options={forceOptions}
                    onChange={(v) => patchAction(rule.id, { type: 'force-gate', force: v as ParticleRuleForceTarget })}
                  />
                )}
                {rule.action.type === 'color' && (
                  <label className="flex items-center gap-2 text-[11px] text-white/70">
                    <input
                      type="color"
                      value={rgbToHex(rule.action.color)}
                      onChange={(e) => patchAction(rule.id, { type: 'color', color: hexToRgb(e.target.value) })}
                    />
                    {rgbToHex(rule.action.color)}
                  </label>
                )}
                {(rule.action.type === 'vel-scale' || rule.action.type === 'time-scale') && (
                  <label className="flex items-center gap-2 text-[11px] text-white/70">
                    {t('global.gpgpuParticleRules.factorLabel')}
                    <input
                      type="number"
                      step={0.05}
                      min={0}
                      max={rule.action.type === 'vel-scale' ? 8 : 4}
                      value={rule.action.factor}
                      onChange={(e) => patchAction(rule.id, { type: rule.action.type, factor: Number(e.target.value) } as ParticleRuleAction)}
                      className="w-20 rounded bg-white/10 px-2 py-1 text-[11px]"
                    />
                  </label>
                )}
                {rule.action.type === 'vel-cap' && (
                  <label className="flex items-center gap-2 text-[11px] text-white/70">
                    {t('global.gpgpuParticleRules.capLabel')}
                    <input
                      type="number"
                      step={1}
                      min={0}
                      value={rule.action.max}
                      onChange={(e) => patchAction(rule.id, { type: 'vel-cap', max: Number(e.target.value) })}
                      className="w-20 rounded bg-white/10 px-2 py-1 text-[11px]"
                    />
                  </label>
                )}
                {rule.action.type === 'vel-align' && (
                  <label className="flex items-center gap-2 text-[11px] text-white/70">
                    {t('global.gpgpuParticleRules.alignAmountLabel')}
                    <input
                      type="number"
                      step={0.05}
                      min={0}
                      max={1}
                      value={rule.action.amount}
                      onChange={(e) => {
                        const a = rule.action;
                        if (a.type === 'vel-align') patchAction(rule.id, { type: 'vel-align', direction: a.direction, amount: Number(e.target.value) });
                      }}
                      className="w-20 rounded bg-white/10 px-2 py-1 text-[11px]"
                    />
                    <span className="text-white/40">{t('global.gpgpuParticleRules.alignDirectionNote')}</span>
                  </label>
                )}
                {rule.action.type === 'switch' && (
                  <label className="flex items-center gap-2 text-[11px] text-white/70">
                    <input
                      type="checkbox"
                      checked={rule.action.pinned}
                      onChange={(e) => {
                        const a = rule.action;
                        if (a.type === 'switch') patchAction(rule.id, { type: 'switch', pinned: e.target.checked });
                      }}
                    />
                    一致した粒子を固定する（外すと解放）
                  </label>
                )}
                {rule.action.type === 'rand' && (
                  <label className="flex items-center gap-2 text-[11px] text-white/70">
                    ランダム化の量
                    <input
                      type="number"
                      step={0.05}
                      min={0}
                      max={1}
                      value={rule.action.amount}
                      onChange={(e) => {
                        const a = rule.action;
                        if (a.type === 'rand') patchAction(rule.id, { type: 'rand', amount: Number(e.target.value) });
                      }}
                      className="w-20 rounded bg-white/10 px-2 py-1 text-[11px]"
                    />
                    <span className="text-white/40">粒子ごとに決定的に散らす（速さは保つ）</span>
                  </label>
                )}
                {rule.action.type === 'pose' && (
                  <label className="flex items-center gap-2 text-[11px] text-white/70">
                    {t('global.gpgpuParticleRules.poseSizeLabel')}
                    <input
                      type="number"
                      step={0.1}
                      min={0}
                      value={rule.action.size}
                      onChange={(e) => {
                        const a = rule.action;
                        if (a.type === 'pose') patchAction(rule.id, { type: 'pose', size: Number(e.target.value), align: a.align });
                      }}
                      className="w-20 rounded bg-white/10 px-2 py-1 text-[11px]"
                    />
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={rule.action.align}
                        onChange={(e) => {
                          const a = rule.action;
                          if (a.type === 'pose') patchAction(rule.id, { type: 'pose', size: a.size, align: e.target.checked });
                        }}
                      />
                      {t('global.gpgpuParticleRules.poseAlignLabel')}
                    </label>
                  </label>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        disabled={entries.filter((e) => !isRuleSetRef(e)).length >= PARTICLE_RULES_MAX_RULES}
        className="rounded-full bg-white px-4 py-2 text-[10px] font-bold uppercase tracking-widest text-black transition-colors hover:bg-gray-200 disabled:opacity-40"
        onClick={() => commit([...entries, createParticleRule()])}
      >
        {t('global.gpgpuParticleRules.addRule')}
      </button>
      <Toggle
        label="Separate State and Group"
        value={config.gpgpuRuleGroupSplitEnabled}
        options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
        onChange={(v) => {
          updateConfig('gpgpuRuleGroupSplitEnabled', v);
          const rules = pipelineLiveRulesForGroupSplit(config, v);
          if (rules !== null) updateConfig('gpgpuParticleRulesLive', rules);
        }}
      />
      <LifecycleSection config={config} updateConfig={updateConfig} />
      <RuleSetsSection config={config} updateConfig={updateConfig} entries={entries} commit={commit} />
      {note && <p className="mt-2 text-[11px] text-amber-200/80">{note}</p>}
      <p className="mt-2 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuParticleRules.footerNote')}
      </p>
    </div>
  );
};

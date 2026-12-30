import React from 'react';

import { useT } from '../lib/i18n';

import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import { PyroSourcesRow } from './controlPanelPyroSourcesRow';
import { CurveAssetsRow } from './controlPanelCurveAssetsRow';
import { StrokePresetRow } from './controlPanelStrokePresetRow';

import { Slider, Toggle } from './controlPanelParts';
import { getTexSize } from '../lib/gpuTier';
import { NBODY_PHYSICS_MAX_PARTICLES, nbodyPhysicsOverCap } from '../lib/gpgpuNBodyPhysics';
import {
  FREE_CURVE_MAX_POINTS,
  FREE_CURVE_MIN_POINTS,
  flattenFreeCurvePoints,
  normalizeFreeCurvePoints,
  type FreeCurvePoint,
} from '../lib/freeCurve';
import { useAttrPointCloud } from '../lib/attrPointCloud';
import {
  ATTR_SOURCES,
  ATTR_SOURCE_LABELS,
  normalizeAttrExprs,
  normalizeAttrNames,
  normalizeAttrNames2,
  normalizeAttrSources,
} from '../lib/gpgpuAttributes';
import {
  freezeGpgpuGroup,
  makeGpgpuGroupId,
  parseGpgpuGroups,
  serializeGpgpuGroups,
  type GpgpuGroupDef,
} from '../lib/gpgpuGroups';
import { getLastAttrBake } from '../lib/gpgpuGroupBridge';
import {
  GROUP_RELATION_KINDS,
  parseGroupRelations,
  resolveGroupRelations,
  serializeGroupRelations,
  type GroupRelationKind,
} from '../lib/gpgpuGroupRelations';
import { AttributeViewSection } from './controlPanelGlobalDisplayGpgpuAttrView';
import { resolveFieldInstances } from '../lib/gpgpuFieldInstances';
import { resolvePathAsset } from '../lib/gpgpuPathAssets';

/** Free curve editor (Phase AJ): per-point t / value sliders with
 *  add / remove, plus shape presets. Controlled entirely by the
 *  config value (the flat [t, v, …] asset). Exported for the
 *  Trails section's tube profiles (Phase AM). */
export const FreeCurveEditor: React.FC<{
  points: FreeCurvePoint[];
  onChange: (points: FreeCurvePoint[]) => void;
}> = ({ points, onChange }) => {
  const t = useT();
  const updatePoint = (index: number, patch: Partial<FreeCurvePoint>) => {
    const next = points.map((point, i) => (i === index ? { ...point, ...patch } : point));
    onChange(normalizeFreeCurvePoints(flattenFreeCurvePoints(next)));
  };
  const presets: { label: string; points: FreeCurvePoint[] }[] = [
    { label: t('global.gpgpuForcesCore.curveFlat'), points: [{ t: 0, v: 1 }, { t: 1, v: 1 }] },
    { label: t('global.gpgpuForcesCore.curveRamp'), points: [{ t: 0, v: 0 }, { t: 1, v: 1 }] },
    { label: t('global.gpgpuForcesCore.curvePulse'), points: [{ t: 0, v: 0 }, { t: 0.5, v: 1 }, { t: 1, v: 0 }] },
    { label: t('global.gpgpuForcesCore.curveGate'), points: [{ t: 0, v: 1 }, { t: 0.4, v: 1 }, { t: 0.5, v: 0 }, { t: 0.9, v: 0 }, { t: 1, v: 1 }] },
  ];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1">
        {presets.map((preset) => (
          <button
            key={preset.label}
            onClick={() => onChange(preset.points)}
            className="px-2 py-1 rounded-full border border-white/20 text-[9px] uppercase tracking-widest text-white/60 hover:bg-white/10"
          >
            {preset.label}
          </button>
        ))}
      </div>
      {points.map((point, index) => (
        <div key={index} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-end">
          <Slider label={t('global.gpgpuForcesCore.curvePointPosT', { n: index + 1 })} value={point.t} min={0} max={1} step={0.01} onChange={(v) => updatePoint(index, { t: v })} />
          <Slider label={t('global.gpgpuForcesCore.curvePointValue', { n: index + 1 })} value={point.v} min={0} max={4} step={0.05} onChange={(v) => updatePoint(index, { v })} />
          {points.length > FREE_CURVE_MIN_POINTS && (
            <button
              onClick={() => onChange(points.filter((_, i) => i !== index))}
              className="pb-1 text-white/35 hover:text-white/80 text-[10px] uppercase tracking-widest"
            >
              {t('settings.delete')}
            </button>
          )}
        </div>
      ))}
      {points.length < FREE_CURVE_MAX_POINTS && (
        <button
          onClick={() => onChange(normalizeFreeCurvePoints(flattenFreeCurvePoints([...points, { t: 0.5, v: 1 }])))}
          className="w-full py-1.5 rounded border border-dashed border-white/20 text-white/60 text-[10px] hover:bg-white/5"
        >
          {t('global.gpgpuForcesCore.addPoint', { max: FREE_CURVE_MAX_POINTS })}
        </button>
      )}
    </div>
  );
};

/** Labeled native select in the Morph Target Shape's styling
 *  (Phase AK): used by the attribute section's enum controls. */
const AttrSelect: React.FC<{
  label?: string;
  value: string;
  options: { label: string; val: string }[];
  onChange: (value: string) => void;
}> = ({ label, value, options, onChange }) => (
  <div>
    {label && <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{label}</div>}
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="mb-2 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
    >
      {options.map((option) => (
        <option key={option.val} value={option.val}>{option.label}</option>
      ))}
    </select>
  </div>
);

/** Named attributes (Phase AK): the four attribute slots with
 *  their names and sources, the three drives (size / brightness /
 *  force) and the attribute group gate. Every control resolves
 *  off by default, so the section costs nothing while unused. */

const GROUP_RELATION_LABELS: Record<GroupRelationKind, string> = {
  predation: '捕食',
  pursue: '追跡',
  evade: '回避',
  exclude: '排他',
  attract: '引力',
  repel: '斥力',
  collide: '衝突',
};

/**
 * Group relations section (unit BLACKBOX-RELATIONS):
 * declared relations between named groups, stored in the
 * gpgpuGroupRelations key. The declarations resolve
 * through lib/gpgpuGroupRelations.ts toward the houses
 * that own each kind (predation / crowd behaviour /
 * group force); the physics stays in those houses.
 */
const GroupRelationsSection: React.FC<{
  config: GlobalDisplayEffectsSharedProps['config'];
  updateConfig: GlobalDisplayEffectsSharedProps['updateConfig'];
  groupDefs: ReturnType<typeof parseGpgpuGroups>;
}> = ({ config, updateConfig, groupDefs }) => {
  const [open, setOpen] = React.useState(false);
  const [from, setFrom] = React.useState('');
  const [to, setTo] = React.useState('');
  const [kind, setKind] = React.useState<GroupRelationKind>('predation');
  const relations = React.useMemo(
    () => parseGroupRelations(config.gpgpuGroupRelations ?? ''),
    [config.gpgpuGroupRelations],
  );
  const resolved = React.useMemo(
    () => resolveGroupRelations(config.gpgpuGroupRelations ?? '', groupDefs),
    [config.gpgpuGroupRelations, groupDefs],
  );
  const save = (next: typeof relations) => updateConfig('gpgpuGroupRelations', serializeGroupRelations(next));
  const selectClass = 'cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40';
  return (
    <div className="mt-2 rounded border border-white/10 bg-white/5 p-2">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center justify-between text-left">
        <span className="text-[9px] uppercase tracking-widest opacity-60">Group Relations （グループ間関係）</span>
        <span className="text-[9px] text-white/50">{relations.length > 0 ? `${relations.length} 件` : '未設定'} {open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="mt-2">
          {resolved.map((relation, i) => (
            <div key={i} className="mb-1 flex items-center gap-2">
              <span className="flex-1 truncate text-[11px] text-white/85">
                {relation.fromName} → {relation.toName}
                <span className="text-white/50"> — {GROUP_RELATION_LABELS[relation.kind]}（解決先: {relation.house === 'predation' ? '捕食の家' : relation.house === 'crowd' ? '群集行動の家' : relation.house === 'force' ? '力の家' : 'なし（宣言のみ）'}{relation.house === 'crowd' && relation.fromState && relation.toState ? `、状態 ${relation.fromState} → ${relation.toState}` : ''}{relation.house === 'force' ? (relation.fromSpecies !== null && relation.toSpecies !== null ? `、種 ${relation.fromSpecies} → ${relation.toSpecies}` : '、種の割り当てなし（力は供給されません）') : ''}）</span>
              </span>
              <button type="button" onClick={() => save(relations.filter((_, j) => j !== i))} className="rounded border border-white/25 px-2 py-1 text-[9px] uppercase tracking-widest text-white/70 hover:bg-white/10">削除</button>
            </div>
          ))}
          {resolved.length < relations.length && (
            <p className="mb-1 text-[9px] text-amber-200/80">存在しないグループへの関係や重複は解決時に落とされます。</p>
          )}
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <select value={from} onChange={(e) => setFrom(e.target.value)} className={selectClass}>
              <option value="">元のグループ</option>
              {groupDefs.map((d) => (<option key={d.id} value={d.id}>{d.name}</option>))}
            </select>
            <select value={to} onChange={(e) => setTo(e.target.value)} className={selectClass}>
              <option value="">先のグループ</option>
              {groupDefs.map((d) => (<option key={d.id} value={d.id}>{d.name}</option>))}
            </select>
            <select value={kind} onChange={(e) => setKind(e.target.value as GroupRelationKind)} className={selectClass}>
              {GROUP_RELATION_KINDS.map((k) => (<option key={k} value={k}>{GROUP_RELATION_LABELS[k]}</option>))}
            </select>
            <button
              type="button"
              disabled={!from || !to || from === to}
              onClick={() => save([...relations, { from, to, kind }])}
              className="rounded border border-white/25 px-2 py-1.5 text-[9px] uppercase tracking-widest text-white/75 hover:bg-white/10 disabled:opacity-40"
            >
              関係を追加
            </button>
          </div>
          <p className="mt-1 text-[9px] leading-relaxed text-white/40">
            関係は宣言と解決の口だけを持ち、物理は各家（捕食・群集行動・力）に残ります（設定キー gpgpuGroupRelations）。
          </p>
        </div>
      )}
    </div>
  );
};

const AttrSection: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const cloud = useAttrPointCloud();
  const names = normalizeAttrNames(config.gpgpuAttrNames);
  const sources = normalizeAttrSources(config.gpgpuAttrSources);
  const exprs = normalizeAttrExprs(config.gpgpuAttrExprs);
  const names2 = normalizeAttrNames2(config.gpgpuAttrNames2);
  const sources2 = normalizeAttrSources(config.gpgpuAttrSources2);
  const exprs2 = normalizeAttrExprs(config.gpgpuAttrExprs2);
  const chainExprs = normalizeAttrExprs(config.gpgpuAttrChainExprs);
  const slotOptions = [
    { label: 'OFF', val: '-1' },
    { label: t('global.gpgpuForcesCore.slotNamed', { n: 1, name: names[0] }), val: '0' },
    { label: t('global.gpgpuForcesCore.slotNamed', { n: 2, name: names[1] }), val: '1' },
    { label: t('global.gpgpuForcesCore.slotNamed', { n: 3, name: names[2] }), val: '2' },
    { label: t('global.gpgpuForcesCore.slotNamed', { n: 4, name: names[3] }), val: '3' },
  ];
  const groupSlotOptions = slotOptions.slice(1);
  // Named groups (Phase CV): the definition library lives in the
  // serialised gpgpuGroupsData key; every edit round-trips through
  // the lib's parser/serializer so the stored form stays valid.
  const groupDefs = parseGpgpuGroups(config.gpgpuGroupsData ?? '');
  const [groupName, setGroupName] = React.useState('');
  const [groupPickA, setGroupPickA] = React.useState('');
  const [groupPickB, setGroupPickB] = React.useState('');
  const [groupOp, setGroupOp] = React.useState<'union' | 'intersection'>('union');
  const [groupNote, setGroupNote] = React.useState('');
  const [displayEditId, setDisplayEditId] = React.useState<string | null>(null);
  const saveGroupDefs = (next: GpgpuGroupDef[]) => {
    const text = serializeGpgpuGroups(next);
    if (text === null) {
      setGroupNote(t('global.gpgpuForcesCore.groupNoteStorageLimit'));
      return;
    }
    updateConfig('gpgpuGroupsData', text);
    if (config.gpgpuGroupRef && !next.some((d) => d.id === config.gpgpuGroupRef)) {
      updateConfig('gpgpuGroupRef', '');
    }
    setGroupNote('');
  };
  // Group display rules (family 7 remainder): the per-def
  // visibility / colour opinions ride the def itself. A
  // patch field set to undefined clears that opinion; when
  // both opinions are gone the display field leaves the def
  // entirely, so rule-free payloads stay byte-identical.
  const setGroupDisplay = (def: GpgpuGroupDef, patch: { visible?: boolean | undefined; color?: string | undefined }) => {
    const next: { visible?: boolean; color?: string } = { ...(def.display ?? {}) };
    if ('visible' in patch) {
      if (patch.visible === undefined) delete next.visible; else next.visible = patch.visible;
    }
    if ('color' in patch) {
      if (patch.color === undefined) delete next.color; else next.color = patch.color;
    }
    const hasRule = next.visible !== undefined || next.color !== undefined;
    saveGroupDefs(groupDefs.map((d) => (d.id === def.id ? { ...d, display: hasRule ? next : undefined } : d)));
  };
  const groupDisplaySummary = (def: GpgpuGroupDef): string => {
    if (!def.display) return '';
    const parts: string[] = [];
    if (def.display.visible === false) parts.push('非表示');
    if (def.display.visible === true) parts.push('表示');
    if (def.display.color) parts.push(def.display.color);
    return parts.length > 0 ? ` ・${parts.join(' ')}` : '';
  };
  const createGroupFromLegacy = () => {
    const def: GpgpuGroupDef = {
      id: makeGpgpuGroupId(groupDefs),
      name: groupName.trim() || `Group ${groupDefs.length + 1}`,
      source: {
        kind: 'predicate',
        predicate: {
          slot: config.gpgpuGroupSlot,
          mode: config.gpgpuGroupMode,
          low: config.gpgpuGroupLow,
          high: config.gpgpuGroupHigh,
          invert: config.gpgpuGroupInvert,
        },
      },
    };
    saveGroupDefs([...groupDefs, def]);
    setGroupName('');
  };
  const freezeGroup = (id: string) => {
    const bake = getLastAttrBake();
    if (!bake) {
      setGroupNote(t('global.gpgpuForcesCore.groupNoteNoBake'));
      return;
    }
    const next = freezeGpgpuGroup(groupDefs, id, bake.data, bake.data.length / 4);
    if (!next) {
      setGroupNote(t('global.gpgpuForcesCore.groupNoteFreezeFailed'));
      return;
    }
    saveGroupDefs(next);
  };
  const createCompositeGroup = () => {
    if (!groupPickA || !groupPickB || groupPickA === groupPickB) {
      setGroupNote(t('global.gpgpuForcesCore.groupNotePickTwo'));
      return;
    }
    const def: GpgpuGroupDef = {
      id: makeGpgpuGroupId(groupDefs),
      name: groupName.trim() || `Group ${groupDefs.length + 1}`,
      source: { kind: 'composite', a: groupPickA, b: groupPickB, op: groupOp },
    };
    saveGroupDefs([...groupDefs, def]);
    setGroupName('');
  };
  const groupKindLabel = (def: GpgpuGroupDef): string => {
    if (def.source.kind === 'predicate') return t('global.gpgpuForcesCore.groupKindPredicate');
    if (def.source.kind === 'snapshot') return t('global.gpgpuForcesCore.groupKindSnapshot');
    return def.source.op === 'union' ? t('global.gpgpuForcesCore.groupKindUnion') : t('global.gpgpuForcesCore.groupKindIntersection');
  };
  const setName = (slot: number, value: string) => {
    const next = [...names];
    next[slot] = value;
    updateConfig('gpgpuAttrNames', next);
  };
  const setSource = (slot: number, value: string) => {
    const next = [...sources];
    next[slot] = value as (typeof sources)[number];
    updateConfig('gpgpuAttrSources', next);
  };
  const setExpr = (slot: number, value: string) => {
    const next = [...exprs];
    next[slot] = value;
    updateConfig('gpgpuAttrExprs', next);
  };
  const setName2 = (slot: number, value: string) => {
    const next = [...names2];
    next[slot] = value;
    updateConfig('gpgpuAttrNames2', next);
  };
  const setSource2 = (slot: number, value: string) => {
    const next = [...sources2];
    next[slot] = value as (typeof sources2)[number];
    updateConfig('gpgpuAttrSources2', next);
  };
  const setExpr2 = (slot: number, value: string) => {
    const next = [...exprs2];
    next[slot] = value;
    updateConfig('gpgpuAttrExprs2', next);
  };
  const setChainExpr = (slot: number, value: string) => {
    const next = [...chainExprs];
    next[slot] = value;
    updateConfig('gpgpuAttrChainExprs', next);
  };
  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.attrHeading')}</div>
      {[0, 1, 2, 3].map((slot) => (
        <div key={slot} className="mt-2 flex items-center gap-2">
          <span className="w-10 shrink-0 text-[9px] uppercase tracking-widest opacity-60">Slot {slot + 1}</span>
          <input
            type="text"
            value={names[slot]}
            onChange={(e) => setName(slot, e.target.value)}
            className="w-24 shrink-0 rounded border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-white/90 outline-none focus:border-white/40"
            aria-label={`Attribute name slot ${slot + 1}`}
          />
          <div className="min-w-0 flex-1 [&_select]:mb-0">
            <AttrSelect
              value={sources[slot]}
              options={ATTR_SOURCES.map((source) => ({ label: ATTR_SOURCE_LABELS[source], val: source }))}
              onChange={(v) => setSource(slot, v)}
            />
          </div>
          <input
            type="text"
            value={exprs[slot]}
            onChange={(e) => setExpr(slot, e.target.value)}
            placeholder="a * b"
            className="min-w-0 flex-1 rounded border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-white/90 outline-none focus:border-white/40"
            aria-label={`Attribute expression slot ${slot + 1}`}
          />
        </div>
      ))}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.attrIntro', { cloud: cloud ? t('global.gpgpuForcesCore.attrCloudRegistered', { rows: cloud.table.rows.length }) : t('global.gpgpuForcesCore.attrCloudUnregistered') })}
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.attrExprNote')}
      </div>
      <Toggle label={t('global.gpgpuForcesCore.attrDynLabel')} value={config.gpgpuAttrDynEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAttrDynEnabled', v)} />
      {(config.gpgpuAttrDynEnabled || config.gpgpuAttrFeedbackEnabled) && (
        <Slider label={t('global.gpgpuForcesCore.attrReevalInterval')} value={config.gpgpuAttrDynInterval} min={1} max={60} step={1} onChange={(v) => updateConfig('gpgpuAttrDynInterval', Math.round(v))} />
      )}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.attrDynNote')}
      </div>
      <Toggle label={t('global.gpgpuForcesCore.attrFeedbackLabel')} value={config.gpgpuAttrFeedbackEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAttrFeedbackEnabled', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.attrFeedbackNote')}
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.attrSimNote')}
      </div>
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.attrExtHeading')}</div>
      {[0, 1, 2, 3].map((slot) => (
        <div key={slot} className="mt-2 flex items-center gap-2">
          <span className="w-10 shrink-0 text-[9px] uppercase tracking-widest opacity-60">Slot {slot + 5}</span>
          <input
            type="text"
            value={names2[slot]}
            onChange={(e) => setName2(slot, e.target.value)}
            className="w-24 shrink-0 rounded border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-white/90 outline-none focus:border-white/40"
            aria-label={`Extended attribute name slot ${slot + 5}`}
          />
          <div className="min-w-0 flex-1 [&_select]:mb-0">
            <AttrSelect
              value={sources2[slot]}
              options={ATTR_SOURCES.map((source) => ({ label: ATTR_SOURCE_LABELS[source], val: source }))}
              onChange={(v) => setSource2(slot, v)}
            />
          </div>
          <input
            type="text"
            value={exprs2[slot]}
            onChange={(e) => setExpr2(slot, e.target.value)}
            placeholder="a * i"
            className="min-w-0 flex-1 rounded border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-white/90 outline-none focus:border-white/40"
            aria-label={`Extended attribute expression slot ${slot + 5}`}
          />
        </div>
      ))}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.attrExtNote')}
      </div>
      <Toggle label={t('global.gpgpuForcesCore.attrChainLabel')} value={config.gpgpuAttrChainEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAttrChainEnabled', v)} />
      {config.gpgpuAttrChainEnabled && (
        <>
          {[0, 1, 2, 3].map((slot) => (
            <div key={slot} className="mt-2 flex items-center gap-2">
              <span className="w-10 shrink-0 text-[9px] uppercase tracking-widest opacity-60">Slot {slot + 1}</span>
              <input
                type="text"
                value={chainExprs[slot]}
                onChange={(e) => setChainExpr(slot, e.target.value)}
                placeholder="x * i"
                className="min-w-0 flex-1 rounded border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-white/90 outline-none focus:border-white/40"
                aria-label={`Attribute chain expression slot ${slot + 1}`}
              />
            </div>
          ))}
        </>
      )}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.attrChainNote')}
      </div>
      <AttrSelect label={t('global.gpgpuForcesCore.attrToSize')} value={String(config.gpgpuAttrSizeSlot)} options={slotOptions} onChange={(v) => updateConfig('gpgpuAttrSizeSlot', Number(v))} />
      {config.gpgpuAttrSizeSlot >= 0 && (
        <Slider label={t('global.gpgpuForcesCore.attrSizeAmount')} value={config.gpgpuAttrSizeAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuAttrSizeAmount', v)} />
      )}
      <AttrSelect label={t('global.gpgpuForcesCore.attrToBrightness')} value={String(config.gpgpuAttrBrightSlot)} options={slotOptions} onChange={(v) => updateConfig('gpgpuAttrBrightSlot', Number(v))} />
      {config.gpgpuAttrBrightSlot >= 0 && (
        <Slider label={t('global.gpgpuForcesCore.attrBrightnessAmount')} value={config.gpgpuAttrBrightAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuAttrBrightAmount', v)} />
      )}
      <Toggle label={t('global.gpgpuForcesCore.attrToColor')} value={config.gpgpuAttrColorEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAttrColorEnabled', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.attrColorNote')}
      </div>
      <AttrSelect label={t('global.gpgpuForcesCore.attrToForce')} value={String(config.gpgpuAttrForceSlot)} options={slotOptions} onChange={(v) => updateConfig('gpgpuAttrForceSlot', Number(v))} />
      {config.gpgpuAttrForceSlot >= 0 && (
        <Slider label={t('global.gpgpuForcesCore.attrForceAmount')} value={config.gpgpuAttrForceAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuAttrForceAmount', v)} />
      )}
      <Toggle label={t('global.gpgpuForcesCore.attrGroupLabel')} value={config.gpgpuGroupEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGroupEnabled', v)} />
      {config.gpgpuGroupEnabled && (
        <>
          <AttrSelect label={t('global.gpgpuForcesCore.attrGroupSlot')} value={String(config.gpgpuGroupSlot)} options={groupSlotOptions} onChange={(v) => updateConfig('gpgpuGroupSlot', Number(v))} />
          <AttrSelect
            label={t('global.gpgpuForcesCore.attrGroupMode')}
            value={config.gpgpuGroupMode}
            options={[
              { label: t('global.gpgpuForcesCore.attrGroupModeBelow'), val: 'below' },
              { label: t('global.gpgpuForcesCore.attrGroupModeAbove'), val: 'above' },
              { label: t('global.gpgpuForcesCore.attrGroupModeBand'), val: 'band' },
            ]}
            onChange={(v) => updateConfig('gpgpuGroupMode', v as typeof config.gpgpuGroupMode)}
          />
          <Slider label={t('global.gpgpuForcesCore.attrGroupLow')} value={config.gpgpuGroupLow} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuGroupLow', v)} />
          <Slider label={t('global.gpgpuForcesCore.attrGroupHigh')} value={config.gpgpuGroupHigh} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuGroupHigh', v)} />
          <Toggle label={t('global.gpgpuForcesCore.attrGroupInvert')} value={config.gpgpuGroupInvert} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGroupInvert', v)} />
        </>
      )}
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.attrNamedGroupsHeading')}</div>
      <AttrSelect
        label={t('global.gpgpuForcesCore.attrGateGroup')}
        value={config.gpgpuGroupRef || ''}
        options={[
          { label: t('global.gpgpuForcesCore.attrGateGroupLegacy'), val: '' },
          ...groupDefs.map((d) => ({ label: t('global.gpgpuForcesCore.attrGroupOption', { name: d.name, kind: groupKindLabel(d) }), val: d.id })),
        ]}
        onChange={(v) => updateConfig('gpgpuGroupRef', v)}
      />
      {/* Phase DG: the Target select lives here (not inside the
          legacy toggle block) so a named-group config can retarget
          the gate without enabling the legacy predicate. */}
      <AttrSelect
        label={t('global.gpgpuForcesCore.attrGroupTarget')}
        value={config.gpgpuGroupTarget}
        options={[
          { label: t('global.gpgpuForcesCore.attrTargetAll'), val: 'all' },
          { label: t('global.gpgpuForcesCore.attrTargetGravity'), val: 'gravity' },
          { label: t('global.gpgpuForcesCore.attrTargetTurbulence'), val: 'turbulence' },
          { label: t('global.gpgpuForcesCore.attrTargetCurl'), val: 'curl' },
          { label: t('global.gpgpuForcesCore.attrTargetWind'), val: 'wind' },
          { label: t('global.gpgpuForcesCore.attrTargetMorph'), val: 'morph' },
        ]}
        onChange={(v) => updateConfig('gpgpuGroupTarget', v as typeof config.gpgpuGroupTarget)}
      />
      {config.gpgpuGroupRef && (
        <>
          <Toggle label={t('global.gpgpuForcesCore.attrGroupKill')} value={config.gpgpuGroupKillEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGroupKillEnabled', v)} />
          <Toggle label={t('global.gpgpuForcesCore.attrGroupColor')} value={config.gpgpuGroupColorEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGroupColorEnabled', v)} />
        </>
      )}
      <GroupRelationsSection config={config} updateConfig={updateConfig} groupDefs={groupDefs} />
      {groupDefs.map((def) => (
        <div key={def.id}>
          <div className="mt-1 flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-[11px] text-white/90">{def.name}<span className="text-white/50"> — {groupKindLabel(def)}{groupDisplaySummary(def)}</span></span>
            <button type="button" onClick={() => setDisplayEditId(displayEditId === def.id ? null : def.id)} className="shrink-0 rounded border border-white/15 bg-white/5 px-2 py-1 text-[10px] text-white/80 hover:border-white/40">表示ルール</button>
            {def.source.kind !== 'snapshot' && (
              <button type="button" onClick={() => freezeGroup(def.id)} className="shrink-0 rounded border border-white/15 bg-white/5 px-2 py-1 text-[10px] text-white/80 hover:border-white/40">{t('global.gpgpuForcesCore.attrFreeze')}</button>
            )}
            <button type="button" onClick={() => saveGroupDefs(groupDefs.filter((d) => d.id !== def.id))} className="shrink-0 rounded border border-white/15 bg-white/5 px-2 py-1 text-[10px] text-white/80 hover:border-white/40">{t('settings.delete')}</button>
          </div>
          {displayEditId === def.id && (
            <div className="mb-1 ml-2 mt-1 flex items-center gap-2">
              <div className="min-w-0 flex-1 [&_select]:mb-0">
                <AttrSelect
                  label="表示（メンバー）"
                  value={def.display?.visible === undefined ? '' : def.display.visible ? 'show' : 'hide'}
                  options={[
                    { label: '指定なし', val: '' },
                    { label: '表示', val: 'show' },
                    { label: '非表示', val: 'hide' },
                  ]}
                  onChange={(v) => setGroupDisplay(def, { visible: v === '' ? undefined : v === 'show' })}
                />
              </div>
              <label className="flex shrink-0 items-center gap-1 text-[10px] text-white/70">
                色
                <input
                  type="color"
                  value={def.display?.color ?? '#ffffff'}
                  onChange={(e) => setGroupDisplay(def, { color: e.target.value })}
                  className="h-6 w-9 cursor-pointer rounded border border-white/15 bg-white/5"
                  aria-label="Group display colour"
                />
              </label>
              {def.display?.color && (
                <button type="button" onClick={() => setGroupDisplay(def, { color: undefined })} className="shrink-0 rounded border border-white/15 bg-white/5 px-2 py-1 text-[10px] text-white/80 hover:border-white/40">色を消す</button>
              )}
            </div>
          )}
        </div>
      ))}
      <div className="mt-2 flex items-center gap-2">
        <input
          type="text"
          value={groupName}
          onChange={(e) => setGroupName(e.target.value)}
          placeholder={t('global.gpgpuForcesCore.attrNewGroupPlaceholder')}
          className="min-w-0 flex-1 rounded border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-white/90 outline-none focus:border-white/40"
          aria-label="New group name"
        />
        <button type="button" onClick={createGroupFromLegacy} className="shrink-0 rounded border border-white/15 bg-white/5 px-2 py-1 text-[10px] text-white/80 hover:border-white/40">{t('global.gpgpuForcesCore.attrCreateFromCurrent')}</button>
      </div>
      {groupDefs.length >= 2 && (
        <div className="mt-2 flex items-center gap-2">
          <div className="min-w-0 flex-1 [&_select]:mb-0">
            <AttrSelect value={groupPickA} options={[{ label: t('global.gpgpuForcesCore.attrGroupA'), val: '' }, ...groupDefs.map((d) => ({ label: d.name, val: d.id }))]} onChange={setGroupPickA} />
          </div>
          <div className="w-24 shrink-0 [&_select]:mb-0">
            <AttrSelect value={groupOp} options={[{ label: t('global.gpgpuForcesCore.attrUnion'), val: 'union' }, { label: t('global.gpgpuForcesCore.attrIntersection'), val: 'intersection' }]} onChange={(v) => setGroupOp(v as 'union' | 'intersection')} />
          </div>
          <div className="min-w-0 flex-1 [&_select]:mb-0">
            <AttrSelect value={groupPickB} options={[{ label: t('global.gpgpuForcesCore.attrGroupB'), val: '' }, ...groupDefs.map((d) => ({ label: d.name, val: d.id }))]} onChange={setGroupPickB} />
          </div>
          <button type="button" onClick={createCompositeGroup} className="shrink-0 rounded border border-white/15 bg-white/5 px-2 py-1 text-[10px] text-white/80 hover:border-white/40">{t('global.gpgpuForcesCore.attrCreateComposite')}</button>
        </div>
      )}
      {groupNote && (
        <div className="mt-1 text-[9px] leading-relaxed text-amber-200/80">{groupNote}</div>
      )}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.attrNamedGroupsNote')}
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.attrDriveNote')}
      </div>
    </div>
  );
};

/** Path assets (Grammar 2.0 stage 2, B2): the Path Follow
 *  polyline as a first-class asset (lib/gpgpuPathAssets.ts).
 *  The legacy Path string above stays asset path 0; this
 *  section authors the extended sources — a JSON list of
 *  named paths (each up to 64 points, optionally closed) and
 *  an SVG document whose subpaths become paths (sampled by
 *  arc length, scaled into world space). While either source
 *  is empty the asset is the legacy path alone and every
 *  supply stays the shipped one. Draft + Apply, like the
 *  field-instances editor. */
const PathAssetSection: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const [pathsDraft, setPathsDraft] = React.useState<string | null>(null);
  const [svgDraft, setSvgDraft] = React.useState<string | null>(null);
  const resolved = resolvePathAsset(config);
  const textareaClass = 'mt-1 w-full rounded bg-black/40 border border-white/15 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40';
  return (
    <div className="mt-3">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.pathAssetsHeading')}</div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.pathAssetsNote', { count: resolved.paths.length, extended: resolved.extended ? t('global.gpgpuForcesCore.pathAssetsExtended') : '' })}
      </div>
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Paths (JSON)</div>
      <textarea
        value={pathsDraft ?? config.gpgpuSteerSeekPaths}
        onChange={(event) => setPathsDraft(event.target.value)}
        spellCheck={false}
        rows={3}
        className={textareaClass}
        placeholder={'[{"name":"loop","closed":true,"points":[[40,0,0],[0,40,0],[-40,0,0],[0,-40,0]]}]'}
      />
      {pathsDraft !== null && pathsDraft !== config.gpgpuSteerSeekPaths && (
        <button
          type="button"
          onClick={() => { updateConfig('gpgpuSteerSeekPaths', pathsDraft); setPathsDraft(null); }}
          className="mt-1 rounded border border-white/25 px-2 py-1 text-[10px] text-white/85 hover:border-white/50"
        >
          {t('global.gpgpuForcesCore.pathApplyList')}
        </button>
      )}
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Authored Path (SVG)</div>
      <StrokePresetRow value={svgDraft ?? config.gpgpuSteerSeekPathSvg} onPick={(svg) => setSvgDraft(svg)} />
      <textarea
        value={svgDraft ?? config.gpgpuSteerSeekPathSvg}
        onChange={(event) => setSvgDraft(event.target.value)}
        spellCheck={false}
        rows={3}
        className={textareaClass}
        placeholder={'<svg viewBox="-1 -1 2 2"><path d="M -0.8 0 L 0.8 0"/></svg>'}
      />
      {svgDraft !== null && svgDraft !== config.gpgpuSteerSeekPathSvg && (
        <button
          type="button"
          onClick={() => { updateConfig('gpgpuSteerSeekPathSvg', svgDraft); setSvgDraft(null); }}
          className="mt-1 rounded border border-white/25 px-2 py-1 text-[10px] text-white/85 hover:border-white/50"
        >
          {t('global.gpgpuForcesCore.pathApplySvg')}
        </button>
      )}
      <Slider label={t('global.gpgpuForcesCore.pathSvgScale')} value={config.gpgpuSteerSeekPathSvgScale} min={1} max={500} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekPathSvgScale', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.pathSvgNote')}
      </div>
      <CurveAssetsRow config={config} updateConfig={updateConfig} />
    </div>
  );
};

/** Path follow for the main pool (PATH-FOLLOW): the asset's
 *  follow walk as a built-in force with its OWN selection
 *  and per-path speeds (independent of the steering / crowd
 *  specification above), plus the attachment hold whose
 *  state lives in two attribute slots named pathAttachArc /
 *  pathAttachPath. The speeds list is edited as a draft
 *  text (comma-separated, one per path index), the same
 *  draft + apply discipline as the path list. */
const PathFollowSection: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const [speedsDraft, setSpeedsDraft] = React.useState<string | null>(null);
  const resolved = resolvePathAsset(config);
  const speedsText = (config.gpgpuPathFollowSpeeds ?? []).join(', ');
  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.pathFollowHeading')}</div>
      <Toggle label={t('global.gpgpuForcesCore.pathFollowLabel')} value={config.gpgpuPathFollowEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPathFollowEnabled', v)} />
      {config.gpgpuPathFollowEnabled && (
        <>
          <Slider label={t('global.gpgpuForcesCore.strengthLabel')} value={config.gpgpuPathFollowStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuPathFollowStrength', v)} />
          <Slider label={t('global.gpgpuForcesCore.pathFollowIndex')} value={config.gpgpuPathFollowPathIndex} min={0} max={7} step={1} onChange={(v) => updateConfig('gpgpuPathFollowPathIndex', Math.round(v))} />
          <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.pathFollowSpeedsHeading')}</div>
          <input
            value={speedsDraft ?? speedsText}
            onChange={(event) => setSpeedsDraft(event.target.value)}
            spellCheck={false}
            className="mt-1 w-full rounded bg-black/40 border border-white/15 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
            placeholder="2, 3.5, 1"
          />
          {speedsDraft !== null && speedsDraft !== speedsText && (
            <button
              type="button"
              onClick={() => {
                const parsed = speedsDraft.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
                updateConfig('gpgpuPathFollowSpeeds', parsed);
                setSpeedsDraft(null);
              }}
              className="mt-1 rounded border border-white/25 px-2 py-1 text-[10px] text-white/85 hover:border-white/50"
            >
              {t('global.gpgpuForcesCore.pathApplySpeeds')}
            </button>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.pathFollowSpeedsNote', { count: resolved.paths.length })}
          </div>
        </>
      )}
      <Toggle label={t('global.gpgpuForcesCore.pathAttachLabel')} value={config.gpgpuPathFollowAttachEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPathFollowAttachEnabled', v)} />
      {config.gpgpuPathFollowAttachEnabled && (
        <>
          <Slider label={t('global.gpgpuForcesCore.pathAttachStrength')} value={config.gpgpuPathFollowAttachStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuPathFollowAttachStrength', v)} />
          <Slider label="Attach Radius （付着の捕捉距離、0で自動捕捉なし）" value={config.gpgpuPathFollowAttachRadius} min={0} max={100} step={0.5} onChange={(v) => updateConfig('gpgpuPathFollowAttachRadius', v)} />
          <Slider label="Attach Release （付着の解放距離、0で解放なし）" value={config.gpgpuPathFollowAttachRelease} min={0} max={100} step={0.5} onChange={(v) => updateConfig('gpgpuPathFollowAttachRelease', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.pathAttachNote')}
          </div>
        </>
      )}
    </div>
  );
};

/** Field instances + layers (Grammar 2.0 stage 2, B1): the
 *  placed-field grammar — multiple vortex / well / wind
 *  volumes with their own position, radius and strength,
 *  grouped into weighted layers (a layer's per-particle
 *  modulation rides an attribute slot). Authored as two JSON
 *  lists (lib/gpgpuFieldInstances.ts); the parse is tolerant,
 *  so a malformed list simply resolves to fewer instances.
 *  Empty lists (the defaults) cost nothing: the velocity
 *  shader keeps its stock string. Draft + Apply, like the
 *  custom-force editor, so typing never fights the parse. */
const FieldInstancesSection: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const [instancesDraft, setInstancesDraft] = React.useState<string | null>(null);
  const [layersDraft, setLayersDraft] = React.useState<string | null>(null);
  const resolved = resolveFieldInstances(config);
  const textareaClass = 'mt-1 w-full rounded bg-black/40 border border-white/15 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40';
  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.fieldInstancesHeading')}</div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.fieldInstancesNote', { instances: resolved.instances.length, layers: resolved.layers.length })}
      </div>
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Instances (JSON)</div>
      <textarea
        value={instancesDraft ?? config.gpgpuFieldInstances}
        onChange={(event) => setInstancesDraft(event.target.value)}
        spellCheck={false}
        rows={4}
        className={textareaClass}
        placeholder={'[{"kind":"vortex","pos":[30,0,0],"radius":50,"strength":1.5,"tilt":0.3},{"kind":"wind","pos":[0,20,0],"radius":60,"strength":1,"dir":[1,0,0]}]'}
      />
      {instancesDraft !== null && instancesDraft !== config.gpgpuFieldInstances && (
        <button
          type="button"
          onClick={() => { updateConfig('gpgpuFieldInstances', instancesDraft); setInstancesDraft(null); }}
          className="mt-1 rounded border border-white/25 px-2 py-1 text-[10px] text-white/85 hover:border-white/50"
        >
          {t('global.gpgpuForcesCore.fieldApplyInstances')}
        </button>
      )}
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Layers (JSON)</div>
      <textarea
        value={layersDraft ?? config.gpgpuFieldLayers}
        onChange={(event) => setLayersDraft(event.target.value)}
        spellCheck={false}
        rows={3}
        className={textareaClass}
        placeholder={'[{"name":"swirl","weight":0.8,"slot":-1,"members":[1]}]'}
      />
      {layersDraft !== null && layersDraft !== config.gpgpuFieldLayers && (
        <button
          type="button"
          onClick={() => { updateConfig('gpgpuFieldLayers', layersDraft); setLayersDraft(null); }}
          className="mt-1 rounded border border-white/25 px-2 py-1 text-[10px] text-white/85 hover:border-white/50"
        >
          {t('global.gpgpuForcesCore.fieldApplyLayers')}
        </button>
      )}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.fieldMembersNote')}
      </div>
    </div>
  );
};

/** Speed / relative drag / spin (Grammar 2.0 stage 2, B3):
 *  the target speed is a velocity-tail setting (an absolute
 *  magnitude the tail blends the final velocity toward), the
 *  relative drag pulls each particle's velocity toward the
 *  wind velocity with an exponential approach (its rate is
 *  slot-modulated), and the spin channel accumulates angle /
 *  angular velocity in a dedicated state pass that the draw
 *  side's two rotation systems read. All three are inert at
 *  their defaults (lib/gpgpuSpeedDragSpin.ts). */
const SpeedDragSpinSection: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const slotOptions = [
    { label: 'OFF', val: '-1' },
    { label: 'Slot 1', val: '0' },
    { label: 'Slot 2', val: '1' },
    { label: 'Slot 3', val: '2' },
    { label: 'Slot 4', val: '3' },
  ];
  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.sdsHeading')}</div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.sdsNote')}
      </div>
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Target Speed</div>
      <Slider label="Target Speed" value={config.gpgpuTargetSpeed} min={0} max={350} step={1} onChange={(v) => updateConfig('gpgpuTargetSpeed', v)} />
      {config.gpgpuTargetSpeed > 0 && (
        <>
          <Slider label="Blend" value={config.gpgpuTargetSpeedBlend} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuTargetSpeedBlend', v)} />
          <AttrSelect label={t('global.gpgpuForcesCore.sdsTargetModulation')} value={String(config.gpgpuTargetSpeedSlot)} options={slotOptions} onChange={(v) => updateConfig('gpgpuTargetSpeedSlot', Number(v))} />
        </>
      )}
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.sdsRelDragHeading')}</div>
      <Slider label="Rate" value={config.gpgpuRelDragRate} min={0} max={20} step={0.1} onChange={(v) => updateConfig('gpgpuRelDragRate', v)} />
      {config.gpgpuRelDragRate > 0 && (
        <>
          <Slider label="Wind Speed" value={config.gpgpuRelDragWindSpeed} min={0} max={200} step={1} onChange={(v) => updateConfig('gpgpuRelDragWindSpeed', v)} />
          <AttrSelect label={t('global.gpgpuForcesCore.sdsRateModulation')} value={String(config.gpgpuRelDragSlot)} options={slotOptions} onChange={(v) => updateConfig('gpgpuRelDragSlot', Number(v))} />
        </>
      )}
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.sdsSpinHeading')}</div>
      <Toggle label="Spin Channel" value={config.gpgpuSpinEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpinEnabled', v)} />
      {config.gpgpuSpinEnabled && (
        <>
          <Slider label="Spin Speed (deg/s)" value={config.gpgpuSpinSpeed} min={-720} max={720} step={5} onChange={(v) => updateConfig('gpgpuSpinSpeed', v)} />
          <Slider label="Random" value={config.gpgpuSpinRandom} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuSpinRandom', v)} />
          <Slider label="Damping" value={config.gpgpuSpinDamping} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuSpinDamping', v)} />
          <AttrSelect label={t('global.gpgpuForcesCore.sdsSpinModulation')} value={String(config.gpgpuSpinSlot)} options={slotOptions} onChange={(v) => updateConfig('gpgpuSpinSlot', Number(v))} />
        </>
      )}
    </div>
  );
};

export const GlobalDisplayGpgpuForcesCoreSection: React.FC<GlobalDisplayEffectsSharedProps> = ({
  config,
  updateConfig,
}) => {
  const t = useT();
  // XP §3 wind mass/size link (unit xp3-wind-mass): the slot
  // picker for the wind section (same plain form as the
  // Speed / Drag / Spin section's).
  const windMassSlotOptions = [
    { label: 'OFF', val: '-1' },
    { label: 'Slot 1', val: '0' },
    { label: 'Slot 2', val: '1' },
    { label: 'Slot 3', val: '2' },
    { label: 'Slot 4', val: '3' },
  ];
  return (
  <>
    {/* N-Body */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="N-Body Gravity" value={config.gpgpuNBodyEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuNBodyEnabled', v)} />
      {config.gpgpuNBodyEnabled && (
        <>
          <Toggle label="Physics Mode" value={config.gpgpuNBodyPhysicsMode} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuNBodyPhysicsMode', v)} />
          {config.gpgpuNBodyPhysicsMode && (
            <Toggle label="Tree Mode (LBVH)" value={config.gpgpuNBodyTreeMode} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuNBodyTreeMode', v)} />
          )}
          {config.gpgpuNBodyPhysicsMode && config.gpgpuNBodyTreeMode && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              ツリーモード: 加速度を Barnes–Hut 木（Morton 符号＋LBVH）で近似評価します。積分（velocity Verlet）と粒子数の上限は物理モードと共通です。
            </div>
          )}
          {config.gpgpuNBodyPhysicsMode && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              物理モード: 全粒子同士の力を標本化なしで評価し、velocity Verlet で積分します（純粋な重力）。SampleCount と Repulsion Radius は物理モードでは効きません。
            </div>
          )}
          {nbodyPhysicsOverCap(config, getTexSize(config.gpgpuCount)) && (
            <div className="mt-1 text-[9px] leading-relaxed text-amber-300/90">
              物理モードは粒子数の上限（{NBODY_PHYSICS_MAX_PARTICLES}）を超えるため適用できません。粒子数を上限以下にすると有効になります（現在は従来の標本化の形で動作しています）。
            </div>
          )}
          <Slider label="Strength" value={config.gpgpuNBodyStrength} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuNBodyStrength', v)} />
          <Slider label="Repulsion Radius" value={config.gpgpuNBodyRepulsion} min={0.5} max={50} step={0.5} onChange={(v) => updateConfig('gpgpuNBodyRepulsion', v)} />
          <Slider label="Softening" value={config.gpgpuNBodySoftening} min={0.1} max={20} step={0.1} onChange={(v) => updateConfig('gpgpuNBodySoftening', v)} />
          <Slider label="Sample Count" value={config.gpgpuNBodySampleCount} min={4} max={64} step={4} onChange={(v) => updateConfig('gpgpuNBodySampleCount', v)} />
        </>
      )}
    </div>

    {/* Velocity Color */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Velocity Color" value={config.gpgpuVelColorEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVelColorEnabled', v)} />
      {config.gpgpuVelColorEnabled && (
        <>
          <Slider label="Hue Min (°)" value={config.gpgpuVelColorHueMin} min={0} max={360} step={1} onChange={(v) => updateConfig('gpgpuVelColorHueMin', v)} />
          <Slider label="Hue Max (°)" value={config.gpgpuVelColorHueMax} min={0} max={360} step={1} onChange={(v) => updateConfig('gpgpuVelColorHueMax', v)} />
          <Slider label="Saturation" value={config.gpgpuVelColorSaturation} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuVelColorSaturation', v)} />
        </>
      )}
    </div>

    {/* Life/Age */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Life System" value={config.gpgpuAgeEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAgeEnabled', v)} />
      {config.gpgpuAgeEnabled && (
        <>
          <Slider label="Lifetime (s)" value={config.gpgpuAgeMax} min={0.5} max={30} step={0.5} onChange={(v) => updateConfig('gpgpuAgeMax', v)} />
          <Slider label="Fade In" value={config.gpgpuAgeFadeIn} min={0} max={0.5} step={0.01} onChange={(v) => updateConfig('gpgpuAgeFadeIn', v)} />
          <Slider label="Fade Out" value={config.gpgpuAgeFadeOut} min={0} max={0.5} step={0.01} onChange={(v) => updateConfig('gpgpuAgeFadeOut', v)} />
        </>
      )}
    </div>

    {/* Lifecycle grammar (Phase AB): spawn gate / kill / global drag+cap */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.lifecycleHeading')}</div>
      <Slider label={t('global.gpgpuForcesCore.spawnBurst')} value={config.gpgpuSpawnBurst} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpawnBurst', v)} />
      <Slider label={t('global.gpgpuForcesCore.spawnRate')} value={config.gpgpuSpawnRate} min={0.01} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpawnRate', v)} />
      <Slider label={t('global.gpgpuForcesCore.spawnRateAbsolute')} value={config.gpgpuSpawnRateAbsolute} min={0} max={5000} step={1} onChange={(v) => updateConfig('gpgpuSpawnRateAbsolute', Math.round(v))} />
      {config.gpgpuSpawnRateAbsolute > 0 && (
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          {t('global.gpgpuForcesCore.spawnRateAbsoluteNote')}
        </div>
      )}
      <Slider label={t('global.gpgpuForcesCore.spawnPulseInterval')} value={config.gpgpuSpawnPulseInterval} min={0} max={30} step={0.1} onChange={(v) => updateConfig('gpgpuSpawnPulseInterval', v)} />
      {config.gpgpuSpawnPulseInterval > 0 && (
        <>
          <Slider label={t('global.gpgpuForcesCore.spawnPulseDuty')} value={config.gpgpuSpawnPulseDuty} min={0.05} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpawnPulseDuty', v)} />
          <Slider label={t('global.gpgpuForcesCore.spawnPulseCycles')} value={config.gpgpuSpawnPulseCycles} min={0} max={64} step={1} onChange={(v) => updateConfig('gpgpuSpawnPulseCycles', Math.round(v))} />
          <Slider label={t('global.gpgpuForcesCore.spawnPulseProbability')} value={config.gpgpuSpawnPulseProbability} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpawnPulseProbability', v)} />
        </>
      )}
      <Toggle label={t('global.gpgpuForcesCore.spawnOrder')} value={config.gpgpuSpawnOrderMode} options={[{ label: 'Hash', val: 'hash' as const }, { label: 'Distance', val: 'distance' as const }, { label: 'Far', val: 'distanceFar' as const }]} onChange={(v) => updateConfig('gpgpuSpawnOrderMode', v)} />
      <Toggle label={t('global.gpgpuForcesCore.spawnEventLabel')} value={config.gpgpuSpawnEventEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpawnEventEnabled', v)} />
      {config.gpgpuSpawnEventEnabled && (
        <>
          <Slider label={t('global.gpgpuForcesCore.eventTime')} value={config.gpgpuSpawnEventTime} min={0} max={600} step={0.1} onChange={(v) => updateConfig('gpgpuSpawnEventTime', v)} />
          <Slider label={t('global.gpgpuForcesCore.eventCount')} value={config.gpgpuSpawnEventCount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpawnEventCount', v)} />
          <Slider label={t('global.gpgpuForcesCore.eventSpeed')} value={config.gpgpuSpawnEventSpeed} min={0} max={50} step={0.1} onChange={(v) => updateConfig('gpgpuSpawnEventSpeed', v)} />
          <Slider label={t('global.gpgpuForcesCore.eventSpread')} value={config.gpgpuSpawnEventSpread} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpawnEventSpread', v)} />
        </>
      )}
      <Toggle label={t('global.gpgpuForcesCore.emissionCurveLabel')} value={config.gpgpuEmissionCurveEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuEmissionCurveEnabled', v)} />
      {config.gpgpuEmissionCurveEnabled && (
        <>
          <Slider label={t('global.gpgpuForcesCore.emissionCurvePeriod')} value={config.gpgpuEmissionCurvePeriod} min={0.5} max={120} step={0.5} onChange={(v) => updateConfig('gpgpuEmissionCurvePeriod', v)} />
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.emissionFreeCurveHeading')}</div>
          <FreeCurveEditor
            points={normalizeFreeCurvePoints(config.gpgpuFreeCurvePoints)}
            onChange={(points) => updateConfig('gpgpuFreeCurvePoints', flattenFreeCurvePoints(points))}
          />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.emissionCurveNote')}
          </div>
        </>
      )}
      <Toggle label={t('global.gpgpuForcesCore.spawnEnvelopeLabel')} value={config.gpgpuSpawnEnvelopeEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpawnEnvelopeEnabled', v)} />
      {config.gpgpuSpawnEnvelopeEnabled && (
        <>
          <Slider label={t('global.gpgpuForcesCore.envelopeStart')} value={config.gpgpuSpawnEnvelopeStart} min={0} max={600} step={0.1} onChange={(v) => updateConfig('gpgpuSpawnEnvelopeStart', v)} />
          <Slider label={t('global.gpgpuForcesCore.envelopeStop')} value={config.gpgpuSpawnEnvelopeStop} min={0} max={600} step={0.1} onChange={(v) => updateConfig('gpgpuSpawnEnvelopeStop', v)} />
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.envelopeCurveHeading')}</div>
          <FreeCurveEditor
            points={normalizeFreeCurvePoints(config.gpgpuSpawnEnvelopeCurve)}
            onChange={(points) => updateConfig('gpgpuSpawnEnvelopeCurve', flattenFreeCurvePoints(points))}
          />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.envelopeNote')}
          </div>
        </>
      )}
      <Toggle label={t('global.gpgpuForcesCore.ruleSpawnGateLabel')} value={config.gpgpuSpawnRuleGateEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpawnRuleGateEnabled', v)} />
      {config.gpgpuSpawnRuleGateEnabled && (
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          {t('global.gpgpuForcesCore.ruleSpawnGateNote')}
        </div>
      )}
      <Toggle label={t('global.gpgpuForcesCore.kinSpawnLabel')} value={config.gpgpuSpawnKinEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpawnKinEnabled', v)} />
      {config.gpgpuSpawnKinEnabled && (
        <>
          <Toggle label="Kin Spawn On Death （死亡も契機にする）" value={config.gpgpuSpawnKinOnDeath} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpawnKinOnDeath', v)} />
          <Toggle label="Kin Spawn On Collision （衝突も契機にする）" value={config.gpgpuSpawnKinOnCollision} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpawnKinOnCollision', v)} />
        </>
      )}
      {config.gpgpuSpawnKinEnabled && (
        <>
          <Slider label={t('global.gpgpuForcesCore.kinSpawnMaxTotal')} value={config.gpgpuSpawnKinMaxTotal} min={0} max={1000000} step={1} onChange={(v) => updateConfig('gpgpuSpawnKinMaxTotal', Math.round(v))} />
          <Slider label={t('global.gpgpuForcesCore.kinSpawnPerTrigger')} value={config.gpgpuSpawnKinPerTrigger} min={1} max={64} step={1} onChange={(v) => updateConfig('gpgpuSpawnKinPerTrigger', Math.round(v))} />
          <Slider label={t('global.gpgpuForcesCore.kinSpawnMaxGeneration')} value={config.gpgpuSpawnKinMaxGeneration} min={0} max={16} step={1} onChange={(v) => updateConfig('gpgpuSpawnKinMaxGeneration', Math.round(v))} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.kinSpawnNote')}
          </div>
        </>
      )}
      <Toggle label={t('global.gpgpuForcesCore.crowdFlowLabel')} value={config.gpgpuCrowdFlowEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuCrowdFlowEnabled', v)} />
      {config.gpgpuCrowdFlowEnabled && (
        <>
          <Slider label={t('global.gpgpuForcesCore.crowdFlowStrength')} value={config.gpgpuCrowdFlowStrength} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuCrowdFlowStrength', v)} />
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.crowdPopulateHeading')}</div>
          <textarea
            value={config.gpgpuCrowdPopulate}
            onChange={(e) => updateConfig('gpgpuCrowdPopulate', e.target.value)}
            rows={4}
            spellCheck={false}
            placeholder='[{"entryPath":0,"flowPath":0,"density":40,"speed":1,"spread":0.05}]'
            className="mt-1 w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
          />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.crowdPopulateNote')}
          </div>
        </>
      )}
      <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.crowdStatesHeading')}</div>
      <textarea
        value={config.gpgpuCrowdStates}
        onChange={(e) => updateConfig('gpgpuCrowdStates', e.target.value)}
        rows={4}
        spellCheck={false}
        placeholder='{"states":[{"name":"wander","pursue":0,"evade":0,"meander":1}],"transitions":[]}'
        className="mt-1 w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
      />
      <Slider label={t('global.gpgpuForcesCore.crowdVariation')} value={config.gpgpuCrowdVariation} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuCrowdVariation', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.crowdStatesNote')}
      </div>
      <Toggle label={t('global.gpgpuForcesCore.boundaryKill')} value={config.gpgpuKillBoundary} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuKillBoundary', v)} />
      <Toggle label={t('global.gpgpuForcesCore.maskKill')} value={config.gpgpuKillMask} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuKillMask', v)} />
      <Slider label={t('global.gpgpuForcesCore.collisionLifeLoss')} value={config.gpgpuCollisionLifeLoss} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuCollisionLifeLoss', v)} />
      <Toggle label={t('global.gpgpuForcesCore.collisionKill')} value={config.gpgpuCollisionKill} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuCollisionKill', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.collisionNote')}
      </div>
      <Slider label={t('global.gpgpuForcesCore.globalDrag')} value={config.gpgpuDrag} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuDrag', v)} />
      <Slider label={t('global.gpgpuForcesCore.globalMaxSpeed')} value={config.gpgpuMaxSpeed} min={0} max={350} step={1} onChange={(v) => updateConfig('gpgpuMaxSpeed', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpuForcesCore.lifecycleNote')}
      </div>
    </div>

    {/* Named attributes + group gate (Phase AK) */}
    <AttrSection config={config} updateConfig={updateConfig} />

    {/* Attribute viewer (Foundation Ki-3, Wave B) */}
    <AttributeViewSection config={config} updateConfig={updateConfig} />

    {/* Curl Noise */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Curl Noise" value={config.gpgpuCurlEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuCurlEnabled', v)} />
      {config.gpgpuCurlEnabled && (
        <>
          <Slider label="Strength" value={config.gpgpuCurlStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuCurlStrength', v)} />
          <Slider label="Scale" value={config.gpgpuCurlScale} min={0.001} max={0.05} step={0.001} onChange={(v) => updateConfig('gpgpuCurlScale', v)} />
          <Slider label={t('global.gpgpuForcesCore.curlSpeed')} value={config.gpgpuCurlSpeed} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuCurlSpeed', v)} />
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.curlFieldModeHeading')}</div>
          <select
            value={config.gpgpuCurlMode}
            onChange={(e) => updateConfig('gpgpuCurlMode', e.target.value as typeof config.gpgpuCurlMode)}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value="curl">{t('global.gpgpuForcesCore.curlModeCurl')}</option>
            <option value="ridged">{t('global.gpgpuForcesCore.curlModeRidged')}</option>
            <option value="vortex">{t('global.gpgpuForcesCore.curlModeVortex')}</option>
          </select>
          <Slider label={t('global.gpgpuForcesCore.curlOctaves')} value={config.gpgpuCurlOctaves} min={1} max={3} step={1} onChange={(v) => updateConfig('gpgpuCurlOctaves', Math.round(v))} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.curlModeNote')}
          </div>
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Field Symmetry</div>
          <select
            value={config.gpgpuCurlSymmetry}
            onChange={(e) => updateConfig('gpgpuCurlSymmetry', e.target.value as typeof config.gpgpuCurlSymmetry)}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value="none">{t('global.gpgpuForcesCore.curlSymmetryNone')}</option>
            <option value="mirrorX">{t('global.gpgpuForcesCore.curlSymmetryMirrorX')}</option>
            <option value="radial4">{t('global.gpgpuForcesCore.curlSymmetryRadial4')}</option>
            <option value="radial6">{t('global.gpgpuForcesCore.curlSymmetryRadial6')}</option>
            <option value="octahedral">{t('global.gpgpuForcesCore.curlSymmetryOctahedral')}</option>
          </select>
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.curlSymmetryNote')}
          </div>
          <Toggle label={t('global.gpgpuForcesCore.fieldGlyphsLabel')} value={config.gpgpuFieldGlyphEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFieldGlyphEnabled', v)} />
          {config.gpgpuFieldGlyphEnabled && (
            <>
              <Slider label={t('global.gpgpuForcesCore.glyphGrid')} value={config.gpgpuFieldGlyphGrid} min={4} max={40} step={1} onChange={(v) => updateConfig('gpgpuFieldGlyphGrid', Math.round(v))} />
              <Slider label={t('global.gpgpuForcesCore.glyphLength')} value={config.gpgpuFieldGlyphLength} min={0.05} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuFieldGlyphLength', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpuForcesCore.glyphNote')}
              </div>
            </>
          )}
        </>
      )}
    </div>

    {/* Boids */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Boids Flocking" value={config.gpgpuBoidsEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuBoidsEnabled', v)} />
      {config.gpgpuBoidsEnabled && (
        <>
          <Slider label="Separation" value={config.gpgpuBoidsSeparation} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuBoidsSeparation', v)} />
          <Slider label="Alignment" value={config.gpgpuBoidsAlignment} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuBoidsAlignment', v)} />
          <Slider label="Cohesion" value={config.gpgpuBoidsCohesion} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuBoidsCohesion', v)} />
          <Slider label="Radius" value={config.gpgpuBoidsRadius} min={5} max={200} step={5} onChange={(v) => updateConfig('gpgpuBoidsRadius', v)} />
        </>
      )}
    </div>

    {/* Density Repulsion (XP §2-08) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Density Repulsion" value={config.gpgpuDensityRepelEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuDensityRepelEnabled', v)} />
      {config.gpgpuDensityRepelEnabled && (
        <>
          <Slider label="Strength" value={config.gpgpuDensityRepelStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuDensityRepelStrength', v)} />
          <Slider label="Radius" value={config.gpgpuDensityRepelRadius} min={5} max={200} step={5} onChange={(v) => updateConfig('gpgpuDensityRepelRadius', v)} />
        </>
      )}
    </div>

    {/* Strange Attractor */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Strange Attractor" value={config.gpgpuAttractorEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAttractorEnabled', v)} />
      {config.gpgpuAttractorEnabled && (
        <>
          <Toggle
            label="Type"
            value={config.gpgpuAttractorType}
            options={[{ label: 'Lorenz', val: 'lorenz' }, { label: 'Rössler', val: 'rossler' }, { label: 'Thomas', val: 'thomas' }, { label: 'Halvorsen', val: 'halvorsen' }, { label: 'Chen', val: 'chen' }, { label: 'Lü', val: 'lu' }, { label: 'Aizawa', val: 'aizawa' }, { label: 'Sprott', val: 'sprott' }, { label: 'Rabinovich', val: 'rabinovich' }, { label: 'De Jong', val: 'dejong' }, { label: 'Ikeda', val: 'ikeda' }, { label: 'Chua', val: 'chua' }]}
            onChange={(v) => updateConfig('gpgpuAttractorType', v)}
          />
          <Slider label="Strength" value={config.gpgpuAttractorStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuAttractorStrength', v)} />
          <Slider label="Scale" value={config.gpgpuAttractorScale} min={0.5} max={50} step={0.5} onChange={(v) => updateConfig('gpgpuAttractorScale', v)} />
          <Toggle
            label="Space Mode"
            value={config.gpgpuAttractorSpaceMode}
            options={[{ label: 'Legacy', val: 'legacy' }, { label: 'Spread', val: 'spread' }, { label: 'Frame', val: 'frame' }, { label: 'Ring', val: 'ring' }]}
            onChange={(v) => updateConfig('gpgpuAttractorSpaceMode', v)}
          />
        </>
      )}
    </div>

    {/* Strange Attractor 2 (Phase 27: second unit, 9-6 stage 1) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Strange Attractor 2" value={config.gpgpuAttractor2Enabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAttractor2Enabled', v)} />
      {config.gpgpuAttractor2Enabled && (
        <>
          <Toggle
            label="Type"
            value={config.gpgpuAttractor2Type}
            options={[{ label: 'Lorenz', val: 'lorenz' }, { label: 'Rössler', val: 'rossler' }, { label: 'Thomas', val: 'thomas' }, { label: 'Halvorsen', val: 'halvorsen' }, { label: 'Chen', val: 'chen' }, { label: 'Lü', val: 'lu' }, { label: 'Aizawa', val: 'aizawa' }, { label: 'Sprott', val: 'sprott' }, { label: 'Rabinovich', val: 'rabinovich' }, { label: 'De Jong', val: 'dejong' }, { label: 'Ikeda', val: 'ikeda' }, { label: 'Chua', val: 'chua' }]}
            onChange={(v) => updateConfig('gpgpuAttractor2Type', v)}
          />
          <Slider label="Strength" value={config.gpgpuAttractor2Strength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuAttractor2Strength', v)} />
          <Slider label="Scale" value={config.gpgpuAttractor2Scale} min={0.5} max={50} step={0.5} onChange={(v) => updateConfig('gpgpuAttractor2Scale', v)} />
          <Toggle
            label="Space Mode"
            value={config.gpgpuAttractor2SpaceMode}
            options={[{ label: 'Legacy', val: 'legacy' }, { label: 'Spread', val: 'spread' }, { label: 'Frame', val: 'frame' }, { label: 'Ring', val: 'ring' }]}
            onChange={(v) => updateConfig('gpgpuAttractor2SpaceMode', v)}
          />
        </>
      )}
    </div>

    {/* Strange Attractor 3 (Phase 29: unit 3, 9-6 stage 2) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Strange Attractor 3" value={config.gpgpuAttractor3Enabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAttractor3Enabled', v)} />
      {config.gpgpuAttractor3Enabled && (
        <>
          <Toggle
            label="Type"
            value={config.gpgpuAttractor3Type}
            options={[{ label: 'Lorenz', val: 'lorenz' }, { label: 'Rössler', val: 'rossler' }, { label: 'Thomas', val: 'thomas' }, { label: 'Halvorsen', val: 'halvorsen' }, { label: 'Chen', val: 'chen' }, { label: 'Lü', val: 'lu' }, { label: 'Aizawa', val: 'aizawa' }, { label: 'Sprott', val: 'sprott' }, { label: 'Rabinovich', val: 'rabinovich' }, { label: 'De Jong', val: 'dejong' }, { label: 'Ikeda', val: 'ikeda' }, { label: 'Chua', val: 'chua' }]}
            onChange={(v) => updateConfig('gpgpuAttractor3Type', v)}
          />
          <Slider label="Strength" value={config.gpgpuAttractor3Strength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuAttractor3Strength', v)} />
          <Slider label="Scale" value={config.gpgpuAttractor3Scale} min={0.5} max={50} step={0.5} onChange={(v) => updateConfig('gpgpuAttractor3Scale', v)} />
          <Toggle
            label="Space Mode"
            value={config.gpgpuAttractor3SpaceMode}
            options={[{ label: 'Legacy', val: 'legacy' }, { label: 'Spread', val: 'spread' }, { label: 'Frame', val: 'frame' }, { label: 'Ring', val: 'ring' }]}
            onChange={(v) => updateConfig('gpgpuAttractor3SpaceMode', v)}
          />
        </>
      )}
    </div>

    {/* Strange Attractor 4 (Phase 29: unit 4, 9-6 stage 2) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Strange Attractor 4" value={config.gpgpuAttractor4Enabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAttractor4Enabled', v)} />
      {config.gpgpuAttractor4Enabled && (
        <>
          <Toggle
            label="Type"
            value={config.gpgpuAttractor4Type}
            options={[{ label: 'Lorenz', val: 'lorenz' }, { label: 'Rössler', val: 'rossler' }, { label: 'Thomas', val: 'thomas' }, { label: 'Halvorsen', val: 'halvorsen' }, { label: 'Chen', val: 'chen' }, { label: 'Lü', val: 'lu' }, { label: 'Aizawa', val: 'aizawa' }, { label: 'Sprott', val: 'sprott' }, { label: 'Rabinovich', val: 'rabinovich' }, { label: 'De Jong', val: 'dejong' }, { label: 'Ikeda', val: 'ikeda' }, { label: 'Chua', val: 'chua' }]}
            onChange={(v) => updateConfig('gpgpuAttractor4Type', v)}
          />
          <Slider label="Strength" value={config.gpgpuAttractor4Strength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuAttractor4Strength', v)} />
          <Slider label="Scale" value={config.gpgpuAttractor4Scale} min={0.5} max={50} step={0.5} onChange={(v) => updateConfig('gpgpuAttractor4Scale', v)} />
          <Toggle
            label="Space Mode"
            value={config.gpgpuAttractor4SpaceMode}
            options={[{ label: 'Legacy', val: 'legacy' }, { label: 'Spread', val: 'spread' }, { label: 'Frame', val: 'frame' }, { label: 'Ring', val: 'ring' }]}
            onChange={(v) => updateConfig('gpgpuAttractor4SpaceMode', v)}
          />
        </>
      )}
    </div>

    {/* Lévy flight */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Lévy Flight" value={config.gpgpuLevyEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuLevyEnabled', v)} />
      {config.gpgpuLevyEnabled && (
        <>
          <Slider label="Strength" value={config.gpgpuLevyStrength} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuLevyStrength', v)} />
          <Slider label="Rate" value={config.gpgpuLevyRate} min={0.5} max={30} step={0.5} onChange={(v) => updateConfig('gpgpuLevyRate', v)} />
        </>
      )}
    </div>

    {/* Kuramoto sync */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Kuramoto Sync" value={config.gpgpuKuramotoEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuKuramotoEnabled', v)} />
      {config.gpgpuKuramotoEnabled && (
        <>
          <Slider label="Coupling" value={config.gpgpuKuramotoCoupling} min={0} max={5} step={0.1} onChange={(v) => updateConfig('gpgpuKuramotoCoupling', v)} />
          <Slider label="Spread" value={config.gpgpuKuramotoSpread} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuKuramotoSpread', v)} />
          <Slider label="Radius" value={config.gpgpuKuramotoRadius} min={10} max={200} step={5} onChange={(v) => updateConfig('gpgpuKuramotoRadius', v)} />
          <Slider label="Influence" value={config.gpgpuKuramotoInfluence} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuKuramotoInfluence', v)} />
        </>
      )}
    </div>

    {/* Particle Life */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Particle Life" value={config.gpgpuParticleLifeEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuParticleLifeEnabled', v)} />
      {config.gpgpuParticleLifeEnabled && (
        <>
          <Toggle
            label="Preset"
            value={config.gpgpuParticleLifePreset}
            options={[{ label: 'Cells', val: 'cells' }, { label: 'Snakes', val: 'snakes' }, { label: 'Community', val: 'community' }, { label: 'Random', val: 'random' }]}
            onChange={(v) => updateConfig('gpgpuParticleLifePreset', v)}
          />
          <Slider label="Species" value={config.gpgpuParticleLifeSpecies} min={2} max={6} step={1} onChange={(v) => updateConfig('gpgpuParticleLifeSpecies', Math.round(v))} />
          <Slider label="Strength" value={config.gpgpuParticleLifeStrength} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuParticleLifeStrength', v)} />
          <Slider label="Radius" value={config.gpgpuParticleLifeRadius} min={10} max={160} step={5} onChange={(v) => updateConfig('gpgpuParticleLifeRadius', v)} />
          <Slider label="Friction" value={config.gpgpuParticleLifeFriction} min={0.5} max={0.99} step={0.01} onChange={(v) => updateConfig('gpgpuParticleLifeFriction', v)} />
          <div className="mt-1 mb-1 text-[10px] uppercase tracking-widest text-white/50">{t('global.gpgpuForcesCore.behaviourHeading')}</div>
          <Slider label={t('global.gpgpuForcesCore.pursue')} value={config.gpgpuParticleLifePursue} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuParticleLifePursue', v)} />
          <Slider label={t('global.gpgpuForcesCore.evade')} value={config.gpgpuParticleLifeEvade} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuParticleLifeEvade', v)} />
          <Slider label={t('global.gpgpuForcesCore.visionRange')} value={config.gpgpuParticleLifeVisionRange} min={0} max={200} step={5} onChange={(v) => updateConfig('gpgpuParticleLifeVisionRange', v)} />
          <Slider label={t('global.gpgpuForcesCore.visionAngle')} value={config.gpgpuParticleLifeVisionAngle} min={10} max={360} step={5} onChange={(v) => updateConfig('gpgpuParticleLifeVisionAngle', v)} />
          <Slider label={t('global.gpgpuForcesCore.particleLifeMaxSpeed')} value={config.gpgpuParticleLifeMaxSpeed} min={0} max={120} step={1} onChange={(v) => updateConfig('gpgpuParticleLifeMaxSpeed', v)} />
          <Slider label={t('global.gpgpuForcesCore.meanderAmount')} value={config.gpgpuParticleLifeMeanderAmount} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuParticleLifeMeanderAmount', v)} />
          <Slider label={t('global.gpgpuForcesCore.meanderScale')} value={config.gpgpuParticleLifeMeanderScale} min={0.1} max={5} step={0.1} onChange={(v) => updateConfig('gpgpuParticleLifeMeanderScale', v)} />
          <Slider label={t('global.gpgpuForcesCore.avoid')} value={config.gpgpuParticleLifeAvoid} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuParticleLifeAvoid', v)} />
          <Slider label={t('global.gpgpuForcesCore.steerAvoid')} value={config.gpgpuSteerAvoid} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuSteerAvoid', v)} />
          <Slider label={t('global.gpgpuForcesCore.steerAvoidRange')} value={config.gpgpuSteerAvoidRange} min={0} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerAvoidRange', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.steerAvoidNote')}
          </div>
          {config.gpgpuParticleLifePreset === 'random' && (
            <button
              onClick={() => updateConfig('gpgpuParticleLifeSeed', Math.floor(Math.random() * 1000000))}
              className="mb-4 px-3 py-1.5 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors"
            >
              Random Matrix (Seed {config.gpgpuParticleLifeSeed})
            </button>
          )}
        </>
      )}
      <div className="mt-3 border-t border-white/10 pt-3">
        <Toggle label={t('global.gpgpuForcesCore.predationLabel')} value={config.gpgpuPredationEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPredationEnabled', v)} />
        {config.gpgpuPredationEnabled && (
          <>
            <Toggle
              label={t('global.gpgpuForcesCore.preyOutcome')}
              value={config.gpgpuPredationOutcome}
              options={[{ label: t('global.gpgpuForcesCore.preyOutcomeKill'), val: 'kill' }, { label: t('global.gpgpuForcesCore.preyOutcomeConvert'), val: 'convert' }]}
              onChange={(v) => updateConfig('gpgpuPredationOutcome', v)}
            />
            <Toggle label={t('global.gpgpuForcesCore.predationBirth')} value={config.gpgpuPredationBirth} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPredationBirth', v)} />
            <Slider label={t('global.gpgpuForcesCore.predationStrike')} value={config.gpgpuPredationStrike} min={1} max={8} step={1} onChange={(v) => updateConfig('gpgpuPredationStrike', Math.round(v))} />
            <Slider label={t('global.gpgpuForcesCore.predationStrikeFrames')} value={config.gpgpuPredationStrikeFrames} min={1} max={60} step={1} onChange={(v) => updateConfig('gpgpuPredationStrikeFrames', Math.round(v))} />
            <Slider label={t('global.gpgpuForcesCore.predationGrace')} value={config.gpgpuPredationGraceSeconds} min={0} max={10} step={0.5} onChange={(v) => updateConfig('gpgpuPredationGraceSeconds', v)} />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.gpgpuForcesCore.predationNote')}
            </div>
          </>
        )}
      </div>
      <div className="mt-3 border-t border-white/10 pt-3">
        <Toggle label={t('global.gpgpuForcesCore.meanderStandaloneLabel')} value={config.gpgpuMeanderEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMeanderEnabled', v)} />
        {config.gpgpuMeanderEnabled && (
          <>
            <Slider label={t('global.gpgpuForcesCore.meanderAmount')} value={config.gpgpuParticleLifeMeanderAmount} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuParticleLifeMeanderAmount', v)} />
            <Slider label={t('global.gpgpuForcesCore.meanderScale')} value={config.gpgpuParticleLifeMeanderScale} min={0.1} max={5} step={0.1} onChange={(v) => updateConfig('gpgpuParticleLifeMeanderScale', v)} />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.gpgpuForcesCore.meanderNote')}
            </div>
          </>
        )}
      </div>
    </div>

    {/* Group Force house (unit U2-2): declared attract / repel /
        collide relations between named groups, resolved over the
        Particle Life species identity (lib/gpgpuGroupForce.ts) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Group Force （グループ間の力）" value={config.gpgpuGroupForceEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGroupForceEnabled', v)} />
      {config.gpgpuGroupForceEnabled && (
        <>
          <Slider label="Strength" value={config.gpgpuGroupForceStrength} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuGroupForceStrength', v)} />
          <Slider label="Radius" value={config.gpgpuGroupForceRadius} min={10} max={160} step={5} onChange={(v) => updateConfig('gpgpuGroupForceRadius', v)} />
          <Slider label="Collide Strength" value={config.gpgpuGroupForceCollideStrength} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuGroupForceCollideStrength', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            力の関係（引力・斥力・衝突）は Group Relations の宣言と、グループ定義の Particle Life 種の割り当てから解決されます。
          </div>
        </>
      )}
    </div>

    {/* Shape Collision (unit U3-5): shaped particles (sphere /
        capsule) collide with each other (lib/gpgpuShapeCollision.ts).
        The shape definitions themselves are authored through the
        gpgpuShapeCollisionData JSON / presets. */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Shape Collision （形状衝突）" value={config.gpgpuShapeCollisionEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuShapeCollisionEnabled', v)} />
      {config.gpgpuShapeCollisionEnabled && (
        <>
          <Slider label="Restitution" value={config.gpgpuShapeCollisionRestitution} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuShapeCollisionRestitution', v)} />
          <Slider label="Friction" value={config.gpgpuShapeCollisionFriction} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuShapeCollisionFriction', v)} />
          <Slider label="Projection" value={config.gpgpuShapeCollisionProjection} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuShapeCollisionProjection', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            形状定義は gpgpuShapeCollisionData のJSON（プリセット経由）で与えます。形状を持つ粒子同士だけが接触し、点粒子とは接触しません。WebGPU経路では WebGL へ振り分けられます。
          </div>
        </>
      )}
    </div>

    {/* Crowd Steering (Phase 20 stage 2): lib/steering.ts GPU wiring */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.gpgpuForcesCore.steerSeekLabel')} value={config.gpgpuSteerSeekEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSteerSeekEnabled', v)} />
      {config.gpgpuSteerSeekEnabled && (
        <>
          <Toggle
            label={t('global.gpgpuForcesCore.steerMode')}
            value={config.gpgpuSteerSeekMode}
            options={[{ label: 'Seek', val: 'seek' as const }, { label: 'Arrive', val: 'arrive' as const }, { label: 'Path', val: 'path' as const }, { label: 'State', val: 'state' as const }]}
            onChange={(v) => updateConfig('gpgpuSteerSeekMode', v)}
          />
          <Slider label={t('global.gpgpuForcesCore.steerStrength')} value={config.gpgpuSteerSeekStrength} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuSteerSeekStrength', v)} />
          <Slider label={t('global.gpgpuForcesCore.steerMaxSpeed')} value={config.gpgpuSteerSeekMaxSpeed} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuSteerSeekMaxSpeed', v)} />
          <Slider label={t('global.gpgpuForcesCore.steerMaxForce')} value={config.gpgpuSteerSeekMaxForce} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuSteerSeekMaxForce', v)} />
          <Slider label={t('global.gpgpuForcesCore.steerTargetX')} value={config.gpgpuSteerSeekTargetX} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekTargetX', v)} />
          <Slider label={t('global.gpgpuForcesCore.steerTargetY')} value={config.gpgpuSteerSeekTargetY} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekTargetY', v)} />
          <Slider label={t('global.gpgpuForcesCore.steerTargetZ')} value={config.gpgpuSteerSeekTargetZ} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekTargetZ', v)} />
          {(config.gpgpuSteerSeekMode === 'arrive' || config.gpgpuSteerSeekMode === 'state') && (
            <Slider label={t('global.gpgpuForcesCore.slowingRadius')} value={config.gpgpuSteerSeekSlowingRadius} min={0} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekSlowingRadius', v)} />
          )}
          {config.gpgpuSteerSeekMode === 'state' && (
            <>
              <Slider label={t('global.gpgpuForcesCore.target1X')} value={config.gpgpuSteerSeekTarget1X} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekTarget1X', v)} />
              <Slider label={t('global.gpgpuForcesCore.target1Y')} value={config.gpgpuSteerSeekTarget1Y} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekTarget1Y', v)} />
              <Slider label={t('global.gpgpuForcesCore.target1Z')} value={config.gpgpuSteerSeekTarget1Z} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekTarget1Z', v)} />
              <Slider label={t('global.gpgpuForcesCore.stateSlot')} value={config.gpgpuSteerSeekStateSlot} min={0} max={3} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekStateSlot', Math.round(v))} />
              <Slider label={t('global.gpgpuForcesCore.stateThreshold')} value={config.gpgpuSteerSeekStateThreshold} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuSteerSeekStateThreshold', v)} />
            </>
          )}
          {config.gpgpuSteerSeekMode === 'path' && (
            <>
              <Slider label={t('global.gpgpuForcesCore.pathLookAhead')} value={config.gpgpuSteerSeekPathLookAhead} min={0} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekPathLookAhead', v)} />
              <Slider label={t('global.gpgpuForcesCore.pathRadius')} value={config.gpgpuSteerSeekPathRadius} min={0} max={100} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekPathRadius', v)} />
              <Slider label={t('global.gpgpuForcesCore.pathSlot')} value={config.gpgpuSteerSeekPathSlot} min={-1} max={3} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekPathSlot', Math.round(v))} />
              <PathAssetSection config={config} updateConfig={updateConfig} />
            </>
          )}
          <Toggle label={t('global.gpgpuForcesCore.crowdLabel')} value={config.gpgpuCrowdEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuCrowdEnabled', v)} />
          {config.gpgpuCrowdEnabled && (
            <>
              <Slider label={t('global.gpgpuForcesCore.crowdAvoidRange')} value={config.gpgpuCrowdAvoidRange} min={0} max={200} step={1} onChange={(v) => updateConfig('gpgpuCrowdAvoidRange', v)} />
              <Slider label={t('global.gpgpuForcesCore.crowdAvoidHysteresis')} value={config.gpgpuCrowdAvoidHysteresis} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuCrowdAvoidHysteresis', v)} />
              <Slider label={t('global.gpgpuForcesCore.crowdIdleSpeed')} value={config.gpgpuCrowdIdleSpeed} min={0} max={2} step={0.01} onChange={(v) => updateConfig('gpgpuCrowdIdleSpeed', v)} />
              <Slider label={t('global.gpgpuForcesCore.crowdIdleSpeedOut')} value={config.gpgpuCrowdIdleSpeedOut} min={0} max={2} step={0.01} onChange={(v) => updateConfig('gpgpuCrowdIdleSpeedOut', v)} />
              <Slider label={t('global.gpgpuForcesCore.crowdIdleRadius')} value={config.gpgpuCrowdIdleRadius} min={0} max={200} step={1} onChange={(v) => updateConfig('gpgpuCrowdIdleRadius', v)} />
              <Slider label={t('global.gpgpuForcesCore.crowdIdleDamping')} value={config.gpgpuCrowdIdleDamping} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuCrowdIdleDamping', v)} />
              <Toggle label="Crowd Multi Obstacle （複数障害物・メッシュSDFも回避）" value={config.gpgpuCrowdMultiObstacleEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuCrowdMultiObstacleEnabled', v)} />
              <Toggle label="Crowd ORCA （相互回避）" value={config.gpgpuCrowdOrcaEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuCrowdOrcaEnabled', v)} />
              {config.gpgpuCrowdOrcaEnabled && (
                <>
                  <Slider label="Crowd ORCA Horizon （時間ホライズン・秒）" value={config.gpgpuCrowdOrcaTimeHorizon} min={0.1} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuCrowdOrcaTimeHorizon', v)} />
                  <Slider label="Crowd ORCA Radius （半径・0で粒子サイズから）" value={config.gpgpuCrowdOrcaRadius} min={0} max={50} step={0.1} onChange={(v) => updateConfig('gpgpuCrowdOrcaRadius', v)} />
                </>
              )}
              {config.gpgpuSteerSeekMode === 'path' && (
                <>
                  <Slider label={t('global.gpgpuForcesCore.crowdLaneCount')} value={config.gpgpuCrowdLaneCount} min={1} max={4} step={1} onChange={(v) => updateConfig('gpgpuCrowdLaneCount', Math.round(v))} />
                  <Slider label={t('global.gpgpuForcesCore.crowdLaneWidth')} value={config.gpgpuCrowdLaneWidth} min={0} max={100} step={1} onChange={(v) => updateConfig('gpgpuCrowdLaneWidth', v)} />
                  <Slider label={t('global.gpgpuForcesCore.crowdLaneOffset')} value={config.gpgpuCrowdLaneOffset} min={-100} max={100} step={1} onChange={(v) => updateConfig('gpgpuCrowdLaneOffset', v)} />
                  <Slider label={t('global.gpgpuForcesCore.crowdLaneLateralGain')} value={config.gpgpuCrowdLaneLateralGain} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuCrowdLaneLateralGain', v)} />
                  <Slider label={t('global.gpgpuForcesCore.crowdLaneLookAheadScale')} value={config.gpgpuCrowdLaneLookAheadScale} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuCrowdLaneLookAheadScale', v)} />
                </>
              )}
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpuForcesCore.crowdNote')}
              </div>
            </>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.steerNote')}
          </div>
        </>
      )}
    </div>

    {/* Vortex */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Vortex Field" value={config.gpgpuVortexEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVortexEnabled', v)} />
      {config.gpgpuVortexEnabled && (
        <>
          <Slider label="Strength" value={config.gpgpuVortexStrength} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuVortexStrength', v)} />
          <Slider label="Axis Tilt (rad)" value={config.gpgpuVortexTilt} min={-Math.PI} max={Math.PI} step={0.05} onChange={(v) => updateConfig('gpgpuVortexTilt', v)} />
        </>
      )}
    </div>

    {/* Wind */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Wind Force" value={config.gpgpuWindEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuWindEnabled', v)} />
      {config.gpgpuWindEnabled && (
        <>
          <Slider label="Strength" value={config.gpgpuWindStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuWindStrength', v)} />
          <Slider label="Direction X" value={config.gpgpuWindX} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuWindX', v)} />
          <Slider label="Direction Y" value={config.gpgpuWindY} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuWindY', v)} />
          <Slider label="Direction Z" value={config.gpgpuWindZ} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuWindZ', v)} />
          <Slider label="Gustiness" value={config.gpgpuWindGust} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuWindGust', v)} />
        </>
      )}
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesCore.windVolumeHeading')}</div>
      <Toggle label="Wind Volume" value={config.gpgpuWindVolumeEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuWindVolumeEnabled', v)} />
      {config.gpgpuWindVolumeEnabled && (
        <>
          <Slider label="Center X" value={config.gpgpuWindVolumeX} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuWindVolumeX', v)} />
          <Slider label="Center Y" value={config.gpgpuWindVolumeY} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuWindVolumeY', v)} />
          <Slider label="Center Z" value={config.gpgpuWindVolumeZ} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuWindVolumeZ', v)} />
          <Slider label="Radius" value={config.gpgpuWindVolumeRadius} min={1} max={400} step={1} onChange={(v) => updateConfig('gpgpuWindVolumeRadius', v)} />
          <Slider label="Volume Strength" value={config.gpgpuWindVolumeStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuWindVolumeStrength', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.windVolumeNote')}
          </div>
        </>
      )}
      {(config.gpgpuWindEnabled || config.gpgpuWindVolumeEnabled) && (
        <AttrSelect label={t('global.gpgpuForcesCore.windMassSlot')} value={String(config.gpgpuWindMassSlot)} options={windMassSlotOptions} onChange={(v) => updateConfig('gpgpuWindMassSlot', Number(v))} />
      )}
    </div>

    {/* Path follow for the main pool (PATH-FOLLOW) */}
    <PathFollowSection config={config} updateConfig={updateConfig} />

    {/* Field instances + layers (Grammar 2.0 stage 2, B1) */}
    <FieldInstancesSection config={config} updateConfig={updateConfig} />

    {/* Speed / relative drag / spin (Grammar 2.0 stage 2, B3) */}
    <SpeedDragSpinSection config={config} updateConfig={updateConfig} />

    {/* Gravity Well */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Gravity Well" value={config.gpgpuWellEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuWellEnabled', v)} />
      {config.gpgpuWellEnabled && (
        <>
          <Slider label="Strength" value={config.gpgpuWellStrength} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuWellStrength', v)} />
          <Slider label="Softening" value={config.gpgpuWellSoftening} min={1} max={100} step={1} onChange={(v) => updateConfig('gpgpuWellSoftening', v)} />
          <Slider label="Orbit (tangential)" value={config.gpgpuWellOrbit} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuWellOrbit', v)} />
          <Slider label={t('global.gpgpuForcesCore.wellCount')} value={config.gpgpuWellCount} min={1} max={4} step={1} onChange={(v) => updateConfig('gpgpuWellCount', Math.round(v))} />
          {config.gpgpuWellCount > 1 && (
            <>
              <Slider label={t('global.gpgpuForcesCore.wellSpread')} value={config.gpgpuWellSpread} min={10} max={300} step={5} onChange={(v) => updateConfig('gpgpuWellSpread', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpuForcesCore.wellNote')}
              </div>
            </>
          )}
        </>
      )}
    </div>

    {/* Elastic Spring */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Elastic Spring" value={config.gpgpuElasticEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuElasticEnabled', v)} />
      {config.gpgpuElasticEnabled && (
        <Slider label="Strength" value={config.gpgpuElasticStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuElasticStrength', v)} />
      )}
    </div>

    {/* Magnetic / Lorentz */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Magnetic Field" value={config.gpgpuMagneticEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMagneticEnabled', v)} />
      {config.gpgpuMagneticEnabled && (
        <>
          <Slider label="Strength" value={config.gpgpuMagneticStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuMagneticStrength', v)} />
          <Slider label="Field X" value={config.gpgpuMagneticBX} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMagneticBX', v)} />
          <Slider label="Field Y" value={config.gpgpuMagneticBY} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMagneticBY', v)} />
          <Slider label="Field Z" value={config.gpgpuMagneticBZ} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMagneticBZ', v)} />
        </>
      )}
    </div>

    {/* SPH Fluid */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="SPH Fluid" value={config.gpgpuSphEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSphEnabled', v)} />
      {config.gpgpuSphEnabled && (
        <>
          <Slider label="Pressure" value={config.gpgpuSphPressure} min={0} max={20} step={0.1} onChange={(v) => updateConfig('gpgpuSphPressure', v)} />
          <Slider label="Viscosity" value={config.gpgpuSphViscosity} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuSphViscosity', v)} />
          <Slider label="Interaction Radius" value={config.gpgpuSphRadius} min={5} max={200} step={5} onChange={(v) => updateConfig('gpgpuSphRadius', v)} />
          <Slider label="Rest Density" value={config.gpgpuSphRestDensity} min={0.1} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuSphRestDensity', v)} />
          <Slider label={t('global.gpgpuForcesCore.sphSurfaceTension')} value={config.gpgpuSphSurfaceTension} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuSphSurfaceTension', v)} />
          <Slider label={t('global.gpgpuForcesCore.sphSurfaceSelectivity')} value={config.gpgpuSphSurfaceSelectivity} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSphSurfaceSelectivity', v)} />
          <Slider label={t('global.gpgpuForcesCore.sphSurfaceTensionAkinci')} value={config.gpgpuSphSurfaceTensionAkinci} min={0} max={config.gpgpuSphSurfaceTensionAkinciMode === 'sigma' ? 2 : 5} step={config.gpgpuSphSurfaceTensionAkinciMode === 'sigma' ? 0.01 : 0.05} onChange={(v) => updateConfig('gpgpuSphSurfaceTensionAkinci', v)} />
          <Toggle label="Akinci Coefficient Mode （係数の意味）" value={config.gpgpuSphSurfaceTensionAkinciMode} options={[{ label: 'Coefficient', val: 'coefficient' as const }, { label: 'σ (calibrated)', val: 'sigma' as const }]} onChange={(v) => updateConfig('gpgpuSphSurfaceTensionAkinciMode', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.sphSelectivityNote')}
          </div>
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.sphAkinciNote')}
          </div>
          {config.gpgpuSphSurfaceTensionAkinciMode === 'sigma' && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              σ モードでは上の値は静的な表面張力 σ として読み、較正表（双子の液滴実測）で係数へ変換します。約束するのは静的 σ のみです。
            </div>
          )}
        </>
      )}
    </div>

    {/* Sheeter (surface force family) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="text-[11px] font-medium text-white/80">Sheeter （表面の膜化フォース）</div>
      <Slider label="Sheeter Strength" value={config.gpgpuSheeterStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuSheeterStrength', v)} />
      {config.gpgpuSheeterStrength > 0 && (
        <>
          <Slider label="Surface Threshold （表面閾値）" value={config.gpgpuSheeterSurfaceThreshold} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSheeterSurfaceThreshold', v)} />
          <Slider label="Range （走査半径）" value={config.gpgpuSheeterRange} min={5} max={200} step={5} onChange={(v) => updateConfig('gpgpuSheeterRange', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            表面張力による収縮に抗する専用フォースです。近傍密度が不足している粒子（＝表面）を法線の外向きと面内の広がりで押し、薄い膜を促します。0 の間は従来と完全一致します。
          </div>
        </>
      )}
    </div>

    {/* Grains (Phase AQ): DEM-style grain contact / friction */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.gpgpuForcesCore.grainsLabel')} value={config.gpgpuGrainsEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGrainsEnabled', v)} />
      {config.gpgpuGrainsEnabled && (
        <>
          <Slider label={t('global.gpgpuForcesCore.grainSize')} value={config.gpgpuGrainsSize} min={1} max={60} step={0.5} onChange={(v) => updateConfig('gpgpuGrainsSize', v)} />
          <Slider label={t('global.gpgpuForcesCore.grainsStiffness')} value={config.gpgpuGrainsStiffness} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuGrainsStiffness', v)} />
          <Slider label={t('global.gpgpuForcesCore.grainsFriction')} value={config.gpgpuGrainsFriction} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsFriction', v)} />
          <Slider label={t('global.gpgpuForcesCore.grainsReposeAngle')} value={config.gpgpuGrainsReposeAngle} min={0} max={90} step={0.5} onChange={(v) => updateConfig('gpgpuGrainsReposeAngle', v)} />
          <Slider label={t('global.gpgpuForcesCore.grainsCohesion')} value={config.gpgpuGrainsCohesion} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsCohesion', v)} />
          <Slider label={t('global.gpgpuForcesCore.grainsRestitution')} value={config.gpgpuGrainsRestitution} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsRestitution', v)} />
          <Slider label={t('global.gpgpuForcesCore.grainsRestDamping')} value={config.gpgpuGrainsRestDamping} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsRestDamping', v)} />
          <Toggle label={t('global.gpgpuForcesCore.pileSolverLabel')} value={config.gpgpuGrainsPileEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGrainsPileEnabled', v)} />
          {config.gpgpuGrainsPileEnabled && (
            <>
              <Slider label={t('global.gpgpuForcesCore.pileIterations')} value={config.gpgpuGrainsIterations} min={1} max={6} step={1} onChange={(v) => updateConfig('gpgpuGrainsIterations', v)} />
              <Slider label={t('global.gpgpuForcesCore.pileSupportScale')} value={config.gpgpuGrainsSupportScale} min={1} max={3} step={0.1} onChange={(v) => updateConfig('gpgpuGrainsSupportScale', v)} />
              <Slider label={t('global.gpgpuForcesCore.pileRestDensityFactor')} value={config.gpgpuGrainsRestDensityFactor} min={0.8} max={1.4} step={0.01} onChange={(v) => updateConfig('gpgpuGrainsRestDensityFactor', v)} />
              <Slider label={t('global.gpgpuForcesCore.pileXsphStrength')} value={config.gpgpuGrainsXsphStrength} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsXsphStrength', v)} />
              <Slider label={t('global.gpgpuForcesCore.pileVelocityBlend')} value={config.gpgpuGrainsVelocityBlend} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsVelocityBlend', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpuForcesCore.pileNote')}
              </div>
            </>
          )}
          <Toggle label="PBF Density （密度拘束・XPBD系）" value={config.gpgpuPbfDensityEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPbfDensityEnabled', v)} />
          {config.gpgpuPbfDensityEnabled && (
            <Slider label="PBF Compliance （コンプライアンス α）" value={config.gpgpuPbfDensityCompliance} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPbfDensityCompliance', v)} />
          )}
          <Toggle label={t('global.gpgpuForcesCore.demEngineLabel')} value={config.gpgpuGrainsDemEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGrainsDemEnabled', v)} />
          {config.gpgpuGrainsDemEnabled && (
            <>
              <Slider label={t('global.gpgpuForcesCore.demSubsteps')} value={config.gpgpuGrainsDemSubsteps} min={8} max={128} step={1} onChange={(v) => updateConfig('gpgpuGrainsDemSubsteps', v)} />
              <Slider label={t('global.gpgpuForcesCore.demStiffness')} value={config.gpgpuGrainsDemStiffness} min={0.05} max={20} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsDemStiffness', v)} />
              <Slider label={t('global.gpgpuForcesCore.demTangentialRatio')} value={config.gpgpuGrainsDemTangentialRatio} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsDemTangentialRatio', v)} />
              <Slider label={t('global.gpgpuForcesCore.demRollingFriction')} value={config.gpgpuGrainsDemRollingFriction} min={0} max={4} step={0.01} onChange={(v) => updateConfig('gpgpuGrainsDemRollingFriction', v)} />
              <Slider label={t('global.gpgpuForcesCore.demClumpOffset')} value={config.gpgpuGrainsDemClump} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuGrainsDemClump', v)} />
              <Slider label={t('global.gpgpuForcesCore.demClumpShape')} value={config.gpgpuGrainsDemClumpShape} min={0} max={2} step={1} onChange={(v) => updateConfig('gpgpuGrainsDemClumpShape', v)} />
              <Slider label={t('global.gpgpuForcesCore.demLocalDamping')} value={config.gpgpuGrainsDemLocalDamping} min={0} max={0.9} step={0.01} onChange={(v) => updateConfig('gpgpuGrainsDemLocalDamping', v)} />
              <Slider label={t('global.gpgpuForcesCore.demHistorySlots')} value={config.gpgpuGrainsDemHistorySlots} min={4} max={16} step={1} onChange={(v) => updateConfig('gpgpuGrainsDemHistorySlots', v)} />
              <Toggle label={t('global.gpgpuForcesCore.demAutoQuality')} value={config.gpgpuGrainsDemAutoQuality} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGrainsDemAutoQuality', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpuForcesCore.demNote')}
              </div>
            </>
          )}
        </>
      )}
    </div>

    {/* Pyro (Phase AS): particle-side temperature / buoyancy */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.gpgpuForcesCore.pyroLabel')} value={config.gpgpuPyroEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPyroEnabled', v)} />
      {config.gpgpuPyroEnabled && (
        <>
          <Slider label={t('global.gpgpuForcesCore.pyroTemperature')} value={config.gpgpuPyroTemperature} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuPyroTemperature', v)} />
          <Slider label={t('global.gpgpuForcesCore.pyroBuoyancy')} value={config.gpgpuPyroBuoyancy} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuPyroBuoyancy', v)} />
          <Slider label={t('global.gpgpuForcesCore.pyroCooling')} value={config.gpgpuPyroCooling} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuPyroCooling', v)} />
          <Slider label={t('global.gpgpuForcesCore.pyroDisturbance')} value={config.gpgpuPyroDisturbance} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuPyroDisturbance', v)} />
          <Slider label={t('global.gpgpuForcesCore.pyroDisturbanceHeat')} value={config.gpgpuPyroDisturbanceHeat} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuPyroDisturbanceHeat', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.pyroNote')}
          </div>
        </>
      )}
    </div>

    {/* Pyro Grid (Phase CA/CB): atlas grid solver — density /
        temperature / pressure projection on a real 3D grid, fog
        feed, particle coupling, vorticity, combustion. */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.gpgpuForcesCore.pyroGridLabel')} value={config.gpgpuPyroGridEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPyroGridEnabled', v)} />
      {config.gpgpuPyroGridEnabled && (
        <>
          <Toggle
            label={t('global.gpgpuForcesCore.pyroGridResolution')}
            value={config.gpgpuPyroGridResolution}
            options={[{ label: 'Auto', val: 0 }, { label: '32³', val: 32 }, { label: '48³', val: 48 }, { label: '64³', val: 64 }, { label: '96³', val: 96 }]}
            onChange={(v) => updateConfig('gpgpuPyroGridResolution', v)}
          />
          <Slider label={t('global.gpgpuForcesCore.pyroJacobiIterations')} value={config.gpgpuPyroGridJacobiIterations} min={0} max={32} step={1} onChange={(v) => updateConfig('gpgpuPyroGridJacobiIterations', v)} />
          <Slider label={t('global.gpgpuForcesCore.pyroGridBlend')} value={config.gpgpuPyroGridBlend} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPyroGridBlend', v)} />
          <Slider label={t('global.gpgpuForcesCore.pyroGridTransfer')} value={config.gpgpuPyroGridTransfer} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPyroGridTransfer', v)} />
          <Slider label={t('global.gpgpuForcesCore.pyroVorticity')} value={config.gpgpuPyroVorticityEpsilon} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuPyroVorticityEpsilon', v)} />
          <Slider label={t('global.gpgpuForcesCore.pyroFuelRate')} value={config.gpgpuPyroFuelRate} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuPyroFuelRate', v)} />
          <Slider label={t('global.gpgpuForcesCore.pyroRadiativeCooling')} value={config.gpgpuPyroRadiativeCooling} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuPyroRadiativeCooling', v)} />
          <Toggle label={t('global.gpgpuForcesCore.pyroSpecies')} value={config.gpgpuPyroSpeciesEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPyroSpeciesEnabled', v)} />
          <Toggle label={t('global.gpgpuForcesCore.pyroUprez')} value={config.gpgpuPyroUprezEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPyroUprezEnabled', v)} />
          {config.gpgpuPyroUprezEnabled && (
            <>
              <Slider label={t('global.gpgpuForcesCore.pyroUprezStrength')} value={config.gpgpuPyroUprezStrength} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPyroUprezStrength', v)} />
              <Slider label={t('global.gpgpuForcesCore.pyroUprezSeed')} value={config.gpgpuPyroUprezSeed} min={0} max={1023} step={1} onChange={(v) => updateConfig('gpgpuPyroUprezSeed', v)} />
            </>
          )}
          <PyroSourcesRow config={config} updateConfig={updateConfig} />
          <Toggle
            label={t('global.gpgpuForcesCore.pyroVolumeRender')}
            value={config.gpgpuPyroVolumeRender}
            options={[{ label: t('global.gpgpuForcesCore.pyroVolumeFog'), val: 'fog' }, { label: 'Raymarch', val: 'raymarch' }]}
            onChange={(v) => updateConfig('gpgpuPyroVolumeRender', v)}
          />
          {config.gpgpuPyroVolumeRender === 'raymarch' && (
            <>
              <Slider label={t('global.gpgpuForcesCore.pyroVolumeSteps')} value={config.gpgpuPyroVolumeSteps} min={0} max={64} step={1} onChange={(v) => updateConfig('gpgpuPyroVolumeSteps', v)} />
              <Slider label={t('global.gpgpuForcesCore.pyroVolumeDensity')} value={config.gpgpuPyroVolumeDensity} min={0} max={8} step={0.05} onChange={(v) => updateConfig('gpgpuPyroVolumeDensity', v)} />
              <Slider label={t('global.gpgpuForcesCore.pyroVolumeShadowSteps')} value={config.gpgpuPyroVolumeShadowSteps} min={0} max={8} step={1} onChange={(v) => updateConfig('gpgpuPyroVolumeShadowSteps', v)} />
              <Slider label={t('global.gpgpuForcesCore.pyroVolumeMultiScatter')} value={config.gpgpuPyroVolumeMultiScatter} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuPyroVolumeMultiScatter', v)} />
              <Slider label={t('global.gpgpuForcesCore.pyroVolumePhaseG')} value={config.gpgpuPyroVolumePhaseG} min={-0.9} max={0.9} step={0.05} onChange={(v) => updateConfig('gpgpuPyroVolumePhaseG', v)} />
            </>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpuForcesCore.pyroGridNote')}
          </div>
        </>
      )}
    </div>

    {/* Vector Field */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Vector Field" value={config.gpgpuVFieldEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVFieldEnabled', v)} />
      {config.gpgpuVFieldEnabled && (
        <>
          <Toggle
            label="Field Type"
            value={config.gpgpuVFieldType}
            options={[{ label: 'Dipole', val: 'dipole' }, { label: 'Saddle', val: 'saddle' }, { label: 'Spiral', val: 'spiral' }, { label: 'Source', val: 'source' }, { label: 'ABC Flow', val: 'abc' }, { label: 'Double Gyre', val: 'gyre' }, { label: 'Worley', val: 'worley' }]}
            onChange={(v) => updateConfig('gpgpuVFieldType', v)}
          />
          <Slider label="Strength" value={config.gpgpuVFieldStrength} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuVFieldStrength', v)} />
          <Slider label="Scale" value={config.gpgpuVFieldScale} min={0.001} max={0.05} step={0.001} onChange={(v) => updateConfig('gpgpuVFieldScale', v)} />
        </>
      )}
    </div>

    {/* Spring */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Spring (to Spawn)" value={config.gpgpuSpringEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpringEnabled', v)} />
      {config.gpgpuSpringEnabled && (
        <Slider label="Strength" value={config.gpgpuSpringStrength} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuSpringStrength', v)} />
      )}
    </div>
  </>
  );
};

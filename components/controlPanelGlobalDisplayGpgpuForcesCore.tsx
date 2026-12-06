import React from 'react';

import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import { PyroSourcesRow } from './controlPanelPyroSourcesRow';
import { CurveAssetsRow } from './controlPanelCurveAssetsRow';
import { StrokePresetRow } from './controlPanelStrokePresetRow';

import { Slider, Toggle } from './controlPanelParts';
import { getTexSize } from './useGpgpuRuntime';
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
  const updatePoint = (index: number, patch: Partial<FreeCurvePoint>) => {
    const next = points.map((point, i) => (i === index ? { ...point, ...patch } : point));
    onChange(normalizeFreeCurvePoints(flattenFreeCurvePoints(next)));
  };
  const presets: { label: string; points: FreeCurvePoint[] }[] = [
    { label: 'Flat（恒等）', points: [{ t: 0, v: 1 }, { t: 1, v: 1 }] },
    { label: 'Ramp（上昇）', points: [{ t: 0, v: 0 }, { t: 1, v: 1 }] },
    { label: 'Pulse（山）', points: [{ t: 0, v: 0 }, { t: 0.5, v: 1 }, { t: 1, v: 0 }] },
    { label: 'Gate（開閉）', points: [{ t: 0, v: 1 }, { t: 0.4, v: 1 }, { t: 0.5, v: 0 }, { t: 0.9, v: 0 }, { t: 1, v: 1 }] },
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
          <Slider label={`点 ${index + 1} 位置 t`} value={point.t} min={0} max={1} step={0.01} onChange={(v) => updatePoint(index, { t: v })} />
          <Slider label={`点 ${index + 1} 値`} value={point.v} min={0} max={4} step={0.05} onChange={(v) => updatePoint(index, { v })} />
          {points.length > FREE_CURVE_MIN_POINTS && (
            <button
              onClick={() => onChange(points.filter((_, i) => i !== index))}
              className="pb-1 text-white/35 hover:text-white/80 text-[10px] uppercase tracking-widest"
            >
              削除
            </button>
          )}
        </div>
      ))}
      {points.length < FREE_CURVE_MAX_POINTS && (
        <button
          onClick={() => onChange(normalizeFreeCurvePoints(flattenFreeCurvePoints([...points, { t: 0.5, v: 1 }])))}
          className="w-full py-1.5 rounded border border-dashed border-white/20 text-white/60 text-[10px] hover:bg-white/5"
        >
          ＋ 制御点を追加（最大 {FREE_CURVE_MAX_POINTS} 点）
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
};

/**
 * Group relations section (unit BLACKBOX-RELATIONS):
 * declared relations between named groups, stored in the
 * gpgpuGroupRelations key. The declarations resolve
 * through lib/gpgpuGroupRelations.ts toward the houses
 * that own each kind (predation / crowd behaviour); the
 * physics stays in those houses.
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
                <span className="text-white/50"> — {GROUP_RELATION_LABELS[relation.kind]}（解決先: {relation.house === 'predation' ? '捕食の家' : relation.house === 'crowd' ? '群集行動の家' : 'なし（宣言のみ）'}{relation.house === 'crowd' && relation.fromState && relation.toState ? `、状態 ${relation.fromState} → ${relation.toState}` : ''}）</span>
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
            関係は宣言と解決の口だけを持ち、物理は各家（捕食・群集行動）に残ります（設定キー gpgpuGroupRelations）。
          </p>
        </div>
      )}
    </div>
  );
};

const AttrSection: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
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
    { label: `Slot 1（${names[0]}）`, val: '0' },
    { label: `Slot 2（${names[1]}）`, val: '1' },
    { label: `Slot 3（${names[2]}）`, val: '2' },
    { label: `Slot 4（${names[3]}）`, val: '3' },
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
      setGroupNote('グループの保存容量上限を超えるため保存できませんでした。');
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
      setGroupNote('属性ベイクがまだ無いため凍結できません（属性を使う設定で一度再生してください）。');
      return;
    }
    const next = freezeGpgpuGroup(groupDefs, id, bake.data, bake.data.length / 4);
    if (!next) {
      setGroupNote('このグループは凍結できませんでした。');
      return;
    }
    saveGroupDefs(next);
  };
  const createCompositeGroup = () => {
    if (!groupPickA || !groupPickB || groupPickA === groupPickB) {
      setGroupNote('合成には異なる2つのグループを選んでください。');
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
    if (def.source.kind === 'predicate') return '述語（ライブ）';
    if (def.source.kind === 'snapshot') return '凍結（スナップショット）';
    return def.source.op === 'union' ? '合成（和集合）' : '合成（積集合）';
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
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Attributes — 名前付き属性とグループ（Phase AK）</div>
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
        属性は粒子ごとの数値（0..1）で、生成時に固定されます。Data 源は Play タブで登録した属性点群の同名列（名前が一致しない場合は 0）を使います。属性点群: {cloud ? `登録済み（${cloud.table.rows.length} 行）` : '未登録（Play タブ → Data Source）'}。
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        式（Phase BI）は生成時のベイクで一度だけ計算され、結果が属性値になります（毎フレームは変わりません）。使える変数はスロット名（例: a * b、先のスロットは計算結果・後のスロットは生成値）と x（そのスロット自身の生成値）で、結果は 0..1 に収められます。不正な式は生成値のままになります。空欄は演算なしです。
      </div>
      <Toggle label="Dynamic Re-eval（属性の動的再評価 — 段階2）" value={config.gpgpuAttrDynEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAttrDynEnabled', v)} />
      {(config.gpgpuAttrDynEnabled || config.gpgpuAttrFeedbackEnabled) && (
        <Slider label="Re-eval Interval（再評価の間隔・フレーム）" value={config.gpgpuAttrDynInterval} min={1} max={60} step={1} onChange={(v) => updateConfig('gpgpuAttrDynInterval', Math.round(v))} />
      )}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        段階2（Phase BO）: ON では上記の式が間隔ごとのフレームで再評価され、変数 t（シミュレーション時刻・秒）も使えます。再評価の結果は下の駆動とグループ判定にそのまま流れます。OFF では従来のベイクと完全同一です。CPU フォールバックでは属性自体が無いため使えません。
      </div>
      <Toggle label="Attribute Feedback（属性フィードバック — Phase BV）" value={config.gpgpuAttrFeedbackEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAttrFeedbackEnabled', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        フィードバック（Phase BV）: ON では式の予約変数 p で自スロットの前回の評価値を参照でき、p * 0.9 + drive * 0.1 のような蓄積・減衰が書けます。p の初期値はベイク値で、状態は再評価の実行回数だけ進みます（間隔を指定してもフレーム実数では進みません）。p を使わない式では従来の再評価／ベイクと同一です。WebGPU 経路では駆動・グループ判定側の消費はベイクのままです。
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        sim量（Phase 18 段階1）: ベイク式・再評価式・チェーン式では予約変数 vel（粒子の速さ、そのままの単位）／age（年齢を Age Max で割った 0..1）／rad（原点からの距離を Bounce Radius で割った 0..1）が使えます。ベイクでは初期状態の値、再評価とチェーンでは前フレーム終了時点の状態を読みます。vel／age／rad という名前のスロットは変数として使えなくなります（sim量が優先）。
      </div>
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Extended Slots — 拡張属性スロット5〜8（Phase 18 段階1）</div>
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
        拡張スロットは第2の属性テクスチャにベイクされ、再評価／フィードバック／チェーンの式から名前で読み取り専用の入力として参照できます（結果はスロット1〜4側へ流れて駆動に届きます）。式がどこからも参照していない間はテクスチャ自体が作られません。駆動のスロット選択（下の Size 等）は従来どおりスロット1〜4のみです。ベイク式では全8スロット名が使えます（スロット1〜4は確定値、5〜8は順に計算結果）。
      </div>
      <Toggle label="Attribute Chain（属性チェーン — 第2段の式、Phase 18 段階1）" value={config.gpgpuAttrChainEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAttrChainEnabled', v)} />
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
        チェーン: ON では段階1の出力（再評価／フィードバックの結果、無ければベイク）に対してもう一段の式を適用し、その結果が下の駆動とグループ判定に流れます。x は段階1の値、スロット名は順に計算結果、拡張スロット名・sim量・t も使えます。再評価と同じ間隔で実行されます。OFF または全て空欄なら段階1の出力そのままで、従来と完全同一です。
      </div>
      <AttrSelect label="Attr → Size（サイズ駆動）" value={String(config.gpgpuAttrSizeSlot)} options={slotOptions} onChange={(v) => updateConfig('gpgpuAttrSizeSlot', Number(v))} />
      {config.gpgpuAttrSizeSlot >= 0 && (
        <Slider label="Size Amount（サイズ駆動の量）" value={config.gpgpuAttrSizeAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuAttrSizeAmount', v)} />
      )}
      <AttrSelect label="Attr → Brightness（明るさ駆動）" value={String(config.gpgpuAttrBrightSlot)} options={slotOptions} onChange={(v) => updateConfig('gpgpuAttrBrightSlot', Number(v))} />
      {config.gpgpuAttrBrightSlot >= 0 && (
        <Slider label="Brightness Amount（明るさ駆動の量）" value={config.gpgpuAttrBrightAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuAttrBrightAmount', v)} />
      )}
      <Toggle label="Attr → Color（色駆動 — Phase CL）" value={config.gpgpuAttrColorEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuAttrColorEnabled', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        色駆動（Phase CL）: スロット名が colorR／colorG／colorB の3列（Data 源）を、正規化しない raw 値のまま点の色として掛けます。3名のうち1つでもスロットに割り当てられていない場合は無効扱いになります。色で3スロットを使うため、サイズ・明るさ・フォース・グループに使えるのは残り1スロットです。ポイントキャッシュの色列はフレームごとに保持されるので、再生に合わせて色も動きます。
      </div>
      <AttrSelect label="Attr → Force（フォース駆動）" value={String(config.gpgpuAttrForceSlot)} options={slotOptions} onChange={(v) => updateConfig('gpgpuAttrForceSlot', Number(v))} />
      {config.gpgpuAttrForceSlot >= 0 && (
        <Slider label="Force Amount（フォース駆動の量）" value={config.gpgpuAttrForceAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuAttrForceAmount', v)} />
      )}
      <Toggle label="Attribute Group（属性グループ — Phase AK）" value={config.gpgpuGroupEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGroupEnabled', v)} />
      {config.gpgpuGroupEnabled && (
        <>
          <AttrSelect label="Group Slot（条件に使う属性）" value={String(config.gpgpuGroupSlot)} options={groupSlotOptions} onChange={(v) => updateConfig('gpgpuGroupSlot', Number(v))} />
          <AttrSelect
            label="Group Mode（条件の型）"
            value={config.gpgpuGroupMode}
            options={[
              { label: 'Below（上限以下）', val: 'below' },
              { label: 'Above（下限以上）', val: 'above' },
              { label: 'Band（区間内）', val: 'band' },
            ]}
            onChange={(v) => updateConfig('gpgpuGroupMode', v as typeof config.gpgpuGroupMode)}
          />
          <Slider label="Group Low（下限）" value={config.gpgpuGroupLow} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuGroupLow', v)} />
          <Slider label="Group High（上限）" value={config.gpgpuGroupHigh} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuGroupHigh', v)} />
          <Toggle label="Group Invert（条件の反転）" value={config.gpgpuGroupInvert} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGroupInvert', v)} />
        </>
      )}
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Named Groups — 名前付きグループ（Phase CV）</div>
      <AttrSelect
        label="Gate Group（ゲートに使うグループ）"
        value={config.gpgpuGroupRef || ''}
        options={[
          { label: '従来の単一条件（上の Group 設定）', val: '' },
          ...groupDefs.map((d) => ({ label: `${d.name}（${groupKindLabel(d)}）`, val: d.id })),
        ]}
        onChange={(v) => updateConfig('gpgpuGroupRef', v)}
      />
      {/* Phase DG: the Target select lives here (not inside the
          legacy toggle block) so a named-group config can retarget
          the gate without enabling the legacy predicate. */}
      <AttrSelect
        label="Group Target（ゲートするフォース）"
        value={config.gpgpuGroupTarget}
        options={[
          { label: 'All Forces（全フォース）', val: 'all' },
          { label: 'Gravity（重力）', val: 'gravity' },
          { label: 'Turbulence（乱流）', val: 'turbulence' },
          { label: 'Curl（カール）', val: 'curl' },
          { label: 'Wind（風）', val: 'wind' },
          { label: 'Morph（モーフ）', val: 'morph' },
        ]}
        onChange={(v) => updateConfig('gpgpuGroupTarget', v as typeof config.gpgpuGroupTarget)}
      />
      {config.gpgpuGroupRef && (
        <>
          <Toggle label="Group Kill（非メンバーを消滅→リスポーン — Phase DG）" value={config.gpgpuGroupKillEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGroupKillEnabled', v)} />
          <Toggle label="Group Color（属性色をメンバーだけに — Phase DG）" value={config.gpgpuGroupColorEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGroupColorEnabled', v)} />
        </>
      )}
      <GroupRelationsSection config={config} updateConfig={updateConfig} groupDefs={groupDefs} />
      {groupDefs.map((def) => (
        <div key={def.id}>
          <div className="mt-1 flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-[11px] text-white/90">{def.name}<span className="text-white/50"> — {groupKindLabel(def)}{groupDisplaySummary(def)}</span></span>
            <button type="button" onClick={() => setDisplayEditId(displayEditId === def.id ? null : def.id)} className="shrink-0 rounded border border-white/15 bg-white/5 px-2 py-1 text-[10px] text-white/80 hover:border-white/40">表示ルール</button>
            {def.source.kind !== 'snapshot' && (
              <button type="button" onClick={() => freezeGroup(def.id)} className="shrink-0 rounded border border-white/15 bg-white/5 px-2 py-1 text-[10px] text-white/80 hover:border-white/40">凍結</button>
            )}
            <button type="button" onClick={() => saveGroupDefs(groupDefs.filter((d) => d.id !== def.id))} className="shrink-0 rounded border border-white/15 bg-white/5 px-2 py-1 text-[10px] text-white/80 hover:border-white/40">削除</button>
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
          placeholder="新しいグループ名"
          className="min-w-0 flex-1 rounded border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-white/90 outline-none focus:border-white/40"
          aria-label="New group name"
        />
        <button type="button" onClick={createGroupFromLegacy} className="shrink-0 rounded border border-white/15 bg-white/5 px-2 py-1 text-[10px] text-white/80 hover:border-white/40">現在の条件で作成</button>
      </div>
      {groupDefs.length >= 2 && (
        <div className="mt-2 flex items-center gap-2">
          <div className="min-w-0 flex-1 [&_select]:mb-0">
            <AttrSelect value={groupPickA} options={[{ label: 'グループA', val: '' }, ...groupDefs.map((d) => ({ label: d.name, val: d.id }))]} onChange={setGroupPickA} />
          </div>
          <div className="w-24 shrink-0 [&_select]:mb-0">
            <AttrSelect value={groupOp} options={[{ label: '和集合', val: 'union' }, { label: '積集合', val: 'intersection' }]} onChange={(v) => setGroupOp(v as 'union' | 'intersection')} />
          </div>
          <div className="min-w-0 flex-1 [&_select]:mb-0">
            <AttrSelect value={groupPickB} options={[{ label: 'グループB', val: '' }, ...groupDefs.map((d) => ({ label: d.name, val: d.id }))]} onChange={setGroupPickB} />
          </div>
          <button type="button" onClick={createCompositeGroup} className="shrink-0 rounded border border-white/15 bg-white/5 px-2 py-1 text-[10px] text-white/80 hover:border-white/40">合成を作成</button>
        </div>
      )}
      {groupNote && (
        <div className="mt-1 text-[9px] leading-relaxed text-amber-200/80">{groupNote}</div>
      )}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        名前付きグループ（Phase CV）: 「現在の条件で作成」は上の単一条件を述語グループとして登録します。「凍結」は現在の所属をスナップショットとして保持し、属性値が後で動いても所属は変わりません。ゲートに使うグループを選ぶと、Target のフォースはそのグループの所属で効きます（未選択なら従来の単一条件）。凍結グループは共有リンクには含まれず、この端末の保存とプリセットにだけ残ります。なお凍結／合成グループがゲートの間は、所属の受け渡しにスロット4のベイクを使うため、スロット4を読む駆動は所属（0/1）を読み、属性の動的再評価とフィードバックは休止します（述語グループではこの制限はありません）。
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        駆動は「属性値で係数を mix する」形で、Amount 0 は無効です。グループは条件を満たす粒子だけ（Invert でその逆だけ）に Target のフォースを効かせます。全て OFF が従来同一です。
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
  const [pathsDraft, setPathsDraft] = React.useState<string | null>(null);
  const [svgDraft, setSvgDraft] = React.useState<string | null>(null);
  const resolved = resolvePathAsset(config);
  const textareaClass = 'mt-1 w-full rounded bg-black/40 border border-white/15 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40';
  return (
    <div className="mt-3">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Path Assets （パス資産・第2段B2）</div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        パスを「点列の資産」として扱います。上の Path 文字列が資産のパス0、その後に JSON リスト、SVG のサブパス、カーブ資産のカーブが続きます（合計8本まで、各64点まで、closed で閉ループ）。現在 {resolved.paths.length} 本のパスが有効です{resolved.extended ? '（拡張資産：列テクスチャ供給）' : ''}。Path Slot（0〜3）を指定すると、粒子は属性スロットの値でパスを選びます（-1 は全員パス0）。発生源（Emission Source）の path は資産のパス0を使います。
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
          パスリストを適用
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
          SVG を適用
        </button>
      )}
      <Slider label="Path SVG Scale （SVG→世界の倍率）" value={config.gpgpuSteerSeekPathSvgScale} min={1} max={500} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekPathSvgScale', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        SVG はモーフと同じ正規化空間で読み、サブパスごとに弧長で32点にサンプリングして z=0 平面へ置きます。空欄が従来同一（資産は Path 文字列のみ）です。群衆（Crowd）が有効な間、拡張資産はレガシーの8点供給のままになります。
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
  const [speedsDraft, setSpeedsDraft] = React.useState<string | null>(null);
  const resolved = resolvePathAsset(config);
  const speedsText = (config.gpgpuPathFollowSpeeds ?? []).join(', ');
  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Path Follow （本体パス追従・PATH-FOLLOW）</div>
      <Toggle label="Path Follow （パス資産を本体フォースで追従）" value={config.gpgpuPathFollowEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPathFollowEnabled', v)} />
      {config.gpgpuPathFollowEnabled && (
        <>
          <Slider label="Strength （強さ）" value={config.gpgpuPathFollowStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuPathFollowStrength', v)} />
          <Slider label="Path Index （追従するパスの番号）" value={config.gpgpuPathFollowPathIndex} min={0} max={7} step={1} onChange={(v) => updateConfig('gpgpuPathFollowPathIndex', Math.round(v))} />
          <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Speeds （パスごとの速度・カンマ区切り）</div>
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
              速度リストを適用
            </button>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            現在 {resolved.paths.length} 本のパスが有効です。番号が範囲外なら最後のパスに丸めます。速度の無い番号は既定速度2で追従します。先読み距離は速度×0.25秒の法則で決まります。ステアリング／群衆のパス指定とは独立です。
          </div>
        </>
      )}
      <Toggle label="Path Attach （付着の保持）" value={config.gpgpuPathFollowAttachEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPathFollowAttachEnabled', v)} />
      {config.gpgpuPathFollowAttachEnabled && (
        <>
          <Slider label="Attach Strength （保持の強さ）" value={config.gpgpuPathFollowAttachStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuPathFollowAttachStrength', v)} />
          <Slider label="Attach Radius （付着の捕捉距離、0で自動捕捉なし）" value={config.gpgpuPathFollowAttachRadius} min={0} max={100} step={0.5} onChange={(v) => updateConfig('gpgpuPathFollowAttachRadius', v)} />
          <Slider label="Attach Release （付着の解放距離、0で解放なし）" value={config.gpgpuPathFollowAttachRelease} min={0} max={100} step={0.5} onChange={(v) => updateConfig('gpgpuPathFollowAttachRelease', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            付着状態は属性スロットに持ちます。第1属性セット（Attr Names）のいずれかのスロット名を pathAttachArc（弧位置）と pathAttachPath（パス番号+1、0で未付着）にすると、その値を持つ粒子がパスの点へ保持されます。第2属性セットのスロットは速度パスから読めないため保持は効きません。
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
  const [instancesDraft, setInstancesDraft] = React.useState<string | null>(null);
  const [layersDraft, setLayersDraft] = React.useState<string | null>(null);
  const resolved = resolveFieldInstances(config);
  const textareaClass = 'mt-1 w-full rounded bg-black/40 border border-white/15 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40';
  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Field Instances / Layers （配置型フォース・第2段B1）</div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        渦・引力（ウェル）・風ボリュームを「位置・半径・強さを持つインスタンス」として複数配置し、加算合成します（従来の単体フォースとは別に加わります）。レイヤーはインスタンスの集合＋重みで、slot（0〜3、-1で無し）を指定すると粒子ごとの属性値で重みが変調されます。現在 {resolved.instances.length} インスタンス / {resolved.layers.length} レイヤーが有効です。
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
          インスタンスを適用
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
          レイヤーを適用
        </button>
      )}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        members はインスタンスの1始まりの番号です。同じインスタンスが複数レイヤーに属する場合は先に書いたレイヤーが勝ちます。空欄が従来同一（インスタンス無し）です。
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
  const slotOptions = [
    { label: 'OFF', val: '-1' },
    { label: 'Slot 1', val: '0' },
    { label: 'Slot 2', val: '1' },
    { label: 'Slot 3', val: '2' },
    { label: 'Slot 4', val: '3' },
  ];
  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Speed / Drag / Spin （速度・抗力・回転・第2段B3）</div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        Target Speed は速度パスの最後で速さの絶対値を目標値へ寄せます（Blend 1 で完全一致、slot で粒子ごとに目標を変調）。Relative Drag は風速との相対速度で効く抗力で、rate を slot で粒子ごとに変えられます。Spin は角度と角速度を専用の蓄積状態で持ち、描画側の回転（スプライト回転とジオメトリ自転）の両方がそれを読みます。すべて既定では従来と同一です。
      </div>
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Target Speed</div>
      <Slider label="Target Speed" value={config.gpgpuTargetSpeed} min={0} max={350} step={1} onChange={(v) => updateConfig('gpgpuTargetSpeed', v)} />
      {config.gpgpuTargetSpeed > 0 && (
        <>
          <Slider label="Blend" value={config.gpgpuTargetSpeedBlend} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuTargetSpeedBlend', v)} />
          <AttrSelect label="Attr → Target（目標変調）" value={String(config.gpgpuTargetSpeedSlot)} options={slotOptions} onChange={(v) => updateConfig('gpgpuTargetSpeedSlot', Number(v))} />
        </>
      )}
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Relative Drag （相対抗力）</div>
      <Slider label="Rate" value={config.gpgpuRelDragRate} min={0} max={20} step={0.1} onChange={(v) => updateConfig('gpgpuRelDragRate', v)} />
      {config.gpgpuRelDragRate > 0 && (
        <>
          <Slider label="Wind Speed" value={config.gpgpuRelDragWindSpeed} min={0} max={200} step={1} onChange={(v) => updateConfig('gpgpuRelDragWindSpeed', v)} />
          <AttrSelect label="Attr → Rate（抗力変調）" value={String(config.gpgpuRelDragSlot)} options={slotOptions} onChange={(v) => updateConfig('gpgpuRelDragSlot', Number(v))} />
        </>
      )}
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Spin （蓄積回転）</div>
      <Toggle label="Spin Channel" value={config.gpgpuSpinEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpinEnabled', v)} />
      {config.gpgpuSpinEnabled && (
        <>
          <Slider label="Spin Speed (deg/s)" value={config.gpgpuSpinSpeed} min={-720} max={720} step={5} onChange={(v) => updateConfig('gpgpuSpinSpeed', v)} />
          <Slider label="Random" value={config.gpgpuSpinRandom} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuSpinRandom', v)} />
          <Slider label="Damping" value={config.gpgpuSpinDamping} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuSpinDamping', v)} />
          <AttrSelect label="Attr → Spin（回転変調）" value={String(config.gpgpuSpinSlot)} options={slotOptions} onChange={(v) => updateConfig('gpgpuSpinSlot', Number(v))} />
        </>
      )}
    </div>
  );
};

export const GlobalDisplayGpgpuForcesCoreSection: React.FC<GlobalDisplayEffectsSharedProps> = ({
  config,
  updateConfig,
}) => (
  <>
    {/* N-Body */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="N-Body Gravity" value={config.gpgpuNBodyEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuNBodyEnabled', v)} />
      {config.gpgpuNBodyEnabled && (
        <>
          <Toggle label="Physics Mode" value={config.gpgpuNBodyPhysicsMode} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuNBodyPhysicsMode', v)} />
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
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Lifecycle — Spawn / Kill / Drag （ライフサイクル文法 — Phase AB）</div>
      <Slider label="Spawn Burst （開始バースト）" value={config.gpgpuSpawnBurst} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpawnBurst', v)} />
      <Slider label="Spawn Rate （放出レート）" value={config.gpgpuSpawnRate} min={0.01} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpawnRate', v)} />
      <Slider label="Spawn Rate Absolute （放出レート絶対数・個/秒、0でOFF — 文法2.0第2段E2）" value={config.gpgpuSpawnRateAbsolute} min={0} max={5000} step={1} onChange={(v) => updateConfig('gpgpuSpawnRateAbsolute', Math.round(v))} />
      {config.gpgpuSpawnRateAbsolute > 0 && (
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          絶対数が &gt;0 の間は割合レートに代わって放出ゲートを駆動します（バースト／パルスはそのまま効きます）。プール枯渇時は最も古い粒子から再利用されます。
        </div>
      )}
      <Slider label="Spawn Pulse Interval （周期バースト間隔・秒、0でOFF）" value={config.gpgpuSpawnPulseInterval} min={0} max={30} step={0.1} onChange={(v) => updateConfig('gpgpuSpawnPulseInterval', v)} />
      {config.gpgpuSpawnPulseInterval > 0 && (
        <>
          <Slider label="Spawn Pulse Duty （周期内の放出割合）" value={config.gpgpuSpawnPulseDuty} min={0.05} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpawnPulseDuty', v)} />
          <Slider label="Spawn Pulse Cycles （繰り返し回数・0で無制限）" value={config.gpgpuSpawnPulseCycles} min={0} max={64} step={1} onChange={(v) => updateConfig('gpgpuSpawnPulseCycles', Math.round(v))} />
          <Slider label="Spawn Pulse Probability （周期ごとの発生確率）" value={config.gpgpuSpawnPulseProbability} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpawnPulseProbability', v)} />
        </>
      )}
      <Toggle label="Spawn Order （放出順）" value={config.gpgpuSpawnOrderMode} options={[{ label: 'Hash', val: 'hash' as const }, { label: 'Distance', val: 'distance' as const }, { label: 'Far', val: 'distanceFar' as const }]} onChange={(v) => updateConfig('gpgpuSpawnOrderMode', v)} />
      <Toggle label="Spawn Burst Event （バーストイベント — Phase AX）" value={config.gpgpuSpawnEventEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpawnEventEnabled', v)} />
      {config.gpgpuSpawnEventEnabled && (
        <>
          <Slider label="Event Time （時刻・秒）" value={config.gpgpuSpawnEventTime} min={0} max={600} step={0.1} onChange={(v) => updateConfig('gpgpuSpawnEventTime', v)} />
          <Slider label="Event Count （リスポーン割合）" value={config.gpgpuSpawnEventCount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpawnEventCount', v)} />
          <Slider label="Event Speed （初速・直接指定）" value={config.gpgpuSpawnEventSpeed} min={0} max={50} step={0.1} onChange={(v) => updateConfig('gpgpuSpawnEventSpeed', v)} />
          <Slider label="Event Spread （初速の広がり）" value={config.gpgpuSpawnEventSpread} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSpawnEventSpread', v)} />
        </>
      )}
      <Toggle label="Emission Curve （放出カーブ駆動 — Phase AJ）" value={config.gpgpuEmissionCurveEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuEmissionCurveEnabled', v)} />
      {config.gpgpuEmissionCurveEnabled && (
        <>
          <Slider label="Emission Curve Period （周期・秒）" value={config.gpgpuEmissionCurvePeriod} min={0.5} max={120} step={0.5} onChange={(v) => updateConfig('gpgpuEmissionCurvePeriod', v)} />
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Free Curve （自由制御点カーブ — 放出の資産）</div>
          <FreeCurveEditor
            points={normalizeFreeCurvePoints(config.gpgpuFreeCurvePoints)}
            onChange={(points) => updateConfig('gpgpuFreeCurvePoints', flattenFreeCurvePoints(points))}
          />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            年齢リスポーン（寿命での生まれ直し）を、周期の中でカーブの値の割合だけ通します。値 0 の区間は生まれ直しが止まり、寿命末尾の粒子が滞留します。Life System が OFF の間はリスポーン自体がないため無効です。全点 1（Flat）は有効でも従来同一です。
          </div>
        </>
      )}
      <Toggle label="Spawn Envelope （放出エンベロープ — 文法2.0第2段E2）" value={config.gpgpuSpawnEnvelopeEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpawnEnvelopeEnabled', v)} />
      {config.gpgpuSpawnEnvelopeEnabled && (
        <>
          <Slider label="Envelope Start （開始時刻・秒）" value={config.gpgpuSpawnEnvelopeStart} min={0} max={600} step={0.1} onChange={(v) => updateConfig('gpgpuSpawnEnvelopeStart', v)} />
          <Slider label="Envelope Stop （停止時刻・秒、0で停止なし）" value={config.gpgpuSpawnEnvelopeStop} min={0} max={600} step={0.1} onChange={(v) => updateConfig('gpgpuSpawnEnvelopeStop', v)} />
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Envelope Curve （量カーブ — 開始〜停止の窓）</div>
          <FreeCurveEditor
            points={normalizeFreeCurvePoints(config.gpgpuSpawnEnvelopeCurve)}
            onChange={(points) => updateConfig('gpgpuSpawnEnvelopeCurve', flattenFreeCurvePoints(points))}
          />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            放出時計（バーストで絞った残りの放出）の進む速さをカーブで制御します。開始前は時計が止まり、停止後は二度と進みません。全点 1（Flat）は有効でも従来同一です。
          </div>
        </>
      )}
      <Toggle label="Rule Spawn Gate （ルールスポーンゲート — 文法2.0第2段E2）" value={config.gpgpuSpawnRuleGateEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpawnRuleGateEnabled', v)} />
      {config.gpgpuSpawnRuleGateEnabled && (
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          ライブルールの spawn アクションに一致した主プール粒子が、その場で再発生します（Aux の ruleSpawn が子を生む信号と同じ REP bit13 を主プール側で消費）。spawn アクションを含むライブルールが必要です。
        </div>
      )}
      <Toggle label="Kin Spawn （同系スポーン — 主プールへの生成）" value={config.gpgpuSpawnKinEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpawnKinEnabled', v)} />
      {config.gpgpuSpawnKinEnabled && (
        <>
          <Toggle label="Kin Spawn On Death （死亡も契機にする）" value={config.gpgpuSpawnKinOnDeath} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpawnKinOnDeath', v)} />
          <Toggle label="Kin Spawn On Collision （衝突も契機にする）" value={config.gpgpuSpawnKinOnCollision} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSpawnKinOnCollision', v)} />
        </>
      )}
      {config.gpgpuSpawnKinEnabled && (
        <>
          <Slider label="Kin Spawn Max Total （総量上限・場面全体の子の総数）" value={config.gpgpuSpawnKinMaxTotal} min={0} max={1000000} step={1} onChange={(v) => updateConfig('gpgpuSpawnKinMaxTotal', Math.round(v))} />
          <Slider label="Kin Spawn Per Trigger （契機ごとの上限）" value={config.gpgpuSpawnKinPerTrigger} min={1} max={64} step={1} onChange={(v) => updateConfig('gpgpuSpawnKinPerTrigger', Math.round(v))} />
          <Slider label="Kin Spawn Max Generation （世代の深さの上限）" value={config.gpgpuSpawnKinMaxGeneration} min={0} max={16} step={1} onChange={(v) => updateConfig('gpgpuSpawnKinMaxGeneration', Math.round(v))} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            同じ spawn 信号の第三の消費です。一致した粒子が、主プールの空きスロットへ子を生みます（子は同じプールの完全な粒子）。空きが無ければ生まず、生めなかった数は数えて示します。既存粒子を置き換えてまで生むことはしません。子の世代は親+1で、深さの上限を超える生成は止まります。
          </div>
        </>
      )}
      <Toggle label="Crowd Flow （群衆フロー場 — パスから生成）" value={config.gpgpuCrowdFlowEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuCrowdFlowEnabled', v)} />
      {config.gpgpuCrowdFlowEnabled && (
        <>
          <Slider label="Crowd Flow Strength （フロー場の強さ）" value={config.gpgpuCrowdFlowStrength} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuCrowdFlowStrength', v)} />
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Crowd Populate （集団の生成定義・JSON）</div>
          <textarea
            value={config.gpgpuCrowdPopulate}
            onChange={(e) => updateConfig('gpgpuCrowdPopulate', e.target.value)}
            rows={4}
            spellCheck={false}
            placeholder='[{"entryPath":0,"flowPath":0,"density":40,"speed":1,"spread":0.05}]'
            className="mt-1 w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
          />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            入口パス（entryPath）に沿って密度（density＝長さあたりの個数）で生成し、初速はフローパス（flowPath）から生成した場に沿わせます。生成の計画は決定的に計算されます（ベイクへの接続は後段）。
          </div>
        </>
      )}
      <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Crowd States （群衆の状態定義・単位2）</div>
      <textarea
        value={config.gpgpuCrowdStates}
        onChange={(e) => updateConfig('gpgpuCrowdStates', e.target.value)}
        rows={4}
        spellCheck={false}
        placeholder='{"states":[{"name":"wander","pursue":0,"evade":0,"meander":1}],"transitions":[]}'
        className="mt-1 w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
      />
      <Slider label="Crowd Variation （行動の個体差・広がり）" value={config.gpgpuCrowdVariation} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuCrowdVariation', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        状態の定義が空の間は従来の固定の状態集合（うろつき／追跡／逃避）が既定の定義として働きます。遷移の条件の指標は WP28 の条件側が供給します。グループ定義の behaviorState で集団ごとに状態を割り当てられます。
      </div>
      <Toggle label="Boundary Kill （境界キル）" value={config.gpgpuKillBoundary} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuKillBoundary', v)} />
      <Toggle label="Mask Kill （マスクキル）" value={config.gpgpuKillMask} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuKillMask', v)} />
      <Slider label="Collision Life Loss （衝突の寿命消費・接触1秒あたり）" value={config.gpgpuCollisionLifeLoss} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuCollisionLifeLoss', v)} />
      <Toggle label="Collision Kill （衝突で消滅）" value={config.gpgpuCollisionKill} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuCollisionKill', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        衝突の寿命連動です。コライダ（球の殻／SDF／メッシュSDF／床／地形）に触れている間、寿命の進みが速くなります（Life Loss は接触1秒あたりに余分に進む寿命の秒数）。Collision Kill は接触した瞬間に消滅→リスポーンさせます。どちらも既定 OFF で従来同一です。
      </div>
      <Slider label="Global Drag （全体ドラッグ）" value={config.gpgpuDrag} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuDrag', v)} />
      <Slider label="Global Max Speed （全体の最高速度・0で無制限）" value={config.gpgpuMaxSpeed} min={0} max={350} step={1} onChange={(v) => updateConfig('gpgpuMaxSpeed', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        粒子の「生まれ方・消え方」の文法です。Spawn Burst は開始時に有効な粒子の割合（1＝全粒子で従来同一）、残りは Spawn Rate（プール割合/秒）で順に放出されます。放出順（Phase AX）は Hash が従来のハッシュ順、Distance は初期位置が原点に近い粒子から、Far は遠い粒子から放出します（ゲート有効時のみ）。周期バーストには繰り返し回数と周期ごとの発生確率（決定論ハッシュ判定）を付けられます。バーストイベントは指定時刻に生存プールの一部を一斉にリスポーンさせ、初速を直接指定します（未放出の粒子は対象外）。境界キルは球境界の外へ出た粒子を跳ね返さず消滅→リスポーンさせます。マスクキルはラスタマスク（Morph の Mask 画像）の拒否域にいる粒子を消滅→リスポーンさせます（マスク画像が読み込めていない間は無効）。Global Drag 1.1・Max Speed 0 が従来同一です。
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
          <Slider label="Speed (時間発展)" value={config.gpgpuCurlSpeed} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuCurlSpeed', v)} />
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Field Mode (場の型)</div>
          <select
            value={config.gpgpuCurlMode}
            onChange={(e) => updateConfig('gpgpuCurlMode', e.target.value as typeof config.gpgpuCurlMode)}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value="curl">Curl (従来のカール)</option>
            <option value="ridged">Ridged (稜線状に尖る)</option>
            <option value="vortex">Vortex (渦巻きを加える)</option>
          </select>
          <Slider label="Octaves (重ね)" value={config.gpgpuCurlOctaves} min={1} max={3} step={1} onChange={(v) => updateConfig('gpgpuCurlOctaves', Math.round(v))} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            場の型とオクターブ合成は Kinetix の noiseMode / turbulenceOctaves の移植です。Curl + 1オクターブが従来の場そのものです。
          </div>
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Field Symmetry</div>
          <select
            value={config.gpgpuCurlSymmetry}
            onChange={(e) => updateConfig('gpgpuCurlSymmetry', e.target.value as typeof config.gpgpuCurlSymmetry)}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value="none">None (対称なし)</option>
            <option value="mirrorX">Mirror X (Xミラー)</option>
            <option value="radial4">Radial 4 (放射4分割)</option>
            <option value="radial6">Radial 6 (放射6分割)</option>
            <option value="octahedral">Octahedral (八面体)</option>
          </select>
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            カール場のサンプリング座標を対称化します（Kinetix の対称サンプリングの移植）。粒子の位置や画面の対称とは別物で、場そのものが万華鏡状になります。
          </div>
          <Toggle label="Field Glyphs （場のグリフ表示）" value={config.gpgpuFieldGlyphEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFieldGlyphEnabled', v)} />
          {config.gpgpuFieldGlyphEnabled && (
            <>
              <Slider label="Glyph Grid （格子数）" value={config.gpgpuFieldGlyphGrid} min={4} max={40} step={1} onChange={(v) => updateConfig('gpgpuFieldGlyphGrid', Math.round(v))} />
              <Slider label="Glyph Length （長さ）" value={config.gpgpuFieldGlyphLength} min={0.05} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuFieldGlyphLength', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                Curl 場そのものを z=0 平面の線分グリフ格子で重ね描きします（向き＝場の方向、長さ＝場の強さ）。シミュレーションと同じ式・同じ時計で評価する表示専用オーバーレイです。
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
          <div className="mt-1 mb-1 text-[10px] uppercase tracking-widest text-white/50">Behaviour （行動: 循環する捕食チェーン — 種 i は種 i+1 を追い、種 i-1 から逃げる）</div>
          <Slider label="Pursue （追跡）" value={config.gpgpuParticleLifePursue} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuParticleLifePursue', v)} />
          <Slider label="Evade （逃避）" value={config.gpgpuParticleLifeEvade} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuParticleLifeEvade', v)} />
          <Slider label="Vision Range （視野距離）" value={config.gpgpuParticleLifeVisionRange} min={0} max={200} step={5} onChange={(v) => updateConfig('gpgpuParticleLifeVisionRange', v)} />
          <Slider label="Vision Angle （視野角°）" value={config.gpgpuParticleLifeVisionAngle} min={10} max={360} step={5} onChange={(v) => updateConfig('gpgpuParticleLifeVisionAngle', v)} />
          <Slider label="Max Speed （最高速度・0で無制限）" value={config.gpgpuParticleLifeMaxSpeed} min={0} max={120} step={1} onChange={(v) => updateConfig('gpgpuParticleLifeMaxSpeed', v)} />
          <Slider label="Meander Amount （徘徊）" value={config.gpgpuParticleLifeMeanderAmount} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuParticleLifeMeanderAmount', v)} />
          <Slider label="Meander Scale （徘徊スケール）" value={config.gpgpuParticleLifeMeanderScale} min={0.1} max={5} step={0.1} onChange={(v) => updateConfig('gpgpuParticleLifeMeanderScale', v)} />
          <Slider label="Avoid （障害物回避・SDF有効時）" value={config.gpgpuParticleLifeAvoid} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuParticleLifeAvoid', v)} />
          <Slider label="Steer Avoid （汎用回避・全粒子）" value={config.gpgpuSteerAvoid} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuSteerAvoid', v)} />
          <Slider label="Steer Avoid Range （汎用回避の範囲・0で自動）" value={config.gpgpuSteerAvoidRange} min={0} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerAvoidRange', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            汎用回避は Particle Life を有効にしなくても全粒子に効く障害物回避です（法則は上の Avoid と同じ、範囲は自前。0 の範囲は SDF サイズの1.5倍）。両方 ON のときは合算されます。どちらも 0 の間は従来と完全一致します。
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
        <Toggle label="Predation （捕食の意味論・文法2.0第2段B6）" value={config.gpgpuPredationEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPredationEnabled', v)} />
        {config.gpgpuPredationEnabled && (
          <>
            <Toggle
              label="Prey Outcome （被食者の帰結）"
              value={config.gpgpuPredationOutcome}
              options={[{ label: 'Kill （真のkill）', val: 'kill' }, { label: 'Convert （同化状態へ遷移）', val: 'convert' }]}
              onChange={(v) => updateConfig('gpgpuPredationOutcome', v)}
            />
            <Toggle label="Birth （捕食者のスポーン）" value={config.gpgpuPredationBirth} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPredationBirth', v)} />
            <Slider label="Strike （成立に要る捕食者数）" value={config.gpgpuPredationStrike} min={1} max={8} step={1} onChange={(v) => updateConfig('gpgpuPredationStrike', Math.round(v))} />
            <Slider label="Strike Frames （成立が続く評価回数）" value={config.gpgpuPredationStrikeFrames} min={1} max={60} step={1} onChange={(v) => updateConfig('gpgpuPredationStrikeFrames', Math.round(v))} />
            <Slider label="Grace （有効化直後の猶予・秒）" value={config.gpgpuPredationGraceSeconds} min={0} max={10} step={0.5} onChange={(v) => updateConfig('gpgpuPredationGraceSeconds', v)} />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              捕食チェーン（種 i は種 i+1 を食べる）の「結果」をライブルール（REP）で実行します。範囲・種数は上の Vision Range / Species を使い、Particle Life 本体の On/Off とは独立に働きます。Kill は被食者を真のkillで消し、Convert は同化状態（state 255）へ遷移させます。Birth は被食者が範囲内にいる捕食者へスポーン信号（bit13）を出し、Aux の ruleSpawn モード／ルールスポーンゲートが消費します。Off の間は従来と完全一致します。Strike の数え方は全体から拾った64標本中の捕食者数なので、密集した出現直後は1でも即座に成立します。出現直後の一斉消滅を避けるには Grace（猶予）と Strike Frames（成立の持続）を併用してください。種数が2のときは循環チェーンが相互捕食になり、被食者でない粒子は存在しません。
            </div>
          </>
        )}
      </div>
      <div className="mt-3 border-t border-white/10 pt-3">
        <Toggle label="Meander Standalone （徘徊の単独化・文法2.0第2段B7）" value={config.gpgpuMeanderEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMeanderEnabled', v)} />
        {config.gpgpuMeanderEnabled && (
          <>
            <Slider label="Meander Amount （徘徊）" value={config.gpgpuParticleLifeMeanderAmount} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuParticleLifeMeanderAmount', v)} />
            <Slider label="Meander Scale （徘徊スケール）" value={config.gpgpuParticleLifeMeanderScale} min={0.1} max={5} step={0.1} onChange={(v) => updateConfig('gpgpuParticleLifeMeanderScale', v)} />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              Particle Life 内部の徘徊項（Meander）を独立したフォースとして切り出します。On の間は Particle Life 本体が Off でも徘徊だけが効き、フォース順序（Force Order）にも 'meander' として並びます。Particle Life も On のときは内部の徘徊項が外れて二重には効きません（摩擦・最大速度より後ろのチャンク位置で1回だけ適用されます）。Amount / Scale は上の Particle Life 側スライダと共通です。ライブルールのフォースゲートでは 'meander' と名指しで絞れます（REP bit14）。Off の間は従来と完全一致します。
            </div>
          </>
        )}
      </div>
    </div>

    {/* Crowd Steering (Phase 20 stage 2): lib/steering.ts GPU wiring */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Steer Seek （群衆ステアリング）" value={config.gpgpuSteerSeekEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSteerSeekEnabled', v)} />
      {config.gpgpuSteerSeekEnabled && (
        <>
          <Toggle
            label="Mode （方式）"
            value={config.gpgpuSteerSeekMode}
            options={[{ label: 'Seek', val: 'seek' as const }, { label: 'Arrive', val: 'arrive' as const }, { label: 'Path', val: 'path' as const }, { label: 'State', val: 'state' as const }]}
            onChange={(v) => updateConfig('gpgpuSteerSeekMode', v)}
          />
          <Slider label="Strength （適用ゲイン）" value={config.gpgpuSteerSeekStrength} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuSteerSeekStrength', v)} />
          <Slider label="Max Speed （目標速度）" value={config.gpgpuSteerSeekMaxSpeed} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuSteerSeekMaxSpeed', v)} />
          <Slider label="Max Force （力の上限・0で無制限）" value={config.gpgpuSteerSeekMaxForce} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuSteerSeekMaxForce', v)} />
          <Slider label="Target X （目標点）" value={config.gpgpuSteerSeekTargetX} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekTargetX', v)} />
          <Slider label="Target Y （目標点）" value={config.gpgpuSteerSeekTargetY} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekTargetY', v)} />
          <Slider label="Target Z （目標点）" value={config.gpgpuSteerSeekTargetZ} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekTargetZ', v)} />
          {(config.gpgpuSteerSeekMode === 'arrive' || config.gpgpuSteerSeekMode === 'state') && (
            <Slider label="Slowing Radius （減速半径）" value={config.gpgpuSteerSeekSlowingRadius} min={0} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekSlowingRadius', v)} />
          )}
          {config.gpgpuSteerSeekMode === 'state' && (
            <>
              <Slider label="Target1 X （状態1の目標）" value={config.gpgpuSteerSeekTarget1X} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekTarget1X', v)} />
              <Slider label="Target1 Y （状態1の目標）" value={config.gpgpuSteerSeekTarget1Y} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekTarget1Y', v)} />
              <Slider label="Target1 Z （状態1の目標）" value={config.gpgpuSteerSeekTarget1Z} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekTarget1Z', v)} />
              <Slider label="State Slot （読む属性スロット）" value={config.gpgpuSteerSeekStateSlot} min={0} max={3} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekStateSlot', Math.round(v))} />
              <Slider label="State Threshold （切替閾値）" value={config.gpgpuSteerSeekStateThreshold} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuSteerSeekStateThreshold', v)} />
            </>
          )}
          {config.gpgpuSteerSeekMode === 'path' && (
            <>
              <Slider label="Path Look Ahead （先読み距離）" value={config.gpgpuSteerSeekPathLookAhead} min={0} max={200} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekPathLookAhead', v)} />
              <Slider label="Path Radius （回廊半径・0で常時）" value={config.gpgpuSteerSeekPathRadius} min={0} max={100} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekPathRadius', v)} />
              <Slider label="Path Slot （パスを選ぶ属性スロット・-1で全員パス0）" value={config.gpgpuSteerSeekPathSlot} min={-1} max={3} step={1} onChange={(v) => updateConfig('gpgpuSteerSeekPathSlot', Math.round(v))} />
              <PathAssetSection config={config} updateConfig={updateConfig} />
            </>
          )}
          <Toggle label="Crowd （群衆状態機械）" value={config.gpgpuCrowdEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuCrowdEnabled', v)} />
          {config.gpgpuCrowdEnabled && (
            <>
              <Slider label="Crowd Avoid Range （回避距離・0で自動）" value={config.gpgpuCrowdAvoidRange} min={0} max={200} step={1} onChange={(v) => updateConfig('gpgpuCrowdAvoidRange', v)} />
              <Slider label="Crowd Avoid Hysteresis （回避の余裕）" value={config.gpgpuCrowdAvoidHysteresis} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuCrowdAvoidHysteresis', v)} />
              <Slider label="Crowd Idle Speed （待機に入る速度）" value={config.gpgpuCrowdIdleSpeed} min={0} max={2} step={0.01} onChange={(v) => updateConfig('gpgpuCrowdIdleSpeed', v)} />
              <Slider label="Crowd Idle Speed Out （待機から出る速度）" value={config.gpgpuCrowdIdleSpeedOut} min={0} max={2} step={0.01} onChange={(v) => updateConfig('gpgpuCrowdIdleSpeedOut', v)} />
              <Slider label="Crowd Idle Radius （到着半径・0で減速半径）" value={config.gpgpuCrowdIdleRadius} min={0} max={200} step={1} onChange={(v) => updateConfig('gpgpuCrowdIdleRadius', v)} />
              <Slider label="Crowd Idle Damping （待機の減衰）" value={config.gpgpuCrowdIdleDamping} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuCrowdIdleDamping', v)} />
              <Toggle label="Crowd Multi Obstacle （複数障害物・メッシュSDFも回避）" value={config.gpgpuCrowdMultiObstacleEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuCrowdMultiObstacleEnabled', v)} />
              {config.gpgpuSteerSeekMode === 'path' && (
                <>
                  <Slider label="Crowd Lane Count （レーン数）" value={config.gpgpuCrowdLaneCount} min={1} max={4} step={1} onChange={(v) => updateConfig('gpgpuCrowdLaneCount', Math.round(v))} />
                  <Slider label="Crowd Lane Width （レーン幅）" value={config.gpgpuCrowdLaneWidth} min={0} max={100} step={1} onChange={(v) => updateConfig('gpgpuCrowdLaneWidth', v)} />
                  <Slider label="Crowd Lane Offset （レーンの横ずらし）" value={config.gpgpuCrowdLaneOffset} min={-100} max={100} step={1} onChange={(v) => updateConfig('gpgpuCrowdLaneOffset', v)} />
                  <Slider label="Crowd Lane Lateral Gain （横復帰の強さ）" value={config.gpgpuCrowdLaneLateralGain} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuCrowdLaneLateralGain', v)} />
                  <Slider label="Crowd Lane Look Ahead Scale （先読み倍率）" value={config.gpgpuCrowdLaneLookAheadScale} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuCrowdLaneLookAheadScale', v)} />
                </>
              )}
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                群衆状態機械は Steering の上に乗る第1段（記憶なし遷移則）です。粒子は毎フレーム、待機（目標近くで静止）／移動（通常の Steering）／回避（SDF に近い間は推進を止めて回避だけ）を判定します。レーンは Path モードで属性スロット（State Slot と同じ）の値により割り当てます。OFF の間は従来とバイト同一です。
              </div>
            </>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            群衆ステアリングは lib/steering.ts の法則（目標速度−現在速度、上限でクランプ）のGPU配線です。Path の経路点列はキー gpgpuSteerSeekPath（&quot;x,y,z;x,y,z;…&quot;、最大8点）で指定します。State は属性スロットの値で状態0（目標へ Seek）／状態1（第2目標へ Arrive）を切り替えます。OFF の間は従来とバイト同一です。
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
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Wind Volume （配置型・Phase AL）</div>
      <Toggle label="Wind Volume" value={config.gpgpuWindVolumeEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuWindVolumeEnabled', v)} />
      {config.gpgpuWindVolumeEnabled && (
        <>
          <Slider label="Center X" value={config.gpgpuWindVolumeX} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuWindVolumeX', v)} />
          <Slider label="Center Y" value={config.gpgpuWindVolumeY} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuWindVolumeY', v)} />
          <Slider label="Center Z" value={config.gpgpuWindVolumeZ} min={-200} max={200} step={1} onChange={(v) => updateConfig('gpgpuWindVolumeZ', v)} />
          <Slider label="Radius" value={config.gpgpuWindVolumeRadius} min={1} max={400} step={1} onChange={(v) => updateConfig('gpgpuWindVolumeRadius', v)} />
          <Slider label="Volume Strength" value={config.gpgpuWindVolumeStrength} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuWindVolumeStrength', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            置いた球の内側だけに風（向きと息づきは上の Wind 設定を継承）を効かせます。中心で最大、縁で滑らかにゼロになります。全体の Wind Force が OFF でもボリューム単独で効きます。
          </div>
        </>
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
          <Slider label="Well Count (ウェル数)" value={config.gpgpuWellCount} min={1} max={4} step={1} onChange={(v) => updateConfig('gpgpuWellCount', Math.round(v))} />
          {config.gpgpuWellCount > 1 && (
            <>
              <Slider label="Well Spread (配置半径)" value={config.gpgpuWellSpread} min={10} max={300} step={5} onChange={(v) => updateConfig('gpgpuWellSpread', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                2〜4個のウェルがゆっくり回るリング上に並びます（Kinetix の多重ウェル）。1個が従来の中心ウェルです。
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
          <Slider label="Surface Tension （表面張力・近似）" value={config.gpgpuSphSurfaceTension} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuSphSurfaceTension', v)} />
          <Slider label="Surface Selectivity （表面選択性）" value={config.gpgpuSphSurfaceSelectivity} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuSphSurfaceSelectivity', v)} />
          <Slider label="Surface Tension Akinci （表面張力・Akinci型）" value={config.gpgpuSphSurfaceTensionAkinci} min={0} max={config.gpgpuSphSurfaceTensionAkinciMode === 'sigma' ? 2 : 5} step={config.gpgpuSphSurfaceTensionAkinciMode === 'sigma' ? 0.01 : 0.05} onChange={(v) => updateConfig('gpgpuSphSurfaceTensionAkinci', v)} />
          <Toggle label="Akinci Coefficient Mode （係数の意味）" value={config.gpgpuSphSurfaceTensionAkinciMode} options={[{ label: 'Coefficient', val: 'coefficient' as const }, { label: 'σ (calibrated)', val: 'sigma' as const }]} onChange={(v) => updateConfig('gpgpuSphSurfaceTensionAkinciMode', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            表面選択性は、凝集の引き寄せを「近傍密度が不足している粒子（＝表面）」にだけ効かせる重みです。0 の間は従来の等方的な凝集と完全一致します。
          </div>
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            Akinci型は、近距離で弱く反発し中距離で引く凝集カーネルと、カラー場の曲率補正を合わせた別の表面張力です。上の近似とは加算で併用でき、それぞれ独立に 0 にできます。0 の間は従来と完全一致します。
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
      <Toggle label="Grains （粒状体ソルバ）" value={config.gpgpuGrainsEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGrainsEnabled', v)} />
      {config.gpgpuGrainsEnabled && (
        <>
          <Slider label="Grain Size （粒径）" value={config.gpgpuGrainsSize} min={1} max={60} step={0.5} onChange={(v) => updateConfig('gpgpuGrainsSize', v)} />
          <Slider label="Stiffness （接触の硬さ）" value={config.gpgpuGrainsStiffness} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuGrainsStiffness', v)} />
          <Slider label="Friction （摩擦・安息角は創発）" value={config.gpgpuGrainsFriction} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsFriction', v)} />
          <Slider label="Repose Angle （安息角・度。0=創発、有効時は摩擦より優先）" value={config.gpgpuGrainsReposeAngle} min={0} max={90} step={0.5} onChange={(v) => updateConfig('gpgpuGrainsReposeAngle', v)} />
          <Slider label="Cohesion （凝集）" value={config.gpgpuGrainsCohesion} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsCohesion', v)} />
          <Slider label="Restitution （反発）" value={config.gpgpuGrainsRestitution} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsRestitution', v)} />
          <Slider label="Rest Damping （静止減衰）" value={config.gpgpuGrainsRestDamping} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsRestDamping', v)} />
          <Toggle label="Pile Solver （山ソルバ・密度拘束型）" value={config.gpgpuGrainsPileEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGrainsPileEnabled', v)} />
          {config.gpgpuGrainsPileEnabled && (
            <>
              <Slider label="Pile Iterations （反復回数）" value={config.gpgpuGrainsIterations} min={1} max={6} step={1} onChange={(v) => updateConfig('gpgpuGrainsIterations', v)} />
              <Slider label="Support Scale （支持半径 h = 粒径 × この値）" value={config.gpgpuGrainsSupportScale} min={1} max={3} step={0.1} onChange={(v) => updateConfig('gpgpuGrainsSupportScale', v)} />
              <Slider label="Rest Density Factor （目標密度 ρ0 = 格子密度 × この値）" value={config.gpgpuGrainsRestDensityFactor} min={0.8} max={1.4} step={0.01} onChange={(v) => updateConfig('gpgpuGrainsRestDensityFactor', v)} />
              <Slider label="XSPH Strength （静穏時に自動で効く平滑化）" value={config.gpgpuGrainsXsphStrength} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsXsphStrength', v)} />
              <Slider label="Velocity Blend （変位から速度を再構成）" value={config.gpgpuGrainsVelocityBlend} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsVelocityBlend', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                山ソルバ On の間、近傍は完全探索として解決されます（テクスチャ上限の GPU では間引きに縮退します）。XSPH は近傍の動きが落ち着いた粒子にだけ自動で効きます。
              </div>
            </>
          )}
          <Toggle label="PBF Density （密度拘束・XPBD系）" value={config.gpgpuPbfDensityEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPbfDensityEnabled', v)} />
          {config.gpgpuPbfDensityEnabled && (
            <Slider label="PBF Compliance （コンプライアンス α）" value={config.gpgpuPbfDensityCompliance} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPbfDensityCompliance', v)} />
          )}
          <Toggle label="DEM Engine （接触履歴つき・WebGPU経路）" value={config.gpgpuGrainsDemEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGrainsDemEnabled', v)} />
          {config.gpgpuGrainsDemEnabled && (
            <>
              <Slider label="DEM Substeps （最大サブステップ数）" value={config.gpgpuGrainsDemSubsteps} min={8} max={128} step={1} onChange={(v) => updateConfig('gpgpuGrainsDemSubsteps', v)} />
              <Slider label="DEM Stiffness （法線バネ剛性の倍率）" value={config.gpgpuGrainsDemStiffness} min={0.05} max={20} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsDemStiffness', v)} />
              <Slider label="DEM Tangential Ratio （接線剛性比 kt/kn）" value={config.gpgpuGrainsDemTangentialRatio} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuGrainsDemTangentialRatio', v)} />
              <Slider label="DEM Rolling Friction （転がり抵抗）" value={config.gpgpuGrainsDemRollingFriction} min={0} max={4} step={0.01} onChange={(v) => updateConfig('gpgpuGrainsDemRollingFriction', v)} />
              <Slider label="DEM Clump Offset （2球ダンベル: 0=単一球、値=小球中心のずらし）" value={config.gpgpuGrainsDemClump} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuGrainsDemClump', v)} />
              <Slider label="DEM Clump Shape （粒の形状: 0=球、1=四面体、2=三連鎖）" value={config.gpgpuGrainsDemClumpShape} min={0} max={2} step={1} onChange={(v) => updateConfig('gpgpuGrainsDemClumpShape', v)} />
              <Slider label="DEM Local Damping （局所減衰）" value={config.gpgpuGrainsDemLocalDamping} min={0} max={0.9} step={0.01} onChange={(v) => updateConfig('gpgpuGrainsDemLocalDamping', v)} />
              <Slider label="DEM History Slots （接触履歴数 K）" value={config.gpgpuGrainsDemHistorySlots} min={4} max={16} step={1} onChange={(v) => updateConfig('gpgpuGrainsDemHistorySlots', v)} />
              <Toggle label="DEM Auto Quality （自動でサブステップ調整）" value={config.gpgpuGrainsDemAutoQuality} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuGrainsDemAutoQuality', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                DEM が有効な間は WebGPU 経路で解かれ、上の山ソルバ系キー（剛性・凝集・投影・XSPH・速度更新など）と Pile は働きません。粒径・摩擦・反発は共通です。安息角を指定すると、実測の較正テーブルから摩擦と転がり抵抗の組が引かれます（球形の粒での較正場面の到達範囲は約17〜33度）。より急な山は DEM Clump Shape で粒を非球形にすると得られ、四面体（1）は安息角40度帯の認定構成（第10案）です。WebGPU が使えない環境では従来の解法に自動で戻ります。
              </div>
            </>
          )}
        </>
      )}
    </div>

    {/* Pyro (Phase AS): particle-side temperature / buoyancy */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Phlox （温度・浮力ソルバ）" value={config.gpgpuPyroEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPyroEnabled', v)} />
      {config.gpgpuPyroEnabled && (
        <>
          <Slider label="Temperature （放出温度）" value={config.gpgpuPyroTemperature} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuPyroTemperature', v)} />
          <Slider label="Buoyancy （浮力・重力単位）" value={config.gpgpuPyroBuoyancy} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuPyroBuoyancy', v)} />
          <Slider label="Cooling （冷却の指数）" value={config.gpgpuPyroCooling} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuPyroCooling', v)} />
          <Slider label="Disturbance （攪拌）" value={config.gpgpuPyroDisturbance} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuPyroDisturbance', v)} />
          <Slider label="Disturbance Heat （カールへの温度連動）" value={config.gpgpuPyroDisturbanceHeat} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuPyroDisturbanceHeat', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            温度は年齢から決定的に導かれます（熱い粒子ほど昇り、冷えると落ち着きます）。グリッドの密度場・圧力投影・燃焼は解かない粒子側ソルバです。
          </div>
        </>
      )}
    </div>

    {/* Pyro Grid (Phase CA/CB): atlas grid solver — density /
        temperature / pressure projection on a real 3D grid, fog
        feed, particle coupling, vorticity, combustion. */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Phlox Grid （グリッドソルバ）" value={config.gpgpuPyroGridEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuPyroGridEnabled', v)} />
      {config.gpgpuPyroGridEnabled && (
        <>
          <Toggle
            label="Grid Resolution （解像度）"
            value={config.gpgpuPyroGridResolution}
            options={[{ label: 'Auto', val: 0 }, { label: '32³', val: 32 }, { label: '48³', val: 48 }, { label: '64³', val: 64 }, { label: '96³', val: 96 }]}
            onChange={(v) => updateConfig('gpgpuPyroGridResolution', v)}
          />
          <Slider label="Jacobi Iterations （圧力反復）" value={config.gpgpuPyroGridJacobiIterations} min={0} max={32} step={1} onChange={(v) => updateConfig('gpgpuPyroGridJacobiIterations', v)} />
          <Slider label="Grid Blend （PIC↔FLIP結合）" value={config.gpgpuPyroGridBlend} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPyroGridBlend', v)} />
          <Slider label="Grid Transfer （結合の移転率）" value={config.gpgpuPyroGridTransfer} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPyroGridTransfer', v)} />
          <Slider label="Vorticity ε （渦度閉じ込め）" value={config.gpgpuPyroVorticityEpsilon} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuPyroVorticityEpsilon', v)} />
          <Slider label="Fuel Rate （燃焼）" value={config.gpgpuPyroFuelRate} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuPyroFuelRate', v)} />
          <Slider label="Radiative Cooling （放射冷却）" value={config.gpgpuPyroRadiativeCooling} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuPyroRadiativeCooling', v)} />
          <PyroSourcesRow config={config} updateConfig={updateConfig} />
          <Toggle
            label="Volume Render （密度場の描画）"
            value={config.gpgpuPyroVolumeRender}
            options={[{ label: 'Fog （従来）', val: 'fog' }, { label: 'Raymarch', val: 'raymarch' }]}
            onChange={(v) => updateConfig('gpgpuPyroVolumeRender', v)}
          />
          {config.gpgpuPyroVolumeRender === 'raymarch' && (
            <>
              <Slider label="Volume Steps （0=ティア既定）" value={config.gpgpuPyroVolumeSteps} min={0} max={64} step={1} onChange={(v) => updateConfig('gpgpuPyroVolumeSteps', v)} />
              <Slider label="Volume Density （消散）" value={config.gpgpuPyroVolumeDensity} min={0} max={8} step={0.05} onChange={(v) => updateConfig('gpgpuPyroVolumeDensity', v)} />
              <Slider label="Volume Shadow Steps （自己遮蔽）" value={config.gpgpuPyroVolumeShadowSteps} min={0} max={8} step={1} onChange={(v) => updateConfig('gpgpuPyroVolumeShadowSteps', v)} />
              <Slider label="Volume Multi-Scatter （多重散乱近似・基-7）" value={config.gpgpuPyroVolumeMultiScatter} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuPyroVolumeMultiScatter', v)} />
              <Slider label="Volume Phase G （位相関数・基-7）" value={config.gpgpuPyroVolumePhaseG} min={-0.9} max={0.9} step={0.05} onChange={(v) => updateConfig('gpgpuPyroVolumePhaseG', v)} />
            </>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            密度・温度をフォグ層へ供給し（レイヤー側の Phlox 量で効きます）、粒子結合は Blend が 0 より大きいときだけ働きます。ε と燃料は 0 で従来同一です。Raymarch はグリッドの密度場そのものをドメイン箱の視線積分で描く経路で、ステップ数はグリッド解像度とは独立に効きます（既定は Fog で従来同一）。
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

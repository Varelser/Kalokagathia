import React from 'react';

import type { GlobalDisplayEffectsSharedProps, GlobalDisplayScriptBakeSectionProps } from './controlPanelGlobalDisplayEffectsShared';
import { GlobalDisplayGpgpuAdvancedRenderSection } from './controlPanelGlobalDisplayGpgpuAdvancedRender';
import { PbrLightsRow } from './controlPanelPbrLightsRow';
import { GlobalDisplayGpgpuForcesSection } from './controlPanelGlobalDisplayGpgpuForces';
import { GlobalDisplayGpgpuParticleRulesSection } from './controlPanelGlobalDisplayGpgpuParticleRules';
import { GlobalDisplayGpgpuTrailsSection } from './controlPanelGlobalDisplayGpgpuTrails';
import { Slider, Toggle } from './controlPanelParts';
import { resolveDistributionOps } from '../lib/gpgpuDistribution';
import { parsePlacementSpec, type PlacementSpec } from '../lib/gpgpuPlacement';
import {
  MODULE_STACK_IDS,
  MODULE_STACK_LABELS,
  parseModuleStack,
  serializeModuleStack,
  type ModuleStackEntry,
  type ModuleStackId,
} from '../lib/gpgpuModuleStack';
import { MATERIAL_STYLES } from '../lib/materialGrammar';
import {
  MATERIAL_LAYER_MASK_KINDS,
  MATERIAL_LAYERS_MAX,
  parseMaterialLayers,
  serializeMaterialLayers,
  type MaterialLayerDef,
} from '../lib/gpgpuMaterialLayers';
import {
  NEURAL_MATERIAL_PRESETS,
  getNeuralMaterialPreset,
  parseNeuralMaterials,
  serializeNeuralMaterials,
  unpackNeuralMaterialDef,
} from '../lib/gpgpuNeuralMaterial';
import { useT } from '../lib/i18n';

/** Distribution operators + shader seed (Grammar 2.0 stage 2,
 *  B5): the operator layer over the shape law (JSON list,
 *  draft + Apply like the B1 field editor) and the opt-in
 *  seed that reaches the respawn hash draws. Both are inert
 *  at their defaults ('' / 0): the placement stays legacy. */

function defaultPlacementSpec(): PlacementSpec {
  return {
    kind: 'ring', spacing: 1, nx: 0, ny: 0, nz: 0,
    radius: 1, y: 0, phase: 0, arc: 1,
    svg: '', subpathMode: 'proportional',
  };
}

/**
 * Placement block (PLACEMENT-WIRE): the authored placement
 * description (gpgpuPlacement) — one operator (grid / ring /
 * path / surface) whose resolved point set becomes the
 * emission cloud while the emission source is 'placement'.
 * The draft is local so a path description without its SVG
 * text yet is not lost when the value cannot parse; it
 * commits automatically as soon as the grammar accepts it.
 */
const PlacementBlock: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const [draft, setDraft] = React.useState<PlacementSpec | null>(null);
  const [dirty, setDirty] = React.useState(false);
  React.useEffect(() => {
    if (!dirty) setDraft(parsePlacementSpec(config.gpgpuPlacement));
  }, [config.gpgpuPlacement, dirty]);
  const update = (next: PlacementSpec | null) => {
    setDraft(next);
    const raw = next ? JSON.stringify(next) : '';
    if (!next || parsePlacementSpec(raw)) {
      setDirty(false);
      updateConfig('gpgpuPlacement', raw);
    } else {
      setDirty(true);
    }
  };
  if (!draft) {
    return (
      <div className="mt-1">
        <button
          type="button"
          onClick={() => update(defaultPlacementSpec())}
          className="rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10"
        >
          配置を作成
        </button>
        {config.gpgpuPlacement !== '' && (
          <div className="mt-1 text-[9px] text-amber-200/85">現在の配置記述は解釈できません（初期配置は従来の形状法則のままです）。</div>
        )}
      </div>
    );
  }
  return (
    <div className="mt-1">
      <Toggle
        label="Placement Kind （配置の演算子）"
        value={draft.kind}
        options={[
          { label: 'Grid', val: 'grid' as const },
          { label: 'Ring', val: 'ring' as const },
          { label: 'Path', val: 'path' as const },
          { label: 'Surface', val: 'surface' as const },
        ]}
        onChange={(v) => update({ ...draft, kind: v })}
      />
      {draft.kind === 'grid' && (
        <>
          <Slider label="Spacing （間隔）" value={draft.spacing} min={0.05} max={5} step={0.05} onChange={(v) => update({ ...draft, spacing: v })} />
          <Slider label="NX （0=自動）" value={draft.nx} min={0} max={64} step={1} onChange={(v) => update({ ...draft, nx: Math.round(v) })} />
          <Slider label="NY （0=自動）" value={draft.ny} min={0} max={64} step={1} onChange={(v) => update({ ...draft, ny: Math.round(v) })} />
          <Slider label="NZ （0=自動）" value={draft.nz} min={0} max={64} step={1} onChange={(v) => update({ ...draft, nz: Math.round(v) })} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">3軸とも指定した場合は NX×NY×NZ がそのまま点の総数になります（プール数と一致しないと解決できません）。</div>
        </>
      )}
      {draft.kind === 'ring' && (
        <>
          <Slider label="Radius （半径）" value={draft.radius} min={0.1} max={5} step={0.05} onChange={(v) => update({ ...draft, radius: v })} />
          <Slider label="Y （高さ）" value={draft.y} min={-3} max={3} step={0.05} onChange={(v) => update({ ...draft, y: v })} />
          <Slider label="Phase （開始角）" value={draft.phase} min={0} max={6.283} step={0.05} onChange={(v) => update({ ...draft, phase: v })} />
          <Slider label="Arc （弧の割合）" value={draft.arc} min={0.05} max={1} step={0.05} onChange={(v) => update({ ...draft, arc: v })} />
        </>
      )}
      {draft.kind === 'path' && (
        <>
          <textarea
            value={draft.svg}
            onChange={(event) => update({ ...draft, svg: event.target.value })}
            placeholder="SVG 文書（パスを含む）"
            rows={3}
            className="w-full rounded bg-black/40 border border-white/15 px-1.5 py-1 font-mono text-[10px] outline-none focus:border-white/40"
          />
          <Toggle
            label="Subpath Mode"
            value={draft.subpathMode}
            options={[
              { label: 'Proportional', val: 'proportional' as const },
              { label: 'Even', val: 'even' as const },
              { label: 'First', val: 'first' as const },
            ]}
            onChange={(v) => update({ ...draft, subpathMode: v })}
          />
        </>
      )}
      {draft.kind === 'surface' && (
        <>
          <Slider label="Radius （半径）" value={draft.radius} min={0.1} max={5} step={0.05} onChange={(v) => update({ ...draft, radius: v })} />
          <Slider label="Y （中心の高さ）" value={draft.y} min={-3} max={3} step={0.05} onChange={(v) => update({ ...draft, y: v })} />
        </>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {dirty && <span className="text-[9px] text-amber-200/85">記述がまだ解釈できません（SVG を入れると自動で適用されます）。</span>}
        <button
          type="button"
          onClick={() => update(null)}
          className="rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10"
        >
          配置を解除
        </button>
      </div>
    </div>
  );
};

const DistributionSection: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const t = useT();
  const [distDraft, setDistDraft] = React.useState<string | null>(null);
  const resolvedOps = resolveDistributionOps(config);
  return (
    <>
      <div className="mb-2 mt-3 text-[10px] uppercase tracking-widest font-medium opacity-70">{t('global.gpgpu.distributionHeading')}</div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpu.distributionNote', { count: resolvedOps.length })}
      </div>
      <textarea
        value={distDraft ?? config.gpgpuEmitDistribution}
        onChange={(event) => setDistDraft(event.target.value)}
        spellCheck={false}
        rows={3}
        className="mt-1 w-full rounded bg-black/40 border border-white/15 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
        placeholder={'[{"op":"power","a":0.5},{"op":"stratify","a":4}]'}
      />
      {distDraft !== null && distDraft !== config.gpgpuEmitDistribution && (
        <button
          type="button"
          onClick={() => { updateConfig('gpgpuEmitDistribution', distDraft); setDistDraft(null); }}
          className="mt-1 rounded border border-white/25 px-2 py-1 text-[10px] text-white/85 hover:border-white/50"
        >
          {t('global.gpgpu.applyOperators')}
        </button>
      )}
      <Slider label={t('global.gpgpu.shaderSeed')} value={config.gpgpuShaderSeed} min={0} max={1000} step={1} onChange={(v) => updateConfig('gpgpuShaderSeed', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('global.gpgpu.shaderSeedNote')}
      </div>
    </>
  );
};

/**
 * Module stack section (unit MODULE-STACK): the emission
 * stage's composition as an ordered list of module rows.
 * While a stack is authored it is the composition — an
 * unlisted or disabled stage resolves off at the emission
 * assembly; the stack never turns a part on by itself.
 * No stack = the legacy fixed composition.
 */
const ModuleStackSection: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const entries = React.useMemo(() => parseModuleStack(config.gpgpuModuleStack ?? ''), [config.gpgpuModuleStack]);
  const save = (next: ModuleStackEntry[]) => updateConfig('gpgpuModuleStack', serializeModuleStack(next));
  const move = (index: number, delta: number) => {
    const next = [...entries];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item);
    save(next);
  };
  const missing = MODULE_STACK_IDS.filter((id) => !entries.some((e) => e.id === id));
  return (
    <div className="mb-2 rounded border border-white/10 bg-white/5 p-2">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Module Stack （モジュールスタック — 放出段の構成）</div>
      {entries.length === 0 && (
        <div className="flex items-center gap-2">
          <span className="flex-1 text-[10px] text-white/50">未設定（従来の固定構成）</span>
          <button
            type="button"
            onClick={() => save(MODULE_STACK_IDS.map((id) => ({ id, enabled: true })))}
            className="rounded border border-white/25 px-2 py-1 text-[9px] uppercase tracking-widest text-white/75 hover:bg-white/10"
          >
            スタックを作成
          </button>
        </div>
      )}
      {entries.map((entry, index) => (
        <div key={entry.id} className="mb-1 flex items-center gap-2">
          <label className="flex flex-1 items-center gap-1 text-[11px] text-white/85">
            <input
              type="checkbox"
              checked={entry.enabled}
              onChange={(e) => save(entries.map((en, i) => (i === index ? { ...en, enabled: e.target.checked } : en)))}
            />
            {MODULE_STACK_LABELS[entry.id]}
          </label>
          <button type="button" disabled={index === 0} onClick={() => move(index, -1)} className="rounded border border-white/25 px-2 py-0.5 text-[10px] text-white/80 hover:bg-white/10 disabled:opacity-30">▲</button>
          <button type="button" disabled={index === entries.length - 1} onClick={() => move(index, 1)} className="rounded border border-white/25 px-2 py-0.5 text-[10px] text-white/80 hover:bg-white/10 disabled:opacity-30">▼</button>
          <button type="button" onClick={() => save(entries.filter((_, i) => i !== index))} className="rounded border border-white/25 px-2 py-0.5 text-[9px] uppercase tracking-widest text-white/70 hover:bg-white/10">外す</button>
        </div>
      ))}
      {entries.length > 0 && (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          {missing.map((id: ModuleStackId) => (
            <button key={id} type="button" onClick={() => save([...entries, { id, enabled: true }])} className="rounded border border-white/25 px-2 py-1 text-[9px] text-white/75 hover:bg-white/10">
              + {MODULE_STACK_LABELS[id]}
            </button>
          ))}
          <button type="button" onClick={() => save([])} className="rounded border border-white/25 px-2 py-1 text-[9px] uppercase tracking-widest text-white/70 hover:bg-white/10">スタックを消す</button>
        </div>
      )}
      <p className="mt-1 text-[9px] leading-relaxed text-white/40">
        スタックがある間は、それが放出段の構成です。列に無い・無効の段は、その段自身の設定が入っていても組み立てから外れます。スタックが段を勝手に有効にすることはありません（設定キー gpgpuModuleStack）。
      </p>
    </div>
  );
};

/**
 * Material layers section (unit MATERIAL-LAYER-STACK):
 * the layer composition over the PBR resolution, authored
 * as a bottom-up list. Collapsed to its summary by
 * default. The composition folds at resolveLayeredPbrMaterial;
 * masks are authored here as descriptors (see
 * lib/gpgpuMaterialLayers.ts for what is consumed).
 */
const MaterialLayersSection: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const [open, setOpen] = React.useState(false);
  const layers = React.useMemo(() => parseMaterialLayers(config.gpgpuMaterialLayers ?? ''), [config.gpgpuMaterialLayers]);
  const save = (next: MaterialLayerDef[]) => updateConfig('gpgpuMaterialLayers', serializeMaterialLayers(next));
  const patch = (index: number, p: Partial<MaterialLayerDef>) =>
    save(layers.map((l, i) => (i === index ? { ...l, ...p } : l)));
  const selectClass = 'cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1 text-[10px] text-white/90 outline-none focus:border-white/40';
  const numClass = 'w-16 rounded bg-black/40 border border-white/15 px-1.5 py-1 text-[10px] outline-none focus:border-white/40';
  return (
    <div className="mt-3 border-t border-white/10 pt-3">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center justify-between text-left">
        <span className="text-[10px] uppercase tracking-widest font-medium opacity-70">Material Layers （材料レイヤー）</span>
        <span className="text-[9px] text-white/50">{layers.length > 0 ? `${layers.length} 層` : '未設定（単層）'} {open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="mt-2">
          {layers.map((layer, index) => (
            <div key={index} className="mb-2 rounded border border-white/10 p-2">
              <div className="mb-1 flex items-center gap-2">
                <input
                  value={layer.name}
                  onChange={(e) => patch(index, { name: e.target.value })}
                  className="min-w-0 flex-1 rounded bg-black/40 border border-white/15 px-1.5 py-1 text-[10px] outline-none focus:border-white/40"
                />
                <button type="button" onClick={() => save(layers.filter((_, i) => i !== index))} className="rounded border border-white/25 px-2 py-1 text-[9px] uppercase tracking-widest text-white/70 hover:bg-white/10">削除</button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={layer.style ?? ''}
                  onChange={(e) => patch(index, { style: e.target.value === '' ? undefined : (e.target.value as MaterialLayerDef['style']) })}
                  className={selectClass}
                >
                  <option value="">スタイルなし</option>
                  {MATERIAL_STYLES.map((s) => (<option key={s} value={s}>{s}</option>))}
                </select>
                <label className="flex items-center gap-1 text-[10px] text-white/70">
                  色
                  <input type="color" value={layer.baseColor ?? '#9e9ea3'} onChange={(e) => patch(index, { baseColor: e.target.value })} className="h-6 w-9 cursor-pointer rounded border border-white/15 bg-white/5" />
                </label>
                <label className="flex items-center gap-1 text-[10px] text-white/70">
                  不透明度
                  <input type="number" min={0} max={1} step={0.05} value={layer.opacity} onChange={(e) => patch(index, { opacity: Number(e.target.value) })} className={numClass} />
                </label>
                <label className="flex items-center gap-1 text-[10px] text-white/70">
                  金属
                  <input type="number" min={0} max={1} step={0.05} value={layer.metallic ?? ''} placeholder="—" onChange={(e) => patch(index, { metallic: e.target.value === '' ? undefined : Number(e.target.value) })} className={numClass} />
                </label>
                <label className="flex items-center gap-1 text-[10px] text-white/70">
                  粗さ
                  <input type="number" min={0} max={1} step={0.05} value={layer.roughness ?? ''} placeholder="—" onChange={(e) => patch(index, { roughness: e.target.value === '' ? undefined : Number(e.target.value) })} className={numClass} />
                </label>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <select
                  value={layer.mask?.kind ?? 'none'}
                  onChange={(e) => {
                    const kind = e.target.value;
                    patch(index, { mask: kind === 'none' ? undefined : { kind: kind as NonNullable<MaterialLayerDef['mask']>['kind'], threshold: layer.mask?.threshold ?? 0.5, invert: layer.mask?.invert ?? false } });
                  }}
                  className={selectClass}
                >
                  {MATERIAL_LAYER_MASK_KINDS.map((k) => (<option key={k} value={k}>{k === 'none' ? 'マスクなし' : `マスク: ${k}`}</option>))}
                </select>
                {layer.mask && (
                  <label className="flex items-center gap-1 text-[10px] text-white/70">
                    閾値
                    <input type="number" min={0} max={1} step={0.05} value={layer.mask.threshold} onChange={(e) => patch(index, { mask: { ...layer.mask!, threshold: Number(e.target.value) } })} className={numClass} />
                  </label>
                )}
                <select
                  value={layer.anchor ?? ''}
                  onChange={(e) => patch(index, { anchor: e.target.value === '' ? undefined : e.target.value })}
                  className={selectClass}
                >
                  <option value="">アンカーなし（下の積み上げから）</option>
                  {layers.slice(0, index).map((l) => (<option key={l.name} value={l.name}>アンカー: {l.name}</option>))}
                </select>
                <label className="flex items-center gap-1 text-[10px] text-white/70">
                  <input type="checkbox" checked={!!layer.exposed} onChange={(e) => patch(index, { exposed: e.target.checked })} />
                  パラメータ公開
                </label>
              </div>
            </div>
          ))}
          <button
            type="button"
            disabled={layers.length >= MATERIAL_LAYERS_MAX}
            onClick={() => save([...layers, { name: `layer-${layers.length + 1}`, opacity: 1 }])}
            className="rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10 disabled:opacity-40"
          >
            レイヤーを追加
          </button>
          <p className="mt-1 text-[9px] leading-relaxed text-white/40">
            下から順に合成されます。層が指定しない項目は下の積み上げを引き継ぎます（アンカーで下の層の結果から始めることもできます）。マスクは記述として保持され、均一な材料の合成では未評価です（設定キー gpgpuMaterialLayers）。
          </p>
        </div>
      )}
    </div>
  );
};

/** Neural material particles (Batch 3 Unit 6 — candidate 5): opt-in
 *  cluster-level f16 latent + small MLP appearance definitions.
 *  Inert at default (false / ''), preserving legacy rendering. */
const NeuralMaterialSection: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const [open, setOpen] = React.useState(false);
  const enabled = config.gpgpuNeuralMaterialEnabled === true;
  const parsed = React.useMemo(
    () => parseNeuralMaterials(config.gpgpuNeuralMaterials ?? ''),
    [config.gpgpuNeuralMaterials],
  );
  const save = (next: typeof parsed.defs) => updateConfig('gpgpuNeuralMaterials', serializeNeuralMaterials(next));
  const addPreset = (presetId: string) => {
    const preset = getNeuralMaterialPreset(presetId);
    if (!preset) return;
    if (parsed.defs.some((d) => d.id === preset.id)) return;
    save([...parsed.defs, preset]);
  };
  return (
    <div className="mt-3 border-t border-white/10 pt-3">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center justify-between text-left">
        <span className="text-[10px] uppercase tracking-widest font-medium opacity-70">Neural Material （ニューラル質感）</span>
        <span className="text-[9px] text-white/50">
          {enabled ? `ON (${parsed.defs.length} 件)` : 'OFF（従来経路）'} {open ? '▲' : '▼'}
        </span>
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          <Toggle
            label="Neural Material Enabled"
            value={enabled}
            options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
            onChange={(v) => updateConfig('gpgpuNeuralMaterialEnabled', v)}
          />
          <div className="flex flex-wrap gap-1.5">
            {NEURAL_MATERIAL_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                disabled={parsed.defs.some((d) => d.id === p.id)}
                onClick={() => addPreset(p.id)}
                className="rounded border border-white/25 px-2 py-1 text-[9px] uppercase tracking-widest text-white/80 hover:bg-white/10 disabled:opacity-40"
              >
                + {p.name}
              </button>
            ))}
          </div>
          {parsed.defs.map((d) => {
            const { unpacked } = unpackNeuralMaterialDef(d);
            const kb = unpacked ? (unpacked.payloadBytes / 1024).toFixed(2) : '?';
            return (
              <div key={d.id} className="flex items-center justify-between rounded border border-white/10 px-2 py-1.5 text-[10px]">
                <div className="min-w-0">
                  <div className="font-medium text-white/90">{d.name}</div>
                  <div className="text-[9px] text-white/50">
                    {d.kind} / latent {d.latentDim}D × {d.clusters.length} クラスタ / f16 {kb} KB
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => save(parsed.defs.filter((x) => x.id !== d.id))}
                  className="rounded border border-white/25 px-2 py-0.5 text-[9px] text-white/70 hover:bg-white/10"
                >
                  削除
                </button>
              </div>
            );
          })}
          {parsed.issues.length > 0 && (
            <div className="text-[9px] text-amber-300/80">
              {parsed.issues[0]}
            </div>
          )}
          <p className="text-[9px] leading-relaxed text-white/40">
            粒子クラスタ単位の f16 latent＋小型 MLP で層状質感を評価します（基-17 精度規律準拠: 重み・latent は f16 保存、累積は f32 厳守。既定 OFF で既存挙動不変）。
          </p>
        </div>
      )}
    </div>
  );
};

export const GlobalDisplayGpgpuSection: React.FC<GlobalDisplayScriptBakeSectionProps> = ({
  config,
  stampScriptBakeOutputHash,
  updateConfig,
}) => {
  const t = useT();
  return (
  <>
    <div className="mt-5 rounded border border-white/10 bg-white/5 p-3">
      <div className="mb-3 text-[10px] uppercase tracking-widest font-bold text-white/70">GPGPU Layer (GPU Particles)</div>
      <Toggle
        label="GPGPU Enabled"
        value={config.gpgpuEnabled}
        options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
        onChange={(v) => updateConfig('gpgpuEnabled', v)}
      />
      {config.gpgpuEnabled && (
        <>
          <Toggle
            label="Compute Backend"
            value={config.gpgpuExecutionPreference}
            options={[
              { label: 'Auto', val: 'auto' },
              { label: 'WebGL', val: 'webgl' },
              { label: 'WebGPU', val: 'webgpu' },
            ]}
            onChange={(v) => updateConfig('gpgpuExecutionPreference', v)}
          />
          <div className="mt-2 text-[10px] leading-relaxed text-white/55">{t('global.gpgpu.webgpuFallback')}</div>
          <div className="mt-4 border-t border-white/10 pt-4">
            <Toggle
              label="Execution Diagnostics"
              value={config.executionDiagnosticsEnabled}
              options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
              onChange={(v) => updateConfig('executionDiagnosticsEnabled', v)}
            />
            {config.executionDiagnosticsEnabled && (
              <Toggle
                label="Verbose Diagnostics"
                value={config.executionDiagnosticsVerbose}
                options={[{ label: 'Verbose', val: true }, { label: 'Compact', val: false }]}
                onChange={(v) => updateConfig('executionDiagnosticsVerbose', v)}
              />
            )}
            <Toggle
              label="Hybrid SDF Surface"
              value={config.hybridSdfEnabled}
              options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
              onChange={(v) => updateConfig('hybridSdfEnabled', v)}
            />
            <Toggle
              label="Hybrid Patch Surface"
              value={config.hybridPatchEnabled}
              options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
              onChange={(v) => updateConfig('hybridPatchEnabled', v)}
            />
            <Toggle
              label="Hybrid Fiber Field"
              value={config.hybridFiberEnabled}
              options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
              onChange={(v) => updateConfig('hybridFiberEnabled', v)}
            />
            <Toggle
              label="Hybrid Granular Field"
              value={config.hybridGranularEnabled}
              options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
              onChange={(v) => updateConfig('hybridGranularEnabled', v)}
            />
            <Toggle
              label="Hybrid Membrane Surface"
              value={config.hybridMembraneEnabled}
              options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
              onChange={(v) => updateConfig('hybridMembraneEnabled', v)}
            />
          </div>
          <Slider label="Particle Count" value={config.gpgpuCount} min={1024} max={10000000} step={1024} onChange={(v) => updateConfig('gpgpuCount', v)} />
          <Toggle
            label="Emit Shape"
            value={config.gpgpuEmitShape}
            options={[
              { label: 'Sphere', val: 'sphere' }, { label: 'Shell', val: 'shell' },
              { label: 'Disc', val: 'disc' },   { label: 'Ring', val: 'ring' },
              { label: 'Box', val: 'box' },     { label: 'Cone', val: 'cone' },
              { label: 'Light', val: 'light' },
            ]}
            onChange={(v) => updateConfig('gpgpuEmitShape', v)}
          />
          {config.gpgpuEmitShape === 'light' && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.gpgpu.lightShapeNote')}
            </div>
          )}
          <Toggle
            label="Respawn Shape"
            value={config.gpgpuRespawnShape}
            options={[
              { label: 'Auto', val: 'auto' },
              { label: 'Sphere', val: 'sphere' }, { label: 'Shell', val: 'shell' },
              { label: 'Disc', val: 'disc' },   { label: 'Ring', val: 'ring' },
              { label: 'Box', val: 'box' },     { label: 'Cone', val: 'cone' },
              { label: 'Light', val: 'light' },
            ]}
            onChange={(v) => updateConfig('gpgpuRespawnShape', v)}
          />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpu.respawnShapeNote')}
          </div>
          <DistributionSection config={config} updateConfig={updateConfig} />
          <div className="mb-2 mt-3 text-[10px] uppercase tracking-widest font-medium opacity-70">Emitter Frame</div>
          <Slider label="Emitter Pos X" value={config.gpgpuEmitterPosX} min={-300} max={300} step={5} onChange={(v) => updateConfig('gpgpuEmitterPosX', v)} />
          <Slider label="Emitter Pos Y" value={config.gpgpuEmitterPosY} min={-300} max={300} step={5} onChange={(v) => updateConfig('gpgpuEmitterPosY', v)} />
          <Slider label="Emitter Pos Z" value={config.gpgpuEmitterPosZ} min={-300} max={300} step={5} onChange={(v) => updateConfig('gpgpuEmitterPosZ', v)} />
          <Slider label="Emitter Rot X" value={config.gpgpuEmitterRotX} min={-180} max={180} step={5} onChange={(v) => updateConfig('gpgpuEmitterRotX', v)} />
          <Slider label="Emitter Rot Y" value={config.gpgpuEmitterRotY} min={-180} max={180} step={5} onChange={(v) => updateConfig('gpgpuEmitterRotY', v)} />
          <Slider label="Emitter Rot Z" value={config.gpgpuEmitterRotZ} min={-180} max={180} step={5} onChange={(v) => updateConfig('gpgpuEmitterRotZ', v)} />
          <Slider label="Emitter Scale" value={config.gpgpuEmitterScale} min={0.1} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuEmitterScale', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpu.emitterFrameNote')}
          </div>
          <div className="mb-2 mt-3 text-[10px] uppercase tracking-widest font-medium opacity-70">{t('global.gpgpu.emitterVelHeading')}</div>
          <Toggle
            label="Initial Velocity Mode"
            value={config.gpgpuEmitterVelMode}
            options={[
              { label: 'Cube', val: 'cube' },
              { label: 'Directed', val: 'directed' },
            ]}
            onChange={(v) => updateConfig('gpgpuEmitterVelMode', v)}
          />
          {config.gpgpuEmitterVelMode === 'directed' && (
            <>
              <Slider label="Vel Dir X" value={config.gpgpuEmitterVelDirX} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuEmitterVelDirX', v)} />
              <Slider label="Vel Dir Y" value={config.gpgpuEmitterVelDirY} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuEmitterVelDirY', v)} />
              <Slider label="Vel Dir Z" value={config.gpgpuEmitterVelDirZ} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuEmitterVelDirZ', v)} />
              <Slider label={t('global.gpgpu.velSpeed')} value={config.gpgpuEmitterVelSpeed} min={0} max={50} step={0.1} onChange={(v) => updateConfig('gpgpuEmitterVelSpeed', v)} />
              <Slider label={t('global.gpgpu.velSpread')} value={config.gpgpuEmitterVelSpread} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuEmitterVelSpread', v)} />
            </>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpu.emitterVelNote')}
          </div>
          <div className="mb-2 mt-3 text-[10px] uppercase tracking-widest font-medium opacity-70">{t('global.gpgpu.emissionSourceHeading')}</div>
          <ModuleStackSection config={config} updateConfig={updateConfig} />
          <Toggle
            label="Emit Source"
            value={config.gpgpuEmitSource}
            options={[
              { label: 'Shape', val: 'shape' },
              { label: 'Morph Cloud', val: 'morph' },
              { label: 'Bitmap', val: 'bitmap' },
              { label: 'Path', val: 'path' },
              { label: 'Shape Stack', val: 'stack' },
              { label: 'Placement', val: 'placement' },
            ]}
            onChange={(v) => updateConfig('gpgpuEmitSource', v)}
          />
          {config.gpgpuEmitSource === 'stack' && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              形状スタック（gpgpuShapeStack）の解決した点集合が初期雲になります。スタックの著述は形状の著述ウィンドウの「形状スタック」節で行います。解決できない記述（未設定・解釈不能・テキスト源のフォント未読込）の間は、初期配置は従来の形状法則のままで、リスポーン雲は発行されません。
            </div>
          )}
          {config.gpgpuEmitSource === 'placement' && (
            <>
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                配置文法（gpgpuPlacement）の解決した点集合が初期雲になります。解決できない記述（未設定・解釈不能・グリッドの総数がプール数と不一致）の間は、初期配置は従来の形状法則のままで、リスポーン雲は発行されません。
              </div>
              <PlacementBlock config={config} updateConfig={updateConfig} />
            </>
          )}
          {config.gpgpuEmitSource === 'bitmap' && (
            <>
              <Slider label="Bitmap Threshold" value={config.gpgpuEmitBitmapThreshold} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuEmitBitmapThreshold', v)} />
              <Slider label="Bitmap Depth" value={config.gpgpuEmitBitmapDepth} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuEmitBitmapDepth', v)} />
              <Toggle
                label="Bitmap Invert"
                value={config.gpgpuEmitBitmapInvert}
                options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                onChange={(v) => updateConfig('gpgpuEmitBitmapInvert', v)}
              />
            </>
          )}
          {config.gpgpuEmitSource === 'path' && (
            <Slider label={t('global.gpgpu.pathSpeed')} value={config.gpgpuEmitPathSpeed} min={0} max={50} step={0.5} onChange={(v) => updateConfig('gpgpuEmitPathSpeed', v)} />
          )}
          <Toggle
            label={t('global.gpgpu.emitMask')}
            value={config.gpgpuEmitMaskEnabled}
            options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
            onChange={(v) => updateConfig('gpgpuEmitMaskEnabled', v)}
          />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpu.emissionSourceNote')}
          </div>
          <div className="mb-2 mt-3 text-[10px] uppercase tracking-widest font-medium opacity-70">Secondary Emission （二次放出 — 泡・飛沫の生成文法）</div>
          <div className="mb-1 text-[9px] font-medium uppercase tracking-wider opacity-60">Secondary Emission Rules (JSON)</div>
          <textarea
            value={config.gpgpuSecondaryEmission}
            onChange={(e) => updateConfig('gpgpuSecondaryEmission', e.target.value)}
            placeholder='{"rules":[{"perParent":2,"sdfMaxDist":1.5}]}'
            rows={3}
            spellCheck={false}
            className="mb-2 w-full rounded border border-white/15 bg-black/30 px-2 py-1.5 font-mono text-[10px] leading-relaxed text-white/85 placeholder:text-white/25 focus:border-white/35 focus:outline-none"
          />
          <Slider label="Secondary Speed Min （親の速度の閾値）" value={config.gpgpuSecondarySpeedMin} min={0} max={50} step={0.5} onChange={(v) => updateConfig('gpgpuSecondarySpeedMin', v)} />
          <Slider label="Secondary Age Min （親の年齢の閾値）" value={config.gpgpuSecondaryAgeMin} min={0} max={60} step={0.5} onChange={(v) => updateConfig('gpgpuSecondaryAgeMin', v)} />
          <Slider label="Secondary Life （子の寿命）" value={config.gpgpuSecondaryLife} min={0.1} max={60} step={0.1} onChange={(v) => updateConfig('gpgpuSecondaryLife', v)} />
          <Slider label="Secondary Spread （子の初速の散らばり）" value={config.gpgpuSecondarySpread} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuSecondarySpread', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            二次放出は親粒子から泡・飛沫の二次粒子を生む生成文法です（kin の生成とは別の家）。条件（速度・年齢の閾値、ルールの sdfMaxDist は SDF 面からの距離）を満たした親から、ルールの perParent 件ずつ子をベイクのプール先頭へ供給します。子の残り寿命は Secondary Life で年齢レーンに乗ります。空欄は従来同一です。
          </div>
          <Slider label="Gravity" value={config.gpgpuGravity} min={0} max={2} step={0.01} onChange={(v) => updateConfig('gpgpuGravity', v)} />
          <Slider label="Turbulence" value={config.gpgpuTurbulence} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuTurbulence', v)} />
          <Slider label="Bounce" value={config.gpgpuBounce} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuBounce', v)} />
          <Slider label="Boundary Radius" value={config.gpgpuBounceRadius} min={10} max={500} step={5} onChange={(v) => updateConfig('gpgpuBounceRadius', v)} />
          <Slider label="Seed" value={config.gpgpuSeed} min={0} max={999} step={1} onChange={(v) => updateConfig('gpgpuSeed', v)} />
          <Slider label="Particle Size" value={config.gpgpuSize} min={0.5} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuSize', v)} />
          <Slider label="Speed" value={config.gpgpuSpeed} min={0.1} max={5} step={0.1} onChange={(v) => updateConfig('gpgpuSpeed', v)} />
          <Slider label={t('global.gpgpu.timeScale')} value={config.timeScale} min={-2} max={3} step={0.05} onChange={(v) => updateConfig('timeScale', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpu.timeScaleNote')}
          </div>
          <Slider label="Opacity" value={config.gpgpuOpacity} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuOpacity', v)} />
          <Toggle label="Density Compensation" value={config.gpgpuDensityCompEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuDensityCompEnabled', v)} />
          {config.gpgpuDensityCompEnabled && (
            <Slider label="Density Target ρ" value={config.gpgpuDensityCompTarget} min={0.05} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuDensityCompTarget', v)} />
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {t('global.gpgpu.densityCompNote')}
          </div>
          <div className="mb-4">
            <div className="mb-2 text-[10px] uppercase tracking-widest font-medium opacity-70">GPGPU Color</div>
            <div className="flex items-center gap-3">
              <input
                type="color"
                value={config.gpgpuColor}
                onChange={(e) => updateConfig('gpgpuColor', e.target.value)}
                className="h-8 w-12 cursor-pointer rounded border border-white/20 bg-transparent p-0.5"
              />
              <span className="font-mono text-[10px] opacity-60">{config.gpgpuColor.toUpperCase()}</span>
              <button onClick={() => updateConfig('gpgpuColor', '#88aaff')} className="ml-auto rounded border border-white/15 bg-white/5 px-2 py-1 text-[9px] uppercase hover:bg-white/10">Reset</button>
            </div>
          </div>
          <div className="mb-4 rounded border border-white/10 bg-white/5 p-3">
            <div className="mb-2 text-[10px] uppercase tracking-widest font-medium opacity-70">GPGPU Light (3D)</div>
            <Toggle
              label="Light Enabled"
              value={config.gpgpuLightEnabled}
              options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
              onChange={(v) => updateConfig('gpgpuLightEnabled', v)}
            />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              {t('global.gpgpu.lightNote')}
            </div>
            {(config.gpgpuLightEnabled || config.gpgpuEmitShape === 'light') && (
              <>
                <Slider label="Light Pos X" value={config.gpgpuLightPosX} min={-300} max={300} step={5} onChange={(v) => updateConfig('gpgpuLightPosX', v)} />
                <Slider label="Light Pos Y" value={config.gpgpuLightPosY} min={-300} max={300} step={5} onChange={(v) => updateConfig('gpgpuLightPosY', v)} />
                <Slider label="Light Pos Z" value={config.gpgpuLightPosZ} min={-300} max={300} step={5} onChange={(v) => updateConfig('gpgpuLightPosZ', v)} />
              </>
            )}
            {config.gpgpuLightEnabled && (
              <>
                <Slider label="Light Intensity" value={config.gpgpuLightIntensity} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuLightIntensity', v)} />
                <Slider label="Light Radius" value={config.gpgpuLightRadius} min={0} max={500} step={1} onChange={(v) => updateConfig('gpgpuLightRadius', v)} />
                <Toggle
                  label="Cone (Spotlight)"
                  value={config.gpgpuLightConeEnabled}
                  options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                  onChange={(v) => updateConfig('gpgpuLightConeEnabled', v)}
                />
                {config.gpgpuLightConeEnabled && (
                  <>
                    <Slider label="Cone Angle (deg)" value={config.gpgpuLightConeAngleDeg} min={0} max={180} step={1} onChange={(v) => updateConfig('gpgpuLightConeAngleDeg', v)} />
                    <Slider label="Cone Dir X" value={config.gpgpuLightDirX} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuLightDirX', v)} />
                    <Slider label="Cone Dir Y" value={config.gpgpuLightDirY} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuLightDirY', v)} />
                    <Slider label="Cone Dir Z" value={config.gpgpuLightDirZ} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuLightDirZ', v)} />
                  </>
                )}
              </>
            )}
            <div className="mt-3 border-t border-white/10 pt-3">
              <div className="mb-2 text-[10px] uppercase tracking-widest font-medium opacity-70">Light Units 2-4 (E4)</div>
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpu.lightUnitsNote')}
              </div>
              {([2, 3, 4] as const).map((n) => {
                const p = `gpgpuLight${n}` as 'gpgpuLight2' | 'gpgpuLight3' | 'gpgpuLight4';
                const rec = config as unknown as Record<string, number | boolean>;
                const enabled = rec[`${p}Enabled`] === true;
                return (
                  <div key={n} className="mt-2">
                    <Toggle
                      label={`Light Unit ${n}`}
                      value={enabled}
                      options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                      onChange={(v) => updateConfig(`${p}Enabled` as never, v as never)}
                    />
                    {enabled && (
                      <>
                        <Slider label={`Unit ${n} Pos X`} value={rec[`${p}PosX`] as number} min={-300} max={300} step={5} onChange={(v) => updateConfig(`${p}PosX` as never, v as never)} />
                        <Slider label={`Unit ${n} Pos Y`} value={rec[`${p}PosY`] as number} min={-300} max={300} step={5} onChange={(v) => updateConfig(`${p}PosY` as never, v as never)} />
                        <Slider label={`Unit ${n} Pos Z`} value={rec[`${p}PosZ`] as number} min={-300} max={300} step={5} onChange={(v) => updateConfig(`${p}PosZ` as never, v as never)} />
                        <Slider label={`Unit ${n} Intensity`} value={rec[`${p}Intensity`] as number} min={0} max={4} step={0.05} onChange={(v) => updateConfig(`${p}Intensity` as never, v as never)} />
                        <Slider label={`Unit ${n} Radius`} value={rec[`${p}Radius`] as number} min={0} max={500} step={1} onChange={(v) => updateConfig(`${p}Radius` as never, v as never)} />
                      </>
                    )}
                  </div>
                );
              })}
              <div className="mt-2">
                <Toggle
                  label={t('global.gpgpu.emitLightUnit')}
                  value={config.gpgpuEmitLightUnit}
                  options={[{ label: '1', val: 1 }, { label: '2', val: 2 }, { label: '3', val: 3 }, { label: '4', val: 4 }]}
                  onChange={(v) => updateConfig('gpgpuEmitLightUnit', v)}
                />
                <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                  {t('global.gpgpu.emitLightUnitNote')}
                </div>
              </div>
            </div>
            <div className="mt-3 border-t border-white/10 pt-3">
              <div className="mb-2 text-[10px] uppercase tracking-widest font-medium opacity-70">Light Volume / Trail (Phase Y)</div>
              <Toggle
                label={t('global.gpgpu.volumeEnabled')}
                value={config.gpgpuLightVolumeEnabled}
                options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                onChange={(v) => updateConfig('gpgpuLightVolumeEnabled', v)}
              />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpu.volumeNote')}
              </div>
              {config.gpgpuLightVolumeEnabled && (
                <>
                  <Toggle
                    label="Volume Shape"
                    value={config.gpgpuLightVolumeShape}
                    options={[{ label: 'Cone', val: 'cone' as const }, { label: 'Sphere', val: 'sphere' as const }]}
                    onChange={(v) => updateConfig('gpgpuLightVolumeShape', v)}
                  />
                  <Slider label="Volume Intensity" value={config.gpgpuLightVolumeIntensity} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuLightVolumeIntensity', v)} />
                  <Slider label="Volume Length / Radius" value={config.gpgpuLightVolumeLength} min={0} max={500} step={5} onChange={(v) => updateConfig('gpgpuLightVolumeLength', v)} />
                  {config.gpgpuLightVolumeShape === 'cone' && (
                    <Slider label={t('global.gpgpu.volumeAngle')} value={config.gpgpuLightVolumeAngle} min={1} max={89} step={1} onChange={(v) => updateConfig('gpgpuLightVolumeAngle', v)} />
                  )}
                  <Slider label="Volume Steps (1-32)" value={config.gpgpuLightVolumeSteps} min={1} max={32} step={1} onChange={(v) => updateConfig('gpgpuLightVolumeSteps', Math.round(v))} />
                  <Slider label="Volume Softness" value={config.gpgpuLightVolumeSoftness} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuLightVolumeSoftness', v)} />
                </>
              )}
              <Slider label={t('global.gpgpu.depthOcclusion')} value={config.gpgpuDepthOcclusion} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuDepthOcclusion', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpu.depthOcclusionNote')}
              </div>
              <Slider label={t('global.gpgpu.volumeDepthIntersect')} value={config.gpgpuLightVolumeDepthIntersect} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuLightVolumeDepthIntersect', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpu.volumeDepthIntersectNote')}
              </div>
              <Toggle
                label={t('global.gpgpu.lightTrail')}
                value={config.gpgpuLightTrailEnabled}
                options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                onChange={(v) => updateConfig('gpgpuLightTrailEnabled', v)}
              />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpu.lightTrailNote')}
              </div>
              {config.gpgpuLightTrailEnabled && (
                <>
                  <Slider label="Trail Width" value={config.gpgpuLightTrailWidth} min={0} max={50} step={0.5} onChange={(v) => updateConfig('gpgpuLightTrailWidth', v)} />
                  <Slider label="Trail Fade" value={config.gpgpuLightTrailFade} min={0} max={4} step={0.1} onChange={(v) => updateConfig('gpgpuLightTrailFade', v)} />
                </>
              )}
            </div>
            <div className="mt-3 border-t border-white/10 pt-3">
              <div className="mb-2 text-[10px] uppercase tracking-widest font-medium opacity-70">PBR Material (PBR-1)</div>
              <Toggle
                label="PBR Enabled"
                value={config.gpgpuPbrEnabled}
                options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                onChange={(v) => updateConfig('gpgpuPbrEnabled', v)}
              />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpu.pbrNote')}
              </div>
              {config.gpgpuPbrEnabled && (
                <>
                  <Toggle
                    label="PBR Target"
                    value={config.gpgpuPbrTarget}
                    options={[{ label: 'Points', val: 'points' as const }, { label: 'Geometry', val: 'geometry' as const }, { label: 'Both', val: 'both' as const }]}
                    onChange={(v) => updateConfig('gpgpuPbrTarget', v)}
                  />
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] opacity-70">Base Color</span>
                    <input
                      type="color"
                      value={config.gpgpuPbrBaseColor}
                      onChange={(e) => updateConfig('gpgpuPbrBaseColor', e.target.value)}
                      className="h-8 w-12 cursor-pointer rounded border border-white/20 bg-transparent p-0.5"
                    />
                    <span className="font-mono text-[10px] opacity-60">{config.gpgpuPbrBaseColor.toUpperCase()}</span>
                    <button onClick={() => updateConfig('gpgpuPbrBaseColor', '#9e9ea3')} className="ml-auto rounded border border-white/15 bg-white/5 px-2 py-1 text-[9px] uppercase hover:bg-white/10">Reset</button>
                  </div>
                  <Slider label="PBR Metallic" value={config.gpgpuPbrMetallic} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPbrMetallic', v)} />
                  <Slider label="PBR Roughness" value={config.gpgpuPbrRoughness} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPbrRoughness', v)} />
                  <Slider label="PBR Specular Level" value={config.gpgpuPbrSpecularLevel} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPbrSpecularLevel', v)} />
                  <Slider label="PBR Clearcoat" value={config.gpgpuPbrClearcoat} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPbrClearcoat', v)} />
                  <Slider label="PBR Clearcoat Roughness" value={config.gpgpuPbrClearcoatRoughness} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPbrClearcoatRoughness', v)} />
                  <Slider label="PBR Subsurface" value={config.gpgpuPbrSubsurface} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPbrSubsurface', v)} />
                  <Slider label="PBR Sheen" value={config.gpgpuPbrSheen} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPbrSheen', v)} />
                  <Slider label="PBR Sheen Roughness" value={config.gpgpuPbrSheenRoughness} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPbrSheenRoughness', v)} />
                  <Slider label="PBR Anisotropy" value={config.gpgpuPbrAnisotropy} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPbrAnisotropy', v)} />
                  <Slider label="PBR Anisotropy Rotation" value={config.gpgpuPbrAnisotropyRotation} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPbrAnisotropyRotation', v)} />
                  <Slider label="PBR Iridescence" value={config.gpgpuPbrIridescence} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPbrIridescence', v)} />
                  <Slider label="PBR Iridescence IOR" value={config.gpgpuPbrIridescenceIor} min={1} max={3} step={0.01} onChange={(v) => updateConfig('gpgpuPbrIridescenceIor', v)} />
                  <Slider label="PBR Iridescence Thickness" value={config.gpgpuPbrIridescenceThickness} min={0} max={1000} step={1} onChange={(v) => updateConfig('gpgpuPbrIridescenceThickness', v)} />
                  <Slider label="PBR Env Intensity" value={config.gpgpuPbrEnvIntensity} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuPbrEnvIntensity', v)} />
                </>
              )}
            </div>
            <MaterialLayersSection config={config} updateConfig={updateConfig} />
            <NeuralMaterialSection config={config} updateConfig={updateConfig} />
            <div className="mt-3 border-t border-white/10 pt-3">
              <div className="mb-2 text-[10px] uppercase tracking-widest font-medium opacity-70">PBR Render (PBR-2)</div>
              <Toggle
                label={t('global.gpgpu.renderFull')}
                value={config.gpgpuPbrRenderFull}
                options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                onChange={(v) => updateConfig('gpgpuPbrRenderFull', v)}
              />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpu.pbrRenderNote')}
              </div>
              {config.gpgpuPbrRenderFull && (
                <>
                  <Slider label="Render Quality (tier)" value={config.gpgpuPbrRenderQuality} min={1} max={4} step={1} onChange={(v) => updateConfig('gpgpuPbrRenderQuality', v)} />
                  <Slider label="Render Samples" value={config.gpgpuPbrRenderSamples} min={4} max={4096} step={4} onChange={(v) => updateConfig('gpgpuPbrRenderSamples', v)} />
                </>
              )}
            </div>
            <div className="mt-3 border-t border-white/10 pt-3">
              <div className="mb-2 text-[10px] uppercase tracking-widest font-medium opacity-70">PBR Extensions (PBR-3)</div>
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpu.pbrExtensionsNote')}
              </div>
              <div className="mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpu.textureHeading')}</div>
              <Toggle
                label={t('global.gpgpu.sssEnabled')}
                value={config.gpgpuPbrSssEnabled}
                options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                onChange={(v) => updateConfig('gpgpuPbrSssEnabled', v)}
              />
              {config.gpgpuPbrSssEnabled && (
                <Slider label="SSS Radius" value={config.gpgpuPbrSssRadius} min={0.05} max={10} step={0.05} onChange={(v) => updateConfig('gpgpuPbrSssRadius', v)} />
              )}
              <Toggle
                label={t('global.gpgpu.textureMode')}
                value={config.gpgpuPbrTexMode}
                options={[{ label: 'None', val: 'none' as const }, { label: 'Checker', val: 'checker' as const }, { label: 'Bands', val: 'bands' as const }]}
                onChange={(v) => updateConfig('gpgpuPbrTexMode', v)}
              />
              {config.gpgpuPbrTexMode !== 'none' && (
                <>
                  <Slider label="Texture Scale" value={config.gpgpuPbrTexScale} min={0.1} max={20} step={0.1} onChange={(v) => updateConfig('gpgpuPbrTexScale', v)} />
                  <Slider label="Texture Strength" value={config.gpgpuPbrTexStrength} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuPbrTexStrength', v)} />
                </>
              )}
              <div className="mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpu.qualityHeading')}</div>
              <Toggle
                label={t('global.gpgpu.adaptiveSampling')}
                value={config.gpgpuPbrRenderAdaptive}
                options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                onChange={(v) => updateConfig('gpgpuPbrRenderAdaptive', v)}
              />
              {config.gpgpuPbrRenderAdaptive && (
                <Slider label="Adaptive Tau" value={config.gpgpuPbrRenderAdaptiveTau} min={0.005} max={0.2} step={0.005} onChange={(v) => updateConfig('gpgpuPbrRenderAdaptiveTau', v)} />
              )}
              <Toggle
                label="Denoise（à-trous）"
                value={config.gpgpuPbrRenderDenoise}
                options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                onChange={(v) => updateConfig('gpgpuPbrRenderDenoise', v)}
              />
              <Toggle
                label={t('global.gpgpu.spectral')}
                value={config.gpgpuPbrRenderSpectral}
                options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                onChange={(v) => updateConfig('gpgpuPbrRenderSpectral', v)}
              />
              {config.gpgpuPbrRenderSpectral && (
                <Slider label="Dispersion" value={config.gpgpuPbrRenderDispersion} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuPbrRenderDispersion', v)} />
              )}
              <Toggle
                label="Cryptomatte AOV"
                value={config.gpgpuPbrRenderCryptomatte}
                options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                onChange={(v) => updateConfig('gpgpuPbrRenderCryptomatte', v)}
              />
              <Toggle
                label={t('global.gpgpu.restirDirect')}
                value={config.gpgpuPbrRenderRestir}
                options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                onChange={(v) => updateConfig('gpgpuPbrRenderRestir', v)}
              />
              {config.gpgpuPbrRenderRestir && (
                <Toggle
                  label="ReSTIR Temporal Reuse"
                  value={config.gpgpuPbrRenderRestirTemporal}
                  options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                  onChange={(v) => updateConfig('gpgpuPbrRenderRestirTemporal', v)}
                />
              )}
              {config.gpgpuPbrRenderRestir && (
                <Toggle
                  label="ReSTIR Spatial Reuse"
                  value={config.gpgpuPbrRenderRestirSpatial}
                  options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                  onChange={(v) => updateConfig('gpgpuPbrRenderRestirSpatial', v)}
                />
              )}
              <Toggle
                label="Caustic Mode"
                value={config.gpgpuPbrRenderCausticMode}
                options={[{ label: 'Approx', val: 'approx' as const }, { label: 'Physical', val: 'physical' as const }, { label: 'Off', val: 'off' as const }]}
                onChange={(v) => updateConfig('gpgpuPbrRenderCausticMode', v)}
              />
              {config.gpgpuPbrRenderCausticMode === 'physical' && (
                <Slider label="Caustic Scale" value={config.gpgpuPbrRenderCausticScale} min={0} max={10000} step={10} onChange={(v) => updateConfig('gpgpuPbrRenderCausticScale', v)} />
              )}
              <div className="mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpu.envLightHeading')}</div>
              <Toggle
                label="Light Preset"
                value={config.gpgpuPbrLightPreset}
                options={[{ label: 'Single', val: 'single' as const }, { label: 'Studio', val: 'studio' as const }]}
                onChange={(v) => updateConfig('gpgpuPbrLightPreset', v)}
              />
              <PbrLightsRow config={config} updateConfig={updateConfig} />
              <Toggle
                label={t('global.gpgpu.fogEnabled')}
                value={config.gpgpuPbrFogEnabled}
                options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                onChange={(v) => updateConfig('gpgpuPbrFogEnabled', v)}
              />
              {config.gpgpuPbrFogEnabled && (
                <>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] opacity-70">Fog Color</span>
                    <input
                      type="color"
                      value={config.gpgpuPbrFogColor}
                      onChange={(e) => updateConfig('gpgpuPbrFogColor', e.target.value)}
                      className="h-8 w-12 cursor-pointer rounded border border-white/20 bg-transparent p-0.5"
                    />
                    <span className="font-mono text-[10px] opacity-60">{config.gpgpuPbrFogColor.toUpperCase()}</span>
                    <button onClick={() => updateConfig('gpgpuPbrFogColor', '#f4f6f9')} className="ml-auto rounded border border-white/15 bg-white/5 px-2 py-1 text-[9px] uppercase hover:bg-white/10">Reset</button>
                  </div>
                  <Slider label="Fog Density" value={config.gpgpuPbrFogDensity} min={0} max={0.5} step={0.005} onChange={(v) => updateConfig('gpgpuPbrFogDensity', v)} />
                  <Slider label="Fog Anisotropy" value={config.gpgpuPbrFogAnisotropy} min={-0.95} max={0.95} step={0.01} onChange={(v) => updateConfig('gpgpuPbrFogAnisotropy', v)} />
                </>
              )}
            </div>
            <div className="mt-3 border-t border-white/10 pt-3">
              <div className="mb-2 text-[10px] uppercase tracking-widest font-medium opacity-70">Shadow / Fog Self-Shadow (Phase Z)</div>
              <Toggle
                label={t('global.gpgpu.shadowEnabled')}
                value={config.gpgpuShadowEnabled}
                options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                onChange={(v) => updateConfig('gpgpuShadowEnabled', v)}
              />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpu.shadowNote')}
              </div>
              {config.gpgpuShadowEnabled && (
                <>
                  <Slider label="Shadow Strength" value={config.gpgpuShadowStrength} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuShadowStrength', v)} />
                  <Slider label="Shadow Softness" value={config.gpgpuShadowSoftness} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuShadowSoftness', v)} />
                  <Toggle
                    label={t('global.gpgpu.shadowSourceTerrain')}
                    value={config.gpgpuShadowSourceTerrain}
                    options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                    onChange={(v) => updateConfig('gpgpuShadowSourceTerrain', v)}
                  />
                  <Toggle
                    label={t('global.gpgpu.shadowSourceObj')}
                    value={config.gpgpuShadowSourceObj}
                    options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
                    onChange={(v) => updateConfig('gpgpuShadowSourceObj', v)}
                  />
                </>
              )}
              <Slider label={t('global.gpgpu.fogSelfShadow')} value={config.gpgpuFogSelfShadow} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuFogSelfShadow', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('global.gpgpu.fogSelfShadowNote')}
              </div>
              {config.gpgpuFogSelfShadow > 0 && (
                <Slider label="Fog Shadow Steps (1-16)" value={config.gpgpuFogShadowSteps} min={1} max={16} step={1} onChange={(v) => updateConfig('gpgpuFogShadowSteps', Math.round(v))} />
              )}
              <Slider label={t('global.gpgpu.fogMultiScatter')} value={config.gpgpuFogMultiScatter} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuFogMultiScatter', v)} />
              <Slider label={t('global.gpgpu.fogPhaseG')} value={config.gpgpuFogPhaseG} min={-0.9} max={0.9} step={0.05} onChange={(v) => updateConfig('gpgpuFogPhaseG', v)} />
              <div className="mt-3 border-t border-white/10 pt-3">
                <div className="mb-2 text-[10px] uppercase tracking-widest font-medium opacity-70">{t('global.gpgpu.shadowMapHeading')}</div>
                <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                  {t('global.gpgpu.shadowMapNote')}
                </div>
                <Slider label="Shadow Map Strength" value={config.gpgpuShadowMapStrength} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuShadowMapStrength', v)} />
                {config.gpgpuShadowMapStrength > 0 && (
                  <>
                    <Slider label="Shadow Map Bias" value={config.gpgpuShadowMapBias} min={0} max={0.01} step={0.0001} onChange={(v) => updateConfig('gpgpuShadowMapBias', v)} />
                    <Slider label="Shadow Map Softness (texels)" value={config.gpgpuShadowMapSoftness} min={0} max={4} step={0.25} onChange={(v) => updateConfig('gpgpuShadowMapSoftness', v)} />
                    <Toggle label={t('global.gpgpu.castParticles')} value={config.gpgpuShadowMapCastParticles} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuShadowMapCastParticles', v)} />
                    {config.gpgpuShadowMapCastParticles && (
                      <Slider label="Shadow Map Particle Size" value={config.gpgpuShadowMapParticleSize} min={0.1} max={8} step={0.05} onChange={(v) => updateConfig('gpgpuShadowMapParticleSize', v)} />
                    )}
                    <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                      {t('global.gpgpu.shadowMapSelfNote')}
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
          <Toggle
            label="Audio Reactive"
            value={config.gpgpuAudioReactive}
            options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
            onChange={(v) => updateConfig('gpgpuAudioReactive', v)}
          />
          {config.gpgpuAudioReactive && (
            <>
              <Slider label="Audio Blast" value={config.gpgpuAudioBlast} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuAudioBlast', v)} />
              <Slider label="Audio Blast (Treble)" value={config.gpgpuAudioTrebleBlast} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuAudioTrebleBlast', v)} />
              <Slider label="Audio Swirl" value={config.gpgpuAudioSwirl} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuAudioSwirl', v)} />
            </>
          )}

          <GlobalDisplayGpgpuTrailsSection config={config} updateConfig={updateConfig} />
          <GlobalDisplayGpgpuAdvancedRenderSection config={config} updateConfig={updateConfig} />
          <GlobalDisplayGpgpuForcesSection config={config} updateConfig={updateConfig} stampScriptBakeOutputHash={stampScriptBakeOutputHash} />
          <GlobalDisplayGpgpuParticleRulesSection config={config} updateConfig={updateConfig} />
        </>
      )}
    </div>
  </>
  );
};

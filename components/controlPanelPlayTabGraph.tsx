import React from 'react';
import { Box, FileDown, Keyboard, Network, Sparkles } from 'lucide-react';
import type { Layer2Type, MotionDagNode, MotionGraphStep, ParticleConfig, PresetRecord } from '../types';
import { MOTION_GROUPS } from '../lib/motionGrouping';
import { formatUiDateTime, useT, type UiStringId } from '../lib/i18n';
import { isDedicatedSystemMotionType, isPlacementMotionType } from '../lib/motionChain';
import { PARAMETER_CATALOG } from '../lib/parameterCatalog';
import { DEFAULT_GRAPH_LAYOUT, GRAPH_CONNECTION_OPTIONS, GRAPH_EDGES, GRAPH_EMIT_SHAPE_OPTIONS, GRAPH_NODE_WIDTH, GRAPH_SOURCE_OPTIONS, GRAPH_SPRITE_OPTIONS, loadGraphLayout, saveGraphLayout, type GraphNodeId, type GraphOption } from '../lib/graphModel';
import { generatePromptDrafts, type PromptDraft } from '../lib/promptPreset';
import { buildPlyPointCloud, countExportablePoints, type PointCloudCaptureState } from '../lib/pointCloudExport';
import { buildObjFromGrid, buildStlFromGrid, countMeshExport, extractGridPositions } from '../lib/meshExport';
import { buildSvgPointCloud, type SvgPlane } from '../lib/svgExport';
import { PlayDagSection } from './controlPanelDagEditor';
import { Slider, Toggle } from './controlPanelParts';
import { getLastCsgRun, runCsgOperation, runCrossSectionExtrude } from '../lib/csg';
import {
  clearTextExtrudeSessionFont,
  getTextExtrudeSessionFont,
  isTextExtrudeFontFileName,
  layoutTextExtrudeContours,
  parseTextExtrudeFont,
  setTextExtrudeSessionFont,
  type TextExtrudeSessionFont,
} from '../lib/textExtrude';
import {
  parseTextAssets,
  removeTextAsset,
  serializeTextAssets,
  textAssetConfigPatch,
  textAssetFromConfig,
  upsertTextAsset,
} from '../lib/gpgpuTextAssets';
import { validateContours } from '../lib/vectorBoolean';
import {
  buildIndexedObjText,
  CsgError,
  type CsgOperand,
  type CsgPrimitiveKind,
  type CsgResultData,
} from '../lib/csgCore';
import { parseFreeformText } from '../lib/csgFreeform';
import {
  buildResultChainOperandText,
  buildSceneObjMeshOperandText,
  planMorphRestore,
  planMorphTakeIn,
  resolveCsgMeshTextB,
} from '../lib/csgSceneImport';
import { appendCsgHistory, buildCsgHistoryEntry, parseCsgHistory, type CsgHistoryEntry } from '../lib/csgHistory';
import { buildMeshOperandFromObj, parseCsgMeshText } from '../lib/csgMeshOperand';
import { importMeshFileToObjText, MESH_OBJ_TEXT_MAX_CHARS } from '../lib/csgMeshImport';
import { checkWatertightGate } from '../lib/csgGate';
import { CsgFreeformEditor } from './csgFreeformEditor';
import { ShapeAuthorHostRow } from './ShapeAuthorHostRow';
import { useNodeGraphWindowHostContext } from './useNodeGraphWindowHost';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { DeterministicRenderControls } from './controlPanelPlayTabRender';
import { SectionTitle } from './controlPanelPlayTabShared';

export const PromptDraftSection: React.FC<{
  config: ParticleConfig;
  presets: PresetRecord[];
  isPublicLibrary: boolean;
  onApplyConfig?: (config: ParticleConfig) => void;
  onSaveBredPreset?: (config: ParticleConfig, name: string) => void;
}> = ({ config, presets, isPublicLibrary, onApplyConfig, onSaveBredPreset }) => {
  const t = useT();
  const [text, setText] = React.useState('');
  const [drafts, setDrafts] = React.useState<PromptDraft[]>([]);
  const [notes, setNotes] = React.useState<string[]>([]);
  const [savedNames, setSavedNames] = React.useState<Set<string>>(new Set());

  const generate = () => {
    const result = generatePromptDrafts(text, presets, config);
    setDrafts(result.drafts);
    setNotes(result.notes);
    setSavedNames(new Set());
  };

  return (
    <section>
      <SectionTitle icon={<Sparkles size={12} />}>{t('play.graph.promptTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-3">
        {t('play.graph.promptDescription')}
      </p>
      <div className="flex gap-2 mb-3">
        <input
          type="text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') generate(); }}
          placeholder={t('play.graph.promptPlaceholder')}
          className="min-w-0 flex-1 bg-white/5 border border-white/10 rounded px-3 py-2 text-xs outline-none focus:border-white/40"
        />
        <button
          onClick={generate}
          className="shrink-0 px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors"
        >
          {t('play.graph.promptGenerate')}
        </button>
      </div>
      {notes.length > 0 && (
        <ul className="mb-3 space-y-0.5">
          {notes.map((note) => (
            <li key={note} className="text-[10px] text-white/40">{t('play.graph.noteBullet')}{note}</li>
          ))}
        </ul>
      )}
      <div className="space-y-2">
        {drafts.map((draft) => {
          const isSaved = savedNames.has(draft.name);
          return (
            <div key={draft.name} className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2">
              <span className="min-w-0 truncate text-[11px] font-medium">{draft.name}</span>
              <span className="flex shrink-0 gap-1.5">
                <button
                  onClick={() => onApplyConfig?.(draft.config)}
                  disabled={!onApplyConfig}
                  className="px-2.5 py-1 rounded-full border border-white/20 text-[9px] uppercase tracking-wider text-white/70 hover:bg-white/10 disabled:opacity-40"
                >
                  {t('settings.apply')}
                </button>
                <button
                  onClick={() => {
                    onSaveBredPreset?.(draft.config, draft.name);
                    setSavedNames((prev) => new Set(prev).add(draft.name));
                  }}
                  disabled={isPublicLibrary || isSaved || !onSaveBredPreset}
                  className="px-2.5 py-1 rounded-full bg-white text-black text-[9px] font-bold uppercase tracking-wider disabled:opacity-40"
                >
                  {isSaved ? t('play.graph.promptSaved') : t('play.graph.promptSave')}
                </button>
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
};

export const GraphSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
  updateMotionArray?: ControlPanelContentProps['updateMotionArray'];
  isPublicLibrary: boolean;
  /** Canvas height in px (the panel keeps 668; the separate
   *  window grows it with the window). */
  canvasHeight?: number;
  /** Rendered inside NodeGraphWindow: no pop-out controls. */
  embeddedInGraphWindow?: boolean;
}> = ({ config, updateConfig, updateMotionArray, isPublicLibrary, canvasHeight = 668, embeddedInGraphWindow = false }) => {
  const t = useT();
  // Separate window (unit U3). The host bridge lives in
  // ControlPanel (it must outlive this tab); here we only
  // read its state. Absent (null) outside ControlPanel.
  const windowHostFromContext = useNodeGraphWindowHostContext();
  const windowHost = embeddedInGraphWindow ? null : windowHostFromContext;
  const write = updateConfig as (key: keyof ParticleConfig, value: ParticleConfig[keyof ParticleConfig]) => void;
  const [layout, setLayout] = React.useState(() =>
    loadGraphLayout(typeof window !== 'undefined' ? window.localStorage : undefined),
  );
  const [sizes, setSizes] = React.useState<Partial<Record<GraphNodeId, { w: number; h: number }>>>({});
  const canvasRef = React.useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const root = canvasRef.current;
    if (!root) return;
    const next: Partial<Record<GraphNodeId, { w: number; h: number }>> = {};
    root.querySelectorAll<HTMLElement>('[data-gnode]').forEach((el) => {
      const id = el.dataset.gnode as GraphNodeId;
      next[id] = { w: el.offsetWidth, h: el.offsetHeight };
    });
    setSizes((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, [layout, config]);

  const startDrag = (id: GraphNodeId) => (event: React.PointerEvent) => {
    const startX = event.clientX;
    const startY = event.clientY;
    const origin = layout[id];
    const onMove = (ev: PointerEvent) => {
      setLayout((prev) => ({
        ...prev,
        [id]: { x: Math.max(0, origin.x + ev.clientX - startX), y: Math.max(0, origin.y + ev.clientY - startY) },
      }));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setLayout((prev) => {
        saveGraphLayout(window.localStorage, prev);
        return prev;
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const resetLayout = () => {
    setLayout({ ...DEFAULT_GRAPH_LAYOUT });
    saveGraphLayout(window.localStorage, { ...DEFAULT_GRAPH_LAYOUT });
  };

  const windowButtonClass =
    'px-3 py-1 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30';

  const selectClass =
    'w-full bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40';

  const paramSlider = (key: keyof ParticleConfig) => {
    const entry = PARAMETER_CATALOG.find((candidate) => candidate.key === key);
    const value = config[key];
    if (!entry || typeof value !== 'number') return null;
    return (
      <Slider
        key={key}
        label={entry.label}
        value={value}
        min={entry.min}
        max={entry.max}
        step={entry.step}
        onChange={(v) => write(key, v)}
      />
    );
  };

  const selectField = (key: keyof ParticleConfig, options: GraphOption[]) => (
    <select
      value={String(config[key])}
      onChange={(event) => write(key, event.target.value)}
      className={selectClass}
      aria-label={key}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value} className="bg-neutral-900">
          {option.label}
        </option>
      ))}
    </select>
  );

  const motionSelect = (key: 'layer2Type' | 'layer3Type') => (
    <select value={String(config[key])} onChange={(event) => write(key, event.target.value)} className={selectClass} aria-label={key}>
      {MOTION_GROUPS.map((group) => (
        <optgroup key={group.label} label={group.label}>
          {group.ids.map((id) => (
            <option key={id} value={id} className="bg-neutral-900">
              {id}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );


  const motionMixEditor = (layer: 2 | 3) => {
    const mixKey = (layer === 2 ? 'layer2MotionMix' : 'layer3MotionMix') as 'layer2MotionMix' | 'layer3MotionMix';
    const motionsKey = (layer === 2 ? 'layer2Motions' : 'layer3Motions') as 'layer2Motions' | 'layer3Motions';
    const countKey = (layer === 2 ? 'layer2SourceCount' : 'layer3SourceCount') as 'layer2SourceCount' | 'layer3SourceCount';
    const typeKey = (layer === 2 ? 'layer2Type' : 'layer3Type') as 'layer2Type' | 'layer3Type';
    const mixOn = Boolean(config[mixKey]);
    const sourceCount = Math.max(1, Math.min(8, Math.round(Number(config[countKey]) || 1)));
    const motions = config[motionsKey] as readonly string[];
    return (
      <div className="mt-2 border-t border-white/10 pt-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-widest text-white/45">{t('play.graph.motionMixTitle')}</span>
          <button
            onClick={() => write(mixKey, !mixOn)}
            className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-widest ${mixOn ? 'bg-white text-black' : 'bg-white/10 text-white/50'}`}
          >
            {mixOn ? 'On' : 'Off'}
          </button>
        </div>
        {mixOn && (
          <div className="mt-1.5 space-y-1">
            {Array.from({ length: sourceCount }, (_, index) => (
              <select
                key={index}
                value={String(motions[index] ?? config[typeKey])}
                onChange={(event) => updateMotionArray?.(motionsKey, index, event.target.value as Layer2Type)}
                className={selectClass}
                aria-label={`${motionsKey}[${index}]`}
              >
                {MOTION_GROUPS.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {group.ids.map((id) => (
                      <option key={id} value={id} className="bg-neutral-900">{id}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            ))}
            <p className="text-[9px] leading-relaxed text-white/35">{t('play.graph.motionMixNote')}</p>
          </div>
        )}
      </div>
    );
  };

  const motionChainEditor = (layer: 2 | 3) => {
    const enabledKey = (layer === 2 ? 'layer2MotionChainEnabled' : 'layer3MotionChainEnabled') as 'layer2MotionChainEnabled' | 'layer3MotionChainEnabled';
    const chainKey = (layer === 2 ? 'layer2MotionChain' : 'layer3MotionChain') as 'layer2MotionChain' | 'layer3MotionChain';
    const typeKey = (layer === 2 ? 'layer2Type' : 'layer3Type') as 'layer2Type' | 'layer3Type';
    const mixKey = (layer === 2 ? 'layer2MotionMix' : 'layer3MotionMix') as 'layer2MotionMix' | 'layer3MotionMix';
    const motionsKey = (layer === 2 ? 'layer2Motions' : 'layer3Motions') as 'layer2Motions' | 'layer3Motions';
    const chainOn = Boolean(config[enabledKey]);
    const chain = (config[chainKey] as readonly Layer2Type[]) ?? [];
    const stage1Types: Layer2Type[] = config[mixKey] ? [...(config[motionsKey] as readonly Layer2Type[])] : [config[typeKey] as Layer2Type];
    const dedicated = stage1Types.some((type) => type && isDedicatedSystemMotionType(type));
    const hasPlacement = chain.some((entry) => isPlacementMotionType(entry));
    const setStage = (stageIndex: number, value: string) => {
      const next: (Layer2Type | null)[] = [chain[0] ?? null, chain[1] ?? null];
      next[stageIndex] = value === '' ? null : (value as Layer2Type);
      if (next[0] === null) next[1] = null;
      write(chainKey, next.filter((entry): entry is Layer2Type => entry !== null));
    };
    return (
      <div className="mt-2 border-t border-white/10 pt-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-widest text-white/45">{t('play.graph.motionChainTitle')}</span>
          <button
            onClick={() => write(enabledKey, !chainOn)}
            disabled={dedicated}
            title={dedicated ? t('play.graph.dedicatedShortTitle') : ''}
            className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-widest ${chainOn ? 'bg-white text-black' : 'bg-white/10 text-white/50'} ${dedicated ? 'opacity-40 cursor-not-allowed' : ''}`}
          >
            {chainOn ? 'On' : 'Off'}
          </button>
        </div>
        {dedicated ? (
          <p className="mt-1.5 text-[9px] leading-relaxed text-white/35">{t('play.graph.dedicatedChainNote')}</p>
        ) : chainOn ? (
          <div className="mt-1.5 space-y-1">
            {[0, 1].map((stageIndex) => (
              <select
                key={stageIndex}
                value={String(chain[stageIndex] ?? '')}
                onChange={(event) => setStage(stageIndex, event.target.value)}
                disabled={stageIndex > 0 && !chain[0]}
                className={selectClass}
                aria-label={`${chainKey}[${stageIndex}]`}
              >
                <option value="" className="bg-neutral-900">Stage {stageIndex + 2} · — None —</option>
                {MOTION_GROUPS.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {group.ids.map((id) => (
                      <option key={id} value={id} className="bg-neutral-900">{id}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            ))}
            <p className="text-[9px] leading-relaxed text-white/35">{t('play.graph.motionChainNote')}</p>
            {hasPlacement && (
              <p className="text-[9px] leading-relaxed text-white/35">{t('play.graph.motionChainPlacementNote')}</p>
            )}
          </div>
        ) : null}
      </div>
    );
  };

  const routeEditor = (layer: 2 | 3, kind: 'motion' | 'source') => {
    const other = (layer === 2 ? 3 : 2) as 2 | 3;
    const enabledKey = (layer === 2
      ? (kind === 'motion' ? 'layer2MotionRouteEnabled' : 'layer2SourceRouteEnabled')
      : (kind === 'motion' ? 'layer3MotionRouteEnabled' : 'layer3SourceRouteEnabled')) as 'layer2MotionRouteEnabled' | 'layer3MotionRouteEnabled' | 'layer2SourceRouteEnabled' | 'layer3SourceRouteEnabled';
    const fromKey = (layer === 2
      ? (kind === 'motion' ? 'layer2MotionRouteFrom' : 'layer2SourceRouteFrom')
      : (kind === 'motion' ? 'layer3MotionRouteFrom' : 'layer3SourceRouteFrom')) as 'layer2MotionRouteFrom' | 'layer3MotionRouteFrom' | 'layer2SourceRouteFrom' | 'layer3SourceRouteFrom';
    const typeKey = (layer === 2 ? 'layer2Type' : 'layer3Type') as 'layer2Type' | 'layer3Type';
    const mixKey = (layer === 2 ? 'layer2MotionMix' : 'layer3MotionMix') as 'layer2MotionMix' | 'layer3MotionMix';
    const motionsKey = (layer === 2 ? 'layer2Motions' : 'layer3Motions') as 'layer2Motions' | 'layer3Motions';
    const otherTypeKey = (other === 2 ? 'layer2Type' : 'layer3Type') as 'layer2Type' | 'layer3Type';
    const otherMixKey = (other === 2 ? 'layer2MotionMix' : 'layer3MotionMix') as 'layer2MotionMix' | 'layer3MotionMix';
    const on = Boolean(config[enabledKey]);
    const from = (config[fromKey] as 'layer2' | 'layer3' | null) ?? null;
    const ownStage1: Layer2Type[] = config[mixKey] ? [...(config[motionsKey] as readonly Layer2Type[])] : [config[typeKey] as Layer2Type];
    const ownDedicated = ownStage1.some((type) => type && isDedicatedSystemMotionType(type));
    const sourceDedicated = kind === 'motion' && isDedicatedSystemMotionType(config[otherTypeKey] as Layer2Type);
    const disabledReason = ownDedicated
      ? t('play.graph.routeOwnDedicated')
      : sourceDedicated
        ? t('play.graph.routeSourceDedicated')
        : null;
    const otherValue = `layer${other}` as 'layer2' | 'layer3';
    return (
      <div className="mt-2 border-t border-white/10 pt-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-widest text-white/45">{kind === 'motion' ? t('play.graph.motionRouteTitle') : t('play.graph.sourceRouteTitle')}</span>
          <button
            onClick={() => write(enabledKey, !on)}
            disabled={Boolean(disabledReason)}
            title={disabledReason ?? ''}
            className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-widest ${on ? 'bg-white text-black' : 'bg-white/10 text-white/50'} ${disabledReason ? 'opacity-40 cursor-not-allowed' : ''}`}
          >
            {on ? 'On' : 'Off'}
          </button>
        </div>
        {disabledReason ? (
          <p className="mt-1.5 text-[9px] leading-relaxed text-white/35">{disabledReason}</p>
        ) : on ? (
          <div className="mt-1.5 space-y-1">
            <select
              value={from ?? ''}
              onChange={(event) => write(fromKey, event.target.value === '' ? null : (event.target.value as 'layer2' | 'layer3'))}
              className={selectClass}
              aria-label={fromKey}
            >
              <option value="" className="bg-neutral-900">From · — None —</option>
              <option value={otherValue} className="bg-neutral-900">Layer {other}</option>
            </select>
            {kind === 'motion' ? (
              <p className="text-[9px] leading-relaxed text-white/35">
                {t('play.graph.motionRouteNote')}
                {config[otherMixKey] ? t('play.graph.motionRouteMixNote') : ''}
              </p>
            ) : (
              <p className="text-[9px] leading-relaxed text-white/35">{t('play.graph.sourceRouteNote')}</p>
            )}
          </div>
        ) : null}
      </div>
    );
  };

  const motionGraphEditor = (layer: 2 | 3) => {
    const enabledKey = (layer === 2 ? 'layer2MotionGraphEnabled' : 'layer3MotionGraphEnabled') as 'layer2MotionGraphEnabled' | 'layer3MotionGraphEnabled';
    const graphKey = (layer === 2 ? 'layer2MotionGraph' : 'layer3MotionGraph') as 'layer2MotionGraph' | 'layer3MotionGraph';
    const typeKey = (layer === 2 ? 'layer2Type' : 'layer3Type') as 'layer2Type' | 'layer3Type';
    const mixKey = (layer === 2 ? 'layer2MotionMix' : 'layer3MotionMix') as 'layer2MotionMix' | 'layer3MotionMix';
    const motionsKey = (layer === 2 ? 'layer2Motions' : 'layer3Motions') as 'layer2Motions' | 'layer3Motions';
    const on = Boolean(config[enabledKey]);
    const steps = (config[graphKey] as readonly MotionGraphStep[]) ?? [];
    const ownStage1: Layer2Type[] = config[mixKey] ? [...(config[motionsKey] as readonly Layer2Type[])] : [config[typeKey] as Layer2Type];
    const dedicated = ownStage1.some((type) => type && isDedicatedSystemMotionType(type));
    const patch = (index: number, part: Partial<MotionGraphStep>) => {
      write(graphKey, steps.map((step, i) => (i === index ? { ...step, ...part } : step)));
    };
    return (
      <div className="mt-2 border-t border-white/10 pt-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-widest text-white/45">{t('play.graph.motionGraphTitle')}</span>
          <button
            onClick={() => write(enabledKey, !on)}
            disabled={dedicated}
            title={dedicated ? t('play.graph.dedicatedShortTitle') : ''}
            className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-widest ${on ? 'bg-white text-black' : 'bg-white/10 text-white/50'} ${dedicated ? 'opacity-40 cursor-not-allowed' : ''}`}
          >
            {on ? 'On' : 'Off'}
          </button>
        </div>
        {dedicated ? (
          <p className="mt-1.5 text-[9px] leading-relaxed text-white/35">{t('play.graph.dedicatedGraphNote')}</p>
        ) : on ? (
          <div className="mt-1.5 space-y-1.5">
            {steps.map((step, index) => (
              <div key={index} className="space-y-1 rounded border border-white/10 p-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[9px] font-mono text-white/40">Step {index + 1}</span>
                  <span className="flex gap-1">
                    <button onClick={() => patch(index, { saveBranch: !step.saveBranch })} className={`px-1.5 py-0.5 rounded text-[8px] ${step.saveBranch ? 'bg-white text-black font-bold' : 'bg-white/10 text-white/50'}`}>{t('play.graph.branchSave')}</button>
                    <button onClick={() => write(graphKey, steps.filter((_, i) => i !== index))} className="px-1.5 py-0.5 rounded bg-white/10 text-[8px]">✕</button>
                  </span>
                </div>
                <select value={step.motion} onChange={(event) => patch(index, { motion: event.target.value as Layer2Type })} className={selectClass} aria-label={`${graphKey}[${index}].motion`}>
                  {MOTION_GROUPS.map((group) => (
                    <optgroup key={group.label} label={group.label}>
                      {group.ids.map((id) => (
                        <option key={id} value={id} className="bg-neutral-900">{id}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <div className="flex gap-1">
                  <select value={step.input} onChange={(event) => patch(index, { input: event.target.value as MotionGraphStep['input'] })} className={selectClass} aria-label={`${graphKey}[${index}].input`}>
                    <option value="prev" className="bg-neutral-900">prev</option>
                    <option value="source" className="bg-neutral-900">source</option>
                    <option value="branch" className="bg-neutral-900">branch</option>
                  </select>
                  <select value={String(step.blend)} onChange={(event) => patch(index, { blend: Number(event.target.value) })} className={selectClass} aria-label={`${graphKey}[${index}].blend`}>
                    {[0, 0.25, 0.5, 0.75, 1].map((v) => (
                      <option key={v} value={String(v)} className="bg-neutral-900">blend {v}</option>
                    ))}
                  </select>
                </div>
              </div>
            ))}
            {steps.length < 8 && (
              <button onClick={() => write(graphKey, [...steps, { motion: 'flow', input: 'prev', blend: 1, saveBranch: false }])} className="w-full py-0.5 rounded bg-white/10 text-[9px] uppercase tracking-widest">
                {t('play.graph.addStep')}
              </button>
            )}
            <p className="text-[9px] leading-relaxed text-white/35">{t('play.graph.motionGraphNote')}</p>
          </div>
        ) : null}
      </div>
    );
  };

  const positionFeedbackEditor = (layer: 2 | 3) => {
    const enabledKey = (layer === 2 ? 'layer2PositionFeedbackEnabled' : 'layer3PositionFeedbackEnabled') as 'layer2PositionFeedbackEnabled' | 'layer3PositionFeedbackEnabled';
    const feedbackKey = (layer === 2 ? 'layer2PositionFeedback' : 'layer3PositionFeedback') as 'layer2PositionFeedback' | 'layer3PositionFeedback';
    const decayKey = (layer === 2 ? 'layer2PositionFeedbackDecay' : 'layer3PositionFeedbackDecay') as 'layer2PositionFeedbackDecay' | 'layer3PositionFeedbackDecay';
    const on = Boolean(config[enabledKey]);
    const feedback = typeof config[feedbackKey] === 'number' ? (config[feedbackKey] as number) : 0.85;
    const decay = typeof config[decayKey] === 'number' ? (config[decayKey] as number) : 0.1;
    return (
      <div className="mt-2 border-t border-white/10 pt-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-widest text-white/45">{t('play.graph.positionFeedbackTitle')}</span>
          <button
            onClick={() => write(enabledKey, !on)}
            className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-widest ${on ? 'bg-white text-black' : 'bg-white/10 text-white/50'}`}
          >
            {on ? 'On' : 'Off'}
          </button>
        </div>
        {on ? (
          <div className="mt-1.5 space-y-1.5">
            <label className="flex items-center gap-1 text-[9px] text-white/50">
              feedback
              <input type="range" min={0} max={1} step={0.05} value={feedback} onChange={(event) => write(feedbackKey, Number(event.target.value))} className="w-full" />
              <span className="font-mono">{feedback.toFixed(2)}</span>
            </label>
            <label className="flex items-center gap-1 text-[9px] text-white/50">
              decay
              <input type="range" min={0} max={1} step={0.05} value={decay} onChange={(event) => write(decayKey, Number(event.target.value))} className="w-full" />
              <span className="font-mono">{decay.toFixed(2)}</span>
            </label>
            <p className="text-[9px] leading-relaxed text-white/35">{t('play.graph.positionFeedbackNote')}</p>
          </div>
        ) : null}
      </div>
    );
  };

  const warpEditor = (layer: 2 | 3) => {
    const enabledKey = (layer === 2 ? 'layer2WarpEnabled' : 'layer3WarpEnabled') as 'layer2WarpEnabled' | 'layer3WarpEnabled';
    const amountKey = (layer === 2 ? 'layer2WarpAmount' : 'layer3WarpAmount') as 'layer2WarpAmount' | 'layer3WarpAmount';
    const scaleKey = (layer === 2 ? 'layer2WarpScale' : 'layer3WarpScale') as 'layer2WarpScale' | 'layer3WarpScale';
    const on = Boolean(config[enabledKey]);
    const amount = typeof config[amountKey] === 'number' ? (config[amountKey] as number) : 18;
    const scale = typeof config[scaleKey] === 'number' ? (config[scaleKey] as number) : 0.012;
    return (
      <div className="mt-2 border-t border-white/10 pt-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-widest text-white/45">{t('play.graph.domainWarpTitle')}</span>
          <button
            onClick={() => write(enabledKey, !on)}
            className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-widest ${on ? 'bg-white text-black' : 'bg-white/10 text-white/50'}`}
          >
            {on ? 'On' : 'Off'}
          </button>
        </div>
        {on ? (
          <div className="mt-1.5 space-y-1.5">
            <label className="flex items-center gap-1 text-[9px] text-white/50">
              amount
              <input type="range" min={0} max={60} step={1} value={amount} onChange={(event) => write(amountKey, Number(event.target.value))} className="w-full" />
              <span className="font-mono">{amount.toFixed(0)}</span>
            </label>
            <label className="flex items-center gap-1 text-[9px] text-white/50">
              scale
              <input type="range" min={0.002} max={0.05} step={0.001} value={scale} onChange={(event) => write(scaleKey, Number(event.target.value))} className="w-full" />
              <span className="font-mono">{scale.toFixed(3)}</span>
            </label>
            <p className="text-[9px] leading-relaxed text-white/35">{t('play.graph.domainWarpNote')}</p>
          </div>
        ) : null}
      </div>
    );
  };

  const motionDagEditor = (layer: 2 | 3) => {
    const enabledKey = (layer === 2 ? 'layer2MotionDagEnabled' : 'layer3MotionDagEnabled') as 'layer2MotionDagEnabled' | 'layer3MotionDagEnabled';
    const dagKey = (layer === 2 ? 'layer2MotionDag' : 'layer3MotionDag') as 'layer2MotionDag' | 'layer3MotionDag';
    const outputKey = (layer === 2 ? 'layer2MotionDagOutput' : 'layer3MotionDagOutput') as 'layer2MotionDagOutput' | 'layer3MotionDagOutput';
    const typeKey = (layer === 2 ? 'layer2Type' : 'layer3Type') as 'layer2Type' | 'layer3Type';
    const mixKey = (layer === 2 ? 'layer2MotionMix' : 'layer3MotionMix') as 'layer2MotionMix' | 'layer3MotionMix';
    const motionsKey = (layer === 2 ? 'layer2Motions' : 'layer3Motions') as 'layer2Motions' | 'layer3Motions';
    const ownStage1: Layer2Type[] = config[mixKey] ? [...(config[motionsKey] as readonly Layer2Type[])] : [config[typeKey] as Layer2Type];
    const dedicated = ownStage1.some((type) => type && isDedicatedSystemMotionType(type));
    return (
      <PlayDagSection
        enabled={Boolean(config[enabledKey])}
        nodes={[...((config[dagKey] as readonly MotionDagNode[]) ?? [])]}
        output={typeof config[outputKey] === 'number' ? (config[outputKey] as number) : -1}
        dedicated={dedicated}
        onToggle={(v) => write(enabledKey, v)}
        onChange={(next) => write(dagKey, next)}
        onOutputChange={(next) => write(outputKey, next)}
        layoutKey={`layer${layer}`}
      />
    );
  };

  const nodeCard = (
    id: GraphNodeId,
    title: string,
    stage: string,
    enabled: boolean | null,
    enabledKey: keyof ParticleConfig | null,
    dimmed: boolean,
    children: React.ReactNode,
  ) => {
    const pos = layout[id];
    return (
      <div
        data-gnode={id}
        className={`absolute rounded-xl border border-white/12 bg-[#101014]/95 shadow-lg ${dimmed ? 'opacity-55' : ''}`}
        style={{ left: pos.x, top: pos.y, width: GRAPH_NODE_WIDTH }}
      >
        <div
          onPointerDown={startDrag(id)}
          className="flex items-center justify-between gap-2 px-3 py-2 border-b border-white/10 cursor-move select-none touch-none"
        >
          <span className="text-[11px] font-semibold tracking-wide">{title}</span>
          <span className="flex items-center gap-2">
            <span className="text-[9px] uppercase tracking-widest text-white/40">{stage}</span>
            {enabled !== null && enabledKey && (
              <button
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => write(enabledKey, !enabled)}
                className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-widest ${
                  enabled ? 'bg-white text-black' : 'bg-white/10 text-white/50'
                }`}
              >
                {enabled ? 'On' : 'Off'}
              </button>
            )}
          </span>
        </div>
        <div className={`p-2.5 ${isPublicLibrary ? 'pointer-events-none opacity-60' : ''}`}>{children}</div>
      </div>
    );
  };

  const edgePath = (from: GraphNodeId, to: GraphNodeId) => {
    const a = layout[from];
    const b = layout[to];
    const ah = sizes[from]?.h ?? 120;
    const bh = sizes[to]?.h ?? 120;
    const x1 = a.x + GRAPH_NODE_WIDTH;
    const y1 = a.y + ah / 2;
    const x2 = b.x;
    const y2 = b.y + bh / 2;
    const dx = Math.max(40, Math.abs(x2 - x1) / 2);
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
  };

  const layer2Off = !config.layer2Enabled;
  const layer3Off = !config.layer3Enabled;

  return (
    <section>
      <SectionTitle icon={<Network size={12} />}>{t('play.graph.nodeGraphTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.graph.nodeGraphDescription')}
      </p>
      {windowHost && (
        <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
          {windowHost.notice === 'blocked' && !windowHost.open && (
            <span className="flex-1 text-[10px] leading-relaxed text-amber-200/80">{t('graph.nodeWindow.popupBlocked')}</span>
          )}
          {!windowHost.open && (
            <button onClick={windowHost.openWindow} className={windowButtonClass}>
              {t('graph.nodeWindow.openWindow')}
            </button>
          )}
        </div>
      )}
      {windowHost?.open ? (
        <div className="rounded border border-white/20 bg-white/5 px-4 py-3">
          <p className="text-[12px] font-bold text-white/90">{t('graph.nodeWindow.windowOpenTitle')}</p>
          <p className="mt-1 text-[11px] leading-relaxed text-white/55">
            {t('graph.nodeWindow.windowOpenNote')}
          </p>
          <div className="mt-2 flex gap-2">
            <button onClick={windowHost.focusWindow} className={windowButtonClass}>{t('graph.nodeWindow.focusWindow')}</button>
            <button onClick={windowHost.closeWindow} className={windowButtonClass}>{t('graph.nodeWindow.closeWindow')}</button>
          </div>
        </div>
      ) : (
      <>
      <div
        ref={canvasRef}
        className="relative w-full overflow-hidden rounded-2xl border border-white/10"
        style={{
          height: canvasHeight,
          backgroundImage: 'radial-gradient(circle, rgba(255,255,255,0.13) 1px, transparent 1px)',
          backgroundSize: '22px 22px',
          backgroundColor: 'rgba(255,255,255,0.02)',
        }}
      >
        <svg className="absolute inset-0 h-full w-full pointer-events-none">
          {GRAPH_EDGES.map(([from, to]) => (
            <path key={`${from}-${to}`} d={edgePath(from, to)} fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="1.5" />
          ))}
        </svg>
        {nodeCard('l2-source', 'Layer 2', 'Source', config.layer2Enabled, 'layer2Enabled', layer2Off, (
          <div className="space-y-1">
            {selectField('layer2Source', GRAPH_SOURCE_OPTIONS)}
            {paramSlider('layer2SourceSpread')}
            {routeEditor(2, 'source')}
          </div>
        ))}
        {nodeCard('l2-motion', 'Layer 2', 'Motion', null, null, layer2Off, (
          <div className="space-y-1">
            {motionSelect('layer2Type')}
            {paramSlider('layer2FlowSpeed')}
            {paramSlider('layer2Complexity')}
            {motionMixEditor(2)}
            {motionChainEditor(2)}
            {routeEditor(2, 'motion')}
            {motionGraphEditor(2)}
            {motionDagEditor(2)}
            {positionFeedbackEditor(2)}
            {warpEditor(2)}
          </div>
        ))}
        {nodeCard('l2-render', 'Layer 2', 'Render', null, null, layer2Off, (
          <div className="space-y-1">
            {selectField('layer2SpriteMode', GRAPH_SPRITE_OPTIONS)}
            {selectField('layer2ConnectionStyle', GRAPH_CONNECTION_OPTIONS)}
            {paramSlider('layer2Count')}
            {paramSlider('layer2BaseSize')}
          </div>
        ))}
        {nodeCard('l3-source', 'Layer 3', 'Source', config.layer3Enabled, 'layer3Enabled', layer3Off, (
          <div className="space-y-1">
            {selectField('layer3Source', GRAPH_SOURCE_OPTIONS)}
            {paramSlider('layer3SourceSpread')}
            {routeEditor(3, 'source')}
          </div>
        ))}
        {nodeCard('l3-motion', 'Layer 3', 'Motion', null, null, layer3Off, (
          <div className="space-y-1">
            {motionSelect('layer3Type')}
            {paramSlider('layer3FlowSpeed')}
            {paramSlider('layer3Complexity')}
            {motionMixEditor(3)}
            {motionChainEditor(3)}
            {routeEditor(3, 'motion')}
            {motionGraphEditor(3)}
            {motionDagEditor(3)}
            {positionFeedbackEditor(3)}
            {warpEditor(3)}
          </div>
        ))}
        {nodeCard('l3-render', 'Layer 3', 'Render', null, null, layer3Off, (
          <div className="space-y-1">
            {selectField('layer3SpriteMode', GRAPH_SPRITE_OPTIONS)}
            {selectField('layer3ConnectionStyle', GRAPH_CONNECTION_OPTIONS)}
            {paramSlider('layer3Count')}
            {paramSlider('layer3BaseSize')}
          </div>
        ))}
        {nodeCard('l1-core', 'Layer 1 · Core', 'SDF', config.layer1Enabled, 'layer1Enabled', !config.layer1Enabled, (
          <div className="space-y-1">
            {paramSlider('layer1Count')}
            {paramSlider('layer1SourceCount')}
            {paramSlider('layer1SourceSpread')}
          </div>
        ))}
        {nodeCard('gpgpu', 'GPGPU', 'Compute', config.gpgpuEnabled, 'gpgpuEnabled', !config.gpgpuEnabled, (
          <div className="space-y-1">
            {selectField('gpgpuEmitShape', GRAPH_EMIT_SHAPE_OPTIONS)}
            {paramSlider('gpgpuBounceRadius')}
            {paramSlider('gpgpuSeed')}
          </div>
        ))}
        {nodeCard('output', 'Output', 'Composite', null, null, false, (
          <p className="text-[11px] leading-relaxed text-white/50">
            {t('play.graph.outputNote')}
          </p>
        ))}
      </div>
      <div className="mt-2 flex justify-end">
        <button onClick={resetLayout} className="text-white/35 hover:text-white/80 text-[10px] uppercase tracking-widest">
          {t('play.graph.resetLayout')}
        </button>
      </div>
      </>
      )}
      {isPublicLibrary && <p className="text-[11px] text-white/35 mt-1">{t('play.graph.publicLibraryNote')}</p>}
    </section>
  );
};

export const ExportSection: React.FC<{
  captureRef?: React.RefObject<PointCloudCaptureState>;
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
}> = ({ captureRef, config, updateConfig }) => {
  const t = useT();
  const [status, setStatus] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [svgPlane, setSvgPlane] = React.useState<SvgPlane>('xy');
  const timerRef = React.useRef<number | null>(null);

  React.useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
    },
    [],
  );

  const requestExport = (format: 'ply' | 'svg' | 'obj' | 'stl') => {
    const state = captureRef?.current;
    if (!state) {
      setStatus(t('play.graph.exportNoChannel'));
      return;
    }
    if (busy) return;
    state.requested = true;
    setBusy(true);
    setStatus(t('play.graph.exportCapturing'));
    const startedAt = state.capturedAt;
    let tries = 0;
    timerRef.current = window.setInterval(() => {
      tries++;
      if (state.capturedAt !== startedAt && state.buffer.current) {
        if (timerRef.current !== null) window.clearInterval(timerRef.current);
        timerRef.current = null;
        setBusy(false);
        const data = state.buffer.current;
        const count = countExportablePoints(data);
        if (count === 0) {
          setStatus(t('play.graph.exportNoPoints'));
          return;
        }
        let contents: string;
        let filename: string;
        let mime: string;
        let statusMessage: string;
        if (format === 'ply') {
          contents = buildPlyPointCloud(data);
          filename = 'monosphere-particles.ply';
          mime = 'application/octet-stream';
          statusMessage = t('play.graph.exportPlyDone', { count: count.toLocaleString() });
        } else if (format === 'svg') {
          const built = buildSvgPointCloud(data, { plane: svgPlane });
          contents = built.svg;
          filename = svgPlane === 'xy' ? 'monosphere-particles-front.svg' : 'monosphere-particles-top.svg';
          mime = 'image/svg+xml';
          statusMessage = t('play.graph.exportSvgDone', { count: count.toLocaleString(), plane: svgPlane === 'xy' ? t('play.graph.exportFrontPlane') : t('play.graph.exportTopPlane') });
        } else {
          // Mesh formats reuse this same captured buffer: the particle
          // field is a texSize × texSize grid, so neighbouring texels
          // triangulate directly (see lib/meshExport.ts).
          const grid = extractGridPositions(data, state.texSize);
          if (!grid) {
            setStatus(t('play.graph.exportNoGrid'));
            return;
          }
          const stats = countMeshExport(grid.positions, grid.width, grid.height);
          if (stats.faces === 0) {
            setStatus(t('play.graph.exportNoFaces'));
            return;
          }
          if (format === 'obj') {
            contents = buildObjFromGrid(grid.positions, grid.width, grid.height);
            filename = 'monosphere-mesh.obj';
          } else {
            contents = buildStlFromGrid(grid.positions, grid.width, grid.height);
            filename = 'monosphere-mesh.stl';
          }
          mime = 'application/octet-stream';
          statusMessage = t('play.graph.exportMeshDone', { faces: stats.faces.toLocaleString(), vertices: stats.vertices.toLocaleString(), format: format.toUpperCase(), width: grid.width, height: grid.height });
        }
        const blob = new Blob([contents], { type: mime });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
        setStatus(statusMessage);
        return;
      }
      if (tries >= 20) {
        if (timerRef.current !== null) window.clearInterval(timerRef.current);
        timerRef.current = null;
        setBusy(false);
        setStatus(t('play.graph.exportCaptureTimeout'));
      }
    }, 200);
  };

  return (
    <section>
      <SectionTitle icon={<FileDown size={12} />}>{t('play.graph.exportTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.graph.exportDescription')}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => requestExport('ply')}
          disabled={busy}
          className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
        >
          {busy ? t('play.graph.exportFetching') : t('play.graph.exportPlyButton')}
        </button>
        <button
          onClick={() => requestExport('svg')}
          disabled={busy}
          className="px-4 py-2 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
        >
          {busy ? t('play.graph.exportFetching') : t('play.graph.exportSvgButton')}
        </button>
        <select
          value={svgPlane}
          onChange={(event) => setSvgPlane(event.target.value as SvgPlane)}
          className="bg-white/5 border border-white/10 rounded px-2 py-2 text-xs outline-none focus:border-white/40"
        >
          <option value="xy" className="bg-neutral-900">{t('play.graph.exportFrontOption')}</option>
          <option value="xz" className="bg-neutral-900">{t('play.graph.exportTopOption')}</option>
        </select>
        <button
          onClick={() => requestExport('obj')}
          disabled={busy}
          className="px-4 py-2 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
        >
          {busy ? t('play.graph.exportFetching') : t('play.graph.exportObjButton')}
        </button>
        <button
          onClick={() => requestExport('stl')}
          disabled={busy}
          className="px-4 py-2 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
        >
          {busy ? t('play.graph.exportFetching') : t('play.graph.exportStlButton')}
        </button>
      </div>
      {status && <p className="text-[11px] text-white/55 mt-3">{status}</p>}
      <DeterministicRenderControls config={config} updateConfig={updateConfig} />
    </section>
  );
};

type CsgOperandKindUi = CsgPrimitiveKind | 'extrude' | 'mesh';

const CSG_PRIMITIVE_OPTIONS: { value: CsgOperandKindUi; labelId: UiStringId }[] = [
  { value: 'cube', labelId: 'play.graph.primCube' },
  { value: 'sphere', labelId: 'play.graph.primSphere' },
  { value: 'cylinder', labelId: 'play.graph.primCylinder' },
  { value: 'cone', labelId: 'play.graph.primCone' },
  { value: 'torus', labelId: 'play.graph.primTorus' },
  { value: 'extrude', labelId: 'play.graph.primExtrude' },
  { value: 'mesh', labelId: 'play.graph.primMesh' },
];

// Phase CC: CSG panel (final CSG brief, 第1弾). Primitives are
// combined in the manifold-3d worker (lib/csg.ts); the result
// can be pushed into the morph path as indexed OBJ text, which
// also makes it the OBJ-mesh / mesh-SDF source (the three share
// gpgpuMorphObjSource). Nothing runs — and no worker or WASM is
// loaded — until the user presses 実行 with CSG enabled.
export const CsgSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
}> = ({ config, updateConfig }) => {
  const t = useT();
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState('');
  const [result, setResult] = React.useState<CsgResultData | null>(() => getLastCsgRun()?.result ?? null);
  const [fromCache, setFromCache] = React.useState(false);
  const [meshImportNote, setMeshImportNote] = React.useState<string | null>(null);
  const [morphBackupTaken, setMorphBackupTaken] = React.useState(false);
  // Text extrusion (Phase 17 stage 3): the font lives in the
  // session holder of lib/textExtrude.ts; this state is only
  // the panel's view of it (label / status / last result).
  const formatTextFontLabel = (s: TextExtrudeSessionFont): string =>
    `${s.fileName}${s.info.familyName ? ` — ${s.info.familyName}${s.info.styleName ? ' ' + s.info.styleName : ''}` : ''}（${s.info.unitsPerEm} units/em）`;
  const [textFontLabel, setTextFontLabel] = React.useState<string>(() => {
    const s = getTextExtrudeSessionFont();
    return s ? formatTextFontLabel(s) : '';
  });
  // Font-selection race guard (BUNDLE-02-OPENTYPE): parsing is
  // async now (opentype.js loads on demand), so an earlier
  // selection can finish AFTER a later one — the first pick
  // waits on the chunk fetch while a later pick may find the
  // library already cached. Every selection takes the next
  // token; a completion whose token is no longer the latest is
  // dropped instead of overwriting the newer selection.
  const textFontSelectionRef = React.useRef(0);
  const [textBusy, setTextBusy] = React.useState(false);
  const [textStatus, setTextStatus] = React.useState('');
  const [textResult, setTextResult] = React.useState<{ volume: number; triangles: number; area: number } | null>(null);
  // Text assets (lib/gpgpuTextAssets.ts): the document is
  // parsed on every render (the curve-asset window's
  // reading discipline); only the selection and the name
  // being typed are local state.
  const textAssetDoc = parseTextAssets(config.gpgpuTextAssets);
  const [textAssetSelected, setTextAssetSelected] = React.useState('');
  const [textAssetName, setTextAssetName] = React.useState('');
  const selectedTextAsset = textAssetDoc.assets.find((a) => a.name === textAssetSelected) ?? null;
  const applyTextAsset = () => {
    if (!selectedTextAsset) return;
    const patch = textAssetConfigPatch(selectedTextAsset);
    updateConfig('gpgpuTextExtrudeText', patch.gpgpuTextExtrudeText);
    updateConfig('gpgpuTextExtrudeDepth', patch.gpgpuTextExtrudeDepth);
    updateConfig('gpgpuTextExtrudeFlatness', patch.gpgpuTextExtrudeFlatness);
    updateConfig('gpgpuTextWritingMode', patch.gpgpuTextWritingMode);
    updateConfig('gpgpuTextLetterSpacing', patch.gpgpuTextLetterSpacing);
    updateConfig('gpgpuTextLinePitch', patch.gpgpuTextLinePitch);
    updateConfig('gpgpuTextAlign', patch.gpgpuTextAlign);
    updateConfig('gpgpuTextTypesettingRules', patch.gpgpuTextTypesettingRules);
  };
  const saveTextAsset = () => {
    const name = textAssetName.trim();
    if (!name) return;
    const next = upsertTextAsset(textAssetDoc, textAssetFromConfig(config, name));
    updateConfig('gpgpuTextAssets', serializeTextAssets(next));
    setTextAssetSelected(name);
  };
  const deleteTextAsset = () => {
    if (!selectedTextAsset) return;
    updateConfig('gpgpuTextAssets', serializeTextAssets(removeTextAsset(textAssetDoc, selectedTextAsset.name)));
    setTextAssetSelected('');
  };

  const historyEntries = React.useMemo(
    () => parseCsgHistory(config.gpgpuCsgHistoryJson),
    [config.gpgpuCsgHistoryJson],
  );
  const effectiveMeshTextB = resolveCsgMeshTextB(config.gpgpuCsgMeshObjText, config.gpgpuCsgMeshObjTextB);

  const customParseUi = React.useMemo(
    () => (config.gpgpuCsgExtrudeProfile === 'custom'
      ? parseFreeformText(config.gpgpuCsgExtrudeCustomText)
      : null),
    [config.gpgpuCsgExtrudeProfile, config.gpgpuCsgExtrudeCustomText],
  );

  const usesMeshUi = config.gpgpuCsgPrimitiveA === 'mesh' || config.gpgpuCsgPrimitiveB === 'mesh';
  const meshParseUi = React.useMemo(() => {
    if (!usesMeshUi) return null;
    const mesh = parseCsgMeshText(config.gpgpuCsgMeshObjText);
    if (!mesh) return { ok: false, reason: t('play.graph.meshParseFail') } as const;
    const gate = checkWatertightGate(mesh.positions, mesh.indices);
    return {
      ok: gate.ok || gate.skipped,
      gate,
      vertexCount: mesh.vertexCount,
      triangleCount: mesh.triangleCount,
    } as const;
  }, [usesMeshUi, config.gpgpuCsgMeshObjText]);

  const meshParseUiB = React.useMemo(() => {
    if (config.gpgpuCsgPrimitiveB !== 'mesh') return null;
    const mesh = parseCsgMeshText(effectiveMeshTextB);
    if (!mesh) return { ok: false, reason: t('play.graph.meshParseFail') } as const;
    const gate = checkWatertightGate(mesh.positions, mesh.indices);
    return {
      ok: gate.ok || gate.skipped,
      gate,
      vertexCount: mesh.vertexCount,
      triangleCount: mesh.triangleCount,
    } as const;
  }, [config.gpgpuCsgPrimitiveB, effectiveMeshTextB]);

  const buildOperand = (
    kind: CsgOperandKindUi,
    size: number,
    offset: readonly [number, number, number],
    customPolygons?: readonly (readonly (readonly [number, number])[])[],
    meshOperand?: CsgOperand | null,
  ): CsgOperand => {
    if (kind === 'mesh') {
      // Built by run() via buildMeshOperandFromObj (raw
      // units + this operand's offset). The fallback is
      // unreachable: run() aborts when the build fails.
      return meshOperand ?? { type: 'mesh', positions: new Float32Array(0), indices: null };
    }
    if (kind === 'extrude') {
      return {
        type: 'extrude',
        spec: {
          profile: config.gpgpuCsgExtrudeProfile,
          size,
          segments: config.gpgpuCsgSegments,
          height: config.gpgpuCsgExtrudeHeight,
          divisions: config.gpgpuCsgExtrudeDivisions,
          twistDegrees: config.gpgpuCsgExtrudeTwist,
          scaleTop: config.gpgpuCsgExtrudeScaleTop,
          offset,
          ...(config.gpgpuCsgExtrudeProfile === 'custom'
            ? { customPolygons: customPolygons ?? [] }
            : {}),
        },
      };
    }
    return {
      type: 'primitive',
      spec: {
        kind,
        size,
        segments: config.gpgpuCsgSegments,
        offset,
      },
    };
  };

  const run = async () => {
    if (busy) return;
    setBusy(true);
    setStatus(t('play.graph.csgComputing'));
    const usesCustom = (config.gpgpuCsgPrimitiveA === 'extrude' || config.gpgpuCsgPrimitiveB === 'extrude')
      && config.gpgpuCsgExtrudeProfile === 'custom';
    const customParse = usesCustom ? parseFreeformText(config.gpgpuCsgExtrudeCustomText) : null;
    if (customParse && !customParse.ok) {
      setStatus(t('play.graph.customProfileUnreadable', { reason: customParse.reason }));
      setBusy(false);
      return;
    }
    const aOffset: readonly [number, number, number] = [
      config.gpgpuCsgOffsetAX,
      config.gpgpuCsgOffsetAY,
      config.gpgpuCsgOffsetAZ,
    ];
    const bOffset: readonly [number, number, number] = [
      config.gpgpuCsgOffsetBX,
      config.gpgpuCsgOffsetBY,
      config.gpgpuCsgOffsetBZ,
    ];
    const meshA = config.gpgpuCsgPrimitiveA === 'mesh'
      ? buildMeshOperandFromObj(config.gpgpuCsgMeshObjText, aOffset)
      : null;
    const meshB = config.gpgpuCsgPrimitiveB === 'mesh'
      ? buildMeshOperandFromObj(effectiveMeshTextB, bOffset)
      : null;
    const meshFail = (meshA && !meshA.ok ? meshA : null) ?? (meshB && !meshB.ok ? meshB : null);
    if (meshFail) {
      setStatus(t('play.graph.meshUnreadable', { reason: meshFail.reason }));
      setBusy(false);
      return;
    }
    const a: CsgOperand = buildOperand(config.gpgpuCsgPrimitiveA, config.gpgpuCsgSizeA, aOffset, customParse?.polygons,
      meshA && meshA.ok ? meshA.operand : null);
    const b: CsgOperand = buildOperand(config.gpgpuCsgPrimitiveB, config.gpgpuCsgSizeB, bOffset, customParse?.polygons,
      meshB && meshB.ok ? meshB.operand : null);
    try {
      const out = await runCsgOperation(a, b, config.gpgpuCsgOperation, config.gpgpuCsgFinish, config.gpgpuCsgRefineDivisions);
      const cached = getLastCsgRun()?.fromCache ?? false;
      setResult(out);
      setFromCache(cached);
      const opLabel = config.gpgpuCsgOperation === 'union' ? t('play.graph.opUnion') : config.gpgpuCsgOperation === 'difference' ? t('play.graph.opDifference') : t('play.graph.opIntersection');
      updateConfig(
        'gpgpuCsgHistoryJson',
        appendCsgHistory(
          config.gpgpuCsgHistoryJson,
          buildCsgHistoryEntry(out, config.gpgpuCsgOperation, `${opLabel} · ${formatUiDateTime(new Date())}`),
        ),
      );
      setStatus(
        t('play.graph.csgDone', {
          volume: out.volume.toFixed(4),
          triangles: out.triangles.toLocaleString(),
          euler: out.gate.euler,
          components: out.gate.components,
          genus: out.gate.genus,
        }) +
          (config.gpgpuCsgFinish === 'hull' ? t('play.graph.csgFinishHull') : '') +
          (config.gpgpuCsgFinish === 'refine' ? t('play.graph.csgFinishRefine', { divisions: config.gpgpuCsgRefineDivisions }) : '') +
          (cached ? t('play.graph.csgCached') : ''),
      );
    } catch (e) {
      setResult(null);
      if (e instanceof CsgError && e.code === 'EMPTY_RESULT') {
        setStatus(t('play.graph.csgEmptyResult'));
      } else {
        setStatus(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setBusy(false);
    }
  };

  const takeIntoMorph = () => {
    if (!result) return;
    const text = buildIndexedObjText(result.positions, result.indices, 'csg-result');
    const plan = planMorphTakeIn(config.gpgpuMorphObjSource, text);
    updateConfig('gpgpuCsgMorphBackupObjText', plan.backupObjText);
    updateConfig('gpgpuMorphObjSource', plan.morphObjSource);
    updateConfig('gpgpuObjMeshEnabled', true);
    setMorphBackupTaken(true);
    setStatus(t('play.graph.morphTakeInDone'));
  };

  const restoreMorphBackup = () => {
    const plan = planMorphRestore(config.gpgpuCsgMorphBackupObjText);
    updateConfig('gpgpuMorphObjSource', plan.morphObjSource);
    setStatus(t('play.graph.morphRestoreDone'));
  };

  const handleTextFontFile = (f: File | undefined) => {
    if (!f) return;
    // Any new selection supersedes a parse still in flight.
    textFontSelectionRef.current += 1;
    const selection = textFontSelectionRef.current;
    if (!isTextExtrudeFontFileName(f.name)) {
      clearTextExtrudeSessionFont();
      setTextFontLabel('');
      setTextStatus(t('play.graph.textFontUnsupported', { name: f.name }));
      return;
    }
    void (async () => {
      const parsed = await parseTextExtrudeFont(await f.arrayBuffer());
      if (selection !== textFontSelectionRef.current) return; // superseded by a newer selection
      if (!parsed.ok) {
        clearTextExtrudeSessionFont();
        setTextFontLabel('');
        setTextStatus(parsed.reason);
        return;
      }
      const entry: TextExtrudeSessionFont = { font: parsed.font, info: parsed.info, fileName: f.name };
      setTextExtrudeSessionFont(entry);
      setTextFontLabel(formatTextFontLabel(entry));
      setTextStatus(t('play.graph.textFontLoaded'));
    })();
  };

  const runTextExtrude = async () => {
    if (textBusy) return;
    const session = getTextExtrudeSessionFont();
    if (!session) {
      setTextStatus(t('play.graph.textFontNotLoaded'));
      return;
    }
    const layoutRes = layoutTextExtrudeContours(
      session.font,
      config.gpgpuTextExtrudeText,
      config.gpgpuTextExtrudeFlatness,
      {
        writingMode: config.gpgpuTextWritingMode,
        letterSpacingEm: config.gpgpuTextLetterSpacing,
        linePitchEm: config.gpgpuTextLinePitch,
        align: config.gpgpuTextAlign,
        typesettingRules: config.gpgpuTextTypesettingRules,
      },
    );
    if (!layoutRes.ok) {
      setTextStatus(layoutRes.reason);
      return;
    }
    const v = validateContours(layoutRes.layout.contours, t('play.graph.contourLabelText'));
    if (!v.ok) {
      setTextStatus(v.reason);
      return;
    }
    if (!(config.gpgpuTextExtrudeDepth > 0)) {
      setTextStatus(t('play.graph.textDepthPositive'));
      return;
    }
    setTextBusy(true);
    setTextStatus(t('play.graph.textComputing'));
    try {
      const out = await runCrossSectionExtrude({
        contours: layoutRes.layout.contours,
        height: config.gpgpuTextExtrudeDepth,
        divisions: 0,
        twistDegrees: 0,
        scaleTop: 1,
      });
      const text = buildIndexedObjText(out.positions, out.indices, 'text-extrude');
      const plan = planMorphTakeIn(config.gpgpuMorphObjSource, text);
      updateConfig('gpgpuCsgMorphBackupObjText', plan.backupObjText);
      updateConfig('gpgpuMorphObjSource', plan.morphObjSource);
      updateConfig('gpgpuObjMeshEnabled', true);
      setMorphBackupTaken(true);
      setTextResult({ volume: out.volume, triangles: out.triangles, area: out.area });
      setTextStatus(
        t('play.graph.textTakeInDone', {
          islands: layoutRes.layout.islandCount,
          holes: layoutRes.layout.holeCount,
          area: out.area.toFixed(4),
        }),
      );
    } catch (e) {
      setTextResult(null);
      setTextStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setTextBusy(false);
    }
  };

  const importSceneObjMesh = () => {
    const res = buildSceneObjMeshOperandText(config.gpgpuMorphObjSource);
    if (!res.ok) {
      setStatus(t('play.graph.sceneObjImportFail', { reason: res.reason }));
      return;
    }
    if (res.objText.length > MESH_OBJ_TEXT_MAX_CHARS) {
      setStatus(t('play.graph.sceneObjTooLarge', { max: MESH_OBJ_TEXT_MAX_CHARS.toLocaleString() }));
      return;
    }
    updateConfig('gpgpuCsgMeshObjText', res.objText);
    updateConfig('gpgpuCsgPrimitiveA', 'mesh');
    setStatus(
      t('play.graph.sceneObjImported', {
        vertices: res.vertexCount.toLocaleString(),
        triangles: res.triangleCount.toLocaleString(),
        volume: res.volume.toFixed(4),
      }),
    );
  };

  const chainResultToA = () => {
    if (!result) return;
    const text = buildResultChainOperandText(result);
    if (text.length > MESH_OBJ_TEXT_MAX_CHARS) {
      setStatus(t('play.graph.chainTooLarge', { max: MESH_OBJ_TEXT_MAX_CHARS.toLocaleString() }));
      return;
    }
    updateConfig('gpgpuCsgMeshObjText', text);
    updateConfig('gpgpuCsgPrimitiveA', 'mesh');
    setStatus(t('play.graph.chainDone'));
  };

  const setHistoryEntryAsOperand = (entry: CsgHistoryEntry, side: 'A' | 'B') => {
    if (side === 'A') {
      updateConfig('gpgpuCsgMeshObjText', entry.objText);
      updateConfig('gpgpuCsgPrimitiveA', 'mesh');
    } else {
      updateConfig('gpgpuCsgMeshObjTextB', entry.objText);
      updateConfig('gpgpuCsgPrimitiveB', 'mesh');
    }
    setStatus(t('play.graph.historySetOperand', { label: entry.label, side, volume: entry.volume.toFixed(4), triangles: entry.triangles.toLocaleString() }));
  };

  const exportResult = async (format: 'glb' | '3mf' | 'stl') => {
    if (!result || busy) return;
    setBusy(true);
    try {
      const { exportCsgResult } = await import('../lib/csgExport');
      const out = await exportCsgResult(result, format);
      const blob = new Blob([out.bytes], { type: out.mime });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = out.filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      setStatus(
        t('play.graph.exportResultDone', { format: format.toUpperCase(), bytes: out.bytes.byteLength.toLocaleString() }) +
          (format === 'glb'
            ? t('play.graph.exportGlbNote')
            : format === '3mf'
              ? t('play.graph.export3mfNote')
              : t('play.graph.exportStlNote')),
      );
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const selectClass =
    'bg-white/5 border border-white/10 rounded px-2 py-2 text-xs outline-none focus:border-white/40 w-full';
  const selectStyle = { backgroundColor: undefined } as const;

  return (
    <section>
      <SectionTitle icon={<Box size={12} />}>{t('play.graph.csgTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.graph.csgDescription')}
      </p>
      <ShapeAuthorHostRow config={config} updateConfig={updateConfig} />
      <Toggle
        label={t('play.graph.csgEnabledLabel')}
        value={config.gpgpuCsgEnabled}
        options={[
          { label: 'OFF', val: false },
          { label: 'ON', val: true },
        ]}
        onChange={(v) => updateConfig('gpgpuCsgEnabled', v)}
      />
      {config.gpgpuCsgEnabled && (
        <div>
          <div className="grid grid-cols-2 gap-3 mb-4">
            <label className="block">
              <span className="block mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('play.graph.operandA')}</span>
              <select
                value={config.gpgpuCsgPrimitiveA}
                onChange={(e) => updateConfig('gpgpuCsgPrimitiveA', e.target.value as CsgOperandKindUi)}
                className={selectClass}
                style={selectStyle}
              >
                {CSG_PRIMITIVE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value} className="bg-neutral-900">{t(o.labelId)}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="block mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('play.graph.operandB')}</span>
              <select
                value={config.gpgpuCsgPrimitiveB}
                onChange={(e) => updateConfig('gpgpuCsgPrimitiveB', e.target.value as CsgOperandKindUi)}
                className={selectClass}
                style={selectStyle}
              >
                {CSG_PRIMITIVE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value} className="bg-neutral-900">{t(o.labelId)}</option>
                ))}
              </select>
            </label>
          </div>
          <Toggle
            label={t('play.graph.operationLabel')}
            value={config.gpgpuCsgOperation}
            options={[
              { label: t('play.graph.opUnion'), val: 'union' as const },
              { label: t('play.graph.opDifference'), val: 'difference' as const },
              { label: t('play.graph.opIntersection'), val: 'intersection' as const },
            ]}
            onChange={(v) => updateConfig('gpgpuCsgOperation', v)}
          />
          <Toggle
            label={t('play.graph.finishLabel')}
            value={config.gpgpuCsgFinish}
            options={[
              { label: t('play.graph.finishNone'), val: 'none' as const },
              { label: t('play.graph.finishHull'), val: 'hull' as const },
              { label: t('play.graph.finishRefine'), val: 'refine' as const },
            ]}
            onChange={(v) => updateConfig('gpgpuCsgFinish', v)}
          />
          {config.gpgpuCsgFinish === 'refine' && (
            <Slider label={t('play.graph.refineDivisions')} value={config.gpgpuCsgRefineDivisions} min={2} max={3} step={1} onChange={(v) => updateConfig('gpgpuCsgRefineDivisions', v)} />
          )}
          <Slider label={t('play.graph.sizeA')} value={config.gpgpuCsgSizeA} min={0.2} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuCsgSizeA', v)} />
          <Slider label={t('play.graph.offsetAX')} value={config.gpgpuCsgOffsetAX} min={-3} max={3} step={0.1} onChange={(v) => updateConfig('gpgpuCsgOffsetAX', v)} />
          <Slider label={t('play.graph.offsetAY')} value={config.gpgpuCsgOffsetAY} min={-3} max={3} step={0.1} onChange={(v) => updateConfig('gpgpuCsgOffsetAY', v)} />
          <Slider label={t('play.graph.offsetAZ')} value={config.gpgpuCsgOffsetAZ} min={-3} max={3} step={0.1} onChange={(v) => updateConfig('gpgpuCsgOffsetAZ', v)} />
          <Slider label={t('play.graph.sizeB')} value={config.gpgpuCsgSizeB} min={0.2} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuCsgSizeB', v)} />
          <Slider label={t('play.graph.segmentsLabel')} value={config.gpgpuCsgSegments} min={4} max={128} step={4} onChange={(v) => updateConfig('gpgpuCsgSegments', v)} />
          <Slider label={t('play.graph.offsetBX')} value={config.gpgpuCsgOffsetBX} min={-3} max={3} step={0.1} onChange={(v) => updateConfig('gpgpuCsgOffsetBX', v)} />
          <Slider label={t('play.graph.offsetBY')} value={config.gpgpuCsgOffsetBY} min={-3} max={3} step={0.1} onChange={(v) => updateConfig('gpgpuCsgOffsetBY', v)} />
          <Slider label={t('play.graph.offsetBZ')} value={config.gpgpuCsgOffsetBZ} min={-3} max={3} step={0.1} onChange={(v) => updateConfig('gpgpuCsgOffsetBZ', v)} />
          {(config.gpgpuCsgPrimitiveA === 'extrude' || config.gpgpuCsgPrimitiveB === 'extrude') && (
            <div className="mt-2">
              <label className="block mb-3">
                <span className="block mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('play.graph.extrudeProfileLabel')}</span>
                <select
                  value={config.gpgpuCsgExtrudeProfile}
                  onChange={(e) => updateConfig('gpgpuCsgExtrudeProfile', e.target.value as 'square' | 'circle' | 'polygon' | 'custom')}
                  className={selectClass}
                  style={selectStyle}
                >
                  <option value="square" className="bg-neutral-900">{t('play.graph.profileSquare')}</option>
                  <option value="circle" className="bg-neutral-900">{t('play.graph.profileCircle')}</option>
                  <option value="polygon" className="bg-neutral-900">{t('play.graph.profilePolygon')}</option>
                  <option value="custom" className="bg-neutral-900">{t('play.graph.profileCustom')}</option>
                </select>
              </label>
              <Slider label={t('play.graph.extrudeHeight')} value={config.gpgpuCsgExtrudeHeight} min={0.1} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuCsgExtrudeHeight', v)} />
              <Slider label={t('play.graph.extrudeTwist')} value={config.gpgpuCsgExtrudeTwist} min={-360} max={360} step={5} onChange={(v) => updateConfig('gpgpuCsgExtrudeTwist', v)} />
              <Slider label={t('play.graph.extrudeScaleTop')} value={config.gpgpuCsgExtrudeScaleTop} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuCsgExtrudeScaleTop', v)} />
              <Slider label={t('play.graph.extrudeDivisions')} value={config.gpgpuCsgExtrudeDivisions} min={0} max={32} step={1} onChange={(v) => updateConfig('gpgpuCsgExtrudeDivisions', v)} />
              <p className="text-[11px] leading-relaxed text-white/45 mt-1">
                {t('play.graph.extrudeNote')}
              </p>
              {config.gpgpuCsgExtrudeProfile === 'custom' && (
                <div className="mt-2">
                  <span className="block mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('play.graph.customProfileLabel')}</span>
                  <textarea
                    value={config.gpgpuCsgExtrudeCustomText}
                    onChange={(event) => updateConfig('gpgpuCsgExtrudeCustomText', event.target.value.slice(0, 200_000))}
                    spellCheck={false}
                    rows={5}
                    className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
                    placeholder={t('play.graph.customProfilePlaceholder')}
                  />
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <label className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10 cursor-pointer">
                      {t('play.graph.loadSvgText')}
                      <input
                        type="file"
                        accept=".svg,.txt,image/svg+xml,text/plain"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void f.text().then((t) => updateConfig('gpgpuCsgExtrudeCustomText', t.slice(0, 200_000)));
                          e.target.value = '';
                        }}
                      />
                    </label>
                    <span className="text-[10px] text-white/50">
                      {customParseUi
                        ? customParseUi.ok
                          ? t('play.graph.customParseSummary', {
                              shapes: customParseUi.polygons.length,
                              points: customParseUi.pointCount,
                              format: customParseUi.format === 'points' ? t('play.graph.formatPoints') : customParseUi.format === 'svg-path' ? t('play.graph.formatSvgPath') : t('play.graph.formatSvgDoc'),
                            })
                          : t('play.graph.parseUnreadable', { reason: customParseUi.reason })
                        : ''}
                    </span>
                  </div>
                  <CsgFreeformEditor
                    text={config.gpgpuCsgExtrudeCustomText}
                    onChange={(t) => updateConfig('gpgpuCsgExtrudeCustomText', t)}
                  />
                </div>
              )}
            </div>
          )}
          {usesMeshUi && (
            <div className="mt-2">
              <span className="block mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('play.graph.meshLabel')}</span>
              <textarea
                value={config.gpgpuCsgMeshObjText}
                onChange={(event) => updateConfig('gpgpuCsgMeshObjText', event.target.value.slice(0, MESH_OBJ_TEXT_MAX_CHARS))}
                spellCheck={false}
                rows={5}
                className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
                placeholder={t('play.graph.meshPlaceholder')}
              />
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <label className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10 cursor-pointer">
                  {t('play.graph.loadObjText')}
                  <input
                    type="file"
                    accept=".obj,.txt,text/plain"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void f.text().then((t) => updateConfig('gpgpuCsgMeshObjText', t.slice(0, MESH_OBJ_TEXT_MAX_CHARS)));
                      e.target.value = '';
                    }}
                  />
                </label>
                <label className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10 cursor-pointer">
                  {t('play.graph.loadStlGltf')}
                  <input
                    type="file"
                    accept=".stl,.glb,.gltf"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (!f) return;
                      void (async () => {
                        const res = await importMeshFileToObjText(f.name, await f.arrayBuffer());
                        if (res.ok) {
                          updateConfig('gpgpuCsgMeshObjText', res.objText);
                          setMeshImportNote(
                            t('play.graph.meshFileImported', {
                              format: res.format === 'stl' ? 'STL' : 'glTF',
                              name: f.name,
                              vertices: res.vertexCount.toLocaleString(),
                              triangles: res.triangleCount.toLocaleString(),
                            }),
                          );
                        } else {
                          setMeshImportNote(t('play.graph.meshImportFail', { reason: res.reason }));
                        }
                      })();
                    }}
                  />
                </label>
                <span className="text-[10px] text-white/50">
                  {meshParseUi
                    ? 'reason' in meshParseUi
                      ? t('play.graph.parseUnreadable', { reason: String(meshParseUi.reason) })
                      : meshParseUi.gate.skipped
                        ? t('play.graph.meshGateSkipped', { vertices: meshParseUi.vertexCount, triangles: meshParseUi.triangleCount })
                        : meshParseUi.ok
                          ? t('play.graph.meshGateOk', { vertices: meshParseUi.vertexCount, triangles: meshParseUi.triangleCount, genus: meshParseUi.gate.genus })
                          : t('play.graph.meshGateFail', { reason: String(meshParseUi.gate.reason) })
                    : ''}
                </span>
              </div>
              {meshImportNote && (
                <p className="text-[11px] leading-relaxed text-white/60 mt-1">{meshImportNote}</p>
              )}
              <p className="text-[11px] leading-relaxed text-white/45 mt-1">
                {t('play.graph.meshNote')}
              </p>
              {config.gpgpuCsgPrimitiveB === 'mesh' && (
                <div className="mt-3">
                  <span className="block mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('play.graph.meshBLabel')}</span>
                  <textarea
                    value={config.gpgpuCsgMeshObjTextB}
                    onChange={(event) => updateConfig('gpgpuCsgMeshObjTextB', event.target.value.slice(0, MESH_OBJ_TEXT_MAX_CHARS))}
                    spellCheck={false}
                    rows={5}
                    className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
                    placeholder={t('play.graph.meshBPlaceholder')}
                  />
                  <span className="text-[10px] text-white/50">
                    {config.gpgpuCsgMeshObjTextB === ''
                      ? t('play.graph.meshBEmpty')
                      : meshParseUiB
                        ? 'reason' in meshParseUiB
                          ? t('play.graph.parseUnreadable', { reason: String(meshParseUiB.reason) })
                          : meshParseUiB.gate.skipped
                            ? t('play.graph.meshGateSkipped', { vertices: meshParseUiB.vertexCount, triangles: meshParseUiB.triangleCount })
                            : meshParseUiB.ok
                              ? t('play.graph.meshGateOk', { vertices: meshParseUiB.vertexCount, triangles: meshParseUiB.triangleCount, genus: meshParseUiB.gate.genus })
                              : t('play.graph.meshGateFail', { reason: String(meshParseUiB.gate.reason) })
                        : ''}
                  </span>
                </div>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <button
              onClick={importSceneObjMesh}
              disabled={busy}
              className="px-4 py-2 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
            >
              {t('play.graph.importSceneObjButton')}
            </button>
            <span className="text-[10px] text-white/40">{t('play.graph.displayCoordsNote')}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <button
              onClick={run}
              disabled={busy}
              className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
            >
              {busy ? t('play.graph.computing') : t('play.graph.runCsg')}
            </button>
            <button
              onClick={takeIntoMorph}
              disabled={!result || busy}
              className="px-4 py-2 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
            >
              {t('play.graph.takeIntoMorphButton')}
            </button>
            <button
              onClick={chainResultToA}
              disabled={!result || busy}
              className="px-4 py-2 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
            >
              {t('play.graph.chainToAButton')}
            </button>
            <button
              onClick={restoreMorphBackup}
              disabled={busy || (!morphBackupTaken && config.gpgpuCsgMorphBackupObjText === '')}
              className="px-4 py-2 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
            >
              {t('play.graph.restoreButton')}
            </button>
            <button
              onClick={() => void exportResult('glb')}
              disabled={!result || busy}
              className="px-4 py-2 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
            >
              {t('play.graph.exportGlbButton')}
            </button>
            <button
              onClick={() => void exportResult('3mf')}
              disabled={!result || busy}
              className="px-4 py-2 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
            >
              {t('play.graph.export3mfButton')}
            </button>
            <button
              onClick={() => void exportResult('stl')}
              disabled={!result || busy}
              className="px-4 py-2 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
            >
              {t('play.graph.csgExportStlButton')}
            </button>
            {fromCache && result && <span className="text-[10px] text-white/40">{t('play.graph.cachedShowing')}</span>}
          </div>
          <p className="text-[11px] leading-relaxed text-white/45 mt-1">
            {t('play.graph.exportFormatsNote')}
          </p>
          {historyEntries.length > 0 && (
            <div className="mt-3">
              <span className="block mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('play.graph.historyTitle')}</span>
              <ul className="space-y-1.5">
                {historyEntries.map((entry, i) => (
                  <li key={`${entry.label}-${i}`} className="flex flex-wrap items-center gap-2 text-[11px] text-white/60">
                    <span className="min-w-0 flex-1 truncate" title={entry.label}>
                      {t('play.graph.historyEntry', { label: entry.label, volume: entry.volume.toFixed(4), triangles: entry.triangles.toLocaleString() })}
                    </span>
                    <button
                      onClick={() => setHistoryEntryAsOperand(entry, 'A')}
                      disabled={busy}
                      className="px-3 py-1 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
                    >
                      {t('play.graph.setAsA')}
                    </button>
                    <button
                      onClick={() => setHistoryEntryAsOperand(entry, 'B')}
                      disabled={busy}
                      className="px-3 py-1 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
                    >
                      {t('play.graph.setAsB')}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="mt-4 rounded border border-white/10 bg-white/5 p-3">
            <span className="block mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65">{t('play.graph.textExtrudeTitle')}</span>
            <p className="text-[11px] leading-relaxed text-white/45 mb-2">
              {t('play.graph.textExtrudeNote')}
            </p>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <label className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10 cursor-pointer">
                {t('play.graph.loadFont')}
                <input
                  type="file"
                  accept=".ttf,.otf"
                  className="hidden"
                  onChange={(e) => {
                    handleTextFontFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </label>
              <span className="text-[10px] text-white/50">{textFontLabel || t('play.graph.fontNone')}</span>
            </div>
            <textarea
              value={config.gpgpuTextExtrudeText}
              onChange={(event) => updateConfig('gpgpuTextExtrudeText', event.target.value.slice(0, 2_000))}
              spellCheck={false}
              rows={3}
              className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[11px] leading-relaxed text-white/85 outline-none focus:border-white/40"
              placeholder={t('play.graph.textExtrudePlaceholder')}
            />
            <Slider label={t('play.graph.textDepth')} value={config.gpgpuTextExtrudeDepth} min={0.05} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuTextExtrudeDepth', v)} />
            <Slider label={t('play.graph.textFlatness')} value={config.gpgpuTextExtrudeFlatness} min={0.0005} max={0.05} step={0.0005} onChange={(v) => updateConfig('gpgpuTextExtrudeFlatness', v)} />
            <Toggle label={t('play.graph.writingModeLabel')} value={config.gpgpuTextWritingMode} options={[{ label: t('play.graph.writingHorizontal'), val: 'horizontal' }, { label: t('play.graph.writingVertical'), val: 'vertical' }]} onChange={(v) => updateConfig('gpgpuTextWritingMode', v)} />
            <Slider label={t('play.graph.letterSpacing')} value={config.gpgpuTextLetterSpacing} min={-0.05} max={0.5} step={0.01} onChange={(v) => updateConfig('gpgpuTextLetterSpacing', v)} />
            <Slider label={t('play.graph.linePitch')} value={config.gpgpuTextLinePitch} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuTextLinePitch', v)} />
            <Toggle label={t('play.graph.alignLabel')} value={config.gpgpuTextAlign} options={[{ label: t('play.graph.alignStart'), val: 'start' }, { label: t('play.graph.alignCenter'), val: 'center' }, { label: t('play.graph.alignEnd'), val: 'end' }]} onChange={(v) => updateConfig('gpgpuTextAlign', v)} />
            <Toggle label="組版の作法（縦書き）" value={config.gpgpuTextTypesettingRules} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuTextTypesettingRules', v)} />
            <div className="flex flex-wrap items-center gap-2 mt-2">
              <select
                value={textAssetSelected}
                onChange={(e) => setTextAssetSelected(e.target.value)}
                className="min-w-0 flex-1 rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
              >
                <option value="">テキスト資産（未選択）</option>
                {textAssetDoc.assets.map((a) => (
                  <option key={a.name} value={a.name}>{a.name}</option>
                ))}
              </select>
              <button
                onClick={applyTextAsset}
                disabled={!selectedTextAsset}
                className="px-3 py-1 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
              >
                適用
              </button>
              <button
                onClick={deleteTextAsset}
                disabled={!selectedTextAsset}
                className="px-3 py-1 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
              >
                削除
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2 mt-2">
              <input
                type="text"
                value={textAssetName}
                onChange={(e) => setTextAssetName(e.target.value.slice(0, 64))}
                placeholder="資産の名前"
                className="min-w-0 flex-1 rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
              />
              <button
                onClick={saveTextAsset}
                disabled={!textAssetName.trim()}
                className="px-3 py-1 rounded-full border border-white/25 text-white/80 text-[10px] font-bold uppercase tracking-widest hover:bg-white/10 transition-colors disabled:opacity-40"
              >
                現在の著述を資産に保存
              </button>
            </div>
            <p className="text-[11px] leading-relaxed text-white/45 mt-1">
              テキストと組版の設定一式を名前つきで保存します（最大32件、同名は置き換え）。フォントは資産に含まれません — 再現には同じフォントファイルの再読み込みが必要です。
            </p>
            <div className="flex flex-wrap items-center gap-2 mt-2">
              <button
                onClick={() => void runTextExtrude()}
                disabled={textBusy || busy}
                className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
              >
                {textBusy ? t('play.graph.computing') : t('play.graph.textExtrudeButton')}
              </button>
              {textResult && (
                <span className="text-[10px] text-white/50">
                  {t('play.graph.textResultSummary', { volume: textResult.volume.toFixed(4), triangles: textResult.triangles.toLocaleString(), area: textResult.area.toFixed(4) })}
                </span>
              )}
            </div>
            {textStatus && <p className="text-[11px] text-white/55 mt-2">{textStatus}</p>}
          </div>
        </div>
      )}
      {status && <p className="text-[11px] text-white/55 mt-3">{status}</p>}
    </section>
  );
};

export const KeyboardShortcutsSection: React.FC = () => {
  const t = useT();
  return (
  <section>
    <SectionTitle icon={<Keyboard size={12} />}>{t('play.graph.shortcutsTitle')}</SectionTitle>
    <ul className="space-y-1.5 text-[11px] leading-relaxed text-white/55">
      <li><span className="font-mono text-white/85">Space</span> — {t('play.graph.shortcutPlayPause')}</li>
      <li><span className="font-mono text-white/85">[</span> / <span className="font-mono text-white/85">]</span> — {t('play.graph.shortcutPrevNext')}</li>
      <li><span className="font-mono text-white/85">F</span> — {t('play.graph.shortcutFullscreen')}</li>
      <li><span className="font-mono text-white/85">B</span> — {t('play.graph.shortcutSheet')}</li>
    </ul>
    <p className="mt-3 text-[11px] leading-relaxed text-white/45">
      {t('play.graph.shortcutNote')}
    </p>
  </section>
  );
};


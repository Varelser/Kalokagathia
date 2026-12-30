import React from 'react';

import type { ParticleConfig } from '../types';
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';

import { Slider, Toggle } from './controlPanelParts';
import { MorphObjImportBlock, MorphSvgImportBlock, ObjMeshBlock, TerrainTextureImageBlock } from './controlPanelGlobalDisplayGpgpuForcesImportBlocks';
import { TerrainDerivedMapsBlock } from './controlPanelGlobalDisplayGpgpuForcesMapBlocks';
import { getMeshSdfBakeStatus, getMeshSdfMultiBakeStatus } from '../lib/meshSdfCollider';
import { getSdfExpressionBakeStatus } from '../lib/sdfExpressionCollider';
import {
  buildFragmentCollection,
  fragmentSignatureDiffs,
  getPublishedFragmentBake,
  parseFragmentCollection,
  serializeFragmentCollection,
  type FragmentCollectionSignature,
  type FragmentSignatureField,
} from '../lib/fragmentCollection';
import { clampFractureCells } from '../lib/voronoiFracture';
import { useT, type UiStringId } from '../lib/i18n';
import { parseXpbdGoals } from '../lib/xpbdGoals';
import { parseBindConstraints } from '../lib/gpgpuBindConstraints';
import { useRigidFreeReactionRefusal } from '../lib/rigidFreeReactionStatus';
import { normalizeRigidConvexMode } from '../lib/rigidBodies';
import {
  SPECIES_BASE_MODES,
  SPECIES_ENTRY_MODES,
  SPECIES_SET_MAX_ENTRIES,
  parseSpeciesSet,
  speciesSetFromConfig,
  type SpeciesSetSpec,
} from '../lib/gpgpuSpeciesGrammar';
import { SOLVER_PROFILES } from '../lib/solverFamilyRegistry';
import { PcgGraphEditorBlock } from './controlPanelPcgGraphEditor';
import { ErosionRebakeBlock } from './controlPanelErosionRebake';
import { ErosionMaskImageBlock } from './controlPanelErosionMaskImage';
import { ErosionMaskDrawBlock } from './controlPanelErosionMaskDraw';
import { TerrainPaintDrawBlock } from './controlPanelTerrainPaintDraw';
import { SurfacePaintBlock } from './controlPanelSurfacePaint';

// Mesh SDF bake status (Phase BY): the bake runs async on the
// CPU; this line polls while it is in flight so the user can see
// when the collider becomes live (or why it was refused).
const MeshSdfBakeStatusLine: React.FC<{ config: ParticleConfig }> = ({ config }) => {
  const t = useT();
  const [, setTick] = React.useState(0);
  const status = getMeshSdfBakeStatus(config);
  React.useEffect(() => {
    if (status.state !== 'baking') return undefined;
    const id = setInterval(() => setTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, [status.state]);
  let text: string;
  if (status.state === 'ready') {
    text = t('global.gpgpuForcesMorph.bakeReady', { resolution: status.resolution, format: status.format === 'r16f' ? 'R16F' : 'Float32', triangleCount: status.triangleCount });
    if (status.minFeatureVoxels < 1.5) {
      text += t('global.gpgpuForcesMorph.bakeThinWarning', { voxels: status.minFeatureVoxels.toFixed(1) });
    }
  } else if (status.state === 'baking') {
    text = t('global.gpgpuForcesMorph.bakeInProgress', { percent: Math.round(status.progress * 100) });
  } else if (status.state === 'refused') {
    text = status.reason === 'not-closed'
      ? t('global.gpgpuForcesMorph.bakeRefusedOpen')
      : status.reason === 'degenerate'
        ? t('global.gpgpuForcesMorph.bakeRefusedDegenerate')
        : t('global.gpgpuForcesMorph.bakeRefusedUnreadable');
  } else if (status.state === 'no-source') {
    text = t('global.gpgpuForcesMorph.bakeNoSource');
  } else {
    text = '';
  }
  if (!text) return null;
  return <div className="mt-1 text-[9px] leading-relaxed text-white/40">{text}</div>;
};

// SDF expression bake status (Forma phase 1): the expression
// bake runs async on the CPU like the mesh bake; this line polls
// while it is in flight.
const SdfExprBakeStatusLine: React.FC<{ config: ParticleConfig }> = ({ config }) => {
  const [, setTick] = React.useState(0);
  const status = getSdfExpressionBakeStatus(config);
  React.useEffect(() => {
    if (status.state !== 'baking') return undefined;
    const id = setInterval(() => setTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, [status.state]);
  let text: string;
  if (status.state === 'ready') {
    text = `ベイク完了（${status.resolution}³・${status.format === 'r16f' ? 'R16F' : 'Float32'}・${status.nodeCount} ノード）。モーフ配置（中心・スケール）の位置で衝突します。`;
    if (status.minFeatureVoxels < 1.5) {
      text += ` ※ 最薄部が約 ${status.minFeatureVoxels.toFixed(1)} ボクセルしかなく、解像度不足の可能性があります。`;
    }
  } else if (status.state === 'baking') {
    text = `ベイク中… ${Math.round(status.progress * 100)}%（完了するまで式コライダは無効です）`;
  } else if (status.state === 'invalid') {
    text = `式を読み取れません（${status.reason}）。JSON の形と上限（文字列長・ノード数・深さ）を確認してください。`;
  } else if (status.state === 'refused') {
    text = status.reason === 'no-geometry'
      ? '式の境界が空（半径ゼロ）のためベイクできません。'
      : '退化した式のためベイクできません。';
  } else if (status.state === 'no-source') {
    text = '式（JSON）を入力すると距離場を焼きます。';
  } else {
    text = '';
  }
  if (!text) return null;
  return <div className="mt-1 text-[9px] leading-relaxed text-white/40">{text}</div>;
};

// Multi-body mesh SDF (bodies 2-4): each body has its own OBJ
// source, world-centre offset, scale (× body 1's world scale),
// Bounce and Friction. An empty source (or Scale <= 0) disables
// the body on its own.
const MeshSdfBodyControls: React.FC<{
  n: number;
  source: string;
  onSource: (v: string) => void;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  onOffset: (axis: 'X' | 'Y' | 'Z', v: number) => void;
  scale: number;
  onScale: (v: number) => void;
  bounce: number;
  onBounce: (v: number) => void;
  friction: number;
  onFriction: (v: number) => void;
}> = ({ n, source, onSource, offsetX, offsetY, offsetZ, onOffset, scale, onScale, bounce, onBounce, friction, onFriction }) => {
  const t = useT();
  return (
  <div className="mt-3 border-t border-white/5 pt-2">
    <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.bodyObjSource', { n })}</div>
    <textarea
      value={source}
      onChange={(event) => onSource(event.target.value.slice(0, 200_000))}
      spellCheck={false}
      rows={3}
      className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
      placeholder={t('global.gpgpuForcesMorph.bodyObjPlaceholder')}
    />
    {(['X', 'Y', 'Z'] as const).map((axis) => (
      <Slider
        key={axis}
        label={t('global.gpgpuForcesMorph.offsetAxis', { axis })}
        value={axis === 'X' ? offsetX : axis === 'Y' ? offsetY : offsetZ}
        min={-300}
        max={300}
        step={1}
        onChange={(v) => onOffset(axis, v)}
      />
    ))}
    <Slider label={t('global.gpgpuForcesMorph.scaleFactor')} value={scale} min={0} max={3} step={0.05} onChange={onScale} />
    <Slider label={t('global.gpgpuForcesMorph.bounce')} value={bounce} min={0} max={1} step={0.05} onChange={onBounce} />
    <Slider label={t('global.gpgpuForcesMorph.friction')} value={friction} min={0} max={1} step={0.05} onChange={onFriction} />
  </div>
  );
};

const MeshSdfMultiBakeStatusLine: React.FC<{ config: ParticleConfig }> = ({ config }) => {
  const t = useT();
  const [, setTick] = React.useState(0);
  const status = getMeshSdfMultiBakeStatus(config);
  React.useEffect(() => {
    if (status.state !== 'baking') return undefined;
    const id = setInterval(() => setTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, [status.state]);
  let text: string;
  if (status.state === 'ready') {
    text = t('global.gpgpuForcesMorph.multiBakeReady', { resolution: status.resolution });
  } else if (status.state === 'baking') {
    text = t('global.gpgpuForcesMorph.multiBakeInProgress', { percent: Math.round(status.progress * 100) });
  } else if (status.state === 'refused') {
    text = t('global.gpgpuForcesMorph.multiBakeRefused');
  } else if (status.state === 'no-source') {
    text = t('global.gpgpuForcesMorph.multiBakeNoSource');
  } else {
    text = '';
  }
  if (!text) return null;
  return <div className="mt-1 text-[9px] leading-relaxed text-white/40">{text}</div>;
};

const FRAGMENT_SIGNATURE_FIELD_LABELS: Record<FragmentSignatureField, UiStringId> = {
  sourceTarget: 'global.gpgpuForcesMorph.fragFieldSourceTarget',
  particleCount: 'global.gpgpuForcesMorph.fragFieldParticleCount',
  cells: 'global.gpgpuForcesMorph.fragFieldCells',
  fractureSeed: 'global.gpgpuForcesMorph.fragFieldFractureSeed',
  gap: 'global.gpgpuForcesMorph.fragFieldGap',
};

// Fragment collection (Phase 17 stage 4): save the CURRENT bake's
// fracture division as a named asset in the config key, and show
// how a saved collection compares with the current conditions.
// The bake's cell table reaches the panel only through the
// runtime's publication (lib/fragmentCollection.ts) — it exists
// while the rigid solver path produced cell data. A saved
// collection is compared, never silently applied. Phase 20
// stage 1 adds the opt-in restore: while the Restore key (and
// the rigid solver) is on, an exactly-matching saved assignment
// is fed back into the bake by the runtime, and the published
// bake carries the outcome (applied / rejected with reason)
// shown below.
const FragmentCollectionBlock: React.FC<{ config: ParticleConfig; updateConfig: GlobalDisplayEffectsSharedProps['updateConfig'] }> = ({ config, updateConfig }) => {
  const t = useT();
  const [, setTick] = React.useState(0);
  const [notice, setNotice] = React.useState('');
  // The published bake changes outside React; poll lightly so the
  // availability / match lines follow re-bakes.
  React.useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, []);
  const savedJson = config.gpgpuFragmentCollectionJson;
  const saved = parseFragmentCollection(savedJson);
  const bake = getPublishedFragmentBake();
  // Fragment restore (Phase 20 stage 1): the outcome of the
  // latest bake's restore attempt, published by the runtime.
  // Shown only while the restore key is on — a refusal is
  // always surfaced with its reason, never silent.
  const restoreLine = (() => {
    if (!config.gpgpuFragmentCollectionRestoreEnabled) return '';
    if (!bake) return t('global.gpgpuForcesMorph.restoreNotJudged');
    if (!bake.restore) return '';
    if (bake.restore.state === 'applied') return t('global.gpgpuForcesMorph.restoreApplied');
    return t('global.gpgpuForcesMorph.restoreRejected', { detail: bake.restore.detail });
  })();
  // Conditions derivable from config alone (particle count is not
  // one of them — it comes from the published bake's signature).
  const configSignature: FragmentCollectionSignature = {
    sourceTarget: config.gpgpuMorphTarget,
    particleCount: bake?.signature.particleCount ?? 0,
    cells: clampFractureCells(config.gpgpuMorphFractureCells),
    fractureSeed: Number.isFinite(config.gpgpuMorphFractureSeed) ? Math.round(config.gpgpuMorphFractureSeed) : 1,
    gap: config.gpgpuMorphFractureEnabled ? config.gpgpuMorphFractureGap : 0,
  };
  let matchLine = '';
  if (saved) {
    if (bake) {
      const diffs = fragmentSignatureDiffs(saved.signature, bake.signature);
      matchLine = diffs.length === 0
        ? t('global.gpgpuForcesMorph.matchCurrentBake')
        : t('global.gpgpuForcesMorph.mismatchCurrentBake', { fields: diffs.map((d) => t(FRAGMENT_SIGNATURE_FIELD_LABELS[d])).join(t('global.gpgpuForcesMorph.fieldSeparator')) });
    } else {
      const partial = fragmentSignatureDiffs(saved.signature, configSignature)
        .filter((d) => d !== 'particleCount');
      matchLine = partial.length === 0
        ? t('global.gpgpuForcesMorph.matchSettingsPartial')
        : t('global.gpgpuForcesMorph.mismatchSettings', { fields: partial.map((d) => t(FRAGMENT_SIGNATURE_FIELD_LABELS[d])).join(t('global.gpgpuForcesMorph.fieldSeparator')) });
    }
  }
  const handleSave = () => {
    const current = getPublishedFragmentBake();
    if (!current) {
      setNotice(t('global.gpgpuForcesMorph.noCellTableYet'));
      return;
    }
    const collection = buildFragmentCollection(current.cellData, {
      name: t('global.gpgpuForcesMorph.collectionName', { target: current.signature.sourceTarget, particleCount: current.signature.particleCount, bodyCount: current.cellData.bodyCount }),
      signature: current.signature,
    });
    const text = serializeFragmentCollection(collection);
    if (!text) {
      setNotice(t('global.gpgpuForcesMorph.collectionTooLarge'));
      return;
    }
    updateConfig('gpgpuFragmentCollectionJson', text);
    setNotice(t('global.gpgpuForcesMorph.collectionSaved', { bodyCount: collection.bodyCount, clusters: collection.clusters.length, chars: text.length.toLocaleString() }));
  };
  return (
    <>
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.fragmentCollection')}</div>
      <div className="flex flex-wrap gap-2">
        <button
          onClick={handleSave}
          className="rounded-full border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10"
        >{t('global.gpgpuForcesMorph.saveCurrentDivision')}</button>
        {savedJson && (
          <button
            onClick={() => { updateConfig('gpgpuFragmentCollectionJson', ''); setNotice(t('global.gpgpuForcesMorph.collectionErased')); }}
            className="rounded-full border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10"
          >{t('global.gpgpuForcesMorph.eraseSaved')}</button>
        )}
      </div>
      {saved && (
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          {t('global.gpgpuForcesMorph.savedSummary', { name: saved.name, bodyCount: saved.bodyCount, clusters: saved.clusters.length, particleCount: saved.signature.particleCount.toLocaleString(), sizeKb: (savedJson.length / 1024).toFixed(1) })}{matchLine}
        </div>
      )}
      {!saved && savedJson && (
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.fragmentCollectionUnreadable')}</div>
      )}
      {!saved && !savedJson && (
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          {bake
            ? t('global.gpgpuForcesMorph.fragmentSaveAvailable', { bodyCount: bake.cellData.bodyCount })
            : t('global.gpgpuForcesMorph.fragmentSaveUnavailable')}
        </div>
      )}
      {notice && <div className="mt-1 text-[9px] leading-relaxed text-white/60">{notice}</div>}
      <div className="mt-2">
        <Toggle label={t('global.gpgpuForcesMorph.restoreIntoBake')} value={config.gpgpuFragmentCollectionRestoreEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFragmentCollectionRestoreEnabled', v)} />
      </div>
      {restoreLine && (
        <div className="mt-1 text-[9px] leading-relaxed text-white/60">{restoreLine}</div>
      )}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.fragmentCollectionNote')}</div>
    </>
  );
};

/**
 * Per-species OBJ source (Stage 4 S1): a species whose geom mode
 * is 'obj' may carry its own OBJ document instead of following the
 * shared gpgpuMorphObjSource. Same storage manners as the shared
 * source (the text lives in the config, capped at 200k chars);
 * empty means "follow the shared source", which is the stock
 * behaviour. Shown only while the species mode is 'obj', the only
 * state in which the key is read.
 */

/**
 * Species set block (SPECIES-AUTHOR-WIRE): the authored
 * species set (gpgpuSpeciesSet) — a base source plus any
 * number of zone entries, edited as a compact list. While
 * the set parses, zone resolution delegates to the grammar
 * and the fixed species keys above are not consulted;
 * clearing the set returns to them byte-identically. Entry
 * OBJ sources are edited as text here (the fixed keys keep
 * their file-open blocks).
 */
const SpeciesSetBlock: React.FC<{
  config: ParticleConfig;
  updateConfig: GlobalDisplayEffectsSharedProps['updateConfig'];
}> = ({ config, updateConfig }) => {
  const spec = React.useMemo(() => parseSpeciesSet(config.gpgpuSpeciesSet), [config.gpgpuSpeciesSet]);
  const commit = (next: SpeciesSetSpec | null) => {
    updateConfig('gpgpuSpeciesSet', next ? JSON.stringify({ baseMode: next.baseMode, baseObjSource: next.baseObjSource, species: next.entries }) : '');
  };
  const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  if (!spec) {
    return (
      <div className="mb-3 rounded border border-white/10 bg-white/5 p-2">
        <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Species Set （種セット・著述）</div>
        <div className="mb-2 text-[9px] leading-relaxed text-white/40">
          種のゾーンを固定の4ゾーンではなく、基本ソース＋ゾーン項目の列で著述します（最大{SPECIES_SET_MAX_ENTRIES}項目）。セットが有効な間は上の固定キーより優先されます。
        </div>
        <button
          type="button"
          onClick={() => commit(speciesSetFromConfig(config))}
          className="rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10"
        >
          現在の固定キーから種セットを作成
        </button>
        {config.gpgpuSpeciesSet !== '' && (
          <div className="mt-1 text-[9px] text-amber-200/85">現在の種セット記述は解釈できません（解決は従来の固定キーで行われています）。</div>
        )}
      </div>
    );
  }
  const setEntry = (index: number, patch: Partial<SpeciesSetSpec['entries'][number]>) => {
    commit({ ...spec, entries: spec.entries.map((e, i) => (i === index ? { ...e, ...patch } : e)) });
  };
  return (
    <div className="mb-3 rounded border border-white/10 bg-white/5 p-2">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Species Set （種セット・著述）</div>
      <Toggle
        label="Base Geom （基本の形状）"
        value={spec.baseMode}
        options={SPECIES_BASE_MODES.map((m) => ({ label: cap(m), val: m }))}
        onChange={(v) => commit({ ...spec, baseMode: v })}
      />
      {spec.baseMode === 'obj' && (
        <textarea
          value={spec.baseObjSource}
          onChange={(event) => commit({ ...spec, baseObjSource: event.target.value })}
          placeholder="基本の OBJ ソース"
          rows={3}
          className="mb-2 w-full rounded bg-black/40 border border-white/15 px-1.5 py-1 font-mono text-[10px] outline-none focus:border-white/40"
        />
      )}
      {spec.entries.map((entry, i) => (
        <div key={i} className="mb-1">
          <div className="flex items-center gap-2">
            <span className="flex-1">
              <Toggle
                label={`種別 ${i + 2} Geom`}
                value={entry.mode}
                options={SPECIES_ENTRY_MODES.map((m) => ({ label: cap(m), val: m }))}
                onChange={(v) => setEntry(i, { mode: v })}
              />
            </span>
            <button
              type="button"
              onClick={() => commit({ ...spec, entries: spec.entries.filter((_, j) => j !== i) })}
              className="rounded border border-white/25 px-2 py-1 text-[9px] uppercase tracking-widest text-white/70 hover:bg-white/10"
            >
              削除
            </button>
          </div>
          {entry.mode === 'obj' && (
            <textarea
              value={entry.objSource}
              onChange={(event) => setEntry(i, { objSource: event.target.value })}
              placeholder={`種別 ${i + 2} の OBJ ソース（空＝基本に従う）`}
              rows={3}
              className="mb-2 w-full rounded bg-black/40 border border-white/15 px-1.5 py-1 font-mono text-[10px] outline-none focus:border-white/40"
            />
          )}
        </div>
      ))}
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={spec.entries.length >= SPECIES_SET_MAX_ENTRIES}
          onClick={() => commit({ ...spec, entries: [...spec.entries, { mode: 'follow', objSource: '' }] })}
          className="rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10 disabled:opacity-40"
        >
          ゾーンを追加
        </button>
        <button
          type="button"
          onClick={() => commit(null)}
          className="rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10"
        >
          種セットを解除（固定キーへ戻す）
        </button>
      </div>
    </div>
  );
};

const SpeciesObjSourceBlock: React.FC<{
  label: string;
  sourceKey: 'gpgpuGeomSpecies2ObjSource' | 'gpgpuGeomSpecies3ObjSource' | 'gpgpuGeomSpecies4ObjSource';
  config: ParticleConfig;
  updateConfig: GlobalDisplayEffectsSharedProps['updateConfig'];
}> = ({ label, sourceKey, config, updateConfig }) => {
  const t = useT();
  const source = config[sourceKey];
  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    updateConfig(sourceKey, text.slice(0, 200_000));
  };
  return (
    <div className="mb-3 rounded border border-white/10 bg-white/5 p-2">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{label}</div>
      <div className="mb-2 flex flex-wrap gap-2">
        <label className="cursor-pointer rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10">{t('global.gpgpuForcesMorph.openObjFile')}<input
            type="file"
            accept=".obj,text/plain"
            className="hidden"
            onChange={(event) => {
              void handleFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </label>
        {source && (
          <button
            onClick={() => updateConfig(sourceKey, '')}
            className="rounded-full border border-white/15 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-colors hover:bg-white/10"
          >{t('global.gpgpuForcesMorph.clear')}</button>
        )}
      </div>
      <textarea
        value={source}
        onChange={(event) => updateConfig(sourceKey, event.target.value.slice(0, 200_000))}
        spellCheck={false}
        rows={3}
        className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
        placeholder={t('global.gpgpuForcesMorph.objTextPlaceholder')}
      />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {source
          ? t('global.gpgpuForcesMorph.speciesObjUsed')
          : t('global.gpgpuForcesMorph.speciesObjFollowShared')}
      </div>
    </div>
  );
};

export const GlobalDisplayGpgpuForcesMorphSection: React.FC<GlobalDisplayEffectsSharedProps> = ({
  config,
  updateConfig,
}) => {
  const t = useT();
  return (
  <>
    {/* Morph Targets (Kinetix integration B1a) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Morph Targets" value={config.gpgpuMorphEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphEnabled', v)} />
      {config.gpgpuMorphEnabled && (
        <>
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Target Shape</div>
          <select
            value={config.gpgpuMorphTarget}
            onChange={(e) => updateConfig('gpgpuMorphTarget', e.target.value as typeof config.gpgpuMorphTarget)}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value="trefoil">{t('global.gpgpuForcesMorph.trefoil')}</option>
            <option value="torusKnot">Torus Knot (3,5)</option>
            <option value="galaxy">{t('global.gpgpuForcesMorph.galaxy')}</option>
            <option value="mobius">{t('global.gpgpuForcesMorph.mobius')}</option>
            <option value="geodesic">{t('global.gpgpuForcesMorph.geodesic')}</option>
            <option value="crown">{t('global.gpgpuForcesMorph.crown')}</option>
            <option value="blackhole">{t('global.gpgpuForcesMorph.blackHole')}</option>
            <option value="klein">{t('global.gpgpuForcesMorph.kleinBottle')}</option>
            <option value="cymatic">{t('global.gpgpuForcesMorph.cymatic')}</option>
            <option value="gyroid">{t('global.gpgpuForcesMorph.gyroid')}</option>
            <option value="dnaRibbon">{t('global.gpgpuForcesMorph.dnaRibbon')}</option>
            <option value="hypercube">{t('global.gpgpuForcesMorph.hypercube')}</option>
            <option value="mandelbulb">{t('global.gpgpuForcesMorph.mandelbulb')}</option>
            <option value="shell">{t('global.gpgpuForcesMorph.shellNautilus')}</option>
            <option value="text">{t('global.gpgpuForcesMorph.text')}</option>
            <option value="image">{t('global.gpgpuForcesMorph.imageLayer2')}</option>
            <option value="svg">{t('global.gpgpuForcesMorph.svg')}</option>
            <option value="obj">{t('global.gpgpuForcesMorph.obj')}</option>
            <option value="terrain">{t('global.gpgpuForcesMorph.terrainTarget')}</option>
            <option value="data">{t('global.gpgpuForcesMorph.data')}</option>
            <option value="contour">{t('global.gpgpuForcesMorph.contour')}</option>
            <option value="polygon">{t('global.gpgpuForcesMorph.polygon')}</option>
            <option value="freestyle">Freestyle (稜線の線画 — Render)</option>
          </select>
          {config.gpgpuMorphTarget === 'text' && (
            <>
              <div className="mb-1 mt-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.textFontFamily')}</div>
              <input
                type="text"
                value={config.gpgpuMorphTextFont}
                placeholder={t('global.gpgpuForcesMorph.textFontPlaceholder')}
                onChange={(e) => updateConfig('gpgpuMorphTextFont', e.target.value)}
                className="mb-2 w-full rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
              />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.textFontNote')}</div>
            </>
          )}
          {config.gpgpuMorphTarget === 'polygon' && (
            <>
              <Slider label={t('global.gpgpuForcesMorph.polygonSides')} value={config.gpgpuMorphPolygonSides} min={3} max={12} step={1} onChange={(v) => updateConfig('gpgpuMorphPolygonSides', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.polygonNote')}</div>
            </>
          )}
          {config.gpgpuMorphTarget === 'data' && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.dataTargetNote')}</div>
          )}
          {config.gpgpuMorphTarget === 'freestyle' && (
            <>
              <Slider label="Crease Angle （折り目の二面角・度）" value={config.gpgpuFreestyleCreaseAngle} min={0} max={180} step={1} onChange={(v) => updateConfig('gpgpuFreestyleCreaseAngle', v)} />
              <Toggle label="Silhouette （輪郭線）" value={config.gpgpuFreestyleSilhouette} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFreestyleSilhouette', v)} />
              <Toggle label="Crease （折り目）" value={config.gpgpuFreestyleCrease} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFreestyleCrease', v)} />
              <Toggle label="Border （境界）" value={config.gpgpuFreestyleBorder} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFreestyleBorder', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                OBJ ターゲットと共有するメッシュ源（gpgpuMorphObjSource）から、シルエット・折り目・境界の3級の稜線を抽出して粒子化します。シルエットはベイク時点の標準視点で固定され、カメラには追従しません。線が取れない（源が空・全級オフ）場合は球殻にフォールバックします。
              </div>
            </>
          )}
          {config.gpgpuMorphTarget === 'image' && (
            <>
              <Toggle label={t('global.gpgpuForcesMorph.noiseFieldSupply')} value={config.gpgpuMorphNoiseMapEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphNoiseMapEnabled', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.noiseFieldSupplyNote')}</div>
            </>
          )}
          {config.gpgpuMorphTarget === 'contour' && (
            <>
              <Toggle label={t('global.gpgpuForcesMorph.contourSource')} value={config.gpgpuMorphContourSource} options={[{ label: 'Text', val: 'text' as const }, { label: 'Image', val: 'image' as const }]} onChange={(v) => updateConfig('gpgpuMorphContourSource', v)} />
              <Slider label={t('global.gpgpuForcesMorph.contourThreshold')} value={config.gpgpuMorphContourThreshold} min={0.02} max={0.98} step={0.01} onChange={(v) => updateConfig('gpgpuMorphContourThreshold', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.contourNote')}</div>
            </>
          )}
          {config.gpgpuMorphTarget === 'svg' && (
            <MorphSvgImportBlock config={config} updateConfig={updateConfig} />
          )}
          {config.gpgpuMorphTarget === 'svg' && (
            <>
              <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.path')}</div>
              <Toggle label="Mode" value={config.gpgpuMorphPathMode} options={[{ label: 'Off', val: 'off' as const }, { label: 'Along', val: 'along' as const }, { label: 'Write-on', val: 'writeOn' as const }, { label: 'Stamp', val: 'stamp' as const }]} onChange={(v) => updateConfig('gpgpuMorphPathMode', v)} />
              {config.gpgpuMorphPathMode !== 'off' && (
                <>
                  <Toggle label={t('global.gpgpuForcesMorph.subpaths')} value={config.gpgpuMorphPathSubpathMode} options={[{ label: 'Proportional', val: 'proportional' as const }, { label: 'Even', val: 'even' as const }, { label: 'First', val: 'first' as const }]} onChange={(v) => updateConfig('gpgpuMorphPathSubpathMode', v)} />
                  {config.gpgpuMorphPathMode === 'stamp' && (
                    <>
                      <Toggle label={t('global.gpgpuForcesMorph.stampShape')} value={config.gpgpuMorphStampShape} options={[{ label: 'Disc', val: 'disc' as const }, { label: 'Ring', val: 'ring' as const }, { label: 'Star', val: 'star' as const }, { label: 'Diamond', val: 'diamond' as const }, { label: 'OBJ', val: 'obj' as const }]} onChange={(v) => updateConfig('gpgpuMorphStampShape', v)} />
                      <Slider label={t('global.gpgpuForcesMorph.stampSpacing')} value={config.gpgpuMorphStampSpacing} min={0.02} max={0.5} step={0.005} onChange={(v) => updateConfig('gpgpuMorphStampSpacing', v)} />
                      <Slider label={t('global.gpgpuForcesMorph.stampSize')} value={config.gpgpuMorphStampSize} min={0.02} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphStampSize', v)} />
                      <Toggle label={t('global.gpgpuForcesMorph.stampAlign')} value={config.gpgpuMorphStampAlign} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphStampAlign', v)} />
                      <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.stampNote')}</div>
                    </>
                  )}
                  {config.gpgpuMorphPathMode === 'writeOn' && (
                    <>
                      <Slider label={t('global.gpgpuForcesMorph.writeOnStart')} value={config.gpgpuMorphPathWriteOnStart} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphPathWriteOnStart', v)} />
                      <Slider label={t('global.gpgpuForcesMorph.writeOnEnd')} value={config.gpgpuMorphPathWriteOnEnd} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphPathWriteOnEnd', v)} />
                    </>
                  )}
                  {config.gpgpuMorphPathMode !== 'stamp' && (
                  <Slider label={t('global.gpgpuForcesMorph.taper')} value={config.gpgpuMorphPathTaper} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphPathTaper', v)} />
                  )}
                  {config.gpgpuMorphPathTaper > 0 && (
                    <Toggle label={t('global.gpgpuForcesMorph.taperShape')} value={config.gpgpuMorphPathTaperShape} options={[{ label: 'Linear', val: 'linear' as const }, { label: 'Smooth', val: 'smooth' as const }, { label: 'Bell', val: 'bell' as const }]} onChange={(v) => updateConfig('gpgpuMorphPathTaperShape', v)} />
                  )}
                  <Slider label={t('global.gpgpuForcesMorph.pathOffset')} value={config.gpgpuMorphPathOffset} min={-0.5} max={0.5} step={0.005} onChange={(v) => updateConfig('gpgpuMorphPathOffset', v)} />
                  <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.pathOffsetNote')}</div>
                  {(config.gpgpuMorphPathMode === 'along' || config.gpgpuMorphPathMode === 'writeOn') && (
                    <>
                      <Toggle label={t('global.gpgpuForcesMorph.textOnPath')} value={config.gpgpuMorphTextOnPathEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphTextOnPathEnabled', v)} />
                      {config.gpgpuMorphTextOnPathEnabled && (
                        <>
                          <Slider label={t('global.gpgpuForcesMorph.textDelay')} value={config.gpgpuMorphTextOnPathDelay} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTextOnPathDelay', v)} />
                          <Slider label={t('global.gpgpuForcesMorph.textSize')} value={config.gpgpuMorphTextOnPathSize} min={0.25} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTextOnPathSize', v)} />
                          <Slider label={t('global.gpgpuForcesMorph.glyphScaleVar')} value={config.gpgpuMorphTextOnPathGlyphScale} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTextOnPathGlyphScale', v)} />
                          <Slider label={t('global.gpgpuForcesMorph.glyphRotateVar')} value={config.gpgpuMorphTextOnPathGlyphRotate} min={0} max={180} step={1} onChange={(v) => updateConfig('gpgpuMorphTextOnPathGlyphRotate', Math.round(v))} />
                          <Slider label={t('global.gpgpuForcesMorph.glyphFadeVar')} value={config.gpgpuMorphTextOnPathGlyphFade} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTextOnPathGlyphFade', v)} />
                          <Toggle label={t('global.gpgpuForcesMorph.verticalText')} value={config.gpgpuMorphTextOnPathVertical} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphTextOnPathVertical', v)} />
                          {config.gpgpuMorphTextOnPathVertical && (
                            <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.verticalTextNote')}</div>
                          )}
                          <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.glyphVarNote')}</div>
                          <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.textOnPathNote')}</div>
                        </>
                      )}
                    </>
                  )}
                </>
              )}
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.pathModeNote')}</div>
            </>
          )}
          {config.gpgpuMorphTarget === 'obj' && (
            <MorphObjImportBlock config={config} updateConfig={updateConfig} />
          )}
          {config.gpgpuMorphTarget === 'terrain' && (
            <>
              <div className="mb-1 mt-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.terrain')}</div>
              <Slider label={t('global.gpgpuForcesMorph.amplitude')} value={config.gpgpuMorphTerrainAmplitude} min={0} max={1.5} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainAmplitude', v)} />
              <Slider label={t('global.gpgpuForcesMorph.frequency')} value={config.gpgpuMorphTerrainFrequency} min={0.4} max={4} step={0.1} onChange={(v) => updateConfig('gpgpuMorphTerrainFrequency', v)} />
              <Slider label={t('global.gpgpuForcesMorph.octaves')} value={config.gpgpuMorphTerrainOctaves} min={1} max={6} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainOctaves', Math.round(v))} />
              <Slider label={t('global.gpgpuForcesMorph.terrainSeed')} value={config.gpgpuMorphTerrainSeed} min={0} max={999} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainSeed', Math.round(v))} />
              <Toggle label={t('global.gpgpuForcesMorph.recipe')} value={config.gpgpuMorphTerrainKind} options={[{ label: 'fBm', val: 'fbm' as const }, { label: t('global.gpgpuForcesMorph.ridge'), val: 'ridge' as const }, { label: t('global.gpgpuForcesMorph.terrace'), val: 'terrace' as const }, { label: t('global.gpgpuForcesMorph.cellular'), val: 'cellular' as const }]} onChange={(v) => updateConfig('gpgpuMorphTerrainKind', v)} />
              {config.gpgpuMorphTerrainKind === 'terrace' && (
                <Slider label={t('global.gpgpuForcesMorph.terraceSteps')} value={config.gpgpuMorphTerrainTerraceSteps} min={2} max={32} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainTerraceSteps', Math.round(v))} />
              )}
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.terrainNote')}</div>
              <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.terrainErosion')}</div>
              <Slider label={t('global.gpgpuForcesMorph.water')} value={config.gpgpuMorphTerrainErosionWater} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionWater', v)} />
              <Slider label={t('global.gpgpuForcesMorph.droplets')} value={config.gpgpuMorphTerrainErosionDroplets} min={0} max={2} step={0.1} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionDroplets', v)} />
              <Slider label={t('global.gpgpuForcesMorph.deposit')} value={config.gpgpuMorphTerrainErosionDeposit} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionDeposit', v)} />
              <Slider label={t('global.gpgpuForcesMorph.thermal')} value={config.gpgpuMorphTerrainErosionThermal} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionThermal', v)} />
              <Slider label={t('global.gpgpuForcesMorph.talus')} value={config.gpgpuMorphTerrainErosionTalus} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionTalus', v)} />
              <Slider label={t('global.gpgpuForcesMorph.thermalPasses')} value={config.gpgpuMorphTerrainErosionThermalPasses} min={1} max={80} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionThermalPasses', Math.round(v))} />
              <Slider label={t('global.gpgpuForcesMorph.erosionSeed')} value={config.gpgpuMorphTerrainErosionSeed} min={0} max={999} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionSeed', Math.round(v))} />
              <Toggle label={t('global.gpgpuForcesMorph.erosionMask')} value={config.gpgpuMorphTerrainErosionMaskMode} options={[{ label: 'Off', val: 'off' as const }, { label: t('global.gpgpuForcesMorph.height'), val: 'height' as const }, { label: t('global.gpgpuForcesMorph.slope'), val: 'slope' as const }, { label: t('global.gpgpuForcesMorph.curvature'), val: 'curvature' as const }, { label: t('global.gpgpuForcesMorph.image'), val: 'image' as const }, { label: t('global.gpgpuForcesMorph.drawn'), val: 'drawn' as const }]} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskMode', v)} />
              {config.gpgpuMorphTerrainErosionMaskMode !== 'off' && (
                <>
                  <Slider label={t('global.gpgpuForcesMorph.maskStrength')} value={config.gpgpuMorphTerrainErosionMaskStrength} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskStrength', v)} />
                  <Slider label={t('global.gpgpuForcesMorph.maskLow')} value={config.gpgpuMorphTerrainErosionMaskLow} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskLow', v)} />
                  <Slider label={t('global.gpgpuForcesMorph.maskHigh')} value={config.gpgpuMorphTerrainErosionMaskHigh} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskHigh', v)} />
                  <Toggle label={t('global.gpgpuForcesMorph.maskInvert')} value={config.gpgpuMorphTerrainErosionMaskInvert} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskInvert', v)} />
                  {config.gpgpuMorphTerrainErosionMaskMode === 'image' && (
                    <ErosionMaskImageBlock config={config} updateConfig={updateConfig} />
                  )}
                  {config.gpgpuMorphTerrainErosionMaskMode === 'drawn' && (
                    <ErosionMaskDrawBlock config={config} updateConfig={updateConfig} />
                  )}
                </>
              )}
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.erosionNote')}</div>
              <ErosionRebakeBlock config={config} />
              <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.terrainScatter')}</div>
              <Toggle label={t('global.gpgpuForcesMorph.scatter')} value={config.gpgpuMorphScatterEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphScatterEnabled', v)} />
              {config.gpgpuMorphScatterEnabled && (
                <>
                  <Slider label={t('global.gpgpuForcesMorph.density')} value={config.gpgpuMorphScatterDensity} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterDensity', v)} />
                  <Slider label={t('global.gpgpuForcesMorph.heightMin')} value={config.gpgpuMorphScatterHeightMin} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterHeightMin', v)} />
                  <Slider label={t('global.gpgpuForcesMorph.heightMax')} value={config.gpgpuMorphScatterHeightMax} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterHeightMax', v)} />
                  <Slider label={t('global.gpgpuForcesMorph.slopeMax')} value={config.gpgpuMorphScatterSlopeMax} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterSlopeMax', v)} />
                  <Slider label={t('global.gpgpuForcesMorph.alignNormal')} value={config.gpgpuMorphScatterAlignNormal} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterAlignNormal', v)} />
                  <Slider label={t('global.gpgpuForcesMorph.species')} value={config.gpgpuMorphScatterSpecies} min={1} max={4} step={1} onChange={(v) => updateConfig('gpgpuMorphScatterSpecies', Math.round(v))} />
                  {config.gpgpuMorphScatterSpecies >= 2 && (
                    <>
                      <Toggle label={t('global.gpgpuForcesMorph.species2Geom')} value={config.gpgpuGeomSpecies2Mode} options={[{ label: 'Follow', val: 'follow' as const }, { label: 'Point', val: 'point' as const }, { label: 'Cube', val: 'cube' as const }, { label: 'Tetra', val: 'tetra' as const }, { label: 'Octa', val: 'octa' as const }, { label: 'Icosa', val: 'icosa' as const }, { label: 'Torus', val: 'torus' as const }, { label: 'Cone', val: 'cone' as const }, { label: 'OBJ', val: 'obj' as const }]} onChange={(v) => updateConfig('gpgpuGeomSpecies2Mode', v)} />
                      {config.gpgpuGeomSpecies2Mode === 'obj' && (
                        <SpeciesObjSourceBlock label={t('global.gpgpuForcesMorph.species2OBJSource')} sourceKey="gpgpuGeomSpecies2ObjSource" config={config} updateConfig={updateConfig} />
                      )}
                      {config.gpgpuMorphScatterSpecies >= 3 && (
                        <>
                          <Toggle label={t('global.gpgpuForcesMorph.species3Geom')} value={config.gpgpuGeomSpecies3Mode} options={[{ label: 'Follow', val: 'follow' as const }, { label: 'Point', val: 'point' as const }, { label: 'Cube', val: 'cube' as const }, { label: 'Tetra', val: 'tetra' as const }, { label: 'Octa', val: 'octa' as const }, { label: 'Icosa', val: 'icosa' as const }, { label: 'Torus', val: 'torus' as const }, { label: 'Cone', val: 'cone' as const }, { label: 'OBJ', val: 'obj' as const }]} onChange={(v) => updateConfig('gpgpuGeomSpecies3Mode', v)} />
                          {config.gpgpuGeomSpecies3Mode === 'obj' && (
                            <SpeciesObjSourceBlock label={t('global.gpgpuForcesMorph.species3OBJSource')} sourceKey="gpgpuGeomSpecies3ObjSource" config={config} updateConfig={updateConfig} />
                          )}
                        </>
                      )}
                      {config.gpgpuMorphScatterSpecies >= 4 && (
                        <>
                          <Toggle label={t('global.gpgpuForcesMorph.species4Geom')} value={config.gpgpuGeomSpecies4Mode} options={[{ label: 'Follow', val: 'follow' as const }, { label: 'Point', val: 'point' as const }, { label: 'Cube', val: 'cube' as const }, { label: 'Tetra', val: 'tetra' as const }, { label: 'Octa', val: 'octa' as const }, { label: 'Icosa', val: 'icosa' as const }, { label: 'Torus', val: 'torus' as const }, { label: 'Cone', val: 'cone' as const }, { label: 'OBJ', val: 'obj' as const }]} onChange={(v) => updateConfig('gpgpuGeomSpecies4Mode', v)} />
                          {config.gpgpuGeomSpecies4Mode === 'obj' && (
                            <SpeciesObjSourceBlock label={t('global.gpgpuForcesMorph.species4OBJSource')} sourceKey="gpgpuGeomSpecies4ObjSource" config={config} updateConfig={updateConfig} />
                          )}
                        </>
                      )}
                      <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.speciesGeomNote')}</div>
                      <SpeciesSetBlock config={config} updateConfig={updateConfig} />
                    </>
                  )}
                  <Slider label={t('global.gpgpuForcesMorph.scaleRandom')} value={config.gpgpuMorphScatterScaleRandom} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterScaleRandom', v)} />
                  <Slider label={t('global.gpgpuForcesMorph.rotationRandom')} value={config.gpgpuMorphScatterRotRandom} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterRotRandom', v)} />
                  <Slider label={t('global.gpgpuForcesMorph.bendScatter')} value={config.gpgpuMorphScatterBend} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterBend', v)} />
                  <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.scatterNote')}</div>
                  <PcgGraphEditorBlock config={config} updateConfig={updateConfig} />
                </>
              )}
            </>
          )}
          <>
            <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.formDeformation')}</div>
            <Slider label={t('global.gpgpuForcesMorph.disperseAmount')} value={config.gpgpuMorphDisperseAmount} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuMorphDisperseAmount', v)} />
            {config.gpgpuMorphDisperseAmount !== 0 && (
              <Toggle label={t('global.gpgpuForcesMorph.disperseDirection')} value={config.gpgpuMorphDisperseDirection} options={[{ label: 'Radial', val: 'radial' as const }, { label: 'X', val: 'x' as const }, { label: 'Y', val: 'y' as const }, { label: 'Z', val: 'z' as const }]} onChange={(v) => updateConfig('gpgpuMorphDisperseDirection', v)} />
            )}
            <Slider label={t('global.gpgpuForcesMorph.twistAmount')} value={config.gpgpuMorphTwistAmount} min={-4} max={4} step={0.1} onChange={(v) => updateConfig('gpgpuMorphTwistAmount', v)} />
            {config.gpgpuMorphTwistAmount !== 0 && (
              <Toggle label={t('global.gpgpuForcesMorph.twistAxis')} value={config.gpgpuMorphTwistAxis} options={[{ label: 'X', val: 'x' as const }, { label: 'Y', val: 'y' as const }, { label: 'Z', val: 'z' as const }]} onChange={(v) => updateConfig('gpgpuMorphTwistAxis', v)} />
            )}
            <Slider label={t('global.gpgpuForcesMorph.fractalAmount')} value={config.gpgpuMorphFractalAmount} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuMorphFractalAmount', v)} />
            {config.gpgpuMorphFractalAmount !== 0 && (
              <>
                <Slider label={t('global.gpgpuForcesMorph.fractalFrequency')} value={config.gpgpuMorphFractalFrequency} min={0.2} max={8} step={0.1} onChange={(v) => updateConfig('gpgpuMorphFractalFrequency', v)} />
                <Slider label={t('global.gpgpuForcesMorph.fractalEvolution')} value={config.gpgpuMorphFractalEvolution} min={0} max={20} step={0.25} onChange={(v) => updateConfig('gpgpuMorphFractalEvolution', v)} />
              </>
            )}
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.formDeformationNote')}</div>
          </>
          <>
            <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.fracture')}</div>
            <Toggle label={t('global.gpgpuForcesMorph.voronoiFracture')} value={config.gpgpuMorphFractureEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphFractureEnabled', v)} />
            {config.gpgpuMorphFractureEnabled && (
              <>
                <Slider label={t('global.gpgpuForcesMorph.cells')} value={config.gpgpuMorphFractureCells} min={2} max={64} step={1} onChange={(v) => updateConfig('gpgpuMorphFractureCells', Math.round(v))} />
                <Slider label={t('global.gpgpuForcesMorph.seed')} value={config.gpgpuMorphFractureSeed} min={0} max={9999} step={1} onChange={(v) => updateConfig('gpgpuMorphFractureSeed', Math.round(v))} />
                <Slider label={t('global.gpgpuForcesMorph.gap')} value={config.gpgpuMorphFractureGap} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphFractureGap', v)} />
                <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.fractureNote')}</div>
                <FragmentCollectionBlock config={config} updateConfig={updateConfig} />
              </>
            )}
          </>
          <>
            <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.surfaceFibers')}</div>
            <Toggle label={t('global.gpgpuForcesMorph.morphFibers')} value={config.gpgpuMorphFiberEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphFiberEnabled', v)} />
            {config.gpgpuMorphFiberEnabled && (
              <>
                <Toggle label={t('global.gpgpuForcesMorph.fiberSource')} value={config.gpgpuMorphFiberSource} options={[{ label: t('global.gpgpuForcesMorph.parametric'), val: 'parametric' as const }, { label: t('global.gpgpuForcesMorph.guide'), val: 'guide' as const }]} onChange={(v) => updateConfig('gpgpuMorphFiberSource', v)} />
                {config.gpgpuMorphFiberSource === 'guide' && (
                  <Slider label={t('global.gpgpuForcesMorph.guideRadius')} value={config.gpgpuMorphFiberGuideRadius} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuMorphFiberGuideRadius', v)} />
                )}
                <Slider label={t('global.gpgpuForcesMorph.fiberCount')} value={config.gpgpuMorphFiberCount} min={50} max={4000} step={10} onChange={(v) => updateConfig('gpgpuMorphFiberCount', Math.round(v))} />
                <Slider label={t('global.gpgpuForcesMorph.fiberLength')} value={config.gpgpuMorphFiberLength} min={0.05} max={1.5} step={0.05} onChange={(v) => updateConfig('gpgpuMorphFiberLength', v)} />
                <Slider label={t('global.gpgpuForcesMorph.fiberCurl')} value={config.gpgpuMorphFiberCurl} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphFiberCurl', v)} />
                <Toggle label={t('global.gpgpuForcesMorph.rootSource')} value={config.gpgpuMorphFiberRootSource} options={[{ label: t('global.gpgpuForcesMorph.rootSourceMorph'), val: 'morph' }, { label: t('global.gpgpuForcesMorph.rootSourceEmit'), val: 'emit' }, { label: t('global.gpgpuForcesMorph.rootSourceTerrain'), val: 'terrain' }]} onChange={(v) => updateConfig('gpgpuMorphFiberRootSource', v)} />
                <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.grooming')}</div>
                <Slider label="Groom Direction X" value={config.gpgpuMorphFiberGroomX} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphFiberGroomX', v)} />
                <Slider label="Groom Direction Y" value={config.gpgpuMorphFiberGroomY} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphFiberGroomY', v)} />
                <Slider label="Groom Direction Z" value={config.gpgpuMorphFiberGroomZ} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphFiberGroomZ', v)} />
                <Slider label={t('global.gpgpuForcesMorph.groomAlign')} value={config.gpgpuMorphFiberGroomAlign} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphFiberGroomAlign', v)} />
                <Toggle label={t('global.gpgpuForcesMorph.groomField')} value={config.gpgpuMorphFiberGroomField} options={[{ label: t('global.gpgpuForcesMorph.groomFieldUniform'), val: 'uniform' }, { label: 'Noise', val: 'noise' }, { label: t('global.gpgpuForcesMorph.groomFieldRadial'), val: 'radial' }, { label: t('global.gpgpuForcesMorph.groomFieldSwirl'), val: 'swirl' }, { label: t('global.gpgpuForcesMorph.groomFieldMap'), val: 'map' }]} onChange={(v) => updateConfig('gpgpuMorphFiberGroomField', v)} />
                {config.gpgpuMorphFiberGroomField === 'noise' && (
                  <Slider label={t('global.gpgpuForcesMorph.groomFieldScale')} value={config.gpgpuMorphFiberGroomFieldScale} min={0.1} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuMorphFiberGroomFieldScale', v)} />
                )}
                {config.gpgpuMorphFiberGroomField === 'map' && (
                  <>
                    <div className="mb-1 mt-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.groomMapSource')}</div>
                    <input
                      type="text"
                      value={config.gpgpuMorphFiberGroomMap}
                      placeholder={t('global.gpgpuForcesMorph.groomMapPlaceholder')}
                      onChange={(e) => updateConfig('gpgpuMorphFiberGroomMap', e.target.value)}
                      className="mb-2 w-full rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
                    />
                    <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.groomMapNote')}</div>
                  </>
                )}
                <Slider label={t('global.gpgpuForcesMorph.lengthVariation')} value={config.gpgpuMorphFiberLengthVar} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphFiberLengthVar', v)} />
                <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.fibersNote')}</div>
              </>
            )}
          </>
          <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Dynamic Strands （動的ストランド）</div>
          <Toggle label="Dynamic Strands （動的ストランド）" value={config.gpgpuStrandEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuStrandEnabled', v)} />
          {config.gpgpuStrandEnabled && (
            <>
              <Slider label="Strand Count （本数）" value={config.gpgpuStrandCount} min={1} max={512} step={1} onChange={(v) => updateConfig('gpgpuStrandCount', Math.round(v))} />
              <Slider label="Segments （セグメント数）" value={config.gpgpuStrandSegments} min={2} max={24} step={1} onChange={(v) => updateConfig('gpgpuStrandSegments', Math.round(v))} />
              <Slider label="Strand Length （全長）" value={config.gpgpuStrandLength} min={8} max={400} step={1} onChange={(v) => updateConfig('gpgpuStrandLength', v)} />
              <Slider label="Root Spacing （根の間隔）" value={config.gpgpuStrandRootSpacing} min={1} max={60} step={0.5} onChange={(v) => updateConfig('gpgpuStrandRootSpacing', v)} />
              <Slider label="Stretch （伸び剛性）" value={config.gpgpuStrandStretch} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuStrandStretch', v)} />
              <Slider label="Bend （曲げ剛性）" value={config.gpgpuStrandBend} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuStrandBend', v)} />
              <Slider label="Damping （減衰）" value={config.gpgpuStrandDamping} min={0} max={0.1} step={0.005} onChange={(v) => updateConfig('gpgpuStrandDamping', v)} />
              <Slider label="Twist Torque （ねじれトルク）" value={config.gpgpuStrandTwistTorque} min={-20} max={20} step={0.1} onChange={(v) => updateConfig('gpgpuStrandTwistTorque', v)} />
              <Slider label="Twist Rigidity （ねじれ剛性）" value={config.gpgpuStrandTwistRigidity} min={10} max={5000} step={10} onChange={(v) => updateConfig('gpgpuStrandTwistRigidity', v)} />
              <Slider label="Ribbon Width （リボン幅）" value={config.gpgpuStrandRibbonWidth} min={0} max={6} step={0.1} onChange={(v) => updateConfig('gpgpuStrandRibbonWidth', v)} />
              <Toggle label="Strand Scatter （ストランド散乱）" value={config.gpgpuStrandScatterEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuStrandScatterEnabled', v)} />
              {config.gpgpuStrandScatterEnabled && (
                <>
                  <Slider label="Scatter Roughness （散乱の粗さ）" value={config.gpgpuStrandScatterRoughness} min={2} max={30} step={0.1} onChange={(v) => updateConfig('gpgpuStrandScatterRoughness', v)} />
                  <Slider label="Scatter Shift （散乱のずれ）" value={config.gpgpuStrandScatterShift} min={-15} max={0} step={0.1} onChange={(v) => updateConfig('gpgpuStrandScatterShift', v)} />
                  <Slider label="Scatter Absorption （吸収）" value={config.gpgpuStrandScatterAbsorption} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuStrandScatterAbsorption', v)} />
                  <Slider label="Scatter Index （屈折率）" value={config.gpgpuStrandScatterIndex} min={1.3} max={1.8} step={0.01} onChange={(v) => updateConfig('gpgpuStrandScatterIndex', v)} />
                </>
              )}
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                XPBD の鎖で解く動的なストランド束です。根は格子状に固定され、全体風と風ボリューム（フォース側の風設定）を受けて揺れます。描画のみの重ね表示で、シミュレーションには影響しません。
              </div>
            </>
          )}
          <Slider label="Strength" value={config.gpgpuMorphStrength} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuMorphStrength', v)} />
          <Slider label="Scale" value={config.gpgpuMorphScale} min={0.1} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScale', v)} />
          <Slider label="Jitter" value={config.gpgpuMorphJitter} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphJitter', v)} />
          <Slider label="Orbit Speed" value={config.gpgpuMorphOrbitSpeed} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuMorphOrbitSpeed', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.morphTargetsNote')}</div>
          <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.replicas')}</div>
          <Slider label="Replica Count" value={config.gpgpuMorphReplicaCount} min={1} max={8} step={1} onChange={(v) => updateConfig('gpgpuMorphReplicaCount', Math.round(v))} />
          {config.gpgpuMorphReplicaCount > 1 && (
            <>
              <Slider label={t('global.gpgpuForcesMorph.spacing')} value={config.gpgpuMorphReplicaSpacing} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuMorphReplicaSpacing', v)} />
              <Toggle label={t('global.gpgpuForcesMorph.axis')} value={config.gpgpuMorphReplicaAxis} options={[{ label: 'X', val: 'x' as const }, { label: 'Y', val: 'y' as const }, { label: 'Z', val: 'z' as const }]} onChange={(v) => updateConfig('gpgpuMorphReplicaAxis', v)} />
              <Slider label={t('global.gpgpuForcesMorph.rotationStep')} value={config.gpgpuMorphReplicaRotation} min={-180} max={180} step={5} onChange={(v) => updateConfig('gpgpuMorphReplicaRotation', v)} />
              <Slider label={t('global.gpgpuForcesMorph.scaleStep')} value={config.gpgpuMorphReplicaScaleStep} min={0.5} max={1.6} step={0.02} onChange={(v) => updateConfig('gpgpuMorphReplicaScaleStep', v)} />
              <Slider label={t('global.gpgpuForcesMorph.phaseStep')} value={config.gpgpuMorphReplicaPhaseStep} min={0} max={360} step={5} onChange={(v) => updateConfig('gpgpuMorphReplicaPhaseStep', v)} />
              <Slider label={t('global.gpgpuForcesMorph.ageStep')} value={config.gpgpuMorphReplicaAgeStep} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphReplicaAgeStep', v)} />
              <Toggle label={t('global.gpgpuForcesMorph.independentSim')} value={config.gpgpuMorphReplicaIndependent} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphReplicaIndependent', v)} />
              {config.gpgpuMorphReplicaIndependent && (
                <Slider label={t('global.gpgpuForcesMorph.divergence')} value={config.gpgpuMorphReplicaDivergence} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphReplicaDivergence', v)} />
              )}
            </>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.replicasNote')}</div>
        </>
      )}
    </div>

    {/* Terrain Mesh (Phase P, Mir-style polygon terrain) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.gpgpuForcesMorph.terrainMesh')} value={config.gpgpuTerrainMeshEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuTerrainMeshEnabled', v)} />
      {config.gpgpuTerrainMeshEnabled && (
        <>
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.display')}</div>
          <Toggle label="Display" value={config.gpgpuTerrainMeshDisplay} options={[{ label: 'Shaded', val: 'shaded' as const }, { label: 'Wireframe', val: 'wireframe' as const }, { label: 'Points', val: 'points' as const }]} onChange={(v) => updateConfig('gpgpuTerrainMeshDisplay', v)} />
          <Toggle label={t('global.gpgpuForcesMorph.tunnel')} value={config.gpgpuTerrainMeshTunnel} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuTerrainMeshTunnel', v)} />
          {config.gpgpuTerrainMeshTunnel && (
            <Slider label={t('global.gpgpuForcesMorph.tunnelSpeed')} value={config.gpgpuTunnelSpeed} min={0} max={60} step={1} onChange={(v) => updateConfig('gpgpuTunnelSpeed', v)} />
          )}
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.texture')}</div>
          <select
            value={config.gpgpuTerrainMeshTexture}
            onChange={(e) => updateConfig('gpgpuTerrainMeshTexture', e.target.value as typeof config.gpgpuTerrainMeshTexture)}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value="none">{t('global.gpgpuForcesMorph.none')}</option>
            <option value="gradient">{t('global.gpgpuForcesMorph.gradient')}</option>
            <option value="grid">{t('global.gpgpuForcesMorph.gridTexture')}</option>
            <option value="image">{t('global.gpgpuForcesMorph.imageTerrain')}</option>
          </select>
          {config.gpgpuTerrainMeshTexture === 'image' && (
            <TerrainTextureImageBlock config={config} updateConfig={updateConfig} />
          )}
          {config.gpgpuTerrainMeshTexture !== 'none' && (
            <>
              <Slider label={t('global.gpgpuForcesMorph.textureRepeat')} value={config.gpgpuTerrainTextureRepeat} min={0.25} max={8} step={0.25} onChange={(v) => updateConfig('gpgpuTerrainTextureRepeat', v)} />
              <Slider label="Texture Offset X" value={config.gpgpuTerrainTextureOffsetX} min={-1} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuTerrainTextureOffsetX', v)} />
              <Slider label="Texture Offset Y" value={config.gpgpuTerrainTextureOffsetY} min={-1} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuTerrainTextureOffsetY', v)} />
            </>
          )}
          <Slider label={t('global.gpgpuForcesMorph.scaleSize')} value={config.gpgpuTerrainMeshScale} min={0.25} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuTerrainMeshScale', v)} />
          <Slider label={t('global.gpgpuForcesMorph.opacity')} value={config.gpgpuTerrainMeshOpacity} min={0.05} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuTerrainMeshOpacity', v)} />
          <Slider label={t('global.gpgpuForcesMorph.brightness')} value={config.gpgpuTerrainMeshBrightness} min={0.1} max={2.5} step={0.05} onChange={(v) => updateConfig('gpgpuTerrainMeshBrightness', v)} />
          <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.terrainField')}</div>
          <Slider label={t('global.gpgpuForcesMorph.amplitude')} value={config.gpgpuMorphTerrainAmplitude} min={0} max={1.5} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainAmplitude', v)} />
          <Slider label={t('global.gpgpuForcesMorph.frequency')} value={config.gpgpuMorphTerrainFrequency} min={0.4} max={4} step={0.1} onChange={(v) => updateConfig('gpgpuMorphTerrainFrequency', v)} />
          <Slider label={t('global.gpgpuForcesMorph.octaves')} value={config.gpgpuMorphTerrainOctaves} min={1} max={6} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainOctaves', Math.round(v))} />
          <Slider label={t('global.gpgpuForcesMorph.terrainSeed')} value={config.gpgpuMorphTerrainSeed} min={0} max={999} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainSeed', Math.round(v))} />
          <Toggle label={t('global.gpgpuForcesMorph.recipe')} value={config.gpgpuMorphTerrainKind} options={[{ label: 'fBm', val: 'fbm' as const }, { label: t('global.gpgpuForcesMorph.ridge'), val: 'ridge' as const }, { label: t('global.gpgpuForcesMorph.terrace'), val: 'terrace' as const }, { label: t('global.gpgpuForcesMorph.cellular'), val: 'cellular' as const }]} onChange={(v) => updateConfig('gpgpuMorphTerrainKind', v)} />
          {config.gpgpuMorphTerrainKind === 'terrace' && (
            <Slider label={t('global.gpgpuForcesMorph.terraceSteps')} value={config.gpgpuMorphTerrainTerraceSteps} min={2} max={32} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainTerraceSteps', Math.round(v))} />
          )}
          <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.terrainErosionShared')}</div>
          <Slider label={t('global.gpgpuForcesMorph.water')} value={config.gpgpuMorphTerrainErosionWater} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionWater', v)} />
          <Slider label={t('global.gpgpuForcesMorph.droplets')} value={config.gpgpuMorphTerrainErosionDroplets} min={0} max={2} step={0.1} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionDroplets', v)} />
          <Slider label={t('global.gpgpuForcesMorph.deposit')} value={config.gpgpuMorphTerrainErosionDeposit} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionDeposit', v)} />
          <Slider label={t('global.gpgpuForcesMorph.thermal')} value={config.gpgpuMorphTerrainErosionThermal} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionThermal', v)} />
          <Slider label={t('global.gpgpuForcesMorph.talus')} value={config.gpgpuMorphTerrainErosionTalus} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionTalus', v)} />
          <Slider label={t('global.gpgpuForcesMorph.thermalPasses')} value={config.gpgpuMorphTerrainErosionThermalPasses} min={1} max={80} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionThermalPasses', Math.round(v))} />
          <Slider label={t('global.gpgpuForcesMorph.erosionSeed')} value={config.gpgpuMorphTerrainErosionSeed} min={0} max={999} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionSeed', Math.round(v))} />
          <Toggle label={t('global.gpgpuForcesMorph.erosionMask')} value={config.gpgpuMorphTerrainErosionMaskMode} options={[{ label: 'Off', val: 'off' as const }, { label: t('global.gpgpuForcesMorph.height'), val: 'height' as const }, { label: t('global.gpgpuForcesMorph.slope'), val: 'slope' as const }, { label: t('global.gpgpuForcesMorph.curvature'), val: 'curvature' as const }, { label: t('global.gpgpuForcesMorph.image'), val: 'image' as const }, { label: t('global.gpgpuForcesMorph.drawn'), val: 'drawn' as const }]} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskMode', v)} />
          {config.gpgpuMorphTerrainErosionMaskMode !== 'off' && (
            <>
              <Slider label={t('global.gpgpuForcesMorph.maskStrength')} value={config.gpgpuMorphTerrainErosionMaskStrength} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskStrength', v)} />
              <Slider label={t('global.gpgpuForcesMorph.maskLow')} value={config.gpgpuMorphTerrainErosionMaskLow} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskLow', v)} />
              <Slider label={t('global.gpgpuForcesMorph.maskHigh')} value={config.gpgpuMorphTerrainErosionMaskHigh} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskHigh', v)} />
              <Toggle label={t('global.gpgpuForcesMorph.maskInvert')} value={config.gpgpuMorphTerrainErosionMaskInvert} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskInvert', v)} />
                  {config.gpgpuMorphTerrainErosionMaskMode === 'image' && (
                    <ErosionMaskImageBlock config={config} updateConfig={updateConfig} />
                  )}
                  {config.gpgpuMorphTerrainErosionMaskMode === 'drawn' && (
                    <ErosionMaskDrawBlock config={config} updateConfig={updateConfig} />
                  )}
            </>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.terrainMeshNote')}</div>
          <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Dynamic Paint （表面キャンバス）</div>
          <Toggle label="Dynamic Paint （表面キャンバス）" value={config.gpgpuTerrainPaintEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuTerrainPaintEnabled', v)} />
          {config.gpgpuTerrainPaintEnabled && (
            <>
              <Toggle
                label="Paint Input （入力源）"
                value={config.gpgpuTerrainPaintInput}
                options={[{ label: 'Brush', val: 'brush' as const }, { label: 'Erosion Mask', val: 'erosion-mask' as const }]}
                onChange={(v) => updateConfig('gpgpuTerrainPaintInput', v)}
              />
              {config.gpgpuTerrainPaintInput === 'brush' && (
                <TerrainPaintDrawBlock config={config} updateConfig={updateConfig} />
              )}
              <div className="mt-2 mb-1 flex items-center justify-between text-[10px]">
                <span className="opacity-70">Paint Color （塗料色）</span>
                <input
                  type="color"
                  value={config.gpgpuTerrainPaintColor}
                  onChange={(e) => updateConfig('gpgpuTerrainPaintColor', e.target.value)}
                  className="h-5 w-10 cursor-pointer rounded border border-white/20 bg-transparent"
                />
              </div>
              <Slider label="Dynamic Paint Steps" value={config.gpgpuTerrainPaintSteps} min={0} max={64} step={1} onChange={(v) => updateConfig('gpgpuTerrainPaintSteps', Math.round(v))} />
              <Slider label="Dynamic Paint Spread" value={config.gpgpuTerrainPaintSpread} min={0} max={1} step={0.02} onChange={(v) => updateConfig('gpgpuTerrainPaintSpread', v)} />
              <Slider label="Dynamic Paint Dry" value={config.gpgpuTerrainPaintDry} min={0} max={1} step={0.02} onChange={(v) => updateConfig('gpgpuTerrainPaintDry', v)} />
              <Slider label="Dynamic Paint Color Dry" value={config.gpgpuTerrainPaintColorDry} min={0} max={1} step={0.02} onChange={(v) => updateConfig('gpgpuTerrainPaintColorDry', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                地形 UV 空間（129×129）上で色場と濡れ場（wetness）をベイク時 CPU 決定論で反復発展させ、地形メッシュの見た目（色・濡れ光沢）にのみ反映します。侵食の moisture とは独立しています。
              </div>
            </>
          )}
          <TerrainDerivedMapsBlock config={config} updateConfig={updateConfig} />
        </>
      )}
    </div>

    {/* OBJ Mesh (Phase V, Mir-style mesh side of the OBJ import) */}
    <ObjMeshBlock config={config} updateConfig={updateConfig} />

    {/* Surface paint on that mesh (U7-7 B) */}
    <SurfacePaintBlock config={config} updateConfig={updateConfig} />

    {/* Verlet Integration */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Verlet Integration" value={config.gpgpuVerletEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVerletEnabled', v)} />
    </div>

    {/* Vellum constraint solver (Phase AR) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.gpgpuForcesMorph.hyphaSolver')} value={config.gpgpuVellumEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVellumEnabled', v)} />
      {config.gpgpuVellumEnabled && (
        <>
          <Toggle
            label={t('global.gpgpuForcesMorph.mode')}
            value={config.gpgpuVellumMode}
            options={[{ label: t('global.gpgpuForcesMorph.sheet'), val: 'sheet' as const }, { label: t('global.gpgpuForcesMorph.shell'), val: 'shell' as const }, { label: t('global.gpgpuForcesMorph.strip'), val: 'strip' as const }]}
            onChange={(v) => updateConfig('gpgpuVellumMode', v)}
          />
          {config.gpgpuVellumMode === 'strip' && (
            <Slider label={t('global.gpgpuForcesMorph.stripRows')} value={config.gpgpuVellumStripRows} min={2} max={64} step={1} onChange={(v) => updateConfig('gpgpuVellumStripRows', Math.round(v))} />
          )}
          <Toggle
            label={t('global.gpgpuForcesMorph.topologySource')}
            value={config.gpgpuVellumTopologySource}
            options={[{ label: t('global.gpgpuForcesMorph.grid'), val: 'grid' as const }, { label: t('global.gpgpuForcesMorph.mesh'), val: 'mesh' as const }]}
            onChange={(v) => updateConfig('gpgpuVellumTopologySource', v)}
          />
          <Toggle
            label={t('global.gpgpuForcesMorph.pin')}
            value={config.gpgpuVellumPin}
            options={[{ label: 'None', val: 'none' as const }, { label: t('global.gpgpuForcesMorph.top'), val: 'top' as const }, { label: t('global.gpgpuForcesMorph.corners'), val: 'corners' as const }, { label: 'Top+Corners', val: 'topCorners' as const }]}
            onChange={(v) => updateConfig('gpgpuVellumPin', v)}
          />
          <Slider label={t('global.gpgpuForcesMorph.stiffness')} value={config.gpgpuVellumStiffness} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuVellumStiffness', v)} />
          <Slider label={t('global.gpgpuForcesMorph.bend')} value={config.gpgpuVellumBend} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuVellumBend', v)} />
          <Slider label={t('global.gpgpuForcesMorph.substeps')} value={config.gpgpuVellumSubsteps} min={1} max={4} step={1} onChange={(v) => updateConfig('gpgpuVellumSubsteps', Math.round(v))} />
          <Slider label={t('global.gpgpuForcesMorph.pressure')} value={config.gpgpuVellumPressure} min={-5} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuVellumPressure', v)} />
          <Slider label={t('global.gpgpuForcesMorph.tear')} value={config.gpgpuVellumTear} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuVellumTear', v)} />
          <Slider label={t('global.gpgpuForcesMorph.damping')} value={config.gpgpuVellumDamping} min={0} max={0.5} step={0.01} onChange={(v) => updateConfig('gpgpuVellumDamping', v)} />
          <Slider label={t('global.gpgpuForcesMorph.stitch')} value={config.gpgpuVellumStitch} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuVellumStitch', v)} />
          <Slider label={t('global.gpgpuForcesMorph.glueToBake')} value={config.gpgpuVellumGlue} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuVellumGlue', v)} />
          <Slider label={t('global.gpgpuForcesMorph.glueBreak')} value={config.gpgpuVellumGlueBreak} min={0} max={500} step={1} onChange={(v) => updateConfig('gpgpuVellumGlueBreak', v)} />
          <Slider label={t('global.gpgpuForcesMorph.tearGap')} value={config.gpgpuVellumTearGap} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuVellumTearGap', v)} />
          <Toggle label={t('global.gpgpuForcesMorph.fractureSurface')} value={config.gpgpuVellumFractureSurface} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVellumFractureSurface', v)} />
          <Toggle label={t('global.gpgpuForcesMorph.selfCollision')} value={config.gpgpuVellumSelfCollide} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVellumSelfCollide', v)} />
          <Slider label={t('global.gpgpuForcesMorph.selfThickness')} value={config.gpgpuVellumSelfThickness} min={0} max={0.5} step={0.01} onChange={(v) => updateConfig('gpgpuVellumSelfThickness', v)} />
          <Toggle label={t('global.gpgpuForcesMorph.tetVolume')} value={config.gpgpuVellumTetEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVellumTetEnabled', v)} />
          {config.gpgpuVellumTetEnabled && (
            <>
              <Slider label={t('global.gpgpuForcesMorph.tetCompliance')} value={config.gpgpuVellumTetCompliance} min={0} max={0.01} step={0.0001} onChange={(v) => updateConfig('gpgpuVellumTetCompliance', v)} />
              <Slider label={t('global.gpgpuForcesMorph.tetRelax')} value={config.gpgpuVellumTetRelaxSeconds} min={0} max={10} step={0.05} onChange={(v) => updateConfig('gpgpuVellumTetRelaxSeconds', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.tetNote')}</div>
            </>
          )}
          <Toggle
            label={t('global.gpgpuForcesMorph.solverMode')}
            value={config.gpgpuVellumSolverMode}
            options={[{ label: t('global.gpgpuForcesMorph.legacyPbd'), val: 'legacy' as const }, { label: t('global.gpgpuForcesMorph.xpbd'), val: 'xpbd' as const }]}
            onChange={(v) => updateConfig('gpgpuVellumSolverMode', v)}
          />
          {config.gpgpuVellumSolverMode === 'xpbd' && (
            <>
              <Slider label={t('global.gpgpuForcesMorph.compliance')} value={config.gpgpuVellumCompliance} min={0} max={0.1} step={0.0005} onChange={(v) => updateConfig('gpgpuVellumCompliance', v)} />
              <Slider label={t('global.gpgpuForcesMorph.bendCompliance')} value={config.gpgpuVellumBendCompliance} min={0} max={0.1} step={0.0005} onChange={(v) => updateConfig('gpgpuVellumBendCompliance', v)} />
              <Toggle label={t('global.gpgpuForcesMorph.volume')} value={config.gpgpuVellumVolumeEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVellumVolumeEnabled', v)} />
              {config.gpgpuVellumVolumeEnabled && (
                <>
                  <Slider label={t('global.gpgpuForcesMorph.volumeRatio')} value={config.gpgpuVellumVolumeRatio} min={0.5} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuVellumVolumeRatio', v)} />
                  <Slider label={t('global.gpgpuForcesMorph.volumeCompliance')} value={config.gpgpuVellumVolumeCompliance} min={0} max={0.1} step={0.0005} onChange={(v) => updateConfig('gpgpuVellumVolumeCompliance', v)} />
                </>
              )}
            </>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {config.gpgpuVellumSolverMode === 'xpbd'
              ? t('global.gpgpuForcesMorph.hyphaXpbdNote')
              : t('global.gpgpuForcesMorph.hyphaPbdNote')}
          </div>
        </>
      )}
    </div>

    {/* Unification framework (goals + solver profiles, stage 1) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">
        {t('global.gpgpuForcesMorph.unificationHeading', { count: parseXpbdGoals(config.gpgpuXpbdGoals).length })}
      </div>
      <Toggle
        label={t('global.gpgpuForcesMorph.solverProfile')}
        value={config.gpgpuSolverProfile}
        options={[
          { label: t('global.gpgpuForcesMorph.legacy'), val: '' as const },
          ...SOLVER_PROFILES.map((p) => ({ label: p.name, val: p.name as string })),
        ]}
        onChange={(v) => updateConfig('gpgpuSolverProfile', v)}
      />
      <div className="mt-2">
        <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.xpbdGoals')}</div>
        <textarea
          value={config.gpgpuXpbdGoals}
          onChange={(event) => updateConfig('gpgpuXpbdGoals', event.target.value.slice(0, 100_000))}
          spellCheck={false}
          rows={3}
          className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
          placeholder={t('global.gpgpuForcesMorph.xpbdGoalsPlaceholder')}
        />
      </div>
      <div className="mt-2">
        <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Bind Constraints （拘束の生成・JSON {parseBindConstraints(config.gpgpuBindConstraints).defs.length} 件）</div>
        <textarea
          value={config.gpgpuBindConstraints}
          onChange={(event) => updateConfig('gpgpuBindConstraints', event.target.value.slice(0, 262_144))}
          spellCheck={false}
          rows={3}
          className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
          placeholder='[{"id":"b1","groupId":"g1","maxRadius":5,"maxPerParticle":2,"compliance":0}] のような JSON 配列（グループの所属粒子を初期位置の最寄り同士で結ぶ距離ゴールを生成します）'
        />
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.xpbdGoalsNote')}</div>
    </div>

    {/* Rigid body solver (Phase AU) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.gpgpuForcesMorph.rigidBodySolver')} value={config.gpgpuRigidEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidEnabled', v)} />
      {config.gpgpuRigidEnabled && (
        <>
          <Slider label={t('global.gpgpuForcesMorph.restitution')} value={config.gpgpuRigidRestitution} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuRigidRestitution', v)} />
          <Slider label={t('global.gpgpuForcesMorph.friction')} value={config.gpgpuRigidFriction} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuRigidFriction', v)} />
          <Toggle label={t('global.gpgpuForcesMorph.glue')} value={config.gpgpuRigidGlueEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidGlueEnabled', v)} />
          <Slider label={t('global.gpgpuForcesMorph.glueStrength')} value={config.gpgpuRigidGlueStrength} min={0} max={200} step={1} onChange={(v) => updateConfig('gpgpuRigidGlueStrength', Math.round(v))} />
          <Toggle label={t('global.gpgpuForcesMorph.startSleeping')} value={config.gpgpuRigidStartSleeping} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidStartSleeping', v)} />
          <Toggle label={t('global.gpgpuForcesMorph.floorTerrain')} value={config.gpgpuRigidFloorTerrain} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidFloorTerrain', v)} />
          <Toggle label={t('global.gpgpuForcesMorph.floorMultiSample')} value={config.gpgpuRigidFloorMultiSample} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidFloorMultiSample', v)} />
          <div className="mt-3">
            <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.staticBoxes')}</div>
            <textarea
              value={config.gpgpuRigidStaticBoxes}
              onChange={(event) => updateConfig('gpgpuRigidStaticBoxes', event.target.value.slice(0, 20_000))}
              spellCheck={false}
              rows={3}
              className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
              placeholder={t('global.gpgpuForcesMorph.staticBoxesPlaceholder')}
            />
          </div>
          <Toggle label={t('global.gpgpuForcesMorph.clusterColors')} value={config.gpgpuRigidClusterColorEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidClusterColorEnabled', v)} />
          <Toggle label={t('global.gpgpuForcesMorph.convexCollision')} value={normalizeRigidConvexMode(config.gpgpuRigidConvexEnabled)} options={[{ label: 'Off', val: 'off' }, { label: 'OBB', val: 'obb' }, { label: 'Hull', val: 'hull' }]} onChange={(v) => updateConfig('gpgpuRigidConvexEnabled', v)} />
          <Toggle label={t('global.gpgpuForcesMorph.convexInertia')} value={config.gpgpuRigidConvexInertia} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidConvexInertia', v)} />
          <Toggle label={t('global.gpgpuForcesMorph.fieldForce')} value={config.gpgpuRigidForceEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidForceEnabled', v)} />
          {config.gpgpuRigidForceEnabled && (
            <Slider label={t('global.gpgpuForcesMorph.forceScale')} value={config.gpgpuRigidForceScale} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuRigidForceScale', v)} />
          )}
          {config.gpgpuRigidForceEnabled && (
            <Toggle label={t('global.gpgpuForcesMorph.forceTorque')} value={config.gpgpuRigidForceTorque} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidForceTorque', v)} />
          )}
          {config.gpgpuRigidForceEnabled && (
            <Slider label={t('global.gpgpuForcesMorph.forceWakeThreshold')} value={config.gpgpuRigidForceWakeThreshold} min={0} max={500} step={5} onChange={(v) => updateConfig('gpgpuRigidForceWakeThreshold', v)} />
          )}
          <Toggle label={t('global.gpgpuForcesMorph.freeParticles')} value={config.gpgpuRigidFreeEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidFreeEnabled', v)} />
          {config.gpgpuRigidFreeEnabled && (
            <Slider label={t('global.gpgpuForcesMorph.freeFraction')} value={config.gpgpuRigidFreeFraction} min={0} max={0.95} step={0.05} onChange={(v) => updateConfig('gpgpuRigidFreeFraction', v)} />
          )}
          {config.gpgpuRigidFreeEnabled && (
            <RigidFreeReactionRow value={config.gpgpuRigidFreeReaction === true} onChange={(v) => updateConfig('gpgpuRigidFreeReaction', v)} />
          )}
          <Toggle label={t('global.gpgpuForcesMorph.jointAnchor')} value={config.gpgpuRigidJointAnchorEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidJointAnchorEnabled', v)} />
          {config.gpgpuRigidJointAnchorEnabled && (
            <Slider label={t('global.gpgpuForcesMorph.jointAngleLimit')} value={config.gpgpuRigidJointAngleLimitDeg} min={0} max={180} step={1} onChange={(v) => updateConfig('gpgpuRigidJointAngleLimitDeg', Math.round(v))} />
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.rigidSolverNote')}</div>
        </>
      )}
    </div>

    {/* SDF Collider */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="SDF Collider" value={config.gpgpuSdfEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSdfEnabled', v)} />
      {config.gpgpuSdfEnabled && (
        <>
          <Toggle
            label="Shape"
            value={config.gpgpuSdfShape}
            options={[{ label: 'Sphere', val: 'sphere' }, { label: 'Box', val: 'box' }, { label: 'Torus', val: 'torus' }, { label: 'Capsule', val: 'capsule' }, { label: 'Gyroid', val: 'gyroid' }]}
            onChange={(v) => updateConfig('gpgpuSdfShape', v)}
          />
          {config.gpgpuSdfShape === 'gyroid' && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.gyroidNote')}</div>
          )}
          <Slider label="Size" value={config.gpgpuSdfSize} min={5} max={300} step={5} onChange={(v) => updateConfig('gpgpuSdfSize', v)} />
          <Slider label="Bounce" value={config.gpgpuSdfBounce} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuSdfBounce', v)} />
          <Slider label="Center X" value={config.gpgpuSdfX} min={-300} max={300} step={5} onChange={(v) => updateConfig('gpgpuSdfX', v)} />
          <Slider label="Center Y" value={config.gpgpuSdfY} min={-300} max={300} step={5} onChange={(v) => updateConfig('gpgpuSdfY', v)} />
          <Slider label="Center Z" value={config.gpgpuSdfZ} min={-300} max={300} step={5} onChange={(v) => updateConfig('gpgpuSdfZ', v)} />
          <Toggle label={t('global.gpgpuForcesMorph.sdfStick')} value={config.gpgpuSdfStickEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSdfStickEnabled', v)} />
          {config.gpgpuSdfStickEnabled && (
            <>
              <Slider label={t('global.gpgpuForcesMorph.sdfStickHold')} value={config.gpgpuSdfStickHoldSeconds} min={0.1} max={30} step={0.1} onChange={(v) => updateConfig('gpgpuSdfStickHoldSeconds', v)} />
              <Slider label={t('global.gpgpuForcesMorph.sdfStickCapture')} value={config.gpgpuSdfStickCaptureDistance} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuSdfStickCaptureDistance', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.sdfStickNote')}</div>
            </>
          )}
        </>
      )}
    </div>

    {/* Floor Bounce (B3) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.gpgpuForcesMorph.floorBounce')} value={config.gpgpuFloorEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFloorEnabled', v)} />
      {config.gpgpuFloorEnabled && (
        <>
          <Slider label="Floor Y" value={config.gpgpuFloorY} min={-400} max={100} step={5} onChange={(v) => updateConfig('gpgpuFloorY', v)} />
          <Slider label={t('global.gpgpuForcesMorph.restitution')} value={config.gpgpuFloorBounce} min={0} max={1} step={0.02} onChange={(v) => updateConfig('gpgpuFloorBounce', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.floorBounceNote')}</div>
        </>
      )}
    </div>

    {/* Terrain Collider (Phase AI) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.gpgpuForcesMorph.terrainCollider')} value={config.gpgpuTerrainColliderEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuTerrainColliderEnabled', v)} />
      {config.gpgpuTerrainColliderEnabled && (
        <>
          <Slider label={t('global.gpgpuForcesMorph.bounce')} value={config.gpgpuTerrainColliderBounce} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuTerrainColliderBounce', v)} />
          <Slider label={t('global.gpgpuForcesMorph.friction')} value={config.gpgpuTerrainColliderFriction} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuTerrainColliderFriction', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.terrainColliderNote')}</div>
        </>
      )}
    </div>

    {/* Scene Depth Collider (UE5 #12) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.gpgpuForcesMorph.depthCollider')} value={config.gpgpuDepthCollisionEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuDepthCollisionEnabled', v)} />
      {config.gpgpuDepthCollisionEnabled && (
        <>
          <Slider label={t('global.gpgpuForcesMorph.bounce')} value={config.gpgpuDepthCollisionBounce} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuDepthCollisionBounce', v)} />
          <Slider label={t('global.gpgpuForcesMorph.friction')} value={config.gpgpuDepthCollisionFriction} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuDepthCollisionFriction', v)} />
          <Slider label={t('global.gpgpuForcesMorph.depthCollisionMargin')} value={config.gpgpuDepthCollisionMargin} min={0} max={0.5} step={0.01} onChange={(v) => updateConfig('gpgpuDepthCollisionMargin', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.depthCollisionNote')}</div>
        </>
      )}
    </div>

    {/* Mesh SDF Collider (Phase BY) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label={t('global.gpgpuForcesMorph.meshSDFCollider')} value={config.gpgpuMeshSdfEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMeshSdfEnabled', v)} />
      {config.gpgpuMeshSdfEnabled && (
        <>
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpuForcesMorph.bakeResolution')}</div>
          <select
            value={config.gpgpuMeshSdfResolution}
            onChange={(e) => updateConfig('gpgpuMeshSdfResolution', Number(e.target.value))}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value={32}>{t('global.gpgpuForcesMorph.bakeRes32')}</option>
            <option value={48}>48³</option>
            <option value={64}>{t('global.gpgpuForcesMorph.bakeRes64')}</option>
            <option value={96}>96³</option>
            <option value={128}>{t('global.gpgpuForcesMorph.bakeRes128')}</option>
          </select>
          <Slider label={t('global.gpgpuForcesMorph.bounce')} value={config.gpgpuMeshSdfBounce} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMeshSdfBounce', v)} />
          <Slider label={t('global.gpgpuForcesMorph.friction')} value={config.gpgpuMeshSdfFriction} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMeshSdfFriction', v)} />
          <MeshSdfBakeStatusLine config={config} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.meshSdfNote')}</div>
          <div className="mt-3 border-t border-white/10 pt-3">
            <Toggle label={t('global.gpgpuForcesMorph.multiBodies')} value={config.gpgpuMeshSdfMultiEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMeshSdfMultiEnabled', v)} />
            {config.gpgpuMeshSdfMultiEnabled && (
              <>
                <MeshSdfBodyControls
                  n={2}
                  source={config.gpgpuMeshSdfBody2ObjSource}
                  onSource={(v) => updateConfig('gpgpuMeshSdfBody2ObjSource', v)}
                  offsetX={config.gpgpuMeshSdfBody2OffsetX}
                  offsetY={config.gpgpuMeshSdfBody2OffsetY}
                  offsetZ={config.gpgpuMeshSdfBody2OffsetZ}
                  onOffset={(axis, v) => updateConfig(axis === 'X' ? 'gpgpuMeshSdfBody2OffsetX' : axis === 'Y' ? 'gpgpuMeshSdfBody2OffsetY' : 'gpgpuMeshSdfBody2OffsetZ', v)}
                  scale={config.gpgpuMeshSdfBody2Scale}
                  onScale={(v) => updateConfig('gpgpuMeshSdfBody2Scale', v)}
                  bounce={config.gpgpuMeshSdfBody2Bounce}
                  onBounce={(v) => updateConfig('gpgpuMeshSdfBody2Bounce', v)}
                  friction={config.gpgpuMeshSdfBody2Friction}
                  onFriction={(v) => updateConfig('gpgpuMeshSdfBody2Friction', v)}
                />
                <MeshSdfBodyControls
                  n={3}
                  source={config.gpgpuMeshSdfBody3ObjSource}
                  onSource={(v) => updateConfig('gpgpuMeshSdfBody3ObjSource', v)}
                  offsetX={config.gpgpuMeshSdfBody3OffsetX}
                  offsetY={config.gpgpuMeshSdfBody3OffsetY}
                  offsetZ={config.gpgpuMeshSdfBody3OffsetZ}
                  onOffset={(axis, v) => updateConfig(axis === 'X' ? 'gpgpuMeshSdfBody3OffsetX' : axis === 'Y' ? 'gpgpuMeshSdfBody3OffsetY' : 'gpgpuMeshSdfBody3OffsetZ', v)}
                  scale={config.gpgpuMeshSdfBody3Scale}
                  onScale={(v) => updateConfig('gpgpuMeshSdfBody3Scale', v)}
                  bounce={config.gpgpuMeshSdfBody3Bounce}
                  onBounce={(v) => updateConfig('gpgpuMeshSdfBody3Bounce', v)}
                  friction={config.gpgpuMeshSdfBody3Friction}
                  onFriction={(v) => updateConfig('gpgpuMeshSdfBody3Friction', v)}
                />
                <MeshSdfBodyControls
                  n={4}
                  source={config.gpgpuMeshSdfBody4ObjSource}
                  onSource={(v) => updateConfig('gpgpuMeshSdfBody4ObjSource', v)}
                  offsetX={config.gpgpuMeshSdfBody4OffsetX}
                  offsetY={config.gpgpuMeshSdfBody4OffsetY}
                  offsetZ={config.gpgpuMeshSdfBody4OffsetZ}
                  onOffset={(axis, v) => updateConfig(axis === 'X' ? 'gpgpuMeshSdfBody4OffsetX' : axis === 'Y' ? 'gpgpuMeshSdfBody4OffsetY' : 'gpgpuMeshSdfBody4OffsetZ', v)}
                  scale={config.gpgpuMeshSdfBody4Scale}
                  onScale={(v) => updateConfig('gpgpuMeshSdfBody4Scale', v)}
                  bounce={config.gpgpuMeshSdfBody4Bounce}
                  onBounce={(v) => updateConfig('gpgpuMeshSdfBody4Bounce', v)}
                  friction={config.gpgpuMeshSdfBody4Friction}
                  onFriction={(v) => updateConfig('gpgpuMeshSdfBody4Friction', v)}
                />
                <MeshSdfMultiBakeStatusLine config={config} />
                <div className="mt-1 text-[9px] leading-relaxed text-white/40">{t('global.gpgpuForcesMorph.multiBodiesNote')}</div>
              </>
            )}
          </div>
        </>
      )}
    </div>

    {/* SDF Expression (Forma phase 1) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="SDF Expression Collider （SDF式コライダ）" value={config.gpgpuSdfExprEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSdfExprEnabled', v)} />
      {config.gpgpuSdfExprEnabled && (
        <>
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Expression Source （式・JSON）</div>
          <textarea
            value={config.gpgpuSdfExprSource}
            onChange={(event) => updateConfig('gpgpuSdfExprSource', event.target.value.slice(0, 262144))}
            spellCheck={false}
            rows={4}
            className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
            placeholder='{"v":1,"root":{"op":"sphere","c":[0,0,0],"r":1}}'
          />
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Bake Resolution （焼き解像度）</div>
          <select
            value={config.gpgpuSdfExprResolution}
            onChange={(e) => updateConfig('gpgpuSdfExprResolution', Number(e.target.value))}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value={32}>32³ （最速・粗い）</option>
            <option value={48}>48³</option>
            <option value={64}>64³ （標準）</option>
            <option value={96}>96³</option>
            <option value={128}>128³ （精密・焼き時間長）</option>
          </select>
          <Slider label="Bounce （反発）" value={config.gpgpuSdfExprBounce} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuSdfExprBounce', v)} />
          <Slider label="Friction （摩擦）" value={config.gpgpuSdfExprFriction} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuSdfExprFriction', v)} />
          <SdfExprBakeStatusLine config={config} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            基本形状（球・箱・トーラス・カプセル・円柱・ジャイロイド）を和・差・交わり・平滑和・オフセットで組んだ符号付き距離の式を格子に焼き、障害物にします。配置はメッシュSDFと同じモーフ配置（原点・モーフスケール）に従います。メッシュSDFが要求されている間はそちらが優先され、式は割り込みません。
          </div>
          <div className="mt-3 border-t border-white/10 pt-3">
            <Toggle label="Expression Fill （式で体積充填）" value={config.gpgpuSdfExprFillEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSdfExprFillEnabled', v)} />
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              ON のとき、モーフの obj 対象の初期配置は OBJ テキストではなく式の体積からサンプリングします（式が読み取れない場合は従来どおり OBJ 側を使います）。
            </div>
          </div>
        </>
      )}
    </div>
  </>
  );
};

// U3-1 (rigid ⇄ free two-way): the reaction toggle and, while the
// key is on but the runtime refuses it (WebGPU route / replica
// stacks — D-9 / U-4), the explicit refusal notice the runtime
// publishes (U-5). Never shows success on a refused route.
function RigidFreeReactionRow({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  const t = useT();
  const refused = useRigidFreeReactionRefusal();
  return (
    <>
      <Toggle label={t('global.gpgpuForcesMorph.freeReaction')} value={value} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={onChange} />
      {value && refused === 'webgpu' && (
        <div className="mt-1 text-[9px] leading-relaxed text-amber-300/80">{t('global.gpgpuForcesMorph.freeReactionRefusedWebgpu')}</div>
      )}
      {value && refused === 'replica-stacks' && (
        <div className="mt-1 text-[9px] leading-relaxed text-amber-300/80">{t('global.gpgpuForcesMorph.freeReactionRefusedStacks')}</div>
      )}
    </>
  );
}

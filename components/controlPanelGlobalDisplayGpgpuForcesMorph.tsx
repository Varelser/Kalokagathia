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
import { parseXpbdGoals } from '../lib/xpbdGoals';
import { parseBindConstraints } from '../lib/gpgpuBindConstraints';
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

// Mesh SDF bake status (Phase BY): the bake runs async on the
// CPU; this line polls while it is in flight so the user can see
// when the collider becomes live (or why it was refused).
const MeshSdfBakeStatusLine: React.FC<{ config: ParticleConfig }> = ({ config }) => {
  const [, setTick] = React.useState(0);
  const status = getMeshSdfBakeStatus(config);
  React.useEffect(() => {
    if (status.state !== 'baking') return undefined;
    const id = setInterval(() => setTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, [status.state]);
  let text: string;
  if (status.state === 'ready') {
    text = `ベイク完了（${status.resolution}³・${status.format === 'r16f' ? 'R16F' : 'Float32'}・${status.triangleCount} 三角形）。モーフ配置（中心・スケール）の位置で衝突します。`;
    if (status.minFeatureVoxels < 1.5) {
      text += ` ※ 最薄部が約 ${status.minFeatureVoxels.toFixed(1)} ボクセルしかなく、解像度不足の可能性があります。`;
    }
  } else if (status.state === 'baking') {
    text = `ベイク中… ${Math.round(status.progress * 100)}%（完了するまでコライダは無効です）`;
  } else if (status.state === 'refused') {
    text = status.reason === 'not-closed'
      ? '開いたメッシュのためベイクできません（符号付き距離には閉じたメッシュが必要です）。従来のコライダのまま動作します。'
      : status.reason === 'degenerate'
        ? '退化したメッシュ（体積ゼロ）のためベイクできません。従来のコライダのまま動作します。'
        : 'OBJ を読み取れないためベイクできません。';
  } else if (status.state === 'no-source') {
    text = 'Morph の OBJ Source を取り込むと距離場を焼きます（閉じたメッシュのみ）。';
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
}> = ({ n, source, onSource, offsetX, offsetY, offsetZ, onOffset, scale, onScale, bounce, onBounce, friction, onFriction }) => (
  <div className="mt-3 border-t border-white/5 pt-2">
    <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Body {n} OBJ Source （体{n}のOBJ）</div>
    <textarea
      value={source}
      onChange={(event) => onSource(event.target.value.slice(0, 200_000))}
      spellCheck={false}
      rows={3}
      className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
      placeholder="閉じたメッシュの OBJ テキストを貼り付け（空なら体は無効）"
    />
    {(['X', 'Y', 'Z'] as const).map((axis) => (
      <Slider
        key={axis}
        label={`Offset ${axis} （中心${axis}）`}
        value={axis === 'X' ? offsetX : axis === 'Y' ? offsetY : offsetZ}
        min={-300}
        max={300}
        step={1}
        onChange={(v) => onOffset(axis, v)}
      />
    ))}
    <Slider label="Scale （スケール倍率）" value={scale} min={0} max={3} step={0.05} onChange={onScale} />
    <Slider label="Bounce （反発）" value={bounce} min={0} max={1} step={0.05} onChange={onBounce} />
    <Slider label="Friction （摩擦）" value={friction} min={0} max={1} step={0.05} onChange={onFriction} />
  </div>
);

const MeshSdfMultiBakeStatusLine: React.FC<{ config: ParticleConfig }> = ({ config }) => {
  const [, setTick] = React.useState(0);
  const status = getMeshSdfMultiBakeStatus(config);
  React.useEffect(() => {
    if (status.state !== 'baking') return undefined;
    const id = setInterval(() => setTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, [status.state]);
  let text: string;
  if (status.state === 'ready') {
    text = `複数体ベイク完了（${status.resolution}³ アトラス）。最も深い1体だけで押し出し・反射します。`;
  } else if (status.state === 'baking') {
    text = `複数体ベイク中… ${Math.round(status.progress * 100)}%（完了するまでメッシュコライダは無効です）`;
  } else if (status.state === 'refused') {
    text = '体1のメッシュが開いている等のためベイクできません（拒否された体だけ無効化されます）。';
  } else if (status.state === 'no-source') {
    text = '体1（Morph の OBJ Source）が無いため複数体は待機中です。体2〜4だけでもソースを入れると焼きます。';
  } else {
    text = '';
  }
  if (!text) return null;
  return <div className="mt-1 text-[9px] leading-relaxed text-white/40">{text}</div>;
};

const FRAGMENT_SIGNATURE_FIELD_LABELS: Record<FragmentSignatureField, string> = {
  sourceTarget: 'モーフ目標',
  particleCount: '粒子数',
  cells: 'セル数',
  fractureSeed: '分割シード',
  gap: '分離量',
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
    if (!bake) return '復元: ベイク未取得のため、まだ判定できていません（剛体ソルバ On のベイクで判定されます）。';
    if (!bake.restore) return '';
    if (bake.restore.state === 'applied') return '復元中: 保存済み分割が現在のベイクに適用されています。';
    return `却下: 保存済み分割は適用されませんでした（${bake.restore.detail}）。`;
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
        ? '現在のベイク条件と一致しています。'
        : `現在のベイク条件と一致しません（${diffs.map((d) => FRAGMENT_SIGNATURE_FIELD_LABELS[d]).join('・')}）。保存済みの分割は適用されません。`;
    } else {
      const partial = fragmentSignatureDiffs(saved.signature, configSignature)
        .filter((d) => d !== 'particleCount');
      matchLine = partial.length === 0
        ? '設定値（目標・セル数・シード・分離量）とは一致しています。粒子数はベイク未取得のため未照合です。'
        : `設定値と一致しません（${partial.map((d) => FRAGMENT_SIGNATURE_FIELD_LABELS[d]).join('・')}）。保存済みの分割は適用されません。`;
    }
  }
  const handleSave = () => {
    const current = getPublishedFragmentBake();
    if (!current) {
      setNotice('現在のベイクのセル表がまだありません。剛体ソルバ（Rigid Bodies）を On にしてベイクが走ると、その分割を保存できます。');
      return;
    }
    const collection = buildFragmentCollection(current.cellData, {
      name: `破片 ${current.signature.sourceTarget} ${current.signature.particleCount}点 ${current.cellData.bodyCount}片`,
      signature: current.signature,
    });
    const text = serializeFragmentCollection(collection);
    if (!text) {
      setNotice('コレクションが大きすぎて保存できませんでした。');
      return;
    }
    updateConfig('gpgpuFragmentCollectionJson', text);
    setNotice(`保存しました（${collection.bodyCount} 破片・${collection.clusters.length} クラスタ・${text.length.toLocaleString()} 文字）。`);
  };
  return (
    <>
      <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Fragment Collection （破片コレクション）</div>
      <div className="flex flex-wrap gap-2">
        <button
          onClick={handleSave}
          className="rounded-full border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10"
        >
          現在の分割を保存
        </button>
        {savedJson && (
          <button
            onClick={() => { updateConfig('gpgpuFragmentCollectionJson', ''); setNotice('保存済みコレクションを消去しました。'); }}
            className="rounded-full border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10"
          >
            消去
          </button>
        )}
      </div>
      {saved && (
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          保存済み: {saved.name} — {saved.bodyCount} 破片・{saved.clusters.length} クラスタ・{saved.signature.particleCount.toLocaleString()} 点・{(savedJson.length / 1024).toFixed(1)} KB。{matchLine}
        </div>
      )}
      {!saved && savedJson && (
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          保存済みコレクションを読み取れませんでした（データが壊れている可能性があります）。分割は適用されません。
        </div>
      )}
      {!saved && !savedJson && (
        <div className="mt-1 text-[9px] leading-relaxed text-white/40">
          {bake
            ? `現在のベイクの分割（${bake.cellData.bodyCount} 破片）を資産として保存できます。`
            : '剛体ソルバ（Rigid Bodies）が On のベイクでセル表が作られると、その分割を資産として保存できます。'}
        </div>
      )}
      {notice && <div className="mt-1 text-[9px] leading-relaxed text-white/60">{notice}</div>}
      <div className="mt-2">
        <Toggle label="Restore into Bake （ベイク復元）" value={config.gpgpuFragmentCollectionRestoreEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFragmentCollectionRestoreEnabled', v)} />
      </div>
      {restoreLine && (
        <div className="mt-1 text-[9px] leading-relaxed text-white/60">{restoreLine}</div>
      )}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        保存されるのは分割そのもの（署名・セル割当・接着クラスタ）で、剛体の落下後の状態は含みません。復元は、復元キーと剛体ソルバが両方 On で、署名が現在のベイク条件と完全に一致する場合にだけ適用されます（一致しない場合は上の却下表示が出ます）。
      </div>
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
        <label className="cursor-pointer rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/80 transition-colors hover:bg-white/10">
          OBJ ファイルを開く
          <input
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
          >
            クリア
          </button>
        )}
      </div>
      <textarea
        value={source}
        onChange={(event) => updateConfig(sourceKey, event.target.value.slice(0, 200_000))}
        spellCheck={false}
        rows={3}
        className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
        placeholder={'v 0 0 0 / f 1 2 3 ... の OBJ テキストを貼り付け'}
      />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {source
          ? 'この種別専用の OBJ ソースを使います。'
          : '未設定の間は共通の OBJ ソース（Morph 節の gpgpuMorphObjSource）に追従します（従来同一）。'}
      </div>
    </div>
  );
};

export const GlobalDisplayGpgpuForcesMorphSection: React.FC<GlobalDisplayEffectsSharedProps> = ({
  config,
  updateConfig,
}) => (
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
            <option value="trefoil">Trefoil (三つ葉結び)</option>
            <option value="torusKnot">Torus Knot (3,5)</option>
            <option value="galaxy">Galaxy (渦巻銀河)</option>
            <option value="mobius">Möbius (メビウス帯)</option>
            <option value="geodesic">Geodesic (測地ドーム)</option>
            <option value="crown">Crown (王冠)</option>
            <option value="blackhole">Black Hole (降着円盤+ジェット)</option>
            <option value="klein">Klein Bottle (クラインの壺)</option>
            <option value="cymatic">Cymatic (球面調和シェル)</option>
            <option value="gyroid">Gyroid (ジャイロイド曲面)</option>
            <option value="dnaRibbon">DNA Ribbon (二重螺旋)</option>
            <option value="hypercube">Hypercube (4次元立方体)</option>
            <option value="mandelbulb">Mandelbulb (点群近似)</option>
            <option value="shell">Shell (オウムガイ)</option>
            <option value="text">Text (レイヤー2のテキストマップ)</option>
            <option value="image">Image (レイヤー2の画像マップ)</option>
            <option value="svg">SVG (取り込んだロゴ/図形)</option>
            <option value="obj">OBJ (取り込んだ3Dメッシュ)</option>
            <option value="terrain">Terrain (地形・フラクタル高度場)</option>
            <option value="data">Data (属性点群 — Phase AK)</option>
            <option value="contour">Contour (輪郭のベクタ線化 — Phase AM)</option>
            <option value="polygon">Polygon (正多角形プレート — Phase AW)</option>
            <option value="freestyle">Freestyle (稜線の線画 — Render)</option>
          </select>
          {config.gpgpuMorphTarget === 'text' && (
            <>
              <div className="mb-1 mt-1 text-[9px] uppercase tracking-widest opacity-60">Text Font Family （保存されるフォント名 — E3）</div>
              <input
                type="text"
                value={config.gpgpuMorphTextFont}
                placeholder="（空 = レイヤー2 TextMap のフォント）"
                onChange={(e) => updateConfig('gpgpuMorphTextFont', e.target.value)}
                className="mb-2 w-full rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
              />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                テキストモーフのベイクに使うフォント名です。設定に保存されるので、プリセットでテキスト雲（とテキスト放出）を再現できます。空欄のときは従来どおりレイヤー2 TextMap のフォントを使います。カスタムフォントのファイル自体はセッション限りで、名前だけが保存されます。
              </div>
            </>
          )}
          {config.gpgpuMorphTarget === 'polygon' && (
            <>
              <Slider label="Polygon Sides （辺数）" value={config.gpgpuMorphPolygonSides} min={3} max={12} step={1} onChange={(v) => updateConfig('gpgpuMorphPolygonSides', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                正多角形の内側を面積一様に埋める薄いプレートです。辺数3で三角形、12で円に近づきます。
              </div>
            </>
          )}
          {config.gpgpuMorphTarget === 'data' && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              Play タブ → Data Source で登録した属性点群の位置をターゲットにします（未登録の間は球殻にフォールバック）。点群の列は属性（Forces の Attributes 節、Data 源）として粒子へ渡ります。
            </div>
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
              <Toggle label="Noise Field Supply （ノイズ場を供給源にする）" value={config.gpgpuMorphNoiseMapEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphNoiseMapEnabled', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                On の間、画像マップの代わりにノイズ場（Forces の Noise Map の設定）の静止断面をベイクの形に使います。ベイクは静止画なので場の時間発展は入りません（発展は表示側の場が担います）。
              </div>
            </>
          )}
          {config.gpgpuMorphTarget === 'contour' && (
            <>
              <Toggle label="Contour Source （輪郭の抽出源）" value={config.gpgpuMorphContourSource} options={[{ label: 'Text', val: 'text' as const }, { label: 'Image', val: 'image' as const }]} onChange={(v) => updateConfig('gpgpuMorphContourSource', v)} />
              <Slider label="Contour Threshold （抽出閾値）" value={config.gpgpuMorphContourThreshold} min={0.02} max={0.98} step={0.01} onChange={(v) => updateConfig('gpgpuMorphContourThreshold', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                抽出源の輝度を閾値で切り取り、輪郭をポリライン化（marching squares）して粒子を線の上に並べます。Text はレイヤー2 TextMap、Image はレイヤー2のメディア輝度マップです。輪郭が取れない（全面が閾値の片側）場合は球殻にフォールバックします。
              </div>
            </>
          )}
          {config.gpgpuMorphTarget === 'svg' && (
            <MorphSvgImportBlock config={config} updateConfig={updateConfig} />
          )}
          {config.gpgpuMorphTarget === 'svg' && (
            <>
              <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Path （パス沿い配置）</div>
              <Toggle label="Mode" value={config.gpgpuMorphPathMode} options={[{ label: 'Off', val: 'off' as const }, { label: 'Along', val: 'along' as const }, { label: 'Write-on', val: 'writeOn' as const }, { label: 'Stamp', val: 'stamp' as const }]} onChange={(v) => updateConfig('gpgpuMorphPathMode', v)} />
              {config.gpgpuMorphPathMode !== 'off' && (
                <>
                  <Toggle label="Subpaths （サブパス配分）" value={config.gpgpuMorphPathSubpathMode} options={[{ label: 'Proportional', val: 'proportional' as const }, { label: 'Even', val: 'even' as const }, { label: 'First', val: 'first' as const }]} onChange={(v) => updateConfig('gpgpuMorphPathSubpathMode', v)} />
                  {config.gpgpuMorphPathMode === 'stamp' && (
                    <>
                      <Toggle label="Stamp Shape （スタンプ形状）" value={config.gpgpuMorphStampShape} options={[{ label: 'Disc', val: 'disc' as const }, { label: 'Ring', val: 'ring' as const }, { label: 'Star', val: 'star' as const }, { label: 'Diamond', val: 'diamond' as const }, { label: 'OBJ', val: 'obj' as const }]} onChange={(v) => updateConfig('gpgpuMorphStampShape', v)} />
                      <Slider label="Stamp Spacing （間隔・パス割合）" value={config.gpgpuMorphStampSpacing} min={0.02} max={0.5} step={0.005} onChange={(v) => updateConfig('gpgpuMorphStampSpacing', v)} />
                      <Slider label="Stamp Size （大きさ）" value={config.gpgpuMorphStampSize} min={0.02} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphStampSize', v)} />
                      <Toggle label="Stamp Align （接線に整列）" value={config.gpgpuMorphStampAlign} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphStampAlign', v)} />
                      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                        パス上に形状を等間隔（弧長）でスタンプします。OBJ 形状は取り込んだ OBJ の点群をスタンプに使います（OBJ 未取り込み時は Disc で代替）。
                      </div>
                    </>
                  )}
                  {config.gpgpuMorphPathMode === 'writeOn' && (
                    <>
                      <Slider label="Write-On Start （開始・割合）" value={config.gpgpuMorphPathWriteOnStart} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphPathWriteOnStart', v)} />
                      <Slider label="Write-On End （終了・割合）" value={config.gpgpuMorphPathWriteOnEnd} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphPathWriteOnEnd', v)} />
                    </>
                  )}
                  {config.gpgpuMorphPathMode !== 'stamp' && (
                  <Slider label="Taper （テーパー）" value={config.gpgpuMorphPathTaper} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphPathTaper', v)} />
                  )}
                  {config.gpgpuMorphPathTaper > 0 && (
                    <Toggle label="Taper Shape （形状）" value={config.gpgpuMorphPathTaperShape} options={[{ label: 'Linear', val: 'linear' as const }, { label: 'Smooth', val: 'smooth' as const }, { label: 'Bell', val: 'bell' as const }]} onChange={(v) => updateConfig('gpgpuMorphPathTaperShape', v)} />
                  )}
                  <Slider label="Path Offset （パスの平行オフセット・Phase AM）" value={config.gpgpuMorphPathOffset} min={-0.5} max={0.5} step={0.005} onChange={(v) => updateConfig('gpgpuMorphPathOffset', v)} />
                  <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                    パス全体を法線方向へ平行移動します（正＝進行方向の左、閉パスでは外側）。全パスモード共通で、0 で従来同一です。
                  </div>
                  {(config.gpgpuMorphPathMode === 'along' || config.gpgpuMorphPathMode === 'writeOn') && (
                    <>
                      <Toggle label="Text on Path （パス上文字）" value={config.gpgpuMorphTextOnPathEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphTextOnPathEnabled', v)} />
                      {config.gpgpuMorphTextOnPathEnabled && (
                        <>
                          <Slider label="Text Delay （文字ごとの遅延）" value={config.gpgpuMorphTextOnPathDelay} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTextOnPathDelay', v)} />
                          <Slider label="Text Size （グリフの大きさ）" value={config.gpgpuMorphTextOnPathSize} min={0.25} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTextOnPathSize', v)} />
                          <Slider label="Glyph Scale Var （文字ごとの拡大ばらつき・Phase AM）" value={config.gpgpuMorphTextOnPathGlyphScale} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTextOnPathGlyphScale', v)} />
                          <Slider label="Glyph Rotate Var （文字ごとの回転ばらつき・度・Phase AM）" value={config.gpgpuMorphTextOnPathGlyphRotate} min={0} max={180} step={1} onChange={(v) => updateConfig('gpgpuMorphTextOnPathGlyphRotate', Math.round(v))} />
                          <Slider label="Glyph Fade Var （文字ごとのフェードばらつき・Phase AM）" value={config.gpgpuMorphTextOnPathGlyphFade} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTextOnPathGlyphFade', v)} />
                          <Toggle label="Vertical Text （縦書き・Phase 17）" value={config.gpgpuMorphTextOnPathVertical} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphTextOnPathVertical', v)} />
                          {config.gpgpuMorphTextOnPathVertical && (
                            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                              文字列を TextMap 縦書きと同じ段組み（Column Length・禁則・縦中横・ルビのトークン化を共有）で計画し、段（右→左）→段内（上→下）の読み順でパスに並べます。各字は縦軸をパスの接線に合わせ、字の上を進行方向の逆へ向けます。ルビは計画に含まれますが、パス上では親文字のセルだけを配置します。
                            </div>
                          )}
                          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                            文字単位の変形は文字 index の決定的ハッシュで引くため、同じ設定では常に同じ崩れ方になります。Fade は透明化ではなく密度（その文字の粒子の一部が通常のパス配置へ落ちる）で表します。全て 0 で従来同一です。
                          </div>
                          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                            レイヤー2 TextMap の文字列を1文字ずつパス上に並べます（文字の形に粒子を配置）。Delay は文字ごとの弧長スロットをずらし、Write-on の窓を動かすと文字が順に現れます。文字列は TextMap の Text で編集します。
                          </div>
                        </>
                      )}
                    </>
                  )}
                </>
              )}
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                Off では従来どおり輪郭点群から無作為に抽出します。Along は粒子をパスの弧長順に割り当て、Write-on は窓［Start, End］の範囲だけを描いた状態にします。Taper はパスの法線方向へ配置帯を広げます（最大幅 0.1 固定、窓の始点基準）。複製（Replicas）と組み合わせると、複製ごとにパスの連続区間が割り当てられます。
              </div>
            </>
          )}
          {config.gpgpuMorphTarget === 'obj' && (
            <MorphObjImportBlock config={config} updateConfig={updateConfig} />
          )}
          {config.gpgpuMorphTarget === 'terrain' && (
            <>
              <div className="mb-1 mt-1 text-[9px] uppercase tracking-widest opacity-60">Terrain （地形）</div>
              <Slider label="Amplitude （標高の振幅）" value={config.gpgpuMorphTerrainAmplitude} min={0} max={1.5} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainAmplitude', v)} />
              <Slider label="Frequency （周波数）" value={config.gpgpuMorphTerrainFrequency} min={0.4} max={4} step={0.1} onChange={(v) => updateConfig('gpgpuMorphTerrainFrequency', v)} />
              <Slider label="Octaves （オクターブ）" value={config.gpgpuMorphTerrainOctaves} min={1} max={6} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainOctaves', Math.round(v))} />
              <Slider label="Terrain Seed （地形シード）" value={config.gpgpuMorphTerrainSeed} min={0} max={999} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainSeed', Math.round(v))} />
              <Toggle label="Recipe （生成レシピ）" value={config.gpgpuMorphTerrainKind} options={[{ label: 'fBm', val: 'fbm' as const }, { label: 'Ridge （尾根）', val: 'ridge' as const }, { label: 'Terrace （段々）', val: 'terrace' as const }, { label: 'Cellular （細胞状）', val: 'cellular' as const }]} onChange={(v) => updateConfig('gpgpuMorphTerrainKind', v)} />
              {config.gpgpuMorphTerrainKind === 'terrace' && (
                <Slider label="Terrace Steps （段数）" value={config.gpgpuMorphTerrainTerraceSteps} min={2} max={32} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainTerraceSteps', Math.round(v))} />
              )}
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                シード付き高度場の表面に粒子を敷きます。同じ設定からは常に同じ地形になります。レシピ（Phase AI）は fBm（従来）／Ridge（尾根）／Terrace（段々）／Cellular（細胞状）で、メッシュ・派生マップ・地形コライダにも同じ形が使われます。高さで色を変えるには Kinetix Color Gradient の Driver を Height にしてください（谷→山頂でグラデーションが進みます）。
              </div>
              <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Terrain Erosion （地形侵食）</div>
              <Slider label="Water （水力侵食）" value={config.gpgpuMorphTerrainErosionWater} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionWater', v)} />
              <Slider label="Droplets （水滴量）" value={config.gpgpuMorphTerrainErosionDroplets} min={0} max={2} step={0.1} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionDroplets', v)} />
              <Slider label="Deposit （堆積率）" value={config.gpgpuMorphTerrainErosionDeposit} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionDeposit', v)} />
              <Slider label="Thermal （熱侵食）" value={config.gpgpuMorphTerrainErosionThermal} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionThermal', v)} />
              <Slider label="Talus （タラス角）" value={config.gpgpuMorphTerrainErosionTalus} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionTalus', v)} />
              <Slider label="Thermal Passes （緩和パス）" value={config.gpgpuMorphTerrainErosionThermalPasses} min={1} max={80} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionThermalPasses', Math.round(v))} />
              <Slider label="Erosion Seed （侵食シード）" value={config.gpgpuMorphTerrainErosionSeed} min={0} max={999} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionSeed', Math.round(v))} />
              <Toggle label="Erosion Mask （侵食マスク）" value={config.gpgpuMorphTerrainErosionMaskMode} options={[{ label: 'Off', val: 'off' as const }, { label: 'Height （高度）', val: 'height' as const }, { label: 'Slope （斜度）', val: 'slope' as const }, { label: 'Curvature （曲率）', val: 'curvature' as const }, { label: 'Image （画像）', val: 'image' as const }, { label: 'Drawn （手描き）', val: 'drawn' as const }]} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskMode', v)} />
              {config.gpgpuMorphTerrainErosionMaskMode !== 'off' && (
                <>
                  <Slider label="Mask Strength （マスクの深さ）" value={config.gpgpuMorphTerrainErosionMaskStrength} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskStrength', v)} />
                  <Slider label="Mask Low （帯の下限）" value={config.gpgpuMorphTerrainErosionMaskLow} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskLow', v)} />
                  <Slider label="Mask High （帯の上限）" value={config.gpgpuMorphTerrainErosionMaskHigh} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskHigh', v)} />
                  <Toggle label="Mask Invert （帯を反転）" value={config.gpgpuMorphTerrainErosionMaskInvert} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskInvert', v)} />
                  {config.gpgpuMorphTerrainErosionMaskMode === 'image' && (
                    <ErosionMaskImageBlock config={config} updateConfig={updateConfig} />
                  )}
                  {config.gpgpuMorphTerrainErosionMaskMode === 'drawn' && (
                    <ErosionMaskDrawBlock config={config} updateConfig={updateConfig} />
                  )}
                </>
              )}
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                生成済みの高度場をベイク時に彫り直す侵食シミュレーションです（Phase AP）。Water は水滴が谷を刻む水力侵食、Thermal はタラス角を超えた斜面が崩れる熱侵食で、どちらも 0 のときは従来の地形と完全に同一です。侵食後の地形はモーフ・メッシュ・派生マップ・コライダ・影で共有されます。トンネル表示のときは、水滴が継ぎ目を循環する形で侵食が適用されます。
              </div>
              <ErosionRebakeBlock config={config} />
              <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Terrain Scatter （地形散布）</div>
              <Toggle label="Scatter （散布文法）" value={config.gpgpuMorphScatterEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphScatterEnabled', v)} />
              {config.gpgpuMorphScatterEnabled && (
                <>
                  <Slider label="Density （密度）" value={config.gpgpuMorphScatterDensity} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterDensity', v)} />
                  <Slider label="Height Min （高度帯・下限）" value={config.gpgpuMorphScatterHeightMin} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterHeightMin', v)} />
                  <Slider label="Height Max （高度帯・上限）" value={config.gpgpuMorphScatterHeightMax} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterHeightMax', v)} />
                  <Slider label="Slope Max （斜度上限）" value={config.gpgpuMorphScatterSlopeMax} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterSlopeMax', v)} />
                  <Slider label="Align Normal （法線整列）" value={config.gpgpuMorphScatterAlignNormal} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterAlignNormal', v)} />
                  <Slider label="Species （種別ゾーン数）" value={config.gpgpuMorphScatterSpecies} min={1} max={4} step={1} onChange={(v) => updateConfig('gpgpuMorphScatterSpecies', Math.round(v))} />
                  {config.gpgpuMorphScatterSpecies >= 2 && (
                    <>
                      <Toggle label="Species 2 Geom （種別2の形状・Phase 16）" value={config.gpgpuGeomSpecies2Mode} options={[{ label: 'Follow', val: 'follow' as const }, { label: 'Point', val: 'point' as const }, { label: 'Cube', val: 'cube' as const }, { label: 'Tetra', val: 'tetra' as const }, { label: 'Octa', val: 'octa' as const }, { label: 'Icosa', val: 'icosa' as const }, { label: 'Torus', val: 'torus' as const }, { label: 'Cone', val: 'cone' as const }, { label: 'OBJ', val: 'obj' as const }]} onChange={(v) => updateConfig('gpgpuGeomSpecies2Mode', v)} />
                      {config.gpgpuGeomSpecies2Mode === 'obj' && (
                        <SpeciesObjSourceBlock label="Species 2 OBJ Source （種別2専用OBJ・第4段S1）" sourceKey="gpgpuGeomSpecies2ObjSource" config={config} updateConfig={updateConfig} />
                      )}
                      {config.gpgpuMorphScatterSpecies >= 3 && (
                        <>
                          <Toggle label="Species 3 Geom （種別3の形状・Phase 16）" value={config.gpgpuGeomSpecies3Mode} options={[{ label: 'Follow', val: 'follow' as const }, { label: 'Point', val: 'point' as const }, { label: 'Cube', val: 'cube' as const }, { label: 'Tetra', val: 'tetra' as const }, { label: 'Octa', val: 'octa' as const }, { label: 'Icosa', val: 'icosa' as const }, { label: 'Torus', val: 'torus' as const }, { label: 'Cone', val: 'cone' as const }, { label: 'OBJ', val: 'obj' as const }]} onChange={(v) => updateConfig('gpgpuGeomSpecies3Mode', v)} />
                          {config.gpgpuGeomSpecies3Mode === 'obj' && (
                            <SpeciesObjSourceBlock label="Species 3 OBJ Source （種別3専用OBJ・第4段S1）" sourceKey="gpgpuGeomSpecies3ObjSource" config={config} updateConfig={updateConfig} />
                          )}
                        </>
                      )}
                      {config.gpgpuMorphScatterSpecies >= 4 && (
                        <>
                          <Toggle label="Species 4 Geom （種別4の形状・Phase 16）" value={config.gpgpuGeomSpecies4Mode} options={[{ label: 'Follow', val: 'follow' as const }, { label: 'Point', val: 'point' as const }, { label: 'Cube', val: 'cube' as const }, { label: 'Tetra', val: 'tetra' as const }, { label: 'Octa', val: 'octa' as const }, { label: 'Icosa', val: 'icosa' as const }, { label: 'Torus', val: 'torus' as const }, { label: 'Cone', val: 'cone' as const }, { label: 'OBJ', val: 'obj' as const }]} onChange={(v) => updateConfig('gpgpuGeomSpecies4Mode', v)} />
                          {config.gpgpuGeomSpecies4Mode === 'obj' && (
                            <SpeciesObjSourceBlock label="Species 4 OBJ Source （種別4専用OBJ・第4段S1）" sourceKey="gpgpuGeomSpecies4ObjSource" config={config} updateConfig={updateConfig} />
                          )}
                        </>
                      )}
                      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                        種別ゾーンごとにジオメトリ形状を変えて描画を分割します（フォリッジ分割、Phase 16）。Follow は Geometry Mode に追従し、種別1は常に Geometry Mode です。Point を選んだ種別は立体を描きません（ポイント描画側で表示されます）。
                      </div>
                      <SpeciesSetBlock config={config} updateConfig={updateConfig} />
                    </>
                  )}
                  <Slider label="Scale Random （スケール無作為化）" value={config.gpgpuMorphScatterScaleRandom} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterScaleRandom', v)} />
                  <Slider label="Rotation Random （回転無作為化）" value={config.gpgpuMorphScatterRotRandom} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterRotRandom', v)} />
                  <Slider label="Bend （ベンド・下り方向への倒れ）" value={config.gpgpuMorphScatterBend} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphScatterBend', v)} />
                  <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                    候補点を最大5回抽選し、密度×高度帯×斜度の受理確率で残す散布文法です（Phase AI）。高度帯と斜度で生息域を作り、法線整列で表面の向きに沿わせ、種別は高度帯ゾーンとして放出キックの強さに効きます。全パラメータ既定（密度1・帯0..1・斜度1・整列0・種別1）のときは散布を有効にしても従来の配置と完全に同一です。仕上げ（Phase AX）: Scale/Rotation Random は粒子ごとに法線の大きさ・方位をばらつかせ、Bend は法線を斜面の下り方向へ倒します（点群の姿勢仕上げで、メッシュの曲げや種別ごとのメッシュ差し替えではありません）。全て 0 で従来同一です。
                  </div>
                  <PcgGraphEditorBlock config={config} updateConfig={updateConfig} />
                </>
              )}
            </>
          )}
          <>
            <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Form Deformation （フォーム専用変形: 配置変形）</div>
            <Slider label="Disperse Amount （拡散量）" value={config.gpgpuMorphDisperseAmount} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuMorphDisperseAmount', v)} />
            {config.gpgpuMorphDisperseAmount !== 0 && (
              <Toggle label="Disperse Direction （拡散方向）" value={config.gpgpuMorphDisperseDirection} options={[{ label: 'Radial', val: 'radial' as const }, { label: 'X', val: 'x' as const }, { label: 'Y', val: 'y' as const }, { label: 'Z', val: 'z' as const }]} onChange={(v) => updateConfig('gpgpuMorphDisperseDirection', v)} />
            )}
            <Slider label="Twist Amount （ねじり量）" value={config.gpgpuMorphTwistAmount} min={-4} max={4} step={0.1} onChange={(v) => updateConfig('gpgpuMorphTwistAmount', v)} />
            {config.gpgpuMorphTwistAmount !== 0 && (
              <Toggle label="Twist Axis （ねじり軸）" value={config.gpgpuMorphTwistAxis} options={[{ label: 'X', val: 'x' as const }, { label: 'Y', val: 'y' as const }, { label: 'Z', val: 'z' as const }]} onChange={(v) => updateConfig('gpgpuMorphTwistAxis', v)} />
            )}
            <Slider label="Fractal Amount （フラクタル変位量）" value={config.gpgpuMorphFractalAmount} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuMorphFractalAmount', v)} />
            {config.gpgpuMorphFractalAmount !== 0 && (
              <>
                <Slider label="Fractal Frequency （周波数）" value={config.gpgpuMorphFractalFrequency} min={0.2} max={8} step={0.1} onChange={(v) => updateConfig('gpgpuMorphFractalFrequency', v)} />
                <Slider label="Fractal Evolution （時間発展）" value={config.gpgpuMorphFractalEvolution} min={0} max={20} step={0.25} onChange={(v) => updateConfig('gpgpuMorphFractalEvolution', v)} />
              </>
            )}
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              モーフ配置そのものへの専用変形です（Flow／Vortex 等のモーションとは別系統）。全て 0 では従来と完全同一になります。
            </div>
          </>
          <>
            <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Fracture （Voronoi 破砕）</div>
            <Toggle label="Voronoi Fracture （ボロノイ破砕）" value={config.gpgpuMorphFractureEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphFractureEnabled', v)} />
            {config.gpgpuMorphFractureEnabled && (
              <>
                <Slider label="Cells （セル数）" value={config.gpgpuMorphFractureCells} min={2} max={64} step={1} onChange={(v) => updateConfig('gpgpuMorphFractureCells', Math.round(v))} />
                <Slider label="Seed （分割シード）" value={config.gpgpuMorphFractureSeed} min={0} max={9999} step={1} onChange={(v) => updateConfig('gpgpuMorphFractureSeed', Math.round(v))} />
                <Slider label="Gap （分離量）" value={config.gpgpuMorphFractureGap} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphFractureGap', v)} />
                <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                  ベイクした点群をシード付きボロノイセルで割り、破片ごとに引き離します。サイトは点群自身から抽選されるので形に沿って割れます。同じシードでは常に同じ分割になります。全モーフ目標（Text／Image／SVG／OBJ／地形ほか）に効きます。
                </div>
                <FragmentCollectionBlock config={config} updateConfig={updateConfig} />
              </>
            )}
          </>
          <>
            <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Surface Fibers （モーフ面ファイバー）</div>
            <Toggle label="Morph Fibers （面ファイバー）" value={config.gpgpuMorphFiberEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphFiberEnabled', v)} />
            {config.gpgpuMorphFiberEnabled && (
              <>
                <Toggle label="Fiber Source （生成方式）" value={config.gpgpuMorphFiberSource} options={[{ label: 'Parametric （パラメータ式）', val: 'parametric' as const }, { label: 'Guide （ガイド補間）', val: 'guide' as const }]} onChange={(v) => updateConfig('gpgpuMorphFiberSource', v)} />
                {config.gpgpuMorphFiberSource === 'guide' && (
                  <Slider label="Guide Radius （ガイド影響半径）" value={config.gpgpuMorphFiberGuideRadius} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuMorphFiberGuideRadius', v)} />
                )}
                <Slider label="Fiber Count （本数）" value={config.gpgpuMorphFiberCount} min={50} max={4000} step={10} onChange={(v) => updateConfig('gpgpuMorphFiberCount', Math.round(v))} />
                <Slider label="Fiber Length （長さ）" value={config.gpgpuMorphFiberLength} min={0.05} max={1.5} step={0.05} onChange={(v) => updateConfig('gpgpuMorphFiberLength', v)} />
                <Slider label="Fiber Curl （カール）" value={config.gpgpuMorphFiberCurl} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphFiberCurl', v)} />
                <Toggle label="Root Source （発生面）" value={config.gpgpuMorphFiberRootSource} options={[{ label: 'Morph 面', val: 'morph' }, { label: 'Emit 初期雲', val: 'emit' }, { label: 'Terrain 地形', val: 'terrain' }]} onChange={(v) => updateConfig('gpgpuMorphFiberRootSource', v)} />
                <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Grooming （グルーミング・Phase AL）</div>
                <Slider label="Groom Direction X" value={config.gpgpuMorphFiberGroomX} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphFiberGroomX', v)} />
                <Slider label="Groom Direction Y" value={config.gpgpuMorphFiberGroomY} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphFiberGroomY', v)} />
                <Slider label="Groom Direction Z" value={config.gpgpuMorphFiberGroomZ} min={-1} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphFiberGroomZ', v)} />
                <Slider label="Groom Align （整列）" value={config.gpgpuMorphFiberGroomAlign} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphFiberGroomAlign', v)} />
                <Toggle label="Groom Field （方向場）" value={config.gpgpuMorphFiberGroomField} options={[{ label: 'Uniform 一様', val: 'uniform' }, { label: 'Noise', val: 'noise' }, { label: 'Radial 放射', val: 'radial' }, { label: 'Swirl 渦', val: 'swirl' }, { label: 'Map マップ', val: 'map' }]} onChange={(v) => updateConfig('gpgpuMorphFiberGroomField', v)} />
                {config.gpgpuMorphFiberGroomField === 'noise' && (
                  <Slider label="Groom Field Scale （方向場の細かさ）" value={config.gpgpuMorphFiberGroomFieldScale} min={0.1} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuMorphFiberGroomFieldScale', v)} />
                )}
                {config.gpgpuMorphFiberGroomField === 'map' && (
                  <>
                    <div className="mb-1 mt-1 text-[9px] uppercase tracking-widest opacity-60">Groom Map Source （グルームマップの画像ソース）</div>
                    <input
                      type="text"
                      value={config.gpgpuMorphFiberGroomMap}
                      placeholder="（空 = マップ無し、従来の場のまま）"
                      onChange={(e) => updateConfig('gpgpuMorphFiberGroomMap', e.target.value)}
                      className="mb-2 w-full rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
                    />
                    <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                      色が方向（RGB を -1..1 のベクトルとして読む）、アルファが長さの倍率、輝度がカールの倍率です。読み方は UV ではなく根の雲への上面投影（画像の上が +Z）で、投影の外と色が零ベクトルの場所は従来の場に従います。読込が終わるまでは従来の場のままです。
                    </div>
                  </>
                )}
                <Slider label="Length Variation （長さ分布）" value={config.gpgpuMorphFiberLengthVar} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphFiberLengthVar', v)} />
                <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                  発生面の表面点から法線方向（OBJ は実法線、その他は放射方向）へ繊維を生やします。発生面は Morph 面のほか、初期雲（Emit）と地形（Terrain）も選べます（後2者は Morph 無効でも生えます）。描画のみの重ね表示で、シミュレーションには影響しません。根元の抽選は決定的です。グルーミングは成長方向を方向場へ寄せる編集文法で、方向場が一様で方向が零ベクトルか、整列 0 の間は従来の繊維と一致します。方向場（Noise／放射／渦）は根元の位置だけで決まり、抽選には影響しません。
                </div>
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
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            各粒子に割り当てた形状点群へバネ引力で集めます（Kinetix モーフの GPGPU 再実装）。Text はレイヤー2のテキスト設定、Image はレイヤー2に読み込んだ画像マップ、SVG は取り込んだ SVG の輪郭、OBJ は取り込んだ OBJ メッシュの表面、Terrain はシード付きフラクタル高度場の表面を使います。
          </div>
          <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Replicas （複製文法）</div>
          <Slider label="Replica Count" value={config.gpgpuMorphReplicaCount} min={1} max={8} step={1} onChange={(v) => updateConfig('gpgpuMorphReplicaCount', Math.round(v))} />
          {config.gpgpuMorphReplicaCount > 1 && (
            <>
              <Slider label="Spacing （間隔）" value={config.gpgpuMorphReplicaSpacing} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuMorphReplicaSpacing', v)} />
              <Toggle label="Axis （並べる軸）" value={config.gpgpuMorphReplicaAxis} options={[{ label: 'X', val: 'x' as const }, { label: 'Y', val: 'y' as const }, { label: 'Z', val: 'z' as const }]} onChange={(v) => updateConfig('gpgpuMorphReplicaAxis', v)} />
              <Slider label="Rotation Step （回転増分°）" value={config.gpgpuMorphReplicaRotation} min={-180} max={180} step={5} onChange={(v) => updateConfig('gpgpuMorphReplicaRotation', v)} />
              <Slider label="Scale Step （等比）" value={config.gpgpuMorphReplicaScaleStep} min={0.5} max={1.6} step={0.02} onChange={(v) => updateConfig('gpgpuMorphReplicaScaleStep', v)} />
              <Slider label="Phase Step （位相ずらし°）" value={config.gpgpuMorphReplicaPhaseStep} min={0} max={360} step={5} onChange={(v) => updateConfig('gpgpuMorphReplicaPhaseStep', v)} />
              <Slider label="Age Step （年齢位相・周期比）" value={config.gpgpuMorphReplicaAgeStep} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphReplicaAgeStep', v)} />
              <Toggle label="Independent Sim （独立シム）" value={config.gpgpuMorphReplicaIndependent} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphReplicaIndependent', v)} />
              {config.gpgpuMorphReplicaIndependent && (
                <Slider label="Divergence （分岐度）" value={config.gpgpuMorphReplicaDivergence} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMorphReplicaDivergence', v)} />
              )}
            </>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            形状点群を複製して、間隔・回転・拡縮を累積させた連鎖にします。総点数は増えず、複製へ割り当てます。Phase Step は複製ごとの公転位相をずらす時間オフセット（Echospace 的な「遅れて追う連鎖」）です。Count 1 のときは従来と完全に同一です。Independent Sim を On にすると、各複製が独立したシミュレーション状態を持ち、力の場も複製ごとに分岐します（WebGL 経路のみ）。
          </div>
        </>
      )}
    </div>

    {/* Terrain Mesh (Phase P, Mir-style polygon terrain) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Terrain Mesh （地形メッシュ）" value={config.gpgpuTerrainMeshEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuTerrainMeshEnabled', v)} />
      {config.gpgpuTerrainMeshEnabled && (
        <>
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Display （表示形態）</div>
          <Toggle label="Display" value={config.gpgpuTerrainMeshDisplay} options={[{ label: 'Shaded', val: 'shaded' as const }, { label: 'Wireframe', val: 'wireframe' as const }, { label: 'Points', val: 'points' as const }]} onChange={(v) => updateConfig('gpgpuTerrainMeshDisplay', v)} />
          <Toggle label="Tunnel （トンネル）" value={config.gpgpuTerrainMeshTunnel} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuTerrainMeshTunnel', v)} />
          {config.gpgpuTerrainMeshTunnel && (
            <Slider label="Tunnel Speed （前進速度）" value={config.gpgpuTunnelSpeed} min={0} max={60} step={1} onChange={(v) => updateConfig('gpgpuTunnelSpeed', v)} />
          )}
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Texture （表面テクスチャ）</div>
          <select
            value={config.gpgpuTerrainMeshTexture}
            onChange={(e) => updateConfig('gpgpuTerrainMeshTexture', e.target.value as typeof config.gpgpuTerrainMeshTexture)}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value="none">None (単色陰影)</option>
            <option value="gradient">Gradient (モノクロ+等高線)</option>
            <option value="grid">Grid (測量グリッド)</option>
            <option value="image">Image (地形専用画像／背景画像)</option>
          </select>
          {config.gpgpuTerrainMeshTexture === 'image' && (
            <TerrainTextureImageBlock config={config} updateConfig={updateConfig} />
          )}
          {config.gpgpuTerrainMeshTexture !== 'none' && (
            <>
              <Slider label="Texture Repeat （繰り返し）" value={config.gpgpuTerrainTextureRepeat} min={0.25} max={8} step={0.25} onChange={(v) => updateConfig('gpgpuTerrainTextureRepeat', v)} />
              <Slider label="Texture Offset X" value={config.gpgpuTerrainTextureOffsetX} min={-1} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuTerrainTextureOffsetX', v)} />
              <Slider label="Texture Offset Y" value={config.gpgpuTerrainTextureOffsetY} min={-1} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuTerrainTextureOffsetY', v)} />
            </>
          )}
          <Slider label="Scale （大きさ）" value={config.gpgpuTerrainMeshScale} min={0.25} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuTerrainMeshScale', v)} />
          <Slider label="Opacity （不透明度）" value={config.gpgpuTerrainMeshOpacity} min={0.05} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuTerrainMeshOpacity', v)} />
          <Slider label="Brightness （明るさ）" value={config.gpgpuTerrainMeshBrightness} min={0.1} max={2.5} step={0.05} onChange={(v) => updateConfig('gpgpuTerrainMeshBrightness', v)} />
          <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Terrain Field （高度場・モーフ地形と共有）</div>
          <Slider label="Amplitude （標高の振幅）" value={config.gpgpuMorphTerrainAmplitude} min={0} max={1.5} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainAmplitude', v)} />
          <Slider label="Frequency （周波数）" value={config.gpgpuMorphTerrainFrequency} min={0.4} max={4} step={0.1} onChange={(v) => updateConfig('gpgpuMorphTerrainFrequency', v)} />
          <Slider label="Octaves （オクターブ）" value={config.gpgpuMorphTerrainOctaves} min={1} max={6} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainOctaves', Math.round(v))} />
          <Slider label="Terrain Seed （地形シード）" value={config.gpgpuMorphTerrainSeed} min={0} max={999} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainSeed', Math.round(v))} />
          <Toggle label="Recipe （生成レシピ）" value={config.gpgpuMorphTerrainKind} options={[{ label: 'fBm', val: 'fbm' as const }, { label: 'Ridge （尾根）', val: 'ridge' as const }, { label: 'Terrace （段々）', val: 'terrace' as const }, { label: 'Cellular （細胞状）', val: 'cellular' as const }]} onChange={(v) => updateConfig('gpgpuMorphTerrainKind', v)} />
          {config.gpgpuMorphTerrainKind === 'terrace' && (
            <Slider label="Terrace Steps （段数）" value={config.gpgpuMorphTerrainTerraceSteps} min={2} max={32} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainTerraceSteps', Math.round(v))} />
          )}
          <div className="mb-1 mt-3 text-[9px] uppercase tracking-widest opacity-60">Terrain Erosion （地形侵食・モーフ地形と共有）</div>
          <Slider label="Water （水力侵食）" value={config.gpgpuMorphTerrainErosionWater} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionWater', v)} />
          <Slider label="Droplets （水滴量）" value={config.gpgpuMorphTerrainErosionDroplets} min={0} max={2} step={0.1} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionDroplets', v)} />
          <Slider label="Deposit （堆積率）" value={config.gpgpuMorphTerrainErosionDeposit} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionDeposit', v)} />
          <Slider label="Thermal （熱侵食）" value={config.gpgpuMorphTerrainErosionThermal} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionThermal', v)} />
          <Slider label="Talus （タラス角）" value={config.gpgpuMorphTerrainErosionTalus} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionTalus', v)} />
          <Slider label="Thermal Passes （緩和パス）" value={config.gpgpuMorphTerrainErosionThermalPasses} min={1} max={80} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionThermalPasses', Math.round(v))} />
          <Slider label="Erosion Seed （侵食シード）" value={config.gpgpuMorphTerrainErosionSeed} min={0} max={999} step={1} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionSeed', Math.round(v))} />
          <Toggle label="Erosion Mask （侵食マスク）" value={config.gpgpuMorphTerrainErosionMaskMode} options={[{ label: 'Off', val: 'off' as const }, { label: 'Height （高度）', val: 'height' as const }, { label: 'Slope （斜度）', val: 'slope' as const }, { label: 'Curvature （曲率）', val: 'curvature' as const }, { label: 'Image （画像）', val: 'image' as const }, { label: 'Drawn （手描き）', val: 'drawn' as const }]} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskMode', v)} />
          {config.gpgpuMorphTerrainErosionMaskMode !== 'off' && (
            <>
              <Slider label="Mask Strength （マスクの深さ）" value={config.gpgpuMorphTerrainErosionMaskStrength} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskStrength', v)} />
              <Slider label="Mask Low （帯の下限）" value={config.gpgpuMorphTerrainErosionMaskLow} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskLow', v)} />
              <Slider label="Mask High （帯の上限）" value={config.gpgpuMorphTerrainErosionMaskHigh} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskHigh', v)} />
              <Toggle label="Mask Invert （帯を反転）" value={config.gpgpuMorphTerrainErosionMaskInvert} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMorphTerrainErosionMaskInvert', v)} />
                  {config.gpgpuMorphTerrainErosionMaskMode === 'image' && (
                    <ErosionMaskImageBlock config={config} updateConfig={updateConfig} />
                  )}
                  {config.gpgpuMorphTerrainErosionMaskMode === 'drawn' && (
                    <ErosionMaskDrawBlock config={config} updateConfig={updateConfig} />
                  )}
            </>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            高度場で変位させたポリゴンメッシュに頂点法線の陰影を付けます（Oros 型）。高度場はモーフ地形（terrain目標）と共有するため、点地形とメッシュ地形は同じ地形になります。トンネルは円筒内面に巻いた形状で、高度場は継ぎ目なく周期化されます。テクスチャの Image は地形専用画像が優先され、未設定時は Terma 背景画像を流用します。Repeat / Offset は全テクスチャ種に効く UV 変換です。Tunnel Speed は地形の位相スクロールによる前進表現で、カメラ自体は動きません。速度 0 では従来の静止トンネルと完全に同一です。侵食（Phase AP）はベイク時に高度場を彫り直すシミュレーションで、Water／Thermal とも 0 では従来と完全に同一です。トンネル表示では、水滴が継ぎ目を循環する形で侵食が適用されます。
          </div>
          <TerrainDerivedMapsBlock config={config} updateConfig={updateConfig} />
        </>
      )}
    </div>

    {/* OBJ Mesh (Phase V, Mir-style mesh side of the OBJ import) */}
    <ObjMeshBlock config={config} updateConfig={updateConfig} />

    {/* Verlet Integration */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Verlet Integration" value={config.gpgpuVerletEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVerletEnabled', v)} />
    </div>

    {/* Vellum constraint solver (Phase AR) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Hypha Solver （拘束ソルバ）" value={config.gpgpuVellumEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVellumEnabled', v)} />
      {config.gpgpuVellumEnabled && (
        <>
          <Toggle
            label="Mode （初期形状）"
            value={config.gpgpuVellumMode}
            options={[{ label: 'Sheet （平面）', val: 'sheet' as const }, { label: 'Shell （球殻）', val: 'shell' as const }, { label: 'Strip （帯状）', val: 'strip' as const }]}
            onChange={(v) => updateConfig('gpgpuVellumMode', v)}
          />
          {config.gpgpuVellumMode === 'strip' && (
            <Slider label="Strip Rows （帯の行数）" value={config.gpgpuVellumStripRows} min={2} max={64} step={1} onChange={(v) => updateConfig('gpgpuVellumStripRows', Math.round(v))} />
          )}
          <Toggle
            label="Topology Source （位相の源）"
            value={config.gpgpuVellumTopologySource}
            options={[{ label: 'Grid （格子）', val: 'grid' as const }, { label: 'Mesh （任意メッシュ）', val: 'mesh' as const }]}
            onChange={(v) => updateConfig('gpgpuVellumTopologySource', v)}
          />
          <Toggle
            label="Pin （ピン留め）"
            value={config.gpgpuVellumPin}
            options={[{ label: 'None', val: 'none' as const }, { label: 'Top （上辺）', val: 'top' as const }, { label: 'Corners （四隅）', val: 'corners' as const }, { label: 'Top+Corners', val: 'topCorners' as const }]}
            onChange={(v) => updateConfig('gpgpuVellumPin', v)}
          />
          <Slider label="Stiffness （剛性・補正率）" value={config.gpgpuVellumStiffness} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuVellumStiffness', v)} />
          <Slider label="Bend （曲げ）" value={config.gpgpuVellumBend} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuVellumBend', v)} />
          <Slider label="Substeps （反復）" value={config.gpgpuVellumSubsteps} min={1} max={4} step={1} onChange={(v) => updateConfig('gpgpuVellumSubsteps', Math.round(v))} />
          <Slider label="Pressure （圧力）" value={config.gpgpuVellumPressure} min={-5} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuVellumPressure', v)} />
          <Slider label="Tear （破れ閾値）" value={config.gpgpuVellumTear} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuVellumTear', v)} />
          <Slider label="Damping （減衰）" value={config.gpgpuVellumDamping} min={0} max={0.5} step={0.01} onChange={(v) => updateConfig('gpgpuVellumDamping', v)} />
          <Slider label="Stitch （縫合・速度結合）" value={config.gpgpuVellumStitch} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuVellumStitch', v)} />
          <Slider label="Glue （接着・ベイク位置へ）" value={config.gpgpuVellumGlue} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuVellumGlue', v)} />
          <Slider label="Glue Break （接着の破断・変位）" value={config.gpgpuVellumGlueBreak} min={0} max={500} step={1} onChange={(v) => updateConfig('gpgpuVellumGlueBreak', v)} />
          <Slider label="Tear Gap （破れの分離・亀裂表示）" value={config.gpgpuVellumTearGap} min={0} max={5} step={0.05} onChange={(v) => updateConfig('gpgpuVellumTearGap', v)} />
          <Toggle label="Fracture Surface （破断面の生成）" value={config.gpgpuVellumFractureSurface} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVellumFractureSurface', v)} />
          <Toggle label="Self Collision （自己衝突）" value={config.gpgpuVellumSelfCollide} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVellumSelfCollide', v)} />
          <Slider label="Self Thickness （自己衝突の厚み）" value={config.gpgpuVellumSelfThickness} min={0} max={0.5} step={0.01} onChange={(v) => updateConfig('gpgpuVellumSelfThickness', v)} />
          <Toggle label="Tet Volume （体積要素の弾性・構成モデル）" value={config.gpgpuVellumTetEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVellumTetEnabled', v)} />
          {config.gpgpuVellumTetEnabled && (
            <>
              <Slider label="Tet Compliance （体積要素のコンプライアンス、0で剛体）" value={config.gpgpuVellumTetCompliance} min={0} max={0.01} step={0.0001} onChange={(v) => updateConfig('gpgpuVellumTetCompliance', v)} />
              <Slider label="Tet Relax （粘弾性の緩和時間・秒、0で純弾性）" value={config.gpgpuVellumTetRelaxSeconds} min={0} max={10} step={0.05} onChange={(v) => updateConfig('gpgpuVellumTetRelaxSeconds', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                粒子の塊を四面体（体積要素）に分け、各要素の体積を XPBD の拘束で保ちます。緩和時間を与えると、目標の体積が現在の体積へゆっくり寄る粘弾性の応答になります（拘束の層は実装済み、GPU のサブステップへの接続は後段）。
              </div>
            </>
          )}
          <Toggle
            label="Solver Mode （解法）"
            value={config.gpgpuVellumSolverMode}
            options={[{ label: 'Legacy （従来PBD）', val: 'legacy' as const }, { label: 'XPBD （完成形）', val: 'xpbd' as const }]}
            onChange={(v) => updateConfig('gpgpuVellumSolverMode', v)}
          />
          {config.gpgpuVellumSolverMode === 'xpbd' && (
            <>
              <Slider label="Compliance （XPBD・構造α）" value={config.gpgpuVellumCompliance} min={0} max={0.1} step={0.0005} onChange={(v) => updateConfig('gpgpuVellumCompliance', v)} />
              <Slider label="Bend Compliance （XPBD・曲げα）" value={config.gpgpuVellumBendCompliance} min={0} max={0.1} step={0.0005} onChange={(v) => updateConfig('gpgpuVellumBendCompliance', v)} />
              <Toggle label="Volume （体積保存・Shell専用）" value={config.gpgpuVellumVolumeEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuVellumVolumeEnabled', v)} />
              {config.gpgpuVellumVolumeEnabled && (
                <>
                  <Slider label="Volume Ratio （目標体積比）" value={config.gpgpuVellumVolumeRatio} min={0.5} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuVellumVolumeRatio', v)} />
                  <Slider label="Volume Compliance （体積α）" value={config.gpgpuVellumVolumeCompliance} min={0} max={0.1} step={0.0005} onChange={(v) => updateConfig('gpgpuVellumVolumeCompliance', v)} />
                </>
              )}
            </>
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            {config.gpgpuVellumSolverMode === 'xpbd'
              ? 'XPBD 完成形です（Δλ蓄積＋物理単位のコンプライアンス。Substeps はサブステップ数として解釈され、剛性は dt に依りません）。Compliance が 0 の間は Stiffness／Bend からの写像で初期化されます。有効にするとプール全体が格子状に再配置され（リセット＝再ベイク）、年齢リスポーン／キル条件／スポーンゲート／モーフ／レプリカ独立 sim／ポインタペイントは格子を守るため無効化されます。自己衝突は解きません。体積保存は Shell 専用で、有効時は Pressure（法線方向の力）は打ち消されます。'
              : 'PBD 系の距離拘束ソルバです（XPBD の厳密実装ではなく、剛性は補正率×反復の実効値）。有効にするとプール全体が格子状に再配置され（リセット＝再ベイク）、年齢リスポーン／キル条件／スポーンゲート／モーフ／レプリカ独立 sim／ポインタペイントは格子を守るため無効化されます。自己衝突は解きません。圧力は体積保存ではなく面法線方向の力です。'}
          </div>
        </>
      )}
    </div>

    {/* Unification framework (goals + solver profiles, stage 1) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">
        Unification （統一と拘束・ゴール {parseXpbdGoals(config.gpgpuXpbdGoals).length} 件）
      </div>
      <Toggle
        label="Solver Profile （系統プロファイル）"
        value={config.gpgpuSolverProfile}
        options={[
          { label: 'Legacy （従来）', val: '' as const },
          ...SOLVER_PROFILES.map((p) => ({ label: p.name, val: p.name as string })),
        ]}
        onChange={(v) => updateConfig('gpgpuSolverProfile', v)}
      />
      <div className="mt-2">
        <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">XPBD Goals （ゴールの定義・JSON）</div>
        <textarea
          value={config.gpgpuXpbdGoals}
          onChange={(event) => updateConfig('gpgpuXpbdGoals', event.target.value.slice(0, 100_000))}
          spellCheck={false}
          rows={3}
          className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
          placeholder='[{"id":"g1","kind":"distance","indices":[0,1],"target":10,"compliance":0}] のような JSON 配列（kind は distance / volume / angle / anchor）'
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
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        ゴールは XPBD の投影として評価される定義の層です（第1段）。プロファイルは系統の共通登録の選択で、空の間は従来の系統別実行と同一です。ライブへの供給配線は後続段で行います。
      </div>
    </div>

    {/* Rigid body solver (Phase AU) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Rigid Body Solver （剛体ソルバ）" value={config.gpgpuRigidEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidEnabled', v)} />
      {config.gpgpuRigidEnabled && (
        <>
          <Slider label="Restitution （反発）" value={config.gpgpuRigidRestitution} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuRigidRestitution', v)} />
          <Slider label="Friction （摩擦）" value={config.gpgpuRigidFriction} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuRigidFriction', v)} />
          <Toggle label="Glue （接着）" value={config.gpgpuRigidGlueEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidGlueEnabled', v)} />
          <Slider label="Glue Strength （破断閾値）" value={config.gpgpuRigidGlueStrength} min={0} max={200} step={1} onChange={(v) => updateConfig('gpgpuRigidGlueStrength', Math.round(v))} />
          <Toggle label="Start Sleeping （全スリープ開始）" value={config.gpgpuRigidStartSleeping} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidStartSleeping', v)} />
          <Toggle label="Floor Terrain （地形床）" value={config.gpgpuRigidFloorTerrain} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidFloorTerrain', v)} />
          <Toggle label="Floor Multi-Sample （床の複数サンプル）" value={config.gpgpuRigidFloorMultiSample} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidFloorMultiSample', v)} />
          <div className="mt-3">
            <div className="mb-1 text-[9px] uppercase tracking-widest opacity-60">Static Boxes （静的コライダ・箱）</div>
            <textarea
              value={config.gpgpuRigidStaticBoxes}
              onChange={(event) => updateConfig('gpgpuRigidStaticBoxes', event.target.value.slice(0, 20_000))}
              spellCheck={false}
              rows={3}
              className="w-full rounded border border-white/15 bg-black/40 p-2 font-mono text-[10px] leading-relaxed text-white/85 outline-none focus:border-white/40"
              placeholder='[{"c":[0,5,0],"h":[30,5,30]}] のような JSON 配列（c=中心, h=半寸法, e=オイラー角・度、最大16件。空なら無し）'
            />
          </div>
          <Toggle label="Cluster Colors （クラスタ色分け）" value={config.gpgpuRigidClusterColorEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidClusterColorEnabled', v)} />
          <Toggle label="Convex Collision （OBB形状衝突）" value={config.gpgpuRigidConvexEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidConvexEnabled', v)} />
          <Toggle label="Convex Inertia （OBB慣性）" value={config.gpgpuRigidConvexInertia} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidConvexInertia', v)} />
          <Toggle label="Field Force （フォース場連成）" value={config.gpgpuRigidForceEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidForceEnabled', v)} />
          {config.gpgpuRigidForceEnabled && (
            <Slider label="Force Scale （連成の強さ）" value={config.gpgpuRigidForceScale} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuRigidForceScale', v)} />
          )}
          {config.gpgpuRigidForceEnabled && (
            <Toggle label="Force Torque （トルク連成）" value={config.gpgpuRigidForceTorque} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidForceTorque', v)} />
          )}
          {config.gpgpuRigidForceEnabled && (
            <Slider label="Force Wake Threshold （力で起こす閾値）" value={config.gpgpuRigidForceWakeThreshold} min={0} max={500} step={5} onChange={(v) => updateConfig('gpgpuRigidForceWakeThreshold', v)} />
          )}
          <Toggle label="Free Particles （自由粒子の混在）" value={config.gpgpuRigidFreeEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidFreeEnabled', v)} />
          {config.gpgpuRigidFreeEnabled && (
            <Slider label="Free Fraction （自由粒子の割合）" value={config.gpgpuRigidFreeFraction} min={0} max={0.95} step={0.05} onChange={(v) => updateConfig('gpgpuRigidFreeFraction', v)} />
          )}
          <Toggle label="Joint Anchor （アンカー拘束）" value={config.gpgpuRigidJointAnchorEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuRigidJointAnchorEnabled', v)} />
          {config.gpgpuRigidJointAnchorEnabled && (
            <Slider label="Joint Angle Limit （角度制限・度）" value={config.gpgpuRigidJointAngleLimitDeg} min={0} max={180} step={1} onChange={(v) => updateConfig('gpgpuRigidJointAngleLimitDeg', Math.round(v))} />
          )}
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            破砕ベイクのセル（最大256体）を永続剛体として CPU で解くソルバです（質量・球近似の慣性・逐次インパルス接触・接着と破断・スリープ／活性化）。モーフ点群が前提で、破砕の Cells / Seed がそのまま体の分割になります。有効中は年齢リスポーン／キル条件／スポーンゲート／モーフ引力／レプリカ独立 sim は体を守るため無効化され、Hypha より優先されます。衝突形状は既定ではセルのバウンディング球近似（開始時の重なりは初期距離を下限として許容）で、Convex Collision ON ではセルの有向箱（OBB）同士で解きます。メッシュ衝突は解きません。床とバウンス球には衝突します。地形床 ON のときは、侵食ベイクの高度場がある場面でのみ床がその地形になります（無い場面では平面の床のまま。地形との衝突は体の中心直下の高さで解くため、大きな体は急斜面の脇で地形にめり込むことがあります）。
          </div>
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
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              Gyroid: ジャイロイド曲面（TPMS）の内側が固体になる迷路状コライダです（Kinetix の gyro）。Size が周期の大きさを決めます。
            </div>
          )}
          <Slider label="Size" value={config.gpgpuSdfSize} min={5} max={300} step={5} onChange={(v) => updateConfig('gpgpuSdfSize', v)} />
          <Slider label="Bounce" value={config.gpgpuSdfBounce} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuSdfBounce', v)} />
          <Slider label="Center X" value={config.gpgpuSdfX} min={-300} max={300} step={5} onChange={(v) => updateConfig('gpgpuSdfX', v)} />
          <Slider label="Center Y" value={config.gpgpuSdfY} min={-300} max={300} step={5} onChange={(v) => updateConfig('gpgpuSdfY', v)} />
          <Slider label="Center Z" value={config.gpgpuSdfZ} min={-300} max={300} step={5} onChange={(v) => updateConfig('gpgpuSdfZ', v)} />
        </>
      )}
    </div>

    {/* Floor Bounce (B3) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Floor Bounce (床)" value={config.gpgpuFloorEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFloorEnabled', v)} />
      {config.gpgpuFloorEnabled && (
        <>
          <Slider label="Floor Y" value={config.gpgpuFloorY} min={-400} max={100} step={5} onChange={(v) => updateConfig('gpgpuFloorY', v)} />
          <Slider label="Restitution (反発)" value={config.gpgpuFloorBounce} min={0} max={1} step={0.02} onChange={(v) => updateConfig('gpgpuFloorBounce', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            GPGPU 粒子が水平な床で跳ね返ります（Kinetix floorBounce）。球境界だけだった GPGPU に床が増えます。
          </div>
        </>
      )}
    </div>

    {/* Terrain Collider (Phase AI) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Terrain Collider （地形コライダ）" value={config.gpgpuTerrainColliderEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuTerrainColliderEnabled', v)} />
      {config.gpgpuTerrainColliderEnabled && (
        <>
          <Slider label="Bounce （反発）" value={config.gpgpuTerrainColliderBounce} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuTerrainColliderBounce', v)} />
          <Slider label="Friction （摩擦）" value={config.gpgpuTerrainColliderFriction} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuTerrainColliderFriction', v)} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            粒子が高度場の表面で跳ね、摩擦で斜面に静止します（Phase AI）。地形メッシュが有効で平面モード（トンネルでない）のときだけ効きます。反発 0・摩擦 1 で表面に貼り付くように止まります。地形生成レシピの形そのものと衝突します。
          </div>
        </>
      )}
    </div>

    {/* Mesh SDF Collider (Phase BY) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Mesh SDF Collider （メッシュSDFコライダ）" value={config.gpgpuMeshSdfEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMeshSdfEnabled', v)} />
      {config.gpgpuMeshSdfEnabled && (
        <>
          <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">Bake Resolution （焼き解像度）</div>
          <select
            value={config.gpgpuMeshSdfResolution}
            onChange={(e) => updateConfig('gpgpuMeshSdfResolution', Number(e.target.value))}
            className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
          >
            <option value={32}>32³ （最速・粗い）</option>
            <option value={48}>48³</option>
            <option value={64}>64³ （標準）</option>
            <option value={96}>96³</option>
            <option value={128}>128³ （精密・焼き時間長）</option>
          </select>
          <Slider label="Bounce （反発）" value={config.gpgpuMeshSdfBounce} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMeshSdfBounce', v)} />
          <Slider label="Friction （摩擦）" value={config.gpgpuMeshSdfFriction} min={0} max={1} step={0.05} onChange={(v) => updateConfig('gpgpuMeshSdfFriction', v)} />
          <MeshSdfBakeStatusLine config={config} />
          <div className="mt-1 text-[9px] leading-relaxed text-white/40">
            取り込み済み OBJ を符号付き距離場に焼き、任意の閉メッシュを障害物にします（Phase BY）。配置はモーフ配置（原点・モーフスケール）に従い、ObjMesh 表示の位置オフセットには追随しません。解析 SDF と同時使用でき、解析側が先に効きます。
          </div>
          <div className="mt-3 border-t border-white/10 pt-3">
            <Toggle label="Multi Bodies （複数体・最大4）" value={config.gpgpuMeshSdfMultiEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMeshSdfMultiEnabled', v)} />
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
                <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                  体1は上の単体メッシュSDFそのもの、体2〜4は個別の OBJ・中心・スケールで置けます。全身体を同じ解像度で焼いて1枚のアトラスにし、粒子は最も深い1体とだけ衝突します。ベイク中はメッシュコライダ全体が無効です。
                </div>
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

import React from 'react';

import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';

import { Slider, Toggle } from './controlPanelParts';
import { AgeCurveBlock, MapSourceBlock, MaskSourceBlock } from './controlPanelGlobalDisplayGpgpuForcesMapBlocks';
import { flattenFreeCurvePoints, normalizeFreeCurvePoints } from '../lib/freeCurve';
import {
  AGE_CURVE_TARGET_KEYS,
  AGE_CURVE_TARGETS,
  ageCurveToFreeCurvePoints,
} from '../lib/gpgpuAgeFreeCurves';
import {
  AGE_CURVE_WINDOW_NAME,
  ageCurveWindowFeatures,
  buildAgeCurveWindowSlice,
  buildAgeCurveWindowUrl,
  createAgeCurveWindowSessionId,
  isAgeCurveWindowClientMessage,
  pickAgeCurveWindowPatch,
  type AgeCurveWindowHostMessage,
} from '../lib/ageCurveWindow';
import { AgeCurveSparkline } from './AgeCurveWindow';
import { CustomForceBlock, SimpleLfoBlock } from './controlPanelGlobalDisplayGpgpuForcesCustom';
import { FieldGenRow } from './controlPanelFieldGenRow';
import { OceanRow } from './controlPanelOceanRow';
import { ParticleVertexGlslBlock } from './controlPanelGlobalDisplayParticleVertexCustom';
import { ParticleFragmentGlslBlock } from './controlPanelGlobalDisplayParticleFragmentCustom';
import { VolumeFogGlslBlock } from './controlPanelGlobalDisplayVolumeFogCustom';
import { GeomCustomFragmentGlslBlock, GeomCustomVertexGlslBlock } from './controlPanelGlobalDisplayGpgpuGeomCustom';
import { GlslSharedSnippetsBlock } from './controlPanelGlobalDisplayGlslSharedSnippets';
import { ScriptBakeBlock } from './controlPanelGlobalDisplayGpgpuScriptBake';

/** Age free curve (Grammar 2.0 stage 2, B4): one target's
 *  free-mode switch. While the free mode is on, the target's
 *  evaluation source is its free control-point asset
 *  instead of its 5 points. The editing surface itself
 *  lives in the Age Curves window (lifetime curve editor
 *  unit); this block is the summary form. Rendered only
 *  while the target itself is enabled. */
const AgeFreeCurveBlock: React.FC<{
  freeEnabled: boolean;
  freePoints: number[];
  points5: number[];
  onFreeToggle: (v: boolean) => void;
}> = ({ freeEnabled, freePoints, points5, onFreeToggle }) => {
  // Summary only (lifetime curve editor unit): the editing
  // surface moved to the Age Curves window; the panel shows
  // the effective curve's shape and the free point count.
  const effective = freeEnabled
    ? normalizeFreeCurvePoints(freePoints)
    : normalizeFreeCurvePoints(ageCurveToFreeCurvePoints(points5));
  return (
    <div className="mb-3 ml-3 border-l border-white/10 pl-3">
      <Toggle label="Free Curve（自由制御点で置き換え）" value={freeEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={onFreeToggle} />
      <div className="mt-1 flex items-center gap-3">
        <AgeCurveSparkline flatPoints={flattenFreeCurvePoints(effective)} />
        <div className="text-[9px] leading-relaxed text-white/40">
          {freeEnabled
            ? `自由曲線（制御点 ${effective.length} 点）が有効です。編集は上の「別ウィンドウで編集」から。`
            : '5点カーブが有効です。自由曲線の編集は上の「別ウィンドウで編集」から。'}
        </div>
      </div>
    </div>
  );
};

/**
 * The Age Curves window host (lifetime curve editor unit):
 * owns the bridge to the editor popup. The host stays the
 * single source of truth — patches are picked down to the
 * ten writable free-curve keys and applied through
 * updateConfig; external changes echo back to the window.
 */
const AgeCurveWindowHost: React.FC<GlobalDisplayEffectsSharedProps> = ({ config, updateConfig }) => {
  const slice = buildAgeCurveWindowSlice(config as unknown as Record<string, unknown>);
  const [windowOpen, setWindowOpen] = React.useState(false);
  const [status, setStatus] = React.useState('');
  const windowRef = React.useRef<Window | null>(null);
  const sessionRef = React.useRef<string | null>(null);
  const openRef = React.useRef(false);
  const sliceRef = React.useRef(slice);
  sliceRef.current = slice;
  const configRef = React.useRef(config);
  configRef.current = config;
  const lastEchoedRef = React.useRef<string | null>(null);

  const postToWindow = React.useCallback((message: AgeCurveWindowHostMessage) => {
    const target = windowRef.current;
    if (!target || target.closed || typeof window === 'undefined') return;
    target.postMessage(message, window.location.origin);
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isAgeCurveWindowClientMessage(event.data)) return;
      if (event.data.sessionId !== sessionRef.current) return;
      if (event.data.type === 'age-curve-window-ready') {
        lastEchoedRef.current = JSON.stringify(sliceRef.current);
        postToWindow({
          type: 'age-curve-window-connect',
          sessionId: event.data.sessionId,
          slice: buildAgeCurveWindowSlice(configRef.current as unknown as Record<string, unknown>),
        });
      } else if (event.data.type === 'age-curve-window-patch') {
        const patch = pickAgeCurveWindowPatch(event.data.patch);
        for (const target of AGE_CURVE_TARGETS) {
          const entry = patch[target];
          if (!entry) continue;
          const keys = AGE_CURVE_TARGET_KEYS[target];
          if (entry.freeEnabled !== undefined) updateConfig(keys.freeEnabled, entry.freeEnabled);
          if (entry.freePoints !== undefined) updateConfig(keys.freePoints, entry.freePoints);
        }
      } else if (event.data.type === 'age-curve-window-closed') {
        openRef.current = false;
        setWindowOpen(false);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [postToWindow, updateConfig]);

  const sliceJson = JSON.stringify(slice);
  React.useEffect(() => {
    if (!windowOpen) return;
    if (lastEchoedRef.current === sliceJson) return;
    lastEchoedRef.current = sliceJson;
    if (!sessionRef.current) return;
    postToWindow({
      type: 'age-curve-window-slice',
      sessionId: sessionRef.current,
      slice: buildAgeCurveWindowSlice(configRef.current as unknown as Record<string, unknown>),
    });
  }, [windowOpen, sliceJson, postToWindow]);

  React.useEffect(() => {
    if (!windowOpen) return;
    const timer = window.setInterval(() => {
      if (windowRef.current?.closed) {
        openRef.current = false;
        setWindowOpen(false);
      }
    }, 600);
    return () => window.clearInterval(timer);
  }, [windowOpen]);

  const openWindow = () => {
    if (typeof window === 'undefined') return;
    const existing = windowRef.current;
    if (existing && !existing.closed) {
      existing.focus();
      return;
    }
    const sessionId = sessionRef.current ?? createAgeCurveWindowSessionId();
    sessionRef.current = sessionId;
    const popup = window.open(
      buildAgeCurveWindowUrl(window.location.href, sessionId),
      AGE_CURVE_WINDOW_NAME,
      ageCurveWindowFeatures(),
    );
    if (!popup) {
      setStatus('ポップアップがブロックされました。ブラウザのアドレスバー付近でこのサイトのポップアップを許可してから、もう一度押してください。');
      return;
    }
    windowRef.current = popup;
    lastEchoedRef.current = null;
    openRef.current = true;
    setWindowOpen(true);
    setStatus('');
    popup.focus();
  };

  return (
    <div className="mb-2 flex flex-wrap items-center gap-2">
      <button
        onClick={openWindow}
        className="rounded-full border border-white/25 px-3 py-1.5 text-[9px] font-bold uppercase tracking-widest text-white/75 hover:bg-white/10"
      >
        {windowOpen ? '寿命カーブの窓（開いています）' : '寿命カーブを別ウィンドウで編集'}
      </button>
      {status && <span className="text-[9px] text-amber-200/80">{status}</span>}
    </div>
  );
};

export const GlobalDisplayGpgpuForcesMapsSection: React.FC<GlobalDisplayEffectsSharedProps> = ({
  config,
  updateConfig,
}) => (
  <>
    {/* Age Curves (Phase U): fixed-position 5-point curves over the
        normalised age. Each curve multiplies the legacy age path, so
        a flat curve changes nothing. */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-white/70">Age Curves（年齢カーブ・5点）</div>
      <AgeCurveWindowHost config={config} updateConfig={updateConfig} />
      <AgeCurveBlock
        title="Size Curve（サイズ）"
        enabled={config.gpgpuAgeCurveSizeEnabled}
        points={config.gpgpuAgeCurveSizePoints}
        onToggle={(v) => updateConfig('gpgpuAgeCurveSizeEnabled', v)}
        onPoints={(v) => updateConfig('gpgpuAgeCurveSizePoints', v)}
      />
      {config.gpgpuAgeCurveSizeEnabled && (
        <AgeFreeCurveBlock
          freeEnabled={config.gpgpuAgeCurveSizeFreeEnabled}
          freePoints={config.gpgpuAgeCurveSizeFreePoints}
          points5={config.gpgpuAgeCurveSizePoints}
          onFreeToggle={(v) => updateConfig('gpgpuAgeCurveSizeFreeEnabled', v)}
        />
      )}
      <AgeCurveBlock
        title="Opacity Curve（不透明度）"
        enabled={config.gpgpuAgeCurveOpacityEnabled}
        points={config.gpgpuAgeCurveOpacityPoints}
        onToggle={(v) => updateConfig('gpgpuAgeCurveOpacityEnabled', v)}
        onPoints={(v) => updateConfig('gpgpuAgeCurveOpacityPoints', v)}
      />
      {config.gpgpuAgeCurveOpacityEnabled && (
        <AgeFreeCurveBlock
          freeEnabled={config.gpgpuAgeCurveOpacityFreeEnabled}
          freePoints={config.gpgpuAgeCurveOpacityFreePoints}
          points5={config.gpgpuAgeCurveOpacityPoints}
          onFreeToggle={(v) => updateConfig('gpgpuAgeCurveOpacityFreeEnabled', v)}
        />
      )}
      <AgeCurveBlock
        title="Velocity Curve（速度）"
        enabled={config.gpgpuAgeCurveVelocityEnabled}
        points={config.gpgpuAgeCurveVelocityPoints}
        onToggle={(v) => updateConfig('gpgpuAgeCurveVelocityEnabled', v)}
        onPoints={(v) => updateConfig('gpgpuAgeCurveVelocityPoints', v)}
      />
      {config.gpgpuAgeCurveVelocityEnabled && (
        <AgeFreeCurveBlock
          freeEnabled={config.gpgpuAgeCurveVelocityFreeEnabled}
          freePoints={config.gpgpuAgeCurveVelocityFreePoints}
          points5={config.gpgpuAgeCurveVelocityPoints}
          onFreeToggle={(v) => updateConfig('gpgpuAgeCurveVelocityFreeEnabled', v)}
        />
      )}
      <AgeCurveBlock
        title="Force Curve（フォース）"
        enabled={config.gpgpuAgeCurveForceEnabled}
        points={config.gpgpuAgeCurveForcePoints}
        onToggle={(v) => updateConfig('gpgpuAgeCurveForceEnabled', v)}
        onPoints={(v) => updateConfig('gpgpuAgeCurveForcePoints', v)}
      />
      {config.gpgpuAgeCurveForceEnabled && (
        <AgeFreeCurveBlock
          freeEnabled={config.gpgpuAgeCurveForceFreeEnabled}
          freePoints={config.gpgpuAgeCurveForceFreePoints}
          points5={config.gpgpuAgeCurveForcePoints}
          onFreeToggle={(v) => updateConfig('gpgpuAgeCurveForceFreeEnabled', v)}
        />
      )}
      <AgeCurveBlock
        title="Rotation Curve（回転・ジオメトリ自転）"
        enabled={config.gpgpuAgeCurveRotationEnabled}
        points={config.gpgpuAgeCurveRotationPoints}
        onToggle={(v) => updateConfig('gpgpuAgeCurveRotationEnabled', v)}
        onPoints={(v) => updateConfig('gpgpuAgeCurveRotationPoints', v)}
      />
      {config.gpgpuAgeCurveRotationEnabled && (
        <AgeFreeCurveBlock
          freeEnabled={config.gpgpuAgeCurveRotationFreeEnabled}
          freePoints={config.gpgpuAgeCurveRotationFreePoints}
          points5={config.gpgpuAgeCurveRotationPoints}
          onFreeToggle={(v) => updateConfig('gpgpuAgeCurveRotationFreeEnabled', v)}
        />
      )}
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        年齢比 t = 0 / 0.25 / 0.5 / 0.75 / 1 の5点に倍率を持ち、間を線形補間します。カーブは従来の年齢系（Size over Lifetime、フェードイン／アウト）やシミュレーション（速度・内蔵フォース・ジオメトリ自転の速さ）に乗算されるため、全点 1.0 のままでは見た目は変わりません。フォースは重力〜モーフの内蔵フォースが対象で、衝突・マウス・流体・カスタムフォースには掛かりません。各カーブの Free Curve を On にすると、その対象の倍率は5点ではなく自由制御点カーブ（位置も自由、最大8点）で決まります。
      </div>
    </div>

    {/* Layer Maps (Phase U): the gradient image modulates size /
        opacity per property, sampled by particle position.
        Phase X: each property can carry its own image (unset =
        the common gradient image), displacement joins the set,
        and a raster mask section follows below. */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-white/70">Layer Maps（画像マップ）</div>
      <Slider label="Map Size Amount" value={config.gpgpuMapSizeAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMapSizeAmount', v)} />
      <Slider label="Map Opacity Amount" value={config.gpgpuMapOpacityAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMapOpacityAmount', v)} />
      <Slider label="Map Displace Amount" value={config.gpgpuMapDisplaceAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMapDisplaceAmount', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {config.gpgpuGradImageSource
          ? '共通マップは Color Gradient の Image ドライバと同じ画像（設定済み）を使います。粒子は自分の位置（XY 平面、バウンス範囲全体）で画像の輝度を引き、Amount 1 で輝度がそのまま倍率になります。変位は輝度で配置点を半径方向にずらします。'
          : '共通画像が未設定のため、専用画像を設定したプロパティ以外は Amount を上げても変調は効きません。Color Gradient の Driver を Image にして画像を設定すると、その画像が共通マップとして使われます。'}
      </div>
      <MapSourceBlock
        title="Size Map（サイズ専用）"
        source={config.gpgpuMapSizeSource}
        onSource={(v) => updateConfig('gpgpuMapSizeSource', v)}
        config={config}
        updateConfig={updateConfig}
      />
      <MapSourceBlock
        title="Opacity Map（不透明度専用）"
        source={config.gpgpuMapOpacitySource}
        onSource={(v) => updateConfig('gpgpuMapOpacitySource', v)}
        config={config}
        updateConfig={updateConfig}
      />
      <MapSourceBlock
        title="Color Map（色専用）"
        source={config.gpgpuMapColorSource}
        onSource={(v) => updateConfig('gpgpuMapColorSource', v)}
        config={config}
        updateConfig={updateConfig}
      />
      <MapSourceBlock
        title="Displace Map（変位専用）"
        source={config.gpgpuMapDisplaceSource}
        onSource={(v) => updateConfig('gpgpuMapDisplaceSource', v)}
        config={config}
        updateConfig={updateConfig}
      />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        専用画像が未設定のプロパティは共通マップにフォールバックします。Color Map を設定すると、Image ドライバの入力はその画像になります（色は輝度ドライバとして消費されます）。
      </div>
    </div>

    {/* Noise Field Map (Phase AY): the scalar noise field (the
        same vnoise the curl force is built from) as a map source.
        The field value at the particle's own position drives
        size / displacement here, and colour through the Noise
        gradient driver. Evolve moves the field through time on
        the render clock — no rebake, no snapshot. Amounts 0 keep
        every consumer off. */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-white/70">Noise Field Map（ノイズ場マップ）</div>
      <Slider label="Noise Scale" value={config.gpgpuNoiseMapScale} min={0.001} max={0.1} step={0.001} onChange={(v) => updateConfig('gpgpuNoiseMapScale', v)} />
      <Toggle
        label="Noise Kind"
        value={config.gpgpuNoiseMapKind}
        options={[{ label: 'Perlin', val: 'perlin' }, { label: 'Ridge', val: 'ridge' }, { label: 'Turbulence', val: 'turbulence' }]}
        onChange={(v) => updateConfig('gpgpuNoiseMapKind', v)}
      />
      <Slider label="Noise Octaves" value={config.gpgpuNoiseMapOctaves} min={1} max={5} step={1} onChange={(v) => updateConfig('gpgpuNoiseMapOctaves', Math.round(v))} />
      <Slider label="Noise Evolve" value={config.gpgpuNoiseMapEvolve} min={0} max={4} step={0.01} onChange={(v) => updateConfig('gpgpuNoiseMapEvolve', v)} />
      <Slider label="Noise Supply Time （供給断面の時刻）" value={config.gpgpuNoiseFieldSupplyTime} min={0} max={120} step={0.5} onChange={(v) => updateConfig('gpgpuNoiseFieldSupplyTime', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        レイヤーマップやモーフへ供給されるノイズ場の断面を、場が発展した時刻の姿で切り取ります（Evolve が 0 のときは時刻を変えても断面は変わりません）。0 が従来の断面です。毎フレームの再生成はしません。
      </div>
      <Slider label="Noise Size Amount" value={config.gpgpuNoiseMapSizeAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuNoiseMapSizeAmount', v)} />
      <Slider label="Noise Displace Amount" value={config.gpgpuNoiseMapDisplaceAmount} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuNoiseMapDisplaceAmount', v)} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        画像ではなく空間ノイズ場そのものをマップ源にします。粒子は自分の位置の場の値（0〜1）を引き、サイズ倍率・半径方向の変位に使います。色は Color Gradient の Driver を Noise Field にすると同じ場で決まります。Kind は場の読み方（Perlin＝通常／Ridge＝尾根／Turbulence＝乱流）、Octaves は細部の重ね数（fBm）で、Perlin＋1 では従来の場そのものです。Evolve は場の時間発展で、0 では静止した場、上げるほど色・大きさ・変位がゆっくり流れます（決定レンダーでも同じ時刻で同じ場になります）。変位は画像変位（上の Map Displace）が有効な間はそちらが優先されます。同じ場は内部供給「ノイズ場（静的スライス）」としてマスクや各 Map の源にも選べます（そちらは Scale／Kind／Octaves で決まる静止した断面で、Evolve は効きません）。
      </div>
      {/* Field generation (field-generation unit): a
          definition of how the field is generated (one
          generator + a transform chain). While it stands,
          the sampling mouths above read the generated field
          instead of the stock one. */}
      <div className="mt-3 border-t border-white/5 pt-3">
        <FieldGenRow config={config} updateConfig={updateConfig} />
      </div>
      {/* Ocean generator (ocean unit): the sea-surface
          field as one kind of field, beside field gen. */}
      <div className="mt-3 border-t border-white/5 pt-3">
        <OceanRow config={config} updateConfig={updateConfig} />
      </div>
    </div>

    {/* Raster Mask (Phase X): a luminance image that clips or
        shapes placement — baked into the morph targets and the
        layer media placement, and enforced live by the draw
        shader's fragment clip. */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-white/70">Raster Mask（ラスタマスク）</div>
      <Toggle
        label="Mask Mode"
        value={config.gpgpuMaskMode}
        options={[{ label: 'Off', val: 'off' }, { label: 'Clip', val: 'clip' }, { label: 'Shape', val: 'shape' }]}
        onChange={(v) => updateConfig('gpgpuMaskMode', v)}
      />
      {config.gpgpuMaskMode !== 'off' && (
        <>
          <Slider label="Mask Threshold" value={config.gpgpuMaskThreshold} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuMaskThreshold', v)} />
          <Toggle label="Mask Invert" value={config.gpgpuMaskInvert} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMaskInvert', v)} />
        </>
      )}
      <MaskSourceBlock config={config} updateConfig={updateConfig} />
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        clip は閾値未満の領域を間引き（ベイク時はマスク内へ再配置、描画時はフラグメントを破棄）、shape は輝度を確率としてマスク形状そのものから配置をサンプリングします。モーフ目標の配置とレイヤーのメディア配置の両方に同じ意味で効きます。
      </div>
    </div>

    {/* Mouse Force */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Mouse Force" value={config.gpgpuMouseEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMouseEnabled', v)} />
      {config.gpgpuMouseEnabled && (
        <>
          <Toggle
            label="Mode"
            value={config.gpgpuMouseMode}
            options={[{ label: 'Attract', val: 'attract' }, { label: 'Repel', val: 'repel' }, { label: 'Swirl', val: 'swirl' }, { label: 'Paint', val: 'paint' }]}
            onChange={(v) => updateConfig('gpgpuMouseMode', v)}
          />
          <Slider label="Strength" value={config.gpgpuMouseStrength} min={0} max={10} step={0.1} onChange={(v) => updateConfig('gpgpuMouseStrength', v)} />
          <Slider label="Radius" value={config.gpgpuMouseRadius} min={10} max={500} step={10} onChange={(v) => updateConfig('gpgpuMouseRadius', v)} />
          {config.gpgpuMouseMode === 'paint' && (
            <>
              <Slider label="Paint Rate (描く量)" value={config.gpgpuMousePaintRate} min={0.05} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuMousePaintRate', v)} />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                Paint: ポインタ位置から粒子が湧き出します（Kinetix の pointer paint）。プールの一部が毎ティック、ブラシ位置へ再放出されます。Strength が初速、Radius がブラシの広がりです。
              </div>
            </>
          )}
          <Toggle label="Multi-Touch (同時干渉)" value={config.gpgpuMouseMultiTouch} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuMouseMultiTouch', v)} />
          {config.gpgpuMouseMultiTouch && (
            <div className="mt-1 text-[9px] leading-relaxed text-white/40">
              最大4つのポインタ（タッチ／ペン／マウス）が同時に干渉します。強さ・半径・モードは全ポインタ共通で、2本指のカメラ操作中も干渉は入ります。WebGPU 経路は未対応のため、この設定では WebGL へ誘導されます。レイヤー2／3のポインタは従来どおり単一です。
            </div>
          )}
        </>
      )}
    </div>

    {/* Sort-based Transparency (GPU Bitonic Sort) */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Depth Sort (Alpha)" value={config.gpgpuSortEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuSortEnabled', v)} />
      {config.gpgpuSortEnabled && (
        <div className="mt-1 text-[9px] text-white/40">GPU bitonic sort — far particles drawn first. Switches to Normal blending.</div>
      )}
    </div>

    {/* Fluid Advection */}
    <div className="mt-4 border-t border-white/10 pt-4">
      <Toggle label="Fluid Advection" value={config.gpgpuFluidEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFluidEnabled', v)} />
      {config.gpgpuFluidEnabled && (
        <>
          <Slider label="Influence" value={config.gpgpuFluidInfluence} min={0} max={3} step={0.05} onChange={(v) => updateConfig('gpgpuFluidInfluence', v)} />
          <Slider label="Strength" value={config.gpgpuFluidStrength} min={0} max={5} step={0.1} onChange={(v) => updateConfig('gpgpuFluidStrength', v)} />
          <Slider label="Diffuse" value={config.gpgpuFluidDiffuse} min={0} max={0.2} step={0.002} onChange={(v) => updateConfig('gpgpuFluidDiffuse', v)} />
          <Slider label="Decay" value={config.gpgpuFluidDecay} min={0} max={0.1} step={0.001} onChange={(v) => updateConfig('gpgpuFluidDecay', v)} />
          <Slider label="Scale" value={config.gpgpuFluidScale} min={0.5} max={5} step={0.1} onChange={(v) => updateConfig('gpgpuFluidScale', v)} />
          <Toggle label="Ext. Force (Vortex)" value={config.gpgpuFluidExtForce} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFluidExtForce', v)} />
          <Toggle label="FLIP Layer (2D Pressure)" value={config.gpgpuFlipEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFlipEnabled', v)} />
          {config.gpgpuFlipEnabled && (
            <>
              <Slider label="FLIP Blend (PIC ↔ FLIP)" value={config.gpgpuFlipBlend} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuFlipBlend', v)} />
              <Slider label="Pressure Iterations" value={config.gpgpuFlipPressureIterations} min={0} max={32} step={1} onChange={(v) => updateConfig('gpgpuFlipPressureIterations', v)} />
              <Slider label="Transfer" value={config.gpgpuFlipTransfer} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuFlipTransfer', v)} />
              <div className="mt-1 text-[9px] text-white/40">2D planar FLIP on the field grid: particles &lt;-&gt; grid transfer + pressure projection (incompressible xz flow). No free surface / y-pressure — gravity, SPH and colliders still own the vertical.</div>
              <Toggle
                label="FLIP Mode (格子モード)"
                value={config.gpgpuFlipMode}
                options={[{ label: '2D (従来)', val: '2d' as const }, { label: '3D (完全化)', val: '3d' as const }]}
                onChange={(v) => updateConfig('gpgpuFlipMode', v)}
              />
              {config.gpgpuFlipMode === '3d' && (
                <>
                  <Slider label="3D Resolution (0=Auto)" value={config.gpgpuFlip3dResolution} min={0} max={96} step={1} onChange={(v) => updateConfig('gpgpuFlip3dResolution', v)} />
                  <Slider label="3D Viscosity" value={config.gpgpuFlipViscosity} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuFlipViscosity', v)} />
                  <Slider label="3D Surface Tension" value={config.gpgpuFlipSurfaceTension} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuFlipSurfaceTension', v)} />
                  <Toggle
                    label="3D Transfer Scheme (転送方式)"
                    value={config.gpgpuFlip3dScheme}
                    options={[{ label: 'PIC', val: 'pic' as const }, { label: 'FLIP (従来)', val: 'flip' as const }, { label: 'APIC', val: 'apic' as const }]}
                    onChange={(v) => updateConfig('gpgpuFlip3dScheme', v)}
                  />
                  <Toggle
                    label="3D Boundary (境界条件)"
                    value={config.gpgpuFlipBoundary}
                    options={[{ label: 'Free Slip (従来)', val: 'free-slip' as const }, { label: 'No Slip', val: 'no-slip' as const }, { label: 'Viscous Slip', val: 'viscous-slip' as const }]}
                    onChange={(v) => updateConfig('gpgpuFlipBoundary', v)}
                  />
                  {config.gpgpuFlipBoundary === 'viscous-slip' && (
                    <Slider label="3D Slip Friction" value={config.gpgpuFlipSlipFriction} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuFlipSlipFriction', v)} />
                  )}
                  <div className="mt-1 text-[9px] text-white/40">3D grid FLIP: y-pressure + free surface solved on the atlas grid; viscosity / surface tension are opt-in (0 = their passes do not exist). The grid-&gt;particle scale conversion differs from 2D, so 3D is aimed at new presets — existing presets keep the 2D mode. Whitewater follows this mode (foam spawns on the 3D free surface).</div>
                  <Toggle label="3D Reseeding" value={config.gpgpuFlipReseedEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFlipReseedEnabled', v)} />
                  {config.gpgpuFlipReseedEnabled && (
                    <>
                      <Slider label="Reseed Interval (steps)" value={config.gpgpuFlipReseedInterval} min={1} max={240} step={1} onChange={(v) => updateConfig('gpgpuFlipReseedInterval', Math.round(v))} />
                      <Slider label="Reseed Target (per cell)" value={config.gpgpuFlipReseedTarget} min={1} max={32} step={1} onChange={(v) => updateConfig('gpgpuFlipReseedTarget', Math.round(v))} />
                      <Slider label="Reseed Max Move" value={config.gpgpuFlipReseedMaxMove} min={0} max={1} step={0.01} onChange={(v) => updateConfig('gpgpuFlipReseedMaxMove', v)} />
                      <Toggle label="Reseed Firing Guard" value={config.gpgpuFlipReseedGuardEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFlipReseedGuardEnabled', v)} />
                      <div className="mt-1 text-[9px] text-white/40">Reseeding (GS-06): every Interval steps, particles are deterministically redistributed from over-full cells toward Target per cell inside the surface band; Max Move caps one firing&apos;s share of the pool. Moved particles take the projected grid velocity at their new position (PIC). The firing guard skips a firing whose recent field history reads still. Off = the passes do not exist and the step is bit-identical.</div>
                    </>
                  )}
                </>
              )}
              <Toggle label="Vorticity Confinement" value={config.gpgpuFlipVorticityEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuFlipVorticityEnabled', v)} />
              {config.gpgpuFlipVorticityEnabled && (
                <Slider label="Vorticity ε" value={config.gpgpuFlipVorticityEpsilon} min={0} max={4} step={0.05} onChange={(v) => updateConfig('gpgpuFlipVorticityEpsilon', v)} />
              )}
              <Toggle label="Whitewater (Foam)" value={config.gpgpuWhitewaterEnabled} options={[{ label: 'On', val: true }, { label: 'Off', val: false }]} onChange={(v) => updateConfig('gpgpuWhitewaterEnabled', v)} />
              {config.gpgpuWhitewaterEnabled && (
                <>
                  <Slider label="Foam Amount" value={config.gpgpuWhitewaterAmount} min={0} max={2} step={0.05} onChange={(v) => updateConfig('gpgpuWhitewaterAmount', v)} />
                  <Slider label="Foam Threshold" value={config.gpgpuWhitewaterThreshold} min={0.02} max={2} step={0.01} onChange={(v) => updateConfig('gpgpuWhitewaterThreshold', v)} />
                  <Slider label="Foam Life" value={config.gpgpuWhitewaterLife} min={0.1} max={2.5} step={0.05} onChange={(v) => updateConfig('gpgpuWhitewaterLife', v)} />
                  <Slider label="Foam Size" value={config.gpgpuWhitewaterSize} min={0.4} max={4} step={0.1} onChange={(v) => updateConfig('gpgpuWhitewaterSize', v)} />
                  <div className="mt-1 text-[9px] text-white/40">Foam points spawned where the field&apos;s vorticity + convergence pass the threshold, carried by the flow, short-lived. One-way only — foam never feeds back into the solver. Lives on the 2D field plane; no foam / spray split.</div>
                </>
              )}
            </>
          )}
        </>
      )}
    </div>

    {/* GLSL shared snippet definitions (Layer 1 WP11 phase C, Scratch Pad) */}
    <GlslSharedSnippetsBlock config={config} updateConfig={updateConfig} />

    {/* Custom GLSL Force */}
    <CustomForceBlock config={config} updateConfig={updateConfig} />

    {/* Particle Points Vertex GLSL (Phase CD) */}
    <ParticleVertexGlslBlock config={config} updateConfig={updateConfig} />

    {/* Particle Points Fragment GLSL (Phase CE) */}
    <ParticleFragmentGlslBlock config={config} updateConfig={updateConfig} />

    {/* Volume Fog Fragment GLSL (Phase CE) */}
    <VolumeFogGlslBlock config={config} updateConfig={updateConfig} />

    {/* GEOM Custom GLSL (Phase 16 stage 4) */}
    <GeomCustomVertexGlslBlock config={config} updateConfig={updateConfig} />
    <GeomCustomFragmentGlslBlock config={config} updateConfig={updateConfig} />

    {/* Script Bake (Layer 1 WP11 phase C): the C1 authoring keys */}
    <ScriptBakeBlock config={config} updateConfig={updateConfig} />

    {/* Simple LFO (B3, Kinetix-style single-target view of the modulation engine) */}
    <SimpleLfoBlock config={config} updateConfig={updateConfig} />
  </>
);

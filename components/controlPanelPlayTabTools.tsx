import React from 'react';
import { Camera, Database, Film, Gamepad2, Grid3x3, History, Search } from 'lucide-react';
import type { ParticleConfig } from '../types';
import { PARAMETER_CATALOG, searchParameters, type ParameterCatalogEntry } from '../lib/parameterCatalog';
import { formatUiTime, useT } from '../lib/i18n';
import { buildDataLumaMap, buildSampleDataPoints, getDataSourceUpdates, parseDataPoints, type ParsedData } from '../lib/dataSource';
import { parseDataTable, setDataTable, useDataTable } from '../lib/dataTable';
import { parseAttrPointCloud, setAttrPointCloud, useAttrPointCloud } from '../lib/attrPointCloud';
import { parseAttrPointCloudBin } from '../lib/attrPointCloudBin';
import { buildSplatColumns, setSplatColumns, useSplatColumns } from '../lib/gpgpuSplatColumns';
import { classifySplatSpzFailure, parseGaussianSplatFileAsync, SPLAT_INGEST_MAX_SPLATS } from '../lib/gaussianSplatIngest';
import { destroyStreamedSplatSession, startStreamedSplatSession } from '../lib/gaussianSplatStream';
import { splatLoadGate } from '../lib/splatLoadGate';
import {
  loadPointCacheFromFiles,
  setPointCache,
  setPointCacheError,
  usePointCache,
  usePointCachePlaybackState,
  usePointCacheStatus,
  POINT_CACHE_MAX_FRAMES,
  POINT_CACHE_MAX_POINTS,
} from '../lib/pointCache';
import { stateCacheExportAllowed, stateCacheToPointCacheData } from '../lib/gpgpuStateCache';
import {
  buildStateCacheCaptureProvenance,
  buildStateCacheFiles,
  buildStateCacheFilesV2,
  buildStateCacheFilesV21,
  detectStateCacheFormat,
  loadStateCacheFromFiles,
  loadStateCacheFromFilesV2,
  loadStateCacheFromFilesV21,
  runStateCacheCaptureJob,
  runStateCacheCaptureJobV2,
  runStateCacheCaptureJobV21,
  stateCacheEditionForPublicLibrary,
  BAKE_V21_FILES_FRAMES_PER_CHUNK,
} from '../lib/gpgpuStateCacheCapture';
import {
  clearBakeV21PlaybackCache,
  getBakeV21Playback,
  prepareBakeV21PlaybackFrame,
  setBakeV21PlaybackApplyActivity,
  setBakeV21PlaybackCache,
  startBakeV21Playback,
} from '../lib/gpgpuStateCacheV21Playback';
import {
  attemptOpfsSave,
  checkBakeV21Quota,
  commitBakeV21Generation,
  openBakeV21OpfsStore,
  opfsChunkSource,
  probeOpfsWriteSupport,
  readBakeV21OpfsActivity,
  recoverBakeV21,
} from '../lib/bakeV21Opfs';
import { memoryChunkSource, type BakeV21ChunkSource } from '../lib/bakeV21Chunks';
import type { BakeV21Manifest, BakeV21ActivitySpec } from '../lib/gpgpuStateCacheV21';
import { stateCacheV2ToPointCacheData } from '../lib/gpgpuStateCacheV2';
import { orientChannelActive } from '../lib/gpgpuOrient';
import { KALOKAGATHIA_APP_VERSION } from './controlPanelPlayTabRender';
import {
  applyHeldStateCacheFrameAsInitialState,
  applyHeldStateCacheFrameV2AsInitialState,
  getHeldStateCache,
  getHeldStateCacheV2,
  setHeldStateCache,
  setHeldStateCacheV2,
  type HeldStateCache,
  type HeldStateCacheV2,
} from '../lib/gpgpuInitialState';
import {
  clearStateCachePlaybackCache,
  getStateCachePlayback,
  setStateCachePlaybackCache,
  setStateCachePlaybackFrameIndex,
  startStateCachePlayback,
  stopStateCachePlayback,
} from '../lib/gpgpuStateCachePlayback';
import {
  restoreLiveCheckpoint,
  saveLiveCheckpoint,
  type CheckpointSummary,
} from '../lib/gpgpuCheckpointBridge';
import { getTexSize } from '../lib/gpuTier';
import { buildPrtFileForFrame, decodePrtFiles } from '../lib/stateCachePrt';
import { buildAlembicFile } from '../lib/stateCacheAlembic';
import { buildStateCacheMeshSeriesZip, type MeshSeriesFormat } from '../lib/stateCacheMeshSeries';
import {
  buildStateCacheSkinningSeriesZip,
  resolveStateCacheSkinningFromConfig,
  type SkinningFormat,
} from '../lib/stateCacheSkinning';
import {
  buildStateCacheTrailGeometryZip,
  resolveStateCacheTrailFromConfig,
  type TrailGeometryFormat,
} from '../lib/stateCacheTrailGeometry';
import { Slider, Toggle } from './controlPanelParts';
import { resolveCacheRetimerFromConfig } from '../lib/cacheRetimer';
import { flattenFreeCurvePoints, normalizeFreeCurvePoints } from '../lib/freeCurve';
import { FreeCurveEditor } from './controlPanelGlobalDisplayGpgpuForcesCore';
import { TEXTURE_DEFINITIONS, TEXTURE_MAP_SIZE, generateTextureMap, getTextureDefinition, type NoiseTextureKind } from '../lib/texturePack';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { SectionTitle, TAB_SHORT_LABELS } from './controlPanelPlayTabShared';

/**
 * Download a v2.1 bake file set (4D unit 2): the manifest,
 * the frame chunks and, when the bake declares activity,
 * the activity chunk file — a declared bake saved without
 * its activity file could not be loaded back whole (the
 * loader requires the chunk whenever the manifest declares
 * it).
 */
function downloadBakeV21FileSet(
  files: ReturnType<typeof buildStateCacheFilesV21>,
  download: (name: string, blob: Blob) => void,
): void {
  download(files.manifestFileName, new Blob([files.manifestText], { type: 'application/json' }));
  for (const chunk of files.chunkFiles) {
    download(chunk.fileName, new Blob([chunk.bytes as BlobPart], { type: 'application/octet-stream' }));
  }
  if (files.activityFile) {
    download(files.activityFile.fileName, new Blob([files.activityFile.bytes as BlobPart], { type: 'application/octet-stream' }));
  }
}

export const ParameterSearchSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
  onJumpToTab?: ControlPanelContentProps['onJumpToTab'];
}> = ({ config, updateConfig, onJumpToTab }) => {
  const t = useT();
  const [query, setQuery] = React.useState('');
  const results = React.useMemo(() => searchParameters(query, 30), [query]);
  const write = updateConfig as (key: keyof ParticleConfig, value: number) => void;

  return (
    <section>
      <SectionTitle icon={<Search size={12} />}>{t('play.tools.parameterSearchTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.tools.parameterSearchDescription', { count: PARAMETER_CATALOG.length })}
      </p>
      <input
        type="text"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t('play.tools.parameterSearchPlaceholder')}
        className="w-full bg-white/5 border border-white/10 rounded px-3 py-2 text-xs tracking-wide outline-none focus:border-white/40 mb-3"
      />
      {query.trim() && results.length === 0 && (
        <p className="text-[11px] text-white/40">{t('play.tools.noMatchingParameters')}</p>
      )}
      <div className="space-y-3">
        {results.map((entry) => {
          const raw = config[entry.key];
          const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : entry.min;
          return (
            <div key={`${entry.tab}:${entry.key}`} className="rounded-xl border border-white/10 bg-white/5 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <span className="text-[11px] font-medium tracking-wide truncate">
                  {entry.label} <span className="text-white/30 font-mono text-[9px]">{entry.key}</span>
                </span>
                <button
                  onClick={() => onJumpToTab?.(entry.tab)}
                  className="shrink-0 px-2 py-0.5 rounded-full border border-white/20 text-[9px] uppercase tracking-wider text-white/60 hover:bg-white/10 hover:text-white"
                >
                  {t('play.tools.goToTab', { tab: TAB_SHORT_LABELS[entry.tab] ?? entry.tab })}
                </button>
              </div>
              {entry.description && (
                <p className="text-[10px] leading-relaxed text-white/45 mb-1.5">{entry.description}</p>
              )}
              <div className="flex items-center gap-3">
                <input
                  type="range"
                  min={entry.min}
                  max={entry.max}
                  step={entry.step}
                  value={Math.min(entry.max, Math.max(entry.min, value))}
                  onChange={(event) => write(entry.key, parseFloat(event.target.value))}
                  className="flex-1 h-1 bg-current rounded-lg appearance-none cursor-pointer opacity-50 hover:opacity-100 transition-opacity"
                  style={{ accentColor: 'currentColor' }}
                />
                <span className="font-mono text-[10px] text-white/60 w-16 text-right">
                  {value.toFixed(entry.step < 0.1 ? 3 : 1)}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};

export const XyPadSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
}> = ({ config, updateConfig }) => {
  const t = useT();
  const [xKey, setXKey] = React.useState<keyof ParticleConfig>('layer2FlowSpeed');
  const [yKey, setYKey] = React.useState<keyof ParticleConfig>('layer2Complexity');
  const padRef = React.useRef<HTMLDivElement | null>(null);
  const write = updateConfig as (key: keyof ParticleConfig, value: number) => void;

  const xEntry = PARAMETER_CATALOG.find((entry) => entry.key === xKey) ?? PARAMETER_CATALOG[0];
  const yEntry = PARAMETER_CATALOG.find((entry) => entry.key === yKey) ?? PARAMETER_CATALOG[1];

  const normalize = (entry: ParameterCatalogEntry) => {
    const raw = config[entry.key];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : entry.min;
    return Math.min(1, Math.max(0, (value - entry.min) / (entry.max - entry.min || 1)));
  };
  const xRatio = xEntry ? normalize(xEntry) : 0;
  const yRatio = yEntry ? normalize(yEntry) : 0;

  const handlePointer = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.buttons !== 1 && event.type !== 'pointerdown') return;
    const rect = padRef.current?.getBoundingClientRect();
    if (!rect || !xEntry || !yEntry) return;
    const rx = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const ry = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    write(xEntry.key, xEntry.min + rx * (xEntry.max - xEntry.min));
    write(yEntry.key, yEntry.max - ry * (yEntry.max - yEntry.min));
  };

  const selectClass = 'w-full bg-white/5 border border-white/10 rounded px-2 py-2 text-xs outline-none focus:border-white/40';

  return (
    <section>
      <SectionTitle icon={<Gamepad2 size={12} />}>{t('play.tools.xyPadTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.tools.xyPadDescription')}
      </p>
      <div className="grid grid-cols-2 gap-2 mb-3">
        <label className="block">
          <span className="block text-[9px] uppercase tracking-widest text-white/40 mb-1">X axis</span>
          <select value={xKey} onChange={(event) => setXKey(event.target.value as keyof ParticleConfig)} className={selectClass}>
            {PARAMETER_CATALOG.map((entry) => (
              <option key={`x:${entry.tab}:${entry.key}`} value={entry.key} className="bg-neutral-900">
                {(TAB_SHORT_LABELS[entry.tab] ?? entry.tab)} · {entry.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="block text-[9px] uppercase tracking-widest text-white/40 mb-1">Y axis</span>
          <select value={yKey} onChange={(event) => setYKey(event.target.value as keyof ParticleConfig)} className={selectClass}>
            {PARAMETER_CATALOG.map((entry) => (
              <option key={`y:${entry.tab}:${entry.key}`} value={entry.key} className="bg-neutral-900">
                {(TAB_SHORT_LABELS[entry.tab] ?? entry.tab)} · {entry.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div
        ref={padRef}
        onPointerDown={handlePointer}
        onPointerMove={handlePointer}
        className="relative h-44 rounded-xl border border-white/15 bg-white/5 overflow-hidden touch-none cursor-crosshair select-none"
      >
        <div className="absolute inset-x-0 top-1/2 h-px bg-white/10" />
        <div className="absolute inset-y-0 left-1/2 w-px bg-white/10" />
        <div
          className="absolute h-4 w-4 -ml-2 -mt-2 rounded-full bg-white shadow-[0_0_12px_rgba(255,255,255,0.8)]"
          style={{ left: `${xRatio * 100}%`, top: `${(1 - yRatio) * 100}%` }}
        />
        <span className="absolute left-2 bottom-1.5 text-[9px] uppercase tracking-widest text-white/30">{xEntry?.label}</span>
        <span className="absolute right-2 top-1.5 text-[9px] uppercase tracking-widest text-white/30">{yEntry?.label}</span>
      </div>
    </section>
  );
};

export const HistorySection: React.FC<{
  entries: ControlPanelContentProps['configHistoryEntries'];
  config: ParticleConfig;
  onApplyConfig?: (config: ParticleConfig) => void;
  onClearConfigHistory?: () => void;
}> = ({ entries, config, onApplyConfig, onClearConfigHistory }) => {
  const t = useT();
  const currentJson = React.useMemo(() => JSON.stringify(config), [config]);
  if (!entries || entries.length === 0) return null;
  const ordered = [...entries].reverse();
  return (
    <section>
      <div className="flex items-center justify-between mb-4">
        <SectionTitle icon={<History size={12} />}>{t('play.tools.historyTitle')}</SectionTitle>
        <button
          onClick={onClearConfigHistory}
          className="text-[9px] uppercase tracking-widest text-white/35 hover:text-white/70 -mt-4"
        >
          {t('play.tools.historyClearOld')}
        </button>
      </div>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4 -mt-2">
        {t('play.tools.historyDescription', { max: entries.length > 0 ? 16 : 16 })}
      </p>
      <div className="flex gap-2 overflow-x-auto pb-2">
        {ordered.map((entry) => {
          const isCurrent = entry.json === currentJson;
          const time = formatUiTime(entry.capturedAt, undefined, { hour12: false });
          return (
            <button
              key={entry.id}
              onClick={() => onApplyConfig?.(entry.config)}
              className={`shrink-0 w-32 text-left rounded-xl border p-2.5 transition-colors ${
                isCurrent ? 'border-white/45 bg-white/12' : 'border-white/10 bg-white/5 hover:bg-white/10'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] text-white/70">{time}</span>
                {isCurrent && (
                  <span className="px-1.5 py-0.5 rounded bg-white text-black text-[8px] font-bold uppercase tracking-wider">
                    {t('play.tools.historyCurrent')}
                  </span>
                )}
              </div>
              <div className="mt-1.5 text-[9px] uppercase tracking-widest text-white/40 leading-relaxed">
                {entry.config.layer2Type}
                <br />
                {entry.config.layer3Type}
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};

export const DataSourceSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
  isPublicLibrary: boolean;
}> = ({ config, updateConfig, isPublicLibrary }) => {
  const t = useT();
  const [text, setText] = React.useState('');
  const [layer, setLayer] = React.useState<2 | 3>(2);
  const [parsed, setParsed] = React.useState<ParsedData | null>(null);
  const [status, setStatus] = React.useState('');
  const [streamUrl, setStreamUrl] = React.useState('');
  const fileRef = React.useRef<HTMLInputElement | null>(null);
  const write = updateConfig as (key: keyof ParticleConfig, value: ParticleConfig[keyof ParticleConfig]) => void;

  const analyze = (input: string) => {
    const result = parseDataPoints(input);
    setParsed(result);
    if (!result) {
      setStatus(input.trim() ? t('play.tools.dataReadFailed') : '');
      return;
    }
    setStatus(
      t('play.tools.dataReadSuccess', { points: result.points.length.toLocaleString(), xMin: result.xRange[0], xMax: result.xRange[1], yMin: result.yRange[0], yMax: result.yRange[1], valueNote: result.hasValue ? t('play.tools.dataValuePresent') : '' }),
    );
  };

  const applyParsed = (data: ParsedData) => {
    const map = buildDataLumaMap(data);
    getDataSourceUpdates(layer, map).forEach(([key, value]) => write(key, value));
    setStatus(t('play.tools.dataApplied', { layer }));
  };

  const applySample = () => {
    const points = buildSampleDataPoints();
    const data: ParsedData = {
      points,
      hasValue: true,
      xRange: [0, 100],
      yRange: [0, 100],
    };
    setParsed(data);
    applyParsed(data);
  };

  // Signal columns (Phase AJ): the same text, parsed again with
  // the column structure preserved, registered for the modulation
  // engine's data-column sources. The shape flow above is untouched.
  const registeredTable = useDataTable();
  const registerColumns = () => {
    const table = parseDataTable(text);
    if (!table) {
      setStatus(t('play.tools.dataColumnsReadFailed'));
      return;
    }
    setDataTable(table);
    setStatus(
      t('play.tools.dataColumnsRegistered', { columns: table.columns.join(' / '), rows: table.rows.length.toLocaleString() }),
    );
  };

  // Attribute point cloud (Phase AK): the same text, registered
  // as the attribute cloud — x/y/z columns become positions
  // (Morph target 'data'), every column rides the attribute
  // texture for the 'data' attribute source. Independent of the
  // signal-column registration above.
  const registeredCloud = useAttrPointCloud();
  const registerAttrCloud = () => {
    const cloud = parseAttrPointCloud(text);
    if (!cloud) {
      setStatus(t('play.tools.dataAttrCloudReadFailed'));
      return;
    }
    setAttrPointCloud(cloud);
    setStatus(
      t('play.tools.dataAttrCloudRegistered', { columns: cloud.table.columns.join(' / '), rows: cloud.table.rows.length.toLocaleString() }),
    );
  };

  // BIN point clouds (GS-14 premise work): a .bin file picked in
  // the same file input is dispatched by extension to the
  // dedicated binary ingest (lib/attrPointCloudBin.ts), which
  // builds the same attribute cloud without the shared table
  // parser's 8,192-row cap. Binary content cannot ride the text
  // state, so registration happens here, at file-pick time.
  const registerAttrCloudBin = (buffer: ArrayBuffer) => {
    if (isPublicLibrary) {
      setStatus(t('play.tools.publicBuildUnavailable'));
      return;
    }
    const cloud = parseAttrPointCloudBin(buffer);
    if (!cloud) {
      setStatus(t('play.tools.dataBinReadFailed'));
      return;
    }
    setAttrPointCloud(cloud);
    setStatus(
      t('play.tools.dataAttrCloudBinRegistered', { points: cloud.table.rows.length.toLocaleString() }),
    );
  };

  // Gaussian splat files (GS-15 premise work): a .ply / .glb
  // / .spz / .sog file picked in the same file input is dispatched by
  // extension to the dedicated ingest (lib/gaussianSplat
  // Ingest.ts), which applies the 3DGS conversion rules (PLY)
  // or reuses the KHR reader (GLB) and lands in the same
  // splat-columns store — with the per-splat shY the
  // monochrome SH path consumes. Binary content cannot ride
  // the text state, so registration happens here, at
  // file-pick time (the BIN dispatch's shape).
  const registerSplatGaussian = async (buffer: ArrayBuffer, fileName: string, requestToken: number) => {
    if (isPublicLibrary) {
      setStatus(t('play.tools.publicBuildUnavailable'));
      return;
    }
    // #457: the parse below completes at an uncontrolled
    // time. While it runs, the user may start a stream, pick
    // another file, or clear the store — each of those takes
    // or invalidates the splat load gate's newest token. The
    // completion (publish / stream destroy / failure display)
    // applies only while this load is still the current
    // request; a superseded completion drops silently
    // instead of destroying the newer stream or republishing
    // over the newer state.
    let columns: Awaited<ReturnType<typeof parseGaussianSplatFileAsync>> = null;
    try {
      columns = await parseGaussianSplatFileAsync(buffer, fileName);
    } catch {
      // A rejecting parse (e.g. a codec throw) is a failed
      // load, not an unhandled rejection: it lands in the
      // same failure display as a null parse below.
      columns = null;
    }
    if (!splatLoadGate.isCurrent(requestToken)) return;
    if (!columns) {
      // The positively identifiable failures get their own
      // messages (the Streamed SOG reason-code shape): an SPZ
      // file declaring an unsupported version is a well-formed
      // file of a newer form, not a corrupt file, and a
      // version 4 file in a browser that cannot run its codec
      // is a browser limitation, not a bad file either.
      const spzFailure = /\.spz$/i.test(fileName) ? await classifySplatSpzFailure(buffer).catch(() => null) : null;
      if (!splatLoadGate.isCurrent(requestToken)) return;
      if (spzFailure) {
        setStatus(spzFailure.reason === 'browser-unsupported'
          ? t('play.tools.dataSplatSpzV4BrowserUnsupported')
          : t('play.tools.dataSplatSpzUnsupportedVersion', { version: String(spzFailure.version) }));
        return;
      }
      setStatus(t('play.tools.dataSplatReadFailed', { max: SPLAT_INGEST_MAX_SPLATS.toLocaleString() }));
      return;
    }
    // A file load ends any streamed session (the session
    // would otherwise republish over this set).
    destroyStreamedSplatSession();
    setSplatColumns(columns);
    setStatus(
      t('play.tools.dataSplatGaussianRegistered', { format: /\.glb$/i.test(fileName) ? 'GLB' : /\.spz$/i.test(fileName) ? 'SPZ' : /\.sog$/i.test(fileName) ? 'SOG' : 'PLY', count: columns.count.toLocaleString() }),
    );
  };

  // Streamed SOG (plan (3) unit S5): the URL entry beside
  // the file input, shown only while the stream key is on.
  // The session owns the splat store while it runs and
  // fills the display progressively (coarse levels and
  // near chunks first); a later file load or the clear
  // button ends it.
  const registerSplatStream = () => {
    if (isPublicLibrary) {
      setStatus(t('play.tools.publicBuildUnavailable'));
      return;
    }
    const url = streamUrl.trim();
    if (!url) return;
    // A stream start is the newest splat request (#457): a
    // file load still parsing must not complete over it, and
    // this session's own status callbacks stop applying once
    // a newer request (a file load, another stream, a clear)
    // supersedes it.
    const requestToken = splatLoadGate.begin();
    const session = startStreamedSplatSession({
      url,
      budget: config.gpgpuSplatStreamBudget,
      onPublish: (count) => {
        if (splatLoadGate.isCurrent(requestToken)) {
          setStatus(t('play.tools.dataSplatStreamRegistered', { count: count.toLocaleString() }));
        }
      },
      onError: (reason) => {
        if (splatLoadGate.isCurrent(requestToken)) {
          setStatus(
            reason === 'retained-cap'
              ? t('play.tools.dataSplatStreamCapExceeded')
              : t('play.tools.dataSplatStreamFailed'),
          );
        }
      },
    });
    void session.load();
  };

  // Splat columns (Layer 1 WP7 phase C): the same text, parsed
  // as a data table and converted into the splat column set —
  // the input port for the columns form of the splat supply
  // (resolveSplatInputForm). The store is in-memory only and
  // no config key is written. Independent of the registrations
  // above.
  const registeredSplatColumns = useSplatColumns();
  const registerSplatColumns = () => {
    const table = parseDataTable(text);
    const columns = table ? buildSplatColumns(table) : null;
    if (!columns) {
      setStatus(t('play.tools.dataSplatColumnsReadFailed'));
      return;
    }
    setSplatColumns(columns);
    setStatus(
      t('play.tools.dataSplatColumnsRegistered', { count: columns.count.toLocaleString(), colorNote: columns.hasColor ? t('play.tools.dataColorPresent') : '' }),
    );
  };

  // Gaussian splat GLB export (WC-KI16C): the write side of the
  // splat supply, connected to the (a) export framework
  // (lib/csgExport.ts, loaded lazily like the CSG panel does).
  // The supply form follows the product rule — the registered
  // columns when splats are on, otherwise the pool form — and
  // pad texels (opacity 0) are excluded by the supply.
  const exportSplatsGlb = async () => {
    if (isPublicLibrary) {
      setStatus(t('play.tools.publicBuildUnavailable'));
      return;
    }
    try {
      const { exportGaussianSplattingGlb } = await import('../lib/csgExport');
      const out = exportGaussianSplattingGlb(config, registeredSplatColumns);
      const blob = new Blob([out.bytes], { type: out.mime });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = out.filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      setStatus(t('play.tools.dataSplatExportDone', { count: out.splatCount.toLocaleString(), bytes: out.bytes.byteLength.toLocaleString() }));
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <section>
      <SectionTitle icon={<Database size={12} />}>{t('play.tools.dataSourceTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.tools.dataSourceDescription')}
      </p>
      <textarea
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          analyze(event.target.value);
        }}
        placeholder={t('play.tools.dataSourcePlaceholder')}
        rows={4}
        className="w-full bg-white/5 border border-white/10 rounded px-3 py-2 text-xs font-mono outline-none focus:border-white/40 mb-3"
      />
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <select
          value={layer}
          onChange={(event) => setLayer(Number(event.target.value) as 2 | 3)}
          className="bg-white/5 border border-white/10 rounded px-2 py-2 text-xs outline-none focus:border-white/40"
        >
          <option value={2} className="bg-neutral-900">{t('play.tools.applyToLayer2')}</option>
          <option value={3} className="bg-neutral-900">{t('play.tools.applyToLayer3')}</option>
        </select>
        <button
          onClick={() => parsed && applyParsed(parsed)}
          disabled={!parsed || isPublicLibrary}
          className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors"
        >
          {t('play.tools.apply')}
        </button>
        <button
          onClick={() => fileRef.current?.click()}
          className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10"
        >
          {t('play.tools.chooseFile')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.tsv,.txt,.json,.bin,.ply,.glb,.spz,.sog"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            // #457: every read in this handler carries a
            // .catch into the matching failure display — a
            // rejected read used to vanish without a trace.
            if (/\.bin$/i.test(file.name)) {
              void file.arrayBuffer().then((buffer) => registerAttrCloudBin(buffer)).catch(() => {
                setStatus(t('play.tools.dataBinReadFailed'));
              });
              event.target.value = '';
              return;
            }
            if (/\.(ply|glb|spz|sog)$/i.test(file.name)) {
              // The request starts at pick time, so a read
              // that lands after a newer action is already
              // superseded when the registration begins.
              const requestToken = splatLoadGate.begin();
              void file.arrayBuffer().then((buffer) => void registerSplatGaussian(buffer, file.name, requestToken)).catch(() => {
                if (splatLoadGate.isCurrent(requestToken)) {
                  setStatus(t('play.tools.dataSplatReadFailed', { max: SPLAT_INGEST_MAX_SPLATS.toLocaleString() }));
                }
              });
              event.target.value = '';
              return;
            }
            void file.text().then((content) => {
              setText(content);
              analyze(content);
            }).catch(() => {
              setStatus(t('play.tools.dataReadFailed'));
            });
            event.target.value = '';
          }}
        />
        {config.gpgpuSplatStreamEnabled && (
          <>
            <input
              value={streamUrl}
              onChange={(event) => setStreamUrl(event.target.value)}
              placeholder="https://…/lod-meta.json"
              className="bg-white/5 border border-white/10 rounded px-2 py-2 text-xs outline-none focus:border-white/40 min-w-56"
            />
            <button
              onClick={registerSplatStream}
              disabled={!streamUrl.trim() || isPublicLibrary}
              className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
            >
              {t('play.tools.dataSplatStreamLoad')}
            </button>
          </>
        )}
        <button
          onClick={applySample}
          disabled={isPublicLibrary}
          className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
        >
          {t('play.tools.dataSampleSpiralGalaxy')}
        </button>
        <button
          onClick={registerColumns}
          disabled={!text.trim() || isPublicLibrary}
          className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
        >
          {t('play.tools.dataRegisterColumns')}
        </button>
        {registeredTable && (
          <button
            onClick={() => {
              setDataTable(null);
              setStatus(t('play.tools.dataColumnsCleared'));
            }}
            disabled={isPublicLibrary}
            className="px-3 py-2 rounded-full text-[10px] uppercase tracking-widest text-white/35 hover:text-white/80 disabled:opacity-30"
          >
            {t('play.tools.dataClearColumns', { columns: registeredTable.columns.length, rows: registeredTable.rows.length.toLocaleString() })}
          </button>
        )}
        <button
          onClick={registerAttrCloud}
          disabled={!text.trim() || isPublicLibrary}
          className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
        >
          {t('play.tools.dataRegisterAttrCloud')}
        </button>
        {registeredCloud && (
          <button
            onClick={() => {
              setAttrPointCloud(null);
              setStatus(t('play.tools.dataAttrCloudCleared'));
            }}
            disabled={isPublicLibrary}
            className="px-3 py-2 rounded-full text-[10px] uppercase tracking-widest text-white/35 hover:text-white/80 disabled:opacity-30"
          >
            {t('play.tools.dataClearAttrCloud', { columns: registeredCloud.table.columns.length, rows: registeredCloud.table.rows.length.toLocaleString() })}
          </button>
        )}
        <button
          onClick={registerSplatColumns}
          disabled={!text.trim() || isPublicLibrary}
          className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
        >
          {t('play.tools.dataRegisterSplatColumns')}
        </button>
        {registeredSplatColumns && (
          <button
            onClick={() => {
              // A clear supersedes any load still in flight
              // (#457): its late completion must not
              // republish over the cleared store.
              splatLoadGate.invalidate();
              destroyStreamedSplatSession();
              setSplatColumns(null);
              setStatus(t('play.tools.dataSplatColumnsCleared'));
            }}
            disabled={isPublicLibrary}
            className="px-3 py-2 rounded-full text-[10px] uppercase tracking-widest text-white/35 hover:text-white/80 disabled:opacity-30"
          >
            {t('play.tools.dataClearSplatColumns', { count: registeredSplatColumns.count.toLocaleString() })}
          </button>
        )}
        <button
          onClick={() => void exportSplatsGlb()}
          disabled={isPublicLibrary}
          className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
        >
          {t('play.tools.dataSplatExportGlb')}
        </button>
      </div>
      {status && <p className="text-[11px] text-white/55">{status}</p>}
      {isPublicLibrary && <p className="text-[11px] text-white/35 mt-1">{t('play.tools.publicBuildUnavailable')}</p>}
      <p className="text-[10px] text-white/30 mt-2">
        {t('play.tools.dataCurrentSource', { layer, source: layer === 2 ? config.layer2Source : config.layer3Source, mapNote: (layer === 2 ? config.layer2MediaLumaMap : config.layer3MediaLumaMap).length > 0 ? t('play.tools.dataMapPresent') : '' })}
      </p>
    </section>
  );
};

// Point cache (Phase BZ): a numbered binary-PLY sequence plus a
// v2 manifest, imported as an animated attribute point cloud.
// Playback follows the shared sequence clock (design A) — the
// transport is the sequence's own Play / Stop; this section is
// the import port plus the three config switches.
export const PointCacheSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
  isPublicLibrary: boolean;
}> = ({ config, updateConfig, isPublicLibrary }) => {
  const write = updateConfig as (key: keyof ParticleConfig, value: ParticleConfig[keyof ParticleConfig]) => void;
  const t = useT();
  const cache = usePointCache();
  const status = usePointCacheStatus();
  const playback = usePointCachePlaybackState();
  const fileRef = React.useRef<HTMLInputElement | null>(null);

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = new Map<string, ArrayBuffer>();
    for (const file of Array.from(fileList)) {
      files.set(file.name, await file.arrayBuffer());
    }
    const result = loadPointCacheFromFiles(files);
    if (result.ok) {
      const manifestFile = [...files.keys()].find((n) => n.toLowerCase().endsWith('.json')) ?? 'manifest.json';
      setPointCache(result.cache, manifestFile);
    } else {
      setPointCacheError(result.error);
    }
  };

  const frameTotal = cache?.manifest.frameCount ?? (config.pointCacheBundledSample ? 48 : 0);
  // Retimer (stage 3 S2): validate the configured range
  // against the current source so an invalid range shows
  // its refusal reason here (the driver falls back to the
  // un-retimed mapping while it is invalid).
  const retimerCheck = resolveCacheRetimerFromConfig(config, frameTotal);

  return (
    <section>
      <SectionTitle icon={<Film size={12} />}>{t('play.tools.pointCacheTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.tools.pointCacheDescription', { maxPoints: POINT_CACHE_MAX_POINTS.toLocaleString(), maxFrames: POINT_CACHE_MAX_FRAMES })}
      </p>
      <Toggle
        label={t('play.tools.pointCachePlaybackLabel')}
        value={config.pointCacheEnabled}
        options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
        onChange={(v) => write('pointCacheEnabled', v)}
      />
      <Toggle
        label={t('play.tools.pointCacheLoopLabel')}
        value={config.pointCacheLoop}
        options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
        onChange={(v) => write('pointCacheLoop', v)}
      />
      <Toggle
        label={t('play.tools.pointCacheBundledSampleLabel')}
        value={config.pointCacheBundledSample}
        options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
        onChange={(v) => write('pointCacheBundledSample', v)}
      />
      <Toggle
        label={t('play.tools.pointCacheRetimerLabel')}
        value={config.pointCacheRetimerEnabled}
        options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
        onChange={(v) => write('pointCacheRetimerEnabled', v)}
      />
      <p className="text-[11px] leading-relaxed text-white/45 mb-4 -mt-2">
        {t('play.tools.pointCacheRetimerDescription')}
      </p>
      {config.pointCacheRetimerEnabled && (
        <>
          <Slider
            label={t('play.tools.pointCacheRetimerRateLabel')}
            value={config.pointCacheRetimerRate}
            min={0.1}
            max={4}
            step={0.05}
            onChange={(v) => write('pointCacheRetimerRate', v)}
          />
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <label className="flex items-center gap-1 text-[10px] text-white/50">
              {t('play.tools.retimerStartFrame')}
              <input type="number" min={0} step={1} value={config.pointCacheRetimerStartFrame}
                onChange={(event) => write('pointCacheRetimerStartFrame', Number(event.target.value))}
                className="w-20 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40" />
            </label>
            <label className="flex items-center gap-1 text-[10px] text-white/50">
              {t('play.tools.retimerEndFrame')}
              <input type="number" min={-1} step={1} value={config.pointCacheRetimerEndFrame}
                onChange={(event) => write('pointCacheRetimerEndFrame', Number(event.target.value))}
                className="w-20 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40" />
            </label>
          </div>
          <Toggle
            label={t('play.tools.pointCacheRetimerReverseLabel')}
            value={config.pointCacheRetimerReverse}
            options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
            onChange={(v) => write('pointCacheRetimerReverse', v)}
          />
          <Toggle
            label={t('play.tools.pointCacheRetimerInterpolationLabel')}
            value={config.pointCacheRetimerInterpolation}
            options={[
              { label: t('play.tools.pointCacheRetimerInterpolationInherit'), val: 'inherit' as const },
              { label: 'Linear', val: 'linear' as const },
              { label: 'Nearest', val: 'nearest' as const },
            ]}
            onChange={(v) => write('pointCacheRetimerInterpolation', v)}
          />
          <Toggle
            label={t('play.tools.pointCacheRetimerSpeedCurveLabel')}
            value={config.pointCacheRetimerSpeedCurveEnabled}
            options={[{ label: 'On', val: true }, { label: 'Off', val: false }]}
            onChange={(v) => write('pointCacheRetimerSpeedCurveEnabled', v)}
          />
          {config.pointCacheRetimerSpeedCurveEnabled && (
            <>
              <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('play.tools.pointCacheSpeedCurveHeading')}</div>
              <FreeCurveEditor
                points={normalizeFreeCurvePoints(config.pointCacheRetimerSpeedCurvePoints)}
                onChange={(points) => write('pointCacheRetimerSpeedCurvePoints', flattenFreeCurvePoints(points))}
              />
              <div className="mt-1 text-[9px] leading-relaxed text-white/40">
                {t('play.tools.pointCacheSpeedCurveNote')}
              </div>
            </>
          )}
          {frameTotal > 0 && !retimerCheck.ok && (
            <p className="text-[11px] text-red-300/90 mb-3">
              {t('play.tools.pointCacheRetimerError', { error: retimerCheck.error })}
            </p>
          )}
        </>
      )}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <button
          onClick={() => fileRef.current?.click()}
          disabled={isPublicLibrary}
          className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
        >
          {t('play.tools.pointCacheChooseFiles')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,.ply"
          multiple
          className="hidden"
          onChange={(event) => {
            void handleFiles(event.target.files);
            event.target.value = '';
          }}
        />
        {cache && (
          <button
            onClick={() => setPointCache(null)}
            disabled={isPublicLibrary}
            className="px-3 py-2 rounded-full text-[10px] uppercase tracking-widest text-white/35 hover:text-white/80 disabled:opacity-30"
          >
            {t('play.tools.pointCacheClear')}
          </button>
        )}
      </div>
      {status.kind === 'error' && (
        <p className="text-[11px] text-red-300/90">{t('play.tools.loadFailed', { message: status.message })}</p>
      )}
      {status.kind === 'ready' && (
        <p className="text-[11px] text-white/55">
          {t('play.tools.pointCacheStatusLine', { name: status.bundled ? t('play.tools.bundledSample') : status.sourceName, count: status.count.toLocaleString(), frameCount: status.frameCount, fps: status.fps })}
        </p>
      )}
      {status.kind === 'empty' && config.pointCacheBundledSample && (
        <p className="text-[11px] text-white/55">{t('play.tools.pointCacheBundledSource')}</p>
      )}
      {status.kind === 'empty' && !config.pointCacheBundledSample && (
        <p className="text-[11px] text-white/35">{t('play.tools.pointCacheEmpty')}</p>
      )}
      {config.pointCacheEnabled && (cache || config.pointCacheBundledSample) && (
        <p className="text-[11px] text-white/55 mt-1">
          {playback.suspended
            ? t('play.tools.pointCacheSuspended')
            : playback.running
              ? t('play.tools.pointCachePlaying', { frame: playback.frameFloat.toFixed(1), total: frameTotal })
              : t('play.tools.pointCacheStopped', { frame: playback.frameFloat.toFixed(1), total: frameTotal })}
        </p>
      )}
      {isPublicLibrary && <p className="text-[11px] text-white/35 mt-1">{t('play.tools.publicBuildUnavailable')}</p>}
    </section>
  );
};

// State cache (Grammar 2.0 stage 3, slice S0 wiring): capture
// this app's OWN simulation as a frame-sequence cache through
// a deterministic render job (fixed timestep, one readback
// per stepped frame — lib/gpgpuStateCacheCapture.ts), save it
// as a manifest + binary file pair, and load a saved pair back
// onto the EXISTING point-cache playback path above (no second
// consumer). Capture / save are full-edition features: the
// edition gate is resolved in exactly one place
// (stateCacheEditionForPublicLibrary + stateCacheExportAllowed).
// Bake v2 wiring (on top of S0): while the Orient channel is
// enabled, the capture branch in handleCapture assembles and
// saves the v2 format (posture channel + provenance) through
// runStateCacheCaptureJobV2.
// Panel v2 wiring (on top of that): a v2 take is also held
// in the v2 held store (lib/gpgpuInitialState.ts), a v2 file
// pair loads through the v2 loader into the same store
// (handleFiles dispatches on the manifest format), and the
// Initial State (v2) block below applies one of its frames
// WITH its posture through the v2 driver — the call that
// keeps the driver inside the app bundle. Playback of a v2
// load goes through the v2→point-cache conversion (posture
// does not ride the playback path). The v1 paths (capture
// with Orient off, load, held store, initial state) and
// every derived exporter stay on the v1 shape, unchanged.
// The Initial State block at the bottom is slice S1: the
// captured / loaded cache is also held as StateCacheData
// (lib/gpgpuInitialState.ts) and one of its frames can be
// applied back into the sim as its initial state — only on
// the explicit button press, and with the public-library
// load gate's convention (disabled in the public build).
// The PRT block below that is slice S3: the held cache
// converts to and from Thinkbox PRT files (one file per
// frame) through lib/stateCachePrt.ts — export goes
// through the same edition gate as the capture / save
// above, import lands on the same held store + playback
// path as the state-cache load.
// The Alembic block at the bottom is slice S4: the user
// picks the export format (杉 decision §4.5-1) — PRT
// above (one frame per file, import included) or Alembic
// here (the whole sequence in ONE .abc file, export only)
// through lib/stateCacheAlembic.ts, under the same
// edition gate.
// The Skinning block below it is slice S6: the held cache's
// frames become isosurface meshes (the density field is
// rebuilt on the CPU from the cached positions with the
// SPH kernel — no density field exists as GPU-side data —
// through lib/stateCacheSkinning.ts) and download as one
// ZIP, a derived artefact under the same edition gate.
// Its parameters are config keys, so this section takes
// config / updateConfig like the Point Cache section.
// The Trail Geometry block at the very bottom is slice
// S7: each particle's trajectory is reconstructed from
// the held cache's frame sequence (the drawing trails'
// histories are GPU render targets / a component-local
// buffer — neither exists as obtainable data) and swept
// into a tube, one OBJ / STL document per particle in one
// ZIP, through lib/stateCacheTrailGeometry.ts — again a
// derived artefact under the same edition gate, and the
// drawing trail modes are not touched.
// The Mesh Series block above it is slice S5:
// the held cache's frames become a time series of
// grid-topology meshes (one OBJ / STL document per frame,
// built by the EXISTING single-frame builders in
// lib/meshExport.ts through lib/stateCacheMeshSeries.ts)
// and download as ONE ZIP — a derived artefact of the
// cache, regenerable at any time, under the same
// edition gate.
/** OPFS directory (bake id) for v2.1 state-cache bakes. */
const BAKE_V21_OPFS_BAKE_ID = 'monosphere-state-cache-v21';

export const StateCacheSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
  isPublicLibrary: boolean;
}> = ({ config, updateConfig, isPublicLibrary }) => {
  const write = updateConfig as (key: keyof ParticleConfig, value: ParticleConfig[keyof ParticleConfig]) => void;
  const t = useT();
  const [fps, setFps] = React.useState(30);
  const [frames, setFrames] = React.useState(60);
  const [warmupFrames, setWarmupFrames] = React.useState(30);
  const [busy, setBusy] = React.useState(false);
  const [progress, setProgress] = React.useState('');
  const [status, setStatus] = React.useState('');
  // Initial State (stage 3, slice S1): the cache this section
  // captured or loaded is also held as StateCacheData
  // (lib/gpgpuInitialState.ts) so one of its frames can be
  // applied back into the sim as its initial state. Mirrors
  // the held store; both are written together in the
  // capture / load handlers below.
  const [held, setHeld] = React.useState<HeldStateCache | null>(() => getHeldStateCache());
  const [initFrame, setInitFrame] = React.useState(0);
  const [initStatus, setInitStatus] = React.useState('');
  // Panel v2 wiring: a v2 cache (captured with the Orient
  // channel on, or loaded from a v2 file pair) is held in
  // the v2 held store (lib/gpgpuInitialState.ts) so one of
  // its frames can be applied WITH its posture through the
  // v2 driver. Mirrors the v1 held state above; the two
  // stores are independent and written by their own flows.
  const [heldV2, setHeldV2] = React.useState<HeldStateCacheV2 | null>(() => getHeldStateCacheV2());
  const [initFrameV2, setInitFrameV2] = React.useState(0);
  const [initStatusV2, setInitStatusV2] = React.useState('');
  // State-cache dedicated playback path (bake gate A-4
  // premise fix): the held v2 cache is also pointed at the
  // playback store (lib/gpgpuStateCachePlayback.ts) so one
  // of its frames can be PRESENTED — positions + posture —
  // on the geometry draw. Mirrors the playback store; the
  // store is (re)pointed in holdCacheV2 below, and this
  // block's controls write frame position / start / stop.
  const [playbackFrame, setPlaybackFrame] = React.useState(0);
  const [playbackActive, setPlaybackActive] = React.useState(false);
  const [playbackStatus, setPlaybackStatus] = React.useState('');
  // Bake wiring (v2.1): the save format / destination for
  // the Orient-on (v2 family) capture, and the held v2.1
  // bake for the dedicated playback path. Panel-local
  // operation state only — no config keys.
  const [bakeFormat, setBakeFormat] = React.useState<'v2' | 'v21'>('v2');
  const [bakeDest, setBakeDest] = React.useState<'file' | 'opfs'>('file');
  // Activity wiring (4D unit 3, placement sheet): the two
  // choices live in this section's panel-local state, like
  // the format / destination selects above — no config
  // keys. Derive defaults off, so a capture writes exactly
  // the files it writes today; apply defaults on, which is
  // the unit 2 form (a declared bake is masked at
  // playback). Turning apply off is the viewer's explicit
  // opt-out, passed to the player in the open.
  const [bakeActivityDerive, setBakeActivityDerive] = React.useState(false);
  const [playbackActivityApply, setPlaybackActivityApply] = React.useState(true);
  // OPFS-FIX (plan A): OPFS *writing* needs main-thread
  // createWritable, which Safari has never shipped (its OPFS
  // is reads + worker sync handles only), so on such browsers
  // every OPFS save used to fail with a raw TypeError while
  // the destination select kept offering OPFS. Probe once:
  // when writing is unsupported the effective destination
  // routes to files and the select stops offering OPFS
  // (reads from OPFS are unaffected and stay available).
  const [opfsWriteSupport] = React.useState(() => probeOpfsWriteSupport());
  const bakeDestEffective: 'file' | 'opfs' = bakeDest === 'opfs' && !opfsWriteSupport.supported ? 'file' : bakeDest;
  const [heldV21, setHeldV21] = React.useState<{ manifest: BakeV21Manifest; sourceName: string } | null>(null);
  // PRT (stage 3, slice S3): one PRT file holds one frame,
  // so export names a single frame of the held cache.
  const [prtFrame, setPrtFrame] = React.useState(0);
  const [prtStatus, setPrtStatus] = React.useState('');
  // Alembic (stage 3, slice S4): one .abc file holds the
  // whole sequence, so export needs no frame choice.
  const [abcStatus, setAbcStatus] = React.useState('');
  // Mesh series (stage 3, slice S5): one mesh document
  // per frame, packed into one ZIP; the only choice is
  // the document format (OBJ / STL, as in the single-frame
  // mesh export).
  const [meshFormat, setMeshFormat] = React.useState<MeshSeriesFormat>('obj');
  const [meshStatus, setMeshStatus] = React.useState('');
  // Skinning (stage 3, slice S6): the held cache's frames
  // become isosurface meshes (density field rebuilt on the
  // CPU from the cached positions, lib/stateCacheSkinning
  // .ts) and download as one ZIP. The parameters live in
  // config keys (stateCacheSkinning* + the SPH / bounds
  // keys), edited below like the retimer's keys.
  const [skinFormat, setSkinFormat] = React.useState<SkinningFormat>('obj');
  const [skinStatus, setSkinStatus] = React.useState('');
  // Trail geometry (stage 3, slice S7): each particle's
  // trajectory is reconstructed from the held cache's
  // frame sequence and swept into a tube, one document
  // per particle in one ZIP (lib/stateCacheTrailGeometry
  // .ts). The parameters live in config keys
  // (stateCacheTrail*), edited below like the skinning
  // keys.
  const [trailFormat, setTrailFormat] = React.useState<TrailGeometryFormat>('obj');
  const [trailStatus, setTrailStatus] = React.useState('');
  // Checkpoint (RealFlow option 4): the complete resume
  // state in the bake v2.1 checkpoint format, through
  // lib/gpgpuCheckpointBridge.ts. Panel-local state only —
  // no config keys. The held bytes are this session's
  // restore source; the destination follows the section's
  // existing selector above (file download / OPFS).
  const [ckptHeld, setCkptHeld] = React.useState<{ bytes: Uint8Array; summary: CheckpointSummary } | null>(null);
  const [ckptStatus, setCkptStatus] = React.useState('');
  const [ckptOpfsFrames, setCkptOpfsFrames] = React.useState<number[]>([]);
  const fileRef = React.useRef<HTMLInputElement | null>(null);
  const prtFileRef = React.useRef<HTMLInputElement | null>(null);
  const edition = stateCacheEditionForPublicLibrary(isPublicLibrary);
  const exportAllowed = stateCacheExportAllowed(edition);

  const holdCache = (cache: Parameters<typeof setHeldStateCache>[0], sourceName: string) => {
    setHeldStateCache(cache, sourceName);
    const next = getHeldStateCache();
    setHeld(next);
    // The most-solved frame is the natural resume point.
    setInitFrame(cache.manifest.frameCount - 1);
    setPrtFrame(cache.manifest.frameCount - 1);
    setInitStatus('');
    setPrtStatus('');
    setAbcStatus('');
    setMeshStatus('');
    setSkinStatus('');
    setTrailStatus('');
    return next;
  };

  const holdCacheV2 = (cache: Parameters<typeof setHeldStateCacheV2>[0], sourceName: string) => {
    setHeldStateCacheV2(cache, sourceName);
    const next = getHeldStateCacheV2();
    setHeldV2(next);
    // Same resume-point convention as the v1 hold.
    setInitFrameV2(cache.manifest.frameCount - 1);
    setInitStatusV2('');
    // The dedicated playback path presents this same held
    // cache: (re)point its store. Pointing stops any active
    // presentation and resets the frame position (the
    // store's own discipline), mirrored here.
    setStateCachePlaybackCache(cache, sourceName);
    // The dedicated playback path presents the most
    // recently held bake: a v2 hold supersedes a v2.1 one.
    clearBakeV21PlaybackCache();
    setHeldV21(null);
    setPlaybackFrame(0);
    setPlaybackActive(false);
    setPlaybackStatus('');
    return next;
  };

  // Bake wiring: hold a v2.1 bake for the dedicated
  // playback path (streamed; the v2 playback store is
  // cleared so the path presents this bake).
  const holdV21 = (manifest: BakeV21Manifest, source: BakeV21ChunkSource, sourceName: string, activity?: BakeV21ActivitySpec) => {
    setBakeV21PlaybackCache(manifest, source, sourceName, activity, { applyActivity: playbackActivityApply });
    clearStateCachePlaybackCache();
    setHeldV21({ manifest, sourceName });
    setPlaybackFrame(0);
    setPlaybackActive(false);
    setPlaybackStatus('');
  };

  // Activity wiring (4D unit 3): flipping the apply choice
  // while a v2.1 bake is held re-points its player with the
  // new choice. The store stops any active presentation
  // and resets the frame position (its own discipline for
  // a re-point), mirrored here like holdCacheV2 mirrors a
  // re-point.
  const handlePlaybackActivityApplyChange = (apply: boolean) => {
    setPlaybackActivityApply(apply);
    if (heldV21) {
      setBakeV21PlaybackApplyActivity(apply);
      setPlaybackFrame(0);
      setPlaybackActive(false);
      setPlaybackStatus('');
    }
  };

  const handlePlaybackFrameChange = async (frameIndex: number) => {
    setPlaybackFrame(frameIndex);
    if (heldV21) {
      // v2.1: preparing the frame is the async step (chunk
      // read + decode through the stream player).
      const result = await prepareBakeV21PlaybackFrame(frameIndex);
      if (!result.ok) {
        setPlaybackStatus(t('play.tools.frameSetFailed', { error: result.error }));
        return;
      }
      if (getBakeV21Playback()?.active) {
        setPlaybackStatus(t('play.tools.playbackShowingFrameV21', { frame: result.frameIndex }));
      }
      return;
    }
    const result = setStateCachePlaybackFrameIndex(frameIndex);
    if (!result.ok) {
      setPlaybackStatus(t('play.tools.frameSetFailed', { error: result.error }));
      return;
    }
    if (getStateCachePlayback()?.active) {
      setPlaybackStatus(t('play.tools.playbackShowingFrame', { frame: result.frameIndex }));
    }
  };

  const handleStartPlayback = async () => {
    if (heldV21) {
      const result = await startBakeV21Playback({
        frameIndex: playbackFrame,
        targetTexSize: getTexSize(config.gpgpuCount),
      });
      if (!result.ok) {
        setPlaybackActive(false);
        setPlaybackStatus(t('play.tools.playbackFailed', { error: result.error }));
        return;
      }
      setPlaybackActive(true);
      setPlaybackStatus(
        t('play.tools.playbackStartedV21', { frame: result.frameIndex }),
      );
      return;
    }
    const result = startStateCachePlayback({
      frameIndex: playbackFrame,
      targetTexSize: getTexSize(config.gpgpuCount),
    });
    if (!result.ok) {
      setPlaybackActive(false);
      setPlaybackStatus(t('play.tools.playbackFailed', { error: result.error }));
      return;
    }
    setPlaybackActive(true);
    setPlaybackStatus(
      t('play.tools.playbackStarted', { frame: result.frameIndex }),
    );
  };

  const handleStopPlayback = () => {
    stopStateCachePlayback();
    setPlaybackActive(false);
    setPlaybackStatus(t('play.tools.playbackStopped'));
  };

  const handleApplyInitialState = () => {
    const result = applyHeldStateCacheFrameAsInitialState({ frameIndex: initFrame });
    if (!result.ok) {
      setInitStatus(t('play.tools.applyFailed', { error: result.error }));
      return;
    }
    setInitStatus(
      t('play.tools.initialStateApplied', { frame: result.frameIndex }),
    );
  };

  const handleApplyInitialStateV2 = () => {
    const result = applyHeldStateCacheFrameV2AsInitialState({ frameIndex: initFrameV2 });
    if (!result.ok) {
      setInitStatusV2(t('play.tools.applyFailed', { error: result.error }));
      return;
    }
    setInitStatusV2(
      t('play.tools.initialStateAppliedV2', { frame: result.frameIndex }),
    );
  };

  const handlePrtExport = async () => {
    const current = getHeldStateCache();
    if (!current || busy) return;
    setBusy(true);
    try {
      const result = await buildPrtFileForFrame(current.cache, prtFrame, edition);
      if (!result.ok) {
        setPrtStatus(t('play.tools.exportFailed', { error: result.error }));
        return;
      }
      download(result.fileName, new Blob([result.buffer], { type: 'application/octet-stream' }));
      setPrtStatus(
        t('play.tools.prtExported', { frame: prtFrame, fileName: result.fileName }),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleAlembicExport = () => {
    const current = getHeldStateCache();
    if (!current || busy) return;
    const result = buildAlembicFile(current.cache, edition);
    if (!result.ok) {
      setAbcStatus(t('play.tools.exportFailed', { error: result.error }));
      return;
    }
    download(result.fileName, new Blob([result.buffer], { type: 'application/octet-stream' }));
    setAbcStatus(
      t('play.tools.alembicExported', { frameCount: current.cache.manifest.frameCount, fileName: result.fileName }),
    );
  };

  const handleMeshSeriesExport = async () => {
    const current = getHeldStateCache();
    if (!current || busy) return;
    setBusy(true);
    try {
      const result = await buildStateCacheMeshSeriesZip(current.cache, { format: meshFormat, edition });
      if (!result.ok) {
        setMeshStatus(t('play.tools.exportFailed', { error: result.error }));
        return;
      }
      download(result.fileName, new Blob([result.buffer], { type: 'application/zip' }));
      setMeshStatus(
        t('play.tools.meshSeriesExported', { fileCount: result.fileCount, fileName: result.fileName, totalVertices: result.totalVertices.toLocaleString(), totalFaces: result.totalFaces.toLocaleString(), format: meshFormat.toUpperCase() }),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSkinningExport = async () => {
    const current = getHeldStateCache();
    if (!current || busy) return;
    const resolved = resolveStateCacheSkinningFromConfig(config);
    if (!resolved.ok) {
      setSkinStatus(t('play.tools.exportFailed', { error: resolved.error }));
      return;
    }
    setBusy(true);
    try {
      const result = await buildStateCacheSkinningSeriesZip(current.cache, resolved.params, { format: skinFormat, edition });
      if (!result.ok) {
        setSkinStatus(t('play.tools.exportFailed', { error: result.error }));
        return;
      }
      download(result.fileName, new Blob([result.buffer], { type: 'application/zip' }));
      setSkinStatus(
        t('play.tools.skinningExported', { fileCount: result.fileCount, fileName: result.fileName, totalVertices: result.totalVertices.toLocaleString(), totalFaces: result.totalFaces.toLocaleString(), format: skinFormat.toUpperCase() }),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleTrailExport = async () => {
    const current = getHeldStateCache();
    if (!current || busy) return;
    const resolved = resolveStateCacheTrailFromConfig(config);
    if (!resolved.ok) {
      setTrailStatus(t('play.tools.exportFailed', { error: resolved.error }));
      return;
    }
    setBusy(true);
    try {
      const result = await buildStateCacheTrailGeometryZip(current.cache, resolved.params, { format: trailFormat, edition });
      if (!result.ok) {
        setTrailStatus(t('play.tools.exportFailed', { error: result.error }));
        return;
      }
      download(result.fileName, new Blob([result.buffer], { type: 'application/zip' }));
      const windowNote = result.window.framesUsed < result.window.framesTotal
        ? t('play.tools.trailWindowRecent', { used: result.window.framesUsed, start: result.window.windowStartFrame })
        : t('play.tools.trailWindowAll', { total: result.window.framesTotal });
      setTrailStatus(
        t('play.tools.trailExported', { fileCount: result.fileCount, fileName: result.fileName, totalVertices: result.totalVertices.toLocaleString(), totalFaces: result.totalFaces.toLocaleString(), format: trailFormat.toUpperCase(), windowNote }),
      );
    } finally {
      setBusy(false);
    }
  };

  const handlePrtFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files: { name: string; buffer: ArrayBuffer }[] = [];
    for (const file of Array.from(fileList)) {
      files.push({ name: file.name, buffer: await file.arrayBuffer() });
    }
    // PRT carries no frame rate; the fps field above is
    // what the imported cache is stamped with.
    const loaded = await decodePrtFiles(files, { fps });
    if (!loaded.ok) {
      setPrtStatus(t('play.tools.loadFailed', { message: loaded.error }));
      return;
    }
    holdCache(loaded.cache, t('play.tools.sourceLoadedPrt'));
    const notes: string[] = [];
    if (loaded.report.droppedChannels.length > 0) {
      notes.push(t('play.tools.prtDroppedChannels', { list: loaded.report.droppedChannels.map((d) => t('play.tools.channelNoteItem', { name: d.name, reason: d.reason })).join(t('play.tools.listSeparator')) }));
    }
    if (loaded.report.convertedChannels.length > 0) {
      notes.push(t('play.tools.prtConvertedChannels', { list: loaded.report.convertedChannels.map((c) => t('play.tools.channelConvertedItem', { name: c.name, fromType: c.fromType })).join(t('play.tools.listSeparator')) }));
    }
    if (loaded.report.filledChannels.length > 0) {
      notes.push(t('play.tools.prtFilledChannels', { list: loaded.report.filledChannels.join(t('play.tools.listSeparator')) }));
    }
    const converted = stateCacheToPointCacheData(loaded.cache);
    if (!converted.ok) {
      setPrtStatus(t('play.tools.loadedButCannotPlay', { error: converted.error, notesSuffix: notes.length > 0 ? ` ${notes.join(' ')}` : '' }));
      return;
    }
    setPointCache(converted.data, 'PRT');
    setPrtStatus(
      t('play.tools.prtLoaded', { count: loaded.cache.manifest.count.toLocaleString(), frameCount: loaded.cache.manifest.frameCount, notesSuffix: notes.length > 0 ? ` ${notes.join(' ')}` : '' }),
    );
  };

  const download = (name: string, blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const describeCkptSummary = (summary: CheckpointSummary) =>
    t('play.tools.ckptSummary', { frameIndex: summary.frameIndex, totalSubsteps: summary.totalSubsteps, simTime: summary.simTimeSec.toFixed(3), particleCount: summary.particleCount.toLocaleString(), sections: summary.sections.join(t('global.gpgpuForcesMorph.fieldSeparator')), byteLength: summary.byteLength.toLocaleString() });

  const handleCheckpointSave = async () => {
    if (busy) return;
    const saved = saveLiveCheckpoint();
    if (!saved.ok) {
      setCkptStatus(t('play.tools.saveFailed', { error: saved.error }));
      return;
    }
    setCkptHeld({ bytes: saved.bytes, summary: saved.summary });
    if (bakeDestEffective === 'opfs') {
      const outcome = await attemptOpfsSave(opfsWriteSupport, async () => {
        const store = await openBakeV21OpfsStore(BAKE_V21_OPFS_BAKE_ID);
        await store.writeCheckpoint(saved.summary.frameIndex, saved.bytes);
        return store;
      });
      if (outcome.route === 'opfs') {
        setCkptOpfsFrames(await outcome.value.listCheckpoints());
        setCkptStatus(t('play.tools.ckptSavedOpfs', { summary: describeCkptSummary(saved.summary) }));
        return;
      }
      // OPFS-FIX (plan B): a failed OPFS write falls back to
      // the file save instead of stranding the checkpoint on
      // a status line — the bytes download as a file, and the
      // held copy above stays either way. The status keeps
      // the failure (and its reason) visible.
      download(
        `checkpoint_frame${saved.summary.frameIndex}.bin`,
        new Blob([saved.bytes as BlobPart], { type: 'application/octet-stream' }),
      );
      setCkptStatus(outcome.reason === 'write-failed'
        ? t('play.tools.ckptOpfsFallbackSaved', { error: outcome.error instanceof Error ? outcome.error.message : String(outcome.error) })
        : t('play.tools.ckptOpfsUnsupportedSaved'));
      return;
    }
    download(
      `checkpoint_frame${saved.summary.frameIndex}.bin`,
      new Blob([saved.bytes as BlobPart], { type: 'application/octet-stream' }),
    );
    // OPFS-FIX (plan A): OPFS was the chosen destination but
    // this environment cannot write to it, so the save was
    // rerouted to a file above — the status says so instead
    // of reading as an ordinary file save.
    setCkptStatus(bakeDest === 'opfs' && !opfsWriteSupport.supported
      ? t('play.tools.ckptOpfsUnsupportedSaved')
      : t('play.tools.ckptSaved', { summary: describeCkptSummary(saved.summary) }));
  };

  const handleCheckpointRestore = () => {
    if (!ckptHeld) return;
    const restored = restoreLiveCheckpoint(ckptHeld.bytes, 'panel-checkpoint');
    if (!restored.ok) {
      setCkptStatus(t('play.tools.restoreFailed', { error: restored.error }));
      return;
    }
    setCkptStatus(t('play.tools.ckptRestored', { summary: describeCkptSummary(restored.summary) }));
  };

  const handleCheckpointRestoreOpfs = async () => {
    if (busy) return;
    try {
      const store = await openBakeV21OpfsStore(BAKE_V21_OPFS_BAKE_ID);
      const frames = await store.listCheckpoints();
      setCkptOpfsFrames(frames);
      if (frames.length === 0) {
        setCkptStatus(t('play.tools.ckptOpfsEmpty'));
        return;
      }
      const frame = frames[frames.length - 1];
      const bytes = await store.readCheckpoint(frame);
      const restored = restoreLiveCheckpoint(bytes, `opfs-checkpoint-${frame}`);
      if (!restored.ok) {
        setCkptStatus(t('play.tools.restoreFailed', { error: restored.error }));
        return;
      }
      setCkptHeld({ bytes, summary: restored.summary });
      setCkptStatus(t('play.tools.ckptRestoredOpfs', { frame, summary: describeCkptSummary(restored.summary) }));
    } catch (err) {
      setCkptStatus(t('play.tools.ckptOpfsRestoreFailed', { error: err instanceof Error ? err.message : String(err) }));
    }
  };

  const handleCapture = async () => {
    if (busy) return;
    setBusy(true);
    try {
      setProgress('');
      setStatus(t('play.tools.captureInProgress'));
      // Bake v2 wiring: while the Orient channel is enabled,
      // the capture assembles and saves as v2 (posture channel
      // + provenance, lib/gpgpuStateCacheV2.ts) instead of v1.
      // Panel v2 wiring: the take is also held in the v2 held
      // store, so it can be applied back WITH its posture
      // through the Initial State (v2) block below; the v1
      // held store and every derived exporter keep consuming
      // the v1 shape and are not touched by a v2 take. If
      // Orient was enabled but no posture reached the
      // snapshots, the take is refused rather than saved as a
      // file silently missing the channel. With Orient off,
      // the v1 flow below runs verbatim.
      if (orientChannelActive(config)) {
        const provenance = buildStateCacheCaptureProvenance({
          settingsSnapshot: config,
          seed: config.gpgpuSeed,
          generatorVersion: KALOKAGATHIA_APP_VERSION,
        });
        // A-5 thinning: the v2 file stores only the scene's
        // valid particles — the authored count clamped to the
        // pool, the same number applyLodPolicy draws — instead
        // of the whole texSize pool. When the authored count
        // fills the pool the assembly omits the declaration
        // and the file is the legacy shape.
        const captureTexSize = getTexSize(config.gpgpuCount);
        const captureValidCount = Math.min(
          Math.max(1, Math.floor(config.gpgpuCount)),
          captureTexSize * captureTexSize,
        );
        // Bake wiring: the v2.1 save assembles the same take
        // with the chunked streaming format instead of the v2
        // envelope, and lands in files (manifest + chunk
        // files) or in OPFS (generation-committed), as the
        // section's format / destination selects name. The
        // take is held for the dedicated playback path through
        // the stream player either way.
        if (bakeFormat === 'v21') {
          const resultV21 = await runStateCacheCaptureJobV21(
            { fps, frames, warmupFrames, edition, provenance, validCount: captureValidCount, deriveActivity: bakeActivityDerive },
            (done, total) => setProgress(`${done} / ${total}`),
          );
          setBusy(false);
          setProgress('');
          if (!resultV21.ok) {
            setStatus(t('play.tools.captureFailed', { error: resultV21.error }));
            return;
          }
          if (!resultV21.manifest.orientation) {
            setStatus(t('play.tools.captureNoOrientation'));
            return;
          }
          const filesV21 = buildStateCacheFilesV21(resultV21.manifest, resultV21.binary, BAKE_V21_FILES_FRAMES_PER_CHUNK, resultV21.activity);
          const chunkBytes = filesV21.chunkFiles.map((c) => c.bytes);
          // OPFS-FIX (plan B): the file landing is shared by
          // the plain file destination and every OPFS fallback
          // below — the take downloads AND is held, so a
          // failed or refused OPFS save never costs a
          // re-capture.
          const saveV21ToFiles = () => {
            downloadBakeV21FileSet(filesV21, download);
            holdV21(resultV21.manifest, memoryChunkSource(chunkBytes), t('play.tools.sourceCapturedBakeV21'), resultV21.activity);
          };
          if (bakeDestEffective === 'opfs') {
            try {
              const estimate = await navigator.storage.estimate();
              const totalBytes = chunkBytes.reduce((a, c) => a + c.byteLength, 0);
              const verdict = checkBakeV21Quota(
                { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0 },
                totalBytes,
              );
              if (verdict.pausedQuotaLow) {
                saveV21ToFiles();
                setStatus(t('play.tools.captureV21OpfsQuotaFallbackSaved', { count: resultV21.manifest.count.toLocaleString(), frameCount: resultV21.manifest.frameCount, chunkCount: chunkBytes.length, remainingMb: Math.floor(verdict.remainingBytes / 1024 / 1024).toLocaleString(), requiredMb: Math.floor(totalBytes / 1024 / 1024).toLocaleString() }));
                return;
              }
              const outcome = await attemptOpfsSave(opfsWriteSupport, async () => {
                const store = await openBakeV21OpfsStore(BAKE_V21_OPFS_BAKE_ID);
                return commitBakeV21Generation(store, {
                  chunks: new Map(chunkBytes.map((bytes, i) => [i, bytes] as [number, Uint8Array])),
                  committedFrames: resultV21.manifest.frameCount,
                  chunkCount: chunkBytes.length,
                  framesPerChunk: BAKE_V21_FILES_FRAMES_PER_CHUNK,
                  v21Manifest: resultV21.manifest,
                  activity: filesV21.activityFile?.bytes,
                });
              });
              if (outcome.route === 'opfs') {
                holdV21(resultV21.manifest, memoryChunkSource(chunkBytes), t('play.tools.sourceCapturedBakeV21Opfs'), resultV21.activity);
                setStatus(
                  t('play.tools.captureV21OpfsSaved', { count: resultV21.manifest.count.toLocaleString(), frameCount: resultV21.manifest.frameCount, generation: outcome.value.generation, chunkCount: chunkBytes.length }),
                );
                return;
              }
              saveV21ToFiles();
              setStatus(outcome.reason === 'write-failed'
                ? t('play.tools.captureV21OpfsFallbackSaved', { count: resultV21.manifest.count.toLocaleString(), frameCount: resultV21.manifest.frameCount, chunkCount: chunkBytes.length, error: outcome.error instanceof Error ? outcome.error.message : String(outcome.error) })
                : t('play.tools.captureV21OpfsUnsupportedSaved', { count: resultV21.manifest.count.toLocaleString(), frameCount: resultV21.manifest.frameCount, chunkCount: chunkBytes.length }));
            } catch (error) {
              // The pre-write steps themselves failed (storage
              // estimate above all): same landing as a failed
              // write — files + the held take, reason shown.
              saveV21ToFiles();
              setStatus(t('play.tools.captureV21OpfsFallbackSaved', { count: resultV21.manifest.count.toLocaleString(), frameCount: resultV21.manifest.frameCount, chunkCount: chunkBytes.length, error: error instanceof Error ? error.message : String(error) }));
            }
            return;
          }
          saveV21ToFiles();
          // OPFS-FIX (plan A): same reroute note as the
          // checkpoint side — OPFS chosen but not writable
          // here, so the take landed in files (and is held).
          setStatus(bakeDest === 'opfs' && !opfsWriteSupport.supported
            ? t('play.tools.captureV21OpfsUnsupportedSaved', { count: resultV21.manifest.count.toLocaleString(), frameCount: resultV21.manifest.frameCount, chunkCount: chunkBytes.length })
            : t('play.tools.captureV21Saved', { count: resultV21.manifest.count.toLocaleString(), frameCount: resultV21.manifest.frameCount, chunkCount: filesV21.chunkFiles.length }),
          );
          return;
        }
        const resultV2 = await runStateCacheCaptureJobV2(
          { fps, frames, warmupFrames, edition, provenance, validCount: captureValidCount },
          (done, total) => setProgress(`${done} / ${total}`),
        );
        setBusy(false);
        setProgress('');
        if (!resultV2.ok) {
          setStatus(t('play.tools.captureFailed', { error: resultV2.error }));
          return;
        }
        if (!resultV2.cache.manifest.orientation) {
          setStatus(t('play.tools.captureNoOrientation'));
          return;
        }
        holdCacheV2(resultV2.cache, t('play.tools.sourceCapturedStateCacheV2'));
        const filesV2 = buildStateCacheFilesV2(resultV2.cache);
        download(filesV2.manifestFileName, new Blob([filesV2.manifestText], { type: 'application/json' }));
        download(filesV2.framesFileName, new Blob([filesV2.framesBuffer], { type: 'application/octet-stream' }));
        setStatus(
          t('play.tools.captureV2Saved', { count: resultV2.cache.manifest.count.toLocaleString(), frameCount: resultV2.cache.manifest.frameCount, validNote: resultV2.cache.manifest.validCount !== undefined ? t('play.tools.captureV2ValidNote', { validCount: resultV2.cache.manifest.validCount.toLocaleString() }) : '' }),
        );
        return;
      }
      const result = await runStateCacheCaptureJob(
        { fps, frames, warmupFrames, edition },
        (done, total) => setProgress(`${done} / ${total}`),
      );
      setProgress('');
      if (!result.ok) {
        setStatus(t('play.tools.captureFailed', { error: result.error }));
        return;
      }
      holdCache(result.cache, t('play.tools.sourceCapturedStateCache'));
      const files = buildStateCacheFiles(result.cache);
      download(files.manifestFileName, new Blob([files.manifestText], { type: 'application/json' }));
      download(files.framesFileName, new Blob([files.framesBuffer], { type: 'application/octet-stream' }));
      setStatus(
        t('play.tools.captureV1Saved', { count: result.cache.manifest.count.toLocaleString(), frameCount: result.cache.manifest.frameCount }),
      );
    } finally {
      setBusy(false);
      setProgress('');
    }
  };

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = new Map<string, ArrayBuffer>();
    for (const file of Array.from(fileList)) {
      files.set(file.name, await file.arrayBuffer());
    }
    // Panel v2 wiring: a v2 pair goes through the v2 loader
    // into the v2 held store (posture intact) and onto the
    // playback path through the v2→point-cache conversion.
    // Everything else — v1 pairs and anything unrecognised —
    // runs the v1 flow below verbatim (the v1 loader keeps
    // producing the refusal reasons for those).
    if (detectStateCacheFormat(files) === 'v2.1') {
      const loadedV21 = loadStateCacheFromFilesV21(files);
      if (!loadedV21.ok) {
        setStatus(t('play.tools.loadFailed', { message: loadedV21.error }));
        return;
      }
      holdV21(loadedV21.manifest, loadedV21.source, t('play.tools.sourceLoadedBakeV21'), loadedV21.activity);
      setStatus(
        t('play.tools.bakeV21Loaded', { count: loadedV21.manifest.count.toLocaleString(), frameCount: loadedV21.manifest.frameCount, fps: loadedV21.manifest.fps }),
      );
      return;
    }
    if (detectStateCacheFormat(files) === 'v2') {
      const loadedV2 = loadStateCacheFromFilesV2(files);
      if (!loadedV2.ok) {
        setStatus(t('play.tools.loadFailed', { message: loadedV2.error }));
        return;
      }
      // Held for the v2 initial-state path even when the
      // playback conversion below refuses (the same hold
      // discipline as the v1 flow below).
      holdCacheV2(loadedV2.cache, t('play.tools.sourceLoadedStateCacheV2'));
      const convertedV2 = stateCacheV2ToPointCacheData(loadedV2.cache);
      if (!convertedV2.ok) {
        setStatus(t('play.tools.loadedButCannotPlay', { error: convertedV2.error, notesSuffix: '' }));
        return;
      }
      setPointCache(convertedV2.data, t('play.tools.sourceStateCacheV2'));
      setStatus(
        t('play.tools.stateCacheV2Loaded', { count: loadedV2.cache.manifest.count.toLocaleString(), frameCount: loadedV2.cache.manifest.frameCount, fps: loadedV2.cache.manifest.fps, note: convertedV2.note }),
      );
      return;
    }
    const loaded = loadStateCacheFromFiles(files);
    if (!loaded.ok) {
      setStatus(t('play.tools.loadFailed', { message: loaded.error }));
      return;
    }
    // Held for Initial State (S1) even when the playback
    // conversion below refuses (the playback caps are the
    // point-cache consumer's, not the initial-state path's).
    holdCache(loaded.cache, t('play.tools.sourceLoadedStateCache'));
    const converted = stateCacheToPointCacheData(loaded.cache);
    if (!converted.ok) {
      setStatus(t('play.tools.loadedButCannotPlay', { error: converted.error, notesSuffix: '' }));
      return;
    }
    setPointCache(converted.data, t('play.tools.sourceStateCache'));
    setStatus(
      t('play.tools.stateCacheLoaded', { count: loaded.cache.manifest.count.toLocaleString(), frameCount: loaded.cache.manifest.frameCount, fps: loaded.cache.manifest.fps }),
    );
  };

  // Bake wiring: recover the adopted v2.1 generation from
  // OPFS and hold it for the dedicated playback path.
  const handleLoadOpfs = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const store = await openBakeV21OpfsStore(BAKE_V21_OPFS_BAKE_ID);
      const recovery = await recoverBakeV21(store, { discardOrphans: true });
      if (!recovery.adopted) {
        setStatus(t('play.tools.opfsNoBake'));
        return;
      }
      const adopted = recovery.adopted;
      // Activity (4D unit 2): a generation whose manifest
      // declares activity is held WITH its parsed spec; the
      // reader throws when the stored chunk is missing or
      // does not verify, and the refusal lands in the same
      // load-failed status as any other OPFS failure —
      // the bake is never held without its declared mask.
      const adoptedActivity = await readBakeV21OpfsActivity(store, adopted);
      holdV21(adopted.v21Manifest, opfsChunkSource(store, adopted.chunkCount), t('play.tools.sourceOpfsBakeV21'), adoptedActivity ?? undefined);
      setStatus(
        t('play.tools.opfsBakeLoaded', { count: adopted.v21Manifest.count.toLocaleString(), frameCount: adopted.v21Manifest.frameCount, fps: adopted.v21Manifest.fps, generation: adopted.generation }),
      );
    } catch (error) {
      setStatus(t('play.tools.opfsLoadFailed', { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      setBusy(false);
    }
  };

  const numberInputClass = 'w-20 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40 disabled:opacity-40';
  const selectClass = 'bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40 disabled:opacity-40';
  // The dedicated playback path presents the most recently
  // held bake, v2 or v2.1 (bake wiring).
  const playbackHeld = heldV21
    ? { sourceName: heldV21.sourceName, count: heldV21.manifest.count, frameCount: heldV21.manifest.frameCount, fps: heldV21.manifest.fps, texSize: heldV21.manifest.texSize, hasOrientation: !!heldV21.manifest.orientation, kind: 'v2.1' }
    : heldV2
      ? { sourceName: heldV2.sourceName, count: heldV2.cache.manifest.count, frameCount: heldV2.cache.manifest.frameCount, fps: heldV2.cache.manifest.fps, texSize: heldV2.cache.manifest.texSize, hasOrientation: !!heldV2.cache.manifest.orientation, kind: 'v2' }
      : null;

  return (
    <section>
      <SectionTitle icon={<Camera size={12} />}>{t('play.tools.stateCacheTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.tools.stateCacheDescription')}
      </p>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <label className="flex items-center gap-1 text-[10px] text-white/50">
          fps
          <input type="number" min={1} max={240} step={1} value={fps} disabled={busy}
            onChange={(event) => setFps(Number(event.target.value))} className={numberInputClass} />
        </label>
        <label className="flex items-center gap-1 text-[10px] text-white/50">
          {t('play.tools.frameCountLabel')}
          <input type="number" min={1} max={3600} step={1} value={frames} disabled={busy}
            onChange={(event) => setFrames(Number(event.target.value))} className={numberInputClass} />
        </label>
        <label className="flex items-center gap-1 text-[10px] text-white/50">
          {t('play.tools.warmupLabel')}
          <input type="number" min={0} max={3600} step={1} value={warmupFrames} disabled={busy}
            onChange={(event) => setWarmupFrames(Number(event.target.value))} className={numberInputClass} />
        </label>
        <label className="flex items-center gap-1 text-[10px] text-white/50">
          {t('play.tools.bakeFormatLabel')}
          <select value={bakeFormat} disabled={busy} onChange={(event) => setBakeFormat(event.target.value as 'v2' | 'v21')} className={selectClass}>
            <option value="v2">{t('play.tools.bakeFormatV2')}</option>
            <option value="v21">{t('play.tools.bakeFormatV21')}</option>
          </select>
        </label>
        <label className="flex items-center gap-1 text-[10px] text-white/50">
          {t('play.tools.bakeDestLabel')}
          <select value={bakeDest} disabled={busy} onChange={(event) => setBakeDest(event.target.value as 'file' | 'opfs')} className={selectClass}>
            <option value="file">{t('play.tools.bakeDestFile')}</option>
            <option value="opfs" disabled={!opfsWriteSupport.supported}>{t('play.tools.bakeDestOpfs')}</option>
          </select>
        </label>
        <label className="flex items-center gap-1 text-[10px] text-white/50">
          <input type="checkbox" checked={bakeActivityDerive} disabled={busy}
            onChange={(event) => setBakeActivityDerive(event.target.checked)} />
          {t('play.tools.bakeActivityDeriveLabel')}
        </label>
        <button
          onClick={() => void handleCapture()}
          disabled={busy || !exportAllowed}
          className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors"
        >
          {busy ? t('play.tools.capturing', { progress }) : t('play.tools.captureAndSave')}
        </button>
        <button
          onClick={() => fileRef.current?.click()}
          disabled={busy || isPublicLibrary}
          className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
        >
          {t('play.tools.loadStateCache')}
        </button>
        <button
          onClick={() => void handleLoadOpfs()}
          disabled={busy || isPublicLibrary}
          className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
        >
          {t('play.tools.loadFromOpfsV21')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,.bin"
          multiple
          className="hidden"
          onChange={(event) => {
            void handleFiles(event.target.files);
            event.target.value = '';
          }}
        />
      </div>
      {status && <p className="text-[11px] text-white/55">{status}</p>}
      {!opfsWriteSupport.supported && <p className="text-[11px] text-white/35 mt-1">{t('play.tools.bakeDestOpfsUnsupported')}</p>}
      {!exportAllowed && <p className="text-[11px] text-white/35 mt-1">{t('play.tools.stateCachePublicEditionNote')}</p>}
      {isPublicLibrary && <p className="text-[11px] text-white/35 mt-1">{t('play.tools.publicBuildUnavailable')}</p>}
      <div className="mt-5 border-t border-white/10 pt-4">
        <p className="text-[11px] font-bold text-white/70 mb-2">{t('play.tools.initialStateTitle')}</p>
        <p className="text-[11px] leading-relaxed text-white/45 mb-3">
          {t('play.tools.initialStateDescription')}
        </p>
        {held ? (
          <>
            <p className="text-[11px] text-white/55 mb-3">
              {t('play.tools.heldStateCacheLine', { sourceName: held.sourceName, count: held.cache.manifest.count.toLocaleString(), frameCount: held.cache.manifest.frameCount, fps: held.cache.manifest.fps, texSize: held.cache.manifest.texSize })}
            </p>
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <label className="flex items-center gap-1 text-[10px] text-white/50">
                {t('play.tools.frameLabel')}
                <input type="number" min={0} max={held.cache.manifest.frameCount - 1} step={1} value={initFrame} disabled={busy}
                  onChange={(event) => setInitFrame(Number(event.target.value))} className={numberInputClass} />
              </label>
              <button
                onClick={handleApplyInitialState}
                disabled={busy || isPublicLibrary}
                className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors"
              >
                {t('play.tools.applyFrameAsInitialState')}
              </button>
            </div>
          </>
        ) : (
          <p className="text-[11px] text-white/35 mb-3">{t('play.tools.noHeldStateCache')}</p>
        )}
        {initStatus && <p className="text-[11px] text-white/55">{initStatus}</p>}
      </div>
      <div className="mt-5 border-t border-white/10 pt-4">
        <p className="text-[11px] font-bold text-white/70 mb-2">{t('play.tools.initialStateV2Title')}</p>
        <p className="text-[11px] leading-relaxed text-white/45 mb-3">
          {t('play.tools.initialStateV2Description')}
        </p>
        {heldV2 ? (
          <>
            <p className="text-[11px] text-white/55 mb-3">
              {t('play.tools.heldStateCacheV2Line', { sourceName: heldV2.sourceName, count: heldV2.cache.manifest.count.toLocaleString(), frameCount: heldV2.cache.manifest.frameCount, fps: heldV2.cache.manifest.fps, texSize: heldV2.cache.manifest.texSize, orientation: heldV2.cache.manifest.orientation ? t('play.tools.orientationPresent') : t('settings.none') })}
            </p>
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <label className="flex items-center gap-1 text-[10px] text-white/50">
                {t('play.tools.frameLabel')}
                <input type="number" min={0} max={heldV2.cache.manifest.frameCount - 1} step={1} value={initFrameV2} disabled={busy}
                  onChange={(event) => setInitFrameV2(Number(event.target.value))} className={numberInputClass} />
              </label>
              <button
                onClick={handleApplyInitialStateV2}
                disabled={busy || isPublicLibrary}
                className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors"
              >
                {t('play.tools.applyFrameAsInitialStateV2')}
              </button>
            </div>
          </>
        ) : (
          <p className="text-[11px] text-white/35 mb-3">{t('play.tools.noHeldStateCacheV2')}</p>
        )}
        {initStatusV2 && <p className="text-[11px] text-white/55">{initStatusV2}</p>}
      </div>
      <div className="mt-5 border-t border-white/10 pt-4">
        <p className="text-[11px] font-bold text-white/70 mb-2">{t('play.tools.checkpointTitle')}</p>
        <p className="text-[11px] leading-relaxed text-white/45 mb-3">
          {t('play.tools.checkpointDescription')}
        </p>
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <button
            onClick={() => void handleCheckpointSave()}
            disabled={busy || isPublicLibrary}
            className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors"
          >
            {t('play.tools.ckptSaveButton')}
          </button>
          <button
            onClick={handleCheckpointRestore}
            disabled={busy || isPublicLibrary || !ckptHeld}
            className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
          >
            {t('play.tools.ckptRestoreButton')}
          </button>
          <button
            onClick={() => void handleCheckpointRestoreOpfs()}
            disabled={busy || isPublicLibrary}
            className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
          >
            {t('play.tools.ckptRestoreOpfsButton')}
          </button>
        </div>
        {ckptHeld ? (
          <p className="text-[11px] text-white/55 mb-3">
            {t('play.tools.ckptHeldLine', { summary: describeCkptSummary(ckptHeld.summary), orientation: ckptHeld.summary.hasOrientation ? t('play.tools.orientationPresent') : t('settings.none') })}
          </p>
        ) : (
          <p className="text-[11px] text-white/35 mb-3">{t('play.tools.noHeldCheckpoint')}</p>
        )}
        {ckptOpfsFrames.length > 0 && (
          <p className="text-[11px] text-white/55 mb-3">
            {t('play.tools.ckptOpfsList', { frames: ckptOpfsFrames.join(t('play.tools.listSeparator')) })}
          </p>
        )}
        {ckptStatus && <p className="text-[11px] text-white/55">{ckptStatus}</p>}
      </div>
      <div className="mt-5 border-t border-white/10 pt-4">
        <p className="text-[11px] font-bold text-white/70 mb-2">{t('play.tools.stateCachePlaybackTitle')}</p>
        <p className="text-[11px] leading-relaxed text-white/45 mb-3">
          {t('play.tools.stateCachePlaybackDescription')}
        </p>
        {playbackHeld ? (
          <>
            <p className="text-[11px] text-white/55 mb-3">
              {t('play.tools.playbackHeldLine', { sourceName: playbackHeld.sourceName, count: playbackHeld.count.toLocaleString(), frameCount: playbackHeld.frameCount, fps: playbackHeld.fps, texSize: playbackHeld.texSize, orientation: playbackHeld.hasOrientation ? t('play.tools.orientationPresent') : t('settings.none'), kind: playbackHeld.kind, activeNote: playbackActive ? t('play.tools.playbackActiveNote') : '' })}
            </p>
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <label className="flex items-center gap-1 text-[10px] text-white/50">
                {t('play.tools.frameLabel')}
                <input type="number" min={0} max={playbackHeld.frameCount - 1} step={1} value={playbackFrame} disabled={busy}
                  onChange={(event) => void handlePlaybackFrameChange(Number(event.target.value))} className={numberInputClass} />
              </label>
              {heldV21 && (
                <label className="flex items-center gap-1 text-[10px] text-white/50">
                  <input type="checkbox" checked={playbackActivityApply} disabled={busy}
                    onChange={(event) => handlePlaybackActivityApplyChange(event.target.checked)} />
                  {t('play.tools.playbackActivityApplyLabel')}
                </label>
              )}
              {playbackActive ? (
                <button
                  onClick={handleStopPlayback}
                  disabled={busy}
                  className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors"
                >
                  {t('play.tools.playbackStopButton')}
                </button>
              ) : (
                <button
                  onClick={() => void handleStartPlayback()}
                  disabled={busy || isPublicLibrary}
                  className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors"
                >
                  {t('play.tools.playbackShowFrameButton')}
                </button>
              )}
            </div>
          </>
        ) : (
          <p className="text-[11px] text-white/35 mb-3">{t('play.tools.noHeldPlaybackCache')}</p>
        )}
        {playbackStatus && <p className="text-[11px] text-white/55">{playbackStatus}</p>}
      </div>
      <div className="mt-5 border-t border-white/10 pt-4">
        <p className="text-[11px] font-bold text-white/70 mb-2">{t('play.tools.prtTitle')}</p>
        <p className="text-[11px] leading-relaxed text-white/45 mb-3">
          {t('play.tools.prtDescription')}
        </p>
        {held ? (
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <label className="flex items-center gap-1 text-[10px] text-white/50">
              {t('play.tools.frameLabel')}
              <input type="number" min={0} max={held.cache.manifest.frameCount - 1} step={1} value={prtFrame} disabled={busy}
                onChange={(event) => setPrtFrame(Number(event.target.value))} className={numberInputClass} />
            </label>
            <button
              onClick={() => void handlePrtExport()}
              disabled={busy || !exportAllowed}
              className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors"
            >
              {t('play.tools.prtSaveButton')}
            </button>
            <button
              onClick={() => prtFileRef.current?.click()}
              disabled={busy || isPublicLibrary}
              className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
            >
              {t('play.tools.prtLoadButton')}
            </button>
          </div>
        ) : (
          <>
            <p className="text-[11px] text-white/35 mb-3">{t('play.tools.noHeldStateCachePrt')}</p>
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <button
                onClick={() => prtFileRef.current?.click()}
                disabled={busy || isPublicLibrary}
                className="px-3 py-2 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
              >
                {t('play.tools.prtLoadButton')}
              </button>
            </div>
          </>
        )}
        <input
          ref={prtFileRef}
          type="file"
          accept=".prt"
          multiple
          className="hidden"
          onChange={(event) => {
            void handlePrtFiles(event.target.files);
            event.target.value = '';
          }}
        />
        {prtStatus && <p className="text-[11px] text-white/55">{prtStatus}</p>}
        {!exportAllowed && <p className="text-[11px] text-white/35 mt-1">{t('play.tools.prtPublicEditionNote')}</p>}
      </div>
      <div className="mt-5 border-t border-white/10 pt-4">
        <p className="text-[11px] font-bold text-white/70 mb-2">{t('play.tools.alembicTitle')}</p>
        <p className="text-[11px] leading-relaxed text-white/45 mb-3">
          {t('play.tools.alembicDescription')}
        </p>
        {held ? (
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <button
              onClick={handleAlembicExport}
              disabled={busy || !exportAllowed}
              className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors"
            >
              {t('play.tools.alembicSaveButton')}
            </button>
          </div>
        ) : (
          <p className="text-[11px] text-white/35 mb-3">{t('play.tools.noHeldStateCache')}</p>
        )}
        {abcStatus && <p className="text-[11px] text-white/55">{abcStatus}</p>}
        {!exportAllowed && <p className="text-[11px] text-white/35 mt-1">{t('play.tools.alembicPublicEditionNote')}</p>}
      </div>
      <div className="mt-5 border-t border-white/10 pt-4">
        <p className="text-[11px] font-bold text-white/70 mb-2">{t('play.tools.meshSeriesTitle')}</p>
        <p className="text-[11px] leading-relaxed text-white/45 mb-3">
          {t('play.tools.meshSeriesDescription')}
        </p>
        {held ? (
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <select
              value={meshFormat}
              onChange={(event) => setMeshFormat(event.target.value as MeshSeriesFormat)}
              disabled={busy}
              className="bg-white/5 border border-white/10 rounded px-2 py-2 text-[11px] outline-none focus:border-white/40 disabled:opacity-40"
            >
              <option value="obj" className="bg-neutral-900">{t('play.tools.formatObjSequence')}</option>
              <option value="stl" className="bg-neutral-900">{t('play.tools.formatStlSequence')}</option>
            </select>
            <button
              onClick={() => void handleMeshSeriesExport()}
              disabled={busy || !exportAllowed}
              className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors"
            >
              {t('play.tools.meshSeriesSaveButton')}
            </button>
          </div>
        ) : (
          <p className="text-[11px] text-white/35 mb-3">{t('play.tools.noHeldStateCache')}</p>
        )}
        {meshStatus && <p className="text-[11px] text-white/55">{meshStatus}</p>}
        {!exportAllowed && <p className="text-[11px] text-white/35 mt-1">{t('play.tools.meshSeriesPublicEditionNote')}</p>}
      </div>
      <div className="mt-5 border-t border-white/10 pt-4">
        <p className="text-[11px] font-bold text-white/70 mb-2">{t('play.tools.skinningTitle')}</p>
        <p className="text-[11px] leading-relaxed text-white/45 mb-3">
          {t('play.tools.skinningDescription')}
        </p>
        <Slider
          label={t('play.tools.skinningResolutionLabel')}
          value={config.stateCacheSkinningResolution}
          min={8}
          max={96}
          step={1}
          onChange={(v) => write('stateCacheSkinningResolution', v)}
        />
        <Slider
          label={t('play.tools.skinningIsoLevelLabel')}
          value={config.stateCacheSkinningIsoLevel}
          min={0.05}
          max={2}
          step={0.05}
          onChange={(v) => write('stateCacheSkinningIsoLevel', v)}
        />
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <label className="flex items-center gap-1 text-[10px] text-white/50">
            {t('play.tools.maxParticlesLabel')}
            <input type="number" min={1} step={1} value={config.stateCacheSkinningMaxParticles}
              onChange={(event) => write('stateCacheSkinningMaxParticles', Number(event.target.value))}
              className="w-24 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40" />
          </label>
        </div>
        {held && !resolveStateCacheSkinningFromConfig(config).ok && (
          <p className="text-[11px] text-red-300/90 mb-3">
            {t('play.tools.skinningApplyError', { error: (resolveStateCacheSkinningFromConfig(config) as { error: string }).error })}
          </p>
        )}
        {held ? (
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <select
              value={skinFormat}
              onChange={(event) => setSkinFormat(event.target.value as SkinningFormat)}
              disabled={busy}
              className="bg-white/5 border border-white/10 rounded px-2 py-2 text-[11px] outline-none focus:border-white/40 disabled:opacity-40"
            >
              <option value="obj" className="bg-neutral-900">{t('play.tools.formatObjSequence')}</option>
              <option value="stl" className="bg-neutral-900">{t('play.tools.formatStlSequence')}</option>
            </select>
            <button
              onClick={() => void handleSkinningExport()}
              disabled={busy || !exportAllowed}
              className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors"
            >
              {t('play.tools.skinningSaveButton')}
            </button>
          </div>
        ) : (
          <p className="text-[11px] text-white/35 mb-3">{t('play.tools.noHeldStateCache')}</p>
        )}
        {skinStatus && <p className="text-[11px] text-white/55">{skinStatus}</p>}
        {!exportAllowed && <p className="text-[11px] text-white/35 mt-1">{t('play.tools.skinningPublicEditionNote')}</p>}
      </div>
      <div className="mt-5 border-t border-white/10 pt-4">
        <p className="text-[11px] font-bold text-white/70 mb-2">{t('play.tools.trailTitle')}</p>
        <p className="text-[11px] leading-relaxed text-white/45 mb-3">
          {t('play.tools.trailDescription')}
        </p>
        <Slider
          label={t('play.tools.trailRadiusLabel')}
          value={config.stateCacheTrailRadius}
          min={0.1}
          max={20}
          step={0.1}
          onChange={(v) => write('stateCacheTrailRadius', v)}
        />
        <Slider
          label={t('play.tools.trailRadialSegmentsLabel')}
          value={config.stateCacheTrailRadialSegments}
          min={3}
          max={32}
          step={1}
          onChange={(v) => write('stateCacheTrailRadialSegments', v)}
        />
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <label className="flex items-center gap-1 text-[10px] text-white/50">
            {t('play.tools.maxParticlesLabel')}
            <input type="number" min={1} step={1} value={config.stateCacheTrailMaxParticles}
              onChange={(event) => write('stateCacheTrailMaxParticles', Number(event.target.value))}
              className="w-24 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40" />
          </label>
          <label className="flex items-center gap-1 text-[10px] text-white/50">
            {t('play.tools.trailMaxFramesLabel')}
            <input type="number" min={2} step={1} value={config.stateCacheTrailMaxFrames}
              onChange={(event) => write('stateCacheTrailMaxFrames', Number(event.target.value))}
              className="w-24 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40" />
          </label>
        </div>
        {held && !resolveStateCacheTrailFromConfig(config).ok && (
          <p className="text-[11px] text-red-300/90 mb-3">
            {t('play.tools.trailApplyError', { error: (resolveStateCacheTrailFromConfig(config) as { error: string }).error })}
          </p>
        )}
        {held ? (
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <select
              value={trailFormat}
              onChange={(event) => setTrailFormat(event.target.value as TrailGeometryFormat)}
              disabled={busy}
              className="bg-white/5 border border-white/10 rounded px-2 py-2 text-[11px] outline-none focus:border-white/40 disabled:opacity-40"
            >
              <option value="obj" className="bg-neutral-900">{t('play.tools.formatObjPerParticle')}</option>
              <option value="stl" className="bg-neutral-900">{t('play.tools.formatStlPerParticle')}</option>
            </select>
            <button
              onClick={() => void handleTrailExport()}
              disabled={busy || !exportAllowed}
              className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors"
            >
              {t('play.tools.trailSaveButton')}
            </button>
          </div>
        ) : (
          <p className="text-[11px] text-white/35 mb-3">{t('play.tools.noHeldStateCache')}</p>
        )}
        {trailStatus && <p className="text-[11px] text-white/55">{trailStatus}</p>}
        {!exportAllowed && <p className="text-[11px] text-white/35 mt-1">{t('play.tools.trailPublicEditionNote')}</p>}
      </div>
    </section>
  );
};

export const TextureThumb: React.FC<{ map: number[] }> = ({ map }) => {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const image = ctx.createImageData(TEXTURE_MAP_SIZE, TEXTURE_MAP_SIZE);
    for (let i = 0; i < TEXTURE_MAP_SIZE * TEXTURE_MAP_SIZE; i++) {
      const gray = Math.round(Math.min(1, Math.max(0, map[i] ?? 0)) * 255);
      image.data[i * 4] = gray;
      image.data[i * 4 + 1] = gray;
      image.data[i * 4 + 2] = gray;
      image.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
  }, [map]);
  return (
    <canvas
      ref={canvasRef}
      width={TEXTURE_MAP_SIZE}
      height={TEXTURE_MAP_SIZE}
      className="w-full aspect-square rounded bg-black border border-white/10"
      style={{ imageRendering: 'pixelated' }}
    />
  );
};

export const TexturePackSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
  isPublicLibrary: boolean;
}> = ({ config, updateConfig, isPublicLibrary }) => {
  const write = updateConfig as (key: keyof ParticleConfig, value: ParticleConfig[keyof ParticleConfig]) => void;
  const t = useT();
  const [layer, setLayer] = React.useState<2 | 3>(2);
  const [applied, setApplied] = React.useState('');
  // Phase AD: the cloud-noise tile is generated from the config
  // parameters (kind / period / octaves); every other tile is a
  // fixed pattern. The defaults reproduce the pre-AD noise map
  // bit-for-bit.
  const noiseParams = React.useMemo(
    () => ({ kind: config.textureNoiseKind, period: config.textureNoisePeriod, octaves: config.textureNoiseOctaves, seed: config.textureNoiseSeed }),
    [config.textureNoiseKind, config.textureNoisePeriod, config.textureNoiseOctaves, config.textureNoiseSeed],
  );
  const maps = React.useMemo(
    () => TEXTURE_DEFINITIONS.map((definition) => ({ definition, map: generateTextureMap(definition.id, noiseParams) })),
    [noiseParams],
  );

  const applyTexture = (id: string, map: number[]) => {
    getDataSourceUpdates(layer, map).forEach(([key, value]) => write(key, value));
    const definition = getTextureDefinition(id);
    setApplied(t('play.tools.textureApplied', { label: definition?.label ?? id, layer }));
  };

  return (
    <section>
      <SectionTitle icon={<Grid3x3 size={12} />}>{t('play.tools.texturePackTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.tools.texturePackDescription')}
      </p>
      <div className="flex items-center gap-2 mb-3">
        <select
          value={layer}
          onChange={(event) => setLayer(Number(event.target.value) as 2 | 3)}
          className="bg-white/5 border border-white/10 rounded px-2 py-2 text-xs outline-none focus:border-white/40"
        >
          <option value={2} className="bg-neutral-900">{t('play.tools.applyToLayer2')}</option>
          <option value={3} className="bg-neutral-900">{t('play.tools.applyToLayer3')}</option>
        </select>
        {applied && <p className="text-[11px] text-white/55">{applied}</p>}
      </div>
      <div className="mb-3 rounded border border-white/10 bg-black/20 p-2">
        <div className="mb-2 text-[9px] uppercase tracking-widest text-white/40">{t('play.tools.textureNoiseParamsHeading')}</div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={config.textureNoiseKind}
            onChange={(event) => write('textureNoiseKind', event.target.value as NoiseTextureKind)}
            disabled={isPublicLibrary}
            className="bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40 disabled:opacity-40"
          >
            <option value="value" className="bg-neutral-900">{t('play.tools.textureNoiseValue')}</option>
            <option value="ridge" className="bg-neutral-900">{t('play.tools.textureNoiseRidge')}</option>
            <option value="turbulence" className="bg-neutral-900">{t('play.tools.textureNoiseTurbulence')}</option>
          </select>
          <label className="flex items-center gap-1 text-[10px] text-white/50">
            {t('play.tools.textureNoisePeriod')}
            <input
              type="number"
              min={1}
              max={16}
              step={1}
              value={config.textureNoisePeriod}
              disabled={isPublicLibrary}
              onChange={(event) => write('textureNoisePeriod', Number(event.target.value))}
              className="w-14 bg-white/5 border border-white/10 rounded px-1.5 py-1 text-[11px] outline-none focus:border-white/40 disabled:opacity-40"
            />
          </label>
          <label className="flex items-center gap-1 text-[10px] text-white/50">
            {t('play.tools.textureNoiseOctaves')}
            <input
              type="number"
              min={1}
              max={5}
              step={1}
              value={config.textureNoiseOctaves}
              disabled={isPublicLibrary}
              onChange={(event) => write('textureNoiseOctaves', Number(event.target.value))}
              className="w-14 bg-white/5 border border-white/10 rounded px-1.5 py-1 text-[11px] outline-none focus:border-white/40 disabled:opacity-40"
            />
          </label>
          <label className="flex items-center gap-1 text-[10px] text-white/50">
            {t('play.tools.textureNoiseSeed')}
            <input
              type="number"
              min={0}
              max={999}
              step={1}
              value={config.textureNoiseSeed}
              disabled={isPublicLibrary}
              onChange={(event) => write('textureNoiseSeed', Number(event.target.value))}
              className="w-14 bg-white/5 border border-white/10 rounded px-1.5 py-1 text-[11px] outline-none focus:border-white/40 disabled:opacity-40"
            />
          </label>
        </div>
        <p className="mt-1 text-[10px] text-white/35">{t('play.tools.textureNoiseNote')}</p>
      </div>
      <div className="grid grid-cols-4 gap-2">
        {maps.map(({ definition, map }) => (
          <button
            key={definition.id}
            onClick={() => applyTexture(definition.id, map)}
            disabled={isPublicLibrary}
            title={definition.description}
            className="group text-left disabled:opacity-40"
          >
            <TextureThumb map={map} />
            <span className="block mt-1 text-[10px] text-white/60 group-hover:text-white transition-colors">
              {definition.label}
            </span>
          </button>
        ))}
      </div>
      {isPublicLibrary && <p className="text-[11px] text-white/35 mt-2">{t('play.tools.publicBuildUnavailable')}</p>}
      <p className="text-[10px] text-white/30 mt-2">
        {t('play.tools.dataCurrentSource', { layer, source: layer === 2 ? config.layer2Source : config.layer3Source, mapNote: (layer === 2 ? config.layer2MediaLumaMap : config.layer3MediaLumaMap).length > 0 ? t('play.tools.textureMapPresent') : '' })}
      </p>
    </section>
  );
};


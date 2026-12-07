import React from 'react';
import { SlidersHorizontal } from 'lucide-react';
import type { ParticleConfig } from '../types';
import { AI_PARAM_SPECS, AI_SPEC_BY_KEY } from '../lib/aiControlCatalog';
import { PARAMETER_CATALOG } from '../lib/parameterCatalog';
import { normalizeConfig } from '../lib/appStateConfigNormalization';
import {
  buildCellConfig,
  buildResultGrid,
  generateCells,
  WedgeQueue,
  type WedgeAxis,
  type WedgeCell,
  type WedgeDefinition,
  type WedgeQueueSnapshot,
} from '../lib/wedge';
import { computeFrameStats } from '../lib/wedgeFrameStats';
import {
  renderDeterministicSequence,
  type DeterministicRenderJob,
  type DeterministicSequencePart,
} from '../lib/deterministicRender';
import { useCpuFallback } from '../lib/cpuFallback';
import { KALOKAGATHIA_APP_VERSION } from './controlPanelPlayTabRender';
import { SectionTitle } from './controlPanelPlayTabShared';
import { getSnapshotDiff, setWedgeDiffFields } from './controlPanelProjectIOSnapshotDiff';
import { t, useT } from '../lib/i18n';

/**
 * Wedge (parameter sweep) section — Foundation Ki-12, UI stage.
 *
 * Session state only: no config keys are added. A sweep is
 * 1–2 axes over AI-catalog parameters; each cell applies its
 * patch onto the config captured at run start (through
 * normalizeConfig, the integration-side duty from the Ki-12
 * README), burns a short deterministic take, and records the
 * last frame's pixel statistics plus a thumbnail. Applying a
 * finished cell by hand goes through the same normalizeConfig
 * path. While a definition exists, its axis keys are
 * registered with the snapshot diff so A/B comparisons show
 * the swept parameters (see controlPanelProjectIOSnapshotDiff).
 * While the CPU fallback renderer is active, the WebGL scene
 * (and with it the deterministic renderer) is not mounted at
 * all, so starting or resuming a sweep is disabled with an
 * explanatory note instead of failing every cell.
 */

const selectClass = 'bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40 disabled:opacity-40';
const textInputClass = 'flex-1 min-w-[140px] bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40 disabled:opacity-40';
const buttonClass = 'bg-white/10 hover:bg-white/20 disabled:opacity-40 disabled:hover:bg-white/10 rounded px-3 py-1.5 text-[11px] font-bold transition-colors';
const RANGE_RE = /^\s*(-?[\d.]+)\s*\.\.\s*(-?[\d.]+)\s*(?::\s*(-?[\d.]+))?\s*$/;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function parseAxis(key: string, text: string): WedgeAxis {
  const spec = AI_SPEC_BY_KEY.get(key as keyof ParticleConfig);
  if (!spec) throw new Error(t('play.wedge.errUnknownKey', { key }));
  const trimmed = text.trim();
  if (!trimmed) throw new Error(t('play.wedge.errEmptyValue', { key }));
  if (spec.kind === 'number') {
    const range = RANGE_RE.exec(trimmed);
    if (range) {
      return {
        key,
        from: Number(range[1]),
        to: Number(range[2]),
        ...(range[3] !== undefined ? { step: Number(range[3]) } : {}),
      };
    }
    const values = trimmed.split(',').map((t) => Number(t.trim()));
    if (values.some((v) => !Number.isFinite(v))) throw new Error(t('play.wedge.errNotNumeric', { key }));
    return { key, values };
  }
  if (spec.kind === 'boolean') {
    const values = trimmed.split(',').map((part) => {
      const token = part.trim().toLowerCase();
      if (token === 'on' || token === 'true') return true;
      if (token === 'off' || token === 'false') return false;
      throw new Error(t('play.wedge.errBooleanFormat', { key }));
    });
    return { key, values };
  }
  return { key, values: trimmed.split(',').map((t) => t.trim()).filter((t) => t.length > 0) };
}

async function lastFrameBlob(parts: DeterministicSequencePart[]): Promise<Blob> {
  if (parts.length === 0) throw new Error(t('play.wedge.errNoRenderResult'));
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(parts[parts.length - 1].blob);
  const names = Object.keys(zip.files).filter((n) => n.endsWith('.png')).sort();
  if (names.length === 0) throw new Error(t('play.wedge.errNoFrames'));
  return zip.files[names[names.length - 1]].async('blob');
}

async function frameStatsFromBlob(blob: Blob): Promise<Record<string, number>> {
  const bmp = await createImageBitmap(blob);
  const targetW = 96;
  const targetH = Math.max(1, Math.round((bmp.height * targetW) / bmp.width));
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(t('play.wedge.errNo2dContext'));
  ctx.drawImage(bmp, 0, 0, targetW, targetH);
  bmp.close();
  return { ...computeFrameStats(ctx.getImageData(0, 0, targetW, targetH).data) };
}

/** How a cell waits for the deterministic render handler after a
 * config apply (poll interval / overall deadline). Applying a
 * config remounts the scene — and with it the deterministic render
 * manager — which unregisters the handler until the fresh mount
 * registers it again. The manager's own internal waits use a 10s
 * deadline; registration has to cover a full remount on a heavy
 * scene, so the deadline is three times that. When it expires the
 * cell fails with the timeout error below instead of the raw
 * not-ready error. */
const DETERMINISTIC_READY_TIMEOUT_MS = 30000;
const DETERMINISTIC_READY_POLL_MS = 50;

async function renderDeterministicSequenceWhenReady(
  job: DeterministicRenderJob,
): Promise<DeterministicSequencePart[]> {
  const deadline = Date.now() + DETERMINISTIC_READY_TIMEOUT_MS;
  for (;;) {
    try {
      return await renderDeterministicSequence(job, () => {});
    } catch (err) {
      // The not-ready throw happens before the sequence produces
      // anything (the handler check is its first step), so retrying
      // it is side-effect free. Any other error is the job's own
      // and propagates unchanged.
      if (!(err instanceof Error) || err.message !== 'deterministic renderer is not ready') throw err;
      if (Date.now() >= deadline) {
        throw new Error(
          `決定的レンダラの準備がタイムアウトしました（${DETERMINISTIC_READY_TIMEOUT_MS / 1000}秒待ってもハンドラが登録されませんでした）`,
        );
      }
      await delay(DETERMINISTIC_READY_POLL_MS);
    }
  }
}

const formatCellValue = (value: unknown): string => {
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  return String(value);
};

export const WedgeSection: React.FC<{
  config: ParticleConfig;
  onApplyConfig?: (config: ParticleConfig) => void;
}> = ({ config, onApplyConfig }) => {
  const t = useT();
  const [axisAKey, setAxisAKey] = React.useState<string>('opacity');
  const [axisAText, setAxisAText] = React.useState('0.3, 0.6, 1');
  const [useAxisB, setUseAxisB] = React.useState(false);
  const [axisBKey, setAxisBKey] = React.useState<string>('baseSize');
  const [axisBText, setAxisBText] = React.useState('0.5, 1');
  const [status, setStatus] = React.useState('');
  const [cells, setCells] = React.useState<WedgeCell[]>([]);
  const [runBase, setRunBase] = React.useState<ParticleConfig | null>(null);
  const [snap, setSnap] = React.useState<WedgeQueueSnapshot | null>(null);
  const [thumbs, setThumbs] = React.useState<Record<number, string>>({});
  const [selected, setSelected] = React.useState<number[]>([]);
  const queueRef = React.useRef<WedgeQueue | null>(null);
  const cpuFallback = useCpuFallback();
  const runBaseRef = React.useRef<ParticleConfig | null>(null);
  const thumbsRef = React.useRef<Record<number, string>>({});
  const running = snap?.state === 'running';

  const axisKeys = React.useMemo(() => {
    const keys = [axisAKey, ...(useAxisB ? [axisBKey] : [])];
    return [...new Set(keys)];
  }, [axisAKey, axisBKey, useAxisB]);

  // Keep the snapshot diff aware of the swept axes so the
  // Compare view names them (Ki-12 diff extension).
  React.useEffect(() => {
    setWedgeDiffFields(axisKeys.map((key) => ({
      key: key as keyof ParticleConfig,
      label: PARAMETER_CATALOG.find((entry) => entry.key === key)?.label ?? key,
    })));
    return () => setWedgeDiffFields([]);
  }, [axisKeys]);

  React.useEffect(() => () => {
    for (const url of Object.values(thumbsRef.current)) URL.revokeObjectURL(url);
  }, []);

  const buildDefinition = (): { def: WedgeDefinition; preview: WedgeCell[] } => {
    const axes = [parseAxis(axisAKey, axisAText), ...(useAxisB ? [parseAxis(axisBKey, axisBText)] : [])];
    const def: WedgeDefinition = { baseSeed: 1, axes };
    return { def, preview: generateCells(def, AI_SPEC_BY_KEY) };
  };

  const previewCount = React.useMemo(() => {
    try {
      return buildDefinition().preview.length;
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [axisAKey, axisAText, axisBKey, axisBText, useAxisB]);

  const runCell = async (cell: WedgeCell): Promise<Record<string, number>> => {
    const base = runBaseRef.current;
    if (!base || !onApplyConfig) throw new Error(t('play.wedge.errNoApplyTarget'));
    const cellConfig = normalizeConfig(
      buildCellConfig(base as unknown as Record<string, unknown>, cell) as unknown as Partial<ParticleConfig>,
    );
    onApplyConfig(cellConfig);
    // The config flush remounts the scene — and with it the
    // deterministic render manager — so wait for the manager's
    // handler to be registered again instead of racing a fixed
    // delay (see renderDeterministicSequenceWhenReady).
    const parts = await renderDeterministicSequenceWhenReady(
      { fps: 30, frames: 4, warmupFrames: 4, appVersion: KALOKAGATHIA_APP_VERSION },
    );
    const blob = await lastFrameBlob(parts);
    const stats = await frameStatsFromBlob(blob);
    const url = URL.createObjectURL(blob);
    setThumbs((prev) => {
      const next = { ...prev, [cell.index]: url };
      thumbsRef.current = next;
      return next;
    });
    return stats;
  };

  const driveQueue = async (queue: WedgeQueue) => {
    const poller = window.setInterval(() => setSnap(queue.snapshot()), 400);
    try {
      await queue.start();
    } finally {
      window.clearInterval(poller);
      setSnap(queue.snapshot());
      // Restore the config the sweep started from.
      if (runBaseRef.current && onApplyConfig) onApplyConfig(runBaseRef.current);
    }
  };

  const handleStart = async () => {
    if (!onApplyConfig) return;
    let built: { def: WedgeDefinition; preview: WedgeCell[] };
    try {
      built = buildDefinition();
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
      return;
    }
    for (const url of Object.values(thumbsRef.current)) URL.revokeObjectURL(url);
    thumbsRef.current = {};
    setThumbs({});
    setSelected([]);
    runBaseRef.current = config;
    setRunBase(config);
    setCells(built.preview);
    const queue = new WedgeQueue(built.preview, runCell);
    queueRef.current = queue;
    setSnap(queue.snapshot());
    setStatus(t('play.wedge.statusStarting', { count: built.preview.length }));
    await driveQueue(queue);
    const done = queue.snapshot();
    setStatus(t('play.wedge.statusFinished', { done: done.done, failed: done.failed, pending: done.pending }));
  };

  const handleResume = async () => {
    const queue = queueRef.current;
    if (!queue) return;
    setStatus(t('play.wedge.statusResuming'));
    await driveQueue(queue);
  };

  const handleRetryFailed = () => {
    const queue = queueRef.current;
    if (!queue) return;
    const n = queue.retryFailed();
    setSnap(queue.snapshot());
    setStatus(n > 0 ? t('play.wedge.statusRetryQueued', { count: n }) : t('play.wedge.statusNoFailed'));
  };

  const applyCell = (cell: WedgeCell) => {
    if (!onApplyConfig) return;
    onApplyConfig(normalizeConfig(
      buildCellConfig(config as unknown as Record<string, unknown>, cell) as unknown as Partial<ParticleConfig>,
    ));
    setStatus(t('play.wedge.statusCellApplied', { index: cell.index + 1, values: Object.entries(cell.values).map(([k, v]) => `${k}=${formatCellValue(v)}`).join(' / ') }));
  };

  const toggleSelected = (index: number) => {
    setSelected((prev) => {
      if (prev.includes(index)) return prev.filter((i) => i !== index);
      return [...prev.slice(-1), index];
    });
  };

  const grid = React.useMemo(
    () => (cells.length > 0 && snap ? buildResultGrid(cells, snap.results) : null),
    [cells, snap],
  );

  const diff = React.useMemo(() => {
    if (selected.length !== 2 || !runBase) return null;
    const a = cells[selected[0]];
    const b = cells[selected[1]];
    if (!a || !b) return null;
    const cfgA = buildCellConfig(runBase as unknown as Record<string, unknown>, a) as unknown as ParticleConfig;
    const cfgB = buildCellConfig(runBase as unknown as Record<string, unknown>, b) as unknown as ParticleConfig;
    return getSnapshotDiff(cfgA, cfgB);
  }, [selected, cells, runBase]);

  const keyOptions = (value: string, onChange: (v: string) => void, disabled: boolean) => (
    <select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} className={selectClass}>
      {AI_PARAM_SPECS.map((spec) => (
        <option key={spec.key} value={spec.key}>{spec.key}（{spec.kind}）</option>
      ))}
    </select>
  );

  return (
    <>
      <SectionTitle icon={<SlidersHorizontal size={12} />}>{t('play.wedge.heading')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.wedge.introPart1')}<span className="text-white/70">0.1..1:0.3</span>{t('play.wedge.introPart2')}
      </p>
      <div className="flex flex-col gap-2 mb-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] text-white/50 w-10">{t('play.wedge.axisA')}</span>
          {keyOptions(axisAKey, setAxisAKey, running)}
          <input value={axisAText} disabled={running} onChange={(event) => setAxisAText(event.target.value)} className={textInputClass} placeholder={t('play.wedge.placeholderA')} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1 text-[10px] text-white/50 w-10">
            <input type="checkbox" checked={useAxisB} disabled={running} onChange={(event) => setUseAxisB(event.target.checked)} />
            {t('play.wedge.axisB')}
          </label>
          {keyOptions(axisBKey, setAxisBKey, running || !useAxisB)}
          <input value={axisBText} disabled={running || !useAxisB} onChange={(event) => setAxisBText(event.target.value)} className={textInputClass} placeholder={t('play.wedge.placeholderB')} />
        </div>
      </div>
      {cpuFallback.active && (
        <p className="text-[11px] leading-relaxed text-amber-200/80 mb-3">
          {t('play.wedge.cpuFallbackNote')}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <button type="button" disabled={running || !onApplyConfig || cpuFallback.active} onClick={handleStart} className={buttonClass}>
          {t('play.wedge.startButton')}{previewCount !== null ? t('play.wedge.startButtonCountSuffix', { count: previewCount }) : ''}
        </button>
        {running && (
          <button type="button" onClick={() => queueRef.current?.cancel()} className={buttonClass}>{t('play.wedge.cancelButton')}</button>
        )}
        {!running && snap && snap.pending > 0 && snap.state !== 'idle' && (
          <button type="button" disabled={cpuFallback.active} onClick={handleResume} className={buttonClass}>{t('play.wedge.resumeButton', { pending: snap.pending })}</button>
        )}
        {!running && snap && snap.failed > 0 && (
          <button type="button" onClick={handleRetryFailed} className={buttonClass}>{t('play.wedge.retryButton', { failed: snap.failed })}</button>
        )}
        {snap && (
          <span className="text-[10px] text-white/50">
            {t('play.wedge.summaryLine', { done: snap.done, failed: snap.failed, pending: snap.pending, total: snap.total })}
          </span>
        )}
      </div>
      {status && <p className="text-[11px] leading-relaxed text-white/60 mb-3">{status}</p>}
      {grid && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-3">
          {cells.map((cell) => {
            const result = snap?.results[cell.index];
            const isSelected = selected.includes(cell.index);
            return (
              <div key={cell.index} className={`rounded border p-2 ${isSelected ? 'border-white/60 bg-white/10' : 'border-white/10 bg-white/5'}`}>
                <div className="text-[10px] text-white/60 mb-1">
                  #{cell.index + 1} · {Object.entries(cell.values).map(([k, v]) => `${k}=${formatCellValue(v)}`).join(' / ')}
                </div>
                {thumbs[cell.index] ? (
                  <img src={thumbs[cell.index]} alt={`cell ${cell.index + 1}`} className="w-full aspect-video object-cover rounded mb-1" />
                ) : (
                  <div className="w-full aspect-video rounded mb-1 bg-black/40 flex items-center justify-center text-[10px] text-white/35">
                    {result?.status === 'running' ? t('play.wedge.cellRunning') : result?.status === 'failed' ? t('play.wedge.cellFailed') : t('play.wedge.cellPending')}
                  </div>
                )}
                <div className="text-[10px] text-white/50 mb-1">
                  {t('play.wedge.cellStatusLine', { status: result?.status ?? 'pending' })}
                  {result?.metrics && (
                    <>{t('play.wedge.cellMetrics', { lumMean: result.metrics.lumMean, lumBright: result.metrics.lumBright })}</>
                  )}
                </div>
                {result?.error && <div className="text-[10px] text-red-300/80 mb-1">{result.error}</div>}
                <div className="flex gap-1">
                  <button type="button" disabled={!onApplyConfig || running} onClick={() => applyCell(cell)} className={buttonClass}>{t('settings.apply')}</button>
                  <button type="button" onClick={() => toggleSelected(cell.index)} className={buttonClass}>
                    {isSelected ? t('play.wedge.compareRemove') : t('play.wedge.compareAdd')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {diff && (
        <div className="rounded border border-white/10 bg-white/5 p-2 mb-3">
          <div className="text-[10px] text-white/60 mb-1">
            {t('play.wedge.diffHeading', { total: diff.total })}
          </div>
          {diff.highlights.length === 0 && <div className="text-[11px] text-white/45">{t('play.wedge.diffNone')}</div>}
          {diff.highlights.map((h) => (
            <div key={h.label} className="text-[11px] text-white/70">
              {h.label}: {h.current} ↔ {h.compare}
            </div>
          ))}
        </div>
      )}
    </>
  );
};

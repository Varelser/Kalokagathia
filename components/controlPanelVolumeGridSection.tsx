import React from 'react';
import { useT } from '../lib/i18n';
import { buildObjFromMesh, extractIsosurface } from '../lib/stateCacheSkinning';
import { requestPyroVolume } from '../lib/pyroVolumeGrid';
import {
  densityFieldFromVolumeGrid,
  getHeldVolumeGrid,
  setHeldVolumeGrid,
  subscribeHeldVolumeGrid,
} from '../lib/volumeGrid';
import { buildVolumeGridPackageZip, readVolumeGridPackageZip } from '../lib/volumeGridExchange';
import { buildPyroFlipbookZip, requestPyroFlipbook } from '../lib/pyroFlipbook';

const BUTTON = 'px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors';

/**
 * Tools panel block of the owned volume grid (U4-7b): hold the
 * Phlox fields, exchange them as a grid package, and use the same
 * held grid for an isosurface mesh.
 */
export const VolumeGridSection: React.FC<{
  edition: string;
  exportAllowed: boolean;
  download: (name: string, blob: Blob) => void;
}> = ({ edition, exportAllowed, download }) => {
  const t = useT();
  const held = React.useSyncExternalStore(subscribeHeldVolumeGrid, getHeldVolumeGrid);
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState('');
  const [iso, setIso] = React.useState(0.5);
  const [fbFrames, setFbFrames] = React.useState(24);
  const [fbStride, setFbStride] = React.useState(1);
  const fileRef = React.useRef<HTMLInputElement | null>(null);

  const failed = (error: string) => setStatus(t('play.tools.exportFailed', { error }));
  const list = (items: readonly string[]) => (items.length > 0 ? items.join(', ') : t('play.tools.volumeNone'));
  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    try {
      await job();
    } catch (error) {
      failed(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleCapture = () => run(async () => {
    const result = await requestPyroVolume();
    if (!result.ok) { failed(result.error); return; }
    setHeldVolumeGrid(result.value);
    setStatus('');
  });

  const handlePackage = () => run(async () => {
    if (!held) return;
    const result = await buildVolumeGridPackageZip(held, edition);
    if (!result.ok) { failed(result.error); return; }
    const { fileName, buffer, report } = result.value;
    download(fileName, new Blob([buffer], { type: 'application/zip' }));
    const dropped = report.notCarried.filter((n) => n.status === 'dropped');
    const missing = report.missingV12Fields;
    setStatus([
      t('play.tools.volumeExported', {
        fileName,
        dropped: dropped.length,
        items: list([...new Set(dropped.map((n) => n.item))]),
        conversions: report.conversions.length,
      }),
      missing.length > 0 ? t('play.tools.volumeMissingFields', { fields: missing.join(', ') }) : '',
    ].join(' ').trim());
  });

  const handleLoad = (file: File | undefined) => run(async () => {
    if (!file) return;
    const result = await readVolumeGridPackageZip(await file.arrayBuffer(), { valuePosition: 'cell-center' });
    if (!result.ok) { failed(result.error); return; }
    const { grid, report } = result.value;
    setHeldVolumeGrid(grid);
    setStatus([
      t('play.tools.volumeLoaded', {
        frame: report.frameIndex,
        unknown: list(report.unknownKeys),
        notReceived: list(report.notReceived.map((n) => `${n.name}: ${n.reason}`)),
      }),
      report.missingV12Fields.length > 0
        ? t('play.tools.volumeMissingFields', { fields: report.missingV12Fields.join(', ') })
        : '',
    ].join(' ').trim());
  });

  const handleFlipbook = () => run(async () => {
    const result = await requestPyroFlipbook({ frames: fbFrames, stepsPerFrame: fbStride });
    if (!result.ok) { failed(result.error); return; }
    const zip = await buildPyroFlipbookZip(result.value);
    download(zip.fileName, new Blob([zip.buffer], { type: 'application/zip' }));
    setStatus(t('play.tools.flipbookExported', {
      fileName: zip.fileName,
      frames: result.value.manifest.frameCount,
      fps: result.value.manifest.fps.toFixed(2),
    }));
  });

  const handleMesh = () => run(async () => {
    if (!held) return;
    const view = densityFieldFromVolumeGrid(held);
    if (!view.ok) { failed(view.error); return; }
    const mesh = extractIsosurface(view.value.field, iso);
    if (mesh.faces.length === 0) {
      const max = view.value.field.values.reduce((a, b) => Math.max(a, b), 0);
      setStatus(t('play.tools.volumeMeshEmpty', { iso, max: max.toPrecision(4) }));
      return;
    }
    download('monosphere-volume-mesh.obj', new Blob([buildObjFromMesh(mesh)], { type: 'text/plain' }));
    setStatus(t('play.tools.volumeMeshExported', {
      vertices: (mesh.vertices.length / 3).toLocaleString(),
      faces: (mesh.faces.length / 3).toLocaleString(),
    }));
  });

  return (
    <div className="mt-5 border-t border-white/10 pt-4">
      <p className="text-[11px] font-bold text-white/70 mb-2">{t('play.tools.volumeTitle')}</p>
      <p className="text-[11px] leading-relaxed text-white/45 mb-3">{t('play.tools.volumeDescription')}</p>
      <p className="text-[11px] text-white/55 mb-3">
        {held
          ? t('play.tools.volumeHeld', {
            dims: held.dims.join('×'),
            frame: held.time.frameIndex,
            fields: Object.keys(held.channels).join(', '),
            source: held.source.system,
          })
          : t('play.tools.volumeNotHeld')}
      </p>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <button onClick={() => void handleCapture()} disabled={busy || !exportAllowed} className={BUTTON}>
          {t('play.tools.volumeCaptureButton')}
        </button>
        <button onClick={() => void handlePackage()} disabled={busy || !exportAllowed || !held} className={BUTTON}>
          {t('play.tools.volumePackageButton')}
        </button>
        <button onClick={() => fileRef.current?.click()} disabled={busy || !exportAllowed} className={BUTTON}>
          {t('play.tools.volumeLoadButton')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".zip"
          className="hidden"
          onChange={(event) => {
            void handleLoad(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <label className="text-[11px] text-white/55">
          {t('play.tools.volumeIsoLabel')}
          <input
            type="number"
            min={0}
            step={0.05}
            value={iso}
            onChange={(event) => {
              const next = Number(event.target.value);
              if (Number.isFinite(next) && next > 0) setIso(next);
            }}
            className="ml-2 w-20 bg-white/5 border border-white/10 rounded px-2 py-2 text-[11px] outline-none focus:border-white/40"
          />
        </label>
        <button onClick={() => void handleMesh()} disabled={busy || !exportAllowed || !held} className={BUTTON}>
          {t('play.tools.volumeMeshButton')}
        </button>
      </div>
      <p className="text-[11px] font-bold text-white/70 mb-2">{t('play.tools.flipbookTitle')}</p>
      <p className="text-[11px] leading-relaxed text-white/45 mb-3">{t('play.tools.flipbookDescription')}</p>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <label className="text-[11px] text-white/55">
          {t('play.tools.flipbookFramesLabel')}
          <input
            type="number"
            min={1}
            max={256}
            step={1}
            value={fbFrames}
            onChange={(event) => {
              const next = Number(event.target.value);
              if (Number.isInteger(next) && next >= 1 && next <= 256) setFbFrames(next);
            }}
            className="ml-2 w-20 bg-white/5 border border-white/10 rounded px-2 py-2 text-[11px] outline-none focus:border-white/40"
          />
        </label>
        <label className="text-[11px] text-white/55">
          {t('play.tools.flipbookStrideLabel')}
          <input
            type="number"
            min={1}
            max={64}
            step={1}
            value={fbStride}
            onChange={(event) => {
              const next = Number(event.target.value);
              if (Number.isInteger(next) && next >= 1 && next <= 64) setFbStride(next);
            }}
            className="ml-2 w-20 bg-white/5 border border-white/10 rounded px-2 py-2 text-[11px] outline-none focus:border-white/40"
          />
        </label>
        <button onClick={() => void handleFlipbook()} disabled={busy || !exportAllowed} className={BUTTON}>
          {t('play.tools.flipbookButton')}
        </button>
      </div>
      {status && <p className="text-[11px] text-white/55">{status}</p>}
      {!exportAllowed && <p className="text-[11px] text-white/35 mt-1">{t('play.tools.volumePublicEditionNote')}</p>}
    </div>
  );
};

/**
 * Splat Edit — the edit surface for the registered splat
 * columns (U7-3 S8), a subsection of the settings page's
 * 環境 B12 Data Source pane, in that pane's own manner
 * (same section shape, same play.tools.* strings, same
 * stores).
 *
 * The surface drives the edit session
 * (lib/gpgpuSplatEditSession.ts): every operation is a
 * grammar function (lib/gpgpuSplatEdit.ts) whose result the
 * session commits back into the splat-columns store, so an
 * applied edit is what the draw shows — a panel value that
 * changes nothing is not an edit. Undo / redo / restore
 * walk the session's history; a crop's removed rows come
 * back through the same history. Save / open ride the edit
 * document (lib/gpgpuSplatEditDocument.ts), whose identity
 * follows the S1 common contract (asset id, revision,
 * provenance).
 *
 * The component renders nothing while no splat set is
 * registered and no session is active. It writes no config
 * keys: the inputs are component state, and the only store
 * it writes is the splat-columns store itself.
 */
import React from 'react';
import { Pencil } from 'lucide-react';
import { useT } from '../lib/i18n';
import { getSplatColumns, setSplatColumns, useSplatColumns, type SplatColumns } from '../lib/gpgpuSplatColumns';
import {
  alignSplatRows,
  allSplatRows,
  cropSplatRowsToBox,
  deleteSplatRows,
  duplicateSplatRows,
  invertSplatSelection,
  multiplySplatColor,
  multiplySplatOpacity,
  rotateSplatRows,
  sanitizeSplatSelection,
  scaleSplatRows,
  selectSplatChannelRange,
  selectSplatRowRange,
  setSplatOpacity,
  translateSplatRows,
  type SplatAlignTarget,
  type SplatChannelName,
  type SplatQuat,
  type SplatVec3,
} from '../lib/gpgpuSplatEdit';
import {
  applySplatEdit,
  beginSplatEditSession,
  endSplatEditSession,
  redoSplatEdit,
  restoreSplatEditBase,
  setSplatEditSessionDocument,
  undoSplatEdit,
  useSplatEditSession,
} from '../lib/gpgpuSplatEditSession';
import {
  parseSplatEditDocument,
  serializeSplatEditDocument,
} from '../lib/gpgpuSplatEditDocument';
import { SectionTitle } from './controlPanelPlayTabShared';

const CHANNELS: SplatChannelName[] = [
  'x', 'y', 'z', 'scaleX', 'scaleY', 'scaleZ', 'opacity', 'colorR', 'colorG', 'colorB',
];

const num = (text: string, fallback: number): number => {
  const value = Number(text);
  return text.trim() !== '' && Number.isFinite(value) ? value : fallback;
};

const NumField: React.FC<{
  value: string;
  onChange: (value: string) => void;
  label?: string;
}> = ({ value, onChange, label }) => (
  <label className="flex items-center gap-1">
    {label && <span className="text-[10px] uppercase tracking-widest text-white/40">{label}</span>}
    <input
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="bg-white/5 border border-white/10 rounded px-2 py-1.5 text-xs w-16 outline-none focus:border-white/40"
    />
  </label>
);

const OpButton: React.FC<{
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}> = ({ onClick, disabled, children }) => (
  <button
    onClick={onClick}
    disabled={disabled}
    className="px-3 py-1.5 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
  >
    {children}
  </button>
);

export const SplatEditSection: React.FC<{
  isPublicLibrary: boolean;
}> = ({ isPublicLibrary }) => {
  const t = useT();
  const columns = useSplatColumns();
  const session = useSplatEditSession();
  const [status, setStatus] = React.useState('');
  const [selectionRaw, setSelectionRaw] = React.useState<ReadonlySet<number>>(new Set());
  const [rangeStart, setRangeStart] = React.useState('0');
  const [rangeEnd, setRangeEnd] = React.useState('');
  const [channel, setChannel] = React.useState<SplatChannelName>('x');
  const [channelMin, setChannelMin] = React.useState('0');
  const [channelMax, setChannelMax] = React.useState('1');
  const [move, setMove] = React.useState<[string, string, string]>(['0', '0', '0']);
  const [rotAxis, setRotAxis] = React.useState<'x' | 'y' | 'z'>('y');
  const [rotAngle, setRotAngle] = React.useState('90');
  const [scale, setScale] = React.useState<[string, string, string]>(['1', '1', '1']);
  const [opacityValue, setOpacityValue] = React.useState('0.5');
  const [opacityFactor, setOpacityFactor] = React.useState('0.5');
  const [colorFactor, setColorFactor] = React.useState<[string, string, string]>(['1', '1', '1']);
  const [cropMin, setCropMin] = React.useState<[string, string, string]>(['', '', '']);
  const [cropMax, setCropMax] = React.useState<[string, string, string]>(['', '', '']);
  const [alignKind, setAlignKind] = React.useState<'point' | 'plane' | 'axis'>('point');
  const [alignPoint, setAlignPoint] = React.useState<[string, string, string]>(['0', '0', '0']);
  const [alignPlane, setAlignPlane] = React.useState<'xy' | 'yz' | 'zx'>('xy');
  const [alignOffset, setAlignOffset] = React.useState('0');
  const [alignAxis, setAlignAxis] = React.useState<[string, string, string]>(['0', '1', '0']);
  const [docFileName, setDocFileName] = React.useState('');
  const [docSource, setDocSource] = React.useState('');
  const docFileRef = React.useRef<HTMLInputElement | null>(null);

  const selection = React.useMemo(
    () => (columns ? sanitizeSplatSelection(columns, selectionRaw) : new Set<number>()),
    [columns, selectionRaw],
  );

  if (!columns && !session.active) return null;

  const current: SplatColumns | null = session.current ?? columns;
  const count = current?.count ?? 0;
  const editing = session.active && !isPublicLibrary;
  const canOperate = editing && current !== null;

  const reportCommitted = (committed: boolean) => {
    if (!committed) {
      setStatus(t('play.tools.dataSplatEditNoop'));
      return;
    }
    const now = getSplatColumns();
    setStatus(
      now
        ? t('play.tools.dataSplatEditApplied', { count: now.count.toLocaleString() })
        : t('play.tools.dataSplatEditEmptied'),
    );
  };

  const commit = (result: SplatColumns | null) => {
    if (!session.active) {
      setStatus(t('play.tools.dataSplatEditNeedSession'));
      return;
    }
    reportCommitted(applySplatEdit(result));
  };

  const begin = () => {
    const base = beginSplatEditSession();
    setSelectionRaw(new Set());
    if (base) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < base.count; i++) {
        const x = base.centerData[i * 4];
        const y = base.centerData[i * 4 + 1];
        const z = base.centerData[i * 4 + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
      const fmt = (v: number) => (Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : '');
      setCropMin([fmt(minX), fmt(minY), fmt(minZ)]);
      setCropMax([fmt(maxX), fmt(maxY), fmt(maxZ)]);
      setRangeEnd(String(base.count));
    }
    setStatus('');
  };

  const vec3 = (fields: [string, string, string], fallback: number): SplatVec3 => [
    num(fields[0], fallback),
    num(fields[1], fallback),
    num(fields[2], fallback),
  ];

  const applyRotate = () => {
    if (!current) return;
    const radians = (num(rotAngle, 0) * Math.PI) / 180;
    const s = Math.sin(radians / 2);
    const quat: SplatQuat = [
      rotAxis === 'x' ? s : 0,
      rotAxis === 'y' ? s : 0,
      rotAxis === 'z' ? s : 0,
      Math.cos(radians / 2),
    ];
    commit(rotateSplatRows(current, selection, quat));
  };

  const applyAlign = () => {
    if (!current) return;
    const target: SplatAlignTarget =
      alignKind === 'point'
        ? { kind: 'point', point: vec3(alignPoint, 0) }
        : alignKind === 'plane'
          ? { kind: 'plane', plane: alignPlane, offset: num(alignOffset, 0) }
          : { kind: 'axis', axis: vec3(alignAxis, 0) };
    commit(alignSplatRows(current, selection, target));
  };

  const saveDocument = () => {
    const save = serializeSplatEditDocument(current, {
      asset: session.documentAsset ?? undefined,
      provenance: {
        fileName: docFileName || session.documentProvenance?.fileName || '',
        source: docSource || session.documentProvenance?.source || '',
      },
    });
    if (!save) {
      setStatus(t('play.tools.dataSplatEditSaveFailed'));
      return;
    }
    setSplatEditSessionDocument(save.asset, save.document.provenance);
    const blob = new Blob([save.text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${save.asset.assetId}-r${save.asset.revision}.splat-edit.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    setStatus(
      t('play.tools.dataSplatEditSaved', { assetId: save.asset.assetId, revision: save.asset.revision }),
    );
  };

  const loadDocument = (text: string) => {
    const parsed = parseSplatEditDocument(text);
    if (!parsed) {
      setStatus(t('play.tools.dataSplatEditLoadFailed'));
      return;
    }
    if (session.active) endSplatEditSession();
    setSplatColumns(parsed.columns);
    beginSplatEditSession();
    setSplatEditSessionDocument(parsed.document.asset, parsed.document.provenance);
    setDocFileName(parsed.document.provenance.fileName);
    setDocSource(parsed.document.provenance.source);
    setSelectionRaw(new Set());
    setStatus(
      t('play.tools.dataSplatEditLoaded', {
        assetId: parsed.document.asset.assetId,
        revision: parsed.document.asset.revision,
        count: parsed.columns.count.toLocaleString(),
      }),
    );
  };

  const setTriple = (
    setter: React.Dispatch<React.SetStateAction<[string, string, string]>>,
    index: number,
  ) => (value: string) => {
    setter((prev) => {
      const next: [string, string, string] = [...prev];
      next[index] = value;
      return next;
    });
  };

  return (
    <section className="mt-6">
      <SectionTitle icon={<Pencil size={12} />}>{t('play.tools.dataSplatEditTitle')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.tools.dataSplatEditDescription')}
      </p>

      <div className="flex flex-wrap items-center gap-2 mb-3">
        {!session.active ? (
          <button
            onClick={begin}
            disabled={!columns || isPublicLibrary}
            className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors"
          >
            {t('play.tools.dataSplatEditBegin')}
          </button>
        ) : (
          <>
            <span className="text-[11px] text-white/55">
              {t('play.tools.dataSplatEditSessionActive', {
                count: count.toLocaleString(),
                editedNote: session.edited ? t('play.tools.dataSplatEditEditedNote') : '',
              })}
            </span>
            <OpButton
              onClick={() => {
                if (undoSplatEdit()) {
                  setStatus(t('play.tools.dataSplatEditUndone', { count: (getSplatColumns()?.count ?? 0).toLocaleString() }));
                }
              }}
              disabled={!session.canUndo || isPublicLibrary}
            >
              {t('play.tools.dataSplatEditUndo')}
            </OpButton>
            <OpButton
              onClick={() => {
                if (redoSplatEdit()) {
                  setStatus(t('play.tools.dataSplatEditRedone', { count: (getSplatColumns()?.count ?? 0).toLocaleString() }));
                }
              }}
              disabled={!session.canRedo || isPublicLibrary}
            >
              {t('play.tools.dataSplatEditRedo')}
            </OpButton>
            <OpButton
              onClick={() => {
                if (restoreSplatEditBase()) {
                  setStatus(t('play.tools.dataSplatEditRestored', { count: (getSplatColumns()?.count ?? 0).toLocaleString() }));
                }
              }}
              disabled={!session.edited || isPublicLibrary}
            >
              {t('play.tools.dataSplatEditRestoreBase')}
            </OpButton>
            <button
              onClick={() => {
                endSplatEditSession();
                setStatus('');
              }}
              disabled={isPublicLibrary}
              className="px-3 py-1.5 rounded-full text-[10px] uppercase tracking-widest text-white/35 hover:text-white/80 disabled:opacity-30"
            >
              {t('play.tools.dataSplatEditEnd')}
            </button>
          </>
        )}
      </div>

      {session.active && (
        <>
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <OpButton onClick={() => current && setSelectionRaw(allSplatRows(current))} disabled={!canOperate}>
              {t('play.tools.dataSplatEditSelectAll')}
            </OpButton>
            <NumField value={rangeStart} onChange={setRangeStart} label="from" />
            <NumField value={rangeEnd} onChange={setRangeEnd} label="to" />
            <OpButton
              onClick={() => current && setSelectionRaw(selectSplatRowRange(current, num(rangeStart, 0), rangeEnd.trim() === '' ? undefined : num(rangeEnd, current.count)))}
              disabled={!canOperate}
            >
              {t('play.tools.dataSplatEditSelectRange')}
            </OpButton>
            <select
              value={channel}
              onChange={(event) => setChannel(event.target.value as SplatChannelName)}
              className="bg-white/5 border border-white/10 rounded px-2 py-1.5 text-xs outline-none focus:border-white/40"
            >
              {CHANNELS.map((name) => (
                <option key={name} value={name} className="bg-neutral-900">{name}</option>
              ))}
            </select>
            <NumField value={channelMin} onChange={setChannelMin} label="min" />
            <NumField value={channelMax} onChange={setChannelMax} label="max" />
            <OpButton
              onClick={() => current && setSelectionRaw(selectSplatChannelRange(current, channel, num(channelMin, 0), num(channelMax, 0)))}
              disabled={!canOperate}
            >
              {t('play.tools.dataSplatEditSelectChannel')}
            </OpButton>
            <OpButton onClick={() => current && setSelectionRaw(invertSplatSelection(current, selection))} disabled={!canOperate}>
              {t('play.tools.dataSplatEditInvertSelection')}
            </OpButton>
            <button
              onClick={() => setSelectionRaw(new Set())}
              className="px-3 py-1.5 rounded-full text-[10px] uppercase tracking-widest text-white/35 hover:text-white/80"
            >
              {t('play.tools.dataSplatEditClearSelection')}
            </button>
            <span className="text-[11px] text-white/55">
              {t('play.tools.dataSplatEditSelectedCount', { count: selection.size.toLocaleString(), total: count.toLocaleString() })}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span className="text-[10px] uppercase tracking-widest text-white/40 w-24">{t('play.tools.dataSplatEditTranslate')}</span>
            {[0, 1, 2].map((i) => (
              <NumField key={i} value={move[i]} onChange={setTriple(setMove, i)} label={['x', 'y', 'z'][i]} />
            ))}
            <OpButton onClick={() => current && commit(translateSplatRows(current, selection, vec3(move, 0)))} disabled={!canOperate}>
              {t('play.tools.dataSplatEditApply')}
            </OpButton>
            <span className="text-[10px] uppercase tracking-widest text-white/40 ml-3">{t('play.tools.dataSplatEditRotate')}</span>
            <select
              value={rotAxis}
              onChange={(event) => setRotAxis(event.target.value as 'x' | 'y' | 'z')}
              className="bg-white/5 border border-white/10 rounded px-2 py-1.5 text-xs outline-none focus:border-white/40"
            >
              {(['x', 'y', 'z'] as const).map((axis) => (
                <option key={axis} value={axis} className="bg-neutral-900">{axis}</option>
              ))}
            </select>
            <NumField value={rotAngle} onChange={setRotAngle} />
            <OpButton onClick={applyRotate} disabled={!canOperate}>
              {t('play.tools.dataSplatEditApply')}
            </OpButton>
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span className="text-[10px] uppercase tracking-widest text-white/40 w-24">{t('play.tools.dataSplatEditScale')}</span>
            {[0, 1, 2].map((i) => (
              <NumField key={i} value={scale[i]} onChange={setTriple(setScale, i)} label={['x', 'y', 'z'][i]} />
            ))}
            <OpButton onClick={() => current && commit(scaleSplatRows(current, selection, vec3(scale, 1)))} disabled={!canOperate}>
              {t('play.tools.dataSplatEditApply')}
            </OpButton>
            <NumField value={opacityValue} onChange={setOpacityValue} label="value" />
            <OpButton onClick={() => current && commit(setSplatOpacity(current, selection, num(opacityValue, 1)))} disabled={!canOperate}>
              {t('play.tools.dataSplatEditOpacityValue')}
            </OpButton>
            <NumField value={opacityFactor} onChange={setOpacityFactor} label="factor" />
            <OpButton onClick={() => current && commit(multiplySplatOpacity(current, selection, num(opacityFactor, 1)))} disabled={!canOperate}>
              {t('play.tools.dataSplatEditOpacityFactor')}
            </OpButton>
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span className="text-[10px] uppercase tracking-widest text-white/40 w-24">{t('play.tools.dataSplatEditColorFactor')}</span>
            {[0, 1, 2].map((i) => (
              <NumField key={i} value={colorFactor[i]} onChange={setTriple(setColorFactor, i)} label={['r', 'g', 'b'][i]} />
            ))}
            <OpButton onClick={() => current && commit(multiplySplatColor(current, selection, vec3(colorFactor, 1)))} disabled={!canOperate}>
              {t('play.tools.dataSplatEditApply')}
            </OpButton>
            <OpButton onClick={() => current && commit(duplicateSplatRows(current, selection))} disabled={!canOperate}>
              {t('play.tools.dataSplatEditDuplicate')}
            </OpButton>
            <OpButton onClick={() => current && commit(deleteSplatRows(current, selection))} disabled={!canOperate}>
              {t('play.tools.dataSplatEditDelete')}
            </OpButton>
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span className="text-[10px] uppercase tracking-widest text-white/40 w-24">{t('play.tools.dataSplatEditCrop')}</span>
            {[0, 1, 2].map((i) => (
              <NumField key={`min-${i}`} value={cropMin[i]} onChange={setTriple(setCropMin, i)} label={['x≥', 'y≥', 'z≥'][i]} />
            ))}
            {[0, 1, 2].map((i) => (
              <NumField key={`max-${i}`} value={cropMax[i]} onChange={setTriple(setCropMax, i)} label={['x≤', 'y≤', 'z≤'][i]} />
            ))}
            <OpButton
              onClick={() => current && commit(cropSplatRowsToBox(current, { min: vec3(cropMin, 0), max: vec3(cropMax, 0) }))}
              disabled={!canOperate}
            >
              {t('play.tools.dataSplatEditApply')}
            </OpButton>
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-3">
            <span className="text-[10px] uppercase tracking-widest text-white/40 w-24">{t('play.tools.dataSplatEditAlign')}</span>
            <select
              value={alignKind}
              onChange={(event) => setAlignKind(event.target.value as 'point' | 'plane' | 'axis')}
              className="bg-white/5 border border-white/10 rounded px-2 py-1.5 text-xs outline-none focus:border-white/40"
            >
              <option value="point" className="bg-neutral-900">{t('play.tools.dataSplatEditAlignPoint')}</option>
              <option value="plane" className="bg-neutral-900">{t('play.tools.dataSplatEditAlignPlane')}</option>
              <option value="axis" className="bg-neutral-900">{t('play.tools.dataSplatEditAlignAxis')}</option>
            </select>
            {alignKind === 'point' && [0, 1, 2].map((i) => (
              <NumField key={i} value={alignPoint[i]} onChange={setTriple(setAlignPoint, i)} label={['x', 'y', 'z'][i]} />
            ))}
            {alignKind === 'plane' && (
              <>
                <select
                  value={alignPlane}
                  onChange={(event) => setAlignPlane(event.target.value as 'xy' | 'yz' | 'zx')}
                  className="bg-white/5 border border-white/10 rounded px-2 py-1.5 text-xs outline-none focus:border-white/40"
                >
                  {(['xy', 'yz', 'zx'] as const).map((plane) => (
                    <option key={plane} value={plane} className="bg-neutral-900">{plane.toUpperCase()}</option>
                  ))}
                </select>
                <NumField value={alignOffset} onChange={setAlignOffset} label="offset" />
              </>
            )}
            {alignKind === 'axis' && [0, 1, 2].map((i) => (
              <NumField key={i} value={alignAxis[i]} onChange={setTriple(setAlignAxis, i)} label={['x', 'y', 'z'][i]} />
            ))}
            <OpButton onClick={applyAlign} disabled={!canOperate}>
              {t('play.tools.dataSplatEditApply')}
            </OpButton>
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-3">
            <label className="flex items-center gap-1">
              <span className="text-[10px] uppercase tracking-widest text-white/40">{t('play.tools.dataSplatEditFileName')}</span>
              <input
                value={docFileName}
                onChange={(event) => setDocFileName(event.target.value)}
                placeholder={session.documentProvenance?.fileName ?? ''}
                className="bg-white/5 border border-white/10 rounded px-2 py-1.5 text-xs w-44 outline-none focus:border-white/40"
              />
            </label>
            <label className="flex items-center gap-1">
              <span className="text-[10px] uppercase tracking-widest text-white/40">{t('play.tools.dataSplatEditSource')}</span>
              <input
                value={docSource}
                onChange={(event) => setDocSource(event.target.value)}
                placeholder={session.documentProvenance?.source ?? ''}
                className="bg-white/5 border border-white/10 rounded px-2 py-1.5 text-xs w-44 outline-none focus:border-white/40"
              />
            </label>
            {session.documentAsset && (
              <span className="text-[11px] text-white/55">
                {t('play.tools.dataSplatEditDocumentIdentity', {
                  assetId: session.documentAsset.assetId,
                  revision: session.documentAsset.revision,
                })}
              </span>
            )}
            <OpButton onClick={saveDocument} disabled={!current || isPublicLibrary}>
              {t('play.tools.dataSplatEditSave')}
            </OpButton>
            <OpButton onClick={() => docFileRef.current?.click()} disabled={isPublicLibrary}>
              {t('play.tools.dataSplatEditLoad')}
            </OpButton>
            <input
              ref={docFileRef}
              type="file"
              accept=".json"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                void file.text().then((text) => loadDocument(text)).catch(() => {
                  setStatus(t('play.tools.dataSplatEditLoadFailed'));
                });
                event.target.value = '';
              }}
            />
          </div>
        </>
      )}

      {status && <p className="text-[11px] text-white/55">{status}</p>}
    </section>
  );
};

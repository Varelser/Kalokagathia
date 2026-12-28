/**
 * Data Source — the settings page's 環境 B12 pane body.
 *
 * UI-RELOC-5 (2026-12-20): moved here from the Play (Home) tab
 * (formerly DataSourceSection in controlPanelPlayTabTools.tsx)
 * under the approved Home→Settings relocation (杉承認; the stage-5
 * "no panel section is removed by this page" design was changed for
 * this section). The component body — CSV / JSON text and file
 * intake, the signal-column / attribute-cloud / splat-column
 * registrations into their in-memory stores, the streamed-SOG
 * intake and the splat GLB export — is unchanged from the Play tab
 * form: same strings (play.tools.*), same stores, same config
 * writes through updateConfig.
 */
import React from 'react';
import { Database } from 'lucide-react';
import type { ParticleConfig } from '../types';
import { useT } from '../lib/i18n';
import { buildDataLumaMap, buildSampleDataPoints, getDataSourceUpdates, parseDataPoints, type ParsedData } from '../lib/dataSource';
import { parseDataTable, setDataTable, useDataTable } from '../lib/dataTable';
import { parseAttrPointCloud, setAttrPointCloud, useAttrPointCloud } from '../lib/attrPointCloud';
import { parseAttrPointCloudBin } from '../lib/attrPointCloudBin';
import { buildSplatColumns, setSplatColumns, useSplatColumns } from '../lib/gpgpuSplatColumns';
import { classifySplatSpzFailure, parseGaussianSplatFileAsync, SPLAT_INGEST_MAX_SPLATS } from '../lib/gaussianSplatIngest';
import { destroyStreamedSplatSession, startStreamedSplatSession } from '../lib/gaussianSplatStream';
import { splatLoadGate } from '../lib/splatLoadGate';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { SectionTitle } from './controlPanelPlayTabShared';
import { SplatEditSection } from './controlPanelSplatEditSection';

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
      <SplatEditSection isPublicLibrary={isPublicLibrary} />
      {isPublicLibrary && <p className="text-[11px] text-white/35 mt-1">{t('play.tools.publicBuildUnavailable')}</p>}
      <p className="text-[10px] text-white/30 mt-2">
        {t('play.tools.dataCurrentSource', { layer, source: layer === 2 ? config.layer2Source : config.layer3Source, mapNote: (layer === 2 ? config.layer2MediaLumaMap : config.layer3MediaLumaMap).length > 0 ? t('play.tools.dataMapPresent') : '' })}
      </p>
    </section>
  );
};

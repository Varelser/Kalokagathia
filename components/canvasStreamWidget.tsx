// components/canvasStreamWidget.tsx
// Live Canvas Stream section — retained in the tree but no longer
// mounted anywhere (STREAM-RELOCATE-TO-BAND, #310).
//
// History: the stream UI used to be a floating pill fixed over
// the canvas bottom-right (plus an expanded card on top of the
// scene). STREAM-WIDGET-SHELF (2026-12-10) moved it inside the
// right shelf — next to Save Image and the other canvas outputs —
// as this section, with the stream state owned by the shelf and
// arriving here as a prop. #310 overturned that placement: the
// recorder is now owned by TransportStreamHost
// (components/transportStream.tsx, mounted by the layout root),
// its state is published through an external store, and the
// transport band renders the stream row, the toggle and the
// stowed-strip recording indicator. Following the UI prototype's
// stage-1 decision (unmount, do not delete), this file is kept
// with its contents intact; nothing imports it.
//
// Download handling: the finished recording's automatic download
// fires beside the stream state, in the owner — the transport
// stream host now, the shelf before #310 — never in a section
// like this one, which unmounts when its container stows (an
// effect here would re-fire the same download on every reopen;
// defect found in the #200 pre-landing review, fixed 2026-12-12).
// This section keeps only the manual "Download Again" button,
// which re-uses the hidden anchor below.

import React, { useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Circle, Download, MonitorPlay, Square } from 'lucide-react';
import { formatElapsed, type CanvasStreamState, type StreamBitrate } from '../lib/useCanvasStream';

interface Props {
  stream: CanvasStreamState;
}

export const CanvasStreamWidget: React.FC<Props> = ({ stream }) => {
  const [expanded, setExpanded] = useState(false);
  const downloadLinkRef = useRef<HTMLAnchorElement>(null);

  const {
    isRecording,
    elapsed,
    streamFps,
    bitrate,
    downloadUrl,
    downloadName,
    setStreamFps,
    setBitrate,
    startRecording,
    stopRecording,
    canRecord,
  } = stream;

  const obsUrl = typeof window !== 'undefined'
    ? `${window.location.origin}${window.location.pathname}`
    : '';

  return (
    <div className="mg-stream-section border-t border-white/10 px-5 py-4 sm:px-6" data-testid="stream-section">
      {/* Hidden download anchor — used by the manual Download
          Again button only; the automatic download lives in the
          shelf (see the header note). */}
      <a ref={downloadLinkRef} className="hidden" />

      {/* Entry row — the section's header and toggle. While
          recording it doubles as the status line (red dot +
          elapsed), so the state stays visible with the section
          stowed inside the open shelf as well. */}
      <button
        type="button"
        data-testid="stream-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded(v => !v)}
        className="flex w-full items-center gap-2 text-left text-[10px] uppercase tracking-[0.24em] text-white/45 transition-colors hover:text-white"
      >
        {isRecording ? (
          <Circle size={8} className="shrink-0 fill-red-400 text-red-400 animate-pulse" />
        ) : (
          <MonitorPlay size={13} className="shrink-0" />
        )}
        <span>Stream</span>
        {isRecording && (
          <span className="ml-auto font-mono text-[11px] normal-case tracking-normal text-red-300">{formatElapsed(elapsed)}</span>
        )}
        <span className={isRecording ? '' : 'ml-auto'}>
          {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </span>
      </button>

      {expanded && (
        <div className="mt-4 text-white">
          {!canRecord && (
            <p className="text-[10px] text-yellow-400/80 mb-3">
              MediaRecorder not supported in this browser. Try Chrome or Firefox.
            </p>
          )}

          {/* Settings — hidden while recording */}
          {!isRecording && canRecord && (
            <div className="space-y-3 mb-4">
              {/* FPS */}
              <div>
                <p className="text-[9px] uppercase tracking-widest text-white/40 mb-1">Capture FPS</p>
                <div className="grid grid-cols-3 gap-1">
                  {([24, 30, 60] as const).map(f => (
                    <button
                      key={f}
                      onClick={() => setStreamFps(f)}
                      className={`rounded border py-1.5 text-[10px] font-mono transition-colors ${
                        streamFps === f
                          ? 'border-white/50 bg-white/15 text-white'
                          : 'border-white/10 bg-white/5 text-white/50 hover:bg-white/10'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>

              {/* Bitrate */}
              <div>
                <p className="text-[9px] uppercase tracking-widest text-white/40 mb-1">Bitrate</p>
                <div className="grid grid-cols-3 gap-1">
                  {([
                    { val: 4 as StreamBitrate, label: '4 Mb' },
                    { val: 8 as StreamBitrate, label: '8 Mb' },
                    { val: 16 as StreamBitrate, label: '16 Mb' },
                  ]).map(({ val, label }) => (
                    <button
                      key={val}
                      onClick={() => setBitrate(val)}
                      className={`rounded border py-1.5 text-[10px] font-mono transition-colors ${
                        bitrate === val
                          ? 'border-white/50 bg-white/15 text-white'
                          : 'border-white/10 bg-white/5 text-white/50 hover:bg-white/10'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Recording status */}
          {isRecording && (
            <div className="flex items-center gap-3 mb-4 rounded border border-red-500/30 bg-red-500/10 px-3 py-2">
              <Circle size={8} className="text-red-400 fill-red-400 animate-pulse" />
              <span className="text-[10px] uppercase tracking-widest text-red-300 font-bold">REC</span>
              <span className="ml-auto text-[12px] font-mono text-red-300">{formatElapsed(elapsed)}</span>
            </div>
          )}

          {/* Record / Stop */}
          {canRecord && (
            <div className="space-y-2">
              {!isRecording ? (
                <button
                  onClick={startRecording}
                  className="w-full flex items-center justify-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-[11px] uppercase tracking-widest text-red-300 hover:bg-red-500/20 transition-colors font-bold"
                >
                  <Circle size={9} className="fill-red-400 text-red-400" />
                  Start Recording
                </button>
              ) : (
                <button
                  onClick={stopRecording}
                  className="w-full flex items-center justify-center gap-2 rounded border border-white/20 bg-white/10 px-3 py-2 text-[11px] uppercase tracking-widest text-white hover:bg-white/15 transition-colors font-bold"
                >
                  <Square size={9} className="fill-white text-white" />
                  Stop &amp; Save
                </button>
              )}

              {/* Download again */}
              {downloadUrl && !isRecording && (
                <button
                  onClick={() => {
                    if (downloadLinkRef.current && downloadUrl && downloadName) {
                      downloadLinkRef.current.href = downloadUrl;
                      downloadLinkRef.current.download = downloadName;
                      downloadLinkRef.current.click();
                    }
                  }}
                  className="w-full flex items-center justify-center gap-2 rounded border border-white/15 bg-white/5 px-3 py-2 text-[11px] uppercase tracking-widest text-white/70 hover:bg-white/10 transition-colors"
                >
                  <Download size={11} />
                  Download Again
                </button>
              )}
            </div>
          )}

          {/* Divider */}
          <div className="my-4 border-t border-white/10" />

          {/* OBS Integration hint */}
          <div>
            <p className="text-[9px] uppercase tracking-widest text-white/40 mb-2">OBS Browser Source</p>
            <p className="text-[10px] text-white/50 mb-2 leading-relaxed">
              In OBS: <span className="text-white/70">Sources → + → Browser Source</span><br />
              Paste this URL and set width/height to match your canvas.
            </p>
            <div className="flex items-center gap-1">
              <input
                readOnly
                value={obsUrl}
                className="flex-1 rounded border border-white/10 bg-white/5 px-2 py-1 text-[10px] font-mono text-white/70 outline-none truncate"
                onClick={e => (e.target as HTMLInputElement).select()}
              />
              <button
                onClick={() => navigator.clipboard.writeText(obsUrl).catch(() => {})}
                className="rounded border border-white/10 bg-white/5 px-2 py-1 text-[9px] text-white/50 hover:bg-white/10 transition-colors"
              >
                Copy
              </button>
            </div>
            <p className="mt-2 text-[9px] text-white/30 leading-relaxed">
              Or use <span className="text-white/50">Screen Capture</span> in OBS to capture this browser window directly.
            </p>
          </div>
        </div>
      )}
    </div>
  );
};

// components/transportStream.tsx
// UI prototype stage 1 / candidate C (2026-12-14): the Live Canvas
// Stream recorder moves off the canvas into the bottom transport band.
// STREAM-RELOCATE-TO-BAND (#310): in the product tree the stream
// section used to sit in the preset shelf's export cluster
// (STREAM-WIDGET-SHELF, 2026-12-10); canvasStreamWidget.tsx stays
// in the tree but is no longer mounted anywhere. The recording
// state lives in this module's hook, owned by a renderless host
// mounted by AppRootLayout (which holds rendererRef), and is
// published through the external store below, which the transport
// band subscribes to. The controls
// themselves are text-only (no boxes / frames), inline in the band:
// nothing opens over the canvas.
//
// Behaviour parity with the widget: the same useCanvasStream hook, the
// same auto-download on a finished recording, the same FPS / bitrate
// choices and the same "Download again" action.
// UI prototype stage 4 / item 6 (decided): the band's "Copy OBS URL" no
// longer copies origin + pathname (that URL boots the full editor, not
// the stream player). It runs the top bar's stream copy (ControlPanel
// handleCopyStream → lib/streamMode buildStreamUrl: /?stream=1 + the
// scene's share hash), handed in as `onCopyObsUrl` — one OBS URL form.

import React from 'react';
import type * as THREE from 'three';
import { Circle, Radio, Square } from 'lucide-react';
import { formatElapsed, useCanvasStream, type StreamBitrate } from '../lib/useCanvasStream';

export interface TransportStreamState {
  /** Whether the transport shows the stream row instead of the macros. */
  expanded: boolean;
  toggleExpanded: () => void;
  isRecording: boolean;
  elapsed: number;
  streamFps: number;
  bitrate: StreamBitrate;
  setStreamFps: (fps: number) => void;
  setBitrate: (b: StreamBitrate) => void;
  startRecording: () => void;
  stopRecording: () => void;
  canRecord: boolean;
  hasDownload: boolean;
  downloadAgain: () => void;
}

const triggerDownload = (url: string, name: string) => {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
};

export function useTransportStream(
  rendererRef: React.RefObject<THREE.WebGLRenderer | null>,
): TransportStreamState {
  const [expanded, setExpanded] = React.useState(false);
  const stream = useCanvasStream(rendererRef);
  const { downloadUrl, downloadName } = stream;
  // Auto-trigger download when the blob URL is ready (widget parity).
  React.useEffect(() => {
    if (downloadUrl && downloadName) triggerDownload(downloadUrl, downloadName);
  }, [downloadUrl, downloadName]);
  const toggleExpanded = React.useCallback(() => setExpanded((prev) => !prev), []);
  const downloadAgain = React.useCallback(() => {
    if (downloadUrl && downloadName) triggerDownload(downloadUrl, downloadName);
  }, [downloadUrl, downloadName]);
  return {
    expanded,
    toggleExpanded,
    isRecording: stream.isRecording,
    elapsed: stream.elapsed,
    streamFps: stream.streamFps,
    bitrate: stream.bitrate,
    setStreamFps: stream.setStreamFps,
    setBitrate: stream.setBitrate,
    startRecording: stream.startRecording,
    stopRecording: stream.stopRecording,
    canRecord: stream.canRecord,
    hasDownload: Boolean(downloadUrl && downloadName),
    downloadAgain,
  };
}

// The recorder ticks `elapsed` every second while recording. To keep
// those ticks out of the layout root (whose re-render would reach the
// scene), the state is owned by a render-less host mounted where the
// widget used to be, and published through a tiny external store that
// only the transport band subscribes to.
let currentStreamState: TransportStreamState | null = null;
const streamListeners = new Set<() => void>();
const subscribeStream = (listener: () => void) => {
  streamListeners.add(listener);
  return () => { streamListeners.delete(listener); };
};
const getStreamSnapshot = () => currentStreamState;

export const TransportStreamHost: React.FC<{
  rendererRef: React.RefObject<THREE.WebGLRenderer | null>;
}> = ({ rendererRef }) => {
  const state = useTransportStream(rendererRef);
  const memo = React.useMemo(
    () => state,
    // Every field of the state, so the snapshot identity changes only
    // when something the band shows has changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.expanded, state.isRecording, state.elapsed, state.streamFps, state.bitrate, state.canRecord, state.hasDownload,
      state.toggleExpanded, state.setStreamFps, state.setBitrate, state.startRecording, state.stopRecording, state.downloadAgain],
  );
  React.useEffect(() => {
    currentStreamState = memo;
    streamListeners.forEach((listener) => listener());
  }, [memo]);
  React.useEffect(() => () => {
    currentStreamState = null;
    streamListeners.forEach((listener) => listener());
  }, []);
  return null;
};

/** Transport-side subscription; null until the host has mounted. */
export function useTransportStreamState(): TransportStreamState | null {
  return React.useSyncExternalStore(subscribeStream, getStreamSnapshot, getStreamSnapshot);
}

const textOption = (active: boolean) =>
  `px-1 py-1 text-[11px] tracking-wider transition-colors ${
    active
      ? 'font-semibold text-white underline decoration-white/70 underline-offset-4'
      : 'text-white/45 hover:text-white/85'
  }`;

/** The text toggle in the open transport band ("REC" / elapsed). */
export const TransportStreamToggle: React.FC<{ stream: TransportStreamState }> = ({ stream }) => (
  <button
    type="button"
    data-testid="transport-stream-toggle"
    aria-expanded={stream.expanded}
    onClick={stream.toggleExpanded}
    // UI prototype stage 8 / item 1: the "Stream" caption (it opens /
    // folds the stream row) is an icon now; open = full white with a
    // 1px underline bar, folded = 55%. While recording the elapsed time
    // stays as text (it is a value, not a label).
    className={`flex shrink-0 items-center gap-1 border-b px-1 py-1 text-[11px] uppercase tracking-wider transition-colors ${
      stream.isRecording
        ? 'border-transparent text-red-300'
        : stream.expanded
          ? 'border-white/70 text-white'
          : 'border-transparent text-white/55 hover:text-white'
    }`}
    title="Live Canvas Stream"
    aria-label="Live Canvas Stream"
  >
    {stream.isRecording && <Circle size={7} className="animate-pulse fill-red-400 text-red-400" />}
    {stream.isRecording ? formatElapsed(stream.elapsed) : <Radio size={15} strokeWidth={1.5} aria-hidden="true" />}
  </button>
);

/** Recording indicator for the stowed strip (display only). */
export const TransportStreamStripIndicator: React.FC<{ stream: TransportStreamState }> = ({ stream }) =>
  stream.isRecording ? (
    <span data-testid="transport-stream-rec" className="flex shrink-0 items-center gap-1 text-[10px] uppercase tracking-wider text-red-300">
      <Circle size={6} className="animate-pulse fill-red-400 text-red-400" />
      {formatElapsed(stream.elapsed)}
    </span>
  ) : null;

/** The inline stream controls that replace the macro strip while expanded. */
export const TransportStreamRow: React.FC<{ stream: TransportStreamState; onCopyObsUrl: () => void }> = ({ stream, onCopyObsUrl }) => {
  if (!stream.canRecord) {
    return (
      <div data-testid="transport-stream-row" className="flex min-w-0 flex-1 items-center gap-3 overflow-x-auto px-1 text-[11px] tracking-wider text-yellow-400/80">
        MediaRecorder not supported in this browser. Try Chrome or Firefox.
      </div>
    );
  }
  return (
    <div data-testid="transport-stream-row" className="mg-macro-scroll flex min-w-0 flex-1 items-center gap-4 overflow-x-auto px-1">
      {!stream.isRecording && (
        <>
          <div className="flex shrink-0 items-center gap-1">
            <span className="mr-0.5 text-[9px] uppercase tracking-[0.14em] text-white/35">FPS</span>
            {([24, 30, 60] as const).map((fps) => (
              <button key={fps} type="button" onClick={() => stream.setStreamFps(fps)} className={textOption(stream.streamFps === fps)}>
                {fps}
              </button>
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <span className="mr-0.5 text-[9px] uppercase tracking-[0.14em] text-white/35">Bitrate</span>
            {([4, 8, 16] as const).map((mb) => (
              <button key={mb} type="button" onClick={() => stream.setBitrate(mb)} className={textOption(stream.bitrate === mb)}>
                {mb} Mb
              </button>
            ))}
          </div>
        </>
      )}
      {!stream.isRecording ? (
        <button
          type="button"
          data-testid="transport-stream-start"
          onClick={stream.startRecording}
          className="flex shrink-0 items-center gap-1.5 px-1 py-1 text-[11px] uppercase tracking-wider text-red-300 transition-colors hover:text-red-200"
        >
          <Circle size={8} className="fill-red-400 text-red-400" />
          Rec
        </button>
      ) : (
        <button
          type="button"
          data-testid="transport-stream-stop"
          onClick={stream.stopRecording}
          className="flex shrink-0 items-center gap-1.5 px-1 py-1 text-[11px] uppercase tracking-wider text-white transition-colors hover:text-white/80"
        >
          <Square size={8} className="fill-white text-white" />
          Stop &amp; Save
          <span className="ml-1 font-mono text-red-300">{formatElapsed(stream.elapsed)}</span>
        </button>
      )}
      {stream.hasDownload && !stream.isRecording && (
        <button type="button" onClick={stream.downloadAgain} className={textOption(false)}>
          Download again
        </button>
      )}
      <button
        type="button"
        onClick={onCopyObsUrl}
        className={textOption(false)}
        title="OBS: Sources → + → Browser Source — paste this URL and match the canvas size (or use Screen Capture)."
      >
        Copy OBS URL
      </button>
    </div>
  );
};

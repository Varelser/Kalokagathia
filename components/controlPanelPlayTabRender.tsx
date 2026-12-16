import React from 'react';
import { LocateFixed, Network, Video } from 'lucide-react';
import type { ParticleConfig, PresetRecord } from '../types';
import { buildPresetVector, cosineSimilarity, projectPresetsTo2D } from '../lib/presetSimilarity';
import { DEFAULT_WARMUP_FRAMES, MAX_DETERMINISTIC_FRAMES, MAX_DETERMINISTIC_VIDEO_FRAMES, renderDeterministicSequence, renderDeterministicVideo, type DeterministicBackgroundMode, type DeterministicLoopMeasurement, type DeterministicSequencePart } from '../lib/deterministicRender';
import { VideoEncodeUnsupportedError, type VideoFormat } from '../lib/videoEncode';
import { PerformanceRecorder, deleteTakeFrame, frameIndexAt, parseTake, reconstructAt, reconstructInterpolatedAt, serializeTake, shiftTakeFrame, type PerformanceTake } from '../lib/performanceRecorder';
import { clearMotionReviewFindings, deriveLoopFindings, getMotionReviewFindings, recordMotionReviewFindings, subscribeMotionReviewFindings } from '../lib/motionReview';
import { effectivePosition, offsetFromEffective, padToWorld, withPosition, worldToPad } from '../lib/sourceEditor';
import { effectivePositionWithParents } from '../lib/sourceHierarchy';
import { Slider } from './controlPanelParts';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { SectionTitle } from './controlPanelPlayTabShared';
import { useT } from '../lib/i18n';

// App version handed to the deterministic renderer for its render.json
// manifest. Keep in sync with package.json "version" (the renderer must
// not import package.json, so the UI supplies it — see PRO1_BRIEF.md).
export const KALOKAGATHIA_APP_VERSION = '2.12.0';

// Phase C resolution presets for the deterministic renderer. 'canvas'
// captures at the canvas's current size (the pre-Phase-C behaviour);
// the others resize the renderer for the duration of the job.
export const DETERMINISTIC_RESOLUTION_PRESETS = [
  { id: 'canvas', labelId: 'play.render.resolutionCanvas', width: 0, height: 0 },
  { id: '1920x1080', labelId: 'play.render.resolution1920x1080', width: 1920, height: 1080 },
  { id: '3840x2160', labelId: 'play.render.resolution3840x2160', width: 3840, height: 2160 },
  { id: '1080x1920', labelId: 'play.render.resolution1080x1920', width: 1080, height: 1920 },
  { id: '1080x1080', labelId: 'play.render.resolution1080x1080', width: 1080, height: 1080 },
] as const;

export type DeterministicResolutionPresetId = (typeof DETERMINISTIC_RESOLUTION_PRESETS)[number]['id'];

/**
 * Motion Review findings (Phase 15, ink — small version): the
 * structured findings recorded from each loop measurement this
 * session, newest first. Record-and-present only — nothing here
 * changes the config or the render.
 */
const MotionReviewFindingsList: React.FC = () => {
  const t = useT();
  const [, setTick] = React.useState(0);
  React.useEffect(() => subscribeMotionReviewFindings(() => setTick((t) => t + 1)), []);
  const findings = getMotionReviewFindings();
  if (findings.length === 0) return null;
  const kindLabel = (kind: string) => (kind === 'loop-pop' ? t('play.render.motionKindLoopPop') : kind === 'loop-drift' ? t('play.render.motionKindLoopDrift') : kind);
  return (
    <div className="mt-2 rounded border border-white/10 p-2">
      <div className="mb-1 flex items-center justify-between">
        <div className="text-[9px] uppercase tracking-widest opacity-60">{t('play.render.motionHeading')}</div>
        <button type="button" className="text-[10px] text-white/50 underline" onClick={() => clearMotionReviewFindings()}>{t('global.gpgpuForcesMorph.eraseSaved')}</button>
      </div>
      <ul className="space-y-1">
        {findings.slice(0, 12).map((f) => (
          <li key={f.id} className="text-[11px] leading-relaxed text-white/70">
            <span className={f.severity === 'warn' ? 'text-amber-300' : 'text-white/50'}>
              {f.severity === 'warn' ? '▲' : t('play.render.motionBullet')} {kindLabel(f.kind)}
            </span>
            {' '}{t('play.render.motionFrameLine', { frameStart: f.frameStart, frameEnd: f.frameEnd, value: f.value.toFixed(2) })}
            {f.ratio !== null && t('play.render.motionMismatchPart', { ratio: (f.ratio * 100).toFixed(2) })}
            <span className="text-white/50"> — {f.note}</span>
          </li>
        ))}
      </ul>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        {t('play.render.motionNote')}
      </div>
    </div>
  );
};

export const DeterministicRenderControls: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
}> = ({ config, updateConfig }) => {
  const t = useT();
  const [seconds, setSeconds] = React.useState(3);
  const [fps, setFps] = React.useState(24);
  const [format, setFormat] = React.useState<'zip' | VideoFormat>('zip');
  const [resolution, setResolution] = React.useState<DeterministicResolutionPresetId>('canvas');
  const [loopMode, setLoopMode] = React.useState(false);
  const [loopReport, setLoopReport] = React.useState<DeterministicLoopMeasurement | null>(null);
  const [renderStatus, setRenderStatus] = React.useState('');
  const [rendering, setRendering] = React.useState(false);
  const resolutionPreset = DETERMINISTIC_RESOLUTION_PRESETS.find((preset) => preset.id === resolution)
    ?? DETERMINISTIC_RESOLUTION_PRESETS[0];
  const requestedFrames = Math.max(1, Math.round(seconds * fps));
  const isVideo = format !== 'zip';
  // Pro-1.1: the background mode is the deterministicBackgroundMode
  // config key (default 'opaque' = the exact legacy export). An unknown
  // persisted value is treated as 'opaque' rather than failing.
  const backgroundMode: DeterministicBackgroundMode =
    config.deterministicBackgroundMode === 'transparent' || config.deterministicBackgroundMode === 'unmult'
      ? config.deterministicBackgroundMode
      : 'opaque';
  // The video encoder has no alpha channel, so the transparent modes
  // are PNG-sequence only: the UI disables the combinations outright
  // (and renderDeterministicVideo throws as a backstop) instead of
  // silently rendering an opaque video.
  const videoBlockedByBackground = isVideo && backgroundMode !== 'opaque';
  // ZIP parts stream out of memory, so the sequence path takes the full
  // cap; the video path collects every frame for the encoder and is
  // capped lower (stated in the UI below).
  const frameCap = isVideo ? MAX_DETERMINISTIC_VIDEO_FRAMES : MAX_DETERMINISTIC_FRAMES;
  const frames = Math.min(frameCap, requestedFrames);
  const capped = frames < requestedFrames;

  const download = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const startRender = async () => {
    if (rendering) return;
    if (videoBlockedByBackground) {
      setRenderStatus(t('play.render.statusBgVideoBlocked'));
      return;
    }
    setRendering(true);
    setLoopReport(null);
    // Phase C: resolution preset + loop measurement ride along with
    // the job. measuredLoop is kept in a local (not only in state) so
    // the completion message below can quote the figures in the same
    // tick the render finishes.
    let measuredLoop: DeterministicLoopMeasurement | null = null;
    const onLoopMeasured = (measurement: DeterministicLoopMeasurement) => {
      measuredLoop = measurement;
      setLoopReport(measurement);
      // Motion Review (Phase 15, ink — small version): the same
      // measurement, recorded as structured findings.
      recordMotionReviewFindings(deriveLoopFindings(measurement, new Date().toISOString()));
    };
    const jobExtras = {
      ...(resolutionPreset.width > 0
        ? { width: resolutionPreset.width, height: resolutionPreset.height, resolutionLabel: resolutionPreset.id }
        : {}),
      loopMode,
    };
    const loopStatusText = () => (measuredLoop
      ? t('play.render.loopSeamStatus', { mean: measuredLoop.seamDriftMeanAbsDiff.toFixed(2), mismatch: (measuredLoop.seamDriftMismatchRatio * 100).toFixed(2), max: measuredLoop.seamMaxAbsDiff })
      : '');
    setRenderStatus(t('play.render.statusStarting'));
    try {
      if (format === 'zip') {
        let partTotal = 1;
        const downloadPart = (part: DeterministicSequencePart) => {
          partTotal = part.partCount;
          download(
            part.blob,
            part.partCount > 1 ? `monosphere-frames-part${part.part}-of-${part.partCount}.zip` : 'monosphere-frames.zip',
          );
          setRenderStatus(
            part.partCount > 1
              ? t('play.render.statusPartDownloaded', { part: part.part, partCount: part.partCount, first: part.firstFrame + 1, last: part.firstFrame + part.frames })
              : t('play.render.statusZipDownloaded'),
          );
        };
        await renderDeterministicSequence(
          { fps, frames, warmupFrames: DEFAULT_WARMUP_FRAMES, appVersion: KALOKAGATHIA_APP_VERSION, backgroundMode, ...jobExtras },
          (done, total) => {
            setRenderStatus(t('play.render.statusRenderingFrames', { done, total }));
          },
          downloadPart,
          onLoopMeasured,
        );
        setRenderStatus(
          partTotal > 1
            ? t('play.render.statusExportedParts', { frames, partTotal, fps, warmup: DEFAULT_WARMUP_FRAMES, loop: loopStatusText() })
            : t('play.render.statusExportedZip', { frames, fps, warmup: DEFAULT_WARMUP_FRAMES, loop: loopStatusText() }),
        );
      } else {
        const video = await renderDeterministicVideo(
          { fps, frames, warmupFrames: DEFAULT_WARMUP_FRAMES, appVersion: KALOKAGATHIA_APP_VERSION, backgroundMode, ...jobExtras },
          format,
          (done, total) => {
            setRenderStatus(t('play.render.statusEncodingFrames', { done, total }));
          },
          onLoopMeasured,
        );
        download(video, `monosphere-render.${format}`);
        setRenderStatus(
          t('play.render.statusExportedVideo', { frames, format: format.toUpperCase(), fps, warmup: DEFAULT_WARMUP_FRAMES, loop: loopStatusText() }),
        );
      }
    } catch (error) {
      if (error instanceof VideoEncodeUnsupportedError) {
        setRenderStatus(t('play.render.statusVideoUnsupported'));
      } else {
        setRenderStatus(t('play.render.statusRenderFailed'));
      }
    } finally {
      setRendering(false);
    }
  };

  return (
    <div className="mt-5 rounded-xl border border-white/10 bg-white/5 p-3 space-y-3">
      <p className="text-[11px] font-semibold tracking-wide">{t('play.render.heading')}</p>
      <p className="text-[11px] leading-relaxed text-white/45">
        {t('play.render.intro1', { fps })}
      </p>
      <p className="text-[11px] leading-relaxed text-white/45">
        {t('play.render.intro2', { warmup: DEFAULT_WARMUP_FRAMES, fps, maxFrames: MAX_DETERMINISTIC_FRAMES, maxVideoFrames: MAX_DETERMINISTIC_VIDEO_FRAMES, cappedSuffix: capped ? t('play.render.intro2CappedSuffix', { frames }) : '' })}
      </p>
      <Slider label={t('play.render.secondsLabel')} value={seconds} min={1} max={30} step={1} onChange={setSeconds} />
      <div className="flex items-center gap-2">
        <span className="text-[11px] text-white/50">FPS</span>
        {([12, 24, 30, 60] as const).map((option) => (
          <button
            key={option}
            onClick={() => setFps(option)}
            className={`px-3 py-1 rounded-full text-[10px] font-bold ${fps === option ? 'bg-white text-black' : 'bg-white/10 text-white/60'}`}
          >
            {option}
          </button>
        ))}
        <span className="ml-auto font-mono text-[10px] text-white/40">{frames} frames</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-white/50">{t('play.render.resolutionLabel')}</span>
        {DETERMINISTIC_RESOLUTION_PRESETS.map((option) => (
          <button
            key={option.id}
            onClick={() => setResolution(option.id)}
            className={`px-3 py-1 rounded-full text-[10px] font-bold ${resolution === option.id ? 'bg-white text-black' : 'bg-white/10 text-white/60'}`}
          >
            {t(option.labelId)}
          </button>
        ))}
      </div>
      {resolution === '3840x2160' && isVideo && (
        <p className="text-[11px] leading-relaxed text-amber-200/80">
          {t('play.render.video4kWarning')}
        </p>
      )}
      <div className="flex items-center gap-2">
        <span className="text-[11px] text-white/50">{t('play.render.formatLabel')}</span>
        {([
          { val: 'zip', label: t('play.render.formatZip') },
          { val: 'webm', label: t('play.render.formatWebm') },
          { val: 'mp4', label: t('play.render.formatMp4') },
        ] as const).map((option) => (
          <button
            key={option.val}
            onClick={() => setFormat(option.val)}
            disabled={backgroundMode !== 'opaque' && option.val !== 'zip'}
            title={backgroundMode !== 'opaque' && option.val !== 'zip' ? t('play.render.formatTitleBgZipOnly') : undefined}
            className={`px-3 py-1 rounded-full text-[10px] font-bold disabled:cursor-not-allowed disabled:opacity-30 ${format === option.val ? 'bg-white text-black' : 'bg-white/10 text-white/60'}`}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-white/50">{t('chrome.captionBackground')}</span>
        {([
          { val: 'opaque', label: t('play.render.bgOpaque') },
          { val: 'transparent', label: t('play.render.bgTransparent') },
          { val: 'unmult', label: t('play.render.bgUnmult') },
        ] as const).map((option) => (
          <button
            key={option.val}
            onClick={() => updateConfig('deterministicBackgroundMode', option.val)}
            disabled={isVideo && option.val !== 'opaque'}
            title={isVideo && option.val !== 'opaque' ? t('play.render.bgTitleVideoZipOnly') : undefined}
            className={`px-3 py-1 rounded-full text-[10px] font-bold disabled:cursor-not-allowed disabled:opacity-30 ${backgroundMode === option.val ? 'bg-white text-black' : 'bg-white/10 text-white/60'}`}
          >
            {option.label}
          </button>
        ))}
      </div>
      {backgroundMode === 'unmult' && (
        <p className="text-[11px] leading-relaxed text-white/45">
          {t('play.render.unmultNote')}
        </p>
      )}
      {backgroundMode === 'transparent' && (
        <p className="text-[11px] leading-relaxed text-white/45">
          {t('play.render.transparentNote')}
        </p>
      )}
      {videoBlockedByBackground && (
        <p className="text-[11px] leading-relaxed text-amber-200/80">
          {t('play.render.bgVideoComboWarning')}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-white/50">{t('play.render.loopLabel')}</span>
        <button
          onClick={() => setLoopMode((prev) => !prev)}
          className={`px-3 py-1 rounded-full text-[10px] font-bold ${loopMode ? 'bg-white text-black' : 'bg-white/10 text-white/60'}`}
        >
          {loopMode ? t('play.render.loopMeasureOn') : t('play.render.loopMeasureOff')}
        </button>
        <span className="text-[10px] leading-relaxed text-white/40">
          {t('play.render.loopNote')}
        </span>
      </div>
      <button
        onClick={startRender}
        disabled={rendering || videoBlockedByBackground}
        className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
      >
        {rendering ? t('play.render.renderingBusy') : format === 'zip' ? t('play.render.exportPngZip') : t('play.render.exportVideo', { format: format.toUpperCase() })}
      </button>
      {renderStatus && <p className="text-[11px] text-white/55">{renderStatus}</p>}
      {loopReport && (
        <p className="text-[11px] leading-relaxed text-white/55">
          {t('play.render.loopReportLine1', { periodFrames: loopReport.periodFrames, periodSeconds: loopReport.periodSeconds.toFixed(2) })}
          {t('play.render.loopReportDrift', { mean: loopReport.seamDriftMeanAbsDiff.toFixed(2), mismatch: (loopReport.seamDriftMismatchRatio * 100).toFixed(2), max: loopReport.seamMaxAbsDiff })}
          {t('play.render.loopReportJump', { mean: loopReport.seamJumpMeanAbsDiff.toFixed(2), mismatch: (loopReport.seamJumpMismatchRatio * 100).toFixed(2) })}
          {loopReport.seamDriftMeanAbsDiff < 0.5
            ? t('play.render.loopReportDriftNearZero')
            : t('play.render.loopReportDriftRemains')}
        </p>
      )}
      <MotionReviewFindingsList />
    </div>
  );
};

export const PERFORMANCE_MAX_MS = 120_000;
export const PERFORMANCE_SAMPLE_MS = 150;

export const PerformanceSection: React.FC<{
  config: ParticleConfig;
  onApplyConfig?: ControlPanelContentProps['onApplyConfig'];
  onApplyConfigSilent?: ControlPanelContentProps['onApplyConfigSilent'];
}> = ({ config, onApplyConfig, onApplyConfigSilent }) => {
  const t = useT();
  const [isRecording, setIsRecording] = React.useState(false);
  const [take, setTake] = React.useState<PerformanceTake | null>(null);
  const [recordElapsed, setRecordElapsed] = React.useState(0);
  const [isPlaying, setIsPlaying] = React.useState(false);
  const [loop, setLoop] = React.useState(true);
  const [playhead, setPlayhead] = React.useState(0);
  const [interpolate, setInterpolate] = React.useState(true);
  const [exportBusy, setExportBusy] = React.useState(false);
  const [exportNote, setExportNote] = React.useState('');
  const takeFileRef = React.useRef<HTMLInputElement | null>(null);

  const configRef = React.useRef(config);
  configRef.current = config;
  const recorderRef = React.useRef<PerformanceRecorder | null>(null);
  const recordStartRef = React.useRef(0);
  const playheadRef = React.useRef(0);
  playheadRef.current = playhead;

  const stopRecording = React.useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    const elapsed = Math.min(performance.now() - recordStartRef.current, PERFORMANCE_MAX_MS);
    recorder.sample(configRef.current, elapsed);
    setTake(recorder.finish(elapsed));
    recorderRef.current = null;
    setIsRecording(false);
    setPlayhead(0);
  }, []);

  React.useEffect(() => {
    if (!isRecording) return;
    const timer = window.setInterval(() => {
      const recorder = recorderRef.current;
      if (!recorder) return;
      const t = performance.now() - recordStartRef.current;
      if (t >= PERFORMANCE_MAX_MS) {
        stopRecording();
        return;
      }
      recorder.sample(configRef.current, t);
      setRecordElapsed(t);
    }, PERFORMANCE_SAMPLE_MS);
    return () => window.clearInterval(timer);
  }, [isRecording, stopRecording]);

  React.useEffect(() => {
    if (!isPlaying || !take || !onApplyConfig) return;
    // #293: the ticks below apply through the silent variant —
    // a tick is the continuation of the performance, not a new
    // config document, so it must not reset the accumulated
    // auto-rotation. The start and loop-wrap base applies in
    // this same effect keep the issuing entry (onApplyConfig):
    // a take starts there as a new document.
    const applyTick = onApplyConfigSilent ?? onApplyConfig;
    const playback = {
      startStamp: performance.now(),
      startOffset: playheadRef.current >= take.durationMs ? 0 : playheadRef.current,
      lastIndex: -2,
    };
    if (playback.startOffset === 0) onApplyConfig(take.base);
    const timer = window.setInterval(() => {
      let t = playback.startOffset + (performance.now() - playback.startStamp);
      if (t >= take.durationMs) {
        if (loop && take.durationMs > 0) {
          onApplyConfig(take.base);
          playback.startStamp = performance.now();
          playback.startOffset = 0;
          playback.lastIndex = -2;
          t = 0;
        } else {
          setPlayhead(take.durationMs);
          setIsPlaying(false);
          return;
        }
      }
      setPlayhead(t);
      const index = frameIndexAt(take, t);
      if (interpolate) {
        // Interpolated playback: numeric keys move continuously, so the
        // config is applied on every tick, not only at keyframes.
        if (index >= 0) applyTick(reconstructInterpolatedAt(take, t));
        playback.lastIndex = index;
      } else if (index !== playback.lastIndex) {
        playback.lastIndex = index;
        if (index >= 0) applyTick(reconstructAt(take, t));
      }
    }, 50);
    return () => window.clearInterval(timer);
  }, [isPlaying, take, loop, onApplyConfig, onApplyConfigSilent, interpolate]);

  const startRecording = () => {
    recorderRef.current = new PerformanceRecorder(configRef.current);
    recordStartRef.current = performance.now();
    setRecordElapsed(0);
    setIsPlaying(false);
    setIsRecording(true);
  };

  const scrub = (value: number) => {
    if (!take || !onApplyConfig) return;
    setIsPlaying(false);
    setPlayhead(value);
    onApplyConfig(interpolate ? reconstructInterpolatedAt(take, value) : reconstructAt(take, value));
  };

  const handleExportTake = () => {
    if (!take) return;
    const blob = new Blob([serializeTake(take)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kalokagathia_take_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportTake = async (file: File) => {
    const parsed = parseTake(await file.text());
    if (!parsed) {
      setExportNote(t('play.render.perfImportFailed'));
      return;
    }
    setIsPlaying(false);
    setTake(parsed);
    setPlayhead(0);
    setExportNote(t('play.render.perfImported', { frames: parsed.frames.length }));
  };

  // Export the take through the deterministic render pipeline: the take
  // drives the config at exact frame timestamps while the scene is
  // stepped with a fixed timestep, producing a PNG sequence ZIP.
  const handleDeterministicExport = async () => {
    if (!take || !onApplyConfig || exportBusy) return;
    setExportBusy(true);
    setExportNote('');
    try {
      onApplyConfig(take.base);
      const fps = 30;
      const requestedFrames = Math.max(1, Math.ceil((take.durationMs / 1000) * fps));
      const frames = Math.min(MAX_DETERMINISTIC_FRAMES, requestedFrames);
      const truncated = frames < requestedFrames;
      // The renderer's applyAt receives stepped-clock time including the
      // warmup; offset by the warmup so captured frame i still applies the
      // take at its own (i+1)/fps (warmup steps land at t <= 0, i.e. the
      // take's initial config — the base applied above).
      const warmupSeconds = DEFAULT_WARMUP_FRAMES / fps;
      let partTotal = 1;
      await renderDeterministicSequence(
        {
          fps,
          frames,
          warmupFrames: DEFAULT_WARMUP_FRAMES,
          appVersion: KALOKAGATHIA_APP_VERSION,
          // The take export keeps its pre-Pro-1.1 opaque behaviour
          // regardless of the render panel's background-mode key.
          backgroundMode: 'opaque',
          applyAt: (tSec: number) => onApplyConfig(reconstructInterpolatedAt(take, Math.max(0, (tSec - warmupSeconds) * 1000))),
        },
        (done, total) => setExportNote(t('play.render.perfDeterministicProgress', { done, total })),
        (part) => {
          partTotal = part.partCount;
          const url = URL.createObjectURL(part.blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = part.partCount > 1
            ? `kalokagathia_take_frames_part${part.part}-of-${part.partCount}_${Date.now()}.zip`
            : `kalokagathia_take_frames_${Date.now()}.zip`;
          a.click();
          URL.revokeObjectURL(url);
        },
      );
      setExportNote(t('play.render.perfDeterministicDone', { frames, parts: partTotal > 1 ? t('play.render.perfDeterministicPartsSuffix', { partTotal }) : '', truncated: truncated ? t('play.render.perfDeterministicTruncatedSuffix', { max: MAX_DETERMINISTIC_FRAMES }) : '' }));
    } catch {
      setExportNote(t('play.render.perfDeterministicFailed'));
    } finally {
      setExportBusy(false);
    }
  };

  const formatTime = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  const canPlay = Boolean(take && take.frames.length > 0 && onApplyConfig);

  return (
    <section>
      <SectionTitle icon={<Video size={12} />}>{t('play.render.perfHeading')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.render.perfIntro')}
      </p>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        {!isRecording ? (
          <button
            onClick={startRecording}
            className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors"
          >
            {t('play.render.perfRecordStart')}
          </button>
        ) : (
          <button
            onClick={stopRecording}
            className="px-4 py-2 rounded-full bg-red-400 text-black text-[10px] font-bold uppercase tracking-widest hover:bg-red-300 transition-colors"
          >
            {t('play.render.perfRecordStop', { time: formatTime(recordElapsed) })}
          </button>
        )}
        {take && !isRecording && (
          <span className="text-[11px] text-white/55">
            {t('play.render.perfTakeInfo', { duration: formatTime(take.durationMs), frames: take.frames.length })}
          </span>
        )}
      </div>
      {take && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {!isPlaying ? (
              <button
                onClick={() => canPlay && setIsPlaying(true)}
                disabled={!canPlay}
                className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
              >
                {t('play.render.perfPlay')}
              </button>
            ) : (
              <button
                onClick={() => setIsPlaying(false)}
                className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors"
              >
                {t('play.render.perfPause')}
              </button>
            )}
            <button
              onClick={() => setLoop((prev) => !prev)}
              className={`px-3 py-2 rounded-full border text-[10px] uppercase tracking-widest transition-colors ${
                loop ? 'border-white/60 text-white' : 'border-white/15 text-white/40'
              }`}
            >
              {t('play.render.loopLabel')} {loop ? 'ON' : 'OFF'}
            </button>
            <button
              onClick={() => setInterpolate((prev) => !prev)}
              data-testid="take-interpolate"
              title={t('play.render.perfInterpolateTitle')}
              className={`px-3 py-2 rounded-full border text-[10px] uppercase tracking-widest transition-colors ${
                interpolate ? 'border-white/60 text-white' : 'border-white/15 text-white/40'
              }`}
            >
              {t('play.render.perfInterpolate')} {interpolate ? 'ON' : 'OFF'}
            </button>
            <button
              onClick={() => {
                setIsPlaying(false);
                setTake(null);
                setPlayhead(0);
              }}
              className="px-3 py-2 rounded-full border border-white/15 text-[10px] uppercase tracking-widest text-white/40 hover:bg-white/10"
            >
              {t('play.render.perfClearTake')}
            </button>
            <span className="font-mono text-[11px] text-white/50">
              {formatTime(playhead)} / {formatTime(take.durationMs)}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={Math.max(1, take.durationMs)}
            step={10}
            value={Math.min(playhead, take.durationMs)}
            onChange={(event) => scrub(Number(event.target.value))}
            className="w-full accent-white"
            aria-label={t('play.render.perfScrubAria')}
          />
          <p className="text-[10px] text-white/30">
            {t('play.render.perfScrubNote')}
          </p>
          <div className="border-t border-white/10 pt-3">
            <div className="mb-2 text-[10px] uppercase tracking-widest text-white/50">{t('play.render.perfTimelineHeading', { frames: take.frames.length })}</div>
            <div className="max-h-44 space-y-1 overflow-y-auto pr-1" data-testid="take-timeline">
              {take.frames.map((frame, index) => (
                <div key={`${frame.t}-${index}`} className="flex items-center gap-2 rounded border border-white/10 bg-white/5 px-2 py-1">
                  <input
                    type="number"
                    min={0}
                    max={take.durationMs}
                    step={50}
                    value={frame.t}
                    onChange={(event) => setTake((prev) => (prev ? shiftTakeFrame(prev, index, Number(event.target.value)) : prev))}
                    className="w-20 rounded bg-black/40 px-1 py-0.5 font-mono text-[10px] text-white/85 outline-none"
                    aria-label={t('play.render.perfKeyframeTimeAria')}
                  />
                  <span className="flex-1 truncate text-[10px] text-white/50">
                    {Object.keys(frame.changes).slice(0, 3).join(', ')}
                    {Object.keys(frame.changes).length > 3 ? t('play.render.perfOthersSuffix', { count: Object.keys(frame.changes).length - 3 }) : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => setTake((prev) => (prev ? deleteTakeFrame(prev, index) : prev))}
                    className="rounded border border-white/15 px-2 py-0.5 text-[9px] uppercase tracking-widest text-white/60 hover:bg-white/10"
                  >
                    {t('settings.delete')}
                  </button>
                </div>
              ))}
              {take.frames.length === 0 && <p className="text-[10px] text-white/35">{t('play.render.perfNoKeyframes')}</p>}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-3">
            <button
              type="button"
              onClick={handleExportTake}
              data-testid="take-export-json"
              className="rounded border border-white/20 px-3 py-1.5 text-[10px] tracking-wider text-white/80 transition-colors hover:bg-white/10"
            >
              {t('play.render.perfExportJson')}
            </button>
            <button
              type="button"
              onClick={() => takeFileRef.current?.click()}
              className="rounded border border-white/20 px-3 py-1.5 text-[10px] tracking-wider text-white/80 transition-colors hover:bg-white/10"
            >
              {t('play.render.perfImport')}
            </button>
            <input
              ref={takeFileRef}
              type="file"
              accept="application/json"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void handleImportTake(file);
                event.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => void handleDeterministicExport()}
              disabled={exportBusy || !onApplyConfig}
              data-testid="take-export-deterministic"
              className="rounded border border-white/20 px-3 py-1.5 text-[10px] tracking-wider text-white/80 transition-colors hover:bg-white/10 disabled:opacity-40"
            >
              {exportBusy ? t('play.render.perfExportBusy') : t('play.render.perfExportDeterministic')}
            </button>
            {exportNote ? <span className="w-full text-[10px] text-emerald-300/90" data-testid="take-export-note">{exportNote}</span> : null}
          </div>
        </div>
      )}
    </section>
  );
};

export type SourceLayerIndex = 1 | 2 | 3;

export const SourceEditorSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
}> = ({ config, updateConfig }) => {
  const t = useT();
  const write = updateConfig as (key: keyof ParticleConfig, value: ParticleConfig[keyof ParticleConfig]) => void;
  const [layer, setLayer] = React.useState<SourceLayerIndex>(2);
  const [selected, setSelected] = React.useState(0);
  const padRef = React.useRef<HTMLDivElement | null>(null);
  const dragIndexRef = React.useRef<number | null>(null);

  const prefix = `layer${layer}` as 'layer1' | 'layer2' | 'layer3';
  const positionsKey = `${prefix}SourcePositions` as keyof ParticleConfig;
  const parentsKey = `${prefix}SourceParents` as keyof ParticleConfig;
  const parents = (config[parentsKey] as number[] | undefined) ?? [];
  const countKey = `${prefix}SourceCount` as keyof ParticleConfig;
  const spreadKey = `${prefix}SourceSpread` as keyof ParticleConfig;
  const positions = (config[positionsKey] as { x: number; y: number; z: number }[] | undefined) ?? [];
  const count = Math.max(1, Math.min(50, Math.round((config[countKey] as number) || 1)));
  const spread = (config[spreadKey] as number) || 0;
  const validSelected = Math.min(selected, count - 1);

  const offsetAt = (index: number) => positions[index] ?? { x: 0, y: 0, z: 0 };
  const effectiveAt = (index: number) => effectivePositionWithParents(positions, parents, index, count, spread);

  const moveSelectedTo = (index: number, worldX: number, worldZ: number) => {
    const current = offsetAt(index);
    // With a parent, the drag target is the effective position, so
    // the parent's contribution is subtracted back out before the
    // ring conversion (parent contribution = effective - base).
    const base = effectivePosition(current, index, count, spread);
    const eff = effectiveAt(index);
    const parentX = eff.x - base.x;
    const parentZ = eff.z - base.z;
    const nextOffset = offsetFromEffective({ x: worldX - parentX, y: current.y, z: worldZ - parentZ }, index, count, spread);
    write(positionsKey, withPosition(positions, count, index, nextOffset));
  };

  const handlePointer = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.buttons !== 1 && event.type !== 'pointerdown') return;
    const rect = padRef.current?.getBoundingClientRect();
    if (!rect) return;
    const rx = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const ry = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    const world = padToWorld(rx, ry);
    if (event.type === 'pointerdown' || dragIndexRef.current === null) {
      let nearest = 0;
      let nearestDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < count; i++) {
        const pad = worldToPad(effectiveAt(i));
        const d = (pad.rx - rx) ** 2 + (pad.ry - ry) ** 2;
        if (d < nearestDist) {
          nearestDist = d;
          nearest = i;
        }
      }
      dragIndexRef.current = nearest;
      setSelected(nearest);
    }
    moveSelectedTo(dragIndexRef.current, world.x, world.z);
  };

  const endDrag = () => {
    dragIndexRef.current = null;
  };

  const selectedOffset = offsetAt(validSelected);
  const selectedEffective = effectiveAt(validSelected);

  const selectClass =
    'bg-white/5 border border-white/10 rounded px-2 py-2 text-xs outline-none focus:border-white/40';

  return (
    <section>
      <SectionTitle icon={<LocateFixed size={12} />}>{t('play.render.sourceHeading')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.render.sourceIntro')}
      </p>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <select
          value={layer}
          onChange={(event) => {
            setLayer(Number(event.target.value) as SourceLayerIndex);
            setSelected(0);
          }}
          className={selectClass}
        >
          <option value={1} className="bg-neutral-900">Layer 1</option>
          <option value={2} className="bg-neutral-900">Layer 2</option>
          <option value={3} className="bg-neutral-900">Layer 3</option>
        </select>
        <span className="text-[11px] text-white/55">
          {t('play.render.sourceCountInfo', { count, spread })}
        </span>
        {spread !== 0 && (
          <button
            onClick={() => write(spreadKey, 0)}
            className="px-3 py-1.5 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10"
          >
            {t('play.render.sourceResetSpread')}
          </button>
        )}
      </div>
      <div
        ref={padRef}
        onPointerDown={handlePointer}
        onPointerMove={handlePointer}
        onPointerUp={endDrag}
        onPointerLeave={endDrag}
        className="relative h-56 rounded-xl border border-white/15 bg-white/5 overflow-hidden touch-none cursor-crosshair select-none mb-3"
      >
        <div className="absolute inset-x-0 top-1/2 h-px bg-white/10" />
        <div className="absolute inset-y-0 left-1/2 w-px bg-white/10" />
        <span className="absolute right-2 top-1.5 text-[9px] uppercase tracking-widest text-white/30">X →</span>
        <span className="absolute left-2 bottom-1.5 text-[9px] uppercase tracking-widest text-white/30">↓ Z</span>
        {Array.from({ length: count }).map((_, index) => {
          const pad = worldToPad(effectiveAt(index));
          const isSelected = index === validSelected;
          return (
            <div
              key={index}
              className={`absolute -ml-2 -mt-2 flex items-center justify-center rounded-full text-[8px] font-bold ${
                isSelected
                  ? 'h-5 w-5 -ml-2.5 -mt-2.5 bg-white text-black shadow-[0_0_12px_rgba(255,255,255,0.8)] z-10'
                  : 'h-4 w-4 bg-white/35 text-black/70'
              }`}
              style={{ left: `${pad.rx * 100}%`, top: `${pad.ry * 100}%` }}
            >
              {index + 1}
            </div>
          );
        })}
      </div>
      <div className="space-y-2">
        <label className="block">
          <span className="block text-[10px] uppercase tracking-widest text-white/40 mb-1">
            {t('play.render.sourceHeightLabel', { index: validSelected + 1, y: Math.round(selectedOffset.y) })}
          </span>
          <input
            type="range"
            min={-5000}
            max={5000}
            step={10}
            value={selectedOffset.y}
            onChange={(event) => {
              const y = Number(event.target.value);
              write(positionsKey, withPosition(positions, count, validSelected, { ...selectedOffset, y }));
            }}
            className="w-full accent-white"
          />
        </label>
        <label className="block">
          <span className="block text-[10px] uppercase tracking-widest text-white/40 mb-1">
            {t('play.render.sourceParentLabel', { index: validSelected + 1 })}
          </span>
          <input
            type="number"
            min={-1}
            max={count - 1}
            step={1}
            value={parents[validSelected] ?? -1}
            onChange={(event) => {
              const next = [...parents];
              while (next.length < count) next.push(-1);
              next[validSelected] = Math.round(Number(event.target.value) || -1);
              write(parentsKey, next);
            }}
            className="w-full bg-white/5 border border-white/10 rounded px-2 py-2 text-xs outline-none focus:border-white/40"
          />
        </label>
        <label className="block">
          <span className="block text-[10px] uppercase tracking-widest text-white/40 mb-1">
            {t('play.render.sourceSpreadLabel', { spread })}
          </span>
          <input
            type="range"
            min={0}
            max={20000}
            step={10}
            value={spread}
            onChange={(event) => write(spreadKey, Number(event.target.value))}
            className="w-full accent-white"
          />
        </label>
        <p className="font-mono text-[10px] text-white/35">
          {t('play.render.sourceEffectiveInfo', { index: validSelected + 1, x: Math.round(selectedEffective.x), y: Math.round(selectedEffective.y), z: Math.round(selectedEffective.z), ox: Math.round(selectedOffset.x), oy: Math.round(selectedOffset.y), oz: Math.round(selectedOffset.z) })}
        </p>
      </div>
    </section>
  );
};

export const SimilaritySection: React.FC<{
  presets: PresetRecord[];
  activePresetId: string | null;
  onLoadPreset: (presetId: string) => void;
}> = ({ presets, activePresetId, onLoadPreset }) => {
  const t = useT();
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const effectiveSelectedId =
    selectedId && presets.some((preset) => preset.id === selectedId)
      ? selectedId
      : (activePresetId ?? presets[0]?.id ?? null);

  const vectors = React.useMemo(() => {
    const map = new Map<string, number[]>();
    for (const preset of presets) map.set(preset.id, buildPresetVector(preset.config));
    return map;
  }, [presets]);

  const points = React.useMemo(() => projectPresetsTo2D(presets), [presets]);
  const pointById = React.useMemo(() => new Map(points.map((point) => [point.id, point])), [points]);

  const neighbors = React.useMemo(() => {
    if (!effectiveSelectedId) return [];
    const target = vectors.get(effectiveSelectedId);
    if (!target) return [];
    return presets
      .filter((preset) => preset.id !== effectiveSelectedId)
      .map((preset) => ({
        preset,
        similarity: cosineSimilarity(target, vectors.get(preset.id) ?? []),
      }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 8);
  }, [presets, vectors, effectiveSelectedId]);

  const selectedPreset = presets.find((preset) => preset.id === effectiveSelectedId) ?? null;

  return (
    <section>
      <SectionTitle icon={<Network size={12} />}>{t('play.render.similarityHeading')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('play.render.similarityIntro')}
      </p>
      <div className="rounded-xl border border-white/10 bg-black/40 overflow-hidden mb-3">
        <svg viewBox="0 0 100 62" className="w-full block" role="img" aria-label={t('play.render.similarityMapAria')}>
          {points.map((point) => {
            const isSelected = point.id === effectiveSelectedId;
            const isActive = point.id === activePresetId;
            return (
              <circle
                key={point.id}
                cx={4 + point.x * 92}
                cy={4 + point.y * 54}
                r={isSelected ? 1.7 : 0.85}
                fill={isSelected ? '#ffffff' : isActive ? '#d4d4d4' : 'rgba(255,255,255,0.38)'}
                stroke={isActive ? '#ffffff' : 'none'}
                strokeWidth={isActive ? 0.35 : 0}
                className="cursor-pointer"
                onClick={() => setSelectedId(point.id)}
              >
                <title>{presets.find((preset) => preset.id === point.id)?.name ?? point.id}</title>
              </circle>
            );
          })}
        </svg>
      </div>
      {selectedPreset && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] text-white/70 truncate">
              {t('play.render.similaritySelected')}<span className="text-white font-medium">{selectedPreset.name}</span>
              <span className="font-mono text-[9px] uppercase tracking-wider text-white/35 ml-2">
                {selectedPreset.config.layer2Type} / {selectedPreset.config.layer3Type}
              </span>
            </p>
            <button
              onClick={() => onLoadPreset(selectedPreset.id)}
              className="px-3 py-1.5 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors shrink-0"
            >
              {t('play.render.similarityTry')}
            </button>
          </div>
          <ul className="divide-y divide-white/5">
            {neighbors.map(({ preset, similarity }) => (
              <li key={preset.id} className="flex items-center justify-between gap-2 py-1.5">
                <button onClick={() => setSelectedId(preset.id)} className="text-left min-w-0">
                  <span className="block truncate text-[11px] text-white/75 hover:text-white transition-colors">{preset.name}</span>
                  <span className="block font-mono text-[9px] uppercase tracking-wider text-white/35">
                    {preset.config.layer2Type} / {preset.config.layer3Type}
                  </span>
                </button>
                <span className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-[10px] text-white/50">{Math.round(similarity * 100)}%</span>
                  <button
                    onClick={() => onLoadPreset(preset.id)}
                    className="px-2.5 py-1 rounded-full bg-white/10 text-white/70 text-[10px] font-bold uppercase tracking-widest hover:bg-white/20 transition-colors"
                  >
                    {t('play.render.similarityTry')}
                  </button>
                </span>
              </li>
            ))}
          </ul>
          {pointById.size === 0 && <p className="text-[11px] text-white/35">{t('play.render.similarityNoPresets')}</p>}
        </div>
      )}
    </section>
  );
};


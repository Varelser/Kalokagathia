import React from 'react';
import type { ParticleConfig, PresetRecord } from '../types';
import { AppScene } from './AppScene';
import type { SceneAudioLevels } from './AppSceneTypes';
import { getInterLayerContactAmount } from '../lib/appState';
import {
  configIdentityToken,
  readShelfPreviewDebounceMs,
  safeContactAmount,
  truncateErrorMessage,
} from '../lib/shelfPreviewGuard';

/**
 * D-06 idea 4 (Sugi 2026-12-01): hover preview for the preset shelf.
 * The preview lives in a FIXED frame in the shelf panel's fixed
 * header zone — ControlPanelShelf renders it between the tab bar
 * and the scrollable shelf content, OUTSIDE the scroll area, so
 * the shelf's scroll length never grows by the frame and the main
 * canvas is never redrawn or covered. (Integration form decided
 * 2026-12-02: the prototype's sticky placement inside the scroll
 * area was replaced by this fixed-header placement.) Hovering a
 * preset card points the frame's own small AppScene at that
 * preset's config (the same "second AppScene with another config"
 * mechanism AppComparePreview already uses); leaving the card
 * returns the frame to the active preset. Generated-collection
 * entries carry no local config (they are fetched on load), so
 * the frame shows the reason instead of a render — the sheet's
 * reason-giving display. Display-only: no storage, no config
 * writes.
 */

const ZERO_LEVELS: SceneAudioLevels = {
  bass: 0, treble: 0, pulse: 0, bandA: 0, bandB: 0,
  sub: 0, low: 0, mid: 0, high: 0, presence: 0, level: 0,
};

class PreviewErrorBoundary extends React.Component<
  { children: React.ReactNode; resetToken?: number },
  { error: string | null }
> {
  override state: { error: string | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: string } {
    return { error: truncateErrorMessage(error instanceof Error ? error.message : String(error)) };
  }

  // R1 L-1: the error used to vanish without a trace.
  override componentDidCatch(error: unknown): void {
    console.error('[kalokagathia] shelf preview failed to render:', error);
  }

  // R1 L-1: recover when the same preset id gets a new config (overwrite).
  // resetToken is the config's identity token; the boundary's own key only
  // changes with the preset id.
  override componentDidUpdate(prev: { resetToken?: number }): void {
    if (this.state.error !== null && prev.resetToken !== this.props.resetToken) {
      this.setState({ error: null });
    }
  }

  override render() {
    if (this.state.error) {
      return (
        <div data-testid="shelf-preview-note" className="flex h-full items-center justify-center px-4 text-center text-[11px] leading-relaxed text-white/55">
          このプリセットはプレビューを描画できませんでした（{this.state.error}）
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * R1 M-2: lives INSIDE the boundary. JSX props written under
 * <PreviewErrorBoundary> are still evaluated by ShelfPreviewFrame's own
 * render, i.e. outside the boundary; a throwing contact-amount call
 * therefore has to be evaluated by a child component.
 */
const PreviewScene: React.FC<{
  config: ParticleConfig;
  audioRef: React.MutableRefObject<SceneAudioLevels>;
  rendererRef: React.MutableRefObject<null>;
}> = ({ config, audioRef, rendererRef }) => (
  <AppScene
    audioRef={audioRef}
    config={config}
    deterministicRenderEnabled={false}
    stateCacheFrameProviderEnabled={false}
    interLayerContactAmount={safeContactAmount(config, getInterLayerContactAmount)}
    isPlaying
    isSequencePlaying={false}
    rendererRef={rendererRef}
    saveTrigger={0}
    sequenceStepProgress={0}
  />
);

/**
 * R1 M-8: settle the hovered preset before mounting a scene for it (each
 * mount is a separate WebGL context). 0 ms returns the preset directly.
 */
function useSettledPreset(preset: PresetRecord | null): PresetRecord | null {
  const delayMs = React.useMemo(() => {
    try { return readShelfPreviewDebounceMs(window.localStorage); } catch { return readShelfPreviewDebounceMs(null); }
  }, []);
  const [shown, setShown] = React.useState<PresetRecord | null>(preset);
  React.useEffect(() => {
    if (delayMs <= 0) return undefined;
    const timer = window.setTimeout(() => setShown(preset), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs, preset]);
  return delayMs <= 0 ? preset : shown;
}

export const ShelfPreviewFrame: React.FC<{
  /** Preset whose config the frame renders (hovered, else active). */
  preset: PresetRecord | null;
  /** When set, the frame shows this reason instead of rendering
   *  (e.g. a generated entry whose config is not local). */
  note?: string | null;
  noteTitle?: string | null;
}> = ({ preset: requestedPreset, note, noteTitle }) => {
  const preset = useSettledPreset(requestedPreset);
  const audioRef = React.useRef<SceneAudioLevels>({ ...ZERO_LEVELS });
  const rendererRef = React.useRef(null);
  const config: ParticleConfig | null = preset?.config ?? null;
  return (
    <div
      data-testid="shelf-preview-frame"
      className="overflow-hidden rounded-xl border border-white/12 bg-neutral-950/95 shadow-lg"
    >
      <div className="relative h-[168px]" data-testid="shelf-preview-stage">
        {note ? (
          <div data-testid="shelf-preview-note" className="flex h-full flex-col items-center justify-center gap-1 px-4 text-center">
            {noteTitle && <div className="text-[11px] font-semibold tracking-wide text-white/80">{noteTitle}</div>}
            <div className="text-[11px] leading-relaxed text-white/55">{note}</div>
          </div>
        ) : config ? (
          <PreviewErrorBoundary key={preset?.id ?? 'none'} resetToken={configIdentityToken(config)}>
            <div className="absolute inset-0" data-testid="shelf-preview-canvas">
              <PreviewScene config={config} audioRef={audioRef} rendererRef={rendererRef} />
            </div>
          </PreviewErrorBoundary>
        ) : (
          <div data-testid="shelf-preview-note" className="flex h-full items-center justify-center px-4 text-center text-[11px] leading-relaxed text-white/55">
            プリセットにカーソルを合わせると、ここに描画プレビューが出ます
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-white/10 px-3 py-1.5">
        <span className="text-[9px] uppercase tracking-widest text-white/40">Preview</span>
        <span data-testid="shelf-preview-name" className="min-w-0 truncate text-[11px] tracking-wide text-white/80">
          {note ? (noteTitle ?? '') : (preset?.name ?? '')}
        </span>
      </div>
    </div>
  );
};

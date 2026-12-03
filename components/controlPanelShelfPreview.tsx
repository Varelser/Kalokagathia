import React from 'react';
import type { ParticleConfig, PresetRecord } from '../types';
import { AppScene } from './AppScene';
import type { SceneAudioLevels } from './AppSceneTypes';
import { getInterLayerContactAmount } from '../lib/appState';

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
  { children: React.ReactNode },
  { error: string | null }
> {
  override state: { error: string | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: string } {
    return { error: error instanceof Error ? error.message : String(error) };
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

export const ShelfPreviewFrame: React.FC<{
  /** Preset whose config the frame renders (hovered, else active). */
  preset: PresetRecord | null;
  /** When set, the frame shows this reason instead of rendering
   *  (e.g. a generated entry whose config is not local). */
  note?: string | null;
  noteTitle?: string | null;
}> = ({ preset, note, noteTitle }) => {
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
          <PreviewErrorBoundary key={preset?.id ?? 'none'}>
            <div className="absolute inset-0" data-testid="shelf-preview-canvas">
              <AppScene
                audioRef={audioRef}
                config={config}
                deterministicRenderEnabled={false}
                stateCacheFrameProviderEnabled={false}
                interLayerContactAmount={getInterLayerContactAmount(config)}
                isPlaying
                isSequencePlaying={false}
                rendererRef={rendererRef}
                saveTrigger={0}
                sequenceStepProgress={0}
              />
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

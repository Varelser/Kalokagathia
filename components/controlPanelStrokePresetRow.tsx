import React from 'react';
import {
  STROKE_PRESET_CATEGORY_LABELS,
  STROKE_PRESET_CATEGORY_ORDER,
  STROKE_PRESET_SHAPES,
  strokePresetShapeForSvg,
} from '../lib/gpgpuStrokePresets';

interface StrokePresetRowProps {
  /** The text the SVG editor currently shows (draft ?? config). */
  value: string;
  /** Fill the SVG draft with the picked preset document. */
  onPick: (svg: string) => void;
}

/**
 * Path Assets block's preset-shape picker (MORPH-3D): the
 * 18 bundled stroke preset shapes (lib/gpgpuStrokePresets.ts),
 * grouped by category. Picking one only fills the authored
 * SVG editor's draft with the preset document — the section's
 * usual Draft + Apply flow then writes it to
 * gpgpuSteerSeekPathSvg, where the path asset resolution
 * treats it exactly like a hand-authored document. Nothing
 * here touches the config by itself, and while no preset is
 * picked the section behaves exactly as shipped.
 */
export const StrokePresetRow: React.FC<StrokePresetRowProps> = ({ value, onPick }) => {
  const current = strokePresetShapeForSvg(value);
  return (
    <div className="mt-1">
      <div className="flex flex-col gap-1">
        {STROKE_PRESET_CATEGORY_ORDER.map((category) => (
          <div key={category} className="flex flex-wrap items-center gap-1">
            <span className="w-14 shrink-0 text-[9px] text-white/40">{STROKE_PRESET_CATEGORY_LABELS[category]}</span>
            {STROKE_PRESET_SHAPES.filter((s) => s.category === category).map((shape) => {
              const active = current?.id === shape.id;
              return (
                <button
                  key={shape.id}
                  type="button"
                  onClick={() => onPick(shape.svg)}
                  className={`rounded border px-2 py-0.5 text-[10px] hover:border-white/50 ${active ? 'border-white/60 bg-white/10 text-white' : 'border-white/15 bg-white/5 text-white/80'}`}
                >
                  {shape.label}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <div className="mt-1 text-[9px] leading-relaxed text-white/40">
        プリセット形状（製品同梱の18件）: 選ぶと下の SVG 欄へ下書きとして入ります。「SVG を適用」で反映され、通常の著述 SVG と同じに扱われます{current ? `（現在: ${current.label}）` : ''}。
      </div>
    </div>
  );
};

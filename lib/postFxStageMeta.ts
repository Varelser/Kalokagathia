/**
 * Display metadata for the PostFx stages (TD §7 stage 3,
 * Phase 35). The stage set and profile orders live in
 * lib/postFxStack.ts; this module adds the panel label and,
 * for the stages whose placement carries a recorded reason
 * in that file's comments, an order note. The editor only
 * permutes the declared order — a stage exists or not
 * purely from its own config conditions
 * (getActivePostFxStageIds), never from the order.
 */
import type { PostFxStageId } from './postFxStack';

export interface PostFxStageMeta {
  id: PostFxStageId;
  label: string;
  orderNote?: string;
}

export const POST_FX_STAGE_META: readonly PostFxStageMeta[] = [
  { id: 'brightness-contrast', label: 'Brightness / Contrast' },
  { id: 'noise', label: 'Noise' },
  { id: 'svgf', label: 'SVGF Temporal Denoise', orderNote: '時間方向の蓄積でボリュームのノイズを消す段です。通常はブルームの前に置きます（後ろに置くと、ブルームで広がったノイズを蓄積することになります）。ライブ表示のみで、決定論書き出しには現れません' },
  { id: 'bloom', label: 'Bloom' },
  { id: 'light-fx', label: 'Light FX' },
  { id: 'chromatic-aberration', label: 'Chromatic Aberration' },
  { id: 'depth-of-field', label: 'Depth of Field' },
  { id: 'motion-blur', label: 'Motion Blur' },
  { id: 'micro-contrast', label: 'Micro Contrast' },
  { id: 'radial-blur', label: 'Radial Blur' },
  { id: 'vignette', label: 'Vignette' },
  { id: 'kaleidoscope', label: 'Kaleidoscope' },
  { id: 'slit-scan', label: 'Slit Scan' },
  { id: 'displace', label: 'Displace' },
  { id: 'glitch', label: 'Glitch' },
  { id: 'pixel-sort', label: 'Pixel Sort' },
  { id: 'fractal', label: 'Fractal' },
  { id: 'cellular', label: 'Cellular' },
  { id: 'moire', label: 'Moire' },
  { id: 'feedback', label: 'Feedback' },
  { id: 'brush-accum', label: 'Brush Accumulation' },
  { id: 'posterize', label: 'Posterize' },
  { id: 'ordered-dither', label: 'Ordered Dither' },
  { id: 'halftone', label: 'Halftone' },
  { id: 'edge-detect', label: 'Edge Detect' },
  { id: 'composite', label: 'Composite' },
  { id: 'custom-glsl-post', label: 'Custom GLSL Post' },
  { id: 'taa', label: 'TAA Temporal Anti-Aliasing', orderNote: '場面描画へのサブピクセル・ジッタとフレーム履歴の時間蓄積（再投影＋近傍クランプ）で幾何エイリアシングを消す段です。output-grade の直前に置きます（後ろに置くと、グレーディング後の色を蓄積することになります）。ライブ表示のみで、決定論書き出しには現れません' },
  { id: 'output-grade', label: 'Output Grade', orderNote: '露出とトーンの仕上げ段です。通常は最後に置きます（前に置くと、後段の効果はグレーディング前の色で処理されます）' },
  { id: 'edge-capture', label: 'Edge Capture', orderNote: 'フレームを変えず、エッジ場を他系統へ供給する段です。通常は output-grade の後ろに置きます' },
  { id: 'chroma-key', label: 'Chroma Key', orderNote: '通常は edge-capture の後ろに置きます' },
];

const META_BY_ID = new Map(POST_FX_STAGE_META.map((m) => [m.id, m]));

export function postFxStageMeta(id: PostFxStageId): PostFxStageMeta {
  return META_BY_ID.get(id)!;
}

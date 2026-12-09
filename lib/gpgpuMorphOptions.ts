// Morph option builders (Phase AF2 / Phase AM) — moved verbatim from
// components/useGpgpuRuntime.ts in the BUNDLE-03 scene-gpgpu cut so the
// CPU fallback scene (a static, startup-path importer) no longer pulls
// the whole GPGPU runtime module — and with it the scene-gpgpu chunk —
// into the initial load. The functions are pure and synchronous; their
// arguments, return values and semantics are unchanged. useGpgpuRuntime
// re-exports both so existing importers keep working.
import type { ParticleConfig } from '../types';
import { extractTextLumaMap } from '../components/controlPanelPartsSourceMediaUtils';
import { resolveMorphTextFont } from './gpgpuEmissionSource';
import type { MorphMediaMap } from './gpgpuMorphTargets';
import { planVerticalTextOnPath, splitTextOnPathGlyphs, type TextGlyphRaster } from './gpgpuTextOnPath';
import { textLayoutOptionsFromTextMap, type TextColumnAdjustments } from './textColumnLayout';
import { traceContourGeometry } from './contourTrace';
import type { PathGeometry } from './pathGeometry';

/**
 * Text on path (Phase AF2): build the bake's textOnPath option
 * from primitive inputs — per-glyph luma rasters of the TextMap
 * string, extracted with the same settings the 'text' target
 * bakes with (each character centred in its own 64×64 cell).
 * Shared by buildMorphBakeData (WebGPU path) and the morph
 * texture effect (WebGL path) so the two routings can never
 * drift apart; returns null unless the feature is on and a path
 * mode can consume it, so the default bake pays nothing for it.
 */
export function buildTextOnPathOption(args: {
  target: string;
  enabled: boolean;
  pathMode: string;
  text: string;
  fontFamily: string;
  weight: number;
  size: number;
  padding: number;
  invert: boolean;
  delay: number;
  glyphSize: number;
  // Per-glyph deformation amounts (Phase AM); all zero resolves
  // to deform: null (the AF2 bake verbatim).
  glyphScale: number;
  glyphRotate: number;
  glyphFade: number;
  // Vertical text on path (Phase 17): while on, the string is
  // planned as vertical columns by the shared TextMap layout
  // (columnLength + adjustments are its settings) and the cells
  // — glyphs and tate-chu-yoko runs — are rasterised in plan
  // order. Omitted / false resolves to the AF2 single-line
  // glyph set verbatim.
  vertical?: boolean;
  columnLength?: number;
  adjustments?: TextColumnAdjustments;
}): { glyphs: TextGlyphRaster[]; delay: number; size: number; deform: { scaleVar: number; rotateDeg: number; fadeVar: number } | null; vertical: boolean } | null {
  if (args.target !== 'svg' || !args.enabled) return null;
  if (args.pathMode !== 'along' && args.pathMode !== 'writeOn') return null;
  const vertical = args.vertical === true;
  const chars = vertical
    ? planVerticalTextOnPath(args.text || 'TEXT', args.columnLength ?? 0, args.adjustments).units.map((unit) => unit.text)
    : splitTextOnPathGlyphs(args.text || 'TEXT');
  if (chars.length === 0) return null;
  const glyphs = chars.map((ch) => ({
    map: extractTextLumaMap(
      ch,
      64,
      64,
      args.fontFamily,
      args.weight,
      args.size,
      args.padding,
      args.invert,
    ),
    size: 64,
  }));
  const deform = args.glyphScale > 0 || args.glyphRotate > 0 || args.glyphFade > 0
    ? { scaleVar: args.glyphScale, rotateDeg: args.glyphRotate, fadeVar: args.glyphFade }
    : null;
  return { glyphs, delay: args.delay, size: args.glyphSize, deform, vertical };
}

/**
 * Contour geometry builder (Phase AM, lib/contourTrace.ts):
 * shared by the WebGPU bake builder and the WebGL morph effect
 * so the two routings can never drift. Traces the selected luma
 * source — the layer-2 TextMap raster ('text') or the layer-2
 * media luma map ('image') — at the configured threshold and
 * returns the outline as a PathGeometry; null when the target
 * is not 'contour' or no outline exists (the bake then falls
 * back to a shell).
 */
export function buildContourGeometryOption(config: ParticleConfig): PathGeometry | null {
  if (config.gpgpuMorphTarget !== 'contour') return null;
  let mediaMap: MorphMediaMap | null = null;
  if (config.gpgpuMorphContourSource === 'image') {
    if (
      config.layer2MediaLumaMap && config.layer2MediaLumaMap.length > 0
      && config.layer2MediaMapWidth > 0 && config.layer2MediaMapHeight > 0
    ) {
      mediaMap = {
        map: config.layer2MediaLumaMap,
        width: config.layer2MediaMapWidth,
        height: config.layer2MediaMapHeight,
      };
    }
  } else {
    const map = extractTextLumaMap(
      config.layer2TextMapText,
      128,
      128,
      resolveMorphTextFont(config),
      config.layer2TextMapWeight,
      config.layer2TextMapSize,
      config.layer2TextMapPadding,
      config.layer2TextMapInvert,
      textLayoutOptionsFromTextMap(config),
    );
    mediaMap = { map, width: 128, height: 128 };
  }
  if (!mediaMap) return null;
  return traceContourGeometry(
    mediaMap.map,
    mediaMap.width,
    mediaMap.height,
    config.gpgpuMorphContourThreshold,
  );
}

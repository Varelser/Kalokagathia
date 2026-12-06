/**
 * Internal map-source supply (Phase AF): shapes the app already
 * authors — the morph text, the authored SVG path, and the post
 * chain's edge field — wired into the consumers that already read
 * maps (Layer Maps, the raster / kill mask, and with Phase AF the
 * feedback mask), following the Phase AE supply pattern exactly:
 *
 *  - A supply is a sentinel string stored in the EXISTING source
 *    keys (gpgpuMapColorSource / ... / gpgpuMaskSource). No new
 *    config keys describe the maps themselves.
 *  - `resolveMapSourceTexture` (lib/terrainDerivedMaps.ts) stays
 *    the single resolution point; it delegates here for the AF
 *    sentinels before falling back to the image cache.
 *  - `text-raster` rasterises the layer-2 TextMap settings — the
 *    same string and font settings the 'text' morph target bakes
 *    with (components/controlPanelPartsSourceMediaUtils
 *    `extractTextLumaMap` draws identically) — so the mask tracks
 *    text edits live instead of freezing a picture. The suffix
 *    variant `text-raster:layer3` (the reaction field's suffix
 *    convention) rasterises the layer-3 TextMap settings instead;
 *    layer 3 has no vertical-layout keys, so its raster is the
 *    horizontal layout.
 *  - `path-raster` rasterises the authored path geometry
 *    (lib/pathGeometry.ts over gpgpuMorphSvgSource, normalised
 *    cloud space) with a pure distance-field function: same SVG
 *    in, bit-identical grid out, on any runtime. The supply
 *    reads the SVG document itself, independent of the morph
 *    target / path mode selection. Phase AF2 adds fill modes
 *    (source suffixes `path-raster:fill-evenodd` /
 *    `path-raster:fill-nonzero`: the closed subpaths are filled
 *    by the SVG fill rules and the stroke composited over them)
 *    and turns the stroke radius into the config key
 *    gpgpuPathRasterStrokeWidth (default = the AF constant).
 *  - `edge-output` exposes the post chain's Sobel field. A
 *    dedicated capture pass (components/edgeCapturePass.ts)
 *    copies the finished frame's edge field into a persistent
 *    target every frame and registers it here; consumers sample
 *    the PREVIOUS frame's field (one frame of lag — invisible
 *    for the static subjects a mask is authored against, and
 *    stated wherever the source is offered). Display and supply
 *    are independent: the capture pass is a pass-through, so
 *    supplying edges never changes the picture, and the display
 *    edge pass need not be on.
 *  - `noise-field` (Phase BJ) exposes the noise field itself
 *    (lib/noiseFieldMap.ts) as a supply: a STATIC slice of the
 *    field — the XY plane at z = 0, time 0, evolve not applied —
 *    rasterised from the field definition keys (scale / kind /
 *    octaves) with the same pure sampler the draw consumes, so
 *    the supplied picture is the field's shape at those
 *    settings. The slice spans the world box ±gpgpuBounceRadius
 *    (Phase BR): every consumer maps the supplied texture over
 *    that box (uv = worldPos.xy * (1 / (2 * max(R, 1))) + 0.5),
 *    so the texel at plane coords (x, y) holds the field at
 *    world position (x * R, y * R) — the field as the consumers
 *    see it, not a ±1 world-unit patch around the origin. It
 *    is a snapshot by design: the live, evolving field stays
 *    with the points draw's own consumers, and the slice is
 *    regenerated only when a field definition key changes.
 *  - `reaction-field` (E02) exposes the reaction-diffusion
 *    field itself: the layer-2 simulation's current texture,
 *    registered every frame by its runtime (and the layer-3
 *    field under the suffix variant `reaction-field:layer3`,
 *    the path fill variants' suffix convention). Unlike the
 *    noise slice the supplied field is LIVE — it evolves with
 *    the simulation, and consumers sample the current
 *    ping-pong target (at most one frame of lag, the edge
 *    supply's terms). Channels are the field's own: for
 *    Gray-Scott R = substrate A, G = concentration B. While
 *    no RD layer is mounted nothing is registered and the
 *    supply reports NOT_READY, so selecting it changes
 *    nothing until a field actually exists.
 *
 * Row conventions mirror lib/mapImageTexture.ts: texture data
 * row 0 is the v = 0 (bottom) row, so a supplied texture samples
 * identically to the same picture loaded as an image; numeric
 * luma grids (for the mask's bake consumers) keep image order,
 * row 0 = top, as lib/layerMask.ts expects.
 */

import * as THREE from 'three';
import { parseSvgPathGeometry, type PathGeometry } from './pathGeometry';
import type { MapImageTextureState } from './mapImageTexture';
import type { ParticleConfig } from '../types';
import { packFlowField, type FlowField } from './opticalFlow';
import { fitVerticalTextMetrics, verticalGlyphPlacements } from './textColumnLayout';
import { pagedVerticalGlyphPlacements, textColumnsPerPage } from './textPageLayout';
import {
  clampNoiseFieldSupplyTime,
  clampNoiseMapEvolve,
  clampNoiseMapOctaves,
  clampNoiseMapScale,
  normalizeNoiseMapKind,
  sampleNoiseField01,
  type NoiseMapKind,
} from './noiseFieldMap';

export const TEXT_RASTER_SOURCE = 'text-raster';
/** Layer-3 variant of the text raster supply (suffix form, the
 *  reaction field's convention): rasterises the layer-3 TextMap
 *  settings (the layer3TextMap* keys) instead of layer 2's. */
export const TEXT_RASTER_LAYER3_SOURCE = 'text-raster:layer3';

/** Which layer's TextMap settings a text-raster source string
 *  asks for. */
export function parseTextRasterLayer(source: string): 2 | 3 {
  return source === TEXT_RASTER_LAYER3_SOURCE ? 3 : 2;
}
export const PATH_RASTER_SOURCE = 'path-raster';
export const EDGE_OUTPUT_SOURCE = 'edge-output';
export const NOISE_FIELD_SOURCE = 'noise-field';
/** Optical flow supply (GS-07 premise work): the dense flow
 *  field the CPU estimator derives from the media source's frame
 *  sequence, registered by the media flow feeder. A sentinel on
 *  the standing convention — no new source key. The field is a
 *  2-component vector field, not a scalar picture: it is consumed
 *  by the dedicated flow force, and source slots that ask for it
 *  receive the packed encoding (RG = unit direction in world
 *  XY, B = normalised speed). */
export const FLOW_FIELD_SOURCE = 'flow-field';

/** Reaction-diffusion field supply (E02): the RD simulation's
 *  current field texture, registered every frame by the RD
 *  runtime (components/sceneReactionDiffusionSystemRuntime.ts).
 *  A sentinel on the standing convention — no new source key.
 *  The layer-3 field is the suffix variant below, following the
 *  path-raster fill variants' convention. */
export const REACTION_FIELD_SOURCE = 'reaction-field';
export const REACTION_FIELD_LAYER3_SOURCE = 'reaction-field:layer3';

/** Which RD layer a reaction-field source string asks for. */
export function parseReactionFieldLayer(source: string): 2 | 3 {
  return source === REACTION_FIELD_LAYER3_SOURCE ? 3 : 2;
}

/** Fill modes of the path raster supply (Phase AF2), carried as
 *  source-string suffixes on the path-raster sentinel — the AE
 *  sentinel convention, so no new source key is needed. The bare
 *  'path-raster' source stays the Phase AF stroke-only raster. */
export type PathFillMode = 'none' | 'evenodd' | 'nonzero';
export const PATH_RASTER_FILL_EVENODD_SOURCE = 'path-raster:fill-evenodd';
export const PATH_RASTER_FILL_NONZERO_SOURCE = 'path-raster:fill-nonzero';

export function parsePathRasterFillMode(source: string): PathFillMode {
  if (source === PATH_RASTER_FILL_EVENODD_SOURCE) return 'evenodd';
  if (source === PATH_RASTER_FILL_NONZERO_SOURCE) return 'nonzero';
  return 'none';
}

export type AfMapSourceKind = 'text' | 'path' | 'edge' | 'noise' | 'flow' | 'reaction';

export function parseAfMapSource(source: string): AfMapSourceKind | null {
  if (source === TEXT_RASTER_SOURCE || source === TEXT_RASTER_LAYER3_SOURCE) return 'text';
  if (source === PATH_RASTER_SOURCE
    || source === PATH_RASTER_FILL_EVENODD_SOURCE
    || source === PATH_RASTER_FILL_NONZERO_SOURCE) return 'path';
  if (source === EDGE_OUTPUT_SOURCE) return 'edge';
  if (source === NOISE_FIELD_SOURCE) return 'noise';
  if (source === FLOW_FIELD_SOURCE) return 'flow';
  if (source === REACTION_FIELD_SOURCE || source === REACTION_FIELD_LAYER3_SOURCE) return 'reaction';
  return null;
}

export function isAfMapSource(source: string): boolean {
  return parseAfMapSource(source) !== null;
}

export function afMapSource(kind: AfMapSourceKind): string {
  return kind === 'text' ? TEXT_RASTER_SOURCE
    : kind === 'path' ? PATH_RASTER_SOURCE
    : kind === 'noise' ? NOISE_FIELD_SOURCE
    : kind === 'flow' ? FLOW_FIELD_SOURCE
    : kind === 'reaction' ? REACTION_FIELD_SOURCE
    : EDGE_OUTPUT_SOURCE;
}

/** Every source key whose value can request the edge supply. */
export function configUsesEdgeSupply(config: ParticleConfig): boolean {
  return config.gpgpuMaskSource === EDGE_OUTPUT_SOURCE
    || config.gpgpuMapColorSource === EDGE_OUTPUT_SOURCE
    || config.gpgpuMapSizeSource === EDGE_OUTPUT_SOURCE
    || config.gpgpuMapOpacitySource === EDGE_OUTPUT_SOURCE
    || config.gpgpuMapDisplaceSource === EDGE_OUTPUT_SOURCE
    // Composite B layer (Phase AM): 'edge-output' reads the
    // previous frame's capture, so it requests the supply too.
    || (config.postCompositeEnabled === true && config.postCompositeSource === 'edge-output');
}

// ---------------------------------------------------------------------------
// Shared byte helpers (pure)

/** Flip RGBA rows: canvas/image order (row 0 = top) → texture
 *  data order (row 0 = v = 0, bottom), the mapImageTexture
 *  decode convention. */
export function flipRgbaRows(data: ArrayLike<number>, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  const rowBytes = width * 4;
  for (let y = 0; y < height; y++) {
    const srcRow = height - 1 - y;
    for (let x = 0; x < rowBytes; x++) out[y * rowBytes + x] = data[srcRow * rowBytes + x] ?? 0;
  }
  return out;
}

/** Luma grid (row 0 = top) → texture data (row 0 = bottom),
 *  grey RGB + opaque alpha. */
export function lumaGridToTextureData(luma: ArrayLike<number>, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcRow = height - 1 - y;
    for (let x = 0; x < width; x++) {
      const v = Math.round(Math.max(0, Math.min(1, luma[srcRow * width + x] ?? 0)) * 255);
      const o = (y * width + x) * 4;
      out[o] = v; out[o + 1] = v; out[o + 2] = v; out[o + 3] = 255;
    }
  }
  return out;
}

function makeSupplyDataTexture(data: Uint8Array, width: number, height: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

const NOT_READY: MapImageTextureState = { texture: null, ready: false };

// ---------------------------------------------------------------------------
// Text raster supply

export interface TextRasterSettings {
  text: string;
  fontFamily: string;
  fontWeight: number;
  size: number;
  padding: number;
  invert: boolean;
  // Vertical layout (Phase BG, lib/textColumnLayout.ts):
  // vertical=false keeps the legacy horizontal layout verbatim.
  vertical: boolean;
  columnLength: number;
  columnGap: number;
  letterSpacing: number;
  // Vertical text finishing (Phase BK): kinsoku wrap adjustment
  // and yakumono position correction; both false keep the Phase
  // BG raster bit-identical.
  kinsoku: boolean;
  yakumono: boolean;
  // Vertical text finishing (Phase BP): tate-chu-yoko runs and
  // ruby annotations; both false keep the Phase BK raster
  // bit-identical.
  tatechuyoko: boolean;
  ruby: boolean;
  // Text pages (Phase 17, lib/textPageLayout.ts): page the
  // columns that do not fit this raster into further pages and
  // draw only the selected page. All default OFF / 0 keep the
  // Phase BP raster bit-identical.
  pageEnabled: boolean;
  columnBalance: boolean;
  pageIndex: number;
}

/** The TextMap settings of one layer. Layer 2 (the default)
 *  reads the layer2TextMap* keys: the same source the 'text'
 *  morph target rasterises (useGpgpuRuntime buildMorphBakeData).
 *  Layer 3 reads the layer3TextMap* keys; it has no
 *  vertical-layout keys, so its layout fields take the neutral
 *  shape (horizontal layout, every finishing option off, the
 *  layer-2 factory column gap) and only the six authored keys
 *  (text / font family / weight / size / padding / invert)
 *  shape its raster. */
export function textRasterSettingsFromConfig(config: ParticleConfig, layer: 2 | 3 = 2): TextRasterSettings {
  if (layer === 3) {
    return {
      text: config.layer3TextMapText,
      fontFamily: config.layer3TextMapFontFamily,
      fontWeight: config.layer3TextMapWeight,
      size: config.layer3TextMapSize,
      padding: config.layer3TextMapPadding,
      invert: config.layer3TextMapInvert,
      vertical: false,
      columnLength: 0,
      columnGap: 0.4,
      letterSpacing: 0,
      kinsoku: false,
      yakumono: false,
      tatechuyoko: false,
      ruby: false,
      pageEnabled: false,
      columnBalance: false,
      pageIndex: 0,
    };
  }
  return {
    text: config.layer2TextMapText,
    fontFamily: config.layer2TextMapFontFamily,
    fontWeight: config.layer2TextMapWeight,
    size: config.layer2TextMapSize,
    padding: config.layer2TextMapPadding,
    invert: config.layer2TextMapInvert,
    vertical: config.layer2TextMapVertical,
    columnLength: config.layer2TextMapColumnLength,
    columnGap: config.layer2TextMapColumnGap,
    letterSpacing: config.layer2TextMapLetterSpacing,
    kinsoku: config.layer2TextMapKinsoku,
    yakumono: config.layer2TextMapYakumono,
    tatechuyoko: config.layer2TextMapTateChuYoko,
    ruby: config.layer2TextMapRuby,
    pageEnabled: config.layer2TextMapPageEnabled,
    columnBalance: config.layer2TextMapColumnBalance,
    pageIndex: config.layer2TextMapPageIndex,
  };
}

export function textRasterCacheKey(settings: TextRasterSettings): string {
  return [
    settings.text, settings.fontFamily, settings.fontWeight, settings.size, settings.padding, settings.invert,
    settings.vertical, settings.columnLength, settings.columnGap, settings.letterSpacing,
    settings.kinsoku, settings.yakumono, settings.tatechuyoko, settings.ruby,
    settings.pageEnabled, settings.columnBalance, settings.pageIndex,
  ].join('|');
}

/**
 * Rasterise the text settings onto a canvas, drawing exactly as
 * extractTextLumaMap does (same background/foreground convention,
 * font string, line layout and max-width), so the supplied
 * texture and the morph's numeric text map are the same picture.
 * Browser only; null where no DOM exists.
 */
export function rasterizeTextCanvas(settings: TextRasterSettings, size: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const width = Math.max(2, Math.floor(size));
  const height = width;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.fillStyle = settings.invert ? '#ffffff' : '#000000';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = settings.invert ? '#000000' : '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lines = (settings.text || 'TEXT').split(/\n/).slice(0, 4);
  const clampedSize = Math.max(0.2, Math.min(1.4, settings.size || 0.76));
  const clampedPadding = Math.max(0, Math.min(0.35, settings.padding || 0.1));
  const pxSize = Math.max(12, Math.floor(clampedSize * Math.min(width, height)));
  ctx.font = `${Math.max(100, Math.min(900, settings.fontWeight || 700))} ${pxSize}px ${settings.fontFamily || 'Arial'}`;
  if (settings.vertical) {
    // Vertical layout (Phase BG): glyphs placed one by one from
    // the shared pure layout (lib/textColumnLayout.ts) — columns
    // right → left, glyphs top → bottom, all upright. Draws
    // identically to extractTextLumaMap's vertical branch.
    const rawTextMetrics = {
      width,
      height,
      padding: clampedPadding,
      pxSize,
      columnGap: settings.columnGap,
      letterSpacing: settings.letterSpacing,
    };
    const textAdjustments = { kinsoku: settings.kinsoku, yakumono: settings.yakumono, tatechuyoko: settings.tatechuyoko, ruby: settings.ruby };
    // Phase 30: fit the column block into the raster (and
    // raise the column gap while ruby is on) — the shared
    // correction in lib/textColumnLayout.ts. Content that
    // already fits keeps the raw metrics object untouched.
    const textMetrics = fitVerticalTextMetrics(
      settings.text || 'TEXT',
      settings.columnLength,
      rawTextMetrics,
      textAdjustments,
      settings.pageEnabled ? textColumnsPerPage(rawTextMetrics) : undefined,
    );
    const fittedPxSize = textMetrics.pxSize;
    // Text pages (Phase 17): while paging is on, only the
    // selected page's columns are drawn (the page layer resolves
    // to the legacy placements verbatim when everything fits on
    // one page). Off, this is the Phase BG call unchanged.
    const placements = settings.pageEnabled
      ? pagedVerticalGlyphPlacements(settings.text || 'TEXT', settings.columnLength, textMetrics, textAdjustments, {
        enabled: true,
        balance: settings.columnBalance,
        pageIndex: settings.pageIndex,
      })
      : verticalGlyphPlacements(settings.text || 'TEXT', settings.columnLength, textMetrics, textAdjustments);
    // Phase BP: a placement with a font scale (a tate-chu-yoko
    // run or a ruby glyph) swaps the font for its own draw and
    // restores it; scale-free placements draw exactly as before.
    const fontWeight = Math.max(100, Math.min(900, settings.fontWeight || 700));
    const fontFamily = settings.fontFamily || 'Arial';
    // The base font follows the FITTED size (Phase 30); with
    // unfitted metrics this string is identical to the one set
    // above the branch.
    const baseFont = `${fontWeight} ${fittedPxSize}px ${fontFamily}`;
    ctx.font = baseFont;
    placements.forEach((placement) => {
      if (placement.squeeze !== undefined && placement.squeeze !== 1) {
        // Tate-chu-yoko run (Phase 30): full glyph height,
        // horizontally squeezed into its cell.
        ctx.save();
        ctx.translate(placement.x, placement.y);
        ctx.scale(placement.squeeze, 1);
        ctx.fillText(placement.glyph, 0, 0);
        ctx.restore();
      } else if (placement.scale !== undefined && placement.scale !== 1) {
        ctx.font = `${fontWeight} ${fittedPxSize * placement.scale}px ${fontFamily}`;
        ctx.fillText(placement.glyph, placement.x, placement.y);
        ctx.font = baseFont;
      } else {
        ctx.fillText(placement.glyph, placement.x, placement.y);
      }
    });
  } else {
    const usableHeight = height * (1 - clampedPadding * 2);
    const lineHeight = usableHeight / Math.max(1, lines.length);
    lines.forEach((line, index) => {
      const y = height * clampedPadding + lineHeight * (index + 0.5);
      ctx.fillText(line, width / 2, y, width * (1 - clampedPadding * 2));
    });
  }
  return canvas;
}

export const TEXT_RASTER_TEXTURE_SIZE = 256;

/** One cached raster per layer: the two layers' settings are
 *  independent, so a layer-3 request must never be served
 *  layer 2's texture (or evict it). */
const textTextureEntries: {
  2: { key: string; texture: THREE.DataTexture } | null;
  3: { key: string; texture: THREE.DataTexture } | null;
} = { 2: null, 3: null };

export function getTextRasterTexture(config: ParticleConfig, layer: 2 | 3 = 2): MapImageTextureState {
  const settings = textRasterSettingsFromConfig(config, layer);
  const key = textRasterCacheKey(settings);
  const cached = textTextureEntries[layer];
  if (cached && cached.key === key) {
    return { texture: cached.texture, ready: true };
  }
  const canvas = rasterizeTextCanvas(settings, TEXT_RASTER_TEXTURE_SIZE);
  if (!canvas) return NOT_READY;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return NOT_READY;
  const size = TEXT_RASTER_TEXTURE_SIZE;
  const imageData = ctx.getImageData(0, 0, size, size);
  const texture = makeSupplyDataTexture(flipRgbaRows(imageData.data, size, size), size, size);
  if (cached) cached.texture.dispose();
  textTextureEntries[layer] = { key, texture };
  return { texture, ready: true };
}

// ---------------------------------------------------------------------------
// Path raster supply (pure)

/** Default stroke radius of the path raster, in normalised
 *  cloud units. Phase AF fixed this as a raster convention; Phase
 *  AF2 turned it into the config key gpgpuPathRasterStrokeWidth
 *  with THIS value as its default, so existing renders stay
 *  bit-identical. */
export const PATH_RASTER_STROKE_RADIUS = 0.045;

function smooth01(t: number): number {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  return x * x * (3 - 2 * x);
}

/** Fill edges of one subpath: consecutive point pairs plus the
 *  closing pair (SVG fills implicitly close subpaths). */
function collectFillEdges(geometry: PathGeometry): Float32Array {
  let total = 0;
  for (const sub of geometry.subpaths) {
    const count = Math.floor(sub.points.length / 2);
    if (count >= 2) total += count;
  }
  const edges = new Float32Array(total * 4);
  let o = 0;
  for (const sub of geometry.subpaths) {
    const pts = sub.points;
    const count = Math.floor(pts.length / 2);
    if (count < 2) continue;
    for (let k = 0; k < count; k++) {
      const k2 = (k + 1) % count;
      edges[o++] = pts[k * 2];
      edges[o++] = pts[k * 2 + 1];
      edges[o++] = pts[k2 * 2];
      edges[o++] = pts[k2 * 2 + 1];
    }
  }
  return edges;
}

/**
 * Point-in-fill test over every subpath edge (Phase AF2).
 * 'evenodd' counts ray crossings; 'nonzero' sums the winding
 * number — the two SVG fill rules. Pure and deterministic.
 */
export function pathFillContains(
  edges: ArrayLike<number>,
  px: number,
  py: number,
  mode: 'evenodd' | 'nonzero',
): boolean {
  const count = Math.floor(edges.length / 4);
  if (mode === 'evenodd') {
    let inside = false;
    for (let e = 0; e < count; e++) {
      const ax = edges[e * 4];
      const ay = edges[e * 4 + 1];
      const bx = edges[e * 4 + 2];
      const by = edges[e * 4 + 3];
      if ((ay > py) !== (by > py)) {
        const xInt = ax + ((py - ay) / (by - ay)) * (bx - ax);
        if (px < xInt) inside = !inside;
      }
    }
    return inside;
  }
  let wn = 0;
  for (let e = 0; e < count; e++) {
    const ax = edges[e * 4];
    const ay = edges[e * 4 + 1];
    const bx = edges[e * 4 + 2];
    const by = edges[e * 4 + 3];
    const isLeft = (bx - ax) * (py - ay) - (px - ax) * (by - ay);
    if (ay <= py) {
      if (by > py && isLeft > 0) wn++;
    } else if (by <= py && isLeft < 0) {
      wn--;
    }
  }
  return wn !== 0;
}

/**
 * Rasterise path geometry into a luma grid (row 0 = top, y up,
 * normalised [-1, 1]² space): each cell takes the smooth falloff
 * of its distance to the nearest path segment, max-composited
 * across subpaths. With a fill mode (Phase AF2), cells inside
 * the (implicitly closed) subpaths take 1 before the stroke is
 * composited over them, so the supply reads as a filled vector
 * mask with the stroke as its outline weight. Pure and
 * deterministic — the same geometry rasterises bit-identically
 * anywhere. fillMode 'none' with the default radius reproduces
 * the Phase AF raster bit-for-bit.
 */
export function rasterizePathGeometryLuma(
  geometry: PathGeometry,
  size: number,
  radius: number = PATH_RASTER_STROKE_RADIUS,
  fillMode: PathFillMode = 'none',
): Float32Array {
  const n = Math.max(2, Math.floor(size));
  const out = new Float32Array(n * n);
  const r = Math.max(radius, 1e-9);
  const cell = 2 / n;
  const pad = r + cell;
  if (fillMode !== 'none') {
    const edges = collectFillEdges(geometry);
    if (edges.length > 0) {
      for (let cy = 0; cy < n; cy++) {
        const py = 1 - ((cy + 0.5) / n) * 2;
        for (let cx = 0; cx < n; cx++) {
          const px = ((cx + 0.5) / n) * 2 - 1;
          if (pathFillContains(edges, px, py, fillMode)) out[cy * n + cx] = 1;
        }
      }
    }
  }
  for (const sub of geometry.subpaths) {
    const pts = sub.points;
    const count = Math.floor(pts.length / 2);
    for (let k = 0; k + 1 < count; k++) {
      const ax = pts[k * 2];
      const ay = pts[k * 2 + 1];
      const bx = pts[(k + 1) * 2];
      const by = pts[(k + 1) * 2 + 1];
      // Cell window around the segment (x right, row 0 = y top).
      const minX = Math.min(ax, bx) - pad;
      const maxX = Math.max(ax, bx) + pad;
      const minY = Math.min(ay, by) - pad;
      const maxY = Math.max(ay, by) + pad;
      const cx0 = Math.max(0, Math.floor(((minX + 1) / 2) * n - 0.5));
      const cx1 = Math.min(n - 1, Math.ceil(((maxX + 1) / 2) * n - 0.5));
      const cy0 = Math.max(0, Math.floor(((1 - maxY) / 2) * n - 0.5));
      const cy1 = Math.min(n - 1, Math.ceil(((1 - minY) / 2) * n - 0.5));
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      for (let cy = cy0; cy <= cy1; cy++) {
        const py = 1 - ((cy + 0.5) / n) * 2;
        for (let cx = cx0; cx <= cx1; cx++) {
          const px = ((cx + 0.5) / n) * 2 - 1;
          let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const qx = ax + dx * t;
          const qy = ay + dy * t;
          const d = Math.hypot(px - qx, py - qy);
          if (d >= r) continue;
          const v = smooth01(1 - d / r);
          const idx = cy * n + cx;
          if (v > out[idx]) out[idx] = v;
        }
      }
    }
  }
  return out;
}

export const PATH_RASTER_TEXTURE_SIZE = 256;

interface PathRasterEntry {
  hash: string;
  geometry: PathGeometry;
  textureByKey: Map<string, THREE.DataTexture>;
  lumaByKey: Map<string, Float32Array>;
}

let pathEntry: PathRasterEntry | null = null;

function getPathEntry(config: ParticleConfig): PathRasterEntry | null {
  const source = config.gpgpuMorphSvgSource;
  if (!source) return null;
  const geometry = parseSvgPathGeometry(source);
  if (!geometry || geometry.totalLength <= 0) return null;
  if (pathEntry && pathEntry.hash === geometry.sourceHash) return pathEntry;
  if (pathEntry) pathEntry.textureByKey.forEach((tex) => tex.dispose());
  pathEntry = { hash: geometry.sourceHash, geometry, textureByKey: new Map(), lumaByKey: new Map() };
  return pathEntry;
}

/** The stroke radius the config asks for (Phase AF2 key; the AF
 *  constant when unset / invalid). */
export function pathRasterStrokeRadius(config: ParticleConfig): number {
  const v = config.gpgpuPathRasterStrokeWidth;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : PATH_RASTER_STROKE_RADIUS;
}

function pathRasterCacheKey(size: number, radius: number, fillMode: PathFillMode): string {
  return `${size}|${radius}|${fillMode}`;
}

export function getPathRasterLuma(
  config: ParticleConfig,
  size: number,
  fillMode: PathFillMode = 'none',
): Float32Array | null {
  const entry = getPathEntry(config);
  if (!entry) return null;
  const n = Math.max(2, Math.floor(size));
  const radius = pathRasterStrokeRadius(config);
  const key = pathRasterCacheKey(n, radius, fillMode);
  let luma = entry.lumaByKey.get(key);
  if (!luma) {
    luma = rasterizePathGeometryLuma(entry.geometry, n, radius, fillMode);
    entry.lumaByKey.set(key, luma);
  }
  return luma;
}

export function getPathRasterTexture(
  config: ParticleConfig,
  fillMode: PathFillMode = 'none',
): MapImageTextureState {
  const entry = getPathEntry(config);
  if (!entry) return NOT_READY;
  const size = PATH_RASTER_TEXTURE_SIZE;
  const key = pathRasterCacheKey(size, pathRasterStrokeRadius(config), fillMode);
  let texture = entry.textureByKey.get(key);
  if (!texture) {
    const luma = getPathRasterLuma(config, size, fillMode);
    if (!luma) return NOT_READY;
    texture = makeSupplyDataTexture(lumaGridToTextureData(luma, size, size), size, size);
    entry.textureByKey.set(key, texture);
  }
  return { texture, ready: true };
}

// ---------------------------------------------------------------------------
// Noise field supply (Phase BJ, pure)

export interface NoiseFieldSettings {
  /** Field frequency, resolved through the AY clamp. */
  scale: number;
  kind: NoiseMapKind;
  octaves: number;
  /** Domain radius of the slice: the supplied picture spans
   *  the world box ±domainRadius — the same box every
   *  consumer's UV mapping covers (Phase BR). */
  domainRadius: number;
  /** Field evolution rate and the field time the slice is
   *  taken at (Phase 15): the slice samples the field with its
   *  evolve offset applied at t = supplyTime. supplyTime 0 is
   *  the legacy time-0 slice regardless of evolve. */
  evolve: number;
  supplyTime: number;
}

/** The effective domain radius for a raw radius value: a
 *  finite number > 0 resolves to max(1, value) (mirroring the
 *  consumers' max(R, 1) clamp); anything else falls back to
 *  the default bounce radius, 150. */
export function resolveNoiseFieldDomainRadius(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.max(1, value) : 150;
}

/** The field definition the supply slice is taken from: the
 *  same keys (and the same clamps / normalisation) the points
 *  draw resolves its uniforms through, minus evolve — the
 *  slice is static by design. The domain radius comes from
 *  gpgpuBounceRadius, the box the consumers sample over. */
export function noiseFieldSettingsFromConfig(config: ParticleConfig): NoiseFieldSettings {
  return {
    scale: clampNoiseMapScale(config.gpgpuNoiseMapScale),
    kind: normalizeNoiseMapKind(config.gpgpuNoiseMapKind),
    octaves: clampNoiseMapOctaves(config.gpgpuNoiseMapOctaves),
    domainRadius: resolveNoiseFieldDomainRadius(config.gpgpuBounceRadius),
    evolve: clampNoiseMapEvolve(config.gpgpuNoiseMapEvolve),
    supplyTime: clampNoiseFieldSupplyTime(config.gpgpuNoiseFieldSupplyTime),
  };
}

export function noiseFieldCacheKey(settings: NoiseFieldSettings): string {
  // Evolve only shapes the slice when supplyTime > 0 (the offset
  // at t=0 is zero for any evolve), so it joins the key only then
  // — changing evolve alone must not bust the cached slice.
  return [settings.scale, settings.kind, settings.octaves, resolveNoiseFieldDomainRadius(settings.domainRadius), settings.supplyTime, settings.supplyTime > 0 ? settings.evolve : 0].join('|');
}

/**
 * Rasterise the field's static slice into a luma grid (row 0 =
 * top, the image-order convention of the numeric mask grids):
 * each cell centre maps to the plane [-1, 1] × [-1, 1] (x
 * right, y up), which stands for the world box ±domainRadius,
 * and takes sampleNoiseField01 at (plane * domainRadius),
 * z = 0, at the settings' supply time — the evolve offset at
 * t = supplyTime is part of the slice; supplyTime 0 (the
 * default) reproduces the legacy time-0 slice bit-for-bit.
 * Pure and deterministic: the same settings rasterise
 * bit-identically anywhere.
 */
export function buildNoiseFieldLuma(settings: NoiseFieldSettings, size: number): Float32Array {
  const n = Math.max(2, Math.floor(size));
  const out = new Float32Array(n * n);
  const r = resolveNoiseFieldDomainRadius(settings.domainRadius);
  for (let cy = 0; cy < n; cy++) {
    const py = 1 - ((cy + 0.5) / n) * 2;
    for (let cx = 0; cx < n; cx++) {
      const px = ((cx + 0.5) / n) * 2 - 1;
      out[cy * n + cx] = sampleNoiseField01(px * r, py * r, 0, settings.scale, settings.evolve, settings.supplyTime, settings.kind, settings.octaves);
    }
  }
  return out;
}

export const NOISE_FIELD_TEXTURE_SIZE = 256;

interface NoiseFieldEntry {
  key: string;
  textureBySize: Map<number, THREE.DataTexture>;
  lumaBySize: Map<number, Float32Array>;
}

let noiseFieldEntry: NoiseFieldEntry | null = null;

function getNoiseFieldEntry(config: ParticleConfig): NoiseFieldEntry {
  const key = noiseFieldCacheKey(noiseFieldSettingsFromConfig(config));
  if (noiseFieldEntry && noiseFieldEntry.key === key) return noiseFieldEntry;
  if (noiseFieldEntry) noiseFieldEntry.textureBySize.forEach((tex) => tex.dispose());
  noiseFieldEntry = { key, textureBySize: new Map(), lumaBySize: new Map() };
  return noiseFieldEntry;
}

export function getNoiseFieldLuma(config: ParticleConfig, size: number): Float32Array {
  const entry = getNoiseFieldEntry(config);
  const n = Math.max(2, Math.floor(size));
  let luma = entry.lumaBySize.get(n);
  if (!luma) {
    luma = buildNoiseFieldLuma(noiseFieldSettingsFromConfig(config), n);
    entry.lumaBySize.set(n, luma);
  }
  return luma;
}

export function getNoiseFieldTexture(config: ParticleConfig): MapImageTextureState {
  const entry = getNoiseFieldEntry(config);
  const size = NOISE_FIELD_TEXTURE_SIZE;
  let texture = entry.textureBySize.get(size);
  if (!texture) {
    const luma = getNoiseFieldLuma(config, size);
    texture = makeSupplyDataTexture(lumaGridToTextureData(luma, size, size), size, size);
    entry.textureBySize.set(size, texture);
  }
  return { texture, ready: true };
}

// ---------------------------------------------------------------------------
// Edge output supply (registered by the capture pass)

let edgeCaptureTexture: THREE.Texture | null = null;

export function registerEdgeCaptureTexture(texture: THREE.Texture | null): void {
  edgeCaptureTexture = texture;
}

export function getEdgeCaptureTextureState(): MapImageTextureState {
  // The capture target's texture is a render-target texture,
  // not a DataTexture; consumers only bind it as a sampler, so
  // it is handed over through the shared state shape as-is.
  return edgeCaptureTexture
    ? { texture: edgeCaptureTexture as THREE.DataTexture, ready: true }
    : NOT_READY;
}

// ---------------------------------------------------------------------------
// Optical flow supply (registered by the media flow feeder, GS-07)

let flowFieldTexture: THREE.DataTexture | null = null;

// GS-07 latency countermeasures (C8, 2026-12-06): the
// diagnostic mirror of the published field — the field
// itself (CPU arrays) and a publication sequence number,
// retained so the diag hook can report which field
// generation the steps are binding and what its mean
// vector is, without a GPU readback. Read-only: nothing
// in the supply path consumes it.
let flowFieldDiagField: FlowField | null = null;
let flowFieldPublishSeq = 0;

/** Publish the latest estimated flow field (or clear the supply
 *  with null). The texture is rebuilt when the field's size
 *  changes and updated in place otherwise. Registration follows
 *  the edge supply's discipline: only a real estimated field is
 *  ever registered — never an empty placeholder. */
export function registerFlowField(field: FlowField | null): void {
  if (!field) {
    flowFieldTexture = null;
    flowFieldDiagField = null;
    return;
  }
  flowFieldDiagField = field;
  flowFieldPublishSeq += 1;
  const data = packFlowField(field);
  if (flowFieldTexture && flowFieldTexture.image.width === field.width && flowFieldTexture.image.height === field.height) {
    (flowFieldTexture.image.data as Uint8Array).set(data);
    flowFieldTexture.needsUpdate = true;
    return;
  }
  flowFieldTexture = makeSupplyDataTexture(data, field.width, field.height);
}

export function getFlowFieldTextureState(): MapImageTextureState {
  return flowFieldTexture ? { texture: flowFieldTexture, ready: true } : NOT_READY;
}

/** The flow force's demand predicate (the edge predicate's
 *  shape): the estimator runs only while the force key is on. */
export function configUsesFlowSupply(config: ParticleConfig): boolean {
  return config.gpgpuFlowForceEnabled === true;
}

/** CPU-side resolution for the velocity pass, in the terrain
 *  slope force's form: the texture exists only while the key is
 *  on AND a field has actually been estimated, so a false
 *  uFlowForceEnabled uniform is the exact legacy path. */
export function getFlowFieldTexture(config: ParticleConfig): THREE.Texture | null {
  if (!configUsesFlowSupply(config)) return null;
  const state = getFlowFieldTextureState();
  return state.ready ? state.texture : null;
}

/** C8 diagnostic snapshot of the currently published flow
 *  field: the publication sequence, the full-frame mean
 *  vector and mean speed (px/frame, image order — u right,
 *  v down), and the same means over an optional texel ROI
 *  (image order, clamped to the field). `ready` mirrors
 *  the texture state. With no field published the means
 *  are 0 and ready is false. A pure CPU read of the
 *  retained field — the measurement's attribution
 *  instrument for "the field did / did not reach the
 *  step", never a supply consumer. */
export interface FlowFieldDiag {
  ready: boolean;
  seq: number;
  width: number;
  height: number;
  meanU: number;
  meanV: number;
  meanSpeed: number;
  roi: { x0: number; y0: number; x1: number; y1: number; meanU: number; meanV: number; meanSpeed: number } | null;
}

export function getFlowFieldDiag(roi?: { x0: number; y0: number; x1: number; y1: number }): FlowFieldDiag {
  const field = flowFieldDiagField;
  const diag: FlowFieldDiag = {
    ready: flowFieldTexture !== null,
    seq: flowFieldPublishSeq,
    width: field ? field.width : 0,
    height: field ? field.height : 0,
    meanU: 0,
    meanV: 0,
    meanSpeed: 0,
    roi: null,
  };
  if (!field) return diag;
  const { width: w, height: h, u, v } = field;
  const means = (x0: number, y0: number, x1: number, y1: number) => {
    let su = 0;
    let sv = 0;
    let ss = 0;
    let n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = y * w + x;
        su += u[i];
        sv += v[i];
        ss += Math.hypot(u[i], v[i]);
        n += 1;
      }
    }
    return n > 0 ? { meanU: su / n, meanV: sv / n, meanSpeed: ss / n } : { meanU: 0, meanV: 0, meanSpeed: 0 };
  };
  const full = means(0, 0, w, h);
  diag.meanU = full.meanU;
  diag.meanV = full.meanV;
  diag.meanSpeed = full.meanSpeed;
  if (roi) {
    const x0 = Math.min(Math.max(Math.floor(roi.x0), 0), w);
    const y0 = Math.min(Math.max(Math.floor(roi.y0), 0), h);
    const x1 = Math.min(Math.max(Math.ceil(roi.x1), x0), w);
    const y1 = Math.min(Math.max(Math.ceil(roi.y1), y0), h);
    diag.roi = { x0, y0, x1, y1, ...means(x0, y0, x1, y1) };
  }
  return diag;
}

// ---------------------------------------------------------------------------
// Reaction-diffusion field supply (registered by the RD runtime, E02)

const reactionFieldTextures: { 2: THREE.Texture | null; 3: THREE.Texture | null } = { 2: null, 3: null };

/** Publish one RD layer's current field texture (or clear that
 *  layer's supply with null on unmount). Registration follows
 *  the edge supply's discipline: only a real, existing field is
 *  ever registered — never an empty placeholder. Layers other
 *  than 2 and 3 have no RD simulation and are ignored. */
export function registerReactionFieldTexture(layerIndex: number, texture: THREE.Texture | null): void {
  if (layerIndex === 2 || layerIndex === 3) reactionFieldTextures[layerIndex] = texture;
}

export function getReactionFieldTextureState(layerIndex: number): MapImageTextureState {
  const texture = layerIndex === 2 || layerIndex === 3 ? reactionFieldTextures[layerIndex] : null;
  // The field texture is a render-target texture, not a
  // DataTexture; consumers only bind it as a sampler, so it is
  // handed over through the shared state shape as-is (the edge
  // supply's shape).
  return texture
    ? { texture: texture as THREE.DataTexture, ready: true }
    : NOT_READY;
}

// ---------------------------------------------------------------------------
// Resolution delegation (called from resolveMapSourceTexture)

/** Returns the supply state for an AF sentinel, or null when the
 *  source is not one (the caller then continues its own chain). */
export function resolveAfMapSourceTexture(source: string, config: ParticleConfig): MapImageTextureState | null {
  const kind = parseAfMapSource(source);
  if (kind === 'text') return getTextRasterTexture(config, parseTextRasterLayer(source));
  if (kind === 'path') return getPathRasterTexture(config, parsePathRasterFillMode(source));
  if (kind === 'edge') return getEdgeCaptureTextureState();
  if (kind === 'noise') return getNoiseFieldTexture(config);
  if (kind === 'flow') return getFlowFieldTextureState();
  if (kind === 'reaction') return getReactionFieldTextureState(parseReactionFieldLayer(source));
  return null;
}

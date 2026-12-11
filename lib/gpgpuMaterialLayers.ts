/**
 * Material layer stack (unit MATERIAL-LAYER-STACK): layers
 * of material composed bottom-up over the single-layer
 * PBR resolution, held in the `gpgpuMaterialLayers` entity
 * key ('' = no layers = the single-layer resolution,
 * bit-identical).
 *
 * A layer names a material style (its metalness /
 * roughness / env intensity come from the one shared
 * table, lib/materialGrammar.ts) and/or explicit field
 * values, an opacity, an optional mask descriptor, an
 * optional anchor, and an exposure flag. Composition
 * starts from the flat resolution (resolvePbrMaterial's
 * own output) and folds each layer in order: the fields a
 * layer specifies blend toward the layer's values by its
 * opacity; fields it leaves open inherit the accumulated
 * result below — that inheritance IS the anchor in its
 * basic form. A layer may instead name an anchor (a layer
 * below it) and start from that layer's accumulated
 * snapshot. An anchor naming a layer that is not below
 * (above, itself, or unknown) drops the layer with a
 * reported problem — references only ever point down, so
 * cycles cannot form.
 *
 * Masks are descriptors at this stage: kind + threshold
 * are validated and carried in the resolution, and the
 * panel authors them in the same rows, but the uniform-
 * level composition does not evaluate a per-particle mask
 * (the draws take one material). The smart mask kinds sit
 * in the same list as the sheet directs.
 *
 * Exposure: a layer flagged `exposed` lists its specified
 * fields in the resolution's exposure list, in the
 * parameter catalog's shape (a name and the fields it
 * publishes); the catalog itself is unchanged.
 */

import {
  getMaterialStylePbr,
  MATERIAL_STYLES,
  type MaterialStyle,
} from './materialGrammar';
import {
  hexToLinearRgb,
  resolvePbrMaterial,
  type PbrConfigLike,
  type PbrMaterialParams,
} from './gpgpuPbrMaterial';

export type MaterialLayerMaskKind = 'none' | 'height' | 'speed' | 'age' | 'density' | 'smart-height' | 'smart-cavity';

export interface MaterialLayerMask {
  kind: Exclude<MaterialLayerMaskKind, 'none'>;
  threshold: number;
  invert: boolean;
  /**
   * Optional reference value for the data-driven kinds
   * (mask unit 2): for 'speed' a world-units-per-second
   * value, for 'age' a seconds value. The field is the raw
   * value divided by ref (clamped to 0..1). Absent means
   * the field normalizes by the cloud's own maximum. This
   * rides inside the layer document on purpose — it is NOT
   * a config key.
   */
  ref?: number;
}

export interface MaterialLayerDef {
  name: string;
  style?: MaterialStyle;
  baseColor?: string;
  metallic?: number;
  roughness?: number;
  specularLevel?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  subsurface?: number;
  envIntensity?: number;
  /** Blend weight of this layer, 0..1 (default 1). */
  opacity: number;
  mask?: MaterialLayerMask;
  /** Name of a layer below to start from. */
  anchor?: string;
  exposed?: boolean;
}

export const MATERIAL_LAYER_MASK_KINDS: readonly MaterialLayerMaskKind[] = [
  'none', 'height', 'speed', 'age', 'density', 'smart-height', 'smart-cavity',
];
export const MATERIAL_LAYERS_MAX = 16;
export const MATERIAL_LAYERS_MAX_CHARS = 100_000;

const clamp = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numField(raw: Record<string, unknown>, key: string): number | undefined {
  const v = raw[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function parseLayer(raw: unknown): MaterialLayerDef | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.name !== 'string') return null;
  const name = raw.name.trim().slice(0, 80);
  if (name.length === 0) return null;
  const layer: MaterialLayerDef = {
    name,
    opacity: clamp(typeof raw.opacity === 'number' ? raw.opacity : 1, 0, 1),
  };
  if (typeof raw.style === 'string' && (MATERIAL_STYLES as readonly string[]).includes(raw.style)) {
    layer.style = raw.style as MaterialStyle;
  }
  if (typeof raw.baseColor === 'string' && /^#?[0-9a-fA-F]{6}$/.test(raw.baseColor.trim())) {
    layer.baseColor = raw.baseColor;
  }
  for (const key of ['metallic', 'roughness', 'specularLevel', 'clearcoat', 'clearcoatRoughness', 'subsurface', 'envIntensity'] as const) {
    const v = numField(raw, key);
    if (v !== undefined) layer[key] = v;
  }
  if (isRecord(raw.mask) && typeof raw.mask.kind === 'string'
    && raw.mask.kind !== 'none'
    && (MATERIAL_LAYER_MASK_KINDS as readonly string[]).includes(raw.mask.kind)) {
    layer.mask = {
      kind: raw.mask.kind as MaterialLayerMask['kind'],
      threshold: clamp(typeof raw.mask.threshold === 'number' ? raw.mask.threshold : 0.5, 0, 1),
      invert: raw.mask.invert === true,
    };
    if (typeof raw.mask.ref === 'number' && Number.isFinite(raw.mask.ref) && raw.mask.ref > 0) {
      layer.mask.ref = raw.mask.ref;
    }
  }
  if (typeof raw.anchor === 'string' && raw.anchor.trim().length > 0) {
    layer.anchor = raw.anchor.trim().slice(0, 80);
  }
  if (raw.exposed === true) layer.exposed = true;
  return layer;
}

export function parseMaterialLayers(data: string | null | undefined): MaterialLayerDef[] {
  if (typeof data !== 'string' || data.length === 0) return [];
  if (data.length > MATERIAL_LAYERS_MAX_CHARS) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.layers)) return [];
  const out: MaterialLayerDef[] = [];
  const seen = new Set<string>();
  for (const raw of parsed.layers) {
    if (out.length >= MATERIAL_LAYERS_MAX) break;
    const layer = parseLayer(raw);
    if (!layer || seen.has(layer.name)) continue;
    seen.add(layer.name);
    out.push(layer);
  }
  return out;
}

export function serializeMaterialLayers(layers: readonly MaterialLayerDef[] | null | undefined): string {
  if (!layers || layers.length === 0) return '';
  const valid = parseMaterialLayers(JSON.stringify({ layers }));
  if (valid.length === 0) return '';
  const text = JSON.stringify({ layers: valid });
  return text.length > MATERIAL_LAYERS_MAX_CHARS ? '' : text;
}

export interface MaterialLayerProblem {
  layer: string;
  reason: 'anchor-not-below';
}

export interface MaterialComposition {
  params: PbrMaterialParams;
  problems: readonly MaterialLayerProblem[];
  /** Layers whose mask descriptor the resolution carries
   *  (kind + threshold; not evaluated at uniform level). */
  masks: readonly { layer: string; mask: MaterialLayerMask }[];
  /** Published fields of the exposed layers, in the
   *  parameter catalog's shape. */
  exposed: readonly { layer: string; fields: readonly string[] }[];
}

const NUMERIC_FIELDS = [
  'metallic', 'roughness', 'specularLevel', 'clearcoat',
  'clearcoatRoughness', 'subsurface', 'envIntensity',
] as const;

/** The fields a layer specifies, in document order. */
export function materialLayerSpecifiedFields(layer: MaterialLayerDef): string[] {
  const out: string[] = [];
  if (layer.style) out.push('style');
  if (layer.baseColor) out.push('baseColor');
  for (const key of NUMERIC_FIELDS) if (layer[key] !== undefined) out.push(key);
  return out;
}

/**
 * Fold the layers over the base resolution, bottom first.
 * Pure: the base object is not mutated.
 */
export function composeMaterialLayers(
  base: PbrMaterialParams,
  layers: readonly MaterialLayerDef[],
  weightScale?: (layer: MaterialLayerDef, index: number) => number,
): MaterialComposition {
  let current: PbrMaterialParams = { ...base, baseColor: [...base.baseColor] as [number, number, number] };
  const snapshots = new Map<string, PbrMaterialParams>();
  const problems: MaterialLayerProblem[] = [];
  const masks: MaterialComposition['masks'][number][] = [];
  const exposed: MaterialComposition['exposed'][number][] = [];
  layers.forEach((layer, index) => {
    if (layer.anchor) {
      const snapshot = snapshots.get(layer.anchor);
      const anchorIndex = layers.findIndex((l) => l.name === layer.anchor);
      if (!snapshot || anchorIndex < 0 || anchorIndex >= index) {
        problems.push({ layer: layer.name, reason: 'anchor-not-below' });
        return;
      }
      current = { ...snapshot, baseColor: [...snapshot.baseColor] as [number, number, number] };
    }
    const styleParams = layer.style ? getMaterialStylePbr(layer.style) : null;
    const specified = new Map<string, number>();
    if (styleParams) {
      specified.set('metallic', styleParams.metalness);
      specified.set('roughness', styleParams.roughness);
      specified.set('envIntensity', styleParams.envMapIntensity);
    }
    for (const key of NUMERIC_FIELDS) {
      if (layer[key] !== undefined) specified.set(key, layer[key] as number);
    }
    const w = layer.opacity * (weightScale ? weightScale(layer, index) : 1);
    for (const [key, value] of specified) {
      const k = key as typeof NUMERIC_FIELDS[number];
      current[k] = current[k] + (clamp(value, 0, k === 'envIntensity' ? 2 : 1) - current[k]) * w;
    }
    if (layer.baseColor) {
      const rgb = hexToLinearRgb(layer.baseColor);
      current.baseColor = [
        current.baseColor[0] + (rgb[0] - current.baseColor[0]) * w,
        current.baseColor[1] + (rgb[1] - current.baseColor[1]) * w,
        current.baseColor[2] + (rgb[2] - current.baseColor[2]) * w,
      ];
    }
    if (layer.mask) masks.push({ layer: layer.name, mask: layer.mask });
    if (layer.exposed) exposed.push({ layer: layer.name, fields: materialLayerSpecifiedFields(layer) });
    snapshots.set(layer.name, { ...current, baseColor: [...current.baseColor] as [number, number, number] });
  });
  return { params: current, problems, masks, exposed };
}

// ---------------------------------------------------------------------------
// The layered resolution point
// ---------------------------------------------------------------------------

export interface LayeredPbrConfigLike extends PbrConfigLike {
  gpgpuMaterialLayers?: string;
}

/**
 * resolvePbrMaterial with the layer composition folded
 * over it. With no layers authored this returns the flat
 * resolution itself. The render consumers call this, so
 * the composition reaches every draw the flat resolution
 * reaches.
 */
/**
 * The composition's two inputs, for consumers that need
 * them separately (the mask evaluation replays the fold
 * per particle with mask-scaled weights).
 */
export function resolveLayeredPbrMaterialParts(
  config: LayeredPbrConfigLike,
): { base: PbrMaterialParams; layers: MaterialLayerDef[] } {
  return {
    base: resolvePbrMaterial(config),
    layers: parseMaterialLayers(config.gpgpuMaterialLayers ?? ''),
  };
}

export function resolveLayeredPbrMaterial(config: LayeredPbrConfigLike): PbrMaterialParams {
  const base = resolvePbrMaterial(config);
  const layers = parseMaterialLayers(config.gpgpuMaterialLayers ?? '');
  if (layers.length === 0) return base;
  return composeMaterialLayers(base, layers).params;
}

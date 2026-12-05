/**
 * Text assets (text grammar, asset unit): the authored
 * text-extrude bundle — the string plus the typesetting
 * settings — held as named assets in ONE versioned JSON
 * document under a single config key, the curve-asset
 * discipline (lib/gpgpuCurveAssets.ts) applied to text.
 *
 * An asset is the eight authored keys of the text
 * extrusion (string, depth, flatness, writing mode,
 * letter spacing, line pitch, alignment, typesetting
 * rules) under a name. Applying an asset writes the
 * bundle back onto those keys, so the existing authoring
 * controls re-edit it and the extrude button runs it —
 * this module owns only the document form.
 *
 * The font is NEVER part of an asset: no bytes, no name.
 * The font stays session-only (lib/textExtrude.ts), so
 * reproducing a shape still needs the same font file
 * loaded again, exactly as before this unit.
 *
 * Sanitisation follows the entity-key discipline: bad
 * items are dropped, nothing ever throws, numbers are
 * rounded into the same ranges the authoring side
 * clamps to. An absent / unparseable document resolves
 * to zero assets, and while the key is '' the product
 * behaves exactly as it did without assets.
 */
import type { ParticleConfig } from '../types/config';

export const TEXT_ASSET_FORMAT_VERSION = 1;
export const TEXT_ASSET_MAX_ASSETS = 32;
export const TEXT_ASSET_MAX_NAME_LENGTH = 64;
export const TEXT_ASSET_MAX_TEXT_LENGTH = 2_000;

/** The authored bundle one asset holds: the values of
 *  the eight text-extrude keys, under short field names. */
export interface TextAssetDef {
  name: string;
  text: string;
  depth: number;
  flatness: number;
  writingMode: 'horizontal' | 'vertical';
  letterSpacing: number;
  linePitch: number;
  align: 'start' | 'center' | 'end';
  typesettingRules: boolean;
}

export interface TextAssetDocument {
  v: number;
  assets: TextAssetDef[];
}

const clampNumber = (raw: unknown, min: number, max: number, fallback: number): number => {
  const v = Number(raw);
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
};

export function sanitizeTextAsset(raw: unknown): TextAssetDef | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  // An item needs a name and a string to be an asset at
  // all; anything else is dropped, never repaired.
  if (typeof r.name !== 'string' || r.name.length === 0) return null;
  if (typeof r.text !== 'string') return null;
  const depthRaw = Number(r.depth);
  return {
    name: r.name.slice(0, TEXT_ASSET_MAX_NAME_LENGTH),
    text: r.text.slice(0, TEXT_ASSET_MAX_TEXT_LENGTH),
    // Depth: a positive value is kept; anything else
    // resolves to the authored default.
    depth: Number.isFinite(depthRaw) && depthRaw > 0 ? depthRaw : 0.4,
    // Flatness lives in (0, 1]; the default is the path
    // pipeline's flattening default.
    flatness: Number.isFinite(Number(r.flatness)) && Number(r.flatness) > 0
      ? Math.min(1, Number(r.flatness))
      : 0.001,
    writingMode: r.writingMode === 'vertical' ? 'vertical' : 'horizontal',
    letterSpacing: clampNumber(r.letterSpacing, -0.05, 0.5, 0),
    // Line pitch lives in (0, 4] with 0 kept as the
    // "automatic" value, like the authoring side.
    linePitch: Number.isFinite(Number(r.linePitch)) && Number(r.linePitch) >= 0
      ? Math.min(4, Number(r.linePitch))
      : 0,
    align: r.align === 'center' || r.align === 'end' ? r.align : 'start',
    typesettingRules: r.typesettingRules === true,
  };
}

/** Parse the config key's asset document. An absent /
 *  unparseable / foreign document resolves to the empty
 *  document (the legacy behaviour). A bare array is also
 *  accepted as the asset list of a v1 document. Duplicate
 *  names resolve first-wins. */
export function parseTextAssets(data: string | null | undefined): TextAssetDocument {
  const empty: TextAssetDocument = { v: TEXT_ASSET_FORMAT_VERSION, assets: [] };
  if (!data) return empty;
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return empty;
  }
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).assets)
      ? ((raw as Record<string, unknown>).assets as unknown[])
      : null);
  if (!list) return empty;
  const assets: TextAssetDef[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const def = sanitizeTextAsset(item);
    if (!def || seen.has(def.name)) continue;
    seen.add(def.name);
    assets.push(def);
    if (assets.length >= TEXT_ASSET_MAX_ASSETS) break;
  }
  return { v: TEXT_ASSET_FORMAT_VERSION, assets };
}

export function serializeTextAssets(doc: { assets: readonly TextAssetDef[] }): string {
  if (doc.assets.length === 0) return '';
  return JSON.stringify({
    v: TEXT_ASSET_FORMAT_VERSION,
    assets: doc.assets.map((a) => ({
      name: a.name,
      text: a.text,
      depth: a.depth,
      flatness: a.flatness,
      writingMode: a.writingMode,
      letterSpacing: a.letterSpacing,
      linePitch: a.linePitch,
      align: a.align,
      typesettingRules: a.typesettingRules,
    })),
  });
}

/** Insert or replace an asset by name. A NEW name at the
 *  cap leaves the document unchanged (the caller's save
 *  simply does not take); replacing an existing name
 *  always works. Pure: the input is not mutated. */
export function upsertTextAsset(doc: TextAssetDocument, def: TextAssetDef): TextAssetDocument {
  const clean = sanitizeTextAsset(def);
  if (!clean) return doc;
  const index = doc.assets.findIndex((a) => a.name === clean.name);
  if (index >= 0) {
    const assets = doc.assets.slice();
    assets[index] = clean;
    return { v: TEXT_ASSET_FORMAT_VERSION, assets };
  }
  if (doc.assets.length >= TEXT_ASSET_MAX_ASSETS) return doc;
  return { v: TEXT_ASSET_FORMAT_VERSION, assets: [...doc.assets, clean] };
}

/** Drop one asset by name. A missing name is a no-op. */
export function removeTextAsset(doc: TextAssetDocument, name: string): TextAssetDocument {
  if (!doc.assets.some((a) => a.name === name)) return doc;
  return {
    v: TEXT_ASSET_FORMAT_VERSION,
    assets: doc.assets.filter((a) => a.name !== name),
  };
}

/** The current authoring as an asset: a copy of the
 *  eight text-extrude keys under the given name. */
export function textAssetFromConfig(
  config: Pick<ParticleConfig,
    | 'gpgpuTextExtrudeText' | 'gpgpuTextExtrudeDepth' | 'gpgpuTextExtrudeFlatness'
    | 'gpgpuTextWritingMode' | 'gpgpuTextLetterSpacing' | 'gpgpuTextLinePitch'
    | 'gpgpuTextAlign' | 'gpgpuTextTypesettingRules'>,
  name: string,
): TextAssetDef {
  return sanitizeTextAsset({
    name,
    text: config.gpgpuTextExtrudeText,
    depth: config.gpgpuTextExtrudeDepth,
    flatness: config.gpgpuTextExtrudeFlatness,
    writingMode: config.gpgpuTextWritingMode,
    letterSpacing: config.gpgpuTextLetterSpacing,
    linePitch: config.gpgpuTextLinePitch,
    align: config.gpgpuTextAlign,
    typesettingRules: config.gpgpuTextTypesettingRules,
  }) as TextAssetDef;
}

/** The config patch an apply writes back: the asset's
 *  bundle onto the eight authored keys. */
export function textAssetConfigPatch(def: TextAssetDef): Pick<ParticleConfig,
  | 'gpgpuTextExtrudeText' | 'gpgpuTextExtrudeDepth' | 'gpgpuTextExtrudeFlatness'
  | 'gpgpuTextWritingMode' | 'gpgpuTextLetterSpacing' | 'gpgpuTextLinePitch'
  | 'gpgpuTextAlign' | 'gpgpuTextTypesettingRules'> {
  return {
    gpgpuTextExtrudeText: def.text,
    gpgpuTextExtrudeDepth: def.depth,
    gpgpuTextExtrudeFlatness: def.flatness,
    gpgpuTextWritingMode: def.writingMode,
    gpgpuTextLetterSpacing: def.letterSpacing,
    gpgpuTextLinePitch: def.linePitch,
    gpgpuTextAlign: def.align,
    gpgpuTextTypesettingRules: def.typesettingRules,
  };
}

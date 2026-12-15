import { hexToLinearRgb } from './gpgpuPbrMaterial';

/**
 * Custom light array for the export PBR renderer (unit
 * PBR-LIGHT-WINDOW): the per-light authoring document behind
 * the light editor window. The renderer's scene carries a
 * lights array (at most 4 lights — position / colour /
 * intensity / radius, lib/gpgpuPbrRender.ts's PbrRenderLight)
 * that a caller may supply to bypass the preset resolution;
 * until this unit the product had no way to author or keep
 * such an array: config reached the renderer only through
 * gpgpuPbrLightPreset ('single' | 'studio').
 *
 * The array lives in ONE serialised document key
 * (gpgpuPbrLights, string, default '') — the asset discipline
 * of the house (versioned document, broken items dropped with
 * a reason), not one fixed key per light field (4 lights x 4
 * fields = 16 keys was rejected on the placement sheet).
 * An empty string means no custom document stands, and the
 * preset resolution stays in effect exactly as before.
 *
 * Resolution law (wired in pbrRenderSceneFromConfig): a
 * document that parses to at least one valid light wins over
 * the preset, and its first light becomes the scene's key
 * light (the B1 law: lights[0] is the key light). A document
 * whose items all drop (or that is absent) leaves the preset
 * in effect; the dropped items' reasons are reported here so
 * the surfaces can show them instead of silently discarding.
 *
 * Nothing in this module touches the renderer core (WGSL /
 * kernels). The visual acceptance of edited lights lands
 * only once the export wiring (the PBR lane's remainder)
 * calls the renderer; this unit closes at authoring +
 * retention, and the window says so on its face.
 */

/** The renderer's light cap (B1: at most 4 reach the kernel
 * in the uniform-array path; unit E (#228) raises the authored
 * cap to the many-lights texture capacity, 256). */
export const PBR_CUSTOM_LIGHTS_MAX = 256;

export const PBR_LIGHTS_DOCUMENT_VERSION = 1;

/** One authored light. Colour is linear RGB (the renderer's
 *  own space, the same values the preset arrays carry). */
export interface PbrCustomLight {
  pos: [number, number, number];
  col: [number, number, number];
  intensity: number;
  radius: number;
}

export type PbrLightsProblemReason =
  | 'broken-json'
  | 'not-a-document'
  | 'bad-version'
  | 'not-an-object'
  | 'bad-pos'
  | 'bad-col'
  | 'bad-intensity'
  | 'bad-radius'
  | 'over-limit';

export interface PbrLightsProblem {
  /** Index into the document's lights array; null when the
   *  problem is about the document as a whole. */
  index: number | null;
  reason: PbrLightsProblemReason;
}

export interface PbrLightsParse {
  lights: PbrCustomLight[];
  problems: PbrLightsProblem[];
}

const INTENSITY_MAX = 1000;
const RADIUS_MAX = 100;
const COL_COMPONENT_MAX = 64;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const readVec3 = (value: unknown): [number, number, number] | null => {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [x, y, z] = value as unknown[];
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return null;
  return [x, y, z];
};

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** Parse the document key's value. Never throws: every loss
 *  is reported in `problems` with its reason, and the kept
 *  lights are exactly what the scene resolution consumes. */
export function parsePbrLightsDocument(data: string | null | undefined): PbrLightsParse {
  if (!data) return { lights: [], problems: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return { lights: [], problems: [{ index: null, reason: 'broken-json' }] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { lights: [], problems: [{ index: null, reason: 'not-a-document' }] };
  }
  const doc = parsed as { v?: unknown; lights?: unknown };
  if (doc.v !== PBR_LIGHTS_DOCUMENT_VERSION) {
    return { lights: [], problems: [{ index: null, reason: 'bad-version' }] };
  }
  if (!Array.isArray(doc.lights)) {
    return { lights: [], problems: [{ index: null, reason: 'not-a-document' }] };
  }
  const lights: PbrCustomLight[] = [];
  const problems: PbrLightsProblem[] = [];
  doc.lights.forEach((raw, index) => {
    if (lights.length >= PBR_CUSTOM_LIGHTS_MAX) {
      problems.push({ index, reason: 'over-limit' });
      return;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      problems.push({ index, reason: 'not-an-object' });
      return;
    }
    const item = raw as Record<string, unknown>;
    const pos = readVec3(item.pos);
    if (!pos) {
      problems.push({ index, reason: 'bad-pos' });
      return;
    }
    let col: [number, number, number] = [1, 1, 1];
    if (item.col !== undefined) {
      const parsedCol = readVec3(item.col);
      if (!parsedCol) {
        problems.push({ index, reason: 'bad-col' });
        return;
      }
      col = [
        clamp(parsedCol[0], 0, COL_COMPONENT_MAX),
        clamp(parsedCol[1], 0, COL_COMPONENT_MAX),
        clamp(parsedCol[2], 0, COL_COMPONENT_MAX),
      ];
    }
    if (!isFiniteNumber(item.intensity)) {
      problems.push({ index, reason: 'bad-intensity' });
      return;
    }
    if (!isFiniteNumber(item.radius)) {
      problems.push({ index, reason: 'bad-radius' });
      return;
    }
    lights.push({
      pos,
      col,
      intensity: clamp(item.intensity, 0, INTENSITY_MAX),
      radius: clamp(item.radius, 0, RADIUS_MAX),
    });
  });
  return { lights, problems };
}

/** Serialise the authored lights. An empty array serialises
 *  to the empty string — the document stops standing and the
 *  preset resolution takes over again. */
export function serializePbrLightsDocument(lights: readonly PbrCustomLight[]): string {
  if (lights.length === 0) return '';
  return JSON.stringify({
    v: PBR_LIGHTS_DOCUMENT_VERSION,
    lights: lights.slice(0, PBR_CUSTOM_LIGHTS_MAX).map((light) => ({
      pos: [...light.pos],
      col: [...light.col],
      intensity: light.intensity,
      radius: light.radius,
    })),
  });
}

export type PbrLightSource = 'custom' | 'preset';

/** Which source the scene resolution will use for this
 *  document value: the custom array stands only when at
 *  least one authored light survives parsing. The panel row
 *  and the editor window both read this so the effective
 *  source is never switched silently. */
export function pbrLightSourceOf(data: string | null | undefined): PbrLightSource {
  return parsePbrLightsDocument(data).lights.length > 0 ? 'custom' : 'preset';
}

/** The starting point for a newly added light in the editor
 *  (the prototype's key-light scale: intensity 2.2, disc
 *  radius 1.6). Authoring convenience only — not a default
 *  of any config key. */
export function defaultPbrCustomLight(): PbrCustomLight {
  return { pos: [25, 35, 15], col: [1, 1, 1], intensity: 2.2, radius: 1.6 };
}

/** Display conversion for the editor's colour field: linear
 *  RGB -> sRGB hex (clamped to the displayable range). The
 *  reverse direction is lib/gpgpuPbrMaterial.ts's
 *  hexToLinearRgb — the same conversion the fog colour uses,
 *  so a colour picked in the window round-trips through the
 *  document in the renderer's own space. */
export function pbrCustomLightHex(light: PbrCustomLight): string {
  const encode = (c: number): number => {
    const srgb = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(Math.max(c, 0), 1 / 2.4) - 0.055;
    return Math.round(clamp(srgb, 0, 1) * 255);
  };
  const hex = (v: number): string => v.toString(16).padStart(2, '0');
  return `#${hex(encode(light.col[0]))}${hex(encode(light.col[1]))}${hex(encode(light.col[2]))}`;
}

export function pbrCustomLightWithHex(light: PbrCustomLight, hexValue: string): PbrCustomLight {
  return { ...light, col: hexToLinearRgb(hexValue) };
}

// Field generation (field-generation unit): a named
// definition of how the scalar field is GENERATED — one
// generator over the existing noise field (perlin / ridge /
// turbulence, the same field sampleNoiseField01 evaluates)
// followed by a short chain of value transforms. The
// definition lives in one entity key (gpgpuFieldGen). While
// a definition stands, the points shaders read the field
// through the generated kaloFieldGen01 (spliced over the
// stock kaloNoiseMap01 call sites — the existing sampling
// mouths: size, displacement, and the gradient's noise
// driver), so consumers change minimally. While the key is
// empty the field handling is the stock one, byte for byte.
//
// The TS evaluation and the emitted GLSL are twins: the
// same generator parameters and the same transform
// expressions, so a CPU-side reader and the shader agree.

import {
  normalizeNoiseMapKind,
  noiseMapKindIndex,
  sampleNoiseField01,
  type NoiseMapKind,
} from './noiseFieldMap';

export interface FieldGenGenerator {
  kind: NoiseMapKind;
  scale: number;
  octaves: number;
  evolve: number;
}

export type FieldGenTransformType =
  | 'gain' | 'bias' | 'invert' | 'pow' | 'smooth' | 'remap';

export interface FieldGenTransform {
  type: FieldGenTransformType;
  /** gain amount / bias amount / pow exponent / smooth lo / remap lo */
  a: number;
  /** smooth hi / remap hi */
  b: number;
}

export interface FieldGenDefinition {
  generator: FieldGenGenerator;
  transforms: readonly FieldGenTransform[];
}

export const FIELD_GEN_MAX_TRANSFORMS = 8;

export const EMPTY_FIELD_GEN: FieldGenDefinition = {
  generator: { kind: 'perlin', scale: 0.02, octaves: 3, evolve: 0 },
  transforms: [],
};

const TRANSFORM_TYPES: readonly FieldGenTransformType[] =
  ['gain', 'bias', 'invert', 'pow', 'smooth', 'remap'];

const finite = (v: unknown, fallback: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const clampNum = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));

/** Tolerant parse of the entity key's JSON. A malformed or
 *  absent document resolves to null (no definition — the
 *  stock field). Individual bad transforms are dropped. */
export function parseFieldGenDefinition(
  data: string | null | undefined,
): FieldGenDefinition | null {
  if (!data) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(data); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const doc = parsed as { v?: unknown; generator?: unknown; transforms?: unknown };
  if (doc.v !== 1) return null;
  const g = (doc.generator && typeof doc.generator === 'object')
    ? doc.generator as Record<string, unknown>
    : {};
  const generator: FieldGenGenerator = {
    kind: normalizeNoiseMapKind(g.kind),
    scale: clampNum(finite(g.scale, 0.02), 0.0001, 10),
    octaves: Math.round(clampNum(finite(g.octaves, 3), 1, 5)),
    evolve: clampNum(finite(g.evolve, 0), 0, 100),
  };
  const transforms: FieldGenTransform[] = [];
  if (Array.isArray(doc.transforms)) {
    for (const raw of doc.transforms) {
      if (transforms.length >= FIELD_GEN_MAX_TRANSFORMS) break;
      if (!raw || typeof raw !== 'object') continue;
      const t = raw as Record<string, unknown>;
      if (!TRANSFORM_TYPES.includes(t.type as FieldGenTransformType)) continue;
      transforms.push({
        type: t.type as FieldGenTransformType,
        a: finite(t.a, 0),
        b: finite(t.b, 0),
      });
    }
  }
  return { generator, transforms };
}

export function serializeFieldGenDefinition(def: FieldGenDefinition | null): string {
  if (!def) return '';
  return JSON.stringify({
    v: 1,
    generator: {
      kind: def.generator.kind,
      scale: def.generator.scale,
      octaves: def.generator.octaves,
      evolve: def.generator.evolve,
    },
    transforms: def.transforms.map((t) => ({ type: t.type, a: t.a, b: t.b })),
  });
}

const smoothstep = (lo: number, hi: number, v: number): number => {
  if (hi <= lo) return v < lo ? 0 : 1;
  const t = clampNum((v - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};

/** One transform step, the JS twin of the emitted GLSL. */
export function applyFieldGenTransform(v: number, t: FieldGenTransform): number {
  switch (t.type) {
    case 'gain': return v * t.a;
    case 'bias': return v + t.a;
    case 'invert': return 1 - v;
    case 'pow': return Math.pow(clampNum(v, 0, 1), t.a);
    case 'smooth': return smoothstep(t.a, t.b, v);
    case 'remap': return t.a + v * (t.b - t.a);
    default: return v;
  }
}

/** Evaluate the definition at a position and time: the
 *  generator's field value through the transform chain,
 *  clamped to [0, 1]. Deterministic for fixed inputs. */
export function evaluateFieldGen(
  def: FieldGenDefinition,
  x: number,
  y: number,
  z: number,
  timeSeconds: number,
): number {
  const g = def.generator;
  let v = sampleNoiseField01(x, y, z, g.scale, g.evolve, timeSeconds, g.kind, g.octaves);
  for (const t of def.transforms) v = applyFieldGenTransform(v, t);
  return clampNum(v, 0, 1);
}

const fmt = (n: number): string => {
  const s = String(n);
  return s.includes('.') || s.includes('e') || s.includes('E') ? s : `${s}.0`;
};

const transformGlsl = (t: FieldGenTransform): string => {
  switch (t.type) {
    case 'gain': return `v = (v * ${fmt(t.a)});`;
    case 'bias': return `v = (v + ${fmt(t.a)});`;
    case 'invert': return 'v = (1.0 - v);';
    case 'pow': return `v = pow(clamp(v, 0.0, 1.0), ${fmt(t.a)});`;
    case 'smooth': return `v = smoothstep(${fmt(t.a)}, ${fmt(t.b)}, v);`;
    case 'remap': return `v = (${fmt(t.a)} + v * (${fmt(t.b)} - ${fmt(t.a)}));`;
    default: return '';
  }
};

/** The GLSL twin of evaluateFieldGen, as a function over
 *  the stock kaloNoiseMap01 (present in both points shader
 *  heads). Time comes from the shared uNoiseMapTime uniform
 *  so the generated field animates on the same clock as the
 *  stock one. */
export function fieldGenGlsl(def: FieldGenDefinition): string {
  const g = def.generator;
  const lines = [
    'float kaloFieldGen01(vec3 p) {',
    `  float v = kaloNoiseMap01(p, ${fmt(g.scale)}, ${fmt(g.evolve)}, uNoiseMapTime, ${fmt(noiseMapKindIndex(g.kind))}, ${fmt(g.octaves)});`,
    ...def.transforms.map((t) => `  ${transformGlsl(t)}`),
    '  return clamp(v, 0.0, 1.0);',
    '}',
  ];
  return lines.join('\n');
}

/** The injection for a config: the generated function while
 *  a definition stands, null otherwise. */
export function fieldGenInjection(
  config: { gpgpuFieldGen: string },
): string | null {
  const def = parseFieldGenDefinition(config.gpgpuFieldGen);
  return def ? fieldGenGlsl(def) : null;
}

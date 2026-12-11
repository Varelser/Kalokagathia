// Field generation (field-generation unit + batch3 td-noise-top):
// a named definition of how the scalar field is GENERATED — one
// primary generator plus optional additional generators over the
// existing noise field (perlin / ridge / turbulence, the same
// field sampleNoiseField01 evaluates), followed by a short chain
// of value transforms and multi-generator combine ops (blend /
// add / sub / mul / max / min / diff / screen). The definition
// lives in one entity key (gpgpuFieldGen). While a definition
// stands, the points shaders read the field through the
// generated kaloFieldGen01 (spliced over the stock
// kaloNoiseMap01 call sites — the existing sampling mouths:
// size, displacement, and the gradient's noise driver), so
// consumers change minimally. While the key is empty the field
// handling is the stock one, byte for byte.
//
// The TS evaluation and the emitted GLSL are twins: the
// same generator parameters, seed offsets, transform expressions
// and combine operations, so a CPU-side reader and the shader
// agree deterministically.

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
  /** Optional deterministic spatial seed offset (0 = no offset). */
  seed?: number;
}

export type FieldGenUnaryTransformType =
  | 'gain' | 'bias' | 'invert' | 'pow' | 'smooth' | 'remap';

export type FieldGenCombineType =
  | 'blend' | 'add' | 'sub' | 'mul' | 'max' | 'min' | 'diff' | 'screen';

export type FieldGenTransformType =
  | FieldGenUnaryTransformType
  | FieldGenCombineType;

export interface FieldGenTransform {
  type: FieldGenTransformType;
  /** gain / bias / pow / smooth lo / remap lo / blend factor / add·sub weight */
  a: number;
  /** smooth hi / remap hi */
  b: number;
  /** 0-based index into extraGenerators for combine transforms. */
  source?: number;
}

export interface FieldGenDefinition {
  generator: FieldGenGenerator;
  /** Optional additional generators (up to FIELD_GEN_MAX_EXTRA_GENERATORS)
   *  combined into the chain by combine transforms via `source`. */
  extraGenerators?: readonly FieldGenGenerator[];
  transforms: readonly FieldGenTransform[];
}

export const FIELD_GEN_MAX_TRANSFORMS = 8;
export const FIELD_GEN_MAX_EXTRA_GENERATORS = 3;

/** Deterministic spatial offset direction per seed unit (shared by TS and GLSL). */
export const FIELD_GEN_SEED_DIR: readonly [number, number, number] = [17.31, 31.17, 47.23];

export const FIELD_GEN_UNARY_TRANSFORM_TYPES: readonly FieldGenUnaryTransformType[] =
  ['gain', 'bias', 'invert', 'pow', 'smooth', 'remap'];

export const FIELD_GEN_COMBINE_TYPES: readonly FieldGenCombineType[] =
  ['blend', 'add', 'sub', 'mul', 'max', 'min', 'diff', 'screen'];

export const EMPTY_FIELD_GEN: FieldGenDefinition = {
  generator: { kind: 'perlin', scale: 0.02, octaves: 3, evolve: 0 },
  transforms: [],
};

const TRANSFORM_TYPES: readonly FieldGenTransformType[] = [
  ...FIELD_GEN_UNARY_TRANSFORM_TYPES,
  ...FIELD_GEN_COMBINE_TYPES,
];

export function isFieldGenCombineTransform(
  type: FieldGenTransformType,
): type is FieldGenCombineType {
  return (FIELD_GEN_COMBINE_TYPES as readonly string[]).includes(type);
}

const finite = (v: unknown, fallback: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const clampNum = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));

const parseGenerator = (raw: unknown): FieldGenGenerator => {
  const g = (raw && typeof raw === 'object') ? raw as Record<string, unknown> : {};
  const seed = clampNum(finite(g.seed, 0), -1000, 1000);
  const out: FieldGenGenerator = {
    kind: normalizeNoiseMapKind(g.kind),
    scale: clampNum(finite(g.scale, 0.02), 0.0001, 10),
    octaves: Math.round(clampNum(finite(g.octaves, 3), 1, 5)),
    evolve: clampNum(finite(g.evolve, 0), 0, 100),
  };
  if (seed !== 0) out.seed = seed;
  return out;
};

const serializeGenerator = (g: FieldGenGenerator): Record<string, unknown> => {
  const seed = clampNum(finite(g.seed, 0), -1000, 1000);
  const out: Record<string, unknown> = {
    kind: g.kind,
    scale: g.scale,
    octaves: g.octaves,
    evolve: g.evolve,
  };
  if (seed !== 0) out.seed = seed;
  return out;
};

/** Tolerant parse of the entity key's JSON. A malformed or
 *  absent document resolves to null (no definition — the
 *  stock field). Individual bad transforms or combine ops
 *  without a target extra generator are dropped. */
export function parseFieldGenDefinition(
  data: string | null | undefined,
): FieldGenDefinition | null {
  if (!data) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(data); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const doc = parsed as {
    v?: unknown;
    generator?: unknown;
    extraGenerators?: unknown;
    transforms?: unknown;
  };
  if (doc.v !== 1) return null;
  const generator = parseGenerator(doc.generator);
  const extraGenerators: FieldGenGenerator[] = [];
  if (Array.isArray(doc.extraGenerators)) {
    for (const raw of doc.extraGenerators) {
      if (extraGenerators.length >= FIELD_GEN_MAX_EXTRA_GENERATORS) break;
      if (!raw || typeof raw !== 'object') continue;
      extraGenerators.push(parseGenerator(raw));
    }
  }
  const transforms: FieldGenTransform[] = [];
  if (Array.isArray(doc.transforms)) {
    for (const raw of doc.transforms) {
      if (transforms.length >= FIELD_GEN_MAX_TRANSFORMS) break;
      if (!raw || typeof raw !== 'object') continue;
      const t = raw as Record<string, unknown>;
      if (!TRANSFORM_TYPES.includes(t.type as FieldGenTransformType)) continue;
      const type = t.type as FieldGenTransformType;
      if (isFieldGenCombineTransform(type)) {
        if (extraGenerators.length === 0) continue;
        const source = Math.round(clampNum(finite(t.source, 0), 0, extraGenerators.length - 1));
        const defaultA = type === 'blend' ? 0.5 : 1;
        transforms.push({
          type,
          a: finite(t.a, defaultA),
          b: finite(t.b, 0),
          source,
        });
      } else {
        transforms.push({
          type,
          a: finite(t.a, 0),
          b: finite(t.b, 0),
        });
      }
    }
  }
  return extraGenerators.length > 0
    ? { generator, extraGenerators, transforms }
    : { generator, transforms };
}

export function serializeFieldGenDefinition(def: FieldGenDefinition | null): string {
  if (!def) return '';
  const extras = (def.extraGenerators ?? []).slice(0, FIELD_GEN_MAX_EXTRA_GENERATORS);
  const doc: Record<string, unknown> = {
    v: 1,
    generator: serializeGenerator(def.generator),
  };
  if (extras.length > 0) {
    doc.extraGenerators = extras.map(serializeGenerator);
  }
  doc.transforms = def.transforms.map((t) =>
    isFieldGenCombineTransform(t.type)
      ? { type: t.type, a: t.a, b: t.b, source: Math.max(0, Math.round(finite(t.source, 0))) }
      : { type: t.type, a: t.a, b: t.b },
  );
  return JSON.stringify(doc);
}

const smoothstep = (lo: number, hi: number, v: number): number => {
  if (hi <= lo) return v < lo ? 0 : 1;
  const t = clampNum((v - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};

/** One unary transform step, the JS twin of the emitted GLSL. */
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

/** One binary combine step between the running field value `v`
 *  and an extra generator's sample `g`, the JS twin of the
 *  emitted GLSL. */
export function applyFieldGenCombine(v: number, g: number, t: FieldGenTransform): number {
  switch (t.type) {
    case 'blend': {
      const k = clampNum(t.a, 0, 1);
      return v + (g - v) * k;
    }
    case 'add': return v + g * t.a;
    case 'sub': return v - g * t.a;
    case 'mul': return v * g;
    case 'max': return Math.max(v, g);
    case 'min': return Math.min(v, g);
    case 'diff': return Math.abs(v - g);
    case 'screen': return 1 - (1 - clampNum(v, 0, 1)) * (1 - clampNum(g, 0, 1));
    default: return v;
  }
}

const sampleGenerator = (
  g: FieldGenGenerator,
  x: number,
  y: number,
  z: number,
  timeSeconds: number,
): number => {
  const seed = clampNum(finite(g.seed, 0), -1000, 1000);
  const sx = seed === 0 ? x : x + FIELD_GEN_SEED_DIR[0] * seed;
  const sy = seed === 0 ? y : y + FIELD_GEN_SEED_DIR[1] * seed;
  const sz = seed === 0 ? z : z + FIELD_GEN_SEED_DIR[2] * seed;
  return sampleNoiseField01(sx, sy, sz, g.scale, g.evolve, timeSeconds, g.kind, g.octaves);
};

/** Evaluate the definition at a position and time: the
 *  primary generator's field value through the transform and
 *  multi-generator combine chain, clamped to [0, 1].
 *  Deterministic for fixed inputs. */
export function evaluateFieldGen(
  def: FieldGenDefinition,
  x: number,
  y: number,
  z: number,
  timeSeconds: number,
): number {
  let v = sampleGenerator(def.generator, x, y, z, timeSeconds);
  const extras = def.extraGenerators && def.extraGenerators.length > 0
    ? def.extraGenerators.slice(0, FIELD_GEN_MAX_EXTRA_GENERATORS)
    : null;
  let extraSamples: number[] | null = null;
  for (const t of def.transforms) {
    if (isFieldGenCombineTransform(t.type)) {
      if (!extras) continue;
      const idx = Math.round(finite(t.source, 0));
      if (idx < 0 || idx >= extras.length) continue;
      if (!extraSamples) {
        extraSamples = extras.map((eg) => sampleGenerator(eg, x, y, z, timeSeconds));
      }
      v = applyFieldGenCombine(v, extraSamples[idx], t);
    } else {
      v = applyFieldGenTransform(v, t);
    }
  }
  return clampNum(v, 0, 1);
}

const fmt = (n: number): string => {
  const s = String(n);
  return s.includes('.') || s.includes('e') || s.includes('E') ? s : `${s}.0`;
};

const generatorCallGlsl = (g: FieldGenGenerator): string => {
  const seed = clampNum(finite(g.seed, 0), -1000, 1000);
  const posExpr = seed === 0
    ? 'p'
    : `(p + vec3(${fmt(FIELD_GEN_SEED_DIR[0])}, ${fmt(FIELD_GEN_SEED_DIR[1])}, ${fmt(FIELD_GEN_SEED_DIR[2])}) * ${fmt(seed)})`;
  return `kaloNoiseMap01(${posExpr}, ${fmt(g.scale)}, ${fmt(g.evolve)}, uNoiseMapTime, ${fmt(noiseMapKindIndex(g.kind))}, ${fmt(g.octaves)})`;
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

const combineGlsl = (t: FieldGenTransform, gVar: string): string => {
  switch (t.type) {
    case 'blend': return `v = mix(v, ${gVar}, clamp(${fmt(t.a)}, 0.0, 1.0));`;
    case 'add': return `v = (v + ${gVar} * ${fmt(t.a)});`;
    case 'sub': return `v = (v - ${gVar} * ${fmt(t.a)});`;
    case 'mul': return `v = (v * ${gVar});`;
    case 'max': return `v = max(v, ${gVar});`;
    case 'min': return `v = min(v, ${gVar});`;
    case 'diff': return `v = abs(v - ${gVar});`;
    case 'screen': return `v = (1.0 - (1.0 - clamp(v, 0.0, 1.0)) * (1.0 - clamp(${gVar}, 0.0, 1.0)));`;
    default: return '';
  }
};

/** The GLSL twin of evaluateFieldGen, as a function over
 *  the stock kaloNoiseMap01 (present in both points shader
 *  heads). Time comes from the shared uNoiseMapTime uniform
 *  so the generated field animates on the same clock as the
 *  stock one. Extra generators are emitted only when
 *  referenced by at least one combine transform, keeping
 *  single-generator definitions byte-identical to v1. */
export function fieldGenGlsl(def: FieldGenDefinition): string {
  const extras = (def.extraGenerators ?? []).slice(0, FIELD_GEN_MAX_EXTRA_GENERATORS);
  const usedExtras = new Set<number>();
  for (const t of def.transforms) {
    if (!isFieldGenCombineTransform(t.type)) continue;
    const idx = Math.round(finite(t.source, 0));
    if (idx >= 0 && idx < extras.length) usedExtras.add(idx);
  }
  const lines: string[] = [
    'float kaloFieldGen01(vec3 p) {',
    `  float v = ${generatorCallGlsl(def.generator)};`,
  ];
  for (let i = 0; i < extras.length; i++) {
    if (usedExtras.has(i)) {
      lines.push(`  float g${i} = ${generatorCallGlsl(extras[i])};`);
    }
  }
  for (const t of def.transforms) {
    if (isFieldGenCombineTransform(t.type)) {
      const idx = Math.round(finite(t.source, 0));
      if (idx >= 0 && idx < extras.length) {
        lines.push(`  ${combineGlsl(t, `g${idx}`)}`);
      }
    } else {
      const line = transformGlsl(t);
      if (line) lines.push(`  ${line}`);
    }
  }
  lines.push('  return clamp(v, 0.0, 1.0);');
  lines.push('}');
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

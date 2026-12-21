// ki16c-gaussian-splatting — KHR_gaussian_splatting export prototype
// (isolated). Pure, dependency-free glTF/GLB writer + reader for
// uncompressed 3D Gaussian splats, written against the *ratified*
// KHR_gaussian_splatting base extension (Status: "Complete, Ratified
// by the Khronos Group"; see ../ki16a-instancing/EXTERNAL_CHECK.md).
// Compression child extensions (KHR_gaussian_splatting_compression_
// spz_2 etc.) are NOT ratified; the reader locates the spz_2
// child's blobs leniently (see findSpzCompressionBlobs) so the
// ingest path can decode them with the SPZ reader, and ignores
// any other child.
//
// This TypeScript file is the form intended for product integration;
// gaussianSplattingExport.mjs is its runnable JavaScript twin (same
// logic, same byte layout) that the tests execute under plain node.
// Keep the two in sync: any layout change lands in both.
//
// Spec mapping (ellipse kernel, the only kernel the base extension
// defines):
//   - The extension object lives on the mesh *primitive*:
//       primitive.extensions.KHR_gaussian_splatting =
//         { kernel: 'ellipse', colorSpace: <required> }
//     (projection / sortingMethod are optional and take spec defaults
//     'perspective' / 'cameraDistance'; they are omitted on write.)
//   - The primitive MUST be POINTS (mode 0) and carries no indices.
//   - Attributes (all float32 in this writer):
//       POSITION                                     VEC3  (required)
//       KHR_gaussian_splatting:ROTATION              VEC4  quaternion (x,y,z,w), unit length
//       KHR_gaussian_splatting:SCALE                 VEC3  linear, non-negative
//       KHR_gaussian_splatting:OPACITY               SCALAR, normalised [0, 1]
//       KHR_gaussian_splatting:SH_DEGREE_0_COEF_0    VEC3  SH degree-0 coefficients
//   - Colour reconstruction (spec, Ellipse Kernel Rendering):
//       color = SH_DEGREE_0_COEF_0 * 0.2820947917738781 + 0.5
//     so a diffuse colour c is encoded as (c - 0.5) / SH_C0.
//   - COLOR_0 point-cloud fallback is optional (MAY) in the spec and
//     is NOT emitted by this minimal writer; see README.md.
//
// Product correspondence (lib/gpgpuSplat.ts + lib/gpgpuSplatColumns.ts):
//   - positions  <- centre payload (xyz of centerData / pool position tex)
//   - scales     <- uSplatParamTex channels 0..2 (SplatScale triple)
//   - opacities  <- uSplatParamTex channel 3 (already clamped to [0,1]
//                   by buildSplatParamData)
//   - rotations  <- uSplatRotTex payload, quaternion (x, y, z, w)
//   - colors     <- DC colour payload (colorData rgb, RAW authored
//                   values) of lib/gpgpuSplatColumns.ts
//   - Coordinates: metres / Y-up, no axis transform (as in csgExport.ts).

export const EXTENSION_NAME = 'KHR_gaussian_splatting';

/** Y_{0,0} basis constant, 1 / (2 * sqrt(pi)) — spec Appendix A. */
export const SH_DEGREE_0_BASIS = 0.2820947917738781;

export type GaussianSplattingColorSpace = 'srgb_rec709_display' | 'lin_rec709_display';

export interface SplatSet {
  /** 3 per splat. Required. */
  positions: Float32Array;
  /** 4 per splat, quaternion (x, y, z, w). Optional: identity. */
  rotations?: Float32Array | null;
  /** 3 per splat, linear scale, non-negative. Required. */
  scales: Float32Array;
  /** 1 per splat, normalised opacity in [0, 1]. Required. */
  opacities: Float32Array;
  /**
   * 3 per splat: diffuse RGB colour in the export colour space.
   * Mutually exclusive with shDegree0. Encoded on write as
   * SH degree-0 coefficients via (c - 0.5) / SH_DEGREE_0_BASIS.
   */
  colors?: Float32Array | null;
  /**
   * 3 per splat: raw SH degree-0 coefficients, written verbatim.
   * Mutually exclusive with colors.
   */
  shDegree0?: Float32Array | null;
}

export interface ValidatedSplatSet {
  count: number;
  positions: Float32Array;
  rotations: Float32Array;
  scales: Float32Array;
  opacities: Float32Array;
  shDegree0: Float32Array;
}

export interface GltfDocumentJson {
  // The generated glTF 2.0 JSON document. Typed loosely on purpose: the
  // prototype emits a plain object and does not pull in glTF schema types.
  [key: string]: unknown;
}

export interface BuiltGltf {
  json: GltfDocumentJson;
  bin: Uint8Array;
}

export interface ReadSplats {
  count: number;
  positions: Float32Array;
  rotations: Float32Array;
  scales: Float32Array;
  opacities: Float32Array;
  shDegree0: Float32Array;
  /** Reconstructed diffuse colours: shDegree0 * SH_DEGREE_0_BASIS + 0.5 (unclamped). */
  colors: Float32Array;
  /** SH degree-1 coefficients in PLY f_rest order (channel-major,
   *  9 per splat) when every splat primitive defines degree 1,
   *  else null. */
  sh1: Float32Array | null;
  /** Bands 2/3 coefficients in PLY f_rest order past the
   *  degree-1 band (15 per splat at degree 2, 36 at degree 3)
   *  when every splat primitive defines the same degree 2 or
   *  3, else null (stage 2, U2-7: degrees 2/3 are kept, not
   *  dropped; completeness is still validated). */
  shRest: Float32Array | null;
  /** The highest SH degree every primitive defines (0-3). */
  shDegree: number;
  kernel: string;
  colorSpace: string;
  primitiveIndex: number;
  /** How many splat primitives were concatenated. */
  primitiveCount: number;
}

const COMPONENT_FLOAT = 5126;
const TARGET_ARRAY_BUFFER = 34962;

const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_BIN = 0x004e4942; // 'BIN\0'

const MODE_POINTS = 0;

type AccessorType = 'SCALAR' | 'VEC3' | 'VEC4';
const TYPE_SIZE: Record<AccessorType, number> = { SCALAR: 1, VEC3: 3, VEC4: 4 };

function assertFiniteArray(name: string, arr: Float32Array): void {
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i])) {
      throw new Error(`${name}[${i}] is not finite: ${arr[i]}`);
    }
  }
}

/** Encode diffuse colours as SH degree-0 coefficients: (c - 0.5) / Y00. */
export function shDegree0FromColors(colors: Float32Array): Float32Array {
  const out = new Float32Array(colors.length);
  for (let i = 0; i < colors.length; i++) {
    out[i] = (colors[i] - 0.5) / SH_DEGREE_0_BASIS;
  }
  return out;
}

/** Reconstruct diffuse colours from SH degree-0 coefficients: coef * Y00 + 0.5. */
export function colorsFromShDegree0(shDegree0: Float32Array): Float32Array {
  const out = new Float32Array(shDegree0.length);
  for (let i = 0; i < shDegree0.length; i++) {
    out[i] = shDegree0[i] * SH_DEGREE_0_BASIS + 0.5;
  }
  return out;
}

/** Validate and normalise a splat set (rotations unit-normalised, SH filled). */
export function validateSplats(splats: SplatSet): ValidatedSplatSet {
  if (!splats || !(splats.positions instanceof Float32Array)) {
    throw new Error('splats.positions must be a Float32Array (3 per splat)');
  }
  const p = splats.positions;
  if (p.length === 0 || p.length % 3 !== 0) {
    throw new Error(`splats.positions length must be a positive multiple of 3, got ${p.length}`);
  }
  const count = p.length / 3;
  assertFiniteArray('positions', p);

  if (!(splats.scales instanceof Float32Array) || splats.scales.length !== count * 3) {
    throw new Error(`splats.scales must be a Float32Array of ${count * 3} (3 per splat)`);
  }
  assertFiniteArray('scales', splats.scales);
  for (let i = 0; i < splats.scales.length; i++) {
    if (splats.scales[i] < 0) {
      throw new Error(`splats.scales[${i}] is negative: ${splats.scales[i]} (spec: scale MUST NOT be negative)`);
    }
  }

  if (!(splats.opacities instanceof Float32Array) || splats.opacities.length !== count) {
    throw new Error(`splats.opacities must be a Float32Array of ${count} (1 per splat)`);
  }
  assertFiniteArray('opacities', splats.opacities);
  for (let i = 0; i < splats.opacities.length; i++) {
    const o = splats.opacities[i];
    if (o < 0 || o > 1) {
      throw new Error(`splats.opacities[${i}] is out of range [0, 1]: ${o} (spec: out-of-range values are invalid)`);
    }
  }

  let rotations: Float32Array;
  if (splats.rotations != null) {
    const r = splats.rotations;
    if (!(r instanceof Float32Array) || r.length !== count * 4) {
      throw new Error(`splats.rotations must be a Float32Array of ${count * 4} (4 per splat)`);
    }
    assertFiniteArray('rotations', r);
    rotations = new Float32Array(r.length);
    for (let i = 0; i < count; i++) {
      const x = r[i * 4], y = r[i * 4 + 1], z = r[i * 4 + 2], w = r[i * 4 + 3];
      const len = Math.hypot(x, y, z, w);
      if (len === 0) throw new Error(`splats.rotations[${i}] is a zero quaternion`);
      rotations[i * 4] = x / len;
      rotations[i * 4 + 1] = y / len;
      rotations[i * 4 + 2] = z / len;
      rotations[i * 4 + 3] = w / len;
    }
  } else {
    rotations = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) rotations[i * 4 + 3] = 1;
  }

  const hasColors = splats.colors != null;
  const hasSh = splats.shDegree0 != null;
  if (hasColors === hasSh) {
    throw new Error('exactly one of splats.colors / splats.shDegree0 must be given');
  }
  let shDegree0: Float32Array;
  if (hasColors) {
    const c = splats.colors as Float32Array;
    if (!(c instanceof Float32Array) || c.length !== count * 3) {
      throw new Error(`splats.colors must be a Float32Array of ${count * 3} (3 per splat)`);
    }
    assertFiniteArray('colors', c);
    shDegree0 = shDegree0FromColors(c);
  } else {
    const s = splats.shDegree0 as Float32Array;
    if (!(s instanceof Float32Array) || s.length !== count * 3) {
      throw new Error(`splats.shDegree0 must be a Float32Array of ${count * 3} (3 per splat)`);
    }
    assertFiniteArray('shDegree0', s);
    shDegree0 = new Float32Array(s);
  }

  return {
    count,
    positions: new Float32Array(p),
    rotations,
    scales: new Float32Array(splats.scales),
    opacities: new Float32Array(splats.opacities),
    shDegree0,
  };
}

interface AccessorDef {
  bufferView: number;
  componentType: number;
  count: number;
  type: AccessorType;
  byteOffset?: number;
  normalized?: boolean;
  sparse?: unknown;
  min?: number[];
  max?: number[];
}

interface BufferViewDef {
  buffer: number;
  byteOffset: number;
  byteLength: number;
  target: number;
  byteStride?: number;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

function vecMinMax(arr: Float32Array, stride: number): { min: number[]; max: number[] } {
  const min = new Array<number>(stride).fill(Infinity);
  const max = new Array<number>(stride).fill(-Infinity);
  for (let i = 0; i < arr.length; i += stride) {
    for (let j = 0; j < stride; j++) {
      if (arr[i + j] < min[j]) min[j] = arr[i + j];
      if (arr[i + j] > max[j]) max[j] = arr[i + j];
    }
  }
  return { min, max };
}

export interface GaussianSplattingOptions {
  meshName?: string;
  nodeName?: string;
}

/**
 * The colour space every document this writer emits declares.
 * Determined, not an option (WC-KI16C integration, 2026-12-07;
 * tower decision, candidate A): the product holds splat DC colours
 * as RAW authored values and displays them without conversion, so
 * the declaration that keeps external viewers showing the same
 * colours is srgb_rec709_display. Declaring lin would make external
 * tools apply a conversion the product never applied (derivation:
 * kalokagathia-pro/expanded-ruler/wc-ki16c-colorspace-derivation-20261202.md).
 * Exported bytes are identical to the previous default. The reader
 * side is unaffected: readSplats still reports whatever an
 * external file declares.
 */
const WRITER_COLOR_SPACE: GaussianSplattingColorSpace = 'srgb_rec709_display';

/** Build a glTF JSON document + binary buffer for a splat set. */
export function buildGaussianSplattingGltf(
  splats: SplatSet,
  options: GaussianSplattingOptions = {},
): BuiltGltf {
  const v = validateSplats(splats);
  const colorSpace = WRITER_COLOR_SPACE;

  const chunks: Uint8Array[] = [];
  const bufferViews: BufferViewDef[] = [];
  const accessors: AccessorDef[] = [];
  const pushAccessor = (
    typed: Float32Array,
    type: AccessorType,
    minMax?: { min: number[]; max: number[] },
  ): number => {
    const data = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength).slice();
    const byteOffset = chunks.reduce((sum, c) => sum + c.length, 0);
    chunks.push(data);
    bufferViews.push({ buffer: 0, byteOffset, byteLength: data.length, target: TARGET_ARRAY_BUFFER });
    const accessor: AccessorDef = {
      bufferView: bufferViews.length - 1,
      componentType: COMPONENT_FLOAT,
      count: typed.length / TYPE_SIZE[type],
      type,
    };
    if (minMax) { accessor.min = minMax.min; accessor.max = minMax.max; }
    accessors.push(accessor);
    return accessors.length - 1;
  };

  const attributes: Record<string, number> = {
    POSITION: pushAccessor(v.positions, 'VEC3', vecMinMax(v.positions, 3)),
    [`${EXTENSION_NAME}:ROTATION`]: pushAccessor(v.rotations, 'VEC4'),
    [`${EXTENSION_NAME}:SCALE`]: pushAccessor(v.scales, 'VEC3'),
    [`${EXTENSION_NAME}:OPACITY`]: pushAccessor(v.opacities, 'SCALAR'),
    [`${EXTENSION_NAME}:SH_DEGREE_0_COEF_0`]: pushAccessor(v.shDegree0, 'VEC3'),
  };

  const bin = concatBytes(chunks);
  const json: GltfDocumentJson = {
    asset: { version: '2.0', generator: 'kalokagathia-ki16c-gaussian-splatting-prototype' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: options.nodeName ?? 'gaussian-splats', mesh: 0 }],
    meshes: [{
      name: options.meshName ?? 'splats',
      primitives: [{
        attributes,
        mode: MODE_POINTS,
        extensions: {
          [EXTENSION_NAME]: { kernel: 'ellipse', colorSpace },
        },
      }],
    }],
    extensionsUsed: [EXTENSION_NAME],
    buffers: [{ byteLength: bin.length }],
    bufferViews,
    accessors,
  };
  return { json, bin };
}

/** Serialise buildGaussianSplattingGltf's output as a GLB (binary glTF). */
export function buildGaussianSplattingGlb(
  splats: SplatSet,
  options: GaussianSplattingOptions = {},
): Uint8Array {
  const { json, bin } = buildGaussianSplattingGltf(splats, options);
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const jsonChunk = new Uint8Array(jsonBytes.length + jsonPad).fill(0x20);
  jsonChunk.set(jsonBytes, 0);
  const binPad = (4 - (bin.length % 4)) % 4;
  const binChunk = new Uint8Array(bin.length + binPad);
  binChunk.set(bin, 0);

  const totalLength = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = new Uint8Array(totalLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, GLB_VERSION, true);
  view.setUint32(8, totalLength, true);
  view.setUint32(12, jsonChunk.length, true);
  view.setUint32(16, CHUNK_JSON, true);
  out.set(jsonChunk, 20);
  const binHeader = 20 + jsonChunk.length;
  view.setUint32(binHeader, binChunk.length, true);
  view.setUint32(binHeader + 4, CHUNK_BIN, true);
  out.set(binChunk, binHeader + 8);
  return out;
}

/**
 * Serialise as a .gltf JSON document whose buffer references an
 * external .bin file (buffers[0].uri = binUri). Pair the returned
 * document (JSON-serialised) with the `bin` from
 * buildGaussianSplattingGltf for the same input.
 */
export function buildGaussianSplattingGltfJson(
  splats: SplatSet,
  options: GaussianSplattingOptions & { binUri?: string } = {},
): GltfDocumentJson {
  const { json } = buildGaussianSplattingGltf(splats, options);
  const doc = structuredClone(json) as Record<string, unknown>;
  const buffers = doc.buffers as Array<Record<string, unknown>>;
  buffers[0].uri = options.binUri ?? 'gaussian-splats.bin';
  return doc as GltfDocumentJson;
}

// ---------------------------------------------------------------------------
// Reader (round-trip verification; the product import path is out of scope).

/** Parse a GLB buffer into { json, bin }. Throws on structural problems. */
export function parseGlb(bytes: Uint8Array): BuiltGltf {
  if (bytes.length < 20) throw new Error('GLB too short');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new Error('not a GLB (bad magic)');
  if (view.getUint32(4, true) !== GLB_VERSION) throw new Error(`unsupported GLB version ${view.getUint32(4, true)}`);
  if (view.getUint32(8, true) !== bytes.length) throw new Error('GLB length header does not match byte length');
  const jsonLength = view.getUint32(12, true);
  if (view.getUint32(16, true) !== CHUNK_JSON) throw new Error('first chunk is not JSON');
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as GltfDocumentJson;
  const binHeader = 20 + jsonLength;
  if (binHeader + 8 > bytes.length || view.getUint32(binHeader + 4, true) !== CHUNK_BIN) {
    throw new Error('BIN chunk missing');
  }
  const binLength = view.getUint32(binHeader, true);
  const declared = (json.buffers as Array<{ byteLength: number }>)[0].byteLength;
  const bin = bytes.subarray(binHeader + 8, binHeader + 8 + binLength).subarray(0, declared);
  return { json, bin };
}

/** The SPZ compression child extension (draft, not ratified):
 *  nested inside the base extension object on the primitive,
 *  carrying only the bufferView of the SPZ v2 blob. */
export const SPZ_COMPRESSION_EXTENSION_NAME = 'KHR_gaussian_splatting_compression_spz_2';

const COMPONENT_BYTE = 5120;
const COMPONENT_UNSIGNED_BYTE = 5121;
const COMPONENT_SHORT = 5122;
const COMPONENT_UNSIGNED_SHORT = 5123;

const COMPONENT_SIZE: Record<number, number> = {
  [COMPONENT_BYTE]: 1,
  [COMPONENT_UNSIGNED_BYTE]: 1,
  [COMPONENT_SHORT]: 2,
  [COMPONENT_UNSIGNED_SHORT]: 2,
  [COMPONENT_FLOAT]: 4,
};

/** One component read with glTF core dequantisation: a
 *  normalized integer maps into [0, 1] (unsigned) or
 *  [-1, 1] (signed, clamped at -1); a non-normalized integer
 *  is its raw value; float32 passes through. */
function readAccessorComponent(src: DataView, offset: number, componentType: number, normalized: boolean): number {
  switch (componentType) {
    case COMPONENT_FLOAT:
      return src.getFloat32(offset, true);
    case COMPONENT_BYTE: {
      const v = src.getInt8(offset);
      return normalized ? Math.max(v / 127, -1) : v;
    }
    case COMPONENT_UNSIGNED_BYTE: {
      const v = src.getUint8(offset);
      return normalized ? v / 255 : v;
    }
    case COMPONENT_SHORT: {
      const v = src.getInt16(offset, true);
      return normalized ? Math.max(v / 32767, -1) : v;
    }
    case COMPONENT_UNSIGNED_SHORT: {
      const v = src.getUint16(offset, true);
      return normalized ? v / 65535 : v;
    }
    default:
      throw new Error(`unsupported componentType ${componentType}`);
  }
}

/**
 * Read an accessor's payload out of (json, bin) as floats.
 * Supports the component types the ratified
 * KHR_gaussian_splatting attribute table allows (float32,
 * snorm8/16 for rotation, uint8/unorm8/uint16/unorm16 for
 * scale, unorm8/16 for opacity) plus plain float accessors
 * elsewhere; dequantisation follows the glTF core rules for
 * the accessor's `normalized` flag. Interleaved bufferViews
 * (byteStride) are de-interleaved element by element.
 * Sparse accessors are rejected rather than misread.
 */
export function readAccessor(json: GltfDocumentJson, bin: Uint8Array, accessorIndex: number): Float32Array {
  const accessors = json.accessors as AccessorDef[];
  const bufferViews = json.bufferViews as BufferViewDef[];
  const accessor = accessors[accessorIndex];
  if (!accessor) throw new Error(`accessor ${accessorIndex} does not exist`);
  if (accessor.sparse !== undefined) {
    throw new Error(`accessor ${accessorIndex} is sparse (this reader does not expand sparse accessors)`);
  }
  const compSize = COMPONENT_SIZE[accessor.componentType];
  if (!compSize) {
    throw new Error(`unsupported componentType ${accessor.componentType} (this reader handles byte / short / float accessors)`);
  }
  const components = TYPE_SIZE[accessor.type];
  if (!components) {
    throw new Error(`unsupported accessor type ${accessor.type} (this reader handles SCALAR / VEC3 / VEC4)`);
  }
  const viewDef = bufferViews[accessor.bufferView];
  if (!viewDef) throw new Error(`bufferView ${accessor.bufferView} does not exist`);
  const elemSize = components * compSize;
  const stride = viewDef.byteStride ?? elemSize;
  if (stride < elemSize) {
    throw new Error(`bufferView byteStride ${stride} is smaller than one element (${elemSize} bytes)`);
  }
  const start = (viewDef.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const normalized = accessor.normalized === true && accessor.componentType !== COMPONENT_FLOAT;
  const out = new Float32Array(accessor.count * components);
  const src = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  for (let i = 0; i < accessor.count; i++) {
    for (let c = 0; c < components; c++) {
      out[i * components + c] = readAccessorComponent(src, start + i * stride + c * compSize, accessor.componentType, normalized);
    }
  }
  return out;
}

/**
 * Locate the SPZ-compression child extension's blobs, one
 * per splat primitive, or null when no splat primitive
 * carries the child. The child is looked for nested inside
 * the base extension object (the draft's shape) and, leniently,
 * directly on the primitive's extensions. A file where only
 * some splat primitives carry the child is rejected, as is a
 * child whose bufferView does not exist.
 */
export function findSpzCompressionBlobs(json: GltfDocumentJson, bin: Uint8Array): Uint8Array[] | null {
  const bufferViews = json.bufferViews as BufferViewDef[];
  const blobs: Uint8Array[] = [];
  let splatPrimitives = 0;
  for (const mesh of (json.meshes as Array<{ primitives: PrimitiveJson[] }>) ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const exts = primitive.extensions as Record<string, unknown> | undefined;
      const base = exts?.[EXTENSION_NAME] as { extensions?: Record<string, unknown> } | undefined;
      if (!base) continue;
      splatPrimitives++;
      const child = (base.extensions?.[SPZ_COMPRESSION_EXTENSION_NAME]
        ?? exts?.[SPZ_COMPRESSION_EXTENSION_NAME]) as { bufferView?: number } | undefined;
      if (!child) continue;
      if (typeof child.bufferView !== 'number') {
        throw new Error(`${SPZ_COMPRESSION_EXTENSION_NAME} carries no bufferView index`);
      }
      const viewDef = bufferViews[child.bufferView];
      if (!viewDef) throw new Error(`bufferView ${child.bufferView} does not exist`);
      const start = viewDef.byteOffset ?? 0;
      blobs.push(bin.subarray(start, start + viewDef.byteLength));
    }
  }
  if (blobs.length === 0) return null;
  if (blobs.length !== splatPrimitives) {
    throw new Error(`${SPZ_COMPRESSION_EXTENSION_NAME} is declared on only some splat primitives`);
  }
  return blobs;
}

interface PrimitiveJson {
  attributes: Record<string, number>;
  mode?: number;
  extensions?: Record<string, { kernel?: string; colorSpace?: string }>;
}

/**
 * Read one SH degree's coefficient accessors for a
 * primitive, or null when the degree is absent. The spec
 * forbids partial degrees: some-but-not-all coefficient
 * sets of a degree is an error, not a shorter read.
 */
function readShDegreeCoefs(
  json: GltfDocumentJson,
  bin: Uint8Array,
  attrs: Record<string, number>,
  degree: number,
  count: number,
): Float32Array[] | null {
  const sets = degree * 2 + 1;
  const names: string[] = [];
  for (let k = 0; k < sets; k++) names.push(`${EXTENSION_NAME}:SH_DEGREE_${degree}_COEF_${k}`);
  const present = names.filter((n) => attrs[n] != null);
  if (present.length === 0) return null;
  if (present.length !== sets) {
    throw new Error(`SH degree ${degree} is partially defined (${present.length} of ${sets} coefficients)`);
  }
  return names.map((n) => {
    const arr = readAccessor(json, bin, attrs[n]);
    if (arr.length !== count * 3) {
      throw new Error(`splat attribute ${n} has ${arr.length} elements for ${count} splats (expected ${count * 3})`);
    }
    return arr;
  });
}

interface SplatPrimitiveRead {
  count: number;
  positions: Float32Array;
  rotations: Float32Array;
  scales: Float32Array;
  opacities: Float32Array;
  shDegree0: Float32Array;
  sh1: Float32Array | null;
  shRest: Float32Array | null;
  shDegree: number;
}

/** Read and validate one splat primitive's attributes. */
function readSplatPrimitive(json: GltfDocumentJson, bin: Uint8Array, primitive: PrimitiveJson): SplatPrimitiveRead {
  // glTF 2.0 defaults an omitted mode to TRIANGLES (4), not
  // POINTS: a splat primitive must declare POINTS explicitly
  // (verified review S3 #11).
  if ((primitive.mode ?? 4) !== MODE_POINTS) {
    throw new Error(`splat primitive mode must be POINTS (0), got ${primitive.mode ?? 4}`);
  }
  const attrs = primitive.attributes;
  const required = [
    'POSITION',
    `${EXTENSION_NAME}:ROTATION`,
    `${EXTENSION_NAME}:SCALE`,
    `${EXTENSION_NAME}:OPACITY`,
    `${EXTENSION_NAME}:SH_DEGREE_0_COEF_0`,
  ];
  for (const name of required) {
    if (attrs[name] == null) throw new Error(`splat primitive is missing required attribute ${name}`);
  }
  const positions = readAccessor(json, bin, attrs.POSITION);
  const rotations = readAccessor(json, bin, attrs[`${EXTENSION_NAME}:ROTATION`]);
  const scales = readAccessor(json, bin, attrs[`${EXTENSION_NAME}:SCALE`]);
  const opacities = readAccessor(json, bin, attrs[`${EXTENSION_NAME}:OPACITY`]);
  const shDegree0 = readAccessor(json, bin, attrs[`${EXTENSION_NAME}:SH_DEGREE_0_COEF_0`]);
  // Every attribute must carry exactly one element per
  // splat; a short accessor would otherwise be read past
  // its end downstream (the ingest path's shY sum, verified
  // review S3 #11).
  if (positions.length % 3 !== 0) {
    throw new Error(`splat attribute POSITION has ${positions.length} elements (not a multiple of 3)`);
  }
  const count = positions.length / 3;
  const expected: Array<[string, Float32Array, number]> = [
    [`${EXTENSION_NAME}:ROTATION`, rotations, 4],
    [`${EXTENSION_NAME}:SCALE`, scales, 3],
    [`${EXTENSION_NAME}:OPACITY`, opacities, 1],
    [`${EXTENSION_NAME}:SH_DEGREE_0_COEF_0`, shDegree0, 3],
  ];
  for (const [name, arr, per] of expected) {
    if (arr.length !== count * per) {
      throw new Error(`splat attribute ${name} has ${arr.length} elements for ${count} splats (expected ${count * per})`);
    }
  }
  // Higher SH degrees: kept and repacked into the PLY
  // f_rest order the product uses (channel-major, the
  // coefficient order m = -1, 0, 1 matching COEF_0..2) —
  // degree 1 into sh1, bands 2/3 into shRest (stage 2,
  // U2-7). Completeness of each degree is validated by
  // readShDegreeCoefs, as before.
  const d1 = readShDegreeCoefs(json, bin, attrs, 1, count);
  const d2 = readShDegreeCoefs(json, bin, attrs, 2, count);
  const d3 = readShDegreeCoefs(json, bin, attrs, 3, count);
  if ((d2 && !d1) || (d3 && !d2)) {
    throw new Error('higher SH degrees require all lower degrees to be defined');
  }
  let sh1: Float32Array | null = null;
  if (d1) {
    sh1 = new Float32Array(count * 9);
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < 3; c++) {
        for (let k = 0; k < 3; k++) {
          sh1[i * 9 + c * 3 + k] = d1[k][i * 3 + c];
        }
      }
    }
  }
  let shRest: Float32Array | null = null;
  const shDegree = d3 ? 3 : d2 ? 2 : d1 ? 1 : 0;
  if (d2) {
    const restPerChannel = d3 ? 12 : 5;
    shRest = new Float32Array(count * restPerChannel * 3);
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < 3; c++) {
        for (let k = 0; k < 5; k++) {
          shRest[i * restPerChannel * 3 + c * restPerChannel + k] = d2[k][i * 3 + c];
        }
        if (d3) {
          for (let k = 0; k < 7; k++) {
            shRest[i * restPerChannel * 3 + c * restPerChannel + 5 + k] = d3[k][i * 3 + c];
          }
        }
      }
    }
  }
  return { count, positions, rotations, scales, opacities, shDegree0, sh1, shRest, shDegree };
}

function concatFloat(parts: Float32Array[]): Float32Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/**
 * Extract the splat set from a parsed glTF. Every primitive
 * carrying KHR_gaussian_splatting is read and the sets are
 * concatenated in file order (the spec puts no single-
 * primitive limit on a file); all of them must agree on
 * kernel and colorSpace, either all define SH degree 1
 * or none does, and all must define the same highest
 * degree (a mixed-degree file's bands 2/3 could not be
 * concatenated into one channel). Each primitive requires mode POINTS and
 * all five required attributes, and reconstructs diffuse
 * colours from the SH degree-0 coefficients. The COLOR_0
 * attribute, when present, is a fallback for renderers
 * without this extension and is not used here (the spec's
 * Fallback Behavior section); colour comes from the SH
 * coefficients alone.
 */
export function readSplats(json: GltfDocumentJson, bin: Uint8Array): ReadSplats {
  const meshes = json.meshes as Array<{ primitives: PrimitiveJson[] }>;
  const found: Array<{ primitive: PrimitiveJson; index: number }> = [];
  let flatIndex = 0;
  for (const mesh of meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      if (primitive.extensions && primitive.extensions[EXTENSION_NAME]) {
        found.push({ primitive, index: flatIndex });
      }
      flatIndex++;
    }
  }
  if (found.length === 0) throw new Error(`no primitive carries ${EXTENSION_NAME}`);
  const kernel = found[0].primitive.extensions![EXTENSION_NAME].kernel ?? '';
  const colorSpace = found[0].primitive.extensions![EXTENSION_NAME].colorSpace ?? '';
  for (const { primitive } of found) {
    const ext = primitive.extensions![EXTENSION_NAME];
    if ((ext.kernel ?? '') !== kernel || (ext.colorSpace ?? '') !== colorSpace) {
      throw new Error('splat primitives disagree on kernel or colorSpace');
    }
  }
  const parts = found.map(({ primitive }) => readSplatPrimitive(json, bin, primitive));
  const sh1Parts = parts.map((p) => p.sh1);
  let sh1: Float32Array | null = null;
  if (sh1Parts.every((p) => p !== null)) {
    sh1 = concatFloat(sh1Parts as Float32Array[]);
  } else if (sh1Parts.some((p) => p !== null)) {
    throw new Error('only some splat primitives define SH degree 1');
  }
  const degrees = parts.map((p) => p.shDegree);
  if (!degrees.every((d) => d === degrees[0])) {
    throw new Error('splat primitives disagree on SH degree');
  }
  const shRest = degrees[0] >= 2
    ? concatFloat(parts.map((p) => p.shRest as Float32Array))
    : null;
  const shDegree0 = concatFloat(parts.map((p) => p.shDegree0));
  return {
    count: parts.reduce((n, p) => n + p.count, 0),
    positions: concatFloat(parts.map((p) => p.positions)),
    rotations: concatFloat(parts.map((p) => p.rotations)),
    scales: concatFloat(parts.map((p) => p.scales)),
    opacities: concatFloat(parts.map((p) => p.opacities)),
    shDegree0,
    colors: colorsFromShDegree0(shDegree0),
    sh1,
    shRest,
    shDegree: degrees[0],
    kernel,
    colorSpace,
    primitiveIndex: found[0].index,
    primitiveCount: found.length,
  };
}

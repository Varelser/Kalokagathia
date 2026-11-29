// ki16a-instancing — EXT_mesh_gpu_instancing export prototype (isolated).
//
// Pure, dependency-free glTF/GLB writer + reader for instanced meshes.
// This TypeScript file is the form intended for product integration;
// instancingExport.mjs is its runnable JavaScript twin (same logic, same
// byte layout) that the round-trip test executes under plain node.
// Keep the two in sync: any layout change lands in both.
//
// Why no @gltf-transform: in the product tree @gltf-transform/extensions
// 4.5.1 is only a *transitive* dependency (via manifold-3d). Relying on
// it would silently promote a transitive dep to a relied-upon API
// without a product decision. The extension surface is small and stable
// (three instance attribute accessors on a node), so a self-contained
// writer is sufficient and easier to audit. See README.md.
//
// Product correspondence:
//   - BaseMesh matches lib/csgCore.ts CsgResultData
//     ({ positions: Float32Array, indices: Uint32Array }).
//   - rotations are quaternions in (x, y, z, w) order — the same order as
//     lib/gpgpuOrient.ts Quat and the uSplatRotTex payload of
//     lib/gpgpuSplat.ts. scales are the (x, y, z) triple of SplatScale.
//   - Coordinates: metres / Y-up, no axis transform (as in csgExport.ts).

export interface BaseMesh {
  positions: Float32Array;
  normals?: Float32Array | null;
  indices: Uint32Array;
}

export interface InstanceSet {
  /** 3 per instance. */
  translations: Float32Array;
  /** 4 per instance, quaternion (x, y, z, w). Optional: identity. */
  rotations?: Float32Array | null;
  /** 3 per instance. Optional: unit scale. */
  scales?: Float32Array | null;
}

export interface ValidatedInstanceSet {
  count: number;
  translations: Float32Array;
  rotations: Float32Array | null;
  scales: Float32Array | null;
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

export interface ReadInstances {
  count: number;
  translations: Float32Array;
  rotations: Float32Array;
  scales: Float32Array;
  matrices: Float32Array[];
  nodeIndex: number;
}

const COMPONENT_FLOAT = 5126;
const COMPONENT_UNSIGNED_INT = 5125;
const TARGET_ARRAY_BUFFER = 34962;
const TARGET_ELEMENT_ARRAY_BUFFER = 34963;

const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_BIN = 0x004e4942; // 'BIN\0'

type AccessorType = 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4';
const TYPE_SIZE: Record<AccessorType, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

function assertFiniteArray(name: string, arr: Float32Array): void {
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i])) {
      throw new Error(`${name}[${i}] is not finite: ${arr[i]}`);
    }
  }
}

/** Validate and normalise an instance set (rotations are unit-normalised). */
export function validateInstances(instances: InstanceSet): ValidatedInstanceSet {
  if (!instances || !(instances.translations instanceof Float32Array)) {
    throw new Error('instances.translations must be a Float32Array (3 per instance)');
  }
  const t = instances.translations;
  if (t.length === 0 || t.length % 3 !== 0) {
    throw new Error(`instances.translations length must be a positive multiple of 3, got ${t.length}`);
  }
  const count = t.length / 3;
  assertFiniteArray('translations', t);

  let rotations: Float32Array | null = null;
  if (instances.rotations != null) {
    const r = instances.rotations;
    if (!(r instanceof Float32Array) || r.length !== count * 4) {
      throw new Error(`instances.rotations must be a Float32Array of ${count * 4} (4 per instance)`);
    }
    assertFiniteArray('rotations', r);
    rotations = new Float32Array(r.length);
    for (let i = 0; i < count; i++) {
      const x = r[i * 4], y = r[i * 4 + 1], z = r[i * 4 + 2], w = r[i * 4 + 3];
      const len = Math.hypot(x, y, z, w);
      if (len === 0) throw new Error(`instances.rotations[${i}] is a zero quaternion`);
      rotations[i * 4] = x / len;
      rotations[i * 4 + 1] = y / len;
      rotations[i * 4 + 2] = z / len;
      rotations[i * 4 + 3] = w / len;
    }
  }

  let scales: Float32Array | null = null;
  if (instances.scales != null) {
    const s = instances.scales;
    if (!(s instanceof Float32Array) || s.length !== count * 3) {
      throw new Error(`instances.scales must be a Float32Array of ${count * 3} (3 per instance)`);
    }
    assertFiniteArray('scales', s);
    scales = new Float32Array(s);
  }
  return { count, translations: new Float32Array(t), rotations, scales };
}

function validateMesh(mesh: BaseMesh): void {
  if (!mesh || !(mesh.positions instanceof Float32Array) || mesh.positions.length === 0 || mesh.positions.length % 3 !== 0) {
    throw new Error('mesh.positions must be a non-empty Float32Array (3 per vertex)');
  }
  if (!(mesh.indices instanceof Uint32Array) || mesh.indices.length === 0 || mesh.indices.length % 3 !== 0) {
    throw new Error('mesh.indices must be a non-empty Uint32Array (3 per triangle)');
  }
  if (mesh.normals != null && (!(mesh.normals instanceof Float32Array) || mesh.normals.length !== mesh.positions.length)) {
    throw new Error('mesh.normals must be a Float32Array with the same length as mesh.positions');
  }
  const vertexCount = mesh.positions.length / 3;
  for (let i = 0; i < mesh.indices.length; i++) {
    if (mesh.indices[i] >= vertexCount) {
      throw new Error(`mesh.indices[${i}] = ${mesh.indices[i]} is out of range (${vertexCount} vertices)`);
    }
  }
  assertFiniteArray('mesh.positions', mesh.positions);
  if (mesh.normals) assertFiniteArray('mesh.normals', mesh.normals);
}

/** Compose the column-major 4x4 matrix T * R * S for one instance. */
export function composeInstanceMatrix(
  translation: readonly [number, number, number],
  rotation?: readonly [number, number, number, number] | null,
  scale?: readonly [number, number, number] | null,
): Float32Array {
  const [tx, ty, tz] = translation;
  const [x, y, z, w] = rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = scale ?? [1, 1, 1];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return new Float32Array([
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ]);
}

interface AccessorDef {
  bufferView: number;
  componentType: number;
  count: number;
  type: AccessorType;
  min?: number[];
  max?: number[];
}

interface BufferViewDef {
  buffer: number;
  byteOffset: number;
  byteLength: number;
  target: number;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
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

/** Build a glTF JSON document + binary buffer for an instanced mesh. */
export function buildInstancedGltf(
  mesh: BaseMesh,
  instances: InstanceSet,
  options: { meshName?: string; nodeName?: string } = {},
): BuiltGltf {
  validateMesh(mesh);
  const inst = validateInstances(instances);

  const chunks: Uint8Array[] = [];
  const bufferViews: BufferViewDef[] = [];
  const accessors: AccessorDef[] = [];
  const pushAccessor = (
    typed: Float32Array | Uint32Array,
    type: AccessorType,
    componentType: number,
    target: number,
    minMax?: { min: number[]; max: number[] },
  ): number => {
    const data = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength).slice();
    const byteOffset = chunks.reduce((sum, c) => sum + c.length, 0);
    chunks.push(data);
    bufferViews.push({ buffer: 0, byteOffset, byteLength: data.length, target });
    const accessor: AccessorDef = {
      bufferView: bufferViews.length - 1,
      componentType,
      count: typed.length / TYPE_SIZE[type],
      type,
    };
    if (minMax) { accessor.min = minMax.min; accessor.max = minMax.max; }
    accessors.push(accessor);
    return accessors.length - 1;
  };

  const attributes: Record<string, number> = {
    POSITION: pushAccessor(mesh.positions, 'VEC3', COMPONENT_FLOAT, TARGET_ARRAY_BUFFER, vecMinMax(mesh.positions, 3)),
  };
  if (mesh.normals) {
    attributes.NORMAL = pushAccessor(mesh.normals, 'VEC3', COMPONENT_FLOAT, TARGET_ARRAY_BUFFER);
  }
  const indexAccessor = pushAccessor(mesh.indices, 'SCALAR', COMPONENT_UNSIGNED_INT, TARGET_ELEMENT_ARRAY_BUFFER);

  const instanceAttributes: Record<string, number> = {
    TRANSLATION: pushAccessor(inst.translations, 'VEC3', COMPONENT_FLOAT, TARGET_ARRAY_BUFFER, vecMinMax(inst.translations, 3)),
  };
  if (inst.rotations) {
    instanceAttributes.ROTATION = pushAccessor(inst.rotations, 'VEC4', COMPONENT_FLOAT, TARGET_ARRAY_BUFFER);
  }
  if (inst.scales) {
    instanceAttributes.SCALE = pushAccessor(inst.scales, 'VEC3', COMPONENT_FLOAT, TARGET_ARRAY_BUFFER);
  }

  const bin = concatBytes(chunks);
  const json: GltfDocumentJson = {
    asset: { version: '2.0', generator: 'kalokagathia-ki16a-instancing-prototype' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{
      name: options.nodeName ?? 'instanced',
      mesh: 0,
      extensions: { EXT_mesh_gpu_instancing: { attributes: instanceAttributes } },
    }],
    meshes: [{ name: options.meshName ?? 'base', primitives: [{ attributes, indices: indexAccessor, mode: 4 }] }],
    extensionsUsed: ['EXT_mesh_gpu_instancing'],
    buffers: [{ byteLength: bin.length }],
    bufferViews,
    accessors,
  };
  return { json, bin };
}

/** Serialise buildInstancedGltf's output as a GLB (binary glTF). */
export function buildInstancedGlb(
  mesh: BaseMesh,
  instances: InstanceSet,
  options: { meshName?: string; nodeName?: string } = {},
): Uint8Array {
  const { json, bin } = buildInstancedGltf(mesh, instances, options);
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

/** Serialise as a .gltf JSON document with the buffer embedded as a data URI. */
export function buildInstancedGltfJson(
  mesh: BaseMesh,
  instances: InstanceSet,
  options: { meshName?: string; nodeName?: string } = {},
): GltfDocumentJson {
  const { json, bin } = buildInstancedGltf(mesh, instances, options);
  const doc = structuredClone(json) as Record<string, unknown>;
  const buffers = doc.buffers as Array<Record<string, unknown>>;
  let binary = '';
  for (let i = 0; i < bin.length; i++) binary += String.fromCharCode(bin[i]);
  buffers[0].uri = `data:application/octet-stream;base64,${btoa(binary)}`;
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

/** Read an accessor's payload out of (json, bin). */
export function readAccessor(json: GltfDocumentJson, bin: Uint8Array, accessorIndex: number): Float32Array | Uint32Array {
  const accessors = json.accessors as AccessorDef[];
  const bufferViews = json.bufferViews as BufferViewDef[];
  const accessor = accessors[accessorIndex];
  if (!accessor) throw new Error(`accessor ${accessorIndex} does not exist`);
  const viewDef = bufferViews[accessor.bufferView];
  const start = (viewDef.byteOffset ?? 0) + ((accessor as { byteOffset?: number }).byteOffset ?? 0);
  if (accessor.componentType === COMPONENT_FLOAT) {
    return new Float32Array(bin.buffer, bin.byteOffset + start, accessor.count * TYPE_SIZE[accessor.type]);
  }
  if (accessor.componentType === COMPONENT_UNSIGNED_INT) {
    return new Uint32Array(bin.buffer, bin.byteOffset + start, accessor.count);
  }
  throw new Error(`unsupported componentType ${accessor.componentType}`);
}

/**
 * Extract the instance set from a parsed glTF. Missing ROTATION / SCALE
 * are filled with identity / unit values.
 */
export function readInstances(json: GltfDocumentJson, bin: Uint8Array): ReadInstances {
  const nodes = json.nodes as Array<{ extensions?: Record<string, { attributes: Record<string, number> }> }>;
  const nodeIndex = (nodes ?? []).findIndex((n) => n.extensions && n.extensions.EXT_mesh_gpu_instancing);
  if (nodeIndex < 0) throw new Error('no node carries EXT_mesh_gpu_instancing');
  const attrs = nodes[nodeIndex].extensions!.EXT_mesh_gpu_instancing.attributes;
  if (attrs.TRANSLATION == null) throw new Error('EXT_mesh_gpu_instancing has no TRANSLATION attribute');
  const translations = readAccessor(json, bin, attrs.TRANSLATION) as Float32Array;
  const count = translations.length / 3;
  let rotations: Float32Array;
  if (attrs.ROTATION != null) {
    rotations = readAccessor(json, bin, attrs.ROTATION) as Float32Array;
  } else {
    rotations = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) rotations[i * 4 + 3] = 1;
  }
  const scales = attrs.SCALE != null
    ? (readAccessor(json, bin, attrs.SCALE) as Float32Array)
    : new Float32Array(count * 3).fill(1);
  const matrices: Float32Array[] = [];
  for (let i = 0; i < count; i++) {
    matrices.push(composeInstanceMatrix(
      [translations[i * 3], translations[i * 3 + 1], translations[i * 3 + 2]],
      [rotations[i * 4], rotations[i * 4 + 1], rotations[i * 4 + 2], rotations[i * 4 + 3]],
      [scales[i * 3], scales[i * 3 + 1], scales[i * 3 + 2]],
    ));
  }
  return { count, translations, rotations, scales, matrices, nodeIndex };
}

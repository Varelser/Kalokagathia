/**
 * Neural Material Particles (Batch 3 Unit 6 — Candidate 5):
 *
 * Cluster-level appearance representation combining compact f16-stored
 * latent vectors + a small 2-layer MLP decoder, governed by the Ki-17
 * WebGPU capability registry (`lib/capabilityRegistry.ts`) rather than
 * Bake v2.1 binary storage.
 *
 * Precision discipline (Ki-17 + F16MEMO):
 *   - Storage (`neural-latent`, `neural-weight`): IEEE 754 binary16 (f16),
 *     packed little-endian with FNV-1a 32-bit checksums and NaN/Inf rejection.
 *   - Compute: `f16` when `shader-f16` device-feature is available,
 *     otherwise `u16 -> f32` unpack + `f32` arithmetic fallback.
 *   - Accumulation & HDR output scaling (`neural-accum`): strictly `f32`
 *     regardless of `shader-f16` availability (fail-safe).
 *
 * Opt-in guarantee:
 *   `gpgpuNeuralMaterialEnabled` defaults to `false` and
 *   `gpgpuNeuralMaterials` defaults to `''`. When disabled or empty,
 *   no neural material is evaluated and existing shader paths remain
 *   byte-identical.
 */

import {
  createCapabilityRegistry,
  type CapabilityRegistry,
  type DeviceRequestPlan,
  type PrecisionPolicy,
} from './capabilityRegistry';
import { parseGpgpuGroups } from './gpgpuGroups';

export const NEURAL_MATERIAL_COND_DIM = 4;
export const NEURAL_MATERIAL_OUTPUT_DIM = 8;
export const NEURAL_MATERIAL_MIN_LATENT_DIM = 4;
export const NEURAL_MATERIAL_MAX_LATENT_DIM = 16;
export const NEURAL_MATERIAL_MIN_HIDDEN_DIM = 8;
export const NEURAL_MATERIAL_MAX_HIDDEN_DIM = 32;
export const NEURAL_MATERIALS_MAX_DEFS = 16;
export const NEURAL_MATERIALS_MAX_CLUSTERS = 64;
export const NEURAL_MATERIALS_MAX_CHARS = 131_072;

export const NEURAL_MATERIAL_KINDS = [
  'metal',
  'powder',
  'emissive',
  'layered',
  'custom',
] as const;

export type NeuralMaterialKind = (typeof NEURAL_MATERIAL_KINDS)[number];

const KIND_SET: ReadonlySet<string> = new Set(NEURAL_MATERIAL_KINDS);
const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const HEX8_RE = /^[0-9a-f]{8}$/;

export interface NeuralClusterLatentDef {
  clusterId: string;
  /** Optional link to a named group in `gpgpuGroupsData`. */
  groupId?: string;
  /** Base64 of little-endian IEEE 754 binary16 latent vector (length = latentDim * 2 bytes). */
  latentF16B64: string;
  /** FNV-1a 32-bit hex checksum of the decoded f16 latent bytes. */
  latentChecksum: string;
}

export interface NeuralMaterialDef {
  id: string;
  name: string;
  kind: NeuralMaterialKind;
  latentDim: number;
  hiddenDim: number;
  /** Per-channel f32 scale applied after MLP accumulation (length 8). */
  outputScale: number[];
  /** Per-channel f32 bias applied after MLP accumulation (length 8). */
  outputBias: number[];
  /** f32 HDR emission multiplier (>= 0) to prevent f16 saturation/clipping. */
  emissionScale: number;
  /** Base64 of little-endian IEEE 754 binary16 packed [W1, b1, W2, b2]. */
  weightsF16B64: string;
  /** FNV-1a 32-bit hex checksum of the decoded f16 weight bytes. */
  weightsChecksum: string;
  clusters: NeuralClusterLatentDef[];
  defaultClusterId?: string;
}

export interface NeuralMaterialConfigLike {
  gpgpuNeuralMaterialEnabled?: boolean;
  gpgpuNeuralMaterials?: string;
  gpgpuGroupsData?: string;
}

export interface NeuralMaterialCondition {
  /** View-normal cosine N·V in [0, 1]. */
  ndv: number;
  /** Light-normal cosine N·L in [0, 1]. */
  ndl: number;
  /** Per-particle variation feature (e.g. speed / micro-roughness seed) in [0, 1]. */
  feature: number;
  /** Per-particle normalized height or age in [0, 1]. */
  heightOrAge: number;
}

export interface NeuralMaterialAppearance {
  albedo: [number, number, number];
  metallic: number;
  roughness: number;
  emission: [number, number, number];
  rawOutput: number[];
}

export interface UnpackedClusterLatent {
  clusterId: string;
  groupId?: string;
  f16Bits: Uint16Array;
  f32: Float32Array;
}

export interface UnpackedNeuralMaterialDef {
  def: NeuralMaterialDef;
  inDim: number;
  latentDim: number;
  hiddenDim: number;
  weightsF16Bits: Uint16Array;
  weightsF32: Float32Array;
  clusters: UnpackedClusterLatent[];
  /** Total raw f16 payload bytes (weights + all cluster latents). */
  payloadBytes: number;
}

export interface NeuralMaterialCapabilityPlan {
  latentPolicy: PrecisionPolicy;
  weightPolicy: PrecisionPolicy;
  accumPolicy: PrecisionPolicy;
  useNativeF16: boolean;
  useSubgroups: boolean;
  fallbackMode: 'native-f16' | 'f16-unpack-f32-arithmetic';
  devicePlan: DeviceRequestPlan;
}

export interface NeuralMaterialGpuBuffers {
  /** 4-byte-aligned packed f16 storage buffer: [weights..., cluster0..., cluster1...]. */
  packedU32: Uint32Array;
  /** Element offset (in f16 units) where cluster latents begin. */
  clusterLatentOffsetF16: number;
  /** Uniform f32 header: [latentDim, hiddenDim, clusterCount, emissionScale, outputScale(8), outputBias(8)]. */
  uniformF32: Float32Array;
  /** Total byte length of packed storage buffer (always multiple of 4). */
  storageByteLength: number;
}

export type NeuralMaterialEvalMode =
  | 'f16-storage-f32-accum'
  | 'f16-compute-f32-accum';

/* ---------------- IEEE 754 binary16 codec (independent of Bake v2.1) ---------------- */

const F32_SCRATCH = new DataView(new ArrayBuffer(4));

/** Float32 -> IEEE 754 binary16 bits (round-to-nearest-even). */
export function encodeFloat16Bits(value: number): number {
  F32_SCRATCH.setFloat32(0, value);
  const x = F32_SCRATCH.getUint32(0);
  const sign = (x >>> 16) & 0x8000;
  const rawExp = (x >>> 23) & 0xff;
  const frac = x & 0x7fffff;
  if (rawExp === 0xff) {
    return sign | 0x7c00 | (frac !== 0 ? 0x0200 : 0);
  }
  const exp = rawExp - 112;
  if (exp >= 31) return sign | 0x7c00;
  if (exp <= 0) {
    if (exp < -10) return sign;
    const m = frac | 0x800000;
    const shift = 14 - exp;
    let half = m >> shift;
    const rem = m & ((1 << shift) - 1);
    const halfway = 1 << (shift - 1);
    if (rem > halfway || (rem === halfway && (half & 1) === 1)) half += 1;
    return sign | half;
  }
  let half = (exp << 10) | (frac >> 13);
  const rem = frac & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && (half & 1) === 1)) half += 1;
  return sign | half;
}

/** IEEE 754 binary16 bits -> exact Float32. */
export function decodeFloat16Bits(bits: number): number {
  const b = bits & 0xffff;
  const sign = (b & 0x8000) !== 0 ? -1 : 1;
  const exp = (b >>> 10) & 0x1f;
  const frac = b & 0x3ff;
  if (exp === 0) return sign * frac * 2 ** -24;
  if (exp === 31) return frac === 0 ? sign * Infinity : NaN;
  return sign * (1 + frac / 1024) * 2 ** (exp - 15);
}

/** FNV-1a 32-bit hex digest (8 lowercase hex chars). */
export function computeFnv1a32(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

const B64_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHA.length; i++) {
  B64_LOOKUP[B64_ALPHA.charCodeAt(i)] = i;
}

export function encodeBytesBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    out += B64_ALPHA[b0 >>> 2];
    out += B64_ALPHA[((b0 & 3) << 4) | (b1 >>> 4)];
    out += has1 ? B64_ALPHA[((b1 & 15) << 2) | (b2 >>> 6)] : '=';
    out += has2 ? B64_ALPHA[b2 & 63] : '=';
  }
  return out;
}

export function decodeBytesBase64(b64: string): Uint8Array | null {
  if (typeof b64 !== 'string' || b64.length === 0 || (b64.length & 3) !== 0) return null;
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  const outLen = (b64.length / 4) * 3 - pad;
  const out = new Uint8Array(outLen);
  let oi = 0;
  for (let i = 0; i < b64.length; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = b64.charCodeAt(i + 1);
    const c2 = b64.charCodeAt(i + 2);
    const c3 = b64.charCodeAt(i + 3);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) return null;
    const v0 = B64_LOOKUP[c0];
    const v1 = B64_LOOKUP[c1];
    const v2 = c2 === 61 ? 0 : B64_LOOKUP[c2];
    const v3 = c3 === 61 ? 0 : B64_LOOKUP[c3];
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;
    if (c2 === 61 && (i + 4 !== b64.length || c3 !== 61)) return null;
    if (c3 === 61 && i + 4 !== b64.length) return null;
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (oi < outLen) out[oi++] = (triple >>> 16) & 0xff;
    if (oi < outLen) out[oi++] = (triple >>> 8) & 0xff;
    if (oi < outLen) out[oi++] = triple & 0xff;
  }
  return out;
}

/**
 * Pack finite float32 values into little-endian IEEE 754 binary16 bytes.
 * Rejects NaN / Infinity (including values that overflow f16 max 65504).
 */
export function packFloat32ToF16Bytes(values: readonly number[] | Float32Array): Uint8Array {
  const out = new Uint8Array(values.length * 2);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) {
      throw new Error(`packFloat32ToF16Bytes: non-finite value at index ${i}`);
    }
    const bits = encodeFloat16Bits(v);
    if (((bits >>> 10) & 0x1f) === 31) {
      throw new Error(`packFloat32ToF16Bytes: value ${v} at index ${i} overflows f16`);
    }
    out[i * 2] = bits & 0xff;
    out[i * 2 + 1] = (bits >>> 8) & 0xff;
  }
  return out;
}

/**
 * Unpack little-endian IEEE 754 binary16 bytes to Uint16Array + Float32Array.
 * Returns null with an error reason on byte-length mismatch or NaN/Inf bits.
 */
export function unpackF16Bytes(
  bytes: Uint8Array,
  expectedCount: number,
): { f16Bits: Uint16Array; f32: Float32Array } | { error: string } {
  if (bytes.byteLength !== expectedCount * 2) {
    return { error: `expected ${expectedCount * 2} bytes, got ${bytes.byteLength}` };
  }
  const f16Bits = new Uint16Array(expectedCount);
  const f32 = new Float32Array(expectedCount);
  for (let i = 0; i < expectedCount; i++) {
    const bits = bytes[i * 2] | (bytes[i * 2 + 1] << 8);
    const val = decodeFloat16Bits(bits);
    if (!Number.isFinite(val)) {
      return { error: `non-finite f16 value (0x${bits.toString(16)}) at index ${i}` };
    }
    f16Bits[i] = bits;
    f32[i] = val;
  }
  return { f16Bits, f32 };
}

/* ---------------- Dimensions & Capability Registry ---------------- */

export function neuralMlpWeightCount(latentDim: number, hiddenDim: number): number {
  const inDim = latentDim + NEURAL_MATERIAL_COND_DIM;
  return inDim * hiddenDim + hiddenDim + hiddenDim * NEURAL_MATERIAL_OUTPUT_DIM + NEURAL_MATERIAL_OUTPUT_DIM;
}

function isValidLatentDim(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v)
    && v >= NEURAL_MATERIAL_MIN_LATENT_DIM
    && v <= NEURAL_MATERIAL_MAX_LATENT_DIM
    && (v & 3) === 0;
}

function isValidHiddenDim(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v)
    && v >= NEURAL_MATERIAL_MIN_HIDDEN_DIM
    && v <= NEURAL_MATERIAL_MAX_HIDDEN_DIM
    && (v & 3) === 0;
}

/**
 * Resolve WebGPU capability policy for neural material particles through
 * the Ki-17 capability registry.
 */
export function planNeuralMaterialCapabilities(
  registry: CapabilityRegistry,
): NeuralMaterialCapabilityPlan {
  const devicePlan = registry.planDeviceRequest([
    { id: 'shader-f16', usage: 'neural-latent' },
    { id: 'shader-f16', usage: 'neural-weight' },
    { id: 'shader-f16', usage: 'neural-accum' },
    { id: 'subgroups' },
  ]);
  const latentPolicy = registry.precisionPolicyFor('neural-latent');
  const weightPolicy = registry.precisionPolicyFor('neural-weight');
  const accumPolicy = registry.precisionPolicyFor('neural-accum');
  const useNativeF16 = latentPolicy.compute === 'f16' && weightPolicy.compute === 'f16';
  const useSubgroups = registry.has('subgroups');
  return {
    latentPolicy,
    weightPolicy,
    accumPolicy,
    useNativeF16,
    useSubgroups,
    fallbackMode: useNativeF16 ? 'native-f16' : 'f16-unpack-f32-arithmetic',
    devicePlan,
  };
}

/* ---------------- Encoding / Parsing / Serialization ---------------- */

export interface EncodeNeuralMaterialInput {
  id: string;
  name: string;
  kind: NeuralMaterialKind;
  latentDim: number;
  hiddenDim: number;
  outputScale?: readonly number[];
  outputBias?: readonly number[];
  emissionScale?: number;
  /** Packed f32 weights [W1, b1, W2, b2] of length neuralMlpWeightCount(latentDim, hiddenDim). */
  weights: readonly number[] | Float32Array;
  clusters: ReadonlyArray<{
    clusterId: string;
    groupId?: string;
    latent: readonly number[] | Float32Array;
  }>;
  defaultClusterId?: string;
}

export function encodeNeuralMaterialDef(input: EncodeNeuralMaterialInput): NeuralMaterialDef {
  if (!ID_RE.test(input.id)) throw new Error(`Invalid neural material id "${input.id}"`);
  if (!isValidLatentDim(input.latentDim)) throw new Error(`Invalid latentDim ${input.latentDim}`);
  if (!isValidHiddenDim(input.hiddenDim)) throw new Error(`Invalid hiddenDim ${input.hiddenDim}`);
  const expectedWeights = neuralMlpWeightCount(input.latentDim, input.hiddenDim);
  if (input.weights.length !== expectedWeights) {
    throw new Error(`Expected ${expectedWeights} weights, got ${input.weights.length}`);
  }
  const outputScale = input.outputScale
    ? Array.from(input.outputScale)
    : Array(NEURAL_MATERIAL_OUTPUT_DIM).fill(1);
  const outputBias = input.outputBias
    ? Array.from(input.outputBias)
    : Array(NEURAL_MATERIAL_OUTPUT_DIM).fill(0);
  if (outputScale.length !== NEURAL_MATERIAL_OUTPUT_DIM || outputScale.some((v) => !Number.isFinite(v))) {
    throw new Error('outputScale must be 8 finite numbers');
  }
  if (outputBias.length !== NEURAL_MATERIAL_OUTPUT_DIM || outputBias.some((v) => !Number.isFinite(v))) {
    throw new Error('outputBias must be 8 finite numbers');
  }
  const emissionScale = input.emissionScale ?? 1;
  if (!Number.isFinite(emissionScale) || emissionScale < 0) {
    throw new Error('emissionScale must be a finite non-negative number');
  }
  const wBytes = packFloat32ToF16Bytes(input.weights);
  const weightsChecksum = computeFnv1a32(wBytes);
  const weightsF16B64 = encodeBytesBase64(wBytes);
  const clusters: NeuralClusterLatentDef[] = input.clusters.map((c) => {
    if (!ID_RE.test(c.clusterId)) throw new Error(`Invalid clusterId "${c.clusterId}"`);
    if (c.latent.length !== input.latentDim) {
      throw new Error(`Cluster "${c.clusterId}" latent length ${c.latent.length} !== ${input.latentDim}`);
    }
    const lBytes = packFloat32ToF16Bytes(c.latent);
    const out: NeuralClusterLatentDef = {
      clusterId: c.clusterId,
      latentF16B64: encodeBytesBase64(lBytes),
      latentChecksum: computeFnv1a32(lBytes),
    };
    if (c.groupId && ID_RE.test(c.groupId)) out.groupId = c.groupId;
    return out;
  });
  const def: NeuralMaterialDef = {
    id: input.id,
    name: input.name.slice(0, 128),
    kind: input.kind,
    latentDim: input.latentDim,
    hiddenDim: input.hiddenDim,
    outputScale,
    outputBias,
    emissionScale,
    weightsF16B64,
    weightsChecksum,
    clusters,
  };
  if (input.defaultClusterId) def.defaultClusterId = input.defaultClusterId;
  return def;
}

function isFiniteVec8(v: unknown): v is number[] {
  return Array.isArray(v)
    && v.length === NEURAL_MATERIAL_OUTPUT_DIM
    && v.every((x) => typeof x === 'number' && Number.isFinite(x));
}

/**
 * Unpack and validate a single neural material definition (checking base64,
 * FNV-1a checksums, byte lengths, and rejecting NaN/Inf).
 */
export function unpackNeuralMaterialDef(
  def: NeuralMaterialDef,
): { unpacked: UnpackedNeuralMaterialDef | null; issues: string[] } {
  const issues: string[] = [];
  if (!isValidLatentDim(def.latentDim) || !isValidHiddenDim(def.hiddenDim)) {
    issues.push(`neural material "${def.id}": invalid dimensions (${def.latentDim}x${def.hiddenDim})`);
    return { unpacked: null, issues };
  }
  const wBytes = decodeBytesBase64(def.weightsF16B64);
  if (!wBytes) {
    issues.push(`neural material "${def.id}": invalid base64 in weightsF16B64`);
    return { unpacked: null, issues };
  }
  const wSum = computeFnv1a32(wBytes);
  if (wSum !== def.weightsChecksum) {
    issues.push(`neural material "${def.id}": weights checksum mismatch (got ${wSum}, want ${def.weightsChecksum})`);
    return { unpacked: null, issues };
  }
  const expectedWeights = neuralMlpWeightCount(def.latentDim, def.hiddenDim);
  const wUnpacked = unpackF16Bytes(wBytes, expectedWeights);
  if ('error' in wUnpacked) {
    issues.push(`neural material "${def.id}": weights ${wUnpacked.error}`);
    return { unpacked: null, issues };
  }

  const clusters: UnpackedClusterLatent[] = [];
  let payloadBytes = wBytes.byteLength;
  for (const c of def.clusters) {
    const lBytes = decodeBytesBase64(c.latentF16B64);
    if (!lBytes) {
      issues.push(`neural material "${def.id}" cluster "${c.clusterId}": invalid base64`);
      continue;
    }
    const lSum = computeFnv1a32(lBytes);
    if (lSum !== c.latentChecksum) {
      issues.push(`neural material "${def.id}" cluster "${c.clusterId}": checksum mismatch (got ${lSum}, want ${c.latentChecksum})`);
      continue;
    }
    const lUnpacked = unpackF16Bytes(lBytes, def.latentDim);
    if ('error' in lUnpacked) {
      issues.push(`neural material "${def.id}" cluster "${c.clusterId}": ${lUnpacked.error}`);
      continue;
    }
    payloadBytes += lBytes.byteLength;
    clusters.push({
      clusterId: c.clusterId,
      groupId: c.groupId,
      f16Bits: lUnpacked.f16Bits,
      f32: lUnpacked.f32,
    });
  }
  if (clusters.length === 0) {
    issues.push(`neural material "${def.id}": no valid cluster latents`);
    return { unpacked: null, issues };
  }
  return {
    unpacked: {
      def,
      inDim: def.latentDim + NEURAL_MATERIAL_COND_DIM,
      latentDim: def.latentDim,
      hiddenDim: def.hiddenDim,
      weightsF16Bits: wUnpacked.f16Bits,
      weightsF32: wUnpacked.f32,
      clusters,
      payloadBytes,
    },
    issues,
  };
}

/**
 * Parse stored JSON into validated neural material definitions.
 * Invalid entries never throw; surviving definitions and issues are returned.
 */
export function parseNeuralMaterials(
  json: string,
): { defs: NeuralMaterialDef[]; issues: string[] } {
  const issues: string[] = [];
  if (!json) return { defs: [], issues };
  if (json.length > NEURAL_MATERIALS_MAX_CHARS) {
    return {
      defs: [],
      issues: [`neural materials payload exceeds ${NEURAL_MATERIALS_MAX_CHARS} chars; ignored`],
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { defs: [], issues: ['neural materials payload is not valid JSON; ignored'] };
  }
  if (!Array.isArray(raw)) {
    return { defs: [], issues: ['neural materials payload is not an array; ignored'] };
  }
  const defs: NeuralMaterialDef[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    if (defs.length >= NEURAL_MATERIALS_MAX_DEFS) {
      issues.push(`neural materials: definition limit ${NEURAL_MATERIALS_MAX_DEFS} reached; remaining dropped`);
      break;
    }
    const e = raw[i] as Record<string, unknown> | null;
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      issues.push(`neural material #${i}: not an object; dropped`);
      continue;
    }
    const id = typeof e.id === 'string' ? e.id : '';
    if (!ID_RE.test(id)) {
      issues.push(`neural material #${i}: missing or invalid id; dropped`);
      continue;
    }
    if (seen.has(id)) {
      issues.push(`neural material "${id}": duplicate id; dropped`);
      continue;
    }
    const name = typeof e.name === 'string' ? e.name.slice(0, 128) : id;
    const kind: NeuralMaterialKind = typeof e.kind === 'string' && KIND_SET.has(e.kind)
      ? (e.kind as NeuralMaterialKind)
      : 'custom';
    if (!isValidLatentDim(e.latentDim) || !isValidHiddenDim(e.hiddenDim)) {
      issues.push(`neural material "${id}": invalid latentDim/hiddenDim; dropped`);
      continue;
    }
    if (!isFiniteVec8(e.outputScale) || !isFiniteVec8(e.outputBias)) {
      issues.push(`neural material "${id}": invalid outputScale/outputBias; dropped`);
      continue;
    }
    const emissionScale = typeof e.emissionScale === 'number' && Number.isFinite(e.emissionScale) && e.emissionScale >= 0
      ? e.emissionScale
      : null;
    if (emissionScale === null) {
      issues.push(`neural material "${id}": invalid emissionScale; dropped`);
      continue;
    }
    if (typeof e.weightsF16B64 !== 'string' || typeof e.weightsChecksum !== 'string' || !HEX8_RE.test(e.weightsChecksum)) {
      issues.push(`neural material "${id}": invalid weights payload or checksum; dropped`);
      continue;
    }
    if (!Array.isArray(e.clusters) || e.clusters.length === 0) {
      issues.push(`neural material "${id}": missing clusters; dropped`);
      continue;
    }
    const clusters: NeuralClusterLatentDef[] = [];
    const seenClusters = new Set<string>();
    for (let ci = 0; ci < e.clusters.length && clusters.length < NEURAL_MATERIALS_MAX_CLUSTERS; ci++) {
      const rc = e.clusters[ci] as Record<string, unknown> | null;
      if (!rc || typeof rc !== 'object') {
        issues.push(`neural material "${id}" cluster #${ci}: not an object; dropped`);
        continue;
      }
      const clusterId = typeof rc.clusterId === 'string' ? rc.clusterId : '';
      if (!ID_RE.test(clusterId) || seenClusters.has(clusterId)) {
        issues.push(`neural material "${id}" cluster #${ci}: invalid or duplicate clusterId; dropped`);
        continue;
      }
      if (typeof rc.latentF16B64 !== 'string' || typeof rc.latentChecksum !== 'string' || !HEX8_RE.test(rc.latentChecksum)) {
        issues.push(`neural material "${id}" cluster "${clusterId}": invalid latent payload or checksum; dropped`);
        continue;
      }
      const cDef: NeuralClusterLatentDef = {
        clusterId,
        latentF16B64: rc.latentF16B64,
        latentChecksum: rc.latentChecksum,
      };
      if (typeof rc.groupId === 'string' && ID_RE.test(rc.groupId)) {
        cDef.groupId = rc.groupId;
      }
      seenClusters.add(clusterId);
      clusters.push(cDef);
    }
    const candidate: NeuralMaterialDef = {
      id,
      name,
      kind,
      latentDim: e.latentDim,
      hiddenDim: e.hiddenDim,
      outputScale: [...e.outputScale],
      outputBias: [...e.outputBias],
      emissionScale,
      weightsF16B64: e.weightsF16B64,
      weightsChecksum: e.weightsChecksum,
      clusters,
    };
    if (typeof e.defaultClusterId === 'string' && seenClusters.has(e.defaultClusterId)) {
      candidate.defaultClusterId = e.defaultClusterId;
    }
    const verified = unpackNeuralMaterialDef(candidate);
    if (!verified.unpacked) {
      issues.push(...verified.issues);
      continue;
    }
    if (verified.issues.length > 0) issues.push(...verified.issues);
    // Keep only clusters that survived payload/checksum/NaN verification.
    const validClusterIds = new Set(verified.unpacked.clusters.map((c) => c.clusterId));
    candidate.clusters = candidate.clusters.filter((c) => validClusterIds.has(c.clusterId));
    if (candidate.defaultClusterId && !validClusterIds.has(candidate.defaultClusterId)) {
      delete candidate.defaultClusterId;
    }
    seen.add(id);
    defs.push(candidate);
  }
  return { defs, issues };
}

export function serializeNeuralMaterials(defs: readonly NeuralMaterialDef[]): string {
  if (!defs || defs.length === 0) return '';
  return JSON.stringify(defs);
}

/** Opt-in active predicate: false when disabled or empty. */
export function neuralMaterialActive(config: NeuralMaterialConfigLike): boolean {
  return config.gpgpuNeuralMaterialEnabled === true
    && typeof config.gpgpuNeuralMaterials === 'string'
    && config.gpgpuNeuralMaterials.length > 0;
}

/* ---------------- TS Twin MLP Evaluation ---------------- */

const clamp = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo));

function roundToF16(v: number): number {
  return decodeFloat16Bits(encodeFloat16Bits(v));
}

function finalizeAppearance(
  rawOut: number[],
  outputScale: readonly number[],
  outputBias: readonly number[],
  emissionScale: number,
): NeuralMaterialAppearance {
  const scaled = new Array<number>(NEURAL_MATERIAL_OUTPUT_DIM);
  for (let o = 0; o < NEURAL_MATERIAL_OUTPUT_DIM; o++) {
    scaled[o] = rawOut[o] * outputScale[o] + outputBias[o];
  }
  return {
    albedo: [
      clamp(scaled[0], 0, 1),
      clamp(scaled[1], 0, 1),
      clamp(scaled[2], 0, 1),
    ],
    metallic: clamp(scaled[3], 0, 1),
    roughness: clamp(scaled[4], 0.03, 1),
    emission: [
      Math.max(0, scaled[5]) * emissionScale,
      Math.max(0, scaled[6]) * emissionScale,
      Math.max(0, scaled[7]) * emissionScale,
    ],
    rawOutput: scaled,
  };
}

/**
 * Pure f32 reference MLP evaluation (used as accuracy baseline).
 */
export function evaluateNeuralMaterialF32(
  latentDim: number,
  hiddenDim: number,
  weights: readonly number[] | Float32Array,
  latent: readonly number[] | Float32Array,
  outputScale: readonly number[],
  outputBias: readonly number[],
  emissionScale: number,
  cond: NeuralMaterialCondition,
): NeuralMaterialAppearance {
  const inDim = latentDim + NEURAL_MATERIAL_COND_DIM;
  const input = new Float32Array(inDim);
  for (let i = 0; i < latentDim; i++) input[i] = latent[i];
  input[latentDim + 0] = clamp(cond.ndv, 0, 1);
  input[latentDim + 1] = clamp(cond.ndl, 0, 1);
  input[latentDim + 2] = clamp(cond.feature, 0, 1);
  input[latentDim + 3] = clamp(cond.heightOrAge, 0, 1);

  const w1Off = 0;
  const b1Off = inDim * hiddenDim;
  const w2Off = b1Off + hiddenDim;
  const b2Off = w2Off + hiddenDim * NEURAL_MATERIAL_OUTPUT_DIM;

  const hidden = new Float32Array(hiddenDim);
  for (let h = 0; h < hiddenDim; h++) {
    let acc = weights[b1Off + h];
    const row = w1Off + h * inDim;
    for (let i = 0; i < inDim; i++) {
      acc += weights[row + i] * input[i];
    }
    hidden[h] = acc > 0 ? acc : 0;
  }

  const out = new Array<number>(NEURAL_MATERIAL_OUTPUT_DIM);
  for (let o = 0; o < NEURAL_MATERIAL_OUTPUT_DIM; o++) {
    let acc = weights[b2Off + o];
    const row = w2Off + o * hiddenDim;
    for (let h = 0; h < hiddenDim; h++) {
      acc += weights[row + h] * hidden[h];
    }
    out[o] = acc;
  }
  return finalizeAppearance(out, outputScale, outputBias, emissionScale);
}

/**
 * Mixed-precision MLP evaluation matching the two WebGPU paths:
 *  - `f16-storage-f32-accum`: f16 stored weights/latents unpacked to f32,
 *    f32 products and f32 accumulation (non-`shader-f16` fallback).
 *  - `f16-compute-f32-accum`: f16 stored weights/latents + f16 products,
 *    strictly f32 accumulation and f32 output scale (`shader-f16` native).
 */
export function evaluateNeuralMaterialMixed(
  unpacked: UnpackedNeuralMaterialDef,
  clusterIndex: number,
  cond: NeuralMaterialCondition,
  mode: NeuralMaterialEvalMode,
): NeuralMaterialAppearance {
  const cIdx = Math.max(0, Math.min(unpacked.clusters.length - 1, clusterIndex));
  const cluster = unpacked.clusters[cIdx];
  const { latentDim, hiddenDim, inDim, weightsF32, def } = unpacked;

  if (mode === 'f16-storage-f32-accum') {
    return evaluateNeuralMaterialF32(
      latentDim,
      hiddenDim,
      weightsF32,
      cluster.f32,
      def.outputScale,
      def.outputBias,
      def.emissionScale,
      cond,
    );
  }

  // f16-compute-f32-accum: inputs/weights/hidden in f16, dot-product accumulators strictly f32
  const input = new Float32Array(inDim);
  for (let i = 0; i < latentDim; i++) input[i] = cluster.f32[i];
  input[latentDim + 0] = roundToF16(clamp(cond.ndv, 0, 1));
  input[latentDim + 1] = roundToF16(clamp(cond.ndl, 0, 1));
  input[latentDim + 2] = roundToF16(clamp(cond.feature, 0, 1));
  input[latentDim + 3] = roundToF16(clamp(cond.heightOrAge, 0, 1));

  const w1Off = 0;
  const b1Off = inDim * hiddenDim;
  const w2Off = b1Off + hiddenDim;
  const b2Off = w2Off + hiddenDim * NEURAL_MATERIAL_OUTPUT_DIM;

  const hidden = new Float32Array(hiddenDim);
  for (let h = 0; h < hiddenDim; h++) {
    let acc = weightsF32[b1Off + h];
    const row = w1Off + h * inDim;
    for (let i = 0; i < inDim; i++) {
      acc += roundToF16(weightsF32[row + i] * input[i]);
    }
    hidden[h] = acc > 0 ? roundToF16(acc) : 0;
  }

  const out = new Array<number>(NEURAL_MATERIAL_OUTPUT_DIM);
  for (let o = 0; o < NEURAL_MATERIAL_OUTPUT_DIM; o++) {
    let acc = weightsF32[b2Off + o];
    const row = w2Off + o * hiddenDim;
    for (let h = 0; h < hiddenDim; h++) {
      acc += roundToF16(weightsF32[row + h] * hidden[h]);
    }
    out[o] = acc;
  }
  return finalizeAppearance(out, def.outputScale, def.outputBias, def.emissionScale);
}

/* ---------------- Group / Cluster Resolution ---------------- */

export function resolveNeuralMaterialForGroup(
  defs: readonly NeuralMaterialDef[],
  targetId: string,
  groupsJson?: string,
): { def: NeuralMaterialDef; clusterIndex: number } | null {
  if (defs.length === 0) return null;

  // 1. Direct match on cluster.groupId or cluster.clusterId
  for (const def of defs) {
    const idx = def.clusters.findIndex((c) => c.groupId === targetId || c.clusterId === targetId);
    if (idx >= 0) return { def, clusterIndex: idx };
  }

  // 2. Match via existing gpgpuGroupsData materialId assignment
  if (groupsJson) {
    const groups = parseGpgpuGroups(groupsJson);
    const grp = groups.find((g) => g.id === targetId);
    if (grp?.materialId) {
      const def = defs.find((d) => d.id === grp.materialId);
      if (def) {
        const defaultIdx = def.defaultClusterId
          ? Math.max(0, def.clusters.findIndex((c) => c.clusterId === def.defaultClusterId))
          : 0;
        return { def, clusterIndex: defaultIdx };
      }
    }
  }

  // 3. Direct match on def.id
  const directDef = defs.find((d) => d.id === targetId);
  if (directDef) {
    const defaultIdx = directDef.defaultClusterId
      ? Math.max(0, directDef.clusters.findIndex((c) => c.clusterId === directDef.defaultClusterId))
      : 0;
    return { def: directDef, clusterIndex: defaultIdx };
  }

  return null;
}

/**
 * Opt-in entry point: returns null whenever neural materials are disabled
 * or no matching definition exists, keeping legacy behavior unchanged.
 */
export function evaluateClusterAppearance(
  config: NeuralMaterialConfigLike,
  targetId: string,
  cond: NeuralMaterialCondition,
  registry?: CapabilityRegistry,
): NeuralMaterialAppearance | null {
  if (!neuralMaterialActive(config)) return null;
  const { defs } = parseNeuralMaterials(config.gpgpuNeuralMaterials ?? '');
  const match = resolveNeuralMaterialForGroup(defs, targetId, config.gpgpuGroupsData);
  if (!match) return null;
  const { unpacked } = unpackNeuralMaterialDef(match.def);
  if (!unpacked) return null;
  const plan = planNeuralMaterialCapabilities(registry ?? createCapabilityRegistry(null));
  const mode: NeuralMaterialEvalMode = plan.useNativeF16
    ? 'f16-compute-f32-accum'
    : 'f16-storage-f32-accum';
  return evaluateNeuralMaterialMixed(unpacked, match.clusterIndex, cond, mode);
}

/* ---------------- GPU Buffer Packing & WGSL Chunk Generation ---------------- */

export function packNeuralMaterialGpuBuffers(
  unpacked: UnpackedNeuralMaterialDef,
): NeuralMaterialGpuBuffers {
  const weightsLen = unpacked.weightsF16Bits.length;
  // Align cluster latent section to 2 f16s (4 bytes)
  const clusterLatentOffsetF16 = (weightsLen + 1) & ~1;
  const totalF16 = clusterLatentOffsetF16 + unpacked.clusters.length * unpacked.latentDim;
  const totalU32 = Math.ceil(totalF16 / 2);
  const packedU16 = new Uint16Array(totalU32 * 2);
  packedU16.set(unpacked.weightsF16Bits, 0);
  for (let ci = 0; ci < unpacked.clusters.length; ci++) {
    packedU16.set(
      unpacked.clusters[ci].f16Bits,
      clusterLatentOffsetF16 + ci * unpacked.latentDim,
    );
  }
  const packedU32 = new Uint32Array(packedU16.buffer);

  // Uniform f32 header: 4 metadata floats + 8 outputScale + 8 outputBias = 20 floats (80 bytes)
  const uniformF32 = new Float32Array(20);
  uniformF32[0] = unpacked.latentDim;
  uniformF32[1] = unpacked.hiddenDim;
  uniformF32[2] = unpacked.clusters.length;
  uniformF32[3] = unpacked.def.emissionScale;
  for (let i = 0; i < NEURAL_MATERIAL_OUTPUT_DIM; i++) {
    uniformF32[4 + i] = unpacked.def.outputScale[i];
    uniformF32[12 + i] = unpacked.def.outputBias[i];
  }
  return {
    packedU32,
    clusterLatentOffsetF16,
    uniformF32,
    storageByteLength: packedU32.byteLength,
  };
}

/**
 * Emit an opt-in WGSL evaluation chunk for cluster latent + small MLP.
 * - Native path (`plan.useNativeF16 === true`): emits `enable f16;` and
 *   reads `array<f16>` with `f16` products and strictly `f32` accumulators.
 * - Fallback path (`plan.useNativeF16 === false`): omits `enable f16;`,
 *   reads `array<u32>` via `neuralLoadF16()` bit-unpack to `f32`, and
 *   evaluates in `f32` arithmetic.
 */
export function buildNeuralMaterialWgslChunk(
  plan: NeuralMaterialCapabilityPlan,
  layout: { latentDim: number; hiddenDim: number },
): string {
  const latentDim = Math.max(NEURAL_MATERIAL_MIN_LATENT_DIM, Math.min(NEURAL_MATERIAL_MAX_LATENT_DIM, layout.latentDim));
  const hiddenDim = Math.max(NEURAL_MATERIAL_MIN_HIDDEN_DIM, Math.min(NEURAL_MATERIAL_MAX_HIDDEN_DIM, layout.hiddenDim));
  const inDim = latentDim + NEURAL_MATERIAL_COND_DIM;
  const b1Off = inDim * hiddenDim;
  const w2Off = b1Off + hiddenDim;
  const b2Off = w2Off + hiddenDim * NEURAL_MATERIAL_OUTPUT_DIM;
  const clusterOffset = ((b2Off + NEURAL_MATERIAL_OUTPUT_DIM) + 1) & ~1;

  const headerStruct = /* wgsl */ `
struct NeuralMaterialUniform {
  meta : vec4f,         // (latentDim, hiddenDim, clusterCount, emissionScale)
  outputScale0 : vec4f, // albedo.rgb, metallic
  outputScale1 : vec4f, // roughness, emission.rgb
  outputBias0 : vec4f,
  outputBias1 : vec4f,
};

struct NeuralMaterialOut {
  albedo : vec3f,
  metallic : f32,
  roughness : f32,
  emission : vec3f,
};
`;

  if (plan.useNativeF16) {
    return /* wgsl */ `enable f16;
${headerStruct}
@group(1) @binding(0) var<uniform> uNeuralMat : NeuralMaterialUniform;
@group(1) @binding(1) var<storage, read> uNeuralF16 : array<f16>;

fn evalNeuralMaterialCluster(clusterIdx : u32, cond : vec4f) -> NeuralMaterialOut {
  let cIdx = min(clusterIdx, max(u32(uNeuralMat.meta.z), 1u) - 1u);
  let cOff = ${clusterOffset}u + cIdx * ${latentDim}u;
  var inp : array<f16, ${inDim}>;
  for (var i : u32 = 0u; i < ${latentDim}u; i = i + 1u) {
    inp[i] = uNeuralF16[cOff + i];
  }
  inp[${latentDim}u] = f16(clamp(cond.x, 0.0, 1.0));
  inp[${latentDim + 1}u] = f16(clamp(cond.y, 0.0, 1.0));
  inp[${latentDim + 2}u] = f16(clamp(cond.z, 0.0, 1.0));
  inp[${latentDim + 3}u] = f16(clamp(cond.w, 0.0, 1.0));

  var hid : array<f16, ${hiddenDim}>;
  for (var h : u32 = 0u; h < ${hiddenDim}u; h = h + 1u) {
    // Accumulator is strictly f32 (Ki-17 neural-accum rule)
    var acc : f32 = f32(uNeuralF16[${b1Off}u + h]);
    let row = h * ${inDim}u;
    for (var i : u32 = 0u; i < ${inDim}u; i = i + 1u) {
      acc = acc + f32(uNeuralF16[row + i] * inp[i]);
    }
    hid[h] = select(f16(0.0), f16(acc), acc > 0.0);
  }

  var rawOut : array<f32, 8>;
  for (var o : u32 = 0u; o < 8u; o = o + 1u) {
    var acc : f32 = f32(uNeuralF16[${b2Off}u + o]);
    let row = ${w2Off}u + o * ${hiddenDim}u;
    for (var h : u32 = 0u; h < ${hiddenDim}u; h = h + 1u) {
      acc = acc + f32(uNeuralF16[row + h] * hid[h]);
    }
    rawOut[o] = acc;
  }

  let s0 = vec4f(rawOut[0], rawOut[1], rawOut[2], rawOut[3]) * uNeuralMat.outputScale0 + uNeuralMat.outputBias0;
  let s1 = vec4f(rawOut[4], rawOut[5], rawOut[6], rawOut[7]) * uNeuralMat.outputScale1 + uNeuralMat.outputBias1;
  var res : NeuralMaterialOut;
  res.albedo = clamp(s0.xyz, vec3f(0.0), vec3f(1.0));
  res.metallic = clamp(s0.w, 0.0, 1.0);
  res.roughness = clamp(s1.x, 0.03, 1.0);
  res.emission = max(s1.yzw, vec3f(0.0)) * uNeuralMat.meta.w;
  return res;
}
`;
  }

  return /* wgsl */ `${headerStruct}
@group(1) @binding(0) var<uniform> uNeuralMat : NeuralMaterialUniform;
@group(1) @binding(1) var<storage, read> uNeuralPacked : array<u32>;

fn neuralF16BitsToF32(bits : u32) -> f32 {
  let sign = select(1.0, -1.0, (bits & 0x8000u) != 0u);
  let exp = (bits >> 10u) & 0x1fu;
  let frac = bits & 0x3ffu;
  if (exp == 0u) {
    return sign * f32(frac) * exp2(-24.0);
  }
  return sign * (1.0 + f32(frac) / 1024.0) * exp2(f32(exp) - 15.0);
}

fn neuralLoadF16(idx : u32) -> f32 {
  let word = uNeuralPacked[idx >> 1u];
  let bits = select(word & 0xffffu, (word >> 16u) & 0xffffu, (idx & 1u) != 0u);
  return neuralF16BitsToF32(bits);
}

fn evalNeuralMaterialCluster(clusterIdx : u32, cond : vec4f) -> NeuralMaterialOut {
  let cIdx = min(clusterIdx, max(u32(uNeuralMat.meta.z), 1u) - 1u);
  let cOff = ${clusterOffset}u + cIdx * ${latentDim}u;
  var inp : array<f32, ${inDim}>;
  for (var i : u32 = 0u; i < ${latentDim}u; i = i + 1u) {
    inp[i] = neuralLoadF16(cOff + i);
  }
  inp[${latentDim}u] = clamp(cond.x, 0.0, 1.0);
  inp[${latentDim + 1}u] = clamp(cond.y, 0.0, 1.0);
  inp[${latentDim + 2}u] = clamp(cond.z, 0.0, 1.0);
  inp[${latentDim + 3}u] = clamp(cond.w, 0.0, 1.0);

  var hid : array<f32, ${hiddenDim}>;
  for (var h : u32 = 0u; h < ${hiddenDim}u; h = h + 1u) {
    var acc : f32 = neuralLoadF16(${b1Off}u + h);
    let row = h * ${inDim}u;
    for (var i : u32 = 0u; i < ${inDim}u; i = i + 1u) {
      acc = acc + neuralLoadF16(row + i) * inp[i];
    }
    hid[h] = max(acc, 0.0);
  }

  var rawOut : array<f32, 8>;
  for (var o : u32 = 0u; o < 8u; o = o + 1u) {
    var acc : f32 = neuralLoadF16(${b2Off}u + o);
    let row = ${w2Off}u + o * ${hiddenDim}u;
    for (var h : u32 = 0u; h < ${hiddenDim}u; h = h + 1u) {
      acc = acc + neuralLoadF16(row + h) * hid[h];
    }
    rawOut[o] = acc;
  }

  let s0 = vec4f(rawOut[0], rawOut[1], rawOut[2], rawOut[3]) * uNeuralMat.outputScale0 + uNeuralMat.outputBias0;
  let s1 = vec4f(rawOut[4], rawOut[5], rawOut[6], rawOut[7]) * uNeuralMat.outputScale1 + uNeuralMat.outputBias1;
  var res : NeuralMaterialOut;
  res.albedo = clamp(s0.xyz, vec3f(0.0), vec3f(1.0));
  res.metallic = clamp(s0.w, 0.0, 1.0);
  res.roughness = clamp(s1.x, 0.03, 1.0);
  res.emission = max(s1.yzw, vec3f(0.0)) * uNeuralMat.meta.w;
  return res;
}
`;
}

/* ---------------- Built-in KB-scale Presets ---------------- */

function buildPresetWeights(
  latentDim: number,
  hiddenDim: number,
  spec: {
    albedoBias: [number, number, number];
    metallicBias: number;
    roughnessBias: number;
    emissionBias: [number, number, number];
    ndvResponse: number;
    featureResponse: number;
    emissionFeatureGain: number;
  },
): Float32Array {
  const inDim = latentDim + NEURAL_MATERIAL_COND_DIM;
  const total = neuralMlpWeightCount(latentDim, hiddenDim);
  const w = new Float32Array(total);
  const b1Off = inDim * hiddenDim;
  const w2Off = b1Off + hiddenDim;
  const b2Off = w2Off + hiddenDim * NEURAL_MATERIAL_OUTPUT_DIM;

  // Map latent channels 0..7 directly into hidden units 0..7 with positive ReLU pass-through
  for (let h = 0; h < Math.min(latentDim, hiddenDim); h++) {
    w[h * inDim + h] = 1.0;
    w[b1Off + h] = 0.0;
  }
  // Map conditioning inputs (ndv, ndl, feature, heightOrAge) into hidden units 8..11
  if (hiddenDim >= 12) {
    w[8 * inDim + latentDim + 0] = 1.0; // ndv
    w[9 * inDim + latentDim + 1] = 1.0; // ndl
    w[10 * inDim + latentDim + 2] = 1.0; // feature
    w[11 * inDim + latentDim + 3] = 1.0; // heightOrAge
  }

  // Output layer W2: channel o reads corresponding latent unit + conditioning modulations
  for (let o = 0; o < NEURAL_MATERIAL_OUTPUT_DIM; o++) {
    if (o < hiddenDim) {
      w[w2Off + o * hiddenDim + o] = 0.5;
    }
  }
  if (hiddenDim >= 12) {
    // Subtle view-dependent roughness / Fresnel-like sheen
    w[w2Off + 4 * hiddenDim + 8] = spec.ndvResponse;
    // Per-particle feature modulation on albedo & roughness
    w[w2Off + 0 * hiddenDim + 10] = spec.featureResponse;
    w[w2Off + 1 * hiddenDim + 10] = spec.featureResponse * 0.8;
    w[w2Off + 2 * hiddenDim + 10] = spec.featureResponse * 0.6;
    // Emission modulation by particle feature & height/age
    w[w2Off + 5 * hiddenDim + 10] = spec.emissionFeatureGain;
    w[w2Off + 6 * hiddenDim + 10] = spec.emissionFeatureGain * 0.7;
    w[w2Off + 7 * hiddenDim + 11] = spec.emissionFeatureGain * 0.5;
  }

  w[b2Off + 0] = spec.albedoBias[0];
  w[b2Off + 1] = spec.albedoBias[1];
  w[b2Off + 2] = spec.albedoBias[2];
  w[b2Off + 3] = spec.metallicBias;
  w[b2Off + 4] = spec.roughnessBias;
  w[b2Off + 5] = spec.emissionBias[0];
  w[b2Off + 6] = spec.emissionBias[1];
  w[b2Off + 7] = spec.emissionBias[2];
  return w;
}

export const NEURAL_MATERIAL_PRESETS: readonly NeuralMaterialDef[] = [
  encodeNeuralMaterialDef({
    id: 'preset-layered-metal',
    name: '層状メタリック（Neural）',
    kind: 'metal',
    latentDim: 8,
    hiddenDim: 16,
    emissionScale: 1.0,
    weights: buildPresetWeights(8, 16, {
      albedoBias: [0.45, 0.45, 0.48],
      metallicBias: 0.6,
      roughnessBias: 0.14,
      emissionBias: [0, 0, 0],
      ndvResponse: -0.05,
      featureResponse: 0.08,
      emissionFeatureGain: 0,
    }),
    clusters: [
      { clusterId: 'chrome', latent: [0.85, 0.86, 0.90, 0.75, 0.08, 0, 0, 0] },
      { clusterId: 'brushed-gold', latent: [0.95, 0.62, 0.12, 0.70, 0.36, 0, 0, 0] },
    ],
    defaultClusterId: 'chrome',
  }),
  encodeNeuralMaterialDef({
    id: 'preset-mineral-powder',
    name: '鉱物粉体（Neural）',
    kind: 'powder',
    latentDim: 8,
    hiddenDim: 16,
    emissionScale: 1.0,
    weights: buildPresetWeights(8, 16, {
      albedoBias: [0.35, 0.32, 0.28],
      metallicBias: 0.0,
      roughnessBias: 0.72,
      emissionBias: [0, 0, 0],
      ndvResponse: 0.06,
      featureResponse: 0.12,
      emissionFeatureGain: 0,
    }),
    clusters: [
      { clusterId: 'chalk', latent: [0.88, 0.86, 0.82, 0.0, 0.35, 0, 0, 0] },
      { clusterId: 'ochre', latent: [0.78, 0.44, 0.14, 0.02, 0.28, 0, 0, 0] },
    ],
    defaultClusterId: 'chalk',
  }),
  encodeNeuralMaterialDef({
    id: 'preset-hdr-emissive',
    name: 'HDR 発光粒子（Neural）',
    kind: 'emissive',
    latentDim: 8,
    hiddenDim: 16,
    emissionScale: 4.0,
    weights: buildPresetWeights(8, 16, {
      albedoBias: [0.15, 0.12, 0.18],
      metallicBias: 0.05,
      roughnessBias: 0.45,
      emissionBias: [0.25, 0.12, 0.05],
      ndvResponse: 0.0,
      featureResponse: 0.04,
      emissionFeatureGain: 0.6,
    }),
    clusters: [
      { clusterId: 'plasma-core', latent: [0.20, 0.45, 0.90, 0.0, 0.10, 0.35, 0.80, 1.0] },
      { clusterId: 'ember-glow', latent: [0.60, 0.20, 0.05, 0.0, 0.30, 1.0, 0.35, 0.05] },
    ],
    defaultClusterId: 'plasma-core',
  }),
];

export function getNeuralMaterialPreset(id: string): NeuralMaterialDef | null {
  return NEURAL_MATERIAL_PRESETS.find((p) => p.id === id) ?? null;
}

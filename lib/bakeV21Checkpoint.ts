/**
 * bakeV21Checkpoint.ts — Phase 2D checkpoint format for
 * bake v2.1 (standalone unit).
 *
 * Serializes the COMPLETE resume state listed in the detail
 * spec §2.3 ("チェックポイント完全状態一覧") to a single
 * binary file (ckpt_XXXX.bin) and restores it bit-exactly.
 * One missing piece breaks resume equality, so the format
 * is section-based and every section is length-prefixed and
 * CRC32-checked:
 *
 *   meta     fixed metadata (JSON): frameIndex,
 *            totalSubsteps, simTimeSec (f64), dtPrev,
 *            substepResidualTime, recipeHash,
 *            envFingerprint, dfsphWarmStartMode — and, when
 *            the checkpoint carries MPM state, the resolved
 *            constitutive id and formula version
 *            (mpmConstitutiveId / mpmFormulaVersion,
 *            U5-1 stage 2 item 2-C; optional, see the meta
 *            interface).
 *   prng     counter-based PRNG state: algorithm name +
 *            seed, counterHi, counterLo (u32 each).
 *   particles  full-precision f32 dumps (compression is
 *            forbidden here): position, velocity,
 *            particleId (u32), age, life, mass, volume, and
 *            any extra active-module attributes.
 *   dfsph    warm-start history kappa / kappaV — ONLY in
 *            'stored' mode (see below).
 *   mpm      per-particle Fp (3x3), Cp (3x3), Jp.
 *   flip     per-particle Cp (APIC 3x3) and, when the solver
 *            has a deep Eulerian region, the narrow-band
 *            grid velocity fields u/v/w.
 *   xpbd     constraint Lagrange multipliers lambda (when
 *            warm-starting) and rigid-body quat / omega.
 *
 * DFSPH warm-start convention (detail spec §2.3):
 *   - mode 'stored': kappa sections are written and
 *     restored as-is;
 *   - mode 'zeroed-at-boundary': the checkpoint is taken
 *     ONLY at a frame where the solver zero-initializes its
 *     warm start; the kappa sections are omitted, the mode
 *     is recorded in meta, and restore returns zero-filled
 *     kappa arrays. Smaller and simpler, but the solver
 *     must honor the boundary rule.
 * This module supports both and never mixes them silently:
 * the mode is part of the checkpoint itself.
 *
 * DECISION (2026-11-29, Sugi via commander chat eca1848d):
 * 'stored' is the product default. 'zeroed-at-boundary'
 * remains implemented and selectable, but it is NOT the
 * product convention; new checkpoints are created with
 * 'stored' unless a caller explicitly opts out. Solver-side
 * resume-equality verification proceeds on the 'stored'
 * premise.
 *
 * File layout:
 *   [0]  magic "MSCK" (4B), version u16 = 1, reserved u16
 *   [8]  sectionCount u32, headerCrc32 u32 (over bytes
 *        [0..8) + directory, CRC field zeroed)
 *   [16] section directory: per section, name (16B ASCII,
 *        zero padded), offset u64, length u32, crc32 u32
 *        (28B per entry, entries padded to 32B)
 *   [...] section payloads, each 8B aligned.
 */

import { crc32Bytes } from './bakeV21Chunks';

export type BakeV21DfsphWarmStartMode = 'stored' | 'zeroed-at-boundary';

/** The product default warm-start mode (decision
 *  2026-11-29): 'stored'. 'zeroed-at-boundary' stays
 *  selectable but is not the product convention. */
export const BAKE_V21_PRODUCT_DFSH_WARM_START_MODE: BakeV21DfsphWarmStartMode = 'stored';

/** Build checkpoint meta with the product default mode
 *  filled in; pass dfsphWarmStartMode explicitly only to
 *  opt out of the product convention. */
export function createBakeV21CheckpointMeta(
  meta: Omit<BakeV21CheckpointMeta, 'dfsphWarmStartMode'> & { dfsphWarmStartMode?: BakeV21DfsphWarmStartMode },
): BakeV21CheckpointMeta {
  return {
    ...meta,
    dfsphWarmStartMode: meta.dfsphWarmStartMode ?? BAKE_V21_PRODUCT_DFSH_WARM_START_MODE,
  };
}

export interface BakeV21CheckpointMeta {
  frameIndex: number;
  totalSubsteps: number;
  /** f64 seconds; stored as JSON number (f64 round-trips
   *  exactly through JSON for all finite values). */
  simTimeSec: number;
  dtPrev: number;
  substepResidualTime: number;
  recipeHash: string;
  envFingerprint: string;
  dfsphWarmStartMode: BakeV21DfsphWarmStartMode;
  /** Resolved constitutive law recorded with the checkpoint
   *  (U5-1 stage 2, item 2-C): the registry constitutive id
   *  and formula version of the material whose state the
   *  mpm section carries, so stored state stays traceable
   *  to the exact law and formula version that produced
   *  it. Optional: checkpoints without MPM state — and
   *  every checkpoint written before this field existed —
   *  omit it, and readers must not require it. Writers
   *  stamp it from the resolved plan
   *  (mpmCheckpointConstitutiveRecord in lib/gpgpuMpm.ts). */
  mpmConstitutiveId?: string;
  mpmFormulaVersion?: string;
}

export interface BakeV21PrngState {
  algorithm: string;
  seed: number;
  counterHi: number;
  counterLo: number;
}

export interface BakeV21ParticleState {
  count: number;
  position: Float32Array;   // count * 3
  velocity: Float32Array;   // count * 3
  particleId: Uint32Array;  // count
  age: Float32Array;
  life: Float32Array;
  mass: Float32Array;
  volume: Float32Array;
  /** Extra active-module attributes, count-wide f32 each. */
  extra?: Record<string, Float32Array>;
}

export interface BakeV21SolverState {
  dfsph?: { kappa: Float32Array; kappaV: Float32Array };
  mpm?: { fp: Float32Array; cp: Float32Array; jp: Float32Array };
  flip?: {
    cp: Float32Array;
    gridU?: Float32Array; gridV?: Float32Array; gridW?: Float32Array;
  };
  xpbd?: {
    lambda: Float32Array;
    rigidQuat: Float32Array;  // rigidCount * 4
    rigidOmega: Float32Array; // rigidCount * 3
  };
}

export interface BakeV21Checkpoint {
  meta: BakeV21CheckpointMeta;
  prng: BakeV21PrngState;
  particles: BakeV21ParticleState;
  solvers: BakeV21SolverState;
}

const MAGIC = [0x4d, 0x53, 0x43, 0x4b]; // "MSCK"
const HEADER_BYTES = 16;
const DIR_ENTRY_BYTES = 32;
const align8 = (n: number): number => Math.ceil(n / 8) * 8;

interface Section { name: string; data: Uint8Array }

function f32Section(arrays: Float32Array[]): Uint8Array {
  const total = arrays.reduce((a, x) => a + x.byteLength, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const arr of arrays) {
    out.set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), o);
    o += arr.byteLength;
  }
  return out;
}

function readF32(data: Uint8Array, offset: number, length: number): Float32Array {
  const copy = new Uint8Array(length * 4);
  copy.set(data.subarray(offset, offset + length * 4));
  return new Float32Array(copy.buffer);
}

function buildCheckpointSections(ckpt: BakeV21Checkpoint): Section[] {
  const p = ckpt.particles;
  const sections: Section[] = [];
  sections.push({
    name: 'meta',
    data: new TextEncoder().encode(JSON.stringify(ckpt.meta)),
  });
  {
    const buf = new ArrayBuffer(12);
    const v = new DataView(buf);
    v.setUint32(0, ckpt.prng.seed >>> 0, true);
    v.setUint32(4, ckpt.prng.counterHi >>> 0, true);
    v.setUint32(8, ckpt.prng.counterLo >>> 0, true);
    const nameBytes = new TextEncoder().encode(ckpt.prng.algorithm);
    const data = new Uint8Array(4 + nameBytes.length + 12);
    new DataView(data.buffer).setUint32(0, nameBytes.length, true);
    data.set(nameBytes, 4);
    data.set(new Uint8Array(buf), 4 + nameBytes.length);
    sections.push({ name: 'prng', data });
  }
  {
    const extraNames = Object.keys(p.extra ?? {}).sort();
    const head = new TextEncoder().encode(JSON.stringify({ extraNames }));
    const parts = [p.position, p.velocity, p.age, p.life, p.mass, p.volume];
    const body = f32Section(parts);
    const idBytes = new Uint8Array(new Uint32Array(p.particleId).buffer);
    const extras = f32Section(extraNames.map((n) => (p.extra as Record<string, Float32Array>)[n]));
    const data = new Uint8Array(4 + head.length + idBytes.length + body.length + extras.length);
    new DataView(data.buffer).setUint32(0, head.length, true);
    data.set(head, 4);
    data.set(idBytes, 4 + head.length);
    data.set(body, 4 + head.length + idBytes.length);
    data.set(extras, 4 + head.length + idBytes.length + body.length);
    sections.push({ name: 'particles', data });
  }
  const s = ckpt.solvers;
  if (s.dfsph && ckpt.meta.dfsphWarmStartMode === 'stored') {
    sections.push({ name: 'dfsph', data: f32Section([s.dfsph.kappa, s.dfsph.kappaV]) });
  }
  if (s.mpm) sections.push({ name: 'mpm', data: f32Section([s.mpm.fp, s.mpm.cp, s.mpm.jp]) });
  if (s.flip) {
    const hasGrid = !!(s.flip.gridU && s.flip.gridV && s.flip.gridW);
    const head = new Uint8Array(4);
    new DataView(head.buffer).setUint32(0, hasGrid ? 1 : 0, true);
    const body = hasGrid
      ? f32Section([s.flip.cp, s.flip.gridU as Float32Array, s.flip.gridV as Float32Array, s.flip.gridW as Float32Array])
      : f32Section([s.flip.cp]);
    const data = new Uint8Array(4 + body.length);
    data.set(head, 0);
    data.set(body, 4);
    sections.push({ name: 'flip', data });
  }
  if (s.xpbd) {
    // Shape validation (MED-02): the prefix derives rigidCount
    // as rigidQuat.length / 4 — a length that is not a multiple
    // of 4 would silently truncate a component, and a mismatched
    // rigidOmega would desynchronise the section layout.
    if (s.xpbd.rigidQuat.length % 4 !== 0
      || s.xpbd.rigidOmega.length !== (s.xpbd.rigidQuat.length / 4) * 3) {
      throw new Error('xpbd の rigidQuat／rigidOmega の長さが不正です（quat は 4 の倍数、omega は剛体数×3 が必要です）。');
    }
    // 8-byte prefix (lambdaCount, rigidCount) so the reader
    // can split the three arrays back apart.
    const head = new Uint8Array(8);
    const hv = new DataView(head.buffer);
    hv.setUint32(0, s.xpbd.lambda.length, true);
    hv.setUint32(4, s.xpbd.rigidQuat.length / 4, true);
    const body = f32Section([s.xpbd.lambda, s.xpbd.rigidQuat, s.xpbd.rigidOmega]);
    const data = new Uint8Array(8 + body.length);
    data.set(head, 0);
    data.set(body, 8);
    sections.push({ name: 'xpbd', data });
  }

  return sections;
}

/** The serialized byte length of a checkpoint, computed
 *  from the section layout alone (MED-6): the bridge's
 *  reapply path used to serialize the whole checkpoint
 *  just to learn this number. Shares the serializer's
 *  section builder, so the two can never drift. */
export function bakeV21CheckpointSerializedLength(ckpt: BakeV21Checkpoint): number {
  const sections = buildCheckpointSections(ckpt);
  let offset = HEADER_BYTES + DIR_ENTRY_BYTES * sections.length;
  for (const sec of sections) offset = align8(offset) + sec.data.length;
  return offset;
}

export function serializeBakeV21Checkpoint(ckpt: BakeV21Checkpoint): Uint8Array {
  const sections = buildCheckpointSections(ckpt);
  const dirBytes = DIR_ENTRY_BYTES * sections.length;
  let offset = HEADER_BYTES + dirBytes;
  const placed = sections.map((sec) => {
    const at = align8(offset);
    offset = at + sec.data.length;
    return { ...sec, at };
  });
  const out = new Uint8Array(offset);
  const view = new DataView(out.buffer);
  out.set(MAGIC, 0);
  view.setUint16(4, 1, true);
  view.setUint32(8, sections.length, true);
  placed.forEach((sec, i) => {
    const dOff = HEADER_BYTES + i * DIR_ENTRY_BYTES;
    const name = new TextEncoder().encode(sec.name);
    out.set(name.subarray(0, 16), dOff);
    view.setBigUint64(dOff + 16, BigInt(sec.at), true);
    view.setUint32(dOff + 24, sec.data.length, true);
    view.setUint32(dOff + 28, crc32Bytes(sec.data), true);
    out.set(sec.data, sec.at);
  });
  view.setUint32(12, crc32Bytes(out.subarray(0, HEADER_BYTES + dirBytes)), true);
  return out;
}

export type BakeV21CheckpointReadResult =
  | { ok: true; checkpoint: BakeV21Checkpoint }
  | { ok: false; error: string; code?: string };

export function parseBakeV21Checkpoint(
  bytes: Uint8Array, particleCount: number,
): BakeV21CheckpointReadResult {
  const fail = (error: string, code?: string): BakeV21CheckpointReadResult => ({ ok: false, error, ...(code ? { code } : {}) });
  if (bytes.byteLength < HEADER_BYTES) return fail('チェックポイントがヘッダより短いです。');
  if (!MAGIC.every((b, i) => bytes[i] === b)) return fail('チェックポイントの magic が "MSCK" ではありません。');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(4, true) !== 1) return fail('チェックポイントの版が 1 ではありません。');
  const sectionCount = view.getUint32(8, true);
  const dirBytes = DIR_ENTRY_BYTES * sectionCount;
  // Directory bound (MED-5 / S2-#5): the header copy below
  // clamps silently, so without this check a crafted
  // sectionCount with a matching CRC walked the directory
  // reads past the end of the file (uncaught RangeError).
  if (bytes.byteLength < HEADER_BYTES + dirBytes) {
    return fail('チェックポイントがヘッダ＋ディレクトリより短いです。');
  }
  const headerCopy = new Uint8Array(bytes.subarray(0, HEADER_BYTES + dirBytes));
  new DataView(headerCopy.buffer).setUint32(12, 0, true);
  if (crc32Bytes(headerCopy) !== view.getUint32(12, true)) {
    return fail('チェックポイントのヘッダ CRC32 が一致しません。');
  }
  const sections = new Map<string, Uint8Array>();
  const ranges: { name: string; at: number; end: number }[] = [];
  for (let i = 0; i < sectionCount; i++) {
    const dOff = HEADER_BYTES + i * DIR_ENTRY_BYTES;
    const name = new TextDecoder().decode(bytes.subarray(dOff, dOff + 16)).replace(/\0+$/, '');
    const at = Number(view.getBigUint64(dOff + 16, true));
    const length = view.getUint32(dOff + 24, true);
    const crc = view.getUint32(dOff + 28, true);
    const data = bytes.subarray(at, at + length);
    if (data.length !== length) return fail(`セクション ${name} がファイル長を超えています。`);
    if (crc32Bytes(data) !== crc) return fail(`セクション ${name} の CRC32 が一致しません。`);
    // Structural validation (MED-02): a duplicate name used to
    // silently overwrite the earlier section (last wins), and
    // overlapping ranges let one section's bytes alias another's.
    if (sections.has(name)) return fail(`セクション ${name} が重複しています。`);
    if (at < HEADER_BYTES + dirBytes) return fail(`セクション ${name} がヘッダ領域と重なっています。`);
    sections.set(name, data);
    ranges.push({ name, at, end: at + length });
  }
  ranges.sort((a, b) => a.at - b.at);
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i].at < ranges[i - 1].end) {
      return fail(`セクション ${ranges[i].name} が ${ranges[i - 1].name} と重なっています。`);
    }
  }
  const metaRaw = sections.get('meta');
  if (!metaRaw) return fail('meta セクションがありません。');
  let meta: BakeV21CheckpointMeta;
  try {
    meta = JSON.parse(new TextDecoder().decode(metaRaw)) as BakeV21CheckpointMeta;
  } catch {
    return fail('meta セクションの JSON が不正です。');
  }
  // Meta null guard (MED-5): JSON "null" (or any non-object)
  // used to throw a TypeError on the mode read below,
  // breaking the { ok: false } contract.
  if (!meta || typeof meta !== 'object') {
    return fail('meta セクションがオブジェクトではありません。');
  }
  // Meta validation (MED-02): the mode selects the dfsph branch
  // below — an unrecognised value used to fall into the zeroed
  // branch silently — and the numeric fields flow unvalidated
  // into the live clock (setSimTimeSec) on restore.
  if (meta.dfsphWarmStartMode !== 'stored' && meta.dfsphWarmStartMode !== 'zeroed-at-boundary') {
    return fail(`dfsphWarmStartMode が不正です: ${String(meta.dfsphWarmStartMode)}`);
  }
  if (!Number.isInteger(meta.frameIndex) || meta.frameIndex < 0
    || !Number.isInteger(meta.totalSubsteps) || meta.totalSubsteps < 0
    || !Number.isFinite(meta.simTimeSec)
    || !Number.isFinite(meta.dtPrev)
    || !Number.isFinite(meta.substepResidualTime)) {
    return fail('meta の数値フィールドが不正です（frameIndex／totalSubsteps は 0 以上の整数、時刻系は有限数が必要です）。');
  }
  // The constitutive record (U5-1 stage 2, 2-C) is optional,
  // but when present both fields must be strings: a mistyped
  // stamp must not be read back as a law identity.
  if ((meta.mpmConstitutiveId !== undefined && typeof meta.mpmConstitutiveId !== 'string')
    || (meta.mpmFormulaVersion !== undefined && typeof meta.mpmFormulaVersion !== 'string')) {
    return fail('meta の mpmConstitutiveId／mpmFormulaVersion は文字列が必要です。');
  }

  const prngRaw = sections.get('prng');
  if (!prngRaw) return fail('prng セクションがありません。');
  if (prngRaw.length < 4) return fail('prng セクションが接頭辞より短いです。');
  const nameLen = new DataView(prngRaw.buffer, prngRaw.byteOffset).getUint32(0, true);
  if (prngRaw.length !== 4 + nameLen + 12) return fail('prng セクションの長さが不正です。');
  const algorithm = new TextDecoder().decode(prngRaw.subarray(4, 4 + nameLen));
  const pv = new DataView(prngRaw.buffer, prngRaw.byteOffset + 4 + nameLen);
  const prng: BakeV21PrngState = {
    algorithm,
    seed: pv.getUint32(0, true),
    counterHi: pv.getUint32(4, true),
    counterLo: pv.getUint32(8, true),
  };

  const partRaw = sections.get('particles');
  if (!partRaw) return fail('particles セクションがありません。');
  if (partRaw.length < 4) return fail('particles セクションが接頭辞より短いです。');
  const headLen = new DataView(partRaw.buffer, partRaw.byteOffset).getUint32(0, true);
  if (4 + headLen > partRaw.length) return fail('particles セクションのヘッダが不正です。');
  let extraNames: string[];
  try {
    const head = JSON.parse(
      new TextDecoder().decode(partRaw.subarray(4, 4 + headLen)),
    ) as { extraNames: string[] };
    if (!Array.isArray(head.extraNames) || !head.extraNames.every((n) => typeof n === 'string')) {
      return fail('particles セクションの extraNames が不正です。');
    }
    extraNames = head.extraNames;
  } catch {
    return fail('particles セクションのヘッダ JSON が不正です。');
  }
  // Exact-length check (MED-02): the section layout is a strict
  // function of the particle count, so a file written for a
  // different count can never satisfy it — this is what makes
  // the restore-side count verification structural instead of
  // a byte-exact round-trip.
  const expectedParticles = 4 + headLen + particleCount * 44 + extraNames.length * particleCount * 4;
  if (partRaw.length !== expectedParticles) {
    return fail(`particles セクションの長さが粒子数 ${particleCount} と一致しません。`, 'count-mismatch');
  }
  let o = 4 + headLen;
  const idCopy = new Uint8Array(particleCount * 4);
  idCopy.set(partRaw.subarray(o, o + particleCount * 4));
  const particleId = new Uint32Array(idCopy.buffer);
  o += particleCount * 4;
  const position = readF32(partRaw, o, particleCount * 3); o += particleCount * 12;
  const velocity = readF32(partRaw, o, particleCount * 3); o += particleCount * 12;
  const age = readF32(partRaw, o, particleCount); o += particleCount * 4;
  const life = readF32(partRaw, o, particleCount); o += particleCount * 4;
  const mass = readF32(partRaw, o, particleCount); o += particleCount * 4;
  const volume = readF32(partRaw, o, particleCount); o += particleCount * 4;
  const extra: Record<string, Float32Array> = {};
  for (const name of extraNames) {
    extra[name] = readF32(partRaw, o, particleCount);
    o += particleCount * 4;
  }
  const particles: BakeV21ParticleState = {
    count: particleCount, position, velocity, particleId, age, life, mass, volume,
    ...(extraNames.length > 0 ? { extra } : {}),
  };

  const solvers: BakeV21SolverState = {};
  if (meta.dfsphWarmStartMode === 'stored') {
    const raw = sections.get('dfsph');
    if (!raw) return fail('dfsphWarmStartMode が "stored" なのに dfsph セクションがありません。');
    if (raw.length !== particleCount * 8) {
      return fail(`dfsph セクションの長さが粒子数 ${particleCount} と一致しません。`, 'count-mismatch');
    }
    solvers.dfsph = {
      kappa: readF32(raw, 0, particleCount),
      kappaV: readF32(raw, particleCount * 4, particleCount),
    };
  } else {
    // Zeroed-at-boundary convention: warm start restores as
    // zeros, explicitly. A dfsph section present in this
    // mode is a format violation, not something to apply.
    if (sections.has('dfsph')) {
      return fail('dfsphWarmStartMode が "zeroed-at-boundary" なのに dfsph セクションが存在します。');
    }
    solvers.dfsph = {
      kappa: new Float32Array(particleCount),
      kappaV: new Float32Array(particleCount),
    };
  }
  const mpmRaw = sections.get('mpm');
  if (mpmRaw) {
    if (mpmRaw.length !== particleCount * 76) {
      return fail(`mpm セクションの長さが粒子数 ${particleCount} と一致しません。`, 'count-mismatch');
    }
    solvers.mpm = {
      fp: readF32(mpmRaw, 0, particleCount * 9),
      cp: readF32(mpmRaw, particleCount * 36, particleCount * 9),
      jp: readF32(mpmRaw, particleCount * 72, particleCount),
    };
  }
  const flipRaw = sections.get('flip');
  if (flipRaw) {
    // Flip guards (MED-5): the flag word and the cp block
    // used to be read before any length validation (an
    // uncaught RangeError under 4 bytes, silent zero-fill
    // under the cp length), and a flag other than 0/1 was
    // silently read as "no grid".
    if (flipRaw.length < 4) return fail('flip セクションが接頭辞より短いです。');
    const flipFlag = new DataView(flipRaw.buffer, flipRaw.byteOffset).getUint32(0, true);
    if (flipFlag !== 0 && flipFlag !== 1) return fail(`flip セクションの hasGrid が不正です: ${flipFlag}`);
    const hasGrid = flipFlag === 1;
    if (flipRaw.length < 4 + particleCount * 36) {
      return fail(`flip セクションの長さが粒子数 ${particleCount} と一致しません。`, 'count-mismatch');
    }
    const cp = readF32(flipRaw, 4, particleCount * 9);
    if (hasGrid) {
      const gridLen = (flipRaw.length - 4 - particleCount * 36) / 3;
      if (!Number.isInteger(gridLen) || gridLen < 0 || gridLen % 4 !== 0) return fail('flip グリッド節の長さが不正です。', 'count-mismatch');
      solvers.flip = {
        cp,
        gridU: readF32(flipRaw, 4 + particleCount * 36, gridLen / 4),
        gridV: readF32(flipRaw, 4 + particleCount * 36 + gridLen, gridLen / 4),
        gridW: readF32(flipRaw, 4 + particleCount * 36 + gridLen * 2, gridLen / 4),
      };
    } else {
      if (flipRaw.length !== 4 + particleCount * 36) {
        return fail(`flip セクションの長さが粒子数 ${particleCount} と一致しません。`, 'count-mismatch');
      }
      solvers.flip = { cp };
    }
  }
  const xpbdRaw = sections.get('xpbd');
  if (xpbdRaw) {
    // Layout: 8-byte prefix (lambdaCount, rigidCount), then
    // lambda, rigidQuat (R*4), rigidOmega (R*3) as f32.
    if (xpbdRaw.length < 8) return fail('xpbd セクションが接頭辞より短いです。');
    const xHead = new DataView(xpbdRaw.buffer, xpbdRaw.byteOffset);
    const lambdaCount = xHead.getUint32(0, true);
    const rigidCount = xHead.getUint32(4, true);
    // Exact-length check (MED-02): the prefix counts fully
    // determine the section length; a short section used to be
    // zero-filled silently by the f32 reads below.
    if (xpbdRaw.length !== 8 + (lambdaCount + rigidCount * 7) * 4) {
      return fail('xpbd セクションの長さが接頭辞の件数と一致しません。');
    }
    solvers.xpbd = {
      lambda: readF32(xpbdRaw, 8, lambdaCount),
      rigidQuat: readF32(xpbdRaw, 8 + lambdaCount * 4, rigidCount * 4),
      rigidOmega: readF32(xpbdRaw, 8 + lambdaCount * 4 + rigidCount * 16, rigidCount * 3),
    };
  }
  return { ok: true, checkpoint: { meta, prng, particles, solvers } };
}

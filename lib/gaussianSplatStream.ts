/**
 * Streamed SOG reader (plan (3) unit S5): the PlayCanvas
 * Streamed SOG format (version 1) — a `lod-meta.json` index
 * plus per-chunk unbundled SOG datasets (version 3 chunks,
 * decoded by lib/gaussianSplatSog.ts) arranged as a binary
 * spatial tree of leaves, each leaf holding one splat run
 * per LOD level. The format specification is PlayCanvas's
 * "The Streamed SOG Format"; this module follows it as
 * written (no product-specific manifest).
 *
 * Shape of the unit:
 * - parseStreamedSogIndex validates the index on its own
 *   (version, per-level counts, tree shape, run ranges,
 *   path safety, the declared-total safety line).
 * - decodeStreamedChunk decodes one chunk file set into
 *   converted channels (the same conversion the single-file
 *   SOG path applies), without the single-file cap: the
 *   streamed form's limits live in the session (below).
 * - selectStreamedLevels picks one level per leaf from the
 *   camera distance, on the same measure as the S4 LOD
 *   (radius x 12 x factor, doubling per level).
 * - buildStreamedDisplayChannels assembles the display set
 *   from what has arrived: environment first, then each
 *   leaf's run at its displayed level, with the display
 *   budget applied by demoting (then dropping) the farthest
 *   leaves. A chunk that failed to arrive only removes its
 *   own runs; the rest of the scene still displays.
 * - StreamedSplatSession drives fetching (environment and
 *   near chunks first), republishes the display set into
 *   the splat-columns store as chunks arrive, and follows
 *   camera-driven level changes. Fetching and image
 *   decoding are injected, so tests drive the whole session
 *   without a network or a WebP decoder.
 *
 * The cap discipline for the streamed form (judgment point
 * (2) of the plan, implemented in the proposed form): the
 * single-file reject cap is unchanged for file reads. Here,
 * the retained total is bounded by a declared-total safety
 * line at index time (STREAMED_RETAINED_HARD_CAP), and the
 * simultaneously drawn count is bounded by the display
 * budget (the gpgpuSplatStreamBudget key, defaulting to the
 * single-file cap).
 */
import {
  decodeSogPixels,
  parseSogMeta,
  type SogImagePixels,
} from './gaussianSplatSog';
import {
  buildIngestedSplatColumns,
  decodeSogImageDefault,
  SPLAT_INGEST_MAX_SPLATS,
  type IngestChannels,
  type SogImageDecoder,
  type SogImageRole,
} from './gaussianSplatIngest';
import { SH_DEGREE_0_BASIS } from './gaussianSplattingExport';
import { setSplatColumns } from './gpgpuSplatColumns';

/** Declared-total safety line for a streamed dataset: an
 *  index declaring more gaussians than this (summed over
 *  all LOD levels, environment excluded) is rejected whole
 *  at index time, before anything is fetched.
 *  Derivation (fixed in the unit's design sheet): retained
 *  channels cost 60 bytes per splat, or 96 with degree-1
 *  SH. A 512 MiB retained-memory ceiling therefore admits
 *  floor(512 MiB / 96) ≈ 5.59M splats; the cap is set at
 *  5 x the single-file cap = 5,242,880 (480 MiB worst
 *  case, 300 MiB without SH). Under the standard chained
 *  50% decimation the level totals form a geometric series
 *  summing to about twice the finest level, so the cap
 *  admits a finest level of roughly 2.5x the single-file
 *  cap — the headroom streaming exists for — while the
 *  declared total itself is what is bounded, so any level
 *  structure is covered. */
export const STREAMED_RETAINED_HARD_CAP = SPLAT_INGEST_MAX_SPLATS * 5;

/** The level-selection measure, shared with the S4 LOD:
 *  a leaf goes one level coarser each time the camera
 *  distance passes radius x this factor (x the distance
 *  factor), doubling per level. */
export const STREAMED_LOD_DISTANCE_FACTOR = 12;

const REC709 = [0.2126, 0.7152, 0.0722] as const;
const MAX_TREE_DEPTH = 64;
const MAX_LEAVES = 100_000;

/* ---------------- index ---------------- */

export interface StreamedSogRun {
  file: number;
  offset: number;
  count: number;
}

export interface StreamedSogLeaf {
  boundMin: [number, number, number];
  boundMax: [number, number, number];
  center: [number, number, number];
  radius: number;
  /** Per LOD level (index = level); null where the leaf
   *  holds no splats at that level. */
  runs: (StreamedSogRun | null)[];
}

export interface StreamedSogIndex {
  version: number;
  /** Total gaussians across all LOD levels (environment
   *  excluded) — the declared sum of `counts`. */
  totalCount: number;
  counts: number[];
  lodLevels: number;
  /** Relative path of the environment SOG's meta.json. */
  environment: string | null;
  filenames: string[];
  leaves: StreamedSogLeaf[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonNegativeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function asBoundVec(v: unknown): [number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  if (!v.every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
  return [v[0], v[1], v[2]];
}

/** A relative path that cannot escape the dataset
 *  directory: no leading slash, no backslashes, no `..`
 *  segment. */
function isSafeRelativePath(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0) return false;
  if (v.startsWith('/') || v.includes('\\')) return false;
  return v.split('/').every((seg) => seg !== '..' && seg !== '');
}

/**
 * Parse and validate a lod-meta.json text into a streamed
 * index, or null. Structural rules follow the format
 * specification: version 1 (a missing version is the
 * pre-release form and is accepted; a greater version is
 * rejected), counts matching lodLevels and summing to the
 * declared total, a binary tree whose nodes are interior
 * (exactly two children) or leaves (level runs) — never
 * both — and per-level run sums equal to the declared
 * per-level counts. Unknown fields are ignored, as the
 * specification directs.
 */
export function parseStreamedSogIndex(text: string): StreamedSogIndex | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;

  let version = 1;
  if (raw.version !== undefined) {
    if (!Number.isInteger(raw.version) || (raw.version as number) < 1) return null;
    version = raw.version as number;
    if (version > 1) return null;
  }

  const lodLevels = raw.lodLevels;
  if (!Number.isInteger(lodLevels) || (lodLevels as number) < 1 || (lodLevels as number) > 16) return null;
  const levels = lodLevels as number;

  if (!Array.isArray(raw.counts) || raw.counts.length !== levels || !raw.counts.every(isNonNegativeInt)) {
    return null;
  }
  const counts = raw.counts as number[];
  const totalCount = counts.reduce((a, b) => a + b, 0);
  if (raw.count !== undefined && raw.count !== totalCount) return null;
  if (totalCount <= 0 || totalCount > STREAMED_RETAINED_HARD_CAP) return null;

  if (!Array.isArray(raw.filenames) || raw.filenames.length === 0 || !raw.filenames.every(isSafeRelativePath)) {
    return null;
  }
  const filenames = raw.filenames as string[];

  let environment: string | null = null;
  if (raw.environment !== undefined && raw.environment !== null) {
    if (!isSafeRelativePath(raw.environment)) return null;
    environment = raw.environment;
  }

  const leaves: StreamedSogLeaf[] = [];
  const runSums = new Array<number>(levels).fill(0);
  const visit = (node: unknown, depth: number): boolean => {
    if (depth > MAX_TREE_DEPTH || !isRecord(node)) return false;
    if (!isRecord(node.bound)) return false;
    const min = asBoundVec(node.bound.min);
    const max = asBoundVec(node.bound.max);
    if (!min || !max) return false;
    for (let a = 0; a < 3; a++) if (min[a] > max[a]) return false;
    const hasChildren = node.children !== undefined;
    const hasLods = node.lods !== undefined;
    if (hasChildren === hasLods) return false;
    if (hasChildren) {
      if (!Array.isArray(node.children) || node.children.length !== 2) return false;
      return visit(node.children[0], depth + 1) && visit(node.children[1], depth + 1);
    }
    if (!isRecord(node.lods)) return false;
    const runs: (StreamedSogRun | null)[] = new Array<StreamedSogRun | null>(levels).fill(null);
    let held = 0;
    for (const key of Object.keys(node.lods)) {
      if (!/^\d+$/.test(key)) return false;
      const level = Number(key);
      if (level >= levels) return false;
      const run = node.lods[key];
      if (!isRecord(run)) return false;
      if (!isNonNegativeInt(run.file) || (run.file as number) >= filenames.length) return false;
      if (!isNonNegativeInt(run.offset) || !isNonNegativeInt(run.count)) return false;
      if (run.count === 0) continue;
      runs[level] = { file: run.file as number, offset: run.offset as number, count: run.count as number };
      runSums[level] += run.count as number;
      held++;
    }
    if (held === 0) return false;
    if (leaves.length >= MAX_LEAVES) return false;
    const center: [number, number, number] = [
      (min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2,
    ];
    const radius = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2;
    leaves.push({ boundMin: min, boundMax: max, center, radius, runs });
    return true;
  };
  if (!visit(raw.tree, 0)) return null;
  if (leaves.length === 0) return null;
  for (let l = 0; l < levels; l++) {
    if (runSums[l] !== counts[l]) return null;
  }
  return { version, totalCount, counts, lodLevels: levels, environment, filenames, leaves };
}

/** Why an index text failed to parse: 'retained-cap' when
 *  the declared total alone exceeds the safety line (the
 *  caller surfaces this distinctly — a cap stop must never
 *  look like a corrupt file), 'invalid' for any other
 *  malformed index, or null when the text parses. */
export function parseStreamedSogIndexFailure(text: string): 'retained-cap' | 'invalid' | null {
  if (parseStreamedSogIndex(text)) return null;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const counts = Array.isArray(raw?.counts) ? raw.counts : null;
    const total = counts && counts.every((c) => typeof c === 'number')
      ? counts.reduce((a: number, b: number) => a + b, 0)
      : (typeof raw?.count === 'number' ? raw.count : null);
    if (total !== null && total > STREAMED_RETAINED_HARD_CAP) return 'retained-cap';
  } catch {
    /* not JSON at all: invalid */
  }
  return 'invalid';
}

/** Resolve a dataset-relative path against the index URL. */
export function resolveStreamedUrl(base: string, rel: string): string {
  try {
    return new URL(rel, base).href;
  } catch {
    const cut = base.lastIndexOf('/');
    return (cut >= 0 ? base.slice(0, cut + 1) : '') + rel;
  }
}

/* ---------------- level selection ---------------- */

function nearestHeldLevel(leaf: StreamedSogLeaf, want: number): number {
  if (leaf.runs[want]) return want;
  for (let l = want + 1; l < leaf.runs.length; l++) if (leaf.runs[l]) return l;
  for (let l = want - 1; l >= 0; l--) if (leaf.runs[l]) return l;
  return want;
}

/**
 * The desired level per leaf for a camera position: one
 * step coarser each time the distance passes the leaf's
 * radius x STREAMED_LOD_DISTANCE_FACTOR x distanceFactor
 * threshold (doubling per step), resolved to a level the
 * leaf actually holds (nearest coarser first).
 */
export function selectStreamedLevels(
  index: StreamedSogIndex,
  camera: [number, number, number],
  distanceFactor = 1,
): Uint8Array {
  const out = new Uint8Array(index.leaves.length);
  const factor = Number.isFinite(distanceFactor) && distanceFactor > 0 ? distanceFactor : 1;
  for (let i = 0; i < index.leaves.length; i++) {
    const leaf = index.leaves[i];
    const d = Math.hypot(
      camera[0] - leaf.center[0], camera[1] - leaf.center[1], camera[2] - leaf.center[2],
    );
    let level = 0;
    let threshold = leaf.radius * STREAMED_LOD_DISTANCE_FACTOR * factor;
    while (level < index.lodLevels - 1 && d > threshold) {
      level++;
      threshold *= 2;
    }
    out[i] = nearestHeldLevel(leaf, level);
  }
  return out;
}

export function streamedLevelsSignature(levels: Uint8Array): string {
  return levels.join(',');
}

/* ---------------- chunk decode ---------------- */

/** One chunk's splats in converted (ingest) channel form. */
export interface StreamedChunkChannels {
  count: number;
  positions: Float32Array;
  scales: Float32Array;
  rotations: Float32Array;
  opacities: Float32Array;
  colors: Float32Array;
  shY: Float32Array;
  sh1: Float32Array | null;
  shRest: Float32Array | null;
}

/**
 * Decode one chunk file set (its meta.json text plus a
 * reader for its texture files, names as the chunk's own
 * meta.json gives them) into converted channels, or null.
 * Unlike the single-file SOG path there is no per-chunk
 * count cap here: the streamed form's limits are the
 * index's declared-total line and the display budget.
 * A chunk whose SOG version is not 3 fails here (the S2
 * decoder's range) and is treated by the session as a
 * chunk that never arrives.
 */
export async function decodeStreamedChunk(
  metaText: string,
  readFile: (name: string) => Promise<Uint8Array | null>,
  decodeImage: SogImageDecoder = decodeSogImageDefault,
): Promise<StreamedChunkChannels | null> {
  const meta = parseSogMeta(metaText);
  if (!meta) return null;
  const names = [
    meta.meansFiles[0], meta.meansFiles[1], meta.scalesFile,
    meta.quatsFile, meta.sh0File,
    ...(meta.shN ? [meta.shN.centroidsFile, meta.shN.labelsFile] : []),
  ];
  // Decoder roles: the sh0 image and the shN codebook /
  // palette images carry indices in their RGB channels;
  // the rest carry continuous values. Index wins on a
  // name collision.
  const roles = new Map<string, SogImageRole>();
  for (const name of [meta.meansFiles[0], meta.meansFiles[1], meta.scalesFile, meta.quatsFile]) {
    roles.set(name, 'value');
  }
  roles.set(meta.sh0File, 'index');
  if (meta.shN) {
    roles.set(meta.shN.centroidsFile, 'index');
    roles.set(meta.shN.labelsFile, 'index');
  }
  const images = new Map<string, SogImagePixels>();
  for (const name of new Set(names)) {
    const bytes = await readFile(name);
    if (!bytes) return null;
    const pixels = await decodeImage(bytes, roles.get(name));
    if (!pixels) return null;
    images.set(name, pixels);
  }
  const decoded = decodeSogPixels(meta, images);
  if (!decoded) return null;
  const count = decoded.count;
  const colors = new Float32Array(count * 3);
  const shY = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const fdc0 = decoded.colorCoefs[i * 3];
    const fdc1 = decoded.colorCoefs[i * 3 + 1];
    const fdc2 = decoded.colorCoefs[i * 3 + 2];
    colors[i * 3] = fdc0 * SH_DEGREE_0_BASIS + 0.5;
    colors[i * 3 + 1] = fdc1 * SH_DEGREE_0_BASIS + 0.5;
    colors[i * 3 + 2] = fdc2 * SH_DEGREE_0_BASIS + 0.5;
    shY[i] = REC709[0] * fdc0 + REC709[1] * fdc1 + REC709[2] * fdc2;
  }
  return {
    count,
    positions: decoded.positions,
    scales: decoded.scales,
    rotations: decoded.rotations,
    opacities: decoded.opacities,
    colors,
    shY,
    sh1: decoded.sh1,
    shRest: decoded.shRest,
  };
}

/* ---------------- display assembly ---------------- */

const STRIDES = { positions: 3, scales: 3, rotations: 4, opacities: 1, colors: 3, shY: 1, sh1: 9 } as const;

function appendRun(
  dst: StreamedChunkChannels,
  dstOffset: number,
  src: StreamedChunkChannels,
  offset: number,
  count: number,
  keepSh1: boolean,
  keepShRest: boolean,
): void {
  for (const key of Object.keys(STRIDES) as (keyof typeof STRIDES)[]) {
    if (key === 'sh1') continue;
    const stride = STRIDES[key];
    (dst[key] as Float32Array).set(
      (src[key] as Float32Array).subarray(offset * stride, (offset + count) * stride),
      dstOffset * stride,
    );
  }
  if (keepSh1 && dst.sh1 && src.sh1) {
    dst.sh1.set(src.sh1.subarray(offset * 9, (offset + count) * 9), dstOffset * 9);
  }
  if (keepShRest && dst.shRest && src.shRest) {
    const per = dst.shRest.length / dst.count;
    dst.shRest.set(src.shRest.subarray(offset * per, (offset + count) * per), dstOffset * per);
  }
}

export interface StreamedDisplay {
  channels: IngestChannels;
  count: number;
  /** The level each leaf is displayed at (-1 = not
   *  displayed: nothing arrived for it, or the budget
   *  dropped it). */
  levelsUsed: Int16Array;
  /** True when the display budget forced any demotion or
   *  drop — the session surfaces this as a diagnostic, so
   *  a budget stop is never silent. */
  budgetConstrained: boolean;
}

/**
 * Assemble the display set from the arrived chunks.
 * `chunks` is per filenames index (null = not arrived or
 * failed); `environment` is the environment chunk's
 * channels or null. Each leaf shows its desired level when
 * that chunk has arrived, otherwise its coarsest arrived
 * held level, otherwise nothing. While the total exceeds
 * `budget`, the farthest displayed leaf that can still go
 * coarser (to an arrived held level) is demoted one step;
 * when no leaf can demote, the farthest displayed leaf is
 *  dropped (it stays retained, just undrawn). Degree-1 SH
 * is kept only when every contributing chunk carries it
 * (the ingest concatenation rule); bands 2/3 follow the
 * same rule and additionally require one per-splat length
 * across the contributors (one degree per set).
 * Environment splats are
 * always drawn and count against the budget last (they are
 * never demoted or dropped; if the environment alone
 * exceeded the budget it is still shown).
 */
export function buildStreamedDisplayChannels(
  index: StreamedSogIndex,
  desired: Uint8Array,
  chunks: readonly (StreamedChunkChannels | null)[],
  environment: StreamedChunkChannels | null,
  budget: number,
  camera: [number, number, number],
): StreamedDisplay | null {
  const leafCount = index.leaves.length;
  const levelsUsed = new Int16Array(leafCount).fill(-1);
  const cap = Number.isFinite(budget) && budget > 0 ? Math.floor(budget) : SPLAT_INGEST_MAX_SPLATS;

  const arrivedLevel = (leaf: StreamedSogLeaf, level: number): boolean => {
    const run = leaf.runs[level];
    return !!run && !!chunks[run.file];
  };
  // Initial display level per leaf: desired if arrived,
  // else the coarsest arrived held level.
  for (let i = 0; i < leafCount; i++) {
    const leaf = index.leaves[i];
    if (arrivedLevel(leaf, desired[i])) {
      levelsUsed[i] = desired[i];
    } else {
      for (let l = index.lodLevels - 1; l >= 0; l--) {
        if (leaf.runs[l] && arrivedLevel(leaf, l)) {
          levelsUsed[i] = l;
          break;
        }
      }
    }
  }
  const leafTotal = (): number => {
    let total = 0;
    for (let i = 0; i < leafCount; i++) {
      const l = levelsUsed[i];
      if (l >= 0) total += index.leaves[i].runs[l]!.count;
    }
    return total;
  };
  // The environment counts against the budget too (it is
  // part of the display); it is simply never demoted or
  // dropped, so the leaves share what remains of the cap.
  const leafCap = Math.max(0, cap - (environment ? environment.count : 0));
  const distanceOf = (i: number): number => {
    const c = index.leaves[i].center;
    return Math.hypot(camera[0] - c[0], camera[1] - c[1], camera[2] - c[2]);
  };

  let total = leafTotal();
  let budgetConstrained = false;
  while (total > leafCap) {
    budgetConstrained = true;
    // Farthest displayed leaf that can demote to an
    // arrived coarser held level.
    let pick = -1;
    let pickDist = -1;
    for (let i = 0; i < leafCount; i++) {
      const l = levelsUsed[i];
      if (l < 0) continue;
      let canDemote = false;
      for (let nl = l + 1; nl < index.lodLevels; nl++) {
        if (index.leaves[i].runs[nl] && arrivedLevel(index.leaves[i], nl)) {
          canDemote = true;
          break;
        }
      }
      if (canDemote && distanceOf(i) > pickDist) {
        pick = i;
        pickDist = distanceOf(i);
      }
    }
    if (pick >= 0) {
      const leaf = index.leaves[pick];
      for (let nl = levelsUsed[pick] + 1; nl < index.lodLevels; nl++) {
        if (leaf.runs[nl] && arrivedLevel(leaf, nl)) {
          total -= leaf.runs[levelsUsed[pick]]!.count - leaf.runs[nl]!.count;
          levelsUsed[pick] = nl;
          break;
        }
      }
      continue;
    }
    // Nothing can demote: drop the farthest displayed leaf.
    let drop = -1;
    let dropDist = -1;
    for (let i = 0; i < leafCount; i++) {
      if (levelsUsed[i] >= 0 && distanceOf(i) > dropDist) {
        drop = i;
        dropDist = distanceOf(i);
      }
    }
    if (drop < 0) break;
    total -= index.leaves[drop].runs[levelsUsed[drop]]!.count;
    levelsUsed[drop] = -1;
  }

  const envCount = environment ? environment.count : 0;
  const count = envCount + total;
  if (count <= 0) return null;

  // Degree-1 SH survives only if every contributor has it.
  let keepSh1 = true;
  if (environment && !environment.sh1) keepSh1 = false;
  for (let i = 0; i < leafCount && keepSh1; i++) {
    const l = levelsUsed[i];
    if (l < 0) continue;
    if (!chunks[index.leaves[i].runs[l]!.file]!.sh1) keepSh1 = false;
  }

  // Bands 2/3 survive under the same rule, plus one
  // per-splat length across the contributors.
  let keepShRest = true;
  let restPer = -1;
  const considerRest = (ch: StreamedChunkChannels): void => {
    if (!ch.shRest) {
      keepShRest = false;
      return;
    }
    const per = ch.shRest.length / ch.count;
    if (restPer < 0) restPer = per;
    else if (per !== restPer) keepShRest = false;
  };
  if (environment) considerRest(environment);
  for (let i = 0; i < leafCount; i++) {
    const l = levelsUsed[i];
    if (l < 0) continue;
    considerRest(chunks[index.leaves[i].runs[l]!.file]!);
  }
  if (restPer < 0) keepShRest = false;

  const out: StreamedChunkChannels = {
    count,
    positions: new Float32Array(count * 3),
    scales: new Float32Array(count * 3),
    rotations: new Float32Array(count * 4),
    opacities: new Float32Array(count),
    colors: new Float32Array(count * 3),
    shY: new Float32Array(count),
    sh1: keepSh1 ? new Float32Array(count * 9) : null,
    shRest: keepShRest ? new Float32Array(count * restPer) : null,
  };
  let cursor = 0;
  if (environment) {
    appendRun(out, cursor, environment, 0, environment.count, keepSh1, keepShRest);
    cursor += environment.count;
  }
  for (let i = 0; i < leafCount; i++) {
    const l = levelsUsed[i];
    if (l < 0) continue;
    const run = index.leaves[i].runs[l]!;
    appendRun(out, cursor, chunks[run.file]!, run.offset, run.count, keepSh1, keepShRest);
    cursor += run.count;
  }
  return {
    channels: {
      positions: out.positions,
      scales: out.scales,
      rotations: out.rotations,
      opacities: out.opacities,
      colors: out.colors,
      shY: out.shY,
      sh1: out.sh1,
      shRest: out.shRest,
    },
    count,
    levelsUsed,
    budgetConstrained,
  };
}

/* ---------------- session ---------------- */

export interface StreamedSplatFetcher {
  fetchText: (url: string) => Promise<string | null>;
  fetchBytes: (url: string) => Promise<Uint8Array | null>;
  decodeImage: SogImageDecoder;
}

export const defaultStreamedFetcher: StreamedSplatFetcher = {
  fetchText: async (url) => {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      return await res.text();
    } catch {
      return null;
    }
  },
  fetchBytes: async (url) => {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      return new Uint8Array(await res.arrayBuffer());
    } catch {
      return null;
    }
  },
  decodeImage: decodeSogImageDefault,
};

export interface StreamedSplatSessionOptions {
  /** URL of the dataset's lod-meta.json. */
  url: string;
  /** Simultaneous-display budget (the key's value). */
  budget: number;
  fetcher?: StreamedSplatFetcher;
  /** Notified after each published display rebuild. */
  onPublish?: (count: number) => void;
  /** Notified once if the index itself cannot be read:
   *  'retained-cap' when the dataset's declared total
   *  exceeds the retained safety line (a cap stop, not a
   *  corrupt file), 'unreadable' otherwise. */
  onError?: (reason: 'unreadable' | 'retained-cap') => void;
}

export class StreamedSplatSession {
  readonly url: string;
  private readonly budget: number;
  private readonly fetcher: StreamedSplatFetcher;
  private readonly onPublish?: (count: number) => void;
  private readonly onError?: (reason: 'unreadable' | 'retained-cap') => void;
  private index: StreamedSogIndex | null = null;
  /** Largest run end (offset + count) per chunk file,
   *  from the index; chunk metas are checked against it. */
  private runEndByFile = new Map<number, number>();
  private chunks = new Map<number, StreamedChunkChannels | null>();
  private environment: StreamedChunkChannels | null = null;
  private environmentSettled = false;
  private inflight = new Set<string>();
  private camera: [number, number, number] = [0, 0, 0];
  private levels: Uint8Array | null = null;
  private publishedSignature = '';
  disposed = false;

  constructor(options: StreamedSplatSessionOptions) {
    this.url = options.url;
    this.budget = options.budget;
    this.fetcher = options.fetcher ?? defaultStreamedFetcher;
    this.onPublish = options.onPublish;
    this.onError = options.onError;
  }

  /** Fetch the index, then the environment and the chunks
   *  the initial selection needs (near first). Resolves
   *  when the index is read (or has failed); chunk arrivals
   *  continue in the background and republish as they land. */
  async load(): Promise<boolean> {
    const text = await this.fetcher.fetchText(this.url);
    if (this.disposed) return false;
    const index = text ? parseStreamedSogIndex(text) : null;
    if (!index) {
      if (text && parseStreamedSogIndexFailure(text) === 'retained-cap') {
        console.warn(
          `[gaussianSplatStream] dataset at ${this.url} exceeds the retained-total`
          + ` safety line (${STREAMED_RETAINED_HARD_CAP} gaussians); nothing was fetched.`,
        );
        this.onError?.('retained-cap');
      } else {
        this.onError?.('unreadable');
      }
      return false;
    }
    this.index = index;
    for (const leaf of index.leaves) {
      for (const run of leaf.runs) {
        if (!run) continue;
        const end = run.offset + run.count;
        if (end > (this.runEndByFile.get(run.file) ?? 0)) this.runEndByFile.set(run.file, end);
      }
    }
    this.levels = selectStreamedLevels(index, this.camera, 1);
    if (index.environment) {
      void this.loadEnvironment(index.environment);
    } else {
      this.environmentSettled = true;
    }
    this.ensureChunks();
    this.publish();
    return true;
  }

  /** Follow a camera move: reselect levels, fetch newly
   *  needed chunks, and republish from what is retained. */
  updateCamera(camera: [number, number, number]): void {
    if (this.disposed || !this.index || !this.levels) return;
    this.camera = camera;
    const next = selectStreamedLevels(this.index, camera, 1);
    if (streamedLevelsSignature(next) === streamedLevelsSignature(this.levels)) return;
    this.levels = next;
    this.ensureChunks();
    this.publish();
  }

  dispose(): void {
    this.disposed = true;
  }

  private chunkUrl(file: number): string {
    return resolveStreamedUrl(this.url, this.index!.filenames[file]);
  }

  private async loadEnvironment(rel: string): Promise<void> {
    const metaUrl = resolveStreamedUrl(this.url, rel);
    const channels = await this.fetchChunk(metaUrl, -1);
    if (this.disposed) return;
    this.environment = channels;
    this.environmentSettled = true;
    this.publish();
  }

  private async fetchChunk(metaUrl: string, file: number): Promise<StreamedChunkChannels | null> {
    const metaText = await this.fetcher.fetchText(metaUrl);
    if (!metaText) return null;
    // Run ranges must fit the chunk's own declared count
    // (the index alone cannot prove this).
    const meta = parseSogMeta(metaText);
    if (!meta) return null;
    const runEnd = file >= 0 ? this.runEndByFile.get(file) : undefined;
    if (runEnd !== undefined && runEnd > meta.count) return null;
    return decodeStreamedChunk(
      metaText,
      (name) => this.fetcher.fetchBytes(resolveStreamedUrl(metaUrl, name)),
      this.fetcher.decodeImage,
    );
  }

  /** Start fetches for every chunk the current selection
   *  references (plus fallback levels' chunks, coarse
   *  first per leaf), nearest leaves first. */
  private ensureChunks(): void {
    if (!this.index || !this.levels) return;
    const wanted = new Map<number, number>(); // file -> nearest distance
    for (let i = 0; i < this.index.leaves.length; i++) {
      const leaf = this.index.leaves[i];
      const d = Math.hypot(
        this.camera[0] - leaf.center[0], this.camera[1] - leaf.center[1], this.camera[2] - leaf.center[2],
      );
      for (const run of leaf.runs) {
        if (!run) continue;
        const prev = wanted.get(run.file);
        if (prev === undefined || d < prev) wanted.set(run.file, d);
      }
    }
    const ordered = [...wanted.entries()].sort((a, b) => a[1] - b[1]);
    for (const [file] of ordered) {
      if (this.chunks.has(file) || this.inflight.has(`f${file}`)) continue;
      this.inflight.add(`f${file}`);
      void this.fetchChunk(this.chunkUrl(file), file).then((channels) => {
        this.inflight.delete(`f${file}`);
        if (this.disposed) return;
        this.chunks.set(file, channels);
        this.publish();
      });
    }
  }

  private publish(): void {
    if (this.disposed || !this.index || !this.levels) return;
    const chunkArr: (StreamedChunkChannels | null)[] = this.index.filenames.map(
      (_, i) => this.chunks.get(i) ?? null,
    );
    const signature = [
      streamedLevelsSignature(this.levels),
      chunkArr.map((c) => (c ? '1' : '0')).join(''),
      this.environmentSettled ? (this.environment ? 'e1' : 'e0') : 'e?',
      String(this.budget),
    ].join('|');
    if (signature === this.publishedSignature) return;
    const display = buildStreamedDisplayChannels(
      this.index, this.levels, chunkArr, this.environmentSettled ? this.environment : null,
      this.budget, this.camera,
    );
    if (!display) return;
    const columns = buildIngestedSplatColumns(display.channels, 0);
    if (!columns) return;
    this.publishedSignature = signature;
    if (display.budgetConstrained) {
      console.warn(
        `[gaussianSplatStream] display budget (${this.budget}) constrained the`
        + ` streamed set at ${this.url}: showing ${display.count} points,`
        + ' far leaves demoted or held back.',
      );
    }
    setSplatColumns(columns);
    this.onPublish?.(columns.count);
  }
}

/* ---------------- active session ---------------- */

let activeStreamedSession: StreamedSplatSession | null = null;

/** Start a streamed session, replacing any previous one
 *  (a new load — file or URL — always ends the old one). */
export function startStreamedSplatSession(options: StreamedSplatSessionOptions): StreamedSplatSession {
  destroyStreamedSplatSession();
  const session = new StreamedSplatSession(options);
  activeStreamedSession = session;
  return session;
}

export function destroyStreamedSplatSession(): void {
  if (activeStreamedSession) {
    activeStreamedSession.dispose();
    activeStreamedSession = null;
  }
}

export function streamedSplatSessionActive(): boolean {
  return activeStreamedSession !== null;
}

/** Per-frame camera follow for the active session. */
export function updateStreamedSplatSessionCamera(camera: [number, number, number]): void {
  activeStreamedSession?.updateCamera(camera);
}

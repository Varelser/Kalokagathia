/**
 * SDF expression collider (Forma phase 1, unit SDF-EXPR): the
 * authored SDF expression (lib/gpgpuSdfExpression.ts) baked into
 * the mesh SDF's grid contract (lib/meshSdfCollider.ts), so the
 * sim passes consume an expression exactly like an imported
 * mesh — same texture, same uniforms, same world placement (the
 * morph placement: origin-centred cube, meshSdfWorldScale).
 *
 * The bake session mirrors createMeshSdfBake (z-slab steps,
 * result / failure / progress), with the field evaluated
 * analytically instead of measured against triangles: the grid
 * is normalised by the expression's bounding sphere (authoring
 * point P = C + R * p, stored value = distance / R), the exact
 * analogue of the mesh bake's vertex normalisation.
 *
 * Session advancement contract (redesigned for this collider
 * only, ruling §10-6 of 2026-12-06): the mesh pump advances a
 * fixed 3 slabs per macrotask, which puts a floor of ~22
 * macrotasks (~120 ms measured) under a 64^3 bake no matter how
 * cheap the field is. The expression pump instead advances
 * slabs until the bake completes or the macrotask's time
 * budget (SDF_EXPR_PUMP_BUDGET_MS, ~half a 60 fps frame) is
 * spent, always advancing at least one slab — a default
 * resolution bake of a light-to-moderate expression lands
 * within a frame or two. The mesh SDF pump is NOT touched: its
 * behaviour is byte-for-byte the legacy contract.
 */

import type { ParticleConfig } from '../types';
import {
  MESH_SDF_DEFAULT_RESOLUTION,
  MESH_SDF_MARGIN_VOXELS,
  MESH_SDF_RESOLUTIONS,
  makeMeshSdfTexture,
  type MeshSdfBakeFailure,
  type MeshSdfColliderData,
  type MeshSdfFormat,
  type MeshSdfGrid,
} from './meshSdfCollider';
import {
  evaluateSdfExpression,
  parseSdfExpression,
  sdfExpressionBounds,
  sdfExpressionNodeCount,
  type SdfExpressionTree,
  type SdfParseResult,
} from './gpgpuSdfExpression';

/** Per-macrotask time budget of the expression bake pump. */
export const SDF_EXPR_PUMP_BUDGET_MS = 8;

/** Sanitise the config value into a supported bake resolution
 *  (the meshSdfResolution rule, for the expression key). */
export function sdfExprResolution(config: ParticleConfig): number {
  const n = Math.round(config.gpgpuSdfExprResolution ?? MESH_SDF_DEFAULT_RESOLUTION);
  return (MESH_SDF_RESOLUTIONS as number[]).includes(n) ? n : MESH_SDF_DEFAULT_RESOLUTION;
}

/** The collider can only exist while the key is on and a source
 *  text is present; the bake itself may still be pending. */
export function isSdfExpressionRequested(config: ParticleConfig): boolean {
  return !!config.gpgpuSdfExprEnabled && !!(config.gpgpuSdfExprSource || '').trim();
}

// ---------------------------------------------------------------------------
// Bake session

export interface SdfExpressionBakeSession {
  /** Advance one z-slab. Returns true when the bake is complete. */
  step(): boolean;
  /** 0..1 across slabs. */
  readonly progress: number;
  readonly result: MeshSdfGrid | null;
  readonly failure: MeshSdfBakeFailure | null;
  readonly nodeCount: number;
}

export function createSdfExpressionBake(
  tree: SdfExpressionTree,
  resolution: number,
): SdfExpressionBakeSession {
  const nodeCount = sdfExpressionNodeCount(tree);
  const n = (MESH_SDF_RESOLUTIONS as number[]).includes(resolution)
    ? resolution
    : MESH_SDF_DEFAULT_RESOLUTION;
  const bounds = sdfExpressionBounds(tree);
  const R = bounds.radius;
  if (!(R > 0) || !Number.isFinite(R)) {
    return {
      step: () => true,
      progress: 1,
      result: null,
      failure: 'no-geometry',
      nodeCount,
    };
  }
  const m = MESH_SDF_MARGIN_VOXELS;
  const h = 2 / (n - 2 * m);
  const side = n * h;
  const data = new Float32Array(n * n * n);
  const [cx, cy, cz] = bounds.center;
  const aabbMinAxis = Math.min(
    bounds.aabbMax[0] - bounds.aabbMin[0],
    bounds.aabbMax[1] - bounds.aabbMin[1],
    bounds.aabbMax[2] - bounds.aabbMin[2],
  );
  const minFeatureVoxels = aabbMinAxis / R / h;
  let slab = 0;
  let result: MeshSdfGrid | null = null;
  return {
    step(): boolean {
      if (result) return true;
      const z = slab;
      const pz = -side / 2 + (z + 0.5) * h;
      for (let y = 0; y < n; y += 1) {
        const py = -side / 2 + (y + 0.5) * h;
        let idx = n * (y + n * z);
        for (let x = 0; x < n; x += 1) {
          const px = -side / 2 + (x + 0.5) * h;
          data[idx] = evaluateSdfExpression(tree, cx + R * px, cy + R * py, cz + R * pz) / R;
          idx += 1;
        }
      }
      slab += 1;
      if (slab >= n) {
        result = {
          grid: data,
          resolution: n,
          sideNorm: side,
          voxelNorm: h,
          triangleCount: 0,
          minFeatureVoxels,
        };
        return true;
      }
      return false;
    },
    get progress(): number {
      return slab / n;
    },
    get result(): MeshSdfGrid | null {
      return result;
    },
    failure: null,
    nodeCount,
  };
}

// ---------------------------------------------------------------------------
// Async bake management (the mesh manager's shape, with the
// time-budgeted pump described in the header)

export type SdfExpressionBakeStatus =
  | { state: 'off' }
  | { state: 'no-source' }
  | { state: 'invalid'; reason: string }
  | { state: 'baking'; progress: number; resolution: number }
  | { state: 'ready'; resolution: number; format: MeshSdfFormat; nodeCount: number; minFeatureVoxels: number }
  | { state: 'refused'; reason: MeshSdfBakeFailure; resolution: number };

interface SdfExpressionEntry {
  status: 'baking' | 'ready' | 'refused';
  progress: number;
  session: SdfExpressionBakeSession | null;
  data: MeshSdfColliderData | null;
  reason: MeshSdfBakeFailure | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const entries = new Map<string, SdfExpressionEntry>();
const MAX_ENTRIES = 4;

/** FNV-1a (the mesh source hash's family; cache key only). */
function sdfExprSourceHash(text: string | undefined): string {
  const s = text || '';
  let hash = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function entryKey(config: ParticleConfig): string {
  return `${sdfExprSourceHash(config.gpgpuSdfExprSource)}|${sdfExprResolution(config)}`;
}

// Parse memo: the passes ask for the collider every frame and
// the panel polls the status; parsing the same source twice per
// frame would be wasted work, so the last parse is kept.
let parseMemo: { source: string; result: SdfParseResult | null } | null = null;

function parseFor(config: ParticleConfig): SdfParseResult | null {
  const source = config.gpgpuSdfExprSource || '';
  if (parseMemo && parseMemo.source === source) return parseMemo.result;
  const result = parseSdfExpression(source);
  parseMemo = { source, result };
  return result;
}

function startEntry(
  config: ParticleConfig,
  key: string,
  tree: SdfExpressionTree,
): SdfExpressionEntry {
  const entry: SdfExpressionEntry = {
    status: 'baking',
    progress: 0,
    session: null,
    data: null,
    reason: null,
    timer: null,
  };
  entries.set(key, entry);
  if (entries.size > MAX_ENTRIES) {
    for (const [k, e] of entries) {
      if (entries.size <= MAX_ENTRIES) break;
      if (k !== key && e.status !== 'baking') {
        if (e.timer) clearTimeout(e.timer);
        e.data?.texture.dispose();
        entries.delete(k);
      }
    }
  }
  const session = createSdfExpressionBake(tree, sdfExprResolution(config));
  if (session.failure) {
    entry.status = 'refused';
    entry.reason = session.failure;
    entry.progress = 1;
    return entry;
  }
  entry.session = session;
  const pump = () => {
    entry.timer = null;
    if (entries.get(key) !== entry) return; // superseded
    // Time-budgeted advancement (see the header): at least one
    // slab per macrotask, then slabs until the budget is spent.
    const start = performance.now();
    let done = session.step();
    while (!done && performance.now() - start < SDF_EXPR_PUMP_BUDGET_MS) {
      done = session.step();
    }
    entry.progress = session.progress;
    if (session.result) {
      entry.data = makeMeshSdfTexture(session.result);
      entry.status = 'ready';
      entry.progress = 1;
    } else {
      entry.timer = setTimeout(pump, 0);
    }
  };
  entry.timer = setTimeout(pump, 0);
  return entry;
}

/**
 * The collider for the sim passes, or null while the bake is
 * pending / refused / not requested (or the source does not
 * parse). Calling this starts the bake, once per
 * source+resolution — the mesh collider's contract.
 */
export function getSdfExpressionCollider(config: ParticleConfig): MeshSdfColliderData | null {
  if (!isSdfExpressionRequested(config)) return null;
  const parsed = parseFor(config);
  if (!parsed || !parsed.ok) return null;
  const key = entryKey(config);
  let entry = entries.get(key);
  if (!entry) entry = startEntry(config, key, parsed.tree);
  return entry.status === 'ready' ? entry.data : null;
}

/** Bake status for the UI (never starts a bake beyond what
 *  `getSdfExpressionCollider` already runs while the sim is
 *  live; when the panel asks first, starting here is
 *  equivalent). */
export function getSdfExpressionBakeStatus(config: ParticleConfig): SdfExpressionBakeStatus {
  if (!config.gpgpuSdfExprEnabled) return { state: 'off' };
  if (!(config.gpgpuSdfExprSource || '').trim()) return { state: 'no-source' };
  const parsed = parseFor(config);
  if (!parsed) return { state: 'no-source' };
  if (!parsed.ok) return { state: 'invalid', reason: parsed.reason };
  const resolution = sdfExprResolution(config);
  const key = entryKey(config);
  let entry = entries.get(key);
  if (!entry) entry = startEntry(config, key, parsed.tree);
  if (entry.status === 'baking') {
    return { state: 'baking', progress: entry.progress, resolution };
  }
  if (entry.status === 'refused') {
    return { state: 'refused', reason: entry.reason ?? 'no-geometry', resolution };
  }
  const data = entry.data as MeshSdfColliderData;
  return {
    state: 'ready',
    resolution,
    format: data.format,
    nodeCount: entry.session?.nodeCount ?? sdfExpressionNodeCount(parsed.tree),
    minFeatureVoxels: data.grid.minFeatureVoxels,
  };
}

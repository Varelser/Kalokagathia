// gpgpuShapeGraph.ts — the geometry region of the node graph:
// shapes as values (placement sheet: node-geometry-region).
//
// Stage 1 scope: the Shape value type lives in
// lib/pipelineGraph.ts (a reference by construction — the graph
// carries the producing node, never the point set). This module
// is the evaluator: it materialises point sets deterministically
// from a pipeline graph whose shape nodes form a recipe, plus
// the named shape-asset definitions (the recipe form: an asset
// stores its producing graph, the point set is regenerated on
// demand, never stored).
//
// Node semantics (params on the graph nodes):
//   shape-from-curve {asset, samples?} — sample a curve asset's
//     path by arc length (closed paths wrap).
//   shape-sweep {asset, radius?, sides?} — the sweep generator
//     (lib/pathSweep.ts) over the curve asset's path; the point
//     set is the welded mesh's vertices.
//   shape-trail {radius?, sides?, maxParticles?, maxFrames?} —
//     trail tubes swept along the supplied state cache's
//     per-particle trajectories (lib/stateCacheTrailGeometry.ts);
//     the point set is the tubes' vertices. The cache is runtime
//     data supplied by the caller: with no cache (or a cache
//     over the node's particle cap) the node has no value.
//   shape-transform {translate?, scale?, rotateDeg?} — scale,
//     then rotate (XYZ euler, degrees), then translate.
//   shape-displace {amount?} — displace along the stored
//     normals when present, else radially from the centroid.
//     The amount may arrive over the Scalar input from a
//     'constant' node; other scalar sources are stage 2 (the
//     pipeline compiler's domain) and fall back to the param.
//   shape-merge — concatenate the input point sets (normals
//     survive only when every input carries them).
//   shape-output {name} — pass-through that registers the
//     value under a name in the evaluation result.
//
// The shape-stack connection point is resolveGraphShapePoints:
// a name resolves to the asset's regenerated point set. The
// stack consuming 'graph' sources is stage 2 wiring; nothing
// here changes any frame behaviour.

import {
  validatePipelineGraph,
  type PipelineGraph,
  type PipelineGraphNode,
} from './pipelineGraph';
import { curveAssetPaths } from './gpgpuCurveAssets';
import { buildSweepMesh } from './pathSweep';
import type { StateCacheData } from './gpgpuStateCache';
import {
  buildTubeFromTrajectory,
  extractTrajectory,
  TRAIL_MAX_RADIAL_SEGMENTS,
  TRAIL_MAX_RING_VERTICES,
  TRAIL_MIN_RADIAL_SEGMENTS,
} from './stateCacheTrailGeometry';

export interface ShapePointSet {
  positions: Float32Array;
  normals: Float32Array | null;
}

export interface ShapeGraphAssetDef {
  name: string;
  /** Serialized pipeline graph (the recipe). */
  graph: string;
  /** Node id of the shape-output node that produces the asset. */
  outputNodeId: string;
}

export const SHAPE_GRAPH_ASSET_MAX = 32;
export const SHAPE_GRAPH_SAMPLE_MAX = 65536;

const NAME_RE = /^[A-Za-z0-9 _.-]{1,64}$/;

export function parseShapeGraphAssets(
  data: string | null | undefined,
): ShapeGraphAssetDef[] {
  if (!data) return [];
  try {
    const raw = JSON.parse(data) as unknown;
    if (!Array.isArray(raw)) return [];
    const out: ShapeGraphAssetDef[] = [];
    for (const entry of raw) {
      if (out.length >= SHAPE_GRAPH_ASSET_MAX) break;
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      if (typeof e.name !== 'string' || !NAME_RE.test(e.name)) continue;
      if (typeof e.graph !== 'string' || typeof e.outputNodeId !== 'string') continue;
      if (out.some((a) => a.name === e.name)) continue;
      out.push({ name: e.name, graph: e.graph, outputNodeId: e.outputNodeId });
    }
    return out;
  } catch {
    return [];
  }
}

export function serializeShapeGraphAssets(defs: readonly ShapeGraphAssetDef[]): string {
  if (defs.length === 0) return '';
  return JSON.stringify(defs.slice(0, SHAPE_GRAPH_ASSET_MAX));
}

// ---------------------------------------------------------------------------
// Writer + diagnostics (SHAPE-REGISTRY-A): the asset store above
// had readers and consumers but no product writer. These are the
// pure operations the management window (components/
// ShapeGraphAssetsWindow.tsx) drives. Every refusal carries a
// reason code so the surface can say what was dropped and why —
// nothing is discarded silently (acceptance rule 3).
// ---------------------------------------------------------------------------

export function isValidShapeGraphAssetName(name: unknown): name is string {
  return typeof name === 'string' && NAME_RE.test(name);
}

export type ShapeGraphAssetIssueReason =
  | 'not-an-object'
  | 'invalid-name'
  | 'missing-fields'
  | 'duplicate-name'
  | 'over-limit'
  | 'broken-json'
  | 'not-a-list'
  | 'graph-invalid';

export interface ShapeGraphAssetIssue {
  /** Index into the stored list (-1 when the whole document is at fault). */
  index: number;
  name: string | null;
  reason: ShapeGraphAssetIssueReason;
  /** True when the entry survives parsing (a warning, not a drop). */
  kept: boolean;
}

/**
 * Parse with reasons: the returned assets are exactly what
 * parseShapeGraphAssets returns; the issues list names every
 * entry the parser dropped (and why), plus a kept-warning for
 * assets whose stored graph document no longer validates.
 */
export function diagnoseShapeGraphAssets(
  data: string | null | undefined,
): { assets: ShapeGraphAssetDef[]; issues: ShapeGraphAssetIssue[] } {
  const assets = parseShapeGraphAssets(data);
  const issues: ShapeGraphAssetIssue[] = [];
  if (!data) return { assets, issues };
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    issues.push({ index: -1, name: null, reason: 'broken-json', kept: false });
    return { assets, issues };
  }
  if (!Array.isArray(raw)) {
    issues.push({ index: -1, name: null, reason: 'not-a-list', kept: false });
    return { assets, issues };
  }
  const seen = new Set<string>();
  let keptCount = 0;
  raw.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      issues.push({ index, name: null, reason: 'not-an-object', kept: false });
      return;
    }
    const e = entry as Record<string, unknown>;
    const name = typeof e.name === 'string' ? e.name : null;
    if (!isValidShapeGraphAssetName(e.name)) {
      issues.push({ index, name, reason: 'invalid-name', kept: false });
      return;
    }
    if (typeof e.graph !== 'string' || typeof e.outputNodeId !== 'string') {
      issues.push({ index, name, reason: 'missing-fields', kept: false });
      return;
    }
    if (seen.has(e.name)) {
      issues.push({ index, name, reason: 'duplicate-name', kept: false });
      return;
    }
    if (keptCount >= SHAPE_GRAPH_ASSET_MAX) {
      issues.push({ index, name, reason: 'over-limit', kept: false });
      return;
    }
    seen.add(e.name);
    keptCount += 1;
    let graphOk = false;
    try {
      graphOk = validatePipelineGraph(JSON.parse(e.graph)).ok;
    } catch {
      graphOk = false;
    }
    if (!graphOk) issues.push({ index, name, reason: 'graph-invalid', kept: true });
  });
  return { assets, issues };
}

export type ShapeGraphAssetWriteReason =
  | 'invalid-name'
  | 'duplicate-name'
  | 'over-limit'
  | 'graph-invalid'
  | 'output-node-missing'
  | 'output-node-not-shape-output'
  | 'not-found';

export type ShapeGraphAssetWriteResult =
  | { ok: true; assets: ShapeGraphAssetDef[] }
  | { ok: false; reason: ShapeGraphAssetWriteReason };

/** The shape-output nodes of a serialized pipeline graph, for
 *  the writer's output picker. Null when the document does not
 *  validate as a pipeline graph. */
export function shapeGraphOutputNodes(
  graphText: string | null | undefined,
): { id: string; label: string; name: string }[] | null {
  if (!graphText) return null;
  let rawGraph: unknown;
  try {
    rawGraph = JSON.parse(graphText);
  } catch {
    return null;
  }
  const validation = validatePipelineGraph(rawGraph);
  if (!validation.ok) return null;
  return validation.graph.nodes
    .filter((n) => n.kind === 'shape-output')
    .map((n) => ({
      id: n.id,
      label: n.label,
      name: typeof (n.params ?? {}).name === 'string' ? ((n.params ?? {}).name as string) : '',
    }));
}

/** Register the current graph as a named asset (manual
 *  registration only — nothing registers automatically). */
export function registerShapeGraphAsset(
  assets: readonly ShapeGraphAssetDef[],
  name: string,
  graphText: string,
  outputNodeId: string,
): ShapeGraphAssetWriteResult {
  if (!isValidShapeGraphAssetName(name)) return { ok: false, reason: 'invalid-name' };
  if (assets.some((a) => a.name === name)) return { ok: false, reason: 'duplicate-name' };
  if (assets.length >= SHAPE_GRAPH_ASSET_MAX) return { ok: false, reason: 'over-limit' };
  let rawGraph: unknown;
  try {
    rawGraph = JSON.parse(graphText);
  } catch {
    return { ok: false, reason: 'graph-invalid' };
  }
  const validation = validatePipelineGraph(rawGraph);
  if (!validation.ok) return { ok: false, reason: 'graph-invalid' };
  const node = validation.graph.nodes.find((n) => n.id === outputNodeId);
  if (!node) return { ok: false, reason: 'output-node-missing' };
  if (node.kind !== 'shape-output') return { ok: false, reason: 'output-node-not-shape-output' };
  return { ok: true, assets: [...assets, { name, graph: graphText, outputNodeId }] };
}

export function renameShapeGraphAsset(
  assets: readonly ShapeGraphAssetDef[],
  currentName: string,
  nextName: string,
): ShapeGraphAssetWriteResult {
  if (!assets.some((a) => a.name === currentName)) return { ok: false, reason: 'not-found' };
  if (!isValidShapeGraphAssetName(nextName)) return { ok: false, reason: 'invalid-name' };
  if (nextName !== currentName && assets.some((a) => a.name === nextName)) {
    return { ok: false, reason: 'duplicate-name' };
  }
  return {
    ok: true,
    assets: assets.map((a) => (a.name === currentName ? { ...a, name: nextName } : a)),
  };
}

export function removeShapeGraphAsset(
  assets: readonly ShapeGraphAssetDef[],
  name: string,
): ShapeGraphAssetWriteResult {
  if (!assets.some((a) => a.name === name)) return { ok: false, reason: 'not-found' };
  return { ok: true, assets: assets.filter((a) => a.name !== name) };
}

export function duplicateShapeGraphAsset(
  assets: readonly ShapeGraphAssetDef[],
  name: string,
): ShapeGraphAssetWriteResult {
  const source = assets.find((a) => a.name === name);
  if (!source) return { ok: false, reason: 'not-found' };
  if (assets.length >= SHAPE_GRAPH_ASSET_MAX) return { ok: false, reason: 'over-limit' };
  const taken = new Set(assets.map((a) => a.name));
  let candidate = '';
  for (let n = 1; n <= SHAPE_GRAPH_ASSET_MAX; n += 1) {
    const suffix = n === 1 ? ' copy' : ` copy ${n}`;
    const stem = name.slice(0, Math.max(1, 64 - suffix.length));
    const trial = `${stem}${suffix}`;
    if (isValidShapeGraphAssetName(trial) && !taken.has(trial)) {
      candidate = trial;
      break;
    }
  }
  if (!candidate) return { ok: false, reason: 'invalid-name' };
  return { ok: true, assets: [...assets, { ...source, name: candidate }] };
}

type Vec3 = { x: number; y: number; z: number };

const num = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

const vec3Param = (v: unknown, fallback: Vec3): Vec3 => {
  if (Array.isArray(v) && v.length === 3) {
    return { x: num(v[0], fallback.x), y: num(v[1], fallback.y), z: num(v[2], fallback.z) };
  }
  if (typeof v === 'number' && Number.isFinite(v)) return { x: v, y: v, z: v };
  return fallback;
};

/** Arc-length sampling of a polyline (closed wraps). */
export function samplePathByArcLength(
  points: readonly Vec3[],
  closed: boolean,
  samples: number,
): Float32Array {
  const n = Math.max(1, Math.min(SHAPE_GRAPH_SAMPLE_MAX, Math.floor(samples)));
  const out = new Float32Array(n * 3);
  if (points.length === 0) return out;
  const segCount = closed ? points.length : points.length - 1;
  const cum: number[] = [0];
  for (let i = 0; i < segCount; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    cum.push(cum[i] + Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
  }
  const total = cum[segCount];
  for (let s = 0; s < n; s++) {
    const target = total > 0 ? (s / n) * total : 0;
    let seg = 0;
    while (seg < segCount - 1 && cum[seg + 1] < target) seg += 1;
    const segLen = cum[seg + 1] - cum[seg];
    const t = segLen > 0 ? (target - cum[seg]) / segLen : 0;
    const a = points[seg];
    const b = points[(seg + 1) % points.length];
    out[s * 3] = a.x + (b.x - a.x) * t;
    out[s * 3 + 1] = a.y + (b.y - a.y) * t;
    out[s * 3 + 2] = a.z + (b.z - a.z) * t;
  }
  return out;
}

export function transformPointSet(
  set: ShapePointSet,
  translate: Vec3,
  scale: Vec3,
  rotateDeg: Vec3,
): ShapePointSet {
  const rx = (rotateDeg.x * Math.PI) / 180;
  const ry = (rotateDeg.y * Math.PI) / 180;
  const rz = (rotateDeg.z * Math.PI) / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  const apply = (x: number, y: number, z: number): Vec3 => {
    let px = x * scale.x, py = y * scale.y, pz = z * scale.z;
    // rotate X, then Y, then Z
    let qy = py * cx - pz * sx; let qz = py * sx + pz * cx; py = qy; pz = qz;
    let qx = px * cy + pz * sy; qz = -px * sy + pz * cy; px = qx; pz = qz;
    qx = px * cz - py * sz; qy = px * sz + py * cz; px = qx; py = qy;
    return { x: px, y: py, z: pz };
  };
  const positions = new Float32Array(set.positions.length);
  for (let i = 0; i < set.positions.length; i += 3) {
    const p = apply(set.positions[i], set.positions[i + 1], set.positions[i + 2]);
    positions[i] = p.x + translate.x;
    positions[i + 1] = p.y + translate.y;
    positions[i + 2] = p.z + translate.z;
  }
  let normals: Float32Array | null = null;
  if (set.normals) {
    normals = new Float32Array(set.normals.length);
    for (let i = 0; i < set.normals.length; i += 3) {
      const p = apply(set.normals[i], set.normals[i + 1], set.normals[i + 2]);
      const l = Math.hypot(p.x, p.y, p.z);
      normals[i] = l > 1e-12 ? p.x / l : 0;
      normals[i + 1] = l > 1e-12 ? p.y / l : 0;
      normals[i + 2] = l > 1e-12 ? p.z / l : 0;
    }
  }
  return { positions, normals };
}

export function displacePointSet(set: ShapePointSet, amount: number): ShapePointSet {
  const count = set.positions.length / 3;
  const positions = new Float32Array(set.positions);
  if (amount === 0 || count === 0) return { positions, normals: set.normals };
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < set.positions.length; i += 3) {
    cx += set.positions[i]; cy += set.positions[i + 1]; cz += set.positions[i + 2];
  }
  cx /= count; cy /= count; cz /= count;
  for (let i = 0; i < count; i++) {
    let dx: number, dy: number, dz: number;
    if (set.normals) {
      dx = set.normals[i * 3]; dy = set.normals[i * 3 + 1]; dz = set.normals[i * 3 + 2];
    } else {
      dx = set.positions[i * 3] - cx; dy = set.positions[i * 3 + 1] - cy; dz = set.positions[i * 3 + 2] - cz;
      const l = Math.hypot(dx, dy, dz);
      if (l > 1e-12) { dx /= l; dy /= l; dz /= l; } else { dx = 0; dy = 0; dz = 0; }
    }
    positions[i * 3] += dx * amount;
    positions[i * 3 + 1] += dy * amount;
    positions[i * 3 + 2] += dz * amount;
  }
  return { positions, normals: set.normals };
}

export function mergePointSets(sets: readonly ShapePointSet[]): ShapePointSet {
  let total = 0;
  for (const s of sets) total += s.positions.length;
  const positions = new Float32Array(total);
  let offset = 0;
  for (const s of sets) { positions.set(s.positions, offset); offset += s.positions.length; }
  let normals: Float32Array | null = null;
  if (sets.length > 0 && sets.every((s) => s.normals !== null)) {
    normals = new Float32Array(total);
    offset = 0;
    for (const s of sets) { normals!.set(s.normals!, offset); offset += s.positions.length; }
  }
  return { positions, normals };
}

export interface ShapeGraphEvaluation {
  /** Named outputs from shape-output nodes. */
  outputs: Map<string, ShapePointSet>;
  /** Per-node shape values by node id. */
  nodeValues: Map<string, ShapePointSet>;
}

export function evaluateShapeGraph(
  graph: PipelineGraph,
  curveAssetsData: string | null | undefined,
  trailCache?: StateCacheData | null,
): ShapeGraphEvaluation {
  const outputs = new Map<string, ShapePointSet>();
  const nodeValues = new Map<string, ShapePointSet>();
  const nodes = new Map<string, PipelineGraphNode>();
  for (const n of graph.nodes) nodes.set(n.id, n);
  const paths = curveAssetPaths(curveAssetsData);

  const incoming = new Map<string, { from: string; toPort?: string }[]>();
  for (const e of graph.edges) {
    if (e.kind !== 'data' && e.kind !== 'flow') continue;
    const list = incoming.get(e.to) ?? [];
    list.push({ from: e.from, toPort: e.toPort });
    incoming.set(e.to, list);
  }

  const state = new Map<string, 'visiting' | 'done'>();
  const shapeOf = (nodeId: string): ShapePointSet | null => {
    const cached = nodeValues.get(nodeId);
    if (cached) return cached;
    if (state.get(nodeId) === 'visiting') return null; // cycle: no value
    const node = nodes.get(nodeId);
    if (!node || !node.enabled) return null;
    state.set(nodeId, 'visiting');
    const params = node.params ?? {};
    const inputs = incoming.get(nodeId) ?? [];
    const inputSet = (portName: string): ShapePointSet | null => {
      const edge = inputs.find((i) => (i.toPort ?? 'shape') === portName);
      return edge ? shapeOf(edge.from) : null;
    };
    let result: ShapePointSet | null = null;
    switch (node.kind) {
      case 'shape-from-curve': {
        const assetName = typeof params.asset === 'string' ? params.asset : '';
        const path = paths.find((p) => p.name === assetName);
        if (path) {
          result = {
            positions: samplePathByArcLength(path.points, path.closed, num(params.samples, 256)),
            normals: null,
          };
        }
        break;
      }
      case 'shape-sweep': {
        const assetName = typeof params.asset === 'string' ? params.asset : '';
        const path = paths.find((p) => p.name === assetName);
        if (path) {
          const mesh = buildSweepMesh(
            path.points.map((p) => ({ x: p.x, y: p.y, z: p.z })),
            {
              radius: num(params.radius, 1),
              sides: Math.max(3, Math.floor(num(params.sides, 8))),
              closed: path.closed,
            },
          );
          if (mesh) result = { positions: new Float32Array(mesh.positions), normals: null };
        }
        break;
      }
      case 'shape-trail': {
        if (trailCache) {
          const radius = num(params.radius, 2);
          const sides = Math.min(
            TRAIL_MAX_RADIAL_SEGMENTS,
            Math.max(TRAIL_MIN_RADIAL_SEGMENTS, Math.floor(num(params.sides, 8))),
          );
          const maxParticles = Math.max(1, Math.floor(num(params.maxParticles, 256)));
          const maxFrames = Math.max(1, Math.floor(num(params.maxFrames, 240)));
          const count = trailCache.manifest.count;
          const frameCount = Math.min(trailCache.manifest.frameCount, maxFrames);
          // The trail module's rule for export applies here
          // too: never silently build from a subset of the
          // particles — over the cap the node has no value.
          if (count <= maxParticles && frameCount >= 2) {
            const chunks: Float32Array[] = [];
            let total = 0;
            let overCap = false;
            for (let i = 0; i < count; i++) {
              const trajectory = extractTrajectory(trailCache, i, 0, frameCount);
              const { mesh } = buildTubeFromTrajectory(trajectory, frameCount, radius, sides);
              total += mesh.vertices.length;
              if (total / 3 > TRAIL_MAX_RING_VERTICES) { overCap = true; break; }
              if (mesh.vertices.length > 0) chunks.push(mesh.vertices);
            }
            if (!overCap && chunks.length > 0) {
              const positions = new Float32Array(total);
              let offset = 0;
              for (const c of chunks) { positions.set(c, offset); offset += c.length; }
              result = { positions, normals: null };
            }
          }
        }
        break;
      }
      case 'shape-transform': {
        const input = inputSet('shape');
        if (input) {
          result = transformPointSet(
            input,
            vec3Param(params.translate, { x: 0, y: 0, z: 0 }),
            vec3Param(params.scale, { x: 1, y: 1, z: 1 }),
            vec3Param(params.rotateDeg, { x: 0, y: 0, z: 0 }),
          );
        }
        break;
      }
      case 'shape-displace': {
        const input = inputSet('shape');
        if (input) {
          let amount = num(params.amount, 0);
          const amountEdge = inputs.find((i) => i.toPort === 'amount');
          if (amountEdge) {
            const src = nodes.get(amountEdge.from);
            if (src && src.kind === 'constant') {
              amount = num((src.params ?? {}).value, amount);
            }
          }
          result = displacePointSet(input, amount);
        }
        break;
      }
      case 'shape-merge': {
        const sets: ShapePointSet[] = [];
        for (const edge of inputs) {
          if ((edge.toPort ?? 'shape') !== 'shape') continue;
          const s = shapeOf(edge.from);
          if (s) sets.push(s);
        }
        if (sets.length > 0) result = mergePointSets(sets);
        break;
      }
      case 'shape-output': {
        const input = inputSet('shape');
        if (input) {
          result = input;
          const name = typeof params.name === 'string' && NAME_RE.test(params.name)
            ? params.name
            : node.label;
          outputs.set(name, input);
        }
        break;
      }
      default:
        break;
    }
    state.set(nodeId, 'done');
    if (result) nodeValues.set(nodeId, result);
    return result;
  };

  for (const node of graph.nodes) {
    if (node.kind.startsWith('shape-')) shapeOf(node.id);
  }
  return { outputs, nodeValues };
}

/**
 * The shape-stack connection point: resolve a named shape
 * asset to its regenerated point set. Returns null when the
 * asset or its output node does not resolve.
 */
export function resolveGraphShapePoints(
  name: string,
  assetsData: string | null | undefined,
  curveAssetsData: string | null | undefined,
  trailCache?: StateCacheData | null,
): ShapePointSet | null {
  const def = parseShapeGraphAssets(assetsData).find((a) => a.name === name);
  if (!def) return null;
  let rawGraph: unknown;
  try { rawGraph = JSON.parse(def.graph); } catch { return null; }
  const validation = validatePipelineGraph(rawGraph);
  if (!validation.ok) return null;
  const evaluation = evaluateShapeGraph(validation.graph, curveAssetsData, trailCache);
  return evaluation.nodeValues.get(def.outputNodeId) ?? null;
}

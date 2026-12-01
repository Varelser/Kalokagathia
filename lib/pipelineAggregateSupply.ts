/**
 * Group aggregate LIVE supply (WP28 stage 3a/3c).
 *
 * Until this module, group aggregates existed only on the
 * CPU twin (lib/pipelineCross.ts): a wired group-aggregate
 * node was reported 'group-aggregate-twin-only' and no live
 * route could read one. The supply form chosen by the
 * placement sheet (wp28-stage3-placement-sheet-20261201.md):
 *
 * - Bindings are collected from the pipeline graph: one per
 *   group-aggregate node, in document order, capped at
 *   PIPELINE_AGGREGATE_MAX. Each binding exposes the scalar
 *   variables `agg_<nodeId>` and the centroid components
 *   `aggx_<nodeId>` / `aggy_<nodeId>` / `aggz_<nodeId>` to
 *   rule conditions (node ids are sanitised to identifier
 *   characters).
 * - Scalar aggregates are computed on the CPU over the
 *   PRISTINE attribute bake — the same input the twin uses,
 *   so twin and live agree exactly — once per bake.
 * - The centroid needs positions, which only exist on the
 *   GPU: the scene reads them back on a throttled cadence
 *   (aggregateReadbackInterval) and the centroid components
 *   update then. Between readbacks the centroid is the last
 *   computed value — a known characteristic, recorded in
 *   the placement sheet, not a defect.
 * - The GPU form is one vec4 per binding in a uniform array:
 *   (value, centroid.x, centroid.y, centroid.z). A binding
 *   whose scalar is null (empty group mean, unavailable)
 *   reads 0, the same convention as a missing slot.
 *
 * mean-var / max-var bindings name their variable in
 * params.var; the name resolves against the PRIMARY slot
 * names (the bake the twin reads) to a slot index. A name
 * that does not resolve invalidates the binding.
 */

import type { PipelineGraph } from './pipelineGraph';
import {
  computePipelineGroupAggregate,
  computePipelineGroupCentroid,
  type PipelineGroupAggregateKind,
} from './pipelineCross';
import type { GpgpuGroupDef } from './gpgpuGroups';

export const PIPELINE_AGGREGATE_MAX = 16;

export const PIPELINE_GROUP_AGGREGATE_KINDS: readonly PipelineGroupAggregateKind[] = [
  'count', 'fraction', 'mean-slot', 'max-slot', 'mean-var', 'max-var', 'centroid',
];

export interface PipelineAggregateBinding {
  nodeId: string;
  /** Condition variable for the scalar value: agg_<id>. */
  varName: string;
  groupId: string;
  kind: PipelineGroupAggregateKind;
  /** Resolved slot for mean-slot / max-slot / mean-var / max-var. */
  slot: number;
  /** Position in the supply array (and the uAggData uniform). */
  index: number;
}

export interface PipelineAggregateBindingIssue {
  nodeId: string;
  reason: string;
}

export function aggregateVarName(nodeId: string): string {
  // The expression tokenizer lowercases every identifier
  // (lib/expression.ts), so the canonical variable name is
  // lowercase: an author may write agg_MyNode and reads
  // this variable.
  return `agg_${nodeId.replace(/[^A-Za-z0-9_]/g, '_').toLowerCase()}`;
}

export function aggregateCentroidVarNames(nodeId: string): { x: string; y: string; z: string } {
  const base = nodeId.replace(/[^A-Za-z0-9_]/g, '_').toLowerCase();
  return { x: `aggx_${base}`, y: `aggy_${base}`, z: `aggz_${base}` };
}

/** Every condition variable the bindings expose. */
export function aggregateVariableNames(bindings: readonly PipelineAggregateBinding[]): string[] {
  const out: string[] = [];
  for (const b of bindings) {
    out.push(b.varName);
    const c = aggregateCentroidVarNames(b.nodeId);
    out.push(c.x, c.y, c.z);
  }
  return out;
}

/**
 * Collect the aggregate bindings of a pipeline graph.
 * The group of a node comes from its wired 'group' input
 * (a group-def node's params.id), falling back to the
 * node's own params.groupId. Bindings past the cap are
 * reported as issues and not bound.
 */
export function collectPipelineAggregateBindings(
  graph: PipelineGraph,
  names: readonly string[] = [],
): { bindings: PipelineAggregateBinding[]; issues: PipelineAggregateBindingIssue[] } {
  const bindings: PipelineAggregateBinding[] = [];
  const issues: PipelineAggregateBindingIssue[] = [];
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  for (const node of graph.nodes) {
    if (node.kind !== 'group-aggregate') continue;
    const params = node.params ?? {};
    let groupId = typeof params.groupId === 'string' ? params.groupId : '';
    for (const edge of graph.edges) {
      if (edge.to !== node.id || (edge.toPort !== undefined && edge.toPort !== 'group')) continue;
      const source = nodeById.get(edge.from);
      if (source?.kind === 'group-def' && typeof source.params?.id === 'string') {
        groupId = source.params.id;
      }
    }
    if (!groupId) {
      issues.push({ nodeId: node.id, reason: 'group-aggregate-no-group' });
      continue;
    }
    const kind = (typeof params.kind === 'string'
      && (PIPELINE_GROUP_AGGREGATE_KINDS as readonly string[]).includes(params.kind))
      ? params.kind as PipelineGroupAggregateKind
      : 'count';
    let slot = typeof params.slot === 'number' && Number.isFinite(params.slot)
      ? Math.max(0, Math.min(3, Math.floor(params.slot)))
      : 0;
    if (kind === 'mean-var' || kind === 'max-var') {
      const varName = typeof params.var === 'string' ? params.var : '';
      const idx = names.indexOf(varName);
      if (idx < 0 || idx > 3) {
        issues.push({ nodeId: node.id, reason: 'group-aggregate-var-unresolved' });
        continue;
      }
      slot = idx;
    }
    if (bindings.length >= PIPELINE_AGGREGATE_MAX) {
      issues.push({ nodeId: node.id, reason: 'group-aggregate-over-cap' });
      continue;
    }
    bindings.push({
      nodeId: node.id,
      varName: aggregateVarName(node.id),
      groupId,
      kind,
      slot,
      index: bindings.length,
    });
  }
  return { bindings, issues };
}

export interface AggregateSupplyInput {
  groupDefs: readonly GpgpuGroupDef[];
  /** Pristine attribute bake (primary texture), count * 4. */
  attrData: Float32Array;
  count: number;
  /** Readback positions, xyz triples (count * 3), or null. */
  positions: Float32Array | null;
}

/**
 * Compute the supply array: one vec4 per binding —
 * (scalar value, centroid x, y, z). Scalar aggregates use
 * the twin's own computation over the bake. The centroid
 * is the mean of member positions when positions are
 * supplied; without positions (or members) it reads 0.
 * The scalar channel of a centroid binding is 0 (the
 * centroid lives in the component variables).
 */
export function computeAggregateSupply(
  bindings: readonly PipelineAggregateBinding[],
  input: AggregateSupplyInput,
): Float32Array {
  const out = new Float32Array(bindings.length * 4);
  for (const b of bindings) {
    const o = b.index * 4;
    if (b.kind !== 'centroid') {
      const spec = (b.kind === 'count' || b.kind === 'fraction')
        ? { kind: b.kind }
        : { kind: (b.kind === 'mean-var' ? 'mean-slot' : b.kind === 'max-var' ? 'max-slot' : b.kind) as 'mean-slot' | 'max-slot', slot: b.slot };
      const v = computePipelineGroupAggregate(input.groupDefs, b.groupId, input.attrData, input.count, spec);
      out[o] = v ?? 0;
    }
    if (input.positions) {
      const c = computePipelineGroupCentroid(input.groupDefs, b.groupId, input.attrData, input.positions, input.count);
      if (c) {
        out[o + 1] = c[0];
        out[o + 2] = c[1];
        out[o + 3] = c[2];
      }
    }
  }
  return out;
}

/** The supply as CPU-twin condition variables. */
export function aggregateSupplyVars(
  bindings: readonly PipelineAggregateBinding[],
  supply: Float32Array,
): Record<string, number> {
  const vars: Record<string, number> = {};
  for (const b of bindings) {
    const o = b.index * 4;
    vars[b.varName] = supply[o] ?? 0;
    const c = aggregateCentroidVarNames(b.nodeId);
    vars[c.x] = supply[o + 1] ?? 0;
    vars[c.y] = supply[o + 2] ?? 0;
    vars[c.z] = supply[o + 3] ?? 0;
  }
  return vars;
}

/**
 * Readback cadence for the centroid supply, by particle
 * count (the placement sheet leaves the interval to the
 * implementation, scaled by scene size): positions are
 * read back every N evaluation frames.
 */
export function aggregateReadbackInterval(count: number): number {
  if (count <= 65536) return 1;
  if (count <= 262144) return 4;
  if (count <= 1048576) return 8;
  return 16;
}

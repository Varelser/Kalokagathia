/**
 * Sim composition collection (U7-2 stage 3, V10).
 *
 * The read path for the sim-composition node kinds
 * (lib/pipelineGraph.ts: 'sim-pyro' / 'sim-smoke' /
 * 'sim-solver'). The kinds are composition declarations
 * in the pipeline graph: a graph states which sim blocks
 * it composes, gated and targeted in the same
 * condition -> target -> mask flow as the action nodes.
 * This collector surfaces those declarations — in
 * document order, with the wired target group resolved
 * and the solver family named — and reports problems
 * (an unknown solver family) as issues instead of
 * letting a sim node drop silently, the same discipline
 * as the aggregate bindings (lib/pipelineAggregateSupply.ts)
 * and the data-match collection (lib/pipelineMatching.ts).
 *
 * Execution wiring is deliberately not here: which sim
 * blocks a landed graph actually runs is the consuming
 * slice's question (the force-node connection is read
 * when both sides have landed — determination H-12).
 * Pure functions only: no UI, no config keys.
 */

import {
  expandPipelineGraphClusters,
  type PipelineGraph,
  type PipelineGraphNode,
} from './pipelineGraph';
import { solverFamily } from './solverFamilyRegistry';

export const PIPELINE_SIM_NODE_KINDS: readonly string[] = [
  'sim-pyro', 'sim-smoke', 'sim-solver',
];

export interface PipelineSimCompositionEntry {
  nodeId: string;
  kind: string;
  /** The composition family: 'pyro' / 'smoke' for the
   *  dedicated kinds; for 'sim-solver', the solver family
   *  id named in params.family (an id of
   *  lib/solverFamilyRegistry.ts), or null when the node
   *  names none. */
  family: string | null;
  /** The target group id when a group-def is wired into
   *  the node's target port, else a params.groupId /
   *  params.target.id string, else null (= all). */
  targetGroupId: string | null;
  enabled: boolean;
}

export interface PipelineSimCompositionIssue {
  nodeId: string;
  reason: string;
}

export interface PipelineSimCompositionResult {
  entries: PipelineSimCompositionEntry[];
  issues: PipelineSimCompositionIssue[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function groupIdOfNode(node: PipelineGraphNode): string {
  if (isRecord(node.params) && typeof node.params.id === 'string') return node.params.id;
  return node.id.startsWith('group:') ? node.id.slice('group:'.length) : node.id;
}

function targetGroupIdOf(graph: PipelineGraph, node: PipelineGraphNode): string | null {
  for (const edge of graph.edges) {
    if (edge.to !== node.id) continue;
    if ((edge.toPort ?? 'target') !== 'target') continue;
    const source = graph.nodes.find((n) => n.id === edge.from);
    if (source && source.kind === 'group-def') return groupIdOfNode(source);
  }
  const params = node.params ?? {};
  if (typeof params.groupId === 'string' && params.groupId.length > 0) return params.groupId;
  if (isRecord(params.target) && typeof params.target.id === 'string') return params.target.id;
  return null;
}

/**
 * Collect the sim blocks a graph declares, in document
 * order. Clusters are inlined first (the compiler's own
 * discipline), so a block declared inside a cluster is
 * collected as its expanded equivalent. Disabled nodes
 * are collected with enabled: false — the declaration is
 * still the graph's, only its force is off.
 */
export function collectPipelineSimComposition(
  graph: PipelineGraph,
): PipelineSimCompositionResult {
  const expanded = expandPipelineGraphClusters(graph);
  const entries: PipelineSimCompositionEntry[] = [];
  const issues: PipelineSimCompositionIssue[] = [];
  for (const node of expanded.nodes) {
    if (!PIPELINE_SIM_NODE_KINDS.includes(node.kind)) continue;
    const params = node.params ?? {};
    let family: string | null;
    if (node.kind === 'sim-pyro') {
      family = 'pyro';
    } else if (node.kind === 'sim-smoke') {
      family = 'smoke';
    } else {
      // sim-solver: the family is authored in params.
      const named = typeof params.family === 'string' && params.family.length > 0
        ? params.family
        : null;
      if (named !== null && solverFamily(named) === null) {
        issues.push({ nodeId: node.id, reason: 'sim-solver-unknown-family' });
      }
      family = named;
    }
    entries.push({
      nodeId: node.id,
      kind: node.kind,
      family,
      targetGroupId: targetGroupIdOf(expanded, node),
      enabled: node.enabled,
    });
  }
  return { entries, issues };
}

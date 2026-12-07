/**
 * Published inputs of a pipeline graph definition
 * (unit INPUT-PUBLISH, B-γ).
 *
 * An input parameter node (input-number / input-toggle /
 * input-list in lib/pipelineGraph.ts) whose params carry
 * `published: true` is one of the definition's published
 * inputs — the Grasshopper "publish the definition's
 * inputs" shape. The declarations and their values live
 * inside the graph document itself (the existing config
 * key gpgpuPipelineGraph, lib/pipelinePersist.ts), so a
 * published input rides share links and preset records
 * together with the definition it belongs to; no config
 * key is added and no new propagation path is built.
 *
 * This module is the pure library form of the publish
 * surface: collect the declarations in document order,
 * and apply values back into a new graph document. The
 * editing surface that presents these inputs is a later
 * unit (B-α GRAPH-SURFACE); nothing here renders.
 *
 * Relation to lib/userParameters.ts: user parameters
 * publish CONFIG KEYS (Phase 18 stage 5); published
 * inputs publish GRAPH-DEFINITION inputs. Two layers,
 * deliberately not merged here.
 */

import {
  pipelineInputListValues,
  pipelineInputNumberRange,
  resolvePipelineInputListIndex,
  resolvePipelineInputNumberValue,
  resolvePipelineInputToggleValue,
  type PipelineGraph,
  type PipelineGraphNode,
} from './pipelineGraph';

export type PipelinePublishedInputKind = 'number' | 'toggle' | 'list';

export interface PipelinePublishedInput {
  nodeId: string;
  /** Published name (unique within the graph). */
  name: string;
  kind: PipelinePublishedInputKind;
  /** The node's label, for presentation. */
  label: string;
  group?: string;
  /** Resolved current value (for a list: the selected value). */
  value: number | boolean;
  /** Resolved value with no current value set. */
  defaultValue: number | boolean;
  /** input-number only. */
  min?: number;
  max?: number;
  integer?: boolean;
  /** input-list only: the choices and the resolved index. */
  values?: readonly number[];
  index?: number;
}

export interface PipelinePublishProblem {
  nodeId?: string;
  name?: string;
  reason: 'invalid-name' | 'duplicate-name' | 'unknown-name' | 'not-published' | 'invalid-value';
}

export interface PipelinePublishedInputsResult {
  inputs: readonly PipelinePublishedInput[];
  problems: readonly PipelinePublishProblem[];
}

export interface PipelinePublishApplyResult {
  /** The new graph (the input graph itself when nothing applied). */
  graph: PipelineGraph;
  /** Names whose values were written, in request order. */
  applied: readonly string[];
  problems: readonly PipelinePublishProblem[];
}

const INPUT_KIND_BY_NODE_KIND: Readonly<Record<string, PipelinePublishedInputKind>> = {
  'input-number': 'number',
  'input-toggle': 'toggle',
  'input-list': 'list',
};

/** Same shape as the cluster boundary port names. */
const PUBLISHED_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

function withoutValue(
  params: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!params) return params;
  const copy = { ...params };
  delete copy.value;
  return copy;
}

function declarationFor(
  node: PipelineGraphNode,
  kind: PipelinePublishedInputKind,
  name: string,
): PipelinePublishedInput {
  const params = node.params;
  const base: PipelinePublishedInput = {
    nodeId: node.id,
    name,
    kind,
    label: typeof node.label === 'string' && node.label.length > 0 ? node.label : name,
    value: 0,
    defaultValue: 0,
  };
  if (typeof params?.group === 'string' && params.group.length > 0) base.group = params.group;
  if (kind === 'number') {
    const range = pipelineInputNumberRange(params);
    base.min = range.min;
    base.max = range.max;
    base.integer = params?.integer === true;
    base.value = resolvePipelineInputNumberValue(params);
    base.defaultValue = resolvePipelineInputNumberValue(withoutValue(params));
  } else if (kind === 'toggle') {
    base.value = resolvePipelineInputToggleValue(params);
    base.defaultValue = resolvePipelineInputToggleValue(withoutValue(params));
  } else {
    const values = pipelineInputListValues(params);
    const index = resolvePipelineInputListIndex(params);
    base.values = values;
    base.index = index;
    base.value = values[index];
    const defaultIndex = resolvePipelineInputListIndex(withoutValue(params));
    base.defaultValue = values[defaultIndex];
  }
  return base;
}

/**
 * Collect the definition's published inputs in document
 * order. A published node whose name is malformed or
 * duplicates an earlier published name is reported as a
 * problem and skipped — never silently dropped or merged.
 */
export function collectPipelinePublishedInputs(
  graph: PipelineGraph,
): PipelinePublishedInputsResult {
  const inputs: PipelinePublishedInput[] = [];
  const problems: PipelinePublishProblem[] = [];
  const seen = new Set<string>();
  for (const node of graph.nodes) {
    const kind = INPUT_KIND_BY_NODE_KIND[node.kind];
    if (!kind) continue;
    if (node.params?.published !== true) continue;
    const name = node.params?.name;
    if (typeof name !== 'string' || !PUBLISHED_NAME_RE.test(name)) {
      problems.push({ nodeId: node.id, reason: 'invalid-name' });
      continue;
    }
    if (seen.has(name)) {
      problems.push({ nodeId: node.id, name, reason: 'duplicate-name' });
      continue;
    }
    seen.add(name);
    inputs.push(declarationFor(node, kind, name));
  }
  return { inputs, problems };
}

/**
 * Write values back into the published inputs, returning a
 * NEW graph (the input graph is never mutated; when
 * nothing applies, the input graph itself is returned).
 *
 * - input-number: the value is stored at its resolved
 *   (clamped / rounded) form, the component's own
 *   semantics — what is stored is what will be used.
 * - input-toggle: a boolean is required.
 * - input-list: the value is the selected item's VALUE
 *   and must be one of the declared choices; the stored
 *   params.value is its index.
 * Unknown names, names of unpublished inputs, and values
 * of the wrong shape are reported and not applied.
 */
export function applyPipelinePublishedInputValues(
  graph: PipelineGraph,
  values: Readonly<Record<string, number | boolean>>,
): PipelinePublishApplyResult {
  const collected = collectPipelinePublishedInputs(graph);
  const problems: PipelinePublishProblem[] = [...collected.problems];
  const byName = new Map(collected.inputs.map((d) => [d.name, d]));
  const allInputNames = new Set<string>();
  for (const node of graph.nodes) {
    if (!INPUT_KIND_BY_NODE_KIND[node.kind]) continue;
    const name = node.params?.name;
    if (typeof name === 'string' && PUBLISHED_NAME_RE.test(name)) allInputNames.add(name);
  }
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const writes = new Map<string, number | boolean>();
  const applied: string[] = [];
  for (const [name, raw] of Object.entries(values)) {
    const decl = byName.get(name);
    if (!decl) {
      problems.push({
        name,
        reason: allInputNames.has(name) ? 'not-published' : 'unknown-name',
      });
      continue;
    }
    const node = nodeById.get(decl.nodeId);
    if (!node) continue;
    if (decl.kind === 'number') {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        problems.push({ nodeId: node.id, name, reason: 'invalid-value' });
        continue;
      }
      writes.set(node.id, resolvePipelineInputNumberValue({ ...node.params, value: raw }));
    } else if (decl.kind === 'toggle') {
      if (typeof raw !== 'boolean') {
        problems.push({ nodeId: node.id, name, reason: 'invalid-value' });
        continue;
      }
      writes.set(node.id, raw);
    } else {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        problems.push({ nodeId: node.id, name, reason: 'invalid-value' });
        continue;
      }
      const choices = pipelineInputListValues(node.params);
      const index = choices.indexOf(raw);
      if (index < 0) {
        problems.push({ nodeId: node.id, name, reason: 'invalid-value' });
        continue;
      }
      writes.set(node.id, index);
    }
    applied.push(name);
  }
  if (writes.size === 0) return { graph, applied, problems };
  const nodes = graph.nodes.map((node) => {
    const value = writes.get(node.id);
    if (value === undefined) return node;
    return { ...node, params: { ...node.params, value } };
  });
  return { graph: { ...graph, nodes }, applied, problems };
}

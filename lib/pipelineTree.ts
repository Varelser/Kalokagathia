/**
 * Data trees (B1 DATA-TREE, 案3 stage 1): the branch-structured
 * value the pipeline layer was missing.
 *
 * A tree is a set of branches; each branch carries a path of
 * non-negative integers (the Grasshopper addressing scheme)
 * and a flat list of scalar values. The flat 'List' value of
 * the existing layer is the one-branch special case, and the
 * operations here (graft / flatten / item) are the column
 * form of the tree operations — no canvas is involved at this
 * stage (案3: the column form is generalised first).
 *
 * The document form lives with the named lists
 * (lib/gpgpuNamedLists.ts: NamedTreeDef, entries with a
 * `branches` field in the same document); this module is the
 * value layer over it. Matching over branch paths reuses the
 * stage-3 matching (lib/pipelineMatching.ts) rather than
 * inventing a second pairing rule.
 */

import {
  evaluateDataMatch,
  type DataMatchMode,
  type DataMatchResult,
  type MatchBranch,
} from './pipelineMatching';
import type { NamedTreeDef } from './gpgpuNamedLists';

export interface PipelineTreeBranch {
  path: readonly number[];
  values: readonly (number | string)[];
}

export interface PipelineTree {
  branches: readonly PipelineTreeBranch[];
}

/** Lexicographic path order (shorter prefix first). */
export function compareTreePaths(
  a: readonly number[],
  b: readonly number[],
): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

export function treePathKey(path: readonly number[]): string {
  return path.join('/');
}

/** Parse an authored path parameter ('0/2/1'); null when any
 *  segment is not a non-negative integer. */
export function parseTreePath(raw: unknown): number[] | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const parts = raw.split('/').filter((s) => s.length > 0);
  if (parts.length === 0) return null;
  const out: number[] = [];
  for (const part of parts) {
    const v = Number(part);
    if (!Number.isInteger(v) || v < 0) return null;
    out.push(v);
  }
  return out;
}

/** The one-branch tree of a flat list (the legacy value as a
 *  tree, at path {0} unless another path is named). */
export function treeFromList(
  values: readonly (number | string)[],
  path: readonly number[] = [0],
): PipelineTree {
  return { branches: [{ path: [...path], values: [...values] }] };
}

/** The value-layer tree of a document definition. Branches
 *  come out in path order regardless of document order. */
export function treeFromNamedDef(def: NamedTreeDef): PipelineTree {
  const branches = def.branches
    .map((b) => ({ path: [...b.path], values: [...b.values] }))
    .sort((x, y) => compareTreePaths(x.path, y.path));
  return { branches };
}

/**
 * Graft: every item of every branch becomes its own branch,
 * addressed by the branch path extended with the item index.
 * {0}:[a,b] grafts to {0;0}:[a], {0;1}:[b].
 */
export function graftTree(tree: PipelineTree): PipelineTree {
  const out: PipelineTreeBranch[] = [];
  for (const branch of tree.branches) {
    for (let i = 0; i < branch.values.length; i++) {
      out.push({ path: [...branch.path, i], values: [branch.values[i]] });
    }
  }
  return { branches: out };
}

/**
 * Flatten: every branch's values, in path order, gathered
 * into the one branch at the named path ({0} by default).
 * flatten(graft(tree)) restores the original branch values
 * whenever the tree held a single branch.
 */
export function flattenTree(
  tree: PipelineTree,
  path: readonly number[] = [0],
): PipelineTree {
  const sorted = [...tree.branches].sort((x, y) => compareTreePaths(x.path, y.path));
  const values: (number | string)[] = [];
  for (const branch of sorted) values.push(...branch.values);
  return { branches: [{ path: [...path], values }] };
}

/** The values of the branch at exactly this path, or
 *  undefined when the tree has no such branch. */
export function treeItem(
  tree: PipelineTree,
  path: readonly number[],
): readonly (number | string)[] | undefined {
  const key = treePathKey(path);
  for (const branch of tree.branches) {
    if (treePathKey(branch.path) === key) return branch.values;
  }
  return undefined;
}

export function treeBranchCount(tree: PipelineTree): number {
  return tree.branches.length;
}

export function treeValueCount(tree: PipelineTree): number {
  let n = 0;
  for (const branch of tree.branches) n += branch.values.length;
  return n;
}

/** The branch descriptors the stage-3 matching consumes:
 *  the tree's paths as strings with their item counts. */
export function treeBranchesForMatch(tree: PipelineTree): MatchBranch[] {
  return tree.branches.map((b) => ({
    path: b.path.map((seg) => String(seg)),
    items: b.values.length,
  }));
}

/**
 * Pair the branches (and items) of two trees under the
 * stage-3 matching rule (longest / shortest / cross over
 * branch lists, with the table rewriting available through
 * evaluateDataMatch). Branches pair in path order.
 */
export function pairTreeBranches(
  a: PipelineTree,
  b: PipelineTree,
  mode: DataMatchMode,
): DataMatchResult {
  const aSorted = { branches: [...a.branches].sort((x, y) => compareTreePaths(x.path, y.path)) };
  const bSorted = { branches: [...b.branches].sort((x, y) => compareTreePaths(x.path, y.path)) };
  return evaluateDataMatch(treeBranchesForMatch(aSorted), treeBranchesForMatch(bSorted), { mode });
}

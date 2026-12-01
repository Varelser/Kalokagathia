/**
 * Data matching (WP28 stage 3b): pairing the branches of
 * two trees — or a tree and an ordered list — by rule.
 *
 * The authoring split decided for this stage
 * (wp28-stage3-placement-sheet-20261201.md §4): the basic
 * correspondence is a graph NODE (this module's
 * 'data-match' kind, collected by the compiler), and
 * string-level path rewriting lives in a correspondence
 * TABLE the node carries in its params. When a table row
 * and the node's pairing mode both claim the same branch,
 * the TABLE wins.
 *
 * A branch is a path (segment list) plus an item count.
 * Group trees produce branches through
 * branchesFromGroupTree (leaf groups are the branches,
 * their member counts the items); named lists produce one
 * branch per list. Matching pairs branches by mode, then
 * items within each branch pair by the same mode:
 *
 * - longest: the shorter side repeats its last element.
 * - shortest: both sides truncate to the shorter length.
 * - cross: every element pairs with every element.
 *
 * Order (分かれ目2: order carries meaning): with
 * preserveOrder the branches pair in document order; as a
 * set (preserveOrder false) they are sorted by path first.
 * Items inside a branch are positional and always keep
 * their order.
 *
 * Table rows rewrite a branch path of the SECOND input:
 * `match` and `replace` are '/'-joined segment patterns; a
 * '*' segment captures exactly one segment and '{n}' in
 * the replacement inserts capture n (0-based). A row whose
 * rewritten path names an existing branch of the FIRST
 * input pairs the two; a rewritten path that names
 * nothing is dropped with a note.
 */

import type { PipelineGraph } from './pipelineGraph';
import type { GpgpuGroupDef } from './gpgpuGroups';

export type DataMatchMode = 'longest' | 'shortest' | 'cross';

export const DATA_MATCH_MODES: readonly DataMatchMode[] = ['longest', 'shortest', 'cross'];

export interface MatchBranch {
  path: readonly string[];
  items: number;
}

export interface MatchTableRow {
  match: string;
  replace: string;
}

export interface DataMatchPair {
  aBranch: number;
  bBranch: number;
  aItem: number;
  bItem: number;
}

export interface DataMatchResult {
  pairs: DataMatchPair[];
  notes: string[];
}

export interface DataMatchOptions {
  mode: DataMatchMode;
  preserveOrder?: boolean;
  table?: readonly MatchTableRow[];
}

function pathKey(path: readonly string[]): string {
  return path.join('/');
}

function pairIndices(lenA: number, lenB: number, mode: DataMatchMode): [number, number][] {
  const out: [number, number][] = [];
  if (lenA === 0 || lenB === 0) return out;
  if (mode === 'cross') {
    for (let i = 0; i < lenA; i += 1) for (let j = 0; j < lenB; j += 1) out.push([i, j]);
    return out;
  }
  const n = mode === 'longest' ? Math.max(lenA, lenB) : Math.min(lenA, lenB);
  for (let i = 0; i < n; i += 1) {
    out.push([Math.min(i, lenA - 1), Math.min(i, lenB - 1)]);
  }
  return out;
}

/**
 * Apply the correspondence table to one path. Returns the
 * rewritten path when a row matches, null when none does.
 * The first matching row wins.
 */
export function rewriteMatchPath(
  path: readonly string[],
  rows: readonly MatchTableRow[],
): string[] | null {
  for (const row of rows) {
    const pattern = row.match.split('/').filter((s) => s.length > 0);
    if (pattern.length !== path.length) continue;
    const captures: string[] = [];
    let matched = true;
    for (let i = 0; i < pattern.length; i += 1) {
      if (pattern[i] === '*') {
        captures.push(path[i]);
      } else if (pattern[i] !== path[i]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    return row.replace.split('/').filter((s) => s.length > 0)
      .map((seg) => {
        const m = /^\{(\d+)\}$/.exec(seg);
        if (m) return captures[Number(m[1])] ?? seg;
        return seg;
      });
  }
  return null;
}

export function evaluateDataMatch(
  aInput: readonly MatchBranch[],
  bInput: readonly MatchBranch[],
  options: DataMatchOptions,
): DataMatchResult {
  const notes: string[] = [];
  const order = (branches: readonly MatchBranch[]): MatchBranch[] => {
    const copy = [...branches];
    if (!options.preserveOrder) {
      copy.sort((x, y) => pathKey(x.path).localeCompare(pathKey(y.path)));
    }
    return copy;
  };
  const a = order(aInput);
  const b = order(bInput);
  // Indices in the result refer to the ORDERED lists.
  const pairs: DataMatchPair[] = [];
  const emitBranchPair = (ai: number, bi: number) => {
    for (const [ia, ib] of pairIndices(a[ai].items, b[bi].items, options.mode)) {
      pairs.push({ aBranch: ai, bBranch: bi, aItem: ia, bItem: ib });
    }
  };

  const consumedA = new Set<number>();
  const consumedB = new Set<number>();
  const table = options.table ?? [];
  if (table.length > 0) {
    const aByPath = new Map<string, number>();
    a.forEach((branch, i) => {
      if (!aByPath.has(pathKey(branch.path))) aByPath.set(pathKey(branch.path), i);
    });
    b.forEach((branch, bi) => {
      const rewritten = rewriteMatchPath(branch.path, table);
      if (rewritten === null) return;
      const ai = aByPath.get(pathKey(rewritten));
      if (ai === undefined) {
        notes.push(`table target ${pathKey(rewritten)} names no branch of the first input; pair dropped`);
        return;
      }
      if (consumedA.has(ai) || consumedB.has(bi)) {
        notes.push(`table pair for ${pathKey(branch.path)} collides with an earlier table pair; dropped`);
        return;
      }
      consumedA.add(ai);
      consumedB.add(bi);
      emitBranchPair(ai, bi);
    });
  }

  const restA = a.map((_, i) => i).filter((i) => !consumedA.has(i));
  const restB = b.map((_, i) => i).filter((i) => !consumedB.has(i));
  for (const [ra, rb] of pairIndices(restA.length, restB.length, options.mode)) {
    emitBranchPair(restA[ra], restB[rb]);
  }
  return { pairs, notes };
}

/**
 * The branches of a group tree: one branch per LEAF group
 * (a group with no children), its path the ancestor chain
 * of group ids from the root, its items the member count
 * supplied by the caller (0 when unknown).
 */
export function branchesFromGroupTree(
  defs: readonly GpgpuGroupDef[],
  memberCounts: ReadonlyMap<string, number> = new Map(),
): MatchBranch[] {
  const byId = new Map(defs.map((d) => [d.id, d]));
  const childCount = new Map<string, number>();
  for (const d of defs) {
    if (d.parentId && byId.has(d.parentId)) {
      childCount.set(d.parentId, (childCount.get(d.parentId) ?? 0) + 1);
    }
  }
  const branches: MatchBranch[] = [];
  for (const d of defs) {
    if ((childCount.get(d.id) ?? 0) > 0) continue;
    const path: string[] = [];
    let cur: GpgpuGroupDef | undefined = d;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      path.unshift(cur.id);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    branches.push({ path, items: memberCounts.get(d.id) ?? 0 });
  }
  return branches;
}

// ---------------------------------------------------------------------------
// Graph collection (compiler-facing)
// ---------------------------------------------------------------------------

export interface PipelineMatchNodeBinding {
  nodeId: string;
  mode: DataMatchMode;
  preserveOrder: boolean;
  table: MatchTableRow[];
}

export interface PipelineMatchNodeIssue {
  nodeId: string;
  reason: string;
}

export function parseMatchTableRows(raw: unknown): MatchTableRow[] | null {
  if (!Array.isArray(raw)) return null;
  const rows: MatchTableRow[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') return null;
    const rec = entry as Record<string, unknown>;
    if (typeof rec.match !== 'string' || typeof rec.replace !== 'string') return null;
    rows.push({ match: rec.match, replace: rec.replace });
  }
  return rows;
}

/**
 * Collect and validate the data-match nodes of a graph.
 * Invalid mode / table shapes are issues, never guesses.
 */
export function collectPipelineMatchNodes(
  graph: PipelineGraph,
): { bindings: PipelineMatchNodeBinding[]; issues: PipelineMatchNodeIssue[] } {
  const bindings: PipelineMatchNodeBinding[] = [];
  const issues: PipelineMatchNodeIssue[] = [];
  for (const node of graph.nodes) {
    if (node.kind !== 'data-match') continue;
    const params = node.params ?? {};
    const mode = typeof params.mode === 'string' ? params.mode : 'longest';
    if (!(DATA_MATCH_MODES as readonly string[]).includes(mode)) {
      issues.push({ nodeId: node.id, reason: 'data-match-invalid-mode' });
      continue;
    }
    let table: MatchTableRow[] = [];
    if (params.table !== undefined) {
      const parsed = parseMatchTableRows(params.table);
      if (parsed === null) {
        issues.push({ nodeId: node.id, reason: 'data-match-invalid-table' });
        continue;
      }
      table = parsed;
    }
    bindings.push({
      nodeId: node.id,
      mode: mode as DataMatchMode,
      preserveOrder: params.preserveOrder !== false,
      table,
    });
  }
  return { bindings, issues };
}

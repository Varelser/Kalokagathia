import { staticCheckScript } from './gpgpuScriptBake';
import {
  isExtensionReferenced,
  type ExtensionItem,
  type ExtensionRecord,
} from './gpgpuExtensionStore';
import type { PipelineGraphNode } from './pipelineGraph';

/**
 * Procedural extension connection (EXT-4, EXT-METHOD-DESIGN):
 * a registered script-operator package's items become pipeline
 * `script` nodes (the G1 vocabulary) — nothing more. Execution
 * stays exactly where it already lives: the script-bake route
 * at authoring time, inside its existing containment. This
 * module adds no execution path; it lists what may be taken
 * in and builds the node for a chosen item.
 *
 * Discipline, mirroring the script node's own folding rules:
 * an item whose source fails the house static check is never
 * turned into a node and never silently dropped — it is
 * reported with its reason. Values are never fabricated: a
 * node without a baked result folds as script-not-baked
 * downstream, exactly like a hand-authored one.
 */

export interface ExtensionScriptNodeEntry {
  extensionId: string;
  itemName: string;
  code: string;
  /** Baked numeric result riding the item, when present. */
  result?: number[];
}

export interface ExtensionScriptNodeProblem {
  extensionId: string;
  itemName: string;
  error: string;
}

function itemCode(item: ExtensionItem): string | null {
  if (typeof item.data !== 'object' || item.data === null || Array.isArray(item.data)) return null;
  const code = (item.data as Record<string, unknown>).code;
  return typeof code === 'string' && code.length > 0 ? code : null;
}

function itemResult(item: ExtensionItem): number[] | undefined {
  if (typeof item.data !== 'object' || item.data === null || Array.isArray(item.data)) return undefined;
  const result = (item.data as Record<string, unknown>).result;
  if (!Array.isArray(result)) return undefined;
  if (result.some((v) => typeof v !== 'number' || !Number.isFinite(v))) return undefined;
  return result as number[];
}

/** Why an item cannot be taken in, or null when it can. The
 *  static check is the script-bake house's own — the same one
 *  the pipeline folding applies. */
export function extensionScriptItemIssue(item: ExtensionItem): string | null {
  const code = itemCode(item);
  if (code === null) return 'item data must be an object with a non-empty string "code"';
  const check = staticCheckScript(code);
  if (!check.ok) return check.error ?? 'static check failed';
  return null;
}

/**
 * The take-in list over the store: referenced records only
 * (master on AND enabled — design D4b), kind script-operator
 * only. Entries are the items that pass; problems are the
 * items that do not, with reasons.
 */
export function listExtensionScriptNodes(
  records: readonly ExtensionRecord[],
  masterEnabled: boolean,
): { entries: ExtensionScriptNodeEntry[]; problems: ExtensionScriptNodeProblem[] } {
  const entries: ExtensionScriptNodeEntry[] = [];
  const problems: ExtensionScriptNodeProblem[] = [];
  for (const record of records) {
    if (record.manifest.kind !== 'script-operator') continue;
    if (!isExtensionReferenced(record, masterEnabled)) continue;
    for (const item of record.items) {
      const issue = extensionScriptItemIssue(item);
      if (issue !== null) {
        problems.push({ extensionId: record.manifest.id, itemName: item.name, error: issue });
        continue;
      }
      entries.push({
        extensionId: record.manifest.id,
        itemName: item.name,
        code: itemCode(item) as string,
        result: itemResult(item),
      });
    }
  }
  return { entries, problems };
}

/** Build the pipeline node for one entry. The node id is the
 *  caller's to choose (graph documents own their ids); the
 *  label keeps the item name, and the origin extension rides
 *  in params so a saved graph stays traceable. */
export function buildScriptNodeFromExtensionEntry(
  entry: ExtensionScriptNodeEntry,
  nodeId: string,
): PipelineGraphNode {
  const params: Record<string, unknown> = { code: entry.code, extensionId: entry.extensionId };
  if (entry.result) params.result = entry.result;
  return { id: nodeId, kind: 'script', label: entry.itemName, enabled: true, params };
}

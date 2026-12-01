/**
 * Pipeline group assets (node bundle, reuse grammar):
 * named, versioned subgraphs — in this grammar's group
 * form, the cluster (lib/pipelineGraph.ts: a cluster node
 * embeds a subgraph and declares its ports through
 * boundary nodes) — held as ONE entity document under the
 * designer section's management.
 *
 * Reuse is by COPY (the placement sheet's first-stage
 * decision): importing an asset inserts a new cluster node
 * whose embedded graph is a deep copy of the asset's, with
 * a provenance note (params.provenance = { asset, version })
 * recording where the copy came from. The inserted node is
 * then an ordinary part of the graph — later edits to the
 * asset never propagate into it, and the graph never
 * depends on the asset's version. A live-reference form is
 * explicitly NOT part of this stage.
 *
 * Saving reads the selected cluster node's embedded graph
 * into the asset document; saving under an existing name
 * replaces the body and bumps that asset's version.
 *
 * The document format carries a version (`v: 1`) and the
 * parse is tolerant (the entity keys' discipline): an
 * asset whose embedded graph does not validate is dropped,
 * never a throw.
 */
import {
  validatePipelineGraph,
  type PipelineGraph,
  type PipelineGraphNode,
} from './pipelineGraph';
import { addPipelineNode } from './pipelineCanvas';

export const GROUP_ASSET_FORMAT_VERSION = 1;
export const GROUP_ASSET_MAX_ASSETS = 32;

export interface GroupAssetDef {
  name: string;
  /** The asset's own version: 1 at first save, +1 on every
   *  re-save under the same name. Recorded in the
   *  provenance note of every imported copy. */
  version: number;
  /** The subgraph (the cluster's embedded document). */
  graph: PipelineGraph;
}

export interface GroupAssetDocument {
  v: number;
  assets: GroupAssetDef[];
}

const emptyDocument = (): GroupAssetDocument => ({ v: GROUP_ASSET_FORMAT_VERSION, assets: [] });

export function sanitizeGroupAsset(raw: unknown): GroupAssetDef | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || r.name.length === 0) return null;
  const validated = validatePipelineGraph(r.graph);
  if (!validated.ok) return null;
  const version = typeof r.version === 'number' && Number.isFinite(r.version) && r.version >= 1
    ? Math.floor(r.version)
    : 1;
  return { name: r.name.slice(0, 80), version, graph: validated.graph };
}

/** Parse the entity key's document. An absent /
 *  unparseable document resolves to the empty document. A
 *  bare array is also accepted as the asset list. */
export function parseGroupAssets(data: string | null | undefined): GroupAssetDocument {
  if (!data) return emptyDocument();
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return emptyDocument();
  }
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).assets)
      ? ((raw as Record<string, unknown>).assets as unknown[])
      : null);
  if (!list) return emptyDocument();
  const assets: GroupAssetDef[] = [];
  for (const item of list) {
    const def = sanitizeGroupAsset(item);
    if (def && !assets.some((a) => a.name === def.name)) assets.push(def);
    if (assets.length >= GROUP_ASSET_MAX_ASSETS) break;
  }
  return { v: GROUP_ASSET_FORMAT_VERSION, assets };
}

export function serializeGroupAssets(doc: { v: number; assets: readonly GroupAssetDef[] }): string {
  if (doc.assets.length === 0) return '';
  return JSON.stringify({
    v: GROUP_ASSET_FORMAT_VERSION,
    assets: doc.assets.map((a) => ({
      name: a.name,
      version: a.version,
      graph: JSON.parse(JSON.stringify(a.graph)) as PipelineGraph,
    })),
  });
}

/**
 * Save a subgraph as an asset: a new name starts at
 * version 1; an existing name has its body replaced and
 * its version bumped. Returns the new document, or null
 * when the asset cap is reached by a new name.
 */
export function upsertGroupAsset(
  doc: GroupAssetDocument,
  name: string,
  graph: PipelineGraph,
): GroupAssetDocument | null {
  const validated = validatePipelineGraph(JSON.parse(JSON.stringify(graph)) as unknown);
  if (!validated.ok) return null;
  const cleanName = name.slice(0, 80);
  const existing = doc.assets.find((a) => a.name === cleanName);
  if (existing) {
    return {
      v: GROUP_ASSET_FORMAT_VERSION,
      assets: doc.assets.map((a) => (a.name === cleanName
        ? { name: cleanName, version: a.version + 1, graph: validated.graph }
        : a)),
    };
  }
  if (doc.assets.length >= GROUP_ASSET_MAX_ASSETS) return null;
  return {
    v: GROUP_ASSET_FORMAT_VERSION,
    assets: [...doc.assets, { name: cleanName, version: 1, graph: validated.graph }],
  };
}

export function removeGroupAsset(doc: GroupAssetDocument, name: string): GroupAssetDocument {
  return { v: GROUP_ASSET_FORMAT_VERSION, assets: doc.assets.filter((a) => a.name !== name) };
}

/** The provenance note an imported copy carries. */
export function groupAssetProvenance(node: PipelineGraphNode): { asset: string; version: number } | null {
  if (node.kind !== 'cluster') return null;
  const raw = node.params?.provenance;
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.asset !== 'string' || typeof r.version !== 'number') return null;
  return { asset: r.asset, version: r.version };
}

/**
 * Import an asset into a graph BY COPY: a new cluster node
 * whose embedded graph is a deep copy of the asset's, with
 * the provenance note in its params. Returns the insertion
 * (addPipelineNode's discipline: null for a full graph).
 */
export function instantiateGroupAsset(
  graph: PipelineGraph,
  asset: GroupAssetDef,
): { graph: PipelineGraph; node: PipelineGraphNode } | null {
  const copy = JSON.parse(JSON.stringify(asset.graph)) as PipelineGraph;
  return addPipelineNode(graph, 'cluster', {
    label: asset.name,
    params: {
      graph: copy,
      provenance: { asset: asset.name, version: asset.version },
    },
  });
}

/** The subgraph a graph node stands for as an asset body:
 *  the embedded graph of a cluster node, else null. */
export function groupAssetGraphOfNode(node: PipelineGraphNode): PipelineGraph | null {
  if (node.kind !== 'cluster') return null;
  const raw = node.params?.graph;
  if (!raw || typeof raw !== 'object') return null;
  const validated = validatePipelineGraph(raw);
  return validated.ok ? validated.graph : null;
}

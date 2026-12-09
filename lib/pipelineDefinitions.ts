/**
 * Pipeline graph definitions (unit GRAPH-SURFACE): named,
 * versioned WHOLE graph definitions — the save / share
 * side of the authoring surface. The current graph
 * document (entity key gpgpuPipelineGraph) holds the one
 * graph being edited; this module's document, held under
 * the entity key gpgpuPipelineGraphDefinitions, holds the
 * named library beside it.
 *
 * The discipline mirrors the group-asset document
 * (lib/pipelineGroupAssets.ts): a versioned document
 * (`v: 1`), a tolerant parse (a definition whose graph
 * does not validate is dropped, never a throw), a cap,
 * and a version that starts at 1 and bumps on every
 * re-save under the same name.
 *
 * Loading a definition replaces the current graph through
 * the ordinary save path (the canvas section commits the
 * stored graph like any other edit); nothing here writes
 * config. Sharing rides the existing carriage: the
 * definitions document is an ordinary config entity, so
 * share links and presets carry it unchanged.
 */
import {
  validatePipelineGraph,
  type PipelineGraph,
} from './pipelineGraph';

export const PIPELINE_DEFINITION_FORMAT_VERSION = 1;
export const PIPELINE_DEFINITION_MAX_DEFINITIONS = 32;

export interface PipelineDefinitionDef {
  name: string;
  /** The definition's own version: 1 at first save, +1 on
   *  every re-save under the same name. */
  version: number;
  /** The whole graph document as saved. */
  graph: PipelineGraph;
}

export interface PipelineDefinitionDocument {
  v: number;
  definitions: PipelineDefinitionDef[];
}

const emptyDocument = (): PipelineDefinitionDocument => ({
  v: PIPELINE_DEFINITION_FORMAT_VERSION,
  definitions: [],
});

export function sanitizePipelineDefinition(raw: unknown): PipelineDefinitionDef | null {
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
 *  bare array is also accepted as the definition list. */
export function parsePipelineDefinitions(
  data: string | null | undefined,
): PipelineDefinitionDocument {
  if (!data) return emptyDocument();
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return emptyDocument();
  }
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).definitions)
      ? ((raw as Record<string, unknown>).definitions as unknown[])
      : null);
  if (!list) return emptyDocument();
  const definitions: PipelineDefinitionDef[] = [];
  for (const item of list) {
    const def = sanitizePipelineDefinition(item);
    if (def && !definitions.some((d) => d.name === def.name)) definitions.push(def);
    if (definitions.length >= PIPELINE_DEFINITION_MAX_DEFINITIONS) break;
  }
  return { v: PIPELINE_DEFINITION_FORMAT_VERSION, definitions };
}

export function serializePipelineDefinitions(
  doc: { v: number; definitions: readonly PipelineDefinitionDef[] },
): string {
  if (doc.definitions.length === 0) return '';
  return JSON.stringify({
    v: PIPELINE_DEFINITION_FORMAT_VERSION,
    definitions: doc.definitions.map((d) => ({
      name: d.name,
      version: d.version,
      graph: JSON.parse(JSON.stringify(d.graph)) as PipelineGraph,
    })),
  });
}

/**
 * Save a graph as a definition: a new name starts at
 * version 1; an existing name has its body replaced and
 * its version bumped. Returns the new document, or null
 * when the graph does not validate or the definition cap
 * is reached by a new name.
 */
export function upsertPipelineDefinition(
  doc: PipelineDefinitionDocument,
  name: string,
  graph: PipelineGraph,
): PipelineDefinitionDocument | null {
  const validated = validatePipelineGraph(JSON.parse(JSON.stringify(graph)) as unknown);
  if (!validated.ok) return null;
  const cleanName = name.slice(0, 80);
  if (cleanName.length === 0) return null;
  const existing = doc.definitions.find((d) => d.name === cleanName);
  if (existing) {
    return {
      v: PIPELINE_DEFINITION_FORMAT_VERSION,
      definitions: doc.definitions.map((d) => (d.name === cleanName
        ? { name: cleanName, version: d.version + 1, graph: validated.graph }
        : d)),
    };
  }
  if (doc.definitions.length >= PIPELINE_DEFINITION_MAX_DEFINITIONS) return null;
  return {
    v: PIPELINE_DEFINITION_FORMAT_VERSION,
    definitions: [...doc.definitions, { name: cleanName, version: 1, graph: validated.graph }],
  };
}

export function removePipelineDefinition(
  doc: PipelineDefinitionDocument,
  name: string,
): PipelineDefinitionDocument {
  return {
    v: PIPELINE_DEFINITION_FORMAT_VERSION,
    definitions: doc.definitions.filter((d) => d.name !== name),
  };
}

/** The stored graph of a named definition (a deep copy),
 *  or null when the name is unknown. */
export function pipelineDefinitionGraph(
  doc: PipelineDefinitionDocument,
  name: string,
): PipelineGraph | null {
  const def = doc.definitions.find((d) => d.name === name);
  if (!def) return null;
  return JSON.parse(JSON.stringify(def.graph)) as PipelineGraph;
}

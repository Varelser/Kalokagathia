/**
 * Module stack (unit MODULE-STACK): the emission stage's
 * composition as an ordered, enable-flagged list of module
 * references, held in the `gpgpuModuleStack` entity key
 * ('' = no stack = the legacy fixed composition,
 * bit-identical).
 *
 * The modules are references to the emission parts that
 * already exist — the stack never re-implements a part:
 *
 *   source       the emission sources (cloud / path / mask
 *                gate) resolved with the emission source
 *   distribution the distribution layer over the shape law
 *   transform    the emitter transform
 *   deform       the deform stack over the final point
 *   emitter-list the emitter list (and its source clouds)
 *   crowd        the crowd populate plan
 *
 * Consumption (at the emission resolution in
 * components/useGpgpuRuntime.ts, where the bake's emit
 * options are assembled): while a stack is authored, it IS
 * the composition — a stage whose module is unlisted or
 * disabled resolves off at assembly, whatever its own keys
 * say. The stack never turns a part ON by itself: a listed,
 * enabled module still needs its own keys to stand. With
 * no stack, every stage resolves exactly as before.
 *
 * The order is authored and preserved in the document
 * (the panel edits it; 案3's later canvas stage will read
 * it). The bake loop's internal stage order is semantic
 * (distribution works in shape space, the transform places
 * the emitter, deform works on the final point), so the
 * stack's order does not re-sequence the loop today — the
 * enablement is what the resolution consumes.
 */

export type ModuleStackId = 'source' | 'distribution' | 'transform' | 'deform' | 'emitter-list' | 'crowd';

export interface ModuleStackEntry {
  id: ModuleStackId;
  enabled: boolean;
}

export const MODULE_STACK_IDS: readonly ModuleStackId[] = [
  'source', 'distribution', 'transform', 'deform', 'emitter-list', 'crowd',
];

export const MODULE_STACK_LABELS: Readonly<Record<ModuleStackId, string>> = {
  source: 'Emission Source',
  distribution: 'Distribution',
  transform: 'Emitter Transform',
  deform: 'Deform Stack',
  'emitter-list': 'Emitter List',
  crowd: 'Crowd Populate',
};

export const MODULE_STACK_MAX_CHARS = 20_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseModuleStack(data: string | null | undefined): ModuleStackEntry[] {
  if (typeof data !== 'string' || data.length === 0) return [];
  if (data.length > MODULE_STACK_MAX_CHARS) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.modules)) return [];
  const out: ModuleStackEntry[] = [];
  const seen = new Set<string>();
  for (const raw of parsed.modules) {
    if (!isRecord(raw)) continue;
    if (!MODULE_STACK_IDS.includes(raw.id as ModuleStackId)) continue;
    if (seen.has(raw.id as string)) continue;
    seen.add(raw.id as string);
    out.push({ id: raw.id as ModuleStackId, enabled: raw.enabled !== false });
  }
  return out;
}

export function serializeModuleStack(entries: readonly ModuleStackEntry[] | null | undefined): string {
  if (!entries || entries.length === 0) return '';
  const valid = parseModuleStack(JSON.stringify({ modules: entries }));
  if (valid.length === 0) return '';
  const text = JSON.stringify({ modules: valid });
  return text.length > MODULE_STACK_MAX_CHARS ? '' : text;
}

export interface ResolvedModuleStack {
  entries: readonly ModuleStackEntry[];
  /** The modules that take part in the composition. */
  enabled: ReadonlySet<ModuleStackId>;
}

/** Null while no stack is authored (the legacy fixed
 *  composition). */
export function resolveModuleStack(data: string | null | undefined): ResolvedModuleStack | null {
  const entries = parseModuleStack(data);
  if (entries.length === 0) return null;
  return {
    entries,
    enabled: new Set(entries.filter((e) => e.enabled).map((e) => e.id)),
  };
}

/** Whether a stage takes part: always true with no stack. */
export function moduleStageEnabled(stack: ResolvedModuleStack | null, id: ModuleStackId): boolean {
  return stack === null || stack.enabled.has(id);
}

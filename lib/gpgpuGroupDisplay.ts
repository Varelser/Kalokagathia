/**
 * Group display rules (family 7 remainder, unit GROUP-DISPLAY):
 * per-group visibility and colour, authored on the group
 * definition itself (the `display` field of GpgpuGroupDef,
 * riding gpgpuGroupsData — no new config key).
 *
 * The resolution mirrors the crowd behaviour supply's shape:
 * membership comes from the shared group evaluator over the
 * pristine attribute bake, and the result is baked CPU-side
 * into a dedicated RGBA texture the points draw samples —
 * slot 3 of the attribute texture already has owners (the
 * referenced group's gate bake and, while rules are
 * effective, the particle-rule engine), and a composed
 * multi-group result does not fit a single channel anyway.
 *
 * Encoding of the bake (one texel per particle):
 *   rgb — the resolved colour override, or the sentinel
 *         (-1, -1, -1) when no member group colours the
 *         particle;
 *   a   — 1 when the particle stays visible, 0 when any
 *         member group's effective rule hides it.
 * A particle in no group with a display rule keeps the
 * neutral texel (sentinel colour, a = 1), so the draw is
 * untouched for it.
 *
 * Composition (placement sheet 2026-12-06, decisions 2-4):
 *   - hierarchy: a group's effective rule inherits per field
 *     from its nearest ancestor that authors the field;
 *   - visibility composes by AND across the groups a
 *     particle belongs to (one effective "hidden" hides it);
 *   - colour composes by authoring order: the last member
 *     group with an effective colour wins;
 *   - in the draw, an authored colour takes precedence over
 *     the single-reference Group Color for that particle.
 */
import {
  evaluateGpgpuGroup,
  parseGpgpuGroups,
  GPGPU_GROUP_TREE_MAX_DEPTH,
  type GpgpuGroupDef,
  type GpgpuGroupDisplayRule,
} from './gpgpuGroups';

/** The config slice the supply reads. */
export interface GroupDisplaySupplyConfig {
  gpgpuGroupsData?: string;
}

/** Parse an authored '#rrggbb' colour into 0..1 rgb, or null
 *  when the text is not exactly that shape. */
export function parseGroupDisplayColor(color: string): [number, number, number] | null {
  const m = /^#([0-9a-fA-F]{6})$/.exec(color);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/**
 * The effective display rule of one group: its own authored
 * fields win; each missing field is inherited from the
 * nearest ancestor (via parentId) that authors it. The walk
 * is cycle-safe and bounded by the tree depth cap. Returns
 * null when neither the group nor any ancestor authors a
 * display rule.
 */
export function effectiveGroupDisplay(
  defs: ReadonlyArray<GpgpuGroupDef>,
  def: GpgpuGroupDef,
): GpgpuGroupDisplayRule | null {
  let visible: boolean | undefined;
  let color: string | undefined;
  const byId = new Map(defs.map((d) => [d.id, d]));
  const seen = new Set<string>();
  let cur: GpgpuGroupDef | undefined = def;
  for (let depth = 0; cur && depth <= GPGPU_GROUP_TREE_MAX_DEPTH; depth++) {
    if (seen.has(cur.id)) break;
    seen.add(cur.id);
    if (cur.display) {
      if (visible === undefined && cur.display.visible !== undefined) visible = cur.display.visible;
      if (color === undefined && cur.display.color !== undefined) color = cur.display.color;
      if (visible !== undefined && color !== undefined) break;
    }
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  if (visible === undefined && color === undefined) return null;
  const out: GpgpuGroupDisplayRule = {};
  if (visible !== undefined) out.visible = visible;
  if (color !== undefined) out.color = color;
  return out;
}

/** The groups whose effective display rule is non-empty, in
 *  authoring order, with the resolved rule attached. */
export function groupDisplayAssignments(
  config: GroupDisplaySupplyConfig,
): Array<{ groupId: string; rule: GpgpuGroupDisplayRule }> {
  const defs = parseGpgpuGroups(config.gpgpuGroupsData ?? '');
  const out: Array<{ groupId: string; rule: GpgpuGroupDisplayRule }> = [];
  for (const def of defs) {
    const rule = effectiveGroupDisplay(defs, def);
    if (rule) out.push({ groupId: def.id, rule });
  }
  return out;
}

/** Whether the display supply stands at all: at least one
 *  group with an effective display rule. Otherwise no bake
 *  is built and the draw is the legacy one. */
export function groupDisplaySupplyStands(config: GroupDisplaySupplyConfig): boolean {
  return groupDisplayAssignments(config).length > 0;
}

/**
 * The display bake over the attribute data (RGBA
 * interleaved, `count` particles): visibility ANDs across
 * member groups, colour takes the last member group's
 * effective colour in authoring order. Returns null when
 * the supply does not stand.
 */
export function buildGroupDisplayData(
  config: GroupDisplaySupplyConfig,
  attrData: Float32Array,
  count: number,
): Float32Array | null {
  const assignments = groupDisplayAssignments(config);
  if (assignments.length === 0) return null;
  const defs = parseGpgpuGroups(config.gpgpuGroupsData ?? '');
  const memberships = assignments.map((a) => evaluateGpgpuGroup(defs, a.groupId, attrData, count));
  const out = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    let visible = true;
    let r = -1, g = -1, b = -1;
    for (let k = 0; k < assignments.length; k++) {
      const membership = memberships[k];
      if (!membership || membership[i] !== 1) continue;
      const rule = assignments[k].rule;
      if (rule.visible === false) visible = false;
      if (rule.color !== undefined) {
        const rgb = parseGroupDisplayColor(rule.color);
        if (rgb) { r = rgb[0]; g = rgb[1]; b = rgb[2]; }
      }
    }
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = visible ? 1 : 0;
  }
  return out;
}

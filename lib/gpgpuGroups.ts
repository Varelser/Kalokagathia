/**
 * Named particle groups (Phase CV — generic group retention).
 *
 * Until Phase AK the app had exactly one group: an unnamed live
 * predicate over one attribute slot, feeding only the velocity
 * force gate. Phase CV generalises that into a small library of
 * NAMED groups, following the three rulings made when the phase
 * was approved:
 *
 *  1. Definitions live in ONE serialised config key
 *     (`gpgpuGroupsData`, a JSON string; empty = no groups, which
 *     keeps the default configuration bit-identical). The force
 *     gate selects a group through the flat `gpgpuGroupRef` key;
 *     an empty ref keeps the legacy Phase AK predicate path
 *     exactly as before.
 *  2. Share links carry predicate definitions only. Frozen
 *     snapshots (and composites that depend on them) are dropped
 *     by `filterGpgpuGroupsForLink` at link-encode time; they
 *     persist in local saves and user presets.
 *  3. The first consumer is the existing force gate: when a ref
 *     is set, the gate samples a per-particle membership texture
 *     baked on the CPU from the same attribute data the legacy
 *     predicate reads, so predicate groups agree with
 *     `groupMembership` bit for bit.
 *
 * A group source is one of:
 *  - predicate: a live range test over one attribute slot
 *    (slot / mode / low / high / invert — the Phase AK shape);
 *  - snapshot: a frozen member list ("retention" — the members
 *    stay even when attribute values move afterwards), stored as
 *    base64 little-endian Uint32 indices into the attribute
 *    texture's particle order;
 *  - composite: the union or intersection of two other groups
 *    (which may themselves be composites of predicates).
 */

import { groupMembership, type AttrGroupMode } from './gpgpuAttributes';
import { PARTICLE_LIFE_MAX_SPECIES } from './gpgpuParticleLife';

export interface GpgpuGroupPredicate {
  slot: number;
  mode: AttrGroupMode;
  low: number;
  high: number;
  invert: boolean;
}

export type GpgpuGroupSource =
  | { kind: 'predicate'; predicate: GpgpuGroupPredicate }
  | { kind: 'snapshot'; indicesB64: string }
  | { kind: 'composite'; a: string; b: string; op: 'union' | 'intersection' };

export interface GpgpuGroupDisplayRule {
  /** Visibility opinion: true = members stay visible,
   *  false = members are hidden. Absent = no opinion. */
  visible?: boolean;
  /** Colour override for members, '#rrggbb'. Absent = no
   *  opinion. */
  color?: string;
}

export interface GpgpuGroupDef {
  id: string;
  name: string;
  source: GpgpuGroupSource;
  /** Parent group id (WP28 stage 2: group hierarchy). Absent =
   *  a top-level group — the backward-compatible reading for
   *  every definition written before the hierarchy existed.
   *  No new config key: the field rides gpgpuGroupsData. */
  parentId?: string;
  /** Crowd unit 2: the behaviour state this group assigns
   *  to its members — a state name in the crowd behaviour
   *  definition (lib/gpgpuCrowdBehavior.ts). Absent = no
   *  assignment. Rides gpgpuGroupsData like parentId. */
  behaviorState?: string;
  /** Particle materials (bundle8 section 6-31, unit PM-2): the
   *  id of the particle material definition (the
   *  gpgpuParticleMaterials key) assigned to this group.
   *  Absent = no assignment. Rides gpgpuGroupsData like
   *  parentId. */
  materialId?: string;
  /** Group force house (unit U2-2): the Particle Life
   *  species index this group acts as in the species-pair
   *  force tables (lib/gpgpuGroupForce.ts). Absent = the
   *  group takes no part in force relations. Rides
   *  gpgpuGroupsData like parentId. */
  particleLifeSpecies?: number;
  /** Group display rules (family 7 remainder): this group's
   *  visibility / colour opinions for its members, resolved
   *  per particle by lib/gpgpuGroupDisplay.ts (hierarchy
   *  inheritance per field, visibility AND, colour last
   *  wins). Absent = no display rule. Rides gpgpuGroupsData
   *  like parentId. */
  display?: GpgpuGroupDisplayRule;
}

/** Hard caps so a pasted or corrupted payload cannot grow the
 *  config without bound. A snapshot of every particle in the
 *  largest texture (512² indices ≈ 1 MB raw ≈ 1.4 MB base64)
 *  fits under the char cap; typical groups are far smaller. */
export const GPGPU_GROUPS_MAX_DEFS = 16;
export const GPGPU_GROUPS_MAX_CHARS = 2_000_000;

const GROUP_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const GROUP_MODES: ReadonlyArray<AttrGroupMode> = ['below', 'above', 'band'];

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function parsePredicate(raw: unknown): GpgpuGroupPredicate | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (!isFiniteNumber(p.slot) || Math.round(p.slot) !== p.slot || p.slot < 0 || p.slot > 3) return null;
  if (!GROUP_MODES.includes(p.mode as AttrGroupMode)) return null;
  if (!isFiniteNumber(p.low) || !isFiniteNumber(p.high)) return null;
  return {
    slot: p.slot,
    mode: p.mode as AttrGroupMode,
    low: Math.max(0, Math.min(1, p.low)),
    high: Math.max(0, Math.min(1, p.high)),
    invert: p.invert === true,
  };
}

function parseSource(raw: unknown): GpgpuGroupSource | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (s.kind === 'predicate') {
    const predicate = parsePredicate(s.predicate);
    return predicate ? { kind: 'predicate', predicate } : null;
  }
  if (s.kind === 'snapshot') {
    if (typeof s.indicesB64 !== 'string' || s.indicesB64.length === 0) return null;
    if (!/^[A-Za-z0-9+/=]+$/.test(s.indicesB64)) return null;
    return { kind: 'snapshot', indicesB64: s.indicesB64 };
  }
  if (s.kind === 'composite') {
    if (typeof s.a !== 'string' || typeof s.b !== 'string') return null;
    if (!GROUP_ID_RE.test(s.a) || !GROUP_ID_RE.test(s.b)) return null;
    if (s.op !== 'union' && s.op !== 'intersection') return null;
    return { kind: 'composite', a: s.a, b: s.b, op: s.op };
  }
  return null;
}

/** HOTSPOT-04 memoization: parseGpgpuGroups is a pure function of
 *  its input string, and render-path callers re-parse the same
 *  gpgpuGroupsData string many times per render. Results are
 *  cached by the exact input string (LRU, bounded — see
 *  GPGPU_GROUPS_PARSE_CACHE_MAX). Callers must treat the returned
 *  definitions as read-only, as they already do. */
export const GPGPU_GROUPS_PARSE_CACHE_MAX = 32;
const parseCache = new Map<string, GpgpuGroupDef[]>();
export const parseGpgpuGroupsCacheStats = { hits: 0, misses: 0 };

/**
 * Parse the serialised key into validated definitions. Anything
 * malformed is dropped quietly (the config must never crash the
 * app); duplicate ids keep the first definition.
 */
export function parseGpgpuGroups(data: string): GpgpuGroupDef[] {
  if (!data) return [];
  const hit = parseCache.get(data);
  if (hit) {
    parseCache.delete(data);
    parseCache.set(data, hit);
    parseGpgpuGroupsCacheStats.hits += 1;
    return hit;
  }
  parseGpgpuGroupsCacheStats.misses += 1;
  const out = parseGpgpuGroupsUncached(data);
  if (parseCache.size >= GPGPU_GROUPS_PARSE_CACHE_MAX) {
    const oldest = parseCache.keys().next().value;
    if (oldest !== undefined) parseCache.delete(oldest);
  }
  parseCache.set(data, out);
  return out;
}

function parseGpgpuGroupsUncached(data: string): GpgpuGroupDef[] {
  if (!data) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: GpgpuGroupDef[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= GPGPU_GROUPS_MAX_DEFS) break;
    if (!item || typeof item !== 'object') continue;
    const d = item as Record<string, unknown>;
    if (typeof d.id !== 'string' || !GROUP_ID_RE.test(d.id) || seen.has(d.id)) continue;
    const source = parseSource(d.source);
    if (!source) continue;
    seen.add(d.id);
    const def: GpgpuGroupDef = {
      id: d.id,
      name: typeof d.name === 'string' && d.name.length > 0 ? d.name.slice(0, 80) : d.id,
      source,
    };
    // WP28 stage 2: a parent reference is kept only when it is
    // a well-formed id other than the definition's own. Deeper
    // checks (unknown parent, cycles, caps) live in
    // validateGroupHierarchy — parse stays permissive, as with
    // the rest of this key.
    if (typeof d.parentId === 'string' && GROUP_ID_RE.test(d.parentId) && d.parentId !== d.id) {
      def.parentId = d.parentId;
    }
    if (typeof d.behaviorState === 'string' && d.behaviorState.length > 0) {
      def.behaviorState = d.behaviorState.slice(0, 40);
    }
    if (typeof d.materialId === 'string' && GROUP_ID_RE.test(d.materialId)) {
      def.materialId = d.materialId;
    }
    // Unit U2-2: the species assignment is kept only as an
    // integer inside the Particle Life species range —
    // anything else assigns nothing, like the rest of this
    // key's lenient repairs.
    if (typeof d.particleLifeSpecies === 'number' && Number.isInteger(d.particleLifeSpecies)
      && d.particleLifeSpecies >= 0 && d.particleLifeSpecies < PARTICLE_LIFE_MAX_SPECIES) {
      def.particleLifeSpecies = d.particleLifeSpecies;
    }
    // Group display rules: kept field by field, only in the
    // authored shapes (a boolean visibility opinion, a
    // '#rrggbb' colour). Anything else is dropped, like the
    // rest of this key's lenient repairs.
    if (d.display && typeof d.display === 'object') {
      const rawDisplay = d.display as Record<string, unknown>;
      const display: GpgpuGroupDisplayRule = {};
      if (typeof rawDisplay.visible === 'boolean') display.visible = rawDisplay.visible;
      if (typeof rawDisplay.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(rawDisplay.color)) {
        display.color = rawDisplay.color.toLowerCase();
      }
      if (display.visible !== undefined || display.color !== undefined) def.display = display;
    }
    out.push(def);
  }
  return out;
}

/** Serialise definitions back into the config key ('' when empty).
 *  Returns null when the payload would exceed the char cap. */
export function serializeGpgpuGroups(defs: ReadonlyArray<GpgpuGroupDef>): string | null {
  if (defs.length === 0) return '';
  const text = JSON.stringify(defs);
  return text.length <= GPGPU_GROUPS_MAX_CHARS ? text : null;
}

export function findGpgpuGroup(defs: ReadonlyArray<GpgpuGroupDef>, id: string): GpgpuGroupDef | null {
  return defs.find((d) => d.id === id) ?? null;
}

// ---------------------------------------------------------------------------
// Hierarchy (WP28 stage 2)
// ---------------------------------------------------------------------------

/** Tree caps: depth is bounded so stage-3 matching stays cheap;
 *  branching is bounded by the definition cap in practice and
 *  pinned here so the validation states it explicitly. */
export const GPGPU_GROUP_TREE_MAX_DEPTH = 8;
export const GPGPU_GROUP_TREE_MAX_CHILDREN = 16;

export type GroupHierarchyProblemKind =
  | 'unknown-parent'
  | 'cycle'
  | 'depth-exceeded'
  | 'children-exceeded';

export interface GroupHierarchyProblem {
  groupId: string;
  kind: GroupHierarchyProblemKind;
}

/** Direct children of a group (definition order). */
export function groupChildrenOf(
  defs: ReadonlyArray<GpgpuGroupDef>,
  id: string,
): GpgpuGroupDef[] {
  return defs.filter((d) => d.parentId === id);
}

/** Top-level groups (no parent), in definition order. */
export function groupTreeRoots(defs: ReadonlyArray<GpgpuGroupDef>): GpgpuGroupDef[] {
  return defs.filter((d) => d.parentId === undefined);
}

/** Depth of a group (top-level = 0). Cycle-safe: a cycle yields
 *  the cap + 1 so validation can flag it by depth as well. */
export function groupDepthOf(defs: ReadonlyArray<GpgpuGroupDef>, id: string): number {
  const byId = new Map(defs.map((d) => [d.id, d]));
  let depth = 0;
  let cur = byId.get(id);
  const seen = new Set<string>();
  while (cur?.parentId !== undefined) {
    if (seen.has(cur.id)) return GPGPU_GROUP_TREE_MAX_DEPTH + 1;
    seen.add(cur.id);
    depth += 1;
    cur = byId.get(cur.parentId);
    if (!cur) break;
  }
  return depth;
}

/** Path of ids from the root down to the group ('/a/b/c'). */
export function groupPathOf(defs: ReadonlyArray<GpgpuGroupDef>, id: string): string {
  const byId = new Map(defs.map((d) => [d.id, d]));
  const parts: string[] = [];
  let cur = byId.get(id);
  const seen = new Set<string>();
  while (cur) {
    if (seen.has(cur.id)) break;
    seen.add(cur.id);
    parts.unshift(cur.id);
    cur = cur.parentId !== undefined ? byId.get(cur.parentId) : undefined;
  }
  return `/${parts.join('/')}`;
}

/** Flatten: definitions in tree order (roots first, depth-first,
 *  definition order within each level) — the Grasshopper Flatten
 *  reading for the group tree. */
export function flattenGroupTree(defs: ReadonlyArray<GpgpuGroupDef>): GpgpuGroupDef[] {
  const out: GpgpuGroupDef[] = [];
  const visit = (def: GpgpuGroupDef, guard: Set<string>) => {
    if (guard.has(def.id)) return;
    guard.add(def.id);
    out.push(def);
    for (const child of groupChildrenOf(defs, def.id)) visit(child, guard);
  };
  const guard = new Set<string>();
  for (const root of groupTreeRoots(defs)) visit(root, guard);
  // Anything unreachable from a root (unknown parent or cycle)
  // is appended in definition order rather than dropped.
  for (const def of defs) if (!guard.has(def.id)) out.push(def);
  return out;
}

/** Summary for read-only displays (pipeline canvas section). */
export function groupTreeSummary(defs: ReadonlyArray<GpgpuGroupDef>): {
  roots: number;
  depth: number;
  maxChildren: number;
} {
  let depth = 0;
  let maxChildren = 0;
  for (const def of defs) {
    depth = Math.max(depth, groupDepthOf(defs, def.id));
    maxChildren = Math.max(maxChildren, groupChildrenOf(defs, def.id).length);
  }
  return { roots: groupTreeRoots(defs).length, depth, maxChildren };
}

/** Validate the hierarchy: unknown parents, cycles and the
 *  caps. Reported, never silently repaired — the authoring
 *  surface decides what to do with a problem. */
export function validateGroupHierarchy(
  defs: ReadonlyArray<GpgpuGroupDef>,
): GroupHierarchyProblem[] {
  const problems: GroupHierarchyProblem[] = [];
  const byId = new Map(defs.map((d) => [d.id, d]));
  for (const def of defs) {
    if (def.parentId !== undefined && !byId.has(def.parentId)) {
      problems.push({ groupId: def.id, kind: 'unknown-parent' });
    }
    // Cycle check: walk up; revisiting a node means a cycle.
    const seen = new Set<string>([def.id]);
    let cur = def;
    let cyclic = false;
    while (cur.parentId !== undefined) {
      const parent = byId.get(cur.parentId);
      if (!parent) break;
      if (seen.has(parent.id)) {
        cyclic = true;
        break;
      }
      seen.add(parent.id);
      cur = parent;
    }
    if (cyclic) problems.push({ groupId: def.id, kind: 'cycle' });
    if (groupDepthOf(defs, def.id) > GPGPU_GROUP_TREE_MAX_DEPTH) {
      problems.push({ groupId: def.id, kind: 'depth-exceeded' });
    }
    if (groupChildrenOf(defs, def.id).length > GPGPU_GROUP_TREE_MAX_CHILDREN) {
      problems.push({ groupId: def.id, kind: 'children-exceeded' });
    }
  }
  return problems;
}

/** A fresh, collision-free group id (timestamp + counter-free
 *  random suffix; ids are labels only, never render inputs). */
export function makeGpgpuGroupId(defs: ReadonlyArray<GpgpuGroupDef>): string {
  const taken = new Set(defs.map((d) => d.id));
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const id = `g${Date.now().toString(36)}${Math.floor(Math.random() * 0xffffff).toString(36)}`;
    if (!taken.has(id)) return id;
  }
  return `g${Date.now().toString(36)}x${defs.length}`;
}

/** Snapshot index codec: base64 of little-endian Uint32 bytes. */
export function encodeSnapshotIndices(indices: Uint32Array): string {
  const bytes = new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength);
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export function decodeSnapshotIndices(b64: string): Uint32Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  const usable = bytes.length - (bytes.length % 4);
  return new Uint32Array(bytes.buffer, 0, usable / 4);
}

/**
 * Evaluate one group's membership over the attribute bake.
 * `attrData` is the bake's interleaved RGBA float array (channel
 * = slot), `count` the particle slots it covers (texSize²).
 * Returns null for an unknown id or a cyclic composite.
 */
export function evaluateGpgpuGroup(
  defs: ReadonlyArray<GpgpuGroupDef>,
  id: string,
  attrData: Float32Array,
  count: number,
): Uint8Array | null {
  const byId = new Map(defs.map((d) => [d.id, d]));
  const visiting = new Set<string>();
  const evalDef = (def: GpgpuGroupDef): Uint8Array | null => {
    if (visiting.has(def.id)) return null;
    visiting.add(def.id);
    const out = new Uint8Array(count);
    const src = def.source;
    if (src.kind === 'snapshot') {
      const indices = decodeSnapshotIndices(src.indicesB64);
      for (const i of indices) if (i < count) out[i] = 1;
    } else if (src.kind === 'predicate') {
      const p = src.predicate;
      const stride = 4;
      for (let i = 0; i < count; i += 1) {
        out[i] = groupMembership(attrData[i * stride + p.slot], p.mode, p.low, p.high, p.invert);
      }
    } else {
      const a = byId.get(src.a);
      const b = byId.get(src.b);
      if (!a || !b) return null;
      const ma = evalDef(a);
      const mb = evalDef(b);
      if (!ma || !mb) return null;
      for (let i = 0; i < count; i += 1) {
        out[i] = src.op === 'union' ? (ma[i] | mb[i]) : (ma[i] & mb[i]);
      }
    }
    visiting.delete(def.id);
    return out;
  };
  const def = byId.get(id);
  return def ? evalDef(def) : null;
}

/**
 * WC-KI1 wiring (DEM<->FLIP pair, design section 3.7 first
 * proposal): the DEM-kind designation for the particle-set
 * separation. A group whose materialId is exactly this value
 * designates its members as the DEM-owned particle set; every
 * other particle stays liquid. The designation rides the
 * existing group framework (the material-assignment channel
 * of gpgpuGroupsData) — no new config key. 'dem' is the
 * coupling registry's kind name for the DEM solver
 * (lib/coupling.ts SolverKind); no particle material carries
 * that id, so the PM-2 material assignment reads it as inert.
 */
export const DEM_KIND_MATERIAL_ID = 'dem';

/**
 * Resolve the DEM-owned particle set from the group
 * definitions over the attribute bake: the membership of the
 * FIRST group (in definition order) whose materialId is the
 * DEM-kind designation, evaluated with the framework's own
 * evaluator (predicate / snapshot / composite sources all
 * work). Returns null when no group carries the designation
 * or the designated group cannot be evaluated — the caller
 * then publishes no kind data and the DEM<->FLIP coupling
 * simply never engages (the pre-wiring behaviour everywhere).
 */
export function resolveDemKindMembership(
  defs: ReadonlyArray<GpgpuGroupDef>,
  attrData: Float32Array,
  count: number,
): Uint8Array | null {
  const def = defs.find((d) => d.materialId === DEM_KIND_MATERIAL_ID);
  if (!def) return null;
  return evaluateGpgpuGroup(defs, def.id, attrData, count);
}

/**
 * Freeze a group: replace its source with a snapshot of its
 * CURRENT membership (evaluated against the given bake), keeping
 * id and name. Returns the new definition list, or null when the
 * group cannot be evaluated or is already a snapshot.
 */
export function freezeGpgpuGroup(
  defs: ReadonlyArray<GpgpuGroupDef>,
  id: string,
  attrData: Float32Array,
  count: number,
): GpgpuGroupDef[] | null {
  const def = findGpgpuGroup(defs, id);
  if (!def || def.source.kind === 'snapshot') return null;
  const membership = evaluateGpgpuGroup(defs, id, attrData, count);
  if (!membership) return null;
  const indices: number[] = [];
  for (let i = 0; i < count; i += 1) if (membership[i] === 1) indices.push(i);
  const frozen: GpgpuGroupDef = {
    id: def.id,
    name: def.name,
    source: { kind: 'snapshot', indicesB64: encodeSnapshotIndices(Uint32Array.from(indices)) },
  };
  return defs.map((d) => (d.id === id ? frozen : d));
}

/**
 * The slot whose bake channel carries a baked group's membership
 * (see resolveGroupGate). The last slot: predicate groups keep
 * their own slot, and slot 4 is the least likely to be a drive
 * target — but while a snapshot/composite group gates, drives
 * reading slot 4 see membership (0/1) instead of values. That
 * trade-off is documented in the panel.
 */
export const GPGPU_GROUP_BAKED_SLOT = 3;

export type GroupGateResolution =
  | { kind: 'legacy' }
  | { kind: 'predicate'; predicate: GpgpuGroupPredicate }
  | { kind: 'baked'; slot: number };

/**
 * How the force gate resolves the group reference. The velocity
 * fragment shader already links every texture unit the platform
 * guarantees (16/16), so a named group can NEVER get its own
 * membership texture there — instead:
 *  - a predicate group compiles down to the legacy gate itself
 *    (the GLSL twin evaluates the same predicate; only the
 *    uniform values come from the definition);
 *  - a snapshot/composite group is baked into the attribute
 *    texture's spare slot channel as exact 0/1 membership, and
 *    the gate reads it as "above 0.5" on that slot.
 * An empty or dangling ref resolves to the legacy path.
 */
export function resolveGroupGate(
  defs: ReadonlyArray<GpgpuGroupDef>,
  ref: string,
): GroupGateResolution {
  if (!ref) return { kind: 'legacy' };
  const def = findGpgpuGroup(defs, ref);
  if (!def) return { kind: 'legacy' };
  if (def.source.kind === 'predicate') return { kind: 'predicate', predicate: def.source.predicate };
  return { kind: 'baked', slot: GPGPU_GROUP_BAKED_SLOT };
}

/**
 * The share-link view of the group library (ruling 2): predicate
 * groups survive; snapshots are dropped, and composites are kept
 * only when everything they transitively reference survives.
 */
export function filterGpgpuGroupsForLink(
  defs: ReadonlyArray<GpgpuGroupDef>,
): { defs: GpgpuGroupDef[]; droppedIds: string[] } {
  const byId = new Map(defs.map((d) => [d.id, d]));
  const keeps = new Map<string, boolean>();
  const keep = (def: GpgpuGroupDef, visiting: Set<string>): boolean => {
    const cached = keeps.get(def.id);
    if (cached !== undefined) return cached;
    if (visiting.has(def.id)) return false;
    visiting.add(def.id);
    let result: boolean;
    if (def.source.kind === 'predicate') result = true;
    else if (def.source.kind === 'snapshot') result = false;
    else {
      const a = byId.get(def.source.a);
      const b = byId.get(def.source.b);
      result = !!a && !!b && keep(a, visiting) && keep(b, visiting);
    }
    visiting.delete(def.id);
    keeps.set(def.id, result);
    return result;
  };
  const kept: GpgpuGroupDef[] = [];
  const droppedIds: string[] = [];
  for (const def of defs) {
    if (keep(def, new Set())) kept.push(def);
    else droppedIds.push(def.id);
  }
  return { defs: kept, droppedIds };
}

/**
 * Emitter list (Layer 1 WP4 phase D1 — design:
 * kalokagathia-pro/LAYER1_WP4_IMPL_RECORD.md and the phase D
 * design memo).
 *
 * Until this module the emitter definition was a SINGLETON:
 * one shape / transform / initial-velocity law for the whole
 * pool (lib/gpgpuEmitter.ts). This module turns it into a
 * LIST — up to EMITTER_LIST_MAX placed emitters, each with
 * its own shape, respawn shape, transform and initial
 * velocity — authored through one JSON string key, the
 * gpgpuFieldInstances / gpgpuGroupsData precedent:
 *
 *   gpgpuEmitters: JSON array of
 *     { shape, respawnShape ('auto' = the legacy placement),
 *       srcKind ('shape' | 'surface' | 'texture' | 'line' |
 *       'text', EMIT-REF), srcRef (asset identifier),
 *       pos: [x, y, z], rot: [x, y, z] (Euler degrees),
 *       scale,
 *       velMode ('cube' | 'directed'), velDir: [x, y, z],
 *       velSpeed, velSpread,
 *       velConeAngle (degrees, optional, EMIT-VEL),
 *       velSpeedWidth (0..1, optional, EMIT-VEL),
 *       weight (>= 0, default 1), lightUnit (1..4,
 *       default 1), weightFromLight (bool, default false) }
 *
 * Replacement discipline: while the list names at least one
 * valid element it REPLACES the single-emitter keys as the
 * placement law (there can only be one placement law);
 * while it is empty / malformed / all-invalid, resolution
 * falls back to resolveEmitterDef(config) verbatim, the
 * variant predicate is false, and every output of every
 * consumer stays bit-identical to the legacy single-emitter
 * behaviour. The single exception a list can never break:
 * an authored list holding exactly the element the legacy
 * keys describe (emitterDefToListElement) resolves to that
 * same emitter, so routing it through the list reproduces
 * the legacy bake bit for bit (pinned by the D1 test).
 *
 * Assignment: particle i belongs to emitter k for its whole
 * life (re-births included). The assignment is a pure hash
 * of the texel index — emitterHashForIndex, a dedicated
 * dmHash11 offset (17.17, 9.43), NOT the spawn hash
 * (7.77, 3.13), the event hash (5.39, 8.17) or the lifetime
 * hash (11.31, 4.77) — walked against the weight bands the
 * resolution bakes into cumWeightEnd. Being a pure function
 * of the index it consumes NO draws from the seeded RNG
 * stream, which is exactly what keeps the equivalent-single
 * bake bit-identical. The spawn gate (lib/gpgpuLifecycle.ts)
 * stays the pool's clock and is untouched: the gate decides
 * WHEN a particle is born, the band decides WHICH emitter's
 * law places it. The emitter's "rate" is therefore a birth
 * SHARE (its weight over the pool total); while an absolute
 * rate key is also authored, emitter k's expected absolute
 * rate is share_k x the pool rate. weightFromLight makes the
 * effective weight weight x the named light unit's intensity
 * (resolved on the CPU through lib/gpgpuLightUnits.ts — the
 * shader never reads a light key for this).
 *
 * Column supply (D2's groundwork, packed here): the records
 * append ONE section after the path sections of the shared
 * column texture (EMITTER_COLUMN_REQUESTS extends
 * PATH_COLUMN_REQUESTS, append-only — the fields / layers /
 * path offsets never move, and the emitters section starts
 * at texel 1280). One record is EMITTER_RECORD_TEXELS = 7
 * texels:
 *   T0 = (pos.x, pos.y, pos.z, cumWeightEnd)
 *   T1 = (m00, m10, m20, shapeId)        rot*scale column 0
 *   T2 = (m01, m11, m21, velMode)        column 1; 0 cube / 1 directed
 *   T3 = (m02, m12, m22, lightUnit)      column 2
 *   T4 = (velDir.x, velDir.y, velDir.z, velSpeed)  (normalised dir)
 *   T5 = (velSpread, weight, respawnShapeId, velConeAngle)   'auto' = -1
 *   T6 = (lightPos.x, lightPos.y, lightPos.z, velSpeedWidth)  (resolved unit pos)
 * (EMIT-VEL: the two trailing zeros became the direct cone
 * angle and the speed-distribution width — the record stays
 * 7 texels and legacy elements pack 0 in both, so existing
 * packs are byte-identical.)
 * No new sampler: the column texture is the one the passes
 * already upload (phase C's texture-budget discipline).
 *
 * GLSL twin (D2): the assignment hash transcribes as
 *   float emitterAssignHash(vec2 uv) {
 *     float n = (uv.x + 17.17) * 127.1 + (uv.y + 9.43) * 311.7;
 *     return dmHash11(n);   // the shared dmHash11 twin
 *   }
 * — keep the offset constants in sync with emitterHashForUv.
 *
 * This module is D1: definitions, resolution, assignment,
 * the column pack and the bake's per-particle law (through
 * lib/gpgpuInitialData.ts GpgpuEmitOptions.emitterList).
 * The respawn / velocity-pass wiring is D2 / D3.
 *
 * Hierarchy (UE5 #04, unit ue5-04-emitter-hierarchy): an
 * element may carry an `id` and a `parentId` naming another
 * element of the same list — the gpgpuGroupsData parentId
 * precedent (lib/gpgpuGroups.ts), riding the SAME
 * gpgpuEmitters JSON: no new config key. Resolution folds
 * the hierarchy in before any consumer sees the list:
 *   - the law fields an element does not author itself are
 *     inherited field by field from the nearest ancestor
 *     that authors them (the effectiveGroupDisplay form);
 *   - the transform COMPOSES: a child's world transform is
 *     its parent's world transform applied outside its own
 *     (parent pos + parent rot*scale x child pos, rotations
 *     and uniform scales composed), folded into the single
 *     {pos, rot, scale} shape at resolve time, so the
 *     column record (7 texels) and every GPU consumer stay
 *     unchanged;
 *   - `weight` is NOT inherited: it is a share of the whole
 *     pool, not a per-element law, so each element keeps
 *     its own authored (or default) weight;
 *   - `shape` is not inherited either: parse has always
 *     required it, so every element authors its own.
 * An element whose parentId names no element of the list
 * resolves as a root (validateEmitterHierarchy reports the
 * problem — reported, never silently repaired, the group
 * discipline); a cycle cuts the walk at the revisit. While
 * no element authors a parentId, every output of this
 * module is identical to the pre-hierarchy behaviour.
 */

import type { ParticleConfig } from '../types';
import { dmHash11 } from './gpgpuRandom';
import {
  clampEmitterVelConeAngle,
  clampEmitterVelSpeed,
  clampEmitterVelSpeedWidth,
  clampEmitterVelSpread,
  emitterRotScaleElements,
  resolveEmitterDef,
  type GpgpuEmitterDef,
  type GpgpuRespawnShape,
} from './gpgpuEmitter';
import { EMIT_SHAPE_IDS, type GpgpuEmitShape } from './gpgpuEmitShapes';
import {
  clampLightUnitIndex,
  resolveEmitLightUnit,
  resolveEmitLightPos,
  resolveLightUnit,
  type LightUnitPos,
} from './gpgpuLightUnits';
import {
  buildColumnLayout,
  columnSectionOffset,
  type ColumnLayout,
  type ColumnSectionRequest,
} from './gpgpuFieldInstances';
import { PATH_COLUMN_REQUESTS } from './gpgpuColumnLayout';

export const EMITTER_LIST_MAX = 8;
/** Texels per emitter record in the column texture (T0..T6). */
export const EMITTER_RECORD_TEXELS = 7;

/** One authored emitter: the single-emitter definition's
 *  fields in list form, plus the list-only fields. */
export interface GpgpuEmitterListElement {
  /** Hierarchy id (UE5 #04): the name other elements'
   *  parentId references. Absent = the element cannot be
   *  referenced as a parent (every list authored before
   *  the hierarchy existed reads this way). Rides the
   *  gpgpuEmitters JSON like the group parentId rides
   *  gpgpuGroupsData — no new config key. */
  id?: string;
  /** Parent element id (UE5 #04). Absent = a top-level
   *  element — the backward-compatible reading for every
   *  list written before the hierarchy existed. */
  parentId?: string;
  shape: GpgpuEmitShape;
  respawnShape: GpgpuRespawnShape;
  /** Transform translation (the single key's PosX/Y/Z). */
  pos: [number, number, number];
  /** Transform rotation, Euler XYZ in degrees. */
  rot: [number, number, number];
  /** Transform uniform scale. */
  scale: number;
  /** Emission source reference (EMIT-REF): 'shape' (the
   *  default) keeps the analytic shape law; the other kinds
   *  name an asset system whose sampled point cloud places
   *  this element's particles at bake time (lib/
   *  gpgpuEmitterSource.ts). The element holds only the
   *  reference — the asset itself stays with its own
   *  system. */
  srcKind: 'shape' | 'surface' | 'texture' | 'line' | 'text' | 'graph';
  /** The referenced asset's identifier (EMIT-REF): for
   *  line / text, the curve asset's name; for graph, the
   *  shape graph asset's name (GEOMETRY-REGION stage 2);
   *  for surface / texture, '' (the current asset of that
   *  system). */
  srcRef: string;
  velMode: 'cube' | 'directed';
  velDir: [number, number, number];
  velSpeed: number;
  velSpread: number;
  /** Direct cone half-angle in degrees (EMIT-VEL). 0 = the
   *  legacy spread direction law. */
  velConeAngle: number;
  /** Speed distribution's relative half-width around
   *  velSpeed (EMIT-VEL). 0 = the legacy magnitude law. */
  velSpeedWidth: number;
  /** Birth share weight (>= 0). 0 = never assigned. */
  weight: number;
  /** Light unit (1..4) the 'light' shape / 'auto' light
   *  ball of THIS emitter reads. */
  lightUnit: number;
  /** True: the effective weight is weight x the light
   *  unit's intensity. */
  weightFromLight: boolean;
  /** Spawn level definition (U3-6a). Present only when a
   *  valid spawn object was authored. An element with a
   *  spawn is an Aux-chain LEVEL, not a birth emitter: it
   *  is excluded from the birth band entirely
   *  (resolveEmitterList) and serialised with weight 0. */
  spawn?: GpgpuEmitterSpawnDef;
}

/** Spawn level mode (U3-6a): the ParticleConfig gpgpuAuxMode
 *  union as authored, 'none' included. A spawn whose mode is
 *  'none' (or an unknown string, sanitised to 'none' by
 *  parse) is an INACTIVE level — skipped at plan resolution,
 *  no issue reported.
 *
 *  U3-6c2 adds 'split' to the SPAWN grammar only: it is
 *  never a value of the gpgpuAuxMode key (the legacy union
 *  is unchanged, so the old keys cannot author it), and a
 *  build that does not know it sanitises it to 'none' —
 *  an inactive level, the safe direction. A split level
 *  binds to one reserved lifecycle split through its
 *  `rule` field (see GpgpuEmitterSpawnDef.rule). */
export type GpgpuEmitterSpawnMode = ParticleConfig['gpgpuAuxMode'] | 'split';

/** Spawn emission shape (the AuxEmitShape union, defined
 *  locally so this module never imports lib/auxChain —
 *  auxChain imports this module). */
export type GpgpuEmitterSpawnEmitShape = ParticleConfig['gpgpuAuxEmitShape'];

/** One spawn level's parameters: AuxLevelParams minus
 *  level / salt, plus the `from` source reference. */
export interface GpgpuEmitterSpawnDef {
  /** Id of the element this level spawns from. Absent =
   *  level 1 (watches the main pool). */
  from?: string;
  mode: GpgpuEmitterSpawnMode;
  intensity: number;
  life: number;
  speed: number;
  size: number;
  gravityScale: number;
  drag: number;
  curl: number;
  emitRate: number;
  emitShape: GpgpuEmitterSpawnEmitShape;
  emitSpread: number;
  /** '' = inherit (see AuxLevelParams.color). */
  color: string;
  /** Split rule reference (U3-6c2): the reservation id of
   *  the lifecycle split this level binds to
   *  (lifecycle-split-<n> — the primary id of
   *  lib/gpgpuLifecycleRules.ts). Read only while the mode
   *  is 'split'. Kept as authored (any string): whether it
   *  names a reserved split is validation's to report
   *  (spawn-split-missing-rule / spawn-split-unknown-rule),
   *  never parse's to repair. */
  rule?: string;
}

/** A resolved emitter: the placement law plus the band and
 *  supply values every consumer shares. */
export interface ResolvedEmitter {
  def: GpgpuEmitterDef;
  /** Effective weight (weightFromLight applied, >= 0). */
  weight: number;
  /** Normalised birth share, weight / total (equal shares
   *  when every effective weight is 0). */
  share: number;
  /** Cumulative share at this element's band end, in (0, 1];
   *  the last element's is exactly 1. */
  cumWeightEnd: number;
  /** The light unit this emitter reads (1..4). */
  lightUnit: number;
  /** The resolved position of that unit. */
  lightPos: LightUnitPos;
  /** Directed-velocity bake spec (the base direction
   *  normalised by the resolveEmitterBaseDirection rule),
   *  or null while the element's velocity mode is 'cube'.
   *  Derived from def.initialVelocity at resolve time so
   *  the bake consumes one shape on both routes. */
  velocity: { dir: LightUnitPos; speed: number; spread: number; coneAngle: number; speedWidth: number } | null;
}

export interface EmitterListResolution {
  emitters: ResolvedEmitter[];
  /** True while the gpgpuEmitters key authored the list;
   *  false on the legacy single-emitter fallback. */
  listAuthored: boolean;
}

export type EmitterListConfigSlice = Pick<ParticleConfig,
  | 'gpgpuEmitters'
  | 'gpgpuEmitShape' | 'gpgpuRespawnShape'
  | 'gpgpuEmitterPosX' | 'gpgpuEmitterPosY' | 'gpgpuEmitterPosZ'
  | 'gpgpuEmitterRotX' | 'gpgpuEmitterRotY' | 'gpgpuEmitterRotZ'
  | 'gpgpuEmitterScale'
  | 'gpgpuEmitterVelMode' | 'gpgpuEmitterVelDirX' | 'gpgpuEmitterVelDirY' | 'gpgpuEmitterVelDirZ'
  | 'gpgpuEmitterVelSpeed' | 'gpgpuEmitterVelSpread'
  | 'gpgpuLightEnabled' | 'gpgpuLightPosX' | 'gpgpuLightPosY' | 'gpgpuLightPosZ'
  | 'gpgpuLightIntensity' | 'gpgpuLightRadius'
  | 'gpgpuLight2Enabled' | 'gpgpuLight2PosX' | 'gpgpuLight2PosY' | 'gpgpuLight2PosZ'
  | 'gpgpuLight2Intensity' | 'gpgpuLight2Radius'
  | 'gpgpuLight3Enabled' | 'gpgpuLight3PosX' | 'gpgpuLight3PosY' | 'gpgpuLight3PosZ'
  | 'gpgpuLight3Intensity' | 'gpgpuLight3Radius'
  | 'gpgpuLight4Enabled' | 'gpgpuLight4PosX' | 'gpgpuLight4PosY' | 'gpgpuLight4PosZ'
  | 'gpgpuLight4Intensity' | 'gpgpuLight4Radius'
  | 'gpgpuEmitLightUnit'>;

const EMIT_SHAPES: readonly GpgpuEmitShape[] = ['sphere', 'disc', 'ring', 'box', 'shell', 'cone', 'light'];

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function vec3Or(value: unknown, fallback: [number, number, number]): [number, number, number] {
  if (!Array.isArray(value)) return [...fallback];
  return [
    finiteOr(value[0], fallback[0]),
    finiteOr(value[1], fallback[1]),
    finiteOr(value[2], fallback[2]),
  ];
}

function parseJsonArray(data: string | undefined): unknown[] {
  if (!data) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return [];
  }
  return Array.isArray(raw) ? raw : [];
}

function isEmitShape(value: unknown): value is GpgpuEmitShape {
  return typeof value === 'string' && (EMIT_SHAPES as readonly string[]).includes(value);
}

const SPAWN_MODES: readonly GpgpuEmitterSpawnMode[] = [
  'none', 'deathBurst', 'bounceSplash', 'sparkTrail', 'birthBurst', 'ruleSpawn', 'emit', 'split',
];
const SPAWN_EMIT_SHAPES: readonly GpgpuEmitterSpawnEmitShape[] = ['sphere', 'cone', 'disc', 'point'];

/**
 * Defensive parse of one spawn object (U3-6a). Never throws.
 * Numbers fall back to the appStateDefaultGpgpu level-1 Aux
 * defaults (intensity 1, life 0.75, speed 26, size 1.1,
 * gravityScale 1, drag 0, curl 0, emitRate 30, emitSpread
 * 0.5); an unknown / non-string mode is sanitised to 'none'
 * (an inactive level — no new issue kind), an unknown
 * emitShape to 'sphere', a non-string colour to ''. `from`
 * is kept only when it is a string.
 */
function parseSpawnDef(d: Record<string, unknown>): GpgpuEmitterSpawnDef {
  const spawn: GpgpuEmitterSpawnDef = {
    mode: typeof d.mode === 'string' && (SPAWN_MODES as readonly string[]).includes(d.mode)
      ? d.mode as GpgpuEmitterSpawnMode
      : 'none',
    intensity: finiteOr(d.intensity, 1),
    life: finiteOr(d.life, 0.75),
    speed: finiteOr(d.speed, 26),
    size: finiteOr(d.size, 1.1),
    gravityScale: finiteOr(d.gravityScale, 1),
    drag: finiteOr(d.drag, 0),
    curl: finiteOr(d.curl, 0),
    emitRate: finiteOr(d.emitRate, 30),
    emitShape: typeof d.emitShape === 'string' && (SPAWN_EMIT_SHAPES as readonly string[]).includes(d.emitShape)
      ? d.emitShape as GpgpuEmitterSpawnEmitShape
      : 'sphere',
    emitSpread: finiteOr(d.emitSpread, 0.5),
    color: typeof d.color === 'string' ? d.color : '',
  };
  if (typeof d.from === 'string') spawn.from = d.from;
  if (typeof d.rule === 'string') spawn.rule = d.rule;
  return spawn;
}

/** Hierarchy id shape (the GROUP_ID_RE form): a short
 *  label of letters, digits, '.', '_' or '-'. */
const EMITTER_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * The fields each parsed element actually authored in its
 * JSON object (key presence, before the per-field fallback
 * filled the rest with defaults) — the presence record the
 * hierarchy's field-by-field inheritance reads. Parse is
 * the only producer: an element built any other way has no
 * entry and is read as fully authored (nothing to inherit,
 * the emitterDefToListElement migration form). Keyed by the
 * element object itself, so a parse -> resolve flow keeps
 * the record without widening the element's shape (and the
 * serialised JSON never carries it).
 */
const authoredFieldsByElement = new WeakMap<GpgpuEmitterListElement, ReadonlySet<string>>();

/** The JSON fields an element authored, or null when the
 *  element did not come from parseEmitterList (read as
 *  fully authored). */
export function emitterElementAuthoredFields(
  el: GpgpuEmitterListElement,
): ReadonlySet<string> | null {
  return authoredFieldsByElement.get(el) ?? null;
}

/**
 * Tolerant parse of the list key (the field-instances
 * discipline: non-objects and unknown shapes are skipped,
 * bad numbers fall back per field, the list is capped).
 * The result is fully normalised — clamps applied — so a
 * serialise round-trip is stable.
 */
export function parseEmitterList(data: string | undefined): GpgpuEmitterListElement[] {
  const out: GpgpuEmitterListElement[] = [];
  for (const item of parseJsonArray(data)) {
    if (out.length >= EMITTER_LIST_MAX) break;
    if (!item || typeof item !== 'object') continue;
    const d = item as Record<string, unknown>;
    if (!isEmitShape(d.shape)) continue;
    const el: GpgpuEmitterListElement = {
      shape: d.shape,
      respawnShape: d.respawnShape === 'auto' || isEmitShape(d.respawnShape) ? d.respawnShape : 'auto',
      pos: vec3Or(d.pos, [0, 0, 0]),
      rot: vec3Or(d.rot, [0, 0, 0]),
      scale: finiteOr(d.scale, 1),
      velMode: d.velMode === 'directed' ? 'directed' : 'cube',
      velDir: vec3Or(d.velDir, [0, 1, 0]),
      srcKind: d.srcKind === 'surface' || d.srcKind === 'texture' || d.srcKind === 'line' || d.srcKind === 'text' || d.srcKind === 'graph'
        ? d.srcKind
        : 'shape',
      srcRef: typeof d.srcRef === 'string' ? d.srcRef.slice(0, 128) : '',
      velSpeed: clampEmitterVelSpeed(finiteOr(d.velSpeed, 2)),
      velSpread: clampEmitterVelSpread(finiteOr(d.velSpread, 0.5)),
      velConeAngle: clampEmitterVelConeAngle(finiteOr(d.velConeAngle, 0)),
      velSpeedWidth: clampEmitterVelSpeedWidth(finiteOr(d.velSpeedWidth, 0)),
      weight: Math.max(0, finiteOr(d.weight, 1)),
      lightUnit: clampLightUnitIndex(typeof d.lightUnit === 'number' ? d.lightUnit : undefined),
      weightFromLight: d.weightFromLight === true,
    };
    // Hierarchy (UE5 #04): an id / parent reference is kept
    // only when it is a well-formed id, and a parent
    // reference only when it names another element (the
    // group parse discipline — parse stays permissive;
    // unknown parents, cycles and the caps are
    // validateEmitterHierarchy's to report).
    if (typeof d.id === 'string' && EMITTER_ID_RE.test(d.id)) {
      el.id = d.id;
    }
    if (typeof d.parentId === 'string' && EMITTER_ID_RE.test(d.parentId) && d.parentId !== el.id) {
      el.parentId = d.parentId;
    }
    // Spawn (U3-6a): attached only when a plain object was
    // authored, so JSON of spawn-less elements is unchanged.
    // A non-object spawn (null / array / scalar) is invalid:
    // the element carries NO spawn property (it stays a
    // birth emitter), while the presence record below still
    // lists the authored 'spawn' key (Object.keys(d)).
    if (d.spawn !== null && typeof d.spawn === 'object' && !Array.isArray(d.spawn)) {
      el.spawn = parseSpawnDef(d.spawn as Record<string, unknown>);
    }
    authoredFieldsByElement.set(el, new Set(Object.keys(d)));
    out.push(el);
  }
  return out;
}

/**
 * One element as a plain JSON record in its AUTHORED form
 * (U3-6-0): an element with a presence record writes only
 * the keys the record holds, with the normalised values
 * (clamps applied) — so a re-parse reads back the same
 * authored set and the hierarchy's inheritance is not cut
 * by keys that were only ever defaults. `shape` (parse
 * requires it) and a valid `id` / `parentId` are always
 * written. An element with no presence record (built in
 * code, e.g. emitterDefToListElement) is read as fully
 * authored, so it is written with every field — the
 * current meaning. Vectors are copied, so the result is
 * detached from the element.
 */
export function emitterElementToAuthoredRecord(el: GpgpuEmitterListElement): Record<string, unknown> {
  const authored = authoredFieldsByElement.get(el);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(el)) {
    if (value === undefined) continue;
    if (authored !== undefined
      && key !== 'shape' && key !== 'id' && key !== 'parentId'
      && !authored.has(key)) continue;
    out[key] = Array.isArray(value) ? [...value] : value;
  }
  // Spawn (U3-6a): the spawn object is copied (detached) and
  // a spawn element is always written with weight 0 — it is
  // an Aux level, never part of the birth band.
  if (el.spawn !== undefined) {
    out.spawn = { ...el.spawn };
    out.weight = 0;
  }
  return out;
}

/**
 * A new element equal to `el` with `field` set to `value`
 * and counted as authored (U3-6-0). The presence record is
 * keyed by the element object, so an edit that spreads
 * the element would silently drop it; this carries the old
 * record plus the field to the new object. An element with
 * no record is already read as fully authored and stays
 * that way. The value is stored as given — the caller
 * passes it normalised (the parse clamps).
 */
export function withAuthoredField<K extends keyof GpgpuEmitterListElement>(
  el: GpgpuEmitterListElement,
  field: K,
  value: GpgpuEmitterListElement[K],
): GpgpuEmitterListElement {
  const next: GpgpuEmitterListElement = { ...el, [field]: value };
  if (Array.isArray(value)) (next as unknown as Record<string, unknown>)[field] = [...value];
  const authored = authoredFieldsByElement.get(el);
  if (authored !== undefined) {
    const set = new Set(authored);
    set.add(field as string);
    authoredFieldsByElement.set(next, set);
  }
  return next;
}

/** Serialise elements back into the config key ('' when
 *  empty — the serializeFieldInstances precedent).
 *
 *  Only an element that carries a `parentId` is written in
 *  its authored form (emitterElementToAuthoredRecord): the
 *  presence record matters to the inheriting side, and an
 *  intermediate ancestor — always a parentId carrier —
 *  must not turn its unauthored defaults into "authored"
 *  values that shadow the ancestors above it. Every other
 *  element (a root, where the inheritance walk ends) is
 *  written in the full-field form it always had, so a list
 *  without any parentId serialises byte for byte as before. */
export function serializeEmitterList(elements: ReadonlyArray<GpgpuEmitterListElement>): string {
  if (elements.length === 0) return '';
  return JSON.stringify(elements.map((el) => {
    // Spawn (U3-6a): a spawn element is written with weight 0
    // in both forms (the authored record applies the rule
    // itself; the full-field form overrides it in place, so
    // the key order is unchanged).
    if (el.parentId !== undefined || el.spawn !== undefined) {
      return el.parentId !== undefined ? emitterElementToAuthoredRecord(el) : { ...el, weight: 0 };
    }
    return el;
  }));
}

/** One element's placement law (the GpgpuEmitterDef form
 *  both placement routes consume). */
export function emitterElementToDef(el: GpgpuEmitterListElement): GpgpuEmitterDef {
  return {
    shape: el.shape,
    respawnShape: el.respawnShape,
    transform: {
      posX: el.pos[0], posY: el.pos[1], posZ: el.pos[2],
      rotX: el.rot[0], rotY: el.rot[1], rotZ: el.rot[2],
      scale: el.scale,
    },
    initialVelocity: el.velMode === 'directed'
      ? { mode: 'directed', dirX: el.velDir[0], dirY: el.velDir[1], dirZ: el.velDir[2], speed: el.velSpeed, spread: el.velSpread, coneAngle: el.velConeAngle, speedWidth: el.velSpeedWidth }
      : { mode: 'cube', speed: 2 },
  };
}

/**
 * The legacy single-emitter definition as a list element —
 * the migration helper: authoring a list that holds exactly
 * this element reproduces the legacy placement law (the
 * bake bit-identically; see the header).
 */
export function emitterDefToListElement(config: EmitterListConfigSlice): GpgpuEmitterListElement {
  const def = resolveEmitterDef(config);
  const t = def.transform;
  const base: GpgpuEmitterListElement = {
    shape: def.shape,
    respawnShape: def.respawnShape,
    pos: [t.posX, t.posY, t.posZ],
    rot: [t.rotX, t.rotY, t.rotZ],
    scale: t.scale,
    srcKind: 'shape',
    srcRef: '',
    velMode: 'cube',
    velDir: [0, 1, 0],
    velSpeed: 2,
    velSpread: 0.5,
    velConeAngle: 0,
    velSpeedWidth: 0,
    weight: 1,
    lightUnit: resolveEmitLightUnit(config),
    weightFromLight: false,
  };
  if (def.initialVelocity.mode === 'directed') {
    base.velMode = 'directed';
    base.velDir = [def.initialVelocity.dirX, def.initialVelocity.dirY, def.initialVelocity.dirZ];
    base.velSpeed = def.initialVelocity.speed;
    base.velSpread = def.initialVelocity.spread;
    base.velConeAngle = def.initialVelocity.coneAngle;
    base.velSpeedWidth = def.initialVelocity.speedWidth;
  }
  return base;
}

// ── Hierarchy (UE5 #04) ───────────────────────────────────
//
// The group tree's forms (lib/gpgpuGroups.ts WP28 stage 2)
// carried onto the emitter list: same caps, same problem
// kinds, same "reported, never silently repaired"
// discipline. Elements are addressed by their authored id;
// an element without an id simply cannot be a parent.

/** Tree caps (the GPGPU_GROUP_TREE_* values): depth is
 *  bounded so resolution stays cheap; with EMITTER_LIST_MAX
 *  = 8 elements a real list can reach depth 7 and 7
 *  children at most, so the caps state the contract rather
 *  than bind in practice. */
export const EMITTER_TREE_MAX_DEPTH = 8;
export const EMITTER_TREE_MAX_CHILDREN = 16;

export type EmitterHierarchyProblemKind =
  | 'unknown-parent'
  | 'cycle'
  | 'depth-exceeded'
  | 'children-exceeded';

export interface EmitterHierarchyProblem {
  /** Index of the element carrying the problem. */
  index: number;
  /** The element's id, when it authors one. */
  id?: string;
  kind: EmitterHierarchyProblemKind;
}

/** First-wins id -> index map (definition order, the group
 *  byId form): a duplicated id resolves to its first
 *  element. */
function emitterIndexById(
  elements: ReadonlyArray<GpgpuEmitterListElement>,
): Map<string, number> {
  const byId = new Map<string, number>();
  elements.forEach((el, i) => {
    if (el.id !== undefined && !byId.has(el.id)) byId.set(el.id, i);
  });
  return byId;
}

/** Direct children of an element id (definition order). */
export function emitterChildrenOf(
  elements: ReadonlyArray<GpgpuEmitterListElement>,
  id: string,
): GpgpuEmitterListElement[] {
  return elements.filter((e) => e.parentId === id);
}

/** Top-level elements (no parent), in definition order. */
export function emitterTreeRoots(
  elements: ReadonlyArray<GpgpuEmitterListElement>,
): GpgpuEmitterListElement[] {
  return elements.filter((e) => e.parentId === undefined);
}

function emitterDepthOfIndex(
  elements: ReadonlyArray<GpgpuEmitterListElement>,
  byId: Map<string, number>,
  index: number,
): number {
  let depth = 0;
  let cur: GpgpuEmitterListElement | undefined = elements[index];
  const seen = new Set<number>();
  while (cur?.parentId !== undefined) {
    if (seen.has(byId.get(cur.parentId) ?? -1)) return EMITTER_TREE_MAX_DEPTH + 1;
    const parentIndex = byId.get(cur.parentId);
    if (parentIndex === undefined) break;
    seen.add(parentIndex);
    depth += 1;
    cur = elements[parentIndex];
  }
  return depth;
}

/** Depth of an element (top-level = 0), addressed by id.
 *  Cycle-safe: a cycle yields the cap + 1 so validation can
 *  flag it by depth as well. -1 when no element carries
 *  the id. */
export function emitterDepthOf(
  elements: ReadonlyArray<GpgpuEmitterListElement>,
  id: string,
): number {
  const byId = emitterIndexById(elements);
  const index = byId.get(id);
  if (index === undefined) return -1;
  return emitterDepthOfIndex(elements, byId, index);
}

/** Validate the hierarchy: unknown parents, cycles and the
 *  caps. Reported, never silently repaired — the authoring
 *  surface decides what to do with a problem. */
export function validateEmitterHierarchy(
  elements: ReadonlyArray<GpgpuEmitterListElement>,
): EmitterHierarchyProblem[] {
  const problems: EmitterHierarchyProblem[] = [];
  const byId = emitterIndexById(elements);
  elements.forEach((el, index) => {
    const at = (kind: EmitterHierarchyProblemKind): EmitterHierarchyProblem =>
      el.id !== undefined ? { index, id: el.id, kind } : { index, kind };
    if (el.parentId !== undefined && !byId.has(el.parentId)) {
      problems.push(at('unknown-parent'));
    }
    // Cycle check: walk up; revisiting an element means a
    // cycle.
    const seen = new Set<number>([index]);
    let cur: GpgpuEmitterListElement | undefined = el;
    let cyclic = false;
    while (cur?.parentId !== undefined) {
      const parentIndex = byId.get(cur.parentId);
      if (parentIndex === undefined) break;
      if (seen.has(parentIndex)) {
        cyclic = true;
        break;
      }
      seen.add(parentIndex);
      cur = elements[parentIndex];
    }
    if (cyclic) problems.push(at('cycle'));
    if (emitterDepthOfIndex(elements, byId, index) > EMITTER_TREE_MAX_DEPTH) {
      problems.push(at('depth-exceeded'));
    }
    if (el.id !== undefined
      && emitterChildrenOf(elements, el.id).length > EMITTER_TREE_MAX_CHILDREN) {
      problems.push(at('children-exceeded'));
    }
  });
  return problems;
}

// ── Spawn levels (U3-6a) ──────────────────────────────────
//
// An element carrying `spawn` is an Aux-chain level, not a
// birth emitter. The chain is SERIAL: level 1 = the spawn
// element with no `from`; level k+1 = the spawn element whose
// `from` names level k's id. Up to SPAWN_LEVEL_MAX levels.
// Validation reports, never repairs and never mutates; every
// reported element is INACTIVE in resolution.

export const SPAWN_LEVEL_MAX = 3;

export type EmitterSpawnIssueKind =
  | 'unknown-spawn-source'
  | 'spawn-cycle'
  | 'spawn-depth-exceeded'
  | 'spawn-levels-exceeded'
  | 'spawn-topology-unsupported'
  | 'spawn-from-element-unsupported'
  /** U3-6b (D8): `from` names an id carried by >= 2 elements. */
  | 'spawn-from-duplicate-target'
  /** ruleSpawn on a level >= 2 (design: "ruleSpawn の非レベル1"). */
  | 'spawn-rulespawn-not-level1'
  /** U3-6c2: a split level with no rule reference (the
   *  field is absent or empty). */
  | 'spawn-split-missing-rule'
  /** U3-6c2: a split level whose rule reference does not
   *  name a reserved lifecycle split — the id form is
   *  checked here; whether the named split exists and is
   *  reserved is checked at plan resolution
   *  (lib/auxChain.ts), which reports the same kind. */
  | 'spawn-split-unknown-rule'
  /** U3-6c2: split on a level >= 2 (the REP the split
   *  composition reads exists only for the main pool —
   *  the ruleSpawn restriction). */
  | 'spawn-split-not-level1';

/** Same shape as EmitterHierarchyProblem (index / id / kind). */
export interface EmitterSpawnIssue {
  index: number;
  id?: string;
  kind: EmitterSpawnIssueKind;
}

/** The parsed list without its spawn elements (the birth
 *  elements), in definition order. */
export function birthEmitterElements(data: string | undefined): GpgpuEmitterListElement[] {
  return parseEmitterList(data ?? '').filter((el) => el.spawn === undefined);
}

/** Whether any element of the authored list carries a valid
 *  spawn object (presence, not validity of the plan). */
export function emitterListHasSpawn(data: string | undefined): boolean {
  if (!data) return false;
  return parseEmitterList(data).some((el) => el.spawn !== undefined);
}

export interface EmitterSpawnChain {
  issues: EmitterSpawnIssue[];
  /** Indices (into the parsed list) of the ACTIVE chain,
   *  level 1 first. Stops at the first mode-'none' level
   *  (a level is active only while every level above it is,
   *  the legacy rule) and at the first invalid element. */
  chain: number[];
  /** U3-6b (E1): spawn element index -> birth element index
   *  for a `from` that names a birth element (valid since
   *  U3-6b; the element is a level-1 root filtered to that
   *  birth element). Absent from sourceOf by design. */
  birthSourceOf: Map<number, number>;
}

/** The split rule id form (U3-6c2): lifecycle-split-<n>
 *  with n a plain non-negative integer — the shape
 *  lifecycleSplitRuleId produces. */
const SPLIT_RULE_ID_RE = /^lifecycle-split-(0|[1-9][0-9]*)$/;
/** Mirror of LIFECYCLE_MAX_SPLITS (lib/gpgpuLifecycleRules.ts):
 *  a split index at or above it names no rule the document
 *  can hold. */
const LIFECYCLE_MAX_SPLITS_MIRROR = 16;

export function resolveEmitterSpawnChain(
  elements: ReadonlyArray<GpgpuEmitterListElement>,
): EmitterSpawnChain {
  const issues: EmitterSpawnIssue[] = [];
  const byId = emitterIndexById(elements);
  const spawnIdx: number[] = [];
  elements.forEach((el, i) => { if (el.spawn !== undefined) spawnIdx.push(i); });
  const at = (index: number, kind: EmitterSpawnIssueKind): EmitterSpawnIssue => {
    const id = elements[index].id;
    return id !== undefined ? { index, id, kind } : { index, kind };
  };
  const invalid = new Set<number>();
  const report = (index: number, kind: EmitterSpawnIssueKind) => {
    issues.push(at(index, kind));
    invalid.add(index);
  };
  // U3-6c2: the split form, checked before any `from`
  // resolution. A split level is a level-1 root bound to
  // one reserved lifecycle split by its primary id
  // (lifecycle-split-<n> — the form mirrors
  // lifecycleSplitRuleId and the cap mirrors
  // LIFECYCLE_MAX_SPLITS in lib/gpgpuLifecycleRules.ts,
  // duplicated here under this module's no-lifecycle-import
  // discipline, the SPAWN_EMIT_SHAPES precedent). The
  // `from` forms of a split element are handled after the
  // resolution below (a birth-element source is
  // unsupported topology; a spawn-element source makes it
  // a chain child, which the walk reports). Whether the named split exists
  // and is reserved is the plan's check (the lifecycle
  // document is not visible here).
  for (const i of spawnIdx) {
    const sp = elements[i].spawn!;
    if (sp.mode !== 'split') continue;
    if (sp.rule === undefined || sp.rule === '') { report(i, 'spawn-split-missing-rule'); continue; }
    const m = SPLIT_RULE_ID_RE.exec(sp.rule);
    if (m === null || Number(m[1]) >= LIFECYCLE_MAX_SPLITS_MIRROR) {
      report(i, 'spawn-split-unknown-rule');
    }
  }
  // Resolved source index per spawn element (undefined = level 1 / invalid).
  const sourceOf = new Map<number, number>();
  // U3-6b (E1): a `from` naming a BIRTH element (no spawn) is
  // valid — the element is a level-1 root filtered to that
  // birth element's main-pool children. The target is recorded
  // in birthSourceOf, NOT in sourceOf, so the element joins
  // the topology walk as a root like a from-less element (a
  // preceding root still makes it spawn-topology-unsupported).
  const birthSourceOf = new Map<number, number>();
  // U3-6b (D8): id occurrence counts. A `from` naming an id
  // carried by two or more elements is ambiguous: report
  // spawn-from-duplicate-target and deactivate the referencing
  // element, whatever kind of element carries the id. This
  // check runs before the unknown-source check.
  const idCount = new Map<string, number>();
  elements.forEach((el) => {
    if (el.id !== undefined) idCount.set(el.id, (idCount.get(el.id) ?? 0) + 1);
  });
  for (const i of spawnIdx) {
    if (invalid.has(i)) continue;
    const from = elements[i].spawn!.from;
    if (from === undefined) continue;
    if ((idCount.get(from) ?? 0) >= 2) { report(i, 'spawn-from-duplicate-target'); continue; }
    const target = byId.get(from);
    if (target === undefined) { report(i, 'unknown-spawn-source'); continue; }
    if (elements[target].spawn === undefined) { birthSourceOf.set(i, target); continue; }
    sourceOf.set(i, target);
  }
  // U3-6c2: a split element whose `from` names a BIRTH
  // element would stand as a filtered level-1 root — a
  // form the composition does not have (the split's
  // parents are the main pool the lifecycle rules
  // evaluate, unfiltered) — so it is unsupported
  // topology. A split naming a SPAWN element is a chain
  // child, reported by the walk below
  // (spawn-split-not-level1).
  for (const i of spawnIdx) {
    if (elements[i].spawn!.mode !== 'split') continue;
    if (birthSourceOf.has(i)) report(i, 'spawn-topology-unsupported');
  }
  // Cycles: every element ON a from-cycle is reported.
  const cyclic = new Set<number>();
  for (const i of spawnIdx) {
    if (!sourceOf.has(i)) continue;
    const seen = new Set<number>([i]);
    let cur = sourceOf.get(i);
    while (cur !== undefined) {
      if (cur === i) { cyclic.add(i); break; }
      if (seen.has(cur)) break;
      seen.add(cur);
      cur = sourceOf.get(cur);
    }
  }
  for (const i of spawnIdx) if (cyclic.has(i)) report(i, 'spawn-cycle');
  // Topology: one level-1, one child per source (first in list order wins).
  let root: number | undefined;
  const childOf = new Map<number, number>();
  for (const i of spawnIdx) {
    if (invalid.has(i)) continue;
    const src = sourceOf.get(i);
    if (src === undefined) {
      if (root === undefined) root = i;
      else report(i, 'spawn-topology-unsupported');
    } else if (childOf.has(src)) {
      report(i, 'spawn-topology-unsupported');
    } else {
      childOf.set(src, i);
    }
  }
  // Walk the serial chain from level 1.
  const chain: number[] = [];
  let cur = root;
  let depth = 0;
  let activeCount = 0;
  while (cur !== undefined && !invalid.has(cur)) {
    depth += 1;
    const mode = elements[cur].spawn!.mode;
    if (mode === 'none') break;
    if (depth > SPAWN_LEVEL_MAX) report(cur, 'spawn-depth-exceeded');
    activeCount += 1;
    if (activeCount > SPAWN_LEVEL_MAX) report(cur, 'spawn-levels-exceeded');
    if (invalid.has(cur)) { cur = childOf.get(cur); continue; }
    if (depth >= 2 && mode === 'ruleSpawn') { report(cur, 'spawn-rulespawn-not-level1'); break; }
    if (depth >= 2 && mode === 'split') { report(cur, 'spawn-split-not-level1'); break; }
    chain.push(cur);
    cur = childOf.get(cur);
  }
  issues.sort((a, b) => a.index - b.index);
  return { issues, chain, birthSourceOf };
}

/** Spawn-plan issues for a parsed list (never mutates; every
 *  reported element is inactive in plan resolution). */
export function validateEmitterSpawnPlan(
  elements: ReadonlyArray<GpgpuEmitterListElement>,
): EmitterSpawnIssue[] {
  return resolveEmitterSpawnChain(elements).issues;
}

/** The law fields a child may inherit from an ancestor
 *  (UE5 #04): everything placement-law-shaped except the
 *  transform (composed, below), `shape` (parse requires
 *  it, so every element authors its own) and `weight` (a
 *  share of the whole pool, not a per-element law — each
 *  element keeps its own). */
const EMITTER_INHERITED_FIELDS = [
  'respawnShape', 'srcKind', 'srcRef',
  'velMode', 'velDir', 'velSpeed', 'velSpread',
  'velConeAngle', 'velSpeedWidth',
  'lightUnit', 'weightFromLight',
] as const;

/** Ancestor indices of an element, nearest first, cut at
 *  an unknown parent or a revisit (the cycle-safe walk). */
function emitterAncestorIndices(
  elements: ReadonlyArray<GpgpuEmitterListElement>,
  byId: Map<string, number>,
  index: number,
): number[] {
  const out: number[] = [];
  const seen = new Set<number>([index]);
  let cur: GpgpuEmitterListElement | undefined = elements[index];
  while (cur?.parentId !== undefined) {
    const parentIndex = byId.get(cur.parentId);
    if (parentIndex === undefined || seen.has(parentIndex)) break;
    seen.add(parentIndex);
    out.push(parentIndex);
    cur = elements[parentIndex];
  }
  return out;
}

/** Row-major 3x3 of an element transform (emitterRotScale-
 *  Elements is column-major; rows are [e0,e3,e6 / e1,e4,e7
 *  / e2,e5,e8]). The scale is already folded in. */
function emitterTransformMatrix(el: GpgpuEmitterListElement): number[] {
  const e = emitterRotScaleElements({
    posX: el.pos[0], posY: el.pos[1], posZ: el.pos[2],
    rotX: el.rot[0], rotY: el.rot[1], rotZ: el.rot[2],
    scale: el.scale,
  });
  return [e[0], e[3], e[6], e[1], e[4], e[7], e[2], e[5], e[8]];
}

function mat3Mul(a: number[], b: number[]): number[] {
  const out = Array.from({ length: 9 }, () => 0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return out;
}

function mat3Vec(a: number[], v: [number, number, number]): [number, number, number] {
  return [
    a[0] * v[0] + a[1] * v[1] + a[2] * v[2],
    a[3] * v[0] + a[4] * v[1] + a[5] * v[2],
    a[6] * v[0] + a[7] * v[1] + a[8] * v[2],
  ];
}

/** Euler XYZ (degrees, the module's M = Rx * Ry * Rz
 *  convention) of a pure rotation matrix (row-major). The
 *  gimbal case (|sin Ry| = 1) folds Rz into Rx at Rz = 0,
 *  the standard reading of this composition order. */
function eulerFromRotationMatrix(m: number[]): [number, number, number] {
  const sy = Math.max(-1, Math.min(1, m[2]));
  const ry = Math.asin(sy);
  let rx: number;
  let rz: number;
  if (Math.abs(Math.cos(ry)) > 1e-6) {
    rx = Math.atan2(-m[5], m[8]);
    rz = Math.atan2(-m[1], m[0]);
  } else {
    rz = 0;
    rx = Math.atan2(Math.sign(sy) * m[3], -Math.sign(sy) * m[6]);
  }
  const deg = 180 / Math.PI;
  return [rx * deg, ry * deg, rz * deg];
}

/**
 * One element with the hierarchy folded in (UE5 #04):
 * field-by-field inheritance from the nearest authoring
 * ancestor for the law fields, and the transform composed
 * root-to-leaf (the element's world transform: each
 * ancestor's transform applied outside its own). The
 * composition is folded back into the {pos, rot, scale}
 * shape — a composition of uniform-scale rotations is a
 * uniform-scale rotation, so the fold is exact (a zero
 * total scale zeroes the matrix whatever the rotation, so
 * it folds to scale 0 at rotation 0). id / parentId /
 * shape / weight stay the element's own. An element with
 * no (resolvable) parent folds to itself, value for value.
 */
export function effectiveEmitterElement(
  elements: ReadonlyArray<GpgpuEmitterListElement>,
  index: number,
): GpgpuEmitterListElement {
  const el = elements[index];
  const byId = emitterIndexById(elements);
  const ancestors = emitterAncestorIndices(elements, byId, index);
  const out: GpgpuEmitterListElement = { ...el, pos: [...el.pos], rot: [...el.rot], velDir: [...el.velDir] };
  if (ancestors.length === 0) return out;
  // Field-by-field inheritance: the element's own authored
  // fields win; each missing field comes from the nearest
  // ancestor that authors it. An element with no presence
  // record (not parse-produced) authors everything.
  const own = emitterElementAuthoredFields(el);
  for (const field of EMITTER_INHERITED_FIELDS) {
    if (own === null || own.has(field)) continue;
    for (const ai of ancestors) {
      const ancestor = elements[ai];
      const authored = emitterElementAuthoredFields(ancestor);
      if (authored === null || authored.has(field)) {
        if (field === 'velDir') out.velDir = [...ancestor.velDir];
        else (out as unknown as Record<string, unknown>)[field] = ancestor[field];
        break;
      }
    }
  }
  // Transform composition, root -> leaf: T = T_root ∘ ...
  // ∘ T_leaf with (p1, M1) ∘ (p2, M2) = (p1 + M1 p2,
  // M1 M2) — the parent's frame places the child. While
  // every ancestor transform is the identity the fold is
  // skipped outright, so an authored-but-identity parent
  // leaves the child's transform bit-identical (the matrix
  // round-trip would otherwise leave float dust in the
  // Euler angles).
  const ancestorsIdentity = ancestors.every((ai) => {
    const a = elements[ai];
    return a.pos[0] === 0 && a.pos[1] === 0 && a.pos[2] === 0
      && a.rot[0] === 0 && a.rot[1] === 0 && a.rot[2] === 0
      && a.scale === 1;
  });
  if (ancestorsIdentity) return out;
  const chain = [...ancestors].reverse().concat(index);
  let m: number[] | null = null;
  let pos: [number, number, number] = [0, 0, 0];
  let scaleTotal = 1;
  for (const ci of chain) {
    const cel = elements[ci];
    const cm = emitterTransformMatrix(cel);
    if (m === null) {
      m = cm;
      pos = [cel.pos[0], cel.pos[1], cel.pos[2]];
    } else {
      pos = mat3Vec(m, cel.pos).map((v, i) => v + pos[i]) as [number, number, number];
      m = mat3Mul(m, cm);
    }
    scaleTotal *= cel.scale;
  }
  out.pos = pos;
  if (m !== null && scaleTotal !== 0) {
    const inv = 1 / scaleTotal;
    out.rot = eulerFromRotationMatrix(m.map((v) => v * inv));
    out.scale = scaleTotal;
  } else {
    out.rot = [0, 0, 0];
    out.scale = 0;
  }
  return out;
}

/** Every element with the hierarchy folded in, in
 *  definition order (indices stay aligned with the parsed
 *  list — the emitter source supply's alignment contract). */
export function effectiveEmitterElements(
  elements: ReadonlyArray<GpgpuEmitterListElement>,
): GpgpuEmitterListElement[] {
  return elements.map((_, i) => effectiveEmitterElement(elements, i));
}

/** The directed base direction of one def, normalised by
 *  the resolveEmitterBaseDirection rule (the authored axis
 *  normalised, +Y for a zero / near-zero axis). */
function defBaseDirection(def: GpgpuEmitterDef): LightUnitPos {
  if (def.initialVelocity.mode !== 'directed') return { x: 0, y: 1, z: 0 };
  const { dirX: x, dirY: y, dirZ: z } = def.initialVelocity;
  const len = Math.hypot(x, y, z);
  if (!(len > 0.0001)) return { x: 0, y: 1, z: 0 };
  return { x: x / len, y: y / len, z: z / len };
}

function resolveOne(
  def: GpgpuEmitterDef,
  effectiveWeight: number,
  lightUnit: number,
  lightPos: LightUnitPos,
): ResolvedEmitter {
  return {
    def,
    weight: effectiveWeight,
    share: 0,
    cumWeightEnd: 0,
    lightUnit,
    lightPos,
    velocity: def.initialVelocity.mode === 'directed'
      ? { dir: defBaseDirection(def), speed: def.initialVelocity.speed, spread: def.initialVelocity.spread, coneAngle: def.initialVelocity.coneAngle, speedWidth: def.initialVelocity.speedWidth }
      : null,
  };
}

/**
 * The single resolution every consumer shares. An authored
 * list (at least one valid element) replaces the single
 * emitter; anything else falls back to the legacy def with
 * share 1. Bands: shares are the effective weights over
 * their total — or equal shares when every effective
 * weight is 0 (a zero total must never silently drop the
 * whole pool onto element 0).
 */
export function resolveEmitterList(config: EmitterListConfigSlice): EmitterListResolution {
  // UE5 #04: the hierarchy (parentId inheritance +
  // transform composition) folds in here, at the single
  // resolution every consumer shares, so no consumer ever
  // sees an unfolded element.
  // U3-6a: spawn elements are Aux levels, not birth emitters —
  // they are removed BEFORE the fold, so the band, the shares
  // and the column packing are those of the list with the
  // spawn elements deleted (an element parented to a removed
  // spawn element reads as a root). Zero remaining elements
  // fall back to the legacy single emitter.
  const elements = effectiveEmitterElements(birthEmitterElements(config.gpgpuEmitters));
  if (elements.length === 0) {
    const single = resolveOne(
      resolveEmitterDef(config),
      1,
      resolveEmitLightUnit(config),
      resolveEmitLightPos(config),
    );
    single.share = 1;
    single.cumWeightEnd = 1;
    return { emitters: [single], listAuthored: false };
  }
  const resolved = elements.map((el) => {
    const unit = resolveLightUnit(config, el.lightUnit);
    const effective = Math.max(0, el.weight * (el.weightFromLight ? unit.intensity : 1));
    return resolveOne(emitterElementToDef(el), effective, el.lightUnit, unit.pos);
  });
  const total = resolved.reduce((sum, e) => sum + e.weight, 0);
  let acc = 0;
  resolved.forEach((e, i) => {
    e.share = total > 0 ? e.weight / total : 1 / resolved.length;
    acc += e.share;
    e.cumWeightEnd = i === resolved.length - 1 ? 1 : acc;
  });
  return { emitters: resolved, listAuthored: true };
}

/** The variant predicate: at least one valid element is
 *  authored. While false, no consumer builds a list variant
 *  and every output is the legacy single-emitter one. */
export function emitterListActive(config: Pick<ParticleConfig, 'gpgpuEmitters'>): boolean {
  return birthEmitterElements(config.gpgpuEmitters).length > 0;
}

/** EMIT-REF stage 2: the respawn reference-supply predicate
 *  — a list is authored AND at least one element references
 *  a source (any srcKind other than the analytic 'shape').
 *  Purely config-side, like emitterListActive: whether the
 *  references actually resolve is data (the combined
 *  cloud's per-particle flag carries it), so the variant
 *  stands on authorship and the passes resolve the rest. */
export function emitterRefSourceStands(config: Pick<ParticleConfig, 'gpgpuEmitters'>): boolean {
  return birthEmitterElements(config.gpgpuEmitters).some((e) => e.srcKind !== 'shape');
}

// ── Assignment (dedicated hash, weight bands) ───────────────
//
// The GLSL transcription lives in the module header; keep
// the offset constants (17.17, 9.43) in sync.

/** Assignment hash in [0, 1): dmHash11 of the texel UV
 *  with the dedicated emitter offset (17.17, 9.43). */
export function emitterHashForUv(u: number, v: number): number {
  return dmHash11((u + 17.17) * 127.1 + (v + 9.43) * 311.7);
}

export function emitterHashForIndex(index: number, texSize: number): number {
  const size = Math.max(1, Math.floor(texSize));
  const idx = Math.max(0, Math.floor(index));
  const u = ((idx % size) + 0.5) / size;
  const v = (Math.floor(idx / size) + 0.5) / size;
  return emitterHashForUv(u, v);
}

/** The band walk: the first element whose cumWeightEnd
 *  exceeds the hash. A weight-0 element's band is empty, so
 *  it is never selected; a hash at or past the last end
 *  (float dust) lands on the last element. */
export function emitterIndexForHash(
  emitters: ReadonlyArray<Pick<ResolvedEmitter, 'cumWeightEnd'>>,
  hash: number,
): number {
  for (let i = 0; i < emitters.length; i++) {
    if (emitters[i].cumWeightEnd > hash) return i;
  }
  return Math.max(0, emitters.length - 1);
}

export function emitterIndexForIndex(
  emitters: ReadonlyArray<Pick<ResolvedEmitter, 'cumWeightEnd'>>,
  index: number,
  texSize: number,
): number {
  return emitterIndexForHash(emitters, emitterHashForIndex(index, texSize));
}

/** Per-index assignment values for the spawn-order
 *  texture's G channel (item 5(b) fix, 2026-12-02): the
 *  twin's assignment for every pool index, or -1 while no
 *  list stands. The GPU passes read this as DATA instead
 *  of re-evaluating the assignment hash in float32 GLSL —
 *  the shader-side dmHash11 evaluation diverges from this
 *  float64 twin for roughly a quarter of all indices
 *  (measured in the item 5(b) observable rebuild), which
 *  silently handed initial velocities out by a different
 *  assignment than the bake / diagnostics use. Baking the
 *  assignment makes the twin the single source of truth;
 *  the hash walk remains only as the fallback for variant
 *  combinations whose sampler budget cannot keep the
 *  order texture (see the velocity preamble note). */
export function emitterAssignmentValues(
  emitters: ReadonlyArray<Pick<ResolvedEmitter, 'cumWeightEnd'>> | null,
  count: number,
  texSize: number,
): Float32Array {
  const out = new Float32Array(Math.max(0, count)).fill(-1);
  if (!emitters || emitters.length === 0) return out;
  for (let i = 0; i < out.length; i++) {
    out[i] = emitterIndexForIndex(emitters, i, texSize);
  }
  return out;
}

// ── Column-data pack (D2's supply groundwork) ───────────────
//
// The emitters section appends after B2's path sections
// (append-only): fields 0, layers 256, pathHeaders 512,
// pathPoints 768, emitters 1280.

export const EMITTER_COLUMN_REQUESTS: readonly ColumnSectionRequest[] = [
  ...PATH_COLUMN_REQUESTS,
  { id: 'emitters', texels: EMITTER_LIST_MAX * EMITTER_RECORD_TEXELS },
];

export const EMITTER_COLUMN_LAYOUT: ColumnLayout = buildColumnLayout(EMITTER_COLUMN_REQUESTS);

export interface EmitterColumnPack {
  emittersBase: number;
  emitterCount: number;
}

/**
 * Pack a resolution's records into an existing column data
 * array laid out by EMITTER_COLUMN_LAYOUT (the
 * packPathColumnData form). Record layout: see the module
 * header (T0..T6). Pure and deterministic — the same
 * resolution always packs to the same bytes.
 */
export function packEmitterColumnData(
  data: Float32Array,
  layout: ColumnLayout,
  resolution: EmitterListResolution,
): EmitterColumnPack {
  const emittersBase = columnSectionOffset(layout, 'emitters');
  resolution.emitters.forEach((e, i) => {
    const a = (emittersBase + i * EMITTER_RECORD_TEXELS) * 4;
    const t = e.def.transform;
    const m = emitterRotScaleElements(t);
    const iv = e.def.initialVelocity;
    const dir = e.velocity ? e.velocity.dir : { x: 0, y: 1, z: 0 };
    // T0: position + the assignment band's end.
    data[a] = t.posX; data[a + 1] = t.posY; data[a + 2] = t.posZ; data[a + 3] = e.cumWeightEnd;
    // T1..T3: rot*scale columns (emitterRotScaleElements is
    // column-major: [m00, m10, m20, m01, ...]) + per-column
    // tags.
    data[a + 4] = m[0]; data[a + 5] = m[1]; data[a + 6] = m[2]; data[a + 7] = EMIT_SHAPE_IDS[e.def.shape];
    data[a + 8] = m[3]; data[a + 9] = m[4]; data[a + 10] = m[5]; data[a + 11] = iv.mode === 'directed' ? 1 : 0;
    data[a + 12] = m[6]; data[a + 13] = m[7]; data[a + 14] = m[8]; data[a + 15] = e.lightUnit;
    // T4: the normalised directed axis + speed (inert
    // defaults while the mode is 'cube').
    data[a + 16] = dir.x; data[a + 17] = dir.y; data[a + 18] = dir.z;
    data[a + 19] = iv.mode === 'directed' ? iv.speed : 2;
    // T5: spread / effective weight / respawn shape id /
    // cone angle (EMIT-VEL; 0 while cube or unauthored).
    data[a + 20] = iv.mode === 'directed' ? iv.spread : 0;
    data[a + 21] = e.weight;
    data[a + 22] = e.def.respawnShape === 'auto' ? -1 : EMIT_SHAPE_IDS[e.def.respawnShape];
    data[a + 23] = iv.mode === 'directed' ? iv.coneAngle : 0;
    // T6: the resolved light position / speed width
    // (EMIT-VEL; 0 while cube or unauthored).
    data[a + 24] = e.lightPos.x; data[a + 25] = e.lightPos.y; data[a + 26] = e.lightPos.z;
    data[a + 27] = iv.mode === 'directed' ? iv.speedWidth : 0;
  });
  return { emittersBase, emitterCount: resolution.emitters.length };
}

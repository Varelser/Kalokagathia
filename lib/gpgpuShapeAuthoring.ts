/**
 * Shape authoring (SHAPE-AUTHOR stage 1): a SEQUENCE of CSG
 * operations as the authored entity — the generalisation of
 * the standing two-operand CSG form (gpgpuCsgPrimitiveA /
 * gpgpuCsgPrimitiveB / gpgpuCsgOperation) to an ordered list:
 * the first step's operand is the base solid, and each later
 * step applies its operation with its operand against the
 * accumulated result, left to right.
 *
 * The entity lives in the single config key
 * gpgpuShapeAuthoring (a JSON string, '' = nothing authored).
 * Operands are the serialisable forms only — primitives and
 * extrusions from lib/csgCore.ts. Session meshes are NOT
 * operands here (they cannot be written into config); the
 * surface connection that would feed them is a later stage.
 *
 * This module is pure: parse / serialise with byte-stable
 * round trips, conversion to the CSG core's operand forms,
 * and the evaluation fold with the operation runner injected
 * (the product injects lib/csg.ts runCsgOperation; tests
 * inject a recording double). Nothing here runs the worker.
 */

import {
  CSG_OPERATION_KINDS,
  CSG_PRIMITIVE_KINDS,
  isCsgExtrudeProfileKind,
  isCsgOperationKind,
  isCsgPrimitiveKind,
  type CsgMeshData,
  type CsgOperand,
  type CsgOperationKind,
  type CsgPrimitiveKind,
} from './csgCore';

export const SHAPE_AUTHORING_MAX_STEPS = 16;
export const SHAPE_AUTHORING_MAX_LENGTH = 262144;

export type ShapeAuthoringOperand =
  | {
      type: 'primitive';
      kind: CsgPrimitiveKind;
      size: number;
      segments: number;
      offset: readonly [number, number, number];
    }
  | {
      type: 'extrude';
      profile: 'square' | 'circle' | 'polygon';
      size: number;
      segments: number;
      height: number;
      divisions: number;
      twistDegrees: number;
      scaleTop: number;
      offset: readonly [number, number, number];
    }
  | {
      type: 'loft';
      sections: readonly ShapeAuthoringLoftSection[];
      pointsPerSection: number;
      offset: readonly [number, number, number];
    };

/** One cross-section of a loft operand (stage 2): a profile
 *  outline placed at height z along the loft axis, with its
 *  own scale and rotation. Sections are lofted in ascending
 *  z order regardless of authoring order. */
export interface ShapeAuthoringLoftSection {
  profile: 'square' | 'circle' | 'polygon';
  size: number;
  segments: number;
  z: number;
  scale: number;
  rotationDegrees: number;
}

export const SHAPE_AUTHORING_LOFT_MAX_SECTIONS = 8;

export interface ShapeAuthoringStep {
  /** The operation applied with this step's operand against
   *  the accumulated result. The first step's op is
   *  normalised to 'union' (it has no accumulated result to
   *  combine with; its operand IS the base). */
  op: CsgOperationKind;
  operand: ShapeAuthoringOperand;
}

export interface ShapeAuthoringDef {
  steps: readonly ShapeAuthoringStep[];
}

export const EMPTY_SHAPE_AUTHORING: ShapeAuthoringDef = { steps: [] };

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function offsetOr(value: unknown): readonly [number, number, number] {
  if (Array.isArray(value) && value.length >= 3) {
    return [finiteOr(value[0], 0), finiteOr(value[1], 0), finiteOr(value[2], 0)];
  }
  return [0, 0, 0];
}

function parseOperand(value: unknown): ShapeAuthoringOperand | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v.type === 'primitive') {
    if (!isCsgPrimitiveKind(v.kind)) return null;
    return {
      type: 'primitive',
      kind: v.kind,
      size: Math.min(64, Math.max(0.01, finiteOr(v.size, 2))),
      segments: Math.min(256, Math.max(3, Math.floor(finiteOr(v.segments, 32)))),
      offset: offsetOr(v.offset),
    };
  }
  if (v.type === 'loft') {
    if (!Array.isArray(v.sections)) return null;
    const sections: ShapeAuthoringLoftSection[] = [];
    for (const entry of v.sections) {
      if (sections.length >= SHAPE_AUTHORING_LOFT_MAX_SECTIONS) break;
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      if (!isCsgExtrudeProfileKind(e.profile) || e.profile === 'custom') continue;
      sections.push({
        profile: e.profile,
        size: Math.min(64, Math.max(0.01, finiteOr(e.size, 2))),
        segments: Math.min(256, Math.max(3, Math.floor(finiteOr(e.segments, 24)))),
        z: Math.min(1024, Math.max(-1024, finiteOr(e.z, 0))),
        scale: Math.min(16, Math.max(0.01, finiteOr(e.scale, 1))),
        rotationDegrees: Math.min(3600, Math.max(-3600, finiteOr(e.rotationDegrees, 0))),
      });
    }
    if (sections.length < 2) return null;
    return {
      type: 'loft',
      sections,
      pointsPerSection: Math.min(128, Math.max(4, Math.floor(finiteOr(v.pointsPerSection, 24)))),
      offset: offsetOr(v.offset),
    };
  }
  if (v.type === 'extrude') {
    if (!isCsgExtrudeProfileKind(v.profile) || v.profile === 'custom') return null;
    return {
      type: 'extrude',
      profile: v.profile,
      size: Math.min(64, Math.max(0.01, finiteOr(v.size, 2))),
      segments: Math.min(256, Math.max(3, Math.floor(finiteOr(v.segments, 24)))),
      height: Math.min(64, Math.max(0.01, finiteOr(v.height, 1))),
      divisions: Math.min(64, Math.max(1, Math.floor(finiteOr(v.divisions, 1)))),
      twistDegrees: Math.min(3600, Math.max(-3600, finiteOr(v.twistDegrees, 0))),
      scaleTop: Math.min(16, Math.max(0, finiteOr(v.scaleTop, 1))),
      offset: offsetOr(v.offset),
    };
  }
  return null;
}

/**
 * Parse the authored entity. Malformed steps are dropped with
 * an issue each; the first surviving step's op is normalised
 * to 'union'. Text over the cap, or JSON that is not an object
 * with a steps array, yields the empty def with an issue.
 */
export function parseShapeAuthoring(
  text: string | null | undefined,
): { def: ShapeAuthoringDef; issues: string[] } {
  const issues: string[] = [];
  if (!text) return { def: EMPTY_SHAPE_AUTHORING, issues };
  if (text.length > SHAPE_AUTHORING_MAX_LENGTH) {
    return { def: EMPTY_SHAPE_AUTHORING, issues: ['shape authoring text exceeds the size cap'] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { def: EMPTY_SHAPE_AUTHORING, issues: ['shape authoring is not valid JSON'] };
  }
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { steps?: unknown }).steps)) {
    return { def: EMPTY_SHAPE_AUTHORING, issues: ['shape authoring has no steps array'] };
  }
  const rawSteps = (raw as { steps: unknown[] }).steps;
  const steps: ShapeAuthoringStep[] = [];
  rawSteps.forEach((entry, index) => {
    if (steps.length >= SHAPE_AUTHORING_MAX_STEPS) {
      issues.push(`step ${index + 1} dropped: step cap ${SHAPE_AUTHORING_MAX_STEPS}`);
      return;
    }
    if (!entry || typeof entry !== 'object') {
      issues.push(`step ${index + 1} dropped: not an object`);
      return;
    }
    const e = entry as Record<string, unknown>;
    const operand = parseOperand(e.operand);
    if (!operand) {
      issues.push(`step ${index + 1} dropped: unusable operand`);
      return;
    }
    const op = isCsgOperationKind(e.op) ? e.op : 'union';
    steps.push({ op, operand });
  });
  if (steps.length > 0 && steps[0].op !== 'union') {
    steps[0] = { ...steps[0], op: 'union' };
  }
  return { def: { steps }, issues };
}

/** Serialise with a byte-stable round trip: parse(serialize(d))
 *  is d for every def parse can produce, and serialising the
 *  empty def yields ''. */
export function serializeShapeAuthoring(def: ShapeAuthoringDef): string {
  if (!def.steps || def.steps.length === 0) return '';
  return JSON.stringify({ steps: def.steps });
}

/** Convert one authored operand to the CSG core's operand. */
export function shapeAuthoringOperandToCsg(operand: ShapeAuthoringOperand): CsgOperand {
  if (operand.type === 'primitive') {
    return {
      type: 'primitive',
      spec: { kind: operand.kind, size: operand.size, segments: operand.segments, offset: operand.offset },
    };
  }
  if (operand.type === 'loft') {
    const mesh = buildLoftMesh(operand);
    return { type: 'mesh', positions: mesh.positions, indices: mesh.indices };
  }
  return {
    type: 'extrude',
    spec: {
      profile: operand.profile,
      size: operand.size,
      segments: operand.segments,
      height: operand.height,
      divisions: operand.divisions,
      twistDegrees: operand.twistDegrees,
      scaleTop: operand.scaleTop,
      offset: operand.offset,
    },
  };
}

/** The 2D outline points of one loft section profile
 *  (before scale / rotation), centred on the origin. */
function loftSectionOutline(section: ShapeAuthoringLoftSection): [number, number][] {
  const r = section.size / 2;
  if (section.profile === 'square') {
    return [[-r, -r], [r, -r], [r, r], [-r, r]];
  }
  const n = Math.max(3, section.segments);
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return pts;
}

/** Resample a closed outline to exactly k points by arc
 *  length (deterministic; the start point is preserved). */
function resampleClosedOutline(outline: readonly [number, number][], k: number): [number, number][] {
  const n = outline.length;
  const cum: number[] = [0];
  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    cum.push(cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = cum[n];
  const out: [number, number][] = [];
  let seg = 0;
  for (let i = 0; i < k; i++) {
    const target = (i / k) * total;
    while (seg < n - 1 && cum[seg + 1] < target) seg++;
    const a = outline[seg];
    const b = outline[(seg + 1) % n];
    const segLen = cum[seg + 1] - cum[seg];
    const t = segLen > 0 ? (target - cum[seg]) / segLen : 0;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

/**
 * Build the loft solid (stage 2): sections sorted by
 * ascending z, every outline resampled to pointsPerSection
 * points so any profile mix lofts cleanly, side walls as
 * quad strips and flat fan caps at both ends. Winding is
 * outward (positive signed volume for CCW outlines). The
 * operand offset is applied to every vertex.
 */
export function buildLoftMesh(operand: Extract<ShapeAuthoringOperand, { type: 'loft' }>): CsgMeshData {
  const sections = [...operand.sections].sort((a, b) => a.z - b.z);
  const k = operand.pointsPerSection;
  const rings: [number, number, number][][] = sections.map((section) => {
    const outline = resampleClosedOutline(loftSectionOutline(section), k);
    const rot = (section.rotationDegrees * Math.PI) / 180;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    return outline.map(([x, y]) => {
      const sx = x * section.scale;
      const sy = y * section.scale;
      return [
        sx * cos - sy * sin + operand.offset[0],
        sx * sin + sy * cos + operand.offset[1],
        section.z + operand.offset[2],
      ] as [number, number, number];
    });
  });
  const positions: number[] = [];
  const indices: number[] = [];
  const pushVertex = (v: [number, number, number]): number => {
    positions.push(v[0], v[1], v[2]);
    return positions.length / 3 - 1;
  };
  const ringStart: number[] = [];
  for (const ring of rings) {
    ringStart.push(positions.length / 3);
    for (const v of ring) pushVertex(v);
  }
  // Side walls.
  for (let s = 0; s < rings.length - 1; s++) {
    for (let i = 0; i < k; i++) {
      const a = ringStart[s] + i;
      const b = ringStart[s] + ((i + 1) % k);
      const c = ringStart[s + 1] + ((i + 1) % k);
      const d = ringStart[s + 1] + i;
      indices.push(a, b, c, a, c, d);
    }
  }
  // Caps: fans around each end ring's centroid.
  const cap = (ringIdx: number, flip: boolean) => {
    const ring = rings[ringIdx];
    const centroid: [number, number, number] = [0, 0, 0];
    for (const v of ring) {
      centroid[0] += v[0] / k;
      centroid[1] += v[1] / k;
      centroid[2] += v[2] / k;
    }
    const centre = pushVertex(centroid);
    for (let i = 0; i < k; i++) {
      const a = ringStart[ringIdx] + i;
      const b = ringStart[ringIdx] + ((i + 1) % k);
      if (flip) indices.push(centre, b, a);
      else indices.push(centre, a, b);
    }
  };
  cap(0, true);
  cap(rings.length - 1, false);
  return {
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
  };
}

export type ShapeAuthoringRunner = (
  a: CsgOperand,
  b: CsgOperand,
  op: CsgOperationKind,
) => Promise<CsgMeshData>;

/**
 * Evaluate the sequence as a left fold through the injected
 * runner: the base operand runs against the second step
 * first, and each result becomes the next step's mesh operand
 * A. A def with a single step has no operation to run — its
 * operand is returned as the plan's base without calling the
 * runner (building a lone primitive is the surface stage's
 * work, not an operation). Returns null for an empty def.
 */
export async function evaluateShapeAuthoring(
  def: ShapeAuthoringDef,
  runOp: ShapeAuthoringRunner,
): Promise<{ mesh: CsgMeshData | null; base: CsgOperand | null; operationsRun: number }> {
  if (def.steps.length === 0) return { mesh: null, base: null, operationsRun: 0 };
  let acc: CsgOperand = shapeAuthoringOperandToCsg(def.steps[0].operand);
  let operationsRun = 0;
  for (let i = 1; i < def.steps.length; i++) {
    const step = def.steps[i];
    const result = await runOp(acc, shapeAuthoringOperandToCsg(step.operand), step.op);
    operationsRun += 1;
    acc = { type: 'mesh', positions: result.positions, indices: result.indices };
  }
  if (operationsRun === 0) return { mesh: null, base: acc, operationsRun };
  const meshOperand = acc as { type: 'mesh'; positions: Float32Array; indices: Uint32Array | null };
  return {
    mesh: { positions: meshOperand.positions, indices: (meshOperand.indices ?? new Uint32Array(0)) as Uint32Array },
    base: null,
    operationsRun,
  };
}

/** One-line summary for panel rows: step count and the op
 *  sequence, or the empty marker. */
export function summarizeShapeAuthoring(def: ShapeAuthoringDef): string {
  if (def.steps.length === 0) return '（未著述）';
  const ops = def.steps.slice(1).map((s) => s.op).join(' → ');
  return `${def.steps.length} ステップ${ops ? `（${ops}）` : ''}`;
}

export const SHAPE_AUTHORING_OPS = CSG_OPERATION_KINDS;
export const SHAPE_AUTHORING_PRIMITIVES = CSG_PRIMITIVE_KINDS;

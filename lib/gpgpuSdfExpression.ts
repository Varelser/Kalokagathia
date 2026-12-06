/**
 * SDF expression (Forma phase 1, unit SDF-EXPR): an authored
 * signed-distance expression tree — primitives composed with
 * union / difference / intersection / smooth union / offset —
 * carried in the single config key gpgpuSdfExprSource (a JSON
 * string, '' = nothing authored).
 *
 * This module is pure: parse / serialise with byte-stable round
 * trips, the TS-canonical evaluator, bounding volumes, and the
 * volume fill sampler. The grid bake and its async management
 * live in lib/sdfExpressionCollider.ts; the grid contract is the
 * mesh SDF's (lib/meshSdfCollider.ts), so a baked expression is
 * consumed by the sim passes exactly like a baked mesh.
 *
 * Primitive formulas generalise the TS twin in
 * lib/particleLifeBehavior.ts (sdfDistance) — the same formulas
 * at the legacy parameters, pinned by the dedicated test:
 *   sphere  r = size;  box  h = (size, size, size);
 *   torus   R = size, r = 0.35 * size;
 *   capsule h = size, r = 0.4 * size;
 *   gyroid  field * size * 0.227, wave number pi / size.
 * The cylinder is new (capped cylinder, standard form). All
 * formulas are written as implementations of the standard
 * distance formulas (Quilez's distance-functions catalogue is
 * the reference for the forms); no source text is copied.
 *
 * Interior distances (design §4.3, ruling 2026-12-06): the
 * primary-source check of Quilez's "Interior Distances" article
 * found NO algebraic correction formula in the source — the
 * article lists workarounds only (ignore it / model in negative
 * space / model both sides / 2D outline SDFs / exact
 * primitives), and the true interior distance of a union is not
 * determined by the two operand values alone. The evaluator
 * therefore carries, next to each value, the closest point on
 * the operand's surface:
 *   - outside the union, the value is exactly the naive min
 *     composition (the correction never applies);
 *   - inside, wherever the winning operand's closest point is
 *     not buried in the other operand, the union value is the
 *     exact true distance;
 *   - where both closest points are buried (the overlap core),
 *     two spheres are resolved in closed form (the distance to
 *     the intersection circle of the two sphere surfaces);
 *   - any other buried core keeps the naive min value — the
 *     conventional underestimate, i.e. no regression versus the
 *     legacy composition. A general core treatment (numerical
 *     projection / closest-point generalisation) is left as a
 *     phase-2 candidate.
 * Difference and intersection keep the conventional max form
 * (a lower bound in the interior, exactly as the CSG table in
 * the distance-functions article presents them); the interior
 * correction above applies to union only. The smooth union is
 * the polynomial smin (a lower bound inside the blend band,
 * exact outside it).
 */

import { OBJ_MORPH_SAMPLE_COUNT, type ObjSampleResult } from './objMorph';
import { createSeededRng } from './seededRng';

export const SDF_EXPR_MAX_LENGTH = 262144;
export const SDF_EXPR_MAX_NODES = 128;
export const SDF_EXPR_MAX_DEPTH = 16;
/** Fixed fill seed: the same expression always fills identically. */
export const SDF_EXPR_SAMPLE_SEED = 0x5df3;

export type SdfVec3 = readonly [number, number, number];

export type SdfPrimitiveNode =
  | { op: 'sphere'; c: SdfVec3; rot?: SdfVec3; r: number }
  | { op: 'box'; c: SdfVec3; rot?: SdfVec3; h: SdfVec3 }
  | { op: 'torus'; c: SdfVec3; rot?: SdfVec3; R: number; r: number }
  | { op: 'capsule'; c: SdfVec3; rot?: SdfVec3; h: number; r: number }
  | { op: 'cylinder'; c: SdfVec3; rot?: SdfVec3; h: number; r: number }
  | { op: 'gyroid'; c: SdfVec3; rot?: SdfVec3; size: number; clip: number };

export type SdfExprNode =
  | SdfPrimitiveNode
  | { op: 'offset'; d: number; a: SdfExprNode }
  | { op: 'union'; a: SdfExprNode; b: SdfExprNode }
  | { op: 'diff'; a: SdfExprNode; b: SdfExprNode }
  | { op: 'inter'; a: SdfExprNode; b: SdfExprNode }
  | { op: 'sunion'; k: number; a: SdfExprNode; b: SdfExprNode };

export interface SdfExpressionTree {
  v: 1;
  root: SdfExprNode;
}

export type SdfParseResult =
  | { ok: true; tree: SdfExpressionTree }
  | { ok: false; reason: string };

// ---------------------------------------------------------------------------
// Parse / serialise

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function readNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function readSize(v: unknown): number | null {
  const n = readNum(v);
  return n !== null && n >= 0 ? n : null;
}

function readVec3(v: unknown): [number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const x = readNum(v[0]);
  const y = readNum(v[1]);
  const z = readNum(v[2]);
  return x !== null && y !== null && z !== null ? [x, y, z] : null;
}

class SdfParseError extends Error {}

function fail(reason: string): never {
  throw new SdfParseError(reason);
}

function parseNode(raw: unknown, depth: number, counter: { nodes: number }): SdfExprNode {
  if (depth > SDF_EXPR_MAX_DEPTH) fail('too-deep');
  counter.nodes += 1;
  if (counter.nodes > SDF_EXPR_MAX_NODES) fail('too-many-nodes');
  if (!isRecord(raw)) fail('invalid-node');
  const op = raw.op;
  if (op === 'offset') {
    const d = readNum(raw.d);
    if (d === null) fail('invalid-node');
    return { op, d, a: parseNode(raw.a, depth + 1, counter) };
  }
  if (op === 'union' || op === 'diff' || op === 'inter') {
    return {
      op,
      a: parseNode(raw.a, depth + 1, counter),
      b: parseNode(raw.b, depth + 1, counter),
    } as SdfExprNode;
  }
  if (op === 'sunion') {
    const k = readNum(raw.k);
    if (k === null || k <= 0) fail('invalid-node');
    return {
      op,
      k,
      a: parseNode(raw.a, depth + 1, counter),
      b: parseNode(raw.b, depth + 1, counter),
    };
  }
  if (op === 'sphere' || op === 'box' || op === 'torus' || op === 'capsule'
    || op === 'cylinder' || op === 'gyroid') {
    const c = readVec3(raw.c);
    if (!c) fail('invalid-node');
    let rot: SdfVec3 | undefined;
    if (raw.rot !== undefined) {
      const r = readVec3(raw.rot);
      if (!r) fail('invalid-node');
      rot = r;
    }
    const base = rot ? { c, rot } : { c };
    if (op === 'sphere') {
      const r = readSize(raw.r);
      if (r === null) fail('invalid-node');
      return { op, ...base, r };
    }
    if (op === 'box') {
      const h = readVec3(raw.h);
      if (!h || h[0] < 0 || h[1] < 0 || h[2] < 0) fail('invalid-node');
      return { op, ...base, h };
    }
    if (op === 'torus') {
      const R = readSize(raw.R);
      const r = readSize(raw.r);
      if (R === null || r === null) fail('invalid-node');
      return { op, ...base, R, r };
    }
    if (op === 'capsule' || op === 'cylinder') {
      const h = readSize(raw.h);
      const r = readSize(raw.r);
      if (h === null || r === null) fail('invalid-node');
      return { op, ...base, h, r };
    }
    const size = readSize(raw.size);
    const clip = readSize(raw.clip);
    if (size === null || size <= 0 || clip === null) fail('invalid-node');
    return { op, ...base, size, clip };
  }
  return fail('unknown-op');
}

/**
 * Parse the serialised expression. '' (or whitespace) is "no
 * expression" and returns null; a malformed non-empty source is
 * a reasoned refusal, never a throw.
 */
export function parseSdfExpression(source: string): SdfParseResult | null {
  if (!(source || '').trim()) return null;
  if (source.length > SDF_EXPR_MAX_LENGTH) return { ok: false, reason: 'too-long' };
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return { ok: false, reason: 'invalid-json' };
  }
  if (!isRecord(raw) || raw.v !== 1 || raw.root === undefined) {
    return { ok: false, reason: 'unsupported-version' };
  }
  try {
    const counter = { nodes: 0 };
    const root = parseNode(raw.root, 1, counter);
    return { ok: true, tree: { v: 1, root } };
  } catch (e) {
    if (e instanceof SdfParseError) return { ok: false, reason: e.message };
    throw e;
  }
}

function nodeToJson(node: SdfExprNode): Record<string, unknown> {
  switch (node.op) {
    case 'sphere': {
      const o: Record<string, unknown> = { op: 'sphere', c: [...node.c] };
      if (node.rot) o.rot = [...node.rot];
      o.r = node.r;
      return o;
    }
    case 'box': {
      const o: Record<string, unknown> = { op: 'box', c: [...node.c] };
      if (node.rot) o.rot = [...node.rot];
      o.h = [...node.h];
      return o;
    }
    case 'torus': {
      const o: Record<string, unknown> = { op: 'torus', c: [...node.c] };
      if (node.rot) o.rot = [...node.rot];
      o.R = node.R;
      o.r = node.r;
      return o;
    }
    case 'capsule':
    case 'cylinder': {
      const o: Record<string, unknown> = { op: node.op, c: [...node.c] };
      if (node.rot) o.rot = [...node.rot];
      o.h = node.h;
      o.r = node.r;
      return o;
    }
    case 'gyroid': {
      const o: Record<string, unknown> = { op: 'gyroid', c: [...node.c] };
      if (node.rot) o.rot = [...node.rot];
      o.size = node.size;
      o.clip = node.clip;
      return o;
    }
    case 'offset':
      return { op: 'offset', d: node.d, a: nodeToJson(node.a) };
    case 'union':
    case 'diff':
    case 'inter':
      return { op: node.op, a: nodeToJson(node.a), b: nodeToJson(node.b) };
    case 'sunion':
      return { op: 'sunion', k: node.k, a: nodeToJson(node.a), b: nodeToJson(node.b) };
    default:
      throw new Error('unreachable');
  }
}

/** Serialise with a fixed key order: parse ∘ serialise ∘ parse
 *  is byte-stable (pinned by the dedicated test). */
export function serializeSdfExpression(tree: SdfExpressionTree): string {
  return JSON.stringify({ v: 1, root: nodeToJson(tree.root) });
}

export function sdfExpressionNodeCount(tree: SdfExpressionTree): number {
  let count = 0;
  const walk = (n: SdfExprNode): void => {
    count += 1;
    if (n.op === 'offset') walk(n.a);
    else if (n.op === 'union' || n.op === 'diff' || n.op === 'inter' || n.op === 'sunion') {
      walk(n.a);
      walk(n.b);
    }
  };
  walk(tree.root);
  return count;
}

// ---------------------------------------------------------------------------
// Evaluator (compiled tree; each value carries its closest point)

type Mat3 = readonly number[]; // 9 elements, row-major (local -> world)

type CompiledNode =
  | { kind: 'sphere'; c: SdfVec3; rot: Mat3 | null; rotT: Mat3 | null; r: number }
  | { kind: 'box'; c: SdfVec3; rot: Mat3 | null; rotT: Mat3 | null; h: SdfVec3 }
  | { kind: 'torus'; c: SdfVec3; rot: Mat3 | null; rotT: Mat3 | null; R: number; r: number }
  | { kind: 'capsule'; c: SdfVec3; rot: Mat3 | null; rotT: Mat3 | null; h: number; r: number }
  | { kind: 'cylinder'; c: SdfVec3; rot: Mat3 | null; rotT: Mat3 | null; h: number; r: number }
  | { kind: 'gyroid'; c: SdfVec3; rot: Mat3 | null; rotT: Mat3 | null; size: number; clip: number }
  | { kind: 'offset'; d: number; a: CompiledNode }
  | { kind: 'union'; a: CompiledNode; b: CompiledNode }
  | { kind: 'diff'; a: CompiledNode; b: CompiledNode }
  | { kind: 'inter'; a: CompiledNode; b: CompiledNode }
  | { kind: 'sunion'; k: number; a: CompiledNode; b: CompiledNode };

/** R = Rz * Ry * Rx for Euler angles in degrees (XYZ order). */
function rotationMatrix(rot: SdfVec3): Mat3 {
  const rx = (rot[0] * Math.PI) / 180;
  const ry = (rot[1] * Math.PI) / 180;
  const rz = (rot[2] * Math.PI) / 180;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  return [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
}

function transpose(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

function compileNode(node: SdfExprNode): CompiledNode {
  switch (node.op) {
    case 'offset':
      return { kind: 'offset', d: node.d, a: compileNode(node.a) };
    case 'union':
      return { kind: 'union', a: compileNode(node.a), b: compileNode(node.b) };
    case 'diff':
      return { kind: 'diff', a: compileNode(node.a), b: compileNode(node.b) };
    case 'inter':
      return { kind: 'inter', a: compileNode(node.a), b: compileNode(node.b) };
    case 'sunion':
      return { kind: 'sunion', k: node.k, a: compileNode(node.a), b: compileNode(node.b) };
    default: {
      const rot = node.rot ? rotationMatrix(node.rot) : null;
      const rotT = rot ? transpose(rot) : null;
      switch (node.op) {
        case 'sphere':
          return { kind: 'sphere', c: node.c, rot, rotT, r: node.r };
        case 'box':
          return { kind: 'box', c: node.c, rot, rotT, h: node.h };
        case 'torus':
          return { kind: 'torus', c: node.c, rot, rotT, R: node.R, r: node.r };
        case 'capsule':
          return { kind: 'capsule', c: node.c, rot, rotT, h: node.h, r: node.r };
        case 'cylinder':
          return { kind: 'cylinder', c: node.c, rot, rotT, h: node.h, r: node.r };
        case 'gyroid':
          return { kind: 'gyroid', c: node.c, rot, rotT, size: node.size, clip: node.clip };
        default:
          throw new Error('unreachable');
      }
    }
  }
}

const compiledCache = new WeakMap<SdfExpressionTree, CompiledNode>();

function compile(tree: SdfExpressionTree): CompiledNode {
  let c = compiledCache.get(tree);
  if (!c) {
    c = compileNode(tree.root);
    compiledCache.set(tree, c);
  }
  return c;
}

interface EvalResult {
  d: number;
  /** Closest point on the (sub-)surface, authoring coordinates. */
  px: number;
  py: number;
  pz: number;
  /** True when d is the exact distance and (p*) is a true
   *  closest point (false for the gyroid field, the sunion blend
   *  band, and uncorrected buried cores). */
  exact: boolean;
}

function applyMat(m: Mat3, x: number, y: number, z: number): [number, number, number] {
  return [
    m[0] * x + m[1] * y + m[2] * z,
    m[3] * x + m[4] * y + m[5] * z,
    m[6] * x + m[7] * y + m[8] * z,
  ];
}

type PrimNode = Extract<CompiledNode, { c: SdfVec3 }>;

/** Evaluate a primitive in its local frame, then map the closest
 *  point back to authoring coordinates. */
function evalPrimitive(n: PrimNode, x: number, y: number, z: number): EvalResult {
  const dx = x - n.c[0];
  const dy = y - n.c[1];
  const dz = z - n.c[2];
  const q = n.rotT ? applyMat(n.rotT, dx, dy, dz) : ([dx, dy, dz] as [number, number, number]);
  const qx = q[0];
  const qy = q[1];
  const qz = q[2];
  let d = 0;
  let lx = 0;
  let ly = 0;
  let lz = 0;
  let exact = true;
  switch (n.kind) {
    case 'sphere': {
      const L = Math.hypot(qx, qy, qz);
      if (L > 1e-12) {
        const s = n.r / L;
        lx = qx * s;
        ly = qy * s;
        lz = qz * s;
        d = L - n.r;
      } else {
        lx = n.r;
        d = -n.r;
      }
      break;
    }
    case 'box': {
      const [hx, hy, hz] = n.h;
      const ax = Math.abs(qx);
      const ay = Math.abs(qy);
      const az = Math.abs(qz);
      if (ax > hx || ay > hy || az > hz) {
        lx = Math.max(-hx, Math.min(hx, qx));
        ly = Math.max(-hy, Math.min(hy, qy));
        lz = Math.max(-hz, Math.min(hz, qz));
        d = Math.hypot(qx - lx, qy - ly, qz - lz);
      } else {
        const px = hx - ax;
        const py = hy - ay;
        const pz = hz - az;
        lx = qx;
        ly = qy;
        lz = qz;
        if (px <= py && px <= pz) {
          lx = qx >= 0 ? hx : -hx;
          d = -px;
        } else if (py <= pz) {
          ly = qy >= 0 ? hy : -hy;
          d = -py;
        } else {
          lz = qz >= 0 ? hz : -hz;
          d = -pz;
        }
      }
      break;
    }
    case 'torus': {
      const L = Math.hypot(qx, qz);
      const wx = L > 1e-12 ? (n.R * qx) / L : n.R;
      const wz = L > 1e-12 ? (n.R * qz) / L : 0;
      const vx = qx - wx;
      const vy = qy;
      const vz = qz - wz;
      const vl = Math.hypot(vx, vy, vz);
      if (vl > 1e-12) {
        const s = n.r / vl;
        lx = wx + vx * s;
        ly = vy * s;
        lz = wz + vz * s;
        d = vl - n.r;
      } else {
        lx = wx;
        ly = n.r;
        lz = wz;
        d = -n.r;
      }
      break;
    }
    case 'capsule': {
      const sy = Math.max(-n.h, Math.min(n.h, qy));
      const vx = qx;
      const vy = qy - sy;
      const vz = qz;
      const vl = Math.hypot(vx, vy, vz);
      if (vl > 1e-12) {
        const s = n.r / vl;
        lx = vx * s;
        ly = sy + vy * s;
        lz = vz * s;
        d = vl - n.r;
      } else {
        lx = n.r;
        ly = sy;
        d = -n.r;
      }
      break;
    }
    case 'cylinder': {
      const rho = Math.hypot(qx, qz);
      const ux = rho > 1e-12 ? qx / rho : 1;
      const uz = rho > 1e-12 ? qz / rho : 0;
      if (rho > n.r || Math.abs(qy) > n.h) {
        const cr = Math.max(0, Math.min(n.r, rho));
        const cy = Math.max(-n.h, Math.min(n.h, qy));
        lx = cr * ux;
        ly = cy;
        lz = cr * uz;
        d = Math.hypot(qx - lx, qy - ly, qz - lz);
      } else {
        const side = n.r - rho;
        const top = n.h - qy;
        const bottom = n.h + qy;
        if (side <= top && side <= bottom) {
          lx = n.r * ux;
          ly = qy;
          lz = n.r * uz;
          d = -side;
        } else if (top <= bottom) {
          lx = qx;
          ly = n.h;
          lz = qz;
          d = -top;
        } else {
          lx = qx;
          ly = -n.h;
          lz = qz;
          d = -bottom;
        }
      }
      break;
    }
    case 'gyroid': {
      const k = Math.PI / Math.max(n.size, 1);
      const field = Math.sin(qx * k) * Math.cos(qy * k)
        + Math.sin(qy * k) * Math.cos(qz * k)
        + Math.sin(qz * k) * Math.cos(qx * k);
      const g = field * n.size * 0.227;
      const clipD = Math.hypot(qx, qy, qz) - n.clip;
      d = Math.max(g, clipD);
      if (clipD >= g) {
        const L = Math.hypot(qx, qy, qz);
        if (L > 1e-12) {
          const s = n.clip / L;
          lx = qx * s;
          ly = qy * s;
          lz = qz * s;
        } else {
          lx = n.clip;
        }
      } else {
        lx = qx;
        ly = qy;
        lz = qz;
      }
      exact = false; // the gyroid field is not a true distance
      break;
    }
  }
  const w = n.rot ? applyMat(n.rot, lx, ly, lz) : ([lx, ly, lz] as [number, number, number]);
  return { d, px: w[0] + n.c[0], py: w[1] + n.c[1], pz: w[2] + n.c[2], exact };
}

/** Closed form for the buried core of two spheres: the distance
 *  from p to the intersection circle of the two sphere surfaces
 *  (the only part of the union boundary near a core point). */
function sphereUnionCore(
  a: Extract<CompiledNode, { kind: 'sphere' }>,
  b: Extract<CompiledNode, { kind: 'sphere' }>,
  x: number,
  y: number,
  z: number,
): EvalResult | null {
  const ax = b.c[0] - a.c[0];
  const ay = b.c[1] - a.c[1];
  const az = b.c[2] - a.c[2];
  const L = Math.hypot(ax, ay, az);
  if (!(L > 1e-12)) return null;
  const ux = ax / L;
  const uy = ay / L;
  const uz = az / L;
  const t = (L * L + a.r * a.r - b.r * b.r) / (2 * L);
  const h2 = a.r * a.r - t * t;
  if (!(h2 > 0)) return null;
  const h = Math.sqrt(h2);
  const ccx = a.c[0] + t * ux;
  const ccy = a.c[1] + t * uy;
  const ccz = a.c[2] + t * uz;
  const wx = x - ccx;
  const wy = y - ccy;
  const wz = z - ccz;
  const s = wx * ux + wy * uy + wz * uz;
  const rx = wx - s * ux;
  const ry = wy - s * uy;
  const rz = wz - s * uz;
  const rl = Math.hypot(rx, ry, rz);
  let px: number;
  let py: number;
  let pz: number;
  if (rl > 1e-12) {
    const f = h / rl;
    px = ccx + rx * f;
    py = ccy + ry * f;
    pz = ccz + rz * f;
  } else {
    // p on the axis: any circle point; pick a perpendicular.
    const ex = Math.abs(ux) < 0.9 ? 1 : 0;
    const ey = Math.abs(ux) < 0.9 ? 0 : 1;
    let vx = uy * 0 - uz * ey;
    let vy = uz * ex - ux * 0;
    let vz = ux * ey - uy * ex;
    const vl = Math.hypot(vx, vy, vz) || 1;
    vx = (vx / vl) * h;
    vy = (vy / vl) * h;
    vz = (vz / vl) * h;
    px = ccx + vx;
    py = ccy + vy;
    pz = ccz + vz;
  }
  return { d: -Math.hypot(s, rl - h), px, py, pz, exact: true };
}

function evalNode(n: CompiledNode, x: number, y: number, z: number): EvalResult {
  switch (n.kind) {
    case 'sphere':
    case 'box':
    case 'torus':
    case 'capsule':
    case 'cylinder':
    case 'gyroid':
      return evalPrimitive(n, x, y, z);
    case 'offset': {
      const e = evalNode(n.a, x, y, z);
      const d = e.d + n.d;
      if (!e.exact || e.d === 0) return { d, px: e.px, py: e.py, pz: e.pz, exact: false };
      const vx = e.px - x;
      const vy = e.py - y;
      const vz = e.pz - z;
      const L = Math.hypot(vx, vy, vz);
      if (!(L > 1e-12) || Math.sign(d) !== Math.sign(e.d)) {
        return { d, px: e.px, py: e.py, pz: e.pz, exact: false };
      }
      const s = Math.abs(d) / L;
      return { d, px: x + vx * s, py: y + vy * s, pz: z + vz * s, exact: true };
    }
    case 'union': {
      const ea = evalNode(n.a, x, y, z);
      const eb = evalNode(n.b, x, y, z);
      const dMin = Math.min(ea.d, eb.d);
      if (dMin >= 0) {
        const w = ea.d <= eb.d ? ea : eb;
        return { d: dMin, px: w.px, py: w.py, pz: w.pz, exact: w.exact };
      }
      // Inside: a closest point is on the union boundary iff it
      // is not buried in the other operand.
      const bAtA = evalNode(n.b, ea.px, ea.py, ea.pz).d;
      const aAtB = evalNode(n.a, eb.px, eb.py, eb.pz).d;
      const candA = bAtA >= 0 ? Math.hypot(x - ea.px, y - ea.py, z - ea.pz) : Infinity;
      const candB = aAtB >= 0 ? Math.hypot(x - eb.px, y - eb.py, z - eb.pz) : Infinity;
      if (candA !== Infinity || candB !== Infinity) {
        if (candA <= candB) return { d: -candA, px: ea.px, py: ea.py, pz: ea.pz, exact: ea.exact };
        return { d: -candB, px: eb.px, py: eb.py, pz: eb.pz, exact: eb.exact };
      }
      if (n.a.kind === 'sphere' && n.b.kind === 'sphere') {
        const core = sphereUnionCore(n.a, n.b, x, y, z);
        if (core) return core;
      }
      const w = ea.d <= eb.d ? ea : eb;
      return { d: dMin, px: w.px, py: w.py, pz: w.pz, exact: false };
    }
    case 'diff': {
      const ea = evalNode(n.a, x, y, z);
      const eb = evalNode(n.b, x, y, z);
      const d = Math.max(ea.d, -eb.d);
      const w = ea.d >= -eb.d ? ea : eb;
      return { d, px: w.px, py: w.py, pz: w.pz, exact: ea.exact && eb.exact };
    }
    case 'inter': {
      const ea = evalNode(n.a, x, y, z);
      const eb = evalNode(n.b, x, y, z);
      const d = Math.max(ea.d, eb.d);
      const w = ea.d >= eb.d ? ea : eb;
      return { d, px: w.px, py: w.py, pz: w.pz, exact: ea.exact && eb.exact };
    }
    case 'sunion': {
      const ea = evalNode(n.a, x, y, z);
      const eb = evalNode(n.b, x, y, z);
      const h = Math.max(0, Math.min(1, 0.5 + (0.5 * (eb.d - ea.d)) / n.k));
      const d = eb.d * (1 - h) + ea.d * h - n.k * h * (1 - h);
      const w = ea.d <= eb.d ? ea : eb;
      const exact = w.exact && Math.abs(ea.d - eb.d) >= n.k;
      return { d, px: w.px, py: w.py, pz: w.pz, exact };
    }
    default:
      throw new Error('unreachable');
  }
}

/** The TS-canonical evaluator: signed distance of the composed
 *  field at an authoring-space point (negative inside). */
export function evaluateSdfExpression(
  tree: SdfExpressionTree,
  x: number,
  y: number,
  z: number,
): number {
  return evalNode(compile(tree), x, y, z).d;
}

/** Outward field normal by central differences (step relative
 *  to the bounding sphere, the TS twin's fallback to +Y for a
 *  degenerate gradient). */
export function evaluateSdfExpressionNormal(
  tree: SdfExpressionTree,
  x: number,
  y: number,
  z: number,
): [number, number, number] {
  const root = compile(tree);
  const radius = sdfExpressionBounds(tree).radius;
  const eps = radius > 0 && Number.isFinite(radius) ? radius * 1e-3 : 1e-3;
  const gx = evalNode(root, x + eps, y, z).d - evalNode(root, x - eps, y, z).d;
  const gy = evalNode(root, x, y + eps, z).d - evalNode(root, x, y - eps, z).d;
  const gz = evalNode(root, x, y, z + eps).d - evalNode(root, x, y, z - eps).d;
  const len = Math.hypot(gx, gy, gz);
  if (!(len > 0.0001)) return [0, 1, 0];
  return [gx / len, gy / len, gz / len];
}

// ---------------------------------------------------------------------------
// Bounds (bounding sphere + AABB, by induction over the tree)

export interface SdfExpressionBounds {
  center: [number, number, number];
  radius: number;
  aabbMin: [number, number, number];
  aabbMax: [number, number, number];
}

interface BoundsAcc {
  cx: number;
  cy: number;
  cz: number;
  radius: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

function primBounds(node: SdfPrimitiveNode): BoundsAcc {
  let radius: number;
  let ex: number;
  let ey: number;
  let ez: number;
  switch (node.op) {
    case 'sphere':
      radius = node.r;
      ex = node.r;
      ey = node.r;
      ez = node.r;
      break;
    case 'box':
      radius = Math.hypot(node.h[0], node.h[1], node.h[2]);
      [ex, ey, ez] = node.h;
      break;
    case 'torus':
      radius = node.R + node.r;
      ex = node.R + node.r;
      ey = node.r;
      ez = node.R + node.r;
      break;
    case 'capsule':
      radius = node.h + node.r;
      ex = node.r;
      ey = node.h + node.r;
      ez = node.r;
      break;
    case 'cylinder':
      radius = Math.hypot(node.r, node.h);
      ex = node.r;
      ey = node.h;
      ez = node.r;
      break;
    case 'gyroid':
      radius = node.clip;
      ex = node.clip;
      ey = node.clip;
      ez = node.clip;
      break;
    default:
      throw new Error('unreachable');
  }
  let hx = ex;
  let hy = ey;
  let hz = ez;
  if (node.rot) {
    const m = rotationMatrix(node.rot);
    hx = Math.abs(m[0]) * ex + Math.abs(m[1]) * ey + Math.abs(m[2]) * ez;
    hy = Math.abs(m[3]) * ex + Math.abs(m[4]) * ey + Math.abs(m[5]) * ez;
    hz = Math.abs(m[6]) * ex + Math.abs(m[7]) * ey + Math.abs(m[8]) * ez;
  }
  const [cx, cy, cz] = node.c;
  return {
    cx, cy, cz, radius,
    minX: cx - hx, minY: cy - hy, minZ: cz - hz,
    maxX: cx + hx, maxY: cy + hy, maxZ: cz + hz,
  };
}

function enclosingSphere(a: BoundsAcc, b: BoundsAcc): { cx: number; cy: number; cz: number; radius: number } {
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const dz = b.cz - a.cz;
  const dist = Math.hypot(dx, dy, dz);
  if (dist + Math.min(a.radius, b.radius) <= Math.max(a.radius, b.radius) || dist === 0) {
    const big = a.radius >= b.radius ? a : b;
    return { cx: big.cx, cy: big.cy, cz: big.cz, radius: big.radius };
  }
  const radius = (dist + a.radius + b.radius) / 2;
  const t = (radius - a.radius) / dist;
  return { cx: a.cx + dx * t, cy: a.cy + dy * t, cz: a.cz + dz * t, radius };
}

function nodeBounds(node: SdfExprNode): BoundsAcc {
  switch (node.op) {
    case 'offset': {
      const a = nodeBounds(node.a);
      const grow = Math.max(0, -node.d);
      return {
        ...a,
        radius: Math.max(0, a.radius - node.d),
        minX: a.minX - grow, minY: a.minY - grow, minZ: a.minZ - grow,
        maxX: a.maxX + grow, maxY: a.maxY + grow, maxZ: a.maxZ + grow,
      };
    }
    case 'union':
    case 'sunion': {
      const a = nodeBounds(node.a);
      const b = nodeBounds(node.b);
      const s = enclosingSphere(a, b);
      const extra = node.op === 'sunion' ? node.k : 0;
      return {
        cx: s.cx, cy: s.cy, cz: s.cz, radius: s.radius + extra,
        minX: Math.min(a.minX, b.minX) - extra,
        minY: Math.min(a.minY, b.minY) - extra,
        minZ: Math.min(a.minZ, b.minZ) - extra,
        maxX: Math.max(a.maxX, b.maxX) + extra,
        maxY: Math.max(a.maxY, b.maxY) + extra,
        maxZ: Math.max(a.maxZ, b.maxZ) + extra,
      };
    }
    case 'inter': {
      const a = nodeBounds(node.a);
      const b = nodeBounds(node.b);
      const small = a.radius <= b.radius ? a : b;
      const minX = Math.max(a.minX, b.minX);
      const minY = Math.max(a.minY, b.minY);
      const minZ = Math.max(a.minZ, b.minZ);
      const maxX = Math.min(a.maxX, b.maxX);
      const maxY = Math.min(a.maxY, b.maxY);
      const maxZ = Math.min(a.maxZ, b.maxZ);
      if (minX > maxX || minY > maxY || minZ > maxZ) return small;
      return { ...small, minX, minY, minZ, maxX, maxY, maxZ };
    }
    case 'diff':
      return nodeBounds(node.a);
    default:
      return primBounds(node);
  }
}

/** Bounding sphere (normalisation / sampling domain) and AABB
 *  (feature-size estimate) of the whole expression. */
export function sdfExpressionBounds(tree: SdfExpressionTree): SdfExpressionBounds {
  const b = nodeBounds(tree.root);
  return {
    center: [b.cx, b.cy, b.cz],
    radius: b.radius,
    aabbMin: [b.minX, b.minY, b.minZ],
    aabbMax: [b.maxX, b.maxY, b.maxZ],
  };
}

// ---------------------------------------------------------------------------
// Volume fill (design §6): rejection sampling inside the
// bounding sphere, ObjSampleResult-shaped, deterministic.

/**
 * Sample the solid volume of an expression. Points come back in
 * the same normalised domain as lib/objMorph.ts (bounding-sphere
 * centre at the origin, radius 1) and normals are the field
 * gradient, so the existing morph funnel consumes the result
 * unchanged. Returns null only for a degenerate bounding sphere.
 * Thin solids exhaust the attempt budget (count * 64) and the
 * remainder is topped up with near-surface projection points
 * (p - d * grad), flagged via `toppedUp` — the objMorph volume
 * mode's convention.
 */
export function sampleSdfExpressionVolume(
  tree: SdfExpressionTree,
  sampleCount: number = OBJ_MORPH_SAMPLE_COUNT,
): ObjSampleResult | null {
  const bounds = sdfExpressionBounds(tree);
  const R = bounds.radius;
  const [cx, cy, cz] = bounds.center;
  if (!(R > 0) || !Number.isFinite(R)) return null;
  const rng = createSeededRng(SDF_EXPR_SAMPLE_SEED);
  const points = new Float32Array(sampleCount * 3);
  const normals = new Float32Array(sampleCount * 3);
  const writeSample = (i: number, px: number, py: number, pz: number): void => {
    points[i * 3] = (px - cx) / R;
    points[i * 3 + 1] = (py - cy) / R;
    points[i * 3 + 2] = (pz - cz) / R;
    const n = evaluateSdfExpressionNormal(tree, px, py, pz);
    normals[i * 3] = n[0];
    normals[i * 3 + 1] = n[1];
    normals[i * 3 + 2] = n[2];
  };
  const drawInSphere = (): [number, number, number] => {
    for (;;) {
      const px = cx + (rng() * 2 - 1) * R;
      const py = cy + (rng() * 2 - 1) * R;
      const pz = cz + (rng() * 2 - 1) * R;
      const dx = px - cx;
      const dy = py - cy;
      const dz = pz - cz;
      if (dx * dx + dy * dy + dz * dz <= R * R) return [px, py, pz];
    }
  };
  const maxAttempts = sampleCount * 64;
  let placed = 0;
  let attempts = 0;
  while (placed < sampleCount && attempts < maxAttempts) {
    attempts += 1;
    const [px, py, pz] = drawInSphere();
    if (evaluateSdfExpression(tree, px, py, pz) <= 0) {
      writeSample(placed, px, py, pz);
      placed += 1;
    }
  }
  let toppedUp = false;
  while (placed < sampleCount) {
    toppedUp = true;
    const [px, py, pz] = drawInSphere();
    const d = evaluateSdfExpression(tree, px, py, pz);
    const n = evaluateSdfExpressionNormal(tree, px, py, pz);
    writeSample(placed, px - d * n[0], py - d * n[1], pz - d * n[2]);
    placed += 1;
  }
  return {
    points,
    normals,
    requestedMode: 'volume',
    effectiveMode: 'volume',
    fellBack: false,
    toppedUp,
    closed: true,
  };
}

/** Fill straight from the serialised source (the runtime's
 *  wiring form): null when there is no usable expression. */
export function sampleSdfExpressionFill(
  source: string,
  sampleCount: number = OBJ_MORPH_SAMPLE_COUNT,
): ObjSampleResult | null {
  const parsed = parseSdfExpression(source);
  if (!parsed || !parsed.ok) return null;
  return sampleSdfExpressionVolume(parsed.tree, sampleCount);
}

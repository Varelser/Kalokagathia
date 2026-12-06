/**
 * Scene-unit USDA round trip (GS-20 stage 2, leg G
 * prerequisite): a scene — one indexed triangle mesh plus
 * one camera — written as a USDA text file and read back.
 * New module; the format subset is the one the stage-2
 * registration fixes: mesh points / face counts / face
 * indices, and a camera as position + look-at target +
 * vertical field of view.
 *
 * The camera's look-at target is real scene data (a
 * `CameraTarget` Xform prim), not a side channel: the
 * registration's camera comparison is numeric (position,
 * target, angle), and a target prim is what survives a
 * Blender round trip as scene structure. The angle rides
 * as focalLength + verticalAperture, the USD camera's own
 * quantities, so the reader derives it back with the same
 * formula the writer used.
 *
 * The reader is deliberately tolerant: it accepts this
 * writer's output and Blender's USD export of the same
 * scene (which may carry the camera transform as a single
 * xformOp:transform matrix instead of translate/orient
 * ops, and may omit the target prim — then the target is
 * reconstructed one unit along the view direction and the
 * caller can tell from `targetIsDerived`).
 *
 * Blender's export also nests the scene under an
 * axis-conversion wrapper (an Xform carrying a rotateXYZ
 * op) and puts the camera's transform on a parent Xform
 * instead of on the Camera prim itself, in a layer whose
 * upAxis is "Z". The reader therefore computes each
 * prim's effective transform by composing the xform ops
 * of its whole ancestor chain and maps the layer's world
 * space back to the product's Y-up frame, so the camera
 * position / orientation and the target prim's placement
 * read in product coordinates. The mesh points are
 * returned as stored: the writers in scope keep the mesh
 * in the frame the wrapper chain cancels back to.
 */

export interface SceneCameraSpec {
  position: [number, number, number];
  target: [number, number, number];
  /** Vertical field of view, degrees. */
  fovDegrees: number;
}

export interface SceneSpec {
  positions: Float32Array;
  indices: Uint32Array;
  camera: SceneCameraSpec;
}

export interface SceneUsdaReadResult {
  positions: Float32Array;
  indices: Uint32Array;
  camera: SceneCameraSpec;
  /** True when no CameraTarget prim was present and the
   *  target was reconstructed along the view direction. */
  targetIsDerived: boolean;
}

const USDA_HORIZONTAL_APERTURE = 36;
const USDA_VERTICAL_APERTURE = 24;

/** Shortest round-trip decimal for a double (the values
 *  stored are float32 in the product, so String() prints
 *  the exact shortest form). USDA accepts plain integers
 *  too; a trailing `.0` keeps float-typed attributes
 *  unambiguous for strict parsers. */
function num(v: number): string {
  if (!Number.isFinite(v)) throw new Error(`USDA: non-finite value ${v}`);
  const s = String(v);
  return /[.eE]/.test(s) ? s : `${s}.0`;
}

function vec3(v: readonly number[]): string {
  return `(${num(v[0])}, ${num(v[1])}, ${num(v[2])})`;
}

/** Quaternion (w, x, y, z) rotating the camera's local axes
 *  (looking down -Z, Y up) onto the look-at basis. */
export function lookAtQuaternion(
  position: readonly number[],
  target: readonly number[],
): [number, number, number, number] {
  const f = [
    target[0] - position[0],
    target[1] - position[1],
    target[2] - position[2],
  ];
  const fl = Math.hypot(f[0], f[1], f[2]);
  if (!(fl > 0)) throw new Error('USDA: camera position equals its target');
  const fwd = [f[0] / fl, f[1] / fl, f[2] / fl];
  // Camera +Z points away from the view direction.
  const z = [-fwd[0], -fwd[1], -fwd[2]];
  let x = [z[2], 0, -z[0]]; // up(0,1,0) x z
  let xl = Math.hypot(x[0], x[1], x[2]);
  if (xl < 1e-9) {
    x = [1, 0, 0];
    xl = 1;
  }
  x = [x[0] / xl, x[1] / xl, x[2] / xl];
  const y = [
    z[1] * x[2] - z[2] * x[1],
    z[2] * x[0] - z[0] * x[2],
    z[0] * x[1] - z[1] * x[0],
  ];
  // Rotation matrix with columns x, y, z (row-major here:
  // m[row][col]).
  const m = [
    [x[0], y[0], z[0]],
    [x[1], y[1], z[1]],
    [x[2], y[2], z[2]],
  ];
  const trace = m[0][0] + m[1][1] + m[2][2];
  let w: number; let qx: number; let qy: number; let qz: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = s / 4;
    qx = (m[2][1] - m[1][2]) / s;
    qy = (m[0][2] - m[2][0]) / s;
    qz = (m[1][0] - m[0][1]) / s;
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2;
    w = (m[2][1] - m[1][2]) / s;
    qx = s / 4;
    qy = (m[0][1] + m[1][0]) / s;
    qz = (m[0][2] + m[2][0]) / s;
  } else if (m[1][1] > m[2][2]) {
    const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2;
    w = (m[0][2] - m[2][0]) / s;
    qx = (m[0][1] + m[1][0]) / s;
    qy = s / 4;
    qz = (m[1][2] + m[2][1]) / s;
  } else {
    const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2;
    w = (m[1][0] - m[0][1]) / s;
    qx = (m[0][2] + m[2][0]) / s;
    qy = (m[1][2] + m[2][1]) / s;
    qz = s / 4;
  }
  return [w, qx, qy, qz];
}

export function buildSceneUsda(scene: SceneSpec): string {
  const { positions, indices, camera } = scene;
  if (positions.length % 3 !== 0 || indices.length % 3 !== 0) {
    throw new Error('USDA: positions and indices must be triangle soup triples');
  }
  const triCount = indices.length / 3;
  const points: string[] = [];
  for (let i = 0; i < positions.length; i += 3) {
    points.push(vec3([positions[i], positions[i + 1], positions[i + 2]]));
  }
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], positions[i + a]);
      max[a] = Math.max(max[a], positions[i + a]);
    }
  }
  if (positions.length === 0) { min = [0, 0, 0]; max = [0, 0, 0]; }
  const focal = USDA_VERTICAL_APERTURE / (2 * Math.tan((camera.fovDegrees * Math.PI) / 360));
  const q = lookAtQuaternion(camera.position, camera.target);
  const counts = new Array(triCount).fill('3').join(', ');
  const idx = Array.from(indices).join(', ');
  return `#usda 1.0
(
    defaultPrim = "Scene"
    metersPerUnit = 1
    upAxis = "Y"
)

def Xform "Scene"
{
    def Mesh "Mesh"
    {
        point3f[] points = [${points.join(', ')}]
        int[] faceVertexCounts = [${counts}]
        int[] faceVertexIndices = [${idx}]
        float3[] extent = [${vec3(min)}, ${vec3(max)}]
    }

    def Camera "Camera"
    {
        float focalLength = ${num(focal)}
        float horizontalAperture = ${num(USDA_HORIZONTAL_APERTURE)}
        float verticalAperture = ${num(USDA_VERTICAL_APERTURE)}
        double3 xformOp:translate = ${vec3(camera.position)}
        quatf xformOp:orient = (${num(q[0])}, ${num(q[1])}, ${num(q[2])}, ${num(q[3])})
        uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]
    }

    def Xform "CameraTarget"
    {
        double3 xformOp:translate = ${vec3(camera.target)}
        uniform token[] xformOpOrder = ["xformOp:translate"]
    }
}
`;
}

/* ---------------- reader ---------------- */

/** The block following `def <Type> "<name>"`, braces
 *  matched. Returns the block body (without the outer
 *  braces) or null. */
function primBlock(text: string, type: string, name?: string): string | null {
  const re = new RegExp(`def\\s+${type}\\s+"${name ?? '[^"]+'}"`);
  const m = re.exec(text);
  if (!m) return null;
  const open = text.indexOf('{', m.index);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

const NUMBER_RE = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

function numbersIn(s: string): number[] {
  return (s.match(NUMBER_RE) ?? []).map(Number);
}

/** The `[...]` array assigned to an attribute inside a
 *  block. */
function arrayText(block: string, attr: string): string | null {
  const at = block.indexOf(attr);
  if (at < 0) return null;
  const open = block.indexOf('[', at);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < block.length; i++) {
    if (block[i] === '[') depth += 1;
    else if (block[i] === ']') {
      depth -= 1;
      if (depth === 0) return block.slice(open + 1, i);
    }
  }
  return null;
}

function scalarNumber(block: string, attr: string): number | null {
  const re = new RegExp(`${attr}\\s*=\\s*(${NUMBER_RE.source})`);
  const m = re.exec(block);
  return m ? Number(m[1]) : null;
}

/** The balanced `(...)` group assigned to an attribute,
 *  as raw inner text (a matrix value nests tuples). */
function tupleText(block: string, attr: string): string | null {
  // The assignment form (`attr = (...)`) only: the bare
  // name also appears inside xformOpOrder's token list,
  // where it is quoted and never followed by `=`.
  const re = new RegExp(`${attr.replace(/[:]/g, '\\:')}\\s*=`);
  const m = re.exec(block);
  if (!m) return null;
  const open = block.indexOf('(', m.index + m[0].length);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < block.length; i++) {
    if (block[i] === '(') depth += 1;
    else if (block[i] === ')') {
      depth -= 1;
      if (depth === 0) return block.slice(open + 1, i);
    }
  }
  return null;
}

/* ------- prim tree and xform composition ------- */

/** One prim of the layer: its header, its block span and
 *  its own attribute text (child prim spans cut out).
 *  The flat block search above cannot give a prim's
 *  ancestor chain, which the effective-transform
 *  composition needs, so the layer is also scanned into
 *  this tree. Strings in the format subset never contain
 *  braces, so brace matching is exact here. */
interface PrimNode {
  type: string;
  name: string;
  start: number;
  end: number;
  parent: PrimNode | null;
  ownText: string;
}

function scanPrims(text: string): PrimNode[] {
  const spans: { type: string; name: string; start: number; open: number; close: number }[] = [];
  const re = /def\s+(\w+)\s+"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    let i = m.index + m[0].length;
    while (i < text.length && /\s/.test(text[i])) i += 1;
    if (text[i] === '(') {
      // Optional metadata group; it may itself hold
      // braced dictionaries, so skip it by parens only.
      let depth = 0;
      while (i < text.length) {
        if (text[i] === '(') depth += 1;
        else if (text[i] === ')') {
          depth -= 1;
          if (depth === 0) { i += 1; break; }
        }
        i += 1;
      }
      while (i < text.length && /\s/.test(text[i])) i += 1;
    }
    if (text[i] !== '{') continue;
    let depth = 0;
    let j = i;
    for (; j < text.length; j += 1) {
      if (text[j] === '{') depth += 1;
      else if (text[j] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (j >= text.length) continue;
    spans.push({ type: m[1], name: m[2], start: m.index, open: i, close: j });
  }
  const nodes: PrimNode[] = spans.map((s) => ({
    type: s.type, name: s.name, start: s.start, end: s.close + 1,
    parent: null, ownText: text.slice(s.open + 1, s.close),
  }));
  for (const node of nodes) {
    let best: PrimNode | null = null;
    for (const cand of nodes) {
      if (cand !== node && cand.start < node.start && node.start < cand.end) {
        if (!best || cand.start > best.start) best = cand;
      }
    }
    node.parent = best;
  }
  // Cut each child prim's span (header .. block end) out
  // of the parent's body, leaving the prim's own text.
  const spanByNode = new Map(nodes.map((n, k) => [n, spans[k]]));
  for (const node of nodes) {
    const span = spanByNode.get(node)!;
    const children = nodes
      .filter((c) => c.parent === node)
      .sort((a, b) => b.start - a.start);
    let own = node.ownText;
    for (const child of children) {
      const from = child.start - (span.open + 1);
      const to = child.end - (span.open + 1);
      own = own.slice(0, from) + own.slice(to);
    }
    node.ownText = own;
  }
  return nodes;
}

/** Row-major 4x4 for column-vector math: the point is
 *  p' = M * p, translation at indices 3, 7, 11. */
type Mat4 = number[];

function matIdentity(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function matMultiply(a: Mat4, b: Mat4): Mat4 {
  const out: Mat4 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let r = 0; r < 4; r += 1) {
    for (let c = 0; c < 4; c += 1) {
      let s = 0;
      for (let k = 0; k < 4; k += 1) s += a[r * 4 + k] * b[k * 4 + c];
      out[r * 4 + c] = s;
    }
  }
  return out;
}

function matTranslation(t: readonly number[]): Mat4 {
  const mtx = matIdentity();
  mtx[3] = t[0]; mtx[7] = t[1]; mtx[11] = t[2];
  return mtx;
}

function matScale(s: readonly number[]): Mat4 {
  const mtx = matIdentity();
  mtx[0] = s[0]; mtx[5] = s[1]; mtx[10] = s[2];
  return mtx;
}

function matRotAxis(axis: 0 | 1 | 2, degrees: number): Mat4 {
  const rad = (degrees * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const mtx = matIdentity();
  if (axis === 0) {
    mtx[5] = c; mtx[6] = -s; mtx[9] = s; mtx[10] = c;
  } else if (axis === 1) {
    mtx[0] = c; mtx[2] = s; mtx[8] = -s; mtx[10] = c;
  } else {
    mtx[0] = c; mtx[1] = -s; mtx[4] = s; mtx[5] = c;
  }
  return mtx;
}

/** Quaternion (w, x, y, z) to a rotation matrix. */
function matFromQuaternion(q: readonly number[]): Mat4 {
  const [w, x, y, z] = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y), 0,
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x), 0,
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y), 0,
    0, 0, 0, 1,
  ];
}

/** A USD `xformOp:transform` value: 16 numbers stored
 *  row-major for row-vector math. Transposing puts it in
 *  this module's convention (the translation, stored in
 *  the last row, lands in the last column). */
function matFromUsdStored(flat: readonly number[]): Mat4 {
  const mtx: Mat4 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let r = 0; r < 4; r += 1) {
    for (let c = 0; c < 4; c += 1) mtx[r * 4 + c] = flat[c * 4 + r];
  }
  return mtx;
}

function matApplyPoint(mtx: Mat4, p: readonly number[]): [number, number, number] {
  return [
    mtx[0] * p[0] + mtx[1] * p[1] + mtx[2] * p[2] + mtx[3],
    mtx[4] * p[0] + mtx[5] * p[1] + mtx[6] * p[2] + mtx[7],
    mtx[8] * p[0] + mtx[9] * p[1] + mtx[10] * p[2] + mtx[11],
  ];
}

function matApplyVector(mtx: Mat4, v: readonly number[]): [number, number, number] {
  return [
    mtx[0] * v[0] + mtx[1] * v[1] + mtx[2] * v[2],
    mtx[4] * v[0] + mtx[5] * v[1] + mtx[6] * v[2],
    mtx[8] * v[0] + mtx[9] * v[1] + mtx[10] * v[2],
  ];
}

const XFORM_OP_BUILDERS: Record<string, (nums: number[]) => Mat4 | null> = {
  'xformOp:transform': (n) => (n.length >= 16 ? matFromUsdStored(n) : null),
  'xformOp:translate': (n) => (n.length >= 3 ? matTranslation(n) : null),
  'xformOp:orient': (n) => (n.length >= 4 ? matFromQuaternion(n) : null),
  // USD applies the rotateXYZ angles about X, then Y,
  // then Z; with column vectors that is Rz * Ry * Rx.
  'xformOp:rotateXYZ': (n) => (n.length >= 3
    ? matMultiply(matRotAxis(2, n[2]), matMultiply(matRotAxis(1, n[1]), matRotAxis(0, n[0])))
    : null),
  'xformOp:rotateX': (n) => (n.length >= 1 ? matRotAxis(0, n[0]) : null),
  'xformOp:rotateY': (n) => (n.length >= 1 ? matRotAxis(1, n[0]) : null),
  'xformOp:rotateZ': (n) => (n.length >= 1 ? matRotAxis(2, n[0]) : null),
  'xformOp:scale': (n) => (n.length >= 3 ? matScale(n) : null),
};

/** A prim's local transform from its own xform ops,
 *  composed in xformOpOrder (first op outermost). */
function localXform(ownText: string): { matrix: Mat4; hasOps: boolean } {
  let order: string[] = [];
  const orderText = (() => {
    const at = ownText.indexOf('xformOpOrder');
    if (at < 0) return null;
    const open = ownText.indexOf('[', at);
    const close = open >= 0 ? ownText.indexOf(']', open) : -1;
    return open >= 0 && close >= 0 ? ownText.slice(open + 1, close) : null;
  })();
  if (orderText !== null) {
    order = (orderText.match(/"([^"]+)"/g) ?? []).map((s) => s.slice(1, -1));
  } else {
    // No declared order: compose the ops that are
    // present, in the builders' canonical order.
    order = Object.keys(XFORM_OP_BUILDERS).filter((op) => tupleText(ownText, op) !== null);
  }
  let matrix = matIdentity();
  let hasOps = false;
  for (const op of order) {
    if (op === '!resetXformStack!') continue;
    const build = XFORM_OP_BUILDERS[op];
    if (!build) continue;
    const t = tupleText(ownText, op);
    if (t === null) continue;
    const mtx = build(numbersIn(t));
    if (!mtx) continue;
    matrix = matMultiply(matrix, mtx);
    hasOps = true;
  }
  return { matrix, hasOps };
}

/** The prim's effective transform in the product's Y-up
 *  frame: the ancestor chain composed outermost-first,
 *  then the layer's upAxis conversion (a Z-up layer maps
 *  back by a -90 degree rotation about X,
 *  (x, y, z) -> (x, z, -y)). */
function effectiveXform(text: string, node: PrimNode): { matrix: Mat4; hasOps: boolean } {
  const chain: PrimNode[] = [];
  for (let n: PrimNode | null = node; n; n = n.parent) chain.unshift(n);
  let matrix = matIdentity();
  let hasOps = false;
  for (const n of chain) {
    const local = localXform(n.ownText);
    matrix = matMultiply(matrix, local.matrix);
    hasOps = hasOps || local.hasOps;
  }
  if (/upAxis\s*=\s*"Z"/.test(text)) {
    matrix = matMultiply(matRotAxis(0, -90), matrix);
  }
  return { matrix, hasOps };
}

export function parseSceneUsda(text: string): SceneUsdaReadResult {
  const meshBlock = primBlock(text, 'Mesh');
  if (!meshBlock) throw new Error('USDA: no Mesh prim');
  const pointsText = arrayText(meshBlock, 'points');
  const indicesText = arrayText(meshBlock, 'faceVertexIndices');
  if (pointsText === null || indicesText === null) {
    throw new Error('USDA: the Mesh prim lacks points or faceVertexIndices');
  }
  const positions = new Float32Array(numbersIn(pointsText));
  const indices = new Uint32Array(numbersIn(indicesText));

  const prims = scanPrims(text);
  const camNode = prims.find((p) => p.type === 'Camera');
  if (!camNode) throw new Error('USDA: no Camera prim');
  const camBlock = camNode.ownText;
  const focal = scalarNumber(camBlock, 'focalLength');
  const vAp = scalarNumber(camBlock, 'verticalAperture');
  const hAp = scalarNumber(camBlock, 'horizontalAperture');
  if (focal === null || !(focal > 0)) throw new Error('USDA: the Camera prim lacks a focalLength');
  // The vertical aperture decides the vertical angle;
  // when only the horizontal one is present, derive the
  // vertical from this writer's 3:2 film back.
  const verticalAperture = vAp ?? (hAp !== null ? (hAp * USDA_VERTICAL_APERTURE) / USDA_HORIZONTAL_APERTURE : USDA_VERTICAL_APERTURE);
  const fovDegrees = (2 * Math.atan(verticalAperture / (2 * focal)) * 180) / Math.PI;

  // The camera's effective transform composes its whole
  // ancestor chain (Blender puts the transform on a
  // parent Xform, under an axis-conversion wrapper) and
  // is mapped back to the product's Y-up frame.
  const camEff = effectiveXform(text, camNode);
  if (!camEff.hasOps) throw new Error('USDA: the Camera prim lacks a transform');
  const position = matApplyPoint(camEff.matrix, [0, 0, 0]);
  let forward = matApplyVector(camEff.matrix, [0, 0, -1]);
  const fl = Math.hypot(forward[0], forward[1], forward[2]) || 1;
  forward = [forward[0] / fl, forward[1] / fl, forward[2] / fl];

  // The target prim's placement gets the same
  // composition: a target prim that carries no ops of
  // its own (Blender's form) still sits where its
  // ancestors put it, and counts as real scene data.
  const targetNode = prims.find((p) => p.type === 'Xform' && p.name === 'CameraTarget');
  let target: [number, number, number];
  let targetIsDerived = false;
  if (targetNode) {
    target = matApplyPoint(effectiveXform(text, targetNode).matrix, [0, 0, 0]);
  } else {
    target = [
      position[0] + forward[0],
      position[1] + forward[1],
      position[2] + forward[2],
    ];
    targetIsDerived = true;
  }
  return {
    positions,
    indices,
    camera: { position, target, fovDegrees },
    targetIsDerived,
  };
}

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

/** Rotate (0, 0, -1) by a (w, x, y, z) quaternion. */
function forwardFromQuaternion(q: readonly number[]): [number, number, number] {
  const [w, x, y, z] = q;
  // v' = v + 2 * cross(q.xyz, cross(q.xyz, v) + w * v), v = (0,0,-1)
  const vx = 0; const vy = 0; const vz = -1;
  const cx = y * vz - z * vy;
  const cy = z * vx - x * vz;
  const cz = x * vy - y * vx;
  const dx = cx + w * vx;
  const dy = cy + w * vy;
  const dz = cz + w * vz;
  return [
    vx + 2 * (y * dz - z * dy),
    vy + 2 * (z * dx - x * dz),
    vz + 2 * (x * dy - y * dx),
  ];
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

/** A `(...)` tuple assigned to an attribute. */
function tupleAfter(block: string, attr: string): number[] | null {
  const at = block.indexOf(attr);
  if (at < 0) return null;
  const open = block.indexOf('(', at);
  if (open < 0) return null;
  const close = block.indexOf(')', open);
  if (close < 0) return null;
  const nums = numbersIn(block.slice(open + 1, close));
  return nums.length > 0 ? nums : null;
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

  const camBlock = primBlock(text, 'Camera');
  if (!camBlock) throw new Error('USDA: no Camera prim');
  const focal = scalarNumber(camBlock, 'focalLength');
  const vAp = scalarNumber(camBlock, 'verticalAperture');
  const hAp = scalarNumber(camBlock, 'horizontalAperture');
  if (focal === null || !(focal > 0)) throw new Error('USDA: the Camera prim lacks a focalLength');
  // The vertical aperture decides the vertical angle;
  // when only the horizontal one is present, derive the
  // vertical from this writer's 3:2 film back.
  const verticalAperture = vAp ?? (hAp !== null ? (hAp * USDA_VERTICAL_APERTURE) / USDA_HORIZONTAL_APERTURE : USDA_VERTICAL_APERTURE);
  const fovDegrees = (2 * Math.atan(verticalAperture / (2 * focal)) * 180) / Math.PI;

  let position: [number, number, number] | null = null;
  let forward: [number, number, number] | null = null;
  const transformText = (() => {
    const at = camBlock.indexOf('xformOp:transform');
    if (at < 0) return null;
    const open = camBlock.indexOf('(', at);
    if (open < 0) return null;
    let depth = 0;
    for (let i = open; i < camBlock.length; i++) {
      if (camBlock[i] === '(') depth += 1;
      else if (camBlock[i] === ')') {
        depth -= 1;
        if (depth === 0) return camBlock.slice(at, i + 1);
      }
    }
    return null;
  })();
  if (transformText !== null) {
    const all = numbersIn(transformText);
    if (all.length >= 16) {
      // Row-major 4x4: rows are the basis axes, the last
      // row is the translation; the camera looks down
      // its -Z (the negated third row).
      position = [all[12], all[13], all[14]];
      forward = [-all[8], -all[9], -all[10]];
    }
  }
  if (position === null) {
    const t = tupleAfter(camBlock, 'xformOp:translate');
    if (!t || t.length < 3) throw new Error('USDA: the Camera prim lacks a transform');
    position = [t[0], t[1], t[2]];
    const o = tupleAfter(camBlock, 'xformOp:orient');
    if (o && o.length >= 4) forward = forwardFromQuaternion(o);
  }
  if (forward === null) forward = [0, 0, -1];
  const fl = Math.hypot(forward[0], forward[1], forward[2]) || 1;
  forward = [forward[0] / fl, forward[1] / fl, forward[2] / fl];

  const targetBlock = primBlock(text, 'Xform', 'CameraTarget');
  let target: [number, number, number];
  let targetIsDerived = false;
  const tt = targetBlock ? tupleAfter(targetBlock, 'xformOp:translate') : null;
  if (tt && tt.length >= 3) {
    target = [tt[0], tt[1], tt[2]];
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

/**
 * Ki-14 USD: USDA (text) writer — minimal form (isolated prototype).
 *
 * TypeScript version of usdaWriter.mjs (identical logic and output;
 * keep both in sync — layout changes go to both files together).
 * Tests run against the .mjs version.
 *
 * Scope (per lane5-interop.md Ki-14 and the ledger's own wording,
 * "lightweight export in the browser + helper conversion"):
 *   - Mesh  -> UsdGeomMesh (def Mesh, points / faceVertexCounts /
 *              faceVertexIndices, subdivisionScheme = "none")
 *   - Points -> UsdGeomPoints (def Points, points, optional widths
 *              and primvars:displayColor)
 * No stage composition, variants, payloads, time samples, materials,
 * or reading of foreign USD.
 *
 * Conventions (explicit, matching the product):
 *   - Units: metres. Header writes metersPerUnit = 1.
 *     (Same convention as lib/csgExport.ts: "metres / Y-up,
 *     the app's own convention, no transform".)
 *   - Up axis: Y. Header writes upAxis = "Y". No axis conversion.
 *   - Prim paths: /<defaultPrim>/<name>, defaultPrim = "World".
 *   - Points widths: UsdGeomPoints `widths` are DIAMETERS.
 *     Input is radius, so width = 2 * radius.
 *   - Mesh input mirrors lib/csgCore.ts CsgResultData
 *     ({ positions: Float32Array, indices: Uint32Array }, triangles).
 *   - Points input mirrors lib/pointCloudExport.ts: plain positions,
 *     or RGBA texels (xyz + age in w) with non-finite dropped.
 */

export const USDA_CONVENTIONS = {
  upAxis: 'Y',
  metersPerUnit: 1,
  defaultPrim: 'World',
} as const;

export interface MeshInput {
  name?: string;
  positions: ArrayLike<number>;
  /** Product triangle form (CsgResultData). Mutually exclusive with faceVertex*. */
  indices?: ArrayLike<number>;
  faceVertexCounts?: ArrayLike<number>;
  faceVertexIndices?: ArrayLike<number>;
}

export interface NormalizedMesh {
  name: string;
  positions: number[];
  faceVertexCounts: number[];
  faceVertexIndices: number[];
  vertexCount: number;
  faceCount: number;
}

export interface PointsInput {
  name?: string;
  positions: ArrayLike<number>;
  colors?: ArrayLike<number> | null;
  radii?: ArrayLike<number> | null;
  radius?: number;
}

export interface NormalizedPoints {
  name: string;
  positions: number[];
  colors: number[] | null;
  /** Diameters (2 * radius), ready for UsdGeomPoints widths. */
  widths: number[] | null;
  count: number;
}

export interface UsdaSceneInput {
  meshes?: MeshInput[];
  points?: PointsInput[];
}

export interface ParsedPrim {
  path: string;
  type: string;
  name: string;
  points?: number[];
  faceVertexCounts?: number[];
  faceVertexIndices?: number[];
  widths?: number[];
  displayColor?: number[];
  subdivisionScheme?: string;
}

export interface ParsedUsda {
  upAxis: string | null;
  metersPerUnit: number;
  defaultPrim: string | null;
  prims: ParsedPrim[];
}

/** USD prim names: [A-Za-z_][A-Za-z0-9_]* — sanitize, never guess. */
export function sanitizePrimName(name: string): string {
  const cleaned = String(name).replace(/[^A-Za-z0-9_]/g, '_');
  if (!cleaned) throw new Error('prim name is empty after sanitizing');
  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `_${cleaned}`;
}

/** Shortest round-trip decimal; integers get ".0" so USD reads floats. */
export function fmtNum(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`non-finite number in USDA output: ${n}`);
  if (Object.is(n, -0)) n = 0;
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return n.toFixed(1);
  return String(n);
}

function fmtVec3Array(flat: ArrayLike<number>, label: string): string {
  if (flat.length % 3 !== 0) throw new Error(`${label}: length ${flat.length} is not a multiple of 3`);
  const parts: string[] = [];
  for (let i = 0; i < flat.length; i += 3) {
    parts.push(`(${fmtNum(flat[i])}, ${fmtNum(flat[i + 1])}, ${fmtNum(flat[i + 2])})`);
  }
  return `[${parts.join(', ')}]`;
}

function fmtFloatArray(flat: ArrayLike<number>): string {
  return `[${Array.from(flat as ArrayLike<number>, fmtNum).join(', ')}]`;
}

function fmtIntArray(flat: ArrayLike<number>): string {
  return `[${Array.from(flat as ArrayLike<number>, (v) => String(v)).join(', ')}]`;
}

function assertFiniteFlat(flat: ArrayLike<number>, label: string): void {
  for (let i = 0; i < flat.length; i++) {
    if (!Number.isFinite(flat[i])) throw new Error(`${label}: non-finite value at index ${i}`);
  }
}

export function normalizeMesh(input: MeshInput): NormalizedMesh {
  if (!input || typeof input !== 'object') throw new Error('mesh input is required');
  const positions = input.positions;
  if (!positions || positions.length % 3 !== 0) {
    throw new Error('mesh positions: length must be a multiple of 3');
  }
  assertFiniteFlat(positions, 'mesh positions');
  const vertexCount = positions.length / 3;
  let counts: number[];
  let indices: number[];
  if (input.indices !== undefined && input.faceVertexCounts === undefined) {
    if (input.indices.length % 3 !== 0) throw new Error('mesh indices: triangle list length must be a multiple of 3');
    counts = new Array(input.indices.length / 3).fill(3);
    indices = Array.from(input.indices);
  } else {
    counts = Array.from(input.faceVertexCounts ?? []);
    indices = Array.from(input.faceVertexIndices ?? []);
    const sum = counts.reduce((a, b) => a + b, 0);
    if (sum !== indices.length) {
      throw new Error(`mesh: sum(faceVertexCounts)=${sum} != faceVertexIndices length ${indices.length}`);
    }
    for (const c of counts) if (!Number.isInteger(c) || c < 3) throw new Error(`mesh: faceVertexCount ${c} < 3`);
  }
  for (const idx of indices) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= vertexCount) {
      throw new Error(`mesh: index ${idx} out of range [0, ${vertexCount})`);
    }
  }
  return {
    name: sanitizePrimName(input.name ?? 'Mesh'),
    positions: Array.from(positions),
    faceVertexCounts: counts,
    faceVertexIndices: indices,
    vertexCount,
    faceCount: counts.length,
  };
}

export function normalizePoints(input: PointsInput): NormalizedPoints {
  if (!input || typeof input !== 'object') throw new Error('points input is required');
  const positions = input.positions;
  if (!positions || positions.length % 3 !== 0) {
    throw new Error('points positions: length must be a multiple of 3');
  }
  assertFiniteFlat(positions, 'points positions');
  const count = positions.length / 3;
  let colors: number[] | null = null;
  if (input.colors !== undefined && input.colors !== null) {
    if (input.colors.length !== count * 3) throw new Error(`points colors: expected ${count * 3}, got ${input.colors.length}`);
    assertFiniteFlat(input.colors, 'points colors');
    colors = Array.from(input.colors);
  }
  let widths: number[] | null = null;
  const radii = input.radii ?? (input.radius !== undefined ? new Array(count).fill(input.radius) : null);
  if (radii !== null) {
    if (radii.length !== count) throw new Error(`points radii: expected ${count}, got ${radii.length}`);
    widths = Array.from(radii as ArrayLike<number>, (r) => {
      if (!Number.isFinite(r) || r < 0) throw new Error(`points radius must be finite and >= 0, got ${r}`);
      return 2 * r;
    });
  }
  return {
    name: sanitizePrimName(input.name ?? 'Points'),
    positions: Array.from(positions),
    colors,
    widths,
    count,
  };
}

/**
 * Adapter for the product point-cloud form (lib/pointCloudExport.ts):
 * RGBA texels, xyz = position, w = age. Non-finite positions dropped,
 * same rule as buildPlyPointCloud. Age is NOT written (explicit).
 */
export function pointsFromPointCloudTexels(data: ArrayLike<number>, name = 'Particles'): NormalizedPoints {
  const kept: number[] = [];
  for (let i = 0; i + 3 < data.length; i += 4) {
    const x = data[i];
    const y = data[i + 1];
    const z = data[i + 2];
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) kept.push(x, y, z);
  }
  return normalizePoints({ name, positions: kept });
}

function meshBlock(mesh: NormalizedMesh, indent: number): string {
  const pad = ' '.repeat(indent);
  const pad2 = ' '.repeat(indent + 4);
  return [
    `${pad}def Mesh "${mesh.name}"`,
    `${pad}{`,
    `${pad2}int[] faceVertexCounts = ${fmtIntArray(mesh.faceVertexCounts)}`,
    `${pad2}int[] faceVertexIndices = ${fmtIntArray(mesh.faceVertexIndices)}`,
    `${pad2}point3f[] points = ${fmtVec3Array(mesh.positions, 'mesh points')}`,
    `${pad2}uniform token subdivisionScheme = "none"`,
    `${pad}}`,
  ].join('\n');
}

function pointsBlock(points: NormalizedPoints, indent: number): string {
  const pad = ' '.repeat(indent);
  const pad2 = ' '.repeat(indent + 4);
  const lines = [
    `${pad}def Points "${points.name}"`,
    `${pad}{`,
    `${pad2}point3f[] points = ${fmtVec3Array(points.positions, 'points')}`,
  ];
  if (points.widths) lines.push(`${pad2}float[] widths = ${fmtFloatArray(points.widths)}`);
  if (points.colors) lines.push(`${pad2}color3f[] primvars:displayColor = ${fmtVec3Array(points.colors, 'points colors')}`);
  lines.push(`${pad}}`);
  return lines.join('\n');
}

function header(): string {
  return [
    '#usda 1.0',
    '(',
    `    defaultPrim = "${USDA_CONVENTIONS.defaultPrim}"`,
    `    metersPerUnit = ${fmtNum(USDA_CONVENTIONS.metersPerUnit)}`,
    `    upAxis = "${USDA_CONVENTIONS.upAxis}"`,
    ')',
    '',
  ].join('\n');
}

function wrapScene(blocks: string[]): string {
  const body = blocks.length ? `\n${blocks.join('\n\n')}\n` : '\n';
  return `${header()}def Xform "${USDA_CONVENTIONS.defaultPrim}"\n{${body}}\n`;
}

/** Build a USDA document from { meshes?: [], points?: [] } (normalized or raw). */
export function buildUsdaScene(scene: UsdaSceneInput = {}): string {
  const meshes = (scene.meshes ?? []).map(normalizeMesh);
  const points = (scene.points ?? []).map(normalizePoints);
  const seen = new Set<string>();
  for (const prim of [...meshes, ...points]) {
    if (seen.has(prim.name)) throw new Error(`duplicate prim name under /${USDA_CONVENTIONS.defaultPrim}: ${prim.name}`);
    seen.add(prim.name);
  }
  const blocks = [
    ...meshes.map((m) => meshBlock(m, 4)),
    ...points.map((p) => pointsBlock(p, 4)),
  ];
  return wrapScene(blocks);
}

/** Convenience: one product triangle mesh (CsgResultData shape) -> USDA. */
export function buildUsdaMesh(mesh: MeshInput): string {
  return buildUsdaScene({ meshes: [mesh] });
}

/** Convenience: one point set -> USDA. */
export function buildUsdaPoints(points: PointsInput): string {
  return buildUsdaScene({ points: [points] });
}

/* ------------------------------------------------------------------ */
/* Minimal round-trip parser (verification only, NOT a USD reader).   */
/* Line-based; understands exactly the subset this writer emits.     */
/* ------------------------------------------------------------------ */

function parseTupleArray(text: string): number[] {
  const out: number[] = [];
  const re = /\(([^()]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    for (const part of m[1].split(',')) out.push(Number(part.trim()));
  }
  return out;
}

function parseScalarArray(text: string): number[] {
  const inner = text.slice(text.indexOf('[') + 1, text.lastIndexOf(']')).trim();
  if (!inner) return [];
  return inner.split(',').map((s) => Number(s.trim()));
}

export function parseUsda(text: string): ParsedUsda {
  if (!text.startsWith('#usda 1.0')) throw new Error('parseUsda: missing "#usda 1.0" header');
  const result: ParsedUsda = {
    upAxis: /upAxis\s*=\s*"([^"]+)"/.exec(text)?.[1] ?? null,
    metersPerUnit: Number(/metersPerUnit\s*=\s*([-\d.eE+]+)/.exec(text)?.[1] ?? NaN),
    defaultPrim: /defaultPrim\s*=\s*"([^"]+)"/.exec(text)?.[1] ?? null,
    prims: [],
  };
  const stack: ParsedPrim[] = [];
  let current: { pendingType: string; pendingName: string } | null = null;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    const def = /^def\s+(\w+)\s+"([^"]+)"/.exec(line);
    if (def) {
      current = { pendingType: def[1], pendingName: def[2] };
      continue;
    }
    if (line === '{') {
      if (!current) throw new Error('parseUsda: "{" without a preceding def');
      const path = '/' + [...stack.map((s) => s.name), current.pendingName].join('/');
      const prim: ParsedPrim = { path, type: current.pendingType, name: current.pendingName };
      result.prims.push(prim);
      stack.push(prim);
      current = null;
      continue;
    }
    if (line === '}') {
      stack.pop();
      continue;
    }
    const top = stack[stack.length - 1];
    if (!top) continue;
    let m: RegExpExecArray | null;
    if ((m = /^int\[\] faceVertexCounts = (.*)$/.exec(line))) top.faceVertexCounts = parseScalarArray(m[1]).map((v) => Math.trunc(v));
    else if ((m = /^int\[\] faceVertexIndices = (.*)$/.exec(line))) top.faceVertexIndices = parseScalarArray(m[1]).map((v) => Math.trunc(v));
    else if ((m = /^point3f\[\] points = (.*)$/.exec(line))) top.points = parseTupleArray(m[1]);
    else if ((m = /^float\[\] widths = (.*)$/.exec(line))) top.widths = parseScalarArray(m[1]);
    else if ((m = /^color3f\[\] primvars:displayColor = (.*)$/.exec(line))) top.displayColor = parseTupleArray(m[1]);
    else if ((m = /^uniform token subdivisionScheme = "([^"]+)"/.exec(line))) top.subdivisionScheme = m[1];
  }
  return result;
}

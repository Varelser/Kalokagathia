// U7-6 (mesh asset) — fixed test surfaces, truncation inputs and
// measures, shared by the stage 0 run and the later dedicated test.
//
// CONTRACT (U4-7a's output, SkinningMesh in lib/stateCacheSkinning.ts):
//   vertices: Float32Array, xyz per vertex, world units, finite
//   faces:    Uint32Array, 3 corner indices per face, 0-based,
//             counter-clockwise seen from outside
// Nothing else: no normals, colours or velocities. A surface that
// is not closed is legal and is kept as it is.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURE_DIR = join(ROOT, 'fixtures', 'u76');
/** The silent cut in the product's OBJ inputs, UTF-16 units. */
export const OBJ_CUT = 200_000;

export async function loadModules(root, contents) {
  const dir = mkdtempSync(join(tmpdir(), 'u76-'));
  const outfile = join(dir, 'bundle.mjs');
  try {
    await build({
      stdin: { contents, resolveDir: root, loader: 'ts' },
      bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent',
    });
    return await import(pathToFileURL(outfile).href);
  } finally {
    rmSync(dir, { recursive: true });
  }
}

export const loadProduct = () => loadModules(ROOT, `
  export * from './lib/objMorph.ts';
  export * from './lib/objMesh.ts';
  export * from './lib/pyroGrid.ts';
  export * from './lib/pyroVolumeGrid.ts';
  export * from './lib/volumeGrid.ts';
  export { volumeSampleWorld } from './lib/volumeField.ts';
  export { extractIsosurface, buildObjFromMesh } from './lib/stateCacheSkinning.ts';
  export { buildEmitterSourceClouds } from './lib/gpgpuEmitterSource.ts';
  export { resolveEmitterList } from './lib/gpgpuEmitterList.ts';
`);

/* ---------------- identity ---------------- */

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

export function meshToBytes({ vertices, faces }) {
  const out = Buffer.alloc(8 + 4 * (vertices.length + faces.length));
  out.writeUInt32LE(vertices.length / 3, 0);
  out.writeUInt32LE(faces.length / 3, 4);
  let at = 8;
  for (const v of vertices) at = out.writeFloatLE(v, at);
  for (const i of faces) at = out.writeUInt32LE(i, at);
  return out;
}

export function meshFromBytes(bytes) {
  const vertices = new Float32Array(bytes.readUInt32LE(0) * 3);
  const faces = new Uint32Array(bytes.readUInt32LE(4) * 3);
  if (bytes.length !== 8 + 4 * (vertices.length + faces.length)) throw new Error('面のファイルの長さが頂点数・面数と合いません。');
  for (let i = 0; i < vertices.length; i++) vertices[i] = bytes.readFloatLE(8 + 4 * i);
  for (let i = 0; i < faces.length; i++) faces[i] = bytes.readUInt32LE(8 + 4 * (vertices.length + i));
  return { vertices, faces };
}

/** Load the fixed surfaces; a changed file is refused. */
export function loadSurfaces() {
  const manifest = JSON.parse(readFileSync(join(FIXTURE_DIR, 'manifest.json'), 'utf8'));
  return manifest.surfaces.map((entry) => {
    const bytes = readFileSync(join(FIXTURE_DIR, `${entry.name}.bin`));
    if (sha256(bytes) !== entry.sha256) throw new Error(`${entry.name}: ハッシュが登録値と違います。`);
    return { ...entry, mesh: meshFromBytes(bytes) };
  });
}

/** Contract violations; an empty list means the mesh is legal. */
export function contractProblems({ vertices, faces }) {
  const problems = [];
  if (!(vertices instanceof Float32Array) || vertices.length === 0 || vertices.length % 3 !== 0) problems.push('vertices');
  if (!(faces instanceof Uint32Array) || faces.length === 0 || faces.length % 3 !== 0) problems.push('faces');
  if (!vertices.every(Number.isFinite)) problems.push('有限でない座標');
  if (faces.some((i) => i >= vertices.length / 3)) problems.push('範囲外の面番号');
  return problems;
}

/** Positions of parseObjGeometry's result, in contract form. */
export const asMesh = (geometry) => geometry && { vertices: geometry.vertices, faces: geometry.triangles };

export function meshDifference(a, b) {
  const count = (x, y) => {
    let n = Math.abs(x.length - y.length);
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) n++;
    return n;
  };
  return { coordinates: count(a.vertices, b.vertices), indices: count(a.faces, b.faces) };
}

/* ---------------- surfaces ---------------- */

/** Open, not from a grid: a wavy sheet with uneven columns and
 *  one missing quad, so it has two boundary loops. */
function openSheet() {
  const [nx, nz] = [32, 20];
  const vertices = [];
  const faces = [];
  for (let k = 0; k <= nz; k++) for (let i = 0; i <= nx; i++) {
    const x = 6 * (i / nx) ** 1.7 - 2.5;
    const z = 4 * (k / nz) - 1.75;
    vertices.push(x, 0.6 * Math.sin(1.3 * x) * Math.cos(0.9 * z) + 0.1 * x + 0.05, z);
  }
  const at = (i, k) => i + (nx + 1) * k;
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    if (i === 20 && k === 9) continue;
    faces.push(at(i, k), at(i, k + 1), at(i + 1, k), at(i + 1, k), at(i, k + 1), at(i + 1, k + 1));
  }
  return { vertices: new Float32Array(vertices), faces: new Uint32Array(faces) };
}

/** U4-7b's grid route: Phlox atlases -> owned grid -> density
 *  view -> uniform extractor. The smoke is a Gaussian that
 *  reaches the floor of the domain at a low iso level. */
export function smokeGrid(lib, n) {
  const half = 150;
  const size = lib.pyroGridAtlasSize(n);
  const scalar = new Float32Array(size.width * size.height * 4);
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const { u, v } = lib.pyroGridCellUv(n, { x, y, z });
    const [wx, wy, wz] = [x, y, z].map((i) => -half + ((i + 0.5) * 2 * half) / n);
    scalar[(Math.floor(v * size.height) * size.width + Math.floor(u * size.width)) * 4]
      = 1.7 * Math.exp(-(wx ** 2 + (wy + 40) ** 2 + (wz - 10) ** 2) / (2 * 45 * 45));
  }
  const grid = lib.volumeGridFromPyroAtlases({
    resolution: n, scalar, velocity: new Float32Array(scalar.length), halfExtent: half, step: 42, timeSeconds: 0.7,
  });
  if (!grid.ok) throw new Error(grid.error);
  const view = lib.densityFieldFromVolumeGrid(grid.value);
  if (!view.ok) throw new Error(view.error);
  return { grid: grid.value, view: view.value };
}

/** U4-7a's own output: chi of a rounded box -> adaptive nets.
 *  `u47aRoot` is a tree that carries lib/adaptiveSurfaceNets.ts. */
export async function adaptiveBox(u47aRoot) {
  const lib = await loadModules(u47aRoot, `
    export * from './lib/flipSurfaceField.ts';
    export * from './lib/adaptiveSurfaceNets.ts';
  `);
  const n = 32;
  const chi = new Float32Array(n ** 3);
  const c = (i, shift) => i + 0.5 - n / 2 - shift;
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const q = [Math.abs(c(x, 0.5)) - 8, Math.abs(c(y, 0)) - 5, Math.abs(c(z, 0.25)) - 8];
    const sdf = Math.hypot(...q.map((v) => Math.max(v, 0))) + Math.min(Math.max(...q), 0) - 3;
    chi[x + n * (y + n * z)] = Math.min(1, Math.max(0, 0.5 - sdf / 4));
  }
  const field = lib.flipVolumeField(chi, n, 4, 'density');
  if (!field.ok) throw new Error(field.error);
  const input = lib.surfaceInputFromVolumeField(field.value, 0.5);
  if (!input.ok) throw new Error(input.error);
  return lib.extractAdaptiveIsosurface(input.value.field, input.value.isoLevel).mesh;
}

export async function makeSurfaces(lib, u47aRoot) {
  const smoke32 = smokeGrid(lib, 32).view.field;
  const smoke64 = smokeGrid(lib, 64).view.field;
  return [
    ['closed-torus-knot', '閉じた面（製品の見本 OBJ）', asMesh(lib.parseObjGeometry(lib.SAMPLE_OBJ_TORUS_KNOT))],
    ['open-sheet', '閉じていない面（穴1つの波板）', openSheet()],
    ['grid-u47b-closed', '格子から作った面（U4-7b、閉）', lib.extractIsosurface(smoke32, 0.5)],
    ['grid-u47a-adaptive', '格子から作った面（U4-7a の適応出力、閉）', await adaptiveBox(u47aRoot)],
    ['grid-u47b-open-large', '20万文字を超える OBJ（U4-7b、床で開く）', lib.extractIsosurface(smoke64, 0.05)],
  ].map(([name, kind, mesh]) => ({ name, kind, mesh }));
}

/* ---------------- measures ---------------- */

/** Undirected edges by number of faces using them. */
export function edgeCounts({ faces }) {
  const uses = new Map();
  for (let f = 0; f < faces.length; f += 3) for (let k = 0; k < 3; k++) {
    const [a, b] = [faces[f + k], faces[f + ((k + 1) % 3)]];
    const key = Math.min(a, b) * 2 ** 26 + Math.max(a, b);
    uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  let open = 0, overShared = 0;
  for (const n of uses.values()) { if (n === 1) open++; if (n > 2) overShared++; }
  return { open, overShared };
}

/** Centre of the bounding box and bounding radius, in double. */
export function normalisation({ vertices: v }) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < v.length; i++) { lo[i % 3] = Math.min(lo[i % 3], v[i]); hi[i % 3] = Math.max(hi[i % 3], v[i]); }
  const centre = lo.map((l, k) => (l + hi[k]) / 2);
  let radius = 0;
  for (let i = 0; i < v.length; i += 3) radius = Math.max(radius, Math.hypot(v[i] - centre[0], v[i + 1] - centre[1], v[i + 2] - centre[2]));
  return { centre, radius, maxAbs: Math.max(...hi.map((h, k) => h - centre[k])) / radius };
}

/** Cells cut by coordinate signs after normalisation. */
export const PARTITIONS = { octants: [0, 1, 2], quadrants: [0, 2], halves: [1] };

/** Share of the surface area in each cell, by exact clipping.
 *  With `perFace` every face weighs the same whatever its area:
 *  the shares a sampler that ignores area would aim at. */
export function areaShares(mesh, axes, perFace = false) {
  const { centre } = normalisation(mesh);
  const shares = new Array(2 ** axes.length).fill(0);
  const cut = (poly, axis, sign) => {
    const out = [];
    poly.forEach((p, i) => {
      const q = poly[(i + 1) % poly.length];
      const [dp, dq] = [sign * p[axis], sign * q[axis]];
      if (dp >= 0) out.push(p);
      if ((dp > 0 && dq < 0) || (dp < 0 && dq > 0)) out.push(p.map((v, k) => v + ((q[k] - v) * dp) / (dp - dq)));
    });
    return out;
  };
  const area = (poly) => {
    const sum = [0, 0, 0];
    for (let i = 1; i + 1 < poly.length; i++) {
      const [u, w] = [poly[i], poly[i + 1]].map((p) => p.map((v, k) => v - poly[0][k]));
      sum[0] += u[1] * w[2] - u[2] * w[1]; sum[1] += u[2] * w[0] - u[0] * w[2]; sum[2] += u[0] * w[1] - u[1] * w[0];
    }
    return Math.hypot(...sum) / 2;
  };
  let total = 0;
  for (let f = 0; f < mesh.faces.length; f += 3) {
    const tri = [0, 1, 2].map((k) => [0, 1, 2].map((d) => mesh.vertices[mesh.faces[f + k] * 3 + d] - centre[d]));
    const whole = area(tri);
    const weight = perFace ? 1 / whole : 1;
    total += whole * weight;
    for (let c = 0; c < shares.length; c++) {
      let poly = tri;
      axes.forEach((axis, bit) => { poly = cut(poly, axis, (c >> bit) & 1 ? 1 : -1); });
      if (poly.length >= 3) shares[c] += area(poly) * weight;
    }
  }
  return shares.map((s) => s / total);
}

/* ---------------- registered lines ---------------- */

export const REL = 2 ** -23 + 1e-12;
/** 3-1: coordinate difference against the largest coordinate. */
export const line31 = (maxAbs) => REL * maxAbs;
/** 3-2: distance from an emitted point to the surface. */
export const line32 = (maxAbs, emitRadius) => Math.sqrt(3) * REL * maxAbs * emitRadius;
/** 3-3: share of points against share of area. */
export const line33 = (p, n) => 3 * Math.sqrt((p * (1 - p)) / n);

/* ---------------- truncation inputs ---------------- */

const comment = (length) => `#${'x'.repeat(length - 2)}\n`;

/** Put `text` behind a comment so that character `at` of the
 *  text lands on the 200,000 character boundary. */
const shift = (text, at) => comment(OBJ_CUT - at) + text;

/**
 * Inputs of line 2-2. `mesh` is the geometry the file really
 * holds; `broken` counts its malformed lines, which must be
 * reported. `over` inputs are the ones line 2-3 applies to.
 */
export function truncationInputs(lib, surfaces) {
  const mesh = (name) => surfaces.find((s) => s.name === name).mesh;
  const small = mesh('grid-u47b-closed');
  const large = mesh('grid-u47b-open-large');
  const smallText = lib.buildObjFromMesh(small);
  const lines = smallText.split('\n');
  // The face line in the middle of the face block, and its start.
  const firstFace = lines.findIndex((l) => l.startsWith('f '));
  let row = firstFace + Math.floor(small.faces.length / 6);
  while (!/\d\d$/.test(lines[row])) row++;
  const start = lines.slice(0, row).join('\n').length + 1;
  const end = start + lines[row].length;
  const twoCorners = start + lines[row].lastIndexOf(' ');
  const brokenTail = 'f 1 2';
  const crlf = `# 日本語の注記\n${smallText}`.replaceAll('\n', '\r\n');
  return [
    { name: 'below', text: comment(OBJ_CUT - 1 - smallText.length) + smallText, mesh: small, broken: 0 },
    { name: 'exact', text: comment(OBJ_CUT - smallText.length) + smallText, mesh: small, broken: 0 },
    { name: 'exact-broken-face', text: comment(OBJ_CUT - smallText.length - brokenTail.length) + smallText + brokenTail, mesh: small, broken: 1 },
    { name: 'over-cut-between-lines', text: shift(smallText, end + 1), mesh: small, broken: 0 },
    { name: 'over-cut-two-corners', text: shift(smallText, twoCorners), mesh: small, broken: 0 },
    { name: 'over-cut-inside-index', text: shift(smallText, end - 1), mesh: small, broken: 0 },
    { name: 'over-crlf-japanese', text: shift(crlf, Math.floor(crlf.length * 0.8)), mesh: small, broken: 0 },
    { name: 'over-cut-in-vertices', text: lib.buildObjFromMesh(large), mesh: large, broken: 0 },
  ].map((input) => ({ ...input, over: input.text.length > OBJ_CUT }));
}

/** What a reading lost. `wrongFaces` are faces present in the
 *  reading that the file does not hold at that place. */
export function losses(reading, truth, readChars, totalChars) {
  const got = reading ?? { vertices: new Float32Array(0), faces: new Uint32Array(0) };
  let wrongFaces = 0;
  for (let f = 0; f < got.faces.length; f += 3) {
    if ([0, 1, 2].some((k) => got.faces[f + k] !== truth.faces[f + k])) wrongFaces++;
  }
  return {
    characters: totalChars - readChars,
    vertices: (truth.vertices.length - got.vertices.length) / 3,
    faces: (truth.faces.length - got.faces.length) / 3 + wrongFaces,
    wrongFaces,
  };
}

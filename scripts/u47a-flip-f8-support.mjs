// U4-7a (FLIP F8) — fixed reference scenes and mesh measures,
// shared by the line-derivation run and the dedicated test.
// All lengths are in FLIP cells unless a name says otherwise.
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export async function loadLib() {
  const dir = mkdtempSync(join(tmpdir(), 'u47a-'));
  const outfile = join(dir, 'bundle.mjs');
  await build({
    stdin: {
      contents: `
        export * from './lib/volumeField.ts';
        export * from './lib/flipSurfaceField.ts';
        export * from './lib/adaptiveSurfaceNets.ts';
        export { extractIsosurface, buildObjFromMesh } from './lib/stateCacheSkinning.ts';
        export { flip3dChiFromWeights, flip3dPhiFromChi, flip3dP2GTransfer } from './lib/flip3d.ts';
        export { createFlipBakeStepper } from './lib/bakeFlip.ts';
      `,
      resolveDir: ROOT, loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent',
  });
  const lib = await import(pathToFileURL(outfile).href);
  rmSync(dir, { recursive: true });
  return lib;
}

export const N = 32;
/** World half extent of the 32-cell domain (cell = 0.25). */
export const HALF = 4;
export const ISO = 0.5;

/** Lattice phases: every half-cell shift. The first is the
 *  reference placement. */
export const PHASES = [0, 1, 2, 3, 4, 5, 6, 7].map((b) => [(b & 1) / 2, ((b >> 1) & 1) / 2, (b >> 2) / 2]);

/* ---------------- analytic scenes (signed distance, cells) ---------------- */

const roundedBox = (hx, hy, hz, r) => (x, y, z) => {
  const [qx, qy, qz] = [Math.abs(x) - hx + r, Math.abs(y) - hy + r, Math.abs(z) - hz + r];
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
};
const slab = roundedBox(12, 7, 12, 3);
export const ANALYTIC = {
  sphere: (x, y, z) => Math.hypot(x, y, z) - 10,
  roundedBox: roundedBox(11, 8, 11, 3),
  // Flat top on x < 0, ripples growing on x > 0.
  halfRippledPool: (x, y, z) => {
    const s = Math.min(1, Math.max(0, x / 4));
    const top = 2 + 1.2 * s * s * (3 - 2 * s) * Math.sin(0.9 * x) * Math.cos(0.7 * z);
    return Math.max(slab(x, y, z), (y - top) * 0.8);
  },
};

/** Cell-centred occupancy with a 4-cell-wide linear ramp (the
 *  width the FLIP chi has after its 3x3x3 blur). */
export function analyticChi(sdf, phase, n = N) {
  const chi = new Float32Array(n ** 3);
  const c = (i, k) => i + 0.5 - n / 2 - phase[k];
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    chi[x + n * (y + n * z)] = Math.min(1, Math.max(0, 0.5 - sdf(c(x, 0), c(y, 1), c(z, 2)) / 4));
  }
  return chi;
}

/* ---------------- FLIP dam break (the product's CPU solver) ---------------- */

export function damBreakParticles(lib, steps = 36) {
  const [bx, by] = [13, 19];
  const count = bx * by * N * 8;
  const positions = new Float32Array(count * 3);
  let seed = 247;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  let p = 0;
  for (let z = 0; z < N; z++) for (let y = 0; y < by; y++) for (let x = 0; x < bx; x++) for (let o = 0; o < 8; o++) {
    positions[p++] = (x + ((o & 1) + rand()) / 2) / N;
    positions[p++] = (y + (((o >> 1) & 1) + rand()) / 2) / N;
    positions[p++] = (z + ((o >> 2) + rand()) / 2) / N;
  }
  const state = { positions, velocities: new Float32Array(count * 3), ages: new Float32Array(count) };
  const step = lib.createFlipBakeStepper({ n: N, fps: 60, pressureIterations: 40 });
  for (let s = 0; s < steps; s++) step(state);
  return { positions, count };
}

/** Occupancy of the particle set on a grid with `margin` empty
 *  cells per side (0 = the solver's own grid), lattice shifted
 *  by `phase`. Normalisation is the solver's (count / N^3). */
export function particleChi(lib, { positions, count }, margin, phase) {
  const n = N + 2 * margin;
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count * 3; i++) pos[i] = positions[i] * N - 0.5 + margin + phase[i % 3];
  const particles = { pos, vel: new Float32Array(count * 3), affine: new Float32Array(count * 9) };
  const { weights } = lib.flip3dP2GTransfer(particles, n, 'pic');
  return lib.flip3dChiFromWeights(weights, n, count / N ** 3);
}

/** chi -> extractor input through the product conversion. */
export function surfaceInput(lib, values, kind = 'density', level = ISO) {
  const n = Math.round(Math.cbrt(values.length));
  const field = lib.flipVolumeField(values, n, (HALF * n) / N, kind);
  if (!field.ok) throw new Error(field.error);
  const input = lib.surfaceInputFromVolumeField(field.value, level);
  if (!input.ok) throw new Error(input.error);
  return input.value;
}

/* ---------------- measures ---------------- */

const CELL = (2 * HALF) / N;

/** Vertices in cells, with the lattice phase taken back out. */
export function toCells(mesh, phase = [0, 0, 0]) {
  const vertices = new Float64Array(mesh.vertices.length);
  for (let i = 0; i < vertices.length; i++) vertices[i] = mesh.vertices[i] / CELL - phase[i % 3];
  return { vertices, faces: mesh.faces };
}

export function volume({ vertices: v, faces }) {
  let sum = 0;
  for (let f = 0; f < faces.length; f += 3) {
    const [a, b, c] = [faces[f] * 3, faces[f + 1] * 3, faces[f + 2] * 3];
    sum += v[a] * (v[b + 1] * v[c + 2] - v[b + 2] * v[c + 1])
      - v[a + 1] * (v[b] * v[c + 2] - v[b + 2] * v[c])
      + v[a + 2] * (v[b] * v[c + 1] - v[b + 1] * v[c]);
  }
  return sum / 6;
}

/** Edge audit. open: used by one face. unbalanced: directed
 *  uses do not cancel. overShared: more than two faces. */
export function edgeAudit({ faces }) {
  const edges = new Map();
  for (let f = 0; f < faces.length; f += 3) {
    for (let k = 0; k < 3; k++) {
      const a = faces[f + k], b = faces[f + ((k + 1) % 3)];
      const key = Math.min(a, b) * 2 ** 26 + Math.max(a, b);
      const e = edges.get(key) ?? { uses: 0, net: 0 };
      e.uses++; e.net += a < b ? 1 : -1;
      edges.set(key, e);
    }
  }
  let open = 0, unbalanced = 0, overShared = 0;
  for (const e of edges.values()) {
    if (e.uses === 1) open++;
    if (e.net !== 0) unbalanced++;
    if (e.uses > 2) overShared++;
  }
  return { open, unbalanced, overShared };
}

export function componentCount({ faces, vertices }) {
  const parent = Int32Array.from({ length: vertices.length / 3 }, (_, i) => i);
  const root = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (let f = 0; f < faces.length; f += 3) {
    parent[root(faces[f + 1])] = root(faces[f]);
    parent[root(faces[f + 2])] = root(faces[f]);
  }
  const roots = new Set();
  for (const i of faces) roots.add(root(i));
  return roots.size;
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** Squared distance from p to the segment a + t * d. */
const segment2 = (p, a, d) => {
  const ap = sub(p, a);
  const dd = dot(d, d);
  const t = dd > 0 ? Math.min(1, Math.max(0, dot(ap, d) / dd)) : 0;
  const q = [ap[0] - t * d[0], ap[1] - t * d[1], ap[2] - t * d[2]];
  return dot(q, q);
};
function triangle2(p, a, b, c) {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d00 = dot(ab, ab), d01 = dot(ab, ac), d11 = dot(ac, ac), d20 = dot(ap, ab), d21 = dot(ap, ac);
  const det = d00 * d11 - d01 * d01;
  if (det > 1e-18) {
    const v = (d11 * d20 - d01 * d21) / det, w = (d00 * d21 - d01 * d20) / det;
    if (v >= 0 && w >= 0 && v + w <= 1) {
      const q = [ap[0] - v * ab[0] - w * ac[0], ap[1] - v * ab[1] - w * ac[1], ap[2] - v * ab[2] - w * ac[2]];
      return dot(q, q);
    }
  }
  return Math.min(segment2(p, a, ab), segment2(p, a, ac), segment2(p, b, sub(c, b)));
}

const point = (m, i) => [m.vertices[i * 3], m.vertices[i * 3 + 1], m.vertices[i * 3 + 2]];

/** Nearest-surface distance, exact, over unit bins. */
function surfaceIndex(mesh) {
  const bins = new Map();
  const key = (x, y, z) => (x + 512) * 2 ** 20 + (y + 512) * 2 ** 10 + (z + 512);
  const tris = [];
  for (let f = 0; f < mesh.faces.length; f += 3) {
    const t = [0, 1, 2].map((k) => point(mesh, mesh.faces[f + k]));
    const lo = [0, 1, 2].map((k) => Math.floor(Math.min(t[0][k], t[1][k], t[2][k])));
    const hi = [0, 1, 2].map((k) => Math.floor(Math.max(t[0][k], t[1][k], t[2][k])));
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
      const k = key(x, y, z);
      if (!bins.has(k)) bins.set(k, []);
      bins.get(k).push(tris.length);
    }
    tris.push(t);
  }
  return (p) => {
    const c = p.map(Math.floor);
    let best = Infinity;
    // After ring r, everything within r cells has been seen.
    for (let r = 0; r <= 64 && best > Math.max(0, r - 1) ** 2; r++) {
      for (let x = -r; x <= r; x++) for (let y = -r; y <= r; y++) {
        const shell = Math.max(Math.abs(x), Math.abs(y)) === r;
        for (let z = -r; z <= r; z += shell || r === 0 ? 1 : 2 * r) {
          for (const t of bins.get(key(c[0] + x, c[1] + y, c[2] + z)) ?? []) best = Math.min(best, triangle2(p, ...tris[t]));
        }
      }
    }
    return Math.sqrt(best);
  };
}

/** Area-weighted samples no more than about half a cell apart. */
function samples(mesh) {
  const out = [];
  for (let f = 0; f < mesh.faces.length; f += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => point(mesh, mesh.faces[f + k]));
    const u = sub(b, a), w = sub(c, a);
    const area = 0.5 * Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]);
    const longest = Math.max(Math.hypot(...u), Math.hypot(...w), Math.hypot(...sub(c, b)));
    const k = Math.max(1, Math.ceil(longest / 0.5));
    const total = ((k + 1) * (k + 2)) / 2;
    for (let i = 0; i <= k; i++) for (let j = 0; i + j <= k; j++) {
      out.push([[0, 1, 2].map((d) => a[d] + (u[d] * i + w[d] * j) / k), area / total]);
    }
  }
  return out;
}

/** Two-way surface distance: area-weighted RMS and maximum
 *  (the larger of the two directions for each). */
export function surfaceDistance(a, b) {
  let rms = 0, max = 0;
  for (const [from, to] of [[a, b], [b, a]]) {
    const nearest = surfaceIndex(to);
    let sum = 0, weight = 0;
    for (const [p, w] of samples(from)) {
      const d = nearest(p);
      sum += w * d * d; weight += w; max = Math.max(max, d);
    }
    rms = Math.max(rms, Math.sqrt(sum / weight));
  }
  return { rms, max };
}

export function compare(mesh, reference) {
  const v = volume(reference);
  return { volume: Math.abs(volume(mesh) - v) / v, ...surfaceDistance(mesh, reference) };
}

/** The line-derivation rule: the UNIFORM extractor on the same
 *  scene at the other seven lattice phases, each compared with
 *  phase 0 exactly as an adaptive mesh is; take the maximum. */
export function deriveLines(lib, chiAtPhase) {
  const meshes = PHASES.map((phase) => {
    const input = surfaceInput(lib, chiAtPhase(phase));
    return toCells(lib.extractIsosurface(input.field, input.isoLevel), phase);
  });
  const lines = { volume: 0, rms: 0, max: 0 };
  for (const mesh of meshes.slice(1)) {
    const d = compare(mesh, meshes[0]);
    for (const k of Object.keys(lines)) lines[k] = Math.max(lines[k], d[k]);
  }
  return lines;
}

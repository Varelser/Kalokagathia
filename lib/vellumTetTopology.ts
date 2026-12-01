/**
 * Tetrahedral topology for the XPBD constitutive unit
 * (solver grammar, constitutive models): the preprocessing
 * that turns a particle BLOCK into volume elements.
 *
 * The block is a regular grid of particles (nx x ny x nz);
 * every grid cube is decomposed into 6 tetrahedra around
 * the cube's main diagonal (the standard split — it has a
 * diagonal bias, recorded here; the alternating 5-tet
 * split is a refinement for a later stage). Corner order
 * is normalised so every rest volume is positive.
 *
 * An optional vertex mask designates the target group:
 * only tets whose four corners are all inside the mask
 * are emitted (the group system's hook — the panel stage
 * passes no mask, i.e. the whole block).
 *
 * This is the volume sibling of lib/vellumMeshTopology.ts
 * (the connection table for surfaces), sharing its
 * discipline: caps, deterministic output, plain data.
 */

export const VELLUM_TET_MAX_TETS = 262144;

export interface VellumTetTopology {
  vertexCount: number;
  /** Grid dimensions the block was built with. */
  nx: number;
  ny: number;
  nz: number;
  /** xyz per vertex, grid order (x fastest). */
  positions: Float32Array;
  /** Four corner vertex indices per tet. */
  tets: Uint32Array;
  tetCount: number;
  /** Signed-volume-positive rest volume per tet. */
  restVolumes: Float32Array;
}

/** Signed volume of one tet: det(b-a, c-a, d-a) / 6. */
export function tetSignedVolume(
  pos: ArrayLike<number>,
  a: number,
  b: number,
  c: number,
  d: number,
): number {
  const ax = pos[a * 3];
  const ay = pos[a * 3 + 1];
  const az = pos[a * 3 + 2];
  const ux = pos[b * 3] - ax;
  const uy = pos[b * 3 + 1] - ay;
  const uz = pos[b * 3 + 2] - az;
  const vx = pos[c * 3] - ax;
  const vy = pos[c * 3 + 1] - ay;
  const vz = pos[c * 3 + 2] - az;
  const wx = pos[d * 3] - ax;
  const wy = pos[d * 3 + 1] - ay;
  const wz = pos[d * 3 + 2] - az;
  return (ux * (vy * wz - vz * wy) - uy * (vx * wz - vz * wx) + uz * (vx * wy - vy * wx)) / 6;
}

// The 6 tets of a unit cube around the (0,0,0)-(1,1,1)
// diagonal. Corner offsets are (x, y, z) in {0,1}^3,
// indexed v = x + 2y + 4z.
const CUBE_TETS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 1, 3, 7],
  [0, 3, 2, 7],
  [0, 2, 6, 7],
  [0, 6, 4, 7],
  [0, 4, 5, 7],
  [0, 5, 1, 7],
];

export function buildVellumTetTopology(args: {
  nx: number;
  ny: number;
  nz: number;
  spacing: number;
  /** Optional group mask, one value per grid vertex;
   *  vertices with mask >= maskThreshold (default 0.5)
   *  are inside the group. */
  mask?: ArrayLike<number> | null;
  maskThreshold?: number;
}): VellumTetTopology | null {
  const nx = Math.max(1, Math.floor(args.nx));
  const ny = Math.max(1, Math.floor(args.ny));
  const nz = Math.max(1, Math.floor(args.nz));
  const spacing = Math.max(1e-6, args.spacing);
  if (nx < 2 || ny < 2 || nz < 2) return null;
  const vertexCount = nx * ny * nz;
  const positions = new Float32Array(vertexCount * 3);
  const at = (x: number, y: number, z: number) => z * ny * nx + y * nx + x;
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const i = at(x, y, z);
        positions[i * 3] = x * spacing;
        positions[i * 3 + 1] = y * spacing;
        positions[i * 3 + 2] = z * spacing;
      }
    }
  }
  const threshold = args.maskThreshold ?? 0.5;
  const inside = (v: number): boolean => !args.mask || (args.mask[v] ?? 0) >= threshold;
  const tets: number[] = [];
  const restVolumes: number[] = [];
  for (let z = 0; z + 1 < nz; z++) {
    for (let y = 0; y + 1 < ny; y++) {
      for (let x = 0; x + 1 < nx; x++) {
        const corner = (dx: number, dy: number, dz: number) => at(x + dx, y + dy, z + dz);
        const cube = [
          corner(0, 0, 0), corner(1, 0, 0), corner(0, 1, 0), corner(1, 1, 0),
          corner(0, 0, 1), corner(1, 0, 1), corner(0, 1, 1), corner(1, 1, 1),
        ];
        for (const [c0, c1, c2, c3] of CUBE_TETS) {
          let a = cube[c0];
          let b = cube[c1];
          let c = cube[c2];
          let d = cube[c3];
          if (!(inside(a) && inside(b) && inside(c) && inside(d))) continue;
          let v = tetSignedVolume(positions, a, b, c, d);
          if (v < 0) {
            const tmp = b;
            b = c;
            c = tmp;
            v = -v;
          }
          if (v <= 1e-12) continue;
          if (restVolumes.length >= VELLUM_TET_MAX_TETS) {
            return { vertexCount, nx, ny, nz, positions, tets: new Uint32Array(tets), tetCount: restVolumes.length, restVolumes: new Float32Array(restVolumes) };
          }
          tets.push(a, b, c, d);
          restVolumes.push(v);
        }
      }
    }
  }
  if (restVolumes.length === 0) return null;
  return {
    vertexCount,
    nx,
    ny,
    nz,
    positions,
    tets: new Uint32Array(tets),
    tetCount: restVolumes.length,
    restVolumes: new Float32Array(restVolumes),
  };
}

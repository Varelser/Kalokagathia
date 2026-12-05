// Dedicated tests for lib/gpgpuPbfDensity.ts
// (SOLVER-PBF-DENSITY step 2): kernel values, neighbour
// search equivalence, rest-state stillness, compression
// recovery, determinism, and the s_corr direction.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(join(root, 'package.json'));
const esbuild = req('esbuild');
const out = await esbuild.build({
  entryPoints: [join(root, 'lib/gpgpuPbfDensity.ts')],
  bundle: true, format: 'esm', write: false, logLevel: 'silent',
});
const M = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
const {
  pbfPoly6, pbfSpikyGradFactor, pbfNeighborsBruteForce, pbfNeighborsGrid,
  pbfDensities, pbfDensitySubstep, PBF_DENSITY_DEFAULTS,
} = M;

let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failures++;
};
const near = (a, b, eps) => Math.abs(a - b) <= eps;

// Kernels.
check('poly6 at 0 is the peak', near(pbfPoly6(0, 1), 315 / (64 * Math.PI), 1e-9));
check('poly6 vanishes at and beyond h', pbfPoly6(1, 1) === 0 && pbfPoly6(1.5, 1) === 0);
check('spiky factor vanishes at h and at 0', pbfSpikyGradFactor(1, 1) === 0 && pbfSpikyGradFactor(0, 1) === 0);
check('spiky factor is negative inside', pbfSpikyGradFactor(0.5, 1) < 0);

const H = 1.0;
const D = 0.55;
const lattice = (nx, ny, nz, spacing) => {
  const pts = [];
  for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) for (let z = 0; z < nz; z++) pts.push([x * spacing, y * spacing, z * spacing]);
  return pts;
};
const rest = lattice(7, 7, 7, D);
const rho0 = pbfDensities(rest, pbfNeighborsBruteForce(rest, H), H)[Math.floor(rest.length / 2)];

// Neighbour search equivalence.
{
  const pts = lattice(4, 4, 4, D);
  check('grid neighbours equal brute force', JSON.stringify(pbfNeighborsGrid(pts, H)) === JSON.stringify(pbfNeighborsBruteForce(pts, H)));
}

// Rest state: a lattice at rho0 barely moves in its
// deep interior. In a 7x7x7 lattice the centre 3x3x3 has
// only full-shell neighbours (in a smaller block the
// free surface's deficit pulls even the interior).
{
  const pts = lattice(7, 7, 7, D).map((p) => [...p]);
  const params = { ...PBF_DENSITY_DEFAULTS, h: H, restDensity: rho0, relaxation: 0.5, sCorrK: 0 };
  pbfDensitySubstep(pts, pbfNeighborsBruteForce(pts, H), params, 1 / 60);
  const orig = lattice(7, 7, 7, D);
  let maxInterior = 0;
  for (let x = 2; x <= 4; x++) for (let y = 2; y <= 4; y++) for (let z = 2; z <= 4; z++) {
    const i = x * 49 + y * 7 + z;
    const d = Math.hypot(pts[i][0] - orig[i][0], pts[i][1] - orig[i][1], pts[i][2] - orig[i][2]);
    if (d > maxInterior) maxInterior = d;
  }
  check('rest lattice: deep-interior correction is tiny', maxInterior < 0.01);
  check('rest lattice: positions finite', pts.every((p) => p.every(Number.isFinite)));
}

// Compression recovery: the interior Sigma|C| decreases
// over the substeps and ends far below the start (the
// whole-block sum has a free-surface floor, so the
// interior is the solver's own measure).
{
  const pts = lattice(5, 5, 5, D * 0.8).map((p) => [...p]);
  const params = { ...PBF_DENSITY_DEFAULTS, h: H, restDensity: rho0, relaxation: 0.5, sCorrK: 0 };
  const interiorSum = () => {
    const rho = pbfDensities(pts, pbfNeighborsBruteForce(pts, H), H);
    let sum = 0;
    for (let x = 1; x <= 3; x++) for (let y = 1; y <= 3; y++) for (let z = 1; z <= 3; z++) sum += Math.abs(rho[x * 25 + y * 5 + z] / rho0 - 1);
    return sum;
  };
  const first = interiorSum();
  let last = first;
  for (let s = 0; s < 10; s++) {
    pbfDensitySubstep(pts, pbfNeighborsBruteForce(pts, H), params, 1 / 60);
    last = interiorSum();
  }
  check('compressed block: interior Sigma|C| ends below 25% of start', last < first * 0.25);
}

// Expansion: an over-expanded block is pulled back
// (C < 0 side also contracts).
{
  const pts = lattice(5, 5, 5, D * 1.25).map((p) => [...p]);
  const params = { ...PBF_DENSITY_DEFAULTS, h: H, restDensity: rho0, relaxation: 0.5, sCorrK: 0 };
  let first = 0, last = 0;
  for (let s = 0; s < 10; s++) {
    const r = pbfDensitySubstep(pts, pbfNeighborsBruteForce(pts, H), params, 1 / 60);
    if (s === 0) first = r.totalAbsC;
    last = r.totalAbsC;
  }
  check('expanded block: Sigma|C| shrinks', last < first * 0.6);
}

// Determinism: two identical runs agree byte for byte.
{
  const run = () => {
    const pts = lattice(4, 4, 4, D * 0.85).map((p) => [...p]);
    const params = { ...PBF_DENSITY_DEFAULTS, h: H, restDensity: rho0, relaxation: 0.5 };
    for (let s = 0; s < 5; s++) pbfDensitySubstep(pts, pbfNeighborsBruteForce(pts, H), params, 1 / 60);
    return JSON.stringify(pts);
  };
  check('deterministic across runs', run() === run());
}

// s_corr direction: an isolated close pair in a sparse
// region is pulled together by the plain solve (the
// tensile mechanism); s_corr must reduce that pull.
// Small relaxation, one substep — no overshoot.
{
  const pair = (k) => {
    const pts = [[0, 0, 0], [0.2, 0, 0]];
    const params = { ...PBF_DENSITY_DEFAULTS, h: H, restDensity: rho0, relaxation: 0.1, sCorrK: k, alpha: 0 };
    pbfDensitySubstep(pts, pbfNeighborsBruteForce(pts, H), params, 1 / 60);
    return Math.abs(pts[1][0] - pts[0][0]);
  };
  check('plain solve pulls the sparse pair together', pair(0) < 0.2);
  check('s_corr reduces the pull', pair(0.01) > pair(0));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

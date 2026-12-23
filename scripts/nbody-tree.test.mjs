// U6-1 (tree half): the Barnes–Hut tree path of the
// N-Body physics mode — twin correctness, the
// pre-registered accuracy measurement (completion
// condition 1), and the product-wiring pins
// (conditions 2 and 3).
//
// The accuracy lines are fixed BEFORE the measurement
// in the pre-registration
// (expanded-ruler/record-480-u61-tree-preregistration-20261223.md):
// Plummer sphere (Aarseth inverse-transform sampling,
// mulberry32 seed 20261223, scale radius 1), N = 4096
// and 16384, softenings 2.0 and 0.05, theta in
// {0.1, 0.3, 0.5, 0.7, 1.0}, error e_i = |da_i| / a_rms
// with a_rms the RMS of the all-pairs accelerations.
//   L1: theta 0.5 -> RMS(e) <= 1e-2 and max(e) <= 1e-1
//   L2: theta 0.3 -> RMS(e) <= 5e-3
//   L3: RMS(e) non-decreasing in theta (1.05 slack)
//   L4: theta 0.1, softening 2.0, N 4096 -> RMS <= 1e-3
// The product default theta is re-derived from the
// measured table by the registered selection rule and
// pinned against NBODY_TREE_THETA.
// Set NBODY_TREE_MEASUREMENT_OUT to a path to keep the
// measurement table as JSON.
//
// Run on the Mac mini check lane (the house rule for
// this tree's suites): node scripts/nbody-tree.test.mjs
import { buildSync } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
let checks = 0;
function check(name, cond, detail = '') {
  checks++;
  if (cond) {
    console.log(`ok ${checks} - ${name}`);
  } else {
    failures++;
    console.log(`FAIL ${checks} - ${name} ${detail}`);
  }
}

const outDir = mkdtempSync(join(tmpdir(), 'nbody-tree-'));
const bundlePath = join(outDir, 'bundle.mjs');
buildSync({
  stdin: {
    contents: `
      export {
        NBODY_TREE_AGGREGATE_PASSES,
        NBODY_TREE_KEY_BITS,
        NBODY_TREE_MORTON_BITS,
        NBODY_TREE_STACK_CAPACITY,
        NBODY_TREE_THETA,
        buildNBodyTree,
        evalAllPairsAccel,
        evalNBodyTreeAccel,
        nbodyTreeMortonCode,
        nbodyTreeQuantizeAxis,
        validateNBodyTree,
      } from './lib/gpgpuNBodyTree.ts';
      export {
        NBODY_PHYSICS_MAX_PARTICLES,
        nbodyPhysicsActive,
        nbodyPhysicsOverCap,
        nbodyTreeActive,
      } from './lib/gpgpuNBodyPhysics.ts';
      export { buildNBodyAccelFragment } from './components/gpgpuShaderSimulationNBodyPhysics.ts';
      export {
        NBODY_TREE_AGGREGATE_FRAG,
        NBODY_TREE_BOUNDS_FRAG,
        NBODY_TREE_BUILD_FRAG,
        NBODY_TREE_KEY_FRAG,
        buildNBodyTreeAccelFragment,
      } from './components/gpgpuShaderSimulationNBodyTree.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundlePath,
});
const M = await import(pathToFileURL(bundlePath).href);

// ---------------------------------------------------------------------
// Deterministic generators (the pre-registration's).
// ---------------------------------------------------------------------
function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function plummerMass(r) {
  return Math.pow(r, 3) / Math.pow(1 + r * r, 1.5);
}
function plummerPositions(n, seed) {
  const rand = mulberry32(seed);
  const pos = new Float64Array(3 * n);
  for (let i = 0; i < n; i++) {
    let u = rand();
    u = Math.min(Math.max(u, 1e-9), 1 - 1e-6);
    let lo = 0;
    let hi = 1;
    while (plummerMass(hi) < u) hi *= 2;
    for (let it = 0; it < 200; it++) {
      const mid = 0.5 * (lo + hi);
      if (plummerMass(mid) < u) lo = mid;
      else hi = mid;
    }
    const r = 0.5 * (lo + hi);
    const z = 2 * rand() - 1;
    const phi = 2 * Math.PI * rand();
    const s = Math.sqrt(1 - z * z);
    pos[3 * i] = r * s * Math.cos(phi);
    pos[3 * i + 1] = r * s * Math.sin(phi);
    pos[3 * i + 2] = r * z;
  }
  return pos;
}

// ---------------------------------------------------------------------
// A. Morton / quantization pins.
// ---------------------------------------------------------------------
check('morton of the origin cell is 0', M.nbodyTreeMortonCode(0, 0, 0) === 0);
check('morton x bit 0 lands at bit 0', M.nbodyTreeMortonCode(1, 0, 0) === 1);
check('morton y bit 0 lands at bit 1', M.nbodyTreeMortonCode(0, 1, 0) === 2);
check('morton z bit 0 lands at bit 2', M.nbodyTreeMortonCode(0, 0, 1) === 4);
check('morton x bit 1 lands at bit 3', M.nbodyTreeMortonCode(2, 0, 0) === 8);
check(
  'morton of the far corner is 2^21 - 1',
  M.nbodyTreeMortonCode(127, 127, 127) === 2 ** 21 - 1,
  String(M.nbodyTreeMortonCode(127, 127, 127)),
);
check('quantize mid-cell', M.nbodyTreeQuantizeAxis(0.5, 0, 1 / 128) === 0);
check('quantize near the far edge', M.nbodyTreeQuantizeAxis(127.9, 0, 1 / 128) === 127);
check('quantize clamps above the box', M.nbodyTreeQuantizeAxis(200, 0, 1 / 128) === 127);
check('quantize clamps below the box', M.nbodyTreeQuantizeAxis(-5, 0, 1 / 128) === 0);
check('key bits are 21 + 14 = 35', M.NBODY_TREE_MORTON_BITS === 21 && M.NBODY_TREE_KEY_BITS === 35);

// ---------------------------------------------------------------------
// B. Tree structure: the pre-registration's invariants
// over random, Plummer and degenerate distributions.
// ---------------------------------------------------------------------
function validateCase(name, pos, n) {
  const tree = M.buildNBodyTree(pos, n);
  const problems = M.validateNBodyTree(tree, pos);
  check(`tree valid: ${name}`, problems.length === 0, problems.slice(0, 3).join('; '));
  return tree;
}
for (const n of [1, 2, 3, 4, 5, 17, 100, 1000]) {
  const rand = mulberry32(1000 + n);
  const pos = new Float64Array(3 * n);
  for (let i = 0; i < 3 * n; i++) pos[i] = (rand() - 0.5) * 20;
  validateCase(`random n=${n}`, pos, n);
}
validateCase('plummer n=512', plummerPositions(512, 777), 512);
{
  const n = 50;
  const pos = new Float64Array(3 * n);
  for (let i = 0; i < n; i++) {
    pos[3 * i] = 1;
    pos[3 * i + 1] = 2;
    pos[3 * i + 2] = 3;
  }
  const tree = validateCase('all particles at one point', pos, n);
  const aT = new Float64Array(3 * n);
  const aA = new Float64Array(3 * n);
  M.evalNBodyTreeAccel(tree, pos, 2.0, 0.5, aT);
  M.evalAllPairsAccel(pos, n, 2.0, aA);
  check(
    'coincident particles: tree acceleration is exactly zero (as all-pairs)',
    aT.every((v) => v === 0) && aA.every((v) => v === 0),
  );
}
{
  const n = 200;
  const pos = new Float64Array(3 * n);
  for (let i = 0; i < n; i++) pos[3 * i] = i * 0.1;
  const tree = validateCase('particles on a line', pos, n);
  const aT = new Float64Array(3 * n);
  M.evalNBodyTreeAccel(tree, pos, 0.05, 0.5, aT);
  check('line distribution: accelerations are finite', aT.every(Number.isFinite));
}
{
  const pos = new Float64Array([0, 0, 0, 3, 4, 0]);
  const tree = M.buildNBodyTree(pos, 2);
  const aT = new Float64Array(6);
  const aA = new Float64Array(6);
  M.evalNBodyTreeAccel(tree, pos, 2.0, 0.5, aT);
  M.evalAllPairsAccel(pos, 2, 2.0, aA);
  let worst = 0;
  for (let k = 0; k < 6; k++) {
    worst = Math.max(worst, Math.abs(aT[k] - aA[k]) / (Math.abs(aA[k]) + 1e-30));
  }
  check('N=2: tree equals all-pairs within 1e-12 relative', worst <= 1e-12, `worst=${worst}`);
}
{
  const pos = new Float64Array([5, -2, 7]);
  const tree = M.buildNBodyTree(pos, 1);
  const aT = new Float64Array(3);
  M.evalNBodyTreeAccel(tree, pos, 2.0, 0.5, aT);
  check('N=1: acceleration is exactly zero', aT.every((v) => v === 0));
}

// ---------------------------------------------------------------------
// C. The pre-registered measurement (condition 1).
// ---------------------------------------------------------------------
const THETAS = [0.1, 0.3, 0.5, 0.7, 1.0];
const measurement = { seed: 20261223, rows: [] };
function measure(n, softening) {
  const pos = plummerPositions(n, 20261223);
  const tree = M.buildNBodyTree(pos, n);
  const problems = M.validateNBodyTree(tree, pos);
  check(`tree valid: plummer n=${n}`, problems.length === 0, problems.slice(0, 3).join('; '));
  const aA = new Float64Array(3 * n);
  M.evalAllPairsAccel(pos, n, softening, aA);
  let ms = 0;
  for (let i = 0; i < 3 * n; i++) ms += aA[i] * aA[i];
  const aRms = Math.sqrt(ms / n);
  const byTheta = {};
  for (const theta of THETAS) {
    const aT = new Float64Array(3 * n);
    M.evalNBodyTreeAccel(tree, pos, softening, theta, aT);
    let se = 0;
    let mx = 0;
    for (let i = 0; i < n; i++) {
      const dx = aT[3 * i] - aA[3 * i];
      const dy = aT[3 * i + 1] - aA[3 * i + 1];
      const dz = aT[3 * i + 2] - aA[3 * i + 2];
      const e = Math.sqrt(dx * dx + dy * dy + dz * dz) / aRms;
      se += e * e;
      if (e > mx) mx = e;
    }
    const rms = Math.sqrt(se / n);
    byTheta[theta] = { rms, max: mx };
    measurement.rows.push({ n, softening, theta, rms, max: mx, aRms });
    check(
      `stack stays within capacity (n=${n}, soft=${softening}, theta=${theta})`,
      !tree.stackOverflow && tree.maxStack <= M.NBODY_TREE_STACK_CAPACITY,
      `maxStack=${tree.maxStack}`,
    );
  }
  return byTheta;
}
const m4096s20 = measure(4096, 2.0);
const m4096s005 = measure(4096, 0.05);
const m16384s20 = measure(16384, 2.0);
const m16384s005 = measure(16384, 0.05);
const all = [
  ['N=4096 soft=2.0', m4096s20],
  ['N=4096 soft=0.05', m4096s005],
  ['N=16384 soft=2.0', m16384s20],
  ['N=16384 soft=0.05', m16384s005],
];
for (const [label, m] of all) {
  check(
    `L1 (${label}): theta 0.5 RMS <= 1e-2 and max <= 1e-1`,
    m[0.5].rms <= 1e-2 && m[0.5].max <= 1e-1,
    `rms=${m[0.5].rms} max=${m[0.5].max}`,
  );
  check(`L2 (${label}): theta 0.3 RMS <= 5e-3`, m[0.3].rms <= 5e-3, `rms=${m[0.3].rms}`);
  let mono = true;
  const seq = [0.3, 0.5, 0.7, 1.0];
  for (let k = 0; k + 1 < seq.length; k++) {
    if (!(m[seq[k]].rms <= 1.05 * m[seq[k + 1]].rms)) mono = false;
  }
  check(`L3 (${label}): RMS non-decreasing in theta (1.05 slack)`, mono);
}
check(
  'L4: theta 0.1, softening 2.0, N=4096 RMS <= 1e-3',
  m4096s20[0.1].rms <= 1e-3,
  `rms=${m4096s20[0.1].rms}`,
);
{
  // The registered selection rule for the product
  // default: the largest measured point whose RMS at
  // N=4096 stays <= 5e-3 for BOTH softenings.
  let selected = 0.3;
  for (const theta of [0.3, 0.5, 0.7, 1.0]) {
    if (m4096s20[theta].rms <= 5e-3 && m4096s005[theta].rms <= 5e-3) {
      selected = theta;
    }
  }
  measurement.selectedDefaultTheta = selected;
  check(
    'default theta: NBODY_TREE_THETA equals the value the registered rule selects',
    M.NBODY_TREE_THETA === selected,
    `constant=${M.NBODY_TREE_THETA} rule=${selected}`,
  );
}
if (process.env.NBODY_TREE_MEASUREMENT_OUT) {
  writeFileSync(process.env.NBODY_TREE_MEASUREMENT_OUT, JSON.stringify(measurement, null, 2));
  console.log(`measurement written to ${process.env.NBODY_TREE_MEASUREMENT_OUT}`);
}

// ---------------------------------------------------------------------
// D. Conditions 2 and 3: the cap / over-cap behaviour
// is the physics mode's own, and OFF is the stock form.
// ---------------------------------------------------------------------
const base = { gpgpuNBodyEnabled: true, gpgpuNBodyPhysicsMode: true, gpgpuNBodyTreeMode: false };
check('tree stands only with its key on', M.nbodyTreeActive({ ...base, gpgpuNBodyTreeMode: true }, 128) === true);
check('tree off = physics stands, tree does not', M.nbodyPhysicsActive(base, 128) && !M.nbodyTreeActive(base, 128));
check(
  'tree does not stand above the cap (texSize 256)',
  !M.nbodyTreeActive({ ...base, gpgpuNBodyTreeMode: true }, 256),
);
check(
  'over-cap predicate is unchanged by the tree key',
  M.nbodyPhysicsOverCap({ ...base, gpgpuNBodyTreeMode: true }, 256) === true &&
    M.nbodyPhysicsOverCap({ ...base, gpgpuNBodyTreeMode: true }, 128) === false &&
    M.nbodyPhysicsOverCap(base, 256) === true,
);
check(
  'tree requires the physics mode itself',
  !M.nbodyTreeActive({ gpgpuNBodyEnabled: true, gpgpuNBodyPhysicsMode: false, gpgpuNBodyTreeMode: true }, 128),
);
{
  const stock = M.buildNBodyAccelFragment();
  check(
    'OFF form: the all-pairs fragment is the stock kernel (cap-bound loop, no tree uniforms)',
    stock.includes('uNBodyAccelWriteSide') &&
      stock.includes(`j < ${M.NBODY_PHYSICS_MAX_PARTICLES}`) &&
      !stock.includes('uTreeTheta') &&
      !stock.includes('uNodeA'),
  );
  const treeFrag = M.buildNBodyTreeAccelFragment();
  check(
    'tree fragment keeps the carrier half-write discipline',
    treeFrag.includes('floor(vUv.x * 2.0)') && treeFrag.includes('discard'),
  );
  check(
    'tree fragment walks with the fixed stack and theta uniform',
    treeFrag.includes(`int stack[${M.NBODY_TREE_STACK_CAPACITY}]`) && treeFrag.includes('uTreeTheta'),
  );
  check(
    'build fragment carries the Karras delta / split search',
    M.NBODY_TREE_BUILD_FRAG.includes('lcpCodes') &&
      M.NBODY_TREE_BUILD_FRAG.includes('treeFindSplit') &&
      M.NBODY_TREE_BUILD_FRAG.includes('treeDelta'),
  );
  check(
    'tree fragments stay in the product ES 1.00 dialect (no findMSB, no shifts)',
    ![
      M.NBODY_TREE_KEY_FRAG,
      M.NBODY_TREE_BUILD_FRAG,
      M.NBODY_TREE_AGGREGATE_FRAG,
      M.NBODY_TREE_BOUNDS_FRAG,
      treeFrag,
    ].some((f) => f.includes('findMSB') || f.includes('<<') || f.includes('>>')),
  );
  check(
    'key fragment quantizes into 128 cells per axis',
    M.NBODY_TREE_KEY_FRAG.includes('128.0') && M.NBODY_TREE_KEY_FRAG.includes('127.0'),
  );
  check(
    'aggregate fragment combines children only when both are final',
    M.NBODY_TREE_AGGREGATE_FRAG.includes('lA.w <= 0.0 || rA.w <= 0.0'),
  );
  check(
    'bounds fragment reduces 2x2 blocks',
    M.NBODY_TREE_BOUNDS_FRAG.includes('base.x + 1.0') && M.NBODY_TREE_BOUNDS_FRAG.includes('uIsMax'),
  );
  check(
    'aggregation passes cover the maximum tree height',
    M.NBODY_TREE_AGGREGATE_PASSES >= M.NBODY_TREE_KEY_BITS,
    `passes=${M.NBODY_TREE_AGGREGATE_PASSES}`,
  );
}

// ---------------------------------------------------------------------
// E. Key registration and wiring pins.
// ---------------------------------------------------------------------
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
check(
  'key declared in types with the opt-in comment',
  read('types/configGpgpu.ts').includes('gpgpuNBodyTreeMode: boolean;'),
);
check(
  'key default is false',
  read('lib/appStateDefaultGpgpu.ts').includes('gpgpuNBodyTreeMode: false,'),
);
// The AI control catalog entry is deliberately NOT
// added by this unit: a catalog key without a registry
// entry fails key-registry-catalog-drift (the xp3 /
// #465 precedent). The gloss joins the catalog on the
// landing side, together with the registry merge; the
// text is fixed in the implementation record.
check(
  'panel exposes the tree toggle behind the physics toggle',
  read('components/controlPanelGlobalDisplayGpgpuForcesCore.tsx').includes("updateConfig('gpgpuNBodyTreeMode', v)"),
);
check(
  'generated panel index carries the tree toggle',
  read('lib/panelToggleEntries.ts').includes('gpgpuNBodyTreeMode'),
);
{
  const runner = read('components/gpgpuSimulationPasses.ts');
  check(
    'runner passes the resolved tree gate to the acceleration pass',
    runner.includes('nbodyTreeActive(config, texSize)') && runner.includes('runAccel(gl, posIn.texture'),
  );
  const pass = read('components/gpgpuNBodyPhysicsPass.ts');
  check(
    'pass defaults to the all-pairs form (tree argument defaults false)',
    pass.includes('tree = false'),
  );
}

console.log(`\n${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
console.log('ALL PASS');

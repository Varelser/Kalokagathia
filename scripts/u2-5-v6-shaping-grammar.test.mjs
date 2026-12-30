// U2-5 (86-row plan phase 2) — V6 grid-side turbulence shaping
// grammar: authored primitives (sphere / box / curve / texture)
// that inject into and remove from the pyro grid's scalar and
// velocity fields. Pins:
//  (a) the grammar: parse / sanitize / serialize of the
//      gpgpuPyroShapes list (the gpgpuPyroSources discipline —
//      empty or invalid is inactive, so the shipped step is
//      bit-identical);
//  (b) the geometry and weight twins: signed distances of the
//      four kinds, the smoothstep falloff band, and the texture
//      kind's procedural value noise (deterministic, seeded,
//      in [0, 1]);
//  (c) the arithmetic twins: scalar inject / remove / relax and
//      the velocity drive + swirl relaxation, including the
//      identity cases (weight 0, dt 0);
//  (d) the uniform packing (cell conversions, kind codes,
//      curve point repetition);
//  (e) the wiring's source form: the shaping GLSL chunk, the
//      scalar-update shaping loop, the velocity shaping pass
//      and its place in the step, the pass count, and the
//      material / config registration.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u25-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export {
        PYRO_SHAPE_LIST_MAX, PYRO_SHAPE_KIND_CODES, PYRO_SHAPE_DEFAULT,
        sanitizePyroShape, parsePyroShapes, pyroShapesActive, serializePyroShapes,
        pyroShapeCenterCells, pyroShapeRadiusCells, pyroShapeCurvePointsCells,
        pyroShapeSignedDistance, pyroShapeTextureNoise, pyroShapeWeight,
        pyroShapeApplyScalar, pyroShapeVelocityTarget, pyroShapeApplyVelocity,
        packPyroShapes,
      } from './lib/pyroShapes.ts';
      export { pyroGridPassCount } from './lib/pyroGrid.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const {
  PYRO_SHAPE_LIST_MAX, PYRO_SHAPE_KIND_CODES, PYRO_SHAPE_DEFAULT,
  sanitizePyroShape, parsePyroShapes, pyroShapesActive, serializePyroShapes,
  pyroShapeCenterCells, pyroShapeRadiusCells, pyroShapeCurvePointsCells,
  pyroShapeSignedDistance, pyroShapeTextureNoise, pyroShapeWeight,
  pyroShapeApplyScalar, pyroShapeVelocityTarget, pyroShapeApplyVelocity,
  packPyroShapes, pyroGridPassCount,
} = lib;

const N = 32;
const mk = (over) => sanitizePyroShape({ ...PYRO_SHAPE_DEFAULT, ...over });

// --- (a) grammar: parse / sanitize / serialize -----------------------------
check('empty string parses to the inactive list', parsePyroShapes('').length === 0);
check('null / undefined parse to the inactive list',
  parsePyroShapes(null).length === 0 && parsePyroShapes(undefined).length === 0);
check('invalid JSON is inactive', parsePyroShapes('{oops').length === 0 && !pyroShapesActive('{oops'));
check('non-array JSON is inactive', parsePyroShapes('{"shape":"sphere"}').length === 0);
check('one authored shape activates the list',
  pyroShapesActive(JSON.stringify([{ shape: 'sphere', x: 0.5, y: 0.5, z: 0.5 }])));
{
  const many = Array.from({ length: 12 }, () => ({ shape: 'sphere' }));
  check('the list is capped at PYRO_SHAPE_LIST_MAX',
    parsePyroShapes(JSON.stringify(many)).length === PYRO_SHAPE_LIST_MAX);
}
{
  const s = sanitizePyroShape({ shape: 'blob', x: 2, radius: 0, densityRate: 1e9, swirl: -99 });
  check('unknown kind falls back to sphere', s.shape === 'sphere');
  check('centre clamps into the domain', s.x === 1);
  check('radius clamps to its floor', s.radius === 0.01);
  check('density rate clamps', s.densityRate === 1000);
  check('swirl clamps', s.swirl === -16);
}
{
  const s = sanitizePyroShape({ shape: 'curve', points: [[0, 0, 0], [1, 1, 1], [0.5, 0.5, 0.5], [0.2, 0.2, 0.2], [0.9, 0.9, 0.9]] });
  check('curve points are capped at 3 extras', s.points.length === 3);
  check('curve points clamp into the domain', s.points[1][0] === 1 && s.points[0][2] === 0);
}
{
  const s = sanitizePyroShape({ axisX: 3, axisY: 4, axisZ: 0 });
  check('the swirl axis is normalised', near(Math.hypot(s.axisX, s.axisY, s.axisZ), 1)
    && near(s.axisX, 0.6) && near(s.axisY, 0.8));
  const z = sanitizePyroShape({ axisX: 0, axisY: 0, axisZ: 0 });
  check('a zero axis falls back to +Y', z.axisX === 0 && z.axisY === 1 && z.axisZ === 0);
}
{
  const list = [mk({ shape: 'box', densityRate: 40 }), mk({ shape: 'curve', points: [[0.1, 0.2, 0.3]] })];
  const round = parsePyroShapes(serializePyroShapes(list));
  check('serialize / parse round-trips the sanitized list',
    JSON.stringify(round) === JSON.stringify(list.map(sanitizePyroShape)));
  check('serialize of an empty list is the empty string', serializePyroShapes([]) === '');
}
check('kind codes are sphere 0 / box 1 / curve 2 / texture 3',
  PYRO_SHAPE_KIND_CODES.sphere === 0 && PYRO_SHAPE_KIND_CODES.box === 1
  && PYRO_SHAPE_KIND_CODES.curve === 2 && PYRO_SHAPE_KIND_CODES.texture === 3);

// --- (b) geometry and weight twins -----------------------------------------
{
  const sph = mk({ shape: 'sphere', x: 0.5, y: 0.5, z: 0.5, radius: 0.25, falloff: 0.05 });
  const c = pyroShapeCenterCells(sph, N);
  check('sphere centre converts to cells', c[0] === 15.5 && c[1] === 15.5 && c[2] === 15.5);
  check('sphere radius converts to cells', pyroShapeRadiusCells(sph, N) === 8);
  check('signed distance at the centre is -radius', near(pyroShapeSignedDistance(sph, c, N), -8));
  check('signed distance on the surface is 0', near(pyroShapeSignedDistance(sph, [c[0] + 8, c[1], c[2]], N), 0));
  check('weight deep inside is 1', pyroShapeWeight(sph, c, N) === 1);
  check('weight far outside is 0', pyroShapeWeight(sph, [0, 0, 0], N) === 0);
  check('weight at the surface centre of the band is 0.5',
    near(pyroShapeWeight(sph, [c[0] + 8, c[1], c[2]], N), 0.5, 1e-9));
  const soft = mk({ shape: 'sphere', x: 0.5, y: 0.5, z: 0.5, radius: 0.25, falloff: 0.2 });
  check('a wider falloff keeps weight further out',
    pyroShapeWeight(soft, [c[0] + 10, c[1], c[2]], N) > pyroShapeWeight(sph, [c[0] + 10, c[1], c[2]], N));
}
{
  const box = mk({ shape: 'box', x: 0.5, y: 0.5, z: 0.5, hx: 0.25, hy: 0.125, hz: 0.25, falloff: 0.05 });
  const c = pyroShapeCenterCells(box, N);
  check('box signed distance at the centre is the deepest half extent',
    near(pyroShapeSignedDistance(box, c, N), -4));
  check('box signed distance outside a face is the gap',
    near(pyroShapeSignedDistance(box, [c[0] + 8 + 3, c[1], c[2]], N), 3));
  check('box weight is 1 inside and 0 far outside',
    pyroShapeWeight(box, c, N) === 1 && pyroShapeWeight(box, [0, 0, 0], N) === 0);
}
{
  const curve = mk({
    shape: 'curve', x: 0.25, y: 0.5, z: 0.5, radius: 0.0625, falloff: 0.05,
    points: [[0.75, 0.5, 0.5]],
  });
  const pts = pyroShapeCurvePointsCells(curve, N);
  check('curve points convert to cells', pts.length === 2 && pts[0][0] === 7.75 && pts[1][0] === 23.25);
  const mid = [(pts[0][0] + pts[1][0]) / 2, pts[0][1], pts[0][2]];
  check('signed distance on the segment axis is -radius',
    near(pyroShapeSignedDistance(curve, mid, N), -2));
  check('weight on the segment axis is 1', pyroShapeWeight(curve, mid, N) === 1);
  check('weight far from the curve is 0', pyroShapeWeight(curve, [mid[0], 0, mid[2]], N) === 0);
  const bent = mk({
    shape: 'curve', x: 0.25, y: 0.25, z: 0.5, radius: 0.0625, falloff: 0.05,
    points: [[0.75, 0.25, 0.5], [0.75, 0.75, 0.5]],
  });
  const corner = pyroShapeCurvePointsCells(bent, N)[2];
  check('a bent curve covers its second segment',
    pyroShapeWeight(bent, corner, N) === 1);
}
{
  const tex = mk({ shape: 'texture', x: 0.5, y: 0.5, z: 0.5, radius: 0.25, falloff: 0.05, noiseFreq: 4, noiseSeed: 3 });
  const c = pyroShapeCenterCells(tex, N);
  const w = pyroShapeWeight(tex, c, N);
  check('texture weight at the centre is the noise value (sphere weight 1)',
    near(w, pyroShapeTextureNoise(c, N, 4, 3), 1e-12), `${w}`);
  let inRange = true;
  let varies = false;
  let prev = -1;
  for (let i = 0; i < 200; i += 1) {
    const cell = [(i * 37) % 32, (i * 17) % 32, (i * 53) % 32];
    const v = pyroShapeTextureNoise(cell, N, 4, 3);
    if (!(v >= 0 && v <= 1)) inRange = false;
    if (prev >= 0 && Math.abs(v - prev) > 1e-6) varies = true;
    prev = v;
  }
  check('texture noise stays in [0, 1]', inRange);
  check('texture noise varies across cells', varies);
  check('texture noise is deterministic',
    pyroShapeTextureNoise([3, 5, 7], N, 4, 3) === pyroShapeTextureNoise([3, 5, 7], N, 4, 3));
  check('the seed changes the texture',
    pyroShapeTextureNoise([3, 5, 7], N, 4, 3) !== pyroShapeTextureNoise([3, 5, 7], N, 4, 4));
  check('the frequency changes the texture',
    pyroShapeTextureNoise([3, 5, 7], N, 4, 3) !== pyroShapeTextureNoise([3, 5, 7], N, 8, 3));
}

// --- (c) arithmetic twins ----------------------------------------------------
{
  const def = mk({ densityRate: 80, tempRate: 2, tempTarget: 1.5, fuelRate: 30 });
  const out = pyroShapeApplyScalar({ density: 10, temperature: 0.5, fuel: 1 }, def, 1, 0.5);
  check('scalar inject: density grows by rate * w * dt', near(out.density, 10 + 80 * 0.5));
  check('scalar relax: temperature moves toward the target by min(1, w * rate * dt)',
    near(out.temperature, 0.5 + (1.5 - 0.5) * Math.min(1, 2 * 0.5)));
  check('scalar inject: fuel grows by rate * w * dt', near(out.fuel, 1 + 30 * 0.5));
}
{
  const def = mk({ densityRate: -50, tempRate: 4, tempTarget: 0, fuelRate: -30 });
  const out = pyroShapeApplyScalar({ density: 10, temperature: 1, fuel: 0.5 }, def, 1, 0.5);
  check('scalar remove: density shrinks by the signed rate', near(out.density, 10 - 25));
  check('scalar remove: temperature relaxes down toward the target',
    near(out.temperature, 1 + (0 - 1) * Math.min(1, 4 * 0.5)));
  check('scalar remove: fuel is floored at 0', out.fuel === 0);
}
{
  const def = mk({ densityRate: 80, tempRate: 2, tempTarget: 1.5, fuelRate: 30, velX: 9, velRate: 3, swirl: 2 });
  const s = { density: 3, temperature: 0.25, fuel: 2 };
  check('weight 0 is the identity on scalars',
    JSON.stringify(pyroShapeApplyScalar(s, def, 0, 0.5)) === JSON.stringify(s));
  check('dt 0 is the identity on scalars',
    JSON.stringify(pyroShapeApplyScalar(s, def, 1, 0)) === JSON.stringify(s));
  const v = pyroShapeApplyVelocity([1, 2, 3], def, [10, 10, 10], N, 0, 0.5);
  check('weight 0 is the identity on velocity', v[0] === 1 && v[1] === 2 && v[2] === 3);
}
{
  const def = mk({ x: 0.5, y: 0.5, z: 0.5, velX: 10, velY: 0, velZ: 0, velRate: 2, swirl: 0 });
  const c = pyroShapeCenterCells(def, N);
  const out = pyroShapeApplyVelocity([0, 0, 0], def, c, N, 1, 0.25);
  check('velocity drive relaxes toward the target',
    near(out[0], 10 * Math.min(1, 2 * 0.25)) && out[1] === 0 && out[2] === 0);
  const clamped = pyroShapeApplyVelocity([0, 0, 0], def, c, N, 1, 10);
  check('the relaxation factor clamps at 1 (full adoption)',
    near(clamped[0], 10) && near(clamped[1], 0) && near(clamped[2], 0));
}
{
  // Swirl around +Y through the centre: a cell at +x offset has
  // target (0,1,0) x (r,0,0) * swirl = (0,0,-swirl * r).
  const def = mk({ x: 0.5, y: 0.5, z: 0.5, velRate: 1, swirl: 2, axisX: 0, axisY: 1, axisZ: 0 });
  const c = pyroShapeCenterCells(def, N);
  const cell = [c[0] + 3, c[1], c[2]];
  const t = pyroShapeVelocityTarget(def, cell, N);
  check('swirl target is axis x offset * rate', near(t[0], 0) && near(t[1], 0) && near(t[2], -6), `${t}`);
  const out = pyroShapeApplyVelocity([0, 0, 0], def, cell, N, 1, 1);
  check('swirl adopts its target at k = 1', near(out[2], -6));
  const hub = pyroShapeVelocityTarget(def, c, N);
  check('swirl target vanishes at the centre', hub[0] === 0 && hub[1] === 0 && hub[2] === 0);
}

// --- (d) uniform packing ------------------------------------------------------
{
  const box = mk({ shape: 'box', x: 0.5, y: 0.5, z: 0.5, hx: 0.25, hy: 0.125, hz: 0.25, falloff: 0.05 });
  const curve = mk({ shape: 'curve', x: 0.25, y: 0.5, z: 0.5, radius: 0.0625, points: [[0.75, 0.5, 0.5]] });
  const packed = packPyroShapes([box, curve], N);
  check('packing reports the authored count', packed.count === 2);
  check('all packed arrays have LIST_MAX rows',
    [packed.center, packed.geom, packed.curve, packed.curve2, packed.params, packed.rates, packed.vel, packed.axis]
      .every((a) => a.length === PYRO_SHAPE_LIST_MAX));
  check('box geom packs half extents in cells',
    packed.geom[0][0] === 8 && packed.geom[0][1] === 4 && packed.geom[0][2] === 8);
  check('box params pack the kind code and falloff in cells',
    packed.params[0][0] === 1 && near(packed.params[0][1], Math.max(0.05 * N, 0.001)));
  check('curve geom packs point 1 in cells',
    packed.geom[1][0] === 23.25 && packed.geom[1][1] === 15.5);
  check('unauthored curve points repeat the last point',
    packed.curve[1][0] === 23.25 && packed.curve2[1][0] === 23.25);
  check('rows past the count are zero-filled', packed.center[2].every((v) => v === 0));
}

// --- (e) wiring source form ---------------------------------------------------
const shaderSrc = readFileSync(join(ROOT, 'components/gpgpuShaderPyroGrid.ts'), 'utf8');
check('the shaping GLSL chunk exists', shaderSrc.includes('PYRO_GRID_SHAPING_GLSL'));
check('the shaping chunk declares the shape uniforms',
  shaderSrc.includes('uniform vec4 uShapeCenter[8];') && shaderSrc.includes('uniform int uShapeCount;'));
check('the shaping chunk implements all four distance kinds',
  shaderSrc.includes('pyroShapeDist') && shaderSrc.includes('pyroSegDist') && shaderSrc.includes('pyroShapeNoise'));
const scalarFrag = shaderSrc.slice(
  shaderSrc.indexOf('PYRO_GRID_SCALAR_UPDATE_FRAG'),
  shaderSrc.indexOf('PYRO_GRID_DIVERGENCE_FRAG'));
check('the scalar update runs the shaping loop',
  scalarFrag.includes('pyroShapeWeight(i, cell)') && scalarFrag.includes('uShapeRates[i]'));
check('the scalar shaping block does not touch the a channel (burn hand-off)',
  !/s\.a\s*[-+*/]?=/.test(scalarFrag.slice(scalarFrag.indexOf('pyroShapeWeight'))));
const velFrag = shaderSrc.slice(shaderSrc.indexOf('PYRO_GRID_SHAPE_VEL_FRAG'));
check('the velocity shaping fragment exists and applies walls + clamp',
  velFrag.includes('PYRO_GRID_SHAPE_VEL_FRAG') && velFrag.includes('pyroApplyWalls')
  && velFrag.includes('uShapeParams[i].w * cross(uShapeAxis[i].xyz'));

const passesSrc = readFileSync(join(ROOT, 'components/gpgpuPyroGridPasses.ts'), 'utf8');
check('the passes run the velocity shaping step from the authored list',
  passesSrc.includes('parsePyroShapes(config.gpgpuPyroShapes)')
  && passesSrc.includes('pyroShapeVelMat')
  && passesSrc.includes('packPyroShapes'));
// Pin updated 2026-12-28 (#532 U7-4 V9): the counted call gains
// the optional uprez term after the shaping term.
check('the passes report the shaping pass in the count',
  passesSrc.includes('pyroGridPassCount(jacobiIterations, vorticityActive, speciesActive, shapesActive, uprezRan)'));
check('pass count: shipped form is 6 + jacobi', pyroGridPassCount(16, false, false) === 22);
check('pass count: vorticity adds 2, species adds 2, shaping adds 1',
  pyroGridPassCount(16, true, true, true) === 27 && pyroGridPassCount(16, false, false, true) === 23);

const assetsSrc = readFileSync(join(ROOT, 'components/useGpgpuSimulationAssets.ts'), 'utf8');
check('the assets create the velocity shaping material and the scalar shape uniforms',
  assetsSrc.includes('pyroShapeVelMat') && assetsSrc.includes('PYRO_GRID_SHAPE_VEL_FRAG')
  && assetsSrc.includes('uShapeCount: { value: 0 }'));
const typesSrc = readFileSync(join(ROOT, 'types/configGpgpu.ts'), 'utf8');
const sceneSrc = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
check('the scene system passes the velocity shaping material into the pyro passes',
  sceneSrc.includes('pyroShapeVelMat,'));
check('the config type registers gpgpuPyroShapes as a string',
  typesSrc.includes('gpgpuPyroShapes: string;'));
const defaultsSrc = readFileSync(join(ROOT, 'lib/appStateDefaultGpgpu.ts'), 'utf8');
check('the default is the inactive empty list', defaultsSrc.includes("gpgpuPyroShapes: '',"));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

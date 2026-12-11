// Batch 3 unit 4: v7-volume-emitter (案3: 著述・表現の共有)
// Dedicated test for shared collider authoring & baked distance-grid
// representation in the Pyro grid source system:
//   - colliderRef schema sanitization, serialization & legacy bit-identity
//   - supply-side world <-> normalised domain <-> cell coordinate conversions
//   - analytic SDF collider resolution into normalised Pyro source coordinates
//   - real baked SDF expression (sphere + two-lobe union) & closed OBJ mesh
//     distance grids extracted into normalised Pyro emission spheres
//   - resolvePyroSourcesForSupply end-to-end supply-side resolution
//   - sceneGpgpuSystem, PyroSourcesWindow & controlPanelPyroSourcesRow wiring
// Run: node scripts/batch3-v7-volume-emitter.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.batch3-v7-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export {
        PYRO_SOURCE_LIST_MAX, PYRO_SOURCE_DEFAULT, PYRO_SOURCE_COLLIDER_REFS,
        pyroSourceColliderRef, sanitizePyroSource, parsePyroSources,
        serializePyroSources, pyroNormalizedOfWorld, pyroNormalizedRadiusOfWorld,
        pyroWorldOfCell, resolveAnalyticSdfPyroSource,
        extractPyroSpheresFromSdfGrid, resolvePyroSourcesForSupply,
      } from './lib/pyroSources.ts';
      export { pyroGridCellOfWorld } from './lib/pyroGrid.ts';
      export { parseSdfExpression } from './lib/gpgpuSdfExpression.ts';
      export { createSdfExpressionBake } from './lib/sdfExpressionCollider.ts';
      export { parseObjGeometry } from './lib/objMorph.ts';
      export { createMeshSdfBake, meshSdfWorldScale } from './lib/meshSdfCollider.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: BUNDLE,
  logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// ── 1. Schema & backward compatibility ───────────────────────────────────────
{
  const plain = M.sanitizePyroSource({ x: 0.3, y: 0.4, z: 0.5, radius: 0.1 });
  check('plain source omits colliderRef (legacy JSON identity)',
    !('colliderRef' in plain) && M.pyroSourceColliderRef(plain) === 'none');

  const noneExplicit = M.sanitizePyroSource({ x: 0.3, colliderRef: 'none' });
  check('explicit colliderRef "none" is stripped on sanitize',
    !('colliderRef' in noneExplicit) && M.pyroSourceColliderRef(noneExplicit) === 'none');

  const bogus = M.sanitizePyroSource({ x: 0.3, colliderRef: 'bogus-collider' });
  check('unknown colliderRef is rejected and stripped',
    !('colliderRef' in bogus) && M.pyroSourceColliderRef(bogus) === 'none');

  for (const ref of ['sdf-analytic', 'sdf-mesh', 'sdf-expr']) {
    const src = M.sanitizePyroSource({ densityRate: 120, emitTemp: 2.2, fuelFactor: 1.5, colliderRef: ref });
    const rt = M.parsePyroSources(M.serializePyroSources([src]));
    check(`round-trip preserves colliderRef "${ref}"`,
      rt.length === 1
      && rt[0].colliderRef === ref
      && M.pyroSourceColliderRef(rt[0]) === ref
      && rt[0].densityRate === 120
      && rt[0].emitTemp === 2.2
      && rt[0].fuelFactor === 1.5);
  }
}

// ── 2. Supply-side coordinate conversions ────────────────────────────────────
{
  const halfExtent = 200;
  const centerNorm = M.pyroNormalizedOfWorld([0, 0, 0], halfExtent);
  check('world origin maps to normalised (0.5, 0.5, 0.5)',
    near(centerNorm[0], 0.5) && near(centerNorm[1], 0.5) && near(centerNorm[2], 0.5));

  const quarterNorm = M.pyroNormalizedOfWorld([-100, 100, 200], halfExtent);
  check('world points map linearly into [0, 1]^3',
    near(quarterNorm[0], 0.25) && near(quarterNorm[1], 0.75) && near(quarterNorm[2], 1.0));

  const clampedNorm = M.pyroNormalizedOfWorld([-999, 999, 0], halfExtent);
  check('out-of-domain world points clamp to [0, 1]',
    clampedNorm[0] === 0 && clampedNorm[1] === 1 && near(clampedNorm[2], 0.5));

  check('world radius converts to normalised domain fraction and clamps',
    near(M.pyroNormalizedRadiusOfWorld(40, 200), 0.1)
    && M.pyroNormalizedRadiusOfWorld(0.1, 200) === 0.01
    && M.pyroNormalizedRadiusOfWorld(500, 200) === 0.5);

  let inverseOk = true;
  for (const n of [32, 48, 64, 96]) {
    for (const world of [[0, 0, 0], [-120, 65, 180], [199, -199, 12.5]]) {
      const cell = M.pyroGridCellOfWorld({ x: world[0], y: world[1], z: world[2] }, halfExtent, n);
      const back = M.pyroWorldOfCell([cell.x, cell.y, cell.z], halfExtent, n);
      if (!near(back[0], world[0], 1e-9) || !near(back[1], world[1], 1e-9) || !near(back[2], world[2], 1e-9)) {
        inverseOk = false;
      }
    }
  }
  check('pyroWorldOfCell is exact inverse of pyroGridCellOfWorld across 32/48/64/96', inverseOk);
}

// ── 3. Analytic SDF collider resolution ──────────────────────────────────────
{
  const def = M.sanitizePyroSource({
    x: 0.1, y: 0.1, z: 0.1, radius: 0.05,
    densityRate: 150, emitTemp: 1.8, fuelFactor: 0.7,
    colliderRef: 'sdf-analytic',
  });
  const resolved = M.resolveAnalyticSdfPyroSource(def, {
    gpgpuBounceRadius: 200,
    gpgpuSdfX: 100,
    gpgpuSdfY: -100,
    gpgpuSdfZ: 0,
    gpgpuSdfSize: 80,
  });
  check('analytic SDF collider resolves to normalised domain coords preserving rates',
    near(resolved.x, 0.75) && near(resolved.y, 0.25) && near(resolved.z, 0.5)
    && near(resolved.radius, 0.2)
    && resolved.densityRate === 150 && resolved.emitTemp === 1.8 && resolved.fuelFactor === 0.7);

  const fallback = M.resolveAnalyticSdfPyroSource(def, {
    gpgpuBounceRadius: 0,
    gpgpuSdfX: 100, gpgpuSdfY: 0, gpgpuSdfZ: 0, gpgpuSdfSize: 50,
  });
  check('analytic SDF resolution falls back to def coords when bounceRadius <= 0',
    near(fallback.x, 0.1) && near(fallback.radius, 0.05));
}

// ── 4. Real baked SDF expression distance grid -> normalised Pyro spheres ────
{
  const sphereJson = JSON.stringify({ v: 1, root: { op: 'sphere', c: [0, 0, 0], r: 1 } });
  const parsed = M.parseSdfExpression(sphereJson);
  check('SDF expression (sphere) parses cleanly', Boolean(parsed && parsed.ok));

  const session = M.createSdfExpressionBake(parsed.tree, 32);
  while (!session.step()) {}
  const sphereGrid = session.result;
  check('SDF expression bakes into a valid 32^3 MeshSdfGrid',
    sphereGrid !== null && sphereGrid.resolution === 32);

  const halfExtent = 200;
  const worldScale = M.meshSdfWorldScale({ gpgpuMorphScale: 1, gpgpuBounceRadius: halfExtent });
  const spheres = M.extractPyroSpheresFromSdfGrid(sphereGrid, halfExtent, worldScale, 8);
  const expectedRadius = worldScale / (2 * halfExtent);
  check('baked sphere SDF extracts 1 centred sphere with matching normalised radius',
    spheres.length === 1
    && Math.abs(spheres[0].x - 0.5) < 0.03
    && Math.abs(spheres[0].y - 0.5) < 0.03
    && Math.abs(spheres[0].z - 0.5) < 0.03
    && Math.abs(spheres[0].radius - expectedRadius) < 0.03,
    `count=${spheres.length} first=${JSON.stringify(spheres[0])} expectedR=${expectedRadius.toFixed(4)}`);

  // Cache hit returns exact same array reference
  const spheresCached = M.extractPyroSpheresFromSdfGrid(sphereGrid, halfExtent, worldScale, 8);
  check('extractPyroSpheresFromSdfGrid caches per MeshSdfGrid instance',
    spheresCached === spheres);

  // Two-lobe union expression extracts distinct spheres for both lobes
  const twoLobeJson = JSON.stringify({
    v: 1,
    root: {
      op: 'union',
      a: { op: 'sphere', c: [-2, 0, 0], r: 1 },
      b: { op: 'sphere', c: [2, 0, 0], r: 1 },
    },
  });
  const parsedTwo = M.parseSdfExpression(twoLobeJson);
  const sessionTwo = M.createSdfExpressionBake(parsedTwo.tree, 32);
  while (!sessionTwo.step()) {}
  const twoGrid = sessionTwo.result;
  const twoSpheres = M.extractPyroSpheresFromSdfGrid(twoGrid, halfExtent, worldScale, 8);
  const xs = twoSpheres.map((s) => s.x).sort((a, b) => a - b);
  check('baked two-lobe SDF expression extracts spheres on both sides of origin',
    twoSpheres.length >= 2 && xs[0] < 0.45 && xs[xs.length - 1] > 0.55,
    `count=${twoSpheres.length} xs=${xs.map((v) => v.toFixed(3)).join(',')}`);
}

// ── 5. Real baked closed OBJ mesh distance grid -> normalised Pyro spheres ───
let cubeGrid = null;
{
  const cubeObj = [
    'v -1 -1 -1', 'v  1 -1 -1', 'v  1  1 -1', 'v -1  1 -1',
    'v -1 -1  1', 'v  1 -1  1', 'v  1  1  1', 'v -1  1  1',
    'f 1 3 2', 'f 1 4 3',
    'f 5 6 7', 'f 5 7 8',
    'f 1 2 6', 'f 1 6 5',
    'f 3 4 8', 'f 3 8 7',
    'f 1 5 8', 'f 1 8 4',
    'f 2 3 7', 'f 2 7 6',
  ].join('\n');
  const geom = M.parseObjGeometry(cubeObj);
  check('closed cube OBJ parses cleanly', geom !== null);
  const session = M.createMeshSdfBake(geom, 32);
  while (!session.step()) {}
  cubeGrid = session.result;
  check('closed cube OBJ bakes into a valid 32^3 MeshSdfGrid',
    cubeGrid !== null && cubeGrid.resolution === 32);

  const halfExtent = 200;
  const worldScale = M.meshSdfWorldScale({ gpgpuMorphScale: 1, gpgpuBounceRadius: halfExtent });
  const spheres = M.extractPyroSpheresFromSdfGrid(cubeGrid, halfExtent, worldScale, 4);
  check('baked closed cube mesh extracts centred inscribed sphere(s) in [0, 1]^3',
    spheres.length >= 1
    && Math.abs(spheres[0].x - 0.5) < 0.04
    && Math.abs(spheres[0].y - 0.5) < 0.04
    && Math.abs(spheres[0].z - 0.5) < 0.04
    && spheres[0].radius >= 0.05 && spheres[0].radius <= 0.5,
    `count=${spheres.length} first=${JSON.stringify(spheres[0])}`);
}

// ── 6. End-to-end resolvePyroSourcesForSupply ────────────────────────────────
{
  const halfExtent = 200;
  const worldScale = M.meshSdfWorldScale({ gpgpuMorphScale: 1, gpgpuBounceRadius: halfExtent });
  const baseCtx = {
    gpgpuBounceRadius: halfExtent,
    gpgpuSdfX: 100,
    gpgpuSdfY: 0,
    gpgpuSdfZ: -100,
    gpgpuSdfSize: 60,
    worldScale,
    getMeshSdfGrid: () => cubeGrid,
    getSdfExprGrid: () => null,
  };

  check('empty source string passes through unchanged (legacy identity)',
    M.resolvePyroSourcesForSupply('', baseCtx) === '');

  const plainJson = M.serializePyroSources([{ x: 0.3, y: 0.4, z: 0.5, radius: 0.1, densityRate: 80, emitTemp: 1, fuelFactor: 1 }]);
  check('plain sphere list without colliderRef passes through byte-identically',
    M.resolvePyroSourcesForSupply(plainJson, baseCtx) === plainJson);

  const mixedJson = M.serializePyroSources([
    { x: 0.2, y: 0.2, z: 0.2, radius: 0.08, densityRate: 80, emitTemp: 1, fuelFactor: 1 },
    { x: 0.5, y: 0.5, z: 0.5, radius: 0.05, densityRate: 140, emitTemp: 2, fuelFactor: 0.5, colliderRef: 'sdf-analytic' },
    { x: 0.5, y: 0.5, z: 0.5, radius: 0.05, densityRate: 200, emitTemp: 2.5, fuelFactor: 1.2, colliderRef: 'sdf-mesh' },
  ]);
  const resolvedStr = M.resolvePyroSourcesForSupply(mixedJson, baseCtx);
  const resolvedList = M.parsePyroSources(resolvedStr);
  check('mixed list resolves plain + analytic + baked mesh into normalised spheres within cap',
    resolvedList.length >= 3
    && resolvedList.length <= M.PYRO_SOURCE_LIST_MAX
    && near(resolvedList[0].x, 0.2)
    && near(resolvedList[1].x, 0.75) && near(resolvedList[1].z, 0.25) && near(resolvedList[1].radius, 0.15)
    && resolvedList[2].densityRate === 200
    && resolvedList.every((s) => !('colliderRef' in s)),
    `len=${resolvedList.length}`);

  // Pending bake (getSdfExprGrid returns null) resolves to '' cleanly without throwing
  const pendingJson = M.serializePyroSources([
    { x: 0.5, y: 0.5, z: 0.5, radius: 0.05, densityRate: 100, emitTemp: 1, fuelFactor: 1, colliderRef: 'sdf-expr' },
  ]);
  check('pending baked SDF ref resolves safely to empty string while bake is in progress',
    M.resolvePyroSourcesForSupply(pendingJson, baseCtx) === '');
}

// ── 7. Wiring & scope pins ───────────────────────────────────────────────────
{
  const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
  const scene = read('components/sceneGpgpuSystem.tsx');
  check('sceneGpgpuSystem resolves shared collider pyro sources on the supply side',
    scene.includes('resolvePyroSourcesForSupply(')
    && scene.includes('getMeshSdfCollider(')
    && scene.includes('getSdfExpressionCollider(')
    && scene.includes('meshSdfWorldScale('));

  const win = read('components/PyroSourcesWindow.tsx');
  check('PyroSourcesWindow exposes colliderRef selector for all 4 options',
    win.includes("'sdf-analytic'")
    && win.includes("'sdf-mesh'")
    && win.includes("'sdf-expr'")
    && win.includes('updateColliderRef'));

  const row = read('components/controlPanelPyroSourcesRow.tsx');
  check('controlPanelPyroSourcesRow reflects shared collider count',
    row.includes('pyroSourceColliderRef'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

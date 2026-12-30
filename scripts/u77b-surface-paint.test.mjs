// U7-7 B stage 2 — dedicated tests for painting on a mesh surface.
// Three separate sections, one per piece of evidence:
//   [common] the receiving surface: charts, proximity, writing,
//            saving, availability, default off.
//   [row3]   moving particles write where they touch.
//   [row4]   stroke particles; force and lifetime move the paint.
// Pre-registered lines (brief §2): 4 selected copy only, 5 zero
// outside / above zero inside, 6 save-restore, 7 row 3, 8 row 4.
// Run: node scripts/u77b-surface-paint.test.mjs [common|row3|row4]
// (no argument: all three)
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.u77b-bundle-${process.pid}.mjs`);
const only = process.argv[2];
const wants = (section) => !only || only === section;
let failures = 0;
let total = 0;
const check = (name, cond, detail = '') => {
  total += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export * from './lib/surfacePaintMesh.ts';
      export * from './lib/surfacePaint.ts';
      export * from './lib/surfaceBrush.ts';
      export * from './lib/surfacePaintParticles.ts';
      export * from './lib/surfacePaintStore.ts';
      export { SurfacePaintBlock } from './components/controlPanelSurfacePaint.tsx';
      export { createElement } from 'react';
      export { renderToStaticMarkup } from 'react-dom/server.node';
      export { UI_STRINGS } from './lib/uiStrings.ts';
      export { injectSurfacePaint } from './lib/surfacePaintMaterial.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { normalizeConfig } from './lib/appStateConfigNormalization.ts';
      export { buildProjectData, parseProjectData } from './lib/projectStateStorage.ts';
      export { prepareImportedProjectData } from './lib/projectTransferPrepare.ts';
      export { getWebgpuComputeCapabilityReport } from './lib/webgpuComputeFoundation.ts';
      export { buildAiContext } from './lib/aiControlCatalog.ts';
      export { SAMPLE_OBJ_SPHERE, SAMPLE_OBJ_TORUS_KNOT } from './lib/objMorph.ts';
      export * as THREE from 'three';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
  // react-dom/server is CommonJS and requires node's own modules.
  banner: { js: "import { createRequire as u77bRequire } from 'node:module'; const require = u77bRequire(import.meta.url);" },
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { THREE } = M;

let rngState = 12345;
const rng = () => {
  rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0;
  return rngState / 4294967296;
};
const same = (a, b) => a.length === b.length && Buffer.compare(
  Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;

// A square sheet (open mesh, n x n cells) and a thin closed slab.
const sheetObj = (n) => {
  const out = [];
  for (let j = 0; j <= n; j += 1) for (let i = 0; i <= n; i += 1) out.push(`v ${(i / n) * 2 - 1} 0 ${(j / n) * 2 - 1}`);
  const id = (i, j) => j * (n + 1) + i + 1;
  for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) out.push(`f ${id(i, j)} ${id(i, j + 1)} ${id(i + 1, j + 1)} ${id(i + 1, j)}`);
  return out.join('\n');
};
const SHEET = sheetObj(8);
const slabObj = (h) => [
  `v -1 ${-h} -1`, `v 1 ${-h} -1`, `v 1 ${-h} 1`, `v -1 ${-h} 1`, `v -1 ${h} -1`, `v 1 ${h} -1`, `v 1 ${h} 1`, `v -1 ${h} 1`,
  'f 1 2 3 4', 'f 8 7 6 5', 'f 1 5 6 2', 'f 2 6 7 3', 'f 3 7 8 4', 'f 4 8 5 1',
].join('\n');

const config = (over = {}) => ({
  ...M.DEFAULT_CONFIG,
  gpgpuObjMeshEnabled: true,
  gpgpuMorphObjSource: SHEET,
  gpgpuSurfacePaintEnabled: true,
  ...over,
});
const reset = () => M.applySurfacePaintProjectBlock(undefined);
const surfaceFor = (over) => { reset(); return M.resolvePaintSurface(config(over)); };

/** Every painted texel with the world position it stands for. */
function paintedTexels(surface) {
  const { atlas, mesh, canvas, placement } = surface;
  const n = canvas.resolution;
  const out = [];
  for (let t = 0; t < mesh.triangleCount; t += 1) {
    const [x0, y0, w, h] = atlas.rects.subarray(t * 4, t * 4 + 4);
    const A = atlas.coords.subarray(t * 6, t * 6 + 6);
    const det = (A[2] - A[0]) * (A[5] - A[1]) - (A[4] - A[0]) * (A[3] - A[1]);
    const P = (c, k) => mesh.positions[mesh.indices[t * 3 + c] * 3 + k];
    for (let y = y0; y < y0 + h; y += 1) {
      for (let x = x0; x < x0 + w; x += 1) {
        const i = y * n + x;
        const px = x + 0.5 - A[0];
        const py = y + 0.5 - A[1];
        const u = (px * (A[5] - A[1]) - (A[4] - A[0]) * py) / det;
        const v = ((A[2] - A[0]) * py - px * (A[3] - A[1])) / det;
        const inside = u >= 0 && v >= 0 && u + v <= 1;
        const local = [0, 1, 2].map((k) => P(0, k) * (1 - u - v) + P(1, k) * u + P(2, k) * v);
        out.push({
          i, t, inside, coverage: canvas.color[i * 4 + 3], wetness: canvas.wetness[i],
          rgb: [...canvas.color.subarray(i * 4, i * 4 + 3)],
          world: M.surfaceToWorld(placement, ...local, [0, 0, 0]),
        });
      }
    }
  }
  return out;
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const covered = (surface) => surface.canvas.color.reduce((n, v, i) => n + (i % 4 === 3 && v > 0 ? 1 : 0), 0);

// ===========================================================================
if (wants('common')) {
console.log('\n[common] default off');
{
  const d = M.DEFAULT_CONFIG;
  check('surface paint, particle painting and brush default to off',
    d.gpgpuSurfacePaintEnabled === false && d.gpgpuSurfacePaintFromParticles === false && d.gpgpuSurfaceBrushEnabled === false);
  check('default resolution is 2048', d.gpgpuSurfacePaintResolution === 2048 && M.SURFACE_PAINT_DEFAULT_RESOLUTION === 2048);
  reset();
  check('off: no receiving surface is made', M.resolvePaintSurface(config({ gpgpuSurfacePaintEnabled: false })) === null
    && M.getDisplayedSurfacePaint(SHEET).length === 0);
  const features = (over) => M.getWebgpuComputeCapabilityReport(config(over));
  const off = features({ gpgpuSurfacePaintEnabled: false });
  const on = features({ gpgpuWebgpuEnabled: true });
  check('off: the WebGPU routing request does not mention it', !JSON.stringify(off).includes('surface-paint'));
  check('on: declared unsupported on WebGPU, runs on WebGL', JSON.stringify(on).includes('surface-paint') && on.canRunRequestedConfig === false);
  const project = M.buildProjectData({ config: M.normalizeConfig({}), activePresetId: null, presetBlendDuration: 1, sequenceLoopEnabled: true, presets: [], presetSequence: [] });
  check('a project without paint is saved without the new field', !('surfacePaint' in JSON.parse(JSON.stringify(project))));
  const src = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  check('the readback is gated by the feature keys and the main scene',
    src.includes('if (stateCacheFrameProviderEnabled && surfacePaintFeedActive(config) && !routing.useWebGPU) {'));
}

console.log('\n[common] charts');
for (const [name, obj] of [['sphere', M.SAMPLE_OBJ_SPHERE], ['torus knot', M.SAMPLE_OBJ_TORUS_KNOT], ['open sheet', SHEET]]) {
  const mesh = M.buildSurfaceMesh(obj);
  const atlas = M.buildSurfaceAtlas(mesh, 2048);
  const used = new Uint8Array(2048 * 2048);
  let overlap = 0;
  let outside = 0;
  let worst = 0;
  for (let t = 0; t < mesh.triangleCount; t += 1) {
    const [x, y, w, h] = atlas.rects.subarray(t * 4, t * 4 + 4);
    for (let j = y; j < y + h; j += 1) for (let i = x; i < x + w; i += 1) { overlap += used[j * 2048 + i]; used[j * 2048 + i] = 1; }
    const A = atlas.coords.subarray(t * 6, t * 6 + 6);
    for (let c = 0; c < 3; c += 1) {
      if (A[c * 2] < x + 1 - 1e-3 || A[c * 2] > x + w - 1 + 1e-3 || A[c * 2 + 1] < y + 1 - 1e-3 || A[c * 2 + 1] > y + h - 1 + 1e-3) outside += 1;
    }
    const p = [0, 1, 2].map((c) => new THREE.Vector3().fromArray(mesh.positions, mesh.indices[t * 3 + c] * 3));
    const area = new THREE.Triangle(...p).getArea();
    const chart = Math.abs((A[2] - A[0]) * (A[5] - A[1]) - (A[4] - A[0]) * (A[3] - A[1])) / 2;
    worst = Math.max(worst, Math.abs(chart / (area * atlas.scale ** 2) - 1));
  }
  check(`${name}: no two charts share a texel`, overlap === 0, `${overlap}`);
  check(`${name}: every triangle keeps a one-texel margin in its chart`, outside === 0, `${outside}`);
  check(`${name}: texel area is proportional to surface area (within 1%)`, worst < 0.01, `${worst}`);
  console.log(`INFO  ${name}: ${mesh.triangleCount} triangles, ${atlas.scale.toFixed(1)} texels per unit, fill ${(atlas.fill * 100).toFixed(1)}%`);
}
{
  const mesh = M.buildSurfaceMesh(sheetObj(174)); // 60,552 triangles
  const a = M.buildSurfaceAtlas(mesh, 2048);
  check('60,000 triangles (the import limit) fit at 2048', !!a && mesh.triangleCount > 60000, `${mesh.triangleCount}`);
  console.log(`INFO  60,552 triangles at 2048: ${a.scale.toFixed(1)} texels per unit, fill ${(a.fill * 100).toFixed(1)}%`);
  const dense = M.buildSurfaceMesh(sheetObj(260)); // 135,200 triangles
  check('triangles that cannot all get a chart are refused, not dropped', M.buildSurfaceAtlas(dense, 1024) === null);
  const again = M.buildSurfaceAtlas(mesh, 2048);
  check('charts are deterministic', same(a.rects, again.rects) && same(a.coords, again.coords));
}

console.log('\n[common] proximity (compared with an exhaustive search)');
{
  const mesh = M.buildSurfaceMesh(M.SAMPLE_OBJ_TORUS_KNOT);
  const tri = Array.from({ length: mesh.triangleCount }, (_, t) => new THREE.Triangle(
    ...[0, 1, 2].map((c) => new THREE.Vector3().fromArray(mesh.positions, mesh.indices[t * 3 + c] * 3))));
  const hit = M.createSurfaceHit();
  const q = new THREE.Vector3();
  let worst = 0;
  let rays = 0;
  for (let i = 0; i < 1500; i += 1) {
    const p = new THREE.Vector3(rng() * 3 - 1.5, rng() * 3 - 1.5, rng() * 3 - 1.5);
    let best = Infinity;
    for (const t of tri) best = Math.min(best, t.closestPointToPoint(p, q).distanceTo(p));
    M.nearestOnSurface(mesh, p.x, p.y, p.z, 10, hit);
    worst = Math.max(worst, Math.abs(hit.distance - best), Math.abs(dist([hit.x, hit.y, hit.z], p.toArray()) - best));
    if (M.nearestOnSurface(mesh, p.x, p.y, p.z, best * 0.999, hit)) worst = Infinity;
    const d = new THREE.Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5);
    const ray = new THREE.Ray(p, d.clone().normalize());
    let near = Infinity;
    for (const t of tri) if (ray.intersectTriangle(t.a, t.b, t.c, false, q)) near = Math.min(near, q.distanceTo(p));
    const found = M.raycastSurface(mesh, p.x, p.y, p.z, d.x, d.y, d.z, hit);
    if (found !== Number.isFinite(near) || (found && Math.abs(hit.distance * d.length() - near) > 1e-5)) rays += 1;
  }
  check('nearest point: 1500 random points agree', worst < 1e-6, `${worst}`);
  check('ray hit: 1500 random rays agree', rays === 0, `${rays} differ`);
  const sheet = M.buildSurfaceMesh(SHEET);
  let missed = 0;
  for (let i = 0; i < 500; i += 1) {
    const x = rng() * 0.8 - 0.4;
    const z = rng() * 0.8 - 0.4;
    if (!M.firstSurfaceContact(sheet, x, 500, z, x + 0.1, -500, z, 0.01, hit)) missed += 1;
  }
  check('a fast particle cannot pass an open sheet unnoticed (500 of 500)', missed === 0, `${missed} missed`);
}

console.log('\n[common] placement');
{
  let worst = 0;
  for (const mode of ['grid', 'radial']) {
    const c = config({ gpgpuObjMeshRepeat: 9, gpgpuObjMeshRepeatMode: mode, gpgpuObjMeshRepeatRotation: 25, gpgpuObjMeshRepeatScaleStep: 0.9, gpgpuObjMeshScale: 1.5, gpgpuObjMeshPosX: 30, gpgpuObjMeshPosY: -12, gpgpuObjMeshPosZ: 7, gpgpuObjMeshRotY: 40 });
    const world = c.gpgpuMorphScale * c.gpgpuBounceRadius * 0.48 * 1.5;
    const src = await (async () => {
      const f = join(ROOT, 'scripts', `.u77b-obj-${process.pid}.mjs`);
      await build({ entryPoints: [join(ROOT, 'lib/objMesh.ts')], bundle: true, format: 'esm', outfile: f, logLevel: 'silent' });
      const m = await import(`${pathToFileURL(f).href}?${mode}`);
      unlinkSync(f);
      return m.objMeshRepeatTransforms(9, mode, 25, 0.9);
    })();
    for (let i = 0; i < 9; i += 1) {
      // The scene graph components/ObjMesh.tsx builds.
      const group = new THREE.Group();
      group.position.set(30, -12, 7);
      group.rotation.set(0, (40 * Math.PI) / 180, 0);
      const mesh = new THREE.Object3D();
      mesh.position.set(...src[i].offset.map((v) => v * world));
      mesh.rotation.set(0, (src[i].rotYDeg * Math.PI) / 180, 0);
      mesh.scale.setScalar(world * src[i].scale);
      group.add(mesh);
      group.updateMatrixWorld(true);
      const p = new THREE.Vector3(0.3, -0.5, 0.7);
      const expected = p.clone().applyMatrix4(mesh.matrixWorld).toArray();
      const placement = M.surfacePlacement(c, i);
      worst = Math.max(worst, dist(expected, M.surfaceToWorld(placement, ...p.toArray(), [0, 0, 0])),
        dist(p.toArray(), M.surfaceToLocal(placement, ...expected, [0, 0, 0])));
    }
  }
  check('world positions match the displayed copies (18 transforms)', worst < 1e-9, `${worst}`);
}

console.log('\n[common] line 4: only the selected copy is written');
{
  reset();
  const c0 = config({ gpgpuObjMeshRepeat: 2, gpgpuSurfacePaintCopy: 0 });
  const c1 = { ...c0, gpgpuSurfacePaintCopy: 1 };
  const s0 = M.resolvePaintSurface(c0);
  const s1 = M.resolvePaintSurface(c1);
  const red = M.surfacePaintColor('#ff0000');
  const on0 = [s0.placement.x, s0.placement.y, s0.placement.z];
  const on1 = [s1.placement.x, s1.placement.y, s1.placement.z];
  check('the two copies stand apart', dist(on0, on1) > 10);
  check('a write on the selected copy lands', M.writeSurfacePaint(s0, on0, 4, 0.8, red) > 0);
  check('the other copy stays at 0', covered(s1) === 0);
  check('a position on the other copy writes nothing through the selected one', M.writeSurfacePaint(s0, on1, 4, 0.8, red) === 0);
  const shown = M.getDisplayedSurfacePaint(SHEET);
  check('both copies have their own values', shown.length === 2 && shown[0].canvas !== shown[1].canvas);
}

console.log('\n[common] line 5: above 0 inside, 0 outside');
{
  for (const [name, obj] of [['open sheet', SHEET], ['sphere', M.SAMPLE_OBJ_SPHERE]]) {
    const s = surfaceFor({ gpgpuMorphObjSource: obj, gpgpuObjMeshPosX: 13, gpgpuObjMeshRotY: 30 });
    const hit = M.createSurfaceHit();
    const centres = [];
    const radius = 5;
    for (let i = 0; i < 12; i += 1) {
      M.nearestOnSurface(s.mesh, rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1, 10, hit);
      const w = M.surfaceToWorld(s.placement, hit.x, hit.y, hit.z, [0, 0, 0]);
      centres.push(w);
      M.writeSurfacePaint(s, w, radius, 0.6, [200, 40, 20]);
    }
    const texels = paintedTexels(s).filter((x) => x.inside);
    const d = (x) => Math.min(...centres.map((c) => dist(c, x.world)));
    const out = texels.filter((x) => d(x) > radius + 1e-6);
    const inner = texels.filter((x) => d(x) < radius * 0.8);
    check(`${name}: every texel beyond the radius is exactly 0`, out.length > 0 && out.every((x) => x.coverage === 0 && x.wetness === 0));
    check(`${name}: every texel within 80% of the radius is above 0`, inner.length > 100 && inner.every((x) => x.coverage > 0),
      `${inner.filter((x) => !x.coverage).length} of ${inner.length}`);
    check(`${name}: painted texels carry the colour`, inner.every((x) => x.rgb[0] === 200 && x.rgb[1] === 40 && x.rgb[2] === 20));
    check(`${name}: wetness is laid down too`, inner.filter((x) => d(x) < radius * 0.4).every((x) => x.wetness > 0));
    const strays = new Set(paintedTexels(s).map((x) => x.i));
    let unowned = 0;
    for (let i = 0; i < s.canvas.wetness.length; i += 1) if (s.canvas.color[i * 4 + 3] && !strays.has(i)) unowned += 1;
    check(`${name}: nothing is written outside the charts`, unowned === 0, `${unowned}`);
  }
  // A seam: the same surface point read from both sides of an edge.
  const s = surfaceFor({});
  M.writeSurfacePaint(s, [s.placement.x, s.placement.y, s.placement.z], 9, 0.9, [255, 255, 255]);
  const { mesh, atlas, canvas } = s;
  const sample = (t, bary) => {
    const A = atlas.coords.subarray(t * 6, t * 6 + 6);
    const x = A[0] * bary[0] + A[2] * bary[1] + A[4] * bary[2] - 0.5;
    const y = A[1] * bary[0] + A[3] * bary[1] + A[5] * bary[2] - 0.5;
    let v = 0;
    for (let j = 0; j < 2; j += 1) for (let i = 0; i < 2; i += 1) {
      const fx = x - Math.floor(x);
      const fy = y - Math.floor(y);
      v += canvas.color[((Math.floor(y) + j) * canvas.resolution + Math.floor(x) + i) * 4 + 3] * (i ? fx : 1 - fx) * (j ? fy : 1 - fy);
    }
    return v;
  };
  let worst = 0;
  let compared = 0;
  const edges = new Map();
  for (let t = 0; t < mesh.triangleCount; t += 1) for (let c = 0; c < 3; c += 1) {
    const a = mesh.corner[t * 3 + c];
    const b = mesh.corner[t * 3 + ((c + 1) % 3)];
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const at = (f) => { const w = [0, 0, 0]; w[c] = a < b ? 1 - f : f; w[(c + 1) % 3] = a < b ? f : 1 - f; return w; };
    if (edges.has(key)) {
      const other = edges.get(key);
      for (let f = 0.05; f < 1; f += 0.1) { worst = Math.max(worst, Math.abs(sample(t, at(f)) - sample(other.t, other.at(f)))); compared += 1; }
    } else edges.set(key, { t, at });
  }
  check('no seam: both sides of every shared edge read the same coverage (within 3/255)', worst <= 3 && compared > 500, `worst ${worst.toFixed(2)}`);

  const slab = surfaceFor({ gpgpuMorphObjSource: slabObj(0.01) });
  const top = M.surfaceToWorld(slab.placement, 0, 1, 0, [0, 0, 0]);
  const hit = M.createSurfaceHit();
  M.nearestOnSurface(slab.mesh, 0.01, 1, 0.02, 10, hit);
  const at = M.surfaceToWorld(slab.placement, hit.x, hit.y, hit.z, top);
  M.writeSurfacePaint(slab, at, 6, 1, [255, 0, 0]);
  const texels = paintedTexels(slab).filter((x) => x.inside && x.coverage > 0);
  check('paint does not come through a thin wall', texels.length > 0 && texels.every((x) => x.world[1] > slab.placement.y));
  check('no amount, no radius or no finite position writes nothing',
    M.writeSurfacePaint(slab, at, 6, 0, [1, 1, 1]) === 0 && M.writeSurfacePaint(slab, at, 0, 1, [1, 1, 1]) === 0
    && M.writeSurfacePaint(slab, [NaN, 0, 0], 6, 1, [1, 1, 1]) === 0);

  // Small amounts add up instead of stalling below one 8-bit step.
  const w = surfaceFor({});
  const c = [w.placement.x + 1, w.placement.y, w.placement.z + 1.3];
  for (let i = 0; i < 300; i += 1) M.writeSurfacePaint(w, c, 6, 0.002, [90, 90, 90]);
  const peak = paintedTexels(w).reduce((m, x) => Math.max(m, x.coverage), 0);
  const ideal = 255 * (1 - (1 - 0.002) ** 300);
  check('300 writes of 0.002 reach the expected coverage (within 15%)', Math.abs(peak / ideal - 1) < 0.15, `${peak} vs ${ideal.toFixed(1)}`);
}

console.log('\n[common] line 6: save and restore');
{
  reset();
  const c = config({ gpgpuObjMeshRepeat: 2 });
  const project = () => JSON.parse(JSON.stringify(M.buildProjectData({ config: c, activePresetId: null, presetBlendDuration: 1, sequenceLoopEnabled: true, presets: [], presetSequence: [] })));
  for (const copy of [0, 1]) {
    const s = M.resolvePaintSurface({ ...c, gpgpuSurfacePaintCopy: copy });
    for (let i = 0; i < 40; i += 1) {
      const p = M.surfaceToWorld(s.placement, rng() * 1.2 - 0.6, 0, rng() * 1.2 - 0.6, [0, 0, 0]);
      M.writeSurfacePaint(s, p, 2 + rng() * 5, rng(), [Math.floor(rng() * 256), Math.floor(rng() * 256), Math.floor(rng() * 256)]);
    }
  }
  const before = M.getDisplayedSurfacePaint(SHEET).map((p) => ({ copy: p.copy, color: p.canvas.color.slice(), wetness: p.canvas.wetness.slice() }));
  const saved = project();
  const text = JSON.stringify(saved.surfacePaint);
  console.log(`INFO  two painted copies saved as ${text.length} characters (raw ${2 * 2048 * 2048 * 5} bytes)`);
  reset();
  check('nothing is shown after the store is emptied', M.getDisplayedSurfacePaint(SHEET).length === 0);
  const parsed = M.parseProjectData(saved);
  M.applySurfacePaintProjectBlock(parsed.surfacePaint);
  const equal = () => {
    const after = M.getDisplayedSurfacePaint(SHEET);
    return after.length === 2 && before.every((b) => {
      const a = after.find((x) => x.copy === b.copy);
      return a && same(a.canvas.color, b.color) && same(a.canvas.wetness, b.wetness);
    });
  };
  check('restored colour, coverage and wetness are byte-identical (2 copies)', equal());
  check('saving again gives the same data', JSON.stringify(project().surfacePaint) === text);
  const s = M.resolvePaintSurface(c);
  M.writeSurfacePaint(s, [s.placement.x, s.placement.y, s.placement.z], 3, 1, [1, 2, 3]);
  check('a write after restoring is saved', JSON.stringify(project().surfacePaint) !== text);

  // Painting on after a restore equals painting on without one.
  const more = () => {
    const at = M.resolvePaintSurface(c);
    for (let i = 0; i < 20; i += 1) M.writeSurfacePaint(at, [at.placement.x + i, at.placement.y, at.placement.z], 6, 0.01, [50, 60, 70]);
    return at.canvas.color.slice();
  };
  const uninterrupted = more();
  M.applySurfacePaintProjectBlock(parsed.surfacePaint);
  const w0 = M.resolvePaintSurface(c);
  M.writeSurfacePaint(w0, [w0.placement.x, w0.placement.y, w0.placement.z], 3, 1, [1, 2, 3]);
  const midway = M.parseProjectData(project()).surfacePaint;
  M.applySurfacePaintProjectBlock(midway);
  check('painting on after save and restore equals painting on without it', same(uninterrupted, more()));

  M.applySurfacePaintProjectBlock(parsed.surfacePaint);
  const other = sheetObj(9);
  check('changed mesh: nothing is pasted', M.getDisplayedSurfacePaint(other).length === 0);
  check('changed mesh: it is reported', M.unappliedSurfacePaint(other)['mesh-changed'] === 2);
  check('changed mesh: the saved result is kept in the project', JSON.stringify(project().surfacePaint) === text);
  check('the original mesh gets it back unchanged', equal() && Object.keys(M.unappliedSurfacePaint(SHEET)).length === 0);
  M.getDisplayedSurfacePaint(other);
  check('switching the mesh while painted keeps the result too', M.unappliedSurfacePaint(other)['mesh-changed'] === 2 && equal());

  // The user is told: the panel as it is rendered.
  const panel = (source) => M.renderToStaticMarkup(M.createElement(M.SurfacePaintBlock, { config: { ...c, gpgpuMorphObjSource: source }, updateConfig: () => {} }));
  const notice = (id, count) => ['ja', 'en'].map((l) => M.UI_STRINGS[id][l].replace('{count}', String(count)));
  const says = (html, id, count) => notice(id, count).some((t) => html.includes(t));
  check('changed mesh: the panel says so', says(panel(other), 'global.surfacePaint.unappliedMesh', 2));
  check('matching mesh: the panel shows no such notice', !says(panel(SHEET), 'global.surfacePaint.unappliedMesh', 2) && panel(SHEET).length > 1000);

  const layout = { version: 1, surfaces: saved.surfacePaint.surfaces.map((r) => ({ ...r, layoutVersion: r.layoutVersion + 1 })) };
  M.applySurfacePaintProjectBlock(layout);
  check('another chart rule: not pasted, reported', M.getDisplayedSurfacePaint(SHEET).length === 0 && M.unappliedSurfacePaint(SHEET)['layout-changed'] === 2);
  check('another chart rule: the panel says so', says(panel(SHEET), 'global.surfacePaint.unappliedLayout', 2));
  const r0 = saved.surfacePaint.surfaces[0];
  M.applySurfacePaintProjectBlock({ version: 1, surfaces: [{ ...r0, data: `${r0.data.slice(0, 200)}AAAA${r0.data.slice(204)}` }] });
  check('damaged data: not pasted, reported', M.getDisplayedSurfacePaint(SHEET).length === 0 && M.unappliedSurfacePaint(SHEET)['broken-data'] === 1);
  M.discardUnappliedSurfacePaint(SHEET);
  check('discarding removes it', M.buildSurfacePaintProjectBlock() === undefined);
  check('a malformed block is ignored', M.parseSurfacePaintProjectBlock({ version: 1, surfaces: [{ meshHash: 3 }] }) === undefined
    && M.parseSurfacePaintProjectBlock('x') === undefined);

  M.applySurfacePaintProjectBlock(undefined);
  const imported = M.prepareImportedProjectData(M.parseProjectData(saved), { importMode: 'replace' });
  check('importing a file keeps the file\'s own surfaces', JSON.stringify(imported.project.surfacePaint) === text);

  M.applySurfacePaintProjectBlock(parsed.surfacePaint);
  M.getDisplayedSurfacePaint(SHEET);
  const restore = M.beginSurfacePaintTake();
  const inTake = M.resolvePaintSurface(c);
  M.writeSurfacePaint(inTake, [inTake.placement.x, inTake.placement.y, inTake.placement.z], 8, 1, [9, 9, 9]);
  check('during a deterministic render the project still saves the state before it', JSON.stringify(M.buildSurfacePaintProjectBlock()) === text);
  restore();
  check('after a deterministic render the surface is as before', equal());
}

console.log('\n[common] when a surface is unavailable');
{
  const why = (over) => { reset(); return [M.surfaceUnavailable(config(over)), M.resolvePaintSurface(config(over))]; };
  const is = (over, reason) => { const [a, b] = why(over); return a === reason && b === null; };
  check('mesh display off', is({ gpgpuObjMeshEnabled: false }, 'mesh-hidden'));
  check('no usable mesh', is({ gpgpuMorphObjSource: 'nothing' }, 'no-mesh'));
  check('each display deformation blocks writing', ['wave', 'twist', 'bend'].every((m) => is({ gpgpuObjMeshDeformMode: m }, 'mesh-deformed')));
  check('a copy that does not exist', is({ gpgpuObjMeshRepeat: 2, gpgpuSurfacePaintCopy: 2 }, 'no-copy'));
  check('an open mesh is accepted', why({})[0] === null && why({})[1] !== null);
  reset();
  M.resolvePaintSurface(config({}));
  check('the resolution setting applies to an empty surface', M.resolvePaintSurface(config({ gpgpuSurfacePaintResolution: 1024 })).canvas.resolution === 1024);
  const s = M.resolvePaintSurface(config({}));
  M.writeSurfacePaint(s, [s.placement.x, s.placement.y, s.placement.z], 5, 1, [1, 1, 1]);
  check('existing paint keeps its own resolution', M.resolvePaintSurface(config({ gpgpuSurfacePaintResolution: 4096 })).canvas === s.canvas);
  M.clearSurfacePaint(config({}));
  check('clearing empties the selected copy', M.buildSurfacePaintProjectBlock() === undefined);
}

console.log('\n[common] display material');
{
  const lib = THREE.ShaderLib.standard;
  const shader = { uniforms: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
  M.injectSurfacePaint(shader, { uSurfacePaintColor: { value: 1 }, uSurfacePaintWetness: { value: 2 } });
  check('colour, wetness and the atlas coordinate reach the standard material',
    shader.vertexShader.includes('vSurfacePaintUv = surfacePaintUv;')
    && shader.fragmentShader.includes('diffuseColor.rgb = mix(diffuseColor.rgb, surfacePaint.rgb, surfacePaint.a);')
    && shader.fragmentShader.includes('roughnessFactor *= clamp(1.0 - 0.78 * surfacePaintWet'));
  check('the atlas coordinate is evaluated inside the triangle (centroid) in both stages',
    [shader.vertexShader, shader.fragmentShader].every((x) => x.includes('centroid varying vec2 vSurfacePaintUv;')));
  const objMesh = readFileSync(join(ROOT, 'components/ObjMesh.tsx'), 'utf8');
  check('unpainted copies and the off state do not use it', !objMesh.includes('injectSurfacePaint') && objMesh.includes('if (!paintActive || !source) return null;'));
}
}

// ===========================================================================
if (wants('row3')) {
console.log('\n[row3] line 7: moving particles write where they touch');
{
  const identity = new THREE.Matrix4().elements;
  const settings = { radius: 2, amount: 0.8, color: [10, 200, 30], contact: 0.5, sweep: true };
  const frame = (list) => Float32Array.from(list.flat());
  const s = surfaceFor({});
  const half = s.placement.scale * 0.6;
  const cy = s.placement.y;
  // 200 particles above the sheet: even ones fall through it, odd
  // ones move by the same amount sideways and never touch.
  const start = [];
  for (let i = 0; i < 200; i += 1) start.push([rng() * 2 * half - half, cy + 30, rng() * 2 * half - half, 0]);
  const tracker = new M.ParticlePaintTracker();
  let writes = 0;
  for (let f = 0; f < 60; f += 1) {
    writes += tracker.update(s, frame(start.map(([x, y, z], i) => (i % 2 ? [x + f * 0.05, y, z, f] : [x, y - f * 1.7, z, f]))), identity, settings);
  }
  const falling = start.filter((_, i) => i % 2 === 0).map(([x, , z]) => [x, cy, z]);
  const passing = start.filter((_, i) => i % 2 === 1);
  const texels = paintedTexels(s).filter((x) => x.inside);
  const near = (x, set) => set.reduce((m, c) => Math.min(m, dist(c, x.world)), Infinity);
  check('each of the 100 falling particles writes once per crossing', writes === 100, `${writes}`);
  check('every contact point is painted', falling.every((c) => texels.some((x) => x.coverage > 0 && dist(x.world, c) < 0.2)));
  check('everything away from the contacts is exactly 0', texels.filter((x) => near(x, falling) > 2 + 1e-6).every((x) => x.coverage === 0));
  const only = passing.filter(([x, , z]) => falling.every((c) => dist(c, [x, cy, z]) > 3));
  check('below the particles that never touch, nothing is written', only.length > 0 && only.every(([x, , z]) => texels.every((t) => dist(t.world, [x, cy, z]) > 0.5 || t.coverage === 0)));

  const none = surfaceFor({});
  const t2 = new M.ParticlePaintTracker();
  for (let f = 0; f < 60; f += 1) t2.update(none, frame(start.map(([x, y, z]) => [x + f * 0.05, y, z, f])), identity, settings);
  check('control: the same particles without the fall write nothing at all', covered(none) === 0);

  const run = (paths, over = {}, matrix = identity) => {
    const surface = surfaceFor({});
    const tr = new M.ParticlePaintTracker();
    let n = 0;
    for (const p of paths) n += tr.update(surface, frame([p]), matrix, { ...settings, ...over });
    return { n, surface };
  };
  check('a particle at rest on the surface does not keep adding paint', run(Array.from({ length: 50 }, (_, f) => [3, cy, 3, f])).n === 1);
  const slide = run(Array.from({ length: 41 }, (_, f) => [-10 + f * 0.5, cy + 0.2, 0, f]));
  check('a sliding particle leaves an unbroken track', slide.n >= 38
    && paintedTexels(slide.surface).filter((x) => x.inside && Math.abs(x.world[2]) < 0.3 && x.world[0] > -9 && x.world[0] < 9).every((x) => x.coverage > 0), `${slide.n}`);
  const quick = run([[0, cy + 50, 0, 0], [0, cy - 50, 0, 1]]);
  check('a particle crossing within one frame is caught', quick.n === 1);
  check('a fast slide within one frame is painted along its path', run([[-10, cy + 0.2, 0, 0], [10, cy + 0.2, 0, 1]]).n >= 38);
  check('a respawn across the surface writes nothing (age went back)', run([[0, cy + 50, 0, 5], [0, cy - 50, 0, 0]]).n === 0);
  check('without a continuous path only frame positions count', run([[0, cy + 50, 0, 0], [0, cy - 50, 0, 1]], { sweep: false }).n === 0
    && run([[0, cy + 50, 0, 0], [0, cy, 0, 1]], { sweep: false }).n === 1);
  check('a parked slot becoming active does not draw a path', run([[0, -99999, 0, 0], [0, cy + 50, 0, 1]]).n === 0);
  const shifted = new THREE.Matrix4().makeTranslation(8, 0, 0);
  const moved = run([[0, cy + 5, 0, 0], [0, cy - 5, 0, 1]], {}, shifted.elements);
  const mt = paintedTexels(moved.surface).filter((x) => x.inside && x.coverage > 0);
  check('contacts use the displayed position (parent transform applied)', mt.length > 0 && mt.every((x) => dist(x.world, [8, cy, 0]) <= 2 + 1e-6));

  const base = M.DEFAULT_CONFIG;
  check('path following: allowed at the defaults and while the age runs, not with pointer repainting or an unmarked respawn',
    M.particlePathIsContinuous(base) && M.particlePathIsContinuous({ ...base, gpgpuAgeEnabled: true, gpgpuKillBoundary: true })
    && !M.particlePathIsContinuous({ ...base, gpgpuKillBoundary: true })
    && !M.particlePathIsContinuous({ ...base, gpgpuMouseEnabled: true, gpgpuMouseMode: 'paint' }));
  check('display displacement of the particles pauses writing', !M.particleDisplayIsDisplaced(base) && M.particleDisplayIsDisplaced({ ...base, gpgpuMapDisplaceAmount: 0.2 }));
  const feed = readFileSync(join(ROOT, 'components/surfacePaintParticleFeed.ts'), 'utf8');
  check('the whole pool is read, no subset', feed.includes('gl.readRenderTargetPixels(target, 0, 0, texSize, texSize, this.buffer)'));
}
}

// ===========================================================================
if (wants('row4')) {
console.log('\n[row4] line 8: force and lifetime move the paint');
{
  const base = { gpgpuSurfaceBrushEnabled: true, gpgpuSurfaceBrushCount: 24, gpgpuSurfaceBrushHeight: 12, gpgpuSurfaceBrushSpeed: 10, gpgpuSurfaceBrushSpread: 8, gpgpuSurfaceBrushForceY: -30, gpgpuSurfaceBrushLife: 3, gpgpuSurfacePaintRadius: 1.5 };
  // One stroke for every comparison: camera rays from above, along x.
  const ref = surfaceFor(base);
  const hit = M.createSurfaceHit();
  const points = [];
  for (let i = 0; i <= 20; i += 1) {
    const dir = [0.05, -1, 0.02];
    if (M.raycastSurface(ref.mesh, -0.3 + i * 0.015, 2, 0, ...dir, hit)) {
      points.push(M.strokePointFromHit(ref.mesh, hit.triangle, [hit.x, hit.y, hit.z], dir, i));
    }
  }
  const doc = { v: 1, mesh: ref.mesh.hash, copy: 0, strokes: [points] };
  check('the stroke is made of ray hits on the mesh', points.length === 21);
  const text = M.serializeStrokes(doc);
  check('strokes survive saving', JSON.stringify(M.parseStrokes(text)) === JSON.stringify(doc));
  check('damaged strokes are refused', M.parseStrokes('{"v":1}') === null && M.parseStrokes('zzz') === null
    && M.parseStrokes(text.replace('"strokes":[[0', '"strokes":[["a"')) === null);

  const run = (over = {}) => {
    const c = config({ ...base, ...over });
    reset();
    const surface = M.resolvePaintSurface(c);
    const contacts = M.replayStrokes(surface, M.parseStrokes(text), M.surfaceBrushSettings(c));
    const hits = paintedTexels(surface).filter((x) => x.inside && x.coverage > 0);
    const mean = (k) => hits.reduce((n, x) => n + x.world[k], 0) / hits.length;
    return { surface, contacts, hits, x: mean(0), z: mean(2), n: hits.length };
  };
  const a = run();
  const sent = 21 * 24;
  check('particles emitted by the stroke reach the surface and paint', a.contacts > sent * 0.9 && a.n > 0, `${a.contacts} of ${sent}`);
  check('replaying gives a byte-identical result', same(a.surface.canvas.color, run().surface.canvas.color));
  check('another seed gives another result', !same(a.surface.canvas.color, run({ gpgpuSurfaceBrushSeed: 2 }).surface.canvas.color));

  const push = run({ gpgpuSurfaceBrushForceX: 40 });
  check('force: the painted area moves with it', push.x - a.x > 3 && Math.abs(push.z - a.z) < 2, `dx ${(push.x - a.x).toFixed(2)} dz ${(push.z - a.z).toFixed(2)}`);
  const lift = run({ gpgpuSurfaceBrushForceY: 60 });
  check('force away from the surface: fewer particles arrive', lift.contacts < a.contacts * 0.5, `${lift.contacts} vs ${a.contacts}`);
  const lives = [0.2, 0.55, 0.75, 3].map((life) => run({ gpgpuSurfaceBrushLife: life }));
  console.log(`INFO  lifetime 0.2 / 0.55 / 0.75 / 3 s: contacts ${lives.map((l) => l.contacts).join(' / ')}, painted texels ${lives.map((l) => l.n).join(' / ')}`);
  check('lifetime too short to arrive: exactly nothing is written', lives[0].contacts === 0 && covered(lives[0].surface) === 0);
  check('lifetime: a longer life reaches further and paints more', lives[1].contacts > 0 && lives[1].contacts < lives[2].contacts
    && lives[2].contacts < lives[3].contacts && lives[1].n < lives[2].n && lives[2].n < lives[3].n);
  // Without spread or sideways force every particle comes down on
  // its own stroke point, so the painted area is known.
  const plumb = run({ gpgpuSurfaceBrushSpread: 0 });
  const landing = points.map(([, t, u, v]) => {
    const w = [1 - (u + v) / 10000, u / 10000, v / 10000];
    const at = [0, 1, 2].map((k) => w.reduce((n, f, q) => n + f * plumb.surface.mesh.positions[plumb.surface.mesh.indices[t * 3 + q] * 3 + k], 0));
    return M.surfaceToWorld(plumb.surface.placement, ...at, [0, 0, 0]);
  });
  const away = (x) => landing.reduce((m, p) => Math.min(m, dist(p, x.world)), Infinity);
  const all = paintedTexels(plumb.surface).filter((x) => x.inside);
  const beyond = all.filter((x) => away(x) > 1.5 + 0.05);
  const within = all.filter((x) => away(x) < 0.75);
  check('beyond the stroke and the brush radius every texel is exactly 0', beyond.length > 1000 && beyond.every((x) => x.coverage === 0 && x.wetness === 0),
    `${beyond.filter((x) => x.coverage).length} of ${beyond.length}`);
  check('along the stroke every texel is above 0', within.length > 100 && within.every((x) => x.coverage > 0),
    `${within.filter((x) => !x.coverage).length} of ${within.length}`);

  // Independent check of where one particle lands: no spread, so
  // the ballistic path is known in closed form.
  const one = { ...base, gpgpuSurfaceBrushSpread: 0, gpgpuSurfaceBrushCount: 1, gpgpuSurfaceBrushForceX: 40, gpgpuSurfacePaintContactDistance: 0.05 };
  const c1 = config(one);
  reset();
  const s1 = M.resolvePaintSurface(c1);
  M.replayStrokes(s1, { ...doc, strokes: [[points[0]]] }, M.surfaceBrushSettings(c1));
  const landed = paintedTexels(s1).filter((x) => x.inside).reduce((m, x) => (x.coverage > m.coverage ? x : m));
  const time = (-10 + Math.sqrt(100 + 2 * 30 * 12)) / 30;
  const [, t, bu, bv] = points[0];
  const P = (k) => [0, 1, 2].reduce((n, q) => n + s1.mesh.positions[s1.mesh.indices[t * 3 + q] * 3 + k] * [1 - (bu + bv) / 10000, bu / 10000, bv / 10000][q], 0);
  const origin = M.surfaceToWorld(s1.placement, P(0), P(1), P(2), [0, 0, 0]);
  const expected = origin[0] + 0.5 * 40 * time * time;
  check('a particle lands where the equations of motion put it (within 0.6)', Math.abs(landed.world[0] - expected) < 0.6, `${landed.world[0].toFixed(2)} vs ${expected.toFixed(2)}`);

  // Drawing live and replaying the saved stroke.
  const c = config(base);
  reset();
  let committed = '';
  const stop = M.subscribeSurfaceStroke((v) => { committed = v; });
  M.beginSurfaceStroke(c);
  for (let i = 0; i <= 20; i += 1) {
    M.addSurfaceStrokePoint((step) => [step, ...points[i].slice(1)]);
    M.advanceSurfaceBrush(c, 1 / 60 + 1e-9);
  }
  M.endSurfaceStroke(c);
  for (let i = 0; i < 400; i += 1) M.advanceSurfaceBrush(c, 1 / 60 + 1e-9);
  stop();
  const live = M.resolvePaintSurface(c).canvas.color.slice();
  check('a drawn stroke is handed over for saving', M.parseStrokes(committed)?.strokes.length === 1);
  const saved = { ...c, gpgpuSurfaceBrushStroke: committed };
  reset();
  check('the saved stroke can be replayed', M.replaySurfaceStrokes(saved));
  for (let i = 0; i < 400; i += 1) M.advanceSurfaceBrush(saved, 1 / 60 + 1e-9);
  check('the replay is byte-identical to the live drawing', live.some((v) => v > 0) && same(live, M.resolvePaintSurface(saved).canvas.color));
  check('strokes of another mesh or copy are refused, not replayed elsewhere',
    M.strokeDocumentState({ ...saved, gpgpuMorphObjSource: sheetObj(9) }).refusal === 'other-surface'
    && !M.replaySurfaceStrokes({ ...saved, gpgpuMorphObjSource: sheetObj(9) })
    && M.strokeDocumentState({ ...saved, gpgpuObjMeshRepeat: 2, gpgpuSurfacePaintCopy: 1 }).refusal === 'other-surface');
  check('long strokes are not copied into the AI prompt', !M.buildAiContext({ ...saved, gpgpuSurfaceBrushStroke: 'x'.repeat(5000) }).includes('xxxxx'));
  check('other long strings reach the AI prompt as before', M.buildAiContext({ ...saved, gpgpuPyroShapes: 'y'.repeat(5000) }).includes('y'.repeat(5000)));
}
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURES`} (${total} checks)`);
process.exit(failures === 0 ? 0 : 1);

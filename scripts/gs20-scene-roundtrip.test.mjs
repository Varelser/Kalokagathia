// GS-20-S2 prerequisites: the scene-unit glTF path, the
// Alembic reader, and the USDA path — each format's own
// round trip must return the scene / cache it was given
// (counts exact, positions exact for the binary forms,
// camera values within their storage quantum).
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const dir = mkdtempSync(join(tmpdir(), 'gs20s2-'));
const entry = join(dir, 'entry.ts');
writeFileSync(entry, `
export { buildSceneUsda, parseSceneUsda } from '${ROOT}/lib/sceneUsda';
export { buildSceneGltf, parseSceneGltf } from '${ROOT}/lib/sceneGltf';
export { parseAlembicPoints } from '${ROOT}/lib/stateCacheAlembicImport';
export { encodeAlembic } from '${ROOT}/lib/stateCacheAlembic';
export { assembleStateCache } from '${ROOT}/lib/gpgpuStateCache';
`);
const out = join(dir, 'bundle.mjs');
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: out });
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const exact = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// Octahedron: 6 vertices, 8 triangles.
const positions = new Float32Array([
  1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1,
]);
const indices = new Uint32Array([
  0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4,
  2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5,
]);
const camera = { position: [3.25, 1.5, 4.75], target: [0.25, 0.5, -0.5], fovDegrees: 40 };
const scene = { positions, indices, camera };

// -- USDA ---------------------------------------------------
{
  const text = M.buildSceneUsda(scene);
  ok(text.startsWith('#usda 1.0'), 'USDA output carries the format header');
  const back = M.parseSceneUsda(text);
  ok(exact(back.positions, positions) && exact(back.indices, indices),
    'USDA mesh round trips exactly (decimal text, shortest round-trip form)');
  ok(exact(back.camera.position, camera.position) && exact(back.camera.target, camera.target)
    && !back.targetIsDerived,
  'USDA camera position and target round trip exactly via the target prim');
  ok(Math.abs(back.camera.fovDegrees - 40) < 1e-9, 'USDA fov round trips through focal/aperture');
  // The matrix form (what a Blender export writes) and a
  // missing target prim.
  const matrixForm = `#usda 1.0
(
    defaultPrim = "Scene"
)
def Xform "Scene"
{
    def Mesh "Mesh"
    {
        point3f[] points = [(1.0, 0.0, 0.0), (-1.0, 0.0, 0.0), (0.0, 1.0, 0.0)]
        int[] faceVertexCounts = [3]
        int[] faceVertexIndices = [0, 1, 2]
    }
    def Camera "Camera"
    {
        float focalLength = 35.0
        float verticalAperture = 24.0
        matrix4d xformOp:transform = ((1.0, 0.0, 0.0, 0.0), (0.0, 1.0, 0.0, 0.0), (0.0, 0.0, 1.0, 0.0), (0.0, 0.0, 5.0, 1.0))
    }
}
`;
  const backM = M.parseSceneUsda(matrixForm);
  ok(exact(backM.camera.position, [0, 0, 5]) && backM.targetIsDerived
    && exact(backM.camera.target, [0, 0, 4]),
  'USDA matrix-form camera reads position and derives the target along -Z');
}

// -- scene glTF ----------------------------------------------
{
  const ref = { uri: 'cache/state.bin', sha256: 'ab12cd34', frames: 12, particles: 4096 };
  const glb = await M.buildSceneGltf(scene, ref);
  ok(new Uint8Array(glb)[0] === 0x67 && new Uint8Array(glb)[1] === 0x6c,
    'scene glTF output is a GLB');
  const back = await M.parseSceneGltf(glb);
  ok(exact(back.positions, positions) && exact(back.indices, indices),
    'scene glTF mesh round trips exactly (float32 binary)');
  ok(exact(back.camera.position, camera.position) && exact(back.camera.target, camera.target)
    && !back.targetIsDerived,
  'scene glTF camera position and target round trip exactly');
  ok(Math.abs(back.camera.fovDegrees - 40) / 40 < 1e-6,
    'scene glTF fov round trips within the float32 quantum');
  ok(back.cacheRef !== null && back.cacheRef.uri === ref.uri && back.cacheRef.sha256 === ref.sha256
    && back.cacheRef.frames === 12 && back.cacheRef.particles === 4096,
  'the cache reference rides the scene extras (S2-1 form)');
  const noRef = await M.parseSceneGltf(await M.buildSceneGltf(scene, null));
  ok(noRef.cacheRef === null, 'a scene without a reference reads back with none');
}

// -- Alembic reader -------------------------------------------
{
  const TEX = 4; const COUNT = TEX * TEX;
  const frameInput = (f) => {
    const pos = new Float32Array(COUNT * 4);
    const vel = new Float32Array(COUNT * 4);
    for (let i = 0; i < COUNT; i++) {
      pos.set([i + f * 0.5, -i * 2, i - 3.25, 999], i * 4);
      vel.set([f - 1, 0.25 * i, 2, -7], i * 4);
    }
    return { positions: pos, velocities: vel, attributes: {} };
  };
  const made = M.assembleStateCache({
    fps: 30, texSize: TEX,
    frames: [frameInput(0), frameInput(1), frameInput(2)],
    attributeNames: [],
  });
  ok(made.ok === true, 'the cache fixture assembles');
  const enc = M.encodeAlembic(made.cache);
  ok(enc.ok === true, 'the cache fixture encodes');
  const back = M.parseAlembicPoints(enc.buffer);
  ok(back.objectName === 'particles' && back.frameCount === 3,
    'the reader finds the Points object and its frame count');
  ok(back.counts.every((c) => c === COUNT), 'every frame reads back with the full particle count');
  ok(back.frames.every((fr, f) => exact(fr, made.cache.positions[f])),
    'positions read back byte-exact for every frame');
  ok(Math.abs(back.times[1] - 1 / 30) < 1e-12 && Math.abs(back.times[2] - 2 / 30) < 1e-12,
    'frame times come from the referenced time sampling');

  // A repeated frame exercises the changed-range tail:
  // samples after lastChangedIndex repeat the last stored.
  const madeRep = M.assembleStateCache({
    fps: 30, texSize: TEX,
    frames: [frameInput(0), frameInput(1), frameInput(1)],
    attributeNames: [],
  });
  const backRep = M.parseAlembicPoints(M.encodeAlembic(madeRep.cache).buffer);
  ok(backRep.frameCount === 3 && exact(backRep.frames[2], madeRep.cache.positions[2])
    && exact(backRep.frames[1], madeRep.cache.positions[1]),
  'a repeated tail frame reads back as the last stored sample');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');

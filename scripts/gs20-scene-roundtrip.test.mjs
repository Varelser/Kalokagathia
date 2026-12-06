// GS-20-S2 prerequisites: the scene-unit glTF path, the
// Alembic reader, and the USDA path — each format's own
// round trip must return the scene / cache it was given
// (counts exact, positions exact for the binary forms,
// camera values within their storage quantum).
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Module from 'manifold-3d';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const dir = mkdtempSync(join(tmpdir(), 'gs20s2-'));
const entry = join(dir, 'entry.ts');
writeFileSync(entry, `
export { buildSceneUsda, parseSceneUsda } from '${ROOT}/lib/sceneUsda';
export { buildCsgOperand, runCsgBoolean, manifoldToResultData } from '${ROOT}/lib/csgPrimitive';
export { buildSceneGltf, parseSceneGltf } from '${ROOT}/lib/sceneGltf';
export { parseAlembicPoints } from '${ROOT}/lib/stateCacheAlembicImport';
export { encodeAlembic, encodeAlembicPolyMesh } from '${ROOT}/lib/stateCacheAlembic';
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

// -- USDA: Blender export form -----------------------------
// Blender's USD export nests the scene under an
// axis-conversion wrapper (an Xform with a rotateXYZ op)
// in a Z-up layer, puts the camera's transform on a
// parent Xform, and gives the Camera prim and the target
// prim no transform of their own. The reader must
// compose the ancestor chain and map the layer back to
// the product's Y-up frame (FIX-GS20-USDA-READER).
{
  const U = (Mx) => 2 ** (Math.floor(Math.log2(Mx)) - 23);
  const near = (a, b, tol) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);

  // Synthetic form of the same shape, with a small mesh:
  // the wrapper rotates about X by 90 degrees, the
  // camera Xform carries the translation, the target
  // prim sits under the same wrapper.
  const nestedForm = `#usda 1.0
(
    defaultPrim = "root"
    upAxis = "Z"
)
def Xform "root"
{
    def Xform "Scene"
    {
        float3 xformOp:rotateXYZ = (90, 0, 0)
        double3 xformOp:translate = (0, 0, 0)
        uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:rotateXYZ"]

        def Xform "Camera"
        {
            double3 xformOp:translate = (0, 0, 5)
            uniform token[] xformOpOrder = ["xformOp:translate"]

            def Camera "Camera"
            {
                float focalLength = 35.0
                float verticalAperture = 24.0
            }
        }

        def Mesh "Mesh"
        {
            point3f[] points = [(1.0, 0.0, 0.0), (-1.0, 0.0, 0.0), (0.0, 1.0, 0.0)]
            int[] faceVertexCounts = [3]
            int[] faceVertexIndices = [0, 1, 2]
        }

        def Xform "CameraTarget"
        {
            double3 xformOp:translate = (1, 2, 3)
            uniform token[] xformOpOrder = ["xformOp:translate"]
        }
    }
}
`;
  const backN = M.parseSceneUsda(nestedForm);
  ok(near(backN.camera.position, [0, 0, 5], 1e-9) && !backN.targetIsDerived
    && near(backN.camera.target, [1, 2, 3], 1e-9),
  'USDA nested (Blender-form) camera and target compose ancestors back to the Y-up frame');

  // The fixed test asset: the column-67 Blender export
  // of the fixed scene, byte-pinned by SHA-256.
  const assetBuf = readFileSync(join(HERE, 'gs20-scene-blender-s2.usda'));
  const assetSha = createHash('sha256').update(assetBuf).digest('hex');
  ok(assetSha === '99038a6015370f8e87e93567ef8430c1567eaf1b2066c04451fc43d1e55e4d91',
    'the Blender USDA test asset is the column-67 export (SHA-256)');
  const backB = M.parseSceneUsda(assetBuf.toString('utf8'));
  const lineCamera = 4 * U(260);
  ok(near(backB.camera.position, [0, 0, 260], lineCamera),
    'USDA Blender asset: camera position reads in product coordinates');
  ok(near(backB.camera.target, [0, 0, 0], lineCamera) && !backB.targetIsDerived,
    'USDA Blender asset: the target prim reads in product coordinates (not derived)');
  // The angle the reader derives comes from the file's
  // own apertures: Blender re-fits the vertical aperture
  // (20.25) on its sensor ratio, so the vertical angle
  // is the one that aperture and the focal length imply.
  const expectedFov = (2 * Math.atan(20.25 / (2 * 25.734081)) * 180) / Math.PI;
  ok(Math.abs(backB.camera.fovDegrees - expectedFov) < 1e-6,
    'USDA Blender asset: fov derives from the file focal length and vertical aperture');
  ok(backB.positions.length === 520 * 3 && backB.indices.length === 1036 * 3,
    'USDA Blender asset: mesh counts are the fixed mesh counts');

  // Hausdorff against the fixed mesh, regenerated with
  // the product CSG core exactly as the stage-1/2
  // collations fixed it (SHA-pinned premise).
  const wasm = await Module({ locateFile: () => join(ROOT, 'node_modules', 'manifold-3d', 'manifold.wasm') });
  wasm.setup();
  const opA = { type: 'primitive', spec: { kind: 'cube', size: 60, segments: 0, offset: [0, 0, 0] } };
  const opB = { type: 'primitive', spec: { kind: 'sphere', size: 76, segments: 48, offset: [28, 12, 0] } };
  const fixed = M.manifoldToResultData(M.runCsgBoolean(M.buildCsgOperand(wasm, opA), M.buildCsgOperand(wasm, opB), 'union'));
  const meshSha = createHash('sha256').update(Buffer.concat([
    Buffer.from(fixed.positions.buffer, fixed.positions.byteOffset, fixed.positions.byteLength),
    Buffer.from(fixed.indices.buffer, fixed.indices.byteOffset, fixed.indices.byteLength),
  ])).digest('hex');
  ok(meshSha === 'c6df5f2623a768b4825c70ad22846a29d612d0dd5e20d29bf57e6224dc9fa6d2',
    'the fixed mesh regenerates with its pinned SHA-256');
  const hausdorff = (p, q) => {
    const maxMin = (A, B) => {
      let worst = 0;
      for (let i = 0; i < A.length; i += 3) {
        let best = Infinity;
        for (let j = 0; j < B.length; j += 3) {
          const dx = A[i] - B[j]; const dy = A[i + 1] - B[j + 1]; const dz = A[i + 2] - B[j + 2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < best) best = d2;
        }
        if (best > worst) worst = best;
      }
      return Math.sqrt(worst);
    };
    return Math.max(maxMin(p, q), maxMin(q, p));
  };
  ok(hausdorff(fixed.positions, backB.positions) <= 4 * U(66),
    'USDA Blender asset: mesh symmetric Hausdorff within 4 * U(66)');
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
  'the cache reference rides the mesh node extras (S2-1 content, S2R carrier)');
  const noRef = await M.parseSceneGltf(await M.buildSceneGltf(scene, null));
  ok(noRef.cacheRef === null, 'a scene without a reference reads back with none');

  // The carrier placement is pinned on the raw GLB
  // JSON: the reference must sit on the mesh node's
  // extras, and the scene extras must not carry it
  // (S2R §2 — Blender drops scene extras, column 67).
  const glbJsonOf = (buf) => {
    const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const jsonLen = dv.getUint32(12, true);
    return JSON.parse(new TextDecoder().decode(b.subarray(20, 20 + jsonLen)));
  };
  const glbWithJson = (buf, json) => {
    const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const jsonLen = dv.getUint32(12, true);
    const rest = b.subarray(20 + jsonLen);
    let jsonText = JSON.stringify(json);
    let jsonBytes = new TextEncoder().encode(jsonText);
    while (jsonBytes.length % 4 !== 0) {
      jsonText += ' ';
      jsonBytes = new TextEncoder().encode(jsonText);
    }
    const out = new Uint8Array(12 + 8 + jsonBytes.length + rest.length);
    out.set(b.subarray(0, 12), 0);
    const odv = new DataView(out.buffer);
    odv.setUint32(8, out.length, true);
    odv.setUint32(12, jsonBytes.length, true);
    odv.setUint32(16, 0x4e4f534a, true);
    out.set(jsonBytes, 20);
    out.set(rest, 20 + jsonBytes.length);
    return out;
  };
  const json = glbJsonOf(glb);
  const meshNodeJson = json.nodes.find((n) => n.mesh !== undefined);
  const carried = meshNodeJson?.extras?.kaloStateCacheRef;
  ok(carried?.uri === ref.uri && carried?.sha256 === ref.sha256
    && carried?.frames === 12 && carried?.particles === 4096,
  'the built GLB carries the reference on the mesh node extras (raw JSON)');
  ok(!(json.scenes?.[0]?.extras && 'kaloStateCacheRef' in json.scenes[0].extras),
    'the built GLB scene extras carry no reference');
  // Legacy form: a file whose reference sits only on
  // the scene extras (the pre-S2R writer's form) no
  // longer yields a reference — the carrier moved,
  // it was not widened.
  const legacyJson = JSON.parse(JSON.stringify(json));
  delete legacyJson.nodes.find((n) => n.mesh !== undefined).extras;
  legacyJson.scenes[0].extras = { kaloStateCacheRef: { ...ref } };
  const legacyBack = await M.parseSceneGltf(glbWithJson(glb, legacyJson));
  ok(legacyBack.cacheRef === null,
    'the legacy scene-extras form is no longer read (S2R carrier move)');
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

// -- Alembic PolyMesh form (S2R leg F) -----------------------
// The PolyMesh form carries the same positions as mesh
// vertices with no faces. The reader is unchanged: it
// finds the ".geom" compound's "P" by structure, so a
// PolyMesh file must read back through it exactly. The
// faceless shape itself (empty .faceIndices/.faceCounts)
// is pinned here at the byte level; that Blender reads
// the form as a mesh with 0 polygons is verified with
// the real file on the iMac side (premise record).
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
  ok(made.ok === true, 'the PolyMesh fixture assembles');
  const frames = made.cache.positions;
  const enc = M.encodeAlembicPolyMesh({ frames, fps: 30 });
  ok(enc.ok === true, 'the PolyMesh form encodes');
  const asText = Buffer.from(enc.buffer).toString('latin1');
  ok(asText.includes('AbcGeom_PolyMesh_v1') && asText.includes('.faceIndices')
    && asText.includes('.faceCounts'),
  'the PolyMesh schema and the (empty) face properties are written');
  const back = M.parseAlembicPoints(enc.buffer);
  ok(back.objectName === 'particles' && back.frameCount === 3,
    'the unchanged reader finds the PolyMesh object and its frame count');
  ok(back.counts.every((c) => c === COUNT), 'every PolyMesh frame reads back with the full particle count');
  ok(back.frames.every((fr, f) => exact(fr, frames[f])),
    'PolyMesh positions read back byte-exact for every frame');
  ok(Math.abs(back.times[1] - 1 / 30) < 1e-12 && Math.abs(back.times[2] - 2 / 30) < 1e-12,
    'PolyMesh frame times come from the referenced time sampling');

  // A repeated tail frame dedups the same way as Points.
  const repFrames = [frames[0], frames[1], frames[1]];
  const backRep = M.parseAlembicPoints(M.encodeAlembicPolyMesh({ frames: repFrames, fps: 30 }).buffer);
  ok(backRep.frameCount === 3 && exact(backRep.frames[2], frames[1])
    && exact(backRep.frames[1], frames[1]),
  'a repeated PolyMesh tail frame reads back as the last stored sample');

  // Refusals: what the form cannot represent is refused
  // with a reason, never written out as if valid.
  ok(M.encodeAlembicPolyMesh({ frames: [], fps: 30 }).ok === false,
    'an empty frame list is refused');
  ok(M.encodeAlembicPolyMesh({ frames: [frames[0], new Float32Array(3)], fps: 30 }).ok === false,
    'ragged frames (a changing particle count) are refused');
  ok(M.encodeAlembicPolyMesh({ frames, fps: 0 }).ok === false,
    'a non-positive fps is refused');
  const withNaN = new Float32Array(frames[0]);
  withNaN[0] = NaN;
  ok(M.encodeAlembicPolyMesh({ frames: [withNaN], fps: 30 }).ok === false,
    'non-finite positions are refused');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');

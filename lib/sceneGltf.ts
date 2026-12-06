/**
 * Scene-unit glTF round trip (GS-20 stage 2, leg E
 * prerequisite): a scene — one indexed triangle mesh, one
 * camera, and a reference to a particle state cache —
 * written as one GLB and read back. New module.
 *
 * The reference form is the stage-2 registration's
 * decision S2-1: `{ kaloStateCacheRef: { uri,
 * sha256, frames, particles } }`, and the cache body
 * stays an external file in its own format (never
 * embedded). The carrier is the mesh node's extras,
 * not the scene's: the successor registration S2R
 * (§2) moved it after column 67 measured that
 * Blender's export drops scene extras entirely,
 * while mesh-node extras survive the round trip
 * (premeasurements, record-gs20-s2r-
 * premeasurements-20261206.md §3). The legacy
 * scene-extras form is no longer read. The camera is
 * a real glTF perspective camera on a transformed
 * node; its look-at
 * target is a named empty node (`CameraTarget`), real
 * scene data, so the numeric camera comparison the
 * registration fixes does not depend on extras surviving
 * a Blender round trip. Positions ride verbatim in the
 * product's space, which is glTF space (metres, Y-up) —
 * the same convention as the existing mesh glTF export
 * (lib/csgExport.ts); the D8 transform belongs to the
 * 3MF path and is not applied here.
 */
import { Document, WebIO } from '@gltf-transform/core';
import { lookAtQuaternion, type SceneCameraSpec, type SceneSpec } from './sceneUsda';

export type { SceneCameraSpec, SceneSpec };

/** The particle-cache reference (registration S2-1). */
export interface SceneCacheReference {
  uri: string;
  sha256: string;
  frames: number;
  particles: number;
}

export interface SceneGltfReadResult {
  positions: Float32Array;
  indices: Uint32Array;
  camera: SceneCameraSpec;
  cacheRef: SceneCacheReference | null;
  /** True when no CameraTarget node was present and the
   *  target was reconstructed along the view direction. */
  targetIsDerived: boolean;
}

export const SCENE_GLTF_CACHE_REF_KEY = 'kaloStateCacheRef';
export const SCENE_GLTF_TARGET_NODE_NAME = 'CameraTarget';

export async function buildSceneGltf(
  scene: SceneSpec,
  cacheRef: SceneCacheReference | null,
): Promise<ArrayBuffer> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const posAccessor = doc.createAccessor()
    .setType('VEC3')
    .setArray(new Float32Array(scene.positions))
    .setBuffer(buffer);
  const idxAccessor = doc.createAccessor()
    .setType('SCALAR')
    .setArray(new Uint32Array(scene.indices))
    .setBuffer(buffer);
  const prim = doc.createPrimitive()
    .setAttribute('POSITION', posAccessor)
    .setIndices(idxAccessor);
  const mesh = doc.createMesh('Mesh').addPrimitive(prim);
  const meshNode = doc.createNode('Mesh').setMesh(mesh);

  const q = lookAtQuaternion(scene.camera.position, scene.camera.target);
  const camera = doc.createCamera('Camera')
    .setType('perspective')
    .setYFov((scene.camera.fovDegrees * Math.PI) / 180)
    .setZNear(0.01)
    .setZFar(100);
  const camNode = doc.createNode('Camera')
    .setCamera(camera)
    .setTranslation([...scene.camera.position])
    .setRotation([q[1], q[2], q[3], q[0]]);
  const targetNode = doc.createNode(SCENE_GLTF_TARGET_NODE_NAME)
    .setTranslation([...scene.camera.target]);

  doc.createScene('Scene')
    .addChild(meshNode)
    .addChild(camNode)
    .addChild(targetNode);
  if (cacheRef) {
    meshNode.setExtras({ [SCENE_GLTF_CACHE_REF_KEY]: { ...cacheRef } });
  }
  const bin = await new WebIO().writeBinary(doc);
  return bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength) as ArrayBuffer;
}

/** Forward vector from a glTF (x, y, z, w) quaternion. */
function forwardFromGltfQuaternion(q: readonly number[]): [number, number, number] {
  const [x, y, z, w] = q;
  const vx = 0; const vy = 0; const vz = -1;
  const cx = y * vz - z * vy;
  const cy = z * vx - x * vz;
  const cz = x * vy - y * vx;
  const dx = cx + w * vx;
  const dy = cy + w * vy;
  const dz = cz + w * vz;
  return [
    vx + 2 * (y * dz - z * dy),
    vy + 2 * (z * dx - x * dz),
    vz + 2 * (x * dy - y * dx),
  ];
}

export async function parseSceneGltf(
  input: ArrayBuffer | Uint8Array,
): Promise<SceneGltfReadResult> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const doc = await new WebIO().readBinary(bytes);
  const root = doc.getRoot();
  const gltfScene = root.listScenes()[0];
  if (!gltfScene) throw new Error('glTF: no scene');

  let positions: Float32Array | null = null;
  let indices: Uint32Array | null = null;
  let cacheRef: SceneCacheReference | null = null;
  let camera: SceneCameraSpec | null = null;
  let position: [number, number, number] | null = null;
  let rotation: [number, number, number, number] | null = null;
  let target: [number, number, number] | null = null;

  for (const node of gltfScene.listChildren()) {
    const mesh = node.getMesh();
    if (mesh) {
      const prim = mesh.listPrimitives()[0];
      const posAcc = prim?.getAttribute('POSITION');
      const idxAcc = prim?.getIndices();
      if (posAcc) positions = new Float32Array(posAcc.getArray() as Float32Array);
      if (idxAcc) indices = new Uint32Array(idxAcc.getArray() as ArrayLike<number>);
      const nodeExtras = (node.getExtras() ?? {}) as Record<string, unknown>;
      const refRaw = nodeExtras[SCENE_GLTF_CACHE_REF_KEY] as SceneCacheReference | undefined;
      if (refRaw && typeof refRaw.uri === 'string' && typeof refRaw.sha256 === 'string') {
        cacheRef = {
          uri: refRaw.uri,
          sha256: refRaw.sha256,
          frames: Number(refRaw.frames),
          particles: Number(refRaw.particles),
        };
      }
    }
    const cam = node.getCamera();
    if (cam) {
      const t = node.getTranslation();
      position = [t[0], t[1], t[2]];
      const r = node.getRotation();
      rotation = [r[0], r[1], r[2], r[3]];
      const yfov = cam.getYFov();
      camera = {
        position: [...position] as [number, number, number],
        target: [0, 0, 0],
        fovDegrees: (yfov * 180) / Math.PI,
      };
    }
    if (node.getName() === SCENE_GLTF_TARGET_NODE_NAME) {
      const t = node.getTranslation();
      target = [t[0], t[1], t[2]];
    }
  }
  if (!positions || !indices) throw new Error('glTF: the scene has no indexed mesh');
  if (!camera || !position) throw new Error('glTF: the scene has no camera');

  let targetIsDerived = false;
  if (target) {
    camera.target = target;
  } else {
    const f = rotation ? forwardFromGltfQuaternion(rotation) : ([0, 0, -1] as [number, number, number]);
    const fl = Math.hypot(f[0], f[1], f[2]) || 1;
    camera.target = [
      position[0] + f[0] / fl,
      position[1] + f[1] / fl,
      position[2] + f[2] / fl,
    ];
    targetIsDerived = true;
  }

  return { positions, indices, camera, cacheRef, targetIsDerived };
}

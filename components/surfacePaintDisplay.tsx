import React from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import type { ParticleConfig } from '../types';
import type { buildObjDeformOnBeforeCompile } from '../lib/objMeshDeform';
import { STANDARD_FIXED_PBR } from '../lib/materialGrammar';
import { injectSurfacePaint } from '../lib/surfacePaintMaterial';
import { strokePointFromHit } from '../lib/surfaceBrush';
import { surfaceToLocal, type SurfaceCanvas, type Vec3 } from '../lib/surfacePaint';
import { buildSurfaceRenderArrays, createSurfaceHit, raycastSurface } from '../lib/surfacePaintMesh';
import {
  addSurfaceStrokePoint,
  advanceSurfaceBrush,
  beginSurfaceStroke,
  cancelSurfaceStrokes,
  endSurfaceStroke,
  getBrushStrokesInFlight,
  resolvePaintSurface,
  type DisplayedPaint,
} from '../lib/surfacePaintStore';

type DeformHook = ReturnType<typeof buildObjDeformOnBeforeCompile>;

class CanvasTextures {
  readonly color: THREE.DataTexture;

  readonly wetness: THREE.DataTexture;

  private uploaded = false;

  constructor(private readonly canvas: SurfaceCanvas) {
    const n = canvas.resolution;
    this.color = new THREE.DataTexture(canvas.color, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.wetness = new THREE.DataTexture(canvas.wetness, n, n, THREE.RedFormat, THREE.UnsignedByteType);
    this.wetness.unpackAlignment = 1;
    this.color.onUpdate = () => {
      this.uploaded = true;
    };
    for (const t of [this.color, this.wetness]) {
      t.minFilter = THREE.NearestFilter;
      t.magFilter = THREE.NearestFilter;
      t.generateMipmaps = false;
      t.needsUpdate = true;
    }
    this.markClean();
  }

  private markClean(): void {
    this.canvas.dirtyMin = this.canvas.resolution;
    this.canvas.dirtyMax = -1;
  }

  /** Uploads what was painted since the last call. */
  sync(): void {
    const { dirtyMin, dirtyMax, resolution } = this.canvas;
    if (dirtyMax < dirtyMin) return;
    const row = resolution * 4;
    // The first upload has to carry the whole image.
    if (this.uploaded && dirtyMax - dirtyMin < resolution / 4) {
      for (let y = dirtyMin; y <= dirtyMax; y += 1) this.color.addUpdateRange(y * row, row);
    } else {
      this.color.clearUpdateRanges();
    }
    this.color.needsUpdate = true;
    this.wetness.needsUpdate = true;
    this.markClean();
  }

  dispose(): void {
    this.color.dispose();
    this.wetness.dispose();
  }
}

/** One display copy that carries paint: the same mesh, transform
 *  and material parameters as its unpainted neighbours. */
export const SurfacePaintedCopy: React.FC<{
  paint: DisplayedPaint;
  display: ParticleConfig['gpgpuObjMeshDisplay'];
  color: THREE.Color;
  opacity: number;
  deformMode: string;
  deformHook: DeformHook;
  position: [number, number, number];
  rotationY: number;
  scale: number;
}> = ({ paint, display, color, opacity, deformMode, deformHook, position, rotationY, scale }) => {
  const { mesh, atlas, canvas } = paint;
  const geometry = React.useMemo(() => {
    const arrays = buildSurfaceRenderArrays(mesh, atlas);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(arrays.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(arrays.normals, 3));
    geo.setAttribute('surfacePaintUv', new THREE.BufferAttribute(arrays.atlasUv, 2));
    return geo;
  }, [mesh, atlas]);
  React.useEffect(() => () => geometry.dispose(), [geometry]);
  const textures = React.useMemo(() => new CanvasTextures(canvas), [canvas]);
  React.useEffect(() => () => textures.dispose(), [textures]);
  useFrame(() => textures.sync());

  const hook = React.useMemo(() => {
    const uniforms = {
      uSurfacePaintColor: { value: textures.color },
      uSurfacePaintWetness: { value: textures.wetness },
    };
    return (shader: THREE.WebGLProgramParametersWithUniforms) => {
      deformHook?.(shader as unknown as Parameters<NonNullable<DeformHook>>[0]);
      injectSurfacePaint(shader, uniforms);
    };
  }, [textures, deformHook]);

  const shared = {
    key: `${display}-${deformMode}-${textures.color.uuid}`,
    color,
    onBeforeCompile: hook,
    customProgramCacheKey: () => `surfacepaint-${display}-${deformMode}`,
    transparent: opacity < 0.999,
    opacity,
    side: THREE.DoubleSide,
  };
  const { key, ...material } = shared;
  return (
    <mesh geometry={geometry} position={position} rotation={[0, rotationY, 0]} scale={scale}>
      {display === 'solid' ? (
        <meshStandardMaterial
          key={key}
          {...material}
          roughness={STANDARD_FIXED_PBR.obj.roughness}
          metalness={STANDARD_FIXED_PBR.obj.metalness}
          envMapIntensity={STANDARD_FIXED_PBR.obj.envMapIntensity}
        />
      ) : (
        <meshBasicMaterial key={key} {...material} wireframe />
      )}
    </mesh>
  );
};

/** Distance between two stroke samples on screen, in CSS pixels. */
const STROKE_SPACING = 6;

/**
 * Pointer strokes and the brush particles (row 4). A press that
 * hits the selected copy draws and is not passed on to the camera
 * controls; a press beside it moves the camera as usual.
 */
export const SurfaceBrushLayer: React.FC<{ config: ParticleConfig }> = ({ config }) => {
  const gl = useThree((state) => state.gl);
  const camera = useThree((state) => state.camera);
  const configRef = React.useRef(config);
  configRef.current = config;

  React.useEffect(() => {
    const element = gl.domElement;
    const hit = createSurfaceHit();
    const near = new THREE.Vector3();
    const far = new THREE.Vector3();
    const from: Vec3 = [0, 0, 0];
    const to: Vec3 = [0, 0, 0];
    let pointer: number | null = null;
    let lastX = 0;
    let lastY = 0;

    const sample = (clientX: number, clientY: number, record: boolean): boolean => {
      const surface = resolvePaintSurface(configRef.current);
      if (!surface) return false;
      const rect = element.getBoundingClientRect();
      const x = ((clientX - rect.left) / rect.width) * 2 - 1;
      const y = 1 - ((clientY - rect.top) / rect.height) * 2;
      camera.updateMatrixWorld();
      near.set(x, y, -1).unproject(camera);
      far.set(x, y, 1).unproject(camera);
      surfaceToLocal(surface.placement, near.x, near.y, near.z, from);
      surfaceToLocal(surface.placement, far.x, far.y, far.z, to);
      const dir: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
      if (!raycastSurface(surface.mesh, from[0], from[1], from[2], dir[0], dir[1], dir[2], hit)) return false;
      if (record) {
        addSurfaceStrokePoint((step) => strokePointFromHit(surface.mesh, hit.triangle, [hit.x, hit.y, hit.z], dir, step));
      }
      return true;
    };

    const down = (e: PointerEvent) => {
      if (pointer !== null || e.button !== 0 || !sample(e.clientX, e.clientY, false)) return;
      if (!beginSurfaceStroke(configRef.current)) return;
      e.stopImmediatePropagation();
      pointer = e.pointerId;
      element.setPointerCapture(e.pointerId);
      lastX = e.clientX;
      lastY = e.clientY;
      sample(e.clientX, e.clientY, true);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      const steps = Math.floor(Math.hypot(dx, dy) / STROKE_SPACING);
      for (let i = 1; i <= steps; i += 1) sample(lastX + (dx * i) / steps, lastY + (dy * i) / steps, true);
      if (steps > 0) {
        lastX = e.clientX;
        lastY = e.clientY;
      }
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      pointer = null;
      endSurfaceStroke(configRef.current);
    };
    element.addEventListener('pointerdown', down, { capture: true });
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', up);
    element.addEventListener('pointercancel', up);
    return () => {
      element.removeEventListener('pointerdown', down, { capture: true });
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerup', up);
      element.removeEventListener('pointercancel', up);
      if (pointer !== null) endSurfaceStroke(configRef.current);
      cancelSurfaceStrokes();
    };
  }, [gl, camera]);

  const geometry = React.useMemo(() => new THREE.BufferGeometry(), []);
  React.useEffect(() => () => geometry.dispose(), [geometry]);
  const points = React.useRef<THREE.Points>(null);
  useFrame((_, delta) => {
    advanceSurfaceBrush(configRef.current, delta);
    const strokes = getBrushStrokesInFlight();
    const count = strokes.reduce((n, s) => n + s.alive, 0);
    if (points.current) points.current.visible = count > 0;
    if (count === 0) return;
    let attribute = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!attribute || attribute.count < count) {
      // A grown attribute needs a new GPU buffer.
      geometry.dispose();
      attribute = new THREE.BufferAttribute(new Float32Array(Math.max(1024, count * 2) * 3), 3);
      attribute.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('position', attribute);
    }
    let o = 0;
    for (const { alive, state } of strokes) {
      for (let i = 0; i < alive; i += 1, o += 1) attribute.setXYZ(o, state[i * 6], state[i * 6 + 1], state[i * 6 + 2]);
    }
    attribute.needsUpdate = true;
    geometry.setDrawRange(0, count);
  });

  return (
    <points ref={points} geometry={geometry} frustumCulled={false} visible={false}>
      <pointsMaterial color={config.gpgpuSurfacePaintColor} size={2} sizeAttenuation={false} />
    </points>
  );
};

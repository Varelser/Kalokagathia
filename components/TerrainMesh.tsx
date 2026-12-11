import React from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import type { ParticleConfig } from '../types';
import {
  TERRAIN_MESH_EXTENT,
  buildTerrainMeshGeometryData,
  getTerrainMeshProceduralCanvas,
  tunnelScrollOffset,
} from '../lib/terrainMesh';
import { buildShadowScene, occlusionAtPoint } from '../lib/shadowOcclusion';
import {
  getLightShadowSource,
  injectTerrainShadowFragment,
  injectTerrainShadowVertex,
} from '../lib/lightShadowMap';
import { STANDARD_FIXED_PBR } from '../lib/materialGrammar';
import { useDebouncedValue, TERRAIN_EROSION_DEBOUNCE_MS } from '../lib/useDebouncedValue';
import {
  buildTerrainDynamicPaintRoughnessBytes,
  getTerrainDynamicPaintField,
  sampleTerrainDynamicPaintVisual,
  terrainDynamicPaintOptionsFromConfig,
} from '../lib/terrainDynamicPaint';

// Terrain Mesh (Phase P, Mir-style): a polygon counterpart to the
// Phase L point terrain. A 128x128 grid is displaced by the shared
// seeded height field (lib/terrainMesh.ts, same field-seed mixing
// as the morph bake, so mesh and point terrain are one landscape),
// given vertex normals by computeVertexNormals, and shaded with a
// MeshStandardMaterial under lights that mount with the system.
// Display switches between the shaded mesh, a wireframe overlay
// form, and a points form over the SAME geometry; the surface can
// carry a procedural monochrome texture or the Horizon background
// image as its map; tunnel mode wraps the field into a cylinder
// interior (see lib/terrainMesh.ts for the seamless tiling).
//
// The system mounts ONLY when gpgpuTerrainMeshEnabled is set: with
// the default off, this component returns null, no lights exist,
// and the render is bit-identical to the pre-Phase-P scene. The
// geometry is a pure function of the config, so deterministic
// renders reproduce it exactly.
//
// Phase V additions: the 'image' texture kind resolves its source
// from the dedicated gpgpuTerrainTextureImage first and falls back
// to the Horizon background image (the legacy source) when empty;
// repeat / offset apply the standard UV transform to whichever map
// is active (identity at the defaults). Tunnel cruise
// (gpgpuTunnelSpeed) scrolls the terrain phase toward the viewer
// through a second, period-shifted copy of the same geometry — the
// camera itself never moves (Phase G pins it during exports), and
// the offset is a pure function of accumulated scene time
// (lib/terrainMesh.ts tunnelScrollOffset), so a deterministic
// render reproduces the travel frame-for-frame and speed 0 renders
// exactly the legacy single static mesh.

export const TerrainMesh: React.FC<{ config: ParticleConfig; isPlaying?: boolean }> = ({ config, isPlaying = true }) => {
  const enabled = config.gpgpuTerrainMeshEnabled;
  const display = config.gpgpuTerrainMeshDisplay;
  const tunnel = config.gpgpuTerrainMeshTunnel;
  const textureKind = config.gpgpuTerrainMeshTexture;
  const meshScale = config.gpgpuTerrainMeshScale;
  const opacity = config.gpgpuTerrainMeshOpacity;
  const brightness = config.gpgpuTerrainMeshBrightness;
  const amp = config.gpgpuMorphTerrainAmplitude;
  const freq = config.gpgpuMorphTerrainFrequency;
  const octaves = config.gpgpuMorphTerrainOctaves;
  const terrainSeed = config.gpgpuMorphTerrainSeed;
  // Terrain recipes (Phase AI): the visible mesh follows the
  // same recipe as the bake / collider, so what you see is what
  // particles collide with.
  const terrainKind = config.gpgpuMorphTerrainKind;
  const terrainTerraceSteps = config.gpgpuMorphTerrainTerraceSteps;
  // Terrain erosion (Phase AP): the visible mesh follows the
  // carved field like every other consumer; stripped in tunnel
  // mode (plane mode only, the collider precedent).
  const erosionWater = config.gpgpuMorphTerrainErosionWater;
  const erosionDroplets = config.gpgpuMorphTerrainErosionDroplets;
  const erosionDeposit = config.gpgpuMorphTerrainErosionDeposit;
  const erosionThermal = config.gpgpuMorphTerrainErosionThermal;
  const erosionTalus = config.gpgpuMorphTerrainErosionTalus;
  const erosionThermalPasses = config.gpgpuMorphTerrainErosionThermalPasses;
  const erosionSeed = config.gpgpuMorphTerrainErosionSeed;
  // Erosion mask (Phase 20 stage 3).
  const erosionMaskMode = config.gpgpuMorphTerrainErosionMaskMode;
  const erosionMaskStrength = config.gpgpuMorphTerrainErosionMaskStrength;
  const erosionMaskInvert = config.gpgpuMorphTerrainErosionMaskInvert;
  const erosionMaskLow = config.gpgpuMorphTerrainErosionMaskLow;
  const erosionMaskHigh = config.gpgpuMorphTerrainErosionMaskHigh;
  // Debounce (Phase 20 stage 3): the geometry rebake runs the
  // erosion sim synchronously, so ONLY the erosion parameters
  // settle for a quiet period before the mesh follows a slider
  // drag. Every other input keeps its immediate path.
  const erosionSettled = useDebouncedValue(
    {
      water: erosionWater, droplets: erosionDroplets, deposit: erosionDeposit,
      thermal: erosionThermal, talus: erosionTalus, thermalPasses: erosionThermalPasses, seed: erosionSeed,
      mask: {
        mode: erosionMaskMode, strength: erosionMaskStrength, invert: erosionMaskInvert,
        low: erosionMaskLow, high: erosionMaskHigh,
        imageGrid: config.gpgpuMorphTerrainErosionMaskImageGrid,
        drawnGrid: config.gpgpuMorphTerrainErosionMaskDrawnGrid,
      },
    },
    TERRAIN_EROSION_DEBOUNCE_MS,
    (e) => JSON.stringify(e),
  );
  const seed = config.gpgpuSeed;
  const morphScale = config.gpgpuMorphScale;
  const bounceRadius = config.gpgpuBounceRadius;
  // Dedicated terrain texture image (Phase V) wins when set; the
  // Horizon background image remains the source otherwise, exactly
  // as before Phase V.
  const imageSource = config.gpgpuTerrainTextureImage || config.backgroundImageSource;
  const texRepeat = config.gpgpuTerrainTextureRepeat;
  const texOffsetX = config.gpgpuTerrainTextureOffsetX;
  const texOffsetY = config.gpgpuTerrainTextureOffsetY;
  const tunnelSpeed = config.gpgpuTunnelSpeed;
  // Occlusion-map shadow (Phase Z): per-vertex colours from the
  // same pure occlusion function the bake uses, evaluated at the
  // vertex positions. Tunnel mode is covered since Round 83/84
  // gap 7: occlusionAtPoint switches its terrain term to the
  // radial tunnel horizon test when the scene is a tunnel, so
  // the wrapped mesh receives terrain occlusion too. With the
  // shadow off no colour attribute exists and the materials
  // render exactly as before.
  const shadowActive = config.gpgpuShadowEnabled && config.gpgpuShadowStrength > 0;

  // Terrain Dynamic Paint (Batch 3 Unit 1): bake-time CPU deterministic
  // 2-field (Color + Wetness) surface canvas over the 129x129 terrain UV grid.
  // Visual-only on TerrainMesh; disabled (default) resolves to null so the
  // mesh geometry, vertex attributes and materials stay bit-identical.
  const paintField = React.useMemo(() => {
    if (!enabled || !config.gpgpuTerrainPaintEnabled) return null;
    return getTerrainDynamicPaintField(terrainDynamicPaintOptionsFromConfig(config, tunnel));
  }, [
    enabled,
    tunnel,
    config.gpgpuTerrainPaintEnabled,
    config.gpgpuTerrainPaintInput,
    config.gpgpuTerrainPaintCanvasGrid,
    config.gpgpuMorphTerrainErosionMaskDrawnGrid,
    config.gpgpuTerrainPaintColor,
    config.gpgpuTerrainPaintSteps,
    config.gpgpuTerrainPaintSpread,
    config.gpgpuTerrainPaintDry,
    config.gpgpuTerrainPaintColorDry,
  ]);
  const paintActive = paintField !== null;

  const paintRoughnessTexture = React.useMemo(() => {
    if (!paintField) return null;
    const bytes = buildTerrainDynamicPaintRoughnessBytes(paintField);
    const tex = new THREE.DataTexture(bytes, paintField.size, paintField.size, THREE.RGBAFormat);
    tex.flipY = false;
    tex.wrapS = tunnel ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }, [paintField, tunnel]);
  React.useEffect(() => {
    return () => {
      paintRoughnessTexture?.dispose();
    };
  }, [paintRoughnessTexture]);

  // True shadow map (Phase 22 stage 4, wiring stage 1): this
  // mesh is the stage-1 receiver. While gpgpuShadowMapStrength
  // is positive the shaded material carries the injected
  // shadow chunk (onBeforeCompile, keyed remount); at 0 the
  // material is the stock program untouched. Note the Phase Z
  // vertex colours above multiply the diffuse colour while the
  // shadow map multiplies the outgoing light, so with both on
  // the two compose multiplicatively on this receiver (the
  // 1-(1-a)(1-b) union form applies to shader-factor
  // receivers — the stage-2 GPGPU points).
  const shadowMapActive = config.gpgpuShadowMapStrength > 0;
  const smapUniforms = React.useMemo(() => ({
    uShadowMapTex: { value: null as THREE.Texture | null },
    uLightViewProj: { value: new THREE.Matrix4() },
    uShadowMapBias: { value: 0.001 },
    uShadowMapSoftness: { value: 1 },
    uShadowMapReady: { value: 0 },
    uShadowMapStrength: { value: 0 },
  }), []);
  useFrame(() => {
    if (!shadowMapActive) return;
    const src = getLightShadowSource();
    if (src) {
      smapUniforms.uShadowMapTex.value = src.texture;
      smapUniforms.uLightViewProj.value.copy(src.viewProj);
      smapUniforms.uShadowMapBias.value = config.gpgpuShadowMapBias;
      smapUniforms.uShadowMapSoftness.value = config.gpgpuShadowMapSoftness;
      smapUniforms.uShadowMapStrength.value = Math.min(1, Math.max(0, config.gpgpuShadowMapStrength));
      smapUniforms.uShadowMapReady.value = 1;
    } else {
      smapUniforms.uShadowMapReady.value = 0;
    }
  });

  const worldScale = morphScale * bounceRadius * 0.48 * meshScale;
  const geometry = React.useMemo(() => {
    if (!enabled) return null;
    const data = buildTerrainMeshGeometryData({
      terrain: {
        amplitude: amp, frequency: freq, octaves, seed: terrainSeed, kind: terrainKind, terraceSteps: terrainTerraceSteps,
        // Tunnel wrap (Phase 30): the settled erosion now runs
        // in tunnel mode too — the sim wraps in x and the mesh
        // samples the eroded field through the tiled sampler.
        erosion: erosionSettled ? { ...erosionSettled, wrapX: tunnel } : undefined,
      },
      seed,
      worldScale,
      tunnel,
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
    if (shadowActive || paintActive) {
      const scene = shadowActive ? buildShadowScene(config) : null;
      const colors = new Float32Array(data.vertexCount * 3);
      for (let i = 0; i < data.vertexCount; i++) {
        let f = 1;
        if (scene) {
          const occ = occlusionAtPoint(
            data.positions[i * 3], data.positions[i * 3 + 1], data.positions[i * 3 + 2], scene,
          );
          f = 1 - config.gpgpuShadowStrength * occ;
        }
        if (paintField) {
          const sample = sampleTerrainDynamicPaintVisual(
            paintField,
            data.uvs[i * 2],
            data.uvs[i * 2 + 1],
          );
          colors[i * 3] = f * sample.r;
          colors[i * 3 + 1] = f * sample.g;
          colors[i * 3 + 2] = f * sample.b;
        } else {
          colors[i * 3] = f;
          colors[i * 3 + 1] = f;
          colors[i * 3 + 2] = f;
        }
      }
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }
    geo.computeVertexNormals();
    return geo;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, amp, freq, octaves, terrainSeed, terrainKind, terrainTerraceSteps, erosionSettled, seed, morphScale, bounceRadius, meshScale, tunnel, shadowActive, paintActive, paintField, config.gpgpuShadowStrength, config.gpgpuShadowSoftness, config.gpgpuShadowSourceTerrain, config.gpgpuShadowSourceObj, config.gpgpuLightPosX, config.gpgpuLightPosY, config.gpgpuLightPosZ, config.gpgpuLight2Enabled, config.gpgpuLight2PosX, config.gpgpuLight2PosY, config.gpgpuLight2PosZ, config.gpgpuLight3Enabled, config.gpgpuLight3PosX, config.gpgpuLight3PosY, config.gpgpuLight3PosZ, config.gpgpuLight4Enabled, config.gpgpuLight4PosX, config.gpgpuLight4PosY, config.gpgpuLight4PosZ, config.gpgpuObjMeshEnabled, config.gpgpuObjMeshScale, config.gpgpuObjMeshRepeat, config.gpgpuObjMeshPosX, config.gpgpuObjMeshPosY, config.gpgpuObjMeshPosZ, config.gpgpuMorphObjSource]);

  React.useEffect(() => {
    return () => {
      geometry?.dispose();
    };
  }, [geometry]);

  // Surface map: procedural canvases are synchronous; the 'image'
  // kind decodes the Horizon background image source (data URL)
  // asynchronously and swaps in when ready (plain shading until
  // then — the UI states the source is shared with the background).
  const [imageTexture, setImageTexture] = React.useState<THREE.Texture | null>(null);
  React.useEffect(() => {
    if (!enabled || textureKind !== 'image' || !imageSource) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 画像種別でなくなった時点でテクスチャを即座に外すための意図的なリセット（保持すると前の画像が残ってしまう）
      setImageTexture(null);
      return undefined;
    }
    let cancelled = false;
    const loader = new THREE.TextureLoader();
    loader.load(imageSource, (tex) => {
      if (cancelled) {
        tex.dispose();
        return;
      }
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      setImageTexture(tex);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, textureKind, imageSource]);
  React.useEffect(() => {
    return () => {
      imageTexture?.dispose();
    };
  }, [imageTexture]);

  const proceduralTexture = React.useMemo(() => {
    if (!enabled || (textureKind !== 'gradient' && textureKind !== 'grid')) return null;
    const tex = new THREE.CanvasTexture(getTerrainMeshProceduralCanvas(textureKind));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }, [enabled, textureKind]);
  React.useEffect(() => {
    return () => {
      proceduralTexture?.dispose();
    };
  }, [proceduralTexture]);

  // UV transform (Phase V): repeat / offset apply to whichever map
  // is active (uv' = uv * repeat + offset — lib/terrainMesh.ts
  // terrainTextureUvTransform documents the formula; three.js
  // derives the shader transform from these fields every frame).
  // The defaults (1 / 0 / 0) are the identity transform.
  React.useEffect(() => {
    for (const tex of [imageTexture, proceduralTexture]) {
      if (!tex) continue;
      tex.repeat.set(texRepeat, texRepeat);
      tex.offset.set(texOffsetX, texOffsetY);
    }
  }, [imageTexture, proceduralTexture, texRepeat, texOffsetX, texOffsetY]);

  // Tunnel cruise (Phase V): accumulate scene time while playing
  // (delta clamped like the GPGPU sim's raw step) and fold it into
  // a scroll offset over one tunnel length. AppScene keys this
  // component by scene generation, so a deterministic render job
  // remounts it and the travel restarts from phase 0 — the offset
  // at stepped frame i is a pure function of (i, fps, speed).
  const tunnelLength = TERRAIN_MESH_EXTENT * 2 * worldScale;
  const scrolling = enabled && tunnel && tunnelSpeed !== 0;
  const scrollGroupRef = React.useRef<THREE.Group>(null);
  const scrollTimeRef = React.useRef(0);
  useFrame((_, delta) => {
    if (!scrolling || !isPlaying) return;
    scrollTimeRef.current += Math.min(delta, 0.05);
    const dz = tunnelScrollOffset(scrollTimeRef.current, tunnelSpeed, tunnelLength);
    if (scrollGroupRef.current) scrollGroupRef.current.position.z = dz;
  });

  if (!enabled || !geometry) return null;

  const map = textureKind === 'image' ? imageTexture : proceduralTexture;
  const grey = Math.max(0.05, Math.min(1.6, 0.84 * brightness));
  const color = new THREE.Color(grey, grey, grey * 1.03);
  const transparent = opacity < 0.999;

  const vertexColorsActive = shadowActive || paintActive;

  const formElement = (key: string, zOffset: number) => {
    if (display === 'shaded') {
      return (
        <mesh key={key} geometry={geometry} position={[0, 0, zOffset]}>
          <meshStandardMaterial
            // Keyed on map presence: the 'image' map arrives
            // asynchronously, and a material first rendered without
            // a map never recompiles with USE_MAP when the texture
            // lands — the remount on presence flip is what makes
            // the image texture visible at all (found in the
            // Phase V gate; the no-map form is byte-identical).
            // The '-smap' suffix likewise remounts the material
            // when the shadow map toggles, so the injected
            // program never lingers after the key returns to 0.
            key={`${map ? 'with-map' : 'no-map'}-${vertexColorsActive ? 'shadow' : 'plain'}${shadowMapActive ? '-smap' : ''}${paintActive ? '-dpaint' : ''}`}
            ref={(mat: THREE.MeshStandardMaterial | null) => {
              if (!mat || !shadowMapActive) return;
              mat.onBeforeCompile = (shader) => {
                Object.assign(shader.uniforms, smapUniforms);
                shader.vertexShader = injectTerrainShadowVertex(shader.vertexShader);
                shader.fragmentShader = injectTerrainShadowFragment(shader.fragmentShader);
              };
              mat.customProgramCacheKey = () => 'terrain-smap-v1';
            }}
            color={color}
            vertexColors={vertexColorsActive}
            roughness={STANDARD_FIXED_PBR.terrain.roughness}
            roughnessMap={paintRoughnessTexture ?? undefined}
            metalness={STANDARD_FIXED_PBR.terrain.metalness}
            envMapIntensity={STANDARD_FIXED_PBR.terrain.envMapIntensity}
            map={map ?? undefined}
            transparent={transparent}
            opacity={opacity}
            side={THREE.DoubleSide}
          />
        </mesh>
      );
    }
    if (display === 'wireframe') {
      return (
        <mesh key={key} geometry={geometry} position={[0, 0, zOffset]}>
          <meshBasicMaterial
            key={vertexColorsActive ? 'shadow' : 'plain'}
            color={color}
            vertexColors={vertexColorsActive}
            wireframe
            transparent={transparent}
            opacity={opacity}
            side={THREE.DoubleSide}
          />
        </mesh>
      );
    }
    return (
      <points key={key} geometry={geometry} position={[0, 0, zOffset]}>
        <pointsMaterial
          key={vertexColorsActive ? 'shadow' : 'plain'}
          color={color}
          vertexColors={vertexColorsActive}
          size={2.4}
          sizeAttenuation
          transparent={transparent}
          opacity={opacity}
        />
      </points>
    );
  };

  return (
    <group>
      {/* Lights mount with the system only: the rest of the scene is
          shader-driven, and with the mesh off nothing here exists. */}
      <ambientLight intensity={0.5 + 0.3 * brightness} />
      <directionalLight position={[90, 160, 70]} intensity={1.7 * brightness} />
      <directionalLight position={[-110, 40, -90]} intensity={0.35 * brightness} />
      {scrolling ? (
        // Two period-shifted copies inside one scrolled group: as
        // the group travels +z by up to one tunnel length, the
        // trailing copy covers the far end, and because the field
        // is periodic over exactly that length the wrap is
        // invisible. The lights stay outside the scrolled group so
        // the illumination field is stable while the terrain flows.
        <group ref={scrollGroupRef}>
          {formElement('near', 0)}
          {formElement('far', -tunnelLength)}
        </group>
      ) : (
        formElement('single', 0)
      )}
    </group>
  );
};

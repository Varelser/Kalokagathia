// components/sceneGpgpuMorphFibers.tsx
// Morph-surface fibers (Phase AG): strands grown from the morph
// bake's surface points along their normals, drawn as line
// segments tinted by the GPGPU colour. The bake is deterministic,
// so this overlay rebuilds the same surface cloud the simulation
// consumes (at a reduced 96×96 bake) and roots the strands on it
// via lib/morphFiber.ts — roots sit on the surface, directions
// inherit the surface normals (OBJ companion normals; radial
// fallback elsewhere), and the curl key grooms the bend.
// Display only: nothing feeds back into the simulation, and the
// component mounts only when the fiber key is on, so the default
// scene pays nothing for it.

import React, { useEffect, useMemo, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { ParticleConfig } from '../types';
import { buildMorphFiberStrands } from '../lib/morphFiber';
import { buildGuideFiberStrands, prepareGuideCurves } from '../lib/guideFiber';
import { loadGroomMap, type GroomMapData } from '../lib/groomMap';
import { curveAssetPaths } from '../lib/gpgpuCurveAssets';
import { buildGpgpuInitialData } from '../lib/gpgpuInitialData';
import { distributionActive, resolveDistributionOps } from '../lib/gpgpuDistribution';
import { deformVariantActive, resolveConfigDeformOps } from '../lib/gpgpuDeformStack';
import { buildMorphBakeData } from './useGpgpuRuntime';

type Props = {
  config: ParticleConfig;
};

const FIBER_BAKE_TEX_SIZE = 96;

export const GpgpuMorphFibers: React.FC<Props> = React.memo(({ config }) => {
  // Groom map (brush grooming): decoded asynchronously;
  // until it lands the strands keep the conventional
  // field, then rebuild once with the map applied.
  const [groomMap, setGroomMap] = useState<GroomMapData | null>(null);
  useEffect(() => {
    if (config.gpgpuMorphFiberGroomField !== 'map' || !config.gpgpuMorphFiberGroomMap) {
      setGroomMap(null);
      return;
    }
    let live = true;
    void loadGroomMap(config.gpgpuMorphFiberGroomMap).then((data) => {
      if (live) setGroomMap(data);
    });
    return () => { live = false; };
  }, [config.gpgpuMorphFiberGroomField, config.gpgpuMorphFiberGroomMap]);
  const strands = useMemo(() => {
    if (!config.gpgpuMorphFiberEnabled) return null;
    const count = FIBER_BAKE_TEX_SIZE * FIBER_BAKE_TEX_SIZE;
    const points = new Float32Array(count * 3);
    const normals = new Float32Array(count * 3);
    // Root source (Phase 15, Houdini §11): 'morph' is the Phase
    // AG path (requires morph, bake verbatim). 'emit' roots on
    // the initial spawn cloud and 'terrain' on the terrain
    // heightfield bake — both work with morph itself disabled.
    const source = config.gpgpuMorphFiberRootSource;
    if (source === 'emit') {
      const init = buildGpgpuInitialData(
        FIBER_BAKE_TEX_SIZE,
        Math.max(0.01, config.gpgpuBounceRadius),
        config.gpgpuEmitShape,
        config.gpgpuSeed,
        8,
        null,
        // Distribution layer (stage 2, B5): the root cloud is
        // the shape-law bake, so the layer applies here too.
        // Deform stack (Layer 1 WP8, phase D): the same bake
        // law — the stack applies to the root cloud as well.
        {
          distribution: distributionActive(config) ? resolveDistributionOps(config) : null,
          deform: deformVariantActive(config) ? resolveConfigDeformOps(config) : null,
        },
      );
      // Flat shapes (disc / ring lie in the XZ plane) get +Y
      // normals; every other shape leaves zeros, which the
      // generator reads as its radial-from-centre fallback.
      const flat = config.gpgpuEmitShape === 'disc' || config.gpgpuEmitShape === 'ring';
      for (let i = 0; i < count; i++) {
        points[i * 3] = init.posData[i * 4];
        points[i * 3 + 1] = init.posData[i * 4 + 1];
        points[i * 3 + 2] = init.posData[i * 4 + 2];
        if (flat) normals[i * 3 + 1] = 1;
      }
    } else {
      if (source === 'morph' && !config.gpgpuMorphEnabled) return null;
      const bake = buildMorphBakeData(
        source === 'terrain'
          ? { ...config, gpgpuMorphEnabled: true, gpgpuMorphTarget: 'terrain' as const }
          : config,
        FIBER_BAKE_TEX_SIZE,
      );
      if (!bake) return null;
      for (let i = 0; i < count; i++) {
        points[i * 3] = bake.data[i * 4];
        points[i * 3 + 1] = bake.data[i * 4 + 1];
        points[i * 3 + 2] = bake.data[i * 4 + 2];
        normals[i * 3] = bake.normalData[i * 4];
        normals[i * 3 + 1] = bake.normalData[i * 4 + 1];
        normals[i * 3 + 2] = bake.normalData[i * 4 + 2];
      }
    }
    // Generation source (fiber bundle, guide generation):
    // 'guide' interpolates the curve assets' shapes at
    // the roots instead of the parametric growth. The
    // generation is this memo's static evaluation — it
    // re-runs only when the config state changes.
    if (config.gpgpuMorphFiberSource === 'guide') {
      const guides = prepareGuideCurves(
        curveAssetPaths(config.gpgpuCurveAssets),
        Math.max(0.01, config.gpgpuBounceRadius),
      );
      if (guides.length === 0) return null;
      return buildGuideFiberStrands(points, count, guides, {
        count: config.gpgpuMorphFiberCount,
        length: config.gpgpuMorphFiberLength * Math.max(0.01, config.gpgpuBounceRadius),
        seed: config.gpgpuSeed,
        radius: config.gpgpuMorphFiberGuideRadius,
      });
    }
    return buildMorphFiberStrands(points, normals, count, {
      count: config.gpgpuMorphFiberCount,
      length: config.gpgpuMorphFiberLength * Math.max(0.01, config.gpgpuBounceRadius),
      curl: config.gpgpuMorphFiberCurl,
      seed: config.gpgpuSeed,
      // Grooming (Phase AL): defaults keep the AG strands identical.
      groom: [config.gpgpuMorphFiberGroomX, config.gpgpuMorphFiberGroomY, config.gpgpuMorphFiberGroomZ],
      groomAlign: config.gpgpuMorphFiberGroomAlign,
      lengthVar: config.gpgpuMorphFiberLengthVar,
      // Groom field (Phase 15): 'uniform' keeps the AL path identical.
      groomField: config.gpgpuMorphFiberGroomField,
      groomFieldScale: config.gpgpuMorphFiberGroomFieldScale,
      groomMap: groomMap
        ? { map: groomMap, radius: Math.max(0.01, config.gpgpuBounceRadius) }
        : null,
    });
  }, [config, groomMap]);

  const geometry = useMemo(() => {
    if (!strands || strands.strandCount === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(strands.positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(strands.colors, 3));
    return geo;
  }, [strands]);
  useEffect(() => () => geometry?.dispose(), [geometry]);

  const material = useMemo(() => new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  }), []);
  useEffect(() => () => material.dispose(), [material]);

  useFrame(() => {
    material.color.set(config.gpgpuColor);
    material.opacity = Math.max(0, Math.min(1, config.gpgpuOpacity)) * 0.85;
  });

  if (!geometry) return null;
  return <lineSegments geometry={geometry} material={material} frustumCulled={false} />;
});
GpgpuMorphFibers.displayName = 'GpgpuMorphFibers';

import React from 'react';
import type { FC } from 'react';
import * as THREE from 'three';
import type { ParticleConfig } from '../types';
import { getGpgpuRenderOutputPlan } from '../lib/sceneRenderRouting';
import { SHADOW_CASTER_POINTS_USERDATA } from '../lib/lightShadowMap';
import { SCENE_DEPTH_PARTICLE_USERDATA } from '../lib/sceneDepth';
import { auxLevelMode, resolveAuxLevelPlan } from '../lib/auxChain';
import { trailAuxActive } from '../lib/trailAux';
import { OIT_COMPOSITE_FRAG_GLSL, OIT_COMPOSITE_VERT_GLSL, useOitCompositeSource } from '../lib/oitComposite';
import { MAX_TRAIL } from './gpgpuShaderConstants';
import type { GpgpuAssetBundle } from './useGpgpuAssets';

// syncVisualUniforms assigns uAlpha = 0 to every trail segment at or past
// the configured trail length (tubes/ribbons: i >= trailLength - 1, trail
// points: i >= trailLength). Those draws cost full vertex processing and
// rasterisation for a zero contribution (tube/ribbon fragments discard on
// vAlpha, trail points blend with alpha 0), so render only the segments
// that can be visible. Pixel-identical output.
function visibleTrailPoints(config: ParticleConfig): number {
  return Math.min(MAX_TRAIL, Math.max(2, config.gpgpuTrailLength));
}
function visibleTrailSegments(config: ParticleConfig): number {
  return Math.min(MAX_TRAIL - 1, Math.max(2, config.gpgpuTrailLength)) - 1;
}

type GpgpuRenderOutputsProps = {
  config: ParticleConfig;
  assets: GpgpuAssetBundle;
};

export const GpgpuRenderOutputs: FC<GpgpuRenderOutputsProps> = React.memo(({ config, assets }) => {
  const {
    drawGeo,
    streakletGeo,
    drawMat,
    geomMeshObj,
    speciesMeshes,
    trailMats,
    ribbonGeo,
    ribbonMats,
    tubeGeo,
    tubeMats,
    streakGeo,
    streakMat,
    volumetricMeshObj,
    auxDrawGeo,
    auxDrawMat,
    aux2DrawMat,
    aux3DrawMat,
    wwDrawGeo,
    wwDrawMat,
    wwsDrawMat,
    wwmDrawMat,
    wwbDrawMat,
    wwrDrawMat,
    splatGeo,
    splatMat,
    splatColumnsGeo,
    splatColumnsForm,
    pointCloudAtlasAssets,
  } = assets;
  const plan = getGpgpuRenderOutputPlan(config);
  const chainLevels = resolveAuxLevelPlan(config).levels;

  // Weighted Blended OIT (Wave C, item 6, stage 2 — K6-1 /
  // K6-8): while the accumulation capture publishes a source
  // naming a draw, that draw's content stands in the
  // accumulation targets instead of the scene, so its main
  // draw is unmounted and the composite quad takes the
  // points draw's place (the first transparent slot of these
  // outputs). The quad is a scene-graph object on purpose
  // (K6-1): the deterministic render path draws the scene
  // directly without the EffectComposer, and the quad is
  // composited identically there. Its geometry is a 2mm
  // plane at the origin — the vertex shader expands it to
  // the fullscreen NDC triangle from the uv attribute, so
  // under any other material (the shadow capture's depth
  // override) it stays a sub-texel patch at the origin
  // instead of painting depth across the map; it writes no
  // depth itself.
  const oitSource = useOitCompositeSource();
  const oitPoints = oitSource?.points === true;
  const oitSplat = oitSource?.splat === true;
  const oitQuadMat = React.useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uAccumTex: { value: null },
      uRevealTex: { value: null },
    },
    vertexShader: OIT_COMPOSITE_VERT_GLSL,
    fragmentShader: OIT_COMPOSITE_FRAG_GLSL,
    transparent: true, depthWrite: false, depthTest: false,
  }), []);
  const oitQuadGeo = React.useMemo(() => new THREE.PlaneGeometry(0.002, 0.002), []);
  React.useEffect(() => () => {
    oitQuadMat.dispose();
    oitQuadGeo.dispose();
  }, [oitQuadMat, oitQuadGeo]);
  if (oitSource) {
    oitQuadMat.uniforms.uAccumTex.value = oitSource.accumTexture;
    oitQuadMat.uniforms.uRevealTex.value = oitSource.revealTexture;
  }

  return (
    <>
      {(oitPoints || oitSplat) && (
        <mesh geometry={oitQuadGeo} material={oitQuadMat} frustumCulled={false} />
      )}
      {/* Point-cloud atlas supply (GS-14 stage 2, unit 3
          = R-A): while the atlas assets stand, the main
          points draw mounts the atlas geometry (one vertex
          per cloud point) instead of the grid geometry —
          the replacement form: the simulation keeps
          running, only the draw's supply switches. The
          trail draws below keep the grid geometry. */}
      {plan.pointSprites && !oitPoints && (
        <points
          geometry={streakletGeo ?? (pointCloudAtlasAssets ? pointCloudAtlasAssets.geo : drawGeo)}
          material={drawMat}
          // Particle self-shadow (limit plan stage 4, S4): mark
          // the main pool's points as a shadow caster candidate.
          // Inert at the default — LightShadowCapture reads the
          // mark only while gpgpuShadowMapCastParticles is on.
          ref={(obj) => {
            if (obj) obj.userData[SHADOW_CASTER_POINTS_USERDATA] = true;
          }}
        />
      )}
      {/* Trail mechanism (stage 4, S6): the Aux pool's point
          draw also mounts while the Aux-type trail drives the
          pool at gpgpuAuxMode 'none' — that draw IS the trail
          (design step (i): the trail as a series of points). */}
      {(auxLevelMode(config, 1) !== 'none' || trailAuxActive(config)) && (
        <points geometry={auxDrawGeo} material={auxDrawMat} />
      )}
      {chainLevels.some((l) => l.level === 2) && (
        <points geometry={auxDrawGeo} material={aux2DrawMat} />
      )}
      {chainLevels.some((l) => l.level === 3) && (
        <points geometry={auxDrawGeo} material={aux3DrawMat} />
      )}
      {config.gpgpuWhitewaterEnabled && config.gpgpuFluidEnabled && config.gpgpuFlipEnabled && (
        <points geometry={wwDrawGeo} material={wwDrawMat} />
      )}
      {/* Whitewater separation (#465): the splash and mist
          pools share the foam geometry (same 64x64 texcoords)
          with their own draw materials. 3D only — the pools
          have no 2D counterpart, so nothing mounts in 2D mode
          and the default mount set is unchanged. */}
      {config.gpgpuWhitewaterEnabled && config.gpgpuWhitewaterSeparationEnabled && config.gpgpuWhitewaterSplashEnabled && config.gpgpuFluidEnabled && config.gpgpuFlipEnabled && config.gpgpuFlipMode === '3d' && (
        <points geometry={wwDrawGeo} material={wwsDrawMat} />
      )}
      {config.gpgpuWhitewaterEnabled && config.gpgpuWhitewaterSeparationEnabled && config.gpgpuWhitewaterMistEnabled && config.gpgpuFluidEnabled && config.gpgpuFlipEnabled && config.gpgpuFlipMode === '3d' && (
        <points geometry={wwDrawGeo} material={wwmDrawMat} />
      )}
      {/* Whitewater groups (U4-5): the bubble and spray pools
          share the foam geometry with their own draw
          materials. 3D only, like the #465 pools above — with
          the groups keys at their defaults nothing mounts. */}
      {config.gpgpuWhitewaterEnabled && config.gpgpuWhitewaterGroupsEnabled && config.gpgpuWhitewaterBubbleEnabled && config.gpgpuFluidEnabled && config.gpgpuFlipEnabled && config.gpgpuFlipMode === '3d' && (
        <points geometry={wwDrawGeo} material={wwbDrawMat} />
      )}
      {config.gpgpuWhitewaterEnabled && config.gpgpuWhitewaterGroupsEnabled && config.gpgpuWhitewaterSprayEnabled && config.gpgpuFluidEnabled && config.gpgpuFlipEnabled && config.gpgpuFlipMode === '3d' && (
        <points geometry={wwDrawGeo} material={wwrDrawMat} />
      )}
      {plan.instancedSolids && speciesMeshes
        ? speciesMeshes.map((mesh, i) => (
          <primitive key={`species-${i}`} object={mesh} />
        ))
        : plan.instancedSolids && geomMeshObj && (
          <primitive object={geomMeshObj} />
        )}
      {plan.trailPoints && trailMats.slice(0, visibleTrailPoints(config)).map((mat, i) => (
        <points key={i} geometry={drawGeo} material={mat} />
      ))}
      {plan.ribbons && ribbonMats.slice(0, visibleTrailSegments(config)).map((mat, i) => (
        <mesh key={i} geometry={ribbonGeo} material={mat} />
      ))}
      {plan.tubes && tubeMats.slice(0, visibleTrailSegments(config)).map((mat, i) => (
        <mesh key={i} geometry={tubeGeo} material={mat} />
      ))}
      {plan.streakLines && (
        <lineSegments geometry={streakGeo} material={streakMat} />
      )}
      {plan.volumetric && volumetricMeshObj && (
        <primitive object={volumetricMeshObj} />
      )}
      {/* Gaussian splat draw (Layer 1 WP7 Phase C1): an
          independent instanced-quad primitive mounted
          alongside the other outputs — it replaces nothing;
          the branch exists only while gpgpuSplatEnabled is
          on (plan.splats), so the default mount set is
          unchanged. Phase C3: while the input form is the
          independent column data, the same material mounts
          the columns geometry (its own instance count /
          aTexCoord grid) instead of the pool geometry. */}
      {plan.splats && !oitSplat && splatGeo && splatMat && (
        <mesh
          geometry={splatColumnsForm === 'columns' && splatColumnsGeo ? splatColumnsGeo : splatGeo}
          material={splatMat}
          frustumCulled={false}
          // Scene depth supply (TAA-SPLAT-DEPTH-FIX): the splat
          // draw is a presented particle path, so the depth
          // capture raises its depthWrite for its own render
          // (see lib/sceneDepth.ts).
          ref={(obj) => {
            if (obj) obj.userData[SCENE_DEPTH_PARTICLE_USERDATA] = true;
          }}
        />
      )}
    </>
  );
});

GpgpuRenderOutputs.displayName = 'GpgpuRenderOutputs';

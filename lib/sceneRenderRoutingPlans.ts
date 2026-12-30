import { isPointFamilyGeomMode, pointFamilyDraws } from './gpgpuParticleType';
import type { ParticleConfig } from '../types';
import { trailHistoryActive } from './trailAux';
import type { ProceduralSystemId } from './proceduralModeRegistry';
import type { GpgpuExecutionRoute, GpgpuRenderOutputPlan, LayerExecutionRoute, LayerSceneRenderPlan } from './sceneRenderRoutingTypes';
import { doesLayerRenderAuxParticles, doesLayerRenderGlyphOutline, doesLayerRenderSparkParticles, doesLayerRouteRenderHybridSystem, doesLayerRouteRenderParticleCore, doesLayerRouteRenderProceduralSystem, getGpgpuRoute, getLayerRoute, getLayerRuntimeConnectionEnabled, getLayerRuntimeConnectionStyle, getLayerRuntimeGeomMode3D, getLayerRuntimeGhostTrailEnabled } from './sceneRenderRoutingRuntime';

export function layerRouteHasSceneBranch(config: ParticleConfig, layerIndex: 2 | 3, branch: string, route?: LayerExecutionRoute): boolean {
  return getLayerSceneBranches(config, layerIndex, route).includes(branch);
}

export function anyLayerHasSceneBranch(config: ParticleConfig, branch: string): boolean {
  return ([2, 3] as const).some((layerIndex) => layerRouteHasSceneBranch(config, layerIndex, branch));
}

export function getLayerSceneBranches(config: ParticleConfig, layerIndex: 2 | 3, route?: LayerExecutionRoute): string[] {
  return getLayerSceneRenderPlan(config, layerIndex, route).sceneBranches;
}

export function getLayerSceneRenderPlan(config: ParticleConfig, layerIndex: 2 | 3, route?: LayerExecutionRoute): LayerSceneRenderPlan {
  const resolvedRoute = route ?? getLayerRoute(config, layerIndex);
  const proceduralSystemId = resolvedRoute.proceduralSystemId as ProceduralSystemId | null;
  const particleCore = resolvedRoute.enabled && doesLayerRouteRenderParticleCore(resolvedRoute);
  const proceduralRenderSystemId = proceduralSystemId && doesLayerRouteRenderProceduralSystem(resolvedRoute, proceduralSystemId)
    ? proceduralSystemId
    : null;
  const hybridRenderSystemId = proceduralSystemId && doesLayerRouteRenderHybridSystem(resolvedRoute, proceduralSystemId)
    ? proceduralSystemId
    : null;
  const glyphOutline = doesLayerRenderGlyphOutline(config, layerIndex, resolvedRoute);
  const auxParticles = doesLayerRenderAuxParticles(config, layerIndex, resolvedRoute);
  const sparkParticles = doesLayerRenderSparkParticles(config, layerIndex, resolvedRoute);
  const instancedSolids = resolvedRoute.enabled && getLayerRuntimeGeomMode3D(config, layerIndex) !== 'billboard' && particleCore;
  const connectionStyle = resolvedRoute.enabled && getLayerRuntimeConnectionEnabled(config, layerIndex) && particleCore
    ? getLayerRuntimeConnectionStyle(config, layerIndex)
    : null;
  const ghostTrail = resolvedRoute.enabled && getLayerRuntimeGhostTrailEnabled(config, layerIndex) && particleCore;
  const sceneBranches: string[] = [];
  if (particleCore) sceneBranches.push('particle-core');
  if (proceduralRenderSystemId) sceneBranches.push(`procedural:${proceduralRenderSystemId}`);
  if (hybridRenderSystemId) sceneBranches.push(`hybrid:${hybridRenderSystemId}`);
  if (glyphOutline) sceneBranches.push('glyph-outline');
  if (auxParticles) sceneBranches.push('aux-particles');
  if (sparkParticles) sceneBranches.push('spark-particles');
  if (instancedSolids) sceneBranches.push('instanced-solids');
  if (connectionStyle) sceneBranches.push(`connections:${connectionStyle}`);
  if (ghostTrail) sceneBranches.push('ghost-trail');
  return {
    route: resolvedRoute,
    particleCore,
    proceduralSystemId: proceduralRenderSystemId,
    hybridSystemId: hybridRenderSystemId,
    glyphOutline,
    auxParticles,
    sparkParticles,
    instancedSolids,
    connectionStyle,
    ghostTrail,
    sceneBranches,
  };
}

export function doesGpgpuRouteRenderCore(route: GpgpuExecutionRoute | undefined): boolean {
  return Boolean(route?.enabled);
}

export function doesGpgpuRouteRenderPointSprites(route: GpgpuExecutionRoute | undefined, config: ParticleConfig): boolean {
  // The streaklet type is a points draw too; at size 0 it draws
  // nothing, so nothing is mounted (lib/gpgpuParticleType.ts).
  return Boolean(route?.enabled && pointFamilyDraws(config));
}

export function doesGpgpuRouteRenderInstancedSolids(route: GpgpuExecutionRoute | undefined, config: ParticleConfig): boolean {
  return Boolean(route?.enabled && !isPointFamilyGeomMode(config.gpgpuGeomMode));
}

export function doesGpgpuRouteRenderTrailPoints(route: GpgpuExecutionRoute | undefined, config: ParticleConfig): boolean {
  // Trail mechanism (stage 4, S6): the history draws render
  // only in 'history' mode. In 'aux' mode the trail is the
  // Aux pool's own point draw (gpgpuRenderOutputs), and the
  // history ring is never built. At the default ('history')
  // this is the legacy predicate unchanged.
  return Boolean(route?.enabled && config.gpgpuTrailEnabled && trailHistoryActive(config));
}

export function doesGpgpuRouteRenderRibbons(route: GpgpuExecutionRoute | undefined, config: ParticleConfig): boolean {
  return Boolean(route?.enabled && config.gpgpuRibbonEnabled && trailHistoryActive(config));
}

export function doesGpgpuRouteRenderTubes(route: GpgpuExecutionRoute | undefined, config: ParticleConfig): boolean {
  return Boolean(route?.enabled && config.gpgpuTubeEnabled && trailHistoryActive(config));
}

export function doesGpgpuRouteRenderStreakLines(route: GpgpuExecutionRoute | undefined, config: ParticleConfig): boolean {
  return Boolean(route?.enabled && config.gpgpuStreakEnabled);
}

export function doesGpgpuRouteRenderSmoothTube(route: GpgpuExecutionRoute | undefined, config: ParticleConfig): boolean {
  return Boolean(route?.enabled && config.gpgpuSmoothTubeEnabled);
}

export function doesGpgpuRouteRenderMetaball(route: GpgpuExecutionRoute | undefined, config: ParticleConfig): boolean {
  if (!route?.enabled || !config.gpgpuMetaballEnabled) return false;
  return route.resolvedEngine === 'webgl-gpgpu' || route.resolvedEngine === 'webgpu-compute';
}

export function doesGpgpuRouteRenderVolumetric(route: GpgpuExecutionRoute | undefined, config: ParticleConfig): boolean {
  return Boolean(route?.enabled && config.gpgpuVolumetricEnabled);
}

// Gaussian splat draw (Layer 1 WP7 Phase C1): the splat
// branch mounts alongside the other outputs while its own
// key is on — it replaces nothing (the "splat mode" of S10
// is the user turning the points draw off, not a routing
// conflict). The key defaults off, so the default plan's
// branch set is unchanged.
export function doesGpgpuRouteRenderSplats(route: GpgpuExecutionRoute | undefined, config: ParticleConfig): boolean {
  return Boolean(route?.enabled && config.gpgpuSplatEnabled);
}

export function getGpgpuSceneBranches(config: ParticleConfig, route?: GpgpuExecutionRoute): string[] {
  return getGpgpuRenderOutputPlan(config, route).sceneBranches;
}

/**
 * Lit-material light fallback (Phase BR): the Smooth Tube and
 * the Metaball system shade with THREE.MeshStandardMaterial,
 * which renders black when the scene contains no lights. The
 * only light-bearing components are TerrainMesh (mounted when
 * gpgpuTerrainMeshEnabled) and ObjMesh (mounted when
 * gpgpuObjMeshEnabled with a usable source), so a pure-GPGPU
 * scene — all layers off, no terrain / obj — left its tubes
 * and metaballs black-on-black. Returns true when such a
 * scene mounts a lit-material branch and no light-bearing
 * component is present, i.e. when the scene must supply its
 * own light set (mirroring TerrainMesh's). Configs with
 * terrain / obj lights see no change (no double lighting).
 * The obj exclusion is the config-level approximation of
 * ObjMesh's mount predicate: enabled + a non-empty source
 * (whether the source actually parses is runtime-only).
 */
export function gpgpuSceneNeedsTubeLights(config: ParticleConfig, plan?: GpgpuRenderOutputPlan): boolean {
  const resolved = plan ?? getGpgpuRenderOutputPlan(config);
  if (!resolved.smoothTubes && !resolved.metaballs) return false;
  if (config.gpgpuTerrainMeshEnabled) return false;
  if (config.gpgpuObjMeshEnabled && config.gpgpuMorphObjSource) return false;
  return true;
}

export function getGpgpuRenderOutputPlan(config: ParticleConfig, route?: GpgpuExecutionRoute): GpgpuRenderOutputPlan {
  const resolvedRoute = route ?? getGpgpuRoute(config);
  const core = doesGpgpuRouteRenderCore(resolvedRoute);
  const pointSprites = doesGpgpuRouteRenderPointSprites(resolvedRoute, config);
  const instancedSolids = doesGpgpuRouteRenderInstancedSolids(resolvedRoute, config);
  const trailPoints = doesGpgpuRouteRenderTrailPoints(resolvedRoute, config);
  const ribbons = doesGpgpuRouteRenderRibbons(resolvedRoute, config);
  const tubes = doesGpgpuRouteRenderTubes(resolvedRoute, config);
  const streakLines = doesGpgpuRouteRenderStreakLines(resolvedRoute, config);
  const smoothTubes = doesGpgpuRouteRenderSmoothTube(resolvedRoute, config);
  const metaballs = doesGpgpuRouteRenderMetaball(resolvedRoute, config);
  const volumetric = doesGpgpuRouteRenderVolumetric(resolvedRoute, config);
  const splats = doesGpgpuRouteRenderSplats(resolvedRoute, config);
  const sceneBranches: string[] = [];
  if (core) sceneBranches.push('gpgpu-core');
  if (instancedSolids) sceneBranches.push('instanced-solids');
  if (trailPoints) sceneBranches.push('trail-points');
  if (streakLines) sceneBranches.push('streak-lines');
  if (ribbons) sceneBranches.push('ribbons');
  if (tubes) sceneBranches.push('tubes');
  if (smoothTubes) sceneBranches.push('smooth-tubes');
  if (metaballs) sceneBranches.push('metaballs');
  if (volumetric) sceneBranches.push('volumetric');
  if (splats) sceneBranches.push('splats');
  return {
    route: resolvedRoute,
    core,
    pointSprites,
    instancedSolids,
    trailPoints,
    ribbons,
    tubes,
    streakLines,
    smoothTubes,
    metaballs,
    volumetric,
    splats,
    sceneBranches,
  };
}

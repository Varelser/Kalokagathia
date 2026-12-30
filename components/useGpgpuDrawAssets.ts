import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { ParticleConfig } from "../types";
import { createGradientLutTextureResolved } from "../lib/kinetixGradients";
import { normalizeStreakletSize, streakletSelected } from "../lib/gpgpuParticleType";
import { buildStreakletDrawGeometry } from "../lib/gpgpuParticleTypeGeometry";
import { groupMaterialVariantOn } from '../lib/gpgpuGroupMaterialResolve';
import { SIM_VERT, STREAK_FRAG, STREAK_VERT, buildDrawFrag, buildDrawVert } from "./gpgpuShaders";
import { buildSplatFrag, buildSplatVert } from "./gpgpuShaderSplats";
import { SPLAT_COLUMNS_SORT_DEPTH_FRAG } from "./gpgpuShaderSimulationSort";
import {
  buildSplatInstanceTexCoords,
  createSplatColumnsTextures,
  resolveSplatInputForm,
  splatColumnsShYActive,
  splatColumnsSortTexSize,
  splatSh1Active,
  useSplatColumns,
} from "../lib/gpgpuSplatColumns";
import { resolveSplatDisplayColumns, useSplatLodDisplay } from "../lib/gpgpuSplatLod";
import { buildSplatParamData } from "../lib/gpgpuSplat";
import { buildSplatParamSupply } from "../lib/gpgpuSplatSupply";
import { liveRulesHaveAction } from "../lib/gpgpuParticleRulesLive";
import { groupDisplaySupplyStands } from "../lib/gpgpuGroupDisplay";
import { mergedSupplyActive } from "../lib/gpgpuMergedSupply";
import { extraLightUnitsActive } from "../lib/gpgpuLightUnits";
import { PBR_MATERIAL_DEFAULTS, pbrGeometryActive, pbrPointsActive } from "../lib/gpgpuPbrMaterial";
import { parseMaterialLayers } from "../lib/gpgpuMaterialLayers";
import { layersHaveAnyMask } from "../lib/gpgpuMaterialLayerMasks";
import { spinChannelActive } from "../lib/gpgpuSpeedDragSpin";
import { ruleVelEffectsActive } from "../lib/gpgpuRuleVelEffects";
import { orientChannelActive } from "../lib/gpgpuOrient";
import { spriteFrameChannelActive, spriteShadingActive } from "../lib/spriteSheet";
import { ageFreeVariantOn } from "../lib/gpgpuAgeFreeCurves";
import { resolveColorMaster, splatFastPathEligible } from "../lib/appStateConfigNormalization";
import { splatColorRampVariantOn, spriteImageColorReaches } from "../lib/gpgpuColorRamp";
import { nodeColorInjection } from "../lib/gpgpuNodeColorCompile";
import { fieldGenInjection } from "../lib/gpgpuFieldGen";
import { geometryBytes, registerGpuState, unregisterGpuState } from "../lib/gpuStateAccounting";
import { setOitDrawSupply } from "../lib/oitComposite";
import { setSplatNormalDrawSupply } from "../lib/splatNormals";
import { svgfOn } from "../lib/svgf";
import { getGpgpuRenderOutputPlan } from "../lib/sceneRenderRouting";
import { useAttrPointCloud } from "../lib/attrPointCloud";
import { createAttrPointCloudAtlasTextures, resolveAttrCloudAtlas, type AttrPointCloudAtlas, type AttrPointCloudAtlasTextures } from "../lib/attrPointCloudAtlas";

// Phase 19 gate fix: the points draw's string variant follows
// the config side of the Vellum crack condition (the same terms
// gpgpuVisualUpdates uses for uVellumCrackEnabled, minus the
// per-frame state texture). Off, the draw strings are
// byte-identical to v2.00.
export function vellumCrackVariantOn(config: ParticleConfig): boolean {
  return !!config.gpgpuVellumEnabled
    && (config.gpgpuVellumTearGap ?? 0) > 0
    && (config.gpgpuVellumTear ?? 0) > 0;
}

// Rigid cluster colouring (Phase 20 stage 1): the points draw's
// string variant follows the config side of the cluster colour
// condition — colour key on AND the rigid solver on. The
// per-frame half (a cell texture and LUT actually exist) is
// resolved in gpgpuVisualUpdates, exactly like the crack
// variant's state texture. Off, the draw strings are
// byte-identical to the Phase 19 strings.
export function rigidClusterColorVariantOn(config: ParticleConfig): boolean {
  return !!config.gpgpuRigidClusterColorEnabled
    && !!config.gpgpuRigidEnabled;
}

// True shadow map (Phase 23, wiring stage 2): the GPGPU points
// become a receiver while the shadow-map strength is positive
// — the same condition that mounts the capture in AppScene.
// The per-frame half (a captured source actually exists) is
// resolved in gpgpuVisualUpdates via uShadowMapReady, exactly
// like the crack variant's state texture. Off, the draw
// strings are byte-identical to the Phase 20 strings.
export function shadowMapVariantOn(config: ParticleConfig): boolean {
  return (config.gpgpuShadowMapStrength ?? 0) > 0;
}

// Opacity map (WP27): the geometry fragment's map variant
// stands while a map source is set.
export function opacityMapVariantOn(config: ParticleConfig): boolean {
  return typeof config.gpgpuOpacityMapSource === 'string' && config.gpgpuOpacityMapSource.length > 0;
}

// Tunnel occlusion bake (Round 83/84 gap 7): the points draw
// carries the tunnel-bake sampler only while the terrain mesh
// is a tunnel AND the Phase Z shadow is live — the same
// condition under which gpgpuVisualUpdates produces the tunnel
// bake. Off, the draw strings are the stock ones byte-identically.
export function shadowTunnelVariantOn(config: ParticleConfig): boolean {
  return config.gpgpuTerrainMeshTunnel === true
    && config.gpgpuShadowEnabled === true
    && (config.gpgpuShadowStrength ?? 0) > 0;
}

// Live display action (Grammar 2.0 stage 1, slice 1C): the
// points draw samples the REP output's .a channel while the
// live rule list carries a display action — the config side
// of the condition. The per-frame half (a REP texture
// actually exists and the rule classifies live) is resolved
// in gpgpuVisualUpdates via uRuleLiveDisplayEnabled, exactly
// like the crack variant's state texture. Off, the draw
// strings are the stock ones byte-identically.
export function liveRuleDisplayVariantOn(config: ParticleConfig): boolean {
  return liveRulesHaveAction(config.gpgpuParticleRulesLive ?? '', 'display');
}

// Group display rules (family 7 remainder): the points draw
// consumes the baked display resolution while at least one
// group carries an effective display rule. The resolution
// is the SAME single point the bake uses
// (lib/gpgpuGroupDisplay.ts), so the variant and the bake
// stand and fall together.
export function groupDisplayVariantOn(config: ParticleConfig): boolean {
  return groupDisplaySupplyStands(config);
}

// Rule pose (RULE-POSE): the points draw consumes the
// velocity-effects carrier's pose components while the fx
// pass stands — the resolution is the SAME single point
// the velocity variant resolves through
// (lib/gpgpuRuleVelEffects.ts, the R4 downgrade included),
// so the draw can never stand while the pass does not.
// Off, the draw strings are the stock ones byte-identically.
export function rulePoseVariantOn(config: ParticleConfig): boolean {
  return ruleVelEffectsActive(config);
}

// Light units 2-4 (Grammar 2.0 stage 2, E4): the points draw
// carries the extra units' uniform families while any of them
// is enabled — the resolution lives in lib/gpgpuLightUnits.ts.
// Off, the draw strings are the stock ones byte-identically.
export function lightUnitsVariantOn(config: ParticleConfig): boolean {
  return extraLightUnitsActive(config);
}

// PBR material (PBR-1): the points draw carries the Principled
// BSDF core while the material is enabled for the points
// target — the resolution lives in lib/gpgpuPbrMaterial.ts.
// Off, the draw strings are the stock ones byte-identically.
export function pbrVariantOn(config: ParticleConfig): boolean {
  return pbrPointsActive(config);
}

// Layer materials (mask evaluation unit 3): the points draw
// carries the per-particle material path while the PBR
// points variant stands and the layer document holds any
// mask. The texture itself is built by the scene loop and
// the enable is resolved per frame, so the variant only
// needs the potential.
export function layerMatVariantOn(config: ParticleConfig): boolean {
  return pbrPointsActive(config) && layersHaveAnyMask(parseMaterialLayers(config.gpgpuMaterialLayers ?? ''));
}

// PBR material (PBR-1), geometry side: the geometry draw
// carries the same BSDF core while the material is enabled
// for the geometry target.
export function pbrGeometryVariantOn(config: ParticleConfig): boolean {
  return pbrGeometryActive(config);
}

// Spin channel (Grammar 2.0 stage 2, B3): the points draw
// and the geometry draw carry the spin state texture while
// the channel is enabled — the resolution lives in
// lib/gpgpuSpeedDragSpin.ts. Off, the draw strings are the
// stock ones byte-identically.
export function spinChannelVariantOn(config: ParticleConfig): boolean {
  return spinChannelActive(config);
}

// Orientation channel (Limit plan stage 4, S2): the geometry
// draw carries the posture state texture while the channel
// is enabled — the resolution lives in lib/gpgpuOrient.ts.
// The points draw does NOT consume posture in this slice.
// Off, the geometry string is the stock one byte-identically.
export function orientChannelVariantOn(config: ParticleConfig): boolean {
  return orientChannelActive(config);
}

// Sprite frame channel (Limit plan stage 4, S3): the points
// draw carries the channel-decided sprite frame while the
// frame mode is 'channel' — the resolution lives in
// lib/spriteSheet.ts. Off (every legacy frame mode), the
// draw strings are the stock ones byte-identically.
export function spriteFrameChannelVariantOn(config: ParticleConfig): boolean {
  return spriteFrameChannelActive(config);
}

/** Sprite shading (unit sprite-smoke-shading, candidate A):
 *  the fragment variant stands only while the enable key is
 *  on; the vertex string is untouched by this variant. */
export function spriteShadingVariantOn(config: ParticleConfig): boolean {
  return spriteShadingActive(config);
}

/** Sprite image colour (U7-5 stage 1, #486, C-7): the
 *  fragment variant stands while the colour master is on
 *  (spriteImageColorReaches in lib/gpgpuColorRamp.ts); the
 *  supply writes the colour bake's ready flag per frame,
 *  so a master-on config without a ready image still draws
 *  the stock monochrome sprite. */
export function spriteColorVariantOn(config: ParticleConfig): boolean {
  return spriteImageColorReaches(config);
}

// Age free curves (Grammar 2.0 stage 2, B4): the points draw
// (size / opacity) and the geometry draw (rotation) carry the
// target's free-curve variant while the target's Enabled and
// FreeEnabled are both on — the resolution lives in
// lib/gpgpuAgeFreeCurves.ts. Off, the draw strings are the
// stock ones byte-identically.
export function ageFreeSizeVariantOn(config: ParticleConfig): boolean {
  return ageFreeVariantOn(config, 'size');
}
export function ageFreeOpacityVariantOn(config: ParticleConfig): boolean {
  return ageFreeVariantOn(config, 'opacity');
}
export function ageFreeRotationVariantOn(config: ParticleConfig): boolean {
  return ageFreeVariantOn(config, 'rotation');
}

// No-seed-varying (GS-14 stage 3, S5): the points draw
// drops the vSeed hash and the varying while NO consumer
// of vSeed can be live. The consumers are exactly: the
// analytic sprite rotation (driven by gpgpuSpriteRot-
// Initial / Speed — at rest here, or replaced outright
// while the spin channel carries the angle), the
// gradient's prism driver, the sprite sheet frame call
// (behind uSpriteImageReady, which stays false while no
// sprite image is configured — getSpriteImageTexture
// returns NOT_READY for an empty source), the point
// shape mask for the shapes whose mask reads the seed
// (star / hexagon / diamond / cloud / crosshair / iris
// / lightning; soft / sphere / ring / flare / bokeh
// never read it — components/particleShapeGlsl.ts), and
// a node colour graph whose compiled chunk reads the
// seed input (vSeed). Off, the draw strings are the
// stock ones byte-identically.
export function noSeedVaryingVariantOn(config: ParticleConfig): boolean {
  if ((config.gpgpuSpriteRotInitial !== 0 || config.gpgpuSpriteRotSpeed !== 0)
    && !spinChannelActive(config)) return false;
  if (config.gpgpuGradEnabled && config.gpgpuGradDriver === 'prism') return false;
  if (config.gpgpuSpriteImage) return false;
  if (config.gpgpuPointShape === 'star' || config.gpgpuPointShape === 'hexagon'
    || config.gpgpuPointShape === 'diamond' || config.gpgpuPointShape === 'cloud'
    || config.gpgpuPointShape === 'crosshair' || config.gpgpuPointShape === 'iris'
    || config.gpgpuPointShape === 'lightning') return false;
  const nodeGlsl = nodeColorInjection(config)?.glsl;
  if (nodeGlsl && nodeGlsl.includes('vSeed')) return false;
  return true;
}

// No-light/shadow-varyings (GS-14 stage 3, S5): the
// points draw drops the vLightMul / vShadowMul
// computations and varyings while both are identically
// 1.0 — the 3D light disabled (uLightEnabled follows
// gpgpuLightEnabled directly) and the Phase Z shadow
// supply off: kaloShadowMultiplier returns 1.0 while
// uShadowEnabled is false or the strength is 0, and
// the supply holds uShadowEnabled false exactly while
// the shadow is disabled or the strength is 0 (the
// same condition the tunnel variant requires to
// stand, so the two never stand together). The
// fragment's only reads are the tail's two multiplies,
// identities at 1.0. Off, the draw strings are the
// stock ones byte-identically.
export function noLightShadowVaryingsVariantOn(config: ParticleConfig): boolean {
  if (config.gpgpuLightEnabled) return false;
  if (config.gpgpuShadowEnabled && (config.gpgpuShadowStrength ?? 0) > 0) return false;
  return true;
}

// No-age-varyings (GS-14 stage 3, S5): the points draw
// drops the vNormAge / vAge transfers while NO
// consumer of either can be live. The vNormAge
// consumers are exactly: the age fade (gpgpuAge-
// Enabled), age colour, the age curve opacity call
// (gpgpuAgeCurveOpacityEnabled — the free-curve form
// of the call requires the same enable), the gradient
// for the drivers that read age (life / prism / image
// — whose fallback reads age while the gradient image
// is not ready — and blackbody; velocity / spatial /
// height / noise overwrite the age-seeded ramp input
// on every path), the sprite sheet frame call (behind
// uSpriteImageReady), and a node colour graph whose
// compiled chunk reads the age input (vNormAge) or
// the age-seconds input (vAge). The other vAge
// consumer is exactly the analytic sprite rotation
// (at rest here, or replaced while the spin channel
// stands). The vertex's own reads of
// vNormAge (the age size drives, the sprite frame
// channel compute) keep the same value through a
// plain global. Off, the draw strings are the stock
// ones byte-identically.
export function noAgeVaryingsVariantOn(config: ParticleConfig): boolean {
  if (config.gpgpuAgeEnabled) return false;
  if (config.gpgpuAgeColorEnabled) return false;
  if (config.gpgpuAgeCurveOpacityEnabled) return false;
  if (config.gpgpuGradEnabled
    && config.gpgpuGradDriver !== 'velocity' && config.gpgpuGradDriver !== 'spatial'
    && config.gpgpuGradDriver !== 'height' && config.gpgpuGradDriver !== 'noise') return false;
  if (config.gpgpuSpriteImage) return false;
  if ((config.gpgpuSpriteRotInitial !== 0 || config.gpgpuSpriteRotSpeed !== 0)
    && !spinChannelActive(config)) return false;
  const nodeGlsl = nodeColorInjection(config)?.glsl;
  if (nodeGlsl && (nodeGlsl.includes('vNormAge') || nodeGlsl.includes('vAge'))) return false;
  return true;
}

// No-speed-fetch (GS-14 stage 2, candidate B): the points
// draw's vertex drops the velocity texture fetch and the
// vSpeed computation while NO consumer of vSpeed can be
// live. The consumers are exactly: velocity colour
// (uVelColorEnabled), the gradient's velocity (1) and
// blackbody (5) drivers, a node colour graph whose compiled
// chunk reads the speed input (vSpeed), and the sprite
// frame channel (its vertex compute reads `vel` itself, so
// the variant never stands alongside it). Every other
// reader of the velocity texture (the Kuramoto pulse, the
// rule pose carrier) fetches it independently and is
// untouched. Off, the draw strings are the stock ones
// byte-identically.
export function noSpeedFetchVariantOn(config: ParticleConfig): boolean {
  if (config.gpgpuVelColorEnabled) return false;
  if (config.gpgpuGradEnabled
    && (config.gpgpuGradDriver === 'velocity' || config.gpgpuGradDriver === 'blackbody')) return false;
  if (spriteFrameChannelActive(config)) return false;
  const nodeGlsl = nodeColorInjection(config)?.glsl;
  if (nodeGlsl && nodeGlsl.includes('vSpeed')) return false;
  return true;
}
/** Point-cloud atlas supply (GS-14 stage 2, 10M
 *  foundation unit 3 = R-A): the draw variant stands
 *  while the atlas key is on. The supply itself (cloud
 *  registered + atlas resolves) gates the per-frame
 *  uAtlasReady drive and the geometry swap, so with the
 *  key on but no supply the variant's fetches keep the
 *  stock grid reads and the grid geometry stays mounted
 *  — no implicit substitution. */
export function pointCloudAtlasVariantOn(config: ParticleConfig): boolean {
  return !!config.gpgpuAttrCloudAtlasEnabled;
}

/** The atlas draw geometry (unit 3 = R-A): one vertex
 *  per cloud point, aTexCoord enumerating the atlas
 *  texel centres in the current drawGeo's writing
 *  (position zeros + texel-centre coordinates), over
 *  the atlas's own width / height instead of the grid's
 *  texSize. The grid drawGeo is never touched. */
export function buildPointCloudAtlasDrawGeometry(atlas: AttrPointCloudAtlas): THREE.BufferGeometry {
  const count = atlas.count;
  const width = atlas.width;
  const height = atlas.height;
  const geo = new THREE.BufferGeometry();
  const coords = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    coords[i * 2]     = ((i % width) + 0.5) / width;
    coords[i * 2 + 1] = (Math.floor(i / width) + 0.5) / height;
  }
  geo.setAttribute('position',  new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geo.setAttribute('aTexCoord', new THREE.BufferAttribute(coords, 2));
  return geo;
}

/** The standing atlas draw assets (unit 3 = R-A): the
 *  resolved atlas, its staged-upload textures and the
 *  atlas draw geometry, plus the staged-upload band
 *  cursor the per-frame sync advances (one band per
 *  frame; band 0 is queued on the first frame the supply
 *  stands, ahead of the textures' first bind). */
export interface PointCloudAtlasDrawAssets {
  atlas: AttrPointCloudAtlas;
  textures: AttrPointCloudAtlasTextures;
  geo: THREE.BufferGeometry;
  nextBand: number;
}

import { AUX_TEX_SIZE, buildAuxDrawFrag, buildAuxDrawVert } from "./gpgpuShaderAux";
import { auxInheritColorActive, auxInheritSlotMixActive, auxLineageColorActive } from "../lib/auxInherit";
import { WW_DRAW_FRAG, WW_DRAW_VERT, WW_TEX_SIZE } from "./gpgpuShaderWhitewater";

export function useGpgpuDrawAssets(config: ParticleConfig, texSize: number) {
  // Colour master switch (Layer 1 WP7 Phase A): the draw
  // variant predicates below read the colour-resolved
  // config, so with the master off the colour variants
  // (rigid cluster colour, aux inheritance colour) can
  // never stand and the draw strings stay the stock ones
  // byte-identically, whatever the individual colour keys
  // say. The resolution touches only colour keys and is
  // the identity while the master is on, so every
  // non-colour predicate is unaffected.
  const drawConfig = resolveColorMaster(config);
  // Splat columns store (Phase C3): subscribed here, ahead
  // of the splat material, because the SH monochrome variant
  // axis (GS-15) follows the stored set's shY presence; the
  // columns assets further below read the same value.
  const splatColumnsSource = useSplatColumns();
  const splatLodDisplay = useSplatLodDisplay();
  // Distance LOD (plan (3) unit S4): while its key is on
  // and a display set built from this source set is
  // published, the assets below consume the display set
  // instead — the source set itself is never replaced,
  // and with the key off this resolves to the source set
  // exactly as before.
  const splatColumns = resolveSplatDisplayColumns(drawConfig, splatColumnsSource, splatLodDisplay);
  // Point-cloud atlas supply (unit 3 = R-A): subscribed
  // here so a cloud registration / replacement re-renders
  // the assets; the atlas resolves only while the key is
  // on, and only for a BIN-form cloud (any other cloud
  // resolves to no supply and the draw stays on the
  // grid). Textures are created in the staged-upload
  // form: the per-frame sync queues band 0 before the
  // first bind and one further band per frame.
  const attrCloud = useAttrPointCloud();
  const atlasSupply = pointCloudAtlasVariantOn(drawConfig) ? resolveAttrCloudAtlas(attrCloud) : null;
  const pointCloudAtlasAssets = useMemo<PointCloudAtlasDrawAssets | null>(() => {
    if (!atlasSupply) return null;
    return {
      atlas: atlasSupply,
      textures: createAttrPointCloudAtlasTextures(atlasSupply, { stagedUpload: true }),
      geo: buildPointCloudAtlasDrawGeometry(atlasSupply),
      nextBand: 0,
    };
  }, [atlasSupply]);
  const drawMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:            { value: null },
      uVelTex:            { value: null },
      uColor:             { value: new THREE.Color(config.gpgpuColor) },
      uSize:              { value: config.gpgpuSize },
      uRingOffsetZ:       { value: 0 },
      uKuramotoEnabled:   { value: config.gpgpuKuramotoEnabled },
      uKuramotoInfluence: { value: config.gpgpuKuramotoInfluence },
      uParticleLifeEnabled: { value: false },
      uParticleLifeSpecies: { value: 4 },
      uTexSizeF:          { value: texSize },
      uOpacity:           { value: config.gpgpuOpacity },
      uVelColorEnabled:   { value: false },
      uVelColorHueMin:    { value: 200 },
      uVelColorHueMax:    { value: 360 },
      uVelColorSaturation:{ value: 0.9 },
      uAgeEnabled:        { value: false },
      uAgeMax:            { value: 8.0 },
      uAgeFadeIn:         { value: 0.1 },
      uAgeFadeOut:        { value: 0.2 },
      uAgeColorEnabled:   { value: false },
      uAgeColorYoung:     { value: new THREE.Color('#00aaff') },
      uAgeColorOld:       { value: new THREE.Color('#ff4400') },
      uAgeSizeEnabled:    { value: false },
      uAgeSizeStart:      { value: 2.0 },
      uAgeSizeEnd:        { value: 0.2 },
      uAgeSizeCurve:      { value: 0 },
      // Phase U: age curves / Layer Maps / sprite image. Defaults are
      // the identity configuration (curves disabled, flat points,
      // amounts 0, no sprite), so the legacy draw is bit-identical.
      uAgeCurveSizeEnabled:    { value: false },
      uAgeCurveSize:           { value: [1, 1, 1, 1, 1] },
      uAgeCurveOpacityEnabled: { value: false },
      uAgeCurveOpacity:        { value: [1, 1, 1, 1, 1] },
      // Age free curves (Grammar 2.0 stage 2, B4): declared
      // in the shaders only in the age-free variant strings;
      // the entries hold the padded identity asset otherwise.
      uAgeCurveSizeFreeT:      { value: [0, 1, 1, 1, 1, 1, 1, 1] },
      uAgeCurveSizeFreeV:      { value: [1, 1, 1, 1, 1, 1, 1, 1] },
      uAgeCurveOpacityFreeT:   { value: [0, 1, 1, 1, 1, 1, 1, 1] },
      uAgeCurveOpacityFreeV:   { value: [1, 1, 1, 1, 1, 1, 1, 1] },
      uMapSizeAmount:          { value: 0 },
      uMapOpacityAmount:       { value: 0 },
      // Phase X: per-property map textures / displacement / mask.
      // All defaults are the inactive configuration (nothing ready,
      // amount 0, mask off), so the legacy draw is bit-identical.
      uMapSizeTex:             { value: null },
      uMapSizeReady:           { value: false },
      uMapOpacityTex:          { value: null },
      uMapOpacityReady:        { value: false },
      uMapDisplaceTex:         { value: null },
      uMapDisplaceReady:       { value: false },
      uMapDisplaceAmount:      { value: 0 },
      uMapDisplaceRadius:      { value: 1 },
      // Noise field map (Phase AY): amounts 0 — both consumers
      // skip the field evaluation and the legacy draw is
      // bit-identical; scale / evolve are inert while they are 0.
      uNoiseMapScale:          { value: 0.01 },
      uNoiseMapEvolve:         { value: 0 },
      uNoiseMapTime:           { value: 0 },
      uNoiseMapSizeAmount:     { value: 0 },
      uNoiseMapDisplaceAmount: { value: 0 },
      // Phase BJ field grammar: perlin (0) / 1 octave — the
      // Phase AY field exactly while the amounts keep it inert.
      uNoiseMapKind:           { value: 0 },
      uNoiseMapOctaves:        { value: 1 },
      uMaskTex:                { value: null },
      uMaskReady:              { value: false },
      uMaskMode:               { value: 0 },
      uMaskThreshold:          { value: 0.5 },
      uMaskInvert:             { value: false },
      uSpriteImageTex:         { value: null },
      uSpriteImageReady:       { value: false },
      // Sprite image colour (#486, C-7): read only by the
      // spriteColor fragment variant; supplied per frame by
      // gpgpuVisualUpdates from the colour bake. Inert
      // defaults (no texture, not ready).
      uSpriteImageColorTex:    { value: null },
      uSpriteImageColorReady:  { value: false },
      // Sprite sheet (Phase AD): 1x1 / age / 12fps / loop — the
      // frame is always 0 and the UV remap is the exact identity,
      // so single-image sprites stay bit-identical.
      uSpriteSheetCols:        { value: 1 },
      uSpriteSheetRows:        { value: 1 },
      uSpriteSheetMode:        { value: 0 },
      uSpriteSheetFps:         { value: 12 },
      uSpriteSheetLoop:        { value: true },
      // Sprite rotation (Phase AX): 0s — the fragment skips the
      // rotation and samples verbatim.
      uSpriteRotInitial:       { value: 0 },
      uSpriteRotSpeed:         { value: 0 },
      uSpriteRotDamping:       { value: 0 },
      uSpriteRotRandom:        { value: 0 },
      // Sprite shading (unit sprite-smoke-shading, candidate
      // A): strength 1 / light (0.5, 0.7) / tex size 1x1 —
      // declared only in the shading variant's fragment; the
      // entries hold the defaults otherwise.
      uSpriteShadeStrength:    { value: 1 },
      uSpriteShadeLightDir:    { value: new THREE.Vector2(0.5, 0.7) },
      uSpriteShadeTexSize:     { value: new THREE.Vector2(1, 1) },
      // 3D light (Phase T): disabled by default; the vertex shader
      // then yields exactly 1.0 and the fragment multiply is the
      // identity, so the legacy draw is bit-identical.
      uLightEnabled:      { value: false },
      uLightPos:          { value: new THREE.Vector3(0, 0, 0) },
      uLightIntensity:    { value: 1 },
      uLightRadius:       { value: 3 },
      uLightConeEnabled:  { value: false },
      uLightConeAngleDeg: { value: 30 },
      uLightConeDir:      { value: new THREE.Vector3(0, -1, 0) },
      // Light units 2-4 (stage 2, E4): inert entries mirroring
      // unit 1's defaults; the light-units variant's shader
      // declares them, the stock shader declares none — writes
      // are guarded in gpgpuVisualUpdates like the Phase Z
      // tunnel block.
      uLight2Enabled:   { value: false },
      uLight2Pos:       { value: new THREE.Vector3(0, 0, 0) },
      uLight2Intensity: { value: 1 },
      uLight2Radius:    { value: 3 },
      uLight3Enabled:   { value: false },
      uLight3Pos:       { value: new THREE.Vector3(0, 0, 0) },
      uLight3Intensity: { value: 1 },
      uLight3Radius:    { value: 3 },
      uLight4Enabled:   { value: false },
      uLight4Pos:       { value: new THREE.Vector3(0, 0, 0) },
      uLight4Intensity: { value: 1 },
      uLight4Radius:    { value: 3 },
      // PBR material (PBR-1): inert entries mirroring the key
      // defaults; only the pbr variant's shader declares them —
      // the per-frame sync in gpgpuVisualUpdates fills them
      // (guarded writes, like the light-units block above).
      uPbrBaseColor:          { value: new THREE.Vector3(...PBR_MATERIAL_DEFAULTS.baseColor) },
      uPbrMetallic:           { value: PBR_MATERIAL_DEFAULTS.metallic },
      uPbrRoughness:          { value: PBR_MATERIAL_DEFAULTS.roughness },
      uPbrSpecularLevel:      { value: PBR_MATERIAL_DEFAULTS.specularLevel },
      uPbrClearcoat:          { value: PBR_MATERIAL_DEFAULTS.clearcoat },
      uPbrClearcoatRoughness: { value: PBR_MATERIAL_DEFAULTS.clearcoatRoughness },
      uPbrSubsurface:         { value: PBR_MATERIAL_DEFAULTS.subsurface },
      uPbrSheen:              { value: PBR_MATERIAL_DEFAULTS.sheen },
      uPbrSheenRoughness:     { value: PBR_MATERIAL_DEFAULTS.sheenRoughness },
      uPbrAnisotropy:         { value: PBR_MATERIAL_DEFAULTS.anisotropy },
      uPbrAnisotropyRotation: { value: PBR_MATERIAL_DEFAULTS.anisotropyRotation },
      uPbrIridescence:        { value: PBR_MATERIAL_DEFAULTS.iridescence },
      uPbrIridescenceIor:     { value: PBR_MATERIAL_DEFAULTS.iridescenceIor },
      uPbrIridescenceThickness: { value: PBR_MATERIAL_DEFAULTS.iridescenceThickness },
      uPbrEnvIntensity:       { value: PBR_MATERIAL_DEFAULTS.envIntensity },
      uPbrLightPos:           { value: new THREE.Vector3(0, 0, 0) },
      uPbrLightIntensity:     { value: 0 },
      uPbrLightRadius:        { value: 3 },
      // Occlusion-map shadow (Phase Z): no bake, strength 0 — the
      // vertex sample yields exactly 1.0, bit-identical legacy.
      uShadowEnabled:     { value: false },
      uShadowStrength:    { value: 0 },
      uShadowMap:         { value: null },
      uShadowReady:       { value: false },
      uShadowExtent:      { value: 1 },
      uShadowHeightScale: { value: 1 },
      // Tunnel occlusion bake (Round 83/84 gap 7): inert
      // entries; the tunnel variant's shader declares them,
      // the stock shader declares none — writes are guarded
      // in gpgpuVisualUpdates like the Phase Z block.
      uShadowTunnelMap:   { value: null },
      uShadowTunnelReady: { value: false },
      // True shadow map (Phase 23, wiring stage 2): no capture
      // yet — texture null, ready 0, and the defaults mirror
      // lib/appStateDefaultGpgpu.ts (bias 0.001, softness 1).
      // These uniforms exist on the material from creation so
      // the per-frame sync never has to add them; the shader
      // variant that declares them is only assembled while
      // gpgpuShadowMapStrength > 0.
      uShadowMapTex:      { value: null },
      uLightViewProj:     { value: new THREE.Matrix4() },
      uShadowMapBias:     { value: 0.001 },
      uShadowMapSoftness: { value: 1 },
      uShadowMapReady:    { value: 0 },
      uShadowMapStrength: { value: 0 },
      uPointShape:        { value: 0 },
      uGradEnabled:       { value: false },
      uGradDriver:        { value: 0 },
      uGradLut:           { value: createGradientLutTextureResolved(config.gpgpuGradStart, config.gpgpuGradMid, config.gpgpuGradEnd, config.gpgpuGradQuarter, config.gpgpuGradThreeQuarter, config.gpgpuGradQuarterPos, config.gpgpuGradThreeQuarterPos, config.gpgpuGradStopPositions, config.gpgpuGradStopColors) },
      // Node colour graph (stage 1): the ramp node's own
      // LUT (same stops as the gradient LUT, own texture so
      // the node path stands on its own); declared in the
      // shader only while a compiled graph uses it.
      uNodeColorLut:      { value: createGradientLutTextureResolved(config.gpgpuGradStart, config.gpgpuGradMid, config.gpgpuGradEnd, config.gpgpuGradQuarter, config.gpgpuGradThreeQuarter, config.gpgpuGradQuarterPos, config.gpgpuGradThreeQuarterPos, config.gpgpuGradStopPositions, config.gpgpuGradStopColors) },
      uGradSpatialScale:  { value: config.gpgpuGradSpatialScale },
      uGradTime:          { value: 0 },
      uGradImageTex:      { value: null },
      uGradImageReady:    { value: false },
      uGradImageScale:    { value: 1 / 300 },
      uSortTex:           { value: null },
      uSortEnabled:       { value: false },
      // Weighted Blended OIT (Wave C, item 6, stage 2): the
      // accumulation variant's entries — declared in the
      // shader only in the oitAccum variant string; the
      // accumulation capture feeds them per frame (centre
      // depth / radius / weight scale / scene depth), the
      // stock draw never reads them. Defaults are inert
      // (mode 0, no depth source, unit scale).
      uOitMode:           { value: 0 },
      uOitCenterDepth:    { value: 0 },
      uOitRadius:         { value: 1 },
      uOitWeightScale:    { value: 1 },
      uOitSceneDepth:     { value: null },
      uOitDepthReady:     { value: 0 },
      uOitCamNear:        { value: 0.1 },
      uOitCamFar:         { value: 10000 },
      uOitResolution:     { value: new THREE.Vector2(1, 1) },
      uOitDepthSoftness:  { value: 0.1 },
      // Named attributes (Phase AK): no texture / drives off is
      // the identity configuration (vAttrBright exactly 1.0), so
      // the legacy draw is bit-identical.
      uAttrTex:           { value: null },
      uLayerMatTexA:      { value: null },
      uLayerMatTexB:      { value: null },
      uLayerMatEnabled:   { value: false },
      uAttrEnabled:       { value: false },
      // Point-cloud atlas supply (GS-14 stage 2, unit 3 =
      // R-A): declared in the shader only in the atlas
      // variant strings; the entries always exist so the
      // scene loop's guarded writes stay uniform (the aux
      // materials' shadow entries' contract). Null /
      // not-ready keeps the stock grid reads exactly.
      uAtlasPosTex:       { value: null },
      uAtlasAttrTex:      { value: null },
      uAtlasReady:        { value: false },
      uAtlasDims:         { value: new THREE.Vector2(4096, 1) },
      uAtlasWorldScale:   { value: 1 },
      uAttrSizeSlot:      { value: -1 },
      uAttrSizeAmount:    { value: 1 },
      uAttrBrightSlot:    { value: -1 },
      uAttrBrightAmount:  { value: 1 },
      // Colour drive (Phase CL): disabled / slots -1 leaves
      // vAttrColor at exactly vec3(1.0).
      uAttrColorEnabled:  { value: false },
      uAttrColorSlotR:    { value: -1 },
      uAttrColorSlotG:    { value: -1 },
      uAttrColorSlotB:    { value: -1 },
      // Group colour gating (Phase DG): off leaves the colour
      // drive exactly as Phase CL resolved it.
      uGroupColorEnabled: { value: false },
      uGmTex0: { value: null },
      uGmTex1: { value: null },
      uGmTex2: { value: null },
      uGmMaskTex: { value: null },
      uGmEnabled: { value: false },
      uGroupSlot:    { value: 0 },
      uGroupMode:    { value: 1 },
      uGroupLow:     { value: 0.25 },
      uGroupHigh:    { value: 0.75 },
      uGroupInvert:  { value: false },
      // Group display rules (family 7 remainder): off and
      // unbound while no group authors a display rule, so
      // the legacy draw is untouched.
      uGroupDisplayEnabled: { value: false },
      uGroupDisplayTex:     { value: null },
      // Density compensation (Phase DN): off / target 0.5 /
      // count and viewport are inert placeholders until the
      // per-frame sync supplies the real values; off keeps the
      // legacy draw bit-identical.
      uVellumCrackEnabled: { value: false },
      uVellumStateTex:     { value: null },
      uVellumMode:         { value: 0 },
      // Rigid cluster colouring (Phase 20 stage 1): supply off /
      // no textures is the identity configuration — the vertex
      // leaves vClusterOn at 0 and the fragment keeps the
      // legacy base colour.
      uClusterColorEnabled:  { value: false },
      uClusterCellTex:       { value: null },
      uClusterColorLutTex:   { value: null },
      uDensityCompEnabled: { value: false },
      uDensityTarget:      { value: 0.5 },
      uDensityCount:       { value: texSize * texSize },
      uViewportSizePx:     { value: new THREE.Vector2(1, 1) },
      // Live display action (Grammar 2.0 1C): supply off /
      // no texture is the identity configuration — the
      // vertex never applies the REP .a size override.
      uRuleLiveTex:            { value: null },
      uRuleLiveDisplayEnabled: { value: false },
      // Rule pose (RULE-POSE): declared in the shader only
      // in the pose variant string; the entries are inert
      // otherwise. syncVisualUniforms binds the fx pass's
      // carrier texture per frame.
      uRuleVelFxTex:           { value: null },
      uRulePoseEnabled:        { value: false },
      // Merged supply (stage 2 texture-unit follow-up): the
      // display read's y scale, declared only in the merged
      // display variant; inert otherwise.
      uLiveTexYScale:          { value: 1 },
      // Spin channel (Grammar 2.0 stage 2, B3): declared in
      // the shader only in the spin variant string; the entry
      // is inert otherwise. syncVisualUniforms binds the spin
      // pass's latest texture per frame.
      uSpinTex:                { value: null },
      // Sprite frame channel (Limit plan stage 4, S3):
      // declared in the shader only in the channel variant
      // string; the entries are inert otherwise (defaults =
      // ageRatio / no slot / range 1).
      uSpriteFrameChannel:     { value: 0 },
      uSpriteFrameSlot:        { value: -1 },
      uSpriteFrameRange:       { value: 1 },
      // Streaklet type (U7-7 M stage 2): declared in the shader
      // only in the streaklet variant string; inert otherwise.
      uStreakletSize:          { value: normalizeStreakletSize(config.gpgpuStreakletSize) },
    },
    vertexShader: buildDrawVert({ vellumCrack: vellumCrackVariantOn(drawConfig), clusterColor: rigidClusterColorVariantOn(drawConfig), shadowMap: shadowMapVariantOn(drawConfig), shadowTunnel: shadowTunnelVariantOn(drawConfig), ruleDisplay: liveRuleDisplayVariantOn(drawConfig), groupDisplay: groupDisplayVariantOn(drawConfig), ruleDisplayMerged: mergedSupplyActive(drawConfig, texSize), rulePose: rulePoseVariantOn(drawConfig), lightUnits: lightUnitsVariantOn(drawConfig), spinChannel: spinChannelVariantOn(drawConfig), spriteFrameChannel: spriteFrameChannelVariantOn(drawConfig), ageFreeSize: ageFreeSizeVariantOn(drawConfig), groupMaterials: groupMaterialVariantOn(drawConfig), noSeedVarying: noSeedVaryingVariantOn(drawConfig), noLightShadowVaryings: noLightShadowVaryingsVariantOn(drawConfig), noAgeVaryings: noAgeVaryingsVariantOn(drawConfig), noSpeedFetch: noSpeedFetchVariantOn(drawConfig), pointCloudAtlas: pointCloudAtlasVariantOn(drawConfig), fieldGenGlsl: fieldGenInjection(drawConfig) ?? undefined, layerMat: layerMatVariantOn(drawConfig), streaklet: streakletSelected(drawConfig) }),
    fragmentShader: buildDrawFrag({ vellumCrack: vellumCrackVariantOn(drawConfig), clusterColor: rigidClusterColorVariantOn(drawConfig), shadowMap: shadowMapVariantOn(drawConfig), spinChannel: spinChannelVariantOn(drawConfig), rulePose: rulePoseVariantOn(drawConfig), spriteFrameChannel: spriteFrameChannelVariantOn(drawConfig), spriteShading: spriteShadingVariantOn(drawConfig), spriteColor: spriteColorVariantOn(drawConfig), ageFreeOpacity: ageFreeOpacityVariantOn(drawConfig), noSeedVarying: noSeedVaryingVariantOn(drawConfig), noLightShadowVaryings: noLightShadowVaryingsVariantOn(drawConfig), noAgeVaryings: noAgeVaryingsVariantOn(drawConfig), nodeColorGlsl: nodeColorInjection(drawConfig)?.glsl, nodeMetallic: nodeColorInjection(drawConfig)?.hasMetallic, nodeRoughness: nodeColorInjection(drawConfig)?.hasRoughness, fieldGenGlsl: fieldGenInjection(drawConfig) ?? undefined, pointCloudAtlas: pointCloudAtlasVariantOn(drawConfig), pbr: pbrVariantOn(drawConfig), groupMaterials: groupMaterialVariantOn(drawConfig), layerMat: layerMatVariantOn(drawConfig) }),
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  // Weighted Blended OIT accumulation variant (Wave C, item
  // 6, stage 2 — K6-4): a second points material carrying the
  // oitAccum strings and SHARING drawMat's uniform dictionary
  // object, so every per-frame binding the scene loop writes
  // into drawMat (position / velocity / colour / sort / …)
  // is exactly what the accumulation draw reads; the capture
  // adds only the OIT entries and switches the blending per
  // pass. Never mounted in the scene graph — the accumulation
  // capture draws it in its private scene while the OIT key
  // stands, and the main draw is hidden on exactly those
  // frames (lib/oitComposite.ts). Its variant strings follow
  // drawMat's through the variant effect below.
  const oitPointsMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: drawMat.uniforms,
    vertexShader: buildDrawVert({ vellumCrack: vellumCrackVariantOn(drawConfig), clusterColor: rigidClusterColorVariantOn(drawConfig), shadowMap: shadowMapVariantOn(drawConfig), shadowTunnel: shadowTunnelVariantOn(drawConfig), ruleDisplay: liveRuleDisplayVariantOn(drawConfig), groupDisplay: groupDisplayVariantOn(drawConfig), ruleDisplayMerged: mergedSupplyActive(drawConfig, texSize), rulePose: rulePoseVariantOn(drawConfig), lightUnits: lightUnitsVariantOn(drawConfig), spinChannel: spinChannelVariantOn(drawConfig), spriteFrameChannel: spriteFrameChannelVariantOn(drawConfig), ageFreeSize: ageFreeSizeVariantOn(drawConfig), groupMaterials: groupMaterialVariantOn(drawConfig), noSeedVarying: noSeedVaryingVariantOn(drawConfig), noLightShadowVaryings: noLightShadowVaryingsVariantOn(drawConfig), noAgeVaryings: noAgeVaryingsVariantOn(drawConfig), noSpeedFetch: noSpeedFetchVariantOn(drawConfig), pointCloudAtlas: pointCloudAtlasVariantOn(drawConfig), fieldGenGlsl: fieldGenInjection(drawConfig) ?? undefined, layerMat: layerMatVariantOn(drawConfig), streaklet: streakletSelected(drawConfig), oitAccum: true }),
    fragmentShader: buildDrawFrag({ vellumCrack: vellumCrackVariantOn(drawConfig), clusterColor: rigidClusterColorVariantOn(drawConfig), shadowMap: shadowMapVariantOn(drawConfig), spinChannel: spinChannelVariantOn(drawConfig), rulePose: rulePoseVariantOn(drawConfig), spriteFrameChannel: spriteFrameChannelVariantOn(drawConfig), spriteShading: spriteShadingVariantOn(drawConfig), spriteColor: spriteColorVariantOn(drawConfig), ageFreeOpacity: ageFreeOpacityVariantOn(drawConfig), noSeedVarying: noSeedVaryingVariantOn(drawConfig), noLightShadowVaryings: noLightShadowVaryingsVariantOn(drawConfig), noAgeVaryings: noAgeVaryingsVariantOn(drawConfig), nodeColorGlsl: nodeColorInjection(drawConfig)?.glsl, nodeMetallic: nodeColorInjection(drawConfig)?.hasMetallic, nodeRoughness: nodeColorInjection(drawConfig)?.hasRoughness, fieldGenGlsl: fieldGenInjection(drawConfig) ?? undefined, pointCloudAtlas: pointCloudAtlasVariantOn(drawConfig), pbr: pbrVariantOn(drawConfig), groupMaterials: groupMaterialVariantOn(drawConfig), layerMat: layerMatVariantOn(drawConfig), oitAccum: true }),
    transparent: true, depthWrite: false,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  // Phase 19 gate fix: swap the draw strings when either
  // variant condition flips (creation already used the initial
  // config's variants). Phase 20 stage 1: the cluster colour
  // variant joins the same swap. Phase 23 stage 2: the
  // shadow-map variant joins it too (its predicate is the
  // strength's sign, not its value, so dragging the slider
  // while positive does not recompile).
  const drawVariantRef = useRef({
    crack: vellumCrackVariantOn(drawConfig),
    cluster: rigidClusterColorVariantOn(drawConfig),
    shadowMap: shadowMapVariantOn(drawConfig),
    shadowTunnel: shadowTunnelVariantOn(drawConfig),
    ruleDisplay: liveRuleDisplayVariantOn(drawConfig), groupDisplay: groupDisplayVariantOn(drawConfig),
    ruleDisplayMerged: mergedSupplyActive(drawConfig, texSize),
    rulePose: rulePoseVariantOn(drawConfig),
    lightUnits: lightUnitsVariantOn(drawConfig),
    spinChannel: spinChannelVariantOn(drawConfig),
    spriteFrameChannel: spriteFrameChannelVariantOn(drawConfig),
    spriteShading: spriteShadingVariantOn(drawConfig),
    spriteColor: spriteColorVariantOn(drawConfig),
    ageFreeSize: ageFreeSizeVariantOn(drawConfig), noSeedVarying: noSeedVaryingVariantOn(drawConfig), noLightShadowVaryings: noLightShadowVaryingsVariantOn(drawConfig), noAgeVaryings: noAgeVaryingsVariantOn(drawConfig),
    noSpeedFetch: noSpeedFetchVariantOn(drawConfig),
    pointCloudAtlas: pointCloudAtlasVariantOn(drawConfig),
    ageFreeOpacity: ageFreeOpacityVariantOn(drawConfig),
    nodeColorGlsl: nodeColorInjection(drawConfig)?.glsl ?? null,
    fieldGenGlsl: fieldGenInjection(drawConfig),
    pbr: pbrVariantOn(drawConfig),
    gm: groupMaterialVariantOn(drawConfig),
    layerMat: layerMatVariantOn(drawConfig),
    streaklet: streakletSelected(drawConfig),
  });
  useEffect(() => {
    const crack = vellumCrackVariantOn(drawConfig);
    const cluster = rigidClusterColorVariantOn(drawConfig);
    const shadowMap = shadowMapVariantOn(drawConfig);
    const shadowTunnel = shadowTunnelVariantOn(drawConfig);
    const ruleDisplay = liveRuleDisplayVariantOn(drawConfig);
    const ruleDisplayMerged = mergedSupplyActive(drawConfig, texSize);
    const groupDisplay = groupDisplayVariantOn(drawConfig);
    const rulePose = rulePoseVariantOn(drawConfig);
    const lightUnits = lightUnitsVariantOn(drawConfig);
    const spinChannel = spinChannelVariantOn(drawConfig);
    const spriteFrameChannel = spriteFrameChannelVariantOn(drawConfig);
    const spriteShading = spriteShadingVariantOn(drawConfig);
    const spriteColor = spriteColorVariantOn(drawConfig);
    const ageFreeSize = ageFreeSizeVariantOn(drawConfig);
    const noSeedVarying = noSeedVaryingVariantOn(drawConfig);
    const noLightShadowVaryings = noLightShadowVaryingsVariantOn(drawConfig);
    const noAgeVaryings = noAgeVaryingsVariantOn(drawConfig);
    const noSpeedFetch = noSpeedFetchVariantOn(drawConfig);
    const pointCloudAtlas = pointCloudAtlasVariantOn(drawConfig);
    const ageFreeOpacity = ageFreeOpacityVariantOn(drawConfig);
    const nodeInj = nodeColorInjection(drawConfig);
    const nodeColorGlsl = nodeInj?.glsl ?? null;
    const nodeMetallic = !!nodeInj?.hasMetallic;
    const nodeRoughness = !!nodeInj?.hasRoughness;
    const fieldGenGlsl = fieldGenInjection(drawConfig);
    const pbr = pbrVariantOn(drawConfig);
    const gm = groupMaterialVariantOn(drawConfig);
    const layerMat = layerMatVariantOn(drawConfig);
    const streaklet = streakletSelected(drawConfig);
    if (drawVariantRef.current.crack === crack && drawVariantRef.current.cluster === cluster && drawVariantRef.current.shadowMap === shadowMap && drawVariantRef.current.shadowTunnel === shadowTunnel && drawVariantRef.current.ruleDisplay === ruleDisplay && drawVariantRef.current.ruleDisplayMerged === ruleDisplayMerged && drawVariantRef.current.groupDisplay === groupDisplay && drawVariantRef.current.rulePose === rulePose && drawVariantRef.current.lightUnits === lightUnits && drawVariantRef.current.spinChannel === spinChannel && drawVariantRef.current.spriteFrameChannel === spriteFrameChannel && drawVariantRef.current.spriteShading === spriteShading && drawVariantRef.current.spriteColor === spriteColor && drawVariantRef.current.ageFreeSize === ageFreeSize && drawVariantRef.current.noSeedVarying === noSeedVarying && drawVariantRef.current.noLightShadowVaryings === noLightShadowVaryings && drawVariantRef.current.noAgeVaryings === noAgeVaryings && drawVariantRef.current.noSpeedFetch === noSpeedFetch && drawVariantRef.current.pointCloudAtlas === pointCloudAtlas && drawVariantRef.current.ageFreeOpacity === ageFreeOpacity && drawVariantRef.current.nodeColorGlsl === nodeColorGlsl && drawVariantRef.current.fieldGenGlsl === fieldGenGlsl && drawVariantRef.current.pbr === pbr && drawVariantRef.current.gm === gm && drawVariantRef.current.layerMat === layerMat && drawVariantRef.current.streaklet === streaklet) return;
    drawVariantRef.current = { streaklet, crack, cluster, shadowMap, shadowTunnel, ruleDisplay, ruleDisplayMerged, groupDisplay, rulePose, lightUnits, spinChannel, spriteFrameChannel, spriteShading, spriteColor, ageFreeSize, noSpeedFetch, pointCloudAtlas, noSeedVarying, noLightShadowVaryings, noAgeVaryings, ageFreeOpacity, nodeColorGlsl, fieldGenGlsl, pbr, gm, layerMat };
    drawMat.vertexShader = buildDrawVert({ vellumCrack: crack, clusterColor: cluster, shadowMap, shadowTunnel, ruleDisplay, ruleDisplayMerged, groupDisplay, rulePose, lightUnits, spinChannel, spriteFrameChannel, ageFreeSize, groupMaterials: gm, noSpeedFetch, noSeedVarying, noLightShadowVaryings, noAgeVaryings, fieldGenGlsl: fieldGenGlsl ?? undefined, pointCloudAtlas, layerMat, streaklet });
    drawMat.fragmentShader = buildDrawFrag({ vellumCrack: crack, clusterColor: cluster, shadowMap, spinChannel, rulePose, spriteFrameChannel, spriteShading, spriteColor, ageFreeOpacity, nodeColorGlsl: nodeColorGlsl ?? undefined, nodeMetallic, nodeRoughness, noSeedVarying, noLightShadowVaryings, noAgeVaryings, fieldGenGlsl: fieldGenGlsl ?? undefined, pointCloudAtlas, pbr, groupMaterials: gm, layerMat });
    drawMat.needsUpdate = true;
    // OIT accumulation variant (stage 2): the same flag set
    // plus oitAccum, rebuilt in lockstep so the accumulation
    // draw never drifts from the main draw's variant.
    oitPointsMat.vertexShader = buildDrawVert({ vellumCrack: crack, clusterColor: cluster, shadowMap, shadowTunnel, ruleDisplay, ruleDisplayMerged, groupDisplay, rulePose, lightUnits, spinChannel, spriteFrameChannel, ageFreeSize, groupMaterials: gm, noSpeedFetch, noSeedVarying, noLightShadowVaryings, noAgeVaryings, fieldGenGlsl: fieldGenGlsl ?? undefined, pointCloudAtlas, layerMat, streaklet, oitAccum: true });
    oitPointsMat.fragmentShader = buildDrawFrag({ vellumCrack: crack, clusterColor: cluster, shadowMap, spinChannel, rulePose, spriteFrameChannel, spriteShading, spriteColor, ageFreeOpacity, nodeColorGlsl: nodeColorGlsl ?? undefined, nodeMetallic, nodeRoughness, noSeedVarying, noLightShadowVaryings, noAgeVaryings, fieldGenGlsl: fieldGenGlsl ?? undefined, pointCloudAtlas, pbr, groupMaterials: gm, layerMat, oitAccum: true });
    oitPointsMat.needsUpdate = true;
  }, [config.gpgpuVellumEnabled, config.gpgpuVellumTearGap, config.gpgpuVellumTear, config.gpgpuRigidClusterColorEnabled, config.gpgpuColorMasterEnabled, config.gpgpuRigidEnabled, config.gpgpuShadowMapStrength, config.gpgpuTerrainMeshTunnel, config.gpgpuShadowEnabled, config.gpgpuShadowStrength, config.gpgpuParticleRulesLive, config.gpgpuLifecycle, config.gpgpuAttrNames, config.gpgpuAttrNames2, config.gpgpuPipelineGraph, config.gpgpuSteerSeekPath, config.gpgpuEmitters, config.gpgpuCurveAssets, config.gpgpuFieldInstances, config.gpgpuFieldLayers, config.gpgpuSteerSeekPaths, config.gpgpuSteerSeekPathSvg, config.gpgpuPredationEnabled, config.gpgpuPredationOutcome, config.gpgpuPredationStrike, config.gpgpuPredationStrikeFrames, config.gpgpuPredationGraceSeconds, config.gpgpuGroupsData, config.gpgpuLight2Enabled, config.gpgpuLight3Enabled, config.gpgpuLight4Enabled, config.gpgpuSpinEnabled, config.gpgpuSpriteFrameMode, config.gpgpuSpriteShadeEnabled, config.gpgpuAgeCurveSizeEnabled, config.gpgpuAgeCurveSizeFreeEnabled, config.gpgpuAgeCurveOpacityEnabled, config.gpgpuAgeCurveOpacityFreeEnabled, config.gpgpuVelColorEnabled, config.gpgpuGradEnabled, config.gpgpuGradDriver, config.gpgpuLightEnabled, config.gpgpuAgeEnabled, config.gpgpuAgeColorEnabled, config.gpgpuSpriteRotInitial, config.gpgpuSpriteRotSpeed, config.gpgpuSpriteImage, config.gpgpuPointShape, config.gpgpuNodeColorEnabled, config.gpgpuNodeColorGraph, config.gpgpuFieldGen, config.gpgpuFlowForceEnabled, config.gpgpuPbrEnabled, config.gpgpuPbrTarget, config.gpgpuMaterialLayers, config.gpgpuParticleMaterials, config.gpgpuGeomMode, config.gpgpuAttrCloudAtlasEnabled, drawMat, oitPointsMat]);

  const drawGeo = useMemo(() => {
    const count = texSize * texSize;
    const geo = new THREE.BufferGeometry();
    const coords = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      coords[i * 2]     = ((i % texSize) + 0.5) / texSize;
      coords[i * 2 + 1] = (Math.floor(i / texSize) + 0.5) / texSize;
    }
    geo.setAttribute('position',  new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geo.setAttribute('aTexCoord', new THREE.BufferAttribute(coords, 2));
    return geo;
  }, [texSize]);

  // Streaklet type (U7-7 M stage 2): the main points draw's
  // geometry while the type is selected — over the atlas points
  // when that supply stands, over the grid otherwise. Null for
  // every other type, so the default mounts drawGeo as before.
  const streakletSource = pointCloudAtlasAssets ? pointCloudAtlasAssets.geo : drawGeo;
  const streakletGeo = useMemo(
    () => (config.gpgpuGeomMode === 'streaklet'
      ? buildStreakletDrawGeometry(streakletSource, config.gpgpuStreakletCount, config.gpgpuStreakletSeed)
      : null),
    [config.gpgpuGeomMode, streakletSource, config.gpgpuStreakletCount, config.gpgpuStreakletSeed],
  );
  useEffect(() => () => {
    streakletGeo?.dispose();
  }, [streakletGeo]);

  const streakGeo = useMemo(() => {
    const count = texSize * texSize;
    const geo   = new THREE.BufferGeometry();
    const coords = new Float32Array(count * 4);
    const ends   = new Float32Array(count * 2);
    const pos    = new Float32Array(count * 6);
    for (let i = 0; i < count; i++) {
      const u = ((i % texSize) + 0.5) / texSize;
      const v = (Math.floor(i / texSize) + 0.5) / texSize;
      coords[i*4+0] = u; coords[i*4+1] = v;
      coords[i*4+2] = u; coords[i*4+3] = v;
      ends[i*2+0] = 0; ends[i*2+1] = 1;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aTexCoord', new THREE.BufferAttribute(coords, 2));
    geo.setAttribute('aIsEnd',    new THREE.BufferAttribute(ends, 1));
    return geo;
  }, [texSize]);

  const streakMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uPosTex:       { value: null },
      uVelTex:       { value: null },
      uColor:        { value: new THREE.Color(config.gpgpuColor) },
      uOpacity:      { value: 0.6 },
      uStreakLength: { value: 15.0 },
      uRingOffsetZ:  { value: 0 },
      uAgeEnabled:   { value: false },
      uAgeMax:       { value: 8.0 },
      uAgeFadeIn:    { value: 0.1 },
      uAgeFadeOut:   { value: 0.2 },
    },
    vertexShader: STREAK_VERT, fragmentShader: STREAK_FRAG,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  // Aux event pool draw (B3): fixed 128x128 grid, independent of the
  // main texSize. Uniforms are pointed at the aux ping-pong outputs by
  // the scene loop each frame the aux passes run.
  const auxDrawMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uAuxPosTex: { value: null },
      uAuxVelTex: { value: null },
      uColor:     { value: new THREE.Color(config.gpgpuColor) },
      uOpacity:   { value: config.gpgpuOpacity },
      uAuxSize:   { value: config.gpgpuAuxSize },
      // True shadow map (Phase 30 stage 3): the uniform entries
      // always exist on the aux materials (the stock shaders
      // declare none of them); the scene loop syncs them from
      // the shared store with guarded writes, and the variant
      // strings are swapped when the strength's sign flips —
      // the same contract as the points / geom receivers.
      uShadowMapTex: { value: null },
      uLightViewProj: { value: new THREE.Matrix4() },
      uShadowMapBias: { value: 0.001 },
      uShadowMapSoftness: { value: 1 },
      uShadowMapReady: { value: 0 },
      uShadowMapStrength: { value: 0 },
      // Spawn inheritance (1D-1): declared in the shader
      // only in the inherit variant; the scene loop points
      // uAuxInheritTex at this level's inheritance target
      // and syncs the mix per frame (guarded writes).
      uAuxInheritTex: { value: null },
      uAuxInheritColor: { value: 0 },
      // Slot inheritance rates (GS-03 gap 2): declared in
      // the shader only in the slotMix variant; the scene
      // loop syncs the three rates per frame (guarded).
      uAuxInheritSlotMix: { value: new THREE.Vector3(1, 1, 1) },
      // Lineage cohort colour (GS-03 consumer side, A5):
      // declared in the shader only in the lineage variant;
      // the scene loop points uAuxLineageTex at this level's
      // lineage target and syncs the mix per frame (guarded).
      uAuxLineageTex: { value: null },
      uAuxLineageColor: { value: 0 },
    },
    vertexShader: buildAuxDrawVert({ shadowMap: shadowMapVariantOn(drawConfig), inherit: auxInheritColorActive(drawConfig), slotMix: auxInheritSlotMixActive(drawConfig), lineage: auxLineageColorActive(drawConfig) }), fragmentShader: buildAuxDrawFrag({ shadowMap: shadowMapVariantOn(drawConfig), inherit: auxInheritColorActive(drawConfig), lineage: auxLineageColorActive(drawConfig) }),
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  // Aux chain draw (Phase W1): levels 2 and 3 share the level-1
  // draw shaders and geometry; each level gets its own material so
  // its colour / size / textures resolve independently. Uniforms are
  // pointed at the chain ping-pong outputs by the scene loop on the
  // frames the chain passes run.
  const aux2DrawMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uAuxPosTex: { value: null },
      uAuxVelTex: { value: null },
      uColor:     { value: new THREE.Color(config.gpgpuColor) },
      uOpacity:   { value: config.gpgpuOpacity },
      uAuxSize:   { value: config.gpgpuAux2Size },
      // True shadow map (Phase 30 stage 3): the uniform entries
      // always exist on the aux materials (the stock shaders
      // declare none of them); the scene loop syncs them from
      // the shared store with guarded writes, and the variant
      // strings are swapped when the strength's sign flips —
      // the same contract as the points / geom receivers.
      uShadowMapTex: { value: null },
      uLightViewProj: { value: new THREE.Matrix4() },
      uShadowMapBias: { value: 0.001 },
      uShadowMapSoftness: { value: 1 },
      uShadowMapReady: { value: 0 },
      uShadowMapStrength: { value: 0 },
      // Spawn inheritance (1D-1): declared in the shader
      // only in the inherit variant; the scene loop points
      // uAuxInheritTex at this level's inheritance target
      // and syncs the mix per frame (guarded writes).
      uAuxInheritTex: { value: null },
      uAuxInheritColor: { value: 0 },
      // Slot inheritance rates (GS-03 gap 2): see auxDrawMat.
      uAuxInheritSlotMix: { value: new THREE.Vector3(1, 1, 1) },
      // Lineage cohort colour (GS-03 consumer side, A5): see auxDrawMat.
      uAuxLineageTex: { value: null },
      uAuxLineageColor: { value: 0 },
    },
    vertexShader: buildAuxDrawVert({ shadowMap: shadowMapVariantOn(drawConfig), inherit: auxInheritColorActive(drawConfig), slotMix: auxInheritSlotMixActive(drawConfig), lineage: auxLineageColorActive(drawConfig) }), fragmentShader: buildAuxDrawFrag({ shadowMap: shadowMapVariantOn(drawConfig), inherit: auxInheritColorActive(drawConfig), lineage: auxLineageColorActive(drawConfig) }),
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  const aux3DrawMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uAuxPosTex: { value: null },
      uAuxVelTex: { value: null },
      uColor:     { value: new THREE.Color(config.gpgpuColor) },
      uOpacity:   { value: config.gpgpuOpacity },
      uAuxSize:   { value: config.gpgpuAux2Size },
      // True shadow map (Phase 30 stage 3): the uniform entries
      // always exist on the aux materials (the stock shaders
      // declare none of them); the scene loop syncs them from
      // the shared store with guarded writes, and the variant
      // strings are swapped when the strength's sign flips —
      // the same contract as the points / geom receivers.
      uShadowMapTex: { value: null },
      uLightViewProj: { value: new THREE.Matrix4() },
      uShadowMapBias: { value: 0.001 },
      uShadowMapSoftness: { value: 1 },
      uShadowMapReady: { value: 0 },
      uShadowMapStrength: { value: 0 },
      // Spawn inheritance (1D-1): declared in the shader
      // only in the inherit variant; the scene loop points
      // uAuxInheritTex at this level's inheritance target
      // and syncs the mix per frame (guarded writes).
      uAuxInheritTex: { value: null },
      uAuxInheritColor: { value: 0 },
      // Slot inheritance rates (GS-03 gap 2): see auxDrawMat.
      uAuxInheritSlotMix: { value: new THREE.Vector3(1, 1, 1) },
      // Lineage cohort colour (GS-03 consumer side, A5): see auxDrawMat.
      uAuxLineageTex: { value: null },
      uAuxLineageColor: { value: 0 },
    },
    vertexShader: buildAuxDrawVert({ shadowMap: shadowMapVariantOn(drawConfig), inherit: auxInheritColorActive(drawConfig), slotMix: auxInheritSlotMixActive(drawConfig), lineage: auxLineageColorActive(drawConfig) }), fragmentShader: buildAuxDrawFrag({ shadowMap: shadowMapVariantOn(drawConfig), inherit: auxInheritColorActive(drawConfig), lineage: auxLineageColorActive(drawConfig) }),
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  // Phase 30 stage 3: swap the aux draw strings when the
  // shadow-map variant condition flips (creation already used
  // the initial config's variant). All three aux levels share
  // the draw shaders, so all three materials swap together.
  // Slice 1D-1: the inheritance variant condition (inheritance
  // on + colour mix above 0) swaps through the same effect.
  // GS-03 gap 2: the slotMix condition (the inherit variant
  // stands AND at least one slot rate differs from 1) swaps
  // the vertex string through the same effect; at the rates'
  // default the condition is false and the strings are the
  // pre-gap-2 ones byte-for-byte.
  // GS-03 consumer side (A5): the lineage condition (the
  // lineage texture stands AND the cohort colour mix is
  // above 0) swaps both strings through the same effect; at
  // the mix's default the condition is false and the strings
  // stay the stock ones.
  const auxVariantRef = useRef({
    shadowMap: shadowMapVariantOn(drawConfig),
    inherit: auxInheritColorActive(drawConfig),
    slotMix: auxInheritSlotMixActive(drawConfig),
    lineage: auxLineageColorActive(drawConfig),
  });
  useEffect(() => {
    const shadowMap = shadowMapVariantOn(drawConfig);
    const inherit = auxInheritColorActive(drawConfig);
    const slotMix = auxInheritSlotMixActive(drawConfig);
    const lineage = auxLineageColorActive(drawConfig);
    if (auxVariantRef.current.shadowMap === shadowMap
      && auxVariantRef.current.inherit === inherit
      && auxVariantRef.current.slotMix === slotMix
      && auxVariantRef.current.lineage === lineage) return;
    auxVariantRef.current = { shadowMap, inherit, slotMix, lineage };
    for (const m of [auxDrawMat, aux2DrawMat, aux3DrawMat]) {
      m.vertexShader = buildAuxDrawVert({ shadowMap, inherit, slotMix, lineage });
      m.fragmentShader = buildAuxDrawFrag({ shadowMap, inherit, lineage });
      m.needsUpdate = true;
    }
  }, [config.gpgpuShadowMapStrength, config.gpgpuAuxInheritSlots, config.gpgpuAuxInheritColor, config.gpgpuAuxInheritSlot0Mix, config.gpgpuAuxInheritSlot1Mix, config.gpgpuAuxInheritSlot2Mix, config.gpgpuAuxLineageEnabled, config.gpgpuAuxLineageColor, config.gpgpuColorMasterEnabled, auxDrawMat, aux2DrawMat, aux3DrawMat]);

  const auxDrawGeo = useMemo(() => {
    const count = AUX_TEX_SIZE * AUX_TEX_SIZE;
    const geo = new THREE.BufferGeometry();
    const coords = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      coords[i * 2]     = ((i % AUX_TEX_SIZE) + 0.5) / AUX_TEX_SIZE;
      coords[i * 2 + 1] = (Math.floor(i / AUX_TEX_SIZE) + 0.5) / AUX_TEX_SIZE;
    }
    geo.setAttribute('position',  new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geo.setAttribute('aTexCoord', new THREE.BufferAttribute(coords, 2));
    return geo;
  }, []);

  // Whitewater draw (Phase BC): fixed 64x64 grid, foam white by
  // definition (a near-white with a hint of the water's grey-blue;
  // not a key — whitewater's colour is its identity, its amount /
  // life / size are the keys). Uniforms are pointed at the foam
  // ping-pong outputs by the scene loop each frame the foam
  // passes run.
  const wwDrawMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uWwPosTex: { value: null },
      uWwVelTex: { value: null },
      uColor:    { value: new THREE.Color('#eef4f5') },
      uOpacity:  { value: config.gpgpuOpacity },
      uWwSize:   { value: config.gpgpuWhitewaterSize },
    },
    vertexShader: WW_DRAW_VERT, fragmentShader: WW_DRAW_FRAG,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  const wwDrawGeo = useMemo(() => {
    const count = WW_TEX_SIZE * WW_TEX_SIZE;
    const geo = new THREE.BufferGeometry();
    const coords = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      coords[i * 2]     = ((i % WW_TEX_SIZE) + 0.5) / WW_TEX_SIZE;
      coords[i * 2 + 1] = (Math.floor(i / WW_TEX_SIZE) + 0.5) / WW_TEX_SIZE;
    }
    geo.setAttribute('position',  new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geo.setAttribute('aTexCoord', new THREE.BufferAttribute(coords, 2));
    return geo;
  }, []);

  // Whitewater separation draws (#465): the splash and mist
  // pools draw through the foam draw shaders (same points
  // idiom, same 64x64 texcoord geometry — wwDrawGeo is shared)
  // with their own colours and size keys. Splash is a bright
  // near-white (detached droplets catch the light); mist is a
  // pale grey, drawn larger and fainter (its opacity is scaled
  // in the scene loop's uniform sync). Both materials stay
  // unbound until the separation passes run.
  const wwsDrawMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uWwPosTex: { value: null },
      uWwVelTex: { value: null },
      uColor:    { value: new THREE.Color('#f7fdff') },
      uOpacity:  { value: config.gpgpuOpacity },
      uWwSize:   { value: config.gpgpuWhitewaterSplashSize },
    },
    vertexShader: WW_DRAW_VERT, fragmentShader: WW_DRAW_FRAG,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  const wwmDrawMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uWwPosTex: { value: null },
      uWwVelTex: { value: null },
      uColor:    { value: new THREE.Color('#dfe7ea') },
      uOpacity:  { value: config.gpgpuOpacity },
      uWwSize:   { value: config.gpgpuWhitewaterMistSize },
    },
    vertexShader: WW_DRAW_VERT, fragmentShader: WW_DRAW_FRAG,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  // Whitewater groups draws (U4-5): the bubble and spray pools
  // draw through the same foam draw shaders and the shared
  // wwDrawGeo, with their own colours and size keys. Bubbles
  // are a pale blue-grey read through the liquid; spray is the
  // brightest white (an airborne jet catching the light). Both
  // materials stay unbound until the groups passes run.
  const wwbDrawMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uWwPosTex: { value: null },
      uWwVelTex: { value: null },
      uColor:    { value: new THREE.Color('#b9d9e2') },
      uOpacity:  { value: config.gpgpuOpacity },
      uWwSize:   { value: config.gpgpuWhitewaterBubbleSize },
    },
    vertexShader: WW_DRAW_VERT, fragmentShader: WW_DRAW_FRAG,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  const wwrDrawMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: {
      uWwPosTex: { value: null },
      uWwVelTex: { value: null },
      uColor:    { value: new THREE.Color('#ffffff') },
      uOpacity:  { value: config.gpgpuOpacity },
      uWwSize:   { value: config.gpgpuWhitewaterSpraySize },
    },
    vertexShader: WW_DRAW_VERT, fragmentShader: WW_DRAW_FRAG,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  // Gaussian splat draw (Layer 1 WP7 Phase C1): an independent
  // instanced-quad primitive alongside the points draw. The
  // geometry mirrors the volumetric quad's construction
  // (PlaneGeometry(2,2) instanced over the pool's texel coords,
  // the drawGeo generation form). The parameter textures are
  // baked here from the lib twin (uniform scale / opacity /
  // identity rotation in C1); the centre and sort uniforms
  // start unbound and are pointed at the pool / sort textures
  // by the scene loop's supply (Phase C2), exactly like the
  // volumetric material's uPosTex contract.
  const splatParamTextures = useMemo(() => {
    const { paramData, rotData } = buildSplatParamData({ texSize });
    const paramTex = new THREE.DataTexture(paramData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    paramTex.needsUpdate = true;
    const rotTex = new THREE.DataTexture(rotData, texSize, texSize, THREE.RGBAFormat, THREE.FloatType);
    rotTex.needsUpdate = true;
    return { paramTex, rotTex };
  }, [texSize]);

  const splatGeo = useMemo(() => {
    const count = texSize * texSize;
    const geo = new THREE.InstancedBufferGeometry();
    const base = new THREE.PlaneGeometry(2, 2);
    if (base.index) geo.setIndex(base.index);
    geo.setAttribute('position', base.attributes.position);
    const coords = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      coords[i * 2]     = ((i % texSize) + 0.5) / texSize;
      coords[i * 2 + 1] = (Math.floor(i / texSize) + 0.5) / texSize;
    }
    geo.setAttribute('aTexCoord', new THREE.InstancedBufferAttribute(coords, 2));
    geo.instanceCount = count;
    base.dispose();
    return geo;
  }, [texSize]);

  const splatMat = useMemo(() => {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uCenterTex:     { value: null },
        uSplatParamTex: { value: splatParamTextures.paramTex },
        uSplatRotTex:   { value: splatParamTextures.rotTex },
        uSortTex:       { value: null },
        uSortEnabled:   { value: false },
        uColor:         { value: new THREE.Color(config.gpgpuSplatColor) },
        uScaleMul:      { value: config.gpgpuSplatScale },
        uOpacityMul:    { value: config.gpgpuSplatOpacity },
        // Attribute colour drive (Phase C2): supplied per
        // frame by gpgpuVisualUpdates, off / -1 until then.
        uAttrTex:          { value: null },
        uLayerMatTexA:      { value: null },
        uLayerMatTexB:      { value: null },
        uLayerMatEnabled:   { value: false },
        uAttrColorEnabled: { value: false },
        uAttrColorSlotR:   { value: -1 },
        uAttrColorSlotG:   { value: -1 },
        uAttrColorSlotB:   { value: -1 },
        // Columns DC colour (Phase C3): bound per frame by
        // gpgpuVisualUpdates while the columns form holds,
        // off until then.
        uSplatColorTex:     { value: null },
        uSplatColorEnabled: { value: false },
        // Degree-1 SH colour (colour bundle S5, stage 1):
        // bound per frame by gpgpuVisualUpdates while the
        // columns form holds a degree-1 payload; read only
        // by the sh1 variant.
        uSplatSh1Tex:       { value: null },
        uSplatSh1TexSize:   { value: 1 },
        // Bands 2/3 SH colour (stage 2, U2-7): bound per
        // frame by gpgpuVisualUpdates while the columns
        // form holds a degree 2/3 payload; read only by
        // the extended sh1 variant.
        uSplatShRestTex:    { value: null },
        uSplatShRestTexSize: { value: 1 },
        // Spin channel (Layer 1 WP8, phase D): bound per
        // frame by gpgpuVisualUpdates while the channel
        // stands; read only by the spin variant below.
        uSpinTex:           { value: null },
        // Colour ramp expansion (gradient LUT + age colour
        // on the splat path): read only by the colorRamp
        // variant below; supplied per frame by
        // gpgpuVisualUpdates. The LUT is this material's own
        // bake of the shared stops (the points draw keeps
        // its own), rebaked on the same key discipline.
        uGradLut:           { value: createGradientLutTextureResolved(drawConfig.gpgpuGradStart, drawConfig.gpgpuGradMid, drawConfig.gpgpuGradEnd, drawConfig.gpgpuGradQuarter, drawConfig.gpgpuGradThreeQuarter, drawConfig.gpgpuGradQuarterPos, drawConfig.gpgpuGradThreeQuarterPos, drawConfig.gpgpuGradStopPositions, drawConfig.gpgpuGradStopColors) },
        uGradEnabled:       { value: false },
        uGradDriver:        { value: 0 },
        uGradSpatialScale:  { value: 0 },
        uGradImageTex:      { value: null },
        uGradImageReady:    { value: false },
        uGradImageScale:    { value: 0 },
        // U7-5 stage 1 (#486) supplies: the simulation
        // velocity texture (velocity / blackbody drivers),
        // the gradient clock (prism) and the noise-field
        // set (noise driver) — read only by the colorRamp
        // variant; supplied per frame by gpgpuVisualUpdates.
        uVelTex:            { value: null },
        uGradTime:          { value: 0 },
        uNoiseMapScale:     { value: 0 },
        uNoiseMapEvolve:    { value: 0 },
        uNoiseMapTime:      { value: 0 },
        uNoiseMapKind:      { value: 0 },
        uNoiseMapOctaves:   { value: 1 },
        uAgeColorEnabled:   { value: false },
        uAgeColorYoung:     { value: new THREE.Color('#ffffff') },
        uAgeColorOld:       { value: new THREE.Color('#000000') },
        uAgeEnabled:        { value: false },
        uAgeMax:            { value: 1 },
        // Pre-exposure (Area 3, Phase 3A RG segment): read
        // only by the Fast Path variant; supplied per frame
        // by gpgpuVisualUpdates from lib/splatRg's single
        // computation. Inert for the stock variant.
        uPreExposure:       { value: 1 },
        // Weighted Blended OIT (Wave C, item 6, stage 2):
        // the accumulation variant's entries — declared in
        // the shader only in the oitAccum variant string;
        // the accumulation capture feeds them per frame.
        // Defaults are inert (mode 0, no depth source, unit
        // scale), exactly like the points draw's set.
        uOitMode:           { value: 0 },
        uOitCenterDepth:    { value: 0 },
        uOitRadius:         { value: 1 },
        uOitWeightScale:    { value: 1 },
        uOitSceneDepth:     { value: null },
        uOitDepthReady:     { value: 0 },
        uOitCamNear:        { value: 0.1 },
        uOitCamFar:         { value: 10000 },
        uOitResolution:     { value: new THREE.Vector2(1, 1) },
        uOitDepthSoftness:  { value: 0.1 },
      },
      vertexShader: buildSplatVert({ spinChannel: spinChannelVariantOn(drawConfig), monochromeFastPath: splatFastPathEligible(drawConfig), shYPath: splatFastPathEligible(drawConfig) && splatColumnsShYActive(drawConfig, splatColumns), colorRamp: splatColorRampVariantOn(drawConfig), sh1Path: splatSh1Active(drawConfig, splatColumns), shDegree: splatColumns?.shDegree ?? 0 }), fragmentShader: buildSplatFrag({ analyticAa: splatFastPathEligible(drawConfig) && drawConfig.gpgpuSplatAaEnabled === true }),
      transparent: true, depthWrite: false, blending: THREE.NormalBlending,
    });
    // The baked parameter textures, kept on the material so
    // the per-frame supply can restore the rotation binding
    // after an orientation-channel override (Phase C2).
    mat.userData.splatBakedParamTex = splatParamTextures.paramTex;
    mat.userData.splatBakedRotTex = splatParamTextures.rotTex;
    return mat;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [splatParamTextures]);

  // Weighted Blended OIT accumulation variant (Wave C, item
  // 6, stage 2 — K6-4): the splat counterpart of oitPointsMat
  // — oitAccum strings over splatMat's SHARED uniform
  // dictionary, drawn only by the accumulation capture's
  // private scene. Its variant strings follow splatMat's
  // through the variant effect below.
  const oitSplatMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: splatMat.uniforms,
    vertexShader: buildSplatVert({ spinChannel: spinChannelVariantOn(drawConfig), monochromeFastPath: splatFastPathEligible(drawConfig), shYPath: splatFastPathEligible(drawConfig) && splatColumnsShYActive(drawConfig, splatColumns), colorRamp: splatColorRampVariantOn(drawConfig), sh1Path: splatSh1Active(drawConfig, splatColumns), shDegree: splatColumns?.shDegree ?? 0, oitAccum: true }),
    fragmentShader: buildSplatFrag({ analyticAa: splatFastPathEligible(drawConfig) && drawConfig.gpgpuSplatAaEnabled === true, oitAccum: true }),
    transparent: true, depthWrite: false,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [splatMat]);

  // Splat normal variant (WC-KI9P2 SVGF2 — the SVGF second
  // stage): the normalCapture strings over splatMat's SHARED
  // uniform dictionary, drawn only by the normal capture's
  // private scene. Of the variant axes only the spin axis
  // composes (it rotates the splats themselves — the normal
  // must follow the drawn orientation); the colour axes
  // change no geometry, so the variant is built from the
  // stock geometry body regardless of them. Blending is
  // ONE / ONE custom (the OIT accumulation's discipline:
  // the weighted sum (normal * w, w) must not be multiplied
  // by its own alpha on the way in).
  const normalSplatMat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: splatMat.uniforms,
    vertexShader: buildSplatVert({ spinChannel: spinChannelVariantOn(drawConfig), normalCapture: true }),
    fragmentShader: buildSplatFrag({ normalCapture: true }),
    transparent: true, depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneFactor,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [splatMat]);

  // Splat spin variant (Layer 1 WP8, phase D): the splat
  // vertex's string variant follows the Spin channel's
  // activity — the same condition the points and geometry
  // draws resolve (spinChannelVariantOn). The factory built
  // the initial variant from the initial config; this effect
  // swaps it when the condition flips (the drawMat variant
  // effect's discipline).
  // Monochrome Fast Path (Area 3, Phase 3A): the same swap
  // also follows splatFastPathEligible (splat on + colour
  // master off), so the two variant axes compose in one
  // rebuild rather than racing two effects.
  // SH monochrome (GS-15 premise work): a third axis rides
  // the same rebuild — the stored column set's shY presence
  // (splatColumnsShYActive) inside the fast-path state, so
  // ingesting or clearing a Gaussian file swaps the vertex
  // between the tint-luminance and per-splat-Y tails.
  const splatVariantRef = useRef({
    spinChannel: spinChannelVariantOn(drawConfig),
    fastPath: splatFastPathEligible(drawConfig),
    aa: splatFastPathEligible(drawConfig) && drawConfig.gpgpuSplatAaEnabled === true,
    shYPath: splatFastPathEligible(drawConfig) && splatColumnsShYActive(drawConfig, splatColumns),
    colorRamp: splatColorRampVariantOn(drawConfig),
    sh1Path: splatSh1Active(drawConfig, splatColumns),
    shDegree: splatColumns?.shDegree ?? 0,
  });
  useEffect(() => {
    const spinChannel = spinChannelVariantOn(drawConfig);
    const fastPath = splatFastPathEligible(drawConfig);
    const aa = fastPath && config.gpgpuSplatAaEnabled === true;
    const shYPath = fastPath && splatColumnsShYActive(drawConfig, splatColumns);
    const colorRamp = splatColorRampVariantOn(drawConfig);
    const sh1Path = splatSh1Active(drawConfig, splatColumns);
    const shDegree = splatColumns?.shDegree ?? 0;
    if (splatVariantRef.current.spinChannel === spinChannel
      && splatVariantRef.current.fastPath === fastPath
      && splatVariantRef.current.aa === aa
      && splatVariantRef.current.shYPath === shYPath
      && splatVariantRef.current.colorRamp === colorRamp
      && splatVariantRef.current.sh1Path === sh1Path
      && splatVariantRef.current.shDegree === shDegree) return;
    splatVariantRef.current = { spinChannel, fastPath, aa, shYPath, colorRamp, sh1Path, shDegree };
    splatMat.vertexShader = buildSplatVert({ spinChannel, monochromeFastPath: fastPath, shYPath, colorRamp, sh1Path, shDegree });
    // Analytic AA (Area 3, Phase 3B) rides the fast-path
    // axis plus its own opt-in key (default off).
    splatMat.fragmentShader = buildSplatFrag({ analyticAa: aa });
    splatMat.needsUpdate = true;
    // OIT accumulation variant (stage 2): same axes plus
    // oitAccum, rebuilt in lockstep.
    oitSplatMat.vertexShader = buildSplatVert({ spinChannel, monochromeFastPath: fastPath, shYPath, colorRamp, sh1Path, shDegree, oitAccum: true });
    oitSplatMat.fragmentShader = buildSplatFrag({ analyticAa: aa, oitAccum: true });
    oitSplatMat.needsUpdate = true;
    // Splat normal variant (WC-KI9P2 SVGF2): follows the
    // spin axis only, rebuilt in the same pass.
    normalSplatMat.vertexShader = buildSplatVert({ spinChannel, normalCapture: true });
    normalSplatMat.needsUpdate = true;
  }, [config.gpgpuSpinEnabled, config.gpgpuColorMasterEnabled, config.gpgpuSplatEnabled, config.gpgpuSplatAaEnabled, config.gpgpuSplatSh1Enabled, config.gpgpuGradEnabled, config.gpgpuAgeColorEnabled, splatColumns, splatMat, oitSplatMat, normalSplatMat]);

  // Splat parameter supply (Layer 1 WP7 Phase C2): while the
  // splat draw is enabled, rebake the two parameter textures
  // from the resolved supply (attribute slots / velocity
  // stretch — lib/gpgpuSplatSupply.ts) whenever the supply
  // signature changes. The rebake writes into the SAME
  // DataTextures the material already binds, so no binding
  // changes; while the draw is disabled nothing is baked and
  // the textures keep the uniform C1 bake (the material is
  // not mounted then anyway).
  const splatSupplyKey = [
    config.gpgpuSplatEnabled ? 1 : 0,
    config.gpgpuSplatScaleAttr ?? '',
    config.gpgpuSplatOpacityAttr ?? '',
    JSON.stringify(config.gpgpuAttrNames),
    JSON.stringify(config.gpgpuAttrNames2),
    JSON.stringify(config.gpgpuAttrSources),
    JSON.stringify(config.gpgpuAttrSources2),
    JSON.stringify(config.gpgpuAttrExprs),
    JSON.stringify(config.gpgpuAttrExprs2),
    config.gpgpuAttrColorEnabled ? 1 : 0,
    config.gpgpuSeed,
    config.gpgpuEmitShape,
    config.gpgpuBounceRadius,
    config.gpgpuAgeMax,
    texSize,
  ].join('|');
  useEffect(() => {
    if (!config.gpgpuSplatEnabled) return;
    const supply = buildSplatParamSupply(config, texSize);
    const paramArr = splatParamTextures.paramTex.image.data as Float32Array;
    paramArr.set(supply.paramData);
    splatParamTextures.paramTex.needsUpdate = true;
    const rotArr = splatParamTextures.rotTex.image.data as Float32Array;
    rotArr.set(supply.rotData);
    splatParamTextures.rotTex.needsUpdate = true;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [splatSupplyKey, splatParamTextures]);

  // Splat column data (Layer 1 WP7 Phase C3): the second
  // input form of the splat draw. While a column set is in
  // the store and the splat key is on, the draw consumes the
  // columns assets below instead of the pool ones (the
  // selection is resolveSplatInputForm; the per-frame binding
  // swap lives in gpgpuVisualUpdates, the geometry swap in
  // gpgpuRenderOutputs, and the extra sort pass in
  // sceneGpgpuSystem). Everything here is null while no
  // column set is stored, and the pool assets above are
  // untouched either way.
  // (The store subscription itself sits at the top of this
  // hook — the splat variant axis reads it; see drawConfig.)
  const splatColumnsForm = resolveSplatInputForm(config, splatColumns);
  const splatColumnsTextures = useMemo(
    () => (splatColumns ? createSplatColumnsTextures(splatColumns) : null),
    [splatColumns],
  );
  const splatColumnsSortTexSizeValue = splatColumns ? splatColumnsSortTexSize(splatColumns) : 0;
  const splatColumnsGeo = useMemo(() => {
    if (!splatColumns) return null;
    const geo = new THREE.InstancedBufferGeometry();
    const base = new THREE.PlaneGeometry(2, 2);
    if (base.index) geo.setIndex(base.index);
    geo.setAttribute('position', base.attributes.position);
    geo.setAttribute(
      'aTexCoord',
      new THREE.InstancedBufferAttribute(buildSplatInstanceTexCoords(splatColumns), 2),
    );
    geo.instanceCount = splatColumns.count;
    base.dispose();
    return geo;
  }, [splatColumns]);
  const splatColumnsSortRTs = useMemo(() => {
    if (!splatColumns) return null;
    const makeSortRT = (size: number) => new THREE.WebGLRenderTarget(size, size, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.FloatType,
      depthBuffer: false,
      stencilBuffer: false,
    });
    return {
      a: makeSortRT(splatColumnsSortTexSizeValue),
      b: makeSortRT(splatColumnsSortTexSizeValue),
    };
  }, [splatColumns, splatColumnsSortTexSizeValue]);
  const splatColumnsSortDepthMat = useMemo(() => {
    if (!splatColumns) return null;
    return new THREE.ShaderMaterial({
      uniforms: {
        uPosTex:          { value: null },
        uViewMatrix:      { value: new THREE.Matrix4() },
        uSortTexSizeF:    { value: splatColumnsSortTexSizeValue },
        uPayloadTexSizeF: { value: splatColumns.texSize },
        uSplatCountF:     { value: splatColumns.count },
      },
      vertexShader: SIM_VERT, fragmentShader: SPLAT_COLUMNS_SORT_DEPTH_FRAG,
    });
  }, [splatColumns, splatColumnsSortTexSizeValue]);
  useEffect(() => () => {
    splatColumnsGeo?.dispose();
  }, [splatColumnsGeo]);
  useEffect(() => () => {
    if (!splatColumnsTextures) return;
    splatColumnsTextures.centerTex.dispose();
    splatColumnsTextures.paramTex.dispose();
    splatColumnsTextures.rotTex.dispose();
    splatColumnsTextures.colorTex.dispose();
  }, [splatColumnsTextures]);
  useEffect(() => () => {
    splatColumnsSortRTs?.a.dispose();
    splatColumnsSortRTs?.b.dispose();
  }, [splatColumnsSortRTs]);
  useEffect(() => () => {
    splatColumnsSortDepthMat?.dispose();
  }, [splatColumnsSortDepthMat]);

  // Weighted Blended OIT draw supply (Wave C, item 6, stage
  // 2): while the OIT key stands, publish the accumulation
  // variants + geometries + plan activity for the capture
  // (lib/oitComposite.ts). The plan is resolved here from the
  // same config the render outputs use, so the capture's
  // accumulate / hide decisions and the outputs' mount set
  // cannot drift apart. Unpublishes on key-off and unmount.
  useEffect(() => {
    if (!config.gpgpuOitEnabled) {
      setOitDrawSupply(null);
      return;
    }
    const plan = getGpgpuRenderOutputPlan(config);
    setOitDrawSupply({
      pointsGeometry: streakletGeo ?? drawGeo,
      pointsMaterial: oitPointsMat,
      splatGeometry: splatGeo,
      splatMaterial: oitSplatMat,
      pointsMainMaterial: drawMat,
      splatMainMaterial: splatMat,
      splatForm: splatColumnsForm,
      pointsActive: plan.pointSprites,
      splatActive: plan.splats,
      weightScale: config.gpgpuOitWeightScale,
      bounceRadius: config.gpgpuBounceRadius,
    });
    return () => setOitDrawSupply(null);
  }, [config, drawGeo, streakletGeo, splatGeo, drawMat, splatMat, oitPointsMat, oitSplatMat, splatColumnsForm]);

  // Splat normal draw supply (WC-KI9P2 SVGF2): while the
  // SVGF key stands, publish the normal variant + geometry
  // + plan activity for the normal capture
  // (lib/splatNormals.ts) — the OIT supply's discipline,
  // resolved from the same render plan so the capture's
  // mirror decision and the outputs' mount set cannot
  // drift apart. Unpublishes on key-off and unmount.
  useEffect(() => {
    if (!svgfOn(config)) {
      setSplatNormalDrawSupply(null);
      return;
    }
    const plan = getGpgpuRenderOutputPlan(config);
    setSplatNormalDrawSupply({
      splatGeometry: splatGeo,
      splatMaterial: normalSplatMat,
      splatForm: splatColumnsForm,
      splatActive: plan.splats,
    });
    return () => setSplatNormalDrawSupply(null);
  }, [config, splatGeo, normalSplatMat, splatColumnsForm]);

  useEffect(() => () => {
    oitPointsMat.dispose();
  }, [oitPointsMat]);
  useEffect(() => () => {
    oitSplatMat.dispose();
  }, [oitSplatMat]);
  useEffect(() => () => {
    normalSplatMat.dispose();
  }, [normalSplatMat]);

  // Same disposal contract as useGpgpuTrailAssets: texSize-sized
  // geometries must not outlive the generation that created them.
  useEffect(() => () => {
    if (pointCloudAtlasAssets) {
      pointCloudAtlasAssets.geo.dispose();
      pointCloudAtlasAssets.textures.positionTex.dispose();
      pointCloudAtlasAssets.textures.attributeTex.dispose();
    }
  }, [pointCloudAtlasAssets]);
  useEffect(() => {
    registerGpuState('draw:points', 'static-input', geometryBytes(drawGeo));
    return () => {
      drawGeo.dispose();
      unregisterGpuState('draw:points');
    };
  }, [drawGeo]);
  useEffect(() => () => {
    splatGeo.dispose();
  }, [splatGeo]);
  useEffect(() => () => {
    splatParamTextures.paramTex.dispose();
    splatParamTextures.rotTex.dispose();
  }, [splatParamTextures]);
  useEffect(() => () => {
    streakGeo.dispose();
  }, [streakGeo]);
  useEffect(() => () => {
    auxDrawGeo.dispose();
  }, [auxDrawGeo]);
  useEffect(() => () => {
    wwDrawGeo.dispose();
  }, [wwDrawGeo]);

  return {
    drawMat,
    drawGeo,
    streakletGeo,
    streakGeo,
    streakMat,
    auxDrawMat,
    aux2DrawMat,
    aux3DrawMat,
    auxDrawGeo,
    wwDrawMat,
    wwDrawGeo,
    wwsDrawMat,
    wwmDrawMat,
    wwbDrawMat,
    wwrDrawMat,
    splatGeo,
    splatMat,
    splatColumns,
    splatColumnsForm,
    splatColumnsGeo,
    splatColumnsTextures,
    splatColumnsSortRTs,
    splatColumnsSortDepthMat,
    splatColumnsSortTexSize: splatColumnsSortTexSizeValue,
    pointCloudAtlasAssets,
  };
}

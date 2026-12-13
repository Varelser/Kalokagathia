import React from 'react';
import { EffectComposer, Bloom, BrightnessContrast, ChromaticAberration, Noise, Vignette } from '@react-three/postprocessing';
import { useFrame, useThree } from '@react-three/fiber';
import { BlendFunction } from 'postprocessing';
import * as THREE from 'three';
import type { ParticleConfig } from '../types';
import { getOrderedActivePostFxStageIds } from '../lib/postFxStack';
import { beginWebGL2Span, endWebGL2Span } from '../lib/perfKit/perf-kit';

// GPUTIMER-02: bracket the EffectComposer's render with the
// webgl2.postfx span. The composer renders inside its own
// useFrame at priority 1 (@react-three/postprocessing), so the
// begin probe subscribes at the same priority BEFORE the
// composer in tree order (same-priority subscribers run in
// subscription order), and the end probe runs at priority 2,
// after every priority-1 subscriber. Both probes are inert
// while the diag span timing is unarmed (no GL calls at all).
const PostFxSpanBegin: React.FC = () => {
  useFrame(() => {
    beginWebGL2Span('webgl2.postfx');
  }, 1);
  return null;
};

const PostFxSpanEnd: React.FC = () => {
  useFrame(() => {
    endWebGL2Span();
  }, 2);
  return null;
};
import { colorMasterEnabled } from '../lib/appStateConfigNormalization';
import { SAFE_MODE_HEAVY_POST_STAGES, useSafeMode } from '../lib/safeMode';
import { compileCheckShader, scheduleGlslCompileCheck } from '../lib/glslInjection';
import {
  buildCustomPostStageHarness,
  customPostStageLabel,
  resolveCustomPostGlslStages,
  setCustomPostGlslStatus,
  validateCustomPostGlslCode,
  CUSTOM_POST_GLSL_CHECK_VERTEX,
} from '../lib/customPostGlsl';
import {
  POST_GLSL_REPLACEMENT_CONTRACT,
  setPostGlslReplacementStatus,
  validatePostGlslReplacementCode,
} from '../lib/glslReplacementPoints';
import { resolveGlslSharedSnippetDefs } from '../lib/glslSharedSnippets';
import { FeedbackPass } from './feedbackPass';
import { KaleidoscopePass } from './kaleidoscopePass';
import { SlitScanPass } from './slitScanPass';
import { RadialBlurPass } from './radialBlurPass';
import { MotionBlurPass } from './motionBlurPass';
import { DofEffect } from './DofEffect';
import { MicroContrastPass } from './microContrastPass';
import { resolveMicroContrastSettings } from '../lib/microContrast';
import { SvgfPass } from './svgfPass';
import { TaaPass } from './taaPass';
import { resolveMotionBlurSettings } from '../lib/motionBlur';
import { resolveEffectiveDofFocusDistance, useDofFocusSource } from '../lib/dofTracking';
import { resolvePhysicalBokehScale, resolvePhysicalExposure } from '../lib/cameraPhysicalModel';
import { resolveBrushAccumStyle } from '../lib/brushAccumStyle';
import { LightFxPass } from './lightFxPass';
import { OutputGradePass } from './outputGradePass';
import { ChromaKeyPass } from './chromaKeyPass';
import { BrushAccumPass } from './brushAccumPass';
import { PosterizePass, OrderedDitherPass, HalftonePass } from './toneGradePasses';
import { EdgeDetectPass } from './edgeDetectPass';
import { EdgeCapturePass } from './edgeCapturePass';
import { DisplacePass } from './displacePass';
import { FractalPass } from './fractalPass';
import { CompositePass } from './compositePass';
import { CustomGlslPostPass } from './customGlslPostPass';
import { GlitchPass } from './glitchPass';
import { PixelSortPass } from './pixelSortPass';
import { CellularPass } from './cellularPass';
import { MoirePass } from './moirePass';
import { getGradImageTexture } from '../lib/gradImageTexture';
import { clampGlitchBlocks, clampGlitchChannelDrop, clampGlitchChannelShift, clampGlitchMosh, clampGlitchMoshDecay, clampGlitchMoshDrag } from '../lib/glitchField';
import { resolveMapSourceTexture } from '../lib/terrainDerivedMaps';
import { displaceChannelIndex } from '../lib/postFxMath';
import { afMapSource, parseAfMapSource, resolveAfMapSourceTexture, TEXT_RASTER_LAYER3_SOURCE } from '../lib/mapSourceSupply';
import { compositeBlendModeIndex } from '../lib/compositeBlend';

export const AppScenePostFx: React.FC<{ config: ParticleConfig }> = ({ config }) => {
  const safeMode = useSafeMode();
  const orderedPostFxStages = React.useMemo(() => {
    const stages = getOrderedActivePostFxStageIds(config);
    // Safe mode (Phase 15, Abyssal B): at ladder level >= 2 the
    // heavy stages are dropped as a runtime override — the config
    // itself is never rewritten.
    if (safeMode.step.post !== 'reduced') return stages;
    return stages.filter((stage) => !SAFE_MODE_HEAVY_POST_STAGES.has(stage));
  }, [config, safeMode.step.post]);
  const feedbackPass = React.useMemo(() => new FeedbackPass(), []);
  React.useEffect(() => () => feedbackPass.dispose(), [feedbackPass]);
  feedbackPass.decay = config.postFeedbackDecay;
  feedbackPass.zoom = config.postFeedbackZoom;
  feedbackPass.rotation = config.postFeedbackRotation;
  // Feedback mask (Phase AF): the raster mask source (image /
  // terrain-derived / text / path / edge) modulates the decay
  // spatially. Unready source → no modulation (legacy decay).
  // The texture itself is resolved per frame below (E02-1): the
  // supply slots are registered from another component's useFrame
  // and change without a React re-render, so a render-time
  // resolution goes permanently stale. The strength is config-only
  // and stays on the render path.
  feedbackPass.maskStrength = config.postFeedbackMaskEnabled ? config.postFeedbackMaskStrength : 0;
  const kaleidoscopePass = React.useMemo(() => new KaleidoscopePass(), []);
  React.useEffect(() => () => kaleidoscopePass.dispose(), [kaleidoscopePass]);
  kaleidoscopePass.segments = config.postKaleidoscopeSegments;
  kaleidoscopePass.rotation = config.postKaleidoscopeRotation;
  const slitScanPass = React.useMemo(() => new SlitScanPass(), []);
  React.useEffect(() => () => slitScanPass.dispose(), [slitScanPass]);
  slitScanPass.bands = config.postSlitScanBands;
  slitScanPass.cycle = config.postSlitScanCycle;
  const radialBlurPass = React.useMemo(() => new RadialBlurPass(), []);
  React.useEffect(() => () => radialBlurPass.dispose(), [radialBlurPass]);
  radialBlurPass.strength = config.postRadialBlurStrength;
  // Motion blur (stage 4, S5): velocity-buffer gathering. The
  // velocity field arrives via the shared store
  // (ParticleVelocityCapture publishes it while the stage is
  // on) and the pass reads that store itself in render()
  // (stage-4 gate fix round 3: the React-render assignment
  // that used to live here was the hop that starved the
  // stage on the real GPU — see STAGE4_FIX8_MB_BINDING_RECORD);
  // no source means the pass is a bit-identical passthrough.
  // The stage itself is inserted by the stack only while the
  // resolved settings are on.
  const motionBlurPass = React.useMemo(() => new MotionBlurPass(), []);
  React.useEffect(() => () => motionBlurPass.dispose(), [motionBlurPass]);
  const mbSettings = resolveMotionBlurSettings(config);
  motionBlurPass.strength = mbSettings.strength;
  motionBlurPass.samples = mbSettings.samples;
  motionBlurPass.particleOnly = mbSettings.particleOnly;
  // DOF particle tracking (stage 4, S5): while tracking is on
  // and the capture has published a centroid depth, that
  // depth is the stage's effective focusDistance; otherwise
  // the config value is used verbatim (the pre-slice wiring).
  const dofFocusSource = useDofFocusSource();
  const effectiveDofFocusDistance = resolveEffectiveDofFocusDistance(
    config,
    dofFocusSource ? dofFocusSource.viewDepth : null,
  );
  // Micro-contrast (Area 3 Phase 3C): the stage is inserted
  // by the stack only while the resolved settings are on
  // (lib/postFxStack.ts), so this pass renders only then.
  const microContrastPass = React.useMemo(() => new MicroContrastPass(), []);
  React.useEffect(() => () => microContrastPass.dispose(), [microContrastPass]);
  microContrastPass.strength = resolveMicroContrastSettings(config).strength;
  // SVGF temporal denoise (Wave C, foundation item 9 body):
  // the stage is inserted by the stack only while the opt-in
  // key stands (lib/postFxStack.ts), so this pass renders
  // only then. Its supplies (velocity / depth / previous
  // camera) are read from their shared stores inside the
  // pass at composite time (the motion-blur binding rule);
  // the only host assignment is the live camera, for the
  // current frame's inverse view-projection.
  const svgfPass = React.useMemo(() => new SvgfPass(), []);
  React.useEffect(() => () => svgfPass.dispose(), [svgfPass]);
  svgfPass.viewCamera = useThree((state) => state.camera);
  // TAA temporal anti-aliasing (next-term plan 2, TAA track):
  // the history base's second consumer, inserted by the stack
  // immediately before 'output-grade' only while the opt-in
  // key stands. Same host discipline as the SVGF pass: the
  // supplies are read from their shared stores inside the
  // pass at composite time; the only host assignment is the
  // live camera (still carrying the frame's jittered
  // projection at composite time — see TaaJitterCapture).
  const taaPass = React.useMemo(() => new TaaPass(), []);
  React.useEffect(() => () => taaPass.dispose(), [taaPass]);
  taaPass.viewCamera = useThree((state) => state.camera);
  // DOF stage (GS-14 candidate A adopted form): the in-house
  // DofEffect replaces the library wrapper. focalLength goes to
  // the constructor (resolved there as the library focusRange);
  // focusDistance and bokehScale are assigned live, mirroring
  // the wrapper's effective configuration.
  const dofCamera = useThree((state) => state.camera);
  const dofEffect = React.useMemo(
    () =>
      new DofEffect(dofCamera, {
        focalLength: config.postDofFocalLength,
        resolutionScale: 0.5,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dofCamera],
  );
  React.useEffect(() => () => dofEffect.dispose(), [dofEffect]);
  dofEffect.cocMaterial.focusDistance = effectiveDofFocusDistance;
  dofEffect.bokehScale = resolvePhysicalBokehScale(config);
  const lightFxPass = React.useMemo(() => new LightFxPass(), []);
  React.useEffect(() => () => lightFxPass.dispose(), [lightFxPass]);
  lightFxPass.lightPos.set(config.postLightX, config.postLightY);
  lightFxPass.shineEnabled = config.postShineEnabled;
  lightFxPass.shineIntensity = config.postShineIntensity;
  lightFxPass.shineLength = config.postShineLength;
  lightFxPass.shineThreshold = config.postShineThreshold;
  lightFxPass.shineDensity = config.postShineDensity;
  lightFxPass.starglowEnabled = config.postStarglowEnabled;
  lightFxPass.starglowIntensity = config.postStarglowIntensity;
  lightFxPass.starglowLength = config.postStarglowLength;
  lightFxPass.starglowThreshold = config.postStarglowThreshold;
  lightFxPass.starglowDiagonal = config.postStarglowDiagonal;
  lightFxPass.starglowShimmer = config.postStarglowShimmer;
  lightFxPass.starglowShimmerSpeed = config.postStarglowShimmerSpeed;
  lightFxPass.luxEnabled = config.postLuxEnabled;
  lightFxPass.luxIntensity = config.postLuxIntensity;
  lightFxPass.luxSize = config.postLuxSize;
  lightFxPass.luxConeLength = config.postLuxConeLength;
  lightFxPass.luxConeAngle = config.postLuxConeAngle;
  lightFxPass.luxConeSpread = config.postLuxConeSpread;
  // Scene depth occlusion (Phase 16 stage 1): the pass binds the
  // shared depth capture itself while this is positive.
  lightFxPass.depthOcclusion = config.gpgpuDepthOcclusion;
  // Chroma key (Phase 15, TD §6): final delivery stage; exists
  // only while enabled in the stack order.
  const chromaKeyPass = React.useMemo(() => new ChromaKeyPass(), []);
  React.useEffect(() => () => chromaKeyPass.dispose(), [chromaKeyPass]);
  chromaKeyPass.keyColor.set(config.postChromaKeyColor || '#00ff00');
  chromaKeyPass.similarity = config.postChromaKeySimilarity;
  chromaKeyPass.smoothness = config.postChromaKeySmoothness;
  chromaKeyPass.spill = config.postChromaKeySpill;
  // Brush accumulation (Phase 15, 2D §6): dedicated ping-pong
  // accumulation of the brush line ribbons; exists only while
  // enabled in the stack order. The pass re-renders the scene's
  // brush layer itself, so it needs the live scene and camera.
  const brushAccumPass = React.useMemo(() => new BrushAccumPass(), []);
  React.useEffect(() => () => brushAccumPass.dispose(), [brushAccumPass]);
  brushAccumPass.decay = config.layer1BrushAccumDecay;
  brushAccumPass.strength = config.layer1BrushAccumStrength;
  {
    const brushStyle = resolveBrushAccumStyle(config);
    brushAccumPass.blendMode = brushStyle.blendIndex;
    brushAccumPass.profileMode = brushStyle.profileIndex;
    brushAccumPass.fieldFollow = brushStyle.fieldFollow;
  }
  brushAccumPass.sceneRoot = useThree((state) => state.scene);
  brushAccumPass.viewCamera = useThree((state) => state.camera);
  const outputGradePass = React.useMemo(() => new OutputGradePass(), []);
  React.useEffect(() => () => outputGradePass.dispose(), [outputGradePass]);
  outputGradePass.exposure = resolvePhysicalExposure(config);
  outputGradePass.aces = config.postToneMapping === 'aces';
  outputGradePass.silver = config.postToneMapping === 'silver';
  outputGradePass.silverMono = !colorMasterEnabled(config);
  outputGradePass.bnEnabled = config.postBnDitherEnabled === true;
  outputGradePass.brandEnabled = config.postBrandColorEnabled;
  outputGradePass.brandColor.set(config.postBrandColor || '#000000');
  outputGradePass.reservedEnabled = config.postReservedPaletteEnabled;
  outputGradePass.reservedFloor = config.postReservedFloor;
  outputGradePass.reservedCeiling = config.postReservedCeiling;
  // Phase AD passes: tone grade trio, Sobel edge, image displace.
  const posterizePass = React.useMemo(() => new PosterizePass(), []);
  React.useEffect(() => () => posterizePass.dispose(), [posterizePass]);
  posterizePass.levels = config.postPosterizeLevels;
  const ditherPass = React.useMemo(() => new OrderedDitherPass(), []);
  React.useEffect(() => () => ditherPass.dispose(), [ditherPass]);
  ditherPass.strength = config.postDitherStrength;
  ditherPass.mode = config.postDitherMode;
  ditherPass.anchor = config.postDitherAnchor;
  ditherPass.viewCamera = useThree((state) => state.camera);
  const halftonePass = React.useMemo(() => new HalftonePass(), []);
  React.useEffect(() => () => halftonePass.dispose(), [halftonePass]);
  halftonePass.cellSize = config.postHalftoneCellSize;
  halftonePass.angle = config.postHalftoneAngle;
  const edgeDetectPass = React.useMemo(() => new EdgeDetectPass(), []);
  React.useEffect(() => () => edgeDetectPass.dispose(), [edgeDetectPass]);
  edgeDetectPass.threshold = config.postEdgeThreshold;
  edgeDetectPass.mode = config.postEdgeMode;
  // Edge supply capture (Phase AF): pass-through Sobel capture
  // feeding the `edge-output` map source; threshold shared with
  // the display edge pass, activation independent of it.
  const edgeCapturePass = React.useMemo(() => new EdgeCapturePass(), []);
  React.useEffect(() => () => edgeCapturePass.dispose(), [edgeCapturePass]);
  edgeCapturePass.threshold = config.postEdgeThreshold;
  // Escape-time fractal (Phase AL): stateless field pass; the
  // stage exists only while enabled with a non-zero mix.
  const fractalPass = React.useMemo(() => new FractalPass(), []);
  React.useEffect(() => () => fractalPass.dispose(), [fractalPass]);
  fractalPass.kind = config.postFractalKind;
  fractalPass.centerX = config.postFractalCenterX;
  fractalPass.centerY = config.postFractalCenterY;
  fractalPass.zoom = config.postFractalZoom;
  fractalPass.iterations = config.postFractalIterations;
  fractalPass.juliaX = config.postFractalJuliaX;
  fractalPass.juliaY = config.postFractalJuliaY;
  fractalPass.mixAmount = config.postFractalMix;
  const displacePass = React.useMemo(() => new DisplacePass(), []);
  React.useEffect(() => () => displacePass.dispose(), [displacePass]);
  displacePass.amount = config.postDisplaceAmount;
  displacePass.channelIndex = displaceChannelIndex(config.postDisplaceChannel);
  if (config.postDisplaceEnabled) {
    const gradState = getGradImageTexture(config.gpgpuGradImageSource);
    displacePass.mapTexture = gradState.texture;
    displacePass.mapReady = gradState.ready;
  } else {
    displacePass.mapTexture = null;
    displacePass.mapReady = false;
  }
  // Composite (Phase AM): B is an AF supply texture; unready
  // source → bit-identical passthrough inside the pass.
  const compositePass = React.useMemo(() => new CompositePass(), []);
  React.useEffect(() => () => compositePass.dispose(), [compositePass]);
  compositePass.modeIndex = compositeBlendModeIndex(config.postCompositeMode);
  compositePass.mixAmount = config.postCompositeMix;
  // Frame-side supply resolution (E02-1): the feedback mask and
  // the composite source read module slots that the supply systems
  // register / null from their own useFrame (registration does not
  // re-render this component). Resolving here every frame follows
  // late registration, ping-pong swaps and unmount nulling; the
  // config-only assignments above stay on the render path.
  useFrame(() => {
    if (config.postFeedbackMaskEnabled && config.gpgpuMaskSource) {
      const maskState = resolveMapSourceTexture(config.gpgpuMaskSource, config);
      feedbackPass.maskTexture = maskState.ready ? maskState.texture : null;
    } else {
      feedbackPass.maskTexture = null;
    }
    if (config.postCompositeEnabled) {
      // The stored source parses through the shared AF parser
      // (Phase BJ: 'noise-field' joins the original three; an
      // unrecognised value keeps the AM fallback to the text
      // supply, exactly as the original ternary resolved it).
      const afKind = parseAfMapSource(config.postCompositeSource) ?? 'text';
      // E02: the reaction kind carries its layer in the stored
      // string's suffix (reaction-field:layer3) — resolve the
      // stored string itself instead of collapsing it through
      // afMapSource, which would always land on layer 2. Every
      // other kind resolves exactly as before.
      // The text kind's layer-3 variant carries its layer in the
      // suffix the same way (text-raster:layer3), so it resolves
      // from the stored string too; every other value resolves
      // exactly as before.
      const layerState = resolveAfMapSourceTexture(
        config.postCompositeSource === TEXT_RASTER_LAYER3_SOURCE
          ? config.postCompositeSource
          : afKind === 'reaction' ? config.postCompositeSource : afMapSource(afKind),
        config,
      );
      compositePass.sourceTexture = layerState && layerState.ready ? layerState.texture : null;
    } else {
      compositePass.sourceTexture = null;
    }
  });
  // Glitch (Phase AM): stateless apart from its frame counter
  // while the transfer strength is 0; above 0 the pass holds
  // its previous output for the data-mosh transfer.
  const glitchPass = React.useMemo(() => new GlitchPass(), []);
  React.useEffect(() => () => glitchPass.dispose(), [glitchPass]);
  glitchPass.amount = config.postGlitchAmount;
  glitchPass.bands = config.postGlitchBands;
  glitchPass.rate = config.postGlitchRate;
  glitchPass.blocks = clampGlitchBlocks(config.postGlitchBlocks);
  glitchPass.channelShift = clampGlitchChannelShift(config.postGlitchChannelShift);
  glitchPass.channelDrop = clampGlitchChannelDrop(config.postGlitchChannelDrop);
  glitchPass.mosh = clampGlitchMosh(config.postGlitchMosh);
  glitchPass.moshDrag = clampGlitchMoshDrag(config.postGlitchMoshDrag);
  glitchPass.moshDecay = clampGlitchMoshDecay(config.postGlitchMoshDecay);
  // Pixel sort (Phase AM): stateless across frames.
  const pixelSortPass = React.useMemo(() => new PixelSortPass(), []);
  React.useEffect(() => () => pixelSortPass.dispose(), [pixelSortPass]);
  pixelSortPass.direction = config.postPixelSortDirection;
  pixelSortPass.low = config.postPixelSortLow;
  pixelSortPass.high = config.postPixelSortHigh;
  pixelSortPass.passes = config.postPixelSortPasses;
  // Cellular automaton (Phase AM): stateful; re-seeds when the
  // rule / cell size / seed threshold signature changes (and on
  // first enable, via the pass's initial seed request).
  const cellularPass = React.useMemo(() => new CellularPass(), []);
  React.useEffect(() => () => cellularPass.dispose(), [cellularPass]);
  cellularPass.rule = config.postCellularRule;
  cellularPass.cellSize = config.postCellularCellSize;
  cellularPass.seedThreshold = config.postCellularSeedThreshold;
  cellularPass.mixAmount = config.postCellularMix;
  const cellularSeedSigRef = React.useRef('');
  const cellularSeedSig = `${config.postCellularRule}|${config.postCellularCellSize}|${config.postCellularSeedThreshold}`;
  if (config.postCellularEnabled && cellularSeedSigRef.current !== cellularSeedSig) {
    cellularSeedSigRef.current = cellularSeedSig;
    cellularPass.requestSeed();
  }
  // Moire (Phase AW): stateless pattern-product field; the stage
  // exists only while enabled with a non-zero mix.
  const moirePass = React.useMemo(() => new MoirePass(), []);
  React.useEffect(() => () => moirePass.dispose(), [moirePass]);
  moirePass.pattern = config.postMoirePattern;
  moirePass.spacing = config.postMoireSpacing;
  moirePass.angle = config.postMoireAngle;
  moirePass.phase = config.postMoirePhase;
  moirePass.mixAmount = config.postMoireMix;
  // Custom GLSL post (Phase BX): validate + compile-check the
  // snippet against the live GL context, and only then swap it
  // into the pass. On any failure the previously working fragment
  // stays active and the panel shows the error via the status
  // store — the custom-force fallback rule, on the shared
  // injection foundation. The stage itself is inserted by the
  // stack only while an enabled, statically valid snippet is set.
  const customGlslPostPass = React.useMemo(() => new CustomGlslPostPass(), []);
  React.useEffect(() => () => customGlslPostPass.dispose(), [customGlslPostPass]);
  customGlslPostPass.lumaLock = config.postCustomGlslLumaLock;
  const gl = useThree((state) => state.gl);
  const appliedPostCodeRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    // Full-fragment replacement form (Layer 1 WP11 phases
    // D2/C): while the replacement is enabled with non-empty
    // code, the user code IS the whole post fragment — the
    // same validate + compile-check + swap discipline,
    // reported through the slot's own status store. The
    // uLumaLock uniform is still supplied (honouring it is
    // the code's own choice, per the slot's contract). With
    // the replacement disabled or empty, the snippet flow
    // below runs exactly as before.
    const replaceCode = config.postCustomGlslReplacementEnabled ? config.postCustomGlslReplacementCode : '';
    if (replaceCode.trim()) {
      const replaceKey = `replace|${replaceCode}`;
      let cancelPendingCheck: (() => void) | undefined;
      if (appliedPostCodeRef.current !== replaceKey) {
        const validation = validatePostGlslReplacementCode(replaceCode);
        if (!validation.ok) {
          setPostGlslReplacementStatus({ state: 'error', message: validation.error ?? 'invalid code' });
          return;
        }
        // HOTSPOT-23: debounced compile check (see lib/glslInjection).
        cancelPendingCheck = scheduleGlslCompileCheck(() => {
          const check = compileCheckShader(
            gl.getContext() as WebGL2RenderingContext,
            CUSTOM_POST_GLSL_CHECK_VERTEX,
            POST_GLSL_REPLACEMENT_CONTRACT.buildHarness(replaceCode),
          );
          if (!check.ok) {
            setPostGlslReplacementStatus({ state: 'error', message: check.error ?? 'compile failed' });
            return;
          }
          customGlslPostPass.setUserFragment(POST_GLSL_REPLACEMENT_CONTRACT.buildFragment(replaceCode));
          appliedPostCodeRef.current = replaceKey;
          setPostGlslReplacementStatus({ state: 'active' });
        });
      }
      setCustomPostGlslStatus({ state: 'inactive' });
      return cancelPendingCheck;
    }
    setPostGlslReplacementStatus({ state: 'inactive' });
    const code = config.postCustomGlslEnabled ? config.postCustomGlslCode : '';
    if (!code.trim()) {
      if (appliedPostCodeRef.current !== null) {
        customGlslPostPass.setUserCode(null);
        appliedPostCodeRef.current = null;
      }
      setCustomPostGlslStatus({ state: 'inactive' });
      return;
    }
    const applyKey = `snippet|${code}|${config.glslSharedSnippets}`;
    if (appliedPostCodeRef.current === applyKey) return;
    const validation = validateCustomPostGlslCode(code);
    if (!validation.ok) {
      setCustomPostGlslStatus({ state: 'error', message: validation.error ?? 'invalid code' });
      return;
    }
    // WP11 phase D1: a document may author several stages.
    // WP11 phase C: every stage first resolves the shared
    // snippet definitions under its own contract kind, then
    // is harness-compiled; a failure in any stage keeps the
    // whole previously working stage set active. A document
    // that uses no definitions resolves byte-identically.
    const resolved = resolveCustomPostGlslStages(code, resolveGlslSharedSnippetDefs(config.glslSharedSnippets));
    if (!resolved.ok || !resolved.stages || resolved.stages.length === 0) {
      setCustomPostGlslStatus({ state: 'error', message: resolved.error ?? 'invalid code' });
      return;
    }
    const stages = resolved.stages;
    // HOTSPOT-23: debounced compile check (see lib/glslInjection) —
    // every stage is harness-compiled in the one deferred run, and
    // the stage set swaps only after all of them pass, as before.
    return scheduleGlslCompileCheck(() => {
      for (const stage of stages) {
        const check = compileCheckShader(
          gl.getContext() as WebGL2RenderingContext,
          CUSTOM_POST_GLSL_CHECK_VERTEX,
          buildCustomPostStageHarness(stage),
        );
        if (!check.ok) {
          setCustomPostGlslStatus({
            state: 'error',
            message: stages.length > 1 || stage.name !== null
              ? `${customPostStageLabel(stage)}: ${check.error ?? 'compile failed'}`
              : (check.error ?? 'compile failed'),
          });
          return;
        }
      }
      customGlslPostPass.setUserStages(stages);
      appliedPostCodeRef.current = applyKey;
      setCustomPostGlslStatus({ state: 'active' });
    });
  }, [config.postCustomGlslEnabled, config.postCustomGlslCode, config.postCustomGlslReplacementEnabled, config.postCustomGlslReplacementCode, config.glslSharedSnippets, gl, customGlslPostPass]);

  if (orderedPostFxStages.length === 0) {
    return null;
  }

  return (
    <>
      <PostFxSpanBegin />
      <EffectComposer>
      {orderedPostFxStages.map((stage) => {
        switch (stage) {
          case 'brightness-contrast':
            return (
              <BrightnessContrast
                key={stage}
                brightness={config.postBrightness}
                contrast={config.postContrastAmount}
              />
            );
          case 'noise':
            return (
              <Noise
                key={stage}
                premultiply
                opacity={config.postNoiseOpacity}
                blendFunction={BlendFunction.NORMAL}
              />
            );
          case 'svgf':
            return <primitive key={stage} object={svgfPass} />;
          case 'taa':
            return <primitive key={stage} object={taaPass} />;
          case 'bloom':
            return (
              <Bloom
                key={stage}
                intensity={config.postBloomIntensity}
                radius={config.postBloomRadius}
                luminanceThreshold={config.postBloomThreshold}
                luminanceSmoothing={0.1}
                mipmapBlur
              />
            );
          case 'chromatic-aberration':
            return (
              <ChromaticAberration
                key={stage}
                blendFunction={BlendFunction.NORMAL}
                offset={new THREE.Vector2(config.postChromaticAberrationOffset, config.postChromaticAberrationOffset)}
                radialModulation={false}
                modulationOffset={0}
              />
            );
          case 'depth-of-field':
            return <primitive key={stage} object={dofEffect} />;
          case 'motion-blur':
            return <primitive key={stage} object={motionBlurPass} />;
          case 'vignette':
            return (
              <Vignette
                key={stage}
                eskil={false}
                offset={config.postVignetteOffset}
                darkness={config.postVignetteDarkness}
              />
            );
          case 'kaleidoscope':
            return <primitive key={stage} object={kaleidoscopePass} />;
          case 'slit-scan':
            return <primitive key={stage} object={slitScanPass} />;
          case 'displace':
            return <primitive key={stage} object={displacePass} />;
          case 'fractal':
            return <primitive key={stage} object={fractalPass} />;
          case 'glitch':
            return <primitive key={stage} object={glitchPass} />;
          case 'pixel-sort':
            return <primitive key={stage} object={pixelSortPass} />;
          case 'cellular':
            return <primitive key={stage} object={cellularPass} />;
          case 'moire':
            return <primitive key={stage} object={moirePass} />;
          case 'composite':
            return <primitive key={stage} object={compositePass} />;
          case 'custom-glsl-post':
            return <primitive key={stage} object={customGlslPostPass} />;
          case 'feedback':
            return <primitive key={stage} object={feedbackPass} />;
          case 'posterize':
            return <primitive key={stage} object={posterizePass} />;
          case 'ordered-dither':
            return <primitive key={stage} object={ditherPass} />;
          case 'halftone':
            return <primitive key={stage} object={halftonePass} />;
          case 'edge-detect':
            return <primitive key={stage} object={edgeDetectPass} />;
          case 'edge-capture':
            return <primitive key={stage} object={edgeCapturePass} />;
          case 'radial-blur':
            return <primitive key={stage} object={radialBlurPass} />;
          case 'light-fx':
            return <primitive key={stage} object={lightFxPass} />;
          case 'micro-contrast':
            return <primitive key={stage} object={microContrastPass} />;
          case 'output-grade':
            return <primitive key={stage} object={outputGradePass} />;
          case 'chroma-key':
            return <primitive key={stage} object={chromaKeyPass} />;
          case 'brush-accum':
            return <primitive key={stage} object={brushAccumPass} />;
          default:
            return null;
        }
      })}
      </EffectComposer>
      <PostFxSpanEnd />
    </>
  );
};

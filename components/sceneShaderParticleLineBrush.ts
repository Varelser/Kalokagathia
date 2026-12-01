import { PHYSICS_LOGIC } from './scenePhysicsLogic';

// dmHash11 is defined ONCE by PHYSICS_LOGIC (the head of
// PHYSICS_MOTION_BRANCH_C carries the canonical DM_HASH11_GLSL,
// whose body applyMotionBranchC itself calls). This shader must
// NOT interpolate its own copy: until 2026-12-01 it did, so the
// assembled vertex shader defined dmHash11 twice and failed to
// compile ('dmHash11' : function already has a body) whenever a
// layer with connections rendered through the line system.
// lineJitterOffset and the dash phase below call the
// PHYSICS_LOGIC definition. Pinned by
// scripts/dmhash11-line-shaders.test.mjs.
export const BRUSH_LINE_VERTEX_SHADER = `
  precision highp float;
  #define MOTION_TYPE_COUNT 90.0
  #define VARIANT_OFFSET 17.0
  #define VARIANT_SCALE 11.0
  #define LIFE_TIME_SCALE 60.0
  ${PHYSICS_LOGIC}
  uniform float uTime;
  uniform float uGlobalSpeed; uniform float uGlobalAmp; uniform float uGlobalNoiseScale;
  uniform float uGlobalComplexity;
  uniform float uGlobalEvolution; uniform float uGlobalFidelity; uniform float uGlobalOctaveMult;
  uniform float uGlobalFreq; uniform float uGlobalRadius;
  uniform float uGravity; uniform vec3 uWind; uniform vec3 uSpin;
  uniform float uBoundaryY; uniform float uBoundaryEnabled; uniform float uBoundaryBounce;
  uniform float uViscosity; uniform float uFluidForce;
  uniform float uResistance; uniform float uMoveWithWind; uniform float uNeighborForce;
  uniform float uCollisionMode; uniform float uCollisionRadius; uniform float uRepulsion;
  uniform float uAffectPos;
  uniform float uAudioBassMotion; uniform float uAudioTrebleMotion; uniform float uAudioBassLine; uniform float uAudioTrebleLine; uniform float uAudioPulse; uniform float uAudioMorph; uniform float uAudioShatter; uniform float uAudioTwist; uniform float uAudioBend; uniform float uAudioWarp;
  uniform float uAudioBandAMotion; uniform float uAudioBandBMotion;
  uniform float uInterLayerEnabled; uniform int uInterLayerColliderCount; uniform vec4 uInterLayerColliders[MAX_INTER_LAYER_COLLIDERS]; uniform float uInterLayerStrength; uniform float uInterLayerPadding;
  uniform float uConnectDistance;
  uniform float uOpacity;
  // Hand-drawn jitter (Phase AH): identical twin of the Classic
  // line shader's offset. 0 = exact zero (early-out). TS twin:
  // lib/lineJitter.ts.
  uniform float uLineJitter;
  // Dashed lines (Phase AM): identical twin of the Classic line
  // shader's dash. Length 0 = solid. TS twin: lib/lineDash.ts.
  uniform float uLineDashLength;
  uniform float uLineDashGap;
  uniform float uLife; uniform float uLifeSpread; uniform float uBurst; uniform float uBurstPhase; uniform float uBurstWaveform;
  uniform float uLineWidth;
  attribute vec3 aPosA; attribute vec3 aOffA; attribute vec4 aData1A; attribute vec4 aData2A; attribute vec4 aData3A;
  attribute vec3 aPosB; attribute vec3 aOffB; attribute vec4 aData1B; attribute vec4 aData2B; attribute vec4 aData3B;
  attribute vec2 aLineCoord;
  varying float vAlpha;
  varying float vVelocity;
  varying float vBurst;
  varying float vEdge;
  varying float vAlong;
  varying float vDashCoord;
  vec3 applyAudioSpatialWarp(vec3 pos, vec3 origin, float timeValue, float amp, float phase, float variant) {
    float radiusNorm = clamp(length(pos.xz) / max(1.0, uGlobalRadius), 0.0, 3.0);
    float heightNorm = pos.y / max(1.0, uGlobalRadius);
    float twistAngle = uAudioTwist * (0.35 + variant * 0.85) * heightNorm * 2.8;
    float twistCos = cos(twistAngle);
    float twistSin = sin(twistAngle);
    pos.xz = mat2(twistCos, -twistSin, twistSin, twistCos) * pos.xz;
    float bendWave = sin(timeValue * 2.4 + phase + pos.y * 0.028) + cos(timeValue * 1.7 + phase * 0.7 + pos.x * 0.022);
    pos.x += bendWave * amp * uAudioBend * (0.08 + radiusNorm * 0.12);
    pos.z += cos(timeValue * 2.1 - phase + pos.x * 0.025) * amp * uAudioBend * (0.05 + abs(heightNorm) * 0.14);
    vec3 radialDir = normalize(vec3(pos.x, 0.0, pos.z) + vec3(0.0001));
    float warpWave = sin(length(pos.xz) * 0.045 - timeValue * 3.1 + phase) * 0.5 + 0.5;
    pos += radialDir * amp * uAudioWarp * mix(0.02, 0.12, warpWave) * (0.5 + variant * 0.6);
    pos.y += sin(length(origin.xz) * 0.03 + timeValue * 2.6 + phase) * amp * uAudioWarp * 0.08;
    vec3 tearNoise = noiseVec(pos * (0.04 + uAudioShatter * 0.02) + vec3(timeValue * 1.9 + phase));
    vec3 tearDir = normalize(vec3(tearNoise.x, tearNoise.y * 0.35 + sin(phase + timeValue), tearNoise.z) + vec3(0.0001));
    float tearMask = smoothstep(0.15, 0.95, fract(variant * 7.13 + tearNoise.x * 0.5 + timeValue * 0.12));
    pos += tearDir * amp * uAudioShatter * tearMask * mix(0.02, 0.16, variant);
    return pos;
  }
  float getBurstEnvelope(float lifeProgress) {
    float burstEnvelope = 1.0 - smoothstep(0.0, 0.32, lifeProgress);
    if (uBurstWaveform > 0.5 && uBurstWaveform < 1.5) {
      burstEnvelope *= 0.85 + sin(lifeProgress * 6.28318530718) * 0.15;
    } else if (uBurstWaveform > 1.5 && uBurstWaveform < 2.5) {
      float pulseA = 1.0 - smoothstep(0.0, 0.09, abs(lifeProgress - 0.12));
      float pulseB = 1.0 - smoothstep(0.0, 0.09, abs(lifeProgress - 0.26));
      float pulseC = 1.0 - smoothstep(0.0, 0.09, abs(lifeProgress - 0.41));
      burstEnvelope = max(pulseA, max(pulseB, pulseC));
    } else if (uBurstWaveform >= 2.5) {
      float beatA = 1.0 - smoothstep(0.0, 0.1, abs(lifeProgress - 0.16));
      float beatB = 1.0 - smoothstep(0.0, 0.1, abs(lifeProgress - 0.31));
      burstEnvelope = max(beatA, beatB * 0.82);
    }
    return burstEnvelope;
  }
  vec3 lineJitterOffset(float phase, float random) {
    if (uLineJitter <= 0.0) return vec3(0.0);
    float scale = uLineJitter * max(uGlobalRadius, 1.0) * 0.02;
    vec3 h = vec3(
      dmHash11(phase * 12.9898 + random * 78.233),
      dmHash11(phase * 26.651 + random * 41.317 + 19.19),
      dmHash11(phase * 7.233 + random * 12.9898 + 43.71));
    return (h - 0.5) * 2.0 * scale;
  }
  vec3 getPos(vec3 p, vec3 off, vec4 d1, vec4 d2, vec4 d3) {
    float aPhase = d1.x; float aRandom = d1.y; float aMotionType = d1.z;
    float aBaseRadiusFactor = d1.w; float aSpeedFactor = d2.x; float aAmpFactor = d2.y;
    float aFreqFactor = d2.z; float aVariant = d3.z;
    float radius = aBaseRadiusFactor * uGlobalRadius;
    float speed = aSpeedFactor * uGlobalSpeed * (1.0 + uAudioTrebleMotion * 3.2 + uAudioBandAMotion * 3.2 + uAudioBandBMotion * 3.2);
    float amp = aAmpFactor * uGlobalAmp * (1.0 + uAudioBassMotion * 1.35);
    float trebleJitterMix = 1.0 + uAudioTrebleMotion * 1.8;
    float freq = aFreqFactor * uGlobalFreq * trebleJitterMix;
    float noiseScale = uGlobalNoiseScale * trebleJitterMix;
    float complexity = uGlobalComplexity * mix(1.0, trebleJitterMix, 0.6);
    vec3 result = calculateLayerPosition(
      p, off, aMotionType, uTime,
      speed, amp, freq, radius,
      aPhase, aRandom, uWind, noiseScale,
      uGlobalEvolution, complexity, uFluidForce, uViscosity,
      uGlobalFidelity, uGlobalOctaveMult, uAffectPos,
      uResistance, uMoveWithWind, uNeighborForce,
      uCollisionMode, uCollisionRadius, uRepulsion,
      uGravity, uBoundaryY, uBoundaryEnabled, uBoundaryBounce,
      uInterLayerEnabled, uInterLayerColliderCount, uInterLayerColliders, uInterLayerStrength,
      uInterLayerPadding
    );
    if (uAudioMorph > 0.001) {
      float altMotionType = mod(aMotionType + VARIANT_OFFSET + floor(aVariant * VARIANT_SCALE), MOTION_TYPE_COUNT);
      vec3 morphResult = calculateLayerPosition(
        p, off, altMotionType, uTime * (1.02 + aVariant * 0.12),
        speed, amp, freq * (1.0 + aVariant * 0.15), radius,
        aPhase + 1.7, aRandom, uWind, noiseScale,
        uGlobalEvolution, complexity, uFluidForce, uViscosity,
        uGlobalFidelity, uGlobalOctaveMult, uAffectPos,
        uResistance, uMoveWithWind, uNeighborForce,
        uCollisionMode, uCollisionRadius, uRepulsion,
        uGravity, uBoundaryY, uBoundaryEnabled, uBoundaryBounce,
        uInterLayerEnabled, uInterLayerColliderCount, uInterLayerColliders, uInterLayerStrength,
        uInterLayerPadding
      );
      float morphMix = clamp(uAudioMorph * (0.22 + aVariant * 0.48), 0.0, 0.92);
      result = mix(result, morphResult, morphMix);
    }
    return applyAudioSpatialWarp(result, off, uTime, amp, aPhase, aVariant) + lineJitterOffset(aPhase, aRandom);
  }
  void main() {
    vec3 pA = getPos(aPosA, aOffA, aData1A, aData2A, aData3A);
    vec3 pB = getPos(aPosB, aOffB, aData1B, aData2B, aData3B);
    if (length(uSpin) > 0.001) {
      pA = rotate(rotate(rotate(pA, vec3(1,0,0), uSpin.x * uTime), vec3(0,1,0), uSpin.y * uTime), vec3(0,0,1), uSpin.z * uTime);
      pB = rotate(rotate(rotate(pB, vec3(1,0,0), uSpin.x * uTime), vec3(0,1,0), uSpin.y * uTime), vec3(0,0,1), uSpin.z * uTime);
    }
    float dist = distance(pA, pB);
    vec3 rigidA = aPosA * aData1A.w * uGlobalRadius + aOffA;
    vec3 rigidB = aPosB * aData1B.w * uGlobalRadius + aOffB;
    float velocityA = length(pA - rigidA);
    float velocityB = length(pB - rigidB);
    vVelocity = clamp((velocityA + velocityB) / max(1.0, uGlobalRadius * 0.35), 0.0, 1.5);
    vBurst = 0.0;
    if (uLife > 0.0) {
      float lifeA = max(4.0, uLife * mix(1.0 - uLifeSpread, 1.0 + uLifeSpread, aData3A.y));
      float lifeB = max(4.0, uLife * mix(1.0 - uLifeSpread, 1.0 + uLifeSpread, aData3B.y));
      float lifeProgressA = fract((uTime * LIFE_TIME_SCALE) / lifeA + aData3A.x + uBurstPhase);
      float lifeProgressB = fract((uTime * LIFE_TIME_SCALE) / lifeB + aData3B.x + uBurstPhase);
      vBurst = max(getBurstEnvelope(lifeProgressA), getBurstEnvelope(lifeProgressB)) * clamp(uBurst, 0.0, 2.0);
    }
    float audioLineBoost = 1.0 + uAudioBassLine * 0.95 + uAudioTrebleLine * 0.45 + uAudioPulse * 1.05;
    vAlpha = (1.0 - smoothstep(0.0, uConnectDistance, dist)) * uOpacity * audioLineBoost;
    if (dist > uConnectDistance) vAlpha = 0.0;
    // Dashed lines (Phase AM): same coordinate grammar as the
    // Classic shader (along-segment distance + midpoint hash
    // phase). TS twin: lib/lineDash.ts.
    vDashCoord = aLineCoord.x * dist;
    if (uLineDashLength > 0.0) {
      vec3 dashMid = (pA + pB) * 0.5;
      float dashPhase = dmHash11(dashMid.x * 12.9898 + dashMid.y * 78.233 + dashMid.z * 37.719) * 61.7;
      vDashCoord += dashPhase;
    }
    vAlong = aLineCoord.x;
    vEdge = abs(aLineCoord.y);
    vec3 center = mix(pA, pB, vAlong);
    vec3 lineDir = normalize(pB - pA + vec3(0.0001));
    vec3 viewDir = normalize(cameraPosition - center + vec3(0.0001));
    vec3 sideDir = cross(viewDir, lineDir);
    float sideLen = length(sideDir);
    if (sideLen < 0.0001) sideDir = cross(vec3(0.0, 1.0, 0.0), lineDir);
    sideDir = normalize(sideDir + vec3(0.0001));
    float width = uLineWidth * (1.0 + vVelocity * 0.3 + vBurst * 0.18) * mix(0.9, 0.72, abs(aLineCoord.y));
    vec3 finalPos = center + sideDir * aLineCoord.y * width;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(finalPos, 1.0);
  }
`;

export const BRUSH_LINE_FRAGMENT_SHADER = `
  precision highp float;
  varying float vAlpha;
  varying float vVelocity;
  varying float vBurst;
  varying float vEdge;
  varying float vAlong;
  varying float vDashCoord;
  uniform float uLineDashLength;
  uniform float uLineDashGap;
  uniform vec3 uColor;
  uniform float uContrast;
  uniform float uInkMode;
  uniform float uGlow;
  uniform float uTime;
  uniform float uLineVelocityGlow;
  uniform float uLineVelocityAlpha;
  uniform float uLineBurstPulse;
  uniform float uLineShimmer;
  uniform float uLineFlickerSpeed;
  uniform float uHueShift;
  uniform float uLineSoftness;
  uniform float uBrushStyle;
  vec3 rgb2hsv(vec3 c) {
    vec4 K = vec4(0.0, -1.0/3.0, 2.0/3.0, -1.0);
    vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
    vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
    float d = q.x - min(q.w, q.y);
    float e = 1.0e-10;
    return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
  }
  vec3 hsv2rgb(vec3 c) {
    vec4 K = vec4(1.0, 2.0/3.0, 1.0/3.0, 3.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
  }
  void main() {
    if (vAlpha <= 0.01) discard;
    // Dashed lines (Phase AM): drop the gap spans (twin of the
    // Classic shader). Length 0 never enters — solid lines.
    if (uLineDashLength > 0.0) {
      float dashPeriod = uLineDashLength + uLineDashGap;
      if (dashPeriod > 0.0 && mod(vDashCoord, dashPeriod) > uLineDashLength) discard;
    }
    float glow = max(0.0, uGlow);
    float velocityGlow = 1.0 + vVelocity * uLineVelocityGlow;
    float velocityAlpha = 1.0 + vVelocity * uLineVelocityAlpha;
    float burstAlpha = 1.0 + vBurst * uLineBurstPulse;
    float shimmer = mix(1.0, 0.55 + 0.45 * sin(uTime * max(0.05, uLineFlickerSpeed) * (2.4 + vVelocity * 1.5) + vBurst * 8.0), clamp(uLineShimmer, 0.0, 1.0));
    float softnessExp = mix(4.5, 1.15, clamp(uLineSoftness, 0.0, 1.0));
    float edgeFade = pow(max(0.0, 1.0 - vEdge), softnessExp);
    float brushTexture = 0.82 + 0.18 * sin(vAlong * 26.0 + uTime * 3.1 + vVelocity * 7.0);
    float filamentTexture = 0.55 + 0.45 * sin(vAlong * 44.0 - uTime * 5.6 + vVelocity * 9.0);
    float strand = mix(brushTexture, filamentTexture, clamp(uBrushStyle, 0.0, 1.0));
    float coreBoost = mix(1.0, 1.2 + (1.0 - vEdge) * 0.85, clamp(uBrushStyle, 0.0, 1.0));
    float alpha = clamp(vAlpha * max(0.4, uContrast) * (1.0 + glow * 0.22) * velocityAlpha * burstAlpha * shimmer * edgeFade * strand * coreBoost, 0.0, 1.0);
    vec3 finalColor = uColor;
    if (abs(uHueShift) > 0.001) {
      vec3 hsv = rgb2hsv(finalColor);
      hsv.x = fract(hsv.x + uHueShift);
      finalColor = hsv2rgb(hsv);
    }
    finalColor *= mix(1.0, 1.0 + glow * 0.16 + vVelocity * 0.12, clamp(uBrushStyle, 0.0, 1.0));
    finalColor = mix(finalColor, vec3(1.0) - finalColor, uInkMode);
    gl_FragColor = vec4(finalColor, mix(alpha, min(1.0, alpha * 1.1), uInkMode));
  }
`;

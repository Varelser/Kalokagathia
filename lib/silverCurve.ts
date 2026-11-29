// Silver-gelatin monochrome tone curve (Area 3, Phase 3B).
//
// Source: the Area 3 detail spec §3.2 — an AgX-style log-domain
// Hermite S-curve with the 18% middle-grey pivot held fixed:
// y(0)=0, y(1)=1, monotone increasing, C1 continuous, and the
// pivot's input position derived from 0.18 so contrast changes
// never move middle grey. There is no single academic standard
// for a monochrome film curve; this is the spec's construction
// (AgX log EV normalisation × Hurter–Driffield shape).
//
// This module is the single source for both the GLSL body the
// output grade pass compiles and the JS mirror the unit tests
// run the spec's mandatory monotonicity sweep against.

export interface SilverCurveParams {
  /** Log-domain window lower bound (EV). Spec example: -10. */
  minEv: number;
  /** Log-domain window upper bound (EV). Spec example: +6.5. */
  maxEv: number;
  /** Output value at the pivot. Spec example: 0.45. */
  pivotY: number;
  /** Slope at the pivot. Spec range: 1.35 – 2.2. */
  contrast: number;
  /** Toe shaping. Spec range: 1.2 – 2.5. */
  toeGamma: number;
  /** Shoulder shaping. Spec range: 1.2 – 2.5. */
  shoulderGamma: number;
}

export const SILVER_CURVE_DEFAULTS: SilverCurveParams = {
  minEv: -10,
  maxEv: 6.5,
  pivotY: 0.45,
  // House default within the spec's ranges (contrast 1.35–2.2,
  // gammas 1.2–2.5), chosen at the strong end: the registered
  // standard scene is a dim splat field whose band sits in the
  // toe, and the spec window (-10..+6.5 EV) is kept intact for
  // HDR headroom, so the widening has to come from the shape.
  // At these values the gate-4 band (luma 4..51) spans 0.339 of
  // the output range (line: 0.25). Weaker shapes are one knob
  // away if visual QA disagrees; see AREA3_PHASE3B records.
  contrast: 2.2,
  toeGamma: 2.2,
  shoulderGamma: 2.2,
};

/** Pivot input position: (log2(0.18) - minEv) / (maxEv - minEv) ≈ 0.456. */
export function silverPivotX(p: SilverCurveParams): number {
  return (Math.log2(0.18) - p.minEv) / (p.maxEv - p.minEv);
}

/** JS mirror of the GLSL below; identical branch structure. */
export function silverCurveJs(lLinear: number, exposureMult: number, p: SilverCurveParams): number {
  const l = Math.max(lLinear * exposureMult, 1e-10);
  const px = silverPivotX(p);
  const py = p.pivotY;
  const x = Math.min(1, Math.max(0, (Math.log2(l) - p.minEv) / (p.maxEv - p.minEv)));
  if (x <= px) {
    const t = x / Math.max(px, 1e-5);
    const k = Math.max((p.contrast * px) / Math.max(py, 1e-5), 1.0);
    const pp = k + (p.toeGamma * k - k) * 0.5;
    const tp = Math.pow(t, pp);
    return (py * tp) / (tp + (1.0 - t) * Math.max(pp - 1.0, 0.0) * 0.25 + 1e-6) * (1.0 + 1e-6);
  }
  const t = (1.0 - x) / Math.max(1.0 - px, 1e-5);
  const k = Math.max((p.contrast * (1.0 - px)) / Math.max(1.0 - py, 1e-5), 1.0);
  const pp = k + (p.shoulderGamma * k - k) * 0.5;
  const tp = Math.pow(t, pp);
  const s = tp / (tp + (1.0 - t) * Math.max(pp - 1.0, 0.0) * 0.25 + 1e-6);
  return 1.0 - (1.0 - py) * s;
}

/**
 * GLSL body. Parameters arrive as uniforms of the host pass
 * (uSilverMinEv / uSilverMaxEv / uSilverPivotY / uSilverContrast
 * / uSilverToeGamma / uSilverShoulderGamma); the pivot x is
 * derived in-shader from 0.18 exactly as in the JS mirror.
 */
export const SILVER_CURVE_GLSL = /* glsl */ `
uniform float uSilverMinEv;
uniform float uSilverMaxEv;
uniform float uSilverPivotY;
uniform float uSilverContrast;
uniform float uSilverToeGamma;
uniform float uSilverShoulderGamma;

float silverGelatinCurve(float lLinear, float exposureMult) {
  float l = max(lLinear * exposureMult, 1e-10);
  float pivotX = (log2(0.18) - uSilverMinEv) / (uSilverMaxEv - uSilverMinEv);
  float pivotY = uSilverPivotY;
  float x = clamp((log2(l) - uSilverMinEv) / (uSilverMaxEv - uSilverMinEv), 0.0, 1.0);
  if (x <= pivotX) {
    float t = x / max(pivotX, 1e-5);
    float k = max(uSilverContrast * pivotX / max(pivotY, 1e-5), 1.0);
    float p = mix(k, uSilverToeGamma * k, 0.5);
    float tp = pow(t, p);
    return pivotY * tp / (tp + (1.0 - t) * max(p - 1.0, 0.0) * 0.25 + 1e-6) * (1.0 + 1e-6);
  }
  float t = (1.0 - x) / max(1.0 - pivotX, 1e-5);
  float k = max(uSilverContrast * (1.0 - pivotX) / max(1.0 - pivotY, 1e-5), 1.0);
  float p = mix(k, uSilverShoulderGamma * k, 0.5);
  float tp = pow(t, p);
  float s = tp / (tp + (1.0 - t) * max(p - 1.0, 0.0) * 0.25 + 1e-6);
  return 1.0 - (1.0 - pivotY) * s;
}
`;

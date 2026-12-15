// lib/gpgpuHairScatter.ts
// Hair scattering after Marschner et al. (2003), "Light
// Scattering from Human Hair Fibers": the factored BCSDF
//   S = sum_p M_p(theta_h) * N_p(phi) / cos^2(theta_d),
//   p in {R, TT, TRT},
// with Gaussian longitudinal lobes whose shifts and widths
// follow the ratios of Marschner's Table 1 (alpha_TT =
// -alpha_R/2, alpha_TRT = -3 alpha_R/2, beta_TT = beta_R/2,
// beta_TRT = 2 beta_R).
//
// The azimuthal functions N_p are evaluated by the practical
// scheme of d'Eon et al. (2011), "An Energy-Conserving Hair
// Reflectance Model", section 5.1:
//   N_p(phi) = (1/2) * integral_{-1}^{1} A(p, h)
//              * D_p(phi - Phi(p, h)) dh,
// where Phi(p, h) is the smooth-cylinder exit azimuth for
// path p at fiber offset h (computed here by an explicit 2D
// ray trace through the unit circle, which is Marschner's
// path geometry evaluated directly), D_p is the wrapped
// Gaussian detector (d'Eon eq. 11, width = beta_p), and
// A(p, h) is the attenuation of d'Eon eq. 13 with the common
// classical Fresnel factor (their simplification: the
// Bravais virtual-index Fresnel terms are not used). The
// integral is evaluated with a fixed 16-point Gauss-Legendre
// quadrature, so evaluation is deterministic. Caustics are
// included consistently by the quadrature; Marschner's
// ad-hoc glint replacement lobe is not used.
//
// Scope (recorded in the E03-S2c design): circular cross
// section (no eccentricity), far-field single-fiber BCSDF
// (no inter-fiber multiple scattering or shadowing), three
// lobes only, and the longitudinal functions stay
// Marschner's Gaussians (d'Eon's non-Gaussian longitudinal
// function is not adopted). Absorption is RGB inside the
// module; the authoring keys supply a gray value.
//
// Angle conventions: for a unit fiber tangent t and a
// direction w from the fiber point, the inclination is
// asin(w . t). theta_i and theta_o are both in the TOWARD
// convention (Marschner): theta_i is the inclination of the
// direction from the fiber point toward the light, theta_o
// of the direction toward the viewer. (The incident
// propagation direction has the opposite sign; mixing the
// two conventions in theta_h = (theta_o + theta_i) / 2
// cancels the half angle and kills the specular lobe —
// E03S2C-1.)
// phi is the azimuthal difference in the normal plane in
// the toward convention: phi = azimuth(view) - azimuth
// (light), so R concentrates near phi = 0 and TT near
// phi = +/- pi.

export interface HairScatterParams {
  /** Longitudinal roughness of the R lobe, radians (beta_R). */
  betaR: number;
  /** Longitudinal shift of the R lobe, radians (alpha_R). */
  alphaR: number;
  /** Volume absorption per unit length, RGB (sigma_a). */
  sigmaA: readonly [number, number, number];
  /** Index of refraction (eta). */
  eta: number;
}

export const HAIR_SCATTER_DEFAULTS: HairScatterParams = {
  betaR: (7.5 * Math.PI) / 180,
  alphaR: (-7.5 * Math.PI) / 180,
  sigmaA: [0.5, 0.5, 0.5],
  eta: 1.55,
};

export type HairLobe = 0 | 1 | 2; // 0 = R, 1 = TT, 2 = TRT

const SQRT_2PI = Math.sqrt(2 * Math.PI);
const TWO_PI = 2 * Math.PI;

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function wrapPi(x: number): number {
  let r = x % TWO_PI;
  if (r > Math.PI) r -= TWO_PI;
  if (r < -Math.PI) r += TWO_PI;
  return r;
}

/** Unit-integral Gaussian pdf with standard deviation beta. */
export function hairGaussianPdf(x: number, beta: number): number {
  const b = Math.max(beta, 1e-6);
  return Math.exp(-(x * x) / (2 * b * b)) / (b * SQRT_2PI);
}

/** Wrapped Gaussian detector D (d'Eon eq. 11). */
export function hairWrappedGaussian(x: number, beta: number): number {
  let s = 0;
  for (let k = -2; k <= 2; k++) s += hairGaussianPdf(x - k * TWO_PI, beta);
  return s;
}

export function hairLobeBeta(p: HairLobe, params: HairScatterParams): number {
  if (p === 0) return params.betaR;
  if (p === 1) return params.betaR / 2;
  return params.betaR * 2;
}

export function hairLobeAlpha(p: HairLobe, params: HairScatterParams): number {
  if (p === 0) return params.alphaR;
  if (p === 1) return -params.alphaR / 2;
  return (-3 * params.alphaR) / 2;
}

/** Longitudinal scattering M_p at half-angle thetaH. */
export function hairLongitudinal(p: HairLobe, thetaH: number, params: HairScatterParams): number {
  return hairGaussianPdf(thetaH - hairLobeAlpha(p, params), hairLobeBeta(p, params));
}

/** Unpolarized dielectric Fresnel reflectance. */
export function hairFresnel(cosI: number, n1: number, n2: number): number {
  const c = clamp(cosI, 0, 1);
  const sinI = Math.sqrt(Math.max(0, 1 - c * c));
  const sinT = (n1 / n2) * sinI;
  if (sinT >= 1) return 1;
  const cosT = Math.sqrt(1 - sinT * sinT);
  const rs = ((n1 * c - n2 * cosT) / (n1 * c + n2 * cosT)) ** 2;
  const rp = ((n1 * cosT - n2 * c) / (n1 * cosT + n2 * c)) ** 2;
  return 0.5 * (rs + rp);
}

/** Inclination-corrected index (Bravais effective index). */
export function hairEtaPrime(thetaI: number, eta: number): number {
  const s = Math.sin(thetaI);
  return Math.sqrt(Math.max(eta * eta - s * s, 1e-9)) / Math.max(Math.cos(thetaI), 1e-6);
}

function refract2(
  ix: number, iy: number, nx: number, ny: number, ratio: number,
): [number, number] | null {
  const cosI = -(ix * nx + iy * ny);
  const k = 1 - ratio * ratio * (1 - cosI * cosI);
  if (k < 0) return null;
  const f = ratio * cosI - Math.sqrt(k);
  return [ratio * ix + f * nx, ratio * iy + f * ny];
}

function reflect2(ix: number, iy: number, nx: number, ny: number): [number, number] {
  const d = ix * nx + iy * ny;
  return [ix - 2 * d * nx, iy - 2 * d * ny];
}

/**
 * Smooth-cylinder exit azimuth Phi(p, h) in the toward
 * convention, by an explicit 2D trace through the unit
 * circle at fiber offset h with effective index etaPrime.
 * The incoming propagation azimuth is 0; the toward
 * azimuth of the light is pi, hence the -pi shift.
 */
export function hairSmoothPathAzimuth(p: HairLobe, h: number, etaPrime: number): number {
  const hh = clamp(h, -0.999999, 0.999999);
  const sq = Math.sqrt(1 - hh * hh);
  const p0: [number, number] = [-sq, hh];
  const d: [number, number] = [1, 0];
  let out: [number, number] | null;
  if (p === 0) {
    out = reflect2(d[0], d[1], p0[0], p0[1]);
  } else {
    const d1 = refract2(d[0], d[1], p0[0], p0[1], 1 / etaPrime);
    if (!d1) return Number.NaN;
    const s1 = -2 * (p0[0] * d1[0] + p0[1] * d1[1]);
    const p1: [number, number] = [p0[0] + s1 * d1[0], p0[1] + s1 * d1[1]];
    if (p === 1) {
      out = refract2(d1[0], d1[1], -p1[0], -p1[1], etaPrime);
    } else {
      const d2 = reflect2(d1[0], d1[1], p1[0], p1[1]);
      const s2 = -2 * (p1[0] * d2[0] + p1[1] * d2[1]);
      const p2: [number, number] = [p1[0] + s2 * d2[0], p1[1] + s2 * d2[1]];
      out = refract2(d2[0], d2[1], -p2[0], -p2[1], etaPrime);
    }
  }
  if (!out) return Number.NaN;
  return wrapPi(Math.atan2(out[1], out[0]) - Math.PI);
}

/** Attenuation A(p, h) (d'Eon eq. 13 form), RGB. */
export function hairAttenuation(
  p: HairLobe, h: number, thetaI: number, thetaD: number, params: HairScatterParams,
): [number, number, number] {
  return hairAttenuationCore(p, h, thetaD, params, hairEtaPrime(thetaI, params.eta), hairCosThetaT(thetaI, params.eta));
}

/** cos(theta_t) for the transmitted longitudinal angle. */
function hairCosThetaT(thetaI: number, eta: number): number {
  const sinTt = Math.sin(thetaI) / eta;
  return Math.sqrt(Math.max(1 - sinTt * sinTt, 1e-9));
}

/**
 * Attenuation with the lobe-independent quantities (etaP,
 * cosTt) supplied by the caller (E03S2C-3): the azimuthal
 * quadrature used to recompute them for every (lobe, node)
 * pair — 48 times per shaded point — although they depend
 * only on (thetaI, eta). Same operations, same order, so the
 * results are bit-identical.
 */
function hairAttenuationCore(
  p: HairLobe, h: number, thetaD: number, params: HairScatterParams,
  etaP: number, cosTt: number,
): [number, number, number] {
  const gammaI = Math.asin(clamp(h, -1, 1));
  const gammaT = Math.asin(clamp(h / etaP, -1, 1));
  const cosF = clamp(Math.cos(thetaD) * Math.cos(gammaI), 0, 1);
  const f = hairFresnel(cosF, 1, params.eta);
  if (p === 0) return [f, f, f];
  // Chord length through the unit fiber at offset h
  // (E03S2C-2): 2 * cos(gammaT) — the same chord the smooth-
  // path trace walks (s1 in hairSmoothPathAzimuth). The old
  // 2 * (1 + cos(2 * gammaT)) = 4 cos^2(gammaT) doubled the
  // absorption path (seg = 4 at gammaT = 0, where the fiber
  // diameter is 2).
  const seg = 2 * Math.cos(gammaT);
  const base = (1 - f) * (1 - f) * Math.pow(f, p - 1);
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    out[c] = base * Math.exp(((-params.sigmaA[c] / cosTt) * seg * p));
  }
  return out;
}

/* ---- fixed 16-point Gauss-Legendre quadrature on [-1, 1],
   nodes and weights computed once by Newton iteration on
   the Legendre polynomial (deterministic). ---- */
const GL16: { x: Float64Array; w: Float64Array } = (() => {
  const n = 16;
  const x = new Float64Array(n);
  const w = new Float64Array(n);
  for (let i = 0; i < Math.ceil(n / 2); i++) {
    let z = Math.cos((Math.PI * (i + 0.75)) / (n + 0.5));
    for (let it = 0; it < 100; it++) {
      let p0 = 1;
      let p1 = 0;
      for (let j = 0; j < n; j++) {
        const p2 = p1;
        p1 = p0;
        p0 = (((2 * j + 1) * z * p1 - j * p2) / (j + 1));
      }
      const dp = (n * (z * p0 - p1)) / (z * z - 1);
      const dz = -p0 / dp;
      z += dz;
      if (Math.abs(dz) < 1e-15) break;
    }
    let p0 = 1;
    let p1 = 0;
    for (let j = 0; j < n; j++) {
      const p2 = p1;
      p1 = p0;
      p0 = (((2 * j + 1) * z * p1 - j * p2) / (j + 1));
    }
    const dp = (n * (z * p0 - p1)) / (z * z - 1);
    x[i] = -z;
    x[n - 1 - i] = z;
    const wi = 2 / ((1 - z * z) * dp * dp);
    w[i] = wi;
    w[n - 1 - i] = wi;
  }
  return { x, w };
})();

/** Azimuthal scattering N_p (d'Eon eq. 10), RGB. */
export function hairAzimuthal(
  p: HairLobe, phi: number, thetaI: number, thetaO: number, params: HairScatterParams,
): [number, number, number] {
  const etaP = hairEtaPrime(thetaI, params.eta);
  const thetaD = (thetaO - thetaI) / 2;
  const cosTt = hairCosThetaT(thetaI, params.eta);
  const beta = hairLobeBeta(p, params);
  let r = 0;
  let g = 0;
  let b = 0;
  for (let j = 0; j < GL16.x.length; j++) {
    const h = GL16.x[j];
    const phiC = hairSmoothPathAzimuth(p, h, etaP);
    if (!Number.isFinite(phiC)) continue;
    const det = hairWrappedGaussian(phi - phiC, beta);
    if (det <= 0) continue;
    const att = hairAttenuationCore(p, h, thetaD, params, etaP, cosTt);
    const wgt = GL16.w[j] * det;
    r += wgt * att[0];
    g += wgt * att[1];
    b += wgt * att[2];
  }
  return [0.5 * r, 0.5 * g, 0.5 * b];
}

/**
 * All three lobes' azimuthal scattering in one quadrature
 * pass (E03S2C-3): the connection side shades every vertex
 * per frame, and the three per-lobe passes used to redo the
 * lobe-independent work (etaP, cosTt, and inside the
 * attenuation the per-node gamma / Fresnel block) three
 * times. Each lobe still accumulates its node contributions
 * in the same order with the same operations, so the values
 * are bit-identical to three hairAzimuthal calls.
 */
function hairAzimuthalAll(
  phi: number, thetaI: number, thetaO: number, params: HairScatterParams,
): [[number, number, number], [number, number, number], [number, number, number]] {
  const etaP = hairEtaPrime(thetaI, params.eta);
  const thetaD = (thetaO - thetaI) / 2;
  const cosTt = hairCosThetaT(thetaI, params.eta);
  const lobes: HairLobe[] = [0, 1, 2];
  const betas = lobes.map((p) => hairLobeBeta(p, params));
  const acc: [number, number, number][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let j = 0; j < GL16.x.length; j++) {
    const h = GL16.x[j];
    for (let li = 0; li < 3; li++) {
      const p = lobes[li];
      const phiC = hairSmoothPathAzimuth(p, h, etaP);
      if (!Number.isFinite(phiC)) continue;
      const det = hairWrappedGaussian(phi - phiC, betas[li]);
      if (det <= 0) continue;
      const att = hairAttenuationCore(p, h, thetaD, params, etaP, cosTt);
      const wgt = GL16.w[j] * det;
      acc[li][0] += wgt * att[0];
      acc[li][1] += wgt * att[1];
      acc[li][2] += wgt * att[2];
    }
  }
  return [
    [0.5 * acc[0][0], 0.5 * acc[0][1], 0.5 * acc[0][2]],
    [0.5 * acc[1][0], 0.5 * acc[1][1], 0.5 * acc[1][2]],
    [0.5 * acc[2][0], 0.5 * acc[2][1], 0.5 * acc[2][2]],
  ];
}

/** The full factored BCSDF S(theta_i, theta_o, phi), RGB. */
export function hairScatterS(
  thetaI: number, thetaO: number, phi: number, params: HairScatterParams,
): [number, number, number] {
  const thetaH = (thetaO + thetaI) / 2;
  const thetaD = (thetaO - thetaI) / 2;
  const cosD = Math.cos(thetaD);
  const denom = Math.max(cosD * cosD, 1e-4);
  const out: [number, number, number] = [0, 0, 0];
  const lobes: HairLobe[] = [0, 1, 2];
  const ns = hairAzimuthalAll(phi, thetaI, thetaO, params);
  for (const p of lobes) {
    const m = hairLongitudinal(p, thetaH, params);
    if (m <= 0) continue;
    const n = ns[p];
    for (let c = 0; c < 3; c++) out[c] += (m * n[c]) / denom;
  }
  return out;
}

/**
 * Shading entry for drawing: evaluates S for one fiber
 * point with unit tangent, direction to the light and
 * direction to the viewer (all unit, world space). The
 * material twist angle does not enter: for a circular
 * cross section the scattering is rotationally symmetric
 * about the fiber axis.
 */
export function shadeFiberPoint(
  tangent: readonly [number, number, number],
  lightDir: readonly [number, number, number],
  viewDir: readonly [number, number, number],
  params: HairScatterParams,
): [number, number, number] {
  const tl = Math.hypot(tangent[0], tangent[1], tangent[2]) || 1;
  const t: [number, number, number] = [tangent[0] / tl, tangent[1] / tl, tangent[2] / tl];
  // Input defense (E03S2C-4): lightDir / viewDir were used raw
  // on a comment-only unit-length contract, so a scaled or
  // degenerate direction silently skewed theta_i / theta_o
  // (asin of an out-of-range dot, clamped) and the azimuth.
  // They are normalized here like the tangent, but the
  // degenerate case differs: the tangent falls through on
  // its `|| 1` divisor (a zero tangent still shades), while
  // a zero or non-finite light / view direction shades
  // black. The finiteness test is explicit because hypot
  // of an infinite component is Infinity, which passes a
  // bare `> 1e-12` test and would divide into NaN.
  // (The theta_i sign convention is E03S2C-1's item and is
  // NOT changed here: dotL stays as the current form has
  // it.)
  const ll0 = Math.hypot(lightDir[0], lightDir[1], lightDir[2]);
  const vl0 = Math.hypot(viewDir[0], viewDir[1], viewDir[2]);
  if (!Number.isFinite(ll0) || !Number.isFinite(vl0) || !(ll0 > 1e-12) || !(vl0 > 1e-12)) return [0, 0, 0];
  const ld: [number, number, number] = [lightDir[0] / ll0, lightDir[1] / ll0, lightDir[2] / ll0];
  const vd: [number, number, number] = [viewDir[0] / vl0, viewDir[1] / vl0, viewDir[2] / vl0];
  const dotL = ld[0] * t[0] + ld[1] * t[1] + ld[2] * t[2];
  const dotV = vd[0] * t[0] + vd[1] * t[1] + vd[2] * t[2];
  const thetaI = Math.asin(clamp(dotL, -1, 1));
  const thetaO = Math.asin(clamp(dotV, -1, 1));
  // Azimuthal difference in the normal plane.
  const lx = ld[0] - dotL * t[0];
  const ly = ld[1] - dotL * t[1];
  const lz = ld[2] - dotL * t[2];
  const vx = vd[0] - dotV * t[0];
  const vy = vd[1] - dotV * t[1];
  const vz = vd[2] - dotV * t[2];
  const ll = Math.hypot(lx, ly, lz);
  const vl = Math.hypot(vx, vy, vz);
  let phi = 0;
  if (ll > 1e-9 && vl > 1e-9) {
    const ux = lx / ll;
    const uy = ly / ll;
    const uz = lz / ll;
    // u' = t x u
    const wx = t[1] * uz - t[2] * uy;
    const wy = t[2] * ux - t[0] * uz;
    const wz = t[0] * uy - t[1] * ux;
    phi = Math.atan2(vx * wx + vy * wy + vz * wz, vx * ux + vy * uy + vz * uz);
  }
  return hairScatterS(thetaI, thetaO, phi, params);
}

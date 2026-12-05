// ── PBF density constraint (SOLVER-PBF-DENSITY step 3):
// lambda + delta passes ──
// The XPBD-family density constraint on the main pool,
// ported from the CPU twin in lib/gpgpuPbfDensity.ts (which
// shares the XPBD core's discipline in
// lib/xpbdConstraints.ts). Per frame, a lambda pass prices
// every particle's delta-lambda from the position pass's
// output, then a delta pass applies the Jacobi correction
// (with the artificial-pressure term s_corr) ping-ponging
// over the position target, exactly the grains pile
// solver's pass shape — the kernel pair (Poly6 density,
// Spiky gradient) is the twin's independent definition,
// NOT the SPH density's.
//
// Candidate source: the frame's cell sort when the passes
// resolved it (the grid's cell size IS the support radius
// h — the step-1 sharing condition, held by construction),
// otherwise the complete scan over the position texture.
//
// The passes run only while resolvePbfDensityPlan is
// active; while off, no material is built from these
// strings and no pass runs — the legacy frame is verbatim.

const PBF_PREAMBLE = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform float uTexSizeF;
  uniform float uPbfH;
  uniform float uPbfRho0;
  uniform sampler2D uGrainsSortTex;
  uniform bool  uGrainsCellSort;
  uniform float uGrainsCellOrigin;
  uniform float uGrainsCellSize;
  uniform vec3  uGrainsCellDims;
  varying vec2 vUv;
  float grainsCellKeyAt(float idx) {
    vec2 uv = (vec2(mod(idx, uTexSizeF), floor(idx / uTexSizeF)) + 0.5) / uTexSizeF;
    return texture2D(uGrainsSortTex, uv).z;
  }
  float grainsCellLowerBound(float K) {
    float total = uTexSizeF * uTexSizeF;
    float lo = 0.0;
    float hi = total;
    for (int s = 0; s < 24; s++) {
      if (lo >= hi) break;
      float mid = floor((lo + hi) * 0.5);
      if (grainsCellKeyAt(mid) > K) lo = mid + 1.0;
      else hi = mid;
    }
    return lo;
  }
  vec3 grainsCellOf(vec3 p) {
    return clamp(floor((p - uGrainsCellOrigin) / uGrainsCellSize), vec3(0.0), uGrainsCellDims - vec3(1.0));
  }
  float grainsCellKeyOf(vec3 cell) {
    return (cell.x * uGrainsCellDims.y + cell.y) * uGrainsCellDims.z + cell.z;
  }
  float pbfPoly6(float d, float h) {
    if (d >= h) return 0.0;
    float coef = 315.0 / (64.0 * 3.14159265 * pow(h, 9.0));
    float t = h * h - d * d;
    return coef * t * t * t;
  }
  // Spiky gradient factor: grad W_ij = pbfSpikyFactor * r_ij.
  float pbfSpikyFactor(float d, float h) {
    float coef = -45.0 / (3.14159265 * pow(h, 6.0));
    float t = h - d;
    return coef * t * t / max(d, 0.0001);
  }
`;

const PBF_CELL_OPEN = /* glsl */ `
      if (uGrainsCellSort) {
        vec3 myCell = grainsCellOf(pos);
        for (int gz = -1; gz <= 1; gz++)
        for (int gy = -1; gy <= 1; gy++)
        for (int gx = -1; gx <= 1; gx++) {
          vec3 cell = myCell + vec3(float(gx), float(gy), float(gz));
          if (cell.x < 0.0 || cell.y < 0.0 || cell.z < 0.0
            || cell.x >= uGrainsCellDims.x || cell.y >= uGrainsCellDims.y || cell.z >= uGrainsCellDims.z) continue;
          float cellKey = grainsCellKeyOf(cell);
          float start = grainsCellLowerBound(cellKey);
          float total = uTexSizeF * uTexSizeF;
          for (float k = start; k < total; k += 1.0) {
            vec4 entry = texture2D(uGrainsSortTex, (vec2(mod(k, uTexSizeF), floor(k / uTexSizeF)) + 0.5) / uTexSizeF);
            if (entry.z < cellKey) break;
            vec2 sUv = entry.xy;
            if (length(sUv - vUv) < 1.5 / uTexSizeF) continue;
`;

const PBF_SCAN_OPEN = /* glsl */ `
      } else {
        float total = uTexSizeF * uTexSizeF;
        float strideP = total > 65536.0 ? ceil(total / 65536.0) : 1.0;
        for (float fi = 0.0; fi < 65536.0; fi += 1.0) {
          float si = fi * strideP;
          if (si >= total) break;
          vec2 sUv = (vec2(mod(si, uTexSizeF), floor(si / uTexSizeF)) + 0.5) / uTexSizeF;
          if (length(sUv - vUv) < 1.5 / uTexSizeF) continue;
`;

const PBF_LOOP_CLOSE = /* glsl */ `
          }
        }
`;

// Lambda pass: writes vec4(deltaLambda, rho, 0, 1) per
// texel from the positions in uPosTex. deltaLambda is the
// XPBD core's form (lib/xpbdConstraints.ts xpbdDeltaLambda
// with lambda reset per substep): -C / (denom + alphaTilde)
// with denom = (|sum grad W|^2 + sum |grad W|^2) / rho0^2.
export const PBF_DENSITY_LAMBDA_FRAG = PBF_PREAMBLE + /* glsl */ `
  uniform float uPbfAlphaTilde;
  void main() {
    vec3 pos = texture2D(uPosTex, vUv).xyz;
    float h = max(uPbfH, 0.001);
    float h2 = h * h;
    float rho0 = max(uPbfRho0, 0.000000001);
    float rho = pbfPoly6(0.0, h);
    vec3 gradSum = vec3(0.0);
    float gradSq = 0.0;
    float count = 0.0;
    {
` + PBF_CELL_OPEN + /* glsl */ `
            vec3 oPos = texture2D(uPosTex, sUv).xyz;
            vec3 r = pos - oPos;
            float d2 = dot(r, r);
            if (d2 < h2 && d2 > 0.000000000001) {
              float d = sqrt(d2);
              rho += pbfPoly6(d, h);
              vec3 g = pbfSpikyFactor(d, h) * r;
              gradSum += g;
              gradSq += dot(g, g);
              count += 1.0;
            }
` + PBF_LOOP_CLOSE + PBF_SCAN_OPEN + /* glsl */ `
          vec3 oPos = texture2D(uPosTex, sUv).xyz;
          vec3 r = pos - oPos;
          float d2 = dot(r, r);
          if (d2 < h2 && d2 > 0.000000000001) {
            float d = sqrt(d2);
            rho += pbfPoly6(d, h);
            vec3 g = pbfSpikyFactor(d, h) * r;
            gradSum += g;
            gradSq += dot(g, g);
            count += 1.0;
          }
` + PBF_LOOP_CLOSE + /* glsl */ `
    }
    float lambda = 0.0;
    if (count > 0.0) {
      float denom = (gradSq + dot(gradSum, gradSum)) / (rho0 * rho0) + uPbfAlphaTilde;
      if (denom > 0.000000000001) {
        lambda = -(rho / rho0 - 1.0) / denom;
      }
    }
    gl_FragColor = vec4(lambda, rho, 0.0, 1.0);
  }
`;

// Delta pass: applies the Jacobi correction
// (1/rho0) * sum_j (lambda_i + lambda_j + s_corr_ij)
// * grad W_ij, relaxed by uPbfRelaxation. s_corr uses the
// twin's internal constants (k = 0.001, delta-q = 0.3 h,
// n = 4). The position texel's alpha is preserved.
export const PBF_DENSITY_DELTA_FRAG = PBF_PREAMBLE + /* glsl */ `
  uniform sampler2D uLambdaTex;
  uniform float uPbfRelaxation;
  void main() {
    vec3 pos = texture2D(uPosTex, vUv).xyz;
    float myLambda = texture2D(uLambdaTex, vUv).x;
    float h = max(uPbfH, 0.001);
    float h2 = h * h;
    float rho0 = max(uPbfRho0, 0.000000001);
    float wDeltaQ = pbfPoly6(0.3 * h, h);
    vec3 delta = vec3(0.0);
    {
` + PBF_CELL_OPEN + /* glsl */ `
            vec3 oPos = texture2D(uPosTex, sUv).xyz;
            vec3 r = pos - oPos;
            float d2 = dot(r, r);
            if (d2 < h2 && d2 > 0.000000000001) {
              float d = sqrt(d2);
              float oLambda = texture2D(uLambdaTex, sUv).x;
              float sCorr = -0.001 * pow(pbfPoly6(d, h) / wDeltaQ, 4.0);
              delta += ((myLambda + oLambda + sCorr) / rho0) * pbfSpikyFactor(d, h) * r;
            }
` + PBF_LOOP_CLOSE + PBF_SCAN_OPEN + /* glsl */ `
          vec3 oPos = texture2D(uPosTex, sUv).xyz;
          vec3 r = pos - oPos;
          float d2 = dot(r, r);
          if (d2 < h2 && d2 > 0.000000000001) {
            float d = sqrt(d2);
            float oLambda = texture2D(uLambdaTex, sUv).x;
            float sCorr = -0.001 * pow(pbfPoly6(d, h) / wDeltaQ, 4.0);
            delta += ((myLambda + oLambda + sCorr) / rho0) * pbfSpikyFactor(d, h) * r;
          }
` + PBF_LOOP_CLOSE + /* glsl */ `
    }
    vec3 newPos = pos + delta * uPbfRelaxation;
    gl_FragColor = vec4(newPos, texture2D(uPosTex, vUv).a);
  }
`;

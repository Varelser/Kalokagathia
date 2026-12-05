import { XPBD_GLSL } from './gpgpuShaderXpbd';

// ── XPBD goals passes (UNIFICATION stage 2) ──────────────
//
// The GPU form of the authored goals (lib/xpbdGoals.ts).
// The (C, ∇C) evaluations below are the stage-1
// evaluateXpbdGoal formulas verbatim; the volume goal uses
// the constitutive unit's sign convention
// (det(b−a, c−a, d−a)/6), as stage 1 unified. The supply
// textures are packed by lib/xpbdGoalsGpuSupply.ts:
//
//   uGoalTex    one texel per goal: (i0, i1, i2, i3)
//   uParamTex   one texel per goal: (target, compliance,
//               kindId, indexCount) — kindId 0 distance,
//               1 volume, 2 angle, 3 anchor, 4 collide
//               sphere, 5 collide plane
//   uAnchorTex  one texel per goal: (targetPos, 0)
//   uAdjTex     per pool texel up to maxGoalDegree slots
//               of (goalIndex + 1, cornerSlot)
//   uInvMassTex pool-shaped, .r = inverse mass
//
// Snapshot-Jacobi like the other table solvers: one λ pass
// over goal space, one apply pass over the pool with the
// gradients recomputed from the same snapshot.

const XPBD_GOALS_COMMON_GLSL = /* glsl */ `
  vec2 xpbdGoalPoolUv(float index, float texSizeF) {
    float x = mod(index, texSizeF);
    float y = floor(index / texSizeF);
    return (vec2(x, y) + 0.5) / texSizeF;
  }
  vec2 xpbdGoalUv(float goalIndex, vec2 goalSizeF) {
    float x = mod(goalIndex, goalSizeF.x);
    float y = floor(goalIndex / goalSizeF.x);
    return (vec2(x, y) + 0.5) / goalSizeF;
  }
  // Evaluates one goal at the position snapshot. Writes C
  // into cOut and the per-corner gradients into g0..g3
  // (corners past the goal's index count stay zero).
  void xpbdGoalEvaluate(
    float kindId, vec4 idx, float target, vec3 anchorPos,
    sampler2D posTex, float texSizeF,
    out float cOut, out vec3 g0, out vec3 g1, out vec3 g2, out vec3 g3
  ) {
    g0 = vec3(0.0); g1 = vec3(0.0); g2 = vec3(0.0); g3 = vec3(0.0);
    cOut = 0.0;
    vec3 p0 = texture2D(posTex, xpbdGoalPoolUv(idx.r, texSizeF)).xyz;
    if (kindId < 0.5) {
      // distance
      vec3 p1 = texture2D(posTex, xpbdGoalPoolUv(idx.g, texSizeF)).xyz;
      vec3 d = p0 - p1;
      float l = length(d);
      if (l < 1e-12) { cOut = -target; return; }
      vec3 g = d / l;
      cOut = l - target;
      g0 = g; g1 = -g;
      return;
    }
    if (kindId < 1.5) {
      // volume (tet): the constitutive convention.
      vec3 pb = texture2D(posTex, xpbdGoalPoolUv(idx.g, texSizeF)).xyz;
      vec3 pc = texture2D(posTex, xpbdGoalPoolUv(idx.b, texSizeF)).xyz;
      vec3 pd = texture2D(posTex, xpbdGoalPoolUv(idx.a, texSizeF)).xyz;
      vec3 u = pb - p0;
      vec3 v = pc - p0;
      vec3 w = pd - p0;
      float vol = (u.x * (v.y * w.z - v.z * w.y)
        - u.y * (v.x * w.z - v.z * w.x)
        + u.z * (v.x * w.y - v.y * w.x)) / 6.0;
      vec3 gb = cross(v, w) / 6.0;
      vec3 gc = cross(w, u) / 6.0;
      vec3 gd = cross(u, v) / 6.0;
      cOut = vol - target;
      g0 = -(gb + gc + gd);
      g1 = gb; g2 = gc; g3 = gd;
      return;
    }
    if (kindId < 2.5) {
      // angle, vertex at corner 1.
      vec3 p1 = texture2D(posTex, xpbdGoalPoolUv(idx.g, texSizeF)).xyz;
      vec3 p2 = texture2D(posTex, xpbdGoalPoolUv(idx.b, texSizeF)).xyz;
      vec3 u = p0 - p1;
      vec3 v = p2 - p1;
      float lu = length(u);
      float lv = length(v);
      if (lu < 1e-12 || lv < 1e-12) { cOut = 0.0; return; }
      vec3 uh = u / lu;
      vec3 vh = v / lv;
      float c = clamp(dot(uh, vh), -1.0, 1.0);
      float theta = acos(c);
      float sinT = sin(theta);
      cOut = theta - target;
      if (sinT < 1e-9) return;
      vec3 gu = -(vh - c * uh) / (lu * sinT);
      vec3 gv = -(uh - c * vh) / (lv * sinT);
      g0 = gu;
      g1 = -(gu + gv);
      g2 = gv;
      return;
    }
    if (kindId < 4.5) {
      // collide sphere: anchorPos is the centre, target the
      // radius. C < 0 while the particle is inside.
      vec3 d = p0 - anchorPos;
      float l = length(d);
      if (l < 1e-12) { cOut = -target; g0 = vec3(0.0, 1.0, 0.0); return; }
      cOut = l - target;
      g0 = d / l;
      return;
    }
    if (kindId < 5.5) {
      // collide plane: anchorPos is the unit normal,
      // target the offset d of n·x = d. C < 0 on the solid
      // side.
      cOut = dot(anchorPos, p0) - target;
      g0 = anchorPos;
      return;
    }
    // anchor
    vec3 d = p0 - anchorPos;
    float l = length(d);
    if (l < 1e-12) { cOut = 0.0; return; }
    cOut = l;
    g0 = d / l;
  }
  vec3 xpbdGoalCornerGrad(float corner, vec3 g0, vec3 g1, vec3 g2, vec3 g3) {
    if (corner < 0.5) return g0;
    if (corner < 1.5) return g1;
    if (corner < 2.5) return g2;
    return g3;
  }
`;

// λ pass: rendered over the GOAL texture's layout — one
// fragment per goal. Δλ lands in .r.
export const SIM_XPBD_GOALS_LAMBDA_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform sampler2D uGoalTex;
  uniform sampler2D uParamTex;
  uniform sampler2D uAnchorTex;
  uniform sampler2D uInvMassTex;
  uniform float uTexSizeF;
  uniform float uDtSub;
  varying vec2 vUv;

  ${XPBD_GLSL}
  ${XPBD_GOALS_COMMON_GLSL}

  void main() {
    vec4 idx = texture2D(uGoalTex, vUv);
    vec4 param = texture2D(uParamTex, vUv);
    vec3 anchorPos = texture2D(uAnchorTex, vUv).xyz;
    float c; vec3 g0; vec3 g1; vec3 g2; vec3 g3;
    xpbdGoalEvaluate(param.b, idx, param.r, anchorPos, uPosTex, uTexSizeF, c, g0, g1, g2, g3);
    float alphaTilde = param.g / (uDtSub * uDtSub);
    float denom = 0.0;
    denom += texture2D(uInvMassTex, xpbdGoalPoolUv(idx.r, uTexSizeF)).r * dot(g0, g0);
    if (param.a > 1.5) denom += texture2D(uInvMassTex, xpbdGoalPoolUv(idx.g, uTexSizeF)).r * dot(g1, g1);
    if (param.a > 2.5) denom += texture2D(uInvMassTex, xpbdGoalPoolUv(idx.b, uTexSizeF)).r * dot(g2, g2);
    if (param.a > 3.5) denom += texture2D(uInvMassTex, xpbdGoalPoolUv(idx.a, uTexSizeF)).r * dot(g3, g3);
    float dl = 0.0;
    if (denom + alphaTilde > 0.0) {
      dl = xpbdDeltaLambda(c, 0.0, alphaTilde, denom);
      // Inequality goals (collide kinds) never pull a free
      // particle toward the collider.
      if (param.b > 3.5 && dl < 0.0) dl = 0.0;
    }
    gl_FragColor = vec4(dl, 0.0, 0.0, 1.0);
  }
`;

// Apply pass: rendered over the pool. Each texel walks its
// goal adjacency slots and sums the incident goals'
// corrections; dormant texels (w = 0) pass through.
export const SIM_XPBD_GOALS_APPLY_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform sampler2D uGoalTex;
  uniform sampler2D uParamTex;
  uniform sampler2D uAnchorTex;
  uniform sampler2D uLambdaTex;
  uniform sampler2D uAdjTex;
  uniform sampler2D uInvMassTex;
  uniform vec2 uGoalSizeF;
  uniform float uTexSizeF;
  uniform float uAdjWidthF;
  uniform int uMaxGoalDegree;
  uniform float uXpbdRelaxation;
  varying vec2 vUv;

  ${XPBD_GOALS_COMMON_GLSL}

  void main() {
    vec4 posData = texture2D(uPosTex, vUv);
    vec3 pos = posData.xyz;
    float w = texture2D(uInvMassTex, vUv).r;
    if (w <= 0.0) {
      gl_FragColor = vec4(pos, posData.w);
      return;
    }
    vec2 tc = floor(vUv * uTexSizeF);
    vec3 corr = vec3(0.0);
    for (int s = 0; s < 64; s++) {
      if (s >= uMaxGoalDegree) break;
      float slotX = tc.x + float(s) * uTexSizeF;
      vec2 adjUv = vec2((slotX + 0.5) / uAdjWidthF, vUv.y);
      vec4 adj = texture2D(uAdjTex, adjUv);
      float goalPlus1 = adj.r;
      if (goalPlus1 < 0.5) continue;
      float goalIndex = goalPlus1 - 1.0;
      vec2 goalUv = xpbdGoalUv(goalIndex, uGoalSizeF);
      float lambda = texture2D(uLambdaTex, goalUv).r;
      if (lambda == 0.0) continue;
      vec4 idx = texture2D(uGoalTex, goalUv);
      vec4 param = texture2D(uParamTex, goalUv);
      vec3 anchorPos = texture2D(uAnchorTex, goalUv).xyz;
      float c; vec3 g0; vec3 g1; vec3 g2; vec3 g3;
      xpbdGoalEvaluate(param.b, idx, param.r, anchorPos, uPosTex, uTexSizeF, c, g0, g1, g2, g3);
      corr += w * lambda * xpbdGoalCornerGrad(adj.g, g0, g1, g2, g3);
    }
    gl_FragColor = vec4(pos + corr * uXpbdRelaxation, posData.w);
  }
`;

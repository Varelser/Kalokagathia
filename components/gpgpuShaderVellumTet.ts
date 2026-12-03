import { XPBD_GLSL } from './gpgpuShaderXpbd';

// ── Vellum tet volume passes (CONSTITUTIVE stage 2) ──────
//
// The GPU form of the stage-1 volume constraint
// (lib/vellumTetConstraints.ts — the TS twins
// simulateVellumTetLambdaPass / ApplyPass are the exact
// formulas these shaders carry). The supply textures are
// packed by lib/vellumTetGpuSupply.ts:
//
//   uTetTex     one texel per tet: (a, b, c, d) vertex
//               indices, over a fixed-width layout
//   uTargetTex  one texel per tet: .r = the (possibly
//               relaxed) target volume
//   uAdjTex     per pool texel up to maxDegree slots of
//               (tetIndex + 1, corner)
//   uInvMassTex pool-shaped, .r = inverse mass (0 =
//               dormant)
//
// The solve keeps the snapshot-Jacobi discipline: one λ
// pass computes every tet's Δλ from the substep's input
// positions, one apply pass sums the corrections with the
// gradients recomputed from the same snapshot. The relax
// pass advances the viscoelastic target volumes once per
// frame (target ping-pong in tet space).

const VELLUM_TET_COMMON_GLSL = /* glsl */ `
  vec2 vellumTetPoolUv(float index, float texSizeF) {
    float x = mod(index, texSizeF);
    float y = floor(index / texSizeF);
    return (vec2(x, y) + 0.5) / texSizeF;
  }
  vec2 vellumTetUv(float tetIndex, vec2 tetSizeF) {
    float x = mod(tetIndex, tetSizeF.x);
    float y = floor(tetIndex / tetSizeF.x);
    return (vec2(x, y) + 0.5) / tetSizeF;
  }
  // The four volume gradients of one tet (the stage-1
  // derivation from V = det(b-a, c-a, d-a) / 6), corner
  // order (a, b, c, d) packed as rows of a mat4.
  mat4 vellumTetGradients(vec3 pa, vec3 pb, vec3 pc, vec3 pd) {
    vec3 gb = cross(pc - pa, pd - pa) / 6.0;
    vec3 gc = cross(pd - pa, pb - pa) / 6.0;
    vec3 gd = cross(pb - pa, pc - pa) / 6.0;
    vec3 ga = -(gb + gc + gd);
    return mat4(
      ga.x, ga.y, ga.z, 0.0,
      gb.x, gb.y, gb.z, 0.0,
      gc.x, gc.y, gc.z, 0.0,
      gd.x, gd.y, gd.z, 0.0);
  }
  vec3 vellumTetCornerGrad(mat4 grads, float corner) {
    if (corner < 0.5) return grads[0].xyz;
    if (corner < 1.5) return grads[1].xyz;
    if (corner < 2.5) return grads[2].xyz;
    return grads[3].xyz;
  }
  float vellumTetVolume(vec3 pa, vec3 pb, vec3 pc, vec3 pd) {
    vec3 u = pb - pa;
    vec3 v = pc - pa;
    vec3 w = pd - pa;
    return (u.x * (v.y * w.z - v.z * w.y)
      - u.y * (v.x * w.z - v.z * w.x)
      + u.z * (v.x * w.y - v.y * w.x)) / 6.0;
  }
`;

// λ pass: rendered over the TET texture's layout — one
// fragment per tet. Δλ lands in .r.
export const SIM_VELLUM_TET_LAMBDA_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform sampler2D uTetTex;
  uniform sampler2D uTargetTex;
  uniform sampler2D uInvMassTex;
  uniform vec2 uTetSizeF;
  uniform float uTexSizeF;
  uniform float uAlphaTilde;
  varying vec2 vUv;

  ${XPBD_GLSL}
  ${VELLUM_TET_COMMON_GLSL}

  void main() {
    vec4 tet = texture2D(uTetTex, vUv);
    vec3 pa = texture2D(uPosTex, vellumTetPoolUv(tet.r, uTexSizeF)).xyz;
    vec3 pb = texture2D(uPosTex, vellumTetPoolUv(tet.g, uTexSizeF)).xyz;
    vec3 pc = texture2D(uPosTex, vellumTetPoolUv(tet.b, uTexSizeF)).xyz;
    vec3 pd = texture2D(uPosTex, vellumTetPoolUv(tet.a, uTexSizeF)).xyz;
    float volume = vellumTetVolume(pa, pb, pc, pd);
    mat4 grads = vellumTetGradients(pa, pb, pc, pd);
    float denom = 0.0;
    denom += texture2D(uInvMassTex, vellumTetPoolUv(tet.r, uTexSizeF)).r * dot(grads[0].xyz, grads[0].xyz);
    denom += texture2D(uInvMassTex, vellumTetPoolUv(tet.g, uTexSizeF)).r * dot(grads[1].xyz, grads[1].xyz);
    denom += texture2D(uInvMassTex, vellumTetPoolUv(tet.b, uTexSizeF)).r * dot(grads[2].xyz, grads[2].xyz);
    denom += texture2D(uInvMassTex, vellumTetPoolUv(tet.a, uTexSizeF)).r * dot(grads[3].xyz, grads[3].xyz);
    float target = texture2D(uTargetTex, vUv).r;
    float dl = 0.0;
    if (denom > 0.0) {
      dl = xpbdDeltaLambda(volume - target, 0.0, uAlphaTilde, denom);
    }
    gl_FragColor = vec4(dl, 0.0, 0.0, 1.0);
  }
`;

// Apply pass: rendered over the pool. Each texel walks its
// adjacency slots and sums the incident tets' corrections;
// dormant texels (w = 0) pass through unchanged (the tet
// twin's rule — no rest snap here).
export const SIM_VELLUM_TET_APPLY_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform sampler2D uTetTex;
  uniform sampler2D uLambdaTex;
  uniform sampler2D uAdjTex;
  uniform sampler2D uInvMassTex;
  uniform vec2 uTetSizeF;
  uniform float uTexSizeF;
  uniform float uAdjWidthF;
  uniform int uMaxDegree;
  uniform float uXpbdRelaxation;
  varying vec2 vUv;

  ${VELLUM_TET_COMMON_GLSL}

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
      if (s >= uMaxDegree) break;
      float slotX = tc.x + float(s) * uTexSizeF;
      vec2 adjUv = vec2((slotX + 0.5) / uAdjWidthF, vUv.y);
      vec4 adj = texture2D(uAdjTex, adjUv);
      float tetPlus1 = adj.r;
      if (tetPlus1 < 0.5) continue;
      float tetIndex = tetPlus1 - 1.0;
      vec2 tetUv = vellumTetUv(tetIndex, uTetSizeF);
      float lambda = texture2D(uLambdaTex, tetUv).r;
      if (lambda == 0.0) continue;
      vec4 tet = texture2D(uTetTex, tetUv);
      vec3 pa = texture2D(uPosTex, vellumTetPoolUv(tet.r, uTexSizeF)).xyz;
      vec3 pb = texture2D(uPosTex, vellumTetPoolUv(tet.g, uTexSizeF)).xyz;
      vec3 pc = texture2D(uPosTex, vellumTetPoolUv(tet.b, uTexSizeF)).xyz;
      vec3 pd = texture2D(uPosTex, vellumTetPoolUv(tet.a, uTexSizeF)).xyz;
      mat4 grads = vellumTetGradients(pa, pb, pc, pd);
      corr += w * lambda * vellumTetCornerGrad(grads, adj.g);
    }
    gl_FragColor = vec4(pos + corr * uXpbdRelaxation, posData.w);
  }
`;

// Relax pass: rendered over the TET layout, once per
// frame. target' = prev + (V - prev) * k with the current
// volume from the frame's input positions; on init the
// previous target is the rest volume.
export const SIM_VELLUM_TET_RELAX_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform sampler2D uTetTex;
  uniform sampler2D uTargetPrevTex;
  uniform sampler2D uRestTex;
  uniform float uTexSizeF;
  uniform float uRelaxK;
  uniform float uTargetInit;
  varying vec2 vUv;

  ${VELLUM_TET_COMMON_GLSL}

  void main() {
    vec4 tet = texture2D(uTetTex, vUv);
    vec3 pa = texture2D(uPosTex, vellumTetPoolUv(tet.r, uTexSizeF)).xyz;
    vec3 pb = texture2D(uPosTex, vellumTetPoolUv(tet.g, uTexSizeF)).xyz;
    vec3 pc = texture2D(uPosTex, vellumTetPoolUv(tet.b, uTexSizeF)).xyz;
    vec3 pd = texture2D(uPosTex, vellumTetPoolUv(tet.a, uTexSizeF)).xyz;
    float volume = vellumTetVolume(pa, pb, pc, pd);
    float prev = uTargetInit > 0.5
      ? texture2D(uRestTex, vUv).r
      : texture2D(uTargetPrevTex, vUv).r;
    float next = prev + (volume - prev) * uRelaxK;
    gl_FragColor = vec4(next, 0.0, 0.0, 1.0);
  }
`;

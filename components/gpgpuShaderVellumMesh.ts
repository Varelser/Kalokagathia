import { XPBD_GLSL } from './gpgpuShaderXpbd';

// ── Vellum mesh-topology XPBD passes (CLOTH-GPU) ────────────
//
// The connection-table form of the XPBD distance solve. The
// grid passes (gpgpuShaderSimulationVellum.ts) derive links
// from texel adjacency; these read the table CLOTH-S1 built
// (lib/vellumMeshTopology.ts) through the supply textures
// lib/vellumMeshGpuSupply.ts packs:
//
//   uLinkTex    one texel per link: (a, b, rest, bend)
//   uAdjTex     per pool texel up to 24 slots of
//               (linkIndex + 1, endpointFlag) — flag 0 = the
//               texel is the link's a side, 1 = the b side
//   uInvMassTex pool-shaped, .r = inverse mass (0 = pinned
//               or dormant)
//
// The solve is the same snapshot-Jacobi discipline as the
// grid passes and the CPU mirror (stepXpbdMeshMirror): λ
// resets at the substep head (the runner clears the link λ
// target), one λ pass computes every link's Δλ from the
// substep's input positions, one apply pass sums the
// corrections. Cloth stage 2 adds tearing: a link state
// pass (below) keeps one alive flag per structural link in
// link space, the λ pass zeroes dead links' Δλ, and the
// apply pass adds the tear-gap push across them. Glue /
// volume stay grid-mode features.

const VELLUM_MESH_COMMON_GLSL = /* glsl */ `
  vec2 vellumMeshPoolUv(float index, float texSizeF) {
    float x = mod(index, texSizeF);
    float y = floor(index / texSizeF);
    return (vec2(x, y) + 0.5) / texSizeF;
  }
  vec2 vellumMeshLinkUv(float linkIndex, vec2 linkSizeF) {
    float x = mod(linkIndex, linkSizeF.x);
    float y = floor(linkIndex / linkSizeF.x);
    return (vec2(x, y) + 0.5) / linkSizeF;
  }
`;

// λ pass: rendered over the LINK texture's layout — one
// fragment per link. Δλ lands in .r.
export const SIM_VELLUM_MESH_LAMBDA_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform sampler2D uLinkTex;
  uniform sampler2D uStateTex;
  uniform sampler2D uInvMassTex;
  uniform vec2 uLinkSizeF;
  uniform float uTexSizeF;
  uniform float uAlphaTilde;
  uniform float uAlphaTildeBend;
  varying vec2 vUv;

  ${XPBD_GLSL}
  ${VELLUM_MESH_COMMON_GLSL}

  void main() {
    vec4 link = texture2D(uLinkTex, vUv);
    float a = link.r;
    float b = link.g;
    float rest = link.b;
    float bend = link.a;
    vec3 pa = texture2D(uPosTex, vellumMeshPoolUv(a, uTexSizeF)).xyz;
    vec3 pb = texture2D(uPosTex, vellumMeshPoolUv(b, uTexSizeF)).xyz;
    float wa = texture2D(uInvMassTex, vellumMeshPoolUv(a, uTexSizeF)).r;
    float wb = texture2D(uInvMassTex, vellumMeshPoolUv(b, uTexSizeF)).r;
    float dist = length(pb - pa);
    float denom = wa + wb;
    float dl = 0.0;
    if (dist >= 0.000001 && rest >= 0.000001 && denom > 0.0) {
      float at = bend > 0.5 ? uAlphaTildeBend : uAlphaTilde;
      dl = xpbdDeltaLambda(dist - rest, 0.0, at, denom);
    }
    // Tear (cloth stage 2): a dead structural link
    // contributes no Δλ. The state texture shares the
    // link layout, so vUv addresses this link's flag.
    float alive = texture2D(uStateTex, vUv).r;
    if (bend < 0.5 && alive < 0.5) dl = 0.0;
    gl_FragColor = vec4(dl, 0.0, 0.0, 1.0);
  }
`;

// Apply pass: rendered over the pool. Each texel walks its
// adjacency slots and sums the incident links' corrections;
// pinned / dormant texels (w = 0) snap back to their rest
// position, the grid apply's pin fix in table form.
export const SIM_VELLUM_MESH_APPLY_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform sampler2D uVellumRestTex;
  uniform sampler2D uLinkTex;
  uniform sampler2D uLambdaTex;
  uniform sampler2D uStateTex;
  uniform sampler2D uAdjTex;
  uniform sampler2D uInvMassTex;
  uniform vec2 uLinkSizeF;
  uniform float uTexSizeF;
  uniform float uAdjWidthF;
  uniform int uMaxDegree;
  uniform float uXpbdRelaxation;
  uniform float uVellumTearGap;
  varying vec2 vUv;

  ${VELLUM_MESH_COMMON_GLSL}

  void main() {
    vec4 posData = texture2D(uPosTex, vUv);
    vec3 pos = posData.xyz;
    float w = texture2D(uInvMassTex, vUv).r;
    if (w <= 0.0) {
      vec3 restPos = texture2D(uVellumRestTex, vUv).xyz;
      gl_FragColor = vec4(restPos, posData.w);
      return;
    }
    vec2 tc = floor(vUv * uTexSizeF);
    vec3 corr = vec3(0.0);
    vec3 gapPush = vec3(0.0);
    for (int s = 0; s < 24; s++) {
      if (s >= uMaxDegree) break;
      float slotX = tc.x + float(s) * uTexSizeF;
      vec2 adjUv = vec2((slotX + 0.5) / uAdjWidthF, vUv.y);
      vec4 adj = texture2D(uAdjTex, adjUv);
      float linkPlus1 = adj.r;
      if (linkPlus1 < 0.5) continue;
      float linkIndex = linkPlus1 - 1.0;
      vec2 linkUv = vellumMeshLinkUv(linkIndex, uLinkSizeF);
      vec4 link = texture2D(uLinkTex, linkUv);
      float rest = link.b;
      vec3 pa = texture2D(uPosTex, vellumMeshPoolUv(link.r, uTexSizeF)).xyz;
      vec3 pb = texture2D(uPosTex, vellumMeshPoolUv(link.g, uTexSizeF)).xyz;
      vec3 delta = pb - pa;
      float dist = length(delta);
      if (dist < 0.000001 || rest < 0.000001) continue;
      float sign = adj.g > 0.5 ? 1.0 : -1.0;
      // Tear (cloth stage 2): a dead structural link gives
      // no correction; with a tear gap it pushes this
      // endpoint away from the other side instead — the
      // grid apply's rule, in table form.
      float alive = texture2D(uStateTex, linkUv).r;
      if (link.a < 0.5 && alive < 0.5) {
        if (uVellumTearGap > 0.0) {
          gapPush += (delta / dist) * (sign * uVellumTearGap * 0.5);
        }
        continue;
      }
      float dl = texture2D(uLambdaTex, linkUv).r;
      if (dl == 0.0) continue;
      corr += (delta / dist) * (sign * dl * w);
    }
    pos += corr * uXpbdRelaxation;
    pos += gapPush;
    gl_FragColor = vec4(pos, posData.w);
  }
`;

// Link state pass (cloth stage 2): rendered over the LINK
// layout, one fragment per link, ping-ponged once per
// frame before the substeps. .r = alive (1/0). A
// structural link dies when its strain passes the tear
// threshold and stays dead (the CPU twin is
// updateMeshLinkStates in lib/vellumMeshTearing.ts). Bend
// links never tear. uStateInit forces every flag alive
// (used on the first frame after the pair is created).
export const SIM_VELLUM_MESH_STATE_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform sampler2D uLinkTex;
  uniform sampler2D uStateTex;
  uniform float uTexSizeF;
  uniform float uVellumTear;
  uniform float uStateInit;
  varying vec2 vUv;

  ${VELLUM_MESH_COMMON_GLSL}

  void main() {
    vec4 link = texture2D(uLinkTex, vUv);
    float prevAlive = texture2D(uStateTex, vUv).r;
    if (uStateInit > 0.5) prevAlive = 1.0;
    float alive = prevAlive;
    float rest = link.b;
    float bend = link.a;
    if (bend < 0.5 && rest >= 0.000001 && prevAlive > 0.5 && uVellumTear > 0.0) {
      vec3 pa = texture2D(uPosTex, vellumMeshPoolUv(link.r, uTexSizeF)).xyz;
      vec3 pb = texture2D(uPosTex, vellumMeshPoolUv(link.g, uTexSizeF)).xyz;
      float dist = length(pb - pa);
      if (dist / rest > uVellumTear) alive = 0.0;
    }
    gl_FragColor = vec4(alive, 0.0, 0.0, 1.0);
  }
`;

// ── Self-collision (cloth stage 3) ─────────────────────
// The hash + gather pair over the fixed 65536-entry table
// (lib/vellumMeshSelfCollision.ts is the specification).
// The splat is a THREE.Points draw: one point per vertex,
// the vertex shader reads the position texture, hashes
// the vertex's cell and parks the point on that table
// texel; the fragment writes vertexIndex + 1. The collide
// pass is a fullscreen pool pass: 27 neighbouring cells,
// link-neighbour exclusion through the adjacency table,
// inverse-mass-shared push, Jacobi from the snapshot.

export const SIM_VELLUM_MESH_SPLAT_VERT = /* glsl */ `
  precision highp float;
  attribute float aVertexIndex;
  uniform sampler2D uPosTex;
  uniform float uTexSizeF;
  uniform float uCellSize;
  varying float vIndexPlus1;
  float scHash(vec3 cell) {
    float h = mod(cell.x * 73.0 + cell.y * 149.0, 65536.0);
    h = mod(h + cell.z * 211.0, 65536.0);
    return h;
  }
  void main() {
    vec2 poolUv = (position.xy + 0.5) / uTexSizeF;
    vec3 pos = texture2D(uPosTex, poolUv).xyz;
    vec3 cell = floor(pos / uCellSize);
    float h = scHash(cell);
    float hx = mod(h, 256.0);
    float hy = floor(h / 256.0);
    vec2 ndc = (vec2(hx, hy) + 0.5) / 256.0 * 2.0 - 1.0;
    gl_Position = vec4(ndc, 0.0, 1.0);
    gl_PointSize = 1.0;
    vIndexPlus1 = aVertexIndex + 1.0;
  }
`;

export const SIM_VELLUM_MESH_SPLAT_FRAG = /* glsl */ `
  precision highp float;
  varying float vIndexPlus1;
  void main() {
    gl_FragColor = vec4(vIndexPlus1, 0.0, 0.0, 1.0);
  }
`;

export const SIM_VELLUM_MESH_COLLIDE_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform sampler2D uHashTex;
  uniform sampler2D uLinkTex;
  uniform sampler2D uAdjTex;
  uniform sampler2D uInvMassTex;
  uniform vec2 uLinkSizeF;
  uniform float uTexSizeF;
  uniform float uAdjWidthF;
  uniform int uMaxDegree;
  uniform float uVertexCountF;
  uniform float uThickness;
  varying vec2 vUv;

  ${VELLUM_MESH_COMMON_GLSL}

  float scHash(vec3 cell) {
    float h = mod(cell.x * 73.0 + cell.y * 149.0, 65536.0);
    h = mod(h + cell.z * 211.0, 65536.0);
    return h;
  }
  float hashAt(vec3 cell) {
    float h = scHash(cell);
    vec2 uv = (vec2(mod(h, 256.0), floor(h / 256.0)) + 0.5) / 256.0;
    return texture2D(uHashTex, uv).r;
  }
  bool isLinkNeighbour(float myIndex, vec2 myTc, float cand) {
    for (int s = 0; s < 24; s++) {
      if (s >= uMaxDegree) break;
      float slotX = myTc.x + float(s) * uTexSizeF;
      vec2 adjUv = vec2((slotX + 0.5) / uAdjWidthF, (myTc.y + 0.5) / uTexSizeF);
      vec4 adj = texture2D(uAdjTex, adjUv);
      if (adj.r < 0.5) continue;
      vec4 link = texture2D(uLinkTex, vellumMeshLinkUv(adj.r - 1.0, uLinkSizeF));
      float other = adj.g > 0.5 ? link.r : link.g;
      if (abs(other - cand) < 0.5) return true;
    }
    return false;
  }

  void main() {
    vec4 posData = texture2D(uPosTex, vUv);
    vec3 pos = posData.xyz;
    vec2 tc = floor(vUv * uTexSizeF);
    float myIndex = tc.y * uTexSizeF + tc.x;
    float w = texture2D(uInvMassTex, vUv).r;
    if (myIndex >= uVertexCountF || w <= 0.0 || uThickness <= 0.0) {
      gl_FragColor = vec4(pos, posData.w);
      return;
    }
    vec3 cell = floor(pos / uThickness);
    vec3 corr = vec3(0.0);
    for (int dx = -1; dx <= 1; dx++) {
      for (int dy = -1; dy <= 1; dy++) {
        for (int dz = -1; dz <= 1; dz++) {
          float cand = hashAt(cell + vec3(float(dx), float(dy), float(dz))) - 1.0;
          if (cand < 0.0 || abs(cand - myIndex) < 0.5) continue;
          vec2 candUv = vellumMeshPoolUv(cand, uTexSizeF);
          vec3 q = texture2D(uPosTex, candUv).xyz;
          vec3 delta = pos - q;
          float dist = length(delta);
          if (dist < 0.000001 || dist >= uThickness) continue;
          if (isLinkNeighbour(myIndex, tc, cand)) continue;
          float wc = texture2D(uInvMassTex, candUv).r;
          float wSum = w + wc;
          if (wSum <= 0.0) continue;
          float push = (uThickness - dist) * (w / wSum);
          corr += (delta / dist) * push;
        }
      }
    }
    gl_FragColor = vec4(pos + corr, posData.w);
  }
`;

// Velocity reconstruction, mesh form: v = (x_new − x_start)
// converted back through the engine's integration convention
// (pos += vel × dt × uSpeed × 60 — divide by dt × 60 ×
// uSpeed, not dt alone; dividing by dt alone over-reads the
// velocity by 60 × uSpeed per frame and explodes under any
// force seed, defect C 2026-12-01). The Vellum damping
// fraction applies on top; pinned / dormant texels (w = 0)
// write zero velocity. The grid form reads its pins from the
// mode/pin chunk instead.
export const SIM_VELLUM_MESH_VEL_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform sampler2D uPrevPosTex;
  uniform sampler2D uVelTex;
  uniform sampler2D uInvMassTex;
  uniform float uDt;
  uniform float uSpeed;
  uniform float uVellumDamping;
  varying vec2 vUv;

  void main() {
    vec4 velData = texture2D(uVelTex, vUv);
    float w = texture2D(uInvMassTex, vUv).r;
    if (w <= 0.0) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, velData.w);
      return;
    }
    vec3 pos = texture2D(uPosTex, vUv).xyz;
    vec3 prev = texture2D(uPrevPosTex, vUv).xyz;
    vec3 vel = (pos - prev) / max(uDt * 60.0 * uSpeed, 0.000000001);
    vel *= (1.0 - uVellumDamping);
    gl_FragColor = vec4(vel, velData.w);
  }
`;

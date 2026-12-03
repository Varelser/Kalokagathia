// FLIP 3D Reseeding (Golden Showcase GS-06): the shader set
// for the deterministic particle redistribution that fires at
// the tail of a FLIP 3D step on the live WebGL path, plus its
// firing guard. The mechanism is the CPU mirror's method B
// (works-gs06 RESEED_DESIGN): count occupancy per cell, pick
// movers from over-full cells, claim under-full cells inside
// the Chebyshev-2 neighbourhood, reseat with the projected
// grid velocity (PIC). The pass orchestration lives in
// gpgpuFlip3dReseedPasses.ts.
//
// Live-form differences from the mirror (recorded in the
// GS-06 appendix process, CLAIM_TRIAL): every ordering —
// mover pre-selection, claim acceptance, the global move
// cap — is by the integer pre-mix key (flip3dReseedPremix,
// the exact uint core of the mirror's flip3dReseedHash),
// never by float fract arithmetic, so the order is bit-exact
// in GLSL uint arithmetic. Acceptance is a lexicographic
// (key, particle) election resolved with MIN blending rounds
// (WebGL2 has no atomics); the pre-selection threshold and
// the cap threshold are per-cell / global order statistics
// resolved by counting-splat binary searches.
//
// All shaders are written in the tree's GLSL1 style (three
// compiles them as GLSL 300 es on WebGL2, which is what makes
// the uint arithmetic available). This file is only ever
// compiled while reseeding is enabled in 3D mode.

import { PYRO_GRID_COMMON, PYRO_GRID_SAMPLING, PYRO_GRID_UNIFORMS } from './gpgpuShaderPyroGrid';

// The integer pre-mix at the core of the mirror's
// flip3dReseedHash (lib-side twin: works-gs06 reseed.mjs).
// Math.imul semantics are uint multiply modulo 2^32, so this
// is bit-exact between JS and GLSL. The float hash01 form is
// used only where the mirror itself consumes a [0, 1) value
// (target pick, placement jitter) — never for ordering.
export const FLIP3D_RESEED_PREMIX_GLSL = /* glsl */ `
uint flip3dReseedPremix(uint a, uint b) {
  uint h = (a ^ 0x9e3779b9u) * 0x85ebca6bu;
  h ^= (b ^ 0x27d4eb2fu) * 0xc2b2ae35u;
  h = (h ^ (h >> 13u)) * 0x165667b1u;
  h ^= h >> 16u;
  return h;
}
float flip3dReseedHash01(uint a, uint b) {
  return float(flip3dReseedPremix(a, b)) * (1.0 / 4294967296.0);
}
// A uint32 key travels through float textures as two exact
// 16-bit halves (r = high, g = low).
uint flip3dReseedKeyOf(vec4 texel) {
  return uint(texel.r) * 65536u + uint(texel.g);
}
vec2 flip3dReseedSplitKey(uint k) {
  return vec2(float(k >> 16u), float(k & 0xffffu));
}
`;

// §3.4 (2): target-cell selection mixes the event with this.
export const FLIP3D_RESEED_TARGET_CONST = 0x9e3779b9;

// Shared fragment head for the atlas-space passes: the pyro
// atlas layout plus the mirror's deficit/surplus rule (the
// design's section 1 definitions, read off the count splat —
// never off the trilinear transfer weights).
//
// Support condition (GS-06 leak fix A1): the 0-cell clause of
// flip3dReseedDeficitSurplus scans dy in [-1, 0] only. An
// empty cell whose liquid neighbours are all above it
// (dy = +1) — above all the empty layer directly under a
// body's bottom face — is not a deficit cell, so reseating
// never targets the unsupported layer under a body (the
// entry of the leak chain in works-gs06
// RECAL_RESEED_LEAK_DIAGNOSIS; the fix design is
// RECAL_RESEED_LEAK_FIX_DESIGN section 1.2). Cells above,
// beside, or inside the liquid keep the clause's surface
// band role unchanged.
export const FLIP3D_RESEED_ATLAS_COMMON = /* glsl */ `
${PYRO_GRID_COMMON}
${FLIP3D_RESEED_PREMIX_GLSL}
float flip3dReseedCountAt(sampler2D countTex, vec3 cell) {
  if (any(lessThan(cell, vec3(0.0))) || any(greaterThanEqual(cell, vec3(uGridN)))) return 0.0;
  return texture2D(countTex, pyroUvOfCell(cell)).r;
}
vec2 flip3dReseedDeficitSurplus(sampler2D countTex, vec3 cell, float target) {
  float count = texture2D(countTex, pyroUvOfCell(cell)).r;
  if (count > target) return vec2(0.0, count - target);
  if (count >= target) return vec2(0.0);
  if (count > 0.0) return vec2(target - count, 0.0);
  // 0-cell clause with the A1 support condition: neighbours
  // at dy = +1 (liquid only above this cell) do not qualify.
  for (int dz = -1; dz <= 1; dz++) {
    for (int dy = -1; dy <= 0; dy++) {
      for (int dx = -1; dx <= 1; dx++) {
        if (dx == 0 && dy == 0 && dz == 0) continue;
        vec3 nb = cell + vec3(float(dx), float(dy), float(dz));
        if (flip3dReseedCountAt(countTex, nb) > 0.0) return vec2(target - count, 0.0);
      }
    }
  }
  return vec2(0.0);
}
`;

// Shared vertex head for the particle points draws: resolves
// the particle index and its occupancy cell (floor + clamp,
// the mirror's count rule) from the frame-end position
// texture. Deposits go through vData with the splat fragment.
export const FLIP3D_RESEED_POINTS_COMMON = /* glsl */ `
uniform sampler2D uPosTex;
uniform float uBounceRadius;
uniform float uFluidScale;
uniform float uTexSize;
uniform float uEvent;
${PYRO_GRID_UNIFORMS}
${PYRO_GRID_SAMPLING}
${FLIP3D_RESEED_PREMIX_GLSL}
varying vec4 vData;
uint flip3dReseedParticleIndex() {
  ivec2 tc = ivec2(floor(position.xy * uTexSize));
  return uint(tc.y) * uint(uTexSize) + uint(tc.x);
}
vec3 flip3dReseedOwnCell() {
  vec3 pos = texture2D(uPosTex, position.xy).xyz;
  float extent = uBounceRadius * uFluidScale;
  vec3 g = (pos / (2.0 * extent) + 0.5) * uGridN - 0.5;
  return clamp(floor(g), vec3(0.0), vec3(uGridN - 1.0));
}
// Domain guard (GS-06 Plan A, REMEASURE_PLAN_A section
// 4.4 item 1): a particle inside the fluid domain has its
// unclamped grid coordinate g in [-0.5, uGridN - 0.5] on
// every axis. A particle outside that box — the parked
// convention (0, -99999, 0) above all, whose g.y is about
// -7096 — is invisible to the mechanism: it deposits no
// count, takes part in no threshold count or fill deposit
// and is never pre-selected, so it can neither raise a
// boundary cell's occupancy (the +2,816 ghost count) nor
// be claimed into the domain. The test is on the domain
// box, NOT on floor(g): the established clamp rule (the
// mirror's flip3dCellCounts) assigns the outer half shell
// of the domain to the boundary cells, and a floor-based
// test would silently drop legitimate particles there —
// reseated particles themselves land at g >= -0.5 + 1e-4.
// With no out-of-domain particle present the guard never
// triggers and every deposit below is unchanged.
vec3 flip3dReseedGridCoord() {
  vec3 pos = texture2D(uPosTex, position.xy).xyz;
  float extent = uBounceRadius * uFluidScale;
  return (pos / (2.0 * extent) + 0.5) * uGridN - 0.5;
}
bool flip3dReseedInDomain(vec3 g) {
  return all(greaterThanEqual(g, vec3(-0.5))) && all(lessThanEqual(g, vec3(uGridN - 0.5)));
}
void flip3dReseedOffscreen() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  gl_PointSize = 1.0;
  vData = vec4(0.0);
}
`;

// Splat fragment shared by every points draw below.
export const FLIP3D_RESEED_SPLAT_FRAG = /* glsl */ `
  precision highp float;
  varying vec4 vData;
  void main() {
    gl_FragColor = vData;
  }
`;

// P1 count splat: every particle deposits 1.0 into its own
// cell's r channel (additive). This is the mirror's occupancy
// count — deliberately NOT the trilinear transfer texture,
// whose weights would change the surplus/deficit definition.
export const FLIP3D_RESEED_COUNT_VERT = /* glsl */ `
${FLIP3D_RESEED_POINTS_COMMON}
void main() {
  if (!flip3dReseedInDomain(flip3dReseedGridCoord())) { flip3dReseedOffscreen(); return; }
  vec2 uv = pyroUvOfCell(flip3dReseedOwnCell());
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
  vData = vec4(1.0, 0.0, 0.0, 0.0);
}
`;

// Deficit / surplus derivation (fullscreen, atlas): r =
// deficit, g = surplus per the design's section 1 rule.
export const FLIP3D_RESEED_DEFICIT_FRAG = /* glsl */ `
${FLIP3D_RESEED_ATLAS_COMMON}
uniform sampler2D uCountTex;
uniform float uTarget;
void main() {
  vec3 cell = pyroCellOf(vUv);
  if (cell.z >= uGridN) { gl_FragColor = vec4(0.0); return; }
  vec2 ds = flip3dReseedDeficitSurplus(uCountTex, cell, uTarget);
  gl_FragColor = vec4(ds.x, ds.y, 0.0, 1.0);
}
`;

// Generic value fill (clears / sentinel writes for every
// reseed target; the value is a uniform so one material
// serves all of them).
export const FLIP3D_RESEED_FILL_FRAG = /* glsl */ `
  precision highp float;
  uniform vec4 uValue;
  varying vec2 vUv;
  void main() {
    gl_FragColor = uValue;
  }
`;

// ── Order-statistic threshold search (pre-selection + cap) ──
// A threshold state texture holds the search interval as
// (loHi, loLo, hiHi, hiLo). The mid pass splits the interval,
// the counting splat deposits (#{key < mid}, #{key <= mid})
// per cell (or globally into a 1x1 target in cap mode), and
// the update pass narrows the interval toward the smallest
// threshold whose <= count reaches k. 32 iterations collapse
// the uint32 range exactly.

export const FLIP3D_RESEED_TAU_INIT_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  void main() {
    gl_FragColor = vec4(0.0, 0.0, 65535.0, 65535.0);
  }
`;

export const FLIP3D_RESEED_TAU_MID_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uTauStateTex;
  varying vec2 vUv;
  ${FLIP3D_RESEED_PREMIX_GLSL}
  void main() {
    vec4 st = texture2D(uTauStateTex, vUv);
    uint lo = uint(st.r) * 65536u + uint(st.g);
    uint hi = uint(st.b) * 65536u + uint(st.a);
    uint mid = lo + (hi - lo) / 2u;
    vec2 s = flip3dReseedSplitKey(mid);
    gl_FragColor = vec4(s.x, s.y, 0.0, 1.0);
  }
`;

export const FLIP3D_RESEED_TAU_UPDATE_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uTauStateTex;
  uniform sampler2D uTauMidTex;
  uniform sampler2D uTauCountTex;
  uniform sampler2D uDeficitTex;
  uniform float uKMode;
  uniform float uK;
  varying vec2 vUv;
  ${FLIP3D_RESEED_PREMIX_GLSL}
  void main() {
    vec4 st = texture2D(uTauStateTex, vUv);
    uint lo = uint(st.r) * 65536u + uint(st.g);
    uint hi = uint(st.b) * 65536u + uint(st.a);
    uint mid = flip3dReseedKeyOf(texture2D(uTauMidTex, vUv));
    float cntLE = texture2D(uTauCountTex, vUv).g;
    float k = uKMode > 0.5 ? uK : texture2D(uDeficitTex, vUv).g;
    if (cntLE >= k) { hi = mid; } else { lo = mid + 1u; }
    vec2 slo = flip3dReseedSplitKey(lo);
    vec2 shi = flip3dReseedSplitKey(hi);
    gl_FragColor = vec4(slo.x, slo.y, shi.x, shi.y);
  }
`;

// After the search, one more counting splat runs with the
// converged threshold bound as the mid texture (its r/g
// channels are the threshold's split). The final pass records
// (tauHi, tauLo, #{key < tau}, k - #{key < tau}): the last
// channel is the number of threshold-equal particles still to
// elect by particle index (the fill rounds).
export const FLIP3D_RESEED_TAU_FINAL_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uTauStateTex;
  uniform sampler2D uTauCountTex;
  uniform sampler2D uDeficitTex;
  uniform float uKMode;
  uniform float uK;
  varying vec2 vUv;
  void main() {
    vec4 st = texture2D(uTauStateTex, vUv);
    float cntLess = texture2D(uTauCountTex, vUv).r;
    float k = uKMode > 0.5 ? uK : texture2D(uDeficitTex, vUv).g;
    gl_FragColor = vec4(st.r, st.g, cntLess, max(k - cntLess, 0.0));
  }
`;

// Counting splat for the threshold search. Per-cell mode
// deposits into the particle's own cell against that cell's
// mid; cap mode (uCapMode 1) counts only accepted particles
// against the global mid of the 1x1 textures and deposits
// into the single centre texel.
export const FLIP3D_RESEED_TAU_COUNT_VERT = /* glsl */ `
${FLIP3D_RESEED_POINTS_COMMON}
uniform sampler2D uTauMidTex;
uniform sampler2D uStateTex;
uniform float uCapMode;
void main() {
  uint p = flip3dReseedParticleIndex();
  if (uCapMode > 0.5) {
    vec4 state = texture2D(uStateTex, position.xy);
    if (state.b < 0.5) { flip3dReseedOffscreen(); return; }
    uint tau = flip3dReseedKeyOf(texture2D(uTauMidTex, vec2(0.5)));
    uint k = flip3dReseedPremix(p, uint(uEvent));
    gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
    gl_PointSize = 1.0;
    vData = vec4(k < tau ? 1.0 : 0.0, k <= tau ? 1.0 : 0.0, 0.0, 0.0);
    return;
  }
  if (!flip3dReseedInDomain(flip3dReseedGridCoord())) { flip3dReseedOffscreen(); return; }
  vec3 cell = flip3dReseedOwnCell();
  uint tau = flip3dReseedKeyOf(texture2D(uTauMidTex, pyroUvOfCell(cell)));
  uint k = flip3dReseedPremix(p, uint(uEvent));
  vec2 uv = pyroUvOfCell(cell);
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
  vData = vec4(k < tau ? 1.0 : 0.0, k <= tau ? 1.0 : 0.0, 0.0, 0.0);
}
`;

// ── Claim state (particle-sized) ──────────────────────────
// r: preselected (0/1). g: target cell index + 1 (0 = no
// request). b: accepted slot + 1 (0 = not accepted). a: cap
// keep (1 = kept / cap not applied, 2 = pending during the
// cap fill rounds, 0 = capped out).

export const FLIP3D_RESEED_STATE_INIT_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  void main() {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
  }
`;

// Shared head for the particle-space fullscreen passes:
// resolves the particle index from the fragment's texel.
// Split in two so a pass that also includes PYRO_GRID_COMMON
// (which declares vUv itself) can take the index part only.
export const FLIP3D_RESEED_PARTICLE_INDEX = /* glsl */ `
uniform float uTexSize;
uniform float uEvent;
${FLIP3D_RESEED_PREMIX_GLSL}
uint flip3dReseedParticleIndexHere() {
  ivec2 tc = ivec2(floor(vUv * uTexSize));
  return uint(tc.y) * uint(uTexSize) + uint(tc.x);
}
`;
export const FLIP3D_RESEED_PARTICLE_COMMON = /* glsl */ `
varying vec2 vUv;
${FLIP3D_RESEED_PARTICLE_INDEX}
`;

// Pre-selection: a particle of an over-full cell is selected
// when its key is below its cell's threshold. Keys equal to
// the threshold are resolved by the fill rounds (smallest
// particle indices first), which set the same flag.
export const FLIP3D_RESEED_PRESELECT_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uStateTex;
  uniform sampler2D uPosTex;
  uniform sampler2D uTauTex;
  uniform float uBounceRadius;
  uniform float uFluidScale;
  ${PYRO_GRID_UNIFORMS}
  ${PYRO_GRID_SAMPLING}
  ${FLIP3D_RESEED_PARTICLE_COMMON}
  void main() {
    vec4 state = texture2D(uStateTex, vUv);
    vec3 pos = texture2D(uPosTex, vUv).xyz;
    float extent = uBounceRadius * uFluidScale;
    vec3 g = (pos / (2.0 * extent) + 0.5) * uGridN - 0.5;
    // Domain guard (Plan A section 4.4 item 1, the same
    // box test as flip3dReseedInDomain): an out-of-domain
    // particle (parked) is never pre-selected.
    if (any(lessThan(g, vec3(-0.5))) || any(greaterThan(g, vec3(uGridN - 0.5)))) {
      state.r = 0.0;
      gl_FragColor = state;
      return;
    }
    vec3 cell = clamp(floor(g), vec3(0.0), vec3(uGridN - 1.0));
    uint tau = flip3dReseedKeyOf(texture2D(uTauTex, pyroUvOfCell(cell)));
    uint k = flip3dReseedPremix(flip3dReseedParticleIndexHere(), uint(uEvent));
    state.r = k < tau ? 1.0 : 0.0;
    gl_FragColor = state;
  }
`;

// Fill splat: MIN-blend election of the smallest particle
// index among the threshold-equal candidates. Mode 0 is the
// per-cell pre-selection fill (deposit at the particle's own
// cell); mode 1 is the cap fill (accepted, key == global
// threshold, keep still pending; deposit at the centre).
export const FLIP3D_RESEED_FILL_VERT = /* glsl */ `
${FLIP3D_RESEED_POINTS_COMMON}
uniform sampler2D uStateTex;
uniform sampler2D uTauTex;
uniform float uMode;
void main() {
  uint p = flip3dReseedParticleIndex();
  vec4 state = texture2D(uStateTex, position.xy);
  uint k = flip3dReseedPremix(p, uint(uEvent));
  if (uMode > 0.5) {
    if (state.b < 0.5 || state.a < 1.5) { flip3dReseedOffscreen(); return; }
    uint tau = flip3dReseedKeyOf(texture2D(uTauTex, vec2(0.5)));
    if (k != tau) { flip3dReseedOffscreen(); return; }
    gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
    gl_PointSize = 1.0;
    vData = vec4(float(p), 0.0, 0.0, 0.0);
    return;
  }
  if (state.r > 0.5) { flip3dReseedOffscreen(); return; }
  if (!flip3dReseedInDomain(flip3dReseedGridCoord())) { flip3dReseedOffscreen(); return; }
  vec3 cell = flip3dReseedOwnCell();
  uint tau = flip3dReseedKeyOf(texture2D(uTauTex, pyroUvOfCell(cell)));
  if (k != tau) { flip3dReseedOffscreen(); return; }
  vec2 uv = pyroUvOfCell(cell);
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
  vData = vec4(float(p), 0.0, 0.0, 0.0);
}
`;

// Fill mark: the elected particle (its index equals the fill
// texture's minimum at its cell / the centre) joins the set.
export const FLIP3D_RESEED_FILL_MARK_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uStateTex;
  uniform sampler2D uPosTex;
  uniform sampler2D uTauTex;
  uniform sampler2D uFillTex;
  uniform float uBounceRadius;
  uniform float uFluidScale;
  uniform float uMode;
  ${PYRO_GRID_UNIFORMS}
  ${PYRO_GRID_SAMPLING}
  ${FLIP3D_RESEED_PARTICLE_COMMON}
  void main() {
    vec4 state = texture2D(uStateTex, vUv);
    uint p = flip3dReseedParticleIndexHere();
    uint k = flip3dReseedPremix(p, uint(uEvent));
    if (uMode > 0.5) {
      if (state.b > 0.5 && state.a > 1.5) {
        uint tau = flip3dReseedKeyOf(texture2D(uTauTex, vec2(0.5)));
        float winner = texture2D(uFillTex, vec2(0.5)).r;
        if (k == tau && float(p) == winner) state.a = 1.0;
      }
      gl_FragColor = state;
      return;
    }
    if (state.r < 0.5) {
      vec3 pos = texture2D(uPosTex, vUv).xyz;
      float extent = uBounceRadius * uFluidScale;
      vec3 g = (pos / (2.0 * extent) + 0.5) * uGridN - 0.5;
      vec3 cell = clamp(floor(g), vec3(0.0), vec3(uGridN - 1.0));
      vec2 uv = pyroUvOfCell(cell);
      uint tau = flip3dReseedKeyOf(texture2D(uTauTex, uv));
      float winner = texture2D(uFillTex, uv).r;
      if (k == tau && float(p) == winner) state.r = 1.0;
    }
    gl_FragColor = state;
  }
`;

// Claim: each preselected particle picks one deficit cell in
// its Chebyshev-2 neighbourhood — candidates in ascending
// cell-index order (the mirror's enumeration), the pick by
// the section 3.4 (2) hash. No candidate: no request.
export const FLIP3D_RESEED_CLAIM_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uStateTex;
  uniform sampler2D uPosTex;
  uniform sampler2D uDeficitTex;
  uniform float uBounceRadius;
  uniform float uFluidScale;
  ${PYRO_GRID_UNIFORMS}
  ${PYRO_GRID_SAMPLING}
  ${FLIP3D_RESEED_PARTICLE_COMMON}
  void main() {
    vec4 state = texture2D(uStateTex, vUv);
    if (state.r < 0.5) { gl_FragColor = state; return; }
    vec3 pos = texture2D(uPosTex, vUv).xyz;
    float extent = uBounceRadius * uFluidScale;
    vec3 g = (pos / (2.0 * extent) + 0.5) * uGridN - 0.5;
    vec3 from = clamp(floor(g), vec3(0.0), vec3(uGridN - 1.0));
    vec3 cand[125];
    int cnt = 0;
    for (int dz = -2; dz <= 2; dz++) {
      for (int dy = -2; dy <= 2; dy++) {
        for (int dx = -2; dx <= 2; dx++) {
          vec3 cell = from + vec3(float(dx), float(dy), float(dz));
          if (any(lessThan(cell, vec3(0.0))) || any(greaterThanEqual(cell, vec3(uGridN)))) continue;
          if (texture2D(uDeficitTex, pyroUvOfCell(cell)).r > 0.0) {
            cand[cnt] = cell;
            cnt += 1;
          }
        }
      }
    }
    if (cnt == 0) { gl_FragColor = state; return; }
    uint p = flip3dReseedParticleIndexHere();
    float h = flip3dReseedHash01(p, uint(uEvent) ^ 0x9e3779b9u);
    int pick = min(cnt - 1, int(floor(h * float(cnt))));
    vec3 toCell = cand[pick];
    float idx = (toCell.z * uGridN + toCell.y) * uGridN + toCell.x;
    state.g = idx + 1.0;
    gl_FragColor = state;
  }
`;

// Acceptance election splat: one stage per draw (0 = key high
// half, 1 = key low half among the high winners, 2 = particle
// index among the key winners), MIN-blended into the stage's
// claim texture at the particle's target cell. The three
// stages resolve the lexicographic (key, particle) minimum
// exactly, one winner per round.
export const FLIP3D_RESEED_ELECT_VERT = /* glsl */ `
${FLIP3D_RESEED_POINTS_COMMON}
uniform sampler2D uStateTex;
uniform sampler2D uClaimHiTex;
uniform sampler2D uClaimLoTex;
uniform float uStage;
void main() {
  vec4 state = texture2D(uStateTex, position.xy);
  if (state.g < 0.5 || state.b > 0.5) { flip3dReseedOffscreen(); return; }
  float idx = state.g - 1.0;
  float cz = floor(idx / (uGridN * uGridN));
  float cy = floor(idx / uGridN) - cz * uGridN;
  float cx = idx - (cz * uGridN + cy) * uGridN;
  vec3 cell = vec3(cx, cy, cz);
  vec2 uv = pyroUvOfCell(cell);
  uint p = flip3dReseedParticleIndex();
  uint k = flip3dReseedPremix(p, uint(uEvent));
  float hi = float(k >> 16u);
  float lo = float(k & 0xffffu);
  if (uStage > 0.5) {
    float winHi = texture2D(uClaimHiTex, uv).r;
    if (hi != winHi) { flip3dReseedOffscreen(); return; }
  }
  if (uStage > 1.5) {
    float winLo = texture2D(uClaimLoTex, uv).r;
    if (lo != winLo) { flip3dReseedOffscreen(); return; }
  }
  float value = uStage < 0.5 ? hi : (uStage < 1.5 ? lo : float(p));
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
  vData = vec4(value, 0.0, 0.0, 0.0);
}
`;

// Acceptance resolve: the particle whose (key, particle)
// equals the round's elected triple at its target cell, while
// the round is within the cell's deficit, takes the slot.
export const FLIP3D_RESEED_ELECT_RESOLVE_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uStateTex;
  uniform sampler2D uClaimHiTex;
  uniform sampler2D uClaimLoTex;
  uniform sampler2D uClaimPTex;
  uniform sampler2D uDeficitTex;
  uniform float uRound;
  ${PYRO_GRID_UNIFORMS}
  ${PYRO_GRID_SAMPLING}
  ${FLIP3D_RESEED_PARTICLE_COMMON}
  void main() {
    vec4 state = texture2D(uStateTex, vUv);
    if (state.g < 0.5 || state.b > 0.5) { gl_FragColor = state; return; }
    float idx = state.g - 1.0;
    float cz = floor(idx / (uGridN * uGridN));
    float cy = floor(idx / uGridN) - cz * uGridN;
    float cx = idx - (cz * uGridN + cy) * uGridN;
    vec2 uv = pyroUvOfCell(vec3(cx, cy, cz));
    uint p = flip3dReseedParticleIndexHere();
    uint k = flip3dReseedPremix(p, uint(uEvent));
    bool winner = float(k >> 16u) == texture2D(uClaimHiTex, uv).r
      && float(k & 0xffffu) == texture2D(uClaimLoTex, uv).r
      && float(p) == texture2D(uClaimPTex, uv).r;
    float deficit = texture2D(uDeficitTex, uv).r;
    if (winner && uRound < deficit) state.b = uRound + 1.0;
    gl_FragColor = state;
  }
`;

// Accepted-count splat: deposits 1 at the centre of the 1x1
// count target for every accepted particle.
export const FLIP3D_RESEED_ACC_COUNT_VERT = /* glsl */ `
${FLIP3D_RESEED_POINTS_COMMON}
uniform sampler2D uStateTex;
void main() {
  vec4 state = texture2D(uStateTex, position.xy);
  if (state.b < 0.5) { flip3dReseedOffscreen(); return; }
  gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
  gl_PointSize = 1.0;
  vData = vec4(1.0, 0.0, 0.0, 0.0);
}
`;

// Cap init: against the cap threshold, accepted particles
// split into kept (key below), pending (key equal — the fill
// rounds elect the smallest indices) and capped out (above).
export const FLIP3D_RESEED_CAP_INIT_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uStateTex;
  uniform sampler2D uTauTex;
  ${FLIP3D_RESEED_PARTICLE_COMMON}
  void main() {
    vec4 state = texture2D(uStateTex, vUv);
    if (state.b > 0.5) {
      uint tau = flip3dReseedKeyOf(texture2D(uTauTex, vec2(0.5)));
      uint k = flip3dReseedPremix(flip3dReseedParticleIndexHere(), uint(uEvent));
      state.a = k < tau ? 1.0 : (k == tau ? 2.0 : 0.0);
    }
    gl_FragColor = state;
  }
`;

// Cap final: pending particles the fill rounds did not elect
// are capped out.
export const FLIP3D_RESEED_CAP_FINAL_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uStateTex;
  ${FLIP3D_RESEED_PARTICLE_COMMON}
  void main() {
    vec4 state = texture2D(uStateTex, vUv);
    if (state.a > 1.5) state.a = 0.0;
    gl_FragColor = state;
  }
`;

// ── Placement + write-back (P3) ───────────────────────────
// The mirror's section 4.1 placement: slot-layered offset
// inside the target cell (3x3x3 sub-grid for slots < 27,
// jitter-only spread beyond), plus a per-axis hash jitter of
// ±1/12 cell; the result is clamped to the domain with the
// stepper's advect rule. The velocity is the projected grid
// velocity sampled at the new position (PIC form, section
// 4.2) converted by the couple's scale — the live form of
// the mirror's grid-velocity reseat.

export const FLIP3D_RESEED_PLACEMENT_GLSL = /* glsl */ `
vec3 flip3dReseedNewGridPos(vec3 cell, float slot, uint p, float eventF, float gridN) {
  uint event = uint(eventF);
  vec3 jit = vec3(
    flip3dReseedHash01(p, event ^ 0x85ebca6bu),
    flip3dReseedHash01(p, event ^ 0xc2b2ae35u),
    flip3dReseedHash01(p, event ^ 0x27d4eb2fu)
  );
  vec3 off;
  if (slot < 26.5) {
    float kx = mod(slot, 3.0);
    float ky = mod(floor(slot / 3.0), 3.0);
    float kz = floor(slot / 9.0);
    off = (vec3(kx, ky, kz) + 0.5) / 3.0 + (jit - 0.5) / 6.0;
  } else {
    off = 0.5 + (jit - 0.5) * (2.0 / 3.0);
  }
  vec3 g = cell + off;
  float lo = -0.5 + 1e-4;
  float hi = gridN - 0.5 - 1e-4;
  return clamp(g, vec3(lo), vec3(hi));
}
vec3 flip3dReseedTargetCellOf(float idxPlus1, float gridN) {
  float idx = idxPlus1 - 1.0;
  float cz = floor(idx / (gridN * gridN));
  float cy = floor(idx / gridN) - cz * gridN;
  float cx = idx - (cz * gridN + cy) * gridN;
  return vec3(cx, cy, cz);
}
`;

export const FLIP3D_RESEED_WRITE_POS_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uStateTex;
  uniform sampler2D uPosTex;
  uniform float uBounceRadius;
  uniform float uFluidScale;
  ${PYRO_GRID_UNIFORMS}
  ${FLIP3D_RESEED_PARTICLE_COMMON}
  ${FLIP3D_RESEED_PLACEMENT_GLSL}
  void main() {
    vec4 src = texture2D(uPosTex, vUv);
    vec4 state = texture2D(uStateTex, vUv);
    if (state.b < 0.5 || state.a < 0.5) { gl_FragColor = src; return; }
    vec3 cell = flip3dReseedTargetCellOf(state.g, uGridN);
    vec3 g = flip3dReseedNewGridPos(cell, state.b - 1.0, flip3dReseedParticleIndexHere(), uEvent, uGridN);
    float extent = uBounceRadius * uFluidScale;
    vec3 world = ((g + 0.5) / uGridN - 0.5) * (2.0 * extent);
    gl_FragColor = vec4(world, src.a);
  }
`;

// The velocity write samples the merged atlas's projected
// half: the material's atlas uniforms are bound to the MERGED
// layout by the runner, so pyroSample reads the projected
// field with the couple's own sampling rule.
export const FLIP3D_RESEED_WRITE_VEL_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uStateTex;
  uniform sampler2D uVelTex;
  uniform sampler2D uAtlasTex;
  uniform float uVelScale;
  ${PYRO_GRID_COMMON}
  ${FLIP3D_RESEED_PARTICLE_INDEX}
  ${FLIP3D_RESEED_PLACEMENT_GLSL}
  void main() {
    vec4 src = texture2D(uVelTex, vUv);
    vec4 state = texture2D(uStateTex, vUv);
    if (state.b < 0.5 || state.a < 0.5) { gl_FragColor = src; return; }
    vec3 cell = flip3dReseedTargetCellOf(state.g, uGridN);
    vec3 g = flip3dReseedNewGridPos(cell, state.b - 1.0, flip3dReseedParticleIndexHere(), uEvent, uGridN);
    vec3 gridVel = pyroSample(uAtlasTex, g).xyz;
    gl_FragColor = vec4(gridVel * uVelScale, src.a);
  }
`;

// ── Firing guard (P4/P5) ──────────────────────────────────
// The guard's per-step quantity D is the liquid-cell mean of
// |F_s - F_{s-1}| over the projected field (GUARD_PROBE2
// section 1 definition; the liquid mask is this step's P2G
// weight > 1e-6, read off the transfer target). The diff
// pass emits per-cell (sum term, count term); the reduction
// below collapses them to two scalars for the JS window.

export const FLIP3D_RESEED_GUARD_DIFF_FRAG = /* glsl */ `
${FLIP3D_RESEED_ATLAS_COMMON}
uniform sampler2D uVelTex;
uniform sampler2D uPrevVelTex;
uniform sampler2D uTransferTex;
uniform float uHasPrev;
void main() {
  vec3 cell = pyroCellOf(vUv);
  if (cell.z >= uGridN) { gl_FragColor = vec4(0.0); return; }
  float w = pyroFetch(uTransferTex, cell).w;
  if (!(w > 1e-6)) { gl_FragColor = vec4(0.0); return; }
  float d = 0.0;
  if (uHasPrev > 0.5) {
    vec3 f = pyroFetch(uVelTex, cell).xyz;
    vec3 fp = pyroFetch(uPrevVelTex, cell).xyz;
    d = length(f - fp);
  }
  gl_FragColor = vec4(d, 1.0, 0.0, 1.0);
}
`;

// Block reduction: each output texel folds a uBlock x uBlock
// block of the source — r/g are summed, a is maxed. Out-of-
// range taps contribute nothing (never a clamped duplicate).
// The runner chains it down to 1x1 and reads back one texel.
export const FLIP3D_RESEED_REDUCE_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uSrcTex;
  uniform vec2 uSrcSize;
  uniform vec2 uOutSize;
  uniform float uBlock;
  varying vec2 vUv;
  void main() {
    vec2 base = floor(vUv * uOutSize) * uBlock;
    float sumR = 0.0;
    float sumG = 0.0;
    float maxA = 0.0;
    for (int by = 0; by < 8; by++) {
      for (int bx = 0; bx < 8; bx++) {
        if (float(bx) >= uBlock || float(by) >= uBlock) continue;
        vec2 coord = base + vec2(float(bx), float(by));
        if (any(greaterThanEqual(coord, uSrcSize))) continue;
        vec4 v = texture2D(uSrcTex, (coord + 0.5) / uSrcSize);
        sumR += v.r;
        sumG += v.g;
        maxA = max(maxA, v.a);
      }
    }
    gl_FragColor = vec4(sumR, sumG, 0.0, maxA);
  }
`;

// Whitewater separation (unit #465): the splash and mist
// pools that split off from the 3D foam pool
// (gpgpuShaderWhitewater3d.ts) when gpgpuWhitewaterSeparation-
// Enabled is on. Foam itself is NOT touched by this file: its
// shaders, passes and parameters stay byte-identical, and the
// foam population is simply the pre-existing system under its
// proper name. Splash and mist are separate pools — their own
// ping-pong targets (same fixed 64x64 size), their own passes
// below, their own parameter keys — so a particle belongs to
// exactly one population by construction.
//
//   splash — droplets that detach from the free surface. The
//     spawn test is foam's band test (surface band, liquid
//     side) with splash's OWN threshold (higher than foam's:
//     only the energetic part of the band detaches) and its
//     own gate salts. Birth velocity = grid PIC + a strong
//     normal pop (13.0 vs foam's 5.0). Flight is ballistic:
//     gravity only, no grid carry. Death at life end, or on
//     falling back into the liquid (phi < 0 at the droplet's
//     cell) — the position pass writes age = life, the pool's
//     death encoding.
//   mist — fine droplets born in the most agitated part of
//     the band. The spawn test keeps the surface band but
//     drops the liquid-side requirement (mist is airborne)
//     and uses mist's OWN, highest threshold. Motion is a
//     lingering drift: velocity relaxes toward 0.3x the grid
//     velocity at the particle's cell, a gentle buoyancy
//     lifts against that relax, and a hashed diffusion jitter
//     spreads the position. Death by age only.
//
// 3D only: the 2D foam sheet has no free surface (no phi), so
// neither condition has a 2D counterpart here; in 2D mode
// these passes never run and the pools stay parked. Both
// pools are strict one-way dependents, like foam: they read
// the FLIP3D grid / phi textures and never write back.
//
// The field operators and the motion terms mirror
// lib/whitewater.ts (the populations section) term for term;
// the unit tests measure that twin.

// ── Shared grid / field chunk (the ww3 helpers, re-prefixed) ──
const WWP_COMMON_GLSL = /* glsl */ `
  uniform sampler2D uWw3VelTex;
  uniform sampler2D uWw3PhiTex;
  uniform float uWw3GridN;
  uniform vec2 uWw3AtlasSize;
  uniform vec2 uWw3AtlasTiles;
  uniform bool uWw3ManualTrilinear;
  uniform float uBounceRadius;
  uniform float uFluidScale;
  uniform float uWw3VelScale;

  float wwpHash(float n) { vec3 p3 = fract(vec3(n) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.x + p3.y) * p3.z); }
  vec3 wwpHash3(float n) {
    return vec3(wwpHash(n + 0.13), wwpHash(n + 17.71), wwpHash(n + 41.37)) - 0.5;
  }

  vec2 wwpCellUv(vec3 cell) {
    float tileX = mod(cell.z, uWw3AtlasTiles.x);
    float tileY = floor(cell.z / uWw3AtlasTiles.x);
    vec2 inTile = (cell.xy + 0.5) / uWw3GridN;
    return (vec2(tileX, tileY) + inTile) / uWw3AtlasTiles;
  }
  vec4 wwpFetch(sampler2D tex, vec3 cell) {
    vec3 c = clamp(cell, vec3(0.0), vec3(uWw3GridN - 1.0));
    return texture2D(tex, wwpCellUv(c));
  }
  vec3 wwpFetchVel(vec3 cell) {
    return wwpFetch(uWw3VelTex, cell).rgb * uWw3VelScale;
  }

  vec3 wwpCurl(vec3 c) {
    float spanXp = min(c.x + 1.0, uWw3GridN - 1.0) - max(c.x - 1.0, 0.0);
    float spanYp = min(c.y + 1.0, uWw3GridN - 1.0) - max(c.y - 1.0, 0.0);
    float spanZp = min(c.z + 1.0, uWw3GridN - 1.0) - max(c.z - 1.0, 0.0);
    float spanX = spanXp > 0.0 ? spanXp : 1.0;
    float spanY = spanYp > 0.0 ? spanYp : 1.0;
    float spanZ = spanZp > 0.0 ? spanZp : 1.0;
    float duzDy = (wwpFetchVel(c + vec3(0.0, 1.0, 0.0)).z - wwpFetchVel(c - vec3(0.0, 1.0, 0.0)).z) / spanY;
    float duyDz = (wwpFetchVel(c + vec3(0.0, 0.0, 1.0)).y - wwpFetchVel(c - vec3(0.0, 0.0, 1.0)).y) / spanZ;
    float duxDz = (wwpFetchVel(c + vec3(0.0, 0.0, 1.0)).x - wwpFetchVel(c - vec3(0.0, 0.0, 1.0)).x) / spanZ;
    float duzDx = (wwpFetchVel(c + vec3(1.0, 0.0, 0.0)).z - wwpFetchVel(c - vec3(1.0, 0.0, 0.0)).z) / spanX;
    float duyDx = (wwpFetchVel(c + vec3(1.0, 0.0, 0.0)).y - wwpFetchVel(c - vec3(1.0, 0.0, 0.0)).y) / spanX;
    float duxDy = (wwpFetchVel(c + vec3(0.0, 1.0, 0.0)).x - wwpFetchVel(c - vec3(0.0, 1.0, 0.0)).x) / spanY;
    return vec3(duzDy - duyDz, duxDz - duzDx, duyDx - duxDy);
  }

  float wwpDivergence(vec3 c) {
    vec3 vC = wwpFetchVel(c);
    vec3 vL = wwpFetchVel(c - vec3(1.0, 0.0, 0.0));
    vec3 vB = wwpFetchVel(c - vec3(0.0, 1.0, 0.0));
    vec3 vD = wwpFetchVel(c - vec3(0.0, 0.0, 1.0));
    return (vC.x - vL.x) + (vC.y - vB.y) + (vC.z - vD.z);
  }

  float wwpSource(vec3 c) {
    return length(wwpCurl(c)) + max(0.0, -wwpDivergence(c));
  }

  float wwpFoamFactor(float src, float threshold) {
    return clamp((src - threshold) / max(threshold, 0.001), 0.0, 1.0);
  }

  vec3 wwpNormal(vec3 c) {
    float spanXp = min(c.x + 1.0, uWw3GridN - 1.0) - max(c.x - 1.0, 0.0);
    float spanYp = min(c.y + 1.0, uWw3GridN - 1.0) - max(c.y - 1.0, 0.0);
    float spanZp = min(c.z + 1.0, uWw3GridN - 1.0) - max(c.z - 1.0, 0.0);
    float spanX = spanXp > 0.0 ? spanXp : 1.0;
    float spanY = spanYp > 0.0 ? spanYp : 1.0;
    float spanZ = spanZp > 0.0 ? spanZp : 1.0;
    float gx = (wwpFetch(uWw3PhiTex, c + vec3(1.0, 0.0, 0.0)).r - wwpFetch(uWw3PhiTex, c - vec3(1.0, 0.0, 0.0)).r) / spanX;
    float gy = (wwpFetch(uWw3PhiTex, c + vec3(0.0, 1.0, 0.0)).r - wwpFetch(uWw3PhiTex, c - vec3(0.0, 1.0, 0.0)).r) / spanY;
    float gz = (wwpFetch(uWw3PhiTex, c + vec3(0.0, 0.0, 1.0)).r - wwpFetch(uWw3PhiTex, c - vec3(0.0, 0.0, 1.0)).r) / spanZ;
    float len = length(vec3(gx, gy, gz));
    if (len < 1e-9) return vec3(0.0);
    return vec3(gx, gy, gz) / len;
  }

  // The grid cell containing a world position (the inverse
  // of the spawn mapping), edge-clamped.
  vec3 wwpCellOfWorld(vec3 world) {
    float extent = uBounceRadius * uFluidScale;
    return clamp(floor((world / extent * 0.5 + 0.5) * uWw3GridN), vec3(0.0), vec3(uWw3GridN - 1.0));
  }
`;

// ── Splash spawn test ──
const WWS_SPAWN_GLSL = /* glsl */ `
  ${WWP_COMMON_GLSL}
  uniform float uWwsThreshold;
  uniform float uWwsAmount;

  vec3 gWwsSpawnVel;

  // Probes this splash slot's hashed candidate cell for this
  // tick. Detachment requires the foam band test (surface
  // band, liquid side) AND splash's own threshold on the
  // agitation source; the gate roll and the candidate salts
  // are splash's own, so the pools never probe in lockstep.
  vec4 findWwsSpawn(float wwIdx, float time) {
    float tick = floor(time * 60.0);
    vec3 cell = vec3(
      floor(wwpHash(wwIdx * 17.71 + tick * 7.13) * uWw3GridN),
      floor(wwpHash(wwIdx * 5.39 + tick * 19.77) * uWw3GridN),
      floor(wwpHash(wwIdx * 11.93 + tick * 3.61) * uWw3GridN));
    vec4 phiChi = wwpFetch(uWw3PhiTex, cell);
    float factor = 0.0;
    if (abs(phiChi.r) <= 1.5 && phiChi.g >= 0.5) {
      factor = wwpFoamFactor(wwpSource(cell), uWwsThreshold);
    }
    float gate = wwpHash(wwIdx * 23.17 + tick * 9.71);
    if (gate >= clamp(factor * uWwsAmount, 0.0, 1.0)) {
      return vec4(0.0, 0.0, 0.0, 0.0);
    }
    float extent = uBounceRadius * uFluidScale;
    float cellWorld = 2.0 * extent / uWw3GridN;
    vec3 normal = wwpNormal(cell);
    vec3 world = ((cell + 0.5) / uWw3GridN - 0.5) * 2.0 * extent
      - normal * phiChi.r * cellWorld;
    world += wwpHash3(wwIdx * 2.11 + tick) * cellWorld;
    float pop = (0.6 + 0.8 * wwpHash(wwIdx * 13.97 + tick)) * 13.0;
    gWwsSpawnVel = wwpFetchVel(cell) + normal * pop + wwpHash3(wwIdx * 3.19 + tick) * 4.0;
    return vec4(world, 1.0);
  }
`;

// ── Splash velocity pass ──
export const WWS_VEL_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uWwPosTex;
  uniform sampler2D uWwVelTex;
  uniform float uDelta;
  uniform float uTime;
  uniform float uWwsLife;
  uniform float uGravity;
  varying vec2 vUv;
  ${WWS_SPAWN_GLSL}

  float wwsHashLocal(float n) { vec3 p3 = fract(vec3(n) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.x + p3.y) * p3.z); }

  void main() {
    vec4 wwPos = texture2D(uWwPosTex, vUv);
    vec4 wwVel = texture2D(uWwVelTex, vUv);
    float wwIdx = floor(vUv.y * 64.0) * 64.0 + floor(vUv.x * 64.0);
    float age = wwPos.w;
    float life = wwVel.w;
    if (age >= life) {
      vec4 sp = findWwsSpawn(wwIdx, uTime);
      if (sp.w > 0.5) {
        float newLife = uWwsLife * (0.6 + 0.8 * wwsHashLocal(wwIdx * 19.7 + floor(uTime * 60.0) * 1.3));
        gl_FragColor = vec4(gWwsSpawnVel, newLife);
        return;
      }
      gl_FragColor = vec4(0.0, 0.0, 0.0, life);
      return;
    }
    vec3 vel = wwVel.xyz;
    // Ballistic: gravity only. There is deliberately no grid
    // carry here — a detached droplet is no longer the
    // surface's to drag (that carry is foam's character).
    vel.y -= uGravity * uDelta * 9.8;
    float spd = length(vel);
    if (spd > 350.0) vel *= 350.0 / spd;
    gl_FragColor = vec4(vel, life);
  }
`;

// ── Splash position pass ──
export const WWS_POS_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uWwPosTex;
  uniform sampler2D uWwVelTex;
  uniform sampler2D uWwVelOutTex;
  uniform float uDelta;
  uniform float uTime;
  varying vec2 vUv;
  ${WWS_SPAWN_GLSL}

  void main() {
    vec4 wwPos = texture2D(uWwPosTex, vUv);
    vec4 wwVelIn = texture2D(uWwVelTex, vUv);
    vec4 wwVel = texture2D(uWwVelOutTex, vUv);
    float wwIdx = floor(vUv.y * 64.0) * 64.0 + floor(vUv.x * 64.0);
    float age = wwPos.w;
    float life = wwVelIn.w;
    if (age >= life) {
      vec4 sp = findWwsSpawn(wwIdx, uTime);
      if (sp.w > 0.5) {
        gl_FragColor = vec4(sp.xyz, 0.0);
        return;
      }
      gl_FragColor = vec4(wwPos.xyz, age);
      return;
    }
    vec3 pos = wwPos.xyz + wwVel.xyz * uDelta * 60.0;
    float extent = uBounceRadius * uFluidScale;
    pos = clamp(pos, vec3(-extent), vec3(extent));
    float newAge = age + uDelta;
    // Surface return: a droplet that falls back into the
    // liquid (phi < 0 at its cell) rejoins it and dies,
    // however much life it had left.
    if (wwpFetch(uWw3PhiTex, wwpCellOfWorld(pos)).r < 0.0) {
      newAge = max(newAge, life);
    }
    gl_FragColor = vec4(pos, newAge);
  }
`;

// ── Mist spawn test ──
const WWM_SPAWN_GLSL = /* glsl */ `
  ${WWP_COMMON_GLSL}
  uniform float uWwmThreshold;
  uniform float uWwmAmount;

  vec3 gWwmSpawnVel;

  // Probes this mist slot's hashed candidate cell for this
  // tick. Mist is born airborne: the surface band alone (no
  // liquid-side requirement) and mist's own, highest
  // threshold on the agitation source. Birth velocity is a
  // drift — a fraction of the grid velocity plus a gentle
  // lift along the normal — never a pop.
  vec4 findWwmSpawn(float wwIdx, float time) {
    float tick = floor(time * 60.0);
    vec3 cell = vec3(
      floor(wwpHash(wwIdx * 7.31 + tick * 11.77) * uWw3GridN),
      floor(wwpHash(wwIdx * 19.13 + tick * 5.93) * uWw3GridN),
      floor(wwpHash(wwIdx * 3.97 + tick * 17.31) * uWw3GridN));
    vec4 phiChi = wwpFetch(uWw3PhiTex, cell);
    float factor = 0.0;
    if (abs(phiChi.r) <= 1.5) {
      factor = wwpFoamFactor(wwpSource(cell), uWwmThreshold);
    }
    float gate = wwpHash(wwIdx * 29.31 + tick * 13.71);
    if (gate >= clamp(factor * uWwmAmount, 0.0, 1.0)) {
      return vec4(0.0, 0.0, 0.0, 0.0);
    }
    float extent = uBounceRadius * uFluidScale;
    float cellWorld = 2.0 * extent / uWw3GridN;
    vec3 normal = wwpNormal(cell);
    vec3 world = ((cell + 0.5) / uWw3GridN - 0.5) * 2.0 * extent
      - normal * phiChi.r * cellWorld;
    world += wwpHash3(wwIdx * 2.83 + tick) * cellWorld;
    float lift = 0.3 + 0.5 * wwpHash(wwIdx * 7.77 + tick);
    gWwmSpawnVel = wwpFetchVel(cell) * 0.3 + normal * lift + wwpHash3(wwIdx * 3.41 + tick) * 0.8;
    return vec4(world, 1.0);
  }
`;

// ── Mist velocity pass ──
export const WWM_VEL_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uWwPosTex;
  uniform sampler2D uWwVelTex;
  uniform float uDelta;
  uniform float uTime;
  uniform float uWwmLife;
  varying vec2 vUv;
  ${WWM_SPAWN_GLSL}

  float wwmHashLocal(float n) { vec3 p3 = fract(vec3(n) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.x + p3.y) * p3.z); }

  void main() {
    vec4 wwPos = texture2D(uWwPosTex, vUv);
    vec4 wwVel = texture2D(uWwVelTex, vUv);
    float wwIdx = floor(vUv.y * 64.0) * 64.0 + floor(vUv.x * 64.0);
    float age = wwPos.w;
    float life = wwVel.w;
    if (age >= life) {
      vec4 sp = findWwmSpawn(wwIdx, uTime);
      if (sp.w > 0.5) {
        float newLife = uWwmLife * (0.75 + 0.5 * wwmHashLocal(wwIdx * 27.3 + floor(uTime * 60.0) * 1.7));
        gl_FragColor = vec4(gWwmSpawnVel, newLife);
        return;
      }
      gl_FragColor = vec4(0.0, 0.0, 0.0, life);
      return;
    }
    vec3 vel = wwVel.xyz;
    // Lingering drift: relax toward a fraction of the grid
    // velocity at the particle's own cell (nearest cell, the
    // twin's sampling), far more weakly than foam's carry,
    // with a gentle buoyancy the relax then bounds.
    vec3 gv = wwpFetchVel(wwpCellOfWorld(wwPos.xyz));
    vel = mix(vel, gv * 0.3, clamp(uDelta * 1.5, 0.0, 1.0));
    vel.y += 2.2 * uDelta;
    float spd = length(vel);
    if (spd > 350.0) vel *= 350.0 / spd;
    gl_FragColor = vec4(vel, life);
  }
`;

// ── Mist position pass ──
export const WWM_POS_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uWwPosTex;
  uniform sampler2D uWwVelTex;
  uniform sampler2D uWwVelOutTex;
  uniform float uDelta;
  uniform float uTime;
  varying vec2 vUv;
  ${WWM_SPAWN_GLSL}

  void main() {
    vec4 wwPos = texture2D(uWwPosTex, vUv);
    vec4 wwVelIn = texture2D(uWwVelTex, vUv);
    vec4 wwVel = texture2D(uWwVelOutTex, vUv);
    float wwIdx = floor(vUv.y * 64.0) * 64.0 + floor(vUv.x * 64.0);
    float age = wwPos.w;
    float life = wwVelIn.w;
    if (age >= life) {
      vec4 sp = findWwmSpawn(wwIdx, uTime);
      if (sp.w > 0.5) {
        gl_FragColor = vec4(sp.xyz, 0.0);
        return;
      }
      gl_FragColor = vec4(wwPos.xyz, age);
      return;
    }
    vec3 pos = wwPos.xyz + wwVel.xyz * uDelta * 60.0;
    // Diffusion: a hashed random-walk jitter, the same
    // (slot, tick) seed in both passes' twin.
    float tick = floor(uTime * 60.0);
    pos += wwpHash3(wwIdx * 3.3 + tick) * 0.35 * uDelta * 60.0;
    float extent = uBounceRadius * uFluidScale;
    pos = clamp(pos, vec3(-extent), vec3(extent));
    gl_FragColor = vec4(pos, age + uDelta);
  }
`;

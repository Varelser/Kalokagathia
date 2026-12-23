// Whitewater groups (unit U4-5): the bubble and spray pools
// that complete the U4-5 three-group separation (Foam /
// Bubble / Spray) on top of the 3D foam pool
// (gpgpuShaderWhitewater3d.ts) and the #465 separation
// (gpgpuShaderWhitewaterSeparation.ts). Foam itself is NOT
// touched by this file, and neither are #465's splash / mist:
// their shaders, passes and parameters stay byte-identical.
// Bubble and spray are separate pools — their own ping-pong
// targets (same fixed 64x64 size), their own passes below,
// their own parameter keys — so a particle belongs to exactly
// one population by construction, across both systems.
//
//   bubble — air entrained into the liquid. The spawn test
//     keeps the surface band but only its DEEP side
//     (-1.5 <= phi < 0, liquid side) with bubble's OWN
//     threshold and gate salts. Birth is at the candidate
//     cell itself (inside the liquid, not projected onto the
//     surface), with the grid velocity plus a small
//     entrainment pull into the liquid. Motion is the
//     liquid's own: velocity relaxes toward the grid velocity
//     at the particle's cell while buoyancy lifts it back up.
//     Death at life end, or on reaching the surface
//     (phi >= 0 at the particle's cell) — the position pass
//     writes age = life, the pool's death encoding.
//   spray — the airborne jet fraction above the surface. The
//     spawn test keeps the surface band but only its AIR side
//     (0 < phi <= 1.5, chi < 0.5), with spray's OWN threshold
//     and gate salts. Birth is projected onto the surface,
//     with the grid velocity plus a fast, narrow jet along
//     the normal (18.0 vs foam's 5.0 and splash's 13.0).
//     Flight is ballistic with a slight air drag (splash
//     flies drag-free). Death at life end, or on falling back
//     into the liquid (phi < 0 at the droplet's cell).
//
// These are NOT #465's splash / mist under new names: splash
// detaches from the band's liquid side and mist is born of the
// band's most agitated part on either side, while bubble
// lives below the surface and spray is born from the band's
// air side. Identification is by pool composition only — no
// species IDs, no connection to the secondary-emission
// grammar or the U2-2 species / group layers.
//
// 3D only: the 2D foam sheet has no free surface (no phi), so
// neither condition has a 2D counterpart here; in 2D mode
// these passes never run and the pools stay parked. Both
// pools are strict one-way dependents, like foam: they read
// the FLIP3D grid / phi textures and never write back.
//
// The field operators and the motion terms mirror
// lib/whitewater.ts (the groups section) term for term; the
// unit tests measure that twin.

// ── Shared grid / field chunk (the ww3 helpers, re-prefixed) ──
const WWG_COMMON_GLSL = /* glsl */ `
  uniform sampler2D uWw3VelTex;
  uniform sampler2D uWw3PhiTex;
  uniform float uWw3GridN;
  uniform vec2 uWw3AtlasSize;
  uniform vec2 uWw3AtlasTiles;
  uniform bool uWw3ManualTrilinear;
  uniform float uBounceRadius;
  uniform float uFluidScale;
  uniform float uWw3VelScale;

  float wwgHash(float n) { vec3 p3 = fract(vec3(n) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.x + p3.y) * p3.z); }
  vec3 wwgHash3(float n) {
    return vec3(wwgHash(n + 0.13), wwgHash(n + 17.71), wwgHash(n + 41.37)) - 0.5;
  }

  vec2 wwgCellUv(vec3 cell) {
    float tileX = mod(cell.z, uWw3AtlasTiles.x);
    float tileY = floor(cell.z / uWw3AtlasTiles.x);
    vec2 inTile = (cell.xy + 0.5) / uWw3GridN;
    return (vec2(tileX, tileY) + inTile) / uWw3AtlasTiles;
  }
  vec4 wwgFetch(sampler2D tex, vec3 cell) {
    vec3 c = clamp(cell, vec3(0.0), vec3(uWw3GridN - 1.0));
    return texture2D(tex, wwgCellUv(c));
  }
  vec3 wwgFetchVel(vec3 cell) {
    return wwgFetch(uWw3VelTex, cell).rgb * uWw3VelScale;
  }

  vec3 wwgCurl(vec3 c) {
    float spanXp = min(c.x + 1.0, uWw3GridN - 1.0) - max(c.x - 1.0, 0.0);
    float spanYp = min(c.y + 1.0, uWw3GridN - 1.0) - max(c.y - 1.0, 0.0);
    float spanZp = min(c.z + 1.0, uWw3GridN - 1.0) - max(c.z - 1.0, 0.0);
    float spanX = spanXp > 0.0 ? spanXp : 1.0;
    float spanY = spanYp > 0.0 ? spanYp : 1.0;
    float spanZ = spanZp > 0.0 ? spanZp : 1.0;
    float duzDy = (wwgFetchVel(c + vec3(0.0, 1.0, 0.0)).z - wwgFetchVel(c - vec3(0.0, 1.0, 0.0)).z) / spanY;
    float duyDz = (wwgFetchVel(c + vec3(0.0, 0.0, 1.0)).y - wwgFetchVel(c - vec3(0.0, 0.0, 1.0)).y) / spanZ;
    float duxDz = (wwgFetchVel(c + vec3(0.0, 0.0, 1.0)).x - wwgFetchVel(c - vec3(0.0, 0.0, 1.0)).x) / spanZ;
    float duzDx = (wwgFetchVel(c + vec3(1.0, 0.0, 0.0)).z - wwgFetchVel(c - vec3(1.0, 0.0, 0.0)).z) / spanX;
    float duyDx = (wwgFetchVel(c + vec3(1.0, 0.0, 0.0)).y - wwgFetchVel(c - vec3(1.0, 0.0, 0.0)).y) / spanX;
    float duxDy = (wwgFetchVel(c + vec3(0.0, 1.0, 0.0)).x - wwgFetchVel(c - vec3(0.0, 1.0, 0.0)).x) / spanY;
    return vec3(duzDy - duyDz, duxDz - duzDx, duyDx - duxDy);
  }

  float wwgDivergence(vec3 c) {
    vec3 vC = wwgFetchVel(c);
    vec3 vL = wwgFetchVel(c - vec3(1.0, 0.0, 0.0));
    vec3 vB = wwgFetchVel(c - vec3(0.0, 1.0, 0.0));
    vec3 vD = wwgFetchVel(c - vec3(0.0, 0.0, 1.0));
    return (vC.x - vL.x) + (vC.y - vB.y) + (vC.z - vD.z);
  }

  float wwgSource(vec3 c) {
    return length(wwgCurl(c)) + max(0.0, -wwgDivergence(c));
  }

  float wwgFoamFactor(float src, float threshold) {
    return clamp((src - threshold) / max(threshold, 0.001), 0.0, 1.0);
  }

  vec3 wwgNormal(vec3 c) {
    float spanXp = min(c.x + 1.0, uWw3GridN - 1.0) - max(c.x - 1.0, 0.0);
    float spanYp = min(c.y + 1.0, uWw3GridN - 1.0) - max(c.y - 1.0, 0.0);
    float spanZp = min(c.z + 1.0, uWw3GridN - 1.0) - max(c.z - 1.0, 0.0);
    float spanX = spanXp > 0.0 ? spanXp : 1.0;
    float spanY = spanYp > 0.0 ? spanYp : 1.0;
    float spanZ = spanZp > 0.0 ? spanZp : 1.0;
    float gx = (wwgFetch(uWw3PhiTex, c + vec3(1.0, 0.0, 0.0)).r - wwgFetch(uWw3PhiTex, c - vec3(1.0, 0.0, 0.0)).r) / spanX;
    float gy = (wwgFetch(uWw3PhiTex, c + vec3(0.0, 1.0, 0.0)).r - wwgFetch(uWw3PhiTex, c - vec3(0.0, 1.0, 0.0)).r) / spanY;
    float gz = (wwgFetch(uWw3PhiTex, c + vec3(0.0, 0.0, 1.0)).r - wwgFetch(uWw3PhiTex, c - vec3(0.0, 0.0, 1.0)).r) / spanZ;
    float len = length(vec3(gx, gy, gz));
    if (len < 1e-9) return vec3(0.0);
    return vec3(gx, gy, gz) / len;
  }

  // The grid cell containing a world position (the inverse
  // of the spawn mapping), edge-clamped.
  vec3 wwgCellOfWorld(vec3 world) {
    float extent = uBounceRadius * uFluidScale;
    return clamp(floor((world / extent * 0.5 + 0.5) * uWw3GridN), vec3(0.0), vec3(uWw3GridN - 1.0));
  }
`;

// ── Bubble spawn test ──
const WWB_SPAWN_GLSL = /* glsl */ `
  ${WWG_COMMON_GLSL}
  uniform float uWwbThreshold;
  uniform float uWwbAmount;

  vec3 gWwbSpawnVel;

  // Probes this bubble slot's hashed candidate cell for this
  // tick. Entrainment requires the DEEP side of the surface
  // band (-1.5 <= phi < 0, liquid side) AND bubble's own
  // threshold on the agitation source; the gate roll and the
  // candidate salts are bubble's own, so the pools never probe
  // in lockstep. Birth is at the cell itself — a bubble is
  // born inside the liquid, not on the surface.
  vec4 findWwbSpawn(float wwIdx, float time) {
    float tick = floor(time * 60.0);
    vec3 cell = vec3(
      floor(wwgHash(wwIdx * 23.71 + tick * 3.97) * uWw3GridN),
      floor(wwgHash(wwIdx * 9.13 + tick * 21.31) * uWw3GridN),
      floor(wwgHash(wwIdx * 15.57 + tick * 8.23) * uWw3GridN));
    vec4 phiChi = wwgFetch(uWw3PhiTex, cell);
    float factor = 0.0;
    if (phiChi.r < 0.0 && phiChi.r >= -1.5 && phiChi.g >= 0.5) {
      factor = wwgFoamFactor(wwgSource(cell), uWwbThreshold);
    }
    float gate = wwgHash(wwIdx * 31.73 + tick * 7.97);
    if (gate >= clamp(factor * uWwbAmount, 0.0, 1.0)) {
      return vec4(0.0, 0.0, 0.0, 0.0);
    }
    float extent = uBounceRadius * uFluidScale;
    float cellWorld = 2.0 * extent / uWw3GridN;
    vec3 normal = wwgNormal(cell);
    vec3 world = ((cell + 0.5) / uWw3GridN - 0.5) * 2.0 * extent;
    world += wwgHash3(wwIdx * 2.37 + tick) * cellWorld;
    float entrain = (0.6 + 0.8 * wwgHash(wwIdx * 17.39 + tick)) * 2.0;
    gWwbSpawnVel = wwgFetchVel(cell) - normal * entrain + wwgHash3(wwIdx * 3.71 + tick) * 1.0;
    return vec4(world, 1.0);
  }
`;

// ── Bubble velocity pass ──
export const WWB_VEL_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uWwPosTex;
  uniform sampler2D uWwVelTex;
  uniform float uDelta;
  uniform float uTime;
  uniform float uWwbLife;
  varying vec2 vUv;
  ${WWB_SPAWN_GLSL}

  float wwbHashLocal(float n) { vec3 p3 = fract(vec3(n) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.x + p3.y) * p3.z); }

  void main() {
    vec4 wwPos = texture2D(uWwPosTex, vUv);
    vec4 wwVel = texture2D(uWwVelTex, vUv);
    float wwIdx = floor(vUv.y * 64.0) * 64.0 + floor(vUv.x * 64.0);
    float age = wwPos.w;
    float life = wwVel.w;
    if (age >= life) {
      vec4 sp = findWwbSpawn(wwIdx, uTime);
      if (sp.w > 0.5) {
        float newLife = uWwbLife * (0.7 + 0.6 * wwbHashLocal(wwIdx * 23.9 + floor(uTime * 60.0) * 1.9));
        gl_FragColor = vec4(gWwbSpawnVel, newLife);
        return;
      }
      gl_FragColor = vec4(0.0, 0.0, 0.0, life);
      return;
    }
    vec3 vel = wwVel.xyz;
    // Carried by the liquid: relax toward the grid velocity
    // at the bubble's own cell (nearest cell, the twin's
    // sampling), with the buoyancy that makes it rise against
    // that carry. No gravity — a bubble's weight is not its
    // story; its buoyancy is.
    vec3 gv = wwgFetchVel(wwgCellOfWorld(wwPos.xyz));
    vel = mix(vel, gv, clamp(uDelta * 3.0, 0.0, 1.0));
    vel.y += 5.0 * uDelta;
    float spd = length(vel);
    if (spd > 350.0) vel *= 350.0 / spd;
    gl_FragColor = vec4(vel, life);
  }
`;

// ── Bubble position pass ──
export const WWB_POS_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uWwPosTex;
  uniform sampler2D uWwVelTex;
  uniform sampler2D uWwVelOutTex;
  uniform float uDelta;
  uniform float uTime;
  varying vec2 vUv;
  ${WWB_SPAWN_GLSL}

  void main() {
    vec4 wwPos = texture2D(uWwPosTex, vUv);
    vec4 wwVelIn = texture2D(uWwVelTex, vUv);
    vec4 wwVel = texture2D(uWwVelOutTex, vUv);
    float wwIdx = floor(vUv.y * 64.0) * 64.0 + floor(vUv.x * 64.0);
    float age = wwPos.w;
    float life = wwVelIn.w;
    if (age >= life) {
      vec4 sp = findWwbSpawn(wwIdx, uTime);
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
    // Surface arrival: a bubble that rises back to the
    // surface (phi >= 0 at its cell) merges into it and dies,
    // however much life it had left.
    if (wwgFetch(uWw3PhiTex, wwgCellOfWorld(pos)).r >= 0.0) {
      newAge = max(newAge, life);
    }
    gl_FragColor = vec4(pos, newAge);
  }
`;

// ── Spray spawn test ──
const WWR_SPAWN_GLSL = /* glsl */ `
  ${WWG_COMMON_GLSL}
  uniform float uWwrThreshold;
  uniform float uWwrAmount;

  vec3 gWwrSpawnVel;

  // Probes this spray slot's hashed candidate cell for this
  // tick. Spray is born airborne: the AIR side of the surface
  // band alone (0 < phi <= 1.5, chi < 0.5) and spray's own
  // threshold on the agitation source. Birth velocity is a
  // jet — the grid velocity plus a fast, narrow push along
  // the normal — never a drift.
  vec4 findWwrSpawn(float wwIdx, float time) {
    float tick = floor(time * 60.0);
    vec3 cell = vec3(
      floor(wwgHash(wwIdx * 27.13 + tick * 9.29) * uWw3GridN),
      floor(wwgHash(wwIdx * 12.47 + tick * 4.71) * uWw3GridN),
      floor(wwgHash(wwIdx * 6.83 + tick * 23.57) * uWw3GridN));
    vec4 phiChi = wwgFetch(uWw3PhiTex, cell);
    float factor = 0.0;
    if (phiChi.r > 0.0 && phiChi.r <= 1.5 && phiChi.g < 0.5) {
      factor = wwgFoamFactor(wwgSource(cell), uWwrThreshold);
    }
    float gate = wwgHash(wwIdx * 37.19 + tick * 11.13);
    if (gate >= clamp(factor * uWwrAmount, 0.0, 1.0)) {
      return vec4(0.0, 0.0, 0.0, 0.0);
    }
    float extent = uBounceRadius * uFluidScale;
    float cellWorld = 2.0 * extent / uWw3GridN;
    vec3 normal = wwgNormal(cell);
    vec3 world = ((cell + 0.5) / uWw3GridN - 0.5) * 2.0 * extent
      - normal * phiChi.r * cellWorld;
    world += wwgHash3(wwIdx * 2.61 + tick) * cellWorld;
    float jet = (0.7 + 0.6 * wwgHash(wwIdx * 21.53 + tick)) * 18.0;
    gWwrSpawnVel = wwgFetchVel(cell) + normal * jet + wwgHash3(wwIdx * 3.93 + tick) * 2.0;
    return vec4(world, 1.0);
  }
`;

// ── Spray velocity pass ──
export const WWR_VEL_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uWwPosTex;
  uniform sampler2D uWwVelTex;
  uniform float uDelta;
  uniform float uTime;
  uniform float uWwrLife;
  uniform float uGravity;
  varying vec2 vUv;
  ${WWR_SPAWN_GLSL}

  float wwrHashLocal(float n) { vec3 p3 = fract(vec3(n) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.x + p3.y) * p3.z); }

  void main() {
    vec4 wwPos = texture2D(uWwPosTex, vUv);
    vec4 wwVel = texture2D(uWwVelTex, vUv);
    float wwIdx = floor(vUv.y * 64.0) * 64.0 + floor(vUv.x * 64.0);
    float age = wwPos.w;
    float life = wwVel.w;
    if (age >= life) {
      vec4 sp = findWwrSpawn(wwIdx, uTime);
      if (sp.w > 0.5) {
        float newLife = uWwrLife * (0.6 + 0.8 * wwrHashLocal(wwIdx * 25.7 + floor(uTime * 60.0) * 1.1));
        gl_FragColor = vec4(gWwrSpawnVel, newLife);
        return;
      }
      gl_FragColor = vec4(0.0, 0.0, 0.0, life);
      return;
    }
    vec3 vel = wwVel.xyz;
    // Ballistic with air drag: gravity pulls the jet down and
    // the drag scales the whole velocity every step. Splash
    // flies the same gravity drag-free — the drag is spray's
    // own character.
    vel.y -= uGravity * uDelta * 9.8;
    vel *= max(0.0, 1.0 - 0.6 * uDelta);
    float spd = length(vel);
    if (spd > 350.0) vel *= 350.0 / spd;
    gl_FragColor = vec4(vel, life);
  }
`;

// ── Spray position pass ──
export const WWR_POS_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uWwPosTex;
  uniform sampler2D uWwVelTex;
  uniform sampler2D uWwVelOutTex;
  uniform float uDelta;
  uniform float uTime;
  varying vec2 vUv;
  ${WWR_SPAWN_GLSL}

  void main() {
    vec4 wwPos = texture2D(uWwPosTex, vUv);
    vec4 wwVelIn = texture2D(uWwVelTex, vUv);
    vec4 wwVel = texture2D(uWwVelOutTex, vUv);
    float wwIdx = floor(vUv.y * 64.0) * 64.0 + floor(vUv.x * 64.0);
    float age = wwPos.w;
    float life = wwVelIn.w;
    if (age >= life) {
      vec4 sp = findWwrSpawn(wwIdx, uTime);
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
    if (wwgFetch(uWw3PhiTex, wwgCellOfWorld(pos)).r < 0.0) {
      newAge = max(newAge, life);
    }
    gl_FragColor = vec4(pos, newAge);
  }
`;

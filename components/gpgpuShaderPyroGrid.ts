// Phase CA: Pyro grid solver shaders. The 3D grid is packed into a
// 2D atlas (one z slice per tile — layouts in lib/pyroGrid.ts) and
// stepped with the stable-fluids pipeline:
//
//   advect velocity -> advect scalar -> buoyancy + walls ->
//   scalar update (diffuse / cool / emit) -> divergence ->
//   Jacobi x N -> gradient subtraction
//
// Discretisation is the FLIP precedent's MAC-consistent pair
// (backward-difference divergence, forward-difference gradient),
// so div(grad p) is the compact 7-point Laplacian and no
// checkerboard mode appears. Sampling: cell-centre convention —
// cell i's centre is at grid position i, the valid range is
// [0, N-1] per axis, reads clamp to the edge cell. Trilinear
// interpolation uses hardware bilinear in x/y within a slice plus
// a manual mix across the two neighbouring slices; when float
// linear filtering is unavailable the shaders switch (uniform) to
// a manual 8-tap trilinear over exact texel fetches.
//
// All shaders early-out on the unused atlas tiles (96^3 packs 96
// slices into 100 tiles) so garbage can never accumulate there.

// The common block is composed from named pieces (Phase CB)
// so the fog fragment shader and the particle velocity shader
// can embed the sampling half — and only that half — under
// the same uniform names. PYRO_GRID_COMMON itself stays
// byte-identical to the Phase CA original; the test suite
// pins the composition.
export const PYRO_GRID_UNIFORMS = /* glsl */ `uniform float uGridN;
uniform vec2 uAtlasSize;
uniform vec2 uAtlasTiles;
uniform bool uManualTrilinear;
`;

export const PYRO_GRID_SAMPLING = /* glsl */ `vec2 pyroUvOfCell(vec3 cell) {
  vec2 tile = vec2(mod(cell.z, uAtlasTiles.x), floor(cell.z / uAtlasTiles.x));
  return (tile * uGridN + cell.xy + 0.5) / uAtlasSize;
}

vec3 pyroClampCell(vec3 c) {
  return clamp(c, vec3(0.0), vec3(uGridN - 1.0));
}

vec4 pyroFetch(sampler2D tex, vec3 cell) {
  return texture2D(tex, pyroUvOfCell(pyroClampCell(cell)));
}

vec4 pyroSample(sampler2D tex, vec3 p) {
  vec3 pc = clamp(p, vec3(0.0), vec3(uGridN - 1.0));
  vec3 b = floor(pc);
  vec3 f = pc - b;
  if (uManualTrilinear) {
    vec4 c000 = pyroFetch(tex, b);
    vec4 c100 = pyroFetch(tex, b + vec3(1.0, 0.0, 0.0));
    vec4 c010 = pyroFetch(tex, b + vec3(0.0, 1.0, 0.0));
    vec4 c110 = pyroFetch(tex, b + vec3(1.0, 1.0, 0.0));
    vec4 c001 = pyroFetch(tex, b + vec3(0.0, 0.0, 1.0));
    vec4 c101 = pyroFetch(tex, b + vec3(1.0, 0.0, 1.0));
    vec4 c011 = pyroFetch(tex, b + vec3(0.0, 1.0, 1.0));
    vec4 c111 = pyroFetch(tex, b + vec3(1.0, 1.0, 1.0));
    return mix(mix(mix(c000, c100, f.x), mix(c010, c110, f.x), f.y),
               mix(mix(c001, c101, f.x), mix(c011, c111, f.x), f.y), f.z);
  }
  float z1 = min(b.z + 1.0, uGridN - 1.0);
  vec2 tile0 = vec2(mod(b.z, uAtlasTiles.x), floor(b.z / uAtlasTiles.x));
  vec2 tile1 = vec2(mod(z1, uAtlasTiles.x), floor(z1 / uAtlasTiles.x));
  vec2 xy = pc.xy + 0.5;
  vec4 s0 = texture2D(tex, (tile0 * uGridN + xy) / uAtlasSize);
  vec4 s1 = texture2D(tex, (tile1 * uGridN + xy) / uAtlasSize);
  return mix(s0, s1, f.z);
}
`;

// World -> grid mapping (Phase CB), the GLSL twin of
// pyroGridCellOfWorld in lib/pyroGrid.ts: the domain is the
// cube centred on uPyroGridBounds.xyz with half-extent
// uPyroGridBounds.w (the particle bounce radius). Requires
// the PYRO_GRID_UNIFORMS names (uGridN) in scope.
export const PYRO_GRID_WORLD = /* glsl */ `uniform vec4 uPyroGridBounds;

vec3 pyroCellOfWorld(vec3 worldPos) {
  return ((worldPos - uPyroGridBounds.xyz) / (2.0 * uPyroGridBounds.w) + 0.5) * uGridN - 0.5;
}

float pyroDomainFade(vec3 cellPos) {
  vec3 d = min(cellPos, vec3(uGridN - 1.0) - cellPos);
  float m = min(d.x, min(d.y, d.z));
  return clamp(m + 0.5, 0.0, 1.0);
}
`;

export const PYRO_GRID_COMMON = /* glsl */ `
precision highp float;
${PYRO_GRID_UNIFORMS}varying vec2 vUv;

vec3 pyroCellOf(vec2 uv) {
  vec2 px = uv * uAtlasSize;
  vec2 tile = floor(px / uGridN);
  vec2 inTile = px - tile * uGridN;
  float z = tile.y * uAtlasTiles.x + tile.x;
  return vec3(floor(inTile), z);
}

${PYRO_GRID_SAMPLING}
// Closed-box walls: the normal velocity component at a domain
// face is zeroed (both signs — no through-flow and no suction).
// Applied after buoyancy and again after the projection, which
// would otherwise reopen the faces.
vec3 pyroApplyWalls(vec3 vel, vec3 cell) {
  if (cell.x <= 0.0 || cell.x >= uGridN - 1.0) vel.x = 0.0;
  if (cell.y <= 0.0 || cell.y >= uGridN - 1.0) vel.y = 0.0;
  if (cell.z <= 0.0 || cell.z >= uGridN - 1.0) vel.z = 0.0;
  return vel;
}
`;


// Shaping grammar (U2-5, V6): the shared shaping block of the
// authored primitives in lib/pyroShapes.ts — the weight law
// (signed distance + smoothstep falloff band, the texture kind
// modulated by its procedural value noise) used by both shaping
// consumers (the scalar update and the velocity shaping pass).
// The arithmetic is the GLSL twin of lib/pyroShapes.ts; the
// test-suite pins the pair. Requires PYRO_GRID_COMMON in scope
// (uGridN). At uShapeCount 0 every loop over these uniforms
// runs zero times.
export const PYRO_GRID_SHAPING_GLSL = /* glsl */ `uniform vec4 uShapeCenter[8];
uniform vec4 uShapeGeom[8];
uniform vec4 uShapeCurve[8];
uniform vec4 uShapeCurve2[8];
uniform vec4 uShapeParams[8];
uniform vec4 uShapeRates[8];
uniform vec4 uShapeVel[8];
uniform vec4 uShapeAxis[8];
uniform int uShapeCount;

float pyroShapeHash(vec3 lat, float seed) {
  return mod(lat.x * 157.0 + lat.y * 311.0 + lat.z * 379.0 + seed * 743.0, 1024.0) / 1024.0;
}

float pyroShapeNoise(vec3 cell, float freq, float seed) {
  vec3 q = cell / max(uGridN - 1.0, 1.0) * freq;
  vec3 b = floor(q);
  vec3 f = q - b;
  vec3 s = f * f * (3.0 - 2.0 * f);
  float v000 = pyroShapeHash(b, seed);
  float v100 = pyroShapeHash(b + vec3(1.0, 0.0, 0.0), seed);
  float v010 = pyroShapeHash(b + vec3(0.0, 1.0, 0.0), seed);
  float v110 = pyroShapeHash(b + vec3(1.0, 1.0, 0.0), seed);
  float v001 = pyroShapeHash(b + vec3(0.0, 0.0, 1.0), seed);
  float v101 = pyroShapeHash(b + vec3(1.0, 0.0, 1.0), seed);
  float v011 = pyroShapeHash(b + vec3(0.0, 1.0, 1.0), seed);
  float v111 = pyroShapeHash(b + vec3(1.0, 1.0, 1.0), seed);
  return mix(mix(mix(v000, v100, s.x), mix(v010, v110, s.x), s.y),
             mix(mix(v001, v101, s.x), mix(v011, v111, s.x), s.y), s.z);
}

float pyroSegDist(vec3 p, vec3 a, vec3 b) {
  vec3 pa = p - a;
  vec3 ba = b - a;
  float denom = dot(ba, ba);
  float h = denom > 1e-6 ? clamp(dot(pa, ba) / denom, 0.0, 1.0) : 0.0;
  return length(pa - ba * h);
}

float pyroShapeDist(int i, vec3 cell) {
  float kind = uShapeParams[i].x;
  vec3 c = uShapeCenter[i].xyz;
  float r = uShapeCenter[i].w;
  if (kind < 0.5) {
    return length(cell - c) - r;
  }
  if (kind < 1.5) {
    vec3 q = abs(cell - c) - uShapeGeom[i].xyz;
    return length(max(q, vec3(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
  }
  if (kind < 2.5) {
    float d = pyroSegDist(cell, c, uShapeGeom[i].xyz);
    d = min(d, pyroSegDist(cell, uShapeGeom[i].xyz, uShapeCurve[i].xyz));
    d = min(d, pyroSegDist(cell, uShapeCurve[i].xyz, uShapeCurve2[i].xyz));
    return d - r;
  }
  return length(cell - c) - r;
}

float pyroShapeWeight(int i, vec3 cell) {
  float f = max(uShapeParams[i].y, 0.001);
  float w = 1.0 - smoothstep(-f, f, pyroShapeDist(i, cell));
  if (uShapeParams[i].x > 2.5) {
    w *= pyroShapeNoise(cell, uShapeVel[i].w, uShapeAxis[i].w);
  }
  return w;
}
`;

export const PYRO_GRID_ADVECT_VEL_FRAG = /* glsl */ `
${PYRO_GRID_COMMON}
uniform sampler2D uVelIn;
uniform float uDelta;
uniform float uMaxSpeed;
void main() {
  vec3 cell = pyroCellOf(vUv);
  if (cell.z >= uGridN) { gl_FragColor = vec4(0.0); return; }
  vec3 vel = pyroFetch(uVelIn, cell).xyz;
  vec3 back = cell - vel * uDelta;
  vec3 adv = pyroSample(uVelIn, back).xyz;
  gl_FragColor = vec4(clamp(adv, vec3(-uMaxSpeed), vec3(uMaxSpeed)), 1.0);
}
`;

export const PYRO_GRID_ADVECT_SCALAR_FRAG = /* glsl */ `
${PYRO_GRID_COMMON}
uniform sampler2D uScalarIn;
uniform sampler2D uVelIn;
uniform float uDelta;
void main() {
  vec3 cell = pyroCellOf(vUv);
  if (cell.z >= uGridN) { gl_FragColor = vec4(0.0); return; }
  // Backtraced with the current (pre-advection) velocity field;
  // the pass runner orders velocity advection after this so both
  // fields advect through the same velocity.
  vec3 vel = pyroFetch(uVelIn, cell).xyz;
  vec3 back = cell - vel * uDelta;
  gl_FragColor = pyroSample(uScalarIn, back);
}
`;

export const PYRO_GRID_FORCES_VEL_FRAG = /* glsl */ `
${PYRO_GRID_COMMON}
uniform sampler2D uVelIn;
uniform sampler2D uScalarIn;
uniform float uDelta;
uniform float uBuoyancy;
uniform float uBuoyAccel;
uniform float uDensityWeight;
uniform float uMaxSpeed;
void main() {
  vec3 cell = pyroCellOf(vUv);
  if (cell.z >= uGridN) { gl_FragColor = vec4(0.0); return; }
  vec3 vel = pyroFetch(uVelIn, cell).xyz;
  vec4 sc = pyroFetch(uScalarIn, cell);
  // Buoyancy in cell units (see lib/pyroGrid.ts): hot scalar
  // rises, dense scalar sinks (density weight is 0 this round).
  vel.y += uDelta * (uBuoyancy * sc.g - uDensityWeight * sc.r) * uBuoyAccel;
  vel = pyroApplyWalls(vel, cell);
  gl_FragColor = vec4(clamp(vel, vec3(-uMaxSpeed), vec3(uMaxSpeed)), 1.0);
}
`;

export const PYRO_GRID_SCALAR_UPDATE_FRAG = /* glsl */ `
${PYRO_GRID_COMMON}
${PYRO_GRID_SHAPING_GLSL}
uniform sampler2D uScalarIn;
uniform float uDelta;
uniform float uDiffuse;
uniform float uTempDiffuse;
uniform float uCooling;
uniform float uTempCoolRate;
uniform float uRadiativeCooling;
uniform float uRadiativeCoolRate;
uniform float uDensityDecayRate;
uniform float uEmitTempRate;
uniform vec4 uSources[8];
uniform vec3 uSourceRates[8];
uniform int uSourceCount;
uniform float uFuelRate;
uniform float uFuelEmit;
uniform float uFuelReactionK;
uniform float uFuelHeat;
uniform float uIgniteLo;
uniform float uIgniteHi;
uniform float uTempMax;
uniform sampler2D uSpeciesIn;
uniform float uSpeciesEnabled;
uniform float uCombustionStoich;
void main() {
  vec3 cell = pyroCellOf(vUv);
  if (cell.z >= uGridN) { gl_FragColor = vec4(0.0); return; }
  vec4 s = pyroFetch(uScalarIn, cell);
  // Explicit diffusion (coefficient <= 1/6 keeps it stable).
  vec4 lap = pyroFetch(uScalarIn, cell + vec3(1.0, 0.0, 0.0))
           + pyroFetch(uScalarIn, cell - vec3(1.0, 0.0, 0.0))
           + pyroFetch(uScalarIn, cell + vec3(0.0, 1.0, 0.0))
           + pyroFetch(uScalarIn, cell - vec3(0.0, 1.0, 0.0))
           + pyroFetch(uScalarIn, cell + vec3(0.0, 0.0, 1.0))
           + pyroFetch(uScalarIn, cell - vec3(0.0, 0.0, 1.0))
           - 6.0 * s;
  // Heat conduction (V4): the temperature channel (g) conducts
  // with its own coefficient uTempDiffuse; density / fuel /
  // spare keep the shared uDiffuse. At the shipped default the
  // two coefficients are equal, so this is term-for-term the
  // shipped diffusion.
  s += vec4(uDiffuse, uTempDiffuse, uDiffuse, uDiffuse) * lap;
  // Radiative cooling (WP23 V5): the Stefan-Boltzmann step of
  // the combined cooling grammar (lib/pyroGrid.ts,
  // pyroGridCoolTemperatureCombined) runs first — at ambient 0
  // its closed form is T / cbrt(1 + 3 * rate * T^3 * dt). The
  // step is cooling-only and guarded exactly like the
  // combustion block below: at uRadiativeCooling 0 it is
  // skipped, so the shipped exponential is bit-identical.
  if (uRadiativeCooling > 0.0 && s.g > 0.0) {
    float radiativeRate = uRadiativeCooling * uRadiativeCoolRate;
    s.g = s.g / pow(1.0 + 3.0 * radiativeRate * s.g * s.g * s.g * uDelta, 1.0 / 3.0);
  }
  // Exponential cooling (temperature) and decay (density).
  s.g *= exp(-uCooling * uTempCoolRate * uDelta);
  s.r *= exp(-uDensityDecayRate * uDelta);
  // Combustion (Phase CB, sub-phase 8): the fuel field rides the
  // spare b channel. Where the cooled temperature crosses the
  // ignition window, fuel burns at a rate proportional to the
  // fuel present — the burn is bounded by the fuel itself — and
  // releases heat, with the temperature capped so the reaction
  // cannot run away. The reaction runs before this step's
  // emission, so fresh fuel starts burning next step. At fuel
  // rate 0 the burn is exactly 0 and no fuel is emitted below:
  // the channel stays zero by construction.
  float burn = 0.0;
  if (uFuelRate > 0.0 && s.b > 0.0) {
    float ignite = smoothstep(uIgniteLo, uIgniteHi, s.g);
    burn = min(s.b, uFuelRate * uFuelReactionK * ignite * s.b * uDelta);
    // Species wiring (U2-3): with the species atlas live, the
    // burn is also capped by the oxidizer present (burn <=
    // oxidizer / stoich — the lib model's starvation rule).
    if (uSpeciesEnabled > 0.0 && uCombustionStoich > 0.0) {
      float oxidizer = pyroFetch(uSpeciesIn, cell).r;
      burn = min(burn, oxidizer / uCombustionStoich);
    }
    s.b -= burn;
    s.g = min(s.g + burn * uFuelHeat, uTempMax);
  }
  // Species wiring (U2-3): the burn is published in the spare a
  // channel for the species-update pass, which applies the same
  // burn to the species field. The write is unconditional on
  // species steps — a cell that did not burn publishes exactly
  // 0, so no stale burn can survive advection / diffusion into
  // the species update. At uSpeciesEnabled 0 the channel is
  // never written and this pass is the shipped arithmetic.
  if (uSpeciesEnabled > 0.0) {
    s.a = burn;
  }
  // Sources (WP23 smoke rows): the authored source list
  // (lib/pyroSources.ts) supplies up to 8 spheres — centre and
  // radius in cells in uSources, density rate / emit temperature
  // / fuel factor in uSourceRates. With the list inactive the
  // runner supplies exactly one source, the legacy floor-centre
  // sphere with the config-driven amounts, so this loop reduces
  // term for term to the shipped single source.
  for (int i = 0; i < 8; i++) {
    if (i >= uSourceCount) break;
    vec4 src = uSources[i];
    vec3 rates = uSourceRates[i];
    float w = clamp(1.0 - length(cell - src.xyz) / src.w, 0.0, 1.0);
    w = w * w * (3.0 - 2.0 * w);
    if (w > 0.0) {
      s.r += rates.x * w * uDelta;
      s.g += (rates.y - s.g) * min(1.0, w * uDelta * uEmitTempRate);
      s.b += uFuelRate * uFuelEmit * rates.z * w * uDelta;
    }
  }
  // --- shaping grammar (U2-5) begin
  // Shaping grammar (U2-5, V6): the authored primitives
  // (lib/pyroShapes.ts) act on the scalars after emission —
  // signed density / fuel rates (a negative rate removes) and
  // a temperature relaxation toward the authored target. The
  // a channel is not touched here (it is the species burn
  // hand-off). At uShapeCount 0 the loop body never runs and
  // this pass is the shipped arithmetic.
  for (int i = 0; i < 8; i++) {
    if (i >= uShapeCount) break;
    float w = pyroShapeWeight(i, cell);
    if (w > 0.0) {
      vec4 rates = uShapeRates[i];
      s.r += rates.x * w * uDelta;
      s.g += (rates.z - s.g) * min(1.0, w * rates.y * uDelta);
      s.b = max(s.b + rates.w * w * uDelta, 0.0);
    }
  }
  // --- shaping grammar (U2-5) end
  // Density / temperature never go negative; the spare b
  // channel holds the fuel. The spare a channel stays zero by
  // construction (diffusion of zeros) — except on species steps
  // (U2-3), where the combustion block above rewrote it with
  // this step's burn for the species-update pass; it is read
  // only by that pass and rewritten every species step.
  s.r = max(s.r, 0.0);
  s.g = max(s.g, 0.0);
  gl_FragColor = s;
}
`;

// Species update (U2-3): the species atlas's own update pass —
// the partner of the scalar update's species block. It reads
// the advected species field and the post-update scalar field
// (whose spare a channel carries this step's burn, computed
// once by the scalar update with the oxidizer cap applied) and
// applies exactly that burn to the species bookkeeping:
// oxidizer -= stoich * burn (floored at 0), product +=
// productYield * burn, then the oxidizer relaxes toward the
// ambient level at the replenish rate (rate 0 = closed cell,
// the shipped default). The species diffuse with the scalar
// coefficient first, mirroring the scalar update's order
// (diffuse, then react). The lib twin is
// pyroGridSpeciesApplyBurn in lib/pyroGrid.ts; the test suite
// pins the pair. Runs only on steps where the species key is
// on.
export const PYRO_GRID_SPECIES_UPDATE_FRAG = /* glsl */ `
${PYRO_GRID_COMMON}
uniform sampler2D uSpeciesIn;
uniform sampler2D uScalarIn;
uniform float uDelta;
uniform float uDiffuse;
uniform float uCombustionStoich;
uniform float uProductYield;
uniform float uOxidizerAmbient;
uniform float uOxidizerReplenish;
void main() {
  vec3 cell = pyroCellOf(vUv);
  if (cell.z >= uGridN) { gl_FragColor = vec4(0.0); return; }
  vec4 sp = pyroFetch(uSpeciesIn, cell);
  // Explicit diffusion, the scalar update's coefficient and form.
  vec4 lap = pyroFetch(uSpeciesIn, cell + vec3(1.0, 0.0, 0.0))
           + pyroFetch(uSpeciesIn, cell - vec3(1.0, 0.0, 0.0))
           + pyroFetch(uSpeciesIn, cell + vec3(0.0, 1.0, 0.0))
           + pyroFetch(uSpeciesIn, cell - vec3(0.0, 1.0, 0.0))
           + pyroFetch(uSpeciesIn, cell + vec3(0.0, 0.0, 1.0))
           + pyroFetch(uSpeciesIn, cell - vec3(0.0, 0.0, 1.0))
           - 6.0 * sp;
  sp += uDiffuse * lap;
  float burn = pyroFetch(uScalarIn, cell).a;
  float oxidizer = max(sp.r - burn * uCombustionStoich, 0.0);
  float product = sp.g + burn * uProductYield;
  if (uOxidizerReplenish > 0.0 && oxidizer < uOxidizerAmbient) {
    oxidizer += (uOxidizerAmbient - oxidizer) * min(1.0, uOxidizerReplenish * uDelta);
  }
  // Spare channels stay zero by construction (diffusion of zeros).
  gl_FragColor = vec4(oxidizer, product, 0.0, 0.0);
}
`;

export const PYRO_GRID_DIVERGENCE_FRAG = /* glsl */ `
${PYRO_GRID_COMMON}
uniform sampler2D uVelIn;
void main() {
  vec3 cell = pyroCellOf(vUv);
  if (cell.z >= uGridN) { gl_FragColor = vec4(0.0); return; }
  // Backward differences — the MAC-consistent partner of the
  // forward-difference gradient in the subtraction shader.
  vec3 vC = pyroFetch(uVelIn, cell).xyz;
  float div = (vC.x - pyroFetch(uVelIn, cell - vec3(1.0, 0.0, 0.0)).x)
            + (vC.y - pyroFetch(uVelIn, cell - vec3(0.0, 1.0, 0.0)).y)
            + (vC.z - pyroFetch(uVelIn, cell - vec3(0.0, 0.0, 1.0)).z);
  gl_FragColor = vec4(div, 0.0, 0.0, 1.0);
}
`;

export const PYRO_GRID_JACOBI_FRAG = /* glsl */ `
${PYRO_GRID_COMMON}
uniform sampler2D uPresIn;
uniform sampler2D uDivTex;
void main() {
  vec3 cell = pyroCellOf(vUv);
  if (cell.z >= uGridN) { gl_FragColor = vec4(0.0); return; }
  float div = pyroFetch(uDivTex, cell).r;
  float sum = pyroFetch(uPresIn, cell + vec3(1.0, 0.0, 0.0)).r
            + pyroFetch(uPresIn, cell - vec3(1.0, 0.0, 0.0)).r
            + pyroFetch(uPresIn, cell + vec3(0.0, 1.0, 0.0)).r
            + pyroFetch(uPresIn, cell - vec3(0.0, 1.0, 0.0)).r
            + pyroFetch(uPresIn, cell + vec3(0.0, 0.0, 1.0)).r
            + pyroFetch(uPresIn, cell - vec3(0.0, 0.0, 1.0)).r;
  float p = (sum - div) / 6.0;
  gl_FragColor = vec4(p, 0.0, 0.0, 1.0);
}
`;

export const PYRO_GRID_SUBTRACT_FRAG = /* glsl */ `
${PYRO_GRID_COMMON}
uniform sampler2D uVelIn;
uniform sampler2D uPresTex;
uniform float uMaxSpeed;
void main() {
  vec3 cell = pyroCellOf(vUv);
  if (cell.z >= uGridN) { gl_FragColor = vec4(0.0); return; }
  vec3 vel = pyroFetch(uVelIn, cell).xyz;
  // Forward differences — the MAC-consistent partner of the
  // backward-difference divergence.
  float pC = pyroFetch(uPresTex, cell).r;
  vel.x -= pyroFetch(uPresTex, cell + vec3(1.0, 0.0, 0.0)).r - pC;
  vel.y -= pyroFetch(uPresTex, cell + vec3(0.0, 1.0, 0.0)).r - pC;
  vel.z -= pyroFetch(uPresTex, cell + vec3(0.0, 0.0, 1.0)).r - pC;
  vel = pyroApplyWalls(vel, cell);
  gl_FragColor = vec4(clamp(vel, vec3(-uMaxSpeed), vec3(uMaxSpeed)), 1.0);
}
`;

// Vorticity confinement V1 (Phase CB, sub-phase 7): the curl of
// the velocity field, central differences on the collocated grid
// (cell spacing 1), stored as rgb = curl, a = |curl| so the
// confinement pass and the gate's enstrophy readback share one
// field. Runs only on steps where epsilon > 0.
export const PYRO_GRID_CURL_FRAG = /* glsl */ `
${PYRO_GRID_COMMON}
uniform sampler2D uVelIn;
void main() {
  vec3 cell = pyroCellOf(vUv);
  if (cell.z >= uGridN) { gl_FragColor = vec4(0.0); return; }
  float duz_dy = (pyroFetch(uVelIn, cell + vec3(0.0, 1.0, 0.0)).z - pyroFetch(uVelIn, cell - vec3(0.0, 1.0, 0.0)).z) * 0.5;
  float duy_dz = (pyroFetch(uVelIn, cell + vec3(0.0, 0.0, 1.0)).y - pyroFetch(uVelIn, cell - vec3(0.0, 0.0, 1.0)).y) * 0.5;
  float dux_dz = (pyroFetch(uVelIn, cell + vec3(0.0, 0.0, 1.0)).x - pyroFetch(uVelIn, cell - vec3(0.0, 0.0, 1.0)).x) * 0.5;
  float duz_dx = (pyroFetch(uVelIn, cell + vec3(1.0, 0.0, 0.0)).z - pyroFetch(uVelIn, cell - vec3(1.0, 0.0, 0.0)).z) * 0.5;
  float duy_dx = (pyroFetch(uVelIn, cell + vec3(1.0, 0.0, 0.0)).y - pyroFetch(uVelIn, cell - vec3(1.0, 0.0, 0.0)).y) * 0.5;
  float dux_dy = (pyroFetch(uVelIn, cell + vec3(0.0, 1.0, 0.0)).x - pyroFetch(uVelIn, cell - vec3(0.0, 1.0, 0.0)).x) * 0.5;
  vec3 w = vec3(duz_dy - duy_dz, dux_dz - duz_dx, duy_dx - dux_dy);
  gl_FragColor = vec4(w, length(w));
}
`;

// Vorticity confinement V2 (Phase CB, sub-phase 7): the Fedkiw
// confinement force F = epsilon * h * (N x w), with h = 1 cell,
// N = grad|w| / |grad|w||, integrated as vel += F * dt, then the
// same wall treatment and speed clamp as the other velocity
// writers. Where the curl magnitude is flat (gradient ~ 0) the
// direction is undefined and the force is exactly zero.
export const PYRO_GRID_VORTICITY_FORCE_FRAG = /* glsl */ `
${PYRO_GRID_COMMON}
uniform sampler2D uVelIn;
uniform sampler2D uCurlIn;
uniform float uDelta;
uniform float uEpsilon;
uniform float uMaxSpeed;
void main() {
  vec3 cell = pyroCellOf(vUv);
  if (cell.z >= uGridN) { gl_FragColor = vec4(0.0); return; }
  vec3 vel = pyroFetch(uVelIn, cell).xyz;
  vec3 eta = vec3(
    pyroFetch(uCurlIn, cell + vec3(1.0, 0.0, 0.0)).w - pyroFetch(uCurlIn, cell - vec3(1.0, 0.0, 0.0)).w,
    pyroFetch(uCurlIn, cell + vec3(0.0, 1.0, 0.0)).w - pyroFetch(uCurlIn, cell - vec3(0.0, 1.0, 0.0)).w,
    pyroFetch(uCurlIn, cell + vec3(0.0, 0.0, 1.0)).w - pyroFetch(uCurlIn, cell - vec3(0.0, 0.0, 1.0)).w
  ) * 0.5;
  float etaLen = length(eta);
  if (etaLen > 1e-6) {
    vec3 w = pyroFetch(uCurlIn, cell).xyz;
    vel += uEpsilon * cross(eta / etaLen, w) * uDelta;
  }
  vel = pyroApplyWalls(vel, cell);
  gl_FragColor = vec4(clamp(vel, vec3(-uMaxSpeed), vec3(uMaxSpeed)), 1.0);
}
`;

// Velocity shaping (U2-5, V6): the authored primitives relax
// the velocity toward their targets — the directional drive
// plus the solid-body swirl term — inside their falloff
// weight. Runs as its own pass after the forces, only on steps
// where the shaping list is active. Same wall treatment and
// speed clamp as the other velocity writers.
// Uprez (U7-4 V9): the post-solve detail stage. The fragment
// renders the FINE atlas (the PYRO_GRID_COMMON uniforms describe
// it), reads the solved COARSE scalar atlas through the coarse
// twins below (their own uniform set, mirroring pyroFetch /
// pyroSample under the coarse atlas), and writes
//   transfer * (1 + strength * clamp(D - K, -1, 1))
// where D is the deterministic detail field (lib/pyroUprez.ts
// pyroUprezDetailNoise — the same arithmetic; the octave table
// is PYRO_UPREZ_OCTAVES) and K is the detail's per-coarse-cell
// mean, fetched from the mean texture the runner packs with
// pyroUprezDetailMeanAtlasData. The detail takes NO time or
// frame input (V9-5): a still field yields a still detail, and
// the seed alone selects it (V9-6). At strength 0 the factor is
// exactly 1 and the output is the pure transfer (V9-3).
export const PYRO_GRID_UPREZ_FRAG = /* glsl */ `
${PYRO_GRID_COMMON}
uniform sampler2D uScalarIn;
uniform sampler2D uDetailMeanIn;
uniform float uStrength;
uniform float uSeed;
uniform float uCoarseN;
uniform vec2 uCoarseAtlasSize;
uniform vec2 uCoarseAtlasTiles;
uniform bool uCoarseManualTrilinear;

vec2 pyroCoarseUvOfCell(vec3 cell) {
  vec2 tile = vec2(mod(cell.z, uCoarseAtlasTiles.x), floor(cell.z / uCoarseAtlasTiles.x));
  return (tile * uCoarseN + cell.xy + 0.5) / uCoarseAtlasSize;
}

vec3 pyroClampCoarseCell(vec3 c) {
  return clamp(c, vec3(0.0), vec3(uCoarseN - 1.0));
}

vec4 pyroCoarseFetch(sampler2D tex, vec3 cell) {
  return texture2D(tex, pyroCoarseUvOfCell(pyroClampCoarseCell(cell)));
}

vec4 pyroCoarseSample(sampler2D tex, vec3 p) {
  vec3 pc = clamp(p, vec3(0.0), vec3(uCoarseN - 1.0));
  vec3 b = floor(pc);
  vec3 f = pc - b;
  if (uCoarseManualTrilinear) {
    vec4 c000 = pyroCoarseFetch(tex, b);
    vec4 c100 = pyroCoarseFetch(tex, b + vec3(1.0, 0.0, 0.0));
    vec4 c010 = pyroCoarseFetch(tex, b + vec3(0.0, 1.0, 0.0));
    vec4 c110 = pyroCoarseFetch(tex, b + vec3(1.0, 1.0, 0.0));
    vec4 c001 = pyroCoarseFetch(tex, b + vec3(0.0, 0.0, 1.0));
    vec4 c101 = pyroCoarseFetch(tex, b + vec3(1.0, 0.0, 1.0));
    vec4 c011 = pyroCoarseFetch(tex, b + vec3(0.0, 1.0, 1.0));
    vec4 c111 = pyroCoarseFetch(tex, b + vec3(1.0, 1.0, 1.0));
    return mix(mix(mix(c000, c100, f.x), mix(c010, c110, f.x), f.y),
               mix(mix(c001, c101, f.x), mix(c011, c111, f.x), f.y), f.z);
  }
  float z1 = min(b.z + 1.0, uCoarseN - 1.0);
  vec2 tile0 = vec2(mod(b.z, uCoarseAtlasTiles.x), floor(b.z / uCoarseAtlasTiles.x));
  vec2 tile1 = vec2(mod(z1, uCoarseAtlasTiles.x), floor(z1 / uCoarseAtlasTiles.x));
  vec2 xy = pc.xy + 0.5;
  vec4 s0 = texture2D(tex, (tile0 * uCoarseN + xy) / uCoarseAtlasSize);
  vec4 s1 = texture2D(tex, (tile1 * uCoarseN + xy) / uCoarseAtlasSize);
  return mix(s0, s1, f.z);
}

float pyroUprezHash(vec3 lat, float seed) {
  return mod(lat.x * 157.0 + lat.y * 311.0 + lat.z * 379.0 + seed * 743.0, 1024.0) / 1024.0;
}

float pyroUprezNoise(vec3 u, float wavelength, float seed) {
  vec3 q = u / wavelength;
  vec3 b = floor(q);
  vec3 f = q - b;
  vec3 s = f * f * (3.0 - 2.0 * f);
  float v000 = pyroUprezHash(b, seed);
  float v100 = pyroUprezHash(b + vec3(1.0, 0.0, 0.0), seed);
  float v010 = pyroUprezHash(b + vec3(0.0, 1.0, 0.0), seed);
  float v110 = pyroUprezHash(b + vec3(1.0, 1.0, 0.0), seed);
  float v001 = pyroUprezHash(b + vec3(0.0, 0.0, 1.0), seed);
  float v101 = pyroUprezHash(b + vec3(1.0, 0.0, 1.0), seed);
  float v011 = pyroUprezHash(b + vec3(0.0, 1.0, 1.0), seed);
  float v111 = pyroUprezHash(b + vec3(1.0, 1.0, 1.0), seed);
  return mix(mix(mix(v000, v100, s.x), mix(v010, v110, s.x), s.y),
             mix(mix(v001, v101, s.x), mix(v011, v111, s.x), s.y), s.z);
}

float pyroUprezDetailNoise(vec3 u, float seed) {
  float d = 0.0;
  d += 0.3 * (2.0 * pyroUprezNoise(u, 1.0, seed + 101.0) - 1.0);
  d += 0.2 * (2.0 * pyroUprezNoise(u, 0.5, seed + 202.0) - 1.0);
  d += 0.16 * (2.0 * pyroUprezNoise(u, 0.25, seed + 303.0) - 1.0);
  return d;
}

void main() {
  vec3 cell = pyroCellOf(vUv);
  if (cell.z >= uGridN) { gl_FragColor = vec4(0.0); return; }
  // The fine cell centre in coarse-cell units; the coarse
  // sample position in the cell-centre convention is u - 0.5,
  // and the parent coarse cell is floor(u) — the lib transfer's
  // own arithmetic (lib/pyroUprez.ts).
  vec3 u = (cell + 0.5) * (uCoarseN / uGridN);
  vec4 t = pyroCoarseSample(uScalarIn, u - 0.5);
  float d = pyroUprezDetailNoise(u, uSeed);
  float k = pyroCoarseFetch(uDetailMeanIn, floor(u)).r;
  float detail = clamp(d - k, -1.0, 1.0);
  gl_FragColor = t * (1.0 + uStrength * detail);
}
`;

export const PYRO_GRID_SHAPE_VEL_FRAG = /* glsl */ `
${PYRO_GRID_COMMON}
uniform sampler2D uVelIn;
uniform float uDelta;
uniform float uMaxSpeed;
${PYRO_GRID_SHAPING_GLSL}
void main() {
  vec3 cell = pyroCellOf(vUv);
  if (cell.z >= uGridN) { gl_FragColor = vec4(0.0); return; }
  vec3 vel = pyroFetch(uVelIn, cell).xyz;
  for (int i = 0; i < 8; i++) {
    if (i >= uShapeCount) break;
    float w = pyroShapeWeight(i, cell);
    if (w > 0.0) {
      vec3 target = uShapeVel[i].xyz + uShapeParams[i].w * cross(uShapeAxis[i].xyz, cell - uShapeCenter[i].xyz);
      float k = min(1.0, w * uShapeParams[i].z * uDelta);
      vel += (target - vel) * k;
    }
  }
  vel = pyroApplyWalls(vel, cell);
  gl_FragColor = vec4(clamp(vel, vec3(-uMaxSpeed), vec3(uMaxSpeed)), 1.0);
}
`;

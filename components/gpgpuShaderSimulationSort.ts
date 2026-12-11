// ── Sort: depth computation (stores uvX, uvY, viewZ per particle) ──
export const SORT_DEPTH_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform mat4 uViewMatrix;
  varying vec2 vUv;
  void main() {
    vec3 pos = texture2D(uPosTex, vUv).xyz;
    float viewZ = -(uViewMatrix * vec4(pos, 1.0)).z;
    gl_FragColor = vec4(vUv.x, vUv.y, viewZ, 1.0);
  }
`;

// ── Splat columns depth (Layer 1 WP7 Phase C3): the depth
// stage of the depth sort for the independent splat column
// data (lib/gpgpuSplatColumns.ts). The payload grid side
// (ceil(√N)) is a power of two only by luck, and the bitonic
// network below totally orders pow2 grids only, so the
// columns sort runs on its own grid of side uSortTexSizeF
// (the smallest pow2 ≥ the payload side). Slot k of the sort
// grid maps to payload texel k: the entry samples the centre
// texture at the PAYLOAD uv and writes that uv (not the sort
// grid's), so the splat vertex consumes the sort texture in
// exactly the pool form. Slots at or past uSplatCountF write
// the pad depth (SPLAT_COLUMNS_PAD_VIEW_Z in the lib twin),
// sorting to the tail of the far-to-near order — the first
// `count` slots are precisely the real splats. Driven by
// runDepthSortPass like the stock depth material (it writes
// uPosTex / uViewMatrix); the three grid uniforms are baked
// at material creation.
//
// The slot -> payload-texel decomposition in the shader is
// INTEGER arithmetic. The float form (mod / floor of
// k / uPayloadTexSizeF) mis-evaluated on the AMD/Metal path
// for k = 3 at payload side 3: the quotient 3/3 came back a
// hair below 1, floor gave 0 and mod gave 3, so slot 3
// stored the payload uv (1.1667, 0.1667) instead of
// (0.1667, 0.5) and payload texel 3 was never consumed
// (GS-15 condition 1, component C; originating stage
// determined 2026-12-06). Integer division and modulo are
// exact on every path, and agree with the float form
// wherever the float form happened to be exact, so the
// paths that were already correct are unchanged.
export const SPLAT_COLUMNS_SORT_DEPTH_FRAG = /* glsl */ `
  precision highp float;
  precision highp int;
  uniform sampler2D uPosTex;
  uniform mat4 uViewMatrix;
  uniform float uSortTexSizeF;
  uniform float uPayloadTexSizeF;
  uniform float uSplatCountF;
  varying vec2 vUv;
  void main() {
    int sortSize = int(uSortTexSizeF + 0.5);
    int k = int(floor(vUv.y * uSortTexSizeF)) * sortSize + int(floor(vUv.x * uSortTexSizeF));
    if (k >= int(uSplatCountF + 0.5)) {
      gl_FragColor = vec4(0.0, 0.0, -1.0e18, 1.0);
      return;
    }
    int payloadSize = int(uPayloadTexSizeF + 0.5);
    vec2 payloadUv = (vec2(k % payloadSize, k / payloadSize) + 0.5) / uPayloadTexSizeF;
    vec3 pos = texture2D(uPosTex, payloadUv).xyz;
    float viewZ = -(uViewMatrix * vec4(pos, 1.0)).z;
    gl_FragColor = vec4(payloadUv.x, payloadUv.y, viewZ, 1.0);
  }
`;

// ── Grains cell key (Phase 19 fix2): per-texel spatial cell key ──
// Writes the SORT_DEPTH payload layout (uv.x, uv.y, key, 1) so
// the bitonic pass above sorts the pool by cell key unchanged.
// The grid is resolved CPU-side (lib/gpgpuGrains.ts
// grainsCellGrid): origin = -(bounceRadius x 1.05 + gd), cell
// size >= gd, every dim <= 256 so the key stays below 2^24 and
// is exact in float32. Cell coords clamp into the grid — a
// monotone contraction, so clamping can only add candidates,
// never lose a true neighbour (the consumers' distance test is
// the exact brute-force one).
export const GRAINS_CELL_KEY_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPosTex;
  uniform float uGrainsCellOrigin;
  uniform float uGrainsCellSize;
  uniform vec3  uGrainsCellDims;
  varying vec2 vUv;
  void main() {
    vec3 pos = texture2D(uPosTex, vUv).xyz;
    vec3 cell = clamp(floor((pos - uGrainsCellOrigin) / uGrainsCellSize), vec3(0.0), uGrainsCellDims - vec3(1.0));
    float key = (cell.x * uGrainsCellDims.y + cell.y) * uGrainsCellDims.z + cell.z;
    gl_FragColor = vec4(vUv.x, vUv.y, key, 1.0);
  }
`;

// ── Sort repair: rekey (PERF31) ──
// The progressive repair's replacement for the depth stage:
// instead of rebuilding the entry list in identity order, it
// walks the PREVIOUS frame's sorted texture and recomputes
// each entry's viewZ from the current position texture and
// view matrix, keeping the previous order. The entry multiset
// afterwards is exactly the one SORT_DEPTH_FRAG would have
// produced this frame (same formula, same positions) — only
// the order differs, and the repair stages + exact inversion
// check in runDepthSortPassProgressive are responsible for
// restoring (or proving) the sorted order.
export const SORT_REKEY_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPrevSortTex;
  uniform sampler2D uPosTex;
  uniform mat4 uViewMatrix;
  varying vec2 vUv;
  void main() {
    vec4 prev = texture2D(uPrevSortTex, vUv);
    vec3 pos = texture2D(uPosTex, prev.xy).xyz;
    float viewZ = -(uViewMatrix * vec4(pos, 1.0)).z;
    gl_FragColor = vec4(prev.x, prev.y, viewZ, 1.0);
  }
`;

// ── Sort repair: odd-even transposition step (PERF31) ──
// One distance-1 compare-exchange pass in a uniform
// descending direction (the larger key belongs at the
// smaller index). uShift selects the pair alignment: 0 pairs
// (0,1),(2,3),... and 1 pairs (1,2),(3,4),... with the edge
// elements keeping their values. A round is one pass of
// each alignment; a round provably reduces every element's
// rank displacement by at least one, and a swap happens
// only for an inverted pair, so every swap strictly
// reduces the total inversion count. This — not the bitonic tail stages,
// whose alternating block directions assume bitonic inputs
// and leave local disorder unrepaired — is the repair the
// progressive driver runs (lib/gpgpuSortRepair.ts).
export const SORT_REPAIR_STEP_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uSortIn;
  uniform float uTexSizeF;
  uniform float uShift;
  varying vec2 vUv;
  void main() {
    float fw = uTexSizeF;
    float ix = floor(vUv.x * fw);
    float iy = floor(vUv.y * fw);
    float i = iy * fw + ix;
    float odd = mod(i, 2.0);
    float l;
    if (uShift < 0.5) {
      l = i + (odd < 0.5 ? 1.0 : -1.0);
    } else {
      l = i + (odd > 0.5 ? 1.0 : -1.0);
    }
    if (l < 0.0 || l >= fw * fw) { gl_FragColor = texture2D(uSortIn, vUv); return; }
    vec2 partnerUv = (vec2(mod(l, fw), floor(l / fw)) + 0.5) / fw;
    vec4 myData = texture2D(uSortIn, vUv);
    vec4 partnerData = texture2D(uSortIn, partnerUv);
    bool shouldSwap = i < l ? (myData.z < partnerData.z) : (myData.z > partnerData.z);
    gl_FragColor = shouldSwap ? partnerData : myData;
  }
`;

// ── Sort repair: adjacent-inversion flag (PERF31) ──
// One flag per element: 1.0 when this element's key is
// smaller than its linear successor's — a violation of the
// descending (far-first) order the bitonic network produces.
// A sequence is sorted descending iff every flag is 0, so
// the summed flags (SORT_REDUCE_FRAG) are an exact inversion
// count, not a sample.
export const SORT_CHECK_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uSortTex;
  uniform float uTexSizeF;
  varying vec2 vUv;
  void main() {
    float fw = uTexSizeF;
    float ix = floor(vUv.x * fw);
    float iy = floor(vUv.y * fw);
    float i = iy * fw + ix;
    float flag = 0.0;
    if (i + 1.0 < fw * fw) {
      float ni = i + 1.0;
      vec2 nextUv = (vec2(mod(ni, fw), floor(ni / fw)) + 0.5) / fw;
      float myDepth = texture2D(uSortTex, vUv).z;
      float nextDepth = texture2D(uSortTex, nextUv).z;
      flag = myDepth < nextDepth ? 1.0 : 0.0;
    }
    gl_FragColor = vec4(flag, 0.0, 0.0, 1.0);
  }
`;

// ── Sort repair: 2x2 sum reduction (PERF31) ──
// One pass halves the side; the driver chains it from the
// flag texture down to 1x1 (planInversionCheckSizes in
// lib/gpgpuSortRepair.ts). Counts stay far below 2^24, so
// every partial sum is exact in float32.
export const SORT_REDUCE_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uInTex;
  uniform float uInSizeF;
  varying vec2 vUv;
  void main() {
    vec2 base = floor(vUv * (uInSizeF * 0.5)) * 2.0;
    float s = 0.0;
    s += texture2D(uInTex, (base + vec2(0.5, 0.5)) / uInSizeF).r;
    s += texture2D(uInTex, (base + vec2(1.5, 0.5)) / uInSizeF).r;
    s += texture2D(uInTex, (base + vec2(0.5, 1.5)) / uInSizeF).r;
    s += texture2D(uInTex, (base + vec2(1.5, 1.5)) / uInSizeF).r;
    gl_FragColor = vec4(s, 0.0, 0.0, 1.0);
  }
`;

// ── Sort repair: verdict (PERF31) ──
// Collapses the reduced 1x1 inversion count into a byte the
// driver can read back portably: white when any inversion
// remains (the repair was insufficient and the full network
// must run), black when the order is proven sorted.
export const SORT_VERDICT_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uInTex;
  varying vec2 vUv;
  void main() {
    float count = texture2D(uInTex, vUv).r;
    gl_FragColor = vec4(count > 0.5 ? 1.0 : 0.0, 0.0, 0.0, 1.0);
  }
`;

// ── Sort: bitonic sort pass (one compare-swap step) ──
export const SORT_BITONIC_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uSortIn;
  uniform float uTexSizeF;
  uniform float uStep;
  uniform float uStage;
  varying vec2 vUv;
  void main() {
    float fw   = uTexSizeF;
    float ix   = floor(vUv.x * fw);
    float iy   = floor(vUv.y * fw);
    float i    = iy * fw + ix;
    float stepSize   = pow(2.0, uStep);
    float blockSzDir = pow(2.0, uStage + 1.0);
    // Arithmetic XOR: partner index = i XOR stepSize
    float bitInStep = mod(floor(i / stepSize), 2.0);
    float l = i + (bitInStep < 0.5 ? stepSize : -stepSize);
    if (l < 0.0 || l >= fw * fw) { gl_FragColor = texture2D(uSortIn, vUv); return; }
    float lx = mod(l, fw);
    float ly = floor(l / fw);
    vec2 partnerUv = (vec2(lx, ly) + 0.5) / fw;
    vec4 myData      = texture2D(uSortIn, vUv);
    vec4 partnerData = texture2D(uSortIn, partnerUv);
    float myDepth      = myData.z;
    float partnerDepth = partnerData.z;
    // origAsc=true for even blocks. Invert comparison for descending final order (far=0).
    bool origAsc = mod(floor(i / blockSzDir), 2.0) < 0.5;
    bool shouldSwap;
    if (i < l) {
      shouldSwap = origAsc ? (myDepth < partnerDepth) : (myDepth > partnerDepth);
    } else {
      shouldSwap = origAsc ? (myDepth > partnerDepth) : (myDepth < partnerDepth);
    }
    gl_FragColor = shouldSwap ? partnerData : myData;
  }
`;

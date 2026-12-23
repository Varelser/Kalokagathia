import {
  NBODY_TREE_KEY_BITS,
  NBODY_TREE_MORTON_AXIS_BITS,
  NBODY_TREE_MORTON_BITS,
  NBODY_TREE_STACK_CAPACITY,
} from '../lib/gpgpuNBodyTree';

/**
 * U6-1 (tree half): the GPU fragments of the Barnes–Hut
 * tree path for the N-Body physics mode. The algorithm's
 * reference form is the CPU twin in lib/gpgpuNBodyTree.ts;
 * every fragment here follows the twin's steps (same
 * quantization, same extended-key delta, same Karras
 * range / split search, same acceptance rule, same
 * traversal order), and the pass in
 * components/gpgpuNBodyPhysicsPass.ts drives them in the
 * order: bounds reduction -> Morton keys -> bitonic sort
 * -> node build -> aggregation rounds -> traversal.
 *
 * Layouts:
 * - The sorted texture is the pool-shaped target the
 *   stock bitonic sort already uses: (particle uv,
 *   float code, 1) per texel, code descending.
 * - Node data lives in four float targets of
 *   texSize x 2*texSize, one texel per node slot in
 *   row-major order (slot = y * texSize + x). Internal
 *   nodes are slots 0..N-2, leaf k is slot (N-1) + k,
 *   the root is slot 0 — the twin's unified layout.
 *   A = (boundsMin.xyz, count), B = (boundsMax.xyz,
 *   sumX), C = (sumY, sumZ, leftSlot, rightSlot),
 *   D = (rangeLo, rangeHi, 0, 0). A zero count marks an
 *   internal node whose aggregate is not final yet.
 *
 * Shader dialect: the product's ShaderMaterials compile
 * as GLSL ES 1.00 (three.js' compatibility prefix), so
 * these fragments use NO bitwise operators, no shifts
 * and no findMSB. Bit extraction is arithmetic (divide
 * by a power of two, take the parity), longest common
 * prefixes are found by comparing bits from the top,
 * and every loop has a constant bound with an internal
 * break — the all-pairs fragment's own pattern. All
 * quantities handled this way are integers below 2^21,
 * exact in float32, so the arithmetic forms equal the
 * twin's integer forms bit for bit.
 */

export const NBODY_TREE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Bounds reduction: each output texel combines a 2x2
 * block of the source (the position texture at level 0,
 * the previous bounds level after that), componentwise
 * min or max selected by uIsMax. Coordinates clamp to
 * the source edge, so odd tails and the 1x1 level are
 * exact (duplicates do not move a min or a max).
 */
export const NBODY_TREE_BOUNDS_FRAG = /* glsl */ `
uniform sampler2D uSrcTex;
uniform float uSrcSizeF;
uniform float uIsMax;
varying vec2 vUv;
vec3 fetchSrc(float x, float y) {
  vec2 c = clamp(vec2(x, y), 0.0, uSrcSizeF - 1.0);
  return texture2D(uSrcTex, (c + 0.5) / uSrcSizeF).xyz;
}
void main() {
  vec2 base = floor(gl_FragCoord.xy - 0.5) * 2.0;
  vec3 a = fetchSrc(base.x, base.y);
  vec3 b = fetchSrc(base.x + 1.0, base.y);
  vec3 c = fetchSrc(base.x, base.y + 1.0);
  vec3 d = fetchSrc(base.x + 1.0, base.y + 1.0);
  vec3 r = a;
  if (uIsMax > 0.5) {
    r = max(r, b); r = max(r, c); r = max(r, d);
  } else {
    r = min(r, b); r = min(r, c); r = min(r, d);
  }
  gl_FragColor = vec4(r, 1.0);
}
`;

/**
 * Morton key pass: writes the sort layout (particle uv,
 * float code, 1) with the 21-bit Morton code of the
 * particle's cell in the cubic box (bounds min corner,
 * side = longest extent, passed as uniforms from the
 * reduction's 1x1 readback). The interleave is the
 * twin's, computed arithmetically: bit b of each axis
 * contributes at position 3b / 3b+1 / 3b+2, and the
 * running multiplier walks the powers of two.
 */
export const NBODY_TREE_KEY_FRAG = /* glsl */ `
uniform sampler2D uPosTex;
uniform vec3 uTreeBoundsMin;
uniform float uTreeInvSide;
varying vec2 vUv;
float axisBit(float q, float b) {
  return mod(floor(q / exp2(b)), 2.0);
}
void main() {
  vec3 p = texture2D(uPosTex, vUv).xyz;
  vec3 q = clamp(floor((p - uTreeBoundsMin) * uTreeInvSide * 128.0), 0.0, 127.0);
  float code = 0.0;
  float m = 1.0;
  for (int b = 0; b < ${NBODY_TREE_MORTON_AXIS_BITS}; b++) {
    float fb = float(b);
    code += axisBit(q.x, fb) * m;
    m *= 2.0;
    code += axisBit(q.y, fb) * m;
    m *= 2.0;
    code += axisBit(q.z, fb) * m;
    m *= 2.0;
  }
  gl_FragColor = vec4(vUv.x, vUv.y, code, 1.0);
}
`;

/** Shared chunk: the extended-key delta and the split
 *  search, transcribed from the twin. The twin's
 *  clz32-based prefix lengths are computed here by
 *  comparing bits from the top (bit 20 down for the
 *  21-bit codes, bit 13 down for the 14-bit indices):
 *  the first differing bit h gives the prefix length
 *  20 - h (codes) or 13 - h (indices) — the same
 *  values, in the ES 1.00 dialect. */
const NBODY_TREE_DELTA_GLSL = /* glsl */ `
uniform sampler2D uSortedTex;
uniform float uTexSizeF;
uniform int uCount;
int codeAt(int k) {
  vec2 uv = (vec2(mod(float(k), uTexSizeF), floor(float(k) / uTexSizeF)) + 0.5) / uTexSizeF;
  return int(texture2D(uSortedTex, uv).z + 0.5);
}
float bitAt(float v, float b) {
  return mod(floor(v / exp2(b)), 2.0);
}
int lcpCodes(int a, int b) {
  float fa = float(a);
  float fb = float(b);
  for (int bit = ${NBODY_TREE_MORTON_BITS - 1}; bit >= 0; bit--) {
    if (bitAt(fa, float(bit)) != bitAt(fb, float(bit))) return ${NBODY_TREE_MORTON_BITS - 1} - bit;
  }
  return ${NBODY_TREE_MORTON_BITS};
}
int lcpIndex(int a, int b) {
  float fa = float(a);
  float fb = float(b);
  for (int bit = 13; bit >= 0; bit--) {
    if (bitAt(fa, float(bit)) != bitAt(fb, float(bit))) return 13 - bit;
  }
  return 14;
}
int treeDelta(int i, int j) {
  if (j < 0 || j >= uCount) return -1;
  int ci = codeAt(i);
  int cj = codeAt(j);
  if (ci != cj) return lcpCodes(ci, cj);
  if (i == j) return ${NBODY_TREE_KEY_BITS};
  return ${NBODY_TREE_MORTON_BITS} + lcpIndex(i, j);
}
int treeFindSplit(int first, int last) {
  int commonPrefix = treeDelta(first, last);
  int split = first;
  int step = last - first;
  for (int guard = 0; guard < 32; guard++) {
    step = (step + 1) / 2;
    int newSplit = split + step;
    if (newSplit < last && treeDelta(first, newSplit) > commonPrefix) {
      split = newSplit;
    }
    if (step <= 1) break;
  }
  return split;
}
`;

/**
 * Node build: one fragment per slot writes one of the
 * four node targets (uNodePart 0=A, 1=B, 2=C, 3=D).
 * Leaves initialize their aggregate from the sorted
 * entry's particle; internal nodes run Karras' range /
 * split search and write their children and range,
 * with a zero count (aggregation fills the rest).
 */
export const NBODY_TREE_BUILD_FRAG = /* glsl */ `
uniform sampler2D uPosTex;
uniform int uNodePart;
varying vec2 vUv;
${NBODY_TREE_DELTA_GLSL}
void main() {
  int texSize = int(uTexSizeF + 0.5);
  int slot = int(gl_FragCoord.y - 0.5) * texSize + int(gl_FragCoord.x - 0.5);
  int nodeTotal = 2 * uCount - 1;
  if (slot >= nodeTotal) {
    gl_FragColor = vec4(0.0);
    return;
  }
  int leafBase = uCount - 1;
  if (slot >= leafBase) {
    int k = slot - leafBase;
    vec2 eUv = (vec2(mod(float(k), uTexSizeF), floor(float(k) / uTexSizeF)) + 0.5) / uTexSizeF;
    vec4 entry = texture2D(uSortedTex, eUv);
    vec3 p = texture2D(uPosTex, entry.xy).xyz;
    if (uNodePart == 0) gl_FragColor = vec4(p, 1.0);
    else if (uNodePart == 1) gl_FragColor = vec4(p, p.x);
    else if (uNodePart == 2) gl_FragColor = vec4(p.y, p.z, -1.0, -1.0);
    else gl_FragColor = vec4(float(k), float(k), 0.0, 0.0);
    return;
  }
  int i = slot;
  int d = treeDelta(i, i + 1) > treeDelta(i, i - 1) ? 1 : -1;
  int deltaMin = treeDelta(i, i - d);
  int lmax = 2;
  for (int guard = 0; guard < 32; guard++) {
    if (treeDelta(i, i + lmax * d) <= deltaMin) break;
    lmax *= 2;
  }
  int l = 0;
  int t = lmax / 2;
  for (int guard = 0; guard < 32; guard++) {
    if (t < 1) break;
    if (treeDelta(i, i + (l + t) * d) > deltaMin) l += t;
    t /= 2;
  }
  int j = i + l * d;
  int first = min(i, j);
  int last = max(i, j);
  int split = treeFindSplit(first, last);
  int leftChild = split == first ? leafBase + split : split;
  int rightChild = split + 1 == last ? leafBase + split + 1 : split + 1;
  if (uNodePart == 0) gl_FragColor = vec4(0.0);
  else if (uNodePart == 1) gl_FragColor = vec4(0.0);
  else if (uNodePart == 2) gl_FragColor = vec4(0.0, 0.0, float(leftChild), float(rightChild));
  else gl_FragColor = vec4(float(first), float(last), 0.0, 0.0);
}
`;

/**
 * Aggregation round: an internal node whose count is
 * still zero combines its children once both are
 * final; every other texel copies through. Rounds
 * repeat (ping-pong) until the root is final — the
 * pass runs NBODY_TREE_AGGREGATE_PASSES rounds, past
 * the maximum tree height, so the fixed point is
 * reached by construction.
 */
export const NBODY_TREE_AGGREGATE_FRAG = /* glsl */ `
uniform sampler2D uNodeA;
uniform sampler2D uNodeB;
uniform sampler2D uNodeC;
uniform sampler2D uNodeD;
uniform int uNodePart;
uniform float uTexSizeF;
uniform float uNodeRowsF;
uniform int uCount;
varying vec2 vUv;
vec4 fetchNode(sampler2D tex, int s) {
  vec2 uv = vec2((mod(float(s), uTexSizeF) + 0.5) / uTexSizeF,
                 (floor(float(s) / uTexSizeF) + 0.5) / uNodeRowsF);
  return texture2D(tex, uv);
}
void main() {
  int texSize = int(uTexSizeF + 0.5);
  int slot = int(gl_FragCoord.y - 0.5) * texSize + int(gl_FragCoord.x - 0.5);
  vec4 ownA = fetchNode(uNodeA, slot);
  vec4 ownB = fetchNode(uNodeB, slot);
  vec4 ownC = fetchNode(uNodeC, slot);
  vec4 ownD = fetchNode(uNodeD, slot);
  vec4 own = uNodePart == 0 ? ownA : uNodePart == 1 ? ownB : uNodePart == 2 ? ownC : ownD;
  int leafBase = uCount - 1;
  bool ready = slot >= leafBase || ownA.w > 0.0 || slot >= 2 * uCount - 1;
  if (ready) {
    gl_FragColor = own;
    return;
  }
  int left = int(ownC.z + 0.5);
  int right = int(ownC.w + 0.5);
  vec4 lA = fetchNode(uNodeA, left);
  vec4 rA = fetchNode(uNodeA, right);
  if (lA.w <= 0.0 || rA.w <= 0.0) {
    gl_FragColor = own;
    return;
  }
  vec4 lB = fetchNode(uNodeB, left);
  vec4 rB = fetchNode(uNodeB, right);
  vec4 lC = fetchNode(uNodeC, left);
  vec4 rC = fetchNode(uNodeC, right);
  if (uNodePart == 0) {
    gl_FragColor = vec4(min(lA.xyz, rA.xyz), lA.w + rA.w);
  } else if (uNodePart == 1) {
    gl_FragColor = vec4(max(lB.xyz, rB.xyz), lB.w + rB.w);
  } else if (uNodePart == 2) {
    gl_FragColor = vec4(lC.x + rC.x, lC.y + rC.y, ownC.z, ownC.w);
  } else {
    gl_FragColor = ownD;
  }
}
`;

/**
 * The traversal: the tree path's acceleration, written
 * into the same carrier under the same half-write
 * discipline as the all-pairs fragment (which stays in
 * place as the reference and the OFF form). A node
 * whose bounds cannot contain the particle is accepted
 * as one weighted point at its centroid when
 * size / distance < theta; any other internal node is
 * opened; a leaf contributes its particle directly.
 * The walk is the twin's: explicit stack, left subtree
 * before right, iteration bound past the total node
 * count so a legitimate walk never truncates.
 */
export function buildNBodyTreeAccelFragment(): string {
  return /* glsl */ `
  uniform sampler2D uPosTex;
  uniform sampler2D uSortedTex;
  uniform sampler2D uNodeA;
  uniform sampler2D uNodeB;
  uniform sampler2D uNodeC;
  uniform float uTexSizeF;
  uniform float uNodeRowsF;
  uniform float uNBodySoftening;
  uniform float uTreeTheta;
  uniform float uNBodyAccelWriteSide;
  uniform int uCount;
  varying vec2 vUv;
  vec4 fetchNode(sampler2D tex, int s) {
    vec2 uv = vec2((mod(float(s), uTexSizeF) + 0.5) / uTexSizeF,
                   (floor(float(s) / uTexSizeF) + 0.5) / uNodeRowsF);
    return texture2D(tex, uv);
  }
  void main() {
    float side = floor(vUv.x * 2.0);
    if (abs(side - uNBodyAccelWriteSide) > 0.5) discard;
    vec2 poolUv = vec2((vUv.x - uNBodyAccelWriteSide * 0.5) * 2.0, vUv.y);
    vec3 pos = texture2D(uPosTex, poolUv).xyz;
    float soft2 = uNBodySoftening * uNBodySoftening;
    vec3 acc = vec3(0.0);
    int leafBase = uCount - 1;
    int stack[${NBODY_TREE_STACK_CAPACITY}];
    int sp = 0;
    stack[sp++] = 0;
    for (int iter = 0; iter < 40000; iter++) {
      if (sp <= 0) break;
      int s = stack[--sp];
      if (s >= leafBase) {
        int k = s - leafBase;
        vec2 eUv = (vec2(mod(float(k), uTexSizeF), floor(float(k) / uTexSizeF)) + 0.5) / uTexSizeF;
        vec4 entry = texture2D(uSortedTex, eUv);
        vec3 oPos = texture2D(uPosTex, entry.xy).xyz;
        vec3 diff = oPos - pos;
        float r2 = dot(diff, diff) + soft2;
        float r = sqrt(r2);
        if (r > 0.001) {
          acc += (diff / r) / r2;
        }
        continue;
      }
      vec4 na = fetchNode(uNodeA, s);
      vec4 nb = fetchNode(uNodeB, s);
      vec4 nc = fetchNode(uNodeC, s);
      bool mayContain = all(greaterThanEqual(pos, na.xyz)) && all(lessThanEqual(pos, nb.xyz));
      if (!mayContain) {
        float w = na.w;
        vec3 cen = vec3(nb.w, nc.x, nc.y) / w;
        vec3 diff = cen - pos;
        float d2 = dot(diff, diff);
        float d = sqrt(d2);
        float size = length(nb.xyz - na.xyz);
        if (d > 0.0 && size / d < uTreeTheta) {
          float r2 = d2 + soft2;
          float r = sqrt(r2);
          if (r > 0.001) {
            acc += ((diff / r) / r2) * w;
          }
          continue;
        }
      }
      stack[sp++] = int(nc.w + 0.5);
      stack[sp++] = int(nc.z + 0.5);
    }
    gl_FragColor = vec4(acc, 1.0);
  }
`;
}

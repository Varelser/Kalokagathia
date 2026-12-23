/**
 * U6-1 (tree half): the Barnes–Hut acceleration path for
 * the N-Body physics mode — CPU twin and shared
 * constants.
 *
 * The tree form is form A of the U6-1 determination
 * (GPU Morton codes + an LBVH binary tree): particles
 * are ordered by a 21-bit Morton code (7 bits per axis,
 * chosen so a code is exact in float32 — the same
 * exactness argument the grains cell key uses for its
 * 24-bit budget), the LBVH over the sorted order is
 * built with Karras' range / split construction, each
 * node carries the aggregate of its range (bounds,
 * position sum, particle count — the product kernel
 * has no mass term, so the count IS the weight), and
 * the acceleration walk accepts a node as a single
 * weighted point when its diagonal size over its
 * distance to the particle is below theta.
 *
 * This module is the algorithm's reference form: pure
 * functions over plain arrays, no three.js, no GPU.
 * The GLSL fragments in
 * components/gpgpuShaderSimulationNBodyTree.ts follow
 * the same steps (same quantization, same delta, same
 * range / split search, same acceptance rule, same
 * traversal order), and the dedicated test
 * (scripts/nbody-tree.test.mjs) verifies this twin
 * against the all-pairs mirror under the lines fixed
 * in advance by the pre-registration
 * (expanded-ruler/record-480-u61-tree-preregistration-20261223.md).
 *
 * The all-pairs path stays the correctness reference
 * and is not touched by this unit; the tree path is
 * opt-in (gpgpuNBodyTreeMode, default off) and stands
 * only inside the physics mode's existing particle
 * cap, so the over-cap behaviour is unchanged.
 */

/** Morton bits per axis. 3 * 7 = 21 bits total, below
 *  the float32 exact-integer ceiling of 2^24, so a
 *  code survives the float sort key exactly. */
export const NBODY_TREE_MORTON_AXIS_BITS = 7;

/** Total Morton code bits (3 axes * 7). */
export const NBODY_TREE_MORTON_BITS = 21;

/** Bits of the sorted-position tie-break in the
 *  extended key (code, index): the physics cap is
 *  16384 = 2^14, so 14 bits cover every index. */
export const NBODY_TREE_INDEX_BITS = 14;

/** Extended-key length: delta (longest common prefix)
 *  of two distinct extended keys lies in [0, 35]. */
export const NBODY_TREE_KEY_BITS =
  NBODY_TREE_MORTON_BITS + NBODY_TREE_INDEX_BITS;

/** The opening angle of the product path. Chosen by
 *  the selection rule fixed in the pre-registration
 *  (the largest measured point whose RMS error against
 *  the all-pairs reference stays at or below 5e-3 for
 *  both softenings at N = 4096): at N = 4096 the
 *  theta = 0.5 point measures 8.9e-3 (softening 2.0),
 *  above the rule's 5e-3, and theta = 0.3 measures
 *  1.7e-3 / 3.2e-4, so the rule selects 0.3. The full
 *  measured table is in the unit's implementation
 *  record, and the dedicated test re-derives this
 *  value from its own measurement. Like the particle
 *  cap, theta is a mechanism constant, not a config
 *  key. */
export const NBODY_TREE_THETA = 0.3;

/** Traversal stack capacity. An LBVH over a 35-bit
 *  extended key has height at most 35, and a
 *  depth-first walk holds at most one pending sibling
 *  per level, so 64 slots are provably sufficient;
 *  the twin uses the same fixed capacity as the GLSL
 *  walk and reports an overflow instead of growing. */
export const NBODY_TREE_STACK_CAPACITY = 64;

/** Aggregation rounds on the GPU path. A node's
 *  aggregate is final once both children are final;
 *  readiness propagates one level per round and the
 *  tree height is at most 35, so 40 rounds guarantee
 *  the root is aggregated (later rounds are no-ops).
 *  The twin aggregates by recursion instead — the
 *  fixed point is the same. */
export const NBODY_TREE_AGGREGATE_PASSES = 40;

/** Quantize one axis into [0, 2^7): floor of the
 *  position's place inside the cubic box, clamped.
 *  invSide is 1 / box side, or 0 when the box is a
 *  single point (every code is then 0). */
export function nbodyTreeQuantizeAxis(
  p: number,
  boxMin: number,
  invSide: number,
): number {
  const q = Math.floor((p - boxMin) * invSide * 128);
  return q < 0 ? 0 : q > 127 ? 127 : q;
}

/** Interleave three 7-bit axis codes into one 21-bit
 *  Morton code (x in the lowest bit of each triplet).
 *  The GLSL key fragment runs this identical loop. */
export function nbodyTreeMortonCode(qx: number, qy: number, qz: number): number {
  let code = 0;
  for (let b = 0; b < NBODY_TREE_MORTON_AXIS_BITS; b++) {
    code |= ((qx >> b) & 1) << (3 * b);
    code |= ((qy >> b) & 1) << (3 * b + 1);
    code |= ((qz >> b) & 1) << (3 * b + 2);
  }
  return code;
}

/**
 * Longest common prefix of the extended keys
 * (code, sorted index) at sorted positions i and j —
 * Karras' delta. Out-of-range j gives -1. Distinct
 * extended keys make delta(i, i-1) != delta(i, i+1)
 * for every interior i, so the direction sign in the
 * range search is always well-defined.
 */
function treeDelta(codes: Int32Array, i: number, j: number): number {
  const n = codes.length;
  if (j < 0 || j >= n) return -1;
  const ci = codes[i];
  const cj = codes[j];
  if (ci !== cj) return Math.clz32(ci ^ cj) - 11;
  if (i === j) return NBODY_TREE_KEY_BITS;
  return Math.clz32(i ^ j) + 3;
}

/** Karras' findSplit over the sorted range
 *  [first, last]: the largest split whose common
 *  prefix with `first` exceeds the range's own. */
function treeFindSplit(codes: Int32Array, first: number, last: number): number {
  const commonPrefix = treeDelta(codes, first, last);
  let split = first;
  let step = last - first;
  do {
    step = (step + 1) >> 1;
    const newSplit = split + step;
    if (newSplit < last && treeDelta(codes, first, newSplit) > commonPrefix) {
      split = newSplit;
    }
  } while (step > 1);
  return split;
}

export interface NBodyTree {
  /** Particle count the tree was built over. */
  count: number;
  /** Sorted position -> original particle index. */
  order: Int32Array;
  /** Original particle index -> sorted position. */
  invOrder: Int32Array;
  /** Sorted position -> Morton code. */
  codes: Int32Array;
  /** Slot of the first leaf: internal nodes are
   *  0..leafBase-1, leaf k is slot leafBase + k. */
  leafBase: number;
  /** Total slots (2N - 1 for N >= 1, 0 for N = 0).
   *  The root is always slot 0. */
  nodeCount: number;
  /** Slot -> child slots (-1 for leaves). */
  childLeft: Int32Array;
  childRight: Int32Array;
  /** Slot -> sorted-position range it covers. */
  rangeLo: Int32Array;
  rangeHi: Int32Array;
  /** Slot -> bounds minimum / maximum (3 per slot). */
  boundsMin: Float64Array;
  boundsMax: Float64Array;
  /** Slot -> sum of member positions (3 per slot);
   *  the centroid is sumPos / weight. */
  sumPos: Float64Array;
  /** Slot -> member particle count (the weight: the
   *  product kernel gives every particle equal
   *  weight, so a node weighs its count). */
  weight: Float64Array;
  /** Diagnostic filled by the last eval: traversal
   *  stack high-water mark. */
  maxStack: number;
  /** Diagnostic filled by the last eval: true when
   *  the fixed stack capacity was exceeded (never
   *  expected; the capacity proof is in the constant's
   *  comment, and the test pins this false). */
  stackOverflow: boolean;
}

/**
 * Build the LBVH over `positions` (xyz triples, length
 * 3 * count): quantize into Morton codes, sort by
 * (code descending, index ascending) — the same order
 * the GPU bitonic sort produces over its float keys,
 * with the index as the deterministic tie-break among
 * equal codes — then Karras' construction and a
 * bottom-up aggregation.
 */
export function buildNBodyTree(
  positions: ArrayLike<number>,
  count: number,
): NBodyTree {
  const order = new Int32Array(count);
  const invOrder = new Int32Array(count);
  const codesByParticle = new Int32Array(count);
  if (count === 0) {
    return {
      count: 0,
      order,
      invOrder,
      codes: new Int32Array(0),
      leafBase: 0,
      nodeCount: 0,
      childLeft: new Int32Array(0),
      childRight: new Int32Array(0),
      rangeLo: new Int32Array(0),
      rangeHi: new Int32Array(0),
      boundsMin: new Float64Array(0),
      boundsMax: new Float64Array(0),
      sumPos: new Float64Array(0),
      weight: new Float64Array(0),
      maxStack: 0,
      stackOverflow: false,
    };
  }

  // Bounding box of the whole set; the Morton box is
  // the cube on its longest side (a coarser box only
  // reorders, never invalidates: node bounds are the
  // true member bounds from the aggregation).
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = positions[3 * i];
    const y = positions[3 * i + 1];
    const z = positions[3 * i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const side = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  const invSide = side > 0 ? 1 / side : 0;
  for (let i = 0; i < count; i++) {
    codesByParticle[i] = nbodyTreeMortonCode(
      nbodyTreeQuantizeAxis(positions[3 * i], minX, invSide),
      nbodyTreeQuantizeAxis(positions[3 * i + 1], minY, invSide),
      nbodyTreeQuantizeAxis(positions[3 * i + 2], minZ, invSide),
    );
  }
  const idx = Array.from({ length: count }, (_, i) => i);
  idx.sort((a, b) => codesByParticle[b] - codesByParticle[a] || a - b);
  const codes = new Int32Array(count);
  for (let k = 0; k < count; k++) {
    order[k] = idx[k];
    invOrder[idx[k]] = k;
    codes[k] = codesByParticle[idx[k]];
  }

  const leafBase = count - 1;
  const nodeCount = 2 * count - 1;
  const childLeft = new Int32Array(nodeCount).fill(-1);
  const childRight = new Int32Array(nodeCount).fill(-1);
  const rangeLo = new Int32Array(nodeCount);
  const rangeHi = new Int32Array(nodeCount);
  const boundsMin = new Float64Array(3 * nodeCount);
  const boundsMax = new Float64Array(3 * nodeCount);
  const sumPos = new Float64Array(3 * nodeCount);
  const weight = new Float64Array(nodeCount);

  // Leaves.
  for (let k = 0; k < count; k++) {
    const s = leafBase + k;
    const p = order[k];
    rangeLo[s] = k;
    rangeHi[s] = k;
    boundsMin[3 * s] = positions[3 * p];
    boundsMin[3 * s + 1] = positions[3 * p + 1];
    boundsMin[3 * s + 2] = positions[3 * p + 2];
    boundsMax[3 * s] = positions[3 * p];
    boundsMax[3 * s + 1] = positions[3 * p + 1];
    boundsMax[3 * s + 2] = positions[3 * p + 2];
    sumPos[3 * s] = positions[3 * p];
    sumPos[3 * s + 1] = positions[3 * p + 1];
    sumPos[3 * s + 2] = positions[3 * p + 2];
    weight[s] = 1;
  }

  // Internal nodes: Karras' range / split search.
  // Internal node 0 always spans [0, count - 1] (its
  // direction is +1 and its deltaMin is -1), so the
  // root is slot 0.
  for (let i = 0; i < count - 1; i++) {
    const d = Math.sign(
      treeDelta(codes, i, i + 1) - treeDelta(codes, i, i - 1),
    );
    const deltaMin = treeDelta(codes, i, i - d);
    let lmax = 2;
    while (treeDelta(codes, i, i + lmax * d) > deltaMin) lmax *= 2;
    let l = 0;
    for (let t = lmax >> 1; t >= 1; t >>= 1) {
      if (treeDelta(codes, i, i + (l + t) * d) > deltaMin) l += t;
    }
    const j = i + l * d;
    const first = Math.min(i, j);
    const last = Math.max(i, j);
    const split = treeFindSplit(codes, first, last);
    childLeft[i] = split === first ? leafBase + split : split;
    childRight[i] = split + 1 === last ? leafBase + split + 1 : split + 1;
    rangeLo[i] = first;
    rangeHi[i] = last;
  }

  // Aggregation (bottom-up; the GPU path reaches the
  // same fixed point by readiness rounds).
  const aggregate = (s: number): void => {
    if (s >= leafBase) return;
    const l = childLeft[s];
    const r = childRight[s];
    aggregate(l);
    aggregate(r);
    for (let a = 0; a < 3; a++) {
      boundsMin[3 * s + a] = Math.min(boundsMin[3 * l + a], boundsMin[3 * r + a]);
      boundsMax[3 * s + a] = Math.max(boundsMax[3 * l + a], boundsMax[3 * r + a]);
      sumPos[3 * s + a] = sumPos[3 * l + a] + sumPos[3 * r + a];
    }
    weight[s] = weight[l] + weight[r];
  };
  if (count >= 2) aggregate(0);

  return {
    count,
    order,
    invOrder,
    codes,
    leafBase,
    nodeCount,
    childLeft,
    childRight,
    rangeLo,
    rangeHi,
    boundsMin,
    boundsMax,
    sumPos,
    weight,
    maxStack: 0,
    stackOverflow: false,
  };
}

/**
 * Structural validation of a built tree; returns the
 * list of violations (empty = valid). Used by the
 * dedicated test; the invariants are the ones the
 * pre-registration fixes: the root covers every
 * sorted position and weighs the full count, every
 * internal range is the union of its children's,
 * every non-root slot has exactly one parent, and
 * every aggregate contains its children's.
 */
export function validateNBodyTree(
  tree: NBodyTree,
  positions: ArrayLike<number>,
): string[] {
  const problems: string[] = [];
  const n = tree.count;
  if (n === 0) return problems;
  if (tree.nodeCount !== 2 * n - 1) {
    problems.push(`nodeCount ${tree.nodeCount} != 2N-1 ${2 * n - 1}`);
  }
  if (tree.rangeLo[0] !== 0 || tree.rangeHi[0] !== n - 1) {
    problems.push(
      `root range [${tree.rangeLo[0]}, ${tree.rangeHi[0]}] != [0, ${n - 1}]`,
    );
  }
  if (tree.weight[0] !== n) {
    problems.push(`root weight ${tree.weight[0]} != N ${n}`);
  }
  const parentCount = new Int32Array(tree.nodeCount);
  for (let s = 0; s < tree.nodeCount; s++) {
    const isLeaf = s >= tree.leafBase;
    if (isLeaf) {
      const k = s - tree.leafBase;
      if (tree.rangeLo[s] !== k || tree.rangeHi[s] !== k) {
        problems.push(`leaf slot ${s} range is not [${k}, ${k}]`);
      }
      if (tree.weight[s] !== 1) {
        problems.push(`leaf slot ${s} weight ${tree.weight[s]} != 1`);
      }
      const p = tree.order[k];
      for (let a = 0; a < 3; a++) {
        if (tree.boundsMin[3 * s + a] !== positions[3 * p + a]) {
          problems.push(`leaf slot ${s} boundsMin axis ${a} != particle`);
        }
        if (tree.boundsMax[3 * s + a] !== positions[3 * p + a]) {
          problems.push(`leaf slot ${s} boundsMax axis ${a} != particle`);
        }
      }
    } else {
      const l = tree.childLeft[s];
      const r = tree.childRight[s];
      if (l < 0 || r < 0) {
        problems.push(`internal slot ${s} has a missing child`);
        continue;
      }
      parentCount[l] += 1;
      parentCount[r] += 1;
      if (
        tree.rangeLo[s] !== Math.min(tree.rangeLo[l], tree.rangeLo[r]) ||
        tree.rangeHi[s] !== Math.max(tree.rangeHi[l], tree.rangeHi[r])
      ) {
        problems.push(`internal slot ${s} range is not the union of children`);
      }
      if (tree.weight[s] !== tree.weight[l] + tree.weight[r]) {
        problems.push(`internal slot ${s} weight is not the sum of children`);
      }
      for (let a = 0; a < 3; a++) {
        if (
          tree.boundsMin[3 * s + a] !==
          Math.min(tree.boundsMin[3 * l + a], tree.boundsMin[3 * r + a])
        ) {
          problems.push(`internal slot ${s} boundsMin axis ${a} mismatch`);
        }
        if (
          tree.boundsMax[3 * s + a] !==
          Math.max(tree.boundsMax[3 * l + a], tree.boundsMax[3 * r + a])
        ) {
          problems.push(`internal slot ${s} boundsMax axis ${a} mismatch`);
        }
        if (tree.sumPos[3 * s + a] !== tree.sumPos[3 * l + a] + tree.sumPos[3 * r + a]) {
          problems.push(`internal slot ${s} sumPos axis ${a} mismatch`);
        }
      }
    }
  }
  for (let s = 1; s < tree.nodeCount; s++) {
    if (parentCount[s] !== 1) {
      problems.push(`slot ${s} has ${parentCount[s]} parents (expected 1)`);
    }
  }
  if (parentCount[0] !== 0) {
    problems.push('root has a parent');
  }
  return problems;
}

/**
 * The all-pairs reference: a line-by-line mirror of
 * the product kernel (components/
 * gpgpuShaderSimulationNBodyPhysics.ts) — same term,
 * same softening, same r > 0.001 gate, no mass term
 * (equal weights), the strength coefficient excluded
 * (it is applied outside the kernel, on the velocity
 * / position side). Writes xyz triples into `out`.
 */
export function evalAllPairsAccel(
  positions: ArrayLike<number>,
  count: number,
  softening: number,
  out: Float64Array,
): void {
  const soft2 = softening * softening;
  for (let i = 0; i < count; i++) {
    const px = positions[3 * i];
    const py = positions[3 * i + 1];
    const pz = positions[3 * i + 2];
    let ax = 0;
    let ay = 0;
    let az = 0;
    for (let j = 0; j < count; j++) {
      const dx = positions[3 * j] - px;
      const dy = positions[3 * j + 1] - py;
      const dz = positions[3 * j + 2] - pz;
      const r2 = dx * dx + dy * dy + dz * dz + soft2;
      const r = Math.sqrt(r2);
      if (r > 0.001) {
        const inv = 1 / (r * r2);
        ax += dx * inv;
        ay += dy * inv;
        az += dz * inv;
      }
    }
    out[3 * i] = ax;
    out[3 * i + 1] = ay;
    out[3 * i + 2] = az;
  }
}

/**
 * The tree path's acceleration: for each particle, a
 * depth-first walk from the root. A node whose bounds
 * cannot contain the particle (so the particle is
 * certainly not a member) is accepted as one weighted
 * point at its centroid when size / distance < theta;
 * any other internal node is opened. A leaf contributes
 * its single particle directly (the self term is zero
 * by construction). Mirrors the GLSL traversal
 * fragment step for step, including the visit order
 * (left subtree before right) and the fixed stack.
 */
export function evalNBodyTreeAccel(
  tree: NBodyTree,
  positions: ArrayLike<number>,
  softening: number,
  theta: number,
  out: Float64Array,
): void {
  const n = tree.count;
  for (let i = 0; i < 3 * n; i++) out[i] = 0;
  tree.maxStack = 0;
  tree.stackOverflow = false;
  if (n <= 1) return;
  const soft2 = softening * softening;
  const stack = new Int32Array(NBODY_TREE_STACK_CAPACITY);
  for (let i = 0; i < n; i++) {
    const px = positions[3 * i];
    const py = positions[3 * i + 1];
    const pz = positions[3 * i + 2];
    let ax = 0;
    let ay = 0;
    let az = 0;
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const s = stack[--sp];
      if (s >= tree.leafBase) {
        const j = tree.order[s - tree.leafBase];
        if (j !== i) {
          const dx = positions[3 * j] - px;
          const dy = positions[3 * j + 1] - py;
          const dz = positions[3 * j + 2] - pz;
          const r2 = dx * dx + dy * dy + dz * dz + soft2;
          const r = Math.sqrt(r2);
          if (r > 0.001) {
            const inv = 1 / (r * r2);
            ax += dx * inv;
            ay += dy * inv;
            az += dz * inv;
          }
        }
        continue;
      }
      const mnx = tree.boundsMin[3 * s];
      const mny = tree.boundsMin[3 * s + 1];
      const mnz = tree.boundsMin[3 * s + 2];
      const mxx = tree.boundsMax[3 * s];
      const mxy = tree.boundsMax[3 * s + 1];
      const mxz = tree.boundsMax[3 * s + 2];
      const mayContain =
        px >= mnx && px <= mxx && py >= mny && py <= mxy && pz >= mnz && pz <= mxz;
      if (!mayContain) {
        const w = tree.weight[s];
        const dx = tree.sumPos[3 * s] / w - px;
        const dy = tree.sumPos[3 * s + 1] / w - py;
        const dz = tree.sumPos[3 * s + 2] / w - pz;
        const d2 = dx * dx + dy * dy + dz * dz;
        const d = Math.sqrt(d2);
        const ex = mxx - mnx;
        const ey = mxy - mny;
        const ez = mxz - mnz;
        const size = Math.sqrt(ex * ex + ey * ey + ez * ez);
        if (d > 0 && size / d < theta) {
          const r2 = d2 + soft2;
          const r = Math.sqrt(r2);
          if (r > 0.001) {
            const inv = w / (r * r2);
            ax += dx * inv;
            ay += dy * inv;
            az += dz * inv;
          }
          continue;
        }
      }
      if (sp + 2 > NBODY_TREE_STACK_CAPACITY) {
        tree.stackOverflow = true;
        break;
      }
      stack[sp++] = tree.childRight[s];
      stack[sp++] = tree.childLeft[s];
      if (sp > tree.maxStack) tree.maxStack = sp;
    }
    out[3 * i] = ax;
    out[3 * i + 1] = ay;
    out[3 * i + 2] = az;
  }
}

// U3-1 β1 (T8(d), 2026-12-21 judgment): the free-subset
// classification of the rigid ⇄ free coupling, as an integer hash.
//
// While the reaction ledger is on (rigidFreeCaptureVariantActive in
// lib/rigidParticleReaction: free key AND reaction key), BOTH the
// velocity pass and the position pass classify a texel as free with
// rigidFreeIntHash() < uRigidFreeFraction instead of the legacy
// spawnGateValue(vUv) < uRigidFreeFraction. The legacy float hash
// (dmHash11 of a dot / sum of products) is sensitive to the
// compiler's multiply-add contraction, so the CPU cannot reproduce
// the GPU set bit for bit, and the velocity pass (dot) and the
// position pass (p.x*127.1 + p.y*311.7) disagree with each other on
// ~12.5% of the texels (stage3a-report §2). The integer form is
// exact by specification: GLSL ES 3.00 highp uint arithmetic wraps
// modulo 2^32 like Math.imul / >>> 0, float(h >> 8u) has at most 24
// significant bits, and the scale by 2^-24 is exact.
//
// With the reaction key off / unset nothing here is spliced in, so
// every OFF string stays byte-identical (β2, the global replacement,
// is not adopted).
//
// The texel is read from gl_FragCoord (the simulation passes render
// the full texSize × texSize target; gl_FragCoord.xy = texel + 0.5
// exactly, so the uint conversion yields the texel index). The hash
// is the PCG output permutation (RXS-M-XS), applied to the row and
// then to the column folded with the row hash.

/** GLSL (ES 3.00) source of the classifier — ONE string spliced into
 *  both passes, so the two passes cannot drift apart textually. */
export const RIGID_FREE_INT_HASH_GLSL = /* glsl */ `
  // U3-1 β1: integer free-subset hash (TS twin rigidFreeHashForTexel
  // in lib/rigidFreeHash.ts) — bit-exact on every device.
  uint kaloRigidFreePcg(uint v) {
    uint state = v * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
  }
  float kaloRigidFreeIntHash() {
    uvec2 ip = uvec2(gl_FragCoord.xy);
    uint h = kaloRigidFreePcg(ip.x + kaloRigidFreePcg(ip.y));
    return float(h >> 8u) * (1.0 / 16777216.0);
  }
`;

/** The legacy gate line (identical text in both passes). */
export const RIGID_FREE_GATE_LEGACY = 'bool rigidFree = uRigidEnabled && uRigidFreeEnabled && spawnGateValue(vUv) < uRigidFreeFraction;';
/** The β1 gate line (identical text in both passes). */
export const RIGID_FREE_GATE_INT = 'bool rigidFree = uRigidEnabled && uRigidFreeEnabled && kaloRigidFreeIntHash() < uRigidFreeFraction;';

function pcg(v: number): number {
  const state = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0;
  const word = Math.imul(((state >>> ((state >>> 28) + 4)) ^ state) >>> 0, 277803737) >>> 0;
  return ((word >>> 22) ^ word) >>> 0;
}

/** TS twin of kaloRigidFreeIntHash() for the texel (ix, iy). [0, 1). */
export function rigidFreeHashForTexel(ix: number, iy: number): number {
  const h = pcg(((ix >>> 0) + pcg(iy >>> 0)) >>> 0);
  return (h >>> 8) * (1 / 16777216);
}

/** Row-major index → texel (ix = index mod texSize, iy = ⌊index / texSize⌋). */
export function rigidFreeHashForIndex(index: number, texSize: number): number {
  return rigidFreeHashForTexel(index % texSize, Math.floor(index / texSize));
}

/** The CPU free classification under β1 (strict <, as the GLSL). */
export function rigidFreeClassifiedForIndex(index: number, texSize: number, freeFraction: number): boolean {
  return rigidFreeHashForIndex(index, texSize) < Math.fround(freeFraction);
}

/**
 * Splice β1 into a built pass string: the gate line is replaced
 * (exactly once — throws otherwise, so a drifted string cannot
 * silently keep the legacy classification) and the hash function is
 * inserted ahead of `void main() {`.
 */
export function spliceRigidFreeIntHash(src: string): string {
  const first = src.indexOf(RIGID_FREE_GATE_LEGACY);
  if (first < 0 || src.indexOf(RIGID_FREE_GATE_LEGACY, first + 1) >= 0) {
    throw new Error('spliceRigidFreeIntHash: the legacy rigidFree gate line must occur exactly once');
  }
  const anchor = 'void main() {';
  const at = src.indexOf(anchor);
  if (at < 0) throw new Error('spliceRigidFreeIntHash: no void main() anchor');
  const gated = src.replace(RIGID_FREE_GATE_LEGACY, RIGID_FREE_GATE_INT);
  const at2 = gated.indexOf(anchor);
  return gated.slice(0, at2) + RIGID_FREE_INT_HASH_GLSL + gated.slice(at2);
}

import { NBODY_PHYSICS_MAX_PARTICLES } from '../lib/gpgpuNBodyPhysics';

export { NBODY_PHYSICS_MAX_PARTICLES };

/**
 * GS-19 (product-path introduction): the acceleration
 * evaluation of the N-Body physics mode (design candidate
 * B). A standalone pass renders this fragment over the
 * acceleration carrier — one doubled-width target whose
 * two halves hold the previous and current steps'
 * accelerations — immediately before the velocity pass, so
 * the force is evaluated exactly once per step, from the
 * frame-start positions.
 *
 * The sum is ALL-PAIRS (no strided sampling): every pool
 * texel contributes, so the pair (i, j) and the pair
 * (j, i) evaluate the same r with opposite diff — the
 * contributions are exact negations and total momentum is
 * conserved by construction, which the sampled stock form
 * cannot promise. The kernel is the stock chunk's gravity
 * term in its raw form ((diff / r) / r2, softened the same
 * way) with NO coefficient applied: Strength / 500 / dt
 * enter at the consumers, at the same places the stock
 * chunk applies them. There is deliberately no repulsion
 * branch — in physics mode the interaction is pure
 * gravity (design judgment 2); the key's repulsion value
 * is inert while the mode stands.
 *
 * Half-write form: the fragment computes only for the
 * half named by uNBodyAccelWriteSide and discards the
 * other half, so the previous step's half survives the
 * render untouched (no feedback sampling of the target
 * being written). The consumers read both halves through
 * the one sampler (uNBodyAccelTex) with
 * uNBodyAccelCurSide selecting the current step's half.
 */
export function buildNBodyAccelFragment(): string {
  return /* glsl */ `
  uniform sampler2D uPosTex;
  uniform float uTexSizeF;
  uniform float uNBodySoftening;
  uniform float uNBodyAccelWriteSide;
  varying vec2 vUv;
  void main() {
    float side = floor(vUv.x * 2.0);
    if (abs(side - uNBodyAccelWriteSide) > 0.5) discard;
    vec2 poolUv = vec2((vUv.x - uNBodyAccelWriteSide * 0.5) * 2.0, vUv.y);
    vec3 pos = texture2D(uPosTex, poolUv).xyz;
    vec3 acc = vec3(0.0);
    float total = uTexSizeF * uTexSizeF;
    for (int j = 0; j < ${NBODY_PHYSICS_MAX_PARTICLES}; j++) {
      if (float(j) >= total) break;
      float sj = float(j);
      vec2 oUv = (vec2(mod(sj, uTexSizeF), floor(sj / uTexSizeF)) + 0.5) / uTexSizeF;
      vec3 oPos = texture2D(uPosTex, oUv).xyz;
      vec3 diff = oPos - pos;
      float r2 = dot(diff, diff) + uNBodySoftening * uNBodySoftening;
      float r = sqrt(r2);
      if (r > 0.001) {
        acc += (diff / r) / r2;
      }
    }
    gl_FragColor = vec4(acc, 1.0);
  }
`;
}

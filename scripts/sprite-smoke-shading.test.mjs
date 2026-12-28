/**
 * Sprite smoke shading (unit sprite-smoke-shading, candidate A):
 * standalone node test.
 *
 * Pins:
 *  1 key registration: the four new keys sit at their defaults
 *    (off / 1 / 0.5 / 0.7) in the product defaults, and the
 *    activity predicate is false at the defaults, so nothing
 *    about this unit is ever required of a stock config (the
 *    derived key set / fingerprint chain itself is pinned by
 *    validate-keys: 2,022 keys / abf5a1de… → 2,026 keys /
 *    e0c7b915…).
 *  2 resolution (lib/spriteSheet.ts): strength normalises to
 *    the [0, 1] mix factor with non-finite → 1; a light
 *    component clamps to [-1, 1] with non-finite → fallback.
 *  3 the identity rule: with the variant off (or absent) the
 *    built fragment and vertex are the stock strings,
 *    byte-identical, and the stock fragment never mentions
 *    the shading uniforms.
 *  4 the variant assembly: with spriteShading on, the built
 *    fragment declares each shading uniform exactly once,
 *    defines kaloSpriteShadeMul once and calls it in all
 *    three shape branches, multiplies col by the shade
 *    factor, keeps the stock output line verbatim exactly
 *    once, and spends no extra sampler (the gradient taps
 *    reuse uSpriteImageTex).
 *  5 composition: the variant composes with the sprite
 *    frame channel (its stock call inside the shading block
 *    still swaps to the varying), with OIT accumulation (the
 *    output line still swaps) and with PBR (the PBR tail
 *    carries the same shape block).
 *  6 wiring (source pins): the draw assets pass the variant
 *    to both fragment builds (creation + variant effect,
 *    main + OIT), track it in the variant ref and depend on
 *    the enable key; the per-frame supply writes the three
 *    uniforms through the normalisers.
 */
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'spsh-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const count = (s, sub) => s.split(sub).length - 1;
const samplerCount = (s) => (s.match(/uniform sampler[23]D /g) || []).length;
const braceBalance = (s) => count(s, '{') - count(s, '}');

await build({
  stdin: {
    contents: `
      export { DRAW_FRAG, DRAW_VERT, buildDrawFrag, buildDrawVert } from './components/gpgpuShaderPoints.ts';
      export { spriteShadingActive, normalizeSpriteShadeStrength, normalizeSpriteShadeLightComponent } from './lib/spriteSheet.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  DRAW_FRAG, DRAW_VERT, buildDrawFrag, buildDrawVert,
  spriteShadingActive, normalizeSpriteShadeStrength, normalizeSpriteShadeLightComponent,
  APP_STATE_DEFAULT_GPGPU,
} = lib;

// 1 — key registration / predicate
check('default enable is false', APP_STATE_DEFAULT_GPGPU.gpgpuSpriteShadeEnabled === false);
check('default strength is 1', APP_STATE_DEFAULT_GPGPU.gpgpuSpriteShadeStrength === 1);
check('default light X is 0.5', APP_STATE_DEFAULT_GPGPU.gpgpuSpriteShadeLightX === 0.5);
check('default light Y is 0.7', APP_STATE_DEFAULT_GPGPU.gpgpuSpriteShadeLightY === 0.7);
check('inactive at the defaults', spriteShadingActive(APP_STATE_DEFAULT_GPGPU) === false);
check('inactive when the key is absent', spriteShadingActive({}) === false);
check('inactive for a truthy non-true value', spriteShadingActive({ gpgpuSpriteShadeEnabled: 1 }) === false);
check('active when enabled', spriteShadingActive({ gpgpuSpriteShadeEnabled: true }) === true);

// 2 — resolution
check('strength: undefined → 1', normalizeSpriteShadeStrength(undefined) === 1);
check('strength: NaN → 1', normalizeSpriteShadeStrength(NaN) === 1);
check('strength: -0.5 → 0', normalizeSpriteShadeStrength(-0.5) === 0);
check('strength: 0.25 → 0.25', normalizeSpriteShadeStrength(0.25) === 0.25);
check('strength: 2 → 1', normalizeSpriteShadeStrength(2) === 1);
check('light: undefined → fallback', normalizeSpriteShadeLightComponent(undefined, 0.5) === 0.5);
check('light: NaN → fallback', normalizeSpriteShadeLightComponent(NaN, 0.7) === 0.7);
check('light: -2 → -1', normalizeSpriteShadeLightComponent(-2, 0.5) === -1);
check('light: 0.3 → 0.3', normalizeSpriteShadeLightComponent(0.3, 0.5) === 0.3);
check('light: 5 → 1', normalizeSpriteShadeLightComponent(5, 0.7) === 1);

// 3 — identity rule
check('default fragment is stock', buildDrawFrag() === DRAW_FRAG);
check('empty-options fragment is stock', buildDrawFrag({}) === DRAW_FRAG);
check('variant-off fragment is stock', buildDrawFrag({ spriteShading: false }) === DRAW_FRAG);
check('default vertex is stock', buildDrawVert() === DRAW_VERT);
check('vertex ignores the fragment variant', buildDrawVert({ spriteShading: true }) === DRAW_VERT);
check('stock fragment has no shading uniform', !DRAW_FRAG.includes('uSpriteShade'));
check('stock fragment has no shade factor', !DRAW_FRAG.includes('spriteShadeMul'));

// 4 — variant assembly
const variant = buildDrawFrag({ spriteShading: true });
check('variant differs from stock', variant !== DRAW_FRAG);
check('uSpriteShadeStrength declared once', count(variant, 'uniform float uSpriteShadeStrength;') === 1);
check('uSpriteShadeLightDir declared once', count(variant, 'uniform vec2 uSpriteShadeLightDir;') === 1);
check('uSpriteShadeTexSize declared once', count(variant, 'uniform vec2 uSpriteShadeTexSize;') === 1);
check('shade helper defined once', count(variant, 'float kaloSpriteShadeMul(vec3 spriteN)') === 1);
check('shade helper called in all three branches', count(variant, 'spriteShadeMul = kaloSpriteShadeMul(') === 3);
check('colour multiplied by the shade factor', count(variant, 'col *= spriteShadeMul;') === 1);
check('stock output line kept verbatim once',
  count(variant, 'gl_FragColor = vec4(col, shapeAlpha * uOpacity * opacityMul * vPhaseMix * vDensityMul);') === 1);
check('no extra sampler spent', samplerCount(variant) === samplerCount(DRAW_FRAG),
  `${samplerCount(variant)} vs ${samplerCount(DRAW_FRAG)}`);
check('sprite gradient taps reuse the sprite sampler', count(variant, 'texture2D(uSpriteImageTex, spriteUv +') === 2);
check('mask branch differences the mask itself', count(variant, 'particleShapeMask(uPointShape, pq + vec2(spriteMaskEps') === 1);
check('variant braces balanced', braceBalance(variant) === 0 && braceBalance(DRAW_FRAG) === 0);

// 5 — composition
const withChannel = buildDrawFrag({ spriteShading: true, spriteFrameChannel: true });
check('frame channel swap still applies inside the shading block',
  withChannel.includes('float spriteFrame = vSpriteFrame;') && withChannel.includes('uSpriteShadeStrength'));
const withOit = buildDrawFrag({ spriteShading: true, oitAccum: true });
check('OIT output swap still applies with shading',
  withOit.includes('kaloSpriteShadeMul') && !withOit.includes('gl_FragColor = vec4(col, shapeAlpha * uOpacity * opacityMul * vPhaseMix * vDensityMul);'));
const withPbr = buildDrawFrag({ spriteShading: true, pbr: true });
check('PBR tail carries the shading block', withPbr.includes('kaloSpriteShadeMul') && withPbr.includes('col *= spriteShadeMul;'));

// 6 — wiring (source pins)
const drawAssets = readFileSync(join(ROOT, 'components/useGpgpuDrawAssets.ts'), 'utf8');
check('creation builds (main + OIT) and the variant ref pass the variant', count(drawAssets, 'spriteShading: spriteShadingVariantOn(drawConfig)') === 3);
check('effect rebuilds pass the variant (main + OIT)', count(drawAssets, 'spriteFrameChannel, spriteShading, spriteColor, ageFreeOpacity,') === 2);
check('variant ref tracks shading', drawAssets.includes('drawVariantRef.current.spriteShading === spriteShading'));
check('effect depends on the enable key', drawAssets.includes('config.gpgpuSpriteShadeEnabled'));
check('uniform dictionary holds the three entries',
  drawAssets.includes('uSpriteShadeStrength:') && drawAssets.includes('uSpriteShadeLightDir:') && drawAssets.includes('uSpriteShadeTexSize:'));
const visualUpdates = readFileSync(join(ROOT, 'components/gpgpuVisualUpdates.ts'), 'utf8');
check('per-frame supply writes strength through the normaliser',
  visualUpdates.includes('normalizeSpriteShadeStrength(config.gpgpuSpriteShadeStrength)'));
check('per-frame supply writes the light direction through the normaliser',
  visualUpdates.includes('normalizeSpriteShadeLightComponent(config.gpgpuSpriteShadeLightX, 0.5)')
  && visualUpdates.includes('normalizeSpriteShadeLightComponent(config.gpgpuSpriteShadeLightY, 0.7)'));
check('per-frame supply writes the tex size', visualUpdates.includes('uSpriteShadeTexSize'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

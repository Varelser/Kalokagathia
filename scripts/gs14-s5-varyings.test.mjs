/**
 * GS-14 stage 3, S5 (no-seed / no-light-shadow / no-age
 * varyings): standalone node test.
 *
 * RE-CREATED 2026-12-05: the original file was lost with
 * its isolated tree (project-gs14-speedfetch) before
 * integration. This re-creation pins the same behaviour
 * over the reconstructed sources, which are byte-identical
 * to the manifest deliverables (sha256 5187071c… /
 * 9e301e9a…); the string pins below were measured on those
 * reconstructed sources. This file's own sha256 therefore
 * differs from the lost original's (00f1a81d…) — it is a
 * re-creation, not the original.
 *
 * Pins, for each of the three independent variant groups:
 *  1 the string forms: the vertex drops the group's
 *    computations and declarations, the fragment drops
 *    the declarations and its dead reads resolve to the
 *    constants the disabled consumers would have seen —
 *    each variant string is exactly the stock string with
 *    the documented surgery applied, and carries a sha256
 *    pin. Guards: the light/shadow variant never stands
 *    alongside the shadow tunnel (its compute writes
 *    vShadowMul).
 *  2 composition: the three groups (and candidate B)
 *    apply together as the sum of their surgeries, each
 *    group leaves the others' stock lines untouched, and
 *    no variant spends a sampler.
 *  3 OIT lockstep: the accumulation builders carry the
 *    same removals under oitAccum, over the pinned stock
 *    OIT strings.
 *  4 the predicate truth tables (noSeedVaryingVariantOn /
 *    noLightShadowVaryingsVariantOn / noAgeVaryingsVariantOn
 *    in useGpgpuDrawAssets.ts): one check per consumer,
 *    plus the inert cases.
 *  5 the wiring: both materials' constructions, the
 *    variant record and the swap effect read the
 *    predicates over the resolved config (never the raw
 *    config), the comparison carries the flags, the
 *    rebuild passes them to both materials in lockstep,
 *    and the builder-side guards are in place.
 * The deterministic-capture bit-identity of the rendered
 * frames is a gate-side item (see the unit manifest), NOT
 * judged here — this file pins the string/predicate level.
 */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.gs14s5-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const cnt = (s, sub) => s.split(sub).length - 1;
const samplerCount = (s) => (s.match(/uniform sampler[23]D /g) || []).length;

// The stock lines the variants remove or rewrite, verbatim
// (each occurs exactly once in its assembled shader).
const SEED_WRITE = '    vSeed    = dmHash11(dot(aTexCoord, vec2(127.1, 311.7)));\n';
const LIGHT_WRITE = '    vLightMul = uLightEnabled\n      ? kaloLightMultiplier(worldPos, uLightPos, uLightIntensity, uLightRadius, uLightConeEnabled, uLightConeAngleDeg, uLightConeDir)\n      : 1.0;\n';
const SHADOW_WRITE = '    vShadowMul = kaloShadowMultiplier(worldPos);\n';
const AGE_WRITE = '    vAge = posData.w;\n';
const SEED_DECL = '  varying float vSeed;\n';
const LIGHT_DECL = '  varying float vLightMul;\n';
const SHADOW_DECL = '  varying float vShadowMul;\n';
const NORMAGE_DECL = '  varying float vNormAge;\n';
const NORMAGE_GLOBAL = '  float vNormAge;\n';
const AGE_DECL = '  varying float vAge;\n';
const VERT_AGE_DECL_BLOCK = "  // Sprite rotation (Phase AX): the raw particle age, for the\n  // fragment's age-driven sprite angle (lib/spriteRotation.ts).\n  varying float vAge;\n";
const LIGHT_MUL = '    col *= vLightMul;\n';
const SHADOW_MUL = '    col *= vShadowMul;\n';
const FETCH_PAIR = '    vec3 vel      = texture2D(uVelTex, particleUv).xyz;\n    vSpeed   = clamp(length(vel) / 80.0, 0.0, 1.0);';
const SPEED_OFF = '    vSpeed   = 0.0;';
const SPRITE_ROT_BLOCK = `    float spriteRotAngle = 0.0;
    if (uSpriteRotInitial != 0.0 || uSpriteRotSpeed != 0.0) {
      float seedMul = 1.0 + (vSeed * 2.0 - 1.0) * uSpriteRotRandom;
      float ageInt = uSpriteRotDamping > 0.0
        ? (1.0 - exp(-uSpriteRotDamping * max(vAge, 0.0))) / uSpriteRotDamping
        : max(vAge, 0.0);
      spriteRotAngle = uSpriteRotInitial + uSpriteRotSpeed * seedMul * ageInt;
    }`;

await build({
  stdin: {
    contents: `
      export { buildDrawVert, buildDrawFrag, DRAW_VERT, DRAW_FRAG } from './components/gpgpuShaderPoints.ts';
      export { noSeedVaryingVariantOn, noLightShadowVaryingsVariantOn, noAgeVaryingsVariantOn } from './components/useGpgpuDrawAssets.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { buildDrawVert, buildDrawFrag, DRAW_VERT, DRAW_FRAG,
  noSeedVaryingVariantOn, noLightShadowVaryingsVariantOn, noAgeVaryingsVariantOn,
  APP_STATE_DEFAULT_GPGPU: D } = lib;
const cfg = (over) => ({ ...D, ...over });
const graphFor = (source) => JSON.stringify({ v: 1,
  nodes: [{ id: 'n1', kind: 'input', params: { source } }, { id: 'n2', kind: 'output', params: {} }],
  edges: [{ from: 'n1', fromPort: 'value', to: 'n2', toPort: 'color' }] });
const nodeCfg = (source) => ({ gpgpuNodeColorEnabled: true, gpgpuNodeColorGraph: graphFor(source) });

// The documented surgeries, restated over the stock strings.
const vertSeed = (s) => s.replace(SEED_WRITE, '').replace(SEED_DECL, '');
const vertLs = (s) => s.replace(LIGHT_WRITE, '').replace(SHADOW_WRITE, '').replace(LIGHT_DECL, '').replace(SHADOW_DECL, '');
const vertAge = (s) => s.replace(NORMAGE_DECL, NORMAGE_GLOBAL).replace(AGE_WRITE, '').replace(VERT_AGE_DECL_BLOCK, '');
const fragAge = (s) => s.replace(NORMAGE_DECL, '').replace(AGE_DECL, '')
  .replace(SPRITE_ROT_BLOCK, '    float spriteRotAngle = 0.0;')
  .split('vNormAge').join('0.5').split('vAge').join('0.0');
const fragSeed = (s) => s.replace(SEED_DECL, '').split('vSeed').join('0.0');
const fragLs = (s) => s.replace(LIGHT_MUL, '').replace(SHADOW_MUL, '').replace(LIGHT_DECL, '').replace(SHADOW_DECL, '');

// --- 1a. seed: string forms ---------------------------------------------
{
  const v = buildDrawVert({ noSeedVarying: true });
  const f = buildDrawFrag({ noSeedVarying: true });
  check('seed vertex: the hash write and declaration leave, no vSeed remains',
    !v.includes(SEED_WRITE) && !v.includes(SEED_DECL) && cnt(v, 'vSeed') === 0);
  check('seed vertex is exactly the stock string minus the seed lines', vertSeed(DRAW_VERT) === v);
  check('seed vertex pin', sha256(v) === 'b500dcdb459200c3839b7134f14ac171ef1090d8cbd6a2dae5b5d5d08c0d71da', sha256(v));
  check('seed fragment: the declaration leaves and every read resolves to 0.0',
    !f.includes(SEED_DECL) && cnt(f, 'vSeed') === 0);
  check('seed fragment is exactly the stock string with vSeed resolved', fragSeed(DRAW_FRAG) === f);
// re-pinned by FIX-AGE-FLICKER: stock draw fragment changed (age-fade windows doubled); pins follow the measured current values. Design-value follow-up, not an assertion weakening.
  check('seed fragment pin', sha256(f) === 'af633efd0f39d6f84dcf1358092cf63f7d4288679428a4aa382acf88fb6cae34', sha256(f));
  check('the seed hash survives elsewhere (dmHash11 count drops by exactly one)',
    cnt(DRAW_VERT, 'dmHash11') === 6 && cnt(v, 'dmHash11') === 5,
    `${cnt(DRAW_VERT, 'dmHash11')} -> ${cnt(v, 'dmHash11')}`);
}

// --- 1b. light/shadow: string forms ---------------------------------------
{
  const v = buildDrawVert({ noLightShadowVaryings: true });
  const f = buildDrawFrag({ noLightShadowVaryings: true });
  check('light/shadow vertex: the light ternary and the shadow call leave',
    !v.includes(LIGHT_WRITE) && !v.includes(SHADOW_WRITE));
  check('light/shadow vertex: both declarations leave, no trace remains',
    !v.includes(LIGHT_DECL) && !v.includes(SHADOW_DECL) && cnt(v, 'vLightMul') === 0 && cnt(v, 'vShadowMul') === 0);
  check('light/shadow vertex is exactly the stock string minus the four lines', vertLs(DRAW_VERT) === v);
  check('light/shadow vertex pin', sha256(v) === 'd68742ea32c5f934f7ebc356e080af9a6af01fc1edadb656ef4d756c43dd3bee', sha256(v));
  check('light/shadow fragment: the two identity multiplies leave',
    !f.includes(LIGHT_MUL) && !f.includes(SHADOW_MUL));
  check('light/shadow fragment: both declarations leave',
    !f.includes(LIGHT_DECL) && !f.includes(SHADOW_DECL) && cnt(f, 'vShadowMul') === 0);
  check('light/shadow fragment is exactly the stock string minus the four lines', fragLs(DRAW_FRAG) === f);
  check('light/shadow fragment pin', sha256(f) === '40af45b0379b5f3b3c123176716973e8d218bf03147c74e9646db430b39a003c', sha256(f));
  const tunnel = buildDrawVert({ noLightShadowVaryings: true, shadowTunnel: true });
  check('the variant never stands alongside the shadow tunnel',
    tunnel.includes(LIGHT_WRITE) && tunnel.includes(SHADOW_WRITE));
}

// --- 1c. age: string forms --------------------------------------------------
{
  const v = buildDrawVert({ noAgeVaryings: true });
  const f = buildDrawFrag({ noAgeVaryings: true });
  check('age vertex: the vAge write leaves and no vAge remains',
    !v.includes(AGE_WRITE) && cnt(v, 'vAge') === 0);
  check('age vertex: vNormAge stays as a plain global with its own reads intact',
    !v.includes(NORMAGE_DECL) && v.includes(NORMAGE_GLOBAL) && cnt(v, 'vNormAge') === 5,
    `${cnt(v, 'vNormAge')}`);
  check('age vertex: the vAge declaration block leaves', !v.includes(VERT_AGE_DECL_BLOCK));
  check('age vertex is exactly the stock string with the age surgery applied', vertAge(DRAW_VERT) === v);
  check('age vertex pin', sha256(v) === '6eac70107b49df82faf02692b53c7856aab10531e2b16d5e9726567df86f5730', sha256(v));
  check('age fragment: both declarations leave',
    !f.includes(NORMAGE_DECL) && !f.includes(AGE_DECL));
  check('age fragment: the dead reads resolve to constants (no vNormAge / vAge left)',
    cnt(f, 'vNormAge') === 0 && cnt(f, 'vAge') === 0);
  check('age fragment is exactly the stock string with the age surgery applied', fragAge(DRAW_FRAG) === f);
  check('age fragment pin', sha256(f) === 'd97f0152fb3f09f9f7611366be94298efde8f7f93a1f69963147a24ea8a55a38', sha256(f));
}

// --- 2. composition ---------------------------------------------------------
{
  const vAll = buildDrawVert({ noSpeedFetch: true, noSeedVarying: true, noLightShadowVaryings: true, noAgeVaryings: true });
  const fAll = buildDrawFrag({ noSeedVarying: true, noLightShadowVaryings: true, noAgeVaryings: true });
  check('combined vertex is exactly the sum of the four surgeries',
    vertAge(vertLs(vertSeed(DRAW_VERT))).replace(FETCH_PAIR, SPEED_OFF) === vAll);
  check('combined fragment is exactly the sum of the three surgeries',
    fragLs(fragSeed(fragAge(DRAW_FRAG))) === fAll);
  check('combined vertex pin', sha256(vAll) === '36e59442b64f0931f0d8b2cdc9df1783271de8f2345400d2f73cd2f43e0079bb', sha256(vAll));
  check('combined fragment pin', sha256(fAll) === 'a70bca4721938c03efd2efc354811d0dfe8216b14b2b81e554b3630caf5c4799', sha256(fAll));
  check('independence: candidate B keeps the seed write, the seed variant keeps the fetch pair',
    cnt(buildDrawVert({ noSpeedFetch: true }), SEED_WRITE) === 1
      && cnt(buildDrawVert({ noSeedVarying: true }), FETCH_PAIR) === 1);
  check('independence: the age variant keeps the light write, the light/shadow fragment keeps the age declaration',
    cnt(buildDrawVert({ noAgeVaryings: true }), LIGHT_WRITE) === 1
      && cnt(buildDrawFrag({ noLightShadowVaryings: true }), NORMAGE_DECL) === 1);
  check('sampler counts unchanged by every S5 variant',
    samplerCount(vAll) === samplerCount(DRAW_VERT) && samplerCount(DRAW_VERT) === 8
      && samplerCount(fAll) === samplerCount(DRAW_FRAG) && samplerCount(DRAW_FRAG) === 5,
    `vert ${samplerCount(DRAW_VERT)} -> ${samplerCount(vAll)}, frag ${samplerCount(DRAW_FRAG)} -> ${samplerCount(fAll)}`);
}

// --- 3. OIT lockstep ----------------------------------------------------------
{
  check('stock OIT vertex pin', sha256(buildDrawVert({ oitAccum: true })) === '4fbbd3a94627177c59d72acd3554e58b1d3284cac4e793e6dde88dc25b4ca462',
    sha256(buildDrawVert({ oitAccum: true })));
  check('stock OIT fragment pin', sha256(buildDrawFrag({ oitAccum: true })) === 'ddc280a6af79a6cccdb81bd6c7b12d962f1d4d11f91169bf8b999cab9fb03fee',
    sha256(buildDrawFrag({ oitAccum: true })));
  const vBOit = buildDrawVert({ noSpeedFetch: true, oitAccum: true });
  check('OIT vertex carries candidate B (pin + the constant write)',
    sha256(vBOit) === 'f32b22d35ab6e1a1f0a20066bde0c2a3a00d936e6f4d12e4a5986cccc61355d1' && vBOit.includes(SPEED_OFF),
    sha256(vBOit));
  const vS5Oit = buildDrawVert({ noSeedVarying: true, noLightShadowVaryings: true, noAgeVaryings: true, oitAccum: true });
  check('OIT vertex carries S5 (pin)', sha256(vS5Oit) === 'a9268083b18d47a4c8aed0e87852d399f27fbbc3284a8379996f6c581455dc45', sha256(vS5Oit));
  const fS5Oit = buildDrawFrag({ noSeedVarying: true, noLightShadowVaryings: true, noAgeVaryings: true, oitAccum: true });
  check('OIT fragment carries S5 (pin)', sha256(fS5Oit) === '8b7d520a85b5df0788314ce5f8d2f2cd0966783b0857cbf1cb3f36b957a8614b', sha256(fS5Oit));
  check('OIT fragment removals match the main draw (no vSeed / vNormAge / vAge, no multiplies)',
    cnt(fS5Oit, 'vSeed') === 0 && cnt(fS5Oit, 'vNormAge') === 0 && cnt(fS5Oit, 'vAge') === 0
      && !fS5Oit.includes(LIGHT_MUL) && !fS5Oit.includes(SHADOW_MUL));
}

// --- 4a. seed predicate truth table -------------------------------------------
{
  check('seed predicate stands at the defaults', noSeedVaryingVariantOn(cfg({})) === true);
  check('a turning sprite rotation blocks it (speed)', noSeedVaryingVariantOn(cfg({ gpgpuSpriteRotSpeed: 0.5 })) === false);
  check('a turning sprite rotation blocks it (initial)', noSeedVaryingVariantOn(cfg({ gpgpuSpriteRotInitial: 0.25 })) === false);
  check('the spin channel carrying the angle leaves it standing',
    noSeedVaryingVariantOn(cfg({ gpgpuSpriteRotSpeed: 0.5, gpgpuSpinEnabled: true })) === true);
  check('the prism gradient driver blocks it',
    noSeedVaryingVariantOn(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: 'prism' })) === false);
  check('a non-prism gradient driver leaves it standing',
    noSeedVaryingVariantOn(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: 'spatial' })) === true);
  check('a sprite image blocks it', noSeedVaryingVariantOn(cfg({ gpgpuSpriteImage: 'data:x' })) === false);
  check('a seed-reading point shape blocks it (star)', noSeedVaryingVariantOn(cfg({ gpgpuPointShape: 'star' })) === false);
  check('a seed-free point shape leaves it standing (sphere)', noSeedVaryingVariantOn(cfg({ gpgpuPointShape: 'sphere' })) === true);
  check('a node graph reading the seed input blocks it', noSeedVaryingVariantOn(cfg(nodeCfg('seed'))) === false);
  check('a node graph reading another input leaves it standing', noSeedVaryingVariantOn(cfg(nodeCfg('speed'))) === true);
}

// --- 4b. light/shadow predicate truth table --------------------------------------
{
  check('light/shadow predicate stands at the defaults', noLightShadowVaryingsVariantOn(cfg({})) === true);
  check('an enabled light blocks it', noLightShadowVaryingsVariantOn(cfg({ gpgpuLightEnabled: true })) === false);
  check('a live shadow supply blocks it',
    noLightShadowVaryingsVariantOn(cfg({ gpgpuShadowEnabled: true, gpgpuShadowStrength: 0.5 })) === false);
  check('a shadow at strength 0 leaves it standing',
    noLightShadowVaryingsVariantOn(cfg({ gpgpuShadowEnabled: true, gpgpuShadowStrength: 0 })) === true);
  check('a strength named while the shadow is disabled leaves it standing',
    noLightShadowVaryingsVariantOn(cfg({ gpgpuShadowStrength: 0.5 })) === true);
}

// --- 4c. age predicate truth table ------------------------------------------------
{
  check('age predicate stands at the defaults', noAgeVaryingsVariantOn(cfg({})) === true);
  check('the age system blocks it', noAgeVaryingsVariantOn(cfg({ gpgpuAgeEnabled: true })) === false);
  check('age colour blocks it', noAgeVaryingsVariantOn(cfg({ gpgpuAgeColorEnabled: true })) === false);
  check('the age curve opacity blocks it', noAgeVaryingsVariantOn(cfg({ gpgpuAgeCurveOpacityEnabled: true })) === false);
  check('the life gradient driver blocks it',
    noAgeVaryingsVariantOn(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: 'life' })) === false);
  check('the prism gradient driver blocks it',
    noAgeVaryingsVariantOn(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: 'prism' })) === false);
  check('the image gradient driver blocks it',
    noAgeVaryingsVariantOn(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: 'image' })) === false);
  check('the blackbody gradient driver blocks it',
    noAgeVaryingsVariantOn(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: 'blackbody' })) === false);
  check('the non-age gradient drivers leave it standing (velocity / spatial / height / noise)',
    ['velocity', 'spatial', 'height', 'noise'].every((d) => noAgeVaryingsVariantOn(cfg({ gpgpuGradEnabled: true, gpgpuGradDriver: d })) === true));
  check('a sprite image blocks it', noAgeVaryingsVariantOn(cfg({ gpgpuSpriteImage: 'data:x' })) === false);
  check('a turning sprite rotation blocks it', noAgeVaryingsVariantOn(cfg({ gpgpuSpriteRotSpeed: 0.5 })) === false);
  check('the spin channel carrying the angle leaves it standing',
    noAgeVaryingsVariantOn(cfg({ gpgpuSpriteRotSpeed: 0.5, gpgpuSpinEnabled: true })) === true);
  check('a node graph reading the age input blocks it', noAgeVaryingsVariantOn(cfg(nodeCfg('age'))) === false);
  check('a node graph reading the age-seconds input blocks it', noAgeVaryingsVariantOn(cfg(nodeCfg('ageSeconds'))) === false);
  check('a node graph reading another input leaves it standing', noAgeVaryingsVariantOn(cfg(nodeCfg('speed'))) === true);
}

// --- 5. wiring ----------------------------------------------------------------------
{
  const hookSource = readFileSync(join(ROOT, 'components', 'useGpgpuDrawAssets.ts'), 'utf8');
  const pointsSource = readFileSync(join(ROOT, 'components', 'gpgpuShaderPoints.ts'), 'utf8');
  check('both materials and the variant record read all three predicates',
    cnt(hookSource, 'noSeedVarying: noSeedVaryingVariantOn(drawConfig)') === 5
      && cnt(hookSource, 'noLightShadowVaryings: noLightShadowVaryingsVariantOn(drawConfig)') === 5
      && cnt(hookSource, 'noAgeVaryings: noAgeVaryingsVariantOn(drawConfig)') === 5,
    `${cnt(hookSource, 'noSeedVarying: noSeedVaryingVariantOn(drawConfig)')}/${cnt(hookSource, 'noLightShadowVaryings: noLightShadowVaryingsVariantOn(drawConfig)')}/${cnt(hookSource, 'noAgeVaryings: noAgeVaryingsVariantOn(drawConfig)')}`);
  check('the predicates never read the raw config',
    !hookSource.includes('noSeedVaryingVariantOn(config)')
      && !hookSource.includes('noLightShadowVaryingsVariantOn(config)')
      && !hookSource.includes('noAgeVaryingsVariantOn(config)'));
  check('the swap comparison carries all three flags',
    hookSource.includes('.noSeedVarying === noSeedVarying')
      && hookSource.includes('.noLightShadowVaryings === noLightShadowVaryings')
      && hookSource.includes('.noAgeVaryings === noAgeVaryings'));
  // PIN RE-RECORDED 2026-12-10 (PM-G): the swap rebuild's
  // argument list gained the group-materials flag
  // (groupMaterials: gm) between ageFreeSize and noSpeedFetch,
  // because the rebuild now also passes the group-material
  // variant to both materials. The three varying flags are
  // still passed in lockstep, unchanged.
  check('the swap rebuild passes the flags to both materials in lockstep',
    hookSource.includes('ageFreeSize, groupMaterials: gm, noSpeedFetch, noSeedVarying, noLightShadowVaryings, noAgeVaryings, fieldGenGlsl')
      && hookSource.includes('noSeedVarying, noLightShadowVaryings, noAgeVaryings, fieldGenGlsl'));
  check('the builder-side guards are in place (frame channel / shadow tunnel)',
    pointsSource.includes('!!options?.noSpeedFetch && !spriteFrameChannel')
      && pointsSource.includes('!!options?.noLightShadowVaryings && !shadowTunnel'));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

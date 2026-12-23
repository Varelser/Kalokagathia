// GS-03 gap closure, unit 1 — stage A (lineage texture) and
// gap 2 (slot inheritance rates). Design:
// kalokagathia-pro/expanded-ruler/prep2/gs03-gaps-design-sheet.md
// §1.1 (stage A) / §2 (rates); unit 2 (stage B, the Aux-side
// REP) is NOT part of this test.
//
// Cases:
//  1 new keys: defaults are the identity values (rates 1,
//    lineage 0)
//  2 activation resolution: the slot-mix variant engages
//    only while the colour read exists AND a rate differs
//    from 1; slots off / colour off make the rates inert
//    (the priority of the design §2.3); lineage is its own
//    switch
//  3 CPU twins: the slot mix (1 = verbatim, 0 = base, the
//    base-value parameter), the level-1 lineage record, the
//    chain propagation (snapshot + cohort carried, the
//    generation advancing over two hops)
//  4 default-configuration invariance: every builder with
//    no / identity options returns the pre-unit-1 strings
//    byte-for-byte (the draw inherit sample included), and
//    the default config resolves every new variant off
//  5 slot-mix draw variant: the uniform is declared once,
//    the sample mixes per slot toward the base value (0)
//    before the stock clamp; composes with shadow map
//  6 lineage fragments: the parent index derivation, the
//    REP .g read through uMainRepTex, the cohort key, the
//    chain propagation lines, the sparse discard, no
//    self-sampling
//  7 wiring pins: passes drive both lineage writes, the
//    runtime allocates targets only while the key is on,
//    the scene passes target + REP texture level to level,
//    the draw assets swap on the slot-mix condition and
//    the scene syncs the rate uniform per level
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gs03u1-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const count = (s, sub) => s.split(sub).length - 1;

await build({
  stdin: {
    contents: `
      export {
        AUX_DRAW_VERT, AUX_DRAW_FRAG,
        buildAuxDrawVert, buildAuxDrawFrag,
        buildAuxLineageFrag, AUX_LINEAGE_FRAG, AUX_CHAIN_LINEAGE_FRAG,
      } from './components/gpgpuShaderAux.ts';
      export {
        auxInheritColorActive, auxInheritSlotMixActive,
        auxInheritSlotMixValue, auxInheritSlotMix,
        auxLineageEnabled, auxLineageFromMain, auxLineageFromParent,
      } from './lib/auxInherit.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  AUX_DRAW_VERT, AUX_DRAW_FRAG,
  buildAuxDrawVert, buildAuxDrawFrag,
  buildAuxLineageFrag, AUX_LINEAGE_FRAG, AUX_CHAIN_LINEAGE_FRAG,
  auxInheritColorActive, auxInheritSlotMixActive,
  auxInheritSlotMixValue, auxInheritSlotMix,
  auxLineageEnabled, auxLineageFromMain, auxLineageFromParent,
  APP_STATE_DEFAULT_GPGPU,
} = lib;

const D = APP_STATE_DEFAULT_GPGPU;
const cfg = (over = {}) => ({
  gpgpuAuxInheritSlots: D.gpgpuAuxInheritSlots,
  gpgpuAuxInheritColor: D.gpgpuAuxInheritColor,
  gpgpuAuxInheritSlot0Mix: D.gpgpuAuxInheritSlot0Mix,
  gpgpuAuxInheritSlot1Mix: D.gpgpuAuxInheritSlot1Mix,
  gpgpuAuxInheritSlot2Mix: D.gpgpuAuxInheritSlot2Mix,
  gpgpuAuxLineageEnabled: D.gpgpuAuxLineageEnabled,
  ...over,
});

// ── 1. new keys: identity defaults ──────────────────────────
check('1a default slot rates are all 1 (verbatim inheritance)',
  D.gpgpuAuxInheritSlot0Mix === 1 && D.gpgpuAuxInheritSlot1Mix === 1 && D.gpgpuAuxInheritSlot2Mix === 1);
check('1b default gpgpuAuxLineageEnabled is 0 (never generated)',
  D.gpgpuAuxLineageEnabled === 0);

// ── 2. activation resolution ────────────────────────────────
check('2a default config: slot-mix variant off, lineage off',
  auxInheritSlotMixActive(cfg()) === false && auxLineageEnabled(cfg()) === false);
check('2b a rate off 1 engages the variant only with the colour read live',
  auxInheritSlotMixActive(cfg({ gpgpuAuxInheritColor: 0.5, gpgpuAuxInheritSlot1Mix: 0.25 })) === true
  && auxInheritSlotMixActive(cfg({ gpgpuAuxInheritSlot1Mix: 0.25 })) === false);
check('2c slots off makes the rates inert (priority, design §2.3)',
  auxInheritSlotMixActive(cfg({ gpgpuAuxInheritSlots: 0, gpgpuAuxInheritColor: 0.5, gpgpuAuxInheritSlot0Mix: 0 })) === false);
check('2d colour off (the colour-master resolution) makes the rates inert',
  auxInheritColorActive(cfg({ gpgpuAuxInheritColor: 0.5 })) === true
  && auxInheritSlotMixActive(cfg({ gpgpuAuxInheritColor: 0, gpgpuAuxInheritSlot2Mix: 0 })) === false);
check('2e lineage is its own switch, independent of the inheritance keys',
  auxLineageEnabled(cfg({ gpgpuAuxLineageEnabled: 1 })) === true
  && auxLineageEnabled(cfg({ gpgpuAuxLineageEnabled: 1, gpgpuAuxInheritSlots: 0 })) === true);

// ── 3. CPU twins ────────────────────────────────────────────
check('3a slot mix at rate 1 returns the parent value verbatim',
  auxInheritSlotMixValue(0.7, 1) === 0.7 && auxInheritSlotMixValue(-2.5, 1) === -2.5);
check('3b slot mix at rate 0 returns the base value (0 in the product read)',
  auxInheritSlotMixValue(0.7, 0) === 0 && auxInheritSlotMixValue(0.7, 0, 0.3) === 0.3);
check('3c slot mix interpolates per slot',
  auxInheritSlotMixValue(0.8, 0.25) === 0.2
  && JSON.stringify(auxInheritSlotMix([0.8, 0.4, -1], cfg({ gpgpuAuxInheritSlot0Mix: 0.5, gpgpuAuxInheritSlot2Mix: 0 })))
    === JSON.stringify([0.4, 0.4, 0]));
{
  const t = auxLineageFromMain(1234, 0.25);
  check('3d level-1 lineage record: parentId, snapshot = cohort key, generation 1',
    t[0] === 1234 && t[1] === 0.25 && t[2] === 0.25 && t[3] === 1);
  const child = auxLineageFromParent(77, t);
  const grandchild = auxLineageFromParent(78, child);
  check('3e chain lineage: snapshot and cohort propagate, generation advances',
    child[0] === 77 && child[1] === 0.25 && child[2] === 0.25 && child[3] === 2
    && grandchild[0] === 78 && grandchild[1] === 0.25 && grandchild[3] === 3);
  check('3f no-REP birth records the no-membership snapshot 0',
    auxLineageFromMain(5, 0)[1] === 0 && auxLineageFromMain(5, 0)[2] === 0);
}

// ── 4. default-configuration invariance ─────────────────────
check('4a stock draw strings are the builders with no options',
  buildAuxDrawVert() === AUX_DRAW_VERT && buildAuxDrawFrag() === AUX_DRAW_FRAG);
check('4b identity slotMix option leaves the inherit draw vertex byte-identical',
  buildAuxDrawVert({ inherit: true, slotMix: false }) === buildAuxDrawVert({ inherit: true })
  && buildAuxDrawVert({ slotMix: true }) === AUX_DRAW_VERT);
check('4c the stock inherit sample line is unchanged',
  buildAuxDrawVert({ inherit: true }).includes('vInheritRgb = clamp(texture2D(uAuxInheritTex, aTexCoord).rgb, 0.0, 1.0);')
  && !buildAuxDrawVert({ inherit: true }).includes('uAuxInheritSlotMix'));
check('4d the default config resolves the slot-mix variant off (draw assets keep stock strings)',
  auxInheritSlotMixActive(cfg()) === false);

// ── 5. slot-mix draw variant ────────────────────────────────
{
  const vert = buildAuxDrawVert({ inherit: true, slotMix: true });
  check('5a slot-mix variant declares the rate uniform exactly once',
    count(vert, 'uniform vec3 uAuxInheritSlotMix;') === 1);
  check('5b slot-mix sample mixes toward the base value before the stock clamp',
    vert.includes('vInheritRgb = clamp(mix(vec3(0.0), texture2D(uAuxInheritTex, aTexCoord).rgb, uAuxInheritSlotMix), 0.0, 1.0);'));
  check('5c slot-mix variant differs from the stock inherit vertex',
    vert !== buildAuxDrawVert({ inherit: true }));
  const both = buildAuxDrawVert({ inherit: true, slotMix: true, shadowMap: true });
  check('5d slot-mix composes with the shadow-map variant',
    both.includes('uAuxInheritSlotMix') && both.includes('vShadowMapMul'));
}

// ── 6. lineage fragments ────────────────────────────────────
{
  check('6a level-1 lineage derives parentId from the captured source uv',
    AUX_LINEAGE_FRAG.includes('float parentIdx = floor(gAuxSpawnSrcUv.y * uMainTexSizeF) * uMainTexSizeF + floor(gAuxSpawnSrcUv.x * uMainTexSizeF);'));
  check('6b level-1 lineage reads the parent REP .g through uMainRepTex',
    AUX_LINEAGE_FRAG.includes('float parentRepG = texture2D(uMainRepTex, gAuxSpawnSrcUv).g;')
    && AUX_LINEAGE_FRAG.includes('gl_FragColor = vec4(parentIdx, parentRepG, parentRepG, 1.0);'));
  check('6c chain lineage propagates the snapshot and advances the generation',
    AUX_CHAIN_LINEAGE_FRAG.includes('vec4 parentLineage = texture2D(uSrcLineageTex, gAuxSpawnSrcUv);')
    && AUX_CHAIN_LINEAGE_FRAG.includes('parentLineage.a + 1.0'));
  check('6d both lineage writes are sparse (discard on non-spawning texels)',
    AUX_LINEAGE_FRAG.includes('discard;') && AUX_CHAIN_LINEAGE_FRAG.includes('discard;'));
  check('6e neither lineage write samples its own target',
    !AUX_LINEAGE_FRAG.includes('uLineageTex') && !AUX_CHAIN_LINEAGE_FRAG.includes('uLineageTex'));
  check('6f lineage builders with no options return the stock fragments',
    buildAuxLineageFrag() === AUX_LINEAGE_FRAG && buildAuxLineageFrag({ chain: true }) === AUX_CHAIN_LINEAGE_FRAG);
}

// ── 7. wiring pins ──────────────────────────────────────────
{
  const passes = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
  const scene = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
  const runtime = readFileSync(join(ROOT, 'components', 'useGpgpuRuntime.ts'), 'utf8');
  const assets = readFileSync(join(ROOT, 'components', 'useGpgpuSimulationAssets.ts'), 'utf8');
  const drawAssets = readFileSync(join(ROOT, 'components', 'useGpgpuDrawAssets.ts'), 'utf8');
  check('7a passes drive the level-1 lineage write with the REP texture',
    passes.includes('linU.uMainRepTex.value = lineage.mainRepTex'));
  check('7b passes drive the chain lineage propagation',
    passes.includes('linU.uSrcLineageTex.value = lineage.srcLineageTex'));
  check('7c runtime allocates lineage targets only while the key is on',
    runtime.includes('auxLineageRtRef.current = auxLineageOn ? createAuxInheritTarget(gl) : null')
    && runtime.includes('auxLineageOn && auxDepth >= 2'));
  check('7d scene passes the level-1 lineage target + REP texture',
    scene.includes('lineage: auxLineageRtRef.current')
    && scene.includes('mainRepTex: ruleLiveTexture'));
  check('7e scene passes the chain lineage level to level',
    scene.includes('srcLineageTex: auxLineageRtRef.current.texture')
    && scene.includes('srcLineageTex: aux2LineageRtRef.current.texture'));
  // Pin updated at U3-6b (full-emitter): the Aux builder calls gained the
  // fullPlacement / fromFilter variant dimensions. Assertions updated
  // minimally — see the U3-6b implementation record.
  check('7f assets build the lineage materials and swap variants with the inherit pair',
    assets.includes('buildAuxLineageFrag({ chain: true, emit: auxEmitChainActive(config), fullPlacement: auxFullPlacementChainActive(config) })')
    && assets.includes('setAuxLineageMat(rebuildAuxMaterial(auxLineageMat, buildAuxLineageFrag({ sdfSplash, emit, ruleSpawn, trail, trailAb, fullPlacement, fromFilter })))'));
  check('7g draw assets select the slot-mix variant through the shared predicate',
    drawAssets.includes('slotMix: auxInheritSlotMixActive(drawConfig)')
    && drawAssets.includes('auxInheritSlotMixActive(drawConfig)'));
  check('7h scene syncs the slot-rate uniform per level',
    count(scene, 'uAuxInheritSlotMix.value.set(') === 3);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

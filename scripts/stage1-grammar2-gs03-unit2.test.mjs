// GS-03 gap closure, unit 2 — stage B (the Aux-side REP).
// Design: kalokagathia-pro/expanded-ruler/prep2/gs03-gaps-
// design-sheet.md §1.1 (stage B) / §6 (the second-instance
// decision and its reservation: the Aux-effective action
// enumeration is fixed BEFORE implementation — case 2 pins
// it, and the enumeration's reasoning lives in
// lib/gpgpuParticleRulesLive.ts above
// AUX_REP_EFFECTIVE_ACTIONS).
//
// Cases:
//  1 new key: gpgpuAuxRulesEnabled defaults to 0 and the
//    activation predicate follows it
//  2 the fixed enumeration: set-state / set-group only
//  3 builder gating: no Aux-effective + representable live
//    rule -> no fragment (the instance never stands)
//  4 fragment shape: snapshot read of the Aux REP's own
//    previous .g, the full-permit aggregate constant, the
//    conditional supplies (sim vars / sdf), and the absence
//    of every main-only supply (ext / density / contact /
//    predation / hold)
//  5 representability: slot 3+, names resolving to slot 3+,
//    den, hit / hits, prey / pred / predhold / predage,
//    predicate targets over slot 3+, group defs over
//    slot 3+
//  6 CPU twin: snapshot semantics (a transition is not
//    visible to later conditions in the same step), rule
//    order last-wins, the set-group proxy derived from the
//    FULL live list (an Aux-excluded set-group still
//    occupies its index), and agreement with the main twin
//    on a shared scenario
//  7 seed twins: the fixed initial texel with the birth
//    snapshot, the chain propagation from the parent's
//    lineage texel
//  8 normalisation: the rules key resolves the lineage key
//    on with it; off / already-on configs are untouched
//  9 seed fragments: the lineage event structure with the
//    REP-texel output (24351.0 mask, the snapshot .g, zero
//    condition bits / display), level 1 and chain forms
// 10 wiring pins: the runtime allocates lineage targets
//    from the resolved config, the passes drive both seed
//    writes after the lineage writes, the scene builds /
//    lifecycles / evaluates the per-level passes and hands
//    the read targets to the seed writes, the assets swap
//    the seed pair in step with the lineage pair, the eval
//    pass exposes its read target
// 11 default invariance: with the key off (the default
//    config), the Aux fragment builder is never consulted
//    by the scene (the auxRulesEnabled gate), and the main
//    REP fragment for a shared rule list is the stock one
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gs03u2-')), 'bundle.mjs');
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
        resolveLiveParticleRules, classifyLiveRules,
        buildRuleEvalFragment, buildAuxRuleEvalFragment,
        evaluateLiveRuleStep, evaluateAuxRuleStep,
        resolveAuxRepEntries, liveRuleActionEffectiveOnAux,
        liveRuleAuxRepresentable, AUX_REP_EFFECTIVE_ACTIONS,
        liveGroupStateValue, LIVE_RULE_MASK_FULL_PERMIT,
      } from './lib/gpgpuParticleRulesLive.ts';
      export {
        auxRulesEnabled, auxRepSeedTexel, auxRepSeedFromParentLineage,
      } from './lib/auxRep.ts';
      export {
        buildAuxRepSeedFrag, AUX_REP_SEED_FRAG, AUX_CHAIN_REP_SEED_FRAG,
        buildAuxLineageFrag, AUX_LINEAGE_FRAG,
      } from './components/gpgpuShaderAux.ts';
      export { resolveAuxRulesLineage, normalizeConfig } from './lib/appStateConfigNormalization.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  resolveLiveParticleRules, classifyLiveRules,
  buildRuleEvalFragment, buildAuxRuleEvalFragment,
  evaluateLiveRuleStep, evaluateAuxRuleStep,
  resolveAuxRepEntries, liveRuleActionEffectiveOnAux,
  liveRuleAuxRepresentable, AUX_REP_EFFECTIVE_ACTIONS,
  liveGroupStateValue, LIVE_RULE_MASK_FULL_PERMIT,
  auxRulesEnabled, auxRepSeedTexel, auxRepSeedFromParentLineage,
  buildAuxRepSeedFrag, AUX_REP_SEED_FRAG, AUX_CHAIN_REP_SEED_FRAG,
  buildAuxLineageFrag, AUX_LINEAGE_FRAG,
  resolveAuxRulesLineage, normalizeConfig,
  APP_STATE_DEFAULT_GPGPU,
} = lib;

const D = APP_STATE_DEFAULT_GPGPU;
const NAMES = ['a', 'b', 'c', 'd'];
const NAMES2 = ['i', 'j', 'k', 'l'];
const OPTS = { names: NAMES, names2: NAMES2, groupDefs: [], densityAvailable: false };
const rule = (id, action, condition = '', target = { type: 'all' }, extra = {}) => ({
  id, enabled: true, target, condition, action, ...extra,
});
const J = (v) => JSON.stringify(v);
const resolved = (rules) => resolveLiveParticleRules(J(rules));
const classify = (rules, opts = OPTS) => classifyLiveRules(resolved(rules), opts);
const ZEROS = [0, 0, 0, 0, 0, 0, 0, 0];
const VARS = { vel: 0, age: 0, rad: 0, t: 0, den: 0, sdf: 1e6 };
const auxStep = (classified, state, slots = ZEROS, vars = {}) => evaluateAuxRuleStep(classified, {
  slots, vars: { ...VARS, state, ...vars },
}, OPTS);

// ── 1. new key ─────────────────────────────────────────────
check('1a default gpgpuAuxRulesEnabled is 0 (the instance never stands)',
  D.gpgpuAuxRulesEnabled === 0);
check('1b auxRulesEnabled follows the key',
  auxRulesEnabled({ gpgpuAuxRulesEnabled: 0 }) === false
  && auxRulesEnabled({ gpgpuAuxRulesEnabled: 1 }) === true);

// ── 2. the fixed enumeration ───────────────────────────────
check('2a the Aux-effective actions are exactly set-state / set-group',
  JSON.stringify(AUX_REP_EFFECTIVE_ACTIONS) === JSON.stringify(['set-state', 'set-group']),
  JSON.stringify(AUX_REP_EFFECTIVE_ACTIONS));
check('2b every other action kind is invalid on Aux',
  liveRuleActionEffectiveOnAux('set-state') && liveRuleActionEffectiveOnAux('set-group')
  && !liveRuleActionEffectiveOnAux('force-gate')
  && !liveRuleActionEffectiveOnAux('kill')
  && !liveRuleActionEffectiveOnAux('true-kill')
  && !liveRuleActionEffectiveOnAux('fracture')
  && !liveRuleActionEffectiveOnAux('spawn')
  && !liveRuleActionEffectiveOnAux('display')
  && !liveRuleActionEffectiveOnAux('color')
  && !liveRuleActionEffectiveOnAux('set-attr'));

// ── 3. builder gating ──────────────────────────────────────
check('3a no rules -> no Aux fragment', buildAuxRuleEvalFragment(resolved([]), OPTS) === null);
check('3b a force-gate-only list -> no Aux fragment',
  buildAuxRuleEvalFragment(resolved([rule('f', { type: 'force-gate', force: 'gravity' })]), OPTS) === null);
check('3c a set-attr-only list -> no Aux fragment',
  buildAuxRuleEvalFragment(resolved([rule('w', { type: 'set-attr', slot: 'a', expr: '1' })]), OPTS) === null);
check('3d a set-state rule reading hit -> no Aux fragment (not representable)',
  buildAuxRuleEvalFragment(resolved([rule('s', { type: 'set-state', state: 2 }, 'hit > 0')]), OPTS) === null);
check('3e a set-state rule targeted at slot 3 -> no Aux fragment',
  buildAuxRuleEvalFragment(resolved([
    rule('s', { type: 'set-state', state: 2 }, '', { type: 'predicate', slot: 3, mode: 'above', low: 0.5, high: 1, invert: false }),
  ]), OPTS) === null);
check('3f a plain set-state rule builds the Aux fragment',
  typeof buildAuxRuleEvalFragment(resolved([rule('s', { type: 'set-state', state: 2 })]), OPTS) === 'string');
check('3g a set-group rule builds the Aux fragment',
  typeof buildAuxRuleEvalFragment(resolved([rule('g', { type: 'set-group', id: 'alpha' })]), OPTS) === 'string');

// ── 4. fragment shape ──────────────────────────────────────
{
  const frag = buildAuxRuleEvalFragment(resolved([
    rule('s', { type: 'set-state', state: 4 }, 'vel > 1'),
  ]), OPTS);
  check('4a the fragment reads the Aux supplies and its own previous state',
    frag.includes('uniform sampler2D uAttrTex;')
    && frag.includes('uniform sampler2D uPrevTex;')
    && frag.includes('float prevState = floor(prev.g * 255.0 + 0.5);'));
  check('4b the aggregate is the full-permit constant with the state in .g',
    frag.includes(`gl_FragColor = vec4(${LIVE_RULE_MASK_FULL_PERMIT}.0, nextState / 255.0, condBits, 0.0);`),
    frag.split('\n').find((l) => l.includes('gl_FragColor')) ?? '');
  check('4c a vel condition pulls the sim supplies in',
    frag.includes('uniform sampler2D uPosTex;') && frag.includes('uniform sampler2D uVelTex;')
    && frag.includes('float simVelMag = length(simVel.xyz);'));
  check('4d no main-only supply is declared',
    !frag.includes('uHitTex') && !frag.includes('uDenTex') && !frag.includes('uExtTex')
    && !frag.includes('uPredHoldTex') && !frag.includes('uPreySpecies') && !frag.includes('simHit')
    && !frag.includes('simDen') && !frag.includes('simPrey'));
  const plain = buildAuxRuleEvalFragment(resolved([rule('s', { type: 'set-state', state: 1 })]), OPTS);
  check('4e an unconditional rule declares no sim / sdf supply',
    !plain.includes('uniform sampler2D uPosTex;') && !plain.includes('repSdfDistance'));
  const sdfFrag = buildAuxRuleEvalFragment(resolved([
    rule('s', { type: 'set-state', state: 1 }, 'sdf < 3'),
  ]), OPTS);
  check('4f an sdf condition pulls the SDF supply (and the position texture) in',
    sdfFrag.includes('repSdfDistance') && sdfFrag.includes('uniform sampler2D uPosTex;')
    && sdfFrag.includes('float simSdf = uSdfEnabled ? repSdfDistance(simPos.xyz) : 1.0e6;'));
}

// ── 5. representability ────────────────────────────────────
{
  const rep = (rules, opts = OPTS) => {
    const c = classify(rules, opts);
    const entry = c.find((e) => e.route === 'live');
    return entry ? liveRuleAuxRepresentable(entry, opts) : null;
  };
  check('5a slot0..2 conditions are representable',
    rep([rule('s', { type: 'set-state', state: 1 }, 'slot0 > 0')]) === true
    && rep([rule('s', { type: 'set-state', state: 1 }, 'slot2 < 1')]) === true);
  check('5b slot3 / slot7 conditions are not',
    rep([rule('s', { type: 'set-state', state: 1 }, 'slot3 > 0')]) === false
    && rep([rule('s', { type: 'set-state', state: 1 }, 'slot7 > 0')]) === false);
  check('5c a name resolving to slot 3 is not (d = names[3])',
    rep([rule('s', { type: 'set-state', state: 1 }, 'd > 0')]) === false);
  check('5d den / prey / pred / predhold / predage / hits are not',
    // den needs the density supply live for the rule to
    // classify live at all; with it, Aux representability
    // is what refuses it.
    rep([rule('s', { type: 'set-state', state: 1 }, 'den > 0')], { ...OPTS, densityAvailable: true }) === false
    && rep([rule('s', { type: 'set-state', state: 1 }, 'prey > 0')]) === false
    && rep([rule('s', { type: 'set-state', state: 1 }, 'pred > 0')]) === false
    && rep([rule('s', { type: 'set-state', state: 1 }, 'predhold > 0')]) === false
    && rep([rule('s', { type: 'set-state', state: 1 }, 'predage > 0')]) === false
    && rep([rule('s', { type: 'set-state', state: 1 }, 'hits > 0')]) === false);
  check('5e vel / age / rad / t / state / sdf are representable',
    ['vel > 0', 'age < 1', 'rad > 0', 't > 0', 'state == 0', 'sdf > 0']
      .every((cond) => rep([rule('s', { type: 'set-state', state: 1 }, cond)]) === true));
  const groupOpts = {
    ...OPTS,
    groupDefs: [
      { id: 'near', name: 'near', source: { kind: 'predicate', predicate: { slot: 1, mode: 'above', low: 0.5, high: 1, invert: false } } },
      { id: 'far', name: 'far', source: { kind: 'predicate', predicate: { slot: 5, mode: 'above', low: 0.5, high: 1, invert: false } } },
    ],
  };
  check('5f a group target over slot 1 is representable, over slot 5 is not',
    rep([rule('s', { type: 'set-state', state: 1 }, '', { type: 'group', id: 'near' })], groupOpts) === true
    && rep([rule('s', { type: 'set-state', state: 1 }, '', { type: 'group', id: 'far' })], groupOpts) === false);
  check('5g resolveAuxRepEntries keeps only effective + representable entries',
    resolveAuxRepEntries(classify([
      rule('a', { type: 'set-state', state: 1 }),
      rule('b', { type: 'kill' }),
      rule('c', { type: 'set-state', state: 2 }, 'hit > 0'),
      rule('d', { type: 'set-group', id: 'alpha' }),
    ]), OPTS).map((e) => e.rule.id).join(',') === 'a,d');
}

// ── 6. CPU twin ────────────────────────────────────────────
{
  const snap = classify([
    rule('a', { type: 'set-state', state: 3 }, 'state == 0'),
    rule('b', { type: 'set-state', state: 7 }, 'state == 3'),
  ]);
  const r1 = auxStep(snap, 0);
  check('6a snapshot semantics: a transition is invisible to later conditions in the same step',
    r1.state === 3 && r1.matched.join(',') === 'a', JSON.stringify(r1));
  const wins = classify([
    rule('a', { type: 'set-state', state: 2 }),
    rule('b', { type: 'set-state', state: 9 }),
  ]);
  const r2 = auxStep(wins, 5);
  check('6b rule order, last wins', r2.state === 9 && r2.matched.join(',') === 'a,b', JSON.stringify(r2));
  const proxyRules = [
    rule('g1', { type: 'set-group', id: 'alpha' }, 'hit > 0'),
    rule('g2', { type: 'set-group', id: 'beta' }),
  ];
  const r3 = auxStep(classify(proxyRules), 0);
  // U7-1 EVENT-SCOPE migration (2026-12-24, unit 497): the
  // derived proxy value now lands on the twin's group
  // channel (S-5 independent storage), not in the state.
  // The check's subject — the derivation runs over the
  // FULL live list, so the excluded alpha still holds
  // index 1 and beta resolves to 2 — is unchanged, and the
  // state is now pinned untouched as well.
  check('6c the set-group proxy derives from the FULL live list (excluded alpha still holds index 1)',
    r3.group === 2 && r3.state === 0 && r3.matched.join(',') === 'g2', JSON.stringify(r3));
  check('6d the fragment writes the same full-list proxy value',
    buildAuxRuleEvalFragment(resolved(proxyRules), OPTS).includes('? 2.0 : nextState'));
  const shared = [
    rule('a', { type: 'set-state', state: 4 }, 'slot1 > 0.5'),
    // Reads the SNAPSHOT state (0), not a's transition —
    // the same-step invisibility both twins share (case 6a).
    rule('b', { type: 'set-group', id: 'alpha' }, 'state == 0'),
  ];
  const slots = [0, 0.75, 0, 0, 0, 0, 0, 0];
  const auxR = auxStep(classify(shared), 0, slots);
  const mainR = evaluateLiveRuleStep(classify(shared), { slots, vars: { ...VARS, state: 0 } }, []);
  // U7-1 EVENT-SCOPE migration (2026-12-24, unit 497):
  // under S-5 the set-group rule's proxy (1) lands on the
  // group channel of both twins; the state carries only
  // rule a's set-state (4). The agreement subject is
  // unchanged and now covers both channels.
  check('6e the Aux twin agrees with the main twin on a shared scenario',
    auxR.state === mainR.state && auxR.state === 4
    && auxR.group === mainR.group && auxR.group === 1
    && auxR.matched.join(',') === 'a,b',
    `aux=${JSON.stringify(auxR)} main=${JSON.stringify(mainR)}`);
  const noMatch = auxStep(classify([rule('a', { type: 'set-state', state: 4 }, 'slot0 > 0.5')]), 6);
  check('6f no match keeps the carried state', noMatch.state === 6 && noMatch.matched.length === 0);
}

// ── 7. seed twins ──────────────────────────────────────────
check('7a the seed texel is the fixed initial texel with the birth snapshot',
  JSON.stringify(auxRepSeedTexel(0.25)) === JSON.stringify([24351, 0.25, 0, 0]),
  JSON.stringify(auxRepSeedTexel(0.25)));
check('7b the seed mask is LIVE_RULE_MASK_FULL_PERMIT', LIVE_RULE_MASK_FULL_PERMIT === 24351);
check('7c the chain seed propagates the parent lineage .g',
  JSON.stringify(auxRepSeedFromParentLineage([12, 0.5, 0.5, 2])) === JSON.stringify([24351, 0.5, 0, 0]));

// ── 8. normalisation ───────────────────────────────────────
{
  const on = resolveAuxRulesLineage({ ...normalizeConfig({}), gpgpuAuxRulesEnabled: 1, gpgpuAuxLineageEnabled: 0 });
  check('8a the rules key resolves the lineage key on with it',
    on.gpgpuAuxLineageEnabled === 1 && on.gpgpuAuxRulesEnabled === 1);
  const off = normalizeConfig({});
  check('8b the default config is untouched (both keys 0)',
    off.gpgpuAuxRulesEnabled === 0 && off.gpgpuAuxLineageEnabled === 0);
  const already = { gpgpuAuxRulesEnabled: 1, gpgpuAuxLineageEnabled: 1 };
  check('8c an already-satisfied config is returned as-is',
    resolveAuxRulesLineage(already) === already);
  const rulesOff = { gpgpuAuxRulesEnabled: 0, gpgpuAuxLineageEnabled: 0 };
  check('8d rules off leaves the lineage key exactly as given',
    resolveAuxRulesLineage(rulesOff) === rulesOff);
  const viaNormalize = normalizeConfig({ gpgpuAuxRulesEnabled: 1 });
  check('8e normalizeConfig carries the accompaniment',
    viaNormalize.gpgpuAuxLineageEnabled === 1);
}

// ── 9. seed fragments ──────────────────────────────────────
{
  check('9a the level-1 seed writes the REP texel with the parent REP .g',
    AUX_REP_SEED_FRAG.includes('gl_FragColor = vec4(24351.0, parentRepG, 0.0, 0.0);')
    && AUX_REP_SEED_FRAG.includes('texture2D(uMainRepTex, gAuxSpawnSrcUv).g'));
  check('9b the chain seed writes the REP texel with the parent lineage .g',
    AUX_CHAIN_REP_SEED_FRAG.includes('gl_FragColor = vec4(24351.0, parentLineage.g, 0.0, 0.0);')
    && AUX_CHAIN_REP_SEED_FRAG.includes('texture2D(uSrcLineageTex, gAuxSpawnSrcUv)'));
  check('9c the seed re-evaluates the same event chunk as the lineage write',
    buildAuxRepSeedFrag() === AUX_REP_SEED_FRAG
    && count(AUX_REP_SEED_FRAG, 'findAuxEvent(') === count(AUX_LINEAGE_FRAG, 'findAuxEvent(')
    && AUX_REP_SEED_FRAG.includes('if (auxPos.w >= auxVel.w)'));
  check('9d the seed output differs from the lineage output only in the written texel',
    !AUX_REP_SEED_FRAG.includes('vec4(parentIdx, parentRepG, parentRepG, 1.0)'));
}

// ── 10. wiring pins ────────────────────────────────────────
{
  const read = (p) => readFileSync(join(ROOT, p), 'utf8');
  const passes = read('components/gpgpuSimulationPasses.ts');
  const scene = read('components/sceneGpgpuSystem.tsx');
  const assets = read('components/useGpgpuSimulationAssets.ts');
  const runtime = read('components/useGpgpuRuntime.ts');
  const pass = read('components/gpgpuRuleEvalPass.ts');
  check('10a the eval pass exposes its read target',
    pass.includes('get readTarget(): THREE.WebGLRenderTarget'));
  check('10b the runtime allocates the lineage targets from the resolved config',
    runtime.includes('auxLineageEnabled(resolveAuxRulesLineage(config))'));
  check('10c both pass runners drive the seed write after the lineage write',
    count(passes, 'if (repSeed) {') === 2
    && passes.indexOf('if (repSeed) {') > passes.indexOf('if (lineage) {'));
  check('10d the seed writes use the sparse-write autoClear discipline',
    count(passes, 'prevRepSeedAutoClear') === 4);
  // Pin updated at U3-6b (full-emitter): the Aux builder calls gained the
  // fullPlacement / fromFilter variant dimensions. Assertions updated
  // minimally — see the U3-6b implementation record.
  check('10e the assets build and swap the seed pair in step with the lineage pair',
    assets.includes('buildAuxRepSeedFrag({ sdfSplash: auxSdfSplashActive(config)')
    && assets.includes('setAuxRepSeedMat(rebuildAuxMaterial(auxRepSeedMat, buildAuxRepSeedFrag({ sdfSplash, emit, ruleSpawn, trail, trailAb, fullPlacement, fromFilter })));')
    && assets.includes('setAuxChainRepSeedMat(rebuildAuxMaterial(auxChainRepSeedMat, buildAuxRepSeedFrag({ chain: true, emit: chainEmit, fullPlacement: chainFullPlacement })));'));
  check('10f the scene gates the fragment on the key and builds it from the merged list',
    scene.includes('const auxRepFragment = auxRulesEnabled(config)')
    && scene.includes('buildAuxRuleEvalFragment(')
    && scene.includes('ruleLiveRules,'));
  check('10g the scene lifecycles three passes with an explicit build-time reset',
    scene.includes('ref.current = new GpgpuRuleEvalPass(AUX_TEX_SIZE, auxRepFragment, 0, auxRepMemberFragment);') // re-pinned by U7-7 P-3 (state / group split, 2026-12-26): the pass also receives the membership fragment (null in the shared form)
    && scene.includes('ref.current.reset(glCtx);'));
  check('10h the scene hands each level its pass read target as the seed target',
    scene.includes('target: auxRepPassRef.current.readTarget, mat: auxRepSeedMat')
    && scene.includes('target: aux2RepPassRef.current.readTarget, mat: auxChainRepSeedMat')
    && scene.includes('target: aux3RepPassRef.current.readTarget, mat: auxChainRepSeedMat'));
  check('10i the scene evaluates each level on the shared cadence counter',
    scene.includes('const runAuxRepEvaluation = (')
    && count(scene, 'runAuxRepEvaluation(') === 3 // one call per level
    && scene.includes('auxRepFrameRef.current % ruleLiveInterval !== 0')
    && scene.includes('auxRepFrameRef.current += 1;'));
  check('10j the level-1 age normaliser follows the velocity pass life resolution',
    scene.includes('trailAuxActive(simConfig) ? resolveTrailAuxLifeSeconds(simConfig) : auxLevel1(simConfig).life'));
}

// ── 11. default invariance ─────────────────────────────────
{
  const mainFrag = buildRuleEvalFragment(resolved([rule('s', { type: 'set-state', state: 2 })]), OPTS);
  check('11a the main REP fragment for a shared list is the stock form (composed mask aggregate)',
    mainFrag.includes('gl_FragColor = vec4(liveMask, nextState / 255.0, condBits, liveDisplay);'),
    mainFrag.split('\n').slice(-6).join(' | '));
  check('11b the Aux fragment is a distinct second instance (constant aggregate, no mask composition)',
    buildAuxRuleEvalFragment(resolved([rule('s', { type: 'set-state', state: 2 })]), OPTS)
      .includes('vec4(24351.0, nextState / 255.0, condBits, 0.0)'));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

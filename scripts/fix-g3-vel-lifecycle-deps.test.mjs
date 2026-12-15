// FIX-G3-VEL-LIFECYCLE-DEPS dedicated test.
//
// The defect: the velocity shader swap effect in
// components/useGpgpuSimulationAssets.ts re-runs only when
// a key in its dependency array changes, and rebuilds the
// velocity fragment only when variantKeyOf moves. One flag
// of the velocity variant resolves through a REP-standing
// test over the lifecycle-merged rule list:
//   - liveSamplerReturned = liveRulesPresent &&
//     !liveRepFragmentStands(config)
// liveRepFragmentStands computes
// buildRuleEvalFragment(resolveLiveRulesWithLifecycle(config))
// with no cache, and the lifecycle document alone can flip
// it: with live rules present whose own part does not stand
// the REP (e.g. an fx-only user rule, predation off), adding
// a lifecycle definition whose generated rules carry a
// REP-consumed action (a daemon's kill, or a kill stage)
// stands the REP, and clearing the document drops it — the
// existing lib test scripts/lifecycle-rules.test.mjs already
// pins the fragment flipping on the document alone. Yet
// gpgpuLifecycle was missing from the velocity deps array,
// so the flag flipped while the effect never re-ran and the
// velocity fragment kept the stale live-sampler form (the
// scene's REP, built from the same merged list directly,
// follows the edit at once). The position-side and aux-side
// arrays lack the key too, but no flag on those sides reads
// the lifecycle-merged list — the only such read in the
// file is the velocity flag above — so this unit adds the
// key to the velocity array only.
//
// Two adjacent determinations from the same audit are
// pinned here:
//   - The ParticleLife keys (gpgpuParticleLifeSpecies /
//     gpgpuParticleLifeVisionRange / gpgpuParticleLifeRadius)
//     cannot flip any velocity flag: buildPredationRules
//     never reads speciesCount / range, and the shader's
//     Particle Life block is uniform-driven, not
//     variant-gated. Part 2 uses a species change as the
//     does-not-re-run control, and Part 3 (g) pins the
//     REP test itself not moving across those keys.
//   - mergedSupplyActive follows the lifecycle document:
//     the merged plan's single-entry cache signature
//     (lib/gpgpuMergedSupply.ts mergedSignature) carries
//     gpgpuLifecycle since FIX-MERGEDSUPPLY-LIFECYCLE-
//     SIGNATURE, so a lifecycle-only edit recomputes the
//     plan. Part 3 (f) pins the plan and the uncached REP
//     test agreeing across the edit (before that lib fix
//     it pinned the stale-plan observation instead).
//
// This test proves the fix at the mechanism level:
//   Part 1 — the key is in the velocity deps array, every
//     pre-existing dep is kept, and the tail another test
//     pins verbatim (layer1-wp5) is byte-identical.
//   Part 2 — React's deps comparison (Object.is per entry)
//     over the array extracted from the source: changing
//     exactly gpgpuLifecycle changes the projection, so the
//     effect re-runs. (On the pre-fix source this part
//     fails: the recurrence.)
//   Part 3 — with the real lib predicates, the flag
//     actually flips on a lone lifecycle-document change in
//     the reproduction corner, plus the boundaries where
//     the document cannot flip it, plus the ParticleLife
//     negative pin and the merged-supply follow-through
//     pin above.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'fix-g3-vel-lifecycle-deps-entry.ts');
fs.writeFileSync(entry, `
export { liveRepFragmentStands, mergedSupplyActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuMergedSupply.ts'))};
export { hasEffectiveLiveRules } from ${JSON.stringify(join(ROOT, 'lib/gpgpuParticleRulesLive.ts'))};
export { predationActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuPredation.ts'))};
export { parseLifecycle, buildLifecycleRules } from ${JSON.stringify(join(ROOT, 'lib/gpgpuLifecycleRules.ts'))};
export { APP_STATE_DEFAULT_GPGPU } from ${JSON.stringify(join(ROOT, 'lib/appStateDefaultGpgpu.ts'))};
`);
const out = join(tmpdir(), 'fix-g3-vel-lifecycle-deps-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// ── The velocity deps array, extracted from the source ──
const assets = fs.readFileSync(join(ROOT, 'components/useGpgpuSimulationAssets.ts'), 'utf8');
const depsClose = assets.indexOf('gl, velSimMat]);');
ok('velocity effect deps array located', depsClose >= 0);
const depsOpen = assets.lastIndexOf('}, [', depsClose);
ok('velocity effect deps opening located', depsOpen >= 0 && depsOpen < depsClose);
const depEntries = assets.slice(depsOpen + 4, depsClose + 'gl, velSimMat]'.length).split(',').map((s) => s.trim()).filter(Boolean);
const depKeys = depEntries.filter((e) => e.startsWith('config.')).map((e) => e.slice('config.'.length));
ok('deps array extracted (70+ config entries)', depKeys.length >= 70);

// ── Part 1: coverage ───────────────────────────────────
ok('deps cover gpgpuLifecycle', depKeys.includes('gpgpuLifecycle'));
ok('gpgpuLifecycle appears exactly once in the velocity deps array',
  depKeys.filter((k) => k === 'gpgpuLifecycle').length === 1);
// Placement: right after gpgpuAudioSwirl, at the head of
// the rule-document group (ParticleRules / ParticleRulesLive
// follow). The anchor was chosen so none of the pending
// units' anchors (#242's two, #247's, #249's) is disturbed
// in any landing order — all 120 orders were simulated on
// the foundation string and converge to one final text.
ok('gpgpuLifecycle sits right after gpgpuAudioSwirl',
  depKeys[depKeys.indexOf('gpgpuAudioSwirl') + 1] === 'gpgpuLifecycle');
ok('gpgpuLifecycle sits right before gpgpuParticleRules',
  depKeys[depKeys.indexOf('gpgpuLifecycle') + 1] === 'gpgpuParticleRules');
// No pre-existing dep was dropped: the neighbouring read
// partners and the slices the sibling units touch.
for (const key of ['gpgpuAttractor4Enabled', 'gpgpuAudioSwirl', 'gpgpuParticleRules', 'gpgpuParticleRulesLive', 'gpgpuPredationEnabled', 'gpgpuPredationOutcome', 'gpgpuPredationStrike', 'gpgpuPredationStrikeFrames', 'gpgpuPredationGraceSeconds', 'gpgpuGroupsData', 'gpgpuGroupRef', 'gpgpuLocalTimeGroups', 'gpgpuSphEnabled']) {
  ok(`pre-existing dep kept: ${key}`, depKeys.includes(key));
}
// The tail layer1-wp5 pins verbatim is byte-identical.
ok('pinned deps tail intact (layer1-wp5, from SphSurfaceTensionAkinci)',
  assets.includes('config.gpgpuSphSurfaceTensionAkinci, config.gpgpuSphSurfaceTensionAkinciMode, config.gpgpuSheeterStrength, config.gpgpuSheeterSurfaceThreshold, config.gpgpuSheeterRange, config.gpgpuFlipParkedHoldEnabled, config.gpgpuNBodyEnabled, config.gpgpuNBodyPhysicsMode, config.gpgpuFlowForceEnabled, config.gpgpuPathFollowEnabled, config.gpgpuPathFollowAttachEnabled, config.gpgpuCurveAssets, config.gpgpuAttrNames, config.gpgpuAttrNames2, config.glslSharedSnippets, config.gpgpuSpawnKinEnabled, config.gpgpuSpawnKinMaxTotal, config.gpgpuCrowdVariation, config.gpgpuOceanEnabled, config.gpgpuMeshSdfEnabled, config.gpgpuMorphObjSource, config.gpgpuMeshSdfMultiEnabled, config.gpgpuMeshSdfBody2ObjSource, config.gpgpuMeshSdfBody3ObjSource, config.gpgpuMeshSdfBody4ObjSource, gl, velSimMat]'));
// The position array carries the key too, since
// FIX-G3-POS-LIFECYCLE-DEPS: the position-side triage
// (unit-material-obs-lifecycle-pos-deps §2(d)) showed
// the position variant reads the merged plan transitively
// — posVariantKey's mergedSupplyActive term — which
// the earlier audit's direct-read trace had missed. The
// key therefore appears exactly twice in the whole file.
const posClose = assets.indexOf('posSimMat]);');
const posOpen = assets.lastIndexOf('}, [', posClose);
const posEntries = assets.slice(posOpen + 4, posClose + 'posSimMat]'.length).split(',').map((s) => s.trim()).filter(Boolean);
const posKeys = posEntries.filter((e) => e.startsWith('config.')).map((e) => e.slice('config.'.length));
ok('position deps array located for contrast', posEntries.length >= 40);
ok('position deps cover gpgpuLifecycle (position variant reads the merged plan transitively)',
  posKeys.includes('gpgpuLifecycle'));
ok('gpgpuLifecycle appears exactly twice in the file (velocity and position)',
  assets.split('config.gpgpuLifecycle').length - 1 === 2);

// ── Part 2: React deps semantics over the projection ──
const base = { gpgpuLifecycle: '', gpgpuPredationGraceSeconds: 2, gpgpuParticleLifeSpecies: 4 };
const projection = (c) => depEntries.map((e) => (e.startsWith('config.') ? c[e.slice('config.'.length)] : '<mat>'));
const differs = (a, b) => a.some((v, i) => !Object.is(v, b[i]));
const baseProj = projection(base);
ok('lone change of gpgpuLifecycle re-runs the velocity effect',
  differs(baseProj, projection({ ...base, gpgpuLifecycle: '{"birth":null,"life":null,"death":null,"daemons":[]}' })));
// Controls: the simulation discriminates — a covered key
// re-runs, and a ParticleLife key does not (it is not a
// dep, and per the audit it cannot flip any velocity flag,
// so not re-running on it is correct).
ok('control: covered key re-runs', differs(baseProj, projection({ ...base, gpgpuPredationGraceSeconds: 3 })));
ok('control: gpgpuParticleLifeSpecies does not re-run (determined no-harm key)',
  !differs(baseProj, projection({ ...base, gpgpuParticleLifeSpecies: 6 })));

// ── Part 3: the flag actually flips (real predicates) ──
// Fixtures spread the shipped defaults so every slice the
// predicates read carries its real default, then override
// the rules document and the lifecycle document.
const DEF = { ...M.APP_STATE_DEFAULT_GPGPU };
// The lifecycle documents, in the shipped document grammar
// (the same shapes scripts/lifecycle-rules.test.mjs uses).
const DOC_FULL = JSON.stringify({
  birth: { condition: 'age < 0.05', action: { type: 'set-state', state: 1 } },
  life: null,
  death: { condition: '', action: { type: 'kill' } },
  daemons: [
    { kind: 'age', mode: 'above', threshold: 0.9 },
    { kind: 'density', mode: 'below', threshold: 0.05 },
    { kind: 'speed', mode: 'above', threshold: 30 },
  ],
});
const DOC_DAEMON_ONLY = JSON.stringify({
  birth: null, life: null, death: null,
  daemons: [{ kind: 'age', mode: 'above', threshold: 0.9 }],
});
const DOC_FX_STAGE_ONLY = JSON.stringify({
  birth: { condition: '', action: { type: 'vel-scale', factor: 0.5 } },
  life: null, death: null, daemons: [],
});
// Fixture sanity: the documents build the rules this part
// reasons about (a daemon's action is kill; the fx stage's
// action is vel-scale, which the REP does not consume).
ok('fixture: daemon-only document builds exactly one kill rule',
  (() => { const r = M.buildLifecycleRules(M.parseLifecycle(DOC_DAEMON_ONLY)); return r.length === 1 && r[0].action.type === 'kill'; })());
ok('fixture: fx-stage-only document builds exactly one vel-scale rule',
  (() => { const r = M.buildLifecycleRules(M.parseLifecycle(DOC_FX_STAGE_ONLY)); return r.length === 1 && r[0].action.type === 'vel-scale'; })());
// The corner: predation off; the user's live document holds
// one fx-only rule (vel-scale is consumed by the fx path,
// NOT by the REP), so the user part stands no REP while
// liveRulesPresent holds. The lifecycle document is then
// the only REP stander.
const FX_RULES = JSON.stringify([
  { id: 'fx1', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-scale', factor: 0.5 } },
]);
const corner = (doc) => ({
  ...DEF,
  gpgpuPredationEnabled: false,
  gpgpuParticleRulesLive: FX_RULES,
  gpgpuLifecycle: doc,
});
// The velocity variant's own composition, transcribed
// from components/useGpgpuSimulationAssets.ts (the
// liveRulesPresent helper and the velocityVariantOptions
// liveSamplerReturned field).
const liveRulesPresent = (c) => M.hasEffectiveLiveRules(c.gpgpuParticleRulesLive ?? '') || M.predationActive(c);
const liveSamplerReturned = (c) => liveRulesPresent(c) && !M.liveRepFragmentStands(c);

// (a) The REP-standing test flips on the document alone —
// for the full document and for a daemon alone.
ok('corner: REP falls with an empty lifecycle document',
  M.liveRepFragmentStands(corner('')) === false);
ok('corner: REP stands with the full lifecycle document',
  M.liveRepFragmentStands(corner(DOC_FULL)) === true);
ok('corner: REP stands with a daemon-only document (daemon kill stands it alone)',
  M.liveRepFragmentStands(corner(DOC_DAEMON_ONLY)) === true);
// (b) The velocity variant flag itself flips: the rules
// stay present in both states, so the composite follows
// the REP test.
ok('corner: liveRulesPresent holds in both document states',
  liveRulesPresent(corner('')) === true && liveRulesPresent(corner(DOC_FULL)) === true);
ok('corner: liveSamplerReturned flips on the document alone',
  liveSamplerReturned(corner('')) === true && liveSamplerReturned(corner(DOC_FULL)) === false);
// (c) Boundary 1: no user rules, predation off — the
// fragment still stands on the document, but
// liveRulesPresent never holds, so the flag cannot flip.
const bare = (doc) => ({ ...DEF, gpgpuPredationEnabled: false, gpgpuParticleRulesLive: '', gpgpuLifecycle: doc });
ok('boundary: document alone stands the REP but liveRulesPresent stays false',
  M.liveRepFragmentStands(bare(DOC_FULL)) === true && liveRulesPresent(bare(DOC_FULL)) === false);
ok('boundary: liveSamplerReturned does not flip without live rules present',
  liveSamplerReturned(bare('')) === false && liveSamplerReturned(bare(DOC_FULL)) === false);
// (d) Boundary 2: an fx-only stage definition stands no
// REP, so the flag cannot flip on it either.
ok('boundary: fx-only stage document stands no REP',
  M.liveRepFragmentStands(corner(DOC_FX_STAGE_ONLY)) === false);
ok('boundary: liveSamplerReturned does not flip on an fx-only stage document',
  liveSamplerReturned(corner(DOC_FX_STAGE_ONLY)) === liveSamplerReturned(corner('')));
// (e) Boundary 3: a user-owned lifecycle id suppresses the
// generated stage rule — with the birth stage owned by an
// fx-only user rule and no other standing rule, the full
// document's birth stage contributes nothing. (The death
// stage and daemons still stand the REP, so this asserts
// the composed outcome, not a flip.)
const owned = (doc) => ({
  ...DEF,
  gpgpuPredationEnabled: false,
  gpgpuParticleRulesLive: JSON.stringify([
    { id: 'lifecycle-birth', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-scale', factor: 0.5 } },
  ]),
  gpgpuLifecycle: doc,
});
ok('boundary: user-owned lifecycle-birth id is not duplicated by the merge',
  M.liveRepFragmentStands(owned(DOC_FULL)) === true);
// (f) Follow-through pin (see the header): mergedSupplyActive
// follows the document, because the merged plan cache
// signature carries gpgpuLifecycle
// (FIX-MERGEDSUPPLY-LIFECYCLE-SIGNATURE). With a column
// supply standing, the first call computes a standing plan
// (document present); the second call — document cleared,
// everything else identical — misses the cache and
// recomputes a null plan, agreeing with the uncached REP
// test. The deps fix in this unit neither causes nor cures
// this; the lib signature fix does.
const INSTANCES = JSON.stringify([
  { kind: 'vortex', pos: [10, 0, 0], radius: 100, strength: 2, tilt: 0 },
  { kind: 'well', pos: [-20, 5, 0], radius: 60, strength: 1 },
]);
const cornerMerged = (doc) => ({ ...corner(doc), gpgpuFieldInstances: INSTANCES });
ok('merged supply stands with the document (fresh computation)',
  M.mergedSupplyActive(cornerMerged(DOC_FULL), 256) === true);
ok('merged supply falls after clearing the document (signature carries gpgpuLifecycle)',
  M.mergedSupplyActive(cornerMerged(''), 256) === false);
ok('the uncached REP test agrees after clearing (plan and predicate move together)',
  M.liveRepFragmentStands(cornerMerged('')) === false);
// (g) Negative pin: the ParticleLife keys never move the
// REP test. In the #249 corner (predation on, user owns
// predation-prey with an fx-only action, birth the only
// REP stander), varying species / vision range / radius —
// singly or together — changes neither the REP test nor
// the merged supply, in either birth state: those values
// reach the shader as uniforms, never the rule list.
const PREY_RULES = JSON.stringify([
  { id: 'predation-prey', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-scale', factor: 0.5 } },
]);
const plCorner = (birth, over) => ({
  ...DEF,
  gpgpuPredationEnabled: true,
  gpgpuPredationOutcome: 'kill',
  gpgpuPredationBirth: birth,
  gpgpuParticleRulesLive: PREY_RULES,
  ...over,
});
const PL_VARIANTS = [
  {},
  { gpgpuParticleLifeSpecies: 6 },
  { gpgpuParticleLifeVisionRange: 500 },
  { gpgpuParticleLifeRadius: 200 },
  { gpgpuParticleLifeSpecies: 2, gpgpuParticleLifeVisionRange: 0, gpgpuParticleLifeRadius: 1 },
];
for (const birth of [true, false]) {
  const expected = M.liveRepFragmentStands(plCorner(birth, {}));
  ok(`particle-life variants never move the REP test (birth=${birth})`,
    PL_VARIANTS.every((v) => M.liveRepFragmentStands(plCorner(birth, v)) === expected));
  const withSupply = (v) => ({ ...plCorner(birth, v), gpgpuFieldInstances: INSTANCES });
  const expectedMerged = M.mergedSupplyActive(withSupply({}), 128);
  ok(`particle-life variants never move the merged supply (birth=${birth})`,
    PL_VARIANTS.every((v) => M.mergedSupplyActive(withSupply(v), 128) === expectedMerged));
}

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);

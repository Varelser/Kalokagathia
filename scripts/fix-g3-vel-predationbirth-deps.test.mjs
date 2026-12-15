// FIX-G3-VEL-PREDATIONBIRTH-DEPS dedicated test.
//
// The defect: the velocity shader swap effect in
// components/useGpgpuSimulationAssets.ts re-runs only when
// a key in its dependency array changes, and rebuilds the
// velocity fragment only when variantKeyOf moves. The key
// gpgpuPredationBirth is only signature material for the
// velocity variant's ruleVelEffects flag (that flag never
// flips on it — Part 3 (f) pins this), but two other flags
// of the same variant resolve through REP-standing tests
// over the predation-merged rule list:
//   - liveSamplerReturned = liveRulesPresent &&
//     !liveRepFragmentStands(config)
//   - mergedSupply = mergedSupplyActive(config, texSize)
// In the corner where the generated prey rule is
// suppressed by a user rule owning the id predation-prey
// whose own action does not stand the REP, the generated
// birth rule (action spawn — a REP-consumed action) is
// the only rule standing the REP, so toggling
// gpgpuPredationBirth alone flips both flags — yet the
// key was missing from the velocity deps array, so the
// flag flipped while the effect never re-ran and the
// velocity fragment kept the stale variant. (The
// position-side twin already carries the key;
// FIX-G3-VEL-EFFECT-DEPS covered gpgpuRuleSets /
// gpgpuCrowdStates and FIX-G3-VEL-PIPELINE-DEPS covered
// gpgpuPipelineGraph.)
//
// This test proves the fix at the mechanism level:
//   Part 1 — the key is in the velocity deps array, every
//     pre-existing dep is kept, and the tail another test
//     pins verbatim (layer1-wp5) is byte-identical.
//   Part 2 — React's deps comparison (Object.is per entry)
//     over the array extracted from the source: changing
//     exactly gpgpuPredationBirth changes the projection,
//     so the effect re-runs. (On the pre-fix source this
//     part fails: the recurrence.)
//   Part 3 — with the real lib predicates, the two flags
//     actually flip on a lone birth toggle in the exact
//     reproduction corner, plus the two boundaries where
//     birth cannot flip them, plus the negative pin that
//     ruleVelEffectsActive never flips on birth.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'fix-g3-vel-predationbirth-deps-entry.ts');
fs.writeFileSync(entry, `
export { liveRepFragmentStands, mergedSupplyActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuMergedSupply.ts'))};
export { ruleVelEffectsActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuRuleVelEffects.ts'))};
export { hasEffectiveLiveRules } from ${JSON.stringify(join(ROOT, 'lib/gpgpuParticleRulesLive.ts'))};
export { predationActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuPredation.ts'))};
export { APP_STATE_DEFAULT_GPGPU } from ${JSON.stringify(join(ROOT, 'lib/appStateDefaultGpgpu.ts'))};
`);
const out = join(tmpdir(), 'fix-g3-vel-predationbirth-deps-bundle.mjs');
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
ok('deps cover gpgpuPredationBirth', depKeys.includes('gpgpuPredationBirth'));
ok('gpgpuPredationBirth appears exactly once in the velocity deps array',
  depKeys.filter((k) => k === 'gpgpuPredationBirth').length === 1);
// Placement: right after gpgpuPredationOutcome, inside the
// predation slice (the fragments-signature order), mid-array
// (the wp5-pinned tail starts later, at
// gpgpuSphSurfaceTensionAkinci, and is untouched below).
ok('gpgpuPredationBirth sits right after gpgpuPredationOutcome',
  depKeys[depKeys.indexOf('gpgpuPredationOutcome') + 1] === 'gpgpuPredationBirth');
// No pre-existing dep was dropped: the rest of the
// predation slice and the neighbouring read partners.
for (const key of ['gpgpuPredationEnabled', 'gpgpuPredationOutcome', 'gpgpuPredationStrike', 'gpgpuPredationStrikeFrames', 'gpgpuPredationGraceSeconds', 'gpgpuParticleRulesLive', 'gpgpuGroupsData', 'gpgpuGroupRef', 'gpgpuLocalTimeGroups', 'gpgpuSphEnabled']) {
  ok(`pre-existing dep kept: ${key}`, depKeys.includes(key));
}
// The tail layer1-wp5 pins verbatim is byte-identical.
ok('pinned deps tail intact (layer1-wp5, from SphSurfaceTensionAkinci)',
  assets.includes('config.gpgpuSphSurfaceTensionAkinci, config.gpgpuSphSurfaceTensionAkinciMode, config.gpgpuSheeterStrength, config.gpgpuSheeterSurfaceThreshold, config.gpgpuSheeterRange, config.gpgpuFlipParkedHoldEnabled, config.gpgpuNBodyEnabled, config.gpgpuNBodyPhysicsMode, config.gpgpuFlowForceEnabled, config.gpgpuPathFollowEnabled, config.gpgpuPathFollowAttachEnabled, config.gpgpuCurveAssets, config.gpgpuAttrNames, config.gpgpuAttrNames2, config.glslSharedSnippets, config.gpgpuSpawnKinEnabled, config.gpgpuSpawnKinMaxTotal, config.gpgpuCrowdVariation, config.gpgpuOceanEnabled, config.gpgpuMeshSdfEnabled, config.gpgpuMorphObjSource, config.gpgpuMeshSdfMultiEnabled, config.gpgpuMeshSdfBody2ObjSource, config.gpgpuMeshSdfBody3ObjSource, config.gpgpuMeshSdfBody4ObjSource, gl, velSimMat]'));
// The position array already carried the key before this
// unit (the asymmetry this unit removes); after the fix
// the key appears exactly twice in the file — once per
// array — and this unit added only the velocity one.
const posClose = assets.indexOf('posSimMat]);');
const posOpen = assets.lastIndexOf('}, [', posClose);
const posEntries = assets.slice(posOpen + 4, posClose + 'posSimMat]'.length).split(',').map((s) => s.trim()).filter(Boolean);
const posKeys = posEntries.filter((e) => e.startsWith('config.')).map((e) => e.slice('config.'.length));
ok('position deps array located for contrast', posEntries.length >= 40);
ok('position deps cover gpgpuPredationBirth exactly once (pre-existing)',
  posKeys.filter((k) => k === 'gpgpuPredationBirth').length === 1);
ok('gpgpuPredationBirth appears exactly twice in the file (velocity + position)',
  assets.split('config.gpgpuPredationBirth').length - 1 === 2);

// ── Part 2: React deps semantics over the projection ──
const base = { gpgpuPredationBirth: true, gpgpuPredationOutcome: 'kill' };
const projection = (c) => depEntries.map((e) => (e.startsWith('config.') ? c[e.slice('config.'.length)] : '<mat>'));
const differs = (a, b) => a.some((v, i) => !Object.is(v, b[i]));
const baseProj = projection(base);
ok('lone change of gpgpuPredationBirth re-runs the velocity effect',
  differs(baseProj, projection({ ...base, gpgpuPredationBirth: false })));
// Controls: the simulation discriminates — a covered key
// re-runs, an unrelated key does not.
ok('control: covered key re-runs', differs(baseProj, projection({ ...base, gpgpuPredationOutcome: 'convert' })));
ok('control: unrelated key does not re-run', !differs(baseProj, projection({ ...base, gpgpuGravity: 9 })));

// ── Part 3: the flags actually flip (real predicates) ──
// Fixtures spread the shipped defaults so every slice the
// predicates read carries its real default (lifecycle
// document empty included), then override the predation
// slice and the rules document.
const DEF = { ...M.APP_STATE_DEFAULT_GPGPU };
// The corner: predation on; the user's live document owns
// the id predation-prey with an fx-only action (vel-scale
// is consumed by the fx path, NOT by the REP), which
// suppresses the generated prey rule while standing no
// REP itself. No lifecycle definitions, no other live
// rule — the generated birth rule is the only REP stander.
const CORNER_RULES = JSON.stringify([
  { id: 'predation-prey', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-scale', factor: 0.5 } },
]);
const corner = (birth) => ({
  ...DEF,
  gpgpuPredationEnabled: true,
  gpgpuPredationOutcome: 'kill',
  gpgpuPredationBirth: birth,
  gpgpuParticleRulesLive: CORNER_RULES,
});
// The velocity variant's own composition, transcribed
// from components/useGpgpuSimulationAssets.ts (the
// liveRulesPresent helper and the velocityVariantOptions
// liveSamplerReturned field).
const liveRulesPresent = (c) => M.hasEffectiveLiveRules(c.gpgpuParticleRulesLive ?? '') || M.predationActive(c);
const liveSamplerReturned = (c) => liveRulesPresent(c) && !M.liveRepFragmentStands(c);

// (a) The REP-standing test flips on birth alone.
ok('corner: REP stands while birth is on (birth rule stands it alone)',
  M.liveRepFragmentStands(corner(true)) === true);
ok('corner: REP falls when birth is turned off (nothing else stands it)',
  M.liveRepFragmentStands(corner(false)) === false);
// (b) The velocity variant flag itself flips: the rules
// stay present in both states, so the composite follows
// the REP test.
ok('corner: liveRulesPresent holds in both birth states',
  liveRulesPresent(corner(true)) === true && liveRulesPresent(corner(false)) === true);
ok('corner: liveSamplerReturned flips on birth alone',
  liveSamplerReturned(corner(true)) === false && liveSamplerReturned(corner(false)) === true);
// (c) With a column supply standing (field instances),
// mergedSupplyActive flips on birth alone too.
const INSTANCES = JSON.stringify([
  { kind: 'vortex', pos: [10, 0, 0], radius: 100, strength: 2, tilt: 0 },
  { kind: 'well', pos: [-20, 5, 0], radius: 60, strength: 1 },
]);
const cornerMerged = (birth) => ({ ...corner(birth), gpgpuFieldInstances: INSTANCES });
ok('corner + column supply: mergedSupplyActive flips on birth alone',
  M.mergedSupplyActive(cornerMerged(true), 128) === true
  && M.mergedSupplyActive(cornerMerged(false), 128) === false);
// (d) Boundary 1: the normal shape — no user rule owns
// predation-prey, so the generated prey rule (true-kill,
// REP-consumed) stands the REP regardless of birth.
const normal = (birth) => ({
  ...DEF,
  gpgpuPredationEnabled: true,
  gpgpuPredationOutcome: 'kill',
  gpgpuPredationBirth: birth,
  gpgpuParticleRulesLive: '',
});
ok('boundary: generated prey rule stands the REP in both birth states',
  M.liveRepFragmentStands(normal(true)) === true
  && M.liveRepFragmentStands(normal(false)) === true);
// (e) Boundary 2: predation off — no generated rules at
// all, the toggle changes no rule list, nothing flips.
const disabled = (birth) => ({ ...corner(birth), gpgpuPredationEnabled: false });
ok('boundary: predation off, REP stands in neither birth state',
  M.liveRepFragmentStands(disabled(true)) === false
  && M.liveRepFragmentStands(disabled(false)) === false);
ok('boundary: predation off, liveSamplerReturned does not flip',
  liveSamplerReturned(disabled(true)) === liveSamplerReturned(disabled(false)));
// (f) Negative pin (the observation's original reading):
// ruleVelEffectsActive NEVER flips on a lone birth toggle
// — the key is signature material only for that flag.
// Asserted over every fixture above.
for (const [name, make] of [['corner', corner], ['corner+supply', cornerMerged], ['normal', normal], ['disabled', disabled]]) {
  ok(`ruleVelEffectsActive does not flip on birth (${name})`,
    M.ruleVelEffectsActive(make(true)) === M.ruleVelEffectsActive(make(false)));
}

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);

// FIX-RULELIVE-SIGNATURE-LIFECYCLE — dedicated tests.
//
// The defect (found by the rls2 triage, Duet): in
// components/sceneGpgpuSystem.tsx the live-rule list the
// REP / Aux REP / attribute-write fragments are built from
// is ruleLiveRules — the LIFECYCLE-MERGED list
// (resolveLiveRulesWithLifecycle). A lifecycle-only edit
// (the lifecycle panel rewrites gpgpuLifecycle alone: a
// daemon threshold, a stage rule added or changed) changes
// those fragments, but the three pass signatures —
// ruleLiveSignature (rep), auxRepSignature (auxrep) and
// ruleAttrWriteSignature (raw) — did not include
// gpgpuLifecycle, so the passes were never rebuilt and kept
// evaluating the pre-edit fragment (scene A of the triage:
// a daemon added through the panel never kills). The
// merged-supply plan cache had the same omission and was
// fixed by FIX-MERGEDSUPPLY-LIFECYCLE-SIGNATURE (#254);
// these are the scene-side signatures of the same class.
//
// A second head of the same defect: ruleLiveHasFracture
// classified the PRE-merge user list
// (resolveLiveParticleRules(config.gpgpuParticleRulesLive)),
// so a fracture rule that exists only as a lifecycle stage
// never started the REP readback even though the REP set
// its fracture bit.
//
// The fix: (1) gpgpuLifecycle joins the rep / auxrep / raw
// signatures, placed right after the predation ingredients
// (mergedSignature's placement convention); (2) the
// fracture classification runs over ruleLiveRules.
//
// Scope decisions pinned here:
// - auxrep / raw ARE included. Both fragments are built
//   from the merged list, and a lifecycle stage can carry
//   their actions (set-state / set-group for aux, set-attr
//   for raw), so stage edits change those fragments with no
//   signature movement today (Part 3). The cost — a
//   daemon-only edit now also rebuilds the aux / raw passes
//   although their fragments do not move (Part 5) — is the
//   same treatment any user-rule text edit already gets,
//   and the alternative (signing the fragment strings)
//   would break the signatures' ingredient style.
// - fxv was NOT included by this unit: at the time, the
//   velocity-effects fragments were built by
//   lib/gpgpuRuleVelEffects.ts resolving rules through
//   resolveLiveRulesWithPredation ONLY, so the fx fragments
//   were invariant under lifecycle-only edits and there was
//   no untracked input for the scene signature to track.
//   FIX-FX-LIFECYCLE-MERGE (#272) has since moved the fx
//   resolution onto the lifecycle-merged list, so fxv now
//   carries the ingredient too — pins 1e / 1f below were
//   flipped by that unit, and the old Part 4a pin (a
//   lifecycle vel-scale stage alone does not stand the fx
//   pass) moved there in positive form. Part 4 below keeps
//   the parts of the invariance that still hold: lifecycle
//   edits that add no fx rule (daemons, a set-state stage
//   beside a user rule) leave the fx fragments
//   byte-identical.
//
// Part 1 pins the scene wiring (source pins). Parts 2–5 pin
// the lib-level premises with the real modules. On the
// pre-fix tree Part 1 fails and Parts 2–5 pass; on the
// fixed tree everything passes. (Pins 1e / 1f and Part 4
// were updated by FIX-FX-LIFECYCLE-MERGE, #272 — see the
// fxv bullet above.)
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.frsl-bundle-${process.pid}.mjs`);
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// ---------------------------------------------------------------------------
// Part 1 — scene source pins
// ---------------------------------------------------------------------------
const scene = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');

const statementOf = (decl) => {
  const start = scene.indexOf(decl);
  if (start < 0) return '';
  const end = scene.indexOf(": '';", start);
  return end < 0 ? '' : scene.slice(start, end);
};
const ING = "${config.gpgpuPredationGraceSeconds}|${config.gpgpuLifecycle ?? ''}|${config.gpgpuGroupsData ?? ''}";

const repStmt = statementOf('const ruleLiveSignature');
check('1a rep signature carries the lifecycle ingredient after the predation ingredients',
  repStmt.includes(ING));
check('1b rep signature keeps its prior ingredients (merged strip, aggregates, hold)',
  repStmt.includes('merged${mergedPlan?.stripRows ?? 0}') && repStmt.includes('agg:${aggregateBindingsSignature}') && repStmt.includes("ruleLiveHoldSafe ? '|hold' : ''"));

const auxStmt = statementOf('const auxRepSignature');
check('1c auxrep signature carries the lifecycle ingredient after the predation ingredients',
  auxStmt.includes(ING));

const rawStmt = statementOf('const ruleAttrWriteSignature');
check('1d raw signature carries the lifecycle ingredient after the predation ingredients',
  rawStmt.includes(ING));

const fxvStmt = statementOf('const ruleVelFxSignature');
check('1e fxv signature carries the lifecycle ingredient after the predation ingredients (flipped by FIX-FX-LIFECYCLE-MERGE: the fx builders now resolve the merged list)',
  fxvStmt.includes(ING));

const lifecycleUses = scene.split('${config.gpgpuLifecycle ??').length - 1;
check('1f the lifecycle ingredient appears exactly 4 times in the scene (rep, auxrep, raw, fxv — the count flipped by FIX-FX-LIFECYCLE-MERGE)',
  lifecycleUses === 4, `found ${lifecycleUses}`);

const fracStart = scene.indexOf('const ruleLiveHasFracture');
const fracBlock = fracStart < 0 ? '' : scene.slice(fracStart, fracStart + 500);
check('1g the fracture gate classifies the lifecycle-merged list (ruleLiveRules)',
  fracBlock.includes('classifyLiveRules(\n    ruleLiveRules,'));
check('1h the scene no longer resolves the pre-merge list for the fracture gate (import dropped)',
  !scene.includes('resolveLiveParticleRules'));

// ---------------------------------------------------------------------------
// Parts 2–5 — lib-level premises with the real modules
// ---------------------------------------------------------------------------
await build({
  stdin: {
    contents: `
      export { buildRuleEvalFragment, buildAuxRuleEvalFragment, buildRuleAttrWriteFragment, classifyLiveRules, resolveLiveParticleRules } from './lib/gpgpuParticleRulesLive.ts';
      export { resolveLiveRulesWithLifecycle } from './lib/gpgpuLifecycleRules.ts';
      export { buildRuleVelEffectsFragments } from './lib/gpgpuRuleVelEffects.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const {
  buildRuleEvalFragment, buildAuxRuleEvalFragment, buildRuleAttrWriteFragment,
  classifyLiveRules, resolveLiveParticleRules,
  resolveLiveRulesWithLifecycle, buildRuleVelEffectsFragments,
  APP_STATE_DEFAULT_GPGPU,
} = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const NAMES = APP_STATE_DEFAULT_GPGPU.gpgpuAttrNames;
const NAMES2 = APP_STATE_DEFAULT_GPGPU.gpgpuAttrNames2;
const REP_OPTS = { names: NAMES, names2: NAMES2, groupDefs: [], densityAvailable: true, aggregateBindings: [], aggregatesAvailable: false };
const AUX_OPTS = { names: NAMES, names2: NAMES2, groupDefs: [] };
const RAW_OPTS = { names: NAMES, names2: NAMES2, groupDefs: [], densityAvailable: true, aggregateBindings: [], aggregatesAvailable: false };
const FRAC_OPTS = { names: NAMES, names2: NAMES2, groupDefs: [], densityAvailable: true };

const doc = (over) => JSON.stringify({ birth: null, life: null, death: null, daemons: [], ...over });
const DAEMON3 = doc({ daemons: [{ kind: 'age', mode: 'above', threshold: 3 }] });
const DAEMON5 = doc({ daemons: [{ kind: 'age', mode: 'above', threshold: 5 }] });
const STAGE_STATE2 = doc({ birth: { condition: '', action: { type: 'set-state', state: 2 } } });
const STAGE_STATE3 = doc({ birth: { condition: '', action: { type: 'set-state', state: 3 } } });
const STAGE_ATTR_A = doc({ life: { condition: '', action: { type: 'set-attr', slot: 'b', expr: '0.5' } } });
const STAGE_ATTR_B = doc({ life: { condition: '', action: { type: 'set-attr', slot: 'b', expr: '0.25' } } });
const STAGE_FRACTURE = doc({ life: { condition: 'age > 0.5', action: { type: 'fracture' } } });
const FULL_D3 = doc({ birth: { condition: '', action: { type: 'set-state', state: 2 } }, life: { condition: '', action: { type: 'set-attr', slot: 'b', expr: '0.5' } }, daemons: [{ kind: 'age', mode: 'above', threshold: 3 }] });
const FULL_D5 = doc({ birth: { condition: '', action: { type: 'set-state', state: 2 } }, life: { condition: '', action: { type: 'set-attr', slot: 'b', expr: '0.5' } }, daemons: [{ kind: 'age', mode: 'above', threshold: 5 }] });

const USER_KILL = JSON.stringify([{ id: 'u1', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'kill' } }]);
const USER_VELSCALE = JSON.stringify([{ id: 'u2', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-scale', factor: 0.5 } }]);
const cfg = (over) => ({ ...APP_STATE_DEFAULT_GPGPU, gpgpuParticleRulesLive: '', gpgpuLifecycle: '', ...over });

// --- Part 2: the REP fragment moves with lifecycle-only edits --------------
{
  const a = cfg({ gpgpuParticleRulesLive: USER_KILL, gpgpuLifecycle: DAEMON3 });
  const b = cfg({ gpgpuParticleRulesLive: USER_KILL, gpgpuLifecycle: DAEMON5 });
  const fa = buildRuleEvalFragment(resolveLiveRulesWithLifecycle(a), REP_OPTS);
  const fb = buildRuleEvalFragment(resolveLiveRulesWithLifecycle(b), REP_OPTS);
  check('2a REP fragment stands with a user rule + daemon', typeof fa === 'string' && fa.length > 0);
  check('2b a daemon-threshold-only edit changes the REP fragment (the untracked input)',
    typeof fb === 'string' && fa !== fb);
  const withStage = cfg({ gpgpuLifecycle: STAGE_STATE2 });
  const without = cfg({});
  check('2c a lifecycle stage alone makes the REP stand; no lifecycle, no REP',
    typeof buildRuleEvalFragment(resolveLiveRulesWithLifecycle(withStage), REP_OPTS) === 'string'
    && buildRuleEvalFragment(resolveLiveRulesWithLifecycle(without), REP_OPTS) === null);
}

// --- Part 3: aux / raw fragments move with lifecycle stage edits -----------
{
  const a = cfg({ gpgpuLifecycle: STAGE_STATE2 });
  const b = cfg({ gpgpuLifecycle: STAGE_STATE3 });
  const auxA = buildAuxRuleEvalFragment(resolveLiveRulesWithLifecycle(a), AUX_OPTS);
  const auxB = buildAuxRuleEvalFragment(resolveLiveRulesWithLifecycle(b), AUX_OPTS);
  check('3a a lifecycle set-state stage makes the Aux fragment stand', typeof auxA === 'string' && auxA.length > 0);
  check('3b a stage set-state edit changes the Aux fragment', typeof auxB === 'string' && auxA !== auxB);
  check('3c the pre-merge list has no Aux fragment for the same config (stage invisible pre-merge)',
    buildAuxRuleEvalFragment(resolveLiveParticleRules(a.gpgpuParticleRulesLive ?? ''), AUX_OPTS) === null);

  const c = cfg({ gpgpuLifecycle: STAGE_ATTR_A });
  const d = cfg({ gpgpuLifecycle: STAGE_ATTR_B });
  const rawA = buildRuleAttrWriteFragment(resolveLiveRulesWithLifecycle(c), RAW_OPTS);
  const rawB = buildRuleAttrWriteFragment(resolveLiveRulesWithLifecycle(d), RAW_OPTS);
  check('3d a lifecycle set-attr stage makes the attribute-write fragment stand', typeof rawA === 'string' && rawA.length > 0);
  check('3e a stage set-attr edit changes the attribute-write fragment', typeof rawB === 'string' && rawA !== rawB);
  check('3f the pre-merge list has no attribute-write fragment for the same config',
    buildRuleAttrWriteFragment(resolveLiveParticleRules(c.gpgpuParticleRulesLive ?? ''), RAW_OPTS) === null);
}

// --- Part 4: fx fragments move only with fx-bearing lifecycle edits -------
// (The old 4a — a lifecycle vel-scale stage alone does not
// stand the fx pass — was this unit's pin of the pre-#272
// resolution. FIX-FX-LIFECYCLE-MERGE removed it here and
// carries the positive form in its own dedicated test.)
{
  const fxOf = (c) => {
    const f = buildRuleVelEffectsFragments(c);
    return f === null ? null : JSON.stringify(f);
  };
  const base = fxOf(cfg({ gpgpuParticleRulesLive: USER_VELSCALE }));
  check('4b a user vel-scale rule stands the fx pass', typeof base === 'string');
  check('4c daemon edits leave the fx fragments byte-identical',
    fxOf(cfg({ gpgpuParticleRulesLive: USER_VELSCALE, gpgpuLifecycle: DAEMON3 })) === base
    && fxOf(cfg({ gpgpuParticleRulesLive: USER_VELSCALE, gpgpuLifecycle: DAEMON5 })) === base);
  check('4d a lifecycle stage added beside the user rule leaves the fx fragments byte-identical',
    fxOf(cfg({ gpgpuParticleRulesLive: USER_VELSCALE, gpgpuLifecycle: STAGE_STATE2 })) === base);
}

// --- Part 5: the accepted cost — daemon-only edits do not move aux / raw ---
{
  const a = cfg({ gpgpuLifecycle: FULL_D3 });
  const b = cfg({ gpgpuLifecycle: FULL_D5 });
  check('5a a daemon-only edit leaves the Aux fragment unchanged (rebuild is surplus, accepted)',
    buildAuxRuleEvalFragment(resolveLiveRulesWithLifecycle(a), AUX_OPTS)
    === buildAuxRuleEvalFragment(resolveLiveRulesWithLifecycle(b), AUX_OPTS));
  check('5b a daemon-only edit leaves the attribute-write fragment unchanged (same)',
    buildRuleAttrWriteFragment(resolveLiveRulesWithLifecycle(a), RAW_OPTS)
    === buildRuleAttrWriteFragment(resolveLiveRulesWithLifecycle(b), RAW_OPTS));
  check('5c the same daemon-only edit DOES change the REP fragment (Part 2 restated on the full doc)',
    buildRuleEvalFragment(resolveLiveRulesWithLifecycle(a), REP_OPTS)
    !== buildRuleEvalFragment(resolveLiveRulesWithLifecycle(b), REP_OPTS));
}

// --- Part 6: the fracture gate's premise ------------------------------------
{
  const c = cfg({ gpgpuLifecycle: STAGE_FRACTURE });
  const hasLiveFracture = (rules) => classifyLiveRules(rules, FRAC_OPTS)
    .some((e) => e.rule.action.type === 'fracture' && e.route === 'live');
  check('6a a lifecycle-stage fracture classifies live over the merged list',
    hasLiveFracture(resolveLiveRulesWithLifecycle(c)));
  check('6b the same stage is invisible over the pre-merge user list (the defect)',
    !hasLiveFracture(resolveLiveParticleRules(c.gpgpuParticleRulesLive ?? '')));
  check('6c no lifecycle document, no fracture over the merged list either',
    !hasLiveFracture(resolveLiveRulesWithLifecycle(cfg({}))));
}

console.log(`\n${checks} checks, ${failures} failures`);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

// Action vocabulary expansion (operator/rule grammar unit):
// the five new rule actions — vel-scale / vel-cap / vel-align /
// time-scale / pose — across the three surfaces: parse (baked
// + live grammars), the live twin's effects aggregate (with
// the velocity application order scale → cap → align), and
// the live supply for time-scale through the local-time
// resolution (group target, unconditional rules only; the
// rest are reported as dropped, never ignored). The existing
// three actions are pinned unchanged.
// Run: node scripts/layer1-rule-action-vocabulary.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'rule-action-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b) => Math.abs(a - b) < 1e-9;
await build({
  stdin: {
    contents: `
      export { validateParticleRule, parseParticleRules } from './lib/gpgpuParticleRules.ts';
      export {
        validateLiveParticleRule, classifyLiveRules, evaluateLiveRuleStep,
        applyLiveRuleEffectsToVelocity,
      } from './lib/gpgpuParticleRulesLive.ts';
      export { resolveLocalTime } from './lib/gpgpuLocalTime.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

const rule = (id, action, extra = {}) => ({
  id, enabled: true, target: { type: 'all' }, condition: '', action, ...extra,
});

// -- parse: baked grammar ---------------------------------------------------------
check('vel-scale parses and clamps to [0, 8]',
  M.validateParticleRule(rule('a', { type: 'vel-scale', factor: 99 })).action.factor === 8);
check('vel-cap parses', M.validateParticleRule(rule('a', { type: 'vel-cap', max: 12 })).action.max === 12);
check('vel-align parses and clamps amount',
  M.validateParticleRule(rule('a', { type: 'vel-align', direction: [0, 1, 0], amount: 2 })).action.amount === 1);
check('vel-align rejects a malformed direction',
  M.validateParticleRule(rule('a', { type: 'vel-align', direction: [0, 1], amount: 0.5 })) === null);
check('time-scale clamps to the local-time range [0, 4]',
  M.validateParticleRule(rule('a', { type: 'time-scale', factor: 9 })).action.factor === 4);
check('pose parses', (() => {
  const p = M.validateParticleRule(rule('a', { type: 'pose', size: 2, align: true })).action;
  return p.size === 2 && p.align === true;
})());
check('existing actions still parse',
  M.validateParticleRule(rule('a', { type: 'kill' })) !== null
  && M.validateParticleRule(rule('a', { type: 'force-gate', force: 'all' })) !== null
  && M.validateParticleRule(rule('a', { type: 'color', color: [1, 0, 0] })) !== null);

// -- parse: live grammar ------------------------------------------------------------
check('live grammar accepts the new actions',
  M.validateLiveParticleRule(rule('a', { type: 'vel-scale', factor: 0.5 })) !== null
  && M.validateLiveParticleRule(rule('a', { type: 'time-scale', factor: 0.25 })) !== null
  && M.validateLiveParticleRule(rule('a', { type: 'pose', size: 1, align: false })) !== null);

// -- twin effects ---------------------------------------------------------------------
const live = (rules) => M.classifyLiveRules(
  rules.map((r) => M.validateLiveParticleRule(r)),
  { names: [], names2: [], groupDefs: [] },
);
const input = { slots: [], vars: {} };
const composed = M.evaluateLiveRuleStep(live([
  rule('s1', { type: 'vel-scale', factor: 2 }),
  rule('s2', { type: 'vel-scale', factor: 0.25 }),
  rule('c1', { type: 'vel-cap', max: 3 }),
  rule('t1', { type: 'time-scale', factor: 0.5 }),
  rule('t2', { type: 'time-scale', factor: 0.25 }),
  rule('p1', { type: 'pose', size: 2, align: true }),
]), input);
check('vel-scale composes multiplicatively', composed.effects.velScale === 0.5);
check('vel-cap takes the minimum', composed.effects.velCap === 3);
check('time-scale is last-wins', composed.effects.timeFactor === 0.25);
check('pose is last-wins', composed.effects.poseSize === 2 && composed.effects.poseAlign === true);
const applied = M.applyLiveRuleEffectsToVelocity(composed.effects, [4, 0, 0]);
check('velocity application: scale then cap', near(applied[0], 2) && near(applied[1], 0));
const aligned = M.applyLiveRuleEffectsToVelocity(
  { velScale: 1, velCap: Infinity, velAlign: { direction: [0, 1, 0], amount: 1 }, timeFactor: 1, poseSize: null, poseAlign: false },
  [3, 0, 0],
);
check('velocity application: full align keeps the speed', near(aligned[0], 0) && near(aligned[1], 3));
const identity = M.evaluateLiveRuleStep(live([rule('k', { type: 'kill' })]), input);
check('no new action matched = identity effects',
  identity.effects.velScale === 1 && identity.effects.velCap === Infinity
  && identity.effects.velAlign === null && identity.effects.timeFactor === 1
  && identity.effects.poseSize === null);
check('kill still sets its mask bit', identity.mask !== 0);

// -- live supply: time-scale through local-time resolution ------------------------------
const groupDefs = JSON.stringify([{
  id: 'slow-group', name: 'slow',
  source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } },
}]);
const ruleEntry = M.resolveLocalTime({
  gpgpuLocalTimeGroups: '',
  gpgpuGroupsData: groupDefs,
  gpgpuParticleRules: JSON.stringify([
    { id: 'r1', enabled: true, target: { type: 'group', id: 'slow-group' }, condition: '', action: { type: 'time-scale', factor: 0.25 } },
  ]),
});
check('an unconditional group time-scale rule resolves into the table',
  ruleEntry.active && ruleEntry.entries.length === 1 && ruleEntry.entries[0].factor === 0.25);
const conditional = M.resolveLocalTime({
  gpgpuLocalTimeGroups: '',
  gpgpuGroupsData: groupDefs,
  gpgpuParticleRules: JSON.stringify([
    { id: 'r2', enabled: true, target: { type: 'group', id: 'slow-group' }, condition: 'age > 0.5', action: { type: 'time-scale', factor: 0.25 } },
  ]),
});
check('a conditional time-scale rule is reported, not ignored',
  !conditional.active && conditional.dropped.some((d) => d.reason === 'rule-has-condition'));
const allTarget = M.resolveLocalTime({
  gpgpuLocalTimeGroups: '',
  gpgpuGroupsData: groupDefs,
  gpgpuParticleRules: JSON.stringify([
    { id: 'r3', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'time-scale', factor: 0.25 } },
  ]),
});
check('a non-group time-scale rule is reported, not ignored',
  !allTarget.active && allTarget.dropped.some((d) => d.reason === 'rule-target-not-group'));
const precedence = M.resolveLocalTime({
  gpgpuLocalTimeGroups: JSON.stringify([{ group: 'slow-group', factor: 0.5 }]),
  gpgpuGroupsData: groupDefs,
  gpgpuParticleRules: JSON.stringify([
    { id: 'r4', enabled: true, target: { type: 'group', id: 'slow-group' }, condition: '', action: { type: 'time-scale', factor: 0.25 } },
  ]),
});
check('authored entries keep precedence (they come first)',
  precedence.entries.length === 2 && precedence.entries[0].factor === 0.5 && precedence.entries[1].factor === 0.25);
const noRules = M.resolveLocalTime({ gpgpuLocalTimeGroups: '', gpgpuGroupsData: groupDefs, gpgpuParticleRules: '' });
check('no rules and no entries stays inactive (legacy)', !noRules.active && noRules.entries.length === 0);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

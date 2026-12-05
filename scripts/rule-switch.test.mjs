// RULE-SWITCH dedicated tests: the switch action in both
// grammars and the live twin. Mirrors the vocabulary
// test's build pattern.
// Run: node scripts/rule-switch.test.mjs
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.rule-switch-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export { validateParticleRule } from './lib/gpgpuParticleRules.ts';
      export { validateLiveParticleRule, classifyLiveRules, evaluateLiveRuleStep, applyLiveRuleEffectsToVelocity } from './lib/gpgpuParticleRulesLive.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

const rule = (action) => ({
  id: 'sw1', enabled: true, target: { type: 'all' }, condition: 'age > 0', action,
});

// -- both grammars parse the action ---------------------------------------------
{
  const b = M.validateParticleRule(rule({ type: 'switch', pinned: true }));
  check('bake grammar keeps switch/pinned', !!b && b.action.type === 'switch' && b.action.pinned === true);
  const l = M.validateLiveParticleRule(rule({ type: 'switch', pinned: false }));
  check('live grammar keeps switch/release', !!l && l.action.type === 'switch' && l.action.pinned === false);
  check('a non-boolean pinned drops the rule in both grammars',
    M.validateParticleRule(rule({ type: 'switch', pinned: 1 })) === null &&
    M.validateLiveParticleRule(rule({ type: 'switch', pinned: 'yes' })) === null);
}

// -- twin composition ---------------------------------------------------------------
const step = (rules, prevPinned) => M.evaluateLiveRuleStep(
  M.classifyLiveRules(rules.map((r) => M.validateLiveParticleRule(r)).filter(Boolean), { names: [], names2: [], groupDefs: [] }),
  { slots: [], vars: { age: 1 }, prevPinned },
  [],
).effects;
{
  const pin = step([rule({ type: 'switch', pinned: true })], false);
  check('a matched pin action pins', pin.pinned === true);
  const release = step([rule({ type: 'switch', pinned: false })], true);
  check('a matched release action frees a carried-in pin', release.pinned === false);
  const carried = step([], true);
  check('with no match the carried-in pin stands', carried.pinned === true);
  const none = step([], undefined);
  check('with no input the identity is unpinned', none.pinned === false);
  const lastWins = step([
    { ...rule({ type: 'switch', pinned: true }), id: 'a' },
    { ...rule({ type: 'switch', pinned: false }), id: 'b' },
  ], false);
  check('composition is last-wins in rule order', lastWins.pinned === false);
}

// -- application ---------------------------------------------------------------------
{
  const fx = step([rule({ type: 'switch', pinned: true })], false);
  const out = M.applyLiveRuleEffectsToVelocity(fx, [3, 4, 0], 0);
  check('a pinned particle velocity applies as zero', out[0] === 0 && out[1] === 0 && out[2] === 0);
  const free = step([], false);
  const out2 = M.applyLiveRuleEffectsToVelocity(free, [3, 4, 0], 0);
  check('an unpinned particle velocity is unchanged', out2[0] === 3 && out2[1] === 4 && out2[2] === 0);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

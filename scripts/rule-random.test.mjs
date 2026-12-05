// RULE-RANDOM dedicated tests: the rand action across parse
// (both grammars), the twin's velRand aggregate and the
// deterministic application. Mirrors the RULE-ACTION test's
// build pattern.
// Run: node scripts/rule-random.test.mjs
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.rule-random-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b) => Math.abs(a - b) < 1e-9;
await build({
  stdin: {
    contents: `
      export { validateParticleRule } from './lib/gpgpuParticleRules.ts';
      export {
        validateLiveParticleRule, classifyLiveRules, evaluateLiveRuleStep,
        applyLiveRuleEffectsToVelocity, ruleRandStream, ruleRandDirection,
      } from './lib/gpgpuParticleRulesLive.ts';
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

// -- parse ----------------------------------------------------------------------
check('bake grammar parses rand and clamps amount to [0, 1]',
  M.validateParticleRule(rule('a', { type: 'rand', amount: 7 })).action.amount === 1);
check('bake grammar rejects a non-numeric rand amount',
  M.validateParticleRule(rule('a', { type: 'rand', amount: 'x' })) === null);
check('live grammar parses rand',
  M.validateLiveParticleRule(rule('a', { type: 'rand', amount: 0.25 })) !== null);

// -- the deterministic stream -----------------------------------------------------
check('the stream is stable for a rule id', M.ruleRandStream('rule-1') === M.ruleRandStream('rule-1'));
check('different rules get different streams', M.ruleRandStream('rule-1') !== M.ruleRandStream('rule-2'));
{
  const d = M.ruleRandDirection(5, M.ruleRandStream('rule-1'));
  check('the random direction is a unit vector', near(Math.hypot(d[0], d[1], d[2]), 1));
  const d2 = M.ruleRandDirection(5, M.ruleRandStream('rule-1'));
  check('the random direction replays exactly', d[0] === d2[0] && d[1] === d2[1] && d[2] === d2[2]);
  const d3 = M.ruleRandDirection(6, M.ruleRandStream('rule-1'));
  check('different particles get different directions', d[0] !== d3[0] || d[1] !== d3[1] || d[2] !== d3[2]);
}

// -- the twin's aggregate -----------------------------------------------------------
const compose = (rules, index = 0) => M.evaluateLiveRuleStep(
  M.classifyLiveRules(rules, {}),
  { slots: [0, 0, 0, 0], vars: {}, index },
);
{
  const one = compose([rule('r1', { type: 'rand', amount: 0.5 })], 3);
  check('a matched rand rule sets velRand with its stream',
    one.effects.velRand !== null && one.effects.velRand.amount === 0.5
    && one.effects.velRand.stream === M.ruleRandStream('r1'));
  const two = compose([
    rule('r1', { type: 'rand', amount: 0.5 }),
    rule('r2', { type: 'rand', amount: 0.25 }),
  ]);
  check('rand is last-wins', two.effects.velRand.amount === 0.25
    && two.effects.velRand.stream === M.ruleRandStream('r2'));
  const none = compose([rule('k', { type: 'kill' })]);
  check('no rand rule matched = velRand stays null', none.effects.velRand === null);
}

// -- the application ------------------------------------------------------------------
{
  const stream = M.ruleRandStream('r1');
  const fx = { velScale: 1, velCap: Infinity, velAlign: null, timeFactor: 1, poseSize: null, poseAlign: false, velRand: { amount: 1, stream } };
  const out = M.applyLiveRuleEffectsToVelocity(fx, [3, 0, 0], 7);
  const dir = M.ruleRandDirection(7, stream);
  check('amount 1 replaces the direction with the random one, speed preserved',
    near(out[0], dir[0] * 3) && near(out[1], dir[1] * 3) && near(out[2], dir[2] * 3));
  const half = M.applyLiveRuleEffectsToVelocity({ ...fx, velRand: { amount: 0.5, stream } }, [3, 0, 0], 7);
  check('amount 0.5 preserves the speed', near(Math.hypot(half[0], half[1], half[2]), 3));
  const zero = M.applyLiveRuleEffectsToVelocity({ ...fx, velRand: { amount: 0, stream } }, [3, 0, 0], 7);
  check('amount 0 leaves the velocity untouched', zero[0] === 3 && zero[1] === 0 && zero[2] === 0);
  const still = M.applyLiveRuleEffectsToVelocity(fx, [0, 0, 0], 7);
  check('a resting particle stays resting', still[0] === 0 && still[1] === 0 && still[2] === 0);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

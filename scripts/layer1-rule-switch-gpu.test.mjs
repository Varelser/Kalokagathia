// RULE-SWITCH-GPU dedicated tests: the switch action's GPU
// consumption — the pin latch persisted as bit 15 of the
// REP mask (initialised from the previous output, composed
// last-wins, released by a matched release), re-derived by
// the fx aggregate onto part 2's fourth channel, the
// velocity tail's zeroing ahead of every other stage, and
// the position pass's hold on the live variants. The
// discovery this unit rests on is pinned too: a switch-only
// rule list now stands the REP (its consumer is the REP
// itself). Mirrors the RULE-RANDOM-GPU test's build pattern.
// Run: node scripts/layer1-rule-switch-gpu.test.mjs
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.rule-switch-gpu-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export {
        validateLiveParticleRule, classifyLiveRules, evaluateLiveRuleStep,
        buildRuleEvalFragment, buildRuleVelEffectsFragment,
        LIVE_RULE_PINNED_BIT, LIVE_RULE_CONSUMED_ACTIONS, LIVE_RULE_CONSUMED_ACTIONS_SWITCH_GPU,
      } from './lib/gpgpuParticleRulesLive.ts';
      export { buildRuleVelEffectsFragments } from './lib/gpgpuRuleVelEffects.ts';
      export { buildVelocityTail } from './components/gpgpuShaderSimulationVelocityMainTail.ts';
      export { buildPositionFragment, SIM_POS_FRAG } from './components/gpgpuShaderSimulationPosition.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

const rule = (id, action) => M.validateLiveParticleRule({
  id, enabled: true, target: { type: 'all' }, condition: '', action,
});
const opts = { names: [], names2: [], groupDefs: [] };
const pin = (id) => rule(id, { type: 'switch', pinned: true });
const release = (id) => rule(id, { type: 'switch', pinned: false });
const step = (rules, extra = {}) => M.evaluateLiveRuleStep(
  M.classifyLiveRules(rules, {}), { slots: [0, 0, 0, 0], vars: {}, ...extra });

// -- the bit and the consumption --------------------------------------------------
check('LIVE_RULE_PINNED_BIT is 32768 (bit 15)', M.LIVE_RULE_PINNED_BIT === 32768);
check('switch is REP-consumed through its own slice list',
  M.LIVE_RULE_CONSUMED_ACTIONS_SWITCH_GPU.length === 1
  && M.LIVE_RULE_CONSUMED_ACTIONS_SWITCH_GPU[0] === 'switch'
  && M.LIVE_RULE_CONSUMED_ACTIONS.includes('switch'));

// -- the twin's mask: stands / carries / releases ----------------------------------
check('the twin mask stands bit 15 for a matched pin',
  (step([pin('a')]).mask & 32768) !== 0 && step([pin('a')]).effects.pinned === true);
check('the twin mask carries the pin in from prevPinned',
  (step([rule('k', { type: 'kill' })], { prevPinned: true }).mask & 32768) !== 0);
check('a matched release clears the carried pin',
  (step([release('r')], { prevPinned: true }).mask & 32768) === 0
  && step([release('r')], { prevPinned: true }).effects.pinned === false);
check('the twin pin is last-wins in both orders',
  step([pin('a'), release('b')]).effects.pinned === false
  && step([release('a'), pin('b')]).effects.pinned === true);

// -- the REP fragment ----------------------------------------------------------------
const repFrag = M.buildRuleEvalFragment([pin('a')], opts);
check('the REP stands for a switch-only rule list', typeof repFrag === 'string');
check('the REP initialises the latch from the previous output bit 15',
  repFrag.includes('float livePinned = mod(floor(prev.r / 32768.0), 2.0);'));
check('the REP composes switch last-wins (pin and release forms)',
  repFrag.includes('livePinned = (matched0 > 0.5) ? 1.0 : livePinned;')
  && M.buildRuleEvalFragment([release('r')], opts).includes('livePinned = (matched0 > 0.5) ? 0.0 : livePinned;'));
check('the REP mask term carries the latch',
  repFrag.includes('livePinned * 32768.0'));

// -- the fx fragment -------------------------------------------------------------------
const fxFrag = M.buildRuleVelEffectsFragment([pin('a')], { ...opts, part: 2 });
check('the fx fragment re-derives the latch from the held REP output',
  fxFrag.includes('float fxPinned = mod(floor(prev.r / 32768.0), 2.0);'));
check('the fx fragment composes switch and writes it to part 2 channel w',
  fxFrag.includes('fxPinned = (matched0 > 0.5) ? 1.0 : fxPinned;')
  && fxFrag.includes('gl_FragColor = vec4(fxRandAmt, fxStreamHi, fxStreamLo, fxPinned);'));
const switchJson = JSON.stringify([{ id: 'x', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'switch', pinned: true } }]);
check('a switch-only rule list stands the fx pass',
  (() => { const f = M.buildRuleVelEffectsFragments({ gpgpuParticleRulesLive: switchJson }); return !!f && typeof f.fragmentC === 'string'; })());

// -- the velocity tail -------------------------------------------------------------------
const fxTail = M.buildVelocityTail({ ruleVelEffects: true });
check('the velocity tail zeroes a pinned particle before the scale stage',
  fxTail.indexOf('if (fxC.w > 0.5) vel = vec3(0.0);') > 0
  && fxTail.indexOf('if (fxC.w > 0.5) vel = vec3(0.0);') < fxTail.indexOf('vel *= fxA.r;'));
check('the pin zeroing precedes the rand step in the tail',
  fxTail.indexOf('if (fxC.w > 0.5) vel = vec3(0.0);') < fxTail.indexOf('kaloRuleRandDirection(fxIndex, fxStream)'));

// -- the position hold ---------------------------------------------------------------------
const livePos = M.buildPositionFragment({ particleRulesLive: true });
check('the position live variant holds a pinned particle where it was loaded',
  livePos.includes('uniform bool uParticleRuleLivePinnedEnabled;')
  && livePos.includes('float liveMaskPin = texture2D(uRuleLiveTex, vUv).r;')
  && livePos.includes('if (mod(floor(liveMaskPin / 32768.0), 2.0) > 0.5) {')
  && livePos.includes('gl_FragColor = vec4(pos, age);'));
const mergedPos = M.buildPositionFragment({ particleRulesLive: true, particleRulesLiveMerged: true });
check('the merged position variant holds with the scaled live read',
  mergedPos.includes('float liveMaskPin = texture2D(uRuleLiveTex, vec2(vUv.x, vUv.y * uLiveTexYScale)).r;'));
check('the stock position shader has no pin hold (byte-identical discipline)',
  !M.SIM_POS_FRAG.includes('uParticleRuleLivePinnedEnabled')
  && !M.buildPositionFragment().includes('liveMaskPin'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

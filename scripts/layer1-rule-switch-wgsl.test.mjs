// RULE-SWITCH-WGSL dedicated tests: the switch action's pin
// latch on the WebGPU route — the WGSL REP twin persists the
// latch as bit 15 of the REP mask (initialised from the
// previous output's bit 15, composed last-wins, released by a
// matched release), and the WGSL position pass holds a pinned
// particle where it was loaded, gated by bit 2 of the packed
// live flag word. The WGSL counterpart of
// layer1-rule-switch-gpu.test.mjs (the GLSL route's test);
// the twin semantics it mirrors are the fixed RULE-SWITCH
// semantics. The velocity side is the definition owner's
// plan B: a branch inside the existing WGSL velocity pass
// zeroes the outgoing velocity while the latch stands (the
// velocity-effects pass itself has no WGSL form and stays a
// separate unit's subject). VEL-EFFECTS-WGSL (2026-12-07)
// later unified the pin's velocity carrier into the fx
// block: the direct tail zeroing was removed and the
// block's part-C zeroing (its first stage) is the carrier
// — the velocity checks below were re-pointed to that
// reading, as the judgment required.
// Run: node scripts/layer1-rule-switch-wgsl.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.rule-switch-wgsl-bundle-${process.pid}.mjs`);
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
        buildRuleEvalFragment, buildRuleEvalWgsl,
        LIVE_RULE_PINNED_BIT,
      } from './lib/gpgpuParticleRulesLive.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

const rule = (id, action, condition = '') => M.validateLiveParticleRule({
  id, enabled: true, target: { type: 'all' }, condition, action,
});
const opts = { names: [], names2: [], groupDefs: [] };
const pin = rule('pin', { type: 'switch', pinned: true });
const release = rule('rel', { type: 'switch', pinned: false });
const step = (rules, extra = {}) => M.evaluateLiveRuleStep(
  M.classifyLiveRules(rules, {}), { slots: [0, 0, 0, 0], vars: {}, ...extra });
const computeSrc = readFileSync(join(ROOT, 'lib/webgpuCompute.ts'), 'utf8');
const passesSrc = readFileSync(join(ROOT, 'components/gpgpuSimulationPasses.ts'), 'utf8');

// --- The shared semantics the WGSL side mirrors -----------------------------

check('LIVE_RULE_PINNED_BIT is 32768 (bit 15)', M.LIVE_RULE_PINNED_BIT === 32768);
check('the twin mask stands bit 15 for a matched pin',
  (step([pin]).mask & 32768) !== 0 && step([pin]).effects.pinned === true);
check('the twin mask carries the pin in from prevPinned',
  (step([rule('k', { type: 'kill' })], { prevPinned: true }).mask & 32768) !== 0);
check('a matched release clears the carried pin',
  (step([release], { prevPinned: true }).mask & 32768) === 0
  && step([release], { prevPinned: true }).effects.pinned === false);
check('the twin pin is last-wins in both orders',
  step([pin, release]).effects.pinned === false
  && step([release, pin]).effects.pinned === true);

// --- The WGSL REP -------------------------------------------------------------

const repWgsl = M.buildRuleEvalWgsl([pin], opts);
check('the WGSL REP stands for a switch-only rule list', typeof repWgsl === 'string');
check('the WGSL REP initialises the latch from the previous output bit 15',
  typeof repWgsl === 'string'
  && repWgsl.includes('var livePinned = select(0.0, 1.0, (u32(prev.r + 0.5) & 32768u) != 0u);'),
  typeof repWgsl === 'string' ? repWgsl.split('\n').find((l) => l.includes('livePinned =')) : 'null');
check('the WGSL REP composes a matched pin',
  typeof repWgsl === 'string' && repWgsl.includes('livePinned = select(livePinned, 1.0, matched0 > 0.5);'));
const repRel = M.buildRuleEvalWgsl([release], opts);
check('the WGSL REP composes a matched release',
  typeof repRel === 'string' && repRel.includes('livePinned = select(livePinned, 0.0, matched0 > 0.5);'));
check('the WGSL REP composes the pin last-wins in rule order',
  typeof repWgsl === 'string'
  && (() => { const both = M.buildRuleEvalWgsl([pin, release], opts); return typeof both === 'string'
    && both.indexOf('livePinned = select(livePinned, 1.0, matched0 > 0.5);')
      < both.indexOf('livePinned = select(livePinned, 0.0, matched1 > 0.5);'); })());
check('the WGSL REP mask term carries the latch',
  typeof repWgsl === 'string' && repWgsl.includes('+ livePinned * 32768.0;'));
{
  const frag = M.buildRuleEvalFragment([pin], opts);
  const line = (src, prefix) => src.split('\n').map((l) => l.trim()).find((l) => l.startsWith(prefix));
  check('the WGSL aggregate line is identical to the GLSL builder\u2019s',
    typeof repWgsl === 'string' && typeof frag === 'string'
    && line(repWgsl, 'let liveMask =').slice('let liveMask ='.length)
      === line(frag, 'float liveMask =').slice('float liveMask ='.length));
}
check('a switch rule with an unrepresentable condition builds no WGSL REP',
  M.buildRuleEvalWgsl([rule('bad', { type: 'switch', pinned: true }, 'bogus ???')], opts) === null);

// --- The WGSL velocity consumption (the fx block, unified) -----------------------

check('the fx block zeroes a pinned particle from the carrier part C',
  computeSrc.includes('if (fxC.w > 0.5) { vel = vec3f(0.0); }'));
check('the zeroing is the fx block first stage, before the scale stage',
  (() => { const zero = computeSrc.indexOf('if (fxC.w > 0.5) { vel = vec3f(0.0); }');
    return zero >= 0 && computeSrc.indexOf('vel *= fxA.r;') > zero; })());
check('plan B direct tail zeroing is gone (unified into the fx block)',
  !computeSrc.includes('livePinnedVel'));

// --- The WGSL position consumption ---------------------------------------------

check('POS_WGSL holds a pinned particle where it was loaded (flag bit 2, mask bit 15)',
  computeSrc.includes('if ((u32(u.particleRuleLiveFlags + 0.5) & 4u) != 0u) {')
  && computeSrc.includes('if ((liveMaskPin & 32768u) != 0u) {')
  && computeSrc.includes('posOut[idx] = vec4f(pos, age);'));
check('the step packs the pin into bit 2 of the live flag word (U1-7 appended the stick flag at bit 3 of the same word)',
  computeSrc.includes('posU[31] = ((f && f.liveRuleKillEnabled ? 1 : 0) | (f && f.liveRuleTrueKillEnabled ? 2 : 0) | (f && f.liveRulePinnedEnabled ? 4 : 0) | (stickOn ? 8 : 0));'));
check('the pass layer derives the pin flag from a live switch action',
  passesSrc.includes("liveRulePinnedEnabled: liveWgsl !== null")
  && passesSrc.includes("&& liveRulesHaveAction(config.gpgpuParticleRulesLive ?? '', 'switch') && !args.suppressGroupKill,"));

// --- The REP / fx pipeline layouts (FIX-RULESWITCH-PIN-RELEASE) ------------------
// The column-79 defect: both generated programs declare the
// sim buffers (bindings 1/2) unconditionally but only read
// them while a live rule condition references a sim
// variable. With an 'auto' pipeline layout the unread
// bindings drop out of the reflected layout, the step's
// bind groups (which always supply all six entries) fail
// validation, and the invalid command buffer silently
// discards the whole frame's compute — the WebGPU route
// froze at its initial state under a pin rule, and a
// release in the same list could not unfreeze it. Both
// pipelines must therefore be created against the explicit
// shared layout that declares all six bindings.

check('the live REP / fx pipelines are not created with an auto layout',
  !computeSrc.includes("createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } })"));
check('both live pipelines are created against the explicit shared layout',
  (computeSrc.match(/bindGroupLayouts: \[liveRepBindGroupLayout\(device\)\]/g) || []).length === 2);
check('the explicit live layout declares all six bindings the step binds',
  (() => { const seg = computeSrc.slice(computeSrc.indexOf('function liveRepBindGroupLayout'), computeSrc.indexOf('function ensureLiveRepState'));
    return seg.includes("{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } }")
      && seg.includes("{ binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } }")
      && seg.includes("{ binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } }")
      && seg.includes("{ binding: 3, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } }")
      && seg.includes("{ binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } }")
      && seg.includes("{ binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }"); })());

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

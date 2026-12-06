// VEL-EFFECTS-WGSL dedicated tests: the velocity-effects
// pass on the WebGPU route — the WGSL fx program twins the
// WebGL velocity-effects fragments (same classification,
// same effects composition, the three parts in one array
// the step publishes into the carrier texture), and
// VEL_WGSL applies the carrier in the twin's fixed order
// (pin -> scale -> cap -> align -> rand). The pin's
// velocity carrier is unified here: plan B's direct tail
// zeroing was removed (the definition owner's condition).
// The CPU twin is evaluateLiveRuleStep's effects; the GLSL
// builder is the cross-check for the composed constants.
// Run: node scripts/layer1-rule-vel-effects-wgsl.test.mjs
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.vel-effects-wgsl-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const section = (name) => console.log(`\n== ${name}`);
await build({
  stdin: {
    contents: `
      export {
        validateLiveParticleRule, classifyLiveRules, evaluateLiveRuleStep,
        buildRuleVelEffectsFragment, buildRuleVelEffectsWgsl,
        ruleRandStream, LIVE_RULE_CONSUMED_ACTIONS_FX,
      } from './lib/gpgpuParticleRulesLive.ts';
      export { buildRuleVelEffectsWgslSource } from './lib/gpgpuRuleVelEffects.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
const { unlinkSync } = await import('node:fs');
try { unlinkSync(BUNDLE); } catch { /* already gone */ }

const opts = { names: ['a', 'b', 'c', 'd'], names2: [] };
const rule = (id, action, condition = '') => M.validateLiveParticleRule(
  { id, target: { type: 'all' }, condition, action });
const fxWgsl = (rules) => M.buildRuleVelEffectsWgsl(rules, opts);
const computeSrc = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
const passesSrc = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
const numbers = (text) => (text.match(/-?\d+\.?\d*(?:e[+-]?\d+)?/gi) ?? []).map(Number).sort((x, y) => x - y);

section('the builder stands and falls with the fx rules');
{
  check('no rules builds no program', fxWgsl([]) === null);
  check('a non-fx live rule alone builds no program',
    fxWgsl([rule('k', { type: 'kill' })]) === null);
  check('an fx rule builds a program',
    typeof fxWgsl([rule('s', { type: 'vel-scale', factor: 2 })]) === 'string');
  check('an fx rule with an unrepresentable condition builds no program',
    fxWgsl([rule('bad', { type: 'vel-scale', factor: 2 }, 'hit == 1')]) === null);
  check('a switch rule (an fx action) builds a program',
    typeof fxWgsl([rule('p', { type: 'switch', pinned: true })]) === 'string');
}

section('the composition lines twin the GLSL builder and the CPU twin');
{
  const cases = [
    ['vel-scale', { type: 'vel-scale', factor: 2.5 }],
    ['vel-cap', { type: 'vel-cap', max: 40 }],
    ['vel-align', { type: 'vel-align', direction: [1, 2, 3], amount: 0.5 }],
    ['pose', { type: 'pose', size: 1.5, align: true }],
    ['rand', { type: 'rand', amount: 0.25 }],
    ['switch', { type: 'switch', pinned: true }],
  ];
  const fxLine = /fx(Scale|Cap|Align|Pose|Rand|Stream|Pinned)/;
  const numSet = (lines) => [...new Set(lines.flatMap((l) => numbers(l)))].sort((x, y) => x - y);
  for (const [name, action] of cases) {
    const w = fxWgsl([rule('r1', action)]);
    const g = [0, 1, 2].map((p) => M.buildRuleVelEffectsFragment([rule('r1', action)], { ...opts, part: p })).join('\n');
    const wNums = numSet(w.split('\n').filter((l) => l.includes('select(') && fxLine.test(l) && !l.includes('var fx')));
    const gNums = numSet(g.split('\n').filter((l) => l.includes('= (matched') && fxLine.test(l)));
    check(`${name}: the WGSL composition lines exist`, wNums.length > 0);
    check(`${name}: the WGSL and GLSL builders compose the same constants`,
      JSON.stringify(wNums) === JSON.stringify(gNums),
      `wgsl ${JSON.stringify(wNums)} vs glsl ${JSON.stringify(gNums)}`);
  }
  // The twin's composed values for a matched single rule.
  const eff = M.evaluateLiveRuleStep(
    M.classifyLiveRules([rule('s', { type: 'vel-scale', factor: 2.5 })], {}),
    { slots: [0, 0, 0, 0], vars: {} }).effects;
  check('the twin composes vel-scale multiplicatively from 1', eff.velScale === 2.5, String(eff.velScale));
  const w = fxWgsl([rule('s', { type: 'vel-scale', factor: 2.5 })]);
  check('the WGSL program initialises the scale at 1 and multiplies on a match',
    w.includes('var fxScale = 1.0;') && w.includes('fxScale *= select(1.0,'));
}

section('the rand stream split matches the shared derivation');
{
  const stream = M.ruleRandStream('r1') >>> 0;
  const w = fxWgsl([rule('r1', { type: 'rand', amount: 0.25 })]);
  const streamNums = numbers(w.split('\n').filter((l) => l.includes('fxStream')).join('\n'));
  check('the hi/lo lines carry the split of ruleRandStream',
    streamNums.includes(Math.floor(stream / 65536)) && streamNums.includes(stream % 65536),
    `stream ${stream}, lines ${JSON.stringify(streamNums)}`);
}

section('the program shape: carry-in and the three parts');
{
  const w = fxWgsl([rule('p', { type: 'switch', pinned: true })]);
  check('the pin latch is carried in from the REP output bit 15',
    w.includes('var fxPinned = select(0.0, 1.0, (u32(prev.r + 0.5) & 32768u) != 0u);'));
  check('part A is written at [idx]', w.includes('fxOut[idx] = vec4f(fxScale, fxCap, fxAlignAmt, fxPoseSize);'));
  check('part B is written at [idx + N]', w.includes('fxOut[idx + fxN] = vec4f(fxAlignDir, fxPoseAlign);'));
  check('part C is written at [idx + 2N]', w.includes('fxOut[idx + fxN * 2u] = vec4f(fxRandAmt, fxStreamHi, fxStreamLo, fxPinned);'));
  check('the program reads the REP output at binding 4',
    w.includes('@group(0) @binding(4) var<storage, read> repPrev : array<vec4f>;'));
}

section('the velocity pass applies the carrier in the fixed order');
{
  const gate = computeSrc.indexOf('if (u.ruleVelFxEnabled > 0.5) {');
  check('the fx block is gated by the uniform flag', gate >= 0);
  const order = [
    'if (fxC.w > 0.5) { vel = vec3f(0.0); }',
    'vel *= fxA.r;',
    'if (fxA.g < 1.0e29 && fxSpd > fxA.g && fxSpd > 0.0) {',
    'if (fxA.b > 0.0 && fxSpd > 0.0) {',
    'if (fxC.r > 0.0 && fxSpd > 0.0) {',
  ].map((s) => computeSrc.indexOf(s));
  check('pin -> scale -> cap -> align -> rand, in that order',
    order.every((v) => v > gate) && order.every((v, i) => i === 0 || v > order[i - 1]),
    JSON.stringify(order));
  check('the carrier is read in thirds',
    computeSrc.includes('let fxA = textureLoad(fxTex, fxCell, 0);')
    && computeSrc.includes('let fxB = textureLoad(fxTex, fxCell + vec2i(0, i32(texSizeU)), 0);')
    && computeSrc.includes('let fxC = textureLoad(fxTex, fxCell + vec2i(0, i32(texSizeU) * 2), 0);'));
  check('the rand direction is the WGSL twin of the preamble hash',
    computeSrc.includes('fn kaloRuleRandDirectionWgsl(index: u32, stream: u32) -> vec3f {')
    && computeSrc.includes('let fxStream = u32(fxC.g + 0.5) * 65536u + u32(fxC.b + 0.5);'));
  check('plan B direct tail zeroing is gone',
    !computeSrc.includes('livePinnedVel'));
  check('the position pin hold is untouched by the unification',
    computeSrc.includes('if ((liveMaskPin & 32768u) != 0u) {'));
}

section('the step wiring and the resolution');
{
  check('the step ensures and publishes the fx state',
    computeSrc.includes('ensureLiveFxState(state, fxEval)')
    && computeSrc.includes('rowsPerImage: state.texSize * 3'));
  check('the pass layer wires the eval params and the flag together',
    passesSrc.includes('liveRuleFxEval: liveFxWgsl && liveWgsl')
    && passesSrc.includes('ruleVelFxEnabled: liveFxWgsl !== null && liveWgsl !== null,'));
  const cfg = (text) => ({
    gpgpuParticleRulesLive: text, gpgpuParticleRules: '', gpgpuRuleSets: '',
    gpgpuGroupsData: '', gpgpuAttrNames: ['a', 'b', 'c', 'd'], gpgpuAttrNames2: [],
    gpgpuPipelineGraph: '', gpgpuPipelineLists: '',
  });
  check('the resolution produces a source for an fx config',
    M.buildRuleVelEffectsWgslSource(cfg('[{"id":"s","target":{"type":"all"},"condition":"","action":{"type":"vel-scale","factor":2}}]')) !== null);
  check('the resolution is null without fx rules',
    M.buildRuleVelEffectsWgslSource(cfg('[{"id":"k","target":{"type":"all"},"condition":"","action":{"type":"kill"}}]')) === null);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

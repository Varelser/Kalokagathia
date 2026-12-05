// RULE-RANDOM-GPU dedicated tests: the rand action's GPU
// consumption — the aggregate carrier's third part (the
// amount and the deterministic stream split into 16-bit
// halves), the velocity preamble's uint mirror of the
// twin's integer hash, and the tail's rand step in the
// twin's fixed order (after align, speed preserved). The
// option gates stay pinned closed by default: neither the
// stock preamble nor the stock tail may contain the new
// pieces. Mirrors the RULE-RANDOM test's build pattern.
// Run: node scripts/layer1-rule-random-gpu.test.mjs
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.rule-random-gpu-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export {
        validateLiveParticleRule, buildRuleVelEffectsFragment, liveRulesHaveVelEffectsAction,
        ruleRandStream, LIVE_RULE_CONSUMED_ACTIONS_FX,
      } from './lib/gpgpuParticleRulesLive.ts';
      export { buildRuleVelEffectsFragments } from './lib/gpgpuRuleVelEffects.ts';
      export { buildVelocityPreamble } from './components/gpgpuShaderSimulationVelocityPreamble.ts';
      export { buildVelocityTail } from './components/gpgpuShaderSimulationVelocityMainTail.ts';
      export { buildDrawVert } from './components/gpgpuShaderPoints.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

const rule = (id, action, extra = {}) => M.validateLiveParticleRule({
  id, enabled: true, target: { type: 'all' }, condition: '', action, ...extra,
});
const opts = { names: [], names2: [], groupDefs: [] };
const randFrag = (rules, part) => M.buildRuleVelEffectsFragment(rules, { ...opts, part });

// -- part 2: the rand aggregate ------------------------------------------------
const one = randFrag([rule('r1', { type: 'rand', amount: 0.5 })], 2);
check('part 2 builds for a rand rule', typeof one === 'string');
check('part 2 writes (randAmount, streamHi, streamLo, pin latch)',
  one.includes('gl_FragColor = vec4(fxRandAmt, fxStreamHi, fxStreamLo, fxPinned);'));
check('a matched rand rule composes its amount',
  one.includes('fxRandAmt = (matched0 > 0.5) ? 0.5 : fxRandAmt;'));
{
  const two = randFrag([
    rule('r1', { type: 'rand', amount: 0.5 }),
    rule('r2', { type: 'rand', amount: 0.25 }),
  ], 2);
  const first = two.indexOf('fxRandAmt = (matched0 > 0.5) ? 0.5 : fxRandAmt;');
  const second = two.indexOf('fxRandAmt = (matched1 > 0.5) ? 0.25 : fxRandAmt;');
  check('rand is last-wins across two rules', first >= 0 && second > first);
}
{
  const stream = M.ruleRandStream('r1') >>> 0;
  const hi = Math.floor(stream / 65536);
  const lo = stream % 65536;
  const hiMatch = one.match(/fxStreamHi = \(matched0 > 0\.5\) \? ([0-9.]+) : fxStreamHi;/);
  const loMatch = one.match(/fxStreamLo = \(matched0 > 0\.5\) \? ([0-9.]+) : fxStreamLo;/);
  check('the stream high half matches ruleRandStream exactly',
    hiMatch !== null && parseFloat(hiMatch[1]) === hi, `hi=${hiMatch?.[1]} want ${hi}`);
  check('the stream low half matches and the halves recompose to the stream',
    loMatch !== null && parseFloat(loMatch[1]) === lo
    && hi * 65536 + lo === stream, `lo=${loMatch?.[1]} want ${lo}`);
}

// -- the pass stands on rand alone ----------------------------------------------
const randJson = JSON.stringify([{ id: 'x', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'rand', amount: 0.5 } }]);
check('a rand-only rule list stands the pass (the fragment trio builds)',
  (() => { const f = M.buildRuleVelEffectsFragments({ gpgpuParticleRulesLive: randJson }); return !!f && typeof f.fragmentC === 'string'; })());
check('no fx rule = part 2 does not build',
  randFrag([rule('k', { type: 'kill' })], 2) === null);
check('rand is an fx-consumed action',
  M.LIVE_RULE_CONSUMED_ACTIONS_FX.includes('rand')
  && M.liveRulesHaveVelEffectsAction(randJson) === true);

// -- the velocity preamble's uint mirror -----------------------------------------
const fxPreamble = M.buildVelocityPreamble({ ruleVelEffects: true });
check('the fx preamble declares the uint mirror of the twin hash',
  fxPreamble.includes('float kaloRuleRandHash(uint index, uint stream, uint component)')
  && fxPreamble.includes('vec3 kaloRuleRandDirection(uint index, uint stream)'));
check('the mirror keeps the twin hash constants',
  fxPreamble.includes('0x9E3779B1u') && fxPreamble.includes('0x85EBCA6Bu') && fxPreamble.includes('0xC2B2AE35u'));
check('the stock preamble has no rand mirror (byte-identical discipline)',
  !M.buildVelocityPreamble().includes('kaloRuleRandHash'));

// -- the velocity tail -------------------------------------------------------------
const fxTail = M.buildVelocityTail({ ruleVelEffects: true });
check('the fx tail reads part C from the carrier top third',
  fxTail.includes('vec4 fxC = texture2D(uRuleVelFxTex, vec2(globalUv.x, (globalUv.y + 2.0) / 3.0));'));
check('the tail recomposes the stream from the halves and reconstructs the index',
  fxTail.includes('uint fxStream = uint(fxC.g) * 65536u + uint(fxC.b);')
  && fxTail.includes('uint fxIndex = uint(fxCell.y * uTexSizeF + fxCell.x);'));
check('rand applies after align in the tail',
  fxTail.indexOf('kaloRuleRandDirection') > fxTail.indexOf('vec3 fxDir = fxB.xyz;'));
check('the stock tail has no rand step',
  !M.buildVelocityTail().includes('kaloRuleRandDirection'));

// -- the draw side -------------------------------------------------------------------
const poseVert = M.buildDrawVert({ rulePose: true });
check('the points pose reads moved to thirds',
  poseVert.includes('vec4 poseA = texture2D(uRuleVelFxTex, vec2(particleUv.x, particleUv.y / 3.0));')
  && poseVert.includes('vec4 poseB = texture2D(uRuleVelFxTex, vec2(particleUv.x, (particleUv.y + 1.0) / 3.0));')
  && !poseVert.includes('particleUv.y * 0.5'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

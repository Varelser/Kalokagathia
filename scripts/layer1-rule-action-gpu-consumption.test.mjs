// Action vocabulary expansion, GPU consumption stage:
// the velocity-effects fragment builder (both output parts,
// twin-identical composition), and the velocity shader
// pieces (preamble declarations + the tail block in the
// twin's order, spliced before target speed). The option
// gates are pinned closed by default: neither the stock
// preamble nor the stock tail may contain the new pieces
// (every existing shader string stays byte-identical until
// a material variant selects the option — the texture-unit
// budget decision recorded in the preamble).
// Run: node scripts/layer1-rule-action-gpu-consumption.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'rule-action-gpu-')), 'bundle.mjs');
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
      } from './lib/gpgpuParticleRulesLive.ts';
      export { buildRuleVelEffectsFragments, ruleVelEffectsActive } from './lib/gpgpuRuleVelEffects.ts';
      export { buildVelocityPreamble } from './components/gpgpuShaderSimulationVelocityPreamble.ts';
      export { buildVelocityTail } from './components/gpgpuShaderSimulationVelocityMainTail.ts';
      export { buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity.ts';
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

// -- fragment builder ------------------------------------------------------------------
check('no fx rule = no pass (null fragment)',
  M.buildRuleVelEffectsFragment([rule('k', { type: 'kill' })], { ...opts, part: 0 }) === null);
const scaleFrag = M.buildRuleVelEffectsFragment([rule('s', { type: 'vel-scale', factor: 0.5 })], { ...opts, part: 0 });
check('a vel-scale rule builds part 0', typeof scaleFrag === 'string');
check('part 0 composes the scale multiplicatively', scaleFrag.includes('fxScale *='));
check('part 0 writes (scale, cap, alignAmount, poseSize)',
  scaleFrag.includes('gl_FragColor = vec4(fxScale, fxCap, fxAlignAmt, fxPoseSize);'));
check('the no-cap sentinel is 1e30', scaleFrag.includes('float fxCap = 1.0e30;'));
const poseFragB = M.buildRuleVelEffectsFragment(
  [rule('p', { type: 'pose', size: 2, align: true })], { ...opts, part: 1 },
);
check('part 1 writes (alignDir, poseAlign)', poseFragB.includes('gl_FragColor = vec4(fxAlignDir, fxPoseAlign);'));
check('pose is last-wins in the fragment', poseFragB.includes('fxPoseSize = (matched0 > 0.5)'));
const alignFrag = M.buildRuleVelEffectsFragment(
  [rule('a', { type: 'vel-align', direction: [1, 0, 0], amount: 0.25 })], { ...opts, part: 0 },
);
check('vel-align writes dir and amount on match',
  alignFrag.includes('fxAlignDir = (matched0 > 0.5)') && alignFrag.includes('fxAlignAmt = (matched0 > 0.5)'));
const condFrag = M.buildRuleVelEffectsFragment(
  [rule('c', { type: 'vel-cap', max: 5 }, { condition: 'age > 0.5' })], { ...opts, part: 0 },
);
check('a conditional fx rule carries its condition', condFrag !== null && condFrag.includes('cond0'));
check('liveRulesHaveVelEffectsAction detects fx actions',
  M.liveRulesHaveVelEffectsAction(JSON.stringify([{ id: 'x', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-cap', max: 1 } }])) === true
  && M.liveRulesHaveVelEffectsAction(JSON.stringify([{ id: 'x', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'kill' } }])) === false);

// -- velocity preamble ---------------------------------------------------------------------
// (Enablement form: the two logical parts ride ONE carrier
// texture — ETC-SAMPLER R1 — so the preamble declares a
// single sampler; the deliverable's two-sampler pins were
// rewritten at integration and these checks follow.)
const stockPreamble = M.buildVelocityPreamble();
check('the stock preamble has no fx sampler (byte-identical discipline)',
  !stockPreamble.includes('uRuleVelFxTex'));
const fxPreamble = M.buildVelocityPreamble({ ruleVelEffects: true });
check('the fx preamble declares the one carrier sampler and the enable',
  fxPreamble.includes('uniform sampler2D uRuleVelFxTex;')
  && !fxPreamble.includes('uRuleVelFxTexA') && !fxPreamble.includes('uRuleVelFxTexB')
  && fxPreamble.includes('uniform bool  uRuleVelFxEnabled;'));

// -- velocity tail ---------------------------------------------------------------------------
const stockTail = M.buildVelocityTail();
check('the stock tail has no fx block', !stockTail.includes('uRuleVelFxEnabled'));
const fxTail = M.buildVelocityTail({ ruleVelEffects: true });
check('the fx tail applies scale then cap then align',
  fxTail.includes('vel *= fxA.r;') && fxTail.includes('fxA.g < 1.0e29') && fxTail.includes('fxA.b > 0.0'));
check('the fx tail reads the parts from the one carrier in thirds',
  fxTail.includes('texture2D(uRuleVelFxTex, vec2(globalUv.x, globalUv.y / 3.0))')
  && fxTail.includes('texture2D(uRuleVelFxTex, vec2(globalUv.x, (globalUv.y + 1.0) / 3.0))')
  && !fxTail.includes('uRuleVelFxTexA'));
const fxTailIdx = fxTail.indexOf('uRuleVelFxEnabled');
const outIdx = fxTail.indexOf('gl_FragColor = vec4(vel, phaseState);');
check('the fx block sits before the output write', fxTailIdx > 0 && fxTailIdx < outIdx);
const bothTail = M.buildVelocityTail({ ruleVelEffects: true, targetSpeed: true });
const tsIdx = bothTail.indexOf('tsTarget');
check('with target speed on, the fx block precedes it',
  bothTail.indexOf('uRuleVelFxEnabled') > 0 && bothTail.indexOf('uRuleVelFxEnabled') < tsIdx);

// -- sampler census (ETC-SAMPLER, enablement) ------------------------------------------------
// The velocity fragment's sampler declarations live in the
// preamble; the floor is 16. The fx variant spends one
// carrier sampler and gives two back (spawn order, shared
// with the live variant that always stands alongside, and
// the slope unit — R2 stage 2), so every combination it
// stands in measures 16; flow + live + fx measures 17
// before the R4 downgrade, which is exactly the combination
// the resolution drops (lib/gpgpuRuleVelEffects.ts).
const countSamplers = (src) => (src.match(/uniform sampler[23]D /g) ?? []).length;
check('census: stock measures 16 (15 sampler2D + the mesh SDF sampler3D)',
  countSamplers(M.buildVelocityPreamble()) === 16,
  `got ${countSamplers(M.buildVelocityPreamble())}`);
check('census: live + fx measures 16',
  countSamplers(M.buildVelocityPreamble({ particleRulesLive: true, ruleVelEffects: true })) === 16);
check('census: merged + fx measures 16',
  countSamplers(M.buildVelocityPreamble({ particleRulesLive: true, mergedSupply: true, ruleVelEffects: true })) === 16);
check('census: fx alone measures 15 (both give-backs, one spend — unreachable in practice: an fx rule is a live rule, so the live variant always stands alongside)',
  countSamplers(M.buildVelocityPreamble({ ruleVelEffects: true })) === 15);
check('census: flow + live + fx measures 17 (the R4-dropped combination)',
  countSamplers(M.buildVelocityPreamble({ particleRulesLive: true, ruleVelEffects: true, flowForce: true })) === 17);
check('census: the full fx fragment adds no sampler beyond the preamble',
  countSamplers(M.buildVelocityFragment('', undefined, { particleRulesLive: true, ruleVelEffects: true }))
    === countSamplers(M.buildVelocityPreamble({ particleRulesLive: true, ruleVelEffects: true })));
check('the fx variant returns the slope sampler (R2 stage 2)',
  !M.buildVelocityPreamble({ ruleVelEffects: true }).includes('uniform sampler2D uSlopeTex;')
  && M.buildVelocityPreamble().includes('uniform sampler2D uSlopeTex;'));
check('the fx fragment slope chunk derives from the collider bake',
  M.buildVelocityFragment('', undefined, { ruleVelEffects: true }).includes('texture2D(uTerrainColliderTex, slopeUv).ba')
  && !M.buildVelocityFragment('', undefined, {}).includes('texture2D(uTerrainColliderTex, slopeUv).ba'));

// -- resolution (lib/gpgpuRuleVelEffects.ts) ---------------------------------------------------
const fxJson = JSON.stringify([{ id: 'x', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-cap', max: 1 } }]);
check('resolution: the fx variant stands for an fx rule list',
  M.ruleVelEffectsActive({ gpgpuParticleRulesLive: fxJson }) === true);
check('resolution: no fx rule = no variant',
  M.ruleVelEffectsActive({ gpgpuParticleRulesLive: '' }) === false);
check('resolution: the fragment pair builds together',
  (() => { const f = M.buildRuleVelEffectsFragments({ gpgpuParticleRulesLive: fxJson }); return !!f && typeof f.fragmentA === 'string' && typeof f.fragmentB === 'string'; })());

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

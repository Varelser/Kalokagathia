// Layer-1 test: rule pose draw-side consumption (RULE-POSE)
// — the points draw reads the velocity-effects carrier's
// pose components (poseSize / poseAlign + alignDir) behind
// a new variant axis: stock strings stay byte-identical,
// the pose compute layers after the live display override,
// the align override replaces whichever sprite-rotation
// block the fragment carries, and the draw-side sampler
// census grows by exactly one vertex sampler (none in the
// fragment). The variant predicate is the fx resolution
// itself (lib/gpgpuRuleVelEffects.ts), and the supply
// wiring is pinned at the source level.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'rule-pose-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.rule-pose-entry.ts'), `
export { buildDrawVert, buildDrawFrag } from '${ROOT}/components/gpgpuShaderPoints';
export { ruleVelEffectsActive } from '${ROOT}/lib/gpgpuRuleVelEffects';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.rule-pose-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const samplers = (s) => (s.match(/uniform sampler2D/g) || []).length;

// ── Variant shape ──────────────────────────────────────
const stockVert = M.buildDrawVert();
const stockFrag = M.buildDrawFrag();
ok(!stockVert.includes('uRuleVelFxTex') && !stockVert.includes('vPoseAngle') && !stockFrag.includes('vPoseAlign'),
  'the stock draw strings carry no pose splice');
const poseVert = M.buildDrawVert({ rulePose: true });
const poseFrag = M.buildDrawFrag({ rulePose: true });
ok(poseVert.includes('uniform sampler2D uRuleVelFxTex;') && poseVert.includes('uniform bool      uRulePoseEnabled;'),
  'the pose vertex declares the carrier + enable');
ok(poseVert.includes('vec4 poseA = texture2D(uRuleVelFxTex, vec2(particleUv.x, particleUv.y / 3.0));')
  && poseVert.includes('vec4 poseB = texture2D(uRuleVelFxTex, vec2(particleUv.x, (particleUv.y + 1.0) / 3.0));'),
  'the pose vertex reads the carrier lower two thirds (the velocity tail read form; thirds since RULE-RANDOM-GPU)');
ok(poseVert.includes('if (poseA.w >= 0.0) sizeMul *= poseA.w;'), 'a non-negative poseSize multiplies the point size (the -1 sentinel keeps the stock size)');
ok(poseVert.includes('vPoseAngle = atan(poseDirScreen.x, poseDirScreen.y);'), 'the align angle resolves in the vertex from the view-projected direction');
ok(poseFrag.includes('if (vPoseAlign > 0.5) spriteRotAngle = vPoseAngle;'), 'the fragment override replaces the sprite rotation while the pose aligns');
{
  const both = M.buildDrawVert({ ruleDisplay: true, rulePose: true });
  ok(both.indexOf('float liveDisplay') >= 0 && both.indexOf('if (poseA.w >= 0.0)') > both.indexOf('float liveDisplay'),
    'the pose compute layers after the live display override');
}
{
  const spinPose = M.buildDrawFrag({ spinChannel: true, rulePose: true });
  ok(spinPose.includes('float spriteRotAngle = vSpinAngle;') && spinPose.indexOf('vPoseAngle;') > spinPose.indexOf('vSpinAngle;'),
    'with the spin channel the pose override follows the spin block');
}

// ── Sampler census (draw side) ─────────────────────────
{
  const allOn = { vellumCrack: true, clusterColor: true, shadowMap: true, shadowTunnel: true, ruleDisplay: true, lightUnits: true, spinChannel: true, spriteFrameChannel: true };
  const base = samplers(M.buildDrawVert(allOn));
  const withPose = samplers(M.buildDrawVert({ ...allOn, rulePose: true }));
  ok(withPose === base + 1, `the pose variant spends exactly one vertex sampler (fullest vertex ${base} -> ${withPose})`);
  ok(samplers(M.buildDrawFrag({ rulePose: true })) === samplers(stockFrag), 'the pose variant spends no fragment sampler');
}

// ── Predicate = the fx resolution ──────────────────────
const poseJson = JSON.stringify([{ id: 'p', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'pose', size: 2, align: true } }]);
const velJson = JSON.stringify([{ id: 'v', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'vel-cap', max: 1 } }]);
const displayJson = JSON.stringify([{ id: 'd', enabled: true, target: { type: 'all' }, condition: '', action: { type: 'display', size: 1 } }]);
ok(M.ruleVelEffectsActive({ gpgpuParticleRulesLive: poseJson }) === true, 'a pose rule stands the fx resolution (and with it the pose variant)');
ok(M.ruleVelEffectsActive({ gpgpuParticleRulesLive: velJson }) === true, 'a vel-* rule also stands it (pose values stay sentinel per particle)');
ok(M.ruleVelEffectsActive({ gpgpuParticleRulesLive: displayJson }) === false, 'a display-only list does not stand it');
ok(M.ruleVelEffectsActive({ gpgpuParticleRulesLive: '' }) === false, 'no rules = no variant');

// ── Supply wiring (source pins) ────────────────────────
{
  const assets = readFileSync(join(ROOT, 'components', 'useGpgpuDrawAssets.ts'), 'utf8');
  ok(assets.includes('export function rulePoseVariantOn(config: ParticleConfig): boolean {\n  return ruleVelEffectsActive(config);\n}'),
    'the draw assets resolve the pose variant through the fx resolution');
  ok(assets.includes('uRuleVelFxTex:           { value: null },') && assets.includes('uRulePoseEnabled:        { value: false },'),
    'the points uniforms carry the carrier + enable entries');
  ok((assets.match(/rulePose: rulePoseVariantOn\(drawConfig\)/g) || []).length === 5
    && (assets.match(/rulePose,/g) || []).length >= 3,
    'both material factories and the variant effect carry the axis');
  const updates = readFileSync(join(ROOT, 'components', 'gpgpuVisualUpdates.ts'), 'utf8');
  ok(updates.includes('ruleVelFxTexture?: THREE.Texture | null;')
    && updates.includes('drawMat.uniforms.uRulePoseEnabled.value = !!args.ruleVelFxTexture;'),
    'the per-frame supply binds the carrier behind the guarded uniforms');
  const scene = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
  ok(scene.includes('ruleVelFxTexture: ruleVelFxTexture ?? (routing.useWebGPU && webgpuStateRef.current\n        ? getWebGPUFxBridgeTexture(webgpuStateRef.current)\n        : null),'), 'the scene passes the frame carrier into the draw supply');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');

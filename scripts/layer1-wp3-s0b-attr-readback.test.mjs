#!/usr/bin/env node
// layer1-wp3-s0b-attr-readback.test.mjs — Layer 1 WP3 S0b:
// the diagnostic attribute readback port.
//
// Background: the layer-1 confirm gate's items 2 (WP2 attr
// mappings / set-attr) and 10 (WP3 #9, dynamic attribute
// expressions) both came back "cannot judge" because neither
// the capture frame provider nor the ?diag=1 hook could read
// an attribute texture: the attribute stage passes
// (GpgpuAttrDynPass / GpgpuAttrFeedbackPass) kept their output
// render targets private, and DiagnosticFrameContext carried
// no attribute fields at all. S0b closes exactly that gap,
// diag-side only:
//
// (a) both pass classes expose a read-only outputTarget
//     accessor (feedback: null before the first evaluation);
// (b) DiagnosticFrameContext carries the bake arrays, one
//     target per stage, and attrFinalStage;
// (c) the scene publishes them at the existing diag publish
//     point, with attrFinalStage repeating the consumers' own
//     precedence (ruleWrite > mapping > chain > dyn >
//     feedback > bake), and the bake arrays read from the
//     DataTextures' image data;
// (d) the hook gains captureAttributesInfo /
//     captureAttributesRaw inside the same ?diag=1 hook
//     object, reading GPU stages via readRenderTargetPixels
//     and bakes via the published arrays;
// (e) invariance: the consumer hand-off is byte-unchanged
//     (drawAttrTex / consumerAttrTex definitions), the hook
//     stays gated on ?diag=1, and no product key is added
//     (nothing under lib/appStateDefault* changes shape here —
//     pinned by the absence of 'captureAttributes' outside
//     the diag files).
//
// Run: node scripts/layer1-wp3-s0b-attr-readback.test.mjs

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const scene = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
const aov = readFileSync(join(ROOT, 'components', 'gpgpuDiagnosticAov.ts'), 'utf8');
const dynPass = readFileSync(join(ROOT, 'components', 'gpgpuAttrDynPass.ts'), 'utf8');
const fbPass = readFileSync(join(ROOT, 'components', 'gpgpuAttrFeedbackPass.ts'), 'utf8');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const count = (src, needle) => src.split(needle).length - 1;
const idx = (src, needle) => src.indexOf(needle);

// (a) pass accessors
check('dyn pass exposes outputTarget', dynPass.includes('get outputTarget(): THREE.WebGLRenderTarget {'));
check('dyn outputTarget returns its rt', dynPass.includes('return this.rt;'));
check('feedback pass exposes outputTarget', fbPass.includes('get outputTarget(): THREE.WebGLRenderTarget | null {'));
check('feedback outputTarget is null before first run', fbPass.includes('return this.hasState ? this.rts[this.readIdx] : null;'));

// (b) frame context fields
for (const field of [
  'attrBakeData: Float32Array | null;',
  'attrExtBakeData: Float32Array | null;',
  'attrDynTarget: THREE.WebGLRenderTarget | null;',
  'attrFeedbackTarget: THREE.WebGLRenderTarget | null;',
  'attrChainTarget: THREE.WebGLRenderTarget | null;',
  'attrMappingTarget: THREE.WebGLRenderTarget | null;',
  'attrRuleWriteTarget: THREE.WebGLRenderTarget | null;',
  "attrFinalStage: 'ruleWrite' | 'mapping' | 'chain' | 'dyn' | 'feedback' | 'bake';",
]) {
  check(`frame context carries ${field}`, aov.includes(field));
}

// (c) publish point
check('publish reads bake DataTexture array', scene.includes('attrTexRef.current.image.data as Float32Array'));
check('publish reads ext bake DataTexture array', scene.includes('attrTex2Ref.current.image.data as Float32Array'));
check('publish resolves dyn target from the dyn pass', scene.includes('attrDynPassRef.current.outputTarget'));
check('publish resolves feedback target from the feedback pass', scene.includes('attrFeedbackPassRef.current.outputTarget'));
check('publish resolves chain target from the chain pass', scene.includes('attrChainPassRef.current.outputTarget'));
check('publish resolves mapping target from the mapping pass', scene.includes('attrMappingPassRef.current.outputTarget'));
check('publish resolves rule-write target from its pass', scene.includes('ruleAttrWritePassRef.current.outputTarget'));
const finalStageIdx = idx(scene, 'attrFinalStage:');
const rwIdx = idx(scene, "? 'ruleWrite'");
const mapIdx = idx(scene, ": attrMappingTexture ? 'mapping'");
const chainIdx = idx(scene, ": attrChainTexture ? 'chain'");
check('attrFinalStage precedence order ruleWrite > mapping > chain',
  finalStageIdx >= 0 && rwIdx > finalStageIdx && mapIdx > rwIdx && chainIdx > mapIdx);

// (d) hook methods
check('hook has captureAttributesInfo', count(scene, 'captureAttributesInfo: () => {') === 1);
check('hook has captureAttributesRaw', count(scene, 'captureAttributesRaw: (stage?: string) => {') === 1);
check('raw defaults to final stage', scene.includes("const resolved = wanted === 'final' ? ctx.attrFinalStage : wanted;"));
check('raw reads GPU stages via readRenderTargetPixels', scene.includes('gl.readRenderTargetPixels(target, 0, 0, ctx.texSize, ctx.texSize, diagAttrBufRef.current);'));
check('raw reports a missing stage instead of fabricating values', scene.includes("return { error: 'no-attr-stage', stage: resolved };"));
check('info reports finalStage', scene.includes('finalStage: ctx.attrFinalStage,'));
check('attr readback buffer is a dedicated diag ref', scene.includes('const diagAttrBufRef = useRef<Float32Array | null>(null);'));

// (e) invariance
check('consumer draw hand-off unchanged', scene.includes('const drawAttrBase = simZoneOnlyFeedback ? attrTexRef.current : (attrFinalTexture ?? attrTexRef.current);') && scene.includes('const drawAttrTex = ruleAttrWriteTextureRef.current ?? drawAttrBase;'));
// Pin follow-up (BATCH3-U8 blender-sim-zone landing, 2026-12-10):
// drawAttrTex now goes through drawAttrBase (sim-zone-only feedback
// keeps the initial bake texture); the hand-off value is unchanged.
check('consumer sim hand-off unchanged', scene.includes('const consumerAttrTex = ruleAttrWriteTextureRef.current ?? simAttrTex;'));
check('hook still gated on ?diag=1', scene.includes("new URLSearchParams(window.location.search).get('diag') !== '1') return;"));
check('readback lives only in scene + diagnostic + pass files',
  !readFileSync(join(ROOT, 'lib', 'gpgpuAttributes.ts'), 'utf8').includes('captureAttributes'));

if (failures > 0) {
  console.error(`layer1-wp3-s0b-attr-readback: ${failures}/${checks} checks FAILED`);
  process.exit(1);
}
console.log(`layer1-wp3-s0b-attr-readback: ALL ${checks} checks PASS`);

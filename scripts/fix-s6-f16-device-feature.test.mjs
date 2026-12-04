/**
 * FIX-S6-F16 — shader-f16 の種別誤認の修正を検証する。
 * WebGPU 仕様では shader-f16 は device feature (adapter.features) であり、
 * requestDevice の requiredFeatures と WGSL の enable f16; の両方が要る。
 * 旧実装は wgsl-language-feature として登録し、has() が wgslLanguageFeatures
 * だけを見て、計画が requiredFeatures に一切入れなかった。
 * あわせて、カタログ未登録の device feature が計画から落ちる同根の欠けも見る。
 */
import { build } from 'esbuild';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const ENTRY = join(ROOT, 'scripts/.fix-s6-f16-entry.ts');
const BUNDLE = join(ROOT, 'scripts/.fix-s6-f16-bundle.mjs');

let passed = 0, failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name} ${detail}`); }
}
function eq(name, got, want) {
  check(name, Object.is(got, want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

writeFileSync(ENTRY, `
import { createCapabilityRegistry } from ${JSON.stringify(join(ROOT, 'lib/capabilityRegistry.ts'))};
export { createCapabilityRegistry };
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const { createCapabilityRegistry } = await import(BUNDLE);
rmSync(ENTRY, { force: true }); rmSync(BUNDLE, { force: true });

// A: device feature として features 側に現れるアダプタ
const regA = createCapabilityRegistry({
  features: ['shader-f16'],
  wgslLanguageFeatures: [],
  limits: { maxBufferSize: 100 },
});
eq('A: has(shader-f16) via features', regA.has('shader-f16'), true);
eq('A: resolve kind is device-feature', regA.resolve({ id: 'shader-f16' }).kind, 'device-feature');
eq('A: resolve decision use', regA.resolve({ id: 'shader-f16' }).decision, 'use');
eq('A: precisionFor(color) f16', regA.precisionFor('color'), 'f16');
eq('A: precisionFor(position) stays f32', regA.precisionFor('position'), 'f32');
const planA = regA.planDeviceRequest([{ id: 'shader-f16', usage: 'color' }]);
check('A: plan requiredFeatures includes shader-f16', planA.requiredFeatures.includes('shader-f16'));
check('A: plan still emits enable f16;', planA.wgslEnableDirectives.includes('enable f16;'));
eq('A: plan missingRequired empty', planA.missingRequired.length, 0);

// B: wgslLanguageFeatures 側にだけある (旧実装が拾っていた形) -> 使えない
const regB = createCapabilityRegistry({
  features: [],
  wgslLanguageFeatures: ['shader-f16'],
  limits: {},
});
eq('B: has(shader-f16) false when only in wgslLanguageFeatures', regB.has('shader-f16'), false);
eq('B: precisionFor(color) f32', regB.precisionFor('color'), 'f32');
const resB = regB.resolve({ id: 'shader-f16' });
eq('B: resolve decision fallback', resB.decision, 'fallback');
eq('B: resolve fallback is f32-arithmetic', resB.fallback, 'f32-arithmetic');
const planB = regB.planDeviceRequest([{ id: 'shader-f16', required: true }]);
check('B: plan requiredFeatures excludes shader-f16', !planB.requiredFeatures.includes('shader-f16'));
eq('B: plan emits no enable directive', planB.wgslEnableDirectives.length, 0);
check('B: plan missingRequired includes shader-f16', planB.missingRequired.includes('shader-f16'));

// C: カタログ未登録の device feature が計画から落ちない (同根)
const regC = createCapabilityRegistry({
  features: ['some-future-capability'],
  wgslLanguageFeatures: [],
  limits: { maxBufferSize: 100 },
});
const planC = regC.planDeviceRequest([{ id: 'some-future-capability' }]);
check('C: unregistered usable feature enters requiredFeatures', planC.requiredFeatures.includes('some-future-capability'));
eq('C: unknown resolve kind', regC.resolve({ id: 'some-future-capability' }).kind, 'unknown');
// 制限値要求は requiredFeatures に入らない
const planC2 = regC.planDeviceRequest([{ id: 'maxBufferSize', minLimit: 1 }]);
eq('C: limit request stays out of requiredFeatures', planC2.requiredFeatures.length, 0);
check('C: limit resolution usable', planC2.resolutions[0].usable);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log('ALL PASS');

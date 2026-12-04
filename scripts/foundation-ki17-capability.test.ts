/**
 * ki17-capability テスト — `node capabilityRegistry.test.ts` で実行。
 * モック 3 種 (フル対応 / 部分対応 / 非対応) ＋ adapter なしで、
 * 解決結果と f32 厳守の不変条件を検証する。期待値は固定値。
 */
import {
  createCapabilityRegistry,
  F16_ELIGIBLE_USAGES,
  F32_STRICT_USAGES,
  type AdapterSnapshot,
} from '../lib/capabilityRegistry.ts';

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name} ${detail}`); }
}
function eq(name: string, got: unknown, want: unknown): void {
  check(name, Object.is(got, want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

// --- モック 3 種 -------------------------------------------------------------
// PIN RE-RECORDED 2026-12-02 (FIX-S6-F16): shader-f16 は WebGPU 仕様上
// device feature であり adapter.features 側に現れる。旧フィクスチャは
// wgslLanguageFeatures 側に置いて種別誤認を固定していたため付け替え。
const FULL: AdapterSnapshot = {
  features: ['subgroups', 'timestamp-query', 'float32-filterable', 'float32-blendable', 'indirect-first-instance', 'texture-compression-bc', 'depth32float-stencil8', 'shader-f16'],
  wgslLanguageFeatures: ['readonly_and_readwrite_storage_textures'],
  limits: { maxStorageBuffersPerShaderStage: 16, maxStorageBufferBindingSize: 2147483644, maxComputeInvocationsPerWorkgroup: 256 },
  info: { vendor: 'mock-full', isFallbackAdapter: false },
};
const PARTIAL: AdapterSnapshot = {
  features: ['timestamp-query', 'float32-filterable', 'shader-f16'], // subgroups なし、f16 はある (device feature)
  wgslLanguageFeatures: [],
  limits: { maxStorageBuffersPerShaderStage: 8, maxStorageBufferBindingSize: 134217728, maxComputeInvocationsPerWorkgroup: 256 },
  info: { vendor: 'mock-partial', isFallbackAdapter: false },
};
const NONE: AdapterSnapshot = {
  features: [],
  wgslLanguageFeatures: [],
  limits: { maxStorageBuffersPerShaderStage: 8, maxComputeInvocationsPerWorkgroup: 128 },
  info: { vendor: 'mock-none', isFallbackAdapter: true },
};

const regFull = createCapabilityRegistry(FULL);
const regPartial = createCapabilityRegistry(PARTIAL);
const regNone = createCapabilityRegistry(NONE);
const regNull = createCapabilityRegistry(null);

// --- 1. フル対応 -------------------------------------------------------------
eq('full: webgpuAvailable', regFull.webgpuAvailable, true);
eq('full: subgroups usable', regFull.resolve({ id: 'subgroups' }).decision, 'use');
eq('full: timestamp usable', regFull.resolve({ id: 'timestamp-query' }).decision, 'use');
eq('full: shader-f16 usable', regFull.resolve({ id: 'shader-f16' }).decision, 'use');
eq('full: subgroups fallback is null when usable', regFull.resolve({ id: 'subgroups' }).fallback, null);

// --- 2. 部分対応 -------------------------------------------------------------
const subPartial = regPartial.resolve({ id: 'subgroups' });
eq('partial: subgroups unavailable', subPartial.status, 'unavailable');
eq('partial: subgroups optional -> fallback', subPartial.decision, 'fallback');
eq('partial: subgroups fallback kind', subPartial.fallback, 'workgroup-shared-memory-reduction');
eq('partial: subgroups required -> fail', regPartial.resolve({ id: 'subgroups', required: true }).decision, 'fail');
eq('partial: timestamp still usable', regPartial.resolve({ id: 'timestamp-query' }).decision, 'use');

// --- 3. 非対応 / adapter なし -------------------------------------------------
eq('none: subgroups fallback', regNone.resolve({ id: 'subgroups' }).decision, 'fallback');
eq('none: shader-f16 fallback', regNone.resolve({ id: 'shader-f16' }).fallback, 'f32-arithmetic');
eq('null: webgpuAvailable false', regNull.webgpuAvailable, false);
eq('null: required subgroups -> fail', regNull.resolve({ id: 'subgroups', required: true }).decision, 'fail');
eq('null: timestamp fallback', regNull.resolve({ id: 'timestamp-query' }).fallback, 'cpu-timing-or-none');
eq('none: isFallbackAdapter', regNone.isFallbackAdapter, true);

// --- 4. 精度規律: f16 可の用途 -------------------------------------------------
for (const u of F16_ELIGIBLE_USAGES) {
  eq(`full: precision ${u} -> f16`, regFull.precisionFor(u), 'f16');
  eq(`partial(f16あり): precision ${u} -> f16`, regPartial.precisionFor(u), 'f16');
  eq(`none: precision ${u} -> f32`, regNone.precisionFor(u), 'f32');
  eq(`null: precision ${u} -> f32`, regNull.precisionFor(u), 'f32');
}

// --- 5. 精度規律: f32 厳守の不変条件 (全モック × 全厳守用途) -------------------
for (const [label, reg] of [['full', regFull], ['partial', regPartial], ['none', regNone], ['null', regNull]] as const) {
  for (const u of F32_STRICT_USAGES) {
    eq(`${label}: strict ${u} -> f32`, reg.precisionFor(u), 'f32');
    const r = reg.resolve({ id: 'shader-f16', usage: u });
    eq(`${label}: resolve(shader-f16, usage=${u}).precision -> f32`, r.precision, 'f32');
  }
  // 未知用途も安全側で f32
  eq(`${label}: unknown usage -> f32`, reg.precisionFor('some-future-usage'), 'f32');
}

// --- 6. 制限値 ----------------------------------------------------------------
eq('full: storage limit 10 を満たす', regFull.resolve({ id: 'maxStorageBuffersPerShaderStage', minLimit: 10 }).decision, 'use');
eq('full: limit value reported', regFull.resolve({ id: 'maxStorageBuffersPerShaderStage', minLimit: 10 }).limitValue, 16);
eq('partial: storage limit 10 不足 -> fallback', regPartial.resolve({ id: 'maxStorageBuffersPerShaderStage', minLimit: 10 }).decision, 'fallback');
eq('partial: storage limit 10 required -> fail', regPartial.resolve({ id: 'maxStorageBuffersPerShaderStage', minLimit: 10, required: true }).decision, 'fail');
eq('none: unknown limit -> unavailable', regNone.resolve({ id: 'maxBufferSize', minLimit: 1 }).status, 'unavailable');
eq('full: limit() accessor', regFull.limit('maxComputeInvocationsPerWorkgroup'), 256);

// --- 7. DeviceRequestPlan -------------------------------------------------------
const planFull = regFull.planDeviceRequest([
  { id: 'subgroups' },
  { id: 'shader-f16', usage: 'color' },
  { id: 'timestamp-query' },
]);
check('plan full: requiredFeatures に subgroups', planFull.requiredFeatures.includes('subgroups'));
check('plan full: requiredFeatures に timestamp-query', planFull.requiredFeatures.includes('timestamp-query'));
// PIN RE-RECORDED 2026-12-02 (FIX-S6-F16): 旧ピンは「WGSL 機能のため
// requiredFeatures に入らない」と種別誤認そのものを固定していた。
check('plan full: shader-f16 は requiredFeatures に入る (device feature のため)', planFull.requiredFeatures.includes('shader-f16'));
check('plan full: enable f16 指令が出る', planFull.wgslEnableDirectives.includes('enable f16;'));
eq('plan full: missingRequired なし', planFull.missingRequired.length, 0);

const planPartial = regPartial.planDeviceRequest([
  { id: 'subgroups', required: true },
  { id: 'shader-f16', usage: 'density' },
]);
check('plan partial: 非対応の subgroups は requiredFeatures に入らない', !planPartial.requiredFeatures.includes('subgroups'));
check('plan partial: missingRequired に subgroups', planPartial.missingRequired.includes('subgroups'));
check('plan partial: f16 は使えるので enable 指令は出る', planPartial.wgslEnableDirectives.includes('enable f16;'));

const planNone = regNone.planDeviceRequest([{ id: 'shader-f16', usage: 'sh' }]);
eq('plan none: requiredFeatures 空', planNone.requiredFeatures.length, 0);
eq('plan none: enable 指令なし', planNone.wgslEnableDirectives.length, 0);

// --- 8. 様子見枠 / 未知能力 ------------------------------------------------------
eq('watch: bindless は usable にしない', regFull.resolve({ id: 'bindless' }).status, 'watch');
eq('watch: bindless decision fallback', regFull.resolve({ id: 'bindless' }).decision, 'fallback');
const unknown = regFull.resolve({ id: 'some-future-capability' });
eq('unknown capability: unavailable (例外にしない)', unknown.status, 'unavailable');
eq('unknown capability: fallback', unknown.fallback, 'unsupported');

// --- 9. 入力不変 -------------------------------------------------------------------
const snap: AdapterSnapshot = { features: ['subgroups'], wgslLanguageFeatures: [], limits: { a: 1 } };
const before = JSON.stringify({ f: [...(snap.features as string[])], l: snap.limits });
createCapabilityRegistry(snap).resolveAll([{ id: 'subgroups' }, { id: 'a', minLimit: 2 }]);
eq('input snapshot not mutated', JSON.stringify({ f: [...(snap.features as string[])], l: snap.limits }), before);

// --- 10. resolveAll の一括 ---------------------------------------------------------
eq('resolveAll length', regFull.resolveAll([{ id: 'subgroups' }, { id: 'timestamp-query' }]).length, 2);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

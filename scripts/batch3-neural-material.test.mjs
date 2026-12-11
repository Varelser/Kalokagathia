/**
 * Batch 3 Unit 6 (Candidate 5: Neural Material Particles) — dedicated test suite.
 *
 * Verifies:
 *   1. Ki-17 capability registry extensions (neural-latent, neural-weight, neural-accum,
 *      two-axis precisionPolicyFor, device-feature vs wgslLanguageFeatures guard).
 *   2. Independent IEEE 754 binary16 codec accuracy and NaN/Inf/checksum/size rejection.
 *   3. Opt-in default config keys (gpgpuNeuralMaterialEnabled=false, gpgpuNeuralMaterials='').
 *   4. Built-in KB-scale presets (metal / powder / HDR emissive) & JSON roundtrip.
 *   5. End-to-end MLP inference accuracy: f32 reference vs f16-storage+f32-accum vs f16-compute+f32-accum.
 *   6. Cluster & gpgpuGroupsData materialId resolution.
 *   7. GPU buffer packing and WGSL chunk generation (native f16 vs u32 fallback).
 *
 * Run: node scripts/batch3-neural-material.test.mjs
 */
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'batch3-neural-mat-'));
const bundle = join(tmp, 'bundle.mjs');

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
function eq(name, got, want) {
  check(name, Object.is(got, want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

try {
  await build({
    stdin: {
      contents: `
        export * from './lib/capabilityRegistry.ts';
        export * from './lib/gpgpuNeuralMaterial.ts';
        export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
      `,
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: bundle,
    logLevel: 'silent',
  });
  const M = await import(pathToFileURL(bundle).href);

  // --- 1. Ki-17 capability registry & precision discipline ---
  check('F16_ELIGIBLE_USAGES includes neural-latent', M.F16_ELIGIBLE_USAGES.includes('neural-latent'));
  check('F16_ELIGIBLE_USAGES includes neural-weight', M.F16_ELIGIBLE_USAGES.includes('neural-weight'));
  check('F32_STRICT_USAGES includes neural-accum', M.F32_STRICT_USAGES.includes('neural-accum'));

  const regFull = M.createCapabilityRegistry({
    features: ['subgroups', 'shader-f16', 'timestamp-query'],
    wgslLanguageFeatures: [],
    limits: {},
  });
  const regPartial = M.createCapabilityRegistry({
    features: ['shader-f16'],
    wgslLanguageFeatures: [],
    limits: {},
  });
  const regNone = M.createCapabilityRegistry({
    features: [],
    wgslLanguageFeatures: [],
    limits: {},
  });
  const regNull = M.createCapabilityRegistry(null);
  const regWgslOnly = M.createCapabilityRegistry({
    features: [],
    wgslLanguageFeatures: ['shader-f16'],
    limits: {},
  });

  for (const u of ['neural-latent', 'neural-weight']) {
    eq(`full: precisionFor(${u}) -> f16`, regFull.precisionFor(u), 'f16');
    eq(`partial: precisionFor(${u}) -> f16`, regPartial.precisionFor(u), 'f16');
    eq(`none: precisionFor(${u}) -> f32`, regNone.precisionFor(u), 'f32');
    eq(`null: precisionFor(${u}) -> f32`, regNull.precisionFor(u), 'f32');
    eq(`wgslOnly(false-pos guard): precisionFor(${u}) -> f32`, regWgslOnly.precisionFor(u), 'f32');
  }

  for (const [label, reg] of [
    ['full', regFull],
    ['partial', regPartial],
    ['none', regNone],
    ['null', regNull],
    ['wgslOnly', regWgslOnly],
  ]) {
    eq(`${label}: strict neural-accum -> f32`, reg.precisionFor('neural-accum'), 'f32');
    eq(`${label}: unknown neural usage -> f32`, reg.precisionFor('neural-unknown-future'), 'f32');
  }

  const polFullLatent = regFull.precisionPolicyFor('neural-latent');
  eq('full policy neural-latent storage=f16', polFullLatent.storage, 'f16');
  eq('full policy neural-latent compute=f16', polFullLatent.compute, 'f16');
  eq('full policy neural-latent accumulate=f32', polFullLatent.accumulate, 'f32');
  eq('full policy neural-latent unpackInShader=false', polFullLatent.unpackInShader, false);

  const polNoneLatent = regNone.precisionPolicyFor('neural-latent');
  eq('none policy neural-latent storage=f16', polNoneLatent.storage, 'f16');
  eq('none policy neural-latent compute=f32', polNoneLatent.compute, 'f32');
  eq('none policy neural-latent accumulate=f32', polNoneLatent.accumulate, 'f32');
  eq('none policy neural-latent unpackInShader=true', polNoneLatent.unpackInShader, true);

  const polFullAccum = regFull.precisionPolicyFor('neural-accum');
  eq('full policy neural-accum storage=f32', polFullAccum.storage, 'f32');
  eq('full policy neural-accum compute=f32', polFullAccum.compute, 'f32');
  eq('full policy neural-accum unpackInShader=false', polFullAccum.unpackInShader, false);

  const planFull = M.planNeuralMaterialCapabilities(regFull);
  eq('planFull useNativeF16=true', planFull.useNativeF16, true);
  eq('planFull useSubgroups=true', planFull.useSubgroups, true);
  eq('planFull fallbackMode=native-f16', planFull.fallbackMode, 'native-f16');
  check('planFull requiredFeatures has shader-f16', planFull.devicePlan.requiredFeatures.includes('shader-f16'));
  check('planFull wgslEnableDirectives has enable f16;', planFull.devicePlan.wgslEnableDirectives.includes('enable f16;'));

  const planNone = M.planNeuralMaterialCapabilities(regNone);
  eq('planNone useNativeF16=false', planNone.useNativeF16, false);
  eq('planNone fallbackMode=f16-unpack-f32-arithmetic', planNone.fallbackMode, 'f16-unpack-f32-arithmetic');
  eq('planNone requiredFeatures empty', planNone.devicePlan.requiredFeatures.length, 0);
  eq('planNone wgslEnableDirectives empty', planNone.devicePlan.wgslEnableDirectives.length, 0);

  const planWgslOnly = M.planNeuralMaterialCapabilities(regWgslOnly);
  eq('planWgslOnly useNativeF16=false', planWgslOnly.useNativeF16, false);

  // --- 2. IEEE 754 binary16 codec & integrity checks ---
  eq('f16 encode 1.0 -> 0x3c00', M.encodeFloat16Bits(1.0), 0x3c00);
  eq('f16 encode -2.5 -> 0xc100', M.encodeFloat16Bits(-2.5), 0xc100);
  eq('f16 decode 0x3c00 -> 1.0', M.decodeFloat16Bits(0x3c00), 1.0);
  eq('f16 decode 0xc100 -> -2.5', M.decodeFloat16Bits(0xc100), -2.5);
  eq('f16 decode 0x0000 -> 0', M.decodeFloat16Bits(0x0000), 0);

  // Normalized range accuracy check (deterministic LCG sample)
  let seed = 1337;
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  let maxRelErr = 0;
  for (let i = 0; i < 10000; i++) {
    const exp = -14 + nextRand() * 28; // [2^-14, 2^14)
    const sign = nextRand() < 0.5 ? -1 : 1;
    const v = sign * Math.pow(2, exp);
    const rt = M.decodeFloat16Bits(M.encodeFloat16Bits(v));
    const rel = Math.abs(rt - v) / Math.abs(v);
    if (rel > maxRelErr) maxRelErr = rel;
  }
  check(`f16 normalized max relative error <= 1e-3 (got ${maxRelErr.toExponential(3)})`, maxRelErr <= 1e-3);

  // Subnormal range absolute error check
  let maxSubErr = 0;
  for (let i = 0; i < 1000; i++) {
    const v = (nextRand() * 2 - 1) * Math.pow(2, -14);
    const rt = M.decodeFloat16Bits(M.encodeFloat16Bits(v));
    const err = Math.abs(rt - v);
    if (err > maxSubErr) maxSubErr = err;
  }
  check(`f16 subnormal max abs error <= 2^-25 (got ${maxSubErr.toExponential(3)})`, maxSubErr <= Math.pow(2, -25) + 1e-12);

  // Pack rejects NaN / Inf / overflow
  let threwNan = false;
  try { M.packFloat32ToF16Bytes([0.5, NaN]); } catch { threwNan = true; }
  check('packFloat32ToF16Bytes rejects NaN', threwNan);

  let threwInf = false;
  try { M.packFloat32ToF16Bytes([0.5, Infinity]); } catch { threwInf = true; }
  check('packFloat32ToF16Bytes rejects Infinity', threwInf);

  let threwOverflow = false;
  try { M.packFloat32ToF16Bytes([70000]); } catch { threwOverflow = true; }
  check('packFloat32ToF16Bytes rejects f16 overflow (>65504)', threwOverflow);

  // Unpack rejects byte mismatch and NaN/Inf bit patterns
  const badLen = M.unpackF16Bytes(new Uint8Array(6), 4);
  check('unpackF16Bytes rejects byte-length mismatch', 'error' in badLen);

  const nanBytes = new Uint8Array([0x00, 0x7e]); // quiet NaN in f16
  const badNan = M.unpackF16Bytes(nanBytes, 1);
  check('unpackF16Bytes rejects NaN bits', 'error' in badNan);

  const infBytes = new Uint8Array([0x00, 0x7c]); // +Inf in f16
  const badInf = M.unpackF16Bytes(infBytes, 1);
  check('unpackF16Bytes rejects Inf bits', 'error' in badInf);

  // --- 3. Opt-in defaults ---
  eq('default gpgpuNeuralMaterialEnabled is false', M.APP_STATE_DEFAULT_GPGPU.gpgpuNeuralMaterialEnabled, false);
  eq('default gpgpuNeuralMaterials is empty string', M.APP_STATE_DEFAULT_GPGPU.gpgpuNeuralMaterials, '');
  eq('neuralMaterialActive is false at defaults', M.neuralMaterialActive(M.APP_STATE_DEFAULT_GPGPU), false);

  const sampleCond = { ndv: 0.8, ndl: 0.7, feature: 0.5, heightOrAge: 0.3 };
  eq(
    'evaluateClusterAppearance returns null at defaults',
    M.evaluateClusterAppearance(M.APP_STATE_DEFAULT_GPGPU, 'chrome', sampleCond, regFull),
    null,
  );
  eq(
    'evaluateClusterAppearance returns null when disabled even if defs present',
    M.evaluateClusterAppearance(
      {
        gpgpuNeuralMaterialEnabled: false,
        gpgpuNeuralMaterials: M.serializeNeuralMaterials(M.NEURAL_MATERIAL_PRESETS),
      },
      'chrome',
      sampleCond,
      regFull,
    ),
    null,
  );

  // --- 4. Built-in KB-scale presets & serialization/corruption checks ---
  eq('3 built-in presets exist', M.NEURAL_MATERIAL_PRESETS.length, 3);
  for (const preset of M.NEURAL_MATERIAL_PRESETS) {
    const { unpacked, issues } = M.unpackNeuralMaterialDef(preset);
    check(`preset ${preset.id} unpacks with 0 issues`, unpacked !== null && issues.length === 0, issues.join('; '));
    check(
      `preset ${preset.id} payload is KB-scale (< 2048 bytes, got ${unpacked?.payloadBytes})`,
      unpacked !== null && unpacked.payloadBytes > 0 && unpacked.payloadBytes < 2048,
    );
  }

  const serialized = M.serializeNeuralMaterials(M.NEURAL_MATERIAL_PRESETS);
  const parsed = M.parseNeuralMaterials(serialized);
  eq('roundtrip parses all 3 presets', parsed.defs.length, 3);
  eq('roundtrip has 0 issues', parsed.issues.length, 0);
  eq('empty defs serialize to empty string', M.serializeNeuralMaterials([]), '');

  // Corruption: tampered checksum rejected
  const tampered = JSON.parse(serialized);
  tampered[0].weightsChecksum = 'deadbeef';
  const tamperedParsed = M.parseNeuralMaterials(JSON.stringify(tampered));
  eq('tampered checksum drops def (2 survive)', tamperedParsed.defs.length, 2);
  check('tampered checksum reports issue', tamperedParsed.issues.some((s) => s.includes('checksum mismatch')));

  // Corruption: injected NaN f16 bits with valid checksum still rejected
  const nanClusterDef = JSON.parse(serialized);
  const badLatentBytes = new Uint8Array(16); // 8 f16s
  badLatentBytes[0] = 0x00;
  badLatentBytes[1] = 0x7e; // NaN
  nanClusterDef[0].clusters[0].latentF16B64 = M.encodeBytesBase64(badLatentBytes);
  nanClusterDef[0].clusters[0].latentChecksum = M.computeFnv1a32(badLatentBytes);
  const nanParsed = M.parseNeuralMaterials(JSON.stringify(nanClusterDef));
  check('injected NaN in cluster latent is rejected with issue', nanParsed.issues.some((s) => s.includes('non-finite f16')));
  eq('surviving cluster count after NaN cluster drop is 1', nanParsed.defs[0].clusters.length, 1);

  // Preset semantic checks
  const activeCfg = {
    gpgpuNeuralMaterialEnabled: true,
    gpgpuNeuralMaterials: serialized,
  };
  const chromeApp = M.evaluateClusterAppearance(activeCfg, 'chrome', sampleCond, regFull);
  const goldApp = M.evaluateClusterAppearance(activeCfg, 'brushed-gold', sampleCond, regFull);
  const chalkApp = M.evaluateClusterAppearance(activeCfg, 'chalk', sampleCond, regFull);
  const plasmaApp = M.evaluateClusterAppearance(activeCfg, 'plasma-core', sampleCond, regFull);

  check('chrome preset evaluates high metallic (> 0.8)', chromeApp !== null && chromeApp.metallic > 0.8);
  check('chrome vs brushed-gold clusters produce distinct albedo', chromeApp !== null && goldApp !== null && Math.abs(chromeApp.albedo[2] - goldApp.albedo[2]) > 0.2);
  check('chalk powder preset evaluates low metallic (< 0.1) & high roughness (> 0.7)', chalkApp !== null && chalkApp.metallic < 0.1 && chalkApp.roughness > 0.7);
  check(
    'HDR emissive preset preserves HDR emission > 1.0 via f32 emissionScale',
    plasmaApp !== null && plasmaApp.emission[2] > 1.5,
    `emission=${JSON.stringify(plasmaApp?.emission)}`,
  );

  // --- 5. End-to-end mixed-precision accuracy (f32 ref vs f16-storage vs f16-compute) ---
  const latentDim = 8;
  const hiddenDim = 16;
  const wCount = M.neuralMlpWeightCount(latentDim, hiddenDim);
  const rawWeights = new Float32Array(wCount);
  for (let i = 0; i < wCount; i++) {
    rawWeights[i] = (nextRand() * 2 - 1) * 0.35;
  }
  const rawLatent = new Float32Array(latentDim);
  for (let i = 0; i < latentDim; i++) {
    rawLatent[i] = nextRand() * 0.8;
  }
  const encodedSynth = M.encodeNeuralMaterialDef({
    id: 'synth-accuracy-test',
    name: 'Accuracy Test',
    kind: 'layered',
    latentDim,
    hiddenDim,
    emissionScale: 2.0,
    weights: rawWeights,
    clusters: [{ clusterId: 'c0', latent: rawLatent }],
  });
  const { unpacked: unpackedSynth } = M.unpackNeuralMaterialDef(encodedSynth);
  check('synthetic test def unpacks', unpackedSynth !== null);

  let maxRefVsStorageErr = 0;
  let maxStorageVsComputeErr = 0;
  for (let s = 0; s < 50; s++) {
    const cond = {
      ndv: nextRand(),
      ndl: nextRand(),
      feature: nextRand(),
      heightOrAge: nextRand(),
    };
    const ref = M.evaluateNeuralMaterialF32(
      latentDim,
      hiddenDim,
      rawWeights,
      rawLatent,
      encodedSynth.outputScale,
      encodedSynth.outputBias,
      encodedSynth.emissionScale,
      cond,
    );
    const stor = M.evaluateNeuralMaterialMixed(unpackedSynth, 0, cond, 'f16-storage-f32-accum');
    const comp = M.evaluateNeuralMaterialMixed(unpackedSynth, 0, cond, 'f16-compute-f32-accum');
    for (let k = 0; k < 8; k++) {
      maxRefVsStorageErr = Math.max(maxRefVsStorageErr, Math.abs(ref.rawOutput[k] - stor.rawOutput[k]));
      maxStorageVsComputeErr = Math.max(maxStorageVsComputeErr, Math.abs(stor.rawOutput[k] - comp.rawOutput[k]));
    }
  }
  check(
    `f32 ref vs f16-storage+f32-accum max err < 5e-3 (got ${maxRefVsStorageErr.toExponential(3)})`,
    maxRefVsStorageErr < 5e-3,
  );
  check(
    `f16-storage+f32-accum vs f16-compute+f32-accum max err < 5e-3 (got ${maxStorageVsComputeErr.toExponential(3)})`,
    maxStorageVsComputeErr < 5e-3,
  );

  // --- 6. Group resolution via gpgpuGroupsData ---
  const groupsJson = JSON.stringify([
    {
      id: 'grp-gold',
      name: 'Gold Particles',
      source: { kind: 'predicate', predicate: { slot: 0, mode: 'above', low: 0.5, high: 1, invert: false } },
      materialId: 'preset-layered-metal',
    },
  ]);
  const groupApp = M.evaluateClusterAppearance(
    {
      gpgpuNeuralMaterialEnabled: true,
      gpgpuNeuralMaterials: serialized,
      gpgpuGroupsData: groupsJson,
    },
    'grp-gold',
    sampleCond,
    regNone,
  );
  check('gpgpuGroupsData materialId resolves neural material via fallback registry', groupApp !== null && groupApp.metallic > 0.8);

  // --- 7. GPU buffer packing & WGSL chunk generation ---
  const { unpacked: metalUnpacked } = M.unpackNeuralMaterialDef(M.NEURAL_MATERIAL_PRESETS[0]);
  const gpuBufs = M.packNeuralMaterialGpuBuffers(metalUnpacked);
  eq('GPU storage buffer is 4-byte aligned', gpuBufs.storageByteLength % 4, 0);
  eq('GPU uniform header has 20 floats', gpuBufs.uniformF32.length, 20);
  eq('GPU uniform latentDim = 8', gpuBufs.uniformF32[0], 8);
  eq('GPU uniform hiddenDim = 16', gpuBufs.uniformF32[1], 16);
  eq('GPU uniform clusterCount = 2', gpuBufs.uniformF32[2], 2);

  const wgslNative = M.buildNeuralMaterialWgslChunk(planFull, { latentDim: 8, hiddenDim: 16 });
  check('WGSL native starts with enable f16;', wgslNative.startsWith('enable f16;'));
  check('WGSL native uses array<f16>', wgslNative.includes('array<f16>'));
  check('WGSL native enforces f32 accumulator', wgslNative.includes('var acc : f32'));

  const wgslFallback = M.buildNeuralMaterialWgslChunk(planNone, { latentDim: 8, hiddenDim: 16 });
  check('WGSL fallback omits enable f16;', !wgslFallback.includes('enable f16;'));
  check('WGSL fallback uses array<u32> + neuralF16BitsToF32', wgslFallback.includes('array<u32>') && wgslFallback.includes('neuralF16BitsToF32'));

  console.log(`\nbatch3-neural-material: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
  console.log('ALL PASS');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

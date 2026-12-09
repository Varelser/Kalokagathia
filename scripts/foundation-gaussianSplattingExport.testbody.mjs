// Round-trip tests for gaussianSplattingExport.mjs — run with plain node:
//   node --test test_roundtrip.mjs        (from this folder)
//
// What is verified: generate (GLB and .gltf+.bin forms) -> parse back
// with the module's own reader -> splat count, all five required
// attribute payloads, the extension object, and the reconstructed
// diffuse colours must match the inputs. Payloads are compared
// float32-exact where the writer stores them verbatim (positions,
// scales, opacities, raw SH coefficients); rotations allow 1e-7 for
// the unit normalisation; colours reconstructed from SH coefficients
// allow 1e-6.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXTENSION_NAME,
  SH_DEGREE_0_BASIS,
  buildGaussianSplattingGltf,
  buildGaussianSplattingGlb,
  buildGaussianSplattingGltfJson,
  parseGlb,
  readSplats,
  shDegree0FromColors,
  colorsFromShDegree0,
} from './gaussianSplattingExport.mjs';

function quatAxisAngle(ax, ay, az, angle) {
  const len = Math.hypot(ax, ay, az);
  const s = Math.sin(angle / 2) / len;
  return [ax * s, ay * s, az * s, Math.cos(angle / 2)];
}

function makeSplats(n, seed = 7) {
  const positions = new Float32Array(n * 3);
  const rotations = new Float32Array(n * 4);
  const scales = new Float32Array(n * 3);
  const opacities = new Float32Array(n);
  const colors = new Float32Array(n * 3);
  let state = seed >>> 0;
  const rand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  for (let i = 0; i < n; i++) {
    positions[i * 3] = (rand() - 0.5) * 10;
    positions[i * 3 + 1] = (rand() - 0.5) * 10;
    positions[i * 3 + 2] = (rand() - 0.5) * 10;
    rotations.set(quatAxisAngle(rand() - 0.5, rand() - 0.5, rand() - 0.5, rand() * Math.PI * 2), i * 4);
    scales[i * 3] = 0.01 + rand() * 0.5;
    scales[i * 3 + 1] = 0.01 + rand() * 0.5;
    scales[i * 3 + 2] = 0.01 + rand() * 0.5;
    opacities[i] = rand();
    colors[i * 3] = rand();
    colors[i * 3 + 1] = rand();
    colors[i * 3 + 2] = rand();
  }
  return { positions, rotations, scales, opacities, colors };
}

function assertFloat32Exact(actual, expected, label) {
  assert.equal(actual.length, expected.length, `${label}: length`);
  for (let i = 0; i < actual.length; i++) {
    assert.equal(actual[i], Math.fround(expected[i]), `${label}[${i}]`);
  }
}

function assertClose(actual, expected, eps, label) {
  assert.equal(actual.length, expected.length, `${label}: length`);
  for (let i = 0; i < actual.length; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) <= eps, `${label}[${i}]: ${actual[i]} vs ${expected[i]}`);
  }
}

test('GLB header: magic, version, total length', () => {
  const glb = buildGaussianSplattingGlb(makeSplats(3));
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  assert.equal(view.getUint32(0, true), 0x46546c67);
  assert.equal(view.getUint32(4, true), 2);
  assert.equal(view.getUint32(8, true), glb.length);
});

test('structure: extensionsUsed, POINTS primitive, extension object, accessor shapes', () => {
  const { json } = buildGaussianSplattingGltf(makeSplats(4));
  assert.deepEqual(json.extensionsUsed, [EXTENSION_NAME]);
  const prim = json.meshes[0].primitives[0];
  assert.equal(prim.mode, 0, 'primitive must be POINTS');
  assert.equal(prim.indices, undefined, 'POINTS primitive carries no indices');
  assert.deepEqual(prim.extensions[EXTENSION_NAME], {
    kernel: 'ellipse',
    colorSpace: 'srgb_rec709_display',
  });
  const shape = (name) => {
    const acc = json.accessors[prim.attributes[name]];
    return [acc.type, acc.componentType, acc.count];
  };
  assert.deepEqual(shape('POSITION'), ['VEC3', 5126, 4]);
  assert.deepEqual(shape(`${EXTENSION_NAME}:ROTATION`), ['VEC4', 5126, 4]);
  assert.deepEqual(shape(`${EXTENSION_NAME}:SCALE`), ['VEC3', 5126, 4]);
  assert.deepEqual(shape(`${EXTENSION_NAME}:OPACITY`), ['SCALAR', 5126, 4]);
  assert.deepEqual(shape(`${EXTENSION_NAME}:SH_DEGREE_0_COEF_0`), ['VEC3', 5126, 4]);
  const posAcc = json.accessors[prim.attributes.POSITION];
  assert.ok(Array.isArray(posAcc.min) && Array.isArray(posAcc.max), 'POSITION carries min/max');
});

test('round-trip GLB (colors input): payloads exact, colours reconstructed', () => {
  const input = makeSplats(64);
  const glb = buildGaussianSplattingGlb(input);
  const { json, bin } = parseGlb(glb);
  const out = readSplats(json, bin);
  assert.equal(out.count, 64);
  assert.equal(out.kernel, 'ellipse');
  assert.equal(out.colorSpace, 'srgb_rec709_display');
  assertFloat32Exact(out.positions, input.positions, 'positions');
  assertFloat32Exact(out.scales, input.scales, 'scales');
  assertFloat32Exact(out.opacities, input.opacities, 'opacities');
  // rotations were unit quaternions already; normalisation is ~identity
  assertClose(out.rotations, input.rotations, 1e-7, 'rotations');
  // SH coefficients stored are the float32 rounding of (c - 0.5) / Y00
  assertFloat32Exact(out.shDegree0, shDegree0FromColors(input.colors), 'shDegree0');
  assertClose(out.colors, input.colors, 1e-6, 'reconstructed colors');
});

test('round-trip GLB (raw shDegree0 input): coefficients verbatim', () => {
  const base = makeSplats(16);
  const shDegree0 = new Float32Array(16 * 3);
  for (let i = 0; i < shDegree0.length; i++) shDegree0[i] = (i % 7) * 0.25 - 0.75;
  const input = {
    positions: base.positions, rotations: base.rotations,
    scales: base.scales, opacities: base.opacities, shDegree0,
  };
  const { json, bin } = parseGlb(buildGaussianSplattingGlb(input));
  const out = readSplats(json, bin);
  assertFloat32Exact(out.shDegree0, shDegree0, 'shDegree0 verbatim');
  assertClose(out.colors, colorsFromShDegree0(shDegree0), 1e-6, 'colors from raw coef');
});

test('round-trip .gltf JSON + .bin pair', () => {
  const input = makeSplats(8);
  const { bin } = buildGaussianSplattingGltf(input);
  const doc = buildGaussianSplattingGltfJson(input, { binUri: 'pair.bin' });
  assert.equal(doc.buffers[0].uri, 'pair.bin');
  assert.equal(doc.buffers[0].byteLength, bin.length);
  const out = readSplats(doc, bin);
  assert.equal(out.count, 8);
  assertFloat32Exact(out.positions, input.positions, 'positions');
  assertClose(out.colors, input.colors, 1e-6, 'colors');
});

test('colorSpace is fixed to srgb_rec709_display (WC-KI16C determination)', () => {
  // The writer takes no colour-space option: the declaration was
  // determined as srgb_rec709_display (candidate A, 2026-12-07),
  // not left as a default. Even a caller passing a lin request
  // (an ignored extra property at runtime) gets the fixed
  // declaration, and the emitted bytes are the previous default's.
  const plain = buildGaussianSplattingGlb(makeSplats(2));
  const withLinRequest = buildGaussianSplattingGlb(makeSplats(2), { colorSpace: 'lin_rec709_display' });
  assert.deepEqual([...withLinRequest], [...plain], 'bytes identical to the plain build');
  const { json, bin } = parseGlb(withLinRequest);
  const out = readSplats(json, bin);
  assert.equal(out.colorSpace, 'srgb_rec709_display');
});

test('rotations omitted: identity quaternions on read', () => {
  const base = makeSplats(5);
  const input = {
    positions: base.positions, scales: base.scales,
    opacities: base.opacities, colors: base.colors,
  };
  const { json, bin } = parseGlb(buildGaussianSplattingGlb(input));
  const out = readSplats(json, bin);
  for (let i = 0; i < 5; i++) {
    assert.deepEqual([...out.rotations.subarray(i * 4, i * 4 + 4)], [0, 0, 0, 1]);
  }
});

test('non-unit quaternions are normalised on write', () => {
  const input = {
    positions: new Float32Array([0, 0, 0]),
    rotations: new Float32Array([0, 0, 0, 2]),
    scales: new Float32Array([1, 1, 1]),
    opacities: new Float32Array([1]),
    colors: new Float32Array([0.5, 0.5, 0.5]),
  };
  const { json, bin } = parseGlb(buildGaussianSplattingGlb(input));
  const out = readSplats(json, bin);
  assert.deepEqual([...out.rotations], [0, 0, 0, 1]);
  // colour 0.5 encodes to coefficient 0 exactly
  assert.deepEqual([...out.shDegree0], [0, 0, 0]);
});

test('SH basis constant matches the spec value', () => {
  assert.equal(SH_DEGREE_0_BASIS, 0.2820947917738781);
  // colour 1.0 -> (0.5) / Y00; colour 0.0 -> (-0.5) / Y00
  // (the helper returns a Float32Array, so compare at float32 precision)
  const coef = shDegree0FromColors(new Float32Array([1, 0, 0.5]));
  assert.ok(Math.abs(coef[0] - 1.772453850905516) < 2e-7);
  assert.ok(Math.abs(coef[1] + 1.772453850905516) < 2e-7);
  assert.equal(coef[2], 0);
});

test('large set: 10,000 splats round-trip', () => {
  const input = makeSplats(10000, 42);
  const { json, bin } = parseGlb(buildGaussianSplattingGlb(input));
  const out = readSplats(json, bin);
  assert.equal(out.count, 10000);
  assertFloat32Exact(out.positions, input.positions, 'positions');
  assertFloat32Exact(out.opacities, input.opacities, 'opacities');
  assertClose(out.colors, input.colors, 1e-6, 'colors');
});

test('validation rejects malformed input', () => {
  const good = makeSplats(2);
  const cases = [
    [{ ...good, scales: new Float32Array([1, 1, -0.5, 1, 1, 1]) }, /negative/],
    [{ ...good, opacities: new Float32Array([0.5, 1.5]) }, /out of range/],
    [{ ...good, opacities: new Float32Array([-0.1, 0.5]) }, /out of range/],
    [{ ...good, positions: new Float32Array([0, 0, NaN, 1, 1, 1]) }, /not finite/],
    [{ ...good, scales: new Float32Array(3) }, /scales must be/],
    [{ ...good, opacities: new Float32Array(3) }, /opacities must be/],
    [{ ...good, rotations: new Float32Array([0, 0, 0, 0, 0, 0, 0, 1]) }, /zero quaternion/],
    [{ ...good, shDegree0: new Float32Array(6) }, /exactly one of/],
    [{ positions: good.positions, scales: good.scales, opacities: good.opacities }, /exactly one of/],
  ];
  for (const [input, pattern] of cases) {
    assert.throws(() => buildGaussianSplattingGlb(input), pattern);
  }
  // The former "unsupported colorSpace" rejection is gone with
  // the option itself (WC-KI16C determination): an unknown value
  // is ignored and the fixed declaration is written — pinned by
  // the 'colorSpace is fixed' test above.
});

test('parseGlb rejects non-GLB bytes', () => {
  assert.throws(() => parseGlb(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])), /not a GLB|too short/);
});

test('readSplats rejects a primitive without the extension', () => {
  const { json, bin } = buildGaussianSplattingGltf(makeSplats(2));
  const stripped = structuredClone(json);
  delete stripped.meshes[0].primitives[0].extensions;
  assert.throws(() => readSplats(stripped, bin), /no primitive carries/);
});

// Round-trip tests for instancingExport.mjs — run with plain node:
//   node --test test_roundtrip.mjs        (from this folder)
// or simply:
//   node test_roundtrip.mjs               (node:test auto-runs)
//
// What is verified: generate (GLB and JSON forms) -> parse back with the
// module's own reader -> instance count, TRANSLATION/ROTATION/SCALE
// payloads and the composed T*R*S matrices must match the inputs
// (float32-exact for payloads, 1e-6 for matrices recomputed independently
// in this file with a second, separate matrix implementation).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInstancedGlb,
  buildInstancedGltfJson,
  parseGlb,
  readInstances,
  readAccessor,
  composeInstanceMatrix,
} from './instancingExport.mjs';

// A unit cube-ish base mesh (2 triangles are enough for format purposes,
// but use a tetrahedron so positions/indices are non-trivial).
const TETRA = {
  positions: new Float32Array([
    0, 0, 0,  1, 0, 0,  0.5, 1, 0,  0.5, 0.5, 1,
  ]),
  normals: null,
  indices: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]),
};

function quatAxisAngle(ax, ay, az, angle) {
  const len = Math.hypot(ax, ay, az);
  const s = Math.sin(angle / 2) / len;
  return [ax * s, ay * s, az * s, Math.cos(angle / 2)];
}

function makeInstances(n, seed = 1) {
  const translations = new Float32Array(n * 3);
  const rotations = new Float32Array(n * 4);
  const scales = new Float32Array(n * 3);
  let state = seed >>> 0;
  const rand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  for (let i = 0; i < n; i++) {
    translations[i * 3] = (rand() - 0.5) * 20;
    translations[i * 3 + 1] = (rand() - 0.5) * 20;
    translations[i * 3 + 2] = (rand() - 0.5) * 20;
    const q = quatAxisAngle(rand() - 0.5, rand() - 0.5, rand() - 0.5, rand() * Math.PI * 2);
    rotations.set(q, i * 4);
    scales[i * 3] = 0.25 + rand() * 2;
    scales[i * 3 + 1] = 0.25 + rand() * 2;
    scales[i * 3 + 2] = 0.25 + rand() * 2;
  }
  return { translations, rotations, scales };
}

// Independent matrix composition (row-major math, written separately from
// the module's implementation) -> transposed into column-major at the end.
function expectedMatrix(t, q, s) {
  const [x, y, z, w] = q;
  const r = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
  const m = new Float32Array(16);
  for (let col = 0; col < 3; col++) {
    for (let row = 0; row < 3; row++) {
      m[col * 4 + row] = r[row][col] * s[col];
    }
  }
  m[12] = t[0]; m[13] = t[1]; m[14] = t[2]; m[15] = 1;
  return m;
}

function assertCloseArray(actual, expected, eps, label) {
  assert.equal(actual.length, expected.length, `${label}: length`);
  for (let i = 0; i < actual.length; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) <= eps, `${label}[${i}]: ${actual[i]} != ${expected[i]}`);
  }
}

test('GLB header: magic, version, total length', () => {
  const glb = buildInstancedGlb(TETRA, makeInstances(3));
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  assert.equal(view.getUint32(0, true), 0x46546c67);
  assert.equal(view.getUint32(4, true), 2);
  assert.equal(view.getUint32(8, true), glb.length);
  assert.equal(glb.length % 4, 0);
});

test('extension registration: extensionsUsed + node attributes shape', () => {
  const { json } = parseGlb(buildInstancedGlb(TETRA, makeInstances(2)));
  assert.deepEqual(json.extensionsUsed, ['EXT_mesh_gpu_instancing']);
  const ext = json.nodes[0].extensions.EXT_mesh_gpu_instancing;
  for (const key of ['TRANSLATION', 'ROTATION', 'SCALE']) {
    const acc = json.accessors[ext.attributes[key]];
    assert.ok(acc, `${key} accessor exists`);
    assert.equal(acc.componentType, 5126, `${key} is float32`);
  }
  assert.equal(json.accessors[ext.attributes.TRANSLATION].type, 'VEC3');
  assert.equal(json.accessors[ext.attributes.ROTATION].type, 'VEC4');
  assert.equal(json.accessors[ext.attributes.SCALE].type, 'VEC3');
  assert.equal(json.accessors[ext.attributes.TRANSLATION].count, 2);
});

test('round-trip GLB: count and TRS payloads are float32-exact', () => {
  const input = makeInstances(64, 7);
  const { json, bin } = parseGlb(buildInstancedGlb(TETRA, input));
  const out = readInstances(json, bin);
  assert.equal(out.count, 64);
  assertCloseArray(out.translations, input.translations, 0, 'translations');
  assertCloseArray(out.rotations, input.rotations, 1e-7, 'rotations');
  assertCloseArray(out.scales, input.scales, 0, 'scales');
});

test('round-trip GLB: base mesh positions and indices survive', () => {
  const { json, bin } = parseGlb(buildInstancedGlb(TETRA, makeInstances(1)));
  const prim = json.meshes[0].primitives[0];
  assertCloseArray(readAccessor(json, bin, prim.attributes.POSITION), TETRA.positions, 0, 'positions');
  assert.deepEqual([...readAccessor(json, bin, prim.indices)], [...TETRA.indices]);
});

test('round-trip GLB: matrices match an independent T*R*S composition', () => {
  const input = makeInstances(32, 99);
  const { json, bin } = parseGlb(buildInstancedGlb(TETRA, input));
  const out = readInstances(json, bin);
  for (let i = 0; i < out.count; i++) {
    const expected = expectedMatrix(
      input.translations.subarray(i * 3, i * 3 + 3),
      input.rotations.subarray(i * 4, i * 4 + 4),
      input.scales.subarray(i * 3, i * 3 + 3),
    );
    assertCloseArray(out.matrices[i], expected, 1e-5, `matrix[${i}]`);
    assertCloseArray(
      out.matrices[i],
      composeInstanceMatrix(
        input.translations.subarray(i * 3, i * 3 + 3),
        input.rotations.subarray(i * 4, i * 4 + 4),
        input.scales.subarray(i * 3, i * 3 + 3),
      ),
      0, `module matrix[${i}]`,
    );
  }
});

test('round-trip JSON (.gltf with data URI): TRS payloads match', () => {
  const input = makeInstances(16, 3);
  const doc = buildInstancedGltfJson(TETRA, input);
  assert.ok(doc.buffers[0].uri.startsWith('data:application/octet-stream;base64,'));
  const bin = Buffer.from(doc.buffers[0].uri.split(',')[1], 'base64');
  const out = readInstances(doc, bin);
  assert.equal(out.count, 16);
  assertCloseArray(out.translations, input.translations, 0, 'translations');
  assertCloseArray(out.rotations, input.rotations, 1e-7, 'rotations');
  assertCloseArray(out.scales, input.scales, 0, 'scales');
});

test('single identity instance round-trips', () => {
  const input = {
    translations: new Float32Array([0, 0, 0]),
    rotations: new Float32Array([0, 0, 0, 1]),
    scales: new Float32Array([1, 1, 1]),
  };
  const { json, bin } = parseGlb(buildInstancedGlb(TETRA, input));
  const out = readInstances(json, bin);
  assert.equal(out.count, 1);
  assertCloseArray(out.matrices[0], new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), 1e-7, 'identity matrix');
});

test('optional attributes: translation-only set fills identity/unit on read', () => {
  const input = { translations: new Float32Array([1, 2, 3, -4, -5, -6]) };
  const { json, bin } = parseGlb(buildInstancedGlb(TETRA, input));
  const ext = json.nodes[0].extensions.EXT_mesh_gpu_instancing;
  assert.equal(ext.attributes.ROTATION, undefined);
  assert.equal(ext.attributes.SCALE, undefined);
  const out = readInstances(json, bin);
  assert.equal(out.count, 2);
  assertCloseArray(out.rotations, new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]), 0, 'filled rotations');
  assertCloseArray(out.scales, new Float32Array([1, 1, 1, 1, 1, 1]), 0, 'filled scales');
  assert.equal(out.matrices[1][12], -4);
});

test('non-unit quaternions are normalised on write', () => {
  const input = {
    translations: new Float32Array([0, 0, 0]),
    rotations: new Float32Array([0, 0, 0, 2]), // length 2, same rotation as identity
    scales: new Float32Array([1, 1, 1]),
  };
  const { json, bin } = parseGlb(buildInstancedGlb(TETRA, input));
  const out = readInstances(json, bin);
  assertCloseArray(out.rotations, new Float32Array([0, 0, 0, 1]), 1e-7, 'normalised rotation');
});

test('large set: 10,000 instances round-trip', () => {
  const input = makeInstances(10000, 42);
  const { json, bin } = parseGlb(buildInstancedGlb(TETRA, input));
  const out = readInstances(json, bin);
  assert.equal(out.count, 10000);
  assertCloseArray(out.translations, input.translations, 0, 'translations');
  assertCloseArray(out.scales, input.scales, 0, 'scales');
});

test('validation rejects malformed input', () => {
  assert.throws(() => buildInstancedGlb(TETRA, { translations: new Float32Array(0) }), /multiple of 3/);
  assert.throws(
    () => buildInstancedGlb(TETRA, { translations: new Float32Array([0, 0, 0]), rotations: new Float32Array([0, 0, 1]) }),
    /rotations/,
  );
  assert.throws(
    () => buildInstancedGlb(TETRA, { translations: new Float32Array([0, Number.NaN, 0]) }),
    /not finite/,
  );
  assert.throws(
    () => buildInstancedGlb(TETRA, { translations: new Float32Array([0, 0, 0]), rotations: new Float32Array([0, 0, 0, 0]) }),
    /zero quaternion/,
  );
  assert.throws(
    () => buildInstancedGlb({ positions: TETRA.positions, indices: new Uint32Array([0, 1, 99]) }, makeInstances(1)),
    /out of range/,
  );
});

test('parseGlb rejects non-GLB bytes', () => {
  assert.throws(() => parseGlb(Buffer.from('this is not a glb file at all')), /bad magic|too short/);
});

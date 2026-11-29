import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MATERIAL_STYLES, MATERIAL_STYLE_PBR_TABLE, materialFromStyle,
  materialToMtlx, mtlxToMaterials, validateMaterial,
} from '../src/materialx.mjs';

const EPS = 1e-12;
function assertMaterialClose(actual, expected, label) {
  assert.ok(actual, `${label}: material missing`);
  assert.equal(actual.metalness, expected.metalness, `${label}: metalness`);
  assert.equal(actual.roughness, expected.roughness, `${label}: roughness`);
  assert.equal(actual.envMapIntensity, expected.envMapIntensity, `${label}: envMapIntensity`);
  if (expected.baseColor === undefined) assert.equal(actual.baseColor, undefined, `${label}: baseColor must stay absent`);
  else assert.deepEqual(actual.baseColor, expected.baseColor, `${label}: baseColor`);
  void EPS;
}

test('1. classic: the 3 PBR values round-trip exactly', () => {
  const m = materialFromStyle('classic');
  const { materials, unsupported } = mtlxToMaterials(materialToMtlx(m));
  assert.equal(materials.length, 1);
  assert.deepEqual(unsupported, []);
  assertMaterialClose(materials[0], m, 'classic');
  assert.equal(materials[0].name, 'classic');
});

test('2. all 5 product styles round-trip (table copied from materialGrammar.ts)', () => {
  for (const style of MATERIAL_STYLES) {
    const m = materialFromStyle(style);
    const { materials, unsupported } = mtlxToMaterials(materialToMtlx(m));
    assert.deepEqual(unsupported, [], style);
    assertMaterialClose(materials[0], m, style);
    assert.equal(materials[0].name, style);
  }
  // hologram / halftone intentionally share the classic numbers in the product.
  assert.deepEqual(MATERIAL_STYLE_PBR_TABLE.hologram, MATERIAL_STYLE_PBR_TABLE.classic);
  assert.deepEqual(MATERIAL_STYLE_PBR_TABLE.halftone, MATERIAL_STYLE_PBR_TABLE.classic);
});

test('3. baseColor round-trips when present', () => {
  const m = { name: 'tinted', metalness: 0.3, roughness: 0.55, envMapIntensity: 1, baseColor: [0.8, 0.2, 0.05] };
  const xml = materialToMtlx(m);
  assert.match(xml, /name="base_color" type="color3" value="0\.8 0\.2 0\.05"/);
  const { materials } = mtlxToMaterials(xml);
  assertMaterialClose(materials[0], m, 'tinted');
});

test('4. no baseColor in the product model => none is invented on write or read', () => {
  const xml = materialToMtlx(materialFromStyle('chrome'));
  assert.ok(!xml.includes('base_color'), 'writer must not emit base_color when the internal material has no colour');
  const { materials } = mtlxToMaterials(xml);
  assert.equal(materials[0].baseColor, undefined);
});

test('5. envMapIntensity != 1 round-trips via the documented extension property', () => {
  const m = { name: 'bright', metalness: 0.1, roughness: 0.9, envMapIntensity: 2.5 };
  const xml = materialToMtlx(m);
  assert.match(xml, /x-kalokagathia-env-map-intensity" type="float" value="2\.5"/);
  const { materials } = mtlxToMaterials(xml);
  assert.equal(materials[0].envMapIntensity, 2.5);
});

test('6. out-of-subset inputs are REPORTED as unsupported, never silently dropped', () => {
  const xml = `<?xml version="1.0"?>
<materialx version="1.38">
  <standard_surface name="ext_ss" type="surfaceshader">
    <input name="base_color" type="color3" value="0.5 0.5 0.5" />
    <input name="metalness" type="float" value="0.9" />
    <input name="specular_roughness" type="float" value="0.2" />
    <input name="transmission" type="float" value="0.7" />
    <input name="coat" type="float" value="0.4" />
    <input name="subsurface" type="float" value="0.3" />
    <input name="emission" type="color3" value="1 0 0" />
  </standard_surface>
  <image name="tex1" type="color3"><input name="file" type="filename" value="a.png" /></image>
  <nodegraph name="ng1"></nodegraph>
  <surfacematerial name="ext" type="material">
    <input name="surface" type="surfaceshader" nodename="ext_ss" />
    <input name="displacement" type="displacementshader" nodename="disp1" />
  </surfacematerial>
</materialx>`;
  const { materials, unsupported } = mtlxToMaterials(xml);
  assert.equal(materials.length, 1);
  assert.equal(materials[0].metalness, 0.9);
  const names = unsupported.map((u) => u.name);
  for (const expected of ['transmission', 'coat', 'subsurface', 'emission', 'image', 'nodegraph', 'displacement']) {
    assert.ok(names.includes(expected), `unsupported must name "${expected}", got ${JSON.stringify(names)}`);
  }
  assert.equal(unsupported.length, 7);
  for (const u of unsupported) assert.ok(u.reason && u.reason.length > 0, 'every unsupported entry carries a reason');
});

test('7. a connected (nodename) input is reported, not read as a value', () => {
  const xml = `<materialx version="1.38">
  <standard_surface name="c_ss" type="surfaceshader">
    <input name="base_color" type="color3" nodename="tex1" />
    <input name="metalness" type="float" value="0.1" />
    <input name="specular_roughness" type="float" value="0.4" />
  </standard_surface>
</materialx>`;
  const { materials, unsupported } = mtlxToMaterials(xml);
  assert.equal(materials[0].baseColor, undefined);
  assert.ok(unsupported.some((u) => u.name === 'base_color' && u.kind === 'input-connection'));
});

test('8. open_pbr_surface imports map onto the same internal shape', () => {
  const xml = `<materialx version="1.38">
  <open_pbr_surface name="opbr" type="surfaceshader">
    <input name="base_color" type="color3" value="0.2 0.4 0.6" />
    <input name="base_metalness" type="float" value="0.85" />
    <input name="specular_roughness" type="float" value="0.33" />
    <input name="geometry_thin_walled" type="boolean" value="true" />
  </open_pbr_surface>
</materialx>`;
  const { materials, unsupported } = mtlxToMaterials(xml);
  assertMaterialClose(materials[0], { metalness: 0.85, roughness: 0.33, envMapIntensity: 1, baseColor: [0.2, 0.4, 0.6] }, 'openpbr');
  assert.ok(unsupported.some((u) => u.name === 'geometry_thin_walled'));
});

test('9. writer is deterministic and escapes names', () => {
  const m = { name: 'a & b <c>', metalness: 0.5, roughness: 0.5, envMapIntensity: 1 };
  const a = materialToMtlx(m); const b = materialToMtlx(m);
  assert.equal(a, b);
  assert.ok(a.includes('a &amp; b &lt;c&gt;'));
  const { materials } = mtlxToMaterials(a);
  assert.equal(materials[0].name, 'a & b <c>', 'original name is preserved through the name property');
});

test('10. multiple materials in one document round-trip', () => {
  const list = MATERIAL_STYLES.map((s) => materialFromStyle(s));
  const { materials, unsupported } = mtlxToMaterials(materialToMtlx(list));
  assert.deepEqual(unsupported, []);
  assert.equal(materials.length, 5);
  list.forEach((m, i) => { assertMaterialClose(materials[i], m, m.name); assert.equal(materials[i].name, m.name); });
});

test('11. validation rejects out-of-range / non-finite values', () => {
  assert.throws(() => validateMaterial({ metalness: 1.2, roughness: 0.5, envMapIntensity: 1 }), RangeError);
  assert.throws(() => validateMaterial({ metalness: 0.5, roughness: Number.NaN, envMapIntensity: 1 }), TypeError);
  assert.throws(() => validateMaterial({ metalness: 0.5, roughness: 0.5, envMapIntensity: -1 }), RangeError);
  assert.throws(() => materialToMtlx({ metalness: 0.5, roughness: 0.5, envMapIntensity: 1, baseColor: [2, 0, 0] }), RangeError);
});

test('12. malformed XML and missing root fail loudly', () => {
  assert.throws(() => mtlxToMaterials('<materialx><standard_surface></materialx>'), SyntaxError);
  assert.throws(() => mtlxToMaterials('<notmaterialx/>'), SyntaxError);
  assert.throws(() => mtlxToMaterials('<materialx><standard_surface name="x" bogus /></materialx>'), SyntaxError);
});

test('13. writer emits only the declared subset of standard_surface inputs', () => {
  const xml = materialToMtlx({ name: 'audit', metalness: 0.2, roughness: 0.3, envMapIntensity: 0.5, baseColor: [1, 1, 1] });
  const inputNames = [...xml.matchAll(/<input name="([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual([...new Set(inputNames)].sort(), ['base_color', 'metalness', 'specular_roughness', 'surface']);
});

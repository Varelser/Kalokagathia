// u2-6-c6-units.test.mjs — U2-6 (science row C6): the
// unified unit-system module lib/physicalUnits.ts — the
// conversion layer of b-science-design.md §B-3 over the
// product's unchanged dimensionless key system.
//
// Pins:
//   (1) the dimension algebra: parse/format round-trips,
//       including EVERY dimension string declared for the
//       DEM constants in lib/gpgpuGrainsUnits.ts
//       (GRAINS_DEM_DIMENSIONS) — the connection to the
//       existing individual unit declaration;
//   (2) the constants table agrees with the constants the
//       science modules already define individually
//       (kineticGas / brownianMotion BOLTZMANN, waveOptics
//       C0 / Z0, micromagnetics MU0) — the connection to
//       the existing individual constant definitions;
//   (3) unit registry conversions (km→m, g/cm^3→kg/m^3, …);
//   (4) the design's completion shape: a scene specified
//       with physical units converts to exactly the scene
//       specified directly in dimensionless values, and
//       converts back;
//   (5) dimensional refusal: a mismatched dimension, an
//       unknown unit, a non-finite value and an invalid
//       scene declaration are all refused WITH a reason;
//   (6) the mapping table's shape: mapped rows carry a
//       dimension (the DEM group row excepted — its
//       dimensions live in GRAINS_DEM_DIMENSIONS), and the
//       out-of-scope rows (config keys, solver-embedded
//       constants) are present with reasons.
// Run from the project root.
import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';

const entry = 'scripts/.u2-6-c6-units-entry.ts';
writeFileSync(entry, `
export {
  DIMENSIONLESS, makeDimension, dimensionEquals, isDimensionless,
  multiplyDimensions, divideDimensions, powerDimension,
  formatDimension, parseDimension,
  PHYSICAL_UNITS, unitByName,
  PHYSICAL_CONSTANTS, physicalConstant,
  declareSceneScale, declareDomainSceneScale, sceneScaleFactor,
  quantityToSI, quantityToSceneValue, quantityFromSceneValue,
  constantToSceneValue, PHYSICAL_MAPPING_TABLE,
} from '${process.cwd()}/lib/physicalUnits';
export { GRAINS_DEM_DIMENSIONS, GRAINS_DEM_UNIT_SYSTEM } from '${process.cwd()}/lib/gpgpuGrainsUnits';
export { BOLTZMANN as KB_KINETIC_GAS } from '${process.cwd()}/lib/kineticGas';
export { BOLTZMANN as KB_BROWNIAN } from '${process.cwd()}/lib/brownianMotion';
export { C0, Z0 } from '${process.cwd()}/lib/waveOptics';
export { MU0 } from '${process.cwd()}/lib/micromagnetics';
`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: 'scripts/.u2-6-c6-units-bundle.mjs' });
const M = await import('./.u2-6-c6-units-bundle.mjs');

let pass = 0, fail = 0;
const ok = (cond, label) => { if (cond) { pass += 1; } else { fail += 1; console.log('FAIL:', label); } };
const near = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));

// --- (1) dimension algebra -------------------------------------------
ok(M.formatDimension(M.DIMENSIONLESS) === '1', 'dimensionless formats as 1');
ok(M.formatDimension(M.makeDimension({ M: 1, L: 2, T: -2 })) === 'M L^2 T^-2', 'energy dimension formats in the grains notation');
ok(M.formatDimension(M.makeDimension({ T: -2 })) === 'T^-2', 'single negative exponent formats');
for (const text of ['1', 'L', 'M', 'T', 'T^-2', 'M L^2', 'M T^-2', 'M T^-1', 'M L^2 T^-2 Θ^-1']) {
  const parsed = M.parseDimension(text);
  ok(parsed !== null && M.formatDimension(parsed) === text, `dimension round-trips: ${text}`);
}
ok(M.parseDimension('parsecs') === null, 'a non-dimension string does not parse');
ok(M.parseDimension('L L') === null, 'a repeated base dimension does not parse');
// every dimension the DEM declaration uses must round-trip unchanged
ok(M.GRAINS_DEM_DIMENSIONS.length >= 10, 'the DEM dimension table is present');
for (const row of M.GRAINS_DEM_DIMENSIONS) {
  const parsed = M.parseDimension(row.dimension);
  ok(parsed !== null && M.formatDimension(parsed) === row.dimension,
    `DEM dimension round-trips: ${row.name} (${row.dimension})`);
}
// algebra identities
const force = M.multiplyDimensions(M.makeDimension({ M: 1 }), M.makeDimension({ L: 1, T: -2 }));
ok(M.formatDimension(force) === 'M L T^-2', 'mass x acceleration = force dimension');
ok(M.formatDimension(M.divideDimensions(force, M.makeDimension({ L: 2 }))) === 'M L^-1 T^-2', 'force / area = pressure dimension');
ok(M.formatDimension(M.powerDimension(M.makeDimension({ L: 1 }), 3)) === 'L^3', 'length^3 = volume dimension');
ok(M.isDimensionless(M.divideDimensions(M.makeDimension({ L: 1 }), M.makeDimension({ L: 1 }))), 'L / L is dimensionless');

// --- (2) constants agree with the individual definitions -------------
ok(M.physicalConstant('boltzmann').value === M.KB_KINETIC_GAS, 'boltzmann == kineticGas BOLTZMANN');
ok(M.physicalConstant('boltzmann').value === M.KB_BROWNIAN, 'boltzmann == brownianMotion BOLTZMANN');
ok(M.physicalConstant('speedOfLight').value === M.C0, 'speedOfLight == waveOptics C0');
ok(M.physicalConstant('vacuumImpedance').value === M.Z0, 'vacuumImpedance == waveOptics Z0');
ok(M.physicalConstant('vacuumPermeability').value === M.MU0, 'vacuumPermeability == micromagnetics MU0');
ok(M.physicalConstant('standardGravity').value === 9.80665, 'standardGravity is the defined 9.80665');
ok(M.physicalConstant('noSuchConstant') === null, 'an unknown constant name resolves to null');
for (const c of M.PHYSICAL_CONSTANTS) {
  ok(Number.isFinite(c.value) && c.value > 0, `constant ${c.name} has a finite positive value`);
  ok(M.formatDimension(c.dimension) !== '1' || c.name === 'none', `constant ${c.name} carries a dimension`);
}

// --- (3) unit registry -------------------------------------------------
ok(M.unitByName('km').toSI === 1000, 'km -> 1000 m');
ok(M.unitByName('g/cm^3').toSI === 1000, 'g/cm^3 -> 1000 kg/m^3');
ok(M.unitByName('L').toSI === 0.001, 'litre -> 1e-3 m^3');
ok(M.unitByName('furlong') === null, 'an unknown unit resolves to null');
ok(M.dimensionEquals(M.unitByName('m/s^2').dimension, M.parseDimension('L T^-2')), 'm/s^2 carries the acceleration dimension');
const kmToM = M.quantityToSI(2.5, 'km');
ok(kmToM.ok && kmToM.value === 2500, 'quantityToSI converts 2.5 km to 2500');

// --- (4) scene conversion: physical input == dimensionless input -----
const declared = M.declareSceneScale({ lengthM: 2, timeS: 1, massKg: 0.5 });
ok(declared.ok, 'a valid scene declaration stands');
const scale = declared.scale;
// gravity: 9.80665 m/s^2 in a scene where 1 length unit = 2 m
const gScene = M.quantityToSceneValue({ value: 9.80665, unit: 'm/s^2' }, M.parseDimension('L T^-2'), scale);
ok(gScene.ok && near(gScene.value, 9.80665 / 2), 'gravity nondimensionalises by the representative length');
// the constants table reaches the same value
const gConst = M.constantToSceneValue('standardGravity', scale);
ok(gConst.ok && near(gConst.value, gScene.value), 'constantToSceneValue agrees for standardGravity');
// density: 1000 kg/m^3, mass unit 0.5 kg, length unit 2 m -> 1000 / (0.5 * 2^-3) = 16000
const rhoScene = M.quantityToSceneValue({ value: 1000, unit: 'kg/m^3' }, M.parseDimension('M L^-3'), scale);
ok(rhoScene.ok && near(rhoScene.value, 16000), 'density nondimensionalises by mass and length scales');
// the same density stated in g/cm^3 (1 g/cm^3 = 1000 kg/m^3) lands identically
const rhoScene2 = M.quantityToSceneValue({ value: 1, unit: 'g/cm^3' }, M.parseDimension('M L^-3'), scale);
ok(rhoScene2.ok && near(rhoScene2.value, rhoScene.value), 'the same physical density in another unit converts identically');
// round trip back to physical units
const gBack = M.quantityFromSceneValue(gScene.value, 'm/s^2', M.parseDimension('L T^-2'), scale);
ok(gBack.ok && near(gBack.value, 9.80665), 'scene value converts back to the physical value');
// the identity scene (1 unit = 1 SI unit) is the identity map
const identity = M.declareSceneScale({ lengthM: 1 }).scale;
const idScene = M.quantityToSceneValue({ value: 9.80665, unit: 'm/s^2' }, M.parseDimension('L T^-2'), identity);
ok(idScene.ok && idScene.value === 9.80665, 'the SI-identity scene is the identity conversion');
// the design's representative-length example: domain of 40 units = 8 m
const domain = M.declareDomainSceneScale({ domainSizeM: 8, spanUnits: 40 });
ok(domain.ok && domain.scale.lengthM === 0.2, 'domain declaration: 8 m over 40 units = 0.2 m per unit');
// DEM declaration correspondence: its time unit is the second and
// its length unit is the scene world unit — the identity-time form
ok(M.GRAINS_DEM_UNIT_SYSTEM.time === 'second', 'the DEM declaration counts seconds (timeS = 1 form)');

// --- (5) refusals, always with a reason --------------------------------
const mismatch = M.quantityToSceneValue({ value: 5, unit: 'kg/m^3' }, M.parseDimension('L T^-2'), scale);
ok(!mismatch.ok && /dimension mismatch/.test(mismatch.reason), 'a density offered as an acceleration is refused with a reason');
const unknown = M.quantityToSceneValue({ value: 5, unit: 'furlong' }, M.parseDimension('L'), scale);
ok(!unknown.ok && /unknown unit/.test(unknown.reason), 'an unknown unit is refused with a reason');
const nanValue = M.quantityToSceneValue({ value: NaN, unit: 'm' }, M.parseDimension('L'), scale);
ok(!nanValue.ok && /finite/.test(nanValue.reason), 'a non-finite value is refused with a reason');
const badScale = M.declareSceneScale({ lengthM: 0 });
ok(!badScale.ok && /lengthM/.test(badScale.reason), 'a zero representative length is refused with a reason');
const badDomain = M.declareDomainSceneScale({ domainSizeM: 8, spanUnits: 0 });
ok(!badDomain.ok && /spanUnits/.test(badDomain.reason), 'a zero domain span is refused with a reason');
const unknownConst = M.constantToSceneValue('noSuchConstant', scale);
ok(!unknownConst.ok && /unknown constant/.test(unknownConst.reason), 'an unknown constant is refused with a reason');

// --- (6) the mapping table ---------------------------------------------
const mapped = M.PHYSICAL_MAPPING_TABLE.filter((r) => r.status === 'mapped');
const outOfScope = M.PHYSICAL_MAPPING_TABLE.filter((r) => r.status === 'out-of-scope');
ok(mapped.length >= 8, 'the mapping table maps the core physical quantities');
ok(mapped.every((r) => r.dimension !== null || r.target.startsWith('DEM constants')),
  'every mapped row carries a dimension (the DEM group row excepted — its dimensions live in GRAINS_DEM_DIMENSIONS)');
ok(outOfScope.some((r) => r.target.startsWith('config keys')), 'config keys are explicitly out of scope');
ok(outOfScope.every((r) => r.note.length > 0), 'every out-of-scope row states its reason');

console.log(`u2-6-c6-units: PASS ${pass} / FAIL ${fail}`);
if (fail > 0) process.exit(1);

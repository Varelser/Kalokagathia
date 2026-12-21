/**
 * Physical units and constants — the unified unit-system
 * module (86-row plan phase 2, unit U2-6; science row C6
 * "unit system and physical constants").
 *
 * Design: kalokagathia-pro/expanded-ruler/newaxis-prototypes/
 * b-science-design.md §B-3. The product's config keys are a
 * dimensionless, normalised system and STAY that way. What
 * this module adds — as one layer on top, imported by nobody
 * yet — is:
 *
 *   (i)   a dimension algebra over the base dimensions
 *         L / M / T / Θ (temperature) / I (current), in the
 *         same string notation lib/gpgpuGrainsUnits.ts
 *         already uses for the DEM constants;
 *   (ii)  a registry of named units (SI-first) with their
 *         dimension and their factor to the SI base unit;
 *   (iii) the physical-constants table, held HERE (the
 *         conversion layer owns the constants; solvers do
 *         not grow new embedded copies). The values agree
 *         with the constants the science modules already
 *         define individually — that agreement is pinned by
 *         the dedicated test, which is how the connection to
 *         the existing individual definitions is fixed;
 *   (iv)  the scene-scale declaration: what one scene unit
 *         of length / time / mass / temperature IS in SI
 *         (e.g. the representative length = one side of the
 *         domain), declared per scene;
 *   (v)   the conversion itself: a quantity given in a
 *         physical unit is nondimensionalised by the scene
 *         declaration into the scene (dimensionless) value.
 *         Dimensional consistency is checked inside this
 *         layer only, and a mismatch is refused WITH A
 *         REASON (the state cache's refusal shape), never
 *         silently coerced;
 *   (vi)  the mapping table (PHYSICAL_MAPPING_TABLE): which
 *         quantities this layer converts, and — just as
 *         explicitly — which inputs are OUT OF SCOPE. Most
 *         config keys are artistic dimensionless parameters
 *         whose physical meaning is not unique (e.g.
 *         gpgpuGravity is a scale, default 0.2, not an
 *         acceleration); the design names them out of scope
 *         rather than forcing a unit onto them.
 *
 * Completion shape for the row (design §B-3): a scene
 * specified with physical units converts to exactly the
 * scene specified directly in dimensionless values. The
 * dedicated test (scripts/u2-6-c6-units.test.mjs) pins that
 * round trip, the constants agreement in (iii), and the
 * dimension agreement with GRAINS_DEM_DIMENSIONS.
 *
 * This module changes NO behaviour: it registers no config
 * key, no solver imports it, and the constants embedded in
 * existing solvers (LIQUID_GRAVITY, OCEAN_GRAVITY, the bake
 * defaults) are untouched — adopting the table inside a
 * solver is a later unit's opt-in step, not this one's.
 */

// ----------------------------------------------------------------------
// (i) Dimensions.
//
// Exponents are integers over the base dimensions. The string
// form follows the notation lib/gpgpuGrainsUnits.ts uses
// ('M L^2', 'M T^-2', '1' for dimensionless), extended with
// Θ (temperature) and I (current) so the electromagnetic
// constants the science modules define (mu0, Z0) also carry
// a dimension.
// ----------------------------------------------------------------------

export interface PhysicalDimension {
  /** Length exponent. */
  L: number;
  /** Mass exponent. */
  M: number;
  /** Time exponent. */
  T: number;
  /** Temperature exponent (Θ). */
  TH: number;
  /** Electric-current exponent (I). */
  I: number;
}

export const DIMENSIONLESS: PhysicalDimension = Object.freeze({
  L: 0, M: 0, T: 0, TH: 0, I: 0,
});

const DIMENSION_SYMBOLS: ReadonlyArray<{
  field: keyof PhysicalDimension;
  symbol: string;
}> = [
  { field: 'M', symbol: 'M' },
  { field: 'L', symbol: 'L' },
  { field: 'T', symbol: 'T' },
  { field: 'TH', symbol: 'Θ' },
  { field: 'I', symbol: 'I' },
];

/** Build a dimension from a partial exponent set (rest = 0).
 *  Throws on a non-integer exponent: dimensions are exact. */
export function makeDimension(
  partial: Partial<PhysicalDimension>,
): PhysicalDimension {
  const out: PhysicalDimension = { L: 0, M: 0, T: 0, TH: 0, I: 0 };
  for (const { field } of DIMENSION_SYMBOLS) {
    const v = partial[field];
    if (v === undefined) continue;
    if (!Number.isInteger(v)) {
      throw new Error(`physicalUnits: dimension exponent for ${field} must be an integer, got ${v}`);
    }
    out[field] = v;
  }
  return Object.freeze(out);
}

export function dimensionEquals(
  a: PhysicalDimension,
  b: PhysicalDimension,
): boolean {
  return a.L === b.L && a.M === b.M && a.T === b.T
    && a.TH === b.TH && a.I === b.I;
}

export function isDimensionless(d: PhysicalDimension): boolean {
  return dimensionEquals(d, DIMENSIONLESS);
}

export function multiplyDimensions(
  a: PhysicalDimension,
  b: PhysicalDimension,
): PhysicalDimension {
  return makeDimension({
    L: a.L + b.L, M: a.M + b.M, T: a.T + b.T,
    TH: a.TH + b.TH, I: a.I + b.I,
  });
}

export function divideDimensions(
  a: PhysicalDimension,
  b: PhysicalDimension,
): PhysicalDimension {
  return makeDimension({
    L: a.L - b.L, M: a.M - b.M, T: a.T - b.T,
    TH: a.TH - b.TH, I: a.I - b.I,
  });
}

export function powerDimension(
  d: PhysicalDimension,
  n: number,
): PhysicalDimension {
  return makeDimension({
    L: d.L * n, M: d.M * n, T: d.T * n, TH: d.TH * n, I: d.I * n,
  });
}

/** Canonical string form: 'M L^2 T^-2', '1' when dimensionless. */
export function formatDimension(d: PhysicalDimension): string {
  const parts: string[] = [];
  for (const { field, symbol } of DIMENSION_SYMBOLS) {
    const e = d[field];
    if (e === 0) continue;
    parts.push(e === 1 ? symbol : `${symbol}^${e}`);
  }
  return parts.length > 0 ? parts.join(' ') : '1';
}

const SYMBOL_TO_FIELD = new Map<string, keyof PhysicalDimension>(
  DIMENSION_SYMBOLS.map(({ field, symbol }) => [symbol, field]),
);

/** Parse the string form ('M L^2 T^-2', 'T', '1'). Returns
 *  null when the text is not a dimension in this notation. */
export function parseDimension(text: string): PhysicalDimension | null {
  const trimmed = text.trim();
  if (trimmed === '1' || trimmed === '') {
    return trimmed === '1' ? DIMENSIONLESS : null;
  }
  const out: PhysicalDimension = { L: 0, M: 0, T: 0, TH: 0, I: 0 };
  for (const token of trimmed.split(/\s+/)) {
    const m = /^([A-ZΘ])(?:\^(-?\d+))?$/.exec(token);
    if (!m) return null;
    const field = SYMBOL_TO_FIELD.get(m[1]);
    if (!field) return null;
    const exp = m[2] === undefined ? 1 : Number.parseInt(m[2], 10);
    if (!Number.isInteger(exp) || exp === 0) return null;
    if (out[field] !== 0) return null; // a base dimension appears once
    out[field] = exp;
  }
  return Object.freeze(out);
}

// ----------------------------------------------------------------------
// (ii) Units. `toSI` converts a value in this unit to the SI
// base value of the same dimension (metre / kilogram /
// second / kelvin / ampere and their derived SI forms).
// ----------------------------------------------------------------------

export interface PhysicalUnit {
  /** Registry name, as callers write it ('kg/m^3', 'm/s^2'). */
  name: string;
  /** The unit the registry treats as this entry's display form. */
  label: string;
  dimension: PhysicalDimension;
  /** Multiply a value in this unit by toSI to get SI. */
  toSI: number;
}

const DIM_LENGTH = makeDimension({ L: 1 });
const DIM_MASS = makeDimension({ M: 1 });
const DIM_TIME = makeDimension({ T: 1 });
const DIM_TEMPERATURE = makeDimension({ TH: 1 });
const DIM_CURRENT = makeDimension({ I: 1 });
const DIM_VELOCITY = makeDimension({ L: 1, T: -1 });
const DIM_ACCELERATION = makeDimension({ L: 1, T: -2 });
const DIM_DENSITY = makeDimension({ M: 1, L: -3 });
const DIM_FORCE = makeDimension({ M: 1, L: 1, T: -2 });
const DIM_ENERGY = makeDimension({ M: 1, L: 2, T: -2 });
const DIM_PRESSURE = makeDimension({ M: 1, L: -1, T: -2 });
const DIM_POWER = makeDimension({ M: 1, L: 2, T: -3 });
const DIM_FREQUENCY = makeDimension({ T: -1 });
const DIM_AREA = makeDimension({ L: 2 });
const DIM_VOLUME = makeDimension({ L: 3 });

export const PHYSICAL_UNITS: readonly PhysicalUnit[] = Object.freeze([
  // Length
  { name: 'm', label: 'metre', dimension: DIM_LENGTH, toSI: 1 },
  { name: 'km', label: 'kilometre', dimension: DIM_LENGTH, toSI: 1e3 },
  { name: 'cm', label: 'centimetre', dimension: DIM_LENGTH, toSI: 1e-2 },
  { name: 'mm', label: 'millimetre', dimension: DIM_LENGTH, toSI: 1e-3 },
  { name: 'um', label: 'micrometre', dimension: DIM_LENGTH, toSI: 1e-6 },
  { name: 'nm', label: 'nanometre', dimension: DIM_LENGTH, toSI: 1e-9 },
  // Time
  { name: 's', label: 'second', dimension: DIM_TIME, toSI: 1 },
  { name: 'ms', label: 'millisecond', dimension: DIM_TIME, toSI: 1e-3 },
  { name: 'min', label: 'minute', dimension: DIM_TIME, toSI: 60 },
  { name: 'h', label: 'hour', dimension: DIM_TIME, toSI: 3600 },
  // Mass
  { name: 'kg', label: 'kilogram', dimension: DIM_MASS, toSI: 1 },
  { name: 'g', label: 'gram', dimension: DIM_MASS, toSI: 1e-3 },
  { name: 'mg', label: 'milligram', dimension: DIM_MASS, toSI: 1e-6 },
  { name: 't', label: 'tonne', dimension: DIM_MASS, toSI: 1e3 },
  // Temperature / current
  { name: 'K', label: 'kelvin', dimension: DIM_TEMPERATURE, toSI: 1 },
  { name: 'A', label: 'ampere', dimension: DIM_CURRENT, toSI: 1 },
  // Derived
  { name: 'm/s', label: 'metre per second', dimension: DIM_VELOCITY, toSI: 1 },
  { name: 'km/h', label: 'kilometre per hour', dimension: DIM_VELOCITY, toSI: 1000 / 3600 },
  { name: 'm/s^2', label: 'metre per second squared', dimension: DIM_ACCELERATION, toSI: 1 },
  { name: 'kg/m^3', label: 'kilogram per cubic metre', dimension: DIM_DENSITY, toSI: 1 },
  { name: 'g/cm^3', label: 'gram per cubic centimetre', dimension: DIM_DENSITY, toSI: 1000 },
  { name: 'N', label: 'newton', dimension: DIM_FORCE, toSI: 1 },
  { name: 'J', label: 'joule', dimension: DIM_ENERGY, toSI: 1 },
  { name: 'Pa', label: 'pascal', dimension: DIM_PRESSURE, toSI: 1 },
  { name: 'W', label: 'watt', dimension: DIM_POWER, toSI: 1 },
  { name: 'Hz', label: 'hertz', dimension: DIM_FREQUENCY, toSI: 1 },
  { name: 'm^2', label: 'square metre', dimension: DIM_AREA, toSI: 1 },
  { name: 'm^3', label: 'cubic metre', dimension: DIM_VOLUME, toSI: 1 },
  { name: 'L', label: 'litre', dimension: DIM_VOLUME, toSI: 1e-3 },
]);

const UNIT_BY_NAME = new Map<string, PhysicalUnit>(
  PHYSICAL_UNITS.map((u) => [u.name, u]),
);

export function unitByName(name: string): PhysicalUnit | null {
  return UNIT_BY_NAME.get(name) ?? null;
}

// ----------------------------------------------------------------------
// (iii) The constants table. Values that the science modules
// already define individually are the SAME numbers (pinned
// by the dedicated test): boltzmann = kineticGas /
// brownianMotion BOLTZMANN, speedOfLight / vacuumImpedance =
// waveOptics C0 / Z0, vacuumPermeability = micromagnetics
// MU0. The solvers' embedded gravity numbers (9.8 / 9.81 in
// scene units) are approximations of standardGravity under a
// 1-unit = 1 m, 1-unit = 1 s scene; they are not rewired by
// this unit.
// ----------------------------------------------------------------------

export interface PhysicalConstant {
  name: string;
  symbol: string;
  /** Value in SI base units of `dimension`. */
  value: number;
  dimension: PhysicalDimension;
  /** Provenance / exactness of the value. */
  note: string;
}

export const PHYSICAL_CONSTANTS: readonly PhysicalConstant[] = Object.freeze([
  {
    name: 'standardGravity', symbol: 'g0', value: 9.80665,
    dimension: DIM_ACCELERATION,
    note: 'exact by definition (standard acceleration of gravity)',
  },
  {
    name: 'speedOfLight', symbol: 'c', value: 299792458,
    dimension: DIM_VELOCITY,
    note: 'exact SI definition; same value as lib/waveOptics.ts C0',
  },
  {
    name: 'boltzmann', symbol: 'kB', value: 1.380649e-23,
    dimension: makeDimension({ M: 1, L: 2, T: -2, TH: -1 }),
    note: 'exact SI definition; same value as lib/kineticGas.ts and lib/brownianMotion.ts BOLTZMANN',
  },
  {
    name: 'vacuumPermeability', symbol: 'mu0', value: 4 * Math.PI * 1e-7,
    dimension: makeDimension({ M: 1, L: 1, T: -2, I: -2 }),
    note: 'the value lib/micromagnetics.ts defines as MU0',
  },
  {
    name: 'vacuumImpedance', symbol: 'Z0', value: 376.730313412,
    dimension: makeDimension({ M: 1, L: 2, T: -3, I: -2 }),
    note: 'nominal; same value as lib/waveOptics.ts Z0',
  },
  {
    name: 'gravitationalConstant', symbol: 'G', value: 6.67430e-11,
    dimension: makeDimension({ M: -1, L: 3, T: -2 }),
    note: 'CODATA 2018; held here for the N-body rows (C2) whose physical form needs it',
  },
]);

const CONSTANT_BY_NAME = new Map<string, PhysicalConstant>(
  PHYSICAL_CONSTANTS.map((c) => [c.name, c]),
);

export function physicalConstant(name: string): PhysicalConstant | null {
  return CONSTANT_BY_NAME.get(name) ?? null;
}

// ----------------------------------------------------------------------
// (iv) The scene-scale declaration: what one scene unit is,
// in SI. lengthM is the design's representative length (for
// example: the domain spans N scene units and represents
// domainSizeM metres, so lengthM = domainSizeM / N — see
// declareDomainSceneScale). The product's solvers already
// count time in seconds, so timeS defaults to 1; massKg
// defaults to 1 (the SI identity) and a scene whose mass
// unit is a reference body declares that body's mass in kg
// (the DEM declaration in lib/gpgpuGrainsUnits.ts is the
// scene-unit form of the same idea).
// ----------------------------------------------------------------------

export interface SceneScale {
  /** SI metres per one scene length unit. */
  lengthM: number;
  /** SI seconds per one scene time unit. */
  timeS: number;
  /** SI kilograms per one scene mass unit. */
  massKg: number;
  /** SI kelvin per one scene temperature unit. */
  temperatureK: number;
}

export type SceneScaleResult =
  | { ok: true; scale: SceneScale }
  | { ok: false; reason: string };

function checkScaleField(
  field: string,
  value: number,
): string | null {
  if (!Number.isFinite(value) || value <= 0) {
    return `physicalUnits: scene scale ${field} must be a finite positive number, got ${value}`;
  }
  return null;
}

export function declareSceneScale(input: {
  lengthM: number;
  timeS?: number;
  massKg?: number;
  temperatureK?: number;
}): SceneScaleResult {
  const scale: SceneScale = {
    lengthM: input.lengthM,
    timeS: input.timeS ?? 1,
    massKg: input.massKg ?? 1,
    temperatureK: input.temperatureK ?? 1,
  };
  for (const field of ['lengthM', 'timeS', 'massKg', 'temperatureK'] as const) {
    const problem = checkScaleField(field, scale[field]);
    if (problem) return { ok: false, reason: problem };
  }
  return { ok: true, scale: Object.freeze(scale) };
}

/** The design's representative-length example: a domain of
 *  `spanUnits` scene units representing `domainSizeM`
 *  metres, so one scene length unit is domainSizeM /
 *  spanUnits metres. */
export function declareDomainSceneScale(input: {
  domainSizeM: number;
  spanUnits: number;
  timeS?: number;
  massKg?: number;
  temperatureK?: number;
}): SceneScaleResult {
  if (!Number.isFinite(input.spanUnits) || input.spanUnits <= 0) {
    return {
      ok: false,
      reason: `physicalUnits: scene scale spanUnits must be a finite positive number, got ${input.spanUnits}`,
    };
  }
  if (!Number.isFinite(input.domainSizeM) || input.domainSizeM <= 0) {
    return {
      ok: false,
      reason: `physicalUnits: scene scale domainSizeM must be a finite positive number, got ${input.domainSizeM}`,
    };
  }
  return declareSceneScale({
    lengthM: input.domainSizeM / input.spanUnits,
    timeS: input.timeS,
    massKg: input.massKg,
    temperatureK: input.temperatureK,
  });
}

// ----------------------------------------------------------------------
// (v) Conversion. A quantity is { value, unit }; the caller
// states the dimension it expects (the mapping table below
// is where that expectation is fixed per quantity). The
// layer refuses — with a reason — an unknown unit, a unit
// whose dimension is not the expected one, and a
// non-finite value. Current (I) carries no scene scale:
// electromagnetic quantities convert at a scale factor of
// 1 for I (documented here; no scene quantity in the
// product scales current today).
// ----------------------------------------------------------------------

export type QuantityResult =
  | { ok: true; value: number }
  | { ok: false; reason: string };

/** The SI value of one scene unit of the given dimension. */
export function sceneScaleFactor(
  scale: SceneScale,
  dimension: PhysicalDimension,
): number {
  return Math.pow(scale.lengthM, dimension.L)
    * Math.pow(scale.massKg, dimension.M)
    * Math.pow(scale.timeS, dimension.T)
    * Math.pow(scale.temperatureK, dimension.TH);
}

export function quantityToSI(
  value: number,
  unitName: string,
): QuantityResult {
  const unit = unitByName(unitName);
  if (!unit) {
    return { ok: false, reason: `physicalUnits: unknown unit '${unitName}'` };
  }
  if (!Number.isFinite(value)) {
    return { ok: false, reason: `physicalUnits: value must be finite, got ${value}` };
  }
  return { ok: true, value: value * unit.toSI };
}

/** Physical quantity → the scene (dimensionless) value. */
export function quantityToSceneValue(
  input: { value: number; unit: string },
  expected: PhysicalDimension,
  scale: SceneScale,
): QuantityResult {
  const unit = unitByName(input.unit);
  if (!unit) {
    return { ok: false, reason: `physicalUnits: unknown unit '${input.unit}'` };
  }
  if (!dimensionEquals(unit.dimension, expected)) {
    return {
      ok: false,
      reason: `physicalUnits: dimension mismatch — unit '${input.unit}' has dimension ${formatDimension(unit.dimension)}, expected ${formatDimension(expected)}`,
    };
  }
  if (!Number.isFinite(input.value)) {
    return { ok: false, reason: `physicalUnits: value must be finite, got ${input.value}` };
  }
  return {
    ok: true,
    value: (input.value * unit.toSI) / sceneScaleFactor(scale, expected),
  };
}

/** The scene (dimensionless) value → a physical quantity. */
export function quantityFromSceneValue(
  sceneValue: number,
  unitName: string,
  expected: PhysicalDimension,
  scale: SceneScale,
): QuantityResult {
  const unit = unitByName(unitName);
  if (!unit) {
    return { ok: false, reason: `physicalUnits: unknown unit '${unitName}'` };
  }
  if (!dimensionEquals(unit.dimension, expected)) {
    return {
      ok: false,
      reason: `physicalUnits: dimension mismatch — unit '${unitName}' has dimension ${formatDimension(unit.dimension)}, expected ${formatDimension(expected)}`,
    };
  }
  if (!Number.isFinite(sceneValue)) {
    return { ok: false, reason: `physicalUnits: value must be finite, got ${sceneValue}` };
  }
  return {
    ok: true,
    value: (sceneValue * sceneScaleFactor(scale, expected)) / unit.toSI,
  };
}

/** A physical constant → its scene value under a declaration. */
export function constantToSceneValue(
  name: string,
  scale: SceneScale,
): QuantityResult {
  const constant = physicalConstant(name);
  if (!constant) {
    return { ok: false, reason: `physicalUnits: unknown constant '${name}'` };
  }
  return {
    ok: true,
    value: constant.value / sceneScaleFactor(scale, constant.dimension),
  };
}

// ----------------------------------------------------------------------
// (vi) The mapping table — fixed here as data (the design
// asks for the table to be fixed as a document; keeping it
// in the module makes it testable, and the dedicated test
// pins its shape). `mapped` rows name the physical quantity
// the layer converts and the dimension it must carry.
// `out-of-scope` rows name inputs the layer deliberately
// does NOT convert, with the reason.
// ----------------------------------------------------------------------

export interface PhysicalMappingRow {
  /** The quantity / input this row is about. */
  target: string;
  status: 'mapped' | 'out-of-scope';
  /** The dimension a mapped quantity must carry; null when out of scope. */
  dimension: PhysicalDimension | null;
  note: string;
}

export const PHYSICAL_MAPPING_TABLE: readonly PhysicalMappingRow[] = Object.freeze([
  {
    target: 'length', status: 'mapped', dimension: DIM_LENGTH,
    note: 'scene positions / domain size, via the declared representative length',
  },
  {
    target: 'time', status: 'mapped', dimension: DIM_TIME,
    note: 'durations and timesteps; the product counts seconds, so timeS is usually 1',
  },
  {
    target: 'mass', status: 'mapped', dimension: DIM_MASS,
    note: 'body masses, via the declared mass unit (e.g. a reference body)',
  },
  {
    target: 'velocity', status: 'mapped', dimension: DIM_VELOCITY,
    note: 'physical inflow / initial velocities',
  },
  {
    target: 'acceleration (incl. gravity)', status: 'mapped', dimension: DIM_ACCELERATION,
    note: 'gravity enters through the constants table (standardGravity), not as a solver-embedded number',
  },
  {
    target: 'density', status: 'mapped', dimension: DIM_DENSITY,
    note: 'material density (物性値) in kg/m^3 or g/cm^3',
  },
  {
    target: 'force', status: 'mapped', dimension: DIM_FORCE,
    note: 'physical force magnitudes',
  },
  {
    target: 'energy', status: 'mapped', dimension: DIM_ENERGY,
    note: 'energies, incl. potential parameters stated in joules',
  },
  {
    target: 'pressure', status: 'mapped', dimension: DIM_PRESSURE,
    note: 'material pressure / bulk quantities stated in pascal',
  },
  {
    target: 'temperature', status: 'mapped', dimension: DIM_TEMPERATURE,
    note: 'absolute temperature in kelvin (thermal rows)',
  },
  {
    target: 'DEM constants and plan quantities (lib/gpgpuGrainsUnits.ts)',
    status: 'mapped', dimension: null,
    note: 'their dimensions are declared in GRAINS_DEM_DIMENSIONS in this same notation; the dedicated test pins that every declared dimension parses and round-trips through this module unchanged',
  },
  {
    target: 'config keys (the dimensionless key system as a whole)',
    status: 'out-of-scope', dimension: null,
    note: 'keys are normalised artistic parameters whose physical meaning is not unique — e.g. gpgpuGravity is a gravity SCALE (default 0.2), not an acceleration. The design (§B-3 / §4) names such keys out of scope instead of forcing units onto them',
  },
  {
    target: 'solver-embedded constants (LIQUID_GRAVITY, OCEAN_GRAVITY, bake defaults)',
    status: 'out-of-scope', dimension: null,
    note: 'existing numbers stay exactly as they are in this unit; adopting the constants table inside a solver is a later opt-in step',
  },
]);

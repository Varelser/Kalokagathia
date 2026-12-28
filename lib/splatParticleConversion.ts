/**
 * Splat -> particle conversion (U7-3 S9, #510).
 *
 * Converts a set of ingested 3DGS splats (lib/gaussianSplatIngest.ts
 * / lib/gaussianSplatStream.ts output, the SplatColumns payloads)
 * into particles the product's normal path can handle: an
 * attribute point cloud (lib/attrPointCloud.ts) — the table form
 * the attribute foundation reads per particle and the morph bake
 * targets, persisted by the attr-cloud store as a table.
 *
 * The conversion follows the U7-3 common contract
 * (lib/pointCloudContract.ts, fixed by S1 #508): the caller
 * supplies provenance (no provenance, no conversion), the
 * conversion mints an asset identity, and the input-side
 * coordinate declaration is preserved in the record even when
 * the points are converted to the product convention.
 *
 * Conversion shape (brief-u73-s9-20261225 §3, determination
 * H-2 / H-3 / H-4):
 * - BOTH a centre particle per splat AND surface samples on
 *   the splat's ellipsoid. One without the other is not a
 *   completed conversion.
 * - Surface sample counts are proportional to the splat's
 *   spread: the ellipsoid surface area (Knud Thomsen
 *   approximation) relative to the set's mean area, scaled by
 *   a base count and clamped. Placement is a deterministic
 *   Fibonacci sphere rotated by the splat's quaternion — no
 *   randomness, so a conversion is reproducible byte for byte.
 * - Every particle carries its birth: the columns birthKind
 *   (0 = centre birth, 1 = surface birth) and birthSplat (the
 *   source splat's index), under the conversion's asset
 *   identity. Converted particles are therefore identifiable
 *   as new births of THIS conversion, not merely "an array
 *   was produced" (determination §3).
 * - Attributes are mapped or not mapped per attribute, and
 *   the record says which, with the loss stated either way
 *   (see SplatAttributeConversionRecord). Nothing is dropped
 *   silently.
 * - Capacity: the particle table is capped at the product
 *   table limit (DATA_TABLE_MAX_ROWS). When a conversion
 *   would exceed it, the default is REJECTION with the reason
 *   stated (determination H-4); thinning happens only when
 *   the caller explicitly selects it, and is then recorded.
 *
 * MPM material particles are NOT a conversion target here
 * (determination H-2): the connection to MPM belongs to the
 * U5-1 design side.
 */

import type { SplatColumns } from './gpgpuSplatColumns';
import { DATA_TABLE_MAX_ROWS, type DataTable } from './dataTable';
import { parseAttrPointCloud, type AttrPointCloud } from './attrPointCloud';
import {
  mintPointCloudAssetId,
  nextPointCloudRevision,
  pointCloudAxisMap,
  pointCloudUnitToMetres,
  PRODUCT_COORDINATE_DECLARATION,
  type PointCloudAssetIdentity,
  type PointCloudCoordinateDeclaration,
  type PointCloudIssue,
  type PointCloudProvenance,
} from './pointCloudContract';

/** The particle cap: the product table limit the attr cloud
 *  is built on. A conversion never produces more rows. */
export const SPLAT_PARTICLE_MAX_PARTICLES = DATA_TABLE_MAX_ROWS;

/** birthKind column values. */
export const SPLAT_PARTICLE_BIRTH_CENTER = 0;
export const SPLAT_PARTICLE_BIRTH_SURFACE = 1;

/** The particle table's columns, in order. x/y/z and
 *  colorR/colorG/colorB follow the attr-cloud conventions
 *  (positions; RAW colour values); the rest are named
 *  per-particle attributes the attribute foundation can read
 *  by name. birthKind / birthSplat are the birth identity. */
export const SPLAT_PARTICLE_COLUMNS: readonly string[] = [
  'x', 'y', 'z',
  'colorR', 'colorG', 'colorB',
  'opacity',
  'scaleX', 'scaleY', 'scaleZ',
  'quatX', 'quatY', 'quatZ', 'quatW',
  'birthKind', 'birthSplat',
];

/** Default surface samples for a splat of mean area. */
export const SPLAT_PARTICLE_SURFACE_BASE_SAMPLES = 8;
/** Per-splat surface sample ceiling. */
export const SPLAT_PARTICLE_SURFACE_MAX_SAMPLES = 64;

export interface SplatParticleConversionOptions {
  /** Provenance of the source splat asset (contract item 3).
   *  Mandatory: without a file name and a source, no
   *  conversion is created. */
  provenance: { fileName: string; source: string };
  /** Conversion instant (defaults to now). Recorded as the
   *  provenance timestamp and used for the asset id's date. */
  convertedAt?: Date;
  /** Asset-id sequence (defaults to the contract counter). */
  sequence?: number;
  /** Previous revision of a known asset, when re-converting. */
  previousRevision?: number;
  /** Whether the content changed vs the previous revision. */
  contentChanged?: boolean;
  /** The input-side coordinate declaration of the splat set
   *  (defaults to the product convention — the convention the
   *  product's splat path consumes files in). Preserved in
   *  the record even when converted. */
  declaredCoordinates?: PointCloudCoordinateDeclaration;
  /** Surface samples for a splat of mean area (default 8). */
  surfaceBaseSamples?: number;
  /** Per-splat surface sample ceiling (default 64). */
  surfaceMaxSamples?: number;
  /** Explicit caller-selected thinning when the conversion
   *  would exceed the particle cap (default false = reject,
   *  determination H-4). */
  allowThinning?: boolean;
}

/** One attribute's conversion record (brief §3): whether the
 *  source carried it, whether it is mapped onto the
 *  particles, where it lands, and what is lost — stated in
 *  every case, never silent. */
export interface SplatAttributeConversionRecord {
  attribute: 'color' | 'sphericalHarmonics' | 'opacity' | 'scale' | 'rotation';
  /** Whether the source set carried this attribute. */
  present: boolean;
  /** Whether it is mapped onto the converted particles. */
  mapped: boolean;
  /** The particle table columns it lands in, when mapped. */
  columns: string[];
  /** What is lost in the conversion (or that nothing is). */
  loss: string;
}

export interface SplatParticleConversion {
  identity: PointCloudAssetIdentity;
  provenance: PointCloudProvenance;
  /** The input-side declaration, as declared (contract
   *  item 4: preserved even after conversion). */
  declaredCoordinates: PointCloudCoordinateDeclaration;
  sourceSplatCount: number;
  centerCount: number;
  surfaceCount: number;
  particleCount: number;
  /** The particle set in table form (the attr-cloud store's
   *  persistence form). */
  table: DataTable;
  /** The particle set as an attribute point cloud, built
   *  through the product's own parse path — the form the
   *  render / save / restore path handles. */
  cloud: AttrPointCloud;
  attributeRecords: SplatAttributeConversionRecord[];
  /** The surface density rule, as applied. */
  surfaceSampling: {
    rule: string;
    baseSamples: number;
    maxSamples: number;
    meanArea: number;
  };
  issues: PointCloudIssue[];
}

export type SplatParticleConversionResult =
  | { status: 'converted'; conversion: SplatParticleConversion }
  | { status: 'rejected'; error: string; issues: PointCloudIssue[] };

/* ---------------- ellipsoid geometry ---------------- */

/** Ellipsoid surface area, Knud Thomsen approximation. */
function ellipsoidSurfaceArea(a: number, b: number, c: number): number {
  const p = 1.6075;
  const ab = Math.pow(a * b, p);
  const ac = Math.pow(a * c, p);
  const bc = Math.pow(b * c, p);
  return 4 * Math.PI * Math.pow((ab + ac + bc) / 3, 1 / p);
}

/** Rotate a vector by a quaternion (x, y, z, w). The
 *  quaternion is used as stored; ingest normalises it. */
function rotateByQuat(
  qx: number, qy: number, qz: number, qw: number,
  x: number, y: number, z: number,
): [number, number, number] {
  // v' = v + 2 * q_vec x (q_vec x v + w * v)
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [
    x + qw * tx + (qy * tz - qz * ty),
    y + qw * ty + (qz * tx - qx * tz),
    z + qw * tz + (qx * ty - qy * tx),
  ];
}

/** Deterministic Fibonacci-sphere direction k of n. */
function fibonacciDirection(k: number, n: number): [number, number, number] {
  const y = 1 - ((2 * k + 1) / n);
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const phi = k * 2.39996322972865332; // golden angle
  return [r * Math.cos(phi), y, r * Math.sin(phi)];
}

/* ---------------- coordinate conversion ---------------- */

interface AxisTransform {
  map: readonly [number, number, number, number, number, number];
  unitScale: number;
  /** Determinant of the axis permutation+sign matrix. */
  determinant: number;
}

function buildAxisTransform(decl: PointCloudCoordinateDeclaration, issues: PointCloudIssue[]): AxisTransform {
  const map = pointCloudAxisMap(decl);
  let unitScale = pointCloudUnitToMetres(decl.unit);
  if (unitScale === null) {
    unitScale = 1;
    issues.push({
      kind: 'supplemented',
      message: `coordinate unit '${decl.unit}' cannot be converted to metres; values are carried unscaled`,
    });
  }
  // The matrix rows: out_i = sign_i * in[src_i]. Determinant
  // = (product of signs) * sign of the permutation (srcX, srcY, srcZ).
  const perm = [map[0], map[2], map[4]];
  const inversions = (perm[0] > perm[1] ? 1 : 0) + (perm[0] > perm[2] ? 1 : 0) + (perm[1] > perm[2] ? 1 : 0);
  const permSign = inversions % 2 === 0 ? 1 : -1;
  const determinant = map[1] * map[3] * map[5] * permSign;
  return { map, unitScale, determinant };
}

function transformPoint(t: AxisTransform, x: number, y: number, z: number): [number, number, number] {
  const v = [x, y, z];
  return [
    t.map[1] * v[t.map[0]] * t.unitScale,
    t.map[3] * v[t.map[2]] * t.unitScale,
    t.map[5] * v[t.map[4]] * t.unitScale,
  ];
}

function transformScales(t: AxisTransform, a: number, b: number, c: number): [number, number, number] {
  const v = [a, b, c];
  return [
    v[t.map[0]] * t.unitScale,
    v[t.map[2]] * t.unitScale,
    v[t.map[4]] * t.unitScale,
  ];
}

/** Quaternion of the axis matrix (proper rotations only). */
function axisMatrixQuat(t: AxisTransform): [number, number, number, number] {
  const m = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const rows: [number, number][] = [[t.map[0], t.map[1]], [t.map[2], t.map[3]], [t.map[4], t.map[5]]];
  rows.forEach(([src, sign], i) => { m[i][src] = sign; });
  const trace = m[0][0] + m[1][1] + m[2][2];
  let x: number, y: number, z: number, w: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = s / 4;
    x = (m[2][1] - m[1][2]) / s;
    y = (m[0][2] - m[2][0]) / s;
    z = (m[1][0] - m[0][1]) / s;
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2;
    w = (m[2][1] - m[1][2]) / s;
    x = s / 4;
    y = (m[0][1] + m[1][0]) / s;
    z = (m[0][2] + m[2][0]) / s;
  } else if (m[1][1] > m[2][2]) {
    const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2;
    w = (m[0][2] - m[2][0]) / s;
    x = (m[0][1] + m[1][0]) / s;
    y = s / 4;
    z = (m[1][2] + m[2][1]) / s;
  } else {
    const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2;
    w = (m[1][0] - m[0][1]) / s;
    x = (m[0][2] + m[2][0]) / s;
    y = (m[1][2] + m[2][1]) / s;
    z = s / 4;
  }
  return [x, y, z, w];
}

function quatMultiply(
  a: [number, number, number, number],
  b: [number, number, number, number],
): [number, number, number, number] {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/* ---------------- the conversion ---------------- */

export function convertSplatColumnsToParticles(
  splats: SplatColumns,
  options: SplatParticleConversionOptions,
): SplatParticleConversionResult {
  const issues: PointCloudIssue[] = [];
  const reject = (error: string): SplatParticleConversionResult => ({ status: 'rejected', error, issues });

  if (!options || !options.provenance
    || typeof options.provenance.fileName !== 'string' || options.provenance.fileName.trim() === ''
    || typeof options.provenance.source !== 'string' || options.provenance.source.trim() === '') {
    return reject('provenance (file name and acquisition source) is mandatory: a conversion without provenance is never created (common contract item 3)');
  }
  if (!splats || !Number.isInteger(splats.count) || splats.count <= 0) {
    return reject('the splat set is empty: there is nothing to convert');
  }
  const count = splats.count;
  const baseSamples = options.surfaceBaseSamples ?? SPLAT_PARTICLE_SURFACE_BASE_SAMPLES;
  const maxSamples = options.surfaceMaxSamples ?? SPLAT_PARTICLE_SURFACE_MAX_SAMPLES;
  if (!Number.isFinite(baseSamples) || baseSamples < 0 || !Number.isFinite(maxSamples) || maxSamples < 0) {
    return reject('surface sampling counts must be finite and non-negative');
  }

  const declared: PointCloudCoordinateDeclaration = options.declaredCoordinates
    ? { ...options.declaredCoordinates }
    : { ...PRODUCT_COORDINATE_DECLARATION };
  if (!options.declaredCoordinates) {
    issues.push({
      kind: 'supplemented',
      message: 'no coordinate declaration was supplied; the product convention (right-handed, Y-up, metres) is assumed, as the product splat path consumes files in it',
    });
  }
  const transform = buildAxisTransform(declared, issues);
  const isProductFrame = transform.map.every((v, i) => v === [0, 1, 1, 1, 2, 1][i]) && transform.unitScale === 1;

  // --- surface sample counts (proportional to spread) ---
  const areas = new Float64Array(count);
  let areaSum = 0;
  for (let i = 0; i < count; i++) {
    const a = splats.paramData[i * 4];
    const b = splats.paramData[i * 4 + 1];
    const c = splats.paramData[i * 4 + 2];
    areas[i] = ellipsoidSurfaceArea(a, b, c);
    areaSum += areas[i];
  }
  const meanArea = areaSum / count;
  const rawCounts = new Int32Array(count);
  let surfaceTotal = 0;
  for (let i = 0; i < count; i++) {
    const a = splats.paramData[i * 4];
    const b = splats.paramData[i * 4 + 1];
    const c = splats.paramData[i * 4 + 2];
    const extent = Math.max(a, b, c);
    let n = 0;
    if (extent > 0) {
      if (areas[i] > 0 && meanArea > 0) {
        n = Math.min(maxSamples, Math.max(1, Math.round(baseSamples * (areas[i] / meanArea))));
      } else {
        // Degenerate ellipsoid (a needle: zero area, nonzero
        // extent): the proportional rule has no area to read,
        // so the base count applies.
        n = Math.min(baseSamples, maxSamples);
      }
    }
    rawCounts[i] = n;
    surfaceTotal += n;
  }

  // --- capacity (determination H-4: reject by default) ---
  const projected = count + surfaceTotal;
  let thinFactor = 1;
  if (projected > SPLAT_PARTICLE_MAX_PARTICLES) {
    if (!options.allowThinning) {
      issues.push({
        kind: 'unsupported',
        message: `conversion would produce ${projected} particles (centres ${count} + surface ${surfaceTotal}), over the product table limit of ${SPLAT_PARTICLE_MAX_PARTICLES}`,
      });
      return reject(
        `capacity exceeded: ${projected} particles over the limit of ${SPLAT_PARTICLE_MAX_PARTICLES}; thinning is applied only when the caller explicitly selects it (determination H-4)`,
      );
    }
    thinFactor = surfaceTotal > 0 ? (SPLAT_PARTICLE_MAX_PARTICLES - count) / surfaceTotal : 1;
    if (thinFactor < 0) {
      return reject(`capacity exceeded: ${count} centre particles alone are over the limit of ${SPLAT_PARTICLE_MAX_PARTICLES}`);
    }
    issues.push({
      kind: 'supplemented',
      message: `caller-selected thinning applied: surface samples scaled by ${thinFactor.toFixed(4)} so the total fits the limit of ${SPLAT_PARTICLE_MAX_PARTICLES}`,
    });
  }
  const sampleCounts = new Int32Array(count);
  let surfaceCount = 0;
  for (let i = 0; i < count; i++) {
    sampleCounts[i] = thinFactor < 1 ? Math.floor(rawCounts[i] * thinFactor) : rawCounts[i];
    surfaceCount += sampleCounts[i];
  }

  // --- orientation handling under the declaration ---
  // A proper axis rotation converts the quaternion with the
  // points; a handedness-changing declaration cannot be
  // carried by a quaternion, so the orientation is then
  // carried in the source frame and the loss is recorded.
  const orientationConverted = transform.determinant > 0;
  const axisQuat = orientationConverted && !isProductFrame ? axisMatrixQuat(transform) : null;

  // --- build the particle table ---
  const columns = [...SPLAT_PARTICLE_COLUMNS];
  const rows: (number | null)[][] = [];
  const pushParticle = (
    position: [number, number, number],
    color: [number, number, number],
    opacity: number,
    scales: [number, number, number],
    quat: [number, number, number, number],
    birthKind: number,
    birthSplat: number,
  ) => {
    rows.push([
      position[0], position[1], position[2],
      color[0], color[1], color[2],
      opacity,
      scales[0], scales[1], scales[2],
      quat[0], quat[1], quat[2], quat[3],
      birthKind, birthSplat,
    ]);
  };

  for (let i = 0; i < count; i++) {
    const cx = splats.centerData[i * 4];
    const cy = splats.centerData[i * 4 + 1];
    const cz = splats.centerData[i * 4 + 2];
    const sa = splats.paramData[i * 4];
    const sb = splats.paramData[i * 4 + 1];
    const sc = splats.paramData[i * 4 + 2];
    const opacity = splats.paramData[i * 4 + 3];
    const color: [number, number, number] = [
      splats.colorData[i * 4], splats.colorData[i * 4 + 1], splats.colorData[i * 4 + 2],
    ];
    let quat: [number, number, number, number] = [
      splats.rotData[i * 4], splats.rotData[i * 4 + 1], splats.rotData[i * 4 + 2], splats.rotData[i * 4 + 3],
    ];
    if (axisQuat) {
      const inv: [number, number, number, number] = [-axisQuat[0], -axisQuat[1], -axisQuat[2], axisQuat[3]];
      quat = quatMultiply(quatMultiply(axisQuat, quat), inv);
    }
    const center = transformPoint(transform, cx, cy, cz);
    const scales = transformScales(transform, sa, sb, sc);
    pushParticle(center, color, opacity, scales, quat, SPLAT_PARTICLE_BIRTH_CENTER, i);

    const n = sampleCounts[i];
    const q0 = quat0(splats, i);
    for (let k = 0; k < n; k++) {
      const d = fibonacciDirection(k, n);
      const local: [number, number, number] = [sa * d[0], sb * d[1], sc * d[2]];
      const rotated = rotateByQuat(q0[0], q0[1], q0[2], q0[3], local[0], local[1], local[2]);
      const point = transformPoint(transform, cx + rotated[0], cy + rotated[1], cz + rotated[2]);
      pushParticle(point, color, opacity, scales, quat, SPLAT_PARTICLE_BIRTH_SURFACE, i);
    }
  }

  const mins = columns.map(() => Infinity);
  const maxs = columns.map(() => -Infinity);
  for (const row of rows) {
    row.forEach((value, j) => {
      if (value === null) return;
      if (value < mins[j]) mins[j] = value;
      if (value > maxs[j]) maxs[j] = value;
    });
  }
  const table: DataTable = {
    columns,
    rows,
    mins: mins.map((v) => (Number.isFinite(v) ? v : 0)),
    maxs: maxs.map((v) => (Number.isFinite(v) ? v : 0)),
  };

  // The product's own parse path builds the cloud the render
  // / save / restore path handles. JSON text is the table's
  // transport form (the attr-cloud store persists the same
  // table as JSON); number formatting round-trips exactly.
  const cloud = parseAttrPointCloud(JSON.stringify([columns, ...rows]), 0);
  if (!cloud) {
    return reject('the converted table was not accepted by the product point-cloud path');
  }

  // --- per-attribute record (brief §3: never silent) ---
  const hasSh = splats.hasShY || splats.hasSh1 || splats.sh1Data !== null || splats.shRestData !== null || splats.shDegree > 0;
  const attributeRecords: SplatAttributeConversionRecord[] = [
    {
      attribute: 'color',
      present: true,
      mapped: true,
      columns: ['colorR', 'colorG', 'colorB'],
      loss: splats.hasColor
        ? 'none: the DC colour is carried raw, per particle (surface particles inherit their parent splat\u2019s colour)'
        : 'the source carried no authored colour columns; the payload default colour (1, 1, 1) is carried',
    },
    {
      attribute: 'sphericalHarmonics',
      present: hasSh,
      mapped: false,
      columns: [],
      loss: hasSh
        ? 'not carried: a particle holds one fixed RGB colour and the product particle path has no view-dependent colour evaluation, so the SH coefficients (shY / degree 1 / bands 2-3, as present) and the view-dependent colour change they encode are lost; the DC colour is carried (see color)'
        : 'the source carries no SH coefficients; nothing is lost',
    },
    {
      attribute: 'opacity',
      present: true,
      mapped: true,
      columns: ['opacity'],
      loss: 'none: carried per particle (surface particles inherit their parent splat\u2019s opacity)',
    },
    {
      attribute: 'scale',
      present: true,
      mapped: true,
      columns: ['scaleX', 'scaleY', 'scaleZ'],
      loss: 'none for centre particles: the splat\u2019s per-axis spread is carried. Surface particles carry their parent splat\u2019s spread (the ellipsoid they were sampled from); a surface point has no spread of its own',
    },
    {
      attribute: 'rotation',
      present: true,
      mapped: true,
      columns: ['quatX', 'quatY', 'quatZ', 'quatW'],
      loss: orientationConverted
        ? 'none: the splat orientation is carried per particle (surface particles inherit their parent splat\u2019s orientation)'
        : 'the declared coordinate convention changes handedness, which a quaternion cannot represent: positions and scales are converted, but the orientation values are carried in the source frame and must not be read as product-frame orientations',
    },
  ];

  const convertedAt = options.convertedAt ?? new Date();
  const identity: PointCloudAssetIdentity = {
    assetId: mintPointCloudAssetId(convertedAt, options.sequence),
    revision: nextPointCloudRevision(options.previousRevision, options.contentChanged ?? true),
  };
  const provenance: PointCloudProvenance = {
    fileName: options.provenance.fileName,
    source: options.provenance.source,
    ingestedAt: convertedAt.toISOString(),
  };

  return {
    status: 'converted',
    conversion: {
      identity,
      provenance,
      declaredCoordinates: declared,
      sourceSplatCount: count,
      centerCount: count,
      surfaceCount,
      particleCount: rows.length,
      table,
      cloud,
      attributeRecords,
      surfaceSampling: {
        rule: 'per-splat surface samples proportional to ellipsoid surface area (Knud Thomsen) relative to the set mean area: n = clamp(round(base * area / meanArea), 1, max) for splats with area > 0; degenerate (zero-area, nonzero-extent) splats take the base count; zero-extent splats take none. Placement is a deterministic Fibonacci sphere rotated by the splat quaternion',
        baseSamples: baseSamples,
        maxSamples,
        meanArea,
      },
      issues,
    },
  };
}

/** The raw quaternion of splat i (source frame). */
function quat0(splats: SplatColumns, i: number): [number, number, number, number] {
  return [
    splats.rotData[i * 4], splats.rotData[i * 4 + 1], splats.rotData[i * 4 + 2], splats.rotData[i * 4 + 3],
  ];
}

/**
 * Observe the birth of one converted particle (determination
 * §3: a birth is established by an observation that
 * identifies it as a new birth, not by the conversion having
 * run). Returns the birth kind and the source splat index,
 * or null when the row carries no birth identity (a table
 * that did not come out of this conversion).
 */
export function splatParticleBirth(
  table: DataTable,
  particleIndex: number,
): { kind: 'center' | 'surface'; splatIndex: number } | null {
  const kindCol = table.columns.indexOf('birthKind');
  const splatCol = table.columns.indexOf('birthSplat');
  if (kindCol < 0 || splatCol < 0) return null;
  const row = table.rows[particleIndex];
  if (!row) return null;
  const kind = row[kindCol];
  const splat = row[splatCol];
  if (kind !== SPLAT_PARTICLE_BIRTH_CENTER && kind !== SPLAT_PARTICLE_BIRTH_SURFACE) return null;
  if (typeof splat !== 'number' || !Number.isInteger(splat) || splat < 0) return null;
  return { kind: kind === SPLAT_PARTICLE_BIRTH_CENTER ? 'center' : 'surface', splatIndex: splat };
}

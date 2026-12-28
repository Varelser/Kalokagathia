/**
 * Point cloud common contract (U7-3 S1, #508 — the 先行部分).
 *
 * The shared contract that the U7-3 units S1 (ingest), S9, S8
 * and S7 all build on, fixed by brief-u73-s1-20261225 §1. It is
 * deliberately a pure-types-and-helpers module: the readers
 * live in lib/pointCloudIngest.ts and lib/lazDecode.ts, and
 * every ingested cloud carries the shapes defined here.
 *
 * The six contract items:
 * 1. Asset ID — assigned at ingest time, the string form is
 *    "ingest date (YYYYMMDD) + sequence". Re-ingesting the
 *    same file always mints a NEW id.
 * 2. Revision (確定版) — an integer version. Each ingest
 *    starts at 1; an ingest whose content changed bumps it
 *    by 1 (the caller supplies the previous revision when it
 *    re-ingests a known asset; see nextRevision).
 * 3. Provenance (来歴) — original file name, acquisition
 *    source and ingest timestamp are ALWAYS recorded. An
 *    asset without provenance is never created: the ingest
 *    entry point rejects an empty file name or source.
 * 4. Coordinate convention — the product side is right-handed,
 *    Y-up, metres. An input-side declaration (axes / origin /
 *    unit) is preserved in the record even after the points
 *    are converted to the product convention.
 * 5. Attribute kinds — number (float) / color (RGB) / normal
 *    (3-component vector) / intensity (float) are the basic
 *    four. Anything else is kept as a named numeric attribute;
 *    an attribute whose meaning is not understood is kept,
 *    marked 'unknown', never dropped.
 * 6. Missing values — a missing value is NEVER filled with 0.
 *    It is held as NaN (the dedicated "no value" mark in the
 *    value arrays) and counted per attribute. Problems are
 *    reported in four distinguished kinds — missing / invalid
 *    / unsupported / supplemented — see PointCloudIssue.
 */

/** Provenance: where this asset came from. All three fields
 *  are mandatory; the ingest entry point refuses to create an
 *  asset without them (contract item 3). */
export interface PointCloudProvenance {
  /** Original file name as supplied by the caller. */
  fileName: string;
  /** Acquisition source (where the file was obtained from),
   *  as declared by the caller. */
  source: string;
  /** Ingest timestamp, ISO 8601 string. */
  ingestedAt: string;
}

/** Asset identity: the minted id plus the revision counter
 *  (contract items 1 and 2). */
export interface PointCloudAssetIdentity {
  assetId: string;
  revision: number;
}

let ingestSequence = 0;

/** Format the ingest date part of an asset id (YYYYMMDD, in
 *  the date's local calendar fields). */
export function pointCloudAssetDateStamp(date: Date): string {
  const y = date.getFullYear().toString().padStart(4, '0');
  const m = (date.getMonth() + 1).toString().padStart(2, '0');
  const d = date.getDate().toString().padStart(2, '0');
  return `${y}${m}${d}`;
}

/**
 * Mint a new asset id (contract item 1): ingest date +
 * sequence. The sequence defaults to a module-level counter
 * that increments on every mint, so two ingests in the same
 * process never share an id; a caller that runs its own
 * sequence (e.g. persisted across sessions) may pass it
 * explicitly. Re-ingesting the same file mints a new id —
 * that is the contract, not an accident.
 */
export function mintPointCloudAssetId(date: Date, sequence?: number): string {
  const seq = sequence === undefined ? ++ingestSequence : sequence;
  return `${pointCloudAssetDateStamp(date)}-${String(seq).padStart(4, '0')}`;
}

/**
 * The revision for an ingest (contract item 2): a first
 * ingest of an asset is revision 1. When the caller re-ingests
 * a known asset, it passes the previous revision and whether
 * the content changed: changed content bumps by 1, unchanged
 * content keeps the previous revision.
 */
export function nextPointCloudRevision(previousRevision: number | undefined, contentChanged: boolean): number {
  if (previousRevision === undefined) return 1;
  return contentChanged ? previousRevision + 1 : previousRevision;
}

/** Which axis points up in a coordinate declaration. */
export type PointCloudUpAxis = 'x' | 'y' | 'z';
export type PointCloudHandedness = 'right' | 'left';

/**
 * A coordinate declaration (contract item 4): the axis
 * convention, handedness and unit of a point set AS DECLARED
 * by its source. The declaration of the input is preserved in
 * the ingested record even after conversion; the product
 * convention is PRODUCT_COORDINATE_DECLARATION.
 */
export interface PointCloudCoordinateDeclaration {
  upAxis: PointCloudUpAxis;
  handedness: PointCloudHandedness;
  /** Unit of the coordinate values: 'm', 'cm', 'mm', 'ft',
   *  'us-ft', or 'unspecified' when the source declares none. */
  unit: string;
  /** Free-form note (e.g. where the declaration came from:
   *  a PLY comment, the LAS convention, the caller). */
  note?: string;
}

/** The product-side coordinate convention: right-handed,
 *  Y-up, metres (contract item 4). */
export const PRODUCT_COORDINATE_DECLARATION: PointCloudCoordinateDeclaration = {
  upAxis: 'y',
  handedness: 'right',
  unit: 'm',
};

/** Scale factor from a declared unit to metres. Returns null
 *  for a unit that cannot be converted (including
 *  'unspecified'): the caller then keeps the values as they
 *  are and says so. */
export function pointCloudUnitToMetres(unit: string): number | null {
  switch (unit) {
    case 'm': return 1;
    case 'cm': return 0.01;
    case 'mm': return 0.001;
    case 'ft': return 0.3048;
    case 'us-ft': return 1200 / 3937;
    default: return null;
  }
}

/**
 * The axis permutation + sign map that converts a point from
 * a declared convention to the product convention
 * (right-handed, Y-up), BEFORE unit scaling. Returns
 * [srcIndexForX, signX, srcIndexForY, signY, srcIndexForZ,
 * signZ] such that out = [signX * in[srcX], ...]. Every entry
 * is a proper rotation of the source frame (determinant +1
 * against the source's own handedness): a left-handed source
 * gets the one axis flip that converting it into the
 * right-handed product frame means.
 *
 * Fixed table (each row checked: product X cross product Y
 * equals product Z under the source's handedness):
 * - y-up right: (x, y, z)     identity
 * - z-up right: (x, z, -y)
 * - x-up right: (z, x, y)
 * - y-up left:  (x, y, -z)
 * - z-up left:  (x, z, y)
 * - x-up left:  (z, x, -y)
 */
export function pointCloudAxisMap(
  decl: PointCloudCoordinateDeclaration,
): readonly [number, number, number, number, number, number] {
  switch (`${decl.upAxis}-${decl.handedness}`) {
    case 'y-right': return [0, 1, 1, 1, 2, 1];
    case 'z-right': return [0, 1, 2, 1, 1, -1];
    case 'x-right': return [2, 1, 0, 1, 1, 1];
    case 'y-left': return [0, 1, 1, 1, 2, -1];
    case 'z-left': return [0, 1, 2, 1, 1, 1];
    case 'x-left': return [2, 1, 0, 1, 1, -1];
    default: return [0, 1, 1, 1, 2, 1];
  }
}

/** The four basic attribute kinds plus the mark for a named
 *  attribute whose meaning is not understood (contract
 *  item 5). */
export type PointCloudAttributeKind = 'number' | 'color' | 'normal' | 'intensity' | 'unknown';

/**
 * One per-point attribute of an ingested cloud. Values are
 * row-major, pointCount * components entries. A missing value
 * is NaN (contract item 6) and counted in missingCount —
 * never silently replaced with 0.
 */
export interface PointCloudAttribute {
  name: string;
  kind: PointCloudAttributeKind;
  /** 1 for scalars, 3 for color / normal. */
  components: 1 | 3;
  values: Float64Array;
  /** How many points have no value (NaN in at least one
   *  component) for this attribute. */
  missingCount: number;
}

/**
 * The four distinguished problem kinds (contract item 6,
 * S1-4):
 * - missing: a value the source does not carry (absent
 *   column, empty cell, LAS nodata).
 * - invalid: a value that is present but not usable
 *   (non-numeric text, a malformed record).
 * - unsupported: something the reader does not cover (a LAS
 *   version or point format outside the supported range, a
 *   LAZ item version, a PLY list property on the vertex
 *   element).
 * - supplemented: a value the reader had to supply or derive
 *   (a defaulted coordinate declaration, a unit assumed by
 *   convention, a derived quantity).
 */
export type PointCloudIssueKind = 'missing' | 'invalid' | 'unsupported' | 'supplemented';

export interface PointCloudIssue {
  kind: PointCloudIssueKind;
  /** The attribute the issue concerns, when it is about one. */
  attribute?: string;
  message: string;
  /** How many points / rows the issue concerns, when counted. */
  count?: number;
}

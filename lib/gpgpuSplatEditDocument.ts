import type { DataTable } from './dataTable';
import {
  buildSplatColumns,
  SPLAT_COLUMNS_MAX_ROWS,
  type SplatColumns,
} from './gpgpuSplatColumns';
import {
  mintPointCloudAssetId,
  nextPointCloudRevision,
  PRODUCT_COORDINATE_DECLARATION,
  type PointCloudAssetIdentity,
  type PointCloudCoordinateDeclaration,
  type PointCloudProvenance,
} from './pointCloudContract';

// ── Splat edit document (U7-3 S8: 保存・再編集） ────────
// The grammar holds no persistence (its own header says
// so); this module is the save form the S8 brief §4 asks
// for, and its shape follows the S1 common contract
// (lib/pointCloudContract.ts):
//  - the document carries an asset identity: an asset id
//    and an integer revision （確定版）. A first save mints
//    a new id at revision 1; a save that continues a known
//    asset (one loaded from a document, or saved before)
//    keeps the id and bumps the revision by 1 — the
//    contract's nextPointCloudRevision rule for changed
//    content.
//  - provenance （来歴） is mandatory: original file name,
//    acquisition source, and the timestamp of the save
//    that produced this document. A save without a file
//    name or a source is refused — no asset without
//    provenance is ever created, the contract's rule.
//  - the coordinate declaration is the product convention
//    (right-handed, Y-up, metres): the columns store holds
//    product-convention values, and the document says so.
//  - the payload is the set's retained source table (the
//    live rows — the first `count`), so a re-opened
//    document rebuilds through buildSplatColumns, the
//    single conversion point, exactly like an unedited
//    set; every source column (SH channels included)
//    rides along verbatim.
// A document that fails validation is refused whole —
// nothing is silently repaired, truncated or filled.

export const SPLAT_EDIT_DOCUMENT_KIND = 'kalo-splat-edit';
export const SPLAT_EDIT_DOCUMENT_VERSION = 1;

export interface SplatEditDocument {
  kind: typeof SPLAT_EDIT_DOCUMENT_KIND;
  version: number;
  asset: PointCloudAssetIdentity;
  provenance: PointCloudProvenance;
  coordinate: PointCloudCoordinateDeclaration;
  /** The live rows of the retained source table. */
  table: {
    columns: string[];
    rows: (number | null)[][];
  };
}

export interface SplatEditDocumentSaveInput {
  /** The asset this save continues, when the set under
   *  edit carries one (loaded from a document, or saved
   *  before). Omit for a first save: a new id is minted. */
  asset?: PointCloudAssetIdentity;
  /** Provenance of the set under edit: the original file
   *  name and where it was obtained from. Both are
   *  mandatory; the timestamp is taken from `now`. */
  provenance: { fileName: string; source: string };
  /** The save moment (defaults to now). */
  now?: Date;
}

export interface SplatEditDocumentSave {
  /** The document, as an object. */
  document: SplatEditDocument;
  /** The document serialised (what a file holds). */
  text: string;
  /** The identity the document was saved under — the
   *  caller keeps it so the next save continues the same
   *  asset. */
  asset: PointCloudAssetIdentity;
}

/**
 * Serialise a splat set as an edit document. Returns null
 * when the set is null (nothing to save) or the provenance
 * is incomplete (an empty file name or source — the
 * contract refuses an asset without provenance).
 */
export function serializeSplatEditDocument(
  columns: SplatColumns | null,
  input: SplatEditDocumentSaveInput,
): SplatEditDocumentSave | null {
  if (!columns) return null;
  const fileName = input.provenance.fileName.trim();
  const source = input.provenance.source.trim();
  if (!fileName || !source) return null;
  const now = input.now ?? new Date();
  const asset: PointCloudAssetIdentity = input.asset
    ? {
        assetId: input.asset.assetId,
        revision: nextPointCloudRevision(input.asset.revision, true),
      }
    : { assetId: mintPointCloudAssetId(now), revision: 1 };
  const document: SplatEditDocument = {
    kind: SPLAT_EDIT_DOCUMENT_KIND,
    version: SPLAT_EDIT_DOCUMENT_VERSION,
    asset,
    provenance: { fileName, source, ingestedAt: now.toISOString() },
    coordinate: { ...PRODUCT_COORDINATE_DECLARATION },
    table: {
      columns: columns.table.columns.slice(),
      rows: columns.table.rows
        .slice(0, columns.count)
        .map((row) => row.slice()),
    },
  };
  return { document, text: JSON.stringify(document), asset };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Validate an unknown value as an edit document. Returns
 *  the document, or null when any part fails — the whole
 *  document is refused, never partially accepted. */
export function validateSplatEditDocument(value: unknown): SplatEditDocument | null {
  if (!isRecord(value)) return null;
  if (value.kind !== SPLAT_EDIT_DOCUMENT_KIND) return null;
  if (value.version !== SPLAT_EDIT_DOCUMENT_VERSION) return null;
  if (!isRecord(value.asset)) return null;
  if (!isNonEmptyString(value.asset.assetId)) return null;
  if (
    typeof value.asset.revision !== 'number'
    || !Number.isInteger(value.asset.revision)
    || value.asset.revision < 1
  ) return null;
  if (!isRecord(value.provenance)) return null;
  if (!isNonEmptyString(value.provenance.fileName)) return null;
  if (!isNonEmptyString(value.provenance.source)) return null;
  if (!isNonEmptyString(value.provenance.ingestedAt)) return null;
  if (!isRecord(value.coordinate)) return null;
  if (!isNonEmptyString(value.coordinate.upAxis)) return null;
  if (!isNonEmptyString(value.coordinate.handedness)) return null;
  if (!isNonEmptyString(value.coordinate.unit)) return null;
  if (!isRecord(value.table)) return null;
  const { columns, rows } = value.table;
  if (!Array.isArray(columns) || columns.length === 0) return null;
  if (!columns.every((c) => typeof c === 'string' && c.length > 0)) return null;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  for (const row of rows) {
    if (!Array.isArray(row)) return null;
    for (const cell of row) {
      if (cell !== null && (typeof cell !== 'number' || !Number.isFinite(cell))) return null;
    }
  }
  return value as unknown as SplatEditDocument;
}

/** The DataTable a document's payload rebuilds from, with
 *  the mins / maxs the table form carries (the grammar's
 *  own derivation: extremes over the non-null cells, 0 for
 *  a column without values). */
export function splatEditDocumentTable(document: SplatEditDocument): DataTable {
  const { columns, rows } = document.table;
  const mins = columns.map(() => Infinity);
  const maxs = columns.map(() => -Infinity);
  rows.forEach((row) => {
    row.forEach((cell, j) => {
      if (cell === null || j >= columns.length) return;
      if (cell < mins[j]) mins[j] = cell;
      if (cell > maxs[j]) maxs[j] = cell;
    });
  });
  return {
    columns: columns.slice(),
    rows: rows.map((row) => row.slice()),
    mins: mins.map((v) => (Number.isFinite(v) ? v : 0)),
    maxs: maxs.map((v) => (Number.isFinite(v) ? v : 0)),
  };
}

export interface ParsedSplatEditDocument {
  document: SplatEditDocument;
  /** The rebuilt set, ready to be written into the store
   *  for re-editing. */
  columns: SplatColumns;
}

/**
 * Parse a serialised edit document back into a splat set
 * （再編集の読み戻し）. Returns null when the text is not
 * a valid document or the payload cannot build a set.
 * The rebuild cap mirrors the grammar's edit cap — the
 * larger of the table-intake cap and the document's own
 * row count — so a saved set is never cut down by its own
 * save form.
 */
export function parseSplatEditDocument(text: string): ParsedSplatEditDocument | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const document = validateSplatEditDocument(value);
  if (!document) return null;
  const table = splatEditDocumentTable(document);
  const rowCap = Math.max(SPLAT_COLUMNS_MAX_ROWS, table.rows.length);
  const columns = buildSplatColumns(table, 0, rowCap);
  if (!columns) return null;
  return { document, columns };
}

import * as THREE from 'three';
import type { AttrPointCloud } from './attrPointCloud';

// ── Rectangular atlas supply for static attribute point
// clouds (GS-14 stage 2, 10M foundation unit 2 = S-E;
// placement sheet showcase-stage1/placement-sheet
// -gs14-10m-foundation.md §3) ─────────────────────────────
// The grid runtime caps a scene at the tier texture size
// squared (1,048,576 particles at the flagship cap), so a
// registered cloud larger than that can be ingested
// (unit 1 = I-A) but never drawn whole. This module is the
// supply side of the way out: it packs the cloud ITSELF —
// not a simulation state — into two rectangular RGBA float
// data textures that the existing point draw can fetch per
// point (the connection is unit 3 = R-A; this module is
// deliberately not wired into any draw path, so on its own
// it changes no existing behaviour).
//
// Payload layout (32 bytes per point, two textures):
//   position texture: (unitPositions xyz, normalised
//     intensity) — xyz follows the product's unit-sphere
//     point-cloud convention (the morph 'data' target reads
//     the same array), w is the normalised intensity
//     (column 3 of the cloud's `normalized`).
//   attribute texture: the cloud's `normalized` four
//     columns verbatim (x / y / z / intensity, each already
//     range-normalised by the ingest paths).
// Both payloads are genuinely four-channel, so the format
// is RGBA32F throughout: three-channel float formats are
// padded to four channels by the ANGLE Metal backend
// (a third of the upload and VRAM spent on padding), a
// trap this layout never walks into.
//
// Addressing: texel i holds point i, row-major over a
// fixed width of 4096 (2^12), so the consumer's shader
// derives the texel coordinate from the point index by
// bit operations (x = i & 4095, y = i >> 12) and reads
// with texelFetch at integer coordinates. The textures
// are created with NEAREST filters, CLAMP_TO_EDGE wrap
// and no mipmaps: a float texture left with a LINEAR
// filter is texture-incomplete under WebGL2 (RGBA32F is
// not filterable without an extension) and samples as
// (0, 0, 0, 1) with no error, and with texelFetch there
// is no interpolation anywhere, so atlas-edge bleeding
// cannot occur in principle. Padding texels past the
// point count stay zero.
//
// Supply contract: the atlas serves the BIN form — a
// cloud whose `normalized` is exactly four columns wide
// under the fixed column names (x / y / z / intensity).
// Any other cloud (no cloud, zero points, a table-form
// cloud of a different width or naming) resolves to NO
// SUPPLY (null); the resolver never substitutes a
// fallback cloud or a partial atlas.
//
// Upload discipline (the load-time gate, not the steady
// state, is the sharp edge at 10M points: the atlas is
// ~320 MB steady, but a one-shot upload spikes 2–3x in
// staging memory and can block the main thread long
// enough to lose the GL context): the build writes
// directly into the arrays that back the textures (no
// extra full-size copy), and the staged-upload helpers
// below let the consumer upload the textures band by
// band across frames via three's texture update ranges
// instead of one bulk upload. In staged mode the
// consumer queues band 0 before the texture's first
// bind and one further band per frame; see
// createAttrPointCloudAtlasTextures.
//
// Ordering: the packing preserves the cloud's point
// order (texel i = point i). A spatially reordered
// packing (deterministic Shuffled Morton — Schütz,
// Kerbl & Wimmer, CGF 2021) is a recorded candidate for
// the stage-2 premise confirmation's vertex-order
// determinism item; it is NOT applied here, because the
// placement sheet fixes this unit's index correspondence
// (and the draw-side premise work takes the ordering
// question up against the landed foundation).
//
// Static boundary: the atlas is built for a static
// registered cloud. A cloud store write bumps the
// cloud's version and the resolver rebuilds the atlas
// wholesale; per-frame mutation of points is outside
// this form's scope by design.

/** Atlas width in texels: fixed at 4096 (2^12) so the
 *  shader-side 1D→2D addressing is bit operations. An
 *  internal packing constant (the BVH packing precedent
 *  in lib/gpgpuPbrRender.ts), not a config key. */
export const ATTR_ATLAS_WIDTH = 4096;

/** Bytes per point across both payloads (RGBA float ×
 *  2 textures = 16 B + 16 B). 10M points ≈ 320 MB. */
export const ATTR_ATLAS_BYTES_PER_POINT = 32;

/** Rows per band of the staged upload (see the header
 *  note): 256 rows × 4096 texels × 16 B = 16 MiB per
 *  texture per band. */
export const ATTR_ATLAS_BAND_ROWS = 256;

/** The fixed column names of the BIN form, in order —
 *  the supply contract's naming half (the width half is
 *  `normalized` being four columns wide). */
const ATTR_ATLAS_COLUMNS: readonly string[] = ['x', 'y', 'z', 'intensity'];

export interface AttrPointCloudAtlas {
  /** Position payload, RGBA per texel: (unitPositions
   *  xyz, normalised intensity). Row-major, texel i =
   *  point i, padding texels zero. This array backs the
   *  position DataTexture directly (no copy). */
  positionData: Float32Array;
  /** Attribute payload, RGBA per texel: the cloud's
   *  `normalized` four columns verbatim. Backs the
   *  attribute DataTexture directly. */
  attributeData: Float32Array;
  /** Atlas width in texels (ATTR_ATLAS_WIDTH). */
  width: number;
  /** Atlas height in texels: ceil(count / width). */
  height: number;
  /** Number of real points (texels past this are
   *  zero padding). */
  count: number;
  /** The cloud version this atlas was built from; the
   *  resolver rebuilds when the cloud's version moves. */
  version: number;
}

/** Atlas height for a point count (0 when count ≤ 0). */
export function attrAtlasHeight(count: number): number {
  return count > 0 ? Math.ceil(count / ATTR_ATLAS_WIDTH) : 0;
}

/** Texel column of point `index` (i % W). */
export function attrAtlasTexelX(index: number): number {
  return index % ATTR_ATLAS_WIDTH;
}

/** Texel row of point `index` (floor(i / W)). */
export function attrAtlasTexelY(index: number): number {
  return Math.floor(index / ATTR_ATLAS_WIDTH);
}

function isAtlasForm(cloud: AttrPointCloud): boolean {
  const columns = cloud.table.columns;
  if (columns.length !== ATTR_ATLAS_COLUMNS.length) return false;
  for (let j = 0; j < ATTR_ATLAS_COLUMNS.length; j++) {
    if (columns[j].trim().toLowerCase() !== ATTR_ATLAS_COLUMNS[j]) return false;
  }
  return true;
}

/**
 * Build the atlas for a cloud, or null when the cloud is
 * not an atlas-form cloud (see the supply contract in
 * the header): no cloud, zero points, or a cloud whose
 * normalised payload is not the BIN form's four columns.
 * The build reads the cloud's arrays only — the cloud
 * and the ingest paths are never written.
 */
export function buildAttrPointCloudAtlas(cloud: AttrPointCloud | null): AttrPointCloudAtlas | null {
  if (!cloud) return null;
  const count = cloud.positions.length / 3;
  if (count <= 0 || !Number.isInteger(count)) return null;
  if (!isAtlasForm(cloud)) return null;
  if (cloud.unitPositions.length !== count * 3) return null;
  if (cloud.normalized.length !== count * 4) return null;

  const width = ATTR_ATLAS_WIDTH;
  const height = attrAtlasHeight(count);
  const texels = width * height;
  const positionData = new Float32Array(texels * 4);
  const attributeData = new Float32Array(texels * 4);
  const unitPositions = cloud.unitPositions;
  const normalized = cloud.normalized;
  for (let i = 0; i < count; i++) {
    positionData[i * 4] = unitPositions[i * 3];
    positionData[i * 4 + 1] = unitPositions[i * 3 + 1];
    positionData[i * 4 + 2] = unitPositions[i * 3 + 2];
    positionData[i * 4 + 3] = normalized[i * 4 + 3];
    attributeData[i * 4] = normalized[i * 4];
    attributeData[i * 4 + 1] = normalized[i * 4 + 1];
    attributeData[i * 4 + 2] = normalized[i * 4 + 2];
    attributeData[i * 4 + 3] = normalized[i * 4 + 3];
  }
  return { positionData, attributeData, width, height, count, version: cloud.version };
}

/* ---------------- version-linked resolution ------------ */

const atlasCache = new WeakMap<AttrPointCloud, AttrPointCloudAtlas>();

/**
 * The resolution point the consumer (unit 3 = R-A)
 * depends on: the atlas for the cloud's CURRENT
 * version, or null for no supply. Rebuilds happen on
 * version movement only — resolving the same cloud at
 * the same version returns the identical atlas object,
 * so the consumer can key texture lifetime off the
 * atlas identity.
 */
export function resolveAttrCloudAtlas(cloud: AttrPointCloud | null): AttrPointCloudAtlas | null {
  if (!cloud) return null;
  const cached = atlasCache.get(cloud);
  if (cached && cached.version === cloud.version) return cached;
  const built = buildAttrPointCloudAtlas(cloud);
  if (built) {
    atlasCache.set(cloud, built);
  } else {
    atlasCache.delete(cloud);
  }
  return built;
}

/* ---------------- textures ------------------------------ */

export interface AttrPointCloudAtlasTextures {
  positionTex: THREE.DataTexture;
  attributeTex: THREE.DataTexture;
}

function makeAtlasTexture(data: Float32Array, width: number, height: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  // Data-texture discipline (see the header): NEAREST
  // only (a LINEAR filter makes an RGBA32F texture
  // incomplete and silently sampled as (0, 0, 0, 1)),
  // clamped edges, no mipmaps.
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  return tex;
}

/**
 * The payload DataTextures for an atlas. The textures
 * reference the atlas's arrays directly (no copy).
 *
 * Default form: needsUpdate is set, so the first bind
 * uploads both textures whole — the right shape for
 * atlases of the size the current product already
 * handles. With `stagedUpload: true` the initial
 * needsUpdate is withheld: the consumer queues band 0
 * (queueAttrAtlasBandUpload) before the first bind and
 * one further band per frame, so a 10M-class atlas
 * never crosses to the GPU in one bulk upload.
 */
export function createAttrPointCloudAtlasTextures(
  atlas: AttrPointCloudAtlas,
  options?: { stagedUpload?: boolean },
): AttrPointCloudAtlasTextures {
  const positionTex = makeAtlasTexture(atlas.positionData, atlas.width, atlas.height);
  const attributeTex = makeAtlasTexture(atlas.attributeData, atlas.width, atlas.height);
  if (!options?.stagedUpload) {
    positionTex.needsUpdate = true;
    attributeTex.needsUpdate = true;
  }
  return { positionTex, attributeTex };
}

/* ---------------- staged (banded) upload ---------------- */

export interface AttrAtlasUploadBand {
  /** Band index, 0-based. */
  index: number;
  /** First row of the band. */
  rowStart: number;
  /** Rows in the band (the last band may be short). */
  rowCount: number;
}

/** Number of staged-upload bands for an atlas. */
export function attrAtlasBandCount(atlas: AttrPointCloudAtlas): number {
  return atlas.height > 0 ? Math.ceil(atlas.height / ATTR_ATLAS_BAND_ROWS) : 0;
}

/** The band descriptor for `bandIndex`, or null when
 *  the index is out of range. The bands tile the
 *  atlas rows exactly: band b covers rows
 *  [b × ATTR_ATLAS_BAND_ROWS, min(height, (b + 1) ×
 *  ATTR_ATLAS_BAND_ROWS)). */
export function attrAtlasUploadBand(atlas: AttrPointCloudAtlas, bandIndex: number): AttrAtlasUploadBand | null {
  if (!Number.isInteger(bandIndex) || bandIndex < 0 || bandIndex >= attrAtlasBandCount(atlas)) return null;
  const rowStart = bandIndex * ATTR_ATLAS_BAND_ROWS;
  const rowCount = Math.min(ATTR_ATLAS_BAND_ROWS, atlas.height - rowStart);
  return { index: bandIndex, rowStart, rowCount };
}

/**
 * Queue one band of an atlas texture for upload: adds
 * one texture update range per row of the band (three's
 * update ranges are array-element offsets, and each
 * range uploads a single row segment, so a band is one
 * range per row) and flags the texture for update. The
 * renderer then uploads exactly those rows on the next
 * bind. Returns false — and queues nothing — when the
 * band index is out of range.
 */
export function queueAttrAtlasBandUpload(
  texture: THREE.DataTexture,
  atlas: AttrPointCloudAtlas,
  bandIndex: number,
): boolean {
  const band = attrAtlasUploadBand(atlas, bandIndex);
  if (!band) return false;
  const rowElements = atlas.width * 4;
  for (let r = 0; r < band.rowCount; r++) {
    texture.addUpdateRange((band.rowStart + r) * rowElements, rowElements);
  }
  texture.needsUpdate = true;
  return true;
}

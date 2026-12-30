import {
  pointCloudAxisMap,
  pointCloudUnitToMetres,
  PRODUCT_COORDINATE_DECLARATION,
  type PointCloudAssetIdentity,
  type PointCloudCoordinateDeclaration,
  type PointCloudIssue,
  type PointCloudProvenance,
} from './pointCloudContract';

/**
 * Splat training input bundle (U7-3 S7): what the product
 * hands to the external training process.
 *
 * The training itself runs outside the product. This module
 * only fixes the input side of the launch contract: one
 * bundle = input assets (id + revision) + camera values +
 * training settings, sealed by a hash.
 *
 * Camera values are held as a COLMAP sparse-model text pair:
 * - cameras.txt: `CAMERA_ID MODEL WIDTH HEIGHT PARAMS…`, with
 *   MODEL = PINHOLE (fx fy cx cy) or SIMPLE_PINHOLE (f cx cy)
 * - images.txt: two lines per image. The first is
 *   `IMAGE_ID QW QX QY QZ TX TY TZ CAMERA_ID NAME`
 *   (world→camera, camera axes x right / y down / z forward);
 *   the second is the 2D point line, written empty.
 * - images are in ascending file-name order (UTF-16 code
 *   units) and IMAGE_ID counts from 1 in that order;
 *   CAMERA_ID counts from 1 in the order the cameras were
 *   supplied.
 *
 * The WORLD frame of the poses is converted to the product
 * convention (right-handed, Y-up, metres), so the trained PLY
 * comes back in that frame. The camera's own axes are part of
 * the COLMAP format and are not converted. The original
 * declaration stays in the bundle.
 */

export const SPLAT_TRAINING_BUNDLE_KIND = 'kalo-splat-training-bundle';
export const SPLAT_TRAINING_BUNDLE_VERSION = 1;
export const SPLAT_TRAINING_JOB_KIND = 'kalo-splat-training-job';

export type SplatTrainingCameraModel = 'PINHOLE' | 'SIMPLE_PINHOLE';

const CAMERA_PARAM_COUNT: Readonly<Record<SplatTrainingCameraModel, number>> = {
  PINHOLE: 4,
  SIMPLE_PINHOLE: 3,
};

export interface SplatTrainingCamera {
  /** The source's own camera id; views refer to it. */
  id: string;
  model: SplatTrainingCameraModel;
  width: number;
  height: number;
  /** PINHOLE: fx fy cx cy. SIMPLE_PINHOLE: f cx cy. Pixels. */
  params: number[];
}

export interface SplatTrainingView {
  imageName: string;
  cameraId: string;
  /** World→camera rotation, (qw, qx, qy, qz). */
  rotation: [number, number, number, number];
  /** World→camera translation, in the declared unit. */
  translation: [number, number, number];
}

export interface SplatTrainingCameraSource {
  /** The form the values came in (e.g. 'colmap-text'). */
  sourceFormat: string;
  /** World frame of the poses, as declared by the source. */
  coordinate: PointCloudCoordinateDeclaration;
  cameras: SplatTrainingCamera[];
  views: SplatTrainingView[];
}

export interface SplatTrainingImage {
  name: string;
  bytes: Uint8Array;
}

/** An input asset: common-contract identity and provenance. */
export interface SplatTrainingInputAsset {
  identity: PointCloudAssetIdentity;
  provenance: PointCloudProvenance;
}

export type JsonValue =
  | string | number | boolean | null
  | JsonValue[]
  | { [key: string]: JsonValue };
export type SplatTrainingSettings = { [key: string]: JsonValue };

export interface SplatTrainingFileRecord {
  path: string;
  byteLength: number;
  sha256: string;
}

export interface SplatTrainingBundle {
  kind: typeof SPLAT_TRAINING_BUNDLE_KIND;
  version: number;
  inputAssets: SplatTrainingInputAsset[];
  images: SplatTrainingFileRecord[];
  cameras: {
    format: 'colmap-text';
    /** Frame of the written poses: the product convention.
     *  When the source unit cannot be converted, `unit` keeps
     *  the source's word instead of claiming metres. */
    coordinate: PointCloudCoordinateDeclaration;
    camerasTxt: string;
    imagesTxt: string;
    /** What the source declared before conversion. */
    original: { sourceFormat: string; coordinate: PointCloudCoordinateDeclaration };
  };
  settings: SplatTrainingSettings;
  settingsHash: string;
  /** sha256 over every other field. */
  bundleHash: string;
}

export interface SplatTrainingRejection {
  status: 'rejected';
  reason: string;
  issues: PointCloudIssue[];
}

export function rejectSplatTraining(
  reason: string,
  issues: PointCloudIssue[] = [],
): SplatTrainingRejection {
  return { status: 'rejected', reason, issues };
}

// ── hashing ─────────────────────────────────────────────

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  // Copy: digest() wants an ArrayBuffer-backed view.
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * JSON with object keys sorted, so equal values hash equally
 * whatever order they were written in. Throws on a value JSON
 * would silently change (undefined, NaN, Infinity, class
 * instances): two different settings must never share a hash.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`${value} has no JSON form`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${Array.from(value, canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const record = value as Record<string, unknown>;
      return `{${Object.keys(record).sort()
        .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
        .join(',')}}`;
    }
  }
  throw new TypeError(`a ${typeof value} value has no JSON form`);
}

export function hashSplatTrainingJson(value: unknown): Promise<string> {
  return sha256Hex(new TextEncoder().encode(canonicalJson(value)));
}

// ── cameras ─────────────────────────────────────────────

const isPositive = (n: number) => Number.isFinite(n) && n > 0;

function cameraProblem(camera: SplatTrainingCamera): string | null {
  const expected = Object.hasOwn(CAMERA_PARAM_COUNT, camera.model)
    ? CAMERA_PARAM_COUNT[camera.model] : undefined;
  if (expected === undefined) {
    return `camera model '${camera.model}' is not supported (PINHOLE or SIMPLE_PINHOLE; undistort the images first)`;
  }
  if (![camera.width, camera.height].every((n) => Number.isInteger(n) && n > 0)) {
    return 'image size must be positive integers';
  }
  if (camera.params.length !== expected || !camera.params.every(Number.isFinite)) {
    return `${camera.model} needs ${expected} finite parameters`;
  }
  const focals = camera.params.slice(0, expected - 2);
  return focals.every(isPositive) ? null : 'focal length must be positive';
}

/** Names travel as a path and as the last field of a
 *  space-separated line, so both uses must be safe. */
function imageNameProblem(name: string): string | null {
  if (!/^[^\s/\\\p{Cc}]+$/u.test(name) || name === '.' || name === '..') {
    return 'image names must be plain file names without spaces or path separators';
  }
  return null;
}

/** (w, x, y, z) of the source→product world rotation. All
 *  right-handed rows of the contract's axis table have a
 *  non-negative trace, so the one-branch form is enough. */
function worldRotation(decl: PointCloudCoordinateDeclaration): [number, number, number, number] {
  const [ix, sx, iy, sy, iz, sz] = pointCloudAxisMap(decl);
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  m[0][ix] = sx;
  m[1][iy] = sy;
  m[2][iz] = sz;
  const w = Math.sqrt(1 + m[0][0] + m[1][1] + m[2][2]) / 2;
  return [
    w,
    (m[2][1] - m[1][2]) / (4 * w),
    (m[0][2] - m[2][0]) / (4 * w),
    (m[1][0] - m[0][1]) / (4 * w),
  ];
}

/**
 * Convert the world frame of the poses and write the COLMAP
 * text pair. With X_product = s·M·X_source, the pose
 * X_cam = R·X_source + t becomes R' = R·Mᵀ and t' = s·t
 * (camera space scales by the same s, so projections are
 * unchanged).
 */
export function writeSplatTrainingCameras(source: SplatTrainingCameraSource):
  | { status: 'written'; cameras: SplatTrainingBundle['cameras']; issues: PointCloudIssue[] }
  | SplatTrainingRejection {
  const decl = source.coordinate;
  if (!source.sourceFormat.trim()) return rejectSplatTraining('the camera source format is not declared');
  if (!['x', 'y', 'z'].includes(decl.upAxis) || !['left', 'right'].includes(decl.handedness)) {
    return rejectSplatTraining('the camera coordinate declaration is not valid');
  }
  if (decl.handedness === 'left') {
    // A rotation quaternion cannot carry the mirror between a
    // left-handed world and COLMAP's right-handed camera, so
    // such a pose does not say which side was flipped.
    const message = 'camera poses in a left-handed world are not supported';
    return rejectSplatTraining(message, [{ kind: 'unsupported', message }]);
  }
  if (source.cameras.length === 0 || source.views.length === 0) {
    return rejectSplatTraining('the camera values are empty');
  }

  const issues: PointCloudIssue[] = [];
  const metres = pointCloudUnitToMetres(decl.unit);
  if (metres === null) {
    issues.push({
      kind: 'supplemented',
      message: `the camera unit '${decl.unit}' cannot be converted to metres; translations are kept as they are`,
    });
  }
  const scale = metres ?? 1;

  const cameraIds = new Map<string, number>();
  const cameraLines: string[] = [];
  for (const camera of source.cameras) {
    const problem = cameraIds.has(camera.id) ? 'the id is used twice' : cameraProblem(camera);
    if (problem) return rejectSplatTraining(`camera '${camera.id}': ${problem}`);
    cameraIds.set(camera.id, cameraIds.size + 1);
    cameraLines.push([
      cameraIds.get(camera.id), camera.model, camera.width, camera.height, ...camera.params,
    ].join(' '));
  }

  const [mw, mx, my, mz] = worldRotation(decl);
  const views = source.views.slice()
    .sort((a, b) => (a.imageName < b.imageName ? -1 : a.imageName > b.imageName ? 1 : 0));
  const imageLines: string[] = [];
  for (const [i, view] of views.entries()) {
    const cameraId = cameraIds.get(view.cameraId);
    const norm = Math.hypot(...view.rotation);
    const problem = imageNameProblem(view.imageName)
      ?? (i > 0 && views[i - 1].imageName === view.imageName ? 'the image has two poses' : null)
      ?? (cameraId === undefined ? `camera '${view.cameraId}' does not exist` : null)
      ?? (view.rotation.length !== 4 || !isPositive(norm) ? 'the rotation is not a usable quaternion' : null)
      ?? (view.translation.length !== 3 || !view.translation.every(Number.isFinite)
        ? 'the translation is not finite' : null);
    if (problem) return rejectSplatTraining(`image '${view.imageName}': ${problem}`);
    const [w, x, y, z] = view.rotation.map((v) => v / norm);
    // q · conj(m)
    const rotation = [
      w * mw + x * mx + y * my + z * mz,
      -w * mx + x * mw - y * mz + z * my,
      -w * my + x * mz + y * mw - z * mx,
      -w * mz - x * my + y * mx + z * mw,
    ];
    imageLines.push(
      [i + 1, ...rotation, ...view.translation.map((v) => v * scale), cameraId, view.imageName].join(' '),
      '',
    );
  }

  return {
    status: 'written',
    cameras: {
      format: 'colmap-text',
      coordinate: {
        ...PRODUCT_COORDINATE_DECLARATION,
        unit: metres === null ? decl.unit : PRODUCT_COORDINATE_DECLARATION.unit,
      },
      camerasTxt: `${cameraLines.join('\n')}\n`,
      imagesTxt: `${imageLines.join('\n')}\n`,
      original: { sourceFormat: source.sourceFormat, coordinate: { ...decl } },
    },
    issues,
  };
}

/**
 * Read a COLMAP text pair. The format declares neither world
 * axes nor a unit, so the caller supplies the declaration.
 */
export function parseColmapCameraText(
  camerasTxt: string,
  imagesTxt: string,
  coordinate: PointCloudCoordinateDeclaration,
): { status: 'parsed'; source: SplatTrainingCameraSource } | SplatTrainingRejection {
  const linesOf = (text: string) =>
    text.split(/\r?\n/).map((l) => l.trim()).filter((l) => !l.startsWith('#'));

  const cameras: SplatTrainingCamera[] = [];
  for (const line of linesOf(camerasTxt)) {
    if (!line) continue;
    const [id, model, width, height, ...params] = line.split(/\s+/);
    const camera: SplatTrainingCamera = {
      id,
      model: model as SplatTrainingCameraModel,
      width: Number(width),
      height: Number(height),
      params: params.map(Number),
    };
    const problem = cameraProblem(camera);
    if (problem) return rejectSplatTraining(`cameras.txt, camera '${id}': ${problem}`);
    cameras.push(camera);
  }

  const views: SplatTrainingView[] = [];
  const lines = linesOf(imagesTxt);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]) continue;
    const parts = lines[i].split(/\s+/);
    const pose = parts.slice(1, 8).map(Number);
    if (parts.length !== 10 || !pose.every(Number.isFinite)) {
      return rejectSplatTraining(`images.txt: '${lines[i].slice(0, 80)}' is not an image line`);
    }
    views.push({
      imageName: parts[9],
      cameraId: parts[8],
      rotation: [pose[0], pose[1], pose[2], pose[3]],
      translation: [pose[4], pose[5], pose[6]],
    });
    // The next line belongs to this image even when empty. It
    // holds (x, y, id) triples; an image line has 10 fields,
    // so a file that omits the line is caught here.
    i += 1;
    const points = lines[i] ? lines[i].split(/\s+/).length : 0;
    if (points % 3 !== 0) {
      return rejectSplatTraining(`images.txt: the 2D point line of '${parts[9]}' is missing or broken`);
    }
  }
  if (cameras.length === 0 || views.length === 0) {
    return rejectSplatTraining('the COLMAP text holds no camera or no image');
  }
  return { status: 'parsed', source: { sourceFormat: 'colmap-text', coordinate, cameras, views } };
}

// ── bundle ──────────────────────────────────────────────

/** Why an input asset cannot be used, or null. */
function inputAssetProblem(asset: SplatTrainingInputAsset): string | null {
  const { identity, provenance } = asset;
  if (!identity.assetId.trim() || !Number.isInteger(identity.revision) || identity.revision < 1) {
    return 'an input asset needs an id and a revision of 1 or more';
  }
  if (![provenance.fileName, provenance.source, provenance.ingestedAt].every((s) => s.trim())) {
    return `input asset '${identity.assetId}' has no provenance`;
  }
  return null;
}

export interface SplatTrainingBundleInput {
  inputAssets: SplatTrainingInputAsset[];
  images: SplatTrainingImage[];
  cameras: SplatTrainingCameraSource;
  settings: SplatTrainingSettings;
}

export async function buildSplatTrainingBundle(input: SplatTrainingBundleInput): Promise<
  | { status: 'ready'; bundle: SplatTrainingBundle; issues: PointCloudIssue[] }
  | SplatTrainingRejection
> {
  if (input.inputAssets.length === 0) return rejectSplatTraining('the bundle has no input asset');
  for (const asset of input.inputAssets) {
    const problem = inputAssetProblem(asset);
    if (problem) return rejectSplatTraining(problem);
  }
  const written = writeSplatTrainingCameras(input.cameras);
  if (written.status === 'rejected') return written;

  // Images and poses must pair up exactly; a file without a
  // pose would be sent out for nothing.
  const posed = new Set(input.cameras.views.map((v) => v.imageName));
  const images = new Map(input.images.map((image) => [image.name, image]));
  // Case-insensitive file systems (macOS, Windows) would let
  // 'B.png' silently overwrite 'b.png' on the way out.
  if (new Set(input.images.map((image) => image.name.toLowerCase())).size !== input.images.length) {
    return rejectSplatTraining('two images share a file name (upper and lower case count as the same)');
  }
  const unpaired = [
    ...[...posed].filter((name) => !images.has(name)),
    ...[...images.keys()].filter((name) => !posed.has(name)),
  ];
  if (unpaired.length > 0) {
    const message = `images and camera poses do not pair up: ${unpaired.slice(0, 5).join(', ')}`;
    return rejectSplatTraining(message, [{ kind: 'missing', message, count: unpaired.length }]);
  }
  const records: SplatTrainingFileRecord[] = [];
  for (const name of [...images.keys()].sort()) {
    const { bytes } = images.get(name)!;
    if (bytes.length === 0) return rejectSplatTraining(`image '${name}' is empty`);
    records.push({ path: `images/${name}`, byteLength: bytes.length, sha256: await sha256Hex(bytes) });
  }

  let settingsText: string;
  try {
    settingsText = canonicalJson(input.settings);
  } catch (e) {
    return rejectSplatTraining(`the training settings cannot be recorded: ${(e as Error).message}`);
  }
  // Own copies: later edits to the caller's objects must not
  // change a sealed bundle.
  const settings = JSON.parse(settingsText) as SplatTrainingSettings;
  const content: Omit<SplatTrainingBundle, 'bundleHash'> = {
    kind: SPLAT_TRAINING_BUNDLE_KIND,
    version: SPLAT_TRAINING_BUNDLE_VERSION,
    inputAssets: input.inputAssets.map(({ identity, provenance }) => ({
      identity: { assetId: identity.assetId, revision: identity.revision },
      provenance: {
        fileName: provenance.fileName,
        source: provenance.source,
        ingestedAt: provenance.ingestedAt,
      },
    })),
    images: records,
    cameras: written.cameras,
    settings,
    settingsHash: await hashSplatTrainingJson(settings),
  };
  // An optional field set to undefined (coordinate.note) has
  // no canonical form; drop it before sealing.
  const sealed = JSON.parse(JSON.stringify(content)) as typeof content;
  return {
    status: 'ready',
    bundle: { ...sealed, bundleHash: await hashSplatTrainingJson(sealed) },
    issues: written.issues,
  };
}

/** Whether both hashes still match the bundle's content. */
export async function verifySplatTrainingBundle(bundle: SplatTrainingBundle): Promise<boolean> {
  const { bundleHash, ...content } = bundle;
  try {
    return bundle.settingsHash === await hashSplatTrainingJson(bundle.settings)
      && bundleHash === await hashSplatTrainingJson(content);
  } catch {
    return false;
  }
}

export interface SplatTrainingHandoverFile extends SplatTrainingFileRecord {
  bytes: Uint8Array;
}

/**
 * The files that leave the product, and nothing else:
 * job.json, the camera pair under sparse/0/, and the images.
 * job.json names input assets by id and revision only; their
 * provenance (file names, where they came from) is not a
 * training input and stays inside.
 */
export async function splatTrainingHandoverFiles(
  bundle: SplatTrainingBundle,
  images: SplatTrainingImage[],
): Promise<{ status: 'ready'; files: SplatTrainingHandoverFile[] } | SplatTrainingRejection> {
  if (!await verifySplatTrainingBundle(bundle)) {
    return rejectSplatTraining('the bundle does not match its own hash');
  }
  const encoder = new TextEncoder();
  const job = {
    kind: SPLAT_TRAINING_JOB_KIND,
    version: SPLAT_TRAINING_BUNDLE_VERSION,
    bundleHash: bundle.bundleHash,
    inputAssets: bundle.inputAssets.map((asset) => asset.identity),
    coordinate: {
      upAxis: bundle.cameras.coordinate.upAxis,
      handedness: bundle.cameras.coordinate.handedness,
      unit: bundle.cameras.coordinate.unit,
    },
    settings: bundle.settings,
    settingsHash: bundle.settingsHash,
  };
  const files: SplatTrainingHandoverFile[] = [];
  for (const [path, text] of [
    ['job.json', canonicalJson(job)],
    ['sparse/0/cameras.txt', bundle.cameras.camerasTxt],
    ['sparse/0/images.txt', bundle.cameras.imagesTxt],
  ]) {
    const bytes = encoder.encode(text);
    files.push({ path, bytes, byteLength: bytes.length, sha256: await sha256Hex(bytes) });
  }
  const byName = new Map(images.map((image) => [`images/${image.name}`, image.bytes]));
  for (const record of bundle.images) {
    const bytes = byName.get(record.path);
    if (!bytes || await sha256Hex(bytes) !== record.sha256) {
      return rejectSplatTraining(`'${record.path}' is not the file the bundle was built from`);
    }
    files.push({ ...record, bytes });
  }
  return { status: 'ready', files };
}

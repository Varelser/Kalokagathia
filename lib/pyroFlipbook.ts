// U7-4 V11 (unit #535): Pyro flipbook export — the smoke/fire
// grid's time evolution written out as sprite sheets with
// field passes.
//
// WHAT THIS IS: the EmberGen-style flipbook the voxel axis
// (axis 1, row V11) asks for, in this product's own terms. The
// grid solver's fields (density / temperature / velocity, read
// back through the U4-7b volume path) are projected along the
// grid's Z axis into one 2D frame per solver step, and the
// frames are tiled into sheets — one sheet per pass — in the
// exact cell order the product's sprite reader walks
// (lib/spriteSheet.ts: frame 0 top-left, row-major). The
// passes are the ones the determination fixed (H-9): colour
// first, then motion vector, normal and temperature, each
// corresponding to a field the grid holds. The emission pass
// is NOT included: its meaning and output form were never
// fixed in the materials, so the determination records it as
// out of scope.
//
// ENCODING (no value-crushing encoding anywhere): every pass
// sheet is an EXR image at 32-bit float, written by the
// product's own encoder (lib/gpgpuPbrExr.ts, pixelType
// 'float'). Colour can exceed 1 (the temperature term) and
// keeps its value; motion keeps the solver's own unit
// (cells/second) at float precision; nothing is quantised to
// 8 bits or rounded to half. The colour pass carries STRAIGHT
// (unpremultiplied) alpha — the shade march's colour is the
// absorbed colour divided by the absorbed alpha, exactly as
// the volume fragment shader emits it — so a semi-transparent
// edge pixel stores the field's colour, never a colour
// pre-blended toward any background.
//
// PROJECTION: orthographic along Z. The viewer sits at +Z;
// image x is grid x (left to right), the image's top row is
// the grid's largest y (y up), and the march runs front to
// back, z = N-1 down to 0, at cell centres with no filtering
// and no downscale — a sheet cell is the grid's own N x N
// resolution. The colour march is the product's own CPU twin
// (pyroVolumeShadeMarch) fed the solver's stored values in
// the shader's sample form (density clamped at 24 and the
// domain fade applied, temperature faded), with the volume
// system's fixed constants (uColor #e8e8e8, temperature
// amount 0.5 — components/scenePyroVolumeSystem.tsx) and the
// current key values for density / phase / multi-scatter /
// self-shadow, resolved by the caller with the same clamps
// the volume system uses.
//
// FRAME TIMING: a capture session takes one frame per
// stepsPerFrame solver steps. Each frame's duration is the
// sum of the real step dts that produced it — nothing is
// advanced at an invented rate — and the manifest carries
// every duration plus the derived fps (frames / total
// duration), so the sheet replays at the original speed from
// the manifest alone.
//
// LIMITS (brief condition 6): a request outside the reader's
// sheet capacity (frames 1..256, cols/rows each <= 16) or a
// sheet side past 16384 px is refused with the reason stated.
// Frames are never silently dropped and the grid resolution
// is never silently lowered.

import { encodeExr } from './gpgpuPbrExr';
import {
  pyroVolumeCubeTransmittance,
  pyroVolumeShadeMarch,
} from './pyroVolumeMath';
import { spriteFrameCell } from './spriteSheet';
import type { VolumeGrid, VolumeResult } from './volumeGrid';

export const PYRO_FLIPBOOK_FORMAT = 'kalokagathia-pyro-flipbook';
export const PYRO_FLIPBOOK_FORMAT_VERSION = 1;
export const PYRO_FLIPBOOK_MAX_FRAMES = 256;
export const PYRO_FLIPBOOK_MAX_SHEET_SIDE = 16384;

/** The volume system's fixed temperature amount
 *  (components/scenePyroVolumeSystem.tsx, PYRO_VOLUME_TEMP_AMOUNT). */
export const PYRO_FLIPBOOK_TEMP_AMOUNT = 0.5;

/** sRGB -> linear (the value a THREE.Color uniform carries
 *  for a hex colour under three's default colour management). */
export function srgbChannelToLinear(c: number): number {
  if (!(c > 0)) return 0;
  if (c <= 0.04045) return c / 12.92;
  return Math.pow((c + 0.055) / 1.055, 2.4);
}

/** uColor of the volume system: '#e8e8e8' as the shader
 *  receives it (linear working space). */
export const PYRO_FLIPBOOK_VOLUME_COLOR: readonly [number, number, number] = (() => {
  const v = srgbChannelToLinear(0xe8 / 255);
  return [v, v, v];
})();

export type PyroFlipbookResult<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/* ---------------- passes ---------------- */

export type PyroFlipbookPassId = 'color' | 'motion' | 'normal' | 'temperature';

export interface PyroFlipbookChannelSpec {
  /** EXR channel name. */
  name: string;
  /** What one stored value means. */
  meaning: string;
  /** The unit of the stored value ('1' = dimensionless). */
  unit: string;
}

export interface PyroFlipbookPassSpec {
  id: PyroFlipbookPassId;
  fileName: string;
  meaning: string;
  channels: readonly PyroFlipbookChannelSpec[];
  encoding: string;
}

const EXR_FLOAT_ENCODING = 'EXR image, 32-bit float per channel (lossless for float32 values; no quantisation)';

export const PYRO_FLIPBOOK_PASSES: readonly PyroFlipbookPassSpec[] = [
  {
    id: 'color',
    fileName: 'flipbook-color.exr',
    meaning:
      'Volume colour of the frame: the product volume shade march (Beer-Lambert absorption with the volume colour, temperature term, phase, multi-scatter and self-shadow terms) integrated along the view column. RGB is the straight (unpremultiplied) colour — the absorbed colour divided by the absorbed alpha — and A is the absorbed alpha.',
    channels: [
      { name: 'R', meaning: 'straight colour, red', unit: '1 (linear, may exceed 1 via the temperature term)' },
      { name: 'G', meaning: 'straight colour, green', unit: '1 (linear, may exceed 1 via the temperature term)' },
      { name: 'B', meaning: 'straight colour, blue', unit: '1 (linear, may exceed 1 via the temperature term)' },
      { name: 'A', meaning: 'absorbed alpha of the column (1 - transmittance)', unit: '1' },
    ],
    encoding: EXR_FLOAT_ENCODING,
  },
  {
    id: 'motion',
    fileName: 'flipbook-motion.exr',
    meaning:
      'Motion vector of the frame: the grid velocity absorbed-weighted along the view column with the Beer-Lambert weights (transmittance x sample alpha, pyroVolumeBeerLambert’s weighting), so the vector describes the material that actually contributes to the pixel. Stored in the solver’s own unit; multiply by the cell size (manifest grid.cellSizeWorld) for world units per second.',
    channels: [
      { name: 'R', meaning: 'velocity x (grid +x, image right)', unit: 'cells/second' },
      { name: 'G', meaning: 'velocity y (grid +y, image up)', unit: 'cells/second' },
      { name: 'B', meaning: 'velocity z (grid +z, toward the viewer)', unit: 'cells/second' },
      { name: 'A', meaning: 'absorbed alpha of the column (same as the colour pass)', unit: '1' },
    ],
    encoding: EXR_FLOAT_ENCODING,
  },
  {
    id: 'normal',
    fileName: 'flipbook-normal.exr',
    meaning:
      'View-space normal of the frame, derived from the optical-depth heightfield tau(x, y) = sum of density x extinction normalisation x segment length down the column: n = normalize(-dtau/dx, -dtau/dy, 1) with central differences in cell units. A flat column reads (0, 0, 1) — facing the viewer.',
    channels: [
      { name: 'R', meaning: 'normal x (image right)', unit: '1' },
      { name: 'G', meaning: 'normal y (image up)', unit: '1' },
      { name: 'B', meaning: 'normal z (toward the viewer)', unit: '1' },
      { name: 'A', meaning: 'absorbed alpha of the column (same as the colour pass)', unit: '1' },
    ],
    encoding: EXR_FLOAT_ENCODING,
  },
  {
    id: 'temperature',
    fileName: 'flipbook-temperature.exr',
    meaning:
      'Temperature of the frame: the absorbed-weighted mean of the grid temperature along the view column (the Beer-Lambert temperature of the march — sum of weight x temperature over sum of weights). Pixels with no absorption read 0.',
    channels: [
      { name: 'R', meaning: 'absorbed-weighted mean temperature', unit: 'normalised temperature (solver units, 0..PYRO_GRID_TEMP_MAX = 4)' },
      { name: 'A', meaning: 'absorbed alpha of the column (same as the colour pass)', unit: '1' },
    ],
    encoding: EXR_FLOAT_ENCODING,
  },
];

export function pyroFlipbookPassSpec(id: PyroFlipbookPassId): PyroFlipbookPassSpec {
  return PYRO_FLIPBOOK_PASSES.find((p) => p.id === id) as PyroFlipbookPassSpec;
}

/* ---------------- layout ---------------- */

export interface PyroFlipbookLayout {
  frameCount: number;
  cols: number;
  rows: number;
  cellWidth: number;
  cellHeight: number;
  sheetWidth: number;
  sheetHeight: number;
}

/**
 * Sheet layout for `frameCount` frames of `cellSize` px
 * cells. Columns/rows follow the product sprite reader's
 * capacity (each 1..16 — lib/spriteSheet.ts), so a sheet
 * holds at most 256 frames; the frame -> cell mapping is the
 * reader's own spriteFrameCell (frame 0 top-left, row-major).
 * Out-of-range requests are refused with the reason — frames
 * are never silently dropped.
 */
export function resolvePyroFlipbookLayout(
  frameCount: number,
  cellSize: number,
): PyroFlipbookResult<PyroFlipbookLayout> {
  if (!Number.isInteger(frameCount) || frameCount < 1) {
    return fail(`フリップブックのフレーム数は1以上の整数で指定してください（指定値: ${frameCount}）。`);
  }
  if (frameCount > PYRO_FLIPBOOK_MAX_FRAMES) {
    return fail(
      `フリップブックのフレーム数 ${frameCount} がシートの上限 ${PYRO_FLIPBOOK_MAX_FRAMES}（読み手の 16x16 セル）を超えています。フレーム数を ${PYRO_FLIPBOOK_MAX_FRAMES} 以下にしてください（黙って間引くことはしません）。`,
    );
  }
  if (!Number.isInteger(cellSize) || cellSize < 1) {
    return fail(`フリップブックのセル寸法が正の整数ではありません（${cellSize}）。`);
  }
  const cols = Math.ceil(Math.sqrt(frameCount));
  const rows = Math.ceil(frameCount / cols);
  if (cols > 16 || rows > 16) {
    return fail(`フリップブックのシート配置 ${cols}x${rows} が読み手の上限（16x16）を超えています。`);
  }
  const sheetWidth = cols * cellSize;
  const sheetHeight = rows * cellSize;
  if (sheetWidth > PYRO_FLIPBOOK_MAX_SHEET_SIDE || sheetHeight > PYRO_FLIPBOOK_MAX_SHEET_SIDE) {
    return fail(
      `フリップブックのシート寸法 ${sheetWidth}x${sheetHeight} が上限 ${PYRO_FLIPBOOK_MAX_SHEET_SIDE}px を超えています。`,
    );
  }
  return {
    ok: true,
    value: { frameCount, cols, rows, cellWidth: cellSize, cellHeight: cellSize, sheetWidth, sheetHeight },
  };
}

/** Frame -> cell origin (px) in the sheet, the reader's order. */
export function pyroFlipbookCellOrigin(
  layout: PyroFlipbookLayout,
  frame: number,
): { x: number; y: number; col: number; row: number } {
  const { col, row } = spriteFrameCell(frame, layout.cols);
  return { x: col * layout.cellWidth, y: row * layout.cellHeight, col, row };
}

/* ---------------- frame projection ---------------- */

export interface PyroFlipbookFrameFields {
  /** Cubic grid resolution N (cells per axis). */
  resolution: number;
  /** Solver density, cell order (x fastest, then y, then z). */
  density: ArrayLike<number>;
  /** Normalised temperature (0..4), same order. */
  temperature: ArrayLike<number>;
  /** Velocity components in cells/second, same order. */
  velocity: readonly [ArrayLike<number>, ArrayLike<number>, ArrayLike<number>];
  /** World half-extent of the grid cube. */
  halfExtent: number;
}

export interface PyroFlipbookShadeOptions {
  /** gpgpuPyroVolumeDensity, clamped by the caller. */
  densityScale: number;
  /** gpgpuPyroVolumePhaseG. */
  phaseG: number;
  /** gpgpuPyroVolumeMultiScatter. */
  multiScatter: number;
  /** gpgpuPyroVolumeShadowSteps, clamped by the caller. */
  shadowSteps: number;
  /** Normalised direction toward the light (uPyroVolumeLightDir). */
  lightDir: readonly [number, number, number];
}

/** The GLSL pyroDomainFade (components/gpgpuShaderPyroGrid.ts)
 *  at a cell centre: clamp(min distance to any domain face + 0.5). */
export function pyroFlipbookDomainFade(n: number, x: number, y: number, z: number): number {
  const m = Math.min(x, n - 1 - x, y, n - 1 - y, z, n - 1 - z);
  return Math.min(1, Math.max(0, m + 0.5));
}

export interface PyroFlipbookPassImage {
  passId: PyroFlipbookPassId;
  channels: string[];
  /** One plane per channel, row-major, top row first. */
  planes: Float32Array[];
}

export interface PyroFlipbookFrame {
  index: number;
  /** Sum of the solver step dts that produced this frame. */
  durationSeconds: number;
  /** Pass images in PYRO_FLIPBOOK_PASSES order. */
  passes: PyroFlipbookPassImage[];
}

const cellIndex = (n: number, x: number, y: number, z: number): number => x + n * (y + n * z);

/**
 * Project one solver state into the four pass images of one
 * flipbook frame. The march runs front to back (z = N-1 .. 0)
 * at cell centres; see the module header for the exact model.
 */
export function buildPyroFlipbookFrame(
  fields: PyroFlipbookFrameFields,
  options: PyroFlipbookShadeOptions,
  index: number,
  durationSeconds: number,
): PyroFlipbookResult<PyroFlipbookFrame> {
  const n = fields.resolution;
  if (!Number.isInteger(n) || n < 1) return fail(`フリップブックの格子解像度が不正です（${n}）。`);
  const cells = n * n * n;
  if (fields.density.length !== cells || fields.temperature.length !== cells
    || fields.velocity[0].length !== cells || fields.velocity[1].length !== cells
    || fields.velocity[2].length !== cells) {
    return fail(`フリップブックの場の要素数が格子 ${n}^3 = ${cells} と一致しません。`);
  }
  if (!(fields.halfExtent > 0)) return fail(`フリップブックの halfExtent（${fields.halfExtent}）が正ではありません。`);
  const cell = (2 * fields.halfExtent) / n;
  const norm = options.densityScale / (2 * fields.halfExtent);
  const rayDir: [number, number, number] = [0, 0, -1];
  const phaseCos = rayDir[0] * options.lightDir[0] + rayDir[1] * options.lightDir[1] + rayDir[2] * options.lightDir[2];

  // The shader's sample form of the scalar field, per cell:
  // density clamped at 24 and faded, temperature faded.
  const dens = new Float32Array(cells);
  const temp = new Float32Array(cells);
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const i = cellIndex(n, x, y, z);
        const fade = pyroFlipbookDomainFade(n, x, y, z);
        dens[i] = Math.min(fields.density[i], 24) * fade;
        temp[i] = fields.temperature[i] * fade;
      }
    }
  }

  // Light transmittance per cell, only when the shader would
  // march the light (self-shadow on, or multi-scatter on with
  // its fixed 4 steps — the K7-6 branch shape). Sampled at
  // cell centres (nearest cell of the faded density field).
  const lightSteps = options.shadowSteps > 0
    ? options.shadowSteps
    : (options.multiScatter > 0 ? 4 : 0);
  let lightTrans: Float32Array | null = null;
  if (lightSteps > 0 && norm > 0) {
    lightTrans = new Float32Array(cells).fill(1);
    const sampleDensity = (p: { x: number; y: number; z: number }): number => {
      const cx = Math.min(n - 1, Math.max(0, Math.round(((p.x / (2 * fields.halfExtent)) + 0.5) * n - 0.5)));
      const cy = Math.min(n - 1, Math.max(0, Math.round(((p.y / (2 * fields.halfExtent)) + 0.5) * n - 0.5)));
      const cz = Math.min(n - 1, Math.max(0, Math.round(((p.z / (2 * fields.halfExtent)) + 0.5) * n - 0.5)));
      return dens[cellIndex(n, cx, cy, cz)];
    };
    const dir = { x: options.lightDir[0], y: options.lightDir[1], z: options.lightDir[2] };
    for (let z = 0; z < n; z++) {
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const from = {
            x: -fields.halfExtent + (x + 0.5) * cell,
            y: -fields.halfExtent + (y + 0.5) * cell,
            z: -fields.halfExtent + (z + 0.5) * cell,
          };
          // Remaining in-box distance toward the light (slab
          // exit); outside/behind reads as no occluding length.
          let t1 = Infinity;
          let miss = false;
          for (const axis of ['x', 'y', 'z'] as const) {
            const d = dir[axis];
            const o = from[axis];
            if (Math.abs(d) < 1e-12) {
              if (o < -fields.halfExtent || o > fields.halfExtent) { miss = true; break; }
              continue;
            }
            let ta = (-fields.halfExtent - o) / d;
            let tb = (fields.halfExtent - o) / d;
            if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
            if (tb < t1) t1 = tb;
          }
          const segmentLength = miss || !(t1 > 0) ? 0 : t1;
          lightTrans[cellIndex(n, x, y, z)] = pyroVolumeCubeTransmittance(
            sampleDensity, from, dir, segmentLength, lightSteps, norm,
          );
        }
      }
    }
  }

  const px = n * n;
  const colorPlane = [new Float32Array(px), new Float32Array(px), new Float32Array(px), new Float32Array(px)];
  const motionPlane = [new Float32Array(px), new Float32Array(px), new Float32Array(px), new Float32Array(px)];
  const normalPlane = [new Float32Array(px), new Float32Array(px), new Float32Array(px), new Float32Array(px)];
  const temperaturePlane = [new Float32Array(px), new Float32Array(px)];
  const tau = new Float32Array(px);

  const densColumn = new Float64Array(n);
  const tempColumn = new Float64Array(n);
  const tsColumn = new Float64Array(n);

  for (let gy = 0; gy < n; gy++) {
    for (let gx = 0; gx < n; gx++) {
      // March order: front (z = n-1) to back (z = 0).
      for (let k = 0; k < n; k++) {
        const z = n - 1 - k;
        const i = cellIndex(n, gx, gy, z);
        densColumn[k] = dens[i];
        tempColumn[k] = temp[i];
        tsColumn[k] = lightTrans ? lightTrans[i] : 1;
      }
      const marched = pyroVolumeShadeMarch(densColumn, tempColumn, {
        segLen: cell,
        norm,
        color: PYRO_FLIPBOOK_VOLUME_COLOR,
        tempAmount: PYRO_FLIPBOOK_TEMP_AMOUNT,
        phaseG: options.phaseG,
        phaseCos,
        multiScatter: options.multiScatter,
        lightTransmittance: lightTrans ? tsColumn : null,
        selfShadow: options.shadowSteps > 0,
      });
      // Motion and temperature use the Beer-Lambert weights
      // of pyroVolumeBeerLambert (every sample contributes
      // its max(0, density) weight — no gate, no early-out),
      // so the temperature pass IS that twin's temperature
      // and the motion pass is the same weighting applied to
      // the velocity: the values of the material that
      // contributes to the pixel.
      let transmittance = 1;
      let wSum = 0;
      let mvx = 0;
      let mvy = 0;
      let mvz = 0;
      let tAcc = 0;
      // Optical depth of the whole column (the normal pass's
      // heightfield).
      let tauSum = 0;
      for (let k = 0; k < n; k++) {
        const z = n - 1 - k;
        const i = cellIndex(n, gx, gy, z);
        const d = Math.max(0, densColumn[k]);
        const a = 1 - Math.exp(-d * norm * cell);
        const w = transmittance * a;
        wSum += w;
        mvx += w * fields.velocity[0][i];
        mvy += w * fields.velocity[1][i];
        mvz += w * fields.velocity[2][i];
        tAcc += w * Math.max(0, tempColumn[k]);
        tauSum += d * norm * cell;
        transmittance *= 1 - a;
      }
      // Image row 0 (top) is the grid's largest y.
      const out = gx + n * (n - 1 - gy);
      colorPlane[0][out] = marched.color[0];
      colorPlane[1][out] = marched.color[1];
      colorPlane[2][out] = marched.color[2];
      colorPlane[3][out] = marched.alpha;
      motionPlane[3][out] = marched.alpha;
      normalPlane[3][out] = marched.alpha;
      temperaturePlane[1][out] = marched.alpha;
      if (wSum > 1e-12) {
        motionPlane[0][out] = mvx / wSum;
        motionPlane[1][out] = mvy / wSum;
        motionPlane[2][out] = mvz / wSum;
        temperaturePlane[0][out] = tAcc / wSum;
      }
      tau[out] = tauSum;
    }
  }

  // Normals from the optical-depth heightfield (central
  // differences in cell units, one-sided at the borders).
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const xm = Math.max(0, col - 1);
      const xp = Math.min(n - 1, col + 1);
      const ym = Math.max(0, row - 1);
      const yp = Math.min(n - 1, row + 1);
      const dTauDx = (tau[row * n + xp] - tau[row * n + xm]) / (xp - xm);
      // Image rows run opposite to grid y: a step down one row
      // is a step down in world y.
      const dTauDy = (tau[ym * n + col] - tau[yp * n + col]) / (yp - ym);
      const inv = 1 / Math.hypot(dTauDx, dTauDy, 1);
      const out = row * n + col;
      normalPlane[0][out] = -dTauDx * inv;
      normalPlane[1][out] = -dTauDy * inv;
      normalPlane[2][out] = inv;
    }
  }

  const image = (passId: PyroFlipbookPassId, planes: Float32Array[]): PyroFlipbookPassImage => ({
    passId,
    channels: pyroFlipbookPassSpec(passId).channels.map((c) => c.name),
    planes,
  });
  return {
    ok: true,
    value: {
      index,
      durationSeconds,
      passes: [
        image('color', colorPlane),
        image('motion', motionPlane),
        image('normal', normalPlane),
        image('temperature', temperaturePlane),
      ],
    },
  };
}

/** VolumeGrid (the U4-7b readback) -> flipbook frame fields. */
export function pyroFlipbookFieldsFromVolumeGrid(
  grid: VolumeGrid,
): PyroFlipbookResult<PyroFlipbookFrameFields> {
  const [dx, dy, dz] = grid.dims;
  if (dx !== dy || dy !== dz || dx < 1) {
    return fail(`フリップブックは立方体の格子だけを対象にします（${grid.dims.join('x')}）。`);
  }
  const density = grid.channels.density;
  const temperature = grid.channels.temperature;
  const velocity = grid.channels.velocity;
  if (!density || !temperature || !velocity) {
    const missing = [
      density ? null : 'density',
      temperature ? null : 'temperature',
      velocity ? null : 'velocity',
    ].filter(Boolean).join(', ');
    return fail(`フリップブックに必要な場が体積格子にありません（${missing}）。`);
  }
  if (velocity.components.length !== 3) {
    return fail(`フリップブックの速度場の成分数が3ではありません（${velocity.components.length}）。`);
  }
  return {
    ok: true,
    value: {
      resolution: dx,
      density: density.components[0].values,
      temperature: temperature.components[0].values,
      velocity: [velocity.components[0].values, velocity.components[1].values, velocity.components[2].values],
      halfExtent: (grid.spacing * dx) / 2,
    },
  };
}

/* ---------------- sheet assembly / readback ---------------- */

/** Tile every frame's image of one pass into the sheet. */
export function assemblePyroFlipbookSheet(
  frames: readonly PyroFlipbookFrame[],
  layout: PyroFlipbookLayout,
  passId: PyroFlipbookPassId,
): PyroFlipbookResult<{ channels: string[]; planes: Float32Array[] }> {
  if (frames.length !== layout.frameCount) {
    return fail(`フリップブックのフレーム数 ${frames.length} が配置の ${layout.frameCount} と一致しません。`);
  }
  const spec = pyroFlipbookPassSpec(passId);
  const planes = spec.channels.map(() => new Float32Array(layout.sheetWidth * layout.sheetHeight));
  for (let f = 0; f < frames.length; f++) {
    const image = frames[f].passes.find((p) => p.passId === passId);
    if (!image) return fail(`フリップブックのフレーム ${f} にパス「${passId}」がありません。`);
    const { x: ox, y: oy } = pyroFlipbookCellOrigin(layout, f);
    for (let c = 0; c < planes.length; c++) {
      const src = image.planes[c];
      if (!src || src.length !== layout.cellWidth * layout.cellHeight) {
        return fail(`フリップブックのフレーム ${f} のパス「${passId}」の寸法がセルと一致しません。`);
      }
      for (let row = 0; row < layout.cellHeight; row++) {
        const srcOff = row * layout.cellWidth;
        const dstOff = (oy + row) * layout.sheetWidth + ox;
        planes[c].set(src.subarray(srcOff, srcOff + layout.cellWidth), dstOff);
      }
    }
  }
  return { ok: true, value: { channels: spec.channels.map((c) => c.name), planes } };
}

/** Cut one frame's image of one pass back out of a sheet —
 *  the readback half of the assembly, used to verify that a
 *  written sheet reads back in the exported order. */
export function extractPyroFlipbookFrame(
  sheet: { channels: string[]; planes: Float32Array[] },
  layout: PyroFlipbookLayout,
  frame: number,
): Float32Array[] {
  const { x: ox, y: oy } = pyroFlipbookCellOrigin(layout, frame);
  return sheet.planes.map((plane) => {
    const out = new Float32Array(layout.cellWidth * layout.cellHeight);
    for (let row = 0; row < layout.cellHeight; row++) {
      const srcOff = (oy + row) * layout.sheetWidth + ox;
      out.set(plane.subarray(srcOff, srcOff + layout.cellWidth), row * layout.cellWidth);
    }
    return out;
  });
}

/** One pass sheet as EXR bytes (32-bit float, lossless). */
export function buildPyroFlipbookSheetExr(
  frames: readonly PyroFlipbookFrame[],
  layout: PyroFlipbookLayout,
  passId: PyroFlipbookPassId,
): PyroFlipbookResult<Uint8Array> {
  const sheet = assemblePyroFlipbookSheet(frames, layout, passId);
  if (!sheet.ok) return sheet;
  const bytes = encodeExr({
    width: layout.sheetWidth,
    height: layout.sheetHeight,
    channels: sheet.value.channels.map((name, i) => ({
      name,
      data: sheet.value.planes[i],
      pixelType: 'float' as const,
    })),
  });
  return { ok: true, value: bytes };
}

/* ---------------- manifest (the explanation data) ---------------- */

export interface PyroFlipbookManifest {
  format: string;
  formatVersion: number;
  app: 'Kalokagathia';
  createdAt: string;
  frameCount: number;
  /** frames / total duration — the rate the sheet replays at
   *  to reproduce the original speed. */
  fps: number;
  totalDurationSeconds: number;
  frameDurationsSeconds: number[];
  layout: {
    cols: number;
    rows: number;
    cellWidth: number;
    cellHeight: number;
    sheetWidth: number;
    sheetHeight: number;
    frameOrder: string;
    reader: string;
  };
  projection: {
    axis: string;
    viewer: string;
    marchOrder: string;
    sampling: string;
  };
  grid: {
    resolution: number;
    halfExtentWorld: number;
    cellSizeWorld: number;
    source: string;
  };
  shade: {
    densityScale: number;
    phaseG: number;
    multiScatter: number;
    shadowSteps: number;
    lightDir: [number, number, number];
    volumeColorHex: string;
    temperatureAmount: number;
  };
  alphaRepresentation: 'straight';
  passes: {
    id: PyroFlipbookPassId;
    file: string;
    meaning: string;
    encoding: string;
    channels: { name: string; meaning: string; unit: string }[];
  }[];
  excluded: { pass: string; reason: string }[];
  note: string;
}

export function buildPyroFlipbookManifest(args: {
  frames: readonly PyroFlipbookFrame[];
  layout: PyroFlipbookLayout;
  fields: PyroFlipbookFrameFields;
  options: PyroFlipbookShadeOptions;
  createdAt: string;
}): PyroFlipbookManifest {
  const durations = args.frames.map((f) => f.durationSeconds);
  const total = durations.reduce((a, b) => a + b, 0);
  const { layout, fields, options } = args;
  return {
    format: PYRO_FLIPBOOK_FORMAT,
    formatVersion: PYRO_FLIPBOOK_FORMAT_VERSION,
    app: 'Kalokagathia',
    createdAt: args.createdAt,
    frameCount: args.frames.length,
    fps: total > 0 ? args.frames.length / total : 0,
    totalDurationSeconds: total,
    frameDurationsSeconds: durations,
    layout: {
      cols: layout.cols,
      rows: layout.rows,
      cellWidth: layout.cellWidth,
      cellHeight: layout.cellHeight,
      sheetWidth: layout.sheetWidth,
      sheetHeight: layout.sheetHeight,
      frameOrder: 'frame 0 at the top-left cell, row-major (left to right, then down)',
      reader: 'lib/spriteSheet.ts spriteFrameCell / spriteFrameIndex (mode fps, fps from this manifest)',
    },
    projection: {
      axis: 'grid z',
      viewer: '+z looking toward -z; image x = grid x (right), image top row = largest grid y (up)',
      marchOrder: 'front to back, z = N-1 down to 0',
      sampling: 'cell centres, no filtering, no downscale (cell = the grid resolution)',
    },
    grid: {
      resolution: fields.resolution,
      halfExtentWorld: fields.halfExtent,
      cellSizeWorld: (2 * fields.halfExtent) / fields.resolution,
      source: 'phlox-grid (WebGL grid solver), read back through the U4-7b volume path',
    },
    shade: {
      densityScale: options.densityScale,
      phaseG: options.phaseG,
      multiScatter: options.multiScatter,
      shadowSteps: options.shadowSteps,
      lightDir: [options.lightDir[0], options.lightDir[1], options.lightDir[2]],
      volumeColorHex: '#e8e8e8',
      temperatureAmount: PYRO_FLIPBOOK_TEMP_AMOUNT,
    },
    alphaRepresentation: 'straight',
    passes: PYRO_FLIPBOOK_PASSES.map((p) => ({
      id: p.id,
      file: p.fileName,
      meaning: p.meaning,
      encoding: p.encoding,
      channels: p.channels.map((c) => ({ name: c.name, meaning: c.meaning, unit: c.unit })),
    })),
    excluded: [
      {
        pass: 'emission',
        reason:
          'Not included: the emission pass’s meaning and output form were never fixed in the design materials (determination-u74-v9v11-20261224 H-9 records it as out of scope).',
      },
    ],
    note:
      'Playback: read a pass sheet with the sprite sheet layout above; frame i occupies the cell spriteFrameCell(i, cols). Stepping at the manifest fps in the reader’s fps mode reproduces the original order and speed; frameDurationsSeconds carries each frame’s own duration for exact timing.',
  };
}

/* ---------------- the export ---------------- */

export interface PyroFlipbookExport {
  manifest: PyroFlipbookManifest;
  files: { name: string; bytes: Uint8Array }[];
}

export function buildPyroFlipbookExport(args: {
  frames: readonly PyroFlipbookFrame[];
  fields: PyroFlipbookFrameFields;
  options: PyroFlipbookShadeOptions;
  createdAt: string;
}): PyroFlipbookResult<PyroFlipbookExport> {
  const layoutResult = resolvePyroFlipbookLayout(args.frames.length, args.fields.resolution);
  if (!layoutResult.ok) return layoutResult;
  const layout = layoutResult.value;
  const files: { name: string; bytes: Uint8Array }[] = [];
  for (const spec of PYRO_FLIPBOOK_PASSES) {
    const exr = buildPyroFlipbookSheetExr(args.frames, layout, spec.id);
    if (!exr.ok) return exr;
    files.push({ name: spec.fileName, bytes: exr.value });
  }
  const manifest = buildPyroFlipbookManifest({
    frames: args.frames,
    layout,
    fields: args.fields,
    options: args.options,
    createdAt: args.createdAt,
  });
  files.push({
    name: 'flipbook.json',
    bytes: new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
  });
  return { ok: true, value: { manifest, files } };
}

/** Bundle the export into the delivery ZIP (JSZip is loaded
 *  lazily, the deterministic render's shape). */
export async function buildPyroFlipbookZip(
  exp: PyroFlipbookExport,
): Promise<{ fileName: string; buffer: ArrayBuffer }> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  for (const file of exp.files) zip.file(file.name, file.bytes);
  const buffer = await zip.generateAsync({ type: 'arraybuffer' });
  return { fileName: 'monosphere-pyro-flipbook.zip', buffer };
}

/* ---------------- capture session (request channel) ---------------- */

export interface PyroFlipbookJob {
  frames: number;
  stepsPerFrame: number;
}

export function normalizePyroFlipbookStepsPerFrame(value: number): PyroFlipbookResult<number> {
  if (!Number.isInteger(value) || value < 1 || value > 64) {
    return fail(`フリップブックの stepsPerFrame は1〜64の整数で指定してください（指定値: ${value}）。`);
  }
  return { ok: true, value };
}

interface PyroFlipbookSession {
  job: PyroFlipbookJob;
  /** Shade options, resolved by the serve side (which owns
   *  the live config) when the first frame is taken. */
  options: PyroFlipbookShadeOptions | null;
  frames: PyroFlipbookFrame[];
  /** Resolution / halfExtent of the first frame — the sheet
   *  is one grid's evolution, so later frames must match. */
  gridShape: { resolution: number; halfExtent: number } | null;
  stepsSeen: number;
  accumulatedDt: number;
  settle: (result: PyroFlipbookResult<PyroFlipbookExport>) => void;
  timer: ReturnType<typeof setTimeout>;
}

let session: PyroFlipbookSession | null = null;

/**
 * Ask the running simulation for a flipbook of the Pyro grid.
 * Resolves with the assembled export once the session has
 * taken its frames, or with the reason when the grid cannot
 * answer (WebGPU session, grid off, a field missing, the
 * layout refused, or no frame answered within the timeout).
 */
export function requestPyroFlipbook(
  job: PyroFlipbookJob,
  timeoutMs = 180000,
): Promise<PyroFlipbookResult<PyroFlipbookExport>> {
  return new Promise((resolve) => {
    if (session) {
      resolve(fail('フリップブックの書き出しが既に進行中です。完了を待ってから再度実行してください。'));
      return;
    }
    const layoutCheck = resolvePyroFlipbookLayout(job.frames, 1);
    if (!layoutCheck.ok) {
      resolve(layoutCheck);
      return;
    }
    const stride = normalizePyroFlipbookStepsPerFrame(job.stepsPerFrame);
    if (!stride.ok) {
      resolve(stride);
      return;
    }
    const timer = setTimeout(() => {
      if (session && session.settle === resolve) {
        session = null;
        resolve(fail('シミュレーションのフレームが進んでいないため、フリップブックを取り出せませんでした。'));
      }
    }, timeoutMs);
    session = {
      job: { frames: job.frames, stepsPerFrame: stride.value },
      options: null,
      frames: [],
      gridShape: null,
      stepsSeen: 0,
      accumulatedDt: 0,
      settle: resolve,
      timer,
    };
  });
}

function finishSession(result: PyroFlipbookResult<PyroFlipbookExport>): void {
  const current = session;
  session = null;
  if (!current) return;
  clearTimeout(current.timer);
  current.settle(result);
}

/**
 * Called by the simulation loop every frame, next to
 * servePyroVolumeRequests; `capture` runs only while a
 * flipbook session is collecting (with no session this
 * returns at once and nothing is read back — the feature's
 * no-request identity). One frame is captured per
 * stepsPerFrame stepped frames; the frame's duration is the
 * sum of those steps' dts.
 */
export function servePyroFlipbookRequests(
  capture: () => VolumeResult<VolumeGrid>,
  dtSeconds: number,
  resolveOptions: () => PyroFlipbookShadeOptions,
): void {
  const current = session;
  if (!current) return;
  current.stepsSeen += 1;
  current.accumulatedDt += dtSeconds;
  if (current.stepsSeen < current.job.stepsPerFrame) return;
  const duration = current.accumulatedDt;
  current.stepsSeen = 0;
  current.accumulatedDt = 0;
  if (!current.options) {
    try {
      current.options = resolveOptions();
    } catch (error) {
      finishSession(fail(`フリップブックの設定解決に失敗しました（${error instanceof Error ? error.message : String(error)}）。`));
      return;
    }
  }
  const options = current.options;
  let grid: VolumeResult<VolumeGrid>;
  try {
    grid = capture();
  } catch (error) {
    finishSession(fail(`フリップブックの取り出しに失敗しました（${error instanceof Error ? error.message : String(error)}）。`));
    return;
  }
  if (!grid.ok) {
    finishSession(grid);
    return;
  }
  const fields = pyroFlipbookFieldsFromVolumeGrid(grid.value);
  if (!fields.ok) {
    finishSession(fields);
    return;
  }
  if (!current.gridShape) {
    current.gridShape = { resolution: fields.value.resolution, halfExtent: fields.value.halfExtent };
  } else if (
    fields.value.resolution !== current.gridShape.resolution
    || fields.value.halfExtent !== current.gridShape.halfExtent
  ) {
    // A mid-session grid change would mix two grids into one
    // sheet; end with the reason instead of mixing silently.
    finishSession(fail(
      `フリップブックの収集中に格子が変わりました（解像度 ${current.gridShape.resolution} → ${fields.value.resolution}）。最初から取り直してください。`,
    ));
    return;
  }
  const built = buildPyroFlipbookFrame(fields.value, options, current.frames.length, duration);
  if (!built.ok) {
    finishSession(built);
    return;
  }
  current.frames.push(built.value);
  if (current.frames.length < current.job.frames) return;
  const exp = buildPyroFlipbookExport({
    frames: current.frames,
    fields: fields.value,
    options,
    createdAt: new Date().toISOString(),
  });
  finishSession(exp);
}

/** Test hook: whether a session is collecting. */
export function pyroFlipbookSessionActive(): boolean {
  return session !== null;
}
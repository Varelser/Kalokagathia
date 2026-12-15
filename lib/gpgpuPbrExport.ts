/**
 * PBR export wiring — unit 1 (core).
 *
 * The export renderer (lib/gpgpuPbrRender.ts +
 * lib/gpgpuPbrRenderGl.ts) was complete but had no caller:
 * `createPbrExportRenderer` was referenced nowhere in the
 * product. This module is the orchestration the capture path
 * calls when the export renderer is enabled
 * (gpgpuPbrRenderFull, via pbrRenderFullActive):
 *
 *   positions (CPU copy from the main engine's diag
 *   snapshot, requested over the window-event bridge in
 *   lib/gpgpuPbrExportEvents.ts and repacked by
 *   pbrParticlesFromDiagPositions) -> particle grid
 *   (buildPbrParticleGrid) -> scene (pbrRenderSceneFromConfig
 *   with the live view camera) -> accumulate in batches ->
 *   readLinear (raw sums) -> divide by total samples ->
 *   ACES (the renderer's own fit) -> sRGB -> canvas.
 *
 * The canvas then flows through the capture path's existing
 * crop / encode / save plumbing, so formats and filenames
 * behave exactly like a raster capture. When the export
 * renderer is off — or creation fails (no WebGPU and no
 * WebGL2) — the caller keeps the raster path untouched.
 * New config keys: none.
 *
 * Known unit-1 limitations (recorded, not hidden):
 * - The positions bridge serves the WebGPU route only; on
 *   the WebGL route the answer is null and the capture falls
 *   back to raster.
 * - The snapshot is the latest completed diag frame, which
 *   can lag the live view by a frame or two while the
 *   simulation runs.
 * - Camera: focal = 1 / tan(fov/2) from the live camera's
 *   vertical fov, in the renderer's normalised frame; the
 *   renderer's horizontal axis spans the same -1..1 range
 *   as the vertical, so a wide export's horizontal fov is
 *   an approximation of the preview's.
 * - Particle radius: the product's representative world
 *   diameter (lib/motionBlur.ts's
 *   motionBlurPointDiameterWorld — the definition the S4
 *   shadow caster recorded), halved.
 */

import {
  buildPbrParticleGrid,
  pbrRenderSceneFromConfig,
  resolvePbrRenderParams,
  type PbrRenderCamera,
  type PbrRenderConfigLike,
} from './gpgpuPbrRender';
import { encodeExr, type ExrChannelData } from './gpgpuPbrExr';

/** Local twin of the renderer's (unexported) V3 tuple. */
type V3 = [number, number, number];
import { createPbrExportRenderer } from './gpgpuPbrRenderGl';
import { motionBlurPointDiameterWorld } from './motionBlur';
import {
  PBR_EXPORT_POSITIONS_EVENT,
  PBR_EXPORT_POSITIONS_REQUEST_EVENT,
} from './gpgpuPbrExportEvents';

/** The config fields this module reads beyond the renderer's own. */
export interface PbrExportConfig extends PbrRenderConfigLike {
  gpgpuSize?: number;
  gpgpuBounceRadius?: number;
  gpgpuPbrRenderAdaptive?: boolean;
  /** Unit J: the export format ('cryptomatte' adds the
   *  FLOAT cryptomatte file to the EXR set). */
  gpgpuPbrExportFormat?: string;
}

export interface PbrExportViewCamera {
  pos: V3;
  target: V3;
  /** Vertical field of view, degrees (the live camera's). */
  fovDeg: number;
}

export interface PbrExportRequest {
  config: PbrExportConfig;
  /** xyz-packed particle centres (Float32Array, length 3N). */
  centers: Float32Array;
  /** Mask unit 2: per-particle speed magnitudes / ages for
   *  the layer-mask evaluation, aligned with centers. */
  speeds?: Float32Array;
  ages?: Float32Array;
  /** Particle world radius used for the grid and spheres. */
  radius: number;
  camera: PbrExportViewCamera;
  resX: number;
  resY: number;
  /** Progress callback: samples done / samples requested. */
  onProgress?: (done: number, total: number) => void;
  /** Cooperative cancel check, polled between batches. */
  shouldCancel?: () => boolean;
  /** Called once when the export stops via shouldCancel,
   *  so the caller can tell a cancel from a failure (both
   *  return null). */
  onCancel?: () => void;
}

/** The product's representative particle world radius. */
export function pbrExportParticleRadius(config: PbrExportConfig): number {
  const diameter = motionBlurPointDiameterWorld(
    typeof config.gpgpuSize === 'number' ? config.gpgpuSize : 0,
    typeof config.gpgpuBounceRadius === 'number' ? config.gpgpuBounceRadius : 0,
  );
  return Math.max(diameter / 2, 1e-4);
}

/**
 * Ask the GPGPU system for the current particle positions
 * over the window-event bridge. Resolves null on timeout or
 * when the answerer reports no snapshot.
 */
export function requestPbrExportPositions(timeoutMs = 8000): Promise<Float32Array | null> {
  return requestPbrExportParticleData(timeoutMs).then((d) => d?.positions ?? null);
}

/** The full particle data an answer carries (mask unit 2). */
export interface PbrExportParticleData {
  positions: Float32Array;
  velocities: Float32Array | null;
}

/**
 * Ask the GPGPU system for the current particle data over
 * the window-event bridge. Resolves null on timeout or when
 * the answerer reports no snapshot; velocities is null when
 * the answerer does not carry them.
 */
export function requestPbrExportParticleData(timeoutMs = 8000): Promise<PbrExportParticleData | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: PbrExportParticleData | null) => {
      if (settled) return;
      settled = true;
      window.removeEventListener(PBR_EXPORT_POSITIONS_EVENT, onAnswer);
      resolve(value);
    };
    const onAnswer = (ev: Event) => {
      const detail = (ev as CustomEvent<{ positions?: Float32Array | null; velocities?: Float32Array | null }>).detail;
      const positions = detail?.positions ?? null;
      finish(positions ? { positions, velocities: detail?.velocities ?? null } : null);
    };
    window.addEventListener(PBR_EXPORT_POSITIONS_EVENT, onAnswer);
    window.setTimeout(() => finish(null), timeoutMs);
    window.dispatchEvent(new CustomEvent(PBR_EXPORT_POSITIONS_REQUEST_EVENT));
  });
}

/** Ages (seconds) from a diag position array (w per particle). */
export function pbrExportAgesFromPositions(positions: Float32Array): Float32Array {
  const count = Math.floor(positions.length / 4);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = positions[i * 4 + 3];
  return out;
}

/** Speed magnitudes from a velocity array (xyz per particle). */
export function pbrExportSpeedsFromVelocities(velocities: Float32Array): Float32Array {
  const count = Math.floor(velocities.length / 3);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const x = velocities[i * 3];
    const y = velocities[i * 3 + 1];
    const z = velocities[i * 3 + 2];
    out[i] = Math.sqrt(x * x + y * y + z * z);
  }
  return out;
}

/** The renderer's camera from a live view camera. */
export function pbrExportCamera(view: PbrExportViewCamera): PbrRenderCamera {
  const fov = Math.max(5, Math.min(170, view.fovDeg)) * Math.PI / 180;
  const focal = 1 / Math.tan(fov / 2);
  const dx = view.pos[0] - view.target[0];
  const dy = view.pos[1] - view.target[1];
  const dz = view.pos[2] - view.target[2];
  const focusDist = Math.max(1e-3, Math.sqrt(dx * dx + dy * dy + dz * dz));
  return { pos: [...view.pos] as V3, target: [...view.target] as V3, focal, focusDist };
}

/** ACES fit identical to the renderer's kaloPtAces. */
export function pbrExportAces(x: number): number {
  const v = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  return Math.max(0, Math.min(1, v));
}

export function pbrExportSrgb(x: number): number {
  return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

/**
 * Linear means (RGBA Float32Array, length resX*resY*4) to a
 * display canvas. The canvas factory is injectable so the
 * tone mapping is unit-testable without a DOM.
 */
/**
 * AOV channels the export can save (unit 3). The scene's
 * aov selector picks one channel per accumulation run, so
 * each selected channel costs a full re-accumulation.
 * 'radiance' channels present like the beauty (ACES +
 * sRGB); 'data' channels present raw, exactly as the
 * renderer's own present does (normal is stored as
 * n*0.5+0.5, depth as 1 - hitT/34, ID as flat levels).
 * Cryptomatte (aov 6 / 7) is not an AOV channel here:
 * unit J exports it as its own FLOAT EXR file, driven
 * by the export format (see renderPbrExportSetExr).
 */
export interface PbrExportAovChannel {
  key: string;
  aov: number;
  suffix: string;
  kind: 'radiance' | 'data';
}

export const PBR_EXPORT_AOV_CHANNELS: readonly PbrExportAovChannel[] = [
  { key: 'diffuse', aov: 1, suffix: '-diffuse', kind: 'radiance' },
  { key: 'specular', aov: 2, suffix: '-specular', kind: 'radiance' },
  { key: 'normal', aov: 3, suffix: '-normal', kind: 'data' },
  { key: 'depth', aov: 4, suffix: '-depth', kind: 'data' },
  { key: 'id', aov: 5, suffix: '-id', kind: 'data' },
];

/**
 * Present a data AOV (per-pixel RGBA averages, already
 * divided by the sample count) as a canvas: clamp to
 * 0..1 and write the bytes directly — no tone map, no
 * gamma — mirroring the renderer's own data-AOV present.
 */
export function pbrExportDataToCanvas(
  values: Float32Array,
  resX: number,
  resY: number,
  makeCanvas: (w: number, h: number) => HTMLCanvasElement =
    (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; },
): HTMLCanvasElement | null {
  const canvas = makeCanvas(resX, resY);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const img = ctx.createImageData(resX, resY);
  const d = img.data;
  const n = resX * resY;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const v = values[i * 4 + c];
      d[i * 4 + c] = Math.round(Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0)) * 255);
    }
    d[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export function pbrExportLinearToCanvas(
  linear: Float32Array,
  resX: number,
  resY: number,
  makeCanvas: (w: number, h: number) => HTMLCanvasElement =
    (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; },
): HTMLCanvasElement | null {
  const canvas = makeCanvas(resX, resY);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const img = ctx.createImageData(resX, resY);
  const d = img.data;
  const n = resX * resY;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const v = linear[i * 4 + c];
      const tone = pbrExportAces(Number.isFinite(v) && v > 0 ? v : 0);
      d[i * 4 + c] = Math.round(pbrExportSrgb(tone) * 255);
    }
    d[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Run the export render and return the tone-mapped canvas,
 * or null when no export renderer is available (the caller
 * then keeps the raster capture). Batches of 32 samples
 * keep the page responsive and feed the progress callback.
 */
export async function renderPbrExportCanvas(req: PbrExportRequest): Promise<HTMLCanvasElement | null> {
  const params = resolvePbrRenderParams(req.config);
  const made = await createPbrExportRenderer(req.resX, req.resY);
  if (!made) return null;
  const renderer = made.renderer;
  try {
    const grid = buildPbrParticleGrid(req.centers, req.radius, { speeds: req.speeds, ages: req.ages });
    const scene = pbrRenderSceneFromConfig(req.config, {
      camera: pbrExportCamera(req.camera),
      particles: grid,
      mesh: null,
    });
    renderer.setScene(scene, params, 0);
    const total = Math.max(4, Math.round(params.samples / 4) * 4);
    if (req.config.gpgpuPbrRenderAdaptive === true) {
      await renderer.renderAdaptive();
      req.onProgress?.(renderer.totalSamples(), total);
    } else {
      let done = 0;
      while (done < total) {
        if (req.shouldCancel?.()) { req.onCancel?.(); return null; }
        const batch = Math.min(32, total - done);
        renderer.accumulate(batch);
        done += batch;
        req.onProgress?.(done, total);
        // Yield so progress UI and input stay alive.
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    const sums = await renderer.readLinear();
    const spp = Math.max(1, renderer.totalSamples());
    const linear = new Float32Array(sums.length);
    for (let i = 0; i < sums.length; i++) linear[i] = sums[i] / spp;
    return pbrExportLinearToCanvas(linear, req.resX, req.resY);
  } finally {
    renderer.dispose();
  }
}

/** One saved AOV image from a set export. */
export interface PbrExportAovImage {
  key: string;
  suffix: string;
  canvas: HTMLCanvasElement;
}

/** The result of a set export: the beauty plus the AOVs. */
export interface PbrExportSet {
  beauty: HTMLCanvasElement;
  aovs: PbrExportAovImage[];
}

export interface PbrExportSetRequest extends PbrExportRequest {
  /** AOV channel keys (PBR_EXPORT_AOV_CHANNELS) to render
   *  and save alongside the beauty. Unknown keys are
   *  ignored; the table order fixes the render order. */
  aovChannels?: readonly string[];
}

/**
 * One rendered pass of a set export, as linear means
 * (stride 4 per pixel, matching readLinear/readAovLinear).
 */
interface PbrExportPass {
  key: string;
  suffix: string;
  kind: 'radiance' | 'data';
  linear: Float32Array;
}

interface PbrExportPasses {
  beauty: Float32Array;
  aovs: PbrExportPass[];
  /** Unit J: the raw cryptomatte accumulation
   *  (k1, c1, k2, c2 per pixel) and its sample count,
   *  present only when the format asks for it. */
  crypto?: { data: Float32Array; spp: number };
}

/**
 * The shared pass machinery of the set exports (units 3
 * and 4): the beauty plus one accumulation run per
 * selected AOV channel, with progress reported across the
 * whole set and a cancel in any pass aborting everything
 * (null), so nothing is saved. Conversion to files —
 * canvases for the raster formats, EXR bytes for the EXR
 * form — happens in the callers.
 */
async function runPbrExportPasses(req: PbrExportSetRequest): Promise<PbrExportPasses | null> {
  const wanted = (req.aovChannels ?? []).filter((k) => typeof k === 'string');
  const channels = PBR_EXPORT_AOV_CHANNELS.filter((c) => wanted.includes(c.key));
  const params = resolvePbrRenderParams(req.config);
  const made = await createPbrExportRenderer(req.resX, req.resY);
  if (!made) return null;
  const renderer = made.renderer;
  try {
    const grid = buildPbrParticleGrid(req.centers, req.radius, { speeds: req.speeds, ages: req.ages });
    const scene = pbrRenderSceneFromConfig(req.config, {
      camera: pbrExportCamera(req.camera),
      particles: grid,
      mesh: null,
    });
    const total = Math.max(4, Math.round(params.samples / 4) * 4);
    const grandTotal = total * (1 + channels.length + (req.config.gpgpuPbrExportFormat === 'cryptomatte' ? 1 : 0));
    let grandDone = 0;
    const accumulatePass = async (): Promise<boolean> => {
      if (req.config.gpgpuPbrRenderAdaptive === true) {
        if (req.shouldCancel?.()) { req.onCancel?.(); return false; }
        await renderer.renderAdaptive();
        grandDone += total;
        req.onProgress?.(grandDone, grandTotal);
        return true;
      }
      let done = 0;
      while (done < total) {
        if (req.shouldCancel?.()) { req.onCancel?.(); return false; }
        const batch = Math.min(32, total - done);
        renderer.accumulate(batch);
        done += batch;
        grandDone += batch;
        req.onProgress?.(grandDone, grandTotal);
        await new Promise((r) => setTimeout(r, 0));
      }
      return true;
    };
    const readMeans = async (aov: boolean): Promise<Float32Array> => {
      const sums = aov ? await renderer.readAovLinear() : await renderer.readLinear();
      const spp = Math.max(1, renderer.totalSamples());
      const out = new Float32Array(sums.length);
      for (let i = 0; i < sums.length; i++) out[i] = sums[i] / spp;
      return out;
    };
    scene.aov = 0;
    renderer.setScene(scene, params, 0);
    if (!(await accumulatePass())) return null;
    const beauty = await readMeans(false);
    const aovs: PbrExportPass[] = [];
    for (const ch of channels) {
      scene.aov = ch.aov;
      renderer.setScene(scene, params, 0);
      renderer.clearAccumulation();
      if (!(await accumulatePass())) return null;
      const linear = await readMeans(true);
      aovs.push({ key: ch.key, suffix: ch.suffix, kind: ch.kind, linear });
    }
    let crypto: PbrExportPasses['crypto'];
    if (req.config.gpgpuPbrExportFormat === 'cryptomatte') {
      // Unit J: one more accumulation with the renderer's
      // cryptomatte accumulation enabled for this pass
      // only (the caller's own config is not changed).
      const cryptoParams = resolvePbrRenderParams({ ...req.config, gpgpuPbrRenderCryptomatte: true });
      scene.aov = 6;
      renderer.setScene(scene, cryptoParams, 0);
      renderer.clearAccumulation();
      if (!(await accumulatePass())) return null;
      crypto = { data: await renderer.readCrypto(), spp: Math.max(1, renderer.totalSamples()) };
    }
    return { beauty, aovs, crypto };
  } finally {
    renderer.dispose();
  }
}

/**
 * Render the beauty plus the selected AOV channels
 * (unit 3) as canvases for the raster save formats. With
 * no channels selected this is exactly
 * renderPbrExportCanvas plus an empty aovs list.
 */
export async function renderPbrExportSet(req: PbrExportSetRequest): Promise<PbrExportSet | null> {
  const passes = await runPbrExportPasses(req);
  if (!passes) return null;
  const beauty = pbrExportLinearToCanvas(passes.beauty, req.resX, req.resY);
  if (!beauty) return null;
  const aovs: PbrExportAovImage[] = [];
  for (const pass of passes.aovs) {
    const canvas = pass.kind === 'radiance'
      ? pbrExportLinearToCanvas(pass.linear, req.resX, req.resY)
      : pbrExportDataToCanvas(pass.linear, req.resX, req.resY);
    if (!canvas) return null;
    aovs.push({ key: pass.key, suffix: pass.suffix, canvas });
  }
  return { beauty, aovs };
}

/** One EXR file of a set export. */
export interface PbrExportExrFile {
  key: string;
  suffix: string;
  bytes: Uint8Array;
}

/** The result of an EXR set export: the beauty plus AOVs. */
export interface PbrExportExrSet {
  beauty: Uint8Array;
  aovs: PbrExportExrFile[];
}

function exrChannelsFromLinear(linear: Float32Array, count: number, single: boolean): ExrChannelData[] {
  if (single) {
    const y = new Float32Array(count);
    for (let i = 0; i < count; i++) y[i] = linear[i * 4];
    return [{ name: 'Y', data: y }];
  }
  const r = new Float32Array(count);
  const g = new Float32Array(count);
  const b = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    r[i] = linear[i * 4];
    g[i] = linear[i * 4 + 1];
    b[i] = linear[i * 4 + 2];
  }
  return [
    { name: 'R', data: r },
    { name: 'G', data: g },
    { name: 'B', data: b },
  ];
}

/**
 * Render the beauty plus the selected AOV channels as
 * linear EXR files (unit 4). The values are the raw
 * accumulation means — no tone mapping, no gamma — stored
 * as half floats. Beauty / Diffuse / Specular / Normal
 * carry R,G,B; Depth and ID are single-valued per pixel
 * in the kernel output and are written as one Y channel.
 * A cancel anywhere aborts the set (null), so nothing is
 * saved, exactly as in the raster form.
 */
export async function renderPbrExportSetExr(req: PbrExportSetRequest): Promise<PbrExportExrSet | null> {
  const passes = await runPbrExportPasses(req);
  if (!passes) return null;
  const count = req.resX * req.resY;
  const beauty = encodeExr({
    width: req.resX,
    height: req.resY,
    channels: exrChannelsFromLinear(passes.beauty, count, false),
  });
  const aovs: PbrExportExrFile[] = [];
  for (const pass of passes.aovs) {
    const single = pass.key === 'depth' || pass.key === 'id';
    aovs.push({
      key: pass.key,
      suffix: pass.suffix,
      bytes: encodeExr({
        width: req.resX,
        height: req.resY,
        channels: exrChannelsFromLinear(pass.linear, count, single),
      }),
    });
  }
  if (passes.crypto) {
    const { channels, manifest } = pbrExportCryptoExrChannels(passes.crypto.data, passes.crypto.spp, count);
    aovs.push({
      key: 'cryptomatte',
      suffix: '-cryptomatte',
      bytes: encodeExr({
        width: req.resX,
        height: req.resY,
        channels,
        attributes: pbrExportCryptoExrAttributes(manifest),
      }),
    });
  }
  return { beauty, aovs };
}

/** MurmurHash3_x86_32 (seed 0) over the UTF-8 bytes
 *  of a string. Unit #245: used only to derive the
 *  cryptomatte layer metadata key below (the method
 *  the Cryptomatte specification suggests); object
 *  IDs keep the product key derivation declared in
 *  the 'hash' attribute. */
export function pbrExportMurmurHash3_32(text: string): number {
  const bytes = new TextEncoder().encode(text);
  const len = bytes.length;
  let h = 0;
  const nblocks = Math.floor(len / 4);
  for (let i = 0; i < nblocks; i++) {
    let k = bytes[i * 4] | (bytes[i * 4 + 1] << 8) | (bytes[i * 4 + 2] << 16) | (bytes[i * 4 + 3] << 24);
    k = Math.imul(k, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, 0x1b873593);
    h ^= k;
    h = (h << 13) | (h >>> 19);
    h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  }
  let k = 0;
  const tail = len & 3;
  const at = nblocks * 4;
  if (tail === 3) k ^= bytes[at + 2] << 16;
  if (tail >= 2) k ^= bytes[at + 1] << 8;
  if (tail >= 1) {
    k ^= bytes[at];
    k = Math.imul(k, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, 0x1b873593);
    h ^= k;
  }
  h ^= len;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** The cryptomatte layer metadata key for a layer
 *  name: the first seven characters of the hex
 *  MurmurHash3_32 of the name, as the specification
 *  suggests. Header attributes are indexed by this
 *  key ('cryptomatte/<key>/name', and so on). */
export function pbrExportCryptoLayerKey(layerName: string): string {
  return pbrExportMurmurHash3_32(layerName).toString(16).padStart(8, '0').slice(0, 7);
}

const cryptoIdView = new DataView(new ArrayBuffer(4));

/** The specification's uint32_to_float32 conversion
 *  of a key: the float stored in the ID channels is
 *  the key's bit pattern with the exponent clamped
 *  into [1, 254] (an exponent of 0 or 255 has its
 *  lowest bit toggled), NOT the key's numeric value
 *  (unit #245; unit J stored the number itself while
 *  declaring this conversion). */
export function pbrExportCryptoIdFloat(key: number): number {
  let bits = key >>> 0;
  const exp = (bits >>> 23) & 0xff;
  if (exp === 0 || exp === 255) bits = (bits ^ 0x800000) >>> 0;
  cryptoIdView.setUint32(0, bits);
  return cryptoIdView.getFloat32(0);
}

/** The manifest ID of a key: the 8-digit hex of the
 *  converted float's bits (the specification writes
 *  the bytes of the 32-bit float hash as hex). */
export function pbrExportCryptoIdHex(key: number): string {
  cryptoIdView.setFloat32(0, pbrExportCryptoIdFloat(key));
  return cryptoIdView.getUint32(0).toString(16).padStart(8, '0');
}

/** The cryptomatte header attributes, indexed by the
 *  layer metadata key as the specification requires
 *  (unit #245; unit J wrote them without the key).
 *  The manifest maps names to converted IDs (see
 *  pbrExportCryptoExrChannels). */
export function pbrExportCryptoExrAttributes(manifest: Record<string, string>): Record<string, string> {
  const layer = `cryptomatte/${pbrExportCryptoLayerKey('cryptomatte')}`;
  return {
    [`${layer}/conversion`]: 'uint32_to_float32',
    [`${layer}/hash`]: 'KalokagathiaB7 (product key derivation, not MurmurHash3_32)',
    [`${layer}/manifest`]: JSON.stringify(manifest),
    [`${layer}/name`]: 'cryptomatte',
  };
}

/** Unit J: the manifest name for one cryptomatte key,
 *  in the key derivation's own vocabulary (the host twin
 *  pbrRenderCryptoKeyForHit: sphere 1, ground 2, a
 *  particle 100 + hash, miss 0). Unit #245: each
 *  particle key carries its own name
 *  ('particle/<key>'), so a reader can select one
 *  particle instead of all of them at once; the key
 *  value itself stays the particle identifier. */
export function pbrExportCryptoNameForKey(key: number): string {
  if (key === 1) return 'sphere';
  if (key === 2) return 'ground';
  if (key >= 100) return `particle/${Math.round(key)}`;
  return 'background';
}

/** Unit #245 fix: record one key in the manifest,
 * guarding the name <-> ID correspondence. The
 * specification's uint32_to_float32 conversion is
 * two-to-one on the exponent 0 / 255 bands (keys k
 * and k + 2^23 convert to the same bits), and
 * several keys share one name ('background' covers
 * every key outside 1, 2 and the particle range),
 * so an unguarded assignment can silently leave an
 * ID with no name, or a name pointing at the wrong
 * ID. Both breaks are detected here and fail the
 * export loudly instead of writing a manifest that
 * mis-resolves: a compositor selecting by name
 * would otherwise pick the wrong pixels with no
 * sign of error. The same name with the same ID
 * (one key repeated across pixels and ranks) is
 * the normal case and passes. The name and the ID
 * are both derived from the rounded key, so the
 * pair always describes the same key. */
function addPbrExportCryptoManifestEntry(
  manifest: Record<string, string>,
  idOwners: Record<string, string>,
  rawKey: number,
): void {
  const key = Math.round(rawKey);
  const name = pbrExportCryptoNameForKey(key);
  const hex = pbrExportCryptoIdHex(key);
  const byName = manifest[name];
  if (byName !== undefined && byName !== hex) {
    throw new Error(
      `cryptomatte manifest: name '${name}' is produced by keys with two different IDs (${byName} and ${hex}); the name would resolve to only one of them`,
    );
  }
  const byId = idOwners[hex];
  if (byId !== undefined && byId !== name) {
    throw new Error(
      `cryptomatte manifest: ID ${hex} is produced by both '${byId}' and '${name}'; the uint32_to_float32 conversion collides for these keys`,
    );
  }
  manifest[name] = hex;
  idOwners[hex] = name;
}

/**
 * Unit J: convert the raw cryptomatte accumulation
 * (k1, c1, k2, c2 per pixel, counts over spp samples)
 * into the FLOAT channels of the cryptomatte EXR plus
 * the header manifest. Channels follow the two-rank
 * layout the Cryptomatte specification fixes (unit
 * #245): cryptomatte00.R/.G carry rank 1's ID and
 * coverage, cryptomatte00.B/.A rank 2's ID and its
 * coverage. Coverage is the count over the total
 * sample count, so the background key (0) takes its
 * share like any other key. IDs are stored through
 * the specification's uint32_to_float32 conversion
 * (pbrExportCryptoIdFloat), and the manifest maps
 * every name that actually appears in the image to
 * its converted ID in hex (the specification's
 * direction: names are the keys, IDs the values), so
 * a compositor can resolve every ID in the file.
 * The correspondence is guarded while building:
 * if two keys would leave a name pointing at two
 * IDs, or one ID claimed by two names, the
 * conversion throws instead of writing a manifest
 * that mis-resolves (see
 * addPbrExportCryptoManifestEntry).
 */
export function pbrExportCryptoExrChannels(
  crypto: Float32Array,
  spp: number,
  count: number,
): { channels: ExrChannelData[]; manifest: Record<string, string> } {
  const id0 = new Float32Array(count);
  const cov0 = new Float32Array(count);
  const id1 = new Float32Array(count);
  const cov1 = new Float32Array(count);
  const manifest: Record<string, string> = {};
  const idOwners: Record<string, string> = {};
  const denom = Math.max(1, spp);
  for (let i = 0; i < count; i++) {
    const k1 = crypto[i * 4];
    const c1 = crypto[i * 4 + 1];
    const k2 = crypto[i * 4 + 2];
    const c2 = crypto[i * 4 + 3];
    id0[i] = pbrExportCryptoIdFloat(Math.round(k1));
    cov0[i] = c1 / denom;
    id1[i] = pbrExportCryptoIdFloat(Math.round(k2));
    cov1[i] = c2 / denom;
    addPbrExportCryptoManifestEntry(manifest, idOwners, k1);
    addPbrExportCryptoManifestEntry(manifest, idOwners, k2);
  }
  return {
    channels: [
      { name: 'cryptomatte00.A', data: cov1, pixelType: 'float' },
      { name: 'cryptomatte00.B', data: id1, pixelType: 'float' },
      { name: 'cryptomatte00.G', data: cov0, pixelType: 'float' },
      { name: 'cryptomatte00.R', data: id0, pixelType: 'float' },
    ],
    manifest,
  };
}

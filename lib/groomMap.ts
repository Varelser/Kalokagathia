/**
 * Groom map for the morph surface fibers (fiber bundle,
 * brush grooming — the consumption side).
 *
 * The groom field gains a map source: a painted (or
 * externally authored) image modulates the grooming
 * LOCALLY, on top of the existing fields — it never
 * replaces them silently. While the map is unset, still
 * decoding, or failed to decode, the caller keeps the
 * conventional field behaviour (the same readiness
 * discipline as lib/mapImageTexture.ts).
 *
 * Encoding (kept consistent with the product's map
 * grammar — colours are read raw, 0..1):
 *  - Direction: the RGB colour read as a vector,
 *    (r, g, b) * 2 - 1, normalised — the tangent-space
 *    style encoding the other direction maps use. A
 *    near-zero vector carries no direction opinion and
 *    the root falls back to the conventional field.
 *  - Length: the alpha channel scales the strand
 *    length, factor 0.25 + 0.75 * a (alpha 1 = the
 *    length key verbatim).
 *  - Curl: the luminance scales the curl key (black =
 *    no curl, white = the full key value).
 *
 * Sampling is a TOP-DOWN PROJECTION over the root
 * cloud, not UV mapping: u = x / (2R) + 0.5,
 * v = z / (2R) + 0.5 with R the cloud radius, the
 * image's top edge at +Z. Shapes without UVs are
 * therefore served by an honest projection; nothing
 * claims UVs the geometry does not have.
 */

export interface GroomMapData {
  width: number;
  height: number;
  /** RGBA, 0..1, row 0 = the image's top row. */
  rgba: Float32Array;
}

export interface GroomMapSample {
  dirX: number;
  dirY: number;
  dirZ: number;
  /** Strand-length multiplier from the alpha channel. */
  lengthFactor: number;
  /** Curl multiplier from the luminance. */
  curlFactor: number;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/**
 * Bilinear sample of the groom map at a root position.
 * Returns null outside the projected square or when the
 * sampled direction is degenerate.
 */
export function sampleGroomMap(
  map: GroomMapData,
  x: number,
  z: number,
  radius: number,
): GroomMapSample | null {
  const r = Math.max(1e-6, radius);
  const u = x / (2 * r) + 0.5;
  const v = z / (2 * r) + 0.5;
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  const { width: w, height: h, rgba } = map;
  if (w < 1 || h < 1 || rgba.length < w * h * 4) return null;
  const fx = u * (w - 1);
  // The image's top row sits at +Z (v = 1).
  const fy = (1 - v) * (h - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const px = (xx: number, yy: number, c: number): number => rgba[(yy * w + xx) * 4 + c];
  const mix = (c: number): number => {
    const a = px(x0, y0, c) * (1 - tx) + px(x1, y0, c) * tx;
    const b = px(x0, y1, c) * (1 - tx) + px(x1, y1, c) * tx;
    return a * (1 - ty) + b * ty;
  };
  const cr = clamp01(mix(0));
  const cg = clamp01(mix(1));
  const cb = clamp01(mix(2));
  const ca = clamp01(mix(3));
  let dx = cr * 2 - 1;
  let dy = cg * 2 - 1;
  let dz = cb * 2 - 1;
  const dl = Math.hypot(dx, dy, dz);
  if (dl < 1e-6) return null;
  dx /= dl; dy /= dl; dz /= dl;
  return {
    dirX: dx,
    dirY: dy,
    dirZ: dz,
    lengthFactor: 0.25 + 0.75 * ca,
    curlFactor: 0.2126 * cr + 0.7152 * cg + 0.0722 * cb,
  };
}

// ── Decode cache ───────────────────────────────────────
// Same readiness discipline as the GPU map textures:
// until the decode lands, callers see null and keep the
// conventional path. One decode per source string.

const cache = new Map<string, GroomMapData | null>();
const pending = new Map<string, Promise<GroomMapData | null>>();

export function loadGroomMap(source: string): Promise<GroomMapData | null> {
  if (!source) return Promise.resolve(null);
  const hit = cache.get(source);
  if (hit !== undefined) return Promise.resolve(hit);
  const running = pending.get(source);
  if (running) return running;
  const job = (async (): Promise<GroomMapData | null> => {
    let data: GroomMapData | null = null;
    try {
      if (typeof document !== 'undefined' && typeof Image !== 'undefined') {
        data = await new Promise<GroomMapData | null>((resolve) => {
          const img = new Image();
          img.onload = () => {
            try {
              const canvas = document.createElement('canvas');
              canvas.width = Math.max(1, img.naturalWidth || img.width);
              canvas.height = Math.max(1, img.naturalHeight || img.height);
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (!ctx) { resolve(null); return; }
              ctx.drawImage(img, 0, 0);
              const raw = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const rgba = new Float32Array(raw.data.length);
              for (let i = 0; i < raw.data.length; i++) rgba[i] = raw.data[i] / 255;
              resolve({ width: canvas.width, height: canvas.height, rgba });
            } catch {
              resolve(null);
            }
          };
          img.onerror = () => resolve(null);
          img.src = source;
        });
      }
    } catch {
      data = null;
    }
    cache.set(source, data);
    pending.delete(source);
    return data;
  })();
  pending.set(source, job);
  return job;
}

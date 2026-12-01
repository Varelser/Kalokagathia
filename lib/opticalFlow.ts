/**
 * Optical flow estimation (Golden Showcase GS-07 premise work).
 *
 * Dense Lucas-Kanade with a 3-level pyramid and 2 warp iterations
 * per level — the classical estimator the GS-07 preparation twin
 * (kalokagathia-pro, gs07_twin.py) validated the direction-
 * agreement ruler with, ported function for function so the
 * product estimator's behaviour can be checked against the twin
 * at the measurement resolution (the media sampler's 64x64) by
 * scripts/gs07-flow-estimation.test.mjs. Pure and deterministic:
 * the same two frames in, the same field out, on any runtime.
 *
 * Grids are image order (row 0 = the top row), u = +x (right),
 * v = +y (down), in px/frame — the media luma map's convention.
 * Pixels whose structure tensor is (near-)singular return
 * (0, 0): the estimator abstains there instead of inventing a
 * direction, exactly like the twin.
 */

export interface FlowField {
  width: number;
  height: number;
  /** Horizontal component, px/frame, image order. */
  u: Float32Array;
  /** Vertical component, px/frame, image order (+y = down). */
  v: Float32Array;
}

export const FLOW_LK_WINDOW = 5;
export const FLOW_PYRAMID_LEVELS = 3;
export const FLOW_WARP_ITERS = 2;
export const FLOW_DET_FLOOR = 1e-4;
/** Encoding normaliser for the supplied field: speeds at or
 *  above this many px/frame saturate the B channel. Twice the
 *  largest ground-truth speed in the registered test patterns
 *  (rotation at the frame corner, ~2.3 px/frame at 64x64) with
 *  headroom for real footage. */
export const FLOW_FIELD_MAX_SPEED = 8;

function gradient(img: Float64Array, w: number, h: number): { gx: Float64Array; gy: Float64Array } {
  // np.gradient semantics (edge_order=1, spacing 1): central
  // differences inside, one-sided at the borders.
  const gx = new Float64Array(w * h);
  const gy = new Float64Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const xm = x > 0 ? i - 1 : i;
      const xp = x < w - 1 ? i + 1 : i;
      const ym = y > 0 ? i - w : i;
      const yp = y < h - 1 ? i + w : i;
      gx[i] = x === 0 ? img[i + 1] - img[i] : x === w - 1 ? img[i] - img[i - 1] : (img[xp] - img[xm]) / 2;
      gy[i] = y === 0 ? img[i + w] - img[i] : y === h - 1 ? img[i] - img[i - w] : (img[yp] - img[ym]) / 2;
    }
  }
  return { gx, gy };
}

function boxSum(img: Float64Array, w: number, h: number, win: number): Float64Array {
  // Sum over a (win x win) window centred on each pixel, with
  // edge replication outside — the twin's integral-image form.
  const r = Math.floor(win / 2);
  const pw = w + 2 * r;
  const ph = h + 2 * r;
  const iw = pw + 1;
  const integ = new Float64Array((ph + 1) * iw);
  for (let y = 0; y < ph; y++) {
    const sy = Math.min(Math.max(y - r, 0), h - 1);
    let rowSum = 0;
    for (let x = 0; x < pw; x++) {
      const sx = Math.min(Math.max(x - r, 0), w - 1);
      rowSum += img[sy * w + sx];
      integ[(y + 1) * iw + (x + 1)] = integ[y * iw + (x + 1)] + rowSum;
    }
  }
  const out = new Float64Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const x0 = x;
      const y0 = y;
      const x1 = x + win;
      const y1 = y + win;
      out[y * w + x] = integ[y1 * iw + x1] - integ[y0 * iw + x1] - integ[y1 * iw + x0] + integ[y0 * iw + x0];
    }
  }
  return out;
}

function lucasKanadeLevel(f0: Float64Array, f1: Float64Array, w: number, h: number): { u: Float64Array; v: Float64Array } {
  const { gx, gy } = gradient(f0, w, h);
  const n = w * h;
  const xx = new Float64Array(n);
  const yy = new Float64Array(n);
  const xy = new Float64Array(n);
  const xt = new Float64Array(n);
  const yt = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const it = f1[i] - f0[i];
    xx[i] = gx[i] * gx[i];
    yy[i] = gy[i] * gy[i];
    xy[i] = gx[i] * gy[i];
    xt[i] = gx[i] * it;
    yt[i] = gy[i] * it;
  }
  const sxx = boxSum(xx, w, h, FLOW_LK_WINDOW);
  const syy = boxSum(yy, w, h, FLOW_LK_WINDOW);
  const sxy = boxSum(xy, w, h, FLOW_LK_WINDOW);
  const sxt = boxSum(xt, w, h, FLOW_LK_WINDOW);
  const syt = boxSum(yt, w, h, FLOW_LK_WINDOW);
  const u = new Float64Array(n);
  const v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const det = sxx[i] * syy[i] - sxy[i] * sxy[i];
    if (det > FLOW_DET_FLOOR) {
      u[i] = (-syy[i] * sxt[i] + sxy[i] * syt[i]) / det;
      v[i] = (sxy[i] * sxt[i] - sxx[i] * syt[i]) / det;
    }
  }
  return { u, v };
}

function bilinearAt(img: Float64Array, w: number, h: number, xs: number, ys: number): number {
  // The twin's bilinear: indices clip to the frame, the weights
  // come from the unclipped coordinate.
  const x0 = Math.floor(xs);
  const y0 = Math.floor(ys);
  const x1 = x0 + 1;
  const y1 = y0 + 1;
  const wx = xs - x0;
  const wy = ys - y0;
  const x0c = Math.min(Math.max(x0, 0), w - 1);
  const x1c = Math.min(Math.max(x1, 0), w - 1);
  const y0c = Math.min(Math.max(y0, 0), h - 1);
  const y1c = Math.min(Math.max(y1, 0), h - 1);
  const top = img[y0c * w + x0c] * (1 - wx) + img[y0c * w + x1c] * wx;
  const bot = img[y1c * w + x0c] * (1 - wx) + img[y1c * w + x1c] * wx;
  return top * (1 - wy) + bot * wy;
}

function down2(img: Float64Array, w: number, h: number): { data: Float64Array; w: number; h: number } {
  const w2 = Math.floor(w / 2);
  const h2 = Math.floor(h / 2);
  const out = new Float64Array(w2 * h2);
  for (let y = 0; y < h2; y++) {
    for (let x = 0; x < w2; x++) {
      const i = (2 * y) * w + 2 * x;
      out[y * w2 + x] = 0.25 * (img[i] + img[i + 1] + img[i + w] + img[i + w + 1]);
    }
  }
  return { data: out, w: w2, h: h2 };
}

function up2(flow: Float64Array, w0: number, h0: number, w1: number, h1: number): Float64Array {
  const out = new Float64Array(w1 * h1);
  for (let y = 0; y < h1; y++) {
    for (let x = 0; x < w1; x++) {
      const sx = (x + 0.5) / 2 - 0.5;
      const sy = (y + 0.5) / 2 - 0.5;
      out[y * w1 + x] = 2 * bilinearAt(flow, w0, h0, sx, sy);
    }
  }
  return out;
}

function warpBy(img: Float64Array, u: Float64Array, v: Float64Array, w: number, h: number): Float64Array {
  const out = new Float64Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      out[i] = bilinearAt(img, w, h, x + u[i], y + v[i]);
    }
  }
  return out;
}

/**
 * Estimate the dense flow field between two luma frames of the
 * same size (values 0..1, image order). Returns px/frame in
 * image coordinates.
 */
export function estimateOpticalFlow(
  prev: ArrayLike<number>,
  next: ArrayLike<number>,
  width: number,
  height: number,
): FlowField {
  const f0 = Float64Array.from(prev as ArrayLike<number>);
  const f1 = Float64Array.from(next as ArrayLike<number>);
  const pyr0: { data: Float64Array; w: number; h: number }[] = [{ data: f0, w: width, h: height }];
  const pyr1: { data: Float64Array; w: number; h: number }[] = [{ data: f1, w: width, h: height }];
  for (let lev = 1; lev < FLOW_PYRAMID_LEVELS; lev++) {
    pyr0.push(down2(pyr0[lev - 1].data, pyr0[lev - 1].w, pyr0[lev - 1].h));
    pyr1.push(down2(pyr1[lev - 1].data, pyr1[lev - 1].w, pyr1[lev - 1].h));
  }
  const top = pyr0[FLOW_PYRAMID_LEVELS - 1];
  let u: Float64Array = new Float64Array(top.w * top.h);
  let v: Float64Array = new Float64Array(top.w * top.h);
  for (let lev = FLOW_PYRAMID_LEVELS - 1; lev >= 0; lev--) {
    const { data: a, w, h } = pyr0[lev];
    const b = pyr1[lev].data;
    if (lev < FLOW_PYRAMID_LEVELS - 1) {
      const pw = pyr0[lev + 1].w;
      const ph = pyr0[lev + 1].h;
      u = up2(u, pw, ph, w, h);
      v = up2(v, pw, ph, w, h);
    }
    for (let it = 0; it < FLOW_WARP_ITERS; it++) {
      const bw = warpBy(b, u, v, w, h);
      const d = lucasKanadeLevel(a, bw, w, h);
      for (let i = 0; i < u.length; i++) {
        u[i] += d.u[i];
        v[i] += d.v[i];
      }
    }
  }
  return { width, height, u: new Float32Array(u), v: new Float32Array(v) };
}

/**
 * Pack a flow field into the map-supply texture encoding (RGBA
 * bytes, texture order: row 0 = the BOTTOM image row, the
 * supply's standing convention). RG carries the unit direction
 * in world XY (image v flips: world up = -v), B the speed
 * normalised by FLOW_FIELD_MAX_SPEED — the terrain slope
 * gradient bake's encoding discipline, so the velocity shader
 * reads both fields the same way.
 */
export function packFlowField(field: FlowField): Uint8Array {
  const { width: w, height: h } = field;
  const out = new Uint8Array(w * h * 4);
  for (let ty = 0; ty < h; ty++) {
    const iy = h - 1 - ty; // texture row -> image row
    for (let x = 0; x < w; x++) {
      const i = iy * w + x;
      const su = field.u[i];
      const sv = -field.v[i]; // world up
      const speed = Math.hypot(su, sv);
      const dirX = speed > 1e-9 ? su / speed : 0;
      const dirY = speed > 1e-9 ? sv / speed : 0;
      const o = (ty * w + x) * 4;
      out[o] = Math.round((dirX * 0.5 + 0.5) * 255);
      out[o + 1] = Math.round((dirY * 0.5 + 0.5) * 255);
      out[o + 2] = Math.round(Math.min(speed / FLOW_FIELD_MAX_SPEED, 1) * 255);
      out[o + 3] = 255;
    }
  }
  return out;
}

/**
 * CPU mirror of the flow force's texture sampling: the flow
 * vector (px/frame, world XY) the supplied field assigns to a
 * particle at world (x, y), with the image plane spanning
 * [-extent, +extent] on both axes (the map supply's world-box
 * convention). The layer-2 confirmation path reads the supplied
 * field through this — the same UV map and decode the velocity
 * shader applies — so [pos, vel, flowVec] can be checked without
 * a GPU readback.
 */
export function sampleFlowVecAt(field: FlowField, worldX: number, worldY: number, extent: number): { x: number; y: number } {
  const packed = packFlowField(field);
  const { width: w, height: h } = field;
  const span = Math.max(2 * extent, 1e-6);
  const u = Math.min(Math.max(worldX / span + 0.5, 0), 1);
  const v = Math.min(Math.max(worldY / span + 0.5, 0), 1);
  // Texture space: texel centres at (i + 0.5) / size, row 0 =
  // bottom (v = 0). Bilinear over the packed bytes, then decode.
  const fx = u * w - 0.5;
  const fy = v * h - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const wx = fx - x0;
  const wy = fy - y0;
  const cx = (i: number) => Math.min(Math.max(i, 0), w - 1);
  const cy = (i: number) => Math.min(Math.max(i, 0), h - 1);
  const chan = (tx: number, ty: number, c: number) => packed[(cy(ty) * w + cx(tx)) * 4 + c] / 255;
  const mix = (c: number) => {
    const top = chan(x0, y0, c) * (1 - wx) + chan(x0 + 1, y0, c) * wx;
    const bot = chan(x0, y0 + 1, c) * (1 - wx) + chan(x0 + 1, y0 + 1, c) * wx;
    return top * (1 - wy) + bot * wy;
  };
  const dirX = mix(0) * 2 - 1;
  const dirY = mix(1) * 2 - 1;
  const speed = mix(2) * FLOW_FIELD_MAX_SPEED;
  return { x: dirX * speed, y: dirY * speed };
}

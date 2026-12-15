/**
 * Phase B unit H: OIDN (Open Image Denoise) UNet landing.
 *
 * The network is OIDN 2.5.1's rt_hdr_alb_nrm model (HDR beauty +
 * albedo + normal guides, 9 input channels), weights under the
 * Apache 2.0 license (see public/pbr-oidn-NOTICE.txt). The WGSL
 * inference kernels below are the wave-2 (20) hand port, carried
 * over verbatim (kInput / kConv / kUpCat / kOutput and the PU
 * transfer functions); the port was verified in wave 2 against an
 * independent NumPy implementation (exact agreement) and against
 * the official CPU tool (mean difference about 2.7% of signal,
 * concentrated at high-contrast edges, cause unidentified — the
 * record stands). Two glue kernels are new and layout-only:
 * kPrep converts the renderer's stride-4 sum buffers into the
 * interleaved means the network consumes, and kPost converts
 * the network's interleaved means back into the renderer's
 * sums-at-count-scale format for readDenoised().
 *
 * The renderer owns all GPU objects; this module is the network
 * definition (layer table + WGSL + pass plan) plus the weights
 * loader. Nothing here runs unless the denoise model key selects
 * 'oidn' and a caller passes weights to runDenoiseOidn().
 */

export interface PbrOidnLayer {
  name: string;
  in: number;
  out: number;
  wOff: number;
  bOff: number;
}

/** The 16 convolution layers of rt_hdr_alb_nrm, in weight order. */
export const PBR_OIDN_LAYERS: readonly PbrOidnLayer[] = [
  { name: 'enc_conv0', in: 9, out: 32, wOff: 0, bOff: 2592 },
  { name: 'enc_conv1', in: 32, out: 32, wOff: 2624, bOff: 11840 },
  { name: 'enc_conv2', in: 32, out: 48, wOff: 11872, bOff: 25696 },
  { name: 'enc_conv3', in: 48, out: 64, wOff: 25744, bOff: 53392 },
  { name: 'enc_conv4', in: 64, out: 80, wOff: 53456, bOff: 99536 },
  { name: 'enc_conv5a', in: 80, out: 96, wOff: 99616, bOff: 168736 },
  { name: 'enc_conv5b', in: 96, out: 96, wOff: 168832, bOff: 251776 },
  { name: 'dec_conv4a', in: 160, out: 112, wOff: 251872, bOff: 413152 },
  { name: 'dec_conv4b', in: 112, out: 112, wOff: 413264, bOff: 526160 },
  { name: 'dec_conv3a', in: 160, out: 96, wOff: 526272, bOff: 664512 },
  { name: 'dec_conv3b', in: 96, out: 96, wOff: 664608, bOff: 747552 },
  { name: 'dec_conv2a', in: 128, out: 64, wOff: 747648, bOff: 821376 },
  { name: 'dec_conv2b', in: 64, out: 64, wOff: 821440, bOff: 858304 },
  { name: 'dec_conv1a', in: 73, out: 64, wOff: 858368, bOff: 900416 },
  { name: 'dec_conv1b', in: 64, out: 32, wOff: 900480, bOff: 918912 },
  { name: 'dec_conv0', in: 32, out: 3, wOff: 918944, bOff: 919808 },
];

/** Total float32 parameters (919,811) and the asset byte size. */
export const PBR_OIDN_WEIGHTS_FLOATS = 919811;
export const PBR_OIDN_WEIGHTS_BYTES = PBR_OIDN_WEIGHTS_FLOATS * 4;
/** Default location of the weights asset (public/). */
export const PBR_OIDN_WEIGHTS_URL = '/pbr-oidn-weights.bin';

let weightsPromise: Promise<ArrayBuffer | null> | null = null;
/** Session-cached lazy load of the OIDN weights. Resolves null
 * on any failure (missing asset, wrong size, network error) so
 * callers can fall back to the SVGF result. */
export function loadPbrOidnWeights(url: string = PBR_OIDN_WEIGHTS_URL): Promise<ArrayBuffer | null> {
  if (!weightsPromise) {
    weightsPromise = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const buf = await res.arrayBuffer();
        return buf.byteLength === PBR_OIDN_WEIGHTS_BYTES ? buf : null;
      } catch {
        return null;
      }
    })();
  }
  return weightsPromise;
}

export const PBR_OIDN_WGSL = /* wgsl */ `
struct U { cIn: u32, cOut: u32, h: u32, w: u32, wOff: u32, bOff: u32, relu: u32, pool: u32,
           cA: u32, scale: f32, pad0: u32, pad1: u32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> srcA: array<f32>;
@group(0) @binding(2) var<storage, read> srcB: array<f32>;
@group(0) @binding(3) var<storage, read> srcC: array<f32>;
@group(0) @binding(4) var<storage, read> wts: array<f32>;
@group(0) @binding(5) var<storage, read_write> dst: array<f32>;
@group(0) @binding(6) var<storage, read_write> dstB: array<f32>;
@group(0) @binding(7) var<storage, read_write> dstC: array<f32>;

fn puFwd(y: f32) -> f32 {
  if (y <= 1.57945760e-06) { return 1412.83765 * y; }
  if (y <= 3.22087631e-02) { return 1.64593172 * pow(y, 0.431384981) - 0.00294139609; }
  return 0.192653254 * log(y + 0.00626026094) + 0.998620152;
}
fn puInv(x: f32) -> f32 {
  if (x <= 2.23151711e-03) { return x / 1412.83765; }
  if (x <= 3.70974749e-01) { return pow((x + 0.00294139609) / 1.64593172, 1.0 / 0.431384981); }
  return exp((x - 0.998620152) / 0.192653254) - 0.00626026094;
}
// Glue (unit H): sum buffers -> interleaved means. srcA = the
// beauty accumulation (stride 4), srcB = the guide accumulation
// (stride 8 since unit H: normal xyz + depth | albedo rgb +
// pad). Counts come from the beauty accumulation's 4th slot.
@compute @workgroup_size(256)
fn kPrep(@builtin(global_invocation_id) gid: vec3u) {
  let n = u.h * u.w;
  let i = gid.x;
  if (i >= n) { return; }
  let cnt = max(srcA[i * 4u + 3u], 1.0);
  for (var c = 0u; c < 3u; c++) {
    let b = srcA[i * 4u + c] / cnt;
    dst[i * 3u + c] = select(b, 0.0, b != b);
    let a = srcB[i * 8u + 4u + c] / cnt;
    dstB[i * 3u + c] = select(a, 0.0, a != a);
    let g = srcB[i * 8u + c] / cnt;
    dstC[i * 3u + c] = select(g, 0.0, g != g);
  }
}
@compute @workgroup_size(256)
fn kInput(@builtin(global_invocation_id) gid: vec3u) {
  let n = u.h * u.w;
  let i = gid.x;
  if (i >= n) { return; }
  for (var c = 0u; c < 3u; c++) {
    var col = srcA[i * 3u + c] * u.scale;
    col = clamp(select(col, 0.0, col != col), 0.0, 1e38);
    dst[c * n + i] = puFwd(col);
    let alb = srcB[i * 3u + c];
    dst[(3u + c) * n + i] = clamp(select(alb, 0.0, alb != alb), 0.0, 1.0);
    let nr = srcC[i * 3u + c];
    dst[(6u + c) * n + i] = clamp(select(nr, 0.0, nr != nr), -1.0, 1.0) * 0.5 + 0.5;
  }
}
fn convAt(oc: u32, y: i32, x: i32) -> f32 {
  var acc = wts[u.bOff + oc];
  let W = i32(u.w); let H = i32(u.h);
  for (var ic = 0u; ic < u.cIn; ic++) {
    let cbase = ic * u.h * u.w;
    let wbase = u.wOff + (oc * u.cIn + ic) * 9u;
    for (var ky = 0; ky < 3; ky++) {
      let yy = y + ky - 1;
      if (yy < 0 || yy >= H) { continue; }
      for (var kx = 0; kx < 3; kx++) {
        let xx = x + kx - 1;
        if (xx < 0 || xx >= W) { continue; }
        acc += srcA[cbase + u32(yy) * u.w + u32(xx)] * wts[wbase + u32(ky * 3 + kx)];
      }
    }
  }
  if (u.relu > 0u) { acc = max(acc, 0.0); }
  return acc;
}
@compute @workgroup_size(256)
fn kConv(@builtin(global_invocation_id) gid: vec3u) {
  let oh = select(u.h, u.h / 2u, u.pool > 0u);
  let ow = select(u.w, u.w / 2u, u.pool > 0u);
  let n = u.cOut * oh * ow;
  let i = gid.x;
  if (i >= n) { return; }
  let oc = i / (oh * ow);
  let rem = i % (oh * ow);
  let y = i32(rem / ow); let x = i32(rem % ow);
  if (u.pool > 0u) {
    var m = convAt(oc, y * 2, x * 2);
    m = max(m, convAt(oc, y * 2, x * 2 + 1));
    m = max(m, convAt(oc, y * 2 + 1, x * 2));
    m = max(m, convAt(oc, y * 2 + 1, x * 2 + 1));
    dst[i] = m;
  } else {
    dst[i] = convAt(oc, y, x);
  }
}
@compute @workgroup_size(256)
fn kUpCat(@builtin(global_invocation_id) gid: vec3u) {
  let n = u.cIn * u.h * u.w;
  let i = gid.x;
  if (i >= n) { return; }
  let c = i / (u.h * u.w);
  let rem = i % (u.h * u.w);
  let y = rem / u.w; let x = rem % u.w;
  if (u.pad0 > 0u) {
    // swapped: skip channels first (srcB), then upsampled (srcA)
    let skipC = u.cIn - u.cA;
    if (c < skipC) {
      dst[i] = srcB[c * (u.h * u.w) + rem];
    } else {
      let cc = c - skipC;
      dst[i] = srcA[(cc * (u.h / 2u) + (y / 2u)) * (u.w / 2u) + (x / 2u)];
    }
    return;
  }
  if (c < u.cA) {
    dst[i] = srcA[(c * (u.h / 2u) + (y / 2u)) * (u.w / 2u) + (x / 2u)];
  } else {
    dst[i] = srcB[(c - u.cA) * (u.h * u.w) + rem];
  }
}
@compute @workgroup_size(256)
fn kOutput(@builtin(global_invocation_id) gid: vec3u) {
  let n = u.h * u.w;
  let i = gid.x;
  if (i >= n) { return; }
  for (var c = 0u; c < 3u; c++) {
    dst[i * 3u + c] = puInv(srcA[c * n + i]) / u.scale;
  }
}
// Glue (unit H): interleaved means -> the renderer's stride-4
// sums at the accumulation's per-pixel count scale.
@compute @workgroup_size(256)
fn kPost(@builtin(global_invocation_id) gid: vec3u) {
  let n = u.h * u.w;
  let i = gid.x;
  if (i >= n) { return; }
  let cnt = srcB[i * 4u + 3u];
  for (var c = 0u; c < 3u; c++) {
    dst[i * 4u + c] = srcA[i * 3u + c] * cnt;
  }
  dst[i * 4u + 3u] = cnt;
}
`;

/** Buffer names the renderer's own buffers answer to in a plan. */
export type PbrOidnExternalBuffer = 'accum' | 'guide' | 'albedo' | 'weights' | 'denoiseOut';

export interface PbrOidnPass {
  entry: 'kPrep' | 'kInput' | 'kConv' | 'kUpCat' | 'kOutput' | 'kPost';
  /** Uniform fields (the U struct); scale defaults to 1. */
  uniform: { cIn?: number; cOut?: number; h: number; w: number; wOff?: number; bOff?: number; relu?: number; pool?: number; cA?: number; swap?: number };
  /** Binding index -> tensor name or an external renderer buffer. */
  inputs: Record<number, string | PbrOidnExternalBuffer>;
  /** Number of invocations. */
  count: number;
}

export interface PbrOidnPlan {
  /** Intermediate tensors to allocate (name -> float count). */
  tensors: Record<string, number>;
  passes: PbrOidnPass[];
}

const layerByName = (name: string): PbrOidnLayer => {
  const L = PBR_OIDN_LAYERS.find((l) => l.name === name);
  if (!L) throw new Error(`unknown OIDN layer ${name}`);
  return L;
};

/**
 * The full inference pass plan for a frame of resX x resY. The
 * UNet pools four times, so both axes must be divisible by 16;
 * returns null otherwise (the caller keeps the SVGF result).
 * Tensor names follow the wave-2 harness (e0/p1../d4a/out).
 */
export function planPbrOidnPasses(resX: number, resY: number): PbrOidnPlan | null {
  if (resX % 16 !== 0 || resY % 16 !== 0 || resX < 16 || resY < 16) return null;
  const W = resX, H = resY, N = W * H;
  const tensors: Record<string, number> = {};
  const passes: PbrOidnPass[] = [];
  const alloc = (name: string, floats: number): string => { tensors[name] = floats; return name; };
  alloc('inB', N * 3); alloc('inA', N * 3); alloc('inN', N * 3);
  alloc('inp', 9 * N);
  alloc('outI', N * 3);

  passes.push({ entry: 'kPrep', uniform: { h: H, w: W }, inputs: { 1: 'accum', 2: 'guide', 5: 'inB', 6: 'inA', 7: 'inN' }, count: N });
  passes.push({ entry: 'kInput', uniform: { h: H, w: W }, inputs: { 1: 'inB', 2: 'inA', 3: 'inN', 5: 'inp' }, count: N });

  interface T { name: string; c: number; h: number; w: number }
  const conv = (lname: string, src: T, dstName: string, pool: boolean): T => {
    const L = layerByName(lname);
    const dst: T = { name: dstName, c: L.out, h: pool ? src.h / 2 : src.h, w: pool ? src.w / 2 : src.w };
    alloc(dst.name, dst.c * dst.h * dst.w);
    passes.push({
      entry: 'kConv',
      uniform: { cIn: L.in, cOut: L.out, h: src.h, w: src.w, wOff: L.wOff, bOff: L.bOff, relu: 1, pool: pool ? 1 : 0 },
      inputs: { 1: src.name, 4: 'weights', 5: dst.name },
      count: L.out * dst.h * dst.w,
    });
    return dst;
  };
  const upcat = (lname: string, srcUp: T, skip: T, dstName: string): T => {
    const L = layerByName(lname);
    const cat: T = { name: `${dstName}_cat`, c: L.in, h: skip.h, w: skip.w };
    alloc(cat.name, cat.c * cat.h * cat.w);
    passes.push({
      entry: 'kUpCat',
      uniform: { cIn: L.in, h: skip.h, w: skip.w, cA: srcUp.c, swap: 0 },
      inputs: { 1: srcUp.name, 2: skip.name, 5: cat.name },
      count: L.in * skip.h * skip.w,
    });
    return conv(lname, cat, dstName, false);
  };

  const inp: T = { name: 'inp', c: 9, h: H, w: W };
  const e0 = conv('enc_conv0', inp, 'e0', false);
  const p1 = conv('enc_conv1', e0, 'p1', true);
  const p2 = conv('enc_conv2', p1, 'p2', true);
  const p3 = conv('enc_conv3', p2, 'p3', true);
  const p4 = conv('enc_conv4', p3, 'p4', true);
  const e5a = conv('enc_conv5a', p4, 'e5a', false);
  const e5b = conv('enc_conv5b', e5a, 'e5b', false);
  const d4a = upcat('dec_conv4a', e5b, p3, 'd4a');
  const d4b = conv('dec_conv4b', d4a, 'd4b', false);
  const d3a = upcat('dec_conv3a', d4b, p2, 'd3a');
  const d3b = conv('dec_conv3b', d3a, 'd3b', false);
  const d2a = upcat('dec_conv2a', d3b, p1, 'd2a');
  const d2b = conv('dec_conv2b', d2a, 'd2b', false);
  const d1a = upcat('dec_conv1a', d2b, inp, 'd1a');
  const d1b = conv('dec_conv1b', d1a, 'd1b', false);
  conv('dec_conv0', d1b, 'outT', false);
  alloc('outT', 3 * N);

  passes.push({ entry: 'kOutput', uniform: { h: H, w: W }, inputs: { 1: 'outT', 5: 'outI' }, count: N });
  passes.push({ entry: 'kPost', uniform: { h: H, w: W }, inputs: { 1: 'outI', 2: 'accum', 5: 'denoiseOut' }, count: N });
  return { tensors, passes };
}

// ── Run buffer sizes and the device-limit pre-flight ────────
// (Revision 2026-12-14: the renderer pre-flights one run's byte
// counts against the device limits before allocating.)

/** One buffer a single OIDN run allocates or binds, with its
 * byte size. */
export interface PbrOidnBufferBytes {
  name: string;
  bytes: number;
}

/** The first buffer whose byte size exceeds a device limit. */
export interface PbrOidnLimitBreach {
  name: string;
  bytes: number;
  limitName: 'maxStorageBufferBindingSize' | 'maxBufferSize';
  limitBytes: number;
}

/** Byte size of every buffer one OIDN run allocates or binds,
 * in allocation order: the external buffers the renderer hands
 * the plan (weights, the accumulation buffer, the stride-8
 * guide buffer at twice the accumulation size, and the denoise
 * output), then the plan's tensors at 4 bytes per float (the
 * mkTensor floor of 4 bytes applied). */
export function pbrOidnRunBufferBytes(
  plan: PbrOidnPlan,
  resX: number,
  resY: number,
): PbrOidnBufferBytes[] {
  const accBytes = resX * resY * 16;
  const out: PbrOidnBufferBytes[] = [
    { name: 'weights', bytes: PBR_OIDN_WEIGHTS_BYTES },
    { name: 'accum', bytes: accBytes },
    { name: 'guide', bytes: accBytes * 2 },
    { name: 'denoiseOut', bytes: accBytes },
  ];
  for (const [name, floats] of Object.entries(plan.tensors)) {
    out.push({ name, bytes: Math.max(floats * 4, 4) });
  }
  return out;
}

/** The first buffer in the list that exceeds one of the two
 * device byte limits, or null when every buffer fits. A buffer
 * past maxBufferSize cannot even be created; one past
 * maxStorageBufferBindingSize can be created but not bound.
 * The creation limit is reported first. */
export function pbrOidnLimitBreach(
  buffers: readonly PbrOidnBufferBytes[],
  limits: { maxStorageBufferBindingSize: number; maxBufferSize: number },
): PbrOidnLimitBreach | null {
  for (const b of buffers) {
    if (b.bytes > limits.maxBufferSize) {
      return { name: b.name, bytes: b.bytes, limitName: 'maxBufferSize', limitBytes: limits.maxBufferSize };
    }
    if (b.bytes > limits.maxStorageBufferBindingSize) {
      return { name: b.name, bytes: b.bytes, limitName: 'maxStorageBufferBindingSize', limitBytes: limits.maxStorageBufferBindingSize };
    }
  }
  return null;
}

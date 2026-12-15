// PBR-4 dedicated test (2026-12-02): the WebGL2 reserve path
// of the PBR export renderer (lib/gpgpuPbrRenderGl.ts), the
// candidate-A port decided by the commander (manifest
// kalokagathia-pro/infra-separation/manifests/2026-12-02-PBR-4.md;
// candidates in kalokagathia-pro/PBR4_SURFACE_CANDIDATES.md).
// Pins (1) the accumulation format ladder (every rung,
// including "no rung = no renderer"), (2) the half-float
// readback decode, (3) the GLSL contents: the std140 uniform
// block in struct KaloPtU's field order, the seed-before-skip
// discipline, sums-not-averages accumulation (the Phase A
// defect's fixed form), the present-time single tone map and
// its Y flip, the photon POINTS walk, and the absence of any
// WebGL1 tier (the sub-decision: WebGL1 hosts keep the raster
// fallback), (4) the renderer semantics against a recording
// mock GL context (batch seed patches at byte offset 160,
// photon patch at 444, total / adaptive / denoise / clear /
// dispose behaviour mirroring createPbrRenderer), and
// (5) the selection order of createPbrExportRenderer:
// WebGPU first (behaviour on WebGPU hosts unchanged), then
// WebGL2, then null.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'pbr4-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export {
        PBR_RENDER_GL_DATA_TEX_WIDTH,
        PBR_RENDER_GL_VERTEX_GLSL, PBR_RENDER_GL_TRACE_GLSL,
        PBR_RENDER_GL_PHOTON_VERTEX_GLSL, PBR_RENDER_GL_PHOTON_FRAGMENT_GLSL,
        PBR_RENDER_GL_DENOISE_GLSL, PBR_RENDER_GL_PRESENT_GLSL,
        PBR_RENDER_GL_PRESENT_MODULE_GLSL,
        pbrRenderGlAccumulationFormat, requestPbrRenderGlContext,
        pbrRenderGlDecodeHalfFloat, createPbrRendererGl, createPbrExportRenderer,
      } from './lib/gpgpuPbrRenderGl.ts';
      export {
        PBR_RENDER_UNIFORM_SIZE, PBR_RENDER_PHOTON_TOTAL_OFFSET,
        PBR_RENDER_EXTENSIONS_OFF, buildPbrRenderUniformData,
      } from './lib/gpgpuPbrRender.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const moduleSrc = readFileSync(join(ROOT, 'lib', 'gpgpuPbrRenderGl.ts'), 'utf8');

// ── Ladder ──────────────────────────────────────────────────
{
  const L = M.pbrRenderGlAccumulationFormat;
  check('ladder: 32F renderable + blendable → float32',
    L({ colorBufferFloat: true, floatBlend: true, colorBufferHalfFloat: true }) === 'float32'
    && L({ colorBufferFloat: true, floatBlend: true, colorBufferHalfFloat: false }) === 'float32');
  check('ladder: 32F not blendable → float16 rung',
    L({ colorBufferFloat: true, floatBlend: false, colorBufferHalfFloat: true }) === 'float16');
  check('ladder: half-float alone → float16',
    L({ colorBufferFloat: false, floatBlend: false, colorBufferHalfFloat: true }) === 'float16'
    && L({ colorBufferFloat: false, floatBlend: true, colorBufferHalfFloat: true }) === 'float16');
  check('ladder: no rung → null (no WebGL1 tier, raster fallback stands)',
    L({ colorBufferFloat: true, floatBlend: false, colorBufferHalfFloat: false }) === null
    && L({ colorBufferFloat: false, floatBlend: false, colorBufferHalfFloat: false }) === null);
  check('context request: no canvas and no document → null',
    M.requestPbrRenderGlContext(null) === null);
  check('context request: canvas without webgl2 → null',
    M.requestPbrRenderGlContext({ getContext: () => null }) === null);
}

// ── Half-float decode ───────────────────────────────────────
{
  const d = M.pbrRenderGlDecodeHalfFloat(new Uint16Array([
    0x0000, 0x3c00, 0xc000, 0x3555, 0x7c00, 0xfc00, 0x7e00, 0x0001, 0x03ff,
  ]));
  check('half decode: zero / one / minus two', d[0] === 0 && d[1] === 1 && d[2] === -2);
  check('half decode: 0x3555 = 0.333251953125', near(d[3], 0.333251953125, 1e-9), String(d[3]));
  check('half decode: infinities and NaN',
    d[4] === Infinity && d[5] === -Infinity && Number.isNaN(d[6]));
  check('half decode: subnormals', near(d[7], 2 ** -24, 1e-12) && near(d[8], 1023 * 2 ** -24, 1e-12),
    `${d[7]} ${d[8]}`);
}

// ── GLSL contents ───────────────────────────────────────────
{
  const T = M.PBR_RENDER_GL_TRACE_GLSL;
  check('trace GLSL: std140 block declared', T.includes('layout(std140) uniform KaloPtU'));
  const order = ['camPosW', 'baseColor', 'sampleStart', 'meshCenter', 'lights[4]',
    'photonTotal', 'volCenter'];
  const idxs = order.map((s) => T.indexOf(s));
  check('trace GLSL: uniform field order matches struct KaloPtU',
    idxs.every((v, i) => v >= 0 && (i === 0 || v > idxs[i - 1])), idxs.join(','));
  check('trace GLSL: LCG seed constants of the WGSL kernel',
    T.includes('1973u') && T.includes('1664525u') && T.includes('1013904223u'));
  check('trace GLSL: seed is set before the adaptive skip',
    T.indexOf('kaloPtSeed(px, py, u.sampleStart + s)')
      < T.indexOf('(u.sampleStart + s) >= target'));
  check('trace GLSL: accumulation is linear sums with the count in alpha (Phase A fixed form)',
    T.includes('outAccum = vec4(acc, float(added));')
    && !T.includes('/ float(added)') && !T.includes('acc /'));
  check('trace GLSL: data textures fetched by texelFetch at width 1024',
    T.includes('texelFetch') && T.includes('1023u') && M.PBR_RENDER_GL_DATA_TEX_WIDTH === 1024);
  check('trace GLSL: cryptomatte merge + photon-grid read stand',
    T.includes('kaloPtCryptoMerge') && T.includes('uCausticTex') && T.includes('u.photonTotal'));
  check('photon GLSL: POINTS walk seeded with the photon total',
    M.PBR_RENDER_GL_PHOTON_VERTEX_GLSL.includes('uint(u.photonTotal)')
    && M.PBR_RENDER_GL_PHOTON_VERTEX_GLSL.includes('gl_PointSize')
    && M.PBR_RENDER_GL_PHOTON_FRAGMENT_GLSL.includes('discard'));
  check('denoise GLSL: a-trous vocabulary stands',
    M.PBR_RENDER_GL_DENOISE_GLSL.includes('uDenParams')
    // re-pinned by PBR-SVGF-H2-STAGE2: wn normalizes the guide normals
    && M.PBR_RENDER_GL_DENOISE_GLSL.includes('pow(clamp(dot(n0, nk) / max(length(n0) * length(nk), 1e-9), 0.0, 1.0), 32.0)'));
  const P = M.PBR_RENDER_GL_PRESENT_GLSL;
  check('present GLSL: tone map once at present, divided by the total',
    P.includes('kaloPtAces') && P.includes('/ total') && P.includes('0.4545'));
  check('present GLSL: Y flip (buffer row 0 is the image top)',
    P.includes('resY - 1 - yTop'));
  check('present module = fullscreen vertex + present fragment',
    M.PBR_RENDER_GL_PRESENT_MODULE_GLSL.includes('gl_VertexID')
    && M.PBR_RENDER_GL_PRESENT_MODULE_GLSL.includes('kaloPtAces'));
  check('module: exactly one getContext call and it asks for webgl2 only',
    (moduleSrc.match(/getContext\(/g) ?? []).length === 1
    && moduleSrc.includes("getContext('webgl2'"), '');
  check('module: no key-registry surface (PBR-4 adds no keys)',
    !moduleSrc.includes('keyRegistry') && !moduleSrc.includes('registerKey'));
}

// ── Uniform layout cross-check (builder vs GLSL order) ─────
{
  const scene = {
    material: { baseColor: [0.7, 0.7, 0.72], metallic: 0.1, roughness: 0.35, envIntensity: 1 },
    transmission: 0, ior: 1.5,
    light: { pos: [10, 18, 6], intensity: 900, radius: 2 },
    envRot: 0,
    camera: { pos: [0, 8, 26], target: [0, 6, 0], focal: 3.1152, focusDist: 26 },
    mesh: { center: [0, 6.35, 0], radius: 6.2 },
    particles: null, aov: 0, rot: 0, rotCenter: [0, 6.35, 0],
  };
  const params = { full: true, quality: 3, samples: 256, bounces: 4, aperture: 0 };
  const buf = M.buildPbrRenderUniformData(scene, params, 7, 64, 32);
  const u = new Uint32Array(buf);
  // PIN RE-RECORDED by PBR-W2-BUNDLE-A (2026-12-07): the block
  // grew 480 → 512 bytes (the wave-2 material block appends at
  // byte 480; the photonTotal offset is unchanged).
  check('uniform: block is 528 bytes, photonTotal offset 444',
    M.PBR_RENDER_UNIFORM_SIZE === 640 && M.PBR_RENDER_PHOTON_TOTAL_OFFSET === 444 // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 560 -> 592 // re-pinned by PBR-FOGGRID-G: 592 -> 624 (fog grid block appended) // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
    && buf.byteLength === 640); // re-pinned by MASK-EVAL-1: 544 -> 560 // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 560 -> 592 // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
  check('uniform: sampleStart lands at byte 160 (u[40]) with resX / resY after it',
    u[40] === 7 && u[41] === 64 && u[42] === 32, `${u[40]} ${u[41]} ${u[42]}`);
}

// ── Recording mock GL ───────────────────────────────────────
class MockGl {
  constructor(extensions = {}) {
    this.ext = extensions;
    this.calls = {
      bufferSubData: [], drawArrays: [], readPixels: [],
      clearBufferfv: 0, createTexture: 0, deleteTexture: 0,
      createFramebuffer: 0, deleteProgram: 0,
    };
    const consts = {
      TEXTURE_2D: 0x0de1, TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803, NEAREST: 0x2600,
      CLAMP_TO_EDGE: 0x812f, RGBA32F: 0x8814, RGBA16F: 0x881a, R32F: 0x822e,
      R16F: 0x822d, RG32UI: 0x823c, R32UI: 0x8236, RGBA: 0x1908, RED: 0x1903,
      FLOAT: 0x1406, HALF_FLOAT: 0x140b, RG_INTEGER: 0x8228, RED_INTEGER: 0x8d94,
      UNSIGNED_INT: 0x1405, FRAMEBUFFER: 0x8d40, COLOR_ATTACHMENT0: 0x8ce0,
      COLOR_ATTACHMENT1: 0x8ce1, COLOR_ATTACHMENT2: 0x8ce2, COLOR_ATTACHMENT3: 0x8ce3,
      COLOR_ATTACHMENT4: 0x8ce4, UNIFORM_BUFFER: 0x8a11, DYNAMIC_DRAW: 0x88e8,
      VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82, INVALID_INDEX: 0xffffffff, TEXTURE0: 0x84c0,
      POINTS: 0x0000, TRIANGLES: 0x0004, BLEND: 0x0be2, FUNC_ADD: 0x8006,
      ONE: 1, ZERO: 0, COLOR: 0x1800,
    };
    Object.assign(this, consts);
  }
  getExtension(name) { return this.ext[name] ? {} : null; }
  createTexture() { this.calls.createTexture += 1; return {}; }
  deleteTexture() { this.calls.deleteTexture += 1; }
  bindTexture() {}
  texParameteri() {}
  texImage2D() {}
  createFramebuffer() { this.calls.createFramebuffer += 1; return {}; }
  deleteFramebuffer() {}
  bindFramebuffer() {}
  framebufferTexture2D() {}
  drawBuffers() {}
  createBuffer() { return {}; }
  deleteBuffer() {}
  bindBuffer() {}
  bufferData() {}
  bufferSubData(target, offset, data) {
    this.calls.bufferSubData.push({ offset, byteLength: data.byteLength, first: data[0] });
  }
  createVertexArray() { return {}; }
  deleteVertexArray() {}
  bindVertexArray() {}
  createShader() { return {}; }
  shaderSource() {}
  compileShader() {}
  getShaderParameter() { return true; }
  getShaderInfoLog() { return ''; }
  deleteShader() {}
  createProgram() { return {}; }
  attachShader() {}
  linkProgram() {}
  getProgramParameter() { return true; }
  getProgramInfoLog() { return ''; }
  deleteProgram() { this.calls.deleteProgram += 1; }
  getUniformBlockIndex() { return 0; }
  uniformBlockBinding() {}
  useProgram() {}
  getUniformLocation() { return {}; }
  uniform1i() {}
  uniform4f() {}
  bindBufferBase() {}
  activeTexture() {}
  enable() {}
  disable() {}
  blendEquation() {}
  blendFunc() {}
  blendFunci() {}
  viewport() {}
  drawArrays(mode, first, count) { this.calls.drawArrays.push({ mode, count }); }
  clearBufferfv() { this.calls.clearBufferfv += 1; }
  readPixels(x, y, w, h, format, type, _out) { this.calls.readPixels.push({ type }); }
}

// ── Renderer semantics over the mock ────────────────────────
{
  const gl = new MockGl();
  const scene = {
    material: { baseColor: [0.7, 0.7, 0.72], metallic: 0.1, roughness: 0.35, envIntensity: 1 },
    transmission: 0, ior: 1.5,
    light: { pos: [10, 18, 6], intensity: 900, radius: 2 },
    envRot: 0,
    camera: { pos: [0, 8, 26], target: [0, 6, 0], focal: 3.1152, focusDist: 26 },
    mesh: { center: [0, 6.35, 0], radius: 6.2 },
    particles: null, aov: 0, rot: 0, rotCenter: [0, 6.35, 0],
  };
  const params = { full: true, quality: 3, samples: 16, bounces: 4, aperture: 0 };
  const r = M.createPbrRendererGl({ gl, format: 'float32' }, 64, 32);
  check('mock renderer: constructs (textures / framebuffers / programs)',
    gl.calls.createTexture >= 13 && gl.calls.createFramebuffer === 4);
  r.setScene(scene, params, 0);
  const full = gl.calls.bufferSubData.find((c) => c.offset === 0);
  check('mock renderer: setScene writes the full 528-byte uniform',
    !!full && full.byteLength === 640); // re-pinned by MASK-EVAL-1: 544 -> 560 // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 560 -> 592 // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
  check('mock renderer: photon total patched at byte 444 on setScene',
    gl.calls.bufferSubData.some((c) => c.offset === 444 && c.first === 0));
  check('mock renderer: total starts at 0', r.totalSamples() === 0);
  r.accumulate(4);
  r.accumulate(8);
  check('mock renderer: batches of 4 accumulate (4 + 8 = 12)', r.totalSamples() === 12);
  const seeds = gl.calls.bufferSubData.filter((c) => c.offset === 160).map((c) => c.first);
  check('mock renderer: seed base patches at byte 160 advance 0 / 4 / 8',
    JSON.stringify(seeds) === '[0,4,8]', JSON.stringify(seeds));
  check('mock renderer: trace draws are fullscreen triangles',
    gl.calls.drawArrays.every((d) => d.mode === gl.TRIANGLES && d.count === 3)
    && gl.calls.drawArrays.length === 3);
  const lin = await r.readLinear();
  check('mock renderer: readLinear shape + FLOAT readback on the float32 rung',
    lin instanceof Float32Array && lin.length === 64 * 32 * 4
    && gl.calls.readPixels.at(-1).type === gl.FLOAT);
  const mean = await r.readCenterMean(2);
  check('mock renderer: readCenterMean returns a triple', Array.isArray(mean) && mean.length === 3);
  r.runDenoise(2);
  const den = await r.readDenoised();
  check('mock renderer: denoise runs and reads back', den.length === 64 * 32 * 4);
  r.clearAccumulation();
  check('mock renderer: clear resets totals and clears every target',
    r.totalSamples() === 0 && r.totalPhotons() === 0 && gl.calls.clearBufferfv >= 7,
    String(gl.calls.clearBufferfv));

  // Adaptive round loop over zeroed readbacks: targets come
  // back at the current count, so the loop stops after the
  // base 16 samples.
  const adaptScene = {
    ...scene,
    extensions: { ...M.PBR_RENDER_EXTENSIONS_OFF, adaptive: true },
  };
  r.setScene(adaptScene, params, 0);
  await r.renderAdaptive();
  check('mock renderer: adaptive loop settles at the base 16 samples',
    r.totalSamples() === 16, String(r.totalSamples()));

  // Physical caustics: a photon batch precedes the PT batch.
  const physScene = {
    ...scene, transmission: 0.5,
    extensions: { ...M.PBR_RENDER_EXTENSIONS_OFF, causticMode: 'physical' },
  };
  r.setScene(physScene, params, 0);
  r.accumulate(4);
  check('mock renderer: physical caustics dispatch 65536 photons first',
    r.totalPhotons() === 65536
    && gl.calls.drawArrays.some((d) => d.mode === gl.POINTS && d.count === 65536));
  r.dispose();
  check('mock renderer: dispose deletes its textures and programs',
    gl.calls.deleteTexture >= 13 && gl.calls.deleteProgram === 3);
}

// ── float16 rung readback ───────────────────────────────────
{
  const gl = new MockGl();
  const r = M.createPbrRendererGl({ gl, format: 'float16' }, 16, 16);
  await r.readLinear();
  check('mock renderer: HALF_FLOAT readback on the float16 rung',
    gl.calls.readPixels.at(-1).type === gl.HALF_FLOAT);
  r.dispose();
}

// ── Selection order ─────────────────────────────────────────
{
  const savedNavigator = globalThis.navigator;
  const setNavigator = (v) => {
    Object.defineProperty(globalThis, 'navigator', {
      value: v, configurable: true, writable: true,
    });
  };
  try {
    // No WebGPU: the WebGL2 reserve path stands.
    setNavigator({});
    const glA = new MockGl({
      EXT_color_buffer_float: true, EXT_float_blend: true, EXT_color_buffer_half_float: true,
    });
    const canvasA = { getContext: (kind) => (kind === 'webgl2' ? glA : null) };
    const selA = await M.createPbrExportRenderer(32, 32, canvasA);
    check('selector: WebGPU absent → webgl2 backend',
      !!selA && selA.backend === 'webgl2' && typeof selA.renderer.accumulate === 'function');
    selA?.renderer.dispose();

    // Neither path: null, the raster fallback stands.
    const selC = await M.createPbrExportRenderer(32, 32, { getContext: () => null });
    check('selector: neither path → null', selC === null);

    // WebGPU present: the WebGPU renderer wins even with a
    // WebGL2 canvas available (WebGPU hosts unchanged).
    const mockDevice = {
      queue: { writeBuffer() {}, submit() {} },
      createBuffer: () => ({}),
      createShaderModule: () => ({}),
      createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createBindGroup: () => ({}),
      createCommandEncoder: () => ({
        beginComputePass: () => ({
          setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {},
        }),
        copyBufferToBuffer() {}, clearBuffer() {}, finish: () => ({}),
      }),
    };
    setNavigator({
      gpu: {
        requestAdapter: async () => ({
          limits: { maxStorageBuffersPerShaderStage: 10 },
          requestDevice: async () => mockDevice,
        }),
      },
    });
    const selB = await M.createPbrExportRenderer(32, 32, canvasA);
    check('selector: WebGPU present → webgpu backend (preferred, unchanged)',
      !!selB && selB.backend === 'webgpu');
    selB?.renderer.dispose();

    // PBR-4: an adapter capped at 8 storage buffers cannot bind
    // the trace kernel's 10, so the selector falls to WebGL2.
    setNavigator({
      gpu: {
        requestAdapter: async () => ({
          limits: { maxStorageBuffersPerShaderStage: 8 },
          requestDevice: async () => mockDevice,
        }),
      },
    });
    const selD = await M.createPbrExportRenderer(32, 32, canvasA);
    check('selector: 8-buffer WebGPU adapter → webgl2 backend (PBR-4)',
      !!selD && selD.backend === 'webgl2');
    selD?.renderer.dispose();
  } finally {
    setNavigator(savedNavigator);
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

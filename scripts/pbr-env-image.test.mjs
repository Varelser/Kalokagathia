// Phase B unit C dedicated test: HDRI environment image.
// Pins (1) the Radiance RGBE decoder (flat + RLE forms, the
// (m + 0.5) * 2^(e-136) reconstruction, XYZE rejection),
// (2) the float32 -> float16 conversion (round to nearest
// even, subnormals, inf), (3) the box mip chain (averages,
// the width cap, alpha = 1), (4) the extension resolution
// (envImage defaults off and OFF stays the resolver's image
// of {}), (5) the uniform packing (the envImage switch at
// f[130], byte 520), and (6) the WGSL contents (bindings
// 20/21, the env branch of kaloPtEnvMap).
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.pbr-env-image-bundle-${process.pid}.mjs`);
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
        PBR_RENDER_EXTENSIONS_OFF, PBR_RENDER_COMPUTE_WGSL,
        resolvePbrRenderExtensions, pbrRenderSceneFromConfig,
        buildPbrRenderUniformData, resolvePbrRenderParams,
      } from './lib/gpgpuPbrRender.ts';
      export {
        decodeRadianceHdr, float32ToFloat16, buildEnvMipChain, PBR_ENV_MAX_WIDTH,
      } from './lib/gpgpuPbrHdr.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// ---- (1) RGBE decoder, flat form (width < 8) ----
const hdrBytes = (w, h, format, pixels) => {
  const head = new TextEncoder().encode(`#?RADIANCE\nFORMAT=${format}\n\n-Y ${h} +X ${w}\n`);
  const out = new Uint8Array(head.length + pixels.length);
  out.set(head, 0);
  out.set(pixels, head.length);
  return out;
};
{
  // 4x1 flat: (128,128,128,129) -> 128.5 * 2^-7; e=0 -> 0;
  // (255,0,0,136) -> 255.5 * 2^0 on R.
  const px = new Uint8Array([
    128, 128, 128, 129,
    10, 20, 30, 0,
    255, 0, 0, 136,
    0, 0, 0, 128,
  ]);
  const img = M.decodeRadianceHdr(hdrBytes(4, 1, '32-bit_rle_rgbe', px));
  check('flat decode dims', img.width === 4 && img.height === 1);
  check('flat decode mid grey', near(img.data[0], 128.5 / 128) && near(img.data[1], 128.5 / 128), `${img.data[0]}`);
  check('flat decode zero exponent', img.data[3] === 0 && img.data[4] === 0 && img.data[5] === 0);
  check('flat decode bright red', near(img.data[6], 255.5) && img.data[7] === 0.5 * 1 && near(img.data[8], 0.5), `${img.data[6]},${img.data[7]},${img.data[8]}`);
  check('flat decode zero mantissa', near(img.data[9], 0.5 * Math.pow(2, -8)), `${img.data[9]}`);
}
{
  // 8x1 RLE: R = run of 200, G = 8 literals 1..8, B = run of 7, E = run of 130.
  const body = [
    2, 2, 0, 8,
    136, 200, // R: run (136-128)=8 of 200
    8, 1, 2, 3, 4, 5, 6, 7, 8, // G: 8 literals
    136, 7, // B: run of 7
    136, 130, // E: run of 130
  ];
  const img = M.decodeRadianceHdr(hdrBytes(8, 1, '32-bit_rle_rgbe', new Uint8Array(body)));
  const f = Math.pow(2, 130 - 136);
  check('rle decode red run', near(img.data[0], 200.5 * f), `${img.data[0]}`);
  check('rle decode green literal', near(img.data[1], 1.5 * f) && near(img.data[3 * 5 + 1], 6.5 * f), `${img.data[1]},${img.data[16]}`);
  check('rle decode blue run', near(img.data[2], 7.5 * f), `${img.data[2]}`);
}
{
  // 8x2 RLE, two scanlines with different values per row:
  // the reconstruction must index the scanline buffer, not
  // the image (a single-row test cannot catch that mix-up).
  const row = (v, e) => [2, 2, 0, 8, 136, v, 136, v, 136, v, 136, e];
  const body = new Uint8Array([...row(100, 136), ...row(50, 134)]);
  const img = M.decodeRadianceHdr(hdrBytes(8, 2, '32-bit_rle_rgbe', body));
  check('rle two rows dims', img.width === 8 && img.height === 2);
  check('rle row 0 value', near(img.data[0], 100.5), `${img.data[0]}`);
  check('rle row 1 value', near(img.data[8 * 3], 50.5 * Math.pow(2, -2)), `${img.data[24]}`);
  check('rle row 1 last pixel', near(img.data[(8 + 7) * 3], 50.5 * Math.pow(2, -2)), `${img.data[45]}`);
}
{
  let threw = false;
  try { M.decodeRadianceHdr(hdrBytes(4, 1, '32-bit_rle_xyze', new Uint8Array(16))); } catch { threw = true; }
  check('xyze rejected', threw);
  threw = false;
  try { M.decodeRadianceHdr(new Uint8Array([1, 2, 3])); } catch { threw = true; }
  check('garbage rejected', threw);
}

// ---- (2) float16 conversion ----
check('f16 1.0', M.float32ToFloat16(1) === 0x3c00);
check('f16 0.5', M.float32ToFloat16(0.5) === 0x3800);
check('f16 -2', M.float32ToFloat16(-2) === 0xc000);
check('f16 0', M.float32ToFloat16(0) === 0);
check('f16 max normal', M.float32ToFloat16(65504) === 0x7bff);
check('f16 overflow to inf', M.float32ToFloat16(1e30) === 0x7c00);
check('f16 smallest subnormal', M.float32ToFloat16(Math.pow(2, -24)) === 0x0001);
check('f16 exact step', M.float32ToFloat16(1 + Math.pow(2, -10)) === 0x3c01);
check('f16 round half to even (down)', M.float32ToFloat16(1 + Math.pow(2, -11)) === 0x3c00);
check('f16 round half to even (up)', M.float32ToFloat16(1 + 3 * Math.pow(2, -11)) === 0x3c02);

// ---- (3) mip chain ----
{
  const w = 4, h = 2;
  const data = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) { data[i * 3] = 1; data[i * 3 + 1] = 0.5; data[i * 3 + 2] = 0.25; }
  data[0] = 3; // one bright texel: level averages must move
  const chain = M.buildEnvMipChain(w, h, data);
  check('chain level count 4x2', chain.levels.length === 3, `${chain.levels.length}`);
  check('chain level0 dims', chain.levels[0].width === 4 && chain.levels[0].height === 2);
  check('chain level0 value', chain.levels[0].data[0] === M.float32ToFloat16(3) && chain.levels[0].data[4] === M.float32ToFloat16(1));
  check('chain alpha is 1', chain.levels[0].data[3] === 0x3c00);
  // level1 (2x1): first texel averages (3,1,1,1) -> 1.5 on R
  check('chain level1 average', chain.levels[1].data[0] === M.float32ToFloat16(1.5), `${chain.levels[1].data[0]}`);
  // level2 (1x1): global average R = (3+1*7)/8 = 1.25
  check('chain level2 average', chain.levels[2].data[0] === M.float32ToFloat16(1.25), `${chain.levels[2].data[0]}`);
  check('chain green constant', chain.levels[2].data[1] === M.float32ToFloat16(0.5));
}
{
  const w = 8192, h = 4;
  const data = new Float32Array(w * h * 3).fill(0.75);
  const chain = M.buildEnvMipChain(w, h, data);
  check('chain width cap', chain.width === M.PBR_ENV_MAX_WIDTH, `${chain.width}`);
  check('chain cap keeps value', chain.levels[0].data[0] === M.float32ToFloat16(0.75));
}

// ---- (4) extension resolution ----
check('envImage default off', M.resolvePbrRenderExtensions({}).envImage === false);
check('envImage on resolves', M.resolvePbrRenderExtensions({ gpgpuPbrEnvImage: true }).envImage === true);
check('OFF envImage false', M.PBR_RENDER_EXTENSIONS_OFF.envImage === false);
check('OFF equals resolver of {}', JSON.stringify(M.PBR_RENDER_EXTENSIONS_OFF) === JSON.stringify(M.resolvePbrRenderExtensions({})));

// ---- (5) uniform packing ----
{
  const CAM = { camera: { pos: [0, 8.85, 26], target: [0, 6.85, 0], focal: 3.1152, focusDist: 26 } };
  const sceneOff = M.pbrRenderSceneFromConfig({}, CAM);
  const bufOff = M.buildPbrRenderUniformData(sceneOff, M.resolvePbrRenderParams({}), 0, 64, 64);
  check('uniform f[130] off = 0', new Float32Array(bufOff)[130] === 0);
  const sceneOn = M.pbrRenderSceneFromConfig({ gpgpuPbrEnvImage: true }, CAM);
  const bufOn = M.buildPbrRenderUniformData(sceneOn, M.resolvePbrRenderParams({ gpgpuPbrEnvImage: true }), 0, 64, 64);
  check('uniform f[130] on = 1', new Float32Array(bufOn)[130] === 1);
  check('uniform size stays 640', bufOn.byteLength === 640, `${bufOn.byteLength}`); // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 560 -> 592 // re-pinned by PBR-FOGGRID-G: 592 -> 624 (fog grid block appended) // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
}

// ---- (6) WGSL contents ----
check('wgsl binding 20 declared', M.PBR_RENDER_COMPUTE_WGSL.includes('@binding(20) var envTex'));
check('wgsl binding 21 declared', M.PBR_RENDER_COMPUTE_WGSL.includes('@binding(21) var envSampler'));
check('wgsl env branch present', M.PBR_RENDER_COMPUTE_WGSL.includes('u.envImage > 0.5'));
check('wgsl env uses textureNumLevels', M.PBR_RENDER_COMPUTE_WGSL.includes('textureNumLevels(envTex)'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

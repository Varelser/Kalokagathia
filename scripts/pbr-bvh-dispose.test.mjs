// #274 FIX-PBR-DISPOSE-LEAKS-BVH-ETC dedicated test (2026-12-14):
// the PT renderer's BVH textures (4), strand-curve textures (2)
// and the 1x1 dummy texture must be destroyed at dispose().
// Before #274, bvhTexReal / curveTexReal were installed once and
// reused (never re-created, so no replacement leak), but dispose
// never destroyed them; and the dummy texture was never even
// held — only its view (dummyView) was kept — so it could not be
// destroyed either. Every disposed renderer that had BVH and/or
// curve data installed leaked 7 textures (about 14.25 MiB).
// Pins (1) the behaviour with a counting fake device (the
// device interface is mock-shaped by design), distinguishing
// the seven by size and format, and (2) the source form: the
// dispose body destroys all three holders, and dummyView is
// derived from a held dummyTex. The fake device below is an
// independent copy of the #269 test's device (not an import),
// so this test does not drift with that unit's pins.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.pbr-bvh-dispose-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { createPbrRenderer } from './lib/gpgpuPbrRender.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// (1) behaviour: a fake device whose textures record their
// size, format and destroy() count, in creation order.
const makeFakeDevice = () => {
  const textures = [];
  const device = {
    queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
    createBuffer: (desc) => ({ size: desc.size, destroyCount: 0, destroy() { this.destroyCount += 1; } }),
    createTexture: (desc) => {
      const t = {
        id: textures.length, desc, destroyCount: 0,
        createView: () => ({ texId: t.id }),
        destroy() { this.destroyCount += 1; },
      };
      textures.push(t);
      return t;
    },
    createSampler: () => ({}),
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
      copyBufferToBuffer() {}, clearBuffer() {}, finish: () => ({}),
    }),
  };
  return { device, textures };
};
const isTex = (t, w, h, format) => t.desc.size[0] === w && t.desc.size[1] === h && t.desc.format === format;
const countTex = (textures, w, h, format) => textures.filter((t) => isTex(t, w, h, format)).length;

const { device, textures } = makeFakeDevice();
const renderer = M.createPbrRenderer(device, 64, 64);
check('construction creates seven rgba32float 1x1 textures (the dummy + the six ReSTIR dummy data planes)',
  countTex(textures, 1, 1, 'rgba32float') === 7, `got ${countTex(textures, 1, 1, 'rgba32float')}`); // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): unit F's two standing 1x1 dummy record sets add six rgba32float data planes at construction
check('construction creates exactly one rgba8unorm-srgb 1x1 texture (the white albedo)',
  countTex(textures, 1, 1, 'rgba8unorm-srgb') === 1, `got ${countTex(textures, 1, 1, 'rgba8unorm-srgb')}`);
const dummy = textures.find((t) => isTex(t, 1, 1, 'rgba32float'));

const bvhData = {
  blas: { nodesData: new Float32Array(16), trisData: new Float32Array(16) },
  tlas: { topData: new Float32Array(16), instData: new Float32Array(16) },
};
const texCountBeforeBvh = textures.length;
renderer.setBvhData(bvhData);
check('setBvhData creates two 4096x64, one 4096x16 and one 4096x4 rgba32float textures',
  countTex(textures, 4096, 64, 'rgba32float') === 2
    && countTex(textures, 4096, 16, 'rgba32float') === 1
    && countTex(textures, 4096, 4, 'rgba32float') === 1,
  `got 64:${countTex(textures, 4096, 64, 'rgba32float')} 16:${countTex(textures, 4096, 16, 'rgba32float')} 4:${countTex(textures, 4096, 4, 'rgba32float')}`);
// Identification follow-up (2026-12-14, continuation of #296):
// the BVH set is identified by the creation delta of the
// setBvhData call, not by a format filter over the whole list.
// A format filter also sweeps in the lights texture
// (rgba32float 512x1, created at construction since #228),
// which is not a BVH texture; the delta names exactly the
// textures setBvhData installed. The lights texture's own
// exactly-once destroy stays pinned by the general check below
// (every created texture) and by the #296 dedicated test.
const bvhTexs = textures.slice(texCountBeforeBvh);

renderer.setBvhData(null);
check('setBvhData(null) destroys nothing (the installed textures are kept for reuse)',
  textures.every((t) => t.destroyCount === 0),
  `counts ${textures.map((t) => t.destroyCount).join(',')}`);
const texCountBeforeReinstall = textures.length;
renderer.setBvhData(bvhData);
check('a second setBvhData creates no new textures (the installed set is reused)',
  textures.length === texCountBeforeReinstall, `got ${textures.length - texCountBeforeReinstall} new`);

const curveData = { curvesData: new Float32Array(16), nodesData: new Float32Array(16) };
const texCountBeforeCurve = textures.length;
renderer.setStrandCurveData(curveData);
check('setStrandCurveData creates one more 4096x16 and one more 4096x64 rgba32float texture',
  countTex(textures, 4096, 16, 'rgba32float') === 2 && countTex(textures, 4096, 64, 'rgba32float') === 3,
  `got 16:${countTex(textures, 4096, 16, 'rgba32float')} 64:${countTex(textures, 4096, 64, 'rgba32float')}`);
const curveTexs = textures.slice(texCountBeforeCurve);
const seven = [dummy, ...bvhTexs, ...curveTexs];
check('the seven dispose-leak textures are identified (dummy + 4 BVH + 2 curve)',
  seven.length === 7 && bvhTexs.length === 4 && curveTexs.length === 2,
  `got dummy:${dummy ? 1 : 0} bvh:${bvhTexs.length} curve:${curveTexs.length}`);
check('none of the seven is destroyed before dispose',
  seven.every((t) => t.destroyCount === 0),
  `counts ${seven.map((t) => t.destroyCount).join(',')}`);

renderer.dispose();
check('dispose destroys each of the seven textures exactly once',
  seven.every((t) => t.destroyCount === 1),
  `counts ${seven.map((t) => t.destroyCount).join(',')}`);
check('after dispose every created texture is destroyed exactly once (no leak, no double destroy)',
  textures.every((t) => t.destroyCount === 1),
  `counts ${textures.map((t) => `${t.desc.format}@${t.desc.size.join('x')}:${t.destroyCount}`).join(', ')}`);

// A renderer that never installs BVH / curve data still holds
// the dummy, and dispose must destroy exactly that one.
const bare = makeFakeDevice();
const bareRenderer = M.createPbrRenderer(bare.device, 64, 64);
let bareThrew = false;
try { bareRenderer.dispose(); } catch { bareThrew = true; }
const bareDummy = bare.textures.find((t) => isTex(t, 1, 1, 'rgba32float'));
check('dispose without BVH/curve data destroys the dummy exactly once and does not throw',
  !bareThrew && bareDummy !== undefined && bareDummy.destroyCount === 1,
  `threw:${bareThrew} dummyCount:${bareDummy ? bareDummy.destroyCount : 'none'}`);

// A device without createTexture (the GL harness shape) must
// survive construction and dispose.
const noTex = makeFakeDevice();
delete noTex.device.createTexture;
let noTexThrew = false;
try {
  const r = M.createPbrRenderer(noTex.device, 64, 64);
  r.dispose();
} catch { noTexThrew = true; }
check('a device without createTexture survives construction and dispose', !noTexThrew, 'threw');

// Landing-time addition (2026-12-14, #274 landing prep item 3):
// dispose() has no re-entry guard, so a second dispose() calls
// destroy() on every held texture again. On a real device,
// GPUTexture.destroy() is idempotent (a no-op on an already
// destroyed texture), so the re-entry is harmless there; this
// fake device can only pin that the renderer's own code does
// not throw when dispose() is called twice.
const twice = makeFakeDevice();
const twiceRenderer = M.createPbrRenderer(twice.device, 64, 64);
let twiceThrew = false;
try { twiceRenderer.dispose(); twiceRenderer.dispose(); } catch { twiceThrew = true; }
check('calling dispose() twice does not throw (re-entry; real-device destroy() is idempotent per the WebGPU spec)',
  !twiceThrew, 'threw');

// (2) source form: dispose destroys all three holders, and
// dummyView is derived from a held dummy texture.
const src = readFileSync(join(ROOT, 'lib', 'gpgpuPbrRender.ts'), 'utf8');
const bodyOf = (startMarker, endMarker) => {
  const s = src.indexOf(startMarker);
  if (s < 0) return '';
  const e = src.indexOf(endMarker, s);
  return e < 0 ? '' : src.slice(s, e);
};
const disposeBody = bodyOf('dispose() {', '\n    },');
check('dispose destroys the BVH textures, the curve textures and the dummy texture',
  disposeBody.includes('bvhTexReal') && disposeBody.includes('curveTexReal') && disposeBody.includes('dummyTex')
    && (disposeBody.match(/destroy\?\.\(\)/g) || []).length >= 3,
  'dispose body lacks one of the three destroys');
check('dummyView is derived from a held dummyTex (const dummyTex declaration feeds dummyView)',
  /const dummyTex[^;]*=[^;]*mkBvhTex\(1, 1\)/.test(src)
    && src.includes('dummyTex ? dummyTex.createView() : {}'),
  'no held dummyTex declaration feeding dummyView');

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

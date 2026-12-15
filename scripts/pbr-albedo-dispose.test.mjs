// #269 FIX-PBR-TEXB-ALBEDO-DISPOSE dedicated test (2026-12-13):
// the PT renderer's albedo (image) texture must be destroyed
// when it is replaced and when the renderer is disposed.
// Before #269, installWhiteAlbedo and setAlbedoImage overwrote
// albedoTexObj with a fresh createTexture without destroying
// the previous texture, and dispose() never destroyed it, so
// every image install / clear leaked one GPU texture for the
// life of the renderer (and the last one past dispose).
// Pins (1) the behaviour with a counting fake device (the
// device interface is mock-shaped by design), and (2) the
// source form: the destroy stands immediately before the
// createTexture in both install paths, and inside dispose.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.pbr-albedo-dispose-bundle-${process.pid}.mjs`);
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

// (1) behaviour: a fake device whose textures count their
// destroy() calls. Albedo textures are the rgba8unorm-srgb
// ones; the BVH dummies are rgba32float.
const textures = [];
const fakeDevice = {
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
const albedoTexs = () => textures.filter((t) => t.desc.format === 'rgba8unorm-srgb');

const renderer = M.createPbrRenderer(fakeDevice, 64, 64);
check('construction installs exactly one albedo texture (the white stand-in)', albedoTexs().length === 1, `got ${albedoTexs().length}`);
const white1 = albedoTexs()[0];
check('white stand-in is alive after construction', white1.destroyCount === 0, `got ${white1.destroyCount}`);

renderer.setAlbedoImage(2, 2, new Uint8Array(2 * 2 * 4).fill(128));
check('first setAlbedoImage installs a second albedo texture', albedoTexs().length === 2, `got ${albedoTexs().length}`);
const img1 = albedoTexs()[1];
check('replaced white stand-in is destroyed exactly once', white1.destroyCount === 1, `got ${white1.destroyCount}`);
check('freshly installed image texture is alive', img1.destroyCount === 0, `got ${img1.destroyCount}`);

renderer.setAlbedoImage(4, 4, new Uint8Array(4 * 4 * 4).fill(64));
check('second setAlbedoImage installs a third albedo texture', albedoTexs().length === 3, `got ${albedoTexs().length}`);
const img2 = albedoTexs()[2];
check('replaced image texture is destroyed exactly once', img1.destroyCount === 1, `got ${img1.destroyCount}`);
check('second image texture is alive', img2.destroyCount === 0, `got ${img2.destroyCount}`);

renderer.clearAlbedoImage();
check('clearAlbedoImage installs a fresh white stand-in', albedoTexs().length === 4, `got ${albedoTexs().length}`);
const white2 = albedoTexs()[3];
check('cleared image texture is destroyed exactly once', img2.destroyCount === 1, `got ${img2.destroyCount}`);
check('fresh white stand-in is alive before dispose', white2.destroyCount === 0, `got ${white2.destroyCount}`);

renderer.dispose();
check('dispose destroys the standing albedo texture exactly once', white2.destroyCount === 1, `got ${white2.destroyCount}`);
check('every albedo texture ends destroyed exactly once', albedoTexs().every((t) => t.destroyCount === 1),
  `counts ${albedoTexs().map((t) => t.destroyCount).join(',')}`);

// (2) source form: the destroy stands before the create in
// both install paths, and dispose carries the destroy.
const src = readFileSync(join(ROOT, 'lib', 'gpgpuPbrRender.ts'), 'utf8');
const bodyOf = (startMarker, endMarker) => {
  const s = src.indexOf(startMarker);
  if (s < 0) return '';
  const e = src.indexOf(endMarker, s);
  return e < 0 ? '' : src.slice(s, e);
};
const whiteBody = bodyOf('const installWhiteAlbedo', '\n  };');
check('installWhiteAlbedo destroys the previous texture before creating the next',
  whiteBody.includes('albedoTexObj?.destroy?.();')
    && whiteBody.indexOf('albedoTexObj?.destroy?.();') < whiteBody.indexOf('albedoTexObj = dev.createTexture'),
  'destroy missing or not before the createTexture assignment in installWhiteAlbedo');
const setBody = bodyOf('setAlbedoImage(width: number, height: number, data: Uint8Array) {', '\n    },');
check('setAlbedoImage destroys the previous texture before creating the next',
  setBody.includes('albedoTexObj?.destroy?.();')
    && setBody.indexOf('albedoTexObj?.destroy?.();') < setBody.indexOf('albedoTexObj = dev.createTexture'),
  'destroy missing or not before the createTexture assignment in setAlbedoImage');
const disposeBody = bodyOf('dispose() {', '\n    },');
check('dispose destroys the albedo texture', disposeBody.includes('albedoTexObj?.destroy?.();'),
  'no albedo destroy in dispose');
check('albedo texture is created at exactly two sites',
  (src.match(/albedoTexObj = dev\.createTexture/g) || []).length === 2,
  `got ${(src.match(/albedoTexObj = dev\.createTexture/g) || []).length}`);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

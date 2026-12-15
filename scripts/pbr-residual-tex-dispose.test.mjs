// #296 FIX-PBR-DISPOSE-LEAKS-RESIDUAL dedicated test (2026-12-14):
// the PT renderer's three residual textures — the environment
// texture (binding 20), the BVH materials texture and the
// lights texture (binding 24) — must be destroyed when they
// are replaced and when the renderer is disposed.
// Before #296, envTexObj was overwritten without a destroy by
// both install paths (installBlackEnv, which runs at
// construction and from clearEnvironmentImage, and
// setEnvironmentImage), so every environment install leaked
// the previous texture, and dispose() destroyed none of the
// three. bvhMatsTex is created lazily exactly once (guarded by
// `if (!bvhMatsTex)`) and lightsTexObj exactly once at
// construction, so those two have no replacement path — their
// only leak was at dispose.
// Pins (1) the behaviour with a counting fake device whose
// target textures throw on a second destroy (so a double
// destroy on any pinned path — swaps or a repeated dispose —
// fails loudly), (2) that the trace bind group built after an
// environment replacement carries the live env texture's view
// at binding 20, and (3) the source form: the destroy stands
// immediately before the createTexture in both env install
// paths, the dispose body destroys all three holders and
// nulls them, and the creation-site counts are unchanged.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.pbr-residual-tex-dispose-bundle-${process.pid}.mjs`);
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
// destroy() calls. The three target kinds are identified by
// size and format: env = rgba16float, the BVH materials
// texture = rgba32float 1024x64, lights = rgba32float 512x1.
// A target texture throws on a second destroy.
const isEnv = (t) => t.desc.format === 'rgba16float';
const isBvhMats = (t) => t.desc.format === 'rgba32float' && t.desc.size[0] === 1024 && t.desc.size[1] === 64;
const isLights = (t) => t.desc.format === 'rgba32float' && t.desc.size[0] === 512 && t.desc.size[1] === 1;
const isTarget = (t) => isEnv(t) || isBvhMats(t) || isLights(t);
const textures = [];
const bindGroups = [];
const fakeDevice = {
  queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
  createBuffer: (desc) => ({ size: desc.size, destroyCount: 0, destroy() { this.destroyCount += 1; } }),
  createTexture: (desc) => {
    const t = {
      id: textures.length, desc, destroyCount: 0,
      createView: () => ({ texId: t.id }),
      destroy() {
        if (isTarget(t) && this.destroyCount > 0) throw new Error(`target texture #${t.id} destroyed twice`);
        this.destroyCount += 1;
      },
    };
    textures.push(t);
    return t;
  },
  createSampler: () => ({}),
  createShaderModule: () => ({}),
  createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
  createBindGroup: (desc) => { bindGroups.push(desc); return {}; },
  createCommandEncoder: () => ({
    beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
    copyBufferToBuffer() {}, clearBuffer() {}, finish: () => ({}),
  }),
};
const envTexs = () => textures.filter(isEnv);
const bvhMatsTexs = () => textures.filter(isBvhMats);
const lightsTexs = () => textures.filter(isLights);
// The view at binding 20 of the most recent bind group that
// carries binding 20 (the trace bind group).
const lastEnvBinding = () => {
  for (let i = bindGroups.length - 1; i >= 0; i--) {
    const e = (bindGroups[i].entries || []).find((x) => x.binding === 20);
    if (e) return e.resource;
  }
  return undefined;
};

let threw = null;
let renderer = null;
try {
  renderer = M.createPbrRenderer(fakeDevice, 64, 64);
} catch (e) { threw = e; }
check('construction does not throw', threw === null, String(threw));
check('construction installs exactly one env texture (the 1x1 black stand-in), alive',
  envTexs().length === 1 && envTexs()[0].desc.size[0] === 1 && envTexs()[0].destroyCount === 0,
  `got ${envTexs().length} counts ${envTexs().map((t) => t.destroyCount).join(',')}`);
check('construction installs exactly one lights texture, alive',
  lightsTexs().length === 1 && lightsTexs()[0].destroyCount === 0,
  `got ${lightsTexs().length}`);
check('construction creates no BVH materials texture (it is lazy)',
  bvhMatsTexs().length === 0, `got ${bvhMatsTexs().length}`);
const envStandIn = envTexs()[0];
const lightsTex = lightsTexs()[0];

// setEnvironmentImage: the defect path — the replaced stand-in
// must be destroyed exactly once.
threw = null;
try { renderer.setEnvironmentImage(4, 2, new Float32Array(4 * 2 * 3)); } catch (e) { threw = e; }
check('setEnvironmentImage does not throw', threw === null, String(threw));
check('setEnvironmentImage creates a second env texture',
  envTexs().length === 2, `got ${envTexs().length}`);
check('setEnvironmentImage destroys the replaced stand-in exactly once',
  envStandIn.destroyCount === 1, `got ${envStandIn.destroyCount}`);
const envReal1 = envTexs()[1];
check('the installed env texture is alive', envReal1.destroyCount === 0, `got ${envReal1.destroyCount}`);
{
  const v = lastEnvBinding();
  check('after setEnvironmentImage the trace bind group binding 20 carries the live env texture\'s view',
    v !== undefined && v.texId === envReal1.id && envReal1.destroyCount === 0,
    `bound ${JSON.stringify(v)}, live #${envReal1.id}`);
}

// A second setEnvironmentImage destroys the first real texture.
renderer.setEnvironmentImage(2, 2, new Float32Array(2 * 2 * 3));
check('a second setEnvironmentImage creates a third env texture',
  envTexs().length === 3, `got ${envTexs().length}`);
check('a second setEnvironmentImage destroys the previous env texture exactly once',
  envReal1.destroyCount === 1, `got ${envReal1.destroyCount}`);
const envReal2 = envTexs()[2];
check('the second installed env texture is alive', envReal2.destroyCount === 0, `got ${envReal2.destroyCount}`);

// clearEnvironmentImage routes through installBlackEnv: the
// same destroy-before-create must hold there.
renderer.clearEnvironmentImage();
check('clearEnvironmentImage creates a fourth env texture (the stand-in again)',
  envTexs().length === 4 && envTexs()[3].desc.size[0] === 1, `got ${envTexs().length}`);
check('clearEnvironmentImage destroys the replaced env texture exactly once',
  envReal2.destroyCount === 1, `got ${envReal2.destroyCount}`);
const envStandIn2 = envTexs()[3];
check('the re-installed stand-in is alive', envStandIn2.destroyCount === 0, `got ${envStandIn2.destroyCount}`);

// BVH materials: lazy creation on the first setBvhData with
// materials, reuse afterwards, kept across setBvhData(null).
const bvhData = {
  blas: { nodesData: new Float32Array(16), trisData: new Float32Array(16) },
  tlas: { topData: new Float32Array(16), instData: new Float32Array(16) },
  materials: new Float32Array(16),
};
renderer.setBvhData(bvhData);
check('setBvhData with materials creates exactly one BVH materials texture, alive',
  bvhMatsTexs().length === 1 && bvhMatsTexs()[0].destroyCount === 0,
  `got ${bvhMatsTexs().length}`);
const bvhMats = bvhMatsTexs()[0];
renderer.setBvhData(bvhData);
check('a second setBvhData creates no new BVH materials texture and destroys nothing',
  bvhMatsTexs().length === 1 && bvhMats.destroyCount === 0,
  `got ${bvhMatsTexs().length} count ${bvhMats.destroyCount}`);
renderer.setBvhData(null);
check('setBvhData(null) keeps the BVH materials texture for reuse (no destroy)',
  bvhMats.destroyCount === 0, `got ${bvhMats.destroyCount}`);
check('the lights texture is untouched by the env/BVH traffic (still one, alive)',
  lightsTexs().length === 1 && lightsTex.destroyCount === 0,
  `got ${lightsTexs().length} count ${lightsTex.destroyCount}`);

// dispose: all three standing textures are destroyed, once.
threw = null;
try { renderer.dispose(); } catch (e) { threw = e; }
check('dispose does not throw', threw === null, String(threw));
check('dispose destroys the standing env texture exactly once',
  envStandIn2.destroyCount === 1, `got ${envStandIn2.destroyCount}`);
check('dispose destroys the BVH materials texture exactly once',
  bvhMats.destroyCount === 1, `got ${bvhMats.destroyCount}`);
check('dispose destroys the lights texture exactly once',
  lightsTex.destroyCount === 1, `got ${lightsTex.destroyCount}`);
check('every env texture ends destroyed exactly once',
  envTexs().every((t) => t.destroyCount === 1),
  `counts ${envTexs().map((t) => t.destroyCount).join(',')}`);

// Double dispose: no exception, no second destroy of any
// target texture (the fake throws on that).
threw = null;
try { renderer.dispose(); } catch (e) { threw = e; }
check('a second dispose does not throw', threw === null, String(threw));
check('a second dispose leaves every target texture at exactly one destroy',
  envTexs().every((t) => t.destroyCount === 1) && bvhMats.destroyCount === 1 && lightsTex.destroyCount === 1,
  `env ${envTexs().map((t) => t.destroyCount).join(',')} mats ${bvhMats.destroyCount} lights ${lightsTex.destroyCount}`);

// A device without createTexture (the GL-harness mock shape):
// construction and dispose stay safe with none of the three.
{
  const bare = { ...fakeDevice };
  delete bare.createTexture;
  threw = null;
  try {
    const r = M.createPbrRenderer(bare, 16, 16);
    r.dispose();
    r.dispose();
  } catch (e) { threw = e; }
  check('device without createTexture: construction and double dispose do not throw', threw === null, String(threw));
}

// (2) source form: the destroy stands before the create in
// both env install paths, dispose destroys and nulls all
// three holders, and the creation-site counts are unchanged.
const src = readFileSync(join(ROOT, 'lib', 'gpgpuPbrRender.ts'), 'utf8');
const bodyOf = (startMarker, endMarker) => {
  const s = src.indexOf(startMarker);
  if (s < 0) return '';
  const e = src.indexOf(endMarker, s);
  return e < 0 ? '' : src.slice(s, e);
};
const blackEnvBody = bodyOf('const installBlackEnv', '\n  };');
check('installBlackEnv destroys the previous texture before creating the next',
  blackEnvBody.includes('envTexObj?.destroy?.();')
    && blackEnvBody.indexOf('envTexObj?.destroy?.();') < blackEnvBody.indexOf('envTexObj = dev.createTexture'),
  'destroy missing or not before the createTexture assignment in installBlackEnv');
const setEnvBody = bodyOf('setEnvironmentImage(width', '\n    },');
check('setEnvironmentImage destroys the previous texture before creating the next',
  setEnvBody.includes('envTexObj?.destroy?.();')
    && setEnvBody.indexOf('envTexObj?.destroy?.();') < setEnvBody.indexOf('envTexObj = dev.createTexture'),
  'destroy missing or not before the createTexture assignment in setEnvironmentImage');
const disposeBody = bodyOf('dispose() {', '\n    },');
check('dispose destroys and nulls the env texture',
  disposeBody.includes('envTexObj?.destroy?.();') && disposeBody.includes('envTexObj = null;'),
  'no env destroy/null in dispose');
check('dispose destroys and nulls the BVH materials texture',
  disposeBody.includes('bvhMatsTex?.destroy?.();') && disposeBody.includes('bvhMatsTex = null;'),
  'no BVH materials destroy/null in dispose');
check('dispose destroys and nulls the lights texture',
  disposeBody.includes('lightsTexObj?.destroy?.();') && disposeBody.includes('lightsTexObj = null;'),
  'no lights destroy/null in dispose');
check('env texture is created at exactly two sites',
  (src.match(/envTexObj = dev\.createTexture/g) || []).length === 2,
  `got ${(src.match(/envTexObj = dev\.createTexture/g) || []).length}`);
check('BVH materials texture is created at exactly one site',
  (src.match(/bvhMatsTex = mkBvhTex/g) || []).length === 1,
  `got ${(src.match(/bvhMatsTex = mkBvhTex/g) || []).length}`);
check('lights texture is created at exactly one site',
  (src.match(/lightsTexObj = dev\.createTexture/g) || []).length === 1,
  `got ${(src.match(/lightsTexObj = dev\.createTexture/g) || []).length}`);

// (3) no new config keys
{
  const registry = JSON.parse(readFileSync(join(ROOT, 'lib', 'keyRegistry', 'key_registry.json'), 'utf8'));
  const record = JSON.parse(readFileSync(join(ROOT, 'scripts', 'validate-keys.fingerprint.json'), 'utf8'));
  check('registry untouched by this unit (count matches the fingerprint record)',
    registry.keyCount === record.keyCount && registry.keys.length === registry.keyCount,
    `${registry.keyCount} vs ${record.keyCount}`);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

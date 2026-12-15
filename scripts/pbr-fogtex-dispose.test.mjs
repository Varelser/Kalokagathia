// #288 FIX-PBR-FOGTEXTURE-LEAK dedicated test (2026-12-14):
// the PT renderer's fog density texture (binding 30, a 3D
// r16float texture) must be destroyed when it is replaced and
// when the renderer is disposed.
// Before #288, installFogStandIn overwrote fogTexObj with a
// fresh createTexture without destroying the previous texture
// (it runs at construction and again from setScene when the
// fogGrid extension drops while a real field is installed, so
// the real 64^3 field texture leaked), and dispose() never
// destroyed fogTexObj. installFogField already destroyed the
// previous texture before re-creating it; that path must stay
// at exactly one destroy per replacement.
// Pins (1) the behaviour with a counting fake device whose 3D
// textures throw on a second destroy (so a double destroy
// anywhere — swap paths or a repeated dispose — fails loudly),
// (2) that every trace bind group built after a replacement
// carries the live fog texture's view at binding 30, and
// (3) the source form: the destroy stands immediately before
// the createTexture in both install paths, and inside dispose.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.pbr-fogtex-dispose-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        createPbrRenderer, pbrRenderSceneFromConfig, resolvePbrRenderParams,
        buildPbrParticleGrid, PBR_FOG_GRID_DIM,
      } from './lib/gpgpuPbrRender.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// (1) behaviour: a fake device whose textures count their
// destroy() calls. Fog textures are the 3D ones (dimension
// '3d'); every other texture of the renderer is 2D. A fog
// texture throws on a second destroy.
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
        if (desc.dimension === '3d' && this.destroyCount > 0) throw new Error(`fog texture #${t.id} destroyed twice`);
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
const fogTexs = () => textures.filter((t) => t.desc.dimension === '3d');
const DIM = M.PBR_FOG_GRID_DIM;
const isStandIn = (t) => t.desc.size[0] === 1 && t.desc.size[1] === 1 && t.desc.size[2] === 1;
const isField = (t) => t.desc.size[0] === DIM && t.desc.size[1] === DIM && t.desc.size[2] === DIM;
// The view at binding 30 of the most recent bind group that
// carries binding 30 (the trace bind group).
const lastFogBinding = () => {
  for (let i = bindGroups.length - 1; i >= 0; i--) {
    const e = (bindGroups[i].entries || []).find((x) => x.binding === 30);
    if (e) return e.resource;
  }
  return undefined;
};
const boundToLive = (t, label) => {
  const v = lastFogBinding();
  check(`${label}: trace bind group binding 30 carries the live fog texture's view`,
    v !== undefined && v.texId === t.id && t.destroyCount === 0,
    `bound ${JSON.stringify(v)}, live #${t.id} destroyCount ${t.destroyCount}`);
};

function makeGrid(seed) {
  const flat = new Float32Array([0.5 + seed * 0.1, 0.5, 0.5, 2, 2, 2, 3.5, 1, 2.5]);
  return M.buildPbrParticleGrid(flat, 0.2, { gridMin: [0, 0, 0], gridCell: 0.5, gridDim: 16 });
}
const CAM = { camera: { pos: [0, 8.85, 26], target: [0, 6.85, 0], focal: 3.1152, focusDist: 26 } };
const params = M.resolvePbrRenderParams({});
const sceneWith = (grid, fogGrid) => M.pbrRenderSceneFromConfig(
  fogGrid ? { gpgpuPbrFogEnabled: true, gpgpuPbrFogGrid: true } : { gpgpuPbrFogEnabled: true },
  { ...CAM, particles: grid },
);

let threw = null;
let renderer = null;
try {
  renderer = M.createPbrRenderer(fakeDevice, 64, 64);
} catch (e) { threw = e; }
check('construction does not throw', threw === null, String(threw));
check('construction installs exactly one fog texture (the 1x1x1 stand-in)',
  fogTexs().length === 1 && isStandIn(fogTexs()[0]), `got ${fogTexs().length}`);
const stand1 = fogTexs()[0];
check('initial stand-in is alive after construction', stand1.destroyCount === 0, `got ${stand1.destroyCount}`);
boundToLive(stand1, 'construction');

// Field install via a new grid (installFogField, the
// grid-change branch): the existing destroy, exactly once.
threw = null;
try { renderer.setScene(sceneWith(makeGrid(1), true), params, 0); } catch (e) { threw = e; }
check('setScene (fogGrid on, new grid) does not throw', threw === null, String(threw));
check('field install creates a second fog texture of the field size',
  fogTexs().length === 2 && isField(fogTexs()[1]), `got ${fogTexs().length}`);
const field1 = fogTexs()[1];
check('field install destroys the replaced stand-in exactly once (unchanged path)', stand1.destroyCount === 1, `got ${stand1.destroyCount}`);
check('installed field texture is alive', field1.destroyCount === 0, `got ${field1.destroyCount}`);
boundToLive(field1, 'field install');

// Back to the stand-in (installFogStandIn from setScene): the
// defect path — the real field texture must be destroyed.
threw = null;
try { renderer.setScene(sceneWith(makeGrid(2), false), params, 0); } catch (e) { threw = e; }
check('setScene (fogGrid off, new grid, field installed) does not throw', threw === null, String(threw));
check('stand-in re-install creates a third fog texture (1x1x1)',
  fogTexs().length === 3 && isStandIn(fogTexs()[2]), `got ${fogTexs().length}`);
const stand2 = fogTexs()[2];
check('stand-in re-install destroys the replaced field texture exactly once', field1.destroyCount === 1, `got ${field1.destroyCount}`);
check('re-installed stand-in is alive', stand2.destroyCount === 0, `got ${stand2.destroyCount}`);
boundToLive(stand2, 'stand-in re-install');

// Stand-in kept while fogGrid stays off: no create, no destroy.
renderer.setScene(sceneWith(makeGrid(3), false), params, 0);
check('fogGrid off with no field installed: no fog texture churn',
  fogTexs().length === 3 && stand2.destroyCount === 0, `count ${fogTexs().length}, stand-in destroyCount ${stand2.destroyCount}`);

// Extension toggled on with the same grid object (the
// "toggled on without a grid change" branch of installFogField):
// the existing destroy, exactly once.
const gridSame = makeGrid(4);
renderer.setScene(sceneWith(gridSame, false), params, 0);
renderer.setScene(sceneWith(gridSame, true), params, 0);
check('toggle-on field install creates a fourth fog texture of the field size',
  fogTexs().length === 4 && isField(fogTexs()[3]), `got ${fogTexs().length}`);
const field2 = fogTexs()[3];
check('toggle-on field install destroys the replaced stand-in exactly once (unchanged path)', stand2.destroyCount === 1, `got ${stand2.destroyCount}`);
boundToLive(field2, 'toggle-on field install');

// Field to field (a new grid with the extension still on).
renderer.setScene(sceneWith(makeGrid(5), true), params, 0);
check('field-to-field install creates a fifth fog texture of the field size',
  fogTexs().length === 5 && isField(fogTexs()[4]), `got ${fogTexs().length}`);
const field3 = fogTexs()[4];
check('field-to-field install destroys the replaced field exactly once (unchanged path)', field2.destroyCount === 1, `got ${field2.destroyCount}`);
boundToLive(field3, 'field-to-field install');

// dispose: the standing fog texture is destroyed, once.
threw = null;
try { renderer.dispose(); } catch (e) { threw = e; }
check('dispose does not throw', threw === null, String(threw));
check('dispose destroys the standing fog texture exactly once', field3.destroyCount === 1, `got ${field3.destroyCount}`);
check('every fog texture ends destroyed exactly once', fogTexs().every((t) => t.destroyCount === 1),
  `counts ${fogTexs().map((t) => t.destroyCount).join(',')}`);

// Double dispose: no exception, no second destroy of a fog
// texture (the fake throws on that).
threw = null;
try { renderer.dispose(); } catch (e) { threw = e; }
check('a second dispose does not throw', threw === null, String(threw));
check('a second dispose leaves every fog texture at exactly one destroy', fogTexs().every((t) => t.destroyCount === 1),
  `counts ${fogTexs().map((t) => t.destroyCount).join(',')}`);

// A device without createTexture (the GL-harness mock shape):
// construction and dispose stay safe with no fog texture.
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
// both install paths, and dispose carries the destroy.
const src = readFileSync(join(ROOT, 'lib', 'gpgpuPbrRender.ts'), 'utf8');
const bodyOf = (startMarker, endMarker) => {
  const s = src.indexOf(startMarker);
  if (s < 0) return '';
  const e = src.indexOf(endMarker, s);
  return e < 0 ? '' : src.slice(s, e);
};
const standInBody = bodyOf('const installFogStandIn', '\n  };');
check('installFogStandIn destroys the previous texture before creating the next',
  standInBody.includes('fogTexObj?.destroy?.();')
    && standInBody.indexOf('fogTexObj?.destroy?.();') < standInBody.indexOf('fogTexObj = dev.createTexture'),
  'destroy missing or not before the createTexture assignment in installFogStandIn');
const fieldBody = bodyOf('const installFogField', '\n  };');
check('installFogField destroys the previous texture before creating the next',
  fieldBody.includes('fogTexObj?.destroy?.();')
    && fieldBody.indexOf('fogTexObj?.destroy?.();') < fieldBody.indexOf('fogTexObj = dev.createTexture'),
  'destroy missing or not before the createTexture assignment in installFogField');
check('installFogField carries exactly one destroy',
  (fieldBody.match(/fogTexObj\?\.destroy\?\.\(\);/g) || []).length === 1,
  `got ${(fieldBody.match(/fogTexObj\?\.destroy\?\.\(\);/g) || []).length}`);
const disposeBody = bodyOf('dispose() {', '\n    },');
check('dispose destroys the fog texture', disposeBody.includes('fogTexObj?.destroy?.();'),
  'no fog destroy in dispose');
check('fog texture is created at exactly two sites',
  (src.match(/fogTexObj = dev\.createTexture/g) || []).length === 2,
  `got ${(src.match(/fogTexObj = dev\.createTexture/g) || []).length}`);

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

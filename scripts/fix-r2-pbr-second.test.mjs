// FIX-R2-PBR-SECOND dedicated test (rebuilt 2026-12-14 for the
// #197 rebuild on the cumulative base carrying the #196 rebuild;
// the original 2026-12-04 test was lost with its isolated tree.
// This rebuild keeps the recreated 25-check structure and adds
// pins for the PBR-5 wiring (accumulate / renderAdaptive), the
// retained sqValid assignment, and the PBR-4 premise that the
// trace kernel really binds PBR_RENDER_STORAGE_BUFFER_LIMIT
// storage buffers). Subjects: PBR-2 (roughness catalog floor
// 0 -> 0.03), PBR-3 (per-frame PBR uniform fill gated by the
// variant predicates), PBR-4 (storage-buffer support branch for
// 8-buffer adapters), PBR-5 (float16 accumulation sample cap).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.second-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

await build({
  stdin: {
    contents: `
      export * as Mat from './lib/gpgpuPbrMaterial.ts';
      export * as Ren from './lib/gpgpuPbrRender.ts';
      export * as Gl from './lib/gpgpuPbrRenderGl.ts';
      export * as Reg from './lib/keyRegistry/index.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// ── PBR-2: catalog floor, description, registry ────────────
{
  const catalog = read('lib/parameterCatalog.ts');
  check('PBR-2: catalog row floors gpgpuPbrRoughness at 0.03',
    catalog.includes("{ key: 'gpgpuPbrRoughness', label: \"PBR Roughness\", tab: 'global', min: 0.03, max: 1, step: 0.01 }"));
  // Intentional pin (declared in the unit manifest): the
  // clearcoat row is out of this unit's scope; pinning its
  // standing form makes any later deadband fix a deliberate,
  // visible test change rather than a silent drift.
  check('PBR-2: clearcoat roughness row is out of scope and unchanged (intentional pin)',
    catalog.includes("{ key: 'gpgpuPbrClearcoatRoughness', label: \"PBR Clearcoat Roughness\", tab: 'global', min: 0, max: 1, step: 0.01 }"));
  const desc = read('lib/parameterDescriptions.ts');
  check('PBR-2: description text stands at 0.03-1 (the catalog was the only drift)',
    desc.includes("gpgpuPbrRoughness: 'PBRマテリアルの粗さ（GGX分布の広がり。0.03〜1）'"));
  const entry = M.Reg.getKeyEntry('gpgpuPbrRoughness');
  check('PBR-2: registry range.min follows the catalog (fingerprint covers keys only)',
    !!entry && entry.range && entry.range.min === 0.03 && entry.range.max === 1,
    JSON.stringify(entry && entry.range));
}

// ── PBR-3: predicate truth table + fill gate shape ─────────
{
  const off = { gpgpuPbrEnabled: false };
  check('PBR-3: disabled -> neither variant active for any target',
    ['points', 'geometry', 'both'].every((t) => !M.Mat.pbrPointsActive({ ...off, gpgpuPbrTarget: t })
      && !M.Mat.pbrGeometryActive({ ...off, gpgpuPbrTarget: t })));
  const on = { gpgpuPbrEnabled: true };
  check('PBR-3: target points -> points only',
    M.Mat.pbrPointsActive({ ...on, gpgpuPbrTarget: 'points' }) && !M.Mat.pbrGeometryActive({ ...on, gpgpuPbrTarget: 'points' }));
  check('PBR-3: target geometry -> geometry only',
    !M.Mat.pbrPointsActive({ ...on, gpgpuPbrTarget: 'geometry' }) && M.Mat.pbrGeometryActive({ ...on, gpgpuPbrTarget: 'geometry' }));
  check('PBR-3: target both -> both active',
    M.Mat.pbrPointsActive({ ...on, gpgpuPbrTarget: 'both' }) && M.Mat.pbrGeometryActive({ ...on, gpgpuPbrTarget: 'both' }));
  check('PBR-3: invalid target normalizes to points',
    M.Mat.pbrPointsActive({ ...on, gpgpuPbrTarget: 'bogus' }) && !M.Mat.pbrGeometryActive({ ...on, gpgpuPbrTarget: 'bogus' }));
  const visual = read('components/gpgpuVisualUpdates.ts');
  check('PBR-3: points fill is gated by pbrPointsActive',
    visual.includes('if (pbrPointsActive(config) && drawMat.uniforms.uPbrBaseColor) {'));
  check('PBR-3: geometry fill is gated by pbrGeometryActive',
    visual.includes('if (pbrGeometryActive(config) && geomMat.uniforms.uPbrBaseColor) {'));
  check('PBR-3: both fills still resolve the layered material (2 call sites)',
    (visual.match(/resolveLayeredPbrMaterial\(config\)/g) ?? []).length === 2);
}

// ── PBR-4: support predicate, device request, door refusal ─
{
  const sup = M.Ren.pbrRenderStorageBuffersSupported;
  check('PBR-4: supported at and above the limit',
    typeof sup === 'function' && sup(10) === true && sup(16) === true);
  check('PBR-4: unsupported below the limit / degenerate',
    typeof sup === 'function' && [8, 0, -1, NaN].every((v) => sup(v) === false));
  check('PBR-4 premise: the trace kernel binds exactly the declared storage-buffer limit',
    typeof M.Ren.PBR_RENDER_COMPUTE_WGSL === 'string'
    && (M.Ren.PBR_RENDER_COMPUTE_WGSL.match(/var<storage/g) ?? []).length === 10
    && M.Ren.PBR_RENDER_STORAGE_BUFFER_LIMIT === 10,
    `count=${(M.Ren.PBR_RENDER_COMPUTE_WGSL?.match(/var<storage/g) ?? []).length} limit=${M.Ren.PBR_RENDER_STORAGE_BUFFER_LIMIT}`);
  const renderSrc = read('lib/gpgpuPbrRender.ts');
  check('PBR-4: requestPbrRenderDevice branches to null on unsupported adapters',
    renderSrc.includes('if (!pbrRenderStorageBuffersSupported(adapter.limits.maxStorageBuffersPerShaderStage)) return null;'));

  const savedNavigator = globalThis.navigator;
  const setNavigator = (v) => Object.defineProperty(globalThis, 'navigator', {
    value: v, configurable: true, writable: true,
  });
  try {
    let deviceCalls = 0;
    setNavigator({
      gpu: {
        requestAdapter: async () => ({
          limits: { maxStorageBuffersPerShaderStage: 8 },
          requestDevice: async () => { deviceCalls += 1; return { fake: true }; },
        }),
      },
    });
    const dev = await M.Ren.requestPbrRenderDevice();
    check('PBR-4: 8-buffer adapter yields null without requesting a device',
      dev === null && deviceCalls === 0, `dev=${String(dev)} calls=${deviceCalls}`);
  } finally {
    setNavigator(savedNavigator);
  }

  // In this lineage createBuffer is the renderer's first device
  // call, so the sentinel marks "passed the door".
  const mockWith = (limits) => ({
    queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
    createBuffer: () => { throw new Error('mock-sentinel'); },
    ...(limits ? { limits } : {}),
  });
  const thrown = (fn) => { try { fn(); } catch (e) { return String(e && e.message); } return ''; };
  check('PBR-4: createPbrRenderer refuses a device reporting 8 buffers, by name',
    thrown(() => M.Ren.createPbrRenderer(mockWith({ maxStorageBuffersPerShaderStage: 8 }), 32, 32))
      .includes('maxStorageBuffersPerShaderStage'));
  check('PBR-4: createPbrRenderer does not refuse a device reporting 10 buffers',
    thrown(() => M.Ren.createPbrRenderer(mockWith({ maxStorageBuffersPerShaderStage: 10 }), 32, 32)) === 'mock-sentinel');
  check('PBR-4: createPbrRenderer does not refuse a device reporting no limits',
    thrown(() => M.Ren.createPbrRenderer(mockWith(null), 32, 32)) === 'mock-sentinel');
}

// ── PBR-5: float16 sample cap arithmetic + wiring ──────────
{
  const cap = M.Gl.PBR_RENDER_GL_FLOAT16_SAMPLE_CAP;
  const capOf = M.Gl.pbrRenderGlSampleCap;
  const batches = M.Gl.pbrRenderGlAccumulateBatches;
  check('PBR-5: cap constant is 2048', cap === 2048);
  check('PBR-5: sample cap by format',
    typeof capOf === 'function' && capOf('float16') === 2048 && capOf('float32') === Infinity);
  check('PBR-5: float32 batches are the standing form',
    typeof batches === 'function'
    && batches('float32', 0, 256) === 64
    && batches('float32', 9999, 3) === 1);
  check('PBR-5: float16 batches clamp to the remaining budget',
    typeof batches === 'function'
    && batches('float16', 0, 256) === 64
    && batches('float16', 2000, 256) === 12
    && batches('float16', 2044, 256) === 1);
  check('PBR-5: float16 stops at the cap',
    typeof batches === 'function' && batches('float16', 2048, 256) === 0);
  check('PBR-5: float16 stays stopped past the cap',
    typeof batches === 'function' && batches('float16', 4096, 256) === 0);
  const glSrc = read('lib/gpgpuPbrRenderGl.ts');
  check('PBR-5 wiring: accumulate routes its batch count through the cap and stops at 0',
    glSrc.includes('const batches = pbrRenderGlAccumulateBatches(ctx.format, total, samples);')
    && glSrc.includes('if (batches === 0) return;'));
  check('PBR-5 wiring: renderAdaptive ceiling follows the cap',
    glSrc.includes('const max = Math.min(currentParams.samples, pbrRenderGlSampleCap(ctx.format));'));
  check('PBR-5: the sqValid assignment itself is retained in accumulate (its cap-reached skip is declared in the manifest)',
    glSrc.includes('if (ext.adaptive) sqValid = true;'));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

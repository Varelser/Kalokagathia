// Dedicated tests for #468: the SDF expression collider's
// missing routing declaration.
//
// The defect: lib/webgpuComputeFoundation.ts never requested a
// feature for the SDF expression collider (gpgpuSdfExpr*), so a
// config whose only WebGL-only ingredient was the expression
// collider (enabled, with a source text) reported
// canRunRequestedConfig === true and routed to WebGPU — where
// no grid collider supply exists at all — and the collision
// silently vanished. The mesh SDF beside it declares
// 'mesh-sdf-collider' and routes to WebGL; the expression,
// which bakes into the very same MeshSdfGrid contract and
// fills the same single-body slot in the WebGL passes, had no
// declaration.
//
// These tests pin, in order:
//   1. an expression-only config requests 'sdf-expr-collider',
//      finds it unsupported, and therefore does NOT claim the
//      WebGPU route (it falls back to WebGL like the mesh SDF);
//   2. the declaration follows isSdfExpressionRequested
//      exactly (the consumption side's single definition:
//      enable key on AND a non-blank source text);
//   3. configs that do not request the expression collider are
//      byte-identical to before (default report pinned, mesh
//      SDF alone does not declare the expression, mesh +
//      expression declares both);
//   4. the supported list is untouched — the feature is
//      declared, deliberately NOT supported;
//   5. the source wiring: the foundation reads the shared
//      predicate and pushes the declaration next to the mesh
//      SDF's.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'sdf-expr-routing-468-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

await build({
  stdin: {
    contents: `
      export { getWebgpuComputeCapabilityReport, WEBGPU_COMPUTE_SUPPORTED_FEATURES } from './lib/webgpuComputeFoundation.ts';
      export { isSdfExpressionRequested } from './lib/sdfExpressionCollider.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { getWebgpuComputeCapabilityReport, WEBGPU_COMPUTE_SUPPORTED_FEATURES, isSdfExpressionRequested, DEFAULT_CONFIG } = lib;

const report = (overrides) => getWebgpuComputeCapabilityReport({ ...DEFAULT_CONFIG, ...overrides });
const EXPR = { gpgpuSdfExprEnabled: true, gpgpuSdfExprSource: 'length(p) - 1.0' };

// 1. The defect case: expression only. Before #468 the report
// claimed the WebGPU route could run this config and the
// collider silently vanished there.
{
  const rep = report(EXPR);
  check('expression-only config requests sdf-expr-collider',
    rep.requestedFeatures.includes('sdf-expr-collider'),
    `requested=${JSON.stringify(rep.requestedFeatures)}`);
  check('sdf-expr-collider is reported unsupported',
    rep.unsupportedFeatures.includes('sdf-expr-collider'));
  check('expression-only config does NOT claim the WebGPU route',
    rep.canRunRequestedConfig === false);
}

// 2. The declaration is exactly isSdfExpressionRequested — the
// same single definition the WebGL consumption side reads
// (lib/sdfExpressionCollider.ts). No parallel re-derivation.
{
  const combos = [
    {},
    { gpgpuSdfExprEnabled: false },
    { gpgpuSdfExprEnabled: false, gpgpuSdfExprSource: 'length(p) - 1.0' },
    { gpgpuSdfExprEnabled: true },
    { gpgpuSdfExprEnabled: true, gpgpuSdfExprSource: '' },
    { gpgpuSdfExprEnabled: true, gpgpuSdfExprSource: '   ' },
    { gpgpuSdfExprEnabled: true, gpgpuSdfExprSource: 'length(p) - 1.0' },
    { gpgpuSdfExprEnabled: true, gpgpuSdfExprSource: '  length(p) - 1.0  ' },
  ];
  check('declaration matches isSdfExpressionRequested on every combination',
    combos.every((c) => {
      const cfg = { ...DEFAULT_CONFIG, ...c };
      return report(c).requestedFeatures.includes('sdf-expr-collider') === isSdfExpressionRequested(cfg);
    }));
  check('enable key off with a source does not declare',
    !report({ gpgpuSdfExprEnabled: false, gpgpuSdfExprSource: 'length(p) - 1.0' }).requestedFeatures.includes('sdf-expr-collider'));
  check('enable key on with a blank source does not declare',
    !report({ gpgpuSdfExprEnabled: true, gpgpuSdfExprSource: '   ' }).requestedFeatures.includes('sdf-expr-collider'));
}

// 3. Byte-invariance for configs that never request the
// expression collider.
{
  const repDefault = report({});
  check('default config requests exactly the pinned base set',
    eq(repDefault.requestedFeatures, ['particles']),
    `requested=${JSON.stringify(repDefault.requestedFeatures)}`);
  check('default config still claims the WebGPU route',
    repDefault.canRunRequestedConfig === true);
  const repMesh = report({ gpgpuMeshSdfEnabled: true });
  check('mesh SDF alone declares mesh-sdf-collider and not the expression',
    repMesh.requestedFeatures.includes('mesh-sdf-collider')
    && !repMesh.requestedFeatures.includes('sdf-expr-collider'));
  const repBoth = report({ ...EXPR, gpgpuMeshSdfEnabled: true });
  check('mesh + expression declares both colliders',
    repBoth.requestedFeatures.includes('mesh-sdf-collider')
    && repBoth.requestedFeatures.includes('sdf-expr-collider'));
  check('the fill key alone declares nothing',
    !report({ gpgpuSdfExprFillEnabled: true }).requestedFeatures.includes('sdf-expr-collider'));
}

// 4. The supported list is untouched: the gap is declared, not
// papered over by claiming WGSL support that does not exist.
{
  check('sdf-expr-collider is NOT in the supported list',
    !WEBGPU_COMPUTE_SUPPORTED_FEATURES.includes('sdf-expr-collider'));
  check('the supported list still has its base length (37; #479 moved liquid-solver in, determination D-8)',
    WEBGPU_COMPUTE_SUPPORTED_FEATURES.length === 37,
    `length=${WEBGPU_COMPUTE_SUPPORTED_FEATURES.length}`);
}

// 5. Source wiring.
{
  const src = readFileSync(join(ROOT, 'lib/webgpuComputeFoundation.ts'), 'utf8');
  check('foundation imports the shared requested predicate',
    src.includes("import { isSdfExpressionRequested } from './sdfExpressionCollider';"));
  check('foundation declares the feature from the predicate',
    src.includes("if (isSdfExpressionRequested(config)) features.push('sdf-expr-collider');"));
  check('the declaration line appears exactly once',
    src.split("features.push('sdf-expr-collider')").length - 1 === 1);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

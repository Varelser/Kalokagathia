// REVIEW2B-S3-9 dedicated test: the analytic caustic in
// kaloPtTrace (lib/gpgpuPbrRender.ts, PBR_RENDER_COMPUTE_WGSL).
// Structural pins on the real WGSL string, in the same style as
// layer1-pbr-render.test.mjs:
//  - the caustic term is gated to mesh mode (u.mode < 0.5): the
//    term is computed from the mesh sphere's uniforms, so in
//    cloud mode it stood for geometry the path never hit;
//  - caust is reset right after the ground term consumes it, so
//    a second ground hit on the same path cannot add the same
//    caustic again;
//  - everything else about the caustic (formula, ground term,
//    primary-hit condition, B9 physical path) is byte-pinned
//    unchanged.
// Run: node scripts/review2b-s3-9-caustic-guard.test.mjs

import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.r2b-s3-9-bundle-${process.pid}.mjs`);
let failures = 0;
function check(label, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failures += 1;
}

await build({
  stdin: {
    contents: `export { PBR_RENDER_COMPUTE_WGSL } from './lib/gpgpuPbrRender.ts';`,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: BUNDLE,
  logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}
const WGSL = M.PBR_RENDER_COMPUTE_WGSL;

// The analytic-caustic condition line (the first `if (` after the
// "Analytic caustic" comment in kaloPtTrace).
const causticAnchor = WGSL.indexOf('Analytic caustic');
const condStart = WGSL.indexOf('if (', causticAnchor);
const condEnd = WGSL.indexOf(') {', condStart);
const condition = WGSL.slice(condStart, condEnd + 1);

// The ground term line that consumes caust, and what follows it.
const glightIdx = WGSL.indexOf('var glight = u.lights[0].col');
const afterGlight = WGSL.slice(glightIdx, glightIdx + 1200);
const resetIdx = afterGlight.indexOf('caust = 0.0;');
const gdirIdx = afterGlight.indexOf('var gdir');

const count = (needle) => WGSL.split(needle).length - 1;

// ---- the two fixes -------------------------------------------------------------
check('analytic caustic is gated to mesh mode (u.mode < 0.5 in the condition)',
  condition.includes('u.mode < 0.5'), condition);
check('caust is reset right after the ground term consumes it (before var gdir)',
  resetIdx > 0 && (gdirIdx < 0 || resetIdx < gdirIdx));

// ---- invariance pins (must hold before and after the fix) -----------------------
check('caustic assignment formula unchanged, exactly once',
  count('caust = ring * 1.6 * vis;') === 1);
check('ring formula unchanged',
  WGSL.includes('exp(-pow((rr - u.meshRadius * 0.55) / (u.meshRadius * 0.30), 2.0))'));
check('exit point formula unchanged',
  WGSL.includes('hitP + refr * (u.meshRadius * 1.15)'));
check('ground term form unchanged, exactly once',
  count('(0.10 + 0.90 * vis + caust)') === 1);
check('ground light line byte-identical',
  WGSL.includes('var glight = u.lights[0].col * specTintV * (ndl * att * (0.10 + 0.90 * vis + caust));'));
check('primary-hit condition parts retained (trans > 0.01 && b == 0 && front)',
  condition.includes('trans > 0.01 && b == 0 && front'), condition);
check("caustic-mode condition retained (u.causticMode == 0u, 'approx' only)",
  condition.includes('u.causticMode == 0u'), condition);
check('caust declaration retained (var caust = 0.0;)',
  WGSL.includes('var caust = 0.0;'));
check('B9 physical caustic path untouched (separate local `caustic`)',
  WGSL.includes('let caustic = (gv / 4096.0) / max(u.photonTotal, 1.0) * u.causticScale * trans;'));
check('refraction direction unchanged',
  WGSL.includes('refract(rd, n, 1.0 / iorL)'));
check('exit-sphere retest unchanged',
  WGSL.includes('kaloPtSphHit(exitP, ld, u.meshCenter, u.meshRadius)'));
check('ground-plane projection unchanged',
  WGSL.includes('tg2 = -(exitP.y) / ld.y;'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

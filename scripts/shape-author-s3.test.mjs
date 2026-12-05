// Dedicated tests for SHAPE-AUTHOR stage 3: the surface
// evaluation (fold, single-step materialisation, empty)
// with an injected run-op.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(join(root, 'package.json'));
const esbuild = req('esbuild');
// The surface module imports the CSG worker entry (lib/csg),
// which pulls browser-side machinery; it is stubbed in the
// surface build below (the seam under test takes an injected
// run-op anyway).

// Build the surface module with './csg' replaced by a stub.
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
const dir = mkdtempSync(join(tmpdir(), 'shape-surface-'));
writeFileSync(join(dir, 'csg-stub.mjs'), 'export async function runCsgOperation() { throw new Error("stub"); }');
const surfOut = await esbuild.build({
  entryPoints: [join(root, 'lib/gpgpuShapeAuthorSurface.ts')],
  bundle: true, format: 'esm', write: false, logLevel: 'silent',
  plugins: [{
    name: 'csg-stub',
    setup(b) {
      b.onResolve({ filter: /^\.\/csg$/ }, () => ({ path: join(dir, 'csg-stub.mjs') }));
    },
  }],
});
const S = await import('data:text/javascript;base64,' + Buffer.from(surfOut.outputFiles[0].text).toString('base64'));

let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failures++;
};

const prim = { type: 'primitive', kind: 'sphere', size: 2, offset: [0, 0, 0] };
const fakeRun = async (a, b, op) => ({
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  indices: new Uint32Array([0, 1, 2]),
  volume: 1.5,
  triangles: 1,
});

// Empty def surfaces nothing.
check('empty def -> null', (await S.evaluateShapeAuthoringForSurfaceWith({ steps: [] }, fakeRun)) === null);

// Single step: materialised by a self-union.
{
  let seenOp = null;
  const run = async (a, b, op) => { seenOp = op; return fakeRun(a, b, op); };
  const out = await S.evaluateShapeAuthoringForSurfaceWith({ steps: [{ op: 'union', operand: prim }] }, run);
  check('single step materialises via self-union', !!out && seenOp === 'union' && out.operationsRun === 1 && out.volume === 1.5);
}

// Two steps: folds once through the runner.
{
  let calls = 0;
  const run = async (a, b, op) => { calls++; return fakeRun(a, b, op); };
  const out = await S.evaluateShapeAuthoringForSurfaceWith(
    { steps: [{ op: 'union', operand: prim }, { op: 'difference', operand: prim }] }, run);
  check('two steps fold once', !!out && calls === 1 && out.operationsRun === 1 && out.triangles === 1);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

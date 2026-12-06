// Dedicated tests for SHAPE-STACK-WIRE: the 'stack' emission
// source kind, the stack cloud builder, and the shape-author
// window bridge's second writable key.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(join(root, 'package.json'));
const esbuild = req('esbuild');

const out = await esbuild.build({
  entryPoints: [join(root, 'lib/gpgpuEmissionSource.ts'), join(root, 'lib/shapeAuthorWindow.ts')],
  bundle: true, format: 'esm', write: false, logLevel: 'silent', outdir: 'out',
});
const files = new Map(out.outputFiles.map((f) => [f.path, f.text]));
const emitSrc = await import(`data:text/javascript;base64,${Buffer.from([...files.values()][0]).toString('base64')}`);
const bridge = await import(`data:text/javascript;base64,${Buffer.from([...files.values()][1]).toString('base64')}`);

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}`); }
}

const { resolveEmissionSourceKind, emissionCloudActive, buildStackEmissionCloud } = emitSrc;

// --- kind resolution: 'stack' joins, legacy kinds unchanged ---
check('kind stack resolves to stack', resolveEmissionSourceKind({ gpgpuEmitSource: 'stack' }) === 'stack');
check('kind shape unchanged', resolveEmissionSourceKind({ gpgpuEmitSource: 'shape' }) === 'shape');
check('kind morph unchanged', resolveEmissionSourceKind({ gpgpuEmitSource: 'morph' }) === 'morph');
check('kind bitmap unchanged', resolveEmissionSourceKind({ gpgpuEmitSource: 'bitmap' }) === 'bitmap');
check('kind path unchanged', resolveEmissionSourceKind({ gpgpuEmitSource: 'path' }) === 'path');
check('kind unknown falls back to shape', resolveEmissionSourceKind({ gpgpuEmitSource: 'bogus' }) === 'shape');
check('kind undefined falls back to shape', resolveEmissionSourceKind({}) === 'shape');
check('cloud active for stack', emissionCloudActive({ gpgpuEmitSource: 'stack' }) === true);
check('cloud inactive for shape', emissionCloudActive({ gpgpuEmitSource: 'shape' }) === false);
check('cloud inactive for path', emissionCloudActive({ gpgpuEmitSource: 'path' }) === false);
check('cloud active for morph/bitmap (legacy)', emissionCloudActive({ gpgpuEmitSource: 'morph' }) === true && emissionCloudActive({ gpgpuEmitSource: 'bitmap' }) === true);

// --- cloud builder ---
const base = {
  gpgpuSeed: 7,
  gpgpuShapeGraphAssets: '',
  gpgpuCurveAssets: '',
  gpgpuMorphScale: 1,
  gpgpuBounceRadius: 1,
};
const empty = buildStackEmissionCloud({ ...base, gpgpuShapeStack: '' }, 64);
check('empty key -> null cloud', empty.cloud === null);
check('empty key -> reason names the empty key', typeof empty.reason === 'string' && empty.reason.includes('empty'));

const garbage = buildStackEmissionCloud({ ...base, gpgpuShapeStack: 'not json' }, 64);
check('garbage -> null cloud', garbage.cloud === null);
check('garbage -> parse reason', typeof garbage.reason === 'string' && garbage.reason.includes('parsed'));

const sphereSpec = JSON.stringify({
  source: { kind: 'emit', shape: 'sphere', radius: 0.5 },
  deform: [],
  distribution: [],
  distributionRadius: 0,
});
const built = buildStackEmissionCloud({ ...base, gpgpuShapeStack: sphereSpec }, 128);
check('emit sphere -> cloud built', built.cloud instanceof Float32Array && built.cloud.length === 128 * 4);
let allFinite = true;
let maxR = 0;
for (let i = 0; i < 128; i++) {
  const x = built.cloud[i * 4]; const y = built.cloud[i * 4 + 1]; const z = built.cloud[i * 4 + 2]; const a = built.cloud[i * 4 + 3];
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || a !== 1) allFinite = false;
  maxR = Math.max(maxR, Math.sqrt(x * x + y * y + z * z));
}
check('cloud values finite, alpha lane 1', allFinite);
check('sphere points within authored radius', maxR <= 0.5 + 1e-6 && maxR > 0.1);

const built2 = buildStackEmissionCloud({ ...base, gpgpuShapeStack: sphereSpec }, 128);
let identical = built.cloud.length === built2.cloud.length;
for (let i = 0; i < built.cloud.length; i++) if (built.cloud[i] !== built2.cloud[i]) identical = false;
check('same description + seed -> identical cloud', identical);

const twistedSpec = JSON.stringify({
  source: { kind: 'emit', shape: 'sphere', radius: 0.5 },
  deform: [{ op: 'twist', axis: 'y', dir: 'x', amount: 2.5, center: [0, 0, 0], frequency: 1, evolution: 0, range: 1, ffdDivisions: 1, ffdMin: [-1, -1, -1], ffdMax: [1, 1, 1], ffdPoints: [] }],
  distribution: [],
  distributionRadius: 0,
});
const twisted = buildStackEmissionCloud({ ...base, gpgpuShapeStack: twistedSpec }, 128);
let differs = false;
for (let i = 0; i < built.cloud.length; i++) if (built.cloud[i] !== twisted.cloud[i]) differs = true;
check('deform column changes the cloud', twisted.cloud !== null && differs);

const textSpec = JSON.stringify({
  source: { kind: 'text', text: 'A' },
  deform: [],
  distribution: [],
  distributionRadius: 0,
});
const textBuilt = buildStackEmissionCloud({ ...base, gpgpuShapeStack: textSpec }, 64);
check('text source without session font -> null cloud', textBuilt.cloud === null);
check('text source without font -> resolve reason', typeof textBuilt.reason === 'string' && textBuilt.reason.includes('resolved'));

// --- window bridge: the stack key is writable under the same discipline ---
const slice = bridge.buildShapeAuthorWindowSlice({ gpgpuShapeAuthoring: 'A', gpgpuShapeStack: 'B' });
check('bridge slice carries both keys', slice.gpgpuShapeAuthoring === 'A' && slice.gpgpuShapeStack === 'B');
check('bridge accepts a parseable stack patch', bridge.pickShapeAuthorWindowPatch({ gpgpuShapeStack: sphereSpec }).gpgpuShapeStack === sphereSpec);
check('bridge accepts clearing the stack', bridge.pickShapeAuthorWindowPatch({ gpgpuShapeStack: '' }).gpgpuShapeStack === '');
check('bridge refuses an unparseable stack patch', bridge.pickShapeAuthorWindowPatch({ gpgpuShapeStack: 'not json' }).gpgpuShapeStack === undefined);
check('bridge refuses a non-string stack patch', bridge.pickShapeAuthorWindowPatch({ gpgpuShapeStack: 42 }).gpgpuShapeStack === undefined);

console.log(`\nshape-stack-wire: PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);

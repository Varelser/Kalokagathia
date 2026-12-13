// med16-interp-mesh.test.mjs — MED-16 dedicated tests (S8-#10 + #11).
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileSync, unlinkSync } from 'node:fs';

const root = process.cwd();
const req = createRequire(join(root, 'package.json'));
const esbuild = req('esbuild');
void build;
const entry = join(root, 'scripts', '.med16-entry.ts');
writeFileSync(entry, [
  `export { interpolateConfig } from ${JSON.stringify(join(root, 'lib/appStateInterpolation.ts'))};`,
  `export { extractGridPositions } from ${JSON.stringify(join(root, 'lib/meshExport.ts'))};`,
].join('\n'));
const out = join(root, 'scripts', '.med16-bundle.mjs');
await esbuild.build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const { interpolateConfig, extractGridPositions } = await import(pathToFileURL(out).href);
unlinkSync(entry);
unlinkSync(out);

let failures = 0;
const check = (name, cond) => {
  if (cond) console.log(`ok - ${name}`);
  else { failures += 1; console.log(`FAIL - ${name}`); }
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// --- S8-#10: interpolation endpoints with mismatched array lengths
const from = { arr: [0, 2, 4], n: 10, s: 'a' };
const to = { arr: [10], n: 20, s: 'b' };
check('progress 0 is exactly from (no to-only leakage, no phantom tail)',
  eq(interpolateConfig(from, to, 0), from));
check('progress 1 is exactly to (from tail does not survive)',
  eq(interpolateConfig(from, to, 1), to));
const q1 = interpolateConfig(from, to, 0.25);
check('progress 0.25 keeps the from length with the shared prefix lerped',
  eq(q1.arr, [2.5, 2, 4]) && q1.n === 12.5 && q1.s === 'a');
const q3 = interpolateConfig(from, to, 0.75);
check('progress 0.75 takes the to length with the shared prefix lerped',
  eq(q3.arr, [7.5]) && q3.n === 17.5 && q3.s === 'b');
const grown = interpolateConfig({ arr: [1] }, { arr: [3, 5, 7] }, 0.75);
check('growing arrays: progress 0.75 has the to length, tail verbatim from to',
  eq(grown.arr, [2.5, 5, 7]));
const grownEarly = interpolateConfig({ arr: [1] }, { arr: [3, 5, 7] }, 0.25);
check('growing arrays: progress 0.25 has the from length only',
  eq(grownEarly.arr, [1.5]));
const sameLen = interpolateConfig({ arr: [0, 10] }, { arr: [10, 30] }, 0.5);
check('equal lengths interpolate element-wise as before', eq(sameLen.arr, [5, 20]));
const nested = interpolateConfig({ o: { arr: [0, 4] } }, { o: { arr: [8] } }, 1);
check('nested arrays also end exactly at to', eq(nested, { o: { arr: [8] } }));

// --- S8-#11: extractGridPositions with NaN / inconsistent texSize
const data = new Float32Array(64); // 16 texels -> inferred size 4
for (let i = 0; i < 64; i++) data[i] = i;
const nanCase = extractGridPositions(data, Number.NaN);
check('NaN texSize infers the square grid instead of NaN dimensions',
  nanCase !== null && nanCase.width === 4 && nanCase.height === 4 && nanCase.positions.length === 48);
check('inferred grid packs xyz from the RGBA texels',
  nanCase !== null && nanCase.positions[0] === 0 && nanCase.positions[1] === 1 && nanCase.positions[2] === 2
  && nanCase.positions[3] === 4 && nanCase.positions[47] === 62);
const zeroCase = extractGridPositions(data, 0);
check('texSize 0 still infers', zeroCase !== null && zeroCase.width === 4);
const infCase = extractGridPositions(data, Number.POSITIVE_INFINITY);
check('infinite texSize infers', infCase !== null && infCase.width === 4);
const explicit = extractGridPositions(data, 2);
check('a consistent texSize is used as given',
  explicit !== null && explicit.width === 2 && explicit.positions.length === 12);
const tooBig = extractGridPositions(data, 5);
check('an oversized texSize falls back to inference', tooBig !== null && tooBig.width === 4);
const nonSquare = extractGridPositions(new Float32Array(60), Number.NaN);
check('non-square data with NaN texSize returns null', nonSquare === null);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

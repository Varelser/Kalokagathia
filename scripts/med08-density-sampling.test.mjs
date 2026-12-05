// med08-density-sampling.test.mjs — MED-08 (review S1 B-2)
// dedicated test: below 256 particles no texel is sampled
// twice, the value stays on the 256-sample scale, and a
// small radius has no dead zone.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const outDir = mkdtempSync(join(tmpdir(), 'med08-'));
const entry = join(outDir, 'density.mjs');
writeFileSync(join(outDir, 'entry.ts'), `export { densityNormalised, buildDensityFragment, DENSITY_SAMPLES } from ${JSON.stringify(join(root, 'lib/gpgpuDensity.ts'))};`);
await build({ entryPoints: [join(outDir, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: entry, logLevel: 'silent' });
const D = await import(pathToFileURL(entry).href);

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures += 1; console.log(`FAIL  ${name} ${detail}`); }
}
const near = (a, b) => Math.abs(a - b) < 1e-6;

function cloud(texSize, placements) {
  const pos = new Float32Array(texSize * texSize * 4);
  for (let i = 0; i < texSize * texSize; i++) { pos[i * 4] = 100; pos[i * 4 + 1] = 0; pos[i * 4 + 2] = 0; }
  for (const [idx, x, y, z] of placements) { pos[idx * 4] = x; pos[idx * 4 + 1] = y; pos[idx * 4 + 2] = z; }
  return pos;
}

// 1) The phase22 hand-computed scene (count 16) is preserved
//    by the scale correction: den(i=0) stays 0.9.
{
  const pos = cloud(4, [[0, 0, 0, 0], [3, 1, 0, 0], [15, 0.5, 0, 0]]);
  check('count 16 keeps the established value 0.9', near(D.densityNormalised(pos, 4, 0, 2, 30), 0.9),
    String(D.densityNormalised(pos, 4, 0, 2, 30)));
}

// 2) count 100: the old stride (0.4) repeated texels unevenly
//    (x3 for j=50, x2 for j=55 -> 0.1375). Even-handed
//    sampling gives (0.75 + 0.9375) * 2.56 / 30 = 0.144.
{
  const pos = cloud(10, [[0, 0, 0, 0], [50, 1, 0, 0], [55, 0.5, 0, 0]]);
  const v = D.densityNormalised(pos, 10, 0, 2, 30);
  check('count 100 samples each texel once (0.144, not the uneven 0.1375)', near(v, 0.144), String(v));
}

// 3) A small radius has no dead zone: dist 0.01 inside
//    radius 0.02 contributes (the old absolute cutoff
//    0.001 > r2 = 0.0001 forced zero).
{
  const pos = cloud(4, [[0, 0, 0, 0], [3, 0.01, 0, 0]]);
  const v = D.densityNormalised(pos, 4, 0, 0.02, 30);
  check('radius 0.02 sees a neighbour at 0.01 (0.4, not 0)', near(v, 0.4), String(v));
}

// 4) count >= 256 is unchanged: samples 256, stride 1, scale 1.
{
  const pos = cloud(16, [[0, 0, 0, 0], [100, 1, 0, 0]]);
  const v = D.densityNormalised(pos, 16, 0, 2, 30);
  check('count 256 keeps the plain sum (0.025)', near(v, 0.025), String(v));
}

// 5) The GLSL twin carries the same corrections, and the
//    phase22-pinned clamp line is byte-identical.
{
  const frag = D.buildDensityFragment();
  check('the fragment stops at uSamples', frag.includes('if (float(k) >= uSamples) break;'));
  check('the fragment applies uSampleScale', frag.includes('density *= uSampleScale;'));
  check('the fragment uses the relative cutoff', frag.includes('r2 > h2 * 0.001'));
  check('the fragment keeps the 256 loop bound', frag.includes('k < 256'));
  check('the pinned clamp line is unchanged', frag.includes('clamp(density / max(uRestDensity, 0.0001), 0.0, 1.0)'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

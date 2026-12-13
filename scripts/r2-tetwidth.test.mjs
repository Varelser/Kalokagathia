// FIX-R2-S2-TETWIDTH dedicated test: the adjacency width helper
// enforces the cap, and the supply builder refuses to stand
// when the width would exceed it.
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeFileSync, readFileSync } from 'node:fs';

const ROOT = process.cwd();
const esbuild = createRequire(join(ROOT, 'package.json'))('esbuild');
let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  if (!cond) failures++;
};

const entry = join(tmpdir(), 'r2-tetwidth-entry.ts');
writeFileSync(entry, `export { buildVellumTetGpuSupply, vellumTetAdjTexWidth, VELLUM_TET_ADJ_TEX_MAX_WIDTH } from ${JSON.stringify(join(ROOT, 'lib/vellumTetGpuSupply.ts'))};\n`);
const outfile = join(tmpdir(), 'r2-tetwidth-bundle.mjs');
await esbuild.build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
const M = await import(outfile);

check('cap is 16384', M.VELLUM_TET_ADJ_TEX_MAX_WIDTH === 16384);
check('1024 x 16 = 16384 stands', M.vellumTetAdjTexWidth(1024, 16) === 16384);
check('1024 x 17 exceeds -> null', M.vellumTetAdjTexWidth(1024, 17) === null);
check('512 x 32 = 16384 stands', M.vellumTetAdjTexWidth(512, 32) === 16384);
check('small sizes pass through', M.vellumTetAdjTexWidth(64, 12) === 768);
check('zero degree -> 0', M.vellumTetAdjTexWidth(64, 0) === 0);

// A normal live config still builds a supply, and its width
// agrees with the helper.
const config = {
  gpgpuVellumEnabled: true, gpgpuVellumSolverMode: 'xpbd', gpgpuVellumTetEnabled: true,
  gpgpuBounceRadius: 10, gpgpuSeed: 1, gpgpuAgeMax: 2,
};
const supply = M.buildVellumTetGpuSupply(config, 64);
check('normal supply builds', !!supply);
check('supply width matches the helper', supply && supply.adjTexWidth === M.vellumTetAdjTexWidth(64, supply.maxDegree));
check('supply width within the cap', supply && supply.adjTexWidth <= M.VELLUM_TET_ADJ_TEX_MAX_WIDTH);
check('adjData length matches the width', supply && supply.adjData.length === supply.adjTexWidth * supply.adjTexHeight * 4);

// A dead config still returns null (the pre-existing shape).
check('not-live config returns null', M.buildVellumTetGpuSupply({ ...config, gpgpuVellumTetEnabled: false }, 64) === null);

const src = readFileSync(join(ROOT, 'lib/vellumTetGpuSupply.ts'), 'utf8');
check('builder refuses before allocating adjData', src.indexOf('if (adjTexWidth === null) return null;') > -1
  && src.indexOf('if (adjTexWidth === null) return null;') < src.indexOf('new Float32Array(adjTexWidth * adjTexHeight * 4)'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

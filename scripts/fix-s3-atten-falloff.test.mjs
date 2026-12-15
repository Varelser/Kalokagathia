// FIX-S3-ATTEN — the PBR falloff matches the canonical
// product-light law (lib/gpgpuLight.ts lightFalloff) in all
// three implementations (TS, GLSL chunk, WGSL chunk).
import { build } from 'esbuild';
import { writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', `.at-entry-${process.pid}.ts`);
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'at-')), 'bundle.mjs');
writeFileSync(ENTRY, `
export { pbrLightFalloff, PBR_MATERIAL_GLSL, PBR_MATERIAL_WGSL } from ${JSON.stringify(join(ROOT, 'lib/gpgpuPbrMaterial.ts'))};
export { lightFalloff } from ${JSON.stringify(join(ROOT, 'lib/gpgpuLight.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };

{
  // TS twin == canonical law on a sweep (exact equality:
  // both compute in float64 with the same expression).
  let allEqual = true;
  for (const radius of [0, -1, 0.5, 3, 100]) {
    for (const dist of [0, 0.25, 1, 1.5, 2.9, 3, 3.1, 50, 100, 101]) {
      if (M.pbrLightFalloff(dist, radius) !== M.lightFalloff(dist, radius)) allEqual = false;
    }
  }
  ok(allEqual, 'the TS falloff equals the canonical law on the sweep');
  ok(M.pbrLightFalloff(0, 0) === 0 && M.pbrLightFalloff(5, -2) === 0, 'radius <= 0 gives 0, not unbounded light');

  // The shader chunks carry the same law and none of the old.
  for (const [label, chunk] of [['GLSL', M.PBR_MATERIAL_GLSL], ['WGSL', M.PBR_MATERIAL_WGSL]]) {
    ok(chunk.includes('(dist / radius) * (dist / radius)'), `${label} uses the squared-ratio law`);
    ok(!chunk.includes('1.0 - dist / radius') && !chunk.includes('1 - dist / radius'), `${label} no longer carries the linear law`);
    ok(!/radius <= 0\.0\) (return|\{ return) 1\.0/.test(chunk), `${label} no longer returns 1 for radius <= 0`);
  }
}

console.log(`fix-s3-atten-falloff: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');

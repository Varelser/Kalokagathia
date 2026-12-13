// med30-despill-clamp.test.mjs — MED-30 dedicated tests (S8 #12).
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileSync, unlinkSync } from 'node:fs';

const root = process.cwd();
const req = createRequire(join(root, 'package.json'));
const esbuild = req('esbuild');
const entry = join(root, 'scripts', '.med30-entry.ts');
writeFileSync(entry, `export { despillChromaColor, applyChromaKeyImage, CHROMA_KEY_FRAGMENT } from ${JSON.stringify(join(root, 'lib/chromaKeyMath.ts'))};`);
const out = join(root, 'scripts', '.med30-bundle.mjs');
await esbuild.build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(pathToFileURL(out).href);
unlinkSync(entry);
unlinkSync(out);

let failures = 0;
const check = (name, cond) => {
  if (cond) console.log(`ok - ${name}`);
  else { failures += 1; console.log(`FAIL - ${name}`); }
};
const LUMA = [0.2126, 0.7152, 0.0722];
const lum = (c) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];

// the pre-fix witness: default green key, mid green pixel
{
  const outC = M.despillChromaColor([0, 0.6, 0], [0, 1, 0], 1, 1);
  check('the overshoot witness now lands on the boundary [1, 0.2, 1]',
    Math.abs(outC[0] - 1) < 1e-9 && Math.abs(outC[1] - 0.2) < 1e-4 && Math.abs(outC[2] - 1) < 1e-9);
}

// grid: no output ever leaves [0, 1], across key colours
{
  let allIn = true;
  for (const key of [[0, 1, 0], [1, 0.5, 0], [0, 0.4, 1], [1, 0, 1], [1, 1, 1]]) {
    for (let r = 0; r <= 1.0001; r += 0.1) for (let g = 0; g <= 1.0001; g += 0.1) for (let b = 0; b <= 1.0001; b += 0.1) {
      const outC = M.despillChromaColor([r, g, b], key, 1, 1);
      if (outC.some((v) => !(v >= 0 && v <= 1))) allIn = false;
    }
  }
  check('a 5-key x 1331-colour grid never leaves [0, 1]', allIn);
}

// in-range results are untouched by the clamp: luminance still exact
{
  const color = [0.02, 0.956, 0.08];
  const outC = M.despillChromaColor(color, [0, 1, 0], 0.5, 0.9);
  check('an in-range despill still preserves luminance exactly',
    Math.abs(lum(outC) - lum(color)) < 1e-9);
  check('spill 0 / weight 0 still return the colour unchanged',
    JSON.stringify(M.despillChromaColor([0.3, 0.7, 0.2], [0, 1, 0], 0, 1)) === JSON.stringify([0.3, 0.7, 0.2]));
}

// the full-image twin inherits the clamp
{
  const img = new Float32Array([0, 0.6, 0, 0.9, 0.9, 0.9]);
  const outImg = M.applyChromaKeyImage(img, 2, 1, { keyColor: [0, 1, 0], similarity: 0.08, smoothness: 0.04, spill: 1 });
  let rgbIn = true;
  for (let i = 0; i < outImg.length; i++) if (i % 4 !== 3 && !(outImg[i] >= 0 && outImg[i] <= 1)) rgbIn = false;
  check('applyChromaKeyImage RGB stays in [0, 1]', rgbIn);
}

// the GLSL twin carries the same clamp
check('the fragment shader clamps before writing', M.CHROMA_KEY_FRAGMENT.includes('color = clamp(color, 0.0, 1.0);'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

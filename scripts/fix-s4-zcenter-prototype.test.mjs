// FIX-S4-ZCENTER — attractorZCenter must not read
// Object.prototype members through the plain-literal
// table.
//
// The verified finding: ATTRACTOR_Z_CENTER is a plain
// object literal, so attractorZCenter('toString')
// returned the inherited function (?? 0 does not catch a
// non-nullish value) and az + function stringified into
// the sampling point's third element.
//
// Pinned here: known types keep their centres; unknown
// and prototype-member names return the number 0; the
// sampling tuple stays all-numeric for hostile names.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-s4-zcenter-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `export { attractorZCenter, attractorSamplePoint } from './lib/attractorSpace.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { attractorZCenter, attractorSamplePoint } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

check('known centres are unchanged',
  attractorZCenter('lorenz') === 23 && attractorZCenter('chen') === 23
    && attractorZCenter('lu') === 23 && attractorZCenter('rossler') === 1.5);
check('an unlisted type centres on 0', attractorZCenter('thomas') === 0 && attractorZCenter('') === 0);
for (const hostile of ['toString', 'constructor', 'hasOwnProperty', 'valueOf', '__proto__', 'isPrototypeOf', 'toLocaleString']) {
  const v = attractorZCenter(hostile);
  check(`prototype member '${hostile}' returns the number 0`, typeof v === 'number' && v === 0, `got ${typeof v}`);
}
const spread = attractorSamplePoint('spread', 'toString', 10, 20, 30, 2);
check('spread sampling stays all-numeric for a hostile type',
  spread.every((n) => typeof n === 'number') && spread[2] === 15,
  JSON.stringify(spread));
const frame = attractorSamplePoint('frame', 'constructor', 10, 20, 30, 2);
check('frame sampling stays all-numeric for a hostile type',
  frame.every((n) => typeof n === 'number') && frame[1] === 15 && frame[2] === 10,
  JSON.stringify(frame));
const lorenz = attractorSamplePoint('spread', 'lorenz', 0, 0, 0, 1);
check('a real centre still applies', lorenz[2] === 23, JSON.stringify(lorenz));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

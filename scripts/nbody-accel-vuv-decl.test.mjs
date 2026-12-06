#!/usr/bin/env node
// nbody-accel-vuv-decl.test.mjs — FIX-GS19-VUV (column 64
// defect fix): the N-Body physics mode's acceleration
// fragment (buildNBodyAccelFragment) used vUv in its body
// (the write-side selection and the poolUv computation)
// without declaring `varying vec2 vUv;`, so the fragment
// failed to compile on the real GPU ('vUv' : undeclared
// identifier), the acceleration draw never stood, and the
// carrier stayed 0 for every step — measured in column 64
// (GS19_STAGE3_FRAME_RECORD §3): the variant's effective
// form was drag + drift only.
//
// Pins:
//  (V1–V3, discrimination) the built acceleration fragment
//      declares vUv exactly once, and the declaration is
//      the fragment's first vUv occurrence (i.e. it stands
//      before every use). These three FAIL on the pre-fix
//      tree and PASS after the one-line fix.
//  (V4, guard) the pass's vertex shader declares and
//      writes vUv (the pairing the fragment declaration
//      completes).
//  (V5, guard) the fragment is otherwise intact (all-pairs
//      loop bound, half-write discard) — the fix adds the
//      declaration and nothing else.
//
// Run on the Mac mini check lane:
//   node scripts/nbody-accel-vuv-decl.test.mjs
// Exit code: 0 = all pass, 1 = any failure.

import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.nvuv-bundle-${process.pid}.mjs`);

let failures = 0;
let total = 0;
function check(name, ok, detail = '') {
  total += 1;
  if (ok) {
    console.log(`  PASS ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

await build({
  stdin: {
    contents: `
      export { buildNBodyAccelFragment } from './components/gpgpuShaderSimulationNBodyPhysics.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: BUNDLE,
  logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const acc = lib.buildNBodyAccelFragment();
const declRe = /varying\s+vec2\s+vUv\s*;/g;
const decls = [...acc.matchAll(declRe)];

check('V1 acceleration fragment declares vUv', decls.length >= 1,
  'no `varying vec2 vUv;` in the built fragment');
check('V2 vUv is declared exactly once', decls.length === 1,
  `declarations found: ${decls.length}`);
if (decls.length >= 1) {
  const declAt = decls[0].index + decls[0][0].indexOf('vUv');
  check('V3 the declaration is the first vUv occurrence (before every use)',
    acc.indexOf('vUv') === declAt,
    `first vUv at ${acc.indexOf('vUv')}, declaration vUv at ${declAt}`);
} else {
  check('V3 the declaration is the first vUv occurrence (before every use)', false,
    'no declaration to locate');
}

const passSrc = readFileSync(join(ROOT, 'components', 'gpgpuNBodyPhysicsPass.ts'), 'utf8');
check('V4 vertex shader declares and writes vUv (pairing)',
  /varying\s+vec2\s+vUv\s*;/.test(passSrc) && passSrc.includes('vUv = uv;'));

check('V5 fragment otherwise intact (all-pairs loop + half-write discard)',
  acc.includes('for (int j = 0; j < 16384; j++)')
  && acc.includes('if (float(j) >= total) break;')
  && acc.includes('uNBodyAccelWriteSide')
  && acc.includes('discard;'));

console.log(`  ${total - failures}/${total} checks passed`);
process.exit(failures === 0 ? 0 : 1);

// CAND34-FORMAL-A — old-reader cross-check. Run this script
// from the scripts/ directory of a tree that does NOT have
// the codecVersion 2 changes (the pre-change product form):
// it bundles THAT tree's parser and feeds it the manifests
// written by the new writer (produced by
// cand34-formal-a.test.mjs in the working tree).
//   O1. The version 2 manifest is REFUSED BY NAME
//       (kind 'error', unknown codecVersion) — never
//       silently accepted or misread.
//   O2. The version 1 manifest is accepted as before.
// Run: node scripts/cand34-formal-oldreader.mjs [v2Manifest] [v1Manifest]
import { build } from 'esbuild';
import { unlinkSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const V2 = process.argv[2] ?? '/tmp/cand34-formal-manifest-v2.json';
const V1 = process.argv[3] ?? '/tmp/cand34-formal-manifest-v1.json';
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const BUNDLE = join(ROOT, 'scripts', `.cand34formalold-bundle-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `export * from './lib/gpgpuStateCacheV21.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const p2 = lib.parseBakeV21Manifest(readFileSync(V2, 'utf8'));
check('O1 old reader refuses codecVersion 2 by name',
  p2.kind === 'error' && p2.error.includes('codecVersion'),
  p2.kind === 'error' ? p2.error : `kind=${p2.kind}`);
const p1 = lib.parseBakeV21Manifest(readFileSync(V1, 'utf8'));
check('O2 old reader accepts codecVersion 1 as before', p1.kind === 'v21', p1.kind);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

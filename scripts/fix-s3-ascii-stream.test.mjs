// FIX-S3-ASCII — ASCII PLY reading must not materialise
// the whole token stream, and the header end must be a
// real end_header line.
//
// The verified findings: (1) the ASCII reader decoded
// the entire body and split it into an array of every
// token (count x properties strings at once); (2)
// plyHeaderEnd matched the substring 'end_header'
// anywhere in the first 64 KiB, so a comment mentioning
// it ended the header early.
//
// Pinned here:
//  (a) a small ASCII file parses with the standard
//      conversions;
//  (b) a comment line containing 'end_header' before
//      the real one no longer truncates the header;
//  (c) a 60,000-splat ASCII file (~3.7M tokens, tens of
//      MB of text) parses whole through the chunked
//      reader, with values intact at the tail;
//  (d) CRLF line endings and irregular spacing parse;
//  (e) a truncated ASCII body is still rejected whole.
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'fix-s3-ascii-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-5) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `export { parseGaussianSplatPly } from './lib/gaussianSplatIngest.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { parseGaussianSplatPly } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const PROPS = [
  'x', 'y', 'z', 'nx', 'ny', 'nz',
  'f_dc_0', 'f_dc_1', 'f_dc_2',
  ...Array.from({ length: 45 }, (_, i) => `f_rest_${i}`),
  'opacity', 'scale_0', 'scale_1', 'scale_2',
  'rot_0', 'rot_1', 'rot_2', 'rot_3',
];
const rowFor = (i) => {
  // Integration-stage rewrite (FIX-S3-ASCII): Array.from form for the
  // oxlint no-new-array rule; value-identical to new Array(n).fill(0).
  const row = Array.from({ length: PROPS.length }, () => 0);
  const put = (name, v) => { row[PROPS.indexOf(name)] = v; };
  put('x', i * 0.5 - 3); put('y', 1.25); put('z', -i * 0.25);
  put('ny', 1);
  put('f_dc_0', 0.2); put('f_dc_1', -0.1); put('f_dc_2', 0.05);
  for (let k = 0; k < 45; k++) put(`f_rest_${k}`, 0.001 * (k + 1));
  put('opacity', 0.5);
  put('scale_0', -1); put('scale_1', -1.2); put('scale_2', -0.8);
  put('rot_0', 1);
  return row;
};
const headerFor = (count, extraLines = []) => [
  'ply', 'format ascii 1.0', ...extraLines, `element vertex ${count}`,
  ...PROPS.map((p) => `property float ${p}`),
  'end_header',
].join('\n');
const SH_C0 = 0.28209479177387814;

/* (a) small ASCII */
{
  const text = `${headerFor(3)}\n${[0, 1, 2].map((i) => rowFor(i).join(' ')).join('\n')}\n`;
  const cols = parseGaussianSplatPly(new TextEncoder().encode(text).buffer);
  check('(a) small ASCII parses with conversions',
    cols !== null && cols.count === 3
      && near(cols.centerData[2 * 4], 2 * 0.5 - 3)
      && near(cols.centerData[2 * 4 + 2], -2 * 0.25)
      && near(cols.colorData[0], 0.2 * SH_C0 + 0.5)
      && cols.hasSh1 === true,
    cols ? `count=${cols.count}` : 'null');
}

/* (b) comment mentioning end_header */
{
  const text = `${headerFor(2, ['comment this file mentions end_header in prose'])}\n${[0, 1].map((i) => rowFor(i).join(' ')).join('\n')}\n`;
  const cols = parseGaussianSplatPly(new TextEncoder().encode(text).buffer);
  check('(b) a comment containing end_header does not end the header',
    cols !== null && cols.count === 2 && near(cols.centerData[4], 1 * 0.5 - 3),
    cols ? `count=${cols.count}` : 'null');
}

/* (c) large ASCII through the chunked reader */
{
  const N = 60000;
  const parts = [`${headerFor(N)}\n`];
  for (let i = 0; i < N; i++) parts.push(`${rowFor(i).join(' ')}\n`);
  const cols = parseGaussianSplatPly(new TextEncoder().encode(parts.join('')).buffer);
  const last = N - 1;
  check('(c) 60k-splat ASCII parses whole, tail values intact',
    cols !== null && cols.count === N
      && near(cols.centerData[last * 4], last * 0.5 - 3, 1e-3)
      && near(cols.centerData[last * 4 + 2], -last * 0.25, 1e-3),
    cols ? `count=${cols.count}` : 'null');
}

/* (d) CRLF + irregular spacing */
{
  const rows = [0, 1].map((i) => rowFor(i).join('   ')).join('\r\n');
  const text = `${headerFor(2).replaceAll('\n', '\r\n')}\r\n${rows}\r\n`;
  const cols = parseGaussianSplatPly(new TextEncoder().encode(text).buffer);
  check('(d) CRLF endings and wide spacing parse',
    cols !== null && cols.count === 2 && near(cols.centerData[4], 1 * 0.5 - 3),
    cols ? `count=${cols.count}` : 'null');
}

/* (e) truncated body rejected */
{
  const text = `${headerFor(3)}\n${rowFor(0).join(' ')}\n`;
  const cols = parseGaussianSplatPly(new TextEncoder().encode(text).buffer);
  check('(e) a truncated ASCII body is rejected whole', cols === null);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

// REVIEW2B-S3-6 (first-review leftover S3/#6) — a
// truncated ASCII PLY whose body ends inside the
// trailing optional-property region (f_rest_* or
// optional properties declared after the required
// set) was accepted: the token reader returned NaN
// for the missing tokens, and the NaN f_rest values
// were dropped to DC-only (sh1 = null) exactly like
// present-but-non-finite values.
//
// The fix (ASCII branch only; the binary path already
// rejects by length): the token reader counts EOF
// separately from the value NaN via a hitEof flag —
// take() still returns NaN at EOF but records the
// absence — and the parse rejects whole (null) when
// EOF was hit, checked right after the pre-vertex
// element skip and right after each vertex row is
// filled. A present-but-non-finite f_rest value
// still drops to DC-only (the SHREAD design decision,
// unchanged); only "token absent = the declared body
// is not there" changed.
//
// On the unmodified tree the 3 defect checks (b)(c)(d)
// FAIL (the truncated files are accepted); the other
// 9 pass there too. (Re-created 2026-12-05 for the
// re-implementation; the original file was lost with
// the isolated tree.)
// Run: node scripts/review2b-s3-6-ascii-truncation.test.mjs   (from the project root)
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.review2b-s3-6-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `export { parseGaussianSplatPly } from './lib/gaussianSplatIngest.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { parseGaussianSplatPly } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const REQUIRED = [
  'x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2',
  'opacity', 'scale_0', 'scale_1', 'scale_2',
  'rot_0', 'rot_1', 'rot_2', 'rot_3',
];
const REST = Array.from({ length: 9 }, (_, i) => `f_rest_${i}`);
const PROPS_DEG1 = [...REQUIRED, ...REST]; // f_rest declared at the tail
const PROPS_NORMALS = [...REQUIRED, 'nx', 'ny', 'nz']; // optional props after the required set

const valueFor = (prop, row) => {
  if (prop === 'x') return row * 0.5;
  if (prop === 'y') return 1.25;
  if (prop === 'z') return -row * 0.25;
  if (prop.startsWith('f_dc')) return 0.1;
  if (prop.startsWith('f_rest')) return 0.01 * (Number(prop.slice(7)) + 1);
  if (prop === 'opacity') return 0.5;
  if (prop.startsWith('scale')) return -1;
  if (prop === 'rot_0') return 1;
  if (prop === 'ny') return 1;
  return 0;
};
const rowTokens = (props, row) => props.map((p) => String(valueFor(p, row)));
const header = (format, props, count) => [
  'ply', `format ${format} 1.0`, `element vertex ${count}`,
  ...props.map((p) => `property float ${p}`),
  'end_header',
].join('\n');
const ascii = (props, rows, declared = rows.length) =>
  new TextEncoder().encode(`${header('ascii', props, declared)}\n${rows.map((r) => r.join(' ')).join('\n')}\n`).buffer;
const parse = (buf) => parseGaussianSplatPly(buf);

const fullRowsDeg1 = [0, 1, 2].map((i) => rowTokens(PROPS_DEG1, i));

/* (a) a complete degree-1 file (required 14 + f_rest_0..8 at the tail) */
{
  const cols = parse(ascii(PROPS_DEG1, fullRowsDeg1));
  check('(a1) complete degree-1 file is accepted with sh1',
    cols !== null && cols.hasSh1 === true, cols ? `hasSh1=${cols.hasSh1}` : 'null');
  check('(a2) the accepted file carries every declared vertex',
    cols !== null && cols.count === 3, cols ? `count=${cols.count}` : 'null');
}

/* (b) last row truncated inside f_rest (5 tokens short) */
{
  const rows = [...fullRowsDeg1.slice(0, 2), fullRowsDeg1[2].slice(0, -5)];
  const cols = parse(ascii(PROPS_DEG1, rows));
  check('(b) truncation inside the trailing f_rest region is rejected whole',
    cols === null, cols ? `accepted (hasSh1=${cols.hasSh1})` : '');
}

/* (c) last row truncated at the head of f_rest (9 tokens short) */
{
  const rows = [...fullRowsDeg1.slice(0, 2), fullRowsDeg1[2].slice(0, -9)];
  const cols = parse(ascii(PROPS_DEG1, rows));
  check('(c) truncation at the head of the f_rest region is rejected whole',
    cols === null, cols ? `accepted (hasSh1=${cols.hasSh1})` : '');
}

/* (d) no f_rest; trailing optional props (nx/ny/nz) truncated mid-region */
{
  const full = [0, 1, 2].map((i) => rowTokens(PROPS_NORMALS, i));
  const rows = [...full.slice(0, 2), full[2].slice(0, -2)];
  const cols = parse(ascii(PROPS_NORMALS, rows));
  check('(d) truncation inside trailing optional properties is rejected whole',
    cols === null, cols ? 'accepted' : '');
}

/* (e) truncation inside the required region (regression pin) */
{
  const rows = [...fullRowsDeg1.slice(0, 2), fullRowsDeg1[2].slice(0, 10)];
  const cols = parse(ascii(PROPS_DEG1, rows));
  check('(e) truncation inside the required region is rejected whole', cols === null);
}

/* (f) a whole declared row is missing (regression pin) */
{
  const cols = parse(ascii(PROPS_DEG1, fullRowsDeg1.slice(0, 2), 3));
  check('(f) a missing row is rejected whole', cols === null);
}

/* (g) complete token count, an f_rest token is the string 'nan' (present, non-finite) */
{
  const rows = fullRowsDeg1.map((r) => [...r]);
  rows[0][REQUIRED.length] = 'nan';
  const cols = parse(ascii(PROPS_DEG1, rows));
  check('(g) a present-but-non-finite f_rest value still drops to DC-only',
    cols !== null && cols.hasSh1 === false, cols ? `hasSh1=${cols.hasSh1}` : 'null');
}

/* (h) a non-numeric token at a required position (regression pin) */
{
  const rows = fullRowsDeg1.map((r) => [...r]);
  rows[0][0] = 'abc';
  const cols = parse(ascii(PROPS_DEG1, rows));
  check('(h) a non-numeric token at a required position is rejected whole', cols === null);
}

/* (i) binary LE: complete accepted, truncated rejected (regression pin) */
{
  const head = new TextEncoder().encode(`${header('binary_little_endian', PROPS_DEG1, 3)}\n`);
  const body = new Float32Array(fullRowsDeg1.flatMap((r) => r.map(Number)));
  const whole = new Uint8Array(head.length + body.byteLength);
  whole.set(head, 0);
  whole.set(new Uint8Array(body.buffer), head.length);
  const colsOk = parse(whole.buffer);
  check('(i1) a complete binary LE file is accepted', colsOk !== null && colsOk.count === 3);
  const cut = whole.slice(0, whole.length - 10);
  const colsCut = parse(cut.buffer);
  check('(i2) a truncated binary LE file is rejected whole', colsCut === null);
}

/* (j) extra trailing tokens beyond the declared body are ignored */
{
  const text = `${header('ascii', PROPS_DEG1, 3)}\n${fullRowsDeg1.map((r) => r.join(' ')).join('\n')} 123 456\n`;
  const cols = parse(new TextEncoder().encode(text).buffer);
  check('(j) extra trailing tokens are ignored', cols !== null && cols.count === 3);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

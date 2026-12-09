// FIX-S4-MAPPINGS — S4 finding #7 (all three items fully
// verified against the code):
//  (1) the CPU twin applyAttrMappings evaluated every
//      expression with t = 0 while the GPU fragment binds t
//      to uTime — a time-dependent mapping could never be
//      previewed or tested on the CPU side;
//  (2) resolveAttrMappings kept an entry's expr verbatim, so
//      a whitespace-only expr (which parseAttrMappings treats
//      as omitted = the identity copy) survived resolution,
//      failed to compile downstream, and the entry was
//      SKIPPED instead of performing the identity copy;
//  (3) applyAttrMappings never validated the row length, so
//      a row shorter than 4 slots let out[toSlot] extend the
//      result array and leave holes in it.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-s4-mappings-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

await build({
  stdin: {
    contents: `export { resolveAttrMappings, applyAttrMappings, buildAttrMappingFragment } from './lib/gpgpuAttrMappings.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const NAMES = ['aa', 'bb', 'cc', 'dd'];
const NAMES2 = ['ee', 'ff', 'gg', 'hh'];
const resolve = (entries) => M.resolveAttrMappings(entries, NAMES, NAMES2).resolved;

// ---- regressions ---------------------------------------------------------
{
  const idRes = resolve([{ from: 'aa', to: 'cc' }]);
  check('regression: identity copy', same(M.applyAttrMappings([0.2, 0.4, 0.6, 0.8], idRes), [0.2, 0.4, 0.2, 0.8]));
  const trRes = resolve([{ from: 'bb', to: 'dd', expr: 'x * 0.5' }]);
  check('regression: transform at default t', same(M.applyAttrMappings([0.1, 0.8, 0.3, 0.9], trRes), [0.1, 0.8, 0.3, 0.4]));
  const extRes = resolve([{ from: 'ff', to: 'bb' }]);
  check('regression: ext source on a length-8 row',
    same(M.applyAttrMappings([0.1, 0.2, 0.3, 0.4, 0.5, 0.66, 0.7, 0.8], extRes), [0.1, 0.66, 0.3, 0.4, 0.5, 0.66, 0.7, 0.8]));
  const div0 = resolve([{ from: 'bb', to: 'aa', expr: 'x / 0' }]);
  check('regression: guard-rejected result keeps the target value',
    same(M.applyAttrMappings([0, 0.25, 0, 0], div0), [0, 0.25, 0, 0]));
}

// ---- (1) the time argument ------------------------------------------------
{
  const tRes = resolve([{ from: 'aa', to: 'bb', expr: 't' }]);
  check('#7-1: expression sees the caller-supplied time',
    same(M.applyAttrMappings([0.1, 0.2, 0.3, 0.4], tRes, 0.75), [0.1, 0.75, 0.3, 0.4]),
    `got ${JSON.stringify(M.applyAttrMappings([0.1, 0.2, 0.3, 0.4], tRes, 0.75))}`);
  const xtRes = resolve([{ from: 'aa', to: 'bb', expr: 'x + t' }]);
  check('#7-1: x and t combine (0.1 + 0.5 = 0.6)',
    same(M.applyAttrMappings([0.1, 0.2, 0.3, 0.4], xtRes, 0.5), [0.1, 0.6, 0.3, 0.4]));
  check('#7-1: omitted time still defaults to 0',
    same(M.applyAttrMappings([0.1, 0.2, 0.3, 0.4], tRes), [0.1, 0, 0.3, 0.4]));
}

// ---- (2) whitespace-only expr resolves to the identity copy ---------------
{
  const ws = resolve([{ from: 'aa', to: 'cc', expr: '   ' }]);
  check('#7-2: whitespace-only expr is dropped at resolution',
    ws.length === 1 && ws[0].expr === undefined, `got ${JSON.stringify(ws)}`);
  check('#7-2: the entry performs the identity copy, not a skip',
    same(M.applyAttrMappings([0.2, 0.4, 0.6, 0.8], ws), [0.2, 0.4, 0.2, 0.8]),
    `got ${JSON.stringify(M.applyAttrMappings([0.2, 0.4, 0.6, 0.8], ws))}`);
  check('#7-2: the fragment for a whitespace-expr entry exists (identity stage)',
    M.buildAttrMappingFragment([{ from: 'aa', to: 'cc', expr: ' ' }], NAMES, NAMES2) !== null);
  const padded = resolve([{ from: 'aa', to: 'cc', expr: '  x * 2  ' }]);
  check('#7-2: a real expr is stored trimmed',
    padded.length === 1 && padded[0].expr === 'x * 2', `got ${JSON.stringify(padded)}`);
}

// ---- (3) the row-length guard ---------------------------------------------
{
  const toLast = resolve([{ from: 'aa', to: 'dd' }]);
  const short = M.applyAttrMappings([0.3, 0.7], toLast);
  check('#7-3: a length-2 row is returned unchanged (no extension, no holes)',
    short.length === 2 && same(short, [0.3, 0.7]) && (0 in short) && (1 in short),
    `got length=${short.length} ${JSON.stringify(short)}`);
  const three = M.applyAttrMappings([0.3, 0.7, 0.9], resolve([{ from: 'aa', to: 'cc' }]));
  check('#7-3: a length-3 row is returned unchanged',
    three.length === 3 && same(three, [0.3, 0.7, 0.9]), `got ${JSON.stringify(three)}`);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

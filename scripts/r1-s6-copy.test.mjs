// FIX-R1-S6-COPY dedicated test — deep-clone default
// isolation + undefined candidates
// (REVIEW S6 #11, 2026-12-04).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.r1-s6-copy-entry.ts');
const BUNDLE = join(here, '.r1-s6-copy-bundle.mjs');
writeFileSync(ENTRY, [
  `export { buildLoader } from ${JSON.stringify(join(root, 'lib', 'keyRegistry', 'loader.ts'))};`,
  `export { resolveLayers } from ${JSON.stringify(join(root, 'lib', 'keyRegistry', 'diff.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log(`PASS ${name}${detail ? ' ' + detail : ''}`);
  else { failures++; console.log(`FAIL ${name}${detail ? ' ' + detail : ''}`); }
}
const entry = (key, def, inArrayKeys = false) => ({
  key, default: def, sources: { inArrayKeys },
});

// ── loader ────────────────────────────────────────────
const regEntries = [
  entry('synthPattern', [1, 2, 3]),
  entry('nested', { list: [{ x: 1 }], label: 'orig' }),
  entry('arrOfObj', [{ y: 2 }], true),
  entry('plain', 5),
];
const loader = M.buildLoader(regEntries);
{
  const r1 = loader.load({});
  r1.nested.list[0].x = 999;
  r1.nested.label = 'mutated';
  const r2 = loader.load({});
  ok('loader: mutating a result does not pollute the next load', r2.nested.list[0].x === 1 && r2.nested.label === 'orig');
  ok('loader: registry entry default untouched', regEntries[1].default.list[0].x === 1);
  ok('loader: loader.defaults untouched', loader.defaults.nested.list[0].x === 1);
}
{
  const r = loader.load({ plain: undefined, nested: undefined });
  ok('loader: undefined candidate keeps the default', r.plain === 5 && r.nested.label === 'orig');
}
{
  const cand = { nested: { list: [{ x: 7 }], label: 'cand' } };
  const r = loader.load(cand);
  r.nested.list[0].x = 888;
  ok('loader: mutating a result does not reach back into the candidate', cand.nested.list[0].x === 7);
}
{
  const r = loader.load({});
  r.arrOfObj[0].y = 777;
  const r2 = loader.load({});
  ok('loader: arrayKeys elements are deep-cloned too', r2.arrOfObj[0].y === 2);
}

// ── resolveLayers ─────────────────────────────────────
const diffEntries = [
  { key: 'a', default: { n: { x: 1 } } },
  { key: 'b', default: [1, 2] },
];
{
  const { state } = M.resolveLayers(diffEntries, {}, [], {});
  state.a.n.x = 555;
  state.b.push(3);
  ok('layers: resolved state does not alias the registry defaults',
    diffEntries[0].default.n.x === 1 && diffEntries[1].default.length === 2);
}
{
  const userObj = { n: { x: 42 } };
  const { state, provenance } = M.resolveLayers(diffEntries, {}, [], { a: userObj });
  state.a.n.x = 999;
  ok('layers: applied layer values are cloned', userObj.n.x === 42 && provenance.a === 'user');
}
{
  const { state, provenance } = M.resolveLayers(diffEntries, {}, [], { a: undefined });
  ok('layers: undefined layer value reads as not specified',
    state.a.n.x === 1 && provenance.a === 'default');
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

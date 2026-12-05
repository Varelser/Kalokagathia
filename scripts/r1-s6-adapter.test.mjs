// FIX-R1-S6-ADAPTER dedicated test — adapter
// conflicts, transforms, rename chains
// (REVIEW S6 #10, 2026-12-04).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.r1-s6-adapter-entry.ts');
const BUNDLE = join(here, '.r1-s6-adapter-bundle.mjs');
writeFileSync(ENTRY, [
  `export { buildAdapter, applyAdapter } from ${JSON.stringify(join(root, 'lib', 'keyRegistry', 'adapter.ts'))};`,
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
const entry = (key, replacedBy, transform = null) => ({
  key,
  lifecycle: replacedBy ? { replacedBy, transform } : null,
});
const adapterOf = (...entries) => M.buildAdapter(entries);

// ── conflict classification ───────────────────────────
{
  const ad = adapterOf(entry('old', 'new'), entry('new', null));
  const r = M.applyAdapter({ old: '1', new: '2' }, ad);
  ok('conflict: authored new key wins and is labelled so',
    r.config.new === '2' && r.conflicts.length === 1 && r.conflicts[0].resolution === 'new-key-wins', JSON.stringify(r.conflicts));
}
{
  const ad = adapterOf(entry('o1', 'merged'), entry('o2', 'merged'), entry('merged', null));
  const r = M.applyAdapter({ o1: 'a', o2: 'b' }, ad);
  ok('conflict: rename merge is first-rename-wins, not new-key-wins',
    r.config.merged === 'a' && r.conflicts.length === 1 && r.conflicts[0].resolution === 'first-rename-wins', JSON.stringify(r.conflicts));
}
{
  const ad = adapterOf(entry('old', 'new'), entry('new', null));
  const r = M.applyAdapter({ old: '1' }, ad);
  ok('conflict: plain rename has no conflict', r.config.new === '1' && r.conflicts.length === 0);
}

// ── unknown transform is reported ─────────────────────
{
  const ad = adapterOf(entry('old', 'new', 'noSuchTransform'), entry('new', null));
  const r = M.applyAdapter({ old: 'x' }, ad);
  ok('transform: unknown name reported, value preserved as identity',
    r.problems.some((p) => p.includes('noSuchTransform')) && r.config.new === 'x', JSON.stringify(r.problems));
}
{
  const ad = adapterOf(entry('old', 'new', 'stringToNumber'), entry('new', null));
  const r = M.applyAdapter({ old: '42' }, ad);
  ok('transform: known transform still applies', r.config.new === 42 && r.problems.length === 0);
}

// ── chains ────────────────────────────────────────────
{
  const ad = adapterOf(entry('a', 'b', 'stringToNumber'), entry('b', 'c'), entry('c', null));
  const r = M.applyAdapter({ a: '7' }, ad);
  ok('chain: value lands on the final key, transforms applied in order',
    r.config.c === 7 && !('b' in r.config) && !('a' in r.config), JSON.stringify(r.config));
  const again = M.applyAdapter(r.config, ad);
  ok('chain: result is idempotent', JSON.stringify(again.config) === JSON.stringify(r.config) && again.conflicts.length === 0);
}
{
  const ad = adapterOf(entry('a', 'b'), entry('b', 'a'));
  const r = M.applyAdapter({ a: 1 }, ad);
  ok('chain: cycle reported and original pair kept',
    r.config.a === 1 && r.problems.some((p) => p.includes('cycle')), JSON.stringify(r.problems));
}
{
  // A chain landing on an authored final key still
  // resolves as new-key-wins at the FINAL key.
  const ad = adapterOf(entry('a', 'b'), entry('b', 'c'), entry('c', null));
  const r = M.applyAdapter({ a: 'x', c: 'authored' }, ad);
  ok('chain: conflict judged at the final key',
    r.config.c === 'authored' && r.conflicts.length === 1 && r.conflicts[0].to === 'c' && r.conflicts[0].resolution === 'new-key-wins', JSON.stringify(r.conflicts));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

// FIX-R1-S6-READER dedicated test — reader sentinel
// kind discipline (REVIEW S6 #8, 2026-12-04).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.r1-s6-reader-entry.ts');
const BUNDLE = join(here, '.r1-s6-reader-bundle.mjs');
writeFileSync(ENTRY, [
  `export { isSentinel, setExplicitEmpty, resolveKey } from ${JSON.stringify(join(root, 'lib', 'keyRegistry', 'reader.ts'))};`,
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
function throws(name, fn, part) {
  try { fn(); ok(name, false, 'did not throw'); }
  catch (e) { ok(name, String(e && e.message).includes(part), String(e && e.message).slice(0, 50)); }
}
const entry = (key, emptySentinel, confirmed = true) => ({
  key,
  persistence: { emptySentinel, emptySentinelConfirmed: confirmed },
});
const stores = () => ({ config: new Map(), localStorage: new Map() });

// ── isSentinel honours the declared kind ──────────────
ok('sentinel: declared [] matches []', M.isSentinel('[]', entry('a', '[]')) === true);
ok('sentinel: declared [] rejects {}', M.isSentinel('{}', entry('a', '[]')) === false);
ok('sentinel: declared {} matches {}', M.isSentinel('{}', entry('a', '{}')) === true);
ok('sentinel: declared {} rejects []', M.isSentinel('[]', entry('a', '{}')) === false);
ok('sentinel: unconfirmed entry recognizes nothing', M.isSentinel('[]', entry('a', '[]', false)) === false);
ok('sentinel: confirmed + undeclared keeps legacy both-shapes', M.isSentinel('[]', entry('a', null)) === true && M.isSentinel('{}', entry('a', null)) === true);
ok('sentinel: ordinary value is not a sentinel', M.isSentinel('[1]', entry('a', '[]')) === false);

// ── resolveKey reflects the kind ──────────────────────
{
  const st = stores();
  st.config.set('a', '{}');
  const r = M.resolveKey(entry('a', '[]'), st);
  ok('resolve: wrong-kind sentinel is a plain value', r.explicitlyEmpty === false && r.source === 'config');
  const st2 = stores();
  st2.config.set('a', '[]');
  ok('resolve: right-kind sentinel is explicitly empty', M.resolveKey(entry('a', '[]'), st2).explicitlyEmpty === true);
}

// ── setExplicitEmpty derives from the entry ───────────
{
  const st = stores();
  const r = M.setExplicitEmpty(entry('a', '{}'), st);
  ok('setEmpty: writes the declared kind', st.config.get('a') === '{}' && r.explicitlyEmpty === true);
  const st2 = stores();
  M.setExplicitEmpty(entry('a', '[]'), st2, '[]');
  ok('setEmpty: matching explicit kind accepted', st2.config.get('a') === '[]');
  throws('setEmpty: contradicting kind refused', () => M.setExplicitEmpty(entry('a', '{}'), stores(), '[]'), '矛盾');
  throws('setEmpty: unconfirmed entry refused', () => M.setExplicitEmpty(entry('a', '[]', false), stores()), '確認されていない');
  const st3 = stores();
  const r3 = M.setExplicitEmpty(entry('a', null), st3);
  ok('setEmpty: undeclared entry writes the legacy default', st3.config.get('a') === '[]' && r3.explicitlyEmpty === true);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

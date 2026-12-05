// FIX-R1-S6-INDEX dedicated test — registry
// integrity validation + schema coverage
// (REVIEW S6 #13, 2026-12-04).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync, readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.r1-s6-index-entry.ts');
const BUNDLE = join(here, '.r1-s6-index-bundle.mjs');
writeFileSync(ENTRY, [
  `export { validateKeyRegistryFile, KEY_REGISTRY, KEY_REGISTRY_KEY_COUNT } from ${JSON.stringify(join(root, 'lib', 'keyRegistry', 'index.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({
  entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent',
  define: { __LIBRARY_SCOPE__: '"private"' },
});
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log(`PASS ${name}${detail ? ' ' + detail : ''}`);
  else { failures++; console.log(`FAIL ${name}${detail ? ' ' + detail : ''}`); }
}

// ── validator ─────────────────────────────────────────
{
  const good = { keyCount: 2, keys: [{ key: 'a' }, { key: 'b' }] };
  ok('validator: sound file passes', M.validateKeyRegistryFile(good).length === 0);
  const badCount = { keyCount: 3, keys: [{ key: 'a' }] };
  ok('validator: keyCount mismatch reported', M.validateKeyRegistryFile(badCount).some((p) => p.includes('keyCount mismatch')));
  const dup = { keyCount: 2, keys: [{ key: 'a' }, { key: 'a' }] };
  ok('validator: duplicate key reported', M.validateKeyRegistryFile(dup).some((p) => p.includes('duplicate key')));
}
ok('validator: the real registry loads sound', M.KEY_REGISTRY.length === M.KEY_REGISTRY_KEY_COUNT, `${M.KEY_REGISTRY.length}/${M.KEY_REGISTRY_KEY_COUNT}`);

// ── schema coverage ───────────────────────────────────
const schema = JSON.parse(readFileSync(join(root, 'lib', 'keyRegistry', 'key_registry.schema.json'), 'utf8'));
const itemProps = schema.properties.keys.items.properties;
for (const f of ['affects', 'defaultKind', 'defaultRaw', 'defaultSource', 'gpu', 'lifecycle', 'rangeSource', 'reviewPriority', 'tsType']) {
  ok(`schema: item.${f} defined`, f in itemProps);
}
ok('schema: persistence.emptySentinelConfirmed defined', 'emptySentinelConfirmed' in itemProps.persistence.properties);
for (const f of ['aliases', 'control', 'keywords', 'label', 'tab']) {
  ok(`schema: ui.${f} defined`, f in itemProps.ui.properties);
}
for (const f of ['defaultsFile', 'typesFile']) {
  ok(`schema: sources.${f} defined`, f in itemProps.sources.properties);
}
for (const f of ['addedIn', 'deprecatedIn', 'replacedBy', 'transform']) {
  ok(`schema: lifecycle.${f} defined`, f in itemProps.lifecycle.properties);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

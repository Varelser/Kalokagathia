// MED-29 dedicated tests: fetchCatalogPreset must check
// the response status, match the content type without case
// sensitivity, and reject records whose config is an array
// or whose name is not a string (S8-#14) — while keeping
// its contract of quietly returning null on any mismatch.
// fetch is stubbed; run from the isolated tree root.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const BUNDLE = join(ROOT, 'scripts', `.med29-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `export { fetchCatalogPreset } from './lib/shareLink.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
let M;
try {
  M = await import(pathToFileURL(BUNDLE).href);
} finally {
  try { unlinkSync(BUNDLE); } catch {}
}

const VALID = { id: 'p1', name: 'Preset One', config: { particleCount: 100 }, createdAt: '2026-01-01', updatedAt: '2026-01-01' };
const respond = (body, { ok = true, status = 200, contentType = 'application/json' } = {}) => async () => ({
  ok,
  status,
  headers: { get: (h) => (h.toLowerCase() === 'content-type' ? contentType : null) },
  json: async () => body,
});

globalThis.fetch = respond(VALID);
check('a valid record is returned', (await M.fetchCatalogPreset('p1'))?.name === 'Preset One');

globalThis.fetch = respond(VALID, { ok: false, status: 404 });
check('a 404 with a JSON body is rejected (status is checked)', (await M.fetchCatalogPreset('p1')) === null);

globalThis.fetch = respond(VALID, { contentType: 'Application/JSON; charset=utf-8' });
check('an upper-case content type still counts as JSON', (await M.fetchCatalogPreset('p1'))?.id === 'p1');

globalThis.fetch = respond(VALID, { contentType: 'text/html' });
check('an HTML (SPA-shell) response is rejected', (await M.fetchCatalogPreset('p1')) === null);

globalThis.fetch = respond({ ...VALID, config: [1, 2, 3] });
check('an array config is rejected', (await M.fetchCatalogPreset('p1')) === null);

globalThis.fetch = respond({ ...VALID, name: 42 });
check('a non-string name is rejected', (await M.fetchCatalogPreset('p1')) === null);

globalThis.fetch = respond({ ...VALID, id: 'someone-else' });
check('an id mismatch is rejected', (await M.fetchCatalogPreset('p1')) === null);

globalThis.fetch = async () => { throw new Error('network down'); };
check('a network error degrades to null', (await M.fetchCatalogPreset('p1')) === null);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

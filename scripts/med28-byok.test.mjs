// med28-byok.test.mjs — MED-28 dedicated tests (S8 #9).
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileSync, unlinkSync } from 'node:fs';

const root = process.cwd();
const req = createRequire(join(root, 'package.json'));
const esbuild = req('esbuild');
void build;
const entry = join(root, 'scripts', '.med28-entry.ts');
writeFileSync(entry, `export { callGroqDirect, callOpenRouterDirect, callGeminiDirect, testByokKey, saveByokKeys, loadByokKeys, byokFetch } from ${JSON.stringify(join(root, 'lib/byok.ts'))};`);
const out = join(root, 'scripts', '.med28-bundle.mjs');
await esbuild.build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(pathToFileURL(out).href);
unlinkSync(entry);
unlinkSync(out);

let failures = 0;
const check = (name, cond) => {
  if (cond) console.log(`ok - ${name}`);
  else { failures += 1; console.log(`FAIL - ${name}`); }
};

// localStorage stub
const store = new Map();
let removed = 0;
Reflect.set(globalThis, 'localStorage', {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { removed += 1; store.delete(k); },
});

const MSG = [{ role: 'user', content: 'hi' }];
const okJson = (body) => ({ ok: true, status: 200, json: async () => body });

// --- the declared contract: network failure resolves null, never throws
Reflect.set(globalThis, 'fetch', async () => { throw new Error('network down'); });
check('groq: a rejecting fetch resolves null', (await M.callGroqDirect('key', MSG)) === null);
check('openrouter: a rejecting fetch resolves null', (await M.callOpenRouterDirect('key', MSG)) === null);
check('gemini: a rejecting fetch resolves null', (await M.callGeminiDirect('key', MSG)) === null);
check('testByokKey: a rejecting fetch reports {ok:false,status:0}',
  JSON.stringify(await M.testByokKey('groq', 'key')) === JSON.stringify({ ok: false, status: 0 }));

// --- happy paths still work through the helper
Reflect.set(globalThis, 'fetch', async () => okJson({ choices: [{ message: { content: 'hello' } }] }));
check('groq: an ok response returns its text', (await M.callGroqDirect('key', MSG))?.text === 'hello');
Reflect.set(globalThis, 'fetch', async () => okJson({ candidates: [{ content: { parts: [{ text: 'ge' }, { text: 'mini' }] } }] }));
check('gemini: an ok response joins its parts', (await M.callGeminiDirect('key', MSG))?.text === 'gemini');
Reflect.set(globalThis, 'fetch', async () => ({ ok: false, status: 401, json: async () => ({}) }));
check('groq: a non-ok response resolves null', (await M.callGroqDirect('key', MSG)) === null);

// --- the wait is bounded: a hanging fetch is aborted by the helper
{
  let settled = '';
  Reflect.set(globalThis, 'fetch', (url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')));
  }));
  const started = Date.now();
  try {
    await M.byokFetch('https://example.invalid/', {}, 60);
    settled = 'resolved';
  } catch {
    settled = 'rejected';
  }
  check('byokFetch aborts a hanging request at the timeout', settled === 'rejected' && Date.now() - started < 5000);
}

// --- saveByokKeys stores the cleaned form
{
  store.clear(); removed = 0;
  M.saveByokKeys({ groq: '  "ab c\n" ', gemini: '', openrouter: '' });
  const saved = JSON.parse(store.get('kalokagathia.byok.v1'));
  check('saveByokKeys stores the cleaned key, not the raw paste', saved.groq === 'abc');
  check('loadByokKeys returns what was saved', M.loadByokKeys().groq === 'abc');
  M.saveByokKeys({ groq: '   ', gemini: '', openrouter: '' });
  check('saveByokKeys with only-whitespace keys removes the entry', removed === 1 && !store.has('kalokagathia.byok.v1'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

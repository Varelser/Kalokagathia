// Browser check for the key-registry reader against REAL
// localStorage: the localStorage store is a Proxy that forwards
// reads/writes/deletes to the real Storage object, so the §1.2
// decision table (fallback, blocking, Reset clearing both stores)
// is exercised on the browser's actual persistence layer.
import { KEY_REGISTRY } from '../lib/keyRegistry/index';
import { resolveKey, resetKey } from '../lib/keyRegistry/reader';

const results: { name: string; pass: boolean; detail?: string }[] = [];
const t = (name: string, pass: boolean, detail?: string) => results.push({ name, pass, detail });

function lsStore(): Record<string, string> {
  // Storage keys are strings; engines also probe proxies with
  // symbols (Symbol.toPrimitive, Symbol.iterator via `in`, devtools
  // inspection). Passing a symbol to getItem/setItem throws a
  // TypeError, so every trap guards non-string keys first.
  return new Proxy({} as Record<string, string>, {
    get: (_tgt, prop: string) => {
      if (typeof prop !== 'string') return undefined;
      if (prop === 'length') return localStorage.length;
      const v = localStorage.getItem(prop);
      return v === null ? undefined : v;
    },
    set: (_tgt, prop: string, v: string) => {
      if (typeof prop !== 'string') return true;
      localStorage.setItem(prop, v); return true;
    },
    deleteProperty: (_tgt, prop: string) => {
      if (typeof prop !== 'string') return true;
      localStorage.removeItem(prop); return true;
    },
    has: (_tgt, prop: string) => typeof prop === 'string' && localStorage.getItem(prop) !== null,
    ownKeys: () => { const ks: string[] = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k) ks.push(k); } return ks; },
    getOwnPropertyDescriptor: (_tgt, prop: string) => {
      if (typeof prop !== 'string') return undefined;
      const v = localStorage.getItem(prop);
      return v === null ? undefined : { value: v, writable: true, enumerable: true, configurable: true };
    },
  });
}

try {
  localStorage.clear();
  const config: Record<string, string> = {};
  const stores = { config, localStorage: lsStore() };

  // Inside the try on purpose: a missing entry must be recorded as
  // a failed check below (the catch), not kill the module before
  // __READER_DONE__ is set — the runner would otherwise wait out
  // its whole timeout and report nothing.
  const entry = KEY_REGISTRY.find((e) => e.key === 'gpgpuPipelineGraph');
  if (!entry) throw new Error('entry missing');

  let symbolOk = true;
  try {
    const probeStore = lsStore() as unknown as Record<symbol, unknown>;
    void probeStore[Symbol.toPrimitive];
    void (Symbol.iterator in probeStore);
    void Object.getOwnPropertyDescriptor(probeStore, Symbol.toPrimitive);
  } catch { symbolOk = false; }
  t('proxy tolerates symbol probes', symbolOk);

  localStorage.setItem('gpgpuPipelineGraph', '[]');
  let r = resolveKey(entry, stores);
  t('LS sentinel falls back as explicit empty', r.source === 'localStorage' && r.explicitlyEmpty === true, JSON.stringify(r));

  config['gpgpuPipelineGraph'] = '{"x":1}';
  r = resolveKey(entry, stores);
  t('config value blocks LS', r.source === 'config' && r.raw === '{"x":1}');

  config['gpgpuPipelineGraph'] = '';
  r = resetKey(entry, stores);
  t('reset removes the real LS entry (no zombie restore)',
    localStorage.getItem('gpgpuPipelineGraph') === null && r.source === 'default',
    `ls=${localStorage.getItem('gpgpuPipelineGraph')}`);

  localStorage.setItem('gpgpuPipelineGraph', '{"y":2}');
  const before = localStorage.getItem('gpgpuPipelineGraph');
  resolveKey(entry, { config: {}, localStorage: lsStore() });
  t('read leaves LS untouched', localStorage.getItem('gpgpuPipelineGraph') === before);
} catch (e) {
  t('browser reader check completed', false, String(e));
}

(window as unknown as { __READER_RESULTS__: unknown }).__READER_RESULTS__ = results;
(window as unknown as { __READER_DONE__: boolean }).__READER_DONE__ = true;

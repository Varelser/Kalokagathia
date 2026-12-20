#!/usr/bin/env node
// r3-preset-library-persist.test.mjs — R3 findings M1, L1, L8.
// M1: a failed read-back must restore the previous value (no rollback before).
// L1: the localStorage path verifies full content (string equality), and the
//     verification logic is a single implementation.
// L8: the IndexedDB path tells "write failed" apart from "read-back mismatch".
// Run: node scripts/r3-preset-library-persist.test.mjs
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0; let checks = 0;
const check = (name, cond) => { checks += 1; if (!cond) { failures += 1; console.error(`FAIL: ${name}`); } };

// storageDb stub: scripted outcomes for the IDB path.
const state = { detail: 'idb', hydrated: null, lastWritten: null };
globalThis.__r3StorageStub = state;
const stubPlugin = {
  name: 'stub-storageDb',
  setup(b) {
    b.onResolve({ filter: /\/storageDb$/ }, () => ({ path: 'storageDb-stub', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      loader: 'js',
      contents: `
const s = globalThis.__r3StorageStub;
export const getHydratedPayload = () => s.hydrated;
const detailed = async (key, value) => { s.lastWritten = value; return s.detail; };
export const writePayloadVerifiedDetailed = detailed;
export const writePayloadVerified = async (k, v) => { const d = await detailed(k, v); return d === 'write-failed' || d === 'readback-mismatch' ? 'failed' : d; };
export const LS_MIRROR_MAX_CHARS = 4_000_000;
`,
    }));
  },
};
const out = await build({
  entryPoints: [join(ROOT, 'lib/presetLibraryPersist.ts')], bundle: true, format: 'esm',
  write: false, logLevel: 'silent', plugins: [stubPlugin],
});
const M = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

const rec = (id) => ({ id, name: id, config: { }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
const PREV = JSON.stringify([rec('old')]);

function makeStorage(initial, mode) {
  const m = new Map(initial === null ? [] : [['k', initial]]);
  return {
    m,
    getItem: (k) => (mode === 'missing' && m.get(k) !== initial ? null : (m.has(k) ? m.get(k) : null)),
    setItem: (k, v) => {
      if (mode === 'throw') throw new Error('quota');
      if (v === PREV) { m.set(k, v); return; }
      if (mode === 'corrupt') { m.set(k, v.slice(0, v.length - 3)); return; }
      if (mode === 'mismatch') { m.set(k, JSON.stringify([rec('zzz')])); return; }
      if (mode === 'samecount') { m.set(k, v.replace('"name":"a"', '"name":"X"')); return; }
      m.set(k, v);
    },
    removeItem: (k) => { m.delete(k); },
  };
}

// ---- M1: rollback ---------------------------------------------------------------
{
  const s = makeStorage(PREV, 'corrupt');
  const r = M.persistPresetRecordsVerified(s, 'k', [rec('a')]);
  check('m1a corrupt read-back is reported as readback-invalid', r.ok === false && r.reason === 'readback-invalid');
  check('m1b previous good value is restored after readback-invalid', s.m.get('k') === PREV);
  check('m1c result says it was restored', r.restored === true);
}
{
  const s = makeStorage(PREV, 'mismatch');
  const r = M.persistPresetRecordsVerified(s, 'k', [rec('a')]);
  check('m1d mismatch reported', r.ok === false && r.reason === 'readback-mismatch');
  check('m1e previous value restored after readback-mismatch', s.m.get('k') === PREV);
}
{
  const s = makeStorage(null, 'corrupt');
  const r = M.persistPresetRecordsVerified(s, 'k', [rec('a')]);
  check('m1f no previous value: the broken value is removed, not left behind', r.ok === false && !s.m.has('k'));
}
{
  const s = makeStorage(PREV, 'throw');
  const r = M.persistPresetRecordsVerified(s, 'k', [rec('a')]);
  check('m1g write failure keeps previous value and reason write', r.ok === false && r.reason === 'write' && s.m.get('k') === PREV);
}
{
  const s = makeStorage(null, 'ok');
  const r = M.persistPresetRecordsVerified(s, 'k', [rec('a')]);
  check('m1h success path unchanged', r.ok === true && JSON.parse(s.m.get('k')).length === 1);
}

// ---- L1: full-content verification ------------------------------------------------
{
  const s = makeStorage(PREV, 'samecount');
  const r = M.persistPresetRecordsVerified(s, 'k', [rec('a')]);
  check('l1a same ids + count but altered content is a readback-mismatch', r.ok === false && r.reason === 'readback-mismatch');
  check('l1b ... and rolled back', s.m.get('k') === PREV);
  check('l1c payload verification helper is exported (single implementation)', typeof M.verifyPayloadContents === 'function');
}

// ---- L8: IDB failure reasons ------------------------------------------------------
{
  state.detail = 'write-failed'; state.hydrated = null;
  const r = await M.persistPresetRecordsVerifiedIdb('k', [rec('a')]);
  check('l8a put failure -> reason write', r.ok === false && r.reason === 'write');
  state.detail = 'readback-mismatch'; state.hydrated = 'something-else';
  const r2 = await M.persistPresetRecordsVerifiedIdb('k', [rec('a')]);
  check('l8b read-back mismatch -> reason readback-mismatch', r2.ok === false && r2.reason === 'readback-mismatch');
  // Previously: a failure whose cached value happened to equal the payload was labelled 'write'
  // and anything else 'readback-mismatch', whatever the real step.
  state.detail = 'write-failed'; state.hydrated = 'different-from-payload';
  const r3 = await M.persistPresetRecordsVerifiedIdb('k', [rec('a')]);
  check('l8c put failure is "write" even when the cache holds a different value', r3.ok === false && r3.reason === 'write');
}

console.log(`r3-preset-library-persist: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);

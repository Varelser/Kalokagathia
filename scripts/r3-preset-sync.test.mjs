#!/usr/bin/env node
// r3-preset-sync.test.mjs — R3 findings M7 (opt-in strict code length),
// M8 (sync settings save failure reported), M13 (bad pulled record does not
// stop the pull; extra record fields are kept), L7 (one stringify per push),
// L9 (sync-state field types; unknown fields survive a save).
// Run: node scripts/r3-preset-sync.test.mjs
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0; let checks = 0;
const check = (name, cond) => { checks += 1; if (!cond) { failures += 1; console.error(`FAIL: ${name}`); } };

const out = await build({
  entryPoints: [join(ROOT, 'lib/presetSync.ts')], bundle: true, format: 'esm', write: false, logLevel: 'silent',
});
const S = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

const rec = (id, extra = {}) => ({ id, name: id, config: {}, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...extra });
const mem = (initial) => {
  const m = new Map(initial === undefined ? [] : [[S.SYNC_STORAGE_KEY, initial]]);
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, v); } };
};

// ---- M7 ------------------------------------------------------------------------------
{
  const generated = S.generateSyncCode();
  const short = 'ABCD-EFGH-JKMN'.replace(/[^A-Z2-7-]/g, '');
  check('m7a default validity rule is unchanged (12 chars accepted, matches the server minimum)', S.isValidSyncCode('ABCDEFGHJKMN') === true);
  check('m7b strict mode rejects a 12-char hand-typed code', S.isValidSyncCode('ABCDEFGHJKMN', S.SYNC_CODE_GENERATED_LENGTH) === false);
  check('m7c strict mode accepts a generated code', S.isValidSyncCode(generated, S.SYNC_CODE_GENERATED_LENGTH) === true);
  check('m7d generated length constant is 24', S.SYNC_CODE_GENERATED_LENGTH === 24 && S.normalizeSyncCode(generated).length === 24);
  void short;
}

// ---- M8 ------------------------------------------------------------------------------
{
  const ok = mem();
  check('m8a save returns true on success', S.saveSyncState(ok, { ...S.EMPTY_SYNC_STATE, enabled: true, code: 'AAAA' }) === true);
  const bad = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
  check('m8b save returns false when storage refuses the write', S.saveSyncState(bad, { ...S.EMPTY_SYNC_STATE }) === false);
}

// ---- L9 ------------------------------------------------------------------------------
{
  const s = mem(JSON.stringify({ enabled: true, code: 'AAAA-BBBB', lastSyncAt: null, syncedUpdatedAt: { a: '2026-01-01T00:00:00.000Z', b: 5, c: null, d: {} }, futureField: { keep: 1 } }));
  const loaded = S.loadSyncState(s);
  check('l9a non-string syncedUpdatedAt values are dropped on load', JSON.stringify(Object.keys(loaded.syncedUpdatedAt)) === '["a"]');
  S.saveSyncState(s, loaded);
  const stored = JSON.parse(s.m.get(S.SYNC_STORAGE_KEY));
  check('l9b a field written by a newer version survives a save by this version', JSON.stringify(stored.futureField) === '{"keep":1}');
  check('l9c known fields are still written from the state', stored.enabled === true && stored.code === 'AAAA-BBBB');
  const broken = mem('{not json');
  check('l9d a broken stored value is replaced cleanly on save', S.saveSyncState(broken, { ...S.EMPTY_SYNC_STATE, enabled: true }) === true && JSON.parse(broken.m.get(S.SYNC_STORAGE_KEY)).enabled === true);
}

// ---- M13 -----------------------------------------------------------------------------
{
  const local = [rec('keep')];
  const remote = [
    { record: rec('str', { config: 'not-an-object' }), updatedAt: '2026-02-01T00:00:00.000Z' },
    { record: rec('arr', { config: [1, 2] }), updatedAt: '2026-02-01T00:00:00.000Z' },
    { record: rec('good', { userParameters: [{ id: 'u1' }] }), updatedAt: '2026-02-01T00:00:00.000Z' },
  ];
  let result; let threw = false;
  try { result = S.mergePulledPresets(local, remote, [], null); } catch { threw = true; }
  check('m13a a pull with non-object configs does not throw', threw === false);
  check('m13b bad records are skipped, good ones adopted', result && result.merged.map((r) => r.id).sort().join() === 'good,keep');
  const good = result && result.merged.find((r) => r.id === 'good');
  check('m13c extra record fields (userParameters) are kept on adoption', good && Array.isArray(good.userParameters) && good.userParameters[0].id === 'u1');
  check('m13d the five core fields are still normalised', good && typeof good.updatedAt === 'string' && good.name === 'good');
}

// ---- L7 ------------------------------------------------------------------------------
{
  let sentBody = null;
  globalThis.window = { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) };
  globalThis.fetch = async (path, init) => {
    sentBody = init.body;
    return { ok: true, status: 200, json: async () => ({ ok: true, stored: 3, received: 3, deleted: 0 }) };
  };
  const big = [rec('a', { name: 'x'.repeat(3000) }), rec('b'), rec('c')];
  const realStringify = JSON.stringify;
  let large = 0;
  JSON.stringify = function (...args) { const r = realStringify.apply(this, args); if (typeof r === 'string' && r.length > 2500) large += 1; return r; };
  let res;
  try { res = await S.pushPresets('ABCD-EFGH-JKMN-PQRS', big, ['gone']); } finally { JSON.stringify = realStringify; }
  check('l7a the record list is serialised once per push (was twice)', large === 1);
  const expected = realStringify({ code: S.normalizeSyncCode('ABCD-EFGH-JKMN-PQRS'), records: big.map(S.compactPresetRecord ?? ((r) => r)), deletedIds: ['gone'] });
  const parsed = JSON.parse(sentBody);
  check('l7b the request body is still a valid {code, records, deletedIds} object', parsed.code === S.normalizeSyncCode('ABCD-EFGH-JKMN-PQRS') && parsed.records.length === 3 && parsed.deletedIds[0] === 'gone');
  check('l7c result is unchanged', res.stored === 3 && res.received === 3);
  void expected;
}

console.log(`r3-preset-sync: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);

#!/usr/bin/env node
// r3-persist-limits.test.mjs — R3 finding L12: the size limits that used to
// be kept equal by hand are one definition, and the client sync cap cannot
// exceed the relay's.
// Run: node scripts/r3-persist-limits.test.mjs
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0; let checks = 0;
const check = (name, cond) => { checks += 1; if (!cond) { failures += 1; console.error(`FAIL: ${name}`); } };
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

check('l12a the shared module exists', existsSync(join(ROOT, 'lib/persistLimits.ts')));
const limits = existsSync(join(ROOT, 'lib/persistLimits.ts')) ? read('lib/persistLimits.ts') : '';
const shared = Number((limits.match(/LOCAL_STORAGE_PAYLOAD_MAX_CHARS\s*=\s*([\d_]+)/) ?? [])[1]?.replace(/_/g, ''));
check('l12b the shared value is 4,000,000 (unchanged)', shared === 4_000_000);
// l12c chain: persistLimits is the single source of truth. storageDb takes
// the limit from persistLimits directly and re-exports it as
// LS_MIRROR_MAX_CHARS; the consumers take it from storageDb via that
// re-export (unit #516: the pins follow the via-form — a literal written
// in a consumer, or a swap to any other constant, fails).
const storageDbSrc = read('lib/storageDb.ts');
check('l12c lib/storageDb.ts takes the limit from persistLimits', /from '\.\/persistLimits'/.test(storageDbSrc) && !/=\s*4_000_000/.test(storageDbSrc));
check('l12c lib/storageDb.ts re-exports the limit as LS_MIRROR_MAX_CHARS', /export const LS_MIRROR_MAX_CHARS\s*=\s*LOCAL_STORAGE_PAYLOAD_MAX_CHARS\b/.test(storageDbSrc));
for (const [f, cap] of [['lib/presetLibraryPersist.ts', 'MAX_PRESET_PAYLOAD_CHARS'], ['lib/appStateLibrary.ts', 'MAX_LOCAL_STORAGE_PAYLOAD_CHARS']]) {
  const src = read(f);
  check(`l12c ${f} takes the limit via storageDb LS_MIRROR_MAX_CHARS`, /import\s*\{[^}]*\bLS_MIRROR_MAX_CHARS\b[^}]*\}\s*from '\.\/storageDb'/.test(src) && new RegExp(`${cap}\\s*=\\s*LS_MIRROR_MAX_CHARS\\b`).test(src) && !/4_000_000/.test(src));
}
const syncSrc = read('lib/presetSync.ts');
const clientCap = Number(syncSrc.match(/SYNC_MAX_PUSH_CHARS\s*=\s*([\d_]+)/)[1].replace(/_/g, ''));
const clientRecords = Number(syncSrc.match(/SYNC_MAX_RECORDS\s*=\s*([\d_]+)/)[1].replace(/_/g, ''));
const worker = read('public/_worker.js');
const serverCap = Number(worker.match(/SYNC_MAX_BODY_CHARS\s*=\s*([\d_]+)/)[1].replace(/_/g, ''));
const serverRecords = Number(worker.match(/SYNC_MAX_RECORDS\s*=\s*([\d_]+)/)[1].replace(/_/g, ''));
check(`l12d client push cap (${clientCap}) does not exceed the relay body cap (${serverCap})`, clientCap <= serverCap);
check(`l12e client record cap (${clientRecords}) does not exceed the relay's (${serverRecords})`, clientRecords <= serverRecords);

console.log(`r3-persist-limits: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);

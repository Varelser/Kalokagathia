// FIX-R1-S2-OPFS dedicated test — bakeV21Opfs crash
// consistency + commit serialization
// (REVIEW S2 #9, 2026-12-04).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.r1-opfs-entry.ts');
const BUNDLE = join(here, '.r1-opfs-bundle.mjs');
writeFileSync(ENTRY, [
  `export { openBakeV21OpfsStore, recoverBakeV21, commitBakeV21Generation } from ${JSON.stringify(join(root, 'lib', 'bakeV21Opfs.ts'))};`,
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

// In-memory OPFS double (same shape as the FIX-S2-OPFS
// recovery test's).
function makeDir() {
  const files = new Map();
  const dirs = new Map();
  const dir = {
    files,
    async getDirectoryHandle(name, options) {
      if (!dirs.has(name)) {
        if (!options?.create) { const e = new Error('missing dir'); e.name = 'NotFoundError'; throw e; }
        dirs.set(name, makeDir());
      }
      return dirs.get(name);
    },
    async getFileHandle(name, options) {
      if (!files.has(name) && !options?.create) { const e = new Error('missing file'); e.name = 'NotFoundError'; throw e; }
      if (!files.has(name)) files.set(name, new Uint8Array(0));
      return {
        async getFile() {
          const data = files.get(name);
          return { arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) };
        },
        async createWritable() {
          let buf = new Uint8Array(0);
          return {
            async write(data) { buf = data; },
            async close() { files.set(name, buf); },
            async abort() {},
          };
        },
      };
    },
    async removeEntry(name) { files.delete(name); },
    async *keys() { for (const k of files.keys()) yield k; },
  };
  return dir;
}

const manifest = { note: 'stand-in' };
const bytes = (...xs) => new Uint8Array(xs);
const plan = (chunks, committedFrames, checkpointFrame) => ({
  chunks: new Map(chunks),
  ...(checkpointFrame !== undefined ? { checkpoint: { frame: checkpointFrame, bytes: bytes(9, 9) } } : {}),
  committedFrames, chunkCount: 4, framesPerChunk: 50, v21Manifest: manifest,
});

// ── baseline commits ──────────────────────────────────
const store = await M.openBakeV21OpfsStore('bake-r1', makeDir());
const g1 = await M.commitBakeV21Generation(store, plan([[0, bytes(1)], [1, bytes(2)]], 100, 99));
ok('commit: generation 1 sealed', g1.generation === 1);
const g2 = await M.commitBakeV21Generation(store, plan([[2, bytes(3)], [3, bytes(4)]], 200, 199));
ok('commit: extension seals generation 2', g2.generation === 2);

// ── item 1: overwrite of adopted chunks refused ───────
{
  let threw = null;
  try {
    await M.commitBakeV21Generation(store, plan([[0, bytes(7)]], 200, undefined));
  } catch (e) { threw = e; }
  ok('overwrite: adopted chunk rewrite throws', threw !== null && String(threw.message).includes('上書き'), threw ? '' : 'no throw');
  const chunk0 = await store.readChunk(0);
  ok('overwrite: chunk 0 bytes untouched', chunk0.length === 1 && chunk0[0] === 1);
  const rec = await M.recoverBakeV21(store);
  ok('overwrite: generation still 2 after refused commit', rec.adopted?.generation === 2);
  // Rewriting an ORPHAN chunk (beyond the adopted range)
  // stays allowed: write chunk 7 directly, then a commit
  // that includes it is fine.
  await store.writeChunk(7, bytes(8));
  const g3 = await M.commitBakeV21Generation(store, plan([[7, bytes(8, 8)]], 200, undefined));
  ok('overwrite: orphan-range chunk write allowed', g3.generation === 3);
}

// ── item 2: orphan checkpoints ────────────────────────
{
  // Fresh store: two generations in the two slots, so
  // BOTH slots' checkpoint frames are referenced.
  const store3 = await M.openBakeV21OpfsStore('bake-r1-ckpt', makeDir());
  await M.commitBakeV21Generation(store3, plan([[0, bytes(1)], [1, bytes(2)]], 100, 99));
  await M.commitBakeV21Generation(store3, plan([[2, bytes(3)], [3, bytes(4)]], 200, 199));
  await store3.writeCheckpoint(555, bytes(5)); // crashed commit's leftover
  const rec = await M.recoverBakeV21(store3);
  ok('orphan ckpt: unreferenced frame reported', rec.orphanCheckpoints.includes(555), JSON.stringify(rec.orphanCheckpoints));
  ok('orphan ckpt: both slots\u2019 frames stay referenced', !rec.orphanCheckpoints.includes(99) && !rec.orphanCheckpoints.includes(199));
  const rec2 = await M.recoverBakeV21(store3, { discardOrphans: true });
  ok('orphan ckpt: discarded on request', rec2.discardedCheckpoints.includes(555));
  const remaining = await store3.listCheckpoints();
  ok('orphan ckpt: referenced checkpoints survive discard', remaining.includes(99) && remaining.includes(199) && !remaining.includes(555), JSON.stringify(remaining));
}

// ── item 3: concurrent commits serialize ──────────────
{
  const store2 = await M.openBakeV21OpfsStore('bake-r1-conc', makeDir());
  await M.commitBakeV21Generation(store2, plan([[0, bytes(1)]], 50, undefined));
  const [r1, r2] = await Promise.all([
    M.commitBakeV21Generation(store2, plan([[1, bytes(2)]], 100, undefined)),
    M.commitBakeV21Generation(store2, plan([[2, bytes(3)]], 150, undefined)),
  ]);
  const gens = [r1.generation, r2.generation].sort((a, b) => a - b);
  ok('concurrent: generations are 2 and 3 (no race)', gens[0] === 2 && gens[1] === 3, JSON.stringify(gens));
  const rec = await M.recoverBakeV21(store2);
  ok('concurrent: recovery adopts generation 3', rec.adopted?.generation === 3);
  ok('concurrent: all chunks present', JSON.stringify(await store2.listChunks()) === '[0,1,2]');
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

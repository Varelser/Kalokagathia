// FIX-S2-OPFS — a transient OPFS read failure must not
// be mistaken for "no manifest" (review S2 #6).
// readFile used to swallow every exception into null,
// so recoverBakeV21 adopted neither generation slot and,
// with discardOrphans, deleted every committed chunk.
// Now only NotFoundError reads as absent; anything else
// propagates and recovery fails loudly, deleting nothing.
import { build } from 'esbuild';
import { writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', `.fix-s2-opfs-entry-${process.pid}.ts`);
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'fix-s2-opfs-')), 'bundle.mjs');
writeFileSync(ENTRY, `export { openBakeV21OpfsStore, recoverBakeV21, commitBakeV21Generation } from ${JSON.stringify(join(ROOT, 'lib/bakeV21Opfs.ts'))};`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const { openBakeV21OpfsStore, recoverBakeV21, commitBakeV21Generation } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };

// In-memory OPFS double with a fault switch per file.
function makeDir() {
  const files = new Map();
  const dirs = new Map();
  const faults = new Map();
  const dir = {
    files, faults,
    async getDirectoryHandle(name, options) {
      if (!dirs.has(name)) {
        if (!options?.create) { const e = new Error('missing dir'); e.name = 'NotFoundError'; throw e; }
        dirs.set(name, makeDir());
      }
      return dirs.get(name);
    },
    async getFileHandle(name, options) {
      if (faults.has(name)) throw faults.get(name);
      if (!files.has(name) && !options?.create) { const e = new Error('missing file'); e.name = 'NotFoundError'; throw e; }
      if (!files.has(name)) files.set(name, new Uint8Array(0));
      return {
        async getFile() {
          if (faults.has(name)) throw faults.get(name);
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

const root = makeDir();
const store = await openBakeV21OpfsStore('bake-test', root);
const manifest = { note: 'minimal v21 manifest stand-in' };
const sealed = await commitBakeV21Generation(store, {
  chunks: new Map([[0, new Uint8Array([1, 2, 3])], [1, new Uint8Array([4, 5, 6])]]),
  committedFrames: 8, chunkCount: 2, framesPerChunk: 4, v21Manifest: manifest,
});
ok(sealed.generation === 1, 'commit seals generation 1');

// Baseline recovery adopts the committed generation and
// discards nothing.
{
  const rec = await recoverBakeV21(store, { discardOrphans: true });
  ok(rec.adopted?.generation === 1 && rec.discardedChunks.length === 0, 'baseline recovery adopts generation 1, discards nothing');
  ok(JSON.stringify(await store.listChunks()) === '[0,1]', 'both chunks present after baseline recovery');
}

// Transient failure on the manifest slot: recovery must
// throw and delete nothing.
{
  const bakeDir = await (await root.getDirectoryHandle('monosphere_bakes')).getDirectoryHandle('bake-test');
  const ioErr = new Error('simulated transient I/O failure');
  ioErr.name = 'UnknownError';
  bakeDir.faults.set('manifest_a.json', ioErr);
  let threw = false;
  try {
    await recoverBakeV21(store, { discardOrphans: true });
  } catch {
    threw = true;
  }
  ok(threw, 'recovery propagates a transient manifest read failure');
  ok(JSON.stringify(await store.listChunks()) === '[0,1]', 'no chunk deleted after the failed recovery');
  bakeDir.faults.delete('manifest_a.json');
  const rec = await recoverBakeV21(store, { discardOrphans: true });
  ok(rec.adopted?.generation === 1, 'recovery adopts again once the fault clears');
}

// A genuinely absent slot still reads as null (no throw)
// and a missing chunk reports through the store error.
{
  const bakeDir = await (await root.getDirectoryHandle('monosphere_bakes')).getDirectoryHandle('bake-test');
  await bakeDir.removeEntry('manifest_b.json').catch(() => {});
  const raw = await store.readManifestSlot('b');
  ok(raw === null, 'absent manifest slot reads as null');
  let chunkErr = '';
  try { await store.readChunk(99); } catch (e) { chunkErr = String(e?.message ?? e); }
  ok(/ありません/.test(chunkErr), 'absent chunk raises the not-found error', chunkErr);
}

console.log(`fix-s2-opfs: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');

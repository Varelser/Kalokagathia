// FIX-R1-S2-VERIFYGEN dedicated test — a sha256
// environment failure must not read as corruption
// (REVIEW (iii) S2 #6, 2026-12-04).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.r1-verifygen-entry.ts');
const BUNDLE = join(here, '.r1-verifygen-bundle.mjs');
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

const bytes = (...xs) => new Uint8Array(xs);
const plan = (chunks, committedFrames) => ({
  chunks: new Map(chunks),
  committedFrames, chunkCount: 4, framesPerChunk: 50, v21Manifest: { note: 'stand-in' },
});

const store = await M.openBakeV21OpfsStore('bake-vg', makeDir());
await M.commitBakeV21Generation(store, plan([[0, bytes(1)], [1, bytes(2)]], 100));

// Baseline: the sealed generation verifies and adopts.
{
  const r = await M.recoverBakeV21(store);
  ok('baseline: generation adopts', r.adopted?.generation === 1 && r.orphanChunks.length === 0);
}

// Environment failure: digest throws. Recovery must
// propagate the error — NOT adopt nothing and orphan
// (and potentially delete) every committed chunk.
{
  const subtle = globalThis.crypto.subtle;
  const original = subtle.digest.bind(subtle);
  subtle.digest = async () => { throw new Error('digest unavailable (simulated)'); };
  let threw = false;
  try {
    await M.recoverBakeV21(store, { discardOrphans: true });
  } catch { threw = true; }
  subtle.digest = original;
  ok('env failure: recovery propagates instead of reading corruption', threw);
  const after = await M.recoverBakeV21(store);
  ok('env failure: committed chunks untouched', after.adopted?.generation === 1 && (await store.listChunks()).length === 2);
}

// Genuine corruption still reads as null: tampered
// seal and a JSON null both fail verification quietly.
{
  const raw = await store.readManifestSlot('a');
  const tampered = raw.replace('"generation":1', '"generation":9');
  await store.writeManifestSlot('a', tampered);
  await store.writeManifestSlot('b', 'null');
  const r = await M.recoverBakeV21(store);
  ok('corruption: tampered / null manifests adopt nothing', r.adopted === null && r.orphanChunks.length === 2);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

// Splat SPZ unsupported-version wording (FIX-SPZ-V4-WORDING) —
// the failure classifier behind the "SPZ version {version} is
// not supported" status (classifySplatSpzFailure in
// lib/gaussianSplatIngest.ts, consumed by the Play tools
// splat registration).
//
// Pinned here (node side):
//  (a) the plaintext version-4 header form — the shape the
//      current real tools (Niantic reference library,
//      splat-transform, SuperSplat) emit by default —
//      classifies null in an environment whose version 4
//      codec runs (this bundle: the real codec loads under
//      node), because a version 4 failure there lies
//      elsewhere, not in the version; the SPZ reader itself
//      rejects the same bare-header bytes whole (null). The
//      same form where the codec cannot run classifies as
//      browser-unsupported — pinned in
//      spz-v4-container.test.mjs, which stubs the codec
//      out. (This case pinned unsupported-version 4 under
//      FIX-SPZ-V4-WORDING, before the version 4 reader
//      existed; the classification moved with it.)
//  (b) a gzip-wrapped stream whose decompressed header
//      declares version 4 classifies the same way;
//  (c) a declared version 5 classifies as 5: the message
//      carries the declared number, not a fixed "4";
//  (d) everything else stays unclassified (null), so the
//      caller keeps the generic read-failed message: a valid
//      version 1–3 file (the positive control: it also
//      parses), a plaintext header declaring a supported
//      version, a truncated NGSP head whose version field is
//      unreadable, version 0, garbage, a broken gzip, a gzip
//      of non-SPZ content, an empty buffer.
// The real-screen status display is a mini rehearsal item,
// NOT judged here.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.spz-v4-wording-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { classifySplatSpzFailure, parseGaussianSplatSpz } from './lib/gaussianSplatIngest.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: BUNDLE,
  logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);

const FIX = join(ROOT, 'scripts', 'fixtures', 'spz');
const v3Buf = readFileSync(join(FIX, 'fixture5-v3.spz'));
const toAb = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

/** A plaintext SPZ header of the given total size declaring
 *  the given version (the v4 layout is 32 bytes; the legacy
 *  header is 16 — the version field sits at offset 4 in
 *  both). */
const plainHeader = (version, size = 32) => {
  const b = new Uint8Array(size);
  b.set([0x4e, 0x47, 0x53, 0x50]);
  if (size >= 8) new DataView(b.buffer).setUint32(4, version, true);
  return b;
};

/* ---- (a) the plaintext v4 form ---- */
{
  const v4 = plainHeader(4);
  const c = await M.classifySplatSpzFailure(toAb(Buffer.from(v4)));
  check('plaintext v4 is unclassified where the v4 codec runs', c === null, `got ${JSON.stringify(c)}`);
  check('plaintext v4 bare header is rejected by the reader (control)', (await M.parseGaussianSplatSpz(toAb(Buffer.from(v4)))) === null);
}

/* ---- (b) the gzip-wrapped v4 form ---- */
{
  const raw4 = Buffer.from(gunzipSync(v3Buf));
  new DataView(raw4.buffer, raw4.byteOffset).setUint32(4, 4, true);
  const wrapped = gzipSync(raw4);
  const c = await M.classifySplatSpzFailure(toAb(wrapped));
  check('gzip-wrapped v4 classifies as unsupported-version 4', c !== null && c.version === 4, `got ${JSON.stringify(c)}`);
  check('gzip-wrapped v4 is rejected by the reader (control)', (await M.parseGaussianSplatSpz(toAb(wrapped))) === null);
}

/* ---- (c) the declared number is carried through ---- */
{
  const c5 = await M.classifySplatSpzFailure(toAb(Buffer.from(plainHeader(5))));
  check('plaintext v5 classifies as unsupported-version 5', c5 !== null && c5.version === 5, `got ${JSON.stringify(c5)}`);
  const raw5 = Buffer.from(gunzipSync(v3Buf));
  new DataView(raw5.buffer, raw5.byteOffset).setUint32(4, 5, true);
  const cg = await M.classifySplatSpzFailure(toAb(gzipSync(raw5)));
  check('gzip-wrapped v5 classifies as unsupported-version 5', cg !== null && cg.version === 5, `got ${JSON.stringify(cg)}`);
}

/* ---- (d) everything else stays unclassified ---- */
{
  check('valid v3 file is unclassified', (await M.classifySplatSpzFailure(toAb(v3Buf))) === null);
  check('valid v3 file parses (positive control)', (await M.parseGaussianSplatSpz(toAb(v3Buf))) !== null);
  check('plaintext header declaring v3 is unclassified', (await M.classifySplatSpzFailure(toAb(Buffer.from(plainHeader(3, 16))))) === null);
  check('plaintext header declaring v1 is unclassified', (await M.classifySplatSpzFailure(toAb(Buffer.from(plainHeader(1, 16))))) === null);
  check('version 0 is unclassified', (await M.classifySplatSpzFailure(toAb(Buffer.from(plainHeader(0))))) === null);
  check('truncated NGSP head (6 bytes) is unclassified', (await M.classifySplatSpzFailure(toAb(Buffer.from(plainHeader(4, 6))))) === null);
  check('garbage is unclassified', (await M.classifySplatSpzFailure(toAb(Buffer.from('not a splat file at all')))) === null);
  check('broken gzip is unclassified', (await M.classifySplatSpzFailure(toAb(Buffer.from([0x1f, 0x8b, 0x08, 0x00, 1, 2, 3, 4, 5, 6, 7, 8])))) === null);
  check('gzip of non-SPZ content is unclassified', (await M.classifySplatSpzFailure(toAb(gzipSync(Buffer.from('hello world, no splats here'))))) === null);
  check('empty buffer is unclassified', (await M.classifySplatSpzFailure(new ArrayBuffer(0))) === null);
}

try { unlinkSync(BUNDLE); } catch { /* best effort */ }
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

// Splat SPZ version 4 container + capability (SPZ v4 read
// support, unit 1) — the NGSP container read, the Zstd
// stream decompression discipline, and the single
// capability judgment behind the "SPZ version 4 cannot be
// read in this browser" status (lib/gaussianSplatSpzV4.ts,
// consumed by classifySplatSpzFailure in
// lib/gaussianSplatIngest.ts).
//
// Pinned here (node side):
//  (a) the real-tool version 4 fixture (splat-transform
//      3.13.1 from fixture5.ply) reads as a container: 5
//      points, SH degree 3, fractionalBits 12, 6 streams
//      whose declared uncompressed sizes equal the sizes
//      the header implies, and every stream decompresses
//      to exactly that size;
//  (b) the size discipline rejects before decompression:
//      a TOC entry lying about an uncompressed size, a
//      stream count that does not match the degree, a
//      point count above the caller's cap, an extensions
//      flag, a TOC offset inside the header, trailing or
//      missing bytes — all null, whole;
//  (c) the frame discipline: a frame whose declared
//      content size disagrees with the container, a frame
//      naming a dictionary, a stream leading with a
//      skippable frame, and a truncated stream all fail
//      decompression (null); a hand-built raw-block frame
//      and trailing skippable frames (the reference
//      container's extension carriage) decompress;
//  (d) the capability split: with the real codec the
//      capability holds and a version 4 file classifies
//      null; with the codec stubbed out (second bundle,
//      esbuild alias) the capability fails, decompression
//      is null, and the same version 4 file classifies as
//      browser-unsupported 4 — while a version 5 file
//      still classifies unsupported-version, codec or not.
// The real-screen status display is a mini rehearsal item,
// NOT judged here.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_A = join(ROOT, 'scripts', `.spz-v4-container-bundle-a-${process.pid}.mjs`);
const BUNDLE_B = join(ROOT, 'scripts', `.spz-v4-container-bundle-b-${process.pid}.mjs`);
const STUB = join(ROOT, 'scripts', `.spz-v4-container-stub-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const STDIN = `
  export { readSpzV4Container, decompressSpzV4Container, spzV4Capability, expectedSpzV4StreamSizes } from './lib/gaussianSplatSpzV4.ts';
  export { classifySplatSpzFailure } from './lib/gaussianSplatIngest.ts';
`;
await build({
  stdin: { contents: STDIN, resolveDir: ROOT, loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE_A, logLevel: 'silent',
});
// A codec that can never run: init throws, as it would in a
// browser without WebAssembly (or with the module blocked).
writeFileSync(STUB, `
  export class ZSTDDecoder {
    async init() { throw new Error('stubbed codec: cannot initialise'); }
    decode() { throw new Error('stubbed codec: cannot decode'); }
  }
`);
await build({
  stdin: { contents: STDIN, resolveDir: ROOT, loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE_B, logLevel: 'silent',
  alias: { zstddec: STUB },
});
const A = await import(pathToFileURL(BUNDLE_A).href);
const B = await import(pathToFileURL(BUNDLE_B).href);

const FIX = join(ROOT, 'scripts', 'fixtures', 'spz');
const fixture = readFileSync(join(FIX, 'fixture5-v4.spz'));
const CAP = 1_048_576;
const EXPECTED_SIZES = [45, 5, 15, 15, 20, 225];
const toAb = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const mutated = (fn) => { const b = Buffer.from(fixture); fn(new DataView(b.buffer, b.byteOffset, b.byteLength), b); return b; };

/* ---- (a) the real fixture reads and decompresses ---- */
const container = A.readSpzV4Container(fixture, CAP);
check('fixture container reads', container !== null);
if (container) {
  check('fixture header: 5 points, degree 3, fractionalBits 12, flags 0',
    container.numPoints === 5 && container.shDegree === 3 && container.fractionalBits === 12 && container.flags === 0,
    `got ${container.numPoints}/${container.shDegree}/${container.fractionalBits}/${container.flags}`);
  check('fixture stream sizes are the header-implied sizes',
    JSON.stringify(container.uncompressedSizes) === JSON.stringify(EXPECTED_SIZES),
    `got ${JSON.stringify(container.uncompressedSizes)}`);
  const out = await A.decompressSpzV4Container(container);
  check('fixture streams decompress to exactly the declared sizes',
    out !== null && out.length === 6 && out.every((s, i) => s.length === EXPECTED_SIZES[i]),
    out === null ? 'decompress returned null' : `lengths ${out.map((s) => s.length)}`);
}
check('expected sizes: degree 0 has 5 streams', JSON.stringify(A.expectedSpzV4StreamSizes(10, 0)) === JSON.stringify([90, 10, 30, 30, 40]));
check('expected sizes: degree 5 is outside the format', A.expectedSpzV4StreamSizes(10, 5) === null);

/* ---- (b) container-level rejection ---- */
check('bad magic rejected', A.readSpzV4Container(mutated((v, b) => { b[0] = 0x50; }), CAP) === null);
check('version 3 plaintext rejected', A.readSpzV4Container(mutated((v) => v.setUint32(4, 3, true)), CAP) === null);
check('version 5 rejected', A.readSpzV4Container(mutated((v) => v.setUint32(4, 5, true)), CAP) === null);
check('zero points rejected', A.readSpzV4Container(mutated((v) => v.setUint32(8, 0, true)), CAP) === null);
check('points above the caller cap rejected', A.readSpzV4Container(fixture, 4) === null);
check('degree 9 rejected', A.readSpzV4Container(mutated((v, b) => { b[12] = 9; }), CAP) === null);
check('extensions flag (0x2) rejected', A.readSpzV4Container(mutated((v, b) => { b[14] |= 0x2; }), CAP) === null);
check('stream count not matching the degree rejected', A.readSpzV4Container(mutated((v, b) => { b[15] = 5; }), CAP) === null);
check('TOC offset inside the header rejected', A.readSpzV4Container(mutated((v) => v.setUint32(16, 16, true)), CAP) === null);
check('TOC uncompressed size lying (+1) rejected', A.readSpzV4Container(mutated((v) => v.setBigUint64(40, v.getBigUint64(40, true) + 1n, true)), CAP) === null);
check('trailing byte rejected (streams must fill the file)', A.readSpzV4Container(Buffer.concat([fixture, Buffer.from([0])]), CAP) === null);
check('truncated file rejected', A.readSpzV4Container(fixture.subarray(0, fixture.length - 1), CAP) === null);

/* ---- (c) frame-level discipline ---- */
// A minimal valid frame around a raw (stored) block:
// single-segment header, 1-byte content size, one last raw
// block. Payload must stay under 256 bytes for this form.
const rawFrame = (payload, { contentSize = null, dictId = 0 } = {}) => {
  const descriptor = 0x20 | (dictId > 0 ? 0x01 : 0x00); // single segment (+ dictionary flag 1)
  const head = [0x28, 0xb5, 0x2f, 0xfd, descriptor];
  if (dictId > 0) head.push(dictId);
  head.push(contentSize === null ? payload.length : contentSize);
  const blockHeader = 1 | (payload.length << 3);
  head.push(blockHeader & 0xff, (blockHeader >> 8) & 0xff, (blockHeader >> 16) & 0xff);
  return Buffer.concat([Buffer.from(head), Buffer.from(payload)]);
};
const skippableFrame = (payload) => {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(0x184d2a50, 0);
  head.writeUInt32LE(payload.length, 4);
  return Buffer.concat([head, Buffer.from(payload)]);
};
const manualContainer = (streams, sizes) => ({
  numPoints: 5, shDegree: 3, fractionalBits: 12, flags: 0, streams, uncompressedSizes: sizes,
});
{
  const payload = new Uint8Array(45).map((_, i) => i);
  const out = await A.decompressSpzV4Container(manualContainer([rawFrame(payload)], [45]));
  check('hand-built raw-block frame decompresses', out !== null && out[0].length === 45 && out[0].every((v, i) => v === i));
  check('frame declaring a different content size rejected',
    (await A.decompressSpzV4Container(manualContainer([rawFrame(payload, { contentSize: 46 })], [45]))) === null);
  check('frame naming a dictionary rejected',
    (await A.decompressSpzV4Container(manualContainer([rawFrame(payload, { dictId: 7 })], [45]))) === null);
  check('stream leading with a skippable frame rejected',
    (await A.decompressSpzV4Container(manualContainer([Buffer.concat([skippableFrame([1, 2]), rawFrame(payload)])], [45]))) === null);
  const real = A.readSpzV4Container(fixture, CAP);
  const extended = Buffer.concat([real.streams[0], skippableFrame([9, 9, 9])]);
  const outTrail = await A.decompressSpzV4Container(manualContainer([extended], [EXPECTED_SIZES[0]]));
  const outPlain = await A.decompressSpzV4Container(manualContainer([real.streams[0]], [EXPECTED_SIZES[0]]));
  check('trailing skippable frame is walked over and ignored',
    outTrail !== null && outPlain !== null && Buffer.from(outTrail[0]).equals(Buffer.from(outPlain[0])));
  const truncated = real.streams[0].subarray(0, Math.floor(real.streams[0].length / 2));
  check('truncated stream fails decompression',
    (await A.decompressSpzV4Container(manualContainer([truncated], [EXPECTED_SIZES[0]]))) === null);
}

/* ---- (d) the capability split ---- */
check('capability holds with the real codec', (await A.spzV4Capability()) === true);
check('version 4 classifies null where the codec runs', (await A.classifySplatSpzFailure(toAb(fixture))) === null);
check('capability fails with the codec stubbed out', (await B.spzV4Capability()) === false);
check('decompression is null without the codec',
  (await B.decompressSpzV4Container(A.readSpzV4Container(fixture, CAP))) === null);
{
  const c = await B.classifySplatSpzFailure(toAb(fixture));
  check('version 4 classifies browser-unsupported without the codec',
    c !== null && c.reason === 'browser-unsupported' && c.version === 4, `got ${JSON.stringify(c)}`);
  const head5 = Buffer.alloc(32);
  head5.set([0x4e, 0x47, 0x53, 0x50]);
  new DataView(head5.buffer).setUint32(4, 5, true);
  const c5 = await B.classifySplatSpzFailure(toAb(head5));
  check('version 5 still classifies unsupported-version without the codec',
    c5 !== null && c5.reason === 'unsupported-version' && c5.version === 5, `got ${JSON.stringify(c5)}`);
}

for (const f of [BUNDLE_A, BUNDLE_B, STUB]) { try { unlinkSync(f); } catch { /* best effort */ } }
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

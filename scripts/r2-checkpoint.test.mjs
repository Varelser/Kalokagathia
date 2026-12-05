// FIX-R2-MED-CHECKPOINT (MED-5 + (iii) S2/#5) dedicated
// test: a valid checkpoint still parses, and every
// crafted-input path that used to throw now returns
// { ok: false } through the contract.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'r2-ckpt-entry.ts');
fs.writeFileSync(entry, `
export { serializeBakeV21Checkpoint, parseBakeV21Checkpoint } from ${JSON.stringify(join(process.cwd(), 'lib/bakeV21Checkpoint.ts'))};
export { crc32Bytes } from ${JSON.stringify(join(process.cwd(), 'lib/bakeV21Chunks.ts'))};
`);
const out = join(tmpdir(), 'r2-ckpt-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

const COUNT = 5;
const rf32 = (n) => Float32Array.from({ length: n }, (_, i) => i * 0.25 - 1);
const ckpt = {
  meta: {
    frameIndex: 48, totalSubsteps: 1234, simTimeSec: 123.456, dtPrev: 0.0167,
    substepResidualTime: 0.000123, recipeHash: 'recipe-abc', envFingerprint: 'env-xyz',
    dfsphWarmStartMode: 'stored',
  },
  prng: { algorithm: 'philox4x32', seed: 0xdeadbeef, counterHi: 123, counterLo: 456 },
  particles: {
    count: COUNT,
    position: rf32(COUNT * 3), velocity: rf32(COUNT * 3),
    particleId: Uint32Array.from({ length: COUNT }, (_, i) => 1000 + i),
    age: rf32(COUNT), life: rf32(COUNT), mass: rf32(COUNT), volume: rf32(COUNT),
  },
  solvers: {
    dfsph: { kappa: rf32(COUNT), kappaV: rf32(COUNT) },
    flip: { cp: rf32(COUNT * 9), gridU: rf32(24), gridV: rf32(24), gridW: rf32(24) },
    xpbd: { lambda: rf32(7), rigidQuat: rf32(8), rigidOmega: rf32(6) },
  },
};
const valid = M.serializeBakeV21Checkpoint(ckpt);
ok('control: the valid checkpoint parses', M.parseBakeV21Checkpoint(valid, COUNT).ok === true);

// Container surgery: read the directory, then rebuild a
// container with replaced section payloads (CRCs fixed).
const HEADER = 16, DIRE = 32;
function readSections(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(8, true);
  const out = [];
  for (let i = 0; i < count; i++) {
    const dOff = HEADER + i * DIRE;
    const name = new TextDecoder().decode(bytes.subarray(dOff, dOff + 16)).replace(/\0+$/, '');
    const at = Number(view.getBigUint64(dOff + 16, true));
    const length = view.getUint32(dOff + 24, true);
    out.push({ name, data: bytes.slice(at, at + length) });
  }
  return out;
}
function buildContainer(sections) {
  const dirBytes = DIRE * sections.length;
  let offset = HEADER + dirBytes;
  const placed = sections.map((sec) => {
    const at = Math.ceil(offset / 8) * 8;
    offset = at + sec.data.length;
    return { ...sec, at };
  });
  const buf = new Uint8Array(offset);
  buf.set([0x4d, 0x53, 0x43, 0x4b], 0);
  const view = new DataView(buf.buffer);
  view.setUint16(4, 1, true);
  view.setUint32(8, sections.length, true);
  for (let i = 0; i < placed.length; i++) {
    const dOff = HEADER + i * DIRE;
    const nameBytes = new TextEncoder().encode(placed[i].name);
    buf.set(nameBytes, dOff);
    view.setBigUint64(dOff + 16, BigInt(placed[i].at), true);
    view.setUint32(dOff + 24, placed[i].data.length, true);
    view.setUint32(dOff + 28, M.crc32Bytes(placed[i].data), true);
    buf.set(placed[i].data, placed[i].at);
  }
  const headCopy = new Uint8Array(buf.subarray(0, HEADER + dirBytes));
  new DataView(headCopy.buffer).setUint32(12, 0, true);
  view.setUint32(12, M.crc32Bytes(headCopy), true);
  return buf;
}
function withSection(name, data) {
  const sections = readSections(valid).map((sec) => (sec.name === name ? { name, data } : sec));
  return buildContainer(sections);
}
function expectRefused(name, bytes) {
  let refused = false;
  try {
    refused = M.parseBakeV21Checkpoint(bytes, COUNT).ok === false;
  } catch {
    refused = false;
  }
  ok(name, refused);
}

// (1) inflated section count with a matching header CRC.
{
  const inflated = new Uint8Array(valid);
  const view = new DataView(inflated.buffer, inflated.byteOffset, inflated.byteLength);
  view.setUint32(8, 100000, true);
  const copy = new Uint8Array(inflated);
  new DataView(copy.buffer, copy.byteOffset).setUint32(12, 0, true);
  view.setUint32(12, M.crc32Bytes(copy), true);
  expectRefused('inflated sectionCount is refused, not thrown', inflated);
}
// (2) meta = JSON null.
expectRefused('meta "null" is refused, not a TypeError',
  withSection('meta', new TextEncoder().encode('null')));
// (3) truncated prefixes.
expectRefused('prng under 4 bytes is refused, not a RangeError',
  withSection('prng', new Uint8Array(2)));
expectRefused('particles under 4 bytes is refused, not a RangeError',
  withSection('particles', new Uint8Array(2)));
expectRefused('xpbd under 8 bytes is refused, not a RangeError',
  withSection('xpbd', new Uint8Array(4)));
expectRefused('flip under 4 bytes is refused, not a RangeError',
  withSection('flip', new Uint8Array(2)));
// (4) flip flag outside 0/1, and a gridless flip short of cp.
{
  const flip = readSections(valid).find((s) => s.name === 'flip');
  const flagged = new Uint8Array(flip.data);
  new DataView(flagged.buffer).setUint32(0, 2, true);
  expectRefused('flip hasGrid = 2 is refused, not silently false', withSection('flip', flagged));
  const noGrid = new Uint8Array(4 + COUNT * 36 - 4);
  expectRefused('gridless flip short of the cp block is refused', withSection('flip', noGrid));
}

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);

// FIX-R2-MED-CHUNK dedicated test (MED-2 + MED-3 + review-1
// S2/#10): header cross-checks in frameLogicalBytes and
// writer-side validation in writeBakeV21Chunks.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const entry = join(process.cwd(), 'scripts/.r2-medchunk-entry.ts');
fs.writeFileSync(entry, `
export { writeBakeV21Chunks, readBakeV21Chunk } from ${JSON.stringify(join(process.cwd(), 'lib/bakeV21Chunks.ts'))};
`);
const out = join(process.cwd(), 'scripts/.r2-medchunk-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);
fs.unlinkSync(entry); fs.unlinkSync(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const throws = (name, fn, part) => {
  try { fn(); fail++; console.log('FAIL (no throw)', name); }
  catch (e) { ok(name, String(e && e.message).includes(part)); }
};

// stored=1 so the u32/u48 orientation sizes pad to the same
// total: pos 6, ori 4|6, vel 6, scalar 2 — every block aligns
// to 16 either way.
function makeManifest(overrides = {}) {
  const m = {
    format: 'statecache-manifest-v2', version: 2, formatVersion: 21,
    fps: 60, count: 1, texSize: 1, frameCount: 1, startFrame: 0,
    loop: false, interpolation: 'linear',
    coordinates: { up: 'y', unit: '1' },
    attributes: [],
    orientation: { encoding: 'smallest-three-u48' },
    provenance: { settingsHash: 'x', seed: 1, generator: 'test', generatorVersion: '0' },
    frameHashes: [],
    encoding: {
      codecVersion: 21, endian: 'little', ordering: 'id_preserved',
      position: { kind: 'aabb-u16x3', bits: 16 },
      orientation: { kind: 'smallest-three-u48', componentBits: 15, measuredMaxAngleErrorRad: 0.001, meetsGate2Line: true },
      velocity: { kind: 'f16x3' },
      scalars: [{ name: 's0', kind: 'u16' }],
      bytesPerParticle: 20,
      frameTable: [{ aabbMin: [0, 0, 0], aabbMax: [1, 1, 1], scalarRanges: [[0, 1]] }],
    },
  };
  return Object.assign(m, overrides);
}
const binary = new Uint8Array(20);
for (let i = 0; i < binary.length; i++) binary[i] = (i * 7 + 3) & 0xff;

// Baseline: consistent manifest round-trips.
{
  const manifest = makeManifest();
  const chunks = M.writeBakeV21Chunks(manifest, binary.buffer, 1);
  const r = M.readBakeV21Chunk(chunks[0]);
  ok('chunk reads back', r.ok === true);
  const logical = r.chunk.frameLogicalBytes(0, manifest);
  ok('frame byte-identical', logical.length === 20 && logical.every((b, i) => b === binary[i]));

  // MED-2a: same padded total, different orientation profile
  // (u32 instead of u48) — only the profile check refuses.
  const badProfile = makeManifest();
  badProfile.orientation = { encoding: 'smallest-three-u32' };
  badProfile.encoding.orientation = { kind: 'smallest-three-u32', componentBits: 15, measuredMaxAngleErrorRad: 0.001, meetsGate2Line: true };
  throws('orientation profile mismatch refused', () => r.chunk.frameLogicalBytes(0, badProfile), 'orientation プロファイル');

  // MED-2b: same padded total and profile, different channel
  // set (velocity dropped, a second scalar added) — only the
  // mask check refuses.
  const badMask = makeManifest();
  badMask.encoding.velocity = null;
  badMask.encoding.scalars = [{ name: 's0', kind: 'u16' }, { name: 's1', kind: 'u16' }];
  throws('channel mask mismatch refused', () => r.chunk.frameLogicalBytes(0, badMask), 'チャンネル構成');
}

// MED-3a: bytesPerParticle disagrees with the block layout.
{
  const manifest = makeManifest();
  manifest.encoding.bytesPerParticle = 22;
  const big = new Uint8Array(22);
  throws('writer refuses block-total mismatch', () => M.writeBakeV21Chunks(manifest, big.buffer, 1), 'ブロック構成の合計');
}
// MED-3b: frameTable shorter than frameCount.
{
  const manifest = makeManifest();
  manifest.frameCount = 2;
  const big = new Uint8Array(40);
  throws('writer refuses short frameTable', () => M.writeBakeV21Chunks(manifest, big.buffer, 1), 'frameTable');
}

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);

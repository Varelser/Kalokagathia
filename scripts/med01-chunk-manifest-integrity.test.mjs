// med01-chunk-manifest-integrity.test.mjs — MED-01 (REVIEW_S2 #10):
// frameLogicalBytes must refuse a manifest that disagrees with the
// chunk instead of returning truncated / zero-filled bytes, and the
// orientation declaration must resolve from a single source.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const entry = join(process.cwd(), 'scripts/.med01-entry.ts');
fs.writeFileSync(entry, `
export { writeBakeV21Chunks, readBakeV21Chunk, bakeV21FrameBlockSizes, bakeV21ChunkOrientationKind } from ${JSON.stringify(join(process.cwd(), 'lib/bakeV21Chunks.ts'))};
`);
const out = join(process.cwd(), 'scripts/.med01-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);
fs.unlinkSync(entry); fs.unlinkSync(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const throws = (name, fn, part) => {
  try { fn(); fail++; console.log('FAIL (no throw)', name); }
  catch (e) { ok(name, String(e && e.message).includes(part)); }
};

// Synthetic manifest: stored=4, orientation u48 (6B), velocity on,
// 1 scalar -> bytesPerParticle = 6+6+6+2 = 20.
function makeManifest() {
  return {
    format: 'statecache-manifest-v2', version: 2, formatVersion: 21,
    fps: 60, count: 4, texSize: 2, frameCount: 2, startFrame: 0,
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
      frameTable: [0, 1].map(() => ({
        aabbMin: [0, 0, 0], aabbMax: [1, 1, 1], scalarRanges: [[0, 1]],
      })),
    },
  };
}
const manifest = makeManifest();
const binary = new Uint8Array(20 * 4 * 2);
for (let i = 0; i < binary.length; i++) binary[i] = (i * 7 + 3) & 0xff;
const chunks = M.writeBakeV21Chunks(manifest, binary.buffer, 2);
ok('one chunk written', chunks.length === 1);
const r = M.readBakeV21Chunk(chunks[0]);
ok('chunk reads back', r.ok === true);

// Consistent manifest: byte-identical reassembly.
for (let j = 0; j < 2; j++) {
  const logical = r.chunk.frameLogicalBytes(j, manifest);
  const expect = binary.subarray(j * 80, (j + 1) * 80);
  ok(`frame ${j} byte-identical`, logical.length === expect.length && logical.every((b, i) => b === expect[i]));
}

// Tampered: validCount disagrees with the chunk entry.
const badCount = makeManifest(); badCount.validCount = 3;
throws('validCount mismatch refused', () => r.chunk.frameLogicalBytes(0, badCount), '粒子数');

// Tampered: an extra scalar changes the block layout / padded total.
const badLayout = makeManifest(); badLayout.encoding.scalars.push({ name: 's1', kind: 'u16' });
throws('block layout mismatch refused', () => r.chunk.frameLogicalBytes(0, badLayout), 'ブロック構成');

// Tampered: orientation dropped on the top level only.
const badOri = makeManifest(); badOri.orientation = null;
throws('orientation split (top null) refused', () => r.chunk.frameLogicalBytes(0, badOri), 'orientation');

// Tampered: orientation kind disagrees between the two spellings.
const badKind = makeManifest(); badKind.orientation = { encoding: 'smallest-three-u32' };
throws('orientation kind mismatch refused', () => M.bakeV21FrameBlockSizes(badKind), 'orientation');

// Resolver: consistent manifests resolve; no-orientation resolves null.
ok('resolver u48', M.bakeV21ChunkOrientationKind(manifest) === 'smallest-three-u48');
const noOri = makeManifest(); noOri.orientation = null; noOri.encoding.orientation = null;
ok('resolver null', M.bakeV21ChunkOrientationKind(noOri) === null);
ok('block sizes no-orientation', JSON.stringify(M.bakeV21FrameBlockSizes(noOri)) === JSON.stringify([24, 24, 8]));

console.log(`med01-chunk-manifest-integrity: ${pass} passed, ${fail} failed`);
console.log(fail === 0 ? 'ALL PASS' : 'FAILURES PRESENT');
process.exit(fail === 0 ? 0 : 1);

// Candidate 34 open point 1: how does the CURRENT v2.1 manifest
// parser (parseBakeV21Manifest) treat an unknown encoding?
//   - unknown VALUES in known fields (codecVersion, position.kind,
//     velocity.kind, ordering, ...)
//   - unknown EXTRA fields (a Plan-A style marker added inside the
//     encoding block / position object / top level, leaving every
//     known field at its current value)
// And the downstream consequence: if a self-consistent "new format"
// file (marker field added, frameHashes recomputed over the stored
// bytes exactly as the v2.1 hash discipline prescribes) reaches the
// current decoder, is it refused, or silently misread?
//
// Run on mini: node scripts/c34-openpoints-parser.mjs [manifestPath]
// The lib bundled here is the product code (sha256 verified against
// the VM canonical tree before the run).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = process.argv[2]
  ?? join(process.env.HOME, 'fix-work/c34-realdata/on-v21/monosphere-state-cache.json');

const BUNDLE = join(ROOT, 'scripts', `.c34openpoints-bundle-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `
      export * from './lib/gpgpuStateCacheV21.ts';
      export * from './lib/gpgpuStateCacheV21Delta.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  parseBakeV21Manifest, assembleBakeV21, decodeBakeV21, fnv1aBytes,
  encodeBakeV21DeltaFrames,
} = lib;

const show = (label, res) => {
  if (res.kind) console.log(`${label}: kind=${res.kind}${res.kind === 'error' ? ` error="${res.error}"` : ''}`);
  else console.log(`${label}: ok=${res.ok}${res.ok ? '' : ` error="${res.error}"`}`);
  return res;
};

/* ---------- part 1: manifest variants (real on-v21 manifest) --- */
console.log('===== part 1: parseBakeV21Manifest on variants of the real on-v21 manifest =====');
const realText = readFileSync(MANIFEST_PATH, 'utf8');
const real = JSON.parse(realText);
const variant = (label, mutate) => {
  const m = JSON.parse(realText);
  mutate(m);
  return show(label, parseBakeV21Manifest(JSON.stringify(m)));
};

show('A0 baseline (unmodified)', parseBakeV21Manifest(realText));
variant('A1 encoding += unknown field "frameCoding":"delta-leb128-v1"', (m) => { m.encoding.frameCoding = 'delta-leb128-v1'; });
variant('A2 encoding.position += unknown field "coding":"delta"', (m) => { m.encoding.position.coding = 'delta'; });
variant('A3 encoding += unknown object "delta":{"version":1,"keyframeEvery":60}', (m) => { m.encoding.delta = { version: 1, keyframeEvery: 60 }; });
variant('A4 top level += unknown field "deltaCoding":true', (m) => { m.deltaCoding = true; });
variant('B1 position.kind = "aabb-u16x3-delta" (unknown value)', (m) => { m.encoding.position.kind = 'aabb-u16x3-delta'; });
variant('B2 velocity.kind = "f16x3-delta" (unknown value)', (m) => { if (m.encoding.velocity) m.encoding.velocity.kind = 'f16x3-delta'; });
variant('B3 codecVersion = 2 (unknown value)', (m) => { m.encoding.codecVersion = 2; });
variant('B4 ordering = "id_preserved_delta" (unknown value)', (m) => { m.encoding.ordering = 'id_preserved_delta'; });
variant('B5 endian = "big" (unknown value)', (m) => { m.encoding.endian = 'big'; });
variant('C1 encoding block removed entirely', (m) => { delete m.encoding; });
console.log(`(real manifest: formatVersion=${real.formatVersion} codecVersion=${real.encoding.codecVersion} position.kind=${real.encoding.position.kind} velocity.kind=${real.encoding.velocity?.kind} ordering=${real.encoding.ordering} bytesPerParticle=${real.encoding.bytesPerParticle} frames=${real.frameCount})`);

/* ---------- part 2: downstream consequence (crafted) ----------- */
console.log('\n===== part 2: what the current decoder does with a self-consistent delta-marked file =====');
// Small synthetic bake, no orientation / no scalars (bpp = 12).
const TEX = 32; const FRAMES = 30; const COUNT = TEX * TEX;
const frames = [];
for (let f = 0; f < FRAMES; f++) {
  const positions = new Float32Array(COUNT * 3);
  const velocities = new Float32Array(COUNT * 3);
  for (let i = 0; i < COUNT; i++) {
    positions[i * 3] = Math.sin(i * 0.01 + f * 0.05) * 40;
    positions[i * 3 + 1] = Math.cos(i * 0.013 + f * 0.04) * 25;
    positions[i * 3 + 2] = Math.sin(i * 0.007 + f * 0.03) * 40;
    velocities[i * 3] = 1.5; velocities[i * 3 + 1] = 0.5; velocities[i * 3 + 2] = -1.0;
  }
  frames.push({ positions, velocities });
}
const assembled = assembleBakeV21({
  fps: 60, texSize: TEX, frames, ordering: 'id_preserved',
  provenance: { settingsHash: 'openpoints', seed: 7, generator: 'monosphere', generatorVersion: 'openpoints-probe' },
});
if (!assembled.ok) { console.log(`assemble failed: ${assembled.error}`); process.exit(1); }
const { manifest, binary } = assembled;
const stored = manifest.validCount ?? manifest.count;
const bpp = manifest.encoding.bytesPerParticle;
const frameBytes = bpp * stored;
const truth = decodeBakeV21(manifest, binary);
console.log(`synthetic bake: stored=${stored} bpp=${bpp} frameBytes=${frameBytes} truth decode ok=${truth.ok}`);

// Extract integer sequences (pos block then vel block; no ori/scalars).
const src = new Uint8Array(binary);
const seq = [];
for (let f = 0; f < FRAMES; f++) {
  const off = f * frameBytes;
  const posSlice = src.slice(off, off + stored * 6);
  const velSlice = src.slice(off + stored * 6, off + stored * 12);
  seq.push({
    stored,
    positions: new Uint16Array(posSlice.buffer, 0, stored * 3),
    velocities: new Uint16Array(velSlice.buffer, 0, stored * 3),
  });
}
const enc = encodeBakeV21DeltaFrames(seq);
if (!enc.ok) { console.log(`delta encode failed: ${enc.error}`); process.exit(1); }
console.log(`delta stream: ${enc.bytes.byteLength}B (absolute ${enc.absoluteBytes}B) keyframes=${enc.keyframes} deltaFrames=${enc.deltaFrames}`);

// Split the V21D stream into per-frame payloads (14B header, then
// per frame: type u8, stored u32, payloadLength u32, payload).
const payloads = [];
{
  let o = 14;
  const dv = new DataView(enc.bytes.buffer, enc.bytes.byteOffset, enc.bytes.byteLength);
  for (let f = 0; f < FRAMES; f++) {
    const len = dv.getUint32(o + 5, true);
    payloads.push(enc.bytes.subarray(o + 9, o + 9 + len));
    o += 9 + len;
  }
}

// Craft 1 (fixed-length slots): each frame keeps the old fixed
// length; the delta payload sits at the head of the frame and the
// rest is zero-filled. Manifest gains ONLY the ignored marker
// field; frameHashes are recomputed over the crafted stored bytes
// (the v2.1 discipline: FNV over the stored frame bytes).
const crafted = new Uint8Array(frameBytes * FRAMES);
for (let f = 0; f < FRAMES; f++) crafted.set(payloads[f], f * frameBytes);
const craftedManifest = JSON.parse(JSON.stringify(manifest));
craftedManifest.encoding.frameCoding = 'delta-leb128-v1';
craftedManifest.frameHashes = [];
for (let f = 0; f < FRAMES; f++) {
  craftedManifest.frameHashes.push(fnv1aBytes(crafted.subarray(f * frameBytes, (f + 1) * frameBytes)));
}
show('D1 parse of crafted manifest (marker field only)', parseBakeV21Manifest(JSON.stringify(craftedManifest)));
const decCraft = decodeBakeV21(craftedManifest, crafted.buffer);
console.log(`D1 decodeBakeV21 on crafted bytes: ok=${decCraft.ok}${decCraft.ok ? '' : ` error="${decCraft.error}"`}`);
if (decCraft.ok && truth.ok) {
  let wrongFrames = 0; let wrongWords = 0;
  for (let f = 0; f < FRAMES; f++) {
    let bad = 0;
    for (let i = 0; i < stored * 3; i++) if (!Object.is(decCraft.decoded.positions[f][i], truth.decoded.positions[f][i])) bad++;
    if (bad > 0) { wrongFrames++; wrongWords += bad; }
  }
  console.log(`D1 position comparison vs truth: ${wrongFrames}/${FRAMES} frames differ, ${wrongWords} words differ (frame 0 is a KEY frame)`);
}

// Craft 2 (variable length, as a real Plan-A stream would be):
// frames stored at their natural delta lengths; total length no
// longer equals frameBytes * frameCount.
let varLen = 0; for (const p of payloads) varLen += p.byteLength;
const varBytes = new Uint8Array(varLen);
{ let o = 0; for (const p of payloads) { varBytes.set(p, o); o += p.byteLength; } }
const decVar = decodeBakeV21(craftedManifest, varBytes.buffer);
console.log(`D2 decodeBakeV21 on variable-length bytes (${varLen}B vs expected ${frameBytes * FRAMES}B): ok=${decVar.ok}${decVar.ok ? '' : ` error="${decVar.error}"`}`);
console.log('done');

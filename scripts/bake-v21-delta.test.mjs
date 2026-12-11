// Bake v2.1 delta layer (candidate 34 residual) tests:
// frame-to-frame delta + variable-length encoding over the
// QUANTIZED INTEGER sequences of the id_preserved channels
// (position aabb-u16x3 codes, velocity f16 bit patterns).
//   A. Round-trip exactness through a REAL assembled v2.1
//      bake: the integer sequences extracted from the stored
//      bytes must come back word-for-word identical, and the
//      floats decoded from the recovered integers must be
//      bit-identical to the floats decoded from the original
//      stored bytes (the delta layer adds zero error).
//   B. Capacity ratio, measured: delta stream bytes vs the
//      absolute (v2.1 stored) channel bytes, on representative
//      smooth bake sequences; plus the never-much-worse
//      property on adversarial (teleporting) data, where the
//      encoder must fall back to KEY frames.
//   C. Keyframe discipline: stored-count changes and caller
//      correspondence breaks land as KEY frames, decoding
//      stays exact, and mislabelled DELTA frames are refused
//      by the decoder.
//   D. Channel-shape discipline: no-velocity bakes round-trip;
//      a stream whose channel set changes mid-sequence is
//      refused at encode time.
//   E. Extreme deltas (full-range u16 jumps, zero deltas)
//      round-trip exactly at the raw integer level.
// Run: node scripts/bake-v21-delta.test.mjs
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
// Deterministic PRNG (mulberry32) — same seed, same numbers.
const rng = (seed) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const BUNDLE = join(ROOT, 'scripts', `.bakev21delta-bundle-${process.pid}.mjs`);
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
  assembleBakeV21, decodeBakeV21, decodePositionsAabbU16,
  encodeBakeV21DeltaFrames, decodeBakeV21DeltaFrames,
} = lib;
const PROV = { settingsHash: 'scene-hash-v21delta', seed: 11, generator: 'monosphere', generatorVersion: 'v21-delta-test' };

const wordsEqual = (a, b) => {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};
const floatsBitEqual = (a, b) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
};

/** Smooth flowing bake: particles advected by a slow vortex
 *  field with a constant drift (velocity components keep a
 *  steady sign, as in a flowing bake). Deterministic. */
function makeSmoothFrames(texSize, frameCount, seed) {
  const rand = rng(seed);
  const count = texSize * texSize;
  const base = new Float32Array(count * 3);
  const phase = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    base[i * 3] = (rand() - 0.5) * 90;
    base[i * 3 + 1] = (rand() - 0.5) * 60;
    base[i * 3 + 2] = (rand() - 0.5) * 90;
    phase[i * 3] = rand() * Math.PI * 2;
    phase[i * 3 + 1] = rand() * Math.PI * 2;
    phase[i * 3 + 2] = rand() * Math.PI * 2;
  }
  const frames = [];
  for (let f = 0; f < frameCount; f++) {
    const t = f / 60;
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const px = base[i * 3] + 6 * Math.sin(0.31 * t + phase[i * 3]);
      const py = base[i * 3 + 1] + 4 * Math.sin(0.23 * t + phase[i * 3 + 1]);
      const pz = base[i * 3 + 2] + 6 * Math.cos(0.27 * t + phase[i * 3 + 2]);
      positions[i * 3] = px; positions[i * 3 + 1] = py; positions[i * 3 + 2] = pz;
      velocities[i * 3] = 1.9 * Math.cos(0.31 * t + phase[i * 3]) + 2.5;
      velocities[i * 3 + 1] = 0.92 * Math.cos(0.23 * t + phase[i * 3 + 1]) + 1.4;
      velocities[i * 3 + 2] = -1.62 * Math.sin(0.27 * t + phase[i * 3 + 2]) - 2.2;
    }
    frames.push({ positions, velocities });
  }
  return frames;
}

/** Extract the per-frame quantized integer channel sequences
 *  (position words, then velocity words) from an assembled
 *  v2.1 binary with no orientation and no scalar channels. */
function extractChannelWords(manifest, binary) {
  const stored = manifest.validCount ?? manifest.count;
  const bpp = manifest.encoding.bytesPerParticle;
  const view = new DataView(binary);
  const out = [];
  for (let f = 0; f < manifest.frameCount; f++) {
    const off = f * bpp * stored;
    const positions = new Uint16Array(stored * 3);
    const velocities = new Uint16Array(stored * 3);
    for (let i = 0; i < stored * 3; i++) positions[i] = view.getUint16(off + i * 2, true);
    for (let i = 0; i < stored * 3; i++) velocities[i] = view.getUint16(off + stored * 6 + i * 2, true);
    out.push({ stored, positions, velocities });
  }
  return out;
}

/* ============ A. exactness through a real v2.1 bake ======= */
{
  const TEX = 32; const FRAMES = 120;
  const frames = makeSmoothFrames(TEX, FRAMES, 101);
  const assembled = assembleBakeV21({
    fps: 60, texSize: TEX, frames, ordering: 'id_preserved', provenance: PROV,
  });
  check('A: assembleBakeV21 (id_preserved) succeeds', assembled.ok, assembled.ok ? '' : assembled.error);
  if (assembled.ok) {
    const { manifest, binary } = assembled;
    check('A: bytesPerParticle is 12 (pos 6 + vel 6, no ori/scalars)',
      manifest.encoding.bytesPerParticle === 12, String(manifest.encoding.bytesPerParticle));
    const seq = extractChannelWords(manifest, binary);
    const enc = encodeBakeV21DeltaFrames(seq);
    check('A: delta encode succeeds', enc.ok, enc.ok ? '' : enc.error);
    if (enc.ok) {
      const dec = decodeBakeV21DeltaFrames(enc.bytes);
      check('A: delta decode succeeds', dec.ok, dec.ok ? '' : dec.error);
      if (dec.ok) {
        let allWords = dec.frames.length === seq.length;
        for (let f = 0; f < seq.length && allWords; f++) {
          allWords = dec.frames[f].stored === seq[f].stored
            && wordsEqual(dec.frames[f].positions, seq[f].positions)
            && wordsEqual(dec.frames[f].velocities, seq[f].velocities);
        }
        check('A: recovered integer sequences are word-for-word identical', allWords);
        // Float level: decode positions from recovered integers
        // and compare bitwise with the direct v2.1 decode.
        const direct = decodeBakeV21(manifest, binary);
        check('A: direct v2.1 decode succeeds', direct.ok, direct.ok ? '' : direct.error);
        if (direct.ok) {
          let floatsOk = true;
          for (let f = 0; f < FRAMES && floatsOk; f++) {
            const table = manifest.encoding.frameTable[f];
            const rec = decodePositionsAabbU16(
              { aabbMin: table.aabbMin, aabbMax: table.aabbMax, data: dec.frames[f].positions },
              seq[f].stored,
            );
            floatsOk = floatsBitEqual(rec, direct.decoded.positions[f]);
          }
          check('A: positions decoded from recovered integers are bit-identical to the v2.1 decode', floatsOk);
        }
        console.log(`  [A] frames=${FRAMES} keyframes=${enc.keyframes} deltaFrames=${enc.deltaFrames} `
          + `absolute=${enc.absoluteBytes}B delta=${enc.bytes.byteLength}B ratio=${(enc.bytes.byteLength / enc.absoluteBytes).toFixed(4)}`);
      }
    }
  }
}

/* ============ B. capacity ratio (measured) ================ */
{
  const cases = [
    { tex: 32, frames: 120, seed: 202, label: 'B1 tex32 x120' },
    { tex: 64, frames: 240, seed: 303, label: 'B2 tex64 x240' },
  ];
  for (const c of cases) {
    const frames = makeSmoothFrames(c.tex, c.frames, c.seed);
    const assembled = assembleBakeV21({
      fps: 60, texSize: c.tex, frames, ordering: 'id_preserved', provenance: PROV,
    });
    check(`${c.label}: assemble succeeds`, assembled.ok, assembled.ok ? '' : assembled.error);
    if (!assembled.ok) continue;
    const seq = extractChannelWords(assembled.manifest, assembled.binary);
    const enc = encodeBakeV21DeltaFrames(seq);
    check(`${c.label}: delta encode succeeds`, enc.ok, enc.ok ? '' : enc.error);
    if (!enc.ok) continue;
    const ratio = enc.bytes.byteLength / enc.absoluteBytes;
    console.log(`  [${c.label}] absolute=${enc.absoluteBytes}B delta=${enc.bytes.byteLength}B `
      + `ratio=${ratio.toFixed(4)} keyframes=${enc.keyframes}/${c.frames}`);
    check(`${c.label}: delta stream is smaller than the absolute form`, ratio < 0.9, `ratio=${ratio}`);
    const dec = decodeBakeV21DeltaFrames(enc.bytes);
    let exact = dec.ok && dec.frames.length === seq.length;
    if (exact) {
      for (let f = 0; f < seq.length; f++) {
        if (!wordsEqual(dec.frames[f].positions, seq[f].positions)
          || !wordsEqual(dec.frames[f].velocities, seq[f].velocities)) { exact = false; break; }
      }
    }
    check(`${c.label}: round-trip is word-exact`, exact);
  }
  // Adversarial: teleporting particles (no frame-to-frame
  // coherence). Deltas are full-range; the encoder must fall
  // back to KEY frames and stay essentially at the absolute
  // size (plus the fixed per-frame headers), never blow up.
  {
    const rand = rng(404);
    const stored = 512; const FRAMES = 30;
    const seq = [];
    for (let f = 0; f < FRAMES; f++) {
      const positions = new Uint16Array(stored * 3);
      const velocities = new Uint16Array(stored * 3);
      for (let i = 0; i < stored * 3; i++) {
        positions[i] = Math.floor(rand() * 65536);
        velocities[i] = Math.floor(rand() * 65536);
      }
      seq.push({ stored, positions, velocities });
    }
    const enc = encodeBakeV21DeltaFrames(seq);
    check('B3 teleport: encode succeeds', enc.ok, enc.ok ? '' : enc.error);
    if (enc.ok) {
      const overhead = enc.bytes.byteLength - enc.absoluteBytes;
      console.log(`  [B3 teleport] absolute=${enc.absoluteBytes}B delta=${enc.bytes.byteLength}B `
        + `overhead=${overhead}B keyframes=${enc.keyframes}/${FRAMES}`);
      check('B3 teleport: every frame fell back to KEY', enc.keyframes === FRAMES, `keyframes=${enc.keyframes}`);
      check('B3 teleport: overhead is only the stream + frame headers',
        overhead === 14 + FRAMES * 9, `overhead=${overhead}`);
      const dec = decodeBakeV21DeltaFrames(enc.bytes);
      let exact = dec.ok;
      if (exact) {
        for (let f = 0; f < FRAMES; f++) {
          if (!wordsEqual(dec.frames[f].positions, seq[f].positions)
            || !wordsEqual(dec.frames[f].velocities, seq[f].velocities)) { exact = false; break; }
        }
      }
      check('B3 teleport: round-trip is word-exact', exact);
    }
  }
}

/* ============ C. keyframe discipline ====================== */
{
  const rand = rng(505);
  // Small integer walks: correspondence holds inside a run.
  const walk = (prev, stored) => {
    const positions = new Uint16Array(stored * 3);
    const velocities = new Uint16Array(stored * 3);
    for (let i = 0; i < stored * 3; i++) {
      const p = prev && prev.positions.length === stored * 3 ? prev.positions[i] : Math.floor(rand() * 65536);
      const v = prev && prev.velocities.length === stored * 3 ? prev.velocities[i] : Math.floor(rand() * 65536);
      positions[i] = Math.min(65535, Math.max(0, p + Math.floor(rand() * 17) - 8));
      velocities[i] = Math.min(65535, Math.max(0, v + Math.floor(rand() * 17) - 8));
    }
    return { stored, positions, velocities };
  };
  const seq = [];
  let prev = null;
  const storedPlan = [256, 256, 256, 256, 256, 200, 200, 200, 200, 200, 256, 256];
  for (let f = 0; f < storedPlan.length; f++) {
    const frame = walk(prev, storedPlan[f]);
    if (f === 8) frame.breakCorrespondence = true; // same stored, caller-known break
    seq.push(frame);
    prev = frame;
  }
  const enc = encodeBakeV21DeltaFrames(seq);
  check('C: encode succeeds', enc.ok, enc.ok ? '' : enc.error);
  if (enc.ok) {
    const dec = decodeBakeV21DeltaFrames(enc.bytes);
    check('C: decode succeeds', dec.ok, dec.ok ? '' : dec.error);
    if (dec.ok) {
      const expectedKey = new Set([0, 5, 8, 10]); // first, stored 256->200, break, stored 200->256
      let keyOk = true;
      let exact = true;
      for (let f = 0; f < seq.length; f++) {
        if (dec.frames[f].keyframe !== expectedKey.has(f)) keyOk = false;
        if (!wordsEqual(dec.frames[f].positions, seq[f].positions)
          || !wordsEqual(dec.frames[f].velocities, seq[f].velocities)) exact = false;
      }
      check('C: KEY frames land exactly on first / stored-change / break frames', keyOk,
        `flags=${dec.frames.map((d) => (d.keyframe ? 'K' : '.')).join('')}`);
      check('C: round-trip is word-exact across keyframe boundaries', exact);
    }
    // Decoder refusal 1: frame 0 mislabelled as DELTA.
    {
      const bad = Uint8Array.from(enc.bytes);
      bad[14] = 1; // frame 0 type: KEY -> DELTA
      const decBad = decodeBakeV21DeltaFrames(bad);
      check('C: decoder refuses a leading DELTA frame', !decBad.ok);
    }
    // Decoder refusal 2: a DELTA frame whose stored field was
    // tampered to differ from the previous frame.
    {
      const bad = Uint8Array.from(enc.bytes);
      const dv = new DataView(bad.buffer, bad.byteOffset, bad.byteLength);
      const frame0Payload = dv.getUint32(14 + 5, true);
      const frame1Header = 14 + 9 + frame0Payload;
      check('C: frame 1 is DELTA in the untampered stream', bad[frame1Header] === 1, `type=${bad[frame1Header]}`);
      dv.setUint32(frame1Header + 1, storedPlan[1] + 1, true);
      const decBad = decodeBakeV21DeltaFrames(bad);
      check('C: decoder refuses a DELTA frame with mismatched stored', !decBad.ok);
    }
  }
}

/* ============ D. channel-shape discipline ================= */
{
  const rand = rng(606);
  const mk = (stored, withVel) => {
    const positions = new Uint16Array(stored * 3);
    for (let i = 0; i < stored * 3; i++) positions[i] = Math.floor(rand() * 65536);
    let velocities = null;
    if (withVel) {
      velocities = new Uint16Array(stored * 3);
      for (let i = 0; i < stored * 3; i++) velocities[i] = Math.floor(rand() * 65536);
    }
    return { stored, positions, velocities };
  };
  const noVel = [mk(128, false), mk(128, false), mk(128, false)];
  // Give frames 1..2 small deltas so they encode as DELTA.
  for (let f = 1; f < 3; f++) {
    for (let i = 0; i < 128 * 3; i++) {
      noVel[f].positions[i] = Math.min(65535, Math.max(0, noVel[f - 1].positions[i] + (i % 5) - 2));
    }
  }
  const enc = encodeBakeV21DeltaFrames(noVel);
  check('D: no-velocity encode succeeds', enc.ok, enc.ok ? '' : enc.error);
  if (enc.ok) {
    const dec = decodeBakeV21DeltaFrames(enc.bytes);
    let exact = dec.ok;
    if (exact) {
      for (let f = 0; f < 3; f++) {
        if (dec.frames[f].velocities !== null
          || !wordsEqual(dec.frames[f].positions, noVel[f].positions)) exact = false;
      }
    }
    check('D: no-velocity round-trip is word-exact and stays velocity-less', exact);
  }
  const mixed = encodeBakeV21DeltaFrames([mk(64, false), mk(64, true)]);
  check('D: a mid-sequence channel-set change is refused at encode time', !mixed.ok);
  const empty = encodeBakeV21DeltaFrames([]);
  check('D: an empty sequence is refused', !empty.ok);
  const badLen = encodeBakeV21DeltaFrames([{ stored: 4, positions: new Uint16Array(5), velocities: null }]);
  check('D: a length-mismatched channel is refused', !badLen.ok);
}

/* ============ E. extreme deltas at the raw level ========== */
{
  const stored = 64;
  const pattern = (fn) => {
    const positions = new Uint16Array(stored * 3);
    const velocities = new Uint16Array(stored * 3);
    for (let i = 0; i < stored * 3; i++) { positions[i] = fn(i); velocities[i] = fn(i + 7); }
    return { stored, positions, velocities };
  };
  const lo = pattern((i) => (i % 2 === 0 ? 0 : 65535));
  const hi = pattern((i) => (i % 2 === 0 ? 65535 : 0)); // full-range jumps vs lo
  const same = pattern((i) => (i % 2 === 0 ? 65535 : 0)); // zero deltas vs hi
  const enc = encodeBakeV21DeltaFrames([lo, hi, same]);
  check('E: encode succeeds', enc.ok, enc.ok ? '' : enc.error);
  if (enc.ok) {
    const dec = decodeBakeV21DeltaFrames(enc.bytes);
    let exact = dec.ok;
    if (exact) {
      const src = [lo, hi, same];
      for (let f = 0; f < 3; f++) {
        if (!wordsEqual(dec.frames[f].positions, src[f].positions)
          || !wordsEqual(dec.frames[f].velocities, src[f].velocities)) exact = false;
      }
    }
    check('E: full-range jumps and zero deltas round-trip exactly', exact);
    console.log(`  [E] keyframes=${enc.keyframes} deltaFrames=${enc.deltaFrames} bytes=${enc.bytes.byteLength} absolute=${enc.absoluteBytes}`);
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

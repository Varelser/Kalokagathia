// bench-harness.mjs — Phase DA1: frame-time bench run records.
//
// Turns a list of frame-time samples (ms) into one self-describing "run
// record" JSON: distribution stats (mean/p50/p95/p99/max), cliff ratios
// (p99/mean, p99/p50 — how bad the tail is versus the typical frame), a
// state hash (SHA-256 over the canonicalised config/preset JSON, so two
// runs are comparable only when the fingerprinted state matches), and
// environment metadata (timestamp, app version, node, platform).
//
// Samples can come from an external JSON file (the future hook for real
// browser measurement: capture frame times in the page, dump them as
// JSON, feed them here) or be generated deterministically in-process.
//
// Usage:
//   node scripts/bench-harness.mjs [--samples <file.json>]
//                                  [--state <file.json>]
//                                  [--frames <n>] [--seed <n>]
//                                  [--label <text>] [--env-extra <file.json>]
//                                  [--warmup-frames <n>] [--warmup-ms <ms>]
//                                  [--out <file.json>]
//
// --samples file format: a JSON array of numbers, or an object with a
//   "samples" or "frames" array of numbers.
// With no --samples, samples are generated (seeded, reproducible).
// Stdout is the run record JSON. Exit code 0 on success, 1 on bad input.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { platform, arch, release, cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, basename } from 'node:path';

// ---------------------------------------------------------------------------
// Canonicalisation + state hash
// ---------------------------------------------------------------------------

// Deep-canonicalise a JSON value: object keys sorted recursively, arrays
// kept in order, undefined dropped (mirrors JSON.stringify semantics).
export function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : canonicalize(item)));
  }
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const v = value[key];
      if (v === undefined) continue;
      out[key] = canonicalize(v);
    }
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

// SHA-256 hex fingerprint of any JSON-serialisable state.
export function stateHash(value) {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------
// Frame-time statistics
// ---------------------------------------------------------------------------

// Percentile as a discrete rank — the shared definition with the
// in-product bench (lib/benchPack.ts) and the contamination guard:
// sorted[min(n-1, floor(p/100 * n))]. p99 in particular is an actual
// observed frame, never an interpolation between two frames, so the
// same samples yield the same p99 in every tool.
export function percentile(sorted, p) {
  if (sorted.length === 0) return NaN;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

const round4 = (n) => Math.round(n * 10000) / 10000;

export function computeStats(samples, warmupOptions = {}) {
  const { samples: kept, warmup } = applyWarmupDiscard(samples, warmupOptions);
  const clean = kept.filter((n) => typeof n === 'number' && Number.isFinite(n) && n > 0);
  if (clean.length === 0) {
    throw new Error('no positive finite numeric samples');
  }
  // Dropped samples are reported, not silently swallowed: count is
  // the number actually measured, inputCount what was handed in.
  // dropped counts only the non-finite / non-positive samples
  // inside the measured interval (after the warmup discard); a
  // non-finite or non-positive sample inside the discarded head is
  // accounted in warmup.discardedFrames, so
  // the identity inputCount = count + dropped +
  // warmup.discardedFrames holds. With no warmup requested the
  // values are exactly the pre-warmup ones.
  const dropped = kept.length - clean.length;
  const sorted = [...clean].sort((a, b) => a - b);
  const sum = clean.reduce((acc, n) => acc + n, 0);
  const mean = sum / clean.length;
  const p50 = percentile(sorted, 50);
  const p95 = percentile(sorted, 95);
  const p99 = percentile(sorted, 99);
  const max = sorted[sorted.length - 1];
  const min = sorted[0];
  return {
    count: clean.length,
    inputCount: samples.length,
    dropped,
    warmup,
    frameMs: {
      mean: round4(mean),
      p50: round4(p50),
      p95: round4(p95),
      p99: round4(p99),
      max: round4(max),
      min: round4(min),
    },
    // Cliff ratios: 1.0 = perfectly flat; large values mean the tail
    // (hitches/stalls) dominates over the typical frame cost.
    cliff: {
      p99OverMean: mean > 0 ? round4(p99 / mean) : null,
      p99OverP50: p50 > 0 ? round4(p99 / p50) : null,
      maxOverMean: mean > 0 ? round4(max / mean) : null,
    },
    approxFpsFromMean: mean > 0 ? round4(1000 / mean) : null,
  };
}

// ---------------------------------------------------------------------------
// Setup-period (warmup) discard
// ---------------------------------------------------------------------------

// Discard the setup-period head of a sample list before statistics
// (REVIEW2B-S7-E3). The product's bench discipline measures p99 only
// after the load-time setup accumulation has been thrown away; this
// harness previously had no way to drop that head, so a raw sample
// list starting at page load recorded the setup period's heavy
// frames as if they were steady state. Two forms: a fixed number of
// leading frames (warmupFrames), or the leading frames covering the
// first warmupMs milliseconds of accumulated frame time (warmupMs).
// The request is validated strictly - the two forms are mutually
// exclusive, and a discard that would erase every sample is an
// error, never a silent reinterpretation: run records are audit
// material, so what was discarded must be exactly what was asked
// for. In the ms form a non-finite sample counts as a discarded
// frame but adds no time (it has no duration to accumulate).
export function applyWarmupDiscard(samples, { warmupFrames = 0, warmupMs = 0 } = {}) {
  const requestedFrames = warmupFrames ?? 0;
  const requestedMs = warmupMs ?? 0;
  if (!Number.isInteger(requestedFrames) || requestedFrames < 0) {
    throw new Error(`warmupFrames must be a non-negative integer, got ${warmupFrames}`);
  }
  if (typeof requestedMs !== 'number' || !Number.isFinite(requestedMs) || requestedMs < 0) {
    throw new Error(`warmupMs must be a finite non-negative number, got ${warmupMs}`);
  }
  if (requestedFrames > 0 && requestedMs > 0) {
    throw new Error('warmupFrames and warmupMs are mutually exclusive - specify only one');
  }
  let discardedFrames = 0;
  let discardedMs = 0;
  if (requestedFrames > 0) {
    discardedFrames = Math.min(requestedFrames, samples.length);
    for (let i = 0; i < discardedFrames; i += 1) {
      const v = samples[i];
      if (typeof v === 'number' && Number.isFinite(v)) discardedMs += v;
    }
  } else if (requestedMs > 0) {
    while (discardedFrames < samples.length && discardedMs < requestedMs) {
      const v = samples[discardedFrames];
      discardedFrames += 1;
      if (typeof v === 'number' && Number.isFinite(v)) discardedMs += v;
    }
  }
  if ((requestedFrames > 0 || requestedMs > 0) && discardedFrames >= samples.length) {
    throw new Error(`warmup discard would remove all ${samples.length} samples`);
  }
  return {
    samples: samples.slice(discardedFrames),
    warmup: {
      requestedFrames,
      requestedMs,
      discardedFrames,
      discardedMs: round4(discardedMs),
      setupExcluded: discardedFrames > 0,
    },
  };
}

// ---------------------------------------------------------------------------
// Deterministic sample generation (stand-in until browser capture is wired)
// ---------------------------------------------------------------------------

// mulberry32: tiny seeded PRNG so generated runs are reproducible.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateSamples({
  frames = 300,
  baseMs = 11.7,
  jitterMs = 1.8,
  spikeEvery = 47,
  spikeMs = 14,
  seed = 1,
} = {}) {
  const rand = mulberry32(seed);
  const out = [];
  for (let i = 0; i < frames; i += 1) {
    let ms = baseMs + (rand() * 2 - 1) * jitterMs;
    if (spikeEvery > 0 && i > 0 && i % spikeEvery === 0) {
      ms += spikeMs * (0.5 + rand());
    }
    out.push(round4(Math.max(0.1, ms)));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Run record
// ---------------------------------------------------------------------------

export function appVersion() {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
    return pkg.version ?? null;
  } catch {
    return null;
  }
}

export function buildRunRecord({ samples, samplesSource, state = null, stateSource = null, label = null, envExtra = null, warmupFrames = 0, warmupMs = 0 }) {
  const stats = computeStats(samples, { warmupFrames, warmupMs });
  const record = {
    kind: 'kalokagathia-bench-run',
    schemaVersion: 1,
    label,
    timestamp: new Date().toISOString(),
    env: {
      appVersion: appVersion(),
      node: process.version,
      platform: platform(),
      osRelease: release(),
      arch: arch(),
      cpuCount: cpus().length,
      ...(envExtra && typeof envExtra === 'object' ? envExtra : {}),
    },
    state: state === null
      ? null
      : {
          source: stateSource,
          hash: stateHash(state),
          canonicalBytes: Buffer.byteLength(canonicalJson(state), 'utf8'),
        },
    samples: { source: samplesSource, count: stats.count, inputCount: stats.inputCount, dropped: stats.dropped },
    warmup: stats.warmup,
    frameMs: stats.frameMs,
    cliff: stats.cliff,
    approxFpsFromMean: stats.approxFpsFromMean,
  };
  return record;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args[key] = next;
        i += 1;
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}

function readJsonFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function extractSamples(parsed, path) {
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed?.samples ?? parsed?.frames ?? parsed?.frameTimes;
  if (!Array.isArray(arr)) {
    throw new Error(`${path}: expected a JSON array of numbers, or an object with "samples"/"frames" array`);
  }
  return arr;
}

// Flags that must carry a value. parseArgs yields boolean true for a
// value-less flag; treating that as "not provided" silently fell back
// to generated samples, so a mistyped invocation looked like a real
// measurement. Reject it as bad input instead.
const VALUE_FLAGS = ['samples', 'state', 'env-extra', 'out', 'label', 'frames', 'seed', 'warmup-frames', 'warmup-ms'];

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  for (const key of VALUE_FLAGS) {
    if (args[key] === true) throw new Error(`--${key} requires a value`);
  }

  let samples;
  let samplesSource;
  if (typeof args.samples === 'string') {
    samples = extractSamples(readJsonFile(args.samples), args.samples);
    samplesSource = `file:${basename(args.samples)}`;
  } else {
    const seed = args.seed !== undefined ? Number(args.seed) : 1;
    const frames = args.frames !== undefined ? Number(args.frames) : 300;
    if (!Number.isFinite(seed)) throw new Error(`--seed must be a number, got ${args.seed}`);
    if (!Number.isInteger(frames) || frames <= 0) throw new Error(`--frames must be a positive integer, got ${args.frames}`);
    samples = generateSamples({ seed, frames });
    samplesSource = `generated(seed=${seed},frames=${frames})`;
  }

  let state = null;
  let stateSource = null;
  if (typeof args.state === 'string') {
    state = readJsonFile(args.state);
    stateSource = `file:${basename(args.state)}`;
  }

  const envExtra = typeof args['env-extra'] === 'string' ? readJsonFile(args['env-extra']) : null;

  const warmupFrames = args['warmup-frames'] !== undefined ? Number(args['warmup-frames']) : 0;
  const warmupMs = args['warmup-ms'] !== undefined ? Number(args['warmup-ms']) : 0;
  if (!Number.isInteger(warmupFrames) || warmupFrames < 0) {
    throw new Error(`--warmup-frames must be a non-negative integer, got ${args['warmup-frames']}`);
  }
  if (!Number.isFinite(warmupMs) || warmupMs < 0) {
    throw new Error(`--warmup-ms must be a finite non-negative number, got ${args['warmup-ms']}`);
  }

  const record = buildRunRecord({
    samples,
    samplesSource,
    state,
    stateSource,
    label: typeof args.label === 'string' ? args.label : null,
    envExtra,
    warmupFrames,
    warmupMs,
  });

  if (record.warmup.setupExcluded) {
    console.error(`bench-harness: warning: discarded ${record.warmup.discardedFrames} setup-period sample(s) (${record.warmup.discardedMs} ms) before statistics`);
  }

  if (record.samples.dropped > 0) {
    console.error(`bench-harness: warning: dropped ${record.samples.dropped} of ${record.samples.inputCount} samples (non-finite, non-numeric or non-positive)`);
  }

  const text = `${JSON.stringify(record, null, 2)}\n`;
  if (typeof args.out === 'string') {
    writeFileSync(args.out, text, 'utf8');
  }
  process.stdout.write(text);
  return record;
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  try {
    main();
  } catch (err) {
    console.error(`bench-harness: ${err.message}`);
    process.exit(1);
  }
}

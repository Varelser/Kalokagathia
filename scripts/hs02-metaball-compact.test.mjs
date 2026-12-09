#!/usr/bin/env node
// hs02-metaball-compact.test.mjs — HS02-METABALL (GPU stride
// compaction of the Metaball position readback, split out of
// HOTSPOT-02; design: ../integration/HOTSPOT-02's
// design-metaball/DESIGN.md).
//
// Exercises, against the unit's actual files:
//   (a) lib/gpgpuReadbackPlan.ts — the 'compact' plan's
//       selection (incl. the 2x degenerate gate falling back
//       to 'full'), packing layout arithmetic and byte
//       accounting across texSize {256,512,1024} x limit
//       {16,1024,N/4,N/2,N} x SmoothTube {none,32,256}, the
//       design's pinned byte figures, and the covered-index
//       set (prefix + strided samples, de-duplicated).
//   (b) components/gpgpuDiagnostics.ts —
//       readbackParticlePositions driven through a fake
//       renderer whose readRenderTargetPixels reproduces the
//       real packed-layout semantics and whose render()
//       reproduces the compaction shader's index arithmetic
//       (from the pass material's actual uniforms): every
//       consumed index (Metaball samples + SmoothTube prefix)
//       must be BIT-IDENTICAL to the legacy full readback,
//       non-consumed slots must stay untouched, exactly one
//       readback call and one pass render per frame, the
//       changed-slot set must equal the coverage index set
//       (the ring-shift contract), the Metaball addBall
//       argument sequence derived from both buffers must be
//       identical, and force / prefix / none paths must behave
//       exactly as in HOTSPOT-02. texSize 1024 runs with an
//       index-encoded texture for exact index arithmetic.
//   (c) lib/gpgpuReadbackCounter.ts (the product's real GS-03
//       counter; the product's own lib copy, byte-identical to the unit's tests/vendor pristine copy — hash-verified at integration) — a compact
//       frame still counts exactly 1 'webgl' readback.
//   (d) scatterCompactReadback — the CPU scatter half of the
//       layout contract, checked slot by slot.
//
// This suite SUPERSEDES the Metaball assertions of
// HOTSPOT-02's hotspot02-readback-plan.test.mjs that pinned
// kind 'full' / full-byte accounting / whole-buffer identity
// for the Metaball paths (the behaviour this unit changes by
// design); the supersession is enumerated in the MANIFEST.
// All other HOTSPOT-02 assertions (none / prefix / force /
// counter shape) are re-checked here against the new files.
//
// Run: node scripts/hs02-metaball-compact.test.mjs
// Requires esbuild (resolved from the unit, or from the
// mini check tree's node_modules when run there).

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const UNIT = join(dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(import.meta.url);
let build;
try {
  ({ build } = req('esbuild'));
} catch {
  const alt = createRequire(join(homedir(), 'monosphere-check/project/package.json'));
  ({ build } = alt('esbuild'));
}

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const eq = (name, a, b) => check(`${name} (got ${a}, want ${b})`, a === b);

// --- bundle the unit's TS sources -------------------------------
const out = mkdtempSync(join(tmpdir(), 'hs02-metaball-'));
const bundle = async (entry, name) => {
  const file = join(out, name);
  await build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: file,
    logLevel: 'silent',
  });
  return import(pathToFileURL(file).href);
};

const plan = await bundle(join(UNIT, 'lib/gpgpuReadbackPlan.ts'), 'plan.mjs');
const diag = await bundle(join(UNIT, 'components/gpgpuDiagnostics.ts'), 'diag.mjs');
const counter = await bundle(join(UNIT, 'lib/gpgpuReadbackCounter.ts'), 'counter.mjs');

const {
  resolveParticleReadbackPlan, legacyReadbackAccounting,
  compactBucketTexels, compactCoveredIndices, scatterCompactReadback,
  COMPACT_OUT_WIDTH,
} = plan;
const { readbackParticlePositions } = diag;

// --- independent mirrors of the consumers' arithmetic -----------
const mirrorSampling = (texSize, rawLimit) => {
  const total = texSize * texSize;
  const limit = Math.min(total, Math.max(16, rawLimit));
  const stride = Math.max(1, Math.floor(total / limit));
  const sampledCount = Math.floor((total - 1) / stride) + 1;
  return { total, limit, stride, sampledCount };
};
const mirrorPrefix = (rawCount) => Math.ceil(Math.max(4, Math.min(256, rawCount)));
const mirrorConsumed = (texSize, need) => {
  const set = new Set();
  if (typeof need.smoothTubeCount === 'number') {
    const p = mirrorPrefix(need.smoothTubeCount);
    for (let i = 0; i < p; i++) set.add(i);
  }
  if (typeof need.metaballParticleLimit === 'number') {
    const s = mirrorSampling(texSize, need.metaballParticleLimit);
    for (let k = 0; k < s.sampledCount; k++) set.add(k * s.stride);
  }
  return set;
};

// --- (a) plan matrix ----------------------------------------------
eq('out width fixed', COMPACT_OUT_WIDTH, 256);
for (const texSize of [256, 512, 1024]) {
  const total = texSize * texSize;
  for (const rawLimit of [16, 1024, total / 4, total / 2, total]) {
    for (const tube of [undefined, 32, 256]) {
      const need = { metaballParticleLimit: rawLimit };
      if (tube !== undefined) need.smoothTubeCount = tube;
      const tag = `tex${texSize}/lim${rawLimit}/tube${tube}`;
      const s = mirrorSampling(texSize, rawLimit);
      const prefix = tube === undefined ? 0 : mirrorPrefix(tube);
      const packed = prefix + s.sampledCount;
      const degenerate = packed * 16 >= (total * 16) / 2;
      const p = resolveParticleReadbackPlan(texSize, need);
      eq(`${tag} kind`, p.kind, degenerate ? 'full' : 'compact');
      eq(`${tag} calls`, p.callsPerFrame, 1);
      if (degenerate) {
        eq(`${tag} full bytes`, p.bytesPerCall, total * 16);
        eq(`${tag} full covered`, p.coveredParticles, total);
        eq(`${tag} compact null`, p.compact, null);
        eq(`${tag} indices null`, p.coveredIndices, null);
      } else {
        let bucket = 256;
        while (bucket < packed) bucket *= 2;
        bucket = Math.min(bucket, total);
        const readRows = Math.ceil(packed / 256);
        eq(`${tag} packed`, p.compact.packedCount, packed);
        eq(`${tag} prefix`, p.compact.prefixCount, prefix);
        eq(`${tag} stride`, p.compact.stride, s.stride);
        eq(`${tag} sampled`, p.compact.sampledCount, s.sampledCount);
        eq(`${tag} bucket`, p.compact.bucketTexels, bucket);
        eq(`${tag} outHeight`, p.compact.outHeight, bucket / 256);
        eq(`${tag} readRows`, p.compact.readRows, readRows);
        eq(`${tag} rect w`, p.width, 256);
        eq(`${tag} rect h`, p.height, readRows);
        eq(`${tag} bytes`, p.bytesPerCall, 256 * readRows * 16);
        // Covered set: exactly the consumed set, ascending.
        const consumed = mirrorConsumed(texSize, need);
        eq(`${tag} covered size`, p.coveredParticles, consumed.size);
        eq(`${tag} indices size`, p.coveredIndices.length, consumed.size);
        let ascending = true;
        let allConsumed = true;
        for (let i = 0; i < p.coveredIndices.length; i++) {
          if (i > 0 && p.coveredIndices[i] <= p.coveredIndices[i - 1]) ascending = false;
          if (!consumed.has(p.coveredIndices[i])) allConsumed = false;
        }
        check(`${tag} indices ascending`, ascending);
        check(`${tag} indices == consumed set`, allConsumed);
      }
    }
  }
}

// Design's pinned byte figures (design-metaball/DESIGN.md §2).
eq('pin 256/1024 bytes', resolveParticleReadbackPlan(256, { metaballParticleLimit: 1024 }).bytesPerCall, 16384);
eq('pin 256/1024+tube256 bytes', resolveParticleReadbackPlan(256, { metaballParticleLimit: 1024, smoothTubeCount: 256 }).bytesPerCall, 20480);
eq('pin 256/1024+tube32 packed', resolveParticleReadbackPlan(256, { metaballParticleLimit: 1024, smoothTubeCount: 32 }).compact.packedCount, 1056);
eq('pin 512/1024 bytes', resolveParticleReadbackPlan(512, { metaballParticleLimit: 1024 }).bytesPerCall, 16384);
eq('pin 1024/1024 bytes', resolveParticleReadbackPlan(1024, { metaballParticleLimit: 1024 }).bytesPerCall, 16384);
eq('pin 256/16 bytes', resolveParticleReadbackPlan(256, { metaballParticleLimit: 16 }).bytesPerCall, 4096);
eq('legacy bytes 256', legacyReadbackAccounting(256).bytesPerCall, 1048576);
eq('legacy bytes 512', legacyReadbackAccounting(512).bytesPerCall, 4194304);

// Bucket helper edges.
eq('bucket tiny', compactBucketTexels(1, 65536), 256);
eq('bucket exact', compactBucketTexels(1024, 65536), 1024);
eq('bucket round up', compactBucketTexels(1056, 65536), 2048);
eq('bucket non-pow2 total cap', compactBucketTexels(300000, 589824), 524288);

// Covered-indices de-duplication: sample 0 is also prefix 0.
{
  const idx = compactCoveredIndices(32, 64, 1024);
  eq('dedup length', idx.length, 32 + 1024 - 1);
  eq('dedup first', idx[0], 0);
  eq('dedup prefix last', idx[31], 31);
  eq('dedup first sample beyond prefix', idx[32], 64);
  eq('dedup last', idx[idx.length - 1], 1023 * 64);
}

// Non-Metaball plans keep the HOTSPOT-02 shapes and null fields.
{
  const none = resolveParticleReadbackPlan(256, {});
  eq('none kind', none.kind, 'none');
  eq('none compact null', none.compact, null);
  eq('none indices null', none.coveredIndices, null);
  const pre = resolveParticleReadbackPlan(256, { smoothTubeCount: 32 });
  eq('prefix kind', pre.kind, 'prefix');
  eq('prefix bytes', pre.bytesPerCall, 256 * 16);
  eq('prefix compact null', pre.compact, null);
  eq('prefix indices null', pre.coveredIndices, null);
}

// --- (d) scatterback slot contract --------------------------------
{
  // prefix 3, stride 5, 4 samples -> packed slots 0..6.
  const layout = { prefixCount: 3, stride: 5, sampledCount: 4, packedCount: 7, bucketTexels: 256, outWidth: 256, outHeight: 1, readRows: 1 };
  const packed = new Float32Array(7 * 4);
  for (let j = 0; j < 7; j++) for (let k = 0; k < 4; k++) packed[j * 4 + k] = j * 10 + k;
  const target = new Float32Array(16 * 4).fill(-1);
  scatterCompactReadback(packed, layout, target);
  eq('scatter prefix slot1', target[1 * 4], 10);
  eq('scatter prefix slot2', target[2 * 4], 20);
  // Sample k=0 lands on index 0 (after the prefix write, same
  // source texel in production).
  eq('scatter sample0 -> index0', target[0], 30);
  eq('scatter sample1 -> index5', target[5 * 4], 40);
  eq('scatter sample2 -> index10', target[10 * 4], 50);
  eq('scatter sample3 -> index15', target[15 * 4], 60);
  eq('scatter untouched slot3', target[3 * 4], -1);
  eq('scatter untouched slot4 w', target[4 * 4 + 3], -1);
}

// --- (b) fake-renderer equivalence --------------------------------
function makeFakeGl(texSize, pattern) {
  const tex = new Float32Array(texSize * texSize * 4);
  if (pattern === 'index') {
    for (let t = 0; t < texSize * texSize; t++) for (let k = 0; k < 4; k++) tex[t * 4 + k] = t;
  } else {
    for (let i = 0; i < tex.length; i++) tex[i] = ((i * 2654435761) % 100000) / 977 - 50;
  }
  const state = { calls: 0, renders: 0, lastArgs: null, currentTarget: null };
  const gl = {
    readRenderTargetPixels(target, x, y, w, h, buf) {
      state.calls += 1;
      state.lastArgs = { x, y, w, h };
      const data = target.__data;
      const tw = target.__width;
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
          const src = ((y + r) * tw + (x + c)) * 4;
          const dst = (r * w + c) * 4;
          for (let k = 0; k < 4; k++) buf[dst + k] = data[src + k];
        }
      }
    },
    getRenderTarget() { return state.currentTarget; },
    setRenderTarget(t) { state.currentTarget = t; },
    render(scene, _cam) {
      state.renders += 1;
      const target = state.currentTarget;
      const u = scene.children[0].material.uniforms;
      const srcData = u.uPosTex.value.__data;
      const prefix = u.uPrefixCount.value;
      const stride = u.uStride.value;
      const packed = u.uPackedCount.value;
      const outW = u.uOutWidth.value;
      const w = target.width;
      const h = target.height;
      if (!target.__data || target.__data.length !== w * h * 4) {
        target.__data = new Float32Array(w * h * 4);
      }
      target.__width = w;
      const outData = target.__data;
      for (let j = 0; j < w * h; j++) {
        if (j >= packed) {
          outData[j * 4] = 0; outData[j * 4 + 1] = 0; outData[j * 4 + 2] = 0; outData[j * 4 + 3] = 0;
          continue;
        }
        const src = j < prefix ? j : (j - prefix) * stride;
        for (let k = 0; k < 4; k++) outData[j * 4 + k] = srcData[src * 4 + k];
      }
      void outW;
    },
  };
  const posOut = { __data: tex, __width: texSize, texture: { __data: tex } };
  return { gl, tex, state, posOut };
}
const bits = (arr) => new Uint32Array(arr.buffer, arr.byteOffset, arr.length);
const routing = { readbackMode: 'webgl-readback' };

// Consumer mirror for the addBall argument sequence
// (sceneMetaballSystem.tsx): normalize by invR, skip out of
// [0,1]^3, in loop order.
const addBallSeq = (buf, texSize, rawLimit) => {
  const s = mirrorSampling(texSize, rawLimit);
  const invR = 0.5 / 0.35;
  const seq = [];
  for (let i = 0; i < s.total; i += s.stride) {
    const bx = buf[i * 4] * invR + 0.5;
    const by = buf[i * 4 + 1] * invR + 0.5;
    const bz = buf[i * 4 + 2] * invR + 0.5;
    if (bx < 0 || bx > 1 || by < 0 || by > 1 || bz < 0 || bz > 1) continue;
    seq.push(bx, by, bz);
  }
  return seq;
};

const compactScenarios = [
  ['meta default', { metaballParticleLimit: 1024 }],
  ['both default', { metaballParticleLimit: 1024, smoothTubeCount: 32 }],
  ['both tube max', { metaballParticleLimit: 1024, smoothTubeCount: 256 }],
  ['meta N/4', { metaballParticleLimit: 16384 }],
  ['meta limit 16', { metaballParticleLimit: 16 }],
];
for (const texSize of [256, 512]) {
  const total = texSize * texSize;
  for (const [name, need] of compactScenarios) {
    if (name === 'meta N/4') need.metaballParticleLimit = total / 4;
    const tag = `${name} tex${texSize}`;
    // Reference: legacy full readback.
    const a = makeFakeGl(texSize);
    const refFull = { current: null };
    readbackParticlePositions({ routing, gl: a.gl, posOut: a.posOut, texSize, posReadbackRef: refFull });
    // Compact into a sentinel-filled buffer.
    const b = makeFakeGl(texSize);
    const refC = { current: new Float32Array(total * 4).fill(-777) };
    const coverage = { indices: null };
    const covered = readbackParticlePositions({
      routing, gl: b.gl, posOut: b.posOut, texSize, posReadbackRef: refC, need, coverage,
    });
    eq(`${tag} one readback call`, b.state.calls, 1);
    eq(`${tag} one pass render`, b.state.renders, 1);
    const planNow = resolveParticleReadbackPlan(texSize, need);
    eq(`${tag} read rect w`, b.state.lastArgs.w, 256);
    eq(`${tag} read rect h`, b.state.lastArgs.h, planNow.compact.readRows);
    check(`${tag} coverage non-null`, coverage.indices !== null);
    eq(`${tag} return == covered set size`, covered, coverage.indices.length);
    // Bit-identity at every consumed index; sentinel elsewhere;
    // changed-slot set == coverage set (ring-shift contract).
    const bf = bits(refFull.current);
    const bc = bits(refC.current);
    const consumed = mirrorConsumed(texSize, need);
    const covSet = new Set(coverage.indices);
    let identical = true;
    let tailHonest = true;
    for (let t = 0; t < total; t++) {
      const isConsumed = consumed.has(t);
      for (let k = 0; k < 4; k++) {
        if (isConsumed) {
          if (bf[t * 4 + k] !== bc[t * 4 + k]) identical = false;
        } else if (refC.current[t * 4 + k] !== -777) {
          tailHonest = false;
        }
      }
    }
    check(`${tag} consumed bit-identical`, identical);
    check(`${tag} non-consumed untouched`, tailHonest);
    // Changed-slot set == coverage set (the ring-shift
    // contract), compared on sentinel bits.
    const sentinelBits = bits(new Float32Array([-777]))[0];
    let setEqual = true;
    for (let t = 0; t < total; t++) {
      const changed = bc[t * 4] !== sentinelBits || bc[t * 4 + 1] !== sentinelBits
        || bc[t * 4 + 2] !== sentinelBits || bc[t * 4 + 3] !== sentinelBits;
      if (changed !== covSet.has(t)) { setEqual = false; break; }
    }
    check(`${tag} changed set == coverage set`, setEqual);
    // addBall argument sequence identical.
    const seqA = addBallSeq(refFull.current, texSize, need.metaballParticleLimit);
    const seqB = addBallSeq(refC.current, texSize, need.metaballParticleLimit);
    eq(`${tag} addBall seq length`, seqB.length, seqA.length);
    let seqSame = seqA.length === seqB.length;
    if (seqSame) for (let i = 0; i < seqA.length; i++) if (seqA[i] !== seqB[i]) { seqSame = false; break; }
    check(`${tag} addBall seq identical`, seqSame);
  }

  // Force (capture) path with a Metaball need: stays full,
  // whole buffer identical, no pass render, coverage null.
  {
    const e = makeFakeGl(texSize);
    const refForce = { current: null };
    const coverage = { indices: null };
    const coveredForce = readbackParticlePositions({
      routing: { readbackMode: 'none' }, gl: e.gl, posOut: e.posOut, texSize,
      posReadbackRef: refForce, force: true,
      need: { metaballParticleLimit: 1024 }, coverage,
    });
    eq(`force covered tex${texSize}`, coveredForce, total);
    eq(`force calls tex${texSize}`, e.state.calls, 1);
    eq(`force renders tex${texSize}`, e.state.renders, 0);
    eq(`force coverage null tex${texSize}`, coverage.indices, null);
  }

  // Prefix path unchanged (HOTSPOT-02 contract).
  {
    const b = makeFakeGl(texSize);
    const refPre = { current: new Float32Array(total * 4).fill(-777) };
    const coverage = { indices: null };
    const coveredPre = readbackParticlePositions({
      routing, gl: b.gl, posOut: b.posOut, texSize, posReadbackRef: refPre,
      need: { smoothTubeCount: 32 }, coverage,
    });
    eq(`prefix calls tex${texSize}`, b.state.calls, 1);
    eq(`prefix renders tex${texSize}`, b.state.renders, 0);
    eq(`prefix coverage null tex${texSize}`, coverage.indices, null);
    check(`prefix covered >= 32 tex${texSize}`, coveredPre >= 32);
    eq(`prefix tail sentinel tex${texSize}`, refPre.current[total * 4 - 1], -777);
  }

  // No consumer: zero calls, buffer untouched, coverage null.
  {
    const c = makeFakeGl(texSize);
    const refNone = { current: new Float32Array(total * 4).fill(-555) };
    const coverage = { indices: null };
    const coveredNone = readbackParticlePositions({
      routing, gl: c.gl, posOut: c.posOut, texSize, posReadbackRef: refNone, need: {}, coverage,
    });
    eq(`none calls tex${texSize}`, c.state.calls, 0);
    eq(`none covered tex${texSize}`, coveredNone, 0);
    eq(`none coverage null tex${texSize}`, coverage.indices, null);
    eq(`none buffer untouched tex${texSize}`, refNone.current[0], -555);
  }
}

// texSize 1024: index-encoded texture — every consumed slot
// must hold exactly its own index (fp32-exact below 2^24),
// which pins the shader/pass index arithmetic end to end.
{
  const texSize = 1024;
  const total = texSize * texSize;
  const b = makeFakeGl(texSize, 'index');
  const refC = { current: new Float32Array(total * 4).fill(-1) };
  const coverage = { indices: null };
  readbackParticlePositions({
    routing, gl: b.gl, posOut: b.posOut, texSize, posReadbackRef: refC,
    need: { metaballParticleLimit: 1024, smoothTubeCount: 256 }, coverage,
  });
  eq('tex1024 one call', b.state.calls, 1);
  eq('tex1024 one render', b.state.renders, 1);
  const consumed = mirrorConsumed(texSize, { metaballParticleLimit: 1024, smoothTubeCount: 256 });
  let exact = true;
  for (const idx of consumed) {
    for (let k = 0; k < 4; k++) if (refC.current[idx * 4 + k] !== idx) { exact = false; break; }
    if (!exact) break;
  }
  check('tex1024 consumed slots hold their own index', exact);
  eq('tex1024 untouched slot', refC.current[12345 * 4], -1);
}

// --- (c) GS-03 counter invariance ---------------------------------
{
  const keys = Object.keys(counter.getCpuReadbackCounts()).sort();
  eq('counter shape keys', keys.join(','), 'byKind,enabled,total');

  counter.setCpuReadbackCounterEnabled(true);
  counter.resetCpuReadbackCounts();
  const texSize = 256;
  const { gl, posOut, state } = makeFakeGl(texSize);
  const wrapped = {
    readRenderTargetPixels(...args) {
      counter.noteCpuReadback('webgl');
      return gl.readRenderTargetPixels(...args);
    },
    getRenderTarget: (...args) => gl.getRenderTarget(...args),
    setRenderTarget: (...args) => gl.setRenderTarget(...args),
    render: (...args) => gl.render(...args),
  };
  const ref = { current: null };
  readbackParticlePositions({ routing, gl: wrapped, posOut, texSize, posReadbackRef: ref });
  eq('counter after legacy frame', counter.getCpuReadbackCounts().total, 1);
  readbackParticlePositions({ routing, gl: wrapped, posOut, texSize, posReadbackRef: ref, need: { metaballParticleLimit: 1024 } });
  eq('counter after compact frame', counter.getCpuReadbackCounts().total, 2);
  readbackParticlePositions({ routing, gl: wrapped, posOut, texSize, posReadbackRef: ref, need: { smoothTubeCount: 32 } });
  eq('counter after prefix frame', counter.getCpuReadbackCounts().total, 3);
  readbackParticlePositions({ routing, gl: wrapped, posOut, texSize, posReadbackRef: ref, need: {} });
  eq('counter after none frame', counter.getCpuReadbackCounts().total, 3);
  eq('counter byKind webgl', counter.getCpuReadbackCounts().byKind.webgl, 3);
  eq('renderer calls match counter', state.calls, 3);
  counter.setCpuReadbackCounterEnabled(false);
}

rmSync(out, { recursive: true, force: true });
console.log(`hs02-metaball-compact: ${checks} checks, ${failures} failures`);
process.exit(failures === 0 ? 0 : 1);

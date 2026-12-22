#!/usr/bin/env node
// U3-1 T5 — the free-subset classification under β1 (stage 3b,
// 2026-12-21 judgment: "T8(d) is β1 — while the reaction ledger is
// on, both passes switch to the integer hash; OFF stays byte-
// identical").
//
// What this file pins (node only; the GPU side is run by T8):
//   (1) the TS twin of the integer hash: the PCG constants, the
//       [0,1) mapping by 2^-24 (exact), index ↔ texel (row-major),
//       strict < at the threshold, f32 fraction;
//   (2) rule equality CPU ⇄ GLSL: the GLSL text carries exactly the
//       twin's constants / shifts / composition, and the SAME string
//       is spliced into the velocity pass AND the position pass (so
//       the two passes cannot disagree — the stage3a §2-4 mismatch);
//   (3) ON strings: the legacy gate is gone, the β1 gate stands once,
//       in both passes (both velocity forms: branch / returned stub);
//   (4) OFF strings: byte-identical to the pre-β1 builders for every
//       rigid-free combination (stock, rigidFree, rigidFree + capture
//       pre-β1 is compared on the velocity side separately);
//   (5) the wiring: both passes take the same predicate
//       (rigidFreeCaptureVariantActive), the position variant key and
//       effect deps follow the reaction key;
//   (6) D-5 (ii): the two lines that resolve the spawn-order mode to
//       0 while rigid is bound stay as they are (they still govern
//       the OFF / legacy gate).
//   (7) statistics: the free share follows the fraction.
import { build } from 'esbuild';
import { mkdtempSync, unlinkSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORIG = process.env.U31_ORIG_STAGE3B ?? join(homedir(), 'cc-u31-impl/stage3b-work/orig');
let checks = 0;
let failures = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const src = (rel) => readFileSync(join(ROOT, rel), 'utf8');

async function load(contents, tag, swap = null) {
  const out = join(mkdtempSync(join(tmpdir(), `u31-free-set-${tag}-`)), 'bundle.mjs');
  const plugins = swap ? [{
    name: 'orig-swap',
    setup(b) {
      b.onLoad({ filter: /\.tsx?$/ }, (args) => {
        const rel = args.path.startsWith(ROOT) ? args.path.slice(ROOT.length + 1) : null;
        if (rel && swap[rel]) return { contents: readFileSync(swap[rel], 'utf8'), loader: 'ts', resolveDir: dirname(args.path) };
        return undefined;
      });
    },
  }] : [];
  await build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent', plugins,
  });
  const mod = await import(pathToFileURL(out).href);
  unlinkSync(out);
  return mod;
}

const ENTRY = `
  export * from './lib/rigidFreeHash.ts';
  export { buildPositionFragment } from './components/gpgpuShaderSimulationPosition.ts';
  export { buildMainForcesFragment } from './components/gpgpuShaderSimulationVelocityMainForces.ts';
  export { rigidFreeCaptureVariantActive } from './lib/rigidParticleReaction.ts';
`;
const H = await load(ENTRY, 'cur');

// independent reference of the PCG (RXS-M-XS) — written from the
// published algorithm with BigInt, not shared with the twin
const M32 = 0xffffffffn;
const pcgRef = (v) => {
  const state = (BigInt(v >>> 0) * 747796405n + 2891336453n) & M32;
  const word = (((state >> ((state >> 28n) + 4n)) ^ state) * 277803737n) & M32;
  return Number(((word >> 22n) ^ word) & M32);
};
const hashRef = (ix, iy) => (pcgRef((ix + pcgRef(iy)) >>> 0) >>> 8) / 16777216;

// ── (1) the TS twin ──────────────────────────────────────────
{
  let bad = 0; let notGrid = 0; let outOfRange = 0;
  for (const S of [1, 7, 64, 256]) {
    for (let iy = 0; iy < S; iy++) {
      for (let ix = 0; ix < S; ix++) {
        const h = H.rigidFreeHashForTexel(ix, iy);
        if (h !== hashRef(ix, iy)) bad += 1;
        if (!Number.isInteger(h * 16777216)) notGrid += 1;
        if (!(h >= 0 && h < 1)) outOfRange += 1;
      }
    }
  }
  check('T5 (1) twin = independent BigInt PCG reference on every texel (1², 7², 64², 256²)', bad === 0, `${bad}`);
  check('T5 (1) every value is k·2^-24 (exact in f32) and in [0, 1)', notGrid === 0 && outOfRange === 0, `${notGrid} ${outOfRange}`);
  check('T5 (1) every value is f32-exact (Math.fround is the identity)', [0, 1, 63, 4095, 65535].every((i) => { const h = H.rigidFreeHashForIndex(i, 256); return Math.fround(h) === h; }));
  // large indices wrap like GLSL uint (mod 2^32)
  check('T5 (1) uint wrap: texel coordinates near 2^32 match the BigInt reference', [0xfffffffe, 0xffffffff].every((x) => H.rigidFreeHashForTexel(x, 3) === hashRef(x, 3)));
  // index ↔ texel, row-major
  let mapBad = 0;
  for (const S of [64, 256, 1024]) {
    for (const [ix, iy] of [[0, 0], [S - 1, 0], [0, S - 1], [S - 1, S - 1], [17, 5], [5, 17]]) {
      if (H.rigidFreeHashForIndex(iy * S + ix, S) !== H.rigidFreeHashForTexel(ix, iy)) mapBad += 1;
    }
  }
  check('T5 (1) index ↔ texel: index = iy·S + ix (row-major, the GLSL vUv/gl_FragCoord texel)', mapBad === 0, `${mapBad}`);
  check('T5 (1) the mapping is not transposed (texel (17,5) ≠ (5,17))', H.rigidFreeHashForTexel(17, 5) !== H.rigidFreeHashForTexel(5, 17));
  // strict < at the threshold
  const h = H.rigidFreeHashForIndex(123, 64);
  const above = h + 2 ** -24;
  check('T5 (1) strict <: fraction exactly = the hash → NOT free', H.rigidFreeClassifiedForIndex(123, 64, h) === false);
  check('T5 (1) strict <: fraction one ulp-of-grid above → free', H.rigidFreeClassifiedForIndex(123, 64, above) === true);
  check('T5 (1) fraction 0 → nobody free; fraction 1 → everybody free (64²)',
    [...Array(4096).keys()].every((i) => !H.rigidFreeClassifiedForIndex(i, 64, 0) && H.rigidFreeClassifiedForIndex(i, 64, 1)));
  check('T5 (1) the fraction is compared as f32 (the uniform), e.g. 0.3 → Math.fround(0.3)',
    [...Array(4096).keys()].every((i) => H.rigidFreeClassifiedForIndex(i, 64, 0.3) === (H.rigidFreeHashForIndex(i, 64) < Math.fround(0.3))));
}

// ── (2) CPU ⇄ GLSL rule text ─────────────────────────────────
const G = H.RIGID_FREE_INT_HASH_GLSL;
{
  const twinSrc = src('lib/rigidFreeHash.ts');
  check('T5 (2) GLSL: PCG state = v * 747796405u + 2891336453u', G.includes('uint state = v * 747796405u + 2891336453u;'));
  check('T5 (2) GLSL: word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u', G.includes('uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;'));
  check('T5 (2) GLSL: output (word >> 22u) ^ word', G.includes('return (word >> 22u) ^ word;'));
  check('T5 (2) GLSL: texel from gl_FragCoord, composition pcg(x + pcg(y))', G.includes('uvec2 ip = uvec2(gl_FragCoord.xy);') && G.includes('uint h = kaloRigidFreePcg(ip.x + kaloRigidFreePcg(ip.y));'));
  check('T5 (2) GLSL: [0,1) by float(h >> 8u) * 2^-24', G.includes('return float(h >> 8u) * (1.0 / 16777216.0);'));
  check('T5 (2) TS twin carries the same constants / shifts / composition',
    twinSrc.includes('Math.imul(v >>> 0, 747796405) + 2891336453') && twinSrc.includes('Math.imul(((state >>> ((state >>> 28) + 4)) ^ state) >>> 0, 277803737)')
    && twinSrc.includes('((word >>> 22) ^ word) >>> 0') && twinSrc.includes('pcg(((ix >>> 0) + pcg(iy >>> 0)) >>> 0)') && twinSrc.includes('(h >>> 8) * (1 / 16777216)'));
  check('T5 (2) GLSL uses no float arithmetic inside the hash (no dot / fract / dmHash11)', !/dot\(|fract\(|dmHash11/.test(G));
}

// ── (3) ON strings: both passes, the same function, the β1 gate ─
const LEGACY = H.RIGID_FREE_GATE_LEGACY;
const INT = H.RIGID_FREE_GATE_INT;
const count = (s, sub) => s.split(sub).length - 1;
{
  const velOn = H.buildMainForcesFragment([], { rigidFree: true, rigidFreeCapture: true });
  const velOnStub = H.buildMainForcesFragment([], { rigidFree: true, rigidFreeCapture: true, rigidCellSamplerReturned: true });
  const posOn = H.buildPositionFragment({ rigidFree: true, rigidFreeIntHash: true });
  for (const [name, s] of [['velocity (branch)', velOn], ['velocity (returned stub)', velOnStub], ['position', posOn]]) {
    check(`T5 (3) ON ${name}: the β1 gate stands exactly once, the legacy gate is gone`, count(s, INT) === 1 && count(s, LEGACY) === 0, `${count(s, INT)} ${count(s, LEGACY)}`);
    check(`T5 (3) ON ${name}: the shared hash function text is spliced exactly once, before main()`, count(s, G) === 1 && s.indexOf(G) < s.indexOf('void main() {') && s.indexOf(G) >= 0);
  }
  check('T5 (3) ON: velocity and position carry the byte-identical hash function and gate line (one source string)',
    velOn.slice(velOn.indexOf(G), velOn.indexOf(G) + G.length) === posOn.slice(posOn.indexOf(G), posOn.indexOf(G) + G.length));
  check('T5 (3) ON velocity: the capture output still stands (β1 rides the capture variant)', velOn.includes('kaloRigidCapture = vec4(0.0);'));
  check('T5 (3) the splice refuses a string without the legacy gate (no silent legacy fallback)', (() => { try { H.spliceRigidFreeIntHash('void main() {}'); return false; } catch { return true; } })());
  check('T5 (3) the splice refuses a duplicated legacy gate', (() => { try { H.spliceRigidFreeIntHash(`${LEGACY}\n${LEGACY}\nvoid main() {}`); return false; } catch { return true; } })());
}

// ── (4) OFF strings byte-identical to the pre-β1 builders ─────
{
  const swap = {
    'components/gpgpuShaderSimulationPosition.ts': join(ORIG, 'components/gpgpuShaderSimulationPosition.ts'),
    'components/gpgpuShaderSimulationVelocityMainForces.ts': join(ORIG, 'components/gpgpuShaderSimulationVelocityMainForces.ts'),
  };
  const haveOrig = Object.values(swap).every((p) => existsSync(p));
  check('T5 (4) the pre-β1 builders are available (stage3b-work/orig)', haveOrig, ORIG);
  if (haveOrig) {
    const O = await load(`
      export { buildPositionFragment } from './components/gpgpuShaderSimulationPosition.ts';
      export { buildMainForcesFragment } from './components/gpgpuShaderSimulationVelocityMainForces.ts';
    `, 'orig', swap);
    const posSets = [undefined, {}, { rigidFree: true }, { rigidFree: false, rigidFreeIntHash: true }, { rigidFree: true, parkedHold: true }, { rigidFree: true, grainsProjection: true }, { rigidFree: true, shaderSeed: true, emitterShape: true }];
    let posBad = 0;
    for (const o of posSets) {
      const curOpts = o === undefined ? undefined : { ...o };
      const origOpts = o === undefined ? undefined : Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'rigidFreeIntHash'));
      if (H.buildPositionFragment(curOpts) !== O.buildPositionFragment(origOpts)) posBad += 1;
    }
    check(`T5 (4) OFF position strings byte-identical to pre-β1 (${posSets.length} option sets, incl. rigidFreeIntHash without rigidFree)`, posBad === 0, `${posBad}`);
    const velSets = [[[], undefined], [[], {}], [[], { rigidFree: true }], [[], { rigidFree: true, rigidCellSamplerReturned: true }], [[], { rigidCellSamplerReturned: true }], [[], { rigidFree: true, parkedHold: true }]];
    let velBad = 0;
    for (const [names, o] of velSets) if (H.buildMainForcesFragment(names, o) !== O.buildMainForcesFragment(names, o)) velBad += 1;
    check(`T5 (4) OFF velocity main-forces strings byte-identical to pre-β1 (${velSets.length} option sets)`, velBad === 0, `${velBad}`);
    // the ON velocity string differs from pre-β1 ONLY by the splice
    const curOn = H.buildMainForcesFragment([], { rigidFree: true, rigidFreeCapture: true });
    const origOn = O.buildMainForcesFragment([], { rigidFree: true, rigidFreeCapture: true });
    check('T5 (4) ON velocity = pre-β1 ON velocity + exactly the β1 splice', curOn === H.spliceRigidFreeIntHash(origOn));
    const curPosOn = H.buildPositionFragment({ rigidFree: true, rigidFreeIntHash: true });
    check('T5 (4) ON position = pre-β1 rigidFree position + exactly the β1 splice', curPosOn === H.spliceRigidFreeIntHash(O.buildPositionFragment({ rigidFree: true })));
  }
}

// ── (5) wiring: one predicate for both passes ────────────────
{
  const assets = src('components/useGpgpuSimulationAssets.ts');
  check('T5 (5) velocity options: rigidFreeCapture: rigidFreeCaptureVariantActive(config)', assets.includes('rigidFreeCapture: rigidFreeCaptureVariantActive(config),'));
  check('T5 (5) position factory: rigidFreeIntHash: rigidFreeCaptureVariantActive(config) next to rigidFree', assets.includes('rigidFree: !!config.gpgpuRigidFreeEnabled, rigidFreeIntHash: rigidFreeCaptureVariantActive(config), parkedHold:'));
  check('T5 (5) position rebuild effect: rigidFreeIntHash from the same predicate', assets.includes('      rigidFree: !!config.gpgpuRigidFreeEnabled,\n      // U3-1 β1: the integer free gate, only while the reaction\n      // ledger is on (the velocity capture variant\'s predicate).\n      rigidFreeIntHash: rigidFreeCaptureVariantActive(config),'));
  check('T5 (5) position variant key: suffix only while on (the OFF key is the pre-β1 key)', assets.includes("${depthCollisionActive(c)}:${sdfStickKeyOn(c)}${rigidFreeCaptureVariantActive(c) ? ':rigidFreeIntHash' : ''}`;")); // re-pinned by U3-1 (landing window, 2026-12-22): the pin now includes the U1-7 stick segment (':${sdfStickKeyOn(c)}') that landed in the base after this unit's references were fixed; value-only update, no assertion change
  check('T5 (5) position effect deps include the reaction key', /posSimMat\.needsUpdate = true;\n  \}, \[[^\]]*config\.gpgpuRigidFreeReaction,/.test(assets));
  check('T5 (5) predicate: free AND reaction === true (unset / false → off)',
    H.rigidFreeCaptureVariantActive({ gpgpuRigidFreeEnabled: true, gpgpuRigidFreeReaction: true }) === true
    && H.rigidFreeCaptureVariantActive({ gpgpuRigidFreeEnabled: true }) === false
    && H.rigidFreeCaptureVariantActive({ gpgpuRigidFreeEnabled: true, gpgpuRigidFreeReaction: false }) === false
    && H.rigidFreeCaptureVariantActive({ gpgpuRigidFreeEnabled: false, gpgpuRigidFreeReaction: true }) === false);
}

// ── (6) D-5 (ii): mode 0 while rigid is bound ────────────────
{
  const passes = src('components/gpgpuSimulationPasses.ts');
  const modeLine = (mat) => `  if (${mat}.uniforms.uSpawnOrderMode) ${mat}.uniforms.uSpawnOrderMode.value = config.gpgpuSpawnOrderMode !== 'hash' && args.spawnOrderTex && !vellum.active && !rigidActive ? (config.gpgpuSpawnOrderMode === 'distanceFar' ? 2 : 1) : 0;`;
  check('T5 (6) velocity: the spawn-order mode resolves to 0 while rigid is bound (!rigidActive)', passes.includes(modeLine('velSimMat')));
  check('T5 (6) position: the spawn-order mode resolves to 0 while rigid is bound (!rigidActive)', passes.includes(modeLine('posSimMat')));
}

// ── (7) statistics ───────────────────────────────────────────
{
  const S = 256;
  const shares = {};
  let worst = 0;
  for (const f of [0.1, 0.25, 0.5, 0.75, 0.9]) {
    let n = 0;
    for (let i = 0; i < S * S; i++) if (H.rigidFreeClassifiedForIndex(i, S, f)) n += 1;
    shares[f] = n / (S * S);
    worst = Math.max(worst, Math.abs(shares[f] - f));
  }
  console.log(`  [T5 (7)] free share at 256²: ${JSON.stringify(shares)}`);
  check('T5 (7) the free share follows the fraction at 256² (|share − f| < 0.005 for f = 0.1…0.9)', worst < 0.005, worst.toExponential(3));
}

console.log(`\nu31-rigid-free-set: ${checks - failures}/${checks} PASS, ${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);

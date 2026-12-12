#!/usr/bin/env node
// cgroup-c5-metaball-hold-cap.test.mjs — CGROUP-C5-METABALL-HOLD-CAP.
//
// The unit adds a provable no-op skip to the MarchingCubes
// rebuild in components/sceneMetaballSystem.tsx: when the
// GPGPU supply feed (lib/gpgpuMetaballSkip.ts) proves the
// position content cannot have moved since the last rebuild
// — theoretical displacement bound B = effectiveSpeedCap *
// Σ|dt| exactly 0, plus the epoch / signature / identity
// guards — the scheduled rebuild is skipped and the existing
// geometry stands.
//
// This suite asserts, with the criteria fixed in the draft:
//   P  the pure module's decision table, exhaustively: every
//      combination of (feed present, state valid, signature
//      equal, posToken equal, mcToken equal, epoch equal,
//      Σ|dt| delta negative / zero / positive) matches the
//      independent expectation (hold iff all guards pass and
//      the delta is exactly 0), for several speed caps.
//   T1 frozen-clock twin: with a frozen feed, the held
//      instance's geometry is byte-identical to an uncontrolled
//      twin that rebuilds every frame, on every frame, and
//      its update() count stays 1.
//   T2 advancing twin: with Σ|dt| advancing each frame, the
//      fed instance rebuilds on every scheduled frame and its
//      geometry matches the twin on every frame.
//   T3 epoch guard: a content-epoch advance forces exactly
//      one rebuild, then the hold resumes (bytes still match).
//   T4 identity guard: swapping the readback buffer for a new
//      array with identical content forces a rebuild.
//   T5 savings yardstick: 300 frozen frames — update() runs
//      300 times on the twin, once on the held instance, and
//      the final geometry is byte-identical.
//   T6 no supply: without the feed ref (or with a null feed)
//      every scheduled frame rebuilds (legacy behaviour).
//   W  wiring pins: the supply publish and the consumer
//      consult exist in the real sources, the consult sits
//      after the cadence check and before obj.reset(), and
//      AppSceneLayerContent hands the same ref to both ends.
//
// The component scenes use the FIX-METABALL-UPDATE harness
// pattern (esbuild bundle, react / fiber hook stubs capturing
// the useFrame callback, the real three-stdlib MarchingCubes).
//
// Run: node scripts/cgroup-c5-metaball-hold-cap.test.mjs

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

// --- P: pure module decision table --------------------------------
const out = mkdtempSync(join(tmpdir(), 'cgroup-c5-'));
const pureFile = join(out, 'gpgpuMetaballSkip.bundle.mjs');
await build({
  entryPoints: [join(UNIT, 'lib/gpgpuMetaballSkip.ts')],
  bundle: true, format: 'esm', platform: 'node',
  outfile: pureFile, logLevel: 'silent',
});
const pure = await import(pathToFileURL(pureFile).href);
const {
  createMetaballHoldState, decideMetaballHold, noteMetaballRebuilt,
  metaballDisplacementBound, metaballHoldSignature,
} = pure;

{
  const posA = {}; const posB = {}; const mcA = {}; const mcB = {};
  const sigParts = {
    texSize: 16, particleLimit: 1024, strength: 1.2,
    subtract: 12, isoLevel: 80, bounceRadius: 150,
  };
  const sig = metaballHoldSignature(sigParts);
  check('P signature is a stable string', typeof sig === 'string' && sig.length > 0);
  for (const key of Object.keys(sigParts)) {
    const altered = { ...sigParts, [key]: sigParts[key] + 1 };
    check(`P signature changes with ${key}`, metaballHoldSignature(altered) !== sig);
  }

  // Bound values: cap = maxSpeed <= 0 ? 350 : min(maxSpeed, 350).
  const st = createMetaballHoldState();
  st.valid = true; st.advancedAbsSec = 1; st.contentEpoch = 0;
  check('P bound delta 0 is 0', metaballDisplacementBound(st, { advancedAbsSec: 1, contentEpoch: 0 }, 0) === 0);
  check('P bound unlimited cap', metaballDisplacementBound(st, { advancedAbsSec: 3, contentEpoch: 0 }, 0) === 700);
  check('P bound cap 100', metaballDisplacementBound(st, { advancedAbsSec: 3, contentEpoch: 0 }, 100) === 200);
  check('P bound cap clamps at 350', metaballDisplacementBound(st, { advancedAbsSec: 3, contentEpoch: 0 }, 1000) === 700);

  // Exhaustive table. A recorded state is built per combo so
  // the equality flags are real object/value identities.
  let combos = 0;
  for (const feedPresent of [false, true]) {
    for (const stateValid of [false, true]) {
      for (const sigEq of [false, true]) {
        for (const posEq of [false, true]) {
          for (const mcEq of [false, true]) {
            for (const epochEq of [false, true]) {
              for (const delta of [-0.5, 0, 0.25]) {
                for (const maxSpeed of [0, 100]) {
                  combos += 1;
                  const state = createMetaballHoldState();
                  state.valid = stateValid;
                  state.advancedAbsSec = 10;
                  state.contentEpoch = 7;
                  state.signature = sig;
                  state.posToken = posA;
                  state.mcToken = mcA;
                  const feed = feedPresent
                    ? { advancedAbsSec: 10 + delta, contentEpoch: epochEq ? 7 : 8 }
                    : null;
                  const got = decideMetaballHold(state, {
                    feed,
                    signature: sigEq ? sig : `${sig}x`,
                    posToken: posEq ? posA : posB,
                    mcToken: mcEq ? mcA : mcB,
                    maxSpeed,
                  });
                  const expected = feedPresent && stateValid && sigEq && posEq && mcEq && epochEq && delta === 0
                    ? 'hold' : 'rebuild';
                  if (got !== expected) {
                    check(`P table f=${feedPresent} v=${stateValid} s=${sigEq} p=${posEq} m=${mcEq} e=${epochEq} d=${delta} cap=${maxSpeed} -> ${expected}`, false);
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  check(`P exhaustive table (${combos} combos) all matched`, failures === 0);

  // note -> hold round trip, then an epoch note re-bases.
  const s2 = createMetaballHoldState();
  const feed = { advancedAbsSec: 4, contentEpoch: 2 };
  const input = { feed, signature: sig, posToken: posA, mcToken: mcA, maxSpeed: 0 };
  check('P fresh state rebuilds', decideMetaballHold(s2, input) === 'rebuild');
  noteMetaballRebuilt(s2, input);
  check('P noted state holds at B=0', decideMetaballHold(s2, input) === 'hold');
  feed.contentEpoch = 3;
  check('P epoch advance rebuilds', decideMetaballHold(s2, input) === 'rebuild');
  noteMetaballRebuilt(s2, input);
  check('P re-based state holds again', decideMetaballHold(s2, input) === 'hold');
}

// --- component harness (FIX pattern) -------------------------------
const STUBS = {
  react: `
    export function useRef(init) { return { current: init === undefined ? null : init }; }
    export function useMemo(factory) { return factory(); }
    export function useEffect() {}
    export function memo(fn) { return fn; }
    export const createElement = (type, props) => ({ type, props });
    export default { memo, createElement, useRef, useMemo, useEffect };
  `,
  'jsx-runtime': `
    export const jsx = (type, props) => ({ type, props });
    export const jsxs = (type, props) => ({ type, props });
    export const Fragment = 'fragment';
  `,
  fiber: `
    export function useFrame(cb) {
      (globalThis.__c5FrameCbs = globalThis.__c5FrameCbs || []).push(cb);
    }
  `,
  gpgpuRuntime: `
    export const getMaxGpgpuTexSize = () => 512;
  `,
  materialGrammar: `
    export function resolveMetaballPbr(metalness, roughness) {
      return { metalness, roughness, envMapIntensity: 1 };
    }
  `,
};
const stubPlugin = {
  name: 'c5-stubs',
  setup(b) {
    const route = (filter, key) =>
      b.onResolve({ filter }, () => ({ path: key, namespace: 'c5stub' }));
    route(/^react$/, 'react');
    route(/^react\/jsx-runtime$/, 'jsx-runtime');
    route(/^@react-three\/fiber$/, 'fiber');
    route(/useGpgpuRuntime$/, 'gpgpuRuntime');
    route(/materialGrammar$/, 'materialGrammar');
    b.onLoad({ filter: /.*/, namespace: 'c5stub' }, (args) => ({
      contents: STUBS[args.path],
      loader: 'js',
    }));
  },
};
const bundleFile = join(out, 'sceneMetaballSystem.bundle.mjs');
await build({
  entryPoints: [join(UNIT, 'components/sceneMetaballSystem.tsx')],
  bundle: true, format: 'esm', platform: 'node', jsx: 'automatic',
  outfile: bundleFile, plugins: [stubPlugin], logLevel: 'silent',
});
const { MetaballSystem } = await import(pathToFileURL(bundleFile).href);

const baseConfig = {
  gpgpuMetaballResolution: 28,
  gpgpuMetaballStrength: 1.2,
  gpgpuMetaballIsoLevel: 80,
  gpgpuMetaballColor: '#88aaff',
  gpgpuMetaballOpacity: 0.75,
  gpgpuMetaballWireframe: false,
  gpgpuMetaballParticleLimit: 1024,
  gpgpuMetaballMetalness: 0.5,
  gpgpuMetaballRoughness: 0.2,
  gpgpuMetaballSubtract: 12,
  gpgpuMetaballUpdateSkip: 1,
  gpgpuBounceRadius: 150,
  gpgpuMaxSpeed: 0,
};

const TEX = 16;
const N = TEX * TEX;
function makePositions() {
  const positions = new Float32Array(N * 4);
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < N; i++) {
    if (i < 200) {
      positions[i * 4] = (rnd() * 2 - 1) * 30;
      positions[i * 4 + 1] = (rnd() * 2 - 1) * 30;
      positions[i * 4 + 2] = (rnd() * 2 - 1) * 30;
    } else {
      positions[i * 4] = 1e5;
    }
  }
  return positions;
}

function mount(extraProps) {
  globalThis.__c5FrameCbs = [];
  const posReadbackRef = { current: makePositions() };
  const el = MetaballSystem({
    config: { ...baseConfig },
    posReadbackRef,
    texSize: TEX,
    isPlaying: true,
    ...extraProps,
  });
  const mc = el && el.props ? el.props.object : null;
  const cb = (globalThis.__c5FrameCbs || [])[0];
  const counter = { n: 0 };
  const orig = mc.update.bind(mc);
  mc.update = () => { counter.n += 1; orig(); };
  return { mc, cb, counter, posReadbackRef };
}

function geometryBytes(mc) {
  const pos = mc.geometry.getAttribute('position');
  const nor = mc.geometry.getAttribute('normal');
  const n = (mc.count || 0) * 3;
  return {
    count: mc.count || 0,
    draw: mc.geometry.drawRange.count,
    pos: Buffer.from(pos.array.buffer, pos.array.byteOffset, n * 4),
    nor: Buffer.from(nor.array.buffer, nor.array.byteOffset, n * 4),
  };
}
function sameGeometry(a, b) {
  return a.count === b.count && a.draw === b.draw
    && a.pos.equals(b.pos) && a.nor.equals(b.nor);
}

// --- T1: frozen-clock twin -----------------------------------------
{
  const feedRef = { current: { advancedAbsSec: 0, contentEpoch: 0 } };
  const twin = mount({});
  const held = mount({ metaballHoldRef: feedRef });
  let allSame = true;
  for (let f = 0; f < 60; f++) {
    twin.cb(); held.cb();
    if (!sameGeometry(geometryBytes(twin.mc), geometryBytes(held.mc))) allSame = false;
  }
  check('T1 twin rebuilds every frame', twin.counter.n === 60);
  check(`T1 held instance rebuilt once (got ${held.counter.n})`, held.counter.n === 1);
  check('T1 geometry byte-identical on every frame', allSame);
  check('T1 mesh is non-empty', held.mc.count > 0);
}

// --- T2: advancing twin ---------------------------------------------
{
  const feed = { advancedAbsSec: 0, contentEpoch: 0 };
  const feedRef = { current: feed };
  const twin = mount({});
  const held = mount({ metaballHoldRef: feedRef });
  let allSame = true;
  for (let f = 0; f < 30; f++) {
    feed.advancedAbsSec += 1 / 60;
    twin.cb(); held.cb();
    if (!sameGeometry(geometryBytes(twin.mc), geometryBytes(held.mc))) allSame = false;
  }
  check(`T2 advancing feed rebuilds every frame (got ${held.counter.n})`, held.counter.n === 30);
  check('T2 geometry byte-identical on every frame', allSame);
}

// --- T3: epoch guard --------------------------------------------------
{
  const feed = { advancedAbsSec: 0, contentEpoch: 0 };
  const feedRef = { current: feed };
  const twin = mount({});
  const held = mount({ metaballHoldRef: feedRef });
  let allSame = true;
  for (let f = 0; f < 10; f++) {
    twin.cb(); held.cb();
    if (!sameGeometry(geometryBytes(twin.mc), geometryBytes(held.mc))) allSame = false;
  }
  check('T3 holds before the epoch advance', held.counter.n === 1);
  feed.contentEpoch += 1;
  for (let f = 0; f < 10; f++) {
    twin.cb(); held.cb();
    if (!sameGeometry(geometryBytes(twin.mc), geometryBytes(held.mc))) allSame = false;
  }
  check(`T3 epoch advance forced exactly one rebuild (got ${held.counter.n})`, held.counter.n === 2);
  check('T3 geometry byte-identical throughout', allSame);
}

// --- T4: identity guard ------------------------------------------------
{
  const feedRef = { current: { advancedAbsSec: 0, contentEpoch: 0 } };
  const held = mount({ metaballHoldRef: feedRef });
  for (let f = 0; f < 5; f++) held.cb();
  check('T4 holds with the same buffer', held.counter.n === 1);
  held.posReadbackRef.current = held.posReadbackRef.current.slice();
  held.cb();
  check(`T4 a new buffer object forces a rebuild (got ${held.counter.n})`, held.counter.n === 2);
  held.cb();
  check('T4 hold resumes against the new buffer', held.counter.n === 2);
}

// --- T5: savings yardstick, 300 frozen frames ---------------------------
{
  const feedRef = { current: { advancedAbsSec: 0, contentEpoch: 0 } };
  const twin = mount({});
  const held = mount({ metaballHoldRef: feedRef });
  for (let f = 0; f < 300; f++) { twin.cb(); held.cb(); }
  check(`T5 twin update() x300 (got ${twin.counter.n})`, twin.counter.n === 300);
  check(`T5 held update() x1 (got ${held.counter.n})`, held.counter.n === 1);
  check('T5 final geometry byte-identical', sameGeometry(geometryBytes(twin.mc), geometryBytes(held.mc)));
}

// --- T6: no supply -------------------------------------------------------
{
  const noRef = mount({});
  for (let f = 0; f < 5; f++) noRef.cb();
  check(`T6 no feed ref rebuilds every frame (got ${noRef.counter.n})`, noRef.counter.n === 5);
  const nullRef = mount({ metaballHoldRef: { current: null } });
  for (let f = 0; f < 5; f++) nullRef.cb();
  check(`T6 null feed rebuilds every frame (got ${nullRef.counter.n})`, nullRef.counter.n === 5);
}

// --- W: wiring pins -------------------------------------------------------
{
  const mb = readFileSync(join(UNIT, 'components/sceneMetaballSystem.tsx'), 'utf8');
  const gp = readFileSync(join(UNIT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  const ap = readFileSync(join(UNIT, 'components/AppSceneLayerContent.tsx'), 'utf8');
  const iCadence = mb.indexOf('gpgpuMetaballUpdateSkip');
  const iDecide = mb.indexOf('decideMetaballHold(holdState');
  const iReset = mb.indexOf('obj.reset()');
  check('W consumer consults the judge', iDecide > 0);
  check('W consult sits after the cadence check', iCadence > 0 && iDecide > iCadence);
  check('W consult sits before obj.reset()', iReset > 0 && iDecide < iReset);
  check('W consumer records rebuilds', mb.includes('noteMetaballRebuilt'));
  check('W supply accumulates |dt|', gp.includes('feed.advancedAbsSec += Math.abs(dt)'));
  check('W supply publishes the feed', gp.includes('metaballHoldRef.current = feed'));
  check('W supply watches the pool identity', gp.includes('metaballHoldPoolRef.current !== rtRef.current'));
  check('W supply watches the applied-state identity', gp.includes('getLastAppliedInitialState()'));
  check('W supply watches reseed + spawn generation', gp.includes('flipReseeded || spawnEpochChanged'));
  check('W mode gate present on both configs', gp.includes('!metaballHoldPathCertified(config) || !metaballHoldPathCertified(simConfig)'));
  check('W layer hands the ref to both ends', (ap.match(/metaballHoldRef=\{metaballHoldRef\}/g) || []).length === 2);
}

rmSync(out, { recursive: true, force: true });
console.log(`cgroup-c5-metaball-hold-cap: ${checks} checks, ${failures} failures`);
process.exit(failures === 0 ? 0 : 1);

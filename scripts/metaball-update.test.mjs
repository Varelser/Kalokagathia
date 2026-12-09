#!/usr/bin/env node
// metaball-update.test.mjs — FIX-METABALL-UPDATE (defect fix).
//
// Defect: components/sceneMetaballSystem.tsx rebuilt the
// MarchingCubes field every update frame (reset + addBall) but
// never called MarchingCubes.update(), the only place where
// three-stdlib polygonizes the field into geometry. The mesh
// therefore stayed empty (count = 0, drawRange = 0) and no
// metaball isosurface was ever rendered (found during column 81;
// the live product scene showed count = 0).
//
// This suite drives the unit's ACTUAL component (bundled with
// esbuild; react / @react-three/fiber replaced by minimal hook
// stubs that capture the useFrame callback) and asserts:
//   S1 update runs: with product-default config and a clustered
//      particle buffer, one frame leaves mc.count > 0 and
//      geometry.drawRange.count === mc.count (mesh generated).
//   S2 skip semantics unchanged: with gpgpuMetaballUpdateSkip = 3
//      the mesh is rebuilt only on the 3rd frame (frames 1-2
//      leave count at 0) — the fix must not change the meaning
//      of the existing update-skip setting.
//   S3 paused: isPlaying = false leaves the mesh untouched.
//   S4 generated vertex positions are all finite.
//
// On the pre-fix component S1/S2 fail (count stays 0 forever);
// that negative control was run against the base tree.
//
// Stubs: useGpgpuRuntime.getMaxGpgpuTexSize is stubbed to 512
// (only used by getTexSizeForCount, not by the frame path).
// materialGrammar.resolveMetaballPbr is stubbed with its exact
// current semantics ({ metalness, roughness, envMapIntensity: 1 }
// passthrough — verified in lib/materialGrammar.ts); material
// params do not affect mesh generation.
//
// Run: node scripts/metaball-update.test.mjs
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

// --- hook stubs ---------------------------------------------------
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
      (globalThis.__mbFrameCbs = globalThis.__mbFrameCbs || []).push(cb);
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
  name: 'mb-stubs',
  setup(b) {
    const route = (filter, key) =>
      b.onResolve({ filter }, () => ({ path: key, namespace: 'mbstub' }));
    route(/^react$/, 'react');
    route(/^react\/jsx-runtime$/, 'jsx-runtime');
    route(/^@react-three\/fiber$/, 'fiber');
    route(/useGpgpuRuntime$/, 'gpgpuRuntime');
    route(/materialGrammar$/, 'materialGrammar');
    b.onLoad({ filter: /.*/, namespace: 'mbstub' }, (args) => ({
      contents: STUBS[args.path],
      loader: 'js',
    }));
  },
};

// --- bundle the unit's actual component ---------------------------
const out = mkdtempSync(join(tmpdir(), 'metaball-update-'));
const bundleFile = join(out, 'sceneMetaballSystem.bundle.mjs');
await build({
  entryPoints: [join(UNIT, 'components/sceneMetaballSystem.tsx')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  jsx: 'automatic',
  outfile: bundleFile,
  plugins: [stubPlugin],
  logLevel: 'silent',
});
const { MetaballSystem } = await import(pathToFileURL(bundleFile).href);

// --- fixtures -------------------------------------------------------
// Product defaults (lib/appStateDefaultGpgpu.ts).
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
      positions[i * 4] = 1e5; // out of bounds -> skipped by the component
    }
  }
  return positions;
}

// Mount the component once and return its MarchingCubes object and
// the captured useFrame callback.
function mount(configOverrides, isPlaying) {
  globalThis.__mbFrameCbs = [];
  const el = MetaballSystem({
    config: { ...baseConfig, ...configOverrides },
    posReadbackRef: { current: makePositions() },
    texSize: TEX,
    isPlaying,
  });
  const mc = el && el.props ? el.props.object : null;
  const cb = (globalThis.__mbFrameCbs || [])[0];
  return { mc, cb };
}

// --- S1: update runs, mesh is generated -----------------------------
{
  const { mc, cb } = mount({}, true);
  check('S1 component returns a MarchingCubes object', !!mc && mc.isMarchingCubes === true);
  check('S1 frame callback captured', typeof cb === 'function');
  check('S1 count is 0 before any frame', (mc.count || 0) === 0);
  cb();
  check(`S1 count > 0 after one frame (got ${mc.count})`, mc.count > 0);
  check('S1 drawRange matches count', mc.geometry.drawRange.count === mc.count);
  // S4: generated positions finite
  const pos = mc.geometry.getAttribute('position');
  let finite = true;
  for (let i = 0; i < mc.count * 3; i++) {
    if (!Number.isFinite(pos.array[i])) { finite = false; break; }
  }
  check('S4 all generated vertex positions are finite', finite);
}

// --- S2: update-skip semantics unchanged ------------------------------
{
  const { mc, cb } = mount({ gpgpuMetaballUpdateSkip: 3 }, true);
  cb();
  check(`S2 frame 1 of skip=3 leaves count 0 (got ${mc.count})`, (mc.count || 0) === 0);
  cb();
  check(`S2 frame 2 of skip=3 leaves count 0 (got ${mc.count})`, (mc.count || 0) === 0);
  cb();
  check(`S2 frame 3 of skip=3 generates the mesh (got ${mc.count})`, mc.count > 0);
}

// --- S3: paused leaves the mesh untouched -----------------------------
{
  const { mc, cb } = mount({}, false);
  cb();
  check(`S3 paused frame leaves count 0 (got ${mc.count})`, (mc.count || 0) === 0);
}

rmSync(out, { recursive: true, force: true });
console.log(`metaball-update: ${checks} checks, ${failures} failures`);
process.exit(failures === 0 ? 0 : 1);

// HOTSPOT-25 — per-frame small allocation group.
// (Integration note, HOTSPOT-25 landing: LIB/COMP below resolve to
// the product tree's lib/ and components/ — the submitted unit form
// pointed at the unit's files/ folder. Assertions are unchanged.)
// Pins for the modified files in this unit:
//  (a) lib/rigidBodies.ts: parseRigidStaticBoxes memoisation and
//      rigidCurlParamsFromConfig memoisation return identical
//      objects for identical inputs and value-identical objects
//      for changed inputs.
//  (b) Static pins: the per-frame `new` sites the inventory listed
//      are gone from the modified sources and the held-scratch /
//      cached-view replacements are present.
// Bit-identity of the spawn-epoch change detection and of the
// uniform-buffer byte streams is proven separately by
// hotspot25-twin-measure.mjs.
import { createRequire } from 'node:module';
import { writeFileSync, unlinkSync, existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import assert from 'node:assert';

const HERE = dirname(fileURLToPath(import.meta.url));
const UNIT = join(HERE, '..');
const LIB = join(UNIT, 'lib');
const COMP = join(UNIT, 'components');

function loadEsbuild() {
  const candidates = [UNIT, process.cwd(), join(homedir(), 'monosphere-check', 'project')];
  for (const root of candidates) {
    const pkg = join(root, 'package.json');
    if (!existsSync(pkg)) continue;
    try { return createRequire(pkg)('esbuild'); } catch { /* next */ }
  }
  throw new Error('esbuild not found in any candidate root');
}
const { build } = loadEsbuild();

const ENTRY = join(HERE, `.hs25-entry-${process.pid}.ts`);
const BUNDLE = join(HERE, `.hs25-bundle-${process.pid}.mjs`);
writeFileSync(ENTRY, `export { parseRigidStaticBoxes, rigidCurlParamsFromConfig, resolveRigid } from ${JSON.stringify(join(LIB, 'rigidBodies.ts'))};`);
const CANON_LIB = join(homedir(), 'monosphere-check', 'project', 'lib');
const siblingFallback = {
  name: 'hs25-sibling-fallback',
  setup(b) {
    b.onResolve({ filter: /^\.\// }, (args) => {
      // Only the unit's own lib files need redirection: their
      // unchanged siblings live in the canonical check tree.
      if (!args.importer.startsWith(LIB)) return undefined;
      const local = join(LIB, args.path.slice(2));
      if (existsSync(local) || existsSync(local + '.ts')) return undefined;
      const canon = join(CANON_LIB, args.path.slice(2));
      return { path: existsSync(canon + '.ts') ? canon + '.ts' : canon };
    });
  },
};
await build({
  entryPoints: [ENTRY], bundle: true, format: 'esm', platform: 'node',
  outfile: BUNDLE, plugins: [siblingFallback], logLevel: 'silent',
});
const mod = await import(BUNDLE);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`PASS ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}: ${e.message}`); }
}

// --- (a1) static boxes memo ---
const BOX_JSON = JSON.stringify([
  { c: [1, 2, 3], h: [0.5, 0.5, 0.5], e: [0, 90, 0] },
  { c: [-4, 0.25, 8], h: [2, 1, 1] },
  { c: [99999, 0, 0], h: [1, 1, 1] }, // dropped: centre out of range
  { bogus: true }, // dropped
]);
check('static boxes: values match the uncached parse shape', () => {
  const boxes = mod.parseRigidStaticBoxes(BOX_JSON);
  assert.equal(boxes.length, 2);
  assert.deepEqual(boxes[0].center, [1, 2, 3]);
  assert.deepEqual(boxes[1].halfExtents, [2, 1, 1]);
  for (const b of boxes) for (const ax of b.axes) {
    const n = Math.hypot(ax[0], ax[1], ax[2]);
    assert.ok(Math.abs(n - 1) < 1e-12, 'axis stays unit');
  }
});
check('static boxes: same string returns the identical array (memo hit)', () => {
  const a = mod.parseRigidStaticBoxes(BOX_JSON);
  const b = mod.parseRigidStaticBoxes(BOX_JSON);
  assert.equal(a, b);
});
check('static boxes: changed string re-parses, equal values', () => {
  const a = mod.parseRigidStaticBoxes(BOX_JSON);
  const other = BOX_JSON.replace('[1,2,3]', '[1,2,4]');
  const b = mod.parseRigidStaticBoxes(other);
  assert.notEqual(a, b);
  assert.deepEqual(b[0].center, [1, 2, 4]);
  // and the original string still parses to the original values
  const c = mod.parseRigidStaticBoxes(BOX_JSON);
  assert.deepEqual(c[0].center, [1, 2, 3]);
});
check('static boxes: invalid inputs still yield []', () => {
  assert.deepEqual(mod.parseRigidStaticBoxes(''), []);
  assert.deepEqual(mod.parseRigidStaticBoxes('not json'), []);
  assert.deepEqual(mod.parseRigidStaticBoxes(42), []);
  assert.deepEqual(mod.parseRigidStaticBoxes('{"x":1}'), []);
});
check('resolveRigid: staticBoxes values unchanged through the memo', () => {
  const cfg = { gpgpuRigidStaticBoxes: BOX_JSON };
  const r1 = mod.resolveRigid(cfg);
  const r2 = mod.resolveRigid(cfg);
  assert.equal(r1.staticBoxes, r2.staticBoxes);
  assert.equal(r1.staticBoxes.length, 2);
});

// --- (a2) curl params memo ---
const CURL_CFG = {
  gpgpuCurlEnabled: true, gpgpuCurlScale: 0.35, gpgpuCurlSpeed: 1.25,
  gpgpuCurlMode: 'vortex', gpgpuCurlOctaves: 2, gpgpuCurlSymmetry: 'radial4',
};
check('curl params: same (config, time) returns the identical object', () => {
  const a = mod.rigidCurlParamsFromConfig(CURL_CFG, 3.5);
  const b = mod.rigidCurlParamsFromConfig(CURL_CFG, 3.5);
  assert.equal(a, b);
});
check('curl params: values match the direct mapping', () => {
  const p = mod.rigidCurlParamsFromConfig(CURL_CFG, 3.5);
  assert.equal(p.enabled, true);
  assert.equal(p.scale, 0.35);
  assert.equal(p.speed, 1.25); // clamped 0..4, unchanged
  assert.equal(p.mode, 2); // vortex
  assert.equal(p.octaves, 2);
  assert.equal(p.symmetry, 2); // radial4
  assert.deepEqual([...p.seedOffset], [0, 0, 0]);
  assert.equal(p.time, 3.5);
});
check('curl params: new time yields a fresh object with only time changed', () => {
  const a = mod.rigidCurlParamsFromConfig(CURL_CFG, 3.5);
  const b = mod.rigidCurlParamsFromConfig(CURL_CFG, 4.5);
  assert.notEqual(a, b);
  assert.equal(b.time, 4.5);
  assert.equal(b.mode, a.mode);
  assert.equal(b.seedOffset, a.seedOffset); // shared [0,0,0]
});
check('curl params: unknown mode/symmetry fall back to 0 as before', () => {
  const p = mod.rigidCurlParamsFromConfig({ ...CURL_CFG, gpgpuCurlMode: 'nope', gpgpuCurlSymmetry: 'nope' }, 1);
  assert.equal(p.mode, 0);
  assert.equal(p.symmetry, 0);
});

// --- (b) static pins on the modified sources ---
const scene = readFileSync(join(COMP, 'sceneGpgpuSystem.tsx'), 'utf8');
const pyro = readFileSync(join(COMP, 'scenePyroVolumeSystem.tsx'), 'utf8');
const passes = readFileSync(join(COMP, 'gpgpuSimulationPasses.ts'), 'utf8');
const webgpu = readFileSync(join(LIB, 'webgpuCompute.ts'), 'utf8');
check('scene: drawing-buffer size uses the held scratch, no per-frame Vector2', () => {
  assert.ok(scene.includes('getDrawingBufferSize(drawSizeScratchRef.current)'));
  assert.ok(!scene.includes('getDrawingBufferSize(new THREE.Vector2())'));
});
check('pyro: drawing-buffer size uses the held scratch, no per-frame Vector2', () => {
  assert.ok(pyro.includes('getDrawingBufferSize(dbSizeScratchRef.current)'));
  assert.ok(!pyro.includes('getDrawingBufferSize(new THREE.Vector2())'));
});
check('scene: spawn epoch no longer builds the template key or join', () => {
  assert.ok(!scene.includes('spawnEpochKey'));
  assert.ok(!scene.includes("gpgpuSpawnEnvelopeCurve ?? []).join"));
  assert.ok(scene.includes('spawnEpochSnapshotRef'));
  assert.ok(scene.includes('spawnFieldEq'));
});
check('passes: contact bindings come from the held scratch', () => {
  assert.ok(passes.includes('contactBindingsScratch'));
  assert.ok(passes.includes('args.contactPass.run(gl, cb);'));
  assert.ok(!passes.includes('origin: new THREE.Vector3(-meshHalfWorld'));
});
check('webgpu: step writes through cached views, no per-step view construction at the listed sites', () => {
  assert.ok(webgpu.includes('velUDataI: new Int32Array(velUData.buffer)'));
  assert.ok(webgpu.includes('posUDataU32: new Uint32Array(posUData.buffer)'));
  assert.ok(webgpu.includes('flipUDataU32: new Uint32Array(flipUData.buffer)'));
  assert.ok(!webgpu.includes('const velI = new Int32Array(velU.buffer);'));
  assert.ok(!webgpu.includes('const posI = new Int32Array(posU.buffer);'));
  assert.ok(!webgpu.includes('const fu2i = new Uint32Array(fu2.buffer);'));
  assert.ok(!webgpu.includes('new Uint32Array(velU.buffer)[0] = texSize'));
  assert.ok(!webgpu.includes('new Uint32Array(posU.buffer)[0] = texSize'));
});

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);

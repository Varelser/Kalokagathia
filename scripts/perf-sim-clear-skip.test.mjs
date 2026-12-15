// PERF-SIM-CLEAR-SKIP dedicated test.
//
// The velocity and position main passes in runSimulationPasses
// (components/gpgpuSimulationPasses.ts) render a fullscreen quad
// into velOut / posOut. three.js clears each render target before
// the render (renderer.autoClear), but both main fragment shaders
// write every texel unconditionally, so the cleared values are
// never observable and the two clears are dead work. This unit
// routes exactly those two renders through
// renderMainSimPassUncleared, which suppresses the clear for the
// render's duration and always restores the previous setting.
//
// The suppression rests on two premises, both pinned here:
//   1. No discard in the main shaders. The transitive
//      relative-import closure of the two fragment builders
//      (gpgpuShaderSimulationVelocity.ts /
//      gpgpuShaderSimulationPosition.ts) contains no `discard;`
//      anywhere, so no built-in chunk can leave a texel
//      unwritten. (The shader family's real discards live in
//      separate passes with their own targets — the N-body
//      accel pass and the FLIP 3D passes — which are outside
//      this closure and keep their clears.)
//   2. User GLSL is guarded. The only user-code entry into the
//      main shaders is the custom force snippet in the velocity
//      shader, and its forbidden-token list does NOT exclude
//      discard — so runSimulationPasses computes
//      mainPassClearSuppressionSafe from the config and keeps
//      the plain (cleared) render while a custom force is
//      active. If discard ever joins that forbidden list, pin
//      2b fails and the guard can be revisited deliberately.
//
// The helper itself is exercised behaviorally: its source is
// extracted, transpiled with esbuild and run against a fake
// renderer — the render must observe autoClear === false, the
// previous value must be restored afterwards, and it must be
// restored even when the render throws.
//
// Run from the project root:
//   node scripts/perf-sim-clear-skip.test.mjs

import { transformSync } from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed += 1; console.log(`PASS ${name}`); }
  else { failed += 1; console.log(`FAIL ${name}`); }
}
function eq(name, actual, expected) {
  check(`${name} (got ${actual}, want ${expected})`, actual === expected);
}

const passesSrc = readFileSync('components/gpgpuSimulationPasses.ts', 'utf8');

// ---- 1. The helper: shape -------------------------------------------

const helperMatch = passesSrc.match(/function renderMainSimPassUncleared\([\s\S]*?\n\}/);
check('helper renderMainSimPassUncleared is defined', helperMatch !== null);
eq('helper is defined exactly once',
  (passesSrc.match(/function renderMainSimPassUncleared/g) || []).length, 1);
const helperSrc = helperMatch ? helperMatch[0] : '';
check('helper saves the previous autoClear value', /const prevAutoClear = gl\.autoClear;/.test(helperSrc));
check('helper sets autoClear = false before rendering', /gl\.autoClear = false;/.test(helperSrc));
check('helper renders the given scene/camera', /gl\.render\(scene, camera\);/.test(helperSrc));
check('helper restores the previous value in a finally block',
  /finally \{\s*gl\.autoClear = prevAutoClear;\s*\}/.test(helperSrc));

// ---- 2. The helper: behavior against a fake renderer ----------------

if (helperMatch) {
  const js = transformSync(helperSrc, { loader: 'ts', format: 'esm' }).code;
  const mod = await import('data:text/javascript;base64,' + Buffer.from(js + '\nexport { renderMainSimPassUncleared };').toString('base64'));
  const fn = mod.renderMainSimPassUncleared;
  check('helper is callable after transpile', typeof fn === 'function');

  const seen = [];
  const fakeGl = {
    autoClear: true,
    render(scene, camera) { seen.push(this.autoClear); this.lastArgs = [scene, camera]; },
  };
  fn(fakeGl, 'scene-x', 'camera-y');
  eq('render observes autoClear === false', seen[0], false);
  eq('autoClear is restored to the previous value (true)', fakeGl.autoClear, true);
  check('render received the scene and camera unchanged',
    fakeGl.lastArgs && fakeGl.lastArgs[0] === 'scene-x' && fakeGl.lastArgs[1] === 'camera-y');

  const fakeGl2 = {
    autoClear: false,
    render() { seen.push(this.autoClear); },
  };
  fn(fakeGl2, 's', 'c');
  eq('a previously-false autoClear stays false during the render', seen[1], false);
  eq('a previously-false autoClear is restored as false', fakeGl2.autoClear, false);

  const fakeGl3 = {
    autoClear: true,
    render() { throw new Error('render boom'); },
  };
  let threw = false;
  try { fn(fakeGl3, 's', 'c'); } catch { threw = true; }
  check('a throwing render propagates', threw);
  eq('autoClear is restored even when the render throws', fakeGl3.autoClear, true);
}

// ---- 3. The guard ----------------------------------------------------

check('the clear-suppression guard is computed from the config',
  /const mainPassClearSuppressionSafe = !\(config\.gpgpuCustomForceEnabled && config\.gpgpuCustomForceCode\.trim\(\) !== ''\);/.test(passesSrc));
eq('the guard is computed exactly once',
  (passesSrc.match(/mainPassClearSuppressionSafe = /g) || []).length, 1);

// ---- 4. The two call sites -------------------------------------------

const velSite = /simMesh\.material = velSimMat;\s*gl\.setRenderTarget\(velOut\);\s*if \(mainPassClearSuppressionSafe\) renderMainSimPassUncleared\(gl, simScene, simCamera\);\s*else gl\.render\(simScene, simCamera\);/;
const posSite = /simMesh\.material = posSimMat;\s*gl\.setRenderTarget\(posOut\);\s*if \(mainPassClearSuppressionSafe\) renderMainSimPassUncleared\(gl, simScene, simCamera\);\s*else gl\.render\(simScene, simCamera\);/;
check('the velocity render goes through the guarded uncleared form', velSite.test(passesSrc));
check('the position render goes through the guarded uncleared form', posSite.test(passesSrc));
eq('the helper has exactly two call sites',
  (passesSrc.match(/renderMainSimPassUncleared\(gl, simScene, simCamera\)/g) || []).length, 2);

// ---- 5. Premise 1: no discard in the main shaders' import closure ----

const importRe = /from\s+['"](\.[^'"]+)['"]|import\s+['"](\.[^'"]+)['"]/g;
function resolveImport(fromFile, rel) {
  const base = normalize(join(dirname(fromFile), rel));
  for (const cand of [base + '.ts', base + '.tsx', base + '/index.ts', base + '/index.tsx', base]) {
    if (existsSync(cand)) return cand;
  }
  return null;
}
const closure = new Set();
const stack = ['components/gpgpuShaderSimulationVelocity.ts', 'components/gpgpuShaderSimulationPosition.ts'];
while (stack.length > 0) {
  const f = stack.pop();
  if (closure.has(f)) continue;
  closure.add(f);
  let txt = '';
  try { txt = readFileSync(f, 'utf8'); } catch { continue; }
  for (const m of txt.matchAll(importRe)) {
    const resolved = resolveImport(f, m[1] || m[2]);
    if (resolved && !closure.has(resolved)) stack.push(resolved);
  }
}
check(`the main-shader import closure is non-trivial (${closure.size} files)`, closure.size > 50);
const discardFiles = [...closure].filter((f) => /discard\s*;/.test(readFileSync(f, 'utf8')));
eq('no file in the main-shader import closure contains a GLSL discard', discardFiles.length, 0);
check('the closure includes both fragment builders',
  closure.has('components/gpgpuShaderSimulationVelocity.ts') && closure.has('components/gpgpuShaderSimulationPosition.ts'));
check('the closure excludes the N-body accel pass (separate target, keeps its clear)',
  !closure.has('components/gpgpuShaderSimulationNBodyPhysics.ts'));
check('the closure excludes the FLIP 3D pass shaders (separate passes, keep their clears)',
  !closure.has('components/gpgpuShaderSimulationFlip3d.ts'));

// ---- 6. Premise 2: the custom force entry and its token list ---------

const customForceSrc = readFileSync('lib/gpgpuCustomForce.ts', 'utf8');
const forbiddenBlock = customForceSrc.match(/const FORBIDDEN_TOKENS[\s\S]*?\];/);
check('the custom force forbidden-token list exists', forbiddenBlock !== null);
check('2b. discard is NOT in the custom force forbidden-token list (the guard is load-bearing)',
  forbiddenBlock !== null && !/discard/.test(forbiddenBlock[0]));
const assetsSrc = readFileSync('components/useGpgpuSimulationAssets.ts', 'utf8');
check('the custom force snippet resolution is the user-GLSL entry into the velocity material',
  /resolveCustomForceSnippet\(rawCode, resolveGlslSharedSnippetDefs\(config\.glslSharedSnippets\)\)/.test(assetsSrc));
check('the custom force code comes from the config keys the guard reads',
  /const rawCode = enabled \? config\.gpgpuCustomForceCode : '';/.test(assetsSrc));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

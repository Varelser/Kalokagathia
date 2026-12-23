#!/usr/bin/env node
// fix-474-glsl-reserved-word.test.mjs — #474: the Aux placement
// fragments (AUX_PLACE_GLSL / AUX_CHAIN_PLACE_GLSL in
// components/gpgpuShaderAux.ts) used the GLSL ES 3.00 reserved
// word `sample` as a variable name, so the placement-variant
// shaders failed to compile (ANGLE: 'sample' : Illegal use of
// reserved word) and no child was ever born in a scene whose
// spawn element carries a placement transform. Found by the
// U3-6b post-landing GPU confirmation frame assembly rehearsal
// (gate-harness/U36B_POSTLANDING_GPU_CONFIRM_FRAME_ASSEMBLY_RECORD_20261223.md);
// the fix is determination-n474-glsl-reserved-word-20261223.md:
// rename the variable (name only, no meaning change).
//
// Pins:
//  B1  a scene whose spawn element carries a placement
//      transform selects the placement variant, the placement
//      supply exists, the assembled placement-variant shaders
//      carry the placement function and its birth call, and the
//      CPU twin places the child at the hand-computed birth
//      position (the child is born, at the transformed spot).
//      A point element (no transform) selects no variant —
//      the control arm of the original observation.
//  B2  (secondary) the placement fragments and the assembled
//      placement-variant shader sources contain no GLSL ES 3.00
//      reserved-word identifier (the no-grammatical-role set:
//      future-reserved words + sample + patch), comments aside.
//  B3  (secondary) the rename is consistent: the new name is
//      declared once and used once per fragment, the old name
//      is gone, and the function signatures are untouched.
//
// Real-GPU compilation is not a premise of this environment;
// the pins sit at the strongest level the existing harness
// supports (plan selection / shader assembly / CPU twin).
//
// Run: node scripts/fix-474-glsl-reserved-word.test.mjs

import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const vecNear = (a, b, eps = 1e-9) => a.length === b.length && a.every((v, i) => near(v, b[i], eps));

const ENTRIES = {
  EL: 'lib/gpgpuEmitterList.ts',
  AC: 'lib/auxChain.ts',
  SA: 'components/gpgpuShaderAux.ts',
  D: 'lib/appStateConfigDefaults.ts',
};
async function bundle(entries) {
  const { build } = await import('esbuild');
  const contents = Object.entries(entries)
    .map(([k, rel]) => `export * as ${k} from ${JSON.stringify(join(ROOT, rel))};`).join('\n');
  const out = await build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts' },
    bundle: true, format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}
const { EL, SA, D } = await bundle(ENTRIES);
let FP = null;
try { FP = (await bundle({ FP: 'lib/auxFullPlacement.ts' })).FP; } catch { FP = null; }
const hasFP = FP !== null
  && typeof FP.auxFullPlacementLevel1Active === 'function'
  && typeof FP.auxFullPlacementPosition === 'function';

const BASE = D.DEFAULT_CONFIG;
const cfg = (over = {}) => ({ ...BASE, ...over });
const el = (over = {}) => ({ shape: 'sphere', ...over });
const sp = (over = {}) => ({ mode: 'deathBurst', ...over });
const list = (...items) => JSON.stringify(items);
const parsed = (...items) => EL.parseEmitterList(list(...items));

// ── B1. a child is born in a placement-transform scene ─────────
{
  check('B1 placement module present (lib/auxFullPlacement.ts)', hasFP);
  if (hasFP) {
    const transformScene = cfg({
      gpgpuEmitters: list(
        el({ id: 'b' }),
        el({ id: 's', spawn: sp(), shape: 'box', pos: [10, 0, 0], rot: [0, 0, 90], scale: 2 }),
      ),
    });
    check('B1 a placement-transform scene selects the placement variant (level 1)',
      FP.auxFullPlacementLevel1Active(transformScene) === true);
    const supply = FP.auxLevelPlacement(transformScene, 1);
    check('B1 the placement supply for the level carries the element transform (pos [10,0,0])',
      supply !== null && vecNear(supply.pos, [10, 0, 0]));

    const vel = SA.buildAuxVelFrag({ fullPlacement: true });
    const pos = SA.buildAuxPosFrag({ fullPlacement: true });
    check('B1 the assembled placement-variant vel/pos shaders carry the placement function and its birth call',
      vel.includes('vec3 auxPlaceChild(') && pos.includes('vec3 auxPlaceChild(')
      && vel.includes('return vec4(auxPlaceChild(mPos.xyz,') && pos.includes('return vec4(auxPlaceChild(mPos.xyz,'));
    const chainVel = SA.buildAuxChainVelFrag({ fullPlacement: true });
    const chainPos = SA.buildAuxChainPosFrag({ fullPlacement: true });
    check('B1 the assembled chain placement-variant shaders carry the chain placement function and its birth call',
      chainVel.includes('vec3 auxChainPlaceChild(') && chainPos.includes('vec3 auxChainPlaceChild(')
      && chainVel.includes('auxChainPlaceChild(mPos.xyz,') && chainPos.includes('auxChainPlaceChild(mPos.xyz,'));

    const eff = EL.effectiveEmitterElement(
      parsed(el({ shape: 'box', pos: [10, 0, 0], rot: [0, 0, 90], scale: 2 })), 0);
    const born = FP.auxFullPlacementPosition({
      parentPos: [1000, 2000, 3000], parentVel: [0, 5, 0], element: eff,
      draws: [0.1, 0.75, 0.25, 0.6], radius: 100, lightPos: null,
    });
    check('B1 the child is born at the hand-computed placed position (890, 2100, 2960), not at the parent',
      vecNear(born, [890, 2100, 2960]));

    const pointScene = cfg({
      gpgpuEmitters: list(
        el({ id: 'b' }),
        el({ id: 's', spawn: sp(), scale: 0, pos: [0, 0, 0] }),
      ),
    });
    check('B1 control arm: a point element (no transform) selects no placement variant',
      FP.auxFullPlacementLevel1Active(pointScene) === false);
  }
}

// ── B2. no reserved-word identifiers ───────────────────────────
// GLSL ES 3.00 words with no grammatical role in the language
// (reserved for future use, spec section 3.6) plus `sample` and
// `patch`: an occurrence as a token can only be an identifier.
const NO_ROLE = new Set(('common partition active asm class union enum typedef template this goto ' +
  'inline noinline public static extern external interface long short half fixed unsigned superp input output ' +
  'hvec2 hvec3 hvec4 dvec3 dvec4 fvec2 fvec3 fvec4 sampler2DRect filter image image1D image2D image3D imageCube ' +
  'image1DArray image2DArray iimage1D iimage2D iimage3D iimageCube iimage1DArray iimage2DArray uimage1D uimage2D ' +
  'uimage3D uimageCube uimage1DArray uimage2DArray sampler1D sampler1DShadow sampler1DArray sampler1DArrayShadow ' +
  'sampler2DMS sampler2DMSArray samplerBuffer sampler2DRectShadow row_major sample patch').split(' '));
const stripComments = (text) => text
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length));
const noRoleHits = (src) => (stripComments(src).match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [])
  .filter((tok) => NO_ROLE.has(tok));
{
  check('B2 AUX_PLACE_GLSL carries no reserved-word identifier',
    noRoleHits(SA.AUX_PLACE_GLSL).length === 0);
  check('B2 AUX_CHAIN_PLACE_GLSL carries no reserved-word identifier',
    noRoleHits(SA.AUX_CHAIN_PLACE_GLSL).length === 0);
  const assembled = [
    SA.buildAuxVelFrag({ fullPlacement: true, emit: true }),
    SA.buildAuxPosFrag({ fullPlacement: true, emit: true }),
    SA.buildAuxChainVelFrag({ fullPlacement: true, emit: true }),
    SA.buildAuxChainPosFrag({ fullPlacement: true, emit: true }),
    SA.buildAuxInheritFrag({ fullPlacement: true }),
    SA.buildAuxLineageFrag({ fullPlacement: true }),
    SA.buildAuxRepSeedFrag({ fullPlacement: true }),
  ];
  check('B2 the assembled placement-variant shader sources carry no reserved-word identifier',
    assembled.every((src) => noRoleHits(src).length === 0));
  const tokens = (src) => stripComments(src).match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
  check("B2 the defect word 'sample' survives nowhere as a token in either placement fragment",
    !tokens(SA.AUX_PLACE_GLSL).includes('sample') && !tokens(SA.AUX_CHAIN_PLACE_GLSL).includes('sample'));
}

// ── B3. the rename is consistent, the interface untouched ──────
{
  const count = (src, needle) => src.split(needle).length - 1;
  check('B3 AUX_PLACE_GLSL: the new name is declared once and used once',
    count(SA.AUX_PLACE_GLSL, 'vec3 shapeSample = kaloEmitShapePos(') === 1
    && count(SA.AUX_PLACE_GLSL, 'uAuxPlaceRotScale * shapeSample;') === 1);
  check('B3 AUX_CHAIN_PLACE_GLSL: the new name is declared once and used once',
    count(SA.AUX_CHAIN_PLACE_GLSL, 'vec3 shapeSample = kaloEmitShapePos(') === 1
    && count(SA.AUX_CHAIN_PLACE_GLSL, 'uAuxPlaceRotScale * shapeSample;') === 1);
  check('B3 the old name is gone from both fragments',
    !SA.AUX_PLACE_GLSL.includes('vec3 sample =') && !SA.AUX_PLACE_GLSL.includes('* sample;')
    && !SA.AUX_CHAIN_PLACE_GLSL.includes('vec3 sample =') && !SA.AUX_CHAIN_PLACE_GLSL.includes('* sample;'));
  check('B3 the placement function signatures are untouched',
    SA.AUX_PLACE_GLSL.includes('vec3 auxPlaceChild(vec3 parentPos, vec2 srcUv, float auxIdx, float tick, float s) {')
    && SA.AUX_CHAIN_PLACE_GLSL.includes('vec3 auxChainPlaceChild(vec3 parentPos, vec2 srcUv, float auxIdx, float tick, float s) {'));
  const fileSrc = readFileSync(join(ROOT, 'components/gpgpuShaderAux.ts'), 'utf8');
  check('B3 the file still exports both placement fragments',
    fileSrc.includes('export const AUX_PLACE_GLSL') && fileSrc.includes('export const AUX_CHAIN_PLACE_GLSL'));
}

console.log(failures === 0 ? `\nALL PASS (${checks} checks)` : `\n${failures} FAILURES of ${checks} checks`);
process.exit(failures === 0 ? 0 : 1);

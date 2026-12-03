// GS-06 reseed leak fix (A1) — structural pins for the FLIP 3D
// reseeding deficit / surplus definition.
//
// Role division (fix design RECAL_RESEED_LEAK_FIX_DESIGN §3):
// this test pins the STRUCTURE only — it never executes GLSL.
// The semantics of the rule are pinned by the CPU mirror unit
// tests (showcase works-gs06 test_reseed.mjs, T1) and by the
// real-GPU reproduction (T3). What is pinned here:
//   (i)   the deficit / surplus definition
//         (flip3dReseedDeficitSurplus) exists exactly once in
//         the tree, in the reseed shader file, and is called
//         from exactly one place (the deficit derivation
//         fragment) — no second definition can drift apart
//         from the first;
//   (ii)  the 0-cell neighbourhood clause carries the A1
//         support condition: the scan covers dy in [-1, 0]
//         only, so an empty cell whose liquid neighbours are
//         all above it (dy = +1, e.g. the empty layer directly
//         under a body's bottom face) is NOT a deficit cell.
//         The dx / dz scans keep their full [-1, 1] range —
//         the restriction is vertical only;
//   (iii) every consumer reads the deficit TEXTURE produced
//         by that single definition (claim gates on its r,
//         the election resolves against its r, the threshold
//         search reads its g, and the pass orchestration
//         derives totalDeficit from its reduction) — nobody
//         re-derives the rule on the side.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const walk = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
};
const countOccurrences = (text, needle) => text.split(needle).length - 1;

const SHADER_REL = 'components/gpgpuShaderSimulationFlip3dReseed.ts';
const PASSES_REL = 'components/gpgpuFlip3dReseedPasses.ts';
const shader = read(SHADER_REL);
const passes = read(PASSES_REL);

// ── (i) single definition, single call site ───────────────
const DEF_SIG = 'vec2 flip3dReseedDeficitSurplus(';
const CALL_SIG = 'flip3dReseedDeficitSurplus(';
let defFiles = [];
let callTotal = 0;
for (const file of [...walk(join(ROOT, 'components')), ...walk(join(ROOT, 'lib'))]) {
  const text = readFileSync(file, 'utf8');
  if (text.includes(DEF_SIG)) defFiles.push(file);
  callTotal += countOccurrences(text, CALL_SIG);
}
check('deficit definition: exactly one definition in the tree',
  defFiles.length === 1 && defFiles[0] === join(ROOT, SHADER_REL),
  `found in ${defFiles.map((f) => f.replace(ROOT, '')).join(', ') || 'none'}`);
check('deficit definition: exactly one call site (the deficit derivation fragment)',
  callTotal === 2, `occurrences of the call signature: ${callTotal}`);
const deficitFrag = shader.slice(shader.indexOf('FLIP3D_RESEED_DEFICIT_FRAG'));
check('deficit derivation fragment is the caller (reads the count texture)',
  deficitFrag.slice(0, deficitFrag.indexOf('`;')).includes('flip3dReseedDeficitSurplus(uCountTex, cell, uTarget)'));

// ── (ii) A1 support condition in the neighbourhood scan ───
const fnStart = shader.indexOf(DEF_SIG);
const fnEnd = shader.indexOf('\n}\n', fnStart);
const fnBody = shader.slice(fnStart, fnEnd);
check('support condition: dy scan is bounded to [-1, 0] (dy = +1 neighbours do not qualify)',
  fnBody.includes('for (int dy = -1; dy <= 0; dy++)'),
  'dy loop header not found in the expected A1 form');
check('support condition: no full-range dy scan remains in the definition',
  !fnBody.includes('dy <= 1'));
check('support condition: dx and dz scans keep the full [-1, 1] range (vertical-only restriction)',
  fnBody.includes('for (int dx = -1; dx <= 1; dx++)') && fnBody.includes('for (int dz = -1; dz <= 1; dz++)'));

// ── (iii) consumers read the deficit texture ──────────────
const fragOf = (name) => {
  const s = shader.slice(shader.indexOf(name));
  return s.slice(0, s.indexOf('`;'));
};
check('claim: candidates are gated on the deficit texture r',
  fragOf('FLIP3D_RESEED_CLAIM_FRAG').includes('texture2D(uDeficitTex, pyroUvOfCell(cell)).r > 0.0'));
check('election: acceptance resolves against the deficit texture r',
  fragOf('FLIP3D_RESEED_ELECT_RESOLVE_FRAG').includes('texture2D(uDeficitTex, uv).r'));
check('threshold search: tau update and final read the deficit texture g (surplus side)',
  fragOf('FLIP3D_RESEED_TAU_UPDATE_FRAG').includes('texture2D(uDeficitTex, vUv).g')
  && fragOf('FLIP3D_RESEED_TAU_FINAL_FRAG').includes('texture2D(uDeficitTex, vUv).g'));
check('orchestration: totalDeficit comes from the deficit texture reduction, capM from the totals',
  passes.includes('reduceTo1x1(rt.deficit') && passes.includes('const totalDeficit = Math.round(totals[0]);')
  && passes.includes('Math.min(totalSurplus, totalDeficit'));
check('orchestration: the passes file holds no second deficit definition',
  !passes.includes(CALL_SIG));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

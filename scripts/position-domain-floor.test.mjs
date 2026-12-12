// GS-06 separation-type reseed leak fix (B2) — structural
// pins for the FLIP 3D domain floor in the position pass.
//
// Role division (fix design RECAL_SEPARATION_FIX_DESIGN §2.1
// B2 / §3.2): this test pins the STRUCTURE and the clause
// arithmetic — it never executes GLSL. The semantics on the
// real GPU are the acceptance frame T3+ (order table column
// 36). What is pinned here:
//   (i)   the default (no-option) position build is the
//         shipped string and carries no trace of the floor
//         (the Phase 19 splicing discipline: existing
//         configurations are byte-identical);
//   (ii)  the domainFloor variant carries the floor clause
//         exactly once, immediately after the stock B3 floor
//         block, plus the uDomainFloorY declaration exactly
//         once — and undoing both splices reproduces the
//         default string byte-for-byte, also when composed
//         with the other GS-06 variants (parkedHold +
//         boundaryClamp, the measurement composition);
//   (iii) the wiring resolves the variant from the FLIP 3D
//         activity itself (lib/flip3d flip3dActive) at both
//         build sites and in the variant key, the material
//         initialises uDomainFloorY from the mechanism
//         quantity -flip3dHalfExtent(config), and the passes
//         refill it per frame under the usual guard — the
//         plane is never a scene number and never a config
//         key (judgment: no new key);
//   (iv)  the clause arithmetic, evaluated in JS over the
//         separation signature from the design's re-analysis
//         (a left-behind particle sinking faster than the
//         body's bottom face): unclamped it crosses the
//         domain lower bound (gy < -0.5); with the clause
//         applied per step it never crosses and comes to
//         rest exactly on the domain face; a trajectory
//         that never reaches the floor is untouched
//         (bit-identical), which is the OFF-control reading
//         of design §3.2.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const count = (s, sub) => s.split(sub).length - 1;
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

// ── builder-level pins (real builder, bundled) ────────────
const BUNDLE = join(ROOT, 'scripts', `.pdf-bundle-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `export { SIM_POS_FRAG, buildPositionFragment } from './components/gpgpuShaderSimulationPosition.ts';`,
    resolveDir: ROOT,
  },
  bundle: true, platform: 'node', format: 'esm',
  outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const UNIFORMS = `
uniform float uDomainFloorY;
`;
const SEGMENT = `    // Domain floor (GS-06 separation fix, B2): while the
    // FLIP 3D solver is live, no particle ends the step
    // below the grid domain's lower face. The plane is a
    // mechanism quantity — the domain lower bound
    // -(bounceRadius * fluidScale), supplied per frame as
    // uDomainFloorY — never a scene number. Spliced in only
    // behind the domainFloor builder option, which the
    // assets resolve from flip3dActive, so configurations
    // without the 3D solver keep the shipped string.
    if (pos.y < uDomainFloorY) {
      pos.y = uDomainFloorY;
      if (collisionTrack) collisionContact = true;
    }
`;
const FLOOR_BLOCK_OPEN = '    if (uFloorEnabled && pos.y < uFloorY) {';

const posDef = lib.buildPositionFragment();
check('(i) default build === SIM_POS_FRAG export', posDef === lib.SIM_POS_FRAG);
check('(i) default build carries no domain-floor uniform', count(posDef, 'uDomainFloorY') === 0);

const posVar = lib.buildPositionFragment({ domainFloor: true });
check('(ii) domainFloor variant differs from stock', posVar !== lib.SIM_POS_FRAG);
check('(ii) variant carries the uDomainFloorY declaration exactly once',
  count(posVar, 'uniform float uDomainFloorY;') === 1);
check('(ii) variant carries the floor clause exactly once',
  count(posVar, 'if (pos.y < uDomainFloorY)') === 1 && count(posVar, SEGMENT) === 1);
check('(ii) floor clause lands after the stock B3 floor block',
  posVar.indexOf(SEGMENT) > posVar.indexOf(FLOOR_BLOCK_OPEN) && posVar.indexOf(FLOOR_BLOCK_OPEN) >= 0);
check('(ii) variant minus the two splices === default build (byte)',
  posVar.replace(UNIFORMS, '').replace(SEGMENT, '') === posDef);

const posComposed = lib.buildPositionFragment({ parkedHold: true, boundaryClamp: true, domainFloor: true });
const posComposedBase = lib.buildPositionFragment({ parkedHold: true, boundaryClamp: true });
check('(ii) composed with parkedHold + boundaryClamp: minus domain-floor splices === composed base (byte)',
  posComposed.replace(UNIFORMS, '').replace(SEGMENT, '') === posComposedBase);

// ── wiring pins (source level) ────────────────────────────
const assets = read('components/useGpgpuSimulationAssets.ts');
const passes = read('components/gpgpuSimulationPasses.ts');
check('(iii) material initialises uDomainFloorY from -flip3dHalfExtent(config)',
  assets.includes('uDomainFloorY: { value: -flip3dHalfExtent(config) }'));
check('(iii) both position build sites resolve domainFloor from flip3dActive(config)',
  // FIX-R2-GS-FLOORVEL added the third site: the velocity
  // variant options resolve the same option from the same
  // predicate for the velocity pass's floor stop.
  count(assets, 'domainFloor: flip3dActive(config)') === 3,
  `occurrences: ${count(assets, 'domainFloor: flip3dActive(config)')}`);
check('(iii) position variant key carries the flip3dActive bit',
  assets.includes('flip3dActive(c)'));
check('(iii) passes refill uDomainFloorY per frame from -flip3dHalfExtent(config), guarded',
  passes.includes('if (posSimMat.uniforms.uDomainFloorY) posSimMat.uniforms.uDomainFloorY.value = -flip3dHalfExtent(config);'));

const keySurfaces = ['types/configGpgpu.ts', 'lib/appStateDefaultGpgpu.ts', 'lib/parameterCatalog.ts']
  .map(read).join('\n');
check('(iii) no new config key: domainFloor / uDomainFloorY appear in no key surface',
  !keySurfaces.includes('domainFloor') && !keySurfaces.includes('uDomainFloorY'));

// ── clause arithmetic over the separation signature ───────
// Grid units of the registered main scene (design §1): the
// domain lower bound is gy = -0.5; a separated particle
// sinks ~0.06 cells/frame over the first half of the take
// and ~0.031 over the second half, faster than the body's
// bottom face (~0.025), so it is left behind and drifts to
// the bound. The clause in grid units is gy = max(gy, -0.5),
// applied once per step after the move (the shader form is
// the same clamp on pos.y against uDomainFloorY).
const FLOOR_GY = -0.5;
const descend = (clamp) => {
  let gy = 0.4;
  let min = gy;
  for (let f = 0; f < 240; f += 1) {
    gy -= f < 120 ? 0.06 : 0.031;
    if (clamp) gy = Math.max(gy, FLOOR_GY);
    if (gy < min) min = gy;
  }
  return { gy, min };
};
const free = descend(false);
const held = descend(true);
check('(iv) signature descent without the clause crosses the domain lower bound',
  free.min < FLOOR_GY && free.gy < FLOOR_GY, `final gy ${free.gy}`);
check('(iv) signature descent with the clause never crosses and rests on the domain face',
  held.min === FLOOR_GY && held.gy === FLOOR_GY, `min ${held.min}, final ${held.gy}`);

const restAbove = (clamp) => {
  // A trajectory that settles above the floor (the OFF
  // take's minimum was gy 0.0198) must be bit-identical
  // with and without the clause.
  let gy = 3.0;
  const seq = [];
  for (let f = 0; f < 240; f += 1) {
    gy = Math.max(0.0198, gy - 0.05 * Math.exp(-f / 30));
    if (clamp) gy = Math.max(gy, FLOOR_GY);
    seq.push(gy);
  }
  return seq;
};
const seqFree = restAbove(false);
const seqHeld = restAbove(true);
check('(iv) trajectory that never reaches the floor is bit-identical with the clause',
  seqFree.length === seqHeld.length && seqFree.every((v, i) => v === seqHeld[i]));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

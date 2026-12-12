// FIX-R2-GS-FLOORVEL (review 2, GS-3, confirmed part
// only) — the velocity pass gains the domain floor stop
// the position pass's B2 clause always lacked on the
// velocity side.
//
// Defect (pre-fix): the position pass clamps
// pos.y = uDomainFloorY (B2) but nothing stops vel.y, so
// a particle resting on the domain floor keeps
// accumulating downward velocity step after step (every
// force pass adds gravity; the clamp only fixes the
// position). The velocity path had no uDomainFloorY
// anywhere — its only floor clause was B3's bounce
// against the SCENE floor (uFloorY), a different plane.
//
// Fix form (the B2 splicing discipline, mirrored): a
// builder option `domainFloor`, resolved from
// flip3dActive(config) exactly like the position side,
// splicing (a) the uDomainFloorY declaration into the
// velocity preamble and (b) the stop segment into the
// velocity tail as its final operation, right before
// the output write. Default builds stay byte-identical
// to SIM_VEL_FRAG; no new config key (the material gains
// the uniform next to the position material's, and the
// passes refill it per frame from the same value).
//
// Out of scope (recorded in the unit record):
// collisionContact semantics (separated as a design
// judgment) and the refuted test-breakage prophecy.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const count = (hay, needle) => hay.split(needle).length - 1;

const out = await build({
  entryPoints: [join(root, 'components/gpgpuShaderSimulationVelocity.ts')],
  bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
});
const lib = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);

const DECL = `  // Domain floor (FIX-R2-GS-FLOORVEL): the FLIP grid
  // domain's lower bound, the same mechanism quantity the
  // position pass's B2 clause clamps onto.
  uniform float uDomainFloorY;
`;
const SEGMENT = `    // Domain floor stop (FIX-R2-GS-FLOORVEL): at or
    // below the domain floor plane, the downward velocity
    // is shed — the position pass's clamp has a velocity
    // counterpart, so resting particles stop accumulating
    // downward velocity.
    if (pos.y <= uDomainFloorY && vel.y < 0.0) {
      vel.y = 0.0;
    }

`;
const OUTPUT_LINE = '    gl_FragColor = vec4(vel, phaseState);';

// ── (i) default build: byte-identical, no trace ──
const velDef = lib.buildVelocityFragment('');
assert.equal(velDef, lib.SIM_VEL_FRAG, '(i) default build === SIM_VEL_FRAG export');
assert.ok(!velDef.includes('uDomainFloorY'), '(i) default build carries no domain-floor uniform');
assert.ok(!velDef.includes('Domain floor stop'), '(i) default build carries no stop segment');

// ── (ii) variant form ──
const velVar = lib.buildVelocityFragment('', undefined, { domainFloor: true });
assert.notEqual(velVar, velDef, '(ii) domainFloor variant differs from stock');
assert.equal(count(velVar, DECL), 1, '(ii) variant carries the uDomainFloorY declaration exactly once');
assert.equal(count(velVar, SEGMENT), 1, '(ii) variant carries the stop segment exactly once');
assert.ok(
  velVar.indexOf(SEGMENT) >= 0 && velVar.indexOf(SEGMENT) + SEGMENT.length === velVar.lastIndexOf(OUTPUT_LINE),
  '(ii) the stop segment lands immediately before the final output write',
);
assert.equal(
  velVar.replace(DECL, '').replace(SEGMENT, ''),
  velDef,
  '(ii) variant minus the two splices === default build (byte)',
);
// Composed with the FLIP coupling (the configuration the
// option actually stands in): minus the splices === the
// couple-only build.
const velComposed = lib.buildVelocityFragment('', undefined, { domainFloor: true, flip3dCouple: true });
const velComposedBase = lib.buildVelocityFragment('', undefined, { flip3dCouple: true });
assert.equal(
  velComposed.replace(DECL, '').replace(SEGMENT, ''),
  velComposedBase,
  '(ii) composed with flip3dCouple: minus the splices === composed base (byte)',
);

// ── (iii) wiring pins (source level) ──
const assets = read('components/useGpgpuSimulationAssets.ts');
const passes = read('components/gpgpuSimulationPasses.ts');
assert.equal(
  count(assets, 'uDomainFloorY: { value: -flip3dHalfExtent(config) }'),
  2,
  '(iii) both materials (position + velocity) initialise uDomainFloorY from -flip3dHalfExtent(config)',
);
assert.equal(
  count(assets, 'domainFloor: flip3dActive(config)'),
  3,
  '(iii) all three resolution sites (2 position builds + velocityVariantOptions) resolve domainFloor from flip3dActive(config)',
);
assert.ok(
  passes.includes('if (velSimMat.uniforms.uDomainFloorY) velSimMat.uniforms.uDomainFloorY.value = -flip3dHalfExtent(config);'),
  '(iii) passes refill the velocity uniform per frame from -flip3dHalfExtent(config), guarded',
);
const keySurfaces = ['types/configGpgpu.ts', 'lib/appStateDefaultGpgpu.ts', 'lib/parameterCatalog.ts'].map(read).join('\n');
assert.ok(
  !keySurfaces.includes('domainFloor') && !keySurfaces.includes('uDomainFloorY'),
  '(iii) no new config key: domainFloor / uDomainFloorY appear in no key surface',
);

// ── (iv) JS mirror of the frame arithmetic ──
// Frame order in the product: velocity pass (forces add
// to vel; the stop segment is the tail's final op), then
// the position pass (integrate, then the B2 clamp). A
// particle resting on the floor under constant gravity:
const FLOOR = -112.5; // -flip3dHalfExtent at the GS-06 scene's extent (mechanism value, illustrative)
const G = -9.8 * 0.016; // one step of gravity on vel.y (illustrative rate)
const run = (withStop, steps) => {
  let pos = FLOOR; let vel = 0; const velEnds = [];
  for (let s = 0; s < steps; s++) {
    vel += G; // force accumulation (gravity)
    if (withStop && pos <= FLOOR && vel < 0) vel = 0; // tail stop (final op)
    pos += vel * 0.016 * 60; // position integration (dt * speed * 60 form)
    if (pos < FLOOR) pos = FLOOR; // B2 position clamp
    velEnds.push(vel);
  }
  return { pos, vel, velEnds };
};
{
  const stock = run(false, 120);
  assert.ok(stock.vel < -18, `(iv) WITHOUT the stop: vel.y accumulates downward without bound (120 steps -> ${stock.vel.toFixed(2)})`);
  assert.equal(stock.pos, FLOOR, '(iv) without the stop the position still rests on the floor (the clamp holds position only)');
  const fixed = run(true, 120);
  assert.ok(fixed.velEnds.every((v) => v === 0), '(iv) WITH the stop: vel.y is 0 at every step end — no accumulation');
  assert.equal(fixed.pos, FLOOR, '(iv) with the stop the particle rests on the floor');
  // A particle above the floor is untouched until it lands:
  const fall = (withStop) => {
    let pos = FLOOR + 10; let vel = 0; const traj = [];
    for (let s = 0; s < 30; s++) {
      vel += G;
      if (withStop && pos <= FLOOR && vel < 0) vel = 0;
      pos += vel * 0.016 * 60;
      if (pos < FLOOR) pos = FLOOR;
      traj.push([pos, vel]);
    }
    return traj;
  };
  const a = fall(false); const b = fall(true);
  const landIdx = a.findIndex(([p]) => p === FLOOR);
  assert.ok(landIdx > 0, '(iv) the falling particle lands within the window');
  for (let i = 0; i < landIdx; i++) assert.deepEqual(b[i], a[i], `(iv) trajectory above the floor is identical at step ${i}`);
}

console.log('velocity-domain-floor-stop.test: ALL PASS');

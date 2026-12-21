// Layer-1 test: path follow for the main pool
// (PATH-FOLLOW) — the resolution (own selection, per-path
// speeds, the look-ahead law, attachment slot resolution),
// the force twins (follow seek form, attachment spring,
// point-at-arc open clamp / closed wrap), and the shader
// wiring pins (the variant splices the chunk + helpers +
// uniforms; the default build stays free of all of it).
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = join(mkdtempSync(join(tmpdir(), 'path-follow-')), 'bundle.mjs');
writeFileSync(join(process.cwd(), 'scripts/.path-follow-entry.ts'), `
export { resolvePathFollow, pathFollowActive, parsePathFollowSpeeds, pathFollowSpeedAt, pathFollowForceTwin, encodePathAttachState, decodePathAttachState, pathAttachPoint, pathAttachForceTwin, PATH_FOLLOW_DEFAULT_SPEED } from '${process.cwd()}/lib/gpgpuPathFollow';
export { resolvePathAsset } from '${process.cwd()}/lib/gpgpuPathAssets';
export { buildVelocityFragment } from '${process.cwd()}/components/gpgpuShaderSimulationVelocity';
export { buildMainForcesFragment, VEL_FRAG_MAIN_FORCES } from '${process.cwd()}/components/gpgpuShaderSimulationVelocityMainForces';
export { normalizeGpgpuForceOrder } from '${process.cwd()}/lib/gpgpuForceOrder';
export { APP_STATE_DEFAULT_GPGPU } from '${process.cwd()}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(process.cwd(), 'scripts/.path-follow-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const near = (a, b, eps = 1e-5) => Math.abs(a - b) < eps;
const vecNear = (v, x, y, z, eps = 1e-4) => near(v.x, x, eps) && near(v.y, y, eps) && near(v.z, z, eps);

const TWO_PATHS = JSON.stringify([
  { name: 'line', closed: false, points: [[0, 0, 0], [10, 0, 0]] },
  { name: 'loop', closed: true, points: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]] },
]);
const base = { ...M.APP_STATE_DEFAULT_GPGPU, gpgpuSteerSeekPaths: TWO_PATHS };

// ── Resolution ─────────────────────────────────────────
{
  const r = M.resolvePathFollow({ ...base, gpgpuPathFollowEnabled: true, gpgpuPathFollowPathIndex: 1, gpgpuPathFollowSpeeds: [3, 4.5] });
  ok(r.active && r.pathIndex === 1 && r.path && r.path.name === 'loop', 'resolution picks the selected path');
  ok(near(r.speed, 4.5) && near(r.lookAhead, 4.5 * 0.25), 'the per-path speed resolves and the look-ahead is speed x 0.25');
  const clamped = M.resolvePathFollow({ ...base, gpgpuPathFollowEnabled: true, gpgpuPathFollowPathIndex: 9 });
  ok(clamped.pathIndex === 1 && near(clamped.speed, M.PATH_FOLLOW_DEFAULT_SPEED), 'an out-of-range index clamps and a missing speed defaults');
  ok(!M.resolvePathFollow({ ...base }).active, 'disabled resolves inactive');
  ok(!M.resolvePathFollow({ ...M.APP_STATE_DEFAULT_GPGPU, gpgpuPathFollowEnabled: true }).active, 'no path asset resolves inactive');
  ok(M.pathFollowSpeedAt(M.parsePathFollowSpeeds([0, -2, 'x', 5]), 3) === 5
    && M.pathFollowSpeedAt(M.parsePathFollowSpeeds([0]), 0) === M.PATH_FOLLOW_DEFAULT_SPEED,
    'invalid speed entries resolve to the default');
}

// ── Follow force twin ──────────────────────────────────
{
  const asset = M.resolvePathAsset(base);
  const line = asset.paths[0];
  // Particle beside the start, at rest: target is the
  // projection advanced by the look-ahead; strength 1 and
  // delta 1/60 make the step land exactly on the desired
  // velocity (the seek form's k = strength x delta x 60).
  const v = M.pathFollowForceTwin({ x: 0, y: 5, z: 0 }, { x: 0, y: 0, z: 0 }, line, 2, 0.5, 1, 1 / 60);
  const d = Math.hypot(0.5, -5, 0);
  ok(vecNear(v, (0.5 / d) * 2, (-5 / d) * 2, 0), 'the follow step aims at the look-ahead target at the path speed');
  ok(near(Math.hypot(v.x, v.y, v.z), 2), 'the desired speed is the resolved path speed');
  const half = M.pathFollowForceTwin({ x: 0, y: 5, z: 0 }, { x: 0, y: 0, z: 0 }, line, 2, 0.5, 0.5, 1 / 60);
  ok(near(Math.hypot(half.x, half.y, half.z), 1), 'strength scales the step');
}

// ── Attachment state + point ───────────────────────────
{
  const enc = M.encodePathAttachState(3.25, 1);
  const dec = M.decodePathAttachState(enc.arcValue, enc.pathValue);
  ok(dec && near(dec.arc, 3.25) && dec.pathIndex === 1, 'the attach state round-trips (path value = index + 1)');
  ok(M.decodePathAttachState(0, 0) === null, 'path value 0 is unattached');
  const asset = M.resolvePathAsset(base);
  const line = asset.paths[0];
  const loop = asset.paths[1];
  ok(vecNear(M.pathAttachPoint(line, 4), 4, 0, 0), 'point at arc on an open path');
  ok(vecNear(M.pathAttachPoint(line, 99), 10, 0, 0), 'an open path clamps the arc at the end');
  ok(vecNear(M.pathAttachPoint(loop, 41), 1, 0, 0), 'a closed path wraps the arc (total 40, arc 41 -> 1)');
  const pulled = M.pathAttachForceTwin({ x: 4, y: 3, z: 0 }, { x: 0, y: 0, z: 0 }, enc.arcValue, 1, asset.paths, 1, 1 / 60);
  ok(vecNear(pulled, -0.75, -3, 0), 'the hold pulls toward the attached point (arc 3.25 on path 0)');
  const free = M.pathAttachForceTwin({ x: 4, y: 3, z: 0 }, { x: 1, y: 2, z: 3 }, 0, 0, asset.paths, 1, 1 / 60);
  ok(vecNear(free, 1, 2, 3), 'an unattached particle is untouched');
}

// ── Attachment slot resolution ─────────────────────────
{
  const good = M.resolvePathFollow({
    ...base,
    gpgpuPathFollowAttachEnabled: true,
    gpgpuAttrNames: ['a', 'pathAttachArc', 'pathAttachPath', 'd'],
  });
  ok(good.attach.active && good.attach.arcSlot === 1 && good.attach.pathSlot === 2, 'reserved names in the first set resolve to their slots');
  const ext = M.resolvePathFollow({
    ...base,
    gpgpuPathFollowAttachEnabled: true,
    gpgpuAttrNames: ['a', 'b', 'c', 'd'],
    gpgpuAttrNames2: ['pathAttachArc', 'pathAttachPath', 'k', 'l'],
  });
  ok(!ext.attach.active, 'reserved names in the second set leave the hold inert (velocity pass reads slots 0..3)');
  ok(M.pathFollowActive({ ...base, gpgpuPathFollowAttachEnabled: true, gpgpuAttrNames: ['a', 'pathAttachArc', 'pathAttachPath', 'd'] }),
    'the variant stands on the attachment hold alone');
}

// ── Shader wiring pins ─────────────────────────────────
{
  const variant = M.buildVelocityFragment('', undefined, { pathFollow: true });
  ok(variant.includes('uPathFollowEnabled'), 'the variant preamble declares the follow uniforms');
  ok(variant.includes('kaloPathFollowPoint'), 'the variant helpers carry the follow walk');
  ok(variant.includes('uPathFollowAttachEnabled'), 'the variant carries the attachment hold');
  const stock = M.buildVelocityFragment('');
  ok(!stock.includes('uPathFollowEnabled') && !stock.includes('path-follow'), 'the default build is free of the follow variant');
  ok(M.buildMainForcesFragment() === M.VEL_FRAG_MAIN_FORCES, 'the default force assembly stays the historical string');
  const order = M.normalizeGpgpuForceOrder(undefined);
  // Pin re-recorded 2026-12-05 (SURFACE-FORCE integration): the
  // 'sheeter' chunk was appended after 'path-follow' under the same
  // append-only discipline, so the follow chunk now sits next-to-last;
  // its own placement relative to every earlier chunk is unchanged.
  ok(order[order.length - 4] === 'path-follow' && order[order.length - 3] === 'sheeter' && order[order.length - 2] === 'density-repel' && order[order.length - 1] === 'group-force', 'the follow chunk keeps its appended place (sheeter appended after it by SURFACE-FORCE, density-repel appended by XP §2-08, group-force appended last by unit U2-2)');
  const panel = readFileSync(join(process.cwd(), 'components/controlPanelGlobalDisplayGpgpuForcesCore.tsx'), 'utf8');
  ok(panel.includes('PathFollowSection') && panel.includes("updateConfig('gpgpuPathFollowSpeeds', parsed)"), 'the panel carries the follow section and the speeds draft');
  const d = M.APP_STATE_DEFAULT_GPGPU;
  ok(d.gpgpuPathFollowEnabled === false && d.gpgpuPathFollowStrength === 1 && d.gpgpuPathFollowPathIndex === 0
    && Array.isArray(d.gpgpuPathFollowSpeeds) && d.gpgpuPathFollowSpeeds.length === 0
    && d.gpgpuPathFollowAttachEnabled === false && d.gpgpuPathFollowAttachStrength === 1,
    'the six keys default off / inert');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');

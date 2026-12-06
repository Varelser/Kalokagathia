// PATH-STEERING (unit D1) — attachment capture and
// release: the resolution carries the two new numeric keys
// (both default 0 = legacy), the release gate opens the
// spring hold beyond the release distance, the capture
// twin springs an unattached particle toward the closest
// path point inside the capture radius, and the shader
// chunk carries both laws behind the new uniforms.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(mkdtempSync(join(tmpdir(), 'path-steering-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.path-steering-entry.ts'), `
export { resolvePathFollow, pathAttachForceTwin, pathAttachCaptureTwin, encodePathAttachState } from '${ROOT}/lib/gpgpuPathFollow';
export { buildVelocityFragment } from '${ROOT}/components/gpgpuShaderSimulationVelocity';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({ entryPoints: [join(ROOT, 'scripts/.path-steering-entry.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } };
const near = (a, b, eps = 1e-4) => Math.abs(a - b) < eps;

const TWO_PATHS = JSON.stringify([
  { name: 'line', closed: false, points: [[0, 0, 0], [10, 0, 0]] },
  { name: 'loop', closed: true, points: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]] },
]);
const base = { ...M.APP_STATE_DEFAULT_GPGPU, gpgpuSteerSeekPaths: TWO_PATHS };
const assetCfg = {
  ...base,
  gpgpuPathFollowAttachEnabled: true,
  gpgpuAttrNames: ['a', 'pathAttachArc', 'pathAttachPath', 'd'],
};

// ── Resolution ───────────────────────────────────────────
{
  const r = M.resolvePathFollow(assetCfg);
  ok(r.attach.active === true && r.attach.captureRadius === 0 && r.attach.releaseDistance === 0,
    'defaults resolve to no capture and no release (legacy)');
  const r2 = M.resolvePathFollow({ ...assetCfg, gpgpuPathFollowAttachRadius: 3.5, gpgpuPathFollowAttachRelease: 9 });
  ok(r2.attach.captureRadius === 3.5 && r2.attach.releaseDistance === 9, 'the resolution reads the two new keys');
  const r3 = M.resolvePathFollow({ ...assetCfg, gpgpuPathFollowAttachRadius: -2 });
  ok(r3.attach.captureRadius === 0, 'a negative radius clamps to 0');
}

// ── Release (twin) ───────────────────────────────────────
{
  const path = { name: 'p', points: [{ x: -10, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }], closed: false, cum: [0, 20], total: 20 };
  const st = M.encodePathAttachState(10, 0); // attached at arc 10 → point (0,0,0)
  const vel = { x: 0, y: 0, z: 0 };
  const held = M.pathAttachForceTwin({ x: 0, y: 3, z: 0 }, vel, st.arcValue, st.pathValue, [path], 1, 1 / 60, 0);
  ok(held.y < 0, 'release 0 keeps the hold at any distance (legacy)');
  const released = M.pathAttachForceTwin({ x: 0, y: 3, z: 0 }, vel, st.arcValue, st.pathValue, [path], 1, 1 / 60, 2);
  ok(released.x === 0 && released.y === 0 && released.z === 0, 'beyond the release distance the hold does not act');
  const within = M.pathAttachForceTwin({ x: 0, y: 1, z: 0 }, vel, st.arcValue, st.pathValue, [path], 1, 1 / 60, 2);
  ok(within.y < 0, 'inside the release distance the hold still acts');
}

// ── Capture (twin) ───────────────────────────────────────
{
  const path = { name: 'p', points: [{ x: -10, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }], closed: false, cum: [0, 20], total: 20 };
  const vel = { x: 0, y: 0, z: 0 };
  const captured = M.pathAttachCaptureTwin({ x: 2, y: 1.5, z: 0 }, vel, path, 2, 1, 1 / 60);
  ok(captured.y < 0 && near(captured.x, 0), 'inside the capture radius the spring pulls toward the closest path point');
  const outside = M.pathAttachCaptureTwin({ x: 2, y: 5, z: 0 }, vel, path, 2, 1, 1 / 60);
  ok(outside.x === 0 && outside.y === 0 && outside.z === 0, 'outside the capture radius nothing acts');
  const off = M.pathAttachCaptureTwin({ x: 2, y: 1.5, z: 0 }, vel, path, 0, 1, 1 / 60);
  ok(off.y === 0, 'radius 0 disables capture (legacy)');
}

// ── Shader wiring ────────────────────────────────────────
{
  const variant = M.buildVelocityFragment('', undefined, { pathFollow: true });
  ok(variant.includes('uPathFollowAttachRadius') && variant.includes('uPathFollowAttachRelease'),
    'the variant shader declares and uses the capture / release uniforms');
  ok(variant.includes('uPathFollowAttachRelease <= 0.0'), 'the shader keeps the hold unconditional while release is 0');
  const stock = M.buildVelocityFragment('');
  ok(!stock.includes('uPathFollowAttachRadius'), 'the stock shader stays free of the new uniforms');
}

console.log(`path-steering: ${pass} PASS / ${fail} FAIL`);
process.exit(fail > 0 ? 1 : 0);

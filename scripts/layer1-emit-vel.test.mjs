// Layer-1 test: emitter velocity law depth (EMIT-VEL) —
// the direct cone-angle and speed-distribution
// specification on the emitter list: parse + clamps +
// round-trip, the def conversions, the Ex law's properties
// (legacy identity at 0/0, cone containment, distribution
// bounds, direction preservation under the width law), the
// column pack's new lanes, and the bake wiring.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = join(mkdtempSync(join(tmpdir(), 'emit-vel-')), 'bundle.mjs');
writeFileSync(join(process.cwd(), 'scripts/.emit-vel-entry.ts'), `
export { parseEmitterList, serializeEmitterList, resolveEmitterList, emitterElementToDef, emitterDefToListElement, packEmitterColumnData, EMITTER_COLUMN_LAYOUT } from '${process.cwd()}/lib/gpgpuEmitterList';
export { directedInitialVelocity, directedInitialVelocityEx } from '${process.cwd()}/lib/gpgpuLifecycle';
export { buildGpgpuInitialData } from '${process.cwd()}/lib/gpgpuInitialData';
export { buildVelocityHelpers } from '${process.cwd()}/components/gpgpuShaderSimulationVelocityHelpers';
export { APP_STATE_DEFAULT_GPGPU } from '${process.cwd()}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(process.cwd(), 'scripts/.emit-vel-entry.ts')],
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

const EL = (over) => ({
  shape: 'sphere', respawnShape: 'auto', pos: [0, 0, 0], rot: [0, 0, 0], scale: 1,
  velMode: 'directed', velDir: [0, 0, 1], velSpeed: 4, velSpread: 0.3,
  weight: 1, lightUnit: 1, weightFromLight: false, ...over,
});
const cfg = (elements) => ({ ...M.APP_STATE_DEFAULT_GPGPU, gpgpuEmitters: M.serializeEmitterList(elements) });

// ── Parse / clamps / round-trip ────────────────────────
{
  const [el] = M.parseEmitterList(JSON.stringify([EL({ velConeAngle: 30, velSpeedWidth: 0.5 })]));
  ok(el.velConeAngle === 30 && el.velSpeedWidth === 0.5, 'the direct values parse');
  const [clamped] = M.parseEmitterList(JSON.stringify([EL({ velConeAngle: 270, velSpeedWidth: 2 })]));
  ok(clamped.velConeAngle === 180 && clamped.velSpeedWidth === 1, 'the values clamp (cone 0..180, width 0..1)');
  const [neg] = M.parseEmitterList(JSON.stringify([EL({ velConeAngle: -5, velSpeedWidth: -1 })]));
  ok(neg.velConeAngle === 0 && neg.velSpeedWidth === 0, 'negative values resolve to the legacy law (0)');
  const [plain] = M.parseEmitterList(JSON.stringify([EL({})]));
  ok(plain.velConeAngle === 0 && plain.velSpeedWidth === 0, 'unauthored fields default to 0');
  const round = M.parseEmitterList(M.serializeEmitterList([EL({ velConeAngle: 12.5, velSpeedWidth: 0.25 })]));
  ok(round[0].velConeAngle === 12.5 && round[0].velSpeedWidth === 0.25, 'the values round-trip through serialise');
}

// ── Def conversions + resolution ───────────────────────
{
  const def = M.emitterElementToDef(EL({ velConeAngle: 45, velSpeedWidth: 0.4 }));
  ok(def.initialVelocity.mode === 'directed' && def.initialVelocity.coneAngle === 45 && def.initialVelocity.speedWidth === 0.4,
    'the element carries the direct values into the def');
  const res = M.resolveEmitterList(cfg([EL({ velConeAngle: 45, velSpeedWidth: 0.4 })]));
  ok(res.emitters[0].velocity && res.emitters[0].velocity.coneAngle === 45 && res.emitters[0].velocity.speedWidth === 0.4,
    'the resolution carries them into the velocity spec');
  const back = M.emitterDefToListElement({ ...M.APP_STATE_DEFAULT_GPGPU, gpgpuEmitterVelMode: 'directed' });
  ok(back.velConeAngle === 0 && back.velSpeedWidth === 0, 'the single-emitter migration carries the legacy law (0/0)');
}

// ── The Ex law ─────────────────────────────────────────
{
  const base = { x: 0, y: 0, z: 1 };
  let legacySame = true;
  let coneOk = true;
  let widthBounds = true;
  let widthDirSame = true;
  for (let i = 0; i < 64; i++) {
    const u = (i % 8 + 0.5) / 8;
    const v = (Math.floor(i / 8) + 0.5) / 8;
    const legacy = M.directedInitialVelocity(base, u, v, 4, 0.3);
    const ex0 = M.directedInitialVelocityEx(base, u, v, 4, 0.3, 0, 0);
    if (!(near(legacy.x, ex0.x, 1e-9) && near(legacy.y, ex0.y, 1e-9) && near(legacy.z, ex0.z, 1e-9))) legacySame = false;
    // Cone 30, spread 0: magnitude is exactly the speed,
    // direction stays within the cone around +Z.
    const cone = M.directedInitialVelocityEx(base, u, v, 4, 0, 30, 0);
    const cm = Math.hypot(cone.x, cone.y, cone.z);
    if (!near(cm, 4, 1e-4)) coneOk = false;
    if (!(cone.z / cm >= Math.cos((30 * Math.PI) / 180) - 1e-6)) coneOk = false;
    // Width 0.5: magnitude within [2, 6], direction equal
    // to the legacy direction.
    const wide = M.directedInitialVelocityEx(base, u, v, 4, 0.3, 0, 0.5);
    const wm = Math.hypot(wide.x, wide.y, wide.z);
    if (!(wm >= 2 - 1e-6 && wm <= 6 + 1e-6)) widthBounds = false;
    const lm = Math.hypot(legacy.x, legacy.y, legacy.z);
    const dot = (wide.x * legacy.x + wide.y * legacy.y + wide.z * legacy.z) / (wm * lm);
    if (!near(dot, 1, 1e-4)) widthDirSame = false;
  }
  ok(legacySame, 'at 0/0 the Ex law is the legacy law verbatim');
  ok(coneOk, 'the cone law keeps every direction inside the cone at the exact speed (spread 0)');
  ok(widthBounds, 'the width law keeps magnitudes inside [centre(1-w), centre(1+w)]');
  ok(widthDirSame, 'the width law leaves the direction law untouched');
}

// ── Column pack lanes ──────────────────────────────────
{
  const res = M.resolveEmitterList(cfg([EL({ velConeAngle: 30, velSpeedWidth: 0.5 })]));
  const layout = M.EMITTER_COLUMN_LAYOUT;
  const data = new Float32Array(4096 * 4);
  const pack = M.packEmitterColumnData(data, layout, res);
  const a = (pack.emittersBase) * 4;
  ok(data[a + 23] === 30 && data[a + 27] === 0.5, 'the pack writes cone -> T5.w and width -> T6.w');
  const legacy = M.resolveEmitterList(cfg([EL({})]));
  const data2 = new Float32Array(4096 * 4);
  const pack2 = M.packEmitterColumnData(data2, layout, legacy);
  const a2 = (pack2.emittersBase) * 4;
  ok(data2[a2 + 23] === 0 && data2[a2 + 27] === 0, 'legacy elements pack 0 in both lanes (packs stay byte-identical)');
}

// ── Bake + GLSL wiring ─────────────────────────────────
{
  const res = M.resolveEmitterList(cfg([EL({ velConeAngle: 25, velSpeedWidth: 0 })]));
  const baked = M.buildGpgpuInitialData(32, 10, 'sphere', 7, 10, null, { emitterList: res.emitters });
  let inCone = true;
  let anyVel = false;
  for (let i = 0; i < 32 * 32; i++) {
    const vx = baked.velData[i * 4];
    const vy = baked.velData[i * 4 + 1];
    const vz = baked.velData[i * 4 + 2];
    const m = Math.hypot(vx, vy, vz);
    if (m > 0.01) {
      anyVel = true;
      if (!(vz / m >= Math.cos((25 * Math.PI) / 180) - 1e-4)) inCone = false;
    }
  }
  ok(anyVel && inCone, 'the bake applies the cone law to the element particles');
  const helpers = M.buildVelocityHelpers({ emitterList: true });
  ok(helpers.includes('kaloEmitterDirectedVelocityEx') && helpers.includes('emT5.w'), 'the list GLSL carries the Ex law over the record lanes');
  ok(!M.buildVelocityHelpers({}).includes('kaloEmitterDirectedVelocityEx'), 'the stock helpers stay free of the Ex law');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');

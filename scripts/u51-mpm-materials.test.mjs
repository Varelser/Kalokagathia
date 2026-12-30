// U5-1 stage 1 — MPM material contract: registry (steps
// 2–3), preset identification, verification A (the old path
// is invariant), and verification B (the common elastic
// part, step 4).
//
// What is pinned here:
//  (A) Old-path invariance at the resolution point:
//      resolveMpm's verdicts and reasons for the disabled /
//      sand / unregistered-preset / unspecified cases are
//      exactly the pre-registry verdicts, and a config
//      battery's resolved plans digest to the same value
//      as the base tree's (the DIGEST lines are printed for
//      the implementation record's cross-tree comparison;
//      the twin digest likewise pins the untouched twin).
//  (R) The layer-2 registry: exactly one material (sand,
//      preset 0, dpv=6); identification by preset and by
//      id; the layer-3 state contract (F = post-return
//      elastic gradient — the checkpoint "fp" slot is this
//      F; C = APIC; Jp = never-updated slot, initial 1);
//      the parameter contract (14 used keys, exactly one
//      inert key: gpgpuMpmHardening); the capability split
//      (live / bake generation / bake playback true,
//      resume / transfer false); WebGPU-only paths.
//  (B) The common elastic part (fixed corotational):
//      identity and pure rotation give zero stress; a
//      uniaxial stretch matches the closed form; simple
//      shear matches the closed-form polar factor and the
//      Kirchhoff stress is symmetric; the stress is the
//      energy's gradient (central differences) at a
//      generic deformation.
//  (W) The authoring form (step 3): the preset description
//      selects the material by name, keeps the saved value
//      as the legacy number and states the no-silent-
//      substitution rule; the phi description carries the
//      effective-angle note; the hardening description
//      states the key does not act for sand.
// Run: node scripts/u51-mpm-materials.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u51-mpm-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { resolveMpm, createMpmTwinState, stepMpmTwin, buildMpmColumnScene } from './lib/gpgpuMpm.ts';
      export {
        MPM_MATERIAL_REGISTRY, MPM_MATERIAL_SAND, mpmMaterialByPreset, mpmMaterialById,
      } from './lib/gpgpuMpmMaterials.ts';
      export { mpmFixedCorotationalStress, mpmFixedCorotationalEnergy } from './lib/gpgpuMpmElastic.ts';
      export { getParameterDescription } from './lib/parameterDescriptions.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const dc = M.DEFAULT_CONFIG;
const on = { ...dc, gpgpuMpmEnabled: true };

// ── (A) Old-path invariance ─────────────────────────────
check('A: disabled resolves inactive with the shipped reason',
  M.resolveMpm(dc).active === false && M.resolveMpm(dc).inactiveReason === 'enable key off');
check('A: enabled sand (preset 0) resolves active',
  M.resolveMpm(on).active === true && M.resolveMpm(on).inactiveReason === '');
// U5-2 #531 supersedes the stage-1 pin that stood here:
// preset 1 is snow now and resolves active (the stage-2
// unit's dedicated tests pin the snow resolution itself).
check('A: preset 1 resolves active as snow (U5-2 #531)',
  M.resolveMpm({ ...on, gpgpuMpmMaterialPreset: 1 }).active === true
  && M.resolveMpm({ ...on, gpgpuMpmMaterialPreset: 1 }).inactiveReason === '');
check('A: preset 999 resolves inactive with the shipped reason',
  M.resolveMpm({ ...on, gpgpuMpmMaterialPreset: 999 }).inactiveReason === 'material preset out of scope (sand only)');
check('A: unspecified preset defaults to sand and resolves active',
  M.resolveMpm({ gpgpuMpmEnabled: true }).active === true);
// Stage 2 (determination-u51-stage2-20261223, hole 1-b)
// supersedes the stage-1 pin that stood here: a negative
// preset no longer clamps into sand — it resolves inactive
// with the invalid-value reason. The clamped field remains
// as the diagnostic number.
check('A: negative preset resolves inactive (stage 2, hole 1-b)',
  M.resolveMpm({ ...on, gpgpuMpmMaterialPreset: -5 }).materialPreset === 0
  && M.resolveMpm({ ...on, gpgpuMpmMaterialPreset: -5 }).active === false
  && M.resolveMpm({ ...on, gpgpuMpmMaterialPreset: -5 }).inactiveReason === 'material preset value invalid (integers 0-999 only)');

// Resolved-plan digest over a config battery: printed so the
// implementation record can compare base tree vs this tree.
const battery = [
  dc, on,
  { ...on, gpgpuMpmPhi: 5 }, { ...on, gpgpuMpmPhi: 60 }, { ...on, gpgpuMpmPhi: 100 },
  { ...on, gpgpuMpmYoungsModulus: 1e4, gpgpuMpmPoissonRatio: 0 },
  { ...on, gpgpuMpmYoungsModulus: 1e7, gpgpuMpmPoissonRatio: 0.49 },
  { ...on, gpgpuMpmAlphaScale: 0.5 }, { ...on, gpgpuMpmAlphaScale: 3 },
  { ...on, gpgpuMpmGridResolution: 32 }, { ...on, gpgpuMpmGridResolution: 256 },
  { ...on, gpgpuMpmTensileCutoff: 100 }, { ...on, gpgpuMpmHardening: 10 },
  { ...on, gpgpuMpmFloorNoslipLowest: true },
  { ...on, gpgpuMpmMaterialPreset: 1 }, { ...on, gpgpuMpmMaterialPreset: 999 },
  { ...on, gpgpuMpmDensity: 5000, gpgpuMpmDomainSize: 0.1 },
];
const planDigest = createHash('sha256')
  .update(JSON.stringify(battery.map((c) => M.resolveMpm(c))))
  .digest('hex');
console.log(`DIGEST-PLANS ${planDigest}`);

// Twin digest: a small column scene stepped with the
// resolved default sand plan; the twin is untouched by this
// unit, so the digest must equal the base tree's.
{
  const plan = M.resolveMpm(on);
  const ge = plan.gridResolutionEffective;
  const grid = { dim: { x: ge, y: ge, z: ge }, min: { ...plan.domainMin }, dx: plan.dx };
  const scene = M.buildMpmColumnScene({ grid, halfWidth: 0.25, aspect: 1.6, zLayers: 4 });
  const state = M.createMpmTwinState(scene.positions, grid);
  const params = {
    dt: 2.5e-4, mu: plan.mu, bulkK: plan.bulkK, eta: plan.eta, etaPsi: plan.etaPsi,
    tensileCutoff: plan.tensileCutoff, hardening: plan.hardening,
    particleMass: plan.particleMass, particleVolume: plan.particleVolume,
    fixedScale: plan.fixedScale, gravityAccel: -9.8,
  };
  for (let s = 0; s < 20; s++) M.stepMpmTwin(state, params);
  const h = createHash('sha256');
  for (const arr of [state.pos, state.F, state.C, state.Jp]) {
    h.update(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength));
  }
  console.log(`DIGEST-TWIN ${h.digest('hex')}`);
  check('A: twin scene steps finite', state.pos.every((v) => Number.isFinite(v)));
}

// ── (R) Registry ────────────────────────────────────────
const reg = M.MPM_MATERIAL_REGISTRY;
const sand = M.MPM_MATERIAL_SAND;
check('R: exactly two registered materials (sand, then snow — U5-2 #531)', reg.length === 2 && reg[0] === sand && reg[1].id === 'snow');
check('R: sand identity (id / preset / names)',
  sand.id === 'sand' && sand.preset === 0 && sand.nameJa === '砂' && sand.nameEn === 'Sand');
check('R: identification by preset', M.mpmMaterialByPreset(0) === sand
  && M.mpmMaterialByPreset(1) === reg[1] && M.mpmMaterialByPreset(999) === undefined);
check('R: identification by id', M.mpmMaterialById('sand') === sand && M.mpmMaterialById('snow') === reg[1]);
check('R: versions are carried (spec / constitutive / parameters / state schema)',
  sand.specVersion !== '' && sand.constitutiveId === 'drucker-prager-stress-space'
  && sand.formulaVersion === 'dpv=6' && sand.parameterVersion !== '' && sand.stateSchemaVersion !== '');
check('R: state contract slots are F, C, Jp in order',
  sand.state.map((s) => s.name).join(',') === 'F,C,Jp');
const slotF = sand.state[0], slotC = sand.state[1], slotJp = sand.state[2];
check('R: F is the post-return elastic gradient; the checkpoint fp slot is this F',
  /elastic/i.test(slotF.meaning) && slotF.meaning.includes('fp'));
check('R: C is the APIC affine matrix', /APIC/.test(slotC.meaning));
check('R: Jp initial value is 1 and it never updates for sand',
  slotJp.initial === '1.' && slotJp.updateTiming.startsWith('Never'));
check('R: hardening does not act for sand', sand.hardening.acts === false);
const MPM_KEYS = [
  'gpgpuMpmEnabled', 'gpgpuMpmGridResolution', 'gpgpuMpmSubsteps', 'gpgpuMpmMaterialPreset',
  'gpgpuMpmPhi', 'gpgpuMpmTensileCutoff', 'gpgpuMpmHardening', 'gpgpuMpmYoungsModulus',
  'gpgpuMpmPoissonRatio', 'gpgpuMpmDensity', 'gpgpuMpmAlphaScale', 'gpgpuMpmDomainSize',
  'gpgpuMpmSubstepMaxDt', 'gpgpuMpmMaxSubsteps', 'gpgpuMpmFloorNoslipLowest',
];
check('R: parameter contract covers exactly the 15 MPM keys',
  sand.usedKeys.length === 14 && sand.inertKeys.length === 1
  && sand.inertKeys[0].key === 'gpgpuMpmHardening'
  && [...sand.usedKeys, sand.inertKeys[0].key].slice().sort().join(',') === MPM_KEYS.slice().sort().join(','),
  `used=${sand.usedKeys.length} inert=${sand.inertKeys.map((k) => k.key)}`);
check('R: capabilities split (live/bake true; resume/transfer false)',
  sand.capabilities.live === true && sand.capabilities.bakeGeneration === true
  && sand.capabilities.bakePlayback === true && sand.capabilities.resume === false
  && sand.capabilities.transfer === false);
check('R: WebGPU-only path', sand.paths.length === 1 && sand.paths[0] === 'webgpu');

// ── (B) Common elastic part: fixed corotational ─────────
const E = 1.0e5, NU = 0.3;
const mu = E / (2 * (1 + NU));
const lambda = (E * NU) / ((1 + NU) * (1 - 2 * NU));
const I9 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const maxAbs = (a) => Math.max(...a.map((v) => Math.abs(v)));

const rI = M.mpmFixedCorotationalStress(I9, mu, lambda);
check('B: identity gives zero stress, J = 1, zero energy',
  maxAbs(rI.P) < 1e-9 && maxAbs(rI.tau) < 1e-9 && Math.abs(rI.J - 1) < 1e-12 && Math.abs(rI.energy) < 1e-9,
  `maxP=${maxAbs(rI.P)} J=${rI.J} E=${rI.energy}`);

// Pure rotation about (1,2,3)/sqrt(14), angle 0.7 (Rodrigues).
{
  const ax = [1, 2, 3].map((v) => v / Math.sqrt(14));
  const th = 0.7, c = Math.cos(th), s = Math.sin(th), C = 1 - c;
  const [x, y, z] = ax;
  const R = [
    c + x * x * C, x * y * C - z * s, x * z * C + y * s,
    y * x * C + z * s, c + y * y * C, y * z * C - x * s,
    z * x * C - y * s, z * y * C + x * s, c + z * z * C,
  ];
  const r = M.mpmFixedCorotationalStress(R, mu, lambda);
  check('B: pure rotation gives zero stress and zero energy',
    maxAbs(r.P) < 1e-6 && Math.abs(r.energy) < 1e-6 && Math.abs(r.J - 1) < 1e-9,
    `maxP=${maxAbs(r.P)} E=${r.energy} J=${r.J}`);
}

// Uniaxial stretch diag(1.1, 1, 1): closed form.
{
  const F = [1.1, 0, 0, 0, 1, 0, 0, 0, 1];
  const r = M.mpmFixedCorotationalStress(F, mu, lambda);
  const eps = 0.1;
  const p11 = (2 * mu + lambda) * eps;
  const p22 = lambda * eps * 1.1;
  check('B: uniaxial stretch matches the closed form',
    Math.abs(r.P[0] - p11) < 1e-6 && Math.abs(r.P[4] - p22) < 1e-6 && Math.abs(r.P[8] - p22) < 1e-6
    && Math.abs(r.P[1]) < 1e-9 && Math.abs(r.tau[0] - p11 * 1.1) < 1e-6 && Math.abs(r.tau[4] - p22) < 1e-6
    && Math.abs(r.J - 1.1) < 1e-12,
    `P=${r.P.map((v) => v.toFixed(3))} expected ${p11.toFixed(3)}/${p22.toFixed(3)}`);
}

// Simple shear, gamma = 0.3: closed-form polar factor.
{
  const g = 0.3;
  const F = [1, g, 0, 0, 1, 0, 0, 0, 1];
  const n = Math.sqrt(4 + g * g);
  const R = [2 / n, g / n, 0, -g / n, 2 / n, 0, 0, 0, 1];
  const r = M.mpmFixedCorotationalStress(F, mu, lambda);
  const Pexp = F.map((v, i) => 2 * mu * (v - R[i]));
  const dP = Math.max(...r.P.map((v, i) => Math.abs(v - Pexp[i])));
  check('B: simple shear matches the closed-form polar factor (J = 1)',
    dP < 1e-6 && Math.abs(r.J - 1) < 1e-12, `dP=${dP} J=${r.J}`);
  check('B: Kirchhoff stress is symmetric under shear',
    Math.abs(r.tau[1] - r.tau[3]) < 1e-6 && Math.abs(r.tau[2] - r.tau[6]) < 1e-6
    && Math.abs(r.tau[5] - r.tau[7]) < 1e-6,
    `tau=${r.tau.map((v) => v.toFixed(2))}`);
}

// Generic deformation: stress is the energy gradient.
{
  const rot = (ax, th) => {
    const [x, y, z] = ax;
    const c = Math.cos(th), s = Math.sin(th), C = 1 - c;
    return [
      c + x * x * C, x * y * C - z * s, x * z * C + y * s,
      y * x * C + z * s, c + y * y * C, y * z * C - x * s,
      z * x * C - y * s, z * y * C + x * s, c + z * z * C,
    ];
  };
  const mul = (A, B) => Array.from({ length: 9 }, (_, i) => {
    const r = Math.floor(i / 3), cc = i % 3;
    return A[r * 3] * B[cc] + A[r * 3 + 1] * B[3 + cc] + A[r * 3 + 2] * B[6 + cc];
  });
  const F = mul(mul(rot([0, 0, 1], 0.4), [1.2, 0, 0, 0, 0.9, 0, 0, 0, 1.05]), rot([1, 0, 0], 0.2));
  const r = M.mpmFixedCorotationalStress(F, mu, lambda);
  check('B: stress result energy equals the energy function',
    Math.abs(r.energy - M.mpmFixedCorotationalEnergy(F, mu, lambda)) < 1e-9,
    `${r.energy} vs ${M.mpmFixedCorotationalEnergy(F, mu, lambda)}`);
  const h = 1e-6;
  let worst = 0;
  for (let i = 0; i < 9; i++) {
    const Fp = F.slice(); Fp[i] += h;
    const Fm = F.slice(); Fm[i] -= h;
    const fd = (M.mpmFixedCorotationalEnergy(Fp, mu, lambda) - M.mpmFixedCorotationalEnergy(Fm, mu, lambda)) / (2 * h);
    worst = Math.max(worst, Math.abs(fd - r.P[i]));
  }
  check('B: P is the energy gradient (central differences)', worst < 1e-3, `worst=${worst}`);
}

// ── (W) Authoring form ──────────────────────────────────
const dPreset = M.getParameterDescription('gpgpuMpmMaterialPreset') ?? '';
check('W: preset is selected by name; the saved value stays the legacy number',
  dPreset.includes('名前で選ぶ') && dPreset.includes('砂') && dPreset.includes('番号'));
check('W: no silent substitution of unregistered numbers',
  dPreset.includes('置き換え'));
const dPhi = M.getParameterDescription('gpgpuMpmPhi') ?? '';
check('W: phi carries the effective-angle note', dPhi.includes('低く出る'));
const dHard = M.getParameterDescription('gpgpuMpmHardening') ?? '';
check('W: hardening is shown as not acting for sand (Jp note)', dHard.includes('Jp'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

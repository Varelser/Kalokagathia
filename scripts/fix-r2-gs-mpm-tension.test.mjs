// FIX-R2-GS-MPM-TENSION (REVIEW2 finding GS-13) —
// re-implementation for the rebuild queue (the original
// isolated tree was lost; this test is a re-creation
// from the unit manifest, pinning the same behaviour
// as the original 19 checks).
//
// The defect: in the tensile band -tensileCutoff <= P < 0
// the closed-form radial return can overshoot —
// qn = q - 3*mu*dg goes negative (with etaPsi = 0 it is
// exactly eta*P), so s is scaled by qn/q < 0 and the
// deviator's direction flips; the returned state sits
// outside the cone while fAfter reads ~0 on its
// extension. The fix adds one overshoot guard inside
// the radial return of BOTH twins (TS mpmConstitutiveStep
// and WGSL mpmConstitutive): qn < 0 drops the trial
// state to the apex projection. At the default
// (tensileCutoff = 0) the band is empty — qn < 0 needs
// P < 0, which the apex branch already takes — so the
// default behaviour is bit-identical, pinned by the
// cutoff=0 grid below against a guard-free reference
// implementation of the original algorithm.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-gs-mpm-tension-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
const vecNear = (a, b) => a.every((v, i) => near(v, b[i]));
const isZeroVec = (a) => a.every((v) => v === 0);

await build({
  stdin: {
    contents: `
      export { mpmConstitutiveStep } from './lib/gpgpuMpm.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { mpmConstitutiveStep } = lib;

// Guard-free reference: the ORIGINAL algorithm, written
// out independently so the pins below compare the fixed
// implementation against the pre-fix closed form.
function referenceStep(e, p) {
  const trE = e[0] + e[1] + e[2];
  const s = [
    2 * p.mu * (e[0] - trE / 3),
    2 * p.mu * (e[1] - trE / 3),
    2 * p.mu * (e[2] - trE / 3),
  ];
  const P = -p.bulkK * trE;
  const q = Math.sqrt(1.5 * (s[0] * s[0] + s[1] * s[1] + s[2] * s[2]));
  const tauTrial = [s[0] - P, s[1] - P, s[2] - P];
  const f = q - p.eta * P;
  if (f <= 0) {
    return { tau: tauTrial, eNew: [e[0], e[1], e[2]], fAfter: f, projected: false, apex: false };
  }
  if (P < -p.tensileCutoff) {
    return { tau: [0, 0, 0], eNew: [0, 0, 0], fAfter: 0, projected: false, apex: true };
  }
  const dg = f / (3 * p.mu + p.eta * p.bulkK * p.etaPsi);
  const qn = q - 3 * p.mu * dg;
  const Pn = P + p.bulkK * p.etaPsi * dg;
  const ratio = q > 1e-12 ? qn / q : 0;
  const sn = [s[0] * ratio, s[1] * ratio, s[2] * ratio];
  const eNew = [
    sn[0] / (2 * p.mu) - Pn / (3 * p.bulkK),
    sn[1] / (2 * p.mu) - Pn / (3 * p.bulkK),
    sn[2] / (2 * p.mu) - Pn / (3 * p.bulkK),
  ];
  const tau = [sn[0] - Pn, sn[1] - Pn, sn[2] - Pn];
  return { tau, eNew, fAfter: qn - p.eta * Pn, projected: true, apex: false };
}
const sameResult = (a, b) => vecNear(a.tau, b.tau) && vecNear(a.eNew, b.eNew)
  && near(a.fAfter, b.fAfter) && a.projected === b.projected && a.apex === b.apex;
// The true yield of a returned state, recomputed from
// its returned strain — what the flipped pre-fix return
// hides behind its ~0 fAfter.
function trueYield(eNew, p) {
  const trE = eNew[0] + eNew[1] + eNew[2];
  const s = [
    2 * p.mu * (eNew[0] - trE / 3),
    2 * p.mu * (eNew[1] - trE / 3),
    2 * p.mu * (eNew[2] - trE / 3),
  ];
  const P = -p.bulkK * trE;
  const q = Math.sqrt(1.5 * (s[0] * s[0] + s[1] * s[1] + s[2] * s[2]));
  return q - p.eta * P;
}

const BASE = { mu: 10000, bulkK: 20000, eta: 0.6 };

// ── T1/T2: in-band overshoot lands on the apex ────────
{
  const p = { ...BASE, etaPsi: 0, tensileCutoff: 3000 };
  const e = [0.02, 0, 0];
  const fixed = mpmConstitutiveStep(e, p);
  check('T1 etaPsi=0 in-band overshoot lands on the apex projection',
    fixed.apex === true && fixed.projected === false
    && isZeroVec(fixed.tau) && isZeroVec(fixed.eNew) && fixed.fAfter === 0,
  JSON.stringify(fixed));
  const ref = referenceStep(e, p);
  check('T1 the guard-free form flips the deviator and sits outside the cone',
    ref.projected === true && trueYield(ref.eNew, p) > 0,
  `trueYield=${trueYield(ref.eNew, p)}`);
  check('T1 the fixed return has true yield 0', trueYield(fixed.eNew, p) === 0,
    `trueYield=${trueYield(fixed.eNew, p)}`);

  const p2 = { ...BASE, etaPsi: 0.05, tensileCutoff: 3000 };
  const fixed2 = mpmConstitutiveStep(e, p2);
  check('T2 etaPsi>0 in-band overshoot also lands on the apex projection',
    fixed2.apex === true && fixed2.projected === false
    && isZeroVec(fixed2.tau) && isZeroVec(fixed2.eNew) && fixed2.fAfter === 0,
  JSON.stringify(fixed2));
}

// ── Hydrostatic tension inside the band ───────────────
{
  const p = { ...BASE, etaPsi: 0, tensileCutoff: 4000 };
  const e = [0.125 / 3, 0.125 / 3, 0.125 / 3]; // P = -2500, q = 0
  const fixed = mpmConstitutiveStep(e, p);
  check('hydrostatic tension (P=-2500) lands on the apex, not an unprojected return',
    fixed.apex === true && fixed.projected === false && isZeroVec(fixed.eNew),
  JSON.stringify(fixed));
}

// ── T3: a landable in-band return is unchanged ────────
{
  const p = { ...BASE, etaPsi: 0.3, tensileCutoff: 3000 };
  const e = [0.021, -0.02, 0];
  const fixed = mpmConstitutiveStep(e, p);
  const ref = referenceStep(e, p);
  check('T3 landable in-band return matches the closed-form radial return',
    fixed.projected === true && fixed.apex === false && sameResult(fixed, ref),
  `fixed=${JSON.stringify(fixed)} ref=${JSON.stringify(ref)}`);
}

// ── Unchanged territory ───────────────────────────────
{
  const p = { ...BASE, etaPsi: 0, tensileCutoff: 0 };
  const elas = mpmConstitutiveStep([-1e-6, -1e-6, -1e-6], p);
  check('elastic state passes through unchanged',
    elas.projected === false && elas.apex === false && sameResult(elas, referenceStep([-1e-6, -1e-6, -1e-6], p)),
  JSON.stringify(elas));
  const deep = mpmConstitutiveStep([0.3, 0.3, 0.3], p);
  check('P < -cutoff apex branch is unchanged',
    deep.apex === true && deep.projected === false && sameResult(deep, referenceStep([0.3, 0.3, 0.3], p)),
  JSON.stringify(deep));
  const pC = { ...BASE, etaPsi: 0, tensileCutoff: 3000 };
  const comp = mpmConstitutiveStep([-0.02, 0, 0], pC);
  check('compressive yield (etaPsi=0) matches the closed form, no apex',
    comp.apex === false && sameResult(comp, referenceStep([-0.02, 0, 0], pC)),
  JSON.stringify(comp));
}

// ── Source-shape pins ─────────────────────────────────
{
  const ts = readFileSync(join(ROOT, 'lib/gpgpuMpm.ts'), 'utf8');
  const qnAt = ts.indexOf('const qn = q - 3 * p.mu * dg;');
  const guardAt = ts.indexOf('if (qn < 0)', qnAt);
  const pnAt = ts.indexOf('const Pn', qnAt);
  check('TS pin: the qn < 0 guard sits inside the radial return',
    qnAt >= 0 && guardAt > qnAt && guardAt < pnAt,
  `qn@${qnAt} guard@${guardAt} Pn@${pnAt}`);

  const wgslSrc = readFileSync(join(ROOT, 'lib/webgpuCompute.ts'), 'utf8');
  const fnAt = wgslSrc.indexOf('fn mpmConstitutive');
  const fnEnd = wgslSrc.indexOf('const MPM_INIT_WGSL');
  const body = fnAt >= 0 ? wgslSrc.slice(fnAt, fnEnd) : '';
  check('WGSL pin: the qn < 0.0 guard exists in mpmConstitutive',
    body.includes('if (qn < 0.0)'));
  const wQn = body.indexOf('let qn = q - 3.0 * mu * dg;');
  const wGuard = body.indexOf('if (qn < 0.0)');
  const wScale = body.indexOf('sn = s * (qn / q)');
  check('WGSL pin: the guard sits after qn, before the s scaling',
    wQn >= 0 && wGuard > wQn && wGuard < wScale,
  `qn@${wQn} guard@${wGuard} scale@${wScale}`);
  const guardBlock = wGuard >= 0 ? body.slice(wGuard, body.indexOf('let Pn', wGuard)) : '';
  check('WGSL pin: the guard zeroes tau / eNew and raises the apex flag',
    guardBlock.includes('out.tau = vec3f(0.0)')
    && guardBlock.includes('out.eNew = vec3f(0.0)')
    && guardBlock.includes('out.apex = 1u'),
  guardBlock);
}

// ── cutoff=0 grid: the guard can never fire, so every
// cell must equal the guard-free reference exactly ─────
{
  const sets = [
    ['A', { mu: 10000, bulkK: 20000, eta: 0.6 }],
    ['B', { mu: 4000, bulkK: 26000, eta: 0.35 }],
    ['C', { mu: 25000, bulkK: 15000, eta: 0.9 }],
  ];
  const strains = [
    [0, 0, 0], [-1e-6, -1e-6, -1e-6], [0.3, 0.3, 0.3], [-0.2, 0.1, 0.1],
    [0.02, 0, 0], [-0.02, 0, 0], [0.021, -0.02, 0], [0.05, -0.01, 0.02],
    [-0.05, -0.05, 0.01], [0.1, 0.1, -0.05], [-0.1, 0.02, 0.02], [0.005, 0.005, 0.005],
  ];
  for (const [name, base] of sets) {
    for (const etaPsi of [0, 0.2]) {
      const p = { ...base, etaPsi, tensileCutoff: 0 };
      const bad = strains.filter((e) => !sameResult(mpmConstitutiveStep(e, p), referenceStep(e, p)));
      check(`grid ${name} etaPsi=${etaPsi}: all 12 cells match the guard-free form at cutoff=0`,
        bad.length === 0, `mismatch: ${JSON.stringify(bad)}`);
    }
  }
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

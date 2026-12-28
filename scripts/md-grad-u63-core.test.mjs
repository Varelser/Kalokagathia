#!/usr/bin/env node
// md-grad-u63-core.test.mjs
// U6-3（自動微分、製品内）本体段＋接続段＋仕上げ段の専用テスト。
//
// 正本: determination-u63-design-20261225.md（J1〜J25）
// - J22: 微分側に写した力の式と更新式が lib/mdSolver.ts と完全一致する
// - J18: 有限差分の参照は、±h で切れ目の通過が割れた h を外す
// - J19: 許容差が微分値に比べて大きすぎる参照は「成立しない」とする
//   （線の数値は材料に無いため REFERENCE_LIMIT は仮置き）
// - J20: 系はすべて rc < L/2（拒否を見るテストだけは例外）
// - 演算テープは力の核を共有しない独立参照として、このテストの中だけに置く
//
// 熱浴の参照は U6-2 の実物: 第2段の stepVelocityVerletWithThermostat と、
// 第3段の接点契約 runMdForward の記録（§1 と §10）。
//
// 物理パラメータの返却（J3、σ は rc 固定）は §12。参照が成立しなかった10条件は
// 受理の範囲外なので、合否を付けず一覧だけを固定する。
//
// 制御入力としての力（J3 への追補、X-15 の P-16 案A）は §13。
//
// Run: node scripts/md-grad-u63-core.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const started = Date.now();

let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`); }
};
const same = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]) || v === b[i]);
const maxRel = (a, b) => {
  let scale = 0, diff = 0;
  for (let i = 0; i < a.length; i++) { scale = Math.max(scale, Math.abs(b[i])); diff = Math.max(diff, Math.abs(a[i] - b[i])); }
  return diff === 0 ? 0 : diff / scale; // NaN は比較で必ず落ちる
};

const FILES = ['mdSolver.ts', 'mdThermostat.ts', 'mdForwardContract.ts', 'mdGrad/contract.ts', 'mdGrad/pairKernel.ts', 'mdGrad/forward.ts', 'mdGrad/adjoint.ts', 'mdGrad/optimize.ts'];
const bundled = await build({
  stdin: { contents: FILES.map((f) => `export * from './lib/${f}';`).join('\n'), resolveDir: ROOT },
  bundle: true, format: 'esm', write: false, logLevel: 'silent',
});
const m = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));

// ----------------------------------------------------------------
// 共通の系
// ----------------------------------------------------------------
const lcg = (seed) => () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
function thermalSystem(nSide, rho, seed, heavy = false) {
  const s = m.makeLatticeSystem(nSide, rho);
  const r = lcg(seed);
  for (let i = 0; i < s.pos.length; i++) { s.pos[i] += (r() - 0.5) * 0.1; s.vel[i] = r() - 0.5; }
  if (heavy) for (let i = 0; i < s.n; i++) s.mass[i] = 0.7 + r();
  const f = Math.sqrt(1 / m.temperatureOf(s));
  for (let i = 0; i < s.vel.length; i++) s.vel[i] *= f;
  return s;
}
const NONE = { zeta: { kind: 'none' }, thermostat: { kind: 'none' } };
const nose = (n, zeta = 0.1) => ({ zeta: { kind: 'nose-hoover', value: zeta }, thermostat: { kind: 'nose-hoover', Q: n, targetTemperature: 1.2 } });
const LJ = { sigma: 1, epsilon: 1, cutoff: 2.5 };
// 同じ計算を接点契約の宣言の形で書いたもの
const forwardSpec = (s, bath, steps, lj = LJ, more = {}) => ({
  L: s.L, masses: s.mass, initialPositions: s.pos, initialVelocities: s.vel,
  potential: { kind: 'lennard-jones', ...lj }, dt: 0.005, steps,
  thermostat: bath.zeta.kind === 'none' ? null : {
    kind: 'nose-hoover', targetTemperature: bath.thermostat.targetTemperature, couplingMass: bath.thermostat.Q,
    enabled: true, initialZeta: bath.zeta.value,
  },
  ...more,
});
const problem = (system, bath, steps, lj = LJ) => ({ system, ...bath, lj, dt: 0.005, steps });
const temperature = m.finalTemperatureObjective();
const OFF = { jumpCheck: 'off' };
const unit = (size, k) => { const u = new Float64Array(size); u[k] = 1; return u; };
const S125 = thermalSystem(5, 0.8, 20261225);
const S27 = thermalSystem(3, 0.5, 7, true);          // L/2≈1.89、質量は不均一
const LJ27 = { sigma: 0.95, epsilon: 1.3, cutoff: 1.7 };
check('J20: test systems satisfy rc < L/2', LJ.cutoff < S125.L / 2 && LJ27.cutoff < S27.L / 2, `${S125.L / 2} ${S27.L / 2}`);

// ----------------------------------------------------------------
// 1. 力の式と更新式の完全一致（J22）
// ----------------------------------------------------------------
{
  const cases = [[S125, LJ], [S27, LJ27], [thermalSystem(6, 0.7, 3, true), { sigma: 1.05, epsilon: 0.6, cutoff: 2.3 }]];
  for (const [s, lj] of cases) {
    const ref = m.computeForcesBrute(s, m.makeLennardJonesPotential(lj)).force;
    const f = new Float64Array(s.n * 3);
    m.evaluateForces(s.n, s.pos, s.L, lj, f, null, null);
    check(`forces are bitwise equal to mdSolver (n=${s.n})`, same(f, ref));
    const out = m.createForceJvpOutput(s.n, true);
    m.forceJvp(s.n, s.pos, s.L, lj, s.vel, 0.3, 0.2, out);
    check(`forceJvp forces are bitwise equal to mdSolver (n=${s.n})`, same(out.force, ref));
  }
  for (const lj of [LJ, LJ27]) {
    const pot = m.makeLennardJonesPotential(lj);
    let exact = true, slope = 0;
    for (let r = 0.75; r < lj.cutoff; r += 0.01) {
      const r2 = r * r, e = 1e-5;
      if (m.ljForceFactor(r2, lj) !== pot.forceFactor(r2)) exact = false;
      const fd = (pot.forceFactor(r2 + e) - pot.forceFactor(r2 - e)) / (2 * e);
      slope = Math.max(slope, Math.abs(m.ljForceFactorDr2(r2, lj) - fd) / (1 + Math.abs(fd)));
    }
    check(`pair force factor is bitwise equal (sigma=${lj.sigma})`, exact);
    check(`pair force slope matches the difference quotient (sigma=${lj.sigma})`, slope < 1e-6, `${slope}`);
  }

  // 更新式: 製品の stepVelocityVerlet と、第2段の熱浴の実物をそのまま回した結果と比べる
  for (const [label, s0, lj, bath, steps] of [
    ['NVE n=125', S125, LJ, NONE, 200], ['NVE n=27', S27, LJ27, NONE, 200],
    ['NH n=125', S125, LJ, nose(125), 200], ['NH n=27', S27, LJ27, nose(27), 200],
  ]) {
    const s = m.createMdSystem({ positions: s0.pos, velocities: s0.vel, masses: s0.mass, L: s0.L });
    const provider = m.makeNeighborListForceProvider(m.makeLennardJonesPotential(lj));
    const nh = bath.zeta.kind !== 'none';
    const thermostat = nh ? m.createNoseHooverThermostat({
      targetTemperature: bath.thermostat.targetTemperature, couplingMass: bath.thermostat.Q, initialZeta: bath.zeta.value,
    }) : null;
    const path = Float64Array.from(s0.pos); // 1ステップの変位（箱の半分未満）を足した連続座標
    let last = Float64Array.from(s.pos);
    const follow = () => { s.pos.forEach((x, i) => { const d = x - last[i]; path[i] += d - s.L * Math.round(d / s.L); }); last = Float64Array.from(s.pos); };
    for (let k = 0; k < steps; k++) {
      if (nh) m.stepVelocityVerletWithThermostat(s, 0.005, provider, thermostat);
      else m.stepVelocityVerlet(s, 0.005, provider);
      follow();
    }
    const run = m.runToEnd(problem(s0, bath, steps, lj), true);
    check(`${label}: ${steps} steps are bitwise equal to mdSolver`, same(run.pos, s.pos) && same(run.vel, s.vel));
    if (nh) check(`${label}: zeta is bitwise equal`, run.zeta === thermostat.zeta && thermostat.stepsActed === steps);
    check(`${label}: objective equals mdSolver.temperatureOf`, temperature.value(m.finalStateOf(run)) === m.temperatureOf(s));
    check(`${label}: the run wraps (the wrap branch is exercised)`, run.wrapCount > 0);
    check(`${label}: continuous positions match an independent unwrapping (J15)`, maxRel(m.finalStateOf(run).continuous, path) < 1e-12);
    const fr = m.directionalDerivative(problem(s0, bath, steps, lj), temperature, { pos: unit(s0.n * 3, 0) });
    check(`${label}: the tangent run keeps the values bitwise`, same(fr.run.pos, s.pos) && same(fr.run.vel, s.vel));
  }
}

// ----------------------------------------------------------------
// 2. 独立参照: 演算テープ（力の核を共有しない後退型）
// ----------------------------------------------------------------
function tapeGradient(p) {
  const val = [], A = [], B = [], da = [], db = [];
  const put = (v, a, pa, b, pb) => { val.push(v); A.push(a); da.push(pa); B.push(b); db.push(pb); return val.length - 1; };
  const leaf = (v) => put(v, 0, 0, 0, 0);
  const add = (a, b) => put(val[a] + val[b], a, 1, b, 1);
  const sub = (a, b) => put(val[a] - val[b], a, 1, b, -1);
  const mul = (a, b) => put(val[a] * val[b], a, val[b], b, val[a]);
  const div = (a, b) => put(val[a] / val[b], a, 1 / val[b], b, -val[a] / (val[b] * val[b]));
  const scale = (a, c) => put(val[a] * c, a, c, 0, 0);
  const { n, L, mass } = p.system;
  const x0 = Array.from(p.system.pos, leaf), v0 = Array.from(p.system.vel, leaf);
  const eps = leaf(p.lj.epsilon), sig = leaf(p.lj.sigma);
  const nh = p.thermostat.kind !== 'none';
  const T = leaf(nh ? p.thermostat.targetTemperature : 0), Q = leaf(nh ? p.thermostat.Q : 1), z0 = leaf(nh ? p.zeta.value : 0);
  const control = p.controlForce ? Array.from(p.controlForce.values, leaf) : null;
  let x = x0.slice(), v = v0.slice(), z = z0;
  const forces = () => {
    const f = Array.from({ length: n * 3 }, () => leaf(0));
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const d = [0, 1, 2].map((k) => {
        const e = sub(x[i * 3 + k], x[j * 3 + k]);
        return put(val[e] - L * Math.round(val[e] / L), e, 1, 0, 0);
      });
      const r2 = add(add(mul(d[0], d[0]), mul(d[1], d[1])), mul(d[2], d[2]));
      if (val[r2] >= p.lj.cutoff ** 2) continue;
      // U = 4 eps (q^6 - q^3), q = sigma^2/r^2; F = (48 q^6 - 24 q^3) eps / r^2 * d
      const q = div(mul(sig, sig), r2), q3 = mul(mul(q, q), q);
      const c = div(mul(eps, sub(scale(mul(q3, q3), 48), scale(q3, 24))), r2);
      for (let k = 0; k < 3; k++) {
        const t = mul(c, d[k]);
        f[i * 3 + k] = add(f[i * 3 + k], t);
        f[j * 3 + k] = sub(f[j * 3 + k], t);
      }
    }
    return f;
  };
  const sumMv2 = () => { let s = leaf(0); for (let k = 0; k < n * 3; k++) s = add(s, scale(mul(v[k], v[k]), mass[Math.floor(k / 3)])); return s; };
  let f = forces();
  for (let s = 0; s < p.steps; s++) {
    const drag = v.map((u) => mul(z, u)); // 質量で割った熱浴の作用（符号は下で負）
    const kick = () => { v = v.map((u, k) => sub(add(u, scale(f[k], p.dt / 2 / mass[Math.floor(k / 3)])), scale(drag[k], p.dt / 2))); push(); };
    const push = () => {
      if (!control) return;
      const at = p.controlForce.kind === 'constant' ? 0 : s * n * 3;
      v = v.map((u, k) => add(u, scale(control[at + k], p.dt / 2 / mass[Math.floor(k / 3)])));
    };
    kick();
    x = x.map((u, k) => {
      const w = add(u, scale(v[k], p.dt));
      return val[w] < 0 ? put(val[w] + L, w, 1, 0, 0) : val[w] >= L ? put(val[w] - L, w, 1, 0, 0) : w;
    });
    f = forces();
    kick();
    if (nh) z = add(z, scale(div(sub(sumMv2(), scale(T, 3 * n)), Q), p.dt));
  }
  const out = scale(sumMv2(), 1 / (3 * n));
  const bar = new Float64Array(val.length);
  bar[out] = 1;
  for (let i = out; i >= 0; i--) if (bar[i] !== 0) { bar[A[i]] += bar[i] * da[i]; bar[B[i]] += bar[i] * db[i]; }
  const at = (ids) => Float64Array.from(ids, (i) => bar[i]);
  return { objective: val[out], pos: at(x0), vel: at(v0), zeta: bar[z0], epsilon: bar[eps], sigma: bar[sig], targetTemperature: bar[T], Q: bar[Q], control: control && at(control) };
}
for (const [label, s, lj, bath, steps] of [
  ['NVE n=27', S27, LJ27, NONE, 20], ['NH n=27', S27, LJ27, nose(27, 0.4), 20],
  ['NVE n=125', S125, LJ, NONE, 5], ['NH n=125', S125, LJ, nose(125), 5],
]) {
  const p = problem(s, bath, steps, lj);
  const t = tapeGradient(p);
  const a = m.runAdjoint(p, temperature);
  check(`${label}: tape objective agrees`, Math.abs(t.objective - a.objective) < 1e-12);
  check(`${label}: adjoint d/d(position) matches the tape`, maxRel(a.sweep.pos, t.pos) < 1e-11, `${maxRel(a.sweep.pos, t.pos)}`);
  check(`${label}: adjoint d/d(velocity) matches the tape`, maxRel(a.sweep.vel, t.vel) < 1e-11, `${maxRel(a.sweep.vel, t.vel)}`);
  if (bath.zeta.kind !== 'none') {
    check(`${label}: adjoint d/d(zeta) matches the tape`, maxRel([a.sweep.zeta.value], [t.zeta]) < 1e-11);
  } else check(`${label}: the zeta field says "none" (J13)`, a.sweep.zeta.kind === 'none');
  for (const q of bath.zeta.kind === 'none' ? ['epsilon', 'sigma'] : ['epsilon', 'sigma', 'targetTemperature', 'Q']) {
    const fwd = m.directionalDerivative(p, temperature, { [q]: 1 }).derivative;
    check(`${label}: d/d(${q}) forward and adjoint match the tape`,
      maxRel([fwd], [t[q]]) < 1e-10 && maxRel([a.sweep.physical[q]], [t[q]]) < 1e-10, `${fwd} ${a.sweep.physical[q]} ${t[q]}`);
  }
}

// ----------------------------------------------------------------
// 3. 有限差分参照（J18・J19）と、長い区間の前進型・随伴の照合
// ----------------------------------------------------------------
const REFERENCE_LIMIT = 1e-2; // J19 の仮の線: tol > 1e-2 |微分| なら参照が成立しない
function differenceReference(p, param) {
  const size = p.system.n * 3;
  const at = (h) => {
    const pos = Float64Array.from(p.system.pos), vel = Float64Array.from(p.system.vel);
    if (param < size) pos[param] += h; else vel[param - size] += h;
    const run = m.runToEnd({ ...p, system: { ...p.system, pos, vel } }, true);
    return { v: temperature.value(m.finalStateOf(run)), s: m.branchSignature(run.tracker) };
  };
  const used = [], split = [];
  for (const h of [1e-5, 1e-6, 1e-7]) {
    const a = at(h), b = at(-h);
    if (a.s === b.s) used.push((a.v - b.v) / (2 * h)); else split.push(h);
  }
  const tol = used.length >= 2 ? 10 * (Math.max(...used) - Math.min(...used)) + 1e-12 : Infinity;
  return { used, split, tol };
}
{
  let established = 0, tried = 0, splits = 0;
  for (const [label, bath] of [['NVE', NONE], ['NH', nose(125)]]) {
    for (const steps of [1, 20, 100]) {
      const p = problem(S125, bath, steps);
      const g = m.adjointGradient(p, temperature, OFF);
      for (const param of [0, 100, 200, 374, 375, 500, 749]) {
        tried += 1;
        const r = differenceReference(p, param);
        splits += r.split.length;
        if (!(r.tol <= REFERENCE_LIMIT * Math.abs(g.gradient[param]))) continue; // 参照が成立しない: 合格にも数えない
        established += 1;
        const diff = Math.min(...r.used.map((u) => Math.abs(u - g.gradient[param])));
        check(`${label} S=${steps} parameter ${param}: matches the difference reference`, diff <= r.tol, `${diff} > ${r.tol}`);
      }
    }
  }
  check('most difference references are established', established >= tried * 0.6, `${established}/${tried}`);
  console.log(`  [report] difference references established ${established}/${tried}, split h excluded ${splits}`);

  // 割れた h の参照は、外さなければ勾配から大きく外れる（J18 の根拠の固定）
  const long = problem(S125, NONE, 400);
  const pass = (h) => {
    const pos = Float64Array.from(S125.pos); pos[0] += h;
    const run = m.runToEnd({ ...long, system: { ...S125, pos } }, true);
    return { v: temperature.value(m.finalStateOf(run)), s: m.branchSignature(run.tracker) };
  };
  const a = pass(1e-5), b = pass(-1e-5);
  const g400 = m.runAdjoint(long, temperature).sweep.pos[0];
  check('S=400: the +-1e-5 runs split and the split is detected', a.s !== b.s);
  check('S=400: the split difference quotient is unusable', Math.abs((a.v - b.v) / 2e-5 - g400) > 1e-2 * Math.abs(g400), `${(a.v - b.v) / 2e-5} vs ${g400}`);

  for (const [label, bath] of [['NVE', NONE], ['NH', nose(125)]]) {
    const p = problem(S125, bath, 400);
    const s = m.runAdjoint(p, temperature).sweep;
    const params = [0, 187, 374, 375, 600];
    const fwd = params.map((q) => m.directionalDerivative(p, temperature, q < 375 ? { pos: unit(375, q) } : { vel: unit(375, q - 375) }).derivative);
    const adj = params.map((q) => (q < 375 ? s.pos[q] : s.vel[q - 375]));
    check(`${label} S=400: forward and adjoint agree`, maxRel(fwd, adj) < 1e-10, `${maxRel(fwd, adj)}`);
    if (bath.zeta.kind !== 'none') {
      const z = m.directionalDerivative(p, temperature, { zeta: 1 }).derivative;
      check('NH S=400: d/d(zeta) forward and adjoint agree', maxRel([z], [s.zeta.value]) < 1e-10);
    }
  }
}

// ----------------------------------------------------------------
// 4. 記録の切替（J2）と記録量
// ----------------------------------------------------------------
{
  const N = 125, S = 90;
  for (const [label, bath, perState] of [['NVE', NONE, 24 * N], ['NH', nose(N), 48 * N + 8]]) {
    const p = problem(S125, bath, S);
    const full = m.runAdjoint(p, temperature, { record: 'full' });
    check(`${label}: full record size is ${perState}(S+1)`, m.recordBytes(full.record) === perState * (S + 1), `${m.recordBytes(full.record)}`);
    const byDefault = m.runAdjoint(p, temperature);
    check(`${label}: the default record is the checkpoint form`, byDefault.record.mode === 'checkpoint' && byDefault.record.interval === 10);
    for (const C of [1, 7, 10, 90, 200]) {
      const cp = m.runAdjoint(p, temperature, { interval: C });
      check(`${label}: checkpoint C=${C} gradient is bitwise equal to the full record`,
        same(cp.sweep.pos, full.sweep.pos) && same(cp.sweep.vel, full.sweep.vel)
        && (bath.zeta.kind === 'none' || cp.sweep.zeta.value === full.sweep.zeta.value));
      const keptState = bath.zeta.kind === 'none' ? 48 * N : 48 * N + 8;
      const expected = keptState * Math.ceil(S / C) + perState * (Math.min(C, S) + 1);
      check(`${label}: checkpoint C=${C} record size`, m.recordBytes(cp.record) === expected, `${m.recordBytes(cp.record)} vs ${expected}`);
    }
  }
}

// ----------------------------------------------------------------
// 5. 保持・再開（ζ とその微分を含む。J12・J13）
// ----------------------------------------------------------------
{
  const dir = { vel: Float64Array.from(S125.vel) };
  for (const [label, bath] of [['NVE', NONE], ['NH', nose(125)]]) {
    const p = problem(S125, bath, 60);
    const whole = m.directionalDerivative(p, temperature, dir);
    const half = m.startForward(p, dir, false);
    const w1 = new Float64Array(375), w2 = new Float64Array(375);
    while (half.run.step < 25) m.advanceForward(half, w1, w2);
    const saved = m.saveForward(half);
    const resumed = m.resumeForward(p, dir, saved);
    const end = resumed.ok ? m.finishForward(resumed.value, temperature) : null;
    check(`${label}: forward resume is bitwise equal to the unbroken run`,
      end !== null && end.objective === whole.objective && end.derivative === whole.derivative, `${end?.derivative} vs ${whole.derivative}`);
    check(`${label}: saved zeta field kind`, saved.zeta.kind === bath.zeta.kind && saved.tangent.zeta.kind === bath.zeta.kind);

    const { tangent, ...rest } = saved;
    const noZetaTangent = m.resumeForward(p, dir, { ...rest, tangent: { pos: tangent.pos, vel: tangent.vel } });
    check(`${label}: a save without the zeta tangent field is refused`, !noZetaTangent.ok && noZetaTangent.reason === 'invalid-input');
    const { zeta: _z, ...noZeta } = saved;
    check(`${label}: a save without the zeta field is refused`, m.resumeForward(p, dir, noZeta).ok === false);
    check(`${label}: a save without the position tangent is refused`, m.resumeForward(p, dir, { ...rest, tangent: { vel: tangent.vel, zeta: tangent.zeta } }).ok === false);

    if (bath.zeta.kind !== 'none') {
      // 0 で埋めた ζ の微分は、値を変えずに勾配だけをずらす（拒否が要る理由）
      const zeroed = m.resumeForward(p, dir, { ...rest, tangent: { ...tangent, zeta: { kind: 'nose-hoover', value: 0 } } });
      const e = m.finishForward(zeroed.value, temperature);
      check('dropping the zeta tangent keeps the value but bends the derivative',
        e.objective === whole.objective && Math.abs(e.derivative - whole.derivative) > 1e-6 * Math.abs(whole.derivative));
    }

    for (const record of ['checkpoint', 'full']) {
      const all = m.runAdjoint(p, temperature, { record });
      const part = m.saveAdjoint(m.runAdjoint(p, temperature, { record }, 33));
      const r = m.resumeAdjoint(p, part);
      check(`${label}: adjoint (${record}) resume is bitwise equal`, r.ok && same(r.value.pos, all.sweep.pos) && same(r.value.vel, all.sweep.vel)
        && JSON.stringify([r.value.zeta, r.value.physical]) === JSON.stringify([all.sweep.zeta, all.sweep.physical]));
      check(`${label}: resuming twice from one save gives the same result`, same(m.resumeAdjoint(p, part).value.pos, all.sweep.pos));
      const { zeta: _c, ...sweep } = part.sweep;
      const bad = m.resumeAdjoint(p, { ...part, sweep });
      check(`${label}: an adjoint save (${record}) without the zeta cotangent is refused`, !bad.ok && bad.reason === 'invalid-input');
      const cut = m.resumeAdjoint(p, { ...part, record: { ...part.record, kept: { ...part.record.kept, pos: part.record.kept.pos.slice(3) } } });
      check(`${label}: an adjoint save (${record}) with a short state record is refused`, !cut.ok);
    }
  }
}

// ----------------------------------------------------------------
// 6. 契約: 拒否・計算の破綻・符号化（J6・J11・J12・J13・J16）
// ----------------------------------------------------------------
{
  check('status code 0 is "unavailable"', m.DERIVATIVE_STATUSES[0] === 'unavailable' && !m.isUsable(0));
  const ok = problem(S27, NONE, 3, LJ27);
  const cases = {
    'rc > L/2 (J16)': { ...ok, lj: { ...LJ27, cutoff: S27.L / 2 + 1e-9 } },
    'NaN position': { ...ok, system: { ...S27, pos: S27.pos.map((x, i) => (i === 4 ? NaN : x)) } },
    'missing zeta field (J13)': { ...ok, zeta: undefined },
    'zeta without a thermostat': { ...ok, zeta: { kind: 'nose-hoover', value: 0 } },
    'thermostat without zeta': { ...ok, thermostat: nose(27).thermostat },
    'negative dt': { ...ok, dt: -1 },
    'zero mass': { ...ok, system: { ...S27, mass: new Float64Array(27) } },
  };
  for (const [name, p] of Object.entries(cases)) {
    for (const g of [m.adjointGradient(p, temperature), m.forwardGradient(p, temperature, Int32Array.of(0, 81))]) {
      const c = m.readComponent(g, 1);
      check(`${name}: refused as invalid-input`, c.status === 'unavailable' && c.reason === 'invalid-input' && c.value === null && g.detail !== null);
      check(`${name}: gradient is NaN, not 0, and nothing is claimed as counted`, g.gradient.every(Number.isNaN) && g.discontinuities.observed === false);
    }
  }
  check('rc = L/2 is accepted, as in mdSolver', m.adjointGradient({ ...ok, lj: { ...LJ27, cutoff: S27.L / 2 } }, temperature, OFF).detail === null);
  // 6n=162 からは物理パラメータ（J3 の処分）。熱浴が無ければ ε・σ の2つで終わる
  for (const q of [-1, 164, 165, 166]) {
    check(`J3: parameter ${q} outside the layout is refused`, m.computeGradient(ok, temperature, Int32Array.of(q)).detail !== null);
  }
  check('J3: the optimiser refuses a parameter outside the initial state',
    [162, 163].every((q) => { const r = m.optimizeInitialState(ok, temperature, { parameters: Int32Array.of(q) }); return r.stop === 'invalid-input' && r.detail !== null; }));
  check('targets of the wrong length are refused', m.adjointGradient(ok, m.targetPositionsObjective(new Float64Array(3))).detail !== null);

  // 極端な接近で力が有限でなくなる: invalid-input とは別の語（J11）
  const crash = m.createMdSystem({ positions: [1, 1, 1, 1 + 1e-15, 1, 1, 4, 4, 4], L: 6 });
  const huge = m.adjointGradient(problem(crash, NONE, 2, { sigma: 1e40, epsilon: 1, cutoff: 2.5 }), temperature);
  check('a non-finite computation is reported with its own reason',
    m.readComponent(huge, 0).reason === m.BREAKDOWN_REASON && m.BREAKDOWN_REASON !== 'invalid-input' && huge.gradient.every(Number.isNaN));

  const g = m.adjointGradient(ok, temperature);
  const c = m.readComponent(g, 0);
  check('ok carries the word "smooth" (J6)', c.status === 'ok' && c.reason === 'smooth' && c.value === g.gradient[0]);
  check('without a thermostat the zeta derivative says "none" (J13)', g.zeta.kind === 'none');
  const gz = m.adjointGradient(problem(S27, nose(27), 3, LJ27), temperature);
  check('with a thermostat the zeta derivative is returned', gz.zeta.kind === 'nose-hoover' && gz.zeta.derivative.status === 'ok');
  const fz = m.forwardGradient(problem(S27, nose(27), 3, LJ27), temperature, Int32Array.of(5, 100));
  check('forward and adjoint fill the contract alike', maxRel(fz.gradient, [gz.gradient[5], gz.gradient[100]]) < 1e-11
    && maxRel([fz.zeta.derivative.value], [gz.zeta.derivative.value]) < 1e-11);
  let threw = false;
  try { m.readComponent({ ...g, status: new Uint8Array(162), reason: new Uint8Array(162) }, 0); } catch { threw = true; }
  check('a never-written component cannot be read', threw);
}

// ----------------------------------------------------------------
// 7. 跳びの判定（J7・J9・J10）と保護分岐
// ----------------------------------------------------------------
{
  const pot = m.makeLennardJonesPotential(LJ);
  const energy = (r) => (r * r >= 6.25 ? 0 : pot.pairEnergy(r * r) - pot.shiftEnergy);
  for (const r of [0.85, 0.9, 0.95, 1.0, 1.1, 2.0]) {
    check(`pair energy at r=${r} is judged smooth`, m.probeDerivativeJump((h) => ({ value: energy(r + h) })).jump === false);
  }
  check('pair energy at the cutoff is judged a jump', m.probeDerivativeJump((h) => ({ value: energy(2.5 + h) })).jump === true);
  check('|x| at 0 is judged a jump', m.probeDerivativeJump((h) => ({ value: Math.abs(h) })).jump === true);
  check('a constant is judged smooth', m.probeDerivativeJump(() => ({ value: 3 })).jump === false);

  // 滑らかな近距離の対（J9 の誤判定の再発防止）
  const nearPair = m.createMdSystem({ positions: [1, 1, 1, 1.95, 1, 1], velocities: [0.1, 0.2, 0, 0, 0, 0], L: 6 });
  const gn = m.adjointGradient(problem(nearPair, NONE, 1), temperature);
  check('a smooth close pair (r=0.95) stays ok', m.readComponent(gn, 0).status === 'ok' && gn.jumpCheck.performed && !gn.jumpCheck.resolvedPerComponent);

  // 対がちょうどカットオフ上: 隔たりを変える成分だけが微分不能（J10）
  const onCutoff = m.createMdSystem({ positions: [1, 1, 1, 3.5, 1, 1, 1, 4, 1.9, 1, 4, 3], velocities: [0.3, 0.1, 0, 0, 0.2, 0, 0.1, 0, 0, 0, 0.1, 0], L: 6 });
  const pc = problem(onCutoff, NONE, 1);
  const gc = m.adjointGradient(pc, temperature);
  const cx = m.readComponent(gc, 0);
  check('x of a pair on the cutoff is nondifferentiable', cx.status === 'nondifferentiable' && cx.reason === 'derivative-jump' && m.readComponent(gc, 3).status === 'nondifferentiable');
  check('its value is withheld and a one-sided value is given apart (J7)', cx.value === null && Number.isNaN(gc.gradient[0]) && Number.isFinite(cx.oneSided.branchValue));
  const others = [...gc.status.keys()].filter((i) => i !== 0 && i !== 3);
  check('every other component stays usable (J10)', others.every((i) => m.isUsable(gc.status[i])), others.filter((i) => !m.isUsable(gc.status[i])).join());
  check('the check reports its extra runs', gc.jumpCheck.resolvedPerComponent && gc.jumpCheck.forwardRuns > 0);
  const goff = m.adjointGradient(pc, temperature, OFF);
  check('a skipped jump check is visible in the result', goff.jumpCheck.performed === false);

  // 通過しただけの軌道は ok のまま、通過が記録される（J14・J15）
  const p = problem(S125, NONE, 200);
  const g = m.adjointGradient(p, temperature);
  const d = g.discontinuities;
  check('passing the cutoff leaves the derivatives ok', g.status.every((s) => s === m.statusCode('ok')));
  check('crossings and wraps are counted', d.observed && d.cutoffCrossings > 1000 && d.wrapCount > 0 && d.imageSwitches === 0, JSON.stringify([d.cutoffCrossings, d.imageSwitches, d.wrapCount]));
  let brute = 0; // 通過回数を独立に数え直す
  const inside = (s) => { const o = []; for (let i = 0; i < s.n; i++) for (let j = i + 1; j < s.n; j++) { let r2 = 0; for (let k = 0; k < 3; k++) { let e = s.pos[i * 3 + k] - s.pos[j * 3 + k]; e -= s.L * Math.round(e / s.L); r2 += e * e; } o.push(r2 < 6.25); } return o; };
  const s = m.createMdSystem({ positions: S125.pos, velocities: S125.vel, L: S125.L });
  const provider = m.makeNeighborListForceProvider(pot);
  let was = inside(s);
  for (let k = 0; k < 200; k++) { m.stepVelocityVerlet(s, 0.005, provider); const now = inside(s); now.forEach((v, i) => { if (v !== was[i]) brute += 1; }); was = now; }
  check('the crossing count matches an independent recount', brute === d.cutoffCrossings, `${brute} vs ${d.cutoffCrossings}`);
  console.log(`  [report] N=125 S=200: cutoff crossings ${d.cutoffCrossings}, wraps ${d.wrapCount}, extra runs ${g.jumpCheck.forwardRuns}`);

  // 一致した2粒子は solver の保護分岐に入る: その対の位置だけが使えない
  const coincident = m.createMdSystem({ positions: [1, 1, 1, 1, 1, 1, 4, 4, 4, 4, 4, 5.2], velocities: [1, 0, 0, -1, 0, 0, 0, 0.3, 0, 0, 0, 0], L: 6 });
  const gg = m.adjointGradient({ ...problem(coincident, NONE, 1), dt: 0.5 }, temperature);
  const g0 = m.readComponent(gg, 0);
  check('a coincident pair reports guard-branch', g0.status === 'unavailable' && g0.reason === 'guard-branch');
  check('the guard concerns only that pair\'s positions', m.readComponent(gg, 8).status === 'ok' && m.readComponent(gg, 12 + 7).status === 'ok');
}

// ----------------------------------------------------------------
// 8. 有効なゼロ（J8）: 鏡映対称から真値が 0 と分かる成分
// ----------------------------------------------------------------
{
  const ns = 5, r = lcg(4242), s = m.makeLatticeSystem(ns, 0.8), plane = [];
  for (let x = 0; x <= 2; x++) for (let y = 0; y < ns; y++) for (let z = 0; z < ns; z++) {
    const a = ((x * ns + y) * ns + z) * 3, b = (((ns - 1 - x) * ns + y) * ns + z) * 3;
    for (const k of [1, 2]) { s.pos[a + k] += (r() - 0.5) * 0.1; s.vel[a + k] = (r() - 0.5) * 3; s.pos[b + k] = s.pos[a + k]; s.vel[b + k] = s.vel[a + k]; }
    if (x === 2) { s.pos[a] = s.L / 2; plane.push(a); } else {
      s.pos[a] += (r() - 0.5) * 0.1; s.vel[a] = (r() - 0.5) * 3; s.pos[b] = s.L - s.pos[a]; s.vel[b] = -s.vel[a];
    }
  }
  const zeros = new Set([...plane, ...plane.map((k) => k + 375)]);
  for (const [label, bath] of [['NVE', NONE], ['NH', nose(125)]]) for (const steps of [1, 20, 100]) {
    const g = m.adjointGradient(problem(s, bath, steps), temperature, OFF);
    let right = 0, wrong = 0;
    for (let i = 0; i < 750; i++) {
      const status = m.readComponent(g, i).status;
      if (zeros.has(i)) right += status === 'valid-zero' ? 1 : 0; else wrong += status === 'ok' ? 0 : 1;
    }
    check(`${label} S=${steps}: all 50 true zeros are valid-zero`, right === 50, `${right}`);
    check(`${label} S=${steps}: no real derivative is called zero`, wrong === 0, `${wrong}`);
  }
  // 相互作用の無い静止粒子: 項が1つも無いゼロ
  const idle = m.adjointGradient(problem(m.createMdSystem({ positions: [1, 1, 1, 4, 4, 4], L: 6 }), NONE, 2), temperature);
  const z = m.readComponent(idle, 0);
  check('a derivative without any term is a valid zero with a reason word (J6)', z.status === 'valid-zero' && z.value === 0 && z.reason === 'below-noise-scale');
}

// ----------------------------------------------------------------
// 9. 最適化の土台（J1・J10・J24・J25）
// ----------------------------------------------------------------
{
  // 逆問題: 既知の初速で作った到達位置から、初速を求め直す。
  // 区間は近接対の振動の半周期より短く取る（半周期では初速の差が
  // 到達位置に現れず、問題そのものが解けない）
  const steps = 8;
  const truth = problem(S125, NONE, steps);
  const targets = m.finalStateOf(m.runToEnd(truth, false)).continuous;
  const r = lcg(99);
  const guess = { ...truth, system: { ...S125, vel: S125.vel.map((v) => v + (r() - 0.5) * 0.4) } };
  const velocities = Int32Array.from({ length: 375 }, (_, i) => i + 375);
  const objective = m.targetPositionsObjective(targets);
  const start = objective.value(m.finalStateOf(m.runToEnd(guess, false)));
  const res = m.optimizeInitialState(guess, objective, { parameters: velocities, target: 1e-12, maxIterations: 200 });
  const error = (p) => Math.max(...p.system.vel.map((v, i) => Math.abs(v - S125.vel[i])));
  check('the inverse problem reaches its target', res.stop === 'target-reached', `${res.stop} ${res.objective}`);
  check('the initial velocities are recovered', error(res.problem) < 1e-3 * error(guess) + 1e-4, `${error(guess)} -> ${error(res.problem)}`);
  check('every accepted step lowered the objective', res.iterations.every((it, i, a) => i === 0 || it.objective < a[i - 1].objective));
  check('the input problem is not modified', guess.system.vel.some((v, i) => v !== res.problem.system.vel[i]) && same(res.problem.system.pos, S125.pos));
  console.log(`  [consumption] optimizeInitialState n=125 S=${steps} parameters=375: objective ${start.toExponential(3)} -> ${res.objective.toExponential(3)}, iterations ${res.iterations.length}, stop ${res.stop}, max velocity error ${error(guess).toExponential(2)} -> ${error(res.problem).toExponential(2)}`);

  // 使えない成分だけを外して続ける（J24）。カットオフ上の対の x が該当する
  const onCutoff = m.createMdSystem({ positions: [1, 1, 1, 3.5, 1, 1, 1, 4, 1.9, 1, 4, 3], velocities: [0.3, 0.1, 0, 0, 0.2, 0, 0.1, 0, 0, 0, 0.1, 0], L: 6 });
  const pc = problem(onCutoff, NONE, 1);
  const part = m.optimizeInitialState(pc, temperature, { maxIterations: 1, initialStep: 1e-3 });
  const it = part.iterations[0];
  check('unusable components are left out and counted by reason', it.excluded['derivative-jump'] === 2 && it.usedComponents === 22, JSON.stringify(it));
  check('the search still moves with the others', part.objective < it.objective && part.stop === 'iteration-limit');
  check('the excluded components did not move', part.problem.system.pos[0] === 1 && part.problem.system.pos[3] === 3.5);

  // 停止理由は微分不能と混ざらない
  check('only unusable components: no-usable-component', m.optimizeInitialState(pc, temperature, { parameters: Int32Array.of(0, 3) }).stop === 'no-usable-component');
  const unreachable = m.optimizeInitialState(truth, temperature, { parameters: velocities, target: -1, maxIterations: 3 });
  check('an unreachable target is not reported as nondifferentiable', unreachable.stop === 'iteration-limit' && unreachable.iterations.every((x) => Object.keys(x.excluded).length === 0));
  const still = m.optimizeInitialState(problem(m.createMdSystem({ positions: [1, 1, 1, 4, 4, 4], L: 6 }), NONE, 2), temperature);
  check('a stationary start: gradient-vanished', still.stop === 'gradient-vanished');
  const bad = m.optimizeInitialState({ ...pc, lj: { ...LJ, cutoff: 3.1 } }, temperature);
  check('refused input: invalid-input', bad.stop === 'invalid-input' && bad.detail !== null);

  // 箱の外へ動く初期位置は折り返し、連続座標は保たれる
  const edge = problem(m.createMdSystem({ positions: [0.05, 3, 3, 4, 0.2, 0.2], L: 6 }), NONE, 1);
  const moved = m.optimizeInitialState(edge, m.targetPositionsObjective(Float64Array.of(-0.5, 3, 3, 4, 0.2, 0.2)), { parameters: Int32Array.of(0, 1, 2), target: 1e-16 });
  check('positions may cross the box edge during the search', moved.stop === 'target-reached' && moved.problem.system.pos[0] > 5 && moved.problem.images[0] === -1, `${moved.stop} ${moved.problem.system.pos[0]}`);

  // 方式の選び分け（J1）は結果を変えない
  const two = Int32Array.of(1, 380);
  const auto = m.computeGradient(truth, temperature, two, OFF);
  check('auto uses forward mode for two parameters', same(auto.gradient, m.computeGradient(truth, temperature, two, { ...OFF, method: 'forward' }).gradient));
  check('forward and adjoint agree through the contract', maxRel(auto.gradient, m.computeGradient(truth, temperature, two, { ...OFF, method: 'adjoint' }).gradient) < 1e-11);
}

// ----------------------------------------------------------------
// 10. 接点契約（U6-2 第3段）との接続。R1〜R9 は設計の下書き §9
// ----------------------------------------------------------------
{
  // R3・R4: 契約の版、状態の量、更新順が変わったら、微分側を見直すまで落とす
  const C = m.MD_FORWARD_CONTRACT;
  check('R3: the landed contract is the supported one', C.name === m.SUPPORTED_FORWARD_CONTRACT.name && C.version === m.SUPPORTED_FORWARD_CONTRACT.version);
  check('R3: the recorded quantities are the ones the derivatives were written for',
    C.frameQuantities.join() === 'pos,vel,force,potentialEnergy,virial,kineticEnergy,temperature,totalEnergy,pressure,momentum'
    && C.stepQuantities.join() === 'acted,workByBath,zetaBefore,zetaAfter');
  check('R4: the update order is the one the derivatives were written for', C.updateOrder.join('|') === [
    'thermostat action from the current zeta and the start-of-step velocities',
    'first half-kick and drift (velocity Verlet; the thermostat action enters both half-kicks through the external-force channel)',
    'pair forces at the new positions (neighbour-list provider; rebuilt when stale)',
    'second half-kick',
    'bath work recorded directly from the actual displacements, then zeta advanced once from the post-step kinetic energy',
    'frame and step record appended',
  ].join('|'));
  check('R3: the bath carries no variable the derivatives do not know',
    Object.keys(m.createNoseHooverThermostat({ targetTemperature: 1, couplingMass: 1 })).sort().join()
    === 'couplingMass,enabled,kind,lastStepWork,stepsActed,targetTemperature,totalWorkByBath,zeta');

  // R4〜R6・R8: 契約の記録と、全ステップの位置・速度・力・ζ が完全一致する
  const off = nose(125, 0.4);
  for (const [label, s, lj, bath, more] of [
    ['NVE n=125', S125, LJ, NONE, {}], ['NVE n=27', S27, LJ27, NONE, { skin: 0.05, shift: false }],
    ['NH n=125', S125, LJ, nose(125), {}], ['NH n=27', S27, LJ27, nose(27, 0.4), { skin: 0.05, shift: false }],
    ['NH zeta=0 n=125', S125, LJ, nose(125, 0), {}],
    ['bath off n=125', S125, LJ, off, { thermostat: { ...forwardSpec(S125, off, 1).thermostat, enabled: false } }],
  ]) {
    const steps = 200, spec = forwardSpec(s, bath, steps, lj, more);
    const record = m.runMdForward(spec);
    const made = m.problemFromForwardSpec(record.spec);
    check(`${label}: the contract's spec is accepted`, made.ok === true);
    const p = made.value, on = p.thermostat.kind !== 'none';
    check(`${label}: the zeta field follows whether the bath acts`, on === record.stepRecords[0].acted && p.zeta.kind === p.thermostat.kind);
    const run = m.startRun(p, true), action = new Float64Array(s.n * 3);
    let state = 0, force = 0, zeta = 0, outside = 0;
    for (let k = 0; k <= steps; k++) {
      const f = record.frames[k];
      if (!same(run.pos, f.pos) || !same(run.vel, f.vel)) state += 1;
      if (!same(run.force, f.force)) force += 1;
      if (on && run.zeta !== (k === 0 ? record.stepRecords[0].zetaBefore : record.stepRecords[k - 1].zetaAfter)) zeta += 1;
      if (!f.pos.every((x) => x >= 0 && x < s.L)) outside += 1;
      if (k < steps) m.advance(run, action);
    }
    check(`${label}: positions and velocities equal the contract record at every step`, state === 0, `${state}`);
    check(`${label}: forces equal the contract record at every step (R6)`, force === 0, `${force}`);
    check(`${label}: zeta equals the contract record at every step`, zeta === 0, `${zeta}`);
    check(`${label}: recorded positions are wrapped into the box (R8)`, outside === 0 && run.wrapCount > 0);
    check(`${label}: the objective equals the recorded temperature`, temperature.value(m.finalStateOf(run)) === record.frames[steps].temperature);
    if (!on && bath.zeta.kind !== 'none') check(`${label}: the zeta of a disabled bath never moves`, record.stepRecords.every((r) => !r.acted && r.zetaAfter === 0.4));

    // R1・R5: 途中の記録 (pos, vel, ζ) から始め直しても通し実行と完全に一致する
    const at = 73, z = record.stepRecords[at - 1].zetaAfter;
    const rest = m.runMdForward({
      ...record.spec, steps: steps - at, initialPositions: record.frames[at].pos, initialVelocities: record.frames[at].vel,
      thermostat: record.spec.thermostat && { ...record.spec.thermostat, initialZeta: z },
    });
    check(`${label}: restarting from a recorded step reproduces the run (R1, R5)`, rest.frames.every((f, k) => {
      const g = record.frames[at + k];
      return same(f.pos, g.pos) && same(f.vel, g.vel) && same(f.force, g.force);
    }) && rest.stepRecords.every((r, k) => r.zetaAfter === record.stepRecords[at + k].zetaAfter));

    // 平文を経由した宣言からも同じ勾配になる
    const short = { ...spec, steps: 5 };
    const direct = m.adjointGradient(m.problemFromForwardSpec(short).value, temperature, OFF);
    const plain = JSON.parse(JSON.stringify(m.serializeMdForwardSpec(short)));
    const viaPlain = m.adjointGradient(m.problemFromForwardSpec(m.deserializeMdForwardSpec(plain)).value, temperature, OFF);
    check(`${label}: the gradient survives the serialised spec`, same(direct.gradient, viaPlain.gradient) && direct.gradient.some((g) => g !== 0));
  }

  // 契約の順方向計算そのもので差分を取った参照（J18・J19 の規則は §3 と同じ）
  let established = 0, tried = 0;
  for (const [label, bath] of [['NVE', NONE], ['NH', nose(125)], ['NH zeta=0', nose(125, 0)]]) for (const steps of [1, 20]) {
    const spec = forwardSpec(S125, bath, steps);
    const g = m.adjointGradient(m.problemFromForwardSpec(spec).value, temperature, OFF);
    const params = bath.zeta.kind === 'none' ? [0, 374, 500] : [0, 374, 500, 'zeta'];
    for (const q of params) {
      const at = (h) => {
        const x = { ...spec, initialPositions: S125.pos.slice(), initialVelocities: S125.vel.slice() };
        if (q === 'zeta') x.thermostat = { ...spec.thermostat, initialZeta: spec.thermostat.initialZeta + h };
        else if (q < 375) x.initialPositions[q] += h; else x.initialVelocities[q - 375] += h;
        return { v: m.runMdForward(x).frames[steps].temperature, s: m.branchSignature(m.runToEnd(m.problemFromForwardSpec(x).value, true).tracker) };
      };
      const used = [];
      for (const h of [1e-5, 1e-6, 1e-7]) { const a = at(h), b = at(-h); if (a.s === b.s) used.push((a.v - b.v) / (2 * h)); }
      const value = q === 'zeta' ? g.zeta.derivative.value : g.gradient[q];
      const tol = used.length >= 2 ? 10 * (Math.max(...used) - Math.min(...used)) + 1e-12 : Infinity;
      tried += 1;
      if (!(tol <= REFERENCE_LIMIT * Math.abs(value))) continue;
      established += 1;
      const diff = Math.min(...used.map((u) => Math.abs(u - value)));
      check(`${label} S=${steps} ${q}: matches differences of runMdForward`, diff <= tol, `${diff} > ${tol}`);
    }
  }
  check('most references through the contract are established', established >= tried * 0.6, `${established}/${tried}`);
  console.log(`  [report] references through runMdForward established ${established}/${tried}`);

  // 契約が拒む宣言は、例外でなく invalid-input として返る（R9 を含む）
  const good = forwardSpec(S27, nose(27), 2, LJ27);
  for (const [name, bad] of Object.entries({
    'rc > L/2 (R9)': { ...good, potential: { ...good.potential, cutoff: S27.L / 2 + 1e-9 } },
    'another potential': { ...good, potential: { ...good.potential, kind: 'morse' } },
    'another thermostat': { ...good, thermostat: { ...good.thermostat, kind: 'berendsen' } },
    'non-finite zeta': { ...good, thermostat: { ...good.thermostat, initialZeta: NaN } },
    'no spec': null,
  })) {
    const r = m.problemFromForwardSpec(bad);
    check(`contract spec with ${name} is refused`, r.ok === false && r.reason === 'invalid-input' && r.detail.length > 0);
  }
  check('rc = L/2 is accepted on both sides (R9)', m.problemFromForwardSpec({ ...good, potential: { ...good.potential, cutoff: S27.L / 2 } }).ok);
  const mine = m.problemFromForwardSpec(good).value;
  mine.system.pos[0] += 1;
  check('the problem does not share arrays with the spec', good.initialPositions[0] !== mine.system.pos[0]);
}

// ----------------------------------------------------------------
// 11. 衛生: 依存は U6-3 → U6-2 の一方向、仮の語の綴りは1か所
// ----------------------------------------------------------------
{
  const read = (f) => readFileSync(join(ROOT, 'lib', f), 'utf8');
  const files = readdirSync(join(ROOT, 'lib/mdGrad')).sort();
  check('mdGrad has exactly the five modules of J21', files.join() === 'adjoint.ts,contract.ts,forward.ts,optimize.ts,pairKernel.ts', files.join());
  check('mdSolver does not refer to mdGrad', !/mdGrad/.test(read('mdSolver.ts')));
  check('the thermostat and the contract do not refer to mdGrad', !/mdGrad/.test(read('mdThermostat.ts') + read('mdForwardContract.ts')));
  check('contract.ts imports nothing', !/^import/m.test(read('mdGrad/contract.ts')));
  const spelled = files.filter((f) => read(`mdGrad/${f}`).includes(`'${m.BREAKDOWN_REASON}'`));
  check('the provisional breakdown word is spelled only in contract.ts', spelled.join() === 'contract.ts', spelled.join());
  check('mdGrad registers no config key', files.every((f) => !/registerConfig|appStateConfig|keyRegistry/.test(read(`mdGrad/${f}`))));
}

// ----------------------------------------------------------------
// 12. 物理パラメータの返却（J3 の処分。σ の微分は rc 固定）
// ----------------------------------------------------------------
{
  const NAMES = ['epsilon', 'sigma', 'targetTemperature', 'Q'];
  check('J3: the layout lists epsilon, sigma, target temperature, Q after 6n',
    m.PHYSICAL_PARAMETERS.join() === NAMES.join() && NAMES.every((q, i) => m.physicalParameterIndex(27, q) === 162 + i));

  // 独立参照（演算テープ）と、契約の返却を成分番号で読んだ値
  for (const [label, bath, count] of [['NVE', NONE, 2], ['NH', nose(27, 0.4), 4]]) {
    const p = problem(S27, bath, 20, LJ27), t = tapeGradient(p), names = NAMES.slice(0, count);
    const index = Int32Array.from(names, (q) => m.physicalParameterIndex(27, q));
    const a = m.adjointGradient(p, temperature), f = m.forwardGradient(p, temperature, index);
    check(`J3 ${label}: the default gradient covers the whole layout`, a.parameters.length === 162 + count && a.parameters.every((q, i) => q === i));
    names.forEach((q, i) => {
      const x = m.readComponent(a, 162 + i), y = m.readComponent(f, i);
      check(`J3 ${label}: ${q} is returned ok by both modes and matches the tape`, x.status === 'ok' && y.status === 'ok'
        && x.reason === 'smooth' && maxRel([x.value], [t[q]]) < 1e-10 && maxRel([y.value], [t[q]]) < 1e-10, `${x.value} ${y.value} ${t[q]}`);
    });
    // 成分の選び方・順序・記録の形は値を変えない
    const picked = m.adjointGradient(p, temperature, { ...OFF, record: 'full' }, Int32Array.of(163, 5, 162));
    check(`J3 ${label}: a mixed selection keeps its order`, same(picked.gradient, [a.gradient[163], a.gradient[5], a.gradient[162]]));
    const auto = m.computeGradient(p, temperature, index.slice(0, 2), OFF);
    check(`J3 ${label}: computeGradient accepts physical parameters`, same(auto.gradient, f.gradient.slice(0, 2)));
  }
  const nh27 = problem(S27, nose(27), 3, LJ27);
  check('J3: with a thermostat the layout ends after Q', m.computeGradient(nh27, temperature, Int32Array.of(165), OFF).detail === null
    && m.computeGradient(nh27, temperature, Int32Array.of(166), OFF).detail !== null);
  const refusedAll = m.adjointGradient({ ...nh27, dt: -1 }, temperature);
  check('J3: a refused input refuses the physical parameters too', refusedAll.status.length === 166
    && refusedAll.gradient.every(Number.isNaN) && refusedAll.reason.every((r) => r === m.reasonCode('invalid-input')));
  // 無効の熱浴は「熱浴なし」: ζ も目標温度・Q も「無し」
  const offSpec = forwardSpec(S27, nose(27), 3, LJ27);
  offSpec.thermostat.enabled = false;
  const offProblem = m.problemFromForwardSpec(offSpec).value;
  const offGradient = m.adjointGradient(offProblem, temperature, OFF);
  check('a disabled bath has no zeta derivative and no thermostat parameters', offGradient.zeta.kind === 'none' && offGradient.status.length === 164
    && m.computeGradient(offProblem, temperature, Int32Array.of(164)).detail !== null);

  // 本体段の測定36条件（同じ系・同じ規則）のうち、受理された26条件だけを、
  // 契約の順方向計算 runMdForward の差分と照合する。差分は cutoff を動かさない
  const PENDING = ['NVE 100 sigma', 'NVE 200 sigma', 'NVE 400 epsilon', 'NVE 400 sigma', 'NH 50 sigma', 'NH 100 sigma',
    'NH 200 sigma', 'NH 400 epsilon', 'NH 400 sigma', 'NH 400 targetTemperature'];
  const M125 = m.makeLatticeSystem(5, 0.8), r = lcg(20261225);
  for (let i = 0; i < 375; i++) { M125.pos[i] += (r() - 0.5) * 0.1; M125.vel[i] = r() - 0.5; }
  for (let k = 0; k < 3; k++) { let c = 0; for (let i = 0; i < 125; i++) c += M125.vel[i * 3 + k]; for (let i = 0; i < 125; i++) M125.vel[i * 3 + k] -= c / 125; }
  const f = Math.sqrt(1 / m.temperatureOf(M125));
  for (let i = 0; i < 375; i++) M125.vel[i] *= f;
  let matched = 0, zero = 0;
  const pending = [];
  for (const [label, bath] of [['NVE', NONE], ['NH', nose(125)]]) for (const steps of [1, 10, 50, 100, 200, 400]) {
    const spec = forwardSpec(M125, bath, steps);
    const names = NAMES.slice(0, label === 'NH' ? 4 : 2);
    const g = m.adjointGradient(m.problemFromForwardSpec(spec).value, temperature, OFF, Int32Array.from(names, (q) => m.physicalParameterIndex(125, q)));
    names.forEach((q, i) => {
      const name = `${label} ${steps} ${q}`;
      if (PENDING.includes(name)) { pending.push(name); return; }
      const c = m.readComponent(g, i);
      const at = (h) => {
        const x = { ...spec, potential: { ...spec.potential }, thermostat: spec.thermostat && { ...spec.thermostat } };
        if (q === 'epsilon' || q === 'sigma') x.potential[q] += h;
        else x.thermostat[q === 'Q' ? 'couplingMass' : q] += h;
        return { v: m.runMdForward(x).frames[steps].temperature, s: m.branchSignature(m.runToEnd(m.problemFromForwardSpec(x).value, true).tracker) };
      };
      const used = [];
      for (const h of [1e-5, 1e-6, 1e-7]) { const a = at(h), b = at(-h); if (a.s === b.s) used.push((a.v - b.v) / (2 * h)); }
      if (c.status === 'valid-zero') { // ζ は1ステップ目の終わりに初めて変わる
        zero += 1;
        check(`J3 ${name}: the zero is exact in the differences too`, steps === 1 && used.length === 3 && used.every((u) => u === 0));
        return;
      }
      const tol = 10 * (Math.max(...used) - Math.min(...used)) + 1e-12;
      const diff = Math.min(...used.map((u) => Math.abs(u - c.value)));
      matched += 1;
      check(`J3 ${name}: matches differences of runMdForward`, c.status === 'ok' && used.length >= 2 && tol <= REFERENCE_LIMIT * Math.abs(c.value) && diff <= tol, `${c.value} ${used} tol ${tol}`);
    });
  }
  check('J3: 24 conditions matched, 2 exact zeros, 10 left undecided', matched === 24 && zero === 2 && pending.join() === PENDING.join(), `${matched} ${zero} ${pending.length}`);
  console.log(`  [report] physical parameters: ${matched} matched, ${zero} exact zeros, not judged (undecided): ${pending.join(', ')}`);

  // 跳びの判定（J9・J10）は物理パラメータも実際に動かす: 最後の評価点で
  // 対がちょうどカットオフ上に来るように cutoff を選ぶ
  const pair = m.createMdSystem({ positions: [1, 1, 1, 2.05, 1, 1], L: 20 });
  for (const [steps, jumps] of [[1, 2], [2, 4]]) {
    const p = { ...problem(pair, nose(2, 0.1), steps, { ...LJ, cutoff: 9 }), dt: 0.5 };
    const end = m.runToEnd(p, false).pos;
    const g = m.adjointGradient({ ...p, lj: { ...LJ, cutoff: end[0] < end[3] ? end[3] - end[0] : end[3] + 20 - end[0] } }, temperature);
    const status = NAMES.map((_, i) => m.readComponent(g, 12 + i).status);
    check(`J3 S=${steps}: a parameter that moves the pair across the cutoff is nondifferentiable, the others stay usable`,
      status.every((s, i) => (i < jumps ? s === 'nondifferentiable' : s === 'valid-zero')), status.join());
  }

  // 有効なゼロ（J8）: 同じ二量体2つの運動エネルギーの差は、どの物理パラメータでも真値 0
  const twins = m.createMdSystem({
    positions: [1, 1, 1, 2.1, 1, 1, 5.3, 5.2, 5.1, 6.4, 5.2, 5.1], velocities: [0.3, 0, 0, -0.2, 0.1, 0, 0.3, 0, 0, -0.2, 0.1, 0], L: 10,
  });
  const contrast = {
    name: 'twin-contrast',
    value: (s) => s.vel.reduce((a, v, k) => a + (k < 6 ? v * v : -v * v), 0),
    cotangent: (s, out) => { s.vel.forEach((v, k) => { out.vel[k] = k < 6 ? 2 * v : -2 * v; }); },
  };
  const tw = problem(twins, nose(4, 0.3), 10), index = Int32Array.of(24, 25, 26, 27);
  const raw = m.runAdjoint(tw, contrast).sweep.physical;
  check('J3: the cancelling sums leave a rounding residue (the zero test has work to do)', NAMES.some((q) => raw[q] !== 0));
  for (const method of ['adjoint', 'forward']) {
    const g = m.computeGradient(tw, contrast, index, { ...OFF, method });
    check(`J3: true zeros of physical parameters are valid-zero (${method})`, g.status.every((s) => s === m.statusCode('valid-zero')), `${[...g.status]} ${NAMES.map((q) => raw[q])}`);
  }

  // 保存データ（J12）: 物理パラメータの余接か項の和が欠けたら拒む
  const p60 = problem(S27, nose(27), 12, LJ27);
  const part = m.saveAdjoint(m.runAdjoint(p60, temperature, {}, 5));
  const whole = m.runAdjoint(p60, temperature).sweep, again = m.resumeAdjoint(p60, part);
  check('J3: resuming restores the physical cotangents and their scales', again.ok && NAMES.every((q) => again.value.physical[q] === whole.physical[q]
    && again.value.physicalScale[q] === whole.physicalScale[q] && whole.physicalScale[q] > 0));
  const twice = m.resumeAdjoint(p60, part);
  check('J3: resuming does not modify the saved physical data', twice.ok
    && JSON.stringify([twice.value.physical, twice.value.physicalScale]) === JSON.stringify([whole.physical, whole.physicalScale]));
  for (const field of ['physical', 'physicalScale']) {
    const { [field]: _gone, ...sweep } = part.sweep;
    const bad = m.resumeAdjoint(p60, { ...part, sweep });
    check(`J3: an adjoint save without ${field} is refused`, !bad.ok && bad.reason === 'invalid-input');
  }
}

// ----------------------------------------------------------------
// 13. 制御入力としての力（J3 への追補、P-16 案A）
//     かっこ内は、下書き P-16 が見直しを求めた J 点
// ----------------------------------------------------------------
{
  const force = (kind, length, seed, size = 4) => { const r = lcg(seed); return { kind, values: Float64Array.from({ length }, () => (r() - 0.5) * size) }; };
  const both = (n, steps, seed) => [force('constant', n * 3, seed), force('per-step', steps * n * 3, seed)];
  const pushed = (s, bath, steps, controlForce, lj = LJ) => ({ ...problem(s, bath, steps, lj), controlForce });
  const base = (p) => m.parameterCount(p.system.n, p.thermostat.kind !== 'none');
  const range = (from, length) => Int32Array.from({ length }, (_, i) => from + i);

  // 製品の順計算だけで回した参照: stepVelocityVerlet の外力の口へ、熱浴の作用と力の和を渡す
  const product = (p) => {
    const s = m.createMdSystem({ positions: p.system.pos, velocities: p.system.vel, masses: p.system.mass, L: p.system.L });
    const provider = m.makeNeighborListForceProvider(m.makeLennardJonesPotential(p.lj)), size = s.n * 3;
    const nh = p.thermostat.kind !== 'none';
    const bath = nh ? m.createNoseHooverThermostat({ targetTemperature: p.thermostat.targetTemperature, couplingMass: p.thermostat.Q, initialZeta: p.zeta.value }) : null;
    for (let k = 0; k < p.steps; k++) {
      const c = p.controlForce.kind === 'constant' ? p.controlForce.values : p.controlForce.values.subarray(k * size, (k + 1) * size);
      m.stepVelocityVerlet(s, p.dt, provider, nh ? m.thermostatForce(bath, s).map((a, i) => a + c[i]) : c);
      if (nh) bath.zeta += (p.dt * (2 * m.kineticEnergy(s) - 3 * s.n * bath.targetTemperature)) / bath.couplingMass;
    }
    return { s, zeta: nh ? bath.zeta : 0 };
  };

  // (J22) 値は製品の順計算と完全一致。力 0 は「力なし」と一致する
  for (const [label, s, lj, bath] of [['NVE n=125', S125, LJ, NONE], ['NH n=125', S125, LJ, nose(125)], ['NVE n=27', S27, LJ27, NONE], ['NH n=27', S27, LJ27, nose(27, 0.4)]]) {
    const plain = m.runToEnd(problem(s, bath, 200, lj), true);
    for (const c of both(s.n, 200, 11)) {
      const p = pushed(s, bath, 200, c, lj), run = m.runToEnd(p, true), ref = product(p);
      check(`force ${label} ${c.kind}: 200 steps are bitwise equal to mdSolver with its external force`, same(run.pos, ref.s.pos) && same(run.vel, ref.s.vel) && run.zeta === ref.zeta);
      check(`force ${label} ${c.kind}: the force changes the run`, !same(run.pos, plain.pos));
      const zero = m.runToEnd({ ...p, controlForce: { kind: c.kind, values: new Float64Array(c.values.length) } }, true);
      check(`force ${label} ${c.kind}: a zero force is bitwise equal to none`, same(zero.pos, plain.pos) && same(zero.vel, plain.vel) && zero.zeta === plain.zeta);
      const fr = m.directionalDerivative(p, temperature, { controlForce: c.values });
      check(`force ${label} ${c.kind}: the tangent run keeps the values bitwise`, same(fr.run.pos, run.pos) && same(fr.run.vel, run.vel) && fr.run.zeta === run.zeta);
    }
  }

  // 独立参照（演算テープ）との一致。前進型・随伴の両方
  for (const [label, bath] of [['NVE', NONE], ['NH', nose(27, 0.4)]]) for (const c of both(27, 20, 5)) {
    const p = pushed(S27, bath, 20, c, LJ27), t = tapeGradient(p), a = m.runAdjoint(p, temperature).sweep, name = `force ${label} ${c.kind}`;
    check(`${name}: adjoint d/d(force) matches the tape`, maxRel(a.control, t.control) < 1e-11, `${maxRel(a.control, t.control)}`);
    check(`${name}: the other derivatives match the tape too`, maxRel(a.pos, t.pos) < 1e-11 && maxRel(a.vel, t.vel) < 1e-11
      && ['epsilon', 'sigma', ...(bath === NONE ? [] : ['targetTemperature', 'Q'])].every((q) => maxRel([a.physical[q]], [t[q]]) < 1e-10)
      && (bath === NONE || maxRel([a.zeta.value], [t.zeta]) < 1e-11));
    // (J1) 少数は前進型、多数は随伴。どちらも契約を通して同じ値
    const few = Int32Array.of(base(p), base(p) + c.values.length - 1), all = range(base(p), c.values.length);
    const f = m.computeGradient(p, temperature, few, OFF), g = m.computeGradient(p, temperature, all, OFF);
    check(`${name}: computeGradient picks the mode by count (J1)`, same(f.gradient, m.forwardGradient(p, temperature, few, OFF).gradient) && same(g.gradient, a.control));
    check(`${name}: forward mode matches the tape`, maxRel(f.gradient, [t.control[0], t.control[t.control.length - 1]]) < 1e-10);
    // 少数の数値で表した力（向き1つ）は、成分ごとの勾配との内積になる
    const shape = force(c.kind, c.values.length, 77).values;
    const d = m.directionalDerivative(p, temperature, { controlForce: shape }).derivative;
    check(`${name}: a force described by one number needs one direction`, maxRel([d], [shape.reduce((x, v, i) => x + v * g.gradient[i], 0)]) < 1e-10);
  }

  // 閉じた式: 相互作用の無い粒子では d x_S / d c_k = (S - k - 1/2) dt^2 / m
  {
    const lone = m.createMdSystem({ positions: [1, 1, 1, 6, 6, 6], masses: [2, 1], L: 12 }), S = 6;
    const p = pushed(lone, NONE, S, force('per-step', S * 6, 3));
    const x0 = { name: 'x of particle 0', value: (s) => s.continuous[0], cotangent: (s, out) => { out.pos[0] = 1; } };
    const g = m.adjointGradient(p, x0, OFF, range(base(p), S * 6));
    const expected = range(0, S * 6).reduce((a, i) => { a[i] = i % 6 === 0 ? ((S - i / 6 - 0.5) * p.dt * p.dt) / 2 : 0; return a; }, new Float64Array(S * 6));
    check('force: the free-particle gradient equals the closed form', maxRel(g.gradient, expected) < 1e-12);
    check('force: components without any effect are valid zeros (J8)', g.status.every((x, i) => x === m.statusCode(i % 6 === 0 ? 'ok' : 'valid-zero')));
    check('force: controlForceIndex addresses step, particle and axis', m.controlForceIndex(2, false, 3, 1, 2) === base(p) + 23 && m.controlForceIndex(2, true, 0, 0, 0) === 16);
  }

  // (J18・J19) 製品の順計算で取った差分との照合。規則は §3 と同じ
  let tried = 0, established = 0;
  for (const [label, bath] of [['NVE', NONE], ['NH', nose(125)]]) for (const steps of [1, 20, 100]) for (const c of both(125, steps, 21)) {
    const p = pushed(S125, bath, steps, c), g = m.runAdjoint(p, temperature).sweep.control;
    for (const q of new Set([0, 200, c.values.length >> 1, c.values.length - 1])) {
      const at = (h) => {
        const values = c.values.slice(); values[q] += h;
        const x = { ...p, controlForce: { kind: c.kind, values } };
        return { v: m.temperatureOf(product(x).s), s: m.branchSignature(m.runToEnd(x, true).tracker) };
      };
      const used = [];
      // 力は速度に dt/m 倍でしか効かないので、h は §3 の 1/dt 倍程度にする
      for (const h of [1e-3, 1e-4, 1e-5]) { const a = at(h), b = at(-h); if (a.s === b.s) used.push((a.v - b.v) / (2 * h)); }
      const tol = used.length >= 2 ? 10 * (Math.max(...used) - Math.min(...used)) + 1e-12 : Infinity;
      tried += 1;
      if (!(tol <= REFERENCE_LIMIT * Math.abs(g[q]))) continue;
      established += 1;
      const diff = Math.min(...used.map((u) => Math.abs(u - g[q])));
      check(`force ${label} S=${steps} ${c.kind} ${q}: matches differences of the product solver`, diff <= tol, `${diff} > ${tol}`);
    }
  }
  check('force: most difference references are established', established >= tried * 0.6, `${established}/${tried}`);
  console.log(`  [report] control force: difference references established ${established}/${tried}`);

  // 一定の力の勾配は、同じ値を各歩に並べた力の勾配の歩についての和
  {
    const [c] = both(125, 60, 31), S = 60;
    const series = { kind: 'per-step', values: Float64Array.from({ length: S * 375 }, (_, i) => c.values[i % 375]) };
    const one = m.runAdjoint(pushed(S125, nose(125), S, c), temperature), many = m.runAdjoint(pushed(S125, nose(125), S, series), temperature);
    const sum = new Float64Array(375); many.sweep.control.forEach((v, i) => { sum[i % 375] += v; });
    check('force: the constant form is the sum of the per-step form', one.objective === many.objective && maxRel(one.sweep.control, sum) < 1e-12);
  }

  // (J2・J12・J13) 記録の形、保存、再開
  for (const [label, bath] of [['NVE', NONE], ['NH', nose(125)]]) for (const c of both(125, 60, 41)) {
    const p = pushed(S125, bath, 60, c), name = `force ${label} ${c.kind}`, full = m.runAdjoint(p, temperature, { record: 'full' });
    check(`${name}: every record form gives bitwise the same gradient (J2)`, [1, 7, 60, 200].every((interval) => {
      const a = m.runAdjoint(p, temperature, { interval }).sweep;
      return same(a.control, full.sweep.control) && same(a.controlScale, full.sweep.controlScale) && same(a.pos, full.sweep.pos) && same(a.vel, full.sweep.vel);
    }));
    check(`${name}: the trajectory record does not grow with the force`, m.recordBytes(full.record) === m.recordBytes(m.runAdjoint(problem(S125, bath, 60), temperature, { record: 'full' }).record));

    const dir = { controlForce: force(c.kind, c.values.length, 43).values };
    const whole = m.directionalDerivative(p, temperature, dir), half = m.startForward(p, dir, false);
    const w1 = new Float64Array(375), w2 = new Float64Array(375);
    while (half.run.step < 25) m.advanceForward(half, w1, w2);
    const saved = m.saveForward(half), resumed = m.resumeForward(p, dir, saved);
    const end = resumed.ok ? m.finishForward(resumed.value, temperature) : null;
    check(`${name}: forward resume is bitwise equal to the unbroken run (J12)`, end !== null && end.objective === whole.objective && end.derivative === whole.derivative);
    const part = m.saveAdjoint(m.runAdjoint(p, temperature, {}, 33)), again = m.resumeAdjoint(p, part);
    check(`${name}: adjoint resume is bitwise equal, twice (J12)`, again.ok && same(again.value.control, full.sweep.control) && same(again.value.controlScale, full.sweep.controlScale)
      && [m.resumeAdjoint(p, part).value].every((v) => same(v.control, full.sweep.control) && same(v.controlScale, full.sweep.controlScale)));

    const other = { ...p, controlForce: { kind: c.kind, values: c.values.map((v, i) => (i === 7 ? v + 1 : v)) } };
    const { controlForce: _f, ...savedWithout } = saved, { controlForce: _a, ...partWithout } = part;
    for (const [why, r] of Object.entries({
      'forward save without the force field': m.resumeForward(p, dir, savedWithout),
      'forward save resumed under another force': m.resumeForward(other, dir, saved),
      'forward save resumed without the force': m.resumeForward(problem(S125, bath, 60), {}, saved),
      'adjoint save without the force field': m.resumeAdjoint(p, partWithout),
      'adjoint save resumed under another force': m.resumeAdjoint(other, part),
      'adjoint save resumed without the force': m.resumeAdjoint(problem(S125, bath, 60), part),
      'adjoint save without the force cotangent': m.resumeAdjoint(p, { ...part, sweep: { ...part.sweep, control: undefined } }),
      'adjoint save without the force scales': m.resumeAdjoint(p, { ...part, sweep: { ...part.sweep, controlScale: undefined } }),
    })) check(`${name}: ${why} is refused (J12)`, r.ok === false && r.reason === 'invalid-input');
    const kept = c.values[0]; c.values[0] = 1e3;
    check(`${name}: the save holds its own copy of the force`, saved.controlForce.values[0] === kept && part.controlForce.values[0] === kept);
    c.values[0] = kept;
  }
  check('force: a save of a run without a force says so (J13)', m.saveAdjoint(m.runAdjoint(problem(S27, NONE, 4, LJ27), temperature, {}, 2)).controlForce === null);

  // (J6・J10・J16) 返却契約: 形は同じまま、力の成分が末尾に付く
  for (const [label, bath, start] of [['NVE', NONE, 164], ['NH', nose(27), 166]]) for (const c of both(27, 3, 51)) {
    const p = pushed(S27, bath, 3, c, LJ27), name = `force ${label} ${c.kind}`;
    const g = m.adjointGradient(p, temperature), none = m.adjointGradient(problem(S27, bath, 3, LJ27), temperature);
    check(`${name}: the result has the same fields as without a force`, Object.keys(g).join() === Object.keys(none).join() && none.parameters.length === start);
    check(`${name}: the default layout appends the force`, g.parameters.length === start + c.values.length && g.parameters.every((q, i) => q === i));
    check(`${name}: every force component carries value, availability and reason`, range(start, c.values.length).every((i) => {
      const x = m.readComponent(g, i);
      return x.status === 'ok' && x.reason === 'smooth' && x.value === g.gradient[i] && x.value !== 0;
    }));
    const beyond = Int32Array.of(start + c.values.length);
    check(`${name}: an index past the force is refused`, m.computeGradient(p, temperature, beyond).detail !== null);
    check(`${name}: without a force its components are refused`, m.computeGradient(problem(S27, bath, 3, LJ27), temperature, Int32Array.of(start)).detail !== null);
    const zero = m.adjointGradient({ ...p, controlForce: { kind: c.kind, values: new Float64Array(c.values.length) } }, temperature);
    check(`${name}: a zero force leaves the other derivatives bitwise unchanged`, same(zero.gradient.slice(0, start), none.gradient) && zero.objective === none.objective);
    check(`${name}: the derivative at zero force is not zero`, range(start, c.values.length).every((i) => m.readComponent(zero, i).status === 'ok'));
    for (const [why, bad] of Object.entries({
      'short array': { kind: c.kind, values: c.values.slice(1) },
      'NaN value': { kind: c.kind, values: c.values.map((v, i) => (i === 2 ? NaN : v)) },
      'plain array': { kind: c.kind, values: Array.from(c.values) },
      'unknown kind': { kind: 'field', values: c.values },
      'null': null,
    })) {
      const r = m.adjointGradient({ ...p, controlForce: bad }, temperature);
      check(`${name}: ${why} is refused as invalid-input`, r.detail !== null && r.gradient.every(Number.isNaN) && r.reason.every((x) => x === m.reasonCode('invalid-input')));
    }
    let threw = false;
    try { m.directionalDerivative(problem(S27, bath, 3, LJ27), temperature, { controlForce: c.values }); } catch { threw = true; }
    check(`${name}: a force direction without a force is not ignored`, threw);
    // 力の探索は X-15 の持ち分（P-2 の 2-b）。初期値の最適化は力を動かさない
    const opt = m.optimizeInitialState(p, temperature, { parameters: Int32Array.of(start) });
    check(`${name}: the initial-state optimiser refuses force components`, opt.stop === 'invalid-input' && opt.detail !== null);
  }

  // (J7・J9・J10・J24) 最後の評価点で対がカットオフ上に来る: 隔たりを変える成分だけが微分不能
  {
    const pair = m.createMdSystem({ positions: [1, 1, 1, 2.05, 1, 1], L: 20 });
    const c = { kind: 'per-step', values: Float64Array.of(-0.3, 0, 0, 0.2, 0, 0, 0.1, 0, 0, 0.4, 0, 0) };
    const p = { ...pushed(pair, NONE, 2, c, { ...LJ, cutoff: 9 }), dt: 0.5 };
    const end = m.runToEnd(p, false).pos, gap = Math.abs(end[3] - end[0]);
    const g = m.adjointGradient({ ...p, lj: { ...LJ, cutoff: Math.min(gap, 20 - gap) } }, temperature, {}, range(base(p), 12));
    const status = range(0, 12).reduce((a, i) => [...a, m.readComponent(g, i).status], []);
    check('force: only components that move the pair across the cutoff are nondifferentiable (J9, J10)', status.every((s, i) => (i % 3 === 0 ? s === 'nondifferentiable' : m.isUsable(m.statusCode(s)))), status.join());
    const x = m.readComponent(g, 0);
    check('force: a nondifferentiable component gives one-sided values apart (J7)', x.value === null && Number.isNaN(g.gradient[0]) && Number.isFinite(x.oneSided.branchValue));
  }

  // (J8) 鏡映対称な系と力: 対称面の粒子の、面に垂直な力の勾配は真値 0
  {
    const ns = 5, r = lcg(4242), s = m.makeLatticeSystem(ns, 0.8), c = { kind: 'constant', values: new Float64Array(375) }, plane = [];
    for (let x = 0; x <= 2; x++) for (let y = 0; y < ns; y++) for (let z = 0; z < ns; z++) {
      const a = ((x * ns + y) * ns + z) * 3, b = (((ns - 1 - x) * ns + y) * ns + z) * 3;
      for (const k of [1, 2]) for (const [array, size] of [[s.pos, 0.1], [s.vel, 3], [c.values, 4]]) { array[a + k] += (r() - 0.5) * size; array[b + k] = array[a + k]; }
      if (x === 2) { s.pos[a] = s.L / 2; plane.push(a); } else {
        s.pos[a] += (r() - 0.5) * 0.1; s.pos[b] = s.L - s.pos[a];
        for (const [array, size] of [[s.vel, 3], [c.values, 4]]) { array[a] = (r() - 0.5) * size; array[b] = -array[a]; }
      }
    }
    for (const [label, bath] of [['NVE', NONE], ['NH', nose(125)]]) for (const steps of [1, 20, 100]) {
      const p = pushed(s, bath, steps, c), g = m.adjointGradient(p, temperature, OFF, range(base(p), 375));
      const wrong = range(0, 375).filter((i) => m.readComponent(g, i).status !== (plane.includes(i) ? 'valid-zero' : 'ok'));
      check(`force ${label} S=${steps}: the 25 true zeros and no others are valid-zero (J8)`, wrong.length === 0, `${wrong.length}`);
    }
  }

  // (J14・J15) 切れ目の通過は力つきの軌道で数えられ、微分は ok のまま
  {
    const c = force('per-step', 100 * 375, 61, 40), p = pushed(S125, NONE, 100, c);
    const g = m.adjointGradient(p, temperature, {}, range(base(p), 375)), d = g.discontinuities;
    const without = m.adjointGradient(problem(S125, NONE, 100), temperature, OFF).discontinuities;
    check('force: crossings are those of the run with the force', d.observed && d.cutoffCrossings > 0 && d.cutoffCrossings !== without.cutoffCrossings);
    check('force: continuous positions belong to the run with the force', maxRel(d.continuousPositions.map((x) => x - S125.L * Math.floor(x / S125.L)), product(p).s.pos) < 1e-12);
    check('force: passing the cutoff leaves the force derivatives ok', g.jumpCheck.performed && g.status.every((s) => s === m.statusCode('ok')));
  }

  // (J11) 計算の破綻は invalid-input と別の語
  {
    const p = pushed(S27, NONE, 3, { kind: 'constant', values: new Float64Array(81).fill(1e308) }, LJ27);
    const g = m.adjointGradient({ ...p, dt: 1e3 }, temperature, OFF, range(base(p), 81));
    check('force: a non-finite computation has its own reason (J11)', g.detail === null && g.reason.every((r) => r === m.reasonCode(m.BREAKDOWN_REASON)) && g.gradient.every(Number.isNaN));
  }
}

console.log(`md-grad-u63-core: ${checks} checks, ${failures} failures (${Date.now() - started} ms)`);
if (failures > 0) process.exit(1);

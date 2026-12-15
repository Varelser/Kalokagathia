// e03-s2c-hair-scatter.test.mjs — E03-S2c の確認テスト
//
// 設計 e03-s2c-marschner-scatter-design-20261202.md §4 の
// 事前登録線 H1〜H5＋決定性と、キー登録 (5件) の完全性。
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');

const ENTRY = join(here, '.e03s2c-entry.ts');
const BUNDLE = join(here, '.e03s2c-bundle.mjs');
writeFileSync(ENTRY, [
  `export * from ${JSON.stringify(join(root, 'lib', 'gpgpuHairScatter.ts'))};`,
  `export { resolveStrandScatterParams } from ${JSON.stringify(join(root, 'lib', 'gpgpuStrandSupply.ts'))};`,
  `export { DEFAULT_CONFIG } from ${JSON.stringify(join(root, 'lib', 'appStateConfigDefaults.ts'))};`,
  `export { getParameterDescription } from ${JSON.stringify(join(root, 'lib', 'parameterDescriptions.ts'))};`,
  `export { AI_SPEC_BY_KEY } from ${JSON.stringify(join(root, 'lib', 'aiControlCatalog.ts'))};`,
  `export { PARAMETER_CATALOG } from ${JSON.stringify(join(root, 'lib', 'parameterCatalog.ts'))};`,
  `export { PARAMETER_LABELS_JA } from ${JSON.stringify(join(root, 'lib', 'parameterLabelsJa.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log('PASS', name, detail);
  else { failures++; console.log('FAIL', name, detail); }
}
const DEG = Math.PI / 180;
const P = { betaR: 7.5 * DEG, alphaR: -7.5 * DEG, sigmaA: [0.5, 0.5, 0.5], eta: 1.55 };

// ── H1: 縦方向ピークが解析位置 (α_R / −α_R/2 / −3α_R/2) ──────
for (const p of [0, 1, 2]) {
  let best = -1;
  let bestX = 0;
  for (let x = -0.6; x <= 0.6; x += 0.0002) {
    const v = M.hairLongitudinal(p, x, P);
    if (v > best) { best = v; bestX = x; }
  }
  const alpha = M.hairLobeAlpha(p, P);
  ok(`H1: lobe ${p} longitudinal peak at alpha`, Math.abs(bestX - alpha) <= 0.1 * DEG,
    `peak=${(bestX / DEG).toFixed(3)}deg alpha=${(alpha / DEG).toFixed(3)}deg`);
}

// ── H2: 方位の形 ─────────────────────────────────────────────
{
  // 検出器の質量集中 (β→小の極限の登録形を β_TT で確認)
  const etaP = M.hairEtaPrime(0, P.eta);
  const phiC = M.hairSmoothPathAzimuth(1, 0.3, etaP);
  const beta = M.hairLobeBeta(1, P);
  let inside = 0;
  let total = 0;
  const N = 8192;
  for (let i = 0; i < N; i++) {
    const phi = -Math.PI + (2 * Math.PI * i) / N;
    let d = Math.abs(phi - phiC);
    if (d > Math.PI) d = 2 * Math.PI - d;
    const v = M.hairWrappedGaussian(phi - phiC, beta);
    total += v;
    if (d <= 3 * beta) inside += v;
  }
  ok('H2: detector mass within Phi +/- 3beta >= 99%', inside / total >= 0.99,
    `mass=${(inside / total).toFixed(4)} phiC=${(phiC / DEG).toFixed(2)}deg`);
}
{
  // 滑らかな経路の方位が Marschner eq. (3) と一致する (独立の照合)
  const etaP = M.hairEtaPrime(0, P.eta);
  let maxErr = 0;
  for (const p of [0, 1, 2]) {
    for (let h = -0.95; h <= 0.95; h += 0.05) {
      const gi = Math.asin(h);
      const gt = Math.asin(h / etaP);
      const expect = Math.atan2(
        Math.sin(2 * p * gt - 2 * gi + p * Math.PI),
        Math.cos(2 * p * gt - 2 * gi + p * Math.PI),
      );
      const got = M.hairSmoothPathAzimuth(p, h, etaP);
      let d = Math.abs(got - expect);
      if (d > Math.PI) d = 2 * Math.PI - d;
      maxErr = Math.max(maxErr, d);
    }
  }
  ok('H2: smooth-path azimuth matches Marschner eq. (3)', maxErr <= 1e-9,
    `maxErr=${maxErr.toExponential(2)}`);
}
{
  const P0 = { ...P, sigmaA: [0, 0, 0] };
  const argmaxAbs = (p) => {
    let best = -1;
    let bestPhi = 0;
    for (let phi = -Math.PI; phi <= Math.PI; phi += 0.005) {
      const v = M.hairAzimuthal(p, phi, 0, 0, P0)[0];
      if (v > best) { best = v; bestPhi = phi; }
    }
    return Math.abs(bestPhi);
  };
  const ttMax = argmaxAbs(1);
  ok('H2: N_TT maximum in the forward half', ttMax > Math.PI / 2, `|phi*|=${(ttMax / DEG).toFixed(1)}deg`);
  // N_R は φ 積分が減衰の平均 (1/2)∫A dh と一致する (正規化)。
  // 最大の位置は記録のみ (グレージング折り返し側に出る)。
  let intN = 0;
  let intA = 0;
  for (let phi = -Math.PI; phi < Math.PI; phi += 0.002) intN += M.hairAzimuthal(0, phi, 0, 0, P0)[0] * 0.002;
  for (let h = -1; h <= 1; h += 0.002) intA += M.hairAttenuation(0, h, 0, 0, P0)[0] * 0.002;
  ok('H2: N_R azimuthal integral equals mean attenuation', Math.abs(intN - 0.5 * intA) <= 0.02 * (0.5 * intA),
    `intN=${intN.toFixed(4)} meanA=${(0.5 * intA).toFixed(4)} argmaxR=${(argmaxAbs(0) / DEG).toFixed(1)}deg`);
}

// ── H3: エネルギー (モデルの保存量 = 方位減衰予算 ≤ 1.02) ────
{
  const P0 = { ...P, sigmaA: [0, 0, 0] };
  for (const thiDeg of [0, 30, 60, 80]) {
    const thi = thiDeg * DEG;
    let budget = 0;
    for (const p of [0, 1, 2]) {
      let intN = 0;
      for (let phi = -Math.PI; phi < Math.PI; phi += 0.004) {
        intN += M.hairAzimuthal(p, phi, thi, thi, P0)[0] * 0.004;
      }
      budget += intN;
    }
    ok(`H3: azimuthal attenuation budget <= 1.02 at thi=${thiDeg}deg`, budget <= 1.02,
      `budget=${budget.toFixed(4)}`);
  }
  // 経路ごとの予算: どの h でも Σ_p A(p, h) ≤ 1 (σ_a = 0)
  let maxSum = 0;
  for (let h = -0.99; h <= 0.99; h += 0.01) {
    const s = [0, 1, 2].reduce((acc, p) => acc + M.hairAttenuation(p, h, 0, 0, P0)[0], 0);
    if (s > maxSum) maxSum = s;
  }
  ok('H3: per-path attenuation sum <= 1', maxSum <= 1.0001, `max=${maxSum.toFixed(4)}`);
}

// ── H4: 吸収の単調性 ─────────────────────────────────────────
{
  const lobeTotal = (p, sigma) => {
    const Ps = { ...P, sigmaA: [sigma, sigma, sigma] };
    let sum = 0;
    const dTho = 2 * DEG;
    const dPhi = 3 * DEG;
    for (let tho = -89 * DEG; tho <= 89 * DEG; tho += dTho) {
      const thh = tho / 2;
      const thd = tho / 2;
      const m = M.hairLongitudinal(p, thh, Ps);
      for (let phi = -Math.PI; phi < Math.PI; phi += dPhi) {
        const n = M.hairAzimuthal(p, phi, 0, tho, Ps)[0];
        sum += (m * n) / Math.max(Math.cos(thd) ** 2, 1e-4);
      }
    }
    return sum;
  };
  for (const p of [1, 2]) {
    const t0 = lobeTotal(p, 0);
    const t1 = lobeTotal(p, 0.5);
    const t2 = lobeTotal(p, 2.0);
    ok(`H4: lobe ${p} total strictly decreases with absorption`, t0 > t1 && t1 > t2,
      `${t0.toFixed(3)} > ${t1.toFixed(3)} > ${t2.toFixed(3)}`);
  }
  const r0 = lobeTotal(0, 0);
  const r2 = lobeTotal(0, 2.0);
  ok('H4: R total unchanged by absorption', r0 === r2, `${r0} === ${r2}`);
}

// ── H5: 描画接続 (shadeFiberPoint の最明点が正反射条件の近傍) ──
{
  const Ps = { betaR: 5 * DEG, alphaR: -7.5 * DEG, sigmaA: [2, 2, 2], eta: 1.55 };
  const L = [0, 1, 0];
  const vl = Math.hypot(0.3, -1);
  const V = [0, 0.3 / vl, -1 / vl];
  let best = -1;
  let bestThh = 0;
  for (let s = -1.4; s <= 1.4; s += 0.002) {
    const t = [0, Math.sin(s), Math.cos(s)];
    const v = M.shadeFiberPoint(t, L, V, Ps)[0];
    if (v > best) {
      best = v;
      // E03S2C-1: theta_i in the same toward convention as the
      // module (this line previously used the propagation sign,
      // matching the caller's bug and masking it).
      const thi = Math.asin(Math.max(-1, Math.min(1, L[0] * t[0] + L[1] * t[1] + L[2] * t[2])));
      const tho = Math.asin(Math.max(-1, Math.min(1, V[0] * t[0] + V[1] * t[1] + V[2] * t[2])));
      bestThh = (tho + thi) / 2;
    }
  }
  ok('H5: brightest fan point near the specular condition theta_h = alpha_R',
    Math.abs(bestThh - Ps.alphaR) <= 3 * DEG,
    `theta_h(brightest)=${(bestThh / DEG).toFixed(2)}deg alpha_R=${(Ps.alphaR / DEG).toFixed(2)}deg`);
}

// ── 決定性 ───────────────────────────────────────────────────
{
  const grid = () => {
    const out = [];
    for (let thi = -1; thi <= 1; thi += 0.25) {
      for (let tho = -1; tho <= 1; tho += 0.25) {
        for (let phi = -3; phi <= 3; phi += 0.5) out.push(M.hairScatterS(thi, tho, phi, P));
      }
    }
    return JSON.stringify(out);
  };
  ok('determinism: repeated evaluation is bit-identical', grid() === grid());
}

// ── キー登録 (5件) と供給の解決 ──────────────────────────────
{
  const cfg = M.DEFAULT_CONFIG;
  ok('keys: defaults present', cfg.gpgpuStrandScatterEnabled === false
    && cfg.gpgpuStrandScatterRoughness === 7.5
    && cfg.gpgpuStrandScatterShift === -7.5
    && cfg.gpgpuStrandScatterAbsorption === 0.5
    && cfg.gpgpuStrandScatterIndex === 1.55);
  const numKeys = ['gpgpuStrandScatterRoughness', 'gpgpuStrandScatterShift', 'gpgpuStrandScatterAbsorption', 'gpgpuStrandScatterIndex'];
  let regOk = true;
  for (const k of ['gpgpuStrandScatterEnabled', ...numKeys]) {
    if (!M.getParameterDescription(k)) regOk = false;
    if (!M.AI_SPEC_BY_KEY.get(k)) regOk = false;
  }
  for (const k of numKeys) {
    if (!M.PARAMETER_CATALOG.some((e) => e.key === k)) regOk = false;
    if (!M.PARAMETER_LABELS_JA[k]) regOk = false;
  }
  ok('keys: descriptions / AI catalog / parameter catalog / JA labels complete', regOk);
  ok('supply: OFF resolves to null (S2b drawing kept)',
    M.resolveStrandScatterParams(cfg) === null);
  const on = M.resolveStrandScatterParams({ ...cfg, gpgpuStrandScatterEnabled: true });
  ok('supply: ON resolves params from keys', !!on
    && Math.abs(on.params.betaR - 7.5 * DEG) < 1e-12
    && Math.abs(on.params.alphaR + 7.5 * DEG) < 1e-12
    && on.params.sigmaA[0] === 0.5 && on.params.sigmaA[1] === 0.5 && on.params.sigmaA[2] === 0.5
    && on.params.eta === 1.55
    && Math.abs(Math.hypot(...on.lightDir) - 1) < 1e-9);
}

// ── E03S2C-2: attenuation chord is 2 cos(gammaT), not 4 cos^2 ──
{
  // Black-box: A(p) = (1-f)^2 f^(p-1) exp(-sigmaA * seg * p / cosTt).
  // With thetaI = thetaD = 0 (cosTt = 1) and f = A(0)[0]:
  // seg = -(ln(A2/A1) - ln f) / sigmaA.
  const segAt = (h) => {
    const f = M.hairAttenuation(0, h, 0, 0, P)[0];
    const a1 = M.hairAttenuation(1, h, 0, 0, P)[0];
    const a2 = M.hairAttenuation(2, h, 0, 0, P)[0];
    return -(Math.log(a2 / a1) - Math.log(f)) / P.sigmaA[0];
  };
  ok('E03S2C-2: chord at h = 0 is the diameter 2', Math.abs(segAt(0) - 2) < 1e-9,
    `seg=${segAt(0)}`);
  const gammaT = Math.asin(0.5 / P.eta);
  ok('E03S2C-2: chord at h = 0.5 is 2 cos(gammaT)',
    Math.abs(segAt(0.5) - 2 * Math.cos(gammaT)) < 1e-9, `seg=${segAt(0.5)}`);
}

// ── E03S2C-3: the single-pass azimuthal evaluation is exact ──
{
  // hairScatterS (single pass) must reproduce the manual
  // per-lobe composition bit-for-bit.
  const thetaH = (0.4 + -0.3) / 2;
  const thetaD = (-0.3 - 0.4) / 2;
  const denom = Math.max(Math.cos(thetaD) ** 2, 1e-4);
  const manual = [0, 0, 0];
  for (const p of [0, 1, 2]) {
    const m = M.hairLongitudinal(p, thetaH, P);
    if (m <= 0) continue;
    const n = M.hairAzimuthal(p, 0.9, 0.4, -0.3, P);
    for (let c = 0; c < 3; c++) manual[c] += (m * n[c]) / denom;
  }
  const fast = M.hairScatterS(0.4, -0.3, 0.9, P);
  ok('E03S2C-3: single-pass S matches the per-lobe composition exactly',
    fast[0] === manual[0] && fast[1] === manual[1] && fast[2] === manual[2],
    `fast=${fast} manual=${manual}`);
}

// ── E03S2C-3 golden: QUAD 形が分割前の対の形とビット同一 ────
{
  // 参照形は保全した対の形の実物 (scripts/fixtures の写し、
  // sha256 59be853b…)。対象モジュールと同じ esbuild 束ね方式で読む。
  // 格子は照合側 golden.mjs の設計 (36組パラメータ格子＋角度格子、
  // Object.is 比較、着地形の非有限値の数え上げ) をそのまま踏襲する。
  const REF_ENTRY = join(here, '.e03s2c-ref-entry.ts');
  const REF_BUNDLE = join(here, '.e03s2c-ref-bundle.mjs');
  writeFileSync(REF_ENTRY, [
    `export * from ${JSON.stringify(join(here, 'fixtures', 'e03s2c-hair-scatter.pair-form.ts'))};`,
    '',
  ].join('\n'));
  esbuild.buildSync({ entryPoints: [REF_ENTRY], bundle: true, format: 'esm', outfile: REF_BUNDLE, logLevel: 'silent' });
  const A = await import(REF_BUNDLE);
  rmSync(REF_ENTRY, { force: true });
  rmSync(REF_BUNDLE, { force: true });
  const B = M;
  const D = Math.PI / 180;
  const paramsList = [];
  for (const eta of [1.0001, 1.33, 1.55, 2.4]) for (const sa of [[0, 0, 0], [0.5, 0.5, 0.5], [0.2, 1.3, 4.0]]) for (const [b, a] of [[7.5, -7.5], [2, 3], [20, -10]])
    paramsList.push({ betaR: b * D, alphaR: a * D, sigmaA: sa, eta });
  let n = 0, diff = 0, nonfinite = 0; const eq = (x, y) => Object.is(x, y);
  for (const P of paramsList) {
    for (let ti = -1.5; ti <= 1.5; ti += 0.3) for (let to = -1.5; to <= 1.5; to += 0.3) for (let ph = -3.2; ph <= 3.2; ph += 0.4) {
      const a = A.hairScatterS(ti, to, ph, P), b = B.hairScatterS(ti, to, ph, P); n++;
      for (let c = 0; c < 3; c++) { if (!eq(a[c], b[c])) diff++; if (!Number.isFinite(b[c])) nonfinite++; }
      for (const p of [0, 1, 2]) { const x = A.hairAzimuthal(p, ph, ti, to, P), y = B.hairAzimuthal(p, ph, ti, to, P); n++; for (let c = 0; c < 3; c++) if (!eq(x[c], y[c])) diff++; }
    }
    for (const p of [0, 1, 2]) for (let h = -1; h <= 1; h += 0.05) for (const ti of [-1.2, 0, 0.4, 1.2]) { const x = A.hairAttenuation(p, h, ti, 0.3, P), y = B.hairAttenuation(p, h, ti, 0.3, P); n++; for (let c = 0; c < 3; c++) if (!eq(x[c], y[c])) diff++; }
  }
  ok('E03S2C-3 golden: QUAD form bit-identical to the preserved pair form (36-param grid)',
    diff === 0 && nonfinite === 0,
    `evaluations=${n} mismatches=${diff} nonfinite=${nonfinite}`);
}

// ── E03S2C-4: shade inputs are normalized / defended ────────
{
  const L = [0, 1, 0];
  const vl = Math.hypot(0.3, -1);
  const V = [0, 0.3 / vl, -1 / vl];
  const base = M.shadeFiberPoint([0, 1, 0], L, V, P);
  const scaled = M.shadeFiberPoint([0, 1, 0], [L[0] * 3, L[1] * 3, L[2] * 3], [V[0] * 0.5, V[1] * 0.5, V[2] * 0.5], P);
  ok('E03S2C-4: scaled light/view directions shade identically',
    scaled[0] === base[0] && scaled[1] === base[1] && scaled[2] === base[2],
    `base=${base} scaled=${scaled}`);
  const zero = M.shadeFiberPoint([0, 1, 0], [0, 0, 0], V, P);
  ok('E03S2C-4: zero light direction shades black, not NaN',
    zero[0] === 0 && zero[1] === 0 && zero[2] === 0, `zero=${zero}`);
  // 2026-12-14 (fix-20261214): the three input classes the
  // original section never tried — a zero view direction, NaN,
  // and Infinity. The Infinity cases are the discriminating
  // ones: hypot of an infinite component is Infinity, which
  // passed the original `!(ll0 > 1e-12)` guard and divided
  // into NaN (finding 1 of the 2026-12-14 disposition).
  const zeroV = M.shadeFiberPoint([0, 1, 0], L, [0, 0, 0], P);
  ok('E03S2C-4: zero view direction shades black, not NaN',
    zeroV[0] === 0 && zeroV[1] === 0 && zeroV[2] === 0, `zeroV=${zeroV}`);
  const nanL = M.shadeFiberPoint([0, 1, 0], [Number.NaN, 1, 0], V, P);
  ok('E03S2C-4: NaN light direction shades black, not NaN',
    nanL[0] === 0 && nanL[1] === 0 && nanL[2] === 0, `nanL=${nanL}`);
  const nanV = M.shadeFiberPoint([0, 1, 0], L, [0, Number.NaN, -1], P);
  ok('E03S2C-4: NaN view direction shades black, not NaN',
    nanV[0] === 0 && nanV[1] === 0 && nanV[2] === 0, `nanV=${nanV}`);
  const infL = M.shadeFiberPoint([0, 1, 0], [Infinity, 1, 0], V, P);
  ok('E03S2C-4: infinite light direction shades black, not NaN',
    infL[0] === 0 && infL[1] === 0 && infL[2] === 0, `infL=${infL}`);
  const infV = M.shadeFiberPoint([0, 1, 0], L, [0, Infinity, -1], P);
  ok('E03S2C-4: infinite view direction shades black, not NaN',
    infV[0] === 0 && infV[1] === 0 && infV[2] === 0, `infV=${infV}`);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

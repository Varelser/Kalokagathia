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
      const thi = Math.asin(Math.max(-1, Math.min(1, -(L[0] * t[0] + L[1] * t[1] + L[2] * t[2]))));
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

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

// Batch 3 Unit 7 — Offline Gradient-Free Calibration Loop (Surrogate + BO +
// Headless GPU Deterministic Measurement Evaluator + Static Table Export).
//
// Verifies:
//   1. Gaussian Process surrogate (Matérn 5/2 & RBF, Cholesky jitter, LML tuning,
//      posterior mean/std accuracy)
//   2. Bayesian Optimization loop (LHS/Halton DoE, EI/LCB/PI acquisitions,
//      determinism, convergence on 2D non-convex & log-scale problems,
//      Pareto front & credible set reporting)
//   3. GPU-readback observable extractors (DEM heap morphology + angle of repose
//      + non-uniqueness profile discrimination; SPH droplet radius/sphericity/
//      Laplace sigma; generic multi-observable loss)
//   4. Headless deterministic evaluator URL/#c= encoding & config contract
//      (diag=1, cpu=0, gpgpuDeterministicMode=true, quality keys preserved)
//   5. End-to-end DEM repose table & SPH Akinci sigma table calibration via
//      injected HeadlessCaptureTransport, verified against the exact product
//      table invariants (phase20-dem.test.mjs & surface-force.test.mjs)
//   6. Offline CLI --help / --dry-run smoke test
import { execFileSync } from 'node:child_process';
import { writeFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { fitGaussianProcess, defaultGpHyperparameters } from '../tools/calibration/surrogateGp.ts';
import {
  generateDoeSamples,
  runBayesianOptimization,
  unitToParams,
  paramsToUnit,
  evaluateAcquisition,
} from '../tools/calibration/bayesOpt.ts';
import {
  measureDemHeapObservables,
  evaluateDemHeapLoss,
  measureSphDropletObservables,
  computeMultiObservableLoss,
} from '../tools/calibration/observables.ts';
import {
  buildDemReposeTable,
  buildSphAkinciSigmaTable,
  interpolateSphSigmaTableT,
  formatDemReposeTableTs,
  formatSphAkinciSigmaTableTs,
} from '../tools/calibration/tableExport.ts';
import {
  encodeConfigHash,
  decodeConfigHash,
  buildDeterministicEvalUrl,
  calibrateDemReposeTable,
  calibrateSphAkinciSigmaTable,
} from '../tools/calibration/headlessEvaluator.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// ── Helper: synthetic conical heap readback snapshot (test fixture only) ──
function makeConicalHeapSample(angleDeg, opts = {}) {
  const baseR = opts.baseR ?? 20;
  const floorY = opts.floorY ?? -5;
  const speed = opts.speed ?? 0.02;
  const shoulderBump = opts.shoulderBump ?? 0;
  const parkedCount = opts.parkedCount ?? 20;
  const slope = Math.tan((angleDeg * Math.PI) / 180);
  const peakH = baseR * slope;

  const pts = [];
  const rings = 16;
  const sectors = 18;
  const layers = 3;
  for (let ri = 0; ri < rings; ri++) {
    const fracR = (ri + 0.5) / rings;
    const r = fracR * baseR;
    const maxH = Math.max(0.05, peakH * (1 - fracR) + shoulderBump * Math.sin(Math.PI * fracR));
    for (let si = 0; si < sectors; si++) {
      const theta = (si / sectors) * Math.PI * 2 + ri * 0.13;
      for (let li = 0; li < layers; li++) {
        const h = maxH * ((li + 1) / layers);
        pts.push([r * Math.cos(theta), floorY + h, r * Math.sin(theta)]);
      }
    }
  }
  const total = pts.length + parkedCount;
  const texSize = Math.ceil(Math.sqrt(total));
  const cap = texSize * texSize;
  const positions = new Float32Array(cap * 4);
  const velocities = new Float32Array(cap * 4);
  for (let i = 0; i < cap; i++) {
    if (i < pts.length) {
      positions[i * 4] = pts[i][0];
      positions[i * 4 + 1] = pts[i][1];
      positions[i * 4 + 2] = pts[i][2];
      positions[i * 4 + 3] = 1;
      velocities[i * 4] = speed;
      velocities[i * 4 + 1] = 0;
      velocities[i * 4 + 2] = 0;
      velocities[i * 4 + 3] = 0;
    } else {
      // Parked particle far outside active domain (r > 1000)
      positions[i * 4] = 9999;
      positions[i * 4 + 1] = 9999;
      positions[i * 4 + 2] = 9999;
      positions[i * 4 + 3] = 0;
    }
  }
  return { step: 180, timeSeconds: 3.0, texSize, positions, velocities };
}

// ── Helper: synthetic spherical lattice droplet readback snapshot ─────────
function makeDropletSample(spacing, radius, speed = 0.01) {
  const pts = [];
  const n = Math.ceil(radius / spacing);
  for (let ix = -n; ix <= n; ix++) {
    for (let iy = -n; iy <= n; iy++) {
      for (let iz = -n; iz <= n; iz++) {
        const x = ix * spacing;
        const y = iy * spacing;
        const z = iz * spacing;
        if (Math.hypot(x, y, z) <= radius + 1e-6) pts.push([x, y, z]);
      }
    }
  }
  const texSize = Math.ceil(Math.sqrt(pts.length));
  const cap = texSize * texSize;
  const positions = new Float32Array(cap * 4);
  const velocities = new Float32Array(cap * 4);
  for (let i = 0; i < cap; i++) {
    if (i < pts.length) {
      positions[i * 4] = pts[i][0];
      positions[i * 4 + 1] = pts[i][1];
      positions[i * 4 + 2] = pts[i][2];
      positions[i * 4 + 3] = 1;
      velocities[i * 4] = speed;
    } else {
      positions[i * 4] = 9999;
      positions[i * 4 + 1] = 9999;
      positions[i * 4 + 2] = 9999;
    }
  }
  return { step: 180, timeSeconds: 3.0, texSize, positions, velocities };
}

// ── 1. Gaussian Process Surrogate ─────────────────────────────────────────
{
  const X = [
    [0.0], [0.2], [0.4], [0.6], [0.8], [1.0],
  ];
  const fn = (x) => Math.sin(2 * Math.PI * x) + 0.3 * x;
  const y = X.map(([x]) => fn(x));

  for (const kernel of ['matern52', 'rbf']) {
    const baseHp = defaultGpHyperparameters(1, kernel);
    const untuned = fitGaussianProcess(X, y, baseHp, false);
    const tuned = fitGaussianProcess(X, y, baseHp, true);
    check(`1 GP (${kernel}): tuned LML >= untuned LML`,
      tuned.logMarginalLikelihood >= untuned.logMarginalLikelihood - 1e-9,
      `tuned=${tuned.logMarginalLikelihood.toFixed(3)}, untuned=${untuned.logMarginalLikelihood.toFixed(3)}`);

    const pTrain = tuned.predict([0.4]);
    const pMid = tuned.predict([0.5]);
    check(`1 GP (${kernel}): interpolates training point accurately`,
      Math.abs(pTrain.mean - fn(0.4)) < 0.08,
      `pred=${pTrain.mean.toFixed(4)} vs ${fn(0.4).toFixed(4)}`);
    check(`1 GP (${kernel}): uncertainty grows away from training point`,
      pMid.std > pTrain.std,
      `midStd=${pMid.std.toFixed(4)} vs trainStd=${pTrain.std.toFixed(4)}`);
  }

  // Duplicate points should not fail Cholesky thanks to adaptive jitter
  const Xdup = [[0.2, 0.3], [0.2, 0.3], [0.8, 0.7], [0.5, 0.5]];
  const ydup = [1.0, 1.0, 0.2, 0.5];
  const gpDup = fitGaussianProcess(Xdup, ydup, defaultGpHyperparameters(2, 'matern52'), true);
  const pDup = gpDup.predict([0.5, 0.5]);
  check('1 GP: handles duplicate training points with finite prediction',
    Number.isFinite(pDup.mean) && Number.isFinite(pDup.std) && pDup.std >= 0);
}

// ── 2. Bayesian Optimization Loop ─────────────────────────────────────────
{
  const lhs = generateDoeSamples(10, 3, 'lhs', 42);
  const halton = generateDoeSamples(10, 3, 'halton', 42);
  check('2 DoE: LHS & Halton produce requested shape in [0, 1]^d',
    lhs.length === 10 && halton.length === 10
    && lhs.every((p) => p.length === 3 && p.every((v) => v >= 0 && v <= 1))
    && halton.every((p) => p.length === 3 && p.every((v) => v >= 0 && v <= 1)));

  // Log-scale round-trip
  const logDims = [{ name: 'a', min: 0.25, max: 4.0, logScale: true }];
  const rawMid = unitToParams([0.5], logDims);
  check('2 logScale: u=0.5 maps to geometric mean sqrt(0.25*4)=1.0',
    Math.abs(rawMid.a - 1.0) < 1e-12 && Math.abs(paramsToUnit(rawMid, logDims)[0] - 0.5) < 1e-12);

  // Acquisition monotonicity: lower predicted mean -> higher EI/LCB/PI
  for (const acq of ['ei', 'lcb', 'pi']) {
    const good = evaluateAcquisition(0.1, 0.2, 0.5, acq, acq === 'lcb' ? 1.96 : 0.01);
    const bad = evaluateAcquisition(0.9, 0.2, 0.5, acq, acq === 'lcb' ? 1.96 : 0.01);
    check(`2 acquisition (${acq}): lower mean scores higher`, good > bad, `good=${good}, bad=${bad}`);
  }

  // 2D non-convex multi-component objective: minimum at (x=0.35, y=0.72)
  const dims2d = [
    { name: 'x', min: 0, max: 1 },
    { name: 'y', min: 0, max: 1 },
  ];
  const obj2d = (p) => {
    const c1 = (p.x - 0.35) ** 2 + 0.15 * Math.sin(6 * (p.x - 0.35)) ** 2;
    const c2 = (p.y - 0.72) ** 2 + 0.08 * (p.x - p.y + 0.37) ** 2;
    return { loss: c1 + c2, components: { c1, c2 } };
  };

  const runA = await runBayesianOptimization(obj2d, {
    dimensions: dims2d,
    maxEvaluations: 22,
    initialSamples: 6,
    acquisition: 'ei',
    seed: 12345,
  });
  const runB = await runBayesianOptimization(obj2d, {
    dimensions: dims2d,
    maxEvaluations: 22,
    initialSamples: 6,
    acquisition: 'ei',
    seed: 12345,
  });

  const doeBest = Math.min(...runA.trials.filter((t) => t.phase === 'doe').map((t) => t.loss));
  check('2 BO: deterministic reproducibility with identical seed',
    runA.trials.length === runB.trials.length
    && runA.trials.every((t, i) => t.loss === runB.trials[i].loss && t.params.x === runB.trials[i].params.x));
  check('2 BO (EI): improves substantially over initial DoE and finds optimum',
    runA.best.loss < doeBest && runA.best.loss < 0.01,
    `doeBest=${doeBest.toFixed(5)}, boBest=${runA.best.loss.toFixed(5)} at (${runA.best.params.x.toFixed(3)}, ${runA.best.params.y.toFixed(3)})`);
  check('2 BO: Pareto front is non-empty and contains best trial',
    runA.paretoFront.length >= 1 && runA.paretoFront.some((p) => p.iteration === runA.best.iteration));
  check('2 BO: credible set bounds contain best parameter values',
    runA.credibleSet.paramBounds.x.min <= runA.best.params.x
    && runA.credibleSet.paramBounds.x.max >= runA.best.params.x);

  // LCB and PI acquisitions also converge
  for (const acq of ['lcb', 'pi']) {
    const res = await runBayesianOptimization(obj2d, {
      dimensions: dims2d,
      maxEvaluations: 20,
      initialSamples: 6,
      acquisition: acq,
      seed: 99,
    });
    check(`2 BO (${acq}): converges below 0.02`, res.best.loss < 0.02, `best=${res.best.loss.toFixed(5)}`);
  }
}

// ── 3. GPU-Readback Observable Extractors ─────────────────────────────────
{
  for (const targetAngle of [20, 30, 35]) {
    const sample = makeConicalHeapSample(targetAngle, { parkedCount: 30, speed: 0.01 });
    const obs = measureDemHeapObservables(sample, { numBins: 12 });
    check(`3 DEM observable: recovers ${targetAngle} deg cone within 1.5 deg`,
      Math.abs(obs.angleDeg - targetAngle) <= 1.5 && obs.flankR2 > 0.95 && obs.parkedFraction > 0,
      `measured=${obs.angleDeg.toFixed(2)} deg, R2=${obs.flankR2.toFixed(3)}`);
  }

  // Non-uniqueness test: two heaps with same nominal angle, one with shoulder bump
  const refSample = makeConicalHeapSample(30, { shoulderBump: 0 });
  const refObs = measureDemHeapObservables(refSample, { numBins: 12 });
  const bumpedObs = measureDemHeapObservables(makeConicalHeapSample(30, { shoulderBump: 3.0 }), { numBins: 12 });
  const lossRef = evaluateDemHeapLoss(refObs, { targetAngleDeg: 30, referenceProfile: refObs.heightProfile });
  const lossBump = evaluateDemHeapLoss(bumpedObs, { targetAngleDeg: 30, referenceProfile: refObs.heightProfile });
  check('3 DEM multi-observable: full-field profile distinguishes morphology difference',
    lossBump.components.profileErr > 0.05 && lossBump.loss > lossRef.loss,
    `refLoss=${lossRef.loss.toFixed(5)}, bumpLoss=${lossBump.loss.toFixed(5)}, profileErr=${lossBump.components.profileErr?.toFixed(4)}`);

  // SPH droplet observable extraction
  const looseDrop = makeDropletSample(1.0, 5.0);
  const compressedDrop = makeDropletSample(0.92, 4.6);
  const obsLoose = measureSphDropletObservables(looseDrop, { kernelRadius: 1.6, restDensity: 6.28, eosStiffness: 3.0 });
  const obsComp = measureSphDropletObservables(compressedDrop, { kernelRadius: 1.6, restDensity: 6.28, eosStiffness: 3.0 });
  check('3 SPH observable: spherical droplet has sphericity > 0.95 and positive sigmaFit when compressed',
    obsComp.sphericity > 0.95 && obsComp.interiorDensity > obsLoose.interiorDensity && obsComp.sigmaFit > 0 && obsComp.tableTFit > 0,
    `sph=${obsComp.sphericity.toFixed(3)}, rhoLoose=${obsLoose.interiorDensity.toFixed(2)}, rhoComp=${obsComp.interiorDensity.toFixed(2)}, sigma=${obsComp.sigmaFit.toFixed(4)}`);

  // Generic multi-observable loss
  const gen = computeMultiObservableLoss(
    { spread: 1.2, centroidY: 0.5 },
    [{ key: 'spread', target: 1.0, scale: 1.0, weight: 1 }, { key: 'centroidY', target: 0.5, scale: 0.5, weight: 1 }],
  );
  check('3 generic multi-observable loss computes expected residual',
    Math.abs(gen.loss - 0.04) < 1e-12 && Math.abs(gen.components.spread - 0.2) < 1e-12);
}

// ── 4. Headless URL / #c= Config Contract ─────────────────────────────────
{
  const baseCfg = { gpgpuTextureSize: 256, gpgpuGrainsEnabled: true, gpgpuGrainsDemEnabled: true };
  const url = buildDeterministicEvalUrl('http://127.0.0.1:3000/', 'cal-test', baseCfg, 60);
  check('4 URL includes ?diag=1&cpu=0#c=', url.includes('?diag=1&cpu=0#c='));
  const hashPart = url.slice(url.indexOf('#c='));
  const decoded = decodeConfigHash(hashPart);
  check('4 #c= round-trip forces deterministic mode & preserves quality keys',
    decoded.name === 'cal-test'
    && decoded.config.gpgpuDeterministicMode === true
    && decoded.config.gpgpuDeterministicFps === 60
    && decoded.config.gpgpuTextureSize === 256);
  const h2 = encodeConfigHash('x', { a: 1 });
  check('4 encode/decode round-trip exact', decodeConfigHash(h2).config.a === 1);
}

// ── 5. End-to-end Table Calibration via Injected HeadlessCaptureTransport ─
{
  // 5a. DEM repose table calibration (6 rows: 15..40 deg)
  let capturedCount = 0;
  const demTransport = {
    async capture(req) {
      capturedCount += 1;
      if (req.config.gpgpuDeterministicMode !== true) {
        throw new Error('deterministic mode must be enabled');
      }
      if (req.config.gpgpuGrainsReposeAngle !== 0) {
        throw new Error('repose angle override must be 0 during calibration');
      }
      const mu = Number(req.config.gpgpuGrainsFriction ?? 0.3);
      const roll = Number(req.config.gpgpuGrainsDemRollingFriction ?? 0.05);
      // Smooth monotone synthetic response matching the physical range ~15..41 deg
      const angleDeg = 12 + 22 * mu + 26 * roll;
      return {
        mode: true,
        fps: req.fps,
        warmupSteps: req.warmupSteps,
        route: 'webgpu-mock',
        samples: [makeConicalHeapSample(angleDeg)],
      };
    },
  };

  const demCal = await calibrateDemReposeTable(demTransport, {
    baseConfig: { gpgpuTextureSize: 128 },
    targetAnglesDeg: [15, 20, 25, 30, 35, 40],
    fps: 60,
    warmupSteps: 60,
    sampleSteps: [120],
    boOptions: { maxEvaluations: 14, initialSamples: 5, seed: 777, targetLossTolerance: 1e-4 },
  });

  check('5a DEM table calibration: valid 6-row table covering 15..40 deg',
    demCal.valid && demCal.rows.length === 6 && demCal.rows[0].angleDeg === 15 && demCal.rows[5].angleDeg === 40,
    JSON.stringify(demCal.validationErrors));
  check('5a DEM table: monotone in angleDeg and non-decreasing in rollingFriction (phase20 invariant)',
    demCal.rows.every((r, i, arr) => i === 0 || (r.angleDeg > arr[i - 1].angleDeg && r.rollingFriction >= arr[i - 1].rollingFriction)));
  check('5a DEM table: TS snippet matches GRAINS_DEM_REPOSE_TABLE export shape',
    demCal.tsSnippet.includes('export const GRAINS_DEM_REPOSE_TABLE: readonly GrainsDemReposeRow[]')
    && capturedCount > 0);

  // 5b. SPH Akinci sigma table calibration (4 nodes)
  const restDensity = 6.28125;
  const sphTransport = {
    async capture(req) {
      if (req.config.gpgpuSphSurfaceTensionAkinciMode !== 'coefficient') {
        throw new Error('SPH calibration must run in coefficient mode');
      }
      const strength = Number(req.config.gpgpuSphSurfaceTensionAkinci ?? 1.0);
      // Higher strength compresses the droplet slightly more -> higher interior density -> higher Laplace sigma
      const spacing = Math.max(0.85, 1.0 - 0.008 * Math.pow(strength, 0.85));
      return {
        mode: true,
        fps: req.fps,
        warmupSteps: req.warmupSteps,
        route: 'webgpu-mock',
        samples: [makeDropletSample(spacing, 5.0 * spacing)],
      };
    },
  };

  // Measure target sigmas inside the synthetic transport's reachable range
  const targetSigmas = [0.2, 0.45, 0.9, 1.6];
  const sphCal = await calibrateSphAkinciSigmaTable(sphTransport, {
    baseConfig: { gpgpuTextureSize: 128 },
    targetSigmas,
    kernelRadius: 1.6,
    restDensity,
    eosStiffness: 3.0,
    useUnitKernel: true,
    fps: 60,
    warmupSteps: 60,
    sampleSteps: [120],
    boOptions: { maxEvaluations: 12, initialSamples: 4, seed: 888, targetLossTolerance: 1e-4 },
  });

  check('5b SPH table calibration: valid 4-node strictly monotone table (surface-force invariant)',
    sphCal.valid
    && sphCal.entries.length === 4
    && sphCal.entries.every((p, i, arr) => i === 0 || (p[0] > arr[i - 1][0] && p[1] > arr[i - 1][1])),
    JSON.stringify({ errors: sphCal.validationErrors, entries: sphCal.entries }));
  check('5b SPH table: log-log interpolation reproduces all nodes within 1e-9',
    sphCal.maxRelativeResidual < 1e-9,
    `maxRel=${sphCal.maxRelativeResidual}`);
  check('5b SPH table: TS snippet matches SPH_AKINCI_SIGMA_TABLE export shape',
    sphCal.tsSnippet.includes('export const SPH_AKINCI_SIGMA_TABLE: ReadonlyArray<readonly [number, number]>'));

  // Standalone table validator negative checks
  const badDem = buildDemReposeTable([{ angleDeg: 20, muS: 0.2, rollingFriction: 0.1 }]);
  check('5c table validator rejects < 2 DEM rows', !badDem.ok);
  const badSph = buildSphAkinciSigmaTable([{ strength: 1, tableT: 2 }, { strength: 2, tableT: 1 }]);
  check('5c table validator rejects non-monotone SPH table', !badSph.ok);
  check('5c formatters produce non-empty snippets',
    formatDemReposeTableTs(demCal.rows).length > 0 && formatSphAkinciSigmaTableTs(sphCal.entries).length > 0
    && interpolateSphSigmaTableT(sphCal.entries, sphCal.entries[1][0]) > 0);
}

// ── 6. Offline CLI --help and --dry-run smoke test ────────────────────────
{
  const cliPath = join(ROOT, 'tools', 'calibration', 'cli.mjs');
  const helpOut = execFileSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });
  check('6 CLI --help prints usage', helpOut.includes('--mode <dem-repose|sph-sigma>'));

  const tmpSpec = join(ROOT, 'scripts', `.batch3-u7-dryspec-${process.pid}.json`);
  writeFileSync(tmpSpec, JSON.stringify({
    fps: 60,
    warmupSteps: 60,
    sampleSteps: [120],
    maxEvaluations: 8,
    baseConfig: { gpgpuTextureSize: 128 },
  }));
  try {
    const dryOut = execFileSync(
      process.execPath,
      [cliPath, '--mode', 'dem-repose', '--spec', tmpSpec, '--dry-run'],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(dryOut);
    check('6 CLI --dry-run emits valid deterministic eval URLs',
      parsed.dryRun === true
      && parsed.mode === 'dem-repose'
      && Array.isArray(parsed.preview)
      && parsed.preview.length === 4
      && parsed.preview[0].url.includes('?diag=1&cpu=0#c='));
  } finally {
    unlinkSync(tmpSpec);
  }
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

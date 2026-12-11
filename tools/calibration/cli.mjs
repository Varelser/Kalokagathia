#!/usr/bin/env node
/**
 * Offline gradient-free calibration CLI (batch3 u7 — candidate 1+14).
 *
 * Drives the product GPU simulation headlessly via Playwright +
 * `window.__kaloDiag.runDeterministicCapture` (no CPU twin) and exports
 * fitted static calibration tables matching:
 *   - GRAINS_DEM_REPOSE_TABLE (lib/gpgpuGrains.ts)
 *   - SPH_AKINCI_SIGMA_TABLE  (lib/gpgpuLifecycle.ts)
 *
 * Usage:
 *   node tools/calibration/cli.mjs --mode dem-repose --spec <spec.json> --out <dir> [options]
 *   node tools/calibration/cli.mjs --mode sph-sigma  --spec <spec.json> --out <dir> [options]
 *
 * Options:
 *   --mode <dem-repose|sph-sigma>  Calibration target mode
 *   --spec <file>                  JSON specification (baseConfig, targets, fps, warmupSteps, sampleSteps, budget)
 *   --app-url <url>                Running app URL (default: http://127.0.0.1:3000/)
 *   --out <dir>                    Output directory for report JSON and TS table snippet
 *   --chrome <path>                Optional Chrome executable path
 *   --metal                        Pass --use-angle=metal to Chromium (iMac real GPU)
 *   --dry-run                      Validate spec and print resolved deterministic URLs without launching browser
 *   --help                         Show usage
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  buildDeterministicEvalUrl,
  calibrateDemReposeTable,
  calibrateSphAkinciSigmaTable,
  createPlaywrightCaptureTransport,
  DEFAULT_DEM_REPOSE_DIMENSIONS,
  DEFAULT_SPH_AKINCI_DIMENSIONS,
} from './headlessEvaluator.ts';
import { generateDoeSamples, unitToParams } from './bayesOpt.ts';

const argv = process.argv.slice(2);
const opt = (flag, fallback) => {
  const i = argv.indexOf(flag);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};
const has = (flag) => argv.includes(flag);

const USAGE = `Usage:
  node tools/calibration/cli.mjs --mode <dem-repose|sph-sigma> --spec <spec.json> --out <dir> [--app-url <url>] [--chrome <path>] [--metal] [--dry-run]`;

if (has('--help') || argv.length === 0) {
  console.log(USAGE);
  process.exit(0);
}

const mode = opt('--mode', '');
const specPath = opt('--spec', '');
const outDir = opt('--out', '');
const appUrl = opt('--app-url', process.env.APP_URL || 'http://127.0.0.1:3000/');
const chromePath = opt('--chrome', '');
const useMetal = has('--metal');
const dryRun = has('--dry-run');

if (mode !== 'dem-repose' && mode !== 'sph-sigma') {
  console.error(`error: --mode must be "dem-repose" or "sph-sigma" (got "${mode}")`);
  process.exit(2);
}
if (!specPath) {
  console.error('error: --spec <path> is required');
  process.exit(2);
}

const spec = JSON.parse(fs.readFileSync(path.resolve(specPath), 'utf8'));
const fps = Number(spec.fps ?? 60);
const warmupSteps = Number(spec.warmupSteps ?? 120);
const sampleSteps = Array.isArray(spec.sampleSteps) && spec.sampleSteps.length > 0
  ? spec.sampleSteps.map(Number)
  : [warmupSteps + 60];
const baseConfig = spec.baseConfig ?? {};

if (dryRun) {
  const dims = spec.dimensions ?? (mode === 'dem-repose' ? DEFAULT_DEM_REPOSE_DIMENSIONS : DEFAULT_SPH_AKINCI_DIMENSIONS);
  const doe = generateDoeSamples(Math.min(4, Number(spec.maxEvaluations ?? 12)), dims.length, spec.doeMethod ?? 'lhs', spec.seed ?? 20261209);
  const preview = doe.map((u, idx) => {
    const params = unitToParams(u, dims);
    const overrides = {};
    for (const d of dims) overrides[d.configKey ?? d.name] = params[d.name];
    return {
      iteration: idx,
      params,
      url: buildDeterministicEvalUrl(appUrl, `${mode}-dry-${idx}`, { ...baseConfig, ...overrides }, fps),
    };
  });
  console.log(JSON.stringify({ dryRun: true, mode, appUrl, fps, warmupSteps, sampleSteps, preview }, null, 2));
  process.exit(0);
}

if (!outDir) {
  console.error('error: --out <dir> is required unless --dry-run is set');
  process.exit(2);
}

fs.mkdirSync(path.resolve(outDir), { recursive: true });
const transport = await createPlaywrightCaptureTransport({
  appUrl,
  chromePath: chromePath || undefined,
  useMetal,
});

try {
  if (mode === 'dem-repose') {
    const targetAnglesDeg = spec.targetAnglesDeg ?? [15, 20, 25, 30, 35, 40];
    const result = await calibrateDemReposeTable(transport, {
      baseConfig,
      targetAnglesDeg,
      fps,
      warmupSteps,
      sampleSteps,
      dimensions: spec.dimensions,
      referenceProfilesByAngle: spec.referenceProfilesByAngle,
      boOptions: {
        maxEvaluations: Number(spec.maxEvaluations ?? 18),
        initialSamples: spec.initialSamples ? Number(spec.initialSamples) : undefined,
        doeMethod: spec.doeMethod,
        kernel: spec.kernel,
        acquisition: spec.acquisition,
        seed: spec.seed ? Number(spec.seed) : undefined,
        targetLossTolerance: spec.targetLossTolerance ? Number(spec.targetLossTolerance) : undefined,
      },
    });
    fs.writeFileSync(path.join(outDir, 'calibration-report.json'), JSON.stringify(result, null, 2) + '\n');
    fs.writeFileSync(path.join(outDir, 'GRAINS_DEM_REPOSE_TABLE.snippet.ts'), result.tsSnippet);
    console.log(`DEM repose calibration complete: valid=${result.valid}, rows=${result.rows.length}, out=${outDir}`);
    process.exit(result.valid ? 0 : 1);
  } else {
    const targetSigmas = spec.targetSigmas ?? [0.11, 0.19, 0.36, 0.68];
    const result = await calibrateSphAkinciSigmaTable(transport, {
      baseConfig,
      targetSigmas,
      kernelRadius: Number(spec.kernelRadius ?? 1.6),
      restDensity: Number(spec.restDensity ?? 6.28125),
      eosStiffness: spec.eosStiffness !== undefined ? Number(spec.eosStiffness) : 3.0,
      useUnitKernel: spec.useUnitKernel ?? true,
      fps,
      warmupSteps,
      sampleSteps,
      dimensions: spec.dimensions,
      boOptions: {
        maxEvaluations: Number(spec.maxEvaluations ?? 14),
        initialSamples: spec.initialSamples ? Number(spec.initialSamples) : undefined,
        doeMethod: spec.doeMethod,
        kernel: spec.kernel,
        acquisition: spec.acquisition,
        seed: spec.seed ? Number(spec.seed) : undefined,
        targetLossTolerance: spec.targetLossTolerance ? Number(spec.targetLossTolerance) : undefined,
      },
    });
    fs.writeFileSync(path.join(outDir, 'calibration-report.json'), JSON.stringify(result, null, 2) + '\n');
    fs.writeFileSync(path.join(outDir, 'SPH_AKINCI_SIGMA_TABLE.snippet.ts'), result.tsSnippet);
    console.log(`SPH Akinci sigma calibration complete: valid=${result.valid}, entries=${result.entries.length}, out=${outDir}`);
    process.exit(result.valid ? 0 : 1);
  }
} finally {
  await transport.close?.();
}

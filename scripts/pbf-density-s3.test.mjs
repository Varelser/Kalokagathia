// Dedicated tests for SOLVER-PBF-DENSITY step 3: the plan
// resolution, the derived rest density, and the GPU
// shaders' fidelity pins against the CPU twin.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(join(root, 'package.json'));
const esbuild = req('esbuild');
const out = await esbuild.build({
  entryPoints: [join(root, 'lib/gpgpuPbfDensity.ts')],
  bundle: true, format: 'esm', write: false, logLevel: 'silent',
});
const M = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
const { resolvePbfDensityPlan, pbfRestDensityForH, pbfDensities, pbfNeighborsBruteForce, PBF_DENSITY_DEFAULTS } = M;

let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failures++;
};

// Plan resolution.
{
  const off = resolvePbfDensityPlan({}, 2);
  check('default plan is inactive', off.active === false);
  const on = resolvePbfDensityPlan({ gpgpuPbfDensityEnabled: true, gpgpuPbfDensityCompliance: 0.25 }, 2);
  check('enabled plan is active with h = cell size', on.active === true && on.h === 2);
  check('alpha is carried and clamped', on.alpha === 0.25 && resolvePbfDensityPlan({ gpgpuPbfDensityEnabled: true, gpgpuPbfDensityCompliance: 7 }, 2).alpha === 1);
  check('relaxation and s_corr are the calibrated internals', on.relaxation === 0.5 && on.sCorrK === 0.001);
  check('plan rest density matches the direct derivation', on.restDensity === pbfRestDensityForH(2));
}

// rho0 derivation: the value at h=1 is the step-2 measured
// lattice density (5.9251 at spacing 0.55).
{
  const rho0 = pbfRestDensityForH(1);
  check('rho0 at h=1 matches the step-2 calibration', Math.abs(rho0 - 5.9251) < 0.01);
  // Scaling: rho0 ~ 1/h^3 in 3D (kernel normalisation).
  const rho2 = pbfRestDensityForH(2);
  check('rho0 scales as h^-3', Math.abs(rho2 - rho0 / 8) / (rho0 / 8) < 0.02);
}

// Shader fidelity pins: the GLSL carries the twin's
// constants and the XPBD form.
{
  const src = readFileSync(join(root, 'components/gpgpuShaderSimulationPbfDensity.ts'), 'utf8');
  check('GLSL poly6 constant matches the twin', src.includes('315.0 / (64.0 * 3.14159265'));
  check('GLSL spiky constant matches the twin', src.includes('-45.0 / (3.14159265'));
  check('GLSL lambda carries alphaTilde', src.includes('uPbfAlphaTilde'));
  check('GLSL s_corr constants are the twin defaults', src.includes('-0.001 * pow(') && src.includes('0.3 * h'));
  check('GLSL delta applies the relaxation', src.includes('delta * uPbfRelaxation'));
  check('GLSL preserves the position alpha', src.includes('texture2D(uPosTex, vUv).a'));
  check('twin defaults are the calibrated set', PBF_DENSITY_DEFAULTS.relaxation === 0.5 && PBF_DENSITY_DEFAULTS.sCorrK === 0.001);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

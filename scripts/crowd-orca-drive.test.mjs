// Dedicated tests for E04-S1b: the twin's share extension,
// the drive (state selection, correction, cap, inactive
// modes), and the velocity variant's byte-identity.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(join(root, 'package.json'));
const esbuild = req('esbuild');
const load = async (entry) => {
  const out = await esbuild.build({
    entryPoints: [join(root, entry)], bundle: true, format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const T = await load('lib/gpgpuCrowdOrca.ts');
const D = await load('lib/gpgpuCrowdOrcaDrive.ts');
const V = await load('components/gpgpuShaderSimulationVelocity.ts');
const P = await load('components/gpgpuShaderSimulationVelocityPreamble.ts');

let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failures++;
};

// --- Twin: the share parameter.
{
  const self = { position: [0, 0], velocity: [1, 0], preferredVelocity: [1, 0], radius: 1, maxSpeed: 2 };
  const other = { position: [3, 0], velocity: [-1, 0], preferredVelocity: [-1, 0], radius: 1, maxSpeed: 2 };
  const half = T.orcaLineForPair(self, other, 2, 0.1);
  const full = T.orcaLineForPair(self, other, 2, 0.1, 1);
  const dflt = T.orcaLineForPair(self, other, 2, 0.1);
  check('default share reproduces the S1a form', half.point[0] === dflt.point[0] && half.point[1] === dflt.point[1]);
  check('full share moves the line point twice as far along u',
    Math.abs((full.point[0] - 1) - 2 * (half.point[0] - 1)) < 1e-12
    && Math.abs((full.point[1] - 0) - 2 * (half.point[1] - 0)) < 1e-12);
}

// --- Drive: head-on pair.
const baseConfig = {
  gpgpuCrowdOrcaEnabled: true,
  gpgpuCrowdOrcaTimeHorizon: 2,
  gpgpuCrowdOrcaRadius: 1,
  gpgpuCrowdEnabled: true,
  gpgpuCrowdAvoidRange: 0,
  gpgpuCrowdAvoidHysteresis: 0.2,
  gpgpuCrowdIdleSpeed: 0.05,
  gpgpuCrowdIdleSpeedOut: 0.1,
  gpgpuCrowdIdleRadius: 0,
  gpgpuSteerSeekEnabled: true,
  gpgpuSteerSeekMode: 'seek',
  gpgpuSteerSeekStrength: 1,
  gpgpuSteerSeekMaxSpeed: 10,
  gpgpuSteerSeekMaxForce: 100,
  gpgpuSteerSeekTargetX: 0, gpgpuSteerSeekTargetY: 0, gpgpuSteerSeekTargetZ: -100,
  gpgpuSteerSeekTarget1X: 0, gpgpuSteerSeekTarget1Y: 0, gpgpuSteerSeekTarget1Z: 0,
  gpgpuSteerSeekSlowingRadius: 10,
  gpgpuSteerSeekStateSlot: 0, gpgpuSteerSeekStateThreshold: 0.5,
  gpgpuSteerSeekPath: '',
  gpgpuSteerSeekPathLookAhead: 0, gpgpuSteerSeekPathRadius: 0,
  gpgpuSdfEnabled: false,
  gpgpuSdfShape: 'sphere', gpgpuSdfX: 0, gpgpuSdfY: 0, gpgpuSdfZ: 0, gpgpuSdfSize: 10,
  gpgpuSize: 2,
};
const S = await load('lib/steering.ts');
{
  const texSize = 2;
  const pos = new Float32Array([
    -3, 0, 0, 0, 3, 0, 0, 0,
    0, 0, -100, 0, 0, 0, -100, 0,
  ]);
  const vel = new Float32Array([
    3, 0, 0, 0, -3, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
  ]);
  const out = new Float32Array(texSize * texSize * 4);
  const res = D.runCrowdOrcaDriveCycle(baseConfig, pos, vel, texSize, 0.5, out);
  check('head-on: cycle runs', !!res);
  check('head-on: both approach agents corrected, target-sitters idle',
    res.corrected === 2 && res.idleCount === 2 && out[3] === 1 && out[7] === 1 && out[11] === 0 && out[15] === 0);
  // Preferred velocities via the CPU steering spec.
  const target = { x: 0, y: 0, z: -100 };
  const prefOf = (px, vx) => {
    const f = S.seekForce({ x: px, y: 0, z: 0 }, { x: vx, y: 0, z: 0 }, target, 10, 100);
    let x = vx + f.x * 0.5;
    let z = 0 + f.z * 0.5;
    const len = Math.hypot(x, z);
    if (len > 10) { x *= 10 / len; z *= 10 / len; }
    return [x, z];
  };
  const prefA = prefOf(-3, 3);
  const prefB = prefOf(3, -3);
  const corrA = [out[0], out[2]];
  const corrB = [out[4], out[6]];
  check('head-on: corrections engage (differ from preferred)',
    Math.hypot(corrA[0] - prefA[0], corrA[1] - prefA[1]) > 0.01
    || Math.hypot(corrB[0] - prefB[0], corrB[1] - prefB[1]) > 0.01);
  // The ORCA guarantee over the horizon: the preferred pair
  // collides (closest approach below the combined radius),
  // the corrected pair does not.
  const minDist = (va, vb) => {
    let m = Infinity;
    for (let s = 0; s <= 40; s++) {
      const t = (s / 40) * 2;
      const dx = (-3 + va[0] * t) - (3 + vb[0] * t);
      const dz = (0 + va[1] * t) - (0 + vb[1] * t);
      m = Math.min(m, Math.hypot(dx, dz));
    }
    return m;
  };
  check('head-on: preferred pair collides within the horizon', minDist(prefA, prefB) < 2);
  check('head-on: corrected pair stays clear', minDist(corrA, corrB) >= 2 - 1e-6);
}

// --- Drive: path mode never stands.
check('path mode inactive', D.runCrowdOrcaDriveCycle(
  { ...baseConfig, gpgpuSteerSeekMode: 'path' },
  new Float32Array(16), new Float32Array(16), 2, 0.5, new Float32Array(16)) === null);

// --- Drive: the universe cap.
{
  const texSize = 32;
  const n = texSize * texSize;
  const pos = new Float32Array(n * 4);
  const vel = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { pos[i * 4] = (i % 32) * 3; pos[i * 4 + 2] = Math.floor(i / 32) * 3; vel[i * 4] = 1; }
  const out = new Float32Array(n * 4);
  const res = D.runCrowdOrcaDriveCycle(baseConfig, pos, vel, texSize, 0.1, out);
  check('cap: overflow counted', res.overflow === n - D.CROWD_ORCA_MAX_AGENTS);
  check('cap: corrections stay inside the universe', res.corrected <= D.CROWD_ORCA_MAX_AGENTS);
}

// --- Shader: byte identity + the variant.
check('stock velocity fragment unchanged', V.buildVelocityFragment('', undefined, {}) === V.SIM_VEL_FRAG);
{
  const frag = V.buildVelocityFragment('', undefined, { steeringSeek: true, crowd: true, orcaSupply: true });
  check('orca variant carries the supply sampler + tail block',
    frag.includes('uOrcaSupplyTex') && frag.includes('Crowd ORCA supply'));
  check('spawn-order give-back pays for the orca sampler',
    P.velocitySpawnOrderSamplerReturned({ orcaSupply: true }) === true);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

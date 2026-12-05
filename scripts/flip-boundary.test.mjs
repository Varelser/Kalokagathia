// FLIP-BOUNDARY dedicated test: the spec resolution from
// config, the mode codes, and the CPU twin of the boundary
// enforcement (faces, corners, separating velocities,
// interior cells, free-slip identity), plus the shader /
// runner wiring pins.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const req = createRequire(join(process.cwd(), 'package.json'));
const esbuild = req('esbuild');
const out = await esbuild.build({
  entryPoints: [join(process.cwd(), 'lib/flip3d.ts')],
  bundle: true, format: 'esm', write: false, logLevel: 'silent',
});
const mod = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
const {
  resolveFlip3dCollisionSpec,
  flip3dBoundarySpecFromConfig,
  flip3dBoundaryEnforced,
  flip3dBoundaryModeCode,
  flip3dBoundaryEnforceVelocity,
} = mod;

let fails = 0;
const check = (name, cond) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (!cond) fails++; };
const eq3 = (a, b) => Math.abs(a.x - b.x) < 1e-12 && Math.abs(a.y - b.y) < 1e-12 && Math.abs(a.z - b.z) < 1e-12;

const N = 8;
// 1. Spec resolution: defaults, unknown mode, clamped friction.
{
  const d = flip3dBoundarySpecFromConfig({});
  check('default spec is free-slip with friction 0', d.boundary === 'free-slip' && d.slipFriction === 0);
  const u = flip3dBoundarySpecFromConfig({ gpgpuFlipBoundary: 'weird', gpgpuFlipSlipFriction: 7 });
  check('unknown mode falls back to free-slip, friction clamped', u.boundary === 'free-slip' && u.slipFriction === 1);
  const v = flip3dBoundarySpecFromConfig({ gpgpuFlipBoundary: 'viscous-slip', gpgpuFlipSlipFriction: 0.25 });
  check('viscous-slip resolves with its friction', v.boundary === 'viscous-slip' && v.slipFriction === 0.25);
}
// 2. Gate and mode codes.
{
  check('free-slip is not enforced', flip3dBoundaryEnforced({}) === false);
  check('no-slip is enforced', flip3dBoundaryEnforced({ gpgpuFlipBoundary: 'no-slip' }) === true);
  check('mode codes 0/1/2', flip3dBoundaryModeCode(resolveFlip3dCollisionSpec({ boundary: 'free-slip' })) === 0
    && flip3dBoundaryModeCode(resolveFlip3dCollisionSpec({ boundary: 'no-slip' })) === 1
    && flip3dBoundaryModeCode(resolveFlip3dCollisionSpec({ boundary: 'viscous-slip' })) === 2);
}
// 3. Free-slip: every cell unchanged.
{
  const spec = resolveFlip3dCollisionSpec({ boundary: 'free-slip' });
  const v = { x: -1, y: 2, z: -3 };
  check('free-slip leaves a boundary cell unchanged', eq3(flip3dBoundaryEnforceVelocity(v, { x: 0, y: 0, z: 0 }, N, spec), v));
}
// 4. No-slip: penetrating velocity at a face is fully removed;
//    separating velocity is untouched; interior untouched.
{
  const spec = resolveFlip3dCollisionSpec({ boundary: 'no-slip' });
  check('no-slip removes a penetrating velocity at the low-x face',
    eq3(flip3dBoundaryEnforceVelocity({ x: -2, y: 1, z: 1 }, { x: 0, y: 4, z: 4 }, N, spec), { x: 0, y: 0, z: 0 }));
  check('no-slip keeps a separating velocity',
    eq3(flip3dBoundaryEnforceVelocity({ x: 2, y: 1, z: 1 }, { x: 0, y: 4, z: 4 }, N, spec), { x: 2, y: 1, z: 1 }));
  check('no-slip leaves an interior cell unchanged',
    eq3(flip3dBoundaryEnforceVelocity({ x: -2, y: 1, z: 1 }, { x: 4, y: 4, z: 4 }, N, spec), { x: -2, y: 1, z: 1 }));
  check('no-slip at the high-z face removes the velocity',
    eq3(flip3dBoundaryEnforceVelocity({ x: 1, y: 1, z: 3 }, { x: 4, y: 4, z: N - 1 }, N, spec), { x: 0, y: 0, z: 0 }));
}
// 5. Viscous-slip: tangential scaled by (1 - mu), normal
//    penetration removed; mu = 0 keeps the tangential part
//    whole; mu = 1 equals no-slip.
{
  const spec = resolveFlip3dCollisionSpec({ boundary: 'viscous-slip', slipFriction: 0.5 });
  check('viscous-slip halves the tangential part at the low-x face',
    eq3(flip3dBoundaryEnforceVelocity({ x: -2, y: 2, z: 4 }, { x: 0, y: 4, z: 4 }, N, spec), { x: 0, y: 1, z: 2 }));
  const s0 = resolveFlip3dCollisionSpec({ boundary: 'viscous-slip', slipFriction: 0 });
  check('viscous-slip mu=0 keeps the tangential part whole',
    eq3(flip3dBoundaryEnforceVelocity({ x: -2, y: 2, z: 4 }, { x: 0, y: 4, z: 4 }, N, s0), { x: 0, y: 2, z: 4 }));
  const s1 = resolveFlip3dCollisionSpec({ boundary: 'viscous-slip', slipFriction: 1 });
  check('viscous-slip mu=1 removes the velocity like no-slip',
    eq3(flip3dBoundaryEnforceVelocity({ x: -2, y: 2, z: 4 }, { x: 0, y: 4, z: 4 }, N, s1), { x: 0, y: 0, z: 0 }));
}
// 6. Corner cell: faces apply in sequence; a velocity
//    penetrating two faces is handled by both.
{
  const spec = resolveFlip3dCollisionSpec({ boundary: 'viscous-slip', slipFriction: 0.5 });
  const out = flip3dBoundaryEnforceVelocity({ x: -2, y: -2, z: 3 }, { x: 0, y: 0, z: 4 }, N, spec);
  check('corner applies both touched faces', eq3(out, { x: 0, y: 0, z: 0.75 }));
}
// 7. Wiring pins: shader gate, runner uniform setting, and the
//    material's defaults.
{
  const shader = readFileSync(join(process.cwd(), 'components/gpgpuShaderSimulationFlip3d.ts'), 'utf8');
  check('shader carries the gated enforcement', shader.includes('if (uBoundaryMode > 0.5) vel = flip3dBoundaryEnforce(vel, cell);')
    && shader.includes('FLIP3D_BOUNDARY_GLSL'));
  const passes = readFileSync(join(process.cwd(), 'components/gpgpuFlip3dPasses.ts'), 'utf8');
  check('runner resolves the spec into the subtract uniforms', passes.includes('flip3dBoundarySpecFromConfig(config)')
    && passes.includes('flip3dBoundaryModeCode(boundarySpec)'));
  const assets = readFileSync(join(process.cwd(), 'components/useGpgpuSimulationAssets.ts'), 'utf8');
  check('subtract material defaults the mode to 0', assets.includes('uBoundaryMode: { value: 0 }'));
}

console.log(fails === 0 ? 'ALL PASS' : `${fails} FAILURES`);
process.exit(fails === 0 ? 0 : 1);

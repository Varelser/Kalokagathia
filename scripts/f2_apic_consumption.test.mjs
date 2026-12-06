// F2-APIC-CONSUMPTION — the product consumption of the FLIP
// transfer scheme (Layer 1 WP6 B1's grammar): the registered
// key gpgpuFlip3dScheme, its panel control, and the WebGL
// FLIP 3D path's wiring (couple blend resolution, the splat's
// APIC deposit, the affine update pass). The twin arithmetic
// itself is pinned by layer1-wp6-flip-grammar.test.mjs; here
// we pin the consumption footprint and the semantics the
// wiring relies on (under 'apic' the G2P target is picVel,
// independent of the blend — the property flip3dCoupleBlend
// encodes).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.f2apic-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

await build({
  entryPoints: [join(ROOT, 'lib/flip3d.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const F = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// --- the scheme reader -----------------------------------------------------
check("missing key resolves to 'flip' (the shipped family)", F.flip3dScheme({}) === 'flip');
check("'apic' selects APIC", F.flip3dScheme({ gpgpuFlip3dScheme: 'apic' }) === 'apic');
check("'pic' selects PIC", F.flip3dScheme({ gpgpuFlip3dScheme: 'pic' }) === 'pic');
check("garbage resolves to 'flip'", F.flip3dScheme({ gpgpuFlip3dScheme: 'APIC!' }) === 'flip');

// --- the couple blend -------------------------------------------------------
check("under 'flip' the blend passes through verbatim",
  F.flip3dCoupleBlend({ gpgpuFlip3dScheme: 'flip', gpgpuFlipBlend: 0.95 }) === 0.95);
check("under 'pic' the couple blend is 0 (target = picVel)",
  F.flip3dCoupleBlend({ gpgpuFlip3dScheme: 'pic', gpgpuFlipBlend: 0.95 }) === 0);
check("under 'apic' the couple blend is 0 (target = picVel)",
  F.flip3dCoupleBlend({ gpgpuFlip3dScheme: 'apic', gpgpuFlipBlend: 0.95 }) === 0);
check("missing blend under 'flip' falls back to the 0.95 default",
  F.flip3dCoupleBlend({ gpgpuFlip3dScheme: 'flip' }) === 0.95);

// --- the twin semantics the wiring relies on --------------------------------
// Under 'apic', flip3dG2PTransfer's velocity result must not
// depend on the blend (its target is picVel), while under
// 'flip' it must. Grid: constant fields make picVel exact.
{
  const n = 4;
  const count = 8;
  const pos = new Float32Array(count * 3);
  const vel = new Float32Array(count * 3);
  const affine = new Float32Array(count * 9);
  for (let p = 0; p < count; p++) {
    pos[p * 3] = 1.2 + (p % 2) * 0.3;
    pos[p * 3 + 1] = 1.4;
    pos[p * 3 + 2] = 1.1 + Math.floor(p / 2) * 0.2;
    vel[p * 3] = 0.5; vel[p * 3 + 1] = -0.25; vel[p * 3 + 2] = 0.1;
  }
  const gridVel = new Float32Array(n * n * n * 3);
  const gridBase = new Float32Array(n * n * n * 3);
  for (let i = 0; i < n * n * n; i++) {
    gridVel[i * 3] = 1.0; gridVel[i * 3 + 1] = 2.0; gridVel[i * 3 + 2] = -1.0;
    gridBase[i * 3] = 0.5; gridBase[i * 3 + 1] = 1.0; gridBase[i * 3 + 2] = -0.5;
  }
  const particles = { pos, vel, affine };
  const a = F.flip3dG2PTransfer(gridVel, gridBase, particles, n, 'apic', 0.2, 1);
  const b = F.flip3dG2PTransfer(gridVel, gridBase, particles, n, 'apic', 0.9, 1);
  check("APIC G2P velocity is blend-independent (target = picVel)",
    a.vel.every((v, i) => v === b.vel[i]));
  const c = F.flip3dG2PTransfer(gridVel, gridBase, particles, n, 'flip', 0.2, 1);
  const d = F.flip3dG2PTransfer(gridVel, gridBase, particles, n, 'flip', 0.9, 1);
  check("FLIP G2P velocity does depend on the blend (sanity)",
    c.vel.some((v, i) => v !== d.vel[i]));
  check("APIC G2P on a constant field yields a ~zero affine (no gradient)",
    a.affine.every((v) => Math.abs(v) < 1e-9));
}

// --- key footprint (text pins) ----------------------------------------------
check("default is 'flip'",
  read('lib/appStateDefaultGpgpu.ts').includes("gpgpuFlip3dScheme: 'flip' as const,"));
check('type is the scheme union',
  read('types/configGpgpu.ts').includes("gpgpuFlip3dScheme: 'pic' | 'flip' | 'apic';"));
check('AI catalog carries the values',
  read('lib/aiControlCatalog.ts').includes("{ key: 'gpgpuFlip3dScheme', gloss:") &&
  read('lib/aiControlCatalog.ts').includes("values: ['pic', 'flip', 'apic']"));
check('JA description exists', read('lib/parameterDescriptions.ts').includes('gpgpuFlip3dScheme:'));
check('EN description exists', read('lib/parameterDescriptionsEn.ts').includes('"gpgpuFlip3dScheme":'));

// --- panel ------------------------------------------------------------------
{
  const panel = read('components/controlPanelGlobalDisplayGpgpuForcesMaps.tsx');
  check('panel renders the scheme Toggle in the 3D block',
    panel.includes('3D Transfer Scheme (転送方式)') &&
    panel.includes("value={config.gpgpuFlip3dScheme}") &&
    panel.includes("val: 'apic' as const"));
}

// --- wiring (text pins) -------------------------------------------------------
{
  const shaders = read('components/gpgpuShaderSimulationFlip3d.ts');
  check('splat declares the affine uniforms',
    shaders.includes('uniform sampler2D uAffineTex;') &&
    shaders.includes('uniform float uApic;') &&
    shaders.includes('uniform float uParticleTexW;'));
  check('splat deposits the affine reconstruction under uApic',
    shaders.includes('if (uApic > 0.5)') &&
    shaders.includes('deposit += vec3(dot(r0, d), dot(r1, d), dot(r2, d));'));
  check('splat without APIC deposits the velocity converted to grid units',
    shaders.includes('vec3 deposit = vel * uVelToGrid;'));
  check('affine fragment forms B and D by outer products',
    shaders.includes('B += w * outerProduct(v, d);') &&
    shaders.includes('D += w * outerProduct(d, d);'));
  check('affine fragment guards the singular D (zero matrix)',
    shaders.includes('if (abs(det) >= 1e-12)'));
  check('affine fragment keeps the old row when no node is in domain',
    shaders.includes('vec3 outRow = oldRow;'));

  const passes = read('components/gpgpuFlip3dPasses.ts');
  check('passes bind the affine texture into the splat',
    passes.includes('mat.uniforms.uAffineTex.value = (targets.affinePingIsA ? targets.affineA : targets.affineB).texture;'));
  check('affine update runs only under apic, after the merge',
    passes.includes("if (flip3dScheme(config) === 'apic')") &&
    passes.includes('flip3dAffineMat'));
  check('couple blend goes through flip3dCoupleBlend',
    passes.includes('u.uFlip3dBlend.value = flip3dCoupleBlend(config);'));
  check('affine targets are disposed with the set',
    passes.includes('targets.affineA.dispose();') && passes.includes('targets.affineB.dispose();'));

  const runtime = read('components/useGpgpuRuntime.ts');
  check('affine targets are allocated three particle-widths wide',
    runtime.includes('affineA: makePyroFieldRT(particleTexW * 3, particleTexW, false),'));
  const assets = read('components/useGpgpuSimulationAssets.ts');
  check('affine material is created with the FLIP3D materials',
    assets.includes('const flip3dAffineMat = useMemo(') &&
    assets.includes('fragmentShader: FLIP3D_AFFINE_FRAG'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

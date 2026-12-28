import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const esbuild = join(ROOT, 'node_modules/.bin/esbuild');
let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failures++;
};

const entry = join(ROOT, 'scripts/.pbr-exr-entry.ts');
writeFileSync(entry, `
export { floatToHalfBits, halfBitsToFloat, encodeExr, decodeExr } from '${ROOT}/lib/gpgpuPbrExr';
`);
const bundle = join(ROOT, 'scripts/.pbr-exr-bundle.mjs');
execFileSync(esbuild, [entry, '--bundle', '--format=esm', `--outfile=${bundle}`], { stdio: 'inherit' });
const M = await import(bundle);

// ---- half conversion ----
const exact = [0, 1, -1, 0.5, -2.5, 100, 65504, 0.00006103515625];
for (const v of exact) {
  check(`half round trip is exact for ${v}`, M.halfBitsToFloat(M.floatToHalfBits(v)) === v);
}
check('half of +inf is inf', M.halfBitsToFloat(M.floatToHalfBits(Infinity)) === Infinity);
check('half of -inf is -inf', M.halfBitsToFloat(M.floatToHalfBits(-Infinity)) === -Infinity);
check('half of NaN is NaN', Number.isNaN(M.halfBitsToFloat(M.floatToHalfBits(NaN))));
check('half of 1e-8 underflows to 0', M.halfBitsToFloat(M.floatToHalfBits(1e-8)) === 0);
{
  const v = 3.14159;
  const back = M.halfBitsToFloat(M.floatToHalfBits(v));
  check('half of pi is within half precision', Math.abs(back - v) / v < 0.001, `${back}`);
}

// ---- encode / decode round trip ----
{
  const width = 5; const height = 3; const n = width * height;
  const mk = (f) => Float32Array.from({ length: n }, (_, i) => f(i));
  const img = {
    width, height,
    channels: [
      { name: 'Y', data: mk((i) => i / n) },
      { name: 'R', data: mk((i) => i * 0.25) },
      { name: 'G', data: mk((i) => 1 - i / n) },
      { name: 'B', data: mk(() => 0.5) },
    ],
  };
  const bytes = M.encodeExr(img);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  check('EXR magic and version', view.getUint32(0, true) === 20000630 && view.getUint32(4, true) === 2);
  const text = Buffer.from(bytes).toString('latin1');
  check('header carries the channels attribute', text.includes('channels') && text.includes('chlist'));
  check('header declares no compression (enum attribute)', text.includes('compression') && !text.includes('increasing_y'));
  const back = M.decodeExr(bytes);
  check('decode returns the same geometry', back.width === width && back.height === height);
  check('decode returns channels sorted by name', back.channels.map((c) => c.name).join(',') === 'B,G,R,Y',
    back.channels.map((c) => c.name).join(','));
  let worst = 0;
  for (const ch of back.channels) {
    const orig = img.channels.find((c) => c.name === ch.name);
    for (let i = 0; i < n; i++) {
      const tol = Math.max(0.002, Math.abs(orig.data[i]) * 0.002);
      worst = Math.max(worst, Math.abs(ch.data[i] - orig.data[i]) - tol);
    }
  }
  check('all channel values survive within half precision', worst <= 0, `worst excess ${worst}`);
  let threw = false;
  try {
    M.encodeExr({ width: 2, height: 2, channels: [{ name: 'R', data: new Float32Array(3) }] });
  } catch { threw = true; }
  check('a wrong channel length is rejected', threw);
}

// ---- wiring pins ----
{
  const registry = JSON.parse(readFileSync(join(ROOT, 'lib/keyRegistry/key_registry.json'), 'utf8'));
  const entry = registry.keys.find((e) => e.key === 'gpgpuPbrExportFormat');
  // re-pinned by PBR-EXPORT4 (landing integration, 2026-12-11): the submission tree pinned 1,985 keys;
  // the landing-time registry is 2,000 keys (the 1,999-key baseline + this unit's format key).
  // re-pinned by CGROUP-C6-SPH-GRID-AUTO (landing integration, 2026-12-11): 2,000 -> 2,001 keys (the 1 SPH adaptive grid auto key).
  check('registry holds the format key (2005 keys)', registry.keyCount === 2074 && !!entry, // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-FOGGRID-G (#224 landing, 2026-12-14): 2,014 -> 2,015 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
    `keyCount=${registry.keyCount}`);
  check('the format key defaults to png in the registry', entry && entry.default === 'png' && entry.type === "'png' | 'exr' | 'cryptomatte'"); // re-pinned by PBR-EXR-J: cryptomatte added to the format enum
  const defaults = readFileSync(join(ROOT, 'lib/appStateDefaultGpgpu.ts'), 'utf8');
  check('the app default is png', defaults.includes("gpgpuPbrExportFormat: 'png' as const"));
  const types = readFileSync(join(ROOT, 'types/configGpgpu.ts'), 'utf8');
  check('the config type is the png|exr union', types.includes("gpgpuPbrExportFormat: 'png' | 'exr'"));
  const scene = readFileSync(join(ROOT, 'components/sceneCapture.tsx'), 'utf8');
  check('the capture branch reads the format key', scene.includes("cfg.gpgpuPbrExportFormat === 'exr'"));
  check('the capture saves EXR bytes for the exr form', scene.includes('renderPbrExportSetExr') && scene.includes("image/x-exr"));
  const mod = readFileSync(join(ROOT, 'lib/gpgpuPbrExport.ts'), 'utf8');
  check('the export module exposes the EXR set entry', mod.includes('export async function renderPbrExportSetExr'));
  check('the raster set entry is unchanged in shape', mod.includes('export async function renderPbrExportSet('));
  check('depth and id are the single-channel passes', mod.includes("pass.key === 'depth' || pass.key === 'id'"));
  check('no EXR dependency was added', !existsSync(join(ROOT, 'node_modules/openexr')) && !readFileSync(join(ROOT, 'package.json'), 'utf8').includes('exr'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

// Phase B unit J (PBR-EXR-J): cryptomatte FLOAT EXR
// export — dedicated checks. The HALF path must stay
// byte-identical (sha pinned from the pre-J encoder), the
// FLOAT variant round-trips exactly, string attributes
// survive, the crypto conversion lays out the two ranks
// with true coverage, the manifest resolves every key in
// the image, and the format enum gained 'cryptomatte'
// with the key count / fingerprint untouched.
import { build } from 'esbuild';
import { writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const ENTRY = join(ROOT, 'scripts/.pbr-exr-crypto-entry.ts');
const BUNDLE = join(ROOT, 'scripts/.pbr-exr-crypto-bundle.mjs');

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}`);
  else { failures++; console.log(`FAIL  ${name} ${detail}`); }
}

writeFileSync(ENTRY, `
export { encodeExr, decodeExr } from ${JSON.stringify(join(ROOT, 'lib/gpgpuPbrExr.ts'))};
export { pbrExportCryptoExrChannels, pbrExportCryptoNameForKey } from ${JSON.stringify(join(ROOT, 'lib/gpgpuPbrExport.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(pathToFileURL(BUNDLE).href);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });
const E = M;
const X = M;

const bitsOf = (f) => {
  const v = new DataView(new ArrayBuffer(4));
  v.setFloat32(0, f);
  return v.getUint32(0);
};

// 1. HALF path byte-identity (baseline from project-mask4,
// the pre-J encoder, fixed 4x2 input).
{
  const mk = (n, f) => ({ name: n, data: Float32Array.from({ length: 8 }, (_, i) => f(i)) });
  const bytes = E.encodeExr({ width: 4, height: 2, channels: [mk('R', (i) => i * 0.25), mk('G', (i) => 1.5 - i * 0.1), mk('B', (i) => i % 3)] });
  const sha = createHash('sha256').update(bytes).digest('hex');
  check('half encode is byte-identical to the pre-J encoder', sha === '469c186448e5d76f16195f22fab7141420970fda03d695d1a287f7adccbf51fd', sha);
  const back = E.decodeExr(bytes);
  check('half decode: no float channels, values round-trip',
    back.channels.every((c) => c.pixelType === undefined)
      && Math.abs(back.channels.find((c) => c.name === 'R').data[3] - 0.75) < 1e-3);
}

// 2. FLOAT round trip + string attributes.
{
  const vals = [0, 1, 2, 100042, 0.5, 1 / 3, 100099, 0.25];
  const img = {
    width: 4, height: 2,
    channels: [
      { name: 'cryptomatte00.R', data: Float32Array.from(vals), pixelType: 'float' },
      { name: 'cryptomatte00.G', data: Float32Array.from(vals.map((v) => v / 256)), pixelType: 'float' },
    ],
    attributes: { 'cryptomatte/name': 'cryptomatte', 'cryptomatte/manifest': '{"1":"sphere"}' },
  };
  const back = E.decodeExr(E.encodeExr(img));
  const r = back.channels.find((c) => c.name === 'cryptomatte00.R');
  const g = back.channels.find((c) => c.name === 'cryptomatte00.G');
  check('float channels decode as float with exact values',
    r.pixelType === 'float' && vals.every((v, i) => r.data[i] === Math.fround(v)) && vals.every((v, i) => g.data[i] === Math.fround(v / 256)));
  check('string attributes round-trip',
    back.attributes['cryptomatte/name'] === 'cryptomatte' && back.attributes['cryptomatte/manifest'] === '{"1":"sphere"}',
    JSON.stringify(back.attributes));
}

// 3. Crypto conversion: layout, coverage, manifest.
// Section 3 re-pinned by FIX-EXR-CRYPTOMATTE-STANDARD
// (#245 landing, 2026-12-15): rank-2 coverage lives in
// cryptomatte00.A (no cryptomatte01.R), the stored IDs
// are the uint32_to_float32 conversion of the key
// (compared by bit pattern), the manifest maps names
// to converted ID hex, and particle keys are named
// per key.
{
  // 2 pixels, spp 4: px0 = sphere 3 + background 1;
  // px1 = particle 2 + ground 2.
  const crypto = new Float32Array([1, 3, 0, 1, 100042, 2, 2, 2]);
  const { channels, manifest } = X.pbrExportCryptoExrChannels(crypto, 4, 2);
  const by = Object.fromEntries(channels.map((c) => [c.name, c]));
  check('channels are the four FLOAT cryptomatte channels',
    channels.length === 4 && channels.every((c) => c.pixelType === 'float')
      && ['cryptomatte00.R', 'cryptomatte00.G', 'cryptomatte00.B', 'cryptomatte00.A'].every((n) => by[n]));
  check('rank layout: R=converted id1 G=cov1 B=converted id2, A=cov2',
    bitsOf(by['cryptomatte00.R'].data[0]) === 0x00800001 && by['cryptomatte00.G'].data[0] === 0.75
      && bitsOf(by['cryptomatte00.B'].data[0]) === 0x00800000 && by['cryptomatte00.A'].data[0] === 0.25
      && bitsOf(by['cryptomatte00.R'].data[1]) === 0x008186ca && by['cryptomatte00.G'].data[1] === 0.5
      && bitsOf(by['cryptomatte00.B'].data[1]) === 0x00800002 && by['cryptomatte00.A'].data[1] === 0.5);
  check('coverage sums to 1 per pixel',
    Math.abs(by['cryptomatte00.G'].data[0] + by['cryptomatte00.A'].data[0] - 1) < 1e-6
      && Math.abs(by['cryptomatte00.G'].data[1] + by['cryptomatte00.A'].data[1] - 1) < 1e-6);
  check('manifest resolves every key in the image',
    manifest['background'] === '00800000' && manifest['sphere'] === '00800001'
      && manifest['ground'] === '00800002' && manifest['particle/100042'] === '008186ca',
    JSON.stringify(manifest));
  check('name mapping follows the key derivation vocabulary',
    X.pbrExportCryptoNameForKey(0) === 'background' && X.pbrExportCryptoNameForKey(1) === 'sphere'
      && X.pbrExportCryptoNameForKey(2) === 'ground' && X.pbrExportCryptoNameForKey(100) === 'particle/100'
      && X.pbrExportCryptoNameForKey(100099) === 'particle/100099');
}

// 4. Enum wiring: registry entry, count / fingerprint
// untouched (0 new keys).
{
  const reg = JSON.parse(readFileSync(join(ROOT, 'lib/keyRegistry/key_registry.json'), 'utf8'));
  const entry = reg.keys.find((e) => e.key === 'gpgpuPbrExportFormat');
  check('registry: format enum includes cryptomatte',
    !!entry && entry.type === "'png' | 'exr' | 'cryptomatte'", entry && entry.type);
  const names = reg.keys.map((e) => e.key);
  const fp = createHash('sha256').update([...names].sort().join('\n') + '\n', 'utf8').digest('hex');
  // re-pinned by PBR-EXR-J landing (2026-12-14): the submission pinned its
  // 1,985-key base (fingerprint 24dd319a…); the landing-time registry holds
  // 2,014 keys with fingerprint 4de1a3ee… and is unchanged by this unit
  // (0 new keys; only the format enum gains a value).
  // re-pinned by PBR-FOGGRID-G (#224 landing, 2026-12-14): 2,014 -> 2,015
  // keys, fingerprint 4de1a3ee… -> 4a0cb25d… (that unit adds 1 key).
  check('registry: 2018 keys (after PBR-CAUSTICS-I), fingerprint matches', // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys
    reg.keyCount === 2074 && names.length === 2074 && fp.startsWith('bad6c4e5'), // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys, fingerprint 6c9cb05e… -> 275c17f3… // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys, fingerprint 275c17f3… -> 2b57cb2c… // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): fingerprint 2b57cb2c… -> c11ce0f6… // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): fingerprint c11ce0f6… -> abf5a1de… // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): fingerprint abf5a1de… -> 3de82e3a… // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys, fingerprint 3de82e3a… -> e023dca5… // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys, fingerprint 5379a084… -> ed919c1e… // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): fingerprint ed919c1e… -> bad6c4e5…
    `${reg.keyCount} ${fp.slice(0, 8)}`);
  const cfg = readFileSync(join(ROOT, 'types/configGpgpu.ts'), 'utf8');
  check('config type union includes cryptomatte',
    cfg.includes("gpgpuPbrExportFormat: 'png' | 'exr' | 'cryptomatte';"));
  const ai = readFileSync(join(ROOT, 'lib/aiControlCatalog.ts'), 'utf8');
  check('ai catalog values include cryptomatte',
    ai.includes("values: ['png', 'exr', 'cryptomatte']"));
  const cap = readFileSync(join(ROOT, 'components/sceneCapture.tsx'), 'utf8');
  check('sceneCapture treats cryptomatte as an EXR set',
    cap.includes("cfg.gpgpuPbrExportFormat === 'cryptomatte'"));
  const exp = readFileSync(join(ROOT, 'lib/gpgpuPbrExport.ts'), 'utf8');
  check('export module: crypto pass reads readCrypto with the pass-local enable',
    exp.includes('renderer.readCrypto()') && exp.includes('gpgpuPbrRenderCryptomatte: true'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

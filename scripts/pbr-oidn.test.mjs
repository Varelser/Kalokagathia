// Phase B unit H (OIDN landing): dedicated checks.
// Run from the tree root: node scripts/pbr-oidn.test.mjs
// Revision (2026-12-14): the registry pins are re-recorded
// for the current baseline (2,020 keys), and a limits section
// pins the revision — the main kernel's 10 storage bindings,
// the pure byte/limit pre-flight, and the required-limits
// request (byte limits raised to the adapter maximum).
import { readFileSync, statSync, existsSync } from 'node:fs';

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) { console.log(`PASS ${name}`); }
  else { failures += 1; console.log(`FAIL ${name} ${detail}`); }
}

import { build } from 'esbuild';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pbr-oidn-'));
const entry = path.join(tmp, 'entry.ts');
fs.writeFileSync(entry, `
export { PBR_OIDN_LAYERS, PBR_OIDN_WEIGHTS_FLOATS, PBR_OIDN_WEIGHTS_BYTES, PBR_OIDN_WGSL, planPbrOidnPasses } from ${JSON.stringify(path.resolve('lib/gpgpuPbrOidn.ts'))};
`);
const outFile = path.join(tmp, 'bundle.mjs');
await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: outFile, logLevel: 'silent' });
const M = await import(outFile);

// ---- layer table integrity ------------------------------------
check('16 layers', M.PBR_OIDN_LAYERS.length === 16);
const names = M.PBR_OIDN_LAYERS.map((l) => l.name).join(',');
check('layer order is the rt_hdr_alb_nrm order', names === 'enc_conv0,enc_conv1,enc_conv2,enc_conv3,enc_conv4,enc_conv5a,enc_conv5b,dec_conv4a,dec_conv4b,dec_conv3a,dec_conv3b,dec_conv2a,dec_conv2b,dec_conv1a,dec_conv1b,dec_conv0', names);
let total = 0; let offsetsOk = true;
for (const L of M.PBR_OIDN_LAYERS) {
  if (L.bOff !== L.wOff + L.out * L.in * 9) offsetsOk = false;
  total += L.out * L.in * 9 + L.out;
}
check('bias offset follows the weights in every layer', offsetsOk);
check('parameter total is 919,811', total === 919811 && M.PBR_OIDN_WEIGHTS_FLOATS === 919811);
const last = M.PBR_OIDN_LAYERS[M.PBR_OIDN_LAYERS.length - 1];
check('last layer ends exactly at the parameter total', last.bOff + last.out === 919811);
check('weights byte size', M.PBR_OIDN_WEIGHTS_BYTES === 3679244);

// ---- pass plan -------------------------------------------------
check('plan rejects non-multiple-of-16 sizes', M.planPbrOidnPasses(100, 100) === null && M.planPbrOidnPasses(320, 190) === null);
const plan = M.planPbrOidnPasses(320, 192);
check('plan exists for 320x192', !!plan);
const entries = plan.passes.map((p) => p.entry);
check('plan pass count (prep+input+16 conv+4 upcat+output+post = 24)', plan.passes.length === 24, String(plan.passes.length));
check('plan starts with kPrep/kInput and ends with kOutput/kPost',
  entries[0] === 'kPrep' && entries[1] === 'kInput' && entries[entries.length - 2] === 'kOutput' && entries[entries.length - 1] === 'kPost');
check('every conv pass binds the weights at binding 4',
  plan.passes.filter((p) => p.entry === 'kConv').every((p) => p.inputs[4] === 'weights'));
check('kPost writes the denoiseOut external buffer',
  plan.passes[plan.passes.length - 1].inputs[5] === 'denoiseOut');

// ---- WGSL fidelity (wave-2 port carried verbatim) --------------
const wgsl = M.PBR_OIDN_WGSL;
check('PU forward constants are the wave-2 values', wgsl.includes('1.57945760e-06') && wgsl.includes('1412.83765'));
check('all kernels present', ['kPrep', 'kInput', 'kConv', 'kUpCat', 'kOutput', 'kPost'].every((k) => wgsl.includes(`fn ${k}(`)));
check('convAt body is the wave-2 form', wgsl.includes('acc += srcA[cbase + u32(yy) * u.w + u32(xx)] * wts[wbase + u32(ky * 3 + kx)];'));

// ---- key wiring -------------------------------------------------
const registry = JSON.parse(readFileSync('lib/keyRegistry/key_registry.json', 'utf8'));
check('registry total is 2,020 in this tree', registry.keyCount === 2074, String(registry.keyCount)); // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
const rec = registry.keys.find((k) => k.key === 'gpgpuPbrRenderDenoiseModel');
check('denoise model key registered', !!rec);
check('registry default is svgf', rec && rec.default === 'svgf');
check('registry type union matches', rec && rec.type === "'svgf' | 'oidn'", rec && rec.type);
const defaults = readFileSync('lib/appStateDefaultGpgpu.ts', 'utf8');
check('defaults file pins the svg f default'.replace('svg f', 'svgf'), defaults.includes("gpgpuPbrRenderDenoiseModel: 'svgf' as const,"));
const types = readFileSync('types/configGpgpu.ts', 'utf8');
check('types declare the enum', types.includes("gpgpuPbrRenderDenoiseModel: 'svgf' | 'oidn';"));
const catalog = readFileSync('lib/aiControlCatalog.ts', 'utf8');
check('AI catalog enum values match the registry union', catalog.includes("{ key: 'gpgpuPbrRenderDenoiseModel'") && catalog.includes("values: ['svgf', 'oidn']"));
const finger = JSON.parse(readFileSync('scripts/validate-keys.fingerprint.json', 'utf8'));
check('fingerprint record matches the registry', finger.keyCount === 2074 && finger.fingerprint === registry.legacyFingerprint.value && finger.fingerprint.startsWith('bad6c4e5'), String(finger.fingerprint)); // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): fingerprint c11ce0f6… -> abf5a1de… // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): fingerprint abf5a1de… -> 3de82e3a… // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys, fingerprint 3de82e3a… -> e023dca5… // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys, fingerprint 5379a084… -> ed919c1e… // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): fingerprint ed919c1e… -> bad6c4e5…

// ---- renderer wiring --------------------------------------------
const renderer = readFileSync('lib/gpgpuPbrRender.ts', 'utf8');
check('renderer exposes runDenoiseOidn', renderer.includes('runDenoiseOidn(weights: ArrayBuffer): boolean'));
check('albedo guide gate rides float 138', renderer.includes("f[138] = scene.extensions?.denoiseModel === 'oidn' ? 1 : 0;"));
check('albedo guide rides the stride-8 guide record', renderer.includes('guideAcc[idx * 8u + 4u] += aAcc.x;'));
check('no 11th storage buffer (device limit is 10)', !renderer.includes('guide2Acc'));
check('SVGF guide reads use stride 8', renderer.includes('denGuide[idx * 8u]'));
check('first-hit albedo recorded', renderer.includes('out.galb = albT;'));
check('extensions default is svgf', renderer.includes("denoiseModel: 'svgf',"));
const gl = readFileSync('lib/gpgpuPbrRenderGl.ts', 'utf8');
check('GL renderer stub returns false', gl.includes('runDenoiseOidn(_weights: ArrayBuffer) { return false; }'));

// ---- weights asset -----------------------------------------------
check('weights asset exists in public/', existsSync('public/pbr-oidn-weights.bin'));
check('weights asset has the exact byte size', existsSync('public/pbr-oidn-weights.bin') && statSync('public/pbr-oidn-weights.bin').size === 3679244);
check('license notice ships alongside', existsSync('public/pbr-oidn-NOTICE.txt'));

// ---- revision (2026-12-14): device limits -----------------------
// The revision exports load through a second bundle; on the
// submitted form the build fails (the exports do not exist)
// and every check in this section fails with that detail.
const entry2 = path.join(tmp, 'entry2.ts');
fs.writeFileSync(entry2, `
export { pbrOidnRunBufferBytes, pbrOidnLimitBreach } from ${JSON.stringify(path.resolve('lib/gpgpuPbrOidn.ts'))};
export { PBR_RENDER_COMPUTE_WGSL, pbrRenderRequiredLimits, PBR_RENDER_DEFAULT_DEVICE_LIMITS } from ${JSON.stringify(path.resolve('lib/gpgpuPbrRender.ts'))};
`);
const outFile2 = path.join(tmp, 'bundle2.mjs');
let R = null;
let bundle2Error = '';
try {
  await build({ entryPoints: [entry2], bundle: true, format: 'esm', platform: 'node', outfile: outFile2, logLevel: 'silent' });
  R = await import(outFile2);
} catch (e) {
  bundle2Error = String(e).split('\n')[0];
}
const hasRev = R !== null && typeof R.pbrOidnRunBufferBytes === 'function'
  && typeof R.pbrOidnLimitBreach === 'function'
  && R.PBR_RENDER_DEFAULT_DEVICE_LIMITS !== undefined;
{
  const noRev = 'revision exports unavailable';
  // (1) the main kernel binds exactly the device's 10 storage
  // buffers (bindings 1..10; binding 0 is the uniform) — the
  // reason the albedo guide had to ride the guide record.
  const storageDecls = R === null ? [] : [...R.PBR_RENDER_COMPUTE_WGSL.matchAll(/@binding\((\d+)\)\s*var<storage/g)]
    .map((m) => Number(m[1])).sort((a, b) => a - b);
  check('main kernel storage bindings are exactly 1..10 (10 buffers)',
    R !== null && storageDecls.length === 10 && storageDecls.every((v, i) => v === i + 1),
    R === null ? `${noRev}: ${bundle2Error}` : JSON.stringify(storageDecls));
  // (2) the pure byte/limit pre-flight.
  const plan720 = hasRev ? M.planPbrOidnPasses(1280, 720) : null;
  const sizes720 = plan720 === null ? {} : Object.fromEntries(
    R.pbrOidnRunBufferBytes(plan720, 1280, 720).map((b) => [b.name, b.bytes]));
  check('guide buffer is 32 B/px (stride 8) at 1280x720',
    plan720 !== null && sizes720.guide === 1280 * 720 * 32,
    plan720 === null ? noRev : String(sizes720.guide));
  check('largest tensor (d1a_cat) is 292 B/px',
    plan720 !== null && sizes720.d1a_cat === 292 * 1280 * 720,
    plan720 === null ? noRev : String(sizes720.d1a_cat));
  const breach720 = plan720 === null ? null
    : R.pbrOidnLimitBreach(R.pbrOidnRunBufferBytes(plan720, 1280, 720), R.PBR_RENDER_DEFAULT_DEVICE_LIMITS);
  check('spec-default limits reject 1280x720 at d1a_cat (maxBufferSize)',
    breach720 !== null && breach720.name === 'd1a_cat' && breach720.limitName === 'maxBufferSize',
    plan720 === null ? noRev : JSON.stringify(breach720));
  const planSmall = hasRev ? M.planPbrOidnPasses(320, 192) : null;
  check('spec-default limits accept 320x192',
    planSmall !== null
    && R.pbrOidnLimitBreach(R.pbrOidnRunBufferBytes(planSmall, 320, 192), R.PBR_RENDER_DEFAULT_DEVICE_LIMITS) === null,
    planSmall === null ? noRev : 'breach reported');
  check('adapter-max limits accept 1280x720',
    plan720 !== null
    && R.pbrOidnLimitBreach(R.pbrOidnRunBufferBytes(plan720, 1280, 720),
      { maxStorageBufferBindingSize: 1073741824, maxBufferSize: 1073741824 }) === null,
    plan720 === null ? noRev : 'breach reported');
  const plan4k = hasRev ? M.planPbrOidnPasses(3840, 2160) : null;
  const sizes4k = plan4k === null ? {} : Object.fromEntries(
    R.pbrOidnRunBufferBytes(plan4k, 3840, 2160).map((b) => [b.name, b.bytes]));
  check('guide buffer alone exceeds the spec-default binding limit at 3840x2160',
    plan4k !== null && sizes4k.guide === 265420800
    && sizes4k.guide > R.PBR_RENDER_DEFAULT_DEVICE_LIMITS.maxStorageBufferBindingSize,
    plan4k === null ? noRev : String(sizes4k.guide));
  // (3) the required-limits request.
  const rl = R === null ? null : R.pbrRenderRequiredLimits(16,
    { maxStorageBufferBindingSize: 536870912, maxBufferSize: 1073741824 });
  check('requiredLimits raises both byte limits to the adapter maximum',
    rl !== null && rl.maxStorageBuffersPerShaderStage === 10
    && rl.maxStorageBufferBindingSize === 536870912 && rl.maxBufferSize === 1073741824,
    rl === null ? noRev : JSON.stringify(rl));
  check('requiredLimits without adapter byte limits keeps the count only',
    R !== null && R.pbrRenderRequiredLimits(16).maxStorageBufferBindingSize === undefined
    && R.pbrRenderRequiredLimits(16).maxBufferSize === undefined,
    R === null ? noRev : 'byte limits present');
  check('device request asks for both byte limits',
    renderer.includes('maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize')
    && renderer.includes('maxBufferSize: limits.maxBufferSize'));
  check('runDenoiseOidn pre-flights the plan against the device limits',
    renderer.includes('pbrOidnLimitBreach(') && renderer.includes('if (breach) return false;'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

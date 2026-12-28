/**
 * Next-plan (1) stage 1 — fast-path wiring and receptacles.
 * Pins: the two opt-in keys and their defaults; the mode
 * resolution matrix (option x device feature, with 'fallback'
 * reported rather than silent); the prelude builder (empty when
 * off = byte-identical shader sources; enables + alias + helper
 * forms when on); the device request (features requested only
 * when the adapter reports them, descriptor unchanged otherwise);
 * and the precision discipline the prelude must never break
 * (strict usages resolve f32 through the registry).
 */
import { build } from 'esbuild';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const ENTRY = join(ROOT, 'scripts/.pbr-fastpath-entry.ts');
const BUNDLE = join(ROOT, 'scripts/.pbr-fastpath-bundle.mjs');

let failures = 0;
function check(name, cond, detail = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
}

writeFileSync(ENTRY, `
export {
  buildPbrFastPathPrelude, resolvePbrFastPathModes,
  pbrFastPathOptionsFromConfig,
} from ${JSON.stringify(join(ROOT, 'lib/gpgpuFastPath.ts'))};
export {
  PBR_RENDER_COMPUTE_WGSL, PBR_RENDER_PHOTON_WGSL,
  requestPbrRenderDevice,
} from ${JSON.stringify(join(ROOT, 'lib/gpgpuPbrRender.ts'))};
export { createCapabilityRegistry } from ${JSON.stringify(join(ROOT, 'lib/capabilityRegistry.ts'))};
export { KEY_REGISTRY } from ${JSON.stringify(join(ROOT, 'lib/keyRegistry/index.ts'))};
export { AI_PARAM_SPECS } from ${JSON.stringify(join(ROOT, 'lib/aiControlCatalog.ts'))};
import { APP_STATE_DEFAULT_GPGPU } from ${JSON.stringify(join(ROOT, 'lib/appStateDefaultGpgpu.ts'))};
export const defaults = APP_STATE_DEFAULT_GPGPU;
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
try { rmSync(ENTRY); rmSync(BUNDLE); } catch {}

// --- keys ---
const keys = new Set(M.KEY_REGISTRY.map((e) => e.key));
check('registry carries gpgpuSubgroupsFastPath', keys.has('gpgpuSubgroupsFastPath'));
check('registry carries gpgpuF16Storage', keys.has('gpgpuF16Storage'));
// PIN RE-RECORDED at landing by PBR-NEXT1-STAGE1 integration (2026-12-09): the submitted
// form pinned the 1,978-key set of its own base; the landed tree's combined set is 1,984 keys
// (recorded in PBR_NEXT1_STAGE1_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by GS14-10M-RA (landing integration, 2026-12-09): the combined set is
// now 1,985 keys (recorded in GS14_10M_RA_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by BATCH3-U1-BLENDER-DYNAMIC-PAINT (landing integration, 2026-12-10): the combined set is
// now 1,993 keys (recorded in BLENDER_DYNAMIC_PAINT_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by BATCH3-U6-NEURAL-MATERIAL (landing integration, 2026-12-10): the combined set is
// now 1,995 keys (recorded in NEURAL_MATERIAL_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by E04-S1B (landing integration, 2026-12-11): the combined set is
// now 1,998 keys (recorded in E04_S1B_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by CGROUP-C7-SLEEPSPEED-KEY (landing integration, 2026-12-11): the combined set is
// now 1,999 keys (recorded in CGROUP_C7_SLEEPSPEED_KEY_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by PBR-EXPORT4 (landing integration, 2026-12-11): the combined set is
// now 2,000 keys (recorded in PBR_EXPORT4_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by CGROUP-C6-SPH-GRID-AUTO (landing integration, 2026-12-11): the combined set is
// now 2,001 keys (recorded in CGROUP_C6_SPH_GRID_AUTO_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by CAND43-SPEC-CORE (landing integration, 2026-12-13): the combined set is
// now 2,002 keys (recorded in CAND43_SPEC_CORE_INTEGRATION_RECORD.md).
check('registry total is 2005 keys', M.KEY_REGISTRY.length === 2074, `got ${M.KEY_REGISTRY.length}`); // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-FOGGRID-G: 2,014 -> 2,015 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
for (const k of ['gpgpuSubgroupsFastPath', 'gpgpuF16Storage']) {
  const e = M.KEY_REGISTRY.find((x) => x.key === k);
  check(`${k} is a boolean key defaulting to false`, e?.type === 'boolean' && e?.default === false);
  check(`${k} default in app state is false`, M.defaults[k] === false);
  const spec = M.AI_PARAM_SPECS.find((s) => s.key === k);
  check(`${k} AI spec kind is boolean`, spec?.kind === 'boolean', `got ${spec?.kind}`);
}

// --- config -> options ---
check('options from empty config are both off',
  JSON.stringify(M.pbrFastPathOptionsFromConfig({})) === JSON.stringify({ subgroupsFastPath: false, f16Storage: false }));
check('options read the two keys',
  JSON.stringify(M.pbrFastPathOptionsFromConfig({ gpgpuSubgroupsFastPath: true, gpgpuF16Storage: true }))
    === JSON.stringify({ subgroupsFastPath: true, f16Storage: true }));

// --- mode resolution ---
const both = { has: () => true };
const none = { has: () => false };
check('off x any features = off/off',
  JSON.stringify(M.resolvePbrFastPathModes(both, {})) === JSON.stringify({ subgroups: 'off', f16: 'off' }));
check('on x features present = active/active',
  JSON.stringify(M.resolvePbrFastPathModes(both, { subgroupsFastPath: true, f16Storage: true }))
    === JSON.stringify({ subgroups: 'active', f16: 'active' }));
check('on x features absent = fallback/fallback (reported, not silent)',
  JSON.stringify(M.resolvePbrFastPathModes(none, { subgroupsFastPath: true, f16Storage: true }))
    === JSON.stringify({ subgroups: 'fallback', f16: 'fallback' }));
check('on x missing probe = fallback',
  M.resolvePbrFastPathModes(undefined, { subgroupsFastPath: true }).subgroups === 'fallback');
check('modes resolve independently',
  JSON.stringify(M.resolvePbrFastPathModes({ has: (n) => n === 'subgroups' }, { subgroupsFastPath: true, f16Storage: true }))
    === JSON.stringify({ subgroups: 'active', f16: 'fallback' }));

// --- prelude ---
check('prelude is empty when both modes are off',
  M.buildPbrFastPathPrelude({ subgroups: 'off', f16: 'off' }) === '');
const pActive = M.buildPbrFastPathPrelude({ subgroups: 'active', f16: 'active' });
check('active prelude enables subgroups and f16',
  pActive.includes('enable subgroups;') && pActive.includes('enable f16;'));
check('active prelude aliases KaloHalf to f16', pActive.includes('alias KaloHalf = f16;'));
check('active prelude carries the subgroup-aggregated atomics',
  pActive.includes('subgroupAdd') && pActive.includes('subgroupElect') && pActive.includes('kaloFastAtomicAddU32') && !pActive.includes('atomic<f32>'));
const pFallback = M.buildPbrFastPathPrelude({ subgroups: 'fallback', f16: 'fallback' });
check('fallback prelude has no enable directives',
  !pFallback.includes('enable subgroups;') && !pFallback.includes('enable f16;'));
check('fallback prelude aliases KaloHalf to f32', pFallback.includes('alias KaloHalf = f32;'));
check('fallback prelude carries the direct atomics',
  pFallback.includes('kaloFastAtomicAddU32') && !pFallback.includes('subgroupAdd'));
check('shipped WGSL constants carry no prelude (sources unchanged)',
  !M.PBR_RENDER_COMPUTE_WGSL.includes('enable f16;') && !M.PBR_RENDER_COMPUTE_WGSL.includes('KaloHalf')
  && !M.PBR_RENDER_PHOTON_WGSL.includes('enable f16;') && !M.PBR_RENDER_PHOTON_WGSL.includes('KaloHalf'));

// --- precision discipline (through the registry) ---
const reg = M.createCapabilityRegistry({ features: ['shader-f16', 'subgroups'], wgslLanguageFeatures: [], limits: {} });
check('eligible usages resolve f16 when the feature exists',
  reg.precisionFor('sh') === 'f16' && reg.precisionFor('color') === 'f16' && reg.precisionFor('density') === 'f16');
check('strict usages stay f32 even with the feature',
  reg.precisionFor('position') === 'f32' && reg.precisionFor('integration') === 'f32' && reg.precisionFor('pcg-dot') === 'f32');
check('unknown usages resolve f32 (safe side)', reg.precisionFor('something-new') === 'f32');

// --- device request ---
async function deviceRequestWith(adapterFeatures) {
  let descriptor = null;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      gpu: {
      requestAdapter: async () => ({
        limits: { maxStorageBuffersPerShaderStage: 10 },
        features: adapterFeatures,
        requestDevice: async (d) => { descriptor = d; return { fakeDevice: true }; },
      }),
      },
    },
  });
  const dev = await M.requestPbrRenderDevice();
  return { dev, descriptor };
}
{
  const { dev, descriptor } = await deviceRequestWith(new Set(['subgroups', 'shader-f16', 'timestamp-query']));
  check('device request returns the device', dev?.fakeDevice === true);
  check('device request asks for both fast-path features when reported',
    JSON.stringify([...(descriptor.requiredFeatures ?? [])].sort()) === JSON.stringify(['shader-f16', 'subgroups']),
    JSON.stringify(descriptor));
  check('device request keeps the storage limit ask', descriptor.requiredLimits?.maxStorageBuffersPerShaderStage >= 8);
}
{
  const { descriptor } = await deviceRequestWith(new Set());
  check('device request on a featureless adapter has no requiredFeatures (pre-fast-path form)',
    descriptor.requiredFeatures === undefined, JSON.stringify(descriptor));
}
{
  const { descriptor } = await deviceRequestWith(undefined);
  check('device request tolerates an adapter without a features set',
    descriptor.requiredFeatures === undefined, JSON.stringify(descriptor));
}
delete globalThis.navigator; // restores Node's own getter

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

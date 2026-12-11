// Batch 3 Unit 5 — XP §4-17 Force (generic force composition):
//
// Verifies:
//  1. Plan B (core): per-kind split of 'field-instances' into
//     field-vortex / field-well / field-wind / field-drag / field-crown,
//     allowing interleaving with built-in force chunks in gpgpuForceOrder.
//  2. Legacy compatibility alias: 'field-instances' stays intact in the
//     default 32-entry order (byte-identical shader output), and expands
//     in-place to remaining unnamed kinds when combined with split names.
//  3. Plan A (opt-in, tail-compatible by default): 'custom-force' stays
//     at the historical tail placeholder unless explicitly named in
//     gpgpuForceOrder, in which case it injects at that position in the
//     main-forces chain (with live-gate and ctrl() uniform support).
//  4. Variant-gating, sampler budget (16-unit floor), live-rule gates,
//     extended field grammar (kaloFieldForceExtKind), metadata/activity
//     readout, pipelineGraph force-chunk recognition, and CPU/GLSL
//     numerical parity for per-kind filtering + order-dependent drag.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.xp417-bundle-${process.pid}.mjs`);
let failures = 0;
let passed = 0;
const check = (name, cond, detail = '') => {
  if (cond) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
};

await build({
  stdin: {
    contents: `
      export {
        GPGPU_FORCE_CHUNK_NAMES,
        GPGPU_FIELD_KIND_CHUNK_NAMES,
        GPGPU_CUSTOM_FORCE_CHUNK_NAME,
        GPGPU_EXTENDED_FORCE_CHUNK_NAMES,
        isFieldKindChunkName,
        isKnownGpgpuForceChunkName,
        orderUsesFieldKindChunks,
        orderUsesCustomForceChunk,
        normalizeGpgpuForceOrder,
        isDefaultGpgpuForceOrder,
        serializeGpgpuForceOrder,
      } from './lib/gpgpuForceOrder.ts';
      export {
        GPGPU_FORCE_CHUNK_META,
        GPGPU_EXTENDED_FORCE_CHUNK_META,
        gpgpuForceChunkMeta,
        resolveForceChunkActive,
      } from './lib/gpgpuForceChunkMeta.ts';
      export {
        VEL_FRAG_MAIN_FORCES,
        VEL_FRAG_FORCE_CHUNKS,
        VEL_FRAG_FORCE_FIELD_KIND_CHUNKS,
        VEL_FRAG_FORCE_FIELD_KIND_CHUNKS_LIVE,
        VEL_FRAG_FORCE_FIELD_KIND_CHUNKS_EXT,
        VEL_FRAG_FORCE_FIELD_KIND_CHUNKS_EXT_LIVE,
        VEL_FRAG_FORCE_CUSTOM_PLACEHOLDER,
        buildMainForcesFragment,
      } from './components/gpgpuShaderSimulationVelocityMainForces.ts';
      export {
        VEL_FRAG_FIELD_FN,
        VEL_FRAG_FIELD_FN_EXT,
        VEL_FRAG_FIELD_FN_KIND,
        VEL_FRAG_FIELD_FN_EXT_KIND,
        buildVelocityHelpers,
      } from './components/gpgpuShaderSimulationVelocityHelpers.ts';
      export { SIM_VEL_FRAG, buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity.ts';
      export {
        FIELD_INSTANCE_KIND_IDS,
        resolveFieldInstances,
        fieldInstanceForce,
      } from './lib/gpgpuFieldInstances.ts';
      export { pipelineForceChunkName } from './lib/pipelineGraph.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: BUNDLE,
  logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const count = (haystack, needle) => haystack.split(needle).length - 1;
const samplerCount = (src) => (src.match(/\buniform\s+sampler2D\s+\w+\s*;/g) || []).length;
const mainOf = (src) => src.slice(src.indexOf('void main()'));
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const near3 = (a, b, eps = 1e-6) => near(a[0], b[0], eps) && near(a[1], b[1], eps) && near(a[2], b[2], eps);

// ── 1. Default invariance & compatibility alias ──────────────
{
  check('default chunk list stays at 32 entries with field-instances intact',
    M.GPGPU_FORCE_CHUNK_NAMES.length === 32
    && M.GPGPU_FORCE_CHUNK_NAMES.includes('field-instances')
    && !M.GPGPU_FORCE_CHUNK_NAMES.includes('field-vortex')
    && !M.GPGPU_FORCE_CHUNK_NAMES.includes('custom-force'));
  check('default velocity shader byte-identical',
    M.buildVelocityFragment('') === M.SIM_VEL_FRAG
    && M.buildVelocityFragment('', '') === M.SIM_VEL_FRAG
    && M.buildMainForcesFragment() === M.VEL_FRAG_MAIN_FORCES);
  check('legacy field-instances order keeps combined helper and chunk',
    (() => {
      const frag = M.buildVelocityFragment('', 'field-instances,wind', { fieldInstances: true });
      const body = mainOf(frag);
      return count(frag, 'vec3 kaloFieldForce(') === 1
        && count(frag, 'vel += kaloFieldForce(') === 1
        && !frag.includes('kaloFieldForceKind')
        && body.indexOf('vel += kaloFieldForce(') < body.indexOf('uWindEnabled');
    })());
  check('legacy field-instances with fieldExt keeps combined ext helper',
    (() => {
      const frag = M.buildVelocityFragment('', 'field-instances,curl', { fieldInstances: true, fieldExt: true });
      const body = mainOf(frag);
      return count(frag, 'vec3 kaloFieldForceExt(') === 1
        && count(frag, 'vel += kaloFieldForceExt(') === 1
        && !frag.includes('kaloFieldForceExtKind')
        && body.indexOf('vel += kaloFieldForceExt(') < body.indexOf('uCurlEnabled');
    })());
}

// ── 2. Plan B: per-kind normalization & alias expansion ──────
{
  check('predicates recognise all 5 field kinds and custom-force',
    M.GPGPU_FIELD_KIND_CHUNK_NAMES.length === 5
    && M.GPGPU_FIELD_KIND_CHUNK_NAMES.every((n) => M.isFieldKindChunkName(n) && M.isKnownGpgpuForceChunkName(n))
    && M.isKnownGpgpuForceChunkName('custom-force')
    && !M.isFieldKindChunkName('field-instances')
    && !M.isFieldKindChunkName('custom-force'));

  // Partial split: user places field-vortex before curl, field-wind after curl.
  const ord = M.normalizeGpgpuForceOrder('field-vortex,curl,field-wind');
  check('partial split expands remaining kinds and drops combined field-instances',
    ord.length === 36
    && !ord.includes('field-instances')
    && M.GPGPU_FIELD_KIND_CHUNK_NAMES.every((k) => ord.filter((x) => x === k).length === 1)
    && ord.indexOf('field-vortex') < ord.indexOf('curl')
    && ord.indexOf('curl') < ord.indexOf('field-wind'),
    ord.slice(0, 8).join(','));
  check('split order is not default and round-trips through serialize/normalize',
    !M.isDefaultGpgpuForceOrder('field-vortex,curl,field-wind')
    && JSON.stringify(M.normalizeGpgpuForceOrder(M.serializeGpgpuForceOrder('field-vortex,curl,field-wind')))
      === JSON.stringify(ord));
  check('split normalization is idempotent',
    JSON.stringify(M.normalizeGpgpuForceOrder(ord)) === JSON.stringify(ord));

  // Alias mixed with split: field-instances before curl, field-vortex after curl.
  const mixed = M.normalizeGpgpuForceOrder('field-instances,curl,field-vortex');
  check('mixed alias + split expands field-instances in-place for remaining kinds only',
    mixed.length === 36
    && !mixed.includes('field-instances')
    && mixed.indexOf('field-well') < mixed.indexOf('curl')
    && mixed.indexOf('field-wind') < mixed.indexOf('curl')
    && mixed.indexOf('field-drag') < mixed.indexOf('curl')
    && mixed.indexOf('field-crown') < mixed.indexOf('curl')
    && mixed.indexOf('curl') < mixed.indexOf('field-vortex')
    && M.GPGPU_FIELD_KIND_CHUNK_NAMES.every((k) => mixed.filter((x) => x === k).length === 1),
    mixed.slice(0, 8).join(','));
}

// ── 3. Plan B: GLSL shader assembly (B1, Ext, Live, Budget) ─
{
  const order = 'field-vortex,curl,field-drag,well,field-wind,field-well,field-crown';

  // Variant-gated: absent when fieldInstances is off.
  const off = M.buildVelocityFragment('', order, {});
  check('split chunks are variant-gated (absent when fieldInstances is off)',
    !off.includes('kaloFieldForceKind') && !off.includes('kaloFieldForceExtKind') && !off.includes('kaloFieldForce'));

  // B1 split: kaloFieldForceKind defined once, called 5 times in exact interleaved order.
  const b1 = M.buildVelocityFragment('', order, { fieldInstances: true });
  const b1Main = mainOf(b1);
  const iVortex = b1Main.indexOf('kaloFieldForceKind(0,');
  const iCurl = b1Main.indexOf('uCurlEnabled');
  const iDrag = b1Main.indexOf('kaloFieldForceKind(3,');
  const iWellBuiltin = b1Main.indexOf('uWellEnabled');
  const iWind = b1Main.indexOf('kaloFieldForceKind(2,');
  const iWellField = b1Main.indexOf('kaloFieldForceKind(1,');
  const iCrown = b1Main.indexOf('kaloFieldForceKind(4,');
  check('B1 split defines kaloFieldForceKind once and omits combined kaloFieldForce',
    count(b1, 'vec3 kaloFieldForceKind(') === 1
    && !b1.includes('vec3 kaloFieldForce(')
    && count(b1, 'vel += kaloFieldForceKind(') === 5);
  check('B1 split interleaves with built-in chunks in exact order',
    iVortex > 0 && iVortex < iCurl && iCurl < iDrag && iDrag < iWellBuiltin
    && iWellBuiltin < iWind && iWind < iWellField && iWellField < iCrown,
    `${iVortex} < ${iCurl} < ${iDrag} < ${iWellBuiltin} < ${iWind} < ${iWellField} < ${iCrown}`);
  const b1BaseSamplers = samplerCount(M.buildVelocityFragment('', undefined, { fieldInstances: true }));
  check('B1 split stays at the 16-sampler floor (zero extra samplers)',
    samplerCount(b1) === b1BaseSamplers && samplerCount(b1) <= 16, `${samplerCount(b1)} vs ${b1BaseSamplers}`);

  // WP5 Phase D Ext split: kaloFieldForceExtKind defined once, called 5 times.
  const ext = M.buildVelocityFragment('', order, { fieldInstances: true, fieldExt: true });
  const extMain = mainOf(ext);
  check('Ext split defines kaloFieldForceExtKind once and omits combined kaloFieldForceExt',
    count(ext, 'vec3 kaloFieldForceExtKind(') === 1
    && !ext.includes('vec3 kaloFieldForceExt(')
    && count(ext, 'vel += kaloFieldForceExtKind(') === 5);
  check('Ext split interleaves drag after curl and wind after built-in well',
    extMain.indexOf('kaloFieldForceExtKind(0,') < extMain.indexOf('uCurlEnabled')
    && extMain.indexOf('uCurlEnabled') < extMain.indexOf('kaloFieldForceExtKind(3,')
    && extMain.indexOf('uWellEnabled') < extMain.indexOf('kaloFieldForceExtKind(2,'));
  check('Ext split stays at the 16-sampler floor',
    samplerCount(ext) === b1BaseSamplers && samplerCount(ext) <= 16, `${samplerCount(ext)} vs ${b1BaseSamplers}`);

  // Live rules gates propagate to every split chunk.
  const extLive = M.buildVelocityFragment('', order, { fieldInstances: true, fieldExt: true, particleRulesLive: true });
  check('Ext + live rules passes grpWind/grpVortex/grpWell to all 5 split calls',
    count(extLive, 'grpWind, grpVortex, grpWell);') === 5
    && !extLive.includes('grpWind, 1.0, 1.0);'));
  const b1Live = M.buildVelocityFragment('', order, { fieldInstances: true, particleRulesLive: true });
  check('B1 + live rules passes grpWind/grpVortex/grpWell to all 5 split calls',
    count(b1Live, 'grpWind, grpVortex, grpWell);') === 5
    && !b1Live.includes('grpWind, 1.0, 1.0);'));
}

// ── 4. Plan A (opt-in): custom-force tail-compat & chunking ─
{
  const snippet = 'vel += vec3(0.0, ctrl("lift", 0.0, 5.0, 1.5), 0.0) * uDelta;';

  // Default order: snippet MUST stay in tail after velAfterForces.
  const defWithCustom = M.buildVelocityFragment(snippet, '');
  const defMain = mainOf(defWithCustom);
  check('default order keeps custom force in tail after velAfterForces',
    defWithCustom.includes('uniform float uCtrl_lift;')
    && count(defWithCustom, 'custom force (user GLSL)') === 1
    && defMain.indexOf('vec3 velAfterForces = vel;') < defMain.indexOf('custom force (user GLSL)')
    && !defWithCustom.includes('__CUSTOM_FORCE_CHUNK__'));

  // Opt-in order: custom-force placed between vortex and wind inside main-forces.
  const optInOrder = 'vortex,custom-force,wind';
  const optIn = M.buildVelocityFragment(snippet, optInOrder);
  const optInMain = mainOf(optIn);
  const idxVortex = optInMain.indexOf('uVortexEnabled');
  const idxCustom = optInMain.indexOf('custom force (user GLSL)');
  const idxWind = optInMain.indexOf('uWindEnabled');
  const idxAfterForces = optInMain.indexOf('vec3 velAfterForces = vel;');
  check('opt-in custom-force injects once between vortex and wind, before velAfterForces',
    count(optIn, 'custom force (user GLSL)') === 1
    && optIn.includes('uniform float uCtrl_lift;')
    && idxVortex > 0 && idxVortex < idxCustom && idxCustom < idxWind && idxWind < idxAfterForces,
    `${idxVortex} < ${idxCustom} < ${idxWind} < ${idxAfterForces}`);

  // Opt-in with live rules: grpCustom blend still applies.
  const optInLive = M.buildVelocityFragment(snippet, optInOrder, { particleRulesLive: true });
  const optInLiveMain = mainOf(optInLive);
  check('opt-in custom-force with live rules wraps snippet in grpCustom mix',
    count(optInLive, 'live-gated by grpCustom (REP bit 12)') === 1
    && optInLiveMain.indexOf('uVortexEnabled') < optInLiveMain.indexOf('live-gated by grpCustom (REP bit 12)')
    && optInLiveMain.indexOf('live-gated by grpCustom (REP bit 12)') < optInLiveMain.indexOf('uWindEnabled'));

  // Opt-in with empty snippet: variant-gated, nothing injected.
  const optInEmpty = M.buildVelocityFragment('', optInOrder);
  check('opt-in custom-force with empty snippet emits no custom block or placeholder',
    !optInEmpty.includes('custom force (user GLSL)') && !optInEmpty.includes('__CUSTOM_FORCE_CHUNK__'));

  // Combined Plan B + Plan A in one order.
  const both = M.buildVelocityFragment(snippet, 'field-vortex,custom-force,field-drag', { fieldInstances: true, fieldExt: true });
  check('Plan B + Plan A compose together in exact order',
    both.indexOf('kaloFieldForceExtKind(0,') < both.indexOf('custom force (user GLSL)')
    && both.indexOf('custom force (user GLSL)') < both.indexOf('kaloFieldForceExtKind(3,'));
}

// ── 5. Numerical parity & order-dependent drag semantics ────
{
  const cfg = {
    ...M.APP_STATE_DEFAULT_GPGPU,
    gpgpuFieldInstances: JSON.stringify([
      { kind: 'vortex', pos: [0, 0, 0], radius: 50, strength: 2 },
      { kind: 'wind', pos: [0, 0, 0], radius: 50, strength: 3, dir: [1, 0, 0] },
      { kind: 'drag', pos: [0, 0, 0], radius: 50, strength: 4, target: [0, 0, 0] },
    ]),
  };
  const res = M.resolveFieldInstances(cfg);
  const pos = [10, 0, 0];
  const dt = 0.016;
  const v0 = [0, 0, 0];

  // Additive kinds (vortex + wind): sum of per-kind calls equals combined sum.
  const sumCombined = [0, 0, 0];
  for (const inst of res.instances) {
    if (inst.kind === 'drag') continue;
    const dv = M.fieldInstanceForce(inst, 1, pos, dt, [0, 0, 0], v0);
    sumCombined[0] += dv[0]; sumCombined[1] += dv[1]; sumCombined[2] += dv[2];
  }
  const sumSplit = [0, 0, 0];
  for (const kind of ['vortex', 'well', 'wind']) {
    for (const inst of res.instances) {
      if (inst.kind !== kind) continue;
      const dv = M.fieldInstanceForce(inst, 1, pos, dt, [0, 0, 0], v0);
      sumSplit[0] += dv[0]; sumSplit[1] += dv[1]; sumSplit[2] += dv[2];
    }
  }
  check('numerical parity: per-kind split sum matches combined sum for additive kinds',
    near3(sumCombined, sumSplit, 1e-12));

  // Order-dependent drag: drag BEFORE wind vs drag AFTER wind yields different velocity.
  const windInst = res.instances.find((i) => i.kind === 'wind');
  const dragInst = res.instances.find((i) => i.kind === 'drag');
  // Order 1: drag then wind (starts from v0 = [0,0,0], drag does nothing, wind adds +x)
  const dvDrag1 = M.fieldInstanceForce(dragInst, 1, pos, dt, [0, 0, 0], v0);
  const vAfterDrag1 = [v0[0] + dvDrag1[0], v0[1] + dvDrag1[1], v0[2] + dvDrag1[2]];
  const dvWind1 = M.fieldInstanceForce(windInst, 1, pos, dt, [0, 0, 0], vAfterDrag1);
  const vOrder1 = [vAfterDrag1[0] + dvWind1[0], vAfterDrag1[1] + dvWind1[1], vAfterDrag1[2] + dvWind1[2]];
  // Order 2: wind then drag (wind adds +x, then drag damps it)
  const dvWind2 = M.fieldInstanceForce(windInst, 1, pos, dt, [0, 0, 0], v0);
  const vAfterWind2 = [v0[0] + dvWind2[0], v0[1] + dvWind2[1], v0[2] + dvWind2[2]];
  const dvDrag2 = M.fieldInstanceForce(dragInst, 1, pos, dt, [0, 0, 0], vAfterWind2);
  const vOrder2 = [vAfterWind2[0] + dvDrag2[0], vAfterWind2[1] + dvDrag2[1], vAfterWind2[2] + dvDrag2[2]];
  check('order semantics: field-wind -> field-drag damps wind impulse unlike field-drag -> field-wind',
    vOrder1[0] > 0 && vOrder2[0] > 0 && vOrder2[0] < vOrder1[0],
    `order1=${vOrder1[0].toFixed(4)} vs order2=${vOrder2[0].toFixed(4)}`);
}

// ── 6. Metadata, activity readout, pipelineGraph support ────
{
  check('default meta list stays at 32 entries; extended meta covers the 6 opt-in chunks',
    M.GPGPU_FORCE_CHUNK_META.length === 32 && M.GPGPU_EXTENDED_FORCE_CHUNK_META.length === 6);
  for (const name of [...M.GPGPU_FIELD_KIND_CHUNK_NAMES, M.GPGPU_CUSTOM_FORCE_CHUNK_NAME]) {
    const meta = M.gpgpuForceChunkMeta(name);
    check(`meta registered for ${name}`, Boolean(meta && meta.name === name && meta.variantGated));
    check(`pipelineForceChunkName accepts ${name}`,
      M.pipelineForceChunkName({ id: 'n1', kind: 'force-chunk', params: { chunk: name } }) === name);
  }
  const cfg = {
    ...M.APP_STATE_DEFAULT_GPGPU,
    gpgpuFieldInstances: JSON.stringify([{ kind: 'vortex', pos: [0, 0, 0], radius: 30, strength: 1 }]),
    gpgpuCustomForceEnabled: true,
    gpgpuCustomForceCode: 'vel += vec3(0.0, 1.0, 0.0);',
  };
  check('activity readout distinguishes active/inactive per field kind and custom-force',
    M.resolveForceChunkActive('field-vortex', cfg) === 'active'
    && M.resolveForceChunkActive('field-wind', cfg) === 'inactive'
    && M.resolveForceChunkActive('field-drag', cfg) === 'inactive'
    && M.resolveForceChunkActive('custom-force', cfg) === 'active'
    && M.resolveForceChunkActive('custom-force', M.APP_STATE_DEFAULT_GPGPU) === 'inactive');
}

console.log(`\n${passed} passed, ${failures} failed`);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

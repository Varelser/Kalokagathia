// Phase 35 (TD §7 stage 3) — user-declared PostFx stage
// order. The stage adds a declaration layer over the
// profile orders in lib/postFxStack.ts: the
// postFxStackOrder key ('' = profile order). This test
// pins: the metadata covers exactly the 30 stages, every
// PIN RE-RECORDED 2026-12-05 (GS-13-3CD re-implementation):
// 28 -> 29 stages with the micro-contrast stage.
// PIN RE-RECORDED 2026-12-07 (WC-KI9P2 remainder, foundation
// lane): 29 -> 30 stages with the SVGF temporal denoise
// stage (the increment is the unit's own legitimate
// addition, recorded in the unit's implementation record).
// PIN RE-RECORDED 2026-12-08 (NP2-TAA-T2): 30 -> 31 stages
// with the TAA temporal anti-aliasing stage (the increment
// is the unit's own legitimate addition, recorded in
// NP2_TAA_T2_IMPLEMENTATION_RECORD.md).
// profile order is a permutation of the same set, an unset
// key resolves to the profile order and the ordered active
// list matches the legacy profile filtering, a custom
// order is honoured with total correction, and the
// serialize/normalize round-trip holds.
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'p35-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { getPostFxProfileOrder, normalizePostFxStackOrder, resolvePostFxStackOrder, serializePostFxStackOrder, isProfilePostFxStackOrder, getActivePostFxStageIds, getOrderedActivePostFxStageIds } from './lib/postFxStack.ts';
      export { POST_FX_STAGE_META, postFxStageMeta } from './lib/postFxStageMeta.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const {
  getPostFxProfileOrder, normalizePostFxStackOrder, resolvePostFxStackOrder,
  serializePostFxStackOrder, isProfilePostFxStackOrder, getActivePostFxStageIds,
  getOrderedActivePostFxStageIds, POST_FX_STAGE_META, postFxStageMeta, DEFAULT_CONFIG,
} = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const PROFILES = ['manual', 'touch-feedback', 'particular-glow', 'retro-feedback', 'dream-smear'];
const MANUAL = getPostFxProfileOrder('manual');

// --- set coverage -------------------------------------------------------
check('profile orders are 31-stage permutations of one set',
  PROFILES.every((p) => {
    const order = getPostFxProfileOrder(p);
    return order.length === 31 && new Set(order).size === 31
      && [...order].sort().join(',') === [...MANUAL].sort().join(',');
  }));
check('meta covers exactly the 31 stages',
  POST_FX_STAGE_META.length === 31
  && POST_FX_STAGE_META.map((m) => m.id).sort().join(',') === [...MANUAL].sort().join(','));

// --- lookup function (PERFECT-TS-POSTFXSTAGEMETA, #431) -------------------
// The table checks above never call postFxStageMeta(id): a Map
// built on the wrong key would leave the table intact while the
// lookup returned undefined for every id. Pin the round-trip:
// every declared id resolves to the entry itself, and the stages
// with an order note carry it through the lookup.
check('lookup returns the entry itself for every stage id',
  POST_FX_STAGE_META.every((m) => postFxStageMeta(m.id) === m));
check('lookup returns the declared label for every stage id',
  POST_FX_STAGE_META.every((m) => postFxStageMeta(m.id)?.label === m.label));
{
  const noted = POST_FX_STAGE_META.filter((m) => m.orderNote !== undefined);
  check('lookup carries the order note for the 5 noted stages',
    noted.length === 5
    && noted.every((m) => postFxStageMeta(m.id)?.orderNote === m.orderNote),
    noted.map((m) => m.id).join(','));
}

// --- identity with the key unset ----------------------------------------
check('default config: postFxStackOrder is empty and resolves to the profile order',
  DEFAULT_CONFIG.postFxStackOrder === ''
  && resolvePostFxStackOrder(DEFAULT_CONFIG).join(',') === MANUAL.join(','));
{
  // A config with several stages active: the ordered list
  // must equal the legacy "profile order filtered to
  // active" computed independently here.
  const cfg = {
    ...DEFAULT_CONFIG,
    postBloomEnabled: true, postNoiseEnabled: true, postVignetteEnabled: true,
    postGlitchEnabled: true, postExposure: 1.4,
  };
  const active = new Set(getActivePostFxStageIds(cfg));
  const legacy = MANUAL.filter((s) => active.has(s));
  check('unset key: ordered active list equals legacy profile filtering',
    getOrderedActivePostFxStageIds(cfg).join(',') === legacy.join(',')
    && legacy.length >= 4, legacy.join(','));
  const retro = { ...cfg, postFxStackProfile: 'retro-feedback' };
  const retroActive = new Set(getActivePostFxStageIds(retro));
  check('unset key: a non-default profile is honoured as before',
    getOrderedActivePostFxStageIds(retro).join(',')
    === getPostFxProfileOrder('retro-feedback').filter((s) => retroActive.has(s)).join(','));
}

// --- custom order ---------------------------------------------------------
{
  const cfg = {
    ...DEFAULT_CONFIG,
    postBloomEnabled: true, postNoiseEnabled: true, postVignetteEnabled: true,
    postGlitchEnabled: true, postExposure: 1.4,
  };
  const active = new Set(getActivePostFxStageIds(cfg));
  const custom = [...MANUAL].reverse();
  const withCustom = { ...cfg, postFxStackOrder: custom.join(',') };
  check('custom order: ordered active list follows the declared order',
    getOrderedActivePostFxStageIds(withCustom).join(',')
    === custom.filter((s) => active.has(s)).join(','));
  check('custom order wins over the profile',
    resolvePostFxStackOrder(withCustom).join(',') === custom.join(',')
    && !isProfilePostFxStackOrder(withCustom.postFxStackOrder, 'manual'));
}
check('total correction: unknown, duplicate and missing ids',
  normalizePostFxStackOrder('bloom,bogus-id,bloom,noise', MANUAL).join(',')
  === ['bloom', 'noise', ...MANUAL.filter((s) => s !== 'bloom' && s !== 'noise')].join(','));
check('serialize: profile order stores as empty, custom order round-trips',
  serializePostFxStackOrder(MANUAL, 'manual') === ''
  && serializePostFxStackOrder('', 'manual') === ''
  && normalizePostFxStackOrder(
    serializePostFxStackOrder([...MANUAL].reverse(), 'manual'),
    MANUAL,
  ).join(',') === [...MANUAL].reverse().join(','));
check('serialize against another profile uses that profile as the base',
  serializePostFxStackOrder(getPostFxProfileOrder('dream-smear'), 'dream-smear') === ''
  && serializePostFxStackOrder(getPostFxProfileOrder('dream-smear'), 'manual') !== '');

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

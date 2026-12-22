#!/usr/bin/env node
// layer1-u36a-spawn-level-plan.test.mjs — U3-6a: spawn elements of the
// gpgpuEmitters list author the Aux levels (spawn grammar, level plan,
// state budget, runtime-reader unification).
//
// Pins (design §7 items 5-8, 10, 11, 13 + the serialisation cases):
//  5  spawn-less configs: plan.levels deep-equals resolveAuxChainLevels
//  6  spawn elements are excluded from the birth band
//  7  legacy mock: stripped authored spawn list == list without spawn
//  8  every issue kind; reported elements are inactive in the plan
// 10  source scan: no NEW direct read of gpgpuAuxMode / gpgpuAuxDepth /
//     gpgpuAux2Mode outside the allowlist
// 11  budget: 3 levels x all channels = 6,291,456 bytes; channel toggles
// 13  WebGPU routing: spawn + old mode 'none' requests 'aux'
// Item 9 (ue5-04) and 14 (validate-keys) run as separate scripts.
//
// Run: node scripts/layer1-u36a-spawn-level-plan.test.mjs

import { dirname, join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

// One bundle: gpgpuEmitterList holds a module-level presence WeakMap, so
// every module under test shares the same copy.
const ENTRIES = {
  EL: 'lib/gpgpuEmitterList.ts',
  AC: 'lib/auxChain.ts',
  AE: 'lib/auxEmit.ts',
  AR: 'lib/auxRuleSpawn.ts',
  AI: 'lib/auxInherit.ts',
  AX: 'lib/auxRep.ts',
  NM: 'lib/appStateConfigNormalization.ts',
  WG: 'lib/webgpuComputeFoundation.ts',
  D: 'lib/appStateConfigDefaults.ts',
};
async function loadAll() {
  const { build } = await import('esbuild');
  const contents = Object.entries(ENTRIES)
    .map(([k, rel]) => `export * as ${k} from ${JSON.stringify(join(ROOT, rel))};`).join('\n');
  const out = await build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts' },
    bundle: true, format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}
const { EL, AC, AE, AR, AI, AX, NM, WG, D } = await loadAll();

const BASE = D.DEFAULT_CONFIG;
const cfg = (over = {}) => ({ ...BASE, ...over });
const el = (over = {}) => ({ shape: 'sphere', ...over });
const sp = (over = {}) => ({ mode: 'deathBurst', ...over });
const list = (...items) => JSON.stringify(items);
const plan = (items, over = {}) => AC.resolveAuxLevelPlan(cfg({ gpgpuEmitters: list(...items), ...over }));
const kinds = (items) => EL.validateEmitterSpawnPlan(EL.parseEmitterList(list(...items))).map((i) => `${i.index}:${i.kind}`);

// ── 5. spawn-less matrix: plan == resolveAuxChainLevels ────────────
{
  const modes = ['none', 'deathBurst', 'bounceSplash', 'sparkTrail', 'birthBurst', 'ruleSpawn', 'emit'];
  const aux2Modes = ['none', 'deathBurst', 'bounceSplash', 'sparkTrail', 'birthBurst', 'emit'];
  let allEqual = true;
  let n = 0;
  for (const m1 of modes) for (const m2 of aux2Modes) for (const depth of [1, 2, 3, 0, 9, NaN]) {
    for (const emitters of ['', list(el()), list(el({ weight: 2 }), el({ shape: 'box' }))]) {
      const c = cfg({
        gpgpuAuxMode: m1, gpgpuAux2Mode: m2, gpgpuAuxDepth: depth, gpgpuEmitters: emitters,
        gpgpuAuxSize: 2.5, gpgpuAux2Size: 0.7, gpgpuAuxColor: '#123456', gpgpuAux2Color: '',
      });
      const p = AC.resolveAuxLevelPlan(c);
      n += 1;
      if (!isDeepStrictEqual(p.levels, AC.resolveAuxChainLevels(c))
        || p.sources.length !== 0 || p.issues.length !== 0 || p.fromSpawn !== false) allEqual = false;
    }
  }
  check(`5 spawn-less plan.levels == resolveAuxChainLevels over ${n} configs (sources/issues empty, fromSpawn false)`, allEqual);
  check('5 AUX_LEVEL_MAX / TREE_MAX_DEPTH = 3, AUX_CHAIN_MAX_DEPTH alias',
    AC.AUX_LEVEL_MAX === 3 && AC.AUX_LEVEL_TREE_MAX_DEPTH === 3 && AC.AUX_CHAIN_MAX_DEPTH === AC.AUX_LEVEL_MAX);
  // spawn-less colour / sdf / helpers: legacy behaviour unchanged
  const c = cfg({ gpgpuAuxMode: 'bounceSplash', gpgpuSdfEnabled: true, gpgpuAuxColor: '', gpgpuAux2Color: '#222', gpgpuColor: '#111' });
  check('5 legacy colour rules', AC.resolveAuxLevelColor(c, 1) === '#111' && AC.resolveAuxLevelColor(c, 2) === '#222'
    && AC.resolveAuxLevelColor(cfg({ gpgpuColor: '#111', gpgpuAuxColor: '#222', gpgpuAux2Color: '' }), 3) === '#222');
  check('5 legacy sdf splash / emit / ruleSpawn / chain-emit predicates',
    AC.auxSdfSplashActive(c) === true
    && AC.auxSdfSplashActive({ gpgpuSdfEnabled: true, gpgpuAuxMode: 'deathBurst' }) === false
    && AE.auxEmitLevel1Active({ gpgpuAuxMode: 'emit' }) === true
    && AE.auxEmitChainActive({ gpgpuAux2Mode: 'emit' }) === true
    && AE.auxEmitChainActive({ gpgpuAux2Mode: 'deathBurst' }) === false
    && AR.auxRuleSpawnLevel1Active({ gpgpuAuxMode: 'ruleSpawn' }) === true
    && AR.auxRuleSpawnLevel1Active({ gpgpuAuxMode: 'none' }) === false);
  check('5 legacy effective depth = clampAuxDepth regardless of modes',
    AC.auxEffectiveDepth(cfg({ gpgpuAuxMode: 'none', gpgpuAuxDepth: 3 })) === 3
    && AC.auxEffectiveDepth(cfg({ gpgpuAuxDepth: 9 })) === 3 && AC.auxEffectiveDepth(cfg({ gpgpuAuxDepth: NaN })) === 1);
  check('5 legacy auxLevel1 carries the old keys (mode none too — trail reads them)',
    AC.auxLevel1(cfg({ gpgpuAuxMode: 'none', gpgpuAuxSize: 3.3 })).size === 3.3
    && AC.auxLevel1(cfg({ gpgpuAuxMode: 'none' })).mode === 'none'
    && AC.auxLevel1(cfg({ gpgpuAuxMode: 'emit' })).mode === 'emit');
  check('5 AuxInherit attr bake predicate legacy', AI.auxInheritAttrBakeStands(
    { gpgpuAuxInheritSlots: 1, gpgpuAuxInheritColor: 1, gpgpuAuxMode: 'deathBurst' }) === true
    && AI.auxInheritAttrBakeStands({ gpgpuAuxInheritSlots: 1, gpgpuAuxInheritColor: 1, gpgpuAuxMode: 'none' }) === false);
}

// ── spawn plan resolution ──────────────────────────────────────────
{
  const items = [
    el({ id: 'a', spawn: sp({ mode: 'deathBurst', size: 2, color: '#aa0000' }) }),
    el({ id: 'b', spawn: sp({ from: 'a', mode: 'sparkTrail', size: 3, color: '' }) }),
    el({ id: 'c', spawn: sp({ from: 'b', mode: 'emit', emitRate: 12, emitShape: 'cone', color: '#00ff00' }) }),
  ];
  // old keys deliberately set to something different: must NOT be read
  const p = plan(items, { gpgpuAuxMode: 'birthBurst', gpgpuAux2Mode: 'none', gpgpuAuxDepth: 1, gpgpuAuxSize: 9 });
  check('plan: 3 spawn levels in chain order', p.levels.map((l) => l.level).join() === '1,2,3'
    && p.levels.map((l) => l.mode).join() === 'deathBurst,sparkTrail,emit' && p.fromSpawn === true);
  check('plan: level params from spawn only (old keys unread)', p.levels[0].size === 2 && p.levels[1].size === 3
    && p.levels[2].emitRate === 12 && p.levels[2].emitShape === 'cone');
  check('plan: salts = auxChainSalt(level)', p.levels.every((l) => l.salt === AC.auxChainSalt(l.level)));
  check('plan: sources', isDeepStrictEqual(p.sources, [
    { level: 1, elementIndex: 0, elementId: 'a', parentLevel: 0 },
    { level: 2, elementIndex: 1, elementId: 'b', parentLevel: 1 },
    { level: 3, elementIndex: 2, elementId: 'c', parentLevel: 2 },
  ]) && p.issues.length === 0);
  const c = cfg({ gpgpuEmitters: list(...items), gpgpuColor: '#101010' });
  check('plan: colour inheritance chain ("" -> level above -> main colour)',
    AC.resolveAuxLevelColor(c, 1) === '#aa0000' && AC.resolveAuxLevelColor(c, 2) === '#aa0000'
    && AC.resolveAuxLevelColor(c, 3) === '#00ff00'
    && AC.resolveAuxLevelColor(cfg({ gpgpuEmitters: list(el({ id: 'a', spawn: sp() })), gpgpuColor: '#101010' }), 1) === '#101010');
  check('plan: depth / level-mode helpers follow the plan',
    AC.auxEffectiveDepth(c) === 3 && AC.auxLevelMode(c, 1) === 'deathBurst' && AC.auxLevelMode(c, 2) === 'sparkTrail'
    && AC.auxChainEmitMode(c) === true && AC.auxLevel1(c).size === 2);
  check('plan: sdf splash from level 1 spawn mode',
    AC.auxSdfSplashActive(cfg({ gpgpuSdfEnabled: true, gpgpuEmitters: list(el({ spawn: sp({ mode: 'bounceSplash' }) })), gpgpuAuxMode: 'none' })) === true
    && AC.auxSdfSplashActive(cfg({ gpgpuSdfEnabled: true, gpgpuEmitters: list(el({ spawn: sp({ mode: 'deathBurst' }) })), gpgpuAuxMode: 'bounceSplash' })) === false);
  check('plan: emit / ruleSpawn gates follow level 1 spawn',
    AE.auxEmitLevel1Active(cfg({ gpgpuEmitters: list(el({ spawn: sp({ mode: 'emit' }) })) })) === true
    && AR.auxRuleSpawnLevel1Active(cfg({ gpgpuEmitters: list(el({ spawn: sp({ mode: 'ruleSpawn' }) })), gpgpuAuxMode: 'none' })) === true
    && AI.auxInheritAttrBakeStands(cfg({ gpgpuEmitters: list(el({ spawn: sp() })), gpgpuAuxMode: 'none', gpgpuAuxInheritColor: 1 })) === true);

  // spawn exists but every one invalid / mode none => levels [], old keys NOT read
  const allNone = plan([el({ id: 'a', spawn: sp({ mode: 'none' }) })], { gpgpuAuxMode: 'deathBurst' });
  check('plan: all-mode-none spawn => levels [] (old keys not read), no issue',
    allNone.levels.length === 0 && allNone.fromSpawn === true && allNone.issues.length === 0
    && AC.auxLevelMode(cfg({ gpgpuEmitters: list(el({ spawn: sp({ mode: 'none' }) })), gpgpuAuxMode: 'deathBurst' }), 1) === 'none');
  const allBad = plan([el({ id: 'a', spawn: sp({ from: 'zzz' }) })], { gpgpuAuxMode: 'deathBurst' });
  check('plan: all-invalid spawn => levels [] (no fallback to old keys)',
    allBad.levels.length === 0 && allBad.fromSpawn === true && allBad.issues.length === 1);
  check('plan: unknown mode string sanitised to none (inactive, no issue)',
    plan([el({ id: 'a', spawn: { mode: 'bogus' } })]).levels.length === 0
    && plan([el({ id: 'a', spawn: { mode: 'bogus' } })]).issues.length === 0);
  // a mode-'none' level cuts the chain (every level above must be active)
  const cut = plan([
    el({ id: 'a', spawn: sp() }), el({ id: 'b', spawn: sp({ from: 'a', mode: 'none' }) }), el({ id: 'c', spawn: sp({ from: 'b' }) }),
  ]);
  check('plan: mode none level cuts the chain below it', cut.levels.length === 1 && cut.issues.length === 0);
  check('plan: spawn-effective depth = plan level count', AC.auxEffectiveDepth(cfg({ gpgpuEmitters: list(...items), gpgpuAuxDepth: 1 })) === 3);
}

// ── 8. issue kinds; reported elements inactive ─────────────────────
{
  const a = el({ id: 'a', spawn: sp() });
  const birth = el({ id: 'birth' });
  check('8 unknown-spawn-source', isDeepStrictEqual(kinds([a, el({ id: 'b', spawn: sp({ from: 'nope' }) })]), ['1:unknown-spawn-source']));
  check('8 spawn-from-element-unsupported (from a birth element)',
    isDeepStrictEqual(kinds([birth, el({ id: 'b', spawn: sp({ from: 'birth' }) })]), ['1:spawn-from-element-unsupported']));
  check('8 spawn-cycle reports every element in the cycle',
    isDeepStrictEqual(kinds([
      el({ id: 'a', spawn: sp({ from: 'c' }) }), el({ id: 'b', spawn: sp({ from: 'a' }) }), el({ id: 'c', spawn: sp({ from: 'b' }) }),
    ]), ['0:spawn-cycle', '1:spawn-cycle', '2:spawn-cycle'])
    && isDeepStrictEqual(kinds([el({ id: 'a', spawn: sp({ from: 'a' }) })]), ['0:spawn-cycle']));
  check('8 two level-1 elements => extra is topology-unsupported (first kept)',
    isDeepStrictEqual(kinds([a, el({ id: 'z', spawn: sp() })]), ['1:spawn-topology-unsupported']));
  check('8 branching (same from) => later one topology-unsupported',
    isDeepStrictEqual(kinds([a, el({ id: 'b', spawn: sp({ from: 'a' }) }), el({ id: 'c', spawn: sp({ from: 'a' }) })]), ['2:spawn-topology-unsupported']));
  const four = [
    el({ id: 'a', spawn: sp() }), el({ id: 'b', spawn: sp({ from: 'a' }) }),
    el({ id: 'c', spawn: sp({ from: 'b' }) }), el({ id: 'd', spawn: sp({ from: 'c' }) }),
  ];
  check('8 depth > 3 => spawn-depth-exceeded and spawn-levels-exceeded on the 4th',
    isDeepStrictEqual(kinds(four), ['3:spawn-depth-exceeded', '3:spawn-levels-exceeded']));
  check('8 rulespawn at level >= 2 => spawn-rulespawn-not-level1',
    isDeepStrictEqual(kinds([a, el({ id: 'b', spawn: sp({ from: 'a', mode: 'ruleSpawn' }) })]), ['1:spawn-rulespawn-not-level1'])
    && kinds([el({ id: 'a', spawn: sp({ mode: 'ruleSpawn' }) })]).length === 0);
  check('8 valid chain has no issue; birth-only list has none', kinds([a, el({ id: 'b', spawn: sp({ from: 'a' }) })]).length === 0
    && kinds([birth]).length === 0);
  // reported elements are inactive in the plan
  check('8 unknown source / from-birth / cycle => inactive',
    plan([el({ id: 'b', spawn: sp({ from: 'nope' }) })]).levels.length === 0
    && plan([birth, el({ id: 'b', spawn: sp({ from: 'birth' }) })]).levels.length === 0
    && plan([el({ id: 'a', spawn: sp({ from: 'b' }) }), el({ id: 'b', spawn: sp({ from: 'a' }) })]).levels.length === 0);
  const topo = plan([a, el({ id: 'z', spawn: sp({ size: 7 }) }), el({ id: 'b', spawn: sp({ from: 'a', size: 5 }) }), el({ id: 'c', spawn: sp({ from: 'a', size: 6 }) })]);
  check('8 topology extras inactive, first level-1 / first child kept',
    topo.levels.length === 2 && topo.levels[1].size === 5 && topo.issues.length === 2);
  const deep = plan(four);
  check('8 depth-exceeded element inactive (3 levels kept)', deep.levels.length === 3 && deep.issues.length === 2);
  const rs = plan([a, el({ id: 'b', spawn: sp({ from: 'a', mode: 'ruleSpawn' }) }), el({ id: 'c', spawn: sp({ from: 'b' }) })]);
  check('8 rulespawn level 2 inactive and cuts below', rs.levels.length === 1 && rs.issues.length === 1);
  check('8 validation never mutates the parsed elements', (() => {
    const parsed = EL.parseEmitterList(list(...four));
    const before = JSON.stringify(parsed);
    EL.validateEmitterSpawnPlan(parsed);
    return JSON.stringify(parsed) === before;
  })());
}

// ── 6 / 7. spawn elements and the birth band ───────────────────────
{
  const b1 = el({ id: 'b1', weight: 2, pos: [1, 2, 3] });
  const b2 = el({ id: 'b2', shape: 'box', weight: 1, velMode: 'directed', velSpeed: 4 });
  const s1 = el({ id: 's1', weight: 5, spawn: sp() });
  const s2 = el({ id: 's2', shape: 'ring', spawn: sp({ from: 's1', mode: 'emit' }) });
  const withSpawn = EL.resolveEmitterList({ ...BASE, gpgpuEmitters: list(b1, s1, b2, s2) });
  const without = EL.resolveEmitterList({ ...BASE, gpgpuEmitters: list(b1, b2) });
  check('6 resolveEmitterList: spawn elements excluded (deep equal to the list without them)',
    isDeepStrictEqual(withSpawn, without) && withSpawn.emitters.length === 2 && withSpawn.listAuthored === true);
  const cp = (r) => {
    const layout = EL.EMITTER_COLUMN_LAYOUT;
    const data = new Float32Array(layout.width * layout.height * 4);
    EL.packEmitterColumnData(data, layout, r);
    return sha256(Buffer.from(data.buffer).toString('base64'));
  };
  check('6 column packing identical', cp(withSpawn) === cp(without));
  check('6 emitterListActive / refSource ignore spawn elements',
    EL.emitterListActive({ gpgpuEmitters: list(s1) }) === false && EL.emitterListActive({ gpgpuEmitters: list(s1, b1) }) === true
    && EL.emitterRefSourceStands({ gpgpuEmitters: list(el({ srcKind: 'surface', spawn: sp() })) }) === false);
  // parent of a removed spawn element reads as a root
  const orphan = EL.resolveEmitterList({ ...BASE, gpgpuEmitters: list(s1, el({ id: 'k', parentId: 's1', pos: [1, 0, 0] })) });
  const orphanRef = EL.resolveEmitterList({ ...BASE, gpgpuEmitters: list(el({ id: 'k', parentId: 's1', pos: [1, 0, 0] })) });
  check('6 birth element parented to a spawn element == list with the spawn removed', isDeepStrictEqual(orphan, orphanRef));
  // all-spawn list falls back to the single emitter
  const allSpawn = EL.resolveEmitterList({ ...BASE, gpgpuEmitters: list(s1, s2) });
  const legacySingle = EL.resolveEmitterList({ ...BASE, gpgpuEmitters: '' });
  check('6 all-spawn list falls back to the legacy single emitter',
    isDeepStrictEqual(allSpawn, legacySingle) && allSpawn.listAuthored === false && allSpawn.emitters.length === 1);

  // 7. legacy mock: strip spawn / id / parentId from the authored list
  const authored = list(b1, s1, b2, s2);
  const stripped = JSON.stringify(JSON.parse(authored)
    .filter((e) => e.spawn === undefined)
    .map(({ spawn, id, parentId, ...rest }) => rest));
  const legacyList = EL.resolveEmitterList({ ...BASE, gpgpuEmitters: stripped });
  const stripIds = (r) => r.emitters.map((e) => ({ def: e.def, weight: e.weight, share: e.share, cum: e.cumWeightEnd }));
  check('7 authored spawn list == legacy mock with spawn/id/parentId stripped', isDeepStrictEqual(stripIds(withSpawn), stripIds(legacyList)));
  check('7 spawn element weight 5 contributes nothing to the band',
    withSpawn.emitters.map((e) => e.share).join() === legacyList.emitters.map((e) => e.share).join()
    && Math.abs(withSpawn.emitters[0].share - 2 / 3) < 1e-12);
  // all birth weights 0 (+ a spawn element) pinned separately: equal shares across BIRTH elements only
  const zero = EL.resolveEmitterList({ ...BASE, gpgpuEmitters: list(el({ id: 'z1', weight: 0 }), el({ id: 'z2', weight: 0 }), s1) });
  check('7 all-birth-weights-0: equal shares over the 2 birth elements, spawn never gets a band',
    zero.emitters.length === 2 && zero.emitters[0].share === 0.5 && zero.emitters[1].share === 0.5
    && zero.emitters[1].cumWeightEnd === 1);
}

// ── serialisation / parse ──────────────────────────────────────────
{
  // spawn-less serialisation unchanged: the same fixed sample as the u360 test
  const sample = [
    { shape: 'sphere', respawnShape: 'auto', pos: [0, 0, 0], rot: [0, 0, 0], scale: 1, srcKind: 'shape', srcRef: '',
      velMode: 'cube', velDir: [0, 1, 0], velSpeed: 2, velSpread: 0.5, velConeAngle: 0, velSpeedWidth: 0,
      weight: 1, lightUnit: 1, weightFromLight: false },
  ];
  const text = JSON.stringify(sample);
  const parsedPlain = EL.parseEmitterList(text);
  check('serialize: spawn-less list serialises as the plain JSON of its elements (byte-identical form)',
    EL.serializeEmitterList(parsedPlain) === JSON.stringify(parsedPlain)
    && EL.serializeEmitterList(EL.parseEmitterList(EL.serializeEmitterList(parsedPlain))) === EL.serializeEmitterList(parsedPlain));
  check('serialize: spawn-less elements carry no spawn property', EL.parseEmitterList(text).every((e) => !('spawn' in e)));

  const parsed = EL.parseEmitterList(list(el({ id: 'a', weight: 3, spawn: sp({ size: 4, emitShape: 'disc', color: '#abc' }) }), el({ id: 'b', weight: 2 })));
  check('parse: valid spawn attached with coerced fields', parsed[0].spawn !== undefined && parsed[0].spawn.size === 4
    && parsed[0].spawn.emitShape === 'disc' && parsed[0].spawn.color === '#abc' && parsed[0].spawn.intensity === 1
    && parsed[0].spawn.life === 0.75 && parsed[0].spawn.speed === 26 && parsed[0].spawn.emitRate === 30
    && parsed[0].spawn.emitSpread === 0.5 && !('from' in parsed[0].spawn));
  const out = JSON.parse(EL.serializeEmitterList(parsed));
  check('serialize: spawn element written with weight 0 (full-field path), others untouched',
    out[0].weight === 0 && out[0].spawn.size === 4 && out[1].weight === 2);
  check('serialize: weight-0 rule keeps the key order (weight stays in place)',
    Object.keys(out[0]).indexOf('weight') === Object.keys(JSON.parse(EL.serializeEmitterList(EL.parseEmitterList(list(el({ id: 'a', weight: 3 })))))[0]).indexOf('weight'));
  const child = EL.parseEmitterList(list(el({ id: 'p', velSpeed: 7 }), el({ id: 'c', parentId: 'p', weight: 9, spawn: sp({ from: 'x' }) })));
  const rec = EL.emitterElementToAuthoredRecord(child[1]);
  check('authored record includes spawn (detached copy) and weight 0', rec.spawn.mode === 'deathBurst' && rec.spawn.from === 'x'
    && rec.weight === 0 && rec.spawn !== child[1].spawn);
  const serChild = JSON.parse(EL.serializeEmitterList(child));
  check('serialize: authored path writes spawn + weight 0', serChild[1].weight === 0 && serChild[1].spawn.from === 'x' && !('velSpeed' in serChild[1]));
  check('authored record without spawn is unchanged (no spawn / forced weight key)',
    !('spawn' in EL.emitterElementToAuthoredRecord(child[0])) && EL.emitterElementToAuthoredRecord(child[0]).weight === undefined);
  check('serialize round trip: re-parse keeps the spawn', JSON.stringify(EL.parseEmitterList(EL.serializeEmitterList(parsed))[0].spawn) === JSON.stringify(parsed[0].spawn));

  // invalid spawn: never throws, element has no spawn prop (stays a birth emitter)
  let threw = false;
  let bad = [];
  try {
    bad = EL.parseEmitterList(JSON.stringify([
      { shape: 'sphere', spawn: null }, { shape: 'sphere', spawn: [] }, { shape: 'sphere', spawn: 'x' },
      { shape: 'sphere', spawn: 5 }, { shape: 'sphere', spawn: { mode: 7, size: 'big', from: 3, emitShape: 'blob', color: 5 } },
    ]));
  } catch { threw = true; }
  check('invalid spawn: parse never throws, 5 elements kept', !threw && bad.length === 5);
  check('invalid spawn (non-object): element has NO spawn property, presence record still lists the authored key',
    [0, 1, 2, 3].every((i) => !('spawn' in bad[i]) && EL.emitterElementAuthoredFields(bad[i]).has('spawn')));
  check('spawn object with junk fields is coerced (mode none, defaults, from dropped)',
    bad[4].spawn.mode === 'none' && bad[4].spawn.size === 1.1 && !('from' in bad[4].spawn)
    && bad[4].spawn.emitShape === 'sphere' && bad[4].spawn.color === '');
  check('non-object spawn element serialises without a spawn key', !('spawn' in JSON.parse(EL.serializeEmitterList([bad[0]]))[0]));
  check('spawn from only kept when a string', EL.parseEmitterList(list(el({ spawn: { mode: 'emit', from: 'q' } })))[0].spawn.from === 'q');
}

// ── 11. budget / channel table ─────────────────────────────────────
{
  const three = plan([
    el({ id: 'a', spawn: sp() }), el({ id: 'b', spawn: sp({ from: 'a' }) }), el({ id: 'c', spawn: sp({ from: 'b' }) }),
  ]);
  const all = { gpgpuAuxInheritSlots: 1, gpgpuAuxLineageEnabled: 1, gpgpuAuxRulesEnabled: 1 };
  check('11 3 levels, all channels on = 6,291,456 bytes', AC.auxLevelBudgetBytes(three, all) === 6291456
    && 6291456 === 3 * 16384 * 16 * 8);
  const chans = (c) => AC.auxLevelStateRequests(three, c)[0].channels;
  check('11 channel table: pos x2 vel x2 inherit lineage rep x2',
    chans(all).join() === 'pos,pos,vel,vel,inherit,lineage,rep,rep' && AC.auxLevelStateRequests(three, all).length === 3);
  check('11 inherit off = -1 channel', chans({ ...all, gpgpuAuxInheritSlots: 0 }).length === 7
    && !chans({ ...all, gpgpuAuxInheritSlots: 0 }).includes('inherit'));
  const lineOff = { gpgpuAuxInheritSlots: 1, gpgpuAuxLineageEnabled: 0, gpgpuAuxRulesEnabled: 0 };
  check('11 baseline (defaults-like: inherit on, lineage off, rules off) = 5 channels', chans(lineOff).length === 5);
  check('11 lineage on = +1 channel', chans({ ...lineOff, gpgpuAuxLineageEnabled: 1 }).length === 6);
  check('11 rep on = +2 channels (and forces lineage on, resolveAuxRulesLineage)', chans({ ...lineOff, gpgpuAuxRulesEnabled: 1 }).length === 8);
  check('11 budget scales per level', AC.auxLevelBudgetBytes(plan([el({ id: 'a', spawn: sp() })]), lineOff) === 16384 * 16 * 5
    && AC.auxLevelBudgetBytes({ levels: [] }, all) === 0);
  // channel predicates agree with the REAL predicates
  let agree = true;
  for (const inh of [0, 1, 0.5]) for (const lin of [0, 1]) for (const rules of [0, 1, 2, undefined, NaN]) {
    const c = cfg({ gpgpuAuxInheritSlots: inh, gpgpuAuxLineageEnabled: lin, gpgpuAuxRulesEnabled: rules });
    const ch = AC.auxLevelStateRequests(three, c)[0].channels;
    const expect = {
      inherit: AI.auxInheritSlotsEnabled(c),
      lineage: AI.auxLineageEnabled(NM.resolveAuxRulesLineage(c)),
      rep: AX.auxRulesEnabled(c),
    };
    if (ch.includes('inherit') !== expect.inherit || ch.includes('lineage') !== expect.lineage || ch.includes('rep') !== expect.rep) agree = false;
    if (ch.filter((x) => x === 'rep').length !== (expect.rep ? 2 : 0)) agree = false;
  }
  check('11 channel conditions equal auxInheritSlotsEnabled / auxLineageEnabled(resolveAuxRulesLineage) / auxRulesEnabled', agree);
}

// ── 13. WebGPU routing ─────────────────────────────────────────────
{
  const noSpawn = WG.getWebgpuComputeCapabilityReport(cfg({ gpgpuAuxMode: 'none', gpgpuEmitters: list(el()) }));
  const withSpawn = WG.getWebgpuComputeCapabilityReport(cfg({ gpgpuAuxMode: 'none', gpgpuEmitters: list(el({ spawn: sp() })) }));
  const invalidSpawn = WG.getWebgpuComputeCapabilityReport(cfg({ gpgpuAuxMode: 'none', gpgpuEmitters: list(el({ spawn: sp({ from: 'nope' }) })) }));
  const legacy = WG.getWebgpuComputeCapabilityReport(cfg({ gpgpuAuxMode: 'deathBurst' }));
  check('13 spawn present + old mode none => requested features include aux (and the config is routed off WebGPU)',
    withSpawn.requestedFeatures.includes('aux') && withSpawn.canRunRequestedConfig === false);
  check('13 presence, not validity: an invalid spawn element still requests aux', invalidSpawn.requestedFeatures.includes('aux'));
  check('13 no spawn + mode none => no aux; legacy mode => aux', !noSpawn.requestedFeatures.includes('aux') && legacy.requestedFeatures.includes('aux'));
  check('13 configHasSpawnElements', AC.configHasSpawnElements({ gpgpuEmitters: list(el({ spawn: sp() })) }) === true
    && AC.configHasSpawnElements({ gpgpuEmitters: list(el()) }) === false && AC.configHasSpawnElements({ gpgpuEmitters: '' }) === false
    && AC.configHasSpawnElements({}) === false);
}

// ── 10. source scan: no NEW direct read of the old keys ────────────
{
  // Allowlist: file -> reason. A direct property read `.gpgpuAuxMode` /
  // `.gpgpuAuxDepth` / `.gpgpuAux2Mode` on a non-comment line is accepted
  // only in these files, with at most the stated number of hits.
  const ALLOW = {
    'lib/auxChain.ts': { max: 12, why: 'the plan source itself (legacy path of resolveAuxChainLevels and the helpers)' },
    'lib/webgpuComputeFoundation.ts': { max: 1, why: 'legacy half of the routing predicate (mode !== none || configHasSpawnElements)' },
    'lib/presetBreeding.ts': { max: 1, why: 'design-time preset curation on an authored preset, not a runtime level reader' },
    'components/controlPanelGlobalDisplayGpgpuForcesAuxColor.tsx': { max: 12, why: 'UI panel that EDITS the keys' },
    'components/useGpgpuSimulationAssets.ts': { max: 2, why: 'React deps array: the config inputs the plan reads (modes read via auxLevelMode in the body)' },
  };
  const DIRS = ['components', 'lib', 'hooks', 'services', 'utils'];
  const files = [];
  const walk = (dir) => {
    let names = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      if (n === 'node_modules') continue;
      const full = join(dir, n);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      if (/\.(ts|tsx)$/.test(n) && !n.endsWith('.d.ts')) files.push(full);
    }
  };
  for (const d of DIRS) walk(join(ROOT, d));
  files.push(join(ROOT, 'App.tsx'));
  const re = /\.(gpgpuAuxMode|gpgpuAuxDepth|gpgpuAux2Mode)\b/g;
  const offenders = [];
  const counts = {};
  for (const f of files) {
    let text;
    try { text = readFileSync(f, 'utf8'); } catch { continue; }
    const rel = relative(ROOT, f);
    text.split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      const hits = line.match(re);
      if (!hits) return;
      counts[rel] = (counts[rel] ?? 0) + hits.length;
      if (!ALLOW[rel]) offenders.push(`${rel}:${i + 1}`);
    });
  }
  for (const [rel, n] of Object.entries(counts)) {
    if (ALLOW[rel] && n > ALLOW[rel].max) offenders.push(`${rel}: ${n} hits > allowed ${ALLOW[rel].max}`);
  }
  check(`10 no new direct read of gpgpuAuxMode / gpgpuAuxDepth / gpgpuAux2Mode outside the allowlist${offenders.length ? ' — ' + offenders.join(', ') : ''}`, offenders.length === 0);
  check('10 allowlist entries are all still needed (no stale entry)', Object.keys(ALLOW).every((k) => (counts[k] ?? 0) > 0));
  // the runtime sites route through the plan helpers
  const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
  check('10 passes / scene / runtime / outputs / assets consume the plan',
    read('components/gpgpuSimulationPasses.ts').includes('const level1 = auxLevel1(config);')
    && read('components/sceneGpgpuSystem.tsx').includes('resolveAuxLevelPlan(simConfig).levels')
    && read('components/sceneGpgpuSystem.tsx').includes('auxEffectiveDepth(cfg) >= 2')
    && read('components/useGpgpuRuntime.ts').includes('const auxDepth = auxEffectiveDepth(config);')
    && read('components/gpgpuRenderOutputs.tsx').includes('resolveAuxLevelPlan(config).levels')
    && read('components/useGpgpuSimulationAssets.ts').includes('config.gpgpuAux2Mode, config.gpgpuEmitters,'));
}

console.log(failures === 0 ? `\nALL PASS (${checks} checks)` : `\n${failures} FAILURES of ${checks} checks`);
process.exit(failures === 0 ? 0 : 1);

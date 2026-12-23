#!/usr/bin/env node
// layer1-u36b-full-emitter.test.mjs — U3-6b: full-emitter placement
// for Aux spawn levels (the spawn element's shape / pos / rot /
// scale applied in the parent's local frame) and the birth-element
// `from` filter (birth-assignment tag carried as data).
//
// Pins (prep-u3-6b-implementation-20261221 §3 + T15/T16 added by
// the 2026-12-22 disposition):
//  T1  local basis twin: bu / bv cross order, right-handed
//      (X = bv, Y = axis, Z = bu, determinant +1), helper switch
//      at |axis.y| = 0.9, agreement with the auxEmit disc basis
//  T2  slow / zero / NaN parent velocity => fixed world basis
//      (the `pl > 0.001` form drops NaN to the fallback)
//  T3  placement order: local sample -> scale -> rot -> pos ->
//      parent basis -> parent position (hand-computed case)
//  T4  the element transform never touches the child's initial
//      velocity (the placement variant's velocity law is the
//      stock law, returns aside)
//  T5  point equivalence (D6): effective scale == 0 AND
//      effective pos == (0,0,0), judged on the EFFECTIVE element
//  T6  item 15 byte identity: all-point spawn lists select no
//      new variant; the stock builders stay byte-identical
//  T7  a from-only point element adds the filter only, never
//      the placement variant
//  T8  `from` naming a birth element is valid (E1): no
//      spawn-from-element-unsupported, the level watches only
//      that element's main-pool children, chains continue from it
//  T9  the filter's membership equals the CPU assignment
//      (emitterIndexForIndex via emitterAssignmentValues); the
//      tag is data (D2), snapshotted at birth (D1 (a))
//  T10 the tag is rewritten on all three birth paths (bake /
//      respawn update / state-frame restore) and read as the
//      same incarnation the frame-start textures carry (D7)
//  T11 D8: a duplicated `from` target id reports the new kind
//      spawn-from-duplicate-target and deactivates the
//      referencing spawn element; duplicate-free validation
//      output is unchanged
//  T12 mixed lists: the placement variant stands, and a point
//      element's placement still lands EXACTLY on the parent
//  T13 dimensions / cost unchanged: AUX_TEX_SIZE = 128 (the
//      128.0 literal recount: 11 lines / 33 tokens in
//      gpgpuShaderAux.ts), tag cost = 2 x texSize^2 x 16 bytes
//  T14 combinations: every legal variant combination assembles
//      and the vel / pos pair (and the inherit / lineage /
//      repSeed re-evaluations) share the same event chunk
//  T15 fixed point 5: an already-born child is never re-placed
//      by the parent's later motion (placement is a pure
//      function of the birth frame's parent state; the chunk
//      reads only the frame-start main textures)
//  T16 fixed point 8: world-space forces are not re-rotated —
//      the placement text carries no gravity / force term and
//      the velocity pass's gravity line stays the stock one
//
// Run: node scripts/layer1-u36b-full-emitter.test.mjs

import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const vecNear = (a, b, eps = 1e-9) => a.length === b.length && a.every((v, i) => near(v, b[i], eps));

// One bundle for the pre-existing modules (they share module
// state); the new placement module loads separately so a missing
// module fails its own checks instead of the whole run.
const ENTRIES = {
  EL: 'lib/gpgpuEmitterList.ts',
  AC: 'lib/auxChain.ts',
  AE: 'lib/auxEmit.ts',
  GE: 'lib/gpgpuEmitter.ts',
  GS: 'lib/gpgpuEmitShapes.ts',
  SA: 'components/gpgpuShaderAux.ts',
  D: 'lib/appStateConfigDefaults.ts',
};
async function bundle(entries) {
  const { build } = await import('esbuild');
  const contents = Object.entries(entries)
    .map(([k, rel]) => `export * as ${k} from ${JSON.stringify(join(ROOT, rel))};`).join('\n');
  const out = await build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts' },
    bundle: true, format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}
const { EL, AC, AE, GE, GS, SA, D } = await bundle(ENTRIES);
let FP = null;
try { FP = (await bundle({ FP: 'lib/auxFullPlacement.ts' })).FP; } catch { FP = null; }
const hasFP = FP !== null
  && typeof FP.auxFullPlacementBasis === 'function'
  && typeof FP.auxFullPlacementPosition === 'function';

const BASE = D.DEFAULT_CONFIG;
const cfg = (over = {}) => ({ ...BASE, ...over });
const el = (over = {}) => ({ shape: 'sphere', ...over });
const sp = (over = {}) => ({ mode: 'deathBurst', ...over });
const list = (...items) => JSON.stringify(items);
const plan = (items, over = {}) => AC.resolveAuxLevelPlan(cfg({ gpgpuEmitters: list(...items), ...over }));
const kinds = (items) => EL.validateEmitterSpawnPlan(EL.parseEmitterList(list(...items))).map((i) => `${i.index}:${i.kind}`);
const parsed = (...items) => EL.parseEmitterList(list(...items));

// ── T1. local basis twin ───────────────────────────────────────
{
  check('T1 placement module present (lib/auxFullPlacement.ts)', hasFP);
  if (hasFP) {
    const b1 = FP.auxFullPlacementBasis([0, 2, 0]);
    check('T1 axis +Y: X = bv = (-1,0,0), Y = axis, Z = bu = (0,0,-1)',
      vecNear(b1.x, [-1, 0, 0]) && vecNear(b1.y, [0, 1, 0]) && vecNear(b1.z, [0, 0, -1]));
    const b2 = FP.auxFullPlacementBasis([3, 0, 0]);
    check('T1 axis +X: X = bv = (0,-1,0), Y = axis, Z = bu = (0,0,1)',
      vecNear(b2.x, [0, -1, 0]) && vecNear(b2.y, [1, 0, 0]) && vecNear(b2.z, [0, 0, 1]));
    // helper switch at |axis.y| = 0.9: bu.z flips sign across it
    const ax = (y) => [Math.sqrt(1 - y * y), y, 0];
    check('T1 helper boundary: |axis.y| = 0.9 exactly takes helper (1,0,0) (bu = (0,0,-1))',
      vecNear(FP.auxFullPlacementBasis(ax(0.9)).z, [0, 0, -1], 1e-9));
    check('T1 helper boundary: |axis.y| = 0.89 takes helper (0,1,0) (bu = (0,0,1))',
      vecNear(FP.auxFullPlacementBasis(ax(0.89)).z, [0, 0, 1], 1e-9));
    // orthonormal + right-handed over a sample set
    let ortho = true;
    let detOk = true;
    const samples = [[1, 2, 3], [-4, 0.5, 2], [0.1, -0.2, 0.3], [7, 0, -7], [0, -3, 0.5], [1e3, 1, -2]];
    for (const v of samples) {
      const b = FP.auxFullPlacementBasis(v);
      const dot = (a, c) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
      const cross = (a, c) => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
      if (!near(dot(b.x, b.x), 1, 1e-9) || !near(dot(b.y, b.y), 1, 1e-9) || !near(dot(b.z, b.z), 1, 1e-9)
        || !near(dot(b.x, b.y), 0, 1e-9) || !near(dot(b.y, b.z), 0, 1e-9) || !near(dot(b.z, b.x), 0, 1e-9)) ortho = false;
      if (!near(dot(b.x, cross(b.y, b.z)), 1, 1e-9)) detOk = false;
    }
    check('T1 basis is orthonormal over the sample set', ortho);
    check('T1 basis is right-handed (det +1: X . (Y x Z) = 1)', detOk);
    // agreement with the auxEmit disc basis: disc planar at
    // angle 0 is bu (= placement Z), at angle pi/2 is bv (= X)
    let agree = true;
    for (const v of [[0, 2, 0], [3, 0, 0], [1, 2, 3], [-2, 0.5, -1]]) {
      const b = FP.auxFullPlacementBasis(v);
      const mag = 10 * 0.35;
      const at0 = AE.auxEmitVelocity('disc', v, [0, 0, 0], 0, 0, 10, 0).map((x) => x / mag);
      const at90 = AE.auxEmitVelocity('disc', v, [0, 0, 0], 0, 0.25, 10, 0).map((x) => x / mag);
      if (!vecNear(at0, b.z, 1e-6) || !vecNear(at90, b.x, 1e-6)) agree = false;
    }
    check('T1 basis agrees with the auxEmitVelocity disc basis (bu at angle 0, bv at pi/2)', agree);
  }
}

// ── T2. slow / zero / NaN => fixed world basis ─────────────────
{
  if (hasFP) {
    const I = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
    const isI = (b) => isDeepStrictEqual(b, I);
    check('T2 zero parent velocity => identity basis', isI(FP.auxFullPlacementBasis([0, 0, 0])));
    check('T2 sub-threshold (0.0009) => identity basis', isI(FP.auxFullPlacementBasis([0.0009, 0, 0])));
    check('T2 exactly 0.001 is NOT > 0.001 => identity basis', isI(FP.auxFullPlacementBasis([0, -0.001, 0])));
    check('T2 NaN parent velocity falls to the fallback (pl > 0.001 is false for NaN)',
      isI(FP.auxFullPlacementBasis([NaN, 1, 0])));
    check('T2 just above threshold (0.0011) takes the velocity basis',
      vecNear(FP.auxFullPlacementBasis([0, 0.0011, 0]).x, [-1, 0, 0]));
  } else {
    check('T2 placement module present', false);
  }
}

// ── T3. placement order (hand-computed) ────────────────────────
{
  if (hasFP) {
    const eff = EL.effectiveEmitterElement(parsed(el({ shape: 'box', pos: [10, 0, 0], rot: [0, 0, 90], scale: 2 })), 0);
    // box sample for draws [0.1, 0.75, 0.25, 0.6] at radius 100
    const draws = [0.1, 0.75, 0.25, 0.6];
    let di = 0;
    const sample = GS.sampleEmitShape('box', () => draws[di++], 100, null);
    check('T3 JS shape twin: box sample = (50, -50, 20)', vecNear(sample, [50, -50, 20]));
    check('T3 applyEmitterTransform precedent: scale -> rot -> pos = (110, 100, 40)',
      vecNear(GE.applyEmitterTransform(GE.resolveEmitterDef(cfg({})).transform.constructor === Object
        ? { posX: 10, posY: 0, posZ: 0, rotX: 0, rotY: 0, rotZ: 90, scale: 2 } : null, 50, -50, 20), [110, 100, 40]));
    const world = FP.auxFullPlacementPosition({
      parentPos: [1000, 2000, 3000], parentVel: [0, 5, 0], element: eff,
      draws, radius: 100, lightPos: null,
    });
    check('T3 full placement: parent + basis * (110, 100, 40) = (890, 2100, 2960)', vecNear(world, [890, 2100, 2960]));
    // a zero local sample lands exactly on parent + basis * pos
    const eff2 = EL.effectiveEmitterElement(parsed(el({ shape: 'box', pos: [10, 0, 0], rot: [0, 0, 90], scale: 2 })), 0);
    const atOrigin = FP.auxFullPlacementPosition({
      parentPos: [1000, 2000, 3000], parentVel: [0, 5, 0], element: eff2,
      draws: [0.3, 0.5, 0.5, 0.5], radius: 100, lightPos: null,
    });
    check('T3 zero sample: world = parent + basis * pos = (990, 2000, 3000)', vecNear(atOrigin, [990, 2000, 3000]));
  } else {
    check('T3 placement module present', false);
  }
}

// ── T4 / T16 shared: strip the placement text back off ─────────
const PLACED_RETURNS = [
  ['return vec4(auxPlaceChild(mPos.xyz, srcUv, auxIdx, tick, float(s)), 1.0);', 'return vec4(mPos.xyz, 1.0);'],
  ['return vec4(auxPlaceChild(vec3(mPos.x, uFloorY + 0.3, mPos.z), srcUv, auxIdx, tick, float(s)), 1.0);', 'return vec4(vec3(mPos.x, uFloorY + 0.3, mPos.z), 1.0);'],
  ['return vec4(auxChainPlaceChild(mPos.xyz, srcUv, auxIdx, tick, float(s)), 1.0);', 'return vec4(mPos.xyz, 1.0);'],
  ['return vec4(auxChainPlaceChild(vec3(mPos.x, uFloorY + 0.3, mPos.z), srcUv, auxIdx, tick, float(s)), 1.0);', 'return vec4(vec3(mPos.x, uFloorY + 0.3, mPos.z), 1.0);'],
];
const denorm = (s) => PLACED_RETURNS.reduce((acc, [a, b]) => acc.split(a).join(b), s);
const stripPlace1 = (s) => denorm(s
  .split(SA.AUX_PLACE_UNIFORMS ?? '\x00').join('')
  .split(GS.EMIT_SHAPE_GLSL).join('')
  .split(SA.AUX_PLACE_GLSL ?? '\x00').join(''));
const stripPlaceC = (s) => denorm(s
  .split(SA.AUX_PLACE_UNIFORMS ?? '\x00').join('')
  .split(GS.EMIT_SHAPE_GLSL).join('')
  .split(SA.AUX_CHAIN_PLACE_GLSL ?? '\x00').join(''));

{
  check('T4 placement GLSL constants exported', typeof SA.AUX_PLACE_GLSL === 'string' && typeof SA.AUX_PLACE_UNIFORMS === 'string');
  check('T4 velocity law untouched: placement variant minus placement text = stock chunk (default)',
    stripPlace1(SA.buildAuxEventGlsl({ fullPlacement: true })) === SA.buildAuxEventGlsl({}));
  check('T4 velocity law untouched: placement variant minus placement text = stock chunk (emit)',
    stripPlace1(SA.buildAuxEventGlsl({ fullPlacement: true, emit: true })) === SA.buildAuxEventGlsl({ emit: true }));
  check('T4 velocity law untouched: chain placement variant minus placement text = stock chain chunk',
    stripPlaceC(SA.buildAuxChainEventGlsl({ fullPlacement: true })) === SA.AUX_CHAIN_EVENT_GLSL);
  check('T4 the placement function reads no velocity-law input (no uAuxSpeed / emit uniforms in AUX_PLACE_GLSL)',
    typeof SA.AUX_PLACE_GLSL === 'string' && !SA.AUX_PLACE_GLSL.includes('uAuxSpeed') && !SA.AUX_PLACE_GLSL.includes('uAuxEmit'));
}

// ── T5. point equivalence (D6, effective element) ──────────────
{
  if (hasFP && typeof FP.auxSpawnElementPointEquivalent === 'function') {
    const eq = (items, i) => FP.auxSpawnElementPointEquivalent(parsed(...items), i);
    check('T5 scale 0 + pos 0 is point-equivalent', eq([el({ spawn: sp(), scale: 0, pos: [0, 0, 0] })], 0) === true);
    check('T5 scale 0 + pos != 0 is NOT point-equivalent (fixed point 10)', eq([el({ spawn: sp(), scale: 0, pos: [0.5, 0, 0] })], 0) === false);
    check('T5 scale != 0 is NOT point-equivalent even at pos 0', eq([el({ spawn: sp(), scale: 1, pos: [0, 0, 0] })], 0) === false);
    check('T5 shape / rot are irrelevant at scale 0 + pos 0',
      eq([el({ spawn: sp(), shape: 'cone', rot: [33, 44, 55], scale: 0, pos: [0, 0, 0] })], 0) === true);
    check('T5 effective value: parent scale 0 folds the child pos away (point)',
      eq([el({ id: 'p', scale: 0, pos: [0, 0, 0] }), el({ parentId: 'p', spawn: sp(), scale: 3, pos: [1, 2, 3] })], 1) === true);
    check('T5 effective value: parent scale 0 but parent pos != 0 keeps the offset (not point)',
      eq([el({ id: 'p', scale: 0, pos: [5, 0, 0] }), el({ parentId: 'p', spawn: sp(), scale: 3, pos: [0, 0, 0] })], 1) === false);
  } else {
    check('T5 point-equivalence predicate present', false);
  }
}

// ── T6. item 15 byte identity ──────────────────────────────────
{
  check('T6 stock builders byte-identical at no options',
    SA.buildAuxEventGlsl({}) === SA.AUX_EVENT_GLSL
    && SA.buildAuxChainEventGlsl({}) === SA.AUX_CHAIN_EVENT_GLSL
    && SA.buildAuxVelFrag({}) === SA.AUX_VEL_FRAG
    && SA.buildAuxPosFrag({}) === SA.AUX_POS_FRAG);
  if (hasFP) {
    const c = cfg({ gpgpuEmitters: list(el({ id: 'b' }), el({ id: 's', spawn: sp(), scale: 0, pos: [0, 0, 0] })) });
    check('T6 all-point spawn list selects no placement variant and no filter',
      FP.auxFullPlacementLevel1Active(c) === false
      && FP.auxFullPlacementChainActive(c) === false
      && FP.auxFromFilterLevel1Active(c) === false);
    check('T6 no spawn at all selects nothing',
      FP.auxFullPlacementLevel1Active(cfg({})) === false && FP.auxFullPlacementChainActive(cfg({})) === false);
  } else {
    check('T6 placement predicates present', false);
  }
  check('T6 stock chunk carries no placement / filter text',
    !SA.AUX_EVENT_GLSL.includes('auxPlaceChild') && !SA.AUX_EVENT_GLSL.includes('uMainBirthTagTex')
    && !SA.AUX_CHAIN_EVENT_GLSL.includes('auxChainPlaceChild'));
}

// ── T7. from-only point element: filter only ───────────────────
{
  if (hasFP) {
    const c = cfg({ gpgpuEmitters: list(el({ id: 'birth' }), el({ id: 's', spawn: sp({ from: 'birth' }), scale: 0, pos: [0, 0, 0] })) });
    check('T7 from-only point element: no placement variant, filter stands',
      FP.auxFullPlacementLevel1Active(c) === false && FP.auxFromFilterLevel1Active(c) === true);
    check('T7 fromBirth rank: the named birth element index (0)', FP.auxLevel1FromBirth(c) === 0);
    const c2 = cfg({ gpgpuEmitters: list(el({ id: 'b1' }), el({ id: 'b2' }), el({ id: 's', spawn: sp({ from: 'b2' }), scale: 0, pos: [0, 0, 0] })) });
    check('T7 fromBirth rank counts birth elements only (1 for the second)', FP.auxLevel1FromBirth(c2) === 1);
    check('T7 no from => fromBirth -1', FP.auxLevel1FromBirth(cfg({ gpgpuEmitters: list(el({ id: 's', spawn: sp() })) })) === -1);
  } else {
    check('T7 placement predicates present', false);
  }
}

// ── T8. from a birth element is valid (E1) ─────────────────────
{
  const birth = el({ id: 'birth' });
  check('T8 from a birth element reports no issue',
    isDeepStrictEqual(kinds([birth, el({ id: 'b', spawn: sp({ from: 'birth' }) })]), []));
  const p = plan([birth, el({ id: 'b', spawn: sp({ from: 'birth' }) })]);
  check('T8 the from-birth element is level 1 with fromBirthIndex 0',
    p.levels.length === 1 && isDeepStrictEqual(p.sources, [
      { level: 1, elementIndex: 1, elementId: 'b', parentLevel: 0, fromBirthIndex: 0 },
    ]));
  const p2 = plan([birth, el({ id: 'b', spawn: sp({ from: 'birth' }) }), el({ id: 'c', spawn: sp({ from: 'b' }) })]);
  check('T8 the chain continues from a from-birth level (level 2, parentLevel 1, no filter)',
    p2.levels.length === 2 && p2.sources[1].parentLevel === 1 && !('fromBirthIndex' in p2.sources[1]));
  check('T8 a second root next to a from-birth root is topology-unsupported',
    isDeepStrictEqual(kinds([birth, el({ id: 'a', spawn: sp() }), el({ id: 'b', spawn: sp({ from: 'birth' }) })]),
      ['2:spawn-topology-unsupported']));
  check('T8 unknown from still reports unknown-spawn-source',
    isDeepStrictEqual(kinds([el({ id: 'b', spawn: sp({ from: 'nope' }) })]), ['0:unknown-spawn-source']));
}

// ── T9. filter membership == CPU assignment; tag is data ───────
{
  const c = cfg({ gpgpuEmitters: list(el({ id: 'b1', weight: 1 }), el({ id: 'b2', weight: 2 }), el({ id: 'b3', weight: 1 })) });
  const res = EL.resolveEmitterList(c);
  const texSize = 32;
  const count = texSize * texSize;
  const values = EL.emitterAssignmentValues(res.emitters, count, texSize);
  let allMatch = true;
  for (let i = 0; i < count; i++) {
    if (values[i] !== EL.emitterIndexForIndex(res.emitters, i, texSize)) allMatch = false;
  }
  check('T9 emitterAssignmentValues == emitterIndexForIndex for every index (1024)', allMatch);
  // D1 (a): an edit after birth must be able to change the live
  // assignment while a birth-time snapshot stays — the two are
  // distinguishable, and the filter reads the snapshot (tag).
  const res2 = EL.resolveEmitterList(cfg({ gpgpuEmitters: list(el({ id: 'b1', weight: 3 }), el({ id: 'b2', weight: 1 }), el({ id: 'b3', weight: 1 })) }));
  let differs = false;
  for (let i = 0; i < count; i++) {
    if (EL.emitterIndexForIndex(res2.emitters, i, texSize) !== values[i]) differs = true;
  }
  check('T9 a weight edit changes the live assignment somewhere (snapshot vs live are distinguishable)', differs);
  check('T9 tag frag carries the assignment as data (spawn-order G channel), gated on the birth signal',
    typeof SA.AUX_BIRTH_TAG_FRAG === 'string'
    && SA.AUX_BIRTH_TAG_FRAG.includes('texture2D(uSpawnOrderTex, vUv).g')
    && SA.AUX_BIRTH_TAG_FRAG.includes('uAgeEnabled && age < uDelta * 0.75')
    && SA.AUX_BIRTH_TAG_FRAG.includes('texture2D(uPrevBirthTagTex, vUv).r'));
  const filtered = SA.buildAuxEventGlsl({ fromFilter: true });
  check('T9 filter reads the tag texture and never re-evaluates an assignment hash in GLSL',
    filtered.includes('uniform sampler2D uMainBirthTagTex;')
    && filtered.includes('if (uAuxFromBirth > -0.5 && abs(texture2D(uMainBirthTagTex, srcUv).r - uAuxFromBirth) > 0.5) continue;')
    && !filtered.includes('dmHash') && !filtered.includes('emitterHash'));
  check('T9 filter text is absent without the option',
    !SA.buildAuxEventGlsl({}).includes('uMainBirthTagTex'));
}

// ── T10. tag writers: bake / respawn update / restore ──────────
{
  const runtime = read('components/useGpgpuRuntime.ts');
  const passes = read('components/gpgpuSimulationPasses.ts');
  const scene = read('components/sceneGpgpuSystem.tsx');
  const assets = read('components/useGpgpuSimulationAssets.ts');
  check('T10 runtime owns the tag ping-pong targets (create / bake-init / restore / expose)',
    (runtime.split('birthTagRtRef').length - 1) >= 4);
  check('T10 bake seeds the tag targets from emitterAssignmentValues',
    runtime.includes('birthTagData') && runtime.includes('emitterAssignmentValues('));
  check('T10 the tag update pass is exported by the passes module and called by the scene before the Aux passes',
    passes.includes('export function runAuxBirthTagUpdate')
    && scene.includes('runAuxBirthTagUpdate(')
    && scene.indexOf('runAuxBirthTagUpdate(') < scene.indexOf('runAuxSimulationPasses({'));
  check('T10 the update reads the same frame-start position texture the Aux passes read',
    passes.includes('mainPosTex') && passes.includes('uPrevBirthTagTex'));
  check('T10 the tag material is built in the assets hook from AUX_BIRTH_TAG_FRAG',
    assets.includes('auxBirthTagMat') && assets.includes('AUX_BIRTH_TAG_FRAG'));
  check('T10 level-1 passes bind the current tag texture (guarded uniform fill)',
    passes.includes('mainBirthTagTex') && passes.includes('uMainBirthTagTex'));
}

// ── T11. D8 duplicate from-target ──────────────────────────────
{
  check('T11 duplicated birth id as from target => spawn-from-duplicate-target, referencing element inactive',
    isDeepStrictEqual(kinds([el({ id: 'x' }), el({ id: 'x' }), el({ id: 's', spawn: sp({ from: 'x' }) })]),
      ['2:spawn-from-duplicate-target'])
    && plan([el({ id: 'x' }), el({ id: 'x' }), el({ id: 's', spawn: sp({ from: 'x' }) })]).levels.length === 0);
  check('T11 duplicated spawn id as from target => spawn-from-duplicate-target',
    isDeepStrictEqual(kinds([el({ id: 's', spawn: sp() }), el({ id: 's', spawn: sp({ from: 's' }) })]),
      ['1:spawn-from-duplicate-target']));
  check('T11 duplicate-free validation output unchanged (U3-6a expectations)',
    isDeepStrictEqual(kinds([el({ id: 'a', spawn: sp() }), el({ id: 'b', spawn: sp({ from: 'a' }) })]), [])
    && isDeepStrictEqual(kinds([el({ id: 'birth' })]), [])
    && isDeepStrictEqual(kinds([el({ id: 'a', spawn: sp() }), el({ id: 'z', spawn: sp() })]), ['1:spawn-topology-unsupported']));
  const elSrc = read('lib/gpgpuEmitterList.ts');
  check('T11 the kind union carries all 8 kinds',
    ['unknown-spawn-source', 'spawn-cycle', 'spawn-depth-exceeded', 'spawn-levels-exceeded',
      'spawn-topology-unsupported', 'spawn-from-element-unsupported', 'spawn-rulespawn-not-level1',
      'spawn-from-duplicate-target'].every((k) => elSrc.includes(`'${k}'`)));
}

// ── T12. mixed list: variant stands, point stays exact ─────────
{
  if (hasFP) {
    const c = cfg({
      gpgpuEmitters: list(
        el({ id: 's1', spawn: sp(), scale: 0, pos: [0, 0, 0] }),
        el({ id: 's2', spawn: sp({ from: 's1' }), scale: 2, pos: [3, 0, 0] }),
      ),
    });
    check('T12 mixed chain: level 1 point (no variant), chain non-point (variant stands)',
      FP.auxFullPlacementLevel1Active(c) === false && FP.auxFullPlacementChainActive(c) === true);
    const eff = EL.effectiveEmitterElement(parsed(el({ spawn: sp(), shape: 'sphere', scale: 0, pos: [0, 0, 0] })), 0);
    const placed = FP.auxFullPlacementPosition({
      parentPos: [7, 8, 9], parentVel: [1, 2, 3], element: eff,
      draws: [0.3, 0.4, 0.5, 0.6], radius: 100, lightPos: { x: 5, y: 6, z: 7 },
    });
    check('T12 a point element lands EXACTLY on the parent position (strict equality)',
      isDeepStrictEqual(placed, [7, 8, 9]));
    const pl = FP.auxLevelPlacement(cfg({
      gpgpuEmitters: list(el({ id: 's', spawn: sp(), shape: 'box', scale: 2, pos: [3, 0, 0] })),
    }), 1);
    check('T12 per-level placement supply: shape id / pos / rot*scale of the effective element',
      pl !== null && pl.shapeId === GS.EMIT_SHAPE_IDS.box && isDeepStrictEqual(pl.pos, [3, 0, 0])
      && vecNear(pl.rotScale, GE.emitterRotScaleElements({ posX: 3, posY: 0, posZ: 0, rotX: 0, rotY: 0, rotZ: 0, scale: 2 })));
    check('T12 no plan level => no placement supply',
      FP.auxLevelPlacement(cfg({}), 1) === null && FP.auxLevelPlacement(cfg({}), 2) === null);
  } else {
    check('T12 placement predicates present', false);
  }
}

// ── T13. dimensions / cost ─────────────────────────────────────
{
  const src = read('components/gpgpuShaderAux.ts');
  const lines128 = src.split('\n').filter((l) => l.includes('128.0')).length;
  const tokens128 = (src.match(/128\.0/g) ?? []).length;
  check('T13 AUX_TEX_SIZE = 128', SA.AUX_TEX_SIZE === 128);
  check(`T13 128.0 recount: 11 lines / 33 tokens (measured ${lines128} lines / ${tokens128} tokens)`,
    lines128 === 11 && tokens128 === 33);
  check('T13 the tag frag introduces no new 128.0 literal',
    typeof SA.AUX_BIRTH_TAG_FRAG === 'string' && !SA.AUX_BIRTH_TAG_FRAG.includes('128.0'));
  check('T13 tag cost = 2 targets x texSize^2 x RGBA32F 16 bytes (256 -> 2 MiB)',
    hasFP && typeof FP.auxBirthTagBytes === 'function' && FP.auxBirthTagBytes(256) === 2 * 256 * 256 * 16
    && AC.AUX_LEVEL_TEXEL_BYTES === 16);
}

// ── T14. variant combinations share one event chunk ────────────
{
  const combos = [
    {}, { emit: true }, { sdfSplash: true }, { ruleSpawn: true }, { trail: true },
    { fullPlacement: true }, { fromFilter: true }, { fullPlacement: true, fromFilter: true },
    { emit: true, fullPlacement: true }, { sdfSplash: true, fullPlacement: true, fromFilter: true },
    { ruleSpawn: true, fullPlacement: true, fromFilter: true }, { trail: true, fullPlacement: true, fromFilter: true },
    { emit: true, sdfSplash: true, ruleSpawn: true, trail: true, fullPlacement: true, fromFilter: true },
  ];
  let shared = true;
  for (const opts of combos) {
    const chunk = SA.buildAuxEventGlsl(opts);
    if (!SA.buildAuxVelFrag(opts).includes(chunk)) shared = false;
    if (!SA.buildAuxPosFrag(opts).includes(chunk)) shared = false;
  }
  check('T14 vel / pos frags embed the identical event chunk for every legal combination', shared);
  let captureOk = true;
  for (const opts of combos) {
    const inh = SA.buildAuxInheritFrag(opts);
    const lin = SA.buildAuxLineageFrag(opts);
    const seed = SA.buildAuxRepSeedFrag(opts);
    for (const frag of [inh, lin, seed]) {
      if (!frag.includes('vec4 findAuxEvent(')) captureOk = false;
      if (opts.fullPlacement && !frag.includes('gAuxSpawnSrcUv = srcUv; return vec4(auxPlaceChild(mPos.xyz,')) captureOk = false;
      if (!opts.fullPlacement && !frag.includes('gAuxSpawnSrcUv = srcUv; return vec4(mPos.xyz, 1.0);')) captureOk = false;
    }
  }
  check('T14 inherit / lineage / repSeed re-evaluate the same chunk with the source capture on every return form', captureOk);
  let chainShared = true;
  for (const opts of [{}, { emit: true }, { fullPlacement: true }, { emit: true, fullPlacement: true }]) {
    const chunk = SA.buildAuxChainEventGlsl(opts);
    if (!SA.buildAuxChainVelFrag(opts).includes(chunk)) chainShared = false;
    if (!SA.buildAuxChainPosFrag(opts).includes(chunk)) chainShared = false;
    const inh = SA.buildAuxInheritFrag({ chain: true, ...opts });
    if (!inh.includes('vec4 findAuxChainEvent(')) chainShared = false;
    if (opts.fullPlacement && !inh.includes('gAuxSpawnSrcUv = srcUv; return vec4(auxChainPlaceChild(mPos.xyz,')) chainShared = false;
  }
  check('T14 chain vel / pos frags embed the identical chain chunk; chain capture follows placed returns', chainShared);
}

// ── T15. fixed point 5: born children are not re-placed ────────
{
  if (hasFP) {
    const eff = EL.effectiveEmitterElement(parsed(el({ shape: 'box', pos: [10, 0, 0], rot: [0, 0, 90], scale: 2 })), 0);
    const args = {
      parentPos: [1000, 2000, 3000], parentVel: [0, 5, 0], element: eff,
      draws: [0.1, 0.75, 0.25, 0.6], radius: 100, lightPos: null,
    };
    const atBirth = FP.auxFullPlacementPosition(args);
    check('T15 placement is a pure function of the birth frame parent state (same inputs, same output)',
      isDeepStrictEqual(FP.auxFullPlacementPosition(args), atBirth));
    // two arms: parent moves after the birth vs stays — the
    // already-born child's placement (computed at birth) is the
    // birth value in both arms; only a NEW placement reads the
    // moved parent.
    const afterMove = FP.auxFullPlacementPosition({ ...args, parentPos: [0, 0, 0], parentVel: [9, 9, 9] });
    check('T15 a later parent state changes only later births (birth value unchanged, new value differs)',
      isDeepStrictEqual(atBirth, [890, 2100, 2960]) && !isDeepStrictEqual(afterMove, atBirth));
  } else {
    check('T15 placement module present', false);
  }
  check('T15 the placement chunk reads only the frame-start main textures (no Aux pool feedback)',
    typeof SA.AUX_PLACE_GLSL === 'string'
    && SA.AUX_PLACE_GLSL.includes('texture2D(uMainVelTex, srcUv)')
    && !SA.AUX_PLACE_GLSL.includes('uAuxPosTex') && !SA.AUX_PLACE_GLSL.includes('uAuxVelTex'));
  check('T15 the position pass applies the event position only on the spawn frame (age >= life branch)',
    SA.AUX_POS_FRAG.indexOf('if (age >= life)') >= 0
    && SA.AUX_POS_FRAG.indexOf('if (age >= life)') < SA.AUX_POS_FRAG.indexOf('findAuxEvent(auxIdx'));
}

// ── T16. fixed point 8: world forces are not re-rotated ────────
{
  check('T16 the placement text carries no gravity / force term',
    typeof SA.AUX_PLACE_GLSL === 'string' && !SA.AUX_PLACE_GLSL.includes('uGravity') && !SA.AUX_PLACE_GLSL.includes('9.8'));
  check('T16 the velocity pass gravity line stays the stock world-space line in the placement variant',
    SA.buildAuxVelFrag({ fullPlacement: true }).includes('vel.y -= uGravity * uDelta * 9.8 * 0.35 * uAuxGravityScale;')
    && SA.buildAuxChainVelFrag({ fullPlacement: true }).includes('vel.y -= uGravity * uDelta * 9.8 * 0.35 * uAuxGravityScale;'));
  check('T16 chain velocity law untouched: chain placement variant minus placement text = stock chain chunk',
    stripPlaceC(SA.buildAuxChainEventGlsl({ fullPlacement: true, emit: true }))
      === SA.buildAuxChainEventGlsl({ emit: true }));
}

console.log(failures === 0 ? `\nALL PASS (${checks} checks)` : `\n${failures} FAILURES of ${checks} checks`);
process.exit(failures === 0 ? 0 : 1);

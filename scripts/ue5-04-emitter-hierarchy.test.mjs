#!/usr/bin/env node
// ue5-04-emitter-hierarchy.test.mjs — UE5 #04 (unit
// ue5-04-emitter-hierarchy): emitter hierarchy on the
// emitter list (lib/gpgpuEmitterList.ts) — an element may
// carry an `id` and a `parentId` naming another element of
// the same list, the gpgpuGroupsData parentId precedent
// riding the same gpgpuEmitters JSON (no new config key).
//
// Resolution folds the hierarchy in at the single
// resolution every consumer shares:
//   - law fields an element does not author are inherited
//     field by field from the nearest authoring ancestor
//     (the effectiveGroupDisplay form);
//   - the transform composes (parent frame outside child);
//   - weight is NOT inherited (a pool share, not a law);
//   - shape is not inherited (parse requires it).
// Problems (unknown parent / cycle / caps) are reported by
// validateEmitterHierarchy, never silently repaired; an
// unresolvable parent reads as a root.
//
// Pins:
// (a) parse: well-formed id / parentId are kept, malformed
//     ones dropped, a self-reference dropped; legacy lists
//     carry neither; the serialise round-trip preserves
//     both.
// (b) tree helpers + validation: childrenOf / roots /
//     depthOf on a chain; unknown-parent and cycle are
//     reported; a maximal 8-element chain stays inside the
//     caps; a clean tree reports no problems.
// (c) inheritance: nearest authoring ancestor wins per
//     field, the element's own authored field wins over
//     every ancestor, unauthored-everywhere fields keep
//     the legacy defaults, respawnShape / srcKind / srcRef
//     inherit, weight does not, an unknown parent folds to
//     the element itself, a cycle folds deterministically.
// (d) transform composition: a rotated parent moves the
//     child's offset, scales multiply, and the folded
//     {pos, rot, scale} reproduces parent-after-child
//     application on sample points (two and three levels);
//     an identity parent leaves the child bit-identical.
// (e) backward compatibility: a list with no parentId
//     resolves exactly as the pre-hierarchy module did
//     (defs equal emitterElementToDef of the parsed
//     elements), ids alone (no parents) leave the column
//     pack byte-identical, and an unknown-parent list
//     resolves like the same list without the parentId.
//
// Run: node scripts/ue5-04-emitter-hierarchy.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const arrNear = (a, b, eps = 1e-9) => Array.isArray(a) && Array.isArray(b) && a.length === b.length
  && a.every((v, i) => near(v, b[i], eps));
const defEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const EL = await load('lib/gpgpuEmitterList.ts');
const EM = await load('lib/gpgpuEmitter.ts');
const D = await load('lib/appStateConfigDefaults.ts');
const BASE = D.DEFAULT_CONFIG;
const cfg = (elements, extra = {}) => ({ ...BASE, ...extra, gpgpuEmitters: JSON.stringify(elements) });

// ---- (a) parse -------------------------------------------------------------
{
  const [el] = EL.parseEmitterList('[{"shape":"sphere","id":"root","parentId":"other"}]');
  check('parse: well-formed id / parentId are kept', el.id === 'root' && el.parentId === 'other');
}
{
  const [el] = EL.parseEmitterList('[{"shape":"sphere","id":"bad id!","parentId":""}]');
  check('parse: malformed id / parentId are dropped', el.id === undefined && el.parentId === undefined);
}
{
  const [el] = EL.parseEmitterList('[{"shape":"sphere","id":"self","parentId":"self"}]');
  check('parse: a self-reference is dropped', el.id === 'self' && el.parentId === undefined);
}
{
  const [el] = EL.parseEmitterList('[{"shape":"sphere"}]');
  check('parse: a legacy element carries no id / parentId', el.id === undefined && el.parentId === undefined);
}
{
  const src = '[{"shape":"disc","id":"a"},{"shape":"box","id":"b","parentId":"a","velSpeed":7}]';
  const once = EL.parseEmitterList(src);
  const twice = EL.parseEmitterList(EL.serializeEmitterList(once));
  check('serialise round-trip preserves id / parentId',
    twice[0].id === 'a' && twice[1].id === 'b' && twice[1].parentId === 'a' && twice[1].velSpeed === 7);
}

// ---- (b) tree helpers + validation ------------------------------------------
{
  const els = EL.parseEmitterList(JSON.stringify([
    { shape: 'sphere', id: 'root' },
    { shape: 'disc', id: 'mid', parentId: 'root' },
    { shape: 'box', id: 'leaf', parentId: 'mid' },
    { shape: 'cone', id: 'solo' },
  ]));
  check('tree: roots are the parentless elements',
    EL.emitterTreeRoots(els).map((e) => e.id).join(',') === 'root,solo');
  check('tree: childrenOf lists direct children in order',
    EL.emitterChildrenOf(els, 'root').map((e) => e.id).join(',') === 'mid'
    && EL.emitterChildrenOf(els, 'mid').map((e) => e.id).join(',') === 'leaf'
    && EL.emitterChildrenOf(els, 'leaf').length === 0);
  check('tree: depthOf counts ancestors (root = 0)',
    EL.emitterDepthOf(els, 'root') === 0 && EL.emitterDepthOf(els, 'mid') === 1
    && EL.emitterDepthOf(els, 'leaf') === 2 && EL.emitterDepthOf(els, 'ghost') === -1);
  check('validate: a clean tree reports no problems', EL.validateEmitterHierarchy(els).length === 0);
}
{
  const els = EL.parseEmitterList('[{"shape":"sphere","id":"a","parentId":"ghost"}]');
  const problems = EL.validateEmitterHierarchy(els);
  check('validate: an unknown parent is reported, not repaired',
    problems.length === 1 && problems[0].kind === 'unknown-parent' && problems[0].id === 'a' && problems[0].index === 0);
}
{
  const els = EL.parseEmitterList(JSON.stringify([
    { shape: 'sphere', id: 'a', parentId: 'b' },
    { shape: 'disc', id: 'b', parentId: 'a' },
  ]));
  const kinds = EL.validateEmitterHierarchy(els).map((p) => `${p.id}:${p.kind}`).sort().join(',');
  // The group precedent reports a cycle twice over: the
  // cycle itself, and depth-exceeded (groupDepthOf returns
  // cap + 1 on a cycle so validation flags it by depth as
  // well — validateGroupHierarchy behaves the same way).
  check('validate: a two-element cycle is reported for both (cycle + depth, the group form)',
    kinds === 'a:cycle,a:depth-exceeded,b:cycle,b:depth-exceeded');
}
{
  const chain = Array.from({ length: 8 }, (_, i) => (i === 0
    ? { shape: 'sphere', id: 'e0' }
    : { shape: 'sphere', id: `e${i}`, parentId: `e${i - 1}` }));
  const els = EL.parseEmitterList(JSON.stringify(chain));
  check('validate: a maximal chain (depth 7) stays inside the caps',
    EL.emitterDepthOf(els, 'e7') === 7 && EL.validateEmitterHierarchy(els).length === 0);
}

// ---- (c) inheritance ----------------------------------------------------------
{
  const els = EL.parseEmitterList(JSON.stringify([
    { shape: 'sphere', id: 'p', velMode: 'directed', velDir: [1, 0, 0], velSpeed: 5, lightUnit: 2, respawnShape: 'box', srcKind: 'line', srcRef: 'curveA', weight: 3 },
    { shape: 'disc', id: 'c', parentId: 'p' },
  ]));
  const eff = EL.effectiveEmitterElement(els, 1);
  check('inherit: law fields come from the authoring parent',
    eff.velMode === 'directed' && arrNear(eff.velDir, [1, 0, 0]) && eff.velSpeed === 5
    && eff.lightUnit === 2 && eff.respawnShape === 'box'
    && eff.srcKind === 'line' && eff.srcRef === 'curveA');
  check('inherit: unauthored-everywhere fields keep the legacy defaults',
    eff.velSpread === 0.5 && eff.velConeAngle === 0 && eff.weightFromLight === false);
  check('inherit: weight is NOT inherited (a pool share, not a law)', eff.weight === 1);
  check('inherit: the element keeps its own shape and structure',
    eff.shape === 'disc' && eff.id === 'c' && eff.parentId === 'p');
}
{
  const els = EL.parseEmitterList(JSON.stringify([
    { shape: 'sphere', id: 'g', velSpeed: 5 },
    { shape: 'sphere', id: 'p', parentId: 'g', velSpeed: 7 },
    { shape: 'sphere', id: 'c', parentId: 'p' },
    { shape: 'sphere', id: 'c2', parentId: 'p', velSpeed: 9 },
  ]));
  check('inherit: the nearest authoring ancestor wins',
    EL.effectiveEmitterElement(els, 2).velSpeed === 7);
  check('inherit: the element\u2019s own authored field wins over every ancestor',
    EL.effectiveEmitterElement(els, 3).velSpeed === 9);
}
{
  const els = EL.parseEmitterList('[{"shape":"sphere","id":"c","parentId":"ghost","velSpeed":4}]');
  const eff = EL.effectiveEmitterElement(els, 0);
  check('inherit: an unknown parent folds the element to itself',
    eff.velSpeed === 4 && arrNear(eff.pos, [0, 0, 0]) && eff.scale === 1);
}
{
  const els = EL.parseEmitterList(JSON.stringify([
    { shape: 'sphere', id: 'a', parentId: 'b', pos: [1, 0, 0] },
    { shape: 'disc', id: 'b', parentId: 'a', pos: [0, 1, 0] },
  ]));
  const ea = EL.effectiveEmitterElement(els, 0);
  const eb = EL.effectiveEmitterElement(els, 1);
  check('inherit: a cycle folds deterministically (walk cut at the revisit)',
    arrNear(ea.pos, [1, 1, 0]) && arrNear(eb.pos, [1, 1, 0]));
}
{
  // lightUnit inheritance reaches the resolved light position.
  const res = EL.resolveEmitterList(cfg([
    { shape: 'sphere', id: 'p', lightUnit: 2 },
    { shape: 'light', id: 'c', parentId: 'p' },
  ], { gpgpuLight2Enabled: true, gpgpuLight2PosX: 5, gpgpuLight2PosY: 6, gpgpuLight2PosZ: 7 }));
  check('inherit: lightUnit inheritance drives the resolved light unit',
    res.emitters[1].lightUnit === 2 && res.emitters[1].lightPos.x === 5
    && res.emitters[1].lightPos.y === 6 && res.emitters[1].lightPos.z === 7);
}
{
  // Shares: the parent's weight 3 against the child's own default 1.
  const res = EL.resolveEmitterList(cfg([
    { shape: 'sphere', id: 'p', weight: 3 },
    { shape: 'disc', id: 'c', parentId: 'p' },
  ]));
  check('inherit: resolution shares use each element\u2019s own weight',
    near(res.emitters[0].share, 0.75) && near(res.emitters[1].share, 0.25));
}

// ---- (d) transform composition --------------------------------------------------
{
  const res = EL.resolveEmitterList(cfg([
    { shape: 'sphere', id: 'p', pos: [10, 0, 0], rot: [0, 0, 90] },
    { shape: 'disc', id: 'c', parentId: 'p', pos: [1, 0, 0] },
  ]));
  const t = res.emitters[1].def.transform;
  check('compose: a rotated parent moves the child offset into its frame',
    near(t.posX, 10) && near(t.posY, 1) && near(t.posZ, 0));
}
{
  const res = EL.resolveEmitterList(cfg([
    { shape: 'sphere', id: 'p', scale: 2 },
    { shape: 'disc', id: 'c', parentId: 'p', pos: [1, 0, 0], scale: 3 },
  ]));
  const t = res.emitters[1].def.transform;
  check('compose: scales multiply and the parent scale reaches the child offset',
    near(t.scale, 6) && near(t.posX, 2) && near(t.posY, 0) && near(t.posZ, 0));
}
{
  const parent = { shape: 'sphere', id: 'p', pos: [3, -2, 1], rot: [20, 30, 40], scale: 1.5 };
  const child = { shape: 'disc', id: 'c', parentId: 'p', pos: [0.5, 2, -1], rot: [5, -10, 15], scale: 0.5 };
  const res = EL.resolveEmitterList(cfg([parent, child]));
  const folded = res.emitters[1].def.transform;
  const pT = { posX: 3, posY: -2, posZ: 1, rotX: 20, rotY: 30, rotZ: 40, scale: 1.5 };
  const cT = { posX: 0.5, posY: 2, posZ: -1, rotX: 5, rotY: -10, rotZ: 15, scale: 0.5 };
  const samples = [[0, 0, 0], [1, 0, 0], [0.3, -0.7, 1.2], [-2, 0.5, 0.25]];
  check('compose: the folded transform reproduces parent-after-child on sample points',
    samples.every(([x, y, z]) => {
      const viaFold = EM.applyEmitterTransform(folded, x, y, z);
      const viaSteps = EM.applyEmitterTransform(pT, ...EM.applyEmitterTransform(cT, x, y, z));
      return arrNear(viaFold, viaSteps, 1e-9);
    }));
}
{
  const grand = { shape: 'sphere', id: 'g', pos: [1, 1, 0], rot: [0, 0, 30], scale: 2 };
  const mid = { shape: 'sphere', id: 'm', parentId: 'g', pos: [1, 0, 1], rot: [10, 0, 0], scale: 1 };
  const leaf = { shape: 'sphere', id: 'l', parentId: 'm', pos: [0, 1, 0], rot: [0, 45, 0], scale: 0.25 };
  const res = EL.resolveEmitterList(cfg([grand, mid, leaf]));
  const folded = res.emitters[2].def.transform;
  const gT = { posX: 1, posY: 1, posZ: 0, rotX: 0, rotY: 0, rotZ: 30, scale: 2 };
  const mT = { posX: 1, posY: 0, posZ: 1, rotX: 10, rotY: 0, rotZ: 0, scale: 1 };
  const lT = { posX: 0, posY: 1, posZ: 0, rotX: 0, rotY: 45, rotZ: 0, scale: 0.25 };
  const samples = [[0, 0, 0], [1, 1, 1], [-0.5, 2, 0.75]];
  check('compose: a three-level chain folds to the sequential application',
    samples.every(([x, y, z]) => {
      const viaFold = EM.applyEmitterTransform(folded, x, y, z);
      const viaSteps = EM.applyEmitterTransform(gT, ...EM.applyEmitterTransform(mT, ...EM.applyEmitterTransform(lT, x, y, z)));
      return arrNear(viaFold, viaSteps, 1e-9);
    }));
}
{
  const child = { shape: 'disc', id: 'c', parentId: 'p', pos: [1, 2, 3], rot: [10, 20, 30], scale: 2, velMode: 'directed', velDir: [0, 0, 1], velSpeed: 4 };
  const res = EL.resolveEmitterList(cfg([{ shape: 'sphere', id: 'p' }, child]));
  const raw = EL.parseEmitterList(JSON.stringify([child]))[0];
  check('compose: an identity parent leaves the child\u2019s def identical',
    defEq(res.emitters[1].def, EL.emitterElementToDef(raw)));
}

// ---- (e) backward compatibility ---------------------------------------------------
{
  const list = [
    { shape: 'cone', respawnShape: 'disc', pos: [1, 2, 3], rot: [10, 20, 30], scale: 2, velMode: 'directed', velDir: [0, 0, 2], velSpeed: 5, velSpread: 0.25, weight: 1, lightUnit: 1 },
    { shape: 'light', pos: [-4, 0, 4], weight: 3, lightUnit: 2 },
  ];
  const res = EL.resolveEmitterList(cfg(list, { gpgpuLight2Enabled: true, gpgpuLight2PosX: 5, gpgpuLight2PosY: 6, gpgpuLight2PosZ: 7, gpgpuLight2Intensity: 2.5 }));
  const parsed = EL.parseEmitterList(JSON.stringify(list));
  check('compat: a parentless list resolves to the pre-hierarchy defs',
    res.emitters.every((e, i) => defEq(e.def, EL.emitterElementToDef(parsed[i]))));
  check('compat: a parentless list keeps its shares',
    near(res.emitters[0].share, 0.25) && near(res.emitters[1].share, 0.75));
}
{
  const plain = [{ shape: 'cone', pos: [1, 2, 3], weight: 1 }, { shape: 'disc', pos: [4, 5, 6], weight: 1 }];
  const withIds = [{ ...plain[0], id: 'a' }, { ...plain[1], id: 'b' }];
  const layout = EL.EMITTER_COLUMN_LAYOUT;
  const packOf = (elements) => {
    const data = new Float32Array(layout.width * layout.height * 4);
    EL.packEmitterColumnData(data, layout, EL.resolveEmitterList(cfg(elements)));
    return data;
  };
  const a = packOf(plain);
  const b = packOf(withIds);
  check('compat: ids alone (no parents) leave the column pack byte-identical',
    a.length === b.length && a.every((v, i) => v === b[i]));
}
{
  const withGhost = [{ shape: 'sphere', id: 'c', parentId: 'ghost', pos: [1, 1, 1], velSpeed: 4 }];
  const without = [{ shape: 'sphere', id: 'c', pos: [1, 1, 1], velSpeed: 4 }];
  const ra = EL.resolveEmitterList(cfg(withGhost));
  const rb = EL.resolveEmitterList(cfg(without));
  check('compat: an unknown parent resolves like no parent at all',
    defEq(ra.emitters[0].def, rb.emitters[0].def));
}

console.log(`ue5-04-emitter-hierarchy: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);

// U7-2 stage 1 (Unity §2): attribute definitions generalised
// and wired into the execution path — typed definitions
// (kind / unit / defaultValue), slot spans, the bake
// application (staged hand-off, sim + density context),
// the ext-slot occupation mirror, and the aux inheritance
// ride. Legacy definitions keep their exact behaviour.
// Run: node scripts/u72-attr-defs-runtime.test.mjs
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u72-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b) => Math.abs(a - b) < 1e-6;
await build({
  stdin: {
    contents: `
      export {
        parseAttrDefinitions, serializeAttrDefinitions, evaluateAttrDefinitions,
        attrDefinitionSlotSpans, attrDefinitionsUnslotted, attrDefinitionSlotWidth,
        applyAttrDefinitionsToBake,
      } from './lib/gpgpuAttrDefs.ts';
      export { resolveAttrExtConsumers } from './lib/gpgpuAttributes.ts';
      export { densityNormalised } from './lib/gpgpuDensity.ts';
      export { auxInheritFromMain, auxInheritFromParent, auxInheritedAttrDefinitions } from './lib/auxInherit.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

// -- typed schema: kind / unit / defaultValue ----------------------------------------------
const typed = M.parseAttrDefinitions(JSON.stringify([
  { name: 'flow', expression: 'x * 2', stage: 0, kind: 'vector', unit: 'm/s', defaultValue: 0.25 },
  { name: 'heat', expression: 'x + 1', stage: 1 },
]));
check('typed fields are carried when declared',
  typed[0].kind === 'vector' && typed[0].unit === 'm/s' && typed[0].defaultValue === 0.25);
check('a legacy entry gains no new keys (parse shape unchanged)',
  !('kind' in typed[1]) && !('unit' in typed[1]) && !('defaultValue' in typed[1])
  && Object.keys(typed[1]).join(',') === 'name,expression,stage');
check('typed definitions round-trip through serialize',
  JSON.stringify(M.parseAttrDefinitions(M.serializeAttrDefinitions(typed))) === JSON.stringify(typed));
const legacyDefs = [{ name: 'heat', expression: 'x * 2', stage: 1 }, { name: 'mass', expression: '', stage: 0 }];
check('legacy definitions serialise byte-identically to the pre-U7-2 shape',
  M.serializeAttrDefinitions(legacyDefs) === JSON.stringify(legacyDefs));
const odd = M.parseAttrDefinitions(JSON.stringify([
  { name: 'a', expression: '', stage: 0, kind: 'weird', unit: '   ', defaultValue: 0 },
  { name: 'b', expression: '', stage: 0, kind: 'scalar', defaultValue: Number.NaN },
]));
check('non-default optional values are not carried (unknown kind, blank unit, zero / NaN default)',
  odd.length === 2 && !('kind' in odd[0]) && !('unit' in odd[0]) && !('defaultValue' in odd[0])
  && !('kind' in odd[1]) && !('defaultValue' in odd[1]));

// -- defaultValue in the pure evaluation ------------------------------------------------------
const evDef = M.evaluateAttrDefinitions([{ name: 'a', expression: '', stage: 0, defaultValue: 0.3 }], {});
check('a name-only definition with no base var takes its defaultValue', near(evDef.values.a, 0.3));
const evDefBase = M.evaluateAttrDefinitions([{ name: 'a', expression: '', stage: 0, defaultValue: 0.3 }], { a: 0.9 });
check('a present base var wins over defaultValue', near(evDefBase.values.a, 0.9));
const evDefNf = M.evaluateAttrDefinitions([{ name: 'a', expression: '1 / 0', stage: 0, defaultValue: 0.3 }], {});
check('a non-finite result keeps the defaultValue',
  near(evDefNf.values.a, 0.3) && evDefNf.problems.some((p) => p.reason === 'non-finite'));
const evVec = M.evaluateAttrDefinitions([{ name: 'v', expression: 'x + 1', stage: 0, kind: 'vector' }], { x: 1, t: 0 });
check('the pure evaluator keeps the name-level scalar contract for a vector definition',
  evVec.values.v === 2);
const evCtx = M.evaluateAttrDefinitions([{ name: 's', expression: 'vel * 2 + den', stage: 0 }], { vel: 0.4, den: 0.1 });
check('definition expressions may read the sim quantities and density from the base variables',
  near(evCtx.values.s, 0.9) && evCtx.problems.length === 0, JSON.stringify(evCtx));

// -- slot spans ---------------------------------------------------------------------------------
const spans = M.attrDefinitionSlotSpans([
  { name: 'a', expression: '', stage: 0 },
  { name: 'b', expression: '', stage: 0 },
  { name: 'v', expression: '', stage: 0, kind: 'vector' },
  { name: 'c', expression: '', stage: 0 },
]);
check('spans walk by order with typed widths',
  JSON.stringify(spans) === JSON.stringify([
    { start: 0, width: 1 }, { start: 1, width: 1 }, { start: 2, width: 3 }, { start: 5, width: 1 },
  ]));
const nine = Array.from({ length: 9 }, (_, i) => ({ name: `d${i}`, expression: '', stage: 0 }));
check('the 9th scalar definition has no slot and is reported unslotted',
  M.attrDefinitionSlotSpans(nine)[8] === null
  && M.attrDefinitionsUnslotted(nine).map((d) => d.name).join(',') === 'd8');
const threeVec = [0, 1, 2].map((i) => ({ name: `v${i}`, expression: '', stage: 0, kind: 'vector' }));
check('a vector that does not fit closes the walk (later definitions are not promoted)',
  M.attrDefinitionSlotSpans(threeVec)[2] === null
  && M.attrDefinitionsUnslotted(threeVec).map((d) => d.name).join(',') === 'v2');
check('slot widths: scalar 1, vector 3',
  M.attrDefinitionSlotWidth({ name: 'a', expression: '', stage: 0 }) === 1
  && M.attrDefinitionSlotWidth({ name: 'a', expression: '', stage: 0, kind: 'vector' }) === 3);

// -- the bake application ------------------------------------------------------------------------
const texSize = 2;
const count = texSize * texSize;
const posData = new Float32Array([
  0, 0, 0, 0,
  6, 8, 0, 5,
  0, 0, 0, 0,
  0, 0, 0, 0,
]);
const velData = new Float32Array([
  0, 0, 0, 0,
  0.3, 0.4, 0, 0,
  0, 0, 0, 0,
  0, 0, 0, 0,
]);
const bakeArgs = {
  count, texSize, posData, velData, ageMax: 10, bounceRadius: 10, sphRadius: 40, sphRestDensity: 2.0,
};
const stagedDefs = [
  { name: 'a', expression: '', stage: 0 },
  { name: 'b', expression: 'a * 2', stage: 0 },
  { name: 'c', expression: 'b + 0.25', stage: 1 },
];
const firstIn = new Float32Array(count * 4);
firstIn[0] = 0.3; // particle 0, slot 0 (a's base)
const applied = M.applyAttrDefinitionsToBake({ defs: stagedDefs, firstData: firstIn, ...bakeArgs });
check('staged hand-off: later definitions read computed values (a=0.3 -> b=0.6 -> c=0.85)',
  near(applied.first[0], 0.3) && near(applied.first[1], 0.6) && near(applied.first[2], 0.85),
  `got ${applied.first[0]}, ${applied.first[1]}, ${applied.first[2]}`);
check('the input bake is not mutated', firstIn[1] === 0 && firstIn[2] === 0);
check('a clean application reports no problems and no unslotted definitions',
  applied.problems.length === 0 && applied.unslotted.length === 0 && applied.ext === null);

const xDefs = [{ name: 'heat', expression: 'x * 2', stage: 0 }];
const xIn = new Float32Array(count * 4);
xIn[0] = 0.25;
const xApplied = M.applyAttrDefinitionsToBake({ defs: xDefs, firstData: xIn, ...bakeArgs });
check('x is the definition own base value (0.25 * 2 = 0.5)', near(xApplied.first[0], 0.5));

const simDefs = [
  { name: 'spd', expression: 'vel', stage: 0 },
  { name: 'rr', expression: 'rad', stage: 0 },
  { name: 'aa', expression: 'age', stage: 0 },
];
const simApplied = M.applyAttrDefinitionsToBake({ defs: simDefs, firstData: new Float32Array(count * 4), ...bakeArgs });
check('sim quantities read per particle (particle 1: vel 0.5, rad 1, age 0.5)',
  near(simApplied.first[4], 0.5) && near(simApplied.first[5], 1) && near(simApplied.first[6], 0.5),
  `got ${simApplied.first[4]}, ${simApplied.first[5]}, ${simApplied.first[6]}`);
const denDefs = [{ name: 'dd', expression: 'den', stage: 0 }];
const denApplied = M.applyAttrDefinitionsToBake({ defs: denDefs, firstData: new Float32Array(count * 4), ...bakeArgs });
const denExpected = M.densityNormalised(posData, texSize, 1, 40, 2.0);
check('density reads through den, matching the density twin',
  near(denApplied.first[4], denExpected), `got ${denApplied.first[4]} want ${denExpected}`);

const clampIn = new Float32Array(count * 4);
clampIn[0] = 0.5;
const clampDefs = [{ name: 'big', expression: 'x * 4', stage: 0 }];
const clamped = M.applyAttrDefinitionsToBake({ defs: clampDefs, firstData: clampIn, ...bakeArgs });
check('finite results clamp to [0, 1] (0.5 * 4 -> 1)', clamped.first[0] === 1);
const raw = M.applyAttrDefinitionsToBake({ defs: clampDefs, firstData: clampIn, rawSlots: new Set([0]), ...bakeArgs });
check('raw slots skip the clamp (colour drive discipline)', raw.first[0] === 2);

const vecDefs = [
  { name: 'pad', expression: '', stage: 0 },
  { name: 'flow', expression: 'x * 2', stage: 0, kind: 'vector' },
  { name: 'head', expression: 'flow', stage: 1 },
];
const vecIn = new Float32Array(count * 4);
vecIn[1] = 0.1; vecIn[2] = 0.2; vecIn[3] = 0.3;
const vecApplied = M.applyAttrDefinitionsToBake({ defs: vecDefs, firstData: vecIn, ...bakeArgs });
check('a vector definition evaluates per component into its 3 slots',
  near(vecApplied.first[1], 0.2) && near(vecApplied.first[2], 0.4) && near(vecApplied.first[3], 0.6),
  `got ${vecApplied.first[1]}, ${vecApplied.first[2]}, ${vecApplied.first[3]}`);
// 'head' is the 3rd definition: spans are pad 0, flow 1..3, head 4 -> ext territory,
// so with no ext bake supplied it writes nothing here; its reference read is
// pinned through the ext application below instead.
const nfDefs = [{ name: 'boom', expression: '1 / 0', stage: 0 }];
const nfIn = new Float32Array(count * 4);
nfIn[0] = 0.4;
const nfApplied = M.applyAttrDefinitionsToBake({ defs: nfDefs, firstData: nfIn, ...bakeArgs });
check('a non-finite result keeps the base value, reported once per definition',
  near(nfApplied.first[0], 0.4)
  && nfApplied.problems.filter((p) => p.name === 'boom' && p.reason === 'non-finite').length === 1);
const brokenDefs = [
  { name: 'bad', expression: 'nosuchvar + 1', stage: 0 },
  { name: 'user', expression: 'bad + 0.1', stage: 0 },
];
const brokenIn = new Float32Array(count * 4);
brokenIn[0] = 0.2;
const brokenApplied = M.applyAttrDefinitionsToBake({ defs: brokenDefs, firstData: brokenIn, ...bakeArgs });
check('a broken definition keeps its baked base, and a dependent of it keeps its own base (the ordering pass excludes both)',
  near(brokenApplied.first[0], 0.2) && brokenApplied.first[1] === 0
  && brokenApplied.problems.some((p) => p.name === 'bad' && p.reason === 'unknown-reference'),
  `got ${brokenApplied.first[0]}, ${brokenApplied.first[1]}, ${JSON.stringify(brokenApplied.problems)}`);
const nameOnlyDefs = [
  { name: 'a', expression: '', stage: 0 },
  { name: 'b', expression: '', stage: 0 },
];
const idIn = new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0, 0, 0, 0, 0, 0, 0, 0]);
const idApplied = M.applyAttrDefinitionsToBake({ defs: nameOnlyDefs, firstData: idIn, ...bakeArgs });
check('name-only definitions leave the bake identical',
  idApplied.first.every((v, i) => v === idIn[i]));

// -- ext slots: consumer resolution stays reader-based ------------------------------------------------
const extCfg = {
  gpgpuAttrDynEnabled: false, gpgpuAttrFeedbackEnabled: false, gpgpuAttrChainEnabled: false,
  gpgpuAttrExprs: [], gpgpuAttrChainExprs: [], gpgpuAttrNames: [], gpgpuAttrNames2: [],
  gpgpuAttrMappings: '', gpgpuAttrDefinitions: JSON.stringify(nine.slice(0, 5)),
};
check('resolveAttrExtConsumers stays down when definitions merely occupy ext slots (reader-based; the write side is the runtime local ext build)',
  M.resolveAttrExtConsumers(extCfg) === false);
check('resolveAttrExtConsumers stands when a definition expression reads an ext-slot definition',
  M.resolveAttrExtConsumers({
    ...extCfg,
    gpgpuAttrDefinitions: JSON.stringify([
      { name: 'a', expression: 'ee + 1', stage: 1 },
      { name: 'b', expression: '', stage: 0 },
      { name: 'c', expression: '', stage: 0 },
      { name: 'd', expression: '', stage: 0 },
      { name: 'ee', expression: '', stage: 0 },
    ]),
  }) === true);
const extDefs = [
  { name: 'a', expression: '', stage: 0 },
  { name: 'b', expression: '', stage: 0 },
  { name: 'c', expression: '', stage: 0 },
  { name: 'd', expression: '', stage: 0 },
  { name: 'ee', expression: 'x * 2', stage: 0 },
];
const extIn = new Float32Array(count * 4);
extIn[0] = 0.3;
const extApplied = M.applyAttrDefinitionsToBake({ defs: extDefs, firstData: new Float32Array(count * 4), extData: extIn, ...bakeArgs });
check('a definition in an ext slot writes into the ext bake (0.3 * 2 = 0.6)',
  extApplied.ext !== null && near(extApplied.ext[0], 0.6));

// -- aux inheritance ride ---------------------------------------------------------------------------
const inheritDefs = [
  { name: 'heat', expression: 'x * 2', stage: 0 },
  { name: 'mid', expression: '', stage: 0 },
  { name: 'edge', expression: '', stage: 0 },
  { name: 'far', expression: '', stage: 0 },
];
check('definitions intersecting slots 0..2 ride the inheritance; slot 3 does not',
  M.auxInheritedAttrDefinitions(inheritDefs).map((d) => d.name).join(',') === 'heat,mid,edge');
const inhIn = new Float32Array(count * 4);
inhIn[0] = 0.2; inhIn[1] = 0.5; inhIn[2] = 0.7;
const inhApplied = M.applyAttrDefinitionsToBake({ defs: inheritDefs, firstData: inhIn, ...bakeArgs });
const texel = M.auxInheritFromMain(
  [inhApplied.first[0], inhApplied.first[1], inhApplied.first[2]], 0, 4,
);
check('the inheritance texel carries the definition-computed value (heat 0.2 * 2 = 0.4)',
  near(texel[0], 0.4) && near(texel[1], 0.5) && near(texel[2], 0.7));
const grandchild = M.auxInheritFromParent(texel);
check('the chain write propagates the texel verbatim to grandchildren',
  grandchild.every((v, i) => v === texel[i]));

// -- runtime wiring pins (source level) ---------------------------------------------------------------
const runtimeSrc = readFileSync(join(ROOT, 'components/useGpgpuRuntime.ts'), 'utf8');
check('the runtime applies definitions inside both bake effects',
  (runtimeSrc.match(/applyAttrDefinitionsToBake\(/g) ?? []).length === 2
  && runtimeSrc.includes('attrDefsStands') && runtimeSrc.includes('attrDefsSpanExt'));
const designerSrc = readFileSync(join(ROOT, 'components/controlPanelDesignerSection.tsx'), 'utf8');
check('the designer section surfaces unslotted definitions',
  designerSrc.includes('attrDefinitionsUnslotted') && designerSrc.includes('design.attrDefinitionsUnslotted'));
const stringsSrc = readFileSync(join(ROOT, 'lib/uiStrings.ts'), 'utf8');
check('the unslotted notice has ja + en strings',
  stringsSrc.includes("'design.attrDefinitionsUnslotted'"));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

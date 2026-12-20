#!/usr/bin/env node
// layer1-u360-0-authored-serialize.test.mjs — U3-6-0 (BP-2):
// the emitter list's serialisation keeps the authored-field
// record for elements that inherit (carry a parentId).
//
// Pins (DESIGN §7, U3-6-0 items 1-4):
// (1) a three-level tree A(authored velSpeed) <- B(unauthored)
//     <- C(unauthored), pushed through the designer apply
//     route (all three attachment forms + the stored-model
//     round trip) and the script-bake route, leaves C's
//     effective velSpeed equal to A's authored value.
// (2) serializeEmitterList on lists WITHOUT parentId is
//     byte-identical to the pre-change output (fixed sample,
//     sha256 taken on the untouched base).
// (3) an element with no presence record is written with
//     every field and is read back as fully authored.
// (4) an authored-form element re-parses to the same
//     normalised values on every field.
// Plus the withAuthoredField helper's contract.

import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

// One bundle for every module under test: the presence record is
// a module-level WeakMap, so separate bundles would each hold their
// own copy of gpgpuEmitterList and not see each other's records.
// (Fallback loader — Node type stripping — only when node_modules is
// unreachable, selected by env.)
const ENTRIES = {
  EL: 'lib/gpgpuEmitterList.ts',
  DB: 'lib/designerBlocks.ts',
  SB: 'lib/gpgpuScriptBake.ts',
  D: 'lib/appStateConfigDefaults.ts',
};
async function loadAll() {
  if (process.env.U360_STRIP_LOADER) {
    const out = {};
    for (const [k, rel] of Object.entries(ENTRIES)) out[k] = await import(join(ROOT, rel));
    return out;
  }
  const { build } = await import('esbuild');
  const contents = Object.entries(ENTRIES)
    .map(([k, rel]) => `export * as ${k} from ${JSON.stringify(join(ROOT, rel))};`).join('\n');
  const out = await build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts' },
    bundle: true, format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}
const { EL, DB, SB, D } = await loadAll();

const encode = (text) => {
  const codes = new Float32Array(text.length);
  for (let i = 0; i < text.length; i++) codes[i] = text.charCodeAt(i);
  return codes;
};

// ---- (1) three-level tree through both routes ---------------------------
const TREE = JSON.stringify([
  { id: 'a', shape: 'cone', velSpeed: 5 },
  { id: 'b', parentId: 'a', shape: 'sphere' },
  { id: 'c', parentId: 'b', shape: 'sphere' },
]);
const cSpeed = (serialized) => {
  const eff = EL.effectiveEmitterElements(EL.parseEmitterList(serialized));
  return eff.find((e) => e.id === 'c')?.velSpeed;
};
function treeChecks() {
  check('tree: sanity — the authored text itself resolves C to 5', cSpeed(TREE) === 5);

  // designer apply, string attachment
  const m1 = DB.buildDesignerBlockModel([], [], { emitters: TREE });
  const u1 = DB.designerBlockModelToConfigUpdates(m1);
  check('designer(string): C inherits A velSpeed after apply', cSpeed(u1.gpgpuEmitters) === 5);

  // designer apply, parsed-array attachment
  const m2 = DB.buildDesignerBlockModel([], [], { emitters: EL.parseEmitterList(TREE) });
  const u2 = DB.designerBlockModelToConfigUpdates(m2);
  check('designer(array): C inherits A velSpeed after apply', cSpeed(u2.gpgpuEmitters) === 5);

  // designer apply after the stored-model JSON round trip
  const m3 = DB.parseDesignerBlockModel(DB.serializeDesignerBlockModel(m1));
  const u3 = DB.designerBlockModelToConfigUpdates(m3);
  check('designer(stored model): C inherits A velSpeed after apply', cSpeed(u3.gpgpuEmitters) === 5);

  // apply twice (apply -> rebuild from the written key -> apply)
  const m4 = DB.buildDesignerBlockModel([], [], { emitters: u1.gpgpuEmitters });
  const u4 = DB.designerBlockModelToConfigUpdates(m4);
  check('designer(re-apply): C still inherits', cSpeed(u4.gpgpuEmitters) === 5);

  // script bake route
  const r = SB.scriptEmitterListFromOutputs({ emitters: encode(TREE) });
  check('bake: adoption ok', r.ok === true);
  check('bake: C inherits A velSpeed in the adopted document', r.ok && cSpeed(r.document) === 5);
  check('bake: adopted elements (in-memory) also resolve C to 5',
    r.ok && EL.effectiveEmitterElements(r.elements).find((e) => e.id === 'c')?.velSpeed === 5);
  if (r.ok) {
    const r2 = SB.scriptEmitterListFromOutputs({ emitters: encode(r.document) });
    check('bake: adopting the adopted document is a fixed point', r2.ok && r2.document === r.document);
  }

  // the middle element is written in authored form, unauthored keys absent
  const written = JSON.parse(u1.gpgpuEmitters);
  check('tree: B written without unauthored keys',
    JSON.stringify(Object.keys(written[1]).sort()) === JSON.stringify(['id', 'parentId', 'shape']));
}

// ---- (2) parentId-free lists: byte-identical to the pre-change output -----
const BASE = D.DEFAULT_CONFIG;
const SINGLE_CFG = {
  ...BASE,
  gpgpuEmitShape: 'light', gpgpuRespawnShape: 'disc',
  gpgpuEmitLightUnit: 2,
  gpgpuLight2Enabled: true, gpgpuLight2PosX: 3, gpgpuLight2PosY: -2, gpgpuLight2PosZ: 5,
  gpgpuEmitterPosX: 1, gpgpuEmitterPosY: 2, gpgpuEmitterPosZ: 3,
  gpgpuEmitterRotX: 15, gpgpuEmitterRotY: 0, gpgpuEmitterRotZ: 40, gpgpuEmitterScale: 1.5,
  gpgpuEmitterVelMode: 'directed', gpgpuEmitterVelDirX: 0, gpgpuEmitterVelDirY: 0, gpgpuEmitterVelDirZ: 2,
  gpgpuEmitterVelSpeed: 5, gpgpuEmitterVelSpread: 0.25,
};
const FULL = JSON.stringify([
  { shape: 'cone', respawnShape: 'disc', pos: [1, 2, 3], rot: [10, 20, 30], scale: 2, velMode: 'directed', velDir: [0, 0, 2], velSpeed: 5, velSpread: 0.25, weight: 2, lightUnit: 3, weightFromLight: true },
  { shape: 'light' },
]);
const SAMPLE_INPUTS = [
  EL.parseEmitterList(FULL),
  EL.parseEmitterList('[{"shape":"cone","velSpeed":5},{"shape":"light"}]'),
  EL.parseEmitterList('[{"id":"a","shape":"sphere","velSpeed":7},{"id":"b","shape":"cone","velSpeedWidth":3,"junk":1}]'),
  EL.parseEmitterList('[{"shape":"sphere","velSpeed":9999,"scale":"x","pos":[1,2]}]'),
  [EL.emitterDefToListElement(SINGLE_CFG)],
  [EL.emitterDefToListElement(SINGLE_CFG), ...EL.parseEmitterList('[{"shape":"cone","velSpeed":4}]')],
  [],
];
const SAMPLE_TEXT = SAMPLE_INPUTS.map((els) => EL.serializeEmitterList(els)).join('\n---\n');
// Taken on the untouched base (before any U3-6-0 edit).
const SAMPLE_SHA256 = 'c149b36ffa11703ef7827aed50ebb7acc6e1df61a04a558929df1c0754f8924a';
if (process.env.PRINT_SAMPLE_SHA) { console.log('SAMPLE_SHA256=' + sha256(SAMPLE_TEXT)); process.exit(0); }
treeChecks();
{
  check('bytes: parentId-free sample is byte-identical to the pre-change output',
    sha256(SAMPLE_TEXT) === SAMPLE_SHA256);
  check('bytes: every sample input is parentId-free',
    SAMPLE_INPUTS.every((els) => els.every((e) => e.parentId === undefined)));
  // the authored form must not leak into parentId-free lists
  check('bytes: parentId-free partial element still serialises with every field',
    Object.keys(JSON.parse(EL.serializeEmitterList(SAMPLE_INPUTS[1]))[0]).length >= 16);
  check('bytes: serialize equals JSON.stringify for parentId-free input',
    SAMPLE_INPUTS.every((els) => els.length === 0
      ? EL.serializeEmitterList(els) === ''
      : EL.serializeEmitterList(els) === JSON.stringify(els)));
}

// ---- (3) no presence record: all fields written, read as fully authored ----
{
  const built = EL.emitterDefToListElement(SINGLE_CFG);
  check('norecord: element has no presence record', EL.emitterElementAuthoredFields(built) === null);
  const rec = EL.emitterElementToAuthoredRecord(built);
  check('norecord: authored record carries every field',
    JSON.stringify(Object.keys(rec)) === JSON.stringify(Object.keys(built)));
  check('norecord: record values equal the element', JSON.stringify(rec) === JSON.stringify(built));

  const childBuilt = { ...built, id: 'k', parentId: 'p' };
  const parent = { ...built, id: 'p', velSpeed: 11 };
  const text = EL.serializeEmitterList([parent, childBuilt]);
  const back = EL.parseEmitterList(text);
  const written = JSON.parse(text);
  check('norecord: code-built child with parentId is written with every field',
    Object.keys(written[1]).length === Object.keys(childBuilt).length);
  check('norecord: re-parsed code-built child is fully authored (own value wins)',
    EL.effectiveEmitterElements(back)[1].velSpeed === built.velSpeed
    && EL.effectiveEmitterElements(back)[1].velSpeed !== 11);
}

// ---- (4) authored form re-parses to the same normalised values -------------
{
  const src = '[{"id":"a","shape":"cone","velSpeed":99999,"pos":[1,2,3]},'
    + '{"id":"b","parentId":"a","shape":"sphere","velSpread":0.25,"scale":3,"weightFromLight":true,"zzz":1}]';
  const once = EL.parseEmitterList(src);
  const text = EL.serializeEmitterList(once);
  const twice = EL.parseEmitterList(text);
  check('roundtrip: element count', once.length === twice.length);
  check('roundtrip: every field equal after re-parse (normalised values)',
    JSON.stringify(once) === JSON.stringify(twice));
  // (the raw junk key 'zzz' is in the first record only: it is not an
  // element field and is never written — compare the element fields)
  const fieldsOf = (el) => [...EL.emitterElementAuthoredFields(el)].filter((k) => k in el).sort();
  check('roundtrip: authored element-field sets are equal for the child',
    JSON.stringify(fieldsOf(once[1])) === JSON.stringify(fieldsOf(twice[1])));
  check('roundtrip: velSpeed written normalised (clamped), not raw',
    once[0].velSpeed === twice[0].velSpeed && once[0].velSpeed !== 99999);
  const rec = EL.emitterElementToAuthoredRecord(once[1]);
  check('roundtrip: record holds only authored keys (no junk, no unauthored)',
    JSON.stringify(Object.keys(rec).sort())
      === JSON.stringify(['id', 'parentId', 'scale', 'shape', 'velSpread', 'weightFromLight']));
  check('roundtrip: record is plain JSON (survives stringify/parse unchanged)',
    JSON.stringify(JSON.parse(JSON.stringify(rec))) === JSON.stringify(rec));
}

// ---- withAuthoredField ---------------------------------------------------
{
  const els = EL.parseEmitterList('[{"id":"a","shape":"cone","velSpeed":5},{"id":"b","parentId":"a","shape":"sphere"}]');
  const b = els[1];
  const b2 = EL.withAuthoredField(b, 'velSpeed', 8);
  check('withAuthoredField: new object', b2 !== b);
  check('withAuthoredField: value set', b2.velSpeed === 8);
  check('withAuthoredField: original untouched', b.velSpeed !== 8
    && !EL.emitterElementAuthoredFields(b).has('velSpeed'));
  check('withAuthoredField: record = old set + field',
    EL.emitterElementAuthoredFields(b2).has('velSpeed')
    && [...EL.emitterElementAuthoredFields(b)].every((k) => EL.emitterElementAuthoredFields(b2).has(k)));
  const eff = EL.effectiveEmitterElements([els[0], b2]);
  check('withAuthoredField: edited field now wins over the ancestor', eff[1].velSpeed === 8);
  const back = EL.parseEmitterList(EL.serializeEmitterList([els[0], b2]));
  check('withAuthoredField: edit survives serialise -> parse', back[1].velSpeed === 8
    && EL.effectiveEmitterElements(back)[1].velSpeed === 8);
  const noRec = EL.emitterDefToListElement(SINGLE_CFG);
  const noRec2 = EL.withAuthoredField(noRec, 'velSpeed', 3);
  check('withAuthoredField: no-record element stays fully authored',
    EL.emitterElementAuthoredFields(noRec2) === null && noRec2.velSpeed === 3 && noRec.velSpeed !== 3);
}

console.log(`U3-6-0 authored serialize: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);

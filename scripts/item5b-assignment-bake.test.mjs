#!/usr/bin/env node
// item5b-assignment-bake.test.mjs — item 5(b) fix
// (2026-12-02): the emitter assignment is supplied as
// data from the twin instead of being re-evaluated by
// the float32 shader hash.
//
// Background: the item 5(b) observable rebuild showed
// the velocity handover's assignment (GLSL dmHash11 in
// float32) is statistically independent of the twin's
// assignment (emitterIndexForIndex, float64) — the
// float32 evaluation of the same formula lands in the
// other weight band for roughly a quarter of all
// indices. The fix bakes the twin's assignment into the
// spawn-order texture's G channel and has both GPU
// passes read it while that sampler's declaration
// stands.
//
// Pins:
// (a) bake values: emitterAssignmentValues equals
//     emitterIndexForIndex on every index of a 128x128
//     pool for the 5(b) scene's 3:1 two-element list;
//     the band counts match the recorded pool split of
//     the observable frame (A 12,228 / B 4,156); a null
//     or empty list yields all -1.
// (b) velocity forms: the pure list variant keeps the
//     order sampler, reads the assignment from its G
//     channel, uses the STOCK gate read, and pays with
//     the slope give-back (no uSlopeTex declaration,
//     derived slope chunk); its true unit count is 16.
//     The list+live variant (declaration dropped) keeps
//     the hash-walk form and the derived gate read.
//     The stock fragment is untouched (no G read).
// (c) position forms: the pure list variant's placement
//     and transform read the baked assignment; the
//     list+live variant keeps the walk.
// (d) runtime wiring: the spawn-order bake writes the
//     G channel from emitterAssignmentValues.
//
// Run: node scripts/item5b-assignment-bake.test.mjs
import { build } from 'esbuild';
import { readFileSync, unlinkSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', `.item5b-entry-${process.pid}.ts`);
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'item5b-')), 'bundle.mjs');
writeFileSync(ENTRY, `
  export { emitterAssignmentValues, emitterIndexForIndex, resolveEmitterList } from ${JSON.stringify(join(ROOT, 'lib/gpgpuEmitterList.ts'))};
  export { buildVelocityFragment } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderSimulationVelocity.ts'))};
  export { buildPositionFragment } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderSimulationPosition.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

let failures = 0;
const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) failures++; };
const count = (s, sub) => s.split(sub).length - 1;
const units = (frag) => [...frag.matchAll(/uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?sampler\w+\s+(\w+)\s*(?:\[\s*(\d+)\s*\])?/g)]
  .reduce((acc, m) => acc + (m[2] ? parseInt(m[2], 10) : 1), 0);

// ── (a) bake values ────────────────────────────────────
{
  const el = (extra = {}) => ({
    shape: 'sphere', respawnShape: 'auto', pos: [0, 0, 0], rot: [0, 0, 0],
    scale: 1, velMode: 'directed', velDir: [1, 0, 0], velSpeed: 10,
    velSpread: 0.1, weight: 1, lightUnit: 1, weightFromLight: false, ...extra,
  });
  const { emitters } = M.resolveEmitterList({ gpgpuEmitters: JSON.stringify([
    el({ pos: [-60, 0, 0], velSpeed: 20, weight: 3 }),
    el({ pos: [60, 0, 0], velMode: 'cube', velSpeed: 10, velSpread: 0, weight: 1 }),
  ]) });
  const texSize = 128, n = texSize * texSize;
  const values = M.emitterAssignmentValues(emitters, n, texSize);
  let allMatch = values.length === n;
  let countA = 0;
  for (let i = 0; i < n; i++) {
    if (values[i] !== M.emitterIndexForIndex(emitters, i, texSize)) allMatch = false;
    if (values[i] === 0) countA++;
  }
  check('a values equal emitterIndexForIndex on all 16,384 indices', allMatch);
  check('a band counts match the recorded pool split (A 12,228 / B 4,156)',
    countA === 12228 && n - countA === 4156);
  const none = M.emitterAssignmentValues(null, 16, 4);
  check('a null list yields all -1', none.length === 16 && [...none].every((v) => v === -1));
  const empty = M.emitterAssignmentValues([], 16, 4);
  check('a empty list yields all -1', [...empty].every((v) => v === -1));
}

// ── (b) velocity forms ─────────────────────────────────
{
  const list = M.buildVelocityFragment('', undefined, { emitterList: true });
  check('b list variant keeps the order sampler declaration',
    count(list, 'uniform sampler2D uSpawnOrderTex;') === 1);
  check('b list variant reads the assignment from the G channel',
    list.includes('float bakedAssign = texture2D(uSpawnOrderTex, uv).g;')
    && list.includes('emIdx = int(bakedAssign + 0.5);'));
  check('b list variant keeps the hash walk as the negative-G fallback',
    list.includes('float emHash = emitterAssignHash(uv);'));
  check('b list variant uses the stock gate read',
    list.includes('float v = texture2D(uSpawnOrderTex, uv).r;'));
  check('b list variant pays with the slope give-back (no slope sampler)',
    !list.includes('uniform sampler2D uSlopeTex;'));
  check('b list variant true unit count is 16', units(list) === 16);

  const listLive = M.buildVelocityFragment('', undefined, { emitterList: true, particleRulesLive: true });
  check('b list+live drops the order declaration and keeps the walk form',
    !listLive.includes('uniform sampler2D uSpawnOrderTex;')
    && !listLive.includes('float bakedAssign = texture2D(uSpawnOrderTex, uv).g;')
    && listLive.includes('float emHash = emitterAssignHash(uv);'));
  check('b list+live uses the derived gate read',
    listLive.includes('float v = clamp(length(texture2D(uInitPosTex, uv).xyz) / max(uSpawnOrderMaxDist, 1.0e-6), 0.0, 1.0);'));

  const stock = M.buildVelocityFragment('');
  check('b stock fragment has no baked-assignment read',
    !stock.includes('bakedAssign'));
}

// ── (c) position forms ─────────────────────────────────
{
  const list = M.buildPositionFragment({ emitterList: true });
  check('c list placement reads the baked assignment',
    list.includes('float bakedAssign = texture2D(uSpawnOrderTex, vUv).g;'));
  const listSrc = M.buildPositionFragment({ emitterList: true, emitterCloud: true });
  check('c list transform reads the baked assignment',
    listSrc.includes('float bakedAssignT = texture2D(uSpawnOrderTex, vUv).g;'));
  const listLive = M.buildPositionFragment({ emitterList: true, particleRulesLive: true });
  check('c list+live placement keeps the walk (no baked read)',
    !listLive.includes('float bakedAssign = texture2D(uSpawnOrderTex, vUv).g;')
    && listLive.includes('float emHash = emitterAssignHash(vUv);'));
}

// ── (d) runtime wiring ─────────────────────────────────
{
  const runtime = readFileSync(join(ROOT, 'components/useGpgpuRuntime.ts'), 'utf8');
  check('d spawn-order bake writes G from emitterAssignmentValues',
    runtime.includes('const assignValues = emitterAssignmentValues(')
    && runtime.includes('orderData[i * 4 + 1] = assignValues[i];'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

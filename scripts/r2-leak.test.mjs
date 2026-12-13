// FIX-R2-S2-LEAK (S2-4) dedicated test: disposal pins
// at the two drive drop points and in the runtime
// effect cleanup (the code is GL-bound, so the pins are
// on the source, alongside the ownership invariants).
//
// Landing note (2026-12-12, #156): item 4's pin was
// re-pointed at landing. The preserved form pinned the
// consumption clear's zero-fill
// ('spawnKinSupply.posData.fill(0);'), but HOTSPOT-18
// had already replaced the consumption clear with the
// null-only form (drop the borrowed supply by nulling
// the ref — no zero-fill, no re-upload, no dispose).
// The re-pointed pin is scoped to the consumption block
// itself: the same null-assignment sentence also
// appears in the stand-down branch, so a file-wide
// string pin could match the wrong place. The block is
// extracted and must (a) null the supply ref and
// (b) contain no '.dispose(' — the invariant this unit
// guards (the consumer never disposes borrowed
// textures) in its HOTSPOT-18 current form.
import fs from 'node:fs';
import { join } from 'node:path';

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

const scene = fs.readFileSync(join(process.cwd(), 'components/sceneGpgpuSystem.tsx'), 'utf8');
ok('replaced drive: supply unpointed before disposal', scene.includes('if (spawnKinSupplyRef.current?.posTex === sk.posTex) spawnKinSupplyRef.current = null;'));
ok('replaced drive: both textures disposed', scene.includes('sk.posTex.dispose();') && scene.includes('sk.velTex.dispose();'));
const standDown = scene.slice(scene.indexOf('} else if (spawnKinDriveRef.current) {'));
ok('stand-down disposes both textures', standDown.slice(0, 400).includes('spawnKinDriveRef.current.posTex.dispose();')
  && standDown.slice(0, 400).includes('spawnKinDriveRef.current.velTex.dispose();'));
const consumeAt = scene.indexOf('if (spawnKinSupply) {');
let consumeBlock = '';
if (consumeAt >= 0) {
  let depth = 0;
  for (let i = scene.indexOf('{', consumeAt); i < scene.length; i++) {
    if (scene[i] === '{') depth++;
    else if (scene[i] === '}') { depth--; if (depth === 0) { consumeBlock = scene.slice(consumeAt, i + 1); break; } }
  }
}
ok('consumption clear drops the borrowed supply by nulling only (HOTSPOT-18 form)',
  consumeBlock.includes('spawnKinSupplyRef.current = null;') && !consumeBlock.includes('.dispose('));

const runtime = fs.readFileSync(join(process.cwd(), 'components/useGpgpuRuntime.ts'), 'utf8');
const cleanupAt = runtime.indexOf('spawnOrderTexRef.current?.dispose();\n      spawnOrderTexRef.current = null;');
ok('runtime cleanup now disposes the emit-ref cloud texture', cleanupAt >= 0
  && runtime.slice(cleanupAt, cleanupAt + 500).includes('emitRefCloudTexRef.current?.dispose();'));
ok('rebuild-time cloud disposal is unchanged', runtime.includes('emitRefCloudTexRef.current?.dispose();\n    emitRefCloudTexRef.current = null;\n    if (emitSourceClouds && emitListResolution) {'));

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);

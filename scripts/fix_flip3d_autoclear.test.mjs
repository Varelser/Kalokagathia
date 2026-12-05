// FIX-FLIP3D-AUTOCLEAR — structural pins for the autoClear
// discipline in runFlip3dPasses (components/gpgpuFlip3dPasses.ts).
//
// Root cause (column 58 triage, 2026-12-06): the runner drew
// with the renderer's ambient autoClear ON, so every render
// cleared its target first. Two stages depend on earlier draws
// surviving in the same target:
//   - the P2G splat: 8 corner renders accumulate into the
//     transfer target (only the last corner survived), and
//   - the atlas merge: the projected half is drawn first and
//     the base half second; the second render erased the
//     first, leaving the projected half permanently zero —
//     pic/apic coupled to exact zeros and froze, flip's
//     difference degenerated to vel - base.
// These tests pin the save / disable / restore placement so
// the discipline cannot silently regress. Behavioural
// evidence (per-step readbacks before/after) is in the
// triage record, not here.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(join(ROOT, 'components', 'gpgpuFlip3dPasses.ts'), 'utf8');

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const fnStart = SRC.indexOf('export function runFlip3dPasses');
check('runFlip3dPasses exists', fnStart >= 0);
const fn = SRC.slice(fnStart, SRC.indexOf('\nexport function flip3dCurrentVelTexture'));

const guardIdx = fn.indexOf('if (!(dt > 0)) return;');
const saveIdx = fn.indexOf('const prevAutoClear = gl.autoClear;');
const offIdx = fn.indexOf('gl.autoClear = false;');
const clearsIdx = fn.indexOf('// 0. Clears');
const mergeIdx = fn.indexOf('uHalf.value = 0');
const restoreIdx = fn.indexOf('gl.autoClear = prevAutoClear;');
const steppedIdx = fn.indexOf('framesStepped: targets.framesStepped,');

check('autoClear saved after the dt guard', guardIdx >= 0 && saveIdx > guardIdx);
check('autoClear disabled right after the save', offIdx > saveIdx && offIdx < clearsIdx,
  'the disable must precede every draw of the step, clears included');
check('restore happens at the function end (after the runtime status)',
  restoreIdx > steppedIdx && restoreIdx > mergeIdx);
check('exactly one save / one disable / one restore in the runner',
  (fn.match(/gl\.autoClear/g) || []).length === 3,
  `found ${(fn.match(/gl\.autoClear/g) || []).length}`);
check('no other autoClear writes elsewhere in the file',
  (SRC.match(/gl\.autoClear/g) || []).length === 3,
  'the reseed runner keeps its own discipline in its own file');

// The two multi-draw stages the discipline protects stay
// recognisable: the splat still renders 8 corners into the
// transfer target and the merge still draws both halves.
const splatIdx = fn.indexOf('gl.setRenderTarget(targets.transfer);');
check('splat renders into the transfer target', splatIdx > offIdx);
check('splat corner loop intact (ox/oy/oz)', fn.includes('for (let oz = 0; oz <= 1; oz++)')
  && fn.includes('for (let oy = 0; oy <= 1; oy++)') && fn.includes('for (let ox = 0; ox <= 1; ox++)'));
check('merge draws uHalf 0 then uHalf 1 into the atlas',
  mergeIdx > 0 && fn.indexOf('uHalf.value = 1') > mergeIdx
  && (fn.match(/drawInto\(mat, targets\.atlasVelBase\)/g) || []).length === 2);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

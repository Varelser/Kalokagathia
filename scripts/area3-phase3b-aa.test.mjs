// Area 3 Phase 3B — analytic AA fragment variant pins.
//
// The AA stage is a fragment variant selected only on the
// monochrome Fast Path: EWA-style dilation from the hardware
// derivatives (minimum-footprint guarantee) plus a softened
// cutoff rim. The stock fragment must stay byte-identical —
// the colour path and the Phase 3A equivalence record rest
// on it — and both material sites (factory and variant swap)
// must select the AA fragment on the same axis as the vertex.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failures += 1;
}

const splatsSrc = readFileSync(join(ROOT, 'components', 'gpgpuShaderSplats.ts'), 'utf8');
check('AA fragment variant exists with derivative footprint', splatsSrc.includes('SPLAT_FRAG_BODY_AA') && splatsSrc.includes('dFdx(vEllip.x)') && splatsSrc.includes('dFdy(vEllip.y)'));
check('AA applies EWA dilation with energy kept', splatsSrc.includes('float dil = 1.0 + foot * foot;') && splatsSrc.includes('exp(-0.5 * d2 / dil) / dil'));
check('AA softens the cutoff rim over one pixel', splatsSrc.includes('smoothstep(${CUTOFF} - foot, ${CUTOFF}, d)'));
check('builder selects the AA variant only on request', splatsSrc.includes("options?.analyticAa === true ? SPLAT_FRAG_BODY_AA : SPLAT_FRAG_BODY"));

// Stock fragment byte identity: rebuild the expected stock
// body from the template the file has always carried and
// compare the exported default build against it via the
// module's own assembly is not possible from a text test, so
// pin the stock body's defining lines verbatim.
check('stock fragment body unchanged', splatsSrc.includes('float alpha = vColor.a * exp(-0.5 * d2);\n    gl_FragColor = vec4(vColor.rgb, alpha);'));

const assetsSrc = readFileSync(join(ROOT, 'components', 'useGpgpuDrawAssets.ts'), 'utf8');
check('factory selects AA on fast-path AND the opt-in key', assetsSrc.includes('buildSplatFrag({ analyticAa: splatFastPathEligible(drawConfig) && drawConfig.gpgpuSplatAaEnabled === true })'));
check('variant swap follows the same combined axis', assetsSrc.includes('buildSplatFrag({ analyticAa: aa })') && assetsSrc.includes('const aa = fastPath && config.gpgpuSplatAaEnabled === true;'));
const defaultsSrc = readFileSync(join(ROOT, 'lib', 'appStateDefaultGpgpu.ts'), 'utf8');
check('AA key defaults to off (stock look preserved)', defaultsSrc.includes('gpgpuSplatAaEnabled: false'));
const typesSrc = readFileSync(join(ROOT, 'types', 'configGpgpu.ts'), 'utf8');
check('AA key is typed', typesSrc.includes('gpgpuSplatAaEnabled: boolean;'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

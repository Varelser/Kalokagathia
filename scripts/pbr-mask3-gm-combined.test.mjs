// FIX-MASK3-GM-COMB: the groupMaterials (PM-G) x
// layerMat (MASK3) combined path — dedicated checks.
// With gm on, the layer-apply chunk's no-layer fallback
// reads must resolve to the group globals (kaloGm*), the
// globals must be declared exactly once, the non-managed
// fallbacks (base colour / env intensity) stay uniform
// reads, and every non-combined variant keeps its exact
// previous form.
import { build } from 'esbuild';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const ENTRY = join(ROOT, 'scripts/.pbr-mask3-gm-entry.ts');
const BUNDLE = join(ROOT, 'scripts/.pbr-mask3-gm-bundle.mjs');

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}`);
  else { failures++; console.log(`FAIL  ${name} ${detail}`); }
}
const count = (s, sub) => s.split(sub).length - 1;

writeFileSync(ENTRY, `
export { buildDrawFrag, DRAW_FRAG } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderPoints.ts'))};
export { PBR_POINTS_APPLY_LAYERMAT_GLSL } from ${JSON.stringify(join(ROOT, 'lib/gpgpuPbrMaterial.ts'))};
export { gmRewritePbrChunk } from ${JSON.stringify(join(ROOT, 'lib/gpgpuGroupMaterialGlsl.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(pathToFileURL(BUNDLE).href);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

const applyBlock = (frag) => {
  const i = frag.indexOf('// PBR material with per-particle layer materials.');
  return i < 0 ? '' : frag.slice(i, i + 1400);
};

// 1. The rewrite of the apply chunk is a pure read swap:
// no declarations are added (they live in the main chunk).
{
  const rw = M.gmRewritePbrChunk(M.PBR_POINTS_APPLY_LAYERMAT_GLSL);
  check('rewrite of the apply chunk adds no declarations',
    !rw.includes('uniform float') && count(rw, 'float kaloGm') === 0);
  check('rewrite swaps exactly the two managed fallback reads',
    count(rw, 'kaloGmMetallic') === 1 && count(rw, 'kaloGmRoughness') === 1
      && !rw.includes('uPbrMetallic') && !rw.includes('uPbrRoughness'));
  check('rewrite leaves the non-managed fallbacks alone',
    rw.includes(': uPbrBaseColor;') && rw.includes(': uPbrEnvIntensity;'));
}

// 2. Combined variant (gm + pbr + layerMat).
{
  const frag = M.buildDrawFrag({ groupMaterials: true, pbr: true, layerMat: true });
  const block = applyBlock(frag);
  check('combined: apply block is present', block.length > 0);
  check('combined: fallbacks resolve to the group globals',
    block.includes('float lmMetal = vLayerMatOn > 0.5 ? vLayerScalars.x : kaloGmMetallic;')
      && block.includes('float lmRough = vLayerMatOn > 0.5 ? vLayerScalars.y : kaloGmRoughness;'));
  check('combined: no direct uniform reads of the managed channels in the apply block',
    !block.includes('uPbrMetallic') && !block.includes('uPbrRoughness'));
  check('combined: globals declared exactly once (no duplicate from the second rewrite)',
    count(frag, 'float kaloGmMetallic;') === 1 && count(frag, 'float kaloGmRoughness;') === 1,
    `metal=${count(frag, 'float kaloGmMetallic;')} rough=${count(frag, 'float kaloGmRoughness;')}`);
  check('combined: uniform declarations kept exactly once (assign still reads them)',
    count(frag, 'uniform float uPbrMetallic;') === 1 && count(frag, 'uniform float uPbrRoughness;') === 1);
  check('combined: non-managed fallbacks in the apply block stay uniform reads',
    block.includes(': uPbrBaseColor;') && block.includes(': uPbrEnvIntensity;'));
}

// 3. layerMat without gm: the raw chunk, byte-form intact.
{
  const frag = M.buildDrawFrag({ pbr: true, layerMat: true });
  const block = applyBlock(frag);
  check('layerMat only: fallback reads the scene uniforms as before',
    block.includes('float lmMetal = vLayerMatOn > 0.5 ? vLayerScalars.x : uPbrMetallic;')
      && block.includes('float lmRough = vLayerMatOn > 0.5 ? vLayerScalars.y : uPbrRoughness;')
      && !frag.includes('kaloGmMetallic'));
}

// 4. gm without layerMat: the plain apply path is untouched.
{
  const frag = M.buildDrawFrag({ groupMaterials: true, pbr: true });
  check('gm only: plain apply chunk, no layer block',
    frag.includes('col = kaloPbrShade(pbrN, vWorldPos);')
      && !frag.includes('per-particle layer materials') && !frag.includes('float lmMetal =')
      && count(frag, 'float kaloGmMetallic;') === 1);
}

// 5. Stock identity.
check('default fragment is the stock DRAW_FRAG', M.buildDrawFrag() === M.DRAW_FRAG);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

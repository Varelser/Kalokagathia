// #526 — VEL_VARIANT_BINDINGS × WGSL declaration
// correspondence (ticket-vel-variant-binding20-20261226).
//
// The adaptive-SPH velocity variant's bind group layout is
// built from the VEL_VARIANT_BINDINGS table in
// lib/webgpuCompute.ts, while the shader text is assembled
// by buildSphGridVelWgsl (lib/webgpuSphGrid.ts) from the
// stock VEL_WGSL. When the table lacks a row for a binding
// the shader declares (@binding(20) stickTex was missing),
// pipeline creation fails WebGPU validation and the variant
// never runs. This suite pins the correspondence in both
// directions — every declared binding has a table row with
// the same name and type class, and every table row is
// declared — plus the two neighbouring contracts the fix
// relies on: the stock hand-written velBGLDesc agrees with
// the stock shader, and the velocity pass's bind group
// supply covers every table binding.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'vel-variant-bindings-526-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

Object.defineProperty(globalThis, 'GPUShaderStage', {
  value: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
});
Object.defineProperty(globalThis, 'GPUBufferUsage', {
  value: {
    MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8,
    INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128,
    INDIRECT: 256, QUERY_RESOLVE: 512,
  },
});
Object.defineProperty(globalThis, 'GPUMapMode', {
  value: { READ: 1, WRITE: 2 },
});

await build({
  stdin: {
    contents: `
      export { buildSphGridVelWgsl } from './lib/webgpuSphGrid.ts';
      export { createEntryPointBindGroupLayout } from './lib/webgpuFreeList.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { buildSphGridVelWgsl, createEntryPointBindGroupLayout } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const computeSrc = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');

// ── Extract the stock shader and assemble the variant ──
const marker = 'const VEL_WGSL = /* wgsl */ `';
const vStart = computeSrc.indexOf(marker);
const vEnd = computeSrc.indexOf('`;', vStart + marker.length);
const stockVel = computeSrc.slice(vStart + marker.length, vEnd);
check('stock VEL_WGSL extracted from the live source', stockVel.length > 60000, `${stockVel.length}`);
const variantVel = buildSphGridVelWgsl(stockVel, true);
check('variant assembly produced (grid bindings + block swap)',
  variantVel.includes('sphCellCount') && variantVel.includes('SPH over the adaptive grid'));

// ── Parse WGSL declarations ────────────────────────────
// Returns Map<binding, {name, kind}> with kind in the
// FreeListBindingDecl type vocabulary.
function parseWgslDecls(wgsl) {
  const out = new Map();
  const re = /@group\(0\)\s*@binding\((\d+)\)\s*var(?:<([^>]*)>)?\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([^;]+);/g;
  let m;
  while ((m = re.exec(wgsl)) !== null) {
    const binding = Number(m[1]);
    const qual = (m[2] || '').trim();
    const name = m[3];
    const typeText = m[4].trim();
    let kind = null;
    if (typeText.startsWith('texture')) kind = 'texture';
    else if (qual === 'uniform') kind = 'uniform';
    else if (qual === 'storage, read') kind = 'read-only-storage';
    else if (qual === 'storage, read_write') kind = 'storage';
    out.set(binding, { name, kind });
  }
  return out;
}
const stockDecls = parseWgslDecls(stockVel);
const variantDecls = parseWgslDecls(variantVel);
check('stock shader declarations parsed (incl. binding 20 stickTex)',
  stockDecls.get(20)?.name === 'stickTex' && stockDecls.get(20)?.kind === 'texture',
  JSON.stringify(stockDecls.get(20) ?? null));
check('variant declarations = stock declarations + grid 15/16/17',
  variantDecls.size === stockDecls.size + 3
  && [15, 16, 17].every((b) => variantDecls.has(b))
  && [...stockDecls.keys()].every((b) => variantDecls.has(b)),
  `variant ${variantDecls.size} vs stock ${stockDecls.size}`);

// ── Parse the VEL_VARIANT_BINDINGS table ───────────────
const tStart = computeSrc.indexOf('const VEL_VARIANT_BINDINGS');
const tEnd = computeSrc.indexOf('];', tStart);
const tableText = computeSrc.slice(tStart, tEnd);
const rows = new Map();
for (const m of tableText.matchAll(/\{\s*binding:\s*(\d+),\s*name:\s*'([^']+)',\s*type:\s*'([^']+)'\s*\}/g)) {
  rows.set(Number(m[1]), { name: m[2], type: m[3] });
}
check('VEL_VARIANT_BINDINGS rows parsed', rows.size >= 20, `${rows.size} rows`);

// ── Correspondence, both directions ────────────────────
const missing = [...variantDecls.keys()].filter((b) => !rows.has(b));
check('every variant WGSL declaration has a table row', missing.length === 0,
  `missing bindings: ${missing.join(', ')}`);
const extra = [...rows.keys()].filter((b) => !variantDecls.has(b));
check('every table row is declared in the variant WGSL', extra.length === 0,
  `extra bindings: ${extra.join(', ')}`);
const nameMismatch = [...variantDecls.entries()]
  .filter(([b, d]) => rows.has(b) && rows.get(b).name !== d.name)
  .map(([b, d]) => `${b}:${d.name}!=${rows.get(b).name}`);
check('row names match the WGSL variable names', nameMismatch.length === 0, nameMismatch.join(', '));
const kindMismatch = [...variantDecls.entries()]
  .filter(([b, d]) => rows.has(b) && rows.get(b).type !== d.kind)
  .map(([b, d]) => `${b}:${d.kind}!=${rows.get(b).type}`);
check('row types match the WGSL declaration kinds', kindMismatch.length === 0, kindMismatch.join(', '));

// ── The fix itself, pinned ─────────────────────────────
check('binding 20 row present: stickTex as texture',
  rows.get(20)?.name === 'stickTex' && rows.get(20)?.type === 'texture',
  JSON.stringify(rows.get(20) ?? null));
check('VEL_VARIANT_USED_BINDINGS is derived from the table (map over rows)',
  /VEL_VARIANT_USED_BINDINGS[^=]*=\s*\n?\s*VEL_VARIANT_BINDINGS\.map/.test(computeSrc));

// ── Stock hand-written layout agrees with the stock shader ──
const bStart = computeSrc.indexOf('const velBGLDesc');
const bEnd = computeSrc.indexOf('};', bStart);
const bglText = computeSrc.slice(bStart, bEnd);
const bgl = new Map();
for (const m of bglText.matchAll(/\{\s*binding:\s*(\d+),[^}]*?buffer:\s*\{\s*type:\s*'([^']+)'\s*\}/g)) {
  bgl.set(Number(m[1]), { kind: m[2] });
}
for (const m of bglText.matchAll(/\{\s*binding:\s*(\d+),[^}]*?texture:\s*\{\s*sampleType:\s*'([^']+)'/g)) {
  bgl.set(Number(m[1]), { kind: 'texture', sampleType: m[2] });
}
const bglMissing = [...stockDecls.keys()].filter((b) => !bgl.has(b));
check('stock velBGLDesc covers every stock shader declaration', bglMissing.length === 0,
  `missing bindings: ${bglMissing.join(', ')}`);
const bglKindMismatch = [...stockDecls.entries()]
  .filter(([b, d]) => bgl.has(b) && bgl.get(b).kind !== d.kind)
  .map(([b, d]) => `${b}:${d.kind}!=${bgl.get(b).kind}`);
check('stock velBGLDesc kinds match the stock declarations', bglKindMismatch.length === 0,
  bglKindMismatch.join(', '));
check('stock velBGLDesc binding 20 is an unfilterable-float 2d texture',
  bgl.get(20)?.kind === 'texture' && bgl.get(20)?.sampleType === 'unfilterable-float',
  JSON.stringify(bgl.get(20) ?? null));

// ── The table-driven builder yields the stock shape for 20 ──
{
  const seen = [];
  const mockDevice = {
    createBindGroupLayout: (desc) => { seen.push(desc); return desc; },
  };
  const decls = [...rows.entries()].map(([binding, r]) => ({ binding, name: r.name, type: r.type }));
  const used = [...rows.keys()];
  createEntryPointBindGroupLayout(mockDevice, decls, used);
  const entries = seen[0]?.entries ?? [];
  const e20 = entries.find((e) => e.binding === 20);
  check('table-driven layout entry for binding 20 = stock velBGLDesc shape',
    !!e20 && e20.visibility === 4
    && e20.texture?.sampleType === 'unfilterable-float'
    && e20.texture?.viewDimension === '2d',
    JSON.stringify(e20 ?? null));
  check('table-driven layout covers exactly the table bindings',
    entries.length === rows.size && used.every((b) => entries.some((e) => e.binding === b)),
    `${entries.length} entries vs ${rows.size} rows`);
}

// ── The velocity pass supplies every table binding ─────
{
  const sStart = computeSrc.indexOf('const velEntries');
  const sEnd = computeSrc.indexOf('];', sStart);
  const supplyText = computeSrc.slice(sStart, sEnd);
  const supplied = new Set([...supplyText.matchAll(/binding:\s*(\d+)/g)].map((m) => Number(m[1])));
  const pushAt = computeSrc.indexOf('velEntries.push(', sEnd);
  const pushEnd = computeSrc.indexOf(');', pushAt);
  const pushText = computeSrc.slice(pushAt, pushEnd);
  for (const m of pushText.matchAll(/binding:\s*(\d+)/g)) supplied.add(Number(m[1]));
  const unsupplied = [...rows.keys()].filter((b) => !supplied.has(b));
  check('velocity bind group supply covers every table binding', unsupplied.length === 0,
    `unsupplied bindings: ${unsupplied.join(', ')}`);
  check('binding 20 resource is supplied (stick texture / dummy fallback)',
    /binding:\s*20,\s*resource:\s*\(state\.stick/.test(supplyText));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

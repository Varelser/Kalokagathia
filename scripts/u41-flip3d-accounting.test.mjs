// U4-1 T6: FLIP 3D accounting inventory (design-u4-1 §7, row T6).
//
// The GPU state registry is a declaration registry: a missing
// registration reads as an undercount, silently. This test makes
// the gap known by comparing two independently obtained sets:
//
//   static inventory - every GPU allocation site of the FLIP 3D
//     solver, read from the product source with the TypeScript
//     parser (WebGL 12 faces, the WebGPU grid, the reseed helper);
//   registered ids   - the registerGpuState calls in the source,
//     and the entries the REAL allocation functions leave in the
//     registry when they run.
//
// It also shows the design's byte formula 176*W*H + 96*T^2
// (262,864,896 B at resolution 96, T = 1024) equal to the sum of
// renderTargetBytes over the really constructed targets.
//
// The allocation functions are module-private, so the bundle
// appends an export line to the two modules IN MEMORY; the
// product files are not touched and the function bodies that run
// are the product's own. The renderer and the GPU device are
// recording stubs: sizes are payload bytes, not driver memory.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import ts from 'typescript';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let checks = 0;
let failures = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  if (!cond) failures += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` - ${detail}`}`);
};
const same = (name, actual, expected) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(name, a === e, `actual ${a} / expected ${e}`);
};
const sorted = (list) => [...list].sort();

// ---- the design's inventory (§3-3), written out by hand -------------
const SINGLE_FACES = ['velA', 'velB', 'presA', 'presB', 'transfer', 'phiA', 'phiB', 'scratch', 'curv'];
const WEBGL_FACES = [...SINGLE_FACES, 'atlasVelBase', 'affineA', 'affineB'];
const WEBGPU_BUFFERS = [
  'velA', 'velB', 'presA', 'presB', 'transferI', 'phiA', 'phiB',
  'scratch', 'curv', 'star', 'demTransferI', 'reactionI',
];
const WEBGPU_TEXTURES = ['coupleVelTex', 'coupleBaseTex'];
const RESEED_ATLAS = [
  'count', 'deficit', 'tauStateA', 'tauStateB', 'tauMid', 'tauCount', 'tauFinal',
  'fill', 'claimHi', 'claimLo', 'claimP', 'prevVel', 'guardWork',
];
const RESEED_PARTICLE = ['stateA', 'stateB'];
const RESEED_ONE = [
  'capTauStateA', 'capTauStateB', 'capTauMid', 'capTauCount', 'capTauFinal',
  'capFill', 'accCount', 'dummy',
];
const RESEED_PREFIX = 'flip3d:reseed:';
// Levels of the quarter-step reduction chain, per grid size.
const REDUCE_LEVELS = { 32: 4, 48: 5, 64: 5, 96: 5, 128: 6 };
const reseedIds = (n) => [
  ...RESEED_ATLAS, ...RESEED_PARTICLE, ...RESEED_ONE,
  ...Array.from({ length: REDUCE_LEVELS[n] }, (_, i) => `reduce${i}`),
].map((role) => `${RESEED_PREFIX}${role}`);
const WEBGPU_ID = 'wgpu:flipGrid';

const RUNTIME = 'components/useGpgpuRuntime.ts';
const RESEED = 'components/gpgpuFlip3dReseedPasses.ts';
const WEBGPU = 'lib/webgpuCompute.ts';
const SCENE = 'components/sceneGpgpuSystem.tsx';

// ---- source reading -------------------------------------------------
const productFiles = [];
const collect = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) collect(path);
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) productFiles.push(path);
  }
};
collect(join(ROOT, 'components'));
collect(join(ROOT, 'lib'));
const sources = new Map(productFiles.map((path) => [relative(ROOT, path), readFileSync(path, 'utf8')]));

const parse = (file, text) => ts.createSourceFile(
  file, text, ts.ScriptTarget.Latest, true,
  file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
);
const walk = (node, visit) => {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
};
const functionNode = (sf, name) => {
  let found = null;
  walk(sf, (n) => {
    if (ts.isFunctionDeclaration(n) && n.name?.text === name) found = n;
  });
  if (!found) throw new Error(`${sf.fileName}: function ${name} not found`);
  return found;
};
const calleeName = (n) => {
  if (!ts.isCallExpression(n) && !ts.isNewExpression(n)) return '';
  const e = n.expression;
  if (ts.isIdentifier(e)) return e.text;
  return ts.isPropertyAccessExpression(e) ? e.name.text : '';
};
/** Object-literal members of `fn` built by one of `makers`. */
const membersBuiltBy = (fn, makers) => {
  const out = [];
  walk(fn, (n) => {
    if (ts.isPropertyAssignment(n) && makers.includes(calleeName(n.initializer))) {
      out.push(n.name.getText());
    }
  });
  return out;
};
const callsIn = (node, name) => {
  const out = [];
  walk(node, (n) => {
    if (ts.isCallExpression(n) && calleeName(n) === name) out.push(n);
  });
  return out;
};
/** A registration id: a string literal, or the reseed prefix with
 *  the role of the loop it stands in (read as `flip3d:reseed:*`). */
const idOf = (call) => {
  const arg = call.arguments[0];
  if (ts.isStringLiteralLike(arg)) return arg.text;
  if (arg.getText() === '`${FLIP3D_RESEED_ACCOUNTING_PREFIX}${role}`') return `${RESEED_PREFIX}*`;
  return `<${arg.getText()}>`;
};

/** The WebGL inventory against its registrations and releases:
 *  a list of differences, empty when everything pairs up. */
const webglGaps = (text) => {
  const sf = parse(RUNTIME, text);
  const create = functionNode(sf, 'createFlip3dTargets');
  const release = functionNode(sf, 'unregisterFlip3dAccounting');
  const built = membersBuiltBy(create, ['makePyroFieldRT']);
  const registered = callsIn(create, 'registerGpuState');
  const ids = registered.map(idOf);
  const released = callsIn(release, 'unregisterGpuState').map(idOf);
  const gaps = [];
  const total = callsIn(create, 'makePyroFieldRT').length;
  if (total !== built.length) gaps.push(`${total} allocations, ${built.length} named faces`);
  for (const role of built) {
    if (ids.filter((id) => id === `flip3d:${role}`).length !== 1) gaps.push(`not registered once: ${role}`);
    if (!released.includes(`flip3d:${role}`)) gaps.push(`not released: ${role}`);
  }
  for (const call of registered) {
    const role = idOf(call).replace(/^flip3d:/, '');
    if (!built.includes(role)) gaps.push(`no allocation behind: ${idOf(call)}`);
    if (call.arguments[2].getText() !== `renderTargetBytes(targets.${role})`) gaps.push(`bytes of another face: ${idOf(call)}`);
  }
  return { built, ids, released, gaps };
};

// ---- 1. static inventory <-> registered ids --------------------------
const runtimeText = sources.get(RUNTIME);
{
  const { built, ids, released, gaps } = webglGaps(runtimeText);
  same('static WebGL: the allocation sites are the 12 faces of the design', sorted(built), sorted(WEBGL_FACES));
  same('static WebGL: 12 ids, one per face', sorted(ids), sorted(WEBGL_FACES.map((r) => `flip3d:${r}`)));
  same('static WebGL: the release covers the same 12 ids', sorted(released), sorted(ids));
  same('static WebGL: no gap between allocation, registration and release', gaps, []);

  // The comparison must be able to fail: seed three defects.
  const seed = (name, from, to, expected) => {
    const mutated = runtimeText.replace(from, () => to);
    check(`seeded defect applied: ${name}`, mutated !== runtimeText);
    same(`seeded defect detected: ${name}`, webglGaps(mutated).gaps, expected);
  };
  seed('a dropped registration',
    "registerGpuState('flip3d:curv', 'field', renderTargetBytes(targets.curv));", '',
    ['not registered once: curv']);
  seed('a 13th face without registration',
    'curv: makePyroFieldRT(', 'extra: makePyroFieldRT(1, 1, false),\n    curv: makePyroFieldRT(',
    ['not registered once: extra', 'not released: extra']);
  seed('a registration carrying another face',
    'renderTargetBytes(targets.atlasVelBase)', 'renderTargetBytes(targets.velA)',
    ['bytes of another face: flip3d:atlasVelBase']);
}
{
  const fn = functionNode(parse(WEBGPU, sources.get(WEBGPU)), 'ensureFlip3dGrid');
  same('static WebGPU: 12 storage buffers', sorted(membersBuiltBy(fn, ['mk'])), sorted(WEBGPU_BUFFERS));
  same('static WebGPU: 2 coupling textures', sorted(membersBuiltBy(fn, ['mkTex'])), sorted(WEBGPU_TEXTURES));
  const calls = callsIn(fn, 'registerGpuState');
  same('static WebGPU: one aggregate id', calls.map(idOf), [WEBGPU_ID]);
  const summed = new Set();
  walk(calls[0].arguments[2], (n) => {
    if (ts.isPropertyAccessExpression(n) && n.expression.getText() === 'g') summed.add(n.name.text);
  });
  same('static WebGPU: the aggregate sums all 14 resources', sorted(summed), sorted([...WEBGPU_BUFFERS, ...WEBGPU_TEXTURES]));
}
{
  const sf = parse(RESEED, sources.get(RESEED));
  const fn = functionNode(sf, 'ensureFlip3dReseedTargets');
  same('static reseed: 13 atlas faces + 2 particle faces + 8 single texels',
    sorted(membersBuiltBy(fn, ['makeReseedRT'])),
    sorted([...RESEED_ATLAS, ...RESEED_PARTICLE, ...RESEED_ONE]));
  same('static reseed: the one unnamed allocation is the reduction chain',
    callsIn(fn, 'makeReseedRT').length, 23 + 1);
  // Registration and release each stand in one loop over the
  // shared entry list; the ids themselves are read from the
  // registry in section 2.
  const loopOver = (call) => {
    let p = call.parent;
    while (p && !ts.isForOfStatement(p)) p = p.parent;
    return p ? [p.initializer.getText(), calleeName(p.expression)] : null;
  };
  const registered = callsIn(fn, 'registerGpuState');
  const released = callsIn(functionNode(sf, 'disposeFlip3dReseedTargets'), 'unregisterGpuState');
  same('static reseed: one id per target', registered.map(idOf), [`${RESEED_PREFIX}*`]);
  same('static reseed: the release covers the same ids', released.map(idOf), [`${RESEED_PREFIX}*`]);
  same('static reseed: both loop over the shared entry list', [...registered, ...released].map(loopOver),
    Array(2).fill(['const [role, target]', 'flip3dReseedTargetEntries']));
  same('static reseed: each id carries its own target', registered[0].arguments[2].getText(), 'renderTargetBytes(target)');
}

// Product-wide: no FLIP 3D allocation or id outside the sites above.
{
  const MAKERS = [
    'WebGLRenderTarget', 'WebGL3DRenderTarget', 'WebGLArrayRenderTarget',
    'makePyroFieldRT', 'makePyroScalarRT', 'makeReseedRT', 'createBuffer', 'createTexture',
  ];
  const sites = {};
  const ids = [];
  for (const [file, text] of sources) {
    if (!MAKERS.some((m) => text.includes(m)) && !text.includes('registerGpuState')) continue;
    walk(parse(file, text), (n) => {
      const callee = calleeName(n);
      if (callee === 'registerGpuState' && ts.isCallExpression(n)) {
        const id = idOf(n);
        if (/flip3d|^wgpu:flip/i.test(id)) ids.push(`${file} ${id}`);
      }
      if (!MAKERS.includes(callee)) return;
      // Named by the enclosing functions and the assigned names.
      const names = [];
      for (let p = n.parent; p; p = p.parent) {
        if ((ts.isFunctionDeclaration(p) || ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p)) && p.name) {
          names.push(p.name.getText());
        }
      }
      const flip3d = /flip3d/i.test(`${file} ${names.join(' ')}`)
        || (file.startsWith('lib/webgpu') && /flip/i.test(names.join(' ')));
      if (!flip3d) return;
      const outer = names.at(-1) ?? '<module>';
      const key = /^flip/.test(names[0] ?? '') && outer !== names[0] ? `${file} ${outer}/${names[0]}` : `${file} ${outer}`;
      sites[key] = (sites[key] ?? 0) + 1;
    });
  }
  // The WebGPU state creator holds three small helpers beside the
  // grid: two uniform buffers and a placeholder texture. They are
  // not solver state and carry no id; pinned as the known gap.
  same('product-wide: the FLIP 3D allocation sites', Object.entries(sites).sort(), [
    [`${RESEED} ensureFlip3dReseedTargets`, 24],
    [`${RESEED} makeReseedRT`, 1],
    [`${RUNTIME} createFlip3dTargets`, 12],
    [`${WEBGPU} initWebGPUCompute/flipDummyTex`, 1],
    [`${WEBGPU} initWebGPUCompute/flipUBuf`, 1],
    [`${WEBGPU} initWebGPUCompute/flipVelUBuf`, 1],
    [`${WEBGPU} ensureFlip3dGrid`, 2],
  ].sort());
  // The scene system registers the splat point cloud it feeds to
  // the solver as a static input (#517); it is not solver state,
  // but the id is a real registration and belongs in the inventory.
  same('product-wide: the FLIP 3D ids', sorted(ids), sorted([
    ...WEBGL_FACES.map((r) => `${RUNTIME} flip3d:${r}`),
    `${RESEED} ${RESEED_PREFIX}*`,
    `${WEBGPU} ${WEBGPU_ID}`,
    `${SCENE} flip3d:splatPoints`,
  ]));
}

// ---- 2. the real allocation functions --------------------------------
const outDir = mkdtempSync(join(tmpdir(), 'u41-t6-'));
const outfile = join(outDir, 'bundle.mjs');
const EXPOSED = {
  [RUNTIME]: 'createFlip3dTargets, unregisterFlip3dAccounting',
  [WEBGPU]: 'ensureFlip3dGrid, destroyFlip3dGrid',
};
await build({
  stdin: {
    contents: `
      export { createFlip3dTargets, unregisterFlip3dAccounting } from './${RUNTIME}';
      export { ensureFlip3dGrid, destroyFlip3dGrid } from './${WEBGPU}';
      export { disposeFlip3dTargets } from './components/gpgpuFlip3dPasses.ts';
      export { ensureFlip3dReseedTargets } from './${RESEED}';
      export { FLIP3D_RESEED_ACCOUNTING_PREFIX } from './lib/flip3dQuantityB.ts';
      export { listGpuStateEntries, renderTargetBytes, resetGpuStateAccounting } from './lib/gpuStateAccounting.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  plugins: [{
    name: 'expose-private-functions',
    setup(b) {
      b.onLoad({ filter: /(useGpgpuRuntime|webgpuCompute)\.ts$/ }, (args) => {
        const names = EXPOSED[relative(ROOT, args.path)];
        if (!names) return undefined;
        return { contents: `${readFileSync(args.path, 'utf8')}\nexport { ${names} };\n`, loader: 'ts' };
      });
    },
  }],
  bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'error',
  loader: { '.wasm': 'file', '.css': 'empty' },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
const M = await import(pathToFileURL(outfile).href);
rmSync(outDir, { recursive: true, force: true });

same('the reseed id prefix', M.FLIP3D_RESEED_ACCOUNTING_PREFIX, RESEED_PREFIX);
const entries = () => new Map(M.listGpuStateEntries().map((e) => [e.id, e.bytes]));
const total = (map) => [...map.values()].reduce((a, b) => a + b, 0);
const isTarget = (v) => Boolean(v && v.isWebGLRenderTarget);

// Atlas sizes written out from the design (§3-5 and the layout
// table), not read from the product.
const ATLAS = { 32: [256, 128], 48: [384, 288], 64: [512, 512], 96: [960, 960], 128: [2048, 1024] };
for (const [n, T] of [[32, 32], [48, 256], [64, 512], [96, 1024], [96, 256], [128, 1024]]) {
  const [W, H] = ATLAS[n];
  const tag = `${n} / T=${T}`;
  const formula = 176 * W * H + 96 * T * T;
  M.resetGpuStateAccounting();
  const cleared = [];
  let bound = null;
  const gl = {
    setRenderTarget: (rt) => { bound = rt; },
    render: () => { cleared.push(bound); },
  };
  const targets = M.createFlip3dTargets(gl, n, true, T);
  const live = Object.entries(targets).filter(([, v]) => isTarget(v));
  same(`${tag}: the built set is the 12 faces`, sorted(live.map(([k]) => k)), sorted(WEBGL_FACES));
  same(`${tag}: every face is zero-initialised once`, new Set(cleared).size === 12 && cleared.length === 12, true);
  same(`${tag}: each id carries its own face's renderTargetBytes`,
    sorted([...entries()].map(([id, b]) => `${id} ${b}`)),
    sorted(live.map(([k, rt]) => `flip3d:${k} ${M.renderTargetBytes(rt)}`)));
  check(`${tag}: no depth or stencil attachment (the helper counts colour only)`,
    live.every(([, rt]) => !rt.depthBuffer && !rt.stencilBuffer));
  const measured = live.reduce((sum, [, rt]) => sum + M.renderTargetBytes(rt), 0);
  same(`${tag}: 176WH + 96T^2 = sum of renderTargetBytes`, measured, formula);
  same(`${tag}: 176WH + 96T^2 = the registered total`, total(entries()), formula);
  if (n === 96 && T === 1024) {
    same('96 / T=1024: 262,864,896 B (250.6875 MiB)', [measured, measured / 2 ** 20], [262864896, 250.6875]);
    console.log(`      W=${W} H=${H} T=${T}: 176WH=${176 * W * H} 96T^2=${96 * T * T} formula=${formula} renderTargetBytes=${measured} registry=${total(entries())}`);
  }

  // The reseed helper rides on the same target set.
  const set = M.ensureFlip3dReseedTargets(targets, T);
  const named = Object.entries(set).filter(([, v]) => isTarget(v));
  const sizeOf = (keys) => keys.every((k) => isTarget(set[k])) && [...new Set(keys.map((k) => `${set[k].width}x${set[k].height}`))].join();
  same(`${tag}: reseed faces by size`,
    [named.length, sizeOf(RESEED_ATLAS), sizeOf(RESEED_PARTICLE), sizeOf(RESEED_ONE)],
    [23, `${W}x${H}`, `${T}x${T}`, '1x1']);
  const reseedLive = [...named.map(([, rt]) => rt), ...set.reduceChain];
  const reseedBytes = reseedLive.reduce((sum, rt) => sum + M.renderTargetBytes(rt), 0);
  const reseedEntries = [...entries()].filter(([id]) => id.startsWith(RESEED_PREFIX));
  same(`${tag}: each reseed id carries its own target's renderTargetBytes`,
    sorted(reseedEntries.map(([id, b]) => `${id} ${b}`)),
    sorted([
      ...named.map(([k, rt]) => `${RESEED_PREFIX}${k} ${M.renderTargetBytes(rt)}`),
      ...set.reduceChain.map((rt, i) => `${RESEED_PREFIX}reduce${i} ${M.renderTargetBytes(rt)}`),
    ]));
  same(`${tag}: ${RESEED_PREFIX}* sums to its targets' renderTargetBytes`, total(new Map(reseedEntries)), reseedBytes);
  same(`${tag}: 12 ids + one per reseed target with reseeding on`, sorted(entries().keys()), sorted([...WEBGL_FACES.map((r) => `flip3d:${r}`), ...reseedIds(n)]));
  same(`${tag}: the reseed bytes come on top of the formula`, total(entries()), formula + reseedBytes);

  let disposed = 0;
  for (const rt of [...live.map(([, v]) => v), ...reseedLive]) rt.addEventListener('dispose', () => { disposed += 1; });
  M.disposeFlip3dTargets(targets);
  M.unregisterFlip3dAccounting();
  same(`${tag}: the teardown frees every target and leaves no id`, [disposed, entries().size], [12 + reseedLive.length, 0]);

  // The WebGPU grid, on a recording device.
  globalThis.GPUBufferUsage ??= { STORAGE: 128, COPY_SRC: 4, COPY_DST: 8 };
  globalThis.GPUTextureUsage ??= { TEXTURE_BINDING: 4, COPY_DST: 2 };
  const made = [];
  const record = (kind, width, height, bytes, format) => {
    const r = { kind, width, height, size: bytes, format, destroyed: 0, destroy() { r.destroyed += 1; } };
    made.push(r);
    return r;
  };
  const state = {
    flipGrid: null,
    device: {
      createBuffer: (d) => record('buffer', 0, 0, d.size, ''),
      createTexture: (d) => record('texture', d.size[0], d.size[1], d.size[0] * d.size[1] * 16, d.format),
    },
  };
  const grid = M.ensureFlip3dGrid(state, n);
  same(`${tag}: WebGPU builds 12 buffers + 2 rgba32float textures`,
    [made.filter((r) => r.kind === 'buffer').length, made.filter((r) => r.format === 'rgba32float').length, made.length],
    [12, 2, 14]);
  const madeBytes = made.reduce((sum, r) => sum + r.size, 0);
  same(`${tag}: ${WEBGPU_ID} = the 14 resources = 224WH`,
    [[...entries()], madeBytes], [[[WEBGPU_ID, 224 * W * H]], 224 * W * H]);
  M.destroyFlip3dGrid(grid);
  same(`${tag}: the WebGPU teardown frees all 14 and leaves no id`,
    [made.every((r) => r.destroyed === 1), entries().size], [true, 0]);
}

console.log(`u41-flip3d-accounting: ${checks} checks, ${failures} failures${failures ? '' : ' - ALL PASS'}`);
process.exit(failures ? 1 : 0);

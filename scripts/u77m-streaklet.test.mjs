// u77m-streaklet.test.mjs — U7-7 M stage 2, the Streaklet type
// (gpgpuGeomMode 'streaklet').
//   D   default identity: points / streak strings unchanged
//   S7  the count changes the number of small points; the seed
//       decides the layout, reproducibly
//   S8  size 0 draws nothing
//   L   the fixed layout distribution
//   W   wiring: routing, draw range, panel, catalogs; the
//       existing Streak is a separate thing and unchanged
// The pixel-level counterpart (software rasteriser) is
// scripts/run-u77m-particle-types-gl.mjs.
// Run: node scripts/u77m-streaklet.test.mjs
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u77m-streaklet-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export * as THREE from 'three';
      export { DRAW_VERT, DRAW_FRAG, buildDrawVert, buildDrawFrag } from './components/gpgpuShaders.ts';
      export { STREAK_VERT, STREAK_FRAG } from './components/gpgpuShaderTrails.ts';
      export { applyLodPolicy } from './components/gpgpuVisualUpdates.ts';
      export * from './lib/gpgpuParticleType.ts';
      export { buildStreakletDrawGeometry } from './lib/gpgpuParticleTypeGeometry.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfig.ts';
      export { getGpgpuRenderOutputPlan } from './lib/sceneRenderRouting.ts';
      export { AI_PARAM_SPECS } from './lib/aiControlCatalog.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
  define: { 'import.meta.env': '{}' },
});
const M = await import(pathToFileURL(BUNDLE).href);
const { THREE } = M;
const src = (f) => readFileSync(join(ROOT, f), 'utf8');
const sha16 = (s) => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 16);
const cfg = (over = {}) => ({ ...M.DEFAULT_CONFIG, gpgpuEnabled: true, ...over });

// ── D ──
check('D points fragment hash is the pre-landing value', sha16(M.DRAW_FRAG) === '3675efb509019cda', sha16(M.DRAW_FRAG));
check('D points vertex hash is the pre-landing value', sha16(M.DRAW_VERT) === '24ad38d4b2840ab2', sha16(M.DRAW_VERT));
check('D streak hashes are the pre-landing values', sha16(M.STREAK_VERT) === '6a6c131f7e383964' && sha16(M.STREAK_FRAG) === 'cb09377f37b0656c');
check('D streaklet false assembles the stock vertex', M.buildDrawVert({ streaklet: false }) === M.DRAW_VERT && !/streaklet/i.test(M.DRAW_VERT));
check('D the fragment does not know the type', M.buildDrawFrag({ streaklet: true }) === M.DRAW_FRAG);
for (const mode of ['point', 'cube', 'quad', 'obj']) check(`D variant stays off for '${mode}'`, M.streakletSelected({ gpgpuGeomMode: mode }) === false);

// ── S7 ──
const grid = (n) => {
  const g = new THREE.BufferGeometry();
  const t = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { t[i * 2] = (i + 0.5) / n; t[i * 2 + 1] = 0.5; }
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute('aTexCoord', new THREE.BufferAttribute(t, 2));
  return g;
};
for (const count of [0, 1, 5, 12, 32]) {
  const g = M.buildStreakletDrawGeometry(grid(7), count, 1);
  check(`S7 count ${count}: ${count + 1} dots per particle, one instance per particle`,
    g.getAttribute('position').count === count + 1 && g.getAttribute('aStreaklet').count === count + 1 && g.instanceCount === 7);
}
const L = (n, s) => Array.from(M.buildStreakletLayout(n, s));
check('S7 the same seed gives the same layout', L(12, 5).join() === L(12, 5).join());
{
  const all = new Set(Array.from({ length: 200 }, (_, s) => L(8, s).join()));
  check('S7 200 seeds give 200 layouts', all.size === 200, `${all.size}`);
}
check('S7 changing the count leaves the existing dots in place', L(12, 5).slice(0, 18).join() === L(5, 5).join());
check('S7 entry 0 is the main point', L(8, 3).slice(0, 3).join() === '0,0,1');

// ── S8 ──
const plan = (over) => M.getGpgpuRenderOutputPlan(cfg({ gpgpuGeomMode: 'streaklet', ...over }));
check('S8 size 0 mounts no points and no solids', plan({ gpgpuStreakletSize: 0 }).pointSprites === false && plan({ gpgpuStreakletSize: 0 }).instancedSolids === false);
check('S8 any positive size mounts the points draw only', [0.1, 4, 20].every((s) => plan({ gpgpuStreakletSize: s }).pointSprites === true && plan({ gpgpuStreakletSize: s }).instancedSolids === false));
check('S8 the streaklet size does not touch the point type', M.getGpgpuRenderOutputPlan(cfg({ gpgpuStreakletSize: 0 })).pointSprites === true);
const V = M.buildDrawVert({ streaklet: true });
check('S8 the size multiplies every dot diameter', V.includes('* uStreakletSize;\n    gl_PointSize = max(0.5, streakletMainPx * aStreaklet.z);'));

// ── L: distribution (4,000 dots) ──
{
  const r = [], d = [], a = [];
  for (let s = 0; s < 125; s++) {
    const t = L(32, s);
    for (let i = 1; i <= 32; i++) { r.push(Math.hypot(t[i * 3], t[i * 3 + 1])); a.push(Math.atan2(t[i * 3 + 1], t[i * 3])); d.push(t[i * 3 + 2]); }
  }
  const eps = 1e-5;
  check('L distances lie in [0.6, 2.0] main diameters', Math.min(...r) >= 0.6 - eps && Math.max(...r) <= 2 + eps, `${Math.min(...r)}..${Math.max(...r)}`);
  check('L small points never reach the main point centre disc', Math.min(...r.map((v, i) => v - d[i] / 2)) > 0.4);
  check('L diameters lie in [0.15, 0.35]', Math.min(...d) >= 0.15 - eps && Math.max(...d) <= 0.35 + eps);
  // Uniform by area: half the dots inside r = sqrt((0.36 + 4) / 2).
  const inner = r.filter((v) => v < Math.sqrt(2.18)).length / r.length;
  check('L uniform by area', Math.abs(inner - 0.5) < 0.03, `${inner}`);
  const quads = [0, 1, 2, 3].map((q) => a.filter((v) => Math.floor((v + Math.PI) / (Math.PI / 2)) % 4 === q).length / a.length);
  check('L uniform in angle', quads.every((q) => Math.abs(q - 0.25) < 0.03), quads.join());
}

// ── W ──
{
  const drawGeo = grid(16), streakGeo = grid(32);
  const streakletGeo = M.buildStreakletDrawGeometry(drawGeo, 4, 1);
  const velSimMat = { uniforms: { uNBodyEnabled: {}, uSphEnabled: {}, uBoidsEnabled: {} } };
  const active = M.applyLodPolicy({ config: cfg({ autoLod: false, gpgpuCount: 10 }), lodSystem: {}, texSize: 4, velSimMat, drawGeo, streakGeo, streakletGeo });
  check('W the particle count caps the instances, dots stay whole', active === 10 && streakletGeo.instanceCount === 10 && streakletGeo.drawRange.count === Infinity);
  check('W the source geometry is not modified', drawGeo.getAttribute('aStreaklet') === undefined && drawGeo.isInstancedBufferGeometry === undefined);
  const oit = M.buildDrawVert({ streaklet: true, oitAccum: true });
  check('W the OIT draw carries the same dots', oit.includes('gl_Position.xy += aStreaklet.xy') && oit.includes('vViewDepth = dist;'));
  check('W out of range settings are clamped', M.normalizeStreakletCount(999) === 32 && M.normalizeStreakletCount(-1) === 0
    && M.normalizeStreakletSize(-3) === 0 && M.normalizeStreakletSize(undefined) === 4 && M.normalizeStreakletSeed(1.6) === 2);
  const ui = src('components/controlPanelGlobalDisplayGpgpuAdvancedRender.tsx');
  check('W the panel offers the type and its three settings', ui.includes("{ label: 'Streaklet', val: 'streaklet' }")
    && ['Count', 'Size', 'Seed'].every((k) => ui.includes(`label="Streaklet ${k}" value={config.gpgpuStreaklet${k}}`)));
  const byKey = new Map(M.AI_PARAM_SPECS.map((s) => [s.key, s]));
  check('W the AI catalog lists the type and the settings', byKey.get('gpgpuGeomMode').values.includes('streaklet')
    && ['gpgpuStreakletCount', 'gpgpuStreakletSize', 'gpgpuStreakletSeed'].every((k) => byKey.get(k)?.kind === 'number'));
  const both = M.getGpgpuRenderOutputPlan(cfg({ gpgpuGeomMode: 'streaklet', gpgpuStreakEnabled: true }));
  check('W the existing Streak stays its own overlay', both.streakLines === true && both.pointSprites === true && plan({}).streakLines === false);
}
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

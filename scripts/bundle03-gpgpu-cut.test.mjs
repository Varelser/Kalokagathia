#!/usr/bin/env node
/**
 * bundle03-gpgpu-cut.test.mjs — regression guard for BUNDLE-03
 * (scene-gpgpu cut: verbatim move of the two morph option builders to
 * lib/gpgpuMorphOptions.ts and of getTexSize to lib/gpuTier.ts).
 *
 * Asserts the wiring the cut relies on:
 *  1. CpuFallbackScene imports the builders from lib/gpgpuMorphOptions
 *     and has no import from useGpgpuRuntime (the startup static edge
 *     that pinned the scene-gpgpu chunk into the initial load).
 *  2. lib/gpgpuMorphOptions.ts defines both builders; useGpgpuRuntime
 *     no longer defines them or getTexSize, but re-exports all three
 *     so existing importers keep working.
 *  3. lib/gpuTier.ts defines getTexSize.
 *  4. The two panels and sceneMetaballSystem import the tex-size
 *     helpers from lib/gpuTier; sceneGpgpuSystem takes getTexSize
 *     from lib/gpuTier too.
 *  5. vite.config.ts group routing: lib/gpgpuMorphOptions is NOT
 *     claimed by the scene-gpgpu group (a components/gpgpu* name
 *     would be), and lib/gpuTier routes to app-core.
 *
 * Run: node bundle03-gpgpu-cut.test.mjs [projectRoot]
 * Default projectRoot: the integrated tree root (parent of scripts/)
 * Exits 0 on pass, 1 on failure. No dependencies.
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const ok = (cond, label) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) failures++;
};
const read = (rel) => readFileSync(join(root, rel), 'utf8');

// --- 1. CpuFallbackScene wiring -------------------------------------------
const cpu = read('components/CpuFallbackScene.tsx');
ok(
  cpu.includes("import { buildContourGeometryOption, buildTextOnPathOption } from '../lib/gpgpuMorphOptions';"),
  'CpuFallbackScene imports the builders from lib/gpgpuMorphOptions',
);
ok(!/from '\.\/useGpgpuRuntime'/.test(cpu), 'CpuFallbackScene has no import from useGpgpuRuntime');

// --- 2. New module + runtime re-exports ------------------------------------
const morphPath = join(root, 'lib', 'gpgpuMorphOptions.ts');
ok(existsSync(morphPath), 'lib/gpgpuMorphOptions.ts exists');
const morph = read('lib/gpgpuMorphOptions.ts');
ok(morph.includes('export function buildTextOnPathOption('), 'gpgpuMorphOptions defines buildTextOnPathOption');
ok(morph.includes('export function buildContourGeometryOption('), 'gpgpuMorphOptions defines buildContourGeometryOption');

const runtime = read('components/useGpgpuRuntime.ts');
ok(!runtime.includes('export function buildTextOnPathOption('), 'useGpgpuRuntime no longer defines buildTextOnPathOption');
ok(!runtime.includes('export function buildContourGeometryOption('), 'useGpgpuRuntime no longer defines buildContourGeometryOption');
ok(!runtime.includes('export function getTexSize('), 'useGpgpuRuntime no longer defines getTexSize');
ok(
  runtime.includes("export { buildContourGeometryOption, buildTextOnPathOption } from '../lib/gpgpuMorphOptions';"),
  'useGpgpuRuntime re-exports the builders from lib/gpgpuMorphOptions',
);
ok(
  /export \{[^}]*getTexSize[^}]*\} from '\.\.\/lib\/gpuTier';/.test(runtime),
  'useGpgpuRuntime re-exports getTexSize from lib/gpuTier',
);

// --- 3. gpuTier defines getTexSize ------------------------------------------
const tier = read('lib/gpuTier.ts');
ok(tier.includes('export function getTexSize(count: number): number {'), 'lib/gpuTier defines getTexSize');

// --- 4. Panels / Metaball / GpgpuSystem direct imports -----------------------
ok(
  read('components/controlPanelPlayTabTools.tsx').includes("import { getTexSize } from '../lib/gpuTier';"),
  'controlPanelPlayTabTools imports getTexSize from lib/gpuTier',
);
ok(
  read('components/controlPanelGlobalDisplayGpgpuForcesCore.tsx').includes("import { getTexSize } from '../lib/gpuTier';"),
  'controlPanelGlobalDisplayGpgpuForcesCore imports getTexSize from lib/gpuTier',
);
ok(
  read('components/sceneMetaballSystem.tsx').includes("import { getMaxGpgpuTexSize } from '../lib/gpuTier';"),
  'sceneMetaballSystem imports getMaxGpgpuTexSize from lib/gpuTier',
);
ok(
  read('components/sceneGpgpuSystem.tsx').includes("import { getTexSize } from '../lib/gpuTier';"),
  'sceneGpgpuSystem imports getTexSize from lib/gpuTier',
);

// --- 5. vite.config.ts group routing -----------------------------------------
const config = read('vite.config.ts');
const groups = [];
const re = /name: '([^']+)',\s*priority: (\d+),\s*test: (\/((?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\])+)\/)\s*\}/g;
let m;
while ((m = re.exec(config)) !== null) {
  groups.push({ name: m[1], priority: Number(m[2]), test: new RegExp(m[3].slice(1, -1)) });
}
ok(groups.length >= 16, `extracted ${groups.length} codeSplitting groups (expect >= 16)`);
const byPriority = [...groups].sort((a, b) => b.priority - a.priority);
function route(path) {
  for (const g of byPriority) if (g.test.test(path)) return g.name;
  return null;
}
ok(route('/lib/gpgpuMorphOptions.ts') !== 'scene-gpgpu', 'lib/gpgpuMorphOptions is not claimed by scene-gpgpu');
ok(route('/lib/gpuTier.ts') === 'app-core', 'lib/gpuTier routes to app-core');
ok(route('/components/useGpgpuRuntime.ts') === 'scene-gpgpu', 'components/useGpgpuRuntime still routes to scene-gpgpu');
ok(route('/lib/gpgpuMorphOptions.ts') === 'app-core', 'lib/gpgpuMorphOptions is claimed by app-core (BUNDLE-03B — in the combined 03+03B unit the config does mention it; the standalone-03 premise "config untouched" is superseded by 03B manifest §4)');

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

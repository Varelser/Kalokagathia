#!/usr/bin/env node
/**
 * bundle01-group-routing.test.mjs — regression guard for BUNDLE-01's
 * vite.config.ts codeSplitting groups.
 *
 * Extracts the { name, priority, test } triples from the config text
 * (default: ../vite.config.ts in the integrated tree; pass a path to check an integrated
 * tree's config instead), replays Rolldown's documented semantics
 * (highest priority group whose test matches claims the module), and
 * asserts the routing of representative module paths.
 *
 * Run: node bundle01-group-routing.test.mjs [path-to-vite.config.ts]
 * Exits 0 on pass, 1 on failure. No dependencies.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const configPath = process.argv[2]
  ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'vite.config.ts');
const text = readFileSync(configPath, 'utf8');

const groups = [];
const re = /name: '([^']+)',\s*priority: (\d+),\s*test: (\/(?:\\.|[^/\\])+?\/)\s*\}/g;
let m;
while ((m = re.exec(text)) !== null) {
  groups.push({ name: m[1], priority: Number(m[2]), test: new RegExp(m[3].slice(1, -1)) });
}
let failures = 0;
const ok = (cond, label) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) failures++;
};
ok(groups.length >= 16, `extracted ${groups.length} groups (expect >= 16)`);

const byPriority = [...groups].sort((a, b) => b.priority - a.priority);
function route(path) {
  for (const g of byPriority) if (g.test.test(path)) return g.name;
  return null; // unclaimed: chunks naturally (per-entry for dynamic imports)
}

// [module path, expected claiming group (null = must stay unclaimed)]
const cases = [
  // The lazy GPGPU system's own files must NOT be claimed by scene-gpgpu.
  ['/project/components/sceneGpgpuSystem.tsx', null],
  ['/project/components/sceneGpgpuSmoothTube.tsx', null],
  ['/project/components/sceneGpgpuMorphFibers.tsx', null],
  // Shared gpgpu helpers stay in scene-gpgpu (startup path via CpuFallbackScene).
  ['/project/components/useGpgpuRuntime.ts', 'scene-gpgpu'],
  ['/project/components/gpgpuSimulationPasses.ts', 'scene-gpgpu'],
  // Lazy surface/core systems stay unclaimed (per-entry chunks).
  ['/project/components/sceneSurfaceShellSystem.tsx', null],
  ['/project/components/sceneVolumeFogSystem.tsx', null],
  ['/project/components/sceneLineSystem.tsx', null],
  ['/project/components/sceneVoxelLatticeSystem.tsx', null],
  ['/project/components/sceneGlyphOutlineSystem.tsx', null],
  ['/project/components/sceneReactionDiffusionSystem.tsx', null],
  // Layer 1 stays eager in scene-core-families.
  ['/project/components/sceneParticleSystem.tsx', 'scene-core-families'],
  // The two startup-needed shared helpers are claimed by app-core.
  ['/project/components/controlPanelPartsSourceMedia.tsx', 'app-core'],
  ['/project/components/controlPanelPartsSourceShared.tsx', 'app-core'],
  // Export-only vendor libs split out; opentype.js deliberately stays in vendor.
  ['/project/node_modules/@gltf-transform/core/dist/index.js', 'export-vendor'],
  ['/project/node_modules/mp4-muxer/build/mp4-muxer.mjs', 'export-vendor'],
  ['/project/node_modules/webm-muxer/build/webm-muxer.mjs', 'export-vendor'],
  ['/project/node_modules/manifold-3d/lib/gltf-io.js', 'export-vendor'],
  ['/project/node_modules/opentype.js/dist/opentype.module.js', 'vendor'],
  // Note: transitive deps (fflate, ktx-parse, ...) are placed by Rolldown's
  // dependency capture, not by group tests, so they are not asserted here.
  // Vite's preload helper is claimed by the runtime group.
  ['/vite/preload-helper.js', 'rolldown-runtime'],
  // Pre-existing groups keep their routing.
  ['/project/node_modules/three/build/three.module.js', 'three-core'],
  ['/project/node_modules/react/index.js', 'react-vendor'],
  ['/project/lib/starterLibrary.ts', 'starter-library-data'],
  ['/project/lib/productPackDetailControlPacks.ts', 'depiction-catalog'],
  ['/project/lib/renderModeRegistry.ts', 'depiction-catalog'],
];
for (const [path, expected] of cases) {
  const got = route(path);
  ok(got === expected, `${path} -> ${got} (expect ${expected})`);
}

// The removed/renamed groups must not come back.
ok(!groups.some((g) => g.name === 'scene-surface-families'), 'scene-surface-families group is absent');
const gpgpu = groups.find((g) => g.name === 'scene-gpgpu');
ok(gpgpu && !gpgpu.test.test('/components/sceneGpgpuSystem.tsx'), 'scene-gpgpu test excludes sceneGpgpu* files');

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

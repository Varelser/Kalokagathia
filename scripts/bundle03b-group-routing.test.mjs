#!/usr/bin/env node
/**
 * bundle03b-group-routing.test.mjs — regression guard for BUNDLE-03B's
 * vite.config.ts change (app-core claims the eight shared lib modules).
 *
 * Same method as bundle01-group-routing.test.mjs: extract the
 * { name, priority, test } triples from the config text (default:
 * ../vite.config.ts in the integrated tree; pass a path to check
 * another tree's config instead), replay Rolldown's documented group-test semantics
 * (highest priority matching group claims the module), and assert the
 * routing of the modules this unit cares about.
 *
 * Note: this replays group TESTS only. Where a module finally lands can
 * also be decided by Rolldown's dependency capture (unclaimed deps of a
 * claimed module follow it); the build-time proof for that is the
 * chunk-graph / analyze-chunks output recorded in the unit's work/.
 *
 * Run: node bundle03b-group-routing.test.mjs [path-to-vite.config.ts]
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
ok(groups.length >= 16, `extracted ${groups.length} groups (expect >= 16, same count as BUNDLE-01: no group added or removed)`);

const byPriority = [...groups].sort((a, b) => b.priority - a.priority);
function route(path) {
  for (const g of byPriority) if (g.test.test(path)) return g.name;
  return null; // unclaimed: placed by dependency capture / per-entry chunks
}

// [module path, expected claiming group (null = must stay unclaimed)]
const cases = [
  // BUNDLE-03B: the eight shared lib modules are claimed by app-core so
  // the scene-gpgpu group can no longer capture them.
  ['/project/lib/svgMorph.ts', 'app-core'],
  ['/project/lib/freestyleEdges.ts', 'app-core'],
  ['/project/lib/blueNoise.ts', 'app-core'],
  ['/project/lib/glslInjection.ts', 'app-core'],
  ['/project/lib/glslSharedSnippets.ts', 'app-core'],
  ['/project/lib/kinetixGradients.ts', 'app-core'],
  ['/project/lib/contourTrace.ts', 'app-core'],
  ['/project/lib/gpgpuMorphOptions.ts', 'app-core'],
  // BUNDLE-03B round 2: the startup rendering helpers the family also
  // uses are claimed by app-core for the same reason (their placement in
  // scene-gpgpu was the second, larger set of surviving static edges).
  ['/project/lib/terrainDerivedMaps.ts', 'app-core'],
  ['/project/lib/terrainMesh.ts', 'app-core'],
  ['/project/lib/shadowOcclusion.ts', 'app-core'],
  ['/project/lib/pyroVolumeMath.ts', 'app-core'],
  ['/project/lib/horizonBackground.ts', 'app-core'],
  ['/project/lib/iblEnvironment.ts', 'app-core'],
  ['/project/lib/objMesh.ts', 'app-core'],
  ['/project/lib/oitComposite.ts', 'app-core'],
  ['/project/lib/sceneDepth.ts', 'app-core'],
  ['/project/lib/gradImageTexture.ts', 'app-core'],
  ['/project/lib/mapImageTexture.ts', 'app-core'],
  ['/project/lib/velocityUnitDowngrade.ts', 'app-core'],
  ['/project/lib/flip3dAtlasDowngrade.ts', 'app-core'],
  ['/project/lib/useDebouncedValue.ts', 'app-core'],
  // Known substring effect: the objMesh alternative also claims
  // objMeshDeform. It is startup-side already (only ObjMesh uses it),
  // so this only changes which initial chunk it sits in.
  ['/project/lib/objMeshDeform.ts', 'app-core'],
  // Modules whose only startup-side imports are type-only must NOT be
  // claimed: they create no runtime edge and stay with the family.
  ['/project/lib/gpgpuCrowdFlow.ts', null],
  ['/project/components/gpgpuShaderSimulationVelocityPreamble.ts', 'scene-gpgpu'],
  // The lib additions must not leak into components routing: the panel
  // file whose name merely contains "GlslSharedSnippets" stays unclaimed.
  ['/project/components/controlPanelGlobalDisplayGlslSharedSnippets.tsx', null],
  // The GPGPU family itself is unchanged: shared helpers stay claimed by
  // scene-gpgpu, the lazy system's own files stay unclaimed.
  ['/project/components/useGpgpuRuntime.ts', 'scene-gpgpu'],
  ['/project/components/gpgpuSimulationPasses.ts', 'scene-gpgpu'],
  ['/project/components/sceneGpgpuSystem.tsx', null],
  ['/project/components/sceneGpgpuSmoothTube.tsx', null],
  // Pre-existing app-core claims are untouched.
  ['/project/lib/gpuTier.ts', 'app-core'],
  ['/project/lib/webgpuCompute.ts', 'app-core'],
  ['/project/components/controlPanelPartsSourceMedia.tsx', 'app-core'],
  ['/project/components/controlPanelPartsSourceShared.tsx', 'app-core'],
  // Neighbouring groups keep their routing.
  ['/project/lib/renderModeRegistry.ts', 'depiction-catalog'],
  ['/project/lib/starterLibrary.ts', 'starter-library-data'],
  ['/project/components/sceneParticleSystem.tsx', 'scene-core-families'],
  ['/project/node_modules/three/build/three.module.js', 'three-core'],
  ['/project/node_modules/opentype.js/dist/opentype.module.js', 'vendor'],
];
for (const [path, expected] of cases) {
  const got = route(path);
  ok(got === expected, `${path} -> ${got} (expect ${expected})`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

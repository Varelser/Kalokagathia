import fs from 'node:fs';
import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * Preset-count injection (Phase A): index.html carries the literal
 * token __PRESET_COUNT__ wherever the copy states how many generated
 * presets ship with the app (description / og:description). At build
 * time the token is replaced with the real count from
 * public/generated-collection.json — which the prebuild step
 * (scripts/build-generated-index.mjs) has just regenerated — so the
 * public copy can never go stale the way the hand-written "750" did.
 * If the index cannot be read, the count phrase is dropped instead
 * of leaving a wrong number (or the raw token) in the page.
 */
function presetCountPlugin(): Plugin {
  return {
    name: 'kalokagathia-preset-count',
    transformIndexHtml(html) {
      let count = '';
      try {
        const raw = fs.readFileSync(path.resolve(import.meta.dirname, 'public/generated-collection.json'), 'utf8');
        const parsed = JSON.parse(raw) as { count?: unknown };
        if (typeof parsed.count === 'number' && parsed.count > 0) {
          count = parsed.count.toLocaleString('en-US');
        }
      } catch {
        // Fall through to the count-free wording below.
      }
      if (count) return html.replaceAll('__PRESET_COUNT__', count);
      return html
        .replaceAll('__PRESET_COUNT__種の', '')
        .replaceAll('__PRESET_COUNT__ ', '');
    },
  };
}

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, '.', '');
  const libraryScope = env.VITE_LIBRARY_SCOPE ?? process.env.VITE_LIBRARY_SCOPE ?? 'private';
    return {
      server: {
        port: 3000,
        host: '0.0.0.0',
      },
      plugins: [tailwindcss(), react(), presetCountPlugin()],
      define: {
        '__LIBRARY_SCOPE__': JSON.stringify(libraryScope),
      },
      resolve: {
        alias: {
          '@': path.resolve(import.meta.dirname, '.'),
        }
      },
      build: {
        chunkSizeWarningLimit: 700,
        // Vite 8 (Rolldown): the former rollupOptions.manualChunks rules,
        // translated into codeSplitting groups. Two Rolldown semantics differ
        // from Rollup and shape this table:
        //  - manualChunks is not honored by Rolldown (silently ignored).
        //  - A codeSplitting group also captures the still-unclaimed
        //    dependencies of its modules, so vendor groups must outrank the
        //    app groups that depend on them, or e.g. three would be pulled
        //    into the scene chunks. Within each tier the order matches the
        //    original manualChunks rule order.
        rolldownOptions: {
          output: {
            codeSplitting: {
              groups: [
                // BUNDLE-01: Vite's preload helper (__vitePreload) is a
                // virtual module used by every dynamic import. Unclaimed,
                // Rolldown placed it in the export-vendor chunk (the
                // first shared chunk that referenced it), which made
                // every chunk — including the entry — statically import
                // export-vendor and dragged it into the initial graph.
                // Claim it into the runtime chunk, where it belongs.
                { name: 'rolldown-runtime', priority: 99, test: /preload-helper/ },
                { name: 'three-core', priority: 100, test: /\/node_modules\/three\// },
                { name: 'r3f-fiber', priority: 95, test: /@react-three\/fiber/ },
                { name: 'r3f-drei', priority: 90, test: /(@react-three\/drei|three-stdlib|@react-three\/postprocessing|\/node_modules\/postprocessing\/)/ },
                { name: 'r3f-utils', priority: 85, test: /\/(maath|react-use-measure|debounce|its-fine|react-reconciler)\// },
                { name: 'react-vendor', priority: 80, test: /\/node_modules\/(react|react-dom|scheduler|zustand)\// },
                { name: 'ui-vendor', priority: 75, test: /lucide-react/ },
                { name: 'jszip', priority: 76, test: /\/node_modules\/(jszip|pako|lie|setimmediate|readable-stream|inherits|core-util-is|process-nextick-args|util-deprecate|isarray|string_decoder|safe-buffer)\// },
                // BUNDLE-01: export/encode-only vendor libs. Their only
                // importers are lazy code (lib/videoEncode via dynamic
                // import, lib/csgExport via dynamic import), but in the
                // catch-all vendor group they shared one chunk with
                // opentype.js — which IS statically reachable through
                // lib/textExtrude — so the whole vendor chunk (muxers,
                // gltf-transform, manifold glue included) was preloaded
                // at startup. Claiming them into their own group above
                // vendor lets that chunk stay out of the initial graph.
                // opentype.js deliberately stays in vendor: deferring it
                // needs an async API change (see BUNDLE-01 manifest).
                { name: 'export-vendor', priority: 78, test: /\/node_modules\/(@gltf-transform|mp4-muxer|webm-muxer|manifold-3d|@jscadui|property-graph)\// },
                { name: 'vendor', priority: 70, test: /\/node_modules\// },
                { name: 'public-library-data', priority: 62, test: /\/public-library\.json/ },
                // App-core modules are needed by the initial chunks (state,
                // routing, scene generation, particle physics/shaders). They
                // must be claimed BEFORE the depiction/gpgpu/surface groups,
                // whose dependency capture otherwise drags them into those
                // chunks and makes the whole group a static startup import.
                // BUNDLE-01: the components alternative also claims
                // controlPanelPartsSourceMedia / controlPanelPartsSourceShared.
                // Those two shared helpers are statically imported by the
                // startup graph (CpuFallbackScene, useGpgpuRuntime); in the
                // natural shared chunk they dragged the whole
                // controlPanelParts chunk — and through
                // controlPanelMotionCatalog the depiction-catalog chunk —
                // into the initial preload set. Claiming just the two
                // helpers here leaves the rest of controlPanelParts (and
                // the catalog) to the lazy panel chunks.
                // BUNDLE-03B: the lib alternative also claims the shared
                // lib modules that BOTH the startup graph and the GPGPU
                // family use. Unclaimed, the scene-gpgpu group below
                // captured them as dependencies of the family modules,
                // and the startup side's static imports of them kept the
                // whole scene-gpgpu chunk in the initial preload set even
                // after BUNDLE-03 removed the direct startup import of
                // useGpgpuRuntime. Two sets, both verified against the
                // build's chunk graph (see the BUNDLE-03B manifest):
                //  - the GPGPU-shared helpers: svgMorph / freestyleEdges /
                //    blueNoise / glslInjection / glslSharedSnippets /
                //    kinetixGradients / contourTrace / gpgpuMorphOptions
                //    (startup users: CpuFallbackScene, the Layer 1
                //    particle shaders, the post-FX grade pass);
                //  - the startup rendering helpers the family also uses:
                //    terrainDerivedMaps / terrainMesh / shadowOcclusion /
                //    pyroVolumeMath / horizonBackground / iblEnvironment /
                //    objMesh / oitComposite / sceneDepth /
                //    gradImageTexture / mapImageTexture /
                //    velocityUnitDowngrade / flip3dAtlasDowngrade /
                //    useDebouncedValue (startup users: AppScenePostFx,
                //    TerrainMesh, the OIT/depth captures, AppRootLayout).
                //    The objMesh alternative also matches objMeshDeform,
                //    which is startup-side already (ObjMesh), so nothing
                //    changes for it beyond the chunk it sits in.
                //  - the temporal post-processing libs: svgf /
                //    temporalHistory / splatNormals / svgfAlbedo
                //    (startup users: AppScene, postFxStack, svgfPass,
                //    taaPass, SplatNormalCapture). These reached the
                //    startup side after BUNDLE-03B was implemented
                //    (WC-KI9P2-SVGF2 / NP2-TAA-T2), so they were added
                //    at integration time in the follow-up form the
                //    BUNDLE-03B manifest §9 prescribes for exactly this
                //    case; their own imports stay inside this set
                //    (sceneDepth above, plus type-only THREE).
                // Claiming just these shared modules here leaves the
                // family itself to the lazy scene-gpgpu chunk.
                { name: 'app-core', priority: 60, test: /\/(lib\/(appState|sceneRenderRouting|sceneGeneration|gpuTier|storageDb|raymarchDefaults|executionFoundation|simulationAdapter|sourceFieldFoundation|webgpuComputeFoundation|gpgpuExecutionFoundation|temporalProfiles|motionChain|motionDag|motionGraph|motionRoute|lodSystem|webgpuCompute|sourceAwareShaping|seededRng|svgMorph|freestyleEdges|blueNoise|glslInjection|glslSharedSnippets|kinetixGradients|contourTrace|gpgpuMorphOptions|terrainDerivedMaps|terrainMesh|shadowOcclusion|pyroVolumeMath|horizonBackground|iblEnvironment|objMesh|oitComposite|sceneDepth|gradImageTexture|mapImageTexture|velocityUnitDowngrade|flip3dAtlasDowngrade|useDebouncedValue|svgf|temporalHistory|splatNormals|svgfAlbedo)|components\/(scenePhysics|sceneShader|sceneMotionEstimator|particleData|controlPanelPartsSourceMedia|controlPanelPartsSourceShared))/ },
                // Lowest priority on purpose: this group backs the lazily
                // imported starter library. Groups capture their modules'
                // still-unclaimed dependencies, so a high priority here would
                // pull shared app modules (appStateConfig & friends, also
                // needed by the initial chunks) into the lazy chunk and make
                // it a static dependency of the entry again. At priority 10
                // every other group claims its shared dependencies first and
                // only the starter/operator data itself lands in this chunk.
                { name: 'starter-library-data', priority: 10, test: /\/lib\/(starterLibrary|operatorGeneratedStarters)/ },
                { name: 'depiction-catalog', priority: 55, test: /\/lib\/(depiction|productPack|temporalProfiles|renderModeRegistry|materialMoodBundles|motionArchitecture|expressionAtlas|hybridExpression|hybridTemporalVariant)/ },
                // BUNDLE-01: the scene-gpgpu group no longer claims the
                // sceneGpgpu* component files. Those are the lazy
                // GpgpuSystem's own modules (sceneGpgpuSystem,
                // sceneGpgpuSmoothTube and their sub-components), loaded
                // on demand by AppSceneLayerContent's lazySystem; nothing
                // outside that family references them except comments.
                // Claiming them here merged them into this chunk — which
                // IS a startup dependency through the shared gpgpu*/
                // useGpgpu* helpers — and defeated the lazy loading.
                // Unclaimed, they chunk per entry like the other lazy
                // systems (sceneDlaSystem, scenePhysarumSystem, ...).
                { name: 'scene-gpgpu', priority: 50, test: /\/components\/(gpgpu|useGpgpu)/ },
                // BUNDLE-01: the scene-surface-families group is removed.
                // Every prefix it claimed (sceneSurface*, sceneVolume*,
                // sceneBrushSurface*, sceneGrowthField*, sceneMembrane*,
                // sceneFiberField*, sceneDepositionField*, sceneCrystal*,
                // sceneErosionTrail*, sceneSdfSurfaceShell*,
                // sceneVolumetricField*) belongs to a lazySystem family
                // whose shared modules are used only inside the family,
                // so the group only served to merge lazy systems into a
                // startup-preloaded chunk. They now chunk per entry.
                // BUNDLE-01: scene-core-families keeps only the eager
                // families. sceneParticle* is Layer 1 (first thing on
                // screen, eager by design); sceneMotionEstimator /
                // scenePhysics / sceneShader are claimed by app-core
                // above anyway. The lazy families (sceneLine*,
                // sceneReactionDiffusion*, sceneVoxelLattice*,
                // sceneGlyphOutline*) are no longer claimed and chunk
                // per entry like the other lazy systems.
                { name: 'scene-core-families', priority: 40, test: /\/components\/(sceneParticle|sceneMotionEstimator|scenePhysics|sceneShader)/ },
              ],
            },
          },
        },
      }
    };
});

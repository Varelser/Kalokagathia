// PM-3 dedicated test — shader-linkage channels +
// the standalone material library (round-trip and
// version discipline), 2026-12-04.
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.pm3-entry.ts');
const BUNDLE = join(here, '.pm3-bundle.mjs');
writeFileSync(ENTRY, [
  `export { parseParticleMaterials, serializeParticleMaterials, applyParticleMaterial, PARTICLE_MATERIAL_CODE_MAX_CHARS } from ${JSON.stringify(join(root, 'lib', 'gpgpuParticleMaterials.ts'))};`,
  `export { parseParticleMaterialLibraryData, serializeParticleMaterialLibraryData, loadParticleMaterialLibrary, saveParticleMaterialLibrary, PARTICLE_MATERIAL_LIBRARY_VERSION } from ${JSON.stringify(join(root, 'lib', 'particleMaterialLibrary.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log(`PASS ${name}${detail ? ' ' + detail : ''}`);
  else { failures++; console.log(`FAIL ${name}${detail ? ' ' + detail : ''}`); }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Definition equality goes through the stable serialised
// form (channel key order is canonical there, not in
// object literals).
const eqDefs = (a, b) => M.serializeParticleMaterials(a) === M.serializeParticleMaterials(b);

// ── channels: boolean + code kinds ────────────────────
const GLSL = 'vec3 c = color.rgb * 1.5;\ncolor = vec4(c, color.a);';
{
  const { defs, issues } = M.parseParticleMaterials(JSON.stringify([{
    id: 'glow-ink', name: 'Glow Ink',
    channels: {
      gpgpuPbrMetallic: 0.25,
      particlePointsFragmentGlslEnabled: true,
      particlePointsFragmentGlslCode: GLSL,
      particlePointsVertexGlslEnabled: 'yes',
      particlePointsVertexGlslCode: 42,
    },
  }]));
  ok('channels: boolean + code accepted', defs.length === 1
    && defs[0].channels.particlePointsFragmentGlslEnabled === true
    && defs[0].channels.particlePointsFragmentGlslCode === GLSL);
  ok('channels: wrong kinds dropped loudly', issues.length === 2, issues.join(' | '));
  const applied = M.applyParticleMaterial(
    { particlePointsFragmentGlslEnabled: false, particlePointsFragmentGlslCode: '', gpgpuPbrMetallic: 0 },
    defs[0],
  );
  ok('channels: resolution layers GLSL over config', applied.particlePointsFragmentGlslEnabled === true
    && applied.particlePointsFragmentGlslCode === GLSL && applied.gpgpuPbrMetallic === 0.25);
}
{
  const big = 'x'.repeat(M.PARTICLE_MATERIAL_CODE_MAX_CHARS + 1);
  const { defs, issues } = M.parseParticleMaterials(JSON.stringify([{
    id: 'big', name: '', channels: { particlePointsVertexGlslCode: big },
  }]));
  ok('channels: over-cap code dropped', defs[0].channels.particlePointsVertexGlslCode === undefined && issues.length === 1);
}

// ── definition round-trip across all kinds ────────────
const DEFS = [{
  id: 'a', name: 'A',
  channels: {
    gpgpuPbrRoughness: 0.4, gpgpuMetaballStyle: 'glass',
    particlePointsVertexGlslEnabled: false, particlePointsVertexGlslCode: 'p += n * 0.01;',
  },
}, { id: 'b', name: 'B', channels: { gpgpuOpacity: 0.9 } }];
{
  const once = M.serializeParticleMaterials(DEFS);
  const back = M.parseParticleMaterials(once);
  ok('defs round-trip: values identical', eqDefs(back.defs, DEFS) && back.issues.length === 0);
  ok('defs round-trip: byte-stable', M.serializeParticleMaterials(back.defs) === once);
}

// ── library: storage round-trip (acceptance 1) ────────
function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    _map: map,
  };
}
{
  const storage = fakeStorage();
  ok('library: save succeeds', M.saveParticleMaterialLibrary(DEFS, storage) === true);
  const loaded = M.loadParticleMaterialLibrary(storage);
  ok('library: save→load round-trips values', eqDefs(loaded.defs, DEFS) && loaded.issues.length === 0);
  ok('library: no scene selection stored', !storage._map.get('monosphere-particle-materials-v1').includes('sceneMaterialId'));
  const empty = M.loadParticleMaterialLibrary(fakeStorage());
  ok('library: absent storage reads empty', empty.defs.length === 0 && empty.version === M.PARTICLE_MATERIAL_LIBRARY_VERSION);
}

// ── library: version discipline (acceptance 2) ────────
{
  const future = M.parseParticleMaterialLibraryData({ version: 99, exportedAt: '2030-01-01', defs: DEFS });
  ok('version: unknown newer version preserved, not dropped', future !== null && future.version === 99 && future.defs.length === 2);
  const absent = M.parseParticleMaterialLibraryData({ defs: [] });
  ok('version: missing version falls back to current', absent !== null && absent.version === M.PARTICLE_MATERIAL_LIBRARY_VERSION);
  ok('version: structural garbage is null', M.parseParticleMaterialLibraryData('nope') === null
    && M.parseParticleMaterialLibraryData({ defs: 'x' }) === null);
  const roundTrip = M.parseParticleMaterialLibraryData(JSON.parse(M.serializeParticleMaterialLibraryData(DEFS)));
  ok('library payload: serialise→parse round-trips', roundTrip !== null && eqDefs(roundTrip.defs, DEFS));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

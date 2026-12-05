// pm1-particle-materials.test.mjs — PM-1 dedicated tests.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileSync, unlinkSync } from 'node:fs';

const root = process.cwd();
const req = createRequire(join(root, 'package.json'));
const esbuild = req('esbuild');
const entry = join(root, 'scripts', '.pm1-entry.ts');
writeFileSync(entry, [
  `export { parseParticleMaterials, serializeParticleMaterials, findParticleMaterial, applyParticleMaterial, resolveParticleMaterialById, PARTICLE_MATERIAL_NUMBER_CHANNELS, PARTICLE_MATERIAL_STRING_CHANNELS } from ${JSON.stringify(join(root, 'lib/gpgpuParticleMaterials.ts'))};`,
  `export { DEFAULT_CONFIG } from ${JSON.stringify(join(root, 'lib/appStateConfigDefaults.ts'))};`,
].join('\n'));
const out = join(root, 'scripts', '.pm1-bundle.mjs');
await esbuild.build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(pathToFileURL(out).href);
unlinkSync(entry);
unlinkSync(out);

let failures = 0;
const check = (name, cond) => {
  if (cond) console.log(`ok - ${name}`);
  else { failures += 1; console.log(`FAIL - ${name}`); }
};

// --- parse: the empty and broken forms
check('empty string parses to no definitions and no issues',
  JSON.stringify(M.parseParticleMaterials('')) === JSON.stringify({ defs: [], issues: [] }));
check('the default config carries the new key as an empty string', M.DEFAULT_CONFIG.gpgpuParticleMaterials === '');
{
  const r = M.parseParticleMaterials('{oops');
  check('invalid JSON yields no definitions and one issue', r.defs.length === 0 && r.issues.length === 1);
  const r2 = M.parseParticleMaterials('{"a":1}');
  check('a non-array payload yields no definitions and one issue', r2.defs.length === 0 && r2.issues.length === 1);
}

// --- parse: a valid definition with mixed channels
const GOOD = JSON.stringify([
  { id: 'mat-a', name: 'A', channels: { gpgpuPbrMetallic: 0.9, gpgpuPbrBaseColor: '#a0b0c0', gpgpuMetaballStyle: 'chrome', gpgpuGeomOpacity: 0.5 } },
]);
{
  const { defs, issues } = M.parseParticleMaterials(GOOD);
  check('a valid definition parses cleanly', defs.length === 1 && issues.length === 0);
  check('its channels survive intact', defs[0].channels.gpgpuPbrMetallic === 0.9 && defs[0].channels.gpgpuMetaballStyle === 'chrome');
}

// --- parse: the whitelist discipline
{
  const r = M.parseParticleMaterials(JSON.stringify([
    { id: 'mat-b', name: 'B', channels: { gpgpuVelColorEnabled: true, gpgpuPbrRoughness: 'x', gpgpuOpacity: 0.3, gpgpuMetaballStyle: 'neon' } },
  ]));
  const ch = r.defs[0].channels;
  check('a colour-system key is not a material channel', !('gpgpuVelColorEnabled' in ch));
  check('a wrongly-typed number channel is dropped', !('gpgpuPbrRoughness' in ch));
  check('an unknown style is dropped', !('gpgpuMetaballStyle' in ch));
  check('a valid channel among bad ones survives', ch.gpgpuOpacity === 0.3);
  check('each drop is reported as an issue', r.issues.length === 3);
}
{
  const r = M.parseParticleMaterials(JSON.stringify([
    { id: 'dup', name: 'one', channels: {} }, { id: 'dup', name: 'two', channels: {} }, { id: 'bad id!', name: 'x', channels: {} },
  ]));
  check('duplicate and invalid ids are dropped with issues', r.defs.length === 1 && r.issues.length === 2);
}

// --- serialise: round-trip is byte-stable
{
  const { defs } = M.parseParticleMaterials(GOOD);
  const once = M.serializeParticleMaterials(defs);
  const twice = M.serializeParticleMaterials(M.parseParticleMaterials(once).defs);
  check('serialise/parse round-trips byte-stably', once === twice && once.length > 0);
  check('an empty definition list serialises to the empty string', M.serializeParticleMaterials([]) === '');
}

// --- resolution: the byte-identical guarantee and the layering
{
  const base = M.DEFAULT_CONFIG;
  check('no definition returns the base config itself (same reference)', M.applyParticleMaterial(base, null) === base);
  check('an empty-channel definition returns the base config itself',
    M.applyParticleMaterial(base, { id: 'e', name: '', channels: {} }) === base);
  const { defs } = M.parseParticleMaterials(GOOD);
  const baseMetal = base.gpgpuPbrMetallic;
  const resolved = M.applyParticleMaterial(base, defs[0]);
  check('resolution applies the definition channels',
    resolved.gpgpuPbrMetallic === 0.9 && resolved.gpgpuPbrBaseColor === '#a0b0c0' && resolved.gpgpuGeomOpacity === 0.5);
  check('resolution leaves non-channel values at the base', resolved.gpgpuParticleCount === base.gpgpuParticleCount);
  check('resolution does not mutate the base', base.gpgpuPbrMetallic === baseMetal && resolved !== base);
  check('resolve-by-id finds and applies; a missing id is a no-op',
    M.resolveParticleMaterialById(base, defs, 'mat-a').gpgpuPbrMetallic === 0.9
      && M.resolveParticleMaterialById(base, defs, 'nope') === base);
  check('the channel whitelist holds 15 keys',
    M.PARTICLE_MATERIAL_NUMBER_CHANNELS.length + M.PARTICLE_MATERIAL_STRING_CHANNELS.length === 15);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);

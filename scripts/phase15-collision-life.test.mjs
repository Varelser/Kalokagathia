// Phase 15 (Unity section 1) collision life — structural checks:
//   - the position shader declares the uniforms, records contact
//     at all seven collider resolutions (the sixth is the
//     multi-body mesh SDF push-out, added with the atlas
//     colliders — a real contact site for kill / life-loss;
//     the seventh is the coupling stage-2 free-particle
//     body-sphere push-out, added with rigid⇄particle
//     two-way coupling — likewise a real contact site),
//     applies the life rate
//     before the age advance, and ORs the kill into doRespawn
//   - defaults inert; WebGPU routing declares the feature so a
//     config using it routes to WebGL instead of dropping it
import { build } from 'esbuild';
import { readFileSync, writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'p15-collision-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const pos = readFileSync(join(ROOT, 'components/gpgpuShaderSimulationPosition.ts'), 'utf8');
check('uniforms declared', pos.includes('uniform float uCollisionLifeLoss;') && pos.includes('uniform bool  uCollisionKill;'));
// Pin updated 2026-12-02 (GS-06 registry registration stage):
// GS-06 Plan B added two verbatim boundary-clamp blocks
// (POS_FRAG_BOUNDARY_CLAMP_STOCK / _SEGMENT) whose text carries
// two more 'collisionContact = true' sites (7 -> 9) — the
// follow-up deferred to the GS-06 line by
// GS17_PIN_FOLLOWUP_6.md §3, applied now that the GS-06 keys
// are registered.
// Pin updated 2026-12-03 (GS-06S integration): the domain
// floor adds two more 'collisionContact = true' sites
// (9 -> 11) — the verbatim B3 floor-clamp anchor block
// (POS_FRAG_FLOOR_CLAMP_BLOCK) and the domain-floor segment
// itself (POS_FRAG_DOMAIN_FLOOR_SEGMENT), which records
// contact when collisionTrack is live, by design.
check('contact recorded at 11 sites', (pos.match(/collisionContact = true/g) ?? []).length === 11,
  `sites=${(pos.match(/collisionContact = true/g) ?? []).length}`);
// Pin updated 2026-12-06 (SPAWN-COLLIDE integration): the
// collisionTrack gate gains the spawn-collision kill term
// (uSpawnCollideKill), so the verbatim line moved. Old text:
// 'bool collisionTrack = uCollisionKill || uCollisionLifeLoss > 0.0;'.
check('tracking gated on an option being live', pos.includes('bool collisionTrack = uCollisionKill || uCollisionLifeLoss > 0.0 || uSpawnCollideKill;'));
const lossIdx = pos.indexOf('age += uCollisionLifeLoss * uDelta;');
const advIdx = pos.indexOf('age += uDelta;');
check('life loss applied before the age advance', lossIdx > 0 && advIdx > lossIdx);
check('kill ORs into doRespawn', pos.includes('if (collisionContact && uCollisionKill) doRespawn = true;'));

await build({
  stdin: {
    contents: `
      export { getWebgpuComputeCapabilityReport } from './lib/webgpuComputeFoundation.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const { getWebgpuComputeCapabilityReport, DEFAULT_CONFIG } = await import(pathToFileURL(BUNDLE).href);
  check('defaults inert', DEFAULT_CONFIG.gpgpuCollisionLifeLoss === 0 && DEFAULT_CONFIG.gpgpuCollisionKill === false);
  const base = getWebgpuComputeCapabilityReport(DEFAULT_CONFIG);
  check('default config does not request collision-life', !base.requestedFeatures.includes('collision-life'));
  const on = getWebgpuComputeCapabilityReport({ ...DEFAULT_CONFIG, gpgpuCollisionKill: true });
  check('kill config requests collision-life (routes to WebGL)', on.requestedFeatures.includes('collision-life') && !on.canRunRequestedConfig);
  const on2 = getWebgpuComputeCapabilityReport({ ...DEFAULT_CONFIG, gpgpuCollisionLifeLoss: 2 });
  check('loss config requests collision-life', on2.requestedFeatures.includes('collision-life'));
} finally {
  try { unlinkSync(BUNDLE); } catch { /* gone */ }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

#!/usr/bin/env node
// layer1-wp4-emitter-list.test.mjs — Layer 1 WP4 phase D1:
// the emitter list (lib/gpgpuEmitterList.ts + the
// gpgpuEmitters key + the bake generalisation in
// lib/gpgpuInitialData.ts).
//
// Until this phase the emitter was a singleton: one shape /
// transform / velocity law for the whole pool. The list
// authors up to 8 emitters in one JSON key; while it names
// a valid element it REPLACES the single emitter, and each
// particle is born from the emitter a dedicated hash
// (offset 17.17, 9.43 — not the spawn / event / lifetime
// hashes) assigns to it, walked against weight bands.
//
// Pins:
// (a) parse tolerance: malformed data resolves to "no
//     list"; non-objects and unknown shapes are skipped;
//     numbers fall back per field (with the single
//     emitter's clamps); the list caps at 8.
// (b) serialise round-trip: parse -> serialize -> parse is
//     a fixed point; an empty list serialises to ''.
// (c) conversion: emitterDefToListElement carries the
//     legacy single def into an element whose resolution
//     is that same def.
// (d) assignment: band endpoints are strict (cumWeightEnd
//     > hash), a weight-0 element is never selected, an
//     all-zero weight list falls back to equal shares,
//     weightFromLight multiplies by the unit intensity,
//     and a full pool's measured shares track the weights.
//     Hash draws are pinned to exact values and the index
//     form equals the UV form at the texel centre.
// (e) bake identity: routing the FALLBACK resolution (an
//     unauthored config) and an EQUIVALENT single-element
//     list (a non-trivial single config: light shape on
//     unit 2, active transform, directed velocity) through
//     GpgpuEmitOptions.emitterList reproduces the legacy
//     bake arrays bit for bit (sha256 over pos + vel).
// (f) two-element bake: every particle lands inside its
//     own emitter's ball (disjoint centres), the directed
//     emitter's particles carry exactly
//     directedInitialVelocity's output, and both emitters
//     receive births.
// (g) column pack: the emitters section appends after the
//     path sections at texel 1280 without moving any
//     earlier offset; record texels carry the design's
//     layout; the full pack is sha256-pinned.
// (h) key registration: gpgpuEmitters is in the recorded
//     fingerprint set (1,683 keys at this phase's landing;
//     the count pin below was re-recorded to 1,687 on
//     2026-11-28 when Layer 1 WP7 Phase C1 added the four
//     gpgpuSplat* keys), DEFAULT_CONFIG carries
//     it as '', and normalizeConfig round-trips it.
//
// Run: node scripts/layer1-wp4-emitter-list.test.mjs

import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const near = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps;
const arrEq = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length
  && a.every((v, i) => v === b[i]);
const sha = (arr) => createHash('sha256')
  .update(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength)).digest('hex');

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const EL = await load('lib/gpgpuEmitterList.ts');
const EM = await load('lib/gpgpuEmitter.ts');
const ID = await load('lib/gpgpuInitialData.ts');
const LU = await load('lib/gpgpuLightUnits.ts');
const LC = await load('lib/gpgpuLifecycle.ts');
const D = await load('lib/appStateConfigDefaults.ts');
const BASE = D.DEFAULT_CONFIG;

// ---- (a) parse tolerance ----------------------------------------------
check('parse: empty / junk / non-array resolves to no list',
  EL.parseEmitterList('').length === 0
  && EL.parseEmitterList(undefined).length === 0
  && EL.parseEmitterList('not json').length === 0
  && EL.parseEmitterList('{}').length === 0
  && EL.parseEmitterList('[]').length === 0);
check('parse: non-objects and unknown shapes are skipped',
  EL.parseEmitterList('[1, "x", null, {"shape":"blob"}, {"shape":"disc"}]').length === 1
  && EL.parseEmitterList('[1, "x", null, {"shape":"blob"}, {"shape":"disc"}]')[0].shape === 'disc');
{
  const many = JSON.stringify(Array.from({ length: 10 }, () => ({ shape: 'sphere' })));
  check('parse: list caps at EMITTER_LIST_MAX (8)', EL.parseEmitterList(many).length === 8);
}
{
  const [el] = EL.parseEmitterList('[{"shape":"sphere"}]');
  check('parse: field defaults mirror the single emitter',
    el.respawnShape === 'auto' && arrEq(el.pos, [0, 0, 0]) && arrEq(el.rot, [0, 0, 0])
    && el.scale === 1 && el.velMode === 'cube' && arrEq(el.velDir, [0, 1, 0])
    && el.velSpeed === 2 && el.velSpread === 0.5 && el.weight === 1
    && el.lightUnit === 1 && el.weightFromLight === false);
}
{
  const [el] = EL.parseEmitterList(JSON.stringify([{
    shape: 'box', respawnShape: 'junk', pos: [null, 'a', {}], scale: 'x',
    velMode: 'junk', velSpeed: 999, velSpread: -1, weight: -3, lightUnit: 99,
    weightFromLight: 1,
  }]));
  check('parse: bad fields fall back / clamp per field',
    el.respawnShape === 'auto' && arrEq(el.pos, [0, 0, 0]) && el.scale === 1
    && el.velMode === 'cube' && el.velSpeed === 50 && el.velSpread === 0
    && el.weight === 0 && el.lightUnit === 4 && el.weightFromLight === false);
  const [el2] = EL.parseEmitterList('[{"shape":"box","weight":"x","lightUnit":0}]');
  check('parse: non-number weight falls back to 1, lightUnit 0 clamps to 1',
    el2.weight === 1 && el2.lightUnit === 1);
}

// ---- (b) serialise round-trip ------------------------------------------
{
  const authored = JSON.stringify([
    { shape: 'cone', respawnShape: 'disc', pos: [1, 2, 3], rot: [10, 20, 30], scale: 2, velMode: 'directed', velDir: [0, 0, 2], velSpeed: 5, velSpread: 0.25, weight: 2, lightUnit: 3, weightFromLight: true },
    { shape: 'light' },
  ]);
  const once = EL.parseEmitterList(authored);
  const twice = EL.parseEmitterList(EL.serializeEmitterList(once));
  check('serialize: parse -> serialize -> parse is a fixed point',
    JSON.stringify(once) === JSON.stringify(twice));
  check('serialize: empty list is the empty string', EL.serializeEmitterList([]) === '');
}

// ---- (c) conversion ------------------------------------------------------
const SINGLE_CFG = {
  ...BASE,
  gpgpuEmitShape: 'light', gpgpuRespawnShape: 'disc',
  gpgpuEmitLightUnit: 2,
  gpgpuLight2Enabled: true, gpgpuLight2PosX: 3, gpgpuLight2PosY: -2, gpgpuLight2PosZ: 5,
  gpgpuEmitterPosX: 1, gpgpuEmitterPosY: 2, gpgpuEmitterPosZ: 3,
  gpgpuEmitterRotX: 15, gpgpuEmitterRotY: 0, gpgpuEmitterRotZ: 40, gpgpuEmitterScale: 1.5,
  gpgpuEmitterVelMode: 'directed', gpgpuEmitterVelDirX: 0, gpgpuEmitterVelDirY: 0, gpgpuEmitterVelDirZ: 2,
  gpgpuEmitterVelSpeed: 5, gpgpuEmitterVelSpread: 0.25,
};
{
  const el = EL.emitterDefToListElement(SINGLE_CFG);
  check('conversion: element carries the single def',
    el.shape === 'light' && el.respawnShape === 'disc'
    && arrEq(el.pos, [1, 2, 3]) && arrEq(el.rot, [15, 0, 40]) && el.scale === 1.5
    && el.velMode === 'directed' && arrEq(el.velDir, [0, 0, 2])
    && el.velSpeed === 5 && el.velSpread === 0.25
    && el.weight === 1 && el.lightUnit === 2 && el.weightFromLight === false);
  const listCfg = { ...SINGLE_CFG, gpgpuEmitters: EL.serializeEmitterList([el]) };
  const res = EL.resolveEmitterList(listCfg);
  check('conversion: the element resolves to the single def verbatim',
    res.listAuthored === true && res.emitters.length === 1
    && JSON.stringify(res.emitters[0].def) === JSON.stringify(EM.resolveEmitterDef(SINGLE_CFG))
    && res.emitters[0].cumWeightEnd === 1 && res.emitters[0].share === 1);
  const fb = EL.resolveEmitterList(SINGLE_CFG);
  check('resolution: unauthored config falls back to the single def',
    fb.listAuthored === false && fb.emitters.length === 1
    && JSON.stringify(fb.emitters[0].def) === JSON.stringify(EM.resolveEmitterDef(SINGLE_CFG)));
}

// ---- (d) assignment ------------------------------------------------------
{
  const cfg = { ...BASE, gpgpuEmitters: JSON.stringify([{ shape: 'sphere', weight: 1 }, { shape: 'disc', weight: 3 }]) };
  const res = EL.resolveEmitterList(cfg);
  check('bands: cumWeightEnd for weights [1, 3]',
    res.emitters[0].cumWeightEnd === 0.25 && res.emitters[1].cumWeightEnd === 1);
  check('bands: the walk is strict (cumWeightEnd > hash)',
    EL.emitterIndexForHash(res.emitters, 0) === 0
    && EL.emitterIndexForHash(res.emitters, 0.2499) === 0
    && EL.emitterIndexForHash(res.emitters, 0.25) === 1
    && EL.emitterIndexForHash(res.emitters, 0.999) === 1);
  let n0 = 0;
  const N = 128 * 128;
  for (let i = 0; i < N; i++) if (EL.emitterIndexForIndex(res.emitters, i, 128) === 0) n0++;
  check('bands: measured share tracks the weight within 0.01', Math.abs(n0 / N - 0.25) < 0.01);
}
{
  const cfg = { ...BASE, gpgpuEmitters: JSON.stringify([{ shape: 'sphere', weight: 0 }, { shape: 'disc', weight: 1 }]) };
  const res = EL.resolveEmitterList(cfg);
  let allOne = true;
  for (let i = 0; i < 64 * 64; i++) if (EL.emitterIndexForIndex(res.emitters, i, 64) !== 1) { allOne = false; break; }
  check('bands: a weight-0 element is never selected', allOne && res.emitters[0].cumWeightEnd === 0);
}
{
  const cfg = { ...BASE, gpgpuEmitters: JSON.stringify([{ shape: 'sphere', weight: 0 }, { shape: 'disc', weight: 0 }]) };
  const res = EL.resolveEmitterList(cfg);
  check('bands: all-zero weights fall back to equal shares',
    res.emitters[0].share === 0.5 && res.emitters[0].cumWeightEnd === 0.5 && res.emitters[1].cumWeightEnd === 1);
}
{
  const cfg = {
    ...BASE,
    gpgpuLight2Intensity: 3,
    gpgpuEmitters: JSON.stringify([
      { shape: 'sphere', weight: 2, lightUnit: 2, weightFromLight: true },
      { shape: 'disc', weight: 1 },
    ]),
  };
  const res = EL.resolveEmitterList(cfg);
  check('bands: weightFromLight multiplies by the unit intensity',
    res.emitters[0].weight === 6 && near(res.emitters[0].share, 6 / 7) && near(res.emitters[1].share, 1 / 7));
}
check('hash pin: index 0 @128', EL.emitterHashForIndex(0, 128) === 0.6130138033558978);
check('hash pin: index 1 @128', EL.emitterHashForIndex(1, 128) === 0.48113236396966386);
check('hash pin: index 42 @128', EL.emitterHashForIndex(42, 128) === 0.021828703861501708);
check('hash pin: index 12345 @128', EL.emitterHashForIndex(12345, 128) === 0.08908009875631251);
check('hash pin: uv (0.5, 0.5)', EL.emitterHashForUv(0.5, 0.5) === 0.8017230072955499);
{
  const size = 128;
  const idx = 1234;
  const u = ((idx % size) + 0.5) / size;
  const v = (Math.floor(idx / size) + 0.5) / size;
  check('hash: index form equals UV form at texel centre',
    EL.emitterHashForIndex(idx, size) === EL.emitterHashForUv(u, v));
}
check('hash: decorrelated from the spawn / event / lifetime draws',
  EL.emitterHashForIndex(42, 128) !== LC.spawnHashForIndex(42, 128)
  && EL.emitterHashForIndex(42, 128) !== LC.spawnEventHashForIndex(42, 128)
  && EL.emitterHashForIndex(42, 128) !== LC.ageJitterHashForIndex(42, 128));

// ---- (e) bake identity ----------------------------------------------------
{
  const res = EL.resolveEmitterList(BASE);
  const legacy = ID.buildGpgpuInitialData(32, BASE.gpgpuBounceRadius, BASE.gpgpuEmitShape, BASE.gpgpuSeed, BASE.gpgpuAgeMax, null, null);
  const listed = ID.buildGpgpuInitialData(32, BASE.gpgpuBounceRadius, BASE.gpgpuEmitShape, BASE.gpgpuSeed, BASE.gpgpuAgeMax, null, { emitterList: res.emitters });
  check('bake identity: fallback resolution reproduces the default bake bit for bit',
    sha(legacy.posData) === sha(listed.posData) && sha(legacy.velData) === sha(listed.velData));
}
{
  const el = EL.emitterDefToListElement(SINGLE_CFG);
  const listCfg = { ...SINGLE_CFG, gpgpuEmitters: EL.serializeEmitterList([el]) };
  const res = EL.resolveEmitterList(listCfg);
  const legacy = ID.buildGpgpuInitialData(32, SINGLE_CFG.gpgpuBounceRadius, SINGLE_CFG.gpgpuEmitShape, SINGLE_CFG.gpgpuSeed, SINGLE_CFG.gpgpuAgeMax, null, {
    lightPos: LU.resolveEmitLightPos(SINGLE_CFG),
    transform: EM.resolveEmitterTransform(SINGLE_CFG),
    initialVelocity: {
      dir: EM.resolveEmitterBaseDirection(SINGLE_CFG),
      speed: EM.clampEmitterVelSpeed(SINGLE_CFG.gpgpuEmitterVelSpeed),
      spread: EM.clampEmitterVelSpread(SINGLE_CFG.gpgpuEmitterVelSpread),
    },
  });
  const listed = ID.buildGpgpuInitialData(32, SINGLE_CFG.gpgpuBounceRadius, SINGLE_CFG.gpgpuEmitShape, SINGLE_CFG.gpgpuSeed, SINGLE_CFG.gpgpuAgeMax, null, { emitterList: res.emitters });
  check('bake identity: equivalent single-element list reproduces the non-trivial bake bit for bit',
    sha(legacy.posData) === sha(listed.posData) && sha(legacy.velData) === sha(listed.velData));
}

// ---- (f) two-element bake ---------------------------------------------------
{
  const size = 32;
  const radius = 2;
  const cfg = {
    ...BASE,
    gpgpuEmitters: JSON.stringify([
      { shape: 'sphere', pos: [100, 0, 0], weight: 1 },
      { shape: 'sphere', pos: [-100, 0, 0], velMode: 'directed', velDir: [0, 1, 0], velSpeed: 3, velSpread: 0, weight: 1 },
    ]),
  };
  const res = EL.resolveEmitterList(cfg);
  const data = ID.buildGpgpuInitialData(size, radius, 'sphere', 7, 8, null, { emitterList: res.emitters });
  const centres = [[100, 0, 0], [-100, 0, 0]];
  const counts = [0, 0];
  let placed = true;
  let velocities = true;
  for (let i = 0; i < size * size; i++) {
    const k = EL.emitterIndexForIndex(res.emitters, i, size);
    counts[k] += 1;
    const px = data.posData[i * 4];
    const py = data.posData[i * 4 + 1];
    const pz = data.posData[i * 4 + 2];
    const own = Math.hypot(px - centres[k][0], py - centres[k][1], pz - centres[k][2]);
    const other = Math.hypot(px - centres[1 - k][0], py - centres[1 - k][1], pz - centres[1 - k][2]);
    if (!(own <= radius + 1e-4 && other > 50)) placed = false;
    const vx = data.velData[i * 4];
    const vy = data.velData[i * 4 + 1];
    const vz = data.velData[i * 4 + 2];
    if (k === 1) {
      const u = ((i % size) + 0.5) / size;
      const v = (Math.floor(i / size) + 0.5) / size;
      const dv = LC.directedInitialVelocity({ x: 0, y: 1, z: 0 }, u, v, 3, 0);
      if (!(vx === dv.x && vy === dv.y && vz === dv.z)) velocities = false;
    } else if (!(Math.abs(vx) <= 2 && Math.abs(vy) <= 2 && Math.abs(vz) <= 2)) {
      velocities = false;
    }
  }
  check('two-element bake: every particle lands in its own emitter ball', placed);
  check('two-element bake: directed particles carry the exact directed velocity, cube particles stay in the cube', velocities);
  check('two-element bake: both emitters receive births', counts[0] > 0 && counts[1] > 0);
}

// ---- (g) column pack ---------------------------------------------------------
{
  const cfg = {
    ...BASE,
    gpgpuLight2Enabled: true, gpgpuLight2PosX: 5, gpgpuLight2PosY: 6, gpgpuLight2PosZ: 7, gpgpuLight2Intensity: 2.5,
    gpgpuEmitters: JSON.stringify([
      { shape: 'cone', respawnShape: 'disc', pos: [1, 2, 3], rot: [10, 20, 30], scale: 2, velMode: 'directed', velDir: [0, 0, 2], velSpeed: 5, velSpread: 0.25, weight: 1, lightUnit: 1 },
      { shape: 'light', pos: [-4, 0, 4], weight: 3, lightUnit: 2 },
    ]),
  };
  const res = EL.resolveEmitterList(cfg);
  const layout = EL.EMITTER_COLUMN_LAYOUT;
  const offsets = Object.fromEntries(layout.sections.map((s) => [s.id, s.offsetTexel]));
  check('pack: sections append without moving earlier offsets',
    offsets.fields === 0 && offsets.layers === 256 && offsets.pathHeaders === 512
    && offsets.pathPoints === 768 && offsets.emitters === 1280);
  check('pack: requests append the emitters section after the path sections',
    EL.EMITTER_COLUMN_REQUESTS[EL.EMITTER_COLUMN_REQUESTS.length - 1].id === 'emitters'
    && EL.EMITTER_COLUMN_REQUESTS[EL.EMITTER_COLUMN_REQUESTS.length - 1].texels === 56);
  const data = new Float32Array(layout.width * layout.height * 4);
  const pack = EL.packEmitterColumnData(data, layout, res);
  check('pack: base and count', pack.emittersBase === 1280 && pack.emitterCount === 2);
  const b = pack.emittersBase * 4;
  check('pack: T0 carries pos + cumWeightEnd',
    data[b] === 1 && data[b + 1] === 2 && data[b + 2] === 3 && data[b + 3] === 0.25);
  check('pack: T1 carries shapeId (cone = 5)', data[b + 7] === 5);
  check('pack: T5 carries spread / weight / respawnShapeId (disc = 1)',
    data[b + 20] === 0.25 && data[b + 21] === 1 && data[b + 22] === 1 && data[b + 23] === 0);
  check('pack: second record T0 / T6 carry pos, band end and the unit-2 light pos',
    data[b + 28] === -4 && data[b + 30] === 4 && data[b + 31] === 1
    && data[b + 52] === 5 && data[b + 53] === 6 && data[b + 54] === 7);
  check('pack: full array sha256 pin',
    sha(data) === 'e223deeb74e0cf9a23b4d952d6e3a4c1655b57d90421d7d67c1558dc926c5dad');
}

// ---- (h) key registration ------------------------------------------------------
{
  const record = JSON.parse(readFileSync(join(ROOT, 'scripts', 'validate-keys.fingerprint.json'), 'utf8'));
  check('fingerprint record contains gpgpuEmitters', record.keys.includes('gpgpuEmitters'));
  // Pin re-recorded 2026-11-28 (Layer 1 WP7 Phase C1 added
  // the four gpgpuSplat* keys; 1,683 -> 1,687). The intent —
  // the record is self-consistent and this phase's key is
  // registered — is unchanged.
  // Re-pinned again 2026-11-28 (WP7 Phase C2 added the two
  // splat supply keys gpgpuSplatScaleAttr / gpgpuSplatOpacityAttr;
  // 1,687 -> 1,689).
  // Re-pinned again 2026-11-28 (WP7 Phase B added the two
  // lighting keys gpgpuShadowMapLightUnit /
  // gpgpuLightVolumeDepthIntersect; 1,689 -> 1,691).
  // Re-pinned again 2026-11-28 (WP7 Phase D added the two
  // density keys gpgpuLightVolumeDensity /
  // postShineDensityLayers; 1,691 -> 1,693).
  // Re-pinned again 2026-11-28 (WP8 Phase D added the
  // deform stack key gpgpuEmitDeform; 1,693 -> 1,694).
  // Re-pinned again 2026-11-28 (WP9 Phase C added the two
  // track/modulation keys sequenceTracks / modulationSetup;
  // 1,694 -> 1,696).
  // Re-pinned again 2026-11-28 (WP9 Phase D added the
  // local-time key gpgpuLocalTimeGroups; 1,696 -> 1,697).
  // Re-pinned again 2026-11-28 (WP11 Phase B added the six
  // script-bake keys gpgpuScript*; 1,697 -> 1,703).
  // Re-pinned again 2026-11-28 (WP11 Phase C added
  // glslSharedSnippets and the six replacement keys;
  // 1,703 -> 1,710).
  // Re-pinned again 2026-11-29 (第45期統合の固定値;
  // 1,710 -> 1,738 -> 1,747: 液体統合で再ピン).
  // Pin updated 2026-12-02 (GS-06R integration): the fingerprint
  // record was re-recorded (the GS-06 seven registered);
  // 1,763 -> 1,890 keys, fingerprint d9bf16fa -> e18dbfa8.
  // Pin updated 2026-12-03 (E03-S1b integration): the record was
  // re-recorded (the eight gpgpuStrand keys registered);
  // 1,890 -> 1,898 keys, fingerprint e18dbfa8 -> 83775d44;
  // re-pinned by GS-18-FLOOR (2026-12-03): 1,898 -> 1,899 keys, fingerprint 83775d44 -> a6fb8b10.
  // re-pinned by E03-S2B (2026-12-04): 1,899 -> 1,902 keys, fingerprint a6fb8b10 -> 373352aa.
  // re-pinned by E03-S2C (2026-12-04): 1,902 -> 1,907 keys, fingerprint 373352aa -> 79c491ef.
  // re-pinned by GS-03-A5 (2026-12-04): 1,907 -> 1,908 keys, fingerprint 79c491ef -> 38073cdd.
  // re-pinned by RULE-BIND (2026-12-04): 1,908 -> 1,909 keys, fingerprint 38073cdd -> 6440933c.
  // re-pinned by SCANLINE-TOGGLE (2026-12-05): 1,909 -> 1,910 keys, fingerprint 6440933c -> 052e3a66.
  // re-pinned by SURFACE-FORCE (2026-12-05): 1,910 -> 1,914 keys, fingerprint 052e3a66 -> e2bfc54e.
  // re-pinned by GS-13-3CD (2026-12-05): 1,914 -> 1,916 keys, fingerprint e2bfc54e -> ea4ecb50.
  // re-pinned by PM-3 (2026-12-05): 1,916 -> 1,917 keys, fingerprint ea4ecb50 -> 94b7209b.
  // re-pinned by F2-APIC-CONSUMPTION (2026-12-06): 1,919 -> 1,920 keys, fingerprint 3269ec43 -> 3a2609e5.
  // re-pinned by SHAPE-AUTHOR (2026-12-06): 1,920 -> 1,921 keys, fingerprint 3a2609e5 -> dd8e5ad3.
  // re-pinned by SPAWN-S3 (2026-12-06): 1,921 -> 1,922 keys, fingerprint dd8e5ad3 -> 25f90843.
  // re-pinned by SPAWN-COLLIDE (2026-12-06): 1,922 -> 1,923 keys, fingerprint 25f90843 -> 450c9578.
  // re-pinned by TEXT-ASSET (2026-12-06): 1,924 -> 1,925 keys, fingerprint 72b95217 -> 1fc888cd.
  // re-pinned by FLIP-BOUNDARY (2026-12-06): 1,931 -> 1,931 keys, fingerprint 133adb0d -> 46b16f07.
  // re-pinned by GS-19S2 (2026-12-06): 1,931 -> 1,932 keys, fingerprint 46b16f07 -> d05a2715.
  // re-pinned by SHAPE-STACK-WIRE (2026-12-06): 1,932 -> 1,933 keys, fingerprint d05a2715 -> fd96d7d2.
  // re-pinned by SPECIES-PLACEMENT-WIRE (2026-12-06): 1,933 -> 1,935 keys, fingerprint fd96d7d2 -> ee9c5736.
  // re-pinned by LIFECYCLE-DEMON (2026-12-06): 1,935 -> 1,936 keys, fingerprint ee9c5736 -> ed11ebcb.
  // re-pinned by BLACKBOX-RELATIONS (2026-12-06): 1,936 -> 1,938 keys, fingerprint ed11ebcb -> b05e0198.
  // re-pinned by MODULE-STACK (2026-12-06): 1,938 -> 1,939 keys, fingerprint b05e0198 -> 3a6c9303.
  // re-pinned by MATERIAL-LAYER-STACK (2026-12-06): 1,939 -> 1,940 keys, fingerprint 3a6c9303 -> b1df87a0.
  // re-pinned by PARAM-KEYFRAME (2026-12-06): 1,940 -> 1,941 keys, fingerprint b1df87a0 -> bd7016da.
  // re-pinned by SECONDARY-EMISSION (2026-12-06): 1,941 -> 1,946 keys, fingerprint bd7016da -> 90b30795.
  // re-pinned by PATH-STEERING (2026-12-06): 1,946 -> 1,948 keys, fingerprint 90b30795 -> d9274ed3.
  // re-pinned by EXT-2 (2026-12-06): 1,954 -> 1,955 keys, fingerprint 9b916500 -> dd07dee2.
// re-pinned by XP208-DENSITY-REPEL (2026-12-07): 1,955 -> 1,958 keys, fingerprint dd07dee2 -> d008a241.
// re-pinned by PBR-W2-BUNDLE-A (2026-12-07): 1,958 -> 1,965 keys, fingerprint d008a241 -> ce602416.
// re-pinned by PBR-W2-24 (2026-12-07): 1,965 -> 1,967 keys, fingerprint ce602416 -> 119996bf.
// re-pinned by PBR-W2-BUNDLE-B (2026-12-07): 1,967 -> 1,971 keys, fingerprint 119996bf -> a248113b.
// re-pinned by DATAMOSH-CORE (2026-12-07): 1,971 -> 1,974 keys, fingerprint a248113b -> 246b101f.
// re-pinned by WC-KI9P2-SVGF (integration, 2026-12-08): 1,974 -> 1,975 keys, fingerprint 246b101f -> 05d46c33.
// re-pinned by SPLAT-S5-STREAM (landing integration, 2026-12-09): 1,978 -> 1,980 keys, fingerprint 8f2d78ce -> f47b4eee.
// re-pinned by NP2-TAA-T2 (landing integration, 2026-12-09): 1,981 -> 1,982 keys, fingerprint 328582f0 -> 5cc4d257.
// re-pinned by PBR-NEXT1-STAGE1 (landing integration, 2026-12-09): 1,982 -> 1,984 keys, fingerprint 5cc4d257 -> 025cac26.
// re-pinned by GS14-10M-RA (landing integration, 2026-12-09): 1,984 -> 1,985 keys, fingerprint 025cac26 -> 8b4550fd.
// re-pinned by BATCH3-U1-BLENDER-DYNAMIC-PAINT (landing integration, 2026-12-10): 1,985 -> 1,993 keys, fingerprint 8b4550fd -> 4d1e743b.
// re-pinned by BATCH3-U6-NEURAL-MATERIAL (landing integration, 2026-12-10): 1,993 -> 1,995 keys, fingerprint 4d1e743b -> 81625a54.
// re-pinned by E04-S1B (landing integration, 2026-12-11): 1,995 -> 1,998 keys, fingerprint 81625a54 -> 9fda9214.
// re-pinned by CGROUP-C7-SLEEPSPEED-KEY (landing integration, 2026-12-11): 1,998 -> 1,999 keys, fingerprint 9fda9214 -> 8d7f17df.
// re-pinned by PBR-EXPORT4 (landing integration, 2026-12-11): 1,999 -> 2,000 keys, fingerprint 8d7f17df -> dc2e93fd.
// re-pinned by CGROUP-C6-SPH-GRID-AUTO (landing integration, 2026-12-11): 2,000 -> 2,001 keys, fingerprint dc2e93fd -> d1471b2d.
// re-pinned by CAND43-SPEC-CORE (landing integration, 2026-12-13): 2,001 -> 2,002 keys, fingerprint d1471b2d -> 3c1ecf93.
  check('fingerprint record keyCount is 1,965', record.keyCount === 2074 && record.keyCount === record.keys.length); // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-FOGGRID-G: 2,014 -> 2,015 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
}
{
  check('DEFAULT_CONFIG.gpgpuEmitters defaults to the empty string', BASE.gpgpuEmitters === '');
  const N = await load('lib/appStateConfigNormalization.ts');
  check('normalizeConfig fills the default empty string', N.normalizeConfig({}).gpgpuEmitters === '');
  check('normalizeConfig preserves an authored list',
    N.normalizeConfig({ gpgpuEmitters: '[{"shape":"disc"}]' }).gpgpuEmitters === '[{"shape":"disc"}]');
  check('emitterListActive: false at default, true with a valid list',
    EL.emitterListActive(BASE) === false
    && EL.emitterListActive({ gpgpuEmitters: '[{"shape":"disc"}]' }) === true
    && EL.emitterListActive({ gpgpuEmitters: '[{"shape":"blob"}]' }) === false);
}

if (failures > 0) {
  console.error(`layer1-wp4-emitter-list: ${failures}/${checks} checks FAILED`);
  process.exit(1);
}
console.log(`layer1-wp4-emitter-list: ${checks}/${checks} checks passed`);

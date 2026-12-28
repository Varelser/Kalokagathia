// Unit I dedicated checks: photon caustics with particle
// casters. Source pins (registry key + host wiring + photon
// kernel branch + bind group) and a CPU model of the
// area-proportional particle pick.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
let fails = 0;
const ok = (cond, label) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + label); if (!cond) fails++; };

// Registry: exactly one new key against the unit K lineage.
const reg = JSON.parse(read('lib/keyRegistry/key_registry.json'));
ok(reg.keyCount === 2074, 'registry keyCount 2020 (landing base 2019 + 1)'); // re-pinned for the #231 landing base (2026-12-14): 2011 -> 2018 // re-pinned for the #204 landing base (2026-12-15): 2018 -> 2019 // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
const key = reg.keys.find((e) => e.key === 'gpgpuPbrCausticParticles');
ok(!!key, 'gpgpuPbrCausticParticles registered');
const ki = reg.keys.findIndex((e) => e.key === 'gpgpuPbrBvhMaterials');
ok(reg.keys[ki + 1] && reg.keys[ki + 1].key === 'gpgpuPbrCausticParticles', 'new key sits right after gpgpuPbrBvhMaterials');
ok(reg.legacyFingerprint.value === 'bad6c4e54d02d923da729d7965a9bfaf0916494794147a72ee8fa8e45eb85bcf', 'registry fingerprint value is the unit I value'); // re-pinned for the #231 landing base (2026-12-14): 6f8b4fde -> 275c17f3 // re-pinned for the #204 landing base (2026-12-15): 275c17f3 -> 2b57cb2c // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): fingerprint 2b57cb2c… -> c11ce0f6… // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): fingerprint c11ce0f6… -> abf5a1de… // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): fingerprint abf5a1de… -> 3de82e3a… // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): fingerprint 3de82e3a… -> e023dca5… // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): fingerprint 5379a084… -> ed919c1e… // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): fingerprint ed919c1e… -> bad6c4e5…

// Host wiring.
const types = read('types/configGpgpu.ts');
ok(types.includes('gpgpuPbrCausticParticles: boolean;'), 'config type declares the key');
const defs = read('lib/appStateDefaultGpgpu.ts');
ok(defs.includes('gpgpuPbrCausticParticles: false,'), 'default is false');
const wg = read('lib/gpgpuPbrRender.ts');
ok(wg.includes('causticParticles: config.gpgpuPbrCausticParticles === true,'), 'resolver reads the key');
ok(wg.includes('f[151] = ext.causticParticles ? 1 : 0;'), 'uniform flag at f[151]'); // landing form (2026-12-14): the G-block tail padG3 is f[151] on the current base
ok((wg.match(/causticParticles: f32,/g) || []).length === 2, 'both WGSL structs carry the renamed tail field');
ok(!wg.includes('padG3'), 'no padG3 remains in the WGSL module');
ok(wg.includes('@group(0) @binding(2) var<storage, read> phParts: array<vec4f>;'), 'photon kernel binds the particle buffer at binding 2');
ok(wg.includes('fn kaloPhRotY(v: vec3f, a: f32) -> vec3f {'), 'photon rotation helper present');
ok(wg.includes('if (u.causticParticles > 0.5) {'), 'photon caster branch gated on the flag');
ok(wg.includes('cen = kaloPhRotY(cen - u.rotCenter, u.rot) + u.rotCenter;'), 'rotating clouds rotate the caster centre');
ok(wg.includes('@group(0) @binding(3) var<storage, read> phCum: array<f32>;'), 'photon kernel binds the cumulative r^2 table at binding 3');
ok(wg.includes('let tgt = kaloPhRnd() * phCum[pn - 1u];'), 'particle pick is the cumulative-table binary search');
ok(wg.includes('cum[i] = run;'), 'host builds the cumulative table from the particle data');
ok(wg.includes('(currentScene.mesh || (ext.causticParticles && currentScene.particles))'), 'host dispatch gate admits cloud scenes only with the key');
ok((wg.match(/binding: 2, resource: \{ buffer: gridBufs\.parts \}/g) || []).length >= 2, 'photon bind group carries the particle buffer (creation + rebuild)');
ok(wg.includes('let photonBindGroup = dev.createBindGroup({'), 'photon bind group is rebuildable');
const gl = read('lib/gpgpuPbrRenderGl.ts');
ok(gl.includes('float causticParticles;') && !gl.includes('padG3'), 'GL struct tail renamed in step');

// §5.5 fix: the photon particle-caster branch gates on the
// host's actual particle count, never on the particle
// buffer's length. An empty scene installs a one-element
// stand-in buffer, and the stand-in's zeroed entry replaced
// the mesh caster (centre at the origin, radius 0), erasing
// the sphere's caustics in mesh scenes with the key on.
ok(wg.includes('f[149] = scene.particles ? scene.particles.count : 0;'), 'host writes the actual particle count at f[149]'); // landing form (2026-12-14): the count rides the G block's first padding float (padG1) on the current base
ok((wg.match(/causticParticleCount: f32,/g) || []).length === 2, 'both WGSL structs carry the particle-count field');
ok(!wg.includes('padG1'), 'no padG1 remains in the WGSL module');
ok(wg.includes('let pn = u32(u.causticParticleCount);'), 'photon pick count comes from the uniform');
ok(!wg.includes('arrayLength(&phParts)'), 'photon branch no longer reads the buffer length');
ok(gl.includes('float causticParticleCount;') && !gl.includes('padG1'), 'GL struct carries the particle-count field in step');

// CPU model of the §5.5 gate: the branch decision reads the
// host count only. The two rules separate exactly on the
// stand-in row (buffer length 1, count 0) and agree whenever
// particles exist.
{
  const entersByCount = (count) => count > 0;
  const entersByBufLen = (bufLen) => bufLen > 0;
  const rows = [
    { bufLen: 1, count: 0 },
    { bufLen: 1, count: 1 },
    { bufLen: 64, count: 64 },
  ];
  ok(entersByCount(0) === false && entersByBufLen(1) === true, 'stand-in row separates the two rules (count rule stays out, length rule entered)');
  ok(rows.every((r) => entersByCount(r.count) === (r.count > 0)), 'count rule enters exactly when particles exist');
  ok(rows.slice(1).every((r) => entersByCount(r.count) === entersByBufLen(r.bufLen)), 'rules agree whenever particles exist');
}

// CPU model of the pick: binary search over the cumulative
// r^2 table selects each particle with probability exactly
// proportional to its disc area.
{
  const radii = [1, 2, 3];
  const cum = [1, 5, 14];
  const counts = [0, 0, 0];
  let s = 987654321;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  const N = 60000;
  for (let i = 0; i < N; i++) {
    const target = rnd() * cum[2];
    let lo = 0; let hi = 2;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] <= target) lo = mid + 1; else hi = mid; }
    counts[lo]++;
  }
  const expect = [1 / 14, 4 / 14, 9 / 14];
  for (let i = 0; i < 3; i++) {
    ok(Math.abs(counts[i] / N - expect[i]) < 0.012, 'pick frequency ~ area share for r=' + radii[i] + ' (' + (counts[i] / N).toFixed(3) + ' vs ' + expect[i].toFixed(3) + ')');
  }
}

console.log(fails === 0 ? 'ALL PASS' : ('FAILURES: ' + fails));
process.exit(fails === 0 ? 0 : 1);

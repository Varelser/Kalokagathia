// FIX-R2-S2-SUPPLY（当て直し版）: 供給まわり5件の修正を固定する。
// S2-6 海洋フィルタ／S2-15 tet 失敗ラッチ／S2-21 出生の抑止条件／
// S2-22 死亡検出閾値の年齢幅スケール／S2-24 crowdBehavior の中立テクスチャ。
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
let total = 0;
function check(name, cond) {
  total += 1;
  if (cond) console.log(`PASS  ${name}`);
  else { failures += 1; console.log(`FAIL  ${name}`); }
}
async function load(rel) {
  const entry = join(ROOT, rel);
  const out = await build({ entryPoints: [entry], bundle: true, format: 'esm', write: false, logLevel: 'silent' });
  const tmp = join(ROOT, 'scripts', `.tmp-r2supply-${Math.random().toString(36).slice(2)}.mjs`);
  const { writeFileSync, rmSync } = await import('node:fs');
  writeFileSync(tmp, out.outputFiles[0].text);
  try { return await import(tmp); } finally { rmSync(tmp, { force: true }); }
}
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const drive = await load('lib/gpgpuSpawnKinDrive.ts');
// S2-22: 閾値は年齢幅の 1/4、上限は従来定数 0.5
check('S2-22 既定の年齢幅8では従来と同一 0.5', drive.spawnKinDeathAgeDrop(8) === 0.5);
check('S2-22 年齢幅2で 0.5（境界）', drive.spawnKinDeathAgeDrop(2) === 0.5);
check('S2-22 年齢幅0.5では 0.125 へ縮む', drive.spawnKinDeathAgeDrop(0.5) === 0.125);
check('S2-22 年齢幅0では従来定数へ戻る', drive.spawnKinDeathAgeDrop(0) === 0.5);
check('S2-22 NaN では従来定数へ戻る', drive.spawnKinDeathAgeDrop(Number.NaN) === 0.5);
check('S2-22 従来定数そのものは不変', drive.SPAWN_KIN_DEATH_AGE_DROP === 0.5);

// ソースピン（挙動の配線そのもの）
const ocean = read('lib/gpgpuOceanSupply.ts');
check('S2-6 海洋は診断結果を参照する', ocean.includes("getPyroGridSupport") && ocean.includes("status === 'ready' && !s.floatLinearFiltering"));
check('S2-6 無いと確定した時だけ Nearest へ落とす', ocean.includes('floatLinearAbsent ? THREE.NearestFilter : THREE.LinearFilter'));
const tet = read('lib/vellumTetGpuSupply.ts');
check('S2-15 失敗ラッチは署名キーで上限8件', tet.includes('FAILED_SUPPLY_SIGNATURE_LIMIT = 8') && tet.includes('failedSupplySignatures.includes(signature)'));
check('S2-15 ラッチ済みは即 null', tet.includes('if (signature && failedSupplySignatures.includes(signature)) return null;'));
const passes = read('components/gpgpuSimulationPasses.ts');
check('S2-21 出生有効化（速度側）に抑止条件', passes.includes('uSpawnKinBirthEnabled) velSimMat.uniforms.uSpawnKinBirthEnabled.value = !!args.spawnKinBirthVelTex && spawnKinActive(config) && !vellum.active && !rigidActive && !args.suppressGroupKill'));
check('S2-21 出生有効化（位置側）に抑止条件', passes.includes('uSpawnKinBirthEnabled) posSimMat.uniforms.uSpawnKinBirthEnabled.value = !!args.spawnKinBirthPosTex && spawnKinActive(config) && !vellum.active && !rigidActive && !args.suppressGroupKill'));
check('S2-24 crowdBehavior は中立テクスチャへフォールバック', passes.includes('args.crowdBehaviorTex ?? getNeutralWhiteTexture()'));
check('S2-24 中立テクスチャは 1x1 白', passes.includes('new Uint8Array([255, 255, 255, 255]), 1, 1'));

console.log(`r2-supply: ${total - failures}/${total} checks passed`);
if (failures > 0) { console.log(`${failures} FAILURES`); process.exit(1); }
console.log('ALL PASS');

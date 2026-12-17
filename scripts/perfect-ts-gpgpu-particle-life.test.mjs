#!/usr/bin/env node
// perfect-ts-gpgpu-particle-life.test.mjs — テスト強化単位 #349
// PERFECT-TS-GPGPUPARTICLELIFE
//
// 目的: lib/gpgpuParticleLife.ts（種間相互作用行列の生成）の
// うち、変異実測で「本物の穴」と確定した16件を殺す。残り1件
// はコメント中の数字（アーティファクト）のため対象外。
//
// 殺す形: 定数・ラダーの直接固定、clampSpecies の境界（種数
// 0 / 1 / 2 / 上限超）での行列サイズ、cells / snakes /
// community の行列の完全一致、random のシード経路の固定、
// flatten の 36 要素レイアウトと上限境界。
//
// 仕様の正は実装の現行挙動。
// Run: node scripts/perfect-ts-gpgpu-particle-life.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/gpgpuParticleLife.ts');

// ---- 定数とラダー（L19 / L22 / L23） ----------------------------------
check('PARTICLE_LIFE_MAX_SPECIES は 6', M.PARTICLE_LIFE_MAX_SPECIES === 6);
check('BRIGHTNESS ラダー', sameJson([...M.PARTICLE_LIFE_BRIGHTNESS], [0.45, 0.65, 0.85, 1.0, 0.55, 0.75]));
check('SIZE ラダー', sameJson([...M.PARTICLE_LIFE_SIZE], [1.3, 1.0, 0.8, 1.15, 0.9, 1.05]));

// ---- clampSpecies の境界（L33: || 4 と下限 2、上限 6） -----------------
check('種数 0 は 4 に落ちる（|| 4）', M.cellsMatrix(0).length === 4);
check('種数 1 は下限 2', M.cellsMatrix(1).length === 2);
check('種数 2 は 2', M.cellsMatrix(2).length === 2);
check('種数 6 は 6', M.cellsMatrix(6).length === 6);
check('種数 10 は上限 6', M.cellsMatrix(10).length === 6);

// ---- cells 行列（L40: 対角の判定と値） ---------------------------------
check('cells(3) の完全一致', sameJson(M.cellsMatrix(3), [
  [0.85, -0.35, -0.35],
  [-0.35, 0.85, -0.35],
  [-0.35, -0.35, 0.85],
]));

// ---- snakes 行列（L49 / L50 / L51） ------------------------------------
check('snakes(4) の完全一致', sameJson(M.snakesMatrix(4), [
  [0.05, 0.95, -0.1, -0.35],
  [-0.35, 0.05, 0.95, -0.1],
  [-0.1, -0.35, 0.05, 0.95],
  [0.95, -0.1, -0.35, 0.05],
]));

// ---- community 行列（L64: 対角 0.6） ------------------------------------
check('community(4) の完全一致', sameJson(M.communityMatrix(4), [
  [0.6, 0.45, -0.65, 0.45],
  [0.45, 0.6, 0.45, -0.65],
  [-0.65, 0.45, 0.6, 0.45],
  [0.45, -0.65, 0.45, 0.6],
]));

// ---- random のシード経路（L73: || 0） ----------------------------------
{
  const a = M.randomMatrix(3, 5);
  const b = M.randomMatrix(3, 0);
  check('random(3, 5) は random(3, 0) と異なる（シードが効く）', !sameJson(a, b));
  check('random(3, 5) は決定的', sameJson(a, M.randomMatrix(3, 5)));
  check('random の値は [-1, 1] の範囲で 0.001 刻み',
    a.flat().every((v) => v >= -1 && v <= 1 && Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-9));
}

// ---- flatten のレイアウトと境界（L100 / L101） --------------------------
{
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  const flat = M.flattenParticleLifeMatrix(M.cellsMatrix(6));
  check('flatten の長さは 36', flat.length === 36);
  check('flatten は stride 6 の row-major', near(flat[0], 0.85) && near(flat[1], -0.35) && near(flat[7], 0.85) && near(flat[35], 0.85));
  const small = M.flattenParticleLifeMatrix(M.cellsMatrix(2));
  check('flatten の余りは 0 埋め', small[2] === 0 && small[35] === 0 && near(small[6], -0.35));
  // 6x6 ちょうどの入力で境界を踏んでも例外なく処理できること
  // （<= 化変異では matrix[6] を読んで例外になる）。
  let threw = false;
  try { M.flattenParticleLifeMatrix(M.cellsMatrix(6)); } catch { threw = true; }
  check('flatten(6x6) は例外なし', !threw);
  check('uniform 配列は particleLifeMatrix と一致',
    sameJson([...M.particleLifeUniformArray('cells', 3, 0)], [...M.flattenParticleLifeMatrix(M.cellsMatrix(3))]));
}

console.log(`perfect-ts-gpgpu-particle-life: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

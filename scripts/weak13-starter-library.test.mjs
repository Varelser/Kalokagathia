#!/usr/bin/env node
// weak13-starter-library.test.mjs — テスト強化単位 #344
// WEAK13-STARTERLIBRARY
//
// 目的: lib/starterLibrary.ts がエクスポートするライブラリ
// オブジェクトとパック用シーケンス項目の値のうち、変異実測
// （WEAK13-TRIAGE）で「本物の穴」と確定した8件を殺す。
//
// 殺す形: ライブラリオブジェクトの値の固定（pin）。
// - パック用シーケンス項目の holdSeconds 3.28 /
//   transitionSeconds 1.18 / screenSequenceDriveMultiplier 1.06
// - STARTER_PRESET_LIBRARY の version 1、currentConfig と
//   activePresetId が STARTER_PRESETS[0] を指すこと、
//   presetBlendDuration 1.4、sequenceLoopEnabled true
//
// 仕様の正は実装の現行挙動。
// Run: node scripts/weak13-starter-library.test.mjs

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

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/starterLibrary.ts');
const LIB = M.STARTER_PRESET_LIBRARY;
const PRESETS = M.STARTER_PRESETS;
const SEQ = M.STARTER_PRESET_SEQUENCE;

// ---- パック用シーケンス項目の値（L34 / L35 / L40） -------------------
const packSeq = SEQ.filter((item) => item.id.startsWith('starter-sequence-pack-'));
check('パック用シーケンス項目が存在する', packSeq.length > 0);
for (const item of packSeq) {
  check(`holdSeconds 3.28 (${item.id})`, item.holdSeconds === 3.28);
  check(`transitionSeconds 1.18 (${item.id})`, item.transitionSeconds === 1.18);
  check(`screenSequenceDriveMultiplier 1.06 (${item.id})`, item.screenSequenceDriveMultiplier === 1.06);
}

// ---- ライブラリオブジェクト（L94 / L96 / L97 / L98 / L99） ------------
check('version は 1', LIB.version === 1);
check('プリセットが1件以上ある', PRESETS.length > 0);
check('currentConfig は先頭プリセットの config', LIB.currentConfig === PRESETS[0]?.config);
check('activePresetId は先頭プリセットの id', LIB.activePresetId === PRESETS[0]?.id);
check('presetBlendDuration は 1.4', LIB.presetBlendDuration === 1.4);
check('sequenceLoopEnabled は true', LIB.sequenceLoopEnabled === true);
check('ライブラリの presets は STARTER_PRESETS そのもの', LIB.presets === PRESETS);
check('ライブラリの presetSequence は STARTER_PRESET_SEQUENCE そのもの', LIB.presetSequence === SEQ);

console.log(`weak13-starter-library: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

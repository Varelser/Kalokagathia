#!/usr/bin/env node
// perfect-ts-embed-control.test.mjs — 単位 #378
// PERFECT-TS-EMBEDCONTROL
//
// 対象: lib/embedControl.ts（埋め込み postMessage 制御）の
// テスト強化。変異実測（2026-12-15）で生き残った19件を対象に、
// 解析の境界と処理結果を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-embed-control.test.mjs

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

const M = await load('lib/embedControl.ts');
const D = await load('lib/appStateConfigDefaults.ts');
const msg = (o) => ({ ns: 'kalokagathia', v: 1, ...o });
const parse = M.parseEmbedControlMessage;

// ---- 解析の境界 ---------------------------------------------------------------------
check('null は null', parse(null) === null);
check('文字列は null', parse('kalokagathia') === null);
check('配列は null', parse([msg({ type: 'getState' })]) === null);
check('ns 不一致は null', parse({ ns: 'other', v: 1, type: 'getState' }) === null);
check('v 不一致は null', parse({ ns: 'kalokagathia', v: 2, type: 'getState' }) === null);
check('getState', parse(msg({ type: 'getState' })).type === 'getState');
check('未知の type は null', parse(msg({ type: 'bogus' })) === null);
check('setParam 正常', (() => {
  const c = parse(msg({ type: 'setParam', key: 'k', value: 1 }));
  return c.type === 'setParam' && c.key === 'k' && c.value === 1;
})());
check('setParam 1文字キー', parse(msg({ type: 'setParam', key: 'a', value: 1 })) !== null);
check('setParam 空キーは null', parse(msg({ type: 'setParam', key: '', value: 1 })) === null);
check('setParam 数値キーは null', parse(msg({ type: 'setParam', key: 5, value: 1 })) === null);
check('setParam value 無しは null', parse(msg({ type: 'setParam', key: 'k' })) === null);
check('applyPreset 正常', parse(msg({ type: 'applyPreset', id: 'x' })).id === 'x');
check('applyPreset 空 id は null', parse(msg({ type: 'applyPreset', id: '' })) === null);
check('applyPreset 数値 id は null', parse(msg({ type: 'applyPreset', id: 5 })) === null);
check('setUserParam 正常', parse(msg({ type: 'setUserParam', name: 'n', value: 1 })).name === 'n');
check('setUserParam value 無しは null', parse(msg({ type: 'setUserParam', name: 'nn' })) === null);
check('setUserParam 数値名は null', parse(msg({ type: 'setUserParam', name: 5, value: 1 })) === null);

// ---- 処理結果 -------------------------------------------------------------------------
const applied = [];
const handlers = {
  config: D.DEFAULT_CONFIG,
  applyValue: (k, v) => applied.push([k, v]),
  applyPresetById: (id) => id === 'known',
  getState: () => ({ presetId: 'p1', isPlaying: true }),
};
const handle = (o) => M.handleEmbedControlMessage(o, handlers);
check('非プロトコルは未処理', (() => {
  const r = handle({ hello: 1 });
  return r.handled === false && r.reason === 'not-a-protocol-message';
})());
check('setParam 適用', (() => {
  const r = handle(msg({ type: 'setParam', key: 'gpgpuMorphScale', value: 2 }));
  return r.handled === true && applied.length === 1 && applied[0][0] === 'gpgpuMorphScale' && applied[0][1] === 2;
})());
check('setParam 未知キーは拒否', (() => {
  const r = handle(msg({ type: 'setParam', key: 'noSuchKey', value: 2 }));
  return r.handled === false && r.reason.startsWith('setParam rejected:') && r.reason.includes('noSuchKey');
})());
check('setParam 無変化は拒否', (() => {
  const r = handle(msg({ type: 'setParam', key: 'gpgpuMorphScale', value: D.DEFAULT_CONFIG.gpgpuMorphScale }));
  return r.handled === false && r.reason === 'setParam rejected: no change';
})());
check('applyPreset 既知', handle(msg({ type: 'applyPreset', id: 'known' })).handled === true);
check('applyPreset 未知', (() => {
  const r = handle(msg({ type: 'applyPreset', id: 'nope' }));
  return r.handled === false && r.reason === 'applyPreset: unknown id';
})());
check('getState 応答', (() => {
  const r = handle(msg({ type: 'getState' }));
  return r.handled === true && r.reply.ns === 'kalokagathia' && r.reply.v === 1
    && r.reply.type === 'state' && r.reply.presetId === 'p1' && r.reply.isPlaying === true;
})());

console.log(`perfect-ts-embed-control: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

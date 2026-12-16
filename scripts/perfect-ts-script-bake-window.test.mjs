#!/usr/bin/env node
// perfect-ts-script-bake-window.test.mjs — 単位 #365
// PERFECT-TS-SCRIPTBAKEWINDOW
//
// 対象: lib/scriptBakeWindow.ts（スクリプトベイク窓の契約）の
// テスト強化。変異実測（2026-12-15）で生き残った23件を対象に、
// パッチの選別（書けるキー・型・範囲）とメッセージ形状検査の
// 全分岐を固定する。仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-script-bake-window.test.mjs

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

const M = await load('lib/scriptBakeWindow.ts');
const pick = M.pickScriptBakeWindowPatch;

// ---- 定数 -------------------------------------------------------------------
check('モードパラメータ', M.SCRIPT_BAKE_WINDOW_MODE_PARAM === 'appMode' && M.SCRIPT_BAKE_WINDOW_MODE_VALUE === 'script-bake');
check('セッションパラメータ', M.SCRIPT_BAKE_WINDOW_SESSION_PARAM === 'scriptBakeBridgeSession');
check('窓の名前', M.SCRIPT_BAKE_WINDOW_NAME === 'kalokagathia-script-bake');
check('窓の特徴文字列', M.scriptBakeWindowFeatures() === 'popup=yes,width=880,height=760,resizable=yes,scrollbars=yes');

// ---- pickScriptBakeWindowPatch -------------------------------------------------
check('有効な4キーは通る', (() => {
  const out = pick({ gpgpuScriptEnabled: true, gpgpuScriptTarget: 'attrBake', gpgpuScriptSource: 'x', gpgpuScriptSeed: 7 });
  return out.gpgpuScriptEnabled === true && out.gpgpuScriptTarget === 'attrBake'
    && out.gpgpuScriptSource === 'x' && out.gpgpuScriptSeed === 7;
})());
check('範囲外ターゲットは落ちる', pick({ gpgpuScriptTarget: 'bogus' }).gpgpuScriptTarget === undefined);
check('非文字列ターゲットは落ちる', pick({ gpgpuScriptTarget: 42 }).gpgpuScriptTarget === undefined);
check('非文字列ソースは落ちる', pick({ gpgpuScriptSource: 42 }).gpgpuScriptSource === undefined);
check('非 boolean の enabled は落ちる', pick({ gpgpuScriptEnabled: 'yes' }).gpgpuScriptEnabled === undefined);
check('シードは切り捨て', pick({ gpgpuScriptSeed: 7.9 }).gpgpuScriptSeed === 7);
check('シード下限は 0', pick({ gpgpuScriptSeed: -5 }).gpgpuScriptSeed === 0);
check('シード上限は 2^32-1', pick({ gpgpuScriptSeed: 4294967296 }).gpgpuScriptSeed === 4294967295);
check('シード NaN は落ちる', pick({ gpgpuScriptSeed: NaN }).gpgpuScriptSeed === undefined);
check('シード Infinity は落ちる', pick({ gpgpuScriptSeed: Infinity }).gpgpuScriptSeed === undefined);
check('シード文字列は落ちる', pick({ gpgpuScriptSeed: '7' }).gpgpuScriptSeed === undefined);
check('書けないキーは含まれない', (() => {
  const out = pick({ gpgpuScriptFormatVersion: 99, gpgpuScriptOutputHash: 'h' });
  return out.gpgpuScriptFormatVersion === undefined && out.gpgpuScriptOutputHash === undefined;
})());

// ---- buildScriptBakeWindowSlice --------------------------------------------------
const slice = {
  gpgpuScriptEnabled: true, gpgpuScriptTarget: 'fieldBake', gpgpuScriptSource: 'src',
  gpgpuScriptSeed: 3, gpgpuScriptFormatVersion: 1, gpgpuScriptOutputHash: 'abc',
};
check('スライスは6キーを写す', JSON.stringify(M.buildScriptBakeWindowSlice({ ...slice, extra: 1 })) === JSON.stringify(slice));

// ---- isScriptBakeWindowSlice -------------------------------------------------------
check('正しいスライスは true', M.isScriptBakeWindowSlice(slice) === true);
check('null は false', M.isScriptBakeWindowSlice(null) === false);
check('文字列は false', M.isScriptBakeWindowSlice('slice') === false);
check('enabled 型違いは false', M.isScriptBakeWindowSlice({ ...slice, gpgpuScriptEnabled: 'yes' }) === false);
check('target 範囲外は false', M.isScriptBakeWindowSlice({ ...slice, gpgpuScriptTarget: 'bogus' }) === false);
check('target 型違いは false', M.isScriptBakeWindowSlice({ ...slice, gpgpuScriptTarget: 42 }) === false);
check('source 型違いは false', M.isScriptBakeWindowSlice({ ...slice, gpgpuScriptSource: 42 }) === false);
check('seed 型違いは false', M.isScriptBakeWindowSlice({ ...slice, gpgpuScriptSeed: '3' }) === false);
check('seed NaN は false', M.isScriptBakeWindowSlice({ ...slice, gpgpuScriptSeed: NaN }) === false);
check('formatVersion 型違いは false', M.isScriptBakeWindowSlice({ ...slice, gpgpuScriptFormatVersion: '1' }) === false);
check('outputHash 型違いは false', M.isScriptBakeWindowSlice({ ...slice, gpgpuScriptOutputHash: 42 }) === false);

// ---- isScriptBakeWindowHostMessage ---------------------------------------------------
const host = M.isScriptBakeWindowHostMessage;
check('connect は true', host({ type: 'script-bake-window-connect', sessionId: 's', slice }) === true);
check('slice は true', host({ type: 'script-bake-window-slice', sessionId: 's', slice }) === true);
check('bake-result は true', host({ type: 'script-bake-window-bake-result', sessionId: 's', ok: true, summary: 'x', outputHash: 'h' }) === true);
check('null は false', host(null) === false);
check('未知の type は false', host({ type: 'script-bake-window-nope', sessionId: 's' }) === false);
check('接頭辞違いは false', host({ type: 'other-connect', sessionId: 's', slice }) === false);
check('sessionId 型違いは false', host({ type: 'script-bake-window-connect', sessionId: 42, slice }) === false);
check('スライス不正は false', host({ type: 'script-bake-window-connect', sessionId: 's', slice: null }) === false);
check('bake-result の ok 型違いは false', host({ type: 'script-bake-window-bake-result', sessionId: 's', ok: 'yes', summary: 'x', outputHash: 'h' }) === false);

// ---- isScriptBakeWindowClientMessage ---------------------------------------------------
const client = M.isScriptBakeWindowClientMessage;
check('ready は true', client({ type: 'script-bake-window-ready', sessionId: 's' }) === true);
check('closed は true', client({ type: 'script-bake-window-closed', sessionId: 's' }) === true);
check('patch は true', client({ type: 'script-bake-window-patch', sessionId: 's', patch: {} }) === true);
check('patch null は false', client({ type: 'script-bake-window-patch', sessionId: 's', patch: null }) === false);
check('patch 配列は false', client({ type: 'script-bake-window-patch', sessionId: 's', patch: [] }) === false);
check('run-bake は true', client({ type: 'script-bake-window-run-bake', sessionId: 's', source: 'x' }) === true);
check('run-bake source 型違いは false', client({ type: 'script-bake-window-run-bake', sessionId: 's', source: 42 }) === false);
check('null は false', client(null) === false);
check('未知の type は false', client({ type: 'script-bake-window-nope', sessionId: 's' }) === false);
check('sessionId 型違いは false', client({ type: 'script-bake-window-ready', sessionId: 42 }) === false);

// ---- URL とセッション -------------------------------------------------------------
const url = M.buildScriptBakeWindowUrl('https://example.com/app?x=1', 'sess-1');
check('URL にモードとセッションが付く', url.includes('appMode=script-bake') && url.includes('scriptBakeBridgeSession=sess-1') && url.includes('x=1'));
const sid = M.createScriptBakeWindowSessionId();
check('セッションIDの形', /^script-bake-window-\d+-[0-9a-z]{1,8}$/.test(sid));

console.log(`perfect-ts-script-bake-window: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');

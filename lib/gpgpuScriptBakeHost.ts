/**
 * Script bake host execution (SCRIPT-WINDOW stage 2).
 *
 * The authoring window asks the host to run the bake;
 * this module is the host-side orchestration: build the
 * execution inputs from the config's own initial data,
 * run one bake through the runner (created per run and
 * disposed after), and summarise the result for the
 * window's result display. The runner factory is
 * injected so the orchestration is unit-testable with a
 * fake runner; production passes
 * createDefaultScriptBakeRunner
 * (lib/gpgpuScriptBakeWorkerFactory.ts).
 */

import type { ParticleConfig } from '../types';
import { buildGpgpuInitialData } from './gpgpuInitialData';
import { getMaxGpgpuTexSize } from './gpuTier';
import {
  GpgpuScriptBakeStore,
  scriptBakeInputsFromInitialData,
  type GpgpuScriptConfigSlice,
  type ScriptBakeInputs,
} from './gpgpuScriptBake';
import type { GpgpuScriptBakeRunner, ScriptBakeResult } from './gpgpuScriptBakeRunner';

/** The pool tex size for a particle count — the same
 *  ladder the scene uses (sceneMetaballSystem's
 *  getTexSizeForCount, same GPU cap source). */
export function texSizeForScriptBake(count: number): number {
  const cap = getMaxGpgpuTexSize();
  const n = Math.ceil(Math.sqrt(Math.max(1, count)));
  const sizes = [16, 32, 64, 128, 256, 512, 768, 1024].filter((s) => s <= cap);
  return sizes.find((s) => s >= n) ?? cap;
}

/**
 * The execution inputs for a window-requested run: the
 * config's base initial data (the plain build — session
 * materials such as clouds and paths are the live
 * runtime's, not the authoring run's), converted to the
 * worker's input shape. Null when the data cannot be
 * derived.
 */
export function buildScriptBakeInputsForConfig(
  config: Pick<ParticleConfig, 'gpgpuCount' | 'gpgpuBounceRadius' | 'gpgpuEmitShape' | 'gpgpuSeed' | 'gpgpuAgeMax'>,
): ScriptBakeInputs | null {
  const texSize = texSizeForScriptBake(config.gpgpuCount ?? 4096);
  const { posData, velData } = buildGpgpuInitialData(
    texSize,
    config.gpgpuBounceRadius,
    config.gpgpuEmitShape,
    config.gpgpuSeed,
    config.gpgpuAgeMax,
  );
  return scriptBakeInputsFromInitialData(posData, velData);
}

/** The result summary the window displays (and the host
 *  panel mirrors in its status line). */
export function summarizeScriptBakeResult(result: ScriptBakeResult): { ok: boolean; summary: string; outputHash: string } {
  if (!result.ok) {
    const lines = [`ベイク実行: 失敗 — ${result.error}`];
    if (result.retained) lines.push('直前の動作版のベイク出力を維持しています。');
    return { ok: false, summary: lines.join('\n'), outputHash: '' };
  }
  const lines = [
    'ベイク実行: 成功',
    `対象: ${result.target}`,
    `出力ハッシュ: ${result.hash}`,
    `Worker 実行時間: ${Math.round(result.workerExecMs)}ms${result.startupMs > 0 ? `（初回起動 ${Math.round(result.startupMs)}ms を含まない）` : ''}`,
  ];
  if (result.channels && Object.keys(result.channels).length > 0) {
    lines.push(`採用チャンネル: ${Object.keys(result.channels).join(', ')}`);
  }
  return { ok: true, summary: lines.join('\n'), outputHash: result.hash };
}

/**
 * Run one bake for the window: build the store from the
 * slice (the caller has already applied the source to
 * the standing config through the validated patch path),
 * create the runner, bake once, dispose. Never throws —
 * failures come back in the summary.
 */
export async function executeScriptBakeRun(args: {
  slice: GpgpuScriptConfigSlice;
  inputs: ScriptBakeInputs | null;
  createRunner: (store: GpgpuScriptBakeStore) => GpgpuScriptBakeRunner;
}): Promise<{ ok: boolean; summary: string; outputHash: string }> {
  if (!args.inputs) {
    return { ok: false, summary: 'ベイク実行: 失敗 — 実行入力（初期データ）を組み立てられませんでした。', outputHash: '' };
  }
  let runner: GpgpuScriptBakeRunner | null = null;
  try {
    const store = new GpgpuScriptBakeStore(args.slice);
    runner = args.createRunner(store);
    const result = await runner.bakeOne({ inputs: args.inputs });
    return summarizeScriptBakeResult(result);
  } catch (error) {
    return {
      ok: false,
      summary: `ベイク実行: 失敗 — ${error instanceof Error ? error.message : String(error)}`,
      outputHash: '',
    };
  } finally {
    try { runner?.dispose(); } catch { /* disposal is best-effort */ }
  }
}

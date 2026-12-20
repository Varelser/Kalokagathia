/**
 * R1 M-5 / L-2 / L-5: share-link application helpers.
 *
 * This file is deliberately independent of CC-1's lib/safeApplySharedConfig.ts
 * (H-2). It only separates "the apply step threw" from "the fetch/decode
 * failed" and bounds the retry of failing network fetches.
 */

/** Run one apply step; false (after reporting) when it throws. */
export function runShareApply(step: () => void, onFail: (error: unknown) => void): boolean {
  try {
    step();
    return true;
  } catch (error) {
    try { onFail(error); } catch { /* reporting must not throw */ }
    return false;
  }
}

/** L-2: after this many failed network fetches the link is settled. */
export const SHARE_FETCH_MAX_FAILURES = 3;

export interface ShareFailureCounter {
  hash: string | null;
  count: number;
}

/** Record one failure for `hash`; returns true when the retry budget is spent. */
export function recordShareFetchFailure(counter: ShareFailureCounter, hash: string, max = SHARE_FETCH_MAX_FAILURES): boolean {
  if (counter.hash !== hash) {
    counter.hash = hash;
    counter.count = 0;
  }
  counter.count += 1;
  return counter.count >= max;
}

export const SHARE_APPLY_FAILED_MESSAGE = '共有リンクの設定を適用できませんでした。リンクが壊れているか、古い形式の可能性があります。';
export const SHARE_DECODE_FAILED_MESSAGE = '共有リンクを読み取れませんでした。リンクが壊れている可能性があります。';
export const SHARE_FETCH_FAILED_MESSAGE = '共有リンクのプリセットを取得できませんでした。通信状態を確認して、ページを再読み込みしてください。';

import React, { useCallback, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useT } from '../lib/i18n';
import type { UiStringId } from '../lib/uiStrings';
import {
  FIRST_RUN_TUTORIAL_STEPS,
  FIRST_RUN_TUTORIAL_STEP_COUNT,
  firstRunTutorialReducer,
  getFirstRunTutorialStorage,
  initialFirstRunTutorialState,
  isLastFirstRunTutorialStep,
  markFirstRunTutorialSeen,
  shouldShowFirstRunTutorial,
  type FirstRunTutorialAction,
  type FirstRunTutorialState,
} from './firstRunTutorialMachine';

/**
 * First-run tutorial (KCB4): a small four-step card for first-time
 * visitors only — welcome / controls / custom code / gallery & export.
 *
 * Standing UI rule for this app: overlays must not cover the canvas.
 * The card is therefore small, anchored to the bottom-left corner (the
 * GPU-tier warnings own the right side), and closable at any time via
 * the × button, the Skip button, or Escape. Finishing, skipping or
 * closing writes the localStorage seen flag; from then on — and on
 * every later visit — this component renders null and the UI is
 * identical to before it existed. It never reads or writes app config.
 *
 * Mounted once in App.tsx, in the standard (non-kiosk/stream/embed)
 * render branch only, so exhibition and stream surfaces never see it.
 */

/** Step body copy lives in the UI dictionary (F1 unit 11); this map
 *  keeps only the id per step and the render below resolves it. */
const STEP_BODY_IDS: Record<string, UiStringId> = {
  welcome: 'app.tutorial.bodyWelcome',
  controls: 'app.tutorial.bodyControls',
  'custom-code': 'app.tutorial.bodyCustomCode',
  'gallery-export': 'app.tutorial.bodyGalleryExport',
};

export const FirstRunTutorial: React.FC = () => {
  const t = useT();
  const [state, setState] = useState<FirstRunTutorialState | null>(() => (
    shouldShowFirstRunTutorial(getFirstRunTutorialStorage())
      ? initialFirstRunTutorialState
      : null
  ));

  const dispatch = useCallback((action: FirstRunTutorialAction) => {
    setState((prev) => {
      if (!prev) return prev;
      const next = firstRunTutorialReducer(prev, action);
      if (next.status === 'done') {
        // Persist before unmounting so a reload mid-close still counts
        // as seen, then render null (identity with the pre-KCB4 UI).
        markFirstRunTutorialSeen(getFirstRunTutorialStorage());
        return null;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!state) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dispatch({ type: 'close' });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state, dispatch]);

  if (!state) return null;

  const step = FIRST_RUN_TUTORIAL_STEPS[state.stepIndex];
  const isLast = isLastFirstRunTutorialStep(state);

  return (
    // LIVEQA-FIX P-3 (2026-12-06, isolated unit): the card used to sit
    // at bottom-3 (12px) and overlap the transport bar by 48px at both
    // breakpoints (measured on the live build, 390px and 1440px). The
    // transport's top edge is 60px above the viewport bottom at both
    // breakpoints (mobile: 8px deck padding + 52px bar; desktop: 12px
    // margin + 48px bar), so the card now anchors 68px up — the 60px
    // transport band plus an 8px gap — plus the safe-area inset the
    // deck's own bottom padding carries.
    <div className="pointer-events-none fixed bottom-[calc(68px+env(safe-area-inset-bottom,0px))] left-3 z-[60] w-[min(92vw,20rem)]">
      <div
        className="pointer-events-auto rounded border border-white/15 bg-black/85 px-3.5 py-3 text-[11px] leading-relaxed text-white/85 shadow-lg"
        role="dialog"
        aria-modal="false"
        aria-label={t('app.tutorial.dialogLabel')}
      >
        <div className="flex items-start gap-2">
          <p className="flex-1 text-[12px] font-semibold text-white">
            {t(step.title)}
            <span className="ml-2 font-normal text-white/50">
              {state.stepIndex + 1} / {FIRST_RUN_TUTORIAL_STEP_COUNT}
            </span>
          </p>
          <button
            type="button"
            aria-label={t('global.gpgpuScriptBake.close')}
            onClick={() => dispatch({ type: 'close' })}
            className="shrink-0 rounded p-1 text-white/50 transition hover:bg-white/10 hover:text-white/85"
          >
            <X size={12} />
          </button>
        </div>
        <p className="mt-1.5">{t(STEP_BODY_IDS[step.id])}</p>
        <div className="mt-2.5 flex items-center gap-1.5" aria-hidden="true">
          {FIRST_RUN_TUTORIAL_STEPS.map((entry, index) => (
            <span
              key={entry.id}
              className={`h-1 flex-1 rounded-full ${index <= state.stepIndex ? 'bg-white/80' : 'bg-white/20'}`}
            />
          ))}
        </div>
        <div className="mt-2.5 flex items-center justify-between">
          <button
            type="button"
            onClick={() => dispatch({ type: 'skip' })}
            className="rounded-full px-2 py-1 text-[10px] text-white/50 transition hover:bg-white/10 hover:text-white/80"
          >
            {t('app.tutorial.skip')}
          </button>
          <div className="flex gap-1.5">
            {state.stepIndex > 0 && (
              <button
                type="button"
                onClick={() => dispatch({ type: 'back' })}
                className="rounded-full border border-white/15 bg-white/5 px-2.5 py-1 text-[10px] text-white/70 transition hover:bg-white/10"
              >
                {t('app.tutorial.back')}
              </button>
            )}
            <button
              type="button"
              onClick={() => dispatch(isLast ? { type: 'finish' } : { type: 'next' })}
              className="rounded-full border border-white/25 bg-white/15 px-3 py-1 text-[10px] font-semibold text-white transition hover:bg-white/25"
            >
              {isLast ? t('app.tutorial.start') : t('app.tutorial.next')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

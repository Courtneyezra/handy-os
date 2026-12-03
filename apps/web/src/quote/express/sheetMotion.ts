/**
 * How Review and pay comes and goes: the sheet rises while the page behind it steps back, and both
 * go back the same way. express.css draws the movement; this keeps what it needs from the page.
 */
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';

/** Milliseconds the sheet stays on the page once closed: the length of its slide in express.css. */
export const SHEET_LEAVE_MS = 550;

export type SheetPhase = 'open' | 'leaving' | null;

/** Open, on its way out, or gone: a closed sheet stays drawn until it has slid away. */
export function useSheetPhase(open: boolean): SheetPhase {
  const [was, setWas] = useState(open);
  const [leaving, setLeaving] = useState(false);
  // Set while rendering, not in an effect: one commit without the sheet would remount it.
  if (was !== open) {
    setWas(open);
    setLeaving(!open);
  }
  useEffect(() => {
    if (!leaving) return;
    const gone = setTimeout(() => setLeaving(false), SHEET_LEAVE_MS);
    return () => clearTimeout(gone);
  }, [leaving]);
  return open ? 'open' : leaving ? 'leaving' : null;
}

/**
 * Holds the page still behind the sheet, and tells express.css which part of it is on screen: the
 * page is far taller than the phone, so it is that window that shrinks and takes rounded corners.
 */
export function useStepBack(page: RefObject<HTMLElement>, phase: SheetPhase) {
  const behind = phase !== null;
  useLayoutEffect(() => {
    const element = page.current;
    if (!behind || !element) return;
    const measure = () => {
      // The parent, because the page itself is measured scaled once it has stepped back.
      const top = -element.parentElement!.getBoundingClientRect().top;
      const bottom = Math.max(0, element.offsetHeight - top - window.innerHeight);
      element.style.setProperty('--ex-view-top', `${top}px`);
      element.style.setProperty('--ex-view-mid', `${top + window.innerHeight / 2}px`);
      element.style.setProperty('--ex-view-bottom', `${bottom}px`);
    };
    measure();
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = 'hidden';
    window.addEventListener('resize', measure);
    // iPhone Safari can still scroll the page then, as a field takes the keyboard.
    window.addEventListener('scroll', measure, { passive: true });
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure);
      root.style.overflow = overflow;
    };
  }, [behind, page]);
}

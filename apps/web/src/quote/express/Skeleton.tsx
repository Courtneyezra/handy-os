/**
 * The quote while it loads, drawn as what is about to arrive: Handy's price, ready to book, and
 * the handymen's prices on their way. It warms her to the page before it is there: one price she
 * can take now, more coming from the team. The figures are bones until the quote itself arrives.
 *
 * On the first open of a link it plays as a short staged reveal she has time to read: Handy's
 * row is pricing, then ticks "Ready to book now", then the handymen's row rises in, and the quote
 * shows once both the reveal and the quote are done (the router holds it for `minMs`, never past a
 * slower load). Anywhere else, a payment return or a link opened before, it shows its last stage at
 * once and leaves the moment the quote arrives. Under reduced motion nothing moves and the reveal
 * is shorter.
 *
 * The customer's name and request are part of the answer it is waiting for, and nothing of them is
 * kept in the browser, so the greeting is plain until the quote itself says more.
 */
import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { HANDY_PRICE_NAME } from '../picks/ChooseHandyman';
import { HeaderPlaceholder } from '../Sections';
import './express.css';

/** When each stage of the first-open reveal arrives, from the moment the link opens. */
export interface SkeletonReveal {
  /** Handy's row ticks "Ready to book now". */
  tickMs: number;
  /** The least time the skeleton shows before the quote. */
  minMs: number;
}

export const SKELETON_REVEAL: SkeletonReveal = { tickMs: 1_300, minMs: 2_500 };
/** Under reduced motion: the same stages, no movement, a shorter wait. */
export const SKELETON_REVEAL_STILL: SkeletonReveal = { tickMs: 500, minMs: 1_000 };

export function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

/** Whether Handy's row has ticked from pricing to ready. */
function useReady(reveal: SkeletonReveal | null): boolean {
  const [ready, setReady] = useState(!reveal);
  useEffect(() => {
    if (!reveal) return;
    const tick = setTimeout(() => setReady(true), reveal.tickMs);
    return () => clearTimeout(tick);
  }, [reveal]);
  return ready;
}

export function ExpressSkeleton({ reveal = null }: { reveal?: SkeletonReveal | null } = {}) {
  const ready = useReady(reveal);
  const staged = reveal !== null;
  return (
    <div className="cq-tw">
      <div className="ex ex-skeleton" aria-busy="true">
        <HeaderPlaceholder />
        <div className="ex-skeleton-head">
          <h1>Hello,</h1>
          <span className="ex-skeleton-pill" role="status">
            <span className="ex-skeleton-dot" aria-hidden="true" />
            Opening your quote
          </span>
        </div>
        <div className="ex-skeleton-card">
          <span
            className="ex-bone"
            aria-hidden="true"
            style={{ height: 44, width: '46%', margin: '0 auto' }}
          />
          <span
            className="ex-bone"
            aria-hidden="true"
            style={{ height: 10, width: '62%', margin: '0 auto 6px' }}
          />
          {/* Handy's price: pricing, then ready, the first thing she can book. */}
          <div className="ex-skel-ai" data-ready={ready} data-staged={staged}>
            <span className="ex-skel-face" aria-hidden="true">
              H
            </span>
            <span className="ex-skel-words" aria-live="polite">
              <b>{HANDY_PRICE_NAME}</b>
              {ready ? (
                <span className="ex-skel-ready">
                  <span className="ex-skel-tick" aria-hidden="true">
                    <Check size={10} strokeWidth={3.5} />
                  </span>
                  Ready to book now
                </span>
              ) : (
                <span className="ex-skel-pricing">Pricing your job</span>
              )}
            </span>
            <span className="ex-bone" aria-hidden="true" style={{ width: 46, height: 20, flexShrink: 0 }} />
          </div>
          <span className="ex-bone" aria-hidden="true" style={{ height: 56, borderRadius: 16 }} />
          <span className="ex-bone" aria-hidden="true" style={{ height: 56, borderRadius: 16 }} />
        </div>
      </div>
    </div>
  );
}

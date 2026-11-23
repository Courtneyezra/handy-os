/**
 * The quote while it loads, drawn as what is about to arrive: Handy AI's price, ready to book, and
 * the handymen's prices on their way. It warms her to the page before it is there: one price she
 * can take now, more coming from the team. The figures are bones until the quote itself arrives.
 *
 * On the first open of a link it plays as a short staged reveal she has time to read: Handy AI's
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
import robot from '../../assets/robot-handyman.svg';
import { HANDY_AI_NAME, HANDY_AI_TAGLINE } from '../picks/ChooseHandyman';
import { PricedMark } from '../picks/PricedMark';
import { StickyHeader } from '../Sections';
import './express.css';

/** When each stage of the first-open reveal arrives, from the moment the link opens. */
export interface SkeletonReveal {
  /** Handy AI's row ticks "Ready to book now". */
  tickMs: number;
  /** The handymen's row rises in. */
  lobbyMs: number;
  /** The least time the skeleton shows before the quote. */
  minMs: number;
}

export const SKELETON_REVEAL: SkeletonReveal = { tickMs: 1_300, lobbyMs: 2_500, minMs: 4_000 };
/** Under reduced motion: the same stages, no movement, a shorter wait. */
export const SKELETON_REVEAL_STILL: SkeletonReveal = { tickMs: 500, lobbyMs: 1_000, minMs: 1_500 };

export function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

/** 0: Handy AI pricing; 1: Handy AI ready; 2: the handymen's prices coming too. */
type Stage = 0 | 1 | 2;

function useStage(reveal: SkeletonReveal | null): Stage {
  const [stage, setStage] = useState<Stage>(reveal ? 0 : 2);
  useEffect(() => {
    if (!reveal) return;
    const tick = setTimeout(() => setStage((s) => (s < 1 ? 1 : s)), reveal.tickMs);
    const lobby = setTimeout(() => setStage(2), reveal.lobbyMs);
    return () => {
      clearTimeout(tick);
      clearTimeout(lobby);
    };
  }, [reveal]);
  return stage;
}

export function ExpressSkeleton({ reveal = null }: { reveal?: SkeletonReveal | null } = {}) {
  const stage = useStage(reveal);
  const staged = reveal !== null;
  return (
    <div className="cq-tw">
      <div className="ex ex-skeleton" aria-busy="true" data-stage={stage}>
        {/* The header the quote opens with: Handy AI, so nothing jumps when it arrives. */}
        <StickyHeader
          skin={{ name: HANDY_AI_NAME, photoUrl: robot, intro: null, trades: [] }}
          tagline={HANDY_AI_TAGLINE}
          priced
          outline
        />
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
          {/* Handy AI's price: pricing, then ready, the first thing she can book. */}
          <div className="ex-skel-ai" data-ready={stage >= 1} data-staged={staged}>
            <span className="ex-skel-face">
              <img src={robot} alt="" />
            </span>
            <span className="ex-skel-words" aria-live="polite">
              <b>
                {HANDY_AI_NAME}
                <PricedMark />
              </b>
              {stage >= 1 ? (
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
          {/* The team's prices: on their way, up to three. */}
          {stage >= 2 ? (
            <div className="ex-skel-lobby" data-staged={staged}>
              <span className="ex-skel-ring" aria-hidden="true" />
              <span className="ex-skel-words">
                <b>More prices coming</b>
                <span>Up to 3 from our handymen</span>
              </span>
              <span className="ex-skel-faces" aria-hidden="true">
                <span className="ex-bone" />
                <span className="ex-bone" />
                <span className="ex-bone" />
              </span>
            </div>
          ) : (
            <div className="ex-skel-lobby ex-skel-slot" aria-hidden="true" />
          )}
          <span className="ex-bone" aria-hidden="true" style={{ height: 56, borderRadius: 16 }} />
          <span className="ex-bone" aria-hidden="true" style={{ height: 56, borderRadius: 16 }} />
        </div>
      </div>
    </div>
  );
}

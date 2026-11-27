/**
 * The quote while it loads. It is only about her own price: she thinks she has contacted a
 * handyman, so the loading screen names no company's AI, no handyman and no comparison.
 *
 * On the first open of a link three steps tick through, each true by the time the link was sent:
 * her photos were looked at (no visit needed), the work was priced at local rates (fixed), and her
 * price is ready. Then the bones of the price card settle in the page's amber frame, where the real
 * price card lands, so nothing jumps when the quote arrives.
 *
 * The router holds the quote for the opening's `minMs`, never past a slower load. Anywhere else, a
 * payment return or a link opened before, there is no opening: the skeleton is plain bones and
 * leaves the moment the quote arrives. Under reduced motion nothing moves and the opening is shorter.
 *
 * The customer's name and request are part of the answer it is waiting for, and nothing of them is
 * kept in the browser, so the greeting is plain until the quote itself says more.
 */
import { Camera, Check, PoundSterling, Sparkles } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { StickyHeader } from '../Sections';
import './express.css';

/** When each step of the first-open opening arrives, from the moment the link opens. */
export interface SkeletonReveal {
  /** Her photos are looked at; pricing at local rates starts. */
  photosMs: number;
  /** Priced at local rates; getting her price ready starts. */
  ratesMs: number;
  /** Her price is ready, and the price card settles. */
  readyMs: number;
  /** The least time the skeleton shows before the quote. */
  minMs: number;
}

export const SKELETON_REVEAL: SkeletonReveal = {
  photosMs: 900,
  ratesMs: 1_800,
  readyMs: 2_700,
  minMs: 3_900,
};
/** Under reduced motion: the same steps, no movement, a shorter wait. */
export const SKELETON_REVEAL_STILL: SkeletonReveal = {
  photosMs: 300,
  ratesMs: 600,
  readyMs: 900,
  minMs: 1_500,
};

/** The header the loading screen opens with: Handy, with a plain initial, never a face. */
export const SKELETON_HEADER = {
  name: 'Your quote from Handy',
  tagline: 'Vetted local handymen',
  initial: 'H',
};

export function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

/** The three steps, each with what it says while it happens and once it is done. */
export const SKELETON_STEPS = [
  { on: 'Looking at your photos', done: 'Looked at your photos', note: 'no visit needed' },
  { on: 'Pricing at local rates', done: 'Priced at local rates', note: 'fixed, no surprises' },
  { on: 'Getting your price ready', done: 'Your price is ready', note: null },
] as const;

const ICONS = [
  <Camera key="photos" size={13} strokeWidth={2.4} />,
  <PoundSterling key="rates" size={13} strokeWidth={2.4} />,
  <Sparkles key="ready" size={13} strokeWidth={2.4} />,
];

/** 0: looking at her photos; 1: pricing at local rates; 2: getting it ready; 3: her price is ready. */
type Stage = 0 | 1 | 2 | 3;

function useStage(reveal: SkeletonReveal | null): Stage {
  const [stage, setStage] = useState<Stage>(reveal ? 0 : 3);
  useEffect(() => {
    if (!reveal) return;
    const at = (ms: number, next: Stage) => setTimeout(() => setStage((s) => (s < next ? next : s)), ms);
    const timers = [at(reveal.photosMs, 1), at(reveal.ratesMs, 2), at(reveal.readyMs, 3)];
    return () => timers.forEach(clearTimeout);
  }, [reveal]);
  return stage;
}

export function ExpressSkeleton({ reveal = null }: { reveal?: SkeletonReveal | null } = {}) {
  const stage = useStage(reveal);
  const staged = reveal !== null;
  return (
    <div className="cq-tw">
      <div className="ex ex-skeleton" aria-busy="true" data-stage={stage} data-staged={staged}>
        <StickyHeader
          skin={{ name: SKELETON_HEADER.name, photoUrl: null, intro: null, trades: [] }}
          tagline={SKELETON_HEADER.tagline}
          initial={SKELETON_HEADER.initial}
          outline
        />
        <div className="ex-skeleton-head">
          <h1>Hello,</h1>
          <span className="ex-skeleton-pill" role="status">
            <span className="ex-skeleton-dot" aria-hidden="true" />
            Opening your quote
          </span>
        </div>
        {staged && <Opening stage={stage} />}
        <div className="ex-skeleton-frame" aria-hidden="true" data-settled={stage === 3}>
          <div className="ex-skeleton-card">
            <span className="ex-bone" style={{ height: 12, width: '38%', margin: '0 auto' }} />
            <span className="ex-bone" style={{ height: 44, width: '46%', margin: '0 auto' }} />
            <span className="ex-bone" style={{ height: 10, width: '62%', margin: '0 auto 6px' }} />
            <span className="ex-bone" style={{ height: 64, borderRadius: 16 }} />
            <span className="ex-bone" style={{ height: 56, borderRadius: 16 }} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The opening: the three steps, ticking in order. */
function Opening({ stage }: { stage: Stage }) {
  return (
    <div className="ex-open">
      <ol className="ex-open-steps" aria-live="polite">
        {SKELETON_STEPS.map((step, i) => {
          const state = stage < i ? 'wait' : stage === i ? 'on' : 'done';
          return (
            <Step key={step.on} state={state} icon={ICONS[i]}>
              <b>{state === 'done' ? step.done : step.on}</b>
              {state === 'done' && step.note && <small>{step.note}</small>}
            </Step>
          );
        })}
      </ol>
    </div>
  );
}

function Step({
  state,
  icon,
  children,
}: {
  /** wait: still to come; on: happening; done: ticked. */
  state: 'wait' | 'on' | 'done';
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="ex-step" data-state={state}>
      <span className="ex-step-dot" aria-hidden="true">
        {state === 'done' ? <Check size={12} strokeWidth={3.5} /> : icon}
      </span>
      <span className="ex-step-words">{children}</span>
    </li>
  );
}

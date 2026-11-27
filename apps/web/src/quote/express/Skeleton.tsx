/**
 * The quote while it loads. On the first open of a link it plays the opening: three steps tick
 * through, reading her job, Handy AI pricing it, and the handymen looking at it. As Handy AI's step
 * ticks its robot lands, with its gold "priced" mark, and as the handymen's step resolves the ones
 * who have sent their own prices join it, face by face, as they sit on the quote page under Handy
 * AI's card. Where none has priced yet, two empty seats say they are pricing it.
 *
 * Every step says what has truly happened: the job was read and priced before the link was sent,
 * and the handymen's step waits for the offers themselves (`team`), never a timer, so it never
 * names a handyman who has not priced. No count, rating or name is shown before the API gives it.
 *
 * The router holds the quote for the opening's `minMs`, never past a slower load. Anywhere else, a
 * payment return or a link opened before, there is no opening: the skeleton is plain bones and
 * leaves the moment the quote arrives. Under reduced motion nothing moves and the opening is shorter.
 *
 * The customer's name and request are part of the answer it is waiting for, and nothing of them is
 * kept in the browser, so the greeting is plain until the quote itself says more.
 */
import { Check, Hammer, ScanSearch, Sparkles, UserRound, Users } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import robot from '../../assets/robot-handyman.svg';
import {
  HANDY_AI_NAME,
  HANDY_AI_TAGLINE,
  REVIEW_NOTE,
  REVIEW_TITLE,
  VETTED_WORDS,
} from '../picks/ChooseHandyman';
import { PricedMark } from '../picks/PricedMark';
import { StickyHeader } from '../Sections';
import './express.css';

/** When each step of the first-open opening arrives, from the moment the link opens. */
export interface SkeletonReveal {
  /** Reading her job ticks; Handy AI starts pricing. */
  readMs: number;
  /** Handy AI's step ticks and its robot lands; the handymen's step starts. */
  aiMs: number;
  /** The handymen's step resolves, as soon as the offers are known. */
  teamMs: number;
  /** The least time the skeleton shows before the quote. */
  minMs: number;
}

export const SKELETON_REVEAL: SkeletonReveal = { readMs: 900, aiMs: 1_800, teamMs: 2_700, minMs: 3_900 };
/** Under reduced motion: the same steps, no movement, a shorter wait. */
export const SKELETON_REVEAL_STILL: SkeletonReveal = { readMs: 300, aiMs: 600, teamMs: 900, minMs: 1_500 };

/** The most handymen's faces the opening shows: the quote page shows three prices at most. */
const FACES_SHOWN = 3;

export function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

/** A handyman who has sent his own price, as his face shows. */
export interface TeamMember {
  id: string;
  firstName: string;
  photoUrl: string | null;
}

/**
 * Who has priced the job, from the picks the API answered: Handy AI's own price (`instant`), or
 * only its guide, and the handymen's offers in the order the page shows them. Undefined while the
 * offers are still being read; null where the link has no picks (a price a handyman approved).
 */
export type SkeletonTeam = { instant: boolean; offers: readonly TeamMember[] } | null | undefined;

/** The handymen's step, resolved: who has priced it, or that they are pricing it. */
export function teamWords(offers: readonly { firstName: string }[]): string {
  if (offers.length === 0) return REVIEW_TITLE;
  if (offers.length === 1) return `${offers[0]!.firstName} sent his own price`;
  return `${offers.length} handymen sent their own prices`;
}

/** The line under the faces. */
export function teamNote(team: { instant: boolean; offers: readonly unknown[] }): string {
  if (team.offers.length > 0) return VETTED_WORDS;
  return team.instant ? 'Book Handy AI’s price now, or wait for a handyman’s own.' : REVIEW_NOTE;
}

/** 0: reading her job; 1: Handy AI pricing; 2: Handy AI priced, the handymen looking; 3: resolved. */
type Stage = 0 | 1 | 2 | 3;

function useStage(reveal: SkeletonReveal | null, known: boolean): Stage {
  const [stage, setStage] = useState<Stage>(reveal ? 0 : 3);
  const [due, setDue] = useState(false);
  useEffect(() => {
    if (!reveal) return;
    const at = (ms: number, next: Stage) => setTimeout(() => setStage((s) => (s < next ? next : s)), ms);
    const timers = [at(reveal.readMs, 1), at(reveal.aiMs, 2), setTimeout(() => setDue(true), reveal.teamMs)];
    return () => timers.forEach(clearTimeout);
  }, [reveal]);
  // The handymen's step resolves on its beat, but never before the offers are known.
  useEffect(() => {
    if (due && known) setStage(3);
  }, [due, known]);
  return stage;
}

export function ExpressSkeleton({
  reveal = null,
  team,
}: {
  reveal?: SkeletonReveal | null;
  team?: SkeletonTeam;
} = {}) {
  const stage = useStage(reveal, team !== undefined);
  const staged = reveal !== null;
  return (
    <div className="cq-tw">
      <div className="ex ex-skeleton" aria-busy="true" data-stage={stage} data-staged={staged}>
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
        {staged && <Opening stage={stage} team={team} />}
        <div className="ex-skeleton-card" aria-hidden="true">
          <span className="ex-bone" style={{ height: 12, width: '38%', margin: '0 auto' }} />
          <span className="ex-bone" style={{ height: 44, width: '46%', margin: '0 auto' }} />
          <span className="ex-bone" style={{ height: 10, width: '62%', margin: '0 auto 6px' }} />
          <span className="ex-bone" style={{ height: 64, borderRadius: 16 }} />
          <span className="ex-bone" style={{ height: 56, borderRadius: 16 }} />
        </div>
      </div>
    </div>
  );
}

/** The opening: the three steps, then who priced the job. */
function Opening({ stage, team }: { stage: Stage; team: SkeletonTeam }) {
  const known = team ?? null;
  const offers = known?.offers.slice(0, FACES_SHOWN) ?? [];
  const aiDone = !known || known.instant ? 'Handy AI priced the work' : 'Handy AI set a guide price';
  return (
    <div className="ex-open">
      <ol className="ex-steps" aria-live="polite">
        <Step state={stage === 0 ? 'on' : 'done'} icon={<ScanSearch size={13} strokeWidth={2.4} />}>
          {stage === 0 ? 'Reading your job' : 'Read your job'}
        </Step>
        <Step
          state={stage < 1 ? 'wait' : stage === 1 ? 'on' : 'done'}
          icon={<Sparkles size={13} strokeWidth={2.4} />}
        >
          {stage <= 1 ? 'Handy AI pricing the work' : aiDone}
        </Step>
        {team !== null && (
          <Step
            state={stage < 2 ? 'wait' : stage === 2 ? 'on' : offers.length ? 'done' : 'live'}
            icon={<Users size={13} strokeWidth={2.4} />}
          >
            {stage === 3 && known ? teamWords(offers) : 'Handymen looking at your job'}
          </Step>
        )}
      </ol>
      <div className="ex-team" aria-hidden="true">
        {stage >= 2 && (
          <span className="ex-member ex-member-ai">
            <span className="ex-member-face">
              <img src={robot} alt="" />
            </span>
            <b>{HANDY_AI_NAME}</b>
            <PricedMark />
          </span>
        )}
        {stage === 3 &&
          known &&
          (offers.length
            ? offers.map((offer, i) => (
                <span key={offer.id} className="ex-member" style={{ animationDelay: `${i * 130}ms` }}>
                  <span className="ex-member-face ex-member-his">
                    {offer.photoUrl ? <img src={offer.photoUrl} alt="" /> : offer.firstName.charAt(0)}
                  </span>
                  <b>{offer.firstName}</b>
                  <small>own price</small>
                </span>
              ))
            : [0, 1].map((i) => (
                <span key={i} className="ex-member" style={{ animationDelay: `${i * 130}ms` }}>
                  <span className="ex-member-face ex-member-seat">
                    <UserRound size={18} strokeWidth={2} />
                  </span>
                  <small>pricing</small>
                </span>
              )))}
      </div>
      {stage === 3 && known && <p className="ex-team-note">{teamNote(known)}</p>}
    </div>
  );
}

function Step({
  state,
  icon,
  children,
}: {
  /** wait: still to come; on: happening; done: ticked; live: under way, and staying so. */
  state: 'wait' | 'on' | 'done' | 'live';
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="ex-step" data-state={state}>
      <span className="ex-step-dot" aria-hidden="true">
        {state === 'done' ? (
          <Check size={12} strokeWidth={3.5} />
        ) : state === 'live' ? (
          <Hammer size={12} strokeWidth={2.4} />
        ) : (
          icon
        )}
      </span>
      {children}
    </li>
  );
}

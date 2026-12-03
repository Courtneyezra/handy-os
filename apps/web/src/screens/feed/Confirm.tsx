/**
 * The job card's last slide (the founder, 24 Nov 2026).
 *
 *   Check and claim   on a paid job: the job as Handy hands it over with his name on it, his pay and
 *                     the customer's booked day (never the price she paid), claimed by sliding. It
 *                     needs no times.
 *   Your times        on a job nobody has booked yet: each part and the time he set, Handy's own time
 *                     beside it once his is set for good, and the materials. Nothing to send: no
 *                     handyman prices a job.
 */
import type { FeedPicksView, FeedPostView } from '@handy-os/contracts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRoute } from '../../api/hooks';
import handyMark from '../../assets/handy-mark.png';
import { MaterialsBlock, SLOT_WORDS, dayOf, pounds } from '../FeedPicks';
import { timeWords } from '../QuoteTape';
import { hoursWords, partName, soldMinutes } from './shared';

/** A paid job in his words: his pay and the customer's booked day. Never the price she paid. */
export function ClaimWords({ picks }: { picks: FeedPicksView }) {
  return (
    <p className="fj-pay">
      {picks.urgent && <span className="hp-paid">Urgent</span>}
      {picks.priority && <span className="hp-paid">Priority</span>}
      <b>{pounds(picks.handyPayPence)}</b> for you
      {picks.day && (
        <span className="fj-payday">
          {dayOf(picks.day)}
          {picks.slot ? `, ${SLOT_WORDS[picks.slot]}` : ''}
        </span>
      )}
    </p>
  );
}

/** The claim, by the existing route: one tap, and the refusal in a word when somebody was first. */
export function ClaimFoot({
  busy,
  refused,
  onClaim,
}: {
  busy: boolean;
  refused: string | null;
  onClaim: () => void;
}) {
  return (
    <div className="fj-foot">
      <SlideTo words="Slide to claim" busy={busy} onDone={onClaim} />
      {refused && (
        <p className="hp-err" role="alert">
          {refused === 'taken'
            ? 'Somebody was first.'
            : refused === 'awaiting_address'
              ? 'Waiting for the customer’s address.'
              : 'That did not go through.'}
        </p>
      )}
    </div>
  );
}

/**
 * Slide to claim: a thumb dragged to the end of its track, in place of a button a thumb can brush by
 * accident. Enter or Space does the same for a keyboard. It springs back if he lets go short.
 */
function SlideTo({ words, busy, onDone }: { words: string; busy: boolean; onDone: () => void }) {
  const track = useRef<HTMLDivElement>(null);
  const [x, setX] = useState(0);
  const at = useRef(0);
  const drag = useRef<{ id: number; from: number; max: number } | null>(null);
  const move = (to: number) => {
    at.current = to;
    setX(to);
  };
  // Refused, or done: the thumb goes home.
  useEffect(() => {
    if (!busy) move(0);
  }, [busy]);
  const end = () => {
    const held = drag.current;
    drag.current = null;
    if (!held) return;
    if (at.current >= held.max * 0.9) {
      move(held.max);
      onDone();
    } else move(0);
  };
  return (
    <div className="fj-slideto" ref={track} data-busy={busy || undefined}>
      <span className="fj-slideto-words" style={{ opacity: Math.max(0, 1 - x / 110) }} aria-hidden="true">
        {words}
      </span>
      <button
        type="button"
        className="fj-slideto-thumb"
        aria-label={words}
        disabled={busy}
        style={{ transform: `translateX(${x}px)` }}
        onPointerDown={(event) => {
          if (busy) return;
          event.stopPropagation();
          const width = track.current?.clientWidth ?? 0;
          drag.current = {
            id: event.pointerId,
            from: event.clientX - at.current,
            max: Math.max(0, width - 60),
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const held = drag.current;
          if (!held || held.id !== event.pointerId) return;
          event.stopPropagation();
          move(Math.max(0, Math.min(held.max, event.clientX - held.from)));
        }}
        onPointerUp={(event) => {
          event.stopPropagation();
          end();
        }}
        onPointerCancel={end}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          onDone();
        }}
      >
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.6"
          aria-hidden="true"
        >
          <path d="M5 12h14M13 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  );
}

/** A time the way he would say it: 150 is "2½ hours", 45 is "45 minutes". */
function spokenTime(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const whole = Math.floor(minutes / 60);
  const part = { 0: '', 15: '¼', 30: '½', 45: '¾' }[minutes % 60];
  if (part === undefined) return hoursWords(minutes);
  return `${whole}${part} ${whole === 1 && part === '' ? 'hour' : 'hours'}`;
}

/** The materials, folded under their total at cost. */
function MaterialsFold({ costPence, children }: { costPence: number; children: ReactNode }) {
  return (
    <details className="fj-quote-mat">
      <summary>
        <svg
          className="fj-quote-mat-icon"
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M21 8l-9-5-9 5v8l9 5 9-5V8z" />
          <path d="M3 8l9 5 9-5M12 13v8" />
        </svg>
        <span>Materials</span>
        <b>{pounds(costPence)}</b>
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.6"
          aria-hidden="true"
        >
          <path d="M9 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      {children}
    </details>
  );
}

/**
 * The last slide of a job nobody has booked yet: the times he set, for the guessing, and Handy's beside
 * them once his are set for good. A part still without a time takes him back to it in one tap.
 */
export function TimesSlide({
  post,
  picks,
  times,
  onTime,
}: {
  post: FeedPostView;
  picks: FeedPicksView;
  times: readonly (number | null)[];
  /** Take him to a part's slide, by its place in the post, to set its time. */
  onTime: (index: number) => void;
}) {
  const me = useRoute('me');
  const first = me.data?.displayName.trim().split(/\s+/)[0] ?? null;
  const missing = post.parts.filter((_, index) => times[index] == null);
  const total = soldMinutes(post.parts, times);
  const { materials } = picks;
  return (
    <div className="fj-body">
      <div className="fj-quote">
        <p className="fj-quote-brand">
          <img src={handyMark} alt="" />
          <b>{first ? `${first}'s times` : 'Your times'}</b>
        </p>
        <p className="fj-quote-job">{post.title}</p>
        <ol className="fj-quote-lines">
          {post.parts.map((part, index) => (
            <li key={part.part}>
              <span>
                {partName(part)}
                {part.estimateMinutes != null && (
                  <small>Handy said {timeWords(part.estimateMinutes).toLowerCase()}</small>
                )}
              </span>
              <b>{times[index] != null ? hoursWords(times[index]) : 'No time'}</b>
            </li>
          ))}
        </ol>
        {materials.lines.length > 0 && (
          <MaterialsFold costPence={materials.costPence}>
            <MaterialsBlock materials={materials} paid={false} />
          </MaterialsFold>
        )}
        <div className="fj-quote-sum" aria-live="polite">
          <i className="fj-quote-sum-who" aria-hidden="true">
            {(first ?? 'H').slice(0, 1).toUpperCase()}
          </i>
          {total === 0 ? (
            <p className="fj-quote-sum-none">No time yet</p>
          ) : (
            <>
              <p className="fj-quote-sum-cap">Your time for the job</p>
              <p className="fj-quote-sum-time">
                <b>{spokenTime(total)}</b>
              </p>
            </>
          )}
        </div>
      </div>
      {missing.length > 0 ? (
        // One tap takes him to the first part with no time (the founder, 24 Nov 2026), not a line telling him to swipe.
        <button
          type="button"
          className="fj-fix fj-fix-go"
          onClick={() => onTime(post.parts.indexOf(missing[0]!))}
        >
          <span aria-hidden="true">←</span>
          <b>
            {missing.length === 1
              ? `${partName(missing[0]!)} still needs a time`
              : `${missing.length} parts still need a time`}
          </b>
          <small>{missing.length === post.parts.length ? 'Go to the start' : 'Go and set it'}</small>
        </button>
      ) : (
        <p className="fj-fix" role="note">
          Not booked yet.
        </p>
      )}
    </div>
  );
}

/**
 * The last slide of a paid job (the founder, 24 Nov 2026): the job as Handy hands it over, his pay and
 * the day she booked, and a slide to claim. No button on page one: he swipes across to get here.
 */
export function ClaimSlide({
  post,
  picks,
  times,
  busy,
  refused,
  onClaim,
}: {
  post: FeedPostView;
  picks: FeedPicksView;
  times: readonly (number | null)[];
  busy: boolean;
  refused: string | null;
  onClaim: () => void;
}) {
  const me = useRoute('me');
  const first = me.data?.displayName.trim().split(/\s+/)[0] ?? null;
  const { materials } = picks;
  return (
    <>
      <div className="fj-body">
        <div className="fj-quote" role="group" aria-label="Your job">
          <p className="fj-quote-brand">
            <img src={handyMark} alt="" />
            <b>{first ? `${first}'s job` : 'Your job'}</b>
            <span>
              {['Paid', picks.priority && 'Priority', picks.urgent && 'urgent'].filter(Boolean).join(' · ')}
            </span>
          </p>
          <p className="fj-quote-job">{post.title}</p>
          <ol className="fj-quote-lines">
            {post.parts.map((part, index) => (
              <li key={part.part}>
                <span>{partName(part)}</span>
                {times[index] != null && <b>{hoursWords(times[index])}</b>}
              </li>
            ))}
          </ol>
          {materials.lines.length > 0 && (
            <MaterialsFold costPence={materials.costPence}>
              <MaterialsBlock materials={materials} paid />
            </MaterialsFold>
          )}
          <div className="fj-quote-sum">
            <i className="fj-quote-sum-who" aria-hidden="true">
              {(first ?? 'H').slice(0, 1).toUpperCase()}
            </i>
            <p className="fj-quote-sum-cap">You earn</p>
            <p className="fj-quote-sum-pay">{pounds(picks.handyPayPence)}</p>
            {picks.day && (
              <p className="fj-quote-sum-time">
                <b>
                  {dayOf(picks.day)}
                  {picks.slot ? `, ${SLOT_WORDS[picks.slot]}` : ''}
                </b>
              </p>
            )}
          </div>
        </div>
      </div>
      <ClaimFoot busy={busy} refused={refused} onClaim={onClaim} />
    </>
  );
}

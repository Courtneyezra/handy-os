/**
 * What the job card says about the job as his: his pay and the customer's booked day on page one, and
 * on the last slide (the founder, 24 Nov 2026) the job as Handy hands it over, with a slide to claim
 * one up for grabs, the days to pick from for one with no day yet, or the way to hand back one just
 * booked to him. Never the price she paid.
 */
import type { FeedPicksView, FeedPostView } from '@handy-os/contracts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRoute } from '../../api/hooks';
import handyMark from '../../assets/handy-mark.png';
import { HandBackNote, MaterialsBlock, SLOT_WORDS, dayOf, pounds, useHandBack } from '../FeedPicks';
import {
  CARD_LABELS,
  chipDay,
  nearWords,
  partName,
  weekdayName,
  type FeedCardKind,
  type FlexibleDay,
} from './shared';

/** A paid job in his words: his pay and the customer's booked day. Never the price she paid. */
export function PayWords({ picks }: { picks: FeedPicksView }) {
  const flexible = picks.action === 'pick' ? picks.flexible : null;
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
      {/* The days come best first, so the first says whether any is near his other work. */}
      {flexible && (
        <span className="fj-payday">
          {(flexible.days[0] && nearWords(flexible.days[0])) ?? `Any day to ${dayOf(flexible.through)}`}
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

/** The days he may take a job with none yet: the one chosen, and the button that takes the job on it. */
export function PickFoot({
  days,
  chosen,
  busy,
  refused,
  onChoose,
  onTake,
}: {
  days: readonly FlexibleDay[];
  chosen: FlexibleDay;
  busy: boolean;
  refused: string | null;
  onChoose: (day: string) => void;
  onTake: () => void;
}) {
  const near = nearWords(chosen);
  return (
    <div className="fj-foot">
      {near && <p className="hp-note">{near}</p>}
      <div className="fj-days" role="radiogroup" aria-label="Days you can take it">
        {[...days]
          .sort((a, b) => a.day.localeCompare(b.day))
          .map((day) => (
            <button
              key={day.day}
              type="button"
              role="radio"
              aria-checked={day.day === chosen.day}
              data-near={day.near || undefined}
              onClick={() => onChoose(day.day)}
            >
              {chipDay(day.day)}
            </button>
          ))}
      </div>
      {chosen.closed && <p className="hp-note">You have this day closed. Taking it opens it.</p>}
      <button type="button" className="fj-take" disabled={busy} onClick={onTake}>
        Take it for {weekdayName(chosen.day)}
      </button>
      {refused && (
        <p className="hp-err" role="alert">
          {refused === 'taken'
            ? 'Somebody was first.'
            : refused === 'day_unavailable'
              ? 'That day has gone. Pick another.'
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

/** A job just booked to him: until when it goes back free, and the button that asks first. */
export function HandBackFoot({
  claim,
  onHandBack,
}: {
  claim: NonNullable<FeedPicksView['yourClaim']>;
  onHandBack: () => void;
}) {
  const handBack = useHandBack(claim.handBackUntil);
  return (
    <div className="fj-foot">
      {handBack.open && <HandBackNote until={claim.handBackUntil!} />}
      <button type="button" className="fj-handback" onClick={onHandBack}>
        {handBack.open ? 'Hand it back' : 'Drop this job'}
      </button>
    </div>
  );
}

/** The last slide of the card: the job as Handy hands it over, its parts, materials, pay and day. */
export function JobSlide({
  post,
  picks,
  kind,
  chosen = null,
}: {
  post: FeedPostView;
  picks: FeedPicksView;
  kind: FeedCardKind;
  /** The day chosen on a job with none yet. */
  chosen?: FlexibleDay | null;
}) {
  const me = useRoute('me');
  const first = me.data?.displayName.trim().split(/\s+/)[0] ?? null;
  const { materials } = picks;
  const day = chosen?.day ?? picks.day;
  const slot = chosen?.slot ?? picks.slot;
  return (
    <div className="fj-body">
      <div className="fj-quote" role="group" aria-label="Your job">
        <p className="fj-quote-brand">
          <img src={handyMark} alt="" />
          <b>{first ? `${first}'s job` : 'Your job'}</b>
          <span>
            {[CARD_LABELS[kind], picks.priority && 'Priority', picks.urgent && 'urgent']
              .filter(Boolean)
              .join(' · ')}
          </span>
        </p>
        <p className="fj-quote-job">{post.title}</p>
        <ol className="fj-quote-lines">
          {post.parts.map((part) => (
            <li key={part.part}>
              <span>{partName(part)}</span>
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
          {day && (
            <p className="fj-quote-sum-time">
              <b>
                {dayOf(day)}
                {slot ? `, ${SLOT_WORDS[slot]}` : ''}
              </b>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

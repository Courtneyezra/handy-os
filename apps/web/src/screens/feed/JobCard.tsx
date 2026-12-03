/**
 * A job he can price or claim, as one card of fixed height (the founder's design of 24 Nov 2026).
 *
 * The photo or video fills the card and everything else floats over it. A sheet rests low, and a tap
 * on the picture clears it away and brings it back. He moves sideways, by swipe, between page one
 * (the job, what it could pay him and its pictures; no tape, and it does not pull up), one slide for
 * each part, and a last slide: his quote on a job open for offers, the claim on a paid one. The
 * picture runs across with the next one beside it; the sheet stays put and its words change in place,
 * and one bar pinned to the card fills as he goes. On a part's slide the tape is the only time
 * control: letting go sets his time and, after a short pause with a tick, the next slide comes;
 * touching the tape again in that pause stops the move, and a plain tap sets nothing. A part's slide
 * pulls up for the rest of what is known about it. Nothing depends on going back: a running total
 * rides at the top of the sheet until the last slide.
 *
 * His time for a part is his time on the Feed, as it always was: once the card moves on from a part
 * it is set through `feedGuess` and is his for good. Handy's own time for a part stays hidden until
 * his is set, and he is shown his pay, never the customer's price.
 */
import {
  FEED_GUESS_MAX_MINUTES,
  FEED_GUESS_MIN_MINUTES,
  type FeedOfferRequest,
  type FeedPassReason,
  type FeedPicksView,
  type FeedPostView,
} from '@handy-os/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ApiFailure } from '../../api/client';
import { useApiClient } from '../../api/hooks';
import { tick } from '../../ui/tick';
import { QuoteTape, timeWords } from '../QuoteTape';
import { CardMedia, mediaFor } from './CardMedia';
import { ClaimSlide, ClaimWords, QuoteSlide, useOfferDraft } from './Confirm';
import {
  buzz,
  hasLearned,
  hoursWords,
  markLearned,
  partName,
  reducedMotion,
  soldMinutes,
  usePostUpdate,
  type Gesture,
} from './shared';
import './job-card.css';

const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' });
const SLOT_OF_DAY = { am: ' morning', pm: ' afternoon', full_day: '' } as const;

/**
 * Page one's pull on a job open for offers (the founder, 24 Nov 2026): what it could pay him, across
 * the prices he may offer, that it fits a free slot in his week, and who else is in. His own pay
 * only, and a range: the figure is his once he has timed the parts.
 */
function Hook({ picks }: { picks: FeedPicksView }) {
  const pays = picks.band.payByPound;
  const low = pays?.length ? Math.round(pays[0]! / 100) : null;
  const high = pays?.length ? Math.round(pays[pays.length - 1]! / 100) : null;
  const fits = picks.urgent
    ? 'Urgent'
    : picks.soonest
      ? `Fills your ${weekday.format(new Date(`${picks.soonest.day}T12:00:00Z`))}${SLOT_OF_DAY[picks.soonest.slot]}`
      : null;
  const others =
    picks.offersStanding === 0
      ? null
      : `${picks.offersStanding} ${picks.offersStanding === 1 ? 'quote' : 'quotes'} in`;
  if (low == null || high == null)
    return <p className="fj-hook">{[fits, others].filter(Boolean).join(' · ')}</p>;
  return (
    <p className="fj-hook">
      <b>{low === high ? `Around £${low}` : `Around £${low} to £${high}`}</b>
      <span>{[fits, others].filter(Boolean).join(' · ')}</span>
    </p>
  );
}

/**
 * The picture of a slide beside the one he is on: what comes into view as the picture moves under his
 * finger, and the edge page one shows as it leans.
 */
function Ghost({
  side,
  at,
  post,
  last,
}: {
  side: 'prev' | 'next';
  at: number;
  post: FeedPostView;
  last: number;
}) {
  const part = at >= 1 && at < last ? post.parts[at - 1] : undefined;
  const shot = mediaFor(post.media, part ? part.part : null)[0];
  return (
    <div className={`fj-next ${side}`} aria-hidden="true">
      {shot?.media === 'photo' && shot.url && <img src={shot.url} alt="" draggable={false} />}
    </div>
  );
}

/**
 * Page one's strip: every picture of the job in a row, each with its few words. A picture of one part
 * takes him to that part's slide; a picture of the whole job goes up on the card.
 */
function Strip({
  media,
  parts,
  current,
  onPart,
  onShow,
  swiped,
}: {
  media: FeedPostView['media'];
  parts: FeedPostView['parts'];
  current: string | null;
  onPart: (index: number) => void;
  onShow: (documentId: string) => void;
  /** The press that ended on a card was a swipe of the card, not a tap on it. */
  swiped: () => boolean;
}) {
  const shown = media.filter((item) => item.url);
  // A row that fits has nothing to scroll: a sideways drag on it is the card's swipe to the next
  // slide, as anywhere else on the sheet. Only a row that runs off the edge takes the drag itself.
  const row = useRef<HTMLUListElement>(null);
  const [fits, setFits] = useState(true);
  const count = shown.length;
  useEffect(() => {
    const node = row.current;
    if (node) setFits(node.scrollWidth <= node.clientWidth + 1);
  }, [count]);
  // No pictures: the space stays clear (the founder, 24 Nov 2026). It is where the tape opens on the next slide.
  if (!shown.length) return null;
  return (
    <ul className="fj-strip" aria-label="Pictures of the job" ref={row} data-fits={fits || undefined}>
      {shown.map((item, i) => {
        const index = item.part == null ? -1 : parts.findIndex((line) => line.part === item.part);
        const words = item.caption ?? (index >= 0 ? partName(parts[index]!) : null);
        return (
          <li key={item.documentId}>
            <button
              type="button"
              aria-label={`${item.media === 'video' ? 'Video' : 'Photo'} ${i + 1} of ${shown.length}${words ? `: ${words}` : ''}`}
              aria-current={item.documentId === current ? 'true' : undefined}
              onClick={() => !swiped() && (index >= 0 ? onPart(index) : onShow(item.documentId))}
            >
              {item.media === 'photo' ? (
                <img src={item.url!} alt="" loading="lazy" decoding="async" draggable={false} />
              ) : (
                <>
                  <video src={item.url!} preload="metadata" muted playsInline tabIndex={-1} aria-hidden />
                  <i aria-hidden="true">Video</i>
                </>
              )}
              {words && <span>{words}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** How long the tick shows before the next slide comes: about two thirds of a second. */
export const ADVANCE_MS = 660;
/** How far sideways a drag must go to be a swipe, and how far up or down to move the sheet. */
const SWIPE_PX = 44;
const PULL_PX = 24;
/** A drag is sideways or up-and-down once it has gone this far. */
const SLOP_PX = 10;
/**
 * Pixels between two quarter-hour marks on a part's tape: a full day is then 176 pixels from
 * nothing, one drag of the thumb at phone width, and its mark is on screen before he touches the
 * tape. The tape always opens at nothing, never near Handy's own time, so where it starts says
 * nothing about the job.
 */
export const PART_QUARTER_PX = 8;

/** What he can do with this job from the Feed: put himself forward, claim it, or neither. */
export function jobToAct(post: FeedPostView): 'offer' | 'claim' | null {
  const picks = post.picks;
  if (post.kind === 'tip' || post.parts.length === 0 || !picks || picks.why === 'not_eligible') return null;
  // He said "Not for me": it is off his Feed.
  if (post.passed) return null;
  if (picks.action === 'offer') return 'offer';
  if (picks.action === 'claim' && picks.day) return 'claim';
  return null;
}

type Sheet = 'rest' | 'up' | 'clear';

/** Why he passed, in his words on the card: one tap each, and none is needed. */
const PASS_REASONS: ReadonlyArray<[FeedPassReason, string]> = [
  ['too_far', 'Too far'],
  ['too_small', 'Too small'],
  ['not_my_trade', 'Not my kind of job'],
  ['no_time', 'No time that week'],
];
/** After "Not for me", how long the card waits for a reason or Undo before the Feed moves on. */
const PASS_WAIT_MS = 6000;
type Draft = { part: number; minutes: number };

const Tick = () => (
  <svg
    className="fj-tick"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="3.4"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

export function JobCard({
  post,
  onHold,
}: {
  post: FeedPostView;
  /** Keep this card on screen (true) while it sends and says so, then let the post be what it now is. */
  onHold: (held: boolean) => void;
}) {
  const client = useApiClient();
  const queries = useQueryClient();
  const update = usePostUpdate();
  const picks = post.picks!;
  // What the card was opened for: it stays that while it sends, when the post itself has moved on.
  const [action] = useState(() => jobToAct(post) ?? 'offer');
  const parts = post.parts;
  /** His price and day have a slide of their own on a job open for offers; a paid job has none. */
  const last = parts.length + 1;

  const root = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  /** The card and the slides either side of it: what moves under his finger. */
  const lean = useRef<HTMLDivElement>(null);
  const [slide, setSlide] = useState(0);
  const slideAt = useRef(0);
  const [from, setFrom] = useState<'left' | 'right' | null>(null);
  const [sheet, setSheet] = useState<Sheet>('rest');
  const sheetEl = useRef<HTMLElement>(null);
  /** The gestures he has already done once: their hints no longer play. */
  const [knows, setKnows] = useState(() => ({ swipe: hasLearned('swipe'), raise: hasLearned('raise') }));
  const learn = (gesture: Gesture) => {
    if (knows[gesture]) return;
    markLearned(gesture);
    setKnows((was) => ({ ...was, [gesture]: true }));
  };
  /** The picture he chose from page one's strip. */
  const [pick, setPick] = useState<string | null>(null);
  /** Times the card has moved on from, until the API's answer has them. */
  const [local, setLocal] = useState<Record<number, number>>({});
  /** The time he has just let go on: his, and still his to change until the card moves on. */
  const [draft, setDraft] = useState<Draft | null>(null);
  const draftAt = useRef<Draft | null>(null);
  /** The pause after he lets go, before the next slide comes. */
  const [pausing, setPausing] = useState(false);
  const pause = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [live, setLive] = useState(0);
  const [phase, setPhase] = useState<'idle' | 'sending' | 'sent'>('idle');
  const offer = useOfferDraft(picks);
  /** The job as it stood when he sent: the last slide keeps saying what he sent while the word shows. */
  const [sentFrom, setSentFrom] = useState<FeedPicksView | null>(null);
  /** "Not for me": asked (the reasons and Undo show), then gone (the Feed moves on). */
  const [passing, setPassing] = useState<'idle' | 'asked' | 'gone'>('idle');
  const pass = useMutation({
    mutationFn: (body: { passed: boolean; reason: FeedPassReason | null }) =>
      client.post('feedPass', { postId: post.id }, body),
    onSuccess: update,
    // The Feed and the tab's count read again, whatever came of it.
    onSettled: () => void queries.invalidateQueries({ queryKey: ['feed'] }),
  });
  const passOn = () => {
    onHold(true);
    setPassing('asked');
    pass.mutate({ passed: true, reason: null });
  };
  const undoPass = () => {
    setPassing('idle');
    // Held until the job is his again, or it would drop off the Feed for a moment and the Feed jump.
    pass.mutate({ passed: false, reason: null }, { onSettled: () => onHold(false) });
  };
  const passBecause = (reason: FeedPassReason) => {
    pass.mutate({ passed: true, reason });
    setPassing('gone');
  };

  const guess = useMutation({
    mutationFn: (body: Draft) => client.post('feedGuess', { postId: post.id }, body),
    onSuccess: update,
    // Refused: this Feed is out of step with the server. Forget the time and read it again.
    onError: (_error, body) => {
      setLocal((was) => {
        const next = { ...was };
        delete next[body.part];
        return next;
      });
      void queries.invalidateQueries({ queryKey: ['feed'] });
    },
  });
  const send = useMutation({
    mutationFn: (body: FeedOfferRequest | null) =>
      body
        ? client.post('feedPutForward', { postId: post.id }, body)
        : client.post('feedClaim', { postId: post.id }, {}),
    onSuccess: (answer) => {
      update(answer);
      setPhase('sent');
    },
    onError: () => {
      setPhase('idle');
      onHold(false);
    },
    // Done, or somebody was first and the job moved on: read what is true now.
    onSettled: () => {
      void queries.invalidateQueries({ queryKey: ['feed'] });
      void queries.invalidateQueries({ queryKey: ['feedMine'] });
    },
  });
  const refused = send.error instanceof ApiFailure ? send.error.code : null;
  const sendNow = (body: FeedOfferRequest | null) => {
    setSentFrom(picks);
    setPhase('sending');
    onHold(true);
    send.mutate(body);
  };

  const holdDraft = (next: Draft | null) => {
    draftAt.current = next;
    setDraft(next);
  };
  const stopPause = () => {
    if (pause.current) clearTimeout(pause.current);
    pause.current = null;
    setPausing(false);
  };
  /** The time he let go on becomes his time for good: the card is moving on from it. */
  const keep = () => {
    stopPause();
    const held = draftAt.current;
    if (!held) return;
    holdDraft(null);
    setLocal((was) => ({ ...was, [held.part]: held.minutes }));
    guess.mutate(held);
  };
  const go = (to: number) => {
    const next = Math.max(0, Math.min(last, to));
    if (next === slideAt.current) return;
    learn('swipe');
    keep();
    setFrom(next > slideAt.current ? 'right' : 'left');
    slideAt.current = next;
    setSlide(next);
    // Raised on one part, it stays raised on the next: a man reading the detail wants it for each.
    setSheet((was) => (was === 'up' && next >= 1 && next <= parts.length ? 'up' : 'rest'));
    setLive(0);
  };
  // He leaves the Feed in the pause: the time he let go on is still his.
  useEffect(
    () => () => {
      if (pause.current) clearTimeout(pause.current);
      if (draftAt.current) guess.mutate(draftAt.current);
    },
    // Only on the way out.
    [],
  );

  // Sent: the word stays a moment, the Feed moves down to the next job, and this post becomes what it now is.
  useEffect(() => {
    if (phase !== 'sent') return undefined;
    const still = reducedMotion();
    const move = setTimeout(
      () => {
        const next = root.current?.nextElementSibling;
        if (next instanceof HTMLElement && next.matches('[data-post]'))
          next.scrollIntoView?.({ block: 'start', behavior: still ? 'auto' : 'smooth' });
      },
      still ? 500 : 1100,
    );
    const done = setTimeout(
      () => {
        onHold(false);
        // Should the post still be one to act on, the card is his again, not stuck on the word.
        setPhase('idle');
      },
      still ? 800 : 1800,
    );
    return () => {
      clearTimeout(move);
      clearTimeout(done);
    };
  }, [phase, onHold]);

  // Passed: with a reason, or once he has had a moment for one, the Feed moves down to the next job and
  // this card goes.
  useEffect(() => {
    if (passing === 'idle') return undefined;
    if (passing === 'asked') {
      const wait = setTimeout(() => setPassing('gone'), PASS_WAIT_MS);
      return () => clearTimeout(wait);
    }
    const still = reducedMotion();
    const next = root.current?.nextElementSibling;
    if (next instanceof HTMLElement && next.matches('[data-post]'))
      next.scrollIntoView?.({ block: 'start', behavior: still ? 'auto' : 'smooth' });
    const done = setTimeout(() => onHold(false), still ? 300 : 700);
    return () => clearTimeout(done);
  }, [passing, onHold]);

  // The newest of his times for a part: the one he has just let go on, then the one the card moved on
  // from, then the server's.
  const timeOf = (part: FeedPostView['parts'][number]) =>
    (draft?.part === part.part ? draft.minutes : null) ?? local[part.part] ?? part.yourMinutes ?? null;
  const times = parts.map(timeOf);
  const total = soldMinutes(parts, times);

  const part = slide >= 1 && slide <= parts.length ? parts[slide - 1]! : null;
  const names = [
    'The job',
    ...parts.map((line, index) => `Part ${index + 1} of ${parts.length}: ${partName(line)}`),
    action === 'claim' ? 'Check and claim' : 'Your quote',
  ];

  // ---- the gestures: sideways moves between slides, up and down on the sheet raises and lowers it.
  const gesture = useRef<{
    id: number;
    x: number;
    y: number;
    zone: 'media' | 'sheet';
    axis: 'x' | 'y' | null;
    /** It began on words that scroll: up and down is theirs. */
    scrolls: boolean;
  } | null>(null);
  /** A drag has just ended: the click that follows it is not a tap. */
  const dragged = useRef(false);
  const zoomed = () => Boolean(root.current?.querySelector('.fj-media.zoomed'));
  const settle = () => {
    gesture.current = null;
    const node = lean.current;
    if (!node || node.dataset.turning) return;
    node.style.transition = 'transform 0.2s ease-out';
    node.style.transform = '';
    delete node.dataset.drag;
  };
  /** The swipe lands: the picture runs off and the one beside it runs on, while the sheet's words fade for the next. */
  const turn = (by: 1 | -1) => {
    const to = slideAt.current + by;
    const node = lean.current;
    if (to < 0 || to > last) return settle();
    if (!node || reducedMotion()) {
      settle();
      return go(to);
    }
    gesture.current = null;
    node.dataset.turning = '1';
    if (root.current) root.current.dataset.turning = '1';
    node.style.transition = 'transform 0.2s ease-out';
    node.style.transform = `translateX(${by > 0 ? '-100%' : '100%'})`;
    window.setTimeout(() => {
      go(to);
      if (root.current) delete root.current.dataset.turning;
      node.style.transition = 'none';
      node.style.transform = '';
      delete node.dataset.turning;
      delete node.dataset.drag;
    }, 210);
  };
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    dragged.current = false;
    if (phase !== 'idle' || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const target = event.target as HTMLElement;
    // The tape and the price are dragged sideways themselves.
    if (
      target.closest(
        '.hq-tapewrap, .fj-slideto, .fj-strip:not([data-fits]), .fj-pass, .fj-passed, input, textarea, select',
      )
    )
      return;
    const body = target.closest('.fj-body');
    gesture.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      zone: target.closest('.fj-sheet') ? 'sheet' : 'media',
      axis: null,
      scrolls: body != null && body.scrollHeight > body.clientHeight + 1,
    };
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const held = gesture.current;
    if (!held || held.id !== event.pointerId) return;
    const dx = event.clientX - held.x;
    const dy = event.clientY - held.y;
    if (!held.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP_PX) return;
      held.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }
    // The card leans with his finger, so a swipe is felt before it lands.
    // The whole card comes with his finger, and the slide beside it comes into view; at either end it only gives a little.
    if (held.axis === 'x' && !zoomed() && lean.current && !reducedMotion()) {
      const to = slideAt.current + (dx < 0 ? 1 : -1);
      const open = to >= 0 && to <= last;
      lean.current.dataset.drag = '1';
      lean.current.style.transition = 'none';
      lean.current.style.transform = `translateX(${Math.round(open ? dx : dx * 0.25)}px)`;
    }
  };
  const onPointerUp = (event: PointerEvent<HTMLElement>) => {
    const held = gesture.current;
    if (!held || held.id !== event.pointerId) return;
    if (!held.axis) return settle();
    dragged.current = true;
    const dx = event.clientX - held.x;
    const dy = event.clientY - held.y;
    if (held.axis === 'x') {
      if (Math.abs(dx) >= SWIPE_PX && !zoomed()) turn(dx < 0 ? 1 : -1);
      else settle();
      return;
    }
    settle();
    // Only a part's slide pulls up: a pull on page one must not leave the first part arriving raised.
    const onPart = slideAt.current >= 1 && slideAt.current <= parts.length;
    if (held.zone === 'sheet' && !held.scrolls && Math.abs(dy) >= PULL_PX && (onPart || dy > 0)) {
      setSheet(dy < 0 ? 'up' : 'rest');
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (phase !== 'idle' || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')) return;
    // The tape, the price and the free extras use the arrows themselves.
    if ((event.target as HTMLElement).closest('[role="slider"], [role="radio"], input, textarea, select'))
      return;
    event.preventDefault();
    go(slideAt.current + (event.key === 'ArrowRight' ? 1 : -1));
  };

  // ---- a part's slide
  const saved = part ? (local[part.part] ?? part.yourMinutes ?? null) : null;
  // His times are his to change until he sends (the founder, 27 Nov 2026); once sent, or on a job no
  // longer his to quote, a time stays as it was set.
  const locked = saved != null && !(phase === 'idle' && jobToAct(post));
  const set = part ? timeOf(part) : null;
  // Every part's slide pulls up for the rest of what is known about it; page one and the last slide do not
  // (the founder, 24 Nov 2026). Not what to check on arrival: the founder took that off the card, 27 Nov 2026.
  const more = part != null;
  const bare = part != null && !part.description && !part.included?.length && !part.notIncluded?.length;
  const raised = sheet === 'up' && more;
  const supply = part?.supply && part.supply.note.trim() ? part.supply : null;

  // Once raised, he knows the sheet comes up.
  useEffect(() => {
    if (raised) learn('raise');
    // learn reads knows, which raised changing is the only reason to look at again.
  }, [raised]);
  // Until he has pulled a sheet up once, a part's sheet lifts a little as it arrives, and once more if he
  // stays, to show it comes up. Twice per part at most, never a loop.
  const hintRaise = more && sheet === 'rest' && !knows.raise && phase === 'idle';
  useEffect(() => {
    const node = sheetEl.current;
    if (!hintRaise || !node || typeof node.animate !== 'function' || reducedMotion()) return undefined;
    let playing: Animation | null = null;
    const lift = () => {
      playing = node.animate(
        [
          { transform: 'translateY(0)' },
          { transform: 'translateY(-16px)', offset: 0.3 },
          { transform: 'translateY(0)', offset: 0.55 },
          { transform: 'translateY(-6px)', offset: 0.75 },
          { transform: 'translateY(0)' },
        ],
        { duration: 900, easing: 'ease-out' },
      );
    };
    const first = window.setTimeout(lift, 900);
    const again = window.setTimeout(lift, 5500);
    return () => {
      clearTimeout(first);
      clearTimeout(again);
      playing?.cancel();
    };
  }, [hintRaise, slide]);

  return (
    <article
      ref={root}
      className={`hf-post fj${sheet === 'clear' ? ' cleared' : ''}${action === 'claim' ? ' fj-paid' : ''}`}
      aria-label={post.title}
      data-post={post.id}
      data-slide={slide}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={settle}
      onPointerLeave={settle}
      onKeyDown={onKeyDown}
    >
      <div className="fj-stage" ref={stage}>
        {/* The picture moves between slides, and the pictures either side come with it. The sheet below
            stays where it is and its words change in place (the founder, 24 Nov 2026). */}
        <div
          className="fj-lean"
          ref={lean}
          data-nudge={slide === 0 && sheet === 'rest' && !knows.swipe ? '' : undefined}
        >
          <CardMedia
            key={slide}
            items={mediaFor(post.media, part ? part.part : null)}
            show={slide === 0 ? pick : null}
            rail={slide !== 0}
            cleared={sheet === 'clear'}
            onTap={() => {
              if (dragged.current) {
                dragged.current = false;
                return;
              }
              setSheet((was) => (was === 'clear' ? 'rest' : 'clear'));
            }}
          />
          {slide > 0 && <Ghost side="prev" at={slide - 1} post={post} last={last} />}
          {slide < last && <Ghost side="next" at={slide + 1} post={post} last={last} />}
        </div>
        <section
          ref={sheetEl}
          className="fj-sheet"
          data-state={sheet === 'clear' ? 'clear' : slide > parts.length ? 'tall' : raised ? 'up' : 'rest'}
          aria-label="Job details"
        >
          {slide <= parts.length && more && (
            <button
              type="button"
              className="fj-grip"
              aria-expanded={raised}
              aria-label={raised ? 'Show less' : 'Show more detail'}
              onClick={() => setSheet(raised ? 'rest' : 'up')}
            >
              <i aria-hidden="true" />
            </button>
          )}
          <nav className="fj-top" aria-label="Slides">
            <ol className="fj-dots">
              {names.map((name, index) => {
                const time = index >= 1 && index <= parts.length ? times[index - 1] : undefined;
                return (
                  <li key={name + index}>
                    <button
                      type="button"
                      className={`fj-dot${time != null ? ' timed' : ''}`}
                      aria-current={index === slide ? 'step' : undefined}
                      aria-label={
                        time === undefined
                          ? name
                          : `${name}, ${time != null ? timeWords(time).toLowerCase() : 'no time yet'}`
                      }
                      onClick={() => go(index)}
                    >
                      <i aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ol>
            {total > 0 && slide <= parts.length && <p className="fj-total">{hoursWords(total)} so far</p>}
          </nav>
          <div
            key={slide}
            className={`fj-slide${from ? ` from-${from}` : ''}`}
            role="group"
            aria-roledescription="slide"
            aria-label={names[slide]}
          >
            {slide === 0 ? (
              <>
                <div className="fj-body">
                  <h2 className="fj-title">{post.title}</h2>
                  {/* No postcode district: page one is what the job is, what he earns and when. */}
                  {raised && post.summary && (
                    <p className="fj-meta">
                      <span>{post.summary}</span>
                    </p>
                  )}
                  {!raised && action === 'offer' && <Hook picks={picks} />}
                  {!raised && (
                    <Strip
                      media={post.media}
                      parts={parts}
                      current={pick}
                      onPart={(index) => go(index + 1)}
                      onShow={setPick}
                      swiped={() => {
                        const was = dragged.current;
                        dragged.current = false;
                        return was;
                      }}
                    />
                  )}
                  {/* At rest page one is the job in a line or two, so the picture has the card (the
                      founder, 24 Nov 2026). The parts are a pull of the sheet away, and a slide each. */}
                  {raised && (
                    <ol className="fj-parts" aria-label="Parts">
                      {parts.map((line) => (
                        <li key={line.part}>
                          <span>{partName(line)}</span>
                          {line.detail && <small>{line.detail}</small>}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
                {action === 'claim' ? (
                  // A paid job shows his pay and her day here; he swipes across to its last slide to claim it.
                  <ClaimWords picks={phase !== 'idle' && sentFrom ? sentFrom : picks} />
                ) : null}
              </>
            ) : part ? (
              <>
                <div className="fj-body">
                  <h2 className="fj-title">{partName(part)}</h2>
                  {part.detail && <p className="fj-detail">{part.detail}</p>}
                  {supply && (
                    <p className="fj-supply" data-by={supply.by}>
                      {supply.note}
                    </p>
                  )}
                  {raised && (
                    <div className="fj-more">
                      {bare && (
                        <section className="fj-sec">
                          <h3>The work</h3>
                          <p>Nothing more has been recorded for this part.</p>
                        </section>
                      )}
                      {part.description && (
                        <section className="fj-sec">
                          <h3>The work</h3>
                          <p>{part.description}</p>
                        </section>
                      )}
                      {part.included && part.included.length > 0 && (
                        <section className="fj-sec" data-kind="in">
                          <h3>Included</h3>
                          <ul>
                            {part.included.map((line) => (
                              <li key={line}>{line}</li>
                            ))}
                          </ul>
                        </section>
                      )}
                      {part.notIncluded && part.notIncluded.length > 0 && (
                        <section className="fj-sec" data-kind="out">
                          <h3>Not included</h3>
                          <ul>
                            {part.notIncluded.map((line) => (
                              <li key={line}>{line}</li>
                            ))}
                          </ul>
                        </section>
                      )}
                      {/* Handy's own time, only once his is set for good: the server keeps it back until he sends. */}
                      {locked && part.estimateMinutes != null && (
                        <p className="fj-handy">Handy said {timeWords(part.estimateMinutes).toLowerCase()}</p>
                      )}
                    </div>
                  )}
                </div>
                <p className={`fj-time${set != null && live === 0 ? ' set' : ''}`} aria-hidden="true">
                  {live > 0 ? (
                    timeWords(live)
                  ) : set != null ? (
                    <>
                      {timeWords(set)} <Tick />
                    </>
                  ) : null}
                </p>
                <div
                  className="fj-tape"
                  // Touching the tape again in the pause stops the move to the next slide.
                  onPointerDownCapture={stopPause}
                  onKeyDownCapture={(event) => {
                    if (event.key.startsWith('Arrow')) stopPause();
                  }}
                >
                  <QuoteTape
                    key={part.part}
                    label={partName(part)}
                    minutes={set ?? 0}
                    band={null}
                    usual={null}
                    disabled={locked}
                    locked={locked}
                    max={FEED_GUESS_MAX_MINUTES}
                    quarterPx={PART_QUARTER_PX}
                    onLive={(minutes) => {
                      if (minutes !== live) {
                        buzz(4);
                        tick('step');
                      }
                      setLive(minutes);
                    }}
                    onCommit={(minutes) => {
                      setLive(0);
                      // A plain tap, or a drag back to where it was: nothing is set.
                      if (locked || minutes === (set ?? 0)) return;
                      if (minutes < FEED_GUESS_MIN_MINUTES) {
                        holdDraft(null);
                        return;
                      }
                      buzz(18);
                      tick('set');
                      holdDraft({ part: part.part, minutes });
                      stopPause();
                      setPausing(true);
                      // Every other part already timed: he came back to change this one, so his quote is next.
                      const rest = times.every((time, index) => index === slide - 1 || time != null);
                      pause.current = setTimeout(() => {
                        pause.current = null;
                        go(rest ? last : slideAt.current + 1);
                      }, ADVANCE_MS);
                    }}
                  />
                </div>
                <p className="hs-sr" role="status">
                  {set != null &&
                    `${timeWords(set)} set for ${partName(part)}.${pausing ? ' Moving on. Touch the tape to stay.' : ''}`}
                </p>
              </>
            ) : action === 'offer' ? (
              <QuoteSlide
                post={post}
                picks={phase !== 'idle' && sentFrom ? sentFrom : picks}
                times={times}
                offer={offer}
                // His last time is still on its way: the price it suggests comes back with it.
                busy={phase !== 'idle' || guess.isPending}
                settling={guess.isPending}
                refused={refused}
                onSend={sendNow}
                onTime={(index) => go(index + 1)}
              />
            ) : (
              <ClaimSlide
                post={post}
                picks={phase !== 'idle' && sentFrom ? sentFrom : picks}
                times={times}
                busy={phase !== 'idle'}
                refused={refused}
                onClaim={() => sendNow(null)}
              />
            )}
          </div>
        </section>
      </div>

      {/* "Not for me", top right on every slide, away from the tape (the founder, 27 Nov 2026). */}
      {phase === 'idle' && passing === 'idle' && (
        <button type="button" className="fj-pass" aria-label="Not for me" onClick={passOn}>
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      )}
      {passing !== 'idle' && (
        <div className="fj-passed" role="status">
          <p className="fj-passed-title">Off your Feed</p>
          <p className="fj-passed-ask">Why? It helps us send you better jobs.</p>
          <div className="fj-passed-reasons" role="group" aria-label="Why it is not for you">
            {PASS_REASONS.map(([reason, words]) => (
              <button
                key={reason}
                type="button"
                disabled={passing === 'gone'}
                aria-pressed={pass.variables?.reason === reason}
                onClick={() => passBecause(reason)}
              >
                {words}
              </button>
            ))}
          </div>
          <button type="button" className="fj-passed-undo" disabled={passing === 'gone'} onClick={undoPass}>
            Undo
          </button>
        </div>
      )}

      {/* How far through he is: one bar that fills, pinned to the card so it stays put while the
          slides move under it (the founder, 24 Nov 2026). */}
      <div className="fj-progress" aria-hidden="true">
        <i style={{ width: `${((slide + 1) / (last + 1)) * 100}%` }} />
      </div>

      <p className="hs-sr" aria-live="polite">
        {names[slide]}
      </p>

      {phase !== 'idle' && (
        <div className={`fj-sent ${phase}`} role="status">
          <svg
            className="fj-plane"
            width="56"
            height="56"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21.5 2.5L10.5 13.5M21.5 2.5l-7 19-4-8-8-4 19-7z" />
          </svg>
          {phase === 'sent' ? (
            <p>
              <Tick /> {action === 'claim' ? 'Claimed' : 'Sent'}
            </p>
          ) : (
            <span className="hs-sr">{action === 'claim' ? 'Claiming' : 'Sending'}</span>
          )}
        </div>
      )}
    </article>
  );
}

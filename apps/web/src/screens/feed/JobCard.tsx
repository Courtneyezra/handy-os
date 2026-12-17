/**
 * A job on his Feed, as one card of fixed height (the founder's design of 24 Nov 2026): one a payment
 * has just booked to him ("Booked for you"), one paid for and up for grabs, one paid for with no day
 * yet, which he takes by picking one ("Pick your day"), or a flexible job of his he has a free time
 * to do sooner ("Earlier time free").
 *
 * The photo or video fills the card and everything else floats over it. A sheet rests low, and a tap
 * on the picture clears it away and brings it back. He moves sideways, by swipe, between page one
 * (the job, his pay and day, and its pictures; it does not pull up), one slide for each part, and a
 * last slide: his booking with the way to hand it back, the claim, or the days to pick from; on a
 * flexible job with a free time inside two days, also the times to ask its customer about, or the ask
 * waiting for their answer (`Gap.tsx`). The picture runs across with the next one beside it; the sheet stays put and its words change in place, and one bar pinned to
 * the card fills as he goes. A part's slide pulls up for the rest of what is known about it.
 *
 * Nothing on it is priced or timed (the captain, December 2026), and he is shown his pay, never the
 * customer's price. He taps nothing to keep a job booked to him.
 */
import type { FeedPassReason, FeedPicksView, FeedPostView } from '@handy-os/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ApiFailure } from '../../api/client';
import { useApiClient } from '../../api/hooks';
import { DropSheet } from '../FeedPicks';
import { CardMedia, mediaFor } from './CardMedia';
import { ClaimFoot, HandBackFoot, JobSlide, PayWords, PickFoot } from './Confirm';
import { GapAsked, GapFoot } from './Gap';
import {
  CARD_LABELS,
  hasLearned,
  markLearned,
  partName,
  reducedMotion,
  usePostUpdate,
  type FeedCardKind,
  type Gesture,
} from './shared';
import './job-card.css';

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
  // No pictures: the space stays clear (the founder, 24 Nov 2026).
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

/** How far sideways a drag must go to be a swipe, and how far up or down to move the sheet. */
const SWIPE_PX = 44;
const PULL_PX = 24;
/** A drag is sideways or up-and-down once it has gone this far. */
const SLOP_PX = 10;

/**
 * Why a job is on his Feed now: a payment booked it to him and he may still hand it back, it is paid
 * for and his to claim, it has no day yet and he has one he could take it on, or he has an earlier time
 * to ask its customer about or an ask running. Null for every other post. A booked job goes when his
 * time to hand it back passes, whether or not the Feed has been read since.
 */
export function jobToAct(post: FeedPostView, now: Date): FeedCardKind | null {
  const picks = post.picks;
  if (post.kind !== 'job' || post.parts.length === 0 || !picks) return null;
  const until = picks.yourClaim?.handBackUntil;
  // Inclusive, as the API judges a hand-back.
  if (picks.action === 'hand_back' && until && now <= new Date(until)) return 'hand_back';
  // He said "Not for me" to a job up for grabs: it is off his Feed. A job that is already his never is.
  if (!post.passed) {
    if (picks.action === 'claim' && picks.day) return 'claim';
    if (picks.action === 'pick' && picks.flexible?.days.length) return 'pick';
  }
  return picks.gap ? 'gap' : null;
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
  /** Keep this card on screen (true) while he finishes with it, then let the post be what it now is. */
  onHold: (held: boolean) => void;
}) {
  const client = useApiClient();
  const queries = useQueryClient();
  const update = usePostUpdate();
  const picks = post.picks!;
  const parts = post.parts;
  /** The slide after the parts: his booking, or the claim. */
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
  const [phase, setPhase] = useState<'idle' | 'sending' | 'sent'>('idle');
  /** The job as it stood when he claimed: the last slide keeps saying what he claimed while the word shows. */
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
  const [handingBack, setHandingBack] = useState(false);
  // A claim being sent stays a claim, though the post has already moved on.
  const shown = phase !== 'idle' && sentFrom ? sentFrom : picks;
  const kind: FeedCardKind =
    phase === 'idle' && picks.action === 'hand_back'
      ? 'hand_back'
      : shown.action === 'pick'
        ? 'pick'
        : shown.action === 'claim'
          ? 'claim'
          : 'gap';
  const gap = phase === 'idle' ? (picks.gap ?? null) : null;
  /** They turned the last slide's foot from the job's own choice to the times they can offer. */
  const [offering, setOffering] = useState(false);
  const offeringGap = Boolean(gap?.times.length) && (offering || kind === 'gap');
  /** The day he tapped; until he does, or once it has gone, the best of those offered. */
  const [tapped, setTapped] = useState<string | null>(null);
  const days = kind === 'pick' ? (shown.flexible?.days ?? []) : [];
  const chosen = days.find((day) => day.day === tapped) ?? days[0] ?? null;

  const claim = useMutation({
    mutationFn: () => client.post('feedClaim', { postId: post.id }, chosen ? { day: chosen.day } : {}),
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
  const refused = claim.error instanceof ApiFailure ? claim.error.code : null;
  const claimNow = () => {
    setSentFrom(picks);
    setPhase('sending');
    onHold(true);
    claim.mutate();
  };

  const go = (to: number) => {
    const next = Math.max(0, Math.min(last, to));
    if (next === slideAt.current) return;
    learn('swipe');
    setFrom(next > slideAt.current ? 'right' : 'left');
    slideAt.current = next;
    setSlide(next);
    // Raised on one part, it stays raised on the next: a man reading the detail wants it for each.
    setSheet((was) => (was === 'up' && next >= 1 && next <= parts.length ? 'up' : 'rest'));
  };

  // Claimed: the word stays a moment, the Feed moves down to the next job, and this post becomes what it now is.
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

  const part = slide >= 1 && slide <= parts.length ? parts[slide - 1]! : null;
  const names = [
    'The job',
    ...parts.map((line, index) => `Part ${index + 1} of ${parts.length}: ${partName(line)}`),
    kind === 'claim' ? 'Check and claim' : kind === 'hand_back' ? 'Your booking' : CARD_LABELS[kind],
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
    // The slide to claim and a long strip are dragged sideways themselves, and nothing on the
    // hand-back sheet or the "Not for me" controls moves the card under it.
    if (
      target.closest(
        '.fj-slideto, .fj-days, .fj-strip:not([data-fits]), .hf-sheetwrap, .fj-pass, .fj-passed, input, textarea, select',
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
    if ((event.target as HTMLElement).closest('.hf-sheetwrap, input, textarea, select')) return;
    event.preventDefault();
    go(slideAt.current + (event.key === 'ArrowRight' ? 1 : -1));
  };

  // ---- a part's slide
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
      className={`hf-post fj${sheet === 'clear' ? ' cleared' : ''}`}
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
              {names.map((name, index) => (
                <li key={name + index}>
                  <button
                    type="button"
                    className="fj-dot"
                    aria-current={index === slide ? 'step' : undefined}
                    aria-label={name}
                    onClick={() => go(index)}
                  >
                    <i aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ol>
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
                  <p className="fj-kind" data-kind={kind}>
                    {CARD_LABELS[kind]}
                  </p>
                  <h2 className="fj-title">{post.title}</h2>
                  {/* No postcode district: page one is what the job is, what he earns and when. */}
                  {raised && post.summary && (
                    <p className="fj-meta">
                      <span>{post.summary}</span>
                    </p>
                  )}
                  {post.extras && post.extras.length > 0 && (
                    <p className="fj-meta" aria-label="Extras the customer added">
                      <b>Also booked</b>
                      <span>{post.extras.map((extra) => extra.label).join(', ')}</span>
                    </p>
                  )}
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
                {/* His pay and her day. He swipes across to the last slide to claim it or hand it back. */}
                <PayWords picks={shown} />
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
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <JobSlide post={post} picks={shown} kind={kind} chosen={chosen} />
                {offeringGap ? (
                  <div className="fj-foot fj-offer">
                    <GapFoot postId={post.id} times={gap!.times} />
                    {kind !== 'gap' && (
                      <button type="button" className="fj-swap" onClick={() => setOffering(false)}>
                        Back
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    {gap?.asked && (
                      <div className="fj-foot">
                        <GapAsked asked={gap.asked} />
                      </div>
                    )}
                    {kind === 'pick' && chosen ? (
                      <PickFoot
                        days={days}
                        chosen={chosen}
                        busy={phase !== 'idle'}
                        refused={refused}
                        onChoose={setTapped}
                        onTake={claimNow}
                      />
                    ) : kind === 'claim' ? (
                      <ClaimFoot busy={phase !== 'idle'} refused={refused} onClaim={claimNow} />
                    ) : kind === 'hand_back' ? (
                      <HandBackFoot claim={shown.yourClaim!} onHandBack={() => setHandingBack(true)} />
                    ) : null}
                    {Boolean(gap?.times.length) && (
                      <button type="button" className="fj-swap" onClick={() => setOffering(true)}>
                        You are free sooner: ask the customer
                      </button>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </section>
      </div>

      {/* "Not for me", top right on every slide, away from the tape (the founder, 27 Nov 2026). */}
      {phase === 'idle' && (kind === 'claim' || kind === 'pick') && passing === 'idle' && (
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

      {handingBack && picks.yourClaim && (
        // Outside the slide, whose slide-in animation would hold a fixed sheet inside it.
        <DropSheet
          postId={post.id}
          handBackUntil={picks.yourClaim.handBackUntil}
          onClose={() => setHandingBack(false)}
        />
      )}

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
              <Tick /> Claimed
            </p>
          ) : (
            <span className="hs-sr">Claiming</span>
          )}
        </div>
      )}
    </article>
  );
}

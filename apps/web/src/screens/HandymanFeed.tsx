/**
 * The Feed: finished jobs, one to a screen. He drags the tape to how long he thinks a job took and
 * lets go; that is his time, for good. Then, in place, the others' times appear along the same tape,
 * the real time is marked on it, the comments unblur and he can react.
 *
 * A job of several parts is timed a part at a time on the one tape; the real time is the whole
 * job's, so it shows against his total. A job is in the Feed from the moment it has a quote, so
 * one he times before it is finished has no real time yet: that is added when the job is done.
 * A tip from Handy has nothing to time.
 */
import {
  FEED_GUESS_MAX_MINUTES,
  FEED_GUESS_MIN_MINUTES,
  type FeedCommentView,
  type FeedPerson,
  type FeedPostView,
  type FeedReaction,
  type FeedView,
} from '@handy-os/contracts';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useApiClient } from '../api/hooks';
import { MediaStrip, type MediaItem } from '../ui/MediaStrip';
import { Bar, Skeleton } from '../ui/skeleton';
import { Empty, Notice } from '../ui/states';
import { FEED_AGAIN } from '../shell/nav';
import { chime, tick } from '../ui/tick';
import { Button } from '@handy-os/ui';
import { QuoteTape, tapeOffset, timeWords } from './QuoteTape';
import handyMark from '../assets/handy-mark.png';
import './quote-review.css';
import './feed.css';

type Guess = FeedPostView['totals'][number];
type FeedPages = InfiniteData<FeedView, string | null>;

/** How near the real time his own must land for the brighter chime: within this share of it. */
const CLOSE = 0.15;

/** How far down he pulls, at the top of the Feed, to read it again. */
const PULL_PX = 90;

const REACTIONS: readonly { kind: FeedReaction; glyph: string; label: string }[] = [
  { kind: 'laugh', glyph: '😂', label: 'Way off' },
  { kind: 'cowboy', glyph: '🤠', label: 'Cowboy' },
  { kind: 'bullseye', glyph: '🎯', label: 'Spot on' },
];
/** A tip has one reaction. It is kept as the bullseye: there is nothing to be way off about. */
const USEFUL = { kind: 'bullseye', glyph: '👍', label: 'Useful' } as const;

/** A time in hours and minutes, never in days: the real time and his total sit side by side. */
const hoursWords = (minutes: number): string => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours === 0 ? `${rest} min` : rest ? `${hours}h ${rest}m` : `${hours}h`;
};

/** Put a post the API just answered with into the Feed already on screen. */
function usePostUpdate() {
  const queries = useQueryClient();
  return (post: FeedPostView) =>
    queries.setQueryData<FeedPages>(['feed'], (held) =>
      held
        ? {
            ...held,
            pages: held.pages.map((page) => ({
              ...page,
              posts: page.posts.map((old) => (old.id === post.id ? post : old)),
            })),
          }
        : held,
    );
}

export function Avatar({ person }: { person: FeedPerson }) {
  return (
    <span className={`hf-av${person.you ? ' you' : ''}`} aria-hidden="true">
      {person.photoUrl ? <img src={person.photoUrl} alt="" /> : person.firstName.slice(0, 1).toUpperCase()}
    </span>
  );
}

/** Pinch a photo to zoom it, up to four times; one finger moves it while zoomed. */
function usePinchZoom(frame: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const node = frame.current;
    if (!node) return undefined;
    type Zoomed = { img: HTMLImageElement; scale: number; x: number; y: number };
    const held = new WeakMap<HTMLImageElement, Zoomed>();
    let move:
      | { on: Zoomed; pinch: true; distance: number; scale: number }
      | { on: Zoomed; pinch: false; px: number; py: number; x: number; y: number }
      | null = null;
    const apart = (touches: TouchList) =>
      Math.hypot(touches[0]!.clientX - touches[1]!.clientX, touches[0]!.clientY - touches[1]!.clientY);
    const apply = (z: Zoomed) => {
      const mx = (z.img.clientWidth * (z.scale - 1)) / 2;
      const my = (z.img.clientHeight * (z.scale - 1)) / 2;
      z.x = Math.max(-mx, Math.min(mx, z.x));
      z.y = Math.max(-my, Math.min(my, z.y));
      z.img.style.transform = z.scale === 1 ? '' : `translate(${z.x}px,${z.y}px) scale(${z.scale})`;
      node.classList.toggle('zoomed', z.scale > 1);
    };
    const photoAt = (target: EventTarget | null) => {
      const img = (target as HTMLElement | null)?.closest?.('.hs-media-t')?.querySelector('img');
      if (!img) return null;
      const z = held.get(img) ?? { img, scale: 1, x: 0, y: 0 };
      held.set(img, z);
      return z;
    };
    const start = (event: TouchEvent) => {
      const on = photoAt(event.target);
      if (!on) return;
      if (event.touches.length === 2) {
        event.preventDefault();
        move = { on, pinch: true, distance: apart(event.touches), scale: on.scale };
      } else if (event.touches.length === 1 && on.scale > 1) {
        const touch = event.touches[0]!;
        move = { on, pinch: false, px: touch.clientX, py: touch.clientY, x: on.x, y: on.y };
      }
    };
    const during = (event: TouchEvent) => {
      if (!move) return;
      const z = move.on;
      if (move.pinch && event.touches.length === 2) {
        event.preventDefault();
        z.scale = Math.max(1, Math.min(4, (move.scale * apart(event.touches)) / move.distance));
        apply(z);
      } else if (!move.pinch && event.touches.length === 1) {
        event.preventDefault();
        z.x = move.x + event.touches[0]!.clientX - move.px;
        z.y = move.y + event.touches[0]!.clientY - move.py;
        apply(z);
      }
    };
    const end = (event: TouchEvent) => {
      if (!move || event.touches.length > 0) return;
      if (move.on.scale < 1.08) {
        move.on.scale = 1;
        move.on.x = 0;
        move.on.y = 0;
        apply(move.on);
      }
      move = null;
    };
    node.addEventListener('touchstart', start, { passive: false });
    node.addEventListener('touchmove', during, { passive: false });
    node.addEventListener('touchend', end);
    node.addEventListener('touchcancel', end);
    return () => {
      node.removeEventListener('touchstart', start);
      node.removeEventListener('touchmove', during);
      node.removeEventListener('touchend', end);
      node.removeEventListener('touchcancel', end);
    };
  }, [frame]);
}

function PostMedia({ post }: { post: FeedPostView }) {
  const frame = useRef<HTMLDivElement>(null);
  usePinchZoom(frame);
  const shown = post.media.filter((item) => item.url);
  const items: MediaItem[] = shown.map((item, index) => ({
    url: item.url!,
    kind: item.media,
    label: `${item.media === 'video' ? 'Video' : 'Photo'} ${index + 1} of ${shown.length}`,
  }));
  return (
    <div className="hf-media" ref={frame}>
      <MediaStrip items={items} hero />
    </div>
  );
}

/**
 * The others' times, above the tape and in step with it: a dot each, stacked where they agree, so
 * the peak is where most of them landed. Anyone off the stretch on screen is counted at that edge.
 */
function Spread({
  centre,
  others,
  estimate,
}: {
  /** The time under the pointer. */
  centre: number;
  others: readonly Guess[];
  /** What Handy estimated when the job was quoted. It is printed on the tape itself; here it is said for a screen reader. */
  estimate: number | null;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(390);
  useLayoutEffect(() => {
    const measure = () => setWidth(strip.current?.clientWidth || 390);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  const half = width / 2 - 14;
  const at = (minutes: number) => tapeOffset(minutes) - tapeOffset(centre);

  let left = 0;
  let right = 0;
  const seen: { x: number; guess: Guess }[] = [];
  for (const guess of others) {
    const x = at(guess.minutes);
    if (x < -half) left++;
    else if (x > half) right++;
    else seen.push({ x, guess });
  }
  const columns = new Map<number, Guess[]>();
  for (const { x, guess } of seen) columns.set(x, [...(columns.get(x) ?? []), guess]);
  const peak = Math.max(1, ...[...columns.values()].map((column) => column.length));
  const perDot = Math.max(1, Math.ceil(peak / 4));

  return (
    <div className="hf-strip" ref={strip}>
      {[...columns.entries()].map(([x, column]) => (
        <span
          key={x}
          className="hf-dots"
          style={{ left: `calc(50% + ${x - 3}px)`, height: Math.ceil(column.length / perDot) * 6 }}
          aria-hidden="true"
        />
      ))}
      {left > 0 && <span className="hf-edge l">‹ {left}</span>}
      {right > 0 && <span className="hf-edge r">{right} ›</span>}
      <ul className="hs-sr">
        {estimate != null && <li>Handy estimated {timeWords(estimate)}</li>}
        {others.map((guess, index) => (
          <li key={index}>
            {guess.firstName} said {timeWords(guess.minutes)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The one row under the media: comments, the newest one (blurred until he has timed it), reactions. */
function CommentRow({
  post,
  onOpen,
  onReact,
}: {
  post: FeedPostView;
  onOpen: () => void;
  onReact: (kind: FeedReaction | null) => void;
}) {
  const icon = (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      aria-hidden="true"
    >
      <path d="M20 12a8 8 0 01-11.6 7.1L4 20l1-4.2A8 8 0 1120 12z" />
    </svg>
  );
  if (!post.revealed || !post.reactions)
    return (
      <div className="hf-crow">
        <span className="hf-count" aria-label={`${post.commentCount} comments, shown once you set a time`}>
          {icon}
          <span>{post.commentCount}</span>
        </span>
        {/* Not the comment: the API keeps that back until he has set his time. */}
        {post.commentCount > 0 && (
          <span className="hf-blur" aria-hidden="true">
            <b>Someone</b> has something to say about this one
          </span>
        )}
      </div>
    );
  const reactions = post.kind === 'tip' ? [USEFUL] : REACTIONS;
  return (
    <div className="hf-crow in">
      <button
        type="button"
        className="hf-count"
        aria-label={`${post.commentCount} comments`}
        onClick={onOpen}
      >
        {icon}
        <span>{post.commentCount}</span>
      </button>
      <button type="button" className="hf-teaser" aria-label="Open comments" onClick={onOpen}>
        {post.latestComment ? (
          <>
            <b>{post.latestComment.by.firstName}</b> {post.latestComment.body}
          </>
        ) : (
          'Add a comment'
        )}
      </button>
      {reactions.map((reaction) => {
        const on = post.reactions!.yours === reaction.kind;
        return (
          <button
            key={reaction.label}
            type="button"
            className="hf-react"
            aria-pressed={on}
            aria-label={reaction.label}
            onClick={() => onReact(on ? null : reaction.kind)}
          >
            {reaction.glyph}
            <span>{post.reactions!.counts[reaction.kind]}</span>
          </button>
        );
      })}
    </div>
  );
}

function Comments({ post, onClose }: { post: FeedPostView; onClose: () => void }) {
  const client = useApiClient();
  const queries = useQueryClient();
  const [words, setWords] = useState('');
  const list = useRef<HTMLUListElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const key = ['feedComments', { postId: post.id }];
  const comments = useQuery({
    queryKey: key,
    queryFn: () => client.get('feedComments', { postId: post.id }),
  });
  const add = useMutation({
    mutationFn: (body: string) => client.post('feedComment', { postId: post.id }, { body }),
    onSuccess: (answer) => {
      queries.setQueryData(key, answer);
      setWords('');
      void queries.invalidateQueries({ queryKey: ['feed'] });
      requestAnimationFrame(() => list.current?.scrollTo?.({ top: list.current.scrollHeight }));
    },
  });
  useEffect(() => {
    close.current?.focus();
  }, []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const body = words.trim();
    if (body && !add.isPending) add.mutate(body);
  };
  const rows: FeedCommentView[] = comments.data?.comments ?? [];
  return (
    <div
      className="hf-sheetwrap"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <div className="hf-sheet" role="dialog" aria-modal="true" aria-label="Comments">
        <header>
          <span>Comments · {comments.data ? rows.length : post.commentCount}</span>
          <button ref={close} type="button" aria-label="Close comments" onClick={onClose}>
            ×
          </button>
        </header>
        <ul ref={list}>
          {rows.map((comment) => (
            <li key={comment.id}>
              <Avatar person={comment.by} />
              <div>
                <small>
                  <b>{comment.by.you ? 'You' : comment.by.firstName}</b>
                  {comment.saidMinutes != null && ` · said ${timeWords(comment.saidMinutes).toLowerCase()}`}
                </small>
                <p>{comment.body}</p>
              </div>
            </li>
          ))}
          {comments.isError && <li>The comments could not be read just now.</li>}
        </ul>
        <form onSubmit={submit}>
          <input
            aria-label="Add a comment"
            placeholder="Add a tip or comment"
            autoComplete="off"
            maxLength={500}
            value={words}
            onChange={(event) => setWords(event.target.value)}
          />
          <button type="submit" disabled={!words.trim() || add.isPending}>
            Post
          </button>
        </form>
        {add.isError && <p className="hf-sheet-err">That did not post. Try again.</p>}
      </div>
    </div>
  );
}

/** The middle half of what the others said: "45 min to 1h". Null until enough have timed it to say. */
function mostSaid(times: readonly number[]): string | null {
  if (times.length < 4) return null;
  const sorted = [...times].sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.25)]!;
  const high = sorted[Math.floor(sorted.length * 0.75)]!;
  return low === high ? hoursWords(low) : `${hoursWords(low)} to ${hoursWords(high)}`;
}

/**
 * A job he has already timed, come back to: the tape has done its work and is gone. What is left
 * reads like any post: the result in a line, the reactions, and what people are saying.
 */
function Settled({
  post,
  onOpen,
  onReact,
}: {
  post: FeedPostView;
  onOpen: () => void;
  onReact: (kind: FeedReaction | null) => void;
}) {
  const others = post.totals.filter((person) => !person.you).map((person) => person.minutes);
  const most = mostSaid(others);
  const estimates = post.parts.map((part) => part.estimateMinutes);
  const handy = estimates.every((minutes) => minutes != null)
    ? estimates.reduce<number>((sum, minutes) => sum + (minutes ?? 0), 0)
    : null;
  return (
    <div className="hf-panel hf-settled">
      <h2 className="hf-title">{post.title}</h2>
      <p className="hf-result">
        {post.yourTotalMinutes != null && (
          <b>
            <small>You</small> {hoursWords(post.yourTotalMinutes)}
          </b>
        )}
        {post.actualMinutes != null && (
          <em>
            <small>Took</small> {hoursWords(post.actualMinutes)}
          </em>
        )}
        {most ? (
          <span>
            <small>Most</small> {most}
          </span>
        ) : (
          handy != null && (
            <span>
              <small>Handy</small> {hoursWords(handy)}
            </span>
          )
        )}
      </p>
      {post.reactions && (
        <div className="hf-reacts" role="group" aria-label="Reactions">
          {REACTIONS.map((reaction) => {
            const on = post.reactions!.yours === reaction.kind;
            return (
              <button
                key={reaction.kind}
                type="button"
                className="hf-react"
                aria-pressed={on}
                aria-label={reaction.label}
                onClick={() => onReact(on ? null : reaction.kind)}
              >
                {reaction.glyph}
                <span>{post.reactions!.counts[reaction.kind]}</span>
              </button>
            );
          })}
        </div>
      )}
      <button type="button" className="hf-talk" aria-label="Open comments" onClick={onOpen}>
        {post.latestComment ? (
          <>
            <span>
              <b>{post.latestComment.by.you ? 'You' : post.latestComment.by.firstName}</b>{' '}
              {post.latestComment.body}
            </span>
            {post.commentCount > 1 && <small>View all {post.commentCount} comments</small>}
          </>
        ) : (
          <small>Be the first to comment</small>
        )}
      </button>
      <button type="button" className="hf-say" onClick={onOpen}>
        Add a comment
      </button>
      {(post.actualMinutes != null || post.kind === 'job') && (
        <p className="hs-sr" role="status">
          {post.yourTotalMinutes != null && `You said ${timeWords(post.yourTotalMinutes)}. `}
          {post.actualMinutes != null ? `It took ${timeWords(post.actualMinutes)}.` : 'Not finished yet.'}
        </p>
      )}
    </div>
  );
}

/** A short buzz where the phone can give one (Android; iOS gives a web page none). */
const buzz = (ms: number) => {
  try {
    navigator.vibrate?.(ms);
  } catch {
    // Not allowed here: silence is fine.
  }
};

/**
 * The lines of a job of several parts, in a window of fixed height. The line he is timing sits in
 * the middle; when he lets go the next one rises into its place. Once every line has his time the
 * list scrolls under his finger, and the line in the middle is the one the tape shows.
 */
function Lines({
  parts,
  shown,
  times,
  free,
  onPick,
}: {
  parts: FeedPostView['parts'];
  shown: number;
  /** His time for each line, or the one under the pointer for the line he is on. */
  times: (number | null)[];
  /** Every line has his time: he may move through them. */
  free: boolean;
  onPick: (part: number) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const settling = useRef<ReturnType<typeof setTimeout> | null>(null);
  const centreOf = (node: HTMLElement, box: HTMLElement) =>
    node.offsetTop - (box.clientHeight - node.offsetHeight) / 2;
  useEffect(() => {
    const box = list.current;
    const node = box?.children[shown] as HTMLElement | undefined;
    if (!box || !node || typeof box.scrollTo !== 'function') return;
    box.scrollTo({ top: centreOf(node, box), behavior: 'smooth' });
  }, [shown]);
  const onScroll = () => {
    if (!free) return;
    if (settling.current) clearTimeout(settling.current);
    // Once it comes to rest, the line nearest the middle is the one he means.
    settling.current = setTimeout(() => {
      const box = list.current;
      if (!box) return;
      const middle = box.scrollTop + box.clientHeight / 2;
      let nearest = shown;
      let gap = Infinity;
      [...box.children].forEach((child, index) => {
        const node = child as HTMLElement;
        const away = Math.abs(node.offsetTop + node.offsetHeight / 2 - middle);
        if (away < gap) {
          gap = away;
          nearest = index;
        }
      });
      if (nearest !== shown) onPick(nearest);
    }, 120);
  };
  return (
    <div
      className={`hf-lines${free ? ' free' : ''}`}
      ref={list}
      role="group"
      aria-label="Lines"
      onScroll={onScroll}
    >
      {parts.map((line, index) => (
        <button
          key={line.part}
          type="button"
          className={`hf-line${index === shown ? ' active' : ''}${index < shown && !free ? ' done' : ''}`}
          aria-current={index === shown ? 'true' : undefined}
          disabled={!free}
          onClick={() => onPick(index)}
        >
          <span>{line.title}</span>
          <b>{times[index] != null ? timeWords(times[index]!) : ''}</b>
        </button>
      ))}
    </div>
  );
}

function Post({ post }: { post: FeedPostView }) {
  const client = useApiClient();
  const update = usePostUpdate();
  const queries = useQueryClient();
  const [sheet, setSheet] = useState(false);
  const [live, setLive] = useState(0);
  /** A time he has let go on, until the API has it. */
  const [sent, setSent] = useState<{ part: number; minutes: number } | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  // A post he had timed before he got here is settled from the start. One he times now keeps its
  // tape, with everyone's dots on it, until he scrolls on; when he comes back it has settled too.
  const [settled, setSettled] = useState(post.revealed);
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    const node = card.current;
    if (settled || !post.revealed || !node || typeof IntersectionObserver === 'undefined') return undefined;
    let seen = false;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) seen = true;
      else if (seen) setSettled(true);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [settled, post.revealed]);

  const guess = useMutation({
    mutationFn: (body: { part: number; minutes: number }) =>
      client.post('feedGuess', { postId: post.id }, body),
    onSuccess: (answer) => {
      update(answer);
      setLive(0);
      // Every line has his time: the job is done, and the sound says how close he was.
      if (answer.revealed && !post.revealed) {
        const real = answer.actualMinutes;
        const his = answer.yourTotalMinutes;
        chime(real != null && his != null && Math.abs(his - real) <= real * CLOSE);
      }
    },
    // Refused: somebody's Feed is out of step with the server. Read it again.
    onError: () => queries.invalidateQueries({ queryKey: ['feed'] }),
    onSettled: () => setSent(null),
  });
  const react = useMutation({
    mutationFn: (kind: FeedReaction | null) => client.post('feedReact', { postId: post.id }, { kind }),
    onSuccess: update,
  });

  const row = <CommentRow post={post} onOpen={() => setSheet(true)} onReact={(kind) => react.mutate(kind)} />;
  const comments = sheet && <Comments post={post} onClose={() => setSheet(false)} />;
  const from = post.kind === 'staged' ? 'Staged by Handy' : 'From Handy';

  if (post.kind === 'tip' || post.parts.length === 0)
    return (
      <article className="hf-post hf-tip" aria-label={post.title}>
        {post.media.some((item) => item.url) ? (
          <PostMedia post={post} />
        ) : (
          <div className="hf-card">
            <span className="hf-from">{from}</span>
            <h2>{post.title}</h2>
            {post.body && <p>{post.body}</p>}
          </div>
        )}
        <div className="hf-panel">
          {row}
          {post.media.some((item) => item.url) && (
            <>
              <h2 className="hf-title">{post.title}</h2>
              {post.body && <p className="hf-brief">{post.body}</p>}
            </>
          )}
        </div>
        {comments}
      </article>
    );

  if (settled)
    return (
      <article className="hf-post" aria-label={post.title} data-revealed="">
        <PostMedia post={post} />
        <Settled post={post} onOpen={() => setSheet(true)} onReact={(kind) => react.mutate(kind)} />
        {comments}
      </article>
    );

  const multi = post.parts.length > 1;
  const next = post.parts.find((part) => part.yourMinutes == null && sent?.part !== part.part);
  // Revealed, the tape shows one part at a time: the last he set, until he taps another.
  const shown = post.revealed
    ? (picked ?? post.parts.length - 1)
    : (sent?.part ?? next?.part ?? post.parts.length - 1);
  const part = post.parts[shown]!;
  const set = part.yourMinutes ?? (sent?.part === part.part ? sent.minutes : null);
  const others = part.guesses.filter((person) => !person.you);
  // The real time is the whole job's, so it is flagged on the tape only when the job is one part.
  const real = post.revealed && !multi ? post.actualMinutes : null;
  // The tape rests on his time. On a job he did himself it rests on the real time, or, part by
  // part, in the middle of what the others said.
  const middle = [...others].sort((a, b) => a.minutes - b.minutes)[Math.floor(others.length / 2)]?.minutes;
  const rest = set ?? (post.revealed ? (real ?? middle ?? 0) : 0);
  const locked = post.revealed || set != null;
  const unfinished = post.kind === 'job' && post.revealed && post.actualMinutes == null;
  const shownTime = set ?? (!post.revealed && live > 0 ? live : null);

  return (
    <article
      ref={card}
      className={`hf-post${post.yours ? ' hf-own' : ''}`}
      aria-label={post.title}
      data-revealed={post.revealed ? '' : undefined}
    >
      <PostMedia post={post} />
      <div className="hf-panel">
        {row}
        <div className="hf-head">
          <h2 className="hf-title">{post.title}</h2>
          {/* The real time is the whole job's, so on a job of several lines it has no place on one
              line's tape: it sits beside the title. His own total is the times on his lines. */}
          {multi && post.revealed && post.actualMinutes != null && <em>{hoursWords(post.actualMinutes)}</em>}
        </div>
        {multi && (
          <Lines
            parts={post.parts}
            shown={shown}
            free={post.revealed}
            times={post.parts.map((line) =>
              line.part === shown
                ? shownTime
                : (line.yourMinutes ?? (sent?.part === line.part ? sent.minutes : null)),
            )}
            onPick={setPicked}
          />
        )}
        {post.revealed ? (
          <Spread centre={rest} others={others} estimate={part.estimateMinutes} />
        ) : (
          <div className="hf-strip hf-big" aria-hidden="true">
            {!multi && (set ?? live) > 0 && timeWords(set ?? live)}
          </div>
        )}
        <QuoteTape
          label={part.title}
          minutes={rest}
          band={null}
          usual={null}
          disabled={locked || guess.isPending}
          locked={locked}
          max={Math.max(FEED_GUESS_MAX_MINUTES, rest, real ?? 0)}
          marks={[
            ...(real != null ? [{ minutes: real, kind: 'real' }] : []),
            // Handy's own estimate, printed on the tape once he has timed the line: something to
            // measure against even when nobody else has timed it.
            ...(post.revealed && part.estimateMinutes != null
              ? [{ minutes: part.estimateMinutes, kind: 'estimate' }]
              : []),
          ]}
          onLive={(minutes) => {
            if (minutes !== live) {
              buzz(4);
              tick('step');
            }
            setLive(minutes);
          }}
          onCommit={(minutes) => {
            if (locked || minutes < FEED_GUESS_MIN_MINUTES) return;
            buzz(18);
            tick('set');
            setSent({ part: part.part, minutes });
            guess.mutate({ part: part.part, minutes });
          }}
        />
        {post.revealed && (post.actualMinutes != null || unfinished) && (
          <p className="hs-sr" role="status">
            {post.yourTotalMinutes != null && `You said ${timeWords(post.yourTotalMinutes)}. `}
            {post.actualMinutes != null ? `It took ${timeWords(post.actualMinutes)}.` : 'Not finished yet.'}
          </p>
        )}
      </div>
      {comments}
    </article>
  );
}

export function HandymanFeed() {
  const client = useApiClient();
  const feed = useInfiniteQuery({
    queryKey: ['feed'],
    queryFn: ({ pageParam }) => client.get('feed', undefined, pageParam ? { before: pageParam } : undefined),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
  });
  const frame = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  // The Feed fills the screen between the top bar and the tabs, wherever those two end.
  useLayoutEffect(() => {
    const measure = () => {
      const node = frame.current;
      const tabs = node?.closest('.hs-handyman')?.querySelector('.hs-handyman-tabs');
      if (!node || !tabs) return;
      const room = tabs.getBoundingClientRect().top - node.getBoundingClientRect().top;
      if (room > 0) setHeight(Math.floor(room));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [feed.isPending]);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = feed;
  useEffect(() => {
    const node = more.current;
    if (!node || !hasNextPage || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
      },
      { root: frame.current, rootMargin: '100% 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // At the top of the Feed a pull down reads it again: an installed app has no browser to do it.
  const [pull, setPull] = useState(0);
  const pulling = useRef<{ y: number; on: boolean } | null>(null);
  const { refetch, isRefetching } = feed;
  const onTouchStart = (event: React.TouchEvent) => {
    const top = frame.current?.scrollTop ?? 0;
    pulling.current =
      top <= 0 && event.touches.length === 1 ? { y: event.touches[0]!.clientY, on: false } : null;
  };
  const onTouchMove = (event: React.TouchEvent) => {
    const start = pulling.current;
    if (!start || (frame.current?.scrollTop ?? 0) > 0) return;
    const down = event.touches[0]!.clientY - start.y;
    if (down <= 0) return;
    start.on = true;
    setPull(Math.min(1, down / PULL_PX));
  };
  const onTouchEnd = () => {
    if (pulling.current?.on && pull >= 1) {
      buzz(10);
      void refetch();
    }
    pulling.current = null;
    setPull(0);
  };

  // The Feed tab, tapped while he is here: back to the top, and read again.
  useEffect(() => {
    const again = () => {
      frame.current?.scrollTo?.({ top: 0, behavior: 'smooth' });
      void refetch();
    };
    window.addEventListener(FEED_AGAIN, again);
    return () => window.removeEventListener(FEED_AGAIN, again);
  }, [refetch]);

  if (feed.isPending)
    return (
      <div className="hf-feed" ref={frame} style={height == null ? undefined : { height }}>
        <Skeleton label="Loading the Feed" className="hf-post">
          <div className="hf-media" />
          <div className="hf-panel">
            <Bar w="70%" h={20} mt={12} />
            <Bar w="45%" h={16} />
            <Bar h={72} mt={50} />
          </div>
        </Skeleton>
      </div>
    );
  if (feed.isError)
    return (
      <Notice
        title="The Feed could not be read"
        action={<Button onClick={() => void feed.refetch()}>Try again</Button>}
      >
        Check your connection and try again.
      </Notice>
    );
  const posts = feed.data.pages.flatMap((page) => page.posts);
  if (!posts.length) return <Empty title="Nothing in the Feed yet">Finished jobs show up here.</Empty>;
  return (
    <div
      className="hf-feed"
      ref={frame}
      role="feed"
      aria-label="Feed"
      aria-busy={isRefetching || undefined}
      style={height == null ? undefined : { height }}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
    >
      {/* The pull: the Handy hand comes down with his finger and turns while the Feed is read. */}
      <span
        className={`hf-pull${isRefetching ? ' busy' : ''}${pull >= 1 ? ' ready' : ''}`}
        style={{
          transform: `translate(-50%, ${isRefetching ? 14 : Math.round(pull * 56) - 44}px) rotate(${Math.round(pull * 270)}deg)`,
          opacity: isRefetching ? 1 : pull,
        }}
        aria-hidden="true"
      >
        <img src={handyMark} alt="" />
      </span>
      {posts.map((post) => (
        <Post key={post.id} post={post} />
      ))}
      {hasNextPage && <div ref={more} className="hf-more" />}
    </div>
  );
}

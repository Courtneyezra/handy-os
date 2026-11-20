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
import { Empty, Notice } from '../ui/states';
import { Button } from '@handy-os/ui';
import { QuoteTape, tapeOffset, timeWords } from './QuoteTape';
import './quote-review.css';
import './feed.css';

type Guess = FeedPostView['totals'][number];
type FeedPages = InfiniteData<FeedView, string | null>;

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
    ...(item.posterUrl ? { poster: item.posterUrl } : {}),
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
}: {
  /** The time under the pointer. */
  centre: number;
  others: readonly Guess[];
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
  const perDot = Math.max(1, Math.ceil(peak / 7));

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

function Post({ post }: { post: FeedPostView }) {
  const client = useApiClient();
  const update = usePostUpdate();
  const queries = useQueryClient();
  const [sheet, setSheet] = useState(false);
  const [live, setLive] = useState(0);
  /** A time he has let go on, until the API has it. */
  const [sent, setSent] = useState<{ part: number; minutes: number } | null>(null);
  const [picked, setPicked] = useState<number | null>(null);

  const guess = useMutation({
    mutationFn: (body: { part: number; minutes: number }) =>
      client.post('feedGuess', { postId: post.id }, body),
    onSuccess: (answer) => {
      update(answer);
      setLive(0);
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
  const stepTo = (to: number) => setPicked(Math.min(Math.max(to, 0), post.parts.length - 1));

  return (
    <article
      className={`hf-post${post.yours ? ' hf-own' : ''}`}
      aria-label={post.title}
      data-revealed={post.revealed ? '' : undefined}
    >
      <PostMedia post={post} />
      <div className="hf-panel">
        {row}
        <h2 className="hf-title">{post.title}</h2>
        {multi && (
          // The real time is the whole job's, so on a job of several parts it has no place on one
          // part's tape: it sits here against his total. A job of one part shows both on the tape.
          <p className="hf-status">
            {post.revealed && post.actualMinutes != null && <em>{hoursWords(post.actualMinutes)}</em>}
            {post.revealed && post.yourTotalMinutes != null && <b>{hoursWords(post.yourTotalMinutes)}</b>}
          </p>
        )}
        {multi && (
          // One part at a time, in a row of fixed height, so a job of many parts takes no more room
          // than a job of two. Timing moves it on by itself; revealed, he steps through the parts.
          <div className="hf-part" role="group" aria-label="Parts">
            <button
              type="button"
              className="hf-step"
              aria-label="Previous part"
              disabled={!post.revealed || shown === 0}
              onClick={() => stepTo(shown - 1)}
            >
              ‹
            </button>
            <span className="hf-part-name">{part.title}</span>
            <span className="hf-part-of">
              {shown + 1} of {post.parts.length}
            </span>
            <b>{shownTime != null ? timeWords(shownTime) : '–'}</b>
            <button
              type="button"
              className="hf-step"
              aria-label="Next part"
              disabled={!post.revealed || shown === post.parts.length - 1}
              onClick={() => stepTo(shown + 1)}
            >
              ›
            </button>
          </div>
        )}
        {post.revealed ? (
          <Spread centre={rest} others={others} />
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
          marks={real != null ? [{ minutes: real, kind: 'real' }] : undefined}
          onLive={setLive}
          onCommit={(minutes) => {
            if (locked || minutes < FEED_GUESS_MIN_MINUTES) return;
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

  if (feed.isPending)
    return (
      <div className="hf-feed" ref={frame} style={height == null ? undefined : { height }}>
        <div className="hf-post hf-skeleton" role="status" aria-label="Loading the Feed">
          <div className="hf-media" />
          <div className="hf-panel">
            <i style={{ width: '70%', height: 20, marginTop: 12 }} />
            <i style={{ width: '45%', height: 16 }} />
            <i style={{ height: 72, marginTop: 50 }} />
          </div>
        </div>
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
      style={height == null ? undefined : { height }}
    >
      {posts.map((post) => (
        <Post key={post.id} post={post} />
      ))}
      {hasNextPage && <div ref={more} className="hf-more" />}
    </div>
  );
}

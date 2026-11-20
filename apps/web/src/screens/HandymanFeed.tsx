/**
 * The Feed: finished jobs, one to a screen. He drags the tape to how long he thinks a job took and
 * lets go; that is his time, for good. Then, in place, the others' times appear along the same tape,
 * the real time is marked on it, the comments unblur and he can react.
 *
 * A job of several parts is timed a part at a time on the one tape; the real time is the whole
 * job's, so it shows against his total. A tip from Handy has nothing to time.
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
import { Empty, Loading, Notice } from '../ui/states';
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
/** Up to this many others are shown as faces on the tape; more are shown as dots. */
const FACES = 6;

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

export function Avatar({ person, small = false }: { person: FeedPerson; small?: boolean }) {
  return (
    <span className={`hf-av${small ? ' small' : ''}${person.you ? ' you' : ''}`} aria-hidden="true">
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
 * The others' times, above the tape and in step with it: a face each while they are few, dots when
 * they are many. Anyone off the stretch on screen is counted at that edge. His own time and the real
 * time are named over the pointer and the flag.
 */
function Spread({
  centre,
  others,
  mine,
  actual,
}: {
  /** The time under the pointer. */
  centre: number;
  others: readonly Guess[];
  mine: number | null;
  actual: number | null;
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

  const realAt = actual == null ? null : at(actual);
  const realOff = realAt == null ? null : realAt < -half ? 'left' : realAt > half ? 'right' : null;
  // His time sits on the other side of the pointer from the real one, so the two never overlap.
  const realIsRight = (realAt ?? 0) >= 0;

  return (
    <div className="hf-strip" ref={strip}>
      {others.length <= FACES
        ? [...columns.entries()].flatMap(([x, column]) =>
            column.map((guess, level) => (
              <span
                key={`${x}:${level}`}
                className="hf-face"
                style={{
                  left: `calc(50% + ${x - 11}px)`,
                  bottom: Math.min(level, 1) * 24 + (level > 1 ? 6 : 0),
                }}
                title={`${guess.firstName}: ${timeWords(guess.minutes)}`}
              >
                <Avatar person={guess} small />
              </span>
            )),
          )
        : [...columns.entries()].map(([x, column]) => (
            <span
              key={x}
              className="hf-dots"
              style={{ left: `calc(50% + ${x - 3}px)`, height: Math.ceil(column.length / perDot) * 6 }}
              aria-hidden="true"
            />
          ))}
      {left > 0 && <span className="hf-edge l">‹ {left}</span>}
      {right > 0 && <span className="hf-edge r">{right} ›</span>}
      {mine != null && (
        <span
          className="hf-tag you"
          style={realIsRight ? { right: 'calc(50% + 8px)' } : { left: 'calc(50% + 8px)' }}
        >
          <span className="hs-sr">You said </span>
          {timeWords(mine)}
        </span>
      )}
      {actual != null && realAt != null && (
        <span
          className="hf-tag real"
          style={
            realOff === 'left'
              ? { left: 8 }
              : realOff === 'right'
                ? { right: 8 }
                : realIsRight
                  ? { left: `calc(50% + ${Math.max(realAt, mine != null ? 8 : -30)}px)` }
                  : { right: `calc(50% + ${Math.max(-realAt, mine != null ? 8 : -30)}px)` }
          }
        >
          {realOff === 'left' && '‹ '}
          <span className="hs-sr">It took </span>
          {timeWords(actual)}
          {realOff === 'right' && ' ›'}
        </span>
      )}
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

/** Which row of a revealed job the tape shows: one of its parts, or the whole job. */
type Shown = number | 'total';

function Post({ post }: { post: FeedPostView }) {
  const client = useApiClient();
  const update = usePostUpdate();
  const queries = useQueryClient();
  const [sheet, setSheet] = useState(false);
  const [live, setLive] = useState(0);
  /** A time he has let go on, until the API has it. */
  const [sent, setSent] = useState<{ part: number; minutes: number } | null>(null);
  const [picked, setPicked] = useState<Shown | null>(null);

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
  const from =
    post.kind === 'job' ? post.district : post.kind === 'staged' ? 'Staged by Handy' : 'From Handy';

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
  const shown: Shown = post.revealed
    ? (picked ?? (multi ? 'total' : 0))
    : (sent?.part ?? next?.part ?? post.parts.length - 1);
  const part = shown === 'total' ? null : post.parts[shown]!;
  const set = part
    ? (part.yourMinutes ?? (sent?.part === part.part ? sent.minutes : null))
    : post.yourTotalMinutes;
  // Revealed, the tape rests on his time; on a job he did himself, on the real time.
  const rest = set ?? (post.revealed ? (post.actualMinutes ?? 0) : 0);
  const others = (part ? part.guesses : post.totals).filter((person) => !person.you);
  const real = post.revealed && (shown === 'total' || !multi) ? post.actualMinutes : null;
  const locked = post.revealed || set != null;
  const brief = [
    from,
    post.yours ? 'Your job' : null,
    !post.revealed && post.timedBy > 0 ? `${post.timedBy} timed` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <article className={`hf-post${post.yours ? ' hf-own' : ''}`} aria-label={post.title}>
      <PostMedia post={post} />
      <div className="hf-panel">
        {row}
        <h2 className="hf-title">{post.title}</h2>
        <p className="hf-brief">{post.body ?? brief}</p>
        {multi && (
          <div className="hf-lines">
            {post.parts.map((line) => {
              const mine = line.yourMinutes ?? (sent?.part === line.part ? sent.minutes : null);
              const active = shown === line.part;
              const time = active && mine == null && live > 0 ? live : mine;
              return (
                <button
                  key={line.part}
                  type="button"
                  className={`hf-line${active ? ' active' : ''}`}
                  aria-current={active ? 'true' : undefined}
                  disabled={!post.revealed}
                  onClick={() => setPicked(line.part)}
                >
                  <span>{line.title}</span>
                  <b>{time != null ? timeWords(time) : '–'}</b>
                </button>
              );
            })}
            {post.revealed && (
              <button
                type="button"
                className={`hf-line total${shown === 'total' ? ' active' : ''}`}
                aria-current={shown === 'total' ? 'true' : undefined}
                onClick={() => setPicked('total')}
              >
                <span>All of it</span>
                {post.actualMinutes != null && <em>{timeWords(post.actualMinutes)}</em>}
                {post.yourTotalMinutes != null && <b>{timeWords(post.yourTotalMinutes)}</b>}
              </button>
            )}
          </div>
        )}
        {post.revealed ? (
          <Spread centre={rest} others={others} mine={set} actual={real} />
        ) : (
          <div className="hf-strip hf-big" aria-hidden="true">
            {!multi && (set ?? live) > 0 && timeWords(set ?? live)}
          </div>
        )}
        <QuoteTape
          label={part ? part.title : post.title}
          minutes={rest}
          band={null}
          usual={null}
          disabled={locked || guess.isPending}
          locked={locked}
          max={Math.max(FEED_GUESS_MAX_MINUTES, rest, real ?? 0)}
          marks={real != null ? [{ minutes: real, kind: 'real' }] : undefined}
          onLive={setLive}
          onCommit={(minutes) => {
            if (!part || locked || minutes < FEED_GUESS_MIN_MINUTES) return;
            setSent({ part: part.part, minutes });
            guess.mutate({ part: part.part, minutes });
          }}
        />
        {post.revealed && post.actualMinutes != null && (
          <p className="hs-sr" role="status">
            {post.yourTotalMinutes != null && `You said ${timeWords(post.yourTotalMinutes)}. `}
            It took {timeWords(post.actualMinutes)}.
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

  if (feed.isPending) return <Loading />;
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

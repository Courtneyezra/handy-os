/**
 * The Feed: jobs, one to a screen. He drags the tape to how long he thinks a job will take and lets
 * go; that is his time, for good. A job of several lines is timed a line at a time on the one tape.
 *
 * The moment every line has his time the tape is gone and the job reads like any post: his time,
 * the real time once the job is done, what most of the others said, the reactions and the talk. A
 * job is in the Feed from the moment it has a quote, so one he times before it is finished has no
 * real time yet. A tip from Handy has nothing to time.
 *
 * A job he can put himself forward for, or claim, is the job card instead (`feed/JobCard.tsx`): the
 * same tape and the same times, a slide to a part, with his price or his claim on the last slide.
 */
import {
  FEED_GUESS_MAX_MINUTES,
  FEED_GUESS_MIN_MINUTES,
  type FeedCommentView,
  type FeedPerson,
  type FeedPostView,
  type FeedReaction,
} from '@handy-os/contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { useApiClient } from '../api/hooks';
import { MediaStrip, type MediaItem } from '../ui/MediaStrip';
import { Bar, Skeleton } from '../ui/skeleton';
import { Empty, Notice } from '../ui/states';
import { FEED_AGAIN } from '../shell/nav';
import { chime, tick } from '../ui/tick';
import { Button } from '@handy-os/ui';
import { FeedPicksBar } from './FeedPicks';
import { tradesWords } from './handymanWords';
import { JobCard, jobToAct } from './feed/JobCard';
import { usePinchZoom } from './feed/pinch';
import { buzz, hoursWords, partName, soldMinutes, usePostUpdate } from './feed/shared';
import { QuoteTape, timeWords } from './QuoteTape';
import handyMark from '../assets/handy-mark.png';
import './quote-review.css';
import './feed.css';
import './feed/job-card.css';

/** How near the real time his own must land for the brighter chime: within this share of it. */
const CLOSE = 0.15;

/** How far down he pulls, at the top of the Feed, to read it again. */
const PULL_PX = 90;

type ReactionIcon = FeedReaction | 'useful';

const REACTIONS: readonly { kind: FeedReaction; icon: ReactionIcon; label: string }[] = [
  { kind: 'laugh', icon: 'laugh', label: 'Way off' },
  { kind: 'cowboy', icon: 'cowboy', label: 'Cowboy' },
  { kind: 'bullseye', icon: 'bullseye', label: 'Spot on' },
];
/** A tip has one reaction. It is kept as the bullseye: there is nothing to be way off about. */
const USEFUL = { kind: 'bullseye', icon: 'useful', label: 'Useful' } as const;

/** A reaction as a line drawing, in the app's own stroke: a laughing face, a cowboy hat, a target, a thumb. */
function ReactionGlyph({ icon }: { icon: ReactionIcon }) {
  return (
    <svg
      className="hf-glyph"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {icon === 'laugh' ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M7.5 10.5c.6-1.2 1.9-1.2 2.5 0M14 10.5c.6-1.2 1.9-1.2 2.5 0" />
          <path d="M7.5 13.5h9a4.5 4.5 0 0 1-9 0z" />
        </>
      ) : icon === 'cowboy' ? (
        <>
          <path d="M2 15.5c3 3 17 3 20 0" />
          <path d="M7 16.5V10c0-2.2 1.3-3.5 2.6-3.5 1 0 1.4 1 2.4 1s1.4-1 2.4-1C15.7 6.5 17 7.8 17 10v6.5" />
          <path d="M7 13h10" />
        </>
      ) : icon === 'bullseye' ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <circle cx="12" cy="12" r="5" />
          <circle cx="12" cy="12" r="1.2" fill="currentColor" />
        </>
      ) : (
        <>
          <path d="M7 11v9H4v-9z" />
          <path d="M7 11l4-7.5c1.4 0 2.5 1.1 2.5 2.5V10h4.7a2 2 0 0 1 2 2.3l-.9 5.7a2.4 2.4 0 0 1-2.3 2H7" />
        </>
      )}
    </svg>
  );
}

export function Avatar({ person }: { person: FeedPerson }) {
  return (
    <span className={`hf-av${person.you ? ' you' : ''}`} aria-hidden="true">
      {person.photoUrl ? <img src={person.photoUrl} alt="" /> : person.firstName.slice(0, 1).toUpperCase()}
    </span>
  );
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
            <ReactionGlyph icon={reaction.icon} />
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

/** The middle of what the others said. Null when nobody else has timed it. */
function middleOf(times: readonly number[]): number | null {
  if (!times.length) return null;
  const sorted = [...times].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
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
  const estimates = post.parts.map((part) => part.estimateMinutes);
  const handy = estimates.every((minutes) => minutes != null) ? soldMinutes(post.parts, estimates) : null;
  // One figure: how far over or under he was. Against the real time once there is one; until
  // then against the middle of what the others said, or Handy's own estimate.
  const middle = middleOf(others);
  const against =
    post.actualMinutes != null
      ? { minutes: post.actualMinutes, words: `it took ${hoursWords(post.actualMinutes)}` }
      : middle != null
        ? { minutes: middle, words: `the others said ${hoursWords(middle)}` }
        : handy != null
          ? { minutes: handy, words: `Handy said ${hoursWords(handy)}` }
          : null;
  const mine = post.yourTotalMinutes;
  const gap = mine != null && against ? mine - against.minutes : null;
  const near = gap != null && against != null && Math.abs(gap) <= against.minutes * CLOSE;
  return (
    <div className="hf-panel hf-settled">
      <h2 className="hf-title">{post.title}</h2>
      <p className={`hf-result${near ? ' near' : ''}`}>
        {gap != null ? (
          <>
            <b>{gap === 0 ? 'Spot on' : `${gap > 0 ? '+' : '-'}${hoursWords(Math.abs(gap))}`}</b>
            <small>{against!.words}</small>
          </>
        ) : mine != null ? (
          // Nothing to measure against yet: his own time stands alone.
          <>
            <b>{hoursWords(mine)}</b>
            <small>you are the first to time it</small>
          </>
        ) : (
          // A job he did himself: no time of his to compare, only how long it took.
          post.actualMinutes != null && (
            <>
              <b>{hoursWords(post.actualMinutes)}</b>
              <small>it took</small>
            </>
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
                <ReactionGlyph icon={reaction.icon} />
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
      <FeedPicksBar post={post} />
      {(post.actualMinutes != null || post.kind === 'job') && (
        <p className="hs-sr" role="status">
          {post.yourTotalMinutes != null && `You said ${timeWords(post.yourTotalMinutes)}. `}
          {post.actualMinutes != null ? `It took ${timeWords(post.actualMinutes)}.` : 'Not finished yet.'}
        </p>
      )}
    </div>
  );
}

/**
 * The lines of a job of several parts, in a window of fixed height. The line he is timing sits in
 * the middle; when he lets go the next one rises into its place.
 */
function Lines({
  parts,
  shown,
  times,
}: {
  parts: FeedPostView['parts'];
  shown: number;
  /** His time for each line, or the one under the pointer for the line he is on. */
  times: (number | null)[];
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = list.current;
    const node = box?.children[shown] as HTMLElement | undefined;
    if (!box || !node || typeof box.scrollTo !== 'function') return;
    box.scrollTo({ top: node.offsetTop - (box.clientHeight - node.offsetHeight) / 2, behavior: 'smooth' });
  }, [shown]);
  return (
    <div className="hf-lines" ref={list} role="group" aria-label="Lines">
      {parts.map((line, index) => (
        <p
          key={line.part}
          className={`hf-line${index === shown ? ' active' : ''}`}
          aria-current={index === shown ? 'true' : undefined}
        >
          <span>{partName(line)}</span>
          <b>{times[index] != null ? timeWords(times[index]!) : ''}</b>
        </p>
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
  /** The job card stays up while it sends and says so, though the post has already moved on. */
  const [held, setHeld] = useState(false);
  /** A time he has let go on, until the API has it. */
  const [sent, setSent] = useState<{ part: number; minutes: number } | null>(null);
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
      <article className="hf-post hf-tip" aria-label={post.title} data-post={post.id}>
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

  // A job he can price or claim is a card of its own: its parts timed a slide at a time, then sent.
  if (post.picks && (held || jobToAct(post))) return <JobCard post={post} onHold={setHeld} />;

  // Every line has his time (or it is his own job): the tape has done its work. From that moment the
  // job reads like any post.
  if (post.revealed)
    return (
      <article className="hf-post" aria-label={post.title} data-post={post.id}>
        <PostMedia post={post} />
        <Settled post={post} onOpen={() => setSheet(true)} onReact={(kind) => react.mutate(kind)} />
        {comments}
      </article>
    );

  const multi = post.parts.length > 1;
  const next = post.parts.find((part) => part.yourMinutes == null && sent?.part !== part.part);
  // The line he is on: the one just let go of while it is sent, else the first without his time.
  // Found by number: the post leaves out the option the customer passed over.
  const sending = post.parts.find((line) => line.part === sent?.part);
  const part = sending ?? next ?? post.parts.at(-1)!;
  const set = part.yourMinutes ?? (sent?.part === part.part ? sent.minutes : null);
  const locked = set != null;
  const shownTime = set ?? (live > 0 ? live : null);

  return (
    <article className="hf-post" aria-label={post.title} data-post={post.id}>
      <PostMedia post={post} />
      <div className="hf-panel">
        {row}
        <h2 className="hf-title">{post.title}</h2>
        {multi && (
          <Lines
            parts={post.parts}
            shown={post.parts.indexOf(part)}
            times={post.parts.map((line) =>
              line === part
                ? shownTime
                : (line.yourMinutes ?? (sent?.part === line.part ? sent.minutes : null)),
            )}
          />
        )}
        <div className="hf-strip hf-big" aria-hidden="true">
          {!multi && (set ?? live) > 0 && timeWords(set ?? live)}
        </div>
        <QuoteTape
          label={partName(part)}
          minutes={set ?? 0}
          band={null}
          usual={null}
          disabled={locked || guess.isPending}
          locked={locked}
          max={FEED_GUESS_MAX_MINUTES}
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
        <FeedPicksBar post={post} />
      </div>
      {comments}
    </article>
  );
}

/**
 * The Feed is his inbox (the founder, 24 Nov 2026): only jobs he can price or claim, and one leaves
 * when he has. The posts of finished jobs, timed for the guessing, and Handy's tips are parked until
 * jobs are flowing; `Post` still draws them when this is false.
 */
const INBOX_ONLY = true;

/** A job he can act on, kept on screen while its send plays even once the Feed says it has gone. */
function OpenJob({ post }: { post: FeedPostView }) {
  const [held, setHeld] = useState(false);
  if (!post.picks || !(held || jobToAct(post))) return null;
  return <JobCard post={post} onHold={setHeld} />;
}

/** What stands between him and the jobs on the Feed he cannot take, read from the posts themselves. */
export function hiddenFrom(posts: readonly FeedPostView[]) {
  const hidden = posts.flatMap((post) =>
    post.picks?.why === 'not_eligible' && post.picks.notEligible ? [post.picks.notEligible] : [],
  );
  const setUp = hidden.find((item) => item.reason === 'not_approved' || item.reason === 'not_insured');
  const byTrade = hidden.filter((item) => item.reason === 'trade');
  return {
    setUp: setUp?.reason ?? null,
    tradeJobs: byTrade.length,
    trades: [...new Set(byTrade.flatMap((item) => item.trades))],
    areaJobs: hidden.filter((item) => item.reason === 'area').length,
  };
}

/**
 * Nothing left to price or claim. It says why (the founder, 24 Nov 2026): a handyman Handy has not
 * approved or has no insurance on record for is told so, never that he is up to date; one who is set
 * up is told how many jobs want a trade he is not matched on, and asked to open more of them.
 */
function Waiting({ posts }: { posts: readonly FeedPostView[] }) {
  const { setUp, tradeJobs, trades, areaJobs } = hiddenFrom(posts);
  const jobs = (n: number) => `${n} ${n === 1 ? 'job' : 'jobs'}`;
  return (
    <section
      className="hf-post hf-waiting"
      aria-label={setUp ? 'Not set up for jobs yet' : 'Waiting for jobs'}
    >
      <div className={`hf-radar${setUp ? ' still' : ''}`} aria-hidden="true">
        <i />
        <i />
        <i />
        <img src={handyMark} alt="" />
      </div>
      {setUp ? (
        <>
          <h2>You cannot take jobs yet</h2>
          <p>
            {setUp === 'not_approved'
              ? 'Handy has not approved your account yet. Jobs show here as soon as it has.'
              : 'Handy needs your insurance details. Jobs show here as soon as they are on record.'}
          </p>
          <Link href="/messages" className="hf-waiting-go">
            Message Handy
          </Link>
        </>
      ) : (
        <>
          <h2>{tradeJobs > 0 ? 'Nothing for your trades right now' : 'You are up to date'}</h2>
          {tradeJobs > 0 ? (
            <>
              <p>
                <b>{jobs(tradeJobs)}</b> on the Feed {tradeJobs === 1 ? 'needs a trade' : 'need trades'} you
                are not set up for: {tradesWords(trades)}.
              </p>
              <Link href="/messages" className="hf-waiting-go">
                Ask Handy to add a trade
              </Link>
            </>
          ) : (
            <p>New jobs land here. We will message you when one fits.</p>
          )}
          {areaJobs > 0 && <p className="hf-waiting-note">{jobs(areaJobs)} outside your area.</p>}
        </>
      )}
    </section>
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
  // He asked for it, by a pull or a tap on the Feed tab: the Handy mark comes down and bounces until the
  // Feed is read. A reading the app makes by itself shows nothing: the cards simply become what is true.
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!isRefetching) setAsked(false);
  }, [isRefetching]);
  const again = () => {
    setAsked(true);
    void refetch();
  };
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
      again();
    }
    pulling.current = null;
    setPull(0);
  };

  // An alert's link (`/feed?post=<id>`) opens the Feed at that job's post, once, when it is loaded.
  const opened = useRef(false);
  const loaded = feed.data?.pages.length ?? 0;
  useEffect(() => {
    if (opened.current || !loaded) return;
    const wanted = new URLSearchParams(window.location.search).get('post');
    if (!wanted || !/^[0-9a-f-]{36}$/i.test(wanted)) return;
    const node = frame.current?.querySelector<HTMLElement>(`[data-post="${wanted}"]`);
    if (!node) return;
    opened.current = true;
    node.scrollIntoView?.({ block: 'start' });
  }, [loaded]);

  // The Feed tab, tapped while he is here: back to the top, and read again.
  useEffect(() => {
    const tapped = () => {
      frame.current?.scrollTo?.({ top: 0, behavior: 'smooth' });
      setAsked(true);
      void refetch();
    };
    window.addEventListener(FEED_AGAIN, tapped);
    return () => window.removeEventListener(FEED_AGAIN, tapped);
  }, [refetch]);

  if (feed.isPending)
    return (
      <div className="hf-feed" ref={frame} style={height == null ? undefined : { height }}>
        {/* The job card's own shape: the picture edge to edge, and the sheet over its foot. */}
        <Skeleton label="Loading the Feed" className="hf-post fj">
          <div className="fj-stage">
            <div className="fj-media" />
            <section className="fj-sheet" data-state="rest">
              <span className="fj-skel-grab" />
              <div className="fj-slide">
                <div className="fj-body">
                  <Bar w="64%" h={24} mt={14} />
                  <Bar w={52} h={20} r={999} mt={8} />
                  <Bar w="72%" h={30} mt={14} />
                  <Bar w="56%" h={16} mt={8} />
                </div>
              </div>
            </section>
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
  if (!INBOX_ONLY && !posts.length)
    return <Empty title="Nothing in the Feed yet">Finished jobs show up here.</Empty>;
  const waiting = INBOX_ONLY && !hasNextPage && !posts.some((post) => post.picks && jobToAct(post));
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
      {/* The pull: the Handy mark comes down with his finger, and bounces while the Feed is read (the
          founder, 24 Nov 2026). */}
      <span
        className={`hf-pull${asked && isRefetching ? ' busy' : ''}${pull >= 1 ? ' ready' : ''}`}
        style={{
          transform: `translate(-50%, ${asked && isRefetching ? 16 : Math.round(pull * 60) - 46}px) scale(${
            asked && isRefetching ? 1 : 0.7 + pull * 0.3
          })`,
          opacity: asked && isRefetching ? 1 : pull,
        }}
        aria-hidden="true"
      >
        <b>
          <img src={handyMark} alt="" />
        </b>
      </span>
      {posts.map((post) =>
        INBOX_ONLY ? <OpenJob key={post.id} post={post} /> : <Post key={post.id} post={post} />,
      )}
      {waiting && <Waiting posts={posts} />}
      {hasNextPage && <div ref={more} className="hf-more" />}
    </div>
  );
}

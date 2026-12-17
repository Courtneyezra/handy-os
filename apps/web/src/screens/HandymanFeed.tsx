/**
 * The Feed: his jobs, one to a screen, each the job card (`feed/JobCard.tsx`). It carries a job a
 * payment has just booked to him ("Booked for you"), the paid jobs up for grabs and his flexible
 * jobs he could do sooner, and nothing to price or time (the captain, December 2026). With none, it
 * says he is up to date.
 */
import type { FeedPostView } from '@handy-os/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useApiClient } from '../api/hooks';
import { useNow } from '../lib/clock';
import { Bar, Skeleton } from '../ui/skeleton';
import { Notice } from '../ui/states';
import { FEED_AGAIN } from '../shell/nav';
import { Button } from '@handy-os/ui';
import { tradesWords } from './handymanWords';
import { JobCard, jobToAct } from './feed/JobCard';
import { buzz } from './feed/shared';
import handyMark from '../assets/handy-mark.png';
import './feed.css';
import './feed/job-card.css';

/** How far down he pulls, at the top of the Feed, to read it again. */
const PULL_PX = 90;

/** A job on his Feed, kept on screen while its claim plays even once the Feed says it has gone. */
function OpenJob({ post, now }: { post: FeedPostView; now: Date }) {
  const [held, setHeld] = useState(false);
  if (!post.picks || !(held || jobToAct(post, now))) return null;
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
 * Nothing booked for him and nothing up for grabs. It says why (the founder, 24 Nov 2026): a handyman Handy has not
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
            <p>We will message you when a job is booked for you or up for grabs.</p>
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
  // A booked job leaves when his time to hand it back passes, with the Feed left open.
  const now = useNow(1000);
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
  const waiting = !hasNextPage && !posts.some((post) => jobToAct(post, now));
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
      {posts.map((post) => (
        <OpenJob key={post.id} post={post} now={now} />
      ))}
      {waiting && <Waiting posts={posts} />}
      {hasNextPage && <div ref={more} className="hf-more" />}
    </div>
  );
}

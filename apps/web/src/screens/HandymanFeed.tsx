/**
 * The Feed: his jobs, one to a screen, each the job card (`feed/JobCard.tsx`). It carries a job a
 * payment has just booked to him ("Booked for you"), the paid jobs up for grabs and his flexible
 * jobs he could do sooner, and nothing to price or time (the captain, December 2026). A paid tree job
 * Ben has yet to place shows as a read-only note with no media and no action. With none, it says he is
 * up to date.
 */
import type { FeedPostView } from '@handy-os/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useApiClient } from '../api/hooks';
import { useNow } from '../lib/clock';
import { Bar, Skeleton } from '../ui/skeleton';
import { Notice } from '../ui/states';
import { FEED_AGAIN } from '../shell/nav';
import { Button } from '@handy-os/ui';
import { JobCard, jobToAct } from './feed/JobCard';
import { buzz } from './feed/shared';
import handyMark from '../assets/handy-mark.png';
import './feed.css';

/** How far down he pulls, at the top of the Feed, to read it again. */
const PULL_PX = 90;

/**
 * A paid job nobody may claim: tree work, which Ben places with the tree team himself. The Feed sends it
 * with no action and no customer media, so he sees only that it exists and is not his to take.
 */
const awaitingPlacing = (post: FeedPostView): boolean =>
  post.kind === 'job' && post.picks?.state === 'claimable' && post.picks.action === 'none';

function PlacedByBen({ post }: { post: FeedPostView }) {
  return (
    <section className="hf-post hf-waiting" aria-label={`${post.title}, waiting to be placed`}>
      <h2>{post.title}</h2>
      {post.district && <p>{post.district}</p>}
      <p>Ben places this job with the tree team. There is nothing for you to do on it here.</p>
    </section>
  );
}

/** A job on his Feed, kept on screen while its claim plays even once the Feed says it has gone. */
function OpenJob({ post, now }: { post: FeedPostView; now: Date }) {
  const [held, setHeld] = useState(false);
  if (awaitingPlacing(post)) return <PlacedByBen post={post} />;
  if (!post.picks || !(held || jobToAct(post, now))) return null;
  return <JobCard post={post} onHold={setHeld} />;
}

/** Nothing booked for him and nothing up for grabs: he is up to date, and the next job comes to him. */
function Waiting() {
  return (
    <section className="hf-post hf-waiting" aria-label="Waiting for jobs">
      <div className="hf-radar" aria-hidden="true">
        <i />
        <i />
        <i />
        <img src={handyMark} alt="" />
      </div>
      <h2>You are up to date</h2>
      <p>We will message you when a job is booked for you or up for grabs.</p>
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
  const waiting = !hasNextPage && !posts.some((post) => jobToAct(post, now) || awaitingPlacing(post));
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
        <OpenJob key={post.id} post={post} now={now} />
      ))}
      {waiting && <Waiting />}
      {hasNextPage && <div ref={more} className="hf-more" />}
    </div>
  );
}

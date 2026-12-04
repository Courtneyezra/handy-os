/**
 * Ben's side of the handymen's Feed: what is posted, and taking any post down. Jobs post themselves
 * once they have a quote. Posting tips and staged jobs is parked (the founder, 24 Nov 2026), so
 * there is no form for them.
 */
import type { FeedPostView } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiClient } from '../api/hooks';
import { Muted, PageTitle, Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';
import { timeWords } from './QuoteTape';

const KIND: Record<FeedPostView['kind'], string> = {
  job: 'Job',
  tip: 'Tip',
  staged: 'Staged job',
  past: 'Past job',
};
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' });

function PostRow({ post }: { post: FeedPostView }) {
  const client = useApiClient();
  const queries = useQueryClient();
  const [asking, setAsking] = useState(false);
  const takeDown = useMutation({
    mutationFn: () => client.post('deskFeedTakeDown', { postId: post.id }, {}),
    onSuccess: () => queries.invalidateQueries({ queryKey: ['feed'] }),
  });
  const facts = [
    KIND[post.kind],
    post.district,
    day.format(new Date(post.postedAt)),
    post.actualMinutes != null
      ? `took ${timeWords(post.actualMinutes).toLowerCase()}`
      : post.kind === 'job'
        ? 'not finished yet'
        : null,
  ].filter(Boolean);
  return (
    <li className="hs-card hs-stack" aria-label={post.title}>
      <b>{post.title}</b>
      <Muted>{facts.join(' · ')}</Muted>
      {post.body && <p style={{ margin: 0 }}>{post.body}</p>}
      {asking ? (
        <div className="hs-row" style={{ gap: 8 }}>
          <Button block={false} size="sm" disabled={takeDown.isPending} onClick={() => takeDown.mutate()}>
            Take it down
          </Button>
          <Button block={false} size="sm" variant="ghost" onClick={() => setAsking(false)}>
            Keep it
          </Button>
        </div>
      ) : (
        <div>
          <Button block={false} size="sm" variant="ghost" onClick={() => setAsking(true)}>
            Take down
          </Button>
        </div>
      )}
      {takeDown.isError && <p role="alert">That did not work. Try again.</p>}
    </li>
  );
}

export function DeskFeed() {
  const client = useApiClient();
  // The desk's read, kept apart from a handyman's Feed under the same key prefix so one refresh does both.
  const feed = useQuery({
    queryKey: ['feed', 'desk'],
    queryFn: () => client.get('feed', undefined, { limit: '20' }),
  });
  return (
    <>
      <DeskTabs />
      <PageTitle
        title="Feed"
        about="Jobs post themselves once they have a quote. A handyman sees one when it is booked for him or up for grabs."
      />
      <Section title="In the Feed now">
        {feed.isPending ? (
          <Loading label="Loading the Feed" />
        ) : feed.isError ? (
          <Failed what="the Feed" onRetry={() => void feed.refetch()} />
        ) : feed.data.posts.length ? (
          <ul className="hs-stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {feed.data.posts.map((post) => (
              <PostRow key={post.id} post={post} />
            ))}
          </ul>
        ) : (
          <Empty title="Nothing in the Feed yet" />
        )}
      </Section>
    </>
  );
}

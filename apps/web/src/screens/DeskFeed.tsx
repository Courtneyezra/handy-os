/**
 * Ben's side of the handymen's Feed: write a tip, post a job Handy staged with the time it really
 * took, and take any post down. Jobs post themselves once they have a quote; nothing here posts one.
 */
import {
  FEED_GUESS_MAX_MINUTES,
  FEED_GUESS_STEP_MINUTES,
  type DeskFeedPostRequest,
  type FeedPostView,
} from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { refusalOf, useApiClient } from '../api/hooks';
import { uploadFeedMedia } from '../lib/files';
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
const MAX_FILES = 6;
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' });

function NewPost() {
  const client = useApiClient();
  const queries = useQueryClient();
  const [kind, setKind] = useState<'tip' | 'staged'>('tip');
  const [title, setTitle] = useState('');
  const [words, setWords] = useState('');
  const [hours, setHours] = useState(1);
  const [quarter, setQuarter] = useState(0);
  const [files, setFiles] = useState<File[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const minutes = hours * 60 + quarter;
  const post = useMutation({
    mutationFn: async () => {
      const media: string[] = [];
      for (const file of files) media.push(await uploadFeedMedia(client, file));
      const request: DeskFeedPostRequest =
        kind === 'tip'
          ? { kind, title: title.trim(), body: words.trim(), media }
          : { kind, title: title.trim(), body: words.trim() || null, actualMinutes: minutes, media };
      return client.post('deskFeedPost', {}, request);
    },
    onSuccess: () => {
      setTitle('');
      setWords('');
      setFiles([]);
      if (picker.current) picker.current.value = '';
      return queries.invalidateQueries({ queryKey: ['feed'] });
    },
  });
  const ready =
    title.trim().length > 0 &&
    files.length <= MAX_FILES &&
    (kind === 'tip'
      ? words.trim().length > 0
      : files.length > 0 && minutes >= FEED_GUESS_STEP_MINUTES && minutes <= FEED_GUESS_MAX_MINUTES);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready && !post.isPending) post.mutate();
  };
  return (
    <form className="hs-stack" onSubmit={submit} aria-label="Post to the Feed">
      <fieldset className="hs-row" style={{ border: 0, padding: 0, margin: 0, gap: 16 }}>
        <legend className="hs-sr">What to post</legend>
        {(
          [
            ['tip', 'A tip'],
            ['staged', 'A staged job'],
          ] as const
        ).map(([value, label]) => (
          <label key={value}>
            <input type="radio" name="feed-kind" checked={kind === value} onChange={() => setKind(value)} />{' '}
            {label}
          </label>
        ))}
      </fieldset>
      <label className="hs-stack">
        <span>{kind === 'tip' ? 'Title' : 'The job'}</span>
        <input
          className="hs-field"
          value={title}
          maxLength={120}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <label className="hs-stack">
        <span>{kind === 'tip' ? 'The tip' : 'A note (optional)'}</span>
        <textarea
          className="hs-field"
          rows={3}
          value={words}
          maxLength={1000}
          onChange={(event) => setWords(event.target.value)}
        />
      </label>
      {kind === 'staged' && (
        <div className="hs-row" style={{ gap: 12, alignItems: 'end' }}>
          <label className="hs-stack">
            <span>It took: hours</span>
            <select
              className="hs-field"
              value={hours}
              onChange={(event) => setHours(Number(event.target.value))}
            >
              {Array.from({ length: 25 }, (_, n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label className="hs-stack">
            <span>minutes</span>
            <select
              className="hs-field"
              value={quarter}
              onChange={(event) => setQuarter(Number(event.target.value))}
            >
              {[0, 15, 30, 45].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <label className="hs-stack">
        <span>{kind === 'tip' ? 'Photos or videos (optional)' : 'Photos or videos of the job'}</span>
        <input
          ref={picker}
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime"
          onChange={(event) => setFiles([...(event.target.files ?? [])])}
        />
      </label>
      {files.length > MAX_FILES && <p role="alert">Six files at most.</p>}
      <Muted>Only Handy’s own photos and videos. Never a customer’s.</Muted>
      <div>
        <Button type="submit" block={false} disabled={!ready || post.isPending}>
          {post.isPending ? 'Posting' : 'Post to the Feed'}
        </Button>
      </div>
      {post.isError && (
        <p role="alert">
          {refusalOf(post.error) === 'not_uploaded' || refusalOf(post.error) === 'invalid'
            ? 'A file could not be used. Photos (JPEG, PNG, WebP) and MP4 or MOV videos only.'
            : 'That did not post. Try again.'}
        </p>
      )}
      {post.isSuccess && <p role="status">Posted.</p>}
    </form>
  );
}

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
    post.parts.length ? `${post.timedBy} timed` : null,
    `${post.commentCount} ${post.commentCount === 1 ? 'comment' : 'comments'}`,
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
        about="What the handymen see between jobs. Jobs post themselves once they have a quote."
      />
      <Section title="Post for Handy">
        <NewPost />
      </Section>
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

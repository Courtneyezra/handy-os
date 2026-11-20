/**
 * The handyman's existing job conversations; unsupported team and held-message paths stay hidden.
 * A customer whose quote is drafted and waiting for him carries the way into the quote check.
 */
import type { HandymanConversation } from '@handy-os/contracts';
import { Avatar, OutlineIcon, WorkGroup } from '@handy-os/ui';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { PageTitle } from '../ui/chrome';
import { InboxSkeleton } from '../ui/skeleton';
import { Empty, Failed } from '../ui/states';

function timeWords(at: string, now: Date): string {
  const date = new Date(at);
  const today = now.toLocaleDateString('en-GB', { timeZone: 'Europe/London' });
  return date.toLocaleDateString('en-GB', { timeZone: 'Europe/London' }) === today
    ? date.toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short' });
}

function Conversation({ row, now }: { row: HandymanConversation; now: Date }) {
  const initials = row.customerName
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .slice(0, 2);
  const last = row.lastMessage;
  const preview = last.body || (last.unopened?.length ? 'Attachment unavailable here' : 'Message');
  return (
    <li>
      <Link
        href={`/jobs/${row.jobId}/messages?from=messages`}
        className={`hs-inbox-row${row.needsReply ? ' needs-reply' : ''}`}
      >
        <span className="hs-inbox-picture">
          {row.photoUrl ? <img src={row.photoUrl} alt="" /> : <Avatar initials={initials} size={52} />}
        </span>
        <span className="hs-inbox-main">
          <span className="hs-inbox-top">
            <b>{row.customerName}</b>
            <time dateTime={last.at}>{timeWords(last.at, now)}</time>
          </span>
          <span className="hs-inbox-job">{[row.title, row.area].filter(Boolean).join(' · ')}</span>
          <span className="hs-inbox-last">
            {last.from === 'handyman' ? 'You: ' : last.from === 'desk' ? 'Handy: ' : ''}
            {last.status === 'pending' ? 'Sending · ' : ''}
            {preview}
          </span>
        </span>
        {row.needsReply && <span className="hs-inbox-dot" aria-label="Needs a reply" />}
      </Link>
      {row.quoteToCheck && (
        <Link href={`/jobs/${row.jobId}`} className="hq-drafted compact">
          <span>Your quote to {row.customerName} is drafted</span>
          Open quote
          <OutlineIcon>
            <path d="M9 6l6 6-6 6" />
          </OutlineIcon>
        </Link>
      )}
    </li>
  );
}

export function HandymanMessages() {
  const inbox = useRoute('handymanInbox', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const now = useNow();
  if (inbox.isPending)
    return (
      <div className="hs-stack">
        <PageTitle title="Messages" about="All through the Handy number" />
        <InboxSkeleton />
      </div>
    );
  if (inbox.isError) return <Failed what="your messages" onRetry={() => void inbox.refetch()} />;
  const needs = inbox.data.conversations.filter((row) => row.needsReply);
  const rest = inbox.data.conversations.filter((row) => !row.needsReply);
  return (
    <div className="hs-stack">
      <PageTitle
        title="Messages"
        about={
          needs.length
            ? `${needs.length} ${needs.length === 1 ? 'needs' : 'need'} a reply · all through the Handy number`
            : 'All through the Handy number'
        }
      />
      {!inbox.data.conversations.length ? (
        <Empty title="No conversations yet">Your job conversations will appear here.</Empty>
      ) : (
        <>
          {needs.length > 0 && (
            <WorkGroup title="Needs a reply" count={needs.length} hot>
              <ul className="hs-inbox-list">
                {needs.map((row) => (
                  <Conversation key={row.jobId} row={row} now={now} />
                ))}
              </ul>
            </WorkGroup>
          )}
          {rest.length > 0 && (
            <WorkGroup title="Everything else" count={rest.length}>
              <ul className="hs-inbox-list">
                {rest.map((row) => (
                  <Conversation key={row.jobId} row={row} now={now} />
                ))}
              </ul>
            </WorkGroup>
          )}
        </>
      )}
    </div>
  );
}

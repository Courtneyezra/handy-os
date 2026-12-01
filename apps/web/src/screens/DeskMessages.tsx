/**
 * Ben's Messages inbox: every current customer conversation in one list, newest activity first, and
 * the thread he picks open beside it on a laptop (on a phone the list, then the thread). A row says
 * who it is with, the job in a few words, the last message and who sent it, and whether the customer
 * is waiting on us. It reads `deskMessages` and `deskThread` and decides nothing itself: the one
 * action is the thread's existing take over and release.
 */
import type { Channel, DeskMessagesRow, MessageSender } from '@handy-os/contracts';
import { Chip, Message } from '@handy-os/ui';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { spanLabel, STAGE_LABELS, timeLabel } from '../lib/format';
import { PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { ConversationWhy } from './ConversationThread';
import { DeskTabs } from './DeskTabs';
import { jobHref } from './HandymanWork';
import { ThreadControl } from './ThreadControl';
import './desk-messages.css';

const CHANNEL_LABELS: Record<Channel, string> = {
  whatsapp: 'WhatsApp',
  sms: 'SMS',
  email: 'Email',
  form: 'Web form',
  call: 'Call',
};

const firstName = (name: string) => name.split(/\s+/)[0] ?? name;

/** Who a message reads as, in a word or a first name. */
function senderWords(from: MessageSender | undefined, fromName: string | null | undefined, customer: string) {
  if (from === 'customer') return firstName(customer);
  if (from === 'ai') return 'Handy AI';
  if (from === 'handyman') return fromName ? firstName(fromName) : 'Handyman';
  if (from === 'staff') return fromName ? firstName(fromName) : 'Staff';
  return 'Handy';
}

/** The job in a few words: what it is, how far it has got, and who has it when that is not the desk. */
function jobWords(row: DeskMessagesRow): string {
  return [
    row.title ?? 'New enquiry',
    row.stage && row.title ? STAGE_LABELS[row.stage] : null,
    row.holder === 'handyman' && row.holderName ? `With ${firstName(row.holderName)}` : null,
    row.holder === 'person'
      ? `${row.holderName ? firstName(row.holderName) : 'A person'} has the thread`
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function previewWords(row: DeskMessagesRow): string {
  const who = senderWords(row.last.from, row.last.fromName, row.customerName);
  const words = row.last.channel === 'call' ? 'Phone call' : row.last.body || 'Photo or attachment';
  return `${who}: ${words}`;
}

const ago = (iso: string, now: Date): string => {
  const span = spanLabel(new Date(iso), now);
  return span === 'now' ? 'just now' : `${span} ago`;
};

/** How long she has waited; a message that has only just landed says so. */
const waitingWords = (since: string, now: Date): string => {
  const span = spanLabel(new Date(since), now);
  return span === 'now' ? 'Just in' : `Waiting ${span}`;
};

function Row({ row, now, open }: { row: DeskMessagesRow; now: Date; open: boolean }) {
  return (
    <li>
      <Link
        href={`/desk/messages/${row.conversationId}`}
        className={`dm-row${row.waitingSince ? ' dm-waiting' : ''}`}
        aria-current={open ? 'true' : undefined}
      >
        <span className="dm-top">
          <b>{row.customerName}</b>
          {row.waitingSince && <Chip tone="a">{waitingWords(row.waitingSince, now)}</Chip>}
          <span className="dm-meta">{ago(row.last.at, now)}</span>
        </span>
        <span className="dm-job">
          {jobWords(row)} · {CHANNEL_LABELS[row.last.channel]}
        </span>
        <span className="dm-last">{previewWords(row)}</span>
      </Link>
    </li>
  );
}

function Thread({
  conversationId,
  row,
  now,
}: {
  conversationId: string;
  row: DeskMessagesRow | undefined;
  now: Date;
}) {
  const thread = useRoute('deskThread', { conversationId }, { refetchInterval: LIVE_REFRESH_MS });
  const foot = useRef<HTMLDivElement>(null);
  const count = thread.data?.messages.length ?? 0;
  // The newest message is what he came for: start at the foot, and stay there as more arrive.
  useEffect(() => {
    const box = foot.current?.parentElement;
    if (box) box.scrollTop = box.scrollHeight;
  }, [conversationId, count]);
  const customer = row?.customerName ?? 'Customer';
  const jobId = row?.jobId ?? thread.data?.jobId ?? null;
  return (
    <>
      <Link href="/desk/messages" className="dm-back">
        All messages
      </Link>
      <header className="dm-head">
        <div>
          <h2>{row ? row.customerName : 'Conversation'}</h2>
          {row && <p className="hs-tiny hs-mut">{jobWords(row)}</p>}
        </div>
        {jobId && (
          <Link href={jobHref(jobId)} className="dm-job-link">
            Open the job
          </Link>
        )}
      </header>
      {thread.isPending ? (
        <Loading label="Loading the conversation" />
      ) : thread.isError ? (
        <Failed what="the conversation" onRetry={() => void thread.refetch()} />
      ) : (
        <>
          <div className="dm-messages" role="log" aria-label={`Messages with ${customer}`}>
            {thread.data.messages.length === 0 && <p className="hs-tiny hs-mut">No messages yet.</p>}
            {thread.data.messages.map((message) => {
              const from = message.from ?? (message.direction === 'inbound' ? 'customer' : undefined);
              return (
                <Message
                  key={message.id}
                  from={from === 'customer' ? 'them' : from === 'handyman' || from === 'staff' ? 'me' : 'ai'}
                  meta={[
                    senderWords(from, message.fromName, customer),
                    timeLabel(message.at, now),
                    message.channel && message.channel !== 'whatsapp'
                      ? CHANNEL_LABELS[message.channel]
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                >
                  {message.body}
                </Message>
              );
            })}
            <div ref={foot} />
          </div>
          <ThreadControl conversationId={conversationId} compact />
          {thread.data.why && <ConversationWhy why={thread.data.why} />}
        </>
      )}
    </>
  );
}

export function DeskMessages({ conversationId }: { conversationId?: string }) {
  const inbox = useRoute('deskMessages', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const now = useNow();
  const [only, setOnly] = useState<'all' | 'waiting'>('all');

  if (inbox.isPending) return <Loading label="Loading the messages" />;
  if (inbox.isError) return <Failed what="the messages" onRetry={() => void inbox.refetch()} />;
  const { rows } = inbox.data;
  // Whoever has waited longest is first among the waiting; the full list stays newest first.
  const waiting = rows
    .filter((row) => row.waitingSince)
    .sort((a, b) => a.waitingSince!.localeCompare(b.waitingSince!));
  const shown = only === 'waiting' ? waiting : rows;
  const filters = [
    { key: 'all', label: `All ${rows.length}` },
    { key: 'waiting', label: `Waiting on us ${waiting.length}` },
  ] as const;

  return (
    <div className={`hs-stack hs-span dm${conversationId ? ' dm-reading' : ''}`}>
      <DeskTabs />
      <PageTitle
        title="Messages"
        about="Every customer conversation on an open job or a new enquiry, with a message in the last 14 days."
      />
      <div className="dm-panes">
        <section className="dm-list" aria-label="Conversations">
          <div className="dm-filters" role="group" aria-label="Show">
            {filters.map((filter) => (
              <button
                key={filter.key}
                type="button"
                className="dm-filter"
                aria-pressed={only === filter.key}
                onClick={() => setOnly(filter.key)}
              >
                {filter.label}
              </button>
            ))}
          </div>
          {shown.length ? (
            <ul>
              {shown.map((row) => (
                <Row
                  key={row.conversationId}
                  row={row}
                  now={now}
                  open={row.conversationId === conversationId}
                />
              ))}
            </ul>
          ) : only === 'waiting' ? (
            <Empty title="Nobody is waiting on us">Every customer has had the last word from us.</Empty>
          ) : (
            <Empty title="No current conversations">
              A customer's conversation appears here as soon as they write.
            </Empty>
          )}
        </section>
        <section className="dm-thread" aria-label="Conversation">
          {conversationId ? (
            <Thread
              conversationId={conversationId}
              row={rows.find((row) => row.conversationId === conversationId)}
              now={now}
            />
          ) : (
            <p className="dm-pick hs-mut">Pick a conversation to read it here.</p>
          )}
        </section>
      </div>
    </div>
  );
}

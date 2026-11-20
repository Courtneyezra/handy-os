/**
 * Ben's one screen. Three lanes, read left to right:
 *
 *   1. Needs you: what waits on him, in order: customers waiting on a reply, calls to make or write
 *      up, jobs nobody can take, then the rest. Cards about the same job fold into one.
 *   2. Moving on its own: every customer conversation in play, newest activity first: new
 *      enquiries, chats, quotes drafted, sent, opened or accepted, and who is answering each.
 *   3. Team this week: each handyman's week in the handyman app's colours, his calendar opening in
 *      place to change his days.
 *
 * It reads `deskExceptions`, `deskHome` and `deskLive` and decides nothing itself: every button is an action the
 * API already offers, through the card that carries it (`ExceptionCard`).
 */
import type {
  DeskHomeView,
  DeskLiveRow,
  ExceptionItem,
  HomeHandyman,
  HomeProposal,
  LiveStage,
} from '@handy-os/contracts';
import { routeOpenTo } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, usePost, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { longDateLabel, plural, spanLabel, wholePoundsLabel, wordsOf } from '../lib/format';
import { Failed, Loading } from '../ui/states';
import { DeskDiary } from './DeskAvailability';
import {
  CALL_CARDS,
  EXCEPTION_KIND_WORDS,
  ExceptionCard,
  OpeningInvoices,
  SettingsToCosign,
} from './DeskExceptions';
import { DeskTabs } from './DeskTabs';
import './desk-overview.css';

/** The order Ben works in. */
type Group = 'reply' | 'call' | 'nobody' | 'other';
const GROUP_WORDS: Record<Group, string> = {
  reply: 'Customers waiting on a reply',
  call: 'Calls to make or write up',
  nobody: 'Jobs nobody can take',
  other: 'Everything else',
};
const GROUP_ORDER: readonly Group[] = ['reply', 'call', 'nobody', 'other'];

const CALL_REASONS = new Set([...Object.keys(CALL_CARDS), 'call_back_now', 'call_task', 'callback_booked']);

function groupOf(item: ExceptionItem): Group {
  if (item.kind === 'unassigned') return 'nobody';
  if (item.kind === 'call_to_reconcile') return 'call';
  if (item.kind === 'held') {
    if (item.callTask || CALL_REASONS.has(item.reason)) return 'call';
    if (item.reason === 'accepted_offer_review') return 'nobody';
    if (item.turnId || item.recovery || item.quoteWait) return 'reply';
  }
  if (item.kind === 'message_unsent' || item.kind === 'escalation' || item.kind === 'complaint')
    return 'reply';
  return 'other';
}

/** A short tag for a card: what kind of thing it is. */
function tagOf(item: ExceptionItem): string {
  const group = groupOf(item);
  if (group === 'call') return 'Call';
  if (group === 'reply' && item.kind === 'held') return 'Customer waiting';
  if (item.kind === 'held') return wordsOf(item.reason);
  return EXCEPTION_KIND_WORDS[item.kind].label;
}

/** The job a card is about, or the customer when there is no job yet: cards about it fold into one. */
const subjectOf = (item: ExceptionItem): string =>
  item.job?.jobId ?? item.conversationId ?? `card:${item.id}`;

interface Stack {
  key: string;
  /** The newest card first: it is the one to act on. */
  items: ExceptionItem[];
}

/** The queue as stacks, one per job, in the order Ben works in and the API's order within that. */
export function stacksOf(items: readonly ExceptionItem[]): Record<Group, Stack[]> {
  const out: Record<Group, Stack[]> = { reply: [], call: [], nobody: [], other: [] };
  const seen = new Map<string, Stack>();
  for (const item of items) {
    const key = subjectOf(item);
    const held = seen.get(key);
    if (held) {
      held.items.push(item);
      continue;
    }
    const stack = { key, items: [item] };
    seen.set(key, stack);
    out[groupOf(item)].push(stack);
  }
  for (const group of GROUP_ORDER)
    for (const stack of out[group]) stack.items.sort((a, b) => Date.parse(b.since) - Date.parse(a.since));
  return out;
}

function StackRow({
  stack,
  now,
  canManage,
  refundLimitPence,
}: {
  stack: Stack;
  now: Date;
  canManage: boolean;
  refundLimitPence?: number;
}) {
  const [open, setOpen] = useState(false);
  const [first, ...older] = stack.items;
  if (!first) return null;
  const title = first.job?.title ?? first.customerName;
  return (
    <li className={`dv-card${open ? ' dv-open' : ''}`}>
      <button type="button" className="dv-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="dv-row-main">
          <span className="dv-tag">{tagOf(first)}</span>
          <b>{title}</b>
          <small>
            {[
              first.customerName !== title ? first.customerName : null,
              first.job?.area,
              `${spanLabel(new Date(first.since), now)} ago`,
              older.length ? `+${plural(older.length, 'older card')}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
        </span>
        <span className="dv-chev" aria-hidden="true">
          {open ? '–' : '+'}
        </span>
      </button>
      {open && (
        <div className="dv-body hs-stack">
          <ExceptionCard
            item={first}
            rank={1}
            now={now}
            canManage={canManage}
            refundLimitPence={refundLimitPence}
            slim
          />
          {older.length > 0 && (
            <details className="dv-older">
              <summary>{`${plural(older.length, 'older card')} for this job`}</summary>
              <ol className="hs-stack">
                {older.map((item) => (
                  <li key={item.id}>
                    <ExceptionCard
                      item={item}
                      rank={1}
                      now={now}
                      canManage={canManage}
                      refundLimitPence={refundLimitPence}
                      slim
                    />
                  </li>
                ))}
              </ol>
            </details>
          )}
        </div>
      )}
    </li>
  );
}

function NeedsLane({ now, canManage }: { now: Date; canManage: boolean }) {
  const queue = useRoute('deskExceptions', undefined, { refetchInterval: LIVE_REFRESH_MS });
  if (queue.isPending) return <Loading label="Loading what needs you" />;
  if (queue.isError) return <Failed what="what needs you" onRetry={() => void queue.refetch()} />;
  const { items, leads, refundLimitPence } = queue.data;
  const stacks = stacksOf(items);
  const count = GROUP_ORDER.reduce((sum, group) => sum + stacks[group].length, 0);
  // A customer who already has a card is shown once, on the card.
  const carded = new Set(items.flatMap((item) => [item.conversationId, subjectOf(item)]));
  const overdue = (leads ?? []).filter(
    (lead) => !lead.firstHumanContactAt && !carded.has(lead.conversationId),
  );
  return (
    <section aria-label="Needs you" className="dv-lane hs-stack">
      <h2 className="dv-lane-title">
        Needs you <span>{count}</span>
      </h2>
      <OpeningInvoices />
      <SettingsToCosign />
      {overdue.length > 0 && (
        <div className="dv-group">
          <h3>Waiting for a first reply</h3>
          <ul className="dv-list">
            {overdue.map((lead) => (
              <li key={lead.conversationId} className="dv-card dv-row dv-static">
                <span className="dv-row-main">
                  <span className={`dv-tag${lead.overdue ? '' : ' dv-tag-a'}`}>
                    {lead.overdue ? 'Overdue' : 'New'}
                  </span>
                  <b>{lead.customerName}</b>
                  <small>{`Waiting ${lead.workingMinutes} working minutes`}</small>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {count === 0 && overdue.length === 0 && <p className="dv-empty">Nothing needs you.</p>}
      {GROUP_ORDER.filter((group) => stacks[group].length).map((group) => (
        <div key={group} className="dv-group">
          <h3>{`${GROUP_WORDS[group]} · ${stacks[group].length}`}</h3>
          <ul className="dv-list" aria-label={GROUP_WORDS[group]}>
            {stacks[group].map((stack) => (
              <StackRow
                key={stack.key}
                stack={stack}
                now={now}
                canManage={canManage}
                refundLimitPence={refundLimitPence}
              />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function NudgeButton({ item }: { item: Extract<HomeProposal, { kind: 'nudge' }> }) {
  const act = usePost('deskNudgeHandyman', { jobId: item.jobId }, ['deskHome']);
  const [said, setSaid] = useState<string | null>(null);
  if (said) return <small role="status">{said}</small>;
  return (
    <Button
      size="sm"
      block={false}
      disabled={act.isPending}
      onClick={() => {
        void act
          .mutateAsync({})
          .then((answer) => setSaid(answer.queued ? 'Nudged.' : 'Already nudged this hour.'))
          .catch(() => setSaid('That did not go through.'));
      }}
    >
      {`Nudge ${item.handyman.name.split(' ')[0] ?? item.handyman.name}`}
    </Button>
  );
}

const STAGE_WORDS: Record<LiveStage, string> = {
  new: 'New enquiry',
  chatting: 'Chatting',
  quote_drafted: 'Quote drafted',
  quote_sent: 'Quote sent',
  quote_viewed: 'Quote opened',
  accepted: 'Accepted',
};

/** Where a row opens: the job, or the conversation itself while there is no job. */
const liveHref = (row: DeskLiveRow) =>
  row.jobId ? `/jobs/${row.jobId}` : `/desk/conversations/${row.conversationId}`;

function holderWords(row: DeskLiveRow): string {
  if (row.holder === 'handyman') return row.holderName ?? 'The handyman';
  if (row.holder === 'ben') return row.holderName ? `${row.holderName} (you)` : 'You';
  return 'AI';
}

function LiveRows({ rows, now }: { rows: readonly DeskLiveRow[]; now: Date }) {
  return (
    <ul className="dv-list" aria-label="Live now">
      {rows.map((row) => (
        <li key={row.conversationId} className="dv-card">
          <Link href={liveHref(row)} className="dv-row">
            <span className="dv-row-main">
              <span className="dv-live-top">
                <span className={`dv-tag dv-stage-${row.stage}`}>
                  {row.quotePence !== null
                    ? `${STAGE_WORDS[row.stage]} ${wholePoundsLabel(row.quotePence)}`
                    : STAGE_WORDS[row.stage]}
                </span>
                {row.newToday && row.stage === 'new' && <span className="dv-tag dv-tag-a">Today</span>}
              </span>
              <b>{row.title ? `${row.customerName} · ${row.title}` : row.customerName}</b>
              <small>
                {`${holderWords(row)} · ${row.lastFrom === 'customer' ? 'customer wrote' : 'we replied'} ${spanLabel(new Date(row.lastMessageAt), now)}`}
              </small>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function MovingLane({ view, now }: { view: DeskHomeView; now: Date }) {
  const live = useRoute('deskLive', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const nudges = view.proposals.filter(
    (one): one is Extract<HomeProposal, { kind: 'nudge' }> => one.kind === 'nudge',
  );
  const rows = live.data?.rows ?? [];
  return (
    <section aria-label="Moving on its own" className="dv-lane hs-stack">
      <h2 className="dv-lane-title">
        Moving on its own <span>{rows.length}</span>
      </h2>
      {nudges.length > 0 && (
        <div className="dv-group">
          <h3>Waiting on a handyman</h3>
          <ul className="dv-list">
            {nudges.map((item) => (
              <li key={item.jobId} className="dv-card dv-row dv-static">
                <Link href={`/jobs/${item.jobId}`} className="dv-row-main">
                  <b>{item.title}</b>
                  <small>{`${item.handyman.name} · ${spanLabel(new Date(item.waitingSince), now)}`}</small>
                </Link>
                <NudgeButton item={item} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {live.isPending ? (
        <Loading label="Loading conversations" />
      ) : live.isError ? (
        <Failed what="the conversations" onRetry={() => void live.refetch()} />
      ) : rows.length === 0 ? (
        <p className="dv-empty">No customer conversations in the last fortnight.</p>
      ) : (
        <div className="dv-group">
          <h3>{`Live now · ${rows.length}`}</h3>
          <LiveRows rows={rows} now={now} />
        </div>
      )}
    </section>
  );
}

const DAY_LETTERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] as const;

/** His week in the handyman app's colours: green open, amber booked, dark off. */
function Week({ handyman, today }: { handyman: HomeHandyman; today: string }) {
  const half = (booked: boolean, off: boolean) => (off ? 'shut' : booked ? 'booked' : 'free');
  return (
    <ol className="dv-week" aria-label={`${handyman.name}’s week`}>
      {handyman.week.map(({ day, am, pm, off }, index) => (
        <li
          key={day}
          className={
            day < today ? 'past' : `t-${half(am, off)} b-${half(pm, off)}${day === today ? ' today' : ''}`
          }
          aria-label={`${DAY_LETTERS[index]}: ${
            day < today
              ? 'gone'
              : off
                ? 'off'
                : am && pm
                  ? 'booked'
                  : am
                    ? 'morning booked'
                    : pm
                      ? 'afternoon booked'
                      : 'open'
          }`}
        />
      ))}
    </ol>
  );
}

function TeamLane({ view, canEdit }: { view: DeskHomeView; canEdit: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <section aria-label="Team this week" className="dv-lane hs-stack">
      <h2 className="dv-lane-title">
        Team this week <span>{view.team.length}</span>
      </h2>
      <ol className="dv-week dv-week-head" aria-hidden="true">
        {DAY_LETTERS.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ol>
      <ul className="dv-list">
        {view.team.map((handyman) => {
          // Only the days still to come: a day gone by can no longer be offered.
          const noDays = handyman.week.filter((day) => day.day >= view.day).every((day) => day.off);
          const open = editing === handyman.partyId;
          return (
            <li key={handyman.partyId} className={`dv-man${open ? ' dv-open' : ''}`}>
              <div className="dv-man-top">
                <span className="dv-man-name">
                  <b>{handyman.name}</b>
                  <small>
                    {noDays
                      ? 'No working days left this week: nothing can be offered to him'
                      : `${handyman.bookedPercent ?? 0}% booked · ${formatPence(handyman.bookedPence)}`}
                  </small>
                </span>
                <Week handyman={handyman} today={view.day} />
              </div>
              {canEdit && (
                <Button
                  variant={noDays ? 'amber' : 'ghost'}
                  size="sm"
                  block={false}
                  aria-expanded={open}
                  onClick={() => setEditing(open ? null : handyman.partyId)}
                >
                  {open ? 'Done' : noDays ? `Set ${handyman.name.split(' ')[0]}’s days` : 'Change days'}
                </Button>
              )}
              {open && <DeskDiary partyId={handyman.partyId} />}
            </li>
          );
        })}
      </ul>
      <p className="dv-key" aria-hidden="true">
        <span className="free">
          <i /> Open
        </span>
        <span className="booked">
          <i /> Booked
        </span>
        <span>
          <i /> Off
        </span>
      </p>
    </section>
  );
}

export function DeskOverview() {
  const now = useNow();
  const me = useRoute('me');
  const home = useRoute('deskHome', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const capabilities = me.data?.capabilities ?? [];
  const canManage = capabilities.includes('business.manage');
  const canEdit = routeOpenTo('setHandymanAvailability', capabilities);
  return (
    <div className="hs-span dv">
      <DeskTabs />
      <header className="dv-head">
        <h1>Today</h1>
        <span className="hs-mut">{longDateLabel(now)}</span>
        <Link href="/desk/activity" className="dv-live-link">
          Live conversations
        </Link>
      </header>
      <div className="dv-lanes">
        <NeedsLane now={now} canManage={canManage} />
        {home.isPending ? (
          <Loading label="Loading your desk" />
        ) : home.isError ? (
          <Failed what="your desk" onRetry={() => void home.refetch()} />
        ) : (
          <>
            <MovingLane view={home.data} now={now} />
            <TeamLane view={home.data} canEdit={canEdit} />
          </>
        )}
      </div>
    </div>
  );
}

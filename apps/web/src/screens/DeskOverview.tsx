/**
 * Ben's one screen. Three lanes, read left to right:
 *
 *   1. Needs you: what waits on him, in order: customers waiting on a reply, calls to make or write
 *      up, quotes not sent, jobs nobody can take, then the rest. One customer's cards fold into one stack, whatever
 *      jobs and conversations they are about (the founder's instruction of 23 Nov 2026). Under it,
 *      the quotes gone quiet are watched, with nothing to decide.
 *   2. Moving on its own: work with a handyman or a customer, which the desk chases by itself.
 *   3. Team this week: each handyman's week in the handyman app's colours, his calendar opening in
 *      place to change his days.
 *
 * It reads `deskExceptions` and `deskHome` and decides nothing itself: every button is an action the
 * API already offers, through the card that carries it (`ExceptionCard`).
 */
import type {
  DeskBriefView,
  DeskHomeView,
  ExceptionItem,
  HomeFlowJob,
  HomeHandyman,
  HomeProposal,
} from '@handy-os/contracts';
import { routeOpenTo } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button } from '@handy-os/ui';
import { useCallback, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, usePost, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { longDateLabel, plural, spanLabel, wordsOf } from '../lib/format';
import { Failed, Loading } from '../ui/states';
import { DeskCard, type DeskCardTarget } from './DeskCard';
import { CALL_CARDS, exceptionLabel, OpeningInvoices, SettingsToCosign } from './DeskExceptions';
import { QuietQuotes } from './DeskQuietQuotes';
import { DeskTabs } from './DeskTabs';
import './desk-overview.css';

/** The order Ben works in. */
type Group = 'reply' | 'call' | 'quotes' | 'nobody' | 'other';
const GROUP_WORDS: Record<Group, string> = {
  reply: 'Customers waiting on a reply',
  call: 'Calls to make or write up',
  quotes: 'Quotes not sent',
  nobody: 'Jobs nobody can take',
  other: 'Everything else',
};
type Open = (target: DeskCardTarget) => void;

const GROUP_ORDER: readonly Group[] = ['reply', 'call', 'quotes', 'nobody', 'other'];

const CALL_REASONS = new Set([...Object.keys(CALL_CARDS), 'call_back_now', 'call_task', 'callback_booked']);

const isUnsentQuote = (item: ExceptionItem) => item.kind === 'held' && item.reason === 'quote_not_sent';

function groupOf(item: ExceptionItem): Group {
  if (isUnsentQuote(item)) return 'quotes';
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
  return exceptionLabel(item);
}

/**
 * Who a card is about: cards about one customer fold into one stack, across their jobs and
 * conversations. A card that names no customer folds by its job, then its conversation, then stands
 * alone.
 */
const subjectOf = (item: ExceptionItem): string =>
  item.customerPartyId
    ? `customer:${item.customerPartyId}`
    : (item.job?.jobId ?? item.conversationId ?? `card:${item.id}`);

/** Whether a stack's cards are about more than one job or conversation of its customer. */
const spansSeveral = (items: readonly ExceptionItem[]): boolean =>
  new Set(items.map((item) => item.job?.jobId ?? item.conversationId ?? item.id)).size > 1;

interface Stack {
  key: string;
  /** The newest card first: it is the one to act on. */
  items: ExceptionItem[];
}

/**
 * The queue as stacks, one per customer, in the order Ben works in and the API's order within that.
 * The API ranks the most urgent card first, so a stack sits in the lane of its most urgent card.
 */
export function stacksOf(items: readonly ExceptionItem[]): Record<Group, Stack[]> {
  const out: Record<Group, Stack[]> = { reply: [], call: [], quotes: [], nobody: [], other: [] };
  const seen = new Map<string, Stack>();
  const unsent = new Set(items.filter(isUnsentQuote).map(subjectOf));
  for (const item of items) {
    const key = subjectOf(item);
    const held = seen.get(key);
    if (held) {
      held.items.push(item);
      continue;
    }
    const stack = { key, items: [item] };
    seen.set(key, stack);
    // A job waiting for a handyman because its quote never went is decided on the quote.
    const group = groupOf(item);
    out[group === 'nobody' && unsent.has(key) ? 'quotes' : group].push(stack);
  }
  for (const group of GROUP_ORDER)
    for (const stack of out[group]) stack.items.sort((a, b) => Date.parse(b.since) - Date.parse(a.since));
  return out;
}

function StackRow({ stack, now, onOpen }: { stack: Stack; now: Date; onOpen: Open }) {
  const [first, ...older] = stack.items;
  if (!first) return null;
  // Several jobs of one customer: the row is the customer's, not any one job's.
  const title = spansSeveral(stack.items) ? first.customerName : (first.job?.title ?? first.customerName);
  return (
    <li className="dv-card">
      <button
        type="button"
        className="dv-row"
        aria-haspopup="dialog"
        onClick={() => onOpen({ kind: 'need', key: stack.key, title })}
      >
        <span className="dv-row-main">
          <span className="dv-tag">{tagOf(first)}</span>
          <b>{title}</b>
          <small>
            {[
              first.customerName !== title ? first.customerName : null,
              first.customerName === title ? first.job?.title : null,
              first.job?.area,
              `${spanLabel(new Date(first.since), now)} ago`,
              older.length ? `+${plural(older.length, 'older card')}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
        </span>
        <span className="dv-chev" aria-hidden="true">
          ›
        </span>
      </button>
    </li>
  );
}

function NeedsLane({ now, onOpen }: { now: Date; onOpen: Open }) {
  const queue = useRoute('deskExceptions', undefined, { refetchInterval: LIVE_REFRESH_MS });
  if (queue.isPending) return <Loading label="Loading what needs you" />;
  if (queue.isError) return <Failed what="what needs you" onRetry={() => void queue.refetch()} />;
  const { items, leads } = queue.data;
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
              <StackRow key={stack.key} stack={stack} now={now} onOpen={onOpen} />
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

function MovingRows({
  jobs,
  says,
  onOpen,
}: {
  jobs: readonly HomeFlowJob[];
  says: (job: HomeFlowJob) => string;
  onOpen: Open;
}) {
  return (
    <ul className="dv-list">
      {jobs.map((job) => (
        <li key={job.jobId} className="dv-card">
          <button
            type="button"
            className="dv-row"
            aria-haspopup="dialog"
            onClick={() => onOpen({ kind: 'job', jobId: job.jobId })}
          >
            <span className="dv-row-main">
              <b>{job.title}</b>
              <small>{[job.district, says(job)].filter(Boolean).join(' · ')}</small>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function MovingLane({ view, now, onOpen }: { view: DeskHomeView; now: Date; onOpen: Open }) {
  const stage = (name: DeskHomeView['flow'][number]['stage']) =>
    (view.flow.find((one) => one.stage === name)?.jobs ?? []).filter(
      (job) => job.turn !== 'you' && !job.stuck,
    );
  const withHandyman = stage('quote');
  const withCustomer = stage('sent');
  const chatting = [...stage('new'), ...stage('chatting')];
  const nudges = view.proposals.filter(
    (one): one is Extract<HomeProposal, { kind: 'nudge' }> => one.kind === 'nudge',
  );
  const total = withHandyman.length + withCustomer.length + chatting.length + nudges.length;
  const [open, setOpen] = useState<string | null>(null);
  const groups = [
    {
      key: 'nudge',
      label: 'waiting on a handyman',
      count: nudges.length,
      body: (
        <ul className="dv-list">
          {nudges.map((item) => (
            <li key={item.jobId} className="dv-card dv-row dv-static">
              <button
                type="button"
                className="dv-row-main dv-plain"
                aria-haspopup="dialog"
                onClick={() => onOpen({ kind: 'job', jobId: item.jobId })}
              >
                <b>{item.title}</b>
                <small>{`${item.handyman.name} · ${spanLabel(new Date(item.waitingSince), now)}`}</small>
              </button>
              <NudgeButton item={item} />
            </li>
          ))}
        </ul>
      ),
    },
    {
      key: 'handyman',
      label: 'with a handyman',
      count: withHandyman.length,
      body: (
        <MovingRows
          onOpen={onOpen}
          jobs={withHandyman}
          says={(job) => (job.holder ? `${job.holder} to approve the quote` : 'Offered round')}
        />
      ),
    },
    {
      key: 'customer',
      label: withCustomer.length === 1 ? 'quote with a customer' : 'quotes with customers',
      count: withCustomer.length,
      body: (
        <MovingRows
          onOpen={onOpen}
          jobs={withCustomer}
          says={(job) => (job.holder ? `${job.holder} · waiting on the customer` : 'Waiting on the customer')}
        />
      ),
    },
    {
      key: 'scoping',
      label: 'being scoped by the desk',
      count: chatting.length,
      body: (
        <MovingRows
          onOpen={onOpen}
          jobs={chatting}
          says={(job) => (job.turn === 'customer' ? 'Waiting on the customer' : 'The desk is replying')}
        />
      ),
    },
  ];
  const shown = groups.find((group) => group.key === open && group.count > 0);
  return (
    <section aria-label="Agent status" className="dv-moving">
      <div className="dv-moving-line">
        <h2 className="dv-lane-title">
          Agent status <span>{total}</span>
        </h2>
        {total === 0 && <span className="dv-moving-none">Nothing in flight.</span>}
        {groups.map((group) => (
          <button
            key={group.key}
            type="button"
            className="dv-count"
            aria-expanded={shown?.key === group.key}
            disabled={group.count === 0}
            onClick={() => setOpen(open === group.key ? null : group.key)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              {STATUS_ICONS[group.key]}
            </svg>
            <b>{group.count}</b> {group.label}
          </button>
        ))}
      </div>
      {shown && <div className="dv-moving-open">{shown.body}</div>}
    </section>
  );
}

/** One small line icon per kind of work the agents have in hand. */
const STATUS_ICONS: Record<string, ReactNode> = {
  nudge: (
    <>
      <path d="M12 7v5l3 2" />
      <circle cx="12" cy="12" r="9" />
    </>
  ),
  handyman: (
    <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z" />
  ),
  customer: (
    <>
      <path d="M22 2 11 13" />
      <path d="m22 2-7 20-4-9-9-4z" />
    </>
  ),
  scoping: <path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12z" />,
};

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

function TeamLane({ view, onOpen }: { view: DeskHomeView; onOpen: Open }) {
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
          return (
            <li key={handyman.partyId} className="dv-man">
              <button
                type="button"
                className="dv-man-top dv-plain"
                aria-haspopup="dialog"
                onClick={() => onOpen({ kind: 'handyman', partyId: handyman.partyId })}
              >
                <span className="dv-man-name">
                  <b>{handyman.name}</b>
                  <small className={noDays ? 'dv-warn' : undefined}>
                    {noDays
                      ? 'No working days left this week'
                      : `${handyman.bookedPercent ?? 0}% booked · ${formatPence(handyman.bookedPence)}`}
                  </small>
                </span>
                <Week handyman={handyman} today={view.day} />
              </button>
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

/** How much of the work moves without Ben: the amber arc is what waits on him. */
function HealthRing({ needsYou, runningFine }: { needsYou: number; runningFine: number }) {
  const total = needsYou + runningFine;
  const share = total === 0 ? 1 : runningFine / total;
  const r = 42;
  const round = 2 * Math.PI * r;
  const percent = Math.round(share * 100);
  return (
    <figure className="dv-ring">
      <svg viewBox="0 0 100 100" role="img" aria-label={`${percent}% of the work is running without you`}>
        <circle className="dv-ring-need" cx="50" cy="50" r={r} />
        <circle
          className="dv-ring-fine"
          cx="50"
          cy="50"
          r={r}
          strokeDasharray={`${share * round} ${round}`}
          transform="rotate(-90 50 50)"
        />
        <text x="50" y="50" textAnchor="middle" dominantBaseline="central">
          {`${percent}%`}
        </text>
      </svg>
      <figcaption>
        <span className="dv-lane-title">8am brief</span>
        <b>Running without you</b>
        <small>{`${runningFine} of ${total} in flight`}</small>
      </figcaption>
    </figure>
  );
}

/** The morning in a couple of plain sentences, the way a colleague would say it. */
export function casualBrief(view: DeskBriefView): string[] {
  const { enquiries, waiting } = view.overnight;
  const night =
    enquiries === 0
      ? 'Quiet night, nothing new came in.'
      : waiting === 0
        ? `${plural(enquiries, 'new enquiry', 'new enquiries')} overnight, all handled.`
        : `${plural(enquiries, 'new enquiry', 'new enquiries')} overnight, ${waiting} waiting on you.`;
  const jobs =
    view.today.jobs === 0
      ? 'No jobs on today.'
      : view.today.everyOneHasAHandyman
        ? `${plural(view.today.jobs, 'job')} on today, all covered.`
        : `${plural(view.today.jobs, 'job')} on today and not all of them have a handyman yet.`;
  const you =
    view.needsYou === 0
      ? 'Nothing needs you right now.'
      : `${plural(view.needsYou, 'thing')} could do with you when you are ready.`;
  return [night, jobs, you];
}

/** This morning's brief, above the lanes: the desk's own words, so Ben reads the day before the queue. */
function BriefStrip() {
  const brief = useRoute('deskBrief');
  const me = useRoute('me');
  if (!brief.data) return null;
  const view = brief.data;
  const firstName = me.data?.displayName.split(' ')[0];
  // The agent's own note, when the server has one for these figures; otherwise the set phrasing.
  // Read loosely until the brief's `note` field lands in the contract (handy-os PR 257).
  const note = (view as { note?: { greeting: string; sentences: readonly string[] } }).note;
  return (
    <section aria-label="This morning's brief" className="dv-brief">
      {view.available && (
        <div className="dv-brief-note">
          <h2>{note?.greeting ?? `Morning${firstName ? `, ${firstName}` : ''}`}</h2>
          <p>
            {(note?.sentences ?? casualBrief(view)).map((sentence) => (
              <span key={sentence}>
                {sentence
                  .split(/(\d+)/)
                  .map((part, index) => (index % 2 ? <b key={index}>{part}</b> : part))}{' '}
              </span>
            ))}
          </p>
        </div>
      )}
      {view.available ? (
        <div className="dv-brief-row">
          <HealthRing needsYou={view.needsYou} runningFine={view.runningFine} />
          <dl className="dv-brief-stats">
            <div className={view.needsYou > 0 ? 'dv-stat-hot' : undefined}>
              <dt>{view.needsYou === 1 ? 'Needs you' : 'Need you'}</dt>
              <dd>{view.needsYou}</dd>
              <small>{view.needsYou === 0 ? 'Nothing is waiting on you' : 'In your list below'}</small>
            </div>
            <div>
              <dt>New overnight</dt>
              <dd>{view.overnight.enquiries}</dd>
              <small>{`${view.overnight.scoped} scoped · ${view.overnight.waiting} waiting for you`}</small>
            </div>
            <div
              className={view.today.jobs > 0 && !view.today.everyOneHasAHandyman ? 'dv-stat-hot' : undefined}
            >
              <dt>{view.today.jobs === 1 ? 'Job today' : 'Jobs today'}</dt>
              <dd>{view.today.jobs}</dd>
              <small>
                {view.today.jobs === 0
                  ? 'Nothing booked'
                  : view.today.everyOneHasAHandyman
                    ? 'Every one has a handyman'
                    : 'Not every one has a handyman'}
              </small>
            </div>
          </dl>
        </div>
      ) : (
        <p className="dv-brief-wait">
          <span className="dv-lane-title">8am brief</span> Today's brief arrives at 8am.
        </p>
      )}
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
  const canDecide = routeOpenTo('deskTakeThread', capabilities);
  const [card, setCard] = useState<DeskCardTarget | null>(null);
  const close = useCallback(() => setCard(null), []);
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
      <BriefStrip />
      {home.data && <MovingLane view={home.data} now={now} onOpen={setCard} />}
      <div className="dv-lanes dv-two">
        <div className="dv-column">
          <NeedsLane now={now} onOpen={setCard} />
          {home.data && <QuietQuotes quotes={home.data.quietQuotes} onOpen={setCard} />}
        </div>
        {home.isPending ? (
          <Loading label="Loading your desk" />
        ) : home.isError ? (
          <Failed what="your desk" onRetry={() => void home.refetch()} />
        ) : (
          <>
            <TeamLane view={home.data} onOpen={setCard} />
          </>
        )}
      </div>
      {card && (
        <DeskCard
          target={card}
          home={home.data}
          now={now}
          canManage={canManage}
          canDecide={canDecide}
          canEdit={canEdit}
          stacksOf={stacksOf}
          onOpen={setCard}
          onClose={close}
        />
      )}
    </div>
  );
}

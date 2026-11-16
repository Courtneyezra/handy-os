/**
 * Ben's home on the desk: the system's report first, then the team.
 *
 * Top to bottom: the brief, four numbers, what waits for his one tap, what needs his judgement, what
 * the system did on its own, and the board of handymen with their live customers. It reads
 * `deskHome` and decides nothing itself: each button is a fixed action the API already offers.
 * A place is a postcode district and a customer is only a job's title; the API sends nothing more.
 */
import type {
  DeskHomeView,
  HomeCustomer,
  HomeDone,
  HomeFlowJob,
  HomeHandyman,
  HomeProposal,
} from '@handy-os/contracts';
import { routeOpenTo } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, Card, Chip } from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, usePost, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { spanLabel, wordsOf } from '../lib/format';
import { PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';
import { EXCEPTION_KIND_WORDS } from './DeskExceptions';
import './desk-home.css';

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] as const;
const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F'] as const;

/** A team card shows this many customers before it folds down to the flagged ones. */
const CUSTOMERS_SHOWN = 6;
/** The done-for-you list shows this many before "See all". */
const DONE_SHOWN = 5;

const DONE_WORDS: Record<HomeDone['kind'], (name: string | null) => string> = {
  scoped: () => 'Scoped',
  quote_drafted: () => 'Quote drafted',
  quote_sent: () => 'Quote sent',
  offered: (name) => (name ? `Offered to ${name}` : 'Offered'),
  booked: (name) => (name ? `Booked with ${name}` : 'Booked'),
  chased: () => 'Chased the customer',
};

const WATCH_WORDS = {
  late_start: 'Late start',
  customer_waiting: 'Customer waiting',
  awaiting_handyman_days: 'Waiting for his days',
} as const;

const weekdayOf = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });

/** A customer's job as a short grey status. */
export function statusWords(customer: HomeCustomer): string {
  switch (customer.stage) {
    case 'enquiry':
      return 'Enquiry';
    case 'scoping':
    case 'chat_scoping':
      return 'Scoping';
    case 'quoted':
      return 'Quoted';
    case 'accepted':
      return 'Accepted';
    case 'scheduled':
      if (customer.progress === 'on_my_way') return 'On his way';
      if (customer.progress === 'arrived') return 'Arrived';
      return customer.bookedDay ? `Booked ${weekdayOf(customer.bookedDay)}` : 'Booked';
    case 'in_progress':
      if (customer.progress === 'on_my_way') return 'On his way';
      if (customer.progress === 'arrived') return 'Arrived';
      return 'On the job';
    case 'verifying':
      return 'Checking';
    case 'done':
      return 'Done';
    case 'closed':
      return 'Closed';
    case 'cancelled':
      return 'Cancelled';
    case 'not_serviceable':
      return 'Not serviceable';
  }
}

const ago = (iso: string, now: Date): string => {
  const span = spanLabel(new Date(iso), now);
  return span === 'now' ? 'just now' : `${span} ago`;
};

function useHome() {
  return useRoute('deskHome', undefined, { refetchInterval: LIVE_REFRESH_MS });
}

function Block({
  id,
  title,
  count,
  children,
  className,
}: {
  id: string;
  title: string;
  count?: number;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className={`hs-stack ${className ?? ''}`.trim()}>
      <div className="hs-row">
        <h2 id={`${id}-h`} className="hs-ey">
          {title}
        </h2>
        {count !== undefined && <span className="hs-tiny hs-mut">{count}</span>}
      </div>
      {children}
    </section>
  );
}

const FLOW_WORDS = {
  new: 'New',
  chatting: 'Chatting',
  quote: 'Quote',
  sent: 'Sent',
  booked: 'Booked',
} as const;

const turnWords = (job: HomeFlowJob): string =>
  job.turn === 'you'
    ? 'Your turn'
    : job.turn === 'desk'
      ? 'Desk’s turn'
      : job.turn === 'customer'
        ? 'Customer’s turn'
        : job.holder
          ? `${job.holder}’s turn`
          : 'Handyman’s turn';

/** The live jobs by stage as one bar. A tap on a segment opens that stage's jobs under the bar. */
function FlowBar({ flow }: { flow: DeskHomeView['flow'] }) {
  const [open, setOpen] = useState<string | null>(null);
  const segment = flow.find((one) => one.stage === open);
  // Stuck ones first, kept in the order the API gave them otherwise.
  const jobs = segment ? [...segment.jobs].sort((a, b) => Number(b.stuck) - Number(a.stuck)) : [];
  return (
    <section aria-label="Jobs by stage" className="hs-stack dh-flow-wrap">
      <div className="dh-flow">
        {flow.map((one) => {
          const stuck = one.stuck > 0;
          const tone = stuck ? 'stuck' : one.stage === 'booked' ? 'booked' : 'moving';
          return (
            <div key={one.stage} className="dh-seg" style={{ flexGrow: Math.max(one.count, 0.4) }}>
              <button
                type="button"
                className={`dh-bar dh-${tone}`}
                data-stuck={stuck ? 'true' : 'false'}
                data-stage={one.stage}
                aria-expanded={open === one.stage}
                aria-label={`${one.count} in ${FLOW_WORDS[one.stage]}${stuck ? `, ${one.stuck} stuck` : ''}`}
                onClick={() => setOpen(open === one.stage ? null : one.stage)}
              />
              <span className={`dh-cap${stuck ? ' dh-cap-stuck' : ''}`} data-stuck={stuck ? 'true' : 'false'}>
                {one.count} {FLOW_WORDS[one.stage].toLowerCase()}
              </span>
            </div>
          );
        })}
      </div>
      {segment &&
        (segment.jobs.length === 0 ? (
          <p className="hs-tiny hs-mut">Nothing in {FLOW_WORDS[segment.stage]}.</p>
        ) : (
          <ul className="dh-jobs" aria-label={`Jobs in ${FLOW_WORDS[segment.stage]}`}>
            {jobs.map((job) => (
              <li
                key={job.jobId}
                data-stuck={job.stuck ? 'true' : 'false'}
                className={job.stuck ? 'dh-stuck-row' : ''}
              >
                <Link href={`/jobs/${job.jobId}`}>
                  {job.title}
                  {job.stuck && (
                    <>
                      {' '}
                      <span className="dh-stuck-tag">Stuck</span>
                    </>
                  )}
                </Link>
                <span className="hs-tiny hs-mut">
                  {job.district ? `${job.district} · ` : ''}
                  {job.holder ?? 'Nobody'} · {turnWords(job)}
                </span>
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}

/** One line of the Needs you list: what it is, and its one action. */
function NeedRow({
  text,
  children,
  status,
  failed,
}: {
  text: string;
  children: ReactNode;
  status: string | null;
  failed: boolean;
}) {
  return (
    <li className="dh-need">
      <span className="dh-need-text">{text}</span>
      {status ? (
        <span role="status" className="hs-tiny hs-mut">
          {status}
        </span>
      ) : (
        children
      )}
      {failed && (
        <span role="alert" className="hs-tiny dh-bad">
          That did not go through.
        </span>
      )}
    </li>
  );
}

function OfferAgainRow({ item }: { item: Extract<HomeProposal, { kind: 'offer_again' }> }) {
  const act = usePost('reassignException', { exceptionId: item.exceptionId }, ['deskHome', 'deskExceptions']);
  const [status, setStatus] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const why = item.reason === 'nobody_to_offer' ? 'nobody to offer it to' : 'nobody took it';
  const send = (body: { contractorPartyId: string } | { reoffer: true }, done: string) => {
    setFailed(false);
    act
      .mutateAsync(body)
      .then((answer) =>
        setStatus(
          answer.outcome === 'escalated'
            ? 'Nobody new to offer it to.'
            : answer.outcome === 'held'
              ? 'Held until he opens his working days.'
              : done,
        ),
      )
      .catch(() => setFailed(true));
  };
  const { giveTo } = item;
  return (
    <NeedRow text={`${item.title} · ${why}`} status={status} failed={failed}>
      {giveTo ? (
        <Button
          variant="amber"
          size="sm"
          block={false}
          disabled={act.isPending}
          onClick={() => send({ contractorPartyId: giveTo.partyId }, `Given to ${giveTo.name}.`)}
        >
          Give to {giveTo.name}
        </Button>
      ) : (
        <Button
          variant="amber"
          size="sm"
          block={false}
          disabled={act.isPending}
          onClick={() => send({ reoffer: true }, 'Offered again.')}
        >
          Offer again
        </Button>
      )}
    </NeedRow>
  );
}

function NudgeRow({ item, now }: { item: Extract<HomeProposal, { kind: 'nudge' }>; now: Date }) {
  const act = usePost('deskNudgeHandyman', { jobId: item.jobId }, ['deskHome']);
  const [status, setStatus] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const first = item.handyman.name.split(' ')[0] ?? item.handyman.name;
  return (
    <NeedRow
      text={`${item.title} · waiting ${spanLabel(new Date(item.waitingSince), now)} on ${first}`}
      status={status}
      failed={failed}
    >
      <Button
        variant="amber"
        size="sm"
        block={false}
        disabled={act.isPending}
        onClick={() => {
          setFailed(false);
          act
            .mutateAsync({})
            .then((answer) => setStatus(answer.queued ? 'Nudged.' : 'Already nudged this hour.'))
            .catch(() => setFailed(true));
        }}
      >
        Nudge
      </Button>
    </NeedRow>
  );
}

/** The queue items Ben's own tap or look settles: his proposals, and the judgement the desk holds. */
export const needsYouRows = (view: DeskHomeView) => ({
  proposals: view.proposals,
  judgement: view.judgement.filter((item) => item.assignee === 'desk'),
});

function NeedsYou({ view, now }: { view: DeskHomeView; now: Date }) {
  const { proposals, judgement } = needsYouRows(view);
  if (proposals.length + judgement.length === 0) return null;
  return (
    <section aria-labelledby="dh-needs-h" className="hs-stack">
      <h2 id="dh-needs-h" className="hs-ey">
        Needs you
      </h2>
      <ul className="dh-needs">
        {proposals.map((item) =>
          item.kind === 'offer_again' ? (
            <OfferAgainRow key={`offer:${item.exceptionId}`} item={item} />
          ) : (
            <NudgeRow key={`nudge:${item.jobId}`} item={item} now={now} />
          ),
        )}
        {judgement.map((item) => {
          const kind =
            item.kind === 'held' && item.reason
              ? wordsOf(item.reason).toLowerCase()
              : EXCEPTION_KIND_WORDS[item.kind].label.toLowerCase();
          return (
            <li key={item.exceptionId} className="dh-need">
              <span className="dh-need-text">
                {item.title || kind} · {kind}
              </span>
              <Link
                href={`/desk/item/${encodeURIComponent(item.exceptionId)}`}
                className="hs-btn hs-btn-ghost hs-btn-sm dh-open"
              >
                Open
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function DoneForYou({ view, now }: { view: DeskHomeView; now: Date }) {
  const [all, setAll] = useState(false);
  const shown = all ? view.done : view.done.slice(0, DONE_SHOWN);
  return (
    <Block id="dh-done" title="Done for you" count={view.done.length}>
      {view.done.length === 0 ? (
        <p className="hs-tiny hs-mut">Nothing done for you yet.</p>
      ) : (
        <ul className="dh-list dh-done">
          {shown.map((item) => (
            <li key={item.id}>
              <Link href={`/jobs/${item.jobId}`} className="dh-link">
                <b>{DONE_WORDS[item.kind](item.handymanName)}</b>
                <span>
                  {item.title}
                  {item.district ? ` · ${item.district}` : ''}
                </span>
                <span className="hs-tiny hs-mut">{ago(item.at, now)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {view.done.length > DONE_SHOWN && (
        <div>
          <Button variant="ghost" block={false} onClick={() => setAll(!all)} aria-expanded={all}>
            {all ? 'Show fewer' : 'See all'}
          </Button>
        </div>
      )}
    </Block>
  );
}

function Flag({ customer }: { customer: HomeCustomer }) {
  const { flag } = customer;
  if (!flag) return null;
  if (flag.tone === 'red')
    return (
      <Chip tone="r" className="dh-flag">
        <span className="dh-dot" aria-hidden="true" />
        {EXCEPTION_KIND_WORDS[flag.kind].label}
      </Chip>
    );
  return (
    <Chip tone="a" className="dh-flag">
      {WATCH_WORDS[flag.watch]}
    </Chip>
  );
}

function Customers({ customers, label }: { customers: readonly HomeCustomer[]; label: string }) {
  const [all, setAll] = useState(false);
  const folds = customers.length > CUSTOMERS_SHOWN;
  const shown = folds && !all ? customers.filter((customer) => customer.flag) : customers;
  return (
    <>
      {shown.length > 0 && (
        <ul className="dh-customers" aria-label={label}>
          {shown.map((customer) => (
            <li key={customer.jobId}>
              <Link href={`/jobs/${customer.jobId}`}>
                <span className="dh-customer">
                  <b>{customer.title}</b>
                  <span className="hs-tiny hs-mut">
                    {customer.district ? `${customer.district} · ` : ''}
                    {statusWords(customer)}
                  </span>
                </span>
                <Flag customer={customer} />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {folds && !all && shown.length === 0 && <p className="hs-tiny hs-mut">Nothing flagged.</p>}
      {folds && (
        <div>
          <Button variant="ghost" block={false} onClick={() => setAll(!all)} aria-expanded={all}>
            {all ? 'Show fewer' : `Show all ${customers.length}`}
          </Button>
        </div>
      )}
    </>
  );
}

function Days({ handyman, today }: { handyman: HomeHandyman; today: string }) {
  return (
    <ol className="dh-days" aria-label={`${handyman.name}’s week`}>
      {handyman.week.map(({ day, am, pm, off }, index) => (
        <li
          key={day}
          className={`${off ? 'off' : `${am ? 't-booked' : ''}${pm ? ' b-booked' : ''}`}${day === today ? ' today' : ''}`.trim()}
          aria-label={`${DAY_NAMES[index]}: ${
            off ? 'off' : am && pm ? 'booked' : am ? 'morning booked' : pm ? 'afternoon booked' : 'free'
          }`}
        >
          <i />
          <span aria-hidden="true">{DAY_LETTERS[index]}</span>
        </li>
      ))}
    </ol>
  );
}

function HandymanCard({
  handyman,
  today,
  canEditWeek,
}: {
  handyman: HomeHandyman;
  today: string;
  canEditWeek: boolean;
}) {
  const weekHref = `/desk/handymen/${handyman.partyId}/availability`;
  return (
    <li className="hs-card dh-man">
      <div className="hs-row hs-sp dh-man-top">
        <div className="dh-man-name">
          <h3>{canEditWeek ? <Link href={weekHref}>{handyman.name}</Link> : handyman.name}</h3>
          <span className="hs-tiny hs-mut">
            {handyman.bookedPercent === null ? '–' : `${handyman.bookedPercent}%`} booked ·{' '}
            {formatPence(handyman.bookedPence)} this week
          </span>
          {canEditWeek && (
            <Link href={weekHref} className="hs-tiny" aria-label={`Working days for ${handyman.name}`}>
              Working days
            </Link>
          )}
        </div>
        <Days handyman={handyman} today={today} />
      </div>
      {handyman.customers.length === 0 ? (
        <p className="hs-tiny hs-mut">No live customers.</p>
      ) : (
        <Customers customers={handyman.customers} label={`${handyman.name}’s customers`} />
      )}
    </li>
  );
}

function TeamBoard({ view }: { view: DeskHomeView }) {
  // The week is edited on the "Working days and days off" screen: only for whoever may open it.
  const me = useRoute('me');
  const canEditWeek = me.data ? routeOpenTo('deskHandymen', me.data.capabilities) : false;
  return (
    <Block id="team" title="Team" count={view.team.length} className="dh-team">
      {view.team.length === 0 ? (
        <p className="hs-tiny hs-mut">No handymen yet.</p>
      ) : (
        <ul className="dh-list">
          {view.team.map((handyman) => (
            <HandymanCard
              key={handyman.partyId}
              handyman={handyman}
              today={view.day}
              canEditWeek={canEditWeek}
            />
          ))}
        </ul>
      )}
      <div className="hs-card dh-unheld">
        <h3>Not with a handyman yet</h3>
        {view.unheld.length === 0 ? (
          <p className="hs-tiny hs-mut">Every live job has a handyman.</p>
        ) : (
          <Customers customers={view.unheld} label="Not with a handyman yet" />
        )}
      </div>
    </Block>
  );
}

export function DeskHome() {
  const home = useHome();
  const now = useNow();
  if (home.isPending) return <Loading label="Loading your desk" />;
  if (home.isError) return <Failed what="your desk" onRetry={() => void home.refetch()} />;
  const view = home.data;
  const { proposals, judgement } = needsYouRows(view);
  const needs = proposals.length + judgement.length;
  return (
    <div className="hs-stack hs-span dh">
      <DeskTabs />
      <div className="dh-home">
        <Card className="hs-stack dh-card">
          <div className="hs-row hs-sp">
            <h1 className="hs-big">Today</h1>
            {needs > 0 ? (
              <Link href="/desk/needs" className="hs-tiny dh-needs-link">
                {needs} need you
              </Link>
            ) : (
              <span className="hs-tiny hs-mut">All clear</span>
            )}
          </div>
          <FlowBar flow={view.flow} />
          <NeedsYou view={view} now={now} />
        </Card>
        <p className="hs-row dh-quiet">
          <Link href="/desk/activity">Activity</Link>
        </p>
      </div>
    </div>
  );
}

/** What the system did on its own, at `/desk/activity`. */
export function DeskActivity() {
  const home = useHome();
  const now = useNow();
  if (home.isPending) return <Loading label="Loading the activity" />;
  if (home.isError) return <Failed what="the activity" onRetry={() => void home.refetch()} />;
  return (
    <div className="hs-stack hs-span dh">
      <DeskTabs />
      <PageTitle title="Activity" about="What the desk did on its own." />
      <DoneForYou view={home.data} now={now} />
    </div>
  );
}

/** Just the team board, at `/desk/team`. */
export function DeskTeam() {
  const home = useHome();
  if (home.isPending) return <Loading label="Loading the team" />;
  if (home.isError) return <Failed what="the team" onRetry={() => void home.refetch()} />;
  return (
    <div className="hs-stack hs-span dh">
      <DeskTabs />
      <PageTitle title="Team" about="Each handyman’s week and his live customers." />
      <TeamBoard view={home.data} />
    </div>
  );
}

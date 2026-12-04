/**
 * The three panels beside Today's card: Jobs (what waits on Ben, what moves without him, the week's
 * booked work), the team's week, and what the desk did on its own. Each row opens on the stage.
 */
import type { DeskHomeView, ExceptionsView, HomeFlowJob, HomeHandyman } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { usePost } from '../api/hooks';
import { plural, spanLabel } from '../lib/format';
import { Failed, Loading } from '../ui/states';
import { DONE_WORDS } from './DeskActivity';
import { QuietQuotes } from './DeskQuietQuotes';
import {
  isGrave,
  movingOf,
  noDaysLeft,
  rowWord,
  stackTitle,
  type LanedStack,
  type Nudge,
} from './deskStacks';

/** A read as a panel needs it. */
export interface Read<T> {
  data: T | undefined;
  isPending: boolean;
  isError: boolean;
  refetch: () => unknown;
}

function Panel({
  label,
  title,
  about,
  className,
  children,
}: {
  label: string;
  title: string;
  about?: ReactNode;
  className: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={label} className={`hb-panel ${className}`}>
      <header className="hb-panel-head">
        <h2 className="hb-label">{title}</h2>
        <span className="hb-panel-about">{about}</span>
      </header>
      {children}
    </section>
  );
}

const Dot = ({ tone }: { tone?: 'warn' | 'danger' | 'ok' | 'ring' }) => (
  <span className={`hb-dot${tone ? ` hb-dot-${tone}` : ''}`} aria-hidden="true" />
);

/** One row: a status dot, a name, a dim word or two, and a figure in mono. */
function Row({
  tone,
  title,
  about,
  age,
  open,
  onClick,
}: {
  tone?: 'warn' | 'danger' | 'ok' | 'ring';
  title: string;
  about?: string;
  age?: string;
  open?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="hb-row" aria-current={open ? 'true' : undefined} onClick={onClick}>
      <Dot tone={tone} />
      <span className="hb-row-main">
        <span className="hb-row-title">{title}</span>
        {about && <span className="hb-row-about">{about}</span>}
      </span>
      {age && <span className="hb-mono">{age}</span>}
    </button>
  );
}

/** A group that folds to its count and opens on a press. */
function Fold({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label={title} className="hb-group">
      <h3>
        <button type="button" className="hb-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="hb-label">{title}</span>
          <span className="hb-mono">{count}</span>
          <span className="hb-caret" aria-hidden="true">
            ›
          </span>
        </button>
      </h3>
      {open && children}
    </section>
  );
}

export function NudgeButton({ item }: { item: Pick<Nudge, 'jobId' | 'handyman'> }) {
  const act = usePost('deskNudgeHandyman', { jobId: item.jobId }, ['deskHome']);
  const [said, setSaid] = useState<string | null>(null);
  if (said)
    return (
      <small role="status" className="hb-row-about">
        {said}
      </small>
    );
  return (
    <Button
      variant="ghost"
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

function JobRows({
  jobs,
  says,
  tone,
  onJob,
}: {
  jobs: readonly HomeFlowJob[];
  says: (job: HomeFlowJob) => string;
  tone?: (job: HomeFlowJob) => 'warn' | 'ok' | 'ring';
  onJob: (jobId: string) => void;
}) {
  return (
    <ul className="hb-list">
      {jobs.map((job) => (
        <li key={job.jobId}>
          <Row
            tone={tone?.(job) ?? 'ring'}
            title={job.title}
            about={[job.district, says(job)].filter(Boolean).join(' · ')}
            onClick={() => onJob(job.jobId)}
          />
        </li>
      ))}
    </ul>
  );
}

function Moving({ view, now, onJob }: { view: DeskHomeView; now: Date; onJob: (jobId: string) => void }) {
  const { nudges, withHandyman, withCustomer, scoping, total, booked } = movingOf(view);
  const groups = [
    {
      title: 'With a handyman',
      jobs: withHandyman,
      says: (job: HomeFlowJob) => (job.holder ? `${job.holder} to approve the quote` : 'Offered round'),
    },
    {
      title: withCustomer.length === 1 ? 'Quote with a customer' : 'Quotes with customers',
      jobs: withCustomer,
      says: (job: HomeFlowJob) =>
        job.holder ? `${job.holder} · waiting on the customer` : 'Waiting on the customer',
    },
    {
      title: 'Being scoped by the desk',
      jobs: scoping,
      says: (job: HomeFlowJob) =>
        job.turn === 'customer' ? 'Waiting on the customer' : 'The desk is replying',
    },
  ];
  return (
    <>
      <Fold title="Moving on its own" count={total}>
        {total === 0 && <p className="hb-empty">Nothing in flight.</p>}
        {nudges.length > 0 && (
          <>
            <h4>{`Waiting on a handyman · ${nudges.length}`}</h4>
            <ul className="hb-list">
              {nudges.map((item) => (
                <li key={item.jobId} className="hb-nudge">
                  <Row
                    tone="ring"
                    title={item.title}
                    about={`${item.handyman.name} · ${spanLabel(new Date(item.waitingSince), now)}`}
                    onClick={() => onJob(item.jobId)}
                  />
                  <NudgeButton item={item} />
                </li>
              ))}
            </ul>
          </>
        )}
        {groups
          .filter((group) => group.jobs.length)
          .map((group) => (
            <div key={group.title}>
              <h4>{`${group.title} · ${group.jobs.length}`}</h4>
              <JobRows jobs={group.jobs} says={group.says} onJob={onJob} />
            </div>
          ))}
      </Fold>
      <Fold title="Booked · this week" count={booked.length}>
        {booked.length === 0 && <p className="hb-empty">Nothing booked this week.</p>}
        <JobRows
          jobs={booked}
          says={(job) => job.holder ?? 'Nobody holds it'}
          tone={(job) => (job.stuck ? 'warn' : 'ok')}
          onJob={onJob}
        />
      </Fold>
    </>
  );
}

export function JobsPanel({
  queue,
  stacks,
  home,
  settings,
  open,
  now,
  onCard,
  onInvoices,
  onJob,
}: {
  queue: Read<ExceptionsView>;
  stacks: readonly LanedStack[];
  home: DeskHomeView | undefined;
  /** The key of the settings card, when settings wait for Ben. */
  settings: string | null;
  /** What is on the stage now. */
  open: string | null;
  now: Date;
  onCard: (key: string) => void;
  onInvoices: () => void;
  onJob: (jobId: string) => void;
}) {
  const items = queue.data?.items ?? [];
  // A customer who already has a card is shown once, on the card.
  const carded = new Set([...items.map((item) => item.conversationId), ...stacks.map((stack) => stack.key)]);
  const overdue = (queue.data?.leads ?? []).filter(
    (lead) => !lead.firstHumanContactAt && !carded.has(lead.conversationId),
  );
  const about = [
    queue.data ? `${stacks.length} waiting on you` : null,
    home ? `${movingOf(home).total} moving` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Panel label="Jobs" title="Jobs" about={about} className="hb-jobs">
      <div className="hb-scroll">
        <section aria-label="Waiting on you" className="hb-group">
          <h3 className="hb-label">Waiting on you</h3>
          {queue.isPending ? (
            <Loading label="Loading what needs you" />
          ) : queue.isError && !queue.data ? (
            <Failed what="what needs you" onRetry={() => void queue.refetch()} />
          ) : (
            <>
              <Row title="Opening invoices" open={open === 'invoices'} onClick={onInvoices} />
              {settings && (
                <Row
                  tone="warn"
                  title="Settings to co-sign"
                  open={open === settings}
                  onClick={() => onCard(settings)}
                />
              )}
              {overdue.length > 0 && (
                <>
                  <h4>Waiting for a first reply</h4>
                  <ul className="hb-list">
                    {overdue.map((lead) => (
                      <li key={lead.conversationId} className="hb-row hb-still">
                        <Dot tone={lead.overdue ? 'danger' : 'warn'} />
                        <span className="hb-row-main">
                          <span className="hb-row-title">{lead.customerName}</span>
                          <span className="hb-row-about">{`Waiting ${lead.workingMinutes} working minutes`}</span>
                        </span>
                        <span className="hb-row-about">{lead.overdue ? 'Overdue' : 'New'}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {stacks.length === 0 && overdue.length === 0 && <p className="hb-empty">Nothing needs you.</p>}
              {stacks.length > 0 && (
                <ul className="hb-list" aria-label="Waiting on you">
                  {stacks.map((stack) => {
                    const first = stack.items[0]!;
                    return (
                      <li key={stack.key}>
                        <Row
                          tone={isGrave(first) ? 'danger' : 'warn'}
                          title={stackTitle(stack.items)}
                          about={rowWord(stack)}
                          age={spanLabel(new Date(first.since), now)}
                          open={open === stack.key}
                          onClick={() => onCard(stack.key)}
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </section>
        {home && (
          <>
            <QuietQuotes quotes={home.quietQuotes} open={open} onJob={onJob} />
            <Moving view={home} now={now} onJob={onJob} />
          </>
        )}
      </div>
    </Panel>
  );
}

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] as const;

/** His week: each day a cell, the morning its top half and the afternoon its bottom. */
function Week({ handyman, today }: { handyman: HomeHandyman; today: string }) {
  const half = (booked: boolean, off: boolean) => (off ? 'shut' : booked ? 'booked' : 'free');
  return (
    <ol className="hb-week" aria-label={`${handyman.name}’s week`}>
      {handyman.week.map(({ day, am, pm, off }, index) => (
        <li
          key={day}
          className={
            day < today ? 'past' : `t-${half(am, off)} b-${half(pm, off)}${day === today ? ' today' : ''}`
          }
          aria-label={`${DAY_NAMES[index]}: ${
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

export const workingThisWeek = (view: DeskHomeView): string =>
  `${view.team.filter((handyman) => !noDaysLeft(handyman, view.day)).length} working this week`;

export function TeamPanel({
  home,
  open,
  onHandyman,
}: {
  home: Read<DeskHomeView>;
  open: string | null;
  onHandyman: (partyId: string) => void;
}) {
  const view = home.data;
  return (
    <Panel label="Team this week" title="Team" about={view && workingThisWeek(view)} className="hb-team">
      {!view ? (
        home.isError ? (
          <Failed what="your desk" onRetry={() => void home.refetch()} />
        ) : (
          <Loading label="Loading your desk" />
        )
      ) : (
        <div className="hb-scroll">
          <div className="hb-man-line hb-week-head" aria-hidden="true">
            <span className="hb-label">This week</span>
            <span className="hb-week">
              {DAY_NAMES.map((name) => (
                <span key={name}>{name[0]}</span>
              ))}
            </span>
          </div>
          <ul className="hb-list">
            {view.team.map((handyman) => {
              const noDays = noDaysLeft(handyman, view.day);
              return (
                <li key={handyman.partyId}>
                  <button
                    type="button"
                    className="hb-man"
                    aria-current={open === handyman.partyId ? 'true' : undefined}
                    onClick={() => onHandyman(handyman.partyId)}
                  >
                    <span className="hb-man-line">
                      <Dot tone={noDays ? undefined : 'ok'} />
                      <span className="hb-row-title">{handyman.name}</span>
                      <Week handyman={handyman} today={view.day} />
                      <span className="hb-mono">{noDays ? 'off' : `${handyman.bookedPercent ?? 0}%`}</span>
                    </span>
                    {noDays && <span className="hb-man-warn">No working days left this week</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="hb-key" aria-hidden="true">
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
        </div>
      )}
    </Panel>
  );
}

export const activityLine = (item: DeskHomeView['done'][number]): string =>
  `${DONE_WORDS[item.kind](item.handymanName)} · ${item.title}`;

export function ActivityPanel({ home, now }: { home: Read<DeskHomeView>; now: Date }) {
  const view = home.data;
  const done = view?.done ?? [];
  return (
    <Panel
      label="Activity"
      title="Activity"
      about={<Link href="/desk/activity">Live conversations</Link>}
      className="hb-activity"
    >
      {home.isPending ? (
        <Loading label="Loading the activity" />
      ) : (
        !view && <Failed what="the activity" onRetry={() => void home.refetch()} />
      )}
      {view && done.length === 0 && <p className="hb-empty">Nothing done for you yet.</p>}
      {done.length > 0 && (
        // The list is laid out from the bottom up, so the newest stays in view without a scroll.
        <div
          className="hb-feed"
          tabIndex={0}
          role="group"
          aria-label={plural(done.length, 'thing') + ' done'}
        >
          <ul>
            {done.map((item, index) => (
              <li key={item.id} className={index < 3 ? undefined : index < 7 ? 'hb-older' : 'hb-oldest'}>
                <Dot tone={item.kind === 'booked' ? 'ok' : undefined} />
                <span title={activityLine(item)}>{activityLine(item)}</span>
                <span className="hb-mono">{spanLabel(new Date(item.at), now)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

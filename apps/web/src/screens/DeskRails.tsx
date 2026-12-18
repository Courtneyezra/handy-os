/**
 * The two panels beside Today's card: Activity (what waits on Ben, what moves without him and what
 * happened lately, under tabs he can sort) and the team's week. Each row opens on the stage.
 */
import type { DeskHomeView, ExceptionsView, HomeCallback, HomeHandyman, HomeRing } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { usePost } from '../api/hooks';
import { agoLabel, dayTimeLabel, poundsLabel } from '../lib/format';
import { Failed, Loading } from '../ui/states';
import {
  ACTIVITY_SORTS,
  ACTIVITY_TABS,
  activityGroups,
  type ActivityGroup,
  type ActivityReads,
  type ActivityRow,
  type Nudge,
  type Opens,
} from './activityRows';
import { noDaysLeft } from './deskStacks';
import { jobHref } from './HandymanWork';

/** A group longer than this shows this many rows until he asks for the rest. */
const GROUP_SHOWN = 8;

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

export const Dot = ({ tone, live }: { tone?: 'warn' | 'danger' | 'ok' | 'ring'; live?: boolean }) => (
  <span
    className={live ? 'hb-dot hb-dot-live' : `hb-dot${tone ? ` hb-dot-${tone}` : ''}`}
    aria-hidden="true"
  />
);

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

/** One of the values listed, kept for this browser; the first when none is kept or storage is shut. */
function useRemembered<T extends string>(
  name: string,
  values: readonly (readonly [T, string])[],
): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const kept = window.localStorage.getItem(name);
      return values.find(([one]) => one === kept)?.[0] ?? values[0]![0];
    } catch {
      return values[0]![0];
    }
  });
  const keep = (next: T) => {
    setValue(next);
    try {
      window.localStorage.setItem(name, next);
    } catch {
      // Storage is shut in this browser: the choice lasts as long as the screen does.
    }
  };
  return [value, keep];
}

const isOpen = (opens: Opens, open: string | null): boolean =>
  opens.kind === 'card' || opens.kind === 'note'
    ? opens.key === open
    : opens.kind === 'job'
      ? opens.jobId === open
      : opens.kind === 'invoices' && open === 'invoices';

function Item({
  row,
  open,
  onOpen,
}: {
  row: ActivityRow;
  open: string | null;
  onOpen: (opens: Opens) => void;
}) {
  const { opens } = row;
  const [expanded, setExpanded] = useState(false);
  const inside = (
    <>
      <Dot tone={row.tone} live={row.live} />
      <span className="hb-row-main">
        <span className="hb-row-title" title={row.title}>
          {row.title}
        </span>
        <span className="hb-row-about">{row.about}</span>
      </span>
      <span className="hb-mono">{row.time}</span>
    </>
  );
  if (row.actions) {
    return (
      <li className="hb-customer">
        <div className="hb-customer-head">
          <button
            type="button"
            className="hb-row"
            aria-current={isOpen(opens!, open) ? 'true' : undefined}
            onClick={() => onOpen(opens!)}
          >
            {inside}
          </button>
          <button
            type="button"
            className="hb-count"
            aria-expanded={expanded}
            aria-label={`${row.actions.length} actions this week`}
            onClick={() => setExpanded(!expanded)}
          >
            {row.actions.length}
            <span aria-hidden="true"> {expanded ? '▴' : '▾'}</span>
          </button>
        </div>
        {expanded && (
          <ul className="hb-list hb-actions" aria-label={`${row.title}’s actions`}>
            {row.actions.map((action) => (
              <Item key={action.key} row={action} open={open} onOpen={onOpen} />
            ))}
          </ul>
        )}
      </li>
    );
  }
  return (
    <li className={row.nudge ? 'hb-nudge' : undefined}>
      {opens ? (
        <button
          type="button"
          className="hb-row"
          aria-current={isOpen(opens, open) ? 'true' : undefined}
          onClick={() => onOpen(opens)}
        >
          {inside}
        </button>
      ) : (
        <div className="hb-row hb-still">{inside}</div>
      )}
      {row.nudge && <NudgeButton item={row.nudge} />}
    </li>
  );
}

/** A group under a header that folds it; a long one shows its first rows until he asks for all. */
function Group({
  group,
  open,
  onOpen,
  children,
}: {
  group: ActivityGroup;
  open: string | null;
  onOpen: (opens: Opens) => void;
  /** Said under the header, above the rows. */
  children?: ReactNode;
}) {
  const [folded, setFolded] = useState(false);
  const [all, setAll] = useState(false);
  const shown = all ? group.rows : group.rows.slice(0, GROUP_SHOWN);
  return (
    <section aria-label={group.title} className={`hb-group${group.mine ? ' hb-mine' : ''}`}>
      <h3>
        <button type="button" className="hb-fold" aria-expanded={!folded} onClick={() => setFolded(!folded)}>
          <span className="hb-label">{group.title}</span>
          <span className="hb-mono">{group.rows.length}</span>
          <span className="hb-caret" aria-hidden="true">
            ›
          </span>
        </button>
      </h3>
      {!folded && (
        <>
          {children}
          {shown.length > 0 && (
            <ul className="hb-list" aria-label={group.title}>
              {shown.map((row) => (
                <Item key={row.key} row={row} open={open} onOpen={onOpen} />
              ))}
            </ul>
          )}
          {shown.length < group.rows.length && (
            <button type="button" className="hb-all" onClick={() => setAll(true)}>
              {`Show all ${group.rows.length}`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

/** What the customer did on the quote page, in the words Ben reads. */
const RING_REACH: Record<HomeRing['reach'], string> = {
  unopened: 'has not opened it',
  opened: 'opened it and has not booked',
  book: 'tapped Book and did not pay',
};

function RingRow({ ring, now }: { ring: HomeRing; now: Date }) {
  const call = usePost('deskLeadCall', { conversationId: ring.conversationId ?? '' }, ['deskCalls']);
  const answer = usePost('deskRingResolve', { versionId: ring.versionId }, ['deskHome']);
  const rang = async () => {
    try {
      if (ring.conversationId) await call.mutateAsync({});
    } catch {
      // The call failed, so Ben has not rung: the row shows the error and stays on the list.
      return;
    }
    answer.mutate({ outcome: 'rung' });
  };
  return (
    <li className="hs-stack">
      <b>{ring.title}</b>
      <span>
        {poundsLabel(ring.totalPence)}: {RING_REACH[ring.reach]}. Your ring was due{' '}
        {agoLabel(new Date(ring.dueAt), now)}.
      </span>
      {ring.spoke && (
        <span className="hs-tiny hs-mut">They have already spoken to us: pick up from that call.</span>
      )}
      <details>
        <summary>What they were quoted and said</summary>
        {ring.lines.length > 0 && (
          <ul>
            {ring.lines.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        )}
        {ring.call && <p>Last call: {ring.call}</p>}
        {ring.chat.length > 0 && (
          <ul>
            {ring.chat.map((message, index) => (
              <li key={index}>
                {message.from === 'customer' ? 'Customer' : 'Us'}: {message.text}
              </li>
            ))}
          </ul>
        )}
      </details>
      <span className="hs-row">
        <Button
          disabled={call.isPending || answer.isPending || !ring.conversationId}
          onClick={() => void rang()}
        >
          Ring
        </Button>
        <Link href={jobHref(ring.jobId)}>Open the job</Link>
        <Link href={`/desk/jobs/${ring.jobId}/manual-quote`}>Change the quote</Link>
        <Button disabled={answer.isPending} onClick={() => answer.mutate({ outcome: 'no_need' })}>
          No need
        </Button>
      </span>
      {(call.isError || answer.isError) && <p role="alert">That did not go through. Try again.</p>}
    </li>
  );
}

/** Customers over the ring line who hesitated: one ring each. It holds nothing. */
export function RingList({ rings, now }: { rings: readonly HomeRing[]; now: Date }) {
  if (!rings.length) return null;
  return (
    <section aria-label="Customers to ring" className="hs-stack">
      <h3>To ring ({rings.length})</h3>
      <ul className="hs-stack">
        {rings.map((ring) => (
          <RingRow key={ring.versionId} ring={ring} now={now} />
        ))}
      </ul>
    </section>
  );
}

function CallbackRow({ item, now }: { item: HomeCallback; now: Date }) {
  const call = usePost('deskLeadCall', { conversationId: item.conversationId }, ['deskCalls', 'deskHome']);
  return (
    <li className="hs-stack">
      <b>{item.who}</b>
      <span>We owe them a call. They asked {agoLabel(new Date(item.owedAt), now)}.</span>
      <details>
        <summary>What they said</summary>
        {item.call && <p>Last call: {item.call}</p>}
        {item.chat.length > 0 && (
          <ul>
            {item.chat.map((message, index) => (
              <li key={index}>
                {message.from === 'customer' ? 'Customer' : 'Us'}: {message.text}
              </li>
            ))}
          </ul>
        )}
      </details>
      <span className="hs-row">
        <Button disabled={call.isPending} onClick={() => call.mutate({})}>
          Ring
        </Button>
        {item.jobId && <Link href={jobHref(item.jobId)}>Open the job</Link>}
      </span>
      {call.isError && <p role="alert">That did not go through. Try again.</p>}
    </li>
  );
}

/** Customers whose call went untaken, or who asked for one when none could ring. The call that connects clears the row. */
export function CallbackList({ callbacks, now }: { callbacks: readonly HomeCallback[]; now: Date }) {
  if (!callbacks.length) return null;
  return (
    <section aria-label="Callbacks owed" className="hs-stack">
      <h3>Callbacks owed ({callbacks.length})</h3>
      <ul className="hs-stack">
        {callbacks.map((item) => (
          <CallbackRow key={item.conversationId} item={item} now={now} />
        ))}
      </ul>
    </section>
  );
}

/** Activity's tabs: the four over the jobs, and the email log before Latest for whoever may read it. */
const PANEL_TABS = [...ACTIVITY_TABS.slice(0, -1), ['email', 'Email'], ...ACTIVITY_TABS.slice(-1)] as const;
type PanelTab = (typeof PANEL_TABS)[number][0];

export function ActivityPanel({
  queue,
  home,
  cards,
  notes,
  settings,
  spam,
  anyTags,
  standing,
  open,
  now,
  onOpen,
  email,
  asked,
}: Pick<ActivityReads, 'cards' | 'notes' | 'settings' | 'spam' | 'standing'> & {
  /** Whether any sender is tagged as spam, looked at or not. */
  anyTags: boolean;
  queue: Read<ExceptionsView>;
  home: Read<DeskHomeView>;
  /** What is on the stage now. */
  open: string | null;
  now: Date;
  onOpen: (opens: Opens) => void;
  /** The email log, for whoever may read it: its unread count and its rows. */
  email?: { unread: number | undefined; rows: ReactNode } | undefined;
  /** The tab the address asks for. */
  asked?: 'email' | 'latest' | undefined;
}) {
  const [kept, keep] = useRemembered<PanelTab>('hs-desk-activity-tab', PANEL_TABS);
  const [sort, setSort] = useRemembered('hs-desk-activity-sort', ACTIVITY_SORTS);
  // An address that names a tab shows it until he presses one; only his own press is remembered.
  const [answered, setAnswered] = useState<string | undefined>(undefined);
  const [named, setNamed] = useState<PanelTab | null>(null);
  if (asked !== answered) {
    setAnswered(asked);
    setNamed(asked ?? null);
  }
  const setTab = (next: PanelTab) => {
    setNamed(null);
    keep(next);
  };
  const picked = named ?? kept;
  const tab = picked === 'email' && !email ? 'turn' : picked;
  const view = home.data;
  const groups =
    tab === 'email'
      ? []
      : activityGroups(
          tab,
          sort,
          { home: view, queue: queue.data, cards, notes, settings, spam, standing },
          now,
        );
  const queueState = queue.isPending ? (
    <Loading label="Loading what needs you" />
  ) : (
    queue.isError && !queue.data && <Failed what="what needs you" onRetry={() => void queue.refetch()} />
  );
  const homeState = home.isPending ? (
    <Loading label="Loading the activity" />
  ) : (
    !view && <Failed what="the activity" onRetry={() => void home.refetch()} />
  );
  return (
    <Panel
      label="Activity"
      title="Activity"
      about={queue.data && `${cards.length} waiting on you`}
      className="hb-activity"
    >
      <div className="hb-activity-tabs" role="group" aria-label="View">
        {PANEL_TABS.filter(([value]) => value !== 'email' || email).map(([value, words]) => (
          <button key={value} type="button" aria-pressed={tab === value} onClick={() => setTab(value)}>
            {words}
            {value === 'email' && !!email?.unread && ' '}
            {value === 'email' && !!email?.unread && (
              <span className="hb-tab-count">
                {email.unread} <span className="hs-sr">unread</span>
              </span>
            )}
          </button>
        ))}
      </div>
      {tab === 'latest' || tab === 'email' ? (
        <p className="hb-sort">Sorted by Newest first</p>
      ) : (
        <label className="hb-sort">
          Sort by
          <select value={sort} onChange={(event) => setSort(event.target.value as typeof sort)}>
            {ACTIVITY_SORTS.map(([value, words]) => (
              <option key={value} value={value}>
                {words}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="hb-scroll">
        {tab === 'email' ? (
          email?.rows
        ) : (
          <>
            <RingList rings={view?.rings ?? []} now={now} />
            <CallbackList callbacks={view?.callbacks ?? []} now={now} />
          </>
        )}
        {(tab === 'stage' || tab === 'handyman') && queueState}
        {groups.map((group) => (
          <Group key={`${tab}:${group.key}`} group={group} open={open} onOpen={onOpen}>
            {group.mine && (
              <>
                {queueState}
                {queue.data && group.rows.every((row) => row.opens?.kind === 'invoices') && (
                  <p className="hb-empty">Nothing needs you.</p>
                )}
              </>
            )}
          </Group>
        ))}
        {tab !== 'email' && homeState}
        {tab === 'latest' && view && (
          <>
            {view.done.length === 0 && <p className="hb-empty">Nothing has happened this week.</p>}
            {view.doneSince && (
              <p className="hb-empty">{`Goes back to ${dayTimeLabel(view.doneSince)}. Older activity is not listed.`}</p>
            )}
            {anyTags && (
              <p className="hb-live">
                <button type="button" onClick={() => onOpen({ kind: 'tags' })}>
                  All tags
                </button>
              </p>
            )}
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
  onHandyman,
}: {
  home: Read<DeskHomeView>;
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
                  <button type="button" className="hb-man" onClick={() => onHandyman(handyman.partyId)}>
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

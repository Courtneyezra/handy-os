/**
 * The street (Handy Street, phase 1): the business at a glance, as a tab on the desk.
 *
 * One district: every job that has earned a house today, the handymen's homes, and the vans. A tap on
 * a house opens its card, and the card opens the job page or the queue item the desk already has; a
 * tap on a van opens the handyman's. Nothing is decided here.
 *
 * `?tv=1` is the wall screen: nothing can be pressed, the numbers grow, and it shows van numbers only.
 * So does the laptop view: no customer and no handyman is named anywhere on the street. A place is a
 * district and a street's name.
 *
 * The screen reads the town whole once a minute and, between those, asks every few seconds for only
 * what the event record has added (`?since=<cursor>`). The picture is the pure reducer's in
 * @handy-os/domain; the at-risk limits are the business's own, carried by the read.
 */
import {
  routeOpenTo,
  type Capability,
  type DeskTownView,
  type TOWN_EVENT_TYPES,
  type TownEvent,
} from '@handy-os/contracts';
import { emptyTown, foldTown, type TownHouse, type TownState, type TownVan } from '@handy-os/domain';
import { Button, Chip, TownPicture } from '@handy-os/ui';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useApiClient } from '../api/hooks';
import { useClock, useNow } from '../lib/clock';
import { plural, timeLabel } from '../lib/format';
import { Failed, Loading } from '../ui/states';
import { EXCEPTION_KIND_WORDS } from './DeskExceptions';
import { DeskTabs } from './DeskTabs';
import {
  sceneOf,
  streetCamera,
  TOWN_BOARD,
  TOWN_GRID,
  TOWN_RISK_WORDS,
  TOWN_STAGE_WORDS,
  type TownScene,
} from './town-scene';

/** How often the street asks what is new. A van glides for this long between readings. */
export const TOWN_STEP_MS = 5_000;
/** Every this many asks the street reads the town whole, so nothing a cursor missed stays missed. */
export const TOWN_WHOLE_EVERY = 12;

interface TownRead {
  state: TownState<TownEvent>;
  /** The last answer: the day, today's numbers. */
  view: DeskTownView;
  /** How far the server's clock is ahead of this screen's, so a limit is tested against its clock. */
  skew: number;
}

/** The town, kept current: whole on arrival and once a minute, and from the cursor in between. */
function useTownRead(): { town: TownRead | null; failed: boolean; retry: () => void } {
  const client = useApiClient();
  const clock = useClock();
  const [town, setTown] = useState<TownRead | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const held = useRef<TownRead | null>(null);

  useEffect(() => {
    let live = true;
    let busy = false;
    let asks = 0;
    const read = async () => {
      if (busy) return;
      busy = true;
      try {
        const cursor = held.current?.state.cursor;
        const whole = !cursor || asks % TOWN_WHOLE_EVERY === 0;
        asks++;
        const view = await client.get('deskTown', undefined, whole ? undefined : { since: cursor });
        if (!live) return;
        const before = view.full || !held.current ? emptyTown<TownEvent>() : held.current.state;
        held.current = {
          state: foldTown(before, view),
          view,
          skew: Date.parse(view.at) - clock().getTime(),
        };
        setTown(held.current);
        setFailed(false);
      } catch {
        if (live) setFailed(true);
      } finally {
        busy = false;
      }
    };
    void read();
    const timer = setInterval(() => void read(), TOWN_STEP_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client, clock, attempt]);

  return { town, failed, retry: useCallback(() => setAttempt((n) => n + 1), []) };
}

/** The stage's size on screen. Where nothing can measure it, a laptop's. */
function useStageSize(): [(el: HTMLDivElement | null) => void, { width: number; height: number }] {
  const [size, setSize] = useState({ width: 1200, height: 640 });
  const watching = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    watching.current?.disconnect();
    watching.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      if (box.width > 0 && box.height > 0)
        setSize((was) =>
          Math.abs(was.width - box.width) < 1 && Math.abs(was.height - box.height) < 1
            ? was
            : { width: Math.round(box.width), height: Math.round(box.height) },
        );
    };
    measure();
    watching.current = new ResizeObserver(measure);
    watching.current.observe(el);
  }, []);
  useEffect(() => () => watching.current?.disconnect(), []);
  return [ref, size];
}

const EVENT_WORDS: Record<(typeof TOWN_EVENT_TYPES)[number], string> = {
  'job.created': 'Job opened',
  'job.stage_changed': 'Moved on a stage',
  'job.progress_reported': 'Handyman tapped his progress',
  'job.completed': 'Work finished',
  'job.escalated_to_operator': 'Sent to the desk',
  'offer.made': 'Offered to a handyman',
  'offer.responded': 'Offer answered',
  'assignment.made': 'Handyman assigned',
  'assignment.released': 'Handyman released',
  'quote.version_drafted': 'Quote drafted',
  'quote.version_held': 'Quote held for the desk',
  'quote.version_approved': 'Quote approved',
  'quote.link_created': 'Quote link created',
  'turn.sent': 'Quote send recorded',
  'turn.delivered': 'Quote delivered',
  'quote.price_locked': 'Customer opened the quote',
  'booking.confirmed': 'Booked',
  'booking.moved': 'Booking moved',
  'booking.released': 'Booking given up',
  'payment.received': 'Payment received',
  'invoice.balance_presented': 'Balance asked for',
  'invoice.paid': 'Invoice paid',
  'exception.raised': 'Raised for a person',
  'exception.resolved': 'Resolved',
  'exception.reassigned': 'Passed on',
  'extra.work_proposed': 'Extra work found',
  'extra.work_accepted': 'Extra work accepted',
  'human.took_thread': 'Thread taken by a person',
  'human.released_thread': 'Thread given back',
};
const eventWords = (type: string): string =>
  (EVENT_WORDS as Record<string, string>)[type] ?? type.replace(/[._]/g, ' ');

const kindWords = (kind: string): string =>
  (EXCEPTION_KIND_WORDS as Record<string, { label: string }>)[kind]?.label ?? kind.replace(/_/g, ' ');

/**
 * An extra action on a card. Nothing fills this yet. It is where "Move this job" goes on a house's
 * card and on a van's, once moving a booked job has its rule and its route (hos-move-booked-job).
 */
export interface TownCardAction {
  label: string;
  href?: string;
  onSelect?: () => void;
}

export interface TownCardActions {
  house?: (house: TownHouse) => readonly TownCardAction[];
  van?: (van: TownVan) => readonly TownCardAction[];
}

function CardActions({ actions }: { actions: readonly TownCardAction[] }) {
  return (
    <>
      {actions.map((action) =>
        action.href ? (
          <Link key={action.label} href={action.href} className="hs-btn hs-btn-ghost">
            {action.label}
          </Link>
        ) : (
          <Button key={action.label} variant="ghost" onClick={action.onSelect}>
            {action.label}
          </Button>
        ),
      )}
    </>
  );
}

function CardFrame({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <aside aria-label={label} className="hs-card hs-stack hs-street-card">
      {children}
      <Button variant="ghost" onClick={onClose}>
        Close
      </Button>
    </aside>
  );
}

/** A house's card: where it is (district and street), where it has got to, and the way in. */
export function TownHouseCard({
  house,
  van,
  events,
  now,
  canDecide,
  actions = [],
  onClose,
}: {
  house: TownHouse;
  van: number | null;
  events: readonly TownEvent[];
  now: Date;
  /** Whether this person may open the queue. */
  canDecide: boolean;
  actions?: readonly TownCardAction[];
  onClose: () => void;
}) {
  const recent = events.slice(-5).reverse();
  return (
    <CardFrame label="Job on the street" onClose={onClose}>
      <div className="hs-row">
        <Chip tone={house.needs ? 'r' : house.risk ? 'a' : 's'}>{TOWN_STAGE_WORDS[house.stage]}</Chip>
        {van !== null && <Chip>Van {van}</Chip>}
      </div>
      <div>
        <h2 className="hs-big">{house.street ?? 'Street not on file'}</h2>
        <p className="hs-tiny hs-mut">{house.district ?? 'Area not given yet'}</p>
      </div>
      {house.needs && (
        <p>
          <b>Needs you:</b> {kindWords(house.needs.kind).toLowerCase()}, since{' '}
          {timeLabel(house.needs.since, now)}.
        </p>
      )}
      {house.risk && (
        <p>
          <b>At risk:</b> {TOWN_RISK_WORDS[house.risk.kind].long}
        </p>
      )}
      {recent.length > 0 && (
        <ol className="hs-stack hs-tiny" aria-label="Today on this job">
          {recent.map((event) => (
            <li key={event.id}>
              {eventWords(event.type)} <span className="hs-mut">· {timeLabel(event.at, now)}</span>
            </li>
          ))}
        </ol>
      )}
      {house.needs && canDecide && (
        <Link href={`/desk/item/${encodeURIComponent(house.needs.id)}`} className="hs-btn hs-btn-amber">
          Open the queue item
        </Link>
      )}
      <Link
        href={`/jobs/${house.jobId}`}
        className={`hs-btn ${house.needs && canDecide ? 'hs-btn-ghost' : 'hs-btn-amber'}`}
      >
        Open the job
      </Link>
      <CardActions actions={actions} />
    </CardFrame>
  );
}

/** A van's card: its number, where it is, and the way in to the handyman's own screens. */
export function TownVanCard({
  van,
  job,
  canDecide,
  actions = [],
  onClose,
}: {
  van: TownVan;
  /** The job he is driving to or is at. */
  job: TownHouse | null;
  canDecide: boolean;
  actions?: readonly TownCardAction[];
  onClose: () => void;
}) {
  const where =
    van.mode === 'home'
      ? van.baseDistrict
        ? `At home in ${van.baseDistrict}.`
        : 'At home. No area is set for him yet.'
      : `${van.mode === 'site' ? 'On site at' : 'On the way to'} ${job?.street ?? 'a job'}${
          job?.district ? `, ${job.district}` : ''
        }.`;
  return (
    <CardFrame label="Van on the street" onClose={onClose}>
      <div>
        <h2 className="hs-big">Van {van.van}</h2>
        <p className="hs-tiny hs-mut">{where}</p>
      </div>
      {job && (
        <Link href={`/jobs/${job.jobId}`} className="hs-btn hs-btn-amber">
          Open the job
        </Link>
      )}
      {canDecide && (
        <>
          <Link href={`/desk/handymen/${van.handymanId}`} className="hs-btn hs-btn-ghost">
            His profile
          </Link>
          <Link href={`/desk/handymen/${van.handymanId}/availability`} className="hs-btn hs-btn-ghost">
            Working days
          </Link>
        </>
      )}
      <CardActions actions={actions} />
    </CardFrame>
  );
}

const pounds = (pence: number): string => `£${Math.round(pence / 100).toLocaleString('en-GB')}`;

function Numbers({ scene, today }: { scene: TownScene; today: DeskTownView['today'] }) {
  const figures: Array<[label: string, value: string, tone?: 'bad' | 'warn']> = [
    ['Live', String(scene.counts.live)],
    ['Need you', String(scene.counts.needs), scene.counts.needs ? 'bad' : undefined],
    ['At risk', String(scene.counts.risk), scene.counts.risk ? 'warn' : undefined],
    ['Enquiries today', String(today.enquiries)],
    ['Quotes sent', String(today.quotesSent)],
    ['Booked', String(today.booked)],
    ['Done today', String(today.done)],
    ['Taken today', pounds(today.takingsPence)],
  ];
  return (
    <dl className="hs-street-numbers" aria-label="Today's numbers">
      {figures.map(([label, value, tone]) => (
        <div key={label} className={tone ? `hs-street-${tone}` : undefined}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

type Open = { kind: 'house' | 'van'; id: string } | null;

export function DeskTown({
  capabilities,
  cardActions,
}: {
  capabilities: readonly Capability[];
  /** Extra actions for the cards. See `TownCardAction`. */
  cardActions?: TownCardActions;
}) {
  const tv = new URLSearchParams(useSearch()).get('tv') === '1';
  const { town, failed, retry } = useTownRead();
  const now = useNow(TOWN_STEP_MS);
  const [stageRef, size] = useStageSize();
  const [open, setOpen] = useState<Open>(null);
  const [, navigate] = useLocation();
  const plots = useRef<ReadonlyMap<string, number>>(new Map());
  const canDecide = routeOpenTo('deskExceptions', capabilities);
  const openHouse = useCallback((id: string) => setOpen({ kind: 'house', id }), []);
  const openVan = useCallback(
    (id: string) => (id.startsWith('area:') ? navigate('/desk/handymen') : setOpen({ kind: 'van', id })),
    [navigate],
  );
  const openHandymen = useCallback(() => navigate('/desk/handymen'), [navigate]);
  const openJobs = useCallback(() => navigate('/desk/jobs'), [navigate]);
  const { camera, detail } = useMemo(() => streetCamera(size.width, size.height), [size.width, size.height]);

  const moment = town ? now.getTime() + town.skew : 0;
  const scene = useMemo(() => {
    if (!town) return null;
    const next = sceneOf(
      town.state,
      { now: moment, today: town.view.day, dayStart: Date.parse(town.view.dayStart) },
      plots.current,
      { detail, kindWords },
    );
    // A house keeps its plot: the next scene is placed from this one's.
    plots.current = next.plots;
    return next;
  }, [town, moment, detail]);

  if (!town || !scene)
    return (
      <div className="hs-stack hs-span">
        {!tv && <DeskTabs />}
        {failed ? <Failed what="the street" onRetry={retry} /> : <Loading label="Loading the street" />}
      </div>
    );

  const house = open?.kind === 'house' ? scene.jobs.get(open.id) : undefined;
  const van = open?.kind === 'van' ? scene.fleet.get(open.id) : undefined;
  const card =
    !tv && house && house.rank !== null ? (
      <TownHouseCard
        house={house}
        van={(house.handymanId && scene.fleet.get(house.handymanId)?.van) || null}
        events={town.state.events.get(house.jobId) ?? []}
        now={now}
        canDecide={canDecide}
        actions={cardActions?.house?.(house)}
        onClose={() => setOpen(null)}
      />
    ) : !tv && van ? (
      <TownVanCard
        van={van}
        job={(van.jobId && scene.jobs.get(van.jobId)) || null}
        canDecide={canDecide}
        actions={cardActions?.van?.(van)}
        onClose={() => setOpen(null)}
      />
    ) : null;

  const label = `The street: ${plural(scene.counts.live, 'job')} live, ${scene.counts.needs} that ${
    scene.counts.needs === 1 ? 'needs' : 'need'
  } you, ${scene.counts.risk} at risk, ${plural(scene.vans.length, 'van')}.`;

  return (
    <div
      className={`hs-stack hs-span hs-street${tv ? ' hs-street-tv' : ''}${card ? ' hs-street-open' : ''}`}
      style={{ ['--hs-town-step' as string]: `${TOWN_STEP_MS}ms` }}
    >
      {!tv && <DeskTabs />}
      {/* One row, so the picture has the rest of the window. */}
      <header className="hs-street-head">
        <h1 className="hs-big">Street</h1>
        <Numbers scene={scene} today={town.view.today} />
        {!tv && (
          <Link href="/desk/town?tv=1" className="hs-btn hs-btn-ghost hs-street-tvlink">
            TV view
          </Link>
        )}
      </header>
      {failed && (
        <p role="status" className="hs-tiny hs-mut">
          The street is not updating just now. It will catch up by itself.
        </p>
      )}
      <div className="hs-street-main">
        <div ref={stageRef} className="hs-street-stage">
          <TownPicture
            grid={TOWN_GRID}
            board={TOWN_BOARD}
            cells={scene.cells}
            houses={scene.houses}
            homes={scene.homes}
            vans={scene.vans}
            camera={camera}
            width={size.width}
            height={size.height}
            detail={detail}
            tv={tv}
            label={label}
            onOpenHouse={openHouse}
            onOpenVan={openVan}
            onOpenHome={openHandymen}
            onOpenOverflow={openJobs}
          />
        </div>
        {card}
      </div>
    </div>
  );
}

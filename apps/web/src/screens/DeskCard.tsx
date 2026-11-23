/**
 * The one card Ben's Today screen opens, centred over the lanes: a job, a thing that needs him, or
 * a handyman. Each is the same shell with the same parts. A thing that needs him is the job's card
 * with what he has to decide, and its buttons, first.
 *
 * It decides nothing itself: the job is the job sheet, the buttons are the exception card's, the
 * conversation is the thread, and the days are the diary, each as the API serves them.
 */
import type { DeskHomeView, ExceptionItem, HandymanProfileGap, HomeHandyman } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Message, Photos } from '@handy-os/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { OFFER_RESPONSE_LABELS, plural, STAGE_LABELS, timeLabel, wordsOf } from '../lib/format';
import { DiaryRow } from './DeskAvailability';
import { ExceptionCard } from './DeskExceptions';
import { MoveJob } from './MoveJob';
import { ThreadControl } from './ThreadControl';

const DAY = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/** What is open: a job, a stack of cards about one job or customer, or a handyman. */
export type DeskCardTarget =
  | { kind: 'job'; jobId: string }
  | { kind: 'need'; key: string; title: string }
  | { kind: 'handyman'; partyId: string }
  | { kind: 'customer'; jobId?: string; partyId?: string };

function Shell({
  label,
  eyebrow,
  title,
  about,
  lead,
  action,
  fixed = false,
  onClose,
  children,
}: {
  label: string;
  eyebrow: string;
  title: string;
  about?: string;
  /** A picture beside the title: a handyman's photo. */
  lead?: ReactNode;
  /** One button beside the close: calling him. */
  action?: ReactNode;
  /** The body never scrolls: what is in it is sized to fit. */
  fixed?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    card.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    // The lanes behind stay put while the card scrolls.
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = before;
    };
  }, [onClose]);
  return (
    <div
      className="dk-veil"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={card} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} className="dk-card">
        <header className="dk-card-head">
          {lead}
          <span className="dk-card-title">
            <small>{eyebrow}</small>
            <b>{title}</b>
            {about && <span>{about}</span>}
          </span>
          {action}
          <button type="button" className="dk-card-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>
        <div className={`dk-card-body${fixed ? ' dk-fixed' : ''}`}>{children}</div>
      </div>
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="dk-part" aria-label={title}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

/** The last few messages, so Ben reads where the customer is without the whole thread. */
function LastMessages({ jobId, canDecide }: { jobId: string; canDecide: boolean }) {
  const byJob = useRoute('deskJobThread', { jobId });
  const conversationId = byJob.data?.conversationId ?? '';
  const thread = useRoute('deskThread', { conversationId }, { enabled: !!conversationId });
  const [all, setAll] = useState(false);
  if (!conversationId) return <p className="dk-quiet">No conversation on this job.</p>;
  const messages = thread.data?.messages ?? [];
  const shown = all ? messages : messages.slice(-3);
  return (
    <div className="dk-thread">
      {messages.length > shown.length && (
        <button type="button" className="dk-link" onClick={() => setAll(true)}>
          {`Show ${plural(messages.length - shown.length, 'earlier message')}`}
        </button>
      )}
      {shown.map((message) => (
        <Message key={message.id} from={message.direction === 'inbound' ? 'them' : 'ai'}>
          {message.body}
        </Message>
      ))}
      {thread.data && messages.length === 0 && <p className="dk-quiet">No messages yet.</p>}
      {canDecide && <ThreadControl conversationId={conversationId} compact />}
    </div>
  );
}

/** A job as Ben needs it: where it stands, who has it, the customer's last words, and what he can do. */
function JobBody({
  jobId,
  canDecide,
  now,
  onOpen,
}: {
  jobId: string;
  canDecide: boolean;
  now: Date;
  onOpen: (target: DeskCardTarget) => void;
}) {
  const sheet = useRoute('jobSheet', { jobId });
  if (!sheet.data)
    return <p className="dk-quiet">{sheet.isError ? 'The job could not be loaded.' : 'Loading the job'}</p>;
  const { job, scope, photos, visit, lead, booking, offers } = sheet.data;
  const open = offers.filter((offer) => !offer.response);
  const last = offers[offers.length - 1];
  const stills = photos.filter((photo) => photo.kind !== 'customer_video' && photo.url);
  return (
    <>
      <dl className="dk-figures">
        <div>
          <dt>Handyman</dt>
          <dd>{lead ? lead.name : 'Nobody yet'}</dd>
          <small>
            {lead
              ? `Since ${timeLabel(lead.assignedAt, now)}`
              : open.length
                ? `Offered to ${open.map((offer) => offer.contractorName.split(' ')[0]).join(', ')}`
                : last?.response
                  ? `${last.contractorName.split(' ')[0]}: ${OFFER_RESPONSE_LABELS[last.response].toLowerCase()}`
                  : 'Not offered to anyone'}
          </small>
        </div>
        <div>
          <dt>Booked</dt>
          <dd>{booking ? DAY.format(new Date(`${booking.days[0]}T12:00:00Z`)) : 'Not yet'}</dd>
          <small>
            {booking
              ? booking.days.length > 1
                ? `${booking.days.length} days · ${booking.slot}`
                : booking.slot
              : STAGE_LABELS[job.stage]}
          </small>
        </div>
        <button
          type="button"
          className="dk-figure-button"
          aria-haspopup="dialog"
          onClick={() => onOpen({ kind: 'customer', jobId })}
        >
          <dt>Customer</dt>
          <dd>{visit?.customerName ?? 'Not shown'}</dd>
          <small>See their timeline ›</small>
        </button>
      </dl>
      {(scope.summary || stills.length > 0) && (
        <Part title="The job">
          {scope.summary && <p className="dk-summary">{scope.summary}</p>}
          {stills.length > 0 && (
            <Photos
              size={72}
              items={stills.map((photo, index) => ({ src: photo.url!, alt: `Photo ${index + 1}` }))}
            />
          )}
        </Part>
      )}
      <Part title="Conversation">
        <LastMessages jobId={jobId} canDecide={canDecide} />
      </Part>
      {canDecide && booking && (
        <details className="dk-fold">
          <summary>Move the booking</summary>
          <MoveJob jobId={jobId} booking={booking} handymanName={lead?.name ?? null} now={now} />
        </details>
      )}
      <Link href={`/jobs/${jobId}`} className="dk-link">
        Open the full job: materials, money, refunds and history
      </Link>
    </>
  );
}

function JobCard({
  jobId,
  canDecide,
  now,
  onOpen,
  onClose,
}: {
  jobId: string;
  canDecide: boolean;
  now: Date;
  onOpen: (target: DeskCardTarget) => void;
  onClose: () => void;
}) {
  const sheet = useRoute('jobSheet', { jobId });
  const job = sheet.data?.job;
  return (
    <Shell
      label="Job"
      eyebrow={job ? STAGE_LABELS[job.stage] : 'Job'}
      title={job?.title ?? 'Job'}
      about={sheet.data?.lead ? `With ${sheet.data.lead.name}` : job ? 'Nobody holds it yet' : undefined}
      onClose={onClose}
    >
      <JobBody jobId={jobId} canDecide={canDecide} now={now} onOpen={onOpen} />
    </Shell>
  );
}

function NeedCard({
  target,
  now,
  canManage,
  canDecide,
  stacksOf,
  onOpen,
  onClose,
}: {
  target: Extract<DeskCardTarget, { kind: 'need' }>;
  now: Date;
  canManage: boolean;
  canDecide: boolean;
  stacksOf: StacksOf;
  onOpen: (target: DeskCardTarget) => void;
  onClose: () => void;
}) {
  const queue = useRoute('deskExceptions', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const stack = queue.data
    ? Object.values(stacksOf(queue.data.items))
        .flat()
        .find((one) => one.key === target.key)
    : undefined;
  const [first, ...older] = stack?.items ?? [];
  const jobId = first?.job?.jobId;
  // One customer's cards about several jobs or conversations: the card is the customer's, as its row
  // is, and each card under it says which job it is about.
  const several =
    new Set((stack?.items ?? []).map((item) => item.job?.jobId ?? item.conversationId ?? item.id)).size > 1;
  const aboutOf = (item: ExceptionItem) =>
    several ? <p className="dv-about">{item.job?.title ?? 'New enquiry'}</p> : null;
  return (
    <Shell
      label="Needs you"
      eyebrow="Needs you"
      title={(several ? first?.customerName : first?.job?.title) ?? first?.customerName ?? target.title}
      about={
        !several && first && first.job && first.customerName !== first.job.title
          ? first.customerName
          : undefined
      }
      onClose={onClose}
    >
      {first ? (
        <section className="dk-decide" aria-label="What needs you">
          {aboutOf(first)}
          <ExceptionCard
            item={first}
            rank={1}
            now={now}
            canManage={canManage}
            refundLimitPence={queue.data?.refundLimitPence}
            slim
          />
          {older.length > 0 && (
            <details className="dv-older">
              <summary>{`${plural(older.length, 'older card')} for this ${
                older.some((item) => item.job?.jobId !== first.job?.jobId) ? 'customer' : 'job'
              }`}</summary>
              <ol className="hs-stack">
                {older.map((item) => (
                  <li key={item.id}>
                    {aboutOf(item)}
                    <ExceptionCard
                      item={item}
                      rank={1}
                      now={now}
                      canManage={canManage}
                      refundLimitPence={queue.data?.refundLimitPence}
                      slim
                    />
                  </li>
                ))}
              </ol>
            </details>
          )}
        </section>
      ) : (
        queue.data && (
          <p className="dk-done" role="status">
            Done. Nothing more needs you here.
          </p>
        )
      )}
      {jobId ? (
        <JobBody jobId={jobId} canDecide={canDecide} now={now} onOpen={onOpen} />
      ) : (
        first?.conversationId && (
          <Part title="Conversation">
            <ThreadControl conversationId={first.conversationId} />
            <CustomerLink conversationId={first.conversationId} onOpen={onOpen} />
          </Part>
        )
      )}
    </Shell>
  );
}

interface Row {
  key: string;
  jobId: string;
  title: string;
  about: string;
  tag?: string;
  tone?: 'good' | 'bad' | 'wait';
}

/** A short list of jobs inside a tab: each opens its job card. */
function Rows({
  rows,
  empty,
  onOpen,
}: {
  rows: Row[];
  empty: string;
  onOpen: (target: DeskCardTarget) => void;
}) {
  if (!rows.length) return <p className="dk-quiet">{empty}</p>;
  return (
    <ul className="dv-list">
      {rows.map((row) => (
        <li key={row.key} className="dv-card">
          <button type="button" className="dv-row" onClick={() => onOpen({ kind: 'job', jobId: row.jobId })}>
            <span className="dv-row-main">
              <b>{row.title}</b>
              <small>{row.about}</small>
            </span>
            {row.tag && <span className={`dk-tag dk-${row.tone ?? 'wait'}`}>{row.tag}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

const GAP_WORDS: Record<HandymanProfileGap, string> = {
  photo: 'No photo',
  intro: 'No introduction',
  working_week: 'No working week set',
  sign_in: 'Has not signed in',
  masked_number: 'No customer-facing number',
  tax_profile: 'No tax details',
  cis: 'Not verified with HMRC',
  payout_recipient: 'No bank details for pay',
};

/** A length of time a person reads at a glance: minutes, then hours, then days. */
function waitLabel(minutes: number): string {
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))} min`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 6) / 10} hr`;
  return `${Math.round(minutes / 144) / 10} days`;
}

function HandymanCard({
  handyman,
  today,
  now,
  canEdit,
  onOpen,
  onClose,
}: {
  handyman: HomeHandyman;
  today: string;
  now: Date;
  canEdit: boolean;
  onOpen: (target: DeskCardTarget) => void;
  onClose: () => void;
}) {
  const people = useRoute('deskHandymen');
  const stats = useRoute('deskHandymanStats', { partyId: handyman.partyId });
  const person = people.data?.people.find((one) => one.partyId === handyman.partyId);
  const figures = stats.data;
  const noDays = handyman.week.filter((day) => day.day >= today).every((day) => day.off);
  // What stops him being offered work or paid: shown only when something does.
  const flags = [
    person && !person.active ? 'Work stopped' : null,
    noDays ? 'No working days left this week' : null,
    ...(person?.profileGaps ?? []).map((gap) => GAP_WORDS[gap]),
  ].filter((flag): flag is string => !!flag);
  const [tab, setTab] = useState<'jobs' | 'offers' | 'sent' | 'accepted' | 'diary'>('jobs');
  const tabs = [
    { key: 'jobs', label: 'Jobs', count: handyman.customers.length },
    { key: 'offers', label: 'Offers', count: figures?.offerList.length },
    { key: 'sent', label: 'Quotes sent', count: figures?.quoteList.length },
    {
      key: 'accepted',
      label: 'Quotes accepted',
      count: figures?.quoteList.filter((quote) => quote.accepted).length,
    },
    { key: 'diary', label: 'Diary', count: undefined },
  ] as const;
  const answered = figures ? figures.offers.accepted + figures.offers.declined + figures.offers.missed : 0;
  const initials = handyman.name
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('');
  return (
    <Shell
      label="Handyman"
      eyebrow="Handyman"
      title={handyman.name}
      about={[
        person?.skills.join(', '),
        person?.basePostcode ? `Home ${person.basePostcode}` : 'No home postcode',
        person?.radiusMiles ? `travels ${person.radiusMiles} miles` : null,
      ]
        .filter(Boolean)
        .join(' · ')}
      lead={
        person?.photoUrl ? (
          <img src={person.photoUrl} alt="" className="dk-face" />
        ) : (
          <span className="dk-face" aria-hidden="true">
            {initials}
          </span>
        )
      }
      action={
        person?.mobile ? (
          <a href={`tel:${person.mobile}`} className="dk-call">{`Call ${handyman.name.split(' ')[0]}`}</a>
        ) : undefined
      }
      fixed
      onClose={onClose}
    >
      {person && (
        <ul className="dk-flags" aria-label="What needs sorting">
          {flags.length ? (
            flags.map((flag) => <li key={flag}>{flag}</li>)
          ) : (
            <li className="dk-ok">Set up and ready for work</li>
          )}
        </ul>
      )}
      <Part title={`Last ${figures?.days ?? 30} days`}>
        <dl className="dk-figures dk-four">
          <div>
            <dt>Offers</dt>
            <dd>{figures ? figures.offers.sent : '–'}</dd>
            <small>
              {figures && answered
                ? `${Math.round((figures.offers.accepted / answered) * 100)}% accepted · ${figures.offers.missed} missed`
                : 'None answered yet'}
            </small>
          </div>
          <div>
            <dt>Answers in</dt>
            <dd>{figures?.answerMinutes != null ? waitLabel(figures.answerMinutes) : '–'}</dd>
            <small>Typical time to answer an offer</small>
          </div>
          <div>
            <dt>Quotes sent</dt>
            <dd>{figures ? figures.quotes.sent : '–'}</dd>
            <small>
              {figures?.quotes.medianMinutes != null
                ? `Typically ${waitLabel(figures.quotes.medianMinutes)} to approve`
                : 'None approved yet'}
            </small>
          </div>
          <div>
            <dt>Rating</dt>
            <dd>{figures?.rating != null ? `${figures.rating.toFixed(1)} / 5` : '–'}</dd>
            <small>{figures?.rating != null ? 'Set by the business' : 'Not rated yet'}</small>
          </div>
        </dl>
      </Part>
      <div className="dk-tabs" role="tablist" aria-label="His work">
        {tabs.map((one) => (
          <button
            key={one.key}
            type="button"
            role="tab"
            aria-selected={tab === one.key}
            onClick={() => setTab(one.key)}
          >
            {one.label}
            {one.count !== undefined && <span>{one.count}</span>}
          </button>
        ))}
      </div>
      <div className="dk-tabpanel" role="tabpanel">
        {tab === 'jobs' && (
          <>
            <p className="dk-week-line">
              <b>{`${handyman.bookedPercent ?? 0}% booked this week`}</b>
              <span>{formatPence(handyman.bookedPence)}</span>
            </p>
            <Rows
              empty="Nothing live with him."
              rows={handyman.customers.map((job) => ({
                key: job.jobId,
                jobId: job.jobId,
                title: job.title,
                about: [
                  job.district,
                  STAGE_LABELS[job.stage],
                  job.bookedDay ? `Booked ${DAY.format(new Date(`${job.bookedDay}T12:00:00Z`))}` : null,
                ]
                  .filter(Boolean)
                  .join(' · '),
              }))}
              onOpen={onOpen}
            />
          </>
        )}
        {tab === 'offers' && (
          <Rows
            empty="No offers sent to him in this time."
            rows={(figures?.offerList ?? []).map((offer) => ({
              key: offer.offerId,
              jobId: offer.jobId,
              title: offer.title,
              about: `Offered ${timeLabel(offer.offeredAt, now)}`,
              tag: offer.response ? OFFER_RESPONSE_LABELS[offer.response] : 'waiting',
              tone: offer.response === 'accepted' ? 'good' : offer.response ? 'bad' : 'wait',
            }))}
            onOpen={onOpen}
          />
        )}
        {(tab === 'sent' || tab === 'accepted') && (
          <Rows
            empty={
              tab === 'sent' ? 'He has sent no quotes in this time.' : 'No customer has accepted one yet.'
            }
            rows={(figures?.quoteList ?? [])
              .filter((quote) => tab === 'sent' || quote.accepted)
              .map((quote) => ({
                key: quote.jobId,
                jobId: quote.jobId,
                title: quote.title,
                about: `${formatPence(quote.totalPence)} · sent ${timeLabel(quote.approvedAt, now)}`,
                tag: quote.accepted ? 'accepted' : 'with customer',
                tone: quote.accepted ? 'good' : 'wait',
              }))}
            onOpen={onOpen}
          />
        )}
        {tab === 'diary' &&
          (canEdit ? (
            <DiaryRow
              partyId={handyman.partyId}
              booked={Object.fromEntries(handyman.week.map(({ day, am, pm }) => [day, { am, pm }]))}
            />
          ) : (
            <p className="dk-quiet">You cannot change his days.</p>
          ))}
      </div>
    </Shell>
  );
}

/** What happened, in the words Ben would use. Only these show as key moments. */
const MOMENTS: Record<string, string> = {
  'conversation.opened': 'Got in touch',
  'job.created': 'Enquiry became a job',
  'casefile.marked_scoped': 'Job scoped',
  'offer.made': 'Offered to a handyman',
  'assignment.made': 'A handyman took the job',
  'assignment.released': 'The handyman came off the job',
  'quote.version_approved': 'Quote approved',
  'quote.link_created': 'Quote sent to the customer',
  'checkout.paid': 'Customer paid',
  'payment.received': 'Payment received',
  'booking.confirmed': 'Job booked',
  'booking.moved': 'Booking moved',
  'job.completed': 'Job completed',
  'job.customer_signed_off': 'Customer signed off',
  'invoice.issued': 'Invoice issued',
  'invoice.paid': 'Invoice paid',
  'exception.raised': 'Needed Ben',
  'exception.resolved': 'Ben resolved it',
  'exception.refund_requested': 'Refund requested',
  'human.took_thread': 'Ben took over the chat',
  'human.released_thread': 'Ben handed the chat back',
  'call.ended': 'Call ended',
  'consent.recorded': 'Asked us to stop contact',
};
const BY: Record<string, string> = { person: 'a person', agent: 'the desk', system: 'the system' };
const CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

/** From a conversation with no job yet: the way to its customer. */
function CustomerLink({
  conversationId,
  onOpen,
}: {
  conversationId: string;
  onOpen: (target: DeskCardTarget) => void;
}) {
  const thread = useRoute('deskThread', { conversationId });
  if (!thread.data) return null;
  const partyId = thread.data.partyId;
  return (
    <button type="button" className="dk-link" onClick={() => onOpen({ kind: 'customer', partyId })}>
      See this customer's timeline
    </button>
  );
}

function CustomerCard({
  target,
  now,
  onOpen,
  onClose,
}: {
  target: Extract<DeskCardTarget, { kind: 'customer' }>;
  now: Date;
  onOpen: (target: DeskCardTarget) => void;
  onClose: () => void;
}) {
  const byJob = useRoute('deskJobCustomer', { jobId: target.jobId ?? '' }, { enabled: !!target.jobId });
  const byParty = useRoute(
    'deskCustomer',
    { partyId: target.partyId ?? '' },
    { enabled: !target.jobId && !!target.partyId },
  );
  const found = target.jobId ? byJob : byParty;
  const customer = found.data;
  const [tab, setTab] = useState<'timeline' | 'jobs'>('timeline');
  const [everything, setEverything] = useState(false);
  const [only, setOnly] = useState<string | null>(null);
  const phone = customer?.contact.find((one) => one.value.startsWith('+'));
  const email = customer?.contact.find((one) => one.value.includes('@'));
  const titles = new Map((customer?.jobs ?? []).map((job) => [job.jobId, job.title]));
  const events = (customer?.timeline ?? []).filter(
    (event) => (everything || MOMENTS[event.type]) && (!only || event.jobId === only),
  );
  const name = customer?.name ?? 'Customer';
  return (
    <Shell
      label="Customer"
      eyebrow="Customer"
      title={name}
      about={[phone?.value, email?.value].filter(Boolean).join(' · ') || undefined}
      lead={
        <span className="dk-face" aria-hidden="true">
          {name
            .split(' ')
            .map((part) => part[0])
            .slice(0, 2)
            .join('')}
        </span>
      }
      action={
        phone ? (
          <a href={`tel:${phone.value}`} className="dk-call">{`Call ${name.split(' ')[0]}`}</a>
        ) : undefined
      }
      fixed
      onClose={onClose}
    >
      {!customer ? (
        <p className="dk-quiet">
          {found.isError ? 'This customer could not be loaded.' : 'Loading the customer'}
        </p>
      ) : (
        <>
          <div className="dk-tabs" role="tablist" aria-label="This customer">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'timeline'}
              onClick={() => setTab('timeline')}
            >
              Timeline
            </button>
            <button type="button" role="tab" aria-selected={tab === 'jobs'} onClick={() => setTab('jobs')}>
              Jobs<span>{customer.jobs.length}</span>
            </button>
          </div>
          {tab === 'timeline' && (
            <div className="dk-filters">
              <span className="dk-seg dk-seg-sm">
                <button type="button" aria-pressed={!everything} onClick={() => setEverything(false)}>
                  Key moments
                </button>
                <button type="button" aria-pressed={everything} onClick={() => setEverything(true)}>
                  Everything
                </button>
              </span>
              {customer.jobs.length > 1 && (
                <select
                  aria-label="Which job"
                  value={only ?? ''}
                  onChange={(event) => setOnly(event.target.value || null)}
                >
                  <option value="">All jobs</option>
                  {customer.jobs.map((job) => (
                    <option key={job.jobId} value={job.jobId}>
                      {job.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
          <div className="dk-tabpanel dk-tall" role="tabpanel">
            {tab === 'timeline' &&
              (events.length ? (
                <ol className="dk-timeline">
                  {events.map((event) => (
                    <li key={event.id} className={MOMENTS[event.type] ? undefined : 'dk-minor'}>
                      <time dateTime={event.at}>{CLOCK.format(new Date(event.at))}</time>
                      <span>
                        <b>{MOMENTS[event.type] ?? wordsOf(event.type)}</b>
                        <small>
                          {event.jobId && titles.get(event.jobId) ? (
                            <button
                              type="button"
                              className="dk-link"
                              onClick={() => onOpen({ kind: 'job', jobId: event.jobId! })}
                            >
                              {titles.get(event.jobId)}
                            </button>
                          ) : null}
                          {` by ${BY[event.actor]}`}
                        </small>
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="dk-quiet">Nothing recorded yet.</p>
              ))}
            {tab === 'jobs' && (
              <Rows
                empty="No jobs yet: an enquiry only."
                rows={customer.jobs.map((job) => ({
                  key: job.jobId,
                  jobId: job.jobId,
                  title: job.title,
                  about: `${STAGE_LABELS[job.stage]} · opened ${timeLabel(job.createdAt, now)}`,
                }))}
                onOpen={onOpen}
              />
            )}
          </div>
        </>
      )}
    </Shell>
  );
}

type StacksOf = (
  items: readonly ExceptionItem[],
) => Record<string, { key: string; items: ExceptionItem[] }[]>;

export function DeskCard({
  target,
  home,
  now,
  canManage,
  canDecide,
  canEdit,
  stacksOf,
  onOpen,
  onClose,
}: {
  target: DeskCardTarget;
  home: DeskHomeView | undefined;
  now: Date;
  canManage: boolean;
  canDecide: boolean;
  canEdit: boolean;
  stacksOf: StacksOf;
  onOpen: (target: DeskCardTarget) => void;
  onClose: () => void;
}) {
  if (target.kind === 'job')
    return <JobCard jobId={target.jobId} canDecide={canDecide} now={now} onOpen={onOpen} onClose={onClose} />;
  if (target.kind === 'need')
    return (
      <NeedCard
        target={target}
        now={now}
        canManage={canManage}
        canDecide={canDecide}
        stacksOf={stacksOf}
        onOpen={onOpen}
        onClose={onClose}
      />
    );
  if (target.kind === 'customer')
    return <CustomerCard target={target} now={now} onOpen={onOpen} onClose={onClose} />;
  const handyman = home?.team.find((one) => one.partyId === target.partyId);
  if (!handyman) return null;
  return (
    <HandymanCard
      handyman={handyman}
      today={home?.day ?? ''}
      now={now}
      canEdit={canEdit}
      onOpen={onOpen}
      onClose={onClose}
    />
  );
}

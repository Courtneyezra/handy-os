/**
 * The cards of Ben's Today screen, shown one at a time on its stage: a thing that needs him, or a
 * note he opened (a job, a handyman, a customer, the opening invoices). A thing that needs him is
 * the job's card with what he has to decide, and its buttons, first; its conversation opens beside.
 *
 * It decides nothing itself: the job is the job sheet, the buttons are the exception card's, the
 * conversation is the thread, and the days are the diary, each as the API serves them.
 */
import type { DeskHomeView, ExceptionItem, HandymanProfileGap, HomeHandyman } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Message, OutlineIcon, Photos } from '@handy-os/ui';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link } from 'wouter';
import { useRoute } from '../api/hooks';
import { OFFER_RESPONSE_LABELS, plural, spanLabel, STAGE_LABELS, timeLabel, wordsOf } from '../lib/format';
import { DiaryRow } from './DeskAvailability';
import { ExceptionCard, OpeningInvoices } from './DeskExceptions';
import { chipOf, spansSeveral, stackTitle, tagOf, type CardChip, type Stack } from './deskStacks';
import { MoveJob } from './MoveJob';
import { ThreadControl } from './ThreadControl';

const DAY = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/** A note Ben opened over the pile: a job, a handyman, a customer, or the opening invoices. */
export type DeskCardTarget =
  | { kind: 'job'; jobId: string }
  | { kind: 'handyman'; partyId: string }
  | { kind: 'customer'; jobId?: string; partyId?: string }
  | { kind: 'invoices' };

/**
 * Set when Ben opens a card from a panel, so that card takes the focus once. A card that paging or
 * the queue brings up leaves the focus where it is.
 */
export type FocusAsked = { ref: RefObject<boolean>; token: number };

function useAskedFocus<T extends HTMLElement>({ ref, token }: FocusAsked) {
  const card = useRef<T>(null);
  useEffect(() => {
    if (!ref.current) return;
    (ref as { current: boolean }).current = false;
    card.current?.focus();
  }, [ref, token]);
  return card;
}

export const Chip = ({ kind }: { kind: CardChip }) => (
  <span className={`hb-chip hb-chip-${kind.toLowerCase()}`}>{kind}</span>
);

export const AsideButton = ({ onClick }: { onClick: () => void }) => (
  <button type="button" className="hb-icon" onClick={onClick} aria-label="Put aside" title="Put aside">
    <OutlineIcon>
      <path d="M5 12h14" />
    </OutlineIcon>
  </button>
);

function Shell({
  label,
  eyebrow,
  title,
  about,
  lead,
  action,
  focus,
  onClose,
  children,
}: {
  label: string;
  /** Said beside the chip when it adds to it: a job's stage. */
  eyebrow?: string;
  /** Left out when what the card holds is headed already. */
  title?: string;
  about?: string;
  /** A picture beside the title: a handyman's photo. */
  lead?: ReactNode;
  /** One button beside the close: calling him. */
  action?: ReactNode;
  focus: FocusAsked;
  onClose: () => void;
  children: ReactNode;
}) {
  const card = useAskedFocus<HTMLElement>(focus);
  return (
    <section ref={card} aria-label={label} tabIndex={-1} className="hb-card">
      <div className="hb-card-meta">
        <Chip kind="Note" />
        <span className="hb-mono">{eyebrow ?? label}</span>
        <button type="button" className="hb-icon" onClick={onClose} aria-label="Close">
          <OutlineIcon>
            <path d="M18 6 6 18M6 6l12 12" />
          </OutlineIcon>
        </button>
      </div>
      {title && (
        <header className="hb-card-head">
          {lead}
          <span className="hb-card-title">
            <h2>{title}</h2>
            {about && <span>{about}</span>}
          </span>
          {action}
        </header>
      )}
      <div className="hb-card-body">{children}</div>
    </section>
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
          {message.button && <small className="dk-quiet">{`Button: ${message.button}`}</small>}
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
  conversation,
  onOpen,
}: {
  jobId: string;
  canDecide: boolean;
  now: Date;
  /** Whether the card carries the conversation itself: a card on the pile opens it beside instead. */
  conversation: boolean;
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
      {conversation && (
        <Part title="Conversation">
          <LastMessages jobId={jobId} canDecide={canDecide} />
        </Part>
      )}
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
  focus,
  onOpen,
  onClose,
}: {
  jobId: string;
  canDecide: boolean;
  now: Date;
  focus: FocusAsked;
  onOpen: (target: DeskCardTarget) => void;
  onClose: () => void;
}) {
  const sheet = useRoute('jobSheet', { jobId });
  const job = sheet.data?.job;
  return (
    <Shell
      label="Job"
      eyebrow={job ? STAGE_LABELS[job.stage] : undefined}
      title={job?.title ?? 'Job'}
      about={sheet.data?.lead ? `With ${sheet.data.lead.name}` : job ? 'Nobody holds it yet' : undefined}
      focus={focus}
      onClose={onClose}
    >
      <JobBody jobId={jobId} canDecide={canDecide} now={now} conversation onOpen={onOpen} />
    </Shell>
  );
}

/** Whose cards a stack holds and where its conversation is, as the card and the panel beside it read them. */
export function conversationOf(stack: Stack | undefined) {
  const first = stack?.items[0];
  const jobId = first?.job?.jobId;
  const conversationId = first?.conversationId ?? undefined;
  return first && (jobId || conversationId) ? { name: first.customerName, jobId, conversationId } : null;
}

/** The card on top of the pile: what needs Ben on one customer, and every button that decides it. */
export function NeedCard({
  stack,
  title,
  now,
  canManage,
  canDecide,
  refundLimitPence,
  conversationOpen,
  focus,
  onConversation,
  onAside,
  onDone,
  doneWords,
  onOpen,
}: {
  /** Undefined once its last card has left the queue. */
  stack: Stack | undefined;
  /** What the card was headed, kept for when it has left the queue. */
  title: string;
  now: Date;
  canManage: boolean;
  canDecide: boolean;
  refundLimitPence: number | undefined;
  conversationOpen: boolean;
  focus: FocusAsked;
  onConversation: () => void;
  onAside: () => void;
  onDone: () => void;
  doneWords: string;
  onOpen: (target: DeskCardTarget) => void;
}) {
  const card = useAskedFocus<HTMLElement>(focus);
  const [first, ...older] = stack?.items ?? [];
  const jobId = first?.job?.jobId;
  // One customer's cards about several jobs or conversations: the card is the customer's, as its row
  // is, and each card under it says which job it is about.
  const several = spansSeveral(stack?.items ?? []);
  const aboutOf = (item: ExceptionItem) =>
    several ? <p className="dv-about">{item.job?.title ?? 'New enquiry'}</p> : null;
  const about =
    !several && first && first.job && first.customerName !== first.job.title ? first.customerName : null;
  const exception = (item: ExceptionItem) => (
    <ExceptionCard
      key={item.id}
      item={item}
      rank={1}
      now={now}
      canManage={canManage}
      refundLimitPence={refundLimitPence}
      slim
    />
  );
  return (
    <section ref={card} aria-label="Needs you" tabIndex={-1} className="hb-card">
      {first && (
        <div className="hb-card-meta">
          <Chip kind={chipOf(first)} />
          <span className="hb-mono">
            {[tagOf(first), first.job?.area, spanLabel(new Date(first.since), now)]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <AsideButton onClick={onAside} />
        </div>
      )}
      <header className="hb-card-head">
        <span className="hb-card-title">
          <h2>{stack ? stackTitle(stack.items) : title}</h2>
          {about && <span>{about}</span>}
        </span>
      </header>
      <div className="hb-card-body">
        {first ? (
          <section className="dk-decide" aria-label="What needs you">
            {aboutOf(first)}
            {exception(first)}
            {older.length > 0 && (
              <details className="dv-older">
                <summary>{`${plural(older.length, 'older card')} for this ${
                  older.some((item) => item.job?.jobId !== first.job?.jobId) ? 'customer' : 'job'
                }`}</summary>
                <ol className="hs-stack">
                  {older.map((item) => (
                    <li key={item.id}>
                      {aboutOf(item)}
                      {exception(item)}
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </section>
        ) : (
          <p className="dk-done" role="status">
            Done. Nothing more needs you here.
          </p>
        )}
        {jobId ? (
          <JobBody jobId={jobId} canDecide={canDecide} now={now} conversation={false} onOpen={onOpen} />
        ) : (
          first?.conversationId && <CustomerLink conversationId={first.conversationId} onOpen={onOpen} />
        )}
      </div>
      <footer className="hb-card-foot">
        {!first && (
          <button type="button" className="hb-btn" onClick={onDone}>
            {doneWords}
          </button>
        )}
        {conversationOf(stack) && (
          <button type="button" className="hb-btn" aria-expanded={conversationOpen} onClick={onConversation}>
            {conversationOpen ? 'Hide conversation' : 'Open conversation'}
          </button>
        )}
      </footer>
    </section>
  );
}

/** The customer's thread, beside the card, or in its place on a phone. */
export function ConversationSide({
  of,
  canDecide,
  onClose,
}: {
  of: NonNullable<ReturnType<typeof conversationOf>>;
  canDecide: boolean;
  onClose: () => void;
}) {
  return (
    <aside aria-label={`Conversation with ${of.name}`} className="hb-thread">
      <header>
        <h2>{of.name}</h2>
        <button type="button" className="hb-icon" onClick={onClose} aria-label="Close conversation">
          <OutlineIcon>
            <path d="M18 6 6 18M6 6l12 12" />
          </OutlineIcon>
        </button>
      </header>
      <div className="hb-thread-body">
        {of.jobId ? (
          <LastMessages key={of.jobId} jobId={of.jobId} canDecide={canDecide} />
        ) : (
          <ThreadControl key={of.conversationId} conversationId={of.conversationId} />
        )}
      </div>
    </aside>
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
  working_week: 'No confirmed working week',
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
  focus,
  onOpen,
  onClose,
}: {
  handyman: HomeHandyman;
  today: string;
  now: Date;
  canEdit: boolean;
  focus: FocusAsked;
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
      focus={focus}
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
  focus,
  onOpen,
  onClose,
}: {
  target: Extract<DeskCardTarget, { kind: 'customer' }>;
  now: Date;
  focus: FocusAsked;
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
      focus={focus}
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

export function DeskCard({
  target,
  home,
  now,
  canDecide,
  canEdit,
  focus,
  onOpen,
  onClose,
}: {
  target: DeskCardTarget;
  home: DeskHomeView | undefined;
  now: Date;
  canDecide: boolean;
  canEdit: boolean;
  focus: FocusAsked;
  onOpen: (target: DeskCardTarget) => void;
  onClose: () => void;
}) {
  const shared = { focus, onOpen, onClose };
  if (target.kind === 'job')
    return <JobCard key={target.jobId} jobId={target.jobId} canDecide={canDecide} now={now} {...shared} />;
  if (target.kind === 'customer')
    return <CustomerCard key={target.jobId ?? target.partyId} target={target} now={now} {...shared} />;
  if (target.kind === 'invoices')
    return (
      <Shell label="Money" focus={focus} onClose={onClose}>
        <OpeningInvoices />
      </Shell>
    );
  const handyman = home?.team.find((one) => one.partyId === target.partyId);
  if (!handyman) return null;
  return (
    <HandymanCard
      key={handyman.partyId}
      handyman={handyman}
      today={home?.day ?? ''}
      now={now}
      canEdit={canEdit}
      {...shared}
    />
  );
}

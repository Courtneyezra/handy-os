/**
 * The cards of Ben's Today screen, shown one at a time on its stage: a thing that needs him, or a
 * note he opened (a job, a handyman, a customer, the opening invoices). A thing that needs him is
 * the job's card with what he has to decide, and its buttons, first; its conversation opens beside.
 *
 * It decides nothing itself: the job is the job sheet, the buttons are the exception card's, the
 * conversation is the thread, and the days are the diary, each as the API serves them.
 */
import type {
  DeskHomeView,
  ExceptionItem,
  HandymanProfileGap,
  HeldException,
  HomeHandyman,
  JobStage,
} from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { OutlineIcon } from '@handy-os/ui';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link } from 'wouter';
import { useRoute } from '../api/hooks';
import { OFFER_RESPONSE_LABELS, plural, spanLabel, STAGE_LABELS, timeLabel, wordsOf } from '../lib/format';
import { useRing } from './CallButton';
import { CompletionRefund, unhappyCheckOf } from './CompletionCheck';
import { ConversationThread } from './ConversationThread';
import { DiaryRow } from './DeskAvailability';
import { ExceptionCard, OpeningInvoices } from './DeskExceptions';
import { faceLabel, hasNoCustomer } from './deskFaces';
import { jobFaceOf } from './deskJobFace';
import { Decision, Facts, Panel, StageTrack, usePhoneWidth } from './deskPanels';
import { NudgeButton } from './DeskRails';
import { chipOf, spansSeveral, stackTitle, type CardChip, type Stack } from './deskStacks';
import { DeskJobMoney } from './JobMoney';
import { ForBen } from './JobSheet';
import { MarkScoped } from './MarkScoped';
import { MoveJob } from './MoveJob';
import { ThreadControl } from './ThreadControl';
import { ThreadEntry } from './ThreadEntry';

const DAY = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/** What Ben opened over the pile: a job, a handyman, a customer, the opening invoices, or a note. */
export type DeskCardTarget =
  | { kind: 'job'; jobId: string }
  | { kind: 'handyman'; partyId: string }
  | { kind: 'customer'; jobId?: string; partyId?: string }
  | { kind: 'invoices' }
  | { kind: 'note'; key: string; title: string };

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

export const Chip = ({ kind, label }: { kind: CardChip; label?: string | undefined }) => (
  <span className={`hb-chip hb-chip-${kind.toLowerCase()}`}>{label ?? kind}</span>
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
  title,
  about,
  lead,
  action,
  focus,
  onClose,
  children,
}: {
  label: string;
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
        <span className="hb-mono">{label}</span>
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
function LastMessages({ jobId }: { jobId: string }) {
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
        <ThreadEntry key={message.id} conversationId={conversationId} message={message} />
      ))}
      {thread.data && messages.length === 0 && <p className="dk-quiet">No messages yet.</p>}
    </div>
  );
}

/** The stages before money has moved, the only ones a price can still be made by hand at. */
const UNPRICED: ReadonlySet<JobStage> = new Set(['enquiry', 'scoping', 'chat_scoping', 'quoted']);

/** The bar fixed under every card: the chat, a call, a quote made by hand, and the rarer steps. */
function Bar({
  jobId,
  conversationId,
  name,
  canDecide,
  chat,
  onChat,
  more,
  onMore,
}: {
  jobId: string | undefined;
  conversationId: string | undefined;
  name: string;
  canDecide: boolean;
  chat: boolean;
  onChat: () => void;
  more: boolean;
  onMore: () => void;
}) {
  const sheet = useRoute('jobSheet', { jobId: jobId ?? '' }, { enabled: !!jobId });
  const stage = sheet.data?.job.stage;
  const quote = useRoute(
    'deskManualQuote',
    { jobId: jobId ?? '' },
    { enabled: canDecide && !!stage && UNPRICED.has(stage) },
  );
  const call = useRing(jobId ? { jobId } : { conversationId }, name);
  return (
    <>
      {call.line && (
        <p className="dp-said" role={call.failed ? 'alert' : 'status'}>
          {call.line}
        </p>
      )}
      <div className="dp-bar">
        <button type="button" className="hb-btn" aria-expanded={chat} onClick={onChat}>
          Chat
        </button>
        {call.can && (
          <button type="button" className="hb-btn" disabled={call.busy} onClick={call.ring}>
            Call
          </button>
        )}
        {jobId && quote.data?.available && (
          <Link href={`/desk/jobs/${jobId}/manual-quote`} className="hb-btn">
            Make a quote
          </Link>
        )}
        <button type="button" className="hb-btn" aria-expanded={more} onClick={onMore}>
          More
        </button>
      </div>
    </>
  );
}

/** The rarer steps on a card's job or conversation. */
function More({
  jobId,
  conversationId,
  exceptionId,
  unhappy,
  canDecide,
  now,
  onOpen,
}: {
  jobId: string | undefined;
  conversationId: string | undefined;
  exceptionId?: string | undefined;
  /** The card above is an unhappy completion check: its own refund sits here, and no second one. */
  unhappy?: HeldException | undefined;
  canDecide: boolean;
  now: Date;
  onOpen: (target: DeskCardTarget) => void;
}) {
  const sheet = useRoute('jobSheet', { jobId: jobId ?? '' }, { enabled: !!jobId });
  const booking = sheet.data?.booking;
  return (
    <section className="dp-more" aria-label="More">
      {canDecide && jobId && booking && (
        <details className="dk-fold">
          <summary>Move the booking</summary>
          <MoveJob jobId={jobId} booking={booking} handymanName={sheet.data?.lead?.name ?? null} now={now} />
        </details>
      )}
      {unhappy && (
        <details className="dk-fold">
          <summary>Refund money already paid</summary>
          <CompletionRefund item={unhappy} />
        </details>
      )}
      {canDecide && jobId && (
        <details className="dk-fold">
          <summary>{unhappy ? 'Open a complaint' : 'Refund or open a complaint'}</summary>
          <ForBen jobId={jobId} refunds={!unhappy} />
        </details>
      )}
      {canDecide && jobId && sheet.data && (
        <MarkScoped key={jobId} jobId={jobId} stage={sheet.data.job.stage} label="Mark ready to price" />
      )}
      {canDecide && (jobId || conversationId) && (
        <ThreadControl
          {...(jobId ? { jobId } : { conversationId: conversationId! })}
          compact
          takeLabel="Take over the chat"
        />
      )}
      {exceptionId && (
        <Link href={`/desk/item/${encodeURIComponent(exceptionId)}`} className="dk-link">
          The full card
        </Link>
      )}
      {jobId ? (
        <>
          <Link href={`/jobs/${jobId}`} className="dk-link">
            The full job
          </Link>
          <button type="button" className="dk-link" onClick={() => onOpen({ kind: 'customer', jobId })}>
            The customer’s history
          </button>
        </>
      ) : (
        conversationId && <CustomerLink conversationId={conversationId} onOpen={onOpen} />
      )}
    </section>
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
  const card = useAskedFocus<HTMLElement>(focus);
  const sheet = useRoute('jobSheet', { jobId });
  const byJob = useRoute('deskJobThread', { jobId });
  const conversationId = byJob.data?.conversationId ?? '';
  const thread = useRoute('deskThread', { conversationId }, { enabled: !!conversationId });
  const home = useRoute('deskHome');
  const phone = usePhoneWidth();
  const people = useRoute('deskHandymen', undefined, { enabled: phone });
  const [chat, setChat] = useState(false);
  const [more, setMore] = useState(false);
  const data = sheet.data;
  const face = data
    ? jobFaceOf(
        data,
        { conversationId, control: thread.data?.control, messages: thread.data?.messages ?? [] },
        now,
      )
    : null;
  const lead = data?.lead;
  const mobile = people.data?.people.find((person) => person.partyId === lead?.partyId)?.mobile;
  const nudge = home.data?.proposals.find(
    (proposal) => proposal.kind === 'nudge' && proposal.jobId === jobId,
  );
  const callHandyman =
    face?.point === 'booked' || face?.point === 'on_the_day'
      ? phone && lead && mobile
        ? mobile
        : null
      : null;
  const main =
    !data || !face ? null : face.point === 'pricing' ? (
      <Link href={`/jobs/${jobId}`} className="hs-btn hs-btn-dark">
        See the draft
      </Link>
    ) : face.point === 'handyman_turn' && canDecide && nudge?.kind === 'nudge' ? (
      <NudgeButton item={nudge} />
    ) : face.point === 'booked' && canDecide && data.booking ? (
      <details className="dk-fold dp-main">
        <summary>Move the booking</summary>
        <MoveJob jobId={jobId} booking={data.booking} handymanName={lead?.name ?? null} now={now} />
      </details>
    ) : null;
  const about = [data?.visit?.customerName, data?.job.area].filter(Boolean).join(' · ');
  return (
    <section ref={card} aria-label="Job" tabIndex={-1} className="hb-card">
      <div className="hb-card-meta">
        <Chip kind="Note" label={face?.label} />
        <span className="hb-mono">{data ? spanLabel(new Date(data.job.createdAt), now) : ''}</span>
        <button type="button" className="hb-icon" onClick={onClose} aria-label="Close">
          <OutlineIcon>
            <path d="M18 6 6 18M6 6l12 12" />
          </OutlineIcon>
        </button>
      </div>
      <header className="hb-card-head">
        <span className="hb-card-title">
          <h2>{data?.job.title ?? 'Job'}</h2>
          {about && <span>{about}</span>}
        </span>
      </header>
      <div className="hb-card-body">
        {!data || !face ? (
          <p className="dk-quiet">{sheet.isError ? 'The job could not be loaded.' : 'Loading the job'}</p>
        ) : (
          <>
            <StageTrack stage={data.job.stage} priced={face.point === 'pricing'} />
            <Decision>{face.decision}</Decision>
            <Facts facts={face.facts} />
            {face.panels}
            {face.point === 'finished' && <DeskJobMoney jobId={jobId} />}
            <div className="hs-row dp-buttons">
              {main}
              {callHandyman && (
                <a href={`tel:${callHandyman}`} className="hs-btn hs-btn-ghost">
                  {`Call ${lead!.name.split(' ')[0]}`}
                </a>
              )}
              {!main && !callHandyman && (
                <button type="button" className="hs-btn hs-btn-dark" onClick={onClose}>
                  Got it
                </button>
              )}
            </div>
          </>
        )}
        {chat && (
          <Panel title="Conversation">
            <LastMessages jobId={jobId} />
          </Panel>
        )}
        {more && (
          <More jobId={jobId} conversationId={undefined} canDecide={canDecide} now={now} onOpen={onOpen} />
        )}
      </div>
      <footer className="hb-card-foot">
        <Bar
          jobId={jobId}
          conversationId={undefined}
          name={data?.visit?.customerName?.split(' ')[0] ?? 'The customer'}
          canDecide={canDecide}
          chat={chat}
          onChat={() => setChat(!chat)}
          more={more}
          onMore={() => setMore(!more)}
        />
      </footer>
    </section>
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
  const [said, setSaid] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  // One customer's cards about several jobs or conversations: the card is the customer's, as its row
  // is, and each card under it says which job it is about.
  const several = spansSeveral(stack?.items ?? []);
  const aboutOf = (item: ExceptionItem) =>
    several ? <p className="dv-about">{item.job?.title ?? 'New enquiry'}</p> : null;
  const about = first
    ? [
        !several && first.customerName !== first.job?.title ? first.customerName : null,
        several ? null : first.job?.area,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';
  const exception = (item: ExceptionItem, under: boolean) => (
    <ExceptionCard
      key={item.id}
      item={item}
      rank={1}
      now={now}
      canManage={canManage}
      refundLimitPence={refundLimitPence}
      slim
      older={under}
      onSaid={setSaid}
      {...(under ? {} : { onAside })}
    />
  );
  const conversation = conversationOf(stack);
  const conversationId = first?.conversationId ?? undefined;
  return (
    <section ref={card} aria-label="Needs you" tabIndex={-1} className="hb-card">
      {first && (
        <div className="hb-card-meta">
          <Chip kind={chipOf(first)} label={faceLabel(first)} />
          <span className="hb-mono">{spanLabel(new Date(first.since), now)}</span>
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
        {said && (
          <p className="dp-said" role="status">
            {said}
          </p>
        )}
        {first ? (
          <section className="dk-decide" aria-label="What needs you">
            {aboutOf(first)}
            {exception(first, false)}
            {older.length > 0 && (
              <details className="dv-older">
                <summary>{`${plural(older.length, 'older card')} for this ${
                  older.some((item) => item.job?.jobId !== first.job?.jobId) ? 'customer' : 'job'
                }`}</summary>
                <ol className="hs-stack">
                  {older.map((item) => (
                    <li key={item.id}>
                      {aboutOf(item)}
                      {exception(item, true)}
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
        {more && first && (
          <More
            jobId={jobId}
            conversationId={conversationId}
            exceptionId={first.id}
            unhappy={unhappyCheckOf(first)}
            canDecide={canDecide}
            now={now}
            onOpen={onOpen}
          />
        )}
      </div>
      <footer className="hb-card-foot">
        {!first && (
          <button type="button" className="hb-btn" onClick={onDone}>
            {doneWords}
          </button>
        )}
        {first && !hasNoCustomer(first) && conversation && (
          <Bar
            jobId={jobId}
            conversationId={conversationId}
            name={first.customerName.split(' ')[0]!}
            canDecide={canDecide}
            chat={conversationOpen}
            onChat={onConversation}
            more={more}
            onMore={() => setMore(!more)}
          />
        )}
      </footer>
    </section>
  );
}

/** The customer's thread, beside the card, or in its place on a phone. */
export function ConversationSide({
  of,
  onClose,
}: {
  of: NonNullable<ReturnType<typeof conversationOf>>;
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
          <LastMessages key={of.jobId} jobId={of.jobId} />
        ) : (
          <ConversationThread key={of.conversationId} conversationId={of.conversationId!} />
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
  /** A note's card is the stack's own, drawn by the screen. */
  target: Exclude<DeskCardTarget, { kind: 'note' }>;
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

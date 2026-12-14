/**
 * The cards of Ben's Today screen, shown one at a time on its stage: a thing that needs him, or a
 * note he opened (a job, a customer, the opening invoices). A thing that needs him is
 * the job's card with what he has to decide, and its buttons, first; its conversation opens beside.
 *
 * It decides nothing itself: the job is the job sheet, the buttons are the exception card's and the
 * conversation is the thread, each as the API serves them.
 */
import {
  exceptionTitle,
  type Channel,
  routeOpenTo,
  type DeskCustomerRecordView,
  type DeskCustomerView,
  type DeskMessageOutcome,
  type ExceptionItem,
  type HeldException,
  type JobStage,
} from '@handy-os/contracts';
import { Message, OutlineIcon, Photos } from '@handy-os/ui';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link } from 'wouter';
import { useRoute } from '../api/hooks';
import { quotePath } from '../lib/deskQuote';
import { plural, poundsLabel, spanLabel, STAGE_LABELS, timeLabel, wordsOf } from '../lib/format';
import { useRing } from './CallButton';
import { CardWriter, ChatWriter, type Asked, type WriteAsk } from './ChatWriter';
import { CompletionRefund, unhappyCheckOf } from './CompletionCheck';
import { ConversationThread } from './ConversationThread';
import { CharacterAvatar, CharacterLine } from './CustomerCharacter';
import { ExceptionCard, OpeningInvoices } from './DeskExceptions';
import { HomeRecord } from './DeskHomeRecord';
import {
  CallExtras,
  callWords,
  Notes,
  Photos as RecordPhotos,
  readersOf,
  type RecordCall,
} from './DeskRecord';
import { aboutHandyman, faceLabel, hasNoCustomer } from './deskFaces';
import { jobFaceOf } from './deskJobFace';
import { Decision, Facts, Panel, StageTrack, usePhoneWidth } from './deskPanels';
import { NudgeButton } from './DeskRails';
import { chipOf, spansSeveral, stackTitle, type CardChip, type Stack } from './deskStacks';
import { EraseCustomer } from './EraseCustomer';
import { InvoicesTab, jobDetail, MoneyLine, QuotesTab } from './DeskMoney';
import { DeskJobMoney } from './JobMoney';
import { IgnoredSender } from './IgnoredSender';
import { ForBen } from './JobSheet';
import { MarkScoped } from './MarkScoped';
import { MoveJob } from './MoveJob';
import { ThreadControl } from './ThreadControl';
import { ThreadEntry } from './ThreadEntry';

/** What Ben opened over the pile: a job, a customer, the opening invoices, or a note. */
export type DeskCardTarget =
  | { kind: 'job'; jobId: string }
  | { kind: 'customer'; jobId?: string; partyId?: string; conversationId?: string }
  | { kind: 'invoices' }
  /** A home's record, opened from a customer, a job or the Landlords view. */
  | { kind: 'home'; propertyId: string }
  /** A team email, opened on the stage as the Email tab opens one. */
  | { kind: 'email'; emailId: string }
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
  foot,
  children,
}: {
  label: string;
  /** Held in view under the card. */
  foot?: ReactNode;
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
      {foot && <footer className="hb-card-foot">{foot}</footer>}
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

/** A message not gone yet, with the words on the button that sends it: the box under a chat has a Send too. */
export interface PendingMessage {
  words: string;
  button: string;
}

/** The last few messages, so Ben reads where the customer is without the whole thread. */
function LastMessages({
  jobId,
  pending,
  unsaid = 'No conversation on this job.',
}: {
  jobId: string;
  /** Drawn after the last one. */
  pending?: PendingMessage | undefined;
  unsaid?: string | undefined;
}) {
  const byJob = useRoute('deskJobThread', { jobId });
  const conversationId = byJob.data?.conversationId ?? '';
  const thread = useRoute('deskThread', { conversationId }, { enabled: !!conversationId });
  const [all, setAll] = useState(false);
  const waiting = pending && (
    <div className="hq-pending">
      <Message from="ai" meta={`Goes when you press ${pending.button}`}>
        {pending.words}
      </Message>
    </div>
  );
  if (!conversationId)
    return (
      <div className="dk-thread">
        <p className="dk-quiet">{unsaid}</p>
        {waiting}
      </div>
    );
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
      {waiting}
      <NewestInView count={messages.length + (pending ? 1 : 0)} />
    </div>
  );
}

/**
 * Put after a chat's messages. A card scrolls as one, so the newest is brought into view as the chat
 * opens and after Ben sends; otherwise only if it was in view already, so he keeps his place.
 */
function NewestInView({ count }: { count: number }) {
  const end = useRef<HTMLSpanElement>(null);
  const follow = useRef(true);
  const opened = useRef(false);
  // Optional: the test DOM has no scrolling.
  const show = () => end.current?.scrollIntoView?.({ block: 'nearest' });
  useEffect(() => {
    const mark = end.current!;
    const chat = mark.closest('.hb-card, .hb-thread');
    const sending = (event: Event) => {
      if ((event.target as Element).matches('.hb-writer')) follow.current = true;
    };
    chat?.addEventListener('submit', sending);
    // The test DOM has neither observer.
    const seen =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver((entries) => (follow.current = entries.at(-1)!.isIntersecting));
    seen?.observe(mark);
    // The writing box under the card changes the card's height, as when its "Sent" line appears.
    const card = mark.closest('.hb-card-body');
    const sizes =
      !card || typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(() => opened.current && follow.current && show());
    if (card) sizes?.observe(card);
    return () => {
      chat?.removeEventListener('submit', sending);
      seen?.disconnect();
      sizes?.disconnect();
    };
  }, []);
  // A layout effect: `follow` must still say where he was before the new message moved the end.
  useLayoutEffect(() => {
    if (!count) return;
    if (!opened.current || follow.current) show();
    opened.current = true;
  }, [count]);
  return <span ref={end} className="dk-end" />;
}

/** A conversation with no job, shown inside a card. */
function CardThread({ conversationId }: { conversationId: string }) {
  const thread = useRoute('deskThread', { conversationId });
  return (
    <>
      <ConversationThread conversationId={conversationId} />
      <NewestInView count={thread.data?.messages.length ?? 0} />
    </>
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
  const phone = usePhoneWidth();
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
        {phone && call.can && (
          <button type="button" className="hb-btn" disabled={call.busy} onClick={call.ring}>
            Call
          </button>
        )}
        {/* A job at scoping can hold a draft, so the words come from whether the job holds a quote. */}
        {jobId && quote.data?.available && (
          <Link href={quotePath(jobId)} className="hb-btn">
            {quote.data.quote === 'none' ? 'Make a quote' : 'Change quote'}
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
  write,
}: {
  /** A way to write to the customer that is not the card's main button. */
  write?: { label: string; press: () => void } | undefined;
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
      {write && (
        <button type="button" className="dk-link" onClick={write.press}>
          {write.label}
        </button>
      )}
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
  const [asked, setAsked] = useState<Asked>();
  const [more, setMore] = useState(false);
  const write = () => {
    setChat(true);
    setAsked((last) => ({ n: (last?.n ?? 0) + 1 }));
  };
  const toggleChat = () => {
    setAsked(undefined);
    setChat(!chat);
  };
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
  // The points where the next thing is Ben's own word to the customer.
  const theirTurn =
    face &&
    (face.point === 'new' ||
      face.point === 'chatting' ||
      face.point === 'quoted' ||
      face.point === 'closed' ||
      (face.point === 'paid' && !lead));
  const underMore =
    face?.point === 'handyman_turn'
      ? 'Answer it yourself'
      : face?.point === 'on_the_day'
        ? 'Write to the customer'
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
    ) : theirTurn && conversationId ? (
      <button type="button" className="hs-btn hs-btn-dark" onClick={write}>
        Write to the customer
      </button>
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
            {data.desk?.home && (
              <button
                type="button"
                className="dk-link dr-address"
                onClick={() => onOpen({ kind: 'home', propertyId: data.desk!.home!.propertyId })}
              >
                {data.desk.home.address}
              </button>
            )}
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
          <More
            jobId={jobId}
            conversationId={undefined}
            canDecide={canDecide}
            now={now}
            onOpen={onOpen}
            write={underMore && conversationId ? { label: underMore, press: write } : undefined}
          />
        )}
      </div>
      <footer className="hb-card-foot">
        {chat && conversationId && (
          <ChatWriter
            key={conversationId}
            conversationId={conversationId}
            jobId={jobId}
            name={data?.visit?.customerName?.split(' ')[0] ?? 'the customer'}
            asked={asked}
            onBack={toggleChat}
          />
        )}
        <Bar
          jobId={jobId}
          conversationId={undefined}
          name={data?.visit?.customerName?.split(' ')[0] ?? 'The customer'}
          canDecide={canDecide}
          chat={chat}
          onChat={toggleChat}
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
  onWrite,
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
  onWrite: (ask: WriteAsk) => void;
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
    several ? <p className="dv-about">{exceptionTitle(item) ?? 'New enquiry'}</p> : null;
  const about = first
    ? [
        aboutHandyman(first) ? 'Handyman' : null,
        !several && !aboutHandyman(first) && first.customerName !== first.job?.title
          ? first.customerName
          : null,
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
      onWrite={onWrite}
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

/** The photos on a job, as its card shows them. */
function JobPhotos({ jobId }: { jobId: string }) {
  const sheet = useRoute('jobSheet', { jobId });
  const stills = sheet.data?.photos.filter((photo) => photo.kind !== 'customer_video' && photo.url) ?? [];
  if (!stills.length) return null;
  return (
    <Part title="Photos">
      <Photos
        size={72}
        items={stills.map((photo, index) => ({ src: photo.url!, alt: `Photo ${index + 1}` }))}
      />
    </Part>
  );
}

/** The customer's thread, beside the card, or in its place on a phone. */
export function ConversationSide({
  of,
  asked,
  onClose,
  closeLabel = 'Close conversation',
  pending,
  photos = false,
  unsaid,
}: {
  of: NonNullable<ReturnType<typeof conversationOf>>;
  asked?: Asked | undefined;
  /** Left out where the card beside it always keeps the conversation. */
  onClose?: (() => void) | undefined;
  closeLabel?: string;
  pending?: PendingMessage | undefined;
  /** Whether the job's photos sit under the thread, where the card beside does not show them. */
  photos?: boolean;
  /** Said in place of the usual words where the job has no conversation yet. */
  unsaid?: string | undefined;
}) {
  return (
    <aside aria-label={`Conversation with ${of.name}`} className="hb-thread">
      <header>
        <h2>{of.name}</h2>
        {onClose && (
          <button
            type="button"
            className="hb-icon"
            onClick={onClose}
            aria-label={closeLabel}
            title={closeLabel}
          >
            <OutlineIcon>
              <path d="M18 6 6 18M6 6l12 12" />
            </OutlineIcon>
          </button>
        )}
      </header>
      <div className="hb-thread-body">
        {of.jobId ? (
          <LastMessages key={of.jobId} jobId={of.jobId} pending={pending} unsaid={unsaid} />
        ) : (
          <ConversationThread key={of.conversationId} conversationId={of.conversationId!} />
        )}
        {photos && of.jobId && <JobPhotos jobId={of.jobId} />}
      </div>
      <CardWriter
        jobId={of.jobId}
        conversationId={of.conversationId}
        name={of.name.split(' ')[0]!}
        asked={asked}
        onBack={onClose}
      />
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
  /** Where the job is, when its home has a record to open. */
  propertyId?: string | null;
  address?: string | null;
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
          {row.propertyId && row.address && (
            <button
              type="button"
              className="dk-link dr-address"
              onClick={() => onOpen({ kind: 'home', propertyId: row.propertyId! })}
            >
              {row.address}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** What happened, in the words Ben would use. These and the message lines show as key moments. */
const MOMENTS: Record<string, string> = {
  'job.created': 'Enquiry became a job',
  'casefile.marked_scoped': 'Job scoped',
  'offer.made': 'Offered to a handyman',
  'assignment.made': 'A handyman took the job',
  'assignment.released': 'The handyman came off the job',
  'quote.version_approved': 'Quote approved',
  'quote.link_created': 'Quote sent to the customer',
  'quote.opened': 'Opened the quote',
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
  'turn.held_for_job': 'Held for Ben to pick the job',
  'turn.complaint_passed': 'Complaint passed to the handyman',
  'turn.hold_done': 'Ben closed the held message',
  'call.ended': 'Call ended',
  'consent.recorded': 'Asked us to stop contact',
};
/** Plain names for what shows only under Everything and would not read as its record name. */
const MINOR: Record<string, string> = { 'turn.redacted': 'Message words removed' };
/** What became of a message. `by` is set where who sent ours is worth saying. */
const MESSAGES: Record<DeskMessageOutcome, { words: string; by?: true }> = {
  wrote: { words: 'Wrote to us' },
  called: { words: 'Rang us' },
  we_called: { words: 'We rang them', by: true },
  we_wrote: { words: 'We wrote to them', by: true },
  we_replied: { words: 'We replied', by: true },
  not_sent: { words: 'Our message was not sent', by: true },
  send_unknown: { words: 'Our message may not have arrived', by: true },
  sending: { words: 'Our message is waiting to send', by: true },
  read_as_not_a_customer: { words: 'Read as not a customer: no reply sent' },
  read_as_not_a_job: { words: 'Read as not about a job: no reply sent' },
  stopped_unread: { words: 'Stopped before the desk read it: no reply sent' },
  no_reply_needed: { words: 'Needed no reply' },
  no_reply_sent: { words: 'No reply sent' },
  passed_to_handyman: { words: 'Passed to the handyman' },
  desk_failed: { words: 'The desk could not handle it' },
};
const NOT_CUSTOMER: Record<NonNullable<DeskCustomerView['notCustomer']>, string> = {
  spam: 'The desk read their message as spam or a sales pitch.',
  stopped: 'Their message was stopped as a listed supplier’s or an automatic text.',
  other: 'The desk read their message as not from a customer.',
};
type TimelineEvent = DeskCustomerView['timeline'][number];
/** The words for an event that is a key moment; undefined for the rest. */
function momentOf(event: TimelineEvent): string | undefined {
  if (event.outcome) return MESSAGES[event.outcome].words;
  // The stall watch and the desk close their own cards once overtaken.
  if (event.type === 'exception.resolved' && (event.by === 'system' || event.by === 'agent'))
    return 'No longer needed Ben';
  return MOMENTS[event.type];
}
/** The quote, invoice and sum a moment is about, said after its words. */
function detailOf(event: TimelineEvent): string | undefined {
  const parts = [
    event.versionNo ? `version ${event.versionNo}` : null,
    event.amountPence != null ? poundsLabel(event.amountPence) : null,
    event.invoiceNumber ? `invoice ${event.invoiceNumber}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : undefined;
}
/** The record keeps no event for a customer opening a quote; each version's `openedAt` is its moment. */
function withOpenings(customer: DeskCustomerView | undefined): TimelineEvent[] {
  if (!customer) return [];
  const opened = customer.quotes.flatMap((row) =>
    row.openedAt
      ? [
          {
            id: `opened:${row.versionId}`,
            type: 'quote.opened',
            at: row.openedAt,
            by: 'them' as const,
            outcome: null,
            jobId: row.jobId,
            versionNo: row.versionNo,
          },
        ]
      : [],
  );
  return [...customer.timeline, ...opened].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
const BY: Record<TimelineEvent['by'], string> = {
  them: 'by them',
  staff: 'by staff',
  handyman: 'by a handyman',
  someone: 'by someone else',
  agent: 'by the desk',
  system: 'by the system',
};
const WHEN: Intl.DateTimeFormatOptions = {
  timeZone: 'Europe/London',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
};
const CLOCK = new Intl.DateTimeFormat('en-GB', WHEN);
const DATED_CLOCK = new Intl.DateTimeFormat('en-GB', { ...WHEN, year: 'numeric' });
const YEAR = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric' });
/** A moment on the timeline, with its year once it is not this one. */
const momentLabel = (iso: string, now: Date) =>
  (YEAR.format(new Date(iso)) === YEAR.format(now) ? CLOCK : DATED_CLOCK)
    .format(new Date(iso))
    // With a year the locale puts a comma after the weekday too.
    .replace(/^(\w+),/, '$1');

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
    <button
      type="button"
      className="dk-link"
      onClick={() => onOpen({ kind: 'customer', partyId, conversationId })}
    >
      See this customer's timeline
    </button>
  );
}

const FIRST_BY: Record<Channel, string> = {
  whatsapp: 'WhatsApp',
  sms: 'text',
  email: 'email',
  form: 'the website form',
  call: 'a call',
};

/** How a home stands to this customer: where they had a job, rent or let. */
function homeWords(home: DeskCustomerRecordView['homes'][number]): string {
  const landlord = home.tenancies[0]?.landlord.name;
  const parts = home.as.map((how) =>
    how === 'job'
      ? 'A job here'
      : how === 'tenant'
        ? `Tenant${landlord ? ` of ${landlord}` : ''}`
        : 'They let it',
  );
  return parts.join(' · ');
}

function HomeCard({
  propertyId,
  now,
  focus,
  onOpen,
  onClose,
}: {
  propertyId: string;
  now: Date;
  focus: FocusAsked;
  onOpen: (target: DeskCardTarget) => void;
  onClose: () => void;
}) {
  const found = useRoute('deskHomeRecord', { propertyId });
  const onPhone = usePhoneWidth();
  return (
    <Shell label="Home" title={found.data?.address ?? 'Home'} focus={focus} onClose={onClose}>
      {found.data ? (
        <HomeRecord home={found.data} now={now} phone={onPhone} onOpen={onOpen} onClose={onClose} />
      ) : (
        <p className="dk-quiet">{found.isError ? 'This home could not be loaded.' : 'Loading the home'}</p>
      )}
    </Shell>
  );
}

type TimelineLine = { at: string; key: string } & (
  | { event: DeskCustomerView['timeline'][number] }
  | { call: RecordCall }
  | { mail: DeskCustomerRecordView['emails'][number] }
);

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
  const [tab, setTab] = useState<'timeline' | 'jobs' | 'quotes' | 'invoices' | 'homes' | 'photos' | 'notes'>(
    'timeline',
  );
  const [everything, setEverything] = useState(false);
  const [only, setOnly] = useState<string | null>(null);
  const onPhone = usePhoneWidth();
  const [writing, setWriting] = useState<Asked>();
  const writeJob = target.jobId ?? customer?.jobs[0]?.jobId;
  const thread = useRoute('deskJobThread', { jobId: writeJob ?? '' }, { enabled: !!writeJob });
  // The first job only finds their conversation: his words are filed on a job only where one is named.
  const conversationId = (target.jobId ? undefined : target.conversationId) ?? thread.data?.conversationId;
  const phone = customer?.contact.find((one) => one.value.startsWith('+'));
  const email = customer?.contact.find((one) => one.value.includes('@'));
  // The header shows the first number and email; the rest are listed beside how they first reached us.
  const more = (customer?.contact ?? [])
    .map((one) => one.value)
    .filter((value) => value !== phone?.value && value !== email?.value);
  const titles = new Map((customer?.jobs ?? []).map((job) => [job.jobId, job.title]));
  const events = withOpenings(customer).filter(
    (event) => (everything || momentOf(event)) && (!only || event.jobId === only),
  );
  const name = customer?.name ?? 'Customer';
  const initials = name
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('');
  const notCustomer = customer?.notCustomer;
  const me = useRoute('me');
  const canErase = routeOpenTo('erasePerson', me.data?.capabilities ?? []);
  const canNote = routeOpenTo('deskCustomerNote', me.data?.capabilities ?? []);
  const recorded = useRoute(
    'deskCustomerRecord',
    { partyId: customer?.partyId ?? '' },
    { enabled: !!customer },
  );
  const record = recorded.data;
  const calls = record?.calls ?? [];
  const mails = record?.emails ?? [];
  // A call has its own line on the timeline (it carries no call id), so its recording rides that line:
  // the nearest unused call of the same direction within a quarter of an hour.
  const callLine = new Map<string, RecordCall>();
  const unlined = new Set(calls.map((call) => call.callId));
  for (const event of customer?.timeline ?? []) {
    if (event.outcome !== 'called' && event.outcome !== 'we_called') continue;
    const direction = event.outcome === 'called' ? 'inbound' : 'outbound';
    const away = (call: RecordCall) => Math.abs(Date.parse(call.at) - Date.parse(event.at));
    const near = calls
      .filter((call) => unlined.has(call.callId) && call.direction === direction && away(call) <= 15 * 60_000)
      .sort((a, b) => away(a) - away(b))[0];
    if (near) {
      callLine.set(event.id, near);
      unlined.delete(near.callId);
    }
  }
  // A call with no line of its own, and the team's emails, stand among the events by their time.
  const lines: TimelineLine[] = [
    ...events.map((event) => ({ at: event.at, key: event.id, event })),
    ...(only
      ? []
      : [
          ...calls
            .filter((call) => unlined.has(call.callId))
            .map((call) => ({ at: call.at, key: call.callId, call })),
          ...mails.map((mail) => ({ at: mail.receivedAt, key: mail.emailId, mail })),
        ]),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return (
    <Shell
      label={notCustomer ? 'Not a customer' : 'Customer'}
      title={name}
      about={[phone?.value, email?.value].filter(Boolean).join(' · ') || undefined}
      lead={
        customer?.character ? (
          <CharacterAvatar view={customer.character} initials={initials} />
        ) : (
          <span className="dk-face" aria-hidden="true">
            {initials}
          </span>
        )
      }
      action={
        onPhone && phone ? (
          <a href={`tel:${phone.value}`} className="dk-call">{`Call ${name.split(' ')[0]}`}</a>
        ) : undefined
      }
      foot={
        !conversationId ? undefined : writing ? (
          <ChatWriter
            conversationId={conversationId}
            jobId={target.jobId}
            name={name.split(' ')[0]!}
            asked={writing}
            onBack={() => setWriting(undefined)}
          />
        ) : (
          <button type="button" className="hb-btn" onClick={() => setWriting({ n: 1 })}>
            {`Write to ${name.split(' ')[0]}`}
          </button>
        )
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
          <MoneyLine customer={customer} />
          {customer.character && !notCustomer && <CharacterLine view={customer.character} />}
          <IgnoredSender customer={customer} now={now} />
          {/* A message stopped or read as spam is what the spam tick already says. */}
          {notCustomer && !(customer.spam?.ticked && notCustomer !== 'other') && (
            <p className="dk-quiet">{`${NOT_CUSTOMER[notCustomer]} No reply was sent and no job was opened.`}</p>
          )}
          {(more.length > 0 || customer.firstContact) && (
            <p className="dr-contacts">
              {more.length > 0 && `Also ${more.join(' · ')}. `}
              {customer.firstContact &&
                `First reached us by ${FIRST_BY[customer.firstContact.channel]}, ${timeLabel(customer.firstContact.at, now)}.`}
            </p>
          )}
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
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'quotes'}
              onClick={() => setTab('quotes')}
            >
              Quotes<span>{customer.quotes.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'invoices'}
              onClick={() => setTab('invoices')}
            >
              Invoices<span>{customer.invoices.length}</span>
            </button>
            <button type="button" role="tab" aria-selected={tab === 'homes'} onClick={() => setTab('homes')}>
              Homes{record && <span>{record.homes.length}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'photos'}
              onClick={() => setTab('photos')}
            >
              Photos{record && <span>{record.photos.length}</span>}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'notes'} onClick={() => setTab('notes')}>
              Notes{record && <span>{record.notes.length}</span>}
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
            {tab === 'timeline' && customer.total > customer.timeline.length && (
              <p className="dk-quiet">{`Newest ${customer.timeline.length} of ${customer.total}.`}</p>
            )}
            {tab === 'timeline' &&
              (lines.length ? (
                <ol className="dk-timeline">
                  {lines.map((line) => {
                    if ('mail' in line)
                      return (
                        <li key={line.key}>
                          <time dateTime={line.at}>{momentLabel(line.at, now)}</time>
                          <span>
                            <button
                              type="button"
                              className="dk-link"
                              onClick={() => onOpen({ kind: 'email', emailId: line.mail.emailId })}
                            >
                              {line.mail.subject ?? 'Email'}
                            </button>
                            <small>
                              {[
                                line.mail.from ?? 'Unknown sender',
                                line.mail.unverified ? 'Unverified' : null,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </small>
                          </span>
                        </li>
                      );
                    if ('call' in line)
                      return (
                        <li key={line.key}>
                          <time dateTime={line.at}>{momentLabel(line.at, now)}</time>
                          <span>
                            <b>{callWords(line.call)}</b>
                            <CallExtras call={line.call} />
                          </span>
                        </li>
                      );
                    const event = line.event;
                    const moment = momentOf(event);
                    const job = event.jobId ? titles.get(event.jobId) : undefined;
                    const detail = detailOf(event);
                    const by = !event.outcome || MESSAGES[event.outcome].by ? BY[event.by] : undefined;
                    const call = callLine.get(event.id);
                    return (
                      <li key={event.id} className={moment ? undefined : 'dk-minor'}>
                        <time dateTime={event.at}>{momentLabel(event.at, now)}</time>
                        <span>
                          <b>{moment ?? MINOR[event.type] ?? wordsOf(event.type)}</b>
                          {(job || by || detail || call) && (
                            <small>
                              {detail ? `${detail} ` : null}
                              {job ? (
                                <button
                                  type="button"
                                  className="dk-link"
                                  onClick={() => onOpen({ kind: 'job', jobId: event.jobId! })}
                                >
                                  {job}
                                </button>
                              ) : null}
                              {by ? ` ${by}` : null}
                              {call ? ` ${callWords(call)}` : null}
                            </small>
                          )}
                          {call && <CallExtras call={call} />}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <p className="dk-quiet">Nothing recorded yet.</p>
              ))}
            {tab === 'homes' &&
              (record ? (
                record.homes.length ? (
                  <ul className="dv-list" aria-label="Homes">
                    {record.homes.map((home) => (
                      <li key={home.propertyId} className="dv-card">
                        <button
                          type="button"
                          className="dv-row"
                          onClick={() => onOpen({ kind: 'home', propertyId: home.propertyId })}
                        >
                          <span className="dv-row-main">
                            <b>{home.address}</b>
                            <small>{homeWords(home)}</small>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="dk-quiet">No homes on file.</p>
                )
              ) : (
                <p className="dk-quiet">
                  {recorded.isError ? 'Their homes could not be loaded.' : 'Loading'}
                </p>
              ))}
            {tab === 'photos' &&
              (record ? (
                <RecordPhotos photos={record.photos} empty="No photos or videos yet." />
              ) : (
                <p className="dk-quiet">
                  {recorded.isError ? 'Their photos could not be loaded.' : 'Loading'}
                </p>
              ))}
            {tab === 'notes' &&
              (record ? (
                <Notes
                  notes={record.notes}
                  now={now}
                  readers={readersOf(customer.jobs, 'this customer’s')}
                  add={
                    canNote
                      ? {
                          route: 'deskCustomerNote',
                          params: { partyId: customer.partyId },
                          changes: 'deskCustomerRecord',
                        }
                      : undefined
                  }
                />
              ) : (
                <p className="dk-quiet">
                  {recorded.isError ? 'Their notes could not be loaded.' : 'Loading'}
                </p>
              ))}
            {tab === 'jobs' && (
              <Rows
                empty={notCustomer ? 'No job was opened: not a customer.' : 'No jobs yet: an enquiry only.'}
                rows={customer.jobs.map((job) => ({
                  key: job.jobId,
                  jobId: job.jobId,
                  title: job.title,
                  about: [
                    `${STAGE_LABELS[job.stage]} · opened ${timeLabel(job.createdAt, now)}`,
                    jobDetail({ ...job, address: job.propertyId && job.address ? null : job.address }),
                  ]
                    .filter(Boolean)
                    .join(' · '),
                  propertyId: job.propertyId,
                  address: job.address,
                }))}
                onOpen={onOpen}
              />
            )}
            {tab === 'quotes' && <QuotesTab customer={customer} />}
            {tab === 'invoices' && <InvoicesTab customer={customer} />}
          </div>
          {canErase && (
            <div className="dk-erase">
              <EraseCustomer key={customer.partyId} partyId={customer.partyId} name={name} />
            </div>
          )}
        </>
      )}
      {/* Last, so the writing box sits directly under the chat. */}
      {writing && target.jobId && (
        <Part title="Conversation">
          <LastMessages jobId={target.jobId} />
        </Part>
      )}
      {writing && !target.jobId && conversationId && <CardThread conversationId={conversationId} />}
    </Shell>
  );
}

export function DeskCard({
  target,
  now,
  canDecide,
  focus,
  onOpen,
  onClose,
}: {
  /** A note's card is the stack's own, drawn by the screen. */
  target: Exclude<DeskCardTarget, { kind: 'note' | 'email' }>;
  now: Date;
  canDecide: boolean;
  focus: FocusAsked;
  onOpen: (target: DeskCardTarget) => void;
  onClose: () => void;
}) {
  const shared = { focus, onOpen, onClose };
  if (target.kind === 'job')
    return <JobCard key={target.jobId} jobId={target.jobId} canDecide={canDecide} now={now} {...shared} />;
  if (target.kind === 'customer')
    return <CustomerCard key={target.jobId ?? target.partyId} target={target} now={now} {...shared} />;
  if (target.kind === 'home')
    return <HomeCard key={target.propertyId} propertyId={target.propertyId} now={now} {...shared} />;
  return (
    <Shell label="Money" focus={focus} onClose={onClose}>
      <OpeningInvoices />
    </Shell>
  );
}

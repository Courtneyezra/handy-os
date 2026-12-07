/**
 * The quote card on Ben's desk: he sets each job's time, parts and price, reads what the customer
 * will, and sends it. Every figure is the server's reading of the jobs as they stand; the card adds
 * up nothing of its own.
 */
import {
  greetingFirstName,
  MAX_HANDY_WORDS,
  MAX_TITLE_LENGTH,
  type ManualQuoteJob,
  type ManualQuotePreview,
} from '@handy-os/contracts';
import type { ManualQuoteSent, ManualQuoteStartView } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Message, OutlineIcon } from '@handy-os/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiFailure } from '../api/client';
import { LIVE_REFRESH_MS, useApiClient, useRoute } from '../api/hooks';
import { keepDraft, readDraft, wordsFor, type HandyAsk, type QuoteDraft } from '../lib/deskQuote';
import { minutesLabel } from '../lib/format';
import { ConversationSide } from './DeskCard';
import { askedAgain, HandyNotes, JobAsk, QuoteStart, useHandyAsks, withoutAsk } from './DeskQuoteHandy';
import { partsWords, QuoteJobRow, type PricedJob } from './DeskQuoteParts';
import { QUOTE_FROZEN_LABEL } from './DeskExceptions';

/** Long enough that a typed title or price is not asked about letter by letter. */
const PRICING_PAUSE_MS = 300;

/** What a send changes on the desk. */
const SENDING_CHANGES = [
  'deskManualQuote',
  'deskJobs',
  'jobSheet',
  'deskHome',
  'deskExceptions',
  'deskThread',
  'deskJobThread',
] as const;

function useSettled(value: string | null): string | null {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), PRICING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

/** The jobs as the server is asked about them: an emergency takes no typed price. */
function requestOf(draft: QuoteDraft) {
  const { jobs, emergency } = draft;
  const words = wordsFor(draft);
  return {
    ...(words ? { words } : {}),
    jobs: jobs.map(({ typedPricePence, title, ...job }) => ({
      ...job,
      title: title.trim(),
      ...(typedPricePence === undefined || emergency ? {} : { typedPricePence }),
    })),
    ...(emergency ? { emergency } : {}),
  };
}

function usePreview(jobId: string, request: ReturnType<typeof requestOf> | null) {
  const client = useApiClient();
  const asked = request ? JSON.stringify(request) : null;
  const settled = useSettled(asked);
  const read = useQuery({
    queryKey: ['deskManualQuotePreview', jobId, settled],
    queryFn: () => client.post('deskManualQuotePreview', { jobId }, JSON.parse(settled!)),
    enabled: settled !== null,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
    gcTime: 0,
    retry: false,
  });
  return {
    ...read,
    /** Whether what is held answers the jobs as they stand now. */
    current: asked !== null && asked === settled && !read.isPlaceholderData && !read.isFetching,
  };
}

/** Why a price could not be read or sent, in Ben's words. */
function troubleWords(error: unknown): string {
  if (error instanceof ApiFailure) {
    if (error.code === 'rejected' && error.reason) return error.reason;
    if (error.code === 'stale') return 'The job or its price changed since you checked it. Check it again.';
    if (error.code === 'quote_economics') return 'These prices do not cover what the job costs.';
  }
  return 'That did not go through. Try again.';
}

function useThread(jobId: string) {
  const byJob = useRoute('deskJobThread', { jobId }, { refetchInterval: LIVE_REFRESH_MS });
  const conversationId = byJob.data?.conversationId ?? '';
  const thread = useRoute(
    'deskThread',
    { conversationId },
    { enabled: !!conversationId, refetchInterval: LIVE_REFRESH_MS },
  );
  const heard = thread.data?.messages.filter((message) => message.direction === 'inbound') ?? [];
  return {
    /** False until it is known whether the customer has written, and what. */
    read: byJob.isError || (byJob.isSuccess && (!conversationId || thread.isSuccess)),
    inbound: heard,
    refetch: () => Promise.all([byJob.refetch(), conversationId ? thread.refetch() : null]),
  };
}

function QuoteFrame({
  about,
  header,
  onClose,
  footer,
  children,
}: {
  about: string;
  /** A button beside the close. */
  header?: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const card = useRef<HTMLElement>(null);
  useEffect(() => card.current?.focus(), []);
  return (
    <section ref={card} aria-label="Quote" tabIndex={-1} className="hb-card hq-card">
      <div className="hb-card-meta">
        <span className="hb-chip">Quote</span>
        <span className="hb-mono">{about}</span>
        <span className="hq-head-buttons">
          {header}
          <button type="button" className="hb-icon" onClick={onClose} aria-label="Close quote">
            <OutlineIcon>
              <path d="M18 6 6 18M6 6l12 12" />
            </OutlineIcon>
          </button>
        </span>
      </div>
      <div className="hb-card-body">{children}</div>
      {footer && <footer className="hb-card-foot hq-foot">{footer}</footer>}
    </section>
  );
}

/** The jobs as the customer reads them, with what each comes to. */
function ReadBack({
  preview,
  jobs,
  names,
}: {
  preview: ManualQuotePreview;
  jobs: readonly ManualQuoteJob[];
  names: Record<string, string>;
}) {
  return (
    <>
      <h2 className="hq-headline">{preview.headline}</h2>
      <ul className="hq-read" aria-label="Jobs on the quote">
        {preview.jobs.map((job) => {
          const mine = jobs.find((one) => one.lineKey === job.lineKey);
          return (
            <li key={job.lineKey}>
              <span className="hq-name">
                <b>{job.title}</b>
                <small>
                  {minutesLabel(job.minutes)}
                  {job.materials.length
                    ? ` · ${job.materials
                        .map((part) => `${part.quantity} × ${part.name}${part.estimate ? ' (estimate)' : ''}`)
                        .join(', ')}`
                    : mine
                      ? ` · ${partsWords(mine, names)}`
                      : ''}
                </small>
                {job.steps.length > 0 && (
                  <ul className="hq-steps">
                    {job.steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ul>
                )}
              </span>
              <b>{formatPence(job.amountPence)}</b>
            </li>
          );
        })}
      </ul>
      {preview.options && (
        <ul className="hq-read" aria-label="Either-or options">
          {preview.options.map((option) => (
            <li key={option.lineKey}>
              <span className="hq-name">
                <b>{option.title}</b>
                <small>
                  Instead of {preview.jobs.find((job) => job.lineKey === option.insteadOf)?.title} ·{' '}
                  {minutesLabel(option.minutes)}
                </small>
              </span>
              <b>{formatPence(option.amountPence)}</b>
            </li>
          ))}
        </ul>
      )}
      {preview.longerVisitDiscountPence !== null && (
        <p className="dk-quiet">Longer visit: {formatPence(preview.longerVisitDiscountPence)} off</p>
      )}
      {preview.emergencyRate && (
        <p className="dk-quiet">
          Priced as an emergency, at {formatPence(preview.emergencyRate.hourlyPence)} an hour and at least{' '}
          {formatPence(preview.emergencyRate.minimumChargePence)}.
        </p>
      )}
      {preview.dates.length > 0 && (
        <dl className="hq-dates" aria-label="Date prices">
          {preview.dates.map((date) => (
            <div key={date.tier}>
              <dt>{date.label}</dt>
              <dd>{formatPence(date.totalPence)}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className="hq-total">
        <b>{formatPence(preview.totalPence)}</b>
        <span>{formatPence(preview.depositPence)} deposit</span>
      </p>
    </>
  );
}

const NOBODY = 'No handyman fits this job yet, so the quote waits and goes by itself once one fits.';

/** The holds a send saves the quote through, to go later by itself. */
const savedHold = (held: ManualQuotePreview['held']) => held === 'nobody_to_offer' || held === 'tenant_days';

/** What became of a quote whose message has not gone, by what the send answered. */
const NOT_GONE = {
  retrying: (name: string) => `The message to ${name} has not gone yet. It is tried again by itself.`,
  undeliverable: (name: string) =>
    `The message to ${name} could not be delivered. Check how to reach them, then press Send to ${name} again.`,
};

/** Why the message was refused, in Ben's words. */
const REFUSED: Partial<Record<NonNullable<ManualQuoteSent['refusal']>, (name: string) => string>> = {
  opted_out: (name) => `${name} asked not to be contacted`,
  window_shut: (name) => `${name} has not messaged on WhatsApp in the last day`,
  not_permitted: (name) => `it cannot be texted to ${name} this way`,
  no_address: (name) => `there is no number or email address for ${name} that can take it`,
  no_sender_identity: () => 'your business has no number or mailbox set up to send it from',
  switched_off: () => 'quote messages are switched off',
  person_in_control: (name) => `a person has taken over the conversation with ${name}`,
  personal_contact: () => 'its words carry someone else’s number or email address',
};

function refusedWords(name: string, refusal: ManualQuoteSent['refusal']) {
  const why = refusal && REFUSED[refusal]?.(name);
  return why
    ? `The message to ${name} could not be sent: ${why}. Press Send to ${name} again once that has changed.`
    : NOT_GONE.undeliverable(name);
}

/** Why a quote cannot be sent, where it is not its price. */
type Blocked = Exclude<NonNullable<ManualQuotePreview['held']>, 'nobody_to_offer' | 'tenant_days'>;
const BLOCKED: Record<Blocked, (name: string) => string> = {
  message_waiting: (name) => `Handy is still reading a new message from ${name}, so this cannot go yet.`,
  change_held: (name) =>
    `A change ${name} asked for waits for your decision. Settle its card on your queue first: “${QUOTE_FROZEN_LABEL}” if they have been sent a quote, otherwise their held message.`,
  which_job: (name) =>
    `A message from ${name} does not say which job it is about. Put it on its job from your queue first.`,
  no_address: (name) => `There is no phone number or email address for ${name}, so this cannot be sent yet.`,
};

/** What the conversation side says of a job Ben opened himself, before anything is said about it. */
const UNSAID: Record<NonNullable<ManualQuoteStartView['openedFor']>, string> = {
  new: 'No messages yet. The quote goes by WhatsApp, or by text if they are not on it.',
  past: 'No messages since the last job.',
};

function Editor({
  start,
  focusAdd = false,
  narrow,
  onClose,
  onDone,
  onAgain,
}: {
  start: ManualQuoteStartView;
  /** Ben has just started this job: the card opens ready for its first line. */
  focusAdd?: boolean;
  narrow: boolean;
  onClose: () => void;
  onDone: () => void;
  /** Change the quote just sent: the card starts over from it. */
  onAgain: () => void;
}) {
  const { jobId } = start;
  const client = useApiClient();
  const queries = useQueryClient();
  const standing = { jobs: start.jobs, emergency: start.emergency };
  const [draft, setDraft] = useState<QuoteDraft>(
    () => readDraft(jobId) ?? { base: start.versionId, partNames: {}, ...standing },
  );
  const [view, setView] = useState<'make' | 'check'>('make');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [removed, setRemoved] = useState<{ jobs: ManualQuoteJob[] } | null>(null);
  const addField = useRef<HTMLTextAreaElement>(null);
  const [adding, setAdding] = useState('');
  const [talking, setTalking] = useState(false);
  const [sent, setSent] = useState<{ result: ManualQuoteSent; preview: ManualQuotePreview } | null>(null);
  const [copied, setCopied] = useState<'no' | 'yes' | 'refused'>('no');

  // An effect of the card's parent, so it runs after the card has taken the focus for itself.
  useEffect(() => {
    if (focusAdd) addField.current?.focus();
  }, [focusAdd]);

  const { jobs, emergency } = draft;
  const names = draft.partNames;
  const titled = jobs.every((job) => job.title.trim());
  const request = !sent && jobs.length && titled ? requestOf(draft) : null;
  useHandyAsks(jobId, draft, setDraft);
  const asks = draft.asks ?? [];
  const wholeAsk = asks.find((ask) => ask.kind === 'whole');
  const jobAsk = (lineKey: string) =>
    asks.find((ask): ask is HandyAsk & { kind: 'job' } => ask.kind === 'job' && ask.lineKey === lineKey);
  // A job Handy has still to fill in would go as typed.
  const filling = asks.some(
    (ask) => ask.kind === 'job' && !ask.failed && jobs.some((job) => job.lineKey === ask.lineKey),
  );
  const preview = usePreview(jobId, request);
  const thread = useThread(jobId);
  const priced = jobs.length ? preview.data : undefined;
  const pricedJob = (lineKey: string): PricedJob | undefined => {
    const option = priced?.options?.find((one) => one.lineKey === lineKey);
    if (!option) return priced?.jobs.find((one) => one.lineKey === lineKey);
    return {
      ...option,
      handyAmountPence: option.amountPence,
      typed: false,
      tooLow: false,
      steps: [],
      materials: [],
    };
  };
  // Names the server gives the listed parts of a standing quote, which Ben did not pick here.
  const readNames = priced?.jobs.reduce<Record<string, string>>((found, job) => {
    jobs
      .find((one) => one.lineKey === job.lineKey)
      ?.materials.forEach((part, index) => {
        const read = job.materials[index];
        if ('skuCode' in part && read) found[part.skuCode] = read.name;
      });
    return found;
  }, {});
  const partNames = { ...(preview.current ? readNames : {}), ...names };

  const refused = preview.error instanceof ApiFailure && preview.error.code === 'stale';
  useEffect(() => {
    // Accepted or closed while the card was open: reading the job again says so.
    if (refused) void queries.invalidateQueries({ queryKey: ['deskManualQuote'] });
  }, [refused, queries]);

  const lastHeard = thread.inbound.at(-1)?.at ?? null;
  useEffect(() => {
    if (thread.read && draft.heard === undefined) setDraft((was) => ({ ...was, heard: lastHeard }));
  }, [thread.read, draft.heard, lastHeard]);
  // The server refuses a send whose price was read before the customer's latest message, so one that
  // arrives is priced again before Ben presses.
  const heardAt = thread.read ? lastHeard : undefined;
  const pricedAt = useRef(heardAt);
  useEffect(() => {
    if (heardAt === undefined) return;
    const before = pricedAt.current;
    pricedAt.current = heardAt;
    if (before !== undefined && before !== heardAt)
      void queries.invalidateQueries({ queryKey: ['deskManualQuotePreview', jobId] });
  }, [heardAt, jobId, queries]);
  const since =
    draft.heard === undefined
      ? []
      : thread.inbound.filter((message) => !draft.heard || message.at > draft.heard);

  const changed = JSON.stringify([jobs, emergency]) !== JSON.stringify([standing.jobs, standing.emergency]);
  const waiting = asks.length > 0;
  useEffect(() => {
    // A quote with its jobs removed is dropped; one that matches the job's own needs no keeping.
    if (!sent) keepDraft(jobId, (changed && jobs.length) || waiting ? draft : null);
  }, [jobId, draft, changed, jobs.length, waiting, sent]);

  const send = useMutation({
    mutationFn: async (shown: ManualQuotePreview & { save?: boolean }) => {
      const result = await client.post(
        'deskManualQuoteSend',
        { jobId },
        { ...requestOf(draft), previewKey: shown.previewKey, ...(shown.save ? { save: true } : {}) },
      );
      // Here, not in the card: Ben may have closed it before the answer came.
      keepDraft(jobId, null);
      return { result, preview: shown };
    },
    onSuccess: async (answer) => {
      setSent(answer);
      await Promise.all(SENDING_CHANGES.map((key) => queries.invalidateQueries({ queryKey: [key] })));
    },
    onError: () => Promise.all([preview.refetch(), thread.refetch()]),
  });

  const firstName = (full: string) => greetingFirstName(full) || full;
  // A tenant's repair is quoted to their landlord, while the conversation stays the tenant's.
  const landlord = (sent?.preview ?? priced)?.landlord ?? null;
  const name = firstName(landlord ?? start.customer.name);
  const writer = start.tenant ?? start.customer.name;
  const about = [start.customer.name, start.customer.area].filter(Boolean).join(' · ');
  const change = (next: Partial<QuoteDraft>) => {
    send.reset();
    setDraft((was) => ({ ...was, ...next }));
  };
  const setJobs = (next: ManualQuoteJob[]) => change({ jobs: next });
  const add = (event?: FormEvent) => {
    event?.preventDefault();
    const words = adding.trim();
    if (!words || jobs.length >= 100) return;
    const job: ManualQuoteJob = {
      lineKey: crypto.randomUUID(),
      title: words.split('\n')[0]!.slice(0, MAX_TITLE_LENGTH).trim(),
      category: 'general_fixing',
      minutes: 60,
      materials: [],
      steps: [],
      assumptions: [],
      notIncluded: [],
    };
    const listed = jobs.filter((one) => one.title.trim()).map(({ title, minutes }) => ({ title, minutes }));
    change({
      jobs: [...jobs, job],
      ...(start.handyFills
        ? {
            asks: [
              ...asks,
              { id: crypto.randomUUID(), kind: 'job', lineKey: job.lineKey, words, listed, placeholder: job },
            ],
          }
        : {}),
    });
    setAdding('');
  };
  const draftIt = () => change({ asks: [...asks, { id: crypto.randomUUID(), kind: 'whole' }], notes: [] });
  // An either-or option has no place without the job it is the other choice for.
  const removeJob = (lineKey: string) => {
    const goes = (job: ManualQuoteJob) => job.lineKey === lineKey || job.insteadOf === lineKey;
    setRemoved({ jobs });
    setJobs(jobs.filter((job) => !goes(job)));
  };

  const conversation = (
    <ConversationSide
      of={{ name: writer, jobId, conversationId: undefined }}
      onClose={narrow ? () => setTalking(false) : undefined}
      closeLabel="Back to quote"
      pending={
        view === 'check' && !sent && !landlord && priced?.message
          ? { words: priced.message, button: `Send to ${name}` }
          : undefined
      }
      photos
      unsaid={start.openedFor && UNSAID[start.openedFor]}
    />
  );
  if (narrow && talking) return conversation;
  const swap = narrow && (
    <button type="button" className="hb-btn" onClick={() => setTalking(true)}>
      {view === 'check' && !sent && !landlord ? 'Message' : 'Conversation'}
    </button>
  );

  let card: ReactNode;
  if (sent) {
    const { result, preview: shown } = sent;
    const unsent = result.delivery === 'sent' ? null : result.delivery;
    const waiting = result.held && !savedHold(result.held) ? (result.held as Blocked) : null;
    const canPress = !!(unsent || waiting);
    card = (
      <QuoteFrame
        about={about}
        header={swap}
        onClose={onClose}
        footer={
          <>
            {result.link && (
              <button
                type="button"
                className="hb-btn"
                onClick={() =>
                  void navigator.clipboard.writeText(result.link!).then(
                    () => setCopied('yes'),
                    () => setCopied('refused'),
                  )
                }
              >
                {copied === 'yes' ? 'Copied' : 'Copy link'}
              </button>
            )}
            <button type="button" className="hb-btn" onClick={onAgain}>
              Change quote
            </button>
            <button type="button" className={canPress ? 'hb-btn' : 'hb-btn hq-go'} onClick={onDone}>
              Done
            </button>
            {canPress && (
              <button
                type="button"
                className="hb-btn hq-go"
                disabled={send.isPending}
                onClick={() => send.mutate(shown)}
              >
                {send.isPending ? 'Sending' : `Send to ${name}`}
              </button>
            )}
          </>
        }
      >
        <p className="hq-said" role="status">
          {result.held
            ? 'Saved, not sent'
            : result.saved
              ? `Saved. ${name}'s link shows the new price`
              : unsent === 'retrying'
                ? 'Not delivered yet'
                : unsent
                  ? 'Not delivered'
                  : `Sent to ${name}`}
        </p>
        {result.held === 'nobody_to_offer' && <p className="hq-notice">{NOBODY}</p>}
        {result.held === 'tenant_days' && (
          <p className="hq-notice">
            It goes to {name} by itself once the tenant has said which days they are in.
          </p>
        )}
        {waiting && (
          <p className="hq-notice" role="alert">
            {BLOCKED[waiting](name)}
          </p>
        )}
        {unsent && (
          <p className="hq-notice" role="alert">
            {unsent === 'undeliverable' ? refusedWords(name, result.refusal) : NOT_GONE.retrying(name)}
          </p>
        )}
        {send.isError && (
          <p className="hq-notice" role="alert">
            {troubleWords(send.error)}
          </p>
        )}
        {copied === 'refused' && (
          <p className="hq-notice">
            The link could not be copied. It is: <span className="hq-link">{result.link}</span>
          </p>
        )}
        <ReadBack preview={shown} jobs={jobs} names={partNames} />
      </QuoteFrame>
    );
  } else if (view === 'check') {
    const ready = preview.current && !preview.isError ? priced : undefined;
    const blocked = ready?.held && !savedHold(ready.held) ? (ready.held as Blocked) : null;
    card = (
      <QuoteFrame
        about={about}
        header={swap}
        onClose={onClose}
        footer={
          <>
            <button
              type="button"
              className="hb-btn hq-back"
              disabled={send.isPending}
              onClick={() => {
                send.reset();
                setView('make');
              }}
            >
              Back
            </button>
            {start.unopened && (
              <button
                type="button"
                className="hb-btn"
                disabled={!ready?.canSend || send.isPending}
                onClick={() => send.mutate({ ...ready!, save: true })}
              >
                Save without resending
              </button>
            )}
            <button
              type="button"
              className="hb-btn hq-go"
              disabled={!ready?.canSend || send.isPending}
              onClick={() => send.mutate(ready!)}
            >
              {send.isPending ? 'Sending' : `Send to ${name}`}
            </button>
          </>
        }
      >
        {since.length > 0 && (
          <div className="hq-notice" role="status">
            <b>{firstName(writer)} wrote while you were working</b>
            {since.map((message) => (
              <Message key={message.id} from="them">
                {message.body}
              </Message>
            ))}
          </div>
        )}
        {send.isError && (
          <p className="hq-notice" role="alert">
            {troubleWords(send.error)}
          </p>
        )}
        {preview.isError && (
          <p className="hq-notice" role="alert">
            {troubleWords(preview.error)}{' '}
            <button type="button" className="dk-link" onClick={() => void preview.refetch()}>
              Check again
            </button>
          </p>
        )}
        {blocked && (
          <p className="hq-notice" role="alert">
            {BLOCKED[blocked](name)}{' '}
            <button type="button" className="dk-link" onClick={() => void preview.refetch()}>
              Check again
            </button>
          </p>
        )}
        {ready?.held === 'nobody_to_offer' && (
          <p className="hq-notice">
            No handyman fits this job yet. If you send it, the quote waits, then goes to {name} by itself once
            one fits.
          </p>
        )}
        {ready?.held === 'tenant_days' && (
          <p className="hq-notice">
            If you send it, the quote waits until the tenant has said which days they are in, then goes to{' '}
            {name} by itself.
          </p>
        )}
        {ready && !ready.canSend && !blocked && (
          <p className="hq-notice" role="alert">
            These prices do not cover what the job costs, so it cannot go. Go back and change them.
          </p>
        )}
        {ready?.replaces?.sent && (
          <p className="dk-quiet">This replaces the quote {name} has, at the same link.</p>
        )}
        {priced ? (
          <ReadBack preview={priced} jobs={jobs} names={partNames} />
        ) : (
          <p className="dk-quiet">Pricing</p>
        )}
        {priced?.landlord && (
          // Not drawn in the conversation beside the card, which is the tenant's.
          <div className="hq-notice" role="group" aria-label={`Message to ${name}`}>
            <b>
              This is a tenant’s repair, so the quote and this message go to {priced.landlord}, their landlord
            </b>
            <p className="hq-words">{priced.message}</p>
          </div>
        )}
      </QuoteFrame>
    );
  } else {
    const low = priced?.jobs.some((job) => job.tooLow && jobs.some((one) => one.lineKey === job.lineKey));
    const settled = preview.current && !preview.isError && !!priced;
    const standingNow = priced?.replaces;
    const overtaken = standingNow && standingNow.versionId !== draft.base ? standingNow : null;
    card = (
      <QuoteFrame
        about={about}
        header={swap}
        onClose={onClose}
        footer={
          <>
            <span className="hq-total" role="status">
              {filling ? (
                'Handy is filling in a job'
              ) : !jobs.length ? (
                'Nothing added yet'
              ) : !titled ? (
                'Give every job a title'
              ) : preview.isError ? (
                'No price yet'
              ) : !settled ? (
                'Pricing'
              ) : (
                <>
                  <b>{formatPence(priced.totalPence)}</b>
                  <span>{low ? 'One price is too low' : `${formatPence(priced.depositPence)} deposit`}</span>
                </>
              )}
            </span>
            <button
              type="button"
              className="hb-btn hq-go"
              disabled={!jobs.length || !titled || !settled || low || filling}
              onClick={() => {
                setView('check');
                // Read again as he looks: the customer may have written, or the price list changed.
                void preview.refetch();
                void thread.refetch();
              }}
            >
              Check it
            </button>
          </>
        }
      >
        {overtaken && (
          <p className="hq-notice" role="status">
            {overtaken.byHandy ? 'Handy quoted this job' : 'The quote on this job changed'} while you were
            working. Your work is kept, and sending replaces that quote at the same link.
          </p>
        )}
        {preview.isError && request && (
          <p className="hq-notice" role="alert">
            {troubleWords(preview.error)}{' '}
            <button type="button" className="dk-link" onClick={() => void preview.refetch()}>
              Try again
            </button>
          </p>
        )}
        {wholeAsk || (start.handyDrafts && !start.versionId && !jobs.length && !removed) ? (
          <QuoteStart
            ask={wholeAsk}
            empty={!jobs.length}
            name={firstName(writer)}
            onDraft={draftIt}
            onType={() => addField.current?.focus()}
            onAgain={() => setDraft((was) => askedAgain(was, wholeAsk!.id))}
          />
        ) : null}
        {!jobs.length && !removed && (!start.handyDrafts || wholeAsk?.failed) && (
          <p className="dk-quiet">Add each job below.</p>
        )}
        <ul className="hq-jobs" aria-label="Jobs">
          {jobs.map((job, index) => {
            const ask = jobAsk(job.lineKey);
            const pair = job.insteadOf ? jobs.find((one) => one.lineKey === job.insteadOf) : undefined;
            return (
              <QuoteJobRow
                key={job.lineKey}
                job={job}
                priced={pricedJob(job.lineKey)}
                names={partNames}
                open={open.has(job.lineKey)}
                emergency={emergency}
                insteadOf={pair?.title}
                handy={
                  ask && (
                    <JobAsk
                      ask={ask}
                      title={job.title}
                      onAgain={() => setDraft((was) => askedAgain(was, ask.id))}
                      onKeep={() => setDraft((was) => withoutAsk(was, ask.id))}
                    />
                  )
                }
                onOpen={() =>
                  setOpen((was) => {
                    const next = new Set(was);
                    if (!next.delete(job.lineKey)) next.add(job.lineKey);
                    return next;
                  })
                }
                onChange={(next) => setJobs(jobs.map((one, at) => (at === index ? next : one)))}
                onNames={(found) => change({ partNames: { ...names, ...found } })}
                onRemove={() => removeJob(job.lineKey)}
              />
            );
          })}
        </ul>
        {removed && (
          <p className="hq-undo" role="status">
            Job removed.{' '}
            <button
              type="button"
              className="dk-link"
              onClick={() => {
                setJobs([
                  ...removed.jobs.map((job) => jobs.find((one) => one.lineKey === job.lineKey) ?? job),
                  ...jobs.filter((one) => !removed.jobs.some((job) => job.lineKey === one.lineKey)),
                ]);
                setRemoved(null);
              }}
            >
              Undo
            </button>
          </p>
        )}
        <HandyNotes draft={draft} />
        <form className="hq-add" onSubmit={add}>
          <textarea
            ref={addField}
            className="hs-field"
            aria-label="Add a job in your own words"
            placeholder="Add a job in your own words"
            maxLength={start.handyFills ? MAX_HANDY_WORDS : MAX_TITLE_LENGTH}
            rows={Math.min(6, adding.split('\n').length + Math.floor(adding.length / 40))}
            value={adding}
            onChange={(event) => setAdding(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
              add(event);
            }}
          />
          <button type="submit" className="hb-btn" disabled={!adding.trim() || jobs.length >= 100}>
            Add
          </button>
        </form>
        {(start.emergencyRate || emergency) && (
          <label className="hq-emergency">
            <input
              type="checkbox"
              checked={emergency}
              onChange={(event) => change({ emergency: event.target.checked })}
            />
            <span>
              Price as an emergency
              {start.emergencyRate && (
                <small>
                  {formatPence(start.emergencyRate.hourlyPence)} an hour, at least{' '}
                  {formatPence(start.emergencyRate.minimumChargePence)}
                </small>
              )}
            </span>
          </label>
        )}
      </QuoteFrame>
    );
  }

  return (
    <>
      {card}
      {!narrow && conversation}
    </>
  );
}

export function DeskQuoteCard({
  jobId,
  ...rest
}: {
  jobId: string;
  focusAdd?: boolean;
  narrow: boolean;
  onClose: () => void;
  /** Done with a sent quote: back to the next card. */
  onDone: () => void;
}) {
  const start = useRoute('deskManualQuote', { jobId });
  const found = start.data;
  const [round, setRound] = useState(0);
  // What an earlier visit left in the cache may be behind: the card starts from a fresh read.
  const [fresh, setFresh] = useState(false);
  const { refetch } = start;
  useEffect(() => {
    let live = true;
    void refetch().then(() => live && setFresh(true));
    return () => {
      live = false;
    };
  }, [refetch, jobId]);
  useEffect(() => {
    if (fresh && found && !found.available) keepDraft(jobId, null);
  }, [fresh, found, jobId]);
  if (!fresh || !start.data || !start.data.available)
    return (
      <QuoteFrame about={start.data?.customer.name ?? ''} onClose={rest.onClose}>
        {start.isError ? (
          <p className="dk-quiet" role="alert">
            The quote could not be loaded.{' '}
            <button type="button" className="dk-link" onClick={() => void start.refetch()}>
              Try again
            </button>
          </p>
        ) : fresh && start.data ? (
          <p className="dk-quiet">
            This quote cannot be changed here: the customer has accepted it, or the job is closed.
          </p>
        ) : (
          <p className="dk-quiet">Loading the quote</p>
        )}
      </QuoteFrame>
    );
  return <Editor key={round} start={start.data} onAgain={() => setRound(round + 1)} {...rest} />;
}

/**
 * Who is a new quote for: a customer with a job that can be quoted, found by name or phone number; a
 * past customer, who gets a new job; or someone new, added by name, phone number and postcode. A
 * customer with several jobs to quote then says which.
 */
import {
  STAGES_BEFORE_ACCEPTANCE,
  type DeskJobCard,
  type DeskStartQuoteRequest,
  type DeskStartQuoteResult,
  type JobStage,
} from '@handy-os/contracts';
import { OutlineIcon } from '@handy-os/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes, type Ref } from 'react';
import { useApiClient, useRoute } from '../api/hooks';
import { spanLabel, STAGE_LABELS } from '../lib/format';

/** More than this is a list to search, not to read. */
const SHOWN = 20;

const MONTH = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', month: 'long' });
const YEAR = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric' });
const FINISHED: ReadonlySet<JobStage> = new Set(['done', 'closed']);

interface Customer {
  partyId: string;
  name: string;
  phone: string | undefined;
  area: string | null;
  heard: string | undefined;
  /** When their newest job was opened. */
  latest: string;
  underWay: boolean;
  /** The jobs that can be quoted; none, and quoting them starts a new one. */
  jobs: DeskJobCard[];
}

function customersOf(jobs: readonly DeskJobCard[]): Customer[] {
  const found = new Map<string, Customer>();
  for (const job of jobs) {
    let customer = found.get(job.customerPartyId);
    if (!customer) {
      customer = {
        partyId: job.customerPartyId,
        name: job.customerName,
        phone: job.customerPhone,
        area: job.area,
        heard: job.lastContactAt,
        latest: job.createdAt,
        underWay: false,
        jobs: [],
      };
      found.set(job.customerPartyId, customer);
    }
    if (job.createdAt > customer.latest) customer.latest = job.createdAt;
    if (STAGES_BEFORE_ACCEPTANCE.includes(job.stage)) customer.jobs.push(job);
    else if (!FINISHED.has(job.stage)) customer.underWay = true;
  }
  const recency = (one: Customer) => one.heard ?? one.latest;
  return [...found.values()].sort(
    (a, b) => Number(!a.jobs.length) - Number(!b.jobs.length) || recency(b).localeCompare(recency(a)),
  );
}

const PHONE_AS_TYPED = /^\+?[\d\s()-]+$/;

/** A number as typed against one as stored: spaces aside, and a leading 0 standing for the country. */
function matches(customer: Customer, words: string): boolean {
  const text = words.trim().toLowerCase();
  if (!text) return true;
  if (customer.name.toLowerCase().includes(text)) return true;
  if (!PHONE_AS_TYPED.test(text)) return false;
  const digits = text.replace(/\D/g, '').replace(/^0/, '');
  return digits.length >= 3 && !!customer.phone?.replace(/\D/g, '').includes(digits);
}

function aboutWords(customer: Customer, now: Date): string {
  const heard = customer.heard && spanLabel(new Date(customer.heard), now);
  const latest = new Date(customer.latest);
  const when = customer.jobs.length
    ? !heard
      ? 'No messages yet'
      : heard === 'now'
        ? 'In touch just now'
        : `Last in touch ${heard} ago`
    : customer.underWay
      ? 'Has a job under way'
      : `Last job in ${MONTH.format(latest)}${YEAR.format(latest) === YEAR.format(now) ? '' : ` ${YEAR.format(latest)}`}`;
  return [customer.area, when].filter(Boolean).join(' · ');
}

type Refusal = Extract<DeskStartQuoteResult, { outcome: 'refused' }>['reason'];

const REFUSED: Record<Refusal, string> = {
  phone_invalid: 'That phone number does not look right. Check it and try again.',
  postcode_invalid: 'Give the full postcode, such as NG5 1AA.',
  postcode_needed: 'There is no postcode on record for them. Give the postcode of the new job.',
  not_a_customer: 'That is someone on your team, so no quote was started.',
  not_allowed_in_staging: 'This is the test version, which records only its test numbers.',
};

type Unstarted = Extract<DeskStartQuoteResult, { outcome: 'outside_area' | 'refused' }>;

const unstartedWords = (result: Unstarted) =>
  result.outcome === 'outside_area'
    ? `${result.district} is outside your service area, so no quote was started.`
    : REFUSED[result.reason];

type OpenJobs = Extract<DeskStartQuoteResult, { outcome: 'open_jobs' }>;

/** Ask for a job to quote. One job to quote is opened as it is; several are Ben's to choose from. */
function useStart(onPick: (jobId: string) => void, onStarted: (jobId: string) => void) {
  const client = useApiClient();
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (request: DeskStartQuoteRequest) => client.post('deskStartQuote', {}, request),
    onSuccess: async (result) => {
      if (result.outcome === 'started') {
        onStarted(result.jobId);
        await Promise.all(
          ['deskJobs', 'deskHome'].map((key) => queries.invalidateQueries({ queryKey: [key] })),
        );
      } else if (result.outcome === 'open_jobs' && result.jobs.length === 1) onPick(result.jobs[0]!.jobId);
    },
  });
}

const severalOf = (result: DeskStartQuoteResult | undefined): OpenJobs | null =>
  result?.outcome === 'open_jobs' && result.jobs.length > 1 ? result : null;

const unstartedOf = (result: DeskStartQuoteResult | undefined): Unstarted | null =>
  result?.outcome === 'outside_area' || result?.outcome === 'refused' ? result : null;

function Which({
  name,
  jobs,
  onPick,
}: {
  name: string;
  jobs: readonly { jobId: string; title: string; stage: JobStage }[];
  onPick: (jobId: string) => void;
}) {
  return (
    <ul className="hq-which" aria-label={`Which job for ${name}`}>
      {jobs.map((job) => (
        <li key={job.jobId}>
          <button type="button" className="hb-btn" onClick={() => onPick(job.jobId)}>
            {job.title}
            <small>{STAGE_LABELS[job.stage]}</small>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Field({
  label,
  inputRef,
  ...input
}: {
  label: string;
  inputRef?: Ref<HTMLInputElement>;
} & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="hq-field">
      <span>{label}</span>
      <input ref={inputRef} className="hs-field" {...input} />
    </label>
  );
}

const postcodeInput = {
  placeholder: 'NG5 1AA',
  autoComplete: 'off',
  autoCapitalize: 'characters',
  maxLength: 12,
} as const;

/** A past customer pressed: a new job at their last home, or, where that cannot be, at one Ben types. */
function PastCustomer({
  customer,
  about,
  onPick,
  onStarted,
}: {
  customer: Customer;
  about: string;
  onPick: (jobId: string) => void;
  onStarted: (jobId: string) => void;
}) {
  const start = useStart(onPick, onStarted);
  const [postcode, setPostcode] = useState('');
  // Kept through the next attempt, so the field Ben is typing in stays where it is.
  const [asking, setAsking] = useState(false);
  const several = severalOf(start.data);
  const unstarted = unstartedOf(start.data);
  const field = useRef<HTMLInputElement>(null);
  const needsPostcode =
    unstarted?.outcome === 'outside_area' ||
    (unstarted?.outcome === 'refused' && unstarted.reason.startsWith('postcode_'));
  useEffect(() => {
    if (needsPostcode) setAsking(true);
  }, [needsPostcode]);
  useEffect(() => {
    if (asking) field.current?.focus();
  }, [asking]);
  const send = (typed?: string) =>
    start.mutate({ who: 'past', partyId: customer.partyId, ...(typed ? { postcode: typed } : {}) });
  return (
    <li className="dv-card">
      <button type="button" className="dv-row" disabled={start.isPending} onClick={() => send()}>
        <span className="dv-row-main">
          <b>{customer.name}</b>
          <small>{start.isPending ? 'Starting the quote' : about}</small>
        </span>
        <span className="dk-tag">New job</span>
      </button>
      {unstarted && (
        <p className="hq-notice" role="alert">
          {unstartedWords(unstarted)}
        </p>
      )}
      {start.isError && (
        <p className="hq-notice" role="alert">
          That did not go through. Try again.
        </p>
      )}
      {asking && (
        <form
          className="hq-elsewhere"
          onSubmit={(event) => {
            event.preventDefault();
            send(postcode.trim());
          }}
        >
          <Field
            {...postcodeInput}
            label="Postcode of the new job"
            inputRef={field}
            value={postcode}
            onChange={(event) => setPostcode(event.target.value)}
          />
          <button type="submit" className="hb-btn hq-go" disabled={!postcode.trim() || start.isPending}>
            Start the quote
          </button>
        </form>
      )}
      {several && <Which name={several.name} jobs={several.jobs} onPick={onPick} />}
    </li>
  );
}

function SomeoneNew({
  typed,
  onBack,
  onPick,
  onStarted,
}: {
  /** What Ben had searched for, which is the name or the number he is adding. */
  typed: string;
  onBack: () => void;
  onPick: (jobId: string) => void;
  onStarted: (jobId: string) => void;
}) {
  const number = PHONE_AS_TYPED.test(typed);
  const [name, setName] = useState(number ? '' : typed);
  const [phone, setPhone] = useState(number ? typed : '');
  const [postcode, setPostcode] = useState('');
  const start = useStart(onPick, onStarted);
  const several = severalOf(start.data);
  const unstarted = unstartedOf(start.data);
  const nameField = useRef<HTMLInputElement>(null);
  const phoneField = useRef<HTMLInputElement>(null);
  const [startsAt] = useState(() => (name ? phoneField : nameField));
  useEffect(() => startsAt.current?.focus(), [startsAt]);
  const complete = !!(name.trim() && phone.trim() && postcode.trim());
  // An answer is about what was sent: changing a field takes it away.
  const edit = (set: (value: string) => void) => (event: { target: { value: string } }) => {
    if (!start.isPending) start.reset();
    set(event.target.value);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (complete && !start.isPending)
      start.mutate({ who: 'new', name: name.trim(), phone: phone.trim(), postcode: postcode.trim() });
  };
  return (
    // Round the body and the footer, so Enter in a field presses Start the quote.
    <form className="hq-whole" aria-label="Someone new" onSubmit={submit}>
      <div className="hb-card-body">
        <div className="hq-new">
          <Field label="Name" inputRef={nameField} value={name} maxLength={120} onChange={edit(setName)} />
          <Field
            label="Phone"
            inputRef={phoneField}
            type="tel"
            inputMode="tel"
            autoComplete="off"
            placeholder="07700 900123"
            maxLength={40}
            value={phone}
            onChange={edit(setPhone)}
          />
          <Field {...postcodeInput} label="Postcode" value={postcode} onChange={edit(setPostcode)} />
        </div>
        {unstarted && (
          <p className="hq-notice" role="alert">
            {unstartedWords(unstarted)}
          </p>
        )}
        {start.isError && (
          <p className="hq-notice" role="alert">
            That did not go through. Try again.
          </p>
        )}
        {several && (
          <>
            <p className="hq-notice" role="status">
              {several.name} already has this number. Which job is it?
            </p>
            <Which name={several.name} jobs={several.jobs} onPick={onPick} />
          </>
        )}
      </div>
      <footer className="hb-card-foot hq-foot">
        <button type="button" className="hb-btn hq-back" onClick={onBack}>
          Back
        </button>
        <button type="submit" className="hb-btn hq-go" disabled={!complete || start.isPending}>
          {start.isPending ? 'Starting' : 'Start the quote'}
        </button>
      </footer>
    </form>
  );
}

export function DeskWhoFor({
  now,
  onPick,
  onStarted,
  onClose,
}: {
  now: Date;
  onPick: (jobId: string) => void;
  /** A job opened just now, with nothing on it yet. */
  onStarted: (jobId: string) => void;
  onClose: () => void;
}) {
  const list = useRoute('deskJobs');
  const [words, setWords] = useState('');
  const [which, setWhich] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!adding) field.current?.focus();
  }, [adding]);
  const found = list.data ? customersOf(list.data.jobs).filter((one) => matches(one, words)) : [];
  const typed = words.trim();
  return (
    <section aria-label="Who is it for?" className="hb-card hq-card">
      <div className="hb-card-meta">
        <span className="hb-chip">Quote</span>
        <span className="hq-head-buttons">
          <button type="button" className="hb-icon" onClick={onClose} aria-label="Close quote">
            <OutlineIcon>
              <path d="M18 6 6 18M6 6l12 12" />
            </OutlineIcon>
          </button>
        </span>
      </div>
      <header className="hb-card-head">
        <span className="hb-card-title">
          <h2>Who is it for?</h2>
        </span>
      </header>
      {adding ? (
        <SomeoneNew typed={typed} onBack={() => setAdding(false)} onPick={onPick} onStarted={onStarted} />
      ) : (
        <div className="hb-card-body">
          <input
            ref={field}
            type="search"
            className="hs-field"
            aria-label="Name or phone number"
            placeholder="Name or phone number"
            value={words}
            onChange={(event) => setWords(event.target.value)}
          />
          {list.isPending && <p className="dk-quiet">Loading your customers</p>}
          {list.isError && (
            <p className="dk-quiet" role="alert">
              Your customers could not be loaded.{' '}
              <button type="button" className="dk-link" onClick={() => void list.refetch()}>
                Try again
              </button>
            </p>
          )}
          {list.data && !found.length && <p className="dk-quiet">No customer matches.</p>}
          {found.length > 0 && (
            <ul className="dv-list" aria-label="Customers">
              {found.slice(0, SHOWN).map((customer) =>
                customer.jobs.length ? (
                  <li key={customer.partyId} className="dv-card">
                    <button
                      type="button"
                      className="dv-row"
                      aria-expanded={customer.jobs.length > 1 ? which === customer.partyId : undefined}
                      onClick={() => {
                        if (customer.jobs.length === 1) onPick(customer.jobs[0]!.jobId);
                        else setWhich(which === customer.partyId ? null : customer.partyId);
                      }}
                    >
                      <span className="dv-row-main">
                        <b>{customer.name}</b>
                        <small>{aboutWords(customer, now)}</small>
                      </span>
                      {customer.jobs.length > 1 && (
                        <span className="dk-tag dk-wait">{customer.jobs.length} jobs</span>
                      )}
                    </button>
                    {which === customer.partyId && (
                      <Which name={customer.name} jobs={customer.jobs} onPick={onPick} />
                    )}
                  </li>
                ) : (
                  <PastCustomer
                    key={customer.partyId}
                    customer={customer}
                    about={aboutWords(customer, now)}
                    onPick={onPick}
                    onStarted={onStarted}
                  />
                ),
              )}
            </ul>
          )}
          {found.length > SHOWN && <p className="dk-quiet">Type to find anyone else.</p>}
          <button type="button" className="hb-btn hq-someone" onClick={() => setAdding(true)}>
            {typed && !PHONE_AS_TYPED.test(typed) ? `Add ${typed}` : 'Add someone new'}
          </button>
        </div>
      )}
    </section>
  );
}

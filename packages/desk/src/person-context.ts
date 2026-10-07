/**
 * What the Person record carries into a new conversation (the page's `§state`: "Starts from the
 * Person: its first facts are the context the Person record carries, each sourced, so the first reply
 * to a returning person can name their job"; Contract 1: resolve returns "a context read of earlier
 * threads, quotes, bookings and invoices", answer 148: "Yes, start from what we know").
 *
 * Read-only, from what we already hold (answer 148): this desk's earlier conversations with the
 * person, the quotes on the person's own numbers (`personalized_quotes` by phone), and, for a turn
 * whose own key proved a CRM record on a proven channel (answer 126), that record's jobs and invoices.
 * Nothing here writes a row or a CRM field.
 *
 * Each item becomes one fact on the new conversation, sourced `person_context` with the key and the
 * channel the turn arrived on. A context read on a web-form turn routes and holds but is never spoken
 * back until the person writes on a proven channel from that number (answer 176; X13):
 * case-file.ts `customerVisibleFacts` keeps it from the composer until then. No value carries a
 * figure: a price is only ever one line of the live quote, read by Quoting (answer 23).
 *
 * The location of an earlier job crosses too, and is the one item here that is NEVER spoken back on
 * any channel (answer 220, 25 Sep 2026: "CARRY THE ADDRESS, BUT NEVER SAY IT BACK. The desk knows
 * where a returning customer lives, so it stops asking on every new job and can route and hold
 * sensibly - and it never repeats the address to them unless they give it again on a channel they
 * have proven"). It comes from this desk's own earlier conversations, never from the customer's CRM
 * record, whose read deliberately excludes the email, the postal address and the postcode
 * (service/customer-record.ts). `contextSpeakable` refuses it to the composer whatever channel the
 * turn came on, and `isCarriedLocation` keeps it out of every model's prompt and every lane's read
 * (answer 46), so the desk reads it in its own rules alone (`carriedLocation`): instead of asking for
 * the postcode it asks them to confirm the new job is at the same address without naming it, and a
 * yes copies it into the job (answer 224; scoping-tools.ts `nextQuestion`, `confirmSameAddress`).
 * Once the customer confirms it, it is the job's location but still never spoken back
 * (case-file.ts `isConfirmedCarriedLocation`); only once they give it themselves is it an ordinary
 * `location` fact of their own turn and speakable like any other.
 */
import { refuseProductionHost } from '@handy-os/contracts';
import {
  formContextProven,
  isCarriedLocation,
  recordFact,
  staleClosed,
  type CaseFile,
  type CaseFileDeps,
  type Fact,
} from './case-file';
import { fullPostcodeIn } from './lexicon';
import type { CanonicalKey, ChannelKind } from './identity';
import type { CaseFileStore } from './store';
import type { QuoteStatus } from './record-types';

export type ContextItemKind = 'thread' | 'quote' | 'booking' | 'invoice' | 'location';

export interface ContextItem {
  kind: ContextItemKind;
  /** The case id, quote slug, booking ref or invoice number. */
  ref: string;
  /** What it was about, in plain words; never a figure. */
  label: string;
  /** Where it stands: a stage, a quote status, an invoice status. */
  status: string | null;
  at: string | null;
}

/** A quote on one of the person's numbers, as the context reads it. */
export interface ContextQuote {
  slug: string;
  job: string | null;
  status: QuoteStatus;
  at: string | null;
}

/** The quotes held on a person's phone numbers, newest first; drafts are Ben's and are left out. */
export interface QuoteContextReader {
  quotesFor(phones: string[]): Promise<ContextQuote[]>;
}

/** A proven customer's CRM record, as far as the context names it: jobs and sent invoices. */
export interface RecordContextReader {
  itemsFor(customerId: string): Promise<ContextItem[]>;
}

export interface PersonContextDeps {
  quotes?: QuoteContextReader;
  records?: RecordContextReader;
  log?: (line: string) => void;
}

/** At most this many of each kind are carried into a conversation. */
export const CONTEXT_ITEMS_MAX = 3;

/** One location only: where they live now, from their newest earlier conversation that recorded one (answer 220). */
export const CONTEXT_LOCATION_MAX = 1;

const JOB_WORDS_MAX = 120;
const FIGURE = /£\s*\d|\b\d[\d,]*(?:\.\d+)?\s*(?:pounds?|quid|gbp)\b|\b\d+p\b/i;

const clean = (s: string | null | undefined): string | null => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim().slice(0, JOB_WORDS_MAX);
  return t && !FIGURE.test(t) ? t : null;
};

/** The labels an item carries when it has no job words of its own: never a job to say back. */
export const EARLIER_JOB_LABEL = 'the job on an earlier conversation';
export const QUOTE_WE_SENT_LABEL = 'a quote we sent';
/** Where an earlier conversation the 30-day stale quote close shut stands, in words. */
export const STALE_QUOTE_STATUS = 'quote not taken up';

/** The person's earlier conversations on this desk, newest first: each one's job, and its quote and booking. */
export function earlierConversations(
  store: CaseFileStore,
  personId: string,
  exceptCaseId: string,
): ContextItem[] {
  const files = store
    .all()
    .filter((f) => f.id !== exceptCaseId && f.parties.some((p) => p.personId === personId));
  const lastAt = (f: CaseFile) => f.turns[f.turns.length - 1]?.at ?? f.openedAt;
  files.sort((a, b) => Date.parse(lastAt(b)) - Date.parse(lastAt(a)));
  const items: ContextItem[] = [];
  for (const f of files) {
    const job = clean(f.job.type);
    // A quote closed after 30 days untaken stands at `done` only as a close (answer 125): its job was never done, so it is never said as done.
    if (job)
      items.push({
        kind: 'thread',
        ref: f.id,
        label: job,
        status: staleClosed(f) ? STALE_QUOTE_STATUS : f.stage,
        at: lastAt(f),
      });
    if (f.job.quoteRef)
      items.push({
        kind: 'quote',
        ref: f.job.quoteRef,
        label: job ?? EARLIER_JOB_LABEL,
        status: null,
        at: lastAt(f),
      });
    if (f.job.bookingRef)
      items.push({
        kind: 'booking',
        ref: f.job.bookingRef,
        label: job ?? EARLIER_JOB_LABEL,
        status: f.stage,
        at: lastAt(f),
      });
    // Where that job was, as a full postcode or not at all: a half postcode or a place word such
    // as "office" was never the location (answer 167), so neither is carried (answer 220).
    const where = fullPostcodeIn(f.job.location);
    if (where) items.push({ kind: 'location', ref: f.id, label: where, status: null, at: lastAt(f) });
  }
  return items;
}

/** What a thrown value says of itself: its message where it carries one, else the value itself. */
const thrownMessage = (error: unknown): string =>
  String((error as { message?: unknown } | null | undefined)?.message ?? error);

/** Newest first by the item's own date, an undated item last; stable under `Array.prototype.sort`. */
function newestFirst(a: ContextItem, b: ContextItem): number {
  const x = a.at ? Date.parse(a.at) : NaN,
    y = b.at ? Date.parse(b.at) : NaN;
  if (Number.isNaN(x) || Number.isNaN(y)) return Number.isNaN(x) ? (Number.isNaN(y) ? 0 : 1) : -1;
  return y - x;
}

/**
 * The whole context read for a person: earlier conversations, then quotes on their numbers (a quote an
 * earlier conversation already names takes the quote's own status), then the proven record's items.
 * A reader that fails leaves its part out and says so; the rest still comes.
 */
export async function readPersonContext(
  input: {
    store: CaseFileStore;
    personId: string;
    phones: string[];
    exceptCaseId: string;
    customerId: string | null;
  },
  deps: PersonContextDeps = {},
): Promise<ContextItem[]> {
  const log = deps.log ?? (() => undefined);
  const items = earlierConversations(input.store, input.personId, input.exceptCaseId);
  if (deps.quotes) {
    try {
      for (const q of await deps.quotes.quotesFor(input.phones)) {
        const had = items.find((i) => i.kind === 'quote' && i.ref === q.slug);
        if (had) {
          had.status = q.status;
          if (q.job && !clean(had.label)) had.label = q.job;
          // The quote's own date; where the phone read has none, the naming conversation's is the only date there is.
          had.at = q.at ?? had.at;
          continue;
        }
        items.push({
          kind: 'quote',
          ref: q.slug,
          label: clean(q.job) ?? QUOTE_WE_SENT_LABEL,
          status: q.status,
          at: q.at,
        });
      }
    } catch (e) {
      log(`person context: the quotes on this person's numbers could not be read (${thrownMessage(e)})`);
    }
  }
  if (deps.records && input.customerId) {
    try {
      items.push(...(await deps.records.itemsFor(input.customerId)));
    } catch (e) {
      log(`person context: the customer record could not be read (${thrownMessage(e)})`);
    }
  }
  const out: ContextItem[] = [];
  for (const kind of ['thread', 'quote', 'booking', 'invoice', 'location'] as ContextItemKind[]) {
    const ofKind = items.filter((i) => i.kind === kind);
    if (kind === 'quote') ofKind.sort(newestFirst);
    out.push(...ofKind.slice(0, kind === 'location' ? CONTEXT_LOCATION_MAX : CONTEXT_ITEMS_MAX));
  }
  return out;
}

/** The fact key each item kind is recorded under on the new conversation. */
export const CONTEXT_FACT_KEY: Record<ContextItemKind, string> = {
  thread: 'earlier_job',
  quote: 'earlier_quote',
  booking: 'earlier_booking',
  invoice: 'earlier_invoice',
  location: 'earlier_location',
};

/** An item as a fact's value: what it was about and where it stands, in words. */
export function contextValue(item: ContextItem): string {
  return item.status ? `${item.label} (${item.status.replace(/_/g, ' ')})` : item.label;
}

/** The inverse of `contextValue`, so a reader takes the label and the standing back out of the one fact that wrote them. */
export function contextParts(value: string): { label: string; status: string | null } {
  const m = /^(.*) \(([^()]*)\)$/.exec(value.trim());
  return m ? { label: m[1]!.trim(), status: m[2]!.trim() || null } : { label: value.trim(), status: null };
}

/**
 * The quotes the Person record carried into this conversation (answer 148), newest first by each
 * quote's own date and once each: `startFromPerson` makes that order and the dedupe across every
 * identity joined into the person as it writes them (`readPersonContext`'s own sort only decides
 * which quotes survive its per-kind cap). Read back from the `earlier_quote` facts, so a returning person's new conversation can be answered
 * from the quote we already hold on their number without asking what the job is. Read-only, and
 * never a figure: the facts themselves carry none.
 */
export function earlierQuotes(
  file: CaseFile,
): Array<{ ref: string; label: string; status: string | null; fact: Fact }> {
  return file.facts.flatMap((f) => {
    if (f.key !== CONTEXT_FACT_KEY.quote || f.source.kind !== 'person_context' || f.source.item !== 'quote')
      return [];
    return [{ ref: f.source.ref, ...contextParts(f.value), fact: f }];
  });
}

/**
 * "The quote" carried in for a person, wherever the desk names one (the chase's quote status, the
 * missed call's text and Ben's reminder): the newest by the quote's own date, never the date of a
 * conversation that mentions it and never storage order. A design choice: the agent map is silent
 * on which of several held quotes a chase means, and every reader takes it from here so none can
 * pick differently.
 */
export function newestEarlierQuote(file: CaseFile): ReturnType<typeof earlierQuotes>[number] | null {
  return earlierQuotes(file)[0] ?? null;
}

/**
 * The booked job the Person carried into this conversation (X22: "a message after a close opens a
 * new conversation that starts from the Person, booked job included"; answers 156, 183: after
 * booking the desk keeps talking). A conversation closes on `booked` (answer 112) and the person's
 * next message opens a new one, so the job they are still waiting on reaches it only as this
 * context: the `earlier_booking` fact of an earlier conversation of this desk that stands at
 * `booked`, newest first. A job that is done is finished work, not a booking to move, and a
 * CRM-record booking carries no standing of its own here (Service reads it live), so neither is
 * one. Read by the date-change rule (`§escalation` tier two, "A change to a booked date"): a
 * request to move it on the new conversation is a held item for Ben, whatever the diary can say.
 */
export function carriedBooking(file: CaseFile): { ref: string; label: string; fact: Fact } | null {
  for (const f of file.facts) {
    if (
      f.key !== CONTEXT_FACT_KEY.booking ||
      f.source.kind !== 'person_context' ||
      f.source.item !== 'booking'
    )
      continue;
    const { label, status } = contextParts(f.value);
    if (status === 'booked') return { ref: f.source.ref, label, fact: f };
  }
  return null;
}

/**
 * Where the person's earlier job was, carried into this conversation as a full postcode (answer 220).
 * Read by the desk's own rules only: the same-address confirmation that stands in for the postcode
 * question, and the copy a yes makes (scoping-tools.ts, answer 224). It is never spoken back and never
 * shown to a model (case-file.ts `isCarriedLocation`), so this function is the only way to read it.
 */
export function carriedLocation(file: CaseFile): { postcode: string; fact: Fact } | null {
  for (let i = file.facts.length - 1; i >= 0; i--) {
    const f = file.facts[i]!;
    if (f.key !== CONTEXT_FACT_KEY.location || !isCarriedLocation(f)) continue;
    const postcode = fullPostcodeIn(f.value);
    if (postcode) return { postcode, fact: f };
  }
  return null;
}

/**
 * The carried location where the desk may act on it in words the customer reads: read on a proven
 * channel, or on a web form whose number has since written on one (answer 176, X13). The one reading
 * behind the same-address ask, the guard that refuses a composed address ask and the unknowns Scoping
 * drops, so none of them tells whoever typed a number into a web form that we hold its address.
 */
export function provenCarriedLocation(file: CaseFile): { postcode: string; fact: Fact } | null {
  const carried = carriedLocation(file);
  return carried && formContextProven(file, carried.fact) ? carried : null;
}

/**
 * The context as facts on a newly opened conversation, each sourced to the Person and the key and
 * channel the turn came on. The quotes are written once per quote and newest first by their own
 * date, whatever order the identities joined into the person were read in, so `newestEarlierQuote`
 * holds by construction. The location is written the same way: one only, the newest across every
 * identity by its own date, so `carriedLocation` is the address of their latest job by this ordering
 * and not by which identity was read last. Never write a location per identity: a joined identity's
 * older address would then be the one a yes binds to the new job (answer 224).
 */
export function startFromPerson(
  file: CaseFile,
  input: { personId: string; viaKey: CanonicalKey; viaChannel: ChannelKind; items: ContextItem[] },
  deps: CaseFileDeps = {},
): Fact[] {
  const byRef = new Map<string, ContextItem>();
  for (const item of input.items) {
    if (item.kind !== 'quote') continue;
    const had = byRef.get(item.ref);
    if (!had || (had.status == null && item.status != null)) byRef.set(item.ref, item);
  }
  const quotes = Array.from(byRef.values()).sort(newestFirst);
  const locations = input.items
    .filter((i) => i.kind === 'location')
    .sort(newestFirst)
    .slice(0, CONTEXT_LOCATION_MAX);
  let slot = 0,
    placed = 0;
  const ordered = input.items.flatMap((item) =>
    item.kind === 'quote'
      ? slot < quotes.length
        ? [quotes[slot++]!]
        : []
      : item.kind === 'location'
        ? placed < locations.length
          ? [locations[placed++]!]
          : []
        : [item],
  );
  const out: Fact[] = [];
  for (const item of ordered) {
    const rec = recordFact(
      file,
      {
        key: CONTEXT_FACT_KEY[item.kind],
        value: contextValue(item),
        source: {
          kind: 'person_context',
          personId: input.personId,
          item: item.kind,
          ref: item.ref,
          viaKey: input.viaKey,
          viaChannel: input.viaChannel,
        },
        by: 'person',
      },
      deps,
    );
    if (rec.ok) out.push(rec.value);
  }
  return out;
}

/** A memory reader for tests and the sandbox door's seed. */
export class MemoryQuoteContext implements QuoteContextReader {
  constructor(private readonly quotes: Array<ContextQuote & { phone: string }> = []) {
    refuseProductionHost('the memory quote context');
  }
  add(q: ContextQuote & { phone: string }): void {
    this.quotes.push(q);
  }
  clear(): void {
    this.quotes.length = 0;
  }
  async quotesFor(phones: string[]): Promise<ContextQuote[]> {
    const tails = new Set(phones.map((p) => p.replace(/\D/g, '').slice(-10)));
    return this.quotes
      .filter((q) => tails.has(q.phone.replace(/\D/g, '').slice(-10)))
      .map(({ phone: _p, ...q }) => q);
  }
}

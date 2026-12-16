/**
 * The customer context block on the case file retains the legacy evidence about the job's situation
 * and the customer's stated needs, the rule's reading, and Ben's marks. It sits beside the brief:
 * the brief is what the job needs; context guides presentation and never reaches a price.
 *
 * The compatibility reading is recorded for Ben. Independent picture dimensions drive bounded
 * presentation directives; neither the reading nor the picture reaches price arithmetic.
 *
 *   said      the lead agent's extraction pass records what the customer said, quoted: each pass
 *             reads the whole thread, so each successful context read replaces the last pass's
 *             signals, including clearing them when it finds none. A customer who corrects us
 *             ("it's my own flat actually") is read afresh
 *             (`recordSaidContext`).
 *   observed  code adds what the record already shows, with no quote (`observedContextSignals`).
 *   read      the rule in @handy-os/domain decides (`readCaseContext`).
 *   marked    Ben marks a reading right, or wrong with what it should have read, which becomes a
 *             `staff_set` signal that overrides the evidence (`markCustomerContext`).
 *
 * The block is personal data: it is in the case file's record, so retention and erasure reach it
 * with the file, and it belongs in a subject-access answer. No quote that carries a protected
 * detail (age, living alone, family, health and the rest, `protectedDetailIn`) is ever kept.
 */
import {
  CONTEXT_QUOTE_MAX,
  CONTEXT_SIGNAL_KINDS,
  GATE_TAXONOMY,
  SAID_CONTEXT_SIGNAL_KINDS,
  CustomerTimeframe,
  type CustomerPicture,
  type PresentationDirectives,
  type ContextNeed,
  type ContextProperty,
  type ContextSignalKind,
  type ContextVerdict,
  type CustomerContextView,
  type SaidContextSignalKind,
} from '@handy-os/contracts';
import {
  contextBand,
  CUSTOMER_CONTEXT_RULES,
  listedJobs,
  protectedDetailIn,
  readCustomerContext,
  type ContextBand,
} from '@handy-os/domain';
import { pictureGaps, pictureOf, presentationOf } from './customer-picture';
import { isWhosePlaceSignal, whosePlaceQuoteRefusal } from './whose-place';
import { randomUUID } from 'node:crypto';
import { customerVisibleFacts, type CaseFile, type CaseFileDeps, type FactSource } from './case-file';

/** Who records a said signal: the lead agent's extraction pass. */
export const CONTEXT_SAID_BY = 'agent:lead';
/** Who records an observed signal. */
export const CONTEXT_OBSERVED_BY = 'system:customer-context';

export interface ContextSignal {
  id: string;
  kind: ContextSignalKind;
  value: string | number | boolean;
  /** The customer's own words, at most `CONTEXT_QUOTE_MAX` characters; null for an observed signal. */
  quote: string | null;
  source: FactSource | { kind: 'staff'; markId: string };
  confidence: number;
  by: string;
  at: string;
}

export interface ContextReadingRecord {
  /** Counts up each time the reading changes: the number its event and Ben's mark carry. */
  n: number;
  property: { value: ContextProperty; confidence: number; decided: boolean };
  need: { value: ContextNeed; confidence: number; decided: boolean };
  rulesVersion: number;
  signalIds: string[];
  at: string;
}

export interface ContextMark {
  id: string;
  /** The reading marked. */
  reading: number;
  verdict: ContextVerdict;
  /** What it should have read, on a wrong mark. */
  property?: ContextProperty;
  need?: ContextNeed;
  by: string;
  at: string;
}

export interface CustomerContextBlock {
  picture?: CustomerPicture;
  presentations?: {
    id: string;
    purpose: 'reply' | 'quote';
    sourceTurnId: string | null;
    pictureVersion: number;
    directives: PresentationDirectives;
    at: string;
    replyTurnId?: string;
    quoteVersionId?: string;
    /** The version the customer was placed in and whether a said cue was held: ids and flags only. */
    tailoring?: 'tailored' | 'standard';
    saidCue?: boolean;
  }[];
  /**
   * How formally the customer writes, as the extraction pass last read it from their typed messages,
   * with the turn it rests on. A read label that the reply follows on every turn, never something the
   * customer said, and never about the person.
   */
  writingStyle?: { style: 'casual' | 'neutral' | 'formal'; turnId: string; at: string };
  signals: ContextSignal[];
  reading: ContextReadingRecord | null;
  marks: ContextMark[];
}

/** One said signal as the extraction pass hands it over, its message already turned into a turn. */
export interface SaidContextInput {
  kind: string;
  quote: string;
  confidence: number;
  turnId: string;
}

/** The observed signals' fixed confidence: code saw them, so the rule's weight alone says how much they count. */
const OBSERVED_CONFIDENCE = 1;

/** Webmail domains: an address at any other domain is a company's. Only the class is kept, never the domain. */
const WEBMAIL = new Set([
  'gmail.com',
  'googlemail.com',
  'hotmail.com',
  'hotmail.co.uk',
  'outlook.com',
  'live.com',
  'live.co.uk',
  'msn.com',
  'yahoo.com',
  'yahoo.co.uk',
  'ymail.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'aol.co.uk',
  'btinternet.com',
  'btopenworld.com',
  'sky.com',
  'virginmedia.com',
  'talktalk.net',
  'tiscali.co.uk',
  'ntlworld.com',
  'protonmail.com',
  'proton.me',
  'gmx.com',
  'gmx.co.uk',
  'mail.com',
]);

const SAID: ReadonlySet<string> = new Set(SAID_CONTEXT_SIGNAL_KINDS);
const KINDS: ReadonlySet<string> = new Set(CONTEXT_SIGNAL_KINDS);
const CUSTOMER_ROLES: ReadonlySet<string> = new Set([
  'known_customer',
  'business_customer',
  'new_person',
  'tenant',
  'landlord',
]);

export const isContextSignalKind = (kind: unknown): kind is ContextSignalKind =>
  typeof kind === 'string' && KINDS.has(kind);

const blockOf = (file: CaseFile): CustomerContextBlock =>
  (file.context ??= { signals: [], reading: null, marks: [] });

const plain = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/**
 * Put the extraction pass's said signals on the case in place of the last pass's. A signal is kept
 * only when its kind is in the closed vocabulary, its quote is the customer's own words in the
 * message it cites (a customer's message or a call transcript), short, and free of any protected
 * detail. Returns why each one left out was left out.
 */
export function recordSaidContext(
  file: CaseFile,
  said: readonly SaidContextInput[],
  deps: CaseFileDeps = {},
): string[] {
  const now = (deps.now ?? (() => new Date()))().toISOString();
  const newId = deps.newId ?? ((prefix: string) => `${prefix}_${randomUUID()}`);
  const left: string[] = [];
  const kept: ContextSignal[] = [];
  for (const signal of said) {
    if (!SAID.has(signal.kind)) {
      left.push(`${signal.kind}: not a said context signal`);
      continue;
    }
    const quote = signal.quote.replace(/\s+/g, ' ').trim();
    // Whose place it is goes through the one rule, as the picture's property fact does.
    if (isWhosePlaceSignal(signal.kind)) {
      const refused = whosePlaceQuoteRefusal(file, signal.turnId, quote);
      if (refused) {
        left.push(`${signal.kind}: ${refused}`);
        continue;
      }
    } else if (!quote || quote.length > CONTEXT_QUOTE_MAX) {
      left.push(`${signal.kind}: a quote is a phrase of at most ${CONTEXT_QUOTE_MAX} characters`);
      continue;
    }
    const turn = file.turns.find((t) => t.id === signal.turnId);
    const customers = file.parties.filter((p) => CUSTOMER_ROLES.has(p.role)).map((p) => p.personId);
    const theirs =
      !!turn &&
      (turn.kind === 'call_transcript' || (turn.direction === 'inbound' && customers.includes(turn.partyId)));
    if (!theirs || !plain(turn.body).includes(plain(quote))) {
      left.push(`${signal.kind}: the quote is not the customer's words in the message it cites`);
      continue;
    }
    const detail = protectedDetailIn(quote);
    if (detail) {
      left.push(`${signal.kind}: the quote says something about the person, never kept`);
      continue;
    }
    if (kept.some((k) => k.kind === signal.kind && k.quote === quote)) continue;
    kept.push({
      id: newId('ctx'),
      kind: signal.kind as SaidContextSignalKind,
      value: true,
      quote,
      source: { kind: 'thread', turnId: signal.turnId },
      confidence: Math.min(1, Math.max(0, signal.confidence)),
      by: CONTEXT_SAID_BY,
      at: now,
    });
  }
  const block = blockOf(file);
  block.signals = [...block.signals.filter((s) => s.by !== CONTEXT_SAID_BY), ...kept];
  return left;
}

/** Keep the extraction pass's reading of how they write, with the customer's message it rests on. */
export function recordWritingStyle(
  file: CaseFile,
  reading: { style: 'casual' | 'neutral' | 'formal'; turnId: string },
  deps: CaseFileDeps = {},
): void {
  blockOf(file).writingStyle = { ...reading, at: (deps.now ?? (() => new Date()))().toISOString() };
}

/** The stored reading of how the customer writes; neutral when none was made. */
export const writingStyleOf = (file: CaseFile): 'casual' | 'neutral' | 'formal' =>
  file.context?.writingStyle?.style ?? 'neutral';

/** What the record already shows about the situation, with no quote and nothing asked. */
export function observedContextSignals(file: CaseFile, at: string): ContextSignal[] {
  const out: ContextSignal[] = [];
  const add = (kind: ContextSignalKind, value: string | number | boolean, source: ContextSignal['source']) =>
    out.push({
      id: `ctx_observed_${kind}`,
      kind,
      value,
      quote: null,
      source,
      confidence: OBSERVED_CONFIDENCE,
      by: CONTEXT_OBSERVED_BY,
      at,
    });
  const customer = file.parties.find((p) => CUSTOMER_ROLES.has(p.role));
  if (customer?.companyName?.trim())
    add('company_name_given', true, {
      kind: 'customer_record',
      customerId: customer.personId,
      field: 'companyName',
    });
  const company = customer?.channels.some((c) => {
    if (c.kind !== 'email') return false;
    const domain = c.address.split('@')[1]?.toLowerCase();
    return !!domain && !WEBMAIL.has(domain);
  });
  if (customer && company)
    add('company_email_domain', true, {
      kind: 'customer_record',
      customerId: customer.personId,
      field: 'email',
    });
  const facts = customerVisibleFacts(file);
  const jobType = facts.findLast((f) => f.key === 'job_type');
  const category = facts.findLast((f) => f.key === 'category')?.value ?? null;
  const jobs = jobType ? listedJobs(GATE_TAXONOMY, category, jobType.value).length : 0;
  if (jobType && jobs >= 2) add('jobs_listed', jobs, jobType.source);
  const timeframe = facts.findLast((f) => f.key === 'customer_timeframe');
  if (timeframe) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(timeframe.value);
    } catch {
      parsed = null;
    }
    const read = CustomerTimeframe.safeParse(parsed);
    if (read.success && read.data.urgency === 'urgent') add('timeframe_urgent', true, timeframe.source);
  }
  const haggle = file.routes.findLast((r) => r.priceNegotiation);
  if (haggle) add('router_price_negotiation', true, { kind: 'thread', turnId: haggle.turnId });
  return out;
}

const bandsOf = (reading: Pick<ContextReadingRecord, 'property' | 'need'>) => ({
  propertyBand: contextBand(reading.property.confidence),
  needBand: contextBand(reading.need.confidence),
});

const sameReading = (a: ContextReadingRecord, b: Omit<ContextReadingRecord, 'n' | 'at'>) => {
  const [x, y] = [bandsOf(a), bandsOf(b)];
  return (
    a.property.value === b.property.value &&
    a.need.value === b.need.value &&
    x.propertyBand === y.propertyBand &&
    x.needBand === y.needBand &&
    a.rulesVersion === b.rulesVersion
  );
};

/**
 * Read the case afresh: the observed signals rebuilt from the record, then the rule over every
 * signal. The reading is replaced, under the next number, only when what it reads has changed; the
 * reading that changed is returned, or null.
 */
export function readCaseContext(file: CaseFile, deps: CaseFileDeps = {}): ContextReadingRecord | null {
  const at = (deps.now ?? (() => new Date()))().toISOString();
  const block = blockOf(file);
  block.signals = [
    ...block.signals.filter((s) => s.by !== CONTEXT_OBSERVED_BY),
    ...observedContextSignals(file, at),
  ];
  const read = readCustomerContext(block.signals, CUSTOMER_CONTEXT_RULES);
  const next: Omit<ContextReadingRecord, 'n' | 'at'> = {
    property: { ...read.property, value: read.property.value as ContextProperty },
    need: { ...read.need, value: read.need.value as ContextNeed },
    rulesVersion: read.rulesVersion,
    signalIds: read.signalIds,
  };
  if (block.reading && sameReading(block.reading, next)) {
    block.reading = { ...block.reading, ...next, n: block.reading.n, at: block.reading.at };
    return null;
  }
  block.reading = { ...next, n: (block.reading?.n ?? 0) + 1, at };
  return block.reading;
}

/** The reading as its event carries it: axis values and bands only, never a quote. */
export function contextReadPayload(reading: ContextReadingRecord): {
  reading: number;
  property: ContextProperty;
  propertyBand: ContextBand;
  need: ContextNeed;
  needBand: ContextBand;
  rulesVersion: number;
} {
  return {
    reading: reading.n,
    property: reading.property.value,
    need: reading.need.value,
    ...bandsOf(reading),
    rulesVersion: reading.rulesVersion,
  };
}

/** The case's context as Ben's case view shows it. */
export function customerContextView(file: CaseFile): CustomerContextView {
  const block = file.context;
  if (block) pictureOf(file);
  const reading = block?.reading ?? null;
  const mark = reading ? block!.marks.findLast((m) => m.reading === reading.n) : undefined;
  const supporting = new Set(reading?.signalIds ?? []);
  const signals = block?.signals ?? [];
  return {
    caseFileId: file.id,
    ...(block?.picture ? { picture: block.picture } : {}),
    presentation: presentationOf(file),
    // The strict desk view excludes comparison flags kept on the case for measuring tailoring.
    presentationHistory: (block?.presentations ?? []).slice(-10).map((receipt) => ({
      id: receipt.id,
      purpose: receipt.purpose,
      sourceTurnId: receipt.sourceTurnId,
      pictureVersion: receipt.pictureVersion,
      directives: receipt.directives,
      at: receipt.at,
      replyTurnId: receipt.replyTurnId,
      quoteVersionId: receipt.quoteVersionId,
    })),
    callChecklist: pictureGaps(file),
    reading: reading
      ? {
          n: reading.n,
          property: reading.property.decided ? reading.property.value : 'unknown',
          need: reading.need.value,
          ...bandsOf(reading),
          at: reading.at,
        }
      : null,
    // What supported the reading first, then the rest the rule weighed.
    evidence: [
      ...signals.filter((s) => supporting.has(s.id)),
      ...signals.filter((s) => !supporting.has(s.id)),
    ].map((s) => ({ kind: s.kind, value: s.value, quote: s.quote, confidence: s.confidence })),
    mark: mark ? { verdict: mark.verdict, at: mark.at } : null,
  };
}

/** Evidence validation, amendments and safe presentation, all on CaseFile.context. */
import {
  PICTURE_DIMENSIONS,
  PICTURE_VALUES,
  PictureFact,
  PictureNotice,
  PresentationDirectives,
  STANDARD_GUARANTEE_ORDER,
  guaranteeLedBy,
  type CustomerPicture,
  type PictureDimension,
  type PictureGap,
  PictureStatement,
} from '@handy-os/contracts';
import { createHash, randomUUID } from 'node:crypto';
import { inStandardVersion, shownVersion, turnsAsRead, type CaseFile, type CaseFileDeps } from './case-file';
import { isBareYes, quoteAboutThePerson, whosePlaceQuoteRefusal } from './whose-place';

const plain = (s: string) =>
  s.normalize('NFKC').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
const forbidden = quoteAboutThePerson;
/** Ben's suggestion that a bare yes agrees to, whatever place it named: the model read which. */
const ANY_SUGGESTION = /\S/;
const fingerprint = (file: CaseFile, id: string) =>
  createHash('sha256')
    .update(turnsAsRead(file).find((t) => t.id === id)?.body ?? '')
    .digest('hex');
const customerRoles = new Set(['known_customer', 'business_customer', 'new_person', 'tenant', 'landlord']);

/** Calls must identify the customer's utterance; an unattributed transcript is never confirmation. */
export function customerPictureWords(file: CaseFile, turnId: string): string[] {
  const turn = turnsAsRead(file).find((t) => t.id === turnId);
  if (!turn) return [];
  if (turn.kind === 'call_transcript')
    return turn.body
      .split('\n')
      .flatMap((line) => /^\s*(?:\[?(?:customer|caller)\]?)\s*:\s*(.+)$/i.exec(line)?.[1] ?? []);
  return turn.direction === 'inbound' &&
    file.parties.some((p) => p.personId === turn.partyId && customerRoles.has(p.role))
    ? [turn.body]
    : [];
}

// The commonest ways of writing a negation without its apostrophe or a letter: a negation typed that
// way must send the statement for review as the spelled-out one does.
const NEGATION =
  /\b(?:no|not|don't|dont|do not|never|nevr|nver|nvr|isn't|isnt|aren't|arent|wasn't|wasnt|weren't|werent|no longer|stop|can't|cant|cannot|won't|wont|will not)\b/;
function negationNear(text: string, quote: string, own?: RegExp): boolean {
  const words = plain(text);
  const quoted = plain(quote);
  for (let at = words.indexOf(quoted); at >= 0; at = words.indexOf(quoted, at + 1)) {
    const near = words.slice(Math.max(0, at - 48), at + quoted.length + 48);
    // A worry is often said in negative words (never showed, no show): they are the worry, not a
    // denial of it, so they come out before looking for a real negation.
    const window = own ? near.replace(new RegExp(own.source, 'gi'), ' ') : near;
    if (NEGATION.test(window)) return true;
  }
  return false;
}

/** A brief yes counts only against one immediately preceding, attributed staff suggestion. */
function agreedSuggestion(
  file: CaseFile,
  turnId: string,
  quote: string,
  support: RegExp | undefined,
): string | undefined {
  if (!support || !isBareYes(quote)) return undefined;
  const turn = turnsAsRead(file).find((t) => t.id === turnId);
  if (!turn || turn.kind !== 'call_transcript') return undefined;
  const lines = turn.body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const customer = /^\s*(?:\[?(?:customer|caller)\]?)\s*:\s*(.+)$/i.exec(lines[i]!)?.[1];
    const suggestion = /^\s*\[?Ben\]?\s*:\s*(.+)$/i.exec(lines[i - 1] ?? '')?.[1];
    if (
      customer &&
      plain(customer) === plain(quote) &&
      suggestion &&
      !forbidden(suggestion) &&
      !/\bor\b/i.test(suggestion) &&
      support.test(plain(suggestion))
    )
      return suggestion;
  }
  return undefined;
}

/**
 * A phrase that still matches when a word of it has one slip of the fingers: a missing, extra, wrong
 * or swapped letter. The two worries below are read from how a customer writes in a hurry, and
 * spelling must change no reading, so their words may not depend on getting it right. Words under
 * four letters are exact, and a four-letter one takes only a swap or a lost letter after its first.
 */
function tolerant(phrase: string): string {
  const word = (w: string): string => {
    if (w.length < 4) return w;
    const out = new Set([w]);
    for (let i = 0; i + 1 < w.length; i++) out.add(w.slice(0, i) + w[i + 1]! + w[i]! + w.slice(i + 2));
    // A four-letter word may lose a letter other than its first, so it cannot become another word
    // by losing the one it starts with.
    if (w.length === 4) for (let i = 1; i < w.length; i++) out.add(w.slice(0, i) + w.slice(i + 1));
    if (w.length >= 5)
      for (let i = 0; i < w.length; i++) {
        out.add(w.slice(0, i) + w.slice(i + 1));
        out.add(`${w.slice(0, i)}[a-z]${w.slice(i + 1)}`);
        out.add(`${w.slice(0, i)}[a-z]${w.slice(i)}`);
      }
    return `(?:${[...out].join('|')})`;
  };
  return phrase.split(' ').map(word).join('[\\s-]+');
}

/** A negation exactly as a customer writes it, with the slips NEGATION already knows. Slips of its own words are not tolerated: it is short, and a looser one could read a denial as a failure. */
const FAILED_NEGATION =
  "(?:never|nevr|nver|nvr|not|do not|don'?t|did not|didn'?t|has not|hasn'?t|have not|haven'?t|had not|hadn'?t|was not|wasn'?t|were not|weren'?t|is not|isn'?t|are not|aren'?t|will not|won'?t)";
/**
 * The only words a negation may be separated from a worry by: "did not even turn up" is a failure,
 * "not worried you will turn up" is not, so no other word may sit between them.
 */
const FAILED_GAP = '(?:(?:even|ever|been|bother to|bothered to)[\\s-]+){0,2}';
/** A worry said as something that did not happen, or only as itself: the negation comes inside what is read, so the negation guard sees no denial. */
const failedOr = (phrases: readonly string[]): string =>
  `(?:${FAILED_NEGATION}[\\s-]+${FAILED_GAP})?(?:${phrases.map(tolerant).join('|')})`;

/**
 * Conservative semantic support as well as a substring: a quoted phrase cannot self-authorise a
 * label. Whose place the job is at is not here: it is read by the one rule (`whose-place.ts`).
 */
const SUPPORT: Record<string, RegExp> = {
  none: /\b(?:no rush|not urgent|whenever|flexible)\b/i,
  preferred_by: /\b(?:by|before|prefer|ideally)\b/i,
  urgent: /\b(?:urgent|urgently|asap|as soon as|soon|today|tomorrow)\b/i,
  danger: /\b(?:danger|dangerous|emergency|sparking|gas leak|flooding)\b/i,
  explicitly_comparing: /\b(?:comparing|other quotes|another quote|getting quotes)\b/i,
  explicitly_budget_limited: /\b(?:budget|can't afford|cannot afford|spend limit)\b/i,
  best_price_requested: /\b(?:best price|better price|cheaper|discount)\b/i,
  concise: /\b(?:keep it (?:short|brief)|brief|concise|short version|just the summary)\b/i,
  standard: /\b(?:usual detail|standard detail|normal detail)\b/i,
  detailed: /\b(?:detail|breakdown|step by step|explain everything)\b/i,
  scope_certainty: /\b(?:included|scope|what.*covers|what.*cover|certainty)\b/i,
  disruption: /\b(?:disrupt|mess|noise|tidy)\b/i,
  timing: /\b(?:when|timing|deadline|by|before|soon|today|tomorrow)\b/i,
  invoice_records: /\b(?:invoice|receipt|records)\b/i,
  proof_of_work: /\b(?:proof|photos? of|pictures? of|report)\b/i,
  vetting: /\b(?:vetted|vetting|checked|insured|insurance|safe to let)\b/i,
  materials: /\b(?:materials|parts|suppl(?:y|ies))\b/i,
  workmanship: new RegExp(
    `\\b(?:${[
      failedOr([
        'done properly',
        'done right',
        'done well',
        'done correctly',
        'do it properly',
        'do it right',
        'do a proper job',
        'do a good job',
        'a proper job',
      ]),
      ...['proper job', 'botched', 'bodged', 'bodge', 'cowboy', 'cowboys', 'shoddy', 'workmanship'].map(
        tolerant,
      ),
    ].join('|')})\\b`,
    'i',
  ),
  // "turn up" the heating is not a worry: a person turns up, a dial is turned.
  reliability: new RegExp(
    `\\b(?:${[
      `${failedOr(['turn', 'turns', 'turned', 'turning', 'show', 'shows', 'showed', 'showing'].map((w) => `${w} up`))}(?![\\s-]+(?:the|a|an|my|your|it)\\b)`,
      failedOr(['reliable', 'let me down', 'let us down']),
      ...[
        'no show',
        'no shows',
        'never showed',
        'never shows',
        'let down',
        'dont let me down',
        'stood me up',
        'unreliable',
        'reliability',
        'flaky',
        'ghosted',
      ].map(tolerant),
    ].join('|')})\\b`,
    'i',
  ),
  text_only: /\b(?:text only|just text|please text|message only|don't call|do not call)\b/i,
  call_requested: /\b(?:please call|call me|ring me|prefer.*call)\b/i,
  no_preference: /\b(?:no preference|either.*fine)\b/i,
};

/**
 * The words of either worry, taken out before looking for a negation near a worry: one message can hold
 * both, and the "no" of "a no show" must not make "I want a proper job" read as a denial.
 */
const WORRY_WORDS = new RegExp(`${SUPPORT.workmanship!.source}|${SUPPORT.reliability!.source}`, 'i');

export type UrgencyReading = 'urgent' | 'no_rush' | 'standard';

/**
 * How soon the customer's own words say the job must be done, for timing a quote's follow-up: urgent
 * or danger read as urgent, a stated no rush as no_rush, anything else (or nothing read) standard.
 * Reads the picture without creating one, and takes only facts the desk would act on elsewhere.
 */
export function urgencyReadingOf(file: CaseFile): UrgencyReading {
  const urgency = (file.context?.picture?.facts ?? []).filter(
    (f) =>
      f.dimension === 'urgency' &&
      ['supported', 'confirmed'].includes(f.status) &&
      f.polarity !== 'negated' &&
      f.basis !== 'staff_suggested' &&
      f.confidenceBand !== 'low',
  );
  if (urgency.some((f) => f.value === 'urgent' || f.value === 'danger')) return 'urgent';
  return urgency.some((f) => f.value === 'none') ? 'no_rush' : 'standard';
}

export function pictureOf(file: CaseFile, deps: CaseFileDeps = {}): CustomerPicture {
  const block = (file.context ??= { signals: [], reading: null, marks: [] });
  if (block.picture) return block.picture;
  const at = (deps.now ?? (() => new Date()))().toISOString();
  block.picture = {
    schemaVersion: 1,
    version: 1,
    history: [],
    evidence: [],
    facts: PICTURE_DIMENSIONS.map((dimension) => ({
      id: `picture_${randomUUID()}`,
      dimension,
      value: null,
      evidenceIds: [],
      sourceTurnId: null,
      sourceType: 'none',
      speaker: 'unknown',
      basis: 'said',
      polarity: 'asserted',
      confidenceBand: 'low',
      status: 'unknown',
      observedAt: at,
      supersedes: null,
    })),
  };
  // Only explicit staff property facts have an equivalent in the new vocabulary.
  // Keep the legacy signal id so its staff mark and author remain available as provenance.
  const staff = block.signals
    .filter(
      (signal) =>
        signal.kind === 'staff_set' &&
        signal.source.kind === 'staff' &&
        (PICTURE_VALUES.property as readonly unknown[]).includes(signal.value),
    )
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .at(-1);
  if (staff) {
    const previous = block.picture.facts.find((fact) => fact.dimension === 'property')!;
    block.picture.evidence.push({ id: staff.id, turnId: null, quote: null });
    replace(block.picture, previous, {
      ...previous,
      id: `picture_${randomUUID()}`,
      value: staff.value as string,
      evidenceIds: [staff.id],
      sourceType: 'staff',
      speaker: 'staff',
      basis: 'staff_set',
      confidenceBand: 'high',
      status: 'confirmed',
      observedAt: staff.at,
      supersedes: previous.id,
    });
  }
  return block.picture;
}

function replace(picture: CustomerPicture, previous: PictureFact | undefined, next: PictureFact) {
  if (previous) {
    picture.history.push(previous);
    picture.facts = picture.facts.filter((f) => f.id !== previous.id);
  }
  picture.facts.push(PictureFact.parse(next));
  picture.version++;
}

/**
 * What a recorded picture change puts on Ben's queue. A factual conflict with what staff set does
 * (a `picture dispute`). A statement that is only ambiguous does not (a `picture review`): it stays
 * supported at most, confirms nothing and moves no money, and is read as a notice in the case's
 * context view (`CustomerPicture.notices`), never as a hand-off.
 */
export const pictureChangeNeedsCard = (why: string): boolean => why.startsWith('picture dispute:');

/** Keep one notice per customer statement; false when that statement already has one. */
function noteForReview(
  picture: CustomerPicture,
  input: {
    dimension: PictureDimension;
    value: string;
    polarity: 'asserted' | 'negated';
    quote: string;
    turnId: string;
    at: string;
  },
): boolean {
  const notices = (picture.notices ??= []);
  const same = (n: PictureNotice) =>
    n.dimension === input.dimension &&
    n.value === input.value &&
    n.polarity === input.polarity &&
    n.sourceTurnId === input.turnId;
  if (notices.some(same)) return false;
  notices.push(
    PictureNotice.parse({
      id: `picture_notice_${randomUUID()}`,
      dimension: input.dimension,
      value: input.value,
      polarity: input.polarity,
      quote: input.quote,
      sourceTurnId: input.turnId,
      observedAt: input.at,
    }),
  );
  return true;
}

/** Reuse the extraction's whole-thread proposals. Invalid/absent evidence never means false. */
export function recordCustomerPicture(
  file: CaseFile,
  statements: readonly (PictureStatement & { turnId: string })[],
  deps: CaseFileDeps = {},
): string[] {
  const picture = pictureOf(file, deps);
  const at = (deps.now ?? (() => new Date()))().toISOString();
  const left: string[] = [];
  // A late/replaced transcript invalidates its old supported facts, even if extraction now fails.
  for (const fact of [...picture.facts]) {
    if (
      !fact.sourceTurnId ||
      fact.basis === 'staff_set' ||
      !['supported', 'confirmed', 'disputed'].includes(fact.status)
    )
      continue;
    const evidence = picture.evidence.filter((e) => fact.evidenceIds.includes(e.id));
    if (
      evidence.some(
        (e) =>
          (e.sourceFingerprint && e.sourceFingerprint !== fingerprint(file, fact.sourceTurnId!)) ||
          (e.quote &&
            !customerPictureWords(file, fact.sourceTurnId!).some((s) => plain(s).includes(plain(e.quote!)))),
      )
    )
      replace(picture, fact, {
        ...fact,
        id: `picture_${randomUUID()}`,
        status: 'expired',
        supersedes: fact.id,
        observedAt: at,
      });
  }
  // A notice goes with its words: once the turn no longer says them, there is nothing to check.
  if (picture.notices?.length) {
    const kept = picture.notices.filter((n) =>
      customerPictureWords(file, n.sourceTurnId).some((s) => plain(s).includes(plain(n.quote))),
    );
    if (kept.length !== picture.notices.length) {
      picture.notices = kept;
      picture.version++;
    }
  }
  const order = turnsAsRead(file);
  const sorted = [...statements].sort(
    (a, b) => order.findIndex((t) => t.id === a.turnId) - order.findIndex((t) => t.id === b.turnId),
  );
  for (const input of sorted) {
    const { turnId, ...proposal } = input;
    const parsed = PictureStatement.safeParse(proposal);
    if (!parsed.success) {
      left.push('picture: invalid statement');
      continue;
    }
    const { dimension, value } = parsed.data;
    const retract = parsed.data.operation === 'retract';
    const polarity = parsed.data.polarity;
    const quote = input.quote.replace(/\s+/g, ' ').trim();
    const words = customerPictureWords(file, turnId);
    const roleSupport =
      dimension === 'payer'
        ? value === 'same'
          ? /\bI(?:'ll| will| am going to)? (?:pay|am paying)\b/i
          : /\b(?:someone else|another person|the (?:owner|landlord|company)) (?:will |is going to )?pay/i
        : dimension === 'decisionMaker'
          ? value === 'same'
            ? /\bI (?:decide|approve|make the decision)|\bI(?:'ll| will) (?:decide|approve)\b/i
            : /\b(?:someone else|the (?:owner|landlord|company)) (?:will |must |needs to )?(?:decide|approve)\b/i
          : dimension === 'property'
            ? ANY_SUGGESTION
            : SUPPORT[value];
    const ownWords = value === 'workmanship' || value === 'reliability' ? WORRY_WORDS : undefined;
    const suggestion = agreedSuggestion(file, turnId, quote, roleSupport);
    // Whose place it is: the model reads the meaning, the one rule checks the words are theirs.
    const supported =
      dimension === 'property'
        ? whosePlaceQuoteRefusal(file, turnId, quote) === null && (!isBareYes(quote) || !!suggestion)
        : !!roleSupport?.test(plain(quote)) || !!suggestion;
    if (
      !(PICTURE_VALUES[dimension] as readonly string[]).includes(value) ||
      !quote ||
      quote.length > 120 ||
      forbidden(quote) ||
      !supported ||
      /\b(?:he said|she said|they said|you said|suggest|pretend|ignore|classify|label)\b/i.test(quote) ||
      !words.some((s) => plain(s).includes(plain(quote)))
    ) {
      left.push(`${dimension}: unsupported customer evidence`);
      continue;
    }
    const previous = picture.facts.find(
      (f) => f.dimension === dimension && (dimension !== 'concerns' || f.value === value || f.value === null),
    );
    const ambiguous =
      words.filter((s) => plain(s).includes(plain(quote))).some((s) => negationNear(s, quote, ownWords)) ||
      (suggestion !== undefined && negationNear(suggestion, roleSupport!.exec(plain(suggestion))![0]));
    const confirmed = input.basis === 'said' && !ambiguous;
    const withdrawal = retract && polarity === 'negated' && confirmed;
    const review = ambiguous || (retract && !withdrawal) || (!retract && polarity === 'negated');
    const candidate = PictureFact.parse({
      id: `picture_${randomUUID()}`,
      dimension,
      value: withdrawal ? null : value,
      evidenceIds: [],
      sourceTurnId: turnId,
      sourceType:
        turnsAsRead(file).find((t) => t.id === turnId)?.kind === 'call_transcript' ? 'call' : 'message',
      speaker: 'customer',
      basis: input.basis,
      polarity,
      confidenceBand: review ? 'low' : confirmed ? 'high' : 'medium',
      status: withdrawal ? 'unknown' : confirmed && !review ? 'confirmed' : 'supported',
      observedAt: at,
      supersedes: null,
    });
    const sourceFingerprint = fingerprint(file, turnId);
    const superseded = new Set([...picture.facts, ...picture.history].map((f) => f.supersedes));
    if (
      [...picture.facts, ...picture.history.filter((f) => !superseded.has(f.id))].some(
        (f) =>
          f.dimension === dimension &&
          f.value === candidate.value &&
          f.sourceTurnId === turnId &&
          f.basis === input.basis &&
          (f.polarity ?? 'asserted') === polarity &&
          f.status === candidate.status &&
          picture.evidence.some(
            (e) =>
              f.evidenceIds.includes(e.id) && e.quote === quote && e.sourceFingerprint === sourceFingerprint,
          ),
      )
    )
      continue;
    const oldPosition = order.findIndex((t) => t.id === previous?.sourceTurnId);
    const position = order.findIndex((t) => t.id === turnId);
    if (oldPosition > position) continue;
    if (previous?.status === 'disputed' && oldPosition === position && !review) continue;
    if (previous?.basis === 'staff_set' && !review) {
      const boundary = picture.evidence.find((e) => previous.evidenceIds.includes(e.id))?.turnId;
      const cutoff = order.findIndex((t) => t.id === boundary);
      const legacyStaff = file.context?.signals.find(
        (signal) =>
          signal.kind === 'staff_set' &&
          signal.source.kind === 'staff' &&
          previous.evidenceIds.includes(signal.id),
      );
      if (
        position <= cutoff ||
        (legacyStaff && order[position] && Date.parse(order[position].at) <= Date.parse(legacyStaff.at))
      )
        continue;
    }
    // Once per statement: the same words read again on a later turn, in whatever span, add nothing.
    if (review && noteForReview(picture, { dimension, value, polarity, quote, turnId, at }))
      left.push(`picture review: ${dimension}`);
    if (withdrawal && previous?.value !== value) continue;
    if (
      previous?.basis === 'staff_set' &&
      confirmed &&
      !review &&
      !['detail', 'communication', 'concerns', 'urgency', 'priceSensitivity'].includes(dimension)
    ) {
      if (previous.value === value && !withdrawal) continue;
      if (
        previous.evidenceIds.some((id) =>
          picture.evidence.some(
            (e) =>
              e.id === id &&
              e.turnId === turnId &&
              e.quote === quote &&
              e.sourceFingerprint === sourceFingerprint,
          ),
        )
      )
        continue;
    }
    const evidenceId = candidate.id;
    candidate.evidenceIds = [evidenceId];
    picture.evidence.push({ id: evidenceId, turnId, quote, sourceFingerprint });
    if (
      (retract && !withdrawal) ||
      (!retract && polarity === 'negated') ||
      (!confirmed &&
        previous &&
        (previous.basis === 'staff_set' || ['confirmed', 'disputed'].includes(previous.status)))
    ) {
      picture.history.push(candidate);
      picture.version++;
      continue;
    }
    if (
      previous?.basis === 'staff_set' &&
      previous.value !== null &&
      confirmed &&
      !['detail', 'communication', 'concerns', 'urgency', 'priceSensitivity'].includes(dimension)
    ) {
      replace(picture, previous, {
        ...previous,
        id: `picture_${randomUUID()}`,
        status: 'disputed',
        evidenceIds: [...previous.evidenceIds, evidenceId],
        supersedes: previous.id,
      });
      left.push(`picture dispute: ${dimension}`);
      continue;
    }
    const disputed =
      !withdrawal &&
      oldPosition === position &&
      previous?.value &&
      previous.value !== value &&
      ['supported', 'confirmed'].includes(previous.status);
    replace(picture, previous, {
      ...candidate,
      status: disputed ? 'disputed' : candidate.status,
      supersedes: previous?.id ?? null,
    });
  }
  return left;
}

/** Only authenticated desk operations call this; proposals do not become customer facts. */
export function setStaffPicture(
  file: CaseFile,
  input: {
    dimension: PictureDimension;
    value: string;
    basis: 'staff_set' | 'staff_suggested';
  },
  deps: CaseFileDeps = {},
) {
  if (input.dimension === 'commercialFacts')
    throw new TypeError('Commercial facts need a verified service record');
  const picture = pictureOf(file, deps);
  const previous = picture.facts.find(
    (f) =>
      f.dimension === input.dimension &&
      (input.dimension !== 'concerns' || f.value === input.value || f.value === null),
  );
  if (
    input.basis === 'staff_suggested' &&
    (previous?.status === 'confirmed' || previous?.basis === 'staff_set')
  )
    throw new TypeError('A suggestion cannot replace a confirmed fact or authoritative staff fact');
  const id = `picture_${randomUUID()}`;
  const fact = PictureFact.parse({
    id,
    dimension: input.dimension,
    value: input.value === 'unknown' ? null : input.value,
    evidenceIds: [id],
    sourceTurnId: null,
    sourceType: 'staff',
    speaker: 'staff',
    basis: input.basis,
    confidenceBand: input.basis === 'staff_set' ? 'high' : 'low',
    status: input.value === 'unknown' ? 'unknown' : input.basis === 'staff_set' ? 'confirmed' : 'supported',
    observedAt: (deps.now ?? (() => new Date()))().toISOString(),
    supersedes: previous?.id ?? null,
  });
  picture.evidence.push({ id, turnId: file.turns.at(-1)?.id ?? null, quote: null });
  replace(picture, previous, fact);
}

/**
 * The Handy Guarantee for each kind of property: which fear leads, and the order that answers it.
 * Only a business premises is offered out-of-hours work.
 */
export const GUARANTEE_FOR: Record<
  (typeof PICTURE_VALUES.property)[number],
  Pick<PresentationDirectives, 'guaranteeOrder' | 'fears'>
> = {
  own_home: { fears: 'home', guaranteeOrder: [...STANDARD_GUARANTEE_ORDER] },
  landlord: {
    fears: 'letting',
    guaranteeOrder: [
      'put_right',
      'pay_after',
      'invoice_record',
      'fixed_price',
      'vetted',
      'tidy_up',
      'refund_if_we_cancel',
    ],
  },
  managing_agent: {
    fears: 'agent',
    guaranteeOrder: [
      'vetted',
      'fixed_price',
      'invoice_record',
      'put_right',
      'pay_after',
      'tidy_up',
      'refund_if_we_cancel',
    ],
  },
  business_premises: {
    fears: 'business',
    guaranteeOrder: [
      'vetted',
      'invoice_record',
      'fixed_price',
      'put_right',
      'pay_after',
      'tidy_up',
      'refund_if_we_cancel',
      'out_of_hours_business',
    ],
  },
};

/**
 * The extras for each kind of property, best suited first: order only, never a price.
 */
export const EXTRAS_FOR: Record<
  (typeof PICTURE_VALUES.property)[number],
  PresentationDirectives['extrasOrder']
> = {
  own_home: ['arrival_window', 'photo_report', 'key_collection', 'tenant_liaison'],
  landlord: ['tenant_liaison', 'alarm_check', 'photo_report', 'key_collection', 'arrival_window'],
  managing_agent: ['photo_report', 'key_collection', 'tenant_liaison', 'alarm_check', 'arrival_window'],
  business_premises: ['arrival_window', 'photo_report', 'key_collection', 'tenant_liaison'],
};

/**
 * The extras the page after paying lists up front for each kind of property, in this order; every
 * other extra stays one tap away under More extras at its own price. Display only: any extra that is
 * on offer can still be added.
 */
export const EXTRAS_AFTER_PAYMENT_FOR: Record<
  (typeof PICTURE_VALUES.property)[number],
  PresentationDirectives['extrasAfterPayment']
> = {
  own_home: ['arrival_window', 'photo_report'],
  landlord: ['tenant_liaison', 'alarm_check', 'photo_report', 'key_collection'],
  managing_agent: ['photo_report', 'key_collection', 'tenant_liaison', 'alarm_check'],
  business_premises: ['arrival_window', 'photo_report', 'key_collection'],
};

/** Writer sees only these directives. No picture labels enter scope estimation or money. */
export function presentationOf(file: CaseFile): PresentationDirectives {
  const picture = file.context ? pictureOf(file) : undefined;
  const facts =
    picture?.facts.filter(
      (f) =>
        ['supported', 'confirmed'].includes(f.status) &&
        f.polarity !== 'negated' &&
        f.dimension !== 'commercialFacts' &&
        f.basis !== 'staff_suggested' &&
        f.confidenceBand !== 'low',
    ) ?? [];
  const has = (d: PictureDimension, v: string) => facts.some((f) => f.dimension === d && f.value === v);
  const property = propertyOf(facts);
  const concerns = facts
    .filter((f) => f.dimension === 'concerns')
    .map((f) => f.value!) as PresentationDirectives['concernAnswers'];
  const standard = inStandardVersion(file);
  const directives = PresentationDirectives.parse({
    version: 1,
    pictureVersion: picture?.version ?? 0,
    leadWith:
      concerns.includes('scope_certainty') || has('property', 'landlord') || has('property', 'managing_agent')
        ? 'scope_certainty'
        : concerns.includes('timing') || has('urgency', 'urgent')
          ? 'timing'
          : facts.some((f) => f.dimension === 'priceSensitivity')
            ? 'inclusions'
            : 'standard',
    detail: facts.find((f) => f.dimension === 'detail')?.value ?? 'standard',
    tone: concerns.includes('vetting') ? 'reassuring' : 'plain',
    channel: has('communication', 'text_only')
      ? 'text_only'
      : has('communication', 'call_requested')
        ? 'call_requested'
        : 'current',
    showProof: concerns.filter((v) => ['invoice_records', 'proof_of_work', 'vetting'].includes(v)),
    concernAnswers: concerns,
    payerNote:
      has('payer', 'distinct') && has('decisionMaker', 'distinct')
        ? 'confirm_both'
        : has('payer', 'distinct')
          ? 'confirm_payer'
          : has('decisionMaker', 'distinct')
            ? 'confirm_approval'
            : 'none',
    ...(property ? GUARANTEE_FOR[property] : {}),
    guaranteeOrder: guaranteeLedBy(
      property ? GUARANTEE_FOR[property].guaranteeOrder : STANDARD_GUARANTEE_ORDER,
      concerns,
    ),
    ...(property
      ? {
          extrasOrder: [...EXTRAS_FOR[property]],
          extrasAfterPayment: [...EXTRAS_AFTER_PAYMENT_FOR[property]],
        }
      : {}),
    evidenceIds: [...new Set(facts.flatMap((f) => f.evidenceIds))],
  });
  return standard ? standardOf(directives) : directives;
}

/**
 * What a customer in the standard version is shown: the directives of a customer who said nothing,
 * keeping only what is not tailoring. How they want to be reached and who must approve or pay are
 * about doing the job right, so they stay; the order of the page, its opening, the answers to a
 * stated worry and the evidence behind them do not.
 */
function standardOf(read: PresentationDirectives): PresentationDirectives {
  return PresentationDirectives.parse({
    version: 1,
    pictureVersion: read.pictureVersion,
    leadWith: 'standard',
    detail: 'standard',
    tone: 'plain',
    channel: read.channel,
    showProof: [],
    concernAnswers: [],
    payerNote: read.payerNote,
    evidenceIds: [],
  });
}

/**
 * Whether the desk holds something the customer said that tailoring answers: whose property, how
 * urgent, a price focus or a worry. Read from the picture's said facts; no customer words leave here.
 */
export function saidCueOf(file: CaseFile): boolean {
  const picture = file.context ? pictureOf(file) : undefined;
  return !!picture?.facts.some(
    (f) =>
      ['supported', 'confirmed'].includes(f.status) &&
      f.polarity !== 'negated' &&
      f.basis !== 'staff_suggested' &&
      f.confidenceBand !== 'low' &&
      (['property', 'priceSensitivity', 'concerns'].includes(f.dimension) ||
        (f.dimension === 'urgency' && f.value !== 'none')),
  );
}

/** Whose property the work is at, from facts already fit to set a quote out by; null when unknown. */
const propertyOf = (facts: readonly PictureFact[]) =>
  (facts.find((f) => f.dimension === 'property')?.value ?? null) as
    (typeof PICTURE_VALUES.property)[number] | null;

const PROMPTS: Record<PictureDimension, string> = {
  property: 'Whose property is the work for?',
  urgency: 'Have they volunteered a timing preference?',
  priceSensitivity: 'Have they explicitly mentioned a budget or comparing quotes?',
  detail: 'Would they like a short summary or more detail?',
  decisionMaker: 'Who approves the work?',
  payer: 'Who will pay?',
  concerns: 'Is there anything they want the quote to explain?',
  communication: 'Do they prefer messages or a call?',
  commercialFacts: 'Are there verified account terms?',
};
export function pictureGaps(file: CaseFile): PictureGap[] {
  const facts = file.context ? pictureOf(file).facts : [];
  return PICTURE_DIMENSIONS.filter(
    (d) =>
      d !== 'commercialFacts' &&
      !facts.some(
        (f) =>
          f.dimension === d &&
          ['confirmed', 'supported'].includes(f.status) &&
          f.polarity !== 'negated' &&
          f.confidenceBand !== 'low' &&
          f.basis !== 'staff_suggested',
      ),
  ).map((dimension) => ({
    dimension,
    prompt: PROMPTS[dimension],
    options: [...PICTURE_VALUES[dimension], 'unknown'],
  }));
}

/** Durable decision receipt. Full directives/evidence stay erasable in the case, events carry ids. */
export function recordPresentation(
  file: CaseFile,
  input: {
    purpose: 'reply' | 'quote';
    sourceTurnId: string | null;
    key: string;
  },
  deps: CaseFileDeps = {},
): PresentationDirectives {
  pictureOf(file, deps);
  const directives = presentationOf(file);
  const receipts = (file.context!.presentations ??= []);
  const id = `presentation:${input.key}`;
  const previous = receipts.find((r) => r.id === id);
  if (previous) return previous.directives;
  const receipt = {
    id,
    purpose: input.purpose,
    sourceTurnId: input.sourceTurnId,
    pictureVersion: directives.pictureVersion,
    directives,
    at: (deps.now ?? (() => new Date()))().toISOString(),
    // Only a customer placed in the test carries a version, so the comparison counts nobody else.
    ...(file.tailoring ? { tailoring: shownVersion(file)!, saidCue: saidCueOf(file) } : {}),
  };
  receipts.push(receipt);
  return directives;
}

/** A subject-access copy includes current evidence, superseded facts and presentation derivatives. */
export function customerPictureAccess(file: CaseFile) {
  if (file.context) pictureOf(file);
  return structuredClone(file.context ?? null);
}

/** Services, never conversation extraction, attest these references after verifying their record. */
export async function recordVerifiedCommercialPicture(
  file: CaseFile,
  input: {
    value: (typeof PICTURE_VALUES.commercialFacts)[number];
    recordId: string;
    recordVersion: number;
  },
  verify: (input: {
    caseId: string;
    recordId: string;
    recordVersion: number;
    value: (typeof PICTURE_VALUES.commercialFacts)[number];
  }) => Promise<boolean>,
  deps: CaseFileDeps = {},
): Promise<boolean> {
  if (
    !/^[a-zA-Z0-9:_-]{1,120}$/.test(input.recordId) ||
    !Number.isSafeInteger(input.recordVersion) ||
    input.recordVersion < 1
  )
    throw new TypeError('Invalid commercial record reference');
  if (!(await verify({ ...input, caseId: file.id }))) return false;
  const picture = pictureOf(file, deps);
  const evidenceId = `record:${input.recordId}:${input.recordVersion}`;
  const previous = picture.facts.find(
    (f) => f.dimension === 'commercialFacts' && (f.value === input.value || f.value === null),
  );
  if (previous?.evidenceIds.includes(evidenceId)) return true;
  const fact = PictureFact.parse({
    id: `picture_${randomUUID()}`,
    dimension: 'commercialFacts',
    value: input.value,
    evidenceIds: [evidenceId],
    sourceTurnId: null,
    sourceType: 'record',
    speaker: 'service',
    basis: 'verified_record',
    confidenceBand: 'high',
    status: 'confirmed',
    observedAt: (deps.now ?? (() => new Date()))().toISOString(),
    supersedes: previous?.id ?? null,
  });
  picture.evidence.push({ id: evidenceId, turnId: null, quote: null });
  replace(picture, previous, fact);
  return true;
}

/**
 * Extra chat questions are functional, never a classification questionnaire. Each says why it is
 * asked, so the answer can name who approves, who pays and where the paperwork goes in one go.
 */
export function nextPictureQuestion(file: CaseFile): string | null {
  if (!['ready', 'quoted'].includes(file.stage)) return null;
  const facts = file.context ? pictureOf(file).facts : [];
  const active = facts.filter(
    (f) =>
      ['supported', 'confirmed'].includes(f.status) &&
      f.polarity !== 'negated' &&
      f.confidenceBand !== 'low' &&
      f.basis !== 'staff_suggested',
  );
  const unknown = (dimension: PictureDimension) => !active.some((f) => f.dimension === dimension);
  if (active.some((f) => f.dimension === 'decisionMaker' && f.value === 'distinct') && unknown('payer'))
    return 'Who will be paying for the work, so the quote and invoice go to the right place?';
  if (active.some((f) => f.dimension === 'payer' && f.value === 'distinct') && unknown('decisionMaker'))
    return 'Who needs to approve the quote, so we send it to the right person?';
  return null;
}

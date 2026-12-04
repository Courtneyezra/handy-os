/**
 * How Ben's Today screen sorts what the API serves: the queue into one stack per customer, in the
 * order he works, and the notes that need nothing from him apart from those. It decides nothing.
 */
import { isNoteItem, type DeskHomeView, type ExceptionItem } from '@handy-os/contracts';
import { wordsOf } from '../lib/format';
import { completionCheckLabel, isCompletionCheck } from './CompletionCheck';
import { CALL_CARDS, exceptionLabel } from './DeskExceptions';

/** The order Ben works in. */
export type Group = 'reply' | 'call' | 'quotes' | 'nobody' | 'other';

export const GROUP_ORDER: readonly Group[] = ['reply', 'call', 'quotes', 'nobody', 'other'];

const CALL_REASONS = new Set([...Object.keys(CALL_CARDS), 'call_back_now', 'call_task', 'callback_booked']);

const isUnsentQuote = (item: ExceptionItem) => item.kind === 'held' && item.reason === 'quote_not_sent';

function groupOf(item: ExceptionItem): Group {
  if (isUnsentQuote(item)) return 'quotes';
  if (item.kind === 'unassigned') return 'nobody';
  if (item.kind === 'call_to_reconcile') return 'call';
  if (item.kind === 'held') {
    if (item.callTask || CALL_REASONS.has(item.reason)) return 'call';
    if (item.reason === 'accepted_offer_review') return 'nobody';
    if (item.turnId || item.recovery || item.quoteWait) return 'reply';
  }
  if (item.kind === 'message_unsent' || item.kind === 'escalation' || item.kind === 'complaint')
    return 'reply';
  return 'other';
}

const NOTE_NAMES: Partial<Record<string, string>> = {
  complaint_with_handyman: 'With the handyman',
  regulated_work: 'Work we don’t do',
  lead_flag: 'Question for you',
  late_start: 'Late start',
};

/** A short tag for a card: what kind of thing it is. */
export function tagOf(item: ExceptionItem): string {
  if (item.kind === 'held' && isNoteItem(item)) return NOTE_NAMES[item.reason] ?? wordsOf(item.reason);
  const group = groupOf(item);
  if (group === 'call') return 'Call';
  if (group === 'reply' && item.kind === 'held') return 'Customer waiting';
  if (isCompletionCheck(item)) return completionCheckLabel(item);
  if (item.kind === 'held') return wordsOf(item.reason);
  return exceptionLabel(item);
}

/**
 * Who a card is about: cards about one customer fold into one stack, across their jobs and
 * conversations. A card that names no customer folds by its job, then its conversation, then stands
 * alone.
 */
const subjectOf = (item: ExceptionItem): string =>
  item.customerPartyId
    ? `customer:${item.customerPartyId}`
    : (item.job?.jobId ?? item.conversationId ?? `card:${item.id}`);

/** Whether a stack's cards are about more than one job or conversation of its customer. */
export const spansSeveral = (items: readonly ExceptionItem[]): boolean =>
  new Set(items.map((item) => item.job?.jobId ?? item.conversationId ?? item.id)).size > 1;

export interface Stack {
  key: string;
  /** The newest card first: it is the one to act on. */
  items: ExceptionItem[];
}

/**
 * The queue as stacks, one per customer, in the order Ben works in and the API's order within that.
 * The API ranks the most urgent card first, so a stack sits in the lane of its most urgent card.
 */
export function stacksOf(items: readonly ExceptionItem[]): Record<Group, Stack[]> {
  const out: Record<Group, Stack[]> = { reply: [], call: [], quotes: [], nobody: [], other: [] };
  const seen = new Map<string, Stack>();
  const unsent = new Set(items.filter(isUnsentQuote).map(subjectOf));
  for (const item of items) {
    const key = subjectOf(item);
    const held = seen.get(key);
    if (held) {
      held.items.push(item);
      continue;
    }
    const stack = { key, items: [item] };
    seen.set(key, stack);
    // A job waiting for a handyman because its quote never went is decided on the quote.
    const group = groupOf(item);
    out[group === 'nobody' && unsent.has(key) ? 'quotes' : group].push(stack);
  }
  for (const group of GROUP_ORDER)
    for (const stack of out[group]) stack.items.sort((a, b) => Date.parse(b.since) - Date.parse(a.since));
  return out;
}

export type LanedStack = Stack & { group: Group };

/** Every stack in the one order Ben works through them. */
export function orderedStacks(items: readonly ExceptionItem[]): LanedStack[] {
  const stacks = stacksOf(items);
  return GROUP_ORDER.flatMap((group) => stacks[group].map((stack) => ({ ...stack, group })));
}

/**
 * When each thing on a stack arrived: each of its cards, and the last time its customer was heard
 * from, since a message can land on a card already there without raising another.
 */
export function arrivalsOf(items: readonly ExceptionItem[]): Record<string, number> {
  const heard = items.flatMap((item) => (item.customerHeardAt ? [Date.parse(item.customerHeardAt)] : []));
  return {
    ...Object.fromEntries(items.map((item) => [item.id, Date.parse(item.since)])),
    ...(heard.length ? { heard: Math.max(...heard) } : {}),
  };
}

/**
 * The queue as Ben's pile and his notes. A customer with anything to decide has one card, their notes
 * under it; a customer with notes alone is on no card (`isNoteItem`).
 */
export function pileAndNotes(items: readonly ExceptionItem[]): { cards: LanedStack[]; notes: LanedStack[] } {
  const cards = orderedStacks(items.filter((item) => !isNoteItem(item)));
  const byKey = new Map(cards.map((stack) => [stack.key, stack]));
  const alone: ExceptionItem[] = [];
  for (const item of items.filter(isNoteItem)) {
    const card = byKey.get(subjectOf(item));
    if (card) card.items.push(item);
    else alone.push(item);
  }
  return { cards, notes: orderedStacks(alone) };
}

/** What a stack's row and card are headed: the job, or the customer when the cards are about several. */
export function stackTitle(items: readonly ExceptionItem[]): string {
  const [first] = items;
  if (!first) return '';
  return spansSeveral(items) ? first.customerName : (first.job?.title ?? first.customerName);
}

/** What a card asks of Ben: to be told, to look at something that broke, or to decide. */
export type CardChip = 'Note' | 'Attention' | 'Decision';

const BROKEN: ReadonlySet<ExceptionItem['kind']> = new Set([
  'message_unsent',
  'payment_failed',
  'payout_failed',
  'anomaly',
]);

export function chipOf(item: ExceptionItem): CardChip {
  if (isNoteItem(item)) return 'Note';
  return BROKEN.has(item.kind) ? 'Attention' : 'Decision';
}

const isAbout = (item: ExceptionItem, what: 'complaint' | 'refund') =>
  item.kind === what || (item.kind === 'escalation' && item.reason === what);

const LANE_WORDS: Record<Exclude<Group, 'other'>, string> = {
  reply: 'reply',
  call: 'call',
  quotes: 'quote',
  nobody: 'nobody',
};

/** The one dim word a row carries for what kind of thing it is. */
export function rowWord(stack: LanedStack): string {
  const first = stack.items[0]!;
  if (isAbout(first, 'complaint')) return 'complaint';
  if (isAbout(first, 'refund')) return 'refund';
  if (first.kind === 'message_unsent') return 'unsent';
  if (first.kind === 'paid_without_date') return 'paid, no date';
  return stack.group === 'other' ? tagOf(first).toLowerCase() : LANE_WORDS[stack.group];
}

/** Whether a stack's newest card is a complaint or something that broke. */
export const isGrave = (item: ExceptionItem): boolean =>
  isAbout(item, 'complaint') || chipOf(item) === 'Attention';

/** A handyman with no day left to offer this week: a day gone by can no longer be offered. */
export const noDaysLeft = (handyman: DeskHomeView['team'][number], today: string): boolean =>
  handyman.week.filter((day) => day.day >= today).every((day) => day.off);

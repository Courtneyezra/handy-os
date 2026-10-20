/**
 * R2, the money belt: price words in the turn, after a quote exists. Before any quote, price words
 * about the jobs they have listed hold nothing (answer 164, narrowing answer 21): the price comes
 * with the quote, no figure and no timeframe meanwhile, and no flag; with no job listed, or for a rate,
 * a haggle or an invoice matter, it is Ben's before then (lexicon.ts `moneyIsTermsOrHaggle`). The
 * model's own money reading is stood down the same way.
 */
import {
  asksAboutInvoice,
  bareQuoteRequest,
  factFor,
  invoiceMoneyQuestion,
  moneyIsTermsOrHaggle,
  turnAsRead,
  type CaseFile,
  type Turn,
} from '@handy-os/desk';
import { netLine, quoted, type RouterOutput } from '../types';
import type { CommunicationVerdict } from '../schema';
import type { NetContext } from './context';

/** The stages the conversation reaches only once a quote has gone to the customer. */
const AFTER_A_QUOTE: ReadonlySet<CaseFile['stage']> = new Set<CaseFile['stage']>([
  'quoted',
  'accepted',
  'booked',
  'done',
]);

/**
 * A quote exists on the conversation, as R2 reads it ("Price words in the turn, after a quote
 * exists"): one the customer has been sent, live for figures or since expired, a stage the file
 * reaches only once one went out, or a booked job on the conversation, since a booking was made
 * from a quote. A booking carried in from the Person is another job's, so it is not one (answer
 * 164). A draft with Ben is not one either: the price comes with the quote.
 */
export function quoteExistsOn(
  file: CaseFile,
  liveFigureRefs: ReadonlySet<string>,
  expiredRefs: ReadonlySet<string>,
): boolean {
  const ref = file.job.quoteRef;
  if (ref && (liveFigureRefs.has(ref) || expiredRefs.has(ref))) return true;
  return !!file.job.bookingRef || AFTER_A_QUOTE.has(file.stage);
}

/**
 * The customer has listed jobs, as answer 164 reads it ("a customer has listed jobs and is asking how
 * much"): the job Scoping recorded on the file, or an earlier turn of theirs the router read as a
 * quote request, which is the customer describing work, asking for a quote or answering our questions
 * about the job (the intent's own catalogue line). The listing is the customer's act, so it is read
 * off the conversation's own record, never off one specialist's reading alone: where Scoping's reading
 * of the listing came back unusable and recorded no job, an answered turn with no page (answer 215),
 * the price question that followed was held for Ben and the turn went silent, on every trial of the
 * live quality case R2.6 (29 Sep 2026). An earlier quote request counts only where that turn's own
 * words (a burst's messages together, as amended) described work: one that was nothing but a request
 * for a quote (lexicon.ts `bareQuoteRequest`) listed no job, so the price question after it stays Ben's
 * (answer 21). A job named in the same turn as the price words is this turn's reading, not the
 * record's, and still counts for nothing here; a listing the router failed to read as well leaves the
 * price words Ben's, as they were.
 */
export function jobsListedOn(file: CaseFile, turn: Turn): boolean {
  if (file.job.type || factFor(file, 'job_type')) return true;
  return (file.routes ?? []).some((r) => {
    if (r.turnId === turn.id || (r.intent !== 'quote_request' && !(r.asks ?? []).includes('quote_request')))
      return false;
    const ids = r.messages ?? [r.turnId];
    const words = file.turns
      .filter((t) => ids.includes(t.id))
      .map((t) => turnAsRead(file, t).body)
      .join('\n');
    return !bareQuoteRequest(words);
  });
}

/**
 * The Quoting lane's part in a route: money on a live quote is Quoting's to answer from the quote's
 * own lines, and a portal action is Quoting's turn. It may move the lanes, clear the money exception
 * and change the turn kind on what it is handed, and says whether it took the money. The lane hands
 * its hook in; with none, no quote can be live, so money stays Ben's.
 */
export type QuotingRouteHook = (
  file: CaseFile,
  turn: Turn,
  out: RouterOutput,
  liveFigureRefs: ReadonlySet<string>,
  expiredRefs: ReadonlySet<string>,
) => { moneyToQuoting: boolean };

/** The hook while no Quoting lane is attached: nothing is live, so nothing is taken. */
export const noQuotingRoute: QuotingRouteHook = () => ({ moneyToQuoting: false });

export interface RouteHooks {
  communication?: CommunicationVerdict;
  quoting?: QuotingRouteHook;
}

export interface MoneyReading {
  /** Price words stood down because no quote exists yet (answer 164). */
  moneyBeforeQuote: boolean;
  /** Price words that raise money: the belt's or the model's, and not stood down. */
  moneyRaised: boolean;
  moneyToQuoting: boolean;
  moneyToService: boolean;
  /** What the hooks were handed and moved: the lanes they put first. */
  handed: RouterOutput;
}

/** R2 and Goal 4's hooks on one turn. `out.turnKind` takes what the Quoting hook made of it. */
export function moneyNet(
  ctx: NetContext,
  out: RouterOutput,
  liveFigureRefs: ReadonlySet<string>,
  expiredRefs: ReadonlySet<string>,
  hooks: RouteHooks,
): MoneyReading {
  const { file, turn, belts, portal } = ctx;
  const moneyWords = belts.money ?? (out.exception === 'money' ? turn.body.trim().slice(0, 80) : null);
  const quoteExists = quoteExistsOn(file, liveFigureRefs, expiredRefs);
  const jobListed = jobsListedOn(file, turn);
  const moneyBeforeQuote =
    !!moneyWords &&
    !portal &&
    !quoteExists &&
    jobListed &&
    !moneyIsTermsOrHaggle(turn.body) &&
    !asksAboutInvoice(turn.body);
  if (moneyBeforeQuote)
    ctx.nets.push(
      netLine(
        'R2',
        `price words before any quote (${quoted(moneyWords)}): no hold, no figure and no timeframe; the price comes with the quote (answer 164)`,
      ),
    );
  // Goal 4: a quote that is live for figures answers its own (checklist 5.3 replaces 2.7), and an
  // acceptance is Quoting's turn. Its hook reads one money exception, so it is handed money whichever
  // raised it, the belt or the model, beside anything else the model read.
  const moneyRaised = !!moneyWords && !moneyBeforeQuote;
  const handed: RouterOutput = {
    ...out,
    subjects: [...out.subjects],
    exception: moneyRaised ? 'money' : moneyBeforeQuote ? null : out.exception,
  };
  const quoting = (hooks.quoting ?? noQuotingRoute)(file, turn, handed, liveFigureRefs, expiredRefs);
  out.turnKind = handed.turnKind;
  // The same hook for Service: money on a known customer's invoice is read from the invoice row, never guessed.
  const known = !!turn.customerId;
  const moneyToService =
    moneyRaised && !quoting.moneyToQuoting && !portal && known && invoiceMoneyQuestion(turn.body);
  if (moneyToService && !handed.subjects.includes('service')) handed.subjects.unshift('service');
  if (moneyRaised && !portal && !ctx.sendNothing) {
    const went = quoting.moneyToQuoting
      ? 'to Quoting, which answers it from a live line or holds it'
      : moneyToService
        ? 'to Service, which answers it from the invoice row or holds it'
        : 'held for Ben: beyond any live line or invoice';
    ctx.nets.push(
      netLine(
        'R2',
        `price words ${quoteExists ? 'after a quote' : 'before any quote'} (${quoted(moneyWords)}): ${went}`,
      ),
    );
  }
  return { moneyBeforeQuote, moneyRaised, moneyToQuoting: quoting.moneyToQuoting, moneyToService, handed };
}

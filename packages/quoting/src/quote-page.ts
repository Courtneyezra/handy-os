/**
 * The customer's quote page as a thing with variations (docs/handover/quote-express): which
 * variant of each A/B test a quote link is shown, and the first-party record of what customers do
 * on the page, which the tests are read from.
 *
 * Nothing here reads or writes a price. A variation is how the page is set out; the interactions
 * are events on the one event record (`quote_page.interaction`), their subject the quote version
 * the page showed, with ids and closed words only. No vendor and no other store is involved.
 */
import {
  QUOTE_PAGE_EXPERIMENTS,
  quotePageInteractionKey,
  type Actor,
  type QuotePageExperiment,
  type QuotePageInteractionDetail,
  type QuotePageInteractionName,
  type QuotePageVariation,
  type QuoteWay,
} from '@handy-os/contracts';
import { appendEvent, DuplicateEventError, type BusinessScope } from '@handy-os/db';
import { assignVariant } from '@handy-os/domain';
import { loadQuotePageConfig, type QuotePageConfig } from './quote-agent-settings';

/**
 * The variation one quote link is shown: for each test that is running, the variant a stable hash
 * of the link picks; for every other, its baseline. The same link always answers the same.
 */
export function quotePageVariation(config: QuotePageConfig, linkToken: string): QuotePageVariation {
  const pick = <K extends QuotePageExperiment>(test: K) =>
    assignVariant(linkToken, test, QUOTE_PAGE_EXPERIMENTS[test], config.experiments[test]);
  return {
    page: pick('page'),
    defaultDay: pick('defaultDay'),
    barTheme: pick('barTheme'),
    giftCard: pick('giftCard'),
  };
}

/** The variation a link is shown under the business's settings as they stand. */
export async function quotePageVariationFor(scope: BusinessScope, linkToken: string) {
  const config = await loadQuotePageConfig(scope);
  return { config, variation: quotePageVariation(config, linkToken) };
}

/**
 * Keep one page interaction. Each kind is kept once for a quote version (its first time), and
 * `way_chosen` once for each checkout, so the record cannot grow past the closed vocabulary and the
 * checkouts opened however often the page reports. Answers whether
 * this call was the one that recorded it.
 *
 * The event names its quote version and no job: the desk's timeline of a job is what happened to
 * the job, and a customer's taps are not that. A reading joins version to job through the quote.
 */
export async function recordQuotePageInteraction(
  scope: BusinessScope,
  input: {
    versionId: string;
    name: QuotePageInteractionName;
    detail: QuotePageInteractionDetail;
    variation: QuotePageVariation;
    by: Actor;
  },
  now: Date = new Date(),
): Promise<{ recorded: boolean }> {
  try {
    await appendEvent(scope, {
      type: 'quote_page.interaction',
      actor: input.by,
      subjectId: input.versionId,
      payload: { name: input.name, variation: input.variation, ...input.detail },
      idempotencyKey: `quote_page.interaction:${input.versionId}:${quotePageInteractionKey(input.name, input.detail)}`,
      occurredAt: now,
    });
    return { recorded: true };
  } catch (error) {
    if (error instanceof DuplicateEventError) return { recorded: false };
    throw error;
  }
}

/**
 * The way a checkout is opened with, as the page names it: Priority, Let us pick (the date tier
 * `relax`, or Handy's price booked with no day), otherwise Pick a day. Read from the choice the
 * checkout was resolved to, never from what it charged: the fast-track fee is a premium on every
 * tier of a fast-track job on Handy's price, so it does not say which way was picked.
 */
export function wayOfChoice(choice: { tier: string | null; flexible?: unknown }): QuoteWay {
  if (choice.tier === 'priority') return 'priority';
  return choice.flexible || choice.tier === 'relax' ? 'let_us_pick' : 'pick_a_day';
}

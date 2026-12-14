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
  QUOTE_PAGE_EXPERIMENT_NAMES,
  QuotePageVariation as QuotePageVariationSchema,
  isSplitOf,
  type MeasuringAgentConfig,
  type MeasuringAgentGroup,
  quotePageInteractionKey,
  type Actor,
  type QuotePageExperiment,
  type QuotePageInteractionDetail,
  type QuotePageInteractionName,
  type QuotePageVariation,
  type QuoteWay,
} from '@handy-os/contracts';
import { appendEvent, DuplicateEventError, schema, type BusinessScope } from '@handy-os/db';
import { assignVariant, assignWeightedVariant } from '@handy-os/domain';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import {
  loadMeasuringAgentConfig,
  loadQuotePageConfig,
  quotePageVariants,
  type QuotePageConfig,
} from './quote-agent-settings';
import { agentGroupOf } from './quote-outcomes';

const { caseFiles, events, quoteLinks, quoteVersions, quotes } = schema;

/**
 * The variation one quote link is shown: for each test that is running, the variant a stable hash
 * of the link picks; for every other, its baseline. The same link always answers the same.
 *
 * Where the measuring agent has set a split for the link's group, the hash picks within that split
 * instead of evenly. The agent changes only how many links each approved variant is shown to.
 */
export function quotePageVariation(
  config: QuotePageConfig,
  linkToken: string,
  agent?: { weights: MeasuringAgentConfig['weights']; group: MeasuringAgentGroup },
): QuotePageVariation {
  const pick = <K extends QuotePageExperiment>(test: K) => {
    // A test that is off shows every link its baseline, which for the page test is the business's
    // standard page. A running test splits links in the test's own order, so changing the standard
    // page moves no link from the page it has been opening.
    if (!config.experiments[test]) return quotePageVariants(config, test)[0];
    const variants = QUOTE_PAGE_EXPERIMENTS[test];
    const split = agent?.weights[test]?.[agent.group];
    return split && isSplitOf(test, split)
      ? assignWeightedVariant(linkToken, test, variants, split)
      : assignVariant(linkToken, test, variants, true);
  };
  return {
    page: pick('page'),
    defaultDay: pick('defaultDay'),
    barTheme: pick('barTheme'),
    giftCard: pick('giftCard'),
  };
}

/**
 * What a link already has on record: the variation it was first opened under, which it keeps however
 * the agent moves a split afterwards, and the group the desk reads its customer to be in.
 */
async function linkRecord(scope: BusinessScope, token: string) {
  const [link] = await scope.tx
    .select({ quoteId: quoteLinks.quoteId, jobId: quotes.jobId })
    .from(quoteLinks)
    .innerJoin(quotes, and(eq(quotes.businessId, quoteLinks.businessId), eq(quotes.id, quoteLinks.quoteId)))
    .where(and(eq(quoteLinks.businessId, scope.businessId), eq(quoteLinks.token, token)));
  if (!link) return { frozen: null, group: 'unknown' as MeasuringAgentGroup };
  const [opened] = await scope.tx
    .select({ variation: sql<unknown>`${events.payload} -> 'variation'` })
    .from(events)
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.businessId, events.businessId), eq(quoteVersions.id, events.subjectId)),
    )
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectTable, 'quote_versions'),
        eq(events.type, 'quote_page.interaction'),
        sql`${events.payload} ->> 'name' = 'quote_opened'`,
        eq(quoteVersions.quoteId, link.quoteId),
      ),
    )
    .orderBy(asc(events.occurredAt))
    .limit(1);
  const [file] = await scope.tx
    .select({ record: caseFiles.record })
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.jobId, link.jobId)))
    .orderBy(desc(caseFiles.openedAt))
    .limit(1);
  const frozen = QuotePageVariationSchema.safeParse(opened?.variation);
  return { frozen: frozen.success ? frozen.data : null, group: agentGroupOf(file?.record) };
}

/** The variation a link is shown under the business's settings as they stand. */
export async function quotePageVariationFor(scope: BusinessScope, linkToken: string) {
  const config = await loadQuotePageConfig(scope);
  const agent = await loadMeasuringAgentConfig(scope);
  const shifted = QUOTE_PAGE_EXPERIMENT_NAMES.some((test) => config.experiments[test] && agent.weights[test]);
  // With no split set, nothing moved and no record is read: the page answers as it always has.
  if (!shifted) return { config, variation: quotePageVariation(config, linkToken) };
  const { frozen, group } = await linkRecord(scope, linkToken);
  const answered = quotePageVariation(config, linkToken, { weights: agent.weights, group });
  // A link keeps what it was first shown for a test that is running with a split. Any other test
  // answers as it always has: a test switched off shows every link its baseline.
  const kept = <K extends QuotePageExperiment>(test: K) =>
    frozen && config.experiments[test] && agent.weights[test] ? frozen[test] : answered[test];
  return {
    config,
    variation: {
      page: kept('page'),
      defaultDay: kept('defaultDay'),
      barTheme: kept('barTheme'),
      giftCard: kept('giftCard'),
    } as QuotePageVariation,
  };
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

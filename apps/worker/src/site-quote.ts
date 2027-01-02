/**
 * Handy's drafting of a quote a handyman made on site (`site_quote.price`): the job's first quote is
 * drafted by the desk's own drafter (`draftScopedQuote`, which reads `quoting.drafter`, so the quote
 * skill's switch covers it) from his words and stored by the price writer as a draft held for Ben. Gas
 * work, asbestos and tree work stop here, and so does a draft with a question left to clarify or one under
 * the price floor: Ben has it unpriced. Nothing is sent to the customer from here or from anywhere the
 * draft goes. The model is called outside every transaction.
 */
import { asEstimatorRunner, asQuotingModel } from '@handy-os/agents';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { namesAsbestos, namesGasWork, treeWorkMatch } from '@handy-os/desk';
import { holdSiteQuoteForBen, holdPricedSiteQuote, siteQuoteToPrice } from '@handy-os/orchestration';
import { draftScopedQuote } from './quote-draft';
import type { QuoteAgentLaneDeps } from './quote-agent-lane';

export interface SiteQuoteDeps {
  quoteAgent: QuoteAgentLaneDeps;
}

export async function priceSiteQuoteJob(
  db: Database,
  context: BusinessContext,
  input: { siteQuoteId: string },
  now: Date,
  deps: SiteQuoteDeps,
): Promise<'skipped' | 'priced' | 'held'> {
  const find = await withBusiness(db, context, (scope) => siteQuoteToPrice(scope, input.siteQuoteId));
  if (!find) return 'skipped';
  const at = deps.quoteAgent.now?.() ?? now;
  const toBen = async (reason: 'gas' | 'asbestos' | 'tree_work' | 'clarify' | 'outside') => {
    await holdSiteQuoteForBen(db, context, { ...input, reason }, at);
    return 'held' as const;
  };
  const words = find.description;
  if (!words) throw new Error('there is nothing of the work Handy can read');
  if (namesAsbestos(words)) return toBen('asbestos');
  if (namesGasWork(words)) return toBen('gas');
  if (treeWorkMatch(words)) return toBen('tree_work');

  const client = deps.quoteAgent.client;
  const drafted = await draftScopedQuote(
    db,
    context,
    {
      jobId: find.jobId,
      lines: [
        {
          lineId: 'site',
          title: words.split(/[.\n]/)[0]?.slice(0, 80) || 'Work quoted on site',
          detail: words,
        },
      ],
      // A question the draft would ask the customer is Ben's to clarify (Q3): nobody is here to answer it.
      gate: { redraftOf: null, reopenSpent: false, answers: [] },
    },
    { llm: asQuotingModel(client), runner: asEstimatorRunner(client), quoteAgent: deps.quoteAgent },
  );
  if (drafted.awaitingAnswers) return toBen('clarify');
  // Whatever the draft, Ben has it: held as a draft, or unpriced where it cannot be held as one
  // (under the price floor).
  if (await holdPricedSiteQuote(db, context, input, at)) return 'priced';
  return toBen('outside');
}

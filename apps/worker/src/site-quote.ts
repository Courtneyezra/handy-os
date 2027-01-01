/**
 * Handy's reading of a quote a handyman made on site (`site_quote.price`). His video is read, what is
 * said on it and what it shows, and kept with the quote; his photos are described; then the job's first
 * quote is drafted by the desk's own drafter (`draftScopedQuote`, which reads `quoting.drafter`, so the
 * quote skill's switch covers it) and stored and sent by the price writer. Gas work, asbestos and tree
 * work stop here, and so does a draft with a question left to clarify: Ben has it and nothing is sent.
 * A quote the price writer approves is `priced`; it is `sent` only when its link has reached the customer
 * (`quote.send_link`).
 * The models are called outside every transaction.
 */
import { asEstimatorRunner, asQuotingModel, type DescribeCall, type DescribeResult } from '@handy-os/agents';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { namesAsbestos, namesGasWork, treeWorkMatch } from '@handy-os/desk';
import {
  holdSiteQuoteForBen,
  markSiteQuotePriced,
  recordSiteVideoWords,
  siteQuoteToPrice,
} from '@handy-os/orchestration';
import { loadQuoteForJob } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import { draftScopedQuote } from './quote-draft';
import type { QuoteAgentLaneDeps } from './quote-agent-lane';

export interface SiteQuoteDeps {
  quoteAgent: QuoteAgentLaneDeps;
  /** The video and photo reading route. Absent, Handy prices from the typed words, if there are any. */
  describe?: (input: DescribeCall) => Promise<DescribeResult>;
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
  let said = find.videoWords;
  if (said === null && find.video && deps.describe) {
    const read = await deps.describe({
      path: find.video.storageKey,
      kind: 'video',
      mimeType: '',
      mediaId: find.video.documentId,
      customerContext: find.description,
      purpose: 'found_work',
    });
    // The video is what he showed: without it there is nothing to price from.
    if (!read.ok) throw new Error(`Handy could not read the video of the work: ${read.reason}`);
    said = read.description;
    if (await recordSiteVideoWords(db, context, { ...input, words: said }, at)) return 'held';
  }
  const words = [find.description, said].filter(Boolean).join('\n');
  if (!words) throw new Error('there is nothing of the work Handy can read');
  const photos = await Promise.all(
    find.photos.map((photo) =>
      deps.describe?.({
        path: photo.storageKey,
        kind: 'image',
        mimeType: '',
        mediaId: photo.documentId,
        customerContext: words,
      }),
    ),
  );
  const seen = photos.flatMap((photo) => (photo?.ok ? [`Photo: ${photo.description}`] : []));
  if (seen.some(namesAsbestos)) return toBen('asbestos');
  if (namesGasWork(seen.join('\n'))) return toBen('gas');
  if (treeWorkMatch(`${words}\n${seen.join('\n')}`)) return toBen('tree_work');

  const client = deps.quoteAgent.client;
  const drafted = await draftScopedQuote(
    db,
    context,
    {
      jobId: find.jobId,
      lines: [
        {
          lineId: 'site',
          title: find.description.split(/[.\n]/)[0]?.slice(0, 80) || 'Work shown on site',
          detail: [words, ...seen].join('\n'),
        },
      ],
      // A question the draft would ask the customer is Ben's to clarify (Q3): nobody is here to answer it.
      gate: { redraftOf: null, reopenSpent: false, answers: [] },
    },
    { llm: asQuotingModel(client), runner: asEstimatorRunner(client), quoteAgent: deps.quoteAgent },
  );
  if (drafted.awaitingAnswers) return toBen('clarify');
  const version = await withBusiness(db, context, async (scope) => {
    const quote = await loadQuoteForJob(scope, find.jobId);
    const [job] = await scope.tx
      .select({ stage: schema.jobs.stage })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, find.jobId)));
    return { current: quote?.current ?? null, stage: job?.stage };
  });
  // The price writer approves what it can send. One it holds (a price outside the limits, a tenant's
  // home the landlord would not pay for) stays a draft: Ben has it, and none is sent.
  if (version.current?.status === 'approved') {
    await markSiteQuotePriced(db, context, { ...input, quoteVersionId: version.current.id });
    return 'priced';
  }
  return toBen('outside');
}

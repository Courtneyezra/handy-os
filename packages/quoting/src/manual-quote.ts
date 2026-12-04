/**
 * A quote Ben makes by hand, as the desk asks for it: the writer's price (`price-writer.ts`) with the
 * message that carries it and the address it goes to. No price is read or written here.
 */
import {
  greetingFirstName,
  systemActor,
  type ManualQuotePreview,
  type ManualQuoteSent,
} from '@handy-os/contracts';
import { jobTopic } from '@handy-os/comms';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { lastSentQuote, publicSiteOriginOf, quoteLink, quoteReadyWords } from './deliver-quote';
import { priceManualQuote, startManualQuote, type ManualQuoteInput } from './price-writer';
import { createQuoteLink } from './quote-links';
import { loadQuoteForJob } from './quotes';

const { jobs, objectives, parties } = schema;

/**
 * The quote message in its fixed words, its link left out. The message that goes may be worded by
 * the composer at the time of sending, which keeps the same facts.
 */
async function messageWords(scope: BusinessScope, jobId: string): Promise<string> {
  const [row] = await scope.tx
    .select({ name: parties.displayName, objective: objectives.title })
    .from(jobs)
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
    .leftJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  const quote = await loadQuoteForJob(scope, jobId);
  return quoteReadyWords({
    firstName: greetingFirstName(row?.name ?? ''),
    job: jobTopic(row?.objective ?? undefined),
    instant: true,
    link: 'the link to this quote',
    callLine: null,
    updated: !!quote && (await lastSentQuote(scope, quote.quoteId)) !== null,
  }).replaceAll('*', '');
}

/** What Ben would send, priced and worded. Nothing is written, and no model is asked. */
export async function previewManualQuote(
  db: Database,
  context: BusinessContext,
  input: ManualQuoteInput,
): Promise<ManualQuotePreview> {
  const priced = await priceManualQuote(db, context, input);
  return { ...priced, message: await withBusiness(db, context, (scope) => messageWords(scope, input.jobId)) };
}

/** Send Ben's quote once, and say where the customer opens it. */
export async function sendManualQuote(
  db: Database,
  context: BusinessContext,
  input: ManualQuoteInput & { previewKey: string; publicSiteOrigin?: string },
): Promise<ManualQuoteSent> {
  const made = await startManualQuote(db, context, input);
  const link = made.held
    ? null
    : await withBusiness(db, context, async (scope) => {
        const origin = await publicSiteOriginOf(scope, input.publicSiteOrigin);
        if (!origin) return null;
        const { token } = await createQuoteLink(scope, { quoteId: made.quoteId, by: systemActor('quote') });
        return quoteLink(token, origin);
      });
  return { versionId: made.versionId, created: made.created, held: made.held, link };
}

/**
 * Send the customer the link to a quote that has been approved.
 *
 * The words go through the one outbound gate. WhatsApp first, when the customer has a phone; if
 * that window is shut, the same words go by email under a different idempotency key. The body
 * carries the link and no price. The link is the quote's own token, the address the customer's
 * page is opened at. The origin is still the stand-in until a public origin is set. A failure
 * here does not undo the approval.
 */
import { quoteLinkPath, systemActor } from '@handy-os/contracts';
import { sendMessage, type Providers } from '@handy-os/comms';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { createQuoteLink } from './quote-links';

const { jobs } = schema;

/**
 * The public origin a quote link is sent under. The path is the real quote link (`/q/<token>`);
 * this origin is the stand-in `https://handy.example.invalid` until the business has one of its own.
 */
export const QUOTE_LINK_ORIGIN = 'https://handy.example.invalid';

/** The address sent to the customer: the stand-in origin plus the quote's token path. */
export const quoteLink = (token: string): string => `${QUOTE_LINK_ORIGIN}${quoteLinkPath(token)}`;

export interface DeliverQuoteInput {
  providers: Providers;
  /** When the send is judged. The approval's clock, when the caller has one. */
  now?: Date;
  quoteId: string;
  versionId: string;
  jobId: string;
}

/** True when the link was sent, or had already been sent for this version. */
export async function deliverApprovedQuote(
  db: Database,
  context: BusinessContext,
  input: DeliverQuoteInput,
): Promise<boolean> {
  try {
    const prepared = await withBusiness(db, context, async (scope) => {
      const [job] = await scope.tx
        .select({ customerPartyId: jobs.customerPartyId })
        .from(jobs)
        .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
      if (!job) return null;
      const link = await createQuoteLink(scope, { quoteId: input.quoteId, by: systemActor('quote') });
      return { customerPartyId: job.customerPartyId, token: link.token };
    });
    if (!prepared) return false;

    const body = `Your quote is ready: ${quoteLink(prepared.token)}`;
    const deps = { providers: input.providers, ...(input.now ? { now: () => input.now as Date } : {}) };
    const approver = systemActor('quote');
    const base = {
      sender: 'system.quote' as const,
      approver,
      toPartyId: prepared.customerPartyId,
      body,
      jobId: input.jobId,
    };
    const first = await sendMessage(
      db,
      context,
      { ...base, idempotencyKey: `quote.link:${input.versionId}` },
      deps,
    );
    if (first.outcome === 'sent') return true;
    if (first.outcome !== 'refused' || first.reason !== 'window_shut') return false;
    const email = await sendMessage(
      db,
      context,
      {
        ...base,
        channel: 'email',
        subject: 'Your quote',
        idempotencyKey: `quote.link:${input.versionId}:email`,
      },
      deps,
    );
    return email.outcome === 'sent';
  } catch {
    return false;
  }
}

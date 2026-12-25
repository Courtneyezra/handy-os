/**
 * A quote Ben makes by hand, as the desk asks for it: the writer's price (`price-writer.ts`) with the
 * message that carries it and the address it goes to. No price is read or written here.
 */
import {
  greetingFirstName,
  partyActor,
  systemActor,
  type ManualQuotePreview,
  type ManualQuoteSent,
} from '@handy-os/contracts';
import { jobTopic } from '@handy-os/comms';
import {
  appendEvent,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  deliverQuoteNow,
  lastSentQuote,
  publicSiteOriginOf,
  QUOTE_LINK_RETRY_DELAY_MS,
  quoteLink,
  quoteReadyWords,
  sendQuoteLinkAgain,
  type DeliverQuoteInput,
  type QuoteLinkOutcome,
} from './deliver-quote';
import {
  loadManualStanding,
  ManualQuoteConflictError,
  priceManualQuote,
  quoteInputHold,
  startManualQuote,
  type ManualQuoteInput,
} from './price-writer';
import { createQuoteLink, loadPriceLock } from './quote-links';
import { loadQuoteForJob, loadQuoteVersion } from './quotes';
import { landlordQuoteOf, landlordQuoteWords } from './tenant-quote';

const { jobs, objectives, parties } = schema;

/**
 * The quote message in its fixed words, its link left out, and the landlord it goes to where the job
 * is a tenant's repair. A customer's message may be worded by the composer at the time of sending,
 * which keeps the same facts.
 */
async function messageWords(
  scope: BusinessScope,
  jobId: string,
): Promise<Pick<ManualQuotePreview, 'message' | 'landlord'>> {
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
  const landlord = await landlordQuoteOf(scope, jobId);
  const facts = {
    firstName: greetingFirstName(row?.name ?? ''),
    job: jobTopic(row?.objective ?? undefined),
    link: 'the link to this quote',
  };
  const words = landlord
    ? landlordQuoteWords({ ...facts, ...landlord })
    : quoteReadyWords({
        ...facts,
        instant: true,
        callLine: null,
        updated: !!quote && (await lastSentQuote(scope, quote.quoteId)) !== null,
      });
  return { message: words.replaceAll('*', ''), landlord: landlord ? (row?.name ?? null) : null };
}

/** What Ben would send, priced and worded. Nothing is written, and no model is asked. */
export async function previewManualQuote(
  db: Database,
  context: BusinessContext,
  input: ManualQuoteInput,
): Promise<ManualQuotePreview> {
  const { read, ...priced } = await priceManualQuote(db, context, input, (trial) =>
    messageWords(trial, input.jobId),
  );
  return { ...priced, ...read };
}

/** Whether the job's standing quote has gone to the customer and they have not opened it yet. */
export async function sentAndUnopened(
  db: Database,
  context: BusinessContext,
  jobId: string,
): Promise<boolean> {
  return withBusiness(db, context, (scope) => sentAndUnopenedIn(scope, jobId));
}

export async function sentAndUnopenedIn(scope: BusinessScope, jobId: string): Promise<boolean> {
  const standing = await loadManualStanding(scope, jobId);
  if (!standing?.version || standing.version.status !== 'approved') return false;
  if (!(await lastSentQuote(scope, standing.version.quoteId))) return false;
  return (await loadPriceLock(scope, standing.version.id)).state === 'unopened';
}

const DELIVERY: Record<QuoteLinkOutcome, NonNullable<ManualQuoteSent['delivery']>> = {
  sent: 'sent',
  retry: 'retrying',
  // No retry follows: a press queues none for it, and the first send's queued copy ends on it.
  not_sendable: 'undeliverable',
  refused: 'undeliverable',
  exhausted: 'undeliverable',
  // With nothing of theirs to name, a question about changing the price is still open: it goes later.
  unread: 'retrying',
};

/**
 * Send Ben's quote once, say whether its message went, and where the customer opens it. Sending the
 * same quote again tries a message that has not gone.
 */
export async function sendManualQuote(
  db: Database,
  context: BusinessContext,
  input: ManualQuoteInput & {
    previewKey: string;
    /** Keep the change under the link the customer holds, sending nothing: refused once they have opened it. */
    save?: boolean;
    publicSiteOrigin?: string;
    /** How the message goes now. Absent, it is left to the queue. */
    delivery?: Pick<DeliverQuoteInput, 'providers' | 'compose' | 'pageStart' | 'now'>;
  },
): Promise<ManualQuoteSent> {
  if (input.save && !(await sentAndUnopened(db, context, input.jobId))) throw new ManualQuoteConflictError();
  const made = await startManualQuote(db, context, {
    ...input,
    ...(input.save
      ? { linkDelayMs: null }
      : input.delivery
        ? { linkDelayMs: QUOTE_LINK_RETRY_DELAY_MS }
        : {}),
  });
  // The record that this price stands under the delivered link: a hold waiting for the customer to have a price reads it.
  if (input.save && !made.held)
    await withBusiness(db, context, (scope) =>
      appendEvent(scope, {
        type: 'quote.version_saved_under_link',
        actor: partyActor(input.byPartyId),
        subjectId: made.versionId,
        payload: {},
        idempotencyKey: `quote.version_saved_under_link:${made.versionId}`,
        jobId: input.jobId,
      }),
    );
  let held = made.held;
  let delivery: ManualQuoteSent['delivery'] = null;
  let refusal: ManualQuoteSent['refusal'];
  if (!made.held && input.delivery && !input.save) {
    const message: DeliverQuoteInput = {
      ...input.delivery,
      publicSiteOrigin: input.publicSiteOrigin,
      jobId: input.jobId,
      quoteId: made.quoteId,
      versionId: made.versionId,
    };
    const went = made.created
      ? await deliverQuoteNow(db, context, message)
      : await sendQuoteLinkAgain(db, context, message);
    // A message of the customer's that arrived since the price was made stops it until it is dealt with.
    if (went.outcome === 'not_sendable' || went.outcome === 'unread')
      held = await withBusiness(db, context, async (scope) => {
        const version = await loadQuoteVersion(scope, made.versionId);
        return version?.status === 'approved' ? quoteInputHold(scope, version) : null;
      });
    delivery = held ? null : DELIVERY[went.outcome];
    if (delivery === 'undeliverable') refusal = went.refusal ?? undefined;
  }
  const link = held
    ? null
    : await withBusiness(db, context, async (scope) => {
        const origin = await publicSiteOriginOf(scope, input.publicSiteOrigin);
        if (!origin) return null;
        const { token } = await createQuoteLink(scope, { quoteId: made.quoteId, by: systemActor('quote') });
        return quoteLink(token, origin);
      });
  return {
    versionId: made.versionId,
    created: made.created,
    ...(input.save ? { saved: true } : {}),
    held,
    delivery,
    ...(refusal ? { refusal } : {}),
    link,
  };
}

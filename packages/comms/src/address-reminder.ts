/**
 * The customer has paid and not yet said where we are coming (the founder's decision of 23 Nov
 * 2026: she pays first, then gives the full address on her paid link). She is reminded twice, through
 * the one outbound gate as `system.notification` on WhatsApp, in the business's people-first voice:
 * who is coming, then the one thing we need, then her link. No price; light emojis; signed Handy
 * Services.
 *
 *   soon     an hour after booking
 *   morning  the next morning
 *
 * Read when it goes, not when it was queued: once the address is on record, or the job has ended,
 * nothing is sent. Inside her 24-hour WhatsApp window the words go as free text; once it has shut
 * there is no approved template for this yet, so the gate refuses it and nothing more is done here:
 * Ben's card at the cut-off (`address_missing`) is the person who follows it up. Run twice, it sends once.
 */
import { greetingFirstName, quoteLinkPath, systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { serviceAddressOf } from '@handy-os/desk';
import { and, eq, isNull } from 'drizzle-orm';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { originOf } from './handyman-notice';
import { customerInputSequence } from './inbound-currentness';
import { CUSTOMER_SIGN_OFF, jobTopic } from './picks-notice';

export type AddressReminderRound = 'soon' | 'morning';

const NOTIFIER = systemActor('notification');
/** A paid job still to be done: the only kind that waits for its address. */
const WAITING_STAGES: readonly string[] = ['accepted', 'scheduled'];

/** The gate's key: one a job and a round. */
export const addressReminderKey = (jobId: string, round: AddressReminderRound) =>
  `customer.visit_address.${round}:${jobId}`;

/** The reminder's words: who is coming, the one thing we need, and her link. */
export function addressReminderWords(input: {
  round: AddressReminderRound;
  firstName: string | null;
  handyman: string | null;
  job: string | null;
  link: string;
}): string {
  const who = input.handyman ? `*${input.handyman}*` : 'your handyman';
  const job = input.job ? `your ${input.job}` : 'your job';
  const opening =
    input.round === 'soon'
      ? `Hi${input.firstName ? ` ${input.firstName}` : ''} 👋 Thanks for booking ${job}. One quick thing so ${who} can be confirmed: where are we coming?`
      : `Morning${input.firstName ? ` ${input.firstName}` : ''} ☀️ We still need the address for ${job} before ${who} can be confirmed.`;
  return [
    opening,
    `Add it here, with any parking or access notes. It takes a few seconds:\n👉 ${input.link}`,
    CUSTOMER_SIGN_OFF,
  ].join('\n\n');
}

export type AddressReminderResult =
  SendResult | { outcome: 'skipped'; reason: 'not_needed' | 'no_link' | 'providers_unconfigured' };

async function linkOf(scope: BusinessScope, jobId: string, webBaseUrl?: string): Promise<string | null> {
  const origin = webBaseUrl?.replace(/\/+$/, '') || (await originOf(scope));
  if (!origin) return null;
  const [link] = await scope.tx
    .select({ token: schema.quoteLinks.token })
    .from(schema.quoteLinks)
    .innerJoin(
      schema.quotes,
      and(
        eq(schema.quotes.businessId, schema.quoteLinks.businessId),
        eq(schema.quotes.id, schema.quoteLinks.quoteId),
      ),
    )
    .where(and(eq(schema.quoteLinks.businessId, scope.businessId), eq(schema.quotes.jobId, jobId)));
  return link ? `${origin}${quoteLinkPath(link.token)}` : null;
}

/** Remind her, if the job is still waiting for its address. */
export async function sendAddressReminder(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; round: AddressReminderRound },
  deps: Omit<GateDeps, 'providers'> & { providers: GateDeps['providers'] | null; webBaseUrl?: string },
): Promise<AddressReminderResult> {
  const { webBaseUrl, ...gateDeps } = deps;
  const prepared = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({
        customerPartyId: schema.jobs.customerPartyId,
        stage: schema.jobs.stage,
        customerName: schema.parties.displayName,
        title: schema.objectives.title,
      })
      .from(schema.jobs)
      .leftJoin(
        schema.parties,
        and(
          eq(schema.parties.businessId, schema.jobs.businessId),
          eq(schema.parties.id, schema.jobs.customerPartyId),
        ),
      )
      .leftJoin(
        schema.objectives,
        and(
          eq(schema.objectives.businessId, schema.jobs.businessId),
          eq(schema.objectives.id, schema.jobs.objectiveId),
        ),
      )
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.jobId)));
    if (!job || !WAITING_STAGES.includes(job.stage) || (await serviceAddressOf(scope, input.jobId)))
      return null;
    const [lead] = await scope.tx
      .select({ name: schema.parties.displayName })
      .from(schema.assignments)
      .innerJoin(
        schema.parties,
        and(
          eq(schema.parties.businessId, schema.assignments.businessId),
          eq(schema.parties.id, schema.assignments.contractorPartyId),
        ),
      )
      .where(
        and(
          eq(schema.assignments.businessId, scope.businessId),
          eq(schema.assignments.jobId, input.jobId),
          eq(schema.assignments.role, 'lead'),
          isNull(schema.assignments.releasedAt),
        ),
      );
    const link = await linkOf(scope, input.jobId, webBaseUrl);
    return {
      customerPartyId: job.customerPartyId,
      body: link
        ? addressReminderWords({
            round: input.round,
            firstName: greetingFirstName(job.customerName),
            handyman: greetingFirstName(lead?.name ?? null),
            job: jobTopic(job.title),
            link,
          })
        : null,
      preparedThrough: await customerInputSequence(scope, job.customerPartyId),
    };
  });
  if (!prepared) return { outcome: 'skipped', reason: 'not_needed' };
  if (!prepared.body) return { outcome: 'skipped', reason: 'no_link' };
  if (!gateDeps.providers) return { outcome: 'skipped', reason: 'providers_unconfigured' };
  return sendMessage(
    db,
    context,
    {
      sender: 'system.notification',
      preparedThrough: prepared.preparedThrough,
      approver: NOTIFIER,
      toPartyId: prepared.customerPartyId,
      channel: 'whatsapp',
      body: prepared.body,
      jobId: input.jobId,
      idempotencyKey: addressReminderKey(input.jobId, input.round),
    },
    { ...gateDeps, providers: gateDeps.providers },
  );
}

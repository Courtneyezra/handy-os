/**
 * Puts a quote's follow-ups on the queue, timed from one message to the customer: the quote link, or
 * the desk's latest answer to them since. Every skip is judged again when each job runs.
 */
import { customerWhatsappWindowEnds } from '@handy-os/comms';
import type { QuoteFollowUpStep } from '@handy-os/contracts';
import { enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { followUpUrgencyOf } from './follow-up-record';
import { dayThreeFollowUpDue, firstFollowUpDue, secondFollowUpDue } from './follow-up-times';
import { queueLandlordReminders } from './tenant-quote';

const { conversations, turns } = schema;

export const quoteFollowUpJobKey = (versionId: string, step: QuoteFollowUpStep, anchorTurnId: string) =>
  `quote_follow_up:${versionId}:${step}:${anchorTurnId}`;

/**
 * Queue the follow-ups timed from `anchorTurnId`. A follow-up goes on the channel its anchor went
 * on: WhatsApp, a text or email. The day-3 reminder is a WhatsApp template, so it follows a WhatsApp
 * anchor only. Queuing the same anchor again adds nothing.
 */
export async function queueQuoteFollowUps(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; anchorTurnId: string },
  now: Date,
): Promise<void> {
  const [anchor] = await scope.tx
    .select({
      channel: turns.channel,
      at: turns.occurredAt,
      direction: turns.direction,
      partyId: conversations.partyId,
    })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, input.anchorTurnId)));
  if (!anchor || anchor.direction !== 'outbound') return;
  // A landlord answering for a tenant's repair has reminders of their own; the tenant is never chased.
  const [job] = await scope.tx
    .select({ customerPartyId: schema.jobs.customerPartyId, tenantPartyId: schema.jobs.tenantPartyId })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.jobId)));
  if (job?.tenantPartyId) {
    if (anchor.partyId !== job.customerPartyId) return;
    await queueLandlordReminders(
      scope,
      { jobId: input.jobId, versionId: input.versionId, sentAt: anchor.at, anchorTurnId: input.anchorTurnId },
      now,
    );
    // The price has reached them: where it is within the limit on their plan, it is booked.
    await enqueueJob(
      scope,
      {
        type: 'landlord_plan.auto_book',
        payload: { jobId: input.jobId, versionId: input.versionId },
        dedupeKey: `landlord_plan.auto_book:${input.versionId}:${input.anchorTurnId}`,
        runAt: now,
      },
      now,
    );
    return;
  }
  if (anchor.channel !== 'whatsapp' && anchor.channel !== 'sms' && anchor.channel !== 'email') return;
  const windowEndsAt =
    anchor.channel === 'whatsapp' ? await customerWhatsappWindowEnds(scope, anchor.partyId) : null;
  const first = firstFollowUpDue(anchor.at, null, await followUpUrgencyOf(scope, input.jobId), windowEndsAt);
  const times: [QuoteFollowUpStep, Date][] = [
    ['first', first],
    // With no time left for it, it still runs the next morning, and records nothing if that is so.
    [
      'second',
      secondFollowUpDue(anchor.at, first, windowEndsAt) ?? secondFollowUpDue(anchor.at, first, null)!,
    ],
  ];
  if (anchor.channel === 'whatsapp') times.push(['day_three', dayThreeFollowUpDue(anchor.at)]);
  for (const [step, runAt] of times)
    await enqueueJob(
      scope,
      {
        type: 'quote.follow_up',
        payload: { ...input, step },
        dedupeKey: quoteFollowUpJobKey(input.versionId, step, input.anchorTurnId),
        runAt,
      },
      now,
    );
}

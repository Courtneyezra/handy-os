/**
 * THE BOOKING SKILL's `tell_extra_work` (rule B17): the customer's chat about extra work found on site.
 *
 * Once a booked job's handyman owns the customer's messages (B4) the desk says nothing to them, so a
 * customer who writes while extra work waits for her yes would hear only from the handyman, if at all.
 * The one carve-out: the first message she sends while a priced proposal is open on her job is still
 * routed to her handyman, and the skill adds one message of its own, read from the open proposal:
 * what was found, its price and the new job total as the quote page shows them, and the link to
 * accept or decline. It is sent once for each proposal, whatever she wrote, so the code decides and
 * no wording of hers is read. It prices nothing and never says a figure that is not on the proposal;
 * a price that is late stays Ben's `found_work` card as before.
 */
import {
  customerInputSequence,
  ENDED_JOB_STAGES,
  originOf,
  sendMessage,
  type GateDeps,
} from '@handy-os/comms';
import { greetingFirstName, quoteLinkPath, systemActor, type QueueJobPayload } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { and, eq, sql } from 'drizzle-orm';
import { bookingStanding, recordBookingDecision, visitOf } from './booking-skill';
import { openExtra, standingExtra } from './job-progress';

const { events, jobs, parties } = schema;

const BOOKING = systemActor('booking');

export type ExtraWorkAnswerOutcome = 'sent' | 'refused' | 'not_needed' | 'stood_down';

/** The words of the skill's message: her handyman has her message, then the proposal as it stands. */
export const extraWorkAnswerWords = (
  firstName: string,
  handymanFirstName: string,
  proposal: string,
  url: string,
): string =>
  `Hi ${firstName}, ${handymanFirstName} has your message. About the extra work: ${proposal} ${url}`;

/** Whether the skill has already told her about this proposal: one answer for each, whatever she wrote. */
async function toldAbout(scope: BusinessScope, extraWorkId: string): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'agent.decided'),
        sql`${events.payload}->>'tool' = 'tell_extra_work'`,
        sql`${events.payload}->'arguments'->>'extraWorkId' = ${extraWorkId}`,
      ),
    )
    .limit(1);
  return !!row;
}

export async function runExtraWorkAnswer(
  db: Database,
  context: BusinessContext,
  work: QueueJobPayload<'booking.extra_work_answer'>,
  deps: { gate: GateDeps | null; webBaseUrl?: string; now: Date },
): Promise<ExtraWorkAnswerOutcome> {
  const { now } = deps;
  const prepared = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({ stage: jobs.stage, customerPartyId: jobs.customerPartyId })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, work.jobId)));
    if (!job || (ENDED_JOB_STAGES as readonly string[]).includes(job.stage)) return 'not_needed' as const;
    const open = await openExtra(scope, work.jobId);
    if (open?.status !== 'proposed' || (await toldAbout(scope, open.id))) return 'not_needed' as const;
    const standing = await bookingStanding(scope, 'tell_extra_work', work.jobId);
    if (!standing) return 'stood_down' as const;
    const extra = await standingExtra(scope, work.jobId, open, BOOKING, now);
    const origin = deps.webBaseUrl?.replace(/\/+$/, '') || (await originOf(scope));
    if (!extra.notice || !origin) return 'not_needed' as const;
    const [party] = await scope.tx
      .select({ name: parties.displayName, erasedAt: parties.erasedAt })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, job.customerPartyId)));
    const first = (party && !party.erasedAt && greetingFirstName(party.name)) || 'there';
    return {
      standing,
      visit: await visitOf(scope, work.jobId),
      extraWorkId: extra.extraWorkId,
      toPartyId: extra.notice.toPartyId,
      preparedThrough: await customerInputSequence(scope, extra.notice.toPartyId),
      body: extraWorkAnswerWords(
        first,
        extra.notice.handymanFirstName,
        extra.notice.words,
        `${origin}${quoteLinkPath(extra.notice.token)}`,
      ),
    };
  });
  if (typeof prepared === 'string') return prepared;
  if (!deps.gate) throw new Error("the extra work message's transport is not configured");
  const sent = await sendMessage(
    db,
    context,
    {
      sender: 'system.booking',
      preparedThrough: prepared.preparedThrough,
      approver: BOOKING,
      toPartyId: prepared.toPartyId,
      channel: 'whatsapp',
      body: prepared.body,
      jobId: work.jobId,
      idempotencyKey: `booking:tell_extra_work:${prepared.extraWorkId}`,
    },
    { ...deps.gate, now: () => now },
  );
  if (sent.outcome !== 'sent') return 'refused';
  await withBusiness(db, context, (scope) =>
    recordBookingDecision(scope, {
      tool: 'tell_extra_work',
      jobId: work.jobId,
      standing: prepared.standing,
      rationale:
        'the customer wrote while extra work waited for her yes, so she is told once what it is and what it costs, with the link to answer',
      visit: prepared.visit,
      key: prepared.extraWorkId,
      at: now,
      arguments: { extraWorkId: prepared.extraWorkId },
    }),
  );
  return 'sent';
}

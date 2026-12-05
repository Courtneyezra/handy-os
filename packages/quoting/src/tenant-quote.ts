/**
 * A tenant's repair: the days the tenant gave, what the landlord is told with the price, and the
 * reminders to a landlord who has not answered. The tenant is sent none of it.
 */
import {
  LANDLORD_REMINDER_STEPS,
  quoteLinkSendKeys,
  TenantDays,
  type Actor,
  type TenantDay,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { sendResultOf } from '@handy-os/comms';
import { addressLine, repairLandlordStands } from '@handy-os/identity';
import { ukDateWords } from '@handy-os/scheduling';
import { and, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { firstFollowUpDue, secondFollowUpDue } from './follow-up-times';
import { BEFORE_BOOKING } from './quote-links';
import { lastSentQuote } from './deliver-quote';

const { jobs, objectives, properties, quotes, quoteVersions } = schema;

const PART_WORDS = { am: ', morning', pm: ', afternoon' } as const;

export const tenantDayWords = (days: readonly TenantDay[]): string =>
  days.map(({ day, slot }) => `${ukDateWords(day)}${slot ? PART_WORDS[slot] : ''}`).join(' or ');

export interface LandlordQuote {
  /** The home's address on one line. */
  home: string;
  /** Empty until the tenant has said when they are in: the price waits for it. */
  days: TenantDay[];
}

/** What the landlord's price message says beside the price, or null when the job is not a tenant's. */
export async function landlordQuoteOf(scope: BusinessScope, jobId: string): Promise<LandlordQuote | null> {
  const [job] = await scope.tx
    .select({
      tenantPartyId: jobs.tenantPartyId,
      days: jobs.tenantDays,
      address: properties.address,
      postcode: properties.postcode,
    })
    .from(jobs)
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job?.tenantPartyId) return null;
  return { home: addressLine(job.address, job.postcode), days: job.days ?? [] };
}

export function landlordQuoteWords(input: {
  firstName: string | null;
  job: string | null;
  home: string;
  days: readonly TenantDay[];
  link: string;
}): string {
  return [
    `Hi ${input.firstName ?? 'there'} 👋`,
    `Your tenant at ${input.home} has reported a repair${input.job ? `: ${input.job}` : ''}.`,
    `👉 See the price, approve it and pay the deposit here: ${input.link}`,
    `Your tenant is in on ${tenantDayWords(input.days)}. Arranging access and a photo report are included.`,
    'Handy Services',
  ].join('\n\n');
}

/**
 * Keep the days a tenant said they are in, in place of any they gave before, and send a price that
 * was waiting for them. The same days again change nothing.
 */
export async function recordTenantDays(
  scope: BusinessScope,
  input: { jobId: string; days: TenantDay[]; by: Actor; at?: Date },
): Promise<void> {
  const days = TenantDays.parse(input.days);
  const now = input.at ?? new Date();
  const [job] = await scope.tx
    .select({ days: jobs.tenantDays })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
    .for('update');
  if (!job || JSON.stringify(job.days) === JSON.stringify(days)) return;
  await scope.tx
    .update(jobs)
    .set({ tenantDays: days })
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  await appendEvent(scope, {
    type: 'job.tenant_days_recorded',
    actor: input.by,
    subjectId: input.jobId,
    payload: {},
    idempotencyKey: `job.tenant_days_recorded:${input.jobId}:${now.toISOString()}`,
    occurredAt: now,
    jobId: input.jobId,
  });
  const [approved] = await scope.tx
    .select({ versionId: quoteVersions.id, quoteId: quotes.id })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, input.jobId),
        eq(quoteVersions.status, 'approved'),
      ),
    )
    .orderBy(desc(quoteVersions.approvedAt))
    .limit(1);
  if (approved)
    await enqueueJob(
      scope,
      {
        type: 'quote.send_link',
        payload: { jobId: input.jobId, ...approved },
        dedupeKey: `quote.send_link:${approved.versionId}:days:${now.toISOString()}`,
        runAt: now,
      },
      now,
    );
}

/**
 * Remind a landlord who has not answered: two hours after the price went, and again the next
 * morning. One of each for a version; each is judged again when it falls due.
 */
export async function queueLandlordReminders(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; sentAt: Date },
  now: Date,
): Promise<void> {
  const first = firstFollowUpDue(input.sentAt, null);
  const due = { two_hours: first, next_morning: secondFollowUpDue(input.sentAt, first, null)! };
  for (const step of LANDLORD_REMINDER_STEPS)
    await enqueueJob(
      scope,
      {
        type: 'landlord.price_reminder',
        payload: {
          jobId: input.jobId,
          versionId: input.versionId,
          sentAt: input.sentAt.toISOString(),
          step,
        },
        dedupeKey: `landlord.price_reminder:${input.versionId}:${step}`,
        runAt: due[step],
      },
      now,
    );
}

/** A tenant's repair whose price has gone to the landlord and is not yet booked. */
export interface RepairAwaitingLandlord {
  jobId: string;
  quoteId: string;
  title: string;
  /** The home's address on one line. */
  home: string;
  days: TenantDay[];
}

/** The repairs a landlord has been sent a price for and not booked, the newest first. */
export async function repairsAwaitingLandlord(
  scope: BusinessScope,
  landlordPartyId: string,
): Promise<RepairAwaitingLandlord[]> {
  const rows = await scope.tx
    .select({
      jobId: jobs.id,
      quoteId: quotes.id,
      title: objectives.title,
      days: jobs.tenantDays,
      address: properties.address,
      postcode: properties.postcode,
    })
    .from(jobs)
    .innerJoin(quotes, and(eq(quotes.businessId, jobs.businessId), eq(quotes.jobId, jobs.id)))
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.customerPartyId, landlordPartyId),
        isNotNull(jobs.tenantPartyId),
        isNull(jobs.closedAt),
        inArray(jobs.stage, [...BEFORE_BOOKING]),
      ),
    )
    .orderBy(desc(jobs.createdAt), desc(jobs.id));
  const out: RepairAwaitingLandlord[] = [];
  for (const { address, postcode, days, ...row } of rows) {
    if (!(await lastSentQuote(scope, row.quoteId))) continue;
    if (!(await repairLandlordStands(scope, row.jobId))) continue;
    out.push({ ...row, home: addressLine(address, postcode), days: days ?? [] });
  }
  return out;
}

/**
 * Since when a landlord has left a tenant's repair price unanswered past its second reminder: the
 * oldest of their repairs still unbooked, or null. Read from the price's own send, so a reminder
 * that could not go still puts them on Ben's list.
 */
export async function unansweredLandlordSince(
  scope: BusinessScope,
  landlordPartyId: string,
  now: Date,
): Promise<Date | null> {
  const waiting = await scope.tx
    .select({ versionId: quoteVersions.id })
    .from(jobs)
    .innerJoin(quotes, and(eq(quotes.businessId, jobs.businessId), eq(quotes.jobId, jobs.id)))
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.businessId, quotes.businessId), eq(quoteVersions.quoteId, quotes.id)),
    )
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.customerPartyId, landlordPartyId),
        isNotNull(jobs.tenantPartyId),
        isNull(jobs.closedAt),
        inArray(jobs.stage, [...BEFORE_BOOKING]),
        eq(quoteVersions.status, 'approved'),
      ),
    );
  const due: number[] = [];
  for (const { versionId } of waiting)
    for (const key of quoteLinkSendKeys(versionId)) {
      const sent = await sendResultOf(scope, key);
      if (sent?.outcome !== 'sent') continue;
      const [turn] = await scope.tx
        .select({ at: schema.turns.occurredAt })
        .from(schema.turns)
        .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, sent.turnId)));
      if (!turn) continue;
      const at = secondFollowUpDue(turn.at, firstFollowUpDue(turn.at, null), null)!.getTime();
      if (at <= now.getTime()) due.push(at);
      break;
    }
  return due.length ? new Date(Math.min(...due)) : null;
}

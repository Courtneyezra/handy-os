/**
 * A tenant's repair: the days the tenant gave, what the landlord is told with the price, and the
 * reminders to a landlord who has not answered. The tenant is sent none of it.
 */
import {
  LANDLORD_REMINDER_STEPS,
  TenantDays,
  quoteLinkSendKeys,
  type Actor,
  type TenantDay,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, isTenantsRepair, schema, type BusinessScope } from '@handy-os/db';
import { quoteVersionSendKeys, sendResultOf } from '@handy-os/comms';
import { fullPostcodesIn, pendingQuoteInputs } from '@handy-os/desk';
import { addressLine, repairLandlordStands } from '@handy-os/identity';
import { ukDateWords } from '@handy-os/scheduling';
import { and, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { FOLLOW_UP_LATE_LIMIT_MS, firstFollowUpDue, nextMorningFollowUpDue } from './follow-up-times';
import { BEFORE_BOOKING, loadPriceLock } from './quote-links';
import { lastSentQuote } from './deliver-quote';
import { quoteSendIdentity } from './quote-send-identity';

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

/** What the landlord's price message says beside the price, or null when no tenant reported the job. */
export async function landlordQuoteOf(scope: BusinessScope, jobId: string): Promise<LandlordQuote | null> {
  if (!(await isTenantsRepair(scope, jobId))) return null;
  const [job] = await scope.tx
    .select({
      days: jobs.tenantDays,
      address: properties.address,
      postcode: properties.postcode,
    })
    .from(jobs)
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) return null;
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
    // Empty only in a preview: the price is not sent before the tenant has given days.
    `Your tenant is in on ${input.days.length ? tenantDayWords(input.days) : 'the days they give'}. Arranging access and a photo report are included.`,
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
    // The desk records the days holding the job's contact: FOR UPDATE would also refuse the share lock
    // an event naming the job takes on it, and a send settling on the job would close a deadlock.
    .for('no key update');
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
 * morning. One of each for each send to them, named by `anchorTurnId`; each is judged again when it
 * falls due, and gives way if a later send to the landlord has replaced the one it was timed from.
 * Steps queued before they named a send are kept by the worker only while their own send is the latest.
 */
export async function queueLandlordReminders(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; sentAt: Date; anchorTurnId?: string },
  now: Date,
): Promise<void> {
  const first = firstFollowUpDue(input.sentAt, null);
  const due = { two_hours: first, next_morning: nextMorningFollowUpDue(input.sentAt, first) };
  for (const step of LANDLORD_REMINDER_STEPS)
    await enqueueJob(
      scope,
      {
        type: 'landlord.price_reminder',
        payload: {
          jobId: input.jobId,
          versionId: input.versionId,
          sentAt: input.sentAt.toISOString(),
          ...(input.anchorTurnId ? { anchorTurnId: input.anchorTurnId } : {}),
          step,
        },
        dedupeKey: `landlord.price_reminder:${input.versionId}:${input.anchorTurnId ? `${input.anchorTurnId}:` : ''}${step}`,
        runAt: due[step],
      },
      now,
    );
}

/** How long after a price went its reminders are over: the latest the second one was meant to go. */
export const LANDLORD_REMINDERS_OVER_MS = 2 * 24 * 60 * 60_000 + FOLLOW_UP_LATE_LIMIT_MS;

/** A tenant's repair whose price has gone to the landlord and is not yet booked. */
export interface RepairAwaitingLandlord {
  jobId: string;
  quoteId: string;
  title: string;
  /** The home's address on one line. */
  home: string;
  days: TenantDay[];
  /** Its reminders are not over and its price lock has not lapsed. */
  chased: boolean;
}

/**
 * Whether what a landlord says is taken as about a repair price they were sent: one is still being
 * chased, and no postcode they give is another place's. Otherwise their message is scoped and rung
 * like any enquiry, and the price can still be read back.
 */
export function answersRepairPrice(
  repairs: ReadonlyArray<{ home: string; chased: boolean }>,
  said: ReadonlyArray<string | null | undefined>,
): boolean {
  if (!repairs.some((repair) => repair.chased)) return false;
  const homes = new Set(repairs.flatMap((repair) => fullPostcodesIn(repair.home)));
  return said.every((text) => fullPostcodesIn(text).every((postcode) => homes.has(postcode)));
}

/**
 * When a version's price last reached this landlord, read from the sends themselves (any link the
 * version has had), or null. The latest, so a replacement link sent to them restarts the chase as the
 * reminder does; one sent to another holder of the sign-off is theirs to answer and counts for nothing here.
 */
async function priceSentAt(
  scope: BusinessScope,
  versionId: string,
  landlordPartyId: string,
  currentLinkOnly: { quoteId: string } | null = null,
): Promise<Date | null> {
  let latest: Date | null = null;
  // Whether a chase is live asks about the link as it stands, as the reminder does: a send of a
  // retired link anchors nothing. Desk history keeps every send of the version.
  const keys = currentLinkOnly
    ? quoteLinkSendKeys(await quoteSendIdentity(scope, currentLinkOnly.quoteId, versionId))
    : await quoteVersionSendKeys(scope, [versionId]);
  for (const key of keys) {
    const sent = await sendResultOf(scope, key);
    if (sent?.outcome !== 'sent') continue;
    const [turn] = await scope.tx
      .select({ at: schema.turns.occurredAt, to: schema.conversations.partyId })
      .from(schema.turns)
      .innerJoin(
        schema.conversations,
        and(
          eq(schema.conversations.businessId, schema.turns.businessId),
          eq(schema.conversations.id, schema.turns.conversationId),
        ),
      )
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, sent.turnId)));
    if (turn?.to === landlordPartyId && (!latest || turn.at > latest)) latest = turn.at;
  }
  return latest;
}

/** The repairs a landlord has been sent a price for and not booked, the newest first. */
export async function repairsAwaitingLandlord(
  scope: BusinessScope,
  landlordPartyId: string,
  now: Date,
  options: { answering?: readonly string[] } = {},
): Promise<RepairAwaitingLandlord[]> {
  const rows = await scope.tx
    .select({
      jobId: jobs.id,
      quoteId: quotes.id,
      title: objectives.title,
      days: jobs.tenantDays,
      scopeVersion: jobs.scopeVersion,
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
  const candidates: {
    row: Omit<(typeof rows)[number], 'address' | 'postcode' | 'days' | 'scopeVersion'>;
    home: string;
    days: NonNullable<(typeof rows)[number]['days']>;
    standing: string | null;
  }[] = [];
  for (const { address, postcode, days, scopeVersion, ...row } of rows) {
    const version = await lastSentQuote(scope, row.quoteId);
    if (!version) continue;
    if (!(await repairLandlordStands(scope, row.jobId))) continue;
    // Listed for any price it was ever sent (`version`); chased only from the send of the standing
    // version's current link. The standing version is the latest approved one for the job's current
    // scope: a scope review advances the scope without un-approving the version, and that price is
    // then not what the landlord is asked to book. An approved reprice not yet sent, or a link
    // rotated and not yet sent, is no live chase, though the earlier price stays in history.
    const [approved] = await scope.tx
      .select({ id: quoteVersions.id })
      .from(quoteVersions)
      .where(
        and(
          eq(quoteVersions.businessId, scope.businessId),
          eq(quoteVersions.quoteId, row.quoteId),
          eq(quoteVersions.status, 'approved'),
          eq(quoteVersions.scopeVersion, scopeVersion),
        ),
      )
      .orderBy(desc(quoteVersions.versionNo))
      .limit(1);
    candidates.push({
      row,
      home: addressLine(address, postcode),
      days: days ?? [],
      standing: approved?.id ?? null,
    });
  }
  // The same holds the reminder and the quote page stand on (`quoteLinkStandingOf`): a quote waiting on
  // a which-job question or a desk scope hold is not live, whichever turn is being answered now.
  const held = await pendingQuoteInputs(
    scope,
    candidates.flatMap((c) => (c.standing ? [{ jobId: c.row.jobId, versionId: c.standing }] : [])),
    options,
  );
  for (const { row, home, days, standing } of candidates) {
    const sentAt =
      standing && !held.has(standing)
        ? await priceSentAt(scope, standing, landlordPartyId, { quoteId: row.quoteId })
        : null;
    const chased =
      !!standing &&
      !!sentAt &&
      now.getTime() - sentAt.getTime() <= LANDLORD_REMINDERS_OVER_MS &&
      (await loadPriceLock(scope, standing, now)).state !== 'lapsed';
    out.push({ ...row, home, days, chased });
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
  for (const { versionId } of waiting) {
    const sentAt = await priceSentAt(scope, versionId, landlordPartyId);
    if (!sentAt) continue;
    const at = nextMorningFollowUpDue(sentAt, firstFollowUpDue(sentAt, null)).getTime();
    if (at <= now.getTime()) due.push(at);
  }
  return due.length ? new Date(Math.min(...due)) : null;
}

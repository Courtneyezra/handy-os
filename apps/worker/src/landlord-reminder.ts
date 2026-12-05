/**
 * What a landlord hears beside their price: that their tenant has reported an emergency, at once, and
 * the reminders to a landlord who has not answered the price of a repair their tenant reported:
 * fixed words, WhatsApp inside their window and otherwise a text or an email. Nothing goes once the
 * landlord has written, paid or said stop, a person holds their thread, the price no longer stands,
 * or the reminder is long past its time. After the second, the call is Ben's (the Landlords page).
 */
import {
  conversationOf,
  customerInputSequence,
  customerWhatsappWindowEnds,
  sendMessage,
  sendResultOf,
  type GateDeps,
  sendInSlots,
  slotKey,
} from '@handy-os/comms';
import {
  greetingFirstName,
  LANDLORD_EMERGENCY_WORDS,
  LANDLORD_REMINDER_WORDS,
  quoteLinkSendKeys,
  systemActor,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { addressesOfParty, addressLine, liveTenanciesOf } from '@handy-os/identity';
import {
  customerWroteAfter,
  findQuoteLinkForJob,
  FOLLOW_UP_LATE_LIMIT_MS,
  FOLLOW_UP_WINDOW_MARGIN_MS,
  nextSociable,
  publicSiteOriginOf,
  quoteLink,
  BEFORE_BOOKING,
  quoteLinkStandingOf,
  quotePageStepsOf,
} from '@handy-os/quoting';
import { ukDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { LostQueueClaimError } from './claim';
import type { QueueWork } from './queue';

const { conversations, events, jobs, parties, turns } = schema;

const SENDER = { sender: 'system.quote_followup', approver: systemActor('quote_followup') } as const;

export async function sendLandlordReminder(
  db: Database,
  work: QueueWork<'landlord.price_reminder'>,
  now: Date,
  deps: { gate: GateDeps; publicSiteOrigin?: string },
): Promise<'sent' | 'not_due'> {
  if (!work.claim) throw new LostQueueClaimError();
  const claim = work.claim;
  const context = { businessId: work.businessId };
  const key = `landlord.price_reminder:${work.payload.versionId}:${work.payload.step}`;
  const due = await withBusiness(db, context, async (scope) => {
    await claim.assertCurrent(scope);
    // A retry after the send was put on the record only has the reminder left to record.
    const prior = await sendResultOf(scope, key);
    if (prior) {
      if (prior.outcome === 'sent') await record(scope, work.payload, prior.turnId, now);
      return null;
    }
    return reminderDue(scope, work.payload, now, deps.publicSiteOrigin);
  });
  if (!due) return 'not_due';
  const result = await sendMessage(
    db,
    context,
    { ...due, ...SENDER, jobId: work.payload.jobId, idempotencyKey: key },
    { ...deps.gate, now: () => now, assertCurrent: (scope: BusinessScope) => claim.assertCurrent(scope) },
  );
  if (result.outcome !== 'sent') return 'not_due';
  await withBusiness(db, context, (scope) => record(scope, work.payload, result.turnId, now));
  return 'sent';
}

async function record(
  scope: BusinessScope,
  { jobId, versionId, step }: QueueWork<'landlord.price_reminder'>['payload'],
  turnId: string,
  now: Date,
): Promise<void> {
  await appendEvent(scope, {
    type: 'quote.landlord_reminded',
    actor: SENDER.approver,
    subjectId: turnId,
    payload: { jobId, quoteVersionId: versionId, step },
    idempotencyKey: `quote.landlord_reminded:${turnId}`,
    occurredAt: now,
    jobId,
  });
}

async function reminderDue(
  scope: BusinessScope,
  { jobId, versionId, sentAt }: QueueWork<'landlord.price_reminder'>['payload'],
  now: Date,
  configuredOrigin: string | undefined,
) {
  const [job] = await scope.tx
    .select({
      closedAt: jobs.closedAt,
      stage: jobs.stage,
      landlordId: jobs.customerPartyId,
      tenantPartyId: jobs.tenantPartyId,
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job?.tenantPartyId || job.closedAt || !BEFORE_BOOKING.includes(job.stage)) return null;
  const standing = await quoteLinkStandingOf(scope, jobId, now);
  if (!['open', 'expired'].includes(standing.standing) || standing.versionId !== versionId) return null;
  if ((await quotePageStepsOf(scope, versionId)).names.has('paid')) return null;
  // The latest the reminder was meant to go; the queue may reach it after an outage.
  if (now.getTime() - Date.parse(sentAt) > 2 * 24 * 60 * 60_000 + FOLLOW_UP_LATE_LIMIT_MS) return null;
  if (nextSociable(now).getTime() !== now.getTime()) return null;

  let anchor: { seq: number; at: Date } | null = null;
  for (const key of quoteLinkSendKeys(versionId)) {
    const link = await sendResultOf(scope, key);
    if (link?.outcome !== 'sent') continue;
    const [recorded] = await scope.tx
      .select({ seq: events.seq })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.subjectId, link.turnId),
          eq(events.type, 'turn.recorded'),
        ),
      );
    if (recorded) anchor = { seq: recorded.seq, at: new Date(sentAt) };
  }
  if (!anchor || (await customerWroteAfter(scope, job.landlordId, anchor))) return null;
  const conversation = await conversationOf(scope, job.landlordId);
  if (conversation?.control === 'human' || conversation?.humanHoldsThread) return null;

  const link = await findQuoteLinkForJob(scope, jobId);
  const origin = await publicSiteOriginOf(scope, configuredOrigin);
  if (!link || !origin) return null;
  const [landlord] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, job.landlordId)));
  const slots = [greetingFirstName(landlord?.name ?? '') ?? 'there', quoteLink(link.token, origin)];
  const windowEnds = await customerWhatsappWindowEnds(scope, job.landlordId);
  const open = !!windowEnds && windowEnds.getTime() - now.getTime() >= FOLLOW_UP_WINDOW_MARGIN_MS;
  const hasPhone = (await addressesOfParty(scope, job.landlordId)).some((a) => a.kind === 'phone_e164');
  const channel = open ? ('whatsapp' as const) : hasPhone ? ('sms' as const) : ('email' as const);
  return {
    toPartyId: job.landlordId,
    channel,
    body: LANDLORD_REMINDER_WORDS.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => slots[Number(slot) - 1]!),
    ...(channel === 'email' ? { subject: 'Your quote' } : {}),
    preparedThrough: await customerInputSequence(scope, job.landlordId),
  };
}

/**
 * Queue the landlord's word of an emergency their tenant has just written about, once a conversation
 * a day. A tenant renting several homes, with no job saying which, is left to Ben's emergency card.
 */
export async function queueLandlordEmergencyNotice(
  scope: BusinessScope,
  turnId: string,
  at: Date,
): Promise<void> {
  const told = await emergencyAt(scope, turnId);
  if (!told) return;
  await enqueueJob(
    scope,
    {
      type: 'landlord.emergency_notice',
      payload: { turnId },
      dedupeKey: `landlord.emergency:${told.conversationId}:${ukDay(at)}`,
      runAt: at,
    },
    at,
  );
}

/** The one landlord and home an emergency written by this turn concerns, or null. */
async function emergencyAt(scope: BusinessScope, turnId: string) {
  const [turn] = await scope.tx
    .select({
      conversationId: turns.conversationId,
      channel: turns.channel,
      partyId: conversations.partyId,
      jobId: turns.jobId,
    })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  // Anyone can type a tenant's number into the web form.
  if (!turn || turn.channel === 'form') return null;
  const rented = await liveTenanciesOf(scope, turn.partyId);
  const [job] = turn.jobId
    ? await scope.tx
        .select({ propertyId: jobs.propertyId })
        .from(jobs)
        .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, turn.jobId)))
    : [];
  const here = job?.propertyId ? rented.filter((home) => home.propertyId === job.propertyId) : rented;
  return here.length === 1 ? { ...here[0]!, conversationId: turn.conversationId } : null;
}

const EMERGENCY_NOTICE_SLOTS = 5;

export async function sendLandlordEmergencyNotice(
  db: Database,
  work: QueueWork<'landlord.emergency_notice'>,
  now: Date,
  deps: { gate: GateDeps },
): Promise<'sent' | 'not_due'> {
  if (!work.claim) throw new LostQueueClaimError();
  const claim = work.claim;
  const context = { businessId: work.businessId };
  const due = await withBusiness(db, context, async (scope) => {
    await claim.assertCurrent(scope);
    const told = await emergencyAt(scope, work.payload.turnId);
    if (!told) return null;
    const [landlord] = await scope.tx
      .select({ name: parties.displayName })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, told.landlordPartyId)));
    const slots = [
      greetingFirstName(landlord?.name ?? '') ?? 'there',
      addressLine(told.address, told.postcode),
    ];
    const windowEnds = await customerWhatsappWindowEnds(scope, told.landlordPartyId);
    return {
      toPartyId: told.landlordPartyId,
      channel: windowEnds && windowEnds > now ? ('whatsapp' as const) : ('sms' as const),
      body: LANDLORD_EMERGENCY_WORDS.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => slots[Number(slot) - 1]!),
      preparedThrough: await customerInputSequence(scope, told.landlordPartyId),
    };
  });
  if (!due) return 'not_due';
  const outcome = await sendInSlots(EMERGENCY_NOTICE_SLOTS, (slot) =>
    sendMessage(
      db,
      context,
      {
        ...due,
        sender: 'system.notification',
        approver: systemActor('notification'),
        idempotencyKey: slotKey(`landlord.emergency:${work.payload.turnId}`, slot),
      },
      { ...deps.gate, now: () => now, assertCurrent: (scope: BusinessScope) => claim.assertCurrent(scope) },
    ),
  );
  if (outcome === 'retry' || outcome === 'exhausted')
    throw new Error(`the landlord emergency notice has not gone (${outcome})`);
  return outcome === 'sent' ? 'sent' : 'not_due';
}

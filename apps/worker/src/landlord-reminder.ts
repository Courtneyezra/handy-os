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
  queueMaxAttempts,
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
import { addressLine, liveTenanciesOf } from '@handy-os/identity';
import { assertLinkStillTheirs, landlordLinkMessage, StaleLinkError } from '@handy-os/orchestration';
import {
  customerWroteAfter,
  LANDLORD_REMINDERS_OVER_MS,
  nextSociable,
  BEFORE_BOOKING,
  quoteLinkStandingOf,
  quotePageStepsOf,
  quoteSendIdentity,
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
  // Named after the send it is timed from, so a replacement sent to the landlord has steps of its own.
  const key = `landlord.price_reminder:${work.payload.versionId}:${work.payload.anchorTurnId ? `${work.payload.anchorTurnId}:` : ''}${work.payload.step}`;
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
  const { linkToken, ...message } = due;
  let result: Awaited<ReturnType<typeof sendMessage>>;
  try {
    result = await sendMessage(
      db,
      context,
      { ...message, ...SENDER, jobId: work.payload.jobId, idempotencyKey: key },
      {
        ...deps.gate,
        now: () => now,
        assertCurrent: async (scope: BusinessScope) => {
          await claim.assertCurrent(scope);
          // The send this step was timed from and the link it carries are read again where the
          // message goes: a replacement sent to the landlord since the first read supersedes the step.
          const again = await reminderDue(scope, work.payload, now, deps.publicSiteOrigin);
          if (!again || again.linkToken !== linkToken) throw new StaleLinkError();
          await assertLinkStillTheirs(scope, work.payload.jobId, message.toPartyId, linkToken);
        },
      },
    );
  } catch (error) {
    if (error instanceof StaleLinkError) return 'not_due';
    throw error;
  }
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
  { jobId, versionId, anchorTurnId, sentAt }: QueueWork<'landlord.price_reminder'>['payload'],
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
  if (nextSociable(now).getTime() !== now.getTime()) return null;

  let anchor: { seq: number; at: Date; turnId: string; turnAt: Date | null } | null = null;
  // Only a send of the link as it stands anchors the step: once the link has been replaced, the
  // retired link's send is not the one this reminder would carry, and until the replacement has gone
  // there is no anchor at all.
  const [version] = await scope.tx
    .select({ quoteId: schema.quoteVersions.quoteId })
    .from(schema.quoteVersions)
    .where(
      and(eq(schema.quoteVersions.businessId, scope.businessId), eq(schema.quoteVersions.id, versionId)),
    );
  if (!version) return null;
  const identity = await quoteSendIdentity(scope, version.quoteId, versionId);
  for (const key of quoteLinkSendKeys(identity)) {
    const link = await sendResultOf(scope, key);
    if (link?.outcome !== 'sent') continue;
    const [recorded] = await scope.tx
      .select({ seq: events.seq, at: events.occurredAt, to: events.partyId })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.subjectId, link.turnId),
          eq(events.type, 'turn.recorded'),
        ),
      );
    // The latest qualifying send is the anchor, with its own sequence and time: a reply after an
    // earlier send of the same version is not one after the replacement.
    // Only a send to the landlord anchors it: a replacement sent to another holder is theirs to answer.
    if (recorded?.to !== job.landlordId) continue;
    if (anchor && recorded.seq <= anchor.seq) continue;
    const [sentTurn] = await scope.tx
      .select({ at: turns.occurredAt })
      .from(turns)
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, link.turnId)));
    anchor = { seq: recorded.seq, at: recorded.at, turnId: link.turnId, turnAt: sentTurn?.at ?? null };
  }
  // The latest the reminder was meant to go, from that same send; the queue may reach it after an outage.
  if (!anchor || now.getTime() - anchor.at.getTime() > LANDLORD_REMINDERS_OVER_MS) return null;
  // A step timed from an earlier send gives way to the latest one's own steps.
  if (anchorTurnId && anchor.turnId !== anchorTurnId) return null;
  // A step queued before steps named their send carries only when that send went: it belongs to the
  // latest send only if the times agree, otherwise a later send has superseded it.
  if (!anchorTurnId && anchor.turnAt?.getTime() !== new Date(sentAt).getTime()) return null;
  if (await customerWroteAfter(scope, job.landlordId, anchor)) return null;
  const conversation = await conversationOf(scope, job.landlordId);
  if (conversation?.control === 'human' || conversation?.humanHoldsThread) return null;

  return landlordLinkMessage(
    scope,
    { jobId, landlordPartyId: job.landlordId, words: LANDLORD_REMINDER_WORDS, subject: 'Your quote' },
    now,
    configuredOrigin,
  );
}

/**
 * Queue the landlord's word of an emergency their tenant has just written about, once a conversation
 * a day. For a tenant renting several homes, with no job saying which, no landlord is told: Ben has
 * the desk's note of the emergency.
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

/** How many keyed tries the emergency notice can take: one for each try of its job. */
const EMERGENCY_NOTICE_SLOTS = queueMaxAttempts('landlord.emergency_notice');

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
  const outcome = await sendInSlots(
    EMERGENCY_NOTICE_SLOTS,
    (slot) =>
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
    { everyTry: true },
  );
  if (outcome === 'retry' || outcome === 'exhausted')
    throw new Error(`the landlord emergency notice has not gone (${outcome})`);
  return outcome === 'sent' ? 'sent' : 'not_due';
}

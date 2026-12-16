/**
 * Fixed words that take the quote link to the landlord who pays for a tenant's repair: WhatsApp
 * inside their window and otherwise a text or an email. Among them the word that the work is
 * finished: only the landlord can confirm it, and the invoice, the balance and the handyman's pay
 * wait for that.
 */
import {
  customerInputSequence,
  customerWhatsappWindowEnds,
  sendInSlots,
  sendMessage,
  slotKey,
  type GateDeps,
} from '@handy-os/comms';
import {
  FINISHED_NOTICE_KEY,
  greetingFirstName,
  LANDLORD_BOOKED_WORDS,
  LANDLORD_FINISHED_WORDS,
  LANDLORD_AGREEMENT,
  LANDLORD_PLAN_WORDS,
  LANDLORD_TERMS_NOTICE_DAYS,
  queueMaxAttempts,
  systemActor,
  type LandlordPlanNotice,
  type QueueJobType,
} from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { addressesOfParty, repairAuthority, repairAuthorityForSend } from '@handy-os/identity';
import {
  blockFinishedNotice,
  handOffGeneration,
  isRepairJob,
  openRepair,
  repairActorOf,
  repairRecordOf,
} from '@handy-os/desk';
import { owedCharge, planCharges } from '@handy-os/money';
import {
  findQuoteLinkForJob,
  FOLLOW_UP_WINDOW_MARGIN_MS,
  publicSiteOriginOf,
  quoteLink,
} from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';

const { jobs, jobCompletions, landlordPlans, landlords, parties } = schema;

/**
 * The job's quote link for a recipient, or null when the repair's link now belongs to someone else:
 * after a hand-off the link is the successor's, and the payer is never sent it. The record is read
 * under a share lock, so the holder and the token come from one state.
 */
async function linkForRecipient(scope: BusinessScope, jobId: string, partyId: string) {
  const holder = (await repairRecordOf(scope, jobId, 'share'))?.signOffPartyId;
  if (holder && holder !== partyId) return null;
  return findQuoteLinkForJob(scope, jobId);
}

/** A message was prepared with a link that no longer belongs to its recipient. */
export class StaleLinkError extends Error {
  constructor() {
    super('the repair link in this message is no longer its recipient’s');
    this.name = 'StaleLinkError';
  }
}

/**
 * Checked inside a send's own transaction: `token` is still the job's link and still the
 * recipient's, with the transfer held against a hand-off until the send commits. Throws
 * `StaleLinkError` otherwise.
 */
export async function assertLinkStillTheirs(
  scope: BusinessScope,
  jobId: string,
  partyId: string,
  token: string,
): Promise<void> {
  if (
    !(await linkForRecipient(scope, jobId, partyId)) ||
    (await findQuoteLinkForJob(scope, jobId))?.token !== token
  )
    throw new StaleLinkError();
}

/**
 * The message, ready for the gate, with `{{1}}` the landlord's first name and `{{2}}` their link; null
 * when the job has no link or the site no address.
 */
export async function landlordLinkMessage(
  scope: BusinessScope,
  input: { jobId: string; landlordPartyId: string; words: string; subject: string },
  now: Date,
  configuredOrigin: string | undefined,
) {
  const link = await linkForRecipient(scope, input.jobId, input.landlordPartyId);
  const origin = await publicSiteOriginOf(scope, configuredOrigin);
  if (!link || !origin) return null;
  const [landlord] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, input.landlordPartyId)));
  return {
    ...(await toLandlord(
      scope,
      {
        ...input,
        slots: [greetingFirstName(landlord?.name ?? '') ?? 'there', quoteLink(link.token, origin)],
      },
      now,
    )),
    linkToken: link.token,
  };
}

/** Fixed words to a landlord on the channel that can carry them, filled from `slots`. */
export async function toLandlord(
  scope: BusinessScope,
  input: { landlordPartyId: string; words: string; subject: string; slots: readonly string[] },
  now: Date,
) {
  const windowEnds = await customerWhatsappWindowEnds(scope, input.landlordPartyId);
  const open = !!windowEnds && windowEnds.getTime() - now.getTime() >= FOLLOW_UP_WINDOW_MARGIN_MS;
  const hasPhone = (await addressesOfParty(scope, input.landlordPartyId)).some(
    (a) => a.kind === 'phone_e164',
  );
  const channel = open ? ('whatsapp' as const) : hasPhone ? ('sms' as const) : ('email' as const);
  return {
    toPartyId: input.landlordPartyId,
    channel,
    body: input.words.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => input.slots[Number(slot) - 1]!),
    ...(channel === 'email' ? { subject: input.subject } : {}),
    preparedThrough: await customerInputSequence(scope, input.landlordPartyId),
  };
}

/** A message `job` sends, with a key for each try that job is given. */
export async function sendToLandlord(
  db: Database,
  context: BusinessContext,
  { linkToken, ...message }: Awaited<ReturnType<typeof toLandlord>> & { jobId?: string; linkToken?: string },
  key: string,
  job: QueueJobType,
  deps: GateDeps,
): Promise<'sent' | 'not_due'> {
  let outcome: Awaited<ReturnType<typeof sendInSlots>>;
  try {
    outcome = await sendInSlots(
      queueMaxAttempts(job),
      (slot) =>
        sendMessage(
          db,
          context,
          {
            ...message,
            sender: 'system.notification',
            approver: systemActor('notification'),
            idempotencyKey: slotKey(key, slot),
          },
          {
            ...deps,
            assertCurrent: async (scope) => {
              await deps.assertCurrent?.(scope);
              if (linkToken && message.jobId)
                await assertLinkStillTheirs(scope, message.jobId, message.toPartyId, linkToken);
            },
          },
        ),
      { everyTry: true },
    );
  } catch (error) {
    if (error instanceof StaleLinkError) return 'not_due';
    throw error;
  }
  if (outcome === 'retry' || outcome === 'exhausted')
    throw new Error(`the landlord has not been told of their plan (${outcome})`);
  return outcome === 'sent' ? 'sent' : 'not_due';
}

/**
 * A message about a landlord's plan, with the way to their homes page. One that is no longer true by
 * the time it would go (the payment has arrived, the plan is over) is not sent.
 */
export async function sendLandlordPlanNotice(
  db: Database,
  context: BusinessContext,
  input: { planId: string; notice: LandlordPlanNotice; key: string },
  deps: GateDeps & { publicSiteOrigin?: string },
): Promise<'sent' | 'not_due'> {
  const now = deps.now?.() ?? new Date();
  const message = await withBusiness(db, context, async (scope) => {
    const [found] = await scope.tx
      .select({
        status: landlordPlans.status,
        endsOn: landlordPlans.endsOn,
        agreementVersion: landlordPlans.agreementVersion,
        partyId: landlords.partyId,
        name: parties.displayName,
        erasedAt: parties.erasedAt,
      })
      .from(landlordPlans)
      .innerJoin(
        landlords,
        and(eq(landlords.businessId, landlordPlans.businessId), eq(landlords.id, landlordPlans.landlordId)),
      )
      .innerJoin(
        parties,
        and(eq(parties.businessId, landlords.businessId), eq(parties.id, landlords.partyId)),
      )
      .where(and(eq(landlordPlans.businessId, scope.businessId), eq(landlordPlans.id, input.planId)));
    if (!found || found.erasedAt) return null;
    if (input.notice === 'reminder' && (found.status !== 'active' || found.endsOn)) return null;
    if (
      input.notice === 'terms_change' &&
      (found.status !== 'active' || found.endsOn || found.agreementVersion >= LANDLORD_AGREEMENT.version)
    )
      return null;
    if (input.notice === 'payment_failed' || input.notice === 'payment_gave_up') {
      const owed = owedCharge(await planCharges(scope, input.planId));
      if (!owed || (owed.status !== 'failed' && owed.declines === 0)) return null;
    }
    const origin = await publicSiteOriginOf(scope, deps.publicSiteOrigin);
    // Thrown, not skipped: these tell a landlord of money and how to leave.
    if (!origin) throw new Error('there is no address for the landlord to open their page at');
    return toLandlord(
      scope,
      {
        landlordPartyId: found.partyId,
        words: LANDLORD_PLAN_WORDS[input.notice],
        subject: 'Your Handy Services landlord plan',
        slots: [
          greetingFirstName(found.name ?? '') ?? 'there',
          `${origin.replace(/\/+$/, '')}/my-homes/plan`,
          // The new terms start a full notice period after today; a later send only lengthens it.
          new Date(now.getTime() + LANDLORD_TERMS_NOTICE_DAYS * 86_400_000).toLocaleDateString('en-GB', {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
            timeZone: 'Europe/London',
          }),
        ],
      },
      now,
    );
  });
  if (!message) return 'not_due';
  return sendToLandlord(
    db,
    context,
    message,
    `landlord_plan.${input.notice}:${input.key}`,
    'landlord_plan.notice',
    deps,
  );
}

/** Tell a landlord straight away that a repair was booked within their limit. */
export async function sendLandlordBookedNotice(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; depositPence: number },
  deps: GateDeps & { publicSiteOrigin?: string },
): Promise<'sent' | 'not_due'> {
  const now = deps.now?.() ?? new Date();
  const message = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({ landlordPartyId: jobs.customerPartyId, closedAt: jobs.closedAt })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
    if (!job || job.closedAt) return null;
    const link = await linkForRecipient(scope, input.jobId, job.landlordPartyId);
    const origin = await publicSiteOriginOf(scope, deps.publicSiteOrigin);
    // The payer is not told of a booking through a link that is the successor's now.
    if (!link && (await repairRecordOf(scope, input.jobId))?.signOffPartyId) return null;
    if (!link || !origin) throw new Error('the landlord has no link to the repair booked for them');
    const [landlord] = await scope.tx
      .select({ name: parties.displayName })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, job.landlordPartyId)));
    const message = await toLandlord(
      scope,
      {
        landlordPartyId: job.landlordPartyId,
        words: LANDLORD_BOOKED_WORDS,
        subject: 'Your repair is booked',
        slots: [
          greetingFirstName(landlord?.name ?? '') ?? 'there',
          quoteLink(link.token, origin),
          `£${(input.depositPence / 100).toFixed(2)}`,
        ],
      },
      now,
    );
    return { ...message, jobId: input.jobId, linkToken: link.token };
  });
  if (!message) return 'not_due';
  return sendToLandlord(
    db,
    context,
    message,
    `landlord_plan.booked:${input.jobId}`,
    'landlord_plan.booked_notice',
    deps,
  );
}

/** How many keyed tries the word that the work is finished can take: one for each try of its job. */
const FINISHED_SLOTS = queueMaxAttempts('landlord.finished_notice');

/** Thrown inside the gate's transport guard when the recipient may no longer see the evidence. */
class FinishedNoticeRevokedError extends Error {
  constructor() {
    super('the recipient of the finished-work notice may no longer see the evidence');
    this.name = 'FinishedNoticeRevokedError';
  }
}

export async function sendLandlordFinishedNotice(
  db: Database,
  context: BusinessContext,
  jobId: string,
  deps: GateDeps & { publicSiteOrigin?: string },
): Promise<'sent' | 'not_due'> {
  const now = deps.now?.() ?? new Date();
  const notifier = systemActor('notification');
  const due = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({
        closedAt: jobs.closedAt,
        payerPartyId: jobs.customerPartyId,
        tenantPartyId: jobs.tenantPartyId,
        confirmedAt: jobCompletions.customerSignedAt,
      })
      .from(jobs)
      .innerJoin(
        jobCompletions,
        and(eq(jobCompletions.businessId, jobs.businessId), eq(jobCompletions.jobId, jobs.id)),
      )
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
    if (!job || job.closedAt || job.confirmedAt) return null;
    if (!job.tenantPartyId && !(await isRepairJob(scope, jobId))) return null;
    const record = await openRepair(scope, jobId, notifier);
    // The person who holds the sign-off: the one the desk handed it to, else the recorded payer.
    const recipient = (await repairActorOf(scope, jobId)) ?? job.payerPartyId;
    // The link opens the photos and the sign-off, so it goes only to someone who may see them now:
    // a manager whose access has ended is no longer one, whoever still pays. The sign-off is the
    // desk's until a person who may give it holds it.
    if (!(await repairAuthority(scope, recipient, jobId, 'see_evidence')).allowed) {
      await blockFinishedNotice(scope, { jobId, recipientPartyId: recipient, by: notifier });
      return null;
    }
    const message = await landlordLinkMessage(
      scope,
      {
        jobId,
        landlordPartyId: recipient,
        words: LANDLORD_FINISHED_WORDS,
        subject: 'Your repair is finished',
      },
      now,
      deps.publicSiteOrigin,
    );
    // Thrown, not skipped: without this message nobody asks the landlord to confirm.
    if (!message) throw new Error('the landlord has no link to confirm the finished work on');
    const { linkToken, ...rest } = message;
    return { ...rest, linkToken, recipient, generation: await handOffGeneration(scope, record.id) };
  });
  if (!due) return 'not_due';
  const { recipient, generation, linkToken, ...message } = due;
  // A repair never handed on keeps the key its sends always had, so those made before this change are
  // still recognised; each transfer after that has keys of its own, even back to the same person.
  const noticeKey = generation
    ? `${FINISHED_NOTICE_KEY}${jobId}:${generation}`
    : `${FINISHED_NOTICE_KEY}${jobId}`;
  let outcome: Awaited<ReturnType<typeof sendInSlots>>;
  try {
    outcome = await sendInSlots(
      FINISHED_SLOTS,
      (slot) =>
        sendMessage(
          db,
          context,
          {
            ...message,
            jobId,
            sender: 'system.notification',
            approver: notifier,
            idempotencyKey: slotKey(noticeKey, slot),
          },
          {
            ...deps,
            // Read again inside the send's own transaction, so a revocation that lands after the
            // message was prepared still stops the initial send and any immediate fallback.
            assertCurrent: async (scope) => {
              await deps.assertCurrent?.(scope);
              // The transfer, recipient and link this notice was prepared for, held against a
              // hand-off until the attempt commits; any other is a stale attempt that sends nothing.
              const record = await repairRecordOf(scope, jobId, 'share');
              if (
                !record ||
                (await handOffGeneration(scope, record.id)) !== generation ||
                (await repairActorOf(scope, jobId)) !== recipient
              )
                throw new StaleLinkError();
              await assertLinkStillTheirs(scope, jobId, recipient, linkToken);
              if (!(await repairAuthorityForSend(scope, recipient, jobId, 'see_evidence')).allowed)
                throw new FinishedNoticeRevokedError();
            },
          },
        ),
      { everyTry: true },
    );
  } catch (error) {
    if (error instanceof StaleLinkError) return 'not_due';
    if (!(error instanceof FinishedNoticeRevokedError)) throw error;
    await withBusiness(db, context, (scope) =>
      blockFinishedNotice(scope, { jobId, recipientPartyId: recipient, generation, by: notifier }),
    );
    return 'not_due';
  }
  if (outcome === 'retry' || outcome === 'exhausted')
    throw new Error(`the landlord has not been told the work is finished (${outcome})`);
  return outcome === 'sent' ? 'sent' : 'not_due';
}

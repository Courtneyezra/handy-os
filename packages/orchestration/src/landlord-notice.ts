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
  greetingFirstName,
  LANDLORD_BOOKED_WORDS,
  LANDLORD_FINISHED_WORDS,
  LANDLORD_AGREEMENT,
  LANDLORD_PLAN_WORDS,
  LANDLORD_PLAN_RECAP_WORDS,
  landlordRecapPath,
  LANDLORD_TERMS_NOTICE_DAYS,
  queueMaxAttempts,
  systemActor,
  type LandlordPlanNotice,
  type QueueJobType,
} from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { daysAfter, planPeriodStart } from '@handy-os/domain';
import { addressesOfParty } from '@handy-os/identity';
import { owedCharge, planCharges } from '@handy-os/money';
import {
  findQuoteLinkForJob,
  FOLLOW_UP_WINDOW_MARGIN_MS,
  publicSiteOriginOf,
  quoteLink,
} from '@handy-os/quoting';
import { ukInstant } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { issueLandlordRecap } from './landlord-recap-link';

const { jobs, jobCompletions, landlordPlans, landlords, parties } = schema;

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
  const link = await findQuoteLinkForJob(scope, input.jobId);
  const origin = await publicSiteOriginOf(scope, configuredOrigin);
  if (!link || !origin) return null;
  const [landlord] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, input.landlordPartyId)));
  return toLandlord(
    scope,
    { ...input, slots: [greetingFirstName(landlord?.name ?? '') ?? 'there', quoteLink(link.token, origin)] },
    now,
  );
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
  message: Awaited<ReturnType<typeof toLandlord>> & { jobId?: string },
  key: string,
  job: QueueJobType,
  deps: GateDeps,
): Promise<'sent' | 'not_due'> {
  const outcome = await sendInSlots(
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
        deps,
      ),
    { everyTry: true },
  );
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
        joinedOn: landlordPlans.joinedOn,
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
    const monthText = input.key.startsWith(`${input.planId}:`)
      ? input.key.slice(input.planId.length + 1)
      : '';
    const month = /^\d+$/.test(monthText) ? Number(monthText) : -1;
    const annual = input.notice === 'reminder' && month >= 11 && (month - 11) % 12 === 0;
    const recap =
      annual && found.joinedOn
        ? await issueLandlordRecap(scope, {
            planId: input.planId,
            from: ukInstant(
              month === 11 ? found.joinedOn : daysAfter(planPeriodStart(found.joinedOn, month - 12), -7),
              '00:00',
            ),
            until: ukInstant(daysAfter(planPeriodStart(found.joinedOn, month), -7), '00:00'),
            now,
          })
        : null;
    return toLandlord(
      scope,
      {
        landlordPartyId: found.partyId,
        words: recap ? LANDLORD_PLAN_RECAP_WORDS : LANDLORD_PLAN_WORDS[input.notice],
        subject: 'Your Handy Services landlord plan',
        slots: [
          greetingFirstName(found.name ?? '') ?? 'there',
          recap
            ? `${origin.replace(/\/+$/, '')}${landlordRecapPath(recap.token)}`
            : `${origin.replace(/\/+$/, '')}/my-homes/plan`,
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
    const link = await findQuoteLinkForJob(scope, input.jobId);
    const origin = await publicSiteOriginOf(scope, deps.publicSiteOrigin);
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
    return { ...message, jobId: input.jobId };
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

export async function sendLandlordFinishedNotice(
  db: Database,
  context: BusinessContext,
  jobId: string,
  deps: GateDeps & { publicSiteOrigin?: string },
): Promise<'sent' | 'not_due'> {
  const now = deps.now?.() ?? new Date();
  const due = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({
        closedAt: jobs.closedAt,
        landlordPartyId: jobs.customerPartyId,
        tenantPartyId: jobs.tenantPartyId,
        confirmedAt: jobCompletions.customerSignedAt,
      })
      .from(jobs)
      .innerJoin(
        jobCompletions,
        and(eq(jobCompletions.businessId, jobs.businessId), eq(jobCompletions.jobId, jobs.id)),
      )
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
    if (!job?.tenantPartyId || job.closedAt || job.confirmedAt) return null;
    const message = await landlordLinkMessage(
      scope,
      {
        jobId,
        landlordPartyId: job.landlordPartyId,
        words: LANDLORD_FINISHED_WORDS,
        subject: 'Your repair is finished',
      },
      now,
      deps.publicSiteOrigin,
    );
    // Thrown, not skipped: without this message nobody asks the landlord to confirm.
    if (!message) throw new Error('the landlord has no link to confirm the finished work on');
    return message;
  });
  if (!due) return 'not_due';
  const outcome = await sendInSlots(
    FINISHED_SLOTS,
    (slot) =>
      sendMessage(
        db,
        context,
        {
          ...due,
          jobId,
          sender: 'system.notification',
          approver: systemActor('notification'),
          idempotencyKey: slotKey(`landlord.finished:${jobId}`, slot),
        },
        deps,
      ),
    { everyTry: true },
  );
  if (outcome === 'retry' || outcome === 'exhausted')
    throw new Error(`the landlord has not been told the work is finished (${outcome})`);
  return outcome === 'sent' ? 'sent' : 'not_due';
}

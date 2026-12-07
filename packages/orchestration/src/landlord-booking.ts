/**
 * Booking a tenant's repair without asking its landlord, where the price is within the limit they set
 * on their plan: the first day any suitable handyman can start is taken, and the deposit from the
 * saved card. The day is one the tenant gave, and the booking follows the price to the landlord, so
 * anything that stops it leaves them the price to answer as before. An emergency takes the first free
 * handyman and waits for neither.
 *
 * It takes the same steps as the quote page's instant route and the payment webhook, at the standard
 * price: a tenant's repair offers no date tiers.
 */
import { systemActor, type Actor, type JobStage } from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { EMERGENCY_NOTE_PREFIX, LEAD_FLAG_FACT } from '@handy-os/agents';
import { clearPaymentFailed, transitionJobStage } from '@handy-os/desk';
import {
  cancelCheckout,
  openCheckout,
  owedCharge,
  planCharges,
  planOfLandlord,
  pricedLinesOfQuote,
  recordPaymentRequested,
  settleCheckout,
  type PlanMoney,
} from '@handy-os/money';
import {
  customerContribution,
  instantPriceOf,
  createQuoteLink,
  loadPriceLock,
  loadQuoteVersion,
  QuoteEconomicsError,
  recordCheckoutEconomics,
} from '@handy-os/quoting';
import { and, eq, gte, inArray, or, sql } from 'drizzle-orm';
import {
  attachClaimCheckout,
  closeInstantCheckout,
  instantBookingPaid,
  instantDays,
  PicksBookRefusal,
  startInstantBooking,
} from './picks';

const { checkouts, conversations, events, exceptions, jobs, landlordPlanHomes, landlords, quoteVersions } =
  schema;

const BOOKER: Actor = systemActor('landlord_plan');

/** How long the day is held while the card is charged. */
const HOLD_MINUTES = 30;
/** How long before a job opened the tenant's emergency may have reached us and still be about it. */
const EMERGENCY_BEFORE_JOB_MS = 24 * 60 * 60_000;

const UNBOOKED: readonly JobStage[] = ['enquiry', 'scoping', 'chat_scoping', 'quoted'];

export type LandlordBooking = 'booked' | 'declined' | 'waiting' | 'not_due';

/**
 * Whether the tenant wrote of an emergency this repair answers. An urgent reading alone no longer
 * opens a card for Ben, so the desk's note of an emergency on the job's or the tenant's case file
 * (words that start with `EMERGENCY_NOTE_PREFIX`) is the record; a card an earlier version raised counts too.
 */
async function isEmergency(
  scope: BusinessScope,
  job: { id: string; tenantPartyId: string; createdAt: Date },
): Promise<boolean> {
  const theirs = await scope.tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.partyId, job.tenantPartyId)));
  const since = new Date(job.createdAt.getTime() - EMERGENCY_BEFORE_JOB_MS);
  // A which-job emergency is noted on the tenant's file before any job is set on it, so the tenant's
  // own files count too, bounded by when the note was written (each fact keeps its time), not by
  // when the file was last saved: every save moves that. The job's own file needs no bound.
  const [noted] = await scope.tx
    .select({ id: schema.caseFiles.id })
    .from(schema.caseFiles)
    .where(
      and(
        eq(schema.caseFiles.businessId, scope.businessId),
        or(eq(schema.caseFiles.jobId, job.id), eq(schema.caseFiles.partyId, job.tenantPartyId)),
        sql`exists (select 1 from jsonb_array_elements(${schema.caseFiles.record} -> 'facts') f
          where f ->> 'key' = ${LEAD_FLAG_FACT}
            and starts_with(f ->> 'value', ${EMERGENCY_NOTE_PREFIX})
            and (${schema.caseFiles.jobId} = ${job.id}
              or (f ->> 'at')::timestamptz >= ${since.toISOString()}::timestamptz))`,
      ),
    )
    .limit(1);
  if (noted) return true;
  const [card] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.kind, 'escalation'),
        sql`${exceptions.context} -> 'escalations' ? 'urgent'`,
        or(
          eq(exceptions.jobId, job.id),
          theirs.length
            ? and(
                inArray(
                  exceptions.conversationId,
                  theirs.map((row) => row.id),
                ),
                gte(exceptions.raisedAt, since),
              )
            : undefined,
        ),
      ),
    )
    .limit(1);
  return card !== undefined;
}

/** Whether this checkout is one booking within a limit opened, rather than the customer. */
async function openedByBooker(scope: BusinessScope, checkoutId: string): Promise<boolean> {
  const [opened] = await scope.tx
    .select({ actor: events.actor })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, checkoutId),
        eq(events.type, 'checkout.opened'),
      ),
    );
  return opened?.actor === BOOKER;
}

/** The checkout an earlier try at this booking left open, so that retaking it charges once. */
async function ownOpenCheckout(scope: BusinessScope, jobId: string) {
  const open = await scope.tx
    .select()
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.jobId, jobId),
        eq(checkouts.status, 'open'),
      ),
    );
  for (const checkout of open)
    if (await openedByBooker(scope, checkout.id)) return { checkout, others: false };
  return { checkout: null, others: open.length > 0 };
}

/** The landlord's saved card and the checkout to charge it for, or null when they are to be asked. */
async function prepare(scope: BusinessScope, input: { jobId: string; versionId: string }, now: Date) {
  const [job] = await scope.tx
    .select()
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
    .for('update');
  if (!job?.tenantPartyId || !job.propertyId || job.closedAt || !UNBOOKED.includes(job.stage)) return null;
  const [landlord] = await scope.tx
    .select({ id: landlords.id })
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, job.customerPartyId)));
  const plan = landlord ? await planOfLandlord(scope, landlord.id) : null;
  if (plan?.status !== 'active' || !plan.cardCustomer || !plan.cardMethod) return null;
  const owed = owedCharge(await planCharges(scope, plan.id));
  if (owed && (owed.status === 'failed' || owed.declines > 0)) return null;
  const [home] = await scope.tx
    .select({ id: landlordPlanHomes.id })
    .from(landlordPlanHomes)
    .where(
      and(
        eq(landlordPlanHomes.businessId, scope.businessId),
        eq(landlordPlanHomes.planId, plan.id),
        eq(landlordPlanHomes.propertyId, job.propertyId),
        sql`${landlordPlanHomes.removedAt} is null`,
      ),
    );
  if (!home) return null;

  const card = { customerRef: plan.cardCustomer, methodRef: plan.cardMethod };
  const earlier = await ownOpenCheckout(scope, job.id);
  if (earlier.checkout)
    return earlier.checkout.providerReference ? null : { card, checkout: earlier.checkout };
  if (earlier.others) return null;

  const [standing] = await scope.tx
    .select({ status: quoteVersions.status })
    .from(quoteVersions)
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, input.versionId)));
  if (standing?.status !== 'approved') return null;
  const emergency = await isEmergency(scope, { ...job, tenantPartyId: job.tenantPartyId });
  if (!emergency && !job.tenantDays?.length) return null;
  const version = await loadQuoteVersion(scope, input.versionId);
  if (!version || version.jobId !== job.id) return null;
  const kept = version.lines.filter((line) => line.status !== 'declined');
  const lines = pricedLinesOfQuote(kept);
  const total = lines.reduce((sum, line) => sum + line.grossPence, 0);
  const limit = emergency
    ? Math.max(plan.emergencyLimitPence, plan.spendingLimitPence)
    : plan.spendingLimitPence;
  if (total > limit) return null;
  if (!(await instantPriceOf(scope, job.id)).instant) return null;
  // Read only: the landlord's price lock starts when they open the price, not when we try to book it.
  const lock = await loadPriceLock(scope, version.id, now);
  if (lock.state === 'lapsed') return null;
  const places = (await instantDays(scope, job.id, now, emergency)).flatMap(({ day, slots }) =>
    slots.map((slot) => ({ day, slot })),
  );
  if (!places.length) return null;
  const economics = await customerContribution(
    scope,
    version,
    kept.map((line) => line.lineKey),
    lines,
    { paymentOption: 'deposit_then_balance' },
  );
  const until = new Date(
    Math.min(now.getTime() + HOLD_MINUTES * 60_000, lock.lockedUntil?.getTime() ?? Infinity),
  );
  let claimId: string | null = null;
  for (const place of places) {
    try {
      const claim = await startInstantBooking(
        scope,
        {
          jobId: job.id,
          ...place,
          anyDay: emergency,
          by: BOOKER,
          holdMinutes: (until.getTime() - now.getTime()) / 60_000,
        },
        now,
      );
      claimId = claim.claimId;
      break;
    } catch (error) {
      if (!(error instanceof PicksBookRefusal) || error.refusal !== 'slot_unavailable') throw error;
    }
  }
  if (!claimId) return null;
  const { checkout } = await openCheckout(
    scope,
    {
      jobId: job.id,
      quoteVersionId: version.id,
      lines,
      bookingId: null,
      paymentOption: 'deposit_then_balance',
      expiresAt: until,
      by: BOOKER,
      terms: economics.terms,
    },
    now,
  );
  await attachClaimCheckout(scope, { claimId, checkoutId: checkout.id, by: BOOKER }, now);
  await recordCheckoutEconomics(scope, {
    versionId: version.id,
    jobId: job.id,
    checkoutId: checkout.id,
    basis: economics.basis,
    by: BOOKER,
  });
  return { card, checkout };
}

/** Safe to repeat: a try cut short charges the same checkout, which the provider takes once. */
export async function bookWithinLandlordLimit(
  money: PlanMoney,
  input: { jobId: string; versionId: string },
  now: Date,
): Promise<LandlordBooking> {
  const cards = money.provider.cards;
  if (!cards) return 'not_due';
  let ready: Awaited<ReturnType<typeof prepare>>;
  try {
    ready = await withBusiness(money.db, money.context, (scope) => prepare(scope, input, now));
  } catch (error) {
    // A price that no longer covers its costs is not booked for anyone: the landlord is left to answer.
    if (error instanceof QuoteEconomicsError) return 'not_due';
    throw error;
  }
  if (!ready) return 'not_due';
  const { checkout, card } = ready;
  const result = await cards.charge({
    idempotencyKey: `landlord-booking:${checkout.id}`,
    businessId: money.context.businessId,
    about: { jobId: checkout.jobId, checkoutId: checkout.id },
    amountPence: checkout.amountPence,
    currency: 'GBP',
    card,
    description: 'Handy Services booking deposit',
  });
  return withBusiness(money.db, money.context, async (scope) => {
    if (result.status === 'declined') {
      await cancelCheckout(scope, { checkoutId: checkout.id, by: BOOKER }, now);
      await closeInstantCheckout(scope, { checkoutId: checkout.id, by: BOOKER }, now);
      return 'declined' as const;
    }
    const payment = { provider: money.provider.name, providerReference: result.reference, by: BOOKER };
    await recordPaymentRequested(
      scope,
      { checkoutId: checkout.id, ...payment, payUrl: '/my-homes/plan' },
      now,
    );
    // The provider's webhook settles a payment still being taken.
    if (result.status === 'pending') return 'waiting' as const;
    const settled = await settleCheckout(scope, {
      ...payment,
      amountPence: checkout.amountPence,
      receivedAt: result.at,
    });
    if (!settled || settled.outcome === 'unallocated') return 'waiting' as const;
    const [job] = await scope.tx
      .select({ stage: jobs.stage })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, checkout.jobId)));
    if (UNBOOKED.includes(job!.stage))
      await transitionJobStage(scope, {
        jobId: checkout.jobId,
        to: 'accepted',
        by: BOOKER,
        evidence: `payment.received:${settled.paymentId}`,
        at: result.at,
      });
    const place = await instantBookingPaid(scope, { jobId: checkout.jobId, checkoutId: checkout.id }, now);
    await clearPaymentFailed(scope, { jobId: checkout.jobId, stage: 'deposit', by: BOOKER, at: result.at });
    if (place?.dated) await noteBookedWithinLimit(scope, checkout.id, now);
    return 'booked' as const;
  });
}

/**
 * What follows a deposit taken without asking, whether the card's own answer settled it or the
 * provider's later payment notice: the record, and the landlord told with the way to the price, which
 * an emergency may be booked before sending. Any other checkout is left alone. Safe to repeat.
 */
export async function noteBookedWithinLimit(
  scope: BusinessScope,
  checkoutId: string,
  now: Date,
): Promise<void> {
  if (!(await openedByBooker(scope, checkoutId))) return;
  const [paid] = await scope.tx
    .select({
      jobId: checkouts.jobId,
      versionId: checkouts.quoteVersionId,
      amountPence: checkouts.amountPence,
      landlordId: landlords.id,
    })
    .from(checkouts)
    .innerJoin(jobs, and(eq(jobs.businessId, checkouts.businessId), eq(jobs.id, checkouts.jobId)))
    .innerJoin(
      landlords,
      and(eq(landlords.businessId, jobs.businessId), eq(landlords.partyId, jobs.customerPartyId)),
    )
    .where(and(eq(checkouts.businessId, scope.businessId), eq(checkouts.id, checkoutId)));
  const plan = paid && (await planOfLandlord(scope, paid.landlordId));
  if (!plan) return;
  const version = (await loadQuoteVersion(scope, paid.versionId))!;
  await createQuoteLink(scope, { quoteId: version.quoteId, by: BOOKER });
  await appendEvent(scope, {
    type: 'job.booked_within_limit',
    actor: BOOKER,
    subjectId: paid.jobId,
    payload: { planId: plan.id, checkoutId },
    idempotencyKey: `job.booked_within_limit:${checkoutId}`,
    occurredAt: now,
    jobId: paid.jobId,
  });
  await enqueueJob(
    scope,
    {
      type: 'landlord_plan.booked_notice',
      payload: { jobId: paid.jobId, depositPence: paid.amountPence },
      dedupeKey: `landlord_plan.booked:${checkoutId}`,
    },
    now,
  );
}

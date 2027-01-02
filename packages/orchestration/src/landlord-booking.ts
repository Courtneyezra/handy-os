/**
 * Booking a tenant's repair without asking its landlord, where the price is within the limit they set
 * on their plan: the first day any suitable handyman can start is taken, and the deposit from the
 * saved card. The day is one the tenant gave, and the booking follows the price to the landlord, so
 * anything that stops it leaves them the price to answer as before. An emergency takes the first free
 * handyman and waits for neither. The same booking runs when the landlord presses Approve on the
 * price page (`approveWithSavedCard`): then the price may be over their limit, because they chose it.
 * Their own job at a home they keep has no tenant to give days, so only their press books it: on the
 * day they picked, or, at a let home, on a day we name that their tenant may move.
 *
 * It takes the same steps as the quote page's instant route and the payment webhook, at the standard
 * price: a landlord's page offers no date tiers.
 */
import { systemActor, type Actor, type DiarySlot, type JobStage } from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { accessTenantOf, landlordOwnJobOf, noteAccessTenant } from '@handy-os/identity';
import { EMERGENCY_NOTE_PREFIX, LEAD_FLAG_FACT } from '@handy-os/agents';
import { clearPaymentFailed, transitionJobStage } from '@handy-os/desk';
import {
  cancelCheckout,
  chargeOnce,
  EffectHeldError,
  heldChargeCheckout,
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
  steppedCharge,
} from '@handy-os/quoting';
import { and, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import {
  isWeekday,
  openTenantPicks,
  recordTenantPicksChosen,
  TENANT_PICK_FIRST_DAY_AHEAD,
} from './tenant-picks';
import { addDays, ukDay } from '@handy-os/scheduling';
import {
  attachClaimCheckout,
  closeInstantCheckout,
  instantBookingPaid,
  instantDays,
  PicksBookRefusal,
  startInstantBooking,
} from './picks';

const {
  checkouts,
  conversations,
  events,
  exceptions,
  jobClaims,
  jobs,
  landlordPlanHomes,
  landlords,
  quoteVersions,
} = schema;

const BOOKER: Actor = systemActor('landlord_plan');
/** The landlord's own press of Approve on the price: a booking they asked for, over any limit. */
const APPROVER: Actor = systemActor('landlord_approval');

/** How long the day is held while the card is charged. */
const HOLD_MINUTES = 30;
/** How long before a job opened the tenant's emergency may have reached us and still be about it. */
const EMERGENCY_BEFORE_JOB_MS = 24 * 60 * 60_000;

const UNBOOKED: readonly JobStage[] = ['enquiry', 'scoping', 'chat_scoping', 'quoted'];

export type LandlordBooking = 'booked' | 'declined' | 'waiting' | 'not_due';
/** The landlord's own press: as the plan's booking, or the day they picked on their own job has gone. */
export type LandlordApproval = LandlordBooking | 'slot_unavailable';

/** A day and part of it the landlord picked for their own job. */
export interface PickedPlace {
  day: string;
  slot: DiarySlot;
}

/**
 * Whether the tenant wrote of an emergency this repair answers. An urgent reading alone no longer
 * opens a card for Ben, so the desk's note of an emergency on the job's or the tenant's case file
 * (words that start with `EMERGENCY_NOTE_PREFIX`) is the record; a card an earlier version raised counts too.
 */
async function isEmergency(
  scope: BusinessScope,
  job: { id: string; tenantPartyId: string; createdAt: Date },
): Promise<boolean> {
  return (await emergencyReadingOf(scope, job)) !== null;
}

/**
 * The emergency the desk noted for this repair: the kinds its notes name (`emergency (water)…`),
 * empty when only a card an earlier version raised records it, or null when it is no emergency.
 */
export async function emergencyReadingOf(
  scope: BusinessScope,
  job: { id: string; tenantPartyId: string; createdAt: Date },
): Promise<{ kinds: string[] } | null> {
  const theirs = await scope.tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.partyId, job.tenantPartyId)));
  const since = new Date(job.createdAt.getTime() - EMERGENCY_BEFORE_JOB_MS);
  // A which-job emergency is noted on the tenant's file before any job is set on it, so the tenant's
  // own files count too, bounded by when the note was written (each fact keeps its time), not by
  // when the file was last saved: every save moves that. The job's own file needs no bound.
  const noted = await scope.tx
    .select({ id: schema.caseFiles.id, record: schema.caseFiles.record, jobId: schema.caseFiles.jobId })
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
    );
  if (noted.length) {
    const kinds = new Set<string>();
    for (const file of noted) {
      const facts = (file.record as { facts?: { key?: string; value?: unknown; at?: string }[] } | null)
        ?.facts;
      for (const fact of facts ?? []) {
        if (fact.key !== LEAD_FLAG_FACT || typeof fact.value !== 'string') continue;
        if (!fact.value.startsWith(EMERGENCY_NOTE_PREFIX)) continue;
        if (file.jobId !== job.id && !(fact.at && Date.parse(fact.at) >= since.getTime())) continue;
        const kind = /^emergency \(([^)]+)\)/.exec(fact.value)?.[1];
        if (kind) kinds.add(kind);
      }
    }
    return { kinds: [...kinds] };
  }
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
  return card === undefined ? null : { kinds: [] };
}

/** Whether this checkout is one `by` opened (the automatic booking, or the landlord's Approve), rather than the customer. */
async function openedByBooker(
  scope: BusinessScope,
  checkoutId: string,
  by: Actor = BOOKER,
): Promise<boolean> {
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
  return opened?.actor === by;
}

/** The checkout an earlier try at this booking left open, so that retaking it charges once. */
async function ownOpenCheckout(scope: BusinessScope, jobId: string, by: Actor) {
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
    if (await openedByBooker(scope, checkout.id, by)) return { checkout, others: false };
  return { checkout: null, others: open.length > 0 };
}

/**
 * The plan whose saved card can be charged for this repair: active, holding a card, with no failed
 * charge owing and the tenant's home on it. The booking and the price page's Approve share it, so
 * the page offers Approve only where it can go through.
 */
export async function cardPlanOf(scope: BusinessScope, job: { customerPartyId: string; propertyId: string }) {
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
  return home ? { plan, card: { customerRef: plan.cardCustomer, methodRef: plan.cardMethod } } : null;
}

/**
 * The plan's card and limit for this tenant's repair or the landlord's own job, or null when the home
 * is not on a live plan with a card. `approvable` is whether Approve on the price page would go
 * through now: the job is still unbooked and priced at Handy's instant price. The page offers the
 * card only then.
 */
export async function approvableCardOf(scope: BusinessScope, jobId: string) {
  const [job] = await scope.tx
    .select({
      customerPartyId: jobs.customerPartyId,
      propertyId: jobs.propertyId,
      tenantPartyId: jobs.tenantPartyId,
      closedAt: jobs.closedAt,
      stage: jobs.stage,
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job?.propertyId) return null;
  if (!job.tenantPartyId && !(await landlordOwnJobOf(scope, jobId))) return null;
  const held = await cardPlanOf(scope, { ...job, propertyId: job.propertyId });
  if (!held) return null;
  const { plan } = held;
  const open = !job.closedAt && UNBOOKED.includes(job.stage);
  return {
    brand: plan.cardBrand,
    last4: plan.cardLast4,
    limitPence: plan.spendingLimitPence,
    approvable: open && (await instantPriceOf(scope, jobId)).instant,
  };
}

/**
 * The landlord's saved card and the checkout to charge it for, or null when they are to be asked.
 * `slot_unavailable` only on their own job: the day they picked is no longer one anybody can start.
 */
async function prepare(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; tenantPicks?: boolean; place?: PickedPlace },
  now: Date,
  by: Actor,
) {
  const [job] = await scope.tx
    .select()
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
    .for('update');
  if (!job?.propertyId || job.closedAt || !UNBOOKED.includes(job.stage)) return null;
  // Their own job has no tenant to give days: it is booked only by their press, on the day picked or
  // left to the tenant living there now.
  const ownJob = !job.tenantPartyId;
  const picked = ownJob ? input.place : null;
  if (
    ownJob &&
    (by !== APPROVER ||
      !(picked || (input.tenantPicks === true && (await accessTenantOf(scope, job)))) ||
      !(await landlordOwnJobOf(scope, job.id)))
  )
    return null;
  const held = await cardPlanOf(scope, { ...job, propertyId: job.propertyId });
  if (!held) return null;
  const { plan, card } = held;
  const earlier = await ownOpenCheckout(scope, job.id, by);
  if (earlier.checkout) {
    if (earlier.checkout.providerReference) return null;
    // A press cut short goes on with its own checkout, whose charge key sends the charge once: a retry
    // of one already sent only asks the provider what it holds. On their own job the day it holds
    // moves first to the one picked this time: the price is the same on every day, as the page sells
    // no date tiers.
    if (
      picked &&
      !(await movedToPicked(scope, { jobId: job.id, checkout: earlier.checkout, picked, by }, now))
    )
      return 'slot_unavailable' as const;
    return { card, checkout: earlier.checkout };
  }
  if (earlier.others) return null;
  // No checkout is open now. A charge whose answer is not known, lost or still being taken, on one
  // that has closed (its hold running out among the ways) is asked after under its own key first: a
  // new charge would ignore one the card may have paid. Until the provider answers, nothing is charged
  // again.
  const unknown = await heldChargeCheckout(scope, job.id);
  if (unknown) return { card, checkout: unknown };

  const [standing] = await scope.tx
    .select({ status: quoteVersions.status })
    .from(quoteVersions)
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, input.versionId)));
  if (standing?.status !== 'approved') return null;
  const emergency = job.tenantPartyId
    ? await isEmergency(scope, { ...job, tenantPartyId: job.tenantPartyId })
    : false;
  // The landlord left the day to the tenant: no day was given, and the one we name is the first
  // weekday far enough ahead for the tenant to pick another (`openTenantPicks`).
  const tenantPicks = !picked && input.tenantPicks === true && by === APPROVER && !emergency;
  if (!picked && !emergency && !tenantPicks && !job.tenantDays?.length) return null;
  const version = await loadQuoteVersion(scope, input.versionId);
  if (!version || version.jobId !== job.id) return null;
  const kept = version.lines.filter((line) => line.status !== 'declined');
  const exact = pricedLinesOfQuote(kept);
  // The work's kept lines are charged, with the £50 step taken off their own total.
  const { lines } = await steppedCharge(
    scope,
    version,
    kept.map((line) => line.lineKey),
    exact,
    exact.length,
  );
  const total = lines.reduce((sum, line) => sum + line.grossPence, 0);
  const limit = emergency
    ? Math.max(plan.emergencyLimitPence, plan.spendingLimitPence)
    : plan.spendingLimitPence;
  // The landlord's own approval is the answer to the limit; only the automatic booking keeps to it.
  if (by === BOOKER && total > limit) return null;
  if (!(await instantPriceOf(scope, job.id)).instant) return null;
  // Read only: the landlord's price lock starts when they open the price, not when we try to book it.
  const lock = await loadPriceLock(scope, version.id, now);
  if (lock.state === 'lapsed') return null;
  const earliest = addDays(ukDay(now), TENANT_PICK_FIRST_DAY_AHEAD);
  const places = (await instantDays(scope, job.id, now, emergency || tenantPicks))
    .filter(({ day }) => !tenantPicks || (day >= earliest && isWeekday(day)))
    .flatMap(({ day, slots }) => slots.map((slot) => ({ day, slot })))
    .filter(({ day, slot }) => !picked || (day === picked.day && slot === picked.slot));
  if (!places.length) return picked ? ('slot_unavailable' as const) : null;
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
          anyDay: emergency || tenantPicks,
          by,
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
  if (!claimId) return picked ? ('slot_unavailable' as const) : null;
  const { checkout } = await openCheckout(
    scope,
    {
      jobId: job.id,
      quoteVersionId: version.id,
      lines,
      bookingId: null,
      paymentOption: 'deposit_then_balance',
      expiresAt: until,
      by,
      terms: economics.terms,
    },
    now,
  );
  await attachClaimCheckout(scope, { claimId, checkoutId: checkout.id, by }, now);
  await recordCheckoutEconomics(scope, {
    versionId: version.id,
    jobId: job.id,
    checkoutId: checkout.id,
    basis: economics.basis,
    by,
  });
  return { card, checkout };
}

/**
 * Whether the checkout of a press cut short now holds the day picked, moving its claim there when it
 * held another. False when nobody can start on the day picked; the earlier day is then kept.
 */
async function movedToPicked(
  scope: BusinessScope,
  input: { jobId: string; checkout: { id: string; expiresAt: Date }; picked: PickedPlace; by: Actor },
  now: Date,
): Promise<boolean> {
  const { jobId, checkout, picked, by } = input;
  const [held] = await scope.tx
    .select({ day: jobClaims.day, slot: jobClaims.slot })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.jobId, jobId),
        eq(jobClaims.checkoutId, checkout.id),
      ),
    )
    .orderBy(desc(jobClaims.createdAt))
    .limit(1);
  if (held?.day === picked.day && held.slot === picked.slot) return true;
  const open = (await instantDays(scope, jobId, now, false)).some(
    ({ day, slots }) => day === picked.day && slots.includes(picked.slot),
  );
  if (!open) return false;
  try {
    const { claimId } = await startInstantBooking(
      scope,
      {
        jobId,
        ...picked,
        by,
        holdMinutes: Math.max(1, (checkout.expiresAt.getTime() - now.getTime()) / 60_000),
      },
      now,
    );
    await attachClaimCheckout(scope, { claimId, checkoutId: checkout.id, by }, now);
    return true;
  } catch (error) {
    if (!(error instanceof PicksBookRefusal) || error.refusal !== 'slot_unavailable') throw error;
    return false;
  }
}

/** Safe to repeat: a try cut short asks after the same checkout's one charge, and never charges again. */
export async function bookWithinLandlordLimit(
  money: PlanMoney,
  input: { jobId: string; versionId: string },
  now: Date,
): Promise<LandlordBooking> {
  const booked = await bookWithSavedCard(money, input, now, BOOKER);
  // Only a day a landlord picked can be gone, and the plan's own booking picks none.
  return booked === 'slot_unavailable' ? 'not_due' : booked;
}

/**
 * The landlord pressing Approve on the price page: the same booking and the same saved card, at any
 * price and not only within their limit, and on their own job the day they picked (`place`) or one
 * left to their tenant (`tenantPicks`). Safe to
 * repeat for the same reason: a second press takes up the checkout the first opened, on the day it
 * holds, and its one charge is asked for once (`chargeOnce`).
 */
export const approveWithSavedCard = (
  money: PlanMoney,
  input: { jobId: string; versionId: string; tenantPicks?: boolean; place?: PickedPlace },
  now: Date,
): Promise<LandlordApproval> => bookWithSavedCard(money, input, now, APPROVER);

async function bookWithSavedCard(
  money: PlanMoney,
  input: { jobId: string; versionId: string; tenantPicks?: boolean; place?: PickedPlace },
  now: Date,
  by: Actor,
): Promise<LandlordApproval> {
  const cards = money.provider.cards;
  if (!cards) return 'not_due';
  let ready: Awaited<ReturnType<typeof prepare>>;
  try {
    ready = await withBusiness(money.db, money.context, (scope) => prepare(scope, input, now, by));
  } catch (error) {
    // A price that no longer covers its costs is not booked for anyone: the landlord is left to answer.
    if (error instanceof QuoteEconomicsError) return 'not_due';
    throw error;
  }
  if (!ready) return 'not_due';
  if (ready === 'slot_unavailable') return ready;
  const { checkout, card } = ready;
  const result = await chargeOnce(
    money.db,
    money.context,
    { name: money.provider.name, cards },
    {
      idempotencyKey: `landlord-booking:${checkout.id}`,
      businessId: money.context.businessId,
      about: { jobId: checkout.jobId, checkoutId: checkout.id },
      amountPence: checkout.amountPence,
      currency: 'GBP',
      card,
      description: 'Handy Services booking deposit',
    },
    now,
    by,
  );
  // Held with its answer unknown: nothing is booked. The queue retries an automatic booking (it throws
  // so the job stays due); a landlord's press is answered `waiting`, and the next press looks after the
  // same charge without charging again.
  if (result.status === 'held') {
    if (by === BOOKER) throw new EffectHeldError(`charge:landlord-booking:${checkout.id}`);
    return 'waiting';
  }
  return withBusiness(money.db, money.context, async (scope) => {
    if (result.status === 'declined') {
      await cancelCheckout(scope, { checkoutId: checkout.id, by }, now);
      await closeInstantCheckout(scope, { checkoutId: checkout.id, by }, now);
      return 'declined' as const;
    }
    const payment = { provider: money.provider.name, providerReference: result.reference, by };
    await recordPaymentRequested(
      scope,
      { checkoutId: checkout.id, ...payment, payUrl: '/my-homes/plan' },
      now,
    );
    // The provider's webhook settles a payment still being taken.
    if (result.status === 'pending') {
      // The webhook settles it later through a path that sees only the bought extra, so the choice is kept now.
      if (input.tenantPicks && by === APPROVER)
        await recordTenantPicksChosen(scope, { jobId: checkout.jobId, checkoutId: checkout.id, by }, now);
      return 'waiting' as const;
    }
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
        by,
        evidence: `payment.received:${settled.paymentId}`,
        at: result.at,
      });
    const place = await instantBookingPaid(scope, { jobId: checkout.jobId, checkoutId: checkout.id }, now);
    await clearPaymentFailed(scope, { jobId: checkout.jobId, stage: 'deposit', by, at: result.at });
    if (by === BOOKER && place?.dated) await noteBookedWithinLimit(scope, checkout.id, now);
    // A landlord's own job at a let home brings its tenant in once a handyman holds the day, whoever
    // chose it, so they are told the day and the arrival.
    if (place?.dated) await noteAccessTenant(scope, { jobId: checkout.jobId, by, at: now });
    // The payment left the day to the tenant: they are sent their link once a handyman holds the named day.
    // Where no handyman holds a day yet (tree work waits for Ben's placing), the choice is kept for then.
    if (input.tenantPicks && by === APPROVER) {
      await recordTenantPicksChosen(scope, { jobId: checkout.jobId, checkoutId: checkout.id, by }, now);
      if (place?.dated) await openTenantPicks(scope, { jobId: checkout.jobId, by }, now);
    }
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

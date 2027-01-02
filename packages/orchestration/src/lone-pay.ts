/**
 * HAO-876 Part 2, Handy's top-up of a lone Let us pick visit, behind `routing.lone_visit_charge`.
 *
 * The recheck is queued by every booking event that can change a handyman's day (`appendBookingEvent`,
 * packages/scheduling) and runs in the worker after that change committed. It grants the live lead's
 * assignment the floor when the customer bought Let us pick (read from the settled checkout's own sold claim,
 * never the claim that books the day), the lead holds a confirmed one-day booking, and he has no other
 * confirmed booking that day. The grant is `floor_pence` on his agreed pay (`agreePay`); his top-up is the floor
 * less the labour and gift of the work that row pays, so extra work shrinks it. A grant stays when another job
 * joins the day. The customer's price is never touched.
 *
 * Before a grant the contribution check costs the top-up on the same work agreed pay pays. A refusal follows
 * the captain's answer on small jobs (price_in): Handy never tops up at a loss, so the pay stays as agreed and
 * Ben is shown a `lone_top_up_refused` card. Proved by `lone-pay.test.ts`.
 */
import { systemActor, type Actor } from '@handy-os/contracts';
import { schema, uuidOfKey, type BusinessScope } from '@handy-os/db';
import { raiseAnomaly } from '@handy-os/desk';
import { agreePay, liveAgreedPayOf, loadPaidCheckout, topUpOf, workOutAgreement } from '@handy-os/money';
import { customerContribution, QuoteEconomicsError, readLoneVisitSettings } from '@handy-os/quoting';
import { loadJobBooking } from '@handy-os/scheduling';
import { and, eq, isNotNull, ne, sql } from 'drizzle-orm';
import { lockJob } from './job-progress';

export const LONE_PAY = systemActor('lone_pay');

export type LonePayOutcome =
  'off' | 'no_lead' | 'kept' | 'not_lets_pick' | 'not_alone' | 'nothing_to_top_up' | 'refused' | 'granted';

export async function recheckLonePay(
  scope: BusinessScope,
  input: { jobId: string; by?: Actor; now: Date },
): Promise<LonePayOutcome> {
  const lone = await readLoneVisitSettings(scope);
  if (!lone.charge) return 'off';
  await lockJob(scope, input.jobId);
  const row = await liveAgreedPayOf(scope, input.jobId);
  if (!row) return 'no_lead';
  // A grant is never withdrawn for the assignment, whoever joins the day since.
  if (row.floorPence > 0) return 'kept';
  const paid = await loadPaidCheckout(scope, input.jobId);
  if (!paid || !(await soldAsLetsPick(scope, paid.id))) return 'not_lets_pick';
  const booking = await loadJobBooking(scope, input.jobId);
  if (
    !booking ||
    booking.status !== 'confirmed' ||
    booking.days.length !== 1 ||
    booking.contractorPartyId !== row.contractorPartyId ||
    (await sharesDay(scope, input.jobId, booking.contractorPartyId, booking.days[0]!))
  )
    return 'not_alone';

  // The work agreed pay pays: the same selection `agreePay` works out below.
  const agreement = await workOutAgreement(scope, { jobId: input.jobId, checkoutId: paid.id });
  if (!agreement) return 'no_lead';
  const topUpPence = topUpOf(lone.floorPence, agreement.pay);
  if (topUpPence <= 0) return 'nothing_to_top_up';
  const by = input.by ?? LONE_PAY;
  try {
    await customerContribution(
      scope,
      agreement.version,
      agreement.version.lines.filter((line) => line.status !== 'declined').map((line) => line.lineKey),
      paid.lines,
      {
        paymentOption: paid.paymentOption,
        gift: paid.welcomeGift ?? null,
        topUpPence,
        contractorPartyId: row.contractorPartyId,
        settledRoutePayPence: agreement.pay.routeBandPence,
        strict: true,
      },
    );
  } catch (error) {
    if (!(error instanceof QuoteEconomicsError)) throw error;
    await raiseAnomaly(scope, {
      jobId: input.jobId,
      check: 'lone_top_up_refused',
      expectedPence: lone.floorPence,
      actualPence: row.totalPence,
      by,
      at: input.now,
    });
    return 'refused';
  }
  await agreePay(scope, {
    assignmentId: row.assignmentId,
    jobId: input.jobId,
    contractorPartyId: row.contractorPartyId,
    basis: 'quote_revised',
    by,
    at: input.now,
    checkoutId: paid.id,
    floorPence: lone.floorPence,
    // Its own cause: the checkout's acceptance notice must not count the top-up as part of its change.
    causeId: uuidOfKey(`lone_pay:${row.assignmentId}`),
  });
  return 'granted';
}

/** The checkout's own sold claim was a flexible one: a later claim that books a day is a copy without it. */
async function soldAsLetsPick(scope: BusinessScope, checkoutId: string): Promise<boolean> {
  const [sold] = await scope.tx
    .select({ id: schema.jobClaims.id })
    .from(schema.jobClaims)
    .where(
      and(
        eq(schema.jobClaims.businessId, scope.businessId),
        eq(schema.jobClaims.checkoutId, checkoutId),
        isNotNull(schema.jobClaims.flexThrough),
      ),
    )
    .limit(1);
  return sold !== undefined;
}

/** Whether the handyman has another job's confirmed booking on the day. */
async function sharesDay(
  scope: BusinessScope,
  jobId: string,
  contractorPartyId: string,
  day: string,
): Promise<boolean> {
  const [other] = await scope.tx
    .select({ id: schema.bookings.id })
    .from(schema.bookings)
    .where(
      and(
        eq(schema.bookings.businessId, scope.businessId),
        eq(schema.bookings.contractorPartyId, contractorPartyId),
        eq(schema.bookings.status, 'confirmed'),
        ne(schema.bookings.jobId, jobId),
        sql`${day}::date = ANY(${schema.bookings.days})`,
      ),
    )
    .limit(1);
  return other !== undefined;
}

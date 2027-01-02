/**
 * The night make-safe visit: a tenant's danger-now emergency at a landlord-plan home, outside
 * daytime, while someone is on call, is met with a visit that makes the home safe and does nothing
 * more. The founder's emergency rate prices one "Make-safe visit" line and the plan's saved card pays
 * it, within the plan's emergency limit.
 *
 * It is a job of its own, a child of the tenant's repair, so that nothing here touches the repair:
 *
 *   open       the repair's booking step finds the emergency met by someone on call and the price
 *              within the limit, and opens the visit: its job and the chain of handymen it is offered
 *              to. Nothing is priced or charged yet, and nobody is told.
 *   offer      each handyman on the chain in turn, then Ben's phone, has `night.accept_minutes` to
 *              accept; the notice repeats until he answers and gives no address.
 *   accept     only now is the visit priced and the card charged. The handyman becomes the visit
 *              job's lead, gives his arrival time, and the tenant and the landlord are told his name
 *              and that time. A declined card ends the visit. A charge answered after the clock let
 *              his hold go bought nothing: he is told his time ran out, the money goes back to the
 *              landlord's card, and the visit stays free for the next handyman.
 *   reach      he marks that he is there; make safe: he has filed a before and an after photo.
 *   off        nobody accepted, or the card was declined: the visit job is cancelled and the repair's
 *              own booking runs as it always did.
 *   follow-on  once the home is safe, the repair is booked in working hours by its own booking step,
 *              on its own price and charge, never on the make-safe visit's. Where the handyman filed a
 *              video of what is left, Handy prices it as a new price on the repair first
 *              (`night_visit.price_rest`), and Ben has a card only when it cannot.
 *
 * Proved by the night describe of apps/worker/src/tenant-repair.test.ts, which also plays the journey night-make-safe,
 * and, for the clock and a charge's answer at the same moment, by night-make-safe-contention.test.ts.
 */
import { randomUUID } from 'node:crypto';
import {
  exceptionKey,
  partyActor,
  systemActor,
  type Actor,
  type NightVisitStatus,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  writeSetting,
  type BusinessScope,
} from '@handy-os/db';
import {
  clearNightVisitUnpaid,
  clearPaymentFailed,
  raiseNightVisitMore,
  raiseNightVisitUnpaid,
  raiseUnassigned,
  resolveException,
  transitionJobStage,
} from '@handy-os/desk';
import {
  accountBalance,
  cancelCheckout,
  jobWithinCis,
  MoneyRuleError,
  openCheckout,
  payoutTerms,
  pricedLinesOfQuote,
  recordPaymentRequested,
  refundCustomer,
  settleCheckout,
  writePayout,
  type CheckoutPayment,
  type PlanMoney,
  type SettledCheckout,
  cardRefundOnce,
  chargeOnce,
  heldChargeCheckout,
} from '@handy-os/money';
import {
  customerContribution,
  loadQuoteVersion,
  recordCheckoutEconomics,
  steppedCharge,
  writeMakeSafeQuote,
} from '@handy-os/quoting';
import { onCallCoverAt, isOutOfHours } from '@handy-os/scheduling';
import { and, asc, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { assignLead, lockJobRow } from './assignments';
import type { PhotoSigner } from './home-file';
import { cardPlanOf, emergencyReadingOf } from './landlord-booking';

const { checkouts, documents, jobs, nightVisits, objectives, parties } = schema;

const NIGHT: Actor = systemActor('night_visit');
/** Making a home safe is repair work, which the construction industry scheme covers. */
const NIGHT_VISIT_WITHIN_CIS = jobWithinCis([{ category: 'general_repairs' }]);

/** Ten minutes for each ask: the approved plan's figure. */
export const DEFAULT_NIGHT_ACCEPT_MINUTES = 10;
/** An hour on site is what the make-safe line is priced at unless the business sets another. */
export const DEFAULT_NIGHT_MAKE_SAFE_MINUTES = 60;
export const NIGHT_ACCEPT_SETTING = 'night.accept_minutes';
export const NIGHT_MAKE_SAFE_SETTING = 'night.make_safe_minutes';
export const NIGHT_ACCEPT_MINUTES_RANGE = { min: 2, max: 60 } as const;
export const NIGHT_MAKE_SAFE_MINUTES_RANGE = { min: 15, max: 240 } as const;
/** How many on-call handymen are asked before Ben's phone rings. */
const CHAIN_LENGTH = 2;
/** The notice repeats this often until he answers. */
const REPEAT_MINUTES = 2;
/** The longest ahead an arrival time may be given: the visit is for tonight. */
const ARRIVAL_WITHIN_MS = 6 * 60 * 60_000;
/** How long the day is held while the card is charged. */
const HOLD_MINUTES = 30;
/**
 * Whether the emergency kinds the desk noted for a repair get a visit. Gas and carbon monoxide are
 * the gas emergency line's whenever they are noted. Someone hurt is 999's, so it stops a visit only
 * when it is the only danger noted: a leak or sparking reported beside it still gets a handyman.
 * A falling ceiling or wall is sent to: the captain chose that the on-call handyman makes it safe.
 * No kind named means the desk could not tell it from gas or injury, so it gets none.
 */
export function kindsGetAVisit(kinds: readonly string[]): boolean {
  if (!kinds.length) return false;
  if (kinds.some((kind) => kind === 'gas' || kind === 'carbon_monoxide')) return false;
  return kinds.some((kind) => kind !== 'injury');
}

const whole = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;

async function readSetting(scope: BusinessScope, key: string): Promise<unknown> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, key)));
  return row?.value;
}

export const readNightAcceptMinutes = async (scope: BusinessScope) =>
  whole(
    await readSetting(scope, NIGHT_ACCEPT_SETTING),
    DEFAULT_NIGHT_ACCEPT_MINUTES,
    NIGHT_ACCEPT_MINUTES_RANGE.min,
    NIGHT_ACCEPT_MINUTES_RANGE.max,
  );

export const readNightMakeSafeMinutes = async (scope: BusinessScope) =>
  whole(
    await readSetting(scope, NIGHT_MAKE_SAFE_SETTING),
    DEFAULT_NIGHT_MAKE_SAFE_MINUTES,
    NIGHT_MAKE_SAFE_MINUTES_RANGE.min,
    NIGHT_MAKE_SAFE_MINUTES_RANGE.max,
  );

export class NightSettingError extends Error {
  override name = 'NightSettingError';
}

export async function setNightAcceptMinutes(scope: BusinessScope, minutes: unknown, by: Actor) {
  const { min, max } = NIGHT_ACCEPT_MINUTES_RANGE;
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < min || minutes > max)
    throw new NightSettingError(`${NIGHT_ACCEPT_SETTING} is a whole number of minutes from ${min} to ${max}`);
  return writeSetting(scope, { key: NIGHT_ACCEPT_SETTING, value: minutes, by });
}

export async function setNightMakeSafeMinutes(scope: BusinessScope, minutes: unknown, by: Actor) {
  const { min, max } = NIGHT_MAKE_SAFE_MINUTES_RANGE;
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < min || minutes > max)
    throw new NightSettingError(
      `${NIGHT_MAKE_SAFE_SETTING} is a whole number of minutes from ${min} to ${max}`,
    );
  return writeSetting(scope, { key: NIGHT_MAKE_SAFE_SETTING, value: minutes, by });
}

export type NightVisitRow = typeof nightVisits.$inferSelect;

const minutesLater = (at: Date, minutes: number) => new Date(at.getTime() + minutes * 60_000);

/** The visit of this repair or of its own job, or null. */
async function visitOf(scope: BusinessScope, jobId: string) {
  const [visit] = await scope.tx
    .select()
    .from(nightVisits)
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.jobId, jobId)));
  return visit ?? null;
}

/** The visit whose own job this is, for the handyman's commands and notices. */
export async function nightVisitByJob(scope: BusinessScope, visitJobId: string) {
  const [visit] = await scope.tx
    .select()
    .from(nightVisits)
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.visitJobId, visitJobId)));
  return visit ?? null;
}

/** A visit the night path has finished with, one way or the other: the repair's own booking runs. */
const ENDED = ['off', 'safe'] as const;

/**
 * Open the night visit for this repair, or say it is not one (`not_night`): the repair's own booking
 * then runs unchanged. Safe to repeat: a repair has one visit, and a visit that ended is not opened again.
 *
 * It opens only for a danger-now emergency at a plan home with its saved card in good standing, out of
 * hours, with someone on call and the emergency rate set, and a price within the plan's emergency limit.
 */
export async function openNightMakeSafe(
  money: PlanMoney,
  input: { jobId: string },
  now: Date,
): Promise<'not_night' | 'opened'> {
  return withBusiness(money.db, money.context, async (scope) => {
    const [repair] = await scope.tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
      .for('update');
    if (!repair?.tenantPartyId || !repair.propertyId || repair.closedAt) return 'not_night';
    if (!['enquiry', 'scoping', 'chat_scoping', 'quoted'].includes(repair.stage)) return 'not_night';
    const earlier = await visitOf(scope, repair.id);
    if (earlier) return ENDED.includes(earlier.status as never) ? 'not_night' : 'opened';
    if (!isOutOfHours(now)) return 'not_night';
    const held = await cardPlanOf(scope, {
      customerPartyId: repair.customerPartyId,
      propertyId: repair.propertyId,
    });
    if (!held || !money.provider.cards) return 'not_night';
    const reading = await emergencyReadingOf(scope, { ...repair, tenantPartyId: repair.tenantPartyId });
    if (!reading || !kindsGetAVisit(reading.kinds)) return 'not_night';
    // Only a handyman who could be paid is asked: one who would be refused at accept would cost the home ten minutes.
    const cover: { partyId: string }[] = [];
    for (const handyman of await onCallCoverAt(scope, now))
      if (await canBePaid(scope, handyman.partyId, now)) cover.push(handyman);
    if (!cover.length) return 'not_night';
    const chain = cover.slice(0, CHAIN_LENGTH).map((handyman) => handyman.partyId);
    const minutes = await readNightMakeSafeMinutes(scope);
    const limit = Math.max(held.plan.emergencyLimitPence, held.plan.spendingLimitPence);

    // The visit's own job and its price are made inside a savepoint first: a price that is not
    // within the limit, or a rate not set, leaves nothing behind and the repair is booked as before.
    const undo = new Error('night visit preview');
    let ready: { visitId: string; visitJobId: string; pricePence: number; payPence: number } | null = null;
    try {
      await scope.tx.transaction(async (tx) => {
        const trial = { ...scope, tx };
        const visitJobId = await openVisitJob(trial, repair);
        const priced = await writeMakeSafeQuote(
          trial,
          { jobId: visitJobId, minutes, limitPence: limit, by: NIGHT, preview: true },
          now,
        );
        // A zero pay figure is a missing rate or pay share: nobody is sent out at night unpaid.
        if (priced.outcome !== 'previewed' || priced.payPence <= 0) throw undo;
        ready = {
          visitId: randomUUID(),
          visitJobId,
          pricePence: priced.totalPence,
          payPence: priced.payPence,
        };
        throw undo;
      });
    } catch (error) {
      if (error !== undo) throw error;
    }
    if (!ready) return 'not_night';
    // The savepoint rolled the trial job back; it is made again for real, in this transaction.
    const visitJobId = await openVisitJob(scope, repair);
    const { visitId } = ready as { visitId: string };
    await scope.tx.insert(nightVisits).values({
      id: visitId,
      businessId: scope.businessId,
      jobId: repair.id,
      visitJobId,
      propertyId: repair.propertyId,
      planId: held.plan.id,
      status: 'offered',
      chain,
      minutes,
      pricePence: (ready as { pricePence: number }).pricePence,
      payPence: (ready as { payPence: number }).payPence,
      reportedAt: now,
    });
    await appendEvent(scope, {
      type: 'night_visit.opened',
      actor: NIGHT,
      subjectId: visitId,
      payload: {
        jobId: repair.id,
        visitJobId,
        planId: held.plan.id,
        pricePence: (ready as { pricePence: number }).pricePence,
      },
      idempotencyKey: `night_visit.opened:${repair.id}`,
      occurredAt: now,
      jobId: repair.id,
    });
    const [visit] = await scope.tx
      .select()
      .from(nightVisits)
      .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, visitId)));
    await offerNext(scope, visit!, now);
    return 'opened';
  });
}

/** Whether his tax profile, agreement and HMRC check let a call-out be paid to him. */
async function canBePaid(scope: BusinessScope, partyId: string, now: Date): Promise<boolean> {
  try {
    await payoutTerms(scope, {
      contractorPartyId: partyId,
      labourPence: 0,
      materialsPence: 0,
      cisInScope: NIGHT_VISIT_WITHIN_CIS,
      signedOffAt: now,
    });
    return true;
  } catch (error) {
    if (error instanceof MoneyRuleError) return false;
    throw error;
  }
}

/** The visit's own job at the repair's home, for the landlord who pays and the tenant who is in it. */
async function openVisitJob(
  scope: BusinessScope,
  repair: { id: string; customerPartyId: string; tenantPartyId: string | null; propertyId: string | null },
): Promise<string> {
  const objectiveId = randomUUID();
  await scope.tx.insert(objectives).values({
    id: objectiveId,
    businessId: scope.businessId,
    title: 'Make-safe visit',
    propertyId: repair.propertyId,
    requestedByPartyId: repair.customerPartyId,
  });
  await appendEvent(scope, {
    type: 'objective.created',
    actor: NIGHT,
    subjectId: objectiveId,
    payload: {},
    idempotencyKey: `objective.created:${objectiveId}`,
    partyId: repair.customerPartyId,
  });
  const jobId = randomUUID();
  await scope.tx.insert(jobs).values({
    id: jobId,
    businessId: scope.businessId,
    objectiveId,
    customerPartyId: repair.customerPartyId,
    propertyId: repair.propertyId,
    tenantPartyId: repair.tenantPartyId,
    scope: { summary: 'Make the home safe tonight after the tenant reported an emergency' },
  });
  await appendEvent(scope, {
    type: 'job.created',
    actor: NIGHT,
    subjectId: jobId,
    payload: { objectiveId, stage: 'enquiry' },
    idempotencyKey: `job.created:${jobId}`,
    jobId,
    partyId: repair.customerPartyId,
  });
  return jobId;
}

/** Ask the next handyman on the chain, or hand the visit to Ben once it has run out. */
async function offerNext(scope: BusinessScope, visit: NightVisitRow, now: Date): Promise<void> {
  const asked = visit.asked;
  const next = visit.chain.find((partyId) => !asked.includes(partyId));
  const accept = await readNightAcceptMinutes(scope);
  if (!next) {
    if (visit.status === 'with_ben') return;
    const expires = minutesLater(now, accept);
    await scope.tx
      .update(nightVisits)
      .set({ status: 'with_ben', offeredTo: null, offerExpiresAt: expires, benAlertedAt: now })
      .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, visit.id)));
    await appendEvent(scope, {
      type: 'night_visit.with_ben',
      actor: NIGHT,
      subjectId: visit.id,
      payload: { jobId: visit.jobId },
      idempotencyKey: `night_visit.with_ben:${visit.id}`,
      occurredAt: now,
      jobId: visit.jobId,
    });
    await raiseUnassigned(scope, { jobId: visit.visitJobId, reason: 'night_visit', by: NIGHT, at: now });
    await enqueueJob(
      scope,
      {
        type: 'night_visit.alert_ben',
        payload: { visitId: visit.id },
        dedupeKey: `night_visit.alert_ben:${visit.id}`,
        runAt: now,
      },
      now,
    );
    await enqueueJob(
      scope,
      {
        type: 'night_visit.tick',
        payload: { visitId: visit.id, offeredTo: visit.id },
        dedupeKey: `night_visit.tick:${visit.id}:ben`,
        runAt: expires,
      },
      now,
    );
    return;
  }
  const expires = minutesLater(now, accept);
  await scope.tx
    .update(nightVisits)
    .set({ status: 'offered', offeredTo: next, offerExpiresAt: expires, asked: [...asked, next] })
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, visit.id)));
  await appendEvent(scope, {
    type: 'night_visit.offered',
    actor: NIGHT,
    subjectId: visit.id,
    payload: { jobId: visit.jobId, partyId: next, expiresAt: expires.toISOString() },
    idempotencyKey: `night_visit.offered:${visit.id}:${next}`,
    occurredAt: now,
    jobId: visit.jobId,
    partyId: next,
  });
  await notifyOffered(scope, visit, next, accept, now, 0);
  await scheduleTick(scope, visit.id, next, now, expires);
}

async function notifyOffered(
  scope: BusinessScope,
  visit: Pick<NightVisitRow, 'id' | 'visitJobId'>,
  partyId: string,
  acceptMinutes: number,
  now: Date,
  round: number,
) {
  await enqueueJob(
    scope,
    {
      type: 'handyman.notify',
      payload: {
        jobId: visit.visitJobId,
        contractorPartyId: partyId,
        kind: 'night_visit',
        subjectId: visit.id,
        answerWithinMinutes: acceptMinutes,
        round,
      },
      dedupeKey: `handyman.night_visit:${visit.id}:${partyId}:${round}`,
      runAt: now,
    },
    now,
  );
}

async function scheduleTick(
  scope: BusinessScope,
  visitId: string,
  offeredTo: string,
  now: Date,
  expires: Date,
) {
  const next = new Date(Math.min(minutesLater(now, REPEAT_MINUTES).getTime(), expires.getTime()));
  await enqueueJob(
    scope,
    {
      type: 'night_visit.tick',
      payload: { visitId, offeredTo },
      dedupeKey: `night_visit.tick:${visitId}:${offeredTo}:${next.toISOString()}`,
      runAt: next,
    },
    now,
  );
}

/**
 * The clock of one ask: the notice again while he has not answered, and, when his minutes are up,
 * the next handyman on the chain, then Ben, then (after Ben's own minutes) the end of the visit.
 */
export async function runNightTick(
  scope: BusinessScope,
  input: { visitId: string; offeredTo: string },
  now: Date,
): Promise<'repeated' | 'passed' | 'ended' | 'stale'> {
  const [visit] = await scope.tx
    .select()
    .from(nightVisits)
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, input.visitId)))
    .for('update');
  if (!visit || !visit.offerExpiresAt) return 'stale';
  if (visit.pendingBy && (await holdWhileCharging(scope, visit, now))) return 'stale';
  if (visit.status === 'with_ben' && input.offeredTo === visit.id) {
    if (now < visit.offerExpiresAt) return 'stale';
    await endVisit(scope, visit, now);
    return 'ended';
  }
  if (visit.status !== 'offered' || visit.offeredTo !== input.offeredTo) return 'stale';
  if (now < visit.offerExpiresAt) {
    const offeredAt = visit.offerExpiresAt.getTime() - (await readNightAcceptMinutes(scope)) * 60_000;
    const round = Math.max(0, Math.floor((now.getTime() - offeredAt) / (REPEAT_MINUTES * 60_000)));
    await notifyOffered(scope, visit, input.offeredTo, await readNightAcceptMinutes(scope), now, round);
    await scheduleTick(scope, visit.id, input.offeredTo, now, visit.offerExpiresAt);
    return 'repeated';
  }
  await appendEvent(scope, {
    type: 'night_visit.passed',
    actor: NIGHT,
    subjectId: visit.id,
    payload: { jobId: visit.jobId, partyId: input.offeredTo },
    idempotencyKey: `night_visit.passed:${visit.id}:${input.offeredTo}`,
    occurredAt: now,
    jobId: visit.jobId,
    partyId: input.offeredTo,
  });
  await offerNext(scope, visit, now);
  return 'passed';
}

/**
 * A handyman's charge is in flight: nobody else is offered the visit and it does not end under him.
 * True while it is, and a clock is set to look again; false once his checkout has lapsed unpaid, which
 * is cancelled and his hold cleared so the chain goes on.
 */
async function holdWhileCharging(scope: BusinessScope, visit: NightVisitRow, now: Date): Promise<boolean> {
  const [open] = await scope.tx
    .select()
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.jobId, visit.visitJobId),
        eq(checkouts.status, 'open'),
      ),
    );
  // A charge the provider has been asked for may still settle, so only a checkout never sent lapses.
  if (open && (open.providerReference || open.expiresAt > now)) {
    const again = open.providerReference ? minutesLater(now, REPEAT_MINUTES) : open.expiresAt;
    await enqueueJob(
      scope,
      {
        type: 'night_visit.tick',
        payload: { visitId: visit.id, offeredTo: visit.offeredTo ?? visit.id },
        dedupeKey: `night_visit.tick:${visit.id}:charging:${again.toISOString()}`,
        runAt: again,
      },
      now,
    );
    return true;
  }
  await clearCharge(scope, visit, now);
  return false;
}

/**
 * Cancel the visit's open checkout, if any, and clear the handyman's hold on it with its event: the
 * clock may go on with no other change to the visit, and the database takes none without an event.
 */
async function clearCharge(scope: BusinessScope, visit: NightVisitRow, now: Date): Promise<void> {
  const open = await scope.tx
    .select({ id: checkouts.id })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.jobId, visit.visitJobId),
        eq(checkouts.status, 'open'),
      ),
    );
  for (const checkout of open) await cancelCheckout(scope, { checkoutId: checkout.id, by: NIGHT }, now);
  // Read again, not taken from `visit`: the clock clears a lapsed hold and then ends the visit with the
  // row it read first, and a hold already cleared has its event.
  const [held] = await scope.tx
    .select({ pendingBy: nightVisits.pendingBy, checkoutId: nightVisits.checkoutId })
    .from(nightVisits)
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, visit.id)));
  if (!held?.pendingBy) return;
  await scope.tx
    .update(nightVisits)
    .set({ pendingBy: null, pendingArrivalAt: null })
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, visit.id)));
  await appendEvent(scope, {
    type: 'night_visit.hold_cleared',
    actor: NIGHT,
    subjectId: visit.id,
    payload: { jobId: visit.jobId, partyId: held.pendingBy, checkoutId: held.checkoutId },
    // One hold to each checkout: a handyman who presses again after his hold cleared opens another.
    idempotencyKey: `night_visit.hold_cleared:${visit.id}:${held.checkoutId}`,
    occurredAt: now,
    jobId: visit.jobId,
    partyId: held.pendingBy,
  });
}

/** The visit is off: nobody goes, nobody is told he is coming, and he no longer sees the address. */
async function turnVisitOff(scope: BusinessScope, visit: NightVisitRow, by: Actor, now: Date): Promise<void> {
  await scope.tx
    .update(nightVisits)
    .set({ status: 'off', offeredTo: null, offerExpiresAt: null })
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, visit.id)));
  await appendEvent(scope, {
    type: 'night_visit.ended',
    actor: by,
    subjectId: visit.id,
    payload: { jobId: visit.jobId },
    idempotencyKey: `night_visit.ended:${visit.id}`,
    occurredAt: now,
    jobId: visit.jobId,
  });
}

/**
 * The desk cancelled a night visit's job after a handyman accepted it: the visit is off as if nobody
 * had taken it, and the repair's own booking is asked to run. The cancel itself frees the handyman,
 * closes the job and refunds the charge. Nothing happens for a job that is no night visit's, or a
 * visit already over.
 */
export async function endNightVisitByCancel(
  scope: BusinessScope,
  input: { visitJobId: string; by: Actor },
  now: Date,
): Promise<void> {
  const found = await nightVisitByJob(scope, input.visitJobId);
  if (!found) return;
  const [visit] = await scope.tx
    .select()
    .from(nightVisits)
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, found.id)))
    .for('update');
  if (!visit || ENDED.includes(visit.status as never)) return;
  await turnVisitOff(scope, visit, input.by, now);
  await runRepairBooking(scope, visit.jobId, `night_off:${visit.id}`, now);
}

/**
 * Nobody took it: the visit job is cancelled, the visit is off and the repair's own booking is asked
 * to run, as it would have without a visit. Nothing was charged.
 */
async function endVisit(scope: BusinessScope, visit: NightVisitRow, now: Date): Promise<void> {
  await clearCharge(scope, visit, now);
  await turnVisitOff(scope, visit, NIGHT, now);
  await resolveException(scope, {
    key: exceptionKey.unassigned(visit.visitJobId),
    resolution: 'cleared',
    by: NIGHT,
    at: now,
  });
  await transitionJobStage(scope, {
    jobId: visit.visitJobId,
    to: 'cancelled',
    by: NIGHT,
    evidence: `night_visit:${visit.id}`,
    at: now,
    columns: { closedAt: now },
  });
  await runRepairBooking(scope, visit.jobId, `night_off:${visit.id}`, now);
}

/** Ask the repair's own booking step to run, now that no visit stands in its way. */
async function runRepairBooking(scope: BusinessScope, repairJobId: string, key: string, now: Date) {
  const [version] = await scope.tx
    .select({ id: schema.quoteVersions.id })
    .from(schema.quoteVersions)
    .innerJoin(
      schema.quotes,
      and(
        eq(schema.quotes.businessId, schema.quoteVersions.businessId),
        eq(schema.quotes.id, schema.quoteVersions.quoteId),
      ),
    )
    .where(
      and(
        eq(schema.quoteVersions.businessId, scope.businessId),
        eq(schema.quotes.jobId, repairJobId),
        eq(schema.quoteVersions.status, 'approved'),
      ),
    )
    .orderBy(desc(schema.quoteVersions.versionNo))
    .limit(1);
  if (!version) return;
  await enqueueJob(
    scope,
    {
      type: 'landlord_plan.auto_book',
      payload: { jobId: repairJobId, versionId: version.id },
      dedupeKey: `landlord_plan.auto_book:${version.id}:${key}`,
      runAt: now,
    },
    now,
  );
}

export class NightVisitRefused extends Error {
  constructor(
    readonly refusal:
      | 'not_found'
      | 'not_offered'
      | 'too_late'
      | 'taken'
      | 'bad_arrival'
      | 'card_declined'
      | 'wrong_state'
      | 'not_payable'
      | 'photos_needed',
  ) {
    super(`the night visit was not changed: ${refusal}`);
    this.name = 'NightVisitRefused';
  }
}

/** Whether this handyman may take the visit now: he is the one being asked, or Ben has it and he is on call. */
async function mayAccept(scope: BusinessScope, visit: NightVisitRow, partyId: string, now: Date) {
  if (visit.status === 'offered') {
    if (visit.offeredTo !== partyId) return 'not_offered' as const;
    if (visit.offerExpiresAt && now > visit.offerExpiresAt) return 'too_late' as const;
    return null;
  }
  if (visit.status === 'with_ben') {
    if (visit.offerExpiresAt && now > visit.offerExpiresAt) return 'too_late' as const;
    const cover = await onCallCoverAt(scope, now);
    return cover.some((handyman) => handyman.partyId === partyId) ? null : ('not_offered' as const);
  }
  return 'taken' as const;
}

/**
 * A handyman accepts the visit and gives the time he will arrive. The visit is priced and its card
 * charged now, and only if the charge goes through does he become its lead: the tenant and the
 * landlord are then told his name and his time. Safe to repeat: a second press takes up the same
 * checkout, which the provider charges once.
 */
export async function acceptNightVisit(
  money: PlanMoney,
  input: { visitJobId: string; partyId: string; arrivalAt: Date },
  now: Date,
): Promise<'accepted' | 'waiting'> {
  if (
    !(input.arrivalAt.getTime() > now.getTime()) ||
    input.arrivalAt.getTime() > now.getTime() + ARRIVAL_WITHIN_MS
  )
    throw new NightVisitRefused('bad_arrival');
  const cards = money.provider.cards;
  if (!cards) throw new NightVisitRefused('card_declined');
  const prepared = await withBusiness(money.db, money.context, async (scope) => {
    const found = await nightVisitByJob(scope, input.visitJobId);
    if (!found) throw new NightVisitRefused('not_found');
    const [visit] = await scope.tx
      .select()
      .from(nightVisits)
      .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, found.id)))
      .for('update');
    if (!visit) throw new NightVisitRefused('not_found');
    if (visit.handymanPartyId === input.partyId) return { done: true as const, result: 'accepted' as const };
    const open = await scope.tx
      .select()
      .from(checkouts)
      .where(
        and(
          eq(checkouts.businessId, scope.businessId),
          eq(checkouts.jobId, visit.visitJobId),
          eq(checkouts.status, 'open'),
        ),
      );
    // His own press that is still being charged: it is taken up again whatever the clock says, since
    // the window was for pressing, and the charge started inside it.
    const retry = visit.pendingBy === input.partyId ? open[0] : undefined;
    if (visit.pendingBy && !retry) throw new NightVisitRefused('taken');
    if (!retry) {
      const refusal = await mayAccept(scope, visit, input.partyId, now);
      if (refusal) throw new NightVisitRefused(refusal);
    }
    const [visitJob] = await scope.tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, visit.visitJobId)))
      .for('update');
    const held = await cardPlanOf(scope, {
      customerPartyId: visitJob!.customerPartyId,
      propertyId: visitJob!.propertyId!,
    });
    if (!held) throw new NightVisitRefused('card_declined');
    const limit = Math.max(held.plan.emergencyLimitPence, held.plan.spendingLimitPence);
    if (retry) {
      if (retry.providerReference) return { done: true as const, result: 'waiting' as const };
      return { done: false as const, card: held.card, checkout: retry, visit };
    }
    // An earlier press's charge whose answer is not known, lost or still being taken, its hold since
    // gone, is asked after under its own key before anyone's new charge: a new one would ignore one the
    // card may have paid. Whatever the provider says but a refusal, this press is sent with it while
    // the visit is his to take.
    const unknown = await heldChargeCheckout(scope, visit.visitJobId);
    if (unknown) return { done: false as const, card: held.card, checkout: unknown, visit };
    if (open.length) throw new NightVisitRefused('taken');
    // A handyman who could not be paid for it is not sent: looked at now, before the card is charged.
    if (!(await canBePaid(scope, input.partyId, now))) throw new NightVisitRefused('not_payable');
    const quote = await writeMakeSafeQuote(
      scope,
      { jobId: visit.visitJobId, minutes: visit.minutes, limitPence: limit, by: NIGHT },
      now,
    );
    if (quote.outcome !== 'written') throw new NightVisitRefused('card_declined');
    const version = (await loadQuoteVersion(scope, quote.versionId))!;
    const kept = version.lines.filter((line) => line.status !== 'declined');
    const exact = pricedLinesOfQuote(kept);
    const { lines } = await steppedCharge(
      scope,
      version,
      kept.map((line) => line.lineKey),
      exact,
      exact.length,
    );
    const economics = await customerContribution(
      scope,
      version,
      kept.map((line) => line.lineKey),
      lines,
      { paymentOption: 'pay_in_full' },
    );
    const { checkout } = await openCheckout(
      scope,
      {
        jobId: visit.visitJobId,
        quoteVersionId: version.id,
        lines,
        bookingId: null,
        paymentOption: 'pay_in_full',
        expiresAt: minutesLater(now, HOLD_MINUTES),
        by: partyActor(input.partyId),
        // The emergency rate is charged as quoted: the pay-in-full discount is for work sold by choice.
        terms: { ...economics.terms, payInFullDiscountBps: 0 },
      },
      now,
    );
    await recordCheckoutEconomics(scope, {
      versionId: version.id,
      jobId: visit.visitJobId,
      checkoutId: checkout.id,
      basis: economics.basis,
      by: NIGHT,
    });
    await scope.tx
      .update(nightVisits)
      .set({ checkoutId: checkout.id, pendingBy: input.partyId, pendingArrivalAt: input.arrivalAt })
      .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, visit.id)));
    await appendEvent(scope, {
      type: 'night_visit.charge_started',
      actor: partyActor(input.partyId),
      subjectId: visit.id,
      payload: { jobId: visit.jobId, partyId: input.partyId, checkoutId: checkout.id },
      idempotencyKey: `night_visit.charge_started:${visit.id}:${checkout.id}`,
      occurredAt: now,
      jobId: visit.jobId,
      partyId: input.partyId,
    });
    return { done: false as const, card: held.card, checkout, visit };
  });
  if (prepared.done) return prepared.result;
  const { checkout, card, visit } = prepared;
  const result = await chargeOnce(
    money.db,
    money.context,
    { name: money.provider.name, cards },
    {
      idempotencyKey: `night-visit:${checkout.id}`,
      businessId: money.context.businessId,
      about: { jobId: checkout.jobId, checkoutId: checkout.id },
      amountPence: checkout.amountPence,
      currency: 'GBP',
      card,
      description: 'Handy Services night make-safe visit',
    },
    now,
    NIGHT,
  );
  const settled = await withBusiness(money.db, money.context, async (scope) => {
    // The visit before its checkout, whatever the answer, as the clock takes them (`runNightTick`).
    // The other way round, an answer recorded while the clock lapses this checkout has each wait for
    // the other, and an aborted answer leaves a charge the provider took unrecorded. Under the visit's
    // lock the clock also sees a pending charge's reference, and keeps the hold, or has run before it.
    const [row] = await scope.tx
      .select()
      .from(nightVisits)
      .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, visit.id)))
      .for('update');
    if (result.status === 'declined') {
      await cancelCheckout(scope, { checkoutId: checkout.id, by: NIGHT }, now);
      // The clock may have passed it on or ended it while the card was charged: a visit still on
      // offer is ended, as the declined card would decline the next handyman too; an ended one is not
      // ended twice, and one another handyman has taken is his.
      if (row!.status === 'offered' || row!.status === 'with_ben') await endVisit(scope, row!, now);
      // Returned, not thrown here: a throw would roll back the ending of the visit with it.
      return 'declined' as const;
    }
    const payment =
      result.status === 'held'
        ? null
        : { provider: money.provider.name, providerReference: result.reference, by: NIGHT };
    if (payment)
      await recordPaymentRequested(
        scope,
        { checkoutId: checkout.id, ...payment, payUrl: '/my-homes/plan' },
        now,
      );
    // Told when the charge no longer holds the visit: another handyman holds or took it, or his time ran out.
    const lost = [row!.pendingBy, row!.handymanPartyId].some((other) => other && other !== input.partyId)
      ? ('taken' as const)
      : ('too_late' as const);
    const sending = { partyId: input.partyId, arrivalAt: input.arrivalAt, checkoutId: checkout.id };
    if (!payment || result.status === 'held' || result.status === 'pending') {
      // Sent already with this charge, by a press of his that ran beside this one.
      if (row!.handymanPartyId === input.partyId && row!.checkoutId === checkout.id)
        return 'accepted' as const;
      // A charge the provider is still taking under his hold keeps the visit for him: the clock keeps
      // the hold while it is taken, and the provider's word that it went through sends him.
      if (result.status === 'pending' && row!.pendingBy === input.partyId && row!.checkoutId === checkout.id)
        return 'waiting' as const;
      // A night visit never goes untaken for want of the provider's answer (captain, 2 Jan 2027):
      // with the charge unanswered, or an earlier press's still being taken after its hold went, he is
      // sent while the visit is his to take, and the card is not charged again. Otherwise the charge
      // holds nothing, and money the provider later says it took is given back.
      if (!(await stillHis(scope, row!, input.partyId, checkout.id, now))) return lost;
      await sendBeforePaid(scope, row!, sending, now);
      return 'accepted' as const;
    }
    // A charge that took the money after its hold went, asked after by a press that may still take the
    // visit, is the visit's: he is sent with it, and no second charge is made.
    const adopted =
      !chargeHoldsVisit(row!, checkout.id) && (await stillHis(scope, row!, input.partyId, checkout.id, now));
    const settled = await settleVisitCharge(
      scope,
      adopted ? { ...row!, checkoutId: checkout.id, handymanPartyId: input.partyId } : row!,
      checkout.id,
      { ...payment, amountPence: checkout.amountPence, receivedAt: result.at },
      now,
    );
    if (adopted) {
      if (settled?.outcome === 'paid') await sendHandyman(scope, row!, sending, now);
      else await sendBeforePaid(scope, row!, sending, now);
      return 'accepted' as const;
    }
    if (settled?.outcome !== 'paid') return lost;
    await takenAfterPayment(scope, visit.id, now);
    return 'accepted' as const;
  });
  if (settled === 'declined') throw new NightVisitRefused('card_declined');
  if (settled === 'taken' || settled === 'too_late') throw new NightVisitRefused(settled);
  return settled;
}

/**
 * Whether a charge of this checkout is the visit's: its handyman's hold on the visit while it is
 * answered, or the visit he took with it. Once the clock has let that hold go, the charge is not.
 */
const chargeHoldsVisit = (visit: NightVisitRow, checkoutId: string) =>
  visit.checkoutId === checkoutId && (visit.pendingBy !== null || visit.handymanPartyId !== null);

/**
 * Settle a night visit's charge, with the visit locked: the provider has taken the money. A charge
 * that holds the visit settles as any checkout's. One the clock let go while it was answered bought
 * nothing, so its money is held unallocated and nothing is invoiced, which leaves the visit's job free
 * for the next handyman's charge. Money held unallocated, for that or because it was taken after its
 * window, goes back to the landlord's card (`refundNightVisitCharge`), and a hold it kept is let go.
 */
async function settleVisitCharge(
  scope: BusinessScope,
  visit: NightVisitRow,
  checkoutId: string,
  payment: CheckoutPayment,
  now: Date,
): Promise<SettledCheckout | null> {
  const settled = await settleCheckout(
    scope,
    chargeHoldsVisit(visit, checkoutId) ? payment : { ...payment, stands: false },
  );
  // A handyman sent before the charge was paid: Ben's card about it closes once it is.
  if (settled?.outcome === 'paid' && visit.handymanPartyId && visit.status !== 'off')
    await clearNightVisitUnpaid(scope, { visitId: visit.id, by: NIGHT, at: now });
  if (settled?.outcome !== 'unallocated' || !settled.recorded) return settled;
  await enqueueJob(
    scope,
    {
      type: 'night_visit.refund_charge',
      payload: { checkoutId },
      dedupeKey: `night_visit.refund_charge:${checkoutId}`,
      runAt: now,
    },
    now,
  );
  if (visit.checkoutId === checkoutId && visit.pendingBy) await clearCharge(scope, visit, now);
  return settled;
}

/**
 * The provider's later word that a checkout's payment went through, settled as `settleCheckout` does,
 * except that a night visit's charge is settled with its visit locked first, as the clock takes it,
 * and one the clock let go while it was answered is held and given back (`settleVisitCharge`).
 */
export async function settleCheckoutPayment(
  scope: BusinessScope,
  payment: CheckoutPayment,
  now: Date,
): Promise<SettledCheckout | null> {
  const [checkout] = await scope.tx
    .select({ id: checkouts.id, jobId: checkouts.jobId })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.provider, payment.provider),
        eq(checkouts.providerReference, payment.providerReference),
      ),
    );
  const found = checkout ? await nightVisitByJob(scope, checkout.jobId) : null;
  if (!checkout || !found) return settleCheckout(scope, payment);
  // Only a visit still open to a charge can change under this one, so only that is locked. A visit
  // taken or over is read as it stands: the desk's cancel takes its job before it, and must not wait here.
  const open = found.status === 'offered' || found.status === 'with_ben';
  const [visit] = open
    ? await scope.tx
        .select()
        .from(nightVisits)
        .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, found.id)))
        .for('update')
    : [found];
  return settleVisitCharge(scope, visit!, checkout.id, payment, now);
}

/**
 * Give the landlord back a night visit's charge that bought nothing: the money held unallocated on its
 * checkout (`settleVisitCharge`). The provider gives back that charge itself, and only its
 * confirmation is posted, from what the job holds unallocated, and closes the card the money raised.
 * A refund the provider refuses leaves that card on Ben's list; one it has not confirmed yet is thrown,
 * so the queue asks after it again. Nothing is asked once that money has gone back by another way.
 * Safe to repeat: the refund's effect key and the ledger each answer a retry with the first refund, and
 * a retry after a lost answer only asks the provider what it holds.
 */
export async function refundNightVisitCharge(
  money: PlanMoney,
  input: { checkoutId: string },
  now: Date,
): Promise<'refunded' | 'refused' | 'nothing'> {
  const cards = money.provider.cards;
  if (!cards) throw new Error("a night visit's charge is given back through the provider's saved cards");
  const held = await withBusiness(money.db, money.context, async (scope) => {
    const [checkout] = await scope.tx
      .select()
      .from(checkouts)
      .where(and(eq(checkouts.businessId, scope.businessId), eq(checkouts.id, input.checkoutId)));
    if (!checkout?.unallocatedEntryId || !checkout.providerReference) return null;
    if (checkout.provider !== money.provider.name) return null;
    const unallocated = await accountBalance(scope, 'unallocated_receipts', { jobId: checkout.jobId });
    if (unallocated < checkout.amountPence) return null;
    return {
      jobId: checkout.jobId,
      reference: checkout.providerReference,
      amountPence: checkout.amountPence,
    };
  });
  if (!held) return 'nothing';
  const refund = await cardRefundOnce(
    money.db,
    money.context,
    { name: money.provider.name, cards },
    {
      idempotencyKey: `night-visit-refund:${input.checkoutId}`,
      businessId: money.context.businessId,
      reference: held.reference,
      amountPence: held.amountPence,
    },
    { subjectRef: `job:${held.jobId}` },
    now,
    NIGHT,
  );
  if (!refund || refund.status === 'pending')
    throw new Error("the provider has not confirmed a night visit's refund yet");
  if (refund.status !== 'succeeded') return 'refused';
  await withBusiness(money.db, money.context, async (scope) => {
    await refundCustomer(scope, {
      jobId: held.jobId,
      amountPence: refund.amountPence,
      by: NIGHT,
      at: refund.succeededAt ?? now,
      idempotencyKey: `night_visit_charge:${input.checkoutId}`,
      from: 'unallocated',
    });
    await resolveException(scope, {
      key: exceptionKey.unallocatedPayment(input.checkoutId),
      resolution: 'refunded',
      by: NIGHT,
      at: now,
    });
  });
  return 'refunded';
}

/** Everything that follows the charge settling, whichever way the settlement arrived. */
async function takenAfterPayment(scope: BusinessScope, visitId: string, now: Date): Promise<void> {
  const [visit] = await scope.tx
    .select()
    .from(nightVisits)
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, visitId)))
    .for('update');
  // An ended visit stays ended: a charge that no longer held it was held and given back, not booked.
  if (!visit || visit.handymanPartyId || !visit.pendingBy || !visit.pendingArrivalAt) return;
  if (visit.status !== 'offered' && visit.status !== 'with_ben') return;
  await clearPaymentFailed(scope, { jobId: visit.visitJobId, stage: 'deposit', by: NIGHT, at: now });
  await sendHandyman(
    scope,
    visit,
    { partyId: visit.pendingBy, arrivalAt: visit.pendingArrivalAt, checkoutId: visit.checkoutId },
    now,
  );
}

/**
 * Whether his press may still take the visit with this checkout's charge, with the visit locked: the
 * charge holds the visit for him, or nobody holds or has it and the visit is still his to take.
 */
async function stillHis(
  scope: BusinessScope,
  visit: NightVisitRow,
  partyId: string,
  checkoutId: string,
  now: Date,
): Promise<boolean> {
  if (visit.status !== 'offered' && visit.status !== 'with_ben') return false;
  if (visit.handymanPartyId) return false;
  if (visit.pendingBy) return visit.pendingBy === partyId && visit.checkoutId === checkoutId;
  return (await mayAccept(scope, visit, partyId, now)) === null;
}

/**
 * He is sent before the visit's charge is paid, which is then the visit's charge: a later payment of
 * it settles as the visit's price, and the card is never charged again for the visit. Ben checks the
 * charge (`raiseNightVisitUnpaid`).
 */
async function sendBeforePaid(
  scope: BusinessScope,
  visit: NightVisitRow,
  input: { partyId: string; arrivalAt: Date; checkoutId: string },
  now: Date,
): Promise<void> {
  await sendHandyman(scope, visit, input, now);
  await raiseNightVisitUnpaid(scope, { jobId: visit.visitJobId, visitId: visit.id, by: NIGHT, at: now });
}

/** He is the visit's lead: its job is accepted, and the tenant and the landlord are told he is coming. */
async function sendHandyman(
  scope: BusinessScope,
  visit: NightVisitRow,
  input: { partyId: string; arrivalAt: Date; checkoutId: string | null },
  now: Date,
): Promise<void> {
  const { partyId, arrivalAt } = input;
  await transitionJobStage(scope, {
    jobId: visit.visitJobId,
    to: 'accepted',
    by: NIGHT,
    evidence: `night_visit:${visit.id}`,
    at: now,
  });
  await assignLead(
    scope,
    { jobId: visit.visitJobId, contractorPartyId: partyId, by: partyActor(partyId) },
    now,
    { tellCustomer: false, tellHandyman: false },
  );
  await scope.tx
    .update(nightVisits)
    .set({
      status: 'accepted',
      handymanPartyId: partyId,
      checkoutId: input.checkoutId,
      acceptedAt: now,
      arrivalAt,
      pendingBy: null,
      pendingArrivalAt: null,
      offeredTo: null,
      offerExpiresAt: null,
    })
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, visit.id)));
  await appendEvent(scope, {
    type: 'night_visit.accepted',
    actor: partyActor(partyId),
    subjectId: visit.id,
    payload: { jobId: visit.jobId, partyId, arrivalAt: arrivalAt.toISOString() },
    idempotencyKey: `night_visit.accepted:${visit.id}`,
    occurredAt: now,
    jobId: visit.jobId,
    partyId,
  });
  await enqueueJob(
    scope,
    {
      type: 'night_visit.told',
      payload: { visitId: visit.id, phase: 'accepted' },
      dedupeKey: `night_visit.told:${visit.id}:accepted`,
      runAt: now,
    },
    now,
  );
}

/**
 * The provider's later word that a night visit's charge settled: the handyman's accept was waiting on
 * it. Any other checkout is left alone. Safe to repeat.
 */
export async function noteNightVisitPaid(scope: BusinessScope, checkoutId: string, now: Date): Promise<void> {
  const [visit] = await scope.tx
    .select({ id: nightVisits.id })
    .from(nightVisits)
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.checkoutId, checkoutId)));
  if (visit) await takenAfterPayment(scope, visit.id, now);
}

async function ownVisit(scope: BusinessScope, visitJobId: string, partyId: string) {
  const found = await nightVisitByJob(scope, visitJobId);
  if (!found || found.handymanPartyId !== partyId) throw new NightVisitRefused('not_found');
  // The job first, then the visit, as the desk's cancel takes them: a cancel that lands first has
  // turned the visit off by the time it is read here, so the handyman is refused as for any visit off.
  await lockJobRow(scope, visitJobId);
  const [visit] = await scope.tx
    .select()
    .from(nightVisits)
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, found.id)))
    .for('update');
  return visit!;
}

/** The handyman is at the home. Marked again, it changes nothing. */
export async function reachNightVisit(
  scope: BusinessScope,
  input: { visitJobId: string; partyId: string },
  now: Date,
): Promise<void> {
  const visit = await ownVisit(scope, input.visitJobId, input.partyId);
  if (visit.status === 'reached' || visit.status === 'safe') return;
  if (visit.status !== 'accepted') throw new NightVisitRefused('wrong_state');
  await scope.tx
    .update(nightVisits)
    .set({ status: 'reached', reachedAt: now })
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, visit.id)));
  await transitionJobStage(scope, {
    jobId: visit.visitJobId,
    to: 'in_progress',
    by: partyActor(input.partyId),
    evidence: `night_visit:${visit.id}`,
    at: now,
  });
  await appendEvent(scope, {
    type: 'night_visit.reached',
    actor: partyActor(input.partyId),
    subjectId: visit.id,
    payload: { jobId: visit.jobId, partyId: input.partyId },
    idempotencyKey: `night_visit.reached:${visit.id}`,
    occurredAt: now,
    jobId: visit.jobId,
    partyId: input.partyId,
  });
}

/**
 * The handyman has made the home safe: his before and after photos are on the visit's job. The tenant
 * and the landlord are told, and the repair is booked in working hours by its own booking step, on its
 * own price, never on this visit's charge, unless he filed a video of what is left: Handy prices that
 * from the video as a new price on the repair (`night_visit.price_rest`), and Ben only when it cannot.
 * Marked again, it changes nothing.
 */
export async function makeNightVisitSafe(
  scope: BusinessScope,
  input: { visitJobId: string; partyId: string },
  now: Date,
): Promise<void> {
  const visit = await ownVisit(scope, input.visitJobId, input.partyId);
  if (visit.status === 'safe') return;
  if (visit.status !== 'reached') throw new NightVisitRefused('wrong_state');
  const photos = await scope.tx
    .select({ kind: documents.kind })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, visit.visitJobId),
        inArray(documents.kind, ['before', 'after']),
      ),
    );
  const kinds = new Set(photos.map((photo) => photo.kind));
  if (!kinds.has('before') || !kinds.has('after')) throw new NightVisitRefused('photos_needed');
  if (visit.payPence > 0) {
    const pay = {
      contractorPartyId: input.partyId,
      labourPence: visit.payPence,
      materialsPence: 0,
      cisInScope: NIGHT_VISIT_WITHIN_CIS,
      signedOffAt: now,
    };
    await writePayout(scope, {
      jobId: visit.visitJobId,
      by: NIGHT,
      ...pay,
      ...(await payoutTerms(scope, pay)),
    });
  }
  await scope.tx
    .update(nightVisits)
    .set({ status: 'safe', safeAt: now })
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, visit.id)));
  await transitionJobStage(scope, {
    jobId: visit.visitJobId,
    to: 'done',
    by: partyActor(input.partyId),
    evidence: `night_visit:${visit.id}`,
    at: now,
  });
  await appendEvent(scope, {
    type: 'night_visit.made_safe',
    actor: partyActor(input.partyId),
    subjectId: visit.id,
    payload: { jobId: visit.jobId, partyId: input.partyId },
    idempotencyKey: `night_visit.made_safe:${visit.id}`,
    occurredAt: now,
    jobId: visit.jobId,
    partyId: input.partyId,
  });
  await enqueueJob(
    scope,
    {
      type: 'night_visit.told',
      payload: { visitId: visit.id, phase: 'safe' },
      dedupeKey: `night_visit.told:${visit.id}:safe`,
      runAt: now,
    },
    now,
  );
  // A video of what is left to fix means Handy prices the repair from it, not that it is booked at its standing price.
  if (await restVideoOf(scope, visit.visitJobId))
    await enqueueJob(
      scope,
      {
        type: 'night_visit.price_rest',
        payload: { visitId: visit.id },
        dedupeKey: `night_visit.price_rest:${visit.id}`,
        runAt: now,
      },
      now,
    );
  else await runRepairBooking(scope, visit.jobId, `night_safe:${visit.id}`, now);
}

/** The video of what is left to fix that the visit's handyman filed on the visit's job, if he did. */
async function restVideoOf(scope: BusinessScope, visitJobId: string) {
  const [video] = await scope.tx
    .select({ id: documents.id, storageKey: documents.storageKey })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, visitJobId),
        eq(documents.kind, 'extra_work_video'),
        isNull(documents.erasedAt),
      ),
    )
    .orderBy(asc(documents.createdAt))
    .limit(1);
  return video ?? null;
}

/**
 * What Handy needs to price what a made-safe home still needs: the repair, the version that stands on
 * it and the handyman's video. Null once the visit is not safe, or filed no video.
 */
export async function nightVisitRestToPrice(scope: BusinessScope, visitId: string) {
  const [visit] = await scope.tx
    .select()
    .from(nightVisits)
    .where(and(eq(nightVisits.businessId, scope.businessId), eq(nightVisits.id, visitId)));
  if (visit?.status !== 'safe') return null;
  const video = await restVideoOf(scope, visit.visitJobId);
  if (!video) return null;
  const [standing] = await scope.tx
    .select({ id: schema.quoteVersions.id })
    .from(schema.quoteVersions)
    .innerJoin(
      schema.quotes,
      and(
        eq(schema.quotes.businessId, schema.quoteVersions.businessId),
        eq(schema.quotes.id, schema.quoteVersions.quoteId),
      ),
    )
    .where(
      and(
        eq(schema.quoteVersions.businessId, scope.businessId),
        eq(schema.quotes.jobId, visit.jobId),
        eq(schema.quoteVersions.status, 'approved'),
      ),
    )
    .orderBy(desc(schema.quoteVersions.versionNo))
    .limit(1);
  const [job] = await scope.tx
    .select({ scope: schema.jobs.scope })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, visit.jobId)));
  return {
    jobId: visit.jobId,
    video,
    standingVersionId: standing?.id ?? null,
    scopeLines: ((job?.scope as { lines?: unknown } | null)?.lines ?? []) as unknown[],
  };
}

/** Handy could not price what is left from the video: Ben prices it from his card, which shows the video. */
export async function escalateNightVisitRest(scope: BusinessScope, input: { visitId: string }, at: Date) {
  const rest = await nightVisitRestToPrice(scope, input.visitId);
  if (!rest) return false;
  await raiseNightVisitMore(scope, {
    jobId: rest.jobId,
    visitId: input.visitId,
    videoId: rest.video.id,
    by: NIGHT,
    at,
  });
  return true;
}

/**
 * The night visits at a home, newest first, with the moments its record keeps. `taken` leaves out
 * a visit nobody accepted, which the landlord was never charged for and has nothing to read about.
 */
export async function nightVisitsOfHome(
  scope: BusinessScope,
  propertyId: string,
  sign: PhotoSigner,
  only?: 'taken',
) {
  const rows = await scope.tx
    .select({
      id: nightVisits.id,
      visitJobId: nightVisits.visitJobId,
      status: nightVisits.status,
      pricePence: nightVisits.pricePence,
      reportedAt: nightVisits.reportedAt,
      acceptedAt: nightVisits.acceptedAt,
      arrivalAt: nightVisits.arrivalAt,
      reachedAt: nightVisits.reachedAt,
      safeAt: nightVisits.safeAt,
      handymanName: parties.displayName,
    })
    .from(nightVisits)
    .leftJoin(
      parties,
      and(eq(parties.businessId, nightVisits.businessId), eq(parties.id, nightVisits.handymanPartyId)),
    )
    .where(
      and(
        eq(nightVisits.businessId, scope.businessId),
        eq(nightVisits.propertyId, propertyId),
        ...(only === 'taken' ? [isNotNull(nightVisits.handymanPartyId)] : []),
      ),
    )
    .orderBy(desc(nightVisits.reportedAt));
  const withPhotos = [];
  for (const row of rows) {
    const stored = await scope.tx
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.businessId, scope.businessId),
          eq(documents.jobId, row.visitJobId),
          inArray(documents.kind, ['before', 'after']),
        ),
      )
      .orderBy(asc(documents.id));
    const photos = [];
    for (const photo of stored)
      photos.push({ id: photo.id, kind: photo.kind, url: photo.erasedAt ? null : await sign(photo) });
    withPhotos.push({ ...row, status: row.status as NightVisitStatus, photos });
  }
  return withPhotos;
}

/**
 * What the handyman sees of a night visit: before he accepts, only the area and the pay, since the
 * door is given once the card has been charged; after, the address, his time and the photos so far.
 */
export async function nightVisitForHandyman(
  scope: BusinessScope,
  input: { visitJobId: string; partyId: string },
  now: Date,
) {
  const visit = await nightVisitByJob(scope, input.visitJobId);
  if (!visit) throw new NightVisitRefused('not_found');
  // A visit called off is nobody's to go to, so its door is given to nobody.
  const mine = visit.handymanPartyId === input.partyId && visit.status !== 'off';
  if (!mine && (await mayAccept(scope, visit, input.partyId, now))) throw new NightVisitRefused('not_found');
  const [home] = await scope.tx
    .select({ address: schema.properties.address, postcode: schema.properties.postcode })
    .from(schema.properties)
    .where(
      and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, visit.propertyId)),
    );
  const address = (home?.address ?? {}) as Record<string, unknown>;
  const town = typeof address.town === 'string' ? address.town.trim() : '';
  const outward = home?.postcode?.trim().split(/\s+/)[0] ?? '';
  const photos = await scope.tx
    .select({ id: documents.id, kind: documents.kind })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, visit.visitJobId),
        inArray(documents.kind, ['before', 'after']),
      ),
    )
    .orderBy(asc(documents.id));
  return {
    visitJobId: visit.visitJobId,
    status: visit.status as NightVisitStatus,
    area: [town, outward].filter(Boolean).join(' ') || null,
    minutes: visit.minutes,
    payPence: visit.payPence,
    answerBy: !mine && visit.offerExpiresAt ? visit.offerExpiresAt.toISOString() : null,
    arrivalAt: mine && visit.arrivalAt ? visit.arrivalAt.toISOString() : null,
    address: mine
      ? {
          line1: typeof address.line1 === 'string' ? address.line1 : null,
          line2: typeof address.line2 === 'string' ? address.line2 : null,
          town: town || null,
          postcode: home?.postcode ?? null,
        }
      : null,
    photos,
  };
}

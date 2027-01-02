/**
 * The landlord plan: joining, the saved card, one charge a month, leaving and the limits (contracts'
 * `landlord-plan.ts` holds its rules and the agreement). The card lives with the payment provider.
 *
 * A call to the provider is never made inside a transaction. What it answers is recorded afterwards,
 * and every path that can record it (the answer, the webhook, the clock) ends in `settleCharge`,
 * which posts a charge to the ledger once.
 */
import { randomUUID } from 'node:crypto';
import {
  LANDLORD_AGREEMENT,
  LANDLORD_PLAN,
  joinPricePence,
  exceptionKey,
  homeMonthlyPence,
  joiningRoomFeePence,
  systemActor,
  type Actor,
  type CardDeclineReason,
  type LandlordPlanEndReason,
  type LandlordPlanNotice,
  type LandlordPlanRefusal,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  unsettledEffects,
  withBusiness,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { raisePlanPaymentFailed, resolveException } from '@handy-os/desk';
import { daysAfter, leavingOn, planPeriodAt, planPeriodStart } from '@handy-os/domain';
import { homesOf, landlordById } from '@handy-os/identity';
import { and, asc, desc, eq, gt, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { ukDate } from './dates';
import { cardRefundOnce, chargeOnce, oweCardRefund, payableOnce, settleReceipt } from './effects';
import { credit, debit, postEntry } from './ledger';
import type { CardPageOutcome, CardRefund, PaymentProvider, SavedCards } from './provider';
import { loadVatAccounting } from './settings';
import { TODAYS_VAT_RATE_BPS, vatDueOnPayment, vatInGross, chargesVat } from './vat';

const { landlordPlans, landlordPlanHomes, landlordCharges, ledgerPostings } = schema;

export type LandlordPlanRow = typeof landlordPlans.$inferSelect;
export type LandlordChargeRow = typeof landlordCharges.$inferSelect;

export class LandlordPlanRefusedError extends Error {
  constructor(readonly why: LandlordPlanRefusal) {
    super(`the landlord plan refused: ${why}`);
    this.name = 'LandlordPlanRefusedError';
  }
}

/** What reaching the provider needs: the database, the business and the provider. */
export interface PlanMoney {
  db: Database;
  context: { businessId: string };
  provider: PaymentProvider;
}

const BILLING: Actor = systemActor('landlord_plan');

/** How long a try may be at the provider before another worker takes it for lost and tries again. */
const TRY_LOST_AFTER_MS = 10 * 60_000;

function cardsOf(provider: PaymentProvider): SavedCards {
  if (!provider.cards) throw new LandlordPlanRefusedError('cards_unavailable');
  return provider.cards;
}

const planIs = (scope: BusinessScope, planId: string) =>
  and(eq(landlordPlans.businessId, scope.businessId), eq(landlordPlans.id, planId));
const chargeIs = (scope: BusinessScope, chargeId: string) =>
  and(eq(landlordCharges.businessId, scope.businessId), eq(landlordCharges.id, chargeId));

async function lockPlan(scope: BusinessScope, planId: string): Promise<LandlordPlanRow> {
  const [plan] = await scope.tx.select().from(landlordPlans).where(planIs(scope, planId)).for('update');
  if (!plan) throw new LandlordPlanRefusedError('no_plan');
  return plan;
}

async function chargeById(scope: BusinessScope, chargeId: string): Promise<LandlordChargeRow | null> {
  const [charge] = await scope.tx.select().from(landlordCharges).where(chargeIs(scope, chargeId));
  return charge ?? null;
}

/** The landlord's plan: the one that has not ended, or else the last one. */
export async function planOfLandlord(
  scope: BusinessScope,
  landlordId: string,
): Promise<LandlordPlanRow | null> {
  const rows = await scope.tx
    .select()
    .from(landlordPlans)
    .where(and(eq(landlordPlans.businessId, scope.businessId), eq(landlordPlans.landlordId, landlordId)))
    .orderBy(desc(landlordPlans.createdAt), desc(landlordPlans.id));
  return rows.find((plan) => plan.status !== 'ended') ?? rows[0] ?? null;
}

/**
 * The homes on this landlord's running plan: what the rental-database pack is part of. A plan that
 * is still joining or has ended covers none; one that is leaving covers its homes until it ends.
 */
export async function activePlanHomeIds(scope: BusinessScope, landlordId: string): Promise<string[]> {
  const plan = await planOfLandlord(scope, landlordId);
  return plan?.status === 'active' ? planHomeIds(scope, plan.id) : [];
}

export async function planHomeIds(scope: BusinessScope, planId: string): Promise<string[]> {
  const rows = await scope.tx
    .select({ propertyId: landlordPlanHomes.propertyId })
    .from(landlordPlanHomes)
    .where(
      and(
        eq(landlordPlanHomes.businessId, scope.businessId),
        eq(landlordPlanHomes.planId, planId),
        isNull(landlordPlanHomes.removedAt),
      ),
    )
    .orderBy(asc(landlordPlanHomes.addedAt), asc(landlordPlanHomes.id));
  return rows.map((row) => row.propertyId);
}

export async function planCharges(scope: BusinessScope, planId: string): Promise<LandlordChargeRow[]> {
  return scope.tx
    .select()
    .from(landlordCharges)
    .where(and(eq(landlordCharges.businessId, scope.businessId), eq(landlordCharges.planId, planId)))
    .orderBy(asc(landlordCharges.periodNumber));
}

/** The oldest month still waiting for its money. */
export const owedCharge = (charges: readonly LandlordChargeRow[]) =>
  charges.find((charge) => charge.status === 'due' || charge.status === 'failed') ?? null;

/**
 * The homes a month is charged for: those on the plan on its payment date, by the dates they were put
 * on and taken off, and still the landlord's. A home added after that date is first charged for the
 * month after it; one taken off on or before it is not charged for it.
 */
export async function homesForMonth(
  scope: BusinessScope,
  plan: LandlordPlanRow,
  periodStart: string,
): Promise<MonthHomes> {
  const none = { homes: [], homePence: [], pence: 0 };
  const landlord = await landlordById(scope, plan.landlordId);
  if (!landlord) return none;
  const held = new Map(
    (await homesOf(scope, landlord.partyId)).map((home) => [home.propertyId, home.letRooms]),
  );
  const rows = await scope.tx
    .select()
    .from(landlordPlanHomes)
    .where(and(eq(landlordPlanHomes.businessId, scope.businessId), eq(landlordPlanHomes.planId, plan.id)))
    .orderBy(asc(landlordPlanHomes.addedAt), asc(landlordPlanHomes.id));
  const on = rows.filter(
    (row) => ukDate(row.addedAt) <= periodStart && (!row.removedAt || ukDate(row.removedAt) > periodStart),
  );
  // The let rooms are those on the home's record when the month is worked out, and no history of them is
  // kept: a count changed later moves only the months raised after it, and a raised month keeps its prices.
  const priced = new Map<string, number>();
  for (const row of on)
    if (held.has(row.propertyId) && !priced.has(row.propertyId))
      priced.set(
        row.propertyId,
        homeMonthlyPence(row.joinedPence, row.joinedRoomFeePence, held.get(row.propertyId) ?? null),
      );
  const homePence = [...priced.values()];
  return { homes: [...priced.keys()], homePence, pence: homePence.reduce((sum, pence) => sum + pence, 0) };
}

type MonthHomes = { homes: string[]; homePence: number[]; pence: number };

/**
 * The months not yet raised that the plan owes as of `at`, oldest first, each with its own homes: every
 * month since the last one raised, up to the current one, or up to the last before the day a plan that
 * was left ended. A month with no homes is passed over, never charged later.
 */
export async function monthsToRaise(
  scope: BusinessScope,
  plan: LandlordPlanRow,
  at: Date,
): Promise<Array<{ periodNumber: number; periodStart: string } & MonthHomes>> {
  if (!plan.joinedOn) return [];
  let last: number;
  if (plan.status === 'active') last = planPeriodAt(plan.joinedOn, ukDate(at));
  else if (plan.status === 'ended' && plan.endReason === 'left' && plan.endsOn)
    last = Math.min(planPeriodAt(plan.joinedOn, ukDate(at)), planPeriodAt(plan.joinedOn, plan.endsOn) - 1);
  else return [];
  const charges = await planCharges(scope, plan.id);
  const owed: Array<{ periodNumber: number; periodStart: string } & MonthHomes> = [];
  for (
    let number = Math.max(0, ...charges.map((charge) => charge.periodNumber)) + 1;
    number <= last;
    number += 1
  ) {
    const periodStart = planPeriodStart(plan.joinedOn, number);
    const month = await homesForMonth(scope, plan, periodStart);
    if (month.homes.length) owed.push({ periodNumber: number, periodStart, ...month });
  }
  return owed;
}

export async function queuePlanNotice(
  scope: BusinessScope,
  planId: string,
  notice: LandlordPlanNotice,
  key: string,
  at: Date,
): Promise<void> {
  await enqueueJob(
    scope,
    {
      type: 'landlord_plan.notice',
      payload: { planId, notice, key },
      dedupeKey: `landlord_plan.${notice}:${key}`,
      runAt: at,
    },
    at,
  );
}

async function putHomeOn(
  scope: BusinessScope,
  planId: string,
  propertyId: string,
  by: Actor,
  at: Date,
  agreementVersion: number,
  visits: boolean,
  freeMonth = false,
) {
  const rowId = randomUUID();
  await scope.tx.insert(landlordPlanHomes).values({
    id: rowId,
    businessId: scope.businessId,
    planId,
    propertyId,
    addedAt: at,
    freeMonth,
    joinedPence: joinPricePence(visits),
    // A landlord still on an earlier version agreed to a price with no room fee.
    joinedRoomFeePence: joiningRoomFeePence(agreementVersion),
  });
  await appendEvent(scope, {
    type: 'landlord_plan_home.added',
    actor: by,
    subjectId: rowId,
    payload: { planId, propertyId },
    idempotencyKey: `landlord_plan_home.added:${rowId}`,
    occurredAt: at,
  });
}

async function raiseCharge(
  scope: BusinessScope,
  plan: LandlordPlanRow,
  input: {
    periodNumber: number;
    periodStart: string;
    homes: string[];
    homePence: number[];
    pence: number;
    tryOn: string;
    at: Date;
  },
): Promise<string> {
  const chargeId = randomUUID();
  const { pence } = input;
  await scope.tx.insert(landlordCharges).values({
    id: chargeId,
    businessId: scope.businessId,
    planId: plan.id,
    periodNumber: input.periodNumber,
    periodStart: input.periodStart,
    pence,
    homes: input.homes,
    homePence: input.homePence,
    tryOn: input.tryOn,
  });
  await appendEvent(scope, {
    type: 'landlord_charge.raised',
    actor: BILLING,
    subjectId: chargeId,
    payload: { planId: plan.id, periodStart: input.periodStart, pence, homes: input.homes.length },
    idempotencyKey: `landlord_charge.raised:${plan.id}:${input.periodNumber}`,
    occurredAt: input.at,
  });
  return chargeId;
}

async function voidCharge(scope: BusinessScope, chargeId: string, by: Actor, at: Date) {
  await scope.tx
    .update(landlordCharges)
    .set({ status: 'void', tryOn: null, tryingSince: null })
    .where(chargeIs(scope, chargeId));
  await appendEvent(scope, {
    type: 'landlord_charge.voided',
    actor: by,
    subjectId: chargeId,
    payload: {},
    idempotencyKey: `landlord_charge.voided:${chargeId}`,
    occurredAt: at,
  });
  await resolveException(scope, {
    key: exceptionKey.planPaymentFailed(chargeId),
    resolution: 'cleared',
    by,
    at,
  });
}

async function endPlan(
  scope: BusinessScope,
  plan: LandlordPlanRow,
  input: { reason: LandlordPlanEndReason; endsOn: string; by: Actor; at: Date },
): Promise<void> {
  await scope.tx
    .update(landlordPlans)
    .set({
      status: 'ended',
      endReason: input.reason,
      endedAt: input.at,
      endsOn: input.endsOn,
      cardPage: null,
      cardPageExpiresAt: null,
    })
    .where(planIs(scope, plan.id));
  await appendEvent(scope, {
    type: 'landlord_plan.ended',
    actor: input.by,
    subjectId: plan.id,
    payload: { reason: input.reason },
    idempotencyKey: `landlord_plan.ended:${plan.id}`,
    occurredAt: input.at,
  });
  // A month the landlord had stays owed after leaving; cooling off or never joining owes nothing.
  if (input.reason !== 'left')
    for (const charge of await planCharges(scope, plan.id))
      if (charge.status === 'due' || charge.status === 'failed')
        await voidCharge(scope, charge.id, input.by, input.at);
  await forgetCard(scope, plan.id, input.at, input.reason === 'erased');
  // Still holding the card after forgetCard means months are still to be taken: say so, not that
  // nothing more will be.
  if (input.reason !== 'not_completed' && input.reason !== 'erased') {
    const owing = (await lockPlan(scope, plan.id)).cardMethod !== null;
    await queuePlanNotice(scope, plan.id, owing ? 'ended_owing' : 'ended', plan.id, input.at);
  }
}

/**
 * The saved card is kept only while the plan runs or still owes: after that nothing could use it. A
 * plan that was left owes its months up to the day it ended, raised or not, so it keeps the card until
 * they are paid; `erased` lets it go whatever is owed.
 */
async function forgetCard(scope: BusinessScope, planId: string, at: Date, erased = false) {
  const plan = await lockPlan(scope, planId);
  if (plan.status !== 'ended' || !plan.cardMethod) return;
  if (
    !erased &&
    (owedCharge(await planCharges(scope, planId)) || (await monthsToRaise(scope, plan, at)).length)
  )
    return;
  await scope.tx
    .update(landlordPlans)
    .set({ cardCustomer: null, cardMethod: null, cardBrand: null, cardLast4: null })
    .where(planIs(scope, planId));
  await appendEvent(scope, {
    type: 'landlord_plan.card_forgotten',
    actor: BILLING,
    subjectId: planId,
    payload: {},
    idempotencyKey: `landlord_plan.card_forgotten:${planId}:${at.getTime()}`,
    occurredAt: at,
  });
}

/**
 * End everything a landlord who asked to be erased has on the plan: nothing more is taken, a month
 * still owed is dropped and the saved card is let go.
 */
export async function endPlansForErasure(
  scope: BusinessScope,
  input: { landlordId: string; by: Actor; now: Date },
): Promise<void> {
  const theirs = await scope.tx
    .select({ id: landlordPlans.id })
    .from(landlordPlans)
    .where(
      and(eq(landlordPlans.businessId, scope.businessId), eq(landlordPlans.landlordId, input.landlordId)),
    );
  for (const { id } of theirs) {
    const plan = await lockPlan(scope, id);
    if (plan.status !== 'ended') {
      await endPlan(scope, plan, {
        reason: 'erased',
        endsOn: ukDate(input.now),
        by: input.by,
        at: input.now,
      });
      continue;
    }
    for (const charge of await planCharges(scope, id))
      if (charge.status === 'due' || charge.status === 'failed')
        await voidCharge(scope, charge.id, input.by, input.now);
    await forgetCard(scope, id, input.now, true);
  }
}

/** How long a try at joining holds its founding homes before an unfinished one lets them go. */
const FOUNDING_HOLD_DAYS = 3;

const heldSince = (now: Date) => new Date(now.getTime() - FOUNDING_HOLD_DAYS * 86_400_000);

/**
 * The homes already given their free month, each counted once however many plans they have been on. A
 * try at joining that was never completed gives its homes back, at once when it is closed and after
 * `FOUNDING_HOLD_DAYS` if it is only left, unless its card page is still open.
 */
export async function foundingHomesGiven(scope: BusinessScope, now: Date): Promise<Set<string>> {
  return new Set((await foundingRows(scope, now)).map((row) => row.propertyId));
}

function foundingRows(scope: BusinessScope, now: Date) {
  return scope.tx
    .select({ propertyId: landlordPlanHomes.propertyId, landlordId: landlordPlans.landlordId })
    .from(landlordPlanHomes)
    .innerJoin(
      landlordPlans,
      and(
        eq(landlordPlans.businessId, landlordPlanHomes.businessId),
        eq(landlordPlans.id, landlordPlanHomes.planId),
      ),
    )
    .where(
      and(
        eq(landlordPlanHomes.businessId, scope.businessId),
        eq(landlordPlanHomes.freeMonth, true),
        // A plan that started, or a try still held: closed, erased or left-and-lapsed tries give theirs back.
        or(
          isNotNull(landlordPlans.joinedOn),
          and(
            eq(landlordPlans.status, 'joining'),
            or(gt(landlordPlans.agreedAt, heldSince(now)), gt(landlordPlans.cardPageExpiresAt, now)),
          ),
        ),
      ),
    );
}

export async function foundingHomesTaken(scope: BusinessScope, now: Date): Promise<number> {
  return (await foundingHomesGiven(scope, now)).size;
}

export interface PlanProgress {
  joined: boolean;
  paidMonth: boolean;
  foundingHomes: number;
  foundingPaying: number;
}

/**
 * How far each landlord with a plan has come, by landlord id: for Ben's proof strip. A founding home is
 * paying once a paid month has charged for it, which is never its free first one.
 */
export async function landlordPlanProgress(
  scope: BusinessScope,
  now: Date,
): Promise<Map<string, PlanProgress>> {
  const plans = await scope.tx
    .select({ id: landlordPlans.id, landlordId: landlordPlans.landlordId, joinedOn: landlordPlans.joinedOn })
    .from(landlordPlans)
    .where(eq(landlordPlans.businessId, scope.businessId));
  const paid = await scope.tx
    .select({ planId: landlordCharges.planId, homes: landlordCharges.homes })
    .from(landlordCharges)
    .where(and(eq(landlordCharges.businessId, scope.businessId), eq(landlordCharges.status, 'paid')));
  const founding = await foundingRows(scope, now);
  return new Map(
    plans.map(({ landlordId }) => {
      const theirs = plans.filter((plan) => plan.landlordId === landlordId);
      const ids = new Set(theirs.map((plan) => plan.id));
      const months = paid.filter((charge) => ids.has(charge.planId));
      const charged = new Set(months.flatMap((charge) => charge.homes));
      const free = [
        ...new Set(founding.filter((row) => row.landlordId === landlordId).map((row) => row.propertyId)),
      ];
      return [
        landlordId,
        {
          joined: theirs.some((plan) => plan.joinedOn !== null),
          paidMonth: months.length > 0,
          foundingHomes: free.length,
          foundingPaying: free.filter((propertyId) => charged.has(propertyId)).length,
        },
      ];
    }),
  );
}

/**
 * A try at joining that was left past the hold with founding homes on it. Its homes no longer count,
 * so it cannot start: the landlord joins again and is counted afresh.
 */
export async function isLeftFoundingTry(
  scope: BusinessScope,
  plan: LandlordPlanRow,
  now: Date,
): Promise<boolean> {
  if (plan.status !== 'joining' || plan.agreedAt > heldSince(now)) return false;
  if (plan.cardPageExpiresAt && plan.cardPageExpiresAt > now) return false;
  const [free] = await scope.tx
    .select({ id: landlordPlanHomes.id })
    .from(landlordPlanHomes)
    .where(
      and(
        eq(landlordPlanHomes.businessId, scope.businessId),
        eq(landlordPlanHomes.planId, plan.id),
        eq(landlordPlanHomes.freeMonth, true),
      ),
    )
    .limit(1);
  return Boolean(free);
}

/**
 * Open a plan for a landlord who has agreed: it is `joining`, with its first month owed (but for homes the
 * founding offer covers), until the payment arrives or, with nothing owed, the card is saved. An earlier try at joining that was never paid is closed.
 */
export async function startPlan(
  scope: BusinessScope,
  input: {
    landlordId: string;
    agreementVersion: number;
    propertyIds: readonly string[];
    by: Actor;
    now: Date;
    agreement?: { version: number; approvedOn: string | null };
    /** How many homes the founding offer covers in all; none unless the caller says (`FOUNDING_OFFER.homes`). */
    foundingHomes?: number;
    /** False for the plan without visits, which only a property manager may take. */
    visits?: boolean;
  },
): Promise<{ planId: string; chargeId: string | null }> {
  const agreement = input.agreement ?? LANDLORD_AGREEMENT;
  if (!agreement.approvedOn) throw new LandlordPlanRefusedError('joining_closed');
  if (input.agreementVersion !== agreement.version) throw new LandlordPlanRefusedError('agreement_changed');
  const landlord = await landlordById(scope, input.landlordId);
  if (!landlord) throw new LandlordPlanRefusedError('no_plan');
  const visits = input.visits ?? true;
  if (!visits && landlord.kind !== 'manager') throw new LandlordPlanRefusedError('managers_only');
  const held = new Set((await homesOf(scope, landlord.partyId)).map((home) => home.propertyId));
  const homes = [...new Set(input.propertyIds)];
  if (!homes.length) throw new LandlordPlanRefusedError('no_homes');
  if (!homes.every((propertyId) => held.has(propertyId))) throw new LandlordPlanRefusedError('unknown_home');
  const before = await planOfLandlord(scope, landlord.id);
  if (before?.status === 'active') throw new LandlordPlanRefusedError('already_on_plan');
  if (before?.status === 'joining')
    await endPlan(scope, await lockPlan(scope, before.id), {
      reason: 'not_completed',
      endsOn: ukDate(input.now),
      by: input.by,
      at: input.now,
    });
  // Two landlords joining at once must not both take the last founding homes.
  await scope.tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`founding:${scope.businessId}`}, 0))`,
  );
  const given = await foundingHomesGiven(scope, input.now);
  const room = Math.max(0, (input.foundingHomes ?? 0) - given.size);
  const free = new Set(homes.filter((propertyId) => !given.has(propertyId)).slice(0, room));
  const planId = randomUUID();
  await scope.tx.insert(landlordPlans).values({
    id: planId,
    businessId: scope.businessId,
    landlordId: landlord.id,
    agreementVersion: agreement.version,
    visits,
    agreedAt: input.now,
    agreedBy: input.by,
    spendingLimitPence: LANDLORD_PLAN.spendingLimitPence,
    emergencyLimitPence: LANDLORD_PLAN.emergencyLimitPence,
  });
  await appendEvent(scope, {
    type: 'landlord_plan.started',
    actor: input.by,
    subjectId: planId,
    payload: { landlordId: landlord.id, agreementVersion: agreement.version, freeHomes: free.size },
    idempotencyKey: `landlord_plan.started:${planId}`,
    occurredAt: input.now,
    partyId: landlord.partyId,
  });
  for (const propertyId of homes)
    await putHomeOn(
      scope,
      planId,
      propertyId,
      input.by,
      input.now,
      agreement.version,
      visits,
      free.has(propertyId),
    );
  // The first month's charge is for the homes outside the founding offer; with none, joining is
  // finished by saving the card (`completeCardPage`).
  const paying = homes.filter((propertyId) => !free.has(propertyId));
  if (!paying.length) return { planId, chargeId: null };
  const plan = await lockPlan(scope, planId);
  // Each home's price is what putHomeOn recorded for it, never worked out again here.
  const joined = await homesForMonth(scope, plan, ukDate(input.now));
  const owed = joined.homes.flatMap((propertyId, i) =>
    paying.includes(propertyId) ? [{ propertyId, pence: joined.homePence[i]! }] : [],
  );
  const chargeId = await raiseCharge(scope, plan, {
    periodNumber: 0,
    periodStart: ukDate(input.now),
    homes: owed.map((home) => home.propertyId),
    homePence: owed.map((home) => home.pence),
    pence: owed.reduce((sum, home) => sum + home.pence, 0),
    tryOn: ukDate(input.now),
    at: input.now,
  });
  return { planId, chargeId };
}

/**
 * The provider's page where the landlord saves a card, paying on it whatever month is owed. The way
 * in for joining, for changing the card and for putting a failed payment right.
 *
 * Asking again hands back the page already open for the same month. A new page's key comes from the
 * plan's record, never a fresh one per call: the pages opened so far, so a retry after a lost answer
 * gets the same page. A page that takes a month is keyed as a payable first (`payableOnce`).
 */
export async function openCardPage(
  money: PlanMoney,
  input: { planId: string; successUrl: string; cancelUrl: string; by: Actor; now: Date },
): Promise<{ url: string }> {
  const cards = cardsOf(money.provider);
  const asked = await withBusiness(money.db, money.context, async (scope) => {
    const plan = await lockPlan(scope, input.planId);
    const owed = owedCharge(await planCharges(scope, plan.id));
    // A plan that was left can still owe a month; one that ended otherwise owes nothing.
    if (plan.status === 'ended' && !owed) throw new LandlordPlanRefusedError('no_plan');
    if (await isLeftFoundingTry(scope, plan, input.now)) throw new LandlordPlanRefusedError('no_plan');
    const [opened] = await scope.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.subjectId, plan.id),
          eq(schema.events.type, 'landlord_plan.card_page_opened'),
        ),
      );
    // The plan points at the last page opened until it is completed or read as expired.
    const live = plan.cardPageExpiresAt && plan.cardPageExpiresAt > input.now ? plan.cardPage : null;
    return { plan, owed, live, key: `plan-card:${plan.id}:${owed?.id ?? 'card'}:${opened?.n ?? 0}` };
  });
  if (asked.live) {
    const open = await cards.readPage(asked.live);
    if (open?.status === 'open' && open.url && open.chargeId === (asked.owed?.id ?? null))
      return { url: open.url };
  }
  const request = {
    idempotencyKey: asked.key,
    businessId: money.context.businessId,
    planId: asked.plan.id,
    chargeId: asked.owed?.id ?? null,
    amountPence: asked.owed?.pence ?? 0,
    currency: 'GBP' as const,
    customerRef: asked.plan.cardCustomer,
    successUrl: input.successUrl,
    cancelUrl: input.cancelUrl,
  };
  const page = await payableOnce(
    money.db,
    money.context,
    {
      key: asked.key,
      subjectRef: asked.owed ? `plan_charge:${asked.owed.id}` : `plan:${asked.plan.id}`,
      amountPence: request.amountPence,
      provider: money.provider.name,
      at: input.now,
      by: input.by,
    },
    () => cards.openPage(request),
  );
  await withBusiness(money.db, money.context, async (scope) => {
    await lockPlan(scope, input.planId);
    await scope.tx
      .update(landlordPlans)
      .set({ cardPage: page.reference, cardPageExpiresAt: page.expiresAt })
      .where(planIs(scope, input.planId));
    await appendEvent(scope, {
      type: 'landlord_plan.card_page_opened',
      actor: input.by,
      subjectId: input.planId,
      payload: {},
      idempotencyKey: `landlord_plan.card_page_opened:${page.reference}`,
      occurredAt: input.now,
    });
  });
  return { url: page.url };
}

export type Settled = 'paid' | 'already' | 'unwanted';

/**
 * Record that a month's money arrived: the ledger, the charge and, for the first month, the plan
 * running. `unwanted` is money for a month that is paid by another payment or no longer owed: the
 * caller gives it back.
 */
export async function settleCharge(
  scope: BusinessScope,
  input: { chargeId: string; provider: string; reference: string; pence: number; at: Date },
): Promise<Settled> {
  const found = await chargeById(scope, input.chargeId);
  if (!found) throw new Error(`no landlord charge ${input.chargeId}`);
  const plan = await lockPlan(scope, found.planId);
  const charge = (await chargeById(scope, input.chargeId))!;
  if (charge.status === 'paid' || charge.status === 'refunded')
    return charge.providerReference === input.reference ? 'already' : 'unwanted';
  if (charge.status === 'void') return 'unwanted';
  if (input.pence !== charge.pence)
    throw new Error(`a landlord charge of ${charge.pence}p was paid ${input.pence}p`);

  const accounting = await loadVatAccounting(scope);
  const vatPence = chargesVat(accounting) ? vatInGross(charge.pence, TODAYS_VAT_RATE_BPS.standard) : 0;
  const vatDuePence = vatDueOnPayment(accounting, charge.pence, vatPence);
  const { entryId } = await postEntry(scope, {
    kind: 'plan_fee',
    occurredAt: input.at,
    taxPoint: ukDate(input.at),
    postings: [
      debit('provider_clearing', charge.pence),
      ...(vatDuePence ? [credit('vat_control', vatDuePence)] : []),
      credit('sales', charge.pence - vatDuePence),
    ],
    by: BILLING,
    idempotencyKey: `plan_fee:${charge.id}`,
  });
  const joining = plan.status === 'joining';
  const joinedOn = ukDate(input.at);
  await scope.tx
    .update(landlordCharges)
    .set({
      status: 'paid',
      tryOn: null,
      tryingSince: null,
      provider: input.provider,
      providerReference: input.reference,
      paidAt: input.at,
      ledgerEntryId: entryId,
      ...(joining ? { periodStart: joinedOn } : {}),
    })
    .where(chargeIs(scope, charge.id));
  await appendEvent(scope, {
    type: 'landlord_charge.paid',
    actor: BILLING,
    subjectId: charge.id,
    payload: { pence: charge.pence },
    idempotencyKey: `landlord_charge.paid:${charge.id}`,
    occurredAt: input.at,
  });
  await resolveException(scope, {
    key: exceptionKey.planPaymentFailed(charge.id),
    resolution: 'cleared',
    by: BILLING,
    at: input.at,
  });
  if (joining) await beginPlan(scope, plan, joinedOn, input.at);
  await forgetCard(scope, plan.id, input.at);
  return 'paid';
}

/** The plan runs from `joinedOn`: the first payment arrived, or the card was saved with none owed. */
async function beginPlan(scope: BusinessScope, plan: LandlordPlanRow, joinedOn: string, at: Date) {
  await scope.tx.update(landlordPlans).set({ status: 'active', joinedOn }).where(planIs(scope, plan.id));
  await appendEvent(scope, {
    type: 'landlord_plan.joined',
    actor: BILLING,
    subjectId: plan.id,
    payload: { landlordId: plan.landlordId, joinedOn },
    idempotencyKey: `landlord_plan.joined:${plan.id}`,
    occurredAt: at,
  });
  await queuePlanNotice(scope, plan.id, 'joined', plan.id, at);
}

async function saveCard(scope: BusinessScope, plan: LandlordPlanRow, outcome: CardPageOutcome, at: Date) {
  const card = outcome.card!;
  if (plan.cardMethod === card.methodRef) return false;
  await scope.tx
    .update(landlordPlans)
    .set({
      cardCustomer: card.customerRef,
      cardMethod: card.methodRef,
      cardBrand: card.brand,
      cardLast4: card.last4,
    })
    .where(planIs(scope, plan.id));
  await appendEvent(scope, {
    type: 'landlord_plan.card_saved',
    actor: BILLING,
    subjectId: plan.id,
    payload: {},
    idempotencyKey: `landlord_plan.card_saved:${plan.id}:${card.methodRef}`,
    occurredAt: at,
  });
  return true;
}

/** Give a new card a fresh run of tries at whatever is still owed, starting today. */
async function retryOwed(scope: BusinessScope, planId: string, at: Date) {
  for (const charge of await planCharges(scope, planId)) {
    if (charge.status !== 'due' && charge.status !== 'failed') continue;
    await scope.tx
      .update(landlordCharges)
      .set({ status: 'due', declines: 0, firstDeclinedOn: null, tryOn: ukDate(at) })
      .where(chargeIs(scope, charge.id));
    await appendEvent(scope, {
      type: 'landlord_charge.retry_asked',
      actor: BILLING,
      subjectId: charge.id,
      payload: {},
      idempotencyKey: `landlord_charge.retry_asked:${charge.id}:${at.getTime()}`,
      occurredAt: at,
    });
  }
}

/** Record what happened on a card page, from the provider's own answer about it. Safe to repeat. */
export async function completeCardPage(money: PlanMoney, reference: string, now: Date): Promise<void> {
  const cards = cardsOf(money.provider);
  const outcome = await cards.readPage(reference);
  if (!outcome || outcome.status === 'open') return;
  const unwanted = await withBusiness(money.db, money.context, async (scope) => {
    const plan = await lockPlan(scope, outcome.planId);
    // The page's payable settles by the provider's own answer about the page, found by the key the
    // provider kept with it when the page's reference was never saved.
    if (outcome.status === 'expired' || outcome.payment)
      await settleReceipt(scope, {
        provider: money.provider.name,
        providerReference: reference,
        key: outcome.key,
        amountPence: outcome.payment?.amountPence ?? null,
        paid: outcome.payment !== null,
        receipt: outcome.payment ? `payment:${outcome.payment.reference}` : `page:${reference}:expired`,
        providerAt: outcome.payment?.at,
        at: now,
        by: BILLING,
      });
    if (plan.cardPage === reference)
      await scope.tx
        .update(landlordPlans)
        .set({ cardPage: null, cardPageExpiresAt: null })
        .where(planIs(scope, plan.id));
    if (plan.cardPage === reference && outcome.status === 'expired')
      await appendEvent(scope, {
        type: 'landlord_plan.card_page_expired',
        actor: BILLING,
        subjectId: plan.id,
        payload: {},
        idempotencyKey: `landlord_plan.card_page_expired:${reference}`,
        occurredAt: now,
      });
    if (outcome.status !== 'complete' || !outcome.card) return false;
    // A page left open from a plan that has since ended and owes nothing saves no card, and its money
    // goes back.
    if (plan.status === 'ended' && !(plan.endReason === 'left' && outcome.chargeId)) {
      if (!outcome.payment) return false;
      await oweUnwanted(scope, money, outcome.payment.reference, outcome.payment.amountPence, now);
      return true;
    }
    const saved = await saveCard(scope, plan, outcome, now);
    if (!outcome.payment || !outcome.chargeId) {
      if (saved) await retryOwed(scope, plan.id, now);
      // Every home is in the founding offer: nothing is owed, so a saved card is the whole of joining.
      if (
        plan.status === 'joining' &&
        !(await planCharges(scope, plan.id)).length &&
        !(await isLeftFoundingTry(scope, plan, now))
      )
        await beginPlan(scope, plan, ukDate(now), now);
      return false;
    }
    const settled = await settleCharge(scope, {
      chargeId: outcome.chargeId,
      provider: money.provider.name,
      reference: outcome.payment.reference,
      pence: outcome.payment.amountPence,
      at: outcome.payment.at,
    });
    if (saved) await retryOwed(scope, plan.id, now);
    if (settled !== 'unwanted') return false;
    await oweUnwanted(scope, money, outcome.payment.reference, outcome.payment.amountPence, now);
    return true;
  });
  if (unwanted && outcome.payment)
    await giveBack(money, outcome.payment.reference, outcome.payment.amountPence, now);
}

const UNWANTED = 'refund_unwanted_plan_payment';
/** An unwanted refund's subject is the payment it gives back: the clock reads the reference from it. */
const PAYMENT = 'payment:';

const unwantedRefund = (money: PlanMoney, reference: string, amountPence: number): CardRefund => ({
  idempotencyKey: `plan-unwanted:${reference}`,
  businessId: money.context.businessId,
  reference,
  amountPence,
});

/**
 * Record that money taken for a month no longer owed goes back, in the same transaction that found it
 * unwanted: a crash before `giveBack` asks leaves the refund owed, and the clock sends it.
 */
const oweUnwanted = (
  scope: BusinessScope,
  money: PlanMoney,
  reference: string,
  amountPence: number,
  at: Date,
) =>
  oweCardRefund(
    scope,
    money.provider.name,
    unwantedRefund(money, reference, amountPence),
    { subjectRef: `${PAYMENT}${reference}`, operation: UNWANTED },
    at,
    BILLING,
  );

/**
 * Return money taken for a month that is no longer owed it, once. A refund held with its answer unknown
 * is left to the clock (`runLandlordPlanClock`), which only asks the provider what it holds.
 */
const giveBack = (money: PlanMoney, reference: string, amountPence: number, at: Date) =>
  cardRefundOnce(
    money.db,
    money.context,
    { name: money.provider.name, cards: cardsOf(money.provider) },
    unwantedRefund(money, reference, amountPence),
    { subjectRef: `${PAYMENT}${reference}`, operation: UNWANTED },
    at,
    BILLING,
  );

/** One try of the saved card that the bank refused: the next one's day, or after the last, a person. */
async function declineCharge(
  scope: BusinessScope,
  chargeId: string,
  reason: CardDeclineReason,
  at: Date,
): Promise<void> {
  const charge = (await chargeById(scope, chargeId))!;
  if (charge.status !== 'due') return;
  const plan = await lockPlan(scope, charge.planId);
  const declines = charge.declines + 1;
  const firstDeclinedOn = charge.firstDeclinedOn ?? ukDate(at);
  const after = LANDLORD_PLAN.retryAfterDays[declines - 1];
  const gaveUp = after === undefined;
  await scope.tx
    .update(landlordCharges)
    .set({
      declines,
      firstDeclinedOn,
      tryingSince: null,
      status: gaveUp ? 'failed' : 'due',
      tryOn: gaveUp ? null : daysAfter(firstDeclinedOn, after),
    })
    .where(chargeIs(scope, charge.id));
  await appendEvent(scope, {
    type: 'landlord_charge.declined',
    actor: BILLING,
    subjectId: charge.id,
    payload: { declines, reason, gaveUp },
    idempotencyKey: `landlord_charge.declined:${charge.id}:${at.getTime()}`,
    occurredAt: at,
  });
  const key = `${charge.id}:${firstDeclinedOn}`;
  if (declines === 1) await queuePlanNotice(scope, plan.id, 'payment_failed', key, at);
  if (!gaveUp) return;
  const landlord = (await landlordById(scope, plan.landlordId))!;
  await raisePlanPaymentFailed(scope, {
    landlordPartyId: landlord.partyId,
    chargeId: charge.id,
    amountPence: charge.pence,
    by: BILLING,
    at,
  });
  await queuePlanNotice(scope, plan.id, 'payment_gave_up', key, at);
}

/** Take a due month from the saved card. */
export async function tryCharge(
  money: PlanMoney,
  chargeId: string,
  now: Date,
): Promise<'paid' | 'declined' | 'waiting'> {
  const cards = cardsOf(money.provider);
  const today = ukDate(now);
  const taken = await withBusiness(money.db, money.context, async (scope) => {
    const found = await chargeById(scope, chargeId);
    if (!found) return null;
    const plan = await lockPlan(scope, found.planId);
    const charge = (await chargeById(scope, chargeId))!;
    if (charge.status !== 'due' || !charge.tryOn || charge.tryOn > today) return null;
    if (plan.status === 'joining' || !plan.cardCustomer || !plan.cardMethod) return null;
    // The landlord may be paying this month on a card page this minute.
    if (plan.cardPage && plan.cardPageExpiresAt && plan.cardPageExpiresAt > now) return null;
    if (charge.tryingSince && now.getTime() - charge.tryingSince.getTime() < TRY_LOST_AFTER_MS) return null;
    await scope.tx.update(landlordCharges).set({ tryingSince: now }).where(chargeIs(scope, charge.id));
    await appendEvent(scope, {
      type: 'landlord_charge.try_started',
      actor: BILLING,
      subjectId: charge.id,
      payload: {},
      idempotencyKey: `landlord_charge.try_started:${charge.id}:${now.getTime()}`,
      occurredAt: now,
    });
    return { plan, charge };
  });
  if (!taken) return 'waiting';
  const { plan, charge } = taken;
  const result = await chargeOnce(
    money.db,
    money.context,
    { name: money.provider.name, cards },
    {
      // The same for a try that is retaken after a crash, so the retake only asks after the first one.
      idempotencyKey: `plan-charge:${charge.id}:${charge.declines}:${plan.cardMethod}`,
      businessId: money.context.businessId,
      about: { planId: plan.id, chargeId: charge.id },
      amountPence: charge.pence,
      currency: 'GBP',
      card: { customerRef: plan.cardCustomer!, methodRef: plan.cardMethod! },
      description: 'Handy Services landlord plan',
    },
    now,
    BILLING,
  );
  // Held with its answer unknown: the try stays taken until `TRY_LOST_AFTER_MS`, and the retake asks
  // the provider after the same charge.
  if (result.status === 'held') return 'waiting';
  const answer = await withBusiness(money.db, money.context, async (scope) => {
    if (result.status === 'declined') {
      await declineCharge(scope, charge.id, result.reason, now);
      return 'declined' as const;
    }
    if (result.status === 'succeeded') {
      const settled = await settleCharge(scope, {
        chargeId: charge.id,
        provider: money.provider.name,
        reference: result.reference,
        pence: charge.pence,
        at: result.at,
      });
      if (settled !== 'unwanted') return 'paid' as const;
      // The plan ended, or the month was paid another way, while the card was being charged.
      await oweUnwanted(scope, money, result.reference, charge.pence, now);
      return 'unwanted' as const;
    }
    await lockPlan(scope, plan.id);
    await scope.tx
      .update(landlordCharges)
      .set({ tryingSince: null, tryOn: daysAfter(today, 1) })
      .where(chargeIs(scope, charge.id));
    await appendEvent(scope, {
      type: 'landlord_charge.try_unfinished',
      actor: BILLING,
      subjectId: charge.id,
      payload: {},
      idempotencyKey: `landlord_charge.try_unfinished:${charge.id}:${now.getTime()}`,
      occurredAt: now,
    });
    return 'waiting' as const;
  });
  if (answer !== 'unwanted') return answer;
  if (result.status === 'succeeded') await giveBack(money, result.reference, charge.pence, now);
  return 'waiting';
}

/** Give back every fee of a plan cancelled inside its cooling-off days. Safe to repeat. */
export async function refundCancelledFees(money: PlanMoney, now: Date): Promise<number> {
  const owed = await withBusiness(money.db, money.context, async (scope) =>
    scope.tx
      .select({
        id: landlordCharges.id,
        pence: landlordCharges.pence,
        reference: landlordCharges.providerReference,
      })
      .from(landlordCharges)
      .innerJoin(
        landlordPlans,
        and(
          eq(landlordPlans.businessId, landlordCharges.businessId),
          eq(landlordPlans.id, landlordCharges.planId),
        ),
      )
      .where(
        and(
          eq(landlordCharges.businessId, scope.businessId),
          eq(landlordCharges.status, 'paid'),
          eq(landlordPlans.endReason, 'cooling_off'),
        ),
      ),
  );
  let refunded = 0;
  for (const charge of owed) {
    const result = await cardRefundOnce(
      money.db,
      money.context,
      { name: money.provider.name, cards: cardsOf(money.provider) },
      {
        idempotencyKey: `plan-refund:${charge.id}`,
        businessId: money.context.businessId,
        reference: charge.reference!,
        amountPence: charge.pence,
      },
      { subjectRef: `plan_charge:${charge.id}` },
      now,
      BILLING,
    );
    if (result?.status !== 'succeeded') continue;
    await withBusiness(money.db, money.context, async (scope) => {
      const found = (await chargeById(scope, charge.id))!;
      await lockPlan(scope, found.planId);
      const current = (await chargeById(scope, charge.id))!;
      if (current.status !== 'paid') return;
      const taken = await scope.tx
        .select()
        .from(ledgerPostings)
        .where(
          and(
            eq(ledgerPostings.businessId, scope.businessId),
            eq(ledgerPostings.entryId, current.ledgerEntryId!),
          ),
        );
      const { entryId } = await postEntry(scope, {
        kind: 'plan_fee_refund',
        occurredAt: now,
        taxPoint: ukDate(now),
        postings: taken.map((posting) =>
          (posting.direction === 'debit' ? credit : debit)(posting.account, posting.amountPence),
        ),
        by: BILLING,
        idempotencyKey: `plan_fee_refund:${charge.id}`,
      });
      await scope.tx
        .update(landlordCharges)
        .set({
          status: 'refunded',
          refundReference: result.reference,
          refundedAt: now,
          refundEntryId: entryId,
        })
        .where(chargeIs(scope, charge.id));
      await appendEvent(scope, {
        type: 'landlord_charge.refunded',
        actor: BILLING,
        subjectId: charge.id,
        payload: { pence: charge.pence },
        idempotencyKey: `landlord_charge.refunded:${charge.id}`,
        occurredAt: now,
      });
      refunded += 1;
    });
  }
  return refunded;
}

export async function setPlanLimits(
  scope: BusinessScope,
  input: { planId: string; spendingLimitPence: number; emergencyLimitPence: number; by: Actor; now: Date },
): Promise<void> {
  const plan = await lockPlan(scope, input.planId);
  if (plan.status === 'ended') throw new LandlordPlanRefusedError('no_plan');
  const { spendingLimitPence, emergencyLimitPence } = input;
  if (plan.spendingLimitPence === spendingLimitPence && plan.emergencyLimitPence === emergencyLimitPence)
    return;
  await scope.tx
    .update(landlordPlans)
    .set({ spendingLimitPence, emergencyLimitPence })
    .where(planIs(scope, plan.id));
  await appendEvent(scope, {
    type: 'landlord_plan.limits_set',
    actor: input.by,
    subjectId: plan.id,
    payload: { spendingLimitPence, emergencyLimitPence },
    idempotencyKey: `landlord_plan.limits_set:${plan.id}:${randomUUID()}`,
    occurredAt: input.now,
  });
}

/** Add a home to a running plan, or take one off. Either changes the next charge and no earlier one. */
export async function setPlanHome(
  scope: BusinessScope,
  input: { planId: string; propertyId: string; onPlan: boolean; by: Actor; now: Date },
): Promise<void> {
  const plan = await lockPlan(scope, input.planId);
  if (plan.status !== 'active') throw new LandlordPlanRefusedError('no_plan');
  const landlord = (await landlordById(scope, plan.landlordId))!;
  const held = (await homesOf(scope, landlord.partyId)).some((home) => home.propertyId === input.propertyId);
  if (!held) throw new LandlordPlanRefusedError('unknown_home');
  const on = (await planHomeIds(scope, plan.id)).includes(input.propertyId);
  if (on === input.onPlan) return;
  if (input.onPlan)
    return putHomeOn(
      scope,
      plan.id,
      input.propertyId,
      input.by,
      input.now,
      plan.agreementVersion,
      plan.visits,
    );
  const [row] = await scope.tx
    .update(landlordPlanHomes)
    .set({ removedAt: input.now })
    .where(
      and(
        eq(landlordPlanHomes.businessId, scope.businessId),
        eq(landlordPlanHomes.planId, plan.id),
        eq(landlordPlanHomes.propertyId, input.propertyId),
        isNull(landlordPlanHomes.removedAt),
      ),
    )
    .returning({ id: landlordPlanHomes.id });
  await appendEvent(scope, {
    type: 'landlord_plan_home.removed',
    actor: input.by,
    subjectId: row!.id,
    payload: { planId: plan.id, propertyId: input.propertyId },
    idempotencyKey: `landlord_plan_home.removed:${row!.id}`,
    occurredAt: input.now,
  });
}

/**
 * Ask to leave, or take that back before it happens. Inside the cooling-off days the plan ends at
 * once and `refundCancelledFees` gives the money back; later it ends on the day the agreement says.
 * Leaving a plan that was never paid for closes it.
 */
export async function leavePlan(
  scope: BusinessScope,
  input: { planId: string; leave: boolean; by: Actor; now: Date },
): Promise<void> {
  const plan = await lockPlan(scope, input.planId);
  const today = ukDate(input.now);
  if (plan.status === 'ended') return;
  if (plan.status === 'joining') {
    if (input.leave)
      await endPlan(scope, plan, { reason: 'not_completed', endsOn: today, by: input.by, at: input.now });
    return;
  }
  if (input.leave === (plan.endsOn !== null)) return;
  const leaving = input.leave ? leavingOn(plan.joinedOn!, today, LANDLORD_PLAN) : null;
  if (leaving?.coolingOff)
    return endPlan(scope, plan, { reason: 'cooling_off', endsOn: today, by: input.by, at: input.now });
  const endsOn = leaving?.endsOn ?? null;
  await scope.tx.update(landlordPlans).set({ endsOn }).where(planIs(scope, plan.id));
  await appendEvent(scope, {
    type: 'landlord_plan.leaving',
    actor: input.by,
    subjectId: plan.id,
    payload: { endsOn },
    idempotencyKey: `landlord_plan.leaving:${plan.id}:${input.now.getTime()}`,
    occurredAt: input.now,
  });
}

/** The months after joining a reminder goes: every six, and one before the first year ends. */
export function reminderMonthDue(monthsIn: number): number | null {
  const months = [LANDLORD_PLAN.minimumMonths - 1];
  for (
    let month: number = LANDLORD_PLAN.reminderEveryMonths;
    month <= monthsIn;
    month += LANDLORD_PLAN.reminderEveryMonths
  )
    if (month !== LANDLORD_PLAN.minimumMonths) months.push(month);
  return months.filter((month) => month <= monthsIn).sort((a, b) => b - a)[0] ?? null;
}

/**
 * Move one running plan on to today: end it on its last day, raise the oldest month not yet raised and
 * queue a reminder that has fallen due. A plan that was left goes on until the months it owes up to its
 * last day are raised and paid.
 *
 * One month is raised at a time, and none while an earlier one is still owed. A month that passed while
 * a charge had run out of tries is therefore raised once that charge is paid, a run of the clock after
 * another, for the homes it had, so the fee is taken for every month of the plan but never for several
 * at once.
 */
async function advancePlan(
  scope: BusinessScope,
  planId: string,
  now: Date,
  agreement: { version: number; approvedOn: string | null },
): Promise<void> {
  let plan = await lockPlan(scope, planId);
  const today = ukDate(now);
  if (plan.status === 'active' && plan.endsOn && plan.endsOn <= today) {
    await endPlan(scope, plan, { reason: 'left', endsOn: plan.endsOn, by: BILLING, at: now });
    plan = await lockPlan(scope, planId);
  }
  const leftOwing = plan.status === 'ended' && plan.endReason === 'left' && plan.cardMethod !== null;
  if (plan.status !== 'active' && !leftOwing) return;
  if (plan.status === 'active') {
    const number = planPeriodAt(plan.joinedOn!, today);
    const firstYearMonth = LANDLORD_PLAN.minimumMonths - 1;
    const annualMonth =
      firstYearMonth +
      LANDLORD_PLAN.minimumMonths *
        Math.max(0, Math.floor((number + 1 - firstYearMonth) / LANDLORD_PLAN.minimumMonths));
    const annualDue = daysAfter(planPeriodStart(plan.joinedOn!, annualMonth), -7);
    const annualEnd = planPeriodStart(plan.joinedOn!, annualMonth + 1);
    const month = today >= annualDue && today < annualEnd ? annualMonth : reminderMonthDue(number);
    if (
      !plan.endsOn &&
      month !== null &&
      (month === number || (month === annualMonth && number === annualMonth - 1))
    )
      await queuePlanNotice(scope, plan.id, 'reminder', `${plan.id}:${month}`, now);
    // A landlord who joined under an earlier version is told once, 30 days before the new one starts for them.
    if (!plan.endsOn && plan.agreementVersion < agreement.version && agreement.approvedOn)
      await queuePlanNotice(scope, plan.id, 'terms_change', `${plan.id}:v${agreement.version}`, now);
  }
  if (owedCharge(await planCharges(scope, plan.id))) return;
  const [next] = await monthsToRaise(scope, plan, now);
  if (!next) return forgetCard(scope, plan.id, now);
  await raiseCharge(scope, plan, { ...next, tryOn: today, at: now });
}

/**
 * The plans' clock. Each step is its own transaction or provider call, and one that fails leaves the
 * others to run: the failures are thrown together at the end.
 */
export async function runLandlordPlanClock(
  money: PlanMoney,
  now: Date,
  agreement: { version: number; approvedOn: string | null } = LANDLORD_AGREEMENT,
): Promise<void> {
  const failures: unknown[] = [];
  const attempt = async (step: () => Promise<unknown>) => {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  };
  const inScope = <T>(run: (scope: BusinessScope) => Promise<T>) =>
    withBusiness(money.db, money.context, run);

  // A completed card page whose webhook never came, and one that has expired.
  const pages = await inScope((scope) =>
    scope.tx
      .select({ page: landlordPlans.cardPage })
      .from(landlordPlans)
      .where(and(eq(landlordPlans.businessId, scope.businessId), isNotNull(landlordPlans.cardPage))),
  );
  if (money.provider.cards)
    for (const { page } of pages) await attempt(() => completeCardPage(money, page!, now));

  const running = await inScope((scope) =>
    scope.tx
      .select({ id: landlordPlans.id })
      .from(landlordPlans)
      .where(
        and(
          eq(landlordPlans.businessId, scope.businessId),
          or(
            eq(landlordPlans.status, 'active'),
            and(
              eq(landlordPlans.status, 'ended'),
              eq(landlordPlans.endReason, 'left'),
              isNotNull(landlordPlans.cardMethod),
            ),
          ),
        ),
      ),
  );
  for (const { id } of running)
    await attempt(() => inScope((scope) => advancePlan(scope, id, now, agreement)));

  if (money.provider.cards) {
    const due = await inScope((scope) =>
      scope.tx
        .select({ id: landlordCharges.id })
        .from(landlordCharges)
        .where(
          and(
            eq(landlordCharges.businessId, scope.businessId),
            eq(landlordCharges.status, 'due'),
            lte(landlordCharges.tryOn, ukDate(now)),
          ),
        ),
    );
    for (const { id } of due) await attempt(() => tryCharge(money, id, now));
    await attempt(() => refundCancelledFees(money, now));
    // Money owed back for a month nobody owed: sent once if a crash came before it was asked, and
    // otherwise only looked up.
    const unwanted = await inScope((scope) => unsettledEffects(scope, UNWANTED));
    for (const owed of unwanted)
      await attempt(() => giveBack(money, owed.subjectRef.slice(PAYMENT.length), owed.amountPence!, now));
  }
  if (failures.length) throw new AggregateError(failures, 'the landlord plan clock failed in part');
}

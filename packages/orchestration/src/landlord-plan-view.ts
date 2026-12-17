/**
 * A landlord's plan as they read it: what it costs and covers, what is charged next, anything owed
 * and the two limits. Their Plan tab and the desk both read it here, so a figure said in a chat is
 * the figure on their page.
 */
import {
  LANDLORD_AGREEMENT,
  FOUNDING_OFFER,
  LANDLORD_PLAN,
  MyPlan,
  homeMonthlyPence,
  joiningRoomFeePence,
  joinPricePence,
} from '@handy-os/contracts';
import { type BusinessScope } from '@handy-os/db';
import { leavingOn, planPeriodAt, planPeriodStart } from '@handy-os/domain';
import { addressLine, homesOf, LandlordNotFoundError } from '@handy-os/identity';
import {
  homesForMonth,
  foundingHomesGiven,
  isLeftFoundingTry,
  monthsToRaise,
  owedCharge,
  planCharges,
  planHomeIds,
  planOfLandlord,
} from '@handy-os/money';
import { ukDay } from '@handy-os/scheduling';
import { landlordOfParty } from './landlord-record';

export interface MyPlanDeps {
  /** The agreement a landlord joins under, where not `LANDLORD_AGREEMENT`: tests only. */
  agreement?: { version: number; approvedOn: string | null };
  /** How many homes the founding offer covers in all, where not `FOUNDING_OFFER.homes`: tests only. */
  foundingHomes?: number;
}

/** The plan as its landlord reads it. */
export async function myPlan(
  scope: BusinessScope,
  landlordPartyId: string,
  deps: MyPlanDeps,
  now: Date,
): Promise<MyPlan> {
  const landlord = await landlordOfParty(scope, landlordPartyId);
  if (!landlord) throw new LandlordNotFoundError();
  const agreement = deps.agreement ?? LANDLORD_AGREEMENT;
  const latest = await planOfLandlord(scope, landlord.id);
  // A try left past the founding hold reads as no plan: joining again counts it afresh.
  const plan = latest && (await isLeftFoundingTry(scope, latest, now)) ? null : latest;
  const running = plan && plan.status !== 'ended' ? plan : null;
  const onPlan = new Set(running ? await planHomeIds(scope, running.id) : []);
  const charges = plan ? await planCharges(scope, plan.id) : [];
  const today = ukDay(now);
  // What a home already on the plan pays; a home not on it would pay today's price, with the room fee of
  // the version it would join under: its running plan's, or the one a landlord joins now.
  const onToday = running ? await homesForMonth(scope, running, today) : null;
  const priceOn = new Map(onToday?.homes.map((propertyId, i) => [propertyId, onToday.homePence[i]!]));
  const roomFee = joiningRoomFeePence(running?.agreementVersion ?? agreement.version);
  const given = await foundingHomesGiven(scope, now);

  const toRaise = plan && plan.status !== 'joining' ? await monthsToRaise(scope, plan, now) : [];
  let nextCharge: MyPlan['nextCharge'] = null;
  let leaving: MyPlan['leaving'] = null;
  if (plan?.status === 'active') {
    const current = planPeriodAt(plan.joinedOn!, today);
    // The current month is the next payment only while it is still to be raised and nothing earlier is
    // owed; one already raised, passed over for having no homes, or behind an owed month is not.
    const comingNow = !owedCharge(charges) && toRaise.some((month) => month.periodNumber === current);
    const on = planPeriodStart(plan.joinedOn!, comingNow ? current : current + 1);
    const { pence } = await homesForMonth(scope, plan, on);
    if (pence && (!plan.endsOn || on < plan.endsOn)) nextCharge = { on, pence };
    if (!plan.endsOn) {
      const would = leavingOn(plan.joinedOn!, today, LANDLORD_PLAN);
      leaving = {
        endsOn: would.endsOn,
        refundPence: would.coolingOff
          ? charges.reduce((sum, charge) => sum + (charge.status === 'paid' ? charge.pence : 0), 0)
          : 0,
      };
    }
  }

  const owed = plan && plan.status !== 'joining' ? owedCharge(charges) : null;
  const behind = owed ? toRaise : [];
  return MyPlan.parse({
    open: agreement.approvedOn !== null,
    monthlyFeePence: LANDLORD_PLAN.monthlyFeePence,
    noVisitsFeePence: landlord.kind === 'manager' ? joinPricePence(false) : null,
    visits: running?.visits ?? true,
    foundingHomesLeft: Math.max(0, (deps.foundingHomes ?? FOUNDING_OFFER.homes) - given.size),
    agreementVersion: agreement.version,
    status: plan?.status ?? 'none',
    joinedOn: plan?.joinedOn ?? null,
    nextCharge,
    endsOn: plan?.endsOn ?? null,
    card: plan?.cardLast4 ? { brand: plan.cardBrand ?? 'card', last4: plan.cardLast4 } : null,
    // A month that is merely due today has not failed to arrive.
    owed:
      owed && (owed.status === 'failed' || owed.declines > 0)
        ? {
            pence: owed.pence,
            state: owed.status === 'failed' ? 'failed' : 'retrying',
            nextTryOn: owed.tryOn,
            later: behind.length
              ? {
                  months: behind.length,
                  pence: behind.reduce((sum, month) => sum + month.pence, 0),
                }
              : null,
          }
        : null,
    spendingLimitPence: plan?.spendingLimitPence ?? LANDLORD_PLAN.spendingLimitPence,
    emergencyLimitPence: plan?.emergencyLimitPence ?? LANDLORD_PLAN.emergencyLimitPence,
    homes: (await homesOf(scope, landlordPartyId)).map((home) => ({
      propertyId: home.propertyId,
      monthlyPence:
        priceOn.get(home.propertyId) ??
        homeMonthlyPence(joinPricePence(running?.visits ?? true), roomFee, home.letRooms),
      letRooms: home.letRooms,
      address: addressLine(home.address, home.postcode),
      onPlan: onPlan.has(home.propertyId),
      freeMonthUsed: given.has(home.propertyId),
    })),
    leaving,
    payments: charges
      .filter((charge) => charge.status === 'paid' || charge.status === 'refunded')
      .map((charge) => ({
        on: ukDay(charge.paidAt!),
        pence: charge.pence,
        homes: charge.homes.length,
        status: charge.status,
      }))
      .reverse(),
  });
}

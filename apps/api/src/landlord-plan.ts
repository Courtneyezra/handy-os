/**
 * The signed-in landlord's plan: what it costs and covers, joining, the card, the two limits, which
 * homes are on it and leaving. As on the rest of their page, who is signed in says whose plan it is.
 */
import {
  API_ROUTES,
  LANDLORD_AGREEMENT,
  FOUNDING_OFFER,
  LANDLORD_PLAN,
  LANDLORD_PLAN_ROUTES,
  MyPlan,
  partyActor,
  systemActor,
  type ApiRoute,
} from '@handy-os/contracts';
import { originOf } from '@handy-os/comms';
import { withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { leavingOn, planPeriodAt, planPeriodStart } from '@handy-os/domain';
import { addressLine, can, homesOf, LandlordNotFoundError, type Principal } from '@handy-os/identity';
import {
  chargeableHomes,
  foundingHomesGiven,
  isLeftFoundingTry,
  monthsToRaise,
  completeCardPage,
  LandlordPlanRefusedError,
  leavePlan,
  openCardPage,
  owedCharge,
  planCharges,
  planHomeIds,
  planOfLandlord,
  refundCancelledFees,
  setPlanHome,
  setPlanLimits,
  startPlan,
  type PaymentProvider,
  type PlanMoney,
} from '@handy-os/money';
import { planHomeVisits, ukDay } from '@handy-os/scheduling';
import type { Env, Hono } from 'hono';
import { NoLandlordFormAddressError, type LandlordDeps } from './landlords';
import { landlordOfParty } from './views/landlord-page';

export interface LandlordPlanDeps extends LandlordDeps {
  /** Where cards are saved and charged. Absent, or without saved cards, nothing that needs one works. */
  payments?: PaymentProvider | null;
  /** How many homes the founding offer covers in all, where not `FOUNDING_OFFER.homes`: tests only. */
  foundingHomes?: number;
  onError?: (error: unknown, route: string) => void;
}

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

const refusal = (error: unknown): Response => {
  if (error instanceof LandlordPlanRefusedError) return answer(422, { error: error.why });
  if (error instanceof LandlordNotFoundError) return answer(404, { error: 'not_found' });
  if (error instanceof NoLandlordFormAddressError) return answer(409, { error: 'no_app_address' });
  throw error;
};

const agreementOf = (deps: LandlordPlanDeps) => deps.agreement ?? LANDLORD_AGREEMENT;

/** The plan as its landlord reads it. */
export async function myPlan(
  scope: BusinessScope,
  landlordPartyId: string,
  deps: LandlordPlanDeps,
  now: Date,
): Promise<MyPlan> {
  const landlord = await landlordOfParty(scope, landlordPartyId);
  if (!landlord) throw new LandlordNotFoundError();
  const agreement = agreementOf(deps);
  const latest = await planOfLandlord(scope, landlord.id);
  // A try left past the founding hold reads as no plan: joining again counts it afresh.
  const plan = latest && (await isLeftFoundingTry(scope, latest, now)) ? null : latest;
  const running = plan && plan.status !== 'ended' ? plan : null;
  const onPlan = new Set(running ? await planHomeIds(scope, running.id) : []);
  const charges = plan ? await planCharges(scope, plan.id) : [];
  const today = ukDay(now);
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
    const homes = (await chargeableHomes(scope, plan)).length;
    if (homes && (!plan.endsOn || on < plan.endsOn))
      nextCharge = { on, pence: homes * LANDLORD_PLAN.monthlyFeePence };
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
                  pence: behind.reduce(
                    (sum, month) => sum + month.homes.length * LANDLORD_PLAN.monthlyFeePence,
                    0,
                  ),
                }
              : null,
          }
        : null,
    spendingLimitPence: plan?.spendingLimitPence ?? LANDLORD_PLAN.spendingLimitPence,
    emergencyLimitPence: plan?.emergencyLimitPence ?? LANDLORD_PLAN.emergencyLimitPence,
    homes: (await homesOf(scope, landlordPartyId)).map((home) => ({
      propertyId: home.propertyId,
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

export function mountLandlordPlan<E extends Env & { Variables: { principal: Principal } }>(
  app: Hono<E>,
  db: Database,
  deps: LandlordPlanDeps,
): void {
  const now = () => deps.now?.() ?? new Date();
  const allowed = (principal: Principal, route: ApiRoute) =>
    route.anyOf.some((capability) => can(principal, capability));

  const money = (principal: Principal): PlanMoney => {
    if (!deps.payments?.cards) throw new LandlordPlanRefusedError('cards_unavailable');
    return { db, context: { businessId: principal.businessId }, provider: deps.payments };
  };

  const view = (principal: Principal) =>
    withBusiness(db, principal, (scope) => myPlan(scope, principal.partyId, deps, now()));

  /** The signed-in landlord's own plan, running or joining. */
  const ownPlan = async (principal: Principal) => {
    const found = await withBusiness(db, principal, async (scope) => {
      const landlord = await landlordOfParty(scope, principal.partyId);
      if (!landlord) throw new LandlordNotFoundError();
      return { landlord, plan: await planOfLandlord(scope, landlord.id) };
    });
    if (!found.plan) throw new LandlordPlanRefusedError('no_plan');
    return { ...found, plan: found.plan };
  };

  const openPage = async (principal: Principal, planId: string, url: string) => {
    const origin = await withBusiness(db, principal, async (scope) => {
      return (await originOf(scope)) ?? deps.publicSiteOrigin?.replace(/\/+$/, '') ?? new URL(url).origin;
    });
    return openCardPage(money(principal), {
      planId,
      successUrl: `${origin}/my-homes/plan?card=done`,
      cancelUrl: `${origin}/my-homes/plan?card=cancelled`,
      by: partyActor(principal.partyId),
      now: now(),
    });
  };

  app.get(API_ROUTES.myPlan.path, async (c) => {
    const principal = c.get('principal');
    if (!allowed(principal, API_ROUTES.myPlan)) return answer(403, { error: 'forbidden' });
    try {
      // A landlord back from the card page is here before the provider's word of it may be.
      const found = deps.payments?.cards ? await ownPlan(principal).catch(() => null) : null;
      if (found?.plan.cardPage) {
        try {
          await completeCardPage(money(principal), found.plan.cardPage, now());
          await withBusiness(db, principal, (scope) =>
            planHomeVisits(scope, systemActor('home_visit_planner'), now()),
          );
        } catch (error) {
          deps.onError?.(error, 'landlord/plan');
        }
      }
      return answer(200, await view(principal));
    } catch (error) {
      return refusal(error);
    }
  });

  const post = (
    key: Exclude<keyof typeof LANDLORD_PLAN_ROUTES, 'myPlan'>,
    run: (principal: Principal, body: unknown, url: string) => Promise<unknown>,
  ) => {
    const route: ApiRoute = API_ROUTES[key];
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (!allowed(principal, route)) return answer(403, { error: 'forbidden' });
      const parsed = route.body!.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return answer(400, { error: 'invalid' });
      try {
        return answer(200, route.response.parse(await run(principal, parsed.data, c.req.url)));
      } catch (error) {
        return refusal(error);
      }
    });
  };

  post('myPlanJoin', async (principal, body, url) => {
    const request = LANDLORD_PLAN_ROUTES.myPlanJoin.body.parse(body);
    // Refused before anything is kept: a plan nobody can pay for is never opened.
    money(principal);
    const { planId } = await withBusiness(db, principal, async (scope) => {
      const landlord = await landlordOfParty(scope, principal.partyId);
      if (!landlord) throw new LandlordNotFoundError();
      return startPlan(scope, {
        landlordId: landlord.id,
        ...request,
        by: partyActor(principal.partyId),
        now: now(),
        agreement: agreementOf(deps),
        foundingHomes: deps.foundingHomes ?? FOUNDING_OFFER.homes,
      });
    });
    return openPage(principal, planId, url);
  });

  post('myPlanCard', async (principal, _body, url) =>
    openPage(principal, (await ownPlan(principal)).plan.id, url),
  );

  post('myPlanLimits', async (principal, body) => {
    const request = LANDLORD_PLAN_ROUTES.myPlanLimits.body.parse(body);
    const { plan } = await ownPlan(principal);
    await withBusiness(db, principal, (scope) =>
      setPlanLimits(scope, { planId: plan.id, ...request, by: partyActor(principal.partyId), now: now() }),
    );
    return view(principal);
  });

  post('myPlanHome', async (principal, body) => {
    const request = LANDLORD_PLAN_ROUTES.myPlanHome.body.parse(body);
    const { plan } = await ownPlan(principal);
    await withBusiness(db, principal, (scope) =>
      setPlanHome(scope, { planId: plan.id, ...request, by: partyActor(principal.partyId), now: now() }),
    );
    return view(principal);
  });

  post('myPlanLeave', async (principal, body) => {
    const request = LANDLORD_PLAN_ROUTES.myPlanLeave.body.parse(body);
    const { plan } = await ownPlan(principal);
    await withBusiness(db, principal, (scope) =>
      leavePlan(scope, { planId: plan.id, ...request, by: partyActor(principal.partyId), now: now() }),
    );
    // Money owed back goes at once; the clock tries again if the provider does not answer now.
    if (deps.payments?.cards) {
      try {
        await refundCancelledFees(money(principal), now());
      } catch (error) {
        deps.onError?.(error, 'landlord/plan/leave');
      }
    }
    return view(principal);
  });
}

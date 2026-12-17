/**
 * The signed-in landlord's plan: what it costs and covers, joining, the card, the two limits, which
 * homes are on it and leaving. As on the rest of their page, who is signed in says whose plan it is.
 */
import {
  API_ROUTES,
  LANDLORD_AGREEMENT,
  FOUNDING_OFFER,
  LANDLORD_PLAN_ROUTES,
  partyActor,
  systemActor,
  type ApiRoute,
} from '@handy-os/contracts';
import { originOf } from '@handy-os/comms';
import { withBusiness, type Database } from '@handy-os/db';
import { can, LandlordNotFoundError, type Principal } from '@handy-os/identity';
import {
  completeCardPage,
  LandlordPlanRefusedError,
  leavePlan,
  openCardPage,
  planOfLandlord,
  refundCancelledFees,
  setPlanHome,
  setPlanLimits,
  startPlan,
  type PaymentProvider,
  type PlanMoney,
} from '@handy-os/money';
import { landlordOfParty, myPlan } from '@handy-os/orchestration';
import { planHomeVisits } from '@handy-os/scheduling';
import type { Env, Hono } from 'hono';
import { NoLandlordFormAddressError, type LandlordDeps } from './landlords';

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

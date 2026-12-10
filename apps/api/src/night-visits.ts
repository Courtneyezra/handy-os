/**
 * The handyman's side of a night make-safe visit: see it, accept it with a time, mark it reached,
 * mark it safe. The writes are @handy-os/orchestration's; accepting reaches the landlord's saved card.
 */
import { API_ROUTES, isUuid, type ApiRoute } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import { can, type Principal } from '@handy-os/identity';
import type { PaymentProvider } from '@handy-os/money';
import {
  acceptNightVisit,
  makeNightVisitSafe,
  nightVisitForHandyman,
  NightVisitRefused,
  reachNightVisit,
} from '@handy-os/orchestration';
import type { Env, Hono } from 'hono';

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

export function mountNightVisits<E extends Env & { Variables: { principal: Principal } }>(
  app: Hono<E>,
  db: Database,
  deps: { payments: PaymentProvider | null; now?: () => Date },
): void {
  const now = () => deps.now?.() ?? new Date();
  const done = { ok: true as const };
  type Ask = { principal: Principal; visitId: string; body: unknown };

  const routes = {
    handymanNightVisit: ({ principal, visitId }: Ask) =>
      withBusiness(db, principal, (scope) =>
        nightVisitForHandyman(scope, { visitJobId: visitId, partyId: principal.partyId }, now()),
      ),
    handymanNightVisitAccept: async ({ principal, visitId, body }: Ask) => {
      if (!deps.payments?.cards) throw new NightVisitRefused('card_declined');
      const { arrivalAt } = API_ROUTES.handymanNightVisitAccept.body.parse(body);
      const outcome = await acceptNightVisit(
        { db, context: { businessId: principal.businessId }, provider: deps.payments },
        { visitJobId: visitId, partyId: principal.partyId, arrivalAt: new Date(arrivalAt) },
        now(),
      );
      return { outcome };
    },
    handymanNightVisitReached: async ({ principal, visitId }: Ask) => {
      await withBusiness(db, principal, (scope) =>
        reachNightVisit(scope, { visitJobId: visitId, partyId: principal.partyId }, now()),
      );
      return done;
    },
    handymanNightVisitSafe: async ({ principal, visitId }: Ask) => {
      await withBusiness(db, principal, (scope) =>
        makeNightVisitSafe(scope, { visitJobId: visitId, partyId: principal.partyId }, now()),
      );
      return done;
    },
  } as const;

  for (const key of Object.keys(routes) as (keyof typeof routes)[]) {
    const route: ApiRoute = API_ROUTES[key];
    app.on(route.method ?? 'GET', route.path, async (c) => {
      const principal = c.get('principal');
      if (!route.anyOf.some((capability) => can(principal, capability)))
        return answer(403, { error: 'forbidden' });
      const visitId = c.req.param('visitId');
      if (!visitId || !isUuid(visitId)) return answer(404, { error: 'not_found' });
      const body: unknown = route.body ? await c.req.json().catch(() => null) : undefined;
      if (route.body && !route.body.safeParse(body).success) return answer(400, { error: 'invalid' });
      try {
        const view = await routes[key]({ principal, visitId, body });
        return answer(200, route.response.parse(view));
      } catch (error) {
        if (error instanceof NightVisitRefused)
          return error.refusal === 'not_found'
            ? answer(404, { error: 'not_found' })
            : answer(422, { error: error.refusal });
        throw error;
      }
    });
  }
}

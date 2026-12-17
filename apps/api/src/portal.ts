/**
 * A homeowner's own routes in Your homes, on the landlords' private-link session: read their page,
 * write how to get in to a home of theirs, and close the account. The customer is whoever is signed
 * in; no route takes one from its address.
 */
import { API_ROUTES, isUuid, partyActor, type ApiRoute } from '@handy-os/contracts';
import { withBusiness, schema, type Database } from '@handy-os/db';
import {
  can,
  DoorNotesNotTheirsError,
  leavePortal,
  NoteSubjectNotFoundError,
  setCustomerDoorNotes,
  type Principal,
} from '@handy-os/identity';
import type { ObjectStore } from '@handy-os/orchestration';
import { and, eq } from 'drizzle-orm';
import type { Env, Hono } from 'hono';
import { myPortal } from './views/portal';

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

export function mountPortal<E extends Env & { Variables: { principal: Principal } }>(
  app: Hono<E>,
  db: Database,
  store: ObjectStore,
  deps: { now?: () => Date },
): void {
  const allowed = (principal: Principal, route: ApiRoute) =>
    route.anyOf.some((capability) => can(principal, capability));

  const read = API_ROUTES.myPortal;
  app.get(read.path, async (c) => {
    const principal = c.get('principal');
    if (!allowed(principal, read)) return answer(403, { error: 'forbidden' });
    const view = await withBusiness(db, principal, (scope) =>
      myPortal(scope, principal.partyId, store, c.req.url),
    );
    return view ? answer(200, read.response.parse(view)) : answer(404, { error: 'not_found' });
  });

  const access = API_ROUTES.myPortalAccess;
  app.post(access.path, async (c) => {
    const principal = c.get('principal');
    if (!allowed(principal, access)) return answer(403, { error: 'forbidden' });
    const propertyId = c.req.param('propertyId');
    if (!isUuid(propertyId)) return answer(404, { error: 'not_found' });
    const parsed = access.body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return answer(400, { error: 'invalid' });
    const view = await withBusiness(db, principal, async (scope) => {
      // A home is theirs only through a job they are the customer of.
      const [theirs] = await scope.tx
        .select({ id: schema.jobs.id })
        .from(schema.jobs)
        .where(
          and(
            eq(schema.jobs.businessId, scope.businessId),
            eq(schema.jobs.customerPartyId, principal.partyId),
            eq(schema.jobs.propertyId, propertyId),
          ),
        )
        .limit(1);
      if (!theirs) return 'not_found' as const;
      try {
        await setCustomerDoorNotes(scope, {
          propertyId,
          ...parsed.data,
          customer: partyActor(principal.partyId),
        });
      } catch (error) {
        if (error instanceof DoorNotesNotTheirsError || error instanceof NoteSubjectNotFoundError)
          return 'not_available' as const;
        throw error;
      }
      return myPortal(scope, principal.partyId, store, c.req.url);
    });
    if (view === 'not_found' || view === null) return answer(404, { error: 'not_found' });
    if (view === 'not_available') return answer(409, { error: 'not_available' });
    return answer(200, access.response.parse(view));
  });

  const leave = API_ROUTES.myPortalLeave;
  app.post(leave.path, async (c) => {
    const principal = c.get('principal');
    if (!allowed(principal, leave)) return answer(403, { error: 'forbidden' });
    await withBusiness(db, principal, (scope) =>
      leavePortal(scope, {
        partyId: principal.partyId,
        by: partyActor(principal.partyId),
        ...(deps.now ? { now: deps.now() } : {}),
      }),
    );
    return answer(200, leave.response.parse({ ok: true }));
  });
}

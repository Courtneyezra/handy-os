/**
 * A homeowner's own routes in Handy Home, on its own private-link session (`home-session.ts`): read their page,
 * write how to get in to a home of theirs, and close the account. The customer is whoever is signed
 * in; no route takes one from its address.
 */
import { startBookAgain } from '@handy-os/comms';
import { API_ROUTES, isUuid, partyActor, type ApiRoute } from '@handy-os/contracts';
import { schema, withBusiness, type Database } from '@handy-os/db';
import {
  can,
  DoorNotesNotTheirsError,
  leavePortal,
  NoteSubjectNotFoundError,
  setCustomerDoorNotes,
  type Principal,
} from '@handy-os/identity';
import type { ObjectStore } from '@handy-os/orchestration';
import type { Env, Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { bookAgainOfferOfJob, myPortal, myPortalPhotos, portalHome, portalHomeIds } from './views/portal';

const { quoteLinks, quotes } = schema;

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
      myPortal(scope, principal.partyId, c.req.url, deps.now?.() ?? new Date()),
    );
    return view ? answer(200, read.response.parse(view)) : answer(404, { error: 'not_found' });
  });

  const photosRoute = API_ROUTES.myPortalPhotos;
  app.get(photosRoute.path, async (c) => {
    const principal = c.get('principal');
    if (!allowed(principal, photosRoute)) return answer(403, { error: 'forbidden' });
    const jobId = c.req.param('jobId');
    if (!isUuid(jobId)) return answer(404, { error: 'not_found' });
    const view = await withBusiness(db, principal, (scope) =>
      myPortalPhotos(scope, principal.partyId, jobId, store, c.req.url),
    );
    return view ? answer(200, photosRoute.response.parse(view)) : answer(404, { error: 'not_found' });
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
      // The same homes the page shows: one outside them is not theirs to change.
      if (!(await portalHomeIds(scope, principal.partyId)).includes(propertyId)) return 'not_found' as const;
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
      return portalHome(scope, principal.partyId, propertyId);
    });
    if (view === 'not_found' || view === null) return answer(404, { error: 'not_found' });
    if (view === 'not_available') return answer(409, { error: 'not_available' });
    return answer(200, access.response.parse(view));
  });

  const offer = API_ROUTES.myPortalBookAgainOffer;
  app.get(offer.path, async (c) => {
    const principal = c.get('principal');
    if (!allowed(principal, offer)) return answer(403, { error: 'forbidden' });
    const token = c.req.param('token');
    const found = await withBusiness(db, principal, async (scope) => {
      const [link] = await scope.tx
        .select({ jobId: quotes.jobId })
        .from(quoteLinks)
        .innerJoin(
          quotes,
          and(eq(quotes.businessId, quoteLinks.businessId), eq(quotes.id, quoteLinks.quoteId)),
        )
        .where(and(eq(quoteLinks.businessId, scope.businessId), eq(quoteLinks.token, token)));
      // A link that is not this account's job offers nothing, whoever holds it.
      return link?.jobId ? bookAgainOfferOfJob(scope, principal.partyId, link.jobId) : null;
    });
    return answer(200, offer.response.parse({ offer: found }));
  });

  const again = API_ROUTES.myPortalBookAgain;
  app.post(again.path, async (c) => {
    const principal = c.get('principal');
    if (!allowed(principal, again)) return answer(403, { error: 'forbidden' });
    const jobId = c.req.param('jobId');
    if (!isUuid(jobId)) return answer(404, { error: 'not_found' });
    // The tap carries no words of its own: an empty body is the tap, and anything else must fit the route.
    const text = (await c.req.text()).trim();
    let sent: unknown = {};
    try {
      if (text) sent = JSON.parse(text);
    } catch {
      return answer(400, { error: 'invalid' });
    }
    const parsed = again.body.safeParse(sent);
    if (!parsed.success) return answer(400, { error: 'invalid' });
    const made = await withBusiness(db, principal, (scope) =>
      startBookAgain(scope, {
        partyId: principal.partyId,
        fromJobId: jobId,
        ...(parsed.data.note ? { note: parsed.data.note } : {}),
        now: deps.now?.() ?? new Date(),
      }),
    );
    if (made.outcome === 'refused') return answer(404, { error: 'not_found' });
    return answer(200, again.response.parse({ jobId: made.jobId, created: made.created }));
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

/**
 * The landlord's own routes, signed in or on their private link, and what Ben does for their page: the sign-in invitation and a
 * home's papers. A landlord's route takes no landlord from its address: who is signed in says whose
 * homes it reads and writes.
 */
import { API_ROUTES, isUuid, LANDLORD_PAGE_ROUTES, partyActor, type ApiRoute } from '@handy-os/contracts';
import { withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { can, LandlordNotFoundError, LandlordRefusedError, type Principal } from '@handy-os/identity';
import {
  dismissWish,
  HomeIssueRefused,
  markEntryUpdated,
  openIssueRepair,
  setHomeFacts,
  wishToNextVisit,
  type ObjectStore,
} from '@handy-os/orchestration';
import { HomeVisitNotFoundError, HomeVisitRefused } from '@handy-os/scheduling';
import type { Env, Hono } from 'hono';
import {
  askItemPhoto,
  askPaper,
  bookOwnVisit,
  filePaper,
  inviteLandlord,
  newHome,
  newHomeList,
  NoLandlordFormAddressError,
  type LandlordDeps,
  type LandlordWriter,
  writeHomeFile,
} from './landlords';
import { absoluteObjectUrl } from './object-url';
import { myHomeRecord, myLandlord, myRepair } from './views/landlord-page';
import { landlordOfParty } from '@handy-os/orchestration';

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

const refusal = (error: unknown): Response => {
  if (error instanceof LandlordRefusedError || error instanceof HomeVisitRefused)
    return answer(422, { error: error.refusal });
  if (error instanceof LandlordNotFoundError || error instanceof HomeVisitNotFoundError)
    return answer(404, { error: 'not_found' });
  if (error instanceof HomeIssueRefused)
    return error.refusal === 'not_found'
      ? answer(404, { error: 'not_found' })
      : answer(422, { error: error.refusal });
  if (error instanceof NoLandlordFormAddressError) return answer(409, { error: 'no_app_address' });
  throw error;
};

type Params = Record<string, string>;
interface Ask {
  principal: Principal;
  params: Params;
  body: unknown;
  url: string;
}

export function mountLandlordPage<E extends Env & { Variables: { principal: Principal } }>(
  app: Hono<E>,
  db: Database,
  store: ObjectStore,
  deps: LandlordDeps,
): void {
  const now = () => deps.now?.() ?? new Date();
  const allowed = (principal: Principal, route: ApiRoute) =>
    route.anyOf.some((capability) => can(principal, capability));

  const read = (
    key: 'myLandlord' | 'myRepair' | 'myHomeRecord',
    view: (scope: BusinessScope, ask: Omit<Ask, 'body'>) => Promise<unknown>,
  ) => {
    const route: ApiRoute = API_ROUTES[key];
    app.get(route.path, async (c) => {
      const principal = c.get('principal');
      if (!allowed(principal, route)) return answer(403, { error: 'forbidden' });
      const params = c.req.param() as Params;
      const found = Object.values(params).every(isUuid)
        ? await withBusiness(db, principal, (scope) => view(scope, { principal, params, url: c.req.url }))
        : null;
      if (!found) return answer(404, { error: 'not_found' });
      return answer(200, route.response.parse(found));
    });
  };
  read('myLandlord', (scope, { principal, url }) => myLandlord(scope, principal.partyId, store, url, now()));
  read('myHomeRecord', (scope, { principal, params }) =>
    myHomeRecord(scope, principal.partyId, params.propertyId!, now()),
  );
  read('myRepair', (scope, { principal, params, url }) =>
    myRepair(scope, principal.partyId, params.jobId!, store, url, now()),
  );

  const post = (key: keyof typeof LANDLORD_PAGE_ROUTES, run: (ask: Ask) => Promise<unknown>) => {
    const route: ApiRoute = API_ROUTES[key];
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (!allowed(principal, route)) return answer(403, { error: 'forbidden' });
      const params = c.req.param() as Params;
      if (!Object.values(params).every(isUuid)) return answer(404, { error: 'not_found' });
      const parsed = route.body?.safeParse(await c.req.json().catch(() => null));
      if (parsed && !parsed.success) return answer(400, { error: 'invalid' });
      try {
        const done = await run({ principal, params, body: parsed?.data, url: c.req.url });
        return answer(200, route.response.parse(done));
      } catch (error) {
        return refusal(error);
      }
    });
  };

  /** The signed-in landlord writing to their own record. */
  const ownRecord = async (principal: Principal) => {
    const landlord = await withBusiness(db, principal, (scope) => landlordOfParty(scope, principal.partyId));
    if (!landlord) throw new LandlordNotFoundError();
    const writer: LandlordWriter = {
      context: principal,
      by: partyActor(principal.partyId),
      createdFrom: 'web_form',
    };
    return { landlordId: landlord.id, writer };
  };
  post('myAddHome', async ({ principal, body }) => {
    const { landlordId, writer } = await ownRecord(principal);
    return newHome(db, writer, landlordId, LANDLORD_PAGE_ROUTES.myAddHome.body.parse(body), deps);
  });
  post('myAddHomeList', async ({ principal, body }) => {
    const { landlordId, writer } = await ownRecord(principal);
    return newHomeList(db, writer, landlordId, LANDLORD_PAGE_ROUTES.myAddHomeList.body.parse(body), deps);
  });
  post('myBookVisit', async ({ principal, body }) => {
    const { landlordId, writer } = await ownRecord(principal);
    return bookOwnVisit(db, writer, landlordId, LANDLORD_PAGE_ROUTES.myBookVisit.body.parse(body), deps);
  });

  post('myWishNextVisit', async ({ principal, params }) => {
    const { landlordId } = await ownRecord(principal);
    await withBusiness(db, principal, (scope) =>
      wishToNextVisit(scope, {
        landlordId,
        issueId: params.issueId!,
        by: partyActor(principal.partyId),
      }),
    );
    return { ok: true };
  });
  post('myIssueRepair', async ({ principal, params }) => {
    const { landlordId } = await ownRecord(principal);
    await withBusiness(db, principal, (scope) =>
      openIssueRepair(scope, {
        landlordId,
        issueId: params.issueId!,
        by: partyActor(principal.partyId),
        now: now(),
      }),
    );
    return { ok: true };
  });
  post('myWishDismiss', async ({ principal, params }) => {
    const { landlordId } = await ownRecord(principal);
    await withBusiness(db, principal, (scope) =>
      dismissWish(scope, {
        landlordId,
        issueId: params.issueId!,
        by: partyActor(principal.partyId),
        now: now(),
      }),
    );
    return { ok: true };
  });

  post('myPreparePaper', async (ask) => {
    const { landlordId } = await ownRecord(ask.principal);
    const asked = await askPaper(
      db,
      ask.principal,
      landlordId,
      ask.params.propertyId!,
      LANDLORD_PAGE_ROUTES.myPreparePaper.body.parse(ask.body),
      store,
      true,
    );
    return { ...asked, url: absoluteObjectUrl(ask.url, asked.url) };
  });
  post('myAddPaper', async (ask) => {
    const { landlordId } = await ownRecord(ask.principal);
    return filePaper(
      db,
      ask.principal,
      landlordId,
      ask.params.propertyId!,
      LANDLORD_PAGE_ROUTES.myAddPaper.body.parse(ask.body),
      store,
      deps,
      true,
    );
  });
  post('myHomeSetFacts', async ({ principal, params, body }) => {
    const { landlordId } = await ownRecord(principal);
    await withBusiness(db, principal, (scope) =>
      setHomeFacts(
        scope,
        {
          ...LANDLORD_PAGE_ROUTES.myHomeSetFacts.body.parse(body),
          landlordId,
          propertyId: params.propertyId!,
          by: partyActor(principal.partyId),
        },
        now(),
      ),
    );
    return { ok: true };
  });

  post('myPaperEntryUpdated', async ({ principal, params }) => {
    const { landlordId } = await ownRecord(principal);
    await withBusiness(db, principal, (scope) =>
      markEntryUpdated(
        scope,
        {
          landlordId,
          propertyId: params.propertyId!,
          paperId: params.paperId!,
          by: partyActor(principal.partyId),
        },
        now(),
      ),
    );
    return { ok: true };
  });

  post('deskInviteLandlord', ({ principal, params }) =>
    inviteLandlord(db, principal, params.landlordId!, deps),
  );
  post('deskPreparePaper', async ({ principal, params, body, url }) => {
    const asked = await askPaper(
      db,
      principal,
      params.landlordId!,
      params.propertyId!,
      LANDLORD_PAGE_ROUTES.deskPreparePaper.body.parse(body),
      store,
    );
    return { ...asked, url: absoluteObjectUrl(url, asked.url) };
  });
  post('deskAddPaper', ({ principal, params, body }) =>
    filePaper(
      db,
      principal,
      params.landlordId!,
      params.propertyId!,
      LANDLORD_PAGE_ROUTES.deskAddPaper.body.parse(body),
      store,
      deps,
    ),
  );

  const homeFile = (
    landlordOf: (ask: Ask) => Promise<string>,
    change: (ask: Ask) => Parameters<typeof writeHomeFile>[4],
  ) => {
    return async (ask: Ask) =>
      writeHomeFile(
        db,
        ask.principal,
        await landlordOf(ask),
        ask.params.propertyId!,
        change(ask),
        deps,
        store,
      );
  };
  const ownLandlord = async ({ principal }: Ask) => (await ownRecord(principal)).landlordId;
  const deskLandlord = async ({ params }: Ask) => params.landlordId!;
  post(
    'myHomeSetPlace',
    homeFile(ownLandlord, ({ body }) => ({
      kind: 'place',
      request: LANDLORD_PAGE_ROUTES.myHomeSetPlace.body.parse(body),
    })),
  );
  post(
    'myHomeAddItem',
    homeFile(ownLandlord, ({ body }) => ({
      kind: 'add',
      request: LANDLORD_PAGE_ROUTES.myHomeAddItem.body.parse(body),
    })),
  );
  post(
    'myHomeRemoveItem',
    homeFile(ownLandlord, ({ params }) => ({ kind: 'remove', itemId: params.itemId! })),
  );
  post(
    'deskHomeSetPlace',
    homeFile(deskLandlord, ({ body }) => ({
      kind: 'place',
      request: LANDLORD_PAGE_ROUTES.deskHomeSetPlace.body.parse(body),
    })),
  );
  post(
    'deskHomeAddItem',
    homeFile(deskLandlord, ({ body }) => ({
      kind: 'add',
      request: LANDLORD_PAGE_ROUTES.deskHomeAddItem.body.parse(body),
    })),
  );
  post(
    'deskHomeRemoveItem',
    homeFile(deskLandlord, ({ params }) => ({ kind: 'remove', itemId: params.itemId! })),
  );
  post('myHomePrepareItemPhoto', async (ask) => {
    const asked = await askItemPhoto(
      db,
      ask.principal,
      await ownLandlord(ask),
      ask.params.propertyId!,
      LANDLORD_PAGE_ROUTES.myHomePrepareItemPhoto.body.parse(ask.body),
      store,
    );
    return { ...asked, url: absoluteObjectUrl(ask.url, asked.url) };
  });
  post('deskHomePrepareItemPhoto', async (ask) => {
    const asked = await askItemPhoto(
      db,
      ask.principal,
      ask.params.landlordId!,
      ask.params.propertyId!,
      LANDLORD_PAGE_ROUTES.deskHomePrepareItemPhoto.body.parse(ask.body),
      store,
    );
    return { ...asked, url: absoluteObjectUrl(ask.url, asked.url) };
  });
}

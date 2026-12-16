/**
 * The home visit routes: the handyman's checklist, Ben's choice of day and report link, and the
 * report a link opens with no sign-in. The writes are @handy-os/scheduling's and
 * @handy-os/orchestration's, each in a business transaction of its own.
 */
import {
  API_ROUTES,
  isUuid,
  partyActor,
  RunningLateRequest,
  VISIT_REPORT_API_PATH,
  VisitReportView,
  visitReportPath,
  type ApiRoute,
} from '@handy-os/contracts';
import { originOf, type GateDeps } from '@handy-os/comms';
import { withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { businessOfInvitationToken, can, type Principal } from '@handy-os/identity';
import {
  addVisitRoom,
  attachRoomVideo,
  confirmRoomDraft,
  confirmVisitPhoto,
  doVisitWish,
  HomeIssueRefused,
  confirmVisitVideo,
  finishHomeVisit,
  handymanVisitView,
  JobCommandError,
  prepareVisitPhoto,
  prepareVisitVideo,
  reportRunningLate,
  saveVisitCheck,
  setVisitUpkeep,
  startHomeVisit,
  visitReport,
  type ObjectStore,
} from '@handy-os/orchestration';
import { MoneyRuleError, NotFoundError as MoneyNotFoundError } from '@handy-os/money';
import {
  bookHomeVisit,
  cannotMakeHomeVisit,
  HomeVisitNotFoundError,
  HomeVisitRefused,
  issueVisitReportLink,
  unbookHomeVisit,
} from '@handy-os/scheduling';
import type { Env, Hono } from 'hono';
import { commandFailure } from './commands';
import { NoLandlordFormAddressError, type LandlordDeps } from './landlords';
import { absoluteObjectUrl } from './object-url';
import {
  deskVisitMoney,
  handymanVisitPay,
  recordManualVisitFromDesk,
  signOffVisitFromDesk,
} from './visit-money';

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

const refusal = (error: unknown): Response => {
  if (error instanceof HomeVisitRefused) return answer(422, { error: error.refusal });
  if (error instanceof HomeIssueRefused)
    return error.refusal === 'not_found'
      ? answer(404, { error: 'not_found' })
      : answer(422, { error: error.refusal });
  if (error instanceof HomeVisitNotFoundError) return answer(404, { error: 'not_found' });
  if (error instanceof NoLandlordFormAddressError) return answer(409, { error: 'no_app_address' });
  if (error instanceof MoneyNotFoundError) return answer(404, { error: 'not_found' });
  if (error instanceof MoneyRuleError) return answer(422, { error: 'money_not_ready' });
  const command = error instanceof JobCommandError ? commandFailure(error) : null;
  if (command) return command;
  throw error;
};

/** The report behind its link: no session, because the link's token is the credential. */
export function mountVisitReport<E extends Env>(
  app: Hono<E>,
  db: Database,
  photos: ObjectStore | null,
  now: () => Date,
): void {
  app.get(`${VISIT_REPORT_API_PATH}/:token`, async (c) => {
    const token = c.req.param('token');
    const businessId = businessOfInvitationToken(token);
    const view =
      businessId && photos
        ? await withBusiness(db, { businessId }, (scope) => visitReport(scope, token, photos, now()))
        : null;
    if (!view) return answer(404, { error: 'not_found' });
    return answer(
      200,
      VisitReportView.parse({
        ...view,
        checks: view.checks.map((check) => ({
          ...check,
          photos: check.photos.map((photo) => ({ ...photo, url: absoluteObjectUrl(c.req.url, photo.url) })),
          video: check.video && absoluteObjectUrl(c.req.url, check.video),
        })),
      }),
    );
  });
}

type Params = Record<string, string>;
interface Ask {
  principal: Principal;
  params: Params;
  body: unknown;
  url: string;
}

export function mountHomeVisits<E extends Env & { Variables: { principal: Principal } }>(
  app: Hono<E>,
  db: Database,
  photos: ObjectStore | null,
  deps: LandlordDeps,
  /** Absent, running late answers 503: nobody would be told. */
  notices: GateDeps | null,
): void {
  const now = () => deps.now?.() ?? new Date();
  const inScope = async <T>(principal: Principal, run: (scope: BusinessScope) => Promise<T>) =>
    withBusiness(db, principal, run);
  const done = { ok: true as const };
  const store = (): ObjectStore => {
    if (!photos) throw new Error('no object store is configured for visit photos');
    return photos;
  };
  const mine = ({ principal, params }: Ask) => ({ visitId: params.visitId!, partyId: principal.partyId });
  const signed = <T extends { url: string | null }>(requestUrl: string, value: T): T => ({
    ...value,
    url: value.url ? absoluteObjectUrl(requestUrl, value.url) : null,
  });

  const routes = {
    handymanVisit: async (ask: Ask) => {
      const view = await inScope(ask.principal, async (scope) => ({
        // The view refuses anyone the visit is not booked for, before its pay is read.
        ...(await handymanVisitView(scope, mine(ask), store(), now())),
        pay: await handymanVisitPay(scope, ask.principal.partyId, ask.params.visitId!),
      }));
      return {
        ...view,
        checks: view.checks.map((check) => ({
          ...check,
          photo: check.photo && signed(ask.url, check.photo),
          before: check.before && signed(ask.url, check.before),
          after: check.after && signed(ask.url, check.after),
          video: check.video && signed(ask.url, check.video),
        })),
      };
    },
    handymanVisitStart: async (ask: Ask) => {
      await inScope(ask.principal, (scope) => startHomeVisit(scope, mine(ask), now()));
      return done;
    },
    handymanVisitRoom: async (ask: Ask) => {
      const body = API_ROUTES.handymanVisitRoom.body.parse(ask.body);
      await inScope(ask.principal, (scope) => addVisitRoom(scope, { ...mine(ask), ...body }));
      return done;
    },
    handymanVisitCheck: async (ask: Ask) => {
      const body = API_ROUTES.handymanVisitCheck.body.parse(ask.body);
      await inScope(ask.principal, (scope) =>
        saveVisitCheck(scope, { ...mine(ask), checkId: ask.params.checkId!, ...body }, store()),
      );
      return done;
    },
    handymanVisitPhoto: async (ask: Ask) => {
      const body = API_ROUTES.handymanVisitPhoto.body.parse(ask.body);
      const prepared = await prepareVisitPhoto(db, ask.principal, { ...mine(ask), ...body }, store());
      return 'uploadUrl' in prepared
        ? { ...prepared, uploadUrl: absoluteObjectUrl(ask.url, prepared.uploadUrl) }
        : signed(ask.url, prepared);
    },
    handymanVisitPhotoStored: async (ask: Ask) =>
      signed(
        ask.url,
        await confirmVisitPhoto(
          db,
          ask.principal,
          { ...mine(ask), documentId: ask.params.documentId! },
          store(),
        ),
      ),
    handymanVisitVideo: async (ask: Ask) => {
      const body = API_ROUTES.handymanVisitVideo.body.parse(ask.body);
      const prepared = await prepareVisitVideo(db, ask.principal, { ...mine(ask), ...body }, store());
      return 'uploadUrl' in prepared
        ? { ...prepared, uploadUrl: absoluteObjectUrl(ask.url, prepared.uploadUrl) }
        : signed(ask.url, prepared);
    },
    handymanVisitVideoStored: async (ask: Ask) =>
      signed(
        ask.url,
        await confirmVisitVideo(
          db,
          ask.principal,
          { ...mine(ask), documentId: ask.params.documentId! },
          store(),
        ),
      ),
    handymanVisitCheckVideo: async (ask: Ask) => {
      const body = API_ROUTES.handymanVisitCheckVideo.body.parse(ask.body);
      await inScope(ask.principal, (scope) =>
        attachRoomVideo(
          scope,
          { ...mine(ask), checkId: ask.params.checkId!, videoId: body.videoId, stillId: body.stillId },
          store(),
        ),
      );
      return done;
    },
    handymanVisitConfirmRoom: async (ask: Ask) => {
      const body = API_ROUTES.handymanVisitConfirmRoom.body.parse(ask.body);
      await inScope(ask.principal, (scope) =>
        confirmRoomDraft(scope, { ...mine(ask), checkId: ask.params.checkId!, ...body }, now()),
      );
      return done;
    },
    handymanVisitUpkeep: async (ask: Ask) => {
      const body = API_ROUTES.handymanVisitUpkeep.body.parse(ask.body);
      await inScope(ask.principal, (scope) => setVisitUpkeep(scope, { ...mine(ask), ...body }, now()));
      return done;
    },
    handymanVisitFinish: async (ask: Ask) => {
      await inScope(ask.principal, (scope) => finishHomeVisit(scope, mine(ask), now()));
      return done;
    },
    handymanVisitRunningLate: async (ask: Ask) => {
      if (!notices) throw new JobCommandError('notices_not_configured');
      const { minutes } = RunningLateRequest.parse(ask.body);
      return reportRunningLate(
        db,
        ask.principal,
        { visitId: ask.params.visitId!, byPartyId: ask.principal.partyId, minutes },
        notices.now?.() ?? now(),
      );
    },
    handymanVisitWishDone: async (ask: Ask) => {
      await inScope(ask.principal, (scope) =>
        doVisitWish(scope, { ...mine(ask), issueId: ask.params.issueId! }, now()),
      );
      return done;
    },
    handymanVisitCannotMake: async (ask: Ask) => {
      await inScope(ask.principal, (scope) =>
        cannotMakeHomeVisit(
          scope,
          { visitId: ask.params.visitId!, contractorPartyId: ask.principal.partyId },
          now(),
        ),
      );
      return done;
    },
    deskBookVisit: async (ask: Ask) => {
      const body = API_ROUTES.deskBookVisit.body.parse(ask.body);
      await inScope(ask.principal, (scope) =>
        bookHomeVisit(
          scope,
          { visitId: ask.params.visitId!, ...body, by: partyActor(ask.principal.partyId) },
          now(),
        ),
      );
      return done;
    },
    deskUnbookVisit: async (ask: Ask) => {
      await inScope(ask.principal, (scope) =>
        unbookHomeVisit(
          scope,
          { visitId: ask.params.visitId!, by: partyActor(ask.principal.partyId) },
          now(),
        ),
      );
      return done;
    },
    deskVisitMoney: async (ask: Ask) =>
      inScope(ask.principal, (scope) => deskVisitMoney(scope, ask.params.visitId!, now())),
    signOffVisit: async (ask: Ask) =>
      inScope(ask.principal, (scope) =>
        signOffVisitFromDesk(scope, ask.principal, ask.params.visitId!, now()),
      ),
    recordManualVisitPayout: async (ask: Ask) => {
      const body = API_ROUTES.recordManualVisitPayout.body.parse(ask.body);
      return inScope(ask.principal, (scope) =>
        recordManualVisitFromDesk(scope, ask.principal, ask.params.visitId!, body, now()),
      );
    },
    deskVisitReportLink: async (ask: Ask) =>
      inScope(ask.principal, async (scope) => {
        const origin = (await originOf(scope)) ?? deps.publicSiteOrigin?.replace(/\/+$/, '') ?? null;
        if (!origin) throw new NoLandlordFormAddressError();
        const link = await issueVisitReportLink(
          scope,
          { visitId: ask.params.visitId!, by: partyActor(ask.principal.partyId) },
          now(),
        );
        return { url: `${origin}${visitReportPath(link.token)}`, expiresAt: link.expiresAt.toISOString() };
      }),
  } as const;

  for (const key of Object.keys(routes) as (keyof typeof routes)[]) {
    const route: ApiRoute = API_ROUTES[key];
    app.on(route.method ?? 'GET', route.path, async (c) => {
      const principal = c.get('principal');
      if (!route.anyOf.some((capability) => can(principal, capability)))
        return answer(403, { error: 'forbidden' });
      const params = c.req.param() as Params;
      if (!Object.values(params).every(isUuid)) return answer(404, { error: 'not_found' });
      const body: unknown = route.body ? await c.req.json().catch(() => null) : undefined;
      if (route.body && !route.body.safeParse(body).success) return answer(400, { error: 'invalid' });
      try {
        const view = await routes[key]({ principal, params, body, url: c.req.url });
        return answer(200, route.response.parse(view));
      } catch (error) {
        return refusal(error);
      }
    });
  }
}

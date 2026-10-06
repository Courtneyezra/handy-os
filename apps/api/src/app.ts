/**
 * The API as one app: the routes of the contract under /v1, behind the auth middleware, with Clerk's
 * webhook and the customer's quote page mounted apart from them.
 *
 * Every /v1 route is in `API_ROUTES` (@handy-os/contracts), and is served the same way: the request
 * must be someone (401), they must hold one of the route's capabilities (403, asked of `can`), the
 * read runs in their business and no other (`withBusiness`), and the answer is held to the route's
 * schema before it leaves. Every /v1 route reads; none changes anything.
 *
 * The quote page is not behind a login (quote-page.ts): its link's token is the credential, and its
 * payment webhook proves itself by signature. It is mounted only when the app is given what it needs.
 */
import { API_ROUTES, isUuid, type ApiResponse, type ApiRoute, type ApiRouteKey } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import { can, type Principal } from '@handy-os/identity';
import { Hono } from 'hono';
import { authenticateRequest, unauthenticated, type Auth } from './auth';
import { CORE_EXCEPTION_SOURCES, deskJobs, exceptionsQueue, type ExceptionSource } from './views/desk';
import { handymanWork, NO_DRAFT_QUOTES, type DraftQuoteSource } from './views/handyman';
import { me } from './views/me';
import { jobSheet } from './views/sheet';
import { createQuotePageRoutes, type QuotePageDeps } from './quote-page';
import { handleClerkWebhook } from './webhooks';

export interface AppOptions {
  auth: Auth;
  /**
   * What feeds the exceptions queue. The core tables' own sources when not given; a lane that can
   * say something needs a person (a quote outside its guardrails, a held item) adds its source here.
   */
  exceptionSources?: readonly ExceptionSource[];
  /** Which of a handyman's jobs have a draft quote waiting for him. None when not given: the pricing lane's. */
  draftQuotes?: DraftQuoteSource;
  /**
   * The customer's quote page: its payment provider, the webhook's secrets and the two origins. Not
   * given, the page's routes are not served at all.
   */
  quotePage?: Omit<QuotePageDeps, 'db' | 'now'>;
}

/** What a route's read is handed: who is asking, their business's transaction, the path's parameters, the time. */
interface Ask {
  principal: Principal;
  scope: BusinessScope;
  params: Record<string, string>;
  now: Date;
}

type Env = { Variables: { principal: Principal } };

const refuse = (status: 403 | 404 | 500, error: string) => Response.json({ error }, { status });

export function createApp({
  auth,
  exceptionSources = CORE_EXCEPTION_SOURCES,
  draftQuotes = NO_DRAFT_QUOTES,
  quotePage,
}: AppOptions): Hono<Env> {
  const app = new Hono<Env>();

  // Apart from the routes: authenticated by Clerk's signature over the raw body, not by a session.
  app.all('/webhooks/clerk', (c) => handleClerkWebhook(auth, c.req.raw));

  if (quotePage) {
    // Apart from the routes too: the link's token is the credential, and the provider's webhook its signature.
    const quotes = createQuotePageRoutes({ ...quotePage, db: auth.db, now: auth.now });
    for (const path of ['/public/v1/quotes/*', '/q/*', '/webhooks/payments/*'])
      app.all(path, (c) => quotes(c.req.raw));
  }

  app.use('/v1/*', async (c, next): Promise<Response | void> => {
    const principal = await authenticateRequest(auth, c.req.raw);
    if (!principal) return unauthenticated();
    c.set('principal', principal);
    await next();
    // What these routes answer is about people; no cache between the API and the person keeps it.
    c.header('cache-control', 'no-store');
  });

  /** Serve one route of the contract. A read that answers null is a 404. */
  const serve = <K extends ApiRouteKey>(key: K, read: (ask: Ask) => Promise<ApiResponse<K> | null>) => {
    const route: ApiRoute = API_ROUTES[key];
    app.get(route.path, async (c) => {
      const principal = c.get('principal');
      if (route.anyOf.length && !route.anyOf.some((capability) => can(principal, capability)))
        return refuse(403, 'forbidden');
      const now = auth.now?.() ?? new Date();
      const answer = await withBusiness(auth.db, principal, (scope) =>
        read({ principal, scope, params: c.req.param(), now }),
      );
      if (answer === null) return refuse(404, 'not_found');
      return c.json(route.response.parse(answer));
    });
  };

  serve('me', ({ scope, principal }) => me(scope, principal));
  serve('handymanWork', ({ scope, principal, now }) =>
    handymanWork(scope, principal.partyId, now, draftQuotes),
  );
  serve('deskExceptions', ({ scope, now }) => exceptionsQueue(scope, now, exceptionSources));
  serve('deskJobs', ({ scope }) => deskJobs(scope));
  serve('jobSheet', async ({ scope, principal, params, now }) => {
    const { jobId } = params;
    return isUuid(jobId) ? jobSheet(scope, principal, jobId, now) : null;
  });

  app.notFound(() => refuse(404, 'not_found'));
  app.onError((error) => {
    // The reason stays in the log; the answer says only that it was ours.
    console.error(error);
    return refuse(500, 'internal');
  });
  return app;
}

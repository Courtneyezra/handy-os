/**
 * How the ops console's routes are served: the same rules as `createApp`'s own. The request must be
 * someone (the /v1 middleware already said so), they must hold one of the route's capabilities (403,
 * asked of `can`), the work runs in their business and no other (`withBusiness`), and the answer is
 * held to the route's schema before it leaves. A POST body the contract does not recognise is a 400
 * before any change.
 */
import { API_ROUTES, type ApiResponse, type ApiRoute, type ApiRouteKey } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import { can, PermissionDeniedError, type Principal } from '@handy-os/identity';
import type { Hono } from 'hono';
import type { AppOptions } from '../app';

export type OpsEnv = { Variables: { principal: Principal } };

/** What the ops console's areas are handed: the app to mount on and what the host gave `createApp`. */
export interface OpsContext {
  app: Hono<OpsEnv>;
  options: AppOptions;
}

/** A refusal an ops route turns into a status. Anything else is a fault. */
export class OpsRefusal extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422 | 502 | 503,
    readonly code: string,
  ) {
    super(code);
    this.name = 'OpsRefusal';
  }
}

const refuse = (status: number, error: string) => Response.json({ error }, { status });

const refusal = (error: unknown): Response | null => {
  if (error instanceof OpsRefusal) return refuse(error.status, error.code);
  if (error instanceof PermissionDeniedError) return refuse(403, 'forbidden');
  return null;
};

export interface OpsAsk<B = unknown> {
  principal: Principal;
  scope: BusinessScope;
  params: Record<string, string>;
  now: Date;
  body: B;
  /** The query string's parameters, for a route that names them. */
  query: Record<string, string>;
  /** The request's own URL: a memory-store read link is made absolute against it. */
  requestUrl: string;
}

const allowed = (route: ApiRoute, principal: Principal) =>
  !route.anyOf.length || route.anyOf.some((capability) => can(principal, capability));

/** Serve one GET route of the contract inside the asker's business. A read that answers null is a 404. */
export function opsRead<K extends ApiRouteKey>(
  { app, options }: OpsContext,
  key: K,
  read: (ask: OpsAsk<undefined>) => Promise<ApiResponse<K> | null>,
): void {
  const route: ApiRoute = API_ROUTES[key];
  if (route.method && route.method !== 'GET') throw new Error(`${key} is a ${route.method}; opsRead reads`);
  app.get(route.path, async (c) => {
    const principal = c.get('principal');
    if (!allowed(route, principal)) return refuse(403, 'forbidden');
    const now = options.auth.now?.() ?? new Date();
    try {
      const answer = await withBusiness(options.auth.db, principal, (scope) =>
        read({
          principal,
          scope,
          params: c.req.param(),
          now,
          body: undefined,
          query: c.req.query(),
          requestUrl: c.req.url,
        }),
      );
      if (answer === null) return refuse(404, 'not_found');
      return c.json(route.response.parse(answer));
    } catch (error) {
      const refused = refusal(error);
      if (refused) return refused;
      throw error;
    }
  });
}

/**
 * Serve one POST route of the contract inside the asker's business, in one transaction: the change
 * and its events commit together or not at all.
 */
export function opsWrite<K extends ApiRouteKey>(
  { app, options }: OpsContext,
  key: K,
  act: (ask: OpsAsk) => Promise<ApiResponse<K>>,
): void {
  const route: ApiRoute = API_ROUTES[key];
  if (route.method !== 'POST' || !route.body) throw new Error(`${key} is not a POST with a body`);
  const body = route.body;
  app.post(route.path, async (c) => {
    const principal = c.get('principal');
    if (!allowed(route, principal)) return refuse(403, 'forbidden');
    const parsed = body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return refuse(400, 'bad_request');
    const now = options.auth.now?.() ?? new Date();
    try {
      const answer = await withBusiness(options.auth.db, principal, (scope) =>
        act({
          principal,
          scope,
          params: c.req.param(),
          now,
          body: parsed.data,
          query: c.req.query(),
          requestUrl: c.req.url,
        }),
      );
      return c.json(route.response.parse(answer));
    } catch (error) {
      const refused = refusal(error);
      if (refused) return refused;
      throw error;
    }
  });
}

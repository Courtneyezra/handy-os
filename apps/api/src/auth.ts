/**
 * The auth middleware: who a request is, or that it is nobody.
 *
 * Written against the web-standard `Request` and `Response`, so it mounts under whichever router the
 * routes are built on. It reads the credential and the business the request names, and hands both to
 * the one place that decides (`authenticate` in @handy-os/identity). It decides nothing itself, and
 * what the principal may then do is asked of `can`.
 */
import { BUSINESS_HEADER, DESK_LIVE_ROUTE } from '@handy-os/contracts';
import type { Database } from '@handy-os/db';
import {
  authenticate,
  createClerkAuthProvider,
  loadClerkConfig,
  type AuthProvider,
  type Principal,
} from '@handy-os/identity';

// The header a request names its business in is the contract's: the web app sends the same one.
export { BUSINESS_HEADER };

/** The cookie Clerk keeps the session token in for a browser on the app's own origin. */
const SESSION_COOKIE = '__session';

export interface Auth {
  db: Database;
  /** Null when no login provider is configured: every request is then nobody. */
  provider: AuthProvider | null;
  /** The signing secret of Clerk's webhook endpoint. Null, and its webhooks are refused. */
  clerkWebhookSigningSecret: string | null;
  /** The clock, for tests. */
  now?: () => Date;
}

/**
 * The auth of a running process, from its environment. In production Clerk must be fully configured
 * or this throws, which stops the process at startup (`loadClerkConfig`). Elsewhere, with no Clerk
 * configured, there is no provider: nobody can sign in, and nothing falls back to a default user.
 */
export function createAuthFromEnv(db: Database, env: NodeJS.ProcessEnv = process.env): Auth {
  const clerk = loadClerkConfig(env);
  return {
    db,
    provider: clerk ? createClerkAuthProvider(clerk) : null,
    clerkWebhookSigningSecret: clerk?.webhookSigningSecret ?? null,
  };
}

/** The credential a request carries: a bearer token, or the session cookie. */
export function credentialOf(request: Request): string | null {
  const authorization = request.headers.get('authorization');
  if (authorization !== null) {
    // A request that sends an Authorization header is judged on it, never on a cookie beside it.
    const bearer = /^Bearer +(\S+)$/i.exec(authorization.trim());
    return bearer?.[1] ?? null;
  }
  return cookieNamed(request, SESSION_COOKIE);
}

export function cookieNamed(request: Request, name: string): string | null {
  for (const pair of (request.headers.get('cookie') ?? '').split(';')) {
    const at = pair.indexOf('=');
    if (at > 0 && pair.slice(0, at).trim() === name) return pair.slice(at + 1).trim() || null;
  }
  return null;
}

/** The business a request names: its header, or for the live stream, which cannot send one, its query. */
function businessOf(request: Request): string | null {
  const header = request.headers.get(BUSINESS_HEADER);
  if (header !== null) return header;
  const url = new URL(request.url);
  return url.pathname === DESK_LIVE_ROUTE.path ? url.searchParams.get('business') : null;
}

/**
 * The principal behind a request, or null: the party the request's login is linked to in the
 * business it names, with the roles they hold there. Throws only when the credential could not be
 * checked.
 */
export async function authenticateRequest(auth: Auth, request: Request): Promise<Principal | null> {
  if (!auth.provider) return null;
  return authenticate(
    auth.db,
    auth.provider,
    { credential: credentialOf(request), businessId: businessOf(request) },
    auth.now?.() ?? new Date(),
  );
}

/**
 * The one answer to a request from nobody. It is the same whatever was wrong, so it says nothing
 * about which logins or businesses exist.
 */
export const unauthenticated = (): Response =>
  Response.json({ error: 'unauthenticated' }, { status: 401, headers: { 'www-authenticate': 'Bearer' } });

export type AuthenticatedHandler = (request: Request, principal: Principal) => Response | Promise<Response>;

/**
 * Wrap a handler so it runs only for a signed-in principal; anyone else gets 401 and the handler is
 * never called.
 */
export function requireAuth(
  auth: Auth,
  handler: AuthenticatedHandler,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const principal = await authenticateRequest(auth, request);
    if (!principal) return unauthenticated();
    return handler(request, principal);
  };
}

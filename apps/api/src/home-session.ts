/**
 * Handy Home's own private link, with no sign-in. The link's token is swapped for a cookie that carries
 * it, so the address can drop it, and the cookie opens only Handy Home's own routes (`/v1/handy-home`),
 * with the customer role's rights and nothing else. It is a different cookie, path and session from the
 * landlords' private link (`landlord-session.ts`): a landlord's link never opens a homeowner's page and
 * a homeowner's never opens a landlord's. The link is looked up on every request, so the session ends
 * with it: replaced, run out, left or erased.
 *
 * A homeowner with no session asks for a fresh link by number. It goes to the number on record, and the
 * answer is the same whatever the number was.
 */
import {
  HandyHomeSendLinkAccepted,
  HandyHomeSendLinkRequest,
  HandyHomeSessionRequest,
  HandyHomeSessionView,
  HANDY_HOME_SEND_LINK_API_PATH,
  HANDY_HOME_SESSION_API_PATH,
  systemActor,
} from '@handy-os/contracts';
import { handyHomeUrl, sendLandlordLink } from '@handy-os/comms';
import { withBusiness, type Database } from '@handy-os/db';
import {
  businessOfLandlordLink,
  issuePortalLinkUnlessRecent,
  parsePhone,
  portalAccountWithPhone,
  portalLinkPrincipal,
  restorePortalLink,
  type Principal,
} from '@handy-os/identity';
import type { Env, Hono } from 'hono';
import { cookieNamed, type Auth } from './auth';
import { jsonBody, LANDLORD_LINK_REPEAT_AFTER_MS, type LandlordSessionDeps } from './landlord-session';
import { NoLandlordFormAddressError } from './landlords';

const COOKIE = 'handy_home';
/** The cookie goes only to Handy Home's own routes, never to the landlords'. */
const COOKIE_PATH = '/v1/handy-home';

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });

const isJson = (request: Request) => /^application\/json\b/i.test(request.headers.get('content-type') ?? '');

/** `Secure` everywhere but a loopback address, where the app is served over plain http. */
const setCookie = (request: Request, value: string, maxAgeSeconds: number) => {
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(request.url).hostname);
  return `${COOKIE}=${value}; Path=${COOKIE_PATH}; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax${loopback ? '' : '; Secure'}`;
};

/**
 * The homeowner a request's link cookie signs in, or null where it signs in nobody: no cookie, a link
 * that no longer opens, a path that is not Handy Home's own, or a request that names another
 * credential. `refused` is a change sent as anything but JSON, which a form on another page could send
 * with the cookie.
 */
export async function homeSessionOf(auth: Auth, request: Request): Promise<Principal | 'refused' | null> {
  const { pathname } = new URL(request.url);
  if (pathname !== COOKIE_PATH && !pathname.startsWith(`${COOKIE_PATH}/`)) return null;
  if (request.headers.has('authorization')) return null;
  const token = cookieNamed(request, COOKIE);
  const businessId = token ? businessOfLandlordLink(token) : null;
  if (!token || !businessId) return null;
  const at = auth.now?.() ?? new Date();
  const found = await withBusiness(auth.db, { businessId }, (scope) => portalLinkPrincipal(scope, token, at));
  if (!found) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD' && !isJson(request)) return 'refused';
  return found.principal;
}

export function mountHomeSession<E extends Env>(app: Hono<E>, db: Database, deps: LandlordSessionDeps): void {
  const now = () => deps.now?.() ?? new Date();

  app.post(HANDY_HOME_SESSION_API_PATH, async (c) => {
    const parsed = HandyHomeSessionRequest.safeParse(await jsonBody(c.req.raw));
    if (!parsed.success) return answer(400, { error: 'invalid' });
    const { token } = parsed.data;
    const businessId = businessOfLandlordLink(token);
    const at = now();
    const found = businessId
      ? await withBusiness(db, { businessId }, (scope) => portalLinkPrincipal(scope, token, at))
      : null;
    if (!found) return answer(404, { error: 'not_found' });
    const seconds = Math.floor((found.expiresAt.getTime() - at.getTime()) / 1000);
    return answer(200, HandyHomeSessionView.parse({ ok: true }), {
      'set-cookie': setCookie(c.req.raw, token, seconds),
    });
  });

  app.delete(HANDY_HOME_SESSION_API_PATH, (c) =>
    answer(200, HandyHomeSessionView.parse({ ok: true }), { 'set-cookie': setCookie(c.req.raw, '', 0) }),
  );

  const { businessId, providers } = deps;
  if (!businessId) return;

  const send = async (phone: string): Promise<void> => {
    // A new link ends the one before, so none is made that could not be sent.
    if (!providers) return;
    const context = { businessId };
    const link = await withBusiness(db, context, async (scope) => {
      const homeowner = await portalAccountWithPhone(scope, phone);
      if (!homeowner) return null;
      if (!(await handyHomeUrl(scope, '', deps.publicSiteOrigin))) throw new NoLandlordFormAddressError();
      const made = await issuePortalLinkUnlessRecent(scope, {
        accountId: homeowner.accountId,
        by: systemActor('landlord_link'),
        now: now(),
        minAgeMs: LANDLORD_LINK_REPEAT_AFTER_MS,
      });
      if (!made) return null;
      return {
        url: (await handyHomeUrl(scope, made.token, deps.publicSiteOrigin))!,
        partyId: made.partyId,
        homeowner: true as const,
        toPhone: phone,
        replaced: { accountId: homeowner.accountId, held: made.replaced },
      };
    });
    if (!link) return;
    const { replaced, ...message } = link;
    let sent: Awaited<ReturnType<typeof sendLandlordLink>> | null = null;
    try {
      sent = await sendLandlordLink(db, context, message, {
        providers,
        whatsappInWindow: true,
        ...(deps.now ? { now: deps.now } : {}),
      });
    } finally {
      // Only a send known to have failed puts the old link back. One that threw may still have gone out
      // with the new link, which stays. Either way the attempt counts toward the hourly limit.
      if (sent && (sent.outcome === 'refused' || sent.outcome === 'failed'))
        await withBusiness(db, context, (scope) =>
          restorePortalLink(scope, {
            accountId: replaced.accountId,
            replaced: replaced.held,
            by: systemActor('landlord_link'),
          }),
        );
    }
  };

  app.post(HANDY_HOME_SEND_LINK_API_PATH, async (c) => {
    const parsed = HandyHomeSendLinkRequest.safeParse(await jsonBody(c.req.raw));
    if (!parsed.success) return answer(400, { error: 'invalid' });
    const phone = parsePhone(parsed.data.mobile);
    if (!phone) return answer(422, { error: 'phone_unread' });
    // Not waited for: a homeowner's number must answer no more slowly than a stranger's.
    const work = send(phone).catch((error: unknown) => {
      (deps.onError ?? ((e) => console.error('handy home link not sent', e)))(error, 'handy-home-link');
    });
    deps.background?.(work);
    return answer(200, HandyHomeSendLinkAccepted.parse({ ok: true }));
  });
}

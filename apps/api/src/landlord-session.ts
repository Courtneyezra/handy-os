/**
 * A landlord's private link, with no sign-in. The link's token is swapped for a cookie that carries it,
 * so the address can drop it, and the cookie opens only that landlord's own routes, with the landlord
 * role's rights. The link is looked up on every request, so the session ends with it: replaced, run
 * out or erased.
 *
 * A homeowner who kept a paid job in Your homes signs in the same way, on their own link, and acts
 * with the customer role only.
 *
 * A landlord with no session asks for a fresh link by number. It goes to the number on record, and
 * the answer is the same whatever the number was.
 */
import {
  LandlordSendLinkAccepted,
  LandlordSendLinkRequest,
  LandlordSessionRequest,
  LandlordSessionView,
  LANDLORD_SEND_LINK_API_PATH,
  LANDLORD_SESSION_API_PATH,
  systemActor,
} from '@handy-os/contracts';
import { landlordFormUrl, sendLandlordLink } from '@handy-os/comms';
import { withBusiness, type Database } from '@handy-os/db';
import {
  businessOfLandlordLink,
  issueLandlordLinkUnlessRecent,
  issuePortalLinkUnlessRecent,
  landlordLinkPrincipal,
  landlordWithPhone,
  parsePhone,
  portalAccountWithPhone,
  portalLinkPrincipal,
  restorePortalLink,
  type PortalLinkHeld,
  type Principal,
} from '@handy-os/identity';
import type { Env, Hono } from 'hono';
import { cookieNamed, type Auth } from './auth';
import { NoLandlordFormAddressError, type LandlordDeps } from './landlords';

const COOKIE = 'handy_landlord';
/** The cookie goes only to the landlord's own routes. */
const COOKIE_PATH = '/v1/landlord';
/** A link texted from a public page is not sent again for this long, so a number cannot be flooded. */
export const LANDLORD_LINK_REPEAT_AFTER_MS = 60 * 60_000;
const MAX_BYTES = 1024;

export interface LandlordSessionDeps extends LandlordDeps {
  /**
   * The business whose landlords may ask for their link by number. Absent, nobody can ask.
   */
  businessId?: string;
  /** Takes the sending of an asked-for link, which the answer does not wait for. */
  background?: (work: Promise<void>) => void;
  onError?: (error: unknown, route: string) => void;
}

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
 * The landlord a request's link cookie signs in, or null where it signs in nobody: no cookie, a link
 * that no longer opens, a path that is not the landlord's own, or a request that names another
 * credential. `refused` is a change sent as anything but JSON, which a form on another page could send
 * with the cookie.
 */
export async function landlordSessionOf(auth: Auth, request: Request): Promise<Principal | 'refused' | null> {
  const { pathname } = new URL(request.url);
  if (pathname !== COOKIE_PATH && !pathname.startsWith(`${COOKIE_PATH}/`)) return null;
  if (request.headers.has('authorization')) return null;
  const token = cookieNamed(request, COOKIE);
  const businessId = token ? businessOfLandlordLink(token) : null;
  if (!token || !businessId) return null;
  const at = auth.now?.() ?? new Date();
  const found = await withBusiness(
    auth.db,
    { businessId },
    async (scope) =>
      (await landlordLinkPrincipal(scope, token, at)) ?? (await portalLinkPrincipal(scope, token, at)),
  );
  if (!found) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD' && !isJson(request)) return 'refused';
  return found.principal;
}

/** The body, read as JSON of a small size; null for anything else. */
export async function jsonBody(request: Request): Promise<unknown> {
  if (!isJson(request) || Number(request.headers.get('content-length') ?? 0) > MAX_BYTES) return null;
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BYTES) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export function mountLandlordSession<E extends Env>(
  app: Hono<E>,
  db: Database,
  deps: LandlordSessionDeps,
): void {
  const now = () => deps.now?.() ?? new Date();

  app.post(LANDLORD_SESSION_API_PATH, async (c) => {
    const parsed = LandlordSessionRequest.safeParse(await jsonBody(c.req.raw));
    if (!parsed.success) return answer(400, { error: 'invalid' });
    const { token } = parsed.data;
    const businessId = businessOfLandlordLink(token);
    const at = now();
    const found = businessId
      ? await withBusiness(db, { businessId }, async (scope) => {
          const landlord = await landlordLinkPrincipal(scope, token, at);
          if (landlord) return { ...landlord, portal: false };
          const homeowner = await portalLinkPrincipal(scope, token, at);
          return homeowner ? { ...homeowner, portal: true } : null;
        })
      : null;
    if (!found) return answer(404, { error: 'not_found' });
    const seconds = Math.floor((found.expiresAt.getTime() - at.getTime()) / 1000);
    return answer(200, LandlordSessionView.parse({ ok: true, ...(found.portal ? { portal: true } : {}) }), {
      'set-cookie': setCookie(c.req.raw, token, seconds),
    });
  });

  app.delete(LANDLORD_SESSION_API_PATH, (c) =>
    answer(200, LandlordSessionView.parse({ ok: true }), { 'set-cookie': setCookie(c.req.raw, '', 0) }),
  );

  const { businessId, providers } = deps;
  if (!businessId) return;

  const send = async (phone: string): Promise<void> => {
    // A new link ends the one before, so none is made that could not be sent.
    if (!providers) return;
    const context = { businessId };
    const link = await withBusiness(db, context, async (scope) => {
      const landlord = await landlordWithPhone(scope, phone);
      const homeowner = landlord ? null : await portalAccountWithPhone(scope, phone);
      if (!landlord && !homeowner) return null;
      if (!(await landlordFormUrl(scope, '', deps.publicSiteOrigin))) throw new NoLandlordFormAddressError();
      const made = landlord
        ? await issueLandlordLinkUnlessRecent(scope, {
            landlordId: landlord.landlordId,
            by: systemActor('landlord_link'),
            now: now(),
            minAgeMs: LANDLORD_LINK_REPEAT_AFTER_MS,
          })
        : await issuePortalLinkUnlessRecent(scope, {
            accountId: homeowner!.accountId,
            by: systemActor('landlord_link'),
            now: now(),
            minAgeMs: LANDLORD_LINK_REPEAT_AFTER_MS,
          });
      if (!made) return null;
      return {
        url: (await landlordFormUrl(scope, made.token, deps.publicSiteOrigin))!,
        partyId: made.partyId,
        ...(homeowner ? { homeowner: true, toPhone: phone } : {}),
        replaced:
          'replaced' in made
            ? { accountId: homeowner!.accountId, held: (made as { replaced: PortalLinkHeld }).replaced }
            : null,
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
      if (replaced && sent && (sent.outcome === 'refused' || sent.outcome === 'failed'))
        await withBusiness(db, context, (scope) =>
          restorePortalLink(scope, {
            accountId: replaced.accountId,
            replaced: replaced.held,
            by: systemActor('landlord_link'),
          }),
        );
    }
  };

  app.post(LANDLORD_SEND_LINK_API_PATH, async (c) => {
    const parsed = LandlordSendLinkRequest.safeParse(await jsonBody(c.req.raw));
    if (!parsed.success) return answer(400, { error: 'invalid' });
    const phone = parsePhone(parsed.data.mobile);
    if (!phone) return answer(422, { error: 'phone_unread' });
    // Not waited for: a landlord's number must answer no more slowly than a stranger's.
    const work = send(phone).catch((error: unknown) => {
      (deps.onError ?? ((e) => console.error('landlord link not sent', e)))(error, 'landlord-link');
    });
    deps.background?.(work);
    return answer(200, LandlordSendLinkAccepted.parse({ ok: true }));
  });
}

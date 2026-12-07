/**
 * The landlord offer on the public website: how many founding homes are left, and the form that makes
 * a landlord from a name and a mobile. No session: it is a public page's POST, held to a strict shape,
 * a size, a hidden field and a minimum time open.
 *
 * Whatever the number, the answer is the same `ok`: a number that is a landlord already never makes a
 * second person and is not told so. Its link is texted again only if the one it has is not an hour old,
 * so the form cannot be used to flood someone's phone.
 */
import {
  FOUNDING_OFFER,
  LandlordOfferAccepted,
  LandlordOfferRequest,
  LandlordOfferView,
  LANDLORD_OFFER_API_PATH,
  systemActor,
} from '@handy-os/contracts';
import { landlordFormUrl, sendLandlordLink } from '@handy-os/comms';
import { schema, withBusiness, type Database } from '@handy-os/db';
import {
  issueLandlordLink,
  landlordForPhone,
  LANDLORD_LINK_DAYS,
  LandlordRefusedError,
  noteLandlord,
} from '@handy-os/identity';
import { foundingHomesTaken } from '@handy-os/money';
import { eq } from 'drizzle-orm';
import type { Env, Hono } from 'hono';
import type { LandlordDeps } from './landlords';

const MAX_BYTES = 8 * 1024;
/** A person cannot fill in five boxes faster than this; a script can. */
const MIN_OPEN_MS = 1500;
const LINK_REPEAT_AFTER_MS = 60 * 60_000;
const BY = systemActor('landlord_offer');

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

const isUuid = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export function mountLandlordOffer<E extends Env>(app: Hono<E>, db: Database, deps: LandlordDeps): void {
  const route = `${LANDLORD_OFFER_API_PATH}/:businessId`;
  const exists = (businessId: string) =>
    withBusiness(db, { businessId }, async (scope) => {
      const [row] = await scope.tx
        .select({ id: schema.businesses.id })
        .from(schema.businesses)
        .where(eq(schema.businesses.id, businessId));
      return Boolean(row);
    });

  app.get(route, async (c) => {
    const businessId = c.req.param('businessId');
    if (!isUuid(businessId) || !(await exists(businessId))) return answer(404, { error: 'not_found' });
    const taken = await withBusiness(db, { businessId }, (scope) =>
      foundingHomesTaken(scope, deps.now?.() ?? new Date()),
    );
    return answer(
      200,
      LandlordOfferView.parse({
        foundingTotal: FOUNDING_OFFER.homes,
        foundingTaken: Math.min(taken, FOUNDING_OFFER.homes),
        foundingLeft: Math.max(0, FOUNDING_OFFER.homes - taken),
      }),
    );
  });

  app.post(route, async (c) => {
    const businessId = c.req.param('businessId');
    if (!isUuid(businessId) || !(await exists(businessId))) return answer(404, { error: 'not_found' });
    if (!/^application\/json\b/i.test(c.req.header('content-type') ?? ''))
      return answer(415, { error: 'unsupported_media_type' });
    if (Number(c.req.header('content-length') ?? 0) > MAX_BYTES) return answer(413, { error: 'too_large' });
    const text = await c.req.text();
    if (Buffer.byteLength(text) > MAX_BYTES) return answer(413, { error: 'too_large' });
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return answer(400, { error: 'invalid' });
    }
    const parsed = LandlordOfferRequest.safeParse(value);
    if (!parsed.success) return answer(400, { error: 'invalid' });
    const request = parsed.data;
    const accepted = LandlordOfferAccepted.parse({ ok: true, callFirst: request.callFirst });
    // A bot is told it worked and nothing is kept.
    if (request.honeypot?.trim() || (request.elapsedMs ?? 0) < MIN_OPEN_MS) return answer(200, accepted);

    const now = deps.now?.() ?? new Date();
    try {
      const made = await withBusiness(db, { businessId }, async (scope) => {
        const landlord = await landlordForPhone(scope, {
          by: BY,
          createdFrom: 'web_form',
          at: now,
          ...(deps.stagingAllowlist ? { allowedPhones: deps.stagingAllowlist.phones } : {}),
          name: request.name,
          phone: request.mobile,
          kind: request.kind,
        });
        await noteLandlord(scope, {
          landlordId: landlord.landlordId,
          text: `${landlord.created ? 'Joined' : 'Asked again'} from the offer page (${request.submissionId}): ${request.homes} ${request.homes === 1 ? 'home' : 'homes'}, ${request.kind}${request.callFirst ? ', wants a call before any text' : ''}.`,
          spoke: false,
          by: BY,
          at: now,
        });
        if (request.callFirst) return { ...landlord, link: null };
        const issuedAt = landlord.linkExpiresAt
          ? landlord.linkExpiresAt.getTime() - LANDLORD_LINK_DAYS * 86_400_000
          : null;
        if (issuedAt !== null && now.getTime() - issuedAt < LINK_REPEAT_AFTER_MS)
          return { ...landlord, link: null };
        const link = await issueLandlordLink(scope, { landlordId: landlord.landlordId, by: BY, now });
        const url = await landlordFormUrl(scope, link.token, deps.publicSiteOrigin);
        return { ...landlord, link: url ? { url, partyId: link.partyId } : null };
      });
      if (made.link && deps.providers)
        await sendLandlordLink(db, { businessId }, made.link, {
          providers: deps.providers,
          ...(deps.now ? { now: deps.now } : {}),
        });
      return answer(200, accepted);
    } catch (error) {
      if (error instanceof LandlordRefusedError) return answer(422, { error: error.refusal });
      throw error;
    }
  });
}

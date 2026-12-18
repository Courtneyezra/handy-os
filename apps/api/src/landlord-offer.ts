/**
 * The landlord offer on the public website: how many founding homes are left, and the form that makes
 * a landlord from a name and a mobile. No session: it is a public page's POST, held to a strict shape,
 * a size, a hidden field and a minimum time open.
 *
 * Whatever the number, the answer is the same `ok`: a number that is a landlord already never makes a
 * second person and is not told so. The form sends nothing: its answer has the page ask the landlord
 * to confirm the number on WhatsApp. A link is texted only if they ask for that instead (or the
 * business has no WhatsApp number), and again only if the one it has is not an hour old, so the form
 * cannot be used to flood someone's phone. A number a handyman or staff member holds is refused.
 */
import {
  FOUNDING_OFFER,
  LandlordConfirmationRequest,
  LandlordConfirmationView,
  landlordJoinMessage,
  LandlordOfferAccepted,
  LandlordOfferRequest,
  LandlordOfferView,
  LANDLORD_OFFER_API_PATH,
  landlordTag,
} from '@handy-os/contracts';
import { landlordFormUrl, sendLandlordLink, senderIdentityFor } from '@handy-os/comms';
import { schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import {
  findPartyByAddress,
  issueLandlordLinkUnlessRecent,
  landlordAwaiting,
  landlordConfirmationState,
  keepLandlordTag,
  landlordForPhone,
  LandlordRefusedError,
  noteLandlord,
  parsePhone,
  refuseTeamNumber,
  startLandlordConfirmation,
} from '@handy-os/identity';
import { foundingHomesTaken } from '@handy-os/money';
import { eq } from 'drizzle-orm';
import type { Env, Hono } from 'hono';
import { jsonBody, LANDLORD_LINK_REPEAT_AFTER_MS } from './landlord-session';
import type { LandlordDeps } from './landlords';
import { LANDLORD_OFFER_ACTOR as BY } from './views/landlords';

const MAX_BYTES = 8 * 1024;
/** A person cannot fill in five boxes faster than this; a script can. */
const MIN_OPEN_MS = 1500;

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

  /** A text to the landlord of their private link, unless one went in the last hour. */
  const linkToText = async (scope: BusinessScope, landlordId: string, now: Date) => {
    const link = await issueLandlordLinkUnlessRecent(scope, {
      landlordId,
      by: BY,
      now,
      minAgeMs: LANDLORD_LINK_REPEAT_AFTER_MS,
    });
    if (!link) return null;
    const url = await landlordFormUrl(scope, link.token, deps.publicSiteOrigin);
    return url ? { url, partyId: link.partyId } : null;
  };
  const text = async (businessId: string, link: { url: string; partyId: string } | null) => {
    if (link && deps.providers)
      await sendLandlordLink(db, { businessId }, link, {
        providers: deps.providers,
        ...(deps.now ? { now: deps.now } : {}),
      });
  };
  /** The browser's token, where the request names this business and carries one. */
  const ofBrowser = async (businessId: string, request: Request) => {
    const parsed = LandlordConfirmationRequest.safeParse(await jsonBody(request));
    return parsed.success && isUuid(businessId) && (await exists(businessId)) ? parsed.data.token : null;
  };

  app.post(`${route}/confirmation`, async (c) => {
    const businessId = c.req.param('businessId');
    const token = await ofBrowser(businessId, c.req.raw);
    if (!token) return answer(400, { error: 'invalid' });
    const state = await withBusiness(db, { businessId }, (scope) =>
      landlordConfirmationState(scope, token, deps.now?.() ?? new Date()),
    );
    return answer(200, LandlordConfirmationView.parse({ state }));
  });

  app.post(`${route}/text-link`, async (c) => {
    const businessId = c.req.param('businessId');
    const token = await ofBrowser(businessId, c.req.raw);
    if (!token) return answer(400, { error: 'invalid' });
    const link = await withBusiness(db, { businessId }, async (scope) => {
      const landlordId = await landlordAwaiting(scope, token);
      return landlordId ? linkToText(scope, landlordId, deps.now?.() ?? new Date()) : null;
    });
    await text(businessId, link);
    return answer(200, { ok: true });
  });

  app.post(route, async (c) => {
    const businessId = c.req.param('businessId');
    if (!isUuid(businessId) || !(await exists(businessId))) return answer(404, { error: 'not_found' });
    if (!/^application\/json\b/i.test(c.req.header('content-type') ?? ''))
      return answer(415, { error: 'unsupported_media_type' });
    if (Number(c.req.header('content-length') ?? 0) > MAX_BYTES) return answer(413, { error: 'too_large' });
    const posted = await c.req.text();
    if (Buffer.byteLength(posted) > MAX_BYTES) return answer(413, { error: 'too_large' });
    let value: unknown;
    try {
      value = JSON.parse(posted);
    } catch {
      return answer(400, { error: 'invalid' });
    }
    const parsed = LandlordOfferRequest.safeParse(value);
    if (!parsed.success) return answer(400, { error: 'invalid' });
    const request = parsed.data;
    const accepted = { ok: true as const, callFirst: request.callFirst };
    // A bot is told it worked and nothing is kept.
    if (request.honeypot?.trim() || (request.elapsedMs ?? 0) < MIN_OPEN_MS)
      return answer(200, LandlordOfferAccepted.parse(accepted));

    const now = deps.now?.() ?? new Date();
    try {
      const made = await withBusiness(db, { businessId }, async (scope) => {
        await refuseTeamNumber(scope, request.mobile);
        const landlord = await landlordForPhone(scope, {
          by: BY,
          createdFrom: 'web_form',
          at: now,
          ...(deps.stagingAllowlist ? { allowedPhones: deps.stagingAllowlist.phones } : {}),
          name: request.name,
          phone: request.mobile,
          kind: request.kind,
        });
        const tag = landlordTag(request.from);
        if (tag) await keepLandlordTag(scope, { landlordId: landlord.landlordId, tag, by: BY, at: now });
        await noteLandlord(scope, {
          landlordId: landlord.landlordId,
          text: `${landlord.created ? 'Joined' : 'Asked again'} from the offer page (${request.submissionId}): ${request.homes} ${request.homes === 1 ? 'home' : 'homes'}, ${request.kind}${request.callFirst ? ', wants a call before any text' : ''}${tag ? `, from ${tag}` : ''}.`,
          spoke: false,
          by: BY,
          at: now,
        });
        if (request.callFirst) return {};
        const whatsapp = await senderIdentityFor(scope, 'whatsapp');
        if (!whatsapp) return { link: await linkToText(scope, landlord.landlordId, now) };
        const phone = request.marketingConsent ? parsePhone(request.mobile) : null;
        const typed = phone ? await findPartyByAddress(scope, { kind: 'phone_e164', value: phone }) : null;
        const { token, code } = await startLandlordConfirmation(scope, {
          landlordId: landlord.landlordId,
          by: BY,
          now,
          // Held until that number sends the code: a tick on a typed number is not yet theirs.
          ...(typed ? { marketingConsentIdentifierId: typed.identifierId } : {}),
        });
        const message = landlordJoinMessage(code);
        const url = `https://wa.me/${whatsapp.address.replace(/\D/g, '')}?text=${encodeURIComponent(message)}`;
        return { confirm: { token, message, url } };
      });
      await text(businessId, made.link ?? null);
      return answer(
        200,
        LandlordOfferAccepted.parse({ ...accepted, ...(made.confirm ? { confirm: made.confirm } : {}) }),
      );
    } catch (error) {
      if (error instanceof LandlordRefusedError) return answer(422, { error: error.refusal });
      throw error;
    }
  });
}

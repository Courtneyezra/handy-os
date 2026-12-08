/**
 * The website's read of the live offer: no sign-in, no personal data, answers for one business and
 * is cached for about a minute. The page asks when it opens, so a change on the Offers setting reaches
 * a page already built within that minute, with no new build.
 */
import {
  isUuid,
  PUBLIC_OFFER_CACHE_SECONDS,
  PUBLIC_OFFER_PATH,
  publicOfferOf,
  PublicOfferView,
} from '@handy-os/contracts';
import { readLiveOffer } from '@handy-os/desk';
import { schema, withBusiness, type Database } from '@handy-os/db';
import { eq } from 'drizzle-orm';
import type { Env, Hono } from 'hono';

const headers = {
  'content-type': 'application/json',
  'cache-control': `public, max-age=${PUBLIC_OFFER_CACHE_SECONDS}`,
  // Anyone may read it: it holds the offer's words and dates, nothing about a person.
  'access-control-allow-origin': '*',
};

export function mountPublicOffer<E extends Env>(app: Hono<E>, db: Database, now: () => Date): void {
  app.get(`${PUBLIC_OFFER_PATH}/:businessId`, async (c) => {
    const businessId = c.req.param('businessId');
    if (!isUuid(businessId))
      return new Response('{"error":"not_found"}', {
        status: 404,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      });
    const view = await withBusiness(db, { businessId }, async (scope) => {
      const [business] = await scope.tx
        .select({ id: schema.businesses.id })
        .from(schema.businesses)
        .where(eq(schema.businesses.id, businessId));
      return business ? publicOfferOf(await readLiveOffer(scope, now())) : null;
    });
    if (!view)
      return new Response('{"error":"not_found"}', {
        status: 404,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      });
    return new Response(JSON.stringify(PublicOfferView.parse(view)), { status: 200, headers });
  });
}

/**
 * The web service's read of the website page tests that are running or locked: no sign-in, no personal
 * data, answers for one business and is cached for about a minute. The service reads it to choose
 * which built version of a page a visitor is sent, so a change on the founder's screen reaches the live
 * site within that minute with no new build.
 */
import {
  isUuid,
  PUBLIC_WEBSITE_TESTS_CACHE_SECONDS,
  PUBLIC_WEBSITE_TESTS_PATH,
  publicWebsiteTestsOf,
  PublicWebsiteTestsView,
} from '@handy-os/contracts';
import { schema, withBusiness, type Database } from '@handy-os/db';
import { loadWebsiteTestsConfig } from '@handy-os/quoting';
import { eq } from 'drizzle-orm';
import type { Env, Hono } from 'hono';

const missing = () =>
  new Response('{"error":"not_found"}', {
    status: 404,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

export function mountPublicWebsiteTests<E extends Env>(app: Hono<E>, db: Database): void {
  app.get(`${PUBLIC_WEBSITE_TESTS_PATH}/:businessId`, async (c) => {
    const businessId = c.req.param('businessId');
    if (!isUuid(businessId)) return missing();
    const view = await withBusiness(db, { businessId }, async (scope) => {
      const [business] = await scope.tx
        .select({ id: schema.businesses.id })
        .from(schema.businesses)
        .where(eq(schema.businesses.id, businessId));
      return business ? publicWebsiteTestsOf(await loadWebsiteTestsConfig(scope)) : null;
    });
    if (!view) return missing();
    return new Response(JSON.stringify(PublicWebsiteTestsView.parse(view)), {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'cache-control': `public, max-age=${PUBLIC_WEBSITE_TESTS_CACHE_SECONDS}`,
      },
    });
  });
}

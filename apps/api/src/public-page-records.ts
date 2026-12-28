/**
 * The web service's read of the page records it draws (HAO-1300): the published pages and the revisions
 * a page test may show, for one business, with no sign-in and no personal data, cached for about a
 * minute. A second read answers a founder's preview link: signed, expiring, and for one draft only.
 */
import {
  isUuid,
  PUBLIC_PAGE_RECORDS_CACHE_SECONDS,
  PUBLIC_PAGE_RECORDS_PATH,
  PublicPagePreviewView,
  PublicPageRecordsView,
} from '@handy-os/contracts';
import { schema, withBusiness, type Database } from '@handy-os/db';
import { readPagePreviewDraft, readPublicPageRecords, verifyPagePreview } from '@handy-os/orchestration';
import { eq } from 'drizzle-orm';
import type { Env, Hono } from 'hono';

const missing = () =>
  new Response('{"error":"not_found"}', {
    status: 404,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

export function mountPublicPageRecords<E extends Env>(
  app: Hono<E>,
  db: Database,
  preview: { secret: string } | null,
  now: (() => Date) | undefined,
): void {
  app.get(`${PUBLIC_PAGE_RECORDS_PATH}/:businessId`, async (c) => {
    const businessId = c.req.param('businessId');
    if (!isUuid(businessId)) return missing();
    const view = await withBusiness(db, { businessId }, async (scope) => {
      const [business] = await scope.tx
        .select({ id: schema.businesses.id })
        .from(schema.businesses)
        .where(eq(schema.businesses.id, businessId));
      return business ? readPublicPageRecords(scope) : null;
    });
    if (!view) return missing();
    return new Response(JSON.stringify(PublicPageRecordsView.parse(view)), {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'cache-control': `public, max-age=${PUBLIC_PAGE_RECORDS_CACHE_SECONDS}`,
      },
    });
  });

  app.get(`${PUBLIC_PAGE_RECORDS_PATH}/:businessId/preview/:token`, async (c) => {
    const businessId = c.req.param('businessId');
    if (!isUuid(businessId) || !preview) return missing();
    const draftId = verifyPagePreview(
      preview.secret,
      businessId,
      c.req.param('token'),
      now?.() ?? new Date(),
    );
    if (!draftId) return missing();
    const shown = await withBusiness(db, { businessId }, (scope) => readPagePreviewDraft(scope, draftId));
    if (!shown) return missing();
    return new Response(JSON.stringify(PublicPagePreviewView.parse(shown)), {
      status: 200,
      // A link that can expire is never kept by a browser or a shared cache past its use.
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  });
}

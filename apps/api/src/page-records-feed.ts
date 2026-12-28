/**
 * The web service's private read of the page records it draws (HAO-1300): the published pages and the
 * revisions a page test may show, for one business, and a founder's preview link's draft. Under
 * `/internal`, which the web service's proxy never forwards, so held copy and drafts reach no visitor;
 * never cached, because Unpublish must show at once.
 */
import {
  isUuid,
  pageRecordPath,
  PAGE_RECORDS_FEED_PATH,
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

export function mountPageRecordsFeed<E extends Env>(
  app: Hono<E>,
  db: Database,
  preview: { secret: string } | null,
  now: (() => Date) | undefined,
): void {
  app.get(`${PAGE_RECORDS_FEED_PATH}/:businessId`, async (c) => {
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
        'cache-control': 'no-store',
      },
    });
  });

  app.get(`${PAGE_RECORDS_FEED_PATH}/:businessId/preview/:token`, async (c) => {
    const businessId = c.req.param('businessId');
    if (!isUuid(businessId) || !preview) return missing();
    const verified = verifyPagePreview(
      preview.secret,
      businessId,
      c.req.param('token'),
      now?.() ?? new Date(),
    );
    if (!verified) return missing();
    const stored = await withBusiness(db, { businessId }, (scope) =>
      readPagePreviewDraft(scope, verified.draftId),
    );
    // An edit rides in the signed link; the draft it was made on must still be one that can be previewed.
    const shown =
      stored && verified.edit ? { fields: verified.edit, path: pageRecordPath(verified.edit) } : stored;
    if (!shown) return missing();
    return new Response(JSON.stringify(PublicPagePreviewView.parse(shown)), {
      status: 200,
      // A link that can expire is never kept by a browser or a shared cache past its use.
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  });
}

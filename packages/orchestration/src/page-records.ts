/**
 * Page records (HAO-1300, part growth-page-records): what approving a page draft publishes, what
 * Unpublish takes down, what the website's public read returns, and the founder's signed, expiring
 * preview link. The record's words are the approved draft's; the web service draws them with the
 * website's renderer.
 *
 * One page is live per address, and one revision (version B) waits beside it. A revision of a trade in
 * a city is held: only a running page test shows it, so it starts from the who-books screen. A suburb
 * has no page test, so its revision takes the live page's place.
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  PAGE_PREVIEW_TTL_HOURS,
  PageDraftFields,
  pageRecordPath,
  pageRecordTestable,
  type Actor,
  type PageRecordRefusal,
  type PageRecordsView,
  type PublicPageRecordsView,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { loadServiceTestStartedAt, loadWebsiteTestsConfig, lockWebsiteTests } from '@handy-os/quoting';
import { and, asc, eq, inArray, or } from 'drizzle-orm';

const { pageRecords, growthDrafts } = schema;

export class PageRecordRefusedError extends Error {
  constructor(readonly refusal: PageRecordRefusal) {
    super(`page record refused (${refusal})`);
    this.name = 'PageRecordRefusedError';
  }
}

type RecordRow = typeof pageRecords.$inferSelect;

async function takeDown(
  scope: BusinessScope,
  row: RecordRow,
  by: Actor,
  now: Date,
  reason: 'unpublished' | 'replaced',
): Promise<void> {
  await appendEvent(scope, {
    type: 'page_record.unpublished',
    actor: by,
    subjectId: row.id,
    payload: { reason },
    idempotencyKey: `page_record.unpublished:${row.id}`,
    occurredAt: now,
  });
  await scope.tx
    .update(pageRecords)
    .set({ state: 'unpublished', unpublishedBy: by, unpublishedAt: now })
    .where(and(eq(pageRecords.businessId, scope.businessId), eq(pageRecords.id, row.id)));
}

async function liveAt(scope: BusinessScope, path: string): Promise<RecordRow[]> {
  return scope.tx
    .select()
    .from(pageRecords)
    .where(
      and(
        eq(pageRecords.businessId, scope.businessId),
        eq(pageRecords.path, path),
        inArray(pageRecords.state, ['published', 'held']),
      ),
    )
    .for('update');
}

/**
 * Publish an approved page draft, in the transaction of its approval, and return the record's state.
 * A page already live at the address makes a trade-in-a-city revision version B (held); any other
 * newer approval takes the live page's place.
 */
export async function publishApprovedPage(
  scope: BusinessScope,
  draftId: string,
  fields: PageDraftFields,
  by: Actor,
  now: Date,
): Promise<'published' | 'held'> {
  const path = pageRecordPath(fields);
  const live = await liveAt(scope, path);
  const published = live.find((row) => row.state === 'published');
  const held = live.find((row) => row.state === 'held');
  const state = published && pageRecordTestable(fields) ? 'held' : 'published';
  // Version B is what the who-books screen started, so a running or locked service test keeps the revision
  // it has: a new one waits until the founder stops the test. The lock makes "off" still true at commit, so
  // a revision is held only if it was committed before any later start, which then adopts it.
  if (state === 'held') {
    await lockWebsiteTests(scope);
    if ((await loadWebsiteTestsConfig(scope)).tests.service.state !== 'off')
      throw new PageRecordRefusedError('page_test_running');
  }
  // The row this one takes the place of: the held revision, or the live page when no test covers the address.
  const replaced = state === 'held' ? held : published;
  if (replaced) await takeDown(scope, replaced, by, now, 'replaced');
  // A live page that is not replaced is a held revision outliving its page: it goes with the new page.
  if (state === 'published' && held) await takeDown(scope, held, by, now, 'replaced');
  const id = randomUUID();
  await appendEvent(scope, {
    type: 'page_record.published',
    actor: by,
    subjectId: id,
    payload: { growthDraftId: draftId, state, ...(replaced ? { replacedId: replaced.id } : {}) },
    idempotencyKey: `page_record.published:${draftId}`,
    occurredAt: now,
  });
  await scope.tx.insert(pageRecords).values({
    id,
    businessId: scope.businessId,
    growthDraftId: draftId,
    path,
    fields,
    state,
    publishedBy: by,
    createdAt: now,
  });
  return state;
}

/** Take a page or a held revision down at once. The page's held revision goes with it. */
export async function unpublishPageRecord(
  scope: BusinessScope,
  id: string,
  by: Actor,
  now: Date,
): Promise<void> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
    throw new PageRecordRefusedError('not_found');
  const [row] = await scope.tx
    .select()
    .from(pageRecords)
    .where(and(eq(pageRecords.businessId, scope.businessId), eq(pageRecords.id, id)))
    .for('update');
  if (!row) throw new PageRecordRefusedError('not_found');
  if (row.state === 'unpublished') throw new PageRecordRefusedError('not_live');
  const rows = row.state === 'published' ? await liveAt(scope, row.path) : [row];
  for (const live of rows) await takeDown(scope, live, by, now, 'unpublished');
}

const asFields = (value: unknown) => PageDraftFields.parse(value);

/** What the website draws: the page at each address and, beside it, a revision a page test may show. */
export async function readPublicPageRecords(scope: BusinessScope): Promise<PublicPageRecordsView> {
  const rows = await scope.tx
    .select()
    .from(pageRecords)
    .where(
      and(eq(pageRecords.businessId, scope.businessId), inArray(pageRecords.state, ['published', 'held'])),
    )
    .orderBy(asc(pageRecords.path));
  const of = (state: 'published' | 'held') =>
    rows
      .filter((row) => row.state === state)
      .map((row) => ({
        id: row.id,
        path: row.path,
        fields: asFields(row.fields),
        approvedAt: row.createdAt.toISOString(),
      }));
  const started = await loadServiceTestStartedAt(scope);
  return {
    published: of('published').map(({ approvedAt: _approvedAt, ...record }) => record),
    revisions: of('held'),
    serviceTestStartedAt: started ? started.toISOString() : null,
  };
}

/** The founder's list of live pages and revisions, each with a way to take it down. */
export async function readPageRecords(scope: BusinessScope): Promise<PageRecordsView> {
  const rows = await scope.tx
    .select()
    .from(pageRecords)
    .where(
      and(eq(pageRecords.businessId, scope.businessId), inArray(pageRecords.state, ['published', 'held'])),
    )
    .orderBy(asc(pageRecords.path), asc(pageRecords.createdAt));
  return {
    live: rows.map((row) => ({
      id: row.id,
      path: row.path,
      title: asFields(row.fields).title,
      state: row.state,
      publishedAt: row.createdAt.toISOString(),
    })),
  };
}

// ---------------------------------------------------------------- the preview link

const MAX_PREVIEW_WORDS_BYTES = 64 * 1024;

const previewSignature = (
  secret: string,
  businessId: string,
  draftId: string,
  expiresMs: number,
  payload: string,
) =>
  createHmac('sha256', secret)
    .update(
      `page-preview:${businessId}:${draftId}:${expiresMs}:${createHash('sha256').update(payload).digest('hex')}`,
    )
    .digest('base64url');

/**
 * A link that shows one page draft until it expires. With `edit`, the link carries the founder's unsaved
 * words (deflated, under the signature), so the preview shows what Save and approve would publish.
 */
export function signPagePreview(
  secret: string,
  businessId: string,
  draftId: string,
  now: Date,
  edit?: PageDraftFields,
): { token: string; expiresAt: Date } {
  const expiresAt = new Date(now.getTime() + PAGE_PREVIEW_TTL_HOURS * 3_600_000);
  const expiresMs = expiresAt.getTime();
  const payload = edit ? deflateRawSync(Buffer.from(JSON.stringify(edit))).toString('base64url') : '';
  const head = `${draftId}.${expiresMs}.${previewSignature(secret, businessId, draftId, expiresMs, payload)}`;
  return { token: payload ? `${head}.${payload}` : head, expiresAt };
}

/** The draft a token names (and the edit it carries), or null when it is malformed, altered, for another business or past its time. */
export function verifyPagePreview(
  secret: string,
  businessId: string,
  token: string,
  now: Date,
): { draftId: string; edit: PageDraftFields | null } | null {
  const parts = token.split('.');
  if (parts.length !== 3 && parts.length !== 4) return null;
  const [draftId, expires, signature, payload = ''] = parts as [string, string, string, string?];
  const expiresMs = Number(expires);
  if (!/^\d{10,16}$/.test(expires) || !Number.isSafeInteger(expiresMs)) return null;
  const expected = Buffer.from(previewSignature(secret, businessId, draftId, expiresMs, payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  if (expiresMs <= now.getTime()) return null;
  if (!payload) return { draftId, edit: null };
  try {
    const json = inflateRawSync(Buffer.from(payload, 'base64url'), {
      maxOutputLength: MAX_PREVIEW_WORDS_BYTES,
    });
    return { draftId, edit: PageDraftFields.parse(JSON.parse(json.toString('utf8'))) };
  } catch {
    return null;
  }
}

/** The page draft a preview shows: a page draft of this business that has not been rejected or lapsed. */
export async function readPagePreviewDraft(
  scope: BusinessScope,
  draftId: string,
): Promise<{ fields: PageDraftFields; path: string } | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(draftId)) return null;
  const [row] = await scope.tx
    .select({ fields: growthDrafts.fields })
    .from(growthDrafts)
    .where(
      and(
        eq(growthDrafts.businessId, scope.businessId),
        eq(growthDrafts.id, draftId),
        eq(growthDrafts.kind, 'page'),
        or(
          eq(growthDrafts.state, 'waiting'),
          eq(growthDrafts.state, 'approved'),
          eq(growthDrafts.state, 'changed'),
        ),
      ),
    );
  if (!row) return null;
  const fields = asFields(row.fields);
  return { fields, path: pageRecordPath(fields) };
}

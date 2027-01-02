/**
 * Intent: HAO-1300's page-records part. Approving a page draft publishes its record with its event;
 * approving again for the same address takes the old page's place, except that a trade in a city is held
 * as version B while a page is live; a page too thin is refused when approved; Unpublish takes a page and
 * its held revision down; the preview link is signed, expires and is for one business; and one business
 * never sees or unpublishes another's pages.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentActor, partyActor, type GrowthDraftInput, type GrowthReason } from '@handy-os/contracts';
import { withBusiness, writeSetting } from '@handy-os/db';
import { sql } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  approveGrowthDraft,
  changeGrowthDraft,
  clearGrowthPreview,
  GrowthDraftRefusedError,
  lapseGrowthDrafts,
  pageDraftForPreview,
  rejectGrowthDraft,
  saveGrowthDraft,
} from './growth-drafts';
import { longPageDraft } from '@handy-os/contracts/testing';
import {
  PageRecordRefusedError,
  readPageRecords,
  pagePreviewEditHash,
  readPagePreviewDraft,
  savePagePreviewEdit,
  readPublicPageRecords,
  signPagePreview,
  unpublishPageRecord,
  verifyPagePreview,
} from './page-records';
import { postHogFromEnv, publishedPagePaths, runPostHogRead } from './posthog';
import { fakePostHog } from './testing';

const NOW = new Date('2026-12-08T07:00:00Z');
const HOUR = 3_600_000;
const OFF_TEST = { state: 'off', share: 50, lockedTo: 'standard' } as const;
let t: TestDatabase;
let seeded: SeededBusinesses;
let n = 0;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

const reason = (jobIds: string[]): GrowthReason => ({
  figures: [{ source: 'paid_jobs_by_page', label: 'Paid jobs from the page', value: jobIds.length, jobIds }],
});

const approvePage = async (
  business: SeededBusinesses['first'],
  draft: GrowthDraftInput,
  verdict: 'approve' | 'change' = 'approve',
  original: GrowthDraftInput = draft,
) => {
  const { id } = await withBusiness(t.db, business, (scope) =>
    saveGrowthDraft(scope, {
      draft: original,
      reason: reason([business.jobId]),
      by: agentActor('handy'),
      now: NOW,
      idempotencyKey: `page-${(n += 1)}`,
    }),
  );
  const founder = partyActor(business.parties.owner);
  await withBusiness(t.db, business, (scope) =>
    verdict === 'approve'
      ? approveGrowthDraft(scope, id, founder, NOW)
      : changeGrowthDraft(scope, id, draft, founder, NOW),
  );
  return id;
};

const records = (business: SeededBusinesses['first']) =>
  withBusiness(t.db, business, (scope) => readPublicPageRecords(scope));
const live = (business: SeededBusinesses['first']) =>
  withBusiness(t.db, business, (scope) => readPageRecords(scope));
const unpublish = (business: SeededBusinesses['first'], id: string) =>
  withBusiness(t.db, business, (scope) =>
    unpublishPageRecord(scope, id, partyActor(business.parties.owner), NOW),
  );

const clearLive = async (business: SeededBusinesses['first']) => {
  for (const { id } of (await live(business)).live) await unpublish(business, id).catch(() => undefined);
};

// HAO-2161: a visit to a page the founder approved reaches the growth read under that page's own key.
describe('the growth read of a published page', () => {
  it('keeps a visit to a published page record under its path, and drops the same path once it is unpublished', async () => {
    const business = seeded.second;
    await clearLive(business);
    await approvePage(business, longPageDraft('Beeston'));
    expect([...(await withBusiness(t.db, business, (scope) => publishedPagePaths(scope)))]).toEqual([
      '/nottingham/plumbing/beeston',
    ]);
    const answer = {
      columns: [
        'page_path',
        'utm_source',
        'utm_medium',
        'utm_campaign',
        'page_test_version',
        'visitors',
        'visits',
      ],
      results: [['/nottingham/plumbing/beeston', null, null, null, null, 12, 15]],
    };
    const env = { POSTHOG_PERSONAL_API_KEY: 'phx_test_key_not_real', POSTHOG_PROJECT_ID: '424242' };
    const client = postHogFromEnv(env, fakePostHog({ answer }).fetchImpl)!;
    await runPostHogRead(t.db, business, { client, now: NOW, runOn: '2026-12-14' });
    expect(
      await t.admin(`select figures from posthog_reads where business_id = $1 and run_on = '2026-12-14'`, [
        business.businessId,
      ]),
    ).toEqual([
      {
        figures: [
          {
            page: 'nottingham/plumbing/beeston',
            source: null,
            medium: null,
            campaign: null,
            version: null,
            visitors: 12,
            visits: 15,
          },
        ],
      },
    ]);
    const [record] = (await live(business)).live;
    await unpublish(business, record!.id);
    const after = postHogFromEnv(env, fakePostHog({ answer }).fetchImpl)!;
    await runPostHogRead(t.db, business, { client: after, now: NOW, runOn: '2026-12-21' });
    expect(
      await t.admin(`select figures from posthog_reads where business_id = $1 and run_on = '2026-12-21'`, [
        business.businessId,
      ]),
    ).toEqual([{ figures: [expect.objectContaining({ page: null, visits: 15 })] }]);
  });
});

describe('approving a page draft', () => {
  it('publishes its record at the page’s address with its own event, an edit included', async () => {
    const business = seeded.first;
    const draftId = await approvePage(business, longPageDraft('Beeston'));
    expect((await records(business)).published.map((r) => r.path)).toEqual(['/nottingham/plumbing/beeston']);
    const [record] = (await live(business)).live;
    expect(record).toMatchObject({
      path: '/nottingham/plumbing/beeston',
      state: 'published',
      title: 'Plumbing repairs in Beeston',
    });
    const events = await t.admin<{ payload: { growthDraftId: string; state: string } }>(
      "select payload from events where business_id = $1 and type = 'page_record.published' and subject_id = $2",
      [business.businessId, record!.id],
    );
    expect(events.map((e) => e.payload)).toEqual([{ growthDraftId: draftId, state: 'published' }]);
    // A founder's edit is what is published, not what the agent wrote.
    await approvePage(
      business,
      longPageDraft('Arnold', { title: 'Plumber in {place}' }),
      'change',
      longPageDraft('Arnold', { title: 'The agent’s own title for {place}' }),
    );
    expect((await records(business)).published.find((r) => r.path.endsWith('/arnold'))!.fields.title).toBe(
      'Plumber in {place}',
    );
  });

  it('refuses a page that has grown thin since it was drafted, and publishes nothing', async () => {
    const business = seeded.first;
    await clearLive(business);
    const { id } = await withBusiness(t.db, business, (scope) =>
      saveGrowthDraft(scope, {
        draft: longPageDraft('Carlton'),
        reason: reason([business.jobId]),
        by: agentActor('handy'),
        now: NOW,
        idempotencyKey: 'thin-after',
      }),
    );
    // The stored words are cut down behind the check, as a hand edit of the record would.
    await t.admin('set session_replication_role = replica');
    await t.admin(
      'update growth_drafts set fields = jsonb_set(fields, \'{sections}\', \'[{"heading":"Short","body":"Brief."}]\') where business_id = $1 and id = $2',
      [business.businessId, id],
    );
    await t.admin('set session_replication_role = origin');
    await expect(
      withBusiness(t.db, business, (scope) =>
        approveGrowthDraft(scope, id, partyActor(business.parties.owner), NOW),
      ),
    ).rejects.toMatchObject({
      refusal: 'content',
      problems: [expect.objectContaining({ check: 'thin_content' })],
    });
    expect((await records(business)).published).toEqual([]);
  });

  it('holds a revision of a trade in a city as version B beside the live page, and a newer one replaces the older', async () => {
    const business = seeded.first;
    await clearLive(business);
    await approvePage(business, longPageDraft(null));
    await approvePage(business, longPageDraft(null, { title: 'Plumbers in {city}, fixed properly' }));
    let view = await records(business);
    expect(view.published.map((r) => r.fields.title)).toEqual(['Plumbing repairs in Nottingham']);
    expect(view.revisions.map((r) => r.fields.title)).toEqual(['Plumbers in {city}, fixed properly']);
    await approvePage(business, longPageDraft(null, { title: 'Plumbing help in {city}' }));
    view = await records(business);
    expect(view.published.map((r) => r.fields.title)).toEqual(['Plumbing repairs in Nottingham']);
    expect(view.revisions.map((r) => r.fields.title)).toEqual(['Plumbing help in {city}']);
    const held = await t.admin<{ n: number }>(
      "select count(*)::int as n from events where business_id = $1 and type = 'page_record.unpublished' and payload->>'reason' = 'replaced'",
      [business.businessId],
    );
    expect(held[0]!.n).toBeGreaterThanOrEqual(1);
  });

  it.each(['running', 'locked'] as const)(
    'refuses a revision of a trade in a city while its page test is %s, and keeps the live page and the test',
    async (state) => {
      const business = seeded.first;
      await clearLive(business);
      await approvePage(business, longPageDraft(null));
      const test = { state, share: 50, lockedTo: state === 'locked' ? 'price-first' : 'standard' } as const;
      await withBusiness(t.db, business, (scope) =>
        writeSetting(scope, {
          key: 'quoting.website_tests',
          value: { tests: { home: OFF_TEST, city: OFF_TEST, service: test } },
          by: partyActor(business.parties.owner),
        }),
      );
      const founder = partyActor(business.parties.owner);
      const { id } = await withBusiness(t.db, business, (scope) =>
        saveGrowthDraft(scope, {
          draft: longPageDraft(null, { title: 'Plumbers in {city}, fixed properly' }),
          reason: reason([business.jobId]),
          by: agentActor('handy'),
          now: NOW,
          idempotencyKey: `page-${(n += 1)}`,
        }),
      );
      const approve = () =>
        withBusiness(t.db, business, (scope) => approveGrowthDraft(scope, id, founder, NOW));
      await expect(approve()).rejects.toMatchObject({ refusal: 'page_test_running' });
      const view = await records(business);
      expect(view.revisions).toEqual([]);
      expect(view.published.map((r) => r.fields.title)).toEqual(['Plumbing repairs in Nottingham']);
      // The draft still waits, and a suburb, which has no page test, still goes live meanwhile.
      await approvePage(business, longPageDraft('Beeston'));
      expect((await records(business)).published).toHaveLength(2);
      await withBusiness(t.db, business, (scope) =>
        writeSetting(scope, {
          key: 'quoting.website_tests',
          value: { tests: { home: OFF_TEST, city: OFF_TEST, service: OFF_TEST } },
          by: founder,
        }),
      );
      await approve();
      expect((await records(business)).revisions.map((r) => r.fields.title)).toEqual([
        'Plumbers in {city}, fixed properly',
      ]);
    },
  );

  it('tells the website when the page test now in force was started, and null once it is stopped', async () => {
    const business = seeded.first;
    await clearLive(business);
    const founder = partyActor(business.parties.owner);
    const set = (service: typeof OFF_TEST | { state: string; share: number; lockedTo: string }, at: string) =>
      withBusiness(t.db, business, (scope) =>
        writeSetting(scope, {
          key: 'quoting.website_tests',
          value: { tests: { home: OFF_TEST, city: OFF_TEST, service } },
          by: founder,
          at: new Date(at),
        }),
      );
    const started = async () => (await records(business)).serviceTestStartedAt;
    expect(await started()).toBeNull();
    await set({ state: 'running', share: 50, lockedTo: 'standard' }, '2027-03-01T09:00:00Z');
    expect(await started()).toBe('2027-03-01T09:00:00.000Z');
    // The same read says how the test stands, so a page is placed by the test its revision was chosen by.
    const standing = async () => (await records(business)).serviceTest;
    expect(await standing()).toEqual({ state: 'running', share: 50, lockedTo: 'standard' });
    // A change of share, then a lock, are the same test going on.
    await set({ state: 'running', share: 30, lockedTo: 'standard' }, '2027-03-02T09:00:00Z');
    await set({ state: 'locked', share: 30, lockedTo: 'price-first' }, '2027-03-03T09:00:00Z');
    expect(await started()).toBe('2027-03-01T09:00:00.000Z');
    expect(await standing()).toEqual({ state: 'locked', share: 30, lockedTo: 'price-first' });
    // Stopped, it is null; started again from the who-books screen, it is that later start.
    await set(OFF_TEST, '2027-03-04T09:00:00Z');
    expect(await started()).toBeNull();
    expect(await standing()).toBeNull();
    await set({ state: 'running', share: 50, lockedTo: 'standard' }, '2027-03-05T09:00:00Z');
    expect(await started()).toBe('2027-03-05T09:00:00.000Z');
    await set(OFF_TEST, '2027-03-06T09:00:00Z');
  });

  it('holds the page-test lock while it reads the test as off, so a start waits for the revision to commit', async () => {
    const business = seeded.first;
    await clearLive(business);
    await approvePage(business, longPageDraft(null));
    const founder = partyActor(business.parties.owner);
    const { id } = await withBusiness(t.db, business, (scope) =>
      saveGrowthDraft(scope, {
        draft: longPageDraft(null, { title: 'Plumbers in {city}, locked while held' }),
        reason: reason([business.jobId]),
        by: agentActor('handy'),
        now: NOW,
        idempotencyKey: `page-${(n += 1)}`,
      }),
    );
    // The founder's start of a page test takes this lock by this key; in the approval's own transaction it is held.
    const key = `founder-setting:website_page_tests`;
    const held = await withBusiness(t.db, business, async (scope) => {
      await approveGrowthDraft(scope, id, founder, NOW);
      const rows = (await scope.tx.execute(
        sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and classid = hashtext(${scope.businessId})::oid and objid = hashtext(${key})::oid`,
      )) as unknown as { rows?: { n: number }[] } & { n: number }[];
      return (rows.rows ?? rows)[0]!.n;
    });
    expect(held).toBe(1);
  });

  it('reads the page list and the test start under that lock, so a start or an approval cannot fall between them', async () => {
    const key = `founder-setting:website_page_tests`;
    const held = await withBusiness(t.db, seeded.first, async (scope) => {
      await readPublicPageRecords(scope);
      const rows = (await scope.tx.execute(
        sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and classid = hashtext(${scope.businessId})::oid and objid = hashtext(${key})::oid`,
      )) as unknown as { rows?: { n: number }[] } & { n: number }[];
      return (rows.rows ?? rows)[0]!.n;
    });
    expect(held).toBe(1);
  });

  it('replaces a live suburb page at once, since a suburb has no page test', async () => {
    const business = seeded.first;
    await clearLive(business);
    await approvePage(business, longPageDraft('Beeston'));
    await approvePage(business, longPageDraft('Beeston', { title: 'Plumbers in {place}' }));
    const view = await records(business);
    expect(view.published.map((r) => r.fields.title)).toEqual(['Plumbers in {place}']);
    expect(view.revisions).toEqual([]);
  });
});

describe('Unpublish', () => {
  it('takes a page and its held revision down together, and a second press is refused', async () => {
    const business = seeded.first;
    await clearLive(business);
    await approvePage(business, longPageDraft(null));
    await approvePage(business, longPageDraft(null, { title: 'Plumbers in {city}, fixed properly' }));
    const page = (await live(business)).live.find((r) => r.state === 'published')!;
    await unpublish(business, page.id);
    expect(await records(business)).toEqual({
      published: [],
      revisions: [],
      serviceTestStartedAt: null,
      serviceTest: null,
    });
    await expect(unpublish(business, page.id)).rejects.toBeInstanceOf(PageRecordRefusedError);
    await expect(unpublish(business, 'not-an-id')).rejects.toMatchObject({ refusal: 'not_found' });
  });

  it('takes only the revision down when the revision is what is unpublished', async () => {
    const business = seeded.first;
    await clearLive(business);
    await approvePage(business, longPageDraft(null));
    await approvePage(business, longPageDraft(null, { title: 'Plumbers in {city}, fixed properly' }));
    const held = (await live(business)).live.find((r) => r.state === 'held')!;
    await unpublish(business, held.id);
    const view = await records(business);
    expect(view.published).toHaveLength(1);
    expect(view.revisions).toEqual([]);
  });
});

describe('business separation', () => {
  it('shows a business only its own pages and refuses to unpublish another’s', async () => {
    await clearLive(seeded.first);
    await clearLive(seeded.second);
    await approvePage(seeded.first, longPageDraft('Beeston'));
    expect((await records(seeded.second)).published).toEqual([]);
    const [mine] = (await live(seeded.first)).live;
    await expect(unpublish(seeded.second, mine!.id)).rejects.toMatchObject({ refusal: 'not_found' });
    expect((await records(seeded.first)).published).toHaveLength(1);
  });
});

describe('the founder’s preview link', () => {
  const SECRET = 'a-key-for-tests-only';

  it('names one draft of one business until it expires, and nothing altered works', () => {
    const draft = 'f2b7a5c0-5d3a-4c46-9a33-0d5a3b1a9e11';
    const { token, expiresAt } = signPagePreview(SECRET, seeded.first.businessId, draft, NOW);
    expect(expiresAt.getTime() - NOW.getTime()).toBe(48 * HOUR);
    expect(verifyPagePreview(SECRET, seeded.first.businessId, token, NOW)).toEqual({
      draftId: draft,
      editHash: null,
    });
    expect(
      verifyPagePreview(SECRET, seeded.first.businessId, token, new Date(expiresAt.getTime() - 1))?.draftId,
    ).toBe(draft);
    // Expired, another business's, another key, another draft, a changed signature.
    expect(verifyPagePreview(SECRET, seeded.first.businessId, token, expiresAt)).toBeNull();
    expect(verifyPagePreview(SECRET, seeded.second.businessId, token, NOW)).toBeNull();
    expect(verifyPagePreview('another key', seeded.first.businessId, token, NOW)).toBeNull();
    const [, expires, signature] = token.split('.');
    expect(
      verifyPagePreview(
        SECRET,
        seeded.first.businessId,
        `${seeded.first.jobId}.${expires}.${signature}`,
        NOW,
      ),
    ).toBeNull();
    expect(verifyPagePreview(SECRET, seeded.first.businessId, `${token}x`, NOW)).toBeNull();
    expect(verifyPagePreview(SECRET, seeded.first.businessId, 'nonsense', NOW)).toBeNull();
  });

  it('names the founder’s unsaved edit by a short hash under the signature, so another edit’s name fails', () => {
    const draft = 'f2b7a5c0-5d3a-4c46-9a33-0d5a3b1a9e11';
    const fields = (longPageDraft('Gedling') as Extract<GrowthDraftInput, { kind: 'page' }>).fields;
    const hash = pagePreviewEditHash(fields);
    const otherHash = pagePreviewEditHash({ ...fields, title: 'Other words' });
    expect(hash).not.toBe(otherHash);
    const { token } = signPagePreview(SECRET, seeded.first.businessId, draft, NOW, hash);
    expect(token.length).toBeLessThan(200);
    expect(verifyPagePreview(SECRET, seeded.first.businessId, token, NOW)).toEqual({
      draftId: draft,
      editHash: hash,
    });
    const [p1, p2, sig] = token.split('.');
    expect(
      verifyPagePreview(SECRET, seeded.first.businessId, [p1, p2, sig, otherHash].join('.'), NOW),
    ).toBeNull();
    expect(verifyPagePreview(SECRET, seeded.first.businessId, `${token}.AAAA`, NOW)).toBeNull();
  });

  it('keeps an edit of any length behind its link, for the newest link only, until the link expires or the draft is answered', async () => {
    const business = seeded.first;
    const { id } = await withBusiness(t.db, business, (scope) =>
      saveGrowthDraft(scope, {
        draft: longPageDraft('Gedling'),
        reason: reason([business.jobId]),
        by: agentActor('handy'),
        now: NOW,
        idempotencyKey: 'preview-kept-edit',
      }),
    );
    const edited = (title: string) =>
      (longPageDraft('Gedling', { title }) as Extract<GrowthDraftInput, { kind: 'page' }>).fields;
    const keep = (title: string, at = NOW) =>
      withBusiness(t.db, business, (scope) =>
        savePagePreviewEdit(
          scope,
          id,
          edited(title),
          new Date(at.getTime() + 48 * HOUR),
          partyActor(business.parties.owner),
          at,
        ),
      );
    const read = (hash: string | null, at = NOW) =>
      withBusiness(t.db, business, (scope) => readPagePreviewDraft(scope, id, hash, at));
    const first = (await keep('First unsaved title'))!;
    expect((await read(first))?.fields.title).toBe('First unsaved title');
    const second = (await keep('Second unsaved title', new Date(NOW.getTime() + 1000)))!;
    expect((await read(second))?.fields.title).toBe('Second unsaved title');
    // The first link names words that a newer preview replaced; the saved words show without a name.
    expect(await read(first)).toBeNull();
    expect((await read(null))?.fields.title).toBe('Plumbing repairs in Gedling');
    expect(await read(second, new Date(NOW.getTime() + 48 * HOUR + 1001))).toBeNull();
    // Another business's draft keeps nothing here.
    expect(
      await withBusiness(t.db, seeded.second, (scope) =>
        savePagePreviewEdit(
          scope,
          id,
          edited('x'),
          new Date(NOW.getTime() + HOUR),
          partyActor(seeded.second.parties.owner),
          NOW,
        ),
      ),
    ).toBeNull();
    // Once the founder answers, the kept words are not previewable.
    await withBusiness(t.db, business, (scope) =>
      rejectGrowthDraft(scope, id, 'not for us', partyActor(business.parties.owner), NOW),
    );
    expect(await read(second)).toBeNull();
  });

  it('deletes the kept words when the link expires and when the draft is answered, leaving the saved draft as it was', async () => {
    const business = seeded.first;
    const save = (suburb: string) =>
      withBusiness(t.db, business, (scope) =>
        saveGrowthDraft(scope, {
          draft: longPageDraft(suburb),
          reason: reason([business.jobId]),
          by: agentActor('handy'),
          now: NOW,
          idempotencyKey: `preview-retention-${suburb}`,
        }),
      );
    const keep = (id: string, at = NOW) =>
      withBusiness(t.db, business, (scope) =>
        savePagePreviewEdit(
          scope,
          id,
          (
            longPageDraft('Gedling', { title: 'Words kept for a preview' }) as Extract<
              GrowthDraftInput,
              { kind: 'page' }
            >
          ).fields,
          new Date(at.getTime() + HOUR),
          partyActor(business.parties.owner),
          at,
        ),
      );
    const stored = (id: string) =>
      withBusiness(t.db, business, async (scope) => {
        const result = (await scope.tx.execute(
          sql`select preview_edit is not null as kept, fields->>'title' as title from growth_drafts where id = ${id}`,
        )) as unknown as { rows?: { kept: boolean; title: string }[] } & { kept: boolean; title: string }[];
        return (result.rows ?? result)[0]!;
      });
    const expiring = (await save('Stapleford')).id;
    const answered = (await save('Hucknall')).id;
    await keep(expiring);
    await keep(answered);
    expect((await stored(expiring)).kept).toBe(true);
    const savedTitle = (await stored(expiring)).title;
    // An hour passes and the next sweep, which every save and verdict runs, deletes the expired copy only.
    await withBusiness(t.db, business, (scope) =>
      lapseGrowthDrafts(scope, new Date(NOW.getTime() + HOUR + 1)),
    );
    expect(await stored(expiring)).toEqual({ kept: false, title: savedTitle });
    // A copy still behind a live link goes when the founder answers.
    await keep(answered, new Date(NOW.getTime() + 2 * HOUR));
    await withBusiness(t.db, business, async (scope) => {
      for (const id of [answered, expiring])
        await rejectGrowthDraft(scope, id, 'not for us', partyActor(business.parties.owner), NOW);
    });
    expect((await stored(answered)).kept).toBe(false);
  });

  it('deletes the kept words at the link’s expiry from its own queued job, with no other write after', async () => {
    const business = seeded.first;
    const { id } = await withBusiness(t.db, business, (scope) =>
      saveGrowthDraft(scope, {
        draft: longPageDraft('Beeston'),
        reason: reason([business.jobId]),
        by: agentActor('handy'),
        now: NOW,
        idempotencyKey: 'preview-own-clock',
      }),
    );
    const edit = (
      longPageDraft('Beeston', { title: 'Words kept on their own clock' }) as Extract<
        GrowthDraftInput,
        { kind: 'page' }
      >
    ).fields;
    const first = new Date(NOW.getTime() + HOUR);
    const second = new Date(NOW.getTime() + 2 * HOUR);
    for (const [at, expiresAt] of [
      [NOW, first],
      [new Date(NOW.getTime() + 1), second],
    ] as const)
      await withBusiness(t.db, business, (scope) =>
        savePagePreviewEdit(scope, id, edit, expiresAt, partyActor(business.parties.owner), at),
      );
    const jobs = await t.admin<{ run_at: Date }>(
      "select run_at from queue.jobs where business_id = $1 and type = 'growth.preview_clear' and payload->>'draftId' = $2 order by run_at",
      [business.businessId, id],
    );
    expect(jobs.map((job) => job.run_at.getTime())).toEqual([first.getTime(), second.getTime()]);
    const kept = () =>
      withBusiness(t.db, business, async (scope) => {
        const result = (await scope.tx.execute(
          sql`select preview_edit is not null as kept from growth_drafts where id = ${id}`,
        )) as unknown as { rows?: { kept: boolean }[] } & { kept: boolean }[];
        return (result.rows ?? result)[0]!.kept;
      });
    // The older link's job runs after a newer link replaced it: the newer copy stays.
    await withBusiness(t.db, business, (scope) => clearGrowthPreview(scope, id, first));
    expect(await kept()).toBe(true);
    await withBusiness(t.db, business, (scope) => clearGrowthPreview(scope, id, second));
    expect(await kept()).toBe(false);
  });

  it('reads a waiting page draft of its own business and nothing else', async () => {
    const business = seeded.first;
    const { id } = await withBusiness(t.db, business, (scope) =>
      saveGrowthDraft(scope, {
        draft: longPageDraft('Calverton'),
        reason: reason([business.jobId]),
        by: agentActor('handy'),
        now: NOW,
        idempotencyKey: 'preview-draft',
      }),
    );
    const read = (b: SeededBusinesses['first'], draft: string) =>
      withBusiness(t.db, b, (scope) => readPagePreviewDraft(scope, draft, null, NOW));
    expect(await read(business, id)).toMatchObject({ path: '/nottingham/plumbing/calverton' });
    expect(await read(seeded.second, id)).toBeNull();
    expect(await read(business, 'not-an-id')).toBeNull();

    // The preview shows the founder's current edit, not the stored words, once it meets the same checks.
    const preview = (b: SeededBusinesses['first'], edit?: GrowthDraftInput) =>
      withBusiness(t.db, b, (scope) => pageDraftForPreview(scope, id, NOW, edit));
    expect((await preview(business))?.title).toBe('Plumbing repairs in Calverton');
    expect(
      (await preview(business, longPageDraft('Calverton', { title: 'Edited, not yet saved' })))?.title,
    ).toBe('Edited, not yet saved');
    expect(await preview(seeded.second, longPageDraft('Calverton'))).toBeNull();
    await expect(preview(business, longPageDraft('Calverton', { city: 'Leicester' }))).rejects.toBeInstanceOf(
      GrowthDraftRefusedError,
    );
    await expect(
      preview(business, longPageDraft('Calverton', { sections: [{ heading: 'Short', body: 'Brief.' }] })),
    ).rejects.toBeInstanceOf(GrowthDraftRefusedError);
  });
});

describe('what a draft the founder never answered leaves behind', () => {
  it('publishes nothing for a waiting draft', async () => {
    const business = seeded.second;
    await clearLive(business);
    await withBusiness(t.db, business, (scope) =>
      saveGrowthDraft(scope, {
        draft: longPageDraft('Beeston'),
        reason: reason([business.jobId]),
        by: agentActor('handy'),
        now: NOW,
        idempotencyKey: 'waiting-only',
      }),
    );
    expect((await records(business)).published).toEqual([]);
  });
});

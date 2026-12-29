/**
 * Intent: HAO-1300's page-records part. The founder alone (growth.approve) takes a published page down and
 * asks for a preview link; the website reads a business's published pages with no sign-in and sees no
 * other business's; the preview link works until it expires and for no other business; an unconfigured
 * preview is refused rather than unsigned.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentActor,
  partyActor,
  API_ROUTES,
  BUSINESS_HEADER,
  PAGE_PREVIEW_TTL_HOURS,
  pageRecordsFeedPath,
  systemActor,
  type ApiRouteKey,
  type PagePreviewLink,
  type PageRecordsView,
  type PublicPageRecordsView,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { approveGrowthDraft, saveGrowthDraft } from '@handy-os/orchestration';
import { longPageDraft } from '@handy-os/contracts/testing';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { createApp } from '../app';
import type { Auth } from '../auth';

const NOW = new Date('2026-12-08T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const SECRET = 'a-preview-key-for-tests-only';
let t: TestDatabase;
let seeded: SeededBusinesses;
let auth: Auth;
let draftId: string;
let pageId: string;

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(NOW.getTime() + 7 * 24 * 3_600_000),
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  for (const business of [seeded.first, seeded.second])
    await withBusiness(t.db, business, async (scope) => {
      const tag = business === seeded.first ? 'one' : 'two';
      for (const [partyId, subject] of [
        [business.parties.owner, `user_owner_${tag}`],
        [business.parties.operator, `user_ben_${tag}`],
        [business.parties.admin, `user_admin_${tag}`],
      ] as const)
        await linkLogin(scope, { partyId, provider: 'clerk', subject, by: systemActor('test') });
    });
  const saved = await withBusiness(t.db, seeded.first, (scope) =>
    saveGrowthDraft(scope, {
      draft: longPageDraft('Beeston'),
      reason: {
        figures: [
          { source: 'paid_jobs_by_page', label: 'Paid jobs', value: 1, jobIds: [seeded.first.jobId] },
        ],
      },
      by: agentActor('handy'),
      now: NOW,
      idempotencyKey: 'api-page',
    }),
  );
  draftId = saved.id;
  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      owner: identity('user_owner_one'),
      operator: identity('user_ben_one'),
      admin: identity('user_admin_one'),
      otherOwner: identity('user_owner_two'),
    }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
}, 180_000);
afterAll(() => t.close());

const app = (preview: boolean, at = NOW) =>
  createApp({
    auth: { ...auth, now: () => at },
    ...(preview ? { pagePreview: { secret: SECRET, websiteOrigin: 'https://site.example.invalid' } } : {}),
  });

const ask = (
  key: ApiRouteKey,
  as: string,
  params: Record<string, string> = {},
  business = seeded.first,
  preview = true,
  body: unknown = {},
) => {
  const route = API_ROUTES[key];
  const path = route.path.replace(/:([a-zA-Z]+)/g, (_, name: string) => params[name]!);
  const post = 'method' in route && route.method === 'POST';
  return app(preview).request(`${ORIGIN}${path}`, {
    method: post ? 'POST' : 'GET',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: business.businessId,
      ...(post ? { 'content-type': 'application/json' } : {}),
    },
    ...(post ? { body: JSON.stringify(body) } : {}),
  });
};

const publicRead = (businessId: string, at = NOW, path = '') =>
  app(true, at).request(`${ORIGIN}${pageRecordsFeedPath(businessId)}${path}`);

describe('a founder’s preview link', () => {
  it('is signed for the owner, shows the draft until it expires, and is refused to others', async () => {
    for (const person of ['operator', 'admin'])
      expect((await ask('growthDraftPreview', person, { id: draftId })).status).toBe(403);
    expect((await ask('growthDraftPreview', 'otherOwner', { id: draftId }, seeded.second)).status).toBe(404);
    const res = await ask('growthDraftPreview', 'owner', { id: draftId });
    expect(res.status).toBe(200);
    const link = API_ROUTES.growthDraftPreview.response.parse(await res.json()) as PagePreviewLink;
    expect(link.url).toMatch(/^https:\/\/site\.example\.invalid\/_preview\/[\w.-]+$/);
    expect(new Date(link.expiresAt).getTime() - NOW.getTime()).toBe(PAGE_PREVIEW_TTL_HOURS * 3_600_000);
    const token = link.url.split('/_preview/')[1]!;
    const path = `/preview/${token}`;
    const shown = await publicRead(seeded.first.businessId, NOW, path);
    expect(shown.status).toBe(200);
    expect(shown.headers.get('cache-control')).toBe('no-store');
    expect(((await shown.json()) as { path: string }).path).toBe('/nottingham/plumbing/beeston');
    // Past its time, for another business, and with a changed signature it shows nothing.
    const later = new Date(new Date(link.expiresAt).getTime() + 1);
    expect((await publicRead(seeded.first.businessId, later, path)).status).toBe(404);
    expect((await publicRead(seeded.second.businessId, NOW, path)).status).toBe(404);
    expect((await publicRead(seeded.first.businessId, NOW, `${path}x`)).status).toBe(404);
  });

  it('signs the draft’s id in lower case when it is asked for in capitals, so the website opens the link', async () => {
    const res = await ask('growthDraftPreview', 'owner', { id: draftId.toUpperCase() });
    expect(res.status).toBe(200);
    const token = ((await res.json()) as PagePreviewLink).url.split('/_preview/')[1]!;
    expect(token.split('.')[0]).toBe(draftId.toLowerCase());
    expect((await publicRead(seeded.first.businessId, NOW, `/preview/${token}`)).status).toBe(200);
  });

  it('shows the founder’s unsaved edit, refuses an edit that fails the checks, and signs nothing for the other business', async () => {
    const edited = await ask('growthDraftPreview', 'owner', { id: draftId }, seeded.first, true, {
      draft: longPageDraft('Beeston', { title: 'Edited but not saved in {place}' }),
    });
    expect(edited.status).toBe(200);
    const token = ((await edited.json()) as PagePreviewLink).url.split('/_preview/')[1]!;
    const shown = (await (await publicRead(seeded.first.businessId, NOW, `/preview/${token}`)).json()) as {
      fields: { title: string };
    };
    expect(shown.fields.title).toBe('Edited but not saved in {place}');
    const refused = await ask('growthDraftPreview', 'owner', { id: draftId }, seeded.first, true, {
      draft: longPageDraft('Beeston', { city: 'Leicester' }),
    });
    expect(refused.status).toBe(422);
    const other = await ask('growthDraftPreview', 'otherOwner', { id: draftId }, seeded.second, true, {
      draft: longPageDraft('Beeston'),
    });
    expect(other.status).toBe(404);
  });

  it('gives a short link for the heaviest edit, opens it, and lets a newer preview replace it', async () => {
    // Spaced four-character words of three-byte letters that do not compress: the longest link an inline edit could make.
    let seed = 7;
    const hanzi = (length: number) => {
      const words: string[] = [];
      for (let used = 0; used < length; used += 5) {
        let word = '';
        for (let i = 0; i < 4; i++) {
          seed = (seed * 1103515245 + 12345) % 2 ** 31;
          word += String.fromCodePoint(0x4e00 + (seed % 20_000));
        }
        words.push(word);
      }
      return words.join(' ');
    };
    const heavy = (title: string) => ({
      kind: 'page' as const,
      fields: {
        ...longPageDraft('Beeston').fields,
        title,
        intro: hanzi(800),
        benefits: Array.from({ length: 6 }, () => hanzi(200)),
        sections: Array.from({ length: 6 }, (_, i) => ({
          heading: `Part ${'abcdef'[i]}`,
          body: hanzi(1200),
        })),
        faq: Array.from({ length: 5 }, () => ({ q: hanzi(140), a: hanzi(600) })),
      },
    });
    const preview = async (title: string) => {
      const res = await ask('growthDraftPreview', 'owner', { id: draftId }, seeded.first, true, {
        draft: heavy(title),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as PagePreviewLink).url.split('/_preview/')[1]!;
    };
    const first = await preview('First heavy words in {place}');
    expect(first.length).toBeLessThan(200);
    const shown = (await (await publicRead(seeded.first.businessId, NOW, `/preview/${first}`)).json()) as {
      fields: { title: string; intro: string };
    };
    expect(shown.fields.title).toBe('First heavy words in {place}');
    expect(shown.fields.intro.length).toBeGreaterThan(700);
    // A newer preview of the same draft takes the kept words; the older link then shows nothing.
    const second = await preview('Second heavy words in {place}');
    expect((await publicRead(seeded.first.businessId, NOW, `/preview/${first}`)).status).toBe(404);
    expect((await publicRead(seeded.first.businessId, NOW, `/preview/${second}`)).status).toBe(200);
    // Past the link's time the kept words are not shown either.
    const later = new Date(NOW.getTime() + PAGE_PREVIEW_TTL_HOURS * 3_600_000 + 1);
    expect((await publicRead(seeded.first.businessId, later, `/preview/${second}`)).status).toBe(404);
  });

  it('is refused with a clear answer when the service has no key to sign with', async () => {
    const res = await ask('growthDraftPreview', 'owner', { id: draftId }, seeded.first, false);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe('preview_unavailable');
  });
});

describe('published pages', () => {
  it('are read by the website with no sign-in, never kept by a cache, and only for their own business', async () => {
    await withBusiness(t.db, seeded.first, (scope) =>
      approveGrowthDraft(scope, draftId, partyActor(seeded.first.parties.owner), NOW),
    );
    const res = await publicRead(seeded.first.businessId);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const view = (await res.json()) as PublicPageRecordsView;
    expect(view.published.map((r) => r.path)).toEqual(['/nottingham/plumbing/beeston']);
    const other = (await (await publicRead(seeded.second.businessId)).json()) as PublicPageRecordsView;
    expect(other).toEqual({ published: [], revisions: [], serviceTestStartedAt: null, serviceTest: null });
    expect((await publicRead('00000000-0000-4000-8000-00000000dead')).status).toBe(404);
    expect((await publicRead('not-a-business')).status).toBe(404);
  });

  it('list for the owner alone, and only the owner takes one down, once', async () => {
    for (const person of ['operator', 'admin']) expect((await ask('pageRecords', person)).status).toBe(403);
    const listed = (await (await ask('pageRecords', 'owner')).json()) as PageRecordsView;
    expect(listed.live.map((r) => r.state)).toEqual(['published']);
    pageId = listed.live[0]!.id;
    for (const person of ['operator', 'admin'])
      expect((await ask('pageRecordUnpublish', person, { id: pageId })).status).toBe(403);
    // Another business's founder cannot reach it.
    expect((await ask('pageRecordUnpublish', 'otherOwner', { id: pageId }, seeded.second)).status).toBe(404);
    expect((await ask('pageRecordUnpublish', 'owner', { id: pageId })).status).toBe(200);
    expect(((await (await ask('pageRecords', 'owner')).json()) as PageRecordsView).live).toEqual([]);
    expect(await (await publicRead(seeded.first.businessId)).json()).toEqual({
      published: [],
      revisions: [],
      serviceTestStartedAt: null,
      serviceTest: null,
    });
    expect((await ask('pageRecordUnpublish', 'owner', { id: pageId })).status).toBe(409);
  });
});

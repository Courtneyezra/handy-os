/**
 * Intent: HAO-1300's growth-drafts part. Only the owner (the founder) holds growth.approve, so an owner
 * approves and an operator and an admin are refused; the founder's week counts the waiting drafts; a
 * founder's edit that types a figure is refused and the draft keeps waiting; one business's founder
 * cannot answer another business's draft.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentActor,
  API_ROUTES,
  BUSINESS_HEADER,
  offerGiftRevision,
  partyActor,
  systemActor,
  type ApiRouteKey,
  type GrowthDraftsView,
  type OfferGift,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  mapsRankFromEnv,
  runMapsRankRead,
  runPageIndexing,
  runSearchConsoleRead,
  saveGrowthDraft,
  searchConsoleFromEnv,
  setMapsRankCapUsd,
  setTregCapUsd,
  tregFromEnv,
  writeReviewsIncomplete,
} from '@handy-os/orchestration';
import {
  fakeDataForSeo,
  fakeGoogle,
  fakeWebsite,
  TEST_MAPS_CENTRE,
  TEST_PLACE_ID,
  testServiceAccount,
} from '@handy-os/orchestration/testing';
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
let t: TestDatabase;
let seeded: SeededBusinesses;
let auth: Auth;

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(NOW.getTime() + 3_600_000),
});

const offer = (name: string, start: string, patch: Record<string, unknown> = {}) =>
  ({
    kind: 'offer' as const,
    fields: {
      name,
      pageWords: 'Book a job over {minimum} and get one small job on us.',
      whatsappWords: 'Hi Handy, I would like the offer',
      startDay: start,
      endDay: start,
      ...patch,
    },
  }) as never;

const draftIds: string[] = [];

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
  const names = ['Spring one', 'Spring two', 'Spring three'];
  for (const [i, start] of ['2027-03-01', '2027-04-01', '2027-05-01'].entries())
    draftIds.push(
      (
        await withBusiness(t.db, seeded.first, (scope) =>
          saveGrowthDraft(scope, {
            draft: offer(names[i]!, start),
            reason: {
              figures: [
                { source: 'paid_jobs_by_offer', label: 'Paid jobs', value: 1, jobIds: [seeded.first.jobId] },
              ],
            },
            by: agentActor('handy'),
            now: NOW,
            idempotencyKey: `api-${i}`,
          }),
        )
      ).id,
    );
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

const ask = (
  key: ApiRouteKey,
  as: string,
  params: Record<string, string> = {},
  body?: unknown,
  business = seeded.first,
) => {
  const route = API_ROUTES[key];
  const path = route.path.replace(/:([a-zA-Z]+)/g, (_, name: string) => params[name]!);
  const post = 'method' in route && route.method === 'POST';
  return createApp({ auth }).request(`${ORIGIN}${path}`, {
    method: post ? 'POST' : 'GET',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: business.businessId,
      ...(post ? { 'content-type': 'application/json' } : {}),
    },
    ...(post ? { body: JSON.stringify(body ?? {}) } : {}),
  });
};

describe('the founder’s growth drafts', () => {
  it('lists the waiting drafts with their jobs for the owner, and refuses an operator and an admin', async () => {
    const res = await ask('growthDrafts', 'owner');
    expect(res.status).toBe(200);
    const view = API_ROUTES.growthDrafts.response.parse(await res.json()) as GrowthDraftsView;
    expect(view.waiting).toHaveLength(3);
    expect(view.jobs.map((j) => j.jobId)).toEqual([seeded.first.jobId]);
    for (const person of ['operator', 'admin']) expect((await ask('growthDrafts', person)).status).toBe(403);
  });

  it('counts the waiting drafts in the founder’s week', async () => {
    const res = await ask('founderView', 'owner');
    expect(((await res.json()) as { growthDraftsWaiting: number }).growthDraftsWaiting).toBe(3);
  });

  it('refuses an operator and an admin who try to approve, change or reject, and the draft stays waiting', async () => {
    for (const person of ['operator', 'admin']) {
      expect((await ask('growthDraftApprove', person, { id: draftIds[0]! })).status).toBe(403);
      expect(
        (
          await ask(
            'growthDraftChange',
            person,
            { id: draftIds[0]! },
            { draft: offer('Spring one edited', '2027-04-01') },
          )
        ).status,
      ).toBe(403);
      expect(
        (await ask('growthDraftReject', person, { id: draftIds[0]! }, { reason: 'Not for us.' })).status,
      ).toBe(403);
    }
    expect(((await (await ask('growthDrafts', 'owner')).json()) as GrowthDraftsView).waiting).toHaveLength(3);
  });

  it('refuses another business’s founder an answer on a draft that is not theirs', async () => {
    const res = await ask('growthDraftApprove', 'otherOwner', { id: draftIds[0]! }, {}, seeded.second);
    expect(res.status).toBe(404);
  });

  it('refuses a founder’s edit that types a figure, naming it, and keeps the draft waiting', async () => {
    const res = await ask(
      'growthDraftChange',
      'owner',
      { id: draftIds[1]! },
      {
        draft: offer('Spring two', '2027-04-01', { pageWords: 'Save £89 on any job.' }),
      },
    );
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toMatch(/^content: pageWords types a figure/);
    expect(((await (await ask('growthDrafts', 'owner')).json()) as GrowthDraftsView).waiting).toHaveLength(3);
  });

  it('approves for the owner, records an edit, and rejects with a reason', async () => {
    const shown = (
      (await (await ask('growthDrafts', 'owner')).json()) as {
        waiting: { id: string; gift: OfferGift | null }[];
      }
    ).waiting;
    const revision = (id: string) => {
      const gift = shown.find((draft) => draft.id === id)?.gift;
      return gift ? { giftRevision: offerGiftRevision(gift) } : {};
    };
    const approved = await ask('growthDraftApprove', 'owner', { id: draftIds[0]! }, revision(draftIds[0]!));
    expect(approved.status).toBe(200);
    expect(await approved.json()).toEqual({ id: draftIds[0], state: 'approved' });
    const changed = await ask(
      'growthDraftChange',
      'owner',
      { id: draftIds[1]! },
      {
        draft: offer('Spring two edited', '2027-04-01'),
        ...revision(draftIds[1]!),
      },
    );
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ id: draftIds[1], state: 'changed' });
    const rejected = await ask(
      'growthDraftReject',
      'owner',
      { id: draftIds[2]! },
      { reason: 'Wrong month for us.' },
    );
    expect(await rejected.json()).toEqual({ id: draftIds[2], state: 'rejected' });
    expect(((await (await ask('growthDrafts', 'owner')).json()) as GrowthDraftsView).waiting).toEqual([]);
    const states = await t.admin<{ state: string }>(
      'select state from growth_drafts where business_id = $1 and id = any($2)',
      [seeded.first.businessId, draftIds],
    );
    expect(states.map((s) => s.state).sort()).toEqual(['approved', 'changed', 'rejected']);
    const reasons = await t.admin<{ growth_draft_id: string; rationale: string }>(
      'select growth_draft_id, rationale from decision_rationales where business_id = $1 and growth_draft_id = any($2)',
      [seeded.first.businessId, draftIds],
    );
    expect(Object.fromEntries(reasons.map((r) => [r.growth_draft_id, r.rationale]))).toEqual({
      [draftIds[0]!]: 'Approved as the agent drafted it.',
      [draftIds[1]!]: 'Approved after the founder changed it.',
      [draftIds[2]!]: 'Wrong month for us.',
    });
    const founder = (await (await ask('founderView', 'owner')).json()) as {
      growthDraftsWaiting: number;
    };
    expect(founder.growthDraftsWaiting).toBe(0);
  });

  it('tells the founder once that Google refused the Search Console key, and tells another business nothing', async () => {
    const google = fakeGoogle({ token: 400 });
    const client = searchConsoleFromEnv(
      {
        SEARCH_CONSOLE_SERVICE_ACCOUNT: testServiceAccount(),
        SEARCH_CONSOLE_SITE: 'sc-domain:handy.example.invalid',
      },
      google.fetchImpl,
    )!;
    await runSearchConsoleRead(t.db, seeded.first, { client, now: NOW, runOn: '2026-12-14' });
    const view = async (as: string, business = seeded.first) =>
      (await (await ask('growthDrafts', as, {}, undefined, business)).json()) as GrowthDraftsView;
    expect((await view('otherOwner', seeded.second)).searchConsoleRefused).toBeNull();
    expect((await view('owner')).searchConsoleRefused).toEqual({ at: expect.any(String) });
    expect((await view('owner')).searchConsoleRefused).toBeNull();
  });

  // HAO-2124: the panel's view carries the Maps rank grids and tells the founder once that the spend cap stopped a run.
  it('returns this week and last week of Maps rank, and tells the founder once that the cap stopped a run', async () => {
    const dataForSeo = fakeDataForSeo({
      lists: () => ['a', TEST_PLACE_ID],
      details: (placeId) => ({ title: `Invented ${placeId}`, rating: { value: 4.5, votes_count: 10 } }),
    });
    const config = mapsRankFromEnv(
      {
        TREG_KEY: 'test-treg-key',
        MAPS_RANK_PLACE_ID: TEST_PLACE_ID,
        MAPS_RANK_CENTRE: TEST_MAPS_CENTRE,
      },
      dataForSeo.fetchImpl,
      { sleep: async () => {}, pollMs: 0 },
    )!;
    const view = async (as: string, business = seeded.first) =>
      (await (await ask('growthDrafts', as, {}, undefined, business)).json()) as GrowthDraftsView;
    expect((await view('owner')).mapsRank!.thisWeek.runOn).toBe('2026-10-05');
    for (const runOn of ['2027-01-04', '2027-01-11'])
      await runMapsRankRead(t.db, seeded.first, { config, now: NOW, runOn });
    const read = (await view('owner')).mapsRank!;
    expect([read.thisWeek.runOn, read.lastWeek!.runOn]).toEqual(['2027-01-11', '2027-01-04']);
    expect(read.thisWeek.points).toHaveLength(150);
    // HAO-2130 maps-rivals: the week carries the top places at the centre, with Handy's own standing.
    expect(read.thisWeek.rivals[0]).toMatchObject({ top: [{ placeId: 'a' }, { placeId: TEST_PLACE_ID }] });
    expect(read.thisWeek.rivals[0]!.own).toMatchObject({ rank: 2 });
    expect((await view('otherOwner', seeded.second)).mapsRank!.thisWeek.runOn).toBe('2026-10-05');

    // Six more weeks' searches would pass a one-cent cap, so the run is stopped before it asks.
    await withBusiness(t.db, seeded.first, (scope) =>
      setMapsRankCapUsd(scope, 0.01, partyActor(seeded.first.parties.owner), NOW),
    );
    await runMapsRankRead(t.db, seeded.first, { config, now: NOW, runOn: '2027-01-18' });
    expect((await view('otherOwner', seeded.second)).mapsRankCapped).toBeNull();
    expect((await view('owner')).mapsRankCapped).toEqual({ at: expect.any(String) });
    expect((await view('owner')).mapsRankCapped).toBeNull();
  });

  it('tells the founder once how many listed pages Google has and which left or gained a reason, and tells another business nothing', async () => {
    const origin = 'https://handy.example.invalid';
    const google = fakeGoogle({
      inspections: {
        [`${origin}/nottingham/fencing`]: { verdict: 'NEUTRAL', coverageState: 'URL is unknown to Google' },
      },
    });
    const client = searchConsoleFromEnv(
      {
        SEARCH_CONSOLE_SERVICE_ACCOUNT: testServiceAccount(),
        SEARCH_CONSOLE_SITE: 'sc-domain:handy.example.invalid',
      },
      google.fetchImpl,
    )!;
    const week = { client, now: new Date('2027-01-03T18:00:00Z'), runOn: '2027-01-04' };
    await runSearchConsoleRead(t.db, seeded.first, week);
    await runPageIndexing(t.db, seeded.first, {
      ...week,
      pages: { origin, fetchImpl: fakeWebsite(origin, { '/': {}, '/nottingham/fencing': {} }).fetchImpl },
    });
    const view = async (as: string, business = seeded.first) =>
      (await (await ask('growthDrafts', as, {}, undefined, business)).json()) as GrowthDraftsView;
    expect((await view('otherOwner', seeded.second)).pageIndexing).toBeNull();
    expect((await view('owner')).pageIndexing).toEqual({
      listed: 2,
      inGoogle: 1,
      pages: [{ path: '/nottingham/fencing', change: 'new_reason', reason: 'unknown_to_google' }],
    });
    expect((await view('owner')).pageIndexing).toBeNull();
  });

  // HAO-2130: the panel tells the founder until it has drawn it that treg's monthly cap stopped a call, and only for their own business.
  it('lists a treg cap stop until the panel says it drew it', async () => {
    const view = async (as: string, business = seeded.first) =>
      (await (await ask('growthDrafts', as, {}, undefined, business)).json()) as GrowthDraftsView;
    await withBusiness(t.db, seeded.first, (scope) =>
      setTregCapUsd(scope, 0.01, partyActor(seeded.first.parties.owner), NOW),
    );
    let sent = 0;
    const treg = tregFromEnv(
      { TREG_KEY: 'test-treg-key' },
      async () => {
        sent += 1;
        return Response.json({});
      },
      () => NOW,
    )!;
    const call = await treg.call(t.db, seeded.first, {
      job: 'growth.test',
      runOn: '2027-02-01',
      request: 'call:0',
      tool: 'test.tool',
      path: 'test/tool/run',
      maxCostUsd: 0.02,
    });
    expect(call).toEqual({ kind: 'stopped', reason: 'cap' });
    expect(sent).toBe(0);
    expect((await view('otherOwner', seeded.second)).tregStops).toEqual([]);
    const stops = (await view('owner')).tregStops;
    expect(stops).toEqual([
      { at: expect.any(String), reason: 'cap', refusal: null, partial: false, ids: [expect.any(String)] },
    ]);
    // A read marks nothing told: the panel says so itself, once it has drawn the stop.
    expect((await view('owner')).tregStops).toEqual(stops);
    const ids = stops[0]!.ids;
    // Another business cannot mark this one's record, and a person without growth.approve cannot mark any.
    const other = await ask('growthTregStopsShown', 'otherOwner', {}, { ids }, seeded.second);
    expect(await other.json()).toEqual({ shown: 0 });
    expect((await ask('growthTregStopsShown', 'operator', {}, { ids })).status).toBe(403);
    expect((await view('owner')).tregStops).toEqual(stops);
    // The route accepts a request of more than 200 ids; none of these 300 is a real record, so it clears none. Clearing a backlog in bounded batches is a condition of the work that wires the caller.
    const many = Array.from({ length: 300 }, () => randomUUID());
    expect(await (await ask('growthTregStopsShown', 'owner', {}, { ids: many })).json()).toEqual({
      shown: 0,
    });
    const marked = await ask('growthTregStopsShown', 'owner', {}, { ids });
    expect(await marked.json()).toEqual({ shown: 1 });
    expect((await view('owner')).tregStops).toEqual([]);
    expect(await (await ask('growthTregStopsShown', 'owner', {}, { ids })).json()).toEqual({ shown: 0 });
  });
  it('tells the founder the day of a Google reviews read that stopped at its page limit', async () => {
    const view = async (as: string, business = seeded.first) =>
      (await (await ask('growthDrafts', as, {}, undefined, business)).json()) as GrowthDraftsView;
    expect((await view('owner')).reviewsIncomplete).toBeNull();
    await withBusiness(t.db, seeded.first, (scope) => writeReviewsIncomplete(scope, '2027-02-01', NOW));
    expect((await view('owner')).reviewsIncomplete).toBe('2027-02-01');
  });
});

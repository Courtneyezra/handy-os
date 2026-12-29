/**
 * Intent: HAO-1300's growth-offer-drafts part. An approved offer draft goes into the Offers record
 * through the Offers page's own save: it is the live offer on its start day and the website's offer read
 * shows it; its gift is copied by code, never written by the draft; it is refused in the Offers page's
 * words where the page would refuse it and never changes an offer that has started; a draft not
 * answered by the end of its start day lapses; only the founder approves while Ben still adds offers by
 * hand; and one business's drafts and gift never reach another's.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentActor,
  API_ROUTES,
  BUSINESS_HEADER,
  CHRISTMAS_OFFER,
  offerDeskWords,
  offerGiftRevision,
  PublicOfferView,
  publicOfferPath,
  systemActor,
  type ApiRouteKey,
  type DeskOffersView,
  type OfferSaveRequest,
} from '@handy-os/contracts';
import { readOffers } from '@handy-os/desk';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { saveGrowthDraft } from '@handy-os/orchestration';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { readLiveOffer, setOffers } from '@handy-os/quoting';
import { createApp } from '../app';
import type { Auth } from '../auth';

const ORIGIN = 'https://api.handy-os.example.invalid';
let clock = new Date('2026-12-08T10:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;
let auth: Auth;

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date('2030-01-01T00:00:00Z'),
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  for (const [business, tag] of [
    [seeded.first, 'one'],
    [seeded.second, 'two'],
  ] as const)
    await withBusiness(t.db, business, async (scope) => {
      await setOffers(scope, { offers: [CHRISTMAS_OFFER] }, systemActor('test'));
      for (const [partyId, subject] of [
        [business.parties.owner, `owner_${tag}`],
        [business.parties.operator, `ben_${tag}`],
      ] as const)
        await linkLogin(scope, { partyId, provider: 'clerk', subject, by: systemActor('test') });
    });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      owner: identity('owner_one'),
      ben: identity('ben_one'),
      ownerTwo: identity('owner_two'),
    }),
    clerkWebhookSigningSecret: null,
    now: () => clock,
  };
}, 180_000);
afterAll(() => t.close());

const app = () => createApp({ auth, photos: memoryObjectStore() });

const ask = (key: ApiRouteKey, as: string, params: Record<string, string> = {}, body?: unknown) => {
  const route = API_ROUTES[key];
  const path = route.path.replace(/:([a-zA-Z]+)/g, (_, name: string) => params[name]!);
  const post = 'method' in route && route.method === 'POST';
  return app().request(`${ORIGIN}${path}`, {
    method: post ? 'POST' : 'GET',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: (as === 'ownerTwo' ? seeded.second : seeded.first).businessId,
      ...(post ? { 'content-type': 'application/json' } : {}),
    },
    ...(post ? { body: JSON.stringify(body ?? {}) } : {}),
  });
};

/** The founder's Approve as the panel sends it: with the revision of the gift it showed on the draft. */
const approve = async (id: string, as: string) => {
  const waiting = (await (await ask('growthDrafts', as)).json()) as {
    waiting?: { id: string; gift: Parameters<typeof offerGiftRevision>[0] | null }[];
  };
  const gift = waiting.waiting?.find((draft) => draft.id === id)?.gift;
  return ask('growthDraftApprove', as, { id }, gift ? { giftRevision: offerGiftRevision(gift) } : {});
};

const publicOffer = async (business: SeededBusinesses['first']) =>
  PublicOfferView.parse(
    await (await app().request(`${ORIGIN}${publicOfferPath(business.businessId)}`)).json(),
  );

const fields = (name: string, startDay: string, endDay: string, patch: Record<string, unknown> = {}) => ({
  name,
  pageWords: 'Book a job over {minimum} and get one small job on us.',
  whatsappWords: `Hi Handy, I would like the ${name}`,
  startDay,
  endDay,
  ...patch,
});

const draftOffer = (business: SeededBusinesses['first'], key: string, offerFields: Record<string, unknown>) =>
  withBusiness(t.db, business, async (scope) => {
    const reason = {
      figures: [{ source: 'paid_jobs_by_offer', label: 'Paid jobs', value: 1, jobIds: [business.jobId] }],
    };
    return (
      await saveGrowthDraft(scope, {
        draft: { kind: 'offer', fields: offerFields } as never,
        reason: reason as never,
        by: agentActor('handy'),
        now: clock,
        idempotencyKey: key,
      })
    ).id;
  });

const offersOf = (business: SeededBusinesses['first']) =>
  withBusiness(t.db, business, async (scope) => (await readOffers(scope)).offers);

const deskView = async (as: string) =>
  API_ROUTES.deskOffers.response.parse(await (await ask('deskOffers', as)).json()) as DeskOffersView;

const stateOf = async (id: string) =>
  (await t.admin<{ state: string }>('select state from growth_drafts where id = $1', [id]))[0]!.state;

describe('an offer the agent drafted, approved into the Offers record', () => {
  let january = '';

  it('shows the draft on the Offers page for Ben and the founder, with the gift the code copied from the welcome gift', async () => {
    january = await draftOffer(
      seeded.first,
      'january',
      fields('January fix list', '2027-01-04', '2027-01-10', { snow: true }),
    );
    for (const person of ['owner', 'ben']) {
      const view = await deskView(person);
      expect(view.drafts).toHaveLength(1);
      expect(view.drafts[0]).toMatchObject({
        id: january,
        name: 'January fix list',
        startDay: '2027-01-04',
        // The business has set no welcome gift, so its default rules are the gift.
        gift: { minQuotePence: 20_000, maxMinutes: 45, handymanPayBps: 10_000, firstTimeOnly: true },
      });
    }
    expect(await offersOf(seeded.first)).toHaveLength(1);
  });

  it('sends an offer draft’s snow beside its fields, so a browser that parses the fields strictly still reads them', async () => {
    const shown = (await (await ask('growthDrafts', 'owner')).json()) as {
      waiting: { id: string; snow: boolean; fields: object }[];
    };
    const draft = shown.waiting.find((d) => d.id === january)!;
    expect(draft.snow).toBe(true);
    expect(Object.keys(draft.fields).sort()).toEqual(
      ['endDay', 'name', 'pageWords', 'startDay', 'whatsappWords'].sort(),
    );
  });

  it('refuses an approval of a gift other than the one shown with the bare code the panel reads, and records no verdict', async () => {
    const res = await ask(
      'growthDraftApprove',
      'owner',
      { id: january },
      { giftRevision: '1/true/true/45/10000' },
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('gift_changed');
    expect(await stateOf(january)).toBe('waiting');
  });

  it('refuses Ben an approval and keeps him able to add an offer by hand', async () => {
    expect((await ask('growthDraftApprove', 'ben', { id: january })).status).toBe(403);
    expect(await stateOf(january)).toBe('waiting');
    const byHand: OfferSaveRequest = {
      key: null,
      name: 'Ben’s spring offer',
      pageWords: 'Book a job over £90 and get one small job on us.',
      whatsappWords: 'Hi Handy, I’d like the spring offer',
      startDay: '2027-03-01',
      endDay: '2027-03-07',
      snow: false,
      gift: { ...CHRISTMAS_OFFER.gift, minQuotePence: 9_000 },
    };
    expect((await ask('deskOfferSave', 'ben', {}, byHand)).status).toBe(200);
    expect((await offersOf(seeded.first)).map((o) => o.name)).toContain('Ben’s spring offer');
  });

  it('is the live offer on its start day, with its snow, the gift copied and {minimum} filled, and the public offer read shows it', async () => {
    expect((await approve(january, 'owner')).status).toBe(200);
    expect(await stateOf(january)).toBe('approved');
    const added = (await offersOf(seeded.first)).find((o) => o.name === 'January fix list')!;
    expect(added).toMatchObject({
      pageWords: 'Book a job over £200 and get one small job on us.',
      snow: true,
      start: '2027-01-04T00:00:00.000Z',
      gift: { minQuotePence: 20_000, maxMinutes: 45, handymanPayBps: 10_000, firstTimeOnly: true },
    });
    // The previous release reads each stored offer with exactly these fields and hides every offer when
    // one carries another, so a token-bearing draft's approval adds none.
    const stored = await withBusiness(t.db, seeded.first, async (scope) => {
      const [row] = await scope.tx
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(
          and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, 'marketing.offers')),
        );
      return (row!.value as { offers: object[] }).offers;
    });
    for (const offer of stored)
      expect(Object.keys(offer).sort()).toEqual(
        [
          'end',
          'gift',
          'key',
          'name',
          'pageWords',
          'snow',
          'start',
          'whatsappWords',
          ...('endedAt' in offer ? ['endedAt'] : []),
        ].sort(),
      );
    expect((await publicOffer(seeded.first)).offer?.key).toBe('christmas-2026');
    clock = new Date('2027-01-04T09:00:00Z');
    expect((await publicOffer(seeded.first)).offer).toMatchObject({
      key: added.key,
      name: 'January fix list',
      minQuotePence: 20_000,
    });
    // The desk's current_offer words and the gift a quote reads come from the same live offer.
    const live = await withBusiness(t.db, seeded.first, (scope) => readLiveOffer(scope, clock));
    expect(live?.gift).toEqual({
      minQuotePence: 20_000,
      firstTimeOnly: true,
      excludeQuotedCategories: true,
      maxMinutes: 45,
      handymanPayBps: 10_000,
    });
    expect(offerDeskWords(live!)).toContain('first-time customers only');
  });

  it('copies the next draft’s gift from the last offer the founder approved, and one business’s never reaches another’s', async () => {
    clock = new Date('2026-12-08T10:00:00Z');
    const january = (await offersOf(seeded.first)).find((o) => o.name === 'January fix list')!;
    const changed: OfferSaveRequest = {
      key: january.key,
      name: january.name,
      pageWords: january.pageWords,
      whatsappWords: january.whatsappWords,
      startDay: '2027-01-04',
      endDay: '2027-01-10',
      snow: false,
      gift: { ...january.gift, minQuotePence: 15_000, firstTimeOnly: false },
    };
    expect((await ask('deskOfferSave', 'owner', {}, changed)).status).toBe(200);
    const february = await draftOffer(
      seeded.first,
      'february',
      fields('February offer', '2027-02-01', '2027-02-07'),
    );
    expect((await deskView('owner')).drafts[0]!.gift).toMatchObject({
      minQuotePence: 15_000,
      firstTimeOnly: false,
    });
    // Ben then edits the founder's January offer: that is not the founder's yes, so it is never copied.
    expect(
      (await ask('deskOfferSave', 'ben', {}, { ...changed, gift: { ...changed.gift, minQuotePence: 7_000 } }))
        .status,
    ).toBe(200);
    expect((await deskView('owner')).drafts[0]!.gift.minQuotePence).toBe(15_000);
    expect((await approve(february, 'owner')).status).toBe(200);
    expect((await offersOf(seeded.first)).find((o) => o.name === 'February offer')).toMatchObject({
      pageWords: 'Book a job over £150 and get one small job on us.',
      gift: { minQuotePence: 15_000, firstTimeOnly: false },
    });

    const other = await draftOffer(seeded.second, 'other', fields('Other offer', '2027-02-01', '2027-02-07'));
    const otherView = API_ROUTES.deskOffers.response.parse(
      await (await ask('deskOffers', 'ownerTwo')).json(),
    ) as DeskOffersView;
    expect(otherView.drafts).toHaveLength(1);
    expect(otherView.drafts[0]!.gift.minQuotePence).toBe(20_000);
    expect((await approve(other, 'owner')).status).toBe(404);
    expect(await offersOf(seeded.second)).toHaveLength(1);
  });

  it('keeps the filled minimum in words the founder left alone when the gift’s minimum later changes, and leaves edited words be', async () => {
    const february = (await offersOf(seeded.first)).find((o) => o.name === 'February offer')!;
    const request: OfferSaveRequest = {
      key: february.key,
      name: february.name,
      pageWords: february.pageWords,
      whatsappWords: february.whatsappWords,
      startDay: '2027-02-01',
      endDay: '2027-02-07',
      snow: false,
      gift: { ...february.gift, minQuotePence: 12_000 },
    };
    expect((await ask('deskOfferSave', 'owner', {}, request)).status).toBe(200);
    expect((await offersOf(seeded.first)).find((o) => o.key === february.key)!.pageWords).toBe(
      'Book a job over £120 and get one small job on us.',
    );
    // Words a person wrote by hand keep their own pound amounts when the gift's minimum changes.
    const byHand = (await offersOf(seeded.first)).find((o) => o.name === 'Ben’s spring offer')!;
    expect(byHand.pageWords).toContain('£90');
    const handRequest: OfferSaveRequest = {
      key: byHand.key,
      name: byHand.name,
      pageWords: byHand.pageWords,
      whatsappWords: byHand.whatsappWords,
      startDay: '2027-03-01',
      endDay: '2027-03-07',
      snow: false,
      gift: { ...byHand.gift, minQuotePence: 11_000 },
    };
    expect((await ask('deskOfferSave', 'owner', {}, handRequest)).status).toBe(200);
    expect((await offersOf(seeded.first)).find((o) => o.key === byHand.key)!.pageWords).toContain('£90');
    const reworded = {
      ...request,
      pageWords: 'Over £120 gets a job on us.',
      gift: { ...request.gift, minQuotePence: 13_000 },
    };
    expect((await ask('deskOfferSave', 'owner', {}, reworded)).status).toBe(200);
    expect((await offersOf(seeded.first)).find((o) => o.key === february.key)!.pageWords).toBe(
      'Over £120 gets a job on us.',
    );
  });

  it('does not rewrite a matching amount a person typed after a release that keeps no filled-words record replaced the words', async () => {
    const april = await draftOffer(seeded.first, 'april', fields('April offer', '2027-04-05', '2027-04-10'));
    expect((await approve(april, 'owner')).status).toBe(200);
    const added = (await offersOf(seeded.first)).find((o) => o.name === 'April offer')!;
    const amount = added.pageWords.match(/£\d+/)![0];
    // A rollback's writer replaces the field and leaves the record as it was.
    const typed = `Spend ${amount} or more and a small job is on us.`;
    await withBusiness(t.db, seeded.first, async (scope) =>
      setOffers(
        scope,
        {
          offers: (await readOffers(scope)).offers.map((o) =>
            o.key === added.key ? { ...o, pageWords: typed } : o,
          ),
        },
        systemActor('test'),
      ),
    );
    const request: OfferSaveRequest = {
      key: added.key,
      name: added.name,
      pageWords: typed,
      whatsappWords: added.whatsappWords,
      startDay: '2027-04-05',
      endDay: '2027-04-10',
      snow: false,
      gift: { ...added.gift, minQuotePence: added.gift.minQuotePence + 5_000 },
    };
    expect((await ask('deskOfferSave', 'owner', {}, request)).status).toBe(200);
    const after = (await offersOf(seeded.first)).find((o) => o.key === added.key)!;
    expect(after.pageWords).toBe(typed);
    expect(after.name).toBe('April offer');
  });

  it('rebinds the amount the code wrote when a release without the record changed only the gift', async () => {
    const may = await draftOffer(seeded.first, 'may', fields('May offer', '2027-05-03', '2027-05-09'));
    expect((await approve(may, 'owner')).status).toBe(200);
    const added = (await offersOf(seeded.first)).find((o) => o.name === 'May offer')!;
    const written = added.gift.minQuotePence;
    // A rollback's writer raises the gift and leaves the words as the code wrote them.
    await withBusiness(t.db, seeded.first, async (scope) =>
      setOffers(
        scope,
        {
          offers: (await readOffers(scope)).offers.map((o) =>
            o.key === added.key ? { ...o, gift: { ...o.gift, minQuotePence: written + 5_000 } } : o,
          ),
        },
        systemActor('test'),
      ),
    );
    const request: OfferSaveRequest = {
      key: added.key,
      name: added.name,
      pageWords: added.pageWords,
      whatsappWords: added.whatsappWords,
      startDay: '2027-05-03',
      endDay: '2027-05-09',
      snow: false,
      gift: { ...added.gift, minQuotePence: written + 7_500 },
    };
    expect((await ask('deskOfferSave', 'owner', {}, request)).status).toBe(200);
    const after = (await offersOf(seeded.first)).find((o) => o.key === added.key)!;
    expect(after.pageWords).toBe(`Book a job over £${(written + 7_500) / 100} and get one small job on us.`);
    expect(after.pageWords).not.toContain(`£${written / 100} `);
  });

  it('refuses a placeholder the code does not fill, at save and when a stored draft is approved as it is', async () => {
    for (const bad of ['{ minimum }', '{Minimum}', '{guarantee}', 'over {minimum', 'over minimum}']) {
      await expect(
        draftOffer(
          seeded.first,
          `bad-${bad}`,
          fields('Bad', '2027-06-01', '2027-06-02', { pageWords: `Book ${bad} and win.` }),
        ),
      ).rejects.toThrow(/placeholder|does not fill/);
    }
    const stored = await draftOffer(seeded.first, 'stored', fields('Stored', '2027-06-01', '2027-06-02'));
    // A draft saved before the placeholder check existed: written back through the one event path.
    await withBusiness(t.db, seeded.first, async (scope) => {
      await appendEvent(scope, {
        type: 'growth_draft.saved',
        actor: agentActor('handy'),
        subjectId: stored,
        payload: { kind: 'offer' },
        idempotencyKey: `legacy-${stored}`,
        occurredAt: clock,
      });
      await scope.tx
        .update(schema.growthDrafts)
        .set({
          fields: {
            ...fields('Stored', '2027-06-01', '2027-06-02'),
            whatsappWords: 'Hi Handy, the {guarantee} offer',
          },
        })
        .where(and(eq(schema.growthDrafts.businessId, scope.businessId), eq(schema.growthDrafts.id, stored)));
    });
    const res = await approve(stored, 'owner');
    expect(res.status).toBe(422);
    expect(await stateOf(stored)).toBe('waiting');
    await ask('growthDraftReject', 'owner', { id: stored }, { reason: 'Bad words.' });
  });

  it('refuses a draft that overlaps the live offer in the Offers page’s words, and leaves the started offer and the draft as they were', async () => {
    const before = await offersOf(seeded.first);
    const overlapping = await draftOffer(
      seeded.first,
      'overlap',
      fields('Mid December', '2026-12-10', '2026-12-12'),
    );
    const res = await approve(overlapping, 'owner');
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('overlap');
    expect(await stateOf(overlapping)).toBe('waiting');
    expect(await offersOf(seeded.first)).toEqual(before);
    const christmas = (await deskView('owner')).offers.find((o) => o.key === 'christmas-2026')!;
    expect(christmas).toMatchObject({
      status: 'live',
      termsFixed: true,
      endedAt: null,
      endDay: '2026-12-20',
    });
    await ask('growthDraftReject', 'owner', { id: overlapping }, { reason: 'Clashes with Christmas.' });
  });

  it('refuses to approve a draft into a full calendar as too many, and leaves the 24 offers and the draft as they were', async () => {
    await withBusiness(t.db, seeded.second, (scope) =>
      setOffers(
        scope,
        {
          offers: Array.from({ length: 24 }, (_, i) => ({
            ...CHRISTMAS_OFFER,
            key: `offer-${i + 1}`,
            name: `Offer ${i + 1}`,
            start: `2029-${String((i % 12) + 1).padStart(2, '0')}-${i < 12 ? '01' : '15'}T00:00:00.000Z`,
            end: `2029-${String((i % 12) + 1).padStart(2, '0')}-${i < 12 ? '05' : '20'}T23:59:59.999Z`,
          })),
        },
        systemActor('test'),
      ),
    );
    const before = await withBusiness(t.db, seeded.second, (scope) => readOffers(scope));
    const draft = await draftOffer(seeded.second, 'full', fields('Twenty fifth', '2030-01-01', '2030-01-03'));
    const res = await approve(draft, 'ownerTwo');
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, 'too_many']);
    expect(await stateOf(draft)).toBe('waiting');
    expect(await withBusiness(t.db, seeded.second, (scope) => readOffers(scope))).toEqual(before);
    expect(before.offers).toHaveLength(24);
  });

  it('refuses to approve a still-waiting draft changed to a start day that has gone, with no verdict and no new offer', async () => {
    const before = await offersOf(seeded.first);
    const draft = await draftOffer(seeded.first, 'went', fields('Gone day', '2027-06-01', '2027-06-05'));
    const shown = (await (await ask('growthDrafts', 'owner')).json()) as {
      waiting: { id: string; gift: Parameters<typeof offerGiftRevision>[0] }[];
    };
    const res = await ask(
      'growthDraftChange',
      'owner',
      { id: draft },
      {
        draft: { kind: 'offer', fields: fields('Gone day', '2026-12-01', '2026-12-03') },
        giftRevision: offerGiftRevision(shown.waiting.find((d) => d.id === draft)!.gift),
      },
    );
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([422, 'past_start']);
    expect(await stateOf(draft)).toBe('waiting');
    expect(await offersOf(seeded.first)).toEqual(before);
    await ask('growthDraftReject', 'owner', { id: draft }, { reason: 'Not needed.' });
  });

  it('refuses a draft that carries gift terms or a date range that ends before it starts', async () => {
    await expect(
      draftOffer(seeded.first, 'gifted', {
        ...fields('Gifted', '2027-05-01', '2027-05-07'),
        gift: { minQuotePence: 1, maxMinutes: 480 },
      }),
    ).rejects.toThrow(/Unrecognized key.*gift/);
    const res = await ask(
      'growthDraftChange',
      'owner',
      { id: january },
      { draft: { kind: 'offer', fields: {} } },
    );
    expect(res.status).toBe(400);
    await expect(
      draftOffer(seeded.first, 'backwards', fields('Backwards', '2027-05-07', '2027-05-01')),
    ).rejects.toThrow(/ends before it starts/);
  });

  it('drops a draft nobody answered by the end of its start day from the list, so it can no longer be approved', async () => {
    const late = await draftOffer(seeded.first, 'late', fields('Late offer', '2026-12-30', '2026-12-31'));
    clock = new Date('2026-12-31T00:30:00Z');
    expect((await approve(late, 'owner')).status).toBe(409);
    // The refusal rolls back the sweep's own write; the draft is off the list and the queue's clock closes it.
    expect((await deskView('owner')).drafts.map((d) => d.id)).not.toContain(late);
    expect((await offersOf(seeded.first)).some((o) => o.name === 'Late offer')).toBe(false);
  });
});

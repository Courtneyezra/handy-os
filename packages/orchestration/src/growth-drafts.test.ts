/**
 * Intent: HAO-1300's growth-drafts part. A draft waits for the founder with its reason; at most three
 * wait at once; one unanswered for 14 days lapses; each verdict goes on the decision record with skill
 * growth and its reason; the content checks run on the founder's edit too; and one business never
 * sees or answers another's drafts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentActor,
  CHRISTMAS_OFFER,
  DEFAULT_OFFERS,
  offerGiftRevision,
  partyActor,
  type GrowthDraftInput,
  type GrowthReason,
} from '@handy-os/contracts';
import { setOffers } from '@handy-os/quoting';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { eq } from 'drizzle-orm';
import { readGrowthDecisions } from '@handy-os/desk';
import {
  approveGrowthDraft,
  changeGrowthDraft,
  countWaitingGrowthDrafts,
  GrowthDraftRefusedError,
  growthOfferGift,
  lapseGrowthDraft,
  lapseGrowthDrafts,
  lapseListedGrowthDrafts,
  readWaitingGrowthDrafts,
  rejectGrowthDraft,
  saveGrowthDraft,
} from './growth-drafts';
import { readGrowth } from './growth-skill';
import { GROWTH_VERDICTS_READ } from '@handy-os/contracts';

const NOW = new Date('2026-12-08T07:00:00Z');
/** Publishing an offer is the API's (it is the Offers page's own save); these tests are about the record. */
/** An approval as the panel sends it: the gift it was shown is the one the code copies now. */
const approval = async (scope: Parameters<typeof growthOfferGift>[0]) => ({
  publishOffer: async () => {},
  giftRevision: offerGiftRevision(await growthOfferGift(scope)),
});
const DAY = 86_400_000;
let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const reason = (jobIds: string[]): GrowthReason => ({
  figures: [
    { source: 'paid_jobs_by_page', label: 'Paid jobs from the shelving page', value: jobIds.length, jobIds },
  ],
});

const offer = (name: string, patch: Record<string, unknown> = {}): GrowthDraftInput => ({
  kind: 'offer',
  fields: {
    name,
    pageWords: 'Book a job over {minimum} and get one small job on us.',
    whatsappWords: `Hi Handy, I would like the ${name} offer`,
    startDay: '2027-03-01',
    endDay: '2027-03-21',
    snow: false,
    ...patch,
  },
});

const page = (suburb = 'Beeston'): GrowthDraftInput => ({
  kind: 'page',
  fields: {
    pageKind: 'trade_suburb',
    trade: 'plumbing',
    city: 'Nottingham',
    suburb,
    title: `Plumbing repairs in ${suburb}`,
    metaDescription: 'Shelves put up straight and fixed to the wall, with {insuredAmount} cover.',
    intro: `We repair taps and pipes in ${suburb} homes, with the right fixings for the wall.`,
    benefits: ['Fixings chosen for your wall', 'A tidy finish', 'Covered by {guarantee}'],
    sections: [{ heading: 'How a visit goes', body: 'We measure, mark, fix and clear up.' }],
    faq: [
      { q: 'Do you bring fixings?', a: 'Yes, for the wall you have.' },
      { q: 'Can you do several shelves?', a: 'Yes, in one visit.' },
      { q: 'Who does the work?', a: 'A vetted handyman.' },
    ],
  },
});

const save = (business: SeededBusinesses['first'], draft: GrowthDraftInput, key: string, now = NOW) =>
  withBusiness(t.db, business, (scope) =>
    saveGrowthDraft(scope, {
      draft,
      reason: reason([business.jobId]),
      by: agentActor('handy'),
      now,
      idempotencyKey: key,
    }),
  );

const waiting = (business: SeededBusinesses['first'], now = NOW) =>
  withBusiness(t.db, business, (scope) => readWaitingGrowthDrafts(scope, now));

const clear = async (business: SeededBusinesses['first']) => {
  await withBusiness(t.db, business, (scope) =>
    lapseGrowthDrafts(scope, new Date(NOW.getTime() + 400 * DAY)),
  );
};

describe('the growth drafts', () => {
  // HAO-1300: an offer's words may speak only of the trades and places that have room on its dates.
  it('refuses an offer that names a trade or place outside the coverage it is saved with', async () => {
    const business = seeded.first;
    await clear(business);
    const narrow = {
      areas: [{ name: 'Nottingham', places: [] }],
      coversTrade: (trade: string) => trade === 'painting',
    };
    const withCoverage = (draft: GrowthDraftInput, key: string, coverage = narrow) =>
      withBusiness(t.db, business, (scope) =>
        saveGrowthDraft(scope, {
          draft,
          reason: reason([business.jobId]),
          by: agentActor('handy'),
          now: NOW,
          idempotencyKey: key,
          coverage,
        }),
      );
    await expect(
      withCoverage(
        offer('Plumbing spring', {
          pageWords: 'Book a plumbing job over {minimum} and get a small one on us.',
        }),
        'cov-a',
      ),
    ).rejects.toMatchObject({ refusal: 'content' });
    await expect(
      withCoverage(
        offer('Derby spring', {
          pageWords: 'Book a job over {minimum} for homes in Derby and get a small one on us.',
        }),
        'cov-b',
      ),
    ).rejects.toMatchObject({ refusal: 'content' });
    await expect(withCoverage(offer('Open spring'), 'cov-c')).resolves.toHaveProperty('id');
    await clear(business);
  });

  // HAO-1300: the founder's no stands when the same offer comes back under a new name.
  it('refuses an offer with a rejected offer’s words under a new name, and allows fresh words', async () => {
    const business = seeded.first;
    await clear(business);
    const first = await save(business, offer('Spring tidy'), 'rep-1');
    await withBusiness(t.db, business, (scope) =>
      rejectGrowthDraft(scope, first.id, 'Not now.', partyActor(business.parties.owner), NOW),
    );
    await expect(
      save(
        business,
        offer('Spring tidy', {
          name: 'Spring refresh',
          whatsappWords: 'Hi Handy, I would like the Spring tidy offer',
        }),
        'rep-2',
      ),
    ).rejects.toMatchObject({ refusal: 'content', problems: [{ check: 'repeats_rejected' }] });
    await expect(save(business, offer('Autumn jobs'), 'rep-3')).resolves.toHaveProperty('id');
    await clear(business);
  });

  it('keeps a draft with its reason and the job behind it, and refuses a fourth waiting draft', async () => {
    const business = seeded.first;
    await clear(business);
    await save(business, offer('One'), 'a');
    await save(business, offer('Two', { startDay: '2027-04-01', endDay: '2027-04-10' }), 'b');
    await save(business, page(), 'c');
    const [first] = await waiting(business);
    expect(first!.reason.figures[0]!.jobIds).toEqual([business.jobId]);
    await expect(save(business, offer('Four'), 'd')).rejects.toMatchObject({ refusal: 'too_many_waiting' });
    expect(await withBusiness(t.db, business, (s) => countWaitingGrowthDrafts(s, NOW))).toBe(3);
  });

  it('lapses a draft nobody answered for 14 days and frees its place', async () => {
    const business = seeded.first;
    const before = new Date(NOW.getTime() + 14 * DAY - 1);
    expect(await waiting(business, before)).toHaveLength(3);
    const later = new Date(NOW.getTime() + 14 * DAY);
    expect(await waiting(business, later)).toHaveLength(0);
    // A new draft is accepted once the old ones lapsed; the save itself records the lapses.
    await save(business, offer('Fresh'), 'e', later);
    const states = await withBusiness(t.db, business, (scope) =>
      scope.tx
        .select({ state: schema.growthDrafts.state })
        .from(schema.growthDrafts)
        .where(eq(schema.growthDrafts.businessId, scope.businessId)),
    );
    expect(states.filter((s) => s.state === 'lapsed').length).toBeGreaterThanOrEqual(3);
    const events = await t.admin<{ n: number }>(
      "select count(*)::int as n from events where business_id = $1 and type = 'growth_draft.lapsed'",
      [business.businessId],
    );
    expect(events[0]!.n).toBeGreaterThanOrEqual(3);
  });

  it('puts each verdict on the decision record with skill growth and its reason', async () => {
    const business = seeded.first;
    await clear(business);
    const founder = partyActor(business.parties.owner);
    const a = await save(business, offer('Approve me'), 'v1');
    const b = await save(
      business,
      offer('Change me', { startDay: '2027-05-01', endDay: '2027-05-10' }),
      'v2',
    );
    const c = await save(
      business,
      offer('Reject me', { startDay: '2027-06-01', endDay: '2027-06-10' }),
      'v3',
    );
    await withBusiness(t.db, business, async (scope) => {
      await approveGrowthDraft(scope, a.id, founder, NOW, await approval(scope));
      await changeGrowthDraft(
        scope,
        b.id,
        offer('Changed words', { startDay: '2027-05-01', endDay: '2027-05-10' }),
        founder,
        NOW,
        await approval(scope),
      );
      await rejectGrowthDraft(scope, c.id, 'Not a season we want to sell in.', founder, NOW);
    });
    const rows = await t.admin<{ id: string; state: string; edited: boolean }>(
      `select id, state, original_fields is not null as edited from growth_drafts
       where business_id = $1 and id = any($2)`,
      [business.businessId, [a.id, b.id, c.id]],
    );
    const by = new Map(rows.map((r) => [r.id, r]));
    expect(by.get(a.id)).toMatchObject({ state: 'approved', edited: false });
    expect(by.get(b.id)).toMatchObject({ state: 'changed', edited: true });
    expect(by.get(c.id)).toMatchObject({ state: 'rejected' });
    const record = await t.admin<{
      payload: { skill: string; state: string; decisionId: string };
      rationale: string;
    }>(
      `select e.payload, r.rationale from events e
       join decision_rationales r on r.business_id = e.business_id and r.id = (e.payload->>'decisionId')::uuid
       where e.business_id = $1 and e.type = 'growth_draft.decided' and e.subject_id = $2`,
      [business.businessId, c.id],
    );
    expect(record).toHaveLength(1);
    expect(record[0]!.payload).toMatchObject({ skill: 'growth', state: 'rejected' });
    expect(record[0]!.rationale).toBe('Not a season we want to sell in.');
    // The decision record's own reader returns all three verdicts with skill growth and their reasons.
    const read = (id: string) => withBusiness(t.db, business, (s) => readGrowthDecisions(s, id));
    expect(await read(a.id)).toMatchObject([
      { skill: 'growth', state: 'approved', rationale: 'Approved as the agent drafted it.' },
    ]);
    expect(await read(b.id)).toMatchObject([
      { skill: 'growth', state: 'changed', rationale: 'Approved after the founder changed it.' },
    ]);
    expect(await read(c.id)).toMatchObject([
      { skill: 'growth', state: 'rejected', rationale: 'Not a season we want to sell in.' },
    ]);
    // An answered draft cannot be answered again.
    await expect(
      withBusiness(t.db, business, (scope) => approveGrowthDraft(scope, c.id, founder, NOW)),
    ).rejects.toMatchObject({ refusal: 'not_waiting' });
  });

  it('checks the founder’s edit like any save, and leaves the draft waiting when it is refused', async () => {
    const business = seeded.first;
    await clear(business);
    const draft = await save(business, offer('Edit me'), 'x1');
    const err = await withBusiness(t.db, business, (scope) =>
      changeGrowthDraft(
        scope,
        draft.id,
        offer('Edit me', { pageWords: 'Save £25 on any job.' }),
        partyActor(business.parties.owner),
        NOW,
      ),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GrowthDraftRefusedError);
    expect((err as GrowthDraftRefusedError).problems.map((p) => p.check)).toEqual(['typed_figure']);
    expect(await waiting(business)).toHaveLength(1);
  });

  it('refuses a draft that breaks a content check at the first save', async () => {
    const business = seeded.first;
    await clear(business);
    for (const words of ['Our hourly rate is low.', 'Our AI picks your offer.']) {
      await expect(save(business, offer('Bad', { pageWords: words }), `bad-${words}`)).rejects.toMatchObject({
        refusal: 'content',
      });
    }
  });

  it('keeps one business’s drafts from the other', async () => {
    const [one, two] = [seeded.first, seeded.second];
    await clear(one);
    await clear(two);
    const mine = await save(one, offer('Only mine'), 'sep1');
    expect(await waiting(two)).toEqual([]);
    expect(await withBusiness(t.db, two, (s) => countWaitingGrowthDrafts(s, NOW))).toBe(0);
    await expect(
      withBusiness(t.db, two, (scope) =>
        approveGrowthDraft(scope, mine.id, partyActor(two.parties.owner), NOW),
      ),
    ).rejects.toMatchObject({ refusal: 'not_found' });
    // Three drafts in the first business leave the second its own three places.
    await save(one, offer('Second', { startDay: '2027-04-01', endDay: '2027-04-02' }), 'sep2');
    await save(one, offer('Third', { startDay: '2027-05-01', endDay: '2027-05-02' }), 'sep3');
    await save(two, offer('Theirs'), 'sep4');
    expect(await waiting(two)).toHaveLength(1);
    expect(await waiting(one)).toHaveLength(3);
  });

  it('is refused by the database when a row changes with no event', async () => {
    const business = seeded.first;
    await expect(
      withBusiness(t.db, business, (scope) =>
        scope.tx.insert(schema.growthDrafts).values({
          businessId: scope.businessId,
          kind: 'offer',
          fields: offer('No event').fields,
          reason: reason([]),
          createdAt: NOW,
          lapsesAt: new Date(NOW.getTime() + DAY),
        }),
      ),
    ).rejects.toThrow(/no event recorded for INSERT of growth_drafts/);
  });

  it('lapses a draft at its deadline from the queue, with no later write to carry it', async () => {
    const business = seeded.first;
    await clear(business);
    const draft = await save(business, offer('Alone'), 'q1');
    const [job] = await t.admin<{ run_at: Date; payload: { draftId: string } }>(
      "select run_at, payload from queue.jobs where business_id = $1 and type = 'growth.draft_lapse' and payload->>'draftId' = $2",
      [business.businessId, draft.id],
    );
    expect(job!.run_at.getTime()).toBe(NOW.getTime() + 14 * DAY);
    const at = (ms: number) => new Date(NOW.getTime() + ms);
    expect(await withBusiness(t.db, business, (s) => lapseGrowthDraft(s, draft.id, at(14 * DAY - 1)))).toBe(
      'unchanged',
    );
    expect(await withBusiness(t.db, business, (s) => lapseGrowthDraft(s, draft.id, at(14 * DAY)))).toBe(
      'lapsed',
    );
    // Run again, as the queue may deliver twice: nothing changes and one event stands.
    expect(await withBusiness(t.db, business, (s) => lapseGrowthDraft(s, draft.id, at(15 * DAY)))).toBe(
      'unchanged',
    );
    const rows = await t.admin<{ state: string; n: number }>(
      `select g.state, (select count(*)::int from events e where e.business_id = g.business_id
         and e.type = 'growth_draft.lapsed' and e.subject_id = g.id) as n
       from growth_drafts g where g.business_id = $1 and g.id = $2`,
      [business.businessId, draft.id],
    );
    expect(rows).toEqual([{ state: 'lapsed', n: 1 }]);
  });

  it('skips a draft the clock lapsed after the sweep listed it, instead of failing the request', async () => {
    const business = seeded.first;
    await clear(business);
    const old = await save(business, offer('Old one'), 'race1');
    const due = new Date(NOW.getTime() + 14 * DAY);
    // The sweep listed the draft as due; before it writes, the queue's clock commits the lapse.
    expect(await withBusiness(t.db, business, (s) => lapseGrowthDraft(s, old.id, due))).toBe('lapsed');
    expect(await withBusiness(t.db, business, (s) => lapseListedGrowthDrafts(s, [old.id], due))).toBe(0);
    const fresh = await save(business, offer('New one'), 'race2', due);
    expect(fresh.id).toBeTruthy();
    await expect(
      withBusiness(t.db, business, (s) =>
        approveGrowthDraft(s, old.id, partyActor(business.parties.owner), due),
      ),
    ).rejects.toMatchObject({ refusal: 'not_waiting' });
    const [row] = await t.admin<{ n: number }>(
      "select count(*)::int as n from events where business_id = $1 and type = 'growth_draft.lapsed' and subject_id = $2",
      [business.businessId, old.id],
    );
    expect(row!.n).toBe(1);
  });

  it('stores a backing job id in lower case whatever its spelling, so it opens and erasure finds it', async () => {
    const business = seeded.first;
    await clear(business);
    const saved = await withBusiness(t.db, business, (scope) =>
      saveGrowthDraft(scope, {
        draft: offer('Upper case ids'),
        // The raw spelling goes straight in: normalising it is the service's job.
        reason: {
          figures: [
            {
              source: 'paid_jobs_by_page',
              label: 'Paid jobs',
              value: 1,
              jobIds: [business.jobId.toUpperCase()],
            },
          ],
        },
        by: agentActor('handy'),
        now: NOW,
        idempotencyKey: 'upper',
      }),
    );
    const [row] = await t.admin<{ ids: string[] }>(
      "select array(select jsonb_array_elements_text(f->'jobIds')) as ids from growth_drafts g, jsonb_array_elements(g.reason->'figures') f where g.business_id = $1 and g.id = $2",
      [business.businessId, saved.id],
    );
    expect(row!.ids).toEqual([business.jobId.toLowerCase()]);
  });

  it('refuses a figure that counts more jobs than it lists, and an offer promising a place the business does not cover', async () => {
    const business = seeded.first;
    await clear(business);
    await expect(
      withBusiness(t.db, business, (scope) =>
        saveGrowthDraft(scope, {
          draft: offer('Short list'),
          reason: {
            figures: [
              { source: 'paid_jobs_by_page', label: 'Paid jobs', value: 2, jobIds: [business.jobId] },
            ],
          },
          by: agentActor('handy'),
          now: NOW,
          idempotencyKey: 'short',
        }),
      ),
    ).rejects.toThrow();
    await expect(
      save(business, offer('Leeds only', { pageWords: 'Only in Leeds, over {minimum}.' }), 'leeds'),
    ).rejects.toMatchObject({ refusal: 'content' });
    const saved = await save(business, offer('Everywhere'), 'everywhere');
    await expect(
      withBusiness(t.db, business, (s) =>
        changeGrowthDraft(
          s,
          saved.id,
          offer('Everywhere', { pageWords: 'Available in Leeds only, over {minimum}.' }),
          partyActor(business.parties.owner),
          NOW,
        ),
      ),
    ).rejects.toMatchObject({ refusal: 'content' });
  });

  it('does not lapse a draft the founder already answered', async () => {
    const business = seeded.first;
    await clear(business);
    const draft = await save(business, offer('Answered first'), 'q2');
    await withBusiness(t.db, business, async (s) =>
      approveGrowthDraft(s, draft.id, partyActor(business.parties.owner), NOW, await approval(s)),
    );
    expect(
      await withBusiness(t.db, business, (s) =>
        lapseGrowthDraft(s, draft.id, new Date(NOW.getTime() + 20 * DAY)),
      ),
    ).toBe('unchanged');
  });

  it('refuses a city that is a whole query, a suburb of another area, a job of another business and an impossible day', async () => {
    const business = seeded.first;
    await clear(business);
    const city = (patch: Record<string, unknown>) => {
      const draft = page();
      return { ...draft, fields: { ...draft.fields, ...patch } } as GrowthDraftInput;
    };
    for (const [bad, check] of [
      [city({ city: 'Nottingham and Leeds', suburb: null, pageKind: 'trade_city' }), 'place_not_covered'],
      [city({ suburb: 'Beeston AI' }), 'place_not_covered'],
      [city({ suburb: 'Mickleover' }), 'place_not_covered'],
      [offer('Leap', { startDay: '2027-02-30', endDay: '2027-03-01' }), 'shape'],
    ] as const)
      await expect(save(business, bad, `bad-${check}-${JSON.stringify(bad).length}`)).rejects.toMatchObject({
        refusal: 'content',
        problems: expect.arrayContaining([expect.objectContaining({ check })]),
      });
    await expect(
      withBusiness(t.db, business, (scope) =>
        saveGrowthDraft(scope, {
          draft: offer('Foreign job'),
          reason: reason([seeded.second.jobId]),
          by: agentActor('handy'),
          now: NOW,
          idempotencyKey: 'foreign',
        }),
      ),
    ).rejects.toMatchObject({ refusal: 'content' });
  });

  it('covers a trade for the business whose cleared handymen hold it, and not for the other', async () => {
    await clear(seeded.first);
    await clear(seeded.second);
    await withBusiness(t.db, seeded.second, async (scope) => {
      const [profile] = await scope.tx
        .update(schema.contractorProfiles)
        .set({ skills: ['shelving'] })
        .where(eq(schema.contractorProfiles.businessId, scope.businessId))
        .returning({ id: schema.contractorProfiles.id, partyId: schema.contractorProfiles.partyId });
      await appendEvent(scope, {
        type: 'contractor.profile_set',
        actor: agentActor('handy'),
        subjectId: profile!.id,
        payload: { partyId: profile!.partyId },
        idempotencyKey: 'test:skills-shelving',
      });
    });
    const base = page();
    const shelving = {
      ...base,
      fields: {
        ...base.fields,
        trade: 'shelving',
        title: 'Shelves put up in Beeston',
        intro: 'We put up shelves in Beeston homes, with the right fixings for the wall.',
      },
    } as GrowthDraftInput;
    await expect(save(seeded.first, shelving, 'cov1')).rejects.toMatchObject({
      problems: [{ check: 'trade_not_covered' }],
    });
    await save(seeded.second, shelving, 'cov2');
    await expect(save(seeded.second, page(), 'cov3')).rejects.toMatchObject({
      refusal: 'content',
      problems: expect.arrayContaining([expect.objectContaining({ check: 'trade_not_covered' })]),
    });
    await save(seeded.first, page(), 'cov4');
  });
});

describe('an offer draft’s gift and deadline', () => {
  it('takes its gift from the welcome gift when no offer was approved, and lapses at the end of its start day when that is sooner than 14 days', async () => {
    const business = seeded.second;
    const soon = await withBusiness(t.db, business, (scope) =>
      saveGrowthDraft(scope, {
        draft: offer('Soon', { startDay: '2026-12-10', endDay: '2026-12-12' }),
        reason: reason([business.jobId]),
        by: agentActor('handy'),
        now: NOW,
        idempotencyKey: 'soon',
      }),
    );
    const [row] = await t.admin<{ lapses_at: Date }>('select lapses_at from growth_drafts where id = $1', [
      soon.id,
    ]);
    expect(row!.lapses_at.toISOString()).toBe('2026-12-11T00:00:00.000Z');
    const view = await withBusiness(t.db, business, (scope) => readWaitingGrowthDrafts(scope, NOW));
    expect(view.find((d) => d.id === soon.id)!.gift).toEqual({
      minQuotePence: 20_000,
      firstTimeOnly: true,
      excludeQuotedCategories: true,
      maxMinutes: 45,
      handymanPayBps: 10_000,
    });
  });

  it('refuses an offer that starts on a day that has gone', async () => {
    const business = seeded.second;
    await expect(
      withBusiness(t.db, business, (scope) =>
        saveGrowthDraft(scope, {
          draft: offer('Gone', { startDay: '2026-12-07', endDay: '2026-12-12' }),
          reason: reason([business.jobId]),
          by: agentActor('handy'),
          now: NOW,
          idempotencyKey: 'gone',
        }),
      ),
    ).rejects.toMatchObject({ refusal: 'content', problems: [{ check: 'dates' }] });
  });

  it('records no verdict when the Offers save refuses the offer', async () => {
    const business = seeded.second;
    const saved = await withBusiness(t.db, business, (scope) =>
      saveGrowthDraft(scope, {
        draft: offer('Refused', { startDay: '2026-12-20', endDay: '2026-12-22' }),
        reason: reason([business.jobId]),
        by: agentActor('handy'),
        now: NOW,
        idempotencyKey: 'refused',
      }),
    );
    const boom = new Error('overlap');
    await expect(
      withBusiness(t.db, business, async (scope) =>
        approveGrowthDraft(scope, saved.id, partyActor(business.parties.owner), NOW, {
          publishOffer: async () => {
            throw boom;
          },
          giftRevision: offerGiftRevision(await growthOfferGift(scope)),
        }),
      ),
    ).rejects.toBe(boom);
    const [row] = await t.admin<{ state: string }>('select state from growth_drafts where id = $1', [
      saved.id,
    ]);
    expect(row!.state).toBe('waiting');
  });
});

describe('an approval of the gift the founder saw', () => {
  it('is refused with no verdict when the gift is no longer the one shown, and when none was named', async () => {
    const business = seeded.second;
    await clear(business);
    const saved = await withBusiness(t.db, business, (scope) =>
      saveGrowthDraft(scope, {
        draft: offer('Stale gift', { startDay: '2027-08-02', endDay: '2027-08-05' }),
        reason: reason([business.jobId]),
        by: agentActor('handy'),
        now: NOW,
        idempotencyKey: 'stale-gift',
      }),
    );
    const owner = partyActor(business.parties.owner);
    for (const giftRevision of ['1/true/true/45/10000', undefined])
      await expect(
        withBusiness(t.db, business, (scope) =>
          approveGrowthDraft(scope, saved.id, owner, NOW, { publishOffer: async () => {}, giftRevision }),
        ),
      ).rejects.toMatchObject({ refusal: 'gift_changed' });
    const [row] = await t.admin<{ state: string }>('select state from growth_drafts where id = $1', [
      saved.id,
    ]);
    expect(row!.state).toBe('waiting');
  });
});

describe('the gift an offer draft copies', () => {
  const FOUNDER = ' (saved by the founder)';
  const gift = (minQuotePence: number) => ({
    minQuotePence,
    firstTimeOnly: false,
    excludeQuotedCategories: true,
    maxMinutes: 45,
    handymanPayBps: 10_000,
  });

  it('counts only a version saved by the founder that adds an offer or changes a gift against the list before it', async () => {
    const business = seeded.first;
    const ben = partyActor(business.parties.operator);
    const owner = partyActor(business.parties.owner);
    const read = () => withBusiness(t.db, business, (scope) => growthOfferGift(scope));
    const save = (offers: unknown, by: ReturnType<typeof partyActor>, reason: string, at: Date) =>
      withBusiness(t.db, business, (scope) => setOffers(scope, { offers }, by, reason, at));
    const offerOf = (key: string, minQuotePence: number, day: number) => ({
      ...CHRISTMAS_OFFER,
      key,
      name: key,
      start: `2027-0${day}-01T00:00:00.000Z`,
      end: `2027-0${day}-05T23:59:59.999Z`,
      gift: gift(minQuotePence),
    });
    // The founder's first save only carries the default offers forward: no yes, so the welcome gift stands.
    await save(DEFAULT_OFFERS.offers, owner, `Defaults${FOUNDER}`, NOW);
    expect((await read()).minQuotePence).toBe(20_000);
    // An end-now style edit by the founder changes no gift.
    await save(
      [{ ...DEFAULT_OFFERS.offers[0]!, endedAt: NOW.toISOString() }, DEFAULT_OFFERS.offers[1]!],
      owner,
      'Christmas offer ended early',
      NOW,
    );
    expect((await read()).minQuotePence).toBe(20_000);
    // Ben's offer is not a yes; the founder's is, and Ben's later edit of it does not move it.
    const withBen = [...DEFAULT_OFFERS.offers, offerOf('ben', 9_000, 3)];
    await save(withBen, ben, 'ben added', NOW);
    expect((await read()).minQuotePence).toBe(20_000);
    const withFounder = [...withBen, offerOf('founder', 15_000, 5)];
    await save(withFounder, owner, `founder added${FOUNDER}`, NOW);
    expect((await read()).minQuotePence).toBe(15_000);
    await save(
      withFounder.map((o) => (o.key === 'founder' ? { ...o, gift: gift(7_000) } : o)),
      ben,
      'ben changed',
      NOW,
    );
    expect((await read()).minQuotePence).toBe(15_000);
    // A founder's save from before the marker existed has no suffix: the owner's grant at that moment counts.
    await save(
      [...withFounder, offerOf('legacy', 12_000, 7)],
      owner,
      'founder added before the marker',
      new Date(Date.now() + 60_000),
    );
    expect((await read()).minQuotePence).toBe(12_000);
  });
  // HAO-1300: the plan's read holds the founder's latest twenty verdicts, newest first, each with its reason.
  it('reads the newest twenty verdicts in order, each with a plain cause and never the founder’s words', async () => {
    const business = seeded.second;
    const founder = partyActor(business.parties.owner);
    // The plan asks for the latest twenty: pinned here on its own, so a changed constant breaks this case.
    const asked = 20;
    const total = 22;
    const day = (n: number) => `2027-03-${String(n).padStart(2, '0')}`;
    for (let n = 1; n <= total; n++) {
      const draft = await save(
        business,
        offer(`Offer ${String.fromCharCode(64 + n)}`, {
          pageWords: `Book a job over {minimum} and get small job number ${String.fromCharCode(64 + n)} on us.`,
          startDay: day(n),
          endDay: day(n),
        }),
        `twenty-${n}`,
      );
      const note =
        n % 2
          ? 'Too like the last one. Mrs Okafor at 14 Elm Road said so'
          : 'Wrong tone. It sounds pushy to Mrs Okafor';
      await withBusiness(t.db, business, (scope) =>
        rejectGrowthDraft(scope, draft.id, note, founder, new Date(NOW.getTime() + n * 3600_000)),
      );
    }
    const read = await withBusiness(t.db, business, (scope) =>
      readGrowth(scope, new Date(NOW.getTime() + 2 * DAY)),
    );
    expect(GROWTH_VERDICTS_READ).toBe(asked);
    expect(read.verdicts).toHaveLength(asked);
    // Newest first: the twenty-second down to the third, so the two oldest are the ones left out.
    read.verdicts.forEach((verdict, k) => {
      const n = total - k;
      expect(verdict.reason, `verdict ${k}`).toContain(`for ${day(n)} to ${day(n)}`);
      expect(verdict.reason, `verdict ${k}`).toMatch(
        n % 2 ? /it was too like another one$/ : /the wording was not right$/,
      );
    });
    expect(JSON.stringify(read.verdicts)).not.toMatch(/Okafor|Elm Road|pushy/);
    await clear(business);
  });
});

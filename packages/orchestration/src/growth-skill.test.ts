/**
 * Intent: HAO-1300's growth-skill part. The weekly run drafts only while `growth.drafting` is on; code
 * chooses the trade, place and dates (the drafter only words them) and drafts nothing where the diary
 * is full or the founder said no; `read_growth` returns figures and job ids and never a customer's
 * words; and one business's figures, switch and drafts never reach another's.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  GROWTH_TRADE_JOBS,
  partyActor,
  systemActor,
  type GrowthDrafter,
  type GrowthRead,
  type GrowthOfferBrief,
  type GrowthPageBrief,
  type PageDraftFields,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { readOffers } from '@handy-os/desk';
import { setOffers } from '@handy-os/quoting';
import {
  addDays,
  blockDate,
  capacityOverDays,
  recordImportedBooking,
  setStandingDay,
  ukDay,
} from '@handy-os/scheduling';
import { and, eq, ne } from 'drizzle-orm';
import {
  growthDraftingOn,
  lapseGrowthDrafts,
  pageFigures,
  causeOf,
  readGrowth,
  verdictLine,
  rejectGrowthDraft,
  runGrowthWeek,
  setGrowthDrafting,
  readWaitingGrowthDrafts,
} from './index';
import { setContractorProfile } from './profiles';
import { addTestJob, TEST_CENTRE } from './testing';

/** A Monday, the day the weekly run wakes. */
const MONDAY = new Date('2026-12-14T07:00:00Z');
const DAY = 86_400_000;
const founder = (business: SeededBusinesses['first']) => partyActor(business.parties.owner);

let t: TestDatabase;
let seeded: SeededBusinesses;
/** Drafts the seed itself holds (an approved page), which no case here made. */
const seededDrafts = new Set<string>();

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  for (const business of [seeded.first, seeded.second]) {
    await giveRoom(business, MONDAY);
    await withBusiness(t.db, business, async (scope) => {
      await setOffers(scope, { offers: [] }, systemActor('test'));
      // The seed's own waiting draft lapses, so each test starts from none.
      await lapseGrowthDrafts(scope, new Date(MONDAY.getTime() + 400 * DAY));
      const held = await scope.tx
        .select({ id: schema.growthDrafts.id })
        .from(schema.growthDrafts)
        .where(eq(schema.growthDrafts.businessId, scope.businessId));
      for (const row of held) seededDrafts.add(row.id);
    });
  }
});
afterAll(() => t.close());
// Each case starts with no draft waiting, so none leans on what an earlier one left.
beforeEach(async () => {
  for (const business of [seeded.first, seeded.second])
    await withBusiness(t.db, business, (scope) =>
      lapseGrowthDrafts(scope, new Date(MONDAY.getTime() + 900 * DAY)),
    );
});

/** Weekdays in the diary, vouched at `at`: a standing day lapses unless its handyman vouches again. */
const giveRoom = (business: SeededBusinesses['first'], at: Date, hours = ['09:00', '18:00'] as const) =>
  withBusiness(t.db, business, async (scope) => {
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        {
          partyId: business.parties.contractor,
          dayOfWeek,
          startTime: hours[0],
          endTime: hours[1],
          isActive: true,
          by: partyActor(business.parties.owner),
        },
        at,
      );
  });

const inFirst = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);

const pageWords = (brief: GrowthPageBrief) => ({ lead: [brief.jobs[0]!] });

/** A drafter that words what code chose and counts how often it was asked. */
const SEASONS = [
  'frosty',
  'misty',
  'breezy',
  'sunny',
  'windy',
  'rainy',
  'stormy',
  'golden',
  'crisp',
  'balmy',
  'snowy',
  'foggy',
  'cloudy',
  'chilly',
  'mellow',
  'bright',
  'damp',
  'dry',
  'warm',
  'cool',
  'leafy',
  'blossom',
  'harvest',
  'ember',
  'amber',
  'silver',
  'copper',
  'velvet',
  'hazel',
  'maple',
];
let seasonN = 0;

/**
 * A drafter that words what code chose. Each one names a different offer unless told which season or
 * name, since the founder's no on an offer stands for good and a case must not inherit another's.
 */
function scripted(patch: { lead?: string[]; offerName?: string; season?: string } = {}) {
  const season = patch.season ?? SEASONS[seasonN++ % SEASONS.length]!;
  const calls = { page: [] as GrowthPageBrief[], offer: [] as GrowthOfferBrief[] };
  const drafter: GrowthDrafter = {
    draftPage: async (brief) => {
      calls.page.push(brief);
      return patch.lead ? { lead: patch.lead } : pageWords(brief);
    },
    draftOffer: async (brief) => {
      calls.offer.push(brief);
      return { name: patch.offerName ?? `${season} catch-up jobs` };
    },
  };
  return { drafter, calls };
}

const run = (business: SeededBusinesses['first'], drafter: GrowthDrafter, now = MONDAY, runOn = ukDay(now)) =>
  runGrowthWeek(t.db, business, { now, runOn, drafter });

/** A run `days` after the first Monday, with the diary vouched that day. */
const vouched = new Set<string>();
async function weekOn(
  business: SeededBusinesses['first'],
  drafter: GrowthDrafter,
  days: number,
  runOn?: string,
) {
  const now = new Date(MONDAY.getTime() + days * DAY);
  // Once per business and day: a second vouch at the same instant is the same event.
  if (!vouched.has(`${business.businessId}:${days}`)) {
    vouched.add(`${business.businessId}:${days}`);
    await giveRoom(business, now);
  }
  return run(business, drafter, now, runOn ?? ukDay(now));
}

/** The trades the business's seeded handyman holds, set for a case that needs a trade the seed does not give. */
const giveSkills = (business: SeededBusinesses['first'], skills: string[], at: Date) =>
  withBusiness(t.db, business, (scope) =>
    setContractorProfile(
      scope,
      {
        partyId: business.parties.contractor,
        skills,
        base: TEST_CENTRE,
        radiusMiles: 10,
        by: systemActor('test'),
      },
      at,
    ),
  );

const switchOn = (business: SeededBusinesses['first'], on = true) =>
  withBusiness(t.db, business, (scope) => setGrowthDrafting(scope, on, founder(business), MONDAY));

/** Drafts that count: a lapsed one is the seed's, closed before the run. */
const draftRows = (business: SeededBusinesses['first']) =>
  withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({
        id: schema.growthDrafts.id,
        kind: schema.growthDrafts.kind,
        state: schema.growthDrafts.state,
      })
      .from(schema.growthDrafts)
      .where(
        and(eq(schema.growthDrafts.businessId, scope.businessId), ne(schema.growthDrafts.state, 'lapsed')),
      ),
  ).then((rows) => rows.filter((row) => !seededDrafts.has(row.id)));

/** A job paid at `at`, tagged with the touch and offer it came from. */
async function paidJob(
  business: SeededBusinesses['first'],
  at: Date,
  tags: { page?: string; campaign?: string; version?: string; offerKey?: string },
) {
  const jobId = randomUUID();
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: business.businessId,
      objectiveId: business.objectiveId,
      customerPartyId: business.parties.customer,
      propertyId: business.propertyId,
      stage: 'closed',
      firstTouch: {
        via: 'form',
        ...(tags.page ? { page: tags.page } : {}),
        ...(tags.campaign ? { campaign: tags.campaign } : {}),
        ...(tags.version ? { version: tags.version } : {}),
      },
      ...(tags.offerKey ? { offerKey: tags.offerKey } : {}),
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: { objectiveId: business.objectiveId, stage: 'closed' },
      idempotencyKey: `test:growth:job:${jobId}`,
    });
    await appendEvent(scope, {
      type: 'invoice.paid',
      actor: systemActor('test'),
      subjectId: randomUUID(),
      payload: {},
      idempotencyKey: `test:growth:paid:${jobId}`,
      occurredAt: at,
      jobId,
    });
  });
  return jobId;
}

describe('the growth skill’s weekly run', () => {
  it('drafts nothing and asks the drafter nothing while growth.drafting is off, and drafts once it is on', async () => {
    const { drafter, calls } = scripted();
    expect(await inFirst(growthDraftingOn)).toBe(false);
    expect(await run(seeded.first, drafter)).toEqual({
      status: 'off',
      drafted: [],
      improve: [],
      skipped: [],
    });
    expect(calls.page).toHaveLength(0);
    expect(calls.offer).toHaveLength(0);
    expect(await draftRows(seeded.first)).toEqual([]);

    await switchOn(seeded.first);
    const week = await run(seeded.first, drafter);
    expect(week.status).toBe('ran');
    expect(week.drafted.map((d) => d.kind)).toEqual(['page', 'offer']);
    expect(calls.page[0]).toMatchObject({ trade: 'plumbing', city: 'Derby' });
    expect(calls.offer[0]).toMatchObject({ startDay: '2026-12-21', endDay: '2027-01-03' });
    const waiting = await inFirst((scope) => readWaitingGrowthDrafts(scope, MONDAY));
    expect(waiting.map((d) => d.kind)).toEqual(['page', 'offer']);
    // Each figure that chose a draft is there with the room that allowed it.
    expect(waiting[0]!.reason.figures.map((f) => f.source)).toContain('diary_room');
  });

  it('keeps the switch in the one settings writer, with its history', async () => {
    const rows = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ value: schema.settingVersions.value, changedBy: schema.settingVersions.changedBy })
        .from(schema.settingVersions)
        .where(eq(schema.settingVersions.key, 'growth.drafting')),
    );
    expect(rows).toContainEqual({ value: true, changedBy: `party:${seeded.first.parties.owner}` });
  });

  it('never drafts what the founder rejected, and no word of their note reaches the models or the read', async () => {
    const business = seeded.first;
    await switchOn(business);
    const first = await weekOn(business, scripted().drafter, 7);
    const pageDraft = first.drafted.find((d) => d.kind === 'page')!;
    const turnedDownTrade = (await draftRows(business)).find((d) => d.id === pageDraft.id)!;
    expect(turnedDownTrade.state).toBe('waiting');
    const note = 'Too like the Derby page. Ring 07700 900123 and ask Mrs Okafor at 14 Elm Road';
    await withBusiness(t.db, business, (scope) =>
      rejectGrowthDraft(scope, pageDraft.id, note, founder(business), new Date(MONDAY.getTime() + 7 * DAY)),
    );
    const { drafter, calls } = scripted();
    const week = await weekOn(business, drafter, 14);
    // The drafter is sent one other eligible page, never the one turned down.
    expect(calls.page).toHaveLength(1);
    expect(week.drafted.map((d) => d.kind)).toContain('page');
    const brief = JSON.stringify(calls.page[0]);
    const rejected = await t.admin<{ fields: { trade: string; city: string } }>(
      `select fields from growth_drafts where business_id = $1 and id = $2`,
      [business.businessId, pageDraft.id],
    );
    expect(`${calls.page[0]!.trade}/${calls.page[0]!.city}`).not.toBe(
      `${rejected[0]!.fields.trade}/${rejected[0]!.fields.city}`,
    );
    // The founder's words reach neither the brief nor the read: only a line code builds from the draft.
    const read = await inFirst((scope) => readGrowth(scope, new Date(MONDAY.getTime() + 14 * DAY)));
    for (const word of ['Okafor', 'Elm Road', '07700', 'Too like'])
      expect(brief + JSON.stringify(read), word).not.toContain(word);
    expect(calls.page[0]!.turnedDown).toEqual([
      `The founder turned down the page for ${rejected[0]!.fields.trade} in ${rejected[0]!.fields.city}: it was too like another one`,
    ]);
    expect(read.verdicts[0]).toMatchObject({
      state: 'rejected',
      subject: { trade: rejected[0]!.fields.trade, city: rejected[0]!.fields.city },
    });
  });

  it('holds off a new offer for four weeks after the founder turned one down, and never drafts that name again', async () => {
    const business = seeded.first;
    await switchOn(business);
    const rejectedAt = new Date(MONDAY.getTime() + 28 * DAY);
    // The week's own offer, so this case needs nothing an earlier one left.
    const week = await weekOn(business, scripted({ season: 'frosty' }).drafter, 28);
    const offerDraft = week.drafted.find((d) => d.kind === 'offer')!;
    await withBusiness(t.db, business, (scope) =>
      rejectGrowthDraft(scope, offerDraft.id, 'Not before spring', founder(business), rejectedAt),
    );
    const early = scripted();
    await weekOn(business, early.drafter, 42);
    expect(early.calls.offer).toHaveLength(0);

    const again0 = scripted({ season: 'frosty' });
    const refused = await weekOn(business, again0.drafter, 63);
    expect(again0.calls.offer).toHaveLength(1);
    expect(refused.drafted.filter((d) => d.kind === 'offer')).toEqual([]);
    expect(refused.skipped.join(' ')).toMatch(/offer: the drafter repeated an earlier offer/);

    const fresh = scripted({ offerName: 'Spring catch-up jobs' });
    const again = await weekOn(business, fresh.drafter, 63, '2030-04-01');
    expect(again.drafted.map((d) => d.kind)).toContain('offer');
    // The same wake delivered again, after its offer is no longer waiting, still drafts no second offer.
    await withBusiness(t.db, business, (scope) =>
      rejectGrowthDraft(
        scope,
        again.drafted.find((d) => d.kind === 'offer')!.id,
        'No',
        founder(business),
        new Date(MONDAY.getTime() + 63 * DAY),
      ),
    );
    const replay = scripted({ offerName: 'Another spring offer' });
    const replayed = await weekOn(business, replay.drafter, 63, '2030-04-01');
    expect(replay.calls.offer).toHaveLength(0);
    expect(replayed.skipped.join(' ')).toMatch(/offer: already drafted this week/);
  });

  it('composes a page from the trade’s reviewed work only, and saves none when the drafter chose none of it', async () => {
    const business = seeded.second;
    await switchOn(business);
    // Ordinary descriptions of work the trade does not cover are not work the page may promise.
    const stray = await run(
      business,
      scripted({ lead: ['We fix leaky taps in Derby homes', 'We replace broken sockets'] }).drafter,
    );
    expect(stray.drafted.filter((d) => d.kind === 'page')).toEqual([]);
    expect(stray.skipped.join(' ')).toMatch(/page: the drafter chose none of the work the trade covers/);
    expect((await draftRows(business)).filter((d) => d.kind === 'page')).toEqual([]);
  });

  it('drafts no offer when the diary is full on the offer’s own dates, though room stands before and after them', async () => {
    const business = seeded.second;
    await switchOn(business);
    const monday = new Date(MONDAY.getTime() + 70 * DAY);
    await giveRoom(business, monday);
    await withBusiness(t.db, business, async (scope) => {
      // The offer runs from the seventh day for fourteen; the days either side stay free.
      for (let n = 7; n < 21; n++)
        await blockDate(scope, { day: addDays(ukDay(monday), n), by: systemActor('test') }, monday);
    });
    const { drafter, calls } = scripted();
    const week = await run(business, drafter, monday);
    expect(calls.page).toHaveLength(1);
    expect(calls.offer).toHaveLength(0);
    expect(week.skipped.join(' ')).toMatch(/offer: no handyman has room on the offer’s dates/);
  });

  it('keeps an offer’s typed name out of the read and the prompt, and still counts its paid jobs and shows its name on the Offers screen', async () => {
    const business = seeded.first;
    await switchOn(business);
    // What the founder's editor accepts: free text up to sixty characters, here with a person's contact line.
    const name = 'Ring Ann Test on 07700 900123 re the leak';
    await withBusiness(t.db, business, (scope) =>
      setOffers(
        scope,
        {
          offers: [
            {
              key: 'long-name',
              name,
              pageWords: 'Book a job over {minimum} and get one small job on us.',
              whatsappWords: 'Hi Handy, the long offer',
              start: '2027-03-01T00:00:00.000Z',
              end: '2027-03-14T23:59:00.000Z',
              snow: false,
              gift: {
                minQuotePence: 10_000,
                firstTimeOnly: false,
                excludeQuotedCategories: true,
                maxMinutes: 45,
                handymanPayBps: 10_000,
              },
            },
          ],
        },
        systemActor('test'),
      ),
    );
    const now = new Date(MONDAY.getTime() + 112 * DAY);
    const job = await paidJob(business, new Date(now.getTime() - 3 * DAY), { offerKey: 'long-name' });
    const { drafter, calls } = scripted();
    const week = await weekOn(business, drafter, 112);
    expect(week.skipped).toEqual([]);
    expect(week.drafted.map((d) => d.kind)).toEqual(['page', 'offer']);
    const waiting = await inFirst((scope) => readWaitingGrowthDrafts(scope, now));
    const figure = waiting
      .find((d) => d.kind === 'offer')!
      .reason.figures.find((f) => f.source === 'paid_jobs_by_offer')!;
    expect(figure.jobIds).toEqual([job]);
    expect(figure.label).toBe('Paid jobs from the offer of 2027-03-01 to 2027-03-14, last 12 weeks');
    const read = await inFirst((scope) => readGrowth(scope, now));
    expect(read.paidByOffer).toEqual([
      {
        group: expect.stringMatching(/^[0-9a-f]{12}$/),
        label: 'the offer of 2027-03-01 to 2027-03-14',
        paid: 1,
        jobIds: [job],
      },
    ]);
    for (const [where, carried] of [
      ['the read', JSON.stringify(read)],
      ['the offer prompt', JSON.stringify(calls.offer)],
      ['the figures kept with the draft', JSON.stringify(waiting.map((d) => d.reason))],
    ] as const) {
      expect(carried, where).not.toContain('Ann Test');
      expect(carried, where).not.toContain('07700');
    }
    // The Offers screen and a job's offer key keep the name.
    expect((await inFirst((scope) => readOffers(scope))).offers.map((o) => o.name)).toContain(name);
    await withBusiness(t.db, business, (scope) => setOffers(scope, { offers: [] }, systemActor('test')));
  });

  it('asks for words only for the places the founder has left, and for none when three drafts wait', async () => {
    const business = seeded.second;
    await switchOn(business);
    const day = 126;
    const now = new Date(MONDAY.getTime() + day * DAY);
    const first = scripted();
    // Two places used by the first wake; one left for the next, which takes the page and not the offer.
    const wake1 = await weekOn(business, first.drafter, day, '2030-03-01');
    expect(wake1).toMatchObject({ drafted: [{ kind: 'page' }, { kind: 'offer' }], skipped: [] });
    expect([first.calls.page.length, first.calls.offer.length]).toEqual([1, 1]);
    const second = scripted();
    const one = await weekOn(business, second.drafter, day, '2030-03-02');
    expect([second.calls.page.length, second.calls.offer.length]).toEqual([1, 0]);
    expect(one.skipped.join(' ')).toMatch(/offer: no place is left/);
    // Three wait now: nothing is asked of the drafter.
    expect(await withBusiness(t.db, business, (scope) => readWaitingGrowthDrafts(scope, now))).toHaveLength(
      3,
    );
    const third = scripted();
    const none = await weekOn(business, third.drafter, day, '2030-03-03');
    expect([third.calls.page.length, third.calls.offer.length]).toEqual([0, 0]);
    expect(none.skipped.join(' ')).toMatch(/page: three drafts already wait/);
  });

  it('saves nothing when the queue’s claim is lost before the write', async () => {
    const business = seeded.second;
    await switchOn(business);
    const now = new Date(MONDAY.getTime() + 154 * DAY);
    await giveRoom(business, now);
    const { drafter, calls } = scripted();
    const lost = new Error('the claim was taken by another worker');
    await expect(
      runGrowthWeek(t.db, business, {
        now,
        runOn: ukDay(now),
        drafter,
        assertCurrent: async () => {
          throw lost;
        },
      }),
    ).rejects.toBe(lost);
    expect(calls.page).toHaveLength(1);
    expect(await withBusiness(t.db, business, (scope) => readWaitingGrowthDrafts(scope, now))).toEqual([]);
  });

  it('saves nothing for a trade whose last opening is booked while the words are being written', async () => {
    const business = seeded.second;
    await switchOn(business);
    const now = new Date(MONDAY.getTime() + 161 * DAY);
    await giveRoom(business, now);
    const { drafter } = scripted();
    const week = await run(
      business,
      {
        draftPage: async (brief) => {
          // The diary fills while the model writes.
          await withBusiness(t.db, business, async (scope) => {
            for (let n = 0; n < 28; n++)
              await blockDate(scope, { day: addDays(ukDay(now), n), by: systemActor('test') }, now);
          });
          return drafter.draftPage(brief);
        },
        draftOffer: drafter.draftOffer,
      },
      now,
    );
    expect(week.drafted).toEqual([]);
    expect(week.skipped.join(' ')).toMatch(/page: no longer eligible when the words came back/);
    expect(week.skipped.join(' ')).toMatch(/offer: no longer eligible when the words came back/);
  });

  describe('an offer the founder saves by hand while the model names one', () => {
    const manual = (name: string, start: string, end: string) => async (scope: BusinessScope) => {
      const { offers } = await readOffers(scope);
      await setOffers(
        scope,
        {
          offers: [
            ...offers,
            {
              key: name.toLowerCase().replace(/\W+/g, '-'),
              name,
              pageWords: 'Book a job over {minimum} and get one small job on us.',
              whatsappWords: `Hi Handy, the ${name} offer`,
              start: `${start}T00:00:00.000Z`,
              end: `${end}T23:59:00.000Z`,
              snow: false,
              gift: {
                minQuotePence: 10_000,
                firstTimeOnly: false,
                excludeQuotedCategories: true,
                maxMinutes: 45,
                handymanPayBps: 10_000,
              },
            },
          ],
        },
        systemActor('test'),
      );
    };

    it('saves no second offer of the same name on other dates', async () => {
      const business = seeded.first;
      await switchOn(business);
      const days = 190;
      const now = new Date(MONDAY.getTime() + days * DAY);
      await giveRoom(business, now);
      const { drafter } = scripted({ offerName: 'Chilly catch-up jobs' });
      const week = await run(
        business,
        {
          draftPage: drafter.draftPage,
          draftOffer: async (brief) => {
            await withBusiness(
              t.db,
              business,
              manual('Chilly catch-up jobs', addDays(brief.endDay, 60), addDays(brief.endDay, 70)),
            );
            return drafter.draftOffer(brief);
          },
        },
        now,
      );
      expect(week.drafted.filter((d) => d.kind === 'offer')).toEqual([]);
      expect(week.skipped.join(' ')).toMatch(/offer: the drafter repeated an earlier offer/);
    });

    it('saves no offer over dates the founder has just filled', async () => {
      const business = seeded.second;
      await switchOn(business);
      const days = 191;
      const now = new Date(MONDAY.getTime() + days * DAY);
      await giveRoom(business, now);
      const { drafter } = scripted({ offerName: 'Quick spring jobs' });
      const week = await run(
        business,
        {
          draftPage: drafter.draftPage,
          draftOffer: async (brief) => {
            await withBusiness(t.db, business, manual('Founder’s own offer', brief.startDay, brief.endDay));
            return drafter.draftOffer(brief);
          },
        },
        now,
      );
      expect(week.drafted.filter((d) => d.kind === 'offer')).toEqual([]);
      expect(week.skipped.join(' ')).toMatch(/offer: no longer eligible when the words came back/);
    });
  });

  it('drafts nothing for a trade with no room in the next four weeks', async () => {
    const business = seeded.second;
    await switchOn(business);
    // Every day of the four weeks is blocked for the business: the diary is full.
    await withBusiness(t.db, business, async (scope) => {
      for (let n = 0; n < 28; n++)
        await blockDate(scope, { day: addDays(ukDay(MONDAY), n), by: systemActor('test') }, MONDAY);
    });
    const { drafter, calls } = scripted();
    const week = await run(business, drafter);
    expect(calls.page).toHaveLength(0);
    expect(calls.offer).toHaveLength(0);
    expect(week.drafted).toEqual([]);
    expect(week.skipped.join(' ')).toMatch(/no trade has room/);
    const { room } = await withBusiness(t.db, business, (scope) => readGrowth(scope, MONDAY));
    expect(room.length).toBeGreaterThan(0);
    expect(room.every((row) => row.freeDays === 0)).toBe(true);
  });
  it('ranks a page by the paid jobs of its own city and service, not by a trade shared across cities', async () => {
    const business = seeded.second;
    await switchOn(business);
    const days = 210;
    await giveSkills(business, ['plumbing', 'painting'], new Date(MONDAY.getTime() + days * DAY));
    const before = new Date(MONDAY.getTime() + (days - 1) * DAY);
    // Two paid jobs from Nottingham painting and one from Derby painting, in the shapes the website writes.
    for (let n = 0; n < 2; n++)
      await paidJob(business, before, {
        page: '/nottingham/painter-decorator',
        campaign: 'painter-decorator-nottingham',
      });
    const derby = await paidJob(business, before, {
      page: '/derby/painter-decorator',
      campaign: 'painter-decorator-derby',
    });
    const { drafter, calls } = scripted();
    await weekOn(business, drafter, days);
    expect(calls.page[0]).toMatchObject({ trade: 'painting', city: 'Nottingham' });
    const brief = calls.page[0]!;
    expect(brief.figures.find((f) => f.source === 'paid_jobs_by_page')).toMatchObject({ value: 2 });
    expect(JSON.stringify(brief.figures)).not.toContain(derby);
  });

  it('drafts the trade people search for without a page of its own ahead of the trade with more paid jobs', async () => {
    const business = seeded.second;
    await switchOn(business);
    const days = 240;
    await giveSkills(business, ['plumbing', 'painting', 'fencing'], new Date(MONDAY.getTime() + days * DAY));
    const before = new Date(MONDAY.getTime() + (days - 1) * DAY);
    // Painting has two paid jobs; fencing has none but is searched for, on pages that are not its own.
    for (let n = 0; n < 2; n++)
      await paidJob(business, before, {
        page: '/nottingham/painter-decorator',
        campaign: 'painter-decorator-nottingham',
      });
    await withBusiness(t.db, business, async (scope) => {
      const [read] = await scope.tx
        .insert(schema.searchConsoleReads)
        .values({
          businessId: scope.businessId,
          runOn: '2027-07-12',
          windowStart: '2027-06-09',
          windowEnd: '2027-07-06',
          state: 'read',
          figures: [
            { page: 'home', query: 'fencing nottingham', clicks: 3, impressions: 900, position: 12 },
            {
              page: 'nottingham',
              query: 'fence installer nottingham',
              clicks: 0,
              impressions: 50,
              position: 15,
            },
          ],
        })
        .returning({ id: schema.searchConsoleReads.id });
      await appendEvent(scope, {
        type: 'search_console.read',
        actor: systemActor('test'),
        subjectId: read!.id,
        payload: { state: 'read', rows: 2 },
        idempotencyKey: 'test:search-console:ranking',
      });
    });
    const { drafter, calls } = scripted();
    await weekOn(business, drafter, days);
    expect(calls.page[0]).toMatchObject({ trade: 'fencing', city: 'Nottingham' });
    expect(calls.page[0]!.figures.find((f) => f.source === 'search_console')).toMatchObject({
      value: 900,
      jobIds: [],
    });
  });

  it('carries a different plain cause for each no, never the founder’s own words', async () => {
    const business = seeded.second;
    await switchOn(business);
    const notes = [
      'Too like the Nottingham one. Mrs Okafor at 14 Elm Road said so',
      'Wrong tone. It sounds pushy to Mrs Okafor',
    ];
    await giveSkills(business, ['plumbing', 'painting'], new Date(MONDAY.getTime() + 229 * DAY));
    for (const [n, note] of notes.entries()) {
      const days = 230 + n * 7;
      const week = await weekOn(business, scripted().drafter, days);
      await withBusiness(t.db, business, (scope) =>
        rejectGrowthDraft(
          scope,
          week.drafted.find((d) => d.kind === 'page')!.id,
          note,
          founder(business),
          new Date(MONDAY.getTime() + days * DAY + 3600_000),
        ),
      );
    }
    const { drafter, calls } = scripted();
    await weekOn(business, drafter, 244);
    const lines = calls.page[0]!.turnedDown;
    expect(lines).toHaveLength(2);
    const [wording, similar] = lines;
    expect(wording).toMatch(/turned down the page for .*: the wording was not right$/);
    expect(similar).toMatch(/turned down the page for .*: it was too like another one$/);
    const read = await withBusiness(t.db, business, (scope) =>
      readGrowth(scope, new Date(MONDAY.getTime() + 244 * DAY)),
    );
    // The seed's own approved page is the oldest verdict, after the two noes made here.
    expect(read.verdicts.map((v) => v.reason)).toEqual([
      ...lines,
      'The founder approved the page for guttering in Nottingham',
    ]);
    for (const word of ['Okafor', 'Elm Road', 'pushy'])
      expect(JSON.stringify(calls.page) + JSON.stringify(read), word).not.toContain(word);
  });

  it('does not count as room a day whose free minutes are split between two half-days that cannot hold a visit', async () => {
    const business = seeded.first;
    await switchOn(business);
    const now = new Date(MONDAY.getTime() + 280 * DAY);
    await giveRoom(business, now);
    const by = systemActor('test');
    // Every day of the four weeks is shut but one Wednesday, which falls inside the offer's own window too
    // (it runs from the seventh day for fourteen).
    const open = addDays(ukDay(now), 9);
    await withBusiness(t.db, business, async (scope) => {
      for (let n = 0; n < 28; n++) {
        const day = addDays(ukDay(now), n);
        if (day !== open) await blockDate(scope, { day, by }, now);
      }
    });
    const roomBefore = (await withBusiness(t.db, business, (scope) => readGrowth(scope, now))).room;
    expect(roomBefore.every((row) => row.freeDays === 1)).toBe(true);
    // A job takes 155 of the morning's 240 minutes and another 155 of the afternoon's. The resolver also
    // keeps a 45-minute gap after a booking, so 40 minutes stay free in each half: 80 in all, which is more
    // than a visit needs, but no one slot can hold it.
    for (const slot of ['am', 'pm'] as const) {
      const jobId = await addTestJob(t.db, business, {
        customerPartyId: business.parties.customer,
        skills: ['plumbing'],
      });
      await withBusiness(t.db, business, (scope) =>
        recordImportedBooking(
          scope,
          { jobId, contractorPartyId: business.parties.contractor, days: [open], slot, minutes: 155, by },
          now,
        ),
      );
    }
    const days = await withBusiness(t.db, business, (scope) =>
      capacityOverDays(scope, { contractorPartyId: business.parties.contractor, from: open, days: 1 }, now),
    );
    expect(Object.values(days[0]!.freeMinutes).sort()).toEqual([40, 40]);
    const { drafter, calls } = scripted();
    const week = await run(business, drafter, now);
    expect(calls.page).toHaveLength(0);
    expect(calls.offer).toHaveLength(0);
    expect(week.skipped.join(' ')).toMatch(/no trade has room/);
    expect(week.skipped.join(' ')).toMatch(/offer: no handyman has room/);
    const roomAfter = (await withBusiness(t.db, business, (scope) => readGrowth(scope, now))).room;
    expect(roomAfter.every((row) => row.freeDays === 0)).toBe(true);
  });

  it('writes an offer’s words itself, naming no trade, place or figure, and refuses a name outside its few words', async () => {
    const business = seeded.second;
    await switchOn(business);
    const now = new Date(MONDAY.getTime() + 270 * DAY);
    await giveRoom(business, now);
    // Ordinary descriptions of work and places, which a model might name an offer after.
    const names = [
      'Leaky tap fixed',
      'Homes in Derby get a plumber',
      'Painting over £40',
      'Beeston boiler servicing',
      'Frosty (free) jobs',
      'A fence for every garden and a gutter clean',
    ];
    for (const [i, name] of names.entries()) {
      const { drafter, calls } = scripted({ offerName: name });
      const week = await run(business, drafter, now, `2030-01-${String(i + 1).padStart(2, '0')}`);
      expect(calls.offer).toHaveLength(1);
      expect(week.drafted.filter((d) => d.kind === 'offer')).toEqual([]);
      expect(week.skipped.join(' ')).toMatch(/offer: the drafter's name was refused/);
    }
    const plain = scripted({ season: 'frosty' });
    const week = await run(business, plain.drafter, now, '2030-01-31');
    const offerId = week.drafted.find((x) => x.kind === 'offer')!.id;
    const [saved] = await withBusiness(t.db, business, (scope) =>
      scope.tx
        .select({ fields: schema.growthDrafts.fields })
        .from(schema.growthDrafts)
        .where(
          and(eq(schema.growthDrafts.businessId, scope.businessId), eq(schema.growthDrafts.id, offerId)),
        ),
    );
    expect(saved!.fields).toEqual({
      name: 'frosty catch-up jobs',
      pageWords: 'frosty catch-up jobs: book a job over {minimum} and get one small job on us.',
      whatsappWords: 'Hi Handy, I would like the frosty catch-up jobs offer',
      startDay: expect.any(String),
      endDay: expect.any(String),
      snow: false,
    });
  });

  it('names only the chosen trade’s reviewed work on the page, whatever else the drafter returned', async () => {
    const business = seeded.second;
    await switchOn(business);
    const now = new Date(MONDAY.getTime() + 250 * DAY);
    await giveSkills(business, ['plumbing', 'painting'], new Date(now.getTime() - DAY));
    await giveRoom(business, now);
    const { drafter } = scripted();
    const week = await run(
      business,
      {
        draftOffer: drafter.draftOffer,
        draftPage: async (brief) => ({ lead: ['We replace broken sockets', brief.jobs[1]!] }),
      },
      now,
      '2030-02-01',
    );
    const page = week.drafted.find((d) => d.kind === 'page')!;
    const stored = (
      await withBusiness(t.db, business, (scope) =>
        scope.tx
          .select({ fields: schema.growthDrafts.fields })
          .from(schema.growthDrafts)
          .where(
            and(eq(schema.growthDrafts.businessId, scope.businessId), eq(schema.growthDrafts.id, page.id)),
          ),
      )
    )[0]!.fields as PageDraftFields;
    const text = JSON.stringify(stored);
    expect(text).toContain(GROWTH_TRADE_JOBS[stored.trade]![1]);
    expect(text).not.toContain('broken sockets');
    for (const [trade, jobs] of Object.entries(GROWTH_TRADE_JOBS))
      if (trade !== stored.trade) for (const job of jobs) expect(text, job).not.toContain(job);
  });
});

describe('the cause a no is read with', () => {
  it('names one cause only when the note says exactly one, and none for an approval or a change', () => {
    expect(causeOf('Too like the Derby page')).toBe('it was too like another one');
    expect(causeOf('Wrong tone. It sounds pushy')).toBe('the wording was not right');
    // Two things in one note, or one set against another, assert no reason the founder did not give.
    const neutral = 'for a reason the founder gave in their own words';
    expect(causeOf('The price is fine; it starts too late')).toBe(neutral);
    expect(causeOf('Not about the price, the date is wrong')).toBe(neutral);
    expect(causeOf("It isn't the wording")).toBe(neutral);
    expect(causeOf('Too expensive and too late')).toBe(neutral);
    // A mention of one subject is not an objection to it.
    expect(causeOf('Please keep the price as written')).toBe(neutral);
    expect(causeOf('Too expensive')).toBe('it spoke of money in a way the founder did not want');
    expect(causeOf('  ')).toBe('no reason was kept');
    expect(verdictLine('page', 'changed', 'for plumbing in Derby', null)).toBe(
      'The founder changed the page for plumbing in Derby',
    );
    expect(verdictLine('offer', 'approved', 'for 2027-01-04 to 2027-01-17', null)).toBe(
      'The founder approved the offer for 2027-01-04 to 2027-01-17',
    );
  });
});

describe('read_growth', () => {
  it('returns figures and job ids, never a customer’s name, number or words, and groups what a visitor typed as unknown', async () => {
    const business = seeded.first;
    const at = new Date(MONDAY.getTime() - 3 * DAY);
    // The page and campaign shapes the website itself writes: `/<city>/<service>[/<place>]` and `<service>-<city>`.
    const nottingham = await paidJob(business, at, {
      page: '/nottingham/painter-decorator',
      campaign: 'painter-decorator-nottingham',
      version: 'city-price-first',
    });
    const derby = await paidJob(business, at, {
      page: '/derby/painter-decorator',
      campaign: 'painter-decorator-derby',
      version: 'city-standard',
    });
    const suburb = await paidJob(business, at, {
      page: '/nottingham/painter-decorator/beeston',
      campaign: 'painter-decorator-nottingham',
    });
    const hub = await paidJob(business, at, { page: '/nottingham', campaign: 'nottingham' });
    const home = await paidJob(business, at, { page: '/' });
    // Slug-shaped words a visitor typed: a name and an address, which no digit filter would catch, and look-alikes.
    const typed = await paidJob(business, at, {
      page: '/mrs-okafor/14-elm-road',
      campaign: 'okafor-elm-road',
      version: 'not-a-version',
    });
    const lookalike = await paidJob(business, at, { page: '/nottingham/paintball', campaign: 'paintball' });
    const stranger = await paidJob(business, at, { page: '/nottingham/painter-decorator/mrs-okafor' });
    // The website's other published pages are their own groups; a city and service it does not build together are not.
    const landlords = await paidJob(business, at, { page: '/landlords' });
    const cleaning = await paidJob(business, at, { page: '/cleaning', campaign: 'cleaning-nottingham' });
    const tree = await paidJob(business, at, { page: '/tree-surgeon/west-bridgford' });
    // Served but kept out of search: a real page of its own, with its own campaign.
    const noindexed = await paidJob(business, at, {
      page: '/derby/kitchen-fitting',
      campaign: 'kitchen-fitting-derby',
    });
    const alias = await paidJob(business, at, { page: '/property-managers' });
    const guide = await paidJob(business, at, { page: '/seasonal-guide' });
    const absent = await paidJob(business, at, {
      page: '/derby/not-a-service',
      campaign: 'not-a-service-derby',
    });
    const wrongCity = await paidJob(business, at, { page: '/nottingham/handyman/allestree' });
    const read = await withBusiness(t.db, business, (scope) => readGrowth(scope, MONDAY));
    // Each page and campaign the website has is its own group: a service page, its suburb page, the hub and
    // the home page never merge, and the same service in two cities stays two.
    const byPage = (name: string) => read.paidByPage.find((g) => g.group === name)?.jobIds;
    expect(byPage('nottingham/painter-decorator')).toEqual([nottingham]);
    expect(byPage('derby/painter-decorator')).toEqual([derby]);
    expect(byPage('nottingham/painter-decorator/beeston')).toEqual([suburb]);
    expect(byPage('nottingham')).toEqual([hub]);
    expect(byPage('home')).toEqual([home]);
    expect(byPage('landlords')).toEqual([landlords, alias].sort());
    expect(byPage('derby/kitchen-fitting')).toEqual([noindexed]);
    expect(byPage('seasonal-guide')).toEqual([guide]);
    expect(byPage('tree-surgeon/west-bridgford')).toEqual([tree]);
    expect(byPage('cleaning')).toEqual([cleaning]);
    const byCampaign = (name: string) => read.paidByCampaign.find((g) => g.group === name)?.jobIds;
    expect(byCampaign('painter-decorator-nottingham')).toEqual([nottingham, suburb].sort());
    expect(byCampaign('painter-decorator-derby')).toEqual([derby]);
    expect(byCampaign('nottingham')).toEqual([hub]);
    expect(byCampaign('kitchen-fitting-derby')).toEqual([noindexed]);
    // What was typed is read as unknown, its jobs still counted, and a word that is only part of a trade's is not it.
    expect(byPage('unknown')).toEqual([typed, lookalike, stranger, absent, wrongCity].sort());
    expect(byCampaign('unknown')).toEqual(
      [home, typed, lookalike, stranger, landlords, tree, wrongCity, cleaning, alias, guide, absent].sort(),
    );
    // The page-test versions, each with its own jobs; a token that is not one is not a group.
    expect(read.pageTests).toEqual([
      { group: 'city-price-first', paid: 1, jobIds: [nottingham], test: 'city' },
      { group: 'city-standard', paid: 1, jobIds: [derby], test: 'city' },
    ]);
    const customer = await t.admin<{ display_name: string }>(
      `select display_name from parties where business_id = $1 and id = $2`,
      [business.businessId, business.parties.customer],
    );
    const identifiers = await t.admin<{ value: string }>(
      `select value from party_identifiers where business_id = $1`,
      [business.businessId],
    );
    const json = JSON.stringify(read);
    for (const secret of [
      'okafor',
      'elm-road',
      'paintball',
      customer[0]!.display_name,
      ...identifiers.map((i) => i.value),
    ].filter(Boolean))
      expect(json, secret).not.toContain(secret);
  });

  it('counts paid jobs by the offer they came from, by a reference and the offer’s dates', async () => {
    const business = seeded.first;
    const offerWords = {
      name: 'Winter jobs',
      pageWords: 'Book a job over {minimum} and get one small job on us.',
      whatsappWords: 'Hi Handy, the Winter jobs offer',
    };
    await withBusiness(t.db, business, (scope) =>
      setOffers(
        scope,
        {
          offers: [
            {
              key: 'winter-jobs',
              ...offerWords,
              start: '2026-12-01T00:00:00.000Z',
              end: '2026-12-13T23:59:00.000Z',
              snow: false,
              gift: {
                minQuotePence: 10_000,
                firstTimeOnly: false,
                excludeQuotedCategories: true,
                maxMinutes: 45,
                handymanPayBps: 10_000,
              },
            },
          ],
        },
        systemActor('test'),
      ),
    );
    const job = await paidJob(business, new Date(MONDAY.getTime() - DAY), { offerKey: 'winter-jobs' });
    const read = await withBusiness(t.db, business, (scope) => readGrowth(scope, MONDAY));
    expect(read.paidByOffer).toEqual([
      {
        group: expect.stringMatching(/^[0-9a-f]{12}$/),
        label: 'the offer of 2026-12-01 to 2026-12-13',
        paid: 1,
        jobIds: [job],
      },
    ]);
    expect(read.paidByOffer[0]!.group).not.toContain('winter');
    expect(read.liveOffer).toBeNull();
  });
});

describe('two businesses', () => {
  it('keep their own figures, switch and drafts apart', async () => {
    const [first, second] = [seeded.first, seeded.second];
    // The second business runs in a week of its own, and the first's paid job and verdict fall inside that
    // week's window, so a leak between the two would show.
    const monday = new Date(MONDAY.getTime() + 105 * DAY);
    const before = new Date(monday.getTime() - DAY);
    const firstJob = await paidJob(first, before, { page: '/nottingham/tiler' });
    await switchOn(first);
    const firstWeek = await weekOn(first, scripted().drafter, 105);
    const rejectedFirst = firstWeek.drafted.find((d) => d.kind === 'page')!.id;
    await withBusiness(t.db, first, (scope) =>
      rejectGrowthDraft(
        scope,
        rejectedFirst,
        'Not this one',
        founder(first),
        new Date(monday.getTime() + 3600_000),
      ),
    );
    await giveSkills(second, ['plumbing', 'plastering'], new Date(monday.getTime() - 2 * DAY));
    const secondJob = await paidJob(second, before, { page: '/derby/plasterer' });
    const readSecond = await withBusiness(t.db, second, (scope) => readGrowth(scope, monday));
    expect(JSON.stringify(readSecond)).not.toContain(firstJob);
    expect(readSecond.verdicts.map((v) => v.draftId)).not.toContain(rejectedFirst);
    expect(readSecond.paidByPage.find((g) => g.group === 'nottingham/tiler')).toBeUndefined();
    expect(readSecond.paidByPage.find((g) => g.group === 'derby/plasterer')?.jobIds).toEqual([secondJob]);
    // The second runs while on: its draft is chosen by its own paid job, and carries none of the first's.
    await switchOn(second);
    const { drafter, calls } = scripted();
    const week = await weekOn(second, drafter, 105);
    expect(calls.page).toHaveLength(1);
    expect(calls.page[0]).toMatchObject({ trade: 'plastering', city: 'Derby' });
    expect(week.drafted.length).toBeGreaterThan(0);
    const shown = await withBusiness(t.db, second, (scope) => readWaitingGrowthDrafts(scope, monday));
    expect(
      shown.find((d) => d.kind === 'page')!.reason.figures.find((f) => f.source === 'paid_jobs_by_page'),
    ).toMatchObject({ jobIds: [secondJob] });
    expect(JSON.stringify(shown)).not.toContain(firstJob);
    // Switching the second off leaves the first on and stops the second.
    await switchOn(second, false);
    expect(await withBusiness(t.db, first, growthDraftingOn)).toBe(true);
    expect(await withBusiness(t.db, second, growthDraftingOn)).toBe(false);
    expect((await run(second, drafter, new Date(monday.getTime() + 7 * DAY))).status).toBe('off');
    expect(calls.page).toHaveLength(1);
  });
});

describe('the figures that choose a page', () => {
  const group = (name: string, jobIds: string[]) => ({ group: name, paid: jobIds.length, jobIds });
  const read = (patch: Partial<GrowthRead>): GrowthRead => ({
    asOf: MONDAY.toISOString(),
    paidByPage: [],
    paidByCampaign: [],
    pageTests: [],
    paidByOffer: [],
    liveOffer: null,
    upcomingOffers: [],
    searchConsole: null,
    visits: null,
    verdicts: [],
    room: [],
    ...patch,
  });

  it('picks the figures of one candidate by its city and service identity alone, and keeps cities apart', () => {
    const [a, b, c, d, e] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const input = read({
      paidByPage: [
        group('nottingham/painter-decorator', [a]),
        group('nottingham/gutter-cleaning', [b]),
        group('derby/painter-decorator', [c]),
        group('nottingham/painter-decorator/beeston', [e]),
        group('unknown', [d]),
      ],
      paidByCampaign: [
        group('painter-decorator-nottingham', [a]),
        group('painter-decorator-derby', [c]),
        group('unknown', [d]),
      ],
    });
    const room = (trade: string, area: string) => ({ trade, area, freeDays: 3, handymen: 1 });
    const source = (made: ReturnType<typeof pageFigures>, name: string) =>
      made.figures.find((f) => f.source === name)?.jobIds;
    const painting = pageFigures(input, room('painting', 'Nottingham'));
    expect(source(painting, 'paid_jobs_by_page')).toEqual([a]);
    expect(source(painting, 'paid_jobs_by_campaign')).toEqual([a]);
    const derby = pageFigures(input, room('painting', 'Derby'));
    expect(source(derby, 'paid_jobs_by_page')).toEqual([c]);
    expect(source(derby, 'paid_jobs_by_campaign')).toEqual([c]);
    const guttering = pageFigures(input, room('guttering', 'Nottingham'));
    expect(source(guttering, 'paid_jobs_by_page')).toEqual([b]);
    expect(source(guttering, 'paid_jobs_by_campaign')).toBeUndefined();
  });

  it('counts the searches that showed our pages but not the candidate’s own page, from the Search Console read', () => {
    const rows = [
      // Painting in Nottingham, shown on the home page and the city page, never on its own service page: counts.
      { page: 'home', query: 'painting nottingham', clicks: 2, impressions: 380, position: 11.6 },
      { page: 'nottingham', query: 'painter nottingham', clicks: 1, impressions: 200, position: 12.1 },
      // Shown on the city's own painter-decorator page: that page exists, so it does not count.
      {
        page: 'nottingham/painter-decorator',
        query: 'painter decorator nottingham',
        clicks: 14,
        impressions: 420,
        position: 4.2,
      },
      // Another city, and another trade in this city.
      { page: 'home', query: 'painting derby', clicks: 0, impressions: 90, position: 9 },
      { page: 'nottingham', query: 'fencing nottingham', clicks: 0, impressions: 70, position: 9 },
    ];
    const input = read({
      searchConsole: { windowStart: '2026-11-13', windowEnd: '2026-12-10', rows },
    });
    const { figures, searches } = pageFigures(input, {
      trade: 'painting',
      area: 'Nottingham',
      freeDays: 2,
      handymen: 1,
    });
    expect(searches).toBe(580);
    expect(figures.find((f) => f.source === 'search_console')).toMatchObject({ value: 580, jobIds: [] });
    expect(
      pageFigures(read({}), { trade: 'painting', area: 'Nottingham', freeDays: 2, handymen: 1 }).figures.some(
        (f) => f.source === 'search_console',
      ),
    ).toBe(false);
  });

  it('counts a job once across sources and keeps only the candidate’s own page-test jobs', () => {
    const [a, b, other] = [randomUUID(), randomUUID(), randomUUID()];
    const input = read({
      paidByPage: [group('nottingham/painter-decorator', [a, b])],
      paidByCampaign: [group('painter-decorator-nottingham', [a])],
      pageTests: [
        { ...group('city-price-first', [a, other]), test: 'city' },
        { ...group('city-standard', [other]), test: 'city' },
      ],
    });
    const { figures, distinct } = pageFigures(input, {
      trade: 'painting',
      area: 'Nottingham',
      freeDays: 2,
      handymen: 1,
    });
    expect(distinct).toBe(2);
    expect(figures.find((f) => f.source === 'page_test')).toMatchObject({ value: 1, jobIds: [a] });
  });
});

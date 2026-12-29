/**
 * Intent: HAO-1300's growth-skill part. The weekly run drafts only while `growth.drafting` is on; code
 * chooses the trade, place and dates (the drafter only words them) and drafts nothing where the diary
 * is full or the founder said no; `read_growth` returns figures and job ids and never a customer's
 * words; and one business's figures, switch and drafts never reach another's.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  partyActor,
  systemActor,
  type GrowthDrafter,
  type GrowthRead,
  type GrowthOfferBrief,
  type GrowthPageBrief,
  type OfferDraftFields,
  type PageDraftFields,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { setOffers } from '@handy-os/quoting';
import { blockDate, addDays, setStandingDay, ukDay } from '@handy-os/scheduling';
import { and, eq, ne } from 'drizzle-orm';
import {
  growthDraftingOn,
  lapseGrowthDrafts,
  pageFigures,
  readGrowth,
  rejectGrowthDraft,
  runGrowthWeek,
  setGrowthDrafting,
  readWaitingGrowthDrafts,
} from './index';

/** A Monday, the day the weekly run wakes. */
const MONDAY = new Date('2026-12-14T07:00:00Z');
const DAY = 86_400_000;
const founder = (business: SeededBusinesses['first']) => partyActor(business.parties.owner);

let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  for (const business of [seeded.first, seeded.second]) {
    await giveRoom(business, MONDAY);
    await withBusiness(t.db, business, async (scope) => {
      await setOffers(scope, { offers: [] }, systemActor('test'));
      // The seed's own waiting draft lapses, so each test starts from none.
      await lapseGrowthDrafts(scope, new Date(MONDAY.getTime() + 400 * DAY));
    });
  }
});
afterAll(() => t.close());

/** Weekdays in the diary, vouched at `at`: a standing day lapses unless its handyman vouches again. */
const giveRoom = (business: SeededBusinesses['first'], at: Date) =>
  withBusiness(t.db, business, async (scope) => {
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        {
          partyId: business.parties.contractor,
          dayOfWeek,
          startTime: '09:00',
          endTime: '18:00',
          isActive: true,
          by: partyActor(business.parties.owner),
        },
        at,
      );
  });

const inFirst = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);

const pageWords = (brief: GrowthPageBrief): PageDraftFields => ({
  pageKind: 'trade_city',
  trade: brief.trade,
  city: brief.city,
  suburb: null,
  title: `${brief.trade} repairs in ${brief.city}`,
  metaDescription: 'Tidy repairs by a vetted handyman, quoted for the job and covered by {guarantee}.',
  intro: `We put right ${brief.trade} faults in ${brief.city} homes, with the right parts for the job.`,
  benefits: ['A vetted handyman', 'A tidy finish', 'Covered by {guarantee}'],
  sections: [{ heading: 'How a visit goes', body: 'We look, fix and clear up before we leave.' }],
  faq: [
    { q: 'Do you bring parts?', a: 'Yes, for the job you have.' },
    { q: 'How is a price given?', a: 'Each job is quoted for its own work.' },
    { q: 'Who does the work?', a: 'A handyman we have vetted.' },
  ],
});

/** A drafter that words what code chose and counts how often it was asked. */
function scripted(patch: { page?: Partial<PageDraftFields>; offerName?: string; offerWords?: string } = {}) {
  const calls = { page: [] as GrowthPageBrief[], offer: [] as GrowthOfferBrief[] };
  const drafter: GrowthDrafter = {
    draftPage: async (brief) => {
      calls.page.push(brief);
      return { ...pageWords(brief), ...patch.page };
    },
    draftOffer: async (brief): Promise<OfferDraftFields> => {
      calls.offer.push(brief);
      return {
        name: patch.offerName ?? 'Winter catch-up jobs',
        pageWords: patch.offerWords ?? 'Book a job over {minimum} and get one small job on us.',
        whatsappWords: 'Hi Handy, I would like the offer',
        startDay: brief.startDay,
        endDay: brief.endDay,
        snow: false,
      };
    },
  };
  return { drafter, calls };
}

const run = (business: SeededBusinesses['first'], drafter: GrowthDrafter, now = MONDAY, runOn = ukDay(now)) =>
  runGrowthWeek(t.db, business, { now, runOn, drafter });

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
  );

/** A job paid at `at`, tagged with the touch and offer it came from. */
async function paidJob(
  business: SeededBusinesses['first'],
  at: Date,
  tags: { page?: string; campaign?: string; offerKey?: string },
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
    expect(await run(seeded.first, drafter)).toEqual({ status: 'off', drafted: [], skipped: [] });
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
    expect(rows).toEqual([{ value: true, changedBy: `party:${seeded.first.parties.owner}` }]);
  });

  it('never drafts what the founder rejected, though the drafter would word it again', async () => {
    const business = seeded.first;
    const [pageDraft] = (await draftRows(business)).filter((d) => d.kind === 'page');
    await withBusiness(t.db, business, (scope) =>
      rejectGrowthDraft(
        scope,
        pageDraft!.id,
        'Too like the Derby page, ring 07700 900123',
        founder(business),
        MONDAY,
      ),
    );
    const { drafter, calls } = scripted();
    await run(business, drafter, new Date(MONDAY.getTime() + 7 * DAY));
    // The drafter is sent one other eligible trade or place, never the one turned down.
    expect(calls.page).toHaveLength(1);
    expect(`${calls.page[0]!.trade}/${calls.page[0]!.city}`).not.toBe('plumbing/Derby');
    // The founder's note reaches the models without a number in it.
    expect(calls.page[0]!.turnedDown).toEqual(['Too like the Derby page, ring [removed]']);
    expect(
      (await draftRows(business)).filter((d) => d.kind === 'page' && d.state === 'rejected'),
    ).toHaveLength(1);
    // The verdict, with the founder's own words, is what the skill reads back.
    const read = await inFirst((scope) => readGrowth(scope, MONDAY));
    expect(read.verdicts[0]).toMatchObject({
      state: 'rejected',
      reason: 'Too like the Derby page, ring [removed]',
      subject: { trade: 'plumbing', city: 'Derby' },
    });
  });

  it('holds off a new offer for four weeks after the founder turned one down, and refuses the same words renamed', async () => {
    const business = seeded.first;
    const rejectedAt = new Date(MONDAY.getTime() + 7 * DAY);
    // The week's own offer, so this case needs nothing an earlier one left.
    await run(business, scripted().drafter, rejectedAt);
    const [offerDraft] = (await draftRows(business)).filter(
      (d) => d.kind === 'offer' && d.state === 'waiting',
    );
    await withBusiness(t.db, business, (scope) =>
      rejectGrowthDraft(scope, offerDraft!.id, 'Not before spring', founder(business), rejectedAt),
    );
    const early = scripted();
    await run(business, early.drafter, new Date(rejectedAt.getTime() + 14 * DAY));
    expect(early.calls.offer).toHaveLength(0);

    const springMonday = new Date(rejectedAt.getTime() + 28 * DAY + DAY);
    await giveRoom(business, springMonday);
    const renamed = scripted({ offerName: 'Spring catch-up jobs' });
    const refused = await run(business, renamed.drafter, springMonday);
    expect(renamed.calls.offer).toHaveLength(1);
    expect(refused.drafted.filter((d) => d.kind === 'offer')).toEqual([]);
    expect(refused.skipped.join(' ')).toMatch(/offer: refused \(content\).*turned this draft down/);

    const fresh = scripted({
      offerName: 'Spring catch-up jobs',
      offerWords: 'Book a spring job over {minimum} and get a small one on us.',
    });
    const week = await run(business, fresh.drafter, springMonday);
    expect(week.drafted.map((d) => d.kind)).toContain('offer');
    // The same week again drafts nothing twice: its receipt is already on the record.
    const replay = scripted({ offerName: 'Another spring offer' });
    const again = await run(business, replay.drafter, springMonday);
    expect(replay.calls.offer).toHaveLength(0);
    expect(again.drafted.filter((d) => d.kind === 'offer')).toEqual([]);
  });

  it('refuses a draft whose words type a price, and one for a trade or place it was not given', async () => {
    const business = seeded.second;
    await switchOn(business);
    const typed = await run(
      business,
      scripted({ page: { intro: 'Plumbing repairs from £40 an hour.' } }).drafter,
    );
    expect(typed.drafted.filter((d) => d.kind === 'page')).toEqual([]);
    expect(typed.skipped.join(' ')).toMatch(/page: refused \(content\)/);
    const strayed = await run(business, scripted({ page: { city: 'Elsewhere' } }).drafter);
    expect(strayed.skipped.join(' ')).toMatch(
      /page: the drafter wrote a page for a trade or place it was not given/,
    );
    expect((await draftRows(business)).filter((d) => d.kind === 'page')).toEqual([]);
  });

  it('drafts no offer when the diary is full on the offer’s own dates, though room stands before and after them', async () => {
    const business = seeded.second;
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

  it('drafts nothing for a trade with no room in the next four weeks', async () => {
    const business = seeded.second;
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
});

describe('read_growth', () => {
  it('returns figures and job ids, never a customer’s name, number or words', async () => {
    const business = seeded.first;
    const at = new Date(MONDAY.getTime() - 3 * DAY);
    const a = await paidJob(business, at, { page: '/plumbing/nottingham', campaign: 'spring' });
    const b = await paidJob(business, at, { page: '/plumbing/nottingham' });
    const read = await withBusiness(t.db, business, (scope) => readGrowth(scope, MONDAY));
    expect(read.paidByPage.find((g) => g.group === '/plumbing/nottingham')).toEqual({
      group: '/plumbing/nottingham',
      paid: 2,
      jobIds: [a, b].sort(),
    });
    expect(read.paidByCampaign.find((g) => g.group === 'spring')?.jobIds).toEqual([a]);
    const customer = await t.admin<{ display_name: string }>(
      `select display_name from parties where business_id = $1 and id = $2`,
      [business.businessId, business.parties.customer],
    );
    const identifiers = await t.admin<{ value: string }>(
      `select value from party_identifiers where business_id = $1`,
      [business.businessId],
    );
    // A tag that is a typed number is read as unknown, with its jobs still counted.
    const typed = await paidJob(business, at, { campaign: 'c07700900123' });
    const withTyped = await withBusiness(t.db, business, (scope) => readGrowth(scope, MONDAY));
    expect(JSON.stringify(withTyped)).not.toContain('07700900123');
    expect(withTyped.paidByCampaign.find((g) => g.group === 'unknown')?.jobIds).toContain(typed);
    const json = JSON.stringify(read);
    for (const secret of [customer[0]!.display_name, ...identifiers.map((i) => i.value)].filter(Boolean))
      expect(json, secret).not.toContain(secret);
  });

  it('counts paid jobs by the offer they came from, with the offer’s name', async () => {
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
    expect(read.paidByOffer).toEqual([{ group: 'winter-jobs', name: 'Winter jobs', paid: 1, jobIds: [job] }]);
    expect(read.liveOffer).toBeNull();
  });
});

describe('two businesses', () => {
  it('keep their own figures, switch and drafts apart', async () => {
    const [first, second] = [seeded.first, seeded.second];
    const job = await paidJob(first, new Date(MONDAY.getTime() - DAY), { page: '/plumbing/nottingham' });
    const readSecond = await withBusiness(t.db, second, (scope) => readGrowth(scope, MONDAY));
    expect(JSON.stringify(readSecond)).not.toContain(job);
    expect(readSecond.verdicts).toEqual([]);
    expect(readSecond.paidByPage.find((g) => g.group === '/plumbing/nottingham')).toBeUndefined();
    // The second runs while on, in a week with room, and its drafts carry none of the first's jobs.
    const monday = new Date(MONDAY.getTime() + 105 * DAY);
    await giveRoom(second, monday);
    const { drafter, calls } = scripted();
    const week = await run(second, drafter, monday);
    expect(calls.page).toHaveLength(1);
    expect(week.drafted.length).toBeGreaterThan(0);
    const shown = await withBusiness(t.db, second, (scope) => readWaitingGrowthDrafts(scope, monday));
    expect(JSON.stringify(shown)).not.toContain(job);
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
    verdicts: [],
    room: [],
    ...patch,
  });

  it('reads the shipped slugs painter-decorator and gutter-cleaning, and not a trade that is only a part of a word', () => {
    const a = randomUUID();
    const b = randomUUID();
    const c = randomUUID();
    const input = read({
      paidByPage: [
        group('/nottingham/painter-decorator', [a]),
        group('/nottingham/gutter-cleaning', [b]),
        group('/derby/painter-decorator', [c]),
      ],
    });
    const painting = pageFigures(input, { trade: 'painting', area: 'Nottingham', freeDays: 3, handymen: 1 });
    expect(painting.figures.find((f) => f.source === 'paid_jobs_by_page')?.jobIds).toEqual([a]);
    const guttering = pageFigures(input, {
      trade: 'guttering',
      area: 'Nottingham',
      freeDays: 3,
      handymen: 1,
    });
    expect(guttering.figures.find((f) => f.source === 'paid_jobs_by_page')?.jobIds).toEqual([b]);
  });

  it('counts a job once across sources and keeps only the candidate’s own page-test jobs', () => {
    const [a, b, other] = [randomUUID(), randomUUID(), randomUUID()];
    const input = read({
      paidByPage: [group('/nottingham/plumber', [a, b])],
      paidByCampaign: [group('plumbing-spring', [a])],
      pageTests: [
        { ...group('price-first', [a, other]), test: 'home-price' },
        { ...group('cheapest-first', [other]), test: 'home-price' },
      ],
    });
    const { figures, distinct } = pageFigures(input, {
      trade: 'plumbing',
      area: 'Nottingham',
      freeDays: 2,
      handymen: 1,
    });
    expect(distinct).toBe(2);
    expect(figures.find((f) => f.source === 'page_test')).toMatchObject({ value: 1, jobIds: [a] });
  });
});

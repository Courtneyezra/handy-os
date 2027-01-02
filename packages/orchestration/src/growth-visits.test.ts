/**
 * Intent: HAO-2145's growth-posthog-read part. `read_growth` returns the latest PostHog read beside the
 * record's enquiries and paid jobs on the same page, campaign and page-test keys, with paid jobs per 100
 * visits; and the weekly run proposes improving a page with many visits and few enquiries before it drafts a new
 * page in that page's city. Every figure is a count over the read's own window.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  partyActor,
  systemActor,
  type GrowthDrafter,
  type GrowthPageBrief,
  type PostHogRow,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { setOffers } from '@handy-os/quoting';
import { setStandingDay } from '@handy-os/scheduling';
import { setContractorProfile } from './profiles';
import { TEST_CENTRE } from './testing';
import { lapseGrowthDrafts, pagesToImprove, readGrowth, runGrowthWeek, setGrowthDrafting } from './index';

const MONDAY = new Date('2026-12-14T07:00:00Z');
const DAY = 86_400_000;
const IN_WINDOW = new Date('2026-12-01T10:00:00Z');
const BEFORE_WINDOW = new Date('2026-10-01T10:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;

const row = (patch: Partial<PostHogRow> & Pick<PostHogRow, 'page' | 'visits'>): PostHogRow => ({
  source: null,
  medium: null,
  campaign: null,
  version: null,
  visitors: Math.round(patch.visits * 0.8),
  ...patch,
});

const TOUCH = {
  page: '/nottingham/painter-decorator',
  source: 'google',
  medium: 'cpc',
  campaign: 'painter-decorator-nottingham',
  version: 'service-standard',
} as const;

async function job(
  business: SeededBusinesses['first'],
  at: Date,
  touch: Partial<typeof TOUCH>,
  paidAt?: Date,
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
      firstTouch: { via: 'form', ...touch },
      createdAt: at,
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: { objectiveId: business.objectiveId, stage: 'closed' },
      idempotencyKey: `test:visits:job:${jobId}`,
      occurredAt: at,
    });
    if (paidAt)
      await appendEvent(scope, {
        type: 'invoice.paid',
        actor: systemActor('test'),
        subjectId: randomUUID(),
        payload: {},
        idempotencyKey: `test:visits:paid:${jobId}`,
        occurredAt: paidAt,
        jobId,
      });
  });
}

async function postHogRead(business: SeededBusinesses['first'], figures: PostHogRow[]) {
  await withBusiness(t.db, business, async (scope) => {
    const [read] = await scope.tx
      .insert(schema.posthogReads)
      .values({
        businessId: scope.businessId,
        runOn: '2026-12-14',
        windowStart: '2026-11-15',
        windowEnd: '2026-12-12',
        state: 'read',
        figures,
      })
      .returning({ id: schema.posthogReads.id });
    await appendEvent(scope, {
      type: 'posthog.read',
      actor: systemActor('test'),
      subjectId: read!.id,
      payload: { state: 'read', rows: figures.length },
      idempotencyKey: `test:visits:read:${scope.businessId}`,
    });
  });
}

const FIGURES = [
  row({
    page: 'nottingham/painter-decorator',
    visits: 400,
    source: 'google',
    medium: 'cpc',
    campaign: 'painter-decorator-nottingham',
    version: 'service-standard',
  }),
  row({ page: 'derby/painter-decorator', visits: 300 }),
  row({ page: 'nottingham/fencing', visits: 50 }),
  row({ page: 'home', visits: 1000 }),
];

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  for (const business of [seeded.first, seeded.second]) {
    await withBusiness(t.db, business, async (scope) => {
      await setOffers(scope, { offers: [] }, systemActor('test'));
      await lapseGrowthDrafts(scope, new Date(MONDAY.getTime() + 400 * DAY));
      await setContractorProfile(
        scope,
        {
          partyId: business.parties.contractor,
          skills: ['plumbing', 'painting'],
          base: TEST_CENTRE,
          radiusMiles: 10,
          by: systemActor('test'),
        },
        MONDAY,
      );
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
          MONDAY,
        );
    });
  }
  // Both businesses: three Nottingham painting enquiries in the window, two of them paid, one enquiry and one
  // paid job before it; twenty Derby enquiries, one of them paid. Nottingham therefore has the most paid jobs.
  for (const business of [seeded.first, seeded.second]) {
    await job(business, IN_WINDOW, TOUCH, IN_WINDOW);
    await job(business, IN_WINDOW, TOUCH, IN_WINDOW);
    await job(business, IN_WINDOW, TOUCH);
    await job(business, BEFORE_WINDOW, TOUCH, BEFORE_WINDOW);
    for (let n = 0; n < 20; n++)
      await job(business, IN_WINDOW, { page: '/derby/painter-decorator' }, n < 1 ? IN_WINDOW : undefined);
  }
  await postHogRead(seeded.first, FIGURES);
  // The second business's Nottingham page has too few visits to improve.
  await postHogRead(
    seeded.second,
    FIGURES.map((figure) =>
      figure.page === 'nottingham/painter-decorator' ? { ...figure, visits: 50 } : figure,
    ),
  );
}, 240_000);
afterAll(() => t.close());

describe('read_growth beside PostHog visits', () => {
  it('gives visits, enquiries, paid jobs and paid jobs per 100 visits on the same page, campaign and version keys, over the read’s window', async () => {
    const { visits } = await withBusiness(t.db, seeded.first, (scope) => readGrowth(scope, MONDAY));
    expect(visits).toMatchObject({ windowStart: '2026-11-15', windowEnd: '2026-12-12' });
    // Two paid of 400 visits is 0.5 per hundred; the job before the window counts for neither.
    expect(visits!.byPage).toEqual([
      { group: 'home', visitors: 800, visits: 1000, taps: null, enquiries: 0, paid: 0, paidPer100Visits: 0 },
      {
        group: 'nottingham/painter-decorator',
        visitors: 320,
        visits: 400,
        taps: null,
        enquiries: 3,
        paid: 2,
        paidPer100Visits: 0.5,
      },
      {
        group: 'derby/painter-decorator',
        visitors: 240,
        visits: 300,
        taps: null,
        enquiries: 20,
        paid: 1,
        paidPer100Visits: 0.3,
      },
      {
        group: 'nottingham/fencing',
        visitors: 40,
        visits: 50,
        taps: null,
        enquiries: 0,
        paid: 0,
        paidPer100Visits: 0,
      },
    ]);
    expect(visits!.byCampaign).toEqual([
      {
        group: 'google/cpc/painter-decorator-nottingham',
        visitors: 320,
        visits: 400,
        taps: null,
        enquiries: 3,
        paid: 2,
        paidPer100Visits: 0.5,
      },
    ]);
    expect(visits!.byVersion).toEqual([
      {
        group: 'service-standard',
        test: 'service',
        visitors: 320,
        visits: 400,
        taps: null,
        enquiries: 3,
        paid: 2,
        paidPer100Visits: 0.5,
      },
    ]);
  });

  it('keeps one business’s counts out of another’s read', async () => {
    const theirs = await withBusiness(t.db, seeded.second, (scope) => readGrowth(scope, MONDAY));
    expect(
      theirs.visits!.byPage.find((group) => group.group === 'nottingham/painter-decorator'),
    ).toMatchObject({
      visits: 50,
      enquiries: 3,
      paid: 2,
    });
    expect(theirs.visits!.byPage.find((group) => group.group === 'derby/painter-decorator')).toMatchObject({
      enquiries: 20,
      paid: 1,
    });
  });
});

describe('improving a page before drafting a new one', () => {
  const words = (brief: GrowthPageBrief) => ({ lead: [brief.jobs[0]!] });
  const drafter = () => {
    const pages: GrowthPageBrief[] = [];
    const made: GrowthDrafter = {
      draftPage: async (brief) => {
        pages.push(brief);
        return words(brief);
      },
      draftOffer: async () => ({ name: 'Cosy catch-up jobs' }),
    };
    return { made, pages };
  };

  it('picks pages with many visits and few enquiries only', async () => {
    const { visits } = await withBusiness(t.db, seeded.first, (scope) => readGrowth(scope, MONDAY));
    // The home page has a thousand visits and no enquiries, but it is no city's page to improve.
    expect(pagesToImprove({ visits } as never, '2026-12-14')).toEqual([
      { page: 'nottingham/painter-decorator', visits: 400, enquiries: 3 },
    ]);
  });

  it('uses only the read made for this week’s run, so an older read cannot hold back a page', async () => {
    const { visits } = await withBusiness(t.db, seeded.first, (scope) => readGrowth(scope, MONDAY));
    expect(pagesToImprove({ visits } as never, '2026-12-21')).toEqual([]);
    const next = await runGrowthWeek(t.db, seeded.first, {
      now: new Date(MONDAY.getTime() + 7 * DAY),
      runOn: '2026-12-21',
      drafter: drafter().made,
    });
    expect(next.improve).toEqual([]);
  });

  it('applies the city rule to a city’s own pages only, never to the home page or any other page', () => {
    const group = (name: string) => ({
      group: name,
      visitors: 400,
      visits: 500,
      taps: null,
      enquiries: 0,
      paid: 0,
      paidPer100Visits: 0,
    });
    const visits = {
      runOn: '2026-12-14',
      windowStart: '2026-11-15',
      windowEnd: '2026-12-12',
      byPage: ['home', 'pricing', 'tree-surgeon/derby', 'derby', 'derby/painter-decorator'].map(group),
      byCampaign: [],
      byVersion: [],
    };
    expect(pagesToImprove({ visits } as never, '2026-12-14').map((item) => item.page)).toEqual([
      'derby',
      'derby/painter-decorator',
    ]);
  });

  it('records an improvement-only week once, and a second run of that week ends without throwing on its own event', async () => {
    await withBusiness(t.db, seeded.first, (scope) =>
      setGrowthDrafting(scope, true, partyActor(seeded.first.parties.owner), MONDAY),
    );
    // Nothing is drafted (the drafter wrote nothing), so the week is run again by a retry or a redelivery.
    const silent: GrowthDrafter = { draftPage: async () => null, draftOffer: async () => null };
    for (let run = 0; run < 2; run++)
      await expect(
        runGrowthWeek(t.db, seeded.first, { now: MONDAY, runOn: '2026-12-14', drafter: silent }),
      ).resolves.toMatchObject({ improve: [{ page: 'nottingham/painter-decorator' }] });
    expect(
      await t.admin(
        `select 1 from events where business_id = $1 and type = 'growth.page_improvement_proposed'`,
        [seeded.first.businessId],
      ),
    ).toHaveLength(1);
  });

  it('proposes the improvement and drafts no new page in that city, while a business with no such page still drafts one', async () => {
    for (const business of [seeded.first, seeded.second])
      await withBusiness(t.db, business, (scope) =>
        setGrowthDrafting(scope, true, partyActor(business.parties.owner), MONDAY),
      );
    const improved = drafter();
    const week = await runGrowthWeek(t.db, seeded.first, {
      now: MONDAY,
      runOn: '2026-12-14',
      drafter: improved.made,
    });
    expect(week.improve).toEqual([{ page: 'nottingham/painter-decorator', visits: 400, enquiries: 3 }]);
    expect(week.skipped.join(' ')).toMatch(
      /page: improve nottingham\/painter-decorator first \(400 visits, 3 enquiries/,
    );
    expect(improved.pages.map((page) => page.city)).toEqual(['Derby']);

    // The same record with too few visits to improve: the city with the most paid jobs is drafted.
    const plain = drafter();
    const control = await runGrowthWeek(t.db, seeded.second, {
      now: MONDAY,
      runOn: '2026-12-14',
      drafter: plain.made,
    });
    expect(control.improve).toEqual([]);
    expect(plain.pages.map((page) => page.city)).toEqual(['Nottingham']);
    expect(control.improve).toEqual([]);

    // The proposal is on the record, once, and a second run of the same week adds no second one.
    await runGrowthWeek(t.db, seeded.first, { now: MONDAY, runOn: '2026-12-14', drafter: improved.made });
    const recorded = await t.admin<{ payload: unknown; n: string }>(
      `select payload, count(*) over ()::text as n from events where business_id = $1 and type = 'growth.page_improvement_proposed'`,
      [seeded.first.businessId],
    );
    expect(recorded).toEqual([
      { payload: { page: 'nottingham/painter-decorator', visits: 400, enquiries: 3 }, n: '1' },
    ]);
    expect(
      await t.admin(
        `select 1 from events where business_id = $1 and type = 'growth.page_improvement_proposed'`,
        [seeded.second.businessId],
      ),
    ).toEqual([]);
  });

  it('meets a job and a visit on one campaign and one published page, whatever free text the job’s tags held', async () => {
    const business = seeded.second;
    const inside = new Date('2026-12-16T10:00:00Z');
    await job(
      business,
      inside,
      { page: '/derby/plasterer', source: 'neighbour-app', medium: 'cpc', campaign: 'plasterer-derby' },
      inside,
    );
    await withBusiness(t.db, business, async (scope) => {
      const [read] = await scope.tx
        .insert(schema.posthogReads)
        .values({
          businessId: scope.businessId,
          runOn: '2026-12-21',
          windowStart: '2026-11-22',
          windowEnd: '2026-12-19',
          state: 'read',
          figures: [row({ page: 'derby/plasterer', visits: 50, medium: 'cpc', campaign: 'plasterer-derby' })],
        })
        .returning({ id: schema.posthogReads.id });
      await appendEvent(scope, {
        type: 'posthog.read',
        actor: systemActor('test'),
        subjectId: read!.id,
        payload: { state: 'read', rows: 1 },
        idempotencyKey: `test:visits:read:2:${scope.businessId}`,
      });
    });
    const { visits } = await withBusiness(t.db, business, (scope) =>
      readGrowth(scope, new Date('2026-12-21T07:00:00Z')),
    );
    // The job's source is not one of the website's names, so it is dropped on both sides and the keys agree.
    expect(visits!.byCampaign).toEqual([
      expect.objectContaining({ group: '-/cpc/plasterer-derby', visits: 50, enquiries: 1, paid: 1 }),
    ]);
    expect(visits!.byPage).toEqual([
      expect.objectContaining({ group: 'derby/plasterer', visits: 50, enquiries: 1, paid: 1 }),
    ]);
  });

  async function readFor(
    business: SeededBusinesses['first'],
    runOn: string,
    state: 'read' | 'refused',
    figures: PostHogRow[],
  ) {
    await withBusiness(t.db, business, async (scope) => {
      const [made] = await scope.tx
        .insert(schema.posthogReads)
        .values({
          businessId: scope.businessId,
          runOn,
          windowStart: '2026-11-29',
          windowEnd: '2026-12-26',
          state,
          figures,
        })
        .returning({ id: schema.posthogReads.id });
      await appendEvent(scope, {
        type: 'posthog.read',
        actor: systemActor('test'),
        subjectId: made!.id,
        payload: { state, rows: figures.length },
        idempotencyKey: `test:visits:read:${runOn}:${scope.businessId}`,
      });
    });
  }

  it('records the week’s proposal even when drafting is switched off, and still says nothing is drafted', async () => {
    const business = seeded.second;
    await withBusiness(t.db, business, (scope) =>
      setGrowthDrafting(scope, false, partyActor(business.parties.owner), MONDAY),
    );
    await readFor(business, '2026-12-28', 'read', [row({ page: 'nottingham/fencing', visits: 300 })]);
    const week = await runGrowthWeek(t.db, business, {
      now: new Date('2026-12-28T07:00:00Z'),
      runOn: '2026-12-28',
      drafter: drafter().made,
    });
    expect(week).toEqual({
      status: 'off',
      drafted: [],
      improve: [{ page: 'nottingham/fencing', visits: 300, enquiries: 0 }],
      skipped: [],
    });
    expect(
      await t.admin(
        `select payload from events where business_id = $1 and type = 'growth.page_improvement_proposed' and idempotency_key like '%2026-12-28%'`,
        [business.businessId],
      ),
    ).toEqual([{ payload: { page: 'nottingham/fencing', visits: 300, enquiries: 0 } }]);
  });

  it('carries PostHog’s refusal as one line in that week’s report, drafting on or off', async () => {
    const business = seeded.second;
    await readFor(business, '2027-01-04', 'refused', []);
    const line = /PostHog refused the read key this week/;
    const off = await runGrowthWeek(t.db, business, {
      now: new Date('2027-01-04T07:00:00Z'),
      runOn: '2027-01-04',
      drafter: drafter().made,
    });
    expect(off.skipped.filter((text) => line.test(text))).toHaveLength(1);
    await withBusiness(t.db, business, (scope) =>
      setGrowthDrafting(scope, true, partyActor(business.parties.owner), MONDAY),
    );
    const on = await runGrowthWeek(t.db, business, {
      now: new Date('2027-01-04T07:00:00Z'),
      runOn: '2027-01-04',
      drafter: drafter().made,
    });
    expect(on.skipped.filter((text) => line.test(text))).toHaveLength(1);
    // A week whose read was good carries no such line.
    const good = await runGrowthWeek(t.db, business, {
      now: new Date('2026-12-28T07:00:00Z'),
      runOn: '2026-12-28',
      drafter: drafter().made,
    });
    expect(good.skipped.filter((text) => line.test(text))).toEqual([]);
  });

  it('gives no rate for a key with no visits, at the read, though it has a paid job', async () => {
    const business = seeded.second;
    await readFor(business, '2027-01-11', 'read', [row({ page: 'derby/plasterer', visits: 0, visitors: 0 })]);
    const { visits } = await withBusiness(t.db, business, (scope) =>
      readGrowth(scope, new Date('2027-01-11T07:00:00Z')),
    );
    expect(visits!.runOn).toBe('2027-01-11');
    expect(visits!.byPage).toEqual([
      expect.objectContaining({ group: 'derby/plasterer', visits: 0, paid: 1, paidPer100Visits: null }),
    ]);
  });
});

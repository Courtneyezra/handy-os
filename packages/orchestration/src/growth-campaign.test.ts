/**
 * Intent: HAO-2130's ad-scan-brief part, acceptance 2. Once a month the growth skill drafts one campaign
 * brief for the founder as a new draft kind: three angles from Handy's own figures (paid jobs by trade, room
 * in the diary, the live offer), each with a headline, two lines of ad words and a photo from Handy's own
 * website. Code chooses the angles, their figures and the photos; the drafter only words them, and the content
 * checks hold whatever it writes. The drafter is a script: no model is called.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CAMPAIGN_PHOTOS,
  partyActor,
  systemActor,
  type CampaignDraftFields,
  type GrowthCampaignBrief,
  type GrowthDrafter,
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
import { and, eq, ne } from 'drizzle-orm';
import { lapseGrowthDrafts, runCampaignBrief, setGrowthDrafting } from './index';
import { setContractorProfile } from './profiles';
import { TEST_CENTRE } from './testing';

const NOW = new Date('2027-02-01T07:00:00Z');
const DAY = 86_400_000;
let t: TestDatabase;
let seeded: SeededBusinesses;
type Business = SeededBusinesses['first'];

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  for (const business of [seeded.first, seeded.second])
    await withBusiness(t.db, business, async (scope) => {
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
          NOW,
        );
      // The seed's own waiting draft lapses, so each case starts from none.
      await lapseGrowthDrafts(scope, new Date(NOW.getTime() + 400 * DAY));
    });
}, 180_000);
afterAll(() => t.close());

const skills = (business: Business, held: string[], at = NOW) =>
  withBusiness(t.db, business, (scope) =>
    setContractorProfile(
      scope,
      {
        partyId: business.parties.contractor,
        skills: held,
        base: TEST_CENTRE,
        radiusMiles: 10,
        by: systemActor('test'),
      },
      at,
    ),
  );
const switchOn = (business: Business) =>
  withBusiness(t.db, business, (scope) =>
    setGrowthDrafting(scope, true, partyActor(business.parties.owner), NOW),
  );

/** A job paid four days before the run, from the page the website writes for a trade's service in Nottingham. */
async function paidJob(business: Business, service: string) {
  const jobId = randomUUID();
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: business.businessId,
      objectiveId: business.objectiveId,
      customerPartyId: business.parties.customer,
      propertyId: business.propertyId,
      stage: 'closed',
      firstTouch: { via: 'form', page: `/nottingham/${service}`, campaign: `${service}-nottingham` },
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: { objectiveId: business.objectiveId, stage: 'closed' },
      idempotencyKey: `test:campaign:job:${jobId}`,
    });
    await appendEvent(scope, {
      type: 'invoice.paid',
      actor: systemActor('test'),
      subjectId: randomUUID(),
      payload: {},
      idempotencyKey: `test:campaign:paid:${jobId}`,
      occurredAt: new Date(NOW.getTime() - 4 * DAY),
      jobId,
    });
  });
  return jobId;
}

const liveOffer = (business: Business) =>
  withBusiness(t.db, business, (scope) =>
    setOffers(
      scope,
      {
        offers: [
          {
            key: 'february',
            name: 'Frosty catch-up jobs',
            pageWords: 'Book a job over {minimum} and get one small job on us.',
            whatsappWords: 'Hi Handy, the frosty offer',
            start: '2027-01-25T00:00:00.000Z',
            end: '2027-02-14T23:59:00.000Z',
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

/** A scan's ads, as the monthly scan keeps them. */
const keepScan = (business: Business) =>
  withBusiness(t.db, business, async (scope) => {
    const [run] = await scope.tx
      .insert(schema.adScanRuns)
      .values({
        businessId: business.businessId,
        runOn: '2027-02-01',
        metaEmpty: false,
        ads: [
          {
            source: 'meta',
            advertiser: 'Castle Handyman Services',
            words: 'Odd jobs sorted this week.',
            firstSeen: '2027-01-10',
            lastSeen: null,
            platforms: ['facebook'],
            link: 'https://www.facebook.com/ads/library/?id=1029384756102938',
          },
        ],
      })
      .returning({ id: schema.adScanRuns.id });
    await appendEvent(scope, {
      type: 'ad_scan.run',
      actor: systemActor('ad_scan'),
      subjectId: run!.id,
      payload: { ads: 1, metaEmpty: false },
      idempotencyKey: 'ad_scan.run:2027-02-01',
      occurredAt: NOW,
    });
  });

/** A drafter that words each angle the brief gives it, and keeps the briefs it was asked for. */
function scripted(words?: (brief: GrowthCampaignBrief) => { headline: string; lines: [string, string] }[]) {
  const asked: GrowthCampaignBrief[] = [];
  const drafter: GrowthDrafter = {
    draftPage: async () => null,
    draftOffer: async () => null,
    draftCampaign: async (brief) => {
      asked.push(brief);
      return {
        angles: (words?.(brief) ??
          brief.angles.map((angle, i) => ({
            headline:
              `Angle ${i === 0 ? 'one' : i === 1 ? 'two' : 'three'} for ${angle.trade ?? 'the offer'}`.slice(
                0,
                40,
              ),
            lines: [
              angle.source === 'live_offer'
                ? 'Book a job over {minimum}.'
                : 'A vetted handyman comes to you.',
              'Tell us what needs doing.',
            ] as [string, string],
          }))) as never,
      };
    },
  };
  return { drafter, asked };
}

const drafts = (business: Business) =>
  withBusiness(t.db, business, (scope) =>
    scope.tx
      .select()
      .from(schema.growthDrafts)
      .where(
        and(
          eq(schema.growthDrafts.businessId, business.businessId),
          eq(schema.growthDrafts.kind, 'campaign'),
          ne(schema.growthDrafts.state, 'lapsed'),
        ),
      ),
  );
const run = (business: Business, drafter: GrowthDrafter, runOn = '2027-02-01') =>
  runCampaignBrief(t.db, business, { now: NOW, runOn, drafter });

describe('the monthly campaign brief', () => {
  it('drafts one brief of three angles from paid jobs by trade, room in the diary and the live offer, each with a website photo', async () => {
    const business = seeded.first;
    await switchOn(business);
    await skills(business, ['painting', 'carpentry', 'guttering']);
    const painted = [
      await paidJob(business, 'painter-decorator'),
      await paidJob(business, 'painter-decorator'),
    ];
    const carpentry = await paidJob(business, 'carpenter');
    await liveOffer(business);
    await keepScan(business);
    const { drafter, asked } = scripted();

    const report = await run(business, drafter);

    expect(report).toMatchObject({ status: 'ran', drafted: [{ id: expect.any(String) }], skipped: [] });
    // What the drafter was given: code's three angles in order, the reviewed work, the figures and a rival's words.
    expect(asked).toHaveLength(1);
    expect(
      asked[0]!.angles.map(({ source, trade, figure }) => ({ source, trade, value: figure.value })),
    ).toEqual([
      { source: 'paid_jobs_by_trade', trade: 'painting', value: 2 },
      { source: 'diary_room', trade: 'carpentry', value: expect.any(Number) },
      { source: 'live_offer', trade: null, value: 14 },
    ]);
    expect(asked[0]!.angles[0]!.work).toContain('painting walls and ceilings');
    expect(asked[0]!.rivals).toEqual([
      { advertiser: 'Castle Handyman Services', words: 'Odd jobs sorted this week.' },
    ]);

    const [draft] = await drafts(business);
    const fields = draft!.fields as CampaignDraftFields;
    expect(fields.month).toBe('2027-02');
    expect(fields.angles.map(({ source, trade, photo }) => ({ source, trade, photo }))).toEqual([
      { source: 'paid_jobs_by_trade', trade: 'painting', photo: 'job-shelf.webp' },
      { source: 'diary_room', trade: 'carpentry', photo: 'job-shelf.webp' },
      { source: 'live_offer', trade: null, photo: 'job-shelf.webp' },
    ]);
    expect(fields.angles.every((angle) => Object.hasOwn(CAMPAIGN_PHOTOS, angle.photo))).toBe(true);
    expect(fields.angles[2]!.lines[0]).toBe('Book a job over {minimum}.');
    // The figures behind it list their jobs, and a job outside the painting page is not among them.
    const reason = draft!.reason as { figures: { source: string; jobIds: string[] }[] };
    expect(reason.figures.map((figure) => figure.source)).toEqual([
      'paid_jobs_by_trade',
      'diary_room',
      'live_offer',
    ]);
    expect(reason.figures[0]!.jobIds.sort()).toEqual(painted.sort());
    expect(JSON.stringify(reason)).not.toContain(carpentry);
    expect(draft!.state).toBe('waiting');

    // One brief a month: a second run drafts nothing and asks for no words.
    const again = await run(business, drafter);
    expect(again).toEqual({ status: 'ran', drafted: [], skipped: ['campaign: already drafted this month'] });
    expect(asked).toHaveLength(1);
    expect(await drafts(business)).toHaveLength(1);
  });

  it('drafts nothing while growth drafting is off, and asks the drafter for nothing', async () => {
    const business = seeded.second;
    const { drafter, asked } = scripted();
    expect(await run(business, drafter)).toEqual({ status: 'off', drafted: [], skipped: [] });
    expect(asked).toEqual([]);
  });

  it('drafts nothing when fewer than three angles have a figure behind them', async () => {
    const business = seeded.second;
    await switchOn(business);
    await skills(business, ['painting']);
    const { drafter, asked } = scripted();
    expect(await run(business, drafter)).toEqual({
      status: 'ran',
      drafted: [],
      skipped: ['campaign: fewer than three angles have a figure behind them'],
    });
    expect(asked).toEqual([]);
  });

  it('keeps the content checks over the drafter: words that make up a review are refused and nothing is saved', async () => {
    const business = seeded.second;
    await skills(business, ['painting', 'carpentry', 'guttering'], new Date(NOW.getTime() + 60_000));
    const { drafter } = scripted((brief) =>
      brief.angles.map((angle) => ({
        headline: angle.trade ? 'Rated five stars by customers' : 'One small job on us',
        lines: ['A vetted handyman comes to you.', 'Tell us what needs doing.'] as [string, string],
      })),
    );
    const report = await run(business, drafter, '2027-03-01');
    expect(report.drafted).toEqual([]);
    expect(report.skipped).toEqual([
      expect.stringContaining('campaign: refused (content): angle 1 headline quotes a review'),
    ]);
    expect(await drafts(business)).toEqual([]);
  });
});

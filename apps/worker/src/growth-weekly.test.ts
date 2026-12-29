/**
 * Intent: HAO-1300's growth skill is woken by the queue's `growth.weekly` job and drafts only while the
 * founder has switched `growth.drafting` on. Run as the production worker runs it: the job claimed by
 * the real worker, with a scripted drafter that counts how often it is asked.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  partyActor,
  type GrowthDrafter,
  type GrowthPageBrief,
  type PageDraftFields,
} from '@handy-os/contracts';
import { enqueueJob, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeProviders } from '@handy-os/comms/testing';
import { createFakePaymentProvider } from '@handy-os/money';
import { lapseGrowthDrafts, setGrowthDrafting } from '@handy-os/orchestration';
import { setStandingDay } from '@handy-os/scheduling';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

const MONDAY = new Date('2026-12-14T07:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;
let clock = MONDAY;
const asked: GrowthPageBrief[] = [];

/** Set by a test: runs while the model is being asked, as the founder's click could. */
let whileAsking: (() => Promise<void>) | null = null;

const drafter: GrowthDrafter = {
  draftPage: async (brief): Promise<PageDraftFields> => {
    asked.push(brief);
    await whileAsking?.();
    return {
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
    };
  },
  draftOffer: async () => null,
};

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  for (const dayOfWeek of [1, 2, 3, 4, 5])
    await withBusiness(t.db, seeded.first, (scope) =>
      setStandingDay(
        scope,
        {
          partyId: seeded.first.parties.contractor,
          dayOfWeek,
          startTime: '09:00',
          endTime: '18:00',
          isActive: true,
          by: partyActor(seeded.first.parties.owner),
        },
        MONDAY,
      ),
    );
  await withBusiness(t.db, seeded.first, (scope) =>
    lapseGrowthDrafts(scope, new Date(MONDAY.getTime() + 400 * 86_400_000)),
  );
}, 180_000);
afterAll(() => t.close());

const wake = async (runOn: string, tag = 'first') => {
  await withBusiness(t.db, seeded.first, (scope) =>
    enqueueJob(
      scope,
      { type: 'growth.weekly', payload: { runOn }, dedupeKey: `test:${runOn}:${tag}`, runAt: clock },
      clock,
    ),
  );
  const providers = createFakeProviders();
  await createWorker({
    db: t.db,
    clock: () => clock,
    handlers: queueHandlers({
      db: t.db,
      providers,
      comms: { providers, now: () => clock },
      payments: createFakePaymentProvider(),
      growthDrafter: drafter,
    }),
  }).runDue();
};

const drafts = async (businessId: string) =>
  (
    await t.admin<{ n: number }>(
      `select count(*)::int as n from growth_drafts where business_id = $1 and state = 'waiting'`,
      [businessId],
    )
  )[0]!.n;

describe('the growth weekly wake on the worker', () => {
  it('drafts nothing and asks the drafter nothing while growth.drafting is off', async () => {
    await wake('2026-12-14');
    expect(asked).toHaveLength(0);
    expect(await drafts(seeded.first.businessId)).toBe(0);
  });

  it('drafts for the founder once they have switched it on, and only for that business', async () => {
    await withBusiness(t.db, seeded.first, (scope) =>
      setGrowthDrafting(scope, true, partyActor(seeded.first.parties.owner), clock),
    );
    const secondBefore = await drafts(seeded.second.businessId);
    clock = new Date(MONDAY.getTime() + 7 * 86_400_000);
    await wake('2026-12-21');
    expect(asked).toHaveLength(1);
    expect(await drafts(seeded.first.businessId)).toBe(1);
    expect(await drafts(seeded.second.businessId)).toBe(secondBefore);
  });

  it('drafts a week once however often it is delivered', async () => {
    const before = await drafts(seeded.first.businessId);
    await wake('2026-12-21', 'again');
    expect(await drafts(seeded.first.businessId)).toBe(before);
    expect(asked).toHaveLength(1);
  });

  it('saves nothing when the founder switches it off while the words are being written', async () => {
    const before = await drafts(seeded.first.businessId);
    whileAsking = () =>
      withBusiness(t.db, seeded.first, async (scope) => {
        await setGrowthDrafting(scope, false, partyActor(seeded.first.parties.owner), clock);
      });
    clock = new Date(MONDAY.getTime() + 14 * 86_400_000);
    await wake('2026-12-28');
    whileAsking = null;
    expect(asked).toHaveLength(2);
    expect(await drafts(seeded.first.businessId)).toBe(before);
  });
});

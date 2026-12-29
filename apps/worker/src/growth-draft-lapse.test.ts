/**
 * Intent: a growth draft nobody answers lapses after fourteen days with no later save or verdict to
 * carry it (the growth skill plan). Run as the production worker runs it: the draft's own delayed
 * queue job, claimed by the real worker once it is due.
 *
 * The embedded test Postgres with its two seeded businesses; everyone here is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { createFakeProviders } from '@handy-os/comms/testing';
import { createFakePaymentProvider } from '@handy-os/money';
import { saveGrowthDraft } from '@handy-os/orchestration';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

const START = new Date('2026-12-08T07:00:00Z');
const DAY = 86_400_000;
let t: TestDatabase;
let clock = START;

beforeAll(async () => {
  t = await createTestDatabase();
}, 120_000);
afterAll(() => t.close());

describe('the growth draft lapse on the worker', () => {
  it('leaves a waiting draft until its fourteenth day, then lapses it once, with nothing else written', async () => {
    const business = (await seedTestBusinesses(t.db)).first;
    const draft = await withBusiness(t.db, business, (scope) =>
      saveGrowthDraft(scope, {
        draft: {
          kind: 'offer',
          fields: {
            name: 'Spring tidy-up',
            pageWords: 'Book a job over {minimum} and get one small job on us.',
            whatsappWords: 'Hi Handy, I would like the offer',
            startDay: '2027-03-01',
            endDay: '2027-03-21',
            snow: false,
          },
        },
        reason: {
          figures: [{ source: 'paid_jobs_by_offer', label: 'Paid jobs', value: 1, jobIds: [business.jobId] }],
        },
        by: agentActor('handy'),
        now: START,
        idempotencyKey: 'worker-lapse',
      }),
    );
    const providers = createFakeProviders();
    const worker = createWorker({
      db: t.db,
      clock: () => clock,
      handlers: queueHandlers({
        db: t.db,
        providers,
        comms: { providers, now: () => clock },
        payments: createFakePaymentProvider(),
      }),
    });
    const state = async () =>
      (
        await t.admin<{ state: string; events: number }>(
          `select g.state, (select count(*)::int from events e where e.business_id = g.business_id
             and e.type = 'growth_draft.lapsed' and e.subject_id = g.id) as events
           from growth_drafts g where g.business_id = $1 and g.id = $2`,
          [business.businessId, draft.id],
        )
      )[0];

    clock = new Date(START.getTime() + 14 * DAY - 1);
    await worker.runDue();
    expect(await state()).toEqual({ state: 'waiting', events: 0 });

    clock = new Date(START.getTime() + 14 * DAY);
    await worker.runDue();
    expect(await state()).toEqual({ state: 'lapsed', events: 1 });

    clock = new Date(START.getTime() + 15 * DAY);
    await worker.runDue();
    expect(await state()).toEqual({ state: 'lapsed', events: 1 });
  });
});

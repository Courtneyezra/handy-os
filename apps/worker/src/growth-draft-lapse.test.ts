/**
 * Intent: a growth draft nobody answers lapses after fourteen days with no later save or verdict to
 * carry it (the growth skill plan). Run as the production worker runs it: the draft's own delayed
 * queue job, claimed by the real worker once it is due.
 *
 * The embedded test Postgres with its two seeded businesses; everyone here is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentActor, partyActor, type GrowthDraftInput } from '@handy-os/contracts';
import { longPageDraft } from '@handy-os/contracts/testing';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { createFakeProviders } from '@handy-os/comms/testing';
import { createFakePaymentProvider } from '@handy-os/money';
import { savePagePreviewEdit, saveGrowthDraft } from '@handy-os/orchestration';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

const START = new Date('2026-12-08T07:00:00Z');
const DAY = 86_400_000;
let t: TestDatabase;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
let clock = START;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

describe('the growth draft lapse on the worker', () => {
  it('leaves a waiting draft until its fourteenth day, then lapses it once, with nothing else written', async () => {
    const business = seeded.first;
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

  it('deletes the unsaved words of a preview link at its expiry from the queue alone, keeping a newer link’s copy until its own', async () => {
    const business = seeded.second;
    const HOUR = 3_600_000;
    const draft = await withBusiness(t.db, business, (scope) =>
      saveGrowthDraft(scope, {
        draft: longPageDraft('Gedling'),
        reason: {
          figures: [{ source: 'paid_jobs_by_offer', label: 'Paid jobs', value: 1, jobIds: [business.jobId] }],
        },
        by: agentActor('handy'),
        now: START,
        idempotencyKey: 'worker-preview-clear',
      }),
    );
    const edit = (
      longPageDraft('Gedling', { title: 'Words kept for a preview' }) as Extract<
        GrowthDraftInput,
        { kind: 'page' }
      >
    ).fields;
    const keep = (at: Date, hours: number) =>
      withBusiness(t.db, business, (scope) =>
        savePagePreviewEdit(
          scope,
          draft.id,
          edit,
          new Date(at.getTime() + hours * HOUR),
          partyActor(business.parties.owner),
          at,
        ),
      );
    await keep(START, 48);
    // A newer link replaces the copy; the first link's own deadline then passes.
    const later = new Date(START.getTime() + 10 * HOUR);
    await keep(later, 48);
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
    const stored = async () =>
      (
        await t.admin<{ kept: boolean; title: string }>(
          `select preview_edit is not null as kept, fields->>'title' as title from growth_drafts where business_id = $1 and id = $2`,
          [business.businessId, draft.id],
        )
      )[0]!;
    const saved = (await stored()).title;
    clock = new Date(START.getTime() + 47 * HOUR);
    await worker.runDue();
    expect((await stored()).kept).toBe(true);
    clock = new Date(START.getTime() + 49 * HOUR);
    await worker.runDue();
    expect((await stored()).kept).toBe(true);
    clock = new Date(later.getTime() + 48 * HOUR);
    await worker.runDue();
    expect(await stored()).toEqual({ kept: false, title: saved });
  });
});

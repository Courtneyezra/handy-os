/**
 * The measuring agent's weekly run over real quote links in the embedded database (HAO-611 piece 8):
 * 112 invented links opened under two page tests, some paid for. The run reads them from the event
 * record, moves one split toward the version that books more, stops one that books clearly worse,
 * writes both as the agent with the counts it read, keeps the stop five weeks later, when the stopped version's links
 * have aged out and only the other version has new ones, and writes no price. Undoing the stop reopens it.
 *
 * Invented data on the quote fixture; no keys and no network.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentActor, partyActor, type QuotePageVariation } from '@handy-os/contracts';
import { appendEvent, readSettingHistory, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  editMeasuringAgent,
  loadMeasuringAgentConfig,
  loadQuotePageConfig,
  recordQuotePageInteraction,
  runMeasuringAgent,
} from '@handy-os/quoting';
import { count, gt, max } from 'drizzle-orm';
import { seedFixtureHandyman, seedQuoteFixture } from '../quote-fixtures';

const DAY = 86_400_000;
const founder = partyActor('00000000-0000-4000-8000-000000000001');
const opened = new Date(Date.now() - 5 * DAY);

let t: TestDatabase;
let seeded: SeededBusinesses;

// Pages and bar themes crossed, 28 links each. Express books 7 of 56 and live 23 of 56: live is
// ahead. The dark bar books 26 of 56 and the light bar 4 of 56: the light bar is clearly below.
const CELLS: { page: 'express' | 'live'; barTheme: 'dark' | 'light'; booked: number }[] = [
  { page: 'express', barTheme: 'dark', booked: 6 },
  { page: 'express', barTheme: 'light', booked: 1 },
  { page: 'live', barTheme: 'dark', booked: 20 },
  { page: 'live', barTheme: 'light', booked: 3 },
];
const PER_CELL = 28;

async function seedLink(
  handyman: Awaited<ReturnType<typeof seedFixtureHandyman>>,
  n: number,
  cell: { page: 'express' | 'live'; barTheme: 'dark' | 'light' },
  paid: boolean,
  at: Date,
) {
  const quote = await seedQuoteFixture(t.db, seeded.first, { handyman, title: `Link ${n}` });
  const shown: QuotePageVariation = {
    page: cell.page,
    defaultDay: 'preset',
    barTheme: cell.barTheme,
    giftCard: 'shown',
  };
  await withBusiness(t.db, seeded.first, async (scope) => {
    await recordQuotePageInteraction(
      scope,
      {
        versionId: quote.versionId,
        name: 'quote_opened',
        detail: {},
        variation: shown,
        by: agentActor('test_page'),
      },
      at,
    );
    if (paid)
      await appendEvent(scope, {
        type: 'checkout.paid',
        actor: agentActor('test_page'),
        subjectId: crypto.randomUUID(),
        jobId: quote.jobId,
        payload: { invoiceId: crypto.randomUUID(), paymentId: crypto.randomUUID() },
        idempotencyKey: `test-paid:${quote.jobId}`,
        occurredAt: at,
      });
  });
}

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', opened);
  await withBusiness(t.db, seeded.first, async (scope) => {
    const stored = await loadQuotePageConfig(scope);
    // Dated before the opens: a link counts only for a test that was running when it was opened.
    await writeSetting(scope, {
      key: 'quoting.quote_page',
      value: { ...stored, experiments: { ...stored.experiments, page: true, barTheme: true } },
      by: founder,
      reason: 'test: run two tests',
      at: new Date(opened.getTime() - DAY),
    });
  });
  let n = 0;
  for (const cell of CELLS)
    for (let i = 0; i < PER_CELL; i++) await seedLink(handyman, n++, cell, i < cell.booked, opened);
}, 600_000);
afterAll(() => t.close());

const run = (at: Date, runOn: string) =>
  withBusiness(t.db, seeded.first, (scope) => runMeasuringAgent(scope, at, runOn));
const weights = async () => (await withBusiness(t.db, seeded.first, loadMeasuringAgentConfig)).weights;

describe('the weekly run over real links', () => {
  // Intent: HAO-611 piece 8: "shifts quotes between versions you approved, and reports weekly",
  // touching no price.
  it('moves a split toward the winner, stops the worse variant, logs the counts as the agent, and writes no price', async () => {
    const versions = () =>
      withBusiness(t.db, seeded.first, async (scope) => {
        const [row] = await scope.tx.select({ n: count() }).from(schema.quoteVersions);
        return row!.n;
      });
    const before = await versions();
    const lastSeq = await withBusiness(t.db, seeded.first, async (scope) => {
      const [row] = await scope.tx.select({ n: max(schema.events.seq) }).from(schema.events);
      return row!.n!;
    });

    const report = await run(new Date(), '2026-12-07');

    expect(report.tests.map((x) => [x.test, x.outcome])).toEqual([
      ['page', 'moved'],
      ['barTheme', 'moved'],
    ]);
    expect(report.tests[0]!.pooled).toEqual({
      express: { opened: 56, booked: 7 },
      live: { opened: 56, booked: 23 },
    });
    const set = await weights();
    expect(set.page?.unknown).toEqual({ express: 30, live: 70 });
    expect(set.barTheme?.unknown).toEqual({ dark: 100, light: 0 });
    expect(report.tests[1]!.groups.find((g) => g.group === 'unknown')!.stopped).toEqual(['light']);

    const history = await withBusiness(t.db, seeded.first, (scope) =>
      readSettingHistory(scope, 'quoting.measuring_agent'),
    );
    expect(history[0]).toMatchObject({
      changedBy: 'agent:quote_measuring',
      reason: 'Weekly run: page moved, barTheme moved',
    });

    expect(await versions()).toBe(before);
    const added = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ type: schema.events.type, actor: schema.events.actor })
        .from(schema.events)
        .where(gt(schema.events.seq, lastSeq)),
    );
    expect(new Set(added.map((e) => e.type))).toEqual(
      new Set(['setting.changed', 'setting.version_recorded']),
    );
    expect(new Set(added.map((e) => e.actor))).toEqual(new Set(['agent:quote_measuring']));
  });

  // Intent: the captain's ruling, "It stays stopped until you undo the stop".
  it('keeps the stop five weeks later, when only the other version has new links, until the founder undoes it', async () => {
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Alex Sample', opened);
    const later = new Date(Date.now() + 35 * DAY);
    // Opened 25 days before that run, inside its window; none under the stopped light bar.
    const fresh = new Date(later.getTime() - 25 * DAY);
    for (let i = 0; i < 120; i++)
      await seedLink(handyman, 1000 + i, { page: 'express', barTheme: 'dark' }, i < 30, fresh);
    const second = await run(later, later.toISOString().slice(0, 10));
    expect(second.tests.find((x) => x.test === 'barTheme')?.outcome).not.toBe('too_little_data');
    expect((await weights()).barTheme?.unknown).toEqual({ dark: 100, light: 0 });
    // Groups with no links of their own follow the pooled result, which gives the version no
    // opened links no lift: they move toward even, about 45, and never reach it.
    for (const group of ['own_home', 'landlord', 'managing_agent', 'business_premises'] as const)
      expect((await weights()).barTheme?.[group]?.light).toBeLessThan(50);

    const undo = () =>
      withBusiness(t.db, seeded.first, (scope) =>
        editMeasuringAgent(scope, { action: 'undo', test: 'barTheme' }, founder),
      );
    // The second run also moved the other groups (toward even), so the first undo takes back that move and the
    // stop still stands; the next undo takes back the stop itself.
    await undo();
    expect((await weights()).barTheme?.unknown).toEqual({ dark: 100, light: 0 });
    await undo();
    expect((await weights()).barTheme).toBeUndefined();
  }, 180_000);
});

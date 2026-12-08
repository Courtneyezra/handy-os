/**
 * Prices that follow the customer, through the real price writer and the weekly run in the embedded
 * database (HAO-611 piece 12; the captain chose "contextual, no fixed cap: the agent sets each price,
 * widening as bookings prove it"). Invented quotes on the quote fixture; no keys and no network.
 *
 *   - off, which is the default, every quote prices as before and records no factor;
 *   - on, a quote's labour moves by its cell's factor, the factor is frozen on the version, and a quote
 *     already drafted keeps its price when the setting changes;
 *   - the weekly run reads 120 opened links priced at three factors: it moves the centre one step toward
 *     the price that earns more per opened link, does it as the agent with the counts it read, and
 *     widens the reach only when that move arrives at the edge;
 *   - the founder cannot switch it on without saying the price paragraph's wording is signed off.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentActor, partyActor } from '@handy-os/contracts';
import { appendEvent, readSettingHistory, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  CustomerPriceEditRefused,
  editCustomerPrice,
  loadCustomerPriceConfig,
  recordQuotePageInteraction,
  runCustomerPrice,
} from '@handy-os/quoting';
import { eq } from 'drizzle-orm';
import { seedFixtureHandyman, seedQuoteFixture } from '../quote-fixtures';

const DAY = 86_400_000;
const founder = partyActor('00000000-0000-4000-8000-000000000001');
const opened = new Date(Date.now() - 5 * DAY);

let t: TestDatabase;
let seeded: SeededBusinesses;
let handyman: Awaited<ReturnType<typeof seedFixtureHandyman>>;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', opened);
}, 120_000);
afterAll(() => t.close());

const setConfig = (patch: Record<string, unknown>, at = new Date(opened.getTime() - DAY)) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const stored = await loadCustomerPriceConfig(scope);
    await writeSetting(scope, {
      key: 'quoting.customer_price',
      value: { ...stored, ...patch },
      by: founder,
      reason: 'test',
      at,
    });
  });

async function draft(n: number) {
  const q = await seedQuoteFixture(t.db, seeded.first, {
    handyman,
    title: `Link ${n}`,
    choice: { explanation: 'x' },
  });
  const version = await withBusiness(t.db, seeded.first, async (scope) => {
    const [v] = await scope.tx
      .select({
        total: schema.quoteVersions.totalPence,
        labour: schema.quoteVersions.labourPence,
        pricing: schema.quoteVersions.pricing,
      })
      .from(schema.quoteVersions)
      .where(eq(schema.quoteVersions.id, q.versionId));
    return v!;
  });
  const basis = (
    version.pricing as {
      factorBasis?: { inputs?: { customerPrice?: { cell: string; bps: number; reachBps: number } } };
    }
  ).factorBasis;
  return { ...q, total: version.total, labour: version.labour, customerPrice: basis?.inputs?.customerPrice };
}

describe('prices that follow the customer', () => {
  it('prices as before and records no factor while the setting is off', async () => {
    const a = await draft(0);
    expect(a.customerPrice).toBeUndefined();
    expect(a.total).toBeGreaterThan(0);
  });

  it('moves labour by the cell factor when on, and freezes it on the version', async () => {
    const off = await draft(1);
    await setConfig({
      mode: 'apply',
      noticeLive: true,
      reachBps: 200,
      centres: { 'unknown:other:new': 200 },
    });
    const on = await draft(2);
    expect(on.customerPrice).toMatchObject({ cell: 'unknown:other:new', reachBps: 200 });
    expect(on.customerPrice!.bps).toBeGreaterThanOrEqual(100);
    expect(on.customerPrice!.bps).toBeLessThanOrEqual(200);
    // Labour moves by the factor; the total then rounds to whole pounds, so it can differ by under £1 more.
    const moved = on.total - off.total;
    expect(moved).toBeGreaterThanOrEqual(Math.round((off.labour * on.customerPrice!.bps) / 10_000) - 100);
    expect(moved).toBeLessThanOrEqual(Math.round((off.labour * on.customerPrice!.bps) / 10_000) + 100);
    expect(moved).toBeGreaterThan(0);
  });

  it('moves the centre one step toward the price that earns more, as the agent, and the founder can lock and undo it', async () => {
    const CELL = 'unknown:other:new';
    await setConfig({ mode: 'off' }, new Date());
    // One customer, so one offset: a centre of `target - offset` prices every link at `target`.
    await setConfig({ mode: 'apply', reachBps: 1_000, centres: { [CELL]: 0 } }, new Date());
    const offset = (await draft(100)).customerPrice!.bps;
    const PER_ARM = 40;
    // Opened and paid for at three prices a step apart: the dearest books 20 of 40, the others 8 of 40.
    const arms = [
      { target: -100, booked: 8 },
      { target: 0, booked: 8 },
      { target: 100, booked: 20 },
    ];
    let n = 200;
    for (const arm of arms) {
      await setConfig({ centres: { [CELL]: arm.target - offset } }, new Date());
      for (let i = 0; i < PER_ARM; i++) {
        const link = await draft(n++);
        expect(link.customerPrice!.bps).toBe(arm.target);
        await withBusiness(t.db, seeded.first, async (scope) => {
          await recordQuotePageInteraction(
            scope,
            {
              versionId: link.versionId,
              name: 'quote_opened',
              detail: {},
              variation: { page: 'express', defaultDay: 'preset', barTheme: 'dark', giftCard: 'shown' },
              by: agentActor('test_page'),
            },
            opened,
          );
          if (i < arm.booked)
            await appendEvent(scope, {
              type: 'checkout.paid',
              actor: agentActor('test_page'),
              subjectId: crypto.randomUUID(),
              jobId: link.jobId,
              payload: { invoiceId: crypto.randomUUID(), paymentId: crypto.randomUUID() },
              idempotencyKey: `test-paid:${link.jobId}`,
              occurredAt: opened,
            });
        });
      }
    }
    await setConfig({ reachBps: 200, centres: {} }, new Date());

    const report = await withBusiness(t.db, seeded.first, (scope) =>
      runCustomerPrice(scope, new Date(), '2026-12-07'),
    );
    const cell = report!.cells.find((c) => c.cell === CELL)!;
    expect(cell).toMatchObject({ outcome: 'moved', from: 0, to: 100 });
    expect(cell.arms.map((a) => [a.bps, a.opened, a.booked])).toEqual([
      [-100, PER_ARM, 8],
      [0, PER_ARM, 8],
      [100, PER_ARM, 20],
    ]);
    expect(report!.reachTo).toBe(200);
    const history = await withBusiness(t.db, seeded.first, (scope) =>
      readSettingHistory(scope, 'quoting.customer_price'),
    );
    expect(history[0]).toMatchObject({ changedBy: 'agent:customer_price' });
    // A second delivery of the same Monday's job answers as it was and moves nothing more.
    const again = await withBusiness(t.db, seeded.first, (scope) =>
      runCustomerPrice(scope, new Date(), '2026-12-07'),
    );
    expect(again).toEqual(report);
    expect((await withBusiness(t.db, seeded.first, loadCustomerPriceConfig)).centres[CELL]).toBe(100);

    // Undo restores the centre from before the agent's change, and locks it against the next run.
    await withBusiness(t.db, seeded.first, (scope) => editCustomerPrice(scope, { action: 'undo' }, founder));
    const undone = await withBusiness(t.db, seeded.first, loadCustomerPriceConfig);
    expect(undone.centres[CELL] ?? 0).toBe(0);
    expect(undone.locked).toBe(true);
    const locked = await withBusiness(t.db, seeded.first, (scope) =>
      runCustomerPrice(scope, new Date(), '2026-12-14'),
    );
    expect(locked).toEqual(undone.report);
    expect((await withBusiness(t.db, seeded.first, loadCustomerPriceConfig)).centres[CELL] ?? 0).toBe(0);
  }, 600_000);

  it('refuses to switch on without the founder’s word that the notice paragraph is signed off', async () => {
    await setConfig({ mode: 'off', locked: false }, new Date());
    await expect(
      withBusiness(t.db, seeded.first, (scope) =>
        editCustomerPrice(scope, { action: 'mode', mode: 'apply', noticeLive: false }, founder),
      ),
    ).rejects.toBeInstanceOf(CustomerPriceEditRefused);
    expect((await withBusiness(t.db, seeded.first, loadCustomerPriceConfig)).mode).toBe('off');
  });

  // Intent: the captain's guardrail "never below the contribution floor". The deepest factor the setting
  // allows (the whole of the labour) cannot take the draft under the floor here: the price stops at the
  // fixture's smallest charge, £95, and the economics check holds nothing for Ben. A draft the check does
  // fail is held for Ben on a `quote_economics` card, as the existing economics tests prove.
  it('stops at the smallest charge under the deepest factor, and the draft clears the contribution floor', async () => {
    await setConfig({
      mode: 'apply',
      noticeLive: true,
      reachBps: 10_000,
      centres: { 'unknown:other:new': -10_000 },
    });
    const deepest = await draft(90);
    expect(deepest.customerPrice!.bps).toBeLessThanOrEqual(-9_000);
    expect(deepest.total).toBe(9_500);
    const held = await t.admin<{ reason: string }>(
      'select reason from exceptions where business_id = $1 and reason = $2',
      [seeded.first.businessId, 'quote_economics'],
    );
    expect(held).toEqual([]);
  });
});

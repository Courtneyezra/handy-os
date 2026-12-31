/**
 * Quiet date discounts through the one price writer (HAO-1822 part 7). The captain's words:
 * a per-date discount beside the route band, at most 5% of labour (30 pounds at most to start), and no rise for a busy date,
 * frozen on the version; never below the contribution floor, never moving a price already quoted, the
 * 3% full-payment saving and the handyman's pay untouched; off by default with a kill switch and the
 * standard-price holdout. An embedded Postgres.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { paymentPlan, paymentTermsOf } from '@handy-os/money';
import { setTypedDay } from '@handy-os/scheduling';
import { DEFAULT_COMMERCIAL_POLICY } from '@handy-os/domain';
import { commercialCohort } from './commercial-policy';
import { chargeQuoteChoice, datePenceFor } from './choice-charge';
import { setCostAssumptions } from './economics';
import { flexOptionsOf, type FlexDay } from './flex-options';
import { dateRouteChosenOf, payOf } from './pay';
import {
  approveOrEditQuote,
  decideQuoteLines,
  draftAgentQuote,
  recordDateRouteChoice,
  renewQuoteFlexDays,
  setQuoteFlexDays,
} from './price-writer';
import { setQuotingSetting } from './quote-agent-settings';
import { createQuoteLink } from './quote-links';
import { loadQuoteVersion } from './quotes';

const TEST = systemActor('test');
const NOW = new Date('2026-11-04T10:00:00Z');
const DAYS = ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-16'];

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await withBusiness(t.db, business, async (scope) => {
    for (const day of DAYS)
      await setTypedDay(
        scope,
        { partyId: business.parties.contractor, day, isAvailable: true, by: TEST },
        NOW,
      );
  });
});
afterAll(() => t.close());

const setDatePrices = (value: { mode: 'off' | 'busy_quiet'; killed: boolean }) =>
  withBusiness(t.db, business, (scope) => setQuotingSetting(scope, 'quoting.date_prices', value, TEST));
/**
 * Sends the test customer to the standard-price holdout or out of it, by the salt the hash of their
 * identity is drawn with: the holdout is the share of customers its basis points name.
 */
const putCustomer = (cohort: 'standard' | 'treatment') =>
  withBusiness(t.db, business, async (scope) => {
    for (let n = 0; n < 200; n++) {
      const commercial = { holdoutBps: 2000, assignmentSalt: `test-${n}` };
      const policy = { ...DEFAULT_COMMERCIAL_POLICY, ...commercial };
      if (commercialCohort(scope.businessId, business.parties.customer, policy) === cohort)
        return setQuotingSetting(scope, 'quoting.price_factors', { commercial }, TEST);
    }
    throw new Error(`no salt puts the test customer in ${cohort}`);
  });

// Everyone is a treatment customer unless a test sends them to the standard-price holdout.
beforeEach(async () => {
  await setDatePrices({ mode: 'busy_quiet', killed: false });
  await putCustomer('treatment');
});

const day = (
  date: string,
  fullnessBps?: number,
  route = { jobsThatDay: 2, addedDriveMinutes: 3 },
): FlexDay => ({
  date,
  routeReason: `${date}: route`,
  ...route,
  ...(fullnessBps === undefined ? {} : { fullnessBps }),
});

async function drafted(
  timeframe?: { urgency: 'urgent'; byDate: null; label: string },
  eitherOr = false,
): Promise<{ jobId: string; versionId: string }> {
  const jobId = await withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'A dripping tap',
      requestedByPartyId: business.parties.customer,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: TEST,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    const id = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: business.parties.customer,
      stage: 'scoping',
      ...(timeframe ? { customerTimeframe: timeframe } : {}),
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: TEST,
      subjectId: id,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `test:job:${id}`,
      jobId: id,
    });
    const assignmentId = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId: id,
      contractorPartyId: business.parties.contractor,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: TEST,
      subjectId: assignmentId,
      payload: { jobId: id, contractorPartyId: business.parties.contractor, role: 'lead' },
      idempotencyKey: `test:assignment:${assignmentId}`,
      jobId: id,
    });
    return id;
  });
  const draft = await draftAgentQuote(
    t.db,
    business,
    {
      jobId,
      pricedForPartyId: business.parties.contractor,
      lines: [
        {
          lineKey: 'tap',
          description: 'Fix the tap',
          category: 'plumbing_minor',
          minutes: 60,
          materials: [],
          confidence: 0.8,
          assumptions: [],
        },
        ...(eitherOr
          ? [
              {
                lineKey: 'tap_new',
                insteadOf: 'tap',
                description: 'Fit a new tap instead',
                category: 'plumbing_minor' as const,
                minutes: 90,
                materials: [],
                confidence: 0.8,
                assumptions: [],
              },
            ]
          : []),
      ],
      openQuestions: [],
      explanation: 'One small job.',
      flexDays: { pick_a_day: [day(DAYS[0]!)] },
      attemptKey: `test:${jobId}`,
    },
    NOW,
  );
  return { jobId, versionId: draft.versionId };
}

const withEitherOr = () => drafted(undefined, true);

const load = (versionId: string) =>
  withBusiness(t.db, business, async (scope) => (await loadQuoteVersion(scope, versionId))!);
const pick = async (versionId: string) =>
  flexOptionsOf((await load(versionId)).flexOptions)!.tiers.find((o) => o.tier === 'pick_a_day')!;
const dateOf = async (versionId: string, date: string) =>
  (await pick(versionId)).days.find((d) => d.date === date)?.band?.date;
const renew = (versionId: string, days: FlexDay[], minutes = 60) =>
  renewQuoteFlexDays(
    t.db,
    business,
    {
      versionId,
      pricedFor: partyActor(business.parties.contractor),
      minutes,
      days: { pick_a_day: days },
    },
    NOW,
  );
const labourOf = async (versionId: string) => {
  const version = await load(versionId);
  return version.labourPence - version.discountPence;
};

const setDays = (versionId: string, days: FlexDay[]) =>
  setQuoteFlexDays(
    t.db,
    business,
    {
      versionId,
      pricedFor: partyActor(business.parties.contractor),
      minutes: 60,
      days: { pick_a_day: days },
    },
    NOW,
  );

describe('the first offer of a draft nobody has seen (HAO-1822 part 7: a fixed quiet-day discount on first offer)', () => {
  it('prices a date its draft froze with a route band alone', async () => {
    const { versionId } = await drafted();
    expect((await pick(versionId)).days.map((d) => d.date)).toEqual([DAYS[0]]);
    expect(await setDays(versionId, [day(DAYS[0]!, 1000), day(DAYS[1]!, 3000)])).toBe(true);
    expect(await dateOf(versionId, DAYS[0]!)).toMatchObject({ fullnessBps: 1000 });
    expect((await dateOf(versionId, DAYS[0]!))!.pence).toBeLessThan(0);
    expect((await dateOf(versionId, DAYS[1]!))!.pence).toBeLessThan(0);
  });
});

describe('only a date the customer can be offered is priced (HAO-1195)', () => {
  it('leaves a date beyond an urgent customer’s window at the standard price', async () => {
    const { versionId } = await drafted({ urgency: 'urgent', byDate: null, label: 'As soon as possible' });
    // Urgent keeps dates to today and the next two days; every test date is days past that.
    await renew(versionId, [day(DAYS[1]!, 1000)]);
    expect(await dateOf(versionId, DAYS[1]!)).toBeUndefined();
    expect((await pick(versionId)).days.map((d) => d.date)).toContain(DAYS[1]);
  });
});

describe('quiet dates, stored by the price writer', () => {
  it('prices a quiet date down inside the bounds, with a reason, and leaves a busy or middle date alone', async () => {
    const { versionId } = await drafted();
    await renew(versionId, [day(DAYS[1]!, 9500), day(DAYS[2]!, 1000), day(DAYS[3]!, 5500)]);
    const labour = await labourOf(versionId);
    const quiet = await dateOf(versionId, DAYS[2]!);
    // 5% of the labour off, in whole pounds toward zero, under 30 pounds.
    expect(quiet).toMatchObject({
      pence: -Math.trunc(Math.round(labour * 0.05) / 100) * 100,
      fullnessBps: 1000,
    });
    expect(quiet!.pence).toBeGreaterThanOrEqual(-3000);
    expect(quiet!.reason).toMatch(/quiet day/i);
    // A busy date is never made dearer.
    expect(await dateOf(versionId, DAYS[1]!)).toBeUndefined();
    expect(await dateOf(versionId, DAYS[3]!)).toBeUndefined();
    // The engine's figure is not stored on the day; the band holds what was priced.
    expect((await pick(versionId)).days.every((d) => d.fullnessBps === undefined)).toBe(true);
    const version = await load(versionId);
    const factors = (version.pricing as { factors: Array<{ name: string; options?: unknown }> }).factors;
    expect(factors.find((f) => f.name === 'date_route')!.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ day: DAYS[2], datePence: quiet!.pence, dateReason: quiet!.reason }),
      ]),
    );
  });

  it('gives a successor version or a desk edit no discount, and never prices it again once the customer holds the link', async () => {
    const { versionId } = await drafted();
    await renew(versionId, [day(DAYS[1]!, 1000)]);
    expect(await dateOf(versionId, DAYS[1]!)).toBeDefined();
    await withBusiness(t.db, business, async (scope) =>
      createQuoteLink(scope, { quoteId: (await loadQuoteVersion(scope, versionId))!.quoteId, by: TEST }),
    );
    const successor = await approveOrEditQuote(t.db, business, {
      versionId,
      byPartyId: business.parties.operator,
      edit: { lines: [{ lineKey: 'tap', steps: ['Isolate the water', 'Fit the new washer'] }] },
    });
    expect(successor.versionId).not.toBe(versionId);
    const next = await pick(successor.versionId);
    // The edit kept the dates on offer, so a discount carried would show.
    expect(next.days.map((d) => d.date)).toContain(DAYS[1]);
    expect(next.days.every((d) => !d.band?.date)).toBe(true);
    expect(Object.values(next.pricedBands ?? {}).every((band) => !band.date)).toBe(true);
    // The dates the customer held are not priced afresh on the successor.
    await renew(successor.versionId, [day(DAYS[1]!, 0)]);
    expect(await dateOf(successor.versionId, DAYS[1]!)).toBeUndefined();
  });

  it('prices nothing while the setting is off, killed, or the customer is in the standard-price holdout', async () => {
    const { versionId } = await drafted();
    await setDatePrices({ mode: 'off', killed: false });
    await renew(versionId, [day(DAYS[1]!, 1000)]);
    expect(await dateOf(versionId, DAYS[1]!)).toBeUndefined();
    await setDatePrices({ mode: 'busy_quiet', killed: true });
    await renew(versionId, [day(DAYS[2]!, 1000)]);
    expect(await dateOf(versionId, DAYS[2]!)).toBeUndefined();
    await setDatePrices({ mode: 'busy_quiet', killed: false });
    await putCustomer('standard');
    await renew(versionId, [day(DAYS[3]!, 1000)]);
    expect(await dateOf(versionId, DAYS[3]!)).toBeUndefined();
    // Back to a treatment customer with the switch on, the same date is priced.
    await putCustomer('treatment');
    await renew(versionId, [day(DAYS[4]!, 1000)]);
    expect(await dateOf(versionId, DAYS[4]!)).toBeDefined();
  });

  it('never moves a date already priced, nor prices one already shown at the standard price', async () => {
    const { versionId } = await drafted();
    // The customer has the quote's link, so the first date has been put to them at the standard price.
    await withBusiness(t.db, business, async (scope) =>
      createQuoteLink(scope, { quoteId: (await loadQuoteVersion(scope, versionId))!.quoteId, by: TEST }),
    );
    await renew(versionId, [day(DAYS[0]!, 1000), day(DAYS[1]!, 1000)]);
    const first = await dateOf(versionId, DAYS[1]!);
    expect(first).toBeDefined();
    // The first date was shown (stored by the draft) with no date price: a quiet reading now leaves it.
    expect(await dateOf(versionId, DAYS[0]!)).toBeUndefined();
    // A later reading of an empty diary, and a drop and return of the date, keep what it was priced at.
    await renew(versionId, [day(DAYS[1]!, 0)]);
    await renew(versionId, [day(DAYS[2]!, 5500)]);
    await renew(versionId, [day(DAYS[1]!, 0), day(DAYS[2]!, 0)]);
    expect(await dateOf(versionId, DAYS[1]!)).toEqual(first);
    expect(await dateOf(versionId, DAYS[2]!)).toBeUndefined();
  });

  it('prices only a date the version stores: one the renewal does not offer gets no price', async () => {
    const { versionId } = await drafted();
    const nobody = '00000000-0000-4000-8000-000000000001';
    // A date only another handyman's diary could take is not kept, so it is not priced.
    await renew(versionId, [day(DAYS[1]!, 1000), { ...day(DAYS[2]!, 1000), handyman: nobody }]);
    const stored = await pick(versionId);
    expect(stored.days.map((d) => d.date)).toEqual([DAYS[1]]);
    expect(Object.keys(stored.pricedBands ?? {})).not.toContain(DAYS[2]);
  });

  it('withholds a quiet date discount where it would fail the contribution floor, and still stores the date', async () => {
    const { versionId } = await drafted();
    await renew(versionId, [day(DAYS[1]!, 1000)]);
    const control = await dateOf(versionId, DAYS[1]!);
    expect(control!.pence).toBeLessThan(0);
    // Raise the cost of the visit until a discount no longer clears the floor but the standard price does.
    let withheld = false;
    for (let travel = 500; travel <= 6000 && !withheld; travel += 250) {
      const fresh = await drafted();
      await withBusiness(t.db, business, (scope) =>
        setCostAssumptions(
          scope,
          {
            version: 2,
            providerFeeBps: 150,
            providerFixedPence: 20,
            additionalTravelPence: travel,
            reserveBps: 0,
            unprofiledHandymanVat: 'not_registered',
          },
          TEST,
        ),
      );
      let renewed: boolean;
      try {
        renewed = await renew(fresh.versionId, [day(DAYS[1]!, 1000)]);
      } catch {
        break;
      }
      if (
        renewed &&
        (await pick(fresh.versionId)).days.some((d) => d.date === DAYS[1]) &&
        !(await dateOf(fresh.versionId, DAYS[1]!))
      )
        withheld = true;
    }
    await withBusiness(t.db, business, (scope) =>
      setCostAssumptions(
        scope,
        {
          version: 2,
          providerFeeBps: 150,
          providerFixedPence: 20,
          additionalTravelPence: 0,
          reserveBps: 0,
          unprofiledHandymanVat: 'not_registered',
        },
        TEST,
      ),
    );
    expect(withheld).toBe(true);
  });
});

describe('what a customer is charged and what the handyman is paid', () => {
  const accepted = ['tap'];
  const terms = paymentTermsOf(30, 3);
  const approve = (versionId: string) =>
    withBusiness(t.db, business, (scope) =>
      decideQuoteLines(scope, {
        versionId,
        declined: [],
        by: partyActor(business.parties.customer),
      }),
    );

  it('takes the quiet date off the lines beside the band, keeps the 3% full-payment saving, and leaves his pay', async () => {
    const { versionId } = await drafted();
    await renew(versionId, [day(DAYS[0]!), day(DAYS[1]!, 1000, { jobsThatDay: 0, addedDriveMinutes: 14 })]);
    await approve(versionId);
    const version = await load(versionId);
    const band = (await pick(versionId)).days.find((d) => d.date === DAYS[1])!.band!;
    const date = band.date!;
    const standard = await withBusiness(t.db, business, (scope) =>
      chargeQuoteChoice(scope, version, { accepted, tier: 'pick_a_day', day: DAYS[0]! }),
    );
    const charged = await withBusiness(t.db, business, (scope) =>
      chargeQuoteChoice(scope, version, { accepted, tier: 'pick_a_day', day: DAYS[1]! }),
    );
    const total = (c: typeof charged) => c.lines.reduce((sum, line) => sum + line.grossPence, 0);
    expect(charged.routeBandPence).toBe(band.pence);
    expect(charged.datePricePence).toBe(date.pence);
    // The first date was stored before any date price, so it carries the standard price.
    expect(standard.datePricePence).toBeUndefined();
    expect(total(charged) - total(standard)).toBe(band.pence + date.pence - standard.routeBandPence);
    // The saving for paying in full is 3% of those same lines.
    const full = paymentPlan(charged.lines, 'pay_in_full', terms);
    expect(full.discountPence).toBe(Math.round(total(charged) * 0.03));
    // His pay: the band alone, whatever the date price.
    const before = payOf(version, 50);
    await withBusiness(t.db, business, (scope) =>
      recordDateRouteChoice(scope, {
        versionId,
        day: DAYS[1]!,
        chargedPence: charged.routeBandPence,
        checkoutKey: 'c1',
        by: partyActor(business.parties.customer),
      }),
    );
    const booked = await load(versionId);
    expect(dateRouteChosenOf(booked.pricing)).toMatchObject({ bandPence: band.pence });
    // The test business is VAT registered: £3.33 of the £20 band is VAT, which stays Handy's.
    expect(band).toMatchObject({ kind: 'new_day', pence: 2000 });
    expect(payOf(booked, 50)).toBe(before + 1667);
  });
});

describe('a quiet date larger than its route charge', () => {
  it('charges the reduction off the labour and keeps the band as the handyman’s pay', async () => {
    const { versionId } = await drafted();
    await renew(versionId, [day(DAYS[1]!, 1000, { jobsThatDay: 2, addedDriveMinutes: 3 })]);
    await withBusiness(t.db, business, (scope) =>
      decideQuoteLines(scope, { versionId, declined: [], by: partyActor(business.parties.customer) }),
    );
    const version = await load(versionId);
    const band = (await pick(versionId)).days.find((d) => d.date === DAYS[1])!.band!;
    expect(band.pence).toBe(0);
    expect(band.date!.pence).toBeLessThan(0);
    const standard = await withBusiness(t.db, business, (scope) =>
      chargeQuoteChoice(scope, version, { accepted: ['tap'], tier: 'pick_a_day' }),
    );
    const quiet = await withBusiness(t.db, business, (scope) =>
      chargeQuoteChoice(scope, version, { accepted: ['tap'], tier: 'pick_a_day', day: DAYS[1]! }),
    );
    const total = (c: typeof quiet) => c.lines.reduce((sum, line) => sum + line.grossPence, 0);
    expect(total(quiet)).toBe(total(standard) + band.date!.pence);
    expect(quiet.datePricePence).toBe(band.date!.pence);
  });
});

describe('a date price read from the offer, never recomputed (HAO-1822 part 7)', () => {
  const band = (pence: number) => ({
    kind: 'nearby' as const,
    pence: 0,
    date: { pence, reason: 'r', fullnessBps: 1000 },
  });

  it('reads the amount frozen at first issue exactly, and none for a part of the scope', () => {
    expect(datePenceFor(band(-2000), false)).toBe(-2000);
    expect(datePenceFor(band(-1000), false)).toBe(-1000);
    expect(datePenceFor(band(2000), false)).toBe(0); // a stored rise is never charged
    expect(datePenceFor(band(-2000), true)).toBe(0);
    expect(datePenceFor(band(-1000), true)).toBe(0);
    expect(datePenceFor({ kind: 'nearby', pence: 500 }, false)).toBe(0);
  });

  it('charges every offered date the amount its offer stores', async () => {
    const { versionId } = await drafted();
    await renew(versionId, [
      day(DAYS[0]!, 1000),
      day(DAYS[1]!, 500),
      day(DAYS[2]!, 5000),
      day(DAYS[3]!, 1500, { jobsThatDay: 0, addedDriveMinutes: 14 }),
    ]);
    await withBusiness(t.db, business, (scope) =>
      decideQuoteLines(scope, { versionId, declined: [], by: partyActor(business.parties.customer) }),
    );
    const version = await load(versionId);
    const days = (await pick(versionId)).days;
    expect(days.some((d) => d.band?.date)).toBe(true);
    for (const offered of days) {
      const charged = await withBusiness(t.db, business, (scope) =>
        chargeQuoteChoice(scope, version, { accepted: ['tap'], tier: 'pick_a_day', day: offered.date }),
      );
      expect(charged.datePricePence ?? 0).toBe(offered.band?.date?.pence ?? 0);
    }
  });

  it('prices nothing on a quote that offers an either-or alternative', async () => {
    const { versionId } = await withEitherOr();
    expect((await load(versionId)).alternatives).toHaveLength(1);
    await renew(versionId, [day(DAYS[0]!, 1000), day(DAYS[1]!, 500)], 90);
    const offered = (await pick(versionId)).days;
    expect(offered.map((d) => d.date)).toEqual([DAYS[0], DAYS[1]]);
    expect(offered.every((d) => !d.band?.date)).toBe(true);
  });
});

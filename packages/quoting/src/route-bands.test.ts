/**
 * Pick a Day's route bands (hos-day-packer-strategy; the captain's Q1 of 27 Oct 2026, "handyman keeps
 * premium"): the one price writer prices each day it stores by what the route measured, a day stored
 * before keeps its band (the price lock), a booking's band is recorded on the version, and the
 * handyman's pay includes it. An embedded Postgres.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { setTypedDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import {
  bandedDays,
  flexOptionsOf,
  pricedBands,
  routeBanded,
  routeBandFor,
  type FlexDay,
  type FlexDays,
  type FlexOptions,
} from './flex-options';
import { dateRouteChosenOf, payOf } from './pay';
import {
  decideQuoteLines,
  draftAgentQuote,
  QuoteLinesFixedError,
  recordDateRouteChoice,
  renewQuoteFlexDays,
} from './price-writer';
import { DEFAULT_FLEX_CONFIG } from './quote-agent-settings';
import { loadQuoteVersion } from './quotes';

const TEST = systemActor('test');
const BANDS = DEFAULT_FLEX_CONFIG.tiers.find((t) => t.tier === 'pick_a_day')!.routeBands!;
const NOW = new Date('2026-11-04T10:00:00Z');
const DAYS = ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13'];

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

const day = (date: string, jobsThatDay?: number, addedDriveMinutes?: number): FlexDay => ({
  date,
  routeReason: `${date}: route`,
  ...(jobsThatDay === undefined ? {} : { jobsThatDay }),
  ...(addedDriveMinutes === undefined ? {} : { addedDriveMinutes }),
});

describe("Pick a Day's days with their bands", () => {
  it('price a measured day by its route, keep a band stored before, and leave an unmeasured day unpriced', () => {
    const banded = bandedDays(BANDS, [day(DAYS[0]!, 2, 3), day(DAYS[1]!, 0, 14), day(DAYS[2]!)]);
    expect(banded.map((d) => d.band ?? null)).toEqual([
      { kind: 'nearby', pence: 0 },
      { kind: 'new_day', pence: 2000 },
      null,
    ]);
    // Measured again with more of his work nearby, a day already stored holds the band it was shown at.
    const held = bandedDays(BANDS, [day(DAYS[1]!, 3, 2)], pricedBands({}, banded));
    expect(held[0]!.band).toEqual({ kind: 'new_day', pence: 2000 });
    // A tier without bands keeps its days as they are.
    expect(bandedDays(undefined, [day(DAYS[0]!, 2, 3)])[0]).not.toHaveProperty('band');
  });

  it('read back only from Pick a Day, and charge a banded day its band, an unstored day nothing it can price', () => {
    const stored = {
      baseTotalPence: 10_000,
      tiers: DEFAULT_FLEX_CONFIG.tiers.map((rule) => ({
        ...rule,
        // A band rule on Flex is not trusted: only Pick a Day is priced by the route.
        routeBands: BANDS,
        totalPence: 10_000,
        discountPence: 0,
        premiumPence: 0,
        premiumLabel: '',
        discountLabel: '',
        discountBasis: 'labour',
        depositPence: 3_000,
        days: bandedDays(BANDS, [day(DAYS[0]!, 1, 25)]),
      })),
    };
    const read = flexOptionsOf(stored)!;
    const pick = read.tiers.find((o) => o.tier === 'pick_a_day')!;
    expect(pick.routeBands).toEqual(BANDS);
    expect(read.tiers.find((o) => o.tier === 'flex')!.routeBands).toBeUndefined();
    expect(pick.days[0]).toMatchObject({ jobsThatDay: 1, addedDriveMinutes: 25 });
    expect(routeBandFor(pick, DAYS[0]!)).toEqual({ kind: 'worked', pence: 1000 });
    expect(routeBandFor(pick, DAYS[3]!)).toBe('unpriced');
    expect(routeBandFor({ ...pick, routeBands: undefined }, DAYS[3]!)).toBeNull();
  });
});

/** A job his, with the quote agent's draft of one line and Pick a Day's days as the route measured them. */
async function drafted(flexDays: FlexDays): Promise<{ jobId: string; versionId: string }> {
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
      ],
      openQuestions: [],
      explanation: 'One small job.',
      flexDays,
      attemptKey: `test:${jobId}`,
    },
    NOW,
  );
  return { jobId, versionId: draft.versionId };
}

const load = (versionId: string) =>
  withBusiness(t.db, business, async (scope) => (await loadQuoteVersion(scope, versionId))!);
const pickDays = (options: unknown) =>
  (options as FlexOptions).tiers.find((o) => o.tier === 'pick_a_day')!.days.map((d) => [d.date, d.band]);
const pickADay = async (versionId: string) =>
  flexOptionsOf((await load(versionId)).flexOptions)!.tiers.find((o) => o.tier === 'pick_a_day')!;
const renew = (versionId: string, pick: FlexDay[]) =>
  renewQuoteFlexDays(
    t.db,
    business,
    {
      versionId,
      pricedFor: partyActor(business.parties.contractor),
      minutes: 60,
      days: { pick_a_day: pick },
    },
    NOW,
  );

describe("the price writer and Pick a Day's route bands", () => {
  it('stores each day with its band and records the bands, and a renewal holds a band already shown', async () => {
    const { versionId } = await drafted({
      pick_a_day: [day(DAYS[0]!, 2, 4), day(DAYS[1]!, 1, 18), day(DAYS[2]!, 0, 12)],
    });
    const version = await load(versionId);
    expect(pickDays(version.flexOptions)).toEqual([
      [DAYS[0], { kind: 'nearby', pence: 0 }],
      [DAYS[1], { kind: 'worked', pence: 1000 }],
      [DAYS[2], { kind: 'new_day', pence: 2000 }],
    ]);
    const factors = (version.pricing as { factors: Array<{ name: string; options?: unknown }> }).factors;
    expect(factors.find((f) => f.name === 'date_route')).toMatchObject({
      stage: 'customer_choice',
      effectPence: 0,
      inputs: BANDS,
      options: [
        { tier: 'pick_a_day', day: DAYS[0], band: 'nearby', effectPence: 0 },
        { tier: 'pick_a_day', day: DAYS[1], band: 'worked', effectPence: 1000 },
        { tier: 'pick_a_day', day: DAYS[2], band: 'new_day', effectPence: 2000 },
      ],
    });

    // Fresh suggestions: the 12th now has his work nearby, and the 13th is new. The 12th keeps the
    // +£20 the customer may have seen; the 13th is priced by its route.
    const renewed = await renewQuoteFlexDays(
      t.db,
      business,
      {
        versionId,
        pricedFor: partyActor(business.parties.contractor),
        minutes: 60,
        days: { pick_a_day: [day(DAYS[2]!, 2, 3), day(DAYS[3]!, 0, 45)] },
      },
      NOW,
    );
    expect(renewed).toBe(true);
    expect(pickDays((await load(versionId)).flexOptions)).toEqual([
      [DAYS[2], { kind: 'new_day', pence: 2000 }],
      [DAYS[3], { kind: 'new_day_far', pence: 3000 }],
    ]);
  });

  it('keeps the band a date was first priced at when a renewal drops it and the next returns it', async () => {
    const { versionId } = await drafted({ pick_a_day: [day(DAYS[0]!, 2, 4), day(DAYS[1]!, 1, 18)] });
    expect(await renew(versionId, [day(DAYS[0]!, 2, 4)])).toBe(true);
    expect(pickDays((await load(versionId)).flexOptions)).toEqual([[DAYS[0], { kind: 'nearby', pence: 0 }]]);
    // The 11th is back, now measured as a new day: it keeps the +£10 it was first shown at.
    expect(await renew(versionId, [day(DAYS[0]!, 2, 4), day(DAYS[1]!, 0, 14)])).toBe(true);
    expect(pickDays((await load(versionId)).flexOptions)).toEqual([
      [DAYS[0], { kind: 'nearby', pence: 0 }],
      [DAYS[1], { kind: 'worked', pence: 1000 }],
    ]);
  });

  // Intent: HAO-876 plan card, per-day price: a renewal checks a day against the diary of the handyman it
  // was priced for, not the quote's, so a day only the quote's handyman can take is not kept.
  it('checks a renewed day against the diary of the handyman it was priced for', async () => {
    const { versionId } = await drafted({ pick_a_day: [day(DAYS[0]!, 2, 4)] });
    const nobody = '00000000-0000-4000-8000-000000000001';
    expect(await renew(versionId, [day(DAYS[0]!, 2, 4), { ...day(DAYS[1]!, 1, 18), handyman: nobody }])).toBe(
      true,
    );
    expect(pickDays((await load(versionId)).flexOptions).map(([date]) => date)).toEqual([DAYS[0]]);
  });

  // Intent: HAO-1369 price-each-day-for-its-picker: a date keeps its band and its handyman together, so a
  // renewal that now prefers someone else for the date still checks and records the handyman it was priced for.
  it('keeps the handyman a day was priced for when a renewal prefers another for that date', async () => {
    const priced = business.parties.contractor;
    const { versionId } = await drafted({
      pick_a_day: [{ ...day(DAYS[0]!, 1, 18), handyman: priced }],
    });
    const nobody = '00000000-0000-4000-8000-000000000001';
    await renew(versionId, [{ ...day(DAYS[0]!, 1, 18), handyman: nobody }]);
    const pick = await pickADay(versionId);
    expect(pick.days.map((d) => d.date)).toEqual([DAYS[0]]);
    expect(pick.pricedHandymen).toEqual({ [DAYS[0]!]: priced });
    expect(pick.pricedBands?.[DAYS[0]!]).toEqual({ kind: 'worked', pence: 1000 });
  });

  it('stays banded with no Pick a Day day offered when a renewal leaves it none', async () => {
    const { versionId } = await drafted({ pick_a_day: [day(DAYS[0]!, 1, 18)] });
    expect(await renew(versionId, [])).toBe(true);
    const pick = await pickADay(versionId);
    expect(pick.days).toEqual([]);
    expect(routeBanded(pick)).toBe(true);
    expect(routeBandFor(pick, DAYS[0]!)).toBe('unpriced');
    expect(routeBandFor(pick, DAYS[2]!)).toBe('unpriced');
  });

  it('offers an unmeasured version every day at full price', async () => {
    const { versionId } = await drafted({ pick_a_day: [day(DAYS[0]!)] });
    const pick = await pickADay(versionId);
    expect(pick.routeBands).toEqual(BANDS);
    expect(routeBanded(pick)).toBe(false);
    expect(routeBandFor(pick, DAYS[0]!)).toBeNull();
    expect(routeBandFor(pick, DAYS[3]!)).toBeNull();
  });

  it('records the band a booking charges for his pay, clears it for another choice, and refuses a day with none', async () => {
    const { versionId } = await drafted({
      pick_a_day: [day(DAYS[0]!, 2, 4), day(DAYS[2]!, 0, 12)],
    });
    const customer = partyActor(business.parties.customer);
    await withBusiness(t.db, business, (scope) =>
      decideQuoteLines(scope, { versionId, declined: [], by: customer }),
    );
    const before = await load(versionId);
    const record = (pickedDay: string | null, checkoutKey: string, chargedPence = 0) =>
      withBusiness(t.db, business, (scope) =>
        recordDateRouteChoice(scope, {
          versionId,
          day: pickedDay,
          chargedPence,
          checkoutKey,
          by: customer,
        }),
      );

    // The test business is VAT registered: £3.33 of the £20 is VAT, which is Handy's as the seller.
    expect(await record(DAYS[2]!, 'c1', 2000)).toEqual({
      day: DAYS[2],
      band: 'new_day',
      bandPence: 2000,
      vatPence: 333,
    });
    const booked = await load(versionId);
    expect(dateRouteChosenOf(booked.pricing)).toMatchObject({ bandPence: 2000 });
    // He keeps the band: his pay is his card on the time, and the £20 the day opened, net of its VAT.
    expect(payOf(booked, 50)).toBe(payOf(before, 50) + 1667);
    // The same checkout again changes nothing, and each checkout keeps its own choice on the record; a nearby day records a band of nothing.
    expect(await record(DAYS[2]!, 'c1', 2000)).toMatchObject({ bandPence: 2000 });
    expect(await record(DAYS[0]!, 'c2')).toMatchObject({ band: 'nearby', bandPence: 0 });
    expect(payOf(await load(versionId), 50)).toBe(payOf(before, 50));
    // Another tier clears it; a day the version holds no band for is refused.
    expect(await record(null, 'c3')).toBeNull();
    expect(dateRouteChosenOf((await load(versionId)).pricing)).toBeNull();
    await expect(record(DAYS[3]!, 'c4')).rejects.toBeInstanceOf(QuoteLinesFixedError);
    // A charge that applied no band (an emergency-rate version) records none, so pays none; a charge
    // that is not the day's band is refused.
    expect(await record(DAYS[2]!, 'c5', 0)).toBeNull();
    expect(payOf(await load(versionId), 50)).toBe(payOf(before, 50));
    await expect(record(DAYS[2]!, 'c6', 1000)).rejects.toBeInstanceOf(QuoteLinesFixedError);
    await expect(record(null, 'c7', 2000)).rejects.toBeInstanceOf(QuoteLinesFixedError);

    const events = await withBusiness(t.db, business, (scope) =>
      scope.tx
        .select({ payload: schema.events.payload })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.type, 'quote.date_route_chosen'),
            eq(schema.events.subjectId, versionId),
          ),
        ),
    );
    expect(events.map((e) => (e.payload as { bandPence: number }).bandPence)).toEqual([2000, 0, 0, 0]);
  });
});

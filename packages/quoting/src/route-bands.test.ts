/**
 * Pick a Day's route bands (hos-day-packer-strategy; the captain's Q1 of 27 Oct 2026, "handyman keeps
 * premium"): the one price writer prices each day it stores by what the route measured, a day stored
 * before keeps its band (the price lock), a booking's band is recorded on the version, and the
 * handyman's pay includes it. An embedded Postgres.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  DEFAULT_COMMERCIAL_POLICY,
  DEFAULT_PAY_TIERS,
  NO_FACTOR_INPUTS,
  NO_PRICE_FACTORS,
  priceFactorBasis,
  type PriceCard,
  type PriceFactorBasis,
  replayPriceFactors,
} from '@handy-os/domain';
import { setTypedDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import {
  bandedDays,
  flexOptionsOf,
  isCommercialPricing,
  neutralLoneFloorPence,
  pricedBands,
  routeBanded,
  routeBandFor,
  type FlexDay,
  type FlexDays,
  type FlexOptions,
} from './flex-options';
import { dateRouteChosenOf, dateRoutePayPence, payOf, workPayOfVersion } from './pay';
import { draftQuoteFromIntake } from './route';
import { createFakeModel, createFakeRunner } from './testing';
import {
  decideQuoteLines,
  draftAgentQuote,
  QuoteLinesFixedError,
  recordDateRouteChoice,
  renewQuoteFlexDays,
} from './price-writer';
import {
  DEFAULT_LONE_VISIT_FLOOR_PENCE,
  LONE_VISIT_SETTING_KEYS,
  LoneVisitSettingError,
  setLoneVisitSetting,
} from './lone-visit';
import { DEFAULT_FLEX_CONFIG, DEFAULT_PRICE_CARD } from './quote-agent-settings';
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

/** Tiers whose share is small, so each line's hourly floor is what he is paid. */
const HOURLY_PAY_TIERS = {
  ...DEFAULT_PAY_TIERS,
  tiers: Object.fromEntries(
    Object.entries(DEFAULT_PAY_TIERS.tiers).map(([tier, rule]) => [tier, { ...rule, shareBps: 2_000 }]),
  ),
} as typeof DEFAULT_PAY_TIERS;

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
async function newJob(): Promise<string> {
  return withBusiness(t.db, business, async (scope) => {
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
}

async function drafted(flexDays: FlexDays): Promise<{ jobId: string; versionId: string }> {
  const jobId = await newJob();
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
const renew = (versionId: string, pick: FlexDay[], minutes = 60) =>
  renewQuoteFlexDays(
    t.db,
    business,
    {
      versionId,
      pricedFor: partyActor(business.parties.contractor),
      minutes,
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

// Intent: HAO-876 Part 2 (the captain's answer: charge), switched off by default: with the charge on and the
// packer on, a Pick a Day date he has no other work on is priced so his work pay (labour and gift, never a
// receipt or the band) plus the band, net of its VAT, reaches £75; with either off nothing moves.
describe('the lone-visit charge on a stored quote', () => {
  const switchTo = (on: boolean) =>
    withBusiness(t.db, business, (scope) =>
      setLoneVisitSetting(scope, LONE_VISIT_SETTING_KEYS.charge, on, TEST),
    );
  const packerIs = (strategy: string) =>
    withBusiness(t.db, business, (scope) =>
      writeSetting(scope, { key: 'allocation.strategy', value: strategy, by: TEST }),
    );
  const bandOf = async (versionId: string, date: string) =>
    (await pickADay(versionId)).days.find((d) => d.date === date)?.band;
  const book = async (versionId: string, date: string, chargedPence: number) => {
    const customer = partyActor(business.parties.customer);
    await withBusiness(t.db, business, async (scope) => {
      await decideQuoteLines(scope, { versionId, declined: [], by: customer });
      await recordDateRouteChoice(scope, {
        versionId,
        day: date,
        chargedPence,
        checkoutKey: `lone:${versionId}`,
        by: customer,
      });
    });
    return load(versionId);
  };
  afterAll(async () => {
    await switchTo(false);
    await packerIs('as_built');
    await withBusiness(t.db, business, (scope) =>
      setLoneVisitSetting(scope, LONE_VISIT_SETTING_KEYS.floorPence, DEFAULT_LONE_VISIT_FLOOR_PENCE, TEST),
    );
  });

  it('refuses a floor that is not a whole number of pence in range, and a switch that is not a boolean', async () => {
    const set = (key: Parameters<typeof setLoneVisitSetting>[1], value: unknown) =>
      withBusiness(t.db, business, (scope) => setLoneVisitSetting(scope, key, value, TEST));
    for (const bad of [7500.5, -1, 50_001, '7500'])
      await expect(set(LONE_VISIT_SETTING_KEYS.floorPence, bad)).rejects.toThrow(LoneVisitSettingError);
    await expect(set(LONE_VISIT_SETTING_KEYS.charge, 'yes')).rejects.toThrow(LoneVisitSettingError);
    await expect(set(LONE_VISIT_SETTING_KEYS.floorPence, 5000)).resolves.toEqual({ changed: true });
    await set(LONE_VISIT_SETTING_KEYS.floorPence, DEFAULT_LONE_VISIT_FLOOR_PENCE);
  });

  // Each of these prices an empty day by a renewal: a draft is written as main writes it, with no lift.
  const renewedWith = async (pick: FlexDay[]) => {
    const { versionId } = await drafted({ pick_a_day: [day(DAYS[0]!, 2, 4)] });
    expect(await renew(versionId, [day(DAYS[0]!, 2, 4), ...pick])).toBe(true);
    return versionId;
  };

  it('charges nothing extra while it is off', async () => {
    await switchTo(false);
    const versionId = await renewedWith([day(DAYS[2]!, 0, 12)]);
    expect(await bandOf(versionId, DAYS[2]!)).toEqual({ kind: 'new_day', pence: 2000 });
  });

  it('charges nothing while the packer is off, whatever the switch says', async () => {
    await switchTo(true);
    await packerIs('as_built');
    const versionId = await renewedWith([day(DAYS[2]!, 0, 12)]);
    expect(await bandOf(versionId, DAYS[2]!)).toEqual({ kind: 'new_day', pence: 2000 });
  });

  it('lifts an empty day so his pay for the work and the band net of VAT reach £75, and leaves worked days alone', async () => {
    await switchTo(true);
    await packerIs('full_days');
    const versionId = await renewedWith([day(DAYS[1]!, 1, 18), day(DAYS[2]!, 0, 12)]);
    expect(await bandOf(versionId, DAYS[0]!)).toEqual({ kind: 'nearby', pence: 0 });
    expect(await bandOf(versionId, DAYS[1]!)).toEqual({ kind: 'worked', pence: 1000 });
    const lone = (await bandOf(versionId, DAYS[2]!))!;
    expect(lone.kind).toBe('new_day');
    expect(lone.lonePence).toBeGreaterThan(0);
    expect(lone.loneDate).toEqual({ weekend: false, evening: false, visits: 1 });
    // What he is owed once the customer books that day: the pay sign-off reads.
    const booked = await book(versionId, DAYS[2]!, lone.pence);
    const work = workPayOfVersion(booked)!;
    expect(work.labourPence + dateRoutePayPence(booked.pricing) + work.giftPence).toBe(7500);
  });

  it('keeps the price of a date shown before the switch went on', async () => {
    await switchTo(false);
    await packerIs('full_days');
    const { versionId } = await drafted({ pick_a_day: [day(DAYS[2]!, 0, 12)] });
    await switchTo(true);
    expect(await renew(versionId, [day(DAYS[2]!, 0, 12), day(DAYS[3]!, 0, 12)])).toBe(true);
    expect(await bandOf(versionId, DAYS[2]!)).toEqual({ kind: 'new_day', pence: 2000 });
    expect((await bandOf(versionId, DAYS[3]!))?.lonePence).toBeGreaterThan(0);
  });

  // Intent: HAO-2056 Part 1, acceptance 6: a commercially composed quote carries no lift and no lone mark until the
  // neutral price check can compare one.
  it('lifts nothing on a commercially composed quote', async () => {
    await switchTo(true);
    await packerIs('full_days');
    const { versionId } = await drafted({ pick_a_day: [day(DAYS[0]!, 2, 4)] });
    const stored = await load(versionId);
    const basis = priceFactorBasis(
      [{ key: 'tap', category: 'plumbing_minor', minutes: 60, materials: [], categoryMinimumPence: null }],
      { ...DEFAULT_PRICE_CARD, version: 1 } as PriceCard,
      {
        ...NO_PRICE_FACTORS,
        commercial: { ...DEFAULT_COMMERCIAL_POLICY, enabled: true, startedAt: '2026-10-01T00:00:00Z' },
      },
      {
        ...NO_FACTOR_INPUTS,
        commercial: {
          version: 1,
          profile: 'stretch',
          cohort: 'treatment',
          capturedAt: '2026-11-04T09:00:00Z',
          projection: { bundle: null, portfolio: null },
          demand: null,
          comparison: {
            treatment: { viewed: 100, paid: 40 },
            control: { viewed: 20, paid: 8 },
            maturedDays: 21,
          },
          serviceOptions: [],
        },
      },
    );
    expect(isCommercialPricing({ factorBasis: basis })).toBe(true);
    await t.admin('SET session_replication_role = replica');
    await t.admin('update quote_versions set pricing = $1::jsonb where id = $2', [
      JSON.stringify({ ...(stored.pricing as object), factorBasis: basis }),
      versionId,
    ]);
    await t.admin('SET session_replication_role = origin');
    expect(await renew(versionId, [day(DAYS[0]!, 2, 4), day(DAYS[2]!, 0, 12)])).toBe(true);
    expect(await bandOf(versionId, DAYS[2]!)).toEqual({ kind: 'new_day', pence: 2000 });
    // Only that lift is skipped: the calendar keeps the dates it had.
    expect((await pickADay(versionId)).days.map((d) => d.date)).toEqual([DAYS[0], DAYS[2]]);
  });

  // Intent: HAO-2062 acceptance 4: the stored visit
  // carries each line's own VAT rate and extra time from a real draft, and the neutral reckoning reads them.
  it('stores the visit by line from a real draft, and the neutral reckoning reads it', async () => {
    await switchTo(true);
    await packerIs('full_days');
    // The estimate path's own draft: its setup and cleanup time is stored on each line, never injected.
    const jobId = await newJob();
    const { versionId } = await draftQuoteFromIntake(
      t.db,
      business,
      {
        jobId,
        intakeLines: [
          { lineId: 'line_1', title: 'Fix the dripping kitchen tap', category: 'plumbing_minor' },
          { lineId: 'line_2', title: 'Put up three shelves', category: 'shelving' },
        ],
      },
      {
        llm: createFakeModel({ priceFor: (id) => (id === 'line_1' ? 9_000 : 12_000) }),
        runner: createFakeRunner(async (call) => {
          await call('submit_build', {
            lines: [
              { lineIndex: 0, time: { minutes: 60, confidence: 'high', rangeMinutes: [45, 80] } },
              { lineIndex: 1, time: { minutes: 90, confidence: 'medium' } },
            ],
          });
        }),
        retryDelayMs: 0,
      },
    );
    await t.admin('SET session_replication_role = replica');
    const stored = await load(versionId);
    const basis = priceFactorBasis(
      [
        { key: 'line_1', category: 'plumbing_minor', minutes: 60, materials: [], categoryMinimumPence: null },
        { key: 'line_2', category: 'shelving', minutes: 90, materials: [], categoryMinimumPence: null },
      ],
      {
        ...DEFAULT_PRICE_CARD,
        version: 1,
        hourlyPence: 4000,
        categoryHourlyPence: {},
        categoryMinimumPence: {},
        minimumChargePence: 0,
      } as PriceCard,
      {
        ...NO_PRICE_FACTORS,
        commercial: { ...DEFAULT_COMMERCIAL_POLICY, enabled: true, startedAt: '2026-10-01T00:00:00Z' },
      },
      {
        ...NO_FACTOR_INPUTS,
        commercial: {
          version: 1,
          profile: 'stretch',
          cohort: 'treatment',
          capturedAt: '2026-11-04T09:00:00Z',
          projection: { bundle: null, portfolio: null },
          demand: null,
          comparison: {
            treatment: { viewed: 100, paid: 40 },
            control: { viewed: 20, paid: 8 },
            maturedDays: 21,
          },
          serviceOptions: [],
        },
      },
    );
    await t.admin('update quote_versions set pricing = $1::jsonb where id = $2', [
      JSON.stringify({ ...(stored.pricing as object), payTiers: HOURLY_PAY_TIERS }),
      versionId,
    ]);
    // The estimate path leaves the draft unassigned; the handyman who will work it is the route's, as the booking names them.
    await t.admin('update quote_versions set priced_for = $1 where id = $2', [
      `party:${business.parties.contractor}`,
      versionId,
    ]);
    await t.admin('SET session_replication_role = origin');
    await withBusiness(t.db, business, (scope) =>
      setLoneVisitSetting(scope, LONE_VISIT_SETTING_KEYS.floorPence, 10000, TEST),
    );
    expect(await renew(versionId, [day(DAYS[0]!, 2, 4), day(DAYS[2]!, 0, 12)], 60 + 12 + 90 + 18)).toBe(true);
    // The commercial basis goes on after the lift: this fixture's total is the estimate's, not the basis', so the
    // writer's own comparison of the base would leave the date off. What is read back is the stored visit against
    // the version's own record.
    await t.admin('SET session_replication_role = replica');
    await t.admin('update quote_versions set pricing = $1::jsonb where id = $2', [
      JSON.stringify({ ...((await load(versionId)).pricing as object), factorBasis: basis }),
      versionId,
    ]);
    await t.admin('SET session_replication_role = origin');
    const band = (await bandOf(versionId, DAYS[2]!))!;
    // The floor is raised over the handyman's £66 pay, so the empty day is lifted: a £20.80 lift over the £20 band.
    expect(band.pence).toBe(4080);
    expect(band.lonePence).toBe(2080);
    expect(band.loneVisit).toEqual({
      payPence: 6600,
      floorPence: 10000,
      vatRateBps: 2000,
      lineVatRateBps: { line_1: 2000, line_2: 2000 },
      allowanceMinutes: { line_1: 12, line_2: 18 },
    });
    const real = await load(versionId);
    const realBasis = (real.pricing as { factorBasis: PriceFactorBasis }).factorBasis;
    const neutralRun = replayPriceFactors({
      ...realBasis,
      config: { ...realBasis.config, commercial: { ...realBasis.config.commercial!, enabled: false } },
    });
    const neutralLines = neutralRun.lines.map((line) => ({ key: line.key, labourPence: line.labourPence }));
    // The neutral price pays on the same tiers, on its own lines of the basis (£77 and £93 of labour), where each hourly
    // floor binds: £28 an hour for the tap's 60 + 12 minutes is £33.60 and £18 for the shelves' 90 + 18 is £32.40,
    // £66 over the £60 visit minimum. Against the £100 floor the £34 shortfall asks £40.80 with VAT at 20%, the band
    // the date was lifted to. With the draft's extra time left out the pay is the £60 minimum and the band £48.
    expect(neutralLoneFloorPence(real.pricing, band.loneVisit, neutralLines, realBasis.lines)).toBe(4080);
    expect(
      neutralLoneFloorPence(
        real.pricing,
        { ...band.loneVisit!, allowanceMinutes: undefined },
        neutralLines,
        realBasis.lines,
      ),
    ).toBe(4800);
  });
});

/** The service area and cancellation terms: settings read over their defaults, and what customers are told follows them. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_HOUSE_RULES, systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  BusinessPolicyError,
  districtOf,
  isInServiceArea,
  readCancellationPolicy,
  readHouseRules,
  readServiceArea,
  setCancellationPolicy,
  setHouseRule,
  setServiceArea,
} from './business-policy';
import { AREA_SUMMARY_DEFAULT, knowledgeTokenValues } from './knowledge-base';

const TEST = systemActor('test');

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const inSecond = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.second, work);

describe('the service area and the cancellation terms', () => {
  it('start unset and at the captain’s terms, and customers are told the website’s area', async () => {
    expect(await inSecond(readServiceArea)).toBeNull();
    expect(await inSecond(readCancellationPolicy)).toEqual({
      freeHours: 48,
      after: 'keep_deposit',
      keptPence: null,
    });
    expect(await inSecond((scope) => knowledgeTokenValues(scope))).toMatchObject({
      area_summary: AREA_SUMMARY_DEFAULT,
      cancellation_terms:
        'cancel more than 48 hours before your booked day and you get your full deposit back; inside 48 hours the deposit is kept',
    });
  });

  it('once set, are what customers are told', async () => {
    await inSecond(async (scope) => {
      await setServiceArea(scope, ['NG2', 'NG1', 'NG3'], { by: TEST });
      await setCancellationPolicy(
        scope,
        { freeHours: 24, after: 'keep_part', keptPence: 5_000 },
        { by: TEST },
      );
    });
    expect(await inSecond(readServiceArea)).toEqual(['NG1', 'NG2', 'NG3']);
    expect(await inSecond((scope) => knowledgeTokenValues(scope))).toMatchObject({
      area_summary: 'Nottingham postcodes NG1 to NG3',
      cancellation_terms:
        'cancel more than 24 hours before your booked day and you get your full deposit back; inside 24 hours we keep £50 of it to cover the slot',
    });
  });

  it('refuses a district that is not one, or terms that do not hang together', async () => {
    await expect(inSecond((scope) => setServiceArea(scope, ['Leicester'], { by: TEST }))).rejects.toThrow(
      BusinessPolicyError,
    );
    await expect(
      inSecond((scope) =>
        setCancellationPolicy(scope, { freeHours: 48, after: 'keep_part', keptPence: null }, { by: TEST }),
      ),
    ).rejects.toThrow(BusinessPolicyError);
  });
});

describe('the house rules', () => {
  it('start at the defaults, follow what is set, and keep each business its own', async () => {
    expect(await inSecond(readHouseRules)).toEqual(DEFAULT_HOUSE_RULES);
    await inSecond(async (scope) => {
      await setHouseRule(scope, 'voice.emoji', 'none', { by: TEST });
      await setHouseRule(scope, 'calls.offer_policy', 'on_request', { by: TEST });
      await setHouseRule(scope, 'calls.offer_threshold_pence', 50_000, { by: TEST });
      await setHouseRule(scope, 'calls.quote_call_line', true, { by: TEST });
      // Setting it to what it already is records nothing.
      expect(await setHouseRule(scope, 'calls.quote_call_line', true, { by: TEST })).toEqual({
        changed: false,
      });
    });
    expect(await inSecond(readHouseRules)).toEqual({
      emoji: 'none',
      callOffer: 'on_request',
      callThresholdPence: 50_000,
      quoteCallLine: true,
    });
    expect(await withBusiness(t.db, seeded.first, readHouseRules)).toEqual(DEFAULT_HOUSE_RULES);
  });

  it('refuses a value outside a rule’s shape', async () => {
    await expect(
      inSecond((scope) => setHouseRule(scope, 'calls.offer_threshold_pence', 12_345, { by: TEST })),
    ).rejects.toThrow(BusinessPolicyError);
    await expect(
      inSecond((scope) => setHouseRule(scope, 'voice.emoji', 'lots', { by: TEST })),
    ).rejects.toThrow(BusinessPolicyError);
  });
});

describe('the district a postcode is in', () => {
  it('reads a full postcode or an outward code, and checks it against the area', async () => {
    expect(districtOf('ng2 5aa')).toBe('NG2');
    expect(districtOf('NG10')).toBe('NG10');
    expect(await inSecond((scope) => isInServiceArea(scope, 'NG1 1AA'))).toBe(true);
    expect(await inSecond((scope) => isInServiceArea(scope, 'DE1 2AB'))).toBe(false);
  });
});

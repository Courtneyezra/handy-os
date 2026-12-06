/** The service area and cancellation terms: settings read over their defaults, and what customers are told follows them. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  areaSummaryWords,
  DEFAULT_HOUSE_RULES,
  DEFAULT_SERVICE_AREAS,
  systemActor,
} from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  BusinessPolicyError,
  checkServiceArea,
  districtOf,
  isInServiceArea,
  readCancellationPolicy,
  readHouseRules,
  readServiceAreas,
  setCancellationPolicy,
  setHouseRule,
  setServiceAreas,
} from './business-policy';
import { knowledgeTokenValues } from './knowledge-base';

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
  it('start at Nottingham and Derby and the captain’s terms, and customers are told those areas', async () => {
    expect(await inSecond(readServiceAreas)).toEqual(DEFAULT_SERVICE_AREAS);
    expect(await inSecond(readCancellationPolicy)).toEqual({
      freeHours: 48,
      after: 'keep_deposit',
      keptPence: null,
    });
    expect(await inSecond((scope) => knowledgeTokenValues(scope))).toMatchObject({
      area_summary: areaSummaryWords(DEFAULT_SERVICE_AREAS),
      cancellation_terms:
        'cancel more than 48 hours before your booked day and you get your full deposit back; inside 48 hours the deposit is kept',
    });
  });

  it('once set, are what customers are told', async () => {
    await inSecond(async (scope) => {
      await setServiceAreas(
        scope,
        [{ name: 'Nottingham', districts: ['NG10', 'NG2', 'NG1', 'NG3', 'NG2'], places: [' Beeston '] }],
        { by: TEST },
      );
      await setCancellationPolicy(
        scope,
        { freeHours: 24, after: 'keep_part', keptPence: 5_000 },
        { by: TEST },
      );
    });
    expect(await inSecond(readServiceAreas)).toEqual([
      { name: 'Nottingham', districts: ['NG1', 'NG2', 'NG3', 'NG10'], places: ['Beeston'] },
    ]);
    // The other business keeps the default.
    expect(await withBusiness(t.db, seeded.first, readServiceAreas)).toEqual(DEFAULT_SERVICE_AREAS);
    expect(await inSecond((scope) => knowledgeTokenValues(scope))).toMatchObject({
      area_summary: 'Nottingham and the surrounding areas, including Beeston',
      cancellation_terms:
        'cancel more than 24 hours before your booked day and you get your full deposit back; inside 24 hours we keep £50 of it to cover the slot',
    });
  });

  it('refuses a district that is not one, a district or place in two areas, or terms that do not hang together', async () => {
    await expect(
      inSecond((scope) =>
        setServiceAreas(scope, [{ name: 'Leicester', districts: ['Leicester'], places: [] }], { by: TEST }),
      ),
    ).rejects.toThrow(BusinessPolicyError);
    await expect(
      inSecond((scope) =>
        setServiceAreas(
          scope,
          [
            { name: 'Nottingham', districts: ['NG10'], places: ['Long Eaton'] },
            { name: 'Derby', districts: ['NG10', 'DE1'], places: [] },
          ],
          { by: TEST },
        ),
      ),
    ).rejects.toThrow(/NG10 is in both Nottingham and Derby/);
    await expect(
      inSecond((scope) =>
        setServiceAreas(
          scope,
          [
            { name: 'Nottingham', districts: ['NG10'], places: ['Long Eaton'] },
            { name: 'Derby', districts: ['DE1'], places: ['long-eaton'] },
          ],
          { by: TEST },
        ),
      ),
    ).rejects.toThrow(/named in both/);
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
      await setHouseRule(scope, 'calls.ring_line_pence', 50_000, { by: TEST });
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
      ringLinePence: 50_000,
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

  it('is the one coverage check: the default areas answer a postcode, a district or a place', async () => {
    const first = (query: string) =>
      withBusiness(t.db, seeded.first, (scope) => checkServiceArea(scope, query));
    expect(await first('DE23 8QL')).toMatchObject({ status: 'covered', area: 'Derby' });
    expect(await first('Mickleover')).toMatchObject({ status: 'covered', area: 'Derby' });
    expect(await first('LN1 1AA')).toMatchObject({ status: 'not_covered', area: null });
    expect(await withBusiness(t.db, seeded.first, (scope) => isInServiceArea(scope, 'LN1 1AA'))).toBe(false);
    // A place not on the list does not close a case: the postcode settles it.
    expect(await withBusiness(t.db, seeded.first, (scope) => isInServiceArea(scope, 'Lincoln'))).toBe(true);
  });
});

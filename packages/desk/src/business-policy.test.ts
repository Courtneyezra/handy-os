/** The service area and cancellation terms: settings read over their defaults, and what customers are told follows them. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  BusinessPolicyError,
  readCancellationPolicy,
  readServiceArea,
  setCancellationPolicy,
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

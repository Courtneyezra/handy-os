/**
 * Quoting's settings in the one registry, and the one materials markup the engine, the price card and
 * the default rate card all read.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isRegisteredSettingKey, systemActor } from '@handy-os/contracts';
import { withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { materialsSettingKey, MATERIALS_SETTING_NAMES } from './materials/settings';
import {
  DEFAULT_PRICE_CARD,
  DEFAULT_RATE_CARD,
  PriceCardSchema,
  RateCardSchema,
  loadDefaultRateCard,
  loadPriceCard,
  loadSecondFollowUpEnabled,
  QUOTING_SETTING_KEYS,
  QuotingSettingError,
  setQuotingSetting,
} from './quote-agent-settings';
import { DEFAULT_PRICING_SETTINGS, PRICING_SETTING_NAMES, pricingSettingKey } from './settings';

const TEST = systemActor('test');

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const inSecond = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.second, work);

describe("quoting's settings", () => {
  it('are every one in the settings registry, so the one writer takes them', () => {
    const keys = [
      ...PRICING_SETTING_NAMES.map(pricingSettingKey),
      ...MATERIALS_SETTING_NAMES.map(materialsSettingKey),
      ...QUOTING_SETTING_KEYS,
    ];
    expect(keys.filter((key) => !isRegisteredSettingKey(key))).toEqual([]);
  });
});

describe('the materials markup', () => {
  it('is one figure: the price card and the default rate card take the business’s own', async () => {
    expect(DEFAULT_PRICE_CARD.materialsMarkupBps).toBe(DEFAULT_PRICING_SETTINGS.materialsMarginPercent * 100);
    expect(DEFAULT_RATE_CARD.materialsMarkupBps).toBe(DEFAULT_PRICING_SETTINGS.materialsMarginPercent * 100);
    await inSecond(async (scope) => {
      await writeSetting(scope, { key: 'pricing.materials_margin_percent', value: 30, by: TEST });
      await setQuotingSetting(
        scope,
        'quoting.rate_card',
        { hourlyPence: 5000, minimumChargePence: 7000 },
        TEST,
      );
      expect(await loadPriceCard(scope)).toEqual({ ...DEFAULT_PRICE_CARD, materialsMarkupBps: 3000 });
      expect(await loadDefaultRateCard(scope)).toEqual({
        hourlyPence: 5000,
        minimumChargePence: 7000,
        materialsMarkupBps: 3000,
      });
    });
  });

  it.each([0, 150, 200])('reads cards back at a supported %s percent markup', async (percent) => {
    await inSecond(async (scope) => {
      await writeSetting(scope, { key: 'pricing.materials_margin_percent', value: percent, by: TEST });
      const priceCard = await loadPriceCard(scope);
      const rateCard = await loadDefaultRateCard(scope);
      expect(PriceCardSchema.parse(JSON.parse(JSON.stringify(priceCard)))).toEqual(priceCard);
      expect(RateCardSchema.parse(JSON.parse(JSON.stringify(rateCard)))).toEqual(rateCard);
      expect(priceCard.materialsMarkupBps).toBe(percent * 100);
      expect(rateCard.materialsMarkupBps).toBe(percent * 100);
    });
  });

  it('cannot be set on a card of its own', async () => {
    await expect(
      inSecond((scope) =>
        setQuotingSetting(
          scope,
          'quoting.rate_card',
          { hourlyPence: 5000, minimumChargePence: 7000, materialsMarkupBps: 1500 },
          TEST,
        ),
      ),
    ).rejects.toThrow(QuotingSettingError);
  });
});

// HAO-1956 engineering call: the second quote follow-up reads as marketing, so it goes only once switched on.
describe('the second follow-up’s switch', () => {
  it('is off until the business sets it', async () => {
    const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
    expect(await inFirst(loadSecondFollowUpEnabled)).toBe(false);
    await inFirst((scope) => setQuotingSetting(scope, 'quoting.second_follow_up.enabled', true, TEST));
    expect(await inFirst(loadSecondFollowUpEnabled)).toBe(true);
    await inFirst((scope) => setQuotingSetting(scope, 'quoting.second_follow_up.enabled', false, TEST));
    expect(await inFirst(loadSecondFollowUpEnabled)).toBe(false);
  });
});

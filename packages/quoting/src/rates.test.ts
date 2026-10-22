import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { setTestSetting } from '@handy-os/comms/testing';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { setHandymanRateCard } from './rate-cards';
import { loadQuoteVersion } from './quotes';
import { profileRates } from './rates';
import { handymanPayOf, payOf } from './pay';
import { LEGACY_RATE_CARD_FACTORS, priceCardOfRateCard, priceLinesAtPriceCard } from './rate-card-pricing';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());
const BY = systemActor('test');

describe('his rates on the quote check (PRD requirement 17)', () => {
  it('uses legacy reference pricing and business markup despite a personal card', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      const version = (await loadQuoteVersion(scope, seeded.first.quoteVersionId))!;
      version.pricing = {};
      version.lines = version.lines.slice(0, 1).map((line) => ({
        ...line,
        priceBasis: 'model',
        aiLabourPence: 9000,
        aiMinutes: 60,
        allowanceMinutes: 0,
        vatRateBps: 2000,
      }));
      const rates = await profileRates(scope, version);
      expect(rates).toEqual({
        source: 'business',
        materialsMarkupPercent: 27,
        lines: [{ lineKey: version.lines[0]!.lineKey, payPencePerHour: 3800 }],
      });
    });
  });

  it.each(['catalogue', 'fixed_tier'] as const)(
    'converts %s line pay to pay per hour using its full duration',
    async (priceBasis) => {
      await withBusiness(t.db, seeded.first, async (scope) => {
        const version = (await loadQuoteVersion(scope, seeded.first.quoteVersionId))!;
        version.pricing = {};
        const base = version.lines[0]!;
        version.lines = [
          { ...base, priceBasis, labourPence: 12000, vatRateBps: 2000, minutes: 120, allowanceMinutes: 0 },
          {
            ...base,
            lineKey: 'with-allowance',
            priceBasis,
            labourPence: 12000,
            vatRateBps: 2000,
            minutes: 90,
            allowanceMinutes: 30,
          },
          {
            ...base,
            lineKey: 'one-hour',
            priceBasis,
            labourPence: 12000,
            vatRateBps: 2000,
            minutes: 60,
            allowanceMinutes: 0,
          },
        ];
        const rates = await profileRates(scope, version);
        expect(rates.lines.map((line) => line.payPencePerHour)).toEqual([2500, 2500, 5000]);
        expect(rates.materialsMarkupPercent).toBe(27);
      });
    },
  );

  it.each(['catalogue', 'fixed_tier', 'model'] as const)(
    'uses the approved legacy %s share snapshot',
    async (priceBasis) => {
      await setTestSetting(t.db, seeded.first, 'pricing.handyman_labour_share_percent', 50);
      await withBusiness(t.db, seeded.first, async (scope) => {
        const version = (await loadQuoteVersion(scope, seeded.first.quoteVersionId))!;
        version.approvedBy = BY;
        version.pricing = { handymanLabourSharePercent: 70 };
        version.lines = [
          {
            ...version.lines[0]!,
            priceBasis,
            labourPence: 12000,
            aiLabourPence: 12000,
            aiMinutes: 120,
            minutes: 120,
            allowanceMinutes: 0,
            vatRateBps: 2000,
          },
        ];
        expect((await profileRates(scope, version)).lines[0]!.payPencePerHour).toBe(3500);
        version.approvedBy = null;
        expect((await profileRates(scope, version)).lines[0]!.payPencePerHour).toBe(2500);
      });
    },
  );

  it('uses the quote card and share snapshots, with each line’s VAT, after profile settings change', async () => {
    await setTestSetting(t.db, seeded.first, 'pricing.handyman_labour_share_percent', 50);
    await withBusiness(t.db, seeded.first, async (scope) => {
      const version = (await loadQuoteVersion(scope, seeded.first.quoteVersionId))!;
      const handyman = seeded.first.parties.vatContractor;
      const rate = { hourlyPence: 4200, minimumChargePence: 6000, materialsMarkupBps: 1500 };
      version.pricedFor = partyActor(handyman);
      version.pricing = { engine: 'rate_card', rateCard: rate, handymanLabourSharePercent: 70 };
      version.lines = version.lines
        .slice(0, 2)
        .map((line, i) => ({ ...line, vatRateBps: i === 0 ? 2000 : 0 }));
      await setHandymanRateCard(scope, {
        partyId: handyman,
        hourlyPence: 6000,
        minimumChargePence: 8000,
        materialsMarkupBps: 3000,
        by: BY,
      });
      const rates = await profileRates(scope, version);
      expect(rates.materialsMarkupPercent).toBe(15);
      expect(rates.lines.map((line) => line.payPencePerHour)).toEqual([2500, 2900]);
      const priced = priceLinesAtPriceCard(
        [
          {
            lineId: 'hour',
            description: 'Invented repair',
            category: 'plumbing_minor',
            minutes: 60,
            materials: [],
          },
        ],
        priceCardOfRateCard(rate),
        LEGACY_RATE_CARD_FACTORS,
      );
      expect(
        handymanPayOf(
          [{ labourPence: priced.lineItems[0]!.guardedPricePence, vatRateBps: 2000, materials: [] }],
          70,
        ),
      ).toBe(rates.lines[0]!.payPencePerHour);
    });
  });

  it('pays him at his own card on a version priced at Handy’s price card, whatever the customer pays', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      const version = (await loadQuoteVersion(scope, seeded.first.quoteVersionId))!;
      version.pricedFor = partyActor(seeded.first.parties.contractor);
      version.pricing = {
        engine: 'rate_card',
        payRateCard: { hourlyPence: 3000, minimumChargePence: 0, materialsMarkupBps: 0 },
        factorBasis: { card: { materialsMarkupBps: 1500 } },
        handymanLabourSharePercent: 50,
      };
      const rates = await profileRates(scope, version);
      expect(rates).toMatchObject({ source: 'profile', materialsMarkupPercent: 15 });
      expect(rates.lines.every((line) => line.payPencePerHour === 3000)).toBe(true);
      const kept = version.lines.filter((line) => line.status !== 'declined');
      const labour = kept.reduce(
        (sum, line) => sum + Math.round(((line.minutes + line.allowanceMinutes) * 3000) / 60),
        0,
      );
      const receipts = kept
        .flatMap((line) => line.materials)
        .reduce((sum, m) => sum + (m.receiptDocumentId ? m.unitCostPence * m.quantity : 0), 0);
      expect(payOf(version, 50)).toBe(Math.round(labour / 100) * 100 + receipts);
    });
  });

  it('retains the business card snapshot for a quote priced without a profile', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      const version = (await loadQuoteVersion(scope, seeded.first.quoteVersionId))!;
      version.pricedFor = null;
      version.pricing = {
        engine: 'rate_card',
        rateCard: { hourlyPence: 4200, minimumChargePence: 6000, materialsMarkupBps: 1500 },
        handymanLabourSharePercent: 70,
      };
      const rates = await profileRates(scope, version);
      expect(rates.source).toBe('business');
      expect(rates.materialsMarkupPercent).toBe(15);
      expect(rates.lines.every((line) => line.payPencePerHour === 2500)).toBe(true);
    });
  });
});

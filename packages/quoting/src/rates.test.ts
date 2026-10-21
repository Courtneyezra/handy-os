import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { setTestSetting } from '@handy-os/comms/testing';
import { createParty } from '@handy-os/identity';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { setHandymanRateCard } from './rate-cards';
import { setQuotingSetting } from './quote-agent-settings';
import { loadQuoteVersion } from './quotes';
import { profileRates } from './rates';
import { handymanPayOf } from './pay';
import { priceLinesAtRateCard } from './rate-card-pricing';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());
const BY = systemActor('test');

describe('his rates on the quote check (PRD requirement 17)', () => {
  it('uses the business default card without a profile, then shows his own labour pay after VAT', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      const version = (await loadQuoteVersion(scope, seeded.first.quoteVersionId))!;
      const handyman = seeded.first.parties.vatContractor;
      version.pricing = { handymanLabourSharePercent: 70 };
      await setQuotingSetting(
        scope,
        'quoting.rate_card',
        { hourlyPence: 4800, minimumChargePence: 6000, materialsMarkupBps: 2000 },
        BY,
      );
      const before = await profileRates(scope, handyman, version);
      expect(before).toEqual({
        source: 'business',
        materialsMarkupPercent: 20,
        lines: version.lines.map((line) => ({ lineKey: line.lineKey, payPencePerHour: 2800 })),
      });
      await setHandymanRateCard(scope, {
        partyId: handyman,
        hourlyPence: 4200,
        minimumChargePence: 6000,
        materialsMarkupBps: 1500,
        by: BY,
      });
      expect(await profileRates(scope, handyman, version)).toEqual({
        source: 'profile',
        materialsMarkupPercent: 15,
        lines: version.lines.map((line) => ({ lineKey: line.lineKey, payPencePerHour: 2500 })),
      });
    });
  });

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
      const rates = await profileRates(scope, handyman, version);
      expect(rates.materialsMarkupPercent).toBe(15);
      expect(rates.lines.map((line) => line.payPencePerHour)).toEqual([2500, 2900]);
      const priced = priceLinesAtRateCard(
        [
          {
            lineId: 'hour',
            description: 'Invented repair',
            category: 'plumbing_minor',
            minutes: 60,
            materials: [],
          },
        ],
        rate,
      );
      expect(
        handymanPayOf(
          [{ labourPence: priced.lineItems[0]!.guardedPricePence, vatRateBps: 2000, materials: [] }],
          70,
        ),
      ).toBe(rates.lines[0]!.payPencePerHour);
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
      const handyman = await createParty(scope, {
        displayName: 'Invented Handyman',
        createdFrom: 'staff',
        by: BY,
      });
      const rates = await profileRates(scope, handyman, version);
      expect(rates.source).toBe('business');
      expect(rates.materialsMarkupPercent).toBe(15);
      expect(rates.lines.every((line) => line.payPencePerHour === 2500)).toBe(true);
    });
  });
});

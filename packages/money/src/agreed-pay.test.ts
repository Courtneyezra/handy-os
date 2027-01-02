/**
 * The sum behind the agreed pay record: a version's own pay rule, the route band and the welcome
 * gift. The journeys that write, read and pay it are in apps/api/src/agreed-pay.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_PAY_TIERS } from '@handy-os/domain';
import { workPayOfVersion, type QuoteVersionView } from '@handy-os/quoting';
import { totalOf, workOutPay, workOutSharePay } from './agreed-pay';

/** An invented plumbing line: £120 of labour with its VAT inside, an hour on site, and a £15 receipted part. */
const version = (pricing: Record<string, unknown>, status = 'approved') =>
  ({
    id: 'version-1',
    status,
    approvedBy: 'agent:picks',
    pricing,
    lines: [
      {
        lineKey: 'line_1',
        category: 'plumbing_minor',
        labourPence: 12_000,
        vatRateBps: 0,
        minutes: 60,
        status: 'proposed',
        materials: [{ quantity: 1, unitCostPence: 1_500, receiptDocumentId: 'receipt-1' }],
      },
    ],
  }) as unknown as QuoteVersionView;

describe('what a version works out for a handyman', () => {
  it('pays 55% of the plumbing labour at pay tiers version 1, above the £28 an hour floor and the £60 visit minimum (T1)', () => {
    expect(workOutPay(version({ payTiers: DEFAULT_PAY_TIERS, handymanLabourSharePercent: 50 }))).toEqual({
      labourPence: 6_600,
      routeBandPence: 0,
      giftPence: 0,
      payRule: 'tiers',
      payRuleVersion: 1,
    });
  });

  it('leaves a receipted part out of the agreed figure: materials are repaid at cost from the receipt', () => {
    const pay = workOutPay(version({ payTiers: DEFAULT_PAY_TIERS }))!;
    expect(totalOf(pay)).toBe(6_600);
  });

  it('adds the route band net of its VAT, and the gift at his tier', () => {
    const pay = workOutPay(
      version({
        payTiers: DEFAULT_PAY_TIERS,
        dateRouteChosen: { day: '2026-11-25', band: 'new_day', bandPence: 1_200, vatPence: 200 },
      }),
      {
        skuId: crypto.randomUUID(),
        label: 'Reseal a basin',
        category: 'silicone_sealant',
        listPricePence: 4_000,
        vatPence: 0,
        minutes: 30,
        handymanPayBps: 10_000,
      },
    )!;
    expect(pay.routeBandPence).toBe(1_000);
    // £40 of sealant at his tier, 4,000p labour above the floor: 45% is 1,800p.
    expect(pay.giftPence).toBe(1_800);
    expect(totalOf(pay)).toBe(9_400);
  });

  it('pays no more for a line the customer declined', () => {
    const declined = version({ payTiers: DEFAULT_PAY_TIERS });
    declined.lines[0] = { ...declined.lines[0]!, status: 'declined' };
    expect(workOutPay(declined)?.labourPence).toBe(0);
  });

  it('works out nothing for a version not yet approved, or one with no pay rule', () => {
    expect(workOutPay(version({ payTiers: DEFAULT_PAY_TIERS }, 'draft'))).toBeNull();
    expect(workOutPay(version({}))).toBeNull();
  });

  // Intent (HAO-1908 Part pick-a-day-charge): one reckoning of work pay, quoting's, serves agreed pay and
  // the lone-visit floor alike, so the floor never counts a receipt or the version's stored band.
  it('takes labour and gift from quoting’s work pay, which leaves out the stored band and the receipt', () => {
    const gift = {
      skuId: crypto.randomUUID(),
      label: 'Reseal a basin',
      category: 'silicone_sealant' as const,
      listPricePence: 4_000,
      vatPence: 0,
      minutes: 30,
      handymanPayBps: 10_000,
    };
    const banded = version({
      payTiers: DEFAULT_PAY_TIERS,
      dateRouteChosen: { day: '2026-11-25', band: 'new_day', bandPence: 1_200, vatPence: 200 },
    });
    expect(workPayOfVersion(banded, gift)).toEqual({
      labourPence: 6_600,
      giftPence: 1_800,
      payRule: 'tiers',
      payRuleVersion: 1,
    });
    const { routeBandPence, ...work } = workOutPay(banded, gift)!;
    expect(work).toEqual(workPayOfVersion(banded, gift));
    expect(routeBandPence).toBe(1_000);
  });
});

// Intent (HAO-2203, from HAO-876 Part 3's plan: "Pay: each part is paid on its own lines, with its own
// visit minimum"): a team day splits the one version into the lead's share and the partner's.
describe('what a team day’s version works out for each handyman', () => {
  /** The plumbing line above, and £60 of shelving in half an hour that the partner does. */
  const teamVersion = () => {
    const team = version({
      payTiers: DEFAULT_PAY_TIERS,
      dateRouteChosen: { day: '2026-11-25', band: 'new_day', bandPence: 1_200, vatPence: 200 },
    });
    team.lines.push({
      ...team.lines[0]!,
      lineKey: 'line_2',
      category: 'shelving',
      labourPence: 6_000,
      minutes: 30,
      materials: [],
    });
    return team;
  };
  const gift = {
    skuId: crypto.randomUUID(),
    label: 'Reseal a basin',
    category: 'silicone_sealant' as const,
    listPricePence: 4_000,
    vatPence: 0,
    minutes: 30,
    handymanPayBps: 10_000,
  };

  it('pays the lead his own lines with the band and the gift, and the partner hers alone at her own visit minimum', () => {
    const partnerLineKeys = new Set(['line_2']);
    // The plumbing at 55% is 6,600p, the band 1,000p net of its VAT, the gift 1,800p as above.
    expect(workOutSharePay(teamVersion(), { role: 'lead', partnerLineKeys }, gift)).toEqual({
      labourPence: 6_600,
      routeBandPence: 1_000,
      giftPence: 1_800,
      payRule: 'tiers',
      payRuleVersion: 1,
    });
    // The shelving at 45% is 2,700p, under the general tier's £40 visit minimum, which her visit gets.
    expect(workOutSharePay(teamVersion(), { role: 'partner', partnerLineKeys }, gift)).toEqual({
      labourPence: 4_000,
      routeBandPence: 0,
      giftPence: 0,
      payRule: 'tiers',
      payRuleVersion: 1,
    });
  });

  it('pays one handyman the whole version when there is no team day', () => {
    expect(workOutSharePay(teamVersion(), null, gift)).toEqual(workOutPay(teamVersion(), gift));
  });
});

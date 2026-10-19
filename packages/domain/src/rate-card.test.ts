/**
 * The rate card's arithmetic and the diff between two quote versions (WP5).
 */
import { describe, expect, it } from 'vitest';
import { diffChangesAnything, diffQuoteVersions, type DiffableVersion } from './quote-diff';
import { labourAtRate, materialAtMarkup, priceAtRateCard } from './rate-card';

const RATE = { hourlyPence: 4500, minimumChargePence: 6000, materialsMarkupBps: 1500 };

describe('a quote at the rate card', () => {
  it('prices time at the hourly rate and materials at the markup, to the penny', () => {
    expect(labourAtRate(90, 4500)).toBe(6750);
    expect(materialAtMarkup(650, 1, 1500)).toBe(748);
    // The tap swap in the quote suite: 1.5 hours and a mixer tap with its connectors.
    const price = priceAtRateCard(
      [
        {
          key: 'tap',
          minutes: 90,
          materials: [
            { ref: 'sku:mixer-tap-chrome', quantity: 1, unitCostPence: 5500 },
            { ref: 'sku:flexi-tap-connector-pair', quantity: 1, unitCostPence: 900 },
          ],
        },
      ],
      RATE,
    );
    expect(price.totalPence).toBe(14_110);
    expect(price.lines[0]).toMatchObject({
      labourPence: 6750,
      materialsCostPence: 6400,
      materialsPence: 7360,
    });
    expect(price.minimumTopUpPence).toBe(0);
  });

  it('tops a small job up to the minimum charge on its first line', () => {
    const price = priceAtRateCard(
      [
        { key: 'a', minutes: 30, materials: [] },
        { key: 'b', minutes: 15, materials: [] },
      ],
      RATE,
    );
    expect(price.labourPence).toBe(3375);
    expect(price.minimumTopUpPence).toBe(2625);
    expect(price.totalPence).toBe(6000);
    expect(price.lines[0]!.adjustmentPence).toBe(2625);
    expect(price.lines[1]!.adjustmentPence).toBe(0);
    expect(price.lines.reduce((sum, l) => sum + l.totalPence, 0)).toBe(price.totalPence);
  });

  it('charges nothing for no lines', () => {
    expect(priceAtRateCard([], RATE).totalPence).toBe(0);
  });
});

describe('the diff between two versions', () => {
  const v1: DiffableVersion = {
    versionNo: 1,
    totalPence: 14_110,
    lines: [
      {
        lineKey: 'tap',
        description: 'Replace kitchen mixer tap',
        minutes: 90,
        labourPence: 6750,
        materialsPence: 7360,
        materials: [
          { ref: 'sku:mixer-tap-chrome', quantity: 1 },
          { ref: 'sku:flexi-tap-connector-pair', quantity: 1 },
        ],
      },
      {
        lineKey: 'reseal',
        description: 'Reseal round the sink',
        minutes: 30,
        labourPence: 2250,
        materialsPence: 748,
        materials: [{ ref: 'sku:silicone-sanitary', quantity: 1 }],
      },
    ],
  };

  it('names the lines added, removed and changed, and the total before and after', () => {
    const v2: DiffableVersion = {
      versionNo: 2,
      totalPence: 15_000,
      lines: [
        {
          ...v1.lines[0]!,
          minutes: 120,
          labourPence: 9000,
          materials: [
            { ref: 'sku:mixer-tap-chrome', quantity: 1 },
            { ref: 'sku:flexi-tap-connector-pair', quantity: 1 },
            { ref: 'sku:isolation-valve-15mm', quantity: 2 },
          ],
        },
        {
          lineKey: 'valve',
          description: 'Fit an isolation valve',
          minutes: 15,
          labourPence: 1125,
          materialsPence: 0,
          materials: [],
        },
      ],
    };
    const diff = diffQuoteVersions(v1, v2);
    expect(diff.fromVersionNo).toBe(1);
    expect(diff.toVersionNo).toBe(2);
    expect(diff.added).toEqual([{ lineKey: 'valve', description: 'Fit an isolation valve' }]);
    expect(diff.removed).toEqual([{ lineKey: 'reseal', description: 'Reseal round the sink' }]);
    expect(diff.changed).toEqual([
      {
        lineKey: 'tap',
        description: 'Replace kitchen mixer tap',
        minutes: { from: 90, to: 120 },
        labourPence: { from: 6750, to: 9000 },
        materialsAdded: [{ ref: 'sku:isolation-valve-15mm', quantity: 2 }],
      },
    ]);
    expect(diff.totalPence).toEqual({ from: 14_110, to: 15_000 });
    expect(diffChangesAnything(diff)).toBe(true);
  });

  it('records nothing for the same version written again', () => {
    const diff = diffQuoteVersions(v1, { ...v1, versionNo: 2 });
    expect(diff.changed).toEqual([]);
    expect(diffChangesAnything(diff)).toBe(false);
  });
});

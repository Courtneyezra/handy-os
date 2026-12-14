// Intent: HAO-611 piece 8 — what a weekly run decides from what it read: it shifts a running test's
// split in shift mode, only proposes in propose mode, leaves a locked or switched-off test alone, and
// counts only the links first opened while the test ran. The bar's colour test stands for any test
// of two versions. The page test has three, and its baseline is the business's standard page (the
// quote page redesign: the page it replaced stays a version a business can switch back to).
import { AGENT_MIN_BASELINE_PERCENT } from '@handy-os/domain';
import {
  DEFAULT_MEASURING_AGENT,
  type MeasuringAgentConfig,
  type QuotePageVariation,
} from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { planMeasuringAgent } from './measuring-agent';
import type { QuoteOutcome } from './quote-outcomes';

const now = new Date('2026-12-07T06:00:00.000Z');
const window = { from: new Date('2026-11-06T06:00:00.000Z'), to: new Date('2026-12-04T06:00:00.000Z') };
const off = { page: false, defaultDay: false, barTheme: false, giftCard: false };

/** `n` links of the landlord group opened under a bar colour, `booked` of them paid. */
function links(
  barTheme: QuotePageVariation['barTheme'],
  n: number,
  booked: number,
  group: QuoteOutcome['group'] = 'landlord',
  openedAt = new Date('2026-11-20'),
) {
  return Array.from({ length: n }, (_, i): QuoteOutcome => ({
    jobId: `${group}-${barTheme}-${i}`,
    openedAt,
    variation: { page: 'price_first', defaultDay: 'preset', barTheme, giftCard: 'shown' },
    paid: i < booked,
    group,
  }));
}

/** `n` landlord links opened on a page of the page test, `booked` of them paid. */
function pageLinks(page: QuotePageVariation['page'], n: number, booked: number) {
  return Array.from({ length: n }, (_, i): QuoteOutcome => ({
    jobId: `landlord-${page}-${i}`,
    openedAt: new Date('2026-11-20'),
    variation: { page, defaultDay: 'preset', barTheme: 'dark', giftCard: 'shown' },
    paid: i < booked,
    group: 'landlord',
  }));
}

const plan = (over: {
  config?: Partial<MeasuringAgentConfig>;
  running?: Partial<typeof off>;
  outcomes?: QuoteOutcome[];
  ranAt?: (test: string, at: Date) => boolean;
  standardPage?: QuotePageVariation['page'];
}) =>
  planMeasuringAgent({
    config: { ...DEFAULT_MEASURING_AGENT, ...over.config },
    running: { ...off, barTheme: true, ...over.running },
    standardPage: over.standardPage ?? 'price_first',
    outcomes: over.outcomes ?? [...links('dark', 100, 10), ...links('light', 100, 30)],
    ranAt: over.ranAt ?? (() => true),
    now,
    window,
  });

describe('planMeasuringAgent', () => {
  it('shifts a running test toward the version that books more, and reports what it read', () => {
    const { report, weights } = plan({});
    expect(report.tests).toHaveLength(1);
    expect(report.tests[0]).toMatchObject({ test: 'barTheme', outcome: 'moved' });
    expect(weights.barTheme?.landlord).toEqual({ dark: 30, light: 70 });
    expect(report.tests[0]!.pooled).toEqual({
      dark: { opened: 100, booked: 10 },
      light: { opened: 100, booked: 30 },
    });
    expect([report.from, report.to]).toEqual(['2026-11-06', '2026-12-04']);
  });

  it('only proposes in propose mode: the same move is in the report and no split is set', () => {
    const { report, weights } = plan({ config: { mode: 'propose' } });
    expect(report.tests[0]).toMatchObject({ outcome: 'proposed' });
    expect(report.tests[0]!.groups.find((g) => g.group === 'landlord')!.to).toEqual({
      dark: 30,
      light: 70,
    });
    expect(weights).toEqual({});
  });

  it('leaves a locked test alone and skips one that is not running', () => {
    const locked = plan({ config: { locked: ['barTheme'] } });
    expect(locked.report.tests).toEqual([{ test: 'barTheme', outcome: 'locked', pooled: {}, groups: [] }]);
    expect(locked.weights).toEqual({});
    expect(plan({ running: { barTheme: false } }).report.tests).toEqual([]);
  });

  it('counts only links first opened while the test was running', () => {
    const { report } = plan({ ranAt: () => false });
    expect(report.tests[0]).toMatchObject({ outcome: 'too_little_data' });
    expect(report.tests[0]!.pooled).toEqual({
      dark: { opened: 0, booked: 0 },
      light: { opened: 0, booked: 0 },
    });
  });

  it('says it left the split as it was when the stored split already matches, whatever order its keys come back in', () => {
    // A stored split reads back from the database in its own key order: light before dark.
    const stored = { light: 80, dark: 20 };
    const { report } = plan({
      config: {
        weights: {
          barTheme: {
            own_home: stored,
            landlord: stored,
            managing_agent: stored,
            business_premises: stored,
            unknown: stored,
          },
        },
      },
      outcomes: (['own_home', 'landlord', 'managing_agent', 'business_premises', 'unknown'] as const).flatMap(
        (g) => [...links('dark', 100, 10, g), ...links('light', 100, 60, g)],
      ),
    });
    expect(report.tests[0]!.outcome).toBe('unchanged');
  });

  it('moves nothing on too few links, and says so', () => {
    const { report, weights } = plan({ outcomes: [...links('dark', 20, 2), ...links('light', 20, 8)] });
    expect(report.tests[0]).toMatchObject({ outcome: 'too_little_data' });
    expect(weights).toEqual({});
  });

  // A baseline is never stopped and keeps its least share; any other version that books far worse
  // than it is stopped. So the page a business chose as its standard stays open to customers.
  describe('the page test’s baseline', () => {
    const outcomes = [
      ...pageLinks('express', 100, 2),
      ...pageLinks('price_first', 100, 40),
      ...pageLinks('live', 100, 40),
    ];
    const landlords = (standardPage: QuotePageVariation['page']) =>
      plan({ running: { barTheme: false, page: true }, outcomes, standardPage }).report.tests[0]!.groups.find(
        (g) => g.group === 'landlord',
      )!;

    it('is the business’s standard page, which keeps its share however badly it books', () => {
      const express = landlords('express');
      expect(express.stopped).toEqual([]);
      expect(express.to.express).toBe(AGENT_MIN_BASELINE_PERCENT);
    });

    it('is not the Express page once the business’s standard page is another', () => {
      const priceFirst = landlords('price_first');
      expect(priceFirst.stopped).toEqual(['express']);
      expect(priceFirst.to.express).toBe(0);
    });
  });
});

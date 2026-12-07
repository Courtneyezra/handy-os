// Intent: HAO-611 piece 8 — what a weekly run decides from what it read: it shifts a running test's
// split in shift mode, only proposes in propose mode, leaves a locked or switched-off test alone, and
// counts only the links first opened while the test ran.
import { DEFAULT_MEASURING_AGENT, type MeasuringAgentConfig } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { planMeasuringAgent } from './measuring-agent';
import type { QuoteOutcome } from './quote-outcomes';

const now = new Date('2026-12-07T06:00:00.000Z');
const window = { from: new Date('2026-11-06T06:00:00.000Z'), to: new Date('2026-12-04T06:00:00.000Z') };
const off = { page: false, defaultDay: false, barTheme: false, giftCard: false };

/** `n` links of the landlord group opened under a page variant, `booked` of them paid. */
function links(
  page: 'express' | 'live',
  n: number,
  booked: number,
  group: QuoteOutcome['group'] = 'landlord',
  openedAt = new Date('2026-11-20'),
) {
  return Array.from({ length: n }, (_, i): QuoteOutcome => ({
    jobId: `${group}-${page}-${i}`,
    openedAt,
    variation: { page, defaultDay: 'preset', barTheme: 'dark', giftCard: 'shown' },
    paid: i < booked,
    group,
  }));
}

const plan = (over: {
  config?: Partial<MeasuringAgentConfig>;
  running?: Partial<typeof off>;
  outcomes?: QuoteOutcome[];
  ranAt?: (test: string, at: Date) => boolean;
}) =>
  planMeasuringAgent({
    config: { ...DEFAULT_MEASURING_AGENT, ...over.config },
    running: { ...off, page: true, ...over.running },
    outcomes: over.outcomes ?? [...links('express', 100, 10), ...links('live', 100, 30)],
    ranAt: over.ranAt ?? (() => true),
    now,
    window,
  });

describe('planMeasuringAgent', () => {
  it('shifts a running test toward the version that books more, and reports what it read', () => {
    const { report, weights } = plan({});
    expect(report.tests).toHaveLength(1);
    expect(report.tests[0]).toMatchObject({ test: 'page', outcome: 'moved' });
    expect(weights.page?.landlord).toEqual({ express: 30, live: 70 });
    expect(report.tests[0]!.pooled).toEqual({
      express: { opened: 100, booked: 10 },
      live: { opened: 100, booked: 30 },
    });
    expect([report.from, report.to]).toEqual(['2026-11-06', '2026-12-04']);
  });

  it('only proposes in propose mode: the same move is in the report and no split is set', () => {
    const { report, weights } = plan({ config: { mode: 'propose' } });
    expect(report.tests[0]).toMatchObject({ outcome: 'proposed' });
    expect(report.tests[0]!.groups.find((g) => g.group === 'landlord')!.to).toEqual({
      express: 30,
      live: 70,
    });
    expect(weights).toEqual({});
  });

  it('leaves a locked test alone and skips one that is not running', () => {
    const locked = plan({ config: { locked: ['page'] } });
    expect(locked.report.tests).toEqual([{ test: 'page', outcome: 'locked', pooled: {}, groups: [] }]);
    expect(locked.weights).toEqual({});
    expect(plan({ running: { page: false } }).report.tests).toEqual([]);
  });

  it('counts only links first opened while the test was running', () => {
    const { report } = plan({ ranAt: () => false });
    expect(report.tests[0]).toMatchObject({ outcome: 'too_little_data' });
    expect(report.tests[0]!.pooled).toEqual({
      express: { opened: 0, booked: 0 },
      live: { opened: 0, booked: 0 },
    });
  });

  it('says it left the split as it was when the stored split already matches, whatever order its keys come back in', () => {
    // A stored split reads back from the database shortest key first: live before express.
    const stored = { live: 80, express: 20 };
    const { report } = plan({
      config: {
        weights: {
          page: {
            own_home: stored,
            landlord: stored,
            managing_agent: stored,
            business_premises: stored,
            unknown: stored,
          },
        },
      },
      outcomes: (['own_home', 'landlord', 'managing_agent', 'business_premises', 'unknown'] as const).flatMap(
        (g) => [...links('express', 100, 10, g), ...links('live', 100, 60, g)],
      ),
    });
    expect(report.tests[0]!.outcome).toBe('unchanged');
  });

  it('moves nothing on too few links, and says so', () => {
    const { report, weights } = plan({ outcomes: [...links('express', 20, 2), ...links('live', 20, 8)] });
    expect(report.tests[0]).toMatchObject({ outcome: 'too_little_data' });
    expect(weights).toEqual({});
  });
});

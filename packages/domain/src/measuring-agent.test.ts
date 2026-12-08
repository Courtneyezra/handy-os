// Intent: HAO-611 piece 8, the weekly measuring agent shifts quotes between approved versions, within
// guardrails: the baseline keeps a fifth, a clearly worse version is stopped, one run moves a version
// by at most 20 points, and it learns across groups together.
import { describe, expect, it } from 'vitest';
import { assignWeightedVariant } from './variation';
import { evenSplit, planSplit, type AgentCount } from './measuring-agent';

const VARIANTS = ['express', 'live'] as const;
const counts = (express: AgentCount, live: AgentCount) => ({ express, live });
const first = (plan: ReturnType<typeof planSplit>, group: string) =>
  plan.groups.find((g) => g.group === group)!;

describe('planSplit', () => {
  it('moves nothing below 100 opened links across every group', () => {
    const plan = planSplit({
      variants: VARIANTS,
      counts: { landlord: counts({ opened: 40, booked: 20 }, { opened: 40, booked: 2 }) },
      current: {},
      seed: 'w1:page',
    });
    expect(plan.enough).toBe(false);
    expect(first(plan, 'landlord').to).toEqual({ express: 50, live: 50 });
  });

  it('shifts toward the version that books more, by at most 20 points in a run', () => {
    // live books 30 of 100 opened in each of two groups, express 10 of 100: live is far ahead.
    const plan = planSplit({
      variants: VARIANTS,
      counts: {
        landlord: counts({ opened: 100, booked: 10 }, { opened: 100, booked: 30 }),
        own_home: counts({ opened: 100, booked: 10 }, { opened: 100, booked: 30 }),
      },
      current: {},
      seed: 'w1:page',
    });
    expect(plan.enough).toBe(true);
    // Target is 20 for the baseline and 80 for live; 30 points away, so the run goes 20 of them.
    expect(first(plan, 'landlord').to).toEqual({ express: 30, live: 70 });
  });

  it('never takes the baseline below a fifth however many weeks it runs', () => {
    let current: Record<string, Record<string, number> | undefined> = {};
    for (let week = 0; week < 6; week++) {
      const plan = planSplit({
        variants: VARIANTS,
        counts: { landlord: counts({ opened: 200, booked: 20 }, { opened: 200, booked: 70 }) },
        current,
        seed: `w${week}:page`,
      });
      current = Object.fromEntries(plan.groups.map((g) => [g.group, g.to]));
    }
    expect(current.landlord).toEqual({ express: 20, live: 80 });
  });

  it('stops a version whose bookings are clearly below the baseline, in one run', () => {
    const plan = planSplit({
      variants: VARIANTS,
      counts: { landlord: counts({ opened: 200, booked: 40 }, { opened: 200, booked: 4 }) },
      current: {},
      seed: 'w1:page',
    });
    const group = first(plan, 'landlord');
    expect(group.stopped).toEqual(['live']);
    expect(group.to).toEqual({ express: 100, live: 0 });
  });

  it('keeps a stopped version at zero the next week, when its links have aged out and it has no evidence', () => {
    const plan = planSplit({
      variants: VARIANTS,
      counts: { landlord: counts({ opened: 200, booked: 40 }, { opened: 0, booked: 0 }) },
      current: { landlord: { express: 100, live: 0 } },
      seed: 'w2:page',
    });
    expect(first(plan, 'landlord').stopped).toEqual(['live']);
    expect(first(plan, 'landlord').to).toEqual({ express: 100, live: 0 });
  });

  it('does not stop a version that is only slightly lower, and keeps both at their floors', () => {
    const plan = planSplit({
      variants: VARIANTS,
      counts: { landlord: counts({ opened: 200, booked: 20 }, { opened: 200, booked: 18 }) },
      current: {},
      seed: 'w1:page',
    });
    const group = first(plan, 'landlord');
    expect(group.stopped).toEqual([]);
    expect(group.to.express!).toBeGreaterThanOrEqual(20);
    expect(group.to.live!).toBeGreaterThanOrEqual(10);
    expect(group.to.express! + group.to.live!).toBe(100);
  });

  it('does not stop on a version opened fewer than 50 times', () => {
    const plan = planSplit({
      variants: VARIANTS,
      counts: { landlord: counts({ opened: 200, booked: 40 }, { opened: 40, booked: 0 }) },
      current: {},
      seed: 'w1:page',
    });
    expect(first(plan, 'landlord').stopped).toEqual([]);
  });

  it('gives a group with no links the pooled result, so groups are learned together', () => {
    const plan = planSplit({
      variants: VARIANTS,
      counts: {
        landlord: counts({ opened: 200, booked: 20 }, { opened: 200, booked: 70 }),
        managing_agent: counts({ opened: 0, booked: 0 }, { opened: 0, booked: 0 }),
      },
      current: {},
      seed: 'w1:page',
    });
    expect(first(plan, 'managing_agent').to.live).toBeGreaterThan(50);
  });

  // Intent: HAO-633 review, a version with no opens has shown nothing, so it is not pulled up.
  it('does not push a version with no opens past even in a group with no links of its own', () => {
    let current: Record<string, Record<string, number> | undefined> = {
      own_home: { express: 70, live: 30 },
    };
    for (let week = 0; week < 3; week++) {
      const plan = planSplit({
        variants: VARIANTS,
        counts: { landlord: counts({ opened: 150, booked: 30 }, { opened: 0, booked: 0 }) },
        current,
        seed: `w${week}:page`,
      });
      current = Object.fromEntries(plan.groups.map((g) => [g.group, g.to]));
      expect(current.own_home!.live).toBeLessThanOrEqual(50);
    }
  });

  it('gives the same split for the same counts and seed', () => {
    const input = {
      variants: VARIANTS,
      // Close results, so the split rests on the draws and not on a clear winner.
      counts: { landlord: counts({ opened: 200, booked: 40 }, { opened: 200, booked: 44 }) },
      current: {},
      seed: 'w1:page',
    };
    expect(planSplit(input)).toEqual(planSplit(input));
  });
});

describe('evenSplit', () => {
  it('splits 100 over the variants, the first taking the remainder', () => {
    expect(evenSplit(['a', 'b', 'c'])).toEqual({ a: 34, b: 33, c: 33 });
  });
});

describe('assignWeightedVariant', () => {
  const keys = Array.from({ length: 10_000 }, (_, i) => `link-${i}`);
  it('shows the first variant to about its share of links', () => {
    const live = keys.filter(
      (k) => assignWeightedVariant(k, 'page', VARIANTS, { express: 70, live: 30 }) === 'express',
    ).length;
    expect(live / keys.length).toBeGreaterThan(0.67);
    expect(live / keys.length).toBeLessThan(0.73);
  });
  it('keeps every link on a variant whose share grows', () => {
    for (const k of keys.slice(0, 2000))
      if (assignWeightedVariant(k, 'page', VARIANTS, { express: 50, live: 50 }) === 'express')
        expect(assignWeightedVariant(k, 'page', VARIANTS, { express: 60, live: 40 })).toBe('express');
  });
  it('shows nobody a variant with a zero share', () => {
    for (const k of keys.slice(0, 2000))
      expect(assignWeightedVariant(k, 'page', VARIANTS, { express: 100, live: 0 })).toBe('express');
  });
});

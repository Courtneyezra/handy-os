/**
 * The days the quote agent's diary tool stores for a tier are days the quote page will show: a tier
 * the page keeps out of Priority's reach (`tierDays` in apps/api/src/quote-choice.ts) is suggested
 * days only after it. Invented handyman and job; the drive is the local estimate.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addTestHandyman, addTestJob, milesNorth } from '@handy-os/orchestration/testing';
import { loadFlexConfig } from '@handy-os/quoting';
import { quoteAgentTools, suggestionReach } from './quote-agent-lane';

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

/** Wednesday 4 November 2026: tomorrow is Thursday 5th, and Priority holds Thursday and Friday. */
const WEDNESDAY = new Date('2026-11-04T10:00:00Z');
/** Friday 6 November 2026: tomorrow is Saturday 7th, and Priority holds through Monday 9th, his next working day. */
const FRIDAY = new Date('2026-11-06T10:00:00Z');

async function emptyWeek(now: Date) {
  const handyman = await addTestHandyman(t.db, business, { skills: ['reach'], radiusMiles: 15, now });
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: ['reach'],
    postcode: 'NG9 1AA',
    location: milesNorth(1),
  });
  const tools = quoteAgentTools(
    t.db,
    business,
    { jobId, postcode: 'NG9 1AA', ...milesNorth(1) },
    { now, slotLimit: 10 },
  );
  return { handyman, tools };
}

describe('the days the diary tool suggests for each tier', () => {
  it('starts Flex and Pick a Day after Priority’s reach, so the page shows every Flex day stored', async () => {
    const { handyman, tools } = await emptyWeek(WEDNESDAY);
    const flex = (await tools.suggest_slots(handyman, 'NG9 1AA', 'flex', 60)).days.map((d) => d.date);
    // An empty Monday-to-Friday diary: every day ties on the route, so the sooner days come first,
    // over Flex's 14 days from tomorrow less Priority's Thursday and Friday.
    expect(flex).toEqual([
      '2026-11-09',
      '2026-11-10',
      '2026-11-11',
      '2026-11-12',
      '2026-11-13',
      '2026-11-16',
      '2026-11-17',
      '2026-11-18',
    ]);
    const pick = (await tools.suggest_slots(handyman, 'NG9 1AA', 'pick_a_day', 60)).days.map((d) => d.date);
    expect(pick[0]).toBe('2026-11-09');
    // Relax is the business's pick: the page keeps none of its window for Priority.
    const relax = (await tools.suggest_slots(handyman, 'NG9 1AA', 'relax', 60)).days.map((d) => d.date);
    expect(relax).toContain('2026-11-05');
  });

  it('carries Priority’s reach over a weekend to his next working day', async () => {
    const { handyman, tools } = await emptyWeek(FRIDAY);
    const flex = (await tools.suggest_slots(handyman, 'NG9 1AA', 'flex', 60)).days.map((d) => d.date);
    expect(flex).toEqual([
      '2026-11-10',
      '2026-11-11',
      '2026-11-12',
      '2026-11-13',
      '2026-11-16',
      '2026-11-17',
      '2026-11-18',
      '2026-11-19',
      '2026-11-20',
    ]);
  });

  it('suggests nothing when Priority’s reach covers the whole of the tier’s', async () => {
    // Wednesdays only: from Wednesday 4th his next working day is Wednesday 11th, Flex's last day.
    const handyman = await addTestHandyman(t.db, business, { skills: ['reach'], days: [3], now: WEDNESDAY });
    const rules = (await withBusiness(t.db, business, loadFlexConfig)).tiers;
    // A Flex of 7 days, as before the 14-day window.
    const flex = { ...rules.find((rule) => rule.tier === 'flex')!, horizonDays: 7, windowDays: 7 };
    const reachFrom = (now: Date, rule = flex) =>
      withBusiness(t.db, business, (scope) => suggestionReach(scope, rules, rule, handyman, now));
    expect(await reachFrom(WEDNESDAY)).toBeNull();
    // From Thursday 5th, Flex reaches Thursday 12th: the one day after Priority's.
    expect(await reachFrom(new Date('2026-11-05T10:00:00Z'))).toEqual({ startOffsetDays: 7, windowDays: 1 });
    // Flex's own 14 days run past Wednesday 11th: Thursday 12th to Wednesday 18th are left.
    expect(
      await reachFrom(
        WEDNESDAY,
        rules.find((rule) => rule.tier === 'flex')!,
      ),
    ).toEqual({
      startOffsetDays: 8,
      windowDays: 7,
    });
  });
});

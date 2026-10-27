/**
 * Synthetic proof of one handyman's job end to end: a handyman with his own working week, and a job
 * the real matcher offers him. Nobody here is real; the property sits in an invented street in NG5.
 */
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { routedDayMatch, startOfferChain } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob, TEST_CENTRE } from '@handy-os/orchestration/testing';
import { draftAgentQuote } from '@handy-os/quoting';
import { setStandingDay } from '@handy-os/scheduling';

/** Sherwood, NG5: about two miles north of his base in the middle of Nottingham. */
const SHERWOOD = { latitude: 52.9842, longitude: -1.1497 };

export interface HandymanJourney {
  partyId: string;
  jobId: string;
  offerId: string;
}

/**
 * Casey works Monday to Friday, 08:00 to 17:00: a normal trade day, which his own hours split into a
 * morning and an afternoon. The job is priced at draft, and the matcher offers it to him, the way the
 * draft's `offer.start` does.
 */
export async function seedHandymanJourney(
  db: Database,
  business: SeededBusiness,
  now: Date,
): Promise<HandymanJourney> {
  const fixtures = systemActor('iphone-handyman-journey');
  const partyId = await addTestHandyman(db, business, {
    displayName: 'Casey Example',
    skills: ['door_fitting', 'carpentry'],
    base: TEST_CENTRE,
    radiusMiles: 15,
    now,
  });
  await withBusiness(db, business, async (scope) => {
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId, dayOfWeek, startTime: '08:00', endTime: '17:00', isActive: true, by: fixtures },
        // A moment after the 09:00 to 18:00 week the helper vouched: each write is its own event.
        new Date(now.getTime() + 1),
      );
  });
  const jobId = await addTestJob(db, business, {
    customerPartyId: business.parties.customer,
    postcode: 'NG5 1AA',
    skills: ['door_fitting'],
    minutes: 150,
    location: SHERWOOD,
  });
  // Drafted as the quote agent drafts it (WP5): priced for the nearest handyman, with the date tiers
  // from config and no route days yet, which her first open asks for.
  await draftAgentQuote(
    db,
    business,
    {
      jobId,
      pricedForPartyId: partyId,
      lines: [
        {
          lineKey: 'back-door',
          description: 'Rehang the sticking back door',
          category: 'door_fitting',
          minutes: 120,
          materials: [],
          confidence: 0.9,
          assumptions: ['The frame is sound.'],
        },
        {
          lineKey: 'latch',
          description: 'Fit a new latch',
          category: 'carpentry',
          minutes: 30,
          materials: [],
          confidence: 0.9,
          assumptions: [],
        },
      ],
      openQuestions: [],
      explanation: 'The back door sticks in its frame: rehang it so it closes cleanly, and fit a new latch.',
      headline: { contextualHeadline: 'Back Door Closing Cleanly', jobTopLine: 'Rehang the back door' },
      flexDays: {},
      attemptKey: `iphone-handyman-journey:${jobId}`,
    },
    now,
  );
  const step = await withBusiness(db, business, (scope) =>
    startOfferChain(scope, { jobId, by: fixtures }, now, {
      // The real routed match, narrowed to Casey so the seeded handymen cannot take it first.
      match: async (inner, query, at) =>
        (await routedDayMatch(inner, query, at)).filter((c) => c.contractorPartyId === partyId),
    }),
  );
  if (step.outcome !== 'offered') throw new Error(`the journey job was not offered: ${JSON.stringify(step)}`);
  return { partyId, jobId, offerId: step.offerId };
}

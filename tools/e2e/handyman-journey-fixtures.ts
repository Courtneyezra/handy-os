/**
 * Synthetic proof of one handyman's job end to end: a handyman with his own working week, and a job
 * the real matcher offers him. Nobody here is real; the property sits in an invented street in NG5.
 */
import { randomUUID } from 'node:crypto';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { routedDayMatch, startOfferChain } from '@handy-os/orchestration';
import { addTestHandyman, TEST_CENTRE } from '@handy-os/orchestration/testing';
import { draftAgentQuote, setHandymanRateCard } from '@handy-os/quoting';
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
    // This journey exercises approval and booking with viable synthetic contractor costs.
    await setHandymanRateCard(scope, {
      partyId,
      hourlyPence: 1200,
      minimumChargePence: 1200,
      materialsMarkupBps: 1500,
      by: fixtures,
    });
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId, dayOfWeek, startTime: '08:00', endTime: '17:00', isActive: true, by: fixtures },
        // A moment after the 09:00 to 18:00 week the helper vouched: each write is its own event.
        new Date(now.getTime() + 1),
      );
  });
  // The job as the desk opens it: a placed property and an objective, and no task until it is booked,
  // so what it needs is read from the draft's lines.
  const jobId = await withBusiness(db, business, async (scope) => {
    const { tx, businessId } = scope;
    const propertyId = randomUUID();
    await tx.insert(schema.properties).values({
      id: propertyId,
      businessId,
      address: { line1: '9 Example Grove', town: 'Nottingham' },
      postcode: 'NG5 1AA',
      dedupeKey: `iphone-journey-${propertyId}`,
      latitude: SHERWOOD.latitude,
      longitude: SHERWOOD.longitude,
    });
    await appendEvent(scope, {
      type: 'property.created',
      actor: fixtures,
      subjectId: propertyId,
      payload: {},
      idempotencyKey: `iphone-journey:property.created:${propertyId}`,
    });
    const objectiveId = randomUUID();
    await tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId,
      title: 'Rehang the back door',
      requestedByPartyId: business.parties.customer,
      propertyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: fixtures,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `iphone-journey:objective.created:${objectiveId}`,
    });
    const id = randomUUID();
    await tx.insert(schema.jobs).values({
      id,
      businessId,
      objectiveId,
      propertyId,
      customerPartyId: business.parties.customer,
      stage: 'scoping',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: fixtures,
      subjectId: id,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `iphone-journey:job.created:${id}`,
      jobId: id,
    });
    return id;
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

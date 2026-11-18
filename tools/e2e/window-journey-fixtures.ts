/**
 * Synthetic proof of the founder's decision of 18 Nov 2026 on bookable dates: an urgent job, a
 * handyman free only three weeks out who is never offered it, and a handyman with no working days
 * who is, and who accepts by picking a day inside the customer's window. Nobody here is real; the
 * property sits in an invented street in NG5.
 */
import { randomUUID } from 'node:crypto';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { routedDayMatch, startOfferChain } from '@handy-os/orchestration';
import { addTestHandyman, TEST_CENTRE } from '@handy-os/orchestration/testing';
import { draftAgentQuote, setHandymanRateCard } from '@handy-os/quoting';
import { setTypedDay } from '@handy-os/scheduling';

/** Mapperley, NG3: a little north-east of the centre of Nottingham. */
const MAPPERLEY = { latitude: 52.9781, longitude: -1.1261 };

export interface WindowJourney {
  /** The handyman with no working days: offered the job, and accepts by picking his days. */
  partyId: string;
  /** The nearer handyman, free only three weeks out: never offered the urgent job. */
  laterPartyId: string;
  jobId: string;
  offerId: string;
}

export async function seedWindowJourney(
  db: Database,
  business: SeededBusiness,
  now: Date,
): Promise<WindowJourney> {
  const fixtures = systemActor('iphone-window-journey');
  const skills = ['tiling', 'grouting'];
  // No working days at all: he has opened none.
  const partyId = await addTestHandyman(db, business, {
    displayName: 'Pat Example',
    skills,
    base: { latitude: TEST_CENTRE.latitude - 0.02, longitude: TEST_CENTRE.longitude },
    radiusMiles: 15,
    days: [],
    now,
  });
  // Nearer, with one day open, three weeks out: outside an urgent window.
  const laterPartyId = await addTestHandyman(db, business, {
    displayName: 'Lee Example',
    skills,
    base: MAPPERLEY,
    radiusMiles: 15,
    days: [],
    now,
  });
  await withBusiness(db, business, async (scope) => {
    for (const who of [partyId, laterPartyId])
      await setHandymanRateCard(scope, {
        partyId: who,
        hourlyPence: 1200,
        minimumChargePence: 1200,
        materialsMarkupBps: 1500,
        by: fixtures,
      });
    await setTypedDay(
      scope,
      { partyId: laterPartyId, day: '2026-10-28', isAvailable: true, by: fixtures },
      new Date(now.getTime() + 1),
    );
  });
  const jobId = await withBusiness(db, business, async (scope) => {
    const { tx, businessId } = scope;
    const propertyId = randomUUID();
    await tx.insert(schema.properties).values({
      id: propertyId,
      businessId,
      address: { line1: '4 Sample Rise', town: 'Nottingham' },
      postcode: 'NG3 5AA',
      dedupeKey: `iphone-window-journey-${propertyId}`,
      latitude: MAPPERLEY.latitude,
      longitude: MAPPERLEY.longitude,
    });
    await appendEvent(scope, {
      type: 'property.created',
      actor: fixtures,
      subjectId: propertyId,
      payload: {},
      idempotencyKey: `iphone-window-journey:property.created:${propertyId}`,
    });
    const objectiveId = randomUUID();
    await tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId,
      title: 'Regrout the shower',
      requestedByPartyId: business.parties.customer,
      propertyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: fixtures,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `iphone-window-journey:objective.created:${objectiveId}`,
    });
    const id = randomUUID();
    // The desk read the customer as wanting it urgently: the window is today and the next two days.
    await tx.insert(schema.jobs).values({
      id,
      businessId,
      objectiveId,
      propertyId,
      customerPartyId: business.parties.customer,
      stage: 'scoping',
      customerTimeframe: { urgency: 'urgent', byDate: null, label: 'Invented: as soon as possible' },
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: fixtures,
      subjectId: id,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `iphone-window-journey:job.created:${id}`,
      jobId: id,
    });
    return id;
  });
  await draftAgentQuote(
    db,
    business,
    {
      jobId,
      pricedForPartyId: partyId,
      lines: [
        {
          lineKey: 'regrout',
          description: 'Rake out and regrout the shower tiles',
          category: 'tiling',
          minutes: 180,
          materials: [],
          confidence: 0.9,
          assumptions: [],
        },
      ],
      openQuestions: [],
      explanation: 'The grout in the shower has cracked: rake it out and regrout it so it is sealed again.',
      headline: { contextualHeadline: 'A Sealed Shower Again', jobTopLine: 'Regrout the shower' },
      flexDays: {},
      attemptKey: `iphone-window-journey:${jobId}`,
    },
    now,
  );
  const step = await withBusiness(db, business, (scope) =>
    startOfferChain(scope, { jobId, by: fixtures }, now, {
      // The real routed match, narrowed to these two so the other seeded handymen cannot take it.
      match: async (inner, query, at) =>
        (await routedDayMatch(inner, query, at)).filter((c) =>
          [partyId, laterPartyId].includes(c.contractorPartyId),
        ),
    }),
  );
  if (step.outcome !== 'offered' || step.contractorPartyId !== partyId)
    throw new Error(`the urgent job was not offered to the handyman with no days: ${JSON.stringify(step)}`);
  return { partyId, laterPartyId, jobId, offerId: step.offerId };
}

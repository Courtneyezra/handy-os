/**
 * Loopback-only doors for the onboarding journey: the link in the invitation the fake text provider
 * carried to a new handyman's phone, and a job the real matcher puts to him once his week is set.
 * Nobody here is real; the property sits in an invented street in NG5.
 */
import { randomUUID } from 'node:crypto';
import { systemActor } from '@handy-os/contracts';
import type { FakeProviders } from '@handy-os/comms/testing';
import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { findPartyByAddress, parsePhone } from '@handy-os/identity';
import { priceTestJob } from '@handy-os/quoting/testing';

/** Sherwood, NG5: inside a radius from a base in NG5. */
const SHERWOOD = { latitude: 52.9842, longitude: -1.1497 };
const fixtures = systemActor('iphone-onboarding-journey');

/** A placed job that needs one trade. Under customer picks it reaches him on the Feed, not as an offer. */
async function offerJobTo(db: Database, business: SeededBusiness, skill: string) {
  const jobId = await withBusiness(db, business, async (scope) => {
    const { tx, businessId } = scope;
    const record = async (type: 'property.created' | 'objective.created', subjectId: string) =>
      appendEvent(scope, {
        type,
        actor: fixtures,
        subjectId,
        payload: {},
        idempotencyKey: `iphone-onboarding:${type}:${subjectId}`,
      });
    const propertyId = randomUUID();
    await tx.insert(schema.properties).values({
      id: propertyId,
      businessId,
      address: { line1: '4 Example Close', town: 'Nottingham' },
      postcode: 'NG5 1AA',
      dedupeKey: `iphone-onboarding-${propertyId}`,
      latitude: SHERWOOD.latitude,
      longitude: SHERWOOD.longitude,
    });
    await record('property.created', propertyId);
    const objectiveId = randomUUID();
    await tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId,
      title: 'Fix the dripping kitchen tap',
      requestedByPartyId: business.parties.customer,
      propertyId,
    });
    await record('objective.created', objectiveId);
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
      idempotencyKey: `iphone-onboarding:job.created:${id}`,
      jobId: id,
    });
    const taskId = randomUUID();
    await tx.insert(schema.tasks).values({
      id: taskId,
      businessId,
      jobId: id,
      title: 'Fix the dripping kitchen tap',
      requiredSkills: [skill],
      requiredAccreditations: [],
      capability: 'human',
      estimatedMinutes: 60,
    });
    await appendEvent(scope, {
      type: 'task.created',
      actor: fixtures,
      subjectId: taskId,
      payload: { jobId: id },
      idempotencyKey: `iphone-onboarding:task.created:${taskId}`,
      jobId: id,
    });
    // The chain puts only a priced job to anyone.
    await priceTestJob(scope, id, 60);
    return id;
  });
  // Customer picks: the job goes on the Feed for him; no offer is made to him alone.
  return jobId;
}

/** The onboarding journey's doors, or null for any other path. */
export function onboardingDoors(deps: {
  db: Database;
  business: SeededBusiness;
  providers: FakeProviders;
  now: () => Date;
}): (request: Request, url: URL) => Promise<Response | null> {
  return async (request, url) => {
    if (url.pathname === '/__e2e/onboarding/invitation') {
      const to = parsePhone(url.searchParams.get('to') ?? '');
      const sent = deps.providers.messaging.sent.filter((message) => message.to === to).at(-1);
      const link = /https?:\/\/\S+\/join\/[A-Za-z0-9_-]{44}/.exec(sent?.body ?? '')?.[0] ?? null;
      return Response.json({ channel: sent?.channel ?? null, path: link ? new URL(link).pathname : null });
    }
    // The landlord link a number was texted, and how many texts that number has had.
    if (url.pathname === '/__e2e/landlord-link') {
      const to = parsePhone(url.searchParams.get('to') ?? '');
      const sent = deps.providers.messaging.sent.filter((message) => message.to === to);
      const link = /https?:\/\/\S+\/landlord\/[A-Za-z0-9_-]+/.exec(sent.at(-1)?.body ?? '')?.[0] ?? null;
      return Response.json({ texts: sent.length, path: link ? new URL(link).pathname : null });
    }
    if (url.pathname === '/__e2e/onboarding/offer' && request.method === 'POST') {
      const { mobile, skill } = (await request.json()) as { mobile: string; skill: string };
      const phone = parsePhone(mobile);
      const holder = phone
        ? await withBusiness(deps.db, deps.business, (scope) =>
            findPartyByAddress(scope, { kind: 'phone_e164', value: phone }),
          )
        : null;
      if (!holder) return Response.json({ outcome: 'no_such_handyman' }, { status: 404 });
      return Response.json(await offerJobTo(deps.db, deps.business, skill));
    }
    return null;
  };
}

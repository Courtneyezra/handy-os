/**
 * Customer picks, seeded through the real code: three quote links on one cast of invented handymen
 * (Dev rated, Joel new, Nina too far to be eligible), the job's instant-price verdict, its Feed post
 * and picks' clocks. `arrive` is the handymen putting themselves forward: `makeOffer`, as the Feed's
 * offer route calls it, so the price band, the free-extras list, the held day and the standing offer
 * are the real ones. Nothing is stood in for: the customer's page reads the API's own picks route.
 */
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { makeOffer, postJobToFeed, startPicksClocks, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { judgeInstantPrice } from '@handy-os/quoting';
import { ukDay } from '@handy-os/scheduling';
import { seedFixtureHandyman, seedQuoteFixture } from '@handy-os/api/testing';
import { and, eq } from 'drizzle-orm';

const BY = systemActor('e2e-picks');
const BEESTON = { latitude: 52.9254, longitude: -1.2155 };
const LONDON = { latitude: 51.5072, longitude: -0.1276 };
const SKILLS = ['plumbing', 'shelving'];

export type CustomerPicksName = 'instant' | 'offers' | 'guide';
export interface CustomerPicksFixtures {
  tokens: Record<CustomerPicksName, string>;
  /** The offers arrive on this job: Joel's and Dev's, each putting himself forward. */
  arrive: (name: CustomerPicksName) => Promise<void>;
}

export async function seedCustomerPicksFixtures(
  db: Database,
  business: SeededBusiness,
  now: () => Date,
): Promise<CustomerPicksFixtures> {
  const cast = new Map<string, string>();
  for (const member of [
    { name: 'Dev Patel', rating: 4.9, far: false, north: 0.026 },
    { name: 'Joel Mensah', rating: null, far: false, north: 0.064 },
    { name: 'Nina Ford', rating: 4.6, far: true, north: 0 },
  ]) {
    const partyId = await addTestHandyman(db, business, {
      skills: SKILLS,
      base: member.far ? LONDON : { latitude: BEESTON.latitude + member.north, longitude: BEESTON.longitude },
      radiusMiles: 10,
      rating: member.rating,
      days: [0, 1, 2, 3, 4, 5, 6],
      now: now(),
      displayName: member.name,
    });
    cast.set(member.name.split(' ')[0]!, partyId);
    await withBusiness(db, business, (scope) =>
      vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, now()),
    );
  }
  // The job is in Beeston.
  await withBusiness(db, business, async (scope) => {
    await scope.tx
      .update(schema.properties)
      .set({
        latitude: BEESTON.latitude,
        longitude: BEESTON.longitude,
        locationSource: 'postcode',
        postcode: 'NG9 1AA',
      })
      .where(
        and(
          eq(schema.properties.businessId, scope.businessId),
          eq(schema.properties.id, business.propertyId),
        ),
      );
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: BY,
      subjectId: business.propertyId,
      payload: {},
      idempotencyKey: `e2e-picks:property:${business.propertyId}`,
    });
  });

  const jobs = new Map<CustomerPicksName, string>();
  const tokens = {} as Record<CustomerPicksName, string>;
  for (const [name, confident] of [
    ['instant', true],
    ['offers', true],
    ['guide', false],
  ] as const) {
    const drafter = await seedFixtureHandyman(db, business, `Picks ${name} Drafter`, now());
    const fixture = await seedQuoteFixture(db, business, { handyman: drafter, title: `Picks ${name}` });
    jobs.set(name, fixture.jobId);
    tokens[name] = fixture.token;
    await withBusiness(db, business, async (scope) => {
      // The drafting handyman is the fixture's, not the job's: nobody holds it under customer picks.
      const [lead] = await scope.tx
        .select({ id: schema.assignments.id })
        .from(schema.assignments)
        .where(
          and(
            eq(schema.assignments.businessId, scope.businessId),
            eq(schema.assignments.jobId, fixture.jobId),
          ),
        );
      await scope.tx
        .update(schema.assignments)
        .set({ releasedAt: now(), releasedReason: 'fixture' })
        .where(and(eq(schema.assignments.businessId, scope.businessId), eq(schema.assignments.id, lead!.id)));
      await appendEvent(scope, {
        type: 'assignment.released',
        actor: BY,
        subjectId: lead!.id,
        payload: {},
        idempotencyKey: `e2e-picks:released:${lead!.id}`,
        jobId: fixture.jobId,
      });
      await judgeInstantPrice(scope, {
        quoteId: fixture.quoteId,
        jobId: fixture.jobId,
        scopeVersion: 1,
        modelConfident: confident,
        note: null,
        lineConfidences: confident ? [0.95, 0.95] : [0.6, 0.6],
        openQuestionImpacts: confident ? [] : ['high'],
        by: BY,
        attemptKey: `e2e-picks:${fixture.jobId}`,
        now: now(),
      });
      if ((await postJobToFeed(scope, fixture.jobId, now())) === 'posted')
        await startPicksClocks(scope, fixture.jobId, now());
    });
  }

  const offers = [
    { who: 'Joel', percent: 1.03, daysAhead: 6, extra: 'Bleed the radiators' },
    { who: 'Dev', percent: 0.95, daysAhead: 7, extra: 'Reseal round the shower tray' },
  ];
  return {
    tokens,
    arrive: async (name) => {
      const jobId = jobs.get(name)!;
      for (const offer of offers) {
        await withBusiness(db, business, async (scope) => {
          const [version] = await scope.tx
            .select({ total: schema.quoteVersions.totalPence })
            .from(schema.quoteVersions)
            .innerJoin(
              schema.quotes,
              and(
                eq(schema.quotes.businessId, schema.quoteVersions.businessId),
                eq(schema.quotes.id, schema.quoteVersions.quoteId),
              ),
            )
            .where(and(eq(schema.quotes.businessId, scope.businessId), eq(schema.quotes.jobId, jobId)));
          const price = Math.round((version!.total * offer.percent) / 100) * 100;
          // Each job takes its own days: a handyman's diary holds one job to a day.
          const later = name === 'guide' ? 2 : 0;
          const day = ukDay(new Date(now().getTime() + (offer.daysAhead + later) * 86_400_000));
          await makeOffer(
            scope,
            {
              jobId,
              contractorPartyId: cast.get(offer.who)!,
              pricePence: price,
              day,
              slot: 'am',
              extra: offer.extra,
            },
            now(),
          );
        });
      }
    },
  };
}

/**
 * Customer picks, seeded through the real code: four quote links on one cast of invented handymen
 * (Dev rated, Joel new, Nina too far to be eligible), the job's instant-price verdict, its Feed post
 * and picks' clocks. `arrive` is the handymen putting themselves forward: `makeOffer`, as the Feed's
 * offer route calls it, so the price band, the free-extras list, the held day and the standing offer
 * are the real ones. Nothing is stood in for: the customer's page reads the API's own picks route.
 *
 * `fastTrack` is the `instant` job again, sold fast-track (the founder's decision of 22 Nov 2026):
 * fast-track is turned on for its verdict and off again, so the two can be compared side by side in
 * the preview, `instant` as before and `fastTrack` with the premium.
 */
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { makeOffer, postJobToFeed, startPicksClocks, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { judgeInstantPrice, overrideInstantPrice, setQuotingSetting } from '@handy-os/quoting';
import { ukDay } from '@handy-os/scheduling';
import { seedQuoteFixture } from '@handy-os/api/testing';
import { and, eq } from 'drizzle-orm';

const BY = systemActor('e2e-picks');
const BEESTON = { latitude: 52.9254, longitude: -1.2155 };
const LONDON = { latitude: 51.5072, longitude: -0.1276 };
const SKILLS = ['plumbing', 'shelving'];

export type CustomerPicksName = 'instant' | 'fastTrack' | 'offers' | 'guide' | 'unsure';
export interface CustomerPicksFixtures {
  tokens: Record<CustomerPicksName, string>;
  /** The offers arrive on this job: Joel's and Dev's, each putting himself forward. */
  arrive: (name: CustomerPicksName) => Promise<void>;
  /** The cast's parties by first name, so the server can give one a drawn face. */
  cast: Record<string, string>;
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
    ['fastTrack', true],
    ['offers', true],
    ['guide', false],
    // The agent unsure of the scope, Ben silent: Handy AI still sold, at the top of the guide, checked first.
    ['unsure', false],
  ] as const) {
    // Nobody holds the job: the system approves Handy's price, as it does for a job sent under picks.
    const fixture = await seedQuoteFixture(db, business, {
      handyman: '',
      lead: false,
      title: `Picks ${name}`,
    });
    jobs.set(name, fixture.jobId);
    tokens[name] = fixture.token;
    await withBusiness(db, business, async (scope) => {
      // Fast-track on for this one job's verdict only: its premium is fixed on the job when it is sold.
      if (name === 'fastTrack')
        await setQuotingSetting(scope, 'quoting.fast_track', { mode: 'on', premiumBps: 1000 }, BY);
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
      if (name === 'fastTrack')
        await setQuotingSetting(scope, 'quoting.fast_track', { mode: 'off', premiumBps: 1000 }, BY);
      // Handy AI is always bookable since 22 Nov 2026 (an unsure scope is sold at once, checked first),
      // so a range-only quote is now Ben keeping the job to the guide range.
      if (name === 'guide')
        await overrideInstantPrice(scope, { jobId: fixture.jobId, instant: false, by: BY }, now());
      if ((await postJobToFeed(scope, fixture.jobId, now())) === 'posted')
        await startPicksClocks(scope, fixture.jobId, now());
    });
  }

  const offers = [
    { who: 'Joel', percent: 1.03, daysAhead: 6, extra: 'Bleed the radiators' },
    { who: 'Dev', percent: 0.95, daysAhead: 7, extra: 'Reseal round the shower tray' },
  ];
  return {
    cast: Object.fromEntries(cast),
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
          const later = { instant: 0, guide: 2, fastTrack: 4, unsure: 6, offers: 8 }[name];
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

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
 *
 * `noDays` is an instant job only Sam can do (it needs a gas fitter), and Sam keeps no working days:
 * no eligible handyman's diary can take it, so Handy's price has no day to be booked on.
 *
 * `offers` is in Beeston too, but its enquiry gave only the postcode: its property has no door or
 * town, so booking a named handyman on it asks for the full address first.
 *
 * `tiered` is drafted as the quote agent drafts it, with the date tiers from config and no nearby
 * day suggested yet, so Handy's price opens on Pick a Day's first day.
 *
 * `unsure` carries her own photos and a video (`addCustomerMedia`): the repository's free-licence
 * journey media and the drawn test-pattern video, never a customer's. The others carry none, so the
 * lobby shows both its drawn frames and her real ones.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import type { ObjectStore } from '@handy-os/money';
import { makeOffer, postJobToFeed, startPicksClocks, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { judgeInstantPrice, overrideInstantPrice, setQuotingSetting } from '@handy-os/quoting';
import { ukDay } from '@handy-os/scheduling';
import { seedQuoteFixture } from '@handy-os/api/testing';
import { and, eq } from 'drizzle-orm';

const BY = systemActor('e2e-picks');
const BEESTON = { latitude: 52.9254, longitude: -1.2155 };
const LONDON = { latitude: 51.5072, longitude: -0.1276 };
/** The trades of the quotes' lines: `tiered` adds a sticking back door, which needs door fitting. */
const SKILLS = ['plumbing', 'shelving', 'door_fitting'];
/**
 * Ben vetted the cast the week before. A draft is priced at the frozen `Date` (the fixture clock's
 * start), which `now()` has already ticked past: a handyman approved at `now()` is not yet vetted when
 * the draft lands, so nobody would cover the job and its price would wait on Ben's card.
 */
const VETTED_ON = new Date('2026-10-01T09:00:00Z');
/** The skill only Sam has: the `noDays` job needs it. */
const GAS = 'gas_fitting';

export type CustomerPicksName = 'instant' | 'fastTrack' | 'offers' | 'guide' | 'unsure' | 'noDays' | 'tiered';
export interface CustomerPicksFixtures {
  tokens: Record<CustomerPicksName, string>;
  jobs: Record<CustomerPicksName, string>;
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
      vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, VETTED_ON),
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

  // Sam is the one gas fitter, and keeps no working days: his diary has no day for anything.
  const sam = await addTestHandyman(db, business, {
    skills: [GAS],
    base: BEESTON,
    radiusMiles: 10,
    days: [],
    now: now(),
    displayName: 'Sam Okafor',
  });
  cast.set('Sam', sam);
  await withBusiness(db, business, (scope) =>
    vetHandyman(scope, { partyId: sam, approved: true, insuredUntil: '2027-11-01', by: BY }, VETTED_ON),
  );

  const jobs = new Map<CustomerPicksName, string>();
  const tokens = {} as Record<CustomerPicksName, string>;
  for (const [name, confident] of [
    ['instant', true],
    ['fastTrack', true],
    ['offers', true],
    ['guide', false],
    // The agent unsure of the scope, Ben silent: Handy's price still sold, at the top of the guide, checked first.
    ['unsure', false],
    ['noDays', true],
    ['tiered', true],
  ] as const) {
    // Nobody holds the job: the system approves Handy's price, as it does for a job sent under picks.
    const fixture = await seedQuoteFixture(db, business, {
      handyman: '',
      lead: false,
      title: `Picks ${name}`,
      ...(name === 'tiered'
        ? {
            choice: {
              explanation: 'The dripping tap, three shelves and the sticking back door.',
              now: now(),
            },
          }
        : {}),
    });
    jobs.set(name, fixture.jobId);
    tokens[name] = fixture.token;
    if (name === 'offers')
      await withBusiness(db, business, async (scope) => {
        const propertyId = randomUUID();
        await scope.tx.insert(schema.properties).values({
          id: propertyId,
          businessId: scope.businessId,
          dedupeKey: `e2e-picks:postcode-only:${fixture.jobId}`,
          ...BEESTON,
          locationSource: 'postcode',
          postcode: 'NG9 1AA',
        });
        await appendEvent(scope, {
          type: 'property.created',
          actor: BY,
          subjectId: propertyId,
          payload: {},
          idempotencyKey: `e2e-picks:property.created:${propertyId}`,
        });
        await scope.tx
          .update(schema.jobs)
          .set({ propertyId })
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, fixture.jobId)));
        await appendEvent(scope, {
          type: 'job.enquiry_projected',
          actor: BY,
          subjectId: fixture.jobId,
          payload: { scopeVersion: 1 },
          idempotencyKey: `e2e-picks:postcode-only:${fixture.jobId}`,
          jobId: fixture.jobId,
        });
      });
    // The job names its skill: only a gas fitter can do it, and the only one has no days.
    if (name === 'noDays')
      await withBusiness(db, business, async (scope) => {
        const taskId = randomUUID();
        await scope.tx.insert(schema.tasks).values({
          id: taskId,
          businessId: scope.businessId,
          jobId: fixture.jobId,
          title: 'Gas work',
          requiredSkills: [GAS],
          requiredAccreditations: [],
          capability: 'human',
          estimatedMinutes: 90,
        });
        await appendEvent(scope, {
          type: 'task.created',
          actor: BY,
          subjectId: taskId,
          payload: { jobId: fixture.jobId },
          idempotencyKey: `e2e-picks:task.created:${taskId}`,
          jobId: fixture.jobId,
        });
      });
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
      // Handy's price is always bookable since 22 Nov 2026 (an unsure scope is sold at once, checked first),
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
    jobs: Object.fromEntries(jobs) as Record<CustomerPicksName, string>,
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
          const later = { instant: 0, guide: 2, fastTrack: 4, unsure: 6, offers: 8, noDays: 10, tiered: 12 }[
            name
          ];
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

const JOURNEY_MEDIA = '../../packages/evals/journeys/media/';
/** Her photos and video of the job, in the order she sent them. */
const HER_MEDIA = [
  { file: `${JOURNEY_MEDIA}dripping-tap.jpg`, contentType: 'image/jpeg', kind: 'customer_photo' },
  { file: `${JOURNEY_MEDIA}mould-on-grout.jpg`, contentType: 'image/jpeg', kind: 'customer_photo' },
  { file: './media/synthetic-pattern.mp4', contentType: 'video/mp4', kind: 'customer_video' },
  { file: `${JOURNEY_MEDIA}hole-in-wall.png`, contentType: 'image/png', kind: 'customer_photo' },
] as const;

/**
 * Her photos and video of the job, stored and attributed to it as the customer's own, as WhatsApp
 * intake leaves them: in the object store, the document hers and the job's, `stored`.
 */
export async function addCustomerMedia(
  db: Database,
  business: SeededBusiness,
  store: Pick<ObjectStore, 'put'>,
  jobId: string,
): Promise<void> {
  await withBusiness(db, business, async (scope) => {
    const [job] = await scope.tx
      .select({ customerPartyId: schema.jobs.customerPartyId })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    for (const [index, media] of HER_MEDIA.entries()) {
      const id = randomUUID();
      const storageKey = `${scope.businessId}/customer-media/${id}`;
      await store.put(storageKey, await readFile(new URL(media.file, import.meta.url)), media.contentType);
      await scope.tx.insert(schema.documents).values({
        id,
        businessId: scope.businessId,
        jobId,
        partyId: job!.customerPartyId,
        kind: media.kind,
        storageKey,
        durability: 'stored',
        retentionClass: 'job_record',
        // A minute apart, so her order is the page's.
        createdAt: new Date(Date.UTC(2026, 9, 7, 9, index)),
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        subjectId: id,
        jobId,
        partyId: job!.customerPartyId,
        actor: BY,
        payload: { kind: media.kind },
        idempotencyKey: `e2e-picks:media:${id}`,
      });
    }
  });
}

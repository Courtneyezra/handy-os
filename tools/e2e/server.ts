/** Loopback-only synthetic API host. Never deployed or used by the production entry. */
import { seedLadderPromotion } from './ops-fixtures';
import { mock } from 'node:test';
import { seedOfferQuote, seedQuoteReviewFixtures } from './quote-review-fixtures';
import { seedScopingCase } from './scoping-fixtures';
import { seedErasableCustomer, seedWeeklyRun } from './money-fixtures';
import { seedHandymanJourney } from './handyman-journey-fixtures';
import { seedWindowJourney } from './window-journey-fixtures';
import { onboardingDoors } from './onboarding-fixtures';
import { seedFeedFixtures } from './feed-fixtures';
import { serve } from '@hono/node-server';
import { apiPort, webOrigin as origin } from './addresses';
import { createApp, PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import {
  offerFlexDays,
  seedDashboardFixtures,
  seedFixtureCustomer,
  seedFixtureHandyman,
  seedQuoteFixture,
} from '@handy-os/api/testing';
import { sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, queueSchema, schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { and, eq, inArray } from 'drizzle-orm';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import {
  completeJob as presentBalance,
  settleBalancePayment,
  createFakeDocumentStore,
  createFakePaymentProvider,
  memoryObjectStore,
  setMoneySetting,
} from '@handy-os/money';
import { refreshQuoteFlex } from '@handy-os/worker';
import {
  confirmProfilePhoto,
  confirmWorkExample,
  prepareProfilePhoto,
  prepareWorkExample,
  setBusinessReviews,
  setContractorProfile,
  setHeroImage,
} from '@handy-os/orchestration';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { syntheticPortrait, syntheticTiles } from './portrait';

// Distinct instants for diary writes, including repeated saves in one browser journey.
// Commands that read Date directly (including extra-work diary checks) share the fixture clock.
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-07T10:00:00Z') });
let clockTick = 0;
const now = () => new Date(Date.parse('2026-10-07T10:00:00Z') + clockTick++);
const secret = 'iphone_synthetic_webhook_only';
const database = await createTestDatabase();
const business = (await seedTestBusinesses(database.db)).first;
const dashboard = await seedDashboardFixtures(database.db, business, now(), (jobId) =>
  seedOfferQuote(database.db, business, jobId),
);
const handyman = await seedFixtureHandyman(database.db, business, 'Sam Sample', now());
const quote = await seedQuoteFixture(database.db, business, { handyman });
const productionHandyman = await seedFixtureHandyman(database.db, business, 'Robin Example', now());
const productionQuote = await seedQuoteFixture(database.db, business, { handyman: productionHandyman });
const availabilityHandyman = await seedFixtureHandyman(database.db, business, 'Diary Example', now());
const availabilityQuote = await seedQuoteFixture(database.db, business, { handyman: availabilityHandyman });
// WP7: a three-line quote, drafted as the quote agent drafts it with its explanation and date
// tiers, whose customer answers each line and picks a tier.
const chooser = await seedFixtureHandyman(database.db, business, 'Alex Example', now());
const choice = await seedQuoteFixture(database.db, business, {
  handyman: chooser,
  choice: {
    explanation:
      'Three small jobs in one visit: the dripping tap, three shelves and the sticking back door. Approve the ones you want done now.',
    now: now(),
    // The tap line's "What we'll do", as the quote agent drafts it. The engine-drafted quotes have none.
    steps: [
      'Protect the area: dust sheet down under the sink before any work starts',
      'Isolate water: turn off the supply at the valve under the sink',
      'Fit new cartridge: swap the worn cartridge for a new one',
      'Test and tidy: check for drips and clear away',
    ],
  },
});
await offerFlexDays(
  database.db,
  business,
  choice,
  {
    // Thursday 8 and Friday 9 October are Priority's (the next working day, within 48 hours):
    // Flex's days begin past them.
    flex: [
      { date: '2026-10-13', routeReason: 'Already nearby that morning' },
      { date: '2026-10-12', routeReason: 'On his way back from a job' },
      { date: '2026-10-14', routeReason: 'First job of his day' },
    ],
  },
  now(),
);
// The old app's first impression: a customer the business has had nothing from, so the loading
// stage lands on the handyman and the welcome offer follows before the quote.
const welcomer = await seedFixtureHandyman(database.db, business, 'Jo Example', now());
const newcomer = await seedFixtureCustomer(database.db, business, 'Nia Newcomer');
const welcome = await seedQuoteFixture(database.db, business, {
  handyman: welcomer,
  customer: newcomer,
  title: 'Fix the tap and put up shelves',
});
// Customer picks. Two quotes: one Handy can price at once, one it cannot. The picks routes are the
// fixture's own until `picks-claims`' contract lands, and `/__e2e/picks/<name>/arrive` is the
// handymen's offers arriving; booking a pick goes through the real checkout on the quote's own day.
const picksInstantHandyman = await seedFixtureHandyman(database.db, business, 'Pick Example', now());
const picksInstant = await seedQuoteFixture(database.db, business, {
  handyman: picksInstantHandyman,
  title: 'Fix the tap and put up shelves',
});
const picksOffersHandyman = await seedFixtureHandyman(database.db, business, 'Offers Example', now());
const picksOffersQuote = await seedQuoteFixture(database.db, business, {
  handyman: picksOffersHandyman,
  title: 'Fit the bathroom shelf',
});
const picksGuideHandyman = await seedFixtureHandyman(database.db, business, 'Guide Example', now());
const picksGuide = await seedQuoteFixture(database.db, business, {
  handyman: picksGuideHandyman,
  title: 'Sort the noisy extractor fan',
});
const pickOffers = [
  {
    offerId: 'offer-joel',
    handyman: {
      firstName: 'Joel',
      photoUrl: null,
      rating: null,
      newToHandy: true,
      jobsDone: 0,
      distanceMiles: 4.4,
    },
    totalPence: 21_000,
    depositPence: 6_300,
    day: '2026-10-13',
    slot: 'am',
    freeExtra: 'Bleed the radiators',
    expiresAt: '2099-01-01T00:00:00.000Z',
  },
  {
    offerId: 'offer-dev',
    handyman: {
      firstName: 'Dev',
      photoUrl: null,
      rating: 4.9,
      newToHandy: false,
      jobsDone: 212,
      distanceMiles: 1.8,
    },
    totalPence: 18_900,
    depositPence: 5_700,
    day: '2026-10-14',
    slot: 'am',
    freeExtra: 'Reseal round the shower tray',
    expiresAt: '2099-01-01T00:00:00.000Z',
  },
];
const picksState = new Map<string, { token: string; instant: boolean; arrived: boolean }>([
  ['instant', { token: picksInstant.token, instant: true, arrived: false }],
  ['offers', { token: picksOffersQuote.token, instant: true, arrived: false }],
  ['guide', { token: picksGuide.token, instant: false, arrived: false }],
]);
const picksViewFor = (entry: { instant: boolean; arrived: boolean }) => ({
  mode: entry.instant ? 'instant' : 'guide',
  instant: entry.instant ? { totalPence: 20_400, depositPence: 6_900, days: [] } : null,
  guide: entry.instant ? null : { lowPence: 18_500, highPence: 22_500 },
  offers: entry.arrived ? pickOffers : [],
  // The browser keeps real time, not the fixture clock: the window is open for the whole run.
  offersCloseAt: '2099-01-01T00:00:00.000Z',
  pricesComing: false,
  booked: null,
  jobs: ['Fix the dripping kitchen tap', 'Put up three shelves'],
});
const draft = await seedQuoteFixture(database.db, business, {
  handyman: business.parties.contractor,
  approve: false,
  assumptions: ['The isolation valve works.', 'The tap takes a standard ceramic cartridge.'],
  notIncluded: ['Making good the tiles.'],
});
// PRD 11 and 12: enquiries held at the scoping gate, for Ben to take over and to mark scoped.
const scoping = {
  takeover: await seedScopingCase(database.db, business, {
    name: 'Sam Example',
    now: now(),
  }),
  marked: await seedScopingCase(database.db, business, {
    name: 'Robin Example',
    now: now(),
  }),
};
// The desk's money and compliance screens: a customer free to erase, and a weekly run that paid
// the seeded handyman's approved payout.
const erasable = await seedErasableCustomer(database.db, business);
await seedWeeklyRun(database.db, business);
const refundHandyman = await seedFixtureHandyman(database.db, business, 'Refund Example', now());
const refundQuote = await seedQuoteFixture(database.db, business, {
  handyman: refundHandyman,
  title: 'Repair the synthetic cupboard',
});
// A quote whose job holds only its postcode, as an enquiry that never gave the door leaves it:
// the customer gives the full address on the page before paying.
const addressHandyman = await seedFixtureHandyman(database.db, business, 'Door Example', now());
const addressQuote = await seedQuoteFixture(database.db, business, {
  handyman: addressHandyman,
  title: 'Hang the synthetic mirror',
});
await withBusiness(database.db, business, async (scope) => {
  const by = systemActor('e2e-fixtures');
  const propertyId = randomUUID();
  await scope.tx.insert(schema.properties).values({
    id: propertyId,
    businessId: scope.businessId,
    dedupeKey: `enquiry:${addressQuote.jobId}:e2e`,
    postcode: 'NG1 1AA',
  });
  await appendEvent(scope, {
    type: 'property.created',
    actor: by,
    subjectId: propertyId,
    payload: {},
    idempotencyKey: `e2e:property:${propertyId}`,
  });
  await scope.tx
    .update(schema.jobs)
    .set({ propertyId })
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, addressQuote.jobId)));
  await appendEvent(scope, {
    type: 'job.enquiry_projected',
    actor: by,
    subjectId: addressQuote.jobId,
    payload: { scopeVersion: 1 },
    idempotencyKey: `e2e:postcode-only:${addressQuote.jobId}`,
    jobId: addressQuote.jobId,
  });
});
await seedLadderPromotion(database.db, business);
// One handyman's job from the offer to the paid balance, on a job the real matcher offers him.
const journey = await seedHandymanJourney(database.db, business, now());
// An urgent job matched inside its window: offered to the handyman with no days, never to the later one.
const windowJourney = await seedWindowJourney(database.db, business, now());
const people = {
  journey: journey.partyId,
  window: windowJourney.partyId,
  windowLater: windowJourney.laterPartyId,
  handyman: business.parties.contractor,
  operator: business.parties.operator,
  owner: business.parties.owner,
  visit: handyman,
};
await withBusiness(database.db, business, async (scope) => {
  for (const [person, partyId] of Object.entries(people))
    await linkLogin(scope, {
      partyId,
      provider: 'clerk',
      subject: `iphone_${person}`,
      by: systemActor('iphone-fixture'),
    });
});
// `newcomer` is a login nobody has linked: the handyman Ben adds signs in with it from his invitation.
const provider = createStubAuthProvider(
  Object.fromEntries(
    [...Object.keys(people), 'newcomer'].map((person) => [
      person,
      { provider: 'clerk', subject: `iphone_${person}`, expiresAt: new Date('2026-10-08T10:00:00Z') },
    ]),
  ),
);
const fake = createFakePaymentProvider({ now });
/** Where each payment returns to: the quote page that started it. */
const returns = new Map<string, string>();
const payments = {
  ...fake,
  async requestPayment(request: Parameters<typeof fake.requestPayment>[0]) {
    const payment = await fake.requestPayment(request);
    if (request.returnUrl) {
      // The whole return address, as a real provider sends the customer back to it: the quote page
      // reads `?paid=1` to know they have just paid.
      const to = new URL(request.returnUrl);
      returns.set(payment.reference, `${to.pathname}${to.search}`);
    }
    return { ...payment, payUrl: `${origin}/__e2e/pay/${payment.reference}` };
  },
};
const providers = createFakeProviders();
const photos = memoryObjectStore();
// Two handymen wear a full quote-page skin, so the customer's page shows a face and an introduction.
// The faces are drawn (portrait.ts), never a photograph of anyone.
for (const [partyId, intro, ground, figure] of [
  [
    availabilityHandyman,
    'I have fixed taps, shelves and sticking doors round Nottingham for twelve years. Tidy, on time, and I leave it as I found it.',
    [217, 231, 245],
    [51, 65, 85],
  ],
  [
    chooser,
    'Carpentry and general repairs. I will tell you straight what a job needs, and nothing it does not.',
    [254, 243, 199],
    [120, 53, 15],
  ],
] as const) {
  const png = syntheticPortrait(ground, figure);
  await withBusiness(database.db, business, async (scope) => {
    const by = systemActor('e2e-fixtures');
    await setContractorProfile(
      scope,
      { partyId, skills: ['plumbing_minor', 'silicone_sealant'], radiusMiles: 10, intro, by },
      now(),
    );
    const asked = await prepareProfilePhoto(
      scope,
      {
        partyId,
        contentType: 'image/png',
        byteLength: png.byteLength,
        sha256: createHash('sha256').update(png).digest('hex'),
        by,
      },
      photos,
    );
    await photos.receive(asked.url.split('/').at(-1)!, png, 'image/png');
    await confirmProfilePhoto(scope, { partyId, documentId: asked.documentId, by }, photos, now());
  });
}
// What the quote page shows of the business: its cover, a fixture Google review, and two drawn
// gallery examples. All of it is fixture data for the preview, never a real review or photo.
await withBusiness(database.db, business, async (scope) => {
  const by = systemActor('e2e-fixtures');
  await setMoneySetting(scope, 'invoice.insured', '£2M public liability', by);
  await setMoneySetting(
    scope,
    'insurance.policy',
    {
      insurer: 'AXA',
      validFrom: '2026-01-01',
      validUntil: '2027-12-31',
      limits: ['Public liability: £2,000,000'],
    },
    by,
  );
  await setBusinessReviews(
    scope,
    {
      source: 'google',
      rating: 4.9,
      count: 12,
      url: 'https://maps.example.invalid/handy-fixture',
      checkedOn: '2026-11-01',
      reviews: [
        {
          author: 'Fixture Reviewer',
          stars: 5,
          text: 'A fixture review for the preview. Real reviews are copied from Google by the business.',
          on: '2026-10-20',
        },
      ],
    },
    by,
  );
  for (const [caption, grout, tile] of [
    ['A retiled splashback', [226, 232, 240], [14, 116, 144]],
    ['A refitted bathroom floor', [71, 85, 105], [203, 213, 225]],
  ] as const) {
    const png = syntheticTiles(grout, tile);
    const asked = await prepareWorkExample(
      scope,
      {
        contentType: 'image/png',
        byteLength: png.byteLength,
        sha256: createHash('sha256').update(png).digest('hex'),
        by,
      },
      photos,
    );
    await photos.receive(asked.url.split('/').at(-1)!, png, 'image/png');
    await confirmWorkExample(scope, { documentId: asked.documentId, caption, by }, photos);
  }
  // A drawn hero pattern behind the greeting: decoration, never a photograph.
  const hero = syntheticTiles([30, 41, 59], [100, 116, 139], 20);
  const askedHero = await prepareWorkExample(
    scope,
    {
      contentType: 'image/png',
      byteLength: hero.byteLength,
      sha256: createHash('sha256').update(hero).digest('hex'),
      by,
    },
    photos,
  );
  await photos.receive(askedHero.url.split('/').at(-1)!, hero, 'image/png');
  await setHeroImage(scope, { documentId: askedHero.documentId, by }, photos);
});
await seedQuoteReviewFixtures(database.db, business, {
  draftJobId: draft.jobId,
  photos,
});
// The handyman journey's job has a customer video: a drawn test pattern with a tone, never a person.
await withBusiness(database.db, business, async (scope) => {
  const id = randomUUID();
  const storageKey = `synthetic-journey/${journey.jobId}/synthetic-pattern.mp4`;
  await photos.put(
    storageKey,
    await readFile(new URL('./media/synthetic-pattern.mp4', import.meta.url)),
    'video/mp4',
  );
  await scope.tx.insert(schema.documents).values({
    id,
    businessId: scope.businessId,
    jobId: journey.jobId,
    kind: 'customer_video',
    storageKey,
    durability: 'local_only',
    retentionClass: 'job_record',
  });
  await appendEvent(scope, {
    type: 'document.recorded',
    subjectId: id,
    jobId: journey.jobId,
    actor: systemActor('iphone-handyman-journey'),
    payload: { kind: 'customer_video' },
    idempotencyKey: `synthetic-video:${id}`,
  });
});
// The handymen's Feed: invented posts with times, reactions and comments on them.
const feed = await seedFeedFixtures(database.db, business, {
  photos,
  now: now(),
  self: business.parties.contractor,
  withPhoto: chooser,
});
const documents = createFakeDocumentStore();
let balance: { invoiceId: string; providerReference: string | null } | null = null;
// Optional visual-proof fixture. No customer assets and no network/model calls.
if (process.env.HANDY_E2E_OFFER_PARITY === '1') {
  await withBusiness(database.db, business, async (scope) => {
    const pictures = await scope.tx
      .select()
      .from(schema.documents)
      .where(
        and(
          eq(schema.documents.businessId, scope.businessId),
          eq(schema.documents.jobId, dashboard.jobs.doors),
        ),
      );
    for (const [index, picture] of pictures.entries()) {
      const width = index === 0 ? 470 : 790;
      const height = index === 0 ? 867 : 330;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 470 867"><rect width="470" height="867" fill="#cbd5e1"/><path fill="#e2e8f0" stroke="#475569" stroke-width="12" d="M90 90h290v700H90z"/><path fill="none" stroke="#94a3b8" stroke-width="8" d="M125 130h220v250H125zM125 425h220v320H125z"/><circle cx="330" cy="405" r="12" fill="#b45309"/><text x="235" y="825" text-anchor="middle" font-size="23" fill="#0f172a">Synthetic fixture · doors</text></svg>`;
      await photos.put(picture.storageKey, new TextEncoder().encode(svg), 'image/svg+xml');
    }
  });
}
const app = createApp({
  auth: { db: database.db, provider, clerkWebhookSigningSecret: null, now },
  providers,
  notices: { providers, now },
  delivery: { providers, now, publicSiteOrigin: origin },
  payments,
  channels: {
    publicBaseUrl: origin,
    webBaseUrl: origin,
    secretsFor: () => null,
    providersFor: () => providers,
    now,
  },
  photos,
  privacyNotice: { businessId: business.businessId },
  quotePage: {
    payments,
    documents,
    notices: { providers, now },
    paymentWebhookSecretFor: () => secret,
    publicBaseUrl: origin,
    webBaseUrl: origin,
  },
});
const onboarding = onboardingDoors({ db: database.db, business, providers, now });
const server = serve({
  hostname: '127.0.0.1',
  port: apiPort,
  fetch: async (request) => {
    const url = new URL(request.url);
    const door = await onboarding(request, url);
    if (door) return door;
    if (url.pathname === '/__e2e/fixture')
      return Response.json({
        businessId: business.businessId,
        refundQuote,
        addressQuote,
        inboxJobId: business.jobId,
        availabilityQuote,
        quote,
        productionQuote,
        draft,
        dashboard,
        choice,
        scoping,
        erasable,
        welcome,
        journey,
        windowJourney,
        feed,
        picks: {
          instant: { token: picksInstant.token },
          offers: { token: picksOffersQuote.token },
          guide: { token: picksGuide.token },
        },
      });
    const arrive = /^\/__e2e\/picks\/(instant|offers|guide)\/arrive$/.exec(url.pathname);
    if (arrive && request.method === 'POST') {
      picksState.get(arrive[1]!)!.arrived = true;
      return Response.json({ ok: true });
    }
    const picksRoute = /^\/public\/v1\/quotes\/([^/]+)\/picks(\/offers\/([^/]+)\/book)?$/.exec(url.pathname);
    const picksEntry = picksRoute
      ? [...picksState.values()].find((entry) => entry.token === decodeURIComponent(picksRoute[1]!))
      : undefined;
    if (picksRoute && picksEntry) {
      if (!picksRoute[2]) return Response.json(picksViewFor(picksEntry));
      const chosen = (await request.json()) as { paymentOption: string };
      if (!pickOffers.some((offer) => offer.offerId === picksRoute[3]))
        return Response.json({ error: 'offer_unavailable' }, { status: 409 });
      // The picked handyman's booking is the real checkout, on the first day the quote's diary has.
      const quoteUrl = `${origin}/public/v1/quotes/${picksEntry.token}`;
      const read = (await app.fetch(new Request(quoteUrl)).then((r) => r.json())) as {
        dates: { day: string; slots: string[] }[];
      };
      const first = read.dates[0]!;
      return app.fetch(
        new Request(`${quoteUrl}/checkout`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ day: first.day, slot: first.slots[0], paymentOption: chosen.paymentOption }),
        }),
      );
    }
    // The window journey's quote link as the customer was sent it.
    if (url.pathname === '/__e2e/window-journey') {
      const token = await withBusiness(database.db, business, async (scope) => {
        const [link] = await scope.tx
          .select({ token: schema.quoteLinks.token })
          .from(schema.quoteLinks)
          .innerJoin(
            schema.quotes,
            and(
              eq(schema.quotes.businessId, schema.quoteLinks.businessId),
              eq(schema.quotes.id, schema.quoteLinks.quoteId),
            ),
          )
          .where(
            and(
              eq(schema.quoteLinks.businessId, scope.businessId),
              eq(schema.quotes.jobId, windowJourney.jobId),
            ),
          );
        return link?.token ?? null;
      });
      return Response.json({
        token,
        linkSent: !!token && providers.messaging.sent.some((message) => message.body.includes(token)),
      });
    }
    // The journey's quote link as the customer was sent it, and what is queued for his job.
    if (url.pathname === '/__e2e/journey') {
      const state = await withBusiness(database.db, business, async (scope) => {
        const [link] = await scope.tx
          .select({ token: schema.quoteLinks.token })
          .from(schema.quoteLinks)
          .innerJoin(
            schema.quotes,
            and(
              eq(schema.quotes.businessId, schema.quoteLinks.businessId),
              eq(schema.quotes.id, schema.quoteLinks.quoteId),
            ),
          )
          .where(
            and(eq(schema.quoteLinks.businessId, scope.businessId), eq(schema.quotes.jobId, journey.jobId)),
          );
        const queued = await scope.tx
          .select({ type: queueSchema.queueJobs.type, payload: queueSchema.queueJobs.payload })
          .from(queueSchema.queueJobs)
          .where(eq(queueSchema.queueJobs.businessId, scope.businessId));
        return { token: link?.token ?? null, queued };
      });
      const versions = new Set(
        (
          await withBusiness(database.db, business, (scope) =>
            scope.tx
              .select({ id: schema.quoteVersions.id })
              .from(schema.quoteVersions)
              .innerJoin(
                schema.quotes,
                and(
                  eq(schema.quotes.businessId, schema.quoteVersions.businessId),
                  eq(schema.quotes.id, schema.quoteVersions.quoteId),
                ),
              )
              .where(
                and(eq(schema.quotes.businessId, scope.businessId), eq(schema.quotes.jobId, journey.jobId)),
              ),
          )
        ).map((row) => row.id),
      );
      const mine = state.queued.filter((row) => {
        const payload = row.payload as { jobId?: string; versionId?: string };
        return payload.jobId === journey.jobId || (payload.versionId && versions.has(payload.versionId));
      });
      return Response.json({
        token: state.token,
        // Sent through the fake channel, by the real delivery: the customer has the link.
        linkSent:
          !!state.token && providers.messaging.sent.some((message) => message.body.includes(state.token!)),
        queued: mine,
      });
    }
    // Test-only door for the unhosted worker: the Flex refreshes queued for the journey's quote, run as the
    // worker runs them. The rows stay pending: nothing else consumes this queue.
    if (url.pathname === '/__e2e/journey/refresh-flex' && request.method === 'POST') {
      const runs = await withBusiness(database.db, business, (scope) =>
        scope.tx
          .select({ type: queueSchema.queueJobs.type, payload: queueSchema.queueJobs.payload })
          .from(queueSchema.queueJobs)
          .where(
            and(
              eq(queueSchema.queueJobs.businessId, scope.businessId),
              eq(queueSchema.queueJobs.status, 'pending'),
              inArray(queueSchema.queueJobs.type, [
                'quote.refresh_flex',
                'quote.flex_refresh',
                'quote.flex_renew',
              ]),
            ),
          ),
      );
      let refreshed = 0;
      const tried: Array<{ type: string; versionId: string; refreshed: boolean }> = [];
      for (const run of runs) {
        const { versionId } = run.payload as { versionId: string };
        const version = await withBusiness(database.db, business, (scope) =>
          scope.tx
            .select({ jobId: schema.quotes.jobId })
            .from(schema.quoteVersions)
            .innerJoin(
              schema.quotes,
              and(
                eq(schema.quotes.businessId, schema.quoteVersions.businessId),
                eq(schema.quotes.id, schema.quoteVersions.quoteId),
              ),
            )
            .where(
              and(
                eq(schema.quoteVersions.businessId, scope.businessId),
                eq(schema.quoteVersions.id, versionId),
              ),
            ),
        );
        if (version[0]?.jobId !== journey.jobId) continue;
        const done = await refreshQuoteFlex(
          database.db,
          business,
          versionId,
          {},
          now(),
          // As the worker's handlers run each kind.
          run.type === 'quote.flex_refresh' ? 'retain' : run.type === 'quote.flex_renew' ? 'renew' : 'set',
        );
        tried.push({ type: run.type, versionId, refreshed: done });
        if (done) refreshed++;
      }
      return Response.json({ refreshed, tried });
    }
    // Test-only door for the currently unhosted balance worker. Calls the real money service.
    if (url.pathname === '/__e2e/present-balance' && request.method === 'POST') {
      balance = await presentBalance(
        database.db,
        business,
        { jobId: quote.jobId, by: systemActor('iphone-worker') },
        {
          provider: payments,
          pdf: { documents, publicBaseUrl: origin },
          at: now(),
          deliver: async (notices) => {
            for (const notice of notices)
              await sendMessage(
                database.db,
                business,
                { ...notice, approver: systemActor('iphone-worker') },
                { providers, now },
              );
          },
        },
      );
      return Response.json(balance);
    }
    const match = /^\/__e2e\/pay\/(fake_pay_\d+)$/.exec(url.pathname);
    if (match) {
      const reference = match[1]!;
      if (request.method === 'GET')
        // Without a viewport, iPhone WebKit lays the page out at desktop width and a tap misses the button.
        return new Response(
          '<meta name="viewport" content="width=device-width, initial-scale=1"><form method="post"><button>Pay with fake provider</button></form>',
          { headers: { 'content-type': 'text/html' } },
        );
      fake.settlePayment(reference, now());
      if (balance?.providerReference === reference) {
        const payment = await payments.getPayment(reference);
        await withBusiness(database.db, business, (scope) =>
          settleBalancePayment(scope, {
            invoiceId: balance!.invoiceId,
            by: systemActor('iphone-payment'),
            provider: payments.name,
            payment,
          }),
        );
        return Response.redirect(`${origin}/quote/${quote.token}`, 303);
      }
      const webhook = fake.webhookFor(reference, secret, now());
      const response = await app.fetch(
        new Request(`${origin}/webhooks/payments/${business.businessId}`, {
          method: 'POST',
          headers: { [PAYMENT_SIGNATURE_HEADER]: webhook.signature },
          body: webhook.rawBody,
        }),
      );
      if (!response.ok) return response;
      return Response.redirect(`${origin}${returns.get(reference) ?? `/quote/${quote.token}`}`, 303);
    }
    return app.fetch(request);
  },
});
const close = () => {
  server.close();
  void database.close();
};
process.on('SIGTERM', close);
process.on('SIGINT', close);

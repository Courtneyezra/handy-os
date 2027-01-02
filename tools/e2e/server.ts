/** Loopback-only synthetic API host. Never deployed or used by the production entry. */
import { seedLadderPromotion } from './ops-fixtures';
import { seedOfferDraft } from './growth-fixtures';
import { deskQuoteModel, seedDeskQuoteJob } from './desk-quote-fixtures';
import { mock } from 'node:test';
import { seedOfferQuote } from './quote-review-fixtures';
import { seedScopingCase } from './scoping-fixtures';
import { seedErasableCustomer, seedWeeklyRun } from './money-fixtures';
import { seedHandymanJourney } from './handyman-journey-fixtures';
import { onboardingDoors } from './onboarding-fixtures';
import { landlordJoinDoors } from './landlord-join-doors';
import { seedFeedFixtures } from './feed-fixtures';
import { PICKS_LOGINS, seedPicksHandymen, seedPicksJobs } from './picks-fixtures';
import { seedLandlordFixtures } from './landlord-fixtures';
import { seedLandlordApprovalFixtures } from './landlord-approval-fixtures';
import { addCustomerMedia, seedCustomerPicksFixtures } from './customer-picks-fixtures';
import { cancelDoors, refundsThrough, seedCancelFixtures } from './cancel-fixtures';
import { leftJobDoors, seedLeftJobFixtures } from './left-job-fixtures';
import { seedTeamFixtures } from './team-fixtures';
import { serve } from '@hono/node-server';
import { apiPort, webOrigin as origin } from './addresses';
import { raiseComplaint } from '@handy-os/desk';
import { createApp, createNoticeHub, PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import {
  offerFlexDays,
  seedDashboardFixtures,
  seedFixtureCustomer,
  seedFixtureHandyman,
  seedQuoteFixture,
} from '@handy-os/api/testing';
import { sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { LANDLORD_AGREEMENT, systemActor } from '@handy-os/contracts';
import { appendEvent, EVENT_CHANNEL, parseNotice, queueSchema, schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, listenOn, seedTestBusinesses } from '@handy-os/db/testing';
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
import { appendBookingEvent } from '@handy-os/scheduling';
import { refreshQuoteFlex } from '@handy-os/worker';
import {
  confirmProfilePhoto,
  confirmWorkExample,
  prepareProfilePhoto,
  prepareWorkExample,
  prepareTeamPhoto,
  recordEarlyStartRequest,
  recordFoundPrice,
  confirmTeamMember,
  setQuoteVideos,
  setBusinessReviews,
  setContractorProfile,
  setHandycamEnabled,
  setHeroImage,
  syncCommitments,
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
// Staging has HandyCam's button on, so the journeys see the bar as the captain will try it.
await withBusiness(database.db, business, (scope) =>
  setHandycamEnabled(scope, true, systemActor('iphone-fixture')),
);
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
const seedChoiceQuote = async (handyman: typeof chooser) => {
  const choice = await seedQuoteFixture(database.db, business, {
    handyman,
    choice: {
      // As long as the quote agent may write one (600 characters), so the hero has to cut it short.
      explanation:
        'Three small jobs in one visit: the dripping tap, three shelves and the sticking back door. Approve the ones you want done now.\n\nFor the tap we turn the water off under the sink, change the worn cartridge and check for drips. The shelves go up level, fixed with plugs that suit your wall, once we have checked for pipes and cables.\n\nThe back door is eased where it catches, then opened and closed until it shuts cleanly. We lay a dust sheet where we work and clear away afterwards. If we find anything else, we tell you first, and nothing extra starts without your yes.',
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
  return choice;
};
const choice = await seedChoiceQuote(chooser);
// The price card's ways to book on a tiered quote, which books nothing: the Flex journey books `choice`.
const waysChoice = await seedChoiceQuote(
  await seedFixtureHandyman(database.db, business, 'Wren Example', now()),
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
// The customer's price page under customer picks, seeded through the real code
// (customer-picks-fixtures.ts). The Feed's picks fixtures are picks-fixtures.ts.
const customerPage = await seedCustomerPicksFixtures(database.db, business, now);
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
await seedDeskQuoteJob(database.db, business, now());
const erasable = await seedErasableCustomer(database.db, business);
await seedWeeklyRun(database.db, business);
const refundHandyman = await seedFixtureHandyman(database.db, business, 'Refund Example', now());
const refundQuote = await seedQuoteFixture(database.db, business, {
  handyman: refundHandyman,
  title: 'Repair the synthetic cupboard',
});
// A quote whose job holds only its postcode, as an enquiry that never gave the door leaves it:
// the customer pays, then gives the full address on the booked page.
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
await seedOfferDraft(database.db, business, now());
// One handyman's job, from the Feed to the paid balance (the journey is being ported to customer picks).
const journey = await seedHandymanJourney(database.db, business, now());
// Customer picks on the Feed: an invented handyman, eligible for the picks jobs seeded after the app.
const picksHandymen = await seedPicksHandymen(database.db, business, now());
const landlord = await seedLandlordFixtures(database.db, business, now());
const people = {
  landlord: landlord.partyId,
  [PICKS_LOGINS.me]: picksHandymen.me,
  [PICKS_LOGINS.rival]: picksHandymen.rival,
  journey: journey.partyId,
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
// `planLandlord` is linked below, once the landlord with a plan and priced repairs is seeded.
const provider = createStubAuthProvider(
  Object.fromEntries(
    [...Object.keys(people), 'newcomer', 'planLandlord'].map((person) => [
      person,
      { provider: 'clerk', subject: `iphone_${person}`, expiresAt: new Date('2026-10-08T10:00:00Z') },
    ]),
  ),
);
const fake = createFakePaymentProvider({ now });
/** Every refund the API asks of the provider, recorded for the cancel spec, which may refuse a job's. */
const refunds = refundsThrough(fake);
// A landlord's two tenants' repairs and a job of their own, priced and sent: the landlord's price-link journey.
const landlordApproval = await seedLandlordApprovalFixtures(database.db, business, now, fake);
await withBusiness(database.db, business, (scope) =>
  linkLogin(scope, {
    partyId: landlordApproval.partyId,
    provider: 'clerk',
    subject: 'iphone_planLandlord',
    by: systemActor('iphone-fixture'),
  }),
);
/** Where each payment returns to once paid, and where its back link goes: the quote page that started it. */
const returns = new Map<string, string>();
const cancels = new Map<string, string>();
const payments = {
  ...fake,
  async requestPayment(request: Parameters<typeof fake.requestPayment>[0]) {
    const payment = await fake.requestPayment(request);
    // The whole address, as a real provider sends the customer back to it: the quote page reads
    // `?paid=1` to know they have just paid, and `?paid=0` that they left without paying.
    const path = (url: string) => `${new URL(url).pathname}${new URL(url).search}`;
    if (request.returnUrl) returns.set(payment.reference, path(request.returnUrl));
    if (request.cancelUrl) cancels.set(payment.reference, path(request.cancelUrl));
    return { ...payment, payUrl: `${origin}/__e2e/pay/${payment.reference}` };
  },
  refundPayment: refunds.refundPayment,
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
      count: 134,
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
  // One clip marked as the business's own work, so the page has a reel: the drawn test pattern.
  const clip = await readFile(new URL('./media/synthetic-pattern.mp4', import.meta.url));
  const reel = await prepareWorkExample(
    scope,
    {
      contentType: 'video/mp4',
      byteLength: clip.byteLength,
      sha256: createHash('sha256').update(clip).digest('hex'),
      by,
    },
    photos,
  );
  await photos.receive(reel.url.split('/').at(-1)!, clip, 'video/mp4');
  await confirmWorkExample(
    scope,
    { documentId: reel.documentId, caption: 'A fixture clip of work', real: true, by },
    photos,
  );
  // The business's own photos, only when a local run names them: HANDY_E2E_HERO_IMAGE and
  // HANDY_E2E_TEAM_IMAGE are JPEG paths outside the repository, read into this in-memory database
  // for a founder's look at the page and gone when the server stops. Nothing of them is committed,
  // and CI never names them, so the journeys run on drawn pictures only.
  const ownPhoto = async (path: string | undefined) => (path ? new Uint8Array(await readFile(path)) : null);
  const uploadExample = async (bytes: Uint8Array, contentType: string) => {
    const asked = await prepareWorkExample(
      scope,
      {
        contentType,
        byteLength: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        by,
      },
      photos,
    );
    await photos.receive(asked.url.split('/').at(-1)!, bytes, contentType);
    return asked.documentId;
  };
  const team = await ownPhoto(process.env.HANDY_E2E_TEAM_IMAGE);
  if (team) {
    const documentId = await uploadExample(team, 'image/jpeg');
    await confirmWorkExample(scope, { documentId, caption: 'The Handy Services team', by }, photos);
  }
  // A drawn hero pattern behind the greeting: decoration, never a photograph, unless a local run
  // names the business's own hero photo.
  const ownHero = await ownPhoto(process.env.HANDY_E2E_HERO_IMAGE);
  const heroId = ownHero
    ? await uploadExample(ownHero, 'image/jpeg')
    : await uploadExample(syntheticTiles([30, 41, 59], [100, 116, 139], 20), 'image/png');
  await setHeroImage(scope, { documentId: heroId, by }, photos);
  // An invented team of three on the price card, their faces drawn (portrait.ts), never a photograph.
  for (const [firstName, role, ground, figure] of [
    ['Ada', 'Carpentry', [220, 252, 231], [22, 101, 52]],
    ['Bo', 'Plastering', [224, 231, 255], [55, 48, 163]],
    ['Cy', 'Runs the desk', [255, 237, 213], [154, 52, 18]],
  ] as const) {
    const png = syntheticPortrait(ground, figure);
    const asked = await prepareTeamPhoto(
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
    await confirmTeamMember(scope, { documentId: asked.documentId, firstName, role, by }, photos);
  }
  // Two fixture videos with invented Wistia ids, shown click to play. Their posters are Wistia's
  // swatch addresses, which name no real media, so the frames show empty until a tap; no journey taps.
  await setQuoteVideos(
    scope,
    [
      {
        wistiaId: 'fixture0v1',
        aspect: 4 / 3,
        caption: 'A fixture testimonial video',
        // No real Wistia file: a journey that watches it move answers this address itself.
        previewUrl: 'https://embed-ssl.wistia.com/deliveries/fixture-preview.mp4',
      },
      { wistiaId: 'fixture0v2', aspect: 1, caption: 'A fixture floor restoration video' },
    ],
    by,
  );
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
// Her own photos and video on one customer-picks job, shown on its quote page.
await addCustomerMedia(database.db, business, photos, customerPage.jobs.unsure);
// The handymen's Feed: invented posts, as the desk lists them.
// HANDY_E2E_JOBS_ONLY=1 leaves them out, for looking at the job cards alone in a preview; no journey sets it.
const feed =
  process.env.HANDY_E2E_JOBS_ONLY === '1'
    ? null
    : await seedFeedFixtures(database.db, business, {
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
// The desk's live stream, fed as production feeds it: from the database's own notices.
const liveHub = createNoticeHub();
let liveDown = false;
// What the worker's sweep does on its clock: the desk's cards become the commitments Oversee reads. The
// fixture's cards are from October, before the record's own start, so the sweep is told to take them all.
await withBusiness(database.db, business, async (scope) => {
  // The complaint Ben takes on Operate (operate.spec.ts): the one card of a kind only a person settles.
  await raiseComplaint(scope, {
    jobId: dashboard.jobs.doors,
    subjectId: 'e2e:doors-complaint',
    by: systemActor('e2e-fixtures'),
    at: now(),
  });
  await syncCommitments(scope, now(), { activeFrom: new Date(0) });
});
await listenOn(database, EVENT_CHANNEL, (payload) => {
  const notice = parseNotice(payload);
  if (notice) liveHub.publish(notice);
});
const app = createApp({
  live: liveHub,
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
  quoteAgent: { client: deskQuoteModel(), vroom: null },
  privacyNotice: { businessId: business.businessId },
  // The shipped agreement can wait for the captain to approve its words, which shuts joining; the
  // landlord journey takes the plan as it opens once they do.
  landlordAgreement: { version: LANDLORD_AGREEMENT.version, approvedOn: '2026-10-01' },
  businessId: business.businessId,
  quotePage: {
    payments,
    documents,
    notices: { providers, now },
    paymentWebhookSecretFor: () => secret,
    publicBaseUrl: origin,
    webBaseUrl: origin,
    // Stands in for Google: two invented addresses for anything typed, and the first one's parts.
    addressLookup: {
      suggest: async () => [
        { id: 'e2e-fiction-row-7', main: '7 Fiction Row', secondary: 'Nottingham' },
        { id: 'e2e-fiction-row-9', main: '9 Fiction Row', secondary: 'Nottingham' },
      ],
      address: async () => ({ line1: '7 Fiction Row', line2: '', town: 'Nottingham', postcode: 'NG1 1AA' }),
    },
  },
});
// Jobs nobody holds, posted to the Feed as the worker does, and the customer's
// payments made through the real routes and webhook.
const picksContext = {
  db: database.db,
  business,
  app,
  origin,
  now,
  rival: picksHandymen.rival,
  photos,
  payments: fake,
  paymentSecret: secret,
};
const picks = await seedPicksJobs(picksContext);
const onboarding = onboardingDoors({ db: database.db, business, providers, now });
const landlordJoin = landlordJoinDoors({ db: database.db, business, providers, now });
const cancelFixtures = await seedCancelFixtures(database, business, now);
const cancelling = cancelDoors({
  database,
  business,
  fixtures: cancelFixtures,
  refunds,
  providers,
  now,
});
const leftJobs = await seedLeftJobFixtures(database, business, now);
const leftJobState = leftJobDoors({ database, business });
// The team skill's kept record of every fixture handyman, for Oversee's Team record.
await seedTeamFixtures(
  database.db,
  business,
  { sam: handyman, robin: productionHandyman, diary: availabilityHandyman },
  now(),
);
const server = serve({
  hostname: '127.0.0.1',
  port: apiPort,
  fetch: async (request) => {
    const url = new URL(request.url);
    const door =
      (await onboarding(request, url)) ??
      (await landlordJoin(request, url)) ??
      (await cancelling(request, url)) ??
      (await leftJobState(request, url));
    if (door) return door;
    // Takes the live stream away and ends the open ones, or gives it back: what a dropped stream looks like.
    if (url.pathname === '/__e2e/live/drop' && request.method === 'POST') {
      liveDown = true;
      liveHub.endAll();
      return Response.json({ ok: true });
    }
    if (url.pathname === '/__e2e/live/restore' && request.method === 'POST') {
      liveDown = false;
      return Response.json({ ok: true });
    }
    if (liveDown && url.pathname === '/v1/desk/live')
      return Response.json({ error: 'down' }, { status: 503 });
    // Records one change in the business, as any command would, for a spec to watch arrive live.
    if (url.pathname === '/__e2e/live/poke' && request.method === 'POST') {
      await withBusiness(database.db, business, async (scope) => {
        const [party] = await scope.tx.select({ id: schema.parties.id }).from(schema.parties).limit(1);
        await appendEvent(scope, {
          type: 'party.name_confirmed',
          actor: systemActor('live-e2e'),
          subjectId: party!.id,
          payload: {},
          idempotencyKey: `live-e2e:${crypto.randomUUID()}`,
        });
      });
      return Response.json({ ok: true });
    }
    if (url.pathname === '/__e2e/fixture')
      return Response.json({
        businessId: business.businessId,
        landlord,
        refundQuote,
        // Ben's "Cancel this job": jobs the customer books and pays, for the desk to cancel.
        cancel: cancelFixtures.quotes,
        // Jobs a handyman started and left, finished by another, ready for Ben's sign-off.
        leftJob: leftJobs.jobs,
        leftJobPayee: leftJobs.leaver,
        addressQuote,
        inboxJobId: business.jobId,
        // A handyman on the desk's team, for the addresses that name one.
        handymen: { diary: availabilityHandyman },
        availabilityQuote,
        quote,
        productionQuote,
        dashboard,
        choice,
        waysChoice,
        scoping,
        erasable,
        welcome,
        journey,
        feed,
        picks,
        landlordApproval: {
          saved: {
            token: landlordApproval.tokens.saved,
            jobId: landlordApproval.jobs.saved,
            propertyId: landlordApproval.homes.saved,
          },
          payOnly: { token: landlordApproval.tokens.payOnly },
          ownJob: { token: landlordApproval.tokens.ownJob },
        },
        customerPage: {
          instant: { token: customerPage.tokens.instant },
          // The same job sold fast-track, to compare with `instant` side by side.
          fastTrack: { token: customerPage.tokens.fastTrack },
          // Its enquiry gave only the postcode: booking it asks for the address.
          postcodeOnly: { token: customerPage.tokens.postcodeOnly },
          guide: { token: customerPage.tokens.guide },
          unsure: { token: customerPage.tokens.unsure },
          // Handy's price, and no eligible handyman's diary has a day for it.
          noDays: { token: customerPage.tokens.noDays },
          // Handy's price on a quote with date tiers: Pick a Day carries its day to the booking.
          tiered: { token: customerPage.tokens.tiered },
          // The same quote wanted urgently: only Priority has a day inside her window.
          tieredUrgent: { token: customerPage.tokens.tieredUrgent },
          // The tiered quote again, booked today at Priority's price.
          tieredToday: { token: customerPage.tokens.tieredToday },
          // The tiered quote once more, for the price card's ways to book.
          tieredWays: { token: customerPage.tokens.tieredWays },
        },
      });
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
    // Test-only door for the unhosted worker: for the extra work waiting on Handy it asks one fixed
    // question the first time, then prices one fixed drafted line, standing in for the video reading
    // and the quote agent. The real price writer prices it.
    if (url.pathname === '/__e2e/extra/price' && request.method === 'POST') {
      const waiting = await withBusiness(database.db, business, (scope) =>
        scope.tx
          .select({
            id: schema.extraWork.id,
            corrections: schema.extraWork.corrections,
            questions: schema.extraWork.questions,
          })
          .from(schema.extraWork)
          .where(
            and(
              eq(schema.extraWork.businessId, scope.businessId),
              eq(schema.extraWork.jobId, quote.jobId),
              eq(schema.extraWork.status, 'pricing'),
            ),
          ),
      );
      const standings = [];
      for (const find of waiting)
        standings.push(
          await recordFoundPrice(
            database.db,
            business,
            {
              extraWorkId: find.id,
              round: find.corrections + (find.questions.some((q) => q.answer !== null) ? 2 : 0),
              questions: ['Which wall is the shelf to go on?'],
              lines: [
                {
                  lineKey: 'shelf',
                  description: 'Fit an extra shelf',
                  category: 'general_fixing',
                  minutes: 30,
                  materials: [],
                  confidence: 0.85,
                  assumptions: [],
                },
              ],
            },
            now(),
          ),
        );
      return Response.json({ standings });
    }
    // Test-only door: the journey's paid visit falls today. A quote page offers no same-day change, so
    // the confirmed booking is moved to the fixed clock's day, as a moved booking is recorded.
    if (url.pathname === '/__e2e/book-today' && request.method === 'POST') {
      const today = now().toISOString().slice(0, 10);
      const moved = await withBusiness(database.db, business, async (scope) => {
        const [booking] = await scope.tx
          .update(schema.bookings)
          .set({ days: [today], firstDay: today, lastDay: today })
          .where(
            and(
              eq(schema.bookings.businessId, scope.businessId),
              eq(schema.bookings.jobId, quote.jobId),
              eq(schema.bookings.status, 'confirmed'),
            ),
          )
          .returning();
        if (!booking) return null;
        await appendBookingEvent(scope, {
          type: 'booking.moved',
          actor: systemActor('iphone-fixture'),
          subjectId: booking.id,
          payload: { day: today, slot: booking.slot, days: 1, minutes: booking.minutes },
          idempotencyKey: `iphone-fixture:book-today:${booking.id}`,
          jobId: booking.jobId,
          partyId: booking.contractorPartyId,
        });
        return { day: today };
      });
      return Response.json(moved);
    }
    // Test-only door for the customer's early-start yes, which no checkout step takes now; it calls the
    // real writer the confirmation's button uses.
    if (url.pathname === '/__e2e/early-start-yes' && request.method === 'POST') {
      const yes = await withBusiness(database.db, business, (scope) =>
        recordEarlyStartRequest(
          scope,
          {
            jobId: quote.jobId,
            how: 'message',
            wording: 'Yes, start as booked',
            by: systemActor('iphone-fixture'),
          },
          now(),
        ),
      );
      return Response.json(yes);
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
      if (request.method === 'GET') {
        // As the provider's card page shows a back link only when it was given somewhere to go.
        const cancel = cancels.get(reference);
        // Without a viewport, iPhone WebKit lays the page out at desktop width and a tap misses the button.
        return new Response(
          `<meta name="viewport" content="width=device-width, initial-scale=1">${cancel ? `<a href="${origin}${cancel}">Back</a>` : ''}<form method="post"><button>Pay with fake provider</button></form>`,
          { headers: { 'content-type': 'text/html' } },
        );
      }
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

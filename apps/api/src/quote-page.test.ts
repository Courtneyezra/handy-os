/**
 * The customer's quote page, driven as a customer and a payment provider drive it: the quote behind
 * a link, book-and-pay in one step, the signed webhook that settles it, the price lock and the one
 * refresh of a lapsed quote, a payment for a checkout that no longer stands, and the link's preview. An embedded Postgres, a fake model and the fake payment provider: no keys, no
 * network.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  notifyHandyman,
  receiveMessage,
  linkConversationJob,
  setConversationControl,
  conversationOf,
  attributeTurnToJob,
  registerSenderIdentity,
  retireSenderIdentity,
} from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  agentActor,
  API_ROUTES,
  BUSINESS_HEADER,
  NEW_YEAR_OFFER,
  offerGiftRevision,
  partyActor,
  invoicePdfPath,
  QUOTE_PAGE_ROUTES,
  type HandymanSceneSlot,
  quoteLinkPath,
  QuoteCheckoutStarted,
  QuoteChoicePrice,
  PUBLIC_SHOWCASE_ROUTES,
  PublicShowcaseView,
  QuotePageView,
  LANDLORD_AGREEMENT,
  systemActor,
  type QuoteCheckoutRequest,
} from '@handy-os/contracts';
import { knowledgeTokenValues, setCancellationPolicy } from '@handy-os/desk';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { saveOffer } from './ops/offers';
import {
  createTestDatabase,
  snapshotTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  addInvoiceLine,
  completeJob,
  createFakeDocumentStore,
  createFakePaymentProvider,
  memoryObjectStore,
  planCharges,
  removeInvoiceLine,
  setMoneySetting,
  settleCharge,
  signFakeWebhook,
  startPlan,
  type FakeDocumentStore,
  type FakePaymentProvider,
  type PaymentProvider,
} from '@handy-os/money';
import {
  addHome,
  addIdentifier,
  addLandlord,
  createStubAuthProvider,
  linkLogin,
  loadPrincipal,
} from '@handy-os/identity';
import { addValidatedCompletion, addCompletionPhoto, TEST } from '@handy-os/money/testing';
import {
  arrangeTeam,
  arrangeWorkGallery,
  confirmTeamMember,
  confirmWorkExample,
  prepareTeamPhoto,
  prepareWorkExample,
  setQuoteVideos,
  TeamError,
  setBusinessReviews,
  setHeroImage,
  confirmProfilePhoto,
  prepareProfilePhoto,
  proposeExtraWork,
  quotedLinesOf,
  reportProgress,
  prepareJobFile,
  confirmJobFile,
  reportFoundWork,
  recordFoundPrice,
  sendFoundWork,
  setContractorProfile,
  vetHandyman,
  setHandycamEnabled,
  dayOnOffer,
  approveGrowthDraft,
  growthOfferGift,
  saveGrowthDraft,
} from '@handy-os/orchestration';
import {
  approveOrEditQuote,
  newQuoteLinkToken,
  reissueQuote,
  reviewQuoteScope,
  loadQuoteForJob,
  loadQuoteVersion,
  payOf,
  setOffers,
  readOffers,
  welcomeGiftOffer,
  setQuotingSetting,
  tagJobWithOffer,
  setCostAssumptions,
  DEFAULT_COST_ASSUMPTIONS,
  loadEconomicsContext,
  contributionBasis,
  giftPayOf,
  judgeInstantPrice,
  payRateCardOf,
} from '@handy-os/quoting';
import { welcomeGiftPayPence } from '@handy-os/domain';
import { jobPay, payAmounts } from './job-money';
import {
  jobNeeds,
  setAvailabilitySetting,
  holdDateChange,
  recordImportedBooking,
  retryBookingConfirmation,
  setStandingDay,
  setTypedDay,
  ukDay,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { createApp } from './app';
import {
  offerFlexDays,
  givePostcodeOnly,
  seedFixtureCustomer,
  seedFixtureHandyman,
  seedQuoteFixture,
  type QuoteFixture,
} from './quote-fixtures';
import { customerSaidYes, samplePhoto, sampleVideo } from '@handy-os/orchestration/testing';
import { setTestQuoteMessaging } from '@handy-os/quoting/testing';
import { createQuotePageRoutes, PAGE_IMAGE_CACHE_CONTROL, PAYMENT_SIGNATURE_HEADER } from './quote-page';
import { PREVIEW_HEIGHT, PREVIEW_WIDTH } from './quote-preview';
import { exceptionsQueue } from './views/desk';
import { handymanWork } from './views/handyman';
import { quoteForHandyman } from './views/quotes';
import { jobSheet } from './views/sheet';
import { resolveDeskException } from './actions/exceptions';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'whsec_first_business_test_only';
const WED = '2026-10-07';
const THU = '2026-10-08';

let t: TestDatabase;
let seeded: SeededBusinesses;
let payments: FakePaymentProvider;
let documents: FakeDocumentStore;
let secrets: Map<string, string>;
let errors: unknown[];
let now: Date;
let routes: (request: Request) => Promise<Response>;
/** One fake SMS provider for the file: its message ids count from one. */
const texting = createFakeProviders();

let reset: () => Promise<void>;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  reset = await snapshotTestDatabase(t);
});
afterAll(() => t.close());
beforeEach(async () => {
  await reset();
  now = NOW;
  secrets = new Map([[seeded.first.businessId, SECRET]]);
  errors = [];
  payments = createFakePaymentProvider({ now: () => now });
  documents = createFakeDocumentStore();
  routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents,
    paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
    publicBaseUrl: `${API}/`,
    webBaseUrl: WEB,
    now: () => now,
    onError: (error) => errors.push(error),
  });
});

const minutesOn = (minutes: number, from: Date = NOW) => new Date(from.getTime() + minutes * 60_000);
const hoursOn = (hours: number) => minutesOn(hours * 60);

/** A fresh handyman with a clear diary, and a quoted job of his with its link. */
async function quoted(options: { heldForBen?: boolean } = {}): Promise<QuoteFixture & { handyman: string }> {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  return { handyman, ...(await seedQuoteFixture(t.db, seeded.first, { handyman, ...options })) };
}

const path = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);
const get = (address: string) => routes(new Request(`${API}${address}`));
const post = (address: string, body?: unknown, headers: Record<string, string> = {}) =>
  routes(
    new Request(`${API}${address}`, {
      method: 'POST',
      ...(body === undefined
        ? {}
        : {
            body: typeof body === 'string' ? body : JSON.stringify(body),
            headers: { 'content-type': 'application/json', ...headers },
          }),
    }),
  );

/** The page, held to the contract as the web app holds it. */
async function page(
  token: string,
  how: 'view' | 'open' | 'refresh' | 'cancel' = 'view',
): Promise<QuotePageView> {
  const response = await (how === 'view' ? get(path('view', token)) : post(path(how, token)));
  expect(response.status).toBe(200);
  return QuotePageView.parse(await response.json());
}

async function checkout(token: string, request: QuoteCheckoutRequest): Promise<QuoteCheckoutStarted> {
  const response = await post(path('checkout', token), request);
  expect(response.status).toBe(200);
  return QuoteCheckoutStarted.parse(await response.json());
}

const DEPOSIT: QuoteCheckoutRequest = { day: WED, slot: 'am', paymentOption: 'deposit_then_balance' };

/** The provider's webhook about a payment as it stands, signed as the provider signs it. */
function webhook(
  reference: string,
  options: { businessId?: string; secret?: string | null; tamper?: (body: string) => string } = {},
) {
  const delivery = payments.webhookFor(reference, options.secret ?? SECRET, now);
  return routes(
    new Request(`${API}/webhooks/payments/${options.businessId ?? seeded.first.businessId}`, {
      method: 'POST',
      body: options.tamper ? options.tamper(delivery.rawBody) : delivery.rawBody,
      headers:
        options.secret === null
          ? { 'content-type': 'application/json' }
          : { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    }),
  );
}

/**
 * A payment the provider says succeeded, delivered as it would deliver it: for a provider that took
 * a payment the fake would refuse, such as one after the checkout's expiry.
 */
function delivered(reference: string, amountPence: number, occurredAt: Date) {
  const rawBody = JSON.stringify({
    id: `evt_${reference}`,
    type: 'payment.succeeded',
    reference,
    amountPence,
    occurredAt: occurredAt.toISOString(),
  });
  return routes(
    new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
      method: 'POST',
      body: rawBody,
      headers: { [PAYMENT_SIGNATURE_HEADER]: signFakeWebhook(SECRET, rawBody, now) },
    }),
  );
}

const referenceOf = (payUrl: string) => payUrl.split('/').at(-1)!;
/** The queue work waiting on a job's checkouts in a status, by type. */
const queuedFor = (jobId: string, status: string) =>
  t.admin(
    `select j.type from queue.jobs j join checkouts c on c.id::text = j.payload->>'checkoutId'
     where c.job_id = $1 and c.status = $2 order by j.type, j.dedupe_key`,
    [jobId, status],
  );
/** The desk's exceptions about a job. */
const loadedQuote = async (jobId: string) =>
  (await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId)))?.current;
const exceptionsOf = async (jobId: string) =>
  (await withBusiness(t.db, seeded.first, (scope) => exceptionsQueue(scope, now))).items.filter(
    (item) => item.job?.jobId === jobId,
  );
const one = async <T extends Record<string, unknown>>(query: string, params: unknown[]) =>
  (await t.admin<T>(query, params))[0];
const ledger = (jobId: string, account: string) =>
  one<{ pence: string }>(
    `select coalesce(sum(case when direction = 'debit' then amount_pence else -amount_pence end), 0) as pence
     from ledger_postings where job_id = $1 and account = $2`,
    [jobId, account],
  ).then((row) => Math.abs(Number(row?.pence ?? 0)));

describe('the quote behind a link', () => {
  it('wears the skin of the handyman who accepted the job, as the business set it (ruling 45)', async () => {
    const photos = memoryObjectStore({ durability: 'stored' });
    routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents,
      photos,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      onError: (error) => errors.push(error),
    });
    const { token, handyman } = await quoted();
    // Until his profile carries a photo or an introduction, the skin is his first name alone.
    expect((await page(token)).skin).toMatchObject({ name: 'Sam', photoUrl: null, intro: null });
    expect((await get(path('handymanPhoto', token))).status).toBe(404);

    const bytes = new TextEncoder().encode('a photo of Sam');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    await withBusiness(t.db, seeded.first, async (scope) => {
      await setContractorProfile(
        scope,
        {
          partyId: handyman,
          skills: ['plumbing_minor', 'shelving'],
          radiusMiles: 10,
          intro: 'Tidy, on time, and back to sort it if anything is not right.',
          by: systemActor('test'),
        },
        minutesOn(1),
      );
      const asked = await prepareProfilePhoto(
        scope,
        {
          partyId: handyman,
          contentType: 'image/jpeg',
          byteLength: bytes.byteLength,
          sha256,
          by: systemActor('test'),
        },
        photos,
      );
      await photos.receive(asked.url.split('/').at(-1)!, bytes, 'image/jpeg');
      await confirmProfilePhoto(
        scope,
        { partyId: handyman, documentId: asked.documentId, by: systemActor('test') },
        photos,
      );
    });
    const photoAddress = `${API}${path('handymanPhoto', token)}`;
    expect((await page(token)).skin).toEqual({
      name: 'Sam',
      photoUrl: photoAddress,
      intro: 'Tidy, on time, and back to sort it if anything is not right.',
      // His trades as his profile records them; no rating, job count or check is carried for him.
      trades: ['plumbing', 'shelving'],
    });
    // The page's address redirects to a short-lived read of the photo itself.
    const redirected = await get(path('handymanPhoto', token));
    expect(redirected.status).toBe(302);
    const read = new URL(redirected.headers.get('location')!);
    expect(read.origin).toBe(new URL(API).origin);
    const granted = await photos.readGranted(read.pathname.split('/').at(-1)!);
    expect(granted && new TextDecoder().decode(granted.bytes)).toBe('a photo of Sam');

    // Setting his skills again keeps the skin; a null introduction clears it.
    await withBusiness(t.db, seeded.first, (scope) =>
      setContractorProfile(
        scope,
        { partyId: handyman, skills: ['plumbing_minor'], radiusMiles: 10, by: systemActor('test') },
        minutesOn(2),
      ),
    );
    expect((await page(token)).skin?.photoUrl).toBe(photoAddress);
    await withBusiness(t.db, seeded.first, (scope) =>
      setContractorProfile(
        scope,
        {
          partyId: handyman,
          skills: ['plumbing_minor'],
          radiusMiles: 10,
          intro: null,
          by: systemActor('test'),
        },
        minutesOn(3),
      ),
    );
    expect((await page(token)).skin).toEqual({
      name: 'Sam',
      photoUrl: photoAddress,
      intro: null,
      trades: ['plumbing'],
    });
  });

  it('heads the page with the scene of his that fits the work, and shows his banner and guarantee scenes', async () => {
    const photos = memoryObjectStore({ durability: 'stored' });
    routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents,
      photos,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      onError: (error) => errors.push(error),
    });
    const { token, handyman } = await quoted();
    // With no scene of his and no business hero, the page has no hero and no scenes.
    expect((await page(token)).heroImageUrl).toBeUndefined();
    expect((await page(token)).skin?.scenes).toBeUndefined();
    expect((await get(path('heroImage', token))).status).toBe(404);

    const upload = (slot: HandymanSceneSlot) =>
      withBusiness(t.db, seeded.first, async (scope) => {
        const bytes = new TextEncoder().encode(`Sam, ${slot}`);
        const asked = await prepareProfilePhoto(
          scope,
          {
            partyId: handyman,
            contentType: 'image/png',
            byteLength: bytes.byteLength,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            by: systemActor('test'),
          },
          photos,
        );
        await photos.receive(asked.url.split('/').at(-1)!, bytes, 'image/png');
        await confirmProfilePhoto(
          scope,
          { partyId: handyman, documentId: asked.documentId, slot, by: systemActor('test') },
          photos,
        );
      });
    const shown = async (address: string) => {
      const redirected = await get(address);
      expect(redirected.status).toBe(302);
      const read = new URL(redirected.headers.get('location')!);
      const granted = await photos.readGranted(read.pathname.split('/').at(-1)!);
      return granted && new TextDecoder().decode(granted.bytes);
    };

    await upload('banner');
    await upload('guarantee');
    // Confirming the same picture for the slot again changes nothing and is not refused.
    await upload('banner');
    const view = await page(token);
    expect(view.skin?.scenes).toEqual({
      banner: `${API}${path('handymanScene', token).replace(':slot', 'banner')}`,
      guarantee: `${API}${path('handymanScene', token).replace(':slot', 'guarantee')}`,
    });
    // No scene for the quote's work yet: his banner heads the page.
    expect(view.heroImageUrl).toBe(`${API}${path('heroImage', token)}`);
    expect(await shown(path('heroImage', token))).toBe('Sam, banner');
    expect(await shown(path('handymanScene', token).replace(':slot', 'guarantee'))).toBe('Sam, guarantee');
    expect((await get(path('handymanScene', token).replace(':slot', 'estimator'))).status).toBe(404);
    expect((await get(path('handymanScene', token).replace(':slot', 'nonsense'))).status).toBe(404);

    // With a scene for each line's work, the one for the largest line heads the page.
    await upload('plumbing');
    await upload('flatpack');
    expect(['Sam, plumbing', 'Sam, flatpack']).toContain(await shown(path('heroImage', token)));
    // Each upload is recorded as a change to his profile.
    const changes = await t.admin<{ n: string }>(
      `select count(*) as n from events where type = 'contractor.profile_set' and payload->>'partyId' = $1`,
      [handyman],
    );
    expect(Number(changes[0]!.n)).toBeGreaterThanOrEqual(4);
  });

  it('shows his scenes as web-sized copies, the one heading the page with both of the hero’s sizes', async () => {
    const photos = memoryObjectStore({ durability: 'stored' });
    routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents,
      photos,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      onError: (error) => errors.push(error),
    });
    const { token, handyman } = await quoted();
    const upload = async (slot: HandymanSceneSlot, bytes: Uint8Array) =>
      withBusiness(t.db, seeded.first, async (scope) => {
        const by = systemActor('test');
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const asked = await prepareProfilePhoto(
          scope,
          { partyId: handyman, contentType: 'image/jpeg', byteLength: bytes.byteLength, sha256, by },
          photos,
        );
        await photos.receive(asked.url.split('/').at(-1)!, bytes, 'image/jpeg');
        await confirmProfilePhoto(
          scope,
          { partyId: handyman, documentId: asked.documentId, slot, by },
          photos,
        );
        return asked.documentId;
      });
    // Photos as a phone takes them, each a different size so each is its own file.
    const bannerId = await upload('banner', await samplePhoto(2400, 1350));
    const guaranteeId = await upload('guarantee', await samplePhoto(2000, 1500));

    const view = await page(token);
    const images = `${API}${path('view', token)}/images`;
    const srcSet = view.heroImageSrcSet!.split(', ').map((entry) => entry.split(' '));
    expect(srcSet.map(([, width]) => width)).toEqual(['800w', '1600w']);
    expect(view.heroImageUrl).toBe(srcSet[1]![0]);
    expect(view.heroImageUrl).toMatch(new RegExp(`^${images}/${bannerId}/[a-f0-9]{64}\\.webp$`));
    // In the body of the page a scene is its 800 pixel copy: the banner's is the hero's smaller one.
    expect(view.skin?.scenes?.banner).toBe(srcSet[0]![0]);
    expect(view.skin?.scenes?.guarantee).toMatch(
      new RegExp(`^${images}/${guaranteeId}/[a-f0-9]{64}\\.webp$`),
    );
    for (const url of [view.heroImageUrl!, view.skin!.scenes!.banner!, view.skin!.scenes!.guarantee!]) {
      const copy = await routes(new Request(url));
      expect(copy.status).toBe(200);
      expect(copy.headers.get('content-type')).toBe('image/webp');
      expect(copy.headers.get('cache-control')).toBe(PAGE_IMAGE_CACHE_CONTROL);
    }
  });

  it('shows the business’s Google reviews and its example work, each hidden until the business sets it', async () => {
    const photos = memoryObjectStore({ durability: 'stored' });
    routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents,
      photos,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      onError: (error) => errors.push(error),
    });
    const { token } = await quoted();
    const before = await page(token);
    expect(before.reviews).toBeUndefined();
    expect(before.workGallery).toBeUndefined();

    const reviews = {
      source: 'google' as const,
      rating: 4.8,
      count: 37,
      url: 'https://maps.example.invalid/handy',
      checkedOn: '2026-11-10',
      reviews: [
        { author: 'Jo P.', stars: 5, text: 'Came when they said and left it tidy.', on: '2026-10-02' },
      ],
    };
    const bytes = new TextEncoder().encode('an example of tiling');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const documentId = await withBusiness(t.db, seeded.first, async (scope) => {
      await setBusinessReviews(scope, reviews, systemActor('test'));
      const asked = await prepareWorkExample(
        scope,
        { contentType: 'image/webp', byteLength: bytes.byteLength, sha256, by: systemActor('test') },
        photos,
      );
      await photos.receive(asked.url.split('/').at(-1)!, bytes, 'image/webp');
      await confirmWorkExample(
        scope,
        { documentId: asked.documentId, caption: 'A retiled bathroom wall', by: systemActor('test') },
        photos,
      );
      return asked.documentId;
    });
    const after = await page(token);
    // The page carries the business's own figures, never a date it was checked or a handyman's.
    expect(after.reviews).toEqual({
      source: 'google',
      rating: 4.8,
      count: 37,
      url: 'https://maps.example.invalid/handy',
      reviews: reviews.reviews,
    });
    const address = path('view', token) + `/work/${documentId}`;
    expect(after.workGallery).toEqual([
      { url: `${API}${address}`, media: 'photo', caption: 'A retiled bathroom wall' },
    ]);
    const redirected = await get(address);
    expect(redirected.status).toBe(302);
    const read = new URL(redirected.headers.get('location')!);
    const granted = await photos.readGranted(read.pathname.split('/').at(-1)!);
    expect(granted && new TextDecoder().decode(granted.bytes)).toBe('an example of tiling');
    // A file that is not in the gallery is not served, whatever its id.
    expect((await get(path('view', token) + `/work/${randomUUID()}`)).status).toBe(404);

    // Removed from the gallery and the reviews cleared: both are hidden again.
    await withBusiness(t.db, seeded.first, async (scope) => {
      await arrangeWorkGallery(scope, { items: [], by: systemActor('test') });
      await setBusinessReviews(scope, null, systemActor('test'));
    });
    // The hero: a photo set behind the greeting, not added to the gallery; cleared, the plain hero.
    expect(after.heroImageUrl).toBeUndefined();
    expect((await get(path('heroImage', token))).status).toBe(404);
    await withBusiness(t.db, seeded.first, (scope) =>
      setHeroImage(scope, { documentId, by: systemActor('test') }, photos),
    );
    expect((await page(token)).heroImageUrl).toBe(`${API}${path('heroImage', token)}`);
    expect((await get(path('heroImage', token))).status).toBe(302);
    await withBusiness(t.db, seeded.first, (scope) =>
      setHeroImage(scope, { documentId: null, by: systemActor('test') }, photos),
    );
    const cleared = await page(token);
    expect(cleared.heroImageUrl).toBeUndefined();
    expect(cleared.reviews).toBeUndefined();
    expect(cleared.workGallery).toBeUndefined();
    expect((await get(address)).status).toBe(404);
  });

  // HAO-203 piece 1: the public website reads the same showcase the quote page shows, by business, with no link or sign-in.
  it('serves the website the business’s showcase with no quote link, each part hidden until it is set', async () => {
    const photos = memoryObjectStore({ durability: 'stored' });
    routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents,
      photos,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      onError: (error) => errors.push(error),
    });
    const showcase = PUBLIC_SHOWCASE_ROUTES.view.replace(':businessId', seeded.first.businessId);
    const empty = await get(showcase);
    expect(empty.status).toBe(200);
    expect(empty.headers.get('cache-control')).toBe('public, max-age=300');
    // Customers are told the default terms until the business sets its own, so this part is never absent.
    const defaultTerms = {
      cancellation: {
        terms:
          'cancel more than 48 hours before your booked day and you get your full deposit back; inside 48 hours the deposit is kept',
      },
    };
    expect(await empty.json()).toEqual(defaultTerms);

    const reviews = {
      source: 'google' as const,
      rating: 4.8,
      count: 37,
      url: 'https://maps.example.invalid/handy',
      checkedOn: '2026-11-10',
      reviews: [
        { author: 'Jo P.', stars: 5, text: 'Came when they said and left it tidy.', on: '2026-10-02' },
      ],
    };
    const bytes = new TextEncoder().encode('an example of tiling');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const documentId = await withBusiness(t.db, seeded.first, async (scope) => {
      await setBusinessReviews(scope, reviews, systemActor('test'));
      const asked = await prepareWorkExample(
        scope,
        { contentType: 'image/webp', byteLength: bytes.byteLength, sha256, by: systemActor('test') },
        photos,
      );
      await photos.receive(asked.url.split('/').at(-1)!, bytes, 'image/webp');
      await confirmWorkExample(
        scope,
        { documentId: asked.documentId, caption: 'A retiled bathroom wall', by: systemActor('test') },
        photos,
      );
      return asked.documentId;
    });
    const view = PublicShowcaseView.parse(await (await get(showcase)).json());
    expect(view.reviews).toEqual({
      source: 'google',
      rating: 4.8,
      count: 37,
      url: 'https://maps.example.invalid/handy',
      reviews: reviews.reviews,
    });
    const media = `${PUBLIC_SHOWCASE_ROUTES.media
      .replace(':businessId', seeded.first.businessId)
      .replace(':documentId', documentId)}`;
    expect(view.workGallery).toEqual([
      { url: `${API}${media}`, media: 'photo', caption: 'A retiled bathroom wall' },
    ]);
    const redirected = await get(media);
    expect(redirected.status).toBe(302);
    const granted = await photos.readGranted(
      new URL(redirected.headers.get('location')!).pathname.split('/').at(-1)!,
    );
    expect(granted && new TextDecoder().decode(granted.bytes)).toBe('an example of tiling');
    // The other business sees none of it, and a file that is not in the gallery is not served.
    const other = PublicShowcaseView.parse(
      await (await get(PUBLIC_SHOWCASE_ROUTES.view.replace(':businessId', seeded.second.businessId))).json(),
    );
    expect(other).toEqual(defaultTerms);
    expect((await get(media.replace(seeded.first.businessId, seeded.second.businessId))).status).toBe(404);
    expect((await get(media.replace(documentId, randomUUID()))).status).toBe(404);

    await withBusiness(t.db, seeded.first, async (scope) => {
      await arrangeWorkGallery(scope, { items: [], by: systemActor('test') });
      await setBusinessReviews(scope, null, systemActor('test'));
    });
    expect(await (await get(showcase)).json()).toEqual(defaultTerms);
  });

  // The captain's choice on the website move (HAO-207 review): the cancellation page says what the desk tells customers.
  it('serves the cancellation terms the business has set, in the words customers are told', async () => {
    routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents,
      photos: memoryObjectStore({ durability: 'stored' }),
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      onError: (error) => errors.push(error),
    });
    await withBusiness(t.db, seeded.first, (scope) =>
      setCancellationPolicy(
        scope,
        { freeHours: 24, after: 'keep_part', keptPence: 7500 },
        { by: systemActor('test'), reason: 'test', cosignedBy: null },
      ),
    );
    const view = PublicShowcaseView.parse(
      await (await get(PUBLIC_SHOWCASE_ROUTES.view.replace(':businessId', seeded.first.businessId))).json(),
    );
    expect(view.cancellation.terms).toBe(
      'cancel more than 24 hours before your booked day and you get your full deposit back; inside 24 hours we keep £75 of it to cover the slot',
    );
    const second = PublicShowcaseView.parse(
      await (await get(PUBLIC_SHOWCASE_ROUTES.view.replace(':businessId', seeded.second.businessId))).json(),
    );
    expect(second.cancellation.terms).toContain('inside 48 hours the deposit is kept');
  });

  it('greets a customer whose record holds only a placeholder name by no name', async () => {
    const { token, jobId } = await quoted();
    // A party a call intake once named "Unknown": the record as it stands in a live database.
    await withBusiness(t.db, seeded.first, async (scope) => {
      const [job] = await scope.tx
        .select({ partyId: schema.jobs.customerPartyId })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await scope.tx
        .update(schema.parties)
        .set({ displayName: 'Unknown' })
        .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, job!.partyId)));
      await appendEvent(scope, {
        type: 'party.name_confirmed',
        subjectId: job!.partyId,
        actor: systemActor('test'),
        payload: {},
        idempotencyKey: `test:placeholder-name:${job!.partyId}`,
      });
    });
    expect((await page(token)).customerFirstName).toBeNull();
  });

  it('shows web-sized copies of its photos from addresses a browser keeps, the original only for an old upload', async () => {
    const photos = memoryObjectStore({ durability: 'stored' });
    routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents,
      photos,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      onError: (error) => errors.push(error),
    });
    const { token, handyman } = await quoted();
    const by = systemActor('test');
    const upload = async (bytes: Uint8Array) =>
      withBusiness(t.db, seeded.first, async (scope) => {
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const asked = await prepareWorkExample(
          scope,
          { contentType: 'image/jpeg', byteLength: bytes.byteLength, sha256, by },
          photos,
        );
        await photos.receive(asked.url.split('/').at(-1)!, bytes, 'image/jpeg');
        await confirmWorkExample(scope, { documentId: asked.documentId, caption: 'A new fence', by }, photos);
        return asked.documentId;
      });
    // A photo as a phone takes it: far larger than any screen it is shown on.
    const original = await samplePhoto(2400, 1600);
    const heroId = await upload(original);
    // An upload from before copies were made: its bytes are no photo the encoder can read, so it
    // keeps none, and the page shows its original through the address it always had.
    const oldId = await upload(new TextEncoder().encode('an old upload'));
    await withBusiness(t.db, seeded.first, async (scope) => {
      await setHeroImage(scope, { documentId: heroId, by }, photos);
      await setContractorProfile(
        scope,
        { partyId: handyman, skills: ['shelving'], radiusMiles: 10, by },
        minutesOn(1),
      );
      const face = await samplePhoto(1200, 1200);
      const sha256 = createHash('sha256').update(face).digest('hex');
      const asked = await prepareProfilePhoto(
        scope,
        { partyId: handyman, contentType: 'image/jpeg', byteLength: face.byteLength, sha256, by },
        photos,
      );
      await photos.receive(asked.url.split('/').at(-1)!, face, 'image/jpeg');
      await confirmProfilePhoto(scope, { partyId: handyman, documentId: asked.documentId, by }, photos);
    });

    const view = await page(token);
    const images = `${API}${path('view', token)}/images`;
    const copy = /\/images\/([0-9a-f-]{36})\/([a-f0-9]{64})\.webp$/;
    // The hero: its largest copy, and both by width for the browser to choose from.
    expect(view.heroImageUrl).toMatch(new RegExp(`^${images}/${heroId}/[a-f0-9]{64}\\.webp$`));
    const srcSet = view.heroImageSrcSet!.split(', ').map((entry) => entry.split(' '));
    expect(srcSet.map(([, width]) => width)).toEqual(['800w', '1600w']);
    expect(srcSet[1]![0]).toBe(view.heroImageUrl);
    // A gallery photo with copies, its small one; the old upload, its original's address.
    expect(view.workGallery).toEqual([
      {
        url: expect.stringMatching(new RegExp(`^${images}/${heroId}/`)),
        media: 'photo',
        caption: 'A new fence',
      },
      { url: `${API}${path('view', token)}/work/${oldId}`, media: 'photo', caption: 'A new fence' },
    ]);
    expect(view.skin?.photoUrl).toMatch(copy);
    expect((await get(path('view', token) + `/work/${oldId}`)).status).toBe(302);

    // Each copy is a WebP no wider than its size, a small part of the original's bytes.
    const read = async (url: string, headers: Record<string, string> = {}) =>
      routes(new Request(url, { headers }));
    const hero = await read(view.heroImageUrl!);
    expect(hero.status).toBe(200);
    expect(hero.headers.get('content-type')).toBe('image/webp');
    expect(hero.headers.get('cache-control')).toBe(PAGE_IMAGE_CACHE_CONTROL);
    const sha = copy.exec(view.heroImageUrl!)![2]!;
    expect(hero.headers.get('etag')).toBe(`"${sha}"`);
    const heroBytes = new Uint8Array(await hero.arrayBuffer());
    expect(createHash('sha256').update(heroBytes).digest('hex')).toBe(sha);
    expect(heroBytes.byteLength).toBeLessThan(original.byteLength / 2);
    expect(Buffer.from(heroBytes.subarray(8, 12)).toString('latin1')).toBe('WEBP');
    const small = await read(srcSet[0]![0]!);
    expect((await small.arrayBuffer()).byteLength).toBeLessThan(heroBytes.byteLength);
    for (const url of [view.workGallery![0]!.url, view.skin!.photoUrl!])
      expect((await read(url)).headers.get('cache-control')).toBe(PAGE_IMAGE_CACHE_CONTROL);

    // A browser that asks again with the hash it holds is told it is still right, with no body.
    const again = await read(view.heroImageUrl!, { 'if-none-match': `"${sha}"` });
    expect(again.status).toBe(304);
    expect(again.headers.get('etag')).toBe(`"${sha}"`);
    expect(again.headers.get('cache-control')).toBe(PAGE_IMAGE_CACHE_CONTROL);
    expect(await again.text()).toBe('');

    // A hash that is not one of the photo's copies, a photo not on the page, a token that is no
    // link's: nothing is served.
    const [, , heroSha] = copy.exec(view.heroImageUrl!)!;
    expect((await read(`${images}/${heroId}/${'0'.repeat(64)}.webp`)).status).toBe(404);
    expect((await read(`${images}/${randomUUID()}/${heroSha}.webp`)).status).toBe(404);
    expect((await read(`${images}/${oldId}/${heroSha}.webp`)).status).toBe(404);
    expect((await read(view.heroImageUrl!.replace(`/quotes/${token}/`, `/quotes/${token}x/`))).status).toBe(
      404,
    );
  });

  it('gives a gallery video its poster at the page’s cacheable image address, and its preview clip', async () => {
    const photos = memoryObjectStore({ durability: 'stored' });
    routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents,
      photos,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      onError: (error) => errors.push(error),
    });
    const { token } = await quoted();
    const by = systemActor('test');
    const clip = await sampleVideo(360, 640, 1);
    expect(clip, 'ffmpeg must be installed to make a sample clip').not.toBeNull();
    const upload = async (bytes: Uint8Array, caption: string) =>
      withBusiness(t.db, seeded.first, async (scope) => {
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const asked = await prepareWorkExample(
          scope,
          { contentType: 'video/mp4', byteLength: bytes.byteLength, sha256, by },
          photos,
        );
        await photos.receive(asked.url.split('/').at(-1)!, bytes, 'video/mp4');
        await confirmWorkExample(scope, { documentId: asked.documentId, caption, real: true, by }, photos);
        return asked.documentId;
      });
    const reelId = await upload(clip!, 'Laying a new floor');
    // A clip ffmpeg cannot read keeps no poster: the page paints a dark card for it.
    const darkId = await upload(new TextEncoder().encode('not a clip'), 'Plastering a ceiling');

    const view = await page(token);
    const base = `${API}${path('view', token)}`;
    expect(view.workGallery).toEqual([
      {
        url: `${base}/work/${reelId}`,
        media: 'video',
        caption: 'Laying a new floor',
        real: true,
        posterUrl: expect.stringMatching(new RegExp(`^${base}/images/${reelId}/[a-f0-9]{64}\\.webp$`)),
        previewUrl: `${base}/work/${reelId}/preview`,
      },
      { url: `${base}/work/${darkId}`, media: 'video', caption: 'Plastering a ceiling', real: true },
    ]);
    const poster = await routes(new Request(view.workGallery![0]!.posterUrl!));
    expect(poster.status).toBe(200);
    expect(poster.headers.get('content-type')).toBe('image/webp');
    expect(poster.headers.get('cache-control')).toBe(PAGE_IMAGE_CACHE_CONTROL);
    expect(Buffer.from(new Uint8Array(await poster.arrayBuffer()).subarray(8, 12)).toString('latin1')).toBe(
      'WEBP',
    );
    // The preview is a signed read of the clip's own copy; a video with none is not served one.
    const preview = await routes(new Request(view.workGallery![0]!.previewUrl!));
    expect(preview.status).toBe(302);
    expect(preview.headers.get('location')).toContain(`${API}/object-reads/`);
    expect((await routes(new Request(`${base}/work/${darkId}/preview`))).status).toBe(404);
  });

  it('shows the business’s team on the price card in its order, hidden while empty, and never across businesses', async () => {
    const photos = memoryObjectStore({ durability: 'stored' });
    routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents,
      photos,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      onError: (error) => errors.push(error),
    });
    const { token } = await quoted();
    // Nobody on the team: the page carries no strip at all.
    expect((await page(token)).team).toBeUndefined();

    /** Upload an invented person's photo and add them, as the desk does. */
    const add = (
      business: typeof seeded.first,
      firstName: string,
      role: string,
      bytes: Uint8Array = new TextEncoder().encode(`a portrait of ${firstName}`),
    ) =>
      withBusiness(t.db, business, async (scope) => {
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const asked = await prepareTeamPhoto(
          scope,
          { contentType: 'image/jpeg', byteLength: bytes.byteLength, sha256, by: systemActor('test') },
          photos,
        );
        await photos.receive(asked.url.split('/').at(-1)!, bytes, 'image/jpeg');
        await confirmTeamMember(
          scope,
          { documentId: asked.documentId, firstName, role, by: systemActor('test') },
          photos,
        );
        return asked.documentId;
      });
    const ada = await add(seeded.first, 'Ada', 'Carpentry');
    const bo = await add(seeded.first, 'Bo', 'Plastering');
    const cy = await add(seeded.first, 'Cy', 'Runs the desk');
    const photoAddress = (id: string) => `${path('view', token)}/team/${id}`;
    const shown = await page(token);
    expect(shown.team).toEqual([
      { firstName: 'Ada', role: 'Carpentry', photoUrl: `${API}${photoAddress(ada)}` },
      { firstName: 'Bo', role: 'Plastering', photoUrl: `${API}${photoAddress(bo)}` },
      { firstName: 'Cy', role: 'Runs the desk', photoUrl: `${API}${photoAddress(cy)}` },
    ]);
    // A person carries a name, a role and a photo, and nothing else: no rating, no job count, no check.
    expect(Object.keys(shown.team![0]!).sort()).toEqual(['firstName', 'photoUrl', 'role']);
    // The photo is served through the link's own address, never a bucket's.
    const redirected = await get(photoAddress(bo));
    expect(redirected.status).toBe(302);
    const read = new URL(redirected.headers.get('location')!);
    const granted = await photos.readGranted(read.pathname.split('/').at(-1)!);
    expect(granted && new TextDecoder().decode(granted.bytes)).toBe('a portrait of Bo');
    expect((await get(`${path('view', token)}/team/${randomUUID()}`)).status).toBe(404);

    // A face the encoder can read is shown as its small copy, at a cacheable address of its own.
    const di = await add(seeded.first, 'Di', 'Electrics', await samplePhoto(1200, 1200));
    const face = (await page(token)).team!.find((member) => member.firstName === 'Di')!;
    expect(face.photoUrl).toMatch(
      new RegExp(`^${API}${path('view', token)}/images/${di}/[a-f0-9]{64}\\.webp$`),
    );
    const copy = await routes(new Request(face.photoUrl));
    expect(copy.status).toBe(200);
    expect(copy.headers.get('content-type')).toBe('image/webp');
    expect(copy.headers.get('cache-control')).toBe(PAGE_IMAGE_CACHE_CONTROL);

    // Reordered and renamed, the order is the business's; one left out is gone from the card.
    await withBusiness(t.db, seeded.first, (scope) =>
      arrangeTeam(scope, {
        members: [
          { documentId: cy, firstName: 'Cy', role: 'Office' },
          { documentId: ada, firstName: 'Ada', role: 'Carpentry' },
        ],
        by: systemActor('test'),
      }),
    );
    expect((await page(token)).team?.map((member) => `${member.firstName}:${member.role}`)).toEqual([
      'Cy:Office',
      'Ada:Carpentry',
    ]);
    expect((await get(photoAddress(bo))).status).toBe(404);
    // Off the team, the copy of a face is no longer served either.
    expect((await routes(new Request(face.photoUrl))).status).toBe(404);
    // A person comes in only by upload: naming one not on the team is refused.
    await expect(
      withBusiness(t.db, seeded.first, (scope) =>
        arrangeTeam(scope, {
          members: [{ documentId: bo, firstName: 'Bo', role: 'Plastering' }],
          by: systemActor('test'),
        }),
      ),
    ).rejects.toBeInstanceOf(TeamError);

    // The other business sees none of it: its own link carries no team, its own team cannot name
    // this business's photo, and this business's photo is not served through its link.
    const theirs = await seedQuoteFixture(t.db, seeded.second, {
      handyman: await seedFixtureHandyman(t.db, seeded.second, 'Pat Placeholder', NOW),
    });
    expect((await page(theirs.token)).team).toBeUndefined();
    expect((await get(`${path('view', theirs.token)}/team/${ada}`)).status).toBe(404);
    await expect(
      withBusiness(t.db, seeded.second, (scope) =>
        arrangeTeam(scope, {
          members: [{ documentId: ada, firstName: 'Ada', role: 'Carpentry' }],
          by: systemActor('test'),
        }),
      ),
    ).rejects.toBeInstanceOf(TeamError);
    const dee = await add(seeded.second, 'Dee', 'Tiling');
    expect((await page(theirs.token)).team?.map((member) => member.firstName)).toEqual(['Dee']);
    expect((await page(token)).team?.map((member) => member.firstName)).toEqual(['Cy', 'Ada']);
    expect((await get(`${path('view', token)}/team/${dee}`)).status).toBe(404);

    // Everyone removed: the strip is hidden again.
    await withBusiness(t.db, seeded.first, (scope) =>
      arrangeTeam(scope, { members: [], by: systemActor('test') }),
    );
    expect((await page(token)).team).toBeUndefined();
  });

  it('carries the business’s Wistia videos with a poster, Wistia’s swatch where it set none', async () => {
    const { token } = await quoted();
    expect((await page(token)).videos).toBeUndefined();
    const testimonial = {
      wistiaId: 'tst0video1',
      aspect: 1.3333333333333333,
      posterUrl:
        'https://embed-ssl.wistia.com/deliveries/0000000000000000000000000000poster.jpg?image_crop_resized=1280x720',
      previewUrl: 'https://embed-ssl.wistia.com/deliveries/000000000000000000000000000000000preview.mp4',
      caption: 'A customer on their new kitchen',
    };
    const floor = { wistiaId: 'flr0video2', aspect: 1, caption: 'A floor brought back to life' };
    await withBusiness(t.db, seeded.first, (scope) =>
      setQuoteVideos(scope, [testimonial, floor], systemActor('test')),
    );
    expect((await page(token)).videos).toEqual([
      testimonial,
      { ...floor, posterUrl: 'https://fast.wistia.com/embed/medias/flr0video2/swatch' },
    ]);
    // A poster from anywhere but Wistia, or a media id that is not one, is refused.
    for (const bad of [
      { ...floor, posterUrl: 'https://images.example.invalid/still.jpg' },
      { ...floor, wistiaId: 'not an id' },
      { ...floor, aspect: 0 },
    ])
      await expect(
        withBusiness(t.db, seeded.first, (scope) => setQuoteVideos(scope, [bad], systemActor('test'))),
      ).rejects.toThrow();
    // Cleared, and the other business never carried them.
    const theirs = await seedQuoteFixture(t.db, seeded.second, {
      handyman: await seedFixtureHandyman(t.db, seeded.second, 'Pat Placeholder', NOW),
    });
    expect((await page(theirs.token)).videos).toBeUndefined();
    await withBusiness(t.db, seeded.first, (scope) => setQuoteVideos(scope, [], systemActor('test')));
    expect((await page(token)).videos).toBeUndefined();
  });

  it('shows the approved quote to whoever holds the link, and reading it starts no clock', async () => {
    const { token } = await quoted();
    const view = await page(token);
    expect(view).toMatchObject({
      state: 'open',
      business: { name: 'Handy Services', vatNumber: 'GB000000009', whatsapp: seeded.first.businessPhone },
      customerFirstName: 'Test',
      // The assigned handyman, by his first name.
      handymanName: 'Sam',
      jobTitle: 'Fix the tap and put up shelves',
      priceLockedUntil: null,
      checkout: null,
      booking: null,
    });
    expect(view.quote).toMatchObject({
      headline: 'Taps Fixed, Shelves Up',
      bullets: ['Fixed price — no surprises', 'Photo report on completion', 'Full cleanup included'],
      totalPence: 19_900,
      // VAT on every line: a sixth of the price.
      vatPence: 3_316,
      // All £11 of materials and 30% of £188 of labour, to the pound.
      deposit: { duePence: 6_700, balancePence: 13_200 },
      // 3% off for paying it all now.
      payInFull: { duePence: 19_303, discountPence: 597 },
      estimatedMinutes: 180,
    });
    expect(view.quote?.lines).toEqual([
      {
        key: 'line_1',
        answer: null,
        description: 'Fix the dripping kitchen tap',
        pricePence: 9_300,
        includesMaterials: true,
        notIncluded: [],
        category: 'plumbing_minor',
        // An engine draft words no steps: the page shows none rather than invent them.
        steps: [],
        assumptions: [],
        // The material by name and quantity, and the customer's charge for materials: never its cost.
        materials: [{ name: '35mm ceramic tap cartridge', quantity: 1 }],
        materialsPence: 1_100,
      },
      {
        key: 'line_2',
        answer: null,
        description: 'Put up three shelves',
        pricePence: 11_100,
        includesMaterials: false,
        notIncluded: [],
        category: 'shelving',
        steps: [],
        assumptions: [],
        materials: [],
        materialsPence: 0,
      },
    ]);
    // Nothing of the price list's inside reaches the page: no cost, code, supplier or receipt.
    const raw = await (await get(path('view', token))).text();
    expect(raw).not.toMatch(/unitCost|skuCode|skuId|receipt|supplier|TAP-|labourPence/i);
    // An engine draft has no explanation and offers no date tiers; its lines wait for the customer's answers.
    expect(view.quote).toMatchObject({ explanation: null, answerable: true, dateTiers: [] });
    // His working days from tomorrow for four weeks: a three-hour job takes a morning or an afternoon.
    expect(view.dates).toHaveLength(20);
    expect(view.dates[0]).toEqual({ day: WED, slots: ['am', 'pm'] });
    expect(view.dates.map((d) => d.day)).not.toContain('2026-10-10');

    expect((await page(token)).priceLockedUntil).toBeNull();
    const response = await get(path('view', token));
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBe(WEB);
  });

  it('states no guarantee period but the Handy Guarantee’s 12 months, on a draft stored when the engine offered 90 days', async () => {
    const { token, versionId } = await quoted();
    // The engine's words as a draft kept them while its approved claims still offered a 90-day
    // workmanship guarantee: the record as it may stand in a live database.
    await withBusiness(t.db, seeded.first, (scope) =>
      setTestQuoteMessaging(scope, versionId, {
        contextualMessage:
          'We’ll sort the tap and the shelves in one visit, backed by our 90-day workmanship guarantee.',
        valueBullets: [
          'Fixed price — no surprises',
          '90-day workmanship guarantee',
          'Photo report on completion',
        ],
      }),
    );
    expect((await page(token)).quote).toMatchObject({
      headline: 'Taps Fixed, Shelves Up',
      message: null,
      bullets: ['Fixed price — no surprises', 'Photo report on completion'],
    });
  });

  it('opens nothing for a token that is not this quote’s: unknown, malformed, or another business’s', async () => {
    await quoted();
    for (const token of [
      newQuoteLinkToken(seeded.first.businessId),
      'not-a-token',
      seeded.first.quoteLinkToken,
    ]) {
      for (const response of [
        await get(path('view', token)),
        await post(path('open', token)),
        await post(path('checkout', token), DEPOSIT),
        await get(quoteLinkPath(token)),
        await get(`${quoteLinkPath(token)}/preview.png`),
      ])
        expect(response.status, token).toBe(404);
    }
    expect((await get('/public/v1/quotes')).status).toBe(404);
    expect((await post(path('view', newQuoteLinkToken(seeded.first.businessId)))).status).toBe(405);
  });

  it('shows each line’s steps from the approved version only, as the quote agent drafted them', async () => {
    const steps = [
      'Protect the area: dust sheet down under the sink before any work starts',
      'Isolate water: turn off the supply at the valve under the sink',
      'Fit new cartridge: swap the worn cartridge for a new one',
      'Test and tidy: check for drips and clear away',
    ];
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
    const choice = { explanation: 'The tap, the shelves and the door', now: NOW, steps };
    // A draft nobody has approved shows the customer nothing, its steps included.
    const draft = await seedQuoteFixture(t.db, seeded.first, { handyman, choice, heldForBen: true });
    expect((await page(draft.token)).quote).toBeNull();
    const { token } = await seedQuoteFixture(t.db, seeded.first, { handyman, choice });
    const lines = (await page(token)).quote!.lines;
    expect(lines.map((line) => [line.key, line.steps])).toEqual([
      ['line_1', steps],
      ['line_2', []],
      ['line_3', []],
    ]);
  });

  it('says so when there is no approved quote to show', async () => {
    const { token } = await quoted({ heldForBen: true });
    expect(await page(token, 'open')).toMatchObject({
      state: 'unavailable',
      quote: null,
      dates: [],
      priceLockedUntil: null,
    });
    const refused = await post(path('checkout', token), DEPOSIT);
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'quote_changed' }]);
    // The link still leads to the page, which says what there is to say.
    const link = await get(quoteLinkPath(token));
    expect([link.status, link.headers.get('location')]).toEqual([302, `${WEB}/quote/${token}`]);
  });

  it('is mounted on the app apart from the signed-in routes, and only when the app is given a provider', async () => {
    const { token } = await quoted();
    const auth = { db: t.db, provider: null, clerkWebhookSigningSecret: null, now: () => NOW };
    const quotePage = {
      payments,
      documents,
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
    };
    const mounted = await createApp({ auth, quotePage }).request(`${API}${path('view', token)}`);
    expect(mounted.status).toBe(200);
    expect(QuotePageView.parse(await mounted.json()).state).toBe('open');
    expect((await createApp({ auth, quotePage }).request(`${API}${quoteLinkPath(token)}`)).status).toBe(200);
    expect((await createApp({ auth }).request(`${API}${path('view', token)}`)).status).toBe(404);
    // The routes behind a login are still behind it.
    expect((await createApp({ auth, quotePage }).request(`${API}/v1/me`)).status).toBe(401);
  });
});

describe('the price lock', () => {
  it('runs from the customer’s first open, and a lapsed quote shows as expired with nothing to book', async () => {
    const { token } = await quoted();
    // £204 is under £250: held for two days.
    expect((await page(token, 'open')).priceLockedUntil).toBe(hoursOn(48).toISOString());
    now = hoursOn(30);
    expect(await page(token, 'open')).toMatchObject({
      state: 'open',
      priceLockedUntil: hoursOn(48).toISOString(),
    });

    now = hoursOn(48);
    const lapsed = await page(token, 'open');
    expect(lapsed).toMatchObject({ state: 'expired', dates: [], checkout: null });
    // It still shows what the price was.
    expect(lapsed.quote?.totalPence).toBe(19_900);
    const refused = await post(path('checkout', token), { ...DEPOSIT, day: '2026-10-09' });
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'quote_expired' }]);
    expect(
      await t.admin(
        `select 1 from checkouts c join quote_links l on l.token = $1 join quotes q on q.id = l.quote_id where c.job_id = q.job_id`,
        [token],
      ),
    ).toEqual([]);
  });

  it('lets the customer refresh a lapsed quote once: five per cent more, held again from then', async () => {
    const { token, jobId } = await quoted();
    // Not before it has lapsed.
    await page(token, 'open');
    const early = await post(path('refresh', token));
    expect([early.status, await early.json()]).toEqual([409, { error: 'quote_changed' }]);

    now = hoursOn(49);
    expect(await page(token)).toMatchObject({ state: 'expired', canRefresh: true });
    const refreshed = await page(token, 'refresh');
    // The refreshed price is what the customer is looking at: its lock starts now.
    expect(refreshed).toMatchObject({
      state: 'open',
      canRefresh: false,
      priceLockedUntil: hoursOn(49 + 48).toISOString(),
      quote: { totalPence: 21_500, deposit: { duePence: 7_200, balancePence: 14_300 } },
    });
    expect(refreshed.dates.length).toBeGreaterThan(0);
    expect(
      await one(
        `select v.reissue_kind, e.actor from quote_versions v join quotes q on q.id = v.quote_id
         join events e on e.subject_id = v.id and e.type = 'quote.version_reissued' where q.job_id = $1`,
        [jobId],
      ),
    ).toEqual({ reissue_kind: 'uplift', actor: `party:${seeded.first.parties.customer}` });

    // Lapsed again, the page has no second refresh: the renewal is the desk's to give.
    now = hoursOn(49 + 48);
    expect(await page(token)).toMatchObject({ state: 'expired', canRefresh: false });
    const again = await post(path('refresh', token));
    expect([again.status, await again.json()]).toEqual([409, { error: 'quote_changed' }]);
    expect((await page(token)).quote?.totalPence).toBe(21_500);
  });

  // Intent: payment needs a full postcode, and without one nothing is asked of the provider.
  it('refuses payment without a full postcode before asking the provider or keeping a slot', async () => {
    const { token, jobId } = await quoted();
    await givePostcodeOnly(t.db, seeded.first, jobId, 'NG1');
    const refused = await post(path('checkout', token), DEPOSIT);
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'service_address_required' }]);
    expect(
      await t.admin(`select 1 from checkouts where business_id=$1 and job_id=$2`, [
        seeded.first.businessId,
        jobId,
      ]),
    ).toEqual([]);
    expect(
      await t.admin(`select 1 from bookings where business_id=$1 and job_id=$2`, [
        seeded.first.businessId,
        jobId,
      ]),
    ).toEqual([]);
  });

  const ADDRESS = { line1: '7 Fiction Row', line2: 'Flat 2', town: 'Nottingham', postcode: 'ng1 1aa' };

  it('takes the service address on the page, records it on the property with its event, then lets them pay', async () => {
    const { token, jobId } = await quoted();
    await givePostcodeOnly(t.db, seeded.first, jobId, 'NG1');
    // With no full postcode held, the page says the address is needed before paying.
    expect((await page(token, 'open')).serviceAddress).toEqual({ needed: true, postcode: null });

    const saved = await post(path('serviceAddress', token), ADDRESS);
    expect(saved.status).toBe(200);
    const view = QuotePageView.parse(await saved.json());
    expect(view.serviceAddress).toEqual({ needed: false, postcode: 'NG1 1AA' });
    expect(JSON.stringify(view)).not.toContain('Fiction Row');

    const [property] = await t.admin<{ address: unknown; postcode: string }>(
      `select p.address, p.postcode from jobs j join properties p on p.business_id = j.business_id and p.id = j.property_id
       where j.business_id = $1 and j.id = $2`,
      [seeded.first.businessId, jobId],
    );
    expect(property).toEqual({
      address: { line1: '7 Fiction Row', line2: 'Flat 2', town: 'Nottingham' },
      postcode: 'NG1 1AA',
    });
    const recorded = await t.admin<{ type: string; payload: unknown; actor: string }>(
      `select type, payload, actor from events where business_id = $1 and job_id = $2
       and type in ('property.address_recorded', 'property.created', 'job.enquiry_projected') and actor like 'party:%'
       order by seq`,
      [seeded.first.businessId, jobId],
    );
    // The fuller postcode is another property, so the job moves to it: events with no address in them.
    const party = `party:${seeded.first.parties.customer}`;
    expect(recorded).toEqual([
      { type: 'property.created', payload: {}, actor: party },
      { type: 'job.enquiry_projected', payload: { scopeVersion: 1 }, actor: party },
    ]);

    // The same address again is the same address: nothing new is recorded.
    const again = await post(path('serviceAddress', token), { ...ADDRESS, postcode: 'NG11AA' });
    expect(again.status).toBe(200);
    expect(
      await t.admin(
        `select 1 from events where business_id = $1 and job_id = $2 and actor like 'party:%'
         and (type like 'property.%' or type = 'job.enquiry_projected')`,
        [seeded.first.businessId, jobId],
      ),
    ).toHaveLength(2);

    const started = await checkout(token, DEPOSIT);
    expect(started.payUrl).toBeTruthy();
  });

  it('refuses an address that is not a full postcode, outside the quote, or on a closed quote', async () => {
    const { token, jobId } = await quoted();
    await givePostcodeOnly(t.db, seeded.first, jobId, 'NG1 1AA');
    await page(token, 'open');
    for (const body of [
      { ...ADDRESS, postcode: 'NG1' },
      { ...ADDRESS, line1: '  ' },
      { ...ADDRESS, town: undefined },
      { ...ADDRESS, county: 'Nottinghamshire' },
    ]) {
      const refused = await post(path('serviceAddress', token), body);
      expect([refused.status, await refused.json()]).toEqual([422, { error: 'invalid' }]);
    }
    const outside = await post(path('serviceAddress', token), { ...ADDRESS, postcode: 'NG7 2RD' });
    expect([outside.status, await outside.json()]).toEqual([409, { error: 'address_outside_quote' }]);
    // A different door in the same area is still the area the quote was priced for.
    expect((await post(path('serviceAddress', token), { ...ADDRESS, postcode: 'NG1 5DT' })).status).toBe(200);
    expect((await page(token)).serviceAddress).toEqual({ needed: false, postcode: 'NG1 5DT' });
    // Once one is on record, another is the desk's to change, not the page's.
    const other = await post(path('serviceAddress', token), { ...ADDRESS, line1: '9 Other Row' });
    expect([other.status, await other.json()]).toEqual([409, { error: 'address_on_record' }]);
    expect(
      await t.admin(
        `select 1 from events where business_id = $1 and job_id = $2 and type like 'property.%' and actor like 'party:%'`,
        [seeded.first.businessId, jobId],
      ),
    ).toHaveLength(1);

    // A lapsed price takes no address, and a paid job keeps the one it has.
    const lapsed = await quoted();
    await givePostcodeOnly(t.db, seeded.first, lapsed.jobId, 'NG1 1AA');
    await page(lapsed.token, 'open');
    now = hoursOn(49);
    const expired = await post(path('serviceAddress', lapsed.token), ADDRESS);
    expect([expired.status, await expired.json()]).toEqual([409, { error: 'quote_expired' }]);
    now = NOW;

    const paid = await quoted();
    const started = await checkout(paid.token, DEPOSIT);
    payments.settlePayment(referenceOf(started.payUrl), minutesOn(1));
    expect((await webhook(referenceOf(started.payUrl))).status).toBe(200);
    const closed = await post(path('serviceAddress', paid.token), ADDRESS);
    expect([closed.status, await closed.json()]).toEqual([409, { error: 'address_on_record' }]);
    expect((await post(path('serviceAddress', 'nonsense-token'), ADDRESS)).status).toBe(404);
  });

  it('shows the reissued price once the desk has been asked, held again from the next open', async () => {
    const { token, versionId } = await quoted();
    await page(token, 'open');
    now = hoursOn(49);
    expect((await page(token)).state).toBe('expired');
    await reissueQuote(t.db, seeded.first, { versionId, by: agentActor('desk') }, now);

    const reissued = await page(token);
    expect(reissued).toMatchObject({ state: 'open', priceLockedUntil: null });
    // Five per cent more, up to the pound: £215, and the deposit follows.
    expect(reissued.quote).toMatchObject({
      totalPence: 21_500,
      deposit: { duePence: 7_200, balancePence: 14_300 },
    });
    expect(reissued.quote?.lines.map((l) => l.pricePence).reduce((a, b) => a + b, 0)).toBe(21_500);
    expect((await page(token, 'open')).priceLockedUntil).toBe(hoursOn(49 + 48).toISOString());
  });
});

describe('book and pay in one step', () => {
  it('holds the date and starts one payment for the deposit', async () => {
    const { handyman, token, jobId } = await quoted();
    const started = await checkout(token, DEPOSIT);
    expect(started).toEqual({
      payUrl: expect.stringMatching(/^https:\/\/pay\.example\.invalid\/fake_pay_\d+$/) as string,
      amountPence: 6_700,
      // Twenty minutes to pay.
      holdExpiresAt: minutesOn(20).toISOString(),
    });
    const asked = await payments.getPayment(referenceOf(started.payUrl));
    // The provider takes it only while the price is held.
    // The provider takes it only while the date is held for it: its window.
    expect(asked).toMatchObject({ status: 'pending', amountPence: 6_700, expiresAt: minutesOn(20) });

    expect(
      await one(
        `select status, slot, days::text[] as days, minutes, held_by from bookings where job_id = $1`,
        [jobId],
      ),
    ).toEqual({
      status: 'held',
      slot: 'am',
      days: [WED],
      // Three hours of work, and 30 minutes for a trip for the tap's cartridge.
      minutes: 210,
      // The customer did it, through their link.
      held_by: `party:${seeded.first.parties.customer}`,
    });
    expect(
      await one(
        `select status, payment_option, amount_pence, provider, provider_reference from checkouts where job_id = $1`,
        [jobId],
      ),
    ).toEqual({
      status: 'open',
      payment_option: 'deposit_then_balance',
      amount_pence: 6_700,
      provider: 'fake',
      provider_reference: referenceOf(started.payUrl),
    });
    // Nothing is owed, invoiced or posted until the money arrives, and the job has not moved.
    expect(await t.admin(`select 1 from invoices where job_id = $1`, [jobId])).toEqual([]);
    expect(await one(`select stage from jobs where id = $1`, [jobId])).toEqual({ stage: 'quoted' });
    // Pressing pay opened the quote, if nothing else had.
    expect((await page(token)).priceLockedUntil).toBe(hoursOn(48).toISOString());

    // The page shows the payment in progress, and nothing else to choose: what it is for is the
    // quote at its own price, since it offers no tiers.
    const waiting = await page(token);
    expect(waiting.checkout).toEqual({
      ...started,
      day: WED,
      slot: 'am',
      paymentOption: 'deposit_then_balance',
      // The fixture's total sits £4 over a £50 step, so the payment is the £5 step under it.
      price: { tier: null, label: null, discountPence: 0, stepPence: 500 },
    });
    expect(waiting.dates).toEqual([]);
    // Once the window has passed, the page offers the dates again, at the price still held.
    now = minutesOn(20);
    const after = await page(token);
    expect(after).toMatchObject({ checkout: null, priceLockedUntil: hoursOn(48).toISOString() });
    expect(after.dates[0]).toEqual({ day: WED, slots: ['am', 'pm'] });
    now = NOW;

    // Another customer of the same handyman no longer sees that morning.
    const other = await seedQuoteFixture(t.db, seeded.first, { handyman });
    expect((await page(other.token)).dates[0]).toEqual({ day: WED, slots: ['pm'] });
    const taken = await post(path('checkout', other.token), DEPOSIT);
    expect([taken.status, await taken.json()]).toEqual([409, { error: 'slot_unavailable' }]);
  });

  it('is the same payment when pressed twice, and takes no other date or way to pay while it is in progress', async () => {
    const { token, jobId } = await quoted();
    const first = await checkout(token, DEPOSIT);
    expect(await checkout(token, DEPOSIT)).toEqual(first);
    expect(await t.admin(`select 1 from checkouts where job_id = $1`, [jobId])).toHaveLength(1);
    expect(await t.admin(`select 1 from bookings where job_id = $1`, [jobId])).toHaveLength(1);

    // They try to change their mind: Thursday afternoon, and all of it now.
    now = minutesOn(3);
    for (const choice of [
      { day: THU, slot: 'pm' as const, paymentOption: 'pay_in_full' as const },
      { ...DEPOSIT, paymentOption: 'pay_in_full' as const },
    ]) {
      const refused = await post(path('checkout', token), choice);
      expect([refused.status, await refused.json()]).toEqual([409, { error: 'payment_in_progress' }]);
    }
    // The same choice again, late in the window, is the same payment: its date is held no longer.
    now = minutesOn(15);
    expect(await checkout(token, DEPOSIT)).toEqual(first);
    expect(await one(`select hold_expires_at from bookings where job_id = $1`, [jobId])).toEqual({
      hold_expires_at: new Date(first.holdExpiresAt),
    });
    // Nothing moved: the first payment and its morning stand.
    expect(await payments.getPayment(referenceOf(first.payUrl))).toMatchObject({ status: 'pending' });
    expect(
      await t.admin(`select status, first_day::text as first_day from bookings where job_id = $1`, [jobId]),
    ).toEqual([{ status: 'held', first_day: WED }]);
    expect(await t.admin(`select status from checkouts where job_id = $1`, [jobId])).toEqual([
      { status: 'open' },
    ]);

    // The provider refuses it: the payment has ended, and they can choose again.
    payments.failPayment(referenceOf(first.payUrl));
    expect(await (await webhook(referenceOf(first.payUrl))).json()).toEqual({ ok: true, outcome: 'failed' });
    const second = await checkout(token, { day: THU, slot: 'pm', paymentOption: 'pay_in_full' });
    expect(second).toMatchObject({ amountPence: 19_303, holdExpiresAt: minutesOn(35).toISOString() });
    expect(second.payUrl).not.toBe(first.payUrl);
  });

  // Intent: a customer who leaves the card page without paying returns to their quote told nothing
  // was taken. The page reads `?paid=1` as a payment to confirm, so leaving goes to `?paid=0`.
  it('sends a customer who leaves the card page back to the quote as not paid, and one who pays as paid', async () => {
    const { token } = await quoted();
    const asked: Parameters<PaymentProvider['requestPayment']>[0][] = [];
    routes = createQuotePageRoutes({
      db: t.db,
      payments: {
        ...payments,
        requestPayment: (request) => {
          asked.push(request);
          return payments.requestPayment(request);
        },
      },
      documents,
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
      now: () => now,
    });
    await checkout(token, DEPOSIT);
    expect(asked.map(({ returnUrl, cancelUrl }) => ({ returnUrl, cancelUrl }))).toEqual([
      { returnUrl: `${WEB}/quote/${token}?paid=1`, cancelUrl: `${WEB}/quote/${token}?paid=0` },
    ]);
  });

  it('lets the customer cancel a payment in progress, and choose again at the price still held', async () => {
    const { token, jobId } = await quoted();
    const first = await checkout(token, DEPOSIT);
    now = minutesOn(5);
    const cancelled = await page(token, 'cancel');
    expect(cancelled).toMatchObject({
      state: 'open',
      checkout: null,
      priceLockedUntil: hoursOn(48).toISOString(),
    });
    // The provider withdrew it before anything else changed.
    expect(await payments.getPayment(referenceOf(first.payUrl))).toMatchObject({ status: 'cancelled' });
    expect(await one(`select status from checkouts where job_id = $1`, [jobId])).toEqual({
      status: 'abandoned',
    });

    const second = await checkout(token, { day: THU, slot: 'pm', paymentOption: 'pay_in_full' });
    expect(second).toMatchObject({ amountPence: 19_303 });
    expect((await page(token)).quote?.totalPence).toBe(19_900);
  });

  it('gives the same date a full window again when it is chosen after a cancel', async () => {
    const { token, jobId } = await quoted();
    await checkout(token, DEPOSIT);
    now = minutesOn(15);
    await page(token, 'cancel');
    expect(await one(`select status, released_reason from bookings where job_id = $1`, [jobId])).toEqual({
      status: 'released',
      released_reason: 'replaced',
    });

    // The same morning again: held afresh for the whole window from this press, not the five minutes left.
    const again = await checkout(token, { ...DEPOSIT, paymentOption: 'pay_in_full' });
    expect(again.holdExpiresAt).toBe(minutesOn(35).toISOString());
    expect(await payments.getPayment(referenceOf(again.payUrl))).toMatchObject({ expiresAt: minutesOn(35) });
    expect(await t.admin(`select status from bookings where job_id = $1 order by held_at`, [jobId])).toEqual([
      { status: 'released' },
      { status: 'held' },
    ]);
  });

  it('leaves a payment the provider has already taken to settle when the customer cancels', async () => {
    const { token, jobId } = await quoted();
    const started = await checkout(token, DEPOSIT);
    payments.settlePayment(referenceOf(started.payUrl), minutesOn(1));
    now = minutesOn(2);
    expect((await page(token, 'cancel')).checkout).toMatchObject({ payUrl: started.payUrl });
    expect(await one(`select status from checkouts where job_id = $1`, [jobId])).toEqual({ status: 'open' });
    expect(await (await webhook(referenceOf(started.payUrl))).json()).toEqual({
      ok: true,
      outcome: 'booked',
    });
  });

  it('keeps the window for as long as the provider’s shortest session, never beyond the price lock', async () => {
    const { token, jobId } = await quoted();
    const stripeLike = createFakePaymentProvider({ now: () => now, minSessionMinutes: 30 });
    const longer = createQuotePageRoutes({
      db: t.db,
      payments: stripeLike,
      documents,
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
      now: () => now,
    });
    const asked = await longer(
      new Request(`${API}${path('checkout', token)}`, {
        method: 'POST',
        body: JSON.stringify(DEPOSIT),
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(QuoteCheckoutStarted.parse(await asked.json()).holdExpiresAt).toBe(minutesOn(30).toISOString());
    expect(await one(`select hold_expires_at from bookings where job_id = $1`, [jobId])).toEqual({
      hold_expires_at: minutesOn(30),
    });

    // Ten minutes before the lock lapses, the window is those ten minutes.
    const late = await quoted();
    await page(late.token, 'open');
    now = minutesOn(-10, hoursOn(48));
    const near = await longer(
      new Request(`${API}${path('checkout', late.token)}`, {
        method: 'POST',
        body: JSON.stringify({ ...DEPOSIT, day: '2026-10-09' }),
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(QuoteCheckoutStarted.parse(await near.json()).holdExpiresAt).toBe(hoursOn(48).toISOString());
  });

  it('refuses Stripe checkout when the remaining price lock cannot fit its minimum session', async () => {
    const { token, jobId } = await quoted();
    await page(token, 'open');
    now = minutesOn(-10, hoursOn(48));
    let requested = false;
    const stripe = createQuotePageRoutes({
      db: t.db,
      payments: {
        ...payments,
        name: 'stripe',
        minSessionMinutes: 31,
        requestPayment: async (request) => {
          requested = true;
          return payments.requestPayment(request);
        },
      },
      documents,
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
      now: () => now,
    });
    const response = await stripe(
      new Request(`${API}${path('checkout', token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...DEPOSIT, day: '2026-10-09' }),
      }),
    );
    expect([response.status, await response.json()]).toEqual([409, { error: 'quote_expired' }]);
    expect(requested).toBe(false);
    expect(await one('select count(*)::int as count from checkouts where job_id = $1', [jobId])).toEqual({
      count: 0,
    });
    expect(await one('select count(*)::int as count from bookings where job_id = $1', [jobId])).toEqual({
      count: 0,
    });
  });

  it('gives a press after a failed request to the provider a full window, not what was left of the first', async () => {
    const { token, jobId } = await quoted();
    const stripeLike = createFakePaymentProvider({ now: () => now, minSessionMinutes: 30 });
    let refuseOnce = true;
    const flaky = createQuotePageRoutes({
      db: t.db,
      payments: {
        ...stripeLike,
        requestPayment: (request) => {
          if (!refuseOnce) return stripeLike.requestPayment(request);
          refuseOnce = false;
          return Promise.reject(new Error('the provider did not answer'));
        },
      },
      documents,
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
      now: () => now,
      onError: () => {},
    });
    const press = () =>
      flaky(
        new Request(`${API}${path('checkout', token)}`, {
          method: 'POST',
          body: JSON.stringify(DEPOSIT),
          headers: { 'content-type': 'application/json' },
        }),
      );
    expect((await press()).status).toBe(500);

    now = minutesOn(25);
    const again = QuoteCheckoutStarted.parse(await (await press()).json());
    expect(again.holdExpiresAt).toBe(minutesOn(55).toISOString());
    expect(await stripeLike.getPayment(referenceOf(again.payUrl))).toMatchObject({
      expiresAt: minutesOn(55),
    });
    expect(await t.admin(`select status, hold_expires_at from bookings where job_id = $1`, [jobId])).toEqual([
      { status: 'held', hold_expires_at: minutesOn(55) },
    ]);
    expect(
      await t.admin(`select status, expires_at from checkouts where job_id = $1 order by created_at`, [
        jobId,
      ]),
    ).toEqual([
      { status: 'abandoned', expires_at: minutesOn(30) },
      { status: 'open', expires_at: minutesOn(55) },
    ]);
  });

  // HAO-1774 part effect-keys: the payment is keyed before the provider is asked, so a press whose
  // answer was lost asks again under the same key and gets the same payment, and the provider's notice
  // settles that key even though its reference was never saved against it.
  it('keys the payment before the provider is asked, so a lost answer is the same payment and its notice settles it', async () => {
    const { token, jobId } = await quoted();
    let lost: string | null = null;
    const lossy = createQuotePageRoutes({
      db: t.db,
      payments: {
        ...payments,
        requestPayment: async (request) => {
          const made = await payments.requestPayment(request);
          if (lost) return made;
          lost = made.reference;
          throw new Error('the answer was lost on the way back');
        },
      },
      documents,
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
      now: () => now,
      onError: () => {},
    });
    const press = () =>
      lossy(
        new Request(`${API}${path('checkout', token)}`, {
          method: 'POST',
          body: JSON.stringify(DEPOSIT),
          headers: { 'content-type': 'application/json' },
        }),
      );
    expect((await press()).status).toBe(500);
    const { id: checkoutId } = (await one<{ id: string }>(`select id from checkouts where job_id = $1`, [
      jobId,
    ]))!;
    const effect = () =>
      one(
        `select state, subject_ref, amount_pence, provider_reference from effect_intents where effect_key = $1`,
        [`charge:payable:${checkoutId}`],
      );
    expect(await effect()).toEqual({
      state: 'submitted_unknown',
      subject_ref: `checkout:${checkoutId}`,
      amount_pence: 6_700,
      provider_reference: null,
    });

    // Pressed again at once, on the same checkout: the provider hands back the payment it made.
    const again = QuoteCheckoutStarted.parse(await (await press()).json());
    const reference = referenceOf(again.payUrl);
    expect(reference).toBe(lost);
    expect(await t.admin(`select id, provider_reference from checkouts where job_id = $1`, [jobId])).toEqual([
      { id: checkoutId, provider_reference: reference },
    ]);

    payments.settlePayment(reference, minutesOn(3));
    expect(await (await webhook(reference)).json()).toEqual({ ok: true, outcome: 'booked' });
    expect(await effect()).toMatchObject({ state: 'confirmed', provider_reference: reference });
  });

  it('refuses a request that is not one: the wrong shape, the wrong type, too big, a day he does not work', async () => {
    const { token } = await quoted();
    const send = async (body: unknown, headers?: Record<string, string>) => {
      const response = await post(path('checkout', token), body, headers);
      return [response.status, await response.json()];
    };
    expect(await send({ ...DEPOSIT, pricePence: 100 })).toEqual([422, { error: 'invalid' }]);
    expect(await send({ ...DEPOSIT, slot: 'evening' })).toEqual([409, { error: 'slot_unavailable' }]);
    expect(await send({ ...DEPOSIT, day: '7 Oct' })).toEqual([422, { error: 'invalid' }]);
    expect(await send('{not json')).toEqual([400, { error: 'invalid' }]);
    expect(await send(DEPOSIT, { 'content-type': 'text/plain' })).toEqual([
      415,
      { error: 'unsupported_media_type' },
    ]);
    expect(await send({ ...DEPOSIT, padding: 'x'.repeat(2000) })).toEqual([413, { error: 'too_large' }]);
    // A Saturday, a day already gone, and a whole day for a job that takes a morning.
    for (const choice of [{ day: '2026-10-10' }, { day: '2026-10-05' }, { slot: 'full_day' as const }])
      expect(await send({ ...DEPOSIT, ...choice })).toEqual([409, { error: 'slot_unavailable' }]);
    expect((await page(token)).checkout).toBeNull();
  });
});

describe('the payment provider’s webhook', () => {
  it('proves itself before anything is read, and accepts nothing with no secret set', async () => {
    const { token, jobId } = await quoted();
    const started = await checkout(token, DEPOSIT);
    const reference = referenceOf(started.payUrl);
    payments.settlePayment(reference, minutesOn(4));
    now = minutesOn(5);

    expect((await webhook(reference, { secret: null })).status).toBe(403);
    expect((await webhook(reference, { secret: 'whsec_somebody_elses' })).status).toBe(403);
    expect((await webhook(reference, { tamper: (body) => body.replace('6700', '1') })).status).toBe(403);
    // The second business has no secret: its address accepts nothing, signed or not.
    const unset = await webhook(reference, { businessId: seeded.second.businessId });
    expect([unset.status, await unset.json()]).toEqual([503, { error: 'webhook_not_configured' }]);
    // A delivery signed more than five minutes ago is a replay.
    const stale = payments.webhookFor(reference, SECRET, minutesOn(-10));
    const replayed = await routes(
      new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
        method: 'POST',
        body: stale.rawBody,
        headers: { [PAYMENT_SIGNATURE_HEADER]: stale.signature },
      }),
    );
    expect(replayed.status).toBe(403);
    expect((await get(`/webhooks/payments/${seeded.first.businessId}`)).status).toBe(405);

    // None of that touched the books.
    expect(await t.admin(`select 1 from invoices where job_id = $1`, [jobId])).toEqual([]);
    expect(await one(`select status from checkouts where job_id = $1`, [jobId])).toEqual({ status: 'open' });
  });

  it.each([false, true])(
    'retains payment but withholds stale acceptance after withdrawal (reviewed=%s)',
    async (reviewed) => {
      const { token, jobId, versionId } = await quoted();
      const refunds = vi.spyOn(payments, 'refundPayment');
      const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
      await withBusiness(t.db, seeded.first, (scope) =>
        linkConversationJob(scope, { conversationId: seeded.first.conversationId, jobId, by: TEST }),
      );
      // Attribute Ben's pending withdrawal explicitly despite other live fixture jobs.
      const previousControl = await withBusiness(
        t.db,
        seeded.first,
        async (scope) => (await conversationOf(scope, seeded.first.parties.customer))!.control,
      );
      await withBusiness(t.db, seeded.first, (scope) =>
        setConversationControl(scope, {
          conversationId: seeded.first.conversationId,
          control: 'human',
          by: TEST,
        }),
      );
      const inbound = await receiveMessage(
        t.db,
        seeded.first,
        {
          channel: 'whatsapp',
          from: seeded.first.customerPhone,
          to: seeded.first.businessPhone,
          body: 'Please withdraw all the work',
          providerMessageId: randomUUID(),
        },
        { now: () => minutesOn(1) },
      );
      if (inbound.outcome !== 'recorded') throw new Error(inbound.outcome);
      await withBusiness(t.db, seeded.first, (scope) =>
        attributeTurnToJob(scope, { turnId: inbound.turnId, jobId, by: TEST }),
      );
      await withBusiness(t.db, seeded.first, (scope) =>
        setConversationControl(scope, {
          conversationId: seeded.first.conversationId,
          control: previousControl,
          by: systemActor('test'),
        }),
      );
      if (reviewed)
        await withBusiness(t.db, seeded.first, (scope) =>
          reviewQuoteScope(scope, { jobId, turnId: inbound.turnId, by: TEST }),
        );
      payments.settlePayment(reference, minutesOn(4));
      now = minutesOn(5);
      expect(await (await webhook(reference)).json()).toEqual({ ok: true, outcome: 'unallocated' });
      expect(await (await webhook(reference)).json()).toEqual({ ok: true, outcome: 'already_settled' });
      expect(await ledger(jobId, 'unallocated_receipts')).toBe(6700);
      expect(await t.admin('select id from invoices where job_id=$1', [jobId])).toEqual([]);
      expect(await one('select stage from jobs where id=$1', [jobId])).toEqual({ stage: 'quoted' });
      expect(await one('select status from bookings where job_id=$1', [jobId])).toEqual({ status: 'held' });
      const recovery = await t.admin<{ context: unknown }>(
        'select context from exceptions where job_id=$1 and kind=$2',
        [jobId, 'unallocated_payment'],
      );
      expect(recovery).toHaveLength(1);
      expect(recovery[0]!.context).toMatchObject({
        amountPence: 6700,
        quoteVersionId: versionId,
        needsScopeReview: true,
      });
      expect(await t.admin('select kind from ledger_entries where job_id=$1', [jobId])).toEqual([
        { kind: 'unallocated_receipt' },
      ]);
      expect(refunds).not.toHaveBeenCalled();
      refunds.mockRestore();
      expect((await payments.getPayment(reference))?.status).toBe('succeeded');
      expect(errors).toEqual([]);
    },
  );

  it('preserves genuinely completed booking receipts after later correction', async () => {
    const { token, jobId } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.settlePayment(reference, minutesOn(1));
    now = minutesOn(2);
    expect(await (await webhook(reference)).json()).toEqual({ ok: true, outcome: 'booked' });
    const booking = await one('select * from bookings where job_id=$1', [jobId]);
    const invoice = await one('select * from invoices where job_id=$1', [jobId]);
    await withBusiness(t.db, seeded.first, (scope) =>
      linkConversationJob(scope, { conversationId: seeded.first.conversationId, jobId, by: TEST }),
    );
    await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: seeded.first.customerPhone,
        to: seeded.first.businessPhone,
        body: 'Actually there are two blinds, not one',
        providerMessageId: randomUUID(),
      },
      { now: () => minutesOn(3) },
    );
    now = minutesOn(4);
    expect(await (await webhook(reference)).json()).toEqual({ ok: true, outcome: 'already_settled' });
    expect(await one('select * from bookings where job_id=$1', [jobId])).toEqual(booking);
    expect(await one('select * from invoices where job_id=$1', [jobId])).toEqual(invoice);
    expect(await ledger(jobId, 'unallocated_receipts')).toBe(0);
  });

  // Intent: the captain chose to record the payment provider's fees through the ledger.
  it('books the provider’s fee once, with the payment, however many times the webhook is told', async () => {
    const { token } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.settlePayment(reference, minutesOn(1));
    payments.setFee(reference, 29);
    now = minutesOn(2);
    const fee = `select coalesce(sum(case when direction = 'debit' then amount_pence else 0 end), 0)::int as pence,
        count(distinct e.id)::int as entries
      from ledger_postings p join ledger_entries e on e.business_id = p.business_id and e.id = p.entry_id
      where e.kind = 'provider_fee' and p.account = 'payment_fees' and p.business_id = $1`;
    const before = await one<{ pence: number; entries: number }>(fee, [seeded.first.businessId]);
    expect(await (await webhook(reference)).json()).toEqual({ ok: true, outcome: 'booked' });
    await webhook(reference);
    const after = await one<{ pence: number; entries: number }>(fee, [seeded.first.businessId]);
    expect([after!.pence - before!.pence, after!.entries - before!.entries]).toEqual([29, 1]);
  });

  // Intent: the captain chose Stripe notifications so a fee that appears after the payment succeeded is booked.
  it('books a fee that appears after the payment succeeded, once, however many times the notice arrives', async () => {
    const { token } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.settlePayment(reference, minutesOn(1));
    now = minutesOn(2);
    const fees = `select count(distinct e.id)::int as entries, coalesce(sum(case when p.direction = 'debit' then p.amount_pence else 0 end), 0)::int as pence
      from ledger_postings p join ledger_entries e on e.business_id = p.business_id and e.id = p.entry_id
      where e.kind = 'provider_fee' and p.account = 'payment_fees' and p.business_id = $1`;
    const before = (await one<{ entries: number; pence: number }>(fees, [seeded.first.businessId]))!;
    // The payment succeeds with no fee yet: it books, and no fee row exists.
    expect(await (await webhook(reference)).json()).toEqual({ ok: true, outcome: 'booked' });
    const none = (await one<{ entries: number }>(fees, [seeded.first.businessId]))!;
    expect(none.entries).toBe(before.entries);
    const notice = () => {
      const delivery = payments.feeWebhookFor(reference, SECRET, now);
      return routes(
        new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
          method: 'POST',
          body: delivery.rawBody,
          headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
        }),
      );
    };
    // The notice before Stripe has the fee books nothing and asks to be delivered again.
    const early = await notice();
    expect([early.status, await early.json()]).toEqual([
      503,
      { error: 'fee_not_ready', outcome: 'fee_not_ready' },
    ]);
    payments.setFee(reference, 37);
    expect(await (await notice()).json()).toEqual({ ok: true, outcome: 'fee_recorded' });
    expect(await (await notice()).json()).toEqual({ ok: true, outcome: 'nothing_to_do' });
    // A late repeat of the payment's success is the same fee, not another.
    await webhook(reference);
    const after = (await one<{ entries: number; pence: number }>(fees, [seeded.first.businessId]))!;
    expect([after.entries - before.entries, after.pence - before.pence]).toEqual([1, 37]);
  });

  // Intent: a fee heard before a landlord plan's charge stores its reference is asked for again, and booked once the plan settles.
  it('asks Stripe to deliver a plan charge’s fee notice again until the plan settles, then books it once', async () => {
    const business = { businessId: seeded.first.businessId };
    const at = minutesOn(0);
    const { chargeId, pence } = await withBusiness(t.db, business, async (scope) => {
      const writing = { by: TEST, createdFrom: 'staff' as const };
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Example',
        phone: '+447700900321',
        kind: 'landlord',
      });
      const home = await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '3 Test Road, Beeston, NG9 2AB',
        tenants: [],
      });
      const { planId } = await startPlan(scope, {
        landlordId: landlord.landlordId,
        agreementVersion: LANDLORD_AGREEMENT.version,
        propertyIds: [home.propertyId],
        by: TEST,
        now: at,
        agreement: { version: LANDLORD_AGREEMENT.version, approvedOn: '2026-01-01' },
      });
      const [charge] = await planCharges(scope, planId);
      return { chargeId: charge!.id, pence: charge!.pence };
    });
    const lone = await payments.requestPayment({
      idempotencyKey: 'plan-charge-before-settlement',
      amountPence: pence,
      currency: 'GBP',
      jobId: randomUUID(),
      businessId: business.businessId,
    });
    payments.settlePayment(lone.reference, minutesOn(1));
    payments.setFee(lone.reference, 43);
    now = minutesOn(2);
    const send = () => {
      const delivery = payments.feeWebhookFor(lone.reference, SECRET, now);
      return routes(
        new Request(`${API}/webhooks/payments/${business.businessId}`, {
          method: 'POST',
          body: delivery.rawBody,
          headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
        }),
      );
    };
    const count = `select count(*)::int as entries from ledger_entries where kind = 'provider_fee' and business_id = $1`;
    const before = (await one<{ entries: number }>(count, [business.businessId]))!.entries;
    const early = await send();
    expect([early.status, await early.json()]).toEqual([
      503,
      { error: 'fee_payment_not_stored', outcome: 'fee_not_ready' },
    ]);
    expect((await one<{ entries: number }>(count, [business.businessId]))!.entries).toBe(before);
    expect(
      await withBusiness(t.db, business, (scope) =>
        settleCharge(scope, {
          chargeId,
          provider: payments.name,
          reference: lone.reference,
          pence,
          at: minutesOn(1),
        }),
      ),
    ).toBe('paid');
    const late = await send();
    expect([late.status, await late.json()]).toEqual([200, { ok: true, outcome: 'fee_recorded' }]);
    const repeat = await send();
    expect([repeat.status, await repeat.json()]).toEqual([200, { ok: true, outcome: 'nothing_to_do' }]);
    expect((await one<{ entries: number }>(count, [business.businessId]))!.entries).toBe(before + 1);
  });

  // Intent: a fee of nothing is a ready fee, so the provider is not asked to deliver its notice again.
  it('acknowledges a fee of nothing without a posting or a retry', async () => {
    const { token } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.settlePayment(reference, minutesOn(1));
    payments.setFee(reference, 0);
    now = minutesOn(2);
    const delivery = payments.feeWebhookFor(reference, SECRET, now);
    const answered = await routes(
      new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
        method: 'POST',
        body: delivery.rawBody,
        headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
      }),
    );
    expect([answered.status, await answered.json()]).toEqual([200, { ok: true, outcome: 'nothing_to_do' }]);
    const posted = await one<{ entries: number }>(
      `select count(*)::int as entries from events where idempotency_key = $1 and business_id = $2`,
      [`ledger.entry_posted:provider_fee:${payments.name}:${reference}`, seeded.first.businessId],
    );
    expect(posted!.entries).toBe(0);
  });

  // Intent: a fee is dated by the provider's balance transaction, so delivery order never moves it to another month.
  it('books a fee on the provider’s date whichever of the success and the fee notice arrives first', async () => {
    const monthEnd = new Date('2026-10-31T23:40:00Z');
    const bookedOn = async (order: 'success-first' | 'notice-first') => {
      now = minutesOn(0);
      const { token } = await quoted();
      const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
      payments.settlePayment(reference, minutesOn(1));
      payments.setFee(reference, 41, monthEnd);
      const feeEntries = async () =>
        (await one<{ entries: number }>(
          `select count(*)::int as entries from events where idempotency_key = $1 and business_id = $2`,
          [`ledger.entry_posted:provider_fee:${payments.name}:${reference}`, seeded.first.businessId],
        ))!.entries;
      const succeed = async () => {
        now = new Date('2026-11-03T09:00:00Z');
        expect((await webhook(reference)).status).toBe(200);
      };
      const notify = async () => {
        // Signed at the route's own clock, inside its five-minute window.
        now = new Date('2026-11-04T09:00:00Z');
        const delivery = payments.feeWebhookFor(reference, SECRET, now);
        const answered = await routes(
          new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
            method: 'POST',
            body: delivery.rawBody,
            headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
          }),
        );
        expect(answered.status).toBe(200);
      };
      if (order === 'success-first') {
        await succeed();
        expect(await feeEntries()).toBe(1);
        await notify();
      } else {
        await notify();
        expect(await feeEntries()).toBe(1);
        await succeed();
      }
      expect(await feeEntries()).toBe(1);
      const [row] = await t.admin(
        `select l.occurred_at from ledger_entries l join events e on e.business_id = l.business_id and e.subject_id = l.id
         where e.idempotency_key = $1`,
        [`ledger.entry_posted:provider_fee:${payments.name}:${reference}`],
      );
      return (row as { occurred_at: Date }).occurred_at.toISOString();
    };
    expect(await bookedOn('success-first')).toBe(monthEnd.toISOString());
    expect(await bookedOn('notice-first')).toBe(monthEnd.toISOString());
  });

  // Intent: the captain chose to record fees, and a failed fee lookup must not cost the customer their booking.
  it('books the deposit when the fee lookup fails, and books the fee once on the redelivery', async () => {
    const { token, jobId } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.settlePayment(reference, minutesOn(1));
    payments.setFee(reference, 31);
    now = minutesOn(2);
    const fees = `select count(distinct e.id)::int as entries
      from ledger_postings p join ledger_entries e on e.business_id = p.business_id and e.id = p.entry_id
      where e.kind = 'provider_fee' and p.account = 'payment_fees' and p.business_id = $1`;
    const before = (await one<{ entries: number }>(fees, [seeded.first.businessId]))!.entries;
    const lookup = payments.getPayment.bind(payments);
    let bookedWhenAsked: unknown = null;
    payments.getPayment = async () => {
      // A deposit books on the signed event alone: the provider is asked for its fee only afterwards.
      bookedWhenAsked = await one(`select status from bookings where job_id = $1`, [jobId]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw new Error('provider unavailable');
    };
    let failed: Response;
    try {
      failed = await webhook(reference);
    } finally {
      payments.getPayment = lookup;
    }
    expect(bookedWhenAsked).toEqual({ status: 'confirmed' });
    expect([failed.status, ((await failed.json()) as { outcome: string }).outcome]).toEqual([503, 'booked']);
    expect(await one('select 1 as one from bookings where job_id=$1', [jobId])).toEqual({ one: 1 });
    expect((await one<{ entries: number }>(fees, [seeded.first.businessId]))!.entries).toBe(before);
    expect((await webhook(reference)).status).toBe(200);
    expect((await one<{ entries: number }>(fees, [seeded.first.businessId]))!.entries).toBe(before + 1);
  });

  it('settles the deposit: the invoice, the ledger postings, the booked date, the job moved on', async () => {
    const { token, jobId } = await quoted();
    const started = await checkout(token, DEPOSIT);
    const reference = referenceOf(started.payUrl);
    const paidAt = minutesOn(4);
    payments.settlePayment(reference, paidAt);
    now = minutesOn(5);

    const response = await webhook(reference);
    expect([response.status, await response.json()]).toEqual([200, { ok: true, outcome: 'booked' }]);

    expect(
      await one(
        `select status, payment_option, total_gross_pence, vat_pence, due_on_acceptance_pence, issued_at from invoices where job_id = $1`,
        [jobId],
      ),
    ).toEqual({
      status: 'open',
      payment_option: 'deposit_then_balance',
      total_gross_pence: 19_900,
      vat_pence: 3_316,
      due_on_acceptance_pence: 6_700,
      issued_at: paidAt,
    });
    expect(
      await one(
        `select kind, amount_pence, tax_point::text, vat_pence, provider, provider_reference from payments where job_id = $1`,
        [jobId],
      ),
    ).toEqual({
      kind: 'deposit',
      amount_pence: 6_700,
      // The receipt is the tax point.
      tax_point: '2026-10-06',
      vat_pence: 1_116,
      provider: 'fake',
      provider_reference: reference,
    });
    // The one ledger: the money at the provider, the VAT in it owed, the rest income.
    expect(await ledger(jobId, 'provider_clearing')).toBe(6_700);
    expect(await ledger(jobId, 'vat_control')).toBe(1_116);
    expect(await ledger(jobId, 'sales')).toBe(5_584);
    expect(await one(`select status, days::text[] as days from bookings where job_id = $1`, [jobId])).toEqual(
      {
        status: 'confirmed',
        days: [WED],
      },
    );
    expect(await one(`select status from checkouts where job_id = $1`, [jobId])).toEqual({ status: 'paid' });
    expect(await one(`select stage from jobs where id = $1`, [jobId])).toEqual({ stage: 'scheduled' });
    const moved = await one(
      `select actor, payload from events where type = 'job.stage_changed' and subject_id = $1`,
      [jobId],
    );
    // The move was made through the one stage writer, on the evidence of the payment.
    expect(moved).toEqual({
      actor: 'system:payment-provider',
      payload: {
        from: 'quoted',
        to: 'scheduled',
        evidence: expect.stringMatching(/^payment\.received:[0-9a-f-]{36}$/),
      },
    });

    // The customer's page: accepted, with the date and what is left to pay.
    // Trust is absent until a later test sets it: this database is shared by the file.
    const accepted = await page(token);
    expect(accepted).toMatchObject({
      state: 'accepted',
      checkout: null,
      booking: { days: [WED], slot: 'am', paidPence: 6_700, balancePence: 13_200 },
      quote: { totalPence: 19_900 },
      visit: 'booked',
      photos: [],
    });
    expect(accepted.trust).toBeUndefined();
    expect(accepted.bookAgainPath).toBeUndefined();
    // Accepted, it takes no second payment.
    const again = await post(path('checkout', token), { ...DEPOSIT, day: THU });
    expect([again.status, await again.json()]).toEqual([409, { error: 'already_accepted' }]);
  });

  it('links the balance invoice once the work is finished, and serves its PDF to that link alone', async () => {
    const { token, jobId } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.settlePayment(reference, minutesOn(2));
    now = minutesOn(3);
    expect(await (await webhook(reference)).json()).toEqual({ ok: true, outcome: 'booked' });
    expect(await page(token)).toMatchObject({ booking: { invoiceUrl: null } });

    await withBusiness(t.db, seeded.first, async (scope) => {
      await addCompletionPhoto(scope, jobId);
      await addValidatedCompletion(scope, jobId);
    });
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId, by: TEST },
      { provider: payments, pdf: { documents, publicBaseUrl: API }, deliver: async () => {}, at: now },
    );
    const shown = await page(token);
    expect(shown.booking?.invoiceUrl).toBe(presented.invoiceUrl);
    expect(shown.visit).toBe('done');
    expect(shown.handymanName).toBeTruthy();
    const repeatLink = new URL(shown.bookAgainPath!);
    expect(repeatLink.host).toBe('wa.me');
    expect(repeatLink.pathname).toBe('/' + seeded.first.businessPhone.replace(/\D/g, ''));
    expect(repeatLink.searchParams.get('text')).toBe(
      `Book again with ${shown.handymanName} (job ${jobId}) - what I need doing: `,
    );
    expect(shown.photos).toEqual([{ label: 'Finished work' }]);
    expect(shown.booking?.balancePayUrl).toBe(presented.payUrl);
    expect(presented.invoiceUrl.startsWith(`${API}/public/v1/invoices/`)).toBe(true);

    const served = await routes(new Request(presented.invoiceUrl));
    expect([served.status, served.headers.get('content-type')]).toEqual([200, 'application/pdf']);
    expect(Buffer.from(await served.arrayBuffer()).equals(Buffer.from(presented.pdf))).toBe(true);

    // A guessed token, or another business's, opens nothing.
    const pdfToken = decodeURIComponent(
      presented.invoiceUrl.slice(API.length).match(/invoices\/(.+)\.pdf$/)![1]!,
    );
    const guessed = pdfToken.slice(0, 22) + 'A'.repeat(22);
    expect((await get(invoicePdfPath(guessed))).status).toBe(404);
    expect((await get(invoicePdfPath('not-a-token'))).status).toBe(404);

    const balanceReference = referenceOf(presented.payUrl!);
    const failedBody = JSON.stringify({
      id: `evt_failed_${balanceReference}`,
      type: 'payment.failed',
      reference: balanceReference,
      amountPence: (await payments.getPayment(balanceReference))!.amountPence,
      occurredAt: now.toISOString(),
    });
    const failed = { rawBody: failedBody, signature: signFakeWebhook(SECRET, failedBody, now) };
    const deliverFailure = () =>
      routes(
        new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
          method: 'POST',
          body: failed.rawBody,
          headers: { [PAYMENT_SIGNATURE_HEADER]: failed.signature },
        }),
      );
    expect((await deliverFailure()).status).toBe(200);
    expect(await exceptionsOf(jobId)).toMatchObject([{ kind: 'payment_failed', stage: 'balance' }]);
    // The link was keyed as the invoice's one payable before it was put up, and outlives a payment that
    // failed on it: only a payment settles it (HAO-1774 part effect-keys).
    const balancePayable = () =>
      one(
        `select state, subject_ref from effect_intents where operation = 'hosted_payment' and provider_reference = $1`,
        [balanceReference],
      );
    expect(await balancePayable()).toEqual({
      state: 'submitted_unknown',
      subject_ref: `invoice:${presented.invoiceId}`,
    });
    payments.settlePayment(balanceReference, now);
    expect(
      (await webhook(balanceReference, { businessId: seeded.second.businessId, secret: SECRET })).status,
    ).toBe(503);
    expect(await (await webhook(balanceReference)).json()).toEqual({ ok: true, outcome: 'recorded' });
    expect(await (await webhook(balanceReference)).json()).toEqual({ ok: true, outcome: 'recorded' });
    expect(await balancePayable()).toMatchObject({ state: 'confirmed' });
    expect(
      await one(`select count(*)::int as count from payments where job_id = $1 and provider_reference = $2`, [
        jobId,
        balanceReference,
      ]),
    ).toEqual({ count: 1 });
    expect((await page(token)).booking?.balancePence).toBe(0);
    expect((await deliverFailure()).status).toBe(200);
    expect((await exceptionsOf(jobId)).filter((item) => item.kind === 'payment_failed')).toEqual([]);
    await Promise.all([deliverFailure(), webhook(balanceReference)]);
    expect((await exceptionsOf(jobId)).filter((item) => item.kind === 'payment_failed')).toEqual([]);
  });

  it('offers Book again only once the job is done, and through the web form when there is no WhatsApp', async () => {
    const { token, jobId } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.settlePayment(reference, minutesOn(2));
    now = minutesOn(3);
    await webhook(reference);
    // His last tap says complete, but the job is not done: its handyman cannot be asked for again yet.
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.update(schema.jobs).set({ progressStep: 'complete' }).where(eq(schema.jobs.id, jobId));
      await appendEvent(scope, {
        type: 'job.progress_reported',
        actor: TEST,
        subjectId: jobId,
        payload: { step: 'complete' },
        idempotencyKey: `test:progress:${jobId}:complete`,
        jobId,
      });
    });
    const finishing = await page(token);
    expect(finishing.visit).toBe('done');
    expect(finishing.bookAgainPath).toBeUndefined();

    await withBusiness(t.db, seeded.first, async (scope) => {
      await addCompletionPhoto(scope, jobId);
      await addValidatedCompletion(scope, jobId);
    });
    await completeJob(
      t.db,
      seeded.first,
      { jobId, by: TEST },
      { provider: payments, pdf: { documents, publicBaseUrl: API }, deliver: async () => {}, at: now },
    );
    await withBusiness(t.db, seeded.first, (scope) =>
      retireSenderIdentity(scope, { channel: 'whatsapp', by: TEST }),
    );
    try {
      expect((await page(token)).bookAgainPath).toBe(`/enquire/${seeded.first.businessId}?again=${jobId}`);
    } finally {
      await withBusiness(t.db, seeded.first, (scope) =>
        registerSenderIdentity(scope, {
          channel: 'whatsapp',
          address: seeded.first.businessPhone,
          label: 'WhatsApp',
          by: TEST,
        }),
      );
    }
  });

  it('changes nothing when the provider delivers the same payment again', async () => {
    const { token, jobId } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.settlePayment(reference, minutesOn(2));
    now = minutesOn(3);
    expect(await (await webhook(reference)).json()).toEqual({ ok: true, outcome: 'booked' });
    const before = await t.admin(`select count(*)::int as n from events where job_id = $1`, [jobId]);

    now = minutesOn(4);
    const second = await webhook(reference);
    expect([second.status, await second.json()]).toEqual([200, { ok: true, outcome: 'already_settled' }]);
    expect(await t.admin(`select count(*)::int as n from events where job_id = $1`, [jobId])).toEqual(before);
    expect(await t.admin(`select 1 from payments where job_id = $1`, [jobId])).toHaveLength(1);
    expect(await t.admin(`select 1 from invoices where job_id = $1`, [jobId])).toHaveLength(1);
    expect(await ledger(jobId, 'provider_clearing')).toBe(6_700);
  });

  it('takes it all at once for the discount, and the invoice is paid', async () => {
    const { token, jobId } = await quoted();
    const started = await checkout(token, { day: THU, slot: 'pm', paymentOption: 'pay_in_full' });
    expect(started.amountPence).toBe(19_303);
    payments.settlePayment(referenceOf(started.payUrl), minutesOn(1));
    now = minutesOn(2);
    expect(await (await webhook(referenceOf(started.payUrl))).json()).toEqual({
      ok: true,
      outcome: 'booked',
    });
    expect(
      await one(`select status, total_gross_pence, discount_pence from invoices where job_id = $1`, [jobId]),
    ).toEqual({
      status: 'paid',
      total_gross_pence: 19_303,
      discount_pence: 597,
    });
    expect(await ledger(jobId, 'provider_clearing')).toBe(19_303);
    expect(await page(token)).toMatchObject({
      state: 'accepted',
      booking: { days: [THU], slot: 'pm', paidPence: 19_303, balancePence: 0 },
    });
  });

  it('keeps the money and says the date was lost when a late payment finds the day taken', async () => {
    const { token, jobId, handyman } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    // The hold runs out, and another customer takes the morning and pays.
    now = minutesOn(21);
    const other = await seedQuoteFixture(t.db, seeded.first, { handyman });
    const quick = referenceOf((await checkout(other.token, DEPOSIT)).payUrl);
    payments.settlePayment(quick, minutesOn(22));
    now = minutesOn(23);
    expect(await (await webhook(quick)).json()).toEqual({ ok: true, outcome: 'booked' });

    // Then news of the first customer's payment, made just inside its window, lands after all.
    payments.settlePayment(reference, minutesOn(19.5));
    now = minutesOn(25);
    const late = await webhook(reference);
    expect([late.status, await late.json()]).toEqual([200, { ok: true, outcome: 'paid_without_date' }]);
    // The money is in the books and the job is accepted, with no date: a person arranges one.
    expect(await ledger(jobId, 'provider_clearing')).toBe(6_700);
    expect(await one(`select stage from jobs where id = $1`, [jobId])).toEqual({ stage: 'accepted' });
    expect(await one(`select status, released_reason from bookings where job_id = $1`, [jobId])).toEqual({
      status: 'released',
      released_reason: 'slot_taken',
    });
    expect(await page(token)).toMatchObject({
      state: 'accepted',
      booking: { days: [], slot: null, paidPence: 6_700, balancePence: 13_200 },
    });
    expect(await one(`select status from bookings where job_id = $1`, [other.jobId])).toEqual({
      status: 'confirmed',
    });
    // Paid with no date: it is on the desk's list until someone arranges one.
    expect(await exceptionsOf(jobId)).toMatchObject([
      { kind: 'paid_without_date', since: minutesOn(19.5).toISOString() },
    ]);
    expect(await exceptionsOf(other.jobId)).toEqual([]);
  });

  // The approved plan for quotes to send themselves (December 2026): where no day is free, the sweep
  // tells the customer and re-reads the diaries, so a paid customer's page records it too.
  it('records that a paid customer with no day has none free, for the sweep to tell them', async () => {
    const { token, jobId, handyman, versionId } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    now = minutesOn(21);
    const other = await seedQuoteFixture(t.db, seeded.first, { handyman });
    const quick = referenceOf((await checkout(other.token, DEPOSIT)).payUrl);
    payments.settlePayment(quick, minutesOn(22));
    now = minutesOn(23);
    await webhook(quick);
    payments.settlePayment(reference, minutesOn(19.5));
    now = minutesOn(25);
    await webhook(reference);
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (const dayOfWeek of [0, 1, 2, 3, 4, 5, 6])
        await setStandingDay(
          scope,
          {
            partyId: handyman,
            dayOfWeek,
            startTime: '09:00',
            endTime: '18:00',
            isActive: false,
            by: systemActor('test'),
          },
          now,
        );
    });

    expect((await page(token)).dates).toEqual([]);
    expect(
      await t.admin(`select type from events where subject_id = $1 and type = 'quote.no_dates_found'`, [
        versionId,
      ]),
    ).toHaveLength(1);
    expect(await withBusiness(t.db, seeded.first, (scope) => dayOnOffer(scope, jobId, versionId, now))).toBe(
      false,
    );
  });

  // The approved card plan's chat change: a paid customer with no day picks one from their quote page.
  it('lets a paid customer with no day book another, at the price already paid', async () => {
    const { token, jobId, handyman } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    now = minutesOn(21);
    const other = await seedQuoteFixture(t.db, seeded.first, { handyman });
    const quick = referenceOf((await checkout(other.token, DEPOSIT)).payUrl);
    payments.settlePayment(quick, minutesOn(22));
    now = minutesOn(23);
    await webhook(quick);
    payments.settlePayment(reference, minutesOn(19.5));
    now = minutesOn(25);
    await webhook(reference);

    const offered = await page(token);
    expect(offered.pickDay).toBe(true);
    expect(offered.dates.find((date) => date.day === WED)?.slots ?? []).not.toContain('am');
    expect(offered.dates.find((date) => date.day === THU)?.slots).toContain('pm');

    const taken = await post(path('pickDay', token), { day: WED, slot: 'am' });
    expect([taken.status, await taken.json()]).toEqual([409, { error: 'slot_unavailable' }]);
    expect(await exceptionsOf(jobId)).toMatchObject([{ kind: 'paid_without_date' }]);

    const picked = await post(path('pickDay', token), { day: THU, slot: 'pm' });
    expect(picked.status).toBe(200);
    const view = QuotePageView.parse(await picked.json());
    expect(view).toMatchObject({
      state: 'accepted',
      booking: { days: [THU], slot: 'pm', paidPence: 6_700, balancePence: 13_200 },
    });
    expect(view.pickDay).toBeUndefined();
    expect(await ledger(jobId, 'provider_clearing')).toBe(6_700);
    expect(await one(`select stage from jobs where id = $1`, [jobId])).toEqual({ stage: 'scheduled' });
    expect(await exceptionsOf(jobId)).toEqual([]);
    expect(
      await one(
        `select count(*)::int as n from queue.jobs where type = 'handyman.notify' and payload->>'jobId' = $1 and payload->>'kind' = 'booked'`,
        [jobId],
      ),
    ).toEqual({ n: 1 });

    // The same press again answers the booking as it stands; another day is not this route's to move.
    expect((await post(path('pickDay', token), { day: THU, slot: 'pm' })).status).toBe(200);
    const moved = await post(path('pickDay', token), { day: THU, slot: 'am' });
    expect([moved.status, await moved.json()]).toEqual([409, { error: 'no_day_needed' }]);
    expect(
      await one(`select count(*)::int as n from bookings where job_id = $1 and status = 'confirmed'`, [
        jobId,
      ]),
    ).toEqual({ n: 1 });
  });

  it('books no day for a quote that has not been paid for', async () => {
    const { token, jobId } = await quoted();
    expect((await page(token, 'open')).pickDay).toBeUndefined();
    const refused = await post(path('pickDay', token), { day: THU, slot: 'pm' });
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'no_day_needed' }]);
    expect(await one(`select count(*)::int as n from bookings where job_id = $1`, [jobId])).toEqual({ n: 0 });
  });

  it('books a late payment all the same when nobody took the day', async () => {
    const { token, jobId } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.settlePayment(reference, minutesOn(19.5));
    now = minutesOn(41);
    expect(await (await webhook(reference)).json()).toEqual({ ok: true, outcome: 'booked' });
    expect(await one(`select stage from jobs where id = $1`, [jobId])).toEqual({ stage: 'scheduled' });
  });

  it('gives the date back when the payment fails, and the customer can try again', async () => {
    const { token, jobId } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.failPayment(reference);
    now = minutesOn(2);
    const failed = await webhook(reference);
    expect([failed.status, await failed.json()]).toEqual([200, { ok: true, outcome: 'failed' }]);
    expect(await (await webhook(reference)).json()).toEqual({ ok: true, outcome: 'nothing_to_do' });
    expect(await one(`select status, released_reason from bookings where job_id = $1`, [jobId])).toEqual({
      status: 'released',
      released_reason: 'payment_failed',
    });
    expect(await one(`select status from checkouts where job_id = $1`, [jobId])).toEqual({
      status: 'failed',
    });
    expect(await t.admin(`select 1 from invoices where job_id = $1`, [jobId])).toEqual([]);

    // WP9 (PRD 26): the failed payment is on Ben's queue, and a payment that then goes through clears it.
    expect(await exceptionsOf(jobId)).toMatchObject([{ kind: 'payment_failed', stage: 'deposit' }]);

    expect(await page(token)).toMatchObject({ state: 'open', checkout: null });
    const retry = await checkout(token, DEPOSIT);
    expect(referenceOf(retry.payUrl)).not.toBe(reference);
    payments.settlePayment(referenceOf(retry.payUrl), minutesOn(3));
    now = minutesOn(4);
    expect(await (await webhook(referenceOf(retry.payUrl))).json()).toMatchObject({ ok: true });
    expect((await exceptionsOf(jobId)).filter((item) => item.kind === 'payment_failed')).toEqual([]);
  });

  it('books nothing for a payment that lands after the price lock lapsed: the money is held for the desk', async () => {
    const { token, jobId } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    // The provider refuses it after the lock, as it was told to.
    expect(() => payments.settlePayment(reference, hoursOn(48))).toThrow(/expired/);

    // One that got through all the same.
    now = minutesOn(1, hoursOn(48));
    const late = await delivered(reference, 6_700, now);
    expect([late.status, await late.json()]).toEqual([200, { ok: true, outcome: 'unallocated' }]);
    expect(await one(`select status from checkouts where job_id = $1`, [jobId])).toEqual({
      status: 'expired',
    });
    expect(await one(`select status from bookings where job_id = $1`, [jobId])).toEqual({ status: 'held' });
    expect(await one(`select stage from jobs where id = $1`, [jobId])).toEqual({ stage: 'quoted' });
    expect(await t.admin(`select 1 from invoices where job_id = $1`, [jobId])).toEqual([]);
    expect(await ledger(jobId, 'unallocated_receipts')).toBe(6_700);
    expect(await ledger(jobId, 'sales')).toBe(0);
    expect(await exceptionsOf(jobId)).toMatchObject([{ kind: 'unallocated_payment' }]);
    expect(await page(token)).toMatchObject({ state: 'expired', booking: null });
  });

  it('books nothing for a payment on a quote Ben changed meanwhile: the money is held for the desk', async () => {
    const { token, jobId, versionId } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    await approveOrEditQuote(
      t.db,
      seeded.first,
      {
        versionId,
        byPartyId: seeded.first.parties.operator,
        edit: { lines: [{ lineKey: 'line_2', minutes: 105 }] },
      },
      minutesOn(2),
    );
    // The old price cannot be paid any more: closed, and withdrawn at the provider by the queue.
    expect(await queuedFor(jobId, 'superseded')).toContainEqual({ type: 'checkout.cancel_payment' });

    // The customer paid it before the withdrawal reached the provider.
    payments.settlePayment(reference, minutesOn(4));
    now = minutesOn(5);
    const paid = await webhook(reference);
    expect([paid.status, await paid.json()]).toEqual([200, { ok: true, outcome: 'unallocated' }]);
    expect(await one(`select status from bookings where job_id = $1`, [jobId])).toEqual({ status: 'held' });
    expect(await one(`select stage from jobs where id = $1`, [jobId])).toEqual({ stage: 'quoted' });
    expect(await t.admin(`select 1 from invoices where job_id = $1`, [jobId])).toEqual([]);
    expect(await ledger(jobId, 'unallocated_receipts')).toBe(6_700);
    const [held] = await exceptionsOf(jobId);
    expect(held).toMatchObject({
      kind: 'unallocated_payment',
      since: minutesOn(4).toISOString(),
    });
    // Told again, nothing more.
    const again = await webhook(reference);
    expect([again.status, await again.json()]).toEqual([200, { ok: true, outcome: 'already_settled' }]);
    expect(await ledger(jobId, 'unallocated_receipts')).toBe(6_700);
    // The page shows the changed quote, open to book at its own price.
    expect(await page(token)).toMatchObject({ state: 'open', checkout: null });
  });

  it('books a payment made before the handyman changed the quote at the price paid, and raises the difference', async () => {
    const { token, jobId, versionId } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.settlePayment(reference, minutesOn(1));
    // The edit is approved before the provider's news of the payment arrives.
    const edited = await approveOrEditQuote(
      t.db,
      seeded.first,
      {
        versionId,
        byPartyId: seeded.first.parties.operator,
        edit: { lines: [{ lineKey: 'line_2', minutes: 105 }] },
      },
      minutesOn(2),
    );
    expect(edited.status).toBe('approved');
    now = minutesOn(3);
    const paid = await webhook(reference);
    expect([paid.status, await paid.json()]).toEqual([200, { ok: true, outcome: 'booked' }]);

    // Booked on the version paid for, at its price: nothing is moved to the new one silently.
    expect(await one(`select quote_version_id from checkouts where job_id = $1`, [jobId])).toEqual({
      quote_version_id: versionId,
    });
    expect(await one(`select total_gross_pence from invoices where job_id = $1`, [jobId])).toEqual({
      total_gross_pence: 19_900,
    });
    expect(await ledger(jobId, 'unallocated_receipts')).toBe(0);
    expect(await one(`select stage from jobs where id = $1`, [jobId])).toEqual({ stage: 'scheduled' });
    expect(await page(token)).toMatchObject({ state: 'accepted', quote: { totalPence: 19_900 } });
    // The desk settles the difference with the customer.
    expect(await exceptionsOf(jobId)).toMatchObject([
      { kind: 'held', reason: 'paid_version_replaced', since: minutesOn(1).toISOString() },
    ]);
    // The handyman who holds the job agrees to what the customer paid for, not to the version that replaced it.
    expect(
      await t.admin(
        `select quote_version_id, revision from agreed_pay where job_id = $1 order by revision desc limit 1`,
        [jobId],
      ),
    ).toEqual([{ quote_version_id: versionId, revision: expect.any(Number) }]);
  });

  it('raises the difference when the handyman changes a quote already paid for, without the customer', async () => {
    const { token, jobId, versionId } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.settlePayment(reference, minutesOn(1));
    now = minutesOn(2);
    const paid = await webhook(reference);
    expect([paid.status, await paid.json()]).toEqual([200, { ok: true, outcome: 'booked' }]);
    expect(await exceptionsOf(jobId)).toEqual([]);

    const edited = await approveOrEditQuote(
      t.db,
      seeded.first,
      {
        versionId,
        byPartyId: seeded.first.parties.operator,
        edit: { lines: [{ lineKey: 'line_2', minutes: 105 }] },
      },
      minutesOn(3),
    );
    expect(edited.status).toBe('approved');
    expect(await exceptionsOf(jobId)).toMatchObject([
      { kind: 'held', reason: 'paid_version_replaced', since: minutesOn(1).toISOString() },
    ]);
  });

  it('never fails on a second payment for a job already paid: it is held for the desk', async () => {
    const { token, jobId, versionId } = await quoted();
    const first = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    // Paid with half a minute of its window to spare; the provider's news of it is slow.
    payments.settlePayment(first, minutesOn(19.5));

    // Meanwhile the window passes, and they choose another day and pay all of it.
    now = minutesOn(25);
    const second = referenceOf(
      (await checkout(token, { day: '2026-10-09', slot: 'pm', paymentOption: 'pay_in_full' })).payUrl,
    );
    payments.settlePayment(second, minutesOn(26));

    // The first payment was made while its checkout stood: it books, though its date was given up.
    now = minutesOn(27);
    const told = await webhook(first);
    expect([told.status, await told.json()]).toEqual([200, { ok: true, outcome: 'paid_without_date' }]);
    const again = await webhook(second);
    expect([again.status, await again.json()]).toEqual([200, { ok: true, outcome: 'unallocated' }]);
    expect(errors).toEqual([]);
    // The payment held for the desk agreed no pay: his one row is the first checkout's, on the figures
    // that checkout charged (£88 of labour at the quote's approved share), and the unallocated one moved nothing.
    expect(
      await t.admin(
        `select quote_version_id, revision, (labour_pence + route_band_pence + gift_pence)::int as total from agreed_pay where job_id = $1`,
        [jobId],
      ),
    ).toEqual([{ quote_version_id: versionId, revision: 1, total: 8_800 }]);
    expect(await ledger(jobId, 'provider_clearing')).toBe(6_700 + 19_303);
    expect(await ledger(jobId, 'unallocated_receipts')).toBe(19_303);
    expect(await one(`select status, total_gross_pence from invoices where job_id = $1`, [jobId])).toEqual({
      status: 'open',
      total_gross_pence: 19_900,
    });
    // Everything a person must settle with the customer is on the desk's list.
    expect((await exceptionsOf(jobId)).map((item) => item.kind).sort()).toEqual([
      'paid_without_date',
      'unallocated_payment',
    ]);
  });

  it('says so about a payment that is no checkout of the business the address names', async () => {
    const { token } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.settlePayment(reference, minutesOn(1));
    now = minutesOn(2);
    // The first business's payment, delivered to the second's address with the second's own secret.
    secrets.set(seeded.second.businessId, 'whsec_second_business_test_only');
    const elsewhere = await webhook(reference, {
      businessId: seeded.second.businessId,
      secret: 'whsec_second_business_test_only',
    });
    secrets.delete(seeded.second.businessId);
    expect([elsewhere.status, await elsewhere.json()]).toEqual([404, { error: 'unknown_payment' }]);
    expect(await t.admin(`select 1 from payments where provider_reference = $1`, [reference])).toEqual([]);
  });

  // Intent: a paid booking tells the customer its day, the window to expect and who is coming, on
  // WhatsApp while their 24-hour window is open.
  it('tells the customer the day, the arrival window and the handyman’s name once booked', async () => {
    const { token } = await quoted();
    const started = await checkout(token, DEPOSIT);
    const providers = texting;
    const telling = createQuotePageRoutes({
      db: t.db,
      payments,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      onError: (error) => errors.push(error),
      documents,
      notices: { providers },
    });
    const reference = referenceOf(started.payUrl);
    payments.settlePayment(reference, minutesOn(4));
    now = minutesOn(5);
    const deliver = () => {
      const delivery = payments.webhookFor(reference, SECRET, now);
      return telling(
        new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
          method: 'POST',
          body: delivery.rawBody,
          headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
        }),
      );
    };
    expect(await (await deliver()).json()).toEqual({ ok: true, outcome: 'booked' });
    expect(providers.messaging.sent).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        to: seeded.first.customerPhone,
        body: "Hi Test, you're booked with Sam on Wednesday 7 October 2026, arriving between 9am and 1pm. We'll message you when he sets off.",
      }),
    ]);
    // The same payment again books nothing new and sends nothing again.
    expect(await (await deliver()).json()).toEqual({ ok: true, outcome: 'already_settled' });
    expect(providers.messaging.sent).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  // Intent: a confirmation that did not go after the payment is not lost, and goes once.
  it('tries the booking confirmation again, once, when it did not go after the payment', async () => {
    const { token } = await quoted();
    const started = await checkout(token, DEPOSIT);
    const down = createFakeProviders('down-');
    down.messaging.failNext('whatsapp', seeded.first.customerPhone, 30008);
    const telling = createQuotePageRoutes({
      db: t.db,
      payments,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      onError: (error) => errors.push(error),
      documents,
      notices: { providers: down },
    });
    const reference = referenceOf(started.payUrl);
    payments.settlePayment(reference, minutesOn(4));
    now = minutesOn(5);
    const delivery = payments.webhookFor(reference, SECRET, now);
    const response = await telling(
      new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
        method: 'POST',
        body: delivery.rawBody,
        headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
      }),
    );
    expect(await response.json()).toEqual({ ok: true, outcome: 'booked' });
    expect(down.messaging.sent).toEqual([]);
    // Its retry was queued with the booking, to fall due after the first try.
    const queued = await t.admin<{ payload: { bookingId: string }; run_at: Date }>(
      `select payload, run_at from queue.jobs where type = 'booking.confirm_notice'
        and payload->>'bookingId' in (select id::text from bookings where status = 'confirmed')
        order by run_at desc limit 1`,
    );
    expect(queued).toHaveLength(1);
    expect(new Date(queued[0]!.run_at).getTime()).toBeGreaterThan(now.getTime());
    const { bookingId } = queued[0]!.payload;
    const up = createFakeProviders('up-');
    const retry = () =>
      retryBookingConfirmation(t.db, seeded.first, bookingId, { providers: up, now: () => now });
    expect(await retry()).toBe('sent');
    expect(up.messaging.sent).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        to: seeded.first.customerPhone,
        body: expect.stringMatching(/^Hi Test, you're booked with Sam on /),
      }),
    ]);
    // Run again, as a queue may: it has gone, so nothing goes twice.
    expect(await retry()).toBe('sent');
    expect(up.messaging.sent).toHaveLength(1);
    expect(errors).toEqual([]);
  });
});

describe('the quote link and its preview', () => {
  it('answers with the preview in its head and the way on to the page, naming nobody', async () => {
    const { token } = await quoted();
    const response = await get(quoteLinkPath(token));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('<meta property="og:title" content="Your quote from Handy Services: £199">');
    expect(html).toContain(
      '<meta property="og:description" content="Fix the dripping kitchen tap, Put up three shelves. With Sam. Pick your date and book online.">',
    );
    expect(html).toContain(`<meta property="og:image" content="${API}/q/${token}/preview.png?v=1">`);
    expect(html).toContain(`<meta property="og:image:width" content="${PREVIEW_WIDTH}">`);
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain(`<meta http-equiv="refresh" content="0;url=${WEB}/quote/${token}">`);
    // A person never sees a white page with a link on it: it paints dark and moves on at once.
    expect(html).toContain(`<script>location.replace("${WEB}/quote/${token}");</script>`);
    expect(html).toContain('background:#0f172a');
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    // A preview is cached by whoever unfurls it: it names the handyman, never the customer.
    expect(html).not.toMatch(/Test Customer|Sample/);
    // Fetching the link is not the customer opening the quote.
    expect((await page(token)).priceLockedUntil).toBeNull();
  });

  it('renders the preview picture on the server: a PNG at the size previews are shown', async () => {
    const { token } = await quoted();
    const response = await get(`${quoteLinkPath(token)}/preview.png`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    const png = Buffer.from(await response.arrayBuffer());
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    // The header chunk: width, then height.
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([PREVIEW_WIDTH, PREVIEW_HEIGHT]);
    expect(png.length).toBeGreaterThan(5_000);
  });

  it('draws the business hero photo behind the quote, and the plain navy picture while it has none', async () => {
    const photos = memoryObjectStore({ durability: 'stored' });
    routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents,
      photos,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      onError: (error) => errors.push(error),
    });
    const { token } = await quoted();
    const render = async () =>
      Buffer.from(await (await get(`${quoteLinkPath(token)}/preview.png`)).arrayBuffer());
    const plain = await render();
    const by = systemActor('test');
    const bytes = await samplePhoto(2400, 1600);
    await withBusiness(t.db, seeded.first, async (scope) => {
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const asked = await prepareWorkExample(
        scope,
        { contentType: 'image/jpeg', byteLength: bytes.byteLength, sha256, by },
        photos,
      );
      await photos.receive(asked.url.split('/').at(-1)!, bytes, 'image/jpeg');
      await confirmWorkExample(scope, { documentId: asked.documentId, caption: 'A new fence', by }, photos);
      await setHeroImage(scope, { documentId: asked.documentId, by }, photos);
    });
    const withHero = await render();
    expect([withHero.readUInt32BE(16), withHero.readUInt32BE(20)]).toEqual([PREVIEW_WIDTH, PREVIEW_HEIGHT]);
    // A photo's pixels cost far more to encode than flat navy.
    expect(withHero.length).toBeGreaterThan(plain.length * 3);
    await withBusiness(t.db, seeded.first, (scope) => setHeroImage(scope, { documentId: null, by }, photos));
    expect((await render()).equals(plain)).toBe(true);
  });

  it('follows the price: a reissued quote is a new picture address', async () => {
    const { token, versionId } = await quoted();
    await page(token, 'open');
    now = hoursOn(49);
    await reissueQuote(t.db, seeded.first, { versionId, by: agentActor('desk') }, now);
    const html = await (await get(quoteLinkPath(token))).text();
    expect(html).toContain('Your quote from Handy Services: £215');
    expect(html).toContain(`/q/${token}/preview.png?v=2`);
  });
});

describe('a receipt he adds on the day', () => {
  it('is repaid with no check within what the quote allowed for materials, and goes to Ben above it', async () => {
    const { token, jobId, versionId, handyman } = await quoted();
    const started = await checkout(token, DEPOSIT);
    const reference = referenceOf(started.payUrl);
    payments.settlePayment(reference, minutesOn(4));
    now = minutesOn(5);
    expect((await webhook(reference)).status).toBe(200);
    expect(await one(`select status from checkouts where job_id = $1`, [jobId])).toEqual({ status: 'paid' });
    expect(await one(`select stage from jobs where id = $1`, [jobId])).toEqual({ stage: 'scheduled' });
    const versions = () =>
      t.admin(
        `select v.id, v.status from quote_versions v join quotes q on q.id = v.quote_id
         where q.job_id = $1 order by v.version_no`,
        [jobId],
      );
    const links = () =>
      t.admin(`select l.id from quote_links l join quotes q on q.id = l.quote_id where q.job_id = $1`, [
        jobId,
      ]);
    const versionsBefore = await versions();
    const linksBefore = await links();
    expect(versionsBefore.at(-1)).toMatchObject({ id: versionId });

    await withBusiness(t.db, seeded.first, (scope) =>
      linkLogin(scope, {
        partyId: handyman,
        provider: 'clerk',
        subject: 'user_dayreceipt',
        by: systemActor('test'),
      }),
    );
    const providers = createFakeProviders();
    const photos = memoryObjectStore({ durability: 'stored' });
    const app = createApp({
      auth: {
        db: t.db,
        provider: createStubAuthProvider({
          dayreceipt: {
            provider: 'clerk',
            subject: 'user_dayreceipt',
            expiresAt: new Date(NOW.getTime() + 24 * 3_600_000),
          },
        }),
        clerkWebhookSigningSecret: null,
        now: () => now,
      },
      delivery: { providers, now: () => now },
      notices: { providers, now: () => now },
      photos,
      quotePage: {
        payments,
        paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
        publicBaseUrl: `${API}/`,
        webBaseUrl: WEB,
        documents,
      },
    });
    const headers = {
      authorization: 'Bearer dayreceipt',
      [BUSINESS_HEADER]: seeded.first.businessId,
      'content-type': 'application/json',
    };
    const send = async (bytes: Uint8Array, receiptUnitPence: number, lineKey?: string) => {
      const granted = await app.request(`${API}${API_ROUTES.jobFileUpload.path.replace(':jobId', jobId)}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          kind: 'receipt',
          contentType: 'image/jpeg',
          byteLength: bytes.byteLength,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        }),
      });
      expect(granted.status).toBe(200);
      const upload = API_ROUTES.jobFileUpload.response.parse(await granted.json());
      if (!('uploadUrl' in upload)) throw new Error('expected an upload URL');
      const put = await app.request(upload.uploadUrl, {
        method: 'PUT',
        headers: upload.headers,
        body: bytes,
      });
      expect(put.status).toBe(204);
      const confirmed = await app.request(
        `${API}${API_ROUTES.jobFileStored.path.replace(':jobId', jobId).replace(':documentId', upload.documentId)}`,
        { method: 'POST', headers, body: '{}' },
      );
      expect(confirmed.status).toBe(200);
      const response = await app.request(`${API}${API_ROUTES.jobReceipt.path.replace(':jobId', jobId)}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Wall plugs',
          quantity: 3,
          receiptUnitPence,
          documentId: upload.documentId,
          ...(lineKey ? { lineKey } : {}),
        }),
      });
      expect(response.status).toBe(200);
      return API_ROUTES.jobReceipt.response.parse(await response.json());
    };
    const receiptCards = async () =>
      (await exceptionsOf(jobId)).filter((item) => item.kind === 'receipt_to_check');
    const checks = () =>
      t.admin<{ open: boolean; resolution: string | null; resolved_by: string | null; context: unknown }>(
        `select resolved_at is null as open, resolution, resolved_by, context from exceptions
         where job_id = $1 and kind = 'receipt_to_check' order by raised_at`,
        [jobId],
      );

    // The quote allowed £8.99 of materials, at cost, on the tap line. £3.60 of it is within the
    // quote: repaid with no check, so nothing reaches Ben.
    const within = await send(Uint8Array.from([1, 2, 3, 4]), 120, 'line_1');
    expect(within).toMatchObject({ outcome: 'repaid', overspendPence: 0, askedCustomer: false });
    expect(await receiptCards()).toEqual([]);
    expect(await checks()).toEqual([
      expect.objectContaining({ open: false, resolution: 'checked', resolved_by: 'system:materials' }),
    ]);
    // It is in his pay at what he paid, and nothing holds his payout for a check.
    const pay = await withBusiness(t.db, seeded.first, async (scope) => {
      const rows = await scope.tx
        .select()
        .from(schema.exceptions)
        .where(
          and(
            eq(schema.exceptions.businessId, scope.businessId),
            eq(schema.exceptions.jobId, jobId),
            eq(schema.exceptions.kind, 'receipt_to_check'),
          ),
        );
      return payAmounts((await loadQuoteForJob(scope, jobId))?.current, rows);
    });
    expect(pay).toMatchObject({ blockers: [], materialsPence: 360 });

    // The next one takes the line past what the quote allowed: £7.50 against the £5.39 left is
    // £2.11 over. Ben checks it. He has not arrived, so the customer cannot be asked here.
    const over = await send(Uint8Array.from([5, 6, 7, 8]), 250, 'line_1');
    expect(over).toMatchObject({ outcome: 'overspend', overspendPence: 211, askedCustomer: false });
    expect(await receiptCards()).toEqual([
      expect.objectContaining({
        id: `receipt_to_check:${over.documentId}`,
        material: { name: 'Wall plugs', quantity: 3, receiptUnitPence: 250 },
      }),
    ]);
    expect((await checks())[1]).toMatchObject({
      open: true,
      context: { lineKey: 'line_1', overspendPence: 211 },
    });

    // The paid quote and the customer are left alone either way.
    expect(await versions()).toEqual(versionsBefore);
    expect(await links()).toEqual(linksBefore);
    expect(providers.messaging.sent).toEqual([]);
    expect(providers.email.sent).toEqual([]);

    // On site, a receipt over the quote is put to the customer before the work continues: extra
    // work of materials alone, the amount over at cost, on her quote page to accept or decline.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    try {
      await customerSaidYes(t.db, seeded.first, jobId, new Date('2026-10-06T10:00:00Z'));
      for (const step of ['on_my_way', 'arrived'] as const)
        await reportProgress(
          t.db,
          seeded.first,
          { jobId, byPartyId: handyman, step },
          { providers, now: () => now },
        );
      const sentBefore = providers.messaging.sent.length;
      const onSite = await send(Uint8Array.from([9, 10, 11, 12]), 100, 'line_1');
      expect(onSite).toMatchObject({ outcome: 'overspend', overspendPence: 300, askedCustomer: true });
      const asked = providers.messaging.sent.slice(sentBefore).find((m) => m.body.includes('extra work'));
      expect(asked?.body).toContain('Materials above the quote: Wall plugs');
      // The amount over, at cost plus the mark-up, in whole pounds: £3.00 over is £4.
      expect(asked?.body).toContain('Wall plugs, £4.00');
      const [extra] = await t.admin<{ status: string; line_key: string; minutes: number }>(
        `select status, line_key, minutes from extra_work where job_id = $1`,
        [jobId],
      );
      expect(extra).toMatchObject({ status: 'proposed', minutes: 0 });
      expect(extra!.line_key.startsWith('materials-')).toBe(true);
      // The quote that stands is not replaced until she accepts, and Ben still has the receipt to check.
      expect((await loadedQuote(jobId))?.id).toBe(versionId);
      expect((await receiptCards()).map((card) => card.id)).toContain(
        `receipt_to_check:${onSite.documentId}`,
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('extra work found on site, answered on the quote page', () => {
  beforeEach(() => {
    // Booking re-walks use the system clock as well as the route's injected clock.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('texts the link, shows the extra work behind it, and takes the customer’s answer with no login', async () => {
    const { token, jobId, handyman } = await quoted();
    const providers = texting;
    const notices = { providers, now: () => now };
    const telling = createQuotePageRoutes({
      db: t.db,
      payments,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      onError: (error) => errors.push(error),
      documents,
      notices,
    });
    const started = await checkout(token, DEPOSIT);
    const reference = referenceOf(started.payUrl);
    payments.settlePayment(reference, minutesOn(4));
    now = minutesOn(5);
    const delivery = payments.webhookFor(reference, SECRET, now);
    await telling(
      new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
        method: 'POST',
        body: delivery.rawBody,
        headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
      }),
    );
    await customerSaidYes(t.db, seeded.first, jobId, new Date('2026-10-06T10:00:00Z'));
    for (const step of ['on_my_way', 'arrived'] as const)
      await reportProgress(t.db, seeded.first, { jobId, byPartyId: handyman, step }, notices);

    const proposed = await proposeExtraWork(
      t.db,
      seeded.first,
      {
        jobId,
        byPartyId: handyman,
        line: { title: 'Board over the hole', category: 'general_fixing', minutes: 20 },
      },
      { ...notices, quoteLinkUrl: (linkToken) => `${API}${quoteLinkPath(linkToken)}` },
    );
    expect(proposed.status).toBe('proposed');
    const asked = providers.messaging.sent.find((message) => message.body.includes('has found extra work'));
    expect(asked?.body).toMatch(/Board over the hole/);
    expect(asked?.body.endsWith(`Accept or decline it here: ${API}${quoteLinkPath(token)}`)).toBe(true);

    const answerAt = (route: 'acceptExtraWork' | 'declineExtraWork', extraWorkId: string, at = token) =>
      telling(
        new Request(`${API}${path(route, at)}`, {
          method: 'POST',
          body: JSON.stringify({ extraWorkId }),
          headers: { 'content-type': 'application/json' },
        }),
      );
    const before = QuotePageView.parse(
      await (await telling(new Request(`${API}${path('view', token)}`))).json(),
    );
    expect(before.state).toBe('accepted');
    expect(before.visit).toBe('arrived');
    expect(before.extraWork).toMatchObject({ title: 'Board over the hole', otherWorkChanged: false });
    expect(before.extraWork?.lines.map((line) => line.description)).toContain('Board over the hole');
    expect(before.extraWork?.pricePence).toBeGreaterThan(0);
    expect(before.extraWork?.extraWorkId).toBe(proposed.extraWorkId);

    // An answer for another proposal than the one waiting is refused, and changes nothing.
    const other = await answerAt('acceptExtraWork', randomUUID());
    expect([other.status, await other.json()]).toEqual([409, { error: 'out_of_order' }]);
    expect(await one(`select status from extra_work where id = $1`, [proposed.extraWorkId])).toEqual({
      status: 'proposed',
    });

    const accepted = await answerAt('acceptExtraWork', proposed.extraWorkId);
    expect(accepted.status, JSON.stringify(await accepted.clone().json())).toBe(200);
    const after = QuotePageView.parse(await accepted.json());
    expect(after.extraWork).toBeNull();
    // The page now shows the job as agreed: the extra's lines and total, and the balance that adds.
    expect(after.quote?.lines.map((line) => line.description)).toContain('Board over the hole');
    expect(after.quote?.totalPence).toBe(before.extraWork?.totalPence);
    expect(after.booking?.paidPence).toBe(before.booking?.paidPence);
    expect(after.booking?.balancePence).toBe(before.extraWork!.totalPence - before.booking!.paidPence);
    // The invoice now owes that same balance. Accepting does not open a pay link: the balance is asked when the job is done.
    const invoiced = await one<{ total: number; paid: number; pay: string | null }>(
      `select i.total_gross_pence::int as total,
              coalesce((select sum(p.amount_pence) from payments p
                        where p.business_id = i.business_id and p.invoice_id = i.id), 0)::int as paid,
              i.balance_pay_url as pay
         from invoices i
        where i.job_id = $1 and i.status <> 'void'`,
      [jobId],
    );
    expect(invoiced!.total).toBe(after.quote!.totalPence);
    expect(invoiced!.total - invoiced!.paid).toBe(after.booking!.balancePence);
    expect(invoiced!.pay).toBeNull();
    expect(await one(`select status from extra_work where id = $1`, [proposed.extraWorkId])).toEqual({
      status: 'accepted',
    });
    // The paid version is replaced by one the customer accepted: nothing for Ben to settle.
    expect(
      await one(
        `select status from quote_versions where id = (select quote_version_id from checkouts
        where job_id = $1 and status = 'paid')`,
        [jobId],
      ),
    ).toEqual({ status: 'superseded' });
    expect(await exceptionsOf(jobId)).not.toContainEqual(
      expect.objectContaining({ reason: 'paid_version_replaced' }),
    );
    expect(
      await one(`select count(*)::int as n from tasks where job_id = $1 and title = $2`, [
        jobId,
        'Board over the hole',
      ]),
    ).toEqual({ n: 1 });
    // The same answer again is the same answer; a decline of it now is refused, and changes nothing.
    expect((await answerAt('acceptExtraWork', proposed.extraWorkId)).status).toBe(200);
    expect(
      await one<{ total: number }>(
        `select total_gross_pence::int as total from invoices where job_id = $1 and status <> 'void'`,
        [jobId],
      ),
    ).toEqual({ total: after.quote!.totalPence });
    const again = await answerAt('declineExtraWork', proposed.extraWorkId);
    expect([again.status, await again.json()]).toEqual([404, { error: 'not_found' }]);
    expect(await one(`select status from extra_work where id = $1`, [proposed.extraWorkId])).toEqual({
      status: 'accepted',
    });
    // A later edit of one step is the job as it now stands: the page follows it.
    const current = await one<{ id: string; minutes: number }>(
      `select v.id, l.minutes from quote_versions v join quote_lines l on l.quote_version_id = v.id
        where v.status = 'approved' and l.line_key = 'line_1'
          and v.quote_id = (select quote_id from quote_links where token = $1)`,
      [token],
    );
    const edited = await approveOrEditQuote(t.db, seeded.first, {
      versionId: current!.id,
      byPartyId: seeded.first.parties.operator,
      edit: { lines: [{ lineKey: 'line_1', minutes: current!.minutes + 15 }] },
    });
    expect(edited.status).toBe('approved');
    expect(edited.totalPence).toBe(after.quote!.totalPence);
    const later = QuotePageView.parse(
      await (await telling(new Request(`${API}${path('view', token)}`))).json(),
    );
    expect(later.quote?.totalPence).toBe(edited.totalPence);
    expect(later.booking?.balancePence).toBe(Math.max(0, edited.totalPence - later.booking!.paidPence));

    // A token that is not this quote's answers nothing.
    const stranger = await answerAt(
      'acceptExtraWork',
      proposed.extraWorkId,
      newQuoteLinkToken(seeded.first.businessId),
    );
    expect(stranger.status).toBe(404);

    await withBusiness(t.db, seeded.first, async (scope) => {
      await addCompletionPhoto(scope, jobId);
      await addValidatedCompletion(scope, jobId);
    });
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId, by: TEST },
      { provider: payments, pdf: { documents, publicBaseUrl: API }, deliver: async () => {}, at: now },
    );
    expect(presented.payUrl).not.toBeNull();
    const done = QuotePageView.parse(
      await (await telling(new Request(`${API}${path('view', token)}`))).json(),
    );
    expect(done.visit).toBe('done');
    expect(done.booking?.balancePence).toBe(Math.max(0, edited.totalPence - done.booking!.paidPence));
    expect(done.booking?.balancePence).not.toBe(13_200);
    expect(done.booking?.balancePayUrl).toBe(presented.payUrl);
    expect(
      await one<{ total: number }>(
        `select total_gross_pence::int as total from invoices where job_id = $1 and status <> 'void'`,
        [jobId],
      ),
    ).toEqual({ total: after.quote!.totalPence });
    expect(errors).toEqual([]);
  });

  /** A job with its deposit paid, the handyman on site, and the steps staff and he take on it. */
  async function paidJobOnSite() {
    const { token, jobId, versionId, handyman } = await quoted();
    const notices = { providers: texting, now: () => now };
    routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents,
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      notices,
      onError: (error) => errors.push(error),
    });
    const started = await checkout(token, DEPOSIT);
    const reference = referenceOf(started.payUrl);
    payments.settlePayment(reference, minutesOn(4));
    now = minutesOn(5);
    expect((await webhook(reference)).status).toBe(200);
    await customerSaidYes(t.db, seeded.first, jobId, new Date('2026-10-06T10:00:00Z'));
    for (const step of ['on_my_way', 'arrived'] as const)
      await reportProgress(t.db, seeded.first, { jobId, byPartyId: handyman, step }, notices);
    return {
      token,
      jobId,
      versionId,
      /** With no version, the removal names no quote line, as when no accepted version is found. */
      takeOff: (place: 'first' | 'last', quoteVersionId: string | null) =>
        withBusiness(t.db, seeded.first, async (scope) => {
          const [invoice] = await scope.tx
            .select({ lines: schema.invoices.lines })
            .from(schema.invoices)
            .where(and(eq(schema.invoices.businessId, scope.businessId), eq(schema.invoices.jobId, jobId)));
          const index = place === 'first' ? 0 : invoice!.lines.length - 1;
          return removeInvoiceLine(scope, {
            jobId,
            index,
            grossPence: invoice!.lines[index]!.grossPence,
            quote: quoteVersionId ? quotedLinesOf((await loadQuoteVersion(scope, quoteVersionId))!) : [],
            by: partyActor(seeded.first.parties.admin),
            at: now,
          });
        }),
      propose: (title: string) =>
        proposeExtraWork(
          t.db,
          seeded.first,
          { jobId, byPartyId: handyman, line: { title, category: 'general_fixing', minutes: 20 } },
          { ...notices, quoteLinkUrl: (linkToken) => `${API}${quoteLinkPath(linkToken)}` },
        ),
      /** The version extra work was priced in, what its margin check judged, and the extra's own price. */
      judged: async (extraWorkId: string) => {
        const proposal = await one<{ version: string; key: string }>(
          'select quote_version_id as version, line_key as key from extra_work where id = $1',
          [extraWorkId],
        );
        const version = (await withBusiness(t.db, seeded.first, (scope) =>
          loadQuoteVersion(scope, proposal!.version),
        ))!;
        return {
          version,
          lineKey: proposal!.key,
          grossPence: (version.pricing as { economics: { base: { grossPence: number } } }).economics.base
            .grossPence,
          extraPence: version.lines.find((line) => line.lineKey === proposal!.key)!.linePence,
        };
      },
    };
  }

  // Intent: a line staff took off the invoice is not charged again, so extra work is priced and its
  // margin judged on the invoice less that line.
  it('prices extra work on the invoice less a line staff took off, wherever it stood', async () => {
    const job = await paidJobOnSite();
    // The tap's labour, the quote's first line: the invoice's later lines move up one place.
    const tap = await job.takeOff('first', job.versionId);
    expect(tap.quoteLine?.lineKey).toBe('line_1');
    const board = await job.judged((await job.propose('Board over the hole')).extraWorkId);
    expect(board.version.totalPence).toBe(tap.totalGrossPence + board.extraPence);
    expect(board.grossPence).toBe(tap.totalGrossPence + board.extraPence);
    expect(errors).toEqual([]);
  });

  it('prices extra work on the invoice once, when a line staff took off names no quote line', async () => {
    const job = await paidJobOnSite();
    await withBusiness(t.db, seeded.first, (scope) =>
      addInvoiceLine(scope, {
        jobId: job.jobId,
        category: 'general_repairs',
        kind: 'labour',
        grossPence: 2500,
        by: partyActor(seeded.first.parties.admin),
        at: now,
      }),
    );
    const tap = await job.takeOff('first', null);
    expect(tap.quoteLine).toBeNull();
    const board = await job.judged((await job.propose('Board over the hole')).extraWorkId);
    // The added £25 stays on the invoice beside the quote's lines, and is charged once.
    expect(board.version.totalPence).toBe(tap.totalGrossPence - 2500 + board.extraPence);
    expect(board.grossPence).toBe(tap.totalGrossPence + board.extraPence);
    expect(errors).toEqual([]);
  });

  it('judges extra work on the invoice less a line staff took off after earlier extra work', async () => {
    const job = await paidJobOnSite();
    const board = await job.propose('Board over the hole');
    expect(board.status).toBe('proposed');
    const boarded = await job.judged(board.extraWorkId);
    expect((await post(path('acceptExtraWork', job.token), { extraWorkId: board.extraWorkId })).status).toBe(
      200,
    );
    const boardOff = await job.takeOff('last', boarded.version.id);
    expect(boardOff.quoteLine?.lineKey).toBe(boarded.lineKey);
    const crack = await job.judged((await job.propose('Fill a crack')).extraWorkId);
    expect(crack.grossPence).toBe(boardOff.totalGrossPence + crack.extraPence);
    expect(errors).toEqual([]);
  });

  // HAO-965, from the captain's words: the handyman who is allocated cannot see the quote that was
  // accepted. The approved plan has their sheet show the agreed work, and one message when it changes.
  it('shows the job’s handyman what was agreed, marks a later agreement, and tells them once', async () => {
    const { token, jobId, handyman } = await quoted();
    const read = (party = handyman) =>
      withBusiness(t.db, seeded.first, async (scope) =>
        jobSheet(scope, (await loadPrincipal(scope, party))!, jobId, now),
      );
    const listed = async () =>
      (
        await withBusiness(t.db, seeded.first, (scope) => handymanWork(scope, handyman, null, null, now))
      ).booked.find((card) => card.jobId === jobId);
    const changeNotices = () =>
      t.admin<{ payload: { subjectId: string } }>(
        `select payload from queue.jobs where type = 'handyman.notify' and payload->>'jobId' = $1
         and payload->>'kind' = 'work_changed'`,
        [jobId],
      );

    const quotedOnly = (await read())!.agreed!;
    expect(quotedOnly).toMatchObject({ waitingForCustomer: true, agreedOn: null, removed: [] });

    const started = await checkout(token, DEPOSIT);
    const reference = referenceOf(started.payUrl);
    payments.settlePayment(reference, minutesOn(4));
    now = minutesOn(5);
    await webhook(reference);
    const paid = (await read())!.agreed!;
    const paidAt = minutesOn(4).toISOString();
    expect(paid).toMatchObject({ waitingForCustomer: false, agreedOn: paidAt, removed: [] });
    expect(paid.lines.map((line) => line.description)).toEqual([
      'Fix the dripping kitchen tap',
      'Put up three shelves',
    ]);
    expect(paid.lines.filter((line) => line.changed)).toEqual([]);
    expect(JSON.stringify(paid)).not.toMatch(/pence|price|total|deposit|£/i);
    expect((await listed())?.agreedOn).toBe(paidAt);
    expect(await read(await seedFixtureHandyman(t.db, seeded.first, 'Pat Example', NOW))).toBeNull();

    // A version a person approves after the payment, which the customer has not accepted, is not agreed.
    const standing = await loadedQuote(jobId);
    await approveOrEditQuote(t.db, seeded.first, {
      versionId: standing!.id,
      byPartyId: seeded.first.parties.operator,
      edit: { lines: [{ lineKey: 'line_1', minutes: standing!.lines[0]!.minutes + 15 }] },
    });
    expect((await read())!.agreed).toEqual(paid);

    const notices = { providers: texting, now: () => now };
    await customerSaidYes(t.db, seeded.first, jobId, new Date('2026-10-06T10:00:00Z'));
    for (const step of ['on_my_way', 'arrived'] as const)
      await reportProgress(t.db, seeded.first, { jobId, byPartyId: handyman, step }, notices);
    const proposed = await proposeExtraWork(
      t.db,
      seeded.first,
      {
        jobId,
        byPartyId: handyman,
        line: { title: 'Board over the hole', category: 'general_fixing', minutes: 20 },
      },
      { ...notices, quoteLinkUrl: (linkToken) => `${API}${quoteLinkPath(linkToken)}` },
    );
    expect((await read())!.agreed).toEqual(paid);
    expect(await changeNotices()).toEqual([]);

    now = minutesOn(30);
    routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
      now: () => now,
      onError: (error) => errors.push(error),
      notices,
    });
    for (let press = 0; press < 2; press++)
      expect((await post(path('acceptExtraWork', token), { extraWorkId: proposed.extraWorkId })).status).toBe(
        200,
      );

    const changed = (await read())!.agreed!;
    expect(changed.agreedOn).toBe(now.toISOString());
    expect(changed.versionNo).toBeGreaterThan(paid.versionNo);
    expect(changed.lines.find((line) => line.description === 'Board over the hole')?.changed).toEqual({
      on: now.toISOString(),
      added: true,
    });
    // The version they accepted also carries the longer tap job, so that line is marked with it.
    expect(changed.lines.map((line) => [line.description, line.changed?.added, line.minutes])).toEqual([
      ['Fix the dripping kitchen tap', false, paid.lines[0]!.minutes + 15],
      ['Put up three shelves', undefined, paid.lines[1]!.minutes],
      ['Board over the hole', true, 20],
    ]);
    expect((await listed())?.agreedOn).toBe(now.toISOString());

    const queued = await changeNotices();
    expect(queued).toHaveLength(1);
    const providers = createFakeProviders();
    const phone = '+447700900777';
    await withBusiness(t.db, seeded.first, (scope) =>
      addIdentifier(scope, {
        partyId: handyman,
        address: { kind: 'phone_e164', value: phone },
        source: 'test',
        by: TEST,
      }),
    );
    await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${seeded.first.businessPhone}`,
        body: 'Ready for job updates.',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => now },
    );
    const { subjectId } = queued[0]!.payload;
    for (let delivery = 0; delivery < 2; delivery++)
      await notifyHandyman(
        t.db,
        seeded.first,
        // The key the worker gives it, so a job run again is the same send.
        {
          jobId,
          contractorPartyId: handyman,
          kind: 'work_changed',
          subjectId,
          idempotencyKey: `handyman.work_changed:${subjectId}`,
        },
        { providers, now: () => now },
      );
    // The pay record wrote the change this extra made, £22.00 more, and the notice tells him it.
    expect(
      await t.admin(
        `select payload->>'changePence' as change from events where type = 'pay.agreed' and job_id = $1 order by seq desc limit 1`,
        [jobId],
      ),
    ).toEqual([{ change: '2200' }]);
    // As every notice: the words, his recorded pay change, then the job's title, area and the link to its sheet.
    expect(providers.messaging.sent.map((message) => message.body)).toEqual([
      `The work on your job changed: see your job sheet. Your pay for it goes up by £22.00. Fix the tap and put up shelves in Nottingham NG1. /jobs/${jobId}`,
    ]);

    // The captain's choice on review: an unanswered message from the customer holds the quote's price
    // back, and must not take what was agreed off his sheet.
    const inbound = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: seeded.first.customerPhone,
        to: seeded.first.businessPhone,
        body: 'Can the shelves go a bit higher?',
        providerMessageId: randomUUID(),
      },
      { now: () => now },
    );
    if (inbound.outcome !== 'recorded') throw new Error(inbound.outcome);
    await withBusiness(t.db, seeded.first, (scope) =>
      attributeTurnToJob(scope, { turnId: inbound.turnId, jobId, by: TEST }),
    );
    expect(
      await withBusiness(t.db, seeded.first, (scope) => quoteForHandyman(scope, handyman, jobId)),
    ).toBeNull();
    expect((await read())!.agreed).toEqual(changed);
  });

  it('puts held extra work Ben approves on his queue to the customer, with the quote link', async () => {
    const { token, jobId, handyman } = await quoted();
    const notices = { providers: texting, now: () => now };
    const started = await checkout(token, DEPOSIT);
    const reference = referenceOf(started.payUrl);
    payments.settlePayment(reference, minutesOn(4));
    now = minutesOn(5);
    await webhook(reference);
    await customerSaidYes(t.db, seeded.first, jobId, new Date('2026-10-06T10:00:00Z'));
    for (const step of ['on_my_way', 'arrived'] as const)
      await reportProgress(t.db, seeded.first, { jobId, byPartyId: handyman, step }, notices);
    const links = { ...notices, quoteLinkUrl: (linkToken: string) => `${API}${quoteLinkPath(linkToken)}` };
    const held = await proposeExtraWork(
      t.db,
      seeded.first,
      {
        jobId,
        byPartyId: handyman,
        line: {
          title: 'Rehang the gate',
          category: 'general_fixing',
          minutes: 30,
          changes: [{ lineKey: 'line_1', minutes: 1 }],
          sendToBen: true,
        },
      },
      links,
    );
    expect(held.status).toBe('held');
    const card = (await exceptionsOf(jobId)).find((item) => item.kind === 'outside_guardrails');
    expect(card).toBeDefined();
    const ben = {
      businessId: seeded.first.businessId,
      partyId: seeded.first.parties.operator,
      roles: ['operator' as const],
    };
    const texted = () =>
      texting.messaging.sent.filter(
        (message) => message.body.includes('Rehang the gate') && message.body.includes(quoteLinkPath(token)),
      );

    // With nobody to text, approving changes nothing.
    await expect(
      resolveDeskException(t.db, ben, card!.id, 'approved', now, undefined, null),
    ).rejects.toMatchObject({ status: 503, code: 'notices_not_configured' });
    expect(await one(`select status from extra_work where id = $1`, [held.extraWorkId])).toEqual({
      status: 'held',
    });

    const resolved = await resolveDeskException(t.db, ben, card!.id, 'approved', now, undefined, links);
    expect(resolved).toEqual({ id: card!.id, outcome: 'resolved' });
    expect(await one(`select status from extra_work where id = $1`, [held.extraWorkId])).toEqual({
      status: 'proposed',
    });
    expect(texted()).toHaveLength(1);
    expect(texted()[0]?.body).toContain('and the other work has been updated');
    // Approving does not replace the quote that stands: the customer answers on the page.
    const shown = QuotePageView.parse(await (await get(path('view', token))).json());
    expect(shown.extraWork?.extraWorkId).toBe(held.extraWorkId);
    expect(errors).toEqual([]);
  });

  it('keeps the paid price when extra work re-times an answered line', async () => {
    const { token, jobId, handyman } = await quoted();
    const notices = { providers: texting, now: () => now };
    const started = await checkout(token, { ...DEPOSIT, paymentOption: 'pay_in_full' });
    const reference = referenceOf(started.payUrl);
    payments.settlePayment(reference, minutesOn(4));
    now = minutesOn(5);
    await webhook(reference);
    await customerSaidYes(t.db, seeded.first, jobId, new Date('2026-10-06T10:00:00Z'));
    for (const step of ['on_my_way', 'arrived'] as const)
      await reportProgress(t.db, seeded.first, { jobId, byPartyId: handyman, step }, notices);
    const links = { ...notices, quoteLinkUrl: (linkToken: string) => `${API}${quoteLinkPath(linkToken)}` };
    // A re-time far from the estimate is his: it is offered at once, and Ben is not asked.
    const offered = await proposeExtraWork(
      t.db,
      seeded.first,
      {
        jobId,
        byPartyId: handyman,
        line: {
          title: 'Tighten the hinge',
          category: 'general_fixing',
          minutes: 5,
          changes: [{ lineKey: 'line_2', minutes: 1 }],
        },
      },
      links,
    );
    expect(offered.status).toBe('proposed');
    expect((await exceptionsOf(jobId)).filter((item) => item.kind === 'outside_guardrails')).toEqual([]);
    const before = await page(token);
    expect(before.extraWork?.extraWorkId).toBe(offered.extraWorkId);
    expect(before.extraWork!.totalPence).toBe(before.booking!.paidPence + before.extraWork!.pricePence);
    const telling = createQuotePageRoutes({
      db: t.db,
      payments,
      notices,
      publicBaseUrl: API,
      webBaseUrl: WEB,
      documents,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      now: () => now,
    });
    const accepted = await telling(
      new Request(`${API}${path('acceptExtraWork', token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ extraWorkId: offered.extraWorkId }),
      }),
    );
    expect(accepted.status, JSON.stringify(await accepted.clone().json())).toBe(200);
    const after = await page(token);
    expect(after.extraWork).toBeNull();
    expect(after.quote!.totalPence).toBe(before.extraWork!.totalPence);
    expect(after.booking!.balancePence).toBe(before.extraWork!.pricePence);
    expect((await exceptionsOf(jobId)).filter((item) => item.kind === 'below_paid')).toEqual([]);
  });

  it('refuses extra work that comes below what was paid, and puts it to Ben once', async () => {
    // With the payer page switched on, the refusal is the same one.
    await withBusiness(t.db, seeded.first, (scope) => setHandycamEnabled(scope, true, TEST));
    const { token, jobId, handyman } = await quoted();
    const notices = { providers: texting, now: () => now };
    const started = await checkout(token, { ...DEPOSIT, paymentOption: 'pay_in_full' });
    const reference = referenceOf(started.payUrl);
    payments.settlePayment(reference, minutesOn(4));
    now = minutesOn(5);
    await webhook(reference);
    await customerSaidYes(t.db, seeded.first, jobId, new Date('2026-10-06T10:00:00Z'));
    for (const step of ['on_my_way', 'arrived'] as const)
      await reportProgress(t.db, seeded.first, { jobId, byPartyId: handyman, step }, notices);
    const store = memoryObjectStore();
    const footage = Buffer.from('synthetic video of a wall that cannot take the shelves');
    const video = await prepareJobFile(
      t.db,
      seeded.first,
      {
        jobId,
        byPartyId: handyman,
        kind: 'extra_work_video',
        taskId: null,
        contentType: 'video/mp4',
        byteLength: footage.byteLength,
        sha256: createHash('sha256').update(footage).digest('hex'),
      },
      store,
    );
    if ('durability' in video) throw new Error('the video was already filed');
    expect(await store.receive(video.url.slice('/object-uploads/'.length), footage, 'video/mp4')).toBe(true);
    await confirmJobFile(
      t.db,
      seeded.first,
      { jobId, byPartyId: handyman, documentId: video.documentId },
      store,
    );
    const found = await reportFoundWork(
      t.db,
      seeded.first,
      { jobId, byPartyId: handyman, videoId: video.documentId, description: 'The shelves cannot go up' },
      now,
    );
    // The worker's reading of the video is proved in apps/worker; here its draft takes the shelves off.
    expect(
      await recordFoundPrice(
        t.db,
        seeded.first,
        { extraWorkId: found.extraWorkId, round: 0, lines: [], removeLineKeys: ['line_2'] },
        now,
      ),
    ).toBe('checking');
    const sent = await sendFoundWork(
      t.db,
      seeded.first,
      { jobId, byPartyId: handyman, extraWorkId: found.extraWorkId },
      { ...notices, quoteLinkUrl: (linkToken) => `${API}${quoteLinkPath(linkToken)}` },
    );
    expect(sent.status).toBe('proposed');
    const before = await page(token);
    expect(before.extraWork?.extraWorkId).toBe(found.extraWorkId);
    expect(before.extraWork?.payerPage).toBe(true);
    expect(before.extraWork!.totalPence).toBeLessThan(before.booking!.paidPence);
    const offered = await one<{ id: string }>(`select quote_version_id as id from extra_work where id = $1`, [
      found.extraWorkId,
    ]);
    const invoiced = () =>
      one<{ total: number; status: string }>(
        `select total_gross_pence::int as total, status from invoices where job_id = $1 and status <> 'void'`,
        [jobId],
      );
    const invoiceBefore = await invoiced();

    const telling = createQuotePageRoutes({
      db: t.db,
      payments,
      notices,
      publicBaseUrl: API,
      webBaseUrl: WEB,
      documents,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      now: () => now,
      onError: (error) => errors.push(error),
    });
    const accept = () =>
      telling(
        new Request(`${API}${path('acceptExtraWork', token)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ extraWorkId: found.extraWorkId }),
        }),
      );
    const cards = () =>
      t.admin<{ id: string; context: unknown; resolution: string | null }>(
        `select id, context, resolution from exceptions where job_id = $1 and kind = 'below_paid'`,
        [jobId],
      );

    const refused = await accept();
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'below_paid' }]);
    const raised = await cards();
    expect(raised).toEqual([
      {
        id: expect.any(String) as string,
        context: { proposedTotalPence: before.extraWork!.totalPence, paidPence: before.booking!.paidPence },
        resolution: null,
      },
    ]);
    const onDesk = async () => (await exceptionsOf(jobId)).filter((item) => item.kind === 'below_paid');
    const shown = await onDesk();
    expect(shown).toEqual([
      expect.objectContaining({
        kind: 'below_paid',
        proposedTotalPence: before.extraWork!.totalPence,
        paidPence: before.booking!.paidPence,
      }),
    ]);

    const again = await accept();
    expect([again.status, await again.json()]).toEqual([409, { error: 'below_paid' }]);
    expect(await cards()).toEqual(raised);
    expect((await onDesk()).map((item) => item.id)).toEqual(shown.map((item) => item.id));

    expect(await one(`select status from extra_work where id = $1`, [found.extraWorkId])).toEqual({
      status: 'proposed',
    });
    expect(await one(`select status from quote_versions where id = $1`, [offered!.id])).toEqual({
      status: 'offered',
    });
    expect(await invoiced()).toEqual(invoiceBefore);
    expect((await page(token)).extraWork?.extraWorkId).toBe(found.extraWorkId);
    expect(errors).toEqual([]);
  });
});

describe('extra work on the payer approval page, behind handyman.handycam', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const noticesNow = () => ({ providers: texting, now: () => now });
  const quoteLinks = { quoteLinkUrl: (linkToken: string) => `${API}${quoteLinkPath(linkToken)}` };

  /** A job paid in full with the handyman on site. */
  async function onSite() {
    const { token, jobId, handyman } = await quoted();
    const started = await checkout(token, { ...DEPOSIT, paymentOption: 'pay_in_full' });
    const reference = referenceOf(started.payUrl);
    payments.settlePayment(reference, minutesOn(4));
    now = minutesOn(5);
    await webhook(reference);
    await customerSaidYes(t.db, seeded.first, jobId, new Date('2026-10-06T10:00:00Z'));
    for (const step of ['on_my_way', 'arrived'] as const)
      await reportProgress(t.db, seeded.first, { jobId, byPartyId: handyman, step }, noticesNow());
    return { token, jobId, handyman };
  }

  /** One extra line offered, as the customer's link shows it. */
  async function offered() {
    const job = await onSite();
    const proposal = await proposeExtraWork(
      t.db,
      seeded.first,
      {
        jobId: job.jobId,
        byPartyId: job.handyman,
        line: { title: 'Tighten the hinge', category: 'general_fixing', minutes: 5 },
      },
      { ...noticesNow(), ...quoteLinks },
    );
    expect(proposal.status).toBe('proposed');
    return { ...job, extraWorkId: proposal.extraWorkId };
  }

  const answerRoute = (route: 'acceptExtraWork' | 'declineExtraWork', token: string, extraWorkId: string) =>
    createQuotePageRoutes({
      db: t.db,
      payments,
      notices: noticesNow(),
      publicBaseUrl: API,
      webBaseUrl: WEB,
      documents,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      now: () => now,
    })(
      new Request(`${API}${path(route, token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ extraWorkId }),
      }),
    );
  const invoiceTotal = (jobId: string) =>
    one<{ total: number }>(
      `select total_gross_pence::int as total from invoices where job_id = $1 and status <> 'void'`,
      [jobId],
    );

  // HAO-2059's approved payer-page part, acceptance 1 and 2.
  it('marks the same waiting offer for the payer page only while the setting is on', async () => {
    const { token, extraWorkId } = await offered();
    const off = await page(token);
    expect(off.extraWork).toMatchObject({ extraWorkId });
    expect(off.extraWork?.payerPage).toBeUndefined();
    await withBusiness(t.db, seeded.first, (scope) => setHandycamEnabled(scope, true, TEST));
    const on = (await page(token)).extraWork;
    expect(on).toMatchObject({ extraWorkId, payerPage: true });
    // The page tells two lines of one name apart by the quote line's key.
    const keys = await t.admin<{ line_key: string }>(`select line_key from extra_work where id = $1`, [
      extraWorkId,
    ]);
    expect(on?.changes).toEqual([expect.objectContaining({ change: 'added', lineKey: keys[0]!.line_key })]);
  });

  it('keeps the original work through today’s decline route with the setting on', async () => {
    await withBusiness(t.db, seeded.first, (scope) => setHandycamEnabled(scope, true, TEST));
    const { token, jobId, extraWorkId } = await offered();
    const before = await invoiceTotal(jobId);
    const declined = await answerRoute('declineExtraWork', token, extraWorkId);
    expect(declined.status, JSON.stringify(await declined.clone().json())).toBe(200);
    expect((await page(token)).extraWork).toBeNull();
    expect(await one(`select status from extra_work where id = $1`, [extraWorkId])).toEqual({
      status: 'declined',
    });
    expect(await invoiceTotal(jobId)).toEqual(before);
  });

  it('approves through today’s accept route with the setting on, and the invoice grows to the shown total', async () => {
    await withBusiness(t.db, seeded.first, (scope) => setHandycamEnabled(scope, true, TEST));
    const { token, jobId, extraWorkId } = await offered();
    const shown = await page(token);
    expect(shown.extraWork?.payerPage).toBe(true);
    const accepted = await answerRoute('acceptExtraWork', token, extraWorkId);
    expect(accepted.status, JSON.stringify(await accepted.clone().json())).toBe(200);
    const after = QuotePageView.parse(await accepted.json());
    expect(after.extraWork).toBeNull();
    expect(after.quote!.totalPence).toBe(shown.extraWork!.totalPence);
    expect(await invoiceTotal(jobId)).toEqual({ total: shown.extraWork!.totalPence });
    expect(await one(`select status from extra_work where id = $1`, [extraWorkId])).toEqual({
      status: 'accepted',
    });
  });
});

describe('a concern about a paid job, and the trust line', () => {
  it('refuses a concern before she has paid, and raises one complaint once she has', async () => {
    const { token, jobId } = await quoted();
    const early = await post(path('concern', token), { reason: 'not_happy' });
    expect([early.status, await early.json()]).toEqual([409, { error: 'not_ready' }]);
    expect((await post(path('concern', token), { reason: 'refund' })).status).toBe(422);
    expect((await exceptionsOf(jobId)).filter((item) => item.kind === 'complaint')).toEqual([]);

    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.settlePayment(reference, minutesOn(2));
    now = minutesOn(3);
    expect(await (await webhook(reference)).json()).toEqual({ ok: true, outcome: 'booked' });

    const told = await post(path('concern', token), { reason: 'not_right' });
    expect(told.status).toBe(200);
    expect(QuotePageView.parse(await told.json()).state).toBe('accepted');
    expect((await exceptionsOf(jobId)).filter((item) => item.kind === 'complaint')).toMatchObject([
      { reason: 'not_right' },
    ]);

    // The same open complaint is the row already raised. A second reason does not open another.
    expect((await post(path('concern', token), { reason: 'not_happy' })).status).toBe(200);
    const complaints = (await exceptionsOf(jobId)).filter((item) => item.kind === 'complaint');
    expect(complaints).toMatchObject([{ reason: 'not_right' }]);
    expect(errors).toEqual([]);
  });

  it('keeps the first refund reason through pending retries and webhook completion', async () => {
    const { token, jobId } = await quoted();
    const reference = referenceOf((await checkout(token, DEPOSIT)).payUrl);
    payments.settlePayment(reference, minutesOn(2));
    now = minutesOn(3);
    expect((await webhook(reference)).status).toBe(200);
    expect((await post(path('concern', token), { reason: 'not_happy' })).status).toBe(200);
    const card = (await exceptionsOf(jobId)).find((item) => item.kind === 'complaint')!;
    const ben = {
      businessId: seeded.first.businessId,
      partyId: seeded.first.parties.operator,
      roles: ['operator' as const],
    };
    let completed = false;
    let request: Parameters<PaymentProvider['refundPayment']>[0] | undefined;
    const provider: PaymentProvider = {
      ...payments,
      async refundPayment(input) {
        request = input;
        const result = await payments.refundPayment(input);
        return completed ? result : { ...result, status: 'pending', succeededAt: null };
      },
      // The retry reads the same refund back under its key, still pending until the provider completes it.
      async findRefund(input) {
        const result = await payments.findRefund!(input);
        return completed || !result ? result : { ...result, status: 'pending', succeededAt: null };
      },
      readWebhook(delivery) {
        const event = payments.readWebhook(delivery);
        if (!event || event === 'ignored') return event;
        if (!request) return null;
        return { ...event, type: 'payment.refunded', refundRequest: request };
      },
    };
    for (const reason of ['goodwill', 'complaint'] as const)
      await expect(
        resolveDeskException(
          t.db,
          ben,
          card.id,
          'refunded',
          now,
          'Agreed a goodwill refund.',
          null,
          null,
          500,
          provider,
          reason,
        ),
      ).rejects.toMatchObject({ status: 502, code: 'refund_failed' });
    completed = true;
    const refundRoutes = createQuotePageRoutes({
      db: t.db,
      documents,
      payments: provider,
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
      now: () => now,
    });
    const delivery = payments.webhookFor(reference, SECRET, now);
    const settled = await refundRoutes(
      new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
        method: 'POST',
        body: delivery.rawBody,
        headers: { [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
      }),
    );
    expect(await settled.json()).toEqual({ ok: true, outcome: 'refunded' });
    expect((await exceptionsOf(jobId)).find((item) => item.id === card.id)).toBeUndefined();
    const resolved = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ payload: schema.events.payload })
        .from(schema.events)
        .where(and(eq(schema.events.type, 'exception.resolved'), eq(schema.events.jobId, jobId))),
    );
    expect(resolved).toEqual([{ payload: { resolution: 'refunded', refundReason: 'goodwill' } }]);
  });

  it('prints the trust line only from settings the business has set', async () => {
    const { token } = await quoted();
    expect((await page(token)).trust).toBeUndefined();
    await withBusiness(t.db, seeded.first, async (scope) => {
      await setMoneySetting(scope, 'invoice.dbs', 'Identity checked', TEST);
      await setMoneySetting(scope, 'invoice.insured', 'Insured for the work', TEST);
      await setMoneySetting(scope, 'invoice.review_summary', 'Customers say the work is careful', TEST);
      await setMoneySetting(
        scope,
        'insurance.policy',
        {
          insurer: 'Example Mutual',
          validFrom: '2026-01-01',
          validUntil: '2026-12-31',
          limits: ['Public liability: £2,000,000'],
        },
        TEST,
      );
    });
    // Last in the file: these settings stay on the shared database.
    const shown = await page(token);
    expect(shown.trust).toEqual({
      identity: 'Identity checked',
      insured: 'Insured for the work',
      rating: 'Customers say the work is careful',
      insurance: {
        insurer: 'Example Mutual',
        validFrom: '2026-01-01',
        validUntil: '2026-12-31',
        limits: ['Public liability: £2,000,000'],
      },
    });
    expect(JSON.stringify(shown)).not.toContain('4.9');
    expect(JSON.stringify(shown)).not.toContain('You earn');

    // A policy that has run out is not shown as current proof; the other claims stay.
    now = new Date('2027-01-01T10:00:00Z');
    const lapsed = await page(token);
    expect(lapsed.trust?.insurance).toBeUndefined();
    expect(lapsed.trust?.identity).toBe('Identity checked');
  });
});

describe('while no payment provider is configured', () => {
  const unpaid = () =>
    createQuotePageRoutes({
      db: t.db,
      payments: null,
      documents,
      paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
      publicBaseUrl: API,
      webBaseUrl: WEB,
      now: () => now,
    });

  it('offers no date to book and pay, and refuses a checkout before any date is held', async () => {
    const { token, jobId } = await quoted();
    const routes = unpaid();
    const viewed = await routes(new Request(`${API}${path('view', token)}`));
    expect(viewed.status).toBe(200);
    const view = QuotePageView.parse(await viewed.json());
    expect(view.state).toBe('open');
    expect(view.dates).toEqual([]);

    const refused = await routes(
      new Request(`${API}${path('checkout', token)}`, {
        method: 'POST',
        body: JSON.stringify(DEPOSIT),
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect([refused.status, await refused.json()]).toEqual([503, { error: 'payments_not_configured' }]);
    expect(await t.admin(`select 1 from checkouts where job_id = $1`, [jobId])).toEqual([]);
    expect(await t.admin(`select 1 from bookings where job_id = $1`, [jobId])).toEqual([]);
  });

  it('answers the provider’s webhook that payments are not configured, not that its signature failed', async () => {
    const rawBody = JSON.stringify({ id: 'evt_unconfigured', type: 'payment.succeeded' });
    const response = await unpaid()(
      new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
        method: 'POST',
        body: rawBody,
        headers: { [PAYMENT_SIGNATURE_HEADER]: signFakeWebhook(SECRET, rawBody, now) },
      }),
    );
    expect([response.status, await response.json()]).toEqual([503, { error: 'payments_not_configured' }]);
  });
});

describe('customer date change — rulings 136, 230, 252', () => {
  async function booked(day = WED) {
    const fixture = await quoted();
    const started = await checkout(fixture.token, { ...DEPOSIT, day });
    payments.settlePayment(referenceOf(started.payUrl), now);
    const [row] = await t.admin<{ provider_reference: string }>(
      `select provider_reference from checkouts where job_id = $1`,
      [fixture.jobId],
    );
    expect((await webhook(row!.provider_reference)).status).toBe(200);
    return fixture;
  }

  it('holds the proposed date without releasing the original, then moves once and adds the late fee once', async () => {
    const fixture = await booked();
    const before = await page(fixture.token);
    expect(before.dateChangeFeePence).toBe(1500); // Wednesday 09:00 UK is 22 hours from now.
    const originalBalance = before.booking!.balancePence;
    const response = await post(path('holdDateChange', fixture.token), { day: THU, slot: 'am' });
    expect(response.status).toBe(200);
    const held = (await response.json()) as { changeId: string; feePence: number };
    expect(held.feePence).toBe(1500);
    const competitor = await seedQuoteFixture(t.db, seeded.first, { handyman: fixture.handyman });
    const taken = await post(path('checkout', competitor.token), { ...DEPOSIT, day: THU });
    expect(taken.status).toBe(409);

    expect((await page(fixture.token)).booking!.days).toEqual([WED]);
    expect(
      await t.admin(`select status from bookings where job_id = $1 and status in ('held', 'confirmed')`, [
        fixture.jobId,
      ]),
    ).toHaveLength(2);
    const confirm = () =>
      post(path('confirmDateChange', fixture.token), { changeId: held.changeId, acceptedFeePence: 1500 });
    const changed = await confirm();
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({
      booking: { days: [THU], balancePence: originalBalance + 1500 },
    });
    expect((await confirm()).status).toBe(200);
    expect((await page(fixture.token)).booking!.balancePence).toBe(originalBalance + 1500);
    expect(
      await t.admin(
        `select * from queue.jobs where type = 'handyman.notify' and payload->>'subjectId' = $1`,
        [held.changeId],
      ),
    ).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('rejects confirmation of a superseded hold without moving or charging', async () => {
    const fixture = await booked();
    const before = await page(fixture.token);
    const first = await post(path('holdDateChange', fixture.token), { day: THU, slot: 'am' });
    const held = (await first.json()) as { changeId: string };
    const second = await post(path('holdDateChange', fixture.token), { day: THU, slot: 'pm' });
    expect(second.status).toBe(200);
    const stale = await post(path('confirmDateChange', fixture.token), {
      changeId: held.changeId,
      acceptedFeePence: 1500,
    });
    expect(stale.status).toBe(409);
    expect((await page(fixture.token)).booking).toEqual(before.booking);
  });

  it('an expired proposed hold leaves the old date and invoice intact', async () => {
    const fixture = await booked();
    const before = await page(fixture.token);
    const response = await post(path('holdDateChange', fixture.token), { day: THU, slot: 'pm' });
    const held = (await response.json()) as { changeId: string };
    now = minutesOn(21);
    const refused = await post(path('confirmDateChange', fixture.token), {
      changeId: held.changeId,
      acceptedFeePence: 1500,
    });
    expect(refused.status).toBe(409);
    const after = await page(fixture.token);
    expect(after.booking!.days).toEqual([WED]);
    expect(after.booking!.balancePence).toBe(before.booking!.balancePence);
  });
  it('moves for free more than 24 hours ahead and rejects a hold belonging to a different job', async () => {
    const fixture = await booked(THU);
    const other = await booked(THU);
    const before = await page(fixture.token);
    expect(before.dateChangeFeePence).toBe(0);
    const response = await post(path('holdDateChange', fixture.token), { day: '2026-10-09', slot: 'pm' });
    expect(response.status).toBe(200);
    const held = (await response.json()) as { changeId: string };
    const wrong = await post(path('confirmDateChange', other.token), {
      changeId: held.changeId,
      acceptedFeePence: 0,
    });
    expect(wrong.status).toBe(409);
    const moved = await post(path('confirmDateChange', fixture.token), {
      changeId: held.changeId,
      acceptedFeePence: 0,
    });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toMatchObject({
      booking: { days: ['2026-10-09'], slot: 'pm', balancePence: before.booking!.balancePence },
    });
    expect(errors).toEqual([]);
  });

  async function imported() {
    const fixture = await quoted();
    await withBusiness(t.db, seeded.first, async (scope) => {
      const imported = await recordImportedBooking(
        scope,
        {
          jobId: fixture.jobId,
          contractorPartyId: fixture.handyman,
          days: [THU],
          slot: 'am',
          minutes: 180,
          by: TEST,
        },
        now,
      );
      expect(imported.created).toBe(true);
      const [job] = await scope.tx
        .select({ stage: schema.jobs.stage })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, fixture.jobId)));
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'scheduled' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, fixture.jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: TEST,
        subjectId: fixture.jobId,
        payload: { from: job!.stage, to: 'scheduled' },
        idempotencyKey: `test:scheduled:${fixture.jobId}`,
        jobId: fixture.jobId,
      });
    });
    const view = await page(fixture.token);
    expect(view.dateChangeFeePence).toBeUndefined();
    return fixture;
  }

  it('shows no picker for a booking brought over with no checkout', async () => {
    await imported();
  });

  it('refuses to hold or confirm a new date for a booking with no paid checkout', async () => {
    const fixture = await imported();
    const before = await page(fixture.token);
    const hold = await post(path('holdDateChange', fixture.token), { day: '2026-10-09', slot: 'pm' });
    expect([hold.status, await hold.json()]).toEqual([409, { error: 'not_paid_online' }]);
    // A hold made another way (Ben, from the desk) is still not confirmed through the page.
    const held = await withBusiness(t.db, seeded.first, (scope) =>
      holdDateChange(scope, { jobId: fixture.jobId, day: '2026-10-09', slot: 'pm', by: TEST }, now),
    );
    const confirm = await post(path('confirmDateChange', fixture.token), {
      changeId: held.changeId,
      acceptedFeePence: held.feePence,
    });
    expect([confirm.status, await confirm.json()]).toEqual([409, { error: 'not_paid_online' }]);
    expect((await page(fixture.token)).booking).toEqual(before.booking);
    const kept = `select first_day::text as day from bookings where job_id = $1 and status = 'confirmed'`;
    expect(await t.admin(kept, [fixture.jobId])).toEqual([{ day: THU }]);
  });
});

describe('the welcome gift', () => {
  const giftSetting = (value: Record<string, unknown>) =>
    withBusiness(t.db, seeded.first, (scope) =>
      setQuotingSetting(
        scope,
        'quoting.welcome_gift',
        {
          enabled: true,
          firstTimeOnly: true,
          minQuotePence: 20_000,
          maxMinutes: 45,
          handymanPayBps: 10_000,
          ...value,
        },
        systemActor('test'),
      ),
    );
  /** A quoted job for a customer the business has had nothing from: the seeded one has a paid job. */
  const newcomer = async (rateCard = false) => {
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
    const customer = await seedFixtureCustomer(t.db, seeded.first);
    return {
      handyman,
      customer,
      ...(await seedQuoteFixture(t.db, seeded.first, {
        handyman,
        customer,
        ...(rateCard ? { choice: { explanation: 'The work and the gift', now: NOW } } : {}),
      })),
    };
  };
  const sealant = () =>
    one<{ id: string }>(`select id from skus where business_id = $1 and code = 'SEAL-BATH-01'`, [
      seeded.first.businessId,
    ]).then((row) => row!.id);

  it('is not offered to a customer the business has had a paid job from', async () => {
    const { token } = await quoted();
    expect((await page(token)).welcomeGift).toBeUndefined();
  });

  it('offers a first-time customer one small job in a category the quote does not have, from the old app’s rules', async () => {
    const { token } = await newcomer();
    const view = await page(token);
    // £204 clears the £200 floor; the tap is plumbing already quoted, so only the bath reseal fits.
    expect(view.welcomeGift).toEqual({
      options: [
        {
          id: await sealant(),
          label: expect.any(String),
          category: 'silicone_sealant',
          listPricePence: expect.any(Number),
          minutes: 45,
        },
      ],
      minQuotePence: 20_000,
    });
  });

  it.each([75, 105])('decides gift eligibility again after an edit to %i minutes', async (minutes) => {
    const { versionId, token } = await newcomer();
    const original = (await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, versionId)))!;
    const minQuotePence = original.totalPence + (minutes > 90 ? 1 : 0);
    await giftSetting({ minQuotePence });
    try {
      expect(Boolean((await page(token)).welcomeGift)).toBe(minutes < 90);
      const byPartyId = seeded.first.parties.operator;
      const input = { versionId, byPartyId, edit: { lines: [{ lineKey: 'line_2', minutes }] } };
      await approveOrEditQuote(t.db, seeded.first, input, now);
      expect(Boolean((await page(token)).welcomeGift)).toBe(minutes > 90);
    } finally {
      await giftSetting({});
    }
  });

  it('can offer a quoted category when the business allows it', async () => {
    const { token } = await newcomer();
    await giftSetting({ excludeQuotedCategories: false });
    expect((await page(token)).welcomeGift?.options.map((option) => option.category)).toContain(
      'plumbing_minor',
    );
  });

  it('neither offers nor grants work outside the assigned handyman’s skills', async () => {
    const { token, handyman } = await newcomer();
    const gift = await sealant();
    await withBusiness(t.db, seeded.first, (scope) =>
      setContractorProfile(
        scope,
        {
          partyId: handyman,
          skills: ['plumbing_minor'],
          radiusMiles: 10,
          by: systemActor('test'),
        },
        minutesOn(1),
      ),
    );
    expect((await page(token)).welcomeGift).toBeUndefined();
    for (const action of ['price', 'checkout'] as const) {
      const response = await post(path(action, token), action === 'price' ? { gift } : { ...DEPOSIT, gift });
      expect([response.status, await response.json()]).toEqual([409, { error: 'gift_unavailable' }]);
    }
  });

  it('is every rule the business’s: off, a higher floor, a shorter job', async () => {
    const { token } = await newcomer();
    await giftSetting({ enabled: false });
    expect((await page(token)).welcomeGift).toBeUndefined();
    await giftSetting({ minQuotePence: 30_000 });
    expect((await page(token)).welcomeGift).toBeUndefined();
    await giftSetting({ maxMinutes: 30 });
    expect((await page(token)).welcomeGift).toBeUndefined();
    await giftSetting({});
    expect((await page(token)).welcomeGift?.options).toHaveLength(1);
  });

  it('books the gift free with the deposit: its minutes in the diary, a task for him, a £0 line, and the discount on the ledger', async () => {
    const { token, jobId, handyman, versionId } = await newcomer();
    const gift = await sealant();
    const list = await one<{ price_pence: number }>(`select price_pence from skus where id = $1`, [gift]);
    // The days on offer are for the work with the gift.
    const priced = await post(path('price', token), { gift });
    expect(priced.status).toBe(200);

    const started = await checkout(token, { ...DEPOSIT, gift });
    // The customer pays the quote's deposit: the gift adds nothing to it.
    expect(started.amountPence).toBe(6_700);
    expect(await one(`select minutes from bookings where job_id = $1`, [jobId])).toEqual({
      // The work's 180, the gift's 45 and the materials trip, which stops at the half day.
      minutes: 240,
    });
    expect(
      await one(`select welcome_gift->>'skuId' as sku from checkouts where job_id = $1`, [jobId]),
    ).toEqual({
      sku: gift,
    });

    const reference = referenceOf(started.payUrl);
    payments.settlePayment(reference, minutesOn(4));
    now = minutesOn(5);
    expect((await webhook(reference)).status).toBe(200);

    // Sold at its list price and given as a discount the business funds, net of VAT: nothing was paid for it.
    const giftValue = list!.price_pence - Math.round(list!.price_pence / 6);
    expect(await ledger(jobId, 'welcome_gifts')).toBe(giftValue);
    expect(await ledger(jobId, 'sales')).toBe(5_584 + giftValue);
    expect(await ledger(jobId, 'provider_clearing')).toBe(6_700);
    // The invoice is the quote's: nothing for the gift.
    expect(await one(`select total_gross_pence from invoices where job_id = $1`, [jobId])).toEqual({
      total_gross_pence: 19_900,
    });
    expect(
      await t.admin(
        `select title, estimated_minutes from tasks where job_id = $1 and title like 'Welcome gift:%'`,
        [jobId],
      ),
    ).toEqual([{ title: expect.stringMatching(/^Welcome gift: /), estimated_minutes: 45 }]);

    const accepted = await page(token);
    expect(accepted.quote?.lines.at(-1)).toMatchObject({
      key: 'welcome_gift',
      pricePence: 0,
      giftListPricePence: list!.price_pence,
      category: 'silicone_sealant',
    });
    expect(accepted.quote?.totalPence).toBe(19_900);
    expect(accepted.quote?.estimatedMinutes).toBe(225);
    expect(accepted.welcomeGift).toBeUndefined();

    // His pay: the quote's, and his normal rate for the gift on top, funded by the business.
    const version = await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, versionId));
    const share = (version!.pricing as { handymanLabourSharePercent: number }).handymanLabourSharePercent;
    const pay = await withBusiness(t.db, seeded.first, (scope) => jobPay(scope, handyman, jobId));
    expect(pay!.approvedPayPence).toBe(
      payOf(version!, share) +
        welcomeGiftPayPence({
          listPricePence: list!.price_pence,
          vatPence: Math.round(list!.price_pence / 6),
          sharePercent: share,
          payBps: 10_000,
        }),
    );
    expect(pay!.approvedPayPence).toBeGreaterThan(payOf(version!, share));
  });

  it.each(['deposit_then_balance', 'pay_in_full'] as const)(
    'honors an exact live gift checkout after costs rise: %s',
    async (paymentOption) => {
      const { token, jobId, versionId } = await newcomer();
      const gift = await sealant();
      const request = { ...DEPOSIT, gift, paymentOption };
      const started = await checkout(token, request);
      await withBusiness(t.db, seeded.first, (scope) =>
        setCostAssumptions(
          scope,
          { ...DEFAULT_COST_ASSUMPTIONS, version: 2, providerFixedPence: 100_000 },
          systemActor('test'),
        ),
      );
      await giftSetting({ enabled: false });
      const reloaded = await page(token);
      expect(reloaded.checkout?.payUrl).toBe(started.payUrl);
      expect(reloaded.quote?.lines.at(-1)?.key).toBe('welcome_gift');
      const preview = await post(path('price', token), { gift });
      expect(preview.status).toBe(200);
      expect(await preview.json()).toHaveProperty('totalPence');
      const retried = await checkout(token, request);
      expect(retried).toEqual(started);
      const stored = (await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, versionId)))!;
      expect(stored.pricing).toMatchObject({ checkoutEconomics: { passed: false, grandfathered: true } });
      // The approved plan for quotes to send themselves (December 2026): an honoured old price below
      // the floor is a line in the founder's week, never a card.
      expect(await exceptionsOf(jobId)).not.toContainEqual(
        expect.objectContaining({ reason: 'quote_economics' }),
      );
      expect(
        await t.admin(
          `select subject_id from events where job_id = $1 and type = 'quote.below_floor_honoured'`,
          [jobId],
        ),
      ).toEqual([{ subject_id: versionId }]);
      expect(await t.admin('select id from checkouts where job_id = $1', [jobId])).toHaveLength(1);
      const changed = await post(path('price', token), {});
      expect(await changed.json()).toEqual({ needsConfirmation: true });
    },
  );

  it.each([
    { rateCard: false, paymentOption: 'deposit_then_balance' as const },
    { rateCard: true, paymentOption: 'pay_in_full' as const },
  ])(
    'includes the paid gift in revision and extra-work economics ($rateCard, $paymentOption)',
    async ({ rateCard, paymentOption }) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(NOW);
      try {
        routes = createQuotePageRoutes({
          db: t.db,
          payments,
          documents,
          paymentWebhookSecretFor: () => SECRET,
          publicBaseUrl: API,
          webBaseUrl: WEB,
          now: () => now,
          notices: { providers: texting, now: () => now },
          onError: (error) => errors.push(error),
        });
        await giftSetting({ minQuotePence: 0 });
        const fixture = await newcomer(rateCard);
        const { token, jobId, versionId, handyman } = fixture;
        const gift = await sealant();
        const priced = await post(path('price', token), { gift });
        const body: unknown = await priced.json();
        expect([priced.status, body]).toEqual([
          200,
          expect.objectContaining({ totalPence: expect.any(Number) }),
        ]);
        const selection = QuoteChoicePrice.parse(body);
        expect(selection.dates?.length).toBeGreaterThan(0);
        const day = selection.dates!.find((option) => option.day >= '2026-10-09')!;
        if (rateCard)
          await offerFlexDays(
            t.db,
            seeded.first,
            fixture,
            {
              pick_a_day: [
                { date: day.day, routeReason: 'A clear route', jobsThatDay: 0, addedDriveMinutes: 14 },
              ],
            },
            NOW,
          );
        const response = await post(path('checkout', token), {
          day: day.day,
          slot: day.slots[0]!,
          paymentOption,
          ...(rateCard ? { tier: 'pick_a_day' } : {}),
          gift,
        });
        const answer: unknown = await response.json();
        expect([response.status, answer]).toEqual([
          200,
          expect.objectContaining({ payUrl: expect.any(String) }),
        ]);
        const started = QuoteCheckoutStarted.parse(answer);
        const reference = referenceOf(started.payUrl);
        payments.settlePayment(reference, minutesOn(4));
        now = minutesOn(5);
        expect((await webhook(reference)).status).toBe(200);
        const stored = (await withBusiness(t.db, seeded.first, (scope) =>
          loadQuoteVersion(scope, versionId),
        ))!;
        const share = (stored.pricing as { handymanLabourSharePercent: number }).handymanLabourSharePercent;
        const grant = await one<{
          welcome_gift: { minutes: number; listPricePence: number; vatPence: number; handymanPayBps: number };
        }>('select welcome_gift from checkouts where job_id = $1', [jobId]);
        const giftPay = giftPayOf(grant!.welcome_gift, share, payRateCardOf(stored.pricing));
        const expected = payOf(stored, share) + giftPay;
        expect(
          (await withBusiness(t.db, seeded.first, (scope) => jobPay(scope, handyman, jobId)))
            ?.approvedPayPence,
        ).toBe(expected);
        await withBusiness(t.db, seeded.first, async (scope) => {
          const context = await loadEconomicsContext(scope, stored.pricing, share, jobId, versionId);
          expect(context.committedGiftPayPence).toBe(giftPay);
          const [invoice] = await scope.tx
            .select({ lines: schema.invoices.lines })
            .from(schema.invoices)
            .where(and(eq(schema.invoices.businessId, scope.businessId), eq(schema.invoices.jobId, jobId)));
          const economics = contributionBasis(context, {
            costLines: stored.lines,
            chargedLines: invoice!.lines,
            terms: { depositMaterialsBps: 10_000, depositLabourBps: 3000, payInFullDiscountBps: 0 },
            paymentOption,
          });
          expect(context.paidInvoice).toMatchObject({
            paymentOption,
            receiptsPence: [started.amountPence],
            lines: invoice!.lines,
            takenOff: [],
          });
          expect(economics.agreedContractorPayPence).toBe(expected);
          expect(economics.chargesPence).toEqual(
            [started.amountPence, economics.grossPence - started.amountPence].filter((amount) => amount > 0),
          );
        });
        const revision = await approveOrEditQuote(t.db, seeded.first, {
          versionId,
          byPartyId: seeded.first.parties.operator,
          edit: { lines: [{ lineKey: stored.lines[0]!.lineKey, minutes: stored.lines[0]!.minutes + 15 }] },
        });
        const revised = (await withBusiness(t.db, seeded.first, (scope) =>
          loadQuoteVersion(scope, revision.versionId),
        ))!;
        expect(revised.pricing).toMatchObject({
          economics: { base: { agreedContractorPayPence: payOf(revised, share) + giftPay } },
        });
        await customerSaidYes(t.db, seeded.first, jobId, new Date('2026-10-06T10:00:00Z'));
        for (const step of ['on_my_way', 'arrived'] as const)
          await reportProgress(
            t.db,
            seeded.first,
            { jobId, byPartyId: handyman, step },
            { providers: texting, now: () => now },
          );
        const extra = await proposeExtraWork(
          t.db,
          seeded.first,
          {
            jobId,
            byPartyId: handyman,
            line: { title: 'Paint a small patch', category: 'painting', minutes: 20 },
          },
          {
            providers: texting,
            now: () => now,
            quoteLinkUrl: (linkToken) => `${API}${quoteLinkPath(linkToken)}`,
          },
        );
        expect(extra.status).toBe('proposed');
        const offered = await one<{ id: string }>(
          "select id from quote_versions where quote_id = $1 and status = 'offered'",
          [stored.quoteId],
        );
        const version = (await withBusiness(t.db, seeded.first, (scope) =>
          loadQuoteVersion(scope, offered!.id),
        ))!;
        expect(version.pricing).toMatchObject({
          economics: { base: { agreedContractorPayPence: payOf(version, share) + giftPay } },
        });
        expect((await post(path('acceptExtraWork', token), { extraWorkId: extra.extraWorkId })).status).toBe(
          200,
        );
        const invoice = await one<{ total_gross_pence: number }>(
          "select total_gross_pence from invoices where job_id = $1 and status <> 'void'",
          [jobId],
        );
        expect(
          (await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, offered!.id)))?.pricing,
        ).toMatchObject({
          economics: {
            base: {
              agreedContractorPayPence: payOf(version, share) + giftPay,
              paymentOption,
              grossPence: invoice!.total_gross_pence,
              chargesPence: [started.amountPence, invoice!.total_gross_pence - started.amountPence],
            },
          },
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('refuses a gift that is not on offer, or one the jobs kept no longer earn, and holds nothing', async () => {
    const { token, jobId } = await newcomer();
    const unknown = await post(path('checkout', token), { ...DEPOSIT, gift: randomUUID() });
    expect([unknown.status, await unknown.json()]).toEqual([409, { error: 'gift_unavailable' }]);
    // Keeping only the tap comes to £93: under the floor.
    const under = await post(path('checkout', token), {
      ...DEPOSIT,
      gift: await sealant(),
      declined: ['line_2'],
    });
    expect([under.status, await under.json()]).toEqual([409, { error: 'gift_unavailable' }]);
    const priced = await post(path('price', token), { gift: await sealant(), declined: ['line_2'] });
    expect([priced.status, await priced.json()]).toEqual([409, { error: 'gift_unavailable' }]);
    expect(await t.admin(`select id from bookings where job_id = $1`, [jobId])).toEqual([]);
  });

  it('is for a new customer once: a paid job of theirs ends it, and so does a gift on another job', async () => {
    const first = await newcomer();
    const gift = await sealant();
    const started = await checkout(first.token, { ...DEPOSIT, gift });
    // A gift waiting on another of their jobs' payments is their one gift.
    const second = await seedQuoteFixture(t.db, seeded.first, {
      handyman: first.handyman,
      customer: first.customer,
      title: 'Another job',
    });
    expect((await page(second.token)).welcomeGift).toBeUndefined();
    const refused = await post(path('checkout', second.token), { ...DEPOSIT, day: THU, gift });
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'gift_unavailable' }]);

    payments.settlePayment(referenceOf(started.payUrl), minutesOn(4));
    now = minutesOn(5);
    await webhook(referenceOf(started.payUrl));
    const third = await seedQuoteFixture(t.db, seeded.first, {
      handyman: first.handyman,
      customer: first.customer,
      title: 'A third job',
    });
    expect((await page(third.token)).welcomeGift).toBeUndefined();
  });
});

/**
 * The seasonal offer's gift (HAO-723): a job tagged with the offer gets the offer's own gift rules
 * while the offer holds for its quote, and the welcome gift's own rules otherwise.
 */
describe('the seasonal offer’s gift', () => {
  const BY = systemActor('test');
  const DAY = 86_400_000;
  /** A quote's own `createdAt` is the database clock, so the offer's dates are set around the real time. */
  const around = (overrides: Record<string, unknown> = {}, gift: Record<string, unknown> = {}) => ({
    key: 'christmas-2026',
    name: 'Christmas offer',
    pageWords: 'Book a job over £100 and get one small job on us.',
    whatsappWords: 'Hi Handy, I’d like the Christmas offer',
    start: new Date(Date.now() - DAY).toISOString(),
    end: new Date(Date.now() + 30 * DAY).toISOString(),
    snow: true,
    gift: {
      minQuotePence: 10_000,
      firstTimeOnly: false,
      excludeQuotedCategories: true,
      maxMinutes: 45,
      handymanPayBps: 10_000,
      ...gift,
    },
    ...overrides,
  });
  const setOffer = (offer: Record<string, unknown>) =>
    withBusiness(t.db, seeded.first, (scope) => setOffers(scope, { offers: [offer] }, BY));
  const tag = (jobId: string) =>
    withBusiness(t.db, seeded.first, (scope) =>
      tagJobWithOffer(scope, {
        jobId,
        offerKey: 'christmas-2026',
        source: 'form',
        by: BY,
        at: NOW,
        whileLive: false,
      }),
    );
  const total = (versionId: string) =>
    withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, versionId)).then(
      (v) => v!.totalPence,
    );
  afterEach(() =>
    withBusiness(t.db, seeded.first, async (scope) => {
      await setOffers(scope, { offers: [] }, BY);
    }),
  );

  it('offers a returning offer contact the gift, named with the offer, once the job comes to the minimum', async () => {
    const { token, jobId, versionId } = await quoted();
    expect((await page(token)).welcomeGift).toBeUndefined();
    await setOffer(around({}, { minQuotePence: await total(versionId) }));
    expect((await page(token)).welcomeGift).toBeUndefined();
    await tag(jobId);
    const gift = (await page(token)).welcomeGift;
    expect(gift?.offerName).toBe('Christmas offer');
    expect(gift?.options.length).toBeGreaterThan(0);
  });

  // HAO-731 review: under customer picks nobody holds the job until it is paid, and the offer's gift still shows.
  it('offers an offer contact the gift before any handyman holds the job, and an untagged customer none', async () => {
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Pat Picks', NOW);
    const picks = await seedQuoteFixture(t.db, seeded.first, { handyman, lead: false });
    await withBusiness(t.db, seeded.first, async (scope) => {
      await vetHandyman(
        scope,
        { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: BY },
        NOW,
      );
      await judgeInstantPrice(scope, {
        quoteId: picks.quoteId,
        jobId: picks.jobId,
        scopeVersion: 1,
        modelConfident: true,
        note: null,
        lineConfidences: [0.95, 0.95],
        openQuestionImpacts: [],
        by: BY,
        attemptKey: `gift-picks:${picks.jobId}`,
        now: NOW,
      });
    });
    const approved = await approveOrEditQuote(t.db, seeded.first, {
      versionId: picks.versionId,
      byPartyId: seeded.first.parties.operator,
    });
    const total = await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, approved.versionId),
    ).then((v) => v!.totalPence);
    await setOffer(around({}, { minQuotePence: total }));
    expect((await page(picks.token)).welcomeGift).toBeUndefined();
    await tag(picks.jobId);
    const gift = (await page(picks.token)).welcomeGift;
    expect(gift?.offerName).toBe('Christmas offer');
    expect(gift?.options.length).toBeGreaterThan(0);
  });

  it('builds the no-handyman pool only from handymen cleared to take work, not one whose insurance has lapsed', async () => {
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Lena Lapsed', NOW);
    const picks = await seedQuoteFixture(t.db, seeded.first, { handyman, lead: false });
    await withBusiness(t.db, seeded.first, async (scope) => {
      await vetHandyman(
        scope,
        { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: BY },
        NOW,
      );
      await judgeInstantPrice(scope, {
        quoteId: picks.quoteId,
        jobId: picks.jobId,
        scopeVersion: 1,
        modelConfident: true,
        note: null,
        lineConfidences: [0.95, 0.95],
        openQuestionImpacts: [],
        by: BY,
        attemptKey: `gift-lapsed:${picks.jobId}`,
        now: NOW,
      });
    });
    const approved = await approveOrEditQuote(t.db, seeded.first, {
      versionId: picks.versionId,
      byPartyId: seeded.first.parties.operator,
    });
    const total = await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, approved.versionId),
    ).then((v) => v!.totalPence);
    await setOffer(around({}, { minQuotePence: total }));
    await tag(picks.jobId);
    expect((await page(picks.token)).welcomeGift?.options.length).toBeGreaterThan(0);
    // The insurance lapses: his trades no longer count, whatever his profile says.
    await withBusiness(t.db, seeded.first, (scope) =>
      vetHandyman(
        scope,
        { partyId: handyman, approved: true, insuredUntil: '2020-01-01', by: BY },
        new Date(NOW.getTime() + 60_000),
      ),
    );
    expect((await page(picks.token)).welcomeGift).toBeUndefined();
  });

  // HAO-1707: the New Year fix list's own £100 floor, read from the default calendar a business holds
  // until it sets its own, for a returning customer the offer brought, on a quote made in January.
  it('gives a returning New Year offer contact the gift on a £120 quote and none on a £90 one, and an untagged customer none', async () => {
    const JANUARY = new Date('2027-01-10T10:00:00Z');
    const { jobId, versionId, handyman } = await quoted();
    const untagged = await quoted();
    // No saved list, so the business holds the default calendar: the fallback this test is about.
    await t.admin(
      `delete from settings where key = 'marketing.offers' and business_id = '${seeded.first.businessId}'`,
    );
    await withBusiness(t.db, seeded.first, (scope) =>
      tagJobWithOffer(scope, {
        jobId,
        offerKey: NEW_YEAR_OFFER.key,
        source: 'form',
        by: BY,
        at: JANUARY,
        whileLive: true,
      }),
    );
    const version = await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, versionId));
    const giftOn = (job: string, pence: number) =>
      withBusiness(t.db, seeded.first, (scope) =>
        welcomeGiftOffer(scope, {
          jobId: job,
          customerPartyId: seeded.first.parties.customer,
          handymanPartyId: handyman,
          now: JANUARY,
          version: { createdAt: JANUARY, lines: [{ ...version!.lines[0]!, linePence: pence }] },
        }),
      );
    const offered = await giftOn(jobId, 12_000);
    expect(offered?.seasonalOffer).toEqual({ key: 'new-year-2027', name: 'New Year fix list' });
    expect(offered?.minQuotePence).toBe(10_000);
    expect(await giftOn(jobId, 9_000)).toBeNull();
    expect(await giftOn(untagged.jobId, 12_000)).toBeNull();
  });

  // HAO-1317: an offer the founder approved from the agent's draft reaches a quote through the same
  // gift rules, and the desk's current_offer words state the first-time rule the quote enforces.
  it('gives an approved offer draft’s gift to a new customer and none to a returning one, and the desk says it is first-time only', async () => {
    // One instant for the whole proof, taken before either quote exists: a quote's gift reads the
    // time it was made, so a quote made first could predate the offer's UK start day. The offer's
    // days, the approval, the tags, the quote page and the desk's words all read it.
    const at = new Date();
    now = at;
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
    const customer = await seedFixtureCustomer(t.db, seeded.first);
    const fresh = await seedQuoteFixture(t.db, seeded.first, { handyman, customer });
    const returning = await quoted();
    await withBusiness(t.db, seeded.first, (scope) => setOffers(scope, { offers: [] }, BY));
    const freshTotal = await total(fresh.versionId);
    await withBusiness(t.db, seeded.first, (scope) =>
      setQuotingSetting(
        scope,
        'quoting.welcome_gift',
        {
          enabled: true,
          firstTimeOnly: true,
          minQuotePence: freshTotal,
          maxMinutes: 45,
          handymanPayBps: 10_000,
        },
        BY,
      ),
    );
    const today = ukDay(at);
    const endDay = ukDay(new Date(at.getTime() + 5 * DAY));
    const owner = partyActor(seeded.first.parties.owner);
    await withBusiness(t.db, seeded.first, async (scope) => {
      const saved = await saveGrowthDraft(scope, {
        draft: {
          kind: 'offer',
          fields: {
            name: 'Drafted offer',
            pageWords: 'Book a job over {minimum} and get one small job on us.',
            whatsappWords: 'Hi Handy, I would like the drafted offer',
            startDay: today,
            endDay,
            snow: false,
          },
        },
        reason: {
          figures: [
            { source: 'paid_jobs_by_offer', label: 'Paid jobs', value: 1, jobIds: [seeded.first.jobId] },
          ],
        },
        by: agentActor('handy'),
        now: at,
        idempotencyKey: 'quote-gift-draft',
      });
      await approveGrowthDraft(scope, saved.id, owner, at, {
        publishOffer: async (offer) => {
          await saveOffer(
            scope,
            owner,
            at,
            { key: null, ...offer },
            { founder: true, minimumIn: offer.minimumIn },
          );
        },
        giftRevision: offerGiftRevision(await growthOfferGift(scope)),
      });
    });
    const key = (await withBusiness(t.db, seeded.first, (scope) => readOffers(scope))).offers[0]!.key;
    // The welcome gift now also fits the returning customer, so only the seasonal offer's own
    // first-time rule can keep the gift from her.
    await withBusiness(t.db, seeded.first, (scope) =>
      setQuotingSetting(
        scope,
        'quoting.welcome_gift',
        {
          enabled: true,
          firstTimeOnly: false,
          minQuotePence: freshTotal,
          maxMinutes: 45,
          handymanPayBps: 10_000,
        },
        BY,
      ),
    );
    for (const job of [fresh.jobId, returning.jobId]) {
      const tagged = await withBusiness(t.db, seeded.first, (scope) =>
        tagJobWithOffer(scope, { jobId: job, offerKey: key, source: 'form', by: BY, at, whileLive: false }),
      );
      expect(tagged.tagged).toBe(true);
    }
    expect((await page(fresh.token)).welcomeGift?.offerName).toBe('Drafted offer');
    expect((await page(returning.token)).welcomeGift).toBeUndefined();
    const words = await withBusiness(t.db, seeded.first, (scope) => knowledgeTokenValues(scope, at));
    expect(words.current_offer).toContain('first-time customers only');
    await withBusiness(t.db, seeded.first, (scope) =>
      setQuotingSetting(
        scope,
        'quoting.welcome_gift',
        { enabled: true, firstTimeOnly: true, minQuotePence: 20_000, maxMinutes: 45, handymanPayBps: 10_000 },
        BY,
      ),
    );
  });

  it('offers nothing when the quote comes to less than the offer’s minimum', async () => {
    const { token, jobId, versionId } = await quoted();
    await setOffer(around({}, { minQuotePence: (await total(versionId)) + 1 }));
    await tag(jobId);
    expect((await page(token)).welcomeGift).toBeUndefined();
  });

  it('refuses the gift at the checkout once the advertised close has passed, as it does today', async () => {
    const { token, jobId, versionId } = await quoted();
    await setOffer(around({}, { minQuotePence: await total(versionId) }));
    await tag(jobId);
    const gift = (await page(token)).welcomeGift!.options[0]!.id;
    await setOffer(
      around({ end: new Date(NOW.getTime() - DAY).toISOString(), start: '2026-09-01T00:00:00.000Z' }),
    );
    expect((await page(token)).welcomeGift).toBeUndefined();
    const response = await post(path('price', token), { gift });
    expect([response.status, await response.json()]).toEqual([409, { error: 'gift_unavailable' }]);
  });

  it('refuses the gift when the jobs the customer keeps come to less than the offer’s minimum, and holds nothing', async () => {
    const { token, jobId, versionId } = await quoted();
    await setOffer(around({}, { minQuotePence: await total(versionId) }));
    await tag(jobId);
    const gift = (await page(token)).welcomeGift!.options[0]!.id;
    const priced = await post(path('price', token), { gift, declined: ['line_2'] });
    expect([priced.status, await priced.json()]).toEqual([409, { error: 'gift_unavailable' }]);
    const under = await post(path('checkout', token), { ...DEPOSIT, gift, declined: ['line_2'] });
    expect([under.status, await under.json()]).toEqual([409, { error: 'gift_unavailable' }]);
    expect(await t.admin(`select id from bookings where job_id = $1`, [jobId])).toEqual([]);
    // Keeping every job, the same gift is taken.
    expect((await post(path('price', token), { gift })).status).toBe(200);
  });

  it('keeps the gift on a quote made while the offer was live after End now, and gives none to one made after it', async () => {
    const earlier = await quoted();
    await setOffer(around({}, { minQuotePence: await total(earlier.versionId) }));
    await tag(earlier.jobId);
    await setOffer(
      around(
        { endedAt: new Date(Date.now() + 1000).toISOString() },
        { minQuotePence: await total(earlier.versionId) },
      ),
    );
    expect((await page(earlier.token)).welcomeGift?.offerName).toBe('Christmas offer');
    const later = await quoted();
    await tag(later.jobId);
    await setOffer(
      around(
        { endedAt: new Date(Date.now() - 1000).toISOString() },
        { minQuotePence: await total(later.versionId) },
      ),
    );
    expect((await page(later.token)).welcomeGift).toBeUndefined();
  });
});

describe('a handyman whose diary is only typed days', () => {
  /** Wednesday 18 November 2026, 08:03 UTC: the moment the link went out. */
  const SENT = new Date('2026-11-18T08:03:00Z');
  const FIXTURE = systemActor('fixtures');
  const openCards = (jobId: string) =>
    t.admin<{ reason: string }>('select reason from exceptions where job_id = $1 and resolved_at is null', [
      jobId,
    ]);

  /** Callum, with no standing week, only the days he typed in, each eight to five. */
  async function callum(typed: string[]): Promise<QuoteFixture & { handyman: string }> {
    const handyman = await seedFixtureHandyman(
      t.db,
      seeded.first,
      'Callum Example',
      new Date('2026-11-01T09:00:00Z'),
    );
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (const dayOfWeek of [1, 2, 3, 4, 5])
        await setStandingDay(
          scope,
          {
            partyId: handyman,
            dayOfWeek,
            startTime: '09:00',
            endTime: '18:00',
            isActive: false,
            by: FIXTURE,
          },
          SENT,
        );
      for (const day of typed)
        await setTypedDay(
          scope,
          { partyId: handyman, day, isAvailable: true, startTime: '08:00', endTime: '17:00', by: FIXTURE },
          SENT,
        );
    });
    return {
      handyman,
      ...(await seedQuoteFixture(t.db, seeded.first, {
        handyman,
        choice: { explanation: 'Move the bed', now: SENT },
      })),
    };
  }

  it('offers his next day at the ordinary price, not as Priority, when it is days away', async () => {
    now = SENT;
    const fixture = await callum(['2026-11-23', '2026-12-10', '2026-12-11']);
    const view = await page(fixture.token, 'open');
    expect(view.state).toBe('open');
    expect(view.dates.map((d) => d.day)).toEqual(['2026-11-23', '2026-12-10', '2026-12-11']);
    const tiers = view.quote!.dateTiers;
    // Monday is five days off: his next day, not a premium one. Pick a Day offers it.
    expect(tiers.find((tier) => tier.tier === 'priority')).toBeUndefined();
    expect(tiers.find((tier) => tier.tier === 'pick_a_day')!.days.map((d) => d.day)).toEqual(['2026-11-23']);
    expect(await openCards(fixture.jobId)).toEqual([]);
  });

  // The approved plan for quotes to send themselves (December 2026): running out of days is no
  // card; it is recorded, for the founder's week.
  it('records that no tier has a day, with no card, though his diary has days further off', async () => {
    now = SENT;
    const fixture = await callum(['2026-12-10', '2026-12-11']);
    const view = await page(fixture.token, 'open');
    expect(view.dates.map((d) => d.day)).toEqual(['2026-12-10', '2026-12-11']);
    expect(view.quote!.dateTiers.flatMap((tier) => tier.days)).toEqual([]);
    expect(await openCards(fixture.jobId)).toEqual([]);
    expect(
      await t.admin(`select subject_id from events where job_id = $1 and type = 'quote.no_dates_found'`, [
        fixture.jobId,
      ]),
    ).toEqual([{ subject_id: fixture.versionId }]);
  });
});

// Intent (ruled 3 Dec 2026): every job with parts we supply, such as a tap, keeps 30 minutes in the
// diary for a materials trip, at the same price.
describe('a quote with parts we supply', () => {
  /** The tap, whose cartridge we supply: alone, or beside shelves and a door that need no part of ours. */
  const job = async (tapMinutes: number, tapOnly = true) => {
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
    const fixture = await seedQuoteFixture(t.db, seeded.first, {
      handyman,
      tapMinutes,
      choice: { explanation: 'The dripping tap.', tapOnly, now: NOW },
    });
    return { handyman, ...fixture };
  };
  const booked = async (fixture: QuoteFixture, declined?: string[]) => {
    // Past Priority's 48 hours, so an ordinary booking.
    const started = await checkout(fixture.token, {
      ...DEPOSIT,
      day: '2026-10-12',
      ...(declined ? { declined } : {}),
    });
    const [row] = await t.admin<{ minutes: number; slot: string }>(
      `select minutes, slot from bookings where job_id = $1`,
      [fixture.jobId],
    );
    return { ...row!, started };
  };
  const chargesATrip = () =>
    withBusiness(t.db, seeded.first, (scope) =>
      setQuotingSetting(
        scope,
        'quoting.price_factors',
        {
          structural_costs: {
            enabled: true,
            version: 1,
            attendanceFeePence: 0,
            materialCollectionFeePence: 1_000,
            travelBands: [],
          },
        },
        systemActor('test'),
      ),
    );

  it('books a two-hour tap job for two and a half hours, at the same price with the collection fee on', async () => {
    const plain = (await page((await job(120)).token, 'open')).quote!;
    await chargesATrip();
    const fixture = await job(120);
    const quote = (await page(fixture.token, 'open')).quote!;
    expect(quote.totalPence).toBe(plain.totalPence);
    expect(quote.estimatedMinutes).toBe(120);
    expect((await booked(fixture)).minutes).toBe(150);
    // What matching and customer picks read of the job says the same.
    expect(await withBusiness(t.db, seeded.first, (scope) => jobNeeds(scope, fixture.jobId))).toMatchObject({
      minutes: 150,
    });
  });

  it('books only the work where she leaves out the line with our part', async () => {
    const fixture = await job(120, false);
    await page(fixture.token, 'open');
    // The shelves' 90 minutes and the door's 45.
    expect((await booked(fixture, ['line_1'])).minutes).toBe(135);
  });

  it('still offers and books a four-hour job as a half day', async () => {
    const fixture = await job(240);
    const view = await page(fixture.token, 'open');
    expect(view.dates.find((d) => d.day === '2026-10-12')?.slots).toEqual(['am', 'pm']);
    expect(await booked(fixture)).toMatchObject({ minutes: 240, slot: 'am' });
  });

  it('keeps as many minutes as the business sets', async () => {
    await withBusiness(t.db, seeded.first, (scope) =>
      setAvailabilitySetting(scope, 'scheduling.collection_minutes', 45, systemActor('test')),
    );
    const fixture = await job(120);
    await page(fixture.token, 'open');
    expect((await booked(fixture)).minutes).toBe(165);
  });

  // The booking's four hours had no room for the trip. Extra work makes it a longer job, which has.
  it('counts the trip in full once extra work makes a four-hour job longer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    try {
      const { token, jobId, handyman } = await job(240);
      const notices = { providers: texting, now: () => now };
      const telling = createQuotePageRoutes({
        db: t.db,
        payments,
        paymentWebhookSecretFor: (businessId) => secrets.get(businessId) ?? null,
        publicBaseUrl: `${API}/`,
        webBaseUrl: WEB,
        now: () => now,
        onError: (error) => errors.push(error),
        documents,
        notices,
      });
      const started = await checkout(token, { ...DEPOSIT, day: '2026-10-12' });
      const reference = referenceOf(started.payUrl);
      payments.settlePayment(reference, minutesOn(4));
      now = minutesOn(5);
      const delivery = payments.webhookFor(reference, SECRET, now);
      await telling(
        new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
          method: 'POST',
          body: delivery.rawBody,
          headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
        }),
      );
      await customerSaidYes(t.db, seeded.first, jobId, new Date('2026-10-06T10:00:00Z'));
      for (const step of ['on_my_way', 'arrived'] as const)
        await reportProgress(t.db, seeded.first, { jobId, byPartyId: handyman, step }, notices);
      const proposed = await proposeExtraWork(
        t.db,
        seeded.first,
        {
          jobId,
          byPartyId: handyman,
          line: { title: 'Board over the hole', category: 'general_fixing', minutes: 60 },
        },
        { ...notices, quoteLinkUrl: (linkToken) => `${API}${quoteLinkPath(linkToken)}` },
      );
      const accepted = await telling(
        new Request(`${API}${path('acceptExtraWork', token)}`, {
          method: 'POST',
          body: JSON.stringify({ extraWorkId: proposed.extraWorkId }),
          headers: { 'content-type': 'application/json' },
        }),
      );
      expect(accepted.status).toBe(200);
      expect(await one(`select minutes from bookings where job_id = $1`, [jobId])).toEqual({ minutes: 330 });
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * Customer picks keeps the customer's quote page abilities: a named offer is on the lines she keeps.
 * Her checkout on his price charges only those lines, at his price, and her declined line is recorded
 * as declined, exactly as on any checkout. Of an either-or pair, Handy's price and his offer are on
 * the option she keeps, and he times both; once she keeps one, the Feed shows and counts that one.
 * A day he is offered, and a day his offer holds, can be booked whichever of the two she keeps, and
 * only a handyman who can do both may offer.
 * Invented people; the fake payment provider; no model.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  QuotePicksView,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import {
  addFeedComment,
  feedMine,
  feedPicksOf,
  listFeedComments,
  makeOffer,
  memoryObjectStore,
  postJobToFeed,
  readFeed,
  reviseJobPost,
  setContractorProfile,
  setFeedGuess,
  tidyJobPost,
  vetHandyman,
} from '@handy-os/orchestration';
import { judgeInstantPrice, listOwnPrices, loadQuoteForJob, loadQuoteVersion } from '@handy-os/quoting';
import {
  addDays,
  confirmBooking,
  holdSlot,
  loadJobBooking,
  setAvailabilitySetting,
  setTypedDay,
  ukDay,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const NOW = new Date('2026-10-06T10:00:00Z');
const BY = systemActor('kept-lines-test');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

/** Every handyman this file has vetted, so a test about open days can stand the others down. */
const everyone: string[] = [];

/** A vetted handyman near the property, whose skills cover the fixtures' work. */
async function vetted(name: string): Promise<string> {
  const handyman = await seedFixtureHandyman(t.db, business, name, NOW);
  everyone.push(handyman);
  await withBusiness(t.db, business, async (scope) => {
    const [property] = await scope.tx
      .select({ latitude: schema.properties.latitude, longitude: schema.properties.longitude })
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.businessId, scope.businessId),
          eq(schema.properties.id, business.propertyId),
        ),
      );
    await setContractorProfile(
      scope,
      {
        partyId: handyman,
        skills: ['plumbing', 'shelving', 'plumbing_minor', 'silicone_sealant', 'door_fitting', 'general'],
        radiusMiles: 10,
        base:
          property?.latitude != null && property.longitude != null
            ? { latitude: property.latitude, longitude: property.longitude }
            : null,
        by: BY,
      },
      new Date(NOW.getTime() + 60_000),
    );
    await vetHandyman(scope, { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW);
  });
  return handyman;
}

const vettedSam = () => vetted('Sam Sample');

/** The fixture's quote as customer picks sells it: Handy's price, open to offers. */
async function onSale(sam: string, quote: Partial<Parameters<typeof seedQuoteFixture>[2]> = {}) {
  const fixture = await seedQuoteFixture(t.db, business, { handyman: sam, lead: false, ...quote });
  await withBusiness(t.db, business, (scope) =>
    judgeInstantPrice(scope, {
      quoteId: fixture.quoteId,
      jobId: fixture.jobId,
      scopeVersion: 1,
      modelConfident: false,
      note: null,
      lineConfidences: [0.6, 0.6],
      openQuestionImpacts: ['high'],
      by: BY,
      attemptKey: `kept-lines:${fixture.jobId}`,
      now: NOW,
    }),
  );
  const handy = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, fixture.jobId)))!
    .current!;
  const pricePence = Math.round((handy.totalPence * 1.05) / 100) * 100;
  return { fixture, handy, pricePence };
}

/** Sam's offer on it, 5% over Handy's price, whole pounds, on a day his diary has free. */
async function offered(
  sam: string,
  quote: Partial<Parameters<typeof seedQuoteFixture>[2]> = {},
  partMinutes?: number[],
) {
  const { fixture, handy, pricePence } = await onSale(sam, quote);
  await withBusiness(t.db, business, (scope) =>
    makeOffer(
      scope,
      {
        jobId: fixture.jobId,
        contractorPartyId: sam,
        pricePence,
        day: addDays(ukDay(NOW), 2),
        slot: 'am',
        extra: 'Bleed the radiators',
        ...(partMinutes ? { partMinutes } : {}),
      },
      NOW,
    ),
  );

  const payments = createFakePaymentProvider({ now: () => NOW });
  const routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    notices: { providers: createFakeProviders(), now: () => NOW },
    paymentWebhookSecretFor: () => 'kept-lines-test-secret',
    publicBaseUrl: API,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => NOW,
  });
  const path = (route: keyof typeof QUOTE_PAGE_ROUTES) =>
    QUOTE_PAGE_ROUTES[route].replace(':token', fixture.token);
  const picks = async (query = '') =>
    QuotePicksView.parse(await (await routes(new Request(`${API}${path('picks')}${query}`))).json());
  const view = await picks();
  const offer = view.offers.find((o) => o.handyman.firstName === 'Sam')!;
  expect(offer, 'his offer is on her page').toBeDefined();
  const book = async (declined: string[]) => {
    const response = await routes(
      new Request(`${API}${path('bookOffer').replace(':offerId', offer.offerId)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paymentOption: 'deposit_then_balance', declined }),
      }),
    );
    expect([response.status, response.status === 200 ? null : await response.clone().text()]).toEqual([
      200,
      null,
    ]);
    QuoteCheckoutStarted.parse(await response.json());
    // His price is the quote that stands, and what the open checkout charges.
    const picked = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, fixture.jobId)))!
      .current!;
    const [checkout] = await t.admin<{ lines: { grossPence: number }[] }>(
      `select lines from checkouts where business_id = $1 and job_id = $2 and status = 'open'`,
      [business.businessId, fixture.jobId],
    );
    return { picked, charged: checkout!.lines.reduce((sum, line) => sum + line.grossPence, 0) };
  };
  /** Handy's own price on the kept lines, booked as the page's Book button does. */
  const bookInstant = (body: Record<string, unknown>) =>
    routes(
      new Request(`${API}${path('bookInstant')}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  /** The provider's signed webhook saying a checkout's payment went through. */
  const pay = (payUrl: string) => {
    const reference = payUrl.split('/').at(-1)!;
    payments.settlePayment(reference, NOW);
    const delivery = payments.webhookFor(reference, 'kept-lines-test-secret', NOW);
    return routes(
      new Request(`${API}/webhooks/payments/${business.businessId}`, {
        method: 'POST',
        headers: { [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
        body: delivery.rawBody,
      }),
    );
  };
  return { fixture, handy, pricePence, view, picks, book, bookInstant, pay };
}

/** Her page on the job, and the booking of Handy's price its Book button makes. */
async function sold(sam: string, quote: Partial<Parameters<typeof seedQuoteFixture>[2]> = {}) {
  const { fixture, handy } = await onSale(sam, quote);
  const payments = createFakePaymentProvider({ now: () => NOW });
  const routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    notices: { providers: createFakeProviders(), now: () => NOW },
    paymentWebhookSecretFor: () => 'kept-lines-test-secret',
    publicBaseUrl: API,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => NOW,
  });
  const path = (route: keyof typeof QUOTE_PAGE_ROUTES) =>
    QUOTE_PAGE_ROUTES[route].replace(':token', fixture.token);
  const picks = async (query = '') =>
    QuotePicksView.parse(await (await routes(new Request(`${API}${path('picks')}${query}`))).json());
  const bookInstant = (body: Record<string, unknown>) =>
    routes(
      new Request(`${API}${path('bookInstant')}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  /** Books Handy's price on the lines she keeps, on the first day Pick a Day offers her. */
  const book = async (declined: string[]) => {
    const page = QuotePageView.parse(await (await routes(new Request(`${API}${path('view')}`))).json());
    const pickADay = page.quote!.dateTiers.find((tier) => tier.tier === 'pick_a_day')!;
    const response = await bookInstant({
      tier: 'pick_a_day',
      day: pickADay.days[0]!.day,
      slot: pickADay.days[0]!.slots[0],
      paymentOption: 'deposit_then_balance',
      declined,
    });
    expect([response.status, response.status === 200 ? null : await response.clone().text()]).toEqual([
      200,
      null,
    ]);
    QuoteCheckoutStarted.parse(await response.json());
    const picked = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, fixture.jobId)))!
      .current!;
    const [checkout] = await t.admin<{ lines: { grossPence: number }[] }>(
      `select lines from checkouts where business_id = $1 and job_id = $2 and status = 'open'`,
      [business.businessId, fixture.jobId],
    );
    return { picked, charged: checkout!.lines.reduce((sum, line) => sum + line.grossPence, 0) };
  };
  return { fixture, handy, picks, book, bookInstant };
}

it('charges a named offer on the lines she keeps, at his price, and records her declined line', async () => {
  const { fixture, handy, pricePence, book } = await offered(await vettedSam());

  // She keeps the tap and declines the shelves.
  const shelves = handy.lines.find((line) => /shel/i.test(line.description))!;
  const { picked, charged } = await book([shelves.lineKey]);

  // The checkout charges its kept line only. A kept line is charged as its parts (labour,
  // materials): together, the line at his price.
  expect(picked.totalPence).toBe(pricePence);
  const keptLine = picked.lines.find((line) => line.lineKey !== shelves.lineKey)!;
  expect(charged).toBe(keptLine.linePence);
  expect(charged).toBeLessThan(pricePence);
  // Her answer is on the record: the shelves are declined, the tap kept.
  const answered = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, fixture.jobId)))!
    .current!;
  expect(answered.lines.find((line) => line.lineKey === shelves.lineKey)?.status).toBe('declined');
}, 120_000);

// The founder's choice for a customer who asks for a price two ways: the quote shows both as
// either-or lines and the customer keeps one.
it('prices Handy’s price on the either-or option she picks, and books that one', async () => {
  const { picks, book } = await sold(await vettedSam(), {
    threeLines: true,
    choice: { explanation: 'A tap, shelves and a door, one of two ways.', now: NOW, doorOption: true },
  });
  const view = await picks();
  const other = await picks('?declined=line_3');
  // The other way of doing the door is the dearer: the price on the page moves up with it.
  expect(other.instant!.totalPence).toBeGreaterThan(view.instant!.totalPence);

  const { picked, charged } = await book(['line_3']);
  expect(charged).toBe(other.instant!.totalPence);
  expect(picked.lines.map((line) => [line.lineKey, line.status])).toEqual([
    ['line_1', 'accepted'],
    ['line_2', 'accepted'],
    ['line_4', 'accepted'],
  ]);
}, 120_000);

// The captain's choice on review: the handyman times the either-or option like any line.
it('has him time the either-or option on the Feed, adding it to no total', async () => {
  const sam = await vettedSam();
  const { fixture } = await onSale(sam, {
    threeLines: true,
    choice: { explanation: 'A tap, shelves and a door, one of two ways.', now: NOW, doorOption: true },
  });
  await withBusiness(t.db, business, (scope) => postJobToFeed(scope, fixture.jobId, NOW));
  const [row] = await t.admin<{ id: string }>(
    `select id from feed_posts where business_id = $1 and job_id = $2`,
    [business.businessId, fixture.jobId],
  );
  const postId = row!.id;
  await withBusiness(t.db, business, async (scope) => {
    for (const [part, minutes] of [60, 90, 45, 120].entries())
      await setFeedGuess(scope, { postId, partyId: sam, part, minutes });
  });
  const feed = await withBusiness(t.db, business, (scope) =>
    readFeed(scope, { partyId: sam, plays: true }, { limit: 20 }, { store: memoryObjectStore() }),
  );
  const post = feed.posts.find((item) => item.id === postId)!;
  expect(post.parts.map((part) => [part.title, part.insteadOf])).toEqual([
    ['Fix the dripping kitchen tap', undefined],
    ['Put up three shelves', undefined],
    ['Ease the sticking back door', undefined],
    ['Rehang the back door on new hinges', 2],
  ]);
  expect(post.yourTotalMinutes).toBe(195);
}, 120_000);

/** The job's post, made now, and one handyman's view of it. */
async function posted(jobId: string) {
  await withBusiness(t.db, business, (scope) => postJobToFeed(scope, jobId, NOW));
  const [row] = await t.admin<{ id: string }>(
    `select id from feed_posts where business_id = $1 and job_id = $2`,
    [business.businessId, jobId],
  );
  const postId = row!.id;
  const time = (partyId: string, times: ReadonlyArray<readonly [part: number, minutes: number]>) =>
    withBusiness(t.db, business, async (scope) => {
      for (const [part, minutes] of times) await setFeedGuess(scope, { postId, partyId, part, minutes });
    });
  const seenBy = async (partyId: string) =>
    (
      await withBusiness(t.db, business, (scope) =>
        readFeed(scope, { partyId, plays: true }, { limit: 20 }, { store: memoryObjectStore() }),
      )
    ).posts.find((item) => item.id === postId)!;
  return { postId, time, seenBy };
}

/** A photo she sent, with the desk's description of it, as the Feed reads one. */
async function photoOf(jobId: string, description: string): Promise<string> {
  const documentId = randomUUID();
  const conversationId = randomUUID();
  const caseFileId = randomUUID();
  const partyId = business.parties.customer;
  await withBusiness(t.db, business, async (scope) => {
    const { businessId } = scope;
    const record = (
      type: 'document.recorded' | 'conversation.opened' | 'casefile.opened',
      subjectId: string,
      payload: Record<string, unknown>,
    ) =>
      appendEvent(scope, {
        type,
        actor: BY,
        subjectId,
        payload: payload as never,
        idempotencyKey: `kept-lines:${type}:${subjectId}`,
        jobId,
      });
    await scope.tx.insert(schema.documents).values({
      id: documentId,
      businessId,
      kind: 'customer_photo',
      storageKey: `fixtures/${businessId}/${jobId}/door.jpg`,
      durability: 'local_only',
      retentionClass: 'job_record',
      jobId,
      partyId,
    });
    await record('document.recorded', documentId, { kind: 'customer_photo' });
    await scope.tx.insert(schema.conversations).values({ id: conversationId, businessId, partyId, jobId });
    await record('conversation.opened', conversationId, { partyId });
    await scope.tx.insert(schema.caseFiles).values({
      id: caseFileId,
      businessId,
      conversationId,
      partyId,
      jobId,
      stage: 'scoping',
      openedAt: NOW,
      record: {
        facts: [
          {
            key: 'media_image',
            value: description,
            source: { kind: 'media_description', mediaId: documentId },
          },
        ],
      },
    });
    await record('casefile.opened', caseFileId, { conversationId, partyId });
  });
  return documentId;
}

// The founder's choice on the Feed: once she keeps one of the two, the post shows and counts that one.
it('shows and counts on the Feed only the option she keeps, for every handyman who timed it', async () => {
  const sam = await vettedSam();
  const jo = await vetted('Jo Sample');
  const { fixture, book } = await sold(sam, {
    threeLines: true,
    choice: { explanation: 'A tap, shelves and a door, one of two ways.', now: NOW, doorOption: true },
  });
  const photo = await photoOf(fixture.jobId, 'a back door hanging on rusted hinges');
  const { postId, time, seenBy } = await posted(fixture.jobId);
  await time(sam, [
    [0, 60],
    [1, 90],
    [2, 45],
    [3, 120],
  ]);
  // Jo has timed the tap, the shelves and the new hinges, not the easing.
  await time(jo, [
    [0, 30],
    [1, 30],
    [3, 100],
  ]);
  await withBusiness(t.db, business, (scope) =>
    addFeedComment(scope, {
      postId,
      reader: { partyId: sam, plays: true },
      body: 'Hinges look tired.',
      now: NOW,
    }),
  );
  const before = await seenBy(jo);
  expect([before.revealed, before.timedBy, before.parts.length]).toEqual([false, 1, 4]);

  // She keeps the new hinges: the easing is passed over.
  await book(['line_3']);

  const post = await seenBy(sam);
  expect(post.parts.map((part) => [part.part, part.title, part.insteadOf, part.yourMinutes])).toEqual([
    [0, 'Fix the dripping kitchen tap', undefined, 60],
    [1, 'Put up three shelves', undefined, 90],
    [3, 'Rehang the back door on new hinges', undefined, 120],
  ]);
  expect(post.parts[2]!.guesses.map((guess) => guess.minutes)).toEqual([120, 100]);
  expect(post.yourTotalMinutes).toBe(270);
  expect(post.totals.map((total) => total.minutes)).toEqual([270, 160]);
  expect(post.latestComment!.saidMinutes).toBe(270);
  expect(post.media.map((item) => [item.documentId, item.part])).toEqual([[photo, 3]]);
  // The hinges are on the kept way's own quote line.
  expect(post.parts[2]!.supply?.note).toMatch(/^You bring .*hinge/i);
  const comments = await withBusiness(t.db, business, (scope) =>
    listFeedComments(scope, postId, { partyId: sam, plays: true }, { store: memoryObjectStore() }),
  );
  expect(comments.map((comment) => comment.saidMinutes)).toEqual([270]);
  // He is not asked for a time on the way she passed over.
  const jos = await seenBy(jo);
  expect([jos.guessed, jos.revealed, jos.timedBy, jos.yourTotalMinutes]).toEqual([true, true, 2, 160]);
}, 120_000);

it('names the option she keeps where the post is titled from it', async () => {
  const sam = await vettedSam();
  const { fixture, book } = await sold(sam, {
    title: 'New enquiry',
    choice: { explanation: 'A door, one of two ways.', now: NOW, doorOption: true, doorOnly: true },
  });
  const { postId, seenBy } = await posted(fixture.jobId);
  expect((await seenBy(sam)).title).toBe('Ease the sticking back door');
  // The post already reads as the quote does, so neither pass over it writes it again, and what the
  // pick is read by is kept.
  await expect(
    withBusiness(t.db, business, (scope) => tidyJobPost(scope, { postId, by: BY, now: NOW })),
  ).resolves.toBe('unchanged');
  await expect(
    withBusiness(t.db, business, (scope) =>
      reviseJobPost(scope, { jobId: fixture.jobId, versionId: fixture.versionId, by: BY, now: NOW }),
    ),
  ).resolves.toBe('unchanged');

  await book(['line_3']);

  const post = await seenBy(sam);
  expect(post.title).toBe('Rehang the back door on new hinges');
  expect(post.parts.map((part) => [part.part, part.title, part.insteadOf])).toEqual([
    [1, 'Rehang the back door on new hinges', undefined],
  ]);
}, 120_000);

/**
 * The two-way door with a 105 minute tap: the counted lines come to a half day exactly (240 minutes),
 * and keeping the other way of the door takes 15 minutes more.
 */
const PAST_A_HALF_DAY = {
  threeLines: true,
  tapMinutes: 105,
  choice: { explanation: 'A tap, shelves and a door, one of two ways.', now: NOW, doorOption: true },
};

const heldFor = (jobId: string) =>
  t.admin<{ slot: string; minutes: number }>(
    `select slot, minutes from bookings where business_id = $1 and job_id = $2 and status = 'held'`,
    [business.businessId, jobId],
  );

// A bug: an offer her page showed as bookable was refused at checkout as unavailable, because the
// part of the day held did not suit the time of the way she kept.
it.each([
  ['the longer way, on an offer sent with no times of his own', 'line_3', undefined, 'full_day', 255],
  ['the shorter way, on a day his own times hold whole', 'line_4', [105, 90, 45, 60], 'am', 240],
])(
  'books %s',
  async (_way, passedOver, partMinutes, slot, minutes) => {
    const { fixture, book } = await offered(await vettedSam(), PAST_A_HALF_DAY, partMinutes);
    expect(await heldFor(fixture.jobId)).toEqual([{ slot: 'full_day', minutes: 255 }]);

    await book([passedOver]);

    expect(await heldFor(fixture.jobId)).toEqual([{ slot, minutes }]);
  },
  120_000,
);

it('offers him no half day for a job whose longer way needs a whole one', async () => {
  const sam = await vettedSam();
  const { fixture } = await onSale(sam, PAST_A_HALF_DAY);
  // Tomorrow he works the morning only.
  const tomorrow = addDays(ukDay(NOW), 1);
  await withBusiness(t.db, business, (scope) =>
    setTypedDay(
      scope,
      { partyId: sam, day: tomorrow, isAvailable: true, startTime: '09:00', endTime: '13:00', by: BY },
      NOW,
    ),
  );

  const picks = await withBusiness(t.db, business, (scope) =>
    feedPicksOf(scope, { jobId: fixture.jobId, postedAt: NOW }, { partyId: sam, plays: true }, NOW),
  );

  expect(picks!.days![0]).toEqual({ day: addDays(ukDay(NOW), 2), slot: 'full_day' });
}, 120_000);

// A bug: Priority was sized on the lines she had not yet swapped, so keeping the longer way showed
// Priority on a half day that the longer way does not fit, and its checkout then refused it.
it('shows Priority only where the way she keeps fits the open day, as its checkout does', async () => {
  const sam = await vettedSam();
  const { picks, bookInstant } = await sold(sam, PAST_A_HALF_DAY);
  await withBusiness(t.db, business, async (scope) => {
    for (const other of everyone.filter((id) => id !== sam))
      await vetHandyman(
        scope,
        { partyId: other, approved: false, insuredUntil: '2027-11-01', by: BY },
        new Date(NOW.getTime() + 120_000),
      );
  });
  // Tomorrow is his one open day within 48 hours, and a morning only.
  const [tomorrow, after] = [addDays(ukDay(NOW), 1), addDays(ukDay(NOW), 2)];
  await withBusiness(t.db, business, async (scope) => {
    await setTypedDay(
      scope,
      { partyId: sam, day: tomorrow, isAvailable: true, startTime: '09:00', endTime: '13:00', by: BY },
      NOW,
    );
    await setTypedDay(scope, { partyId: sam, day: after, isAvailable: false, by: BY }, NOW);
  });
  const asPriority = {
    tier: 'priority',
    paymentOption: 'deposit_then_balance',
    startWithinCancellationPeriod: true,
  };

  // The half-day way fits the morning.
  expect((await picks()).instant!.priority).not.toBeNull();
  // The longer way needs a whole day, which none within 48 hours has: not offered, and not sold.
  expect((await picks('?declined=line_4')).instant!.priority).not.toBeNull();
  expect((await picks('?declined=line_3')).instant!.priority).toBeNull();
  const refused = await bookInstant({ ...asPriority, declined: ['line_3'] });
  expect([refused.status, await refused.json()]).toEqual([409, { error: 'slot_unavailable' }]);
}, 120_000);

it('opens the job to no handyman who cannot do one of the two ways', async () => {
  const sam = await vettedSam();
  const { fixture } = await onSale(sam, {
    choice: {
      explanation: 'A door, one of two ways.',
      now: NOW,
      doorOnly: true,
      doorOption: { category: 'carpentry' },
    },
  });
  const picks = await withBusiness(t.db, business, (scope) =>
    feedPicksOf(scope, { jobId: fixture.jobId, postedAt: NOW }, { partyId: sam, plays: true }, NOW),
  );
  expect(picks).toMatchObject({ state: 'unavailable', action: 'none', why: 'not_eligible' });
}, 120_000);

// Keeping room in each day: bookings already made stay where they are. A day held for a payment
// under way was made without the room now asked, so paying for it must not lose it.
it('keeps the day she is paying for when the room kept between jobs is raised before she pays', async () => {
  const sam = await vettedSam();
  const { fixture, bookInstant, pay } = await offered(sam);
  const day = addDays(ukDay(NOW), 3);
  const between = (minutes: number) =>
    withBusiness(t.db, business, (scope) =>
      setAvailabilitySetting(scope, 'scheduling.between_jobs_minutes', minutes, BY),
    );
  await withBusiness(t.db, business, async (scope) => {
    for (const other of everyone.filter((id) => id !== sam))
      await vetHandyman(
        scope,
        { partyId: other, approved: false, insuredUntil: '2027-11-01', by: BY },
        new Date(NOW.getTime() + 180_000),
      );
  });
  await between(0);
  // Another job fills the morning but for exactly the three hours of hers.
  const neighbour = await seedQuoteFixture(t.db, business, { handyman: sam });
  await withBusiness(t.db, business, async (scope) => {
    const held = await holdSlot(
      scope,
      { jobId: neighbour.jobId, contractorPartyId: sam, day, slot: 'am', minutes: 60, by: BY },
      NOW,
    );
    await confirmBooking(scope, { bookingId: held.bookingId, by: BY }, NOW);
  });
  const pressed = await bookInstant({ day, slot: 'am', paymentOption: 'deposit_then_balance' });
  expect(pressed.status).toBe(200);
  const { payUrl } = QuoteCheckoutStarted.parse(await pressed.json());
  await between(45);

  expect((await pay(payUrl)).status).toBe(200);

  expect(await withBusiness(t.db, business, (scope) => loadJobBooking(scope, fixture.jobId))).toMatchObject({
    contractorPartyId: sam,
    firstDay: day,
    slot: 'am',
    status: 'held',
  });
  await between(45);
}, 120_000);

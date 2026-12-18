/**
 * Customer picks keeps the customer's quote page abilities: Handy's price is on the lines she keeps.
 * Of an either-or pair it is on the option she picks, and a handyman times both; once she keeps one,
 * the Feed shows and counts that one. Priority is sized on the way she keeps, and only a handyman who
 * can do both ways may take the job.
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
  feedPicksOf,
  memoryObjectStore,
  postJobToFeed,
  readFeed,
  reviseJobPost,
  setContractorProfile,
  setFeedGuess,
  tidyJobPost,
  vetHandyman,
} from '@handy-os/orchestration';
import { addIdentifier } from '@handy-os/identity';
import { judgeInstantPrice, loadQuoteForJob } from '@handy-os/quoting';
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
import { seedFixtureCustomer, seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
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
  return { fixture, handy };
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
  return { fixture, handy, picks, book, bookInstant, pay };
}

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

// The captain's choice on review: the either-or option is a part like any line, left out of totals.
it('shows the either-or option as a part of its own on the Feed, adding its time to no total', async () => {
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
  // Read as the desk: while she is paying, the Feed sends her photo to no handyman.
  const desk = await withBusiness(t.db, business, (scope) =>
    readFeed(
      scope,
      { partyId: business.parties.operator, plays: false },
      { limit: 20 },
      { store: memoryObjectStore() },
    ),
  );
  const atDesk = desk.posts.find((item) => item.id === postId)!;
  expect(atDesk.media.map((item) => [item.documentId, item.part])).toEqual([[photo, 3]]);
  // The hinges are on the kept way's own quote line.
  expect(post.parts[2]!.supply?.note).toMatch(/^You bring .*hinge/i);
  // Jo has no time on the way she passed over, and still counts as having timed the post.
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
  choice: {
    explanation: 'A tap, shelves and a door, one of two ways.',
    now: NOW,
    // No part to order: that withholds Priority by itself, and here only the visit's length may.
    doorOption: { allowances: [] },
  },
};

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
    feedPicksOf(scope, { jobId: fixture.jobId }, { partyId: sam, plays: true }, NOW),
  );
  expect(picks).toMatchObject({ state: 'unavailable', action: 'none', why: 'not_eligible' });
}, 120_000);

// Keeping room in each day: bookings already made stay where they are. A day held for a payment
// under way was made without the room now asked, so paying for it must not lose it.
it('keeps the day she is paying for when the room kept between jobs is raised before she pays', async () => {
  const sam = await vettedSam();
  const { fixture, bookInstant, pay } = await sold(sam);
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
  // Another job fills the morning but for exactly hers: three hours, and 30 minutes for the tap's trip.
  const neighbour = await seedQuoteFixture(t.db, business, { handyman: sam });
  await withBusiness(t.db, business, async (scope) => {
    const held = await holdSlot(
      scope,
      { jobId: neighbour.jobId, contractorPartyId: sam, day, slot: 'am', minutes: 30, by: BY },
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
    status: 'confirmed',
  });
  await between(45);
}, 120_000);

// The unticked marketing box rides Handy's price booking too (rule O6): consent is recorded for the
// customer who ticked it and for nobody who did not.
it.each([
  [true, 1],
  [undefined, 0],
] as const)(
  'with the box ticked as %s on Handy’s price, records %i marketing consents',
  async (ticked, n) => {
    const sam = await vettedSam();
    // A customer of their own with a phone and no STOP: the seeded one holds a STOP, which keeps a tick out.
    const customer = await seedFixtureCustomer(t.db, business);
    await withBusiness(t.db, business, (scope) =>
      addIdentifier(scope, {
        partyId: customer,
        address: { kind: 'phone_e164', value: `+4477009009${ticked ? '61' : '62'}` },
        source: 'test',
        by: BY,
      }),
    );
    const { fixture, bookInstant, pay } = await sold(sam, { customer });
    // Every live marketing consent of the business, with the person whose address holds it.
    const consents = () =>
      t.admin<{ id: string; party_id: string; channel: string }>(
        `select c.id, i.party_id, c.channel from consents c
           join party_identifiers i on i.business_id = c.business_id and i.id = c.party_identifier_id
          where c.business_id = $1 and c.kind = 'consent' and c.scope = 'marketing' and c.lifted_at is null`,
        [business.businessId],
      );
    const [job] = await t.admin<{ customer: string }>(
      `select customer_party_id as customer from jobs where business_id = $1 and id = $2`,
      [business.businessId, fixture.jobId],
    );
    const known = new Set((await consents()).map((c) => c.id));
    const pressed = await bookInstant({
      day: addDays(ukDay(NOW), 3),
      slot: 'am',
      paymentOption: 'deposit_then_balance',
      ...(ticked ? { marketingConsent: true } : {}),
    });
    expect(pressed.status).toBe(200);
    expect((await pay(QuoteCheckoutStarted.parse(await pressed.json()).payUrl)).status).toBe(200);
    // The booking itself went through, and the consent is the paying customer's own, on the web form.
    expect(
      await t.admin(`select status from bookings where business_id = $1 and job_id = $2`, [
        business.businessId,
        fixture.jobId,
      ]),
    ).toEqual([{ status: 'confirmed' }]);
    // Only the ticked box adds a consent, and it is the paying customer's own, from the web form: no
    // other person in the business gains one.
    const added = (await consents()).filter((c) => !known.has(c.id));
    expect(added).toEqual(
      n === 1 ? [{ id: expect.any(String), party_id: job!.customer, channel: 'form' }] : [],
    );
  },
  120_000,
);

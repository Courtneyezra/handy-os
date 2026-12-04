/**
 * Intent: the reported defect that cleared desk cards come back.
 * A card Ben clears on the desk stays cleared unless something new happens on that job.
 * Each case: the card is up, Ben clears it through the desk's own action, nothing new happens except
 * the system's or the customer's ordinary reads, and the desk's queue is read again.
 * Beside each, the control: when something new does happen, Ben has a card again.
 */
import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { createQuotePageRoutes } from '@handy-os/api';
import { receiveMessage, setConversationControl } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { seedFixtureHandyman, seedQuoteFixture } from '../../apps/api/src/quote-fixtures';
import { partyActor, QUOTE_PAGE_ROUTES, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import {
  closeFile,
  createCaseFile,
  holdItem,
  loadCaseFile,
  missingFor,
  quoteHeldForPerson,
  raiseException,
  saveCaseFile,
} from '@handy-os/desk';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { setStandingDay } from '@handy-os/scheduling';
import { watchCustomerWaiting, workDeskQueue } from '@handy-os/worker';
import { resolveDeskException } from '../../apps/api/src/actions/exceptions';
import { exceptionsQueue } from '../../apps/api/src/views/desk';

const NOW = new Date('2026-10-06T10:00:00Z');
const BY = systemActor('test');

async function setUp() {
  const t = await createTestDatabase();
  onTestFinished(() => t.close());
  const business = (await seedTestBusinesses(t.db)).first;
  let clock = NOW.getTime();
  const now = () => new Date(clock);
  const ben = {
    businessId: business.businessId,
    partyId: business.parties.operator,
    roles: ['operator' as const],
  };
  return {
    t,
    business,
    now,
    later: (minutes: number) => void (clock += minutes * 60_000),
    /** What Ben's desk shows for one job: the card's reason, and the id the screen uses. */
    cards: (jobId: string) =>
      withBusiness(t.db, business, async (scope) =>
        (await exceptionsQueue(scope, now())).items
          .filter((item) => item.job?.jobId === jobId)
          .map((item) => ({ id: item.id, reason: 'reason' in item ? item.reason : item.kind })),
      ),
    clear: (id: string) => resolveDeskException(t.db, ben, id, 'cleared', now(), 'Dealt with it'),
  };
}

it('a quote with no day to book: the customer opens the same page again', async () => {
  const s = await setUp();
  const handyman = await seedFixtureHandyman(s.t.db, s.business, 'Test Handyman One', NOW);
  const { token, jobId } = await seedQuoteFixture(s.t.db, s.business, { handyman });
  const works = (isActive: boolean, minute: number) =>
    withBusiness(s.t.db, s.business, async (scope) => {
      for (const dayOfWeek of [1, 2, 3, 4, 5])
        await setStandingDay(
          scope,
          { partyId: handyman, dayOfWeek, startTime: '09:00', endTime: '18:00', isActive, by: BY },
          new Date(NOW.getTime() + minute * 60_000 + dayOfWeek * 1000),
        );
    });
  const routes = createQuotePageRoutes({
    db: s.t.db,
    payments: createFakePaymentProvider({ now: s.now }),
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => 'synthetic-secret',
    publicBaseUrl: 'https://api.example.invalid',
    webBaseUrl: 'https://web.example.invalid',
    now: s.now,
  });
  await works(false, 0);
  const opensPage = async () =>
    expect(
      (
        await routes(
          new Request(`https://api.example.invalid${QUOTE_PAGE_ROUTES.view.replace(':token', token)}`),
        )
      ).status,
    ).toBe(200);

  await opensPage();
  const [card] = await s.cards(jobId);
  expect(card?.reason).toBe('no_bookable_dates');
  await s.clear(card!.id);
  expect(await s.cards(jobId)).toEqual([]);
  s.later(5);
  // Control: the clocks pass and nobody opens the page.
  expect(await s.cards(jobId)).toEqual([]);
  await opensPage();
  expect(await s.cards(jobId), 'the cleared card is back').toEqual([]);
  // New: the handyman has days again, the customer sees them, and then they run out.
  s.later(5);
  await works(true, 15);
  await opensPage();
  expect(await s.cards(jobId)).toEqual([]);
  s.later(5);
  await works(false, 20);
  await opensPage();
  expect((await s.cards(jobId)).map((c) => c.reason)).toEqual(['no_bookable_dates']);
}, 120_000);

it.each([
  ['one record', false],
  // The job's earlier record was closed with its change still held, as the thirty-day rule closes one.
  ['two records of the job', true],
])(
  'a quote frozen by two changes held on %s: one close settles both and opens the quote',
  async (_, split) => {
    const s = await setUp();
    const handyman = await seedFixtureHandyman(s.t.db, s.business, 'Test Handyman Two', NOW);
    const { jobId } = await seedQuoteFixture(s.t.db, s.business, { handyman });
    const change = (asked: string, exception?: 'complaint') => ({
      approver: { kind: 'human' as const, id: 'ben' },
      asked,
      reason: `scope_changed:${randomUUID()}: possible amendment`,
      missing: missingFor('lead_turn_failed'),
      ...(exception ? { exception } : {}),
    });
    /** Holds each change on a new conversation record of the job's, or on the one given. */
    const hold = (changes: ReturnType<typeof change>[], onFile?: string) =>
      withBusiness(s.t.db, s.business, async (scope) => {
        let stored = onFile ? await loadCaseFile(scope, onFile) : null;
        if (!stored) {
          const file = structuredClone((await loadCaseFile(scope, s.business.caseFileId))!.file);
          file.id = randomUUID();
          file.stage = 'quoted';
          // The seeded record's own holds belong to its own job.
          file.held = [];
          stored = await createCaseFile(scope, {
            file,
            conversationId: s.business.conversationId,
            jobId,
            partyId: s.business.parties.customer,
            by: partyActor(s.business.parties.operator),
          });
        }
        for (const one of changes) {
          const item = holdItem(stored.file, one);
          if (!item.ok) throw new Error(item.reason);
        }
        await saveCaseFile(scope, stored, { by: BY, now: NOW });
        return stored.file.id;
      });
    const frozen = () =>
      withBusiness(s.t.db, s.business, async (scope) =>
        (await exceptionsQueue(scope, s.now())).items.flatMap((item) =>
          item.kind === 'held' && item.reason === 'quote_frozen' ? [item] : [],
        ),
      );
    const hidden = () => withBusiness(s.t.db, s.business, (scope) => quoteHeldForPerson(scope, jobId));

    const first = await hold([change('Two blinds please')]);
    if (split)
      await withBusiness(s.t.db, s.business, async (scope) => {
        const stored = (await loadCaseFile(scope, first))!;
        const closed = closeFile(stored.file, 'done', { why: 'The quote went stale', staleQuote: true });
        if (!closed.ok) throw new Error(closed.reason);
        await saveCaseFile(scope, stored, { by: BY, now: NOW });
      });
    const current = await hold([change('And white ones')], split ? undefined : first);
    const [card, ...more] = await frozen();
    expect(more).toEqual([]);
    // Ben reads everything the close will settle before he presses it.
    expect(card?.recovery?.request).toBe('Two blinds please');
    expect(card?.recovery?.alsoAsked).toEqual(['And white ones']);
    await s.clear(card!.id);
    expect(await frozen(), 'a second frozen card took its place').toEqual([]);
    expect(await hidden(), 'the quote is still hidden with no card for it').toBe(false);

    // New: a further change after his close is his again, and a complaint held beside it stays held.
    await hold([change('A shelf as well'), change('This is not good enough', 'complaint')], current);
    const [again] = await frozen();
    expect(again?.recovery?.request).toBe('A shelf as well');
    expect(again?.recovery?.alsoAsked).toBeUndefined();
    await s.clear(again!.id);
    expect(await frozen()).toEqual([]);
    const left = await withBusiness(s.t.db, s.business, async (scope) =>
      (await loadCaseFile(scope, current))!.file.held.map((item) => item.asked),
    );
    expect(left).toEqual(['This is not good enough']);
  },
  120_000,
);

it.each([1, 2, 3])(
  'customer waiting, %i message(s), a person on the thread: one clear is enough',
  async (messages) => {
    const s = await setUp();
    const { t, business, now, later } = s;
    await withBusiness(t.db, business, (scope) =>
      setConversationControl(scope, {
        conversationId: business.conversationId,
        control: 'human',
        by: BY,
        at: now(),
      }),
    );
    const waiting = () =>
      withBusiness(t.db, business, async (scope) =>
        (await exceptionsQueue(scope, now())).items.filter(
          (item) => 'reason' in item && item.reason === 'communication_customer_waiting',
        ),
      );
    const send = async (n: number) => {
      later(1);
      const turn = await receiveMessage(
        t.db,
        business,
        {
          channel: 'whatsapp',
          from: business.customerPhone,
          to: business.businessPhone,
          body: `When can you come? (${n})`,
          providerMessageId: randomUUID(),
        },
        { now },
      );
      expect(turn.outcome).toBe('recorded');
      await workDeskQueue(t.db, business, {
        providers: createFakeProviders(),
        now,
        quietMs: 0,
        desk: { client: new FakeModelClient({ router: () => routerReading() }) },
        caseRouter: true,
      });
      later(5);
      await watchCustomerWaiting(t.db, business, { now: now() });
    };
    for (let n = 1; n <= messages; n++) await send(n);
    expect(await waiting()).toHaveLength(1);
    let clears = 0;
    for (let cards = await waiting(); cards.length && clears < 9; cards = await waiting()) {
      await s.clear(cards[0]!.id);
      clears++;
      expect(await waiting()).toEqual([]);
      // Nothing arrives; the watch runs again, as it does every 20 seconds.
      later(1);
      await watchCustomerWaiting(t.db, business, { now: now() });
    }
    expect(clears, 'times Ben had to clear it').toBe(1);
    // New: they write again after the close, and that message is carded.
    await send(messages + 1);
    expect(await waiting()).toHaveLength(1);
  },
  120_000,
);

// What a card put aside on the desk is compared against: a message can land on it without a new card.
it('every card of a customer says when they were last heard from', async () => {
  const { t, business, cards } = await setUp();
  // After anything the seeded history holds, which is dated by the database's own clock.
  const sent = new Date('2099-01-05T10:00:00Z');
  await withBusiness(t.db, business, (scope) =>
    raiseException(scope, {
      kind: 'held',
      reason: 'regulated_work',
      key: `held:regulated_work:${business.conversationId}`,
      context: {},
      jobId: business.jobId,
      conversationId: business.conversationId,
      by: BY,
    }),
  );
  expect(await cards(business.jobId)).toHaveLength(1);
  const turn = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: business.customerPhone,
      to: business.businessPhone,
      body: 'Any news?',
      providerMessageId: randomUUID(),
    },
    { now: () => sent },
  );
  expect(turn.outcome).toBe('recorded');
  const items = await withBusiness(
    t.db,
    business,
    async (scope) => (await exceptionsQueue(scope, sent)).items,
  );
  const theirs = items.filter((item) => item.customerPartyId === business.parties.customer);
  expect(theirs.length).toBeGreaterThan(0);
  expect(theirs.map((item) => item.customerHeardAt)).toEqual(theirs.map(() => sent.toISOString()));
}, 120_000);

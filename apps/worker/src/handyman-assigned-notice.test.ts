/** Ruling 276: the customer hears the handyman's first name when he takes her job, once, through the gate. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conversationOf, receiveMessage, setConversationControl } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions } from '@handy-os/desk';
import { addIdentifier, createParty, loadPrincipal } from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import {
  assignByOperator,
  reassignAcceptedJob,
  respondToOffer,
  startOfferChain,
} from '@handy-os/orchestration';
import { addTestHandyman, addTestJob, createFakeNotifier } from '@handy-os/orchestration/testing';
import { and, eq } from 'drizzle-orm';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

const TEST = systemActor('handyman-assigned-test');
const NOW = new Date('2026-10-13T10:00:00Z'); // a Tuesday morning
const SID = `HX${'7'.repeat(32)}`;
let t: TestDatabase;
let business: SeededBusiness;
let serial = 600;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

const inside = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);

/** A worker with the production handlers over fake channels. */
function workerWith(providers: FakeProviders | null) {
  return createWorker({
    db: t.db,
    handlers: queueHandlers({
      db: t.db,
      notifier: createFakeNotifier(),
      payments: createFakePaymentProvider(),
      providers,
    }),
    clock: () => NOW,
  });
}

/** An invented customer with an offered job, and the handyman it is offered to. */
async function fixture(opts: { handymanName?: string; offered?: boolean } = {}) {
  const phone = `+447700900${serial++}`;
  const customer = await inside(async (scope) => {
    const id = await createParty(scope, { displayName: 'Invented Customer', createdFrom: 'staff', by: TEST });
    await addIdentifier(scope, {
      partyId: id,
      address: { kind: 'phone_e164', value: phone },
      source: 'test',
      by: TEST,
    });
    return id;
  });
  const skill = `test_${randomUUID()}`;
  const handyman = await addTestHandyman(t.db, business, {
    skills: [skill],
    now: NOW,
    displayName: opts.handymanName ?? 'Dave Example',
  });
  const next = await addTestHandyman(t.db, business, { skills: [skill], now: NOW, displayName: 'Sam Other' });
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: customer,
    skills: [skill],
    priced: true,
  });
  const candidates = [handyman, next].map((contractorPartyId) => ({
    contractorPartyId,
    skills: [skill],
    distanceMiles: 1,
    firstFreeDay: '2026-10-14',
    freeDays: 2,
  }));
  const match = async (_scope: BusinessScope, query: { exclude?: readonly string[] }) =>
    candidates.filter((c) => !query.exclude?.includes(c.contractorPartyId));
  const offerId =
    opts.offered === false
      ? null
      : await inside(async (scope) => {
          const step = await startOfferChain(scope, { jobId, by: TEST }, NOW, { match });
          if (step.outcome !== 'offered') throw new Error('fixture needs an offer');
          return step.offerId;
        });
  const accept = () =>
    inside(async (scope) => {
      const answered = await respondToOffer(
        scope,
        { offerId: offerId!, response: 'accepted', by: (await loadPrincipal(scope, handyman))! },
        NOW,
        { match },
      );
      if (answered.response !== 'accepted') throw new Error('expected acceptance');
      return answered.assignmentId;
    });
  /** She writes on WhatsApp, which opens her 24-hour window. */
  const writes = async (words: string) => {
    const arrived = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: phone,
        to: business.businessPhone,
        body: words,
        providerMessageId: `SM${randomUUID()}`,
      },
      { now: () => NOW },
    );
    if (arrived.outcome !== 'recorded') throw new Error('fixture needs a recorded turn');
    return arrived;
  };
  return { customer, phone, handyman, next, jobId, accept, writes, match };
}

const toHer = (providers: FakeProviders, phone: string) =>
  providers.messaging.sent.filter((wire) => wire.to === phone);

/** Ben's cards about this notice, apart from the handyman's own notices. */
const noticeCards = async (jobId: string) =>
  (await inside((scope) => listOpenExceptions(scope))).filter(
    (card) =>
      card.jobId === jobId &&
      'refusal' in card.context &&
      typeof card.context.refusal === 'string' &&
      card.context.refusal.startsWith('handyman_assigned_'),
  );

describe("ruling 276: the customer hears the handyman's name", () => {
  it('tells her once on WhatsApp when he accepts, however often the queue runs', async () => {
    const f = await fixture();
    await f.writes('Hi, any news on the tap?');
    const assignmentId = await f.accept();
    const providers = createFakeProviders(randomUUID());
    const worker = workerWith(providers);
    await worker.runDue();
    expect(toHer(providers, f.phone)).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        body: "Good news, Dave's taking your job and will be in touch shortly.",
      }),
    ]);
    expect(toHer(providers, f.phone)[0]).not.toHaveProperty('template');
    await worker.runDue();
    // A redelivered job is safe to run twice: the gate's record answers it.
    await queueHandlers({
      db: t.db,
      notifier: createFakeNotifier(),
      payments: createFakePaymentProvider(),
      providers,
    })['customer.handyman_assigned'](
      {
        id: randomUUID(),
        businessId: business.businessId,
        type: 'customer.handyman_assigned',
        attempt: 2,
        payload: { assignmentId },
      },
      NOW,
    );
    expect(toHer(providers, f.phone)).toHaveLength(1);
    expect(await noticeCards(f.jobId)).toEqual([]);
  });

  it('tells her when Ben places the job, naming the handyman he placed it with', async () => {
    const f = await fixture({ offered: false });
    await f.writes('Hello, is anyone free this week?');
    const operator = (await inside((scope) => loadPrincipal(scope, business.parties.operator)))!;
    await inside((scope) =>
      assignByOperator(scope, { jobId: f.jobId, contractorPartyId: f.next, by: operator }, NOW),
    );
    const providers = createFakeProviders(randomUUID());
    await workerWith(providers).runDue();
    expect(toHer(providers, f.phone).map((wire) => wire.body)).toEqual([
      "Good news, Sam's taking your job and will be in touch shortly.",
    ]);
  });

  it('names only the handyman who still has the job when Ben reassigns it first', async () => {
    const f = await fixture();
    await f.writes('Thanks.');
    await f.accept();
    const operator = (await inside((scope) => loadPrincipal(scope, business.parties.operator)))!;
    await inside((scope) =>
      reassignAcceptedJob(scope, { jobId: f.jobId, contractorPartyId: f.next, by: operator }, NOW, {
        match: f.match,
      }),
    );
    const providers = createFakeProviders(randomUUID());
    await workerWith(providers).runDue();
    expect(toHer(providers, f.phone).map((wire) => wire.body)).toEqual([
      "Good news, Sam's taking your job and will be in touch shortly.",
    ]);
  });

  it('records a quiet skip, and puts no card on Ben’s desk, while her window is shut and the template is not approved', async () => {
    await inside((scope) => writeSetting(scope, { key: 'comms.approved_templates', value: {}, by: TEST }));
    const f = await fixture();
    const assignmentId = await f.accept();
    const providers = createFakeProviders(randomUUID());
    await workerWith(providers).runDue();
    expect(toHer(providers, f.phone)).toEqual([]);
    expect(await noticeCards(f.jobId)).toEqual([]);
    const skipped = await inside((scope) =>
      scope.tx
        .select({ payload: schema.events.payload })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.type, 'assignment.customer_notice_skipped'),
            eq(schema.events.subjectId, assignmentId),
          ),
        ),
    );
    expect(skipped).toEqual([{ payload: { jobId: f.jobId, reason: 'template_not_approved' } }]);
  });

  it('sends the approved template with his first name once her window has shut', async () => {
    await inside((scope) =>
      writeSetting(scope, {
        key: 'comms.approved_templates',
        value: { handyman_assigned_v1: { id: SID, approved: true } },
        by: TEST,
      }),
    );
    const f = await fixture();
    await f.accept();
    const providers = createFakeProviders(randomUUID());
    await workerWith(providers).runDue();
    expect(toHer(providers, f.phone)).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        template: { id: SID, variables: { '1': 'Dave' } },
        body: "Good news, Dave's taking your job and will be in touch shortly.",
      }),
    ]);
    expect(await noticeCards(f.jobId)).toEqual([]);
    await inside((scope) => writeSetting(scope, { key: 'comms.approved_templates', value: {}, by: TEST }));
  });

  it('sends nothing and raises nothing while Ben has taken her over', async () => {
    const f = await fixture();
    const arrived = await f.writes('Can I speak to someone?');
    await inside((scope) =>
      setConversationControl(scope, {
        conversationId: arrived.conversationId,
        control: 'human',
        by: TEST,
        at: NOW,
      }),
    );
    await f.accept();
    expect(await inside((scope) => conversationOf(scope, f.customer))).toMatchObject({ control: 'human' });
    const providers = createFakeProviders(randomUUID());
    await workerWith(providers).runDue();
    expect(toHer(providers, f.phone)).toEqual([]);
    expect(await noticeCards(f.jobId)).toEqual([]);
  });

  it.each(['', '   '])(
    'never stands in for a missing name (%j): nothing is sent and the skip is recorded',
    async (name) => {
      const f = await fixture({ handymanName: name });
      await f.writes('Morning.');
      const assignmentId = await f.accept();
      const providers = createFakeProviders(randomUUID());
      await workerWith(providers).runDue();
      expect(toHer(providers, f.phone)).toEqual([]);
      expect(await noticeCards(f.jobId)).toEqual([]);
      const skipped = await inside((scope) =>
        scope.tx
          .select({ payload: schema.events.payload })
          .from(schema.events)
          .where(
            and(
              eq(schema.events.businessId, scope.businessId),
              eq(schema.events.type, 'assignment.customer_notice_skipped'),
              eq(schema.events.subjectId, assignmentId),
            ),
          ),
      );
      expect(skipped).toEqual([{ payload: { jobId: f.jobId, reason: 'no_first_name' } }]);
    },
  );

  it('holds the notice for Ben when no channel is configured', async () => {
    const f = await fixture();
    await f.writes('Hi.');
    await f.accept();
    await workerWith(null).runDue();
    expect(await noticeCards(f.jobId)).toEqual([
      expect.objectContaining({ context: { refusal: 'handyman_assigned_providers_unconfigured' } }),
    ]);
  });
});

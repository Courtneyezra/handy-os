/**
 * A manager's revocation reaching a repair while the payment provider is being asked on their link, over a
 * real PostgreSQL. The captain's words: "A revoked manager loses access at once". The route reads the
 * manager's right and keeps it held for the provider call, so a revocation that has not committed waits for
 * the call, and one that has committed stops it (the latter is `tenant-repair-booking.test.ts`). The
 * provider is a fake that waits for the test. Everyone is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { receiveMessage } from '@handy-os/comms';
import { QUOTE_PAGE_ROUTES, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import {
  addHome,
  addIdentifier,
  addLandlord,
  createStubAuthProvider,
  handRepairToLandlord,
  partyForTypedPhone,
  revokeRole,
} from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  type FakePaymentProvider,
} from '@handy-os/money';
import { memoryObjectStore, proposeExtraWork, reportProgress, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { createQuoteLink, draftAgentQuote, judgeInstantPrice, recordTenantDays } from '@handy-os/quoting';
import { and, eq, sql } from 'drizzle-orm';
import { createApp } from './app';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Friday 4 December 2026, 10:00 in the UK. */
const NOW = new Date('2026-12-04T10:00:00Z');
const DAY = '2026-12-08';
const BY = systemActor('repair-protected-effect');
const writing = { by: BY, createdFrom: 'staff' as const };
const HOME = { latitude: 52.9254, longitude: -1.2155 };

const SECRET = 'whsec_protected_effect_test_only';
let joiner: string;
let pg: RealPostgres;
let business: SeededBusiness;
let providers: FakeProviders;
let payments: FakePaymentProvider;
let app: ReturnType<typeof createApp>;

const scoped = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(pg.db, business, work);

/** The quote page's app over `db`, with the fake provider and fake transports. */
const appOver = (db: RealPostgres['db']) =>
  createApp({
    auth: {
      db,
      provider: createStubAuthProvider({}),
      clerkWebhookSigningSecret: null,
      now: () => new Date(),
    },
    photos: memoryObjectStore(),
    notices: { providers, now: () => new Date() },
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
    },
  } as Parameters<typeof createApp>[0]);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  pg = await realPostgres('repair_protected_effect');
  business = (await seedTestBusinesses(pg.db)).first;
  providers = createFakeProviders();
  payments = createFakePaymentProvider({ now: () => new Date() });
  joiner = await addTestHandyman(pg.db, business, {
    skills: ['door_fitting'],
    base: HOME,
    radiusMiles: 10,
    days: [0, 1, 2, 3, 4, 5, 6],
    now: NOW,
    displayName: 'Sam Lowe',
  });
  await scoped(async (scope) => {
    await vetHandyman(scope, { partyId: joiner, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW);
    await addIdentifier(scope, {
      partyId: joiner,
      address: { kind: 'phone_e164', value: '+447700900983' },
      source: 'test',
      by: BY,
    });
  });
  app = appOver(pg.db);
}, 300_000);
afterAll(async () => {
  if (pg) await pg.close();
  vi.useRealTimers();
});

/** A tenant's repair at their landlord's home, priced, with the landlord's link to it. */
async function aPricedRepair(n: number, day = DAY) {
  const landlordPhone = `+4477009009${n}`;
  const tenantPhone = `+4477009009${n + 1}`;
  const home = await scoped(async (scope) => {
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: landlordPhone,
      kind: 'landlord',
    });
    const { propertyId } = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address: `${n} Test Road, Beeston, NG9 2AB`,
      tenants: [{ name: 'Maya Example', phone: tenantPhone }],
    });
    return { propertyId, landlordPartyId: landlord.partyId };
  });
  const tenantPartyId = (
    await scoped((scope) =>
      partyForTypedPhone(scope, { ...writing, name: 'Maya Example', phone: tenantPhone }),
    )
  ).partyId;
  for (const [from, body] of [
    [tenantPhone, "The back door won't close."],
    [landlordPhone, 'Hello, I have added my flat.'],
  ] as const) {
    const arrived = await receiveMessage(
      pg.db,
      business,
      { channel: 'whatsapp', from, to: business.businessPhone, body, providerMessageId: `SM${randomUUID()}` },
      { now: () => new Date() },
    );
    expect(arrived.outcome).toBe('recorded');
  }
  const jobId = await addTestJob(pg.db, business, {
    customerPartyId: tenantPartyId,
    postcode: 'NG9 2AB',
    skills: ['door_fitting'],
  });
  await scoped(async (scope) => {
    await scope.tx
      .update(schema.properties)
      .set({ latitude: HOME.latitude, longitude: HOME.longitude, locationSource: 'postcode' })
      .where(
        and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, home.propertyId)),
      );
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: BY,
      subjectId: home.propertyId,
      payload: {},
      idempotencyKey: `protected-effect:property:${home.propertyId}`,
    });
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId: home.propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: BY,
      subjectId: jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `protected-effect:moved:${jobId}`,
      jobId,
    });
    expect(await handRepairToLandlord(scope, { jobId, by: BY })).toBe(true);
    await recordTenantDays(scope, { jobId, days: [{ day, slot: 'am' }], by: BY });
  });
  const drafted = await draftAgentQuote(
    pg.db,
    business,
    {
      jobId,
      pricedForPartyId: null,
      lines: [
        {
          lineKey: 'line_1',
          description: 'Rehang the back door',
          category: 'door_fitting',
          minutes: 90,
          materials: [],
          confidence: 0.95,
          assumptions: [],
        },
      ],
      openQuestions: [],
      explanation: 'Rehang the back door',
      flexDays: {},
      attemptKey: `protected-effect:${jobId}`,
    },
    new Date(),
  );
  await scoped((scope) =>
    judgeInstantPrice(scope, {
      quoteId: drafted.quoteId,
      jobId,
      scopeVersion: 1,
      modelConfident: true,
      note: null,
      lineConfidences: [0.95],
      openQuestionImpacts: [],
      by: BY,
      attemptKey: `protected-effect:${jobId}`,
      now: new Date(),
    }),
  );
  const { token } = await scoped((scope) => createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY }));
  return { jobId, token, landlordPartyId: home.landlordPartyId, day };
}

const bookInstant = async (token: string) =>
  app.request(`${API}${QUOTE_PAGE_ROUTES.bookInstant.replace(':token', token)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ day: DAY, slot: 'am', paymentOption: 'pay_in_full' }),
  });

/** Holds the fake provider's payment request until `release`, and counts the requests made. */
function holdTheProvider() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let reached!: () => void;
  const inProvider = new Promise<void>((resolve) => (reached = resolve));
  const asked: string[] = [];
  const original = payments.requestPayment;
  payments.requestPayment = async (request) => {
    asked.push(request.idempotencyKey);
    reached();
    await gate;
    return original.call(payments, request);
  };
  return { release, inProvider, asked, restore: () => (payments.requestPayment = original) };
}

/** Polls the database until a revocation of a role is waiting on a lock, or gives up after ten seconds. */
async function revocationWaitingOnALock(): Promise<boolean> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const waiting = await pg.admin(
      `select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock' and query like '%update "role_assignments"%'`,
    );
    if (waiting.length > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

const settledAlone = <T>(work: Promise<T>) => Promise.allSettled([work]).then(([outcome]) => outcome!);

describe('a revocation reaching a repair around the payment provider call', () => {
  // Intent: "A revoked manager loses access at once". Order checked here: the provider call starts while the
  // manager still holds the role, and the revocation begins during it. The route holds the right it read for
  // the call, so the revocation waits for the call and commits after it. The first booking's final authority read can land
  // before or after that commit, so the test accepts a 200 or a 404 and prescribes neither order; a server
  // error fails. The later booking request on the same link must be a 404 refusal, with the provider not asked.
  it('waits for the provider call the manager’s link started; a later booking on that link is refused', async () => {
    const repair = await aPricedRepair(31);
    const provider = holdTheProvider();
    let revoked = false;
    let revocation: ReturnType<typeof settledAlone<{ revoked: boolean }>> | undefined;
    let waited = false;
    let committedDuringTheCall = false;
    let observation: unknown;
    // Observed from its start, so a route that answers or fails before it asks the provider ends the wait.
    const booking = settledAlone(bookInstant(repair.token));
    try {
      await Promise.race([
        provider.inProvider,
        booking.then((outcome) => {
          throw new Error(
            `the booking ended before the provider was asked: ${
              outcome.status === 'fulfilled' ? outcome.value.status : String(outcome.reason)
            }`,
          );
        }),
      ]);
      revocation = settledAlone(
        scoped((scope) =>
          revokeRole(scope, { partyId: repair.landlordPartyId, role: 'landlord', by: BY }),
        ).then((result) => {
          revoked = true;
          return result;
        }),
      );
      waited = await revocationWaitingOnALock();
      committedDuringTheCall = revoked;
    } catch (error) {
      observation = error;
    } finally {
      provider.release();
    }
    const [answered, revocationOutcome] = await Promise.all(revocation ? [booking, revocation] : [booking]);
    try {
      if (observation !== undefined) throw observation;

      expect(answered?.status).toBe('fulfilled');
      // Either final read may win the race with the revocation's commit; a server error is neither.
      expect([200, 404]).toContain(answered?.status === 'fulfilled' ? answered.value.status : null);
      expect(revocationOutcome).toMatchObject({ status: 'fulfilled', value: { revoked: true } });
      expect(waited).toBe(true);
      expect(committedDuringTheCall).toBe(false);
      expect(provider.asked).toHaveLength(1);
      // The count keeps running through this request, so a second provider call would show.
      const later = await bookInstant(repair.token);
      expect(later.status).toBe(404);
      expect(provider.asked).toHaveLength(1);
    } finally {
      provider.restore();
    }
  });

  // Intent: the same words, the other order: the revocation commits after the route's first read and before it
  // asks the provider (staged just after the transaction that opens the checkout commits). The provider is
  // not asked and the booking is refused.
  it('does not ask the provider when the revocation commits after the route’s first read', async () => {
    const repair = await aPricedRepair(33);
    const provider = holdTheProvider();
    provider.release();
    let armed = true;
    let stagedRevocation: { revoked: boolean } | undefined;
    const staged = new Proxy(pg.db, {
      get(target, key) {
        if (key === 'transaction')
          return async (...args: Parameters<typeof pg.db.transaction>) => {
            const result = await target.transaction(...args);
            if (
              armed &&
              result &&
              typeof result === 'object' &&
              'checkout' in result &&
              'standing' in result
            ) {
              armed = false;
              stagedRevocation = await scoped((scope) =>
                revokeRole(scope, { partyId: repair.landlordPartyId, role: 'landlord', by: BY }),
              );
            }
            return result;
          };
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as typeof pg.db;
    try {
      const answer = await appOver(staged).request(
        `${API}${QUOTE_PAGE_ROUTES.bookInstant.replace(':token', repair.token)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ day: DAY, slot: 'am', paymentOption: 'pay_in_full' }),
        },
      );
      expect(armed).toBe(false);
      // The staged call took a live role away, so the refusal below is a revocation's.
      expect(stagedRevocation).toEqual({ revoked: true });
      expect(answer.status).toBe(404);
      expect(provider.asked).toHaveLength(0);
    } finally {
      provider.restore();
    }
  });
});

const routeOf = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  `${API}${QUOTE_PAGE_ROUTES[route].replace(':token', token)}`;

/** A repair the manager has booked with a deposit, whose handyman is on site and has found extra work. */
async function aRepairWithExtraWork(n: number, day: string) {
  const repair = await aPricedRepair(n, day);
  const started = await app.request(routeOf('bookInstant', repair.token), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ day, slot: 'am', paymentOption: 'deposit_then_balance' }),
  });
  expect(started.status).toBe(200);
  const reference = ((await started.json()) as { payUrl: string }).payUrl.split('/').at(-1)!;
  payments.settlePayment(reference, new Date());
  const delivery = payments.webhookFor(reference, SECRET, new Date());
  const paid = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
    method: 'POST',
    body: delivery.rawBody,
    headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
  });
  expect(await paid.json()).toMatchObject({ outcome: 'booked' });
  const notices = { providers, now: () => new Date() };
  for (const step of ['on_my_way', 'arrived'] as const)
    await reportProgress(pg.db, business, { jobId: repair.jobId, byPartyId: joiner, step }, notices);
  const proposed = await proposeExtraWork(
    pg.db,
    business,
    {
      jobId: repair.jobId,
      byPartyId: joiner,
      line: { title: 'Board over the hole', category: 'general_fixing', minutes: 20 },
    },
    { ...notices, quoteLinkUrl: (linkToken) => `${API}/public/v1/quotes/${linkToken}` },
  );
  return { ...repair, extraWorkId: proposed.extraWorkId };
}

const acceptExtra = async (token: string, extraWorkId: string) =>
  app.request(routeOf('acceptExtraWork', token), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ extraWorkId }),
  });

/**
 * What the agreed price and the payer's balance stand at: which invoice, whose it is, its total, what is paid and what
 * remains due, and the proposal's status.
 */
async function standing(jobId: string, extraWorkId: string) {
  const [invoice] = await pg.admin<{ id: string; payer: string; total: number; paid: number }>(
    `select i.id, i.customer_party_id as payer, i.total_gross_pence::int as total,
            coalesce((select sum(p.amount_pence) from payments p
                       where p.business_id = i.business_id and p.invoice_id = i.id), 0)::int as paid
       from invoices i where i.job_id = $1 and i.status <> 'void'`,
    [jobId],
  );
  const [extra] = await pg.admin<{ status: string }>('select status from extra_work where id = $1', [
    extraWorkId,
  ]);
  return {
    invoiceId: invoice?.id,
    payer: invoice?.payer,
    total: invoice?.total,
    paid: invoice?.paid,
    due: invoice ? invoice.total - invoice.paid : undefined,
    status: extra?.status,
  };
}

/** The total the offered extra work would bring the invoice to: its quote version's, not the invoice's today. */
async function offeredTotal(extraWorkId: string) {
  const [row] = await pg.admin<{ total: number }>(
    `select v.total_pence::int as total from quote_versions v
       join extra_work e on e.business_id = v.business_id and e.quote_version_id = v.id where e.id = $1`,
    [extraWorkId],
  );
  return row!.total;
}

/**
 * A repair whose fixture can tell an accepted extra from a refused one: the payer is the manager, a deposit has been
 * paid, the extra work is still only proposed, and the offered total differs from the invoice's.
 */
async function aProposedExtra(n: number, day: string) {
  const repair = await aRepairWithExtraWork(n, day);
  const before = await standing(repair.jobId, repair.extraWorkId);
  const offered = await offeredTotal(repair.extraWorkId);
  expect(before.status).toBe('proposed');
  expect(before.payer).toBe(repair.landlordPartyId);
  expect(before.paid).toBeGreaterThan(0);
  expect(offered).not.toBe(before.total);
  return { repair, before, offered };
}

describe('a manager answering extra work as their access ends', () => {
  // Intent: "A revoked manager loses access at once" and HAO-1260's money: a revocation that has committed first leaves the
  // extra work unanswered, the invoice, its payer and what the payer has paid exactly as they were; nothing is priced
  // or charged. This case ends at the route's own early check.
  it('leaves the agreed price and the payer’s balance as they were when the revocation commits first', async () => {
    const { repair, before } = await aProposedExtra(35, '2026-12-09');

    await scoped((scope) => revokeRole(scope, { partyId: repair.landlordPartyId, role: 'landlord', by: BY }));
    const answer = await acceptExtra(repair.token, repair.extraWorkId);

    expect(answer.status).toBe(404);
    expect(await standing(repair.jobId, repair.extraWorkId)).toEqual(before);
  });

  // Intent: the same words where the route's early read has already passed: the revocation commits after that read
  // and before the accepting transaction, which must read the right again and write nothing. The revocation is staged
  // just after the transaction that reads the link's standing commits.
  it('writes nothing when the revocation commits after the route’s early read and before the accept', async () => {
    const { repair, before } = await aProposedExtra(36, '2026-12-11');
    let armed = true;
    let stagedRevocation: { revoked: boolean } | undefined;
    const staged = new Proxy(pg.db, {
      get(target, key) {
        if (key === 'transaction')
          return async (...args: Parameters<typeof pg.db.transaction>) => {
            const result = await target.transaction(...args);
            if (
              armed &&
              result &&
              typeof result === 'object' &&
              'customerPartyId' in result &&
              'jobId' in result
            ) {
              armed = false;
              stagedRevocation = await scoped((scope) =>
                revokeRole(scope, { partyId: repair.landlordPartyId, role: 'landlord', by: BY }),
              );
            }
            return result;
          };
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as typeof pg.db;

    const answer = await appOver(staged).request(routeOf('acceptExtraWork', repair.token), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ extraWorkId: repair.extraWorkId }),
    });

    expect(armed).toBe(false);
    // The staged call took a live role away, so the refusal below is a revocation's, found by the write's own read.
    expect(stagedRevocation).toEqual({ revoked: true });
    expect(answer.status).toBe(404);
    expect(await standing(repair.jobId, repair.extraWorkId)).toEqual(before);
  });

  // The answer reads the manager's right and writes in one transaction, so a revocation that starts while that transaction
  // is open waits for it, and the accepted extra work stands at the price it was offered at. A separate session holds the
  // extra work's row so the answer is observed blocked after it has read the right.
  it('accepts at the offered price, and a revocation that starts meanwhile waits and changes nothing about it', async () => {
    const { repair, before, offered } = await aProposedExtra(37, '2026-12-10');

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let holderPid = 0;
    let holding!: () => void;
    const holdingReady = new Promise<void>((resolve) => (holding = resolve));
    const holder = settledAlone(
      scoped(async (scope) => {
        await scope.tx.execute(
          sql`select id from extra_work where business_id = ${scope.businessId} and id = ${repair.extraWorkId} for update`,
        );
        const [backend] = (
          (await scope.tx.execute(sql`select pg_backend_pid() as pid`)) as unknown as {
            rows: Array<{ pid: number }>;
          }
        ).rows;
        holderPid = backend!.pid;
        holding();
        await gate;
      }),
    ).then((outcome) => {
      holding();
      return outcome;
    });
    const waitingOn = async (pid: number, like: string) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const rows = await pg.admin(
          `select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'
              and $1 = any(pg_blocking_pids(pid)) and query like $2`,
          [pid, like],
        );
        if (rows.length > 0) return true;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return false;
    };
    let answered: ReturnType<typeof settledAlone<Response>> | undefined;
    let revocation: ReturnType<typeof settledAlone<{ revoked: boolean }>> | undefined;
    let revocationWaited = false;
    let observation: unknown;
    try {
      await holdingReady;
      if (!holderPid) throw new Error('the holder session did not take the extra-work row');
      answered = settledAlone(acceptExtra(repair.token, repair.extraWorkId));
      if (!(await waitingOn(holderPid, '%')))
        throw new Error(
          `the answer was not held behind the extra-work row: ${JSON.stringify(
            await Promise.race([
              answered,
              new Promise((r) => setTimeout(() => r('still running'), 100)),
            ]).then((o) =>
              o === 'still running'
                ? o
                : (o as { status: string; value?: Response }).status === 'fulfilled'
                  ? { status: (o as { value: Response }).value.status }
                  : String((o as { reason?: unknown }).reason),
            ),
          )}`,
        );
      revocation = settledAlone(
        scoped((scope) => revokeRole(scope, { partyId: repair.landlordPartyId, role: 'landlord', by: BY })),
      );
      revocationWaited = await revocationWaitingOnALock();
    } catch (error) {
      observation = error;
    } finally {
      release();
    }
    const [heldOutcome, answer, revoked] = await Promise.all([
      holder,
      ...(answered ? [answered] : []),
      ...(revocation ? [revocation] : []),
    ]);
    if (observation !== undefined) throw observation;

    expect(heldOutcome?.status).toBe('fulfilled');
    expect(revocationWaited).toBe(true);
    expect(answer).toMatchObject({ status: 'fulfilled' });
    // The page is read again after the answer commits, so it may find the link already refused: the accepted state below
    // is what says the answer was taken.
    expect([200, 404]).toContain(answer?.status === 'fulfilled' ? (answer.value as Response).status : null);
    expect(revoked).toMatchObject({ status: 'fulfilled', value: { revoked: true } });
    const after = await standing(repair.jobId, repair.extraWorkId);
    expect(after.status).toBe('accepted');
    // The extra work is added at the price the manager was offered, and what the payer has paid is untouched.
    expect(after.invoiceId).toBe(before.invoiceId);
    expect(after.payer).toBe(before.payer);
    expect(after.total).toBe(offered);
    expect(after.paid).toBe(before.paid);
    // Only the valid acceptance moves what remains due: by exactly the difference between the offered and the old total.
    expect(after.due).toBe(offered - before.paid!);
    // The link they kept answers nothing more.
    expect((await acceptExtra(repair.token, repair.extraWorkId)).status).toBe(404);
  });
});

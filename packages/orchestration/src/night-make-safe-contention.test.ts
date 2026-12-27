/**
 * A night make-safe visit's clock and the answer to a charge of the landlord's card, at the same
 * moment, on a private real PostgreSQL: both settle and neither is aborted as a deadlock. A visit
 * whose card was declined ends once and is not left on offer to another handyman; a charge that
 * succeeds is on the checkout and the ledger whichever goes first, and the handyman has the visit only
 * when it reached his hold first; a charge the provider has not answered yet keeps his hold. What
 * becomes of a charge answered after its hold was let go is proved in apps/worker's tenant-repair test.
 *
 * Intent (reported defects, found by tracing the locks): the clock locks the visit and then cancels
 * its lapsed checkout, while the answer to a charge took that checkout first and then the visit, so
 * each could wait on the other and one was aborted: after a decline with the handyman still waiting,
 * after a success with the landlord's card charged and nothing recorded.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { emergencyNote, LEAD_FLAG_FACT } from '@handy-os/agents';
import { receiveMessage } from '@handy-os/comms';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { createCaseFile, recordFact } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { addHome, addLandlord, handRepairToLandlord } from '@handy-os/identity';
import {
  acceptContractorAgreement,
  createFakePaymentProvider,
  setContractorTaxProfile,
  setMoneySetting,
  type CardChargeRequest,
  type CardChargeResult,
} from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { setQuotingSetting } from '@handy-os/quoting';
import { setOnCallNight } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { acceptNightVisit, openNightMakeSafe, runNightTick } from './night-make-safe';
import { vetHandyman } from './picks';
import { addTestHandyman, addTestJob, TEST_CENTRE } from './testing';

const by = systemActor('night-contention-test');
const writing = { by, createdFrom: 'staff' as const };
const MIN = 60_000;
/** Monday 10 May 2027, 10:30pm in the UK: out of hours, on the night both handymen are on call. */
const NIGHT = '2027-05-10';
const OPENED_AT = new Date('2027-05-10T21:30:00Z');
const later = (minutes: number, from = OPENED_AT) => new Date(from.getTime() + minutes * MIN);

let t: RealPostgres;
let business: SeededBusiness;
// One for the whole file, so that no two charges of a saved card share a reference.
const payments = createFakePaymentProvider();
let onCall: string[];

beforeAll(async () => {
  t = await realPostgres('night_visit_contention');
  business = (await seedTestBusinesses(t.db)).first;
  // Whatever reads the clock itself, rather than the moment a step is given, reads the visit's night.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(OPENED_AT);
  await withBusiness(t.db, business, async (scope) => {
    await setQuotingSetting(
      scope,
      'quoting.emergency_rate',
      { version: 2, hourlyPence: 9_000, minimumChargePence: 9_000 },
      by,
    );
    await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', by);
  });
  onCall = [];
  for (const displayName of ['Ada Nightly', 'Bo Nightly']) {
    const partyId = await addTestHandyman(t.db, business, {
      skills: ['door_fitting'],
      displayName,
      now: OPENED_AT,
    });
    await withBusiness(t.db, business, async (scope) => {
      await vetHandyman(scope, { partyId, approved: true, insuredUntil: '2028-01-01', by }, OPENED_AT);
      // What a handyman needs before he can be paid, so he is asked and his accept is not refused.
      await setContractorTaxProfile(scope, {
        partyId,
        legalName: 'Night Handyman',
        address: { line1: '2 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
        utr: '0000000002',
        cisStatus: 'registered_net',
        cisVerificationReference: 'V0000000002',
        cisVerifiedAt: OPENED_AT,
        by,
      });
      await acceptContractorAgreement(scope, { partyId, acceptedAt: OPENED_AT, by: partyActor(partyId) });
      await setOnCallNight(scope, { partyId, night: NIGHT, by }, OPENED_AT);
    });
    onCall.push(partyId);
  }
});
afterEach(() => payments.declineCards(null));
afterAll(async () => {
  vi.useRealTimers();
  await t?.close();
});

let serial = 600;
/**
 * A tenant at a home on its landlord's plan has written in that water is pouring through the ceiling,
 * the desk noted it as an emergency on the repair, and the night visit is open: offered to the first
 * on-call handyman, nothing priced or charged yet.
 */
async function anOpenNightVisit() {
  const n = serial++;
  const home = await withBusiness(t.db, business, async (scope) => {
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: `+447700900${n}`,
      kind: 'landlord',
    });
    const { propertyId } = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address: `${n} Test Road, Beeston, NG9 2AB`,
      tenants: [{ name: 'Maya Example', phone: `+447700900${n + 300}` }],
    });
    await scope.tx
      .update(schema.properties)
      .set({ ...TEST_CENTRE, locationSource: 'postcode' })
      .where(and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, propertyId)));
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: by,
      subjectId: propertyId,
      payload: {},
      idempotencyKey: `night-contention:placed:${propertyId}`,
    });
    return { landlordId: landlord.landlordId, propertyId };
  });
  const words = 'Water is pouring through my kitchen ceiling';
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:+447700900${n + 300}`,
      to: `whatsapp:${business.businessPhone}`,
      body: words,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => OPENED_AT },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the tenant's message was ${arrived.outcome}`);
  const tenantPartyId = arrived.partyId;
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: tenantPartyId,
    postcode: 'NG9 2AB',
    skills: ['door_fitting'],
  });
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId: home.propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: by,
      subjectId: jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `night-contention:moved:${jobId}`,
      jobId,
    });
    expect(await handRepairToLandlord(scope, { jobId, by, at: OPENED_AT })).toBe(true);
    const { file, turn } = openConversation(
      { personId: tenantPartyId, text: words },
      { newId: () => randomUUID(), now: () => OPENED_AT },
    );
    const noted = recordFact(
      file,
      {
        key: LEAD_FLAG_FACT,
        value: emergencyNote('water', ': the safety advice sent'),
        source: { kind: 'thread', turnId: turn.id },
        by: 'desk',
      },
      { now: () => OPENED_AT },
    );
    expect(noted.ok).toBe(true);
    await createCaseFile(scope, {
      file,
      jobId,
      conversationId: arrived.conversationId,
      partyId: tenantPartyId,
      by,
    });
  });
  await joinedPlan(t.db, business, {
    landlordId: home.landlordId,
    propertyIds: [home.propertyId],
    at: OPENED_AT,
    provider: payments,
  });
  expect(
    await openNightMakeSafe({ db: t.db, context: business, provider: payments }, { jobId }, OPENED_AT),
  ).toBe('opened');
  return { ...(await visitOf(jobId))!, repairJobId: jobId };
}

const visitOf = async (repairJobId: string) => {
  const [row] = await t.admin<{
    id: string;
    visit_job_id: string;
    status: string;
    offered_to: string | null;
    offer_expires_at: Date | null;
    pending_by: string | null;
    handyman_party_id: string | null;
    checkout_id: string | null;
  }>('select * from night_visits where business_id = $1 and job_id = $2', [business.businessId, repairJobId]);
  return row ?? null;
};
/** Who the visit has been offered to, in order. */
const offeredTo = async (visitId: string) =>
  (
    await t.admin<{ party_id: string }>(
      `select payload ->> 'partyId' as party_id from events
        where business_id = $1 and subject_id = $2 and type = 'night_visit.offered' order by seq`,
      [business.businessId, visitId],
    )
  ).map((row) => row.party_id);
const countOf = async (subjectId: string, type: string) =>
  (
    await t.admin<{ n: number }>(
      'select count(*)::int as n from events where business_id = $1 and subject_id = $2 and type = $3',
      [business.businessId, subjectId, type],
    )
  )[0]!.n;
const blockedSessions = async () =>
  (
    await t.admin<{ n: number }>(
      'select count(*)::int as n from pg_stat_activity where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0',
    )
  )[0]!.n;

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** A settled promise's outcome, so a rejection is asserted on rather than left unhandled. */
const outcomeOf = <T>(work: Promise<T>) =>
  work.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );

/** The fake provider's charge of the card for this checkout: what it took, under its reference. */
const takenCharge = async (request: CardChargeRequest) => {
  const taken = await payments.cards!.charge(request);
  if (taken.status !== 'succeeded') throw new Error(`the fake provider answered ${taken.status}`);
  return taken;
};

/**
 * The handyman presses accept and the landlord's card is charged; the provider answers only when
 * the test says, and as it says.
 */
function aPress(visit: { visit_job_id: string }, partyId: string, at: Date) {
  const asked = latch();
  const answer = latch();
  let answering = (request: CardChargeRequest): Promise<CardChargeResult> => payments.cards!.charge(request);
  const provider = {
    ...payments,
    cards: {
      ...payments.cards!,
      charge: async (request: CardChargeRequest) => {
        asked.release();
        await answer.promise;
        return answering(request);
      },
    },
  };
  const pressed = outcomeOf(
    acceptNightVisit(
      { db: t.db, context: business, provider },
      { visitJobId: visit.visit_job_id, partyId, arrivalAt: later(45, at) },
      at,
    ),
  );
  return {
    pressed,
    asked: asked.promise,
    decline: () => {
      payments.declineCards('insufficient_funds');
      answer.release();
    },
    /** The provider took the money at `takenAt`, which can be long before its answer arrives. */
    succeed: (takenAt: Date) => {
      answering = async (request) => ({ ...(await takenCharge(request)), at: takenAt });
      answer.release();
    },
    /** The provider has the charge under its reference and no answer yet. */
    pend: () => {
      answering = async (request) => ({
        status: 'pending',
        reference: (await takenCharge(request)).reference,
      });
      answer.release();
    },
  };
}

/** What the provider took for this checkout, read from the provider. */
const chargesOf = (checkoutId: string) =>
  payments
    .cardCharges()
    .filter((charge) => 'checkoutId' in charge.about && charge.about.checkoutId === checkoutId);

/**
 * The provider's one charge for this checkout is recorded: its reference on the checkout, and its
 * money on the ledger once, whether it settled the visit's price or is held for a refund.
 */
async function expectChargeRecorded(visitJobId: string, checkoutId: string) {
  const charges = chargesOf(checkoutId);
  expect(charges).toHaveLength(1);
  const [{ reference, amountPence }] = charges as [(typeof charges)[number]];
  expect(
    await t.admin('select provider_reference from checkouts where business_id = $1 and id = $2', [
      business.businessId,
      checkoutId,
    ]),
  ).toEqual([{ provider_reference: reference }]);
  expect(
    await t.admin(
      `select coalesce(sum(amount_pence), 0)::int as pence from ledger_postings
        where business_id = $1 and job_id = $2 and account = 'provider_clearing' and direction = 'debit'`,
      [business.businessId, visitJobId],
    ),
  ).toEqual([{ pence: amountPence }]);
}

/**
 * Holds one row as a transaction of the test's own, until the returned release: the next operation
 * to ask for it in a conflicting mode waits there with whatever it has already locked.
 */
async function holdRow(query: string, id: string) {
  const client = await t.pool.connect();
  await client.query('begin');
  await client.query(query, [business.businessId, id]);
  return async () => {
    await client.query('rollback');
    client.release();
  };
}

/**
 * Holds the visit's job the way a payment's settlement takes it (`settleCheckout`): a succeeded
 * charge's answer waits there after it has recorded the provider's reference on the checkout.
 */
const holdSettlementOf = (visitJobId: string) =>
  holdRow('select id from jobs where business_id = $1 and id = $2 for no key update', visitJobId);

/** Holds the checkout itself: a charge's answer waits there before it has recorded anything. */
const holdCheckout = (checkoutId: string) =>
  holdRow('select id from checkouts where business_id = $1 and id = $2 for update', checkoutId);

/**
 * Holds whichever transaction cancels this checkout first at the point where it queues the payment's
 * withdrawal, after it has taken the checkout: a transaction of the test's own has queued that same
 * piece of work and not yet committed. This is how the test gets the other operation to its locks
 * while the first is still inside its own.
 */
async function holdWithdrawalOf(checkoutId: string) {
  const client = await t.pool.connect();
  await client.query('begin');
  await client.query(
    `insert into queue.jobs (business_id, type, payload, dedupe_key, run_at, max_attempts)
      values ($1, 'checkout.cancel_payment', $2, $3, now(), 1)`,
    [business.businessId, JSON.stringify({ checkoutId }), `checkout.cancel_payment:${checkoutId}`],
  );
  return async () => {
    await client.query('rollback');
    client.release();
  };
}

const tick = (visitId: string, offeredToId: string, at: Date) =>
  outcomeOf(
    withBusiness(t.db, business, (scope) => runNightTick(scope, { visitId, offeredTo: offeredToId }, at)),
  );

/** The visit ended once, nobody holds it or is asked for it, and its job is cancelled. */
async function expectEndedOnce(visitId: string, repairJobId: string, checkoutId: string) {
  expect(await visitOf(repairJobId)).toMatchObject({
    status: 'off',
    offered_to: null,
    offer_expires_at: null,
    pending_by: null,
    handyman_party_id: null,
  });
  expect(await countOf(visitId, 'night_visit.ended')).toBe(1);
  expect(await countOf(checkoutId, 'checkout.closed')).toBe(1);
  const visit = (await visitOf(repairJobId))!;
  expect(
    await t.admin('select stage from jobs where business_id = $1 and id = $2', [
      business.businessId,
      visit.visit_job_id,
    ]),
  ).toEqual([{ stage: 'cancelled' }]);
}

it('ends the visit when the declined charge takes it first, and the clock then finds it over', async () => {
  const visit = await anOpenNightVisit();
  const { repairJobId } = visit;
  const handyman = visit.offered_to!;
  const pressAt = later(2);
  const press = aPress(visit, handyman, pressAt);
  await press.asked;
  const { checkout_id: checkoutId } = (await visitOf(repairJobId))!;

  const release = await holdWithdrawalOf(checkoutId!);
  let clock: ReturnType<typeof tick>;
  try {
    press.decline();
    await expect.poll(blockedSessions, { timeout: 10_000 }).toBe(1);
    // The checkout's thirty minutes have run out with no answer recorded from the provider.
    clock = tick(visit.id, handyman, later(31, pressAt));
    await expect.poll(blockedSessions, { timeout: 10_000 }).toBe(2);
  } finally {
    await release();
  }

  expect(await press.pressed).toEqual({ error: expect.objectContaining({ refusal: 'card_declined' }) });
  expect(await clock).toEqual({ value: 'stale' });
  await expectEndedOnce(visit.id, repairJobId, checkoutId!);
  expect(await offeredTo(visit.id)).toEqual([handyman]);
});

it('ends the visit the clock has just passed on when the declined charge waits for it, so it is not left on offer', async () => {
  const visit = await anOpenNightVisit();
  const { repairJobId } = visit;
  const handyman = visit.offered_to!;
  const next = onCall.find((partyId) => partyId !== handyman)!;
  const pressAt = later(2);
  const press = aPress(visit, handyman, pressAt);
  await press.asked;
  const { checkout_id: checkoutId } = (await visitOf(repairJobId))!;

  const release = await holdWithdrawalOf(checkoutId!);
  const clock = tick(visit.id, handyman, later(31, pressAt));
  try {
    await expect.poll(blockedSessions, { timeout: 10_000 }).toBe(1);
    press.decline();
    await expect.poll(blockedSessions, { timeout: 10_000 }).toBe(2);
  } finally {
    await release();
  }

  expect(await clock).toEqual({ value: 'passed' });
  expect(await press.pressed).toEqual({ error: expect.objectContaining({ refusal: 'card_declined' }) });
  expect(await offeredTo(visit.id)).toEqual([handyman, next]);
  await expectEndedOnce(visit.id, repairJobId, checkoutId!);
});

it('answers the declined charge without ending again a visit Ben had that the clock has just ended', async () => {
  const visit = await anOpenNightVisit();
  const { repairJobId } = visit;
  const first = visit.offered_to!;
  const second = onCall.find((partyId) => partyId !== first)!;
  expect(await tick(visit.id, first, later(10))).toEqual({ value: 'passed' });
  expect(await tick(visit.id, second, later(20))).toEqual({ value: 'passed' });
  expect((await visitOf(repairJobId))?.status).toBe('with_ben');
  // While Ben has it, any handyman on call may take it.
  const pressAt = later(21);
  const press = aPress(visit, first, pressAt);
  await press.asked;
  const { checkout_id: checkoutId } = (await visitOf(repairJobId))!;

  const release = await holdWithdrawalOf(checkoutId!);
  const clock = tick(visit.id, visit.id, later(31, pressAt));
  try {
    await expect.poll(blockedSessions, { timeout: 10_000 }).toBe(1);
    press.decline();
    await expect.poll(blockedSessions, { timeout: 10_000 }).toBe(2);
  } finally {
    await release();
  }

  expect(await clock).toEqual({ value: 'ended' });
  expect(await press.pressed).toEqual({ error: expect.objectContaining({ refusal: 'card_declined' }) });
  expect(await offeredTo(visit.id)).toEqual([first, second]);
  await expectEndedOnce(visit.id, repairJobId, checkoutId!);
});

it('records a charge that succeeds as the clock lapses its checkout, and gives him the visit, when the answer takes them first', async () => {
  const visit = await anOpenNightVisit();
  const { repairJobId } = visit;
  const handyman = visit.offered_to!;
  const pressAt = later(2);
  const press = aPress(visit, handyman, pressAt);
  await press.asked;
  const { checkout_id: checkoutId } = (await visitOf(repairJobId))!;

  const release = await holdSettlementOf(visit.visit_job_id);
  let clock: ReturnType<typeof tick>;
  try {
    // The bank took the money at once; the answer comes back only as the checkout runs out.
    press.succeed(later(1, pressAt));
    await expect.poll(blockedSessions, { timeout: 10_000 }).toBe(1);
    clock = tick(visit.id, handyman, later(31, pressAt));
    await expect.poll(blockedSessions, { timeout: 10_000 }).toBe(2);
  } finally {
    await release();
  }

  expect(await press.pressed).toEqual({ value: 'accepted' });
  expect(await clock).toEqual({ value: 'stale' });
  expect(await visitOf(repairJobId)).toMatchObject({
    status: 'accepted',
    handyman_party_id: handyman,
    pending_by: null,
  });
  expect(await offeredTo(visit.id)).toEqual([handyman]);
  await expectChargeRecorded(visit.visit_job_id, checkoutId!);
});

it('records a charge that succeeds after the clock has lapsed its checkout and passed the visit on, and tells him his time ran out', async () => {
  const visit = await anOpenNightVisit();
  const { repairJobId } = visit;
  const handyman = visit.offered_to!;
  const next = onCall.find((partyId) => partyId !== handyman)!;
  const pressAt = later(2);
  const press = aPress(visit, handyman, pressAt);
  await press.asked;
  const { checkout_id: checkoutId } = (await visitOf(repairJobId))!;

  const release = await holdWithdrawalOf(checkoutId!);
  const clock = tick(visit.id, handyman, later(31, pressAt));
  try {
    await expect.poll(blockedSessions, { timeout: 10_000 }).toBe(1);
    press.succeed(later(1, pressAt));
    await expect.poll(blockedSessions, { timeout: 10_000 }).toBe(2);
  } finally {
    await release();
  }

  expect(await clock).toEqual({ value: 'passed' });
  expect(await press.pressed).toEqual({ error: expect.objectContaining({ refusal: 'too_late' }) });
  expect(await offeredTo(visit.id)).toEqual([handyman, next]);
  expect(await visitOf(repairJobId)).toMatchObject({
    status: 'offered',
    offered_to: next,
    pending_by: null,
    handyman_party_id: null,
  });
  await expectChargeRecorded(visit.visit_job_id, checkoutId!);
});

it('keeps the hold of a charge the provider has not answered when its reference is recorded as the clock would lapse it', async () => {
  const visit = await anOpenNightVisit();
  const { repairJobId } = visit;
  const handyman = visit.offered_to!;
  const pressAt = later(2);
  const press = aPress(visit, handyman, pressAt);
  await press.asked;
  const { checkout_id: checkoutId } = (await visitOf(repairJobId))!;

  const release = await holdCheckout(checkoutId!);
  let clock: ReturnType<typeof tick>;
  try {
    press.pend();
    await expect.poll(blockedSessions, { timeout: 10_000 }).toBe(1);
    clock = tick(visit.id, handyman, later(31, pressAt));
    await expect.poll(blockedSessions, { timeout: 10_000 }).toBe(2);
  } finally {
    await release();
  }

  expect(await press.pressed).toEqual({ value: 'waiting' });
  expect(await clock).toEqual({ value: 'stale' });
  const [charge] = chargesOf(checkoutId!);
  expect(
    await t.admin('select status, provider_reference from checkouts where business_id = $1 and id = $2', [
      business.businessId,
      checkoutId,
    ]),
  ).toEqual([{ status: 'open', provider_reference: charge!.reference }]);
  expect(await visitOf(repairJobId)).toMatchObject({
    status: 'offered',
    offered_to: handyman,
    pending_by: handyman,
  });
  expect(await offeredTo(visit.id)).toEqual([handyman]);
});

/**
 * A handyman's Gas Safe card (the approved gas plan, part 1): a card Ben checked is the only source of
 * `gas_safe`, the new card is asked for 28 days before an end date, and gas stops on a lapse with the
 * booked gas job put on Ben's queue. Invented handymen, cards and jobs only.
 */
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { exceptionKey, partyActor, systemActor } from '@handy-os/contracts';
import { addIdentifier } from '@handy-os/identity';
import { appendEvent, queueSchema, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { memoryObjectStore } from '@handy-os/money';
import { confirmBooking, transferBooking, vettedHandymen } from '@handy-os/scheduling';
import { and, eq, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  decideGasCard,
  prepareGasCardPhoto,
  sendGasCard,
  sendGasCardRenewal,
  watchGasCards,
} from './gas-card';
import { vetHandyman } from './picks';
import { addTestHandyman, addTestJob } from './testing';

const NOW = new Date('2026-06-15T09:00:00Z');
const BEN = systemActor('gas-card-test');
/** The last day the boiler work on these cards is covered. */
const BOILER_ENDS = '2026-09-30';
const noonOn = (day: string) => new Date(`${day}T12:00:00Z`);

let t: TestDatabase;
let business: SeededBusiness;
const store = memoryObjectStore();

const inBusiness = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);

async function handyman(displayName: string, typed: string[] = []): Promise<string> {
  const partyId = await addTestHandyman(t.db, business, {
    skills: ['plumbing'],
    accreditations: typed,
    now: NOW,
    displayName,
  });
  await inBusiness((scope) =>
    vetHandyman(scope, { partyId, approved: true, insuredUntil: '2028-01-01', by: BEN }, NOW),
  );
  return partyId;
}

async function photo(partyId: string, side: string): Promise<string> {
  const bytes = new TextEncoder().encode(`invented ${side} of ${partyId}`);
  const sha256 = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
  const { documentId } = await inBusiness((scope) =>
    prepareGasCardPhoto(
      scope,
      { partyId, contentType: 'image/jpeg', byteLength: bytes.byteLength, sha256, by: partyActor(partyId) },
      store,
    ),
  );
  const [document] = await inBusiness((scope) =>
    scope.tx.select().from(schema.documents).where(eq(schema.documents.id, documentId)),
  );
  await store.put(document!.storageKey, bytes, 'image/jpeg');
  return documentId;
}

/** He sends a card from his app; answers its id. */
async function send(partyId: string, licenceNumber: string): Promise<string> {
  const frontDocumentId = await photo(partyId, `front ${licenceNumber}`);
  const backDocumentId = await photo(partyId, `back ${licenceNumber}`);
  await inBusiness((scope) =>
    sendGasCard(scope, { partyId, licenceNumber, frontDocumentId, backDocumentId }, store, NOW),
  );
  const [card] = await inBusiness((scope) =>
    scope.tx.select().from(schema.gasCards).where(eq(schema.gasCards.licenceNumber, licenceNumber)),
  );
  return card!.id;
}

const check = (partyId: string, cardId: string, boilerEnds = BOILER_ENDS) =>
  inBusiness((scope) =>
    decideGasCard(
      scope,
      {
        partyId,
        cardId,
        by: BEN,
        decision: {
          decision: 'checked',
          registrationEndsOn: '2027-03-31',
          kinds: { boiler: boilerEnds },
          insuranceCoversGas: true,
          listedUnderHandy: true,
        },
      },
      NOW,
    ),
  );

async function gasStanding(partyId: string, day: string) {
  const vetted = await inBusiness((scope) => vettedHandymen(scope, noonOn(day)));
  const him = vetted.find((one) => one.partyId === partyId)!;
  return { accreditations: him.accreditations, gasKinds: him.gasKinds };
}

const openCards = (reason: string, partyId: string) =>
  inBusiness(async (scope) => {
    const rows = await scope.tx
      .select({ jobId: schema.exceptions.jobId, context: schema.exceptions.context })
      .from(schema.exceptions)
      .where(and(eq(schema.exceptions.reason, reason), isNull(schema.exceptions.resolvedAt)));
    return rows.filter((row) => row.context.handymanPartyId === partyId);
  });

/** A gas job booked and confirmed for him on one day. */
async function bookedGasJob(partyId: string, day: string): Promise<string> {
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: ['plumbing'],
    accreditations: ['gas_safe'],
  });
  const bookingId = randomUUID();
  await inBusiness(async (scope) => {
    const holdExpiresAt = new Date(NOW.getTime() + 60 * 60_000);
    await scope.tx.insert(schema.bookings).values({
      id: bookingId,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: partyId,
      status: 'held',
      slot: 'am',
      days: [day],
      firstDay: day,
      lastDay: day,
      minutes: 60,
      heldBy: BEN,
      heldAt: NOW,
      holdExpiresAt,
    });
    await appendEvent(scope, {
      type: 'booking.held',
      actor: BEN,
      subjectId: bookingId,
      payload: {
        contractorPartyId: partyId,
        day,
        slot: 'am',
        days: 1,
        holdExpiresAt: holdExpiresAt.toISOString(),
      },
      idempotencyKey: `test:booking.held:${bookingId}`,
      jobId,
    });
    await confirmBooking(scope, { bookingId, by: BEN }, NOW);
  });
  return jobId;
}

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 300_000);
afterAll(() => t?.close());

describe('a Gas Safe card', () => {
  it('is the only source of gas_safe, from Ben checking it to the last day it covers', async () => {
    const partyId = await handyman('Typed Gas', ['gas_safe', 'part_p']);
    const none = { accreditations: ['part_p'], gasKinds: [] };
    // The word typed on his profile gives nothing, and nor does a card nobody has checked.
    expect(await gasStanding(partyId, '2026-06-15')).toEqual(none);
    const cardId = await send(partyId, '1000001');
    expect(await openCards('gas_card_check', partyId)).toHaveLength(1);
    expect(await gasStanding(partyId, '2026-06-15')).toEqual(none);

    await check(partyId, cardId);

    expect(await openCards('gas_card_check', partyId)).toHaveLength(0);
    expect(await gasStanding(partyId, BOILER_ENDS)).toEqual({
      accreditations: ['part_p', 'gas_safe'],
      gasKinds: ['boiler'],
    });
    expect(await gasStanding(partyId, '2026-10-01')).toEqual(none);
  });

  it('has its renewal asked for once, 28 days before an end date, and the ask goes to him', async () => {
    const partyId = await handyman('Renews');
    await check(partyId, await send(partyId, '1000002'));
    const [{ cardId }] = (await inBusiness((scope) =>
      scope.tx
        .select({ cardId: schema.gasCards.id })
        .from(schema.gasCards)
        .where(eq(schema.gasCards.partyId, partyId)),
    )) as [{ cardId: string }];
    const asks = async () =>
      (
        await t.db
          .select({ payload: queueSchema.queueJobs.payload })
          .from(queueSchema.queueJobs)
          .where(eq(queueSchema.queueJobs.type, 'gas_card.renewal'))
      )
        .map((job) => job.payload as { cardId: string; endsOn: string })
        .filter((ask) => ask.cardId === cardId);
    const watch = (day: string) => inBusiness((scope) => watchGasCards(scope, noonOn(day)));

    // 29 days before the boiler work ends, then 28, then the next day.
    await watch('2026-09-01');
    expect(await asks()).toHaveLength(0);
    await watch('2026-09-02');
    await watch('2026-09-03');
    const queued = await asks();
    expect(queued).toEqual([{ cardId, endsOn: BOILER_ENDS }]);

    await inBusiness((scope) =>
      addIdentifier(scope, {
        partyId,
        // Ofcom's drama range: nobody's number.
        address: { kind: 'phone_e164', value: '+447700900741' },
        source: 'test',
        by: BEN,
      }),
    );
    const providers = createFakeProviders();
    // He wrote on WhatsApp that morning, so the 24-hour window is open and the words go as they are.
    await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: 'whatsapp:+447700900741',
        to: `whatsapp:${business.businessPhone}`,
        body: 'Morning.',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => noonOn('2026-09-02') },
    );
    const outcome = await sendGasCardRenewal(t.db, business, queued[0]!, {
      providers,
      now: () => noonOn('2026-09-02'),
      publicSiteOrigin: 'https://app.invalid',
    });
    expect(outcome).toBe('sent');
    expect(providers.messaging.sent).toHaveLength(1);
    expect(providers.messaging.sent[0]).toMatchObject({
      to: expect.stringContaining('+447700900741'),
      body: expect.stringMatching(/runs out on 30 September 2026.*https:\/\/app\.invalid\/me$/),
    });
  });

  it('puts a renewal ask the gate refuses on Ben’s queue once, with the gate’s reason', async () => {
    // He has no number on record, so the gate refuses.
    const partyId = await handyman('No Number');
    const cardId = await send(partyId, '1000005');
    await check(partyId, cardId);
    const providers = createFakeProviders();
    const ask = () =>
      sendGasCardRenewal(
        t.db,
        business,
        { cardId, endsOn: BOILER_ENDS },
        { providers, now: () => noonOn('2026-09-02') },
      );

    expect(await ask()).toBe('refused');
    expect(await ask()).toBe('refused');

    const unsent = await inBusiness((scope) =>
      scope.tx
        .select({ context: schema.exceptions.context })
        .from(schema.exceptions)
        .where(
          eq(
            schema.exceptions.publicKey,
            exceptionKey.messageUnsent(`gas_card.renewal:${cardId}:${BOILER_ENDS}`),
          ),
        ),
    );
    expect(unsent.map((row) => row.context.refusal)).toEqual(['handyman_notice_no_address']);
    expect(providers.messaging.sent).toHaveLength(0);
  });

  it('lapses past its end date or on Ben’s word, and puts the booked gas job on his queue once', async () => {
    const ranOut = await handyman('Ran Out');
    await check(ranOut, await send(ranOut, '1000003'));
    const suspended = await handyman('Suspended');
    const suspendedCard = await send(suspended, '1000004');
    await check(suspended, suspendedCard);
    const lateJob = await bookedGasJob(ranOut, '2026-10-05');
    const soonJob = await bookedGasJob(suspended, '2026-07-06');
    const watch = (day: string) => inBusiness((scope) => watchGasCards(scope, noonOn(day)));

    // Still in date: a day past its end may yet be covered by the renewal.
    await watch('2026-06-16');
    expect(await openCards('gas_card_lapsed', ranOut)).toEqual([]);

    await inBusiness((scope) =>
      decideGasCard(
        scope,
        { partyId: suspended, cardId: suspendedCard, decision: { decision: 'lapsed' }, by: BEN },
        NOW,
      ),
    );
    expect((await openCards('gas_card_lapsed', suspended)).map((card) => card.jobId)).toEqual([soonJob]);
    expect((await gasStanding(suspended, '2026-06-16')).accreditations).toEqual([]);

    await watch('2026-10-01');
    await watch('2026-10-02');
    expect((await openCards('gas_card_lapsed', ranOut)).map((card) => card.jobId)).toEqual([lateJob]);
    const [card] = await inBusiness((scope) =>
      scope.tx
        .select({ status: schema.gasCards.status })
        .from(schema.gasCards)
        .where(eq(schema.gasCards.partyId, ranOut)),
    );
    expect(card!.status).toBe('lapsed');
  });

  // The captain's choice at review: such a card stays until the job leaves him, is cancelled or a
  // card covers him again, because a day that passed may be gas work he did uncovered.
  it('keeps a lapsed card’s job on the queue past its day, until it leaves him or he is covered', async () => {
    const moved = await handyman('Moved On');
    const movedCard = await send(moved, '1000006');
    await check(moved, movedCard);
    const renewed = await handyman('Covered Again');
    const renewedCard = await send(renewed, '1000007');
    await check(renewed, renewedCard);
    const movedJob = await bookedGasJob(moved, '2026-07-07');
    const doneJob = await bookedGasJob(renewed, '2026-07-08');
    for (const [partyId, cardId] of [
      [moved, movedCard],
      [renewed, renewedCard],
    ] as const)
      await inBusiness((scope) =>
        decideGasCard(scope, { partyId, cardId, decision: { decision: 'lapsed' }, by: BEN }, NOW),
      );
    await inBusiness(async (scope) => {
      await scope.tx.update(schema.jobs).set({ stage: 'done' }).where(eq(schema.jobs.id, doneJob));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: BEN,
        subjectId: doneJob,
        payload: { from: 'scheduled', to: 'done' },
        idempotencyKey: `test:done:${doneJob}`,
        jobId: doneJob,
      });
    });
    const watch = () => inBusiness((scope) => watchGasCards(scope, noonOn('2026-07-20')));
    const queued = async (partyId: string) =>
      (await openCards('gas_card_lapsed', partyId)).map((card) => card.jobId);

    await watch();
    expect(await queued(moved)).toEqual([movedJob]);
    expect(await queued(renewed)).toEqual([doneJob]);

    const takesOver = await handyman('Takes Over');
    await inBusiness(async (scope) => {
      const [booking] = await scope.tx
        .select({ id: schema.bookings.id })
        .from(schema.bookings)
        .where(eq(schema.bookings.jobId, movedJob));
      await transferBooking(scope, { bookingId: booking!.id, toContractorPartyId: takesOver, by: BEN }, NOW);
    });
    await check(renewed, await send(renewed, '1000008'), '2027-03-31');
    await watch();
    expect(await queued(moved)).toEqual([]);
    expect(await queued(renewed)).toEqual([]);
  });
});

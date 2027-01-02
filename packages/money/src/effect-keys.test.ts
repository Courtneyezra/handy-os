/**
 * Intent: HAO-1774 part effect-keys, the money slice. Every saved-card charge and every refund carries
 * one durable key recorded before the provider is asked. Only the caller that claims the key asks the
 * provider to create; an answer that was lost is held and asked after by the provider's read-only
 * lookup, never created again; a lookup that finds nothing, or another amount, leaves it held; and the
 * provider's own word confirms a held refund once.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claimEffect, EFFECT_STALE_MS, readEffect, recordEffect, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { cardRefundOnce, chargeOnce, refundOnce, settlePartialRefund } from './effects';
import {
  createFakePaymentProvider,
  type CardChargeRequest,
  type CardChargeResult,
  type ProviderRefund,
} from './provider';
import { confirmHeldRefund } from './refund-approval';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const at = new Date('2026-10-07T12:00:00Z');
const state = (key: string) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const row = await readEffect(scope, key);
    return row && { state: row.state, submissions: row.submissions, reference: row.providerReference };
  });

const refundRequest = (idempotencyKey: string) => ({
  idempotencyKey,
  amountPence: 4_500,
  currency: 'GBP' as const,
  jobId: '00000000-0000-4000-8000-000000000a01',
});
const resetOnReply = () => {
  throw new Error('connection reset');
};

describe('a refund under its effect key', () => {
  it('holds a refund whose reply was lost, then confirms it from the provider by reading, once', async () => {
    const provider = createFakePaymentProvider({ now: () => at });
    const real = provider.refundPayment.bind(provider);
    provider.refundPayment = async (request) => {
      await real(request);
      return resetOnReply();
    };
    const request = refundRequest('refund:exception-a:0');

    expect(await refundOnce(t.db, seeded.first, provider, request, at)).toBeNull();
    expect(await state(`refund:${request.idempotencyKey}`)).toMatchObject({
      state: 'submitted_unknown',
      submissions: 1,
    });

    const retried = await refundOnce(t.db, seeded.first, provider, request, at);
    expect(retried).toMatchObject({ status: 'succeeded', amountPence: 4_500 });
    const told = await confirmHeldRefund(t.db, seeded.first, provider, request, at);
    expect(told).toMatchObject({ outcome: 'confirmed', refund: { reference: retried!.reference } });
    expect(await state(`refund:${request.idempotencyKey}`)).toMatchObject({
      state: 'confirmed',
      submissions: 1,
      reference: retried!.reference,
    });
    // The provider was asked to give money back once; the retry and its webhook only read.
    expect(provider.createCalls()).toEqual([
      { kind: 'refund', effectKey: `refund:${request.idempotencyKey}` },
    ]);
  });

  it('stays held when the provider holds nothing under the key, never asking for the money again', async () => {
    const provider = createFakePaymentProvider({ now: () => at });
    provider.refundPayment = async () => resetOnReply();
    const request = refundRequest('refund:exception-miss:0');
    expect(await refundOnce(t.db, seeded.first, provider, request, at)).toBeNull();
    expect(await refundOnce(t.db, seeded.first, provider, request, at)).toBeNull();
    expect(await confirmHeldRefund(t.db, seeded.first, provider, request, at)).toEqual({
      outcome: 'held',
      refund: null,
    });
    expect(await state(`refund:${request.idempotencyKey}`)).toMatchObject({
      state: 'submitted_unknown',
      submissions: 1,
    });
  });

  it("fails the provider's own telling when its record cannot be read, so it is delivered again", async () => {
    const provider = createFakePaymentProvider({ now: () => at });
    provider.refundPayment = async () => resetOnReply();
    const request = refundRequest('refund:exception-unread:0');
    expect(await refundOnce(t.db, seeded.first, provider, request, at)).toBeNull();
    provider.findRefund = async () => {
      throw new Error('the provider could not be reached');
    };
    await expect(confirmHeldRefund(t.db, seeded.first, provider, request, at)).rejects.toThrow(
      'the provider could not be reached',
    );
    // A press meanwhile stays held rather than failing.
    expect(await refundOnce(t.db, seeded.first, provider, request, at)).toBeNull();
    expect(await state(`refund:${request.idempotencyKey}`)).toMatchObject({
      state: 'submitted_unknown',
      submissions: 1,
    });
  });

  it('holds a refund of another amount, and one with no reference, rather than booking either', async () => {
    const answer = (amountPence: number, reference: string): ProviderRefund => ({
      reference,
      status: 'succeeded',
      amountPence,
      failure: null,
      succeededAt: at,
    });
    const wrong = refundRequest('refund:exception-wrong:0');
    const smaller = {
      name: 'fake',
      refundPayment: async () => answer(1_000, 're_other'),
      findRefund: async () => answer(1_000, 're_other'),
    };
    expect(await refundOnce(t.db, seeded.first, smaller, wrong, at)).toBeNull();
    expect(await refundOnce(t.db, seeded.first, smaller, wrong, at)).toBeNull();
    expect(await state(`refund:${wrong.idempotencyKey}`)).toMatchObject({ state: 'submitted_unknown' });

    const blank = refundRequest('refund:exception-blank:0');
    const nameless = { name: 'fake', refundPayment: async () => answer(4_500, '') };
    expect(await refundOnce(t.db, seeded.first, nameless, blank, at)).toBeNull();
    expect(await state(`refund:${blank.idempotencyKey}`)).toMatchObject({ state: 'submitted_unknown' });
  });

  it('asks nothing while another caller is still answering for the key, and looks once that claim is stale', async () => {
    const request = refundRequest('refund:exception-slow:0');
    const slow = createFakePaymentProvider({ now: () => at });
    const real = slow.refundPayment.bind(slow);
    let answered = false;
    let during: ProviderRefund | null | undefined;
    slow.refundPayment = async (asked) => {
      const made = await real(asked);
      during = await refundOnce(t.db, seeded.first, slow, request, at);
      answered = true;
      return made;
    };
    await refundOnce(t.db, seeded.first, slow, request, at);
    expect([answered, during]).toEqual([true, null]);
    expect(slow.createCalls()).toHaveLength(1);

    // A worker that claimed the key and died mid-call: the provider made the refund, the row is left
    // `submitting`, and nobody is answering for it.
    const crashed = refundRequest('refund:exception-crashed:0');
    const key = `refund:${crashed.idempotencyKey}`;
    const gone = createFakePaymentProvider({ now: () => at });
    await withBusiness(t.db, seeded.first, async (scope) => {
      await recordEffect(scope, {
        effectKey: key,
        kind: 'refund',
        operation: 'refund_payment',
        subjectRef: `job:${crashed.jobId}`,
        amountPence: crashed.amountPence,
        provider: gone.name,
        at,
      });
      await claimEffect(scope, key, at);
    });
    await gone.refundPayment(crashed);
    expect(await refundOnce(t.db, seeded.first, gone, crashed, at)).toBeNull();
    const later = new Date(at.getTime() + EFFECT_STALE_MS);
    expect(await refundOnce(t.db, seeded.first, gone, crashed, later)).toMatchObject({
      status: 'succeeded',
    });
    expect(await state(key)).toMatchObject({ state: 'confirmed', submissions: 1 });
    expect(gone.createCalls()).toHaveLength(1);
  });

  it('keeps the time the provider gave on a refund a later caller reads back', async () => {
    const provider = createFakePaymentProvider({ now: () => new Date('2026-10-07T12:00:01Z') });
    const request = refundRequest('refund:exception-time:0');
    await refundOnce(t.db, seeded.first, provider, request, new Date('2026-10-07T12:30:00Z'));
    const read = await refundOnce(t.db, seeded.first, provider, request, new Date('2026-10-07T13:00:00Z'));
    expect(read?.succeededAt).toEqual(new Date('2026-10-07T12:00:01Z'));
  });

  it('records the claim before the provider is asked, and answers a refusal from the record', async () => {
    const provider = createFakePaymentProvider({ now: () => at });
    provider.failRefunds('insufficient_funds');
    const request = refundRequest('refund:exception-b:0');
    const seen: unknown[] = [];
    const real = provider.refundPayment.bind(provider);
    provider.refundPayment = async (asked) => {
      seen.push(await state(`refund:${asked.idempotencyKey}`));
      return real(asked);
    };

    const refused = await refundOnce(t.db, seeded.first, provider, request, at);
    expect(refused).toMatchObject({ status: 'failed', failure: 'insufficient_funds' });
    expect(seen).toEqual([{ state: 'submitting', submissions: 1, reference: null }]);

    const retried = await refundOnce(t.db, seeded.first, provider, request, at);
    expect(retried).toMatchObject({ status: 'failed', failure: 'insufficient_funds' });
    expect(seen).toHaveLength(1);
  });
});

describe('a charge under its effect key', () => {
  const request = (idempotencyKey: string): CardChargeRequest => ({
    idempotencyKey,
    businessId: seeded.first.businessId,
    about: {
      jobId: '00000000-0000-4000-8000-000000000a02',
      checkoutId: '00000000-0000-4000-8000-000000000a03',
    },
    amountPence: 6_000,
    currency: 'GBP',
    card: { customerRef: 'cus_test_1', methodRef: 'pm_test_1' },
    description: 'Handy Services booking deposit',
  });
  /** `answers` is what each charge returns; `held` is what the provider already holds, read without charging. */
  const cards = (answers: CardChargeResult[], held: CardChargeResult | null = null) => {
    const asked: string[] = [];
    return {
      asked,
      provider: {
        name: 'fake',
        cards: {
          charge: async (charge: CardChargeRequest) => {
            asked.push(charge.idempotencyKey);
            const answer = answers.shift();
            if (!answer) throw new Error('timeout');
            return answer;
          },
          findCharge: async () => held,
        },
      },
    };
  };

  it('takes a charge once and answers a retry, a decline included, from the record', async () => {
    const paid = cards([{ status: 'succeeded', reference: 'ch_1', at }]);
    const first = await chargeOnce(t.db, seeded.first, paid.provider, request('c-ok'), at);
    const retry = await chargeOnce(t.db, seeded.first, paid.provider, request('c-ok'), at);
    expect([first.status, retry.status, paid.asked.length]).toEqual(['succeeded', 'succeeded', 1]);
    expect(retry).toMatchObject({ reference: 'ch_1' });

    const declined = cards([{ status: 'declined', reference: null, reason: 'insufficient_funds' }]);
    await chargeOnce(t.db, seeded.first, declined.provider, request('c-no'), at);
    const again = await chargeOnce(t.db, seeded.first, declined.provider, request('c-no'), at);
    expect(again).toMatchObject({ status: 'declined', reason: 'insufficient_funds' });
    expect(declined.asked).toHaveLength(1);
  });

  it('holds a charge whose answer was lost, and asks after it under the same key without a second charge', async () => {
    const lost = cards([]);
    expect(await chargeOnce(t.db, seeded.first, lost.provider, request('c-lost'), at)).toEqual({
      status: 'held',
    });
    expect(await state('charge:c-lost')).toMatchObject({ state: 'submitted_unknown', submissions: 1 });

    const missing = cards([{ status: 'succeeded', reference: 'ch_x', at }], null);
    expect(await chargeOnce(t.db, seeded.first, missing.provider, request('c-lost'), at)).toEqual({
      status: 'held',
    });
    expect(missing.asked).toHaveLength(0);

    const found = cards([], { status: 'succeeded', reference: 'ch_2', at });
    const later = await chargeOnce(t.db, seeded.first, found.provider, request('c-lost'), at);
    expect(later).toMatchObject({ status: 'succeeded', reference: 'ch_2' });
    expect(found.asked).toHaveLength(0);
    expect(await state('charge:c-lost')).toEqual({ state: 'confirmed', submissions: 1, reference: 'ch_2' });
  });

  it('asks the fake provider to charge a saved card once, however often the booking is retried', async () => {
    const provider = createFakePaymentProvider({ now: () => at });
    const booking = request('landlord-booking:c-fake');
    const first = await chargeOnce(t.db, seeded.first, provider, booking, at);
    const second = await chargeOnce(t.db, seeded.first, provider, booking, at);
    expect([first, second]).toEqual([
      { status: 'succeeded', reference: provider.cardCharges()[0]!.reference, at },
      { status: 'succeeded', reference: provider.cardCharges()[0]!.reference, at },
    ]);
    expect(provider.createCalls()).toEqual([{ kind: 'charge', effectKey: 'charge:landlord-booking:c-fake' }]);
  });
});

describe('a card refund under its effect key', () => {
  it('is asked once for its key, and a lost answer is found by reading', async () => {
    const provider = createFakePaymentProvider({ now: () => at });
    const cards = provider.cards!;
    const real = cards.refund.bind(cards);
    let lose = true;
    cards.refund = async (asked) => {
      const made = await real(asked);
      return lose ? resetOnReply() : made;
    };
    const request = {
      idempotencyKey: 'night-visit-refund:x',
      businessId: seeded.first.businessId,
      reference: 'fake_card_pay_invented',
      amountPence: 6_000,
    };
    const about = { subjectRef: 'job:00000000-0000-4000-8000-000000000a04' };
    expect(await cardRefundOnce(t.db, seeded.first, provider, request, about, at)).toBeNull();
    lose = false;
    const found = await cardRefundOnce(t.db, seeded.first, provider, request, about, at);
    const again = await cardRefundOnce(t.db, seeded.first, provider, request, about, at);
    expect([found?.status, again?.status, again?.reference]).toEqual([
      'succeeded',
      'succeeded',
      found?.reference,
    ]);
    expect(provider.createCalls()).toEqual([
      { kind: 'refund', effectKey: 'card-refund:night-visit-refund:x' },
    ]);
  });
});

// Intent: HAO-1848, the rest of a Handy Guarantee refund made only in part is asked under a new key once
// the part is posted, so the part must be read whole: a first send reads every paid payment of the job as
// it stands (`refundOnce`'s `lookFrom`), and a part on one its request does not name, missed, would be
// asked for again with the rest.
describe('a refund made only in part', () => {
  it('is read back on every payment of the job as it stands, not only those its request names', async () => {
    const provider = createFakePaymentProvider({ now: () => at });
    provider.refundInPart(1_500);
    const request = { ...refundRequest('refund:exception-p:0'), paymentReferences: ['fake_pay_1'] };
    expect(await refundOnce(t.db, seeded.first, provider, request, at)).toMatchObject({ status: 'pending' });
    const read: (string[] | undefined)[] = [];
    const find = provider.findRefund!.bind(provider);
    provider.findRefund = async (asked) => {
      read.push(asked.paymentReferences);
      return find(asked);
    };

    const later = new Date(at.getTime() + EFFECT_STALE_MS);
    const settled = await settlePartialRefund(t.db, seeded.first, provider, request, later, undefined, {
      lookFrom: async () => ['fake_pay_1', 'fake_pay_2'],
    });
    expect(read).toEqual([['fake_pay_1', 'fake_pay_2']]);
    expect(settled).toMatchObject({ status: 'failed', amountPence: 4_500, madePence: 1_500 });
    expect(await state(`refund:${request.idempotencyKey}`)).toMatchObject({
      state: 'failed',
      submissions: 1,
    });
  });
});

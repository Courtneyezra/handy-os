/**
 * Intent: HAO-1783, the effect key. An outside effect is recorded under one key before it is sent;
 * a retry or a restart never asks the provider twice; an effect of unknown outcome is held, and the
 * provider's own word settles it once. `dispatchEffect` is that order for one send: only the caller
 * that claims the key calls the provider, with the claim already committed.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  claimEffect,
  dispatchEffect,
  EffectKeyError,
  EFFECT_STALE_MS,
  holdStaleEffects,
  readEffect,
  recordEffect,
  settleChargesByReceipt,
  settleEffect,
  unsettledEffects,
  withBusiness,
} from './index';
import { createTestDatabase, seedTestBusinesses, type SeededBusiness, type TestDatabase } from './testing';

let t: TestDatabase;
let business: SeededBusiness;
const at = new Date('2026-12-01T10:00:00Z');
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

const message = (key: string, provider = 'whatsapp') => ({
  effectKey: key,
  kind: 'message' as const,
  operation: 'agent.desk',
  subjectRef: 'turn:0001',
  provider,
  at,
});
const stateOf = async (key: string) => (await withBusiness(t.db, business, (s) => readEffect(s, key)))!.state;

describe('the effect key', () => {
  it('records an intent once and refuses the same key for a different effect or provider', async () => {
    const first = await withBusiness(t.db, business, (scope) => recordEffect(scope, message('k-record')));
    const again = await withBusiness(t.db, business, (scope) => recordEffect(scope, message('k-record')));
    expect([first.recorded, again.recorded, again.intent.id]).toEqual([true, false, first.intent.id]);
    await expect(
      withBusiness(t.db, business, (scope) => recordEffect(scope, message('k-record', 'sms'))),
    ).rejects.toThrow(EffectKeyError);
  });

  it('lets one caller claim a key, and settles it once: a later answer never moves a settled effect', async () => {
    await withBusiness(t.db, business, (scope) => recordEffect(scope, message('k-once')));
    const claims = [];
    for (let i = 0; i < 2; i++)
      claims.push(await withBusiness(t.db, business, (scope) => claimEffect(scope, 'k-once', at)));
    expect(claims.map((claim) => claim.claimed)).toEqual([true, false]);
    const settled = await withBusiness(t.db, business, (scope) =>
      settleEffect(scope, 'k-once', { state: 'confirmed', providerReference: 'SM_1' }, at),
    );
    const late = await withBusiness(t.db, business, (scope) =>
      settleEffect(scope, 'k-once', { state: 'failed' }, at),
    );
    expect([settled.state, late.state, late.providerReference]).toEqual(['confirmed', 'confirmed', 'SM_1']);
  });

  it('holds a lost answer as unknown, never lets a second caller claim it, and lets the provider’s word settle it', async () => {
    await withBusiness(t.db, business, (scope) => recordEffect(scope, message('k-lost')));
    await withBusiness(t.db, business, (scope) => claimEffect(scope, 'k-lost', at));
    await withBusiness(t.db, business, (scope) =>
      settleEffect(scope, 'k-lost', { state: 'submitted_unknown' }, at),
    );
    const retry = await withBusiness(t.db, business, (scope) => claimEffect(scope, 'k-lost', at));
    expect([retry.claimed, retry.intent.state, retry.intent.submissions]).toEqual([
      false,
      'submitted_unknown',
      1,
    ]);
    const confirmed = await withBusiness(t.db, business, (scope) =>
      settleEffect(scope, 'k-lost', { state: 'confirmed', providerReference: 'SM_9' }, at),
    );
    expect([confirmed.state, confirmed.providerReference]).toEqual(['confirmed', 'SM_9']);
  });

  it('is held to one submission by the database', async () => {
    await expect(
      t.admin(`update effect_intents set submissions = 2, state = 'submitting' where effect_key = 'k-once'`),
    ).rejects.toThrow(/effect_intents_once_check/);
  });

  it('holds the claims nobody is answering for any more, and only those, on the worker pass', async () => {
    for (const key of ['k-old', 'k-fresh']) {
      await withBusiness(t.db, business, (scope) => recordEffect(scope, message(key)));
    }
    await withBusiness(t.db, business, (scope) => claimEffect(scope, 'k-old', at));
    const later = new Date(at.getTime() + EFFECT_STALE_MS);
    await withBusiness(t.db, business, (scope) => claimEffect(scope, 'k-fresh', later));

    const held = await withBusiness(t.db, business, (scope) => holdStaleEffects(scope, later));
    expect(held).toEqual(['k-old']);
    expect([await stateOf('k-old'), await stateOf('k-fresh')]).toEqual(['submitted_unknown', 'submitting']);
  });
});

describe('one send under its effect key', () => {
  const refund = (key: string) => ({
    effectKey: key,
    kind: 'refund' as const,
    operation: 'refund_payment',
    subjectRef: 'job:0001',
    amountPence: 2_500,
    provider: 'stripe',
    at,
  });

  it('calls the provider once, with its claim already committed, and a repeat reads the record', async () => {
    const seen: unknown[] = [];
    const send = async () => {
      const row = await withBusiness(t.db, business, (scope) => readEffect(scope, 'k-send'));
      seen.push([row?.state, row?.submissions]);
      return { status: 'confirmed' as const, providerReference: 're_1' };
    };
    const first = await dispatchEffect(t.db, business, { ...refund('k-send'), send });
    const again = await dispatchEffect(t.db, business, { ...refund('k-send'), send });
    expect(seen).toEqual([['submitting', 1]]);
    expect([first.sent, first.intent.state, first.intent.providerReference]).toEqual([
      true,
      'confirmed',
      're_1',
    ]);
    expect([again.sent, again.reply, again.intent.state]).toEqual([false, null, 'confirmed']);
  });

  it('holds a send that threw, and one that answered pending with its reference, and lists only those as unsettled', async () => {
    const threw = await dispatchEffect(t.db, business, {
      ...refund('k-threw'),
      send: () => Promise.reject(new Error('socket hang up')),
    });
    const pending = await dispatchEffect(t.db, business, {
      ...refund('k-pending'),
      send: async () => ({ status: 'pending' as const, providerReference: 're_2' }),
    });
    expect([threw.sent, threw.intent.state, threw.intent.submissions]).toEqual([
      true,
      'submitted_unknown',
      1,
    ]);
    expect([pending.intent.state, pending.intent.providerReference]).toEqual(['submitted_unknown', 're_2']);
    const unsettled = await withBusiness(t.db, business, (scope) =>
      unsettledEffects(scope, 'refund_payment'),
    );
    expect(unsettled.map((row) => row.effectKey).sort()).toEqual(['k-pending', 'k-threw']);
  });
});

// Intent: HAO-1774 part effect-keys. The provider's signed receipt settles the charges it answers: the
// one out under its reference, and one whose reference was never saved by the key the provider kept
// with it; never a charge for another amount or at another provider, and never one already settled.
describe('a payment receipt', () => {
  const charge = (key: string, amountPence = 6_700, provider = 'stripe') => ({
    effectKey: key,
    kind: 'charge' as const,
    operation: 'hosted_payment',
    subjectRef: `checkout:${key}`,
    amountPence,
    provider,
    at,
  });
  const putOut = (effect: ReturnType<typeof charge>, reference?: string) =>
    dispatchEffect(t.db, business, {
      ...effect,
      send: reference
        ? async () => ({ status: 'pending' as const, providerReference: reference })
        : () => Promise.reject(new Error('the answer was lost')),
    });
  const receipt = (providerReference: string, effectKeys: string[] = []) =>
    withBusiness(t.db, business, (scope) =>
      settleChargesByReceipt(scope, {
        provider: 'stripe',
        providerReference,
        effectKeys,
        amountPence: 6_700,
        outcome: 'confirmed',
        receipt: `payment:evt_${providerReference}`,
        at,
      }),
    );
  const settled = (rows: Awaited<ReturnType<typeof receipt>>) =>
    rows.map((row) => [row.effectKey, row.state, row.providerReference]);

  it('settles the charge under its reference, and one never told its reference by its key, once', async () => {
    await putOut(charge('receipt-ref'), 'cs_ref');
    await putOut(charge('receipt-lost'));
    await putOut(charge('receipt-other-amount', 100));
    await putOut(charge('receipt-other-provider', 6_700, 'fake'));

    expect(settled(await receipt('cs_ref'))).toEqual([['receipt-ref', 'confirmed', 'cs_ref']]);
    const keys = ['receipt-lost', 'receipt-other-amount', 'receipt-other-provider'];
    expect(settled(await receipt('cs_lost', keys))).toEqual([['receipt-lost', 'confirmed', 'cs_lost']]);
    expect(await receipt('cs_lost', keys)).toEqual([]);
    expect(await stateOf('receipt-other-amount')).toBe('submitted_unknown');
    expect(await stateOf('receipt-other-provider')).toBe('submitted_unknown');
  });
});

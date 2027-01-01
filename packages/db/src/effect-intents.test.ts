/**
 * Intent: HAO-1783, the effect key. An outside effect is recorded under one key before it is sent;
 * a retry or a restart never asks the provider twice; an effect of unknown outcome is held, and the
 * provider's own word settles it once.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  claimEffect,
  EffectKeyError,
  EFFECT_STALE_MS,
  holdStaleEffects,
  readEffect,
  recordEffect,
  settleEffect,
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
  it('records an intent once and refuses the same key for a different effect', async () => {
    const first = await withBusiness(t.db, business, (scope) => recordEffect(scope, message('k-record')));
    const again = await withBusiness(t.db, business, (scope) => recordEffect(scope, message('k-record')));
    expect([first.recorded, again.recorded, again.intent.id]).toEqual([true, false, first.intent.id]);
    await expect(
      withBusiness(t.db, business, (scope) => recordEffect(scope, { ...message('k-record'), subjectRef: 'turn:0002' })),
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

/**
 * Intent: HAO-2130's treg-caller part. Every call to treg goes through one caller that sends the token, an
 * Idempotency-Key built from job, week and request, and X-Treg-Route-Max-Cost, and keeps the tool, treg's
 * own charge, its call id and the outcome with an event; a month's spend is held under
 * `growth.treg_cap_usd` ($5 by default), so a call that would pass it is not sent; treg's refusals are kept
 * and told once, never retried; and a provider failure throws so the queue can try the same key again.
 * treg is played by a fake server: no live call is made.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  setTregCapUsd,
  takeTregStop,
  tregCapUsd,
  tregFromEnv,
  TregProviderError,
  type TregRequest,
} from './index';
import { fakeDataForSeo, FAKE_TREG_TASK_COST_MICRO } from './testing';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

const batch = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    keyword: 'handyman',
    location_coordinate: '52.95,-1.15,15z',
    tag: `0:${i}:handyman`,
  }));
const ask = (runOn: string, overrides: Partial<TregRequest> = {}): TregRequest => ({
  job: 'growth.test',
  runOn,
  request: 'task_post:0',
  tool: 'dataforseo.serp.google.maps',
  path: 'dataforseo/serp/google/maps/task_post',
  body: batch(3),
  maxCostUsd: 0.01,
  ...overrides,
});
const rows = (business: SeededBusinesses['first'], runOn: string) =>
  t.admin<{
    outcome: string;
    refusal: string | null;
    status: number | null;
    charge_micro: number;
    call_id: string | null;
    idempotency_key: string;
    tool: string;
  }>(
    `select outcome, refusal, status, charge_micro, call_id, idempotency_key, tool from treg_calls
      where business_id = $1 and run_on = $2 order by created_at, id`,
    [business.businessId, runOn],
  );
const caller = (fake: ReturnType<typeof fakeDataForSeo>) =>
  tregFromEnv({ TREG_KEY: 'test-treg-key' }, fake.fetchImpl)!;
const lists = () => ['a'];

describe('the one treg caller', () => {
  it('is off without the token', () => {
    expect(tregFromEnv({})).toBeNull();
    expect(tregFromEnv({ TREG_KEY: '  ' })).toBeNull();
  });

  it('sends the token, a job-week-request key and the ceiling, and records the charge treg reports with an event', async () => {
    const fake = fakeDataForSeo({ lists });
    const result = await caller(fake).call(t.db, seeded.first, ask('2027-03-01'));
    expect(result).toMatchObject({
      kind: 'ok',
      chargeMicro: 3 * FAKE_TREG_TASK_COST_MICRO,
      callId: 'call-1',
    });
    expect(fake.requests).toEqual([
      {
        url: 'https://treg.to/call/dataforseo/serp/google/maps/task_post',
        token: 'test-treg-key',
        idempotencyKey: 'growth.test:2027-03-01:task_post:0',
        maxCost: '0.01',
      },
    ]);
    // The recorded charge is the header's (840), not the ceiling the caller asked for (10000).
    expect(await rows(seeded.first, '2027-03-01')).toEqual([
      {
        outcome: 'ok',
        refusal: null,
        status: 200,
        charge_micro: 840,
        call_id: 'call-1',
        idempotency_key: 'growth.test:2027-03-01:task_post:0',
        tool: 'dataforseo.serp.google.maps',
      },
    ]);
    const events = await t.admin<{ payload: unknown }>(
      `select e.payload from events e join treg_calls c on c.business_id = e.business_id and c.id = e.subject_id
        where e.business_id = $1 and e.type = 'treg.call' and c.run_on = '2027-03-01'`,
      [seeded.first.businessId],
    );
    expect(events.map((e) => e.payload)).toEqual([
      { tool: 'dataforseo.serp.google.maps', outcome: 'ok', chargeMicro: 840 },
    ]);
    expect(await rows(seeded.second, '2027-03-01')).toEqual([]);
  });
});

describe('the monthly cap', () => {
  /** A call that treg bills `micro` for, as an earlier week's read would have been. */
  const spend = (business: SeededBusinesses['first'], runOn: string, micro: number) =>
    caller(
      fakeDataForSeo({
        lists,
        reply: () =>
          Response.json(
            {},
            { headers: { 'x-treg-cost-micro': String(micro), 'x-treg-call-id': 'call-spent' } },
          ),
      }),
    ).call(t.db, business, ask(runOn, { request: 'spent', maxCostUsd: 0.001 }));

  it('defaults to five dollars, and takes a figure from 0 to 50 through the settings writer', async () => {
    const owner = partyActor(seeded.second.parties.owner);
    expect(await withBusiness(t.db, seeded.second, (scope) => tregCapUsd(scope))).toBe(5);
    await withBusiness(t.db, seeded.second, (scope) => setTregCapUsd(scope, 50, owner, new Date()));
    expect(await withBusiness(t.db, seeded.second, (scope) => tregCapUsd(scope))).toBe(50);
    await withBusiness(t.db, seeded.second, (scope) => setTregCapUsd(scope, 0, owner, new Date()));
    expect(await withBusiness(t.db, seeded.second, (scope) => tregCapUsd(scope))).toBe(0);
    await expect(
      withBusiness(t.db, seeded.second, (scope) => setTregCapUsd(scope, 50.01, owner, new Date())),
    ).rejects.toThrow(/0 to 50/);
    await expect(
      withBusiness(t.db, seeded.second, (scope) => setTregCapUsd(scope, -1, owner, new Date())),
    ).rejects.toThrow(/0 to 50/);
    await withBusiness(t.db, seeded.second, (scope) => setTregCapUsd(scope, 5, owner, new Date()));
  });

  it('sends nothing for a $0.02 call in a month at $4.99, and keeps the stop', async () => {
    await spend(seeded.first, '2027-04-05', 4_990_000);
    const fake = fakeDataForSeo({ lists });
    const result = await caller(fake).call(t.db, seeded.first, ask('2027-04-12', { maxCostUsd: 0.02 }));
    expect(result).toEqual({ kind: 'stopped', reason: 'cap' });
    expect(fake.requests).toEqual([]);
    expect((await rows(seeded.first, '2027-04-12')).map((r) => [r.outcome, r.charge_micro])).toEqual([
      ['capped', 0],
    ]);
  });

  it('sends a call that just fits, and counts only the month it runs in', async () => {
    await spend(seeded.first, '2027-05-05', 4_980_000);
    const fake = fakeDataForSeo({ lists });
    const fits = await caller(fake).call(t.db, seeded.first, ask('2027-05-12', { maxCostUsd: 0.02 }));
    expect(fits.kind).toBe('ok');
    const nextMonth = await caller(fake).call(t.db, seeded.first, ask('2027-06-01', { maxCostUsd: 0.02 }));
    expect(nextMonth.kind).toBe('ok');
    expect(fake.requests).toHaveLength(2);
  });

  it('tells the founder once, and not again while the cap goes on', async () => {
    const founder = partyActor(seeded.first.parties.owner);
    const fake = fakeDataForSeo({ lists });
    await caller(fake).call(t.db, seeded.first, ask('2027-04-19', { maxCostUsd: 0.02 }));
    const told = await withBusiness(t.db, seeded.first, (scope) => takeTregStop(scope, founder, new Date()));
    expect(told).toMatchObject({ reason: 'cap', refusal: null });
    expect(
      await withBusiness(t.db, seeded.first, (scope) => takeTregStop(scope, founder, new Date())),
    ).toBeNull();
    // A later week stopped by the same cap is already told.
    await caller(fake).call(t.db, seeded.first, ask('2027-04-26', { maxCostUsd: 0.02 }));
    expect(
      await withBusiness(t.db, seeded.first, (scope) => takeTregStop(scope, founder, new Date())),
    ).toBeNull();
    expect(
      await withBusiness(t.db, seeded.second, (scope) => takeTregStop(scope, founder, new Date())),
    ).toBeNull();
  });
});

describe("treg's refusals", () => {
  const refusals = [
    [401, {}, 'unauthorized'],
    [402, { error: 'insufficient_balance' }, 'insufficient_balance'],
    [402, { error: 'route_max_cost' }, 'route_max_cost'],
    [403, { error: 'funds_required' }, 'funds_required'],
    [429, { error: 'member_spend_cap_reached' }, 'member_spend_cap_reached'],
  ] as const;

  it.each(refusals)(
    'keeps a %i (%j) as %s, never retries it, and tells it once',
    async (status, body, name) => {
      const runOn = `2027-07-${String(10 + refusals.findIndex((r) => r[2] === name)).padStart(2, '0')}`;
      const founder = partyActor(seeded.second.parties.owner);
      const fake = fakeDataForSeo({ lists, reply: () => Response.json(body, { status }) });
      const treg = caller(fake);
      expect(await treg.call(t.db, seeded.second, ask(runOn))).toEqual({
        kind: 'stopped',
        reason: 'refused',
      });
      expect(await rows(seeded.second, runOn)).toMatchObject([
        { outcome: 'refused', refusal: name, status, charge_micro: 0 },
      ]);
      // The same week's next request is not sent.
      expect(await treg.call(t.db, seeded.second, ask(runOn, { request: 'task_get:1' }))).toEqual({
        kind: 'stopped',
        reason: 'refused',
      });
      expect(fake.requests).toHaveLength(1);
      expect(
        await withBusiness(t.db, seeded.second, (scope) => takeTregStop(scope, founder, new Date())),
      ).toMatchObject({ reason: 'refused', refusal: name });
      expect(
        await withBusiness(t.db, seeded.second, (scope) => takeTregStop(scope, founder, new Date())),
      ).toBeNull();
    },
  );
});

describe("a failure on treg's or the provider's side", () => {
  const failures = [
    [424, { error: 'upstream_failed' }],
    [429, { error: 'provider_rate_limited' }],
    [503, {}],
  ] as const;

  it.each(failures)('throws on a %i and sends the same key when tried again', async (status, body) => {
    const runOn = `2027-08-${String(status % 100).padStart(2, '0')}`;
    let failing = true;
    const fake = fakeDataForSeo({
      lists,
      reply: () => (failing ? Response.json(body, { status }) : undefined),
    });
    const treg = caller(fake);
    await expect(treg.call(t.db, seeded.first, ask(runOn))).rejects.toBeInstanceOf(TregProviderError);
    failing = false;
    expect((await treg.call(t.db, seeded.first, ask(runOn))).kind).toBe('ok');
    expect(fake.requests.map((r) => r.idempotencyKey)).toEqual([
      `growth.test:${runOn}:task_post:0`,
      `growth.test:${runOn}:task_post:0`,
    ]);
    expect((await rows(seeded.first, runOn)).map((r) => r.outcome)).toEqual(['failed', 'ok']);
  });

  it('throws when the call times out, and keeps the failure', async () => {
    const runOn = '2027-09-01';
    const treg = tregFromEnv({ TREG_KEY: 'test-treg-key' }, async () => {
      throw new DOMException('The operation timed out', 'TimeoutError');
    })!;
    await expect(treg.call(t.db, seeded.first, ask(runOn))).rejects.toBeInstanceOf(TregProviderError);
    expect((await rows(seeded.first, runOn)).map((r) => [r.outcome, r.status])).toEqual([['failed', null]]);
  });
});

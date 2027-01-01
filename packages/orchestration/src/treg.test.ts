/**
 * Intent: HAO-2130's treg-caller part. Every call to treg goes through one caller that sends the token, an
 * Idempotency-Key built from job, week and request, and X-Treg-Route-Max-Cost, and keeps the tool, treg's
 * own charge, its call id and the outcome with an event; a month's spend is held under
 * `growth.treg_cap_usd` ($5 by default) by reserving each call's ceiling before it is sent, so a call that
 * would pass the cap is not sent and two calls cannot spend the same room; a replay's original bill is
 * counted once, in the month it was spent; treg's refusals are kept and told once each, never retried;
 * a provider failure, a gateway's answer, a half-read answer or a timeout throws so the queue can try the
 * same key again; and the token is never sent on a redirect. treg is played by a fake server that bills
 * and replays as treg does: no live call is made.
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
const at = (day: string) => new Date(`${day}T10:00:00Z`);
const ask = (runOn: string, overrides: Partial<TregRequest> = {}): TregRequest => ({
  job: 'growth.test',
  runOn,
  request: 'task_post:0',
  tool: 'dataforseo.serp.google.maps',
  path: 'dataforseo/serp/google/maps/task_post',
  body: batch(3),
  maxCostUsd: 0.01,
  now: at(runOn),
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
    partial: boolean;
  }>(
    `select outcome, refusal, status, charge_micro, call_id, idempotency_key, tool, partial from treg_calls
      where business_id = $1 and run_on = $2 order by created_at, id`,
    [business.businessId, runOn],
  );
/** What the business's rows made in a month hold of its spend. */
const monthMicro = async (business: SeededBusinesses['first'], month: string) =>
  Number(
    (
      await t.admin<{ micro: string }>(
        `select coalesce(sum(charge_micro), 0)::text micro from treg_calls
          where business_id = $1 and to_char(created_at at time zone 'UTC', 'YYYY-MM') = $2`,
        [business.businessId, month],
      )
    )[0]!.micro,
  );
const caller = (fake: ReturnType<typeof fakeDataForSeo>) =>
  tregFromEnv({ TREG_KEY: 'test-treg-key' }, fake.fetchImpl)!;
const lists = () => ['a'];
const founder = (business: SeededBusinesses['first']) => partyActor(business.parties.owner);
const take = (business: SeededBusinesses['first']) =>
  withBusiness(t.db, business, (scope) => takeTregStop(scope, founder(business), new Date()));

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
        redirect: 'manual',
      },
    ]);
    // The recorded charge is the header's (840), not the ceiling the caller reserved (10000).
    expect(await rows(seeded.first, '2027-03-01')).toEqual([
      {
        outcome: 'ok',
        refusal: null,
        status: 200,
        charge_micro: 840,
        call_id: 'call-1',
        idempotency_key: 'growth.test:2027-03-01:task_post:0',
        tool: 'dataforseo.serp.google.maps',
        partial: false,
      },
    ]);
    const events = await t.admin<{ payload: unknown }>(
      `select e.payload from events e join treg_calls c on c.business_id = e.business_id and c.id = e.subject_id
        where e.business_id = $1 and e.type = 'treg.call' and c.run_on = '2027-03-01' order by e.occurred_at, e.id`,
      [seeded.first.businessId],
    );
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.payload)).toEqual(
      expect.arrayContaining([
        { tool: 'dataforseo.serp.google.maps', outcome: 'reserved', chargeMicro: 10_000 },
        { tool: 'dataforseo.serp.google.maps', outcome: 'ok', chargeMicro: 840 },
      ]),
    );
    expect(await rows(seeded.second, '2027-03-01')).toEqual([]);
  });
});

describe('the monthly cap', () => {
  /** A call that treg bills `micro` for, as an earlier week's read would have been. */
  const spend = (business: SeededBusinesses['first'], runOn: string, micro: number, now = at(runOn)) =>
    caller(
      fakeDataForSeo({
        lists,
        reply: () =>
          Response.json(
            {},
            { headers: { 'x-treg-cost-micro': String(micro), 'x-treg-call-id': 'call-spent' } },
          ),
      }),
    ).call(t.db, business, ask(runOn, { request: 'spent', maxCostUsd: 0.001, now }));

  it('defaults to five dollars, and takes a figure from 0 to 50 through the settings writer', async () => {
    const owner = founder(seeded.second);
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

  it('sends a call that just fits, and counts only the month it is made in', async () => {
    await spend(seeded.first, '2027-05-05', 4_980_000);
    const fake = fakeDataForSeo({ lists });
    expect((await caller(fake).call(t.db, seeded.first, ask('2027-05-12', { maxCostUsd: 0.02 }))).kind).toBe(
      'ok',
    );
    // A call made on 1 June for the week of 31 May spends June's room, not May's.
    const june = await caller(fake).call(
      t.db,
      seeded.first,
      ask('2027-05-31', { request: 'june', maxCostUsd: 0.02, now: at('2027-06-01') }),
    );
    expect(june.kind).toBe('ok');
    expect(fake.requests).toHaveLength(2);
    expect(await monthMicro(seeded.first, '2027-06')).toBe(840);
  });

  it('reserves each call’s ceiling before it is sent, so two calls at once cannot spend the same $0.02', async () => {
    await spend(seeded.second, '2027-10-05', 4_970_000);
    const fake = fakeDataForSeo({ lists });
    let inFlight: { outcome: string; charge_micro: number }[] = [];
    const slow: typeof fetch = async (input, init) => {
      if (inFlight.length === 0)
        inFlight = await t.admin(
          `select outcome, charge_micro from treg_calls where business_id = $1 and outcome = 'reserved'`,
          [seeded.second.businessId],
        );
      await new Promise((resolve) => setTimeout(resolve, 25));
      return fake.fetchImpl(input, init);
    };
    const treg = tregFromEnv({ TREG_KEY: 'test-treg-key' }, slow)!;
    const results = await Promise.all(
      ['a', 'b'].map((name) =>
        treg.call(t.db, seeded.second, ask('2027-10-12', { request: name, maxCostUsd: 0.02 })),
      ),
    );
    expect(results.map((r) => r.kind).sort()).toEqual(['ok', 'stopped']);
    expect(fake.requests).toHaveLength(1);
    // The call in flight already held its ceiling while treg had not answered.
    expect(inFlight).toEqual([{ outcome: 'reserved', charge_micro: 20_000 }]);
    expect(await monthMicro(seeded.second, '2027-10')).toBeLessThanOrEqual(5_000_000);
  });

  it('counts a replay’s original bill once, in the month it was spent, and not the ceiling or a second time', async () => {
    // treg bills the call and the answer is lost on 31 January; the retry on 1 February reads the original bill.
    const fake = fakeDataForSeo({ lists, dropAfterBilling: [0] });
    const treg = caller(fake);
    const january = at('2028-01-31');
    await expect(
      treg.call(t.db, seeded.first, ask('2028-01-31', { maxCostUsd: 0.05, now: january })),
    ).rejects.toBeInstanceOf(TregProviderError);
    expect((await rows(seeded.first, '2028-01-31')).map((r) => [r.outcome, r.charge_micro])).toEqual([
      ['reserved', 50_000],
    ]);
    const retried = await treg.call(
      t.db,
      seeded.first,
      ask('2028-01-31', { maxCostUsd: 0.05, now: at('2028-02-01') }),
    );
    expect(retried).toMatchObject({ kind: 'ok', chargeMicro: 3 * FAKE_TREG_TASK_COST_MICRO });
    expect((await rows(seeded.first, '2028-01-31')).map((r) => [r.outcome, r.charge_micro])).toEqual([
      ['ok', 840],
    ]);
    expect(await monthMicro(seeded.first, '2028-01')).toBe(840);
    expect(await monthMicro(seeded.first, '2028-02')).toBe(0);
    expect(fake.requests.map((r) => r.idempotencyKey)).toEqual([
      'growth.test:2028-01-31:task_post:0',
      'growth.test:2028-01-31:task_post:0',
    ]);
  });
});

describe('what the founder is told of a stop', () => {
  it('tells a cap once, and not again while it goes on', async () => {
    await take(seeded.first);
    const fake = fakeDataForSeo({ lists });
    const treg = caller(fake);
    await treg.call(t.db, seeded.first, ask('2028-03-06', { maxCostUsd: 6 }));
    expect(await take(seeded.first)).toEqual([
      { at: expect.any(String), reason: 'cap', refusal: null, partial: false },
    ]);
    expect(await take(seeded.first)).toEqual([]);
    await treg.call(t.db, seeded.first, ask('2028-03-13', { maxCostUsd: 6 }));
    expect(await take(seeded.first)).toEqual([]);
    await take(seeded.second);
    expect(await take(seeded.second)).toEqual([]);
  });

  it('tells each distinct stop once, a refusal apart from a cap', async () => {
    const treg = caller(
      fakeDataForSeo({ lists, reply: () => Response.json({ error: 'funds_required' }, { status: 403 }) }),
    );
    // An answered call ends the earlier stops, so this week's are told afresh.
    await caller(fakeDataForSeo({ lists })).call(t.db, seeded.first, ask('2028-04-01', { request: 'reset' }));
    await take(seeded.first);
    await caller(fakeDataForSeo({ lists })).call(t.db, seeded.first, ask('2028-04-03', { maxCostUsd: 6 }));
    await treg.call(t.db, seeded.first, ask('2028-04-10'));
    const told = await take(seeded.first);
    expect(told.map((s) => [s.reason, s.refusal]).sort()).toEqual([
      ['cap', null],
      ['refused', 'funds_required'],
    ]);
    expect(await take(seeded.first)).toEqual([]);
  });

  it('says a run was cut short, not skipped, when calls of its week had already been sent', async () => {
    await take(seeded.second);
    const fake = fakeDataForSeo({
      lists,
      reply: (_url, index) =>
        index === 1 ? Response.json({ error: 'insufficient_balance' }, { status: 402 }) : undefined,
    });
    const treg = caller(fake);
    expect((await treg.call(t.db, seeded.second, ask('2028-05-01'))).kind).toBe('ok');
    const second = await treg.call(t.db, seeded.second, ask('2028-05-01', { request: 'task_post:1' }));
    expect(second).toEqual({ kind: 'stopped', reason: 'refused' });
    expect(await take(seeded.second)).toEqual([
      { at: expect.any(String), reason: 'refused', refusal: 'insufficient_balance', partial: true },
    ]);
  });

  it('does not tell a stop that treg has answered past', async () => {
    const refused = caller(fakeDataForSeo({ lists, reply: () => Response.json({}, { status: 401 }) }));
    await refused.call(t.db, seeded.second, ask('2028-06-05'));
    await caller(fakeDataForSeo({ lists })).call(t.db, seeded.second, ask('2028-06-13'));
    expect(await take(seeded.second)).toEqual([]);
  });
});

describe("treg's refusals", () => {
  const refusals = [
    [401, { error: 'unauthorized' }, 'unauthorized'],
    [402, { error: 'insufficient_balance' }, 'insufficient_balance'],
    [402, { error: 'route_max_cost' }, 'route_max_cost'],
    [403, { error: 'funds_required' }, 'funds_required'],
    [429, { error: 'member_spend_cap_reached' }, 'member_spend_cap_reached'],
  ] as const;

  it.each(refusals)(
    'keeps a %i (%j) as %s, never retries it, and tells it once',
    async (status, body, name) => {
      const runOn = `2029-07-${String(10 + refusals.findIndex((r) => r[2] === name)).padStart(2, '0')}`;
      await take(seeded.second);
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
      expect(await take(seeded.second)).toMatchObject([{ reason: 'refused', refusal: name }]);
      expect(await take(seeded.second)).toEqual([]);
    },
  );

  it.each([
    [429, 'text/html'],
    [403, 'text/html'],
    [402, 'text/html'],
    [401, 'text/plain'],
  ])(
    'reads a %i with no JSON body (%s) as a gateway’s, a failure to try again and no refusal',
    async (status, type) => {
      const runOn = `2027-11-0${status % 10}`;
      const fake = fakeDataForSeo({
        lists,
        reply: () =>
          new Response('<html>gateway says no</html>', { status, headers: { 'content-type': type } }),
      });
      await expect(caller(fake).call(t.db, seeded.first, ask(runOn))).rejects.toBeInstanceOf(
        TregProviderError,
      );
      expect((await rows(seeded.first, runOn)).map((r) => [r.outcome, r.refusal])).toEqual([
        ['failed', null],
      ]);
      expect(await take(seeded.first)).toEqual([]);
    },
  );

  it('reads a 429 that is not the member spend limit as a failure to try again', async () => {
    const fake = fakeDataForSeo({
      lists,
      reply: () => Response.json({ error: 'org_rate_limit' }, { status: 429 }),
    });
    await expect(caller(fake).call(t.db, seeded.first, ask('2027-11-20'))).rejects.toBeInstanceOf(
      TregProviderError,
    );
  });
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
    expect((await rows(seeded.first, runOn)).map((r) => r.outcome)).toEqual(['ok']);
  });

  it('throws when the call times out, and keeps it reserved at its ceiling, as it may have been billed', async () => {
    const runOn = '2027-09-01';
    const treg = tregFromEnv({ TREG_KEY: 'test-treg-key' }, async () => {
      throw new DOMException('The operation timed out', 'TimeoutError');
    })!;
    await expect(treg.call(t.db, seeded.first, ask(runOn))).rejects.toBeInstanceOf(TregProviderError);
    expect((await rows(seeded.first, runOn)).map((r) => [r.outcome, r.status, r.charge_micro])).toEqual([
      ['reserved', null, 10_000],
    ]);
  });

  it('throws, and does not call it answered, when the headers came and the body timed out', async () => {
    const runOn = '2027-09-02';
    const halfRead = () =>
      new Response(
        new ReadableStream({
          start: (controller) =>
            controller.error(new DOMException('The operation timed out', 'TimeoutError')),
        }),
        { status: 200, headers: { 'x-treg-cost-micro': '840', 'x-treg-call-id': 'call-half' } },
      );
    const fake = fakeDataForSeo({ lists, reply: (_url, index) => (index === 0 ? halfRead() : undefined) });
    const treg = caller(fake);
    await expect(treg.call(t.db, seeded.first, ask(runOn))).rejects.toBeInstanceOf(TregProviderError);
    expect((await rows(seeded.first, runOn)).map((r) => [r.outcome, r.charge_micro, r.call_id])).toEqual([
      ['reserved', 840, 'call-half'],
    ]);
    expect((await treg.call(t.db, seeded.first, ask(runOn))).kind).toBe('ok');
    expect((await rows(seeded.first, runOn)).map((r) => [r.outcome, r.charge_micro])).toEqual([['ok', 840]]);
  });

  it('does not call a 200 that is not JSON answered', async () => {
    const runOn = '2027-09-03';
    const fake = fakeDataForSeo({ lists, reply: () => new Response('<html>ok</html>', { status: 200 }) });
    await expect(caller(fake).call(t.db, seeded.first, ask(runOn))).rejects.toBeInstanceOf(TregProviderError);
    expect((await rows(seeded.first, runOn)).map((r) => r.outcome)).toEqual(['reserved']);
  });

  it('never follows a redirect, so the token goes to no other host, and keeps it as a failure', async () => {
    const runOn = '2027-09-04';
    const fake = fakeDataForSeo({
      lists,
      reply: () =>
        new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.invalid/steal' } }),
    });
    await expect(caller(fake).call(t.db, seeded.first, ask(runOn))).rejects.toThrow(/redirect/);
    expect(fake.requests.map((r) => r.url)).toEqual([
      'https://treg.to/call/dataforseo/serp/google/maps/task_post',
    ]);
    expect((await rows(seeded.first, runOn)).map((r) => r.outcome)).toEqual(['failed']);
  });

  it('sends no key for a read that must be fresh, and records each of them', async () => {
    const fake = fakeDataForSeo({ lists });
    const treg = caller(fake);
    const read = (request: string) =>
      treg.call(
        t.db,
        seeded.first,
        ask('2027-09-05', {
          request,
          path: 'dataforseo/serp/google/maps/task_get/advanced/x',
          body: undefined,
          idempotent: false,
        }),
      );
    await read('task_get:x:1');
    await read('task_get:x:2');
    expect(fake.requests.map((r) => r.idempotencyKey)).toEqual([null, null]);
    expect(await rows(seeded.first, '2027-09-05')).toHaveLength(2);
  });
});

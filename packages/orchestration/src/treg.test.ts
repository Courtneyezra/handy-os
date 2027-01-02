/**
 * Intent: HAO-2130's treg-caller part, with the engineering calls taken at HAO-2147's stops. Every call to
 * treg goes through one caller that sends the token, an Idempotency-Key built from job, week and request, and
 * X-Treg-Route-Max-Cost, and keeps the tool, the charge treg names, its call id and the outcome with an
 * event. A month's spend is held under `growth.treg_cap_usd` ($5 by default) by reserving each call's ceiling
 * before it is sent, in the month of the real send. A call whose outcome is uncertain counts at its ceiling
 * and is never sent again by itself: the week stops and says so. Only a call proven never sent is tried
 * again. treg's refusals are kept, never retried, and told once shown; a stop stays listed until the panel
 * says it drew it, whatever happens after; the token is never sent on a redirect. treg is played by a fake
 * that bills as treg does: no live call is made.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { sql } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  markTregStopsShown,
  setTregCapUsd,
  tregCapUsd,
  tregFromEnv,
  tregStopsToShow,
  TregProviderError,
  type TregRequest,
} from './index';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

type Business = SeededBusinesses['first'];
const at = (day: string) => new Date(`${day}T10:00:00Z`);
/** The clock the caller reads: the moment a call is really sent, which a test moves with `ask`. */
let clockNow = at('2027-01-01');
/** A request for a week's run; `when` is the moment it is really sent, which is not the week's own day when a queue is late. */
const ask = (runOn: string, overrides: Partial<TregRequest> = {}, when = runOn): TregRequest => {
  clockNow = at(when);
  return {
    job: 'growth.test',
    runOn,
    request: 'call:0',
    tool: 'test.tool',
    path: 'test/tool/run',
    body: { input: 'x' },
    maxCostUsd: 0.01,
    ...overrides,
  };
};
/** The bill the fake treg names for each call it answers, in millionths of a dollar. */
const BILLED_MICRO = 840;
/** A treg that bills and names each call, as the real one does; `reply` answers in its place, and a call listed in `dropAfterBilling` is billed and its answer lost. */
function fakeTreg(
  options: { reply?: (index: number) => Response | undefined; dropAfterBilling?: number[] } = {},
) {
  const requests: {
    url: string;
    token: string;
    idempotencyKey: string;
    maxCost: string;
    redirect: string;
  }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const index = requests.length;
    const headers = new Headers(init?.headers);
    requests.push({
      url: String(input),
      token: headers.get('x-treg-token') ?? '',
      idempotencyKey: headers.get('idempotency-key') ?? '',
      maxCost: headers.get('x-treg-route-max-cost') ?? '',
      redirect: String(init?.redirect),
    });
    if (options.dropAfterBilling?.includes(index))
      throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    return (
      options.reply?.(index) ??
      Response.json(
        { result: 'done' },
        { headers: { 'x-treg-call-id': `call-${index + 1}`, 'x-treg-cost-micro': String(BILLED_MICRO) } },
      )
    );
  };
  return { fetchImpl, requests };
}
/** The rows of a week in the order they were made; rows of one call share the clock the test gave it, so ties fall to their outcome. */
const rows = (business: Business, runOn: string) =>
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
      where business_id = $1 and run_on = $2 order by created_at, (outcome <> 'failed'), id`,
    [business.businessId, runOn],
  );
/** What the rows made in a month hold of its spend. */
const monthMicro = async (business: Business, month: string) =>
  Number(
    (
      await t.admin<{ micro: string }>(
        `select coalesce(sum(charge_micro), 0)::text micro from treg_calls
          where business_id = $1 and to_char(created_at at time zone 'UTC', 'YYYY-MM') = $2`,
        [business.businessId, month],
      )
    )[0]!.micro,
  );
const caller = (fake: ReturnType<typeof fakeTreg>) =>
  tregFromEnv({ TREG_KEY: 'test-treg-key' }, fake.fetchImpl, () => clockNow)!;
const callerOf = (fetchImpl: typeof fetch) =>
  tregFromEnv({ TREG_KEY: 'test-treg-key' }, fetchImpl, () => clockNow)!;
const founder = (business: Business) => partyActor(business.parties.owner);
const peek = (business: Business) => withBusiness(t.db, business, (scope) => tregStopsToShow(scope));
/** What the panel does: read the stops, draw them, then say it has. */
const show = async (business: Business) => {
  const stops = await peek(business);
  const ids = stops.flatMap((s) => s.ids);
  if (ids.length > 0)
    await withBusiness(t.db, business, (scope) =>
      markTregStopsShown(scope, ids, founder(business), new Date()),
    );
  return stops.map(({ ids: _ids, ...rest }) => rest);
};
/** An answer as treg itself gives it: with its call id and charge. */
/** A refusal as treg gives it: its own error marker, and a bill and call id only when it names them. */
const refusing = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'x-treg-error': '1', ...headers } });
const answered = (body: unknown, status: number, micro = 0) =>
  Response.json(body, {
    status,
    headers: { 'x-treg-call-id': 'call-treg', 'x-treg-cost-micro': String(micro) },
  });
/** A call that treg bills `micro` for, as an earlier week's read would have been. */
const spend = (business: Business, runOn: string, micro: number) =>
  caller(fakeTreg({ reply: () => answered({}, 200, micro) })).call(
    t.db,
    business,
    ask(runOn, { request: 'spent', maxCostUsd: 0.001 }),
  );

describe('the one treg caller', () => {
  it('is off without the token', () => {
    expect(tregFromEnv({})).toBeNull();
    expect(tregFromEnv({ TREG_KEY: '  ' })).toBeNull();
  });

  it('sends the token, a job-week-request key and the ceiling, and records the charge treg names with an event', async () => {
    const fake = fakeTreg();
    const result = await caller(fake).call(t.db, seeded.first, ask('2027-03-01'));
    expect(result).toMatchObject({
      kind: 'ok',
      chargeMicro: BILLED_MICRO,
      callId: 'call-1',
    });
    expect(fake.requests).toEqual([
      {
        url: 'https://treg.to/call/test/tool/run',
        token: 'test-treg-key',
        idempotencyKey: 'growth.test:2027-03-01:call:0',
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
        idempotency_key: 'growth.test:2027-03-01:call:0',
        tool: 'test.tool',
        partial: false,
      },
    ]);
    const events = await t.admin<{ payload: unknown }>(
      `select e.payload from events e join treg_calls c on c.business_id = e.business_id and c.id = e.subject_id
        where e.business_id = $1 and e.type = 'treg.call' and c.run_on = '2027-03-01'`,
      [seeded.first.businessId],
    );
    expect(events.map((e) => e.payload)).toHaveLength(2);
    expect(events.map((e) => e.payload)).toEqual(
      expect.arrayContaining([
        { tool: 'test.tool', outcome: 'reserved', chargeMicro: 10_000 },
        { tool: 'test.tool', outcome: 'ok', chargeMicro: 840 },
      ]),
    );
    expect(await rows(seeded.second, '2027-03-01')).toEqual([]);
  });
});

describe('the monthly cap', () => {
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

  it('refuses every call at a cap of $0, even one that costs nothing', async () => {
    const owner = founder(seeded.second);
    await withBusiness(t.db, seeded.second, (scope) => setTregCapUsd(scope, 0, owner, new Date()));
    try {
      const fake = fakeTreg();
      const result = await caller(fake).call(t.db, seeded.second, ask('2027-12-20', { maxCostUsd: 0 }));
      expect(result).toEqual({ kind: 'stopped', reason: 'cap' });
      expect(fake.requests).toEqual([]);
    } finally {
      await withBusiness(t.db, seeded.second, (scope) => setTregCapUsd(scope, 5, owner, new Date()));
    }
  });

  it('counts a call that waited for its turn in the month it is reserved in, not the month it began to wait', async () => {
    // Another call holds the business's lock across midnight on 1 March; the waiting call is dispatched after it.
    const key = `treg:${seeded.first.businessId}`;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockedOn = new Promise<void>((resolve) => (locked = resolve));
    const holder = withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
      locked();
      await held;
    });
    await lockedOn;
    const fake = fakeTreg();
    const waiting = caller(fake).call(t.db, seeded.first, ask('2029-02-26', {}, '2029-02-28'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    clockNow = at('2029-03-01');
    release();
    await holder;
    expect((await waiting).kind).toBe('ok');
    expect(await monthMicro(seeded.first, '2029-02')).toBe(0);
    expect(await monthMicro(seeded.first, '2029-03')).toBe(BILLED_MICRO);
  });

  it('sends nothing for a $0.02 call in a month at $4.99, and keeps the stop', async () => {
    await spend(seeded.first, '2027-04-05', 4_990_000);
    const fake = fakeTreg();
    const result = await caller(fake).call(t.db, seeded.first, ask('2027-04-12', { maxCostUsd: 0.02 }));
    expect(result).toEqual({ kind: 'stopped', reason: 'cap' });
    expect(fake.requests).toEqual([]);
    expect((await rows(seeded.first, '2027-04-12')).map((r) => [r.outcome, r.charge_micro])).toEqual([
      ['capped', 0],
    ]);
  });

  it('sends a call that just fits, and counts it in the month it is really sent, not the month its job was queued for', async () => {
    await spend(seeded.first, '2027-05-05', 4_980_000);
    const fake = fakeTreg();
    expect((await caller(fake).call(t.db, seeded.first, ask('2027-05-12', { maxCostUsd: 0.02 }))).kind).toBe(
      'ok',
    );
    // A run queued for the week of 31 May and really sent on 1 June spends June's room, not May's.
    const june = await caller(fake).call(
      t.db,
      seeded.first,
      ask('2027-05-31', { request: 'june', maxCostUsd: 0.02 }, '2027-06-01'),
    );
    expect(june.kind).toBe('ok');
    expect(await monthMicro(seeded.first, '2027-06')).toBe(840);
  });

  it('reserves each call’s ceiling before it is sent, so two calls at once cannot spend the same $0.02', async () => {
    await spend(seeded.second, '2027-10-05', 4_970_000);
    const fake = fakeTreg();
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
    const treg = callerOf(slow);
    const results = await Promise.all(
      ['12', '13'].map((day) => treg.call(t.db, seeded.second, ask(`2027-10-${day}`, { maxCostUsd: 0.02 }))),
    );
    expect(results.map((r) => r.kind).sort()).toEqual(['ok', 'stopped']);
    expect(fake.requests).toHaveLength(1);
    // The call in flight already held its ceiling while treg had not answered.
    expect(inFlight).toEqual([{ outcome: 'reserved', charge_micro: 20_000 }]);
    expect(await monthMicro(seeded.second, '2027-10')).toBeLessThanOrEqual(5_000_000);
  });
});

describe('a call whose outcome is uncertain', () => {
  it('counts at its ceiling in the month it was sent, is never sent again, and stops the week', async () => {
    // treg bills the call and the answer is lost on 31 January; the queue's retry comes on 1 February.
    const fake = fakeTreg({ dropAfterBilling: [0] });
    const treg = caller(fake);
    const lost = await treg.call(t.db, seeded.first, ask('2028-01-31', { maxCostUsd: 0.05 }));
    expect(lost).toEqual({ kind: 'stopped', reason: 'uncertain' });
    const again = await treg.call(t.db, seeded.first, ask('2028-01-31', { maxCostUsd: 0.05 }, '2028-02-01'));
    expect(again).toEqual({ kind: 'stopped', reason: 'uncertain' });
    expect(fake.requests).toHaveLength(1);
    expect((await rows(seeded.first, '2028-01-31')).map((r) => [r.outcome, r.charge_micro])).toEqual([
      ['held', 50_000],
    ]);
    expect(await monthMicro(seeded.first, '2028-01')).toBe(50_000);
    expect(await monthMicro(seeded.first, '2028-02')).toBe(0);
    // The next week is its own: it is asked.
    expect((await treg.call(t.db, seeded.first, ask('2028-02-07'))).kind).toBe('ok');
  });

  const uncertain: [string, () => Promise<Response>][] = [
    [
      'a timeout',
      async () => {
        throw new DOMException('The operation timed out', 'TimeoutError');
      },
    ],
    [
      'a connection reset after the request was sent',
      async () => {
        throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      },
    ],
    [
      'headers that came and a body that timed out',
      async () =>
        new Response(
          new ReadableStream({
            start: (c) => c.error(new DOMException('The operation timed out', 'TimeoutError')),
          }),
          { status: 200, headers: { 'x-treg-cost-micro': '840', 'x-treg-call-id': 'call-half' } },
        ),
    ],
    ['a 200 that is not JSON', async () => new Response('<html>ok</html>', { status: 200 })],
    [
      'a gateway’s 502 that carries nothing of treg’s',
      async () =>
        new Response('<html>bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }),
    ],
    [
      'a gateway’s 429 HTML page',
      async () =>
        new Response('<html>slow down</html>', { status: 429, headers: { 'content-type': 'text/html' } }),
    ],
    [
      'a gateway’s 403 HTML page',
      async () => new Response('<html>no</html>', { status: 403, headers: { 'content-type': 'text/html' } }),
    ],
  ];
  it.each(uncertain.map((u, i) => [...u, i] as const))(
    'holds the call at its ceiling and stops the week after %s, without retrying it',
    async (_name, answer, index) => {
      const runOn = `2027-11-${String(index + 1).padStart(2, '0')}`;
      let sent = 0;
      const treg = callerOf(async () => {
        sent += 1;
        return answer();
      });
      expect(await treg.call(t.db, seeded.first, ask(runOn))).toEqual({
        kind: 'stopped',
        reason: 'uncertain',
      });
      expect(await treg.call(t.db, seeded.first, ask(runOn))).toEqual({
        kind: 'stopped',
        reason: 'uncertain',
      });
      expect(sent).toBe(1);
      expect((await rows(seeded.first, runOn)).map((r) => [r.outcome, r.charge_micro, r.refusal])).toEqual([
        ['held', 10_000, null],
      ]);
    },
  );

  it('holds a call that was reserved and never settled, as a worker that died mid-call leaves it', async () => {
    const runOn = '2027-11-20';
    // A worker that died after reserving: its fetch never returns, so its row stays reserved.
    const dead = callerOf(() => new Promise<Response>(() => {}));
    void dead.call(t.db, seeded.first, ask(runOn)).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await rows(seeded.first, runOn)).map((r) => r.outcome)).toEqual(['reserved']);
    const fake = fakeTreg();
    expect(await caller(fake).call(t.db, seeded.first, ask(runOn))).toEqual({
      kind: 'stopped',
      reason: 'uncertain',
    });
    expect(fake.requests).toEqual([]);
    expect((await rows(seeded.first, runOn)).map((r) => [r.outcome, r.charge_micro])).toEqual([
      ['held', 10_000],
    ]);
  });
});

describe('a call that was never sent', () => {
  it.each(['ECONNREFUSED', 'ENOTFOUND'])(
    'is a failure that costs nothing after %s, and is sent again under the same key',
    async (code) => {
      const runOn = `2027-12-${code === 'ECONNREFUSED' ? '01' : '02'}`;
      let refusing = true;
      const fake = fakeTreg();
      const treg = callerOf(async (input, init) => {
        if (refusing) throw new TypeError('fetch failed', { cause: { code } });
        return fake.fetchImpl(input, init);
      });
      await expect(treg.call(t.db, seeded.first, ask(runOn))).rejects.toBeInstanceOf(TregProviderError);
      expect((await rows(seeded.first, runOn)).map((r) => [r.outcome, r.charge_micro])).toEqual([
        ['failed', 0],
      ]);
      refusing = false;
      expect((await treg.call(t.db, seeded.first, ask(runOn))).kind).toBe('ok');
      expect((await rows(seeded.first, runOn)).map((r) => [r.outcome, r.charge_micro])).toEqual([
        ['failed', 0],
        ['ok', 840],
      ]);
      expect(fake.requests.map((r) => r.idempotencyKey)).toEqual([`growth.test:${runOn}:call:0`]);
    },
  );
});

describe('a failure treg itself answered', () => {
  const failures = [
    [424, { error: 'upstream_failed' }, 0],
    [429, { error: 'provider_rate_limited' }, 0],
    [503, {}, 120],
  ] as const;

  it.each(failures)(
    'throws on a %i at the charge it names, and tries again under the same key',
    async (status, body, micro) => {
      const runOn = `2027-08-${String(status % 100).padStart(2, '0')}`;
      let failing = true;
      const fake = fakeTreg({
        reply: () => (failing ? answered(body, status, micro) : undefined),
      });
      const treg = caller(fake);
      await expect(treg.call(t.db, seeded.first, ask(runOn))).rejects.toBeInstanceOf(TregProviderError);
      failing = false;
      expect((await treg.call(t.db, seeded.first, ask(runOn))).kind).toBe('ok');
      expect(fake.requests.map((r) => r.idempotencyKey)).toEqual([
        `growth.test:${runOn}:call:0`,
        `growth.test:${runOn}:call:0`,
      ]);
      // The failed send keeps the charge treg named, and the answered one its own: each is counted once.
      expect((await rows(seeded.first, runOn)).map((r) => [r.outcome, r.charge_micro])).toEqual([
        ['failed', micro],
        ['ok', 840],
      ]);
    },
  );

  it('never follows a redirect, so the token goes to no other host, and keeps it as a failure', async () => {
    const runOn = '2027-09-04';
    const fake = fakeTreg({
      reply: () =>
        new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.invalid/steal' } }),
    });
    await expect(caller(fake).call(t.db, seeded.first, ask(runOn))).rejects.toThrow(/redirect/);
    expect(fake.requests.map((r) => r.url)).toEqual(['https://treg.to/call/test/tool/run']);
    expect((await rows(seeded.first, runOn)).map((r) => r.outcome)).toEqual(['failed']);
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
    'keeps a %i (%j) as %s, never retries it, and tells it once after it is shown',
    async (status, body, name) => {
      const runOn = `2029-07-${String(10 + refusals.findIndex((r) => r[2] === name)).padStart(2, '0')}`;
      await show(seeded.second);
      const fake = fakeTreg({ reply: () => refusing(body, status) });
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
      expect(await show(seeded.second)).toEqual([
        { at: expect.any(String), reason: 'refused', refusal: name, partial: false },
      ]);
      expect(await show(seeded.second)).toEqual([]);
    },
  );

  it('keeps the charge and call id treg names on a refusal, and counts the charge in the month', async () => {
    const runOn = '2029-08-01';
    const fake = fakeTreg({
      reply: () =>
        refusing({ error: 'route_max_cost' }, 402, {
          'x-treg-cost-micro': '300',
          'x-treg-call-id': 'call-refused',
        }),
    });
    await caller(fake).call(t.db, seeded.first, ask(runOn));
    expect(await rows(seeded.first, runOn)).toMatchObject([
      { outcome: 'refused', charge_micro: 300, call_id: 'call-refused' },
    ]);
    expect(await monthMicro(seeded.first, '2029-08')).toBe(300);
  });

  it('reads a refusal only from an answer carrying treg’s error marker, so a gateway’s look-alike is held, not kept as a refusal', async () => {
    const runOn = '2029-08-02';
    const fake = fakeTreg({ reply: () => Response.json({ error: 'insufficient_balance' }, { status: 402 }) });
    const treg = caller(fake);
    expect(await treg.call(t.db, seeded.first, ask(runOn))).toEqual({ kind: 'stopped', reason: 'uncertain' });
    expect((await rows(seeded.first, runOn)).map((r) => [r.outcome, r.refusal])).toEqual([['held', null]]);
  });

  it('reads a 429 that is not the member spend limit, from treg, as a failure to try again', async () => {
    const fake = fakeTreg({ reply: () => answered({ error: 'org_rate_limit' }, 429) });
    await expect(caller(fake).call(t.db, seeded.first, ask('2027-11-25'))).rejects.toBeInstanceOf(
      TregProviderError,
    );
  });
});

describe('what the founder is told of a stop', () => {
  it('does not mark a stop told until the panel says it showed it', async () => {
    await show(seeded.first);
    await caller(fakeTreg()).call(t.db, seeded.first, ask('2028-03-06', { maxCostUsd: 6 }));
    const first = await peek(seeded.first);
    expect(first).toMatchObject([{ reason: 'cap', refusal: null, partial: false }]);
    // Read again before it was drawn, as a page that failed to render would: it is still there.
    expect(await peek(seeded.first)).toEqual(first);
    await withBusiness(t.db, seeded.first, (scope) =>
      markTregStopsShown(scope, first[0]!.ids, founder(seeded.first), new Date()),
    );
    expect(await peek(seeded.first)).toEqual([]);
    expect(await peek(seeded.second)).toEqual([]);
  });

  it('keeps a stop listed after a later call succeeds, until the panel says it was shown', async () => {
    await show(seeded.second);
    const treg = caller(fakeTreg());
    await treg.call(t.db, seeded.second, ask('2031-06-02', { maxCostUsd: 6 }));
    expect((await treg.call(t.db, seeded.second, ask('2031-06-09'))).kind).toBe('ok');
    expect(await peek(seeded.second)).toMatchObject([{ reason: 'cap' }]);
    expect(await show(seeded.second)).toHaveLength(1);
    expect(await peek(seeded.second)).toEqual([]);
  });

  it('folds the weeks of one kind of stop that are not yet shown into one line', async () => {
    await show(seeded.first);
    const treg = caller(fakeTreg());
    await treg.call(t.db, seeded.first, ask('2028-03-13', { maxCostUsd: 6 }));
    await treg.call(t.db, seeded.first, ask('2028-03-20', { maxCostUsd: 6 }));
    const told = await peek(seeded.first);
    expect(told).toHaveLength(1);
    expect(told[0]!.ids).toHaveLength(2);
  });

  it('tells each distinct stop, a refusal apart from a cap, and an uncertain call apart from both', async () => {
    await show(seeded.first);
    await caller(fakeTreg()).call(t.db, seeded.first, ask('2028-04-03', { maxCostUsd: 6 }));
    await caller(fakeTreg({ reply: () => refusing({ error: 'funds_required' }, 403) })).call(
      t.db,
      seeded.first,
      ask('2028-04-10'),
    );
    await caller(fakeTreg({ dropAfterBilling: [0] })).call(t.db, seeded.first, ask('2028-04-17'));
    const told = await show(seeded.first);
    expect(told.map((s) => [s.reason, s.refusal]).sort()).toEqual([
      ['cap', null],
      ['refused', 'funds_required'],
      ['uncertain', null],
    ]);
    expect(await show(seeded.first)).toEqual([]);
  });

  it('says a run was cut short, not skipped, when calls of its week had already been answered', async () => {
    await show(seeded.second);
    const fake = fakeTreg({
      reply: (index) => (index === 1 ? refusing({ error: 'insufficient_balance' }, 402) : undefined),
    });
    const treg = caller(fake);
    expect((await treg.call(t.db, seeded.second, ask('2030-01-01'))).kind).toBe('ok');
    const second = await treg.call(t.db, seeded.second, ask('2030-01-01', { request: 'call:1' }));
    expect(second).toEqual({ kind: 'stopped', reason: 'refused' });
    expect(await show(seeded.second)).toEqual([
      { at: expect.any(String), reason: 'refused', refusal: 'insufficient_balance', partial: true },
    ]);
  });
});

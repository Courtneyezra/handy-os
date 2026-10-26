/**
 * The founder's scoreboard route (`GET /v1/founder/evals`): the evaluation harness's latest run per
 * tier, read only, to the founder and Ben and nobody else. The source is handed in; no network.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  systemActor,
  type EvalScoreboard,
  type EvalTier,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { NO_SCOREBOARD_SOURCE, type ScoreboardSource } from '@handy-os/evals';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { createApp, type AppOptions } from './app';
import type { Auth } from './auth';

const NOW = new Date('2026-10-26T12:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
let t: TestDatabase;
let seeded: SeededBusinesses;
let auth: Auth;

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(NOW.getTime() + 3_600_000),
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  const logins = {
    user_owner: seeded.first.parties.owner,
    user_ben: seeded.first.parties.operator,
    user_handy: seeded.first.parties.contractor,
  };
  await withBusiness(t.db, seeded.first, async (scope) => {
    for (const [subject, partyId] of Object.entries(logins))
      await linkLogin(scope, { partyId, provider: 'clerk', subject, by: systemActor('test') });
  });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      owner: identity('user_owner'),
      operator: identity('user_ben'),
      handyman: identity('user_handy'),
    }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
}, 180_000);
afterAll(() => t.close());

const ask = (as: string | null, options: Partial<AppOptions> = {}) =>
  createApp({ auth, evalRuns: null, evalScoreboards: null, ...options }).request(
    `${ORIGIN}${API_ROUTES.founderEvals.path}`,
    {
      headers: {
        ...(as ? { authorization: `Bearer ${as}` } : {}),
        [BUSINESS_HEADER]: seeded.first.businessId,
      },
    },
  );

/** An invented harness run. */
const run = (runId: string, tier: EvalTier, endedAt: string): EvalScoreboard => ({
  version: 1,
  runId,
  tier,
  startedAt: endedAt,
  endedAt,
  commit: null,
  pass: true,
  finishLine: { pass: true, rows: [] },
  sets: [],
  topFailures: [],
  failureCount: 0,
  spentPence: 0,
});

describe('the founder’s scoreboard route', () => {
  it('is the founder’s and Ben’s to read, and not a handyman’s', async () => {
    for (const as of ['owner', 'operator']) expect((await ask(as)).status, as).toBe(200);
    const refused = await ask('handyman');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'forbidden' });
    expect((await ask(null)).status).toBe(401);
  });

  it('says what to configure when no source is configured', async () => {
    const view = API_ROUTES.founderEvals.response.parse(await (await ask('owner')).json());
    expect(view).toEqual({
      source: 'none',
      tiers: [
        { tier: 'gate', latest: null },
        { tier: 'live', latest: null },
      ],
      unavailable: NO_SCOREBOARD_SOURCE,
    });
  });

  it('answers the latest run of each tier from the source it is handed', async () => {
    const asked: EvalTier[] = [];
    const source: ScoreboardSource = {
      kind: 'directory',
      latest: async (tier) => {
        asked.push(tier);
        return tier === 'gate' ? run('gate-run-2', 'gate', '2026-10-25T09:00:00.000Z') : null;
      },
    };
    const view = API_ROUTES.founderEvals.response.parse(
      await (await ask('operator', { evalScoreboards: source })).json(),
    );
    expect(asked.sort()).toEqual(['gate', 'live']);
    expect(view.source).toBe('directory');
    expect(view.unavailable).toBeNull();
    expect(view.tiers.map((tier) => [tier.tier, tier.latest?.runId ?? null])).toEqual([
      ['gate', 'gate-run-2'],
      ['live', null],
    ]);
  });

  it('says why when the source cannot be read', async () => {
    const broken: ScoreboardSource = {
      kind: 'langfuse',
      latest: () => Promise.reject(new Error('Langfuse traces answered 500; the body is not kept.')),
    };
    const view = API_ROUTES.founderEvals.response.parse(
      await (await ask('owner', { evalScoreboards: broken })).json(),
    );
    expect(view).toMatchObject({
      source: 'langfuse',
      tiers: [{ latest: null }, { latest: null }],
      unavailable: 'Langfuse traces answered 500; the body is not kept.',
    });
  });
});

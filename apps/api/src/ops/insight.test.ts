/**
 * The ops console's read-only routes (WP9): metrics, the eval view and the config viewers answer in
 * the contract's shape, to the desk and nobody else, and only ever about the asker's business.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  API_ROUTES,
  APPROVED_TEMPLATES,
  PROPOSED_TEMPLATES,
  BUSINESS_HEADER,
  GATE_TAXONOMY,
  systemActor,
  type ApiRouteKey,
} from '@handy-os/contracts';
import { DEFAULT_FLEX_CONFIG, setQuotingSetting } from '@handy-os/quoting';
import { loadStateConfig } from '@handy-os/desk';
import { opsConfig } from '../views/ops-config';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { langfuseEvalRuns, type EvalRunSource } from '@handy-os/evals';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { createApp, type AppOptions } from '../app';
import type { Auth } from '../auth';

const NOW = new Date('2026-10-14T12:00:00Z');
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
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: seeded.first.parties.operator,
      provider: 'clerk',
      subject: 'user_ben',
      by: systemActor('test'),
    });
    await linkLogin(scope, {
      partyId: seeded.first.parties.contractor,
      provider: 'clerk',
      subject: 'user_handy',
      by: systemActor('test'),
    });
  });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({ operator: identity('user_ben'), handyman: identity('user_handy') }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
}, 180_000);
afterAll(() => t.close());

const ask = (key: ApiRouteKey, as: string | null, options: Partial<AppOptions> = {}) =>
  createApp({ auth, evalRuns: null, ...options }).request(`${ORIGIN}${API_ROUTES[key].path}`, {
    headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), [BUSINESS_HEADER]: seeded.first.businessId },
  });

describe('the ops console’s read-only routes', () => {
  it('are the desk’s to read and nobody else’s', async () => {
    for (const key of ['opsMetrics', 'opsEvals', 'opsConfig'] as const) {
      expect((await ask(key, 'handyman')).status, key).toBe(403);
      expect((await ask(key, null)).status, key).toBe(401);
    }
  });

  it('answer the metrics for the last closed week, with no gate data when there are no passes', async () => {
    const response = await ask('opsMetrics', 'operator');
    expect(response.status).toBe(200);
    const view = API_ROUTES.opsMetrics.response.parse(await response.json());
    expect(view.week).toEqual({ from: '2026-10-05', to: '2026-10-11' });
    expect(view.metrics.map((m) => m.key)).toEqual([
      'time_to_quote_sent',
      'callback_time',
      'gate_precision',
      'unedited_send_rate',
      'offer_acceptance',
      'quote_to_booking',
      'messages_per_case',
      'exceptions_per_week',
    ]);
    expect(view.metrics.find((m) => m.key === 'gate_precision')).toMatchObject({
      available: true,
      value: null,
      denominator: 0,
      detail: 'No data yet',
    });
    expect(view.trend).toHaveLength(6);
  });

  it('says there is no eval source rather than inventing runs', async () => {
    const view = API_ROUTES.opsEvals.response.parse(await (await ask('opsEvals', 'operator')).json());
    expect(view).toEqual({
      source: 'none',
      reason: 'No eval source is configured for this host.',
      suites: [],
    });
  });

  it('reads the runs from the source it is handed, and says so when the source fails', async () => {
    const runs = API_ROUTES.opsEvals.response.parse(
      await (
        await ask('opsEvals', 'operator', {
          evalRuns: langfuseEvalRuns(
            { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://langfuse.example.invalid' },
            async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: [] }) }),
          ),
        })
      ).json(),
    );
    expect(runs.source).toBe('langfuse');
    expect(runs.suites.map((s) => s.suite)).toContain('router');
    expect(runs.suites.every((s) => s.lastRun === null)).toBe(true);

    const broken: EvalRunSource = {
      kind: 'langfuse',
      history: () => Promise.reject(new Error('Langfuse traces answered 500; the body is not kept')),
    };
    const failed = API_ROUTES.opsEvals.response.parse(
      await (await ask('opsEvals', 'operator', { evalRuns: broken })).json(),
    );
    expect(failed).toMatchObject({ source: 'langfuse', suites: [] });
    expect(failed.reason).toMatch(/could not be read/);
  });

  it('shows the approved templates, and names the package that owns each config not on main', async () => {
    const view = API_ROUTES.opsConfig.response.parse(await (await ask('opsConfig', 'operator')).json());
    const templates = view.sections.find((s) => s.key === 'templates')!;
    expect(templates.available).toBe(true);
    expect(templates.templates).toHaveLength(
      Object.keys(APPROVED_TEMPLATES).length + Object.keys(PROPOSED_TEMPLATES).length,
    );
    // Proposed copy waiting on Twilio shows with no ContentSid, so it is seen here and not on Ben's desk.
    expect(templates.templates!.find((x) => x.purpose === 'handyman_assigned_v1')).toMatchObject({
      body: "Good news, {{1}}'s taking your job and will be in touch shortly.",
      slots: ['handyman'],
      contentSid: null,
    });
    expect(templates.templates!.find((x) => x.purpose === 'quote_ready_link')).toMatchObject({
      category: 'utility',
      slots: ['name', 'link'],
      contentSid: APPROVED_TEMPLATES.quote_ready_link!.id,
    });
    expect(view.sections.find((s) => s.key === 'discount_tiers')).toMatchObject({
      available: true,
      discountTiers: DEFAULT_FLEX_CONFIG,
    });
    expect(view.sections.find((s) => s.key === 'taxonomy')).toMatchObject({
      available: true,
      taxonomy: JSON.parse(JSON.stringify(GATE_TAXONOMY)),
    });
    const stateConfig = await withBusiness(t.db, seeded.first, loadStateConfig);
    expect(stateConfig.size).toBeGreaterThan(0);
    expect(view.sections.find((s) => s.key === 'state_config')).toMatchObject({
      available: true,
      stateConfig: [...stateConfig.values()],
    });
    expect(view.sections.filter((s) => !s.available).map((s) => [s.key, s.owner])).toEqual([
      ['facts', 'WP3 (packages/agents)'],
    ]);
  });
});

it('shows effective business discount overrides without leaking another business’s settings', async () => {
  const own = {
    ...DEFAULT_FLEX_CONFIG,
    roundToWholePounds: false,
    tiers: DEFAULT_FLEX_CONFIG.tiers.map((t) => ({
      ...t,
      discountBps: t.tier === 'flex' ? 1250 : t.discountBps,
    })),
  };
  await withBusiness(t.db, seeded.first, (scope) =>
    setQuotingSetting(scope, 'quoting.flex_tiers', own, systemActor('test')),
  );
  const view = API_ROUTES.opsConfig.response.parse(await (await ask('opsConfig', 'operator')).json());
  expect(view.sections.find((s) => s.key === 'discount_tiers')?.discountTiers).toEqual(own);
  const other = await withBusiness(t.db, seeded.second, opsConfig);
  expect(other.sections.find((s) => s.key === 'discount_tiers')?.discountTiers).toEqual(DEFAULT_FLEX_CONFIG);
});

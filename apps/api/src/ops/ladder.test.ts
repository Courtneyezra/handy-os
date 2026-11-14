/**
 * The ladder and review routes (WP9; PRD.md requirement 27, confirmed tension 1): anyone at the desk
 * reads the ladder, only the founder moves it, a never-agentic action stays where it is, and Ben's
 * verdict on a decision reaches the decision log and demotes the action on a regression. A handyman
 * reads none of it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_ROUTES, BUSINESS_HEADER, systemActor, type ApiRouteKey } from '@handy-os/contracts';
import { readDecisionLog } from '@handy-os/desk';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { createApp } from '../app';
import type { Auth } from '../auth';

let NOW: Date;
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
let auth: Auth;
/** The seeded `agent.decided` on the first business's case: `send_message` at auto. */
let decisionEventId: string;

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(NOW.getTime() + 3_600_000),
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    for (const [partyId, subject] of [
      [seeded.first.parties.operator, 'user_ben'],
      [seeded.first.parties.owner, 'user_founder'],
      [seeded.first.parties.contractor, 'user_handy'],
    ] as const)
      await linkLogin(scope, { partyId, provider: 'clerk', subject, by });
  });
  const decision = (
    await withBusiness(t.db, seeded.first, (scope) => readDecisionLog(scope, seeded.first.caseFileId))
  )[0]!;
  decisionEventId = decision.eventId;
  NOW = new Date(new Date(decision.decidedAt).getTime() + 60_000);
  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      operator: identity('user_ben'),
      founder: identity('user_founder'),
      handyman: identity('user_handy'),
    }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
}, 180_000);
afterAll(() => t.close());

const ask = (key: ApiRouteKey, params: Record<string, string>, as: string, body?: unknown) => {
  const route = API_ROUTES[key];
  const path = route.path.replace(/:([a-zA-Z]+)/g, (_, name: string) => params[name]!);
  const post = 'method' in route && route.method === 'POST';
  return createApp({ auth }).request(`${ORIGIN}${path}`, {
    method: post ? 'POST' : 'GET',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      ...(post ? { 'content-type': 'application/json' } : {}),
    },
    ...(post
      ? {
          body: JSON.stringify(
            key === 'opsReviewDecision'
              ? { operationId: crypto.randomUUID(), ...((body ?? {}) as object) }
              : (body ?? {}),
          ),
        }
      : {}),
  });
};

describe('the autonomy ladder routes', () => {
  it('shows the desk every action at its level, and a handyman nothing', async () => {
    const res = await ask('opsLadder', {}, 'operator');
    expect(res.status).toBe(200);
    const { rungs } = API_ROUTES.opsLadder.response.parse(await res.json());
    expect(rungs.find((r) => r.action === 'price.set' && r.segment === null)).toMatchObject({
      level: 'never',
      canPromote: false,
    });
    expect(rungs.find((r) => r.action === 'send_message' && r.segment === 'plumbing_minor')).toMatchObject({
      level: 'auto',
      decisions: 1,
      reviewed: 0,
    });
    expect((await ask('opsLadder', {}, 'handyman')).status).toBe(403);
  });

  it('lets only the founder move a rung, and never a never-agentic one', async () => {
    const demote = { action: 'nudge', segment: null, direction: 'demote' };
    expect((await ask('opsLadderChange', {}, 'operator', demote)).status).toBe(403);
    const res = await ask('opsLadderChange', {}, 'founder', demote);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ action: 'nudge', segment: null, from: 'auto', to: 'approve' });
    const never = await ask('opsLadderChange', {}, 'founder', {
      action: 'price.set',
      segment: 'fencing',
      direction: 'promote',
    });
    expect(never.status).toBe(409);
    expect(await never.json()).toEqual({ error: 'never_agentic' });
    // The founder lifts the business-wide hold again; above the launch level there is nothing to lift.
    const lifted = await ask('opsLadderChange', {}, 'founder', { ...demote, direction: 'promote' });
    expect(lifted.status).toBe(200);
    expect(await lifted.json()).toEqual({ action: 'nudge', segment: null, from: 'approve', to: 'auto' });
    const unheld = await ask('opsLadderChange', {}, 'founder', { ...demote, direction: 'promote' });
    expect(unheld.status).toBe(409);
    expect(await unheld.json()).toEqual({ error: 'not_a_segment' });
    expect((await ask('opsLadderChange', {}, 'founder', { action: 'Nudge!', direction: 'up' })).status).toBe(
      400,
    );
  });
});

describe("Ben's review routes", () => {
  it('lists the sample and one thread, and writes a verdict that demotes on a regression', async () => {
    const sample = API_ROUTES.opsReview.response.parse(await (await ask('opsReview', {}, 'operator')).json());
    expect(sample.sample).toBe(50);
    expect(sample.threads).toEqual([
      expect.objectContaining({ caseFileId: seeded.first.caseFileId, decisions: 1, reviewed: 0 }),
    ]);
    const thread = API_ROUTES.opsReviewCase.response.parse(
      await (await ask('opsReviewCase', { caseFileId: seeded.first.caseFileId }, 'operator')).json(),
    );
    expect(thread.conversationId).toBe(seeded.first.conversationId);
    expect(thread.decisions).toEqual([
      expect.objectContaining({ eventId: decisionEventId, action: 'send_message', verdict: 'unreviewed' }),
    ]);

    expect(
      (await ask('opsReviewDecision', { eventId: decisionEventId }, 'handyman', { verdict: 'rejected' }))
        .status,
    ).toBe(403);
    expect(
      (await ask('opsReviewDecision', { eventId: decisionEventId }, 'operator', { verdict: 'unreviewed' }))
        .status,
    ).toBe(400);
    const res = await ask('opsReviewDecision', { eventId: decisionEventId }, 'operator', {
      verdict: 'rejected',
      tags: ['too_many_questions'],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ demoted: true });

    const after = API_ROUTES.opsLadder.response.parse(await (await ask('opsLadder', {}, 'operator')).json());
    expect(
      after.rungs.find((r) => r.action === 'send_message' && r.segment === 'plumbing_minor'),
    ).toMatchObject({ level: 'approve', reviewed: 1, rejectRate: 1, approvalMinutesMedian: 1 });
    const reviewed = API_ROUTES.opsReviewCase.response.parse(
      await (await ask('opsReviewCase', { caseFileId: seeded.first.caseFileId }, 'operator')).json(),
    );
    expect(reviewed.decisions[0]).toMatchObject({ verdict: 'rejected', tags: ['too_many_questions'] });
  });

  it("does not find another business's case or a decision that is not one", async () => {
    expect((await ask('opsReviewCase', { caseFileId: seeded.second.caseFileId }, 'operator')).status).toBe(
      404,
    );
    expect(
      (
        await ask('opsReviewDecision', { eventId: '00000000-0000-4000-8000-000000000000' }, 'operator', {
          verdict: 'approved',
        })
      ).status,
    ).toBe(404);
  });
});

it('reports the global cap over an existing segment setting', async () => {
  for (let i = 0; i < 2; i++) {
    expect(
      (
        await ask('opsLadderChange', {}, 'founder', {
          action: 'send_message',
          segment: null,
          direction: 'demote',
        })
      ).status,
    ).toBe(200);
  }
  const view = API_ROUTES.opsLadder.response.parse(await (await ask('opsLadder', {}, 'operator')).json());
  expect(view.rungs.find((r) => r.action === 'send_message' && r.segment === 'plumbing_minor')).toMatchObject(
    { level: 'never' },
  );
});

it('refuses a promotion blocked by the global cap and reports disabled eligibility', async () => {
  const response = await ask('opsLadderChange', {}, 'founder', {
    action: 'send_message',
    segment: 'plumbing_minor',
    direction: 'promote',
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'capped_by_global' });
  const view = API_ROUTES.opsLadder.response.parse(await (await ask('opsLadder', {}, 'operator')).json());
  expect(view.rungs.find((r) => r.action === 'send_message' && r.segment === 'plumbing_minor')).toMatchObject(
    { level: 'never', canPromote: false, promotion: { reason: 'Capped by the business-wide level' } },
  );
});

it('serves ordered job events to the desk without prose or cross-business access', async () => {
  const res = await ask('deskJobEvents', { jobId: seeded.first.jobId }, 'operator');
  expect(res.status).toBe(200);
  const view = API_ROUTES.deskJobEvents.response.parse(await res.json());
  expect(view.events.length).toBeGreaterThan(0);
  expect(view.events.some((e) => e.type === 'agent.decided')).toBe(true);
  expect(JSON.stringify(view.events.map((e) => e.payload))).not.toContain('Test Customer');
  expect((await ask('deskJobEvents', { jobId: seeded.second.jobId }, 'operator')).status).toBe(404);
  expect((await ask('deskJobEvents', { jobId: seeded.first.jobId }, 'handyman')).status).toBe(403);
});

it('lets only the founder configure the default-off SKU policy within the launch limits', async () => {
  const res = await ask('opsLadder', {}, 'founder');
  expect(API_ROUTES.opsLadder.response.parse(await res.json()).skuAutoSend).toEqual({
    enabled: false,
    maxValuePence: 30_000,
    reviewEvery: 5,
  });
  const policy = { enabled: true, maxValuePence: 25_000, reviewEvery: 3 };
  expect((await ask('opsSkuAutoSendPolicyChange', {}, 'operator', policy)).status).toBe(403);
  expect(
    (await ask('opsSkuAutoSendPolicyChange', {}, 'founder', { ...policy, maxValuePence: 30_001 })).status,
  ).toBe(400);
  expect(
    (await ask('opsSkuAutoSendPolicyChange', {}, 'founder', { ...policy, reviewedCases: 60 })).status,
  ).toBe(400);
  expect((await ask('opsSkuAutoSendPolicyChange', {}, 'founder', policy)).status).toBe(200);
  const reread = await ask('opsLadder', {}, 'operator');
  expect(API_ROUTES.opsLadder.response.parse(await reread.json()).skuAutoSend).toEqual(policy);
});

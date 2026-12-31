/**
 * Intent: HAO-1774 part oversee-live. Oversee's live read (`GET /v1/desk/oversee`) is the commitment
 * record as the screen-view contract: every commitment of the desk's own business, open ones and the
 * latest closed, and a role that never sees a price is given a view with none.
 *
 * An embedded Postgres with two businesses, a stub login and the real app. Every person is invented.
 */
import {
  API_ROUTES,
  BUSINESS_HEADER,
  exceptionKey,
  isPriceFact,
  ScreenView,
  systemActor,
  checkScreenView,
  NO_PRICE_ROLES,
} from '@handy-os/contracts';
import { raiseException, resolveException } from '@handy-os/desk';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { holdCommitment, readCommitments, syncCommitments } from '@handy-os/orchestration';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { overseeView } from './views/oversee';

const NOW = new Date('2026-12-30T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('oversee-test');
const LOGINS = ['ben', 'handyman'] as const;

let t: TestDatabase;
let seeded: SeededBusinesses;
let jobCardId: string;

const request = (as: (typeof LOGINS)[number]) =>
  createApp({
    photos: memoryObjectStore(),
    auth: {
      db: t.db,
      now: () => NOW,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider(
        Object.fromEntries(
          LOGINS.map((login) => [
            login,
            { provider: 'clerk', subject: `user_${login}`, expiresAt: new Date('2027-01-31T00:00:00Z') },
          ]),
        ),
      ),
    },
  }).request(`${ORIGIN}${API_ROUTES.deskOversee.path}`, {
    headers: { authorization: `Bearer ${as}`, [BUSINESS_HEADER]: seeded.first.businessId },
  });

const read = async () => {
  const response = await request('ben');
  expect(response.status).toBe(200);
  return ScreenView.parse(await response.json());
};

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: seeded.first.parties.operator,
      provider: 'clerk',
      subject: 'user_ben',
      by,
    });
    await linkLogin(scope, {
      partyId: seeded.first.parties.contractor,
      provider: 'clerk',
      subject: 'user_handyman',
      by,
    });
    jobCardId = (
      await raiseException(scope, {
        jobId: seeded.first.jobId,
        kind: 'held',
        reason: 'lead_flag_x',
        context: {},
        key: `held:oversee:${seeded.first.jobId}`,
        by,
        at: NOW,
      })
    ).id;
    await raiseException(scope, {
      conversationId: seeded.first.conversationId,
      kind: 'held',
      reason: 'call_task',
      context: {
        callTask: { dueAt: '2026-12-30T12:00:00.000Z', outOfHours: false, mediaCount: 0, formFields: [] },
      },
      key: exceptionKey.callTask(seeded.first.conversationId),
      by,
      at: NOW,
    });
    await syncCommitments(scope, NOW);
  });
  // The other business has a card of its own, which the first business never sees.
  await withBusiness(t.db, seeded.second, async (scope) => {
    await raiseException(scope, {
      jobId: seeded.second.jobId,
      kind: 'held',
      reason: 'lead_flag_x',
      context: {},
      key: `held:oversee:${seeded.second.jobId}`,
      by,
      at: NOW,
    });
    await syncCommitments(scope, NOW);
  });
}, 120_000);
afterAll(() => t.close());

describe('Oversee, read through the API', () => {
  it('gives the desk every commitment of its business as the screen-view contract, and none of the other business', async () => {
    const view = await read();
    expect(view).toMatchObject({ surface: 'desk', role: 'operator', business: seeded.first.businessId });
    // The two cards raised here, and the seeded receipt Ben already checked, which is closed.
    expect(view.obligations.map((o) => o.state).sort()).toEqual(['closed', 'open', 'open']);
    expect(new Set(view.subjects.map((s) => s.id))).toEqual(
      new Set([seeded.first.jobId, seeded.first.conversationId]),
    );
    expect(view.subjects.every((s) => s.business === seeded.first.businessId)).toBe(true);
    const job = view.obligations.find((o) => o.state === 'open' && o.subjects[0]!.id === seeded.first.jobId)!;
    const call = view.obligations.find((o) => o.subjects[0]!.id === seeded.first.conversationId)!;
    expect(job).toMatchObject({
      accountableRole: 'operator',
      state: 'open',
      nextAction: { id: 'resolve_card', label: 'Resolve the card' },
    });
    // No promise was made to anyone, so each due time is the desk's own target and says so.
    expect(job.dueLabel).toBe('Review by Thu 31 Dec, 10:00');
    expect(call.dueLabel).toBe('Review by Wed 30 Dec, 12:00');
    expect(call.nextAction).toEqual({ id: 'call_back', label: 'Call the customer back' });
  });

  it('shows a closed commitment with the card it closed on, and its job by its title', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await resolveException(scope, {
        key: `held:oversee:${seeded.first.jobId}`,
        resolution: 'cleared',
        by,
        at: new Date(NOW.getTime() + 60_000),
      });
      await syncCommitments(scope, new Date(NOW.getTime() + 60_000));
    });
    const view = await read();
    expect(view.obligations.map((o) => o.closingEvidence)).toContain(`card:${jobCardId}:resolved:cleared`);
    const [row] = await t.admin<{ title: string }>(
      `select o.title from jobs j join objectives o on o.business_id = j.business_id and o.id = j.objective_id where j.id = $1`,
      [seeded.first.jobId],
    );
    expect(view.subjects.find((s) => s.id === seeded.first.jobId)!.label).toBe(row!.title);
  });

  it('refuses a handyman, who has no desk', async () => {
    expect((await request('handyman')).status).toBe(403);
  });

  it('gives a role that never sees a price only what it holds, with no price and no closing evidence', async () => {
    const handyman = seeded.first.parties.contractor;
    await withBusiness(t.db, seeded.first, async (scope) => {
      const [open] = (await readCommitments(scope)).filter((r) => r.state === 'open' && r.jobId === null);
      await holdCommitment(scope, {
        commitmentId: open!.id,
        holder: 'seat:calls',
        holderPartyId: handyman,
        at: new Date(NOW.getTime() + 120_000),
      });
      // The call is then made and its card resolved: the commitment closes with evidence, which this role is never shown.
      await resolveException(scope, {
        key: exceptionKey.callTask(seeded.first.conversationId),
        resolution: 'cleared',
        by,
        at: new Date(NOW.getTime() + 180_000),
      });
      await syncCommitments(scope, new Date(NOW.getTime() + 180_000));
    });
    for (const role of NO_PRICE_ROLES) {
      const view = await withBusiness(t.db, seeded.first, (scope) =>
        overseeView(scope, { partyId: handyman, roles: [role] }),
      );
      expect(view.role).toBe(role);
      expect(view.obligations).toHaveLength(1);
      expect(view.obligations[0]!.subjects[0]!.id).toBe(seeded.first.conversationId);
      expect(view.subjects.map((s) => s.label)).toEqual(['Conversation']);
      expect(view.obligations[0]).toMatchObject({ state: 'closed' });
      expect(view.obligations[0]!.closingEvidence).toBeUndefined();
      const facts = view.subjects.flatMap((s) =>
        Object.entries(s.facts).flatMap(([family, v]) => Object.keys(v ?? {}).map((k) => `${family}.${k}`)),
      );
      expect(facts.filter(isPriceFact)).toEqual([]);
    }
  });

  it('refuses a restricted view that has a price in it', () => {
    const projection = {
      business: seeded.first.businessId,
      role: 'contractor' as const,
      readable: [{ business: seeded.first.businessId, id: seeded.first.jobId }],
      approvedCopy: ['Job'],
    };
    const view = {
      surface: 'desk' as const,
      role: 'contractor' as const,
      business: seeded.first.businessId,
      subjects: [
        {
          business: seeded.first.businessId,
          id: seeded.first.jobId,
          kind: 'job' as const,
          label: 'Job',
          facts: { booking: { charge_pence: 9500 } },
        },
      ],
      obligations: [],
    };
    const checked = checkScreenView(view, projection);
    expect(checked.ok).toBe(false);
    expect(!checked.ok && checked.issues.map((i) => i.code)).toContain('price_in_role_view');
  });
});

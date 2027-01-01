/**
 * Intent: HAO-1815 part outreach-records, cut to the Oversee trace. Oversee's skill list shows the
 * outreach run and the call it handed over from the records outreach already keeps; a prospect's
 * details stay with authorised staff; handing a call over sends nothing and books nothing. Every person is invented; every address is under `.invalid`.
 *
 * Four prospects: Mara Elm (asks to be rung), Mill Yard (wants examples by email), Otto Stopp (opted out)
 * and Dee Merged (a party merged into another). The embedded Postgres holds two businesses.
 */
import { randomUUID } from 'node:crypto';
import { ensureConversation } from '@handy-os/comms';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  OverseeOutreach,
  OverseeWork,
  partyActor,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseException } from '@handy-os/desk';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import {
  addProspect,
  OUTREACH_ACTOR,
  setOutreachEnabled,
  syncCommitments,
  recordOutreachDecision,
} from '@handy-os/orchestration';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { overseeOutreach } from './views/oversee-outreach';
import { overseeWork } from './views/oversee-work';

const NOW = new Date('2026-12-30T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('outreach-test');
const LOGINS = ['ben', 'handyman'] as const;
const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);

let t: TestDatabase;
let replyMinutes = 0;
let seeded: SeededBusinesses;
const prospect: Record<'mara' | 'mill' | 'otto' | 'dee', string> = { mara: '', mill: '', otto: '', dee: '' };
const turnOf: Record<string, string> = {};

const app = () =>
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
  });
const call = (as: (typeof LOGINS)[number], path: string, body?: unknown) =>
  app().request(`${ORIGIN}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const outreach = async () => {
  const response = await call('ben', API_ROUTES.deskOverseeOutreach.path);
  expect(response.status).toBe(200);
  return OverseeOutreach.parse(await response.json());
};
const runItem = async () =>
  OverseeWork.parse(await (await call('ben', API_ROUTES.deskOverseeWork.path)).json()).items.find(
    (i) => i.kind === 'outreach',
  );
const funnel = (view: OverseeOutreach, id: string) => view.funnel.find((f) => f.id === id)!;
const check = (view: OverseeOutreach, id: string) => view.checks.find((c) => c.id === id)!;

/** One email from the skill, in the prospect's own conversation, with the receipts the provider sent. */
async function emailed(partyId: string, receipts: Array<'accepted' | 'delivered' | 'failed'>) {
  await withBusiness(t.db, seeded.first, async (scope) => {
    const conversation = await ensureConversation(scope, partyId, OUTREACH_ACTOR);
    const turnId = randomUUID();
    turnOf[partyId] = turnId;
    await scope.tx.insert(schema.turns).values({
      id: turnId,
      businessId: scope.businessId,
      conversationId: conversation.conversationId,
      direction: 'outbound',
      channel: 'email',
      status: receipts.includes('failed') ? 'failed' : receipts.includes('delivered') ? 'delivered' : 'sent',
      body: 'Hi, it is Handy Services.',
      approver: OUTREACH_ACTOR,
      retentionClass: 'conversation',
      occurredAt: at(0),
      deliveryReceipts: receipts.map((status, n) => ({
        channel: 'email' as const,
        deliveryId: `msg-${partyId.slice(0, 4)}-${n}`,
        status,
      })),
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      actor: OUTREACH_ACTOR,
      subjectId: turnId,
      payload: {
        conversationId: conversation.conversationId,
        direction: 'outbound',
        channel: 'email',
        candidateJobIds: [],
        scopeReadersRequired: false,
      },
      idempotencyKey: `test:outreach-view:sent:${turnId}`,
      occurredAt: at(0),
    });
    await appendEvent(scope, {
      type: 'turn.sent',
      actor: OUTREACH_ACTOR,
      subjectId: turnId,
      payload: { channel: 'email', providerCodes: [] },
      idempotencyKey: `turn.sent:${turnId}:test`,
      occurredAt: at(0),
    });
    await appendEvent(scope, {
      type: 'outreach.messaged',
      actor: OUTREACH_ACTOR,
      subjectId: partyId,
      partyId,
      payload: { step: 1 },
      idempotencyKey: `outreach.messaged:${partyId}:1`,
      occurredAt: at(0),
    });
  });
}

async function replied(partyId: string, body: string) {
  await withBusiness(t.db, seeded.first, async (scope) => {
    const conversation = await ensureConversation(scope, partyId, OUTREACH_ACTOR);
    const turnId = randomUUID();
    replyMinutes += 1;
    await scope.tx.insert(schema.turns).values({
      id: turnId,
      businessId: scope.businessId,
      conversationId: conversation.conversationId,
      direction: 'inbound',
      channel: 'email',
      status: 'received',
      body,
      retentionClass: 'conversation',
      occurredAt: new Date(at(2).getTime() + replyMinutes * 60_000),
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      actor: partyActor(partyId),
      subjectId: turnId,
      payload: {
        conversationId: conversation.conversationId,
        direction: 'inbound',
        channel: 'email',
        candidateJobIds: [],
        scopeReadersRequired: false,
      },
      idempotencyKey: `test:outreach-view:reply:${turnId}`,
      occurredAt: at(2),
    });
  });
}

/** The card and event main's worker writes when a prospect's reply makes the file ready for a call. */
async function handOver(partyId: string) {
  return withBusiness(t.db, seeded.first, async (scope) => {
    const conversation = await ensureConversation(scope, partyId, OUTREACH_ACTOR);
    const card = await raiseException(scope, {
      kind: 'held',
      reason: 'outreach_call_ready',
      key: `outreach_call:${partyId}`,
      context: { prospectPartyId: partyId },
      conversationId: conversation.conversationId,
      by: OUTREACH_ACTOR,
      at: at(3),
    });
    await appendEvent(scope, {
      type: 'outreach.call_handed',
      actor: OUTREACH_ACTOR,
      subjectId: partyId,
      partyId,
      payload: { exceptionId: card.id },
      idempotencyKey: `outreach.call_handed:${partyId}`,
      occurredAt: at(3),
    });
    await syncCommitments(scope, at(3));
    return card.id;
  });
}

const bookingsCount = async () =>
  (await t.admin<{ n: number }>(`select count(*)::int as n from bookings`))[0]!.n;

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
    await setOutreachEnabled(scope, true, by);
    const names = {
      mara: ['Mara Elm', 'mara@elm-row.example.invalid'],
      mill: ['Mill Yard', 'lettings@mill-yard.example.invalid'],
      otto: ['Otto Stopp', 'otto@stopp.example.invalid'],
      dee: ['Dee Merged', 'dee@merged.example.invalid'],
    } as const;
    for (const key of Object.keys(names) as (keyof typeof names)[]) {
      const [name, email] = names[key];
      const added = await addProspect(scope, { kind: 'partner', name, email }, by, at(-48));
      if (!added.ok) throw new Error(`could not add ${name}`);
      prospect[key] = added.partyId;
    }
    // A person names Mara's address again: the add is refused and the refusal is recorded.
    const again = await addProspect(
      scope,
      { kind: 'partner', name: 'Mara Again', email: names.mara[1] },
      by,
      at(-47),
    );
    expect(again).toEqual({ ok: false, refusal: 'already_known' });
    await scope.tx
      .update(schema.parties)
      .set({ mergedIntoPartyId: seeded.first.parties.customer })
      .where(eq(schema.parties.id, prospect.dee));
  });
  await withBusiness(t.db, seeded.first, async (scope) => {
    for (const key of ['mara', 'mill'] as const)
      await recordOutreachDecision(scope, {
        partyId: prospect[key],
        decision: 'message_approved',
        step: 1,
        by: OUTREACH_ACTOR,
        at: at(-24),
      });
    await recordOutreachDecision(scope, {
      partyId: prospect.otto,
      decision: 'message_withheld',
      step: 1,
      by: OUTREACH_ACTOR,
      at: at(-24),
    });
  });
  await emailed(prospect.mara, ['accepted', 'delivered', 'delivered']);
  await emailed(prospect.mill, ['accepted', 'failed']);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await appendEvent(scope, {
      type: 'send.refused',
      actor: OUTREACH_ACTOR,
      subjectId: prospect.otto,
      partyId: prospect.otto,
      payload: { sender: 'system.outreach', reason: 'opted_out', channel: 'email' },
      idempotencyKey: `test:outreach-view:refused:${prospect.otto}`,
      occurredAt: at(0),
    });
    await appendEvent(scope, {
      type: 'outreach.closed',
      actor: OUTREACH_ACTOR,
      subjectId: prospect.otto,
      partyId: prospect.otto,
      payload: { reason: 'stopped' },
      idempotencyKey: `outreach.closed:${prospect.otto}`,
      occurredAt: at(0),
    });
  });
}, 120_000);
afterAll(() => t.close());

describe('before anyone replies', () => {
  it('counts the checks and the funnel from records, and opens no call', async () => {
    const view = await outreach();
    expect(view.window).toEqual({ shown: 4, total: 4 });
    // Two prospects were sent a message and cleared every check; Otto was stopped; Dee was merged and was not sent to.
    expect(check(view, 'opt_out')).toMatchObject({ stopped: 1, cleared: 2, notChecked: 1 });
    expect(check(view, 'opt_out').records[0]).toMatchObject({ kind: 'event' });
    // Stopped here counts one merged prospect and one refused add of an address already held.
    expect(check(view, 'duplicate')).toMatchObject({ stopped: 2, cleared: 2, notChecked: 1 });
    expect(check(view, 'duplicate').records).toEqual([
      { kind: 'event', id: expect.any(String) },
      { kind: 'party', id: prospect.dee },
    ]);
    expect(check(view, 'consent')).toMatchObject({ stopped: 0, cleared: 2, notChecked: 2 });
    expect(funnel(view, 'sent').count).toBe(2);
    expect(funnel(view, 'approved').count).toBe(2);
    expect(funnel(view, 'withheld').count).toBe(1);
    // One turn with two repeated delivered receipts is one delivery; an accepted-only send is not one.
    expect(funnel(view, 'delivered').records).toEqual([{ kind: 'turn', id: turnOf[prospect.mara]! }]);
    expect(funnel(view, 'asked_for_call').count).toBe(0);
    expect(funnel(view, 'calls').count).toBe(0);
    expect(funnel(view, 'bookings').count).toBe(0);
    expect(await runItem()).toMatchObject({
      skill: 'outreach_prep',
      state: 'running',
      title: 'Outreach run',
    });
  });

  it('keeps a send counted after the provider reports a bounce, and shows the failure beside it', async () => {
    const view = await outreach();
    expect(funnel(view, 'sent').count).toBe(2);
    expect(funnel(view, 'failed_after_send').records).toEqual([{ kind: 'turn', id: turnOf[prospect.mill]! }]);
  });
});

describe('a prospect asks to be rung', () => {
  it('counts the prospect who replied as ready and the one call handed over, and changes no card, send or booking', async () => {
    const sendsBefore = (
      await t.admin<{ n: number }>(`select count(*)::int as n from turns where direction = 'outbound'`)
    )[0]!.n;
    const bookingsBefore = await bookingsCount();
    await replied(prospect.mara, 'Yes please, give me a call tomorrow morning.');
    const cardsBefore = (await t.admin<{ n: number }>(`select count(*)::int as n from exceptions`))[0]!.n;
    const view0 = await outreach();
    expect(funnel(view0, 'asked_for_call').records).toHaveLength(1);
    expect(funnel(view0, 'calls').count).toBe(0);
    // Reading the trace raises nothing.
    expect((await t.admin<{ n: number }>(`select count(*)::int as n from exceptions`))[0]!.n).toBe(
      cardsBefore,
    );
    await handOver(prospect.mara);
    const view = await outreach();
    expect(funnel(view, 'replied').count).toBe(1);
    expect(funnel(view, 'calls').count).toBe(1);
    expect(view).not.toHaveProperty('calls');
    expect(await runItem()).toMatchObject({ state: 'running', steps: [] });
    const work = OverseeWork.parse(await (await call('ben', API_ROUTES.deskOverseeWork.path)).json());
    expect(work.items.filter((i) => i.kind === 'outreach')).toHaveLength(1);
    expect(work.needsPerson).toBe(0);
    expect(
      (await t.admin<{ n: number }>(`select count(*)::int as n from turns where direction = 'outbound'`))[0]!
        .n,
    ).toBe(sendsBefore);
    expect(await bookingsCount()).toBe(bookingsBefore);
    expect(funnel(view, 'bookings').count).toBe(0);
  });

  it('keeps prospect names and their words from a role without contact access', async () => {
    const handyman = { partyId: seeded.first.parties.contractor, roles: ['contractor' as const] };
    const ben = { partyId: seeded.first.parties.operator, roles: ['operator' as const] };
    const own = await withBusiness(t.db, seeded.first, (scope) => overseeOutreach(scope, handyman));
    expect(own.prospects).toBeNull();
    expect(JSON.stringify(own)).not.toMatch(/Mara|Mill|give me a call/);
    const staff = await withBusiness(t.db, seeded.first, (scope) => overseeOutreach(scope, ben));
    expect(staff.prospects?.find((p) => p.partyId === prospect.mara)).toMatchObject({
      name: 'Mara Elm',
      stage: 'handed_over',
      reply: 'Yes please, give me a call tomorrow morning.',
    });
  });

  it('refuses a handyman the outreach read', async () => {
    expect((await call('handyman', API_ROUTES.deskOverseeOutreach.path)).status).toBe(403);
  });
});

describe('a business whose only outreach record is a refused add', () => {
  it('shows the refusal in the run and the totals, with no prospects and nothing open', async () => {
    const other = seeded.second;
    await withBusiness(t.db, other, (scope) =>
      recordOutreachDecision(scope, {
        partyId: other.parties.customer,
        decision: 'duplicate_refused',
        by: OUTREACH_ACTOR,
        at: at(1),
      }),
    );
    const ben = { partyId: other.parties.operator, roles: ['operator' as const] };
    const view = await withBusiness(t.db, other, (scope) => overseeOutreach(scope, ben));
    expect(view.window).toEqual({ shown: 0, total: 0 });
    expect(check(view, 'duplicate')).toMatchObject({ stopped: 1, cleared: 0, notChecked: 0 });
    expect(check(view, 'duplicate').records).toEqual([{ kind: 'event', id: expect.any(String) }]);
    expect(check(view, 'duplicate').label).toContain('business-wide');
    expect(check(view, 'opt_out').label).toContain('newest prospects');
    expect(funnel(view, 'approved').count).toBe(0);
    expect(funnel(view, 'withheld').count).toBe(0);
    const work = await withBusiness(t.db, other, (scope) => overseeWork(scope));
    expect(work.items.find((i) => i.kind === 'outreach')).toMatchObject({ state: 'done', steps: [] });
  });
});

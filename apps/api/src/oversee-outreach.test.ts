/**
 * Intent: HAO-1815 part outreach-records. Oversee's skill list shows the outreach run and its linked
 * call from the records outreach already keeps; only a prospect who asked to be rung opens one Operate
 * item; a prospect's details stay with authorised staff; taking the call does not dial and a logged
 * call is not a booking. Every person is invented; every address is under `.invalid`.
 *
 * Four prospects: Mara Elm (asks to be rung), Mill Yard (wants examples by email), Otto Stopp (opted out)
 * and Dee Merged (a party merged into another). The embedded Postgres holds two businesses.
 */
import { randomUUID } from 'node:crypto';
import { ensureConversation } from '@handy-os/comms';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  OperateView,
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
import { addProspect, OUTREACH_ACTOR, setOutreachEnabled, syncCommitments } from '@handy-os/orchestration';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { overseeOutreach } from './views/oversee-outreach';

const NOW = new Date('2026-12-30T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('outreach-test');
const LOGINS = ['ben', 'handyman'] as const;
const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);

let t: TestDatabase;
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
const operate = async () => OperateView.parse(await (await call('ben', API_ROUTES.deskOperate.path)).json());
const runItem = async () =>
  OverseeWork.parse(await (await call('ben', API_ROUTES.deskOverseeWork.path)).json()).items.find(
    (i) => i.kind === 'outreach',
  );
const funnel = (view: OverseeOutreach, id: string) => view.funnel.find((f) => f.id === id)!;
const check = (view: OverseeOutreach, id: string) => view.checks.find((c) => c.id === id)!;

/** One email from the skill, in the prospect's own conversation, with the receipts the provider sent. */
async function emailed(partyId: string, receipts: Array<'accepted' | 'delivered'>) {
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
      status: receipts.includes('delivered') ? 'delivered' : 'sent',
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
    await scope.tx.insert(schema.turns).values({
      id: turnId,
      businessId: scope.businessId,
      conversationId: conversation.conversationId,
      direction: 'inbound',
      channel: 'email',
      status: 'received',
      body,
      retentionClass: 'conversation',
      occurredAt: at(2),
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

/** What the worker's hand-over does, written from the same card and event so the view reads real records. */
async function handOver(partyId: string) {
  await withBusiness(t.db, seeded.first, async (scope) => {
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
  });
}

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
    await scope.tx
      .update(schema.parties)
      .set({ mergedIntoPartyId: seeded.first.parties.customer })
      .where(eq(schema.parties.id, prospect.dee));
  });
  await emailed(prospect.mara, ['accepted', 'delivered', 'delivered']);
  await emailed(prospect.mill, ['accepted']);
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
    expect(check(view, 'opt_out')).toMatchObject({ stopped: 1, passed: 3 });
    expect(check(view, 'opt_out').records[0]).toMatchObject({ kind: 'event' });
    expect(check(view, 'duplicate')).toMatchObject({ stopped: 1, passed: 3 });
    expect(check(view, 'duplicate').records).toEqual([{ kind: 'party', id: prospect.dee }]);
    expect(check(view, 'consent').stopped).toBe(0);
    expect(funnel(view, 'sent').count).toBe(2);
    // One turn with two repeated delivered receipts is one delivery; an accepted-only send is not one.
    expect(funnel(view, 'delivered').records).toEqual([{ kind: 'turn', id: turnOf[prospect.mara]! }]);
    expect(funnel(view, 'asked_for_call').count).toBe(0);
    expect(funnel(view, 'calls').count).toBe(0);
    expect(funnel(view, 'bookings').count).toBe(0);
    expect((await operate()).items).toEqual([]);
    expect(await runItem()).toMatchObject({
      skill: 'outreach_prep',
      state: 'running',
      title: 'Outreach run',
    });
  });
});

describe('a prospect asks to be rung', () => {
  it('opens exactly one Operate item for the one who asked, and none for a reply wanting email', async () => {
    await replied(prospect.mill, 'Interesting. Could you send some examples of your work by email?');
    await replied(prospect.mara, 'Yes please, give me a call tomorrow morning.');
    await handOver(prospect.mara);
    const view = await outreach();
    expect(funnel(view, 'replied').count).toBe(2);
    expect(funnel(view, 'asked_for_call').records).toEqual([{ kind: 'party', id: prospect.mara }]);
    expect(view.calls).toHaveLength(1);
    const items = (await operate()).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: 'held',
      reason: 'outreach_call_ready',
      rule: 'U3',
      assignee: 'Nobody has taken it yet',
    });
    expect(items[0]!.nextStep).toContain('does not dial');
    expect(items[0]!.obligation.dueLabel).toBeTruthy();
    const run = await runItem();
    expect(run).toMatchObject({ state: 'needs_person', callCommitmentId: items[0]!.commitmentId });
    expect(view.calls[0]).toMatchObject({ commitmentId: items[0]!.commitmentId, state: 'waiting' });
  });

  it('keeps prospect names and their words out of Operate and from a role without contact access', async () => {
    expect(JSON.stringify(await operate())).not.toMatch(/Mara|Mill Yard|give me a call/);
    const handyman = { partyId: seeded.first.parties.contractor, roles: ['contractor' as const] };
    const ben = { partyId: seeded.first.parties.operator, roles: ['operator' as const] };
    const own = await withBusiness(t.db, seeded.first, (scope) => overseeOutreach(scope, handyman, NOW));
    expect(own.prospects).toBeNull();
    expect(JSON.stringify(own)).not.toMatch(/Mara|Mill|give me a call/);
    const staff = await withBusiness(t.db, seeded.first, (scope) => overseeOutreach(scope, ben, NOW));
    expect(staff.prospects?.find((p) => p.partyId === prospect.mara)).toMatchObject({
      name: 'Mara Elm',
      stage: 'handed_over',
      reply: 'Yes please, give me a call tomorrow morning.',
    });
    expect(staff.prospects?.find((p) => p.partyId === prospect.mill)).toMatchObject({ stage: 'replied' });
  });

  it('refuses a handyman both the outreach read and the Operate commands', async () => {
    expect((await call('handyman', API_ROUTES.deskOverseeOutreach.path)).status).toBe(403);
    const [item] = (await operate()).items;
    const path = API_ROUTES.deskOperateAccept.path.replace(':commitmentId', item!.commitmentId);
    expect((await call('handyman', path, {})).status).toBe(403);
  });
});

describe('Ben takes the call and logs it', () => {
  it('taking it assigns a person and dials nothing; logging it closes the item and books nothing', async () => {
    const [item] = (await operate()).items;
    const before = await t.admin<{ n: number }>(
      `select (select count(*) from turns where direction = 'outbound')::int as n`,
    );
    const accepted = await call(
      'ben',
      API_ROUTES.deskOperateAccept.path.replace(':commitmentId', item!.commitmentId),
      {},
    );
    expect(accepted.status).toBe(200);
    expect((await operate()).items[0]).toMatchObject({ assignee: 'A person at the desk has taken it' });
    expect((await outreach()).calls[0]).toMatchObject({ state: 'taken' });

    const decided = await call(
      'ben',
      API_ROUTES.deskOperateDecide.path.replace(':commitmentId', item!.commitmentId),
      { note: 'Rang Mara Elm; she wants a site visit but nothing was agreed.' },
    );
    expect(decided.status).toBe(200);
    expect((await operate()).items).toEqual([]);
    const view = await outreach();
    expect(view.calls[0]).toMatchObject({ state: 'closed' });
    expect(funnel(view, 'bookings').count).toBe(0);
    expect(funnel(view, 'calls').count).toBe(1);
    const run = await runItem();
    expect(run?.callCommitmentId).toBeUndefined();
    expect(run?.state).toBe('running');
    const after = await t.admin<{ n: number }>(
      `select (select count(*) from turns where direction = 'outbound')::int as n`,
    );
    expect(after[0]!.n).toBe(before[0]!.n);
    expect(JSON.stringify(view.funnel)).not.toMatch(/site visit/);
  });
});

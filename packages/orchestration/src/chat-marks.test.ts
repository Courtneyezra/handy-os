/** Ben's monthly marks (HAO-952 part 2): thirty a month, drawn once, marked by Ben, read by the judge. */
import { randomUUID } from 'node:crypto';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ChatMarkRefused,
  chatMarksView,
  drawChatMarks,
  markChat,
  monthBefore,
  recordJudgeVerdict,
} from './chat-marks';

const NOW = new Date('2026-11-03T02:00:00Z');
let t: TestDatabase;
let first: Awaited<ReturnType<typeof seedTestBusinesses>>['first'];

beforeAll(async () => {
  t = await createTestDatabase();
  first = (await seedTestBusinesses(t.db)).first;
  // Thirty-two chats the desk wrote to in October 2026, and one only staff wrote to.
  await withBusiness(t.db, first, async (scope) => {
    for (let i = 0; i < 33; i++) {
      const conversationId = randomUUID();
      await scope.tx
        .insert(schema.conversations)
        .values({ id: conversationId, businessId: scope.businessId, partyId: first.parties.customer });
      await appendEvent(scope, {
        type: 'conversation.opened',
        actor: systemActor('marks_test'),
        subjectId: conversationId,
        payload: { partyId: first.parties.customer },
        partyId: first.parties.customer,
        idempotencyKey: `marks_test:open:${conversationId}`,
      });
      const [turn] = await scope.tx
        .insert(schema.turns)
        .values({
          businessId: scope.businessId,
          conversationId,
          direction: 'outbound',
          channel: 'whatsapp',
          partyIdentifierId: first.customerPhoneIdentifierId,
          status: 'sent',
          body: 'Invented reply',
          approver: i === 32 ? partyActor(first.parties.operator) : 'agent:lead',
          retentionClass: 'conversation',
          occurredAt: new Date(Date.UTC(2026, 9, 1 + (i % 28), 10)),
        })
        .returning({ id: schema.turns.id });
      await appendEvent(scope, {
        type: 'turn.recorded',
        actor: systemActor('marks_test'),
        subjectId: turn!.id,
        payload: { conversationId, direction: 'outbound', channel: 'whatsapp' },
        channel: 'whatsapp',
        idempotencyKey: `marks_test:turn:${turn!.id}`,
      });
    }
  });
});
afterAll(async () => {
  await t.close();
});

describe('the draw', () => {
  it('is the month before the run', () => {
    expect(monthBefore(NOW)).toBe('2026-10');
    expect(monthBefore(new Date('2027-01-02T02:00:00Z'))).toBe('2026-12');
  });

  it('takes thirty of the chats the desk wrote to, once, and not the one only staff wrote to', async () => {
    expect(await withBusiness(t.db, first, (scope) => drawChatMarks(scope, NOW))).toBe(30);
    expect(await withBusiness(t.db, first, (scope) => drawChatMarks(scope, NOW))).toBe(0);
    const [counted] = await t.admin<{ n: number }>(
      `select count(*)::int as n from desk_chat_marks where business_id=$1 and month='2026-10'`,
      [first.businessId],
    );
    expect(counted?.n).toBe(30);
  });
});

describe('the marks', () => {
  it('shows the drawn month, takes Ben’s verdicts and compares them with the judge’s', async () => {
    let view = await withBusiness(t.db, first, (scope) => chatMarksView(scope));
    expect(view.month).toBe('2026-10');
    expect(view.rows).toHaveLength(30);
    expect(view).toMatchObject({ marked: 0, compared: 0, agreed: 0 });
    const ids = view.rows.map((r) => r.id);
    const ben = partyActor(first.parties.operator);
    await withBusiness(t.db, first, async (scope) => {
      await markChat(scope, ids[0]!, 'good', ben, NOW);
      await markChat(scope, ids[1]!, 'not_good', ben, NOW);
      await markChat(scope, ids[2]!, 'good', ben, NOW);
      await recordJudgeVerdict(scope, ids[0]!, 'good', NOW);
      await recordJudgeVerdict(scope, ids[1]!, 'good', NOW);
      await recordJudgeVerdict(scope, ids[3]!, 'good', NOW);
    });
    view = await withBusiness(t.db, first, (scope) => chatMarksView(scope));
    // Ben marked three; two of them the judge also read, and they agree on one.
    expect(view).toMatchObject({ marked: 3, compared: 2, agreed: 1 });
    expect(view.rows.find((r) => r.id === ids[2])).toMatchObject({ mark: 'good', judge: null });
  });

  it('lets Ben change his mind and refuses a chat that was not drawn', async () => {
    const view = await withBusiness(t.db, first, (scope) => chatMarksView(scope));
    const id = view.rows[1]!.id;
    await withBusiness(t.db, first, (scope) =>
      markChat(scope, id, 'good', partyActor(first.parties.operator), new Date(NOW.getTime() + 1000)),
    );
    const after = await withBusiness(t.db, first, (scope) => chatMarksView(scope));
    expect(after.rows.find((r) => r.id === id)?.mark).toBe('good');
    expect(after.agreed).toBe(2);
    await expect(
      withBusiness(t.db, first, (scope) =>
        markChat(scope, randomUUID(), 'good', partyActor(first.parties.operator), NOW),
      ),
    ).rejects.toBeInstanceOf(ChatMarkRefused);
  });
});

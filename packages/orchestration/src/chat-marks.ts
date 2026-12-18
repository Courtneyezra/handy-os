/**
 * Ben's monthly marks (HAO-952 part 2): 30 real chats a month, drawn once the month is over, which Ben
 * marks good or not good by eye. They are the one reference for the model judge that no script can
 * give: where Ben and the judge differ, the judge or a scenario changes. A drawn chat is kept as its
 * id and two verdicts; the words stay where they were, under their own retention.
 */
import {
  CHAT_MARKS_PER_MONTH,
  systemActor,
  type Actor,
  type ChatMarksView,
  type ChatMarkVerdict,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, gte, lt, max, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';

const { conversations, deskChatMarks, jobs, objectives, turns } = schema;
const BY = systemActor('desk_score');

export class ChatMarkRefused extends Error {
  constructor(readonly code: 'not_found') {
    super(code);
    this.name = 'ChatMarkRefused';
  }
}

/** The month before `now`, `YYYY-MM`: the one whose chats are drawn. */
export const monthBefore = (now: Date): string => {
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return first.toISOString().slice(0, 7);
};

const monthSpan = (month: string): { from: Date; until: Date } => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return { from: new Date(Date.UTC(y, m - 1, 1)), until: new Date(Date.UTC(y, m, 1)) };
};

/** A chat's place in a month's draw: fixed by the month and its id, so a rerun picks the same ones. */
const drawOrder = (month: string, conversationId: string) =>
  createHash('sha256').update(`${month}:${conversationId}`).digest('hex');

/**
 * Draw the previous month's chats if the month has none yet: the first 30 by `drawOrder` among the chats
 * the desk wrote to in it. Returns how many were drawn; a month already drawn is left alone.
 */
export async function drawChatMarks(scope: BusinessScope, now: Date): Promise<number> {
  const month = monthBefore(now);
  const [have] = await scope.tx
    .select({ id: deskChatMarks.id })
    .from(deskChatMarks)
    .where(and(eq(deskChatMarks.businessId, scope.businessId), eq(deskChatMarks.month, month)))
    .limit(1);
  if (have) return 0;
  const { from, until } = monthSpan(month);
  const wrote = await scope.tx
    .selectDistinct({ id: turns.conversationId })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.direction, 'outbound'),
        sql`${turns.approver} like 'agent:%'`,
        gte(turns.occurredAt, from),
        lt(turns.occurredAt, until),
      ),
    );
  const picked = wrote
    .map((r) => r.id)
    .sort((a, b) => drawOrder(month, a).localeCompare(drawOrder(month, b)))
    .slice(0, CHAT_MARKS_PER_MONTH);
  for (const conversationId of picked) {
    const [row] = await scope.tx
      .insert(deskChatMarks)
      .values({ businessId: scope.businessId, month, conversationId })
      .returning({ id: deskChatMarks.id });
    await appendEvent(scope, {
      type: 'desk_marks.drawn',
      actor: BY,
      subjectId: row!.id,
      payload: { month },
      idempotencyKey: `desk_marks.drawn:${row!.id}`,
      occurredAt: now,
    });
  }
  return picked.length;
}

async function setVerdict(
  scope: BusinessScope,
  id: string,
  column: 'mark' | 'judge',
  verdict: ChatMarkVerdict,
  actor: Actor,
  now: Date,
): Promise<void> {
  const patch =
    column === 'mark' ? { mark: verdict, markedBy: actor, markedAt: now } : { judge: verdict, judgedAt: now };
  const updated = await scope.tx
    .update(deskChatMarks)
    .set(patch)
    .where(and(eq(deskChatMarks.businessId, scope.businessId), eq(deskChatMarks.id, id)))
    .returning({ id: deskChatMarks.id });
  if (!updated.length) throw new ChatMarkRefused('not_found');
  await appendEvent(scope, {
    type: column === 'mark' ? 'desk_marks.marked' : 'desk_marks.judged',
    actor,
    subjectId: id,
    payload: column === 'mark' ? { mark: verdict } : { verdict },
    idempotencyKey: `desk_marks.${column}:${id}:${verdict}:${now.getTime()}`,
    occurredAt: now,
  });
}

/** Ben's verdict on one drawn chat. He may change his mind: the last one stands. */
export const markChat = (scope: BusinessScope, id: string, mark: ChatMarkVerdict, by: Actor, now: Date) =>
  setVerdict(scope, id, 'mark', mark, by, now);

/** The judge's verdict on one drawn chat, stored beside Ben's. */
export const recordJudgeVerdict = (scope: BusinessScope, id: string, verdict: ChatMarkVerdict, now: Date) =>
  setVerdict(scope, id, 'judge', verdict, BY, now);

/** The newest drawn month with Ben's marks and the judge's, and how far they agree. */
export async function chatMarksView(scope: BusinessScope): Promise<ChatMarksView> {
  const [latest] = await scope.tx
    .select({ month: max(deskChatMarks.month) })
    .from(deskChatMarks)
    .where(eq(deskChatMarks.businessId, scope.businessId));
  const month = latest?.month ?? null;
  if (!month) return { month: null, rows: [], marked: 0, compared: 0, agreed: 0 };
  const found = await scope.tx
    .select({
      id: deskChatMarks.id,
      mark: deskChatMarks.mark,
      judge: deskChatMarks.judge,
      jobId: conversations.jobId,
      jobTitle: objectives.title,
      last: sql<Date>`(select max(t.occurred_at) from turns t where t.business_id = ${deskChatMarks.businessId} and t.conversation_id = ${deskChatMarks.conversationId})`,
    })
    .from(deskChatMarks)
    .innerJoin(
      conversations,
      and(
        eq(conversations.businessId, deskChatMarks.businessId),
        eq(conversations.id, deskChatMarks.conversationId),
      ),
    )
    .leftJoin(jobs, and(eq(jobs.businessId, conversations.businessId), eq(jobs.id, conversations.jobId)))
    .leftJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(and(eq(deskChatMarks.businessId, scope.businessId), eq(deskChatMarks.month, month)));
  const rows = found
    .map((r) => ({
      id: r.id,
      day: new Date(r.last).toISOString().slice(0, 10),
      jobId: r.jobId,
      jobTitle: r.jobTitle,
      mark: r.mark,
      judge: r.judge,
    }))
    .sort((a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id));
  const both = rows.filter((r) => r.mark && r.judge);
  return {
    month,
    rows,
    marked: rows.filter((r) => r.mark).length,
    compared: both.length,
    agreed: both.filter((r) => r.mark === r.judge).length,
  };
}

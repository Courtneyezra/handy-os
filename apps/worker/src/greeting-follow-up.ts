import { and, desc, eq } from 'drizzle-orm';
import {
  conversationOf,
  customerWhatsappWindowOpen,
  sendMessage,
  sendResultOf,
  type GateDeps,
} from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { enqueueJob, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { DEFAULT_FIXED_LINES, type FixedLine } from '@handy-os/desk';
import { LostQueueClaimError } from './claim';
import type { QueueWork } from './queue';

const { partyIdentifiers, turns } = schema;

/** How long a bare hello's greeting line waits for an answer before the one follow-up (ruling 281). */
export const GREETING_FOLLOW_UP_MS = 2 * 60 * 60_000;

const APPROVER = systemActor('greeting_followup');

/**
 * Put the follow-up on the clock, in the transaction that decided a bare hello gets the greeting
 * line. WhatsApp only: on SMS nothing follows the greeting (ruling 281). `hello` is the burst's
 * last turn, the one the greeting line answers.
 */
export async function queueGreetingFollowUp(
  scope: BusinessScope,
  hello: Pick<typeof turns.$inferSelect, 'id' | 'channel'>,
  now: Date,
): Promise<void> {
  if (hello.channel !== 'whatsapp') return;
  await enqueueJob(
    scope,
    {
      type: 'greeting.follow_up',
      payload: { turnId: hello.id },
      dedupeKey: `greeting_follow_up:${hello.id}`,
      runAt: new Date(now.getTime() + GREETING_FOLLOW_UP_MS),
    },
    now,
  );
}

/**
 * The one follow-up to a bare hello that went quiet (ruling 281): "Hi, just checking in. What can
 * we help you with?", as written, with no model asked. It goes only when the greeting line went on
 * WhatsApp and is still the last word in the conversation, nobody has taken the customer over, the
 * 24-hour window is open, and no follow-up has gone to them before. Anything else sends nothing,
 * and the gate checks the same again. Golden conversation 102's "goes quiet after hello" branch
 * plays it (tools/conversations), and ./greeting-follow-up.test.ts proves each case.
 */
export async function sendGreetingFollowUp(
  db: Database,
  work: QueueWork<'greeting.follow_up'>,
  now: Date,
  deps: { gate: GateDeps },
): Promise<void> {
  if (!work.claim) throw new LostQueueClaimError();
  const claim = work.claim;
  const context = { businessId: work.businessId };
  const { turnId } = work.payload;
  const key = `greeting_follow_up:${turnId}`;
  const input = await withBusiness(db, context, async (scope) => {
    await claim.assertCurrent(scope);
    const [hello] = await scope.tx
      .select({
        conversationId: turns.conversationId,
        channel: turns.channel,
        partyId: partyIdentifiers.partyId,
      })
      .from(turns)
      .innerJoin(
        partyIdentifiers,
        and(
          eq(partyIdentifiers.businessId, turns.businessId),
          eq(partyIdentifiers.id, turns.partyIdentifierId),
        ),
      )
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
    if (!hello || hello.channel !== 'whatsapp') return null;
    // A retry after the follow-up was put on the record sends it again under the same key, which
    // the gate answers from the record.
    if (await sendResultOf(scope, key)) return { partyId: hello.partyId };
    const greeting = await sendResultOf(scope, `case_greeting:${turnId}`);
    if (!greeting) throw new Error('Greeting has no send result yet');
    if (greeting.outcome !== 'sent' || greeting.channel !== 'whatsapp') return null;
    const [greetingTurn] = await scope.tx
      .select({ occurredAt: turns.occurredAt })
      .from(turns)
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, greeting.turnId)));
    if (!greetingTurn) throw new Error('Sent greeting has no recorded turn');
    const due = new Date(greetingTurn.occurredAt.getTime() + GREETING_FOLLOW_UP_MS);
    if (now.getTime() < due.getTime()) {
      await enqueueJob(
        scope,
        {
          type: 'greeting.follow_up',
          payload: { turnId },
          dedupeKey: `${key}:${due.toISOString()}`,
          runAt: due,
        },
        now,
      );
      return null;
    }
    const [last] = await scope.tx
      .select({ id: turns.id })
      .from(turns)
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.conversationId, hello.conversationId)))
      .orderBy(desc(turns.occurredAt), desc(turns.createdAt))
      .limit(1);
    if (last?.id !== greeting.turnId) return null;
    const [before] = await scope.tx
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          eq(turns.conversationId, hello.conversationId),
          eq(turns.direction, 'outbound'),
          eq(turns.approver, APPROVER),
        ),
      )
      .limit(1);
    if (before) return null;
    const conversation = await conversationOf(scope, hello.partyId);
    if (conversation?.control === 'human' || conversation?.humanHoldsThread) return null;
    if (!(await customerWhatsappWindowOpen(scope, hello.partyId, now))) return null;
    return { partyId: hello.partyId };
  });
  if (!input) return;
  const text = DEFAULT_FIXED_LINES.greeting_follow_up;
  const line: FixedLine = { kind: 'greeting_follow_up', text, kbId: null };
  await sendMessage(
    db,
    context,
    {
      sender: 'system.greeting_followup',
      preparedThrough: turnId,
      approver: APPROVER,
      toPartyId: input.partyId,
      channel: 'whatsapp',
      body: text,
      lines: [line],
      idempotencyKey: key,
    },
    { ...deps.gate, now: () => now, assertCurrent: (scope: BusinessScope) => claim.assertCurrent(scope) },
  );
}

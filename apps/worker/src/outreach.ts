/**
 * THE OUTREACH PREP SKILL: the one Handy agent doing outreach itself (the captain's direction). The
 * clock wakes it and it uses the four tools of its register entry (`SKILLS.outreach_prep`), each
 * starting at approve and acting at approve or auto alike, with Ben reviewing afterwards; at never a
 * tool stands down, which is how the founder stops it:
 *
 *   add_prospect      takes up past customers whose last job ended long ago (a partner or a friend a
 *                     customer named is added by a person, `addProspect` in @handy-os/orchestration),
 *                     at most `OUTREACH_TIMING.newPerDay` a day.
 *   message_prospect  one fixed email, and at most one follow-up after `followUpAfterDays` of quiet.
 *   hand_over_call    a prospect who answered, of a kind a call helps (never a past customer, whose
 *                     reply is an ordinary enquiry the desk answers), becomes a `held` card on the
 *                     outreach seat. This is the only point a person is asked.
 *   close_prospect    a prospect who opened a job, stayed silent, or cannot be contacted is closed.
 *
 * Code decides each step (`nextOutreachStep`) and the words are fixed lines, so it prices nothing and
 * promises nothing. Every message goes through the one gate as marketing, which refuses a person who
 * stopped us or never consented, and that refusal closes the file. Every action is an `outreach.*`
 * event under one actor, which the decision record reads as the skill's with its reason. The clock
 * does nothing until the business switches `outreach.enabled` on.
 */
import { conversationOf, customerInputSequence, sendMessage, type GateDeps } from '@handy-os/comms';
import {
  OUTREACH_TIMING,
  nextOutreachStep,
  outreachWords,
  OUTREACH_CALL_READY_REASON,
  type AutonomyLevel,
  type OutreachCloseReason,
  type OutreachFacts,
} from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { autonomyLevel, lockAutonomy, raiseException } from '@handy-os/desk';
import {
  findWinBacks,
  openProspects,
  OUTREACH_ACTOR,
  prospectEmail,
  readOutreachEnabled,
  readOutreachFacts,
  recordOutreachDecision,
  startProspect,
} from '@handy-os/orchestration';
import { and, eq, gte, sql } from 'drizzle-orm';

const { events, parties } = schema;

/** How often the worker runs the outreach skill. */
export const OUTREACH_INTERVAL_MS = 15 * 60_000;
const PAGE = 100;
const DAY_MS = 24 * 60 * 60_000;

type Tool = 'add_prospect' | 'message_prospect' | 'hand_over_call' | 'close_prospect';

/** The level a tool stands at, read under the ladder's own lock; null when it stands at never. */
async function standing(scope: BusinessScope, tool: Tool): Promise<AutonomyLevel | null> {
  await lockAutonomy(scope, tool, null);
  const level = await autonomyLevel(scope, tool, null);
  return level === 'never' ? null : level;
}

async function closeFile(scope: BusinessScope, partyId: string, reason: OutreachCloseReason, now: Date) {
  await appendEvent(scope, {
    type: 'outreach.closed',
    actor: OUTREACH_ACTOR,
    subjectId: partyId,
    partyId,
    payload: { reason },
    idempotencyKey: `outreach.closed:${partyId}`,
    occurredAt: now,
  });
}

/** A prospect's first name, or null when the file holds only a placeholder. */
async function firstNameOf(scope: BusinessScope, partyId: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  const first = row?.name.trim().split(/\s+/)[0] ?? '';
  return first && first.toLowerCase() !== 'unknown' ? first : null;
}

/** Take up the past customers the day still has room for. */
async function takeUpWinBacks(db: Database, context: BusinessContext, now: Date): Promise<number> {
  return withBusiness(db, context, async (scope) => {
    if (!(await standing(scope, 'add_prospect'))) return 0;
    const [counted] = await scope.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, 'outreach.prospect_added'),
          eq(events.actor, OUTREACH_ACTOR),
          gte(events.occurredAt, new Date(now.getTime() - DAY_MS)),
        ),
      );
    const room = OUTREACH_TIMING.newPerDay - (counted?.n ?? 0);
    if (room <= 0) return 0;
    const found = await findWinBacks(scope, now, room);
    for (const prospect of found)
      await startProspect(scope, {
        partyId: prospect.partyId,
        kind: 'win_back',
        by: OUTREACH_ACTOR,
        at: now,
      });
    return found.length;
  });
}

type Acted = 'messaged' | 'handed_over' | 'closed' | null;

async function message(
  db: Database,
  context: BusinessContext,
  deps: { gate: GateDeps },
  partyId: string,
  facts: OutreachFacts,
  number: 1 | 2,
  now: Date,
): Promise<Acted> {
  const ready = await withBusiness(db, context, async (scope) => {
    if (!(await standing(scope, 'message_prospect'))) {
      await recordOutreachDecision(scope, {
        partyId,
        decision: 'message_withheld',
        step: number,
        by: OUTREACH_ACTOR,
        at: now,
      });
      return null;
    }
    const email = await prospectEmail(scope, partyId);
    if (!email) {
      await closeFile(scope, partyId, 'not_contactable', now);
      return 'closed' as const;
    }
    await recordOutreachDecision(scope, {
      partyId,
      decision: 'message_approved',
      step: number,
      by: OUTREACH_ACTOR,
      at: now,
    });
    return {
      firstName: await firstNameOf(scope, partyId),
      preparedThrough: await customerInputSequence(scope, partyId),
    };
  });
  if (ready === null) return null;
  if (ready === 'closed') return 'closed';
  const words = outreachWords(facts.kind, number, ready.firstName);
  const sent = await sendMessage(
    db,
    context,
    {
      sender: 'system.outreach',
      preparedThrough: ready.preparedThrough,
      approver: OUTREACH_ACTOR,
      toPartyId: partyId,
      channel: 'email',
      subject: words.subject,
      body: words.body,
      idempotencyKey: `outreach:message:${partyId}:${number}`,
    },
    { ...deps.gate, now: () => now },
  );
  if (sent.outcome === 'refused') {
    // A person who stopped us, or never agreed to marketing, is never written to: the file closes.
    const stopped = sent.reason === 'opted_out';
    await withBusiness(db, context, (scope) =>
      closeFile(scope, partyId, stopped ? 'stopped' : 'not_contactable', now),
    );
    return 'closed';
  }
  if (sent.outcome !== 'sent') return null;
  await withBusiness(db, context, (scope) =>
    appendEvent(scope, {
      type: 'outreach.messaged',
      actor: OUTREACH_ACTOR,
      subjectId: partyId,
      partyId,
      payload: { step: number },
      idempotencyKey: `outreach.messaged:${partyId}:${number}`,
      occurredAt: now,
    }),
  );
  return 'messaged';
}

async function handOverCall(
  db: Database,
  context: BusinessContext,
  partyId: string,
  now: Date,
): Promise<Acted> {
  return withBusiness(db, context, async (scope) => {
    if (!(await standing(scope, 'hand_over_call'))) return null;
    const conversation = await conversationOf(scope, partyId);
    if (!conversation) return null;
    const card = await raiseException(scope, {
      kind: 'held',
      reason: OUTREACH_CALL_READY_REASON,
      key: `outreach_call:${partyId}`,
      context: { prospectPartyId: partyId },
      conversationId: conversation.conversationId,
      by: OUTREACH_ACTOR,
      at: now,
    });
    await appendEvent(scope, {
      type: 'outreach.call_handed',
      actor: OUTREACH_ACTOR,
      subjectId: partyId,
      partyId,
      payload: { exceptionId: card.id },
      idempotencyKey: `outreach.call_handed:${partyId}`,
      occurredAt: now,
    });
    return 'handed_over';
  });
}

async function work(
  db: Database,
  context: BusinessContext,
  deps: { gate: GateDeps },
  partyId: string,
  now: Date,
): Promise<Acted> {
  const facts = await withBusiness(db, context, (scope) => readOutreachFacts(scope, partyId));
  if (!facts) return null;
  const step = nextOutreachStep(facts, now);
  if (!step) return null;
  if (step.step === 'message') return message(db, context, deps, partyId, facts, step.number, now);
  if (step.step === 'hand_over_call') return handOverCall(db, context, partyId, now);
  return withBusiness(db, context, async (scope) => {
    if (!(await standing(scope, 'close_prospect'))) return null;
    await closeFile(scope, partyId, step.reason, now);
    return 'closed' as const;
  });
}

export interface OutreachPass {
  taken: number;
  messaged: number;
  handedOver: number;
  closed: number;
  failed: number;
}

export async function runOutreach(
  db: Database,
  context: BusinessContext,
  deps: { gate: GateDeps },
  {
    now = new Date(),
    onError,
    draining = () => false,
  }: { now?: Date; onError?: (error: unknown) => void; draining?: () => boolean } = {},
): Promise<OutreachPass> {
  const pass: OutreachPass = { taken: 0, messaged: 0, handedOver: 0, closed: 0, failed: 0 };
  if (!(await withBusiness(db, context, (scope) => readOutreachEnabled(scope)))) return pass;
  try {
    pass.taken = await takeUpWinBacks(db, context, now);
  } catch (error) {
    pass.failed += 1;
    onError?.(error);
  }
  const open = await withBusiness(db, context, (scope) => openProspects(scope, PAGE));
  for (const { partyId } of open) {
    if (draining()) break;
    try {
      const acted = await work(db, context, deps, partyId, now);
      if (acted === 'messaged') pass.messaged += 1;
      else if (acted === 'handed_over') pass.handedOver += 1;
      else if (acted === 'closed') pass.closed += 1;
    } catch (error) {
      pass.failed += 1;
      onError?.(error);
    }
  }
  return pass;
}

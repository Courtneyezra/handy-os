/**
 * THE AFTERCARE SKILL: what the one Handy agent does once a job is done. The clock wakes it and it
 * uses three tools of its register entry (`SKILLS.aftercare`), each recorded as a decision with its
 * reason for Ben to review, each starting at approve:
 *
 *   check_in_after_job   a day after a job is done, one friendly message asking whether the work went
 *                        well, inside the customer's open WhatsApp window.
 *   ask_for_review       once she has answered that check and the desk has replied, one ask for a
 *                        review, while her answer still holds the window open. Needs the business's
 *                        review link (`aftercare.review_url`); with none it stands down.
 *   chase_complaint      a complaint passed to the handyman who did the job: chased once when he has
 *                        said nothing for a day, and handed to the complaints seat as a `complaint`
 *                        card when he has still said nothing after two.
 *
 * It never sends outside the window, prices nothing, refunds nothing and books nothing: a return visit
 * is the handyman's and Ben's. A customer a person is on, with a card open, a complaint passed or a
 * stop given, is left alone. At never a tool stands down, which is how the founder stops it.
 */
import {
  conversationOf,
  customerContactHeld,
  customerInputSequence,
  customerWhatsappWindowOpen,
  sendMessage,
  type GateDeps,
} from '@handy-os/comms';
import {
  AFTERCARE_TIMING,
  COMPLAINT_HANDYMAN_SILENT_REASON,
  agentActor,
  exceptionKey,
  greetingFirstName,
  partyActor,
  systemActor,
  type AutonomyLevel,
} from '@handy-os/contracts';
import {
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  autonomyLevel,
  caseFileOfJob,
  caseSegment,
  lockAutonomy,
  raiseComplaint,
  recordAgentDecision,
} from '@handy-os/desk';
import { readReviewUrl } from '@handy-os/orchestration';
import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';

const { assignments, events, exceptions, jobs, landlords, parties, turns } = schema;

/** The one Handy agent, acting in its aftercare skill. */
export const AFTERCARE_AGENT_ACTOR = agentActor('lead');

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const PAGE = 200;

/** How often the worker runs the aftercare skill. */
export const AFTERCARE_INTERVAL_MS = 5 * 60_000;

type Tool = 'check_in_after_job' | 'ask_for_review' | 'chase_complaint';

/** The words of the check, in the business's voice and promising nothing the guarantee has not said. */
export const checkInWords = (firstName: string | null) =>
  `Hi ${firstName ?? 'there'}, it's Handy Services. We're checking that everything went well with your job. If anything isn't right, reply here and we'll look into it.`;

/** The words of the one ask for a review. */
export const reviewWords = (firstName: string | null, url: string) =>
  `Thanks ${firstName ?? 'there'}, we're glad it went well. If you have a minute, a short review helps other people find us: ${url}`;

/** The level a tool stands at for this case, read under the ladder's own lock; null when it stands at never. */
async function levelFor(
  scope: BusinessScope,
  tool: Tool,
  caseFileId: string,
): Promise<{ level: AutonomyLevel; category: string | null } | null> {
  const category = await caseSegment(scope, caseFileId);
  await lockAutonomy(scope, tool, category);
  const level = await autonomyLevel(scope, tool, category);
  return level === 'never' ? null : { level, category };
}

const decidedBefore = (jobId: typeof jobs.id | typeof events.jobId, tool: Tool) =>
  sql`exists (select 1 from events d where d.business_id = ${events.businessId} and d.job_id = ${jobId}
    and d.type = 'agent.decided' and d.payload->>'tool' = ${tool})`;

/** Whether this job has had a decision of this tool, whatever its outcome. */
async function hasDecision(scope: BusinessScope, jobId: string, tool: Tool): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.jobId, jobId),
        eq(events.type, 'agent.decided'),
        sql`${events.payload}->>'tool' = ${tool}`,
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * Whether a person is on this customer's job: a card still open on the job or its conversation, a
 * complaint passed to a handyman, or a thread a person holds. Aftercare asks nothing of such a customer.
 */
async function personIsOn(
  scope: BusinessScope,
  jobId: string,
  conversationId: string | null,
): Promise<boolean> {
  const [card] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        isNull(exceptions.resolvedAt),
        conversationId
          ? or(eq(exceptions.jobId, jobId), eq(exceptions.conversationId, conversationId))
          : eq(exceptions.jobId, jobId),
      ),
    )
    .limit(1);
  if (card) return true;
  const [complaint] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.jobId, jobId),
        eq(events.type, 'turn.complaint_passed'),
      ),
    )
    .limit(1);
  if (complaint) return true;
  return customerContactHeld(scope, jobId);
}

interface Due {
  jobId: string;
  caseFileId: string;
  partyId: string;
  firstName: string | null;
  preparedThrough: number;
  level: AutonomyLevel;
  category: string | null;
}

/** Who a finished job's aftercare is for, or null for a job it leaves alone (a tenant's repair, a landlord's job, or none to ask). */
async function customerOf(scope: BusinessScope, jobId: string) {
  const [job] = await scope.tx
    .select({
      stage: jobs.stage,
      partyId: jobs.customerPartyId,
      tenant: jobs.tenantPartyId,
      name: parties.displayName,
    })
    .from(jobs)
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || job.tenant || !['done', 'closed'].includes(job.stage)) return null;
  const [landlord] = await scope.tx
    .select({ id: landlords.id })
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, job.partyId)))
    .limit(1);
  if (landlord) return null;
  return { partyId: job.partyId, firstName: greetingFirstName(job.name) };
}

/** What both customer-facing tools need before a word goes: someone to ask, nobody on the job, an open window, a level. */
async function dueFor(scope: BusinessScope, jobId: string, tool: Tool, now: Date): Promise<Due | null> {
  const customer = await customerOf(scope, jobId);
  if (!customer) return null;
  const file = await caseFileOfJob(scope, jobId);
  if (!file) return null;
  const conversation = await conversationOf(scope, customer.partyId);
  if (await personIsOn(scope, jobId, conversation?.conversationId ?? null)) return null;
  if (!(await customerWhatsappWindowOpen(scope, customer.partyId, now))) return null;
  const standing = await levelFor(scope, tool, file.file.id);
  if (!standing) return null;
  return {
    jobId,
    caseFileId: file.file.id,
    partyId: customer.partyId,
    firstName: customer.firstName,
    preparedThrough: await customerInputSequence(scope, customer.partyId),
    level: standing.level,
    category: standing.category,
  };
}

async function sendAndRecord(
  db: Database,
  context: BusinessContext,
  deps: { gate: GateDeps },
  due: Due,
  tool: Extract<Tool, 'check_in_after_job' | 'ask_for_review'>,
  body: string,
  rationale: string,
  now: Date,
): Promise<boolean> {
  const sent = await sendMessage(
    db,
    context,
    {
      sender: tool === 'check_in_after_job' ? 'system.aftercare_check_in' : 'system.aftercare_review',
      preparedThrough: due.preparedThrough,
      approver: systemActor(tool === 'check_in_after_job' ? 'aftercare_check_in' : 'aftercare_review'),
      toPartyId: due.partyId,
      channel: 'whatsapp',
      body,
      jobId: due.jobId,
      idempotencyKey: `aftercare:${tool}:${due.jobId}`,
    },
    { ...deps.gate, now: () => now },
  );
  if (sent.outcome !== 'sent') return false;
  await withBusiness(db, context, (scope) =>
    recordAgentDecision(scope, {
      agent: 'lead',
      skill: 'aftercare',
      action: tool,
      tool,
      arguments: due.category ? { category: due.category } : {},
      rationale,
      autonomy: due.level,
      caseFileId: due.caseFileId,
      jobId: due.jobId,
      at: now,
      idempotencyKey: `aftercare:${tool}:${due.jobId}`,
    }),
  );
  return true;
}

async function checkIn(
  db: Database,
  context: BusinessContext,
  deps: { gate: GateDeps },
  jobId: string,
  now: Date,
): Promise<boolean> {
  const due = await withBusiness(db, context, async (scope) =>
    (await hasDecision(scope, jobId, 'check_in_after_job'))
      ? null
      : dueFor(scope, jobId, 'check_in_after_job', now),
  );
  if (!due) return false;
  return sendAndRecord(
    db,
    context,
    deps,
    due,
    'check_in_after_job',
    checkInWords(due.firstName),
    'the job was done a day ago, so the customer is asked once whether it went well',
    now,
  );
}

/** The customer's newest inbound turn, and whether any turn followed it. */
async function lastWord(scope: BusinessScope, conversationId: string) {
  const [last] = await scope.tx
    .select({ direction: turns.direction, at: turns.occurredAt })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.conversationId, conversationId)))
    .orderBy(desc(turns.occurredAt), desc(turns.createdAt))
    .limit(1);
  const [reply] = await scope.tx
    .select({ at: turns.occurredAt })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, conversationId),
        eq(turns.direction, 'inbound'),
      ),
    )
    .orderBy(desc(turns.occurredAt), desc(turns.createdAt))
    .limit(1);
  return { last, reply };
}

async function askForReview(
  db: Database,
  context: BusinessContext,
  deps: { gate: GateDeps },
  row: { jobId: string; checkedAt: Date },
  now: Date,
): Promise<boolean> {
  const prepared = await withBusiness(db, context, async (scope) => {
    if (await hasDecision(scope, row.jobId, 'ask_for_review')) return null;
    const url = await readReviewUrl(scope);
    if (!url) return null;
    const customer = await customerOf(scope, row.jobId);
    if (!customer) return null;
    const conversation = await conversationOf(scope, customer.partyId);
    if (!conversation) return null;
    // She answered the check, the desk has answered her, and her answer still holds the window open.
    const { last, reply } = await lastWord(scope, conversation.conversationId);
    if (!reply || reply.at <= row.checkedAt || last?.direction !== 'outbound') return null;
    const age = now.getTime() - reply.at.getTime();
    if (age < AFTERCARE_TIMING.reviewAfterReplyMinutes * 60_000) return null;
    if (age > AFTERCARE_TIMING.reviewWithinReplyHours * HOUR_MS) return null;
    const due = await dueFor(scope, row.jobId, 'ask_for_review', now);
    return due ? { due, url } : null;
  });
  if (!prepared) return false;
  return sendAndRecord(
    db,
    context,
    deps,
    prepared.due,
    'ask_for_review',
    reviewWords(prepared.due.firstName, prepared.url),
    'the customer answered the check after the job and nothing is open on it, so she is asked once for a review',
    now,
  );
}

/** Chase the handyman a complaint went to, or hand it to the complaints seat. Whether it did either. */
async function chaseComplaint(
  scope: BusinessScope,
  card: { key: string; jobId: string; conversationId: string | null; raisedAt: Date },
  now: Date,
): Promise<boolean> {
  const age = now.getTime() - card.raisedAt.getTime();
  const [lead] = await scope.tx
    .select({ party: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, card.jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    )
    .limit(1);
  if (!lead) return false;
  const passed = await scope.tx
    .select({ turnId: events.subjectId })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.jobId, card.jobId),
        eq(events.type, 'turn.complaint_passed'),
      ),
    );
  const turnId = passed.find((p) => exceptionKey.complaintWithHandyman(p.turnId) === card.key)?.turnId;
  if (!turnId) return false;
  // He has answered the customer since it was passed: it is with him, and nothing is chased.
  const [reply] = await scope.tx
    .select({ at: turns.occurredAt })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.jobId, card.jobId),
        eq(turns.direction, 'outbound'),
        eq(turns.approver, partyActor(lead.party)),
      ),
    )
    .orderBy(desc(turns.occurredAt))
    .limit(1);
  if (reply && reply.at >= card.raisedAt) return false;
  const file = await caseFileOfJob(scope, card.jobId);
  if (!file) return false;
  const standing = await levelFor(scope, 'chase_complaint', file.file.id);
  if (!standing) return false;
  const toSeat = age >= AFTERCARE_TIMING.complaintToSeatAfterHours * HOUR_MS;
  const nudge = age >= AFTERCARE_TIMING.complaintChaseAfterHours * HOUR_MS;
  if (!toSeat && !nudge) return false;
  const action = toSeat ? 'hand_complaint_to_seat' : 'chase_handyman';
  const key = `aftercare:chase_complaint:${action}:${turnId}`;
  const [done] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, `agent.decided:${key}`)));
  if (done) return false;
  if (toSeat) {
    await raiseComplaint(scope, {
      jobId: card.jobId,
      conversationId: card.conversationId,
      subjectId: turnId,
      reason: COMPLAINT_HANDYMAN_SILENT_REASON,
      by: AFTERCARE_AGENT_ACTOR,
      at: now,
    });
  } else {
    await enqueueJob(
      scope,
      {
        type: 'handyman.notify',
        payload: { jobId: card.jobId, contractorPartyId: lead.party, kind: 'complaint', subjectId: turnId },
        dedupeKey: `handyman.complaint_chase:${turnId}`,
      },
      now,
    );
  }
  await recordAgentDecision(scope, {
    agent: 'lead',
    skill: 'aftercare',
    action,
    tool: 'chase_complaint',
    arguments: {
      hours: Math.floor(age / HOUR_MS),
      ...(standing.category ? { category: standing.category } : {}),
    },
    rationale: toSeat
      ? 'the handyman has said nothing to the customer for two days, so the complaint goes to the complaints seat'
      : 'the handyman has said nothing to the customer for a day, so he is told again',
    autonomy: standing.level,
    caseFileId: file.file.id,
    jobId: card.jobId,
    at: now,
    idempotencyKey: key,
  });
  return true;
}

export interface AftercarePass {
  checkedIn: number;
  reviewsAsked: number;
  chased: number;
  /** Pieces of work that failed, each told to `onError`; the next pass meets them again. */
  failed: number;
  complete: boolean;
}

/**
 * One pass of the aftercare skill. Each piece of work runs in its own transaction, so one failure
 * strands no other; a stop (`draining`) ends the pass between pieces.
 */
export async function runAftercare(
  db: Database,
  context: BusinessContext,
  deps: { gate: GateDeps },
  {
    now = new Date(),
    onError,
    draining = () => false,
    pageSize = PAGE,
  }: { now?: Date; onError?: (error: unknown) => void; draining?: () => boolean; pageSize?: number } = {},
): Promise<AftercarePass> {
  let failed = 0;
  let stopped = false;
  const attempt = async (work: () => Promise<boolean>) => {
    try {
      return await work();
    } catch (error) {
      failed += 1;
      onError?.(error);
      return false;
    }
  };

  /** Walk one list a page at a time past the last row seen, so rows left alone never hold up later ones. */
  const walk = async <Row extends { at: Date; id: string }>(
    page: (scope: BusinessScope, after: { at: Date; id: string } | null) => Promise<Row[]>,
    each: (row: Row) => Promise<boolean>,
  ): Promise<number> => {
    let count = 0;
    let after: { at: Date; id: string } | null = null;
    while (!stopped) {
      const cursor: { at: Date; id: string } | null = after;
      const rows: Row[] = await withBusiness(db, context, (scope) => page(scope, cursor));
      for (const row of rows) {
        if (draining()) stopped = true;
        if (stopped) break;
        if (await attempt(() => each(row))) count += 1;
      }
      if (rows.length < pageSize) break;
      after = rows.at(-1)!;
    }
    return count;
  };
  const past = <T extends typeof events.occurredAt | typeof exceptions.raisedAt>(
    column: T,
    cursor: { at: Date; id: string } | null,
    id: typeof events.id | typeof exceptions.id,
  ) => (cursor ? or(gt(column, cursor.at), and(eq(column, cursor.at), gt(id, cursor.id)))! : undefined);

  const checkedIn = await walk(
    (scope, cursor) =>
      scope.tx
        .select({ id: events.id, at: events.occurredAt, jobId: jobs.id })
        .from(events)
        .innerJoin(jobs, and(eq(jobs.businessId, events.businessId), eq(jobs.id, events.jobId)))
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'job.stage_changed'),
            sql`${events.payload}->>'to' = 'done'`,
            inArray(jobs.stage, ['done', 'closed']),
            lte(events.occurredAt, new Date(now.getTime() - AFTERCARE_TIMING.checkInAfterHours * HOUR_MS)),
            gt(events.occurredAt, new Date(now.getTime() - AFTERCARE_TIMING.checkInLapsesAfterDays * DAY_MS)),
            sql`not ${decidedBefore(events.jobId, 'check_in_after_job')}`,
            past(events.occurredAt, cursor, events.id),
          ),
        )
        .orderBy(asc(events.occurredAt), asc(events.id))
        .limit(pageSize),
    (row) => checkIn(db, context, deps, row.jobId, now),
  );

  // A check is only worth an ask for a review while her answer can still hold the window open.
  const reviewsAsked = await walk(
    (scope, cursor) =>
      scope.tx
        .select({ id: events.id, at: events.occurredAt, jobId: events.jobId })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'agent.decided'),
            sql`${events.payload}->>'tool' = 'check_in_after_job'`,
            gt(events.occurredAt, new Date(now.getTime() - AFTERCARE_TIMING.checkInLapsesAfterDays * DAY_MS)),
            sql`not ${decidedBefore(events.jobId, 'ask_for_review')}`,
            past(events.occurredAt, cursor, events.id),
          ),
        )
        .orderBy(asc(events.occurredAt), asc(events.id))
        .limit(pageSize),
    (row) =>
      row.jobId
        ? askForReview(db, context, deps, { jobId: row.jobId, checkedAt: row.at }, now)
        : Promise.resolve(false),
  );

  const chased = await walk(
    (scope, cursor) =>
      scope.tx
        .select({
          id: exceptions.id,
          at: exceptions.raisedAt,
          key: exceptions.publicKey,
          jobId: exceptions.jobId,
          conversationId: exceptions.conversationId,
        })
        .from(exceptions)
        .where(
          and(
            eq(exceptions.businessId, scope.businessId),
            eq(exceptions.kind, 'held'),
            eq(exceptions.reason, 'complaint_with_handyman'),
            isNull(exceptions.resolvedAt),
            lte(
              exceptions.raisedAt,
              new Date(now.getTime() - AFTERCARE_TIMING.complaintChaseAfterHours * HOUR_MS),
            ),
            past(exceptions.raisedAt, cursor, exceptions.id),
          ),
        )
        .orderBy(asc(exceptions.raisedAt), asc(exceptions.id))
        .limit(pageSize),
    (card) =>
      card.jobId
        ? withBusiness(db, context, (scope) =>
            chaseComplaint(
              scope,
              { key: card.key, jobId: card.jobId!, conversationId: card.conversationId, raisedAt: card.at },
              now,
            ),
          )
        : Promise.resolve(false),
  );
  return { checkedIn, reviewsAsked, chased, failed, complete: !stopped && failed === 0 };
}

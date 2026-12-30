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
 *   chase_complaint      a complaint passed to the handyman who did the job: he is reminded once when
 *                        he has said nothing to the customer for an hour of working time, and it is
 *                        handed to the complaints seat as a `complaint` card at two working hours
 *                        (the founder's handyman-first rule, ruling 248), counted on contact hours.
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
  complaintAnswered,
} from '@handy-os/comms';
import {
  AFTERCARE_TIMING,
  COMPLAINT_HANDYMAN_SILENT_REASON,
  HANDYMAN_FIRST_MINUTES,
  agentActor,
  greetingFirstName,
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
import { addWorkingMinutes, CONTACT_HOURS } from '@handy-os/scheduling';
import { StaleDeskInputError } from './desk-currentness';
import { readReviewUrl } from '@handy-os/orchestration';
import { and, asc, desc, eq, gt, inArray, isNull, lt, lte, ne, notInArray, or, sql } from 'drizzle-orm';

const { caseFiles, events, exceptions, jobCompletions, jobs, landlords, parties, turns } = schema;

/** The one Handy agent, acting in its aftercare skill. */
export const AFTERCARE_AGENT_ACTOR = agentActor('lead');

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** Days a question about a possible fault waits for her answer before an unrelated message is not one. */
const CLAIM_QUESTION_LAPSES_AFTER_DAYS = 3;
const PAGE = 200;
/** A complaint no handyman has answered after this long is no longer the skill's to chase: Ben's own queue holds it, as a card raised at two working hours. */
const COMPLAINT_LAPSES_AFTER_DAYS = 14;

/** How often the worker runs the aftercare skill. */
export const AFTERCARE_INTERVAL_MS = 5 * 60_000;

type Tool = 'check_in_after_job' | 'ask_for_review' | 'chase_complaint';

/** The words of the check, in the business's voice and promising nothing the guarantee has not said. */
export const checkInWords = (firstName: string | null) =>
  `Hi ${firstName ?? 'there'}, it's Handy Services. We're checking that everything went well with your job. If anything isn't right, reply here and we'll look into it.`;

/** The words of the one ask for a review. They claim no outcome: nothing in her answer was read for one. */
export const reviewWords = (firstName: string | null, url: string) =>
  `Thanks for letting us know, ${firstName ?? 'there'}. If you have a minute, a short review helps other people find us: ${url}`;

/**
 * The level a tool stands at for this case, read under the ladder's own lock; null when it stands at
 * never. A handoff with no desk file has no segment, so the tool's default level for no segment holds.
 */
async function levelFor(
  scope: BusinessScope,
  tool: Tool,
  caseFileId: string | null,
): Promise<{ level: AutonomyLevel; category: string | null } | null> {
  const category = caseFileId ? await caseSegment(scope, caseFileId) : null;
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
 * complaint passed to a handyman, a completion sent back, or a thread a person holds. Aftercare asks nothing of such a customer.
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
  // A completion the check sent back is with its handyman, then Ben's card: the work is not yet right.
  const [returned] = await scope.tx
    .select({ id: jobCompletions.id })
    .from(jobCompletions)
    .where(
      and(
        eq(jobCompletions.businessId, scope.businessId),
        eq(jobCompletions.jobId, jobId),
        eq(jobCompletions.validationStatus, 'failed'),
      ),
    )
    .limit(1);
  if (returned) return true;
  return customerContactHeld(scope, jobId);
}

interface Due {
  jobId: string;
  conversationId: string | null;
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
    conversationId: conversation?.conversationId ?? null,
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
  // The tool's level and the person-on-the-job checks are read again inside the gate's own dispatch
  // transaction, so a stop or a card raised since this pass chose her still holds the message back.
  const assertCurrent = async (scope: BusinessScope) => {
    if (!(await levelFor(scope, tool, due.caseFileId))) throw new StaleDeskInputError();
    if (await personIsOn(scope, due.jobId, due.conversationId)) throw new StaleDeskInputError();
  };
  let sent;
  try {
    sent = await sendMessage(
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
      { ...deps.gate, now: () => now, assertCurrent },
    );
  } catch (error) {
    if (error instanceof StaleDeskInputError) return false;
    throw error;
  }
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

/**
 * When she answered this very check and the desk's delivered reply covered her answer, with nothing
 * said by her since; null otherwise. The check is the delivered turn the skill sent for the job; her
 * answer is her first message after it; the reply is the desk's own turn on the case file that
 * records answering that message (`Turn.answers`), which the gate has sent or delivered. A message
 * from a handyman or a notice, or a reply to something else, covers nothing.
 */
async function answeredTheCheck(
  scope: BusinessScope,
  jobId: string,
  conversationId: string,
  checkedAt: Date,
): Promise<Date | null> {
  const [check] = await scope.tx
    .select({ at: turns.occurredAt })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.jobId, jobId),
        eq(turns.direction, 'outbound'),
        eq(turns.approver, systemActor('aftercare_check_in')),
        inArray(turns.status, ['sent', 'delivered']),
        lte(turns.occurredAt, checkedAt),
      ),
    )
    .orderBy(desc(turns.occurredAt))
    .limit(1);
  if (!check) return null;
  const inbound = await scope.tx
    .select({ id: turns.id, at: turns.occurredAt })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, conversationId),
        eq(turns.direction, 'inbound'),
        gt(turns.occurredAt, check.at),
      ),
    )
    .orderBy(asc(turns.occurredAt), asc(turns.createdAt));
  // Her answer is her first message after the check. One delivered desk reply must cover it and every
  // message she sent since, so later unrelated traffic, even answered on its own, never counts.
  const answer = inbound[0];
  if (!answer) return null;
  const file = await caseFileOfJob(scope, jobId);
  const reply = file?.file.turns.find(
    (turn) => turn.direction === 'outbound' && inbound.every((message) => turn.answers?.includes(message.id)),
  );
  if (!reply) return null;
  const [delivered] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.id, reply.id),
        eq(turns.direction, 'outbound'),
        inArray(turns.status, ['sent', 'delivered']),
      ),
    );
  return delivered ? answer.at : null;
}

/**
 * Whether the skill's check on this finished job went out and she has written nothing since, so her
 * message arriving at `before` is the answer to it. The desk reads this before routing, so a short "Great, thanks"
 * reaches the finished job whatever the router's confidence.
 */
export async function awaitingCheckAnswer(
  scope: BusinessScope,
  jobId: string,
  conversationId: string,
  before: Date,
  /** Turns of the message being routed, which are not newer talk than the check. */
  except: string[] = [],
): Promise<boolean> {
  const [check] = await scope.tx
    .select({ at: turns.occurredAt })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.jobId, jobId),
        eq(turns.direction, 'outbound'),
        eq(turns.approver, systemActor('aftercare_check_in')),
        inArray(turns.status, ['sent', 'delivered']),
        lt(turns.occurredAt, before),
      ),
    )
    .orderBy(desc(turns.occurredAt))
    .limit(1);
  if (!check) return false;
  // The check must still be the last thing she saw or said: a message of hers or a sent reply after it
  // supersedes it, a failed outbound she never received does not.
  const [since] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, conversationId),
        gt(turns.occurredAt, check.at),
        lt(turns.occurredAt, before),
        ...(except.length ? [notInArray(turns.id, except)] : []),
        or(eq(turns.direction, 'inbound'), inArray(turns.status, ['sent', 'delivered'])),
      ),
    )
    .limit(1);
  return !since;
}

/**
 * Whether we asked her on this finished job whether the fault has happened: the question is on the record as a
 * sent turn whose gate record names the message it asks about (`claimQuestionFor`), no message of hers and no other sent reply of ours came after it, so her message
 * arriving at `before` is the answer. Asked once: an answer that does not confirm the fault closes the question.
 */
export async function awaitingClaimAnswer(
  scope: BusinessScope,
  jobId: string,
  conversationId: string,
  before: Date,
  /** Turns of the message being routed, which are not newer talk than the question. */
  except: string[] = [],
): Promise<boolean> {
  const [asked] = await scope.tx
    .select({
      turnId: events.subjectId,
      at: turns.occurredAt,
      seq: events.seq,
      source: sql<string>`${events.payload}->>'claimQuestionFor'`,
      prepared: sql<number | null>`(${events.payload}->>'inboundSequence')::bigint`,
    })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.recorded'),
        sql`${events.payload}->>'claimQuestionFor' is not null`,
        eq(turns.conversationId, conversationId),
        eq(turns.direction, 'outbound'),
        eq(turns.jobId, jobId),
        inArray(turns.status, ['sent', 'delivered']),
        lt(turns.occurredAt, before),
        gt(turns.occurredAt, new Date(before.getTime() - CLAIM_QUESTION_LAPSES_AFTER_DAYS * DAY_MS)),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  if (!asked) return false;
  // The marker only counts when it names the message the question answers. The gate recorded that message's place
  // on the event record (`inboundSequence`) when it let the question go, so the source is the inbound turn of this
  // conversation recorded at exactly that place, with no inbound of hers recorded between it and the question:
  // order is the record's own sequence, never timestamps, which two messages can share.
  const [source] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.recorded'),
        eq(events.subjectId, asked.source),
        eq(turns.conversationId, conversationId),
        eq(turns.direction, 'inbound'),
        lt(events.seq, asked.seq),
      ),
    );
  if (!source || asked.prepared === null || Number(asked.prepared) !== source.seq) return false;
  const [newerInbound] = await scope.tx
    .select({ id: turns.id })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.recorded'),
        eq(turns.conversationId, conversationId),
        eq(turns.direction, 'inbound'),
        gt(events.seq, source.seq),
        lt(events.seq, asked.seq),
      ),
    )
    .limit(1);
  if (newerInbound) return false;
  const [since] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, conversationId),
        gt(turns.occurredAt, asked.at),
        lt(turns.occurredAt, before),
        ne(turns.id, asked.turnId),
        ...(except.length ? [notInArray(turns.id, except)] : []),
        or(eq(turns.direction, 'inbound'), inArray(turns.status, ['sent', 'delivered'])),
      ),
    )
    .limit(1);
  return !since;
}

/** Whether a newer check of the skill's went to this customer for another job, or she has opened work since. */
async function otherWorkSince(scope: BusinessScope, partyId: string, checkedAt: Date): Promise<boolean> {
  const [newerCheck] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .innerJoin(jobs, and(eq(jobs.businessId, events.businessId), eq(jobs.id, events.jobId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'agent.decided'),
        sql`${events.payload}->>'tool' = 'check_in_after_job'`,
        eq(jobs.customerPartyId, partyId),
        gt(events.occurredAt, checkedAt),
      ),
    )
    .limit(1);
  if (newerCheck) return true;
  const [opened] = await scope.tx
    .select({ id: caseFiles.id })
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        eq(caseFiles.partyId, partyId),
        gt(caseFiles.openedAt, checkedAt),
      ),
    )
    .limit(1);
  return !!opened;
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
    if (await otherWorkSince(scope, customer.partyId, row.checkedAt)) return null;
    // She answered this check, the desk's reply reached her, and her answer still holds the window open.
    const answeredAt = await answeredTheCheck(scope, row.jobId, conversation.conversationId, row.checkedAt);
    if (!answeredAt) return null;
    const age = now.getTime() - answeredAt.getTime();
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
    'the customer answered the check after the job, the desk replied and nothing is open, so she is asked once for a review',
    now,
  );
}

/**
 * Chase the handyman a complaint was passed to, or hand it to the complaints seat. Whether it did
 * either. It works from the recorded handoff (`turn.complaint_passed`, naming the handyman it went to),
 * so Ben dismissing the informational note on the complaint changes nothing: only the handyman's own
 * delivered reply linked to that handoff answers it.
 */
async function chaseComplaint(
  scope: BusinessScope,
  passed: { turnId: string; jobId: string; contractorPartyId: string; at: Date },
  now: Date,
): Promise<boolean> {
  const age = now.getTime() - passed.at.getTime();
  const file = await caseFileOfJob(scope, passed.jobId);
  if (await complaintAnswered(scope, passed.turnId, passed.contractorPartyId)) return false;
  const standing = await levelFor(scope, 'chase_complaint', file?.file.id ?? null);
  if (!standing) return false;
  const toSeat = now >= addWorkingMinutes(passed.at, HANDYMAN_FIRST_MINUTES, CONTACT_HOURS);
  const nudge =
    now >= addWorkingMinutes(passed.at, AFTERCARE_TIMING.complaintReminderWorkingMinutes, CONTACT_HOURS);
  if (!toSeat && !nudge) return false;
  const action = toSeat ? 'hand_complaint_to_seat' : 'chase_handyman';
  const key = `aftercare:chase_complaint:${action}:${passed.turnId}`;
  const [done] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, `agent.decided:${key}`)));
  if (done) return false;
  if (toSeat) {
    const [turn] = await scope.tx
      .select({ conversationId: turns.conversationId })
      .from(turns)
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, passed.turnId)));
    await raiseComplaint(scope, {
      jobId: passed.jobId,
      conversationId: turn?.conversationId ?? null,
      subjectId: passed.turnId,
      reason: COMPLAINT_HANDYMAN_SILENT_REASON,
      by: AFTERCARE_AGENT_ACTOR,
      at: now,
    });
  } else {
    await enqueueJob(
      scope,
      {
        type: 'handyman.notify',
        // `round` gives the chase a delivery key of its own, so it is a second message and not the
        // first notice answered from the record.
        payload: {
          jobId: passed.jobId,
          contractorPartyId: passed.contractorPartyId,
          kind: 'complaint',
          subjectId: passed.turnId,
          round: 1,
        },
        dedupeKey: `handyman.complaint_chase:${passed.turnId}`,
      },
      now,
    );
  }
  const decision = {
    skill: 'aftercare' as const,
    action,
    tool: 'chase_complaint' as const,
    arguments: {
      hours: Math.floor(age / HOUR_MS),
      ...(standing.category ? { category: standing.category } : {}),
    },
    rationale: toSeat
      ? 'the handyman has said nothing to the customer for two working hours, so the complaint goes to the complaints seat'
      : 'the handyman has said nothing to the customer for an hour of working time, so he is reminded once',
    autonomy: standing.level,
    jobId: passed.jobId,
    at: now,
    idempotencyKey: key,
  };
  // A finished job with no desk file has no case to record on: the decision is kept on the complaint's turn.
  await recordAgentDecision(
    scope,
    file
      ? { agent: 'lead', ...decision, caseFileId: file.file.id }
      : { agent: 'router', ...decision, turnId: passed.turnId },
  );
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
  const past = <T extends typeof events.occurredAt>(
    column: T,
    cursor: { at: Date; id: string } | null,
    id: typeof events.id,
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
          id: events.id,
          at: events.occurredAt,
          turnId: events.subjectId,
          jobId: events.jobId,
          contractorPartyId: sql<string>`${events.payload}->>'contractorPartyId'`,
        })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'turn.complaint_passed'),
            // One burst is one complaint: it carries the handoff's own card, raised for its first turn.
            sql`exists (select 1 from exceptions x where x.business_id = ${events.businessId}
              and x.public_key = 'complaint_with_handyman:' || ${events.subjectId})`,
            lte(
              events.occurredAt,
              new Date(now.getTime() - AFTERCARE_TIMING.complaintReminderWorkingMinutes * 60_000),
            ),
            gt(events.occurredAt, new Date(now.getTime() - COMPLAINT_LAPSES_AFTER_DAYS * DAY_MS)),
            sql`not exists (select 1 from events d where d.business_id = ${events.businessId}
              and d.idempotency_key = 'agent.decided:aftercare:chase_complaint:hand_complaint_to_seat:' || ${events.subjectId})`,
            past(events.occurredAt, cursor, events.id),
          ),
        )
        .orderBy(asc(events.occurredAt), asc(events.id))
        .limit(pageSize),
    (passed) =>
      passed.jobId
        ? withBusiness(db, context, (scope) =>
            chaseComplaint(
              scope,
              {
                turnId: passed.turnId,
                jobId: passed.jobId!,
                contractorPartyId: passed.contractorPartyId,
                at: passed.at,
              },
              now,
            ),
          )
        : Promise.resolve(false),
  );
  return { checkedIn, reviewsAsked, chased, failed, complete: !stopped && failed === 0 };
}

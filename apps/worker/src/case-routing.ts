/**
 * The case router at the worker's intake (WORK-PACKAGES.md WP1; PRD.md section 6, requirements 1 to
 * 4). What happens to an inbound turn before the desk reads it:
 *
 *   pre-filter   a known supplier's number or a system SMS is skipped: it never reaches a model,
 *                the desk or a reply (a handyman's and staff's are the intake's `not_a_customer`)
 *   SMS, email   neither is a conversational channel: Ben's queue gets a card, and the person gets
 *                the one holding reply pointing to WhatsApp (`@handy-os/comms` `sendHoldingReply`)
 *   route        a WhatsApp message or a web form is read by the case router (`@handy-os/agents`
 *                `routeCase`) against the open cases the person had before it arrived; its decision
 *                is recorded with its confidence (`router.decided`), and an escalation goes to the desk
 *                as `TurnOptions.escalation`, so nothing beyond an acknowledgement goes before Ben
 *   greeting     a greeting and nothing else from someone with no open case gets the greeting line
 *                and opens no job and no case; their next message opens the one case
 *
 * Each step is the worker's to switch on (`IntakeDeps`), as the production worker does; with none
 * handed in the desk reads every turn as before.
 */
import {
  knownSupplierAddresses,
  KNOWN_SUPPLIERS_SETTING,
  systemSmsReason,
  type HoldingReply,
} from '@handy-os/comms';
import {
  DEFAULT_ROUTER_LOW_CONFIDENCE,
  ROUTER_LOW_CONFIDENCE_SETTING,
  systemActor,
  type Actor,
  type PrefilterReason,
  type RouterEscalation,
} from '@handy-os/contracts';
import {
  coveredByCall,
  DANGER_KINDS,
  emergencyIn,
  routeCase,
  type CaseRoute,
  type Emergency,
  type CaseRouterInput,
  type ModelClient,
  type OpenCase,
} from '@handy-os/agents';
import { schema, type BusinessScope } from '@handy-os/db';
import {
  NOT_A_CUSTOMER_ROLES,
  openCaseFileOf,
  raiseEscalation,
  joinEscalation,
  raiseException,
  recordAgentDecision,
  type CaseFile,
  type Role,
  type StoredCaseFile,
} from '@handy-os/desk';
import { and, eq, inArray } from 'drizzle-orm';
import { communicationOf } from './communication-intake';

const { partyIdentifiers, settings, turns } = schema;

/** The router, deciding where a message belongs. */
export const CASE_ROUTER: Actor = systemActor('case_router');

/** The case router's dependencies at the intake. */
export interface CaseRouterDeps {
  /** The model client the router reads with: the model layer in production. */
  client: ModelClient;
}

async function settingOf(scope: BusinessScope, key: string): Promise<unknown> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, key)));
  return row?.value;
}

/** The business's confidence floor (`ROUTER_LOW_CONFIDENCE_SETTING`), else the default. */
export async function lowConfidenceFloor(scope: BusinessScope): Promise<number> {
  const value = await settingOf(scope, ROUTER_LOW_CONFIDENCE_SETTING);
  return typeof value === 'number' && value >= 0 && value <= 1 ? value : DEFAULT_ROUTER_LOW_CONFIDENCE;
}

/**
 * Why the pre-filter stops this inbound turn before anything reads it, or null when it goes on: a
 * number or address on the known-suppliers list, or a system SMS (`@handy-os/comms` `prefilter`).
 */
export async function prefilterTurn(scope: BusinessScope, turnId: string): Promise<PrefilterReason | null> {
  const [row] = await scope.tx
    .select({
      direction: turns.direction,
      channel: turns.channel,
      body: turns.body,
      address: partyIdentifiers.value,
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
  if (!row || row.direction !== 'inbound' || row.channel === 'call') return null;
  if (knownSupplierAddresses(await settingOf(scope, KNOWN_SUPPLIERS_SETTING)).has(row.address))
    return 'known_supplier';
  if (row.channel === 'sms' && systemSmsReason(row.body)) return 'system_message';
  return null;
}

/**
 * An emergency written to us goes to the top of Ben's desk on a card that holds nothing (ruling 279):
 * the customer has had the safety line and the push to ring us, and the conversation carries on. A
 * safety emergency is his at the safety rank, any other at the urgent one. Once a message.
 */
export async function raiseEmergencyCard(
  scope: BusinessScope,
  input: {
    turnId: string;
    emergency: Pick<Emergency, 'safety'>;
    escalations?: readonly RouterEscalation[];
    by: Actor;
    at: Date;
  },
): Promise<void> {
  const [turn] = await scope.tx
    .select({ conversationId: turns.conversationId, jobId: turns.jobId })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, input.turnId)));
  if (!turn) throw new Error(`the emergency's turn ${input.turnId} is not on record`);
  const escalations: RouterEscalation[] = [
    ...(input.escalations ?? []),
    ...(input.emergency.safety ? ['safety' as const] : []),
    'urgent',
  ];
  const card = await raiseEscalation(scope, {
    subjectId: input.turnId,
    escalations,
    turnId: input.turnId,
    conversationId: turn.conversationId,
    jobId: turn.jobId,
    by: input.by,
    at: input.at,
  });
  await joinEscalation(scope, {
    key: card.key,
    escalations,
    turnId: input.turnId,
    by: input.by,
    at: input.at,
  });
}

/**
 * An SMS or an email from a customer the desk would read: the card goes on Ben's queue and the
 * holding reply is what to send. Null for any other turn, which the intake goes on with. An SMS that
 * names an emergency the call that began the conversation did not cover (ruling 279) also goes to
 * the top of his desk, and its holding reply carries the safety line and the push to ring us.
 */
export async function holdNotConversational(
  scope: BusinessScope,
  turnId: string,
  roleOf: (partyId: string) => Promise<Role>,
  now: Date,
): Promise<HoldingReply | null> {
  const [row] = await scope.tx
    .select({
      direction: turns.direction,
      channel: turns.channel,
      conversationId: turns.conversationId,
      jobId: turns.jobId,
      body: turns.body,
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
  if (!row || row.direction !== 'inbound' || (row.channel !== 'sms' && row.channel !== 'email')) return null;
  if (NOT_A_CUSTOMER_ROLES.has(await roleOf(row.partyId))) return null;
  // One open card per conversation: a second message while Ben has the first is the same card.
  await raiseException(scope, {
    kind: 'held',
    key: `held:inbound_sms_email:${row.conversationId}`,
    reason: 'inbound_sms_email',
    conversationId: row.conversationId,
    jobId: row.jobId,
    context: {},
    by: CASE_ROUTER,
    at: now,
  });
  // Prepared through every message already read for a withdrawal and found none: a second message
  // of the same burst does not supersede the one pointer, while one not yet read, or read as a
  // stop, still does (the sweep's s026 and s057 got no reply at all).
  const read: string[] = [];
  for (const other of await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, row.conversationId),
        eq(turns.direction, 'inbound'),
        eq(turns.channel, row.channel),
      ),
    ))
    if (other.id !== turnId && (await communicationOf(scope, other.id))?.blocked === false)
      read.push(other.id);
  const named = row.channel === 'sms' ? emergencyIn(row.body) : null;
  const open = named ? await openCaseFileOf(scope, row.partyId) : null;
  const emergency = named && !(open && coveredByCall(open.file, named, row.body)) ? named : null;
  if (emergency) await raiseEmergencyCard(scope, { turnId, emergency, by: CASE_ROUTER, at: now });
  return {
    partyId: row.partyId,
    conversationId: row.conversationId,
    channel: row.channel,
    jobId: row.jobId,
    preparedThrough: read.length ? [turnId, ...read] : turnId,
    ...(emergency
      ? {
          emergency: {
            sourceTurnId: turnId,
            advice: emergency.advice,
          },
        }
      : {}),
  };
}

/** How many messages on a case, up to our last, the router reads beside the new one. */
export const RECENT_TURNS_FOR_ROUTER = 3;
/** How much of each of those messages it reads, from the end, where a question is. */
const RECENT_WORDS_MAX = 400;

/**
 * The last few messages on a case up to and including our last, oldest first: what the person is
 * most likely answering. Empty when we have sent nothing on it.
 */
export function recentBeforeReply(turns: CaseFile['turns']): NonNullable<OpenCase['recent']> {
  const said = turns.filter((t) => t.kind !== 'system' && t.kind !== 'portal_action' && t.body.trim());
  let lastOut = said.length - 1;
  while (lastOut >= 0 && said[lastOut]!.direction !== 'outbound') lastOut--;
  if (lastOut < 0) return [];
  return said
    .slice(0, lastOut + 1)
    .slice(-RECENT_TURNS_FOR_ROUTER)
    .map((t) => ({
      from: t.direction === 'outbound' ? ('us' as const) : ('customer' as const),
      words: t.body.trim().slice(-RECENT_WORDS_MAX),
    }));
}

/** The cases a person had open before this message: the open conversation's job, and any other live job. */
export function openCasesBefore(standing: StoredCaseFile | null): OpenCase[] {
  const cases: OpenCase[] = [];
  if (standing) {
    const file = standing.file;
    const last = file.turns[file.turns.length - 1];
    const recent = recentBeforeReply(file.turns);
    cases.push({
      ref: `case:${standing.jobId ?? file.id}`,
      label: file.job.type ?? 'enquiry',
      stage: file.stage,
      lastActivityAt: last ? new Date(last.at) : null,
      ...(recent.length ? { recent } : {}),
    });
  }
  return cases;
}

/** The stages of a job whose work is finished, whatever stage its conversation's file was left at. */
const FINISHED_JOB_STAGES: ReadonlySet<string> = new Set([
  'verifying',
  'done',
  'closed',
  'cancelled',
  'not_serviceable',
]);

/**
 * Every case the person has open, for the router to attach against: each open conversation's case,
 * then each live job no conversation stands for. A conversation's case whose job is finished is shown
 * at the job's stage: a returning customer's tap job, quoted, booked and done outside the chat, left
 * its file at `ready`, so the router took it for a second case being scoped and opened a new case for
 * every answer about their new work (the sweep's s016 and s047, batch 5's live re-play, 30 Oct 2026).
 */
export async function openCasesOf(
  scope: BusinessScope,
  files: readonly StoredCaseFile[],
  live: ReadonlyArray<{ jobId: string }>,
): Promise<OpenCase[]> {
  const openCases: OpenCase[] = files.flatMap((file) => openCasesBefore(file));
  const linked = files.flatMap((file) => (file.jobId ? [file.jobId] : []));
  if (linked.length)
    for (const job of await scope.tx
      .select({ id: schema.jobs.id, stage: schema.jobs.stage })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), inArray(schema.jobs.id, linked)))) {
      const shown = openCases.find((c) => c.ref === `case:${job.id}`);
      if (shown && FINISHED_JOB_STAGES.has(job.stage)) shown.stage = job.stage;
    }
  for (const job of live) {
    if (openCases.some((c) => c.ref === `case:${job.jobId}`)) continue;
    const [record] = await scope.tx
      .select({ scope: schema.jobs.scope, stage: schema.jobs.stage, title: schema.objectives.title })
      .from(schema.jobs)
      .innerJoin(
        schema.objectives,
        and(
          eq(schema.objectives.businessId, schema.jobs.businessId),
          eq(schema.objectives.id, schema.jobs.objectiveId),
        ),
      )
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, job.jobId)));
    openCases.push({
      ref: `case:${job.jobId}`,
      // The job's title, as the which-job question names it, so "the tap one" finds it (ruling 277).
      label: record?.title?.trim() || JSON.stringify(record?.scope ?? {}),
      stage: record?.stage ?? 'booked',
      lastActivityAt: null,
    });
  }
  return openCases;
}

/** What the router reads from the burst the desk is about to take. */
export function caseRouterInput(
  turn: CaseFile['turns'][number],
  role: Role,
  openCases: readonly OpenCase[],
  at: Date,
): CaseRouterInput {
  return {
    channel:
      turn.channel === 'whatsapp' ||
      turn.channel === 'sms' ||
      turn.channel === 'email' ||
      turn.channel === 'form'
        ? turn.channel
        : 'whatsapp',
    text: turn.body,
    mediaCount: turn.media.length,
    contact: { known: role !== 'new_person', kind: 'customer' },
    openCases,
    at,
  };
}

/** The decision as the log keeps it: ids and short words, never what the person wrote. */
export function decisionArguments(route: CaseRoute): Record<string, string | number | boolean> {
  return {
    intent: route.intent,
    ...(route.caseId ? { caseId: route.caseId.slice(5) } : {}),
    ask: route.ask,
    prefiltered: !!route.prefiltered,
    urgency: route.urgency,
    confidence: Math.round(route.confidence * 100) / 100,
    attachment: route.attachment,
    toHuman: route.toHuman,
    escalated: route.escalations.length > 0,
    ...(route.escalations.length ? { escalations: route.escalations.join('.') } : {}),
    ...(route.greeting ? { greeting: true } : {}),
    ...(route.continuation ? { continuation: true } : {}),
    ...(route.unsure ? { unsure: true } : {}),
    ...(route.pressedForPrice ? { pressedForPrice: true } : {}),
    // The model's judgements, with the belts' beside them (batch 5): state only, never the words.
    ...(route.danger ? { danger: route.danger } : {}),
    ...(route.angerAtUs ? { angerAtUs: true } : {}),
    ...(route.questions.length ? { questions: route.questions.length } : {}),
  };
}

/** The `router.decided` row for one routed burst (EVALS.md section 8; PRD.md requirement 1). */
export async function recordRouting(
  scope: BusinessScope,
  input: { turnId: string; route: CaseRoute; at: Date },
): Promise<void> {
  const { route } = input;
  await recordAgentDecision(scope, {
    turnId: input.turnId,
    agent: 'router',
    action: `route.${route.intent}`,
    arguments: decisionArguments(route),
    rationale: route.error
      ? `the reading failed, so the message goes to Ben (${route.escalations.join(', ') || 'no escalation'})`
      : `read as ${route.intent} at confidence ${decisionArguments(route).confidence}, ${route.attachment} case${route.escalations.length ? `; to Ben first: ${route.escalations.join(', ')}` : ''}${route.unsure ? '; below the confidence floor, answered all the same (ruling 238): a note for Ben, holding nothing' : ''}`,
    autonomy: 'auto',
    at: input.at,
    idempotencyKey: `router:${input.turnId}`,
  });
}

export type RoutedBurst = Pick<CaseRoute, 'caseId' | 'attachment' | 'escalations' | 'ask' | 'greeting'> & {
  prefiltered: boolean;
  /** The danger now the router read, its words or its model (batch 5): the desk's safety step for it. */
  danger?: CaseRoute['danger'];
  /** Anger aimed at us, as the model or the words read it: Ben's complaint routing. */
  angerAtUs?: boolean;
  /** The questions the model read in the burst, in the customer's words; absent once read back from the record. */
  questions?: CaseRoute['questions'];
  /** How urgent the router read it, when it recorded one: an urgent job's marker (ruling 284). */
  urgency?: CaseRoute['urgency'];
  /** What the router read the burst as (`new_enquiry`, `booked_job`, ...), when it recorded one. */
  intent?: string;
};

export async function recordedRouting(scope: BusinessScope, turnId: string): Promise<RoutedBurst | null> {
  const [prior] = await scope.tx
    .select({
      payload: schema.events.payload,
      subjectId: schema.events.subjectId,
      subjectTable: schema.events.subjectTable,
    })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        inArray(schema.events.type, ['router.decided', 'agent.decided']),
        eq(schema.events.idempotencyKey, `agent.decided:router:${turnId}`),
      ),
    );
  if (prior) {
    const args = (prior.payload as { arguments: Record<string, string | number | boolean> }).arguments;
    let caseId = typeof args.caseId === 'string' ? `case:${args.caseId}` : null;
    if (
      !caseId &&
      prior.subjectTable === 'case_files' &&
      ['only_open', 'by_content', 'by_recency'].includes(String(args.attachment))
    ) {
      const [file] = await scope.tx
        .select({ jobId: schema.caseFiles.jobId })
        .from(schema.caseFiles)
        .where(
          and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, prior.subjectId)),
        );
      caseId = `case:${file?.jobId ?? prior.subjectId}`;
    }
    return {
      caseId,
      attachment: args.attachment as CaseRoute['attachment'],
      ...(typeof args.intent === 'string' ? { intent: args.intent } : {}),
      ask: args.ask === true,
      greeting: args.greeting === true,
      prefiltered: args.prefiltered === true,
      ...(args.urgency === 'urgent' || args.urgency === 'emergency' || args.urgency === 'none'
        ? { urgency: args.urgency }
        : {}),
      ...(typeof args.danger === 'string' && (DANGER_KINDS as readonly string[]).includes(args.danger)
        ? { danger: args.danger as NonNullable<CaseRoute['danger']> }
        : {}),
      ...(args.angerAtUs === true ? { angerAtUs: true } : {}),
      escalations:
        typeof args.escalations === 'string' ? (args.escalations.split('.') as CaseRoute['escalations']) : [],
    };
  }
  return null;
}

export async function classifyBurst(
  scope: BusinessScope,
  input: CaseRouterInput,
  turnId: string,
  router: CaseRouterDeps,
  at: Date,
): Promise<RoutedBurst> {
  const prior = await recordedRouting(scope, turnId);
  if (prior) return prior;
  const route = await routeCase(input, router.client, { lowConfidence: await lowConfidenceFloor(scope) });
  await recordRouting(scope, { turnId, route, at });
  // An urgent job that is no emergency is answered as any other, with the Priority marker on its job in
  // place of a card (ruling 284; the intake marks the job once it is known). An emergency in no words of
  // danger is answered too, and Ben gets the urgent card on top that holds nothing (ruling 283).
  if (route.urgency === 'emergency' && !route.escalations.includes('urgent') && !route.prefiltered) {
    const [turn] = await scope.tx
      .select({ conversationId: turns.conversationId, jobId: turns.jobId })
      .from(turns)
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
    if (turn)
      await raiseEscalation(scope, {
        subjectId: turnId,
        escalations: ['urgent'],
        modelUrgency: route.urgency,
        turnId,
        conversationId: turn.conversationId,
        jobId: turn.jobId,
        by: CASE_ROUTER,
        at,
      });
  }
  return { ...route, prefiltered: !!route.prefiltered };
}

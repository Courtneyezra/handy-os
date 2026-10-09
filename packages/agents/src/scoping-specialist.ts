/**
 * The Scoping specialist, on Sonnet 5 at medium effort. Subject: what the job is and where,
 * access, photos, whether a call would help. Opens every new thread and asks the first scoping
 * question. Returns facts with their source and a proposal; never a sentence for the customer.
 *
 * Two halves. The model reads the thread and the descriptions its tool server produced and
 * returns facts (job type, location, access, prefers text, a declined photo) with the turn they
 * came from, plus short labels of what is still unknown about the job. The tool server then
 * decides the proposal deterministically, every tool called through the Scoping lane's MCP
 * connection (the Scoping server and the shared read server only, mcp/connection.ts), which reads
 * and never writes: the specialist records what the tools return, and the run carries the record
 * of every call: the assessment, readiness, the highest-value next question,
 * whether to thank for media, a hold on regulated work. It never offers a call: calls are not
 * offered at intake, and the surviving callback offer rides with the quote (answer 143). The specialist
 * never sees the customer and holds no send tool.
 *
 * Scoping also reads the shared read server, which every lane reaches (`§who`, X15). Two rows of
 * it matter here. The Person context says what we already hold on the number, so a returning person
 * is never asked what the job is as if they were new (answer 148), and the one case still held is
 * nothing on the number at all (`§escalation` "Tools before holds"). The reviewed knowledge base
 * answers a question about the business asked inside a scoping turn, which is the other half of
 * that row: the build had moved the knowledge read to Service alone, and "three routing gaps were
 * questions a reviewed row answered while Service was not running, so the read is shared". Scoping
 * reads it only when Service is not answering this turn (`knowledgeBase`), so one question is never
 * answered twice.
 *
 * Its describe_media tool is called on the turn at any stage, including after the quote went out,
 * when this specialist does not run at all (`describeOnTurn`; the page's `§mcp` Scoping row and
 * `§who` Scoping "describe media (any stage, per turn)", X17). What arrived is described on the
 * turn it arrived on, so the reply can mention one light detail of it (answer 92).
 *
 * A message that names gas or asbestos work and also asks for work we do (a boiler removal and a
 * ceiling repair) is still scoped for the work we do: the hold names that work as `rest`, and the
 * next question stands for it (the ruling of 18 Sep 2026). The job type is only
 * ever the work we do, so the quote drafted from it never carries the regulated item.
 */
import { z } from 'zod';
import { CustomerTimeframe, ScopingAssessment } from '@handy-os/contracts';
import {
  recordedScope,
  scopeFactIds,
  SCOPING_ASSESSMENT_KEY,
  turnsAsRead,
  answered,
  askedUnanswered,
  everAsked,
  jobConfirmedOnConversation,
  pendingAsks,
  recordFact,
  setStage,
  type CaseFile,
  type ModelCallRecord,
  type Party,
  type Turn,
  isTurnOf,
  type LaneNote,
  type Proposal,
  type SpecialistReturn,
  AREA_QUERY,
  asksAboutOurArea,
  fullPostcodeIn,
  RE_AFFIRMS,
  RE_JOB_PART,
  SUBJECT_WORDS,
  regulatedMatch,
  turnCanAnswer,
  type LocationParse,
  regulatedWithoutLine,
} from '@handy-os/desk';
import { SPECIALIST_MODEL, type ModelClient } from './models/clients';
import {
  JOB_REJECTED_FACT,
  confirmSameAddress,
  jobConfirmationOpen,
  jobReplyKind,
  mediaDeclined,
  mediaReceived,
  namesJob,
  persistDescriptions,
  sameAddressLapsed,
  sameAddressLastTurn,
  sameAddressPending,
  workBesideRegulated,
  type DescribeDeps,
  type DescribeRead,
  type QuestionSubject,
} from './scoping-tools';
import { ToolConnection, isRefusal, type ToolCallRecord } from './tools/connection';
import { frozenCopy } from './tools/servers';
import { emptyKb, type KbReader, type KbRowVerbatim } from './tools/knowledge';
import { laneSharedContext } from './tools/shared-server';
import type { PersonContextItem } from './tools/shared-reads';
import { traceSpecialist } from './trace-views';

export const FACT_KEYS = [
  'job_type',
  'job_detail',
  'location',
  'service_address',
  'access',
  'someone_in',
  'prefers_text',
  'already_rung',
  'media_declined',
  'customer_name',
  'promise_of_more',
] as const;

export const specialistOutputSchema = z.object({
  customerTimeframe: CustomerTimeframe.nullable().optional(),
  assessment: ScopingAssessment,
  facts: z
    .array(
      z
        .object({
          key: z.enum(FACT_KEYS),
          /** Short, in the customer's words where possible. Never a figure. */
          value: z.string().min(1).max(1000),
        })
        .refine((fact) => fact.key === 'service_address' || fact.value.length <= 200, {
          message: 'a short fact has at most 200 characters',
        }),
    )
    .max(12),
  /**
   * Short labels of what is still unknown about the job (e.g. "which tap", "size", "material"). Empty when enough is known to price.
   * Unbounded here on purpose: a label one word too long once failed the whole pass live, facts and all. `clampJobUnknowns` shortens them after.
   */
  jobUnknowns: z.array(z.string()).optional(),
  /** Subjects the customer answered in this turn: postcode, access, media (a photo arrived or was declined), job. */
  answeredSubjects: z.array(z.enum(['job', 'postcode', 'access', 'someone_in', 'media'])).max(5),
  /**
   * A question in this turn about the business rather than this job (the areas we cover, whether
   * we visit first, payment, parts, insurance, the guarantee), in the customer's own words; null
   * when they asked nothing of the kind. Only a reviewed knowledge-base row may answer it, read
   * from the shared server (X15); nothing here is answered from the model's own knowledge.
   */
  knowledgeQuestion: z.string().max(200).nullable().optional(),
  /**
   * Where the desk asked whether this job is at the same address as their earlier one (answer 224):
   * yes, no, or null when the turn does not say. The model's only part in it: the address itself is
   * never shown to it, and a yes is written as the job's location by code (`confirmSameAddress`).
   */
  sameAddress: z.enum(['yes', 'no']).nullable().optional(),
});
export type SpecialistOutput = z.infer<typeof specialistOutputSchema>;

/** The longest a job unknown may be once read, and how many the proposal carries. */
export const JOB_UNKNOWN_MAX_CHARS = 40;
export const JOB_UNKNOWNS_MAX = 4;

/**
 * The model's job unknowns as the proposal carries them: trimmed, a label over the limit cut back at
 * a word boundary, empty and repeated ones dropped, at most four. Never a reason to lose the pass.
 */
export function clampJobUnknowns(labels: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of labels) {
    let label = raw.replace(/\s+/g, ' ').trim();
    if (label.length > JOB_UNKNOWN_MAX_CHARS) {
      const cut = label.slice(0, JOB_UNKNOWN_MAX_CHARS + 1);
      const space = cut.lastIndexOf(' ');
      label = (space > 0 ? cut.slice(0, space) : label.slice(0, JOB_UNKNOWN_MAX_CHARS)).replace(
        /[\s,;:.(\-–—]+$/,
        '',
      );
    }
    if (label && !out.includes(label)) out.push(label);
    if (out.length === JOB_UNKNOWNS_MAX) break;
  }
  return out;
}

const SYSTEM = [
  "You are the Scoping specialist for a small handyman business's desk. You never write to the customer. You read the thread and return facts about the job with no prose.",
  'customerTimeframe: when the customer gives timing for this job, extract urgency (urgent, this_week, next_two_weeks, flexible, by_date or null), byDate (ISO date only for an explicit unambiguous deadline, otherwise null), and label (short exact words from the customer). Never infer urgency from the defect or invent a deadline. Missing timing is null. A timeframe is a preference, never a booking promise.',
  'Facts, each with a short value: job_type (what the job is, e.g. "leaking kitchen tap", "replace one fence panel"; when there are several jobs, list them in one value; only work we do: never gas work (a boiler, a combi, a gas hob, fire or appliance) or asbestos work, which we do not take on, so a message asking for a boiler removal and a ceiling repair has job_type "ceiling repair" and one asking only for gas or asbestos work has no job_type; a boiler cupboard or casing is joinery and ours, and so is artex), job_detail (a detail that matters for pricing, one per fact), location (a postcode, an outward code like NG9, or a named area, exactly as they gave it), access (parking near them), someone_in (whether someone will be in to let us in, or a key safe or keys), prefers_text ("true" when they say text only or cannot take calls), already_rung ("true" when they say they already called us), media_declined ("true" when they decline to send photos), customer_name (if they give it), promise_of_more ("true" when they promise to send something later).',
  'Only what the thread supports. Never invent. Never a figure of money.',
  'Photo descriptions help you understand what the customer asked for. A defect, damage or wear seen only in a photo is not a job_detail and not part of job_type unless the customer asked for that work.',
  "knowledgeQuestion: a question in the newest turn about the business rather than this job (which areas you cover, whether you visit first, how payment works, parts, insurance, the guarantee, your email address), in the customer's own words; null when there is none. A question about the job itself, its price or its timing is never one.",
  'When the customer volunteers a full service address, also record service_address with a JSON string value containing line1, optional line2, town and postcode, exactly as given. Never infer a door from a postcode. This adds no pre-quote address or access question.',
  'answeredSubjects: which of job, postcode, access (parking), someone_in, media the customer dealt with in the newest turn. A turn that answers the pending question, or engages with it (asks which one we mean, asks for clarification, gives a partial answer), counts as answering it. A photo arriving or being declined counts as media.',
  'sameAddress: only when told the desk asked whether this job is at the same address as their earlier job: "yes" when the customer says it is, "no" when it is not or they give another address, null when the newest turn does not say; null otherwise.',
  'assessment: inspect ALL known call facts, the entire thread and every available photo/video description on each turn. Return decision ready_to_draft | ask_one_question | needs_ben, with reasons. For every supported task give task, a category from the closed vocabulary, minutesLow/minutesHigh (positive working minutes, or null if unbounded), confidence, basis and assumptions. Estimate time using your knowledge of the work; never rely on imported job history. A finite range must be defensible from this evidence; never invent measurements or promise duration to the customer.',
  'assessment.unknowns: list only material unknowns that change price, duration, skills or safety, highest value first, each with a stable key, a short detail label and affects (price, duration, skills, safety). Never re-ask facts known from any call, message or media description. Preserve the SAME key across turns if the same issue remains unresolved, even when wording changes. No fixed question limit: continue while useful new information is arriving. When no bounded estimate can be supported, or the conversation is circular or repeatedly unanswered, choose needs_ben and explain the evidence. Unknown day-of-job access, parking or someone-in arrangements are assumptions, never questions before booking. Photos/video help early but are optional; a clear photo job can be ready with no questions. Timing is optional and never a reason to delay a draft. The handyman chooses whether to accept and approve work.',
  'Do not list hypothetical checks an expert might do if reasonable explicit assumptions support a bounded estimate. A vague job gets the single most useful clarification, rather than a checklist. assessment lines must cover ALL work the customer requested; visible damage alone does not authorise additional work.',
  'Reply with the JSON object only.',
].join('\n');

/** Which candidate row answers the question, by id; null when none plainly does. */
export const kbPickSchema = z.object({ id: z.string().max(80).nullable() });

const KB_PICK_SYSTEM = [
  "You check a customer's question about a small handyman business against reviewed knowledge-base rows. You never write to the customer.",
  'id: the id of the one candidate row that plainly answers that question (the row must answer that question, not merely mention the topic or share a word with it); null when no candidate does. A row that is our own answer on exactly what they asked about answers their particular form of it: the row saying which areas we cover answers "do you cover NG5?", and the customer reads their own case from its words. Never answer from your own knowledge of the business.',
  'Reply with the JSON object only.',
].join('\n');

function threadFor(file: CaseFile, turn: Turn): string {
  return turnsAsRead(file)
    .map((t) => {
      const media = t.media.length
        ? ` [${t.media.map((m) => (m.description ? `${m.kind}: ${m.description.description}` : `${m.kind} (not described)`)).join('; ')}]`
        : '';
      return `${isTurnOf(t, turn) ? '>> ' : ''}${t.direction === 'inbound' ? 'customer' : 'desk'}: ${t.body}${media}`;
    })
    .join('\n');
}

export interface ScopingDeps extends DescribeDeps {
  /** Trusted local location directory, never model-inferred coverage. */
  serviceArea?: (postcode: string) => boolean;
  now?: () => Date;
  /** The reviewed knowledge base, read through the shared server (X15). Unset, a reader with no rows, so nothing is answered from it. */
  kb?: KbReader;
}

export interface ScopeOptions {
  /**
   * Service is not answering this turn, so a question about the business asked inside it is
   * Scoping's to answer from a reviewed row (`§escalation` "Tools before holds", "A question with
   * no source"). Left unset, Scoping asks the knowledge base for nothing: the turn already has a
   * lane that does.
   */
  knowledgeBase?: boolean;
}

/**
 * The Scoping lane's connection for one pass: its own server over this file and the turn it
 * answers, and the shared read server showing it this file only, carrying the `§mcp` "Shared reads"
 * rows (`§who`: the shared server "is read by the desk before routing and by any lane").
 */
function scopingConnection(
  file: CaseFile,
  turn: Turn,
  party: Party,
  deps: ScopingDeps,
): Promise<ToolConnection> {
  return ToolConnection.open('scoping', {
    scoping: {
      file: (id) => (id === file.id ? frozenCopy(file) : null),
      turn: frozenCopy(turn),
      describe: deps.describe,
      now: deps.now,
    },
    shared: laneSharedContext(() => file, {
      turn: frozenCopy(turn),
      party: frozenCopy(party),
      kb: deps.kb ?? emptyKb,
      now: deps.now,
    }),
  });
}

/**
 * A job unknown about where the job is, never about where on the job something is: "what's the
 * postcode" and "job location" are, "which area of the ceiling", "leak location" and "location of
 * the damp" are not. That is the whole boundary of this filter, so an alternative added here names
 * the job's own whereabouts, never a word that also places something within the job.
 */
export function aboutWhereTheJobIs(unknown: string): boolean {
  const u = unknown.replace(RE_JOB_PART, ' ');
  return SUBJECT_WORDS.postcode!.test(u) || RE_JOB_LOCATION.test(u.trim());
}

/**
 * This filter and the carried-address guard (`asksWhere` in guards.ts) read the same vocabulary,
 * `SUBJECT_WORDS.postcode`, so a phrasing missing from it defeats both at once: the filter lets the
 * unknown through to the composer and the guard lets the composed question out, since neither
 * recognises the words. They are one belt fastened twice, not two, so never trust the guard to catch
 * what this misses. The labels that list lacks are named here, never by widening that shared list,
 * which serves the ask ledger for every customer.
 */
const RE_JOB_LOCATION =
  /^(?:(?:the|exact|job|job's|property|property's|house|home|flat)\s+)*location(?:\s+of\s+(?:the\s+)?(?:job|property|house|home|flat))?\W*$/i;

/** What the Person record carried in, through the shared read server. A refusal reads as nothing known, fail closed. */
async function personContextRead(
  conn: ToolConnection,
  file: CaseFile,
): Promise<{ known: boolean; items: PersonContextItem[] }> {
  const out = await conn.call<{ known?: boolean; items?: PersonContextItem[] }>('person_context', {
    caseFileId: file.id,
  });
  if (isRefusal(out)) return { known: false, items: [] };
  const items = Array.isArray(out.items) ? out.items : [];
  return { known: out.known === true && items.length > 0, items };
}

/**
 * The composer's note for a returning person whose job is not known yet (answer 148, `§escalation`
 * "Tools before holds"), from what the shared read server holds on their number: any lane that
 * speaks to them reads it, so none asks what the job is as if they were new, nor asks it twice
 * (once that question is on the ledger unanswered, the ask-ledger guard refuses it again).
 * Null with nothing speakable on the number, or once the job is known.
 */
export async function returningPersonNote(conn: ToolConnection, file: CaseFile): Promise<LaneNote | null> {
  const earlier = (await personContextRead(conn, file)).items.filter((i) => i.speakable);
  if (file.job.type || !earlier.length) return null;
  return {
    kind: 'earlier_job',
    items: earlier.map((i) => ({ value: i.value, factId: i.factId })),
    askedAlready: askedUnanswered(file, 'job'),
  };
}

/** The reviewed rows for a question, through the shared read server: the ones sharing its words first, then the rest of the shelf, since the pick below says whether a row answers. A refusal is no source, fail closed. */
async function kbRead(conn: ToolConnection, question: string): Promise<KbRowVerbatim[]> {
  const out = await conn.call<{ rows?: KbRowVerbatim[] }>('kb_lookup', { question, shelf: true });
  if (isRefusal(out) || !Array.isArray(out.rows)) return [];
  return out.rows;
}

/** A tool's answer, or a thrown error naming the refusal: a read over the pass's own file is not refused unless something is broken. */
async function answer<T extends object>(
  conn: ToolConnection,
  tool: string,
  args: Record<string, unknown>,
): Promise<T> {
  const out = await conn.call<T>(tool, args);
  if (isRefusal(out)) throw new Error(`scoping tool ${tool} refused: ${out.reason}`);
  if ('error' in out && typeof (out as { error?: unknown }).error === 'string')
    throw new Error(`scoping tool ${tool}: ${(out as { error: string }).error}`);
  return out;
}

/** describe_media through the server; a refusal or a failed call leaves every undescribed medium a failure and the pass goes on. */
async function describeThrough(
  conn: ToolConnection,
  turn: Turn,
  onTurn: Record<string, unknown>,
): Promise<DescribeRead> {
  const out = await conn.call<DescribeRead>('describe_media', onTurn);
  const reason = isRefusal(out)
    ? out.reason
    : 'error' in out && typeof (out as { error?: unknown }).error === 'string'
      ? (out as { error: string }).error
      : null;
  if (reason === null) return out as DescribeRead;
  return {
    described: [],
    failures: turn.media.filter((m) => !m.description).map((m) => ({ mediaId: m.id, reason })),
    calls: [],
    fresh: [],
  };
}

/**
 * What the desk does with describe_media's answer, wherever it is called from: the descriptions are
 * persisted on the turn so it is described once, and each becomes a fact with the medium it came
 * from as its source, for the composer to write its one light detail from (answer 92).
 */
async function recordDescriptions(
  file: CaseFile,
  turn: Turn,
  described: DescribeRead,
  deps: ScopingDeps,
): Promise<string[]> {
  persistDescriptions(turn, described.fresh);
  const factIds: string[] = [];
  for (const d of described.described) {
    if (
      file.facts.some(
        (fact) =>
          fact.source.kind === 'media_description' &&
          fact.source.mediaId === d.mediaId &&
          fact.value === d.description.slice(0, 300),
      )
    )
      continue;
    const f = recordFact(
      file,
      {
        key: `media_${d.kind}`,
        value: d.description.slice(0, 300),
        source: { kind: 'media_description', turnId: turn.id, mediaId: d.mediaId },
        by: 'scoping',
      },
      deps,
    );
    if (f.ok) factIds.push(f.value.id);
  }
  return factIds;
}

/**
 * describe_media alone, through the Scoping server, for a turn this specialist does not run on: a
 * photo or a video that arrives after the quote has gone out, or on any other lane's turn, is still
 * described on the turn it arrived on (`§mcp` Scoping "Describe media ... call it on the turn at any
 * stage", X17; `§who` Scoping). Nothing else of the pass runs: no model reads the thread, no facts
 * about the job are taken, and no proposal is made, so the lane that owns the turn still owns it.
 */
export async function describeOnTurn(
  file: CaseFile,
  turn: Turn,
  party: Party,
  deps: ScopingDeps = {},
): Promise<{ factIds: string[]; calls: ModelCallRecord[]; toolCalls: ToolCallRecord[] }> {
  const conn = await scopingConnection(file, turn, party, deps);
  try {
    const described = await describeThrough(conn, turn, { caseFileId: file.id, turnId: turn.id });
    return {
      factIds: await recordDescriptions(file, turn, described, deps),
      calls: described.calls,
      toolCalls: conn.calls,
    };
  } finally {
    await conn.close();
  }
}

export function scope(
  file: CaseFile,
  turn: Turn,
  party: Party,
  client: ModelClient,
  deps: ScopingDeps = {},
  opts: ScopeOptions = {},
): Promise<SpecialistReturn> {
  return traceSpecialist('scoping', turn, async () => {
    const conn = await scopingConnection(file, turn, party, deps);
    try {
      const out = await scopeThrough(conn, file, turn, client, deps, opts);
      return { ...out, toolCalls: conn.calls };
    } finally {
      await conn.close();
    }
  });
}

async function scopeThrough(
  conn: ToolConnection,
  file: CaseFile,
  turn: Turn,
  client: ModelClient,
  deps: ScopingDeps,
  opts: ScopeOptions,
): Promise<SpecialistReturn> {
  const calls: ModelCallRecord[] = [];
  const onTurn = { caseFileId: file.id, turnId: turn.id };
  const factIds: string[] = [];
  const notes: LaneNote[] = [];
  let error: string | null = null;
  const by = 'scoping';

  // The tool server first: describe what arrived, once. A turn already described at another stage
  // (`describeOnTurn`) costs nothing here: describe_media returns what is on the turn as it stands.
  const described = await describeThrough(conn, turn, onTurn);
  calls.push(...described.calls);
  factIds.push(...(await recordDescriptions(file, turn, described, deps)));
  const reg = await answer<{ regulated: boolean; match: string | null }>(conn, 'regulated', onTurn);
  let jobTypeThisTurn: string | null = null;

  // What we already hold on the number, through the shared read server (answer 148). It is read
  // before the job question is settled, because a returning person is asked whether this is about
  // the job we know rather than what the job is (`§escalation` "Tools before holds").
  const returning = await returningPersonNote(conn, file);
  if (returning) notes.push(returning);

  // The model reads the thread and returns facts.
  // A same-address line a competing question or the turn window has since closed binds nothing: the ordinary postcode question follows.
  if (sameAddressLapsed(file)) answered(file, 'postcode', deps);
  const confirming = sameAddressPending(file);
  const user = [
    `Known facts (including the confirmed call handoff): ${JSON.stringify(file.facts.filter((f) => f.key !== SCOPING_ASSESSMENT_KEY).map((f) => ({ key: f.key, value: f.value, source: f.source })))}`,
    `Previous assessment: ${JSON.stringify(recordedScope(file)?.assessment ?? null)}`,
    `Known so far: job type ${file.job.type ?? 'unknown'}; location ${file.job.location ?? 'unknown'}; access ${file.facts.find((f) => f.key === 'access')?.value ?? 'unknown'}; someone in ${file.facts.find((f) => f.key === 'someone_in')?.value ?? 'unknown'}.`,
    confirming ? 'The desk asked whether this job is at the same address as their earlier job.' : '',
    'Thread, oldest first (the newest turn is marked >>):',
    threadFor(file, turn),
  ]
    .filter(Boolean)
    .join('\n');
  // A job from an unconfirmed call needs the customer naming it in their own words or a
  // plain yes to the one confirmation question (answer 186): the model restating the job it was
  // told is known, on a message that never mentions it, confirms nothing, and nor does a reply
  // that only engages with the question. A "which job?" is answered by naming the job; a no sends
  // Scoping back to asking what the job is.
  const confirmOpen = turn.kind !== 'call_transcript' && jobConfirmationOpen(file);
  const reply = confirmOpen ? jobReplyKind(turn.body) : null;
  const callJob = file.job.type;
  const callJobFact = file.facts.findLast((f) => f.key === 'job_type');
  if (confirmOpen && callJob && reply === 'clarify' && callJobFact)
    notes.push({ kind: 'job_from_call', job: callJob, factId: callJobFact.id });
  if (confirmOpen && callJob && reply === 'reject') {
    const rec = recordFact(
      file,
      { key: JOB_REJECTED_FACT, value: callJob, source: { kind: 'thread', turnId: turn.id }, by },
      deps,
    );
    if (rec.ok) factIds.push(rec.value.id);
    answered(file, 'job', deps);
  }
  const confirmingJob =
    !confirmOpen &&
    (!file.job.type ||
      jobConfirmedOnConversation(file) ||
      turn.kind === 'call_transcript' ||
      namesJob(turn.body, file.job.type));
  let assessment: ScopingAssessment | null = null;
  let knowledgeQuestion: string | null = null;
  let knowledgeAnswered: string | null = null;
  let knowledgeHold: string | null = null;
  if (turn.body.trim() || turn.media.length) {
    const res = await client.structured({
      role: 'specialist',
      model: SPECIALIST_MODEL,
      effort: 'medium',
      system: SYSTEM,
      user,
      schema: specialistOutputSchema,
      maxTokens: 2200,
    });
    calls.push(res.record);
    if (res.output) {
      assessment = res.output.assessment;
      const timeframe = res.output.customerTimeframe;
      if (timeframe && turn.body.includes(timeframe.label)) {
        const rec = recordFact(
          file,
          {
            key: 'customer_timeframe',
            value: JSON.stringify(timeframe),
            source: { kind: 'thread', turnId: turn.id },
            by,
          },
          deps,
        );
        if (rec.ok) {
          factIds.push(rec.value.id);
          answered(file, 'timeframe', deps);
        }
      }
      for (const f of res.output.facts) {
        let value = f.value.trim();
        if (f.key === 'location') {
          // The location is a full postcode or it is not the location (answer 167). "office",
          // "the office in Beeston" and a half postcode such as "NG9" are all refused here, so
          // none of them can start a quote; the postcode stays the next question until one
          // arrives. The page's `§case study` J is this refusal: the quote drafted seven
          // seconds after "at the office" was taken for a location.
          const loc = await answer<LocationParse>(conn, 'confirm_location', { text: value });
          if (!loc.postcode) continue;
          value = loc.postcode;
        }
        // The job is only ever work we do. A job type naming gas or asbestos work, or the regulated item this turn
        // named ("hob replacement" for a gas hob), is never recorded, whatever the model read: gas and regulated
        // work no longer stop the conversation (answer 254), so the next turn is scoped as ever, and a regulated
        // job on the file would be scoped and quoted as ours.
        if (
          f.key === 'job_type' &&
          (regulatedMatch(value) || (reg.regulated && !workBesideRegulated(reg.match!, value)))
        )
          continue;
        if (
          f.key === 'job_type' &&
          file.job.type &&
          !jobConfirmedOnConversation(file) &&
          turn.kind !== 'call_transcript' &&
          !namesJob(turn.body, value)
        )
          continue;
        if (f.key === 'job_type' && file.job.type && file.job.type.toLowerCase() === value.toLowerCase()) {
          jobTypeThisTurn = file.job.type;
          // The job on the file came off a call alone and the customer has now named it on the
          // conversation: that is the conversation confirming it (`§nets` R11; answer 186), so
          // it is recorded again from their own turn. Restated on any later turn, it is not.
          if (jobConfirmedOnConversation(file) || turn.kind === 'call_transcript') continue;
        }
        if (file.facts.some((known) => known.key === f.key && known.value === value)) continue;
        const rec = recordFact(
          file,
          { key: f.key, value, source: { kind: 'thread', turnId: turn.id }, by },
          deps,
        );
        if (rec.ok) factIds.push(rec.value.id);
        if (rec.ok && f.key === 'job_type') jobTypeThisTurn = value;
      }
      // The same-address confirmation (answer 224): a yes makes the carried postcode this job's location,
      // copied by code; a no leaves the ordinary postcode question next. Either answers the ask. A yes
      // counts only where the turn's own words affirm (`RE_AFFIRMS`); otherwise the turn did not say.
      const sameAddress =
        res.output.sameAddress === 'yes' && !RE_AFFIRMS.test(turn.body) ? null : res.output.sameAddress;
      if (confirming && sameAddress) {
        if (sameAddress === 'yes' && !fullPostcodeIn(file.job.location)) {
          const rec = confirmSameAddress(file, turn, by, deps);
          if (rec.ok) factIds.push(rec.value.id);
          else error = `same-address confirmation not written: ${rec.reason}`;
        }
        answered(file, 'postcode', deps);
      }
      // An answer is stored only where the turn's own words could carry it (lexicon.ts `turnCanAnswer`):
      // the model marked parking answered on a turn about water and power, which spent the question for
      // good (R3 round 9, 23 Sep 2026). What the model says was answered is never the record alone, except
      // for the question the desk is waiting on, which any reply answers.
      const pending = pendingAsks(file, turn);
      for (const s of res.output.answeredSubjects)
        if ((s !== 'job' || confirmingJob) && turnCanAnswer(s, turn.body, turn.media.length > 0, pending))
          answered(file, s, deps);
      knowledgeQuestion = res.output.knowledgeQuestion?.trim() || null;
    } else error = res.error;
  }
  // A plain yes to the open confirmation question, or their own words naming the job: the job is
  // recorded again from their turn, which is the conversation confirming it (`§nets` R11; answer 186).
  if (
    callJob &&
    file.job.type === callJob &&
    turn.kind !== 'call_transcript' &&
    !jobConfirmedOnConversation(file) &&
    ((confirmOpen && reply === 'affirm') || (reply === null && namesJob(turn.body, callJob)))
  ) {
    const rec = recordFact(
      file,
      { key: 'job_type', value: callJob, source: { kind: 'thread', turnId: turn.id }, by },
      deps,
    );
    if (rec.ok) {
      factIds.push(rec.value.id);
      jobTypeThisTurn = callJob;
    }
  }
  if (confirmOpen && jobConfirmedOnConversation(file)) answered(file, 'job', deps);
  if (turn.media.length) answered(file, 'media', deps);
  // The confirmation's last turn read without a yes or no: it lapses, nothing binds, and the ordinary postcode question is asked now.
  if (confirming && sameAddressLastTurn(file)) answered(file, 'postcode', deps);

  // The proposal, from the tools. Regulated work stops the scoping on this turn, unless it is gas beside work we do, named
  // on this turn or already on the thread (answer 254, "Fixed line, carry on"): regulated work that is not gas has no line
  // to send, so it holds as ever.
  const rest =
    reg.regulated && !regulatedWithoutLine('regulated', turn.body, true)
      ? workBesideRegulated(reg.match!, jobTypeThisTurn ?? file.job.type)
      : null;
  const stopped = reg.regulated && !rest;

  // A question about the business asked inside a scoping turn, answered from a reviewed row read
  // on the shared server (X15; `§escalation` "Tools before holds", "A question with no source":
  // "A reviewed knowledge row ... read from the shared server by any lane"). Only where Service
  // is not answering this turn, so one question is never answered twice, and not on a turn the
  // regulated check has stopped, which sends Ben's line alone. No row is the one case that row
  // still holds on, and the held item records the question we had no row for.
  if (opts.knowledgeBase && knowledgeQuestion && !stopped) {
    // A row is taken only when the model confirms it answers the question, by an id the lookup
    // returned (as Service takes one): a shared word alone never sends a reviewed row.
    const rows = await kbRead(
      conn,
      asksAboutOurArea(turn.body) ? `${knowledgeQuestion}\n${AREA_QUERY}` : knowledgeQuestion,
    );
    let row: KbRowVerbatim | null = null;
    if (rows.length) {
      const pick = await client.structured({
        role: 'specialist',
        model: SPECIALIST_MODEL,
        effort: 'medium',
        system: KB_PICK_SYSTEM,
        schema: kbPickSchema,
        maxTokens: 100,
        user: [
          `Question: ${knowledgeQuestion}`,
          '',
          'Candidate knowledge-base rows (reviewed):',
          ...rows.map((r) => `- id ${r.id}: topic "${r.topic}"; body "${r.body}"`),
        ].join('\n'),
      });
      calls.push(pick.record);
      row = rows.find((r) => r.id === pick.output?.id) ?? null;
    }
    if (row) {
      const fact = recordFact(
        file,
        { key: `kb:${row.id}`, value: row.body, source: { kind: 'knowledge_base', entryId: row.id }, by },
        deps,
      );
      if (fact.ok) {
        factIds.push(fact.value.id);
        notes.push({
          kind: 'kb_answer',
          asked: knowledgeQuestion,
          words: row.body,
          kbId: row.id,
          factId: fact.value.id,
        });
        knowledgeAnswered = row.id;
      }
    }
    if (!knowledgeAnswered) knowledgeHold = knowledgeQuestion;
  }

  const assessed = await answer<{ assessment: ScopingAssessment }>(conn, 'assess_scope', {
    caseFileId: file.id,
    assessment,
  });
  const postcode = fullPostcodeIn(file.job.location);
  if (postcode && deps.serviceArea && !deps.serviceArea(postcode)) {
    assessed.assessment.decision = 'needs_ben';
    assessed.assessment.reasons.push(
      'The service area cannot be confirmed from the trusted postcode directory',
    );
  }
  const scopeFact = recordFact(
    file,
    {
      key: SCOPING_ASSESSMENT_KEY,
      value: JSON.stringify({
        assessment: assessed.assessment,
        scopeFactIds: scopeFactIds(file),
        evaluatedTurnId: turn.id,
      }),
      source: { kind: 'thread', turnId: turn.id },
      by,
    },
    deps,
  );
  if (scopeFact.ok) factIds.push(scopeFact.value.id);
  else {
    error = `scoping assessment not recorded: ${scopeFact.reason}`;
    // A refused new assessment must revoke an earlier ready verdict, even if its scope facts
    // happen to be unchanged. Record a safe failure marker through the same fact path.
    assessed.assessment = { decision: 'needs_ben', reasons: [error], lines: [], unknowns: [] };
    const failedScope = recordFact(
      file,
      {
        key: SCOPING_ASSESSMENT_KEY,
        value: JSON.stringify({
          assessment: assessed.assessment,
          scopeFactIds: scopeFactIds(file),
          evaluatedTurnId: turn.id,
        }),
        source: { kind: 'thread', turnId: turn.id },
        by,
      },
      deps,
    );
    if (failedScope.ok) factIds.push(failedScope.value.id);
  }
  const ready = (await answer<{ ready: boolean }>(conn, 'readiness', { caseFileId: file.id })).ready;
  if (!ready && file.stage === 'ready' && !file.job.quoteRef)
    setStage(file, 'scoping', 'new evidence no longer supports a ready scoping assessment', deps);
  const next =
    stopped || reply === 'clarify'
      ? null
      : (
          await answer<{ next: { subject: QuestionSubject; unknowns: string[]; key?: string } | null }>(
            conn,
            'next_question',
            { caseFileId: file.id },
          )
        ).next;
  const proposal: Proposal = {
    nextQuestion: next,
    // Calls are not offered at intake; the surviving callback offer rides with the quote (answer 143).
    offerCall: false,
    mentionPhotos: false,
    thankForMedia: mediaReceived(file) && !file.ledger.find((l) => l.subject === 'media')?.thankedAt,
    ready,
    holds: [
      ...(assessed.assessment.decision === 'needs_ben' && !stopped
        ? [
            {
              reason: 'no_source' as const,
              match: [
                `Scoping needs Ben: ${assessed.assessment.reasons.join('; ')}`,
                `Supported work: ${assessed.assessment.lines.map((line) => `${line.task} (${line.category.replaceAll('_', ' ')}; ${line.minutesLow ?? 'unbounded'}–${line.minutesHigh ?? 'unbounded'} working minutes; ${line.basis})`).join('; ') || 'not yet established'}`,
                `Material unknowns: ${assessed.assessment.unknowns.map((unknown) => unknown.detail).join('; ') || 'none recorded'}`,
                `Assumptions: ${assessed.assessment.lines.flatMap((line) => line.assumptions).join('; ') || 'none recorded'}`,
              ].join('. '),
            },
          ]
        : []),
      ...(reg.regulated
        ? [{ reason: 'regulated' as const, match: reg.match!, ...(rest ? { rest } : {}) }]
        : []),
      // No reviewed row answers it and no lane else will: the item is held with the question on it, and the reply says nothing about it.
      ...(knowledgeHold ? [{ reason: 'no_source' as const, match: knowledgeHold }] : []),
    ],
  };
  // Photos are mentioned once, on the first reply of a job that arrived without any ("ask for a
  // photo, but if there is hesitation do not insist"), so the ask is on the ledger from the start
  // and next_question never returns it again.
  const firstReply = !file.turns.some((t) => t.direction === 'outbound');
  if (firstReply && !stopped && !mediaReceived(file) && !mediaDeclined(file) && !everAsked(file, 'media')) {
    proposal.mentionPhotos = true;
    if (proposal.nextQuestion?.subject === 'media') proposal.nextQuestion = null;
  }
  const note =
    assessed.assessment.decision === 'needs_ben'
      ? `scoping needs Ben: ${assessed.assessment.reasons.join('; ')}`
      : knowledgeAnswered
        ? `scoping: kb ${knowledgeAnswered} for "${knowledgeQuestion}"`
        : knowledgeHold
          ? `scoping: no reviewed row for "${knowledgeHold}"`
          : null;
  return { specialist: 'scoping', factIds, proposal, calls, error, notes, note };
}

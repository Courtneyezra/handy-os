import { jobsNamed } from '../job-coverage';
import {
  inStandardVersion,
  presentationOf,
  nextPictureQuestion,
  whosePlaceSaid,
  writingStyleOf,
  callSituation,
  callSituationWords,
} from '@handy-os/desk';
/**
 * The desk's conversation record as the lead agent reads it, and the agent's brief written back.
 *
 * The case file is the one state (PRD.md requirement 9): `leadCaseOf` reads a turn's `LeadCase` off
 * it, and the brief the agent records goes back on it as facts with their source turn and
 * confidence, written by `agent:lead`, so the next turn, the gate and a person all read the same
 * record. Pure: the Desk applies the rest of a turn's effects (./../desk.ts `leadTurn`).
 */
import {
  OFFICE_HOURS,
  answered,
  isWithinClock,
  leadStateOf,
  isAgentTurn,
  recordFact,
  LANDLORD_PLAN_MENTIONED,
  turnsAsRead,
  windowOf,
  formReach,
  leadReplyChannel,
  customerVisibleFacts,
  type CaseFile,
  type CaseFileDeps,
  type Party,
  type ReplyChannel,
  type Turn,
} from '@handy-os/desk';
import { CustomerTimeframe, GATE_TAXONOMY, PostalAddress, knownName } from '@handy-os/contracts';
import {
  acceptedFields,
  assumedFields,
  OPEN_FIELD_VALUES,
  invalidatedJobFields,
  jobFieldKey,
  listedJobs,
  listedValue,
  type GateBriefInput,
  type GateFieldRule,
} from '@handy-os/domain';
import {
  evidenceAskSpent,
  NOT_KNOWN,
  questionAfterPostcode,
  scopedFromDescription,
  answeredInWords,
  scopingQuestionsIn,
  wordsOnlyOf,
} from '../tools/lead/tools';
import { emergenciesCoveredByCall } from '../emergency';
import { categoryFields } from '../tools/lead/brief-schema';
import { newBuildOf, scopingBriefOf } from '../tools/lead/new-build';
import type {
  BriefField,
  LeadBrief,
  LeadCase,
  LeadChannel,
  LeadMessage,
  ThreadAuthor,
} from '../tools/lead/types';

/** The ask ledger's subject for a lead question the agent marked settled: its turn and its place there. */
const QUESTION_SUBJECT = /^question:(.+):(\d+)$/;
const RE_QUESTION_ID = /^q(\d+)\.(\d+)$/;

/** Who wrote the brief: the lead agent, which is how its facts are told apart from a person's. */
export const LEAD_FACT_BY = 'agent:lead';
/** The confidence a fact a person or another reader wrote carries into the brief. */
const RECORDED_CONFIDENCE = 0.9;
const DAY_MS = 24 * 60 * 60 * 1000;

function authorOf(file: CaseFile, turn: Turn): ThreadAuthor {
  if (turn.kind === 'call_transcript') return 'call';
  const party = file.parties.find((p) => p.personId === turn.partyId);
  if (turn.direction === 'inbound') return party?.role === 'contractor' ? 'handyman' : 'customer';
  if (isAgentTurn(turn)) return 'agent';
  // His own in-app message to the customer is addressed to her, so the party says nothing of him:
  // the turn itself carries whose words they are.
  return turn.sentAs === 'handyman' || party?.role === 'contractor' ? 'handyman' : 'ben';
}

/** The thread, numbered from 1, oldest first. */
export function leadThreadOf(file: CaseFile): { messages: LeadMessage[]; byTurn: Map<string, number> } {
  const byTurn = new Map<string, number>();
  const messages = turnsAsRead(file).map((turn, i): LeadMessage => {
    byTurn.set(turn.id, i + 1);
    return {
      n: i + 1,
      from: authorOf(file, turn),
      text: turn.body,
      at: turn.at,
      media: turn.media.map((m) => ({
        id: m.id,
        kind: m.kind,
        description: m.description?.description ?? null,
      })),
      ...(turn.voiceNotes ? { voiceNote: true as const } : {}),
    };
  });
  return { messages, byTurn };
}

/**
 * The brief as the record holds it: the latest fact per key a customer may hear of, the agent's
 * with its own confidence. While the quoter's questions reopen the gate, the reopened fields are
 * fields of the brief too, whatever the category names, and each field carries its revision (its
 * place among the case's facts), so the gate can tell an answer given since the reopen.
 */
export function leadBriefOf(file: CaseFile, byTurn: Map<string, number>): LeadBrief {
  const fields: Record<string, BriefField> = {};
  const notes: Record<string, BriefField> = {};
  const visible = customerVisibleFacts(file);
  const revisionOf = new Map(file.facts.map((fact, i) => [fact.id, i + 1]));
  const category = visible.findLast((fact) => fact.key === 'category')?.value ?? null;
  // An odd_jobs brief or any multi-job list holds each job's fields from its own kind of work too.
  const rules = categoryFields(category, visible.findLast((fact) => fact.key === 'job_type')?.value);
  const reopened = file.gateReopen
    ? {
        fields: file.gateReopen.fields.map((f) => ({ ...f })),
        atRevision: file.gateReopen.atFact,
        atMessage: file.gateReopen.atMessage,
      }
    : null;
  const allowed = new Set<string>([
    'postcode',
    ...rules.map((f) => f.key),
    ...(reopened?.fields.map((f) => f.key) ?? []),
  ]);
  let previousJobType: unknown = null;
  for (const fact of visible) {
    if (fact.key === 'job_type') {
      for (const key of invalidatedJobFields(
        GATE_TAXONOMY,
        {
          category,
          fields: { ...notes, ...fields, job_type: { value: previousJobType, confidence: 1 } },
        },
        fact.value,
      )) {
        delete fields[key];
        delete notes[key];
      }
      previousJobType = fact.value;
    }
    if (fact.key === 'category') {
      continue;
    }
    let value: string | number | boolean = /^(?:true|false)$/.test(fact.value)
      ? fact.value === 'true'
      : fact.value;
    if (fact.key.startsWith('brief_note:') && fact.key !== 'brief_note:detail') {
      try {
        const parsed: unknown = JSON.parse(fact.value);
        if (typeof parsed === 'string' || typeof parsed === 'number' || typeof parsed === 'boolean')
          value = parsed;
      } catch {
        value = fact.value;
      }
    }
    const evidence = fact.source.kind === 'thread' ? (byTurn.get(fact.source.turnId) ?? null) : null;
    const key = fact.key.startsWith('brief_note:')
      ? fact.key.slice('brief_note:'.length)
      : fact.key === 'location' && /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i.test(fact.value.trim())
        ? 'postcode'
        : fact.key;
    const rule = rules.find((field) => field.key === key);
    value = listedValue(rule, value);
    // "Not known" is no listed value but is an answer to every listed field, as `update_brief` takes it;
    // filing it as a note reopens the gate on a field the customer could not answer.
    const target =
      allowed.has(key) && (value === NOT_KNOWN || rule?.values?.includes(String(value)) !== false)
        ? fields
        : notes;
    target[key] = {
      value,
      confidence: fact.confidence ?? RECORDED_CONFIDENCE,
      evidence,
      // Only a reopen reads a field's revision, so only a reopened brief carries one.
      ...(reopened && revisionOf.has(fact.id) ? { revision: revisionOf.get(fact.id)! } : {}),
    };
  }
  return {
    category,
    fields,
    notes,
    questions: [],
    ...(file.briefCompletedAt && byTurn.has(file.briefCompletedAt)
      ? { completedAt: byTurn.get(file.briefCompletedAt)! }
      : {}),
    ...(reopened ? { reopened } : {}),
  };
}

/**
 * The brief as the gate reads it (`gate` in @handy-os/domain). A field with no revision was
 * recorded on this turn, after any reopen the case carries. A field whose message carries no photo
 * or video is words alone (`wordsOnly`); one with no message on the thread is left unsaid.
 */
export function gateBriefOf(leadCase: LeadCase): GateBriefInput {
  const after = Number.MAX_SAFE_INTEGER;
  return {
    category: leadCase.brief.category,
    fields: Object.fromEntries(
      Object.entries(leadCase.brief.fields).map(([key, f]) => {
        const wordsOnly = wordsOnlyOf(leadCase.thread, f.evidence);
        return [
          key,
          {
            value: f.value,
            confidence: f.confidence,
            // A field the customer could not answer in our terms counts whenever they said so: asking
            // again cannot change it (`OPEN_FIELD_VALUES`, the sweep rerun of 26 Oct 2026). One let go
            // as not known once nothing more may be asked counts from when it was recorded: only that
            // let-go may cite a message before the reopen (`reopenUnaskable`; golden 03, 29 Oct 2026).
            revision:
              leadCase.brief.reopened?.fields.some((field) => field.key === key) &&
              !OPEN_FIELD_VALUES.includes(String(f.value)) &&
              f.value !== NOT_KNOWN &&
              !leadCase.thread.some(
                (m) =>
                  m.n === f.evidence &&
                  m.n > leadCase.brief.reopened!.atMessage &&
                  ['customer', 'call', 'ben'].includes(m.from),
              )
                ? 0
                : (f.revision ?? after),
            ...(wordsOnly === undefined ? {} : { wordsOnly }),
            ...(answeredInWords(leadCase, f.evidence) ? { answered: true } : {}),
          },
        ];
      }),
    ),
    questionsAsked: leadCase.questionsAsked,
    benMarkedScoped: leadCase.benMarkedScoped ?? false,
    reopened: leadCase.brief.reopened ?? null,
    photoAskSpent: evidenceAskSpent(leadCase),
    newBuild: newBuildOf(leadCase),
  };
}

/** The questions of ours the lead marked settled, by their ids on the thread (`q<message>.<n>`). */
const settledQuestionsOf = (file: CaseFile, byTurn: ReadonlyMap<string, number>): string[] =>
  file.ledger.flatMap((entry) => {
    const subject = QUESTION_SUBJECT.exec(entry.subject);
    const n = subject && entry.answeredAt ? byTurn.get(subject[1]!) : undefined;
    return n ? [`q${n}.${subject![2]}`] : [];
  });

/**
 * What the quote assumes because no photo came after the one ask, or because the customer answered
 * in words when asked: each photo field the gate took from their description, as an assumption the
 * handyman checks on arrival.
 */
export function fromDescriptionAssumptions(file: CaseFile): {
  task: string | null;
  category: string | null;
  assumption: string;
}[] {
  const { messages, byTurn } = leadThreadOf(file);
  const brief = leadBriefOf(file, byTurn);
  const jobs = listedJobs(GATE_TAXONOMY, brief.category, brief.fields.job_type?.value);
  const settledQuestions = settledQuestionsOf(file, byTurn);
  const described = scopedFromDescription({ brief, thread: messages, settledQuestions });
  if (jobs.length > 1 && !brief.reopened?.fields.length) {
    for (const job of jobs) {
      if (!job.category) continue;
      const category = job.category.id;
      const fields = Object.fromEntries(
        acceptedFields(GATE_TAXONOMY, { category, fields: {} }).flatMap((field) => {
          const value = brief.fields[jobFieldKey(field.key, job.job, job.occurrence)];
          return value ? [[field.key, value]] : [];
        }),
      );
      for (const field of scopedFromDescription({
        brief: { ...brief, category, fields },
        thread: messages,
        settledQuestions,
      })) {
        const key = jobFieldKey(field.key, job.job, job.occurrence);
        if (!described.some((existing) => existing.key === key)) described.push({ ...field, key });
      }
    }
  }
  // A photo or video that came and did not show it: the description stands all the same.
  const shown = messages.some((m) => m.from === 'customer' && m.media.length > 0);
  return described.map((f) => {
    const owners = jobs.filter(
      (job) =>
        f.key.endsWith(jobFieldKey('', job.job, job.occurrence)) || f.key.endsWith(`__${job.position}`),
    );
    const owner = jobs.length > 1 && owners.length === 1 ? owners[0] : undefined;
    return {
      task: owner?.job ?? null,
      category:
        GATE_TAXONOMY.categories.find((category) => category.id === owner?.category?.id)?.jobCategory ?? null,
      assumption: `Quoted from your description${shown ? '' : ', without a photo'}: ${f.label.charAt(0).toLowerCase()}${f.label.slice(1)}. The handyman checks this on arrival.`,
    };
  });
}

/**
 * The details the case's quote assumes rather than asks (`assumedFields` in @handy-os/domain), as
 * the brief keys them, each with the pricing category of the kind of work it belongs to.
 */
export function assumedFieldsOf(file: CaseFile): (GateFieldRule & { jobCategory: string | null })[] {
  const { messages, byTurn } = leadThreadOf(file);
  const brief = scopingBriefOf({ brief: leadBriefOf(file, byTurn), thread: messages });
  const jobs = listedJobs(GATE_TAXONOMY, brief.category, brief.fields.job_type?.value);
  return assumedFields(GATE_TAXONOMY, brief).map((field) => {
    const owner = jobs.find((job) => field.key.endsWith(jobFieldKey('', job.job, job.occurrence)));
    const kind = owner ? owner.category?.id : brief.category;
    return {
      ...field,
      jobCategory: GATE_TAXONOMY.categories.find((category) => category.id === kind)?.jobCategory ?? null,
    };
  });
}

/**
 * What the quote assumes because the taxonomy says to assume it rather than ask (a solid wall above
 * a window for a curtain pole, track or blind; a plasterboard wall in a new build), in the
 * taxonomy's own words, for the line of the job it belongs to. Empty once the customer has said what
 * it is.
 */
export function assumedFieldAssumptions(file: CaseFile): {
  task: string | null;
  category: string | null;
  assumption: string;
}[] {
  const { messages, byTurn } = leadThreadOf(file);
  const brief = scopingBriefOf({ brief: leadBriefOf(file, byTurn), thread: messages });
  const jobs = listedJobs(GATE_TAXONOMY, brief.category, brief.fields.job_type?.value);
  return assumedFields(GATE_TAXONOMY, brief).map((f) => {
    const owners = jobs.filter((job) => f.key.endsWith(jobFieldKey('', job.job, job.occurrence)));
    const owner = jobs.length > 1 && owners.length === 1 ? owners[0] : undefined;
    return {
      task: owner?.job ?? null,
      category:
        GATE_TAXONOMY.categories.find((category) => category.id === owner?.category?.id)?.jobCategory ?? null,
      assumption: f.assume!,
    };
  });
}

const channelOf = (turn: Turn): LeadChannel =>
  turn.channel === 'whatsapp' || turn.channel === 'sms' || turn.channel === 'email' || turn.channel === 'call'
    ? turn.channel
    : 'form';

/** The channels a message proves the case's own number on (PRD.md section 7, rule 5). */
const PROVING: ReadonlySet<LeadChannel> = new Set<LeadChannel>(['whatsapp', 'sms', 'call']);

/** The channels a landlord's record is told on: never a web form or a call. */
const LANDLORD_CHANNELS: ReadonlySet<Turn['channel']> = new Set<Turn['channel']>([
  'whatsapp',
  'sms',
  'email',
]);

/** Who sent the after-call message: the call bridge, which is a system actor and not the desk or Ben. */
const CALL_BRIDGE = 'system:call_bridge';

/** The run id of the after-call follow-up (`post-call:<call>`); its safety line and the call notices carry others. */
const POST_CALL_RUN = /^post-call:[^:]+$/;

/**
 * Whether the chat began with a call, and whether our follow-up to it has gone: the follow-up is the
 * call bridge's own message, so the thread reads it as Ben's and the lead would greet again. Only the
 * follow-up counts, never a missed-call or call-change notice sent mid-chat. The message numbers are
 * the thread's, for the case line.
 */
function callStartOf(
  file: CaseFile,
  byTurn: ReadonlyMap<string, number>,
): { callBegan?: true; callMessage?: number; followedUp?: true; followUpMessage?: number } {
  const first = file.turns[0];
  const followUp = file.turns.find(
    (t) =>
      t.direction === 'outbound' &&
      t.kind !== 'call_transcript' &&
      t.approver === CALL_BRIDGE &&
      POST_CALL_RUN.test(t.runId ?? ''),
  );
  // The call the follow-up answers is the newest transcript before it; a call offered mid-chat is
  // not the start of the chat, so only a transcript that is the first turn says the chat began with one.
  const upTo = followUp ? file.turns.indexOf(followUp) : file.turns.length;
  const call = file.turns
    .slice(0, upTo)
    .reverse()
    .find((t) => t.kind === 'call_transcript');
  const callMessage = call ? byTurn.get(call.id) : undefined;
  const followUpMessage = followUp ? byTurn.get(followUp.id) : undefined;
  return {
    ...(first?.kind === 'call_transcript' && callMessage ? { callBegan: true as const } : {}),
    ...(callMessage ? { callMessage } : {}),
    ...(followUp ? { followedUp: true as const } : {}),
    ...(followUpMessage ? { followUpMessage } : {}),
  };
}

/**
 * The jobs added since the first quote was sent: those on the job list now that were not on it then, and
 * the ones her pending "shall we update?" is about. Zero before any quote.
 */
export function addedJobsSince(file: CaseFile, quotedAt: number): number {
  if (!quotedAt) return 0;
  const then = jobsNamed({ ...file, facts: file.facts.filter((f) => Date.parse(f.at) <= quotedAt) });
  const listed = Math.max(0, jobsNamed(file).length - then.length);
  return listed + (file.requoteChange?.added.length ?? 0);
}

export function leadCaseOf(
  file: CaseFile,
  turn: Turn,
  party: Party,
  opts: { now: Date; jobId: string | null; humanHoldsThread?: boolean; callFirst?: boolean | undefined },
): LeadCase {
  const { messages, byTurn } = leadThreadOf(file);
  const channel = channelOf(turn);
  const reply: ReplyChannel = leadReplyChannel(turn.channel, party);
  const since = opts.now.getTime() - DAY_MS;
  // The first quote sent ends the scoping count; questions after it are about added work.
  const quotedAtIso = file.stageHistory.find((c) => c.to === 'quoted')?.at;
  const quotedAt0 = quotedAtIso ? Date.parse(quotedAtIso) : 0;
  const addedJobs = addedJobsSince(file, quotedAt0);
  // Only a case with work added since the quote has the added-work count; before that the case's own count stands.
  const quotedAt = addedJobs ? quotedAt0 : 0;
  return {
    caseId: file.id,
    presentation: presentationOf(file),
    writingStyle: writingStyleOf(file),
    ...(inStandardVersion(file) ? { standardVersion: true as const } : {}),
    presentationQuestion: nextPictureQuestion(file) ?? undefined,
    whosePlaceSaid: whosePlaceSaid(file),
    // A job at a home they let is not their repair as a tenant, whatever else they rent.
    ...(file.homes && !file.letHome ? { homes: file.homes } : {}),
    ...(file.letHome ? { letHome: file.letHome.address } : {}),
    ...(file.letHomeElsewhere && !file.job.location ? { workElsewhere: true as const } : {}),
    // Only to the message that proves them: a web form or a call is never told a landlord's record.
    ...(file.landlord && LANDLORD_CHANNELS.has(turn.channel) ? { landlord: file.landlord } : {}),
    ...(file.landlordDone &&
    [turn.id, ...(turn.burst ?? [])].includes(file.landlordDone.turnId) &&
    LANDLORD_CHANNELS.has(turn.channel)
      ? { landlordDone: file.landlordDone.text }
      : {}),
    ...(file.facts.some((f) => f.key === LANDLORD_PLAN_MENTIONED) ? { planMentioned: true } : {}),
    jobId: opts.jobId,
    coveredEmergencies: emergenciesCoveredByCall(
      file,
      file.turns
        .slice(file.turns.findLastIndex((item) => item.direction !== 'inbound') + 1)
        .map((item) => item.body)
        .join('\n'),
    ),
    jobType: file.job.type,
    location: file.job.location,
    requests: file.requests
      ?.filter((request) => request.turnId === turn.id && request.outcome === 'unresolved')
      .map(({ id, intent, words }) => ({ id, intent, words })),
    state: file.landlordAccount ? 'landlord' : leadStateOf(file.stage),
    thread: messages,
    channel,
    window: { open: windowOf(party, reply, opts.now).state === 'open' },
    ...(channel === 'form' ? { formReach: formReach(party) } : {}),
    identity: { proven: PROVING.has(channel) },
    workingHours: isWithinClock(opts.now, OFFICE_HOURS),
    brief: leadBriefOf(file, byTurn),
    questionsAsked: messages
      .filter((m) => m.from === 'agent' && (!quotedAt || Date.parse(m.at ?? '') > quotedAt))
      .reduce((n, m) => n + scopingQuestionsIn(m.text).length, 0),
    ...(quotedAt ? { addedWork: { jobs: addedJobs } } : {}),
    settledQuestions: settledQuestionsOf(file, byTurn),
    callOffered: party.callOffered || !!file.callOffer,
    ...callStartOf(file, byTurn),
    customerName: knownName(party.name),
    callDeclined: file.callOffer?.state === 'declined',
    ...callSituationOf(file),
    ...(opts.callFirst === undefined ? {} : { callFirst: opts.callFirst }),
    prefersText:
      party.prefersText || messages.some((m) => m.from === 'customer' && /\btext only\b/i.test(m.text)),
    // A connected call is a person spoken to (ruling 259); a voicemail is not (the captain, 26 Oct 2026).
    spokeToPerson: party.alreadyRung || file.turns.some((t) => t.kind === 'call_transcript' && !t.voicemail),
    quote: file.job.quoteRef
      ? {
          ref: file.job.quoteRef,
          status:
            file.stage === 'quoted'
              ? 'sent'
              : file.stage === 'accepted' || file.stage === 'booked' || file.stage === 'done'
                ? 'accepted'
                : 'draft',
        }
      : null,
    repliesToday: file.sends.filter((s) => Date.parse(s.at) >= since).length,
    humanHoldsThread: opts.humanHoldsThread ?? false,
    benMarkedScoped: !!file.benMarkedScoped,
  };
}

/**
 * Write the agent's brief back on the record: one fact per field, with its source turn and
 * confidence. Among the lead facts from `since` (where the turn's facts begin; this call's own
 * by default), only the last accepted value and evidence for each key are kept. The questions the
 * agent marked settled go on the ask ledger.
 */
export function recordLeadBrief(
  file: CaseFile,
  brief: {
    category: string | null;
    fields: Record<string, BriefField>;
    notes?: Record<string, BriefField>;
    settledQuestions?: string[];
    unknownsLetGo?: string[];
  },
  thread: LeadMessage[],
  turnIdOf: (n: number) => string | null,
  deps: CaseFileDeps,
  since = file.facts.length,
): string[] {
  const refused: string[] = [];
  const rememberCompletion = () => {
    if (file.briefCompletedAt) return;
    const byTurn = new Map(thread.map((message) => [turnIdOf(message.n) ?? '', message.n]));
    const snapshot = leadBriefOf(file, byTurn);
    questionAfterPostcode({ brief: snapshot, thread, settledQuestions: [] });
    if (snapshot.completedAt !== undefined)
      file.briefCompletedAt = turnIdOf(snapshot.completedAt) ?? undefined;
  };
  rememberCompletion();
  const category =
    brief.category ?? customerVisibleFacts(file).findLast((f) => f.key === 'category')?.value ?? null;
  const keepJobHistory =
    listedJobs(GATE_TAXONOMY, category, brief.fields.job_type?.value).length > 0 ||
    file.facts.some((f) => f.key === 'job_type' && listedJobs(GATE_TAXONOMY, category, f.value).length > 0) ||
    GATE_TAXONOMY.categories.some(
      (c) =>
        c.scopeEachJob &&
        (c.id === brief.category || file.facts.some((f) => f.key === 'category' && f.value === c.id)),
    );
  for (const id of brief.settledQuestions ?? []) {
    const question = RE_QUESTION_ID.exec(id);
    const turnId = question ? turnIdOf(Number(question[1])) : null;
    if (turnId) answered(file, `question:${turnId}:${question![2]}`, deps);
    else refused.push(`${id}: not a question on the thread`);
  }
  const put = (key: string, value: string, evidence: number | null, confidence: number) => {
    const turnId = evidence !== null ? turnIdOf(evidence) : null;
    if (!turnId) return refused.push(`${key}: message ${evidence ?? '?'} is not on the thread`);
    const reopened = file.gateReopen;
    const fieldKey = key === 'location' ? 'postcode' : key.replace(/^brief_note:/, '');
    // A field let go as not known once nothing more may be asked (`reopenUnaskable`) cites the
    // customer's latest message, which can come before the reopen.
    const letGo = value === NOT_KNOWN && !!brief.unknownsLetGo?.includes(fieldKey);
    if (
      reopened?.fields.some((field) => field.key === fieldKey) &&
      !OPEN_FIELD_VALUES.includes(value) &&
      !letGo &&
      !thread.some(
        (m) => m.n === evidence && m.n > reopened.atMessage && ['customer', 'call', 'ben'].includes(m.from),
      )
    )
      return refused.push(`${key}: a reopened field needs evidence after the reopen`);
    if (key === 'service_address' || key === 'customer_timeframe') {
      try {
        const contract = key === 'service_address' ? PostalAddress : CustomerTimeframe;
        const parsed = contract.safeParse(JSON.parse(value));
        if (!parsed.success) {
          return refused.push(`${key}: invalid structured fact`);
        }
        value = JSON.stringify(parsed.data);
      } catch {
        return refused.push(`${key}: invalid structured fact`);
      }
    }
    const kept = recordFact(
      file,
      { key, value, source: { kind: 'thread', turnId }, by: LEAD_FACT_BY, confidence },
      deps,
    );
    if (!kept.ok) refused.push(`${key}: ${kept.reason}`);
    else
      for (let i = file.facts.length - 2; i >= since; i--)
        if (
          (key !== 'job_type' || !keepJobHistory) &&
          file.facts[i]!.key === key &&
          file.facts[i]!.by === LEAD_FACT_BY
        )
          file.facts.splice(i, 1);
    return 0;
  };
  if (brief.fields.job_type) {
    const field = brief.fields.job_type;
    put('job_type', String(field.value), field.evidence, field.confidence);
  }
  for (const [key, field] of Object.entries(brief.fields).filter(([key]) => key !== 'job_type'))
    put(key === 'postcode' ? 'location' : key, String(field.value), field.evidence, field.confidence);
  for (const [key, note] of Object.entries(brief.notes ?? {})) {
    put(
      ['service_address', 'customer_timeframe'].includes(key) ? key : `brief_note:${key}`,
      ['detail', 'service_address', 'customer_timeframe'].includes(key)
        ? String(note.value)
        : JSON.stringify(note.value),
      note.evidence,
      note.confidence,
    );
  }
  const lastCustomer = [...thread]
    .reverse()
    .find((m) => m.from === 'customer' || m.from === 'call' || m.from === 'ben');
  if (brief.category && lastCustomer) put('category', brief.category, lastCustomer.n, 1);
  rememberCompletion();
  return refused;
}

function callSituationOf(file: CaseFile): { callSituation?: string } {
  const situation = callSituation(file);
  return situation.kind === 'none' ? {} : { callSituation: callSituationWords(situation) };
}

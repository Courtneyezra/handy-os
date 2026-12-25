/**
 * Completed Ben calls hand their confirmed facts to scoping once, after the fit and approved
 * acknowledgement. An answered call that is not clear still gets the generic request that claims no
 * agreement (rulings 158, 173), unless it is not a fit, a complaint, about a booked job, a sale, or
 * a person has it, and a call Ben placed only while its case is still being scoped; only a clear call
 * is handed to scoping. The facts an unclear call
 * evidences go on the brief unconfirmed, so the chat does not ask them again (answer 186).
 *
 * An answered inbound call that has no transcript (recording off, or none in `TRANSCRIPT_WAIT_MS`)
 * gets the generic request too, with nothing read from the call, while its case is still being
 * scoped, only one case could be the one they rang about and nothing has come from them since. A
 * transcript that lands afterwards is read as any other, and the gate's one key per call stops a
 * second message.
 *
 * A call about quoted work that asks for a change to it is settled first, and gets no follow-up
 * (./call-change.ts).
 *
 * The follow-up asks for media only on strict criteria (`videoAskFits`): Ben asked for it on the
 * call, or the job is still being scoped with nothing from the customer that shows it and no ask
 * made yet. Otherwise the AI writes the follow-up from the whole transcript and the case, fitting the
 * kind of call (a quote, anything else): its own words inside the customer's WhatsApp window, the
 * approved template for that kind outside it. With nothing to say, or no approved template, nothing
 * is sent and nobody gets a card.
 *
 * A follow-up that goes starts the lead agent's nudge schedule, as a written ask does.
 *
 * No card for a call the desk can follow up (the captain, 5 Dec 2026). An unclear call, one whose
 * words could not be read included, gets the generic request and the desk carries on in the chat.
 * Ben has `call_fit_uncertain` only when the request could not reach them: it was refused or they
 * opted out, nobody at the desk has written since and nor have they. A call the request does not
 * suit raises nothing here, and an escalation has the router's card. A call that is not a fit is a
 * line in Activity (`call_not_fit`, a note). A voicemail's follow-up is the missed-call text, and
 * its card is the missed call's (@handy-os/comms `checkMissedCall`).
 */
import { randomUUID } from 'node:crypto';
import {
  emergencyNote,
  mediaDeclined,
  mediaReceived,
  readCompletedCall,
  writePostCallFollowup,
  type ModelClient,
} from '@handy-os/agents';
import {
  callFile,
  confirmedBenFacts,
  storedCallFile,
  conversationControl,
  customerWhatsappWindowOpen,
  liveJobsOf,
  resolveApprovedTemplate,
  sendMessage,
  type Providers,
} from '@handy-os/comms';
import {
  APPROVED_TEMPLATES,
  PROPOSED_TEMPLATES,
  VIDEO_REQUEST_JOB_TEMPLATE,
  POST_CALL_QUOTE_TEMPLATE,
  POST_CALL_GENERAL_TEMPLATE,
  POST_CALL_BENS_ASK_TEMPLATE,
  greetingFirstName,
  knownName,
  systemActor,
  type BenCallFacts,
} from '@handy-os/contracts';
import {
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
  notLandlordJoin,
} from '@handy-os/db';
import {
  factFor,
  answered,
  ask,
  askedUnanswered,
  everAsked,
  regulatedMatch,
  fullPostcodeIn,
  landPersonMessage,
  noteScopingBegun,
  loadCaseFile,
  openWorkFilesOf,
  raiseException,
  resolveException,
  SAFETY_LINES,
  noteOnItem,
  recordFact,
  recordRun,
  saveCaseFile,
  setStage,
  withoutDashPunctuation,
  type CaseFile,
  type ModelCallRecord,
} from '@handy-os/desk';
import { confirmPartyName, optOutBarring } from '@handy-os/identity';
import { and, desc, eq, gt, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { forBen, noteEmergency, selectedCallJob } from './call-case-routing';
import { settleCallChange } from './call-change';
import { recordedRouting } from './case-routing';
import { raiseRouterCard } from './call-case-routing';
import type { ClaimGuard } from './claim';
import { contactInputGuard, StaleDeskInputError } from './desk-currentness';
import type { IntakeOutcome } from './desk-intake';

const ACTOR = systemActor('call_bridge');
const LEASE_MS = 5 * 60_000;
/**
 * How long after an answered call ends its transcript is waited for. It covers the recording job's
 * first retries (apps/worker/src/queue.ts); a later transcript is still read.
 */
export const TRANSCRIPT_WAIT_MS = 15 * 60_000;
const keyFor = (id: string) => `call_record:${id}:post_call_decided`;
/** What the router read a call as that the generic request is never sent after (ruling 158's exclusions). */
const NO_GENERIC_INTENTS: ReadonlySet<string> = new Set([
  'complaint',
  'booked_job',
  'post_job',
  'supplier_or_spam',
  'handyman_ops',
  'recruitment',
]);

/** Whether the customer has written on the conversation since `at`. */
async function wroteSince(scope: BusinessScope, conversationId: string, at: Date): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: schema.turns.id })
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.conversationId, conversationId),
        eq(schema.turns.direction, 'inbound'),
        ne(schema.turns.channel, 'call'),
        notLandlordJoin,
        gt(schema.turns.occurredAt, at),
      ),
    )
    .limit(1);
  return !!row;
}

/** The first name a message greets, or nothing when the record has none. */
export function greetingName(name: string): string {
  return greetingFirstName(name) ?? '';
}

const DETERMINER =
  /^(?:a|an|the|your|our|some|any|this|that|these|those|both|all|\d+|one|two|three|four|five|six)\b/i;
const GERUNDS: Readonly<Record<string, string>> = {
  fix: 'fixing',
  repair: 'repairing',
  replace: 'replacing',
  install: 'installing',
  fit: 'fitting',
  hang: 'hanging',
  put: 'putting',
  mount: 'mounting',
  assemble: 'assembling',
  build: 'building',
  paint: 'painting',
  remove: 'removing',
  reseal: 'resealing',
  seal: 'sealing',
  change: 'changing',
  unblock: 'unblocking',
  tile: 'tiling',
  lay: 'laying',
  move: 'moving',
  adjust: 'adjusting',
  service: 'servicing',
  clean: 'cleaning',
  hire: 'hiring',
};

/**
 * The job as it reads after "about" or "a video of" (the captain, 26 Oct 2026: "about your leaking
 * kitchen tap"): their own thing is "your", an action is said as one ("fixing a door" from "fix a
 * door"), and an unknown job is "the job".
 */
export function jobPhrase(job: string): string {
  const words = job.trim().replace(/\s+/g, ' ');
  if (!words || words === 'Unknown') return 'the job';
  if (/^my\b/i.test(words)) return words.replace(/^my\b/i, 'your');
  if (DETERMINER.test(words)) return words;
  const [first, ...rest] = words.split(' ');
  const gerund = GERUNDS[first!.toLowerCase()];
  if (gerund) return [gerund, ...rest].join(' ');
  return `your ${words}`;
}

/**
 * The job as a short title for the video ask that carries it ("TV mounting", "bath panel"): the
 * call's scoped job without "my" or "the", or null when the call did not name one.
 */
export function jobTitle(job: string): string | null {
  const words = job
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:my|your|our|the|a|an)\s+/i, '')
    .replace(/[.!?]+$/, '');
  if (!words || words === 'Unknown' || words.split(' ').length > 6) return null;
  // "Leaking tap" reads as "leaking tap"; an initialism ("TV mounting") keeps its capitals.
  return /^[A-Z][a-z]/.test(words) ? words.charAt(0).toLowerCase() + words.slice(1) : words;
}

/**
 * The follow-up that carries the media Ben asked for on the call, or null when he asked for none.
 * Only his affirmative request can justify copy saying it was discussed.
 */
function benAskedPurpose(transcript: string): string | null {
  const requests = transcript
    .split('\n')
    .filter((line) => /^\s*\[?(?:Ben|Handyman)\]?:/i.test(line))
    .flatMap((line) => line.replace(/^[^:]+:\s*/, '').split(/[.!?]/))
    .filter(
      (sentence) =>
        /^\s*(?:please\s+|(?:can|could|would|will) you\s+(?:please\s+)?|(?:I|we) (?:need|ask|would like) you to\s+)?(?:send|share|show|take)\b/i.test(
          sentence,
        ) &&
        !/\b(?:send|share|show)\s+(?:you|him|her|them)\b|\b(?:to|with|for) (?:you|him|her|them|the customer)\b/i.test(
          sentence,
        ) &&
        !/\b(?:no|not|never|without|\w+n['’]t)\b/i.test(sentence),
    );
  if (requests.some((sentence) => /\bvideos?\b/i.test(sentence))) return '1_contact_generic';
  if (requests.some((sentence) => /\b(?:photos?|pictures?|pics?)\b/i.test(sentence)))
    return 'post_call_followup_v1';
  return null;
}

/**
 * Whether a follow-up Ben did not ask for on the call may ask for a video (rulings 154, 265 and
 * 282; the captain, 6 Dec 2026: "Asking for a video messages are not generic and need to have
 * strict critera on when"): only while the job is still being scoped, nothing they have sent
 * shows it, they have not turned it down and the desk has not asked already. A case that fails
 * any of these already has a written thread with us, which is what ruling 158's message after
 * every answered call is for, so nothing is sent.
 */
export function videoAskFits(file: CaseFile): boolean {
  return (
    (file.stage === 'first_contact' || file.stage === 'scoping') &&
    !mediaReceived(file) &&
    !mediaDeclined(file) &&
    !everAsked(file, 'media')
  );
}

/**
 * What Ben asked for on a call he did not confirm the job on, in words that claim the conversation
 * and nothing more: no price and no promise that we take the job (rule C9). Inside the customer's
 * WhatsApp window these go as free text; outside it `post_call_bens_ask_v1` does, once approved.
 */
function bensAskWords(kind: 'photos' | 'video', name: string, job: string): string {
  const first = greetingName(name);
  const hi = first ? `Hi ${first}, ` : 'Hi, ';
  return `${hi}good to speak just now about ${jobPhrase(job)}. Whenever you can, send us the ${kind} we talked about and we will take a look.`;
}

/** The post-call follow-up in Ben's own words, keeping each template's meaning (rulings 89, 154, 173). */
function followupWords(purpose: string, name: string, job: string): string {
  const first = greetingName(name);
  const hi = first ? `Hi ${first}, ` : 'Hi, ';
  // A call that named the job: the ask carries it and says why (the founder, 26 Nov 2026).
  const title = jobTitle(job);
  if (purpose === VIDEO_REQUEST_JOB_TEMPLATE && title)
    return `${hi}thanks for the call just now about ${jobPhrase(job)}. So we can price it without a visit, could you send us a quick video of it? Talk us through what needs doing as you film.`;
  if (purpose === '1_contact_generic')
    return `${hi}good to speak just now. As we said, could you send us a quick video of ${jobPhrase(job)}? It helps us see exactly what's needed to price it.`;
  if (purpose === 'post_call_followup_v1')
    return `${hi}good to speak just now about ${jobPhrase(job)}. Whenever you get a chance, send us the photos we talked about and we'll get your price over.`;
  return `${hi}thanks for getting in touch. If you can send us a quick video of the job, showing the area and what needs doing, we'll get it priced up.`;
}

export async function handleCallTurn(
  db: Database,
  context: BusinessContext,
  turnId: string,
  deps: { client: ModelClient; providers: Providers; now: () => Date; claim?: ClaimGuard },
): Promise<IntakeOutcome | null> {
  const prepared = await withBusiness(db, context, async (scope) => {
    await deps.claim?.assertCurrent(scope);
    const [turn] = await scope.tx
      .select()
      .from(schema.turns)
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
    if (!turn || turn.channel !== 'call' || turn.direction !== 'inbound') return null;
    const [bridge] = await scope.tx
      .select()
      .from(schema.bridgeCalls)
      .where(and(eq(schema.bridgeCalls.businessId, scope.businessId), eq(schema.bridgeCalls.turnId, turnId)));
    if (!bridge || bridge.contractorPartyId || !bridge.customerPartyId || !bridge.conversationId) return null;
    const nothing = { outcome: 'skipped' as const, reason: 'call' as const };
    let wordless = false;
    if (bridge.direction === 'inbound' && !turn.body.trim()) {
      const existing = await storedCallFile(scope, bridge);
      if (!existing || !confirmedBenFacts(existing, bridge.id)) {
        if (bridge.status !== 'completed' || bridge.redactedAt || turn.redactedAt) return nothing;
        // A recorded call reads `untranscribed` from the moment it ends, whether or not its words
        // are still coming: only time tells the two apart.
        const until = new Date((bridge.endedAt ?? bridge.occurredAt).getTime() + TRANSCRIPT_WAIT_MS);
        if (bridge.recording && deps.now() < until) return { outcome: 'waiting' as const, until };
        // With nothing said, several open cases cannot be told apart, and a new one must not be made.
        if (!existing && !bridge.jobId && (await openWorkFilesOf(scope, bridge.customerPartyId)).length > 1)
          return nothing;
        wordless = true;
      }
    }
    // The case router has read an inbound call already (call-case-routing.ts): its decision stands.
    const routed = bridge.direction === 'inbound' ? await recordedRouting(scope, turnId) : null;
    if (routed?.prefiltered || routed?.attachment === 'none')
      return { outcome: 'skipped' as const, reason: 'prefiltered' as const };
    const selected = routed?.attachment === 'ambiguous' && (await selectedCallJob(scope, turnId, turn.jobId));
    if (routed?.attachment === 'ambiguous' && !selected)
      return { outcome: 'skipped' as const, reason: 'call' as const };
    const held = await callFile(
      scope,
      bridge,
      routed
        ? {
            fresh: selected ? false : routed.attachment === 'new' || !routed.caseId,
          }
        : undefined,
    );
    // Null hands the turn back to the intake, which a call with no words is not given.
    if (!held) return wordless ? nothing : null;
    if (held.file.turns.find((t) => t.id === turnId)?.handledBy?.startsWith('post-call:'))
      return { outcome: 'skipped' as const, reason: 'already_handled' as const };
    const manual = confirmedBenFacts(held, bridge.id);
    const voicemail = bridge.direction === 'inbound' && bridge.status === 'missed';
    if (
      (!voicemail && bridge.status !== 'completed') ||
      (!turn.body.trim() && !manual && !wordless) ||
      // Past scoping, a request for a video of the job would be about work already priced or booked.
      (wordless && held.file.stage !== 'first_contact' && held.file.stage !== 'scoping')
    ) {
      await saveCaseFile(scope, held, { by: ACTOR, now: deps.now() });
      return nothing;
    }
    const wait = held.file.waits?.find((w) => w.partyId === held.partyId);
    if (wait?.handedAt && Date.parse(wait.handedAt) + LEASE_MS > deps.now().getTime())
      return { outcome: 'waiting' as const, until: new Date(Date.parse(wait.handedAt) + LEASE_MS) };
    if (wait && wait.channel !== 'call')
      return { outcome: 'waiting' as const, until: new Date(deps.now().getTime() + 1000) };
    const holder = randomUUID();
    held.file.waits = (held.file.waits ?? []).filter((w) => w !== wait);
    held.file.waits.push({
      partyId: held.partyId,
      channel: 'call',
      turnIds: [turnId],
      dueAt: deps.now().toISOString(),
      holder,
      handedAt: deps.now().toISOString(),
    });
    const saved = await saveCaseFile(scope, held, { by: ACTOR, now: deps.now() });
    const [input] = await scope.tx
      .select({ seq: schema.events.seq })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.subjectId, turnId),
          eq(schema.events.type, 'turn.recorded'),
        ),
      );
    const [control] = input
      ? await scope.tx
          .select({ id: schema.events.id })
          .from(schema.events)
          .where(
            and(
              eq(schema.events.businessId, scope.businessId),
              eq(schema.events.subjectId, saved.conversationId),
              eq(schema.events.type, 'conversation.control_changed'),
              or(
                lte(schema.events.seq, input.seq),
                and(
                  eq(schema.events.actor, systemActor('desk_intake')),
                  sql`${schema.events.payload}->>'from' = 'handyman'`,
                  sql`${schema.events.payload}->>'to' = 'desk'`,
                ),
              ),
            ),
          )
          .orderBy(desc(schema.events.seq))
          .limit(1)
      : [];
    return {
      held: saved,
      turn,
      seen: turnId,
      contactRevision: control?.id ?? 'contact.initial',
      bridge,
      holder,
      transcript: turn.body,
      manual,
      voicemail,
      wordless,
      routed,
    };
  });
  if (!prepared) return null;
  if (prepared.outcome) return prepared;
  let { held } = prepared;
  const { bridge, holder } = prepared;
  const runId = `post-call:${bridge.id}`;
  // Ben may already own the conversation; a takeover during the read changes its revision.
  const assertCurrent = contactInputGuard(
    deps.claim ?? { assertCurrent: async () => {} },
    {
      partyId: held.partyId,
      conversationId: held.conversationId,
      jobId: held.jobId,
      seen: [prepared.seen],
      contactRevision: prepared.contactRevision,
    },
    true,
  );
  try {
    // Before the input guard: a message sent since the call does not settle what the call asked for.
    const change =
      held.jobId && prepared.transcript.trim()
        ? await settleCallChange(
            db,
            context,
            {
              turn: prepared.turn,
              caseFileId: held.file.id,
              partyId: held.partyId,
              jobId: held.jobId,
              runId,
              holder,
            },
            deps,
          )
        : null;
    if (change?.settled) return { outcome: 'skipped', reason: 'call' };
    await withBusiness(db, context, assertCurrent);
    const cached = factFor(held.file, keyFor(bridge.id));
    let facts: BenCallFacts | null =
      prepared.manual ?? (cached ? (JSON.parse(cached.value) as BenCallFacts) : null);
    const calls: ModelCallRecord[] = change?.calls ?? [];
    if (!facts && !prepared.wordless) {
      const read = await readCompletedCall(deps.client, prepared.transcript);
      facts = read.facts;
      calls.push(...read.calls);
    }
    const clear =
      facts?.fit === 'clear' &&
      !!fullPostcodeIn(facts.postcode) &&
      !!knownName(facts.name) &&
      facts.job !== 'Unknown' &&
      !regulatedMatch(facts.job);
    // Save the reading before the send: a crash after acknowledgement reuses these facts and the same gate key.
    if (!cached && facts) {
      const recorded = recordFact(
        held.file,
        {
          key: keyFor(bridge.id),
          value: JSON.stringify(facts),
          source: { kind: 'customer_record', customerId: held.partyId, field: `call:${bridge.id}` },
          by: ACTOR,
        },
        { now: deps.now },
      );
      if (!recorded.ok) throw new Error(recorded.reason);
    }
    // The time they asked to be rung stays a note for whoever rings next, on the case and on any
    // call-back item Ben holds. No message carries it and no call is booked from it (rule C3).
    if (facts?.ringAt && factFor(held.file, 'call_back_time')?.value !== facts.ringAt) {
      const noted = recordFact(
        held.file,
        {
          key: 'call_back_time',
          value: facts.ringAt,
          source: { kind: 'customer_record', customerId: held.partyId, field: `call:${bridge.id}` },
          by: ACTOR,
        },
        { now: deps.now },
      );
      if (!noted.ok) throw new Error(noted.reason);
      for (const item of held.file.held.filter((i) => i.exception === 'callback'))
        noteOnItem(held.file, item.id, { note: `Asked on the call to be rung ${facts.ringAt}` });
    }
    const unscoped = held.file.stage === 'first_contact' || held.file.stage === 'scoping';
    // Ruling 158: a call that is not clear still gets the generic request, unless it is not a fit or
    // the router read it as something the request does not suit. A call Ben placed, or one nothing
    // could be read from, may be about work already priced, so only a case still being scoped is asked.
    // A complaint or legal call Ben answered gets no automatic message: it goes to him on a card. A call
    // that reports a danger gets the safety line instead of the generic request.
    // An urgent one is answered as any other (ruling 284), and a low reading is never Ben's alone.
    const toBen = forBen(prepared.routed?.escalations ?? []).length > 0;
    const danger = prepared.routed?.danger;
    const generic =
      !clear &&
      !prepared.voicemail &&
      facts?.fit !== 'not_fit' &&
      ((bridge.direction === 'inbound' && (prepared.wordless || !!facts)) || unscoped) &&
      !toBen &&
      !danger &&
      !NO_GENERIC_INTENTS.has(prepared.routed?.intent ?? '');
    // For an unclear answered call, what the call evidences goes
    // on the brief unconfirmed, so a reply before Ben confirms is not asked it again. Only a clear
    // reading or Ben's confirmation confirms it (answer 186), and a fact the file holds stands.
    const noted = generic && !!facts && !regulatedMatch(facts.job);
    if ((clear || prepared.voicemail || noted) && facts) {
      for (const [key, value] of [
        ['customer_name', facts.name],
        ['location', fullPostcodeIn(facts.postcode)!],
        ['job_type', facts.job],
      ] as const) {
        if (!value || value === 'Unknown' || (key === 'customer_name' && !knownName(value))) continue;
        const latest = factFor(held.file, key);
        if (noted && latest) continue;
        if (
          latest?.value === value &&
          latest.source.kind === 'thread' &&
          latest.source.turnId === turnId &&
          latest.source.callConfirmed
        )
          continue;
        const recorded = recordFact(
          held.file,
          {
            key,
            value,
            source: {
              kind: 'thread',
              turnId,
              ...(clear && !prepared.voicemail ? { callConfirmed: true as const } : {}),
            },
            by: ACTOR,
          },
          { now: deps.now },
        );
        if (!recorded.ok) throw new Error(recorded.reason);
      }
      if (!noted) {
        const named = knownName(facts.name);
        if (named && !knownName(held.file.parties[0]!.name)) held.file.parties[0]!.name = named;
        if (facts.job !== 'Unknown') answered(held.file, 'job', { now: deps.now });
        if (fullPostcodeIn(facts.postcode)) answered(held.file, 'postcode', { now: deps.now });
      }
    }
    if (calls.length)
      recordRun(held.file, {
        runId,
        turnId,
        kind: 'turn',
        decision: clear ? 'send' : 'hold',
        calls,
        tools: [],
        summary: 'Completed call fit check',
        failures: [],
      });
    held = await withBusiness(db, context, async (scope) => {
      await assertCurrent(scope);
      if (clear && facts)
        await confirmPartyName(scope, {
          partyId: held.partyId,
          name: facts.name,
          by: ACTOR,
          idempotencyKey: `call-name:${bridge.id}:${held.revision}`,
          keepKnown: true,
        });
      // The name on the party is the one they typed when they typed one: the file and every greeting follow it.
      const [party] = await scope.tx
        .select({ name: schema.parties.displayName })
        .from(schema.parties)
        .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, held.partyId)));
      const recorded = knownName(party?.name);
      if (recorded) held.file.parties[0]!.name = recorded;
      return saveCaseFile(scope, held, { by: ACTOR, runId, now: deps.now() });
    });
    // The generic request is the system's own next step: its card is decided once the send is known.
    if (toBen || danger || (!generic && (!facts || (!clear && !prepared.voicemail)))) {
      // The safety line goes as text does, inside the customer's open WhatsApp window and unless a
      // person has the conversation or they stopped: a call opens no window, so with it shut the
      // note for Ben, which says so, is the only word.
      let delivered = false;
      if (danger) {
        const freeform = await withBusiness(db, context, (scope) =>
          customerWhatsappWindowOpen(scope, held.partyId, deps.now()),
        );
        const control = await withBusiness(db, context, (scope) =>
          conversationControl(scope, held.conversationId),
        );
        const barred = await withBusiness(
          db,
          context,
          async (scope) => !!(await optOutBarring(scope, held.partyId, 'service_reply')),
        );
        if (freeform && control.control !== 'human' && !barred) {
          const sent = await sendMessage(
            db,
            context,
            {
              sender: 'system.call_bridge',
              preparedThrough: turnId,
              approver: ACTOR,
              toPartyId: held.partyId,
              body: SAFETY_LINES[danger],
              channel: 'whatsapp' as const,
              postCallFollowup: true,
              idempotencyKey: `${runId}:safety`,
              ...(held.jobId ? { jobId: held.jobId } : {}),
            },
            { providers: deps.providers, now: deps.now },
          );
          if (sent.outcome === 'pending' || sent.outcome === 'unknown' || sent.outcome === 'failed')
            throw new Error('post-call safety line not confirmed');
          delivered = sent.outcome === 'sent';
        }
      }
      await withBusiness(db, context, async (scope) => {
        await assertCurrent(scope);
        if (toBen)
          await raiseRouterCard(
            scope,
            { id: turnId, conversationId: held.conversationId },
            held.jobId,
            deps.now(),
          );
        if (facts?.fit === 'not_fit' && !prepared.voicemail)
          await raiseException(scope, {
            kind: 'held',
            reason: 'call_not_fit',
            context: {},
            key: `call_fit:${bridge.id}`,
            jobId: held.jobId,
            conversationId: held.conversationId,
            by: ACTOR,
            at: deps.now(),
          });
        held.file.waits = held.file.waits?.filter((w) => w.holder !== holder);
        held = await saveCaseFile(scope, held, { by: ACTOR, now: deps.now() });
        if (danger)
          await noteEmergency(scope, {
            partyId: held.partyId,
            conversationId: held.conversationId,
            turnId,
            words: delivered
              ? emergencyNote(danger, ' on a call: the safety line went to the customer')
              : emergencyNote(danger, ' on a call: no message could reach the customer, ring them'),
            by: ACTOR,
            at: deps.now(),
          });
      });
      return { outcome: 'skipped', reason: 'call' };
    }
    const control = await withBusiness(db, context, (scope) =>
      conversationControl(scope, held.conversationId),
    );
    const humanFollowedUp = await withBusiness(db, context, async (scope) => {
      await deps.claim?.assertCurrent(scope);
      const rows = await scope.tx
        .select({ id: schema.turns.id })
        .from(schema.turns)
        .innerJoin(
          schema.events,
          and(
            eq(schema.events.businessId, schema.turns.businessId),
            eq(schema.events.subjectId, schema.turns.id),
          ),
        )
        .where(
          and(
            eq(schema.turns.businessId, scope.businessId),
            eq(schema.turns.conversationId, held.conversationId),
            eq(schema.turns.direction, 'outbound'),
            inArray(schema.turns.status, ['sent', 'delivered']),
            gt(schema.turns.occurredAt, bridge.endedAt ?? bridge.occurredAt),
            eq(schema.events.type, 'turn.recorded'),
            sql`${schema.events.payload}->>'sender' = 'desk.human_reply'`,
          ),
        );
      return rows.length > 0;
    });
    const missedFollowUp = prepared.voicemail && !!bridge.missedTextTurnId;
    const stopped = await withBusiness(
      db,
      context,
      async (scope) => !!(await optOutBarring(scope, held.partyId, 'service_reply')),
    );
    const benAsks = prepared.voicemail ? null : benAskedPurpose(prepared.transcript);
    const benAsked = generic ? null : benAsks;
    // An unclear call where Ben still asked for photos or a video gets his ask, not a claim we
    // can take the job (rule C9).
    const ownAsk = generic && benAsks ? (benAsks === '1_contact_generic' ? 'video' : 'photos') : null;
    // The approved `video_request` asks for evidence without claiming a discussion that is absent.
    const basePurpose = benAsked ?? 'video_request';
    // What the message may say of them: the call's reading, or with no words only the name on record.
    const recordedName = knownName(held.file.parties[0]!.name);
    const about = facts
      ? { ...facts, name: recordedName ?? facts.name }
      : { name: recordedName ?? '', job: 'Unknown' };
    const first = greetingName(about.name);
    // Inside the customer's WhatsApp window the follow-up is Ben's own words; with it shut, the
    // approved template (the captain, 23 Oct 2026). A call does not open the window.
    const freeform = await withBusiness(db, context, (scope) =>
      customerWhatsappWindowOpen(scope, held.partyId, deps.now()),
    );
    const ownResolved =
      !!ownAsk &&
      !freeform &&
      !!(
        await withBusiness(db, context, (scope) =>
          resolveApprovedTemplate(
            scope,
            { id: POST_CALL_BENS_ASK_TEMPLATE, variables: { '1': first, '2': jobPhrase(about.job) } },
            held.partyId,
          ),
        )
      )?.template;
    // Outside the window, with his template not yet approved, the approved lines promise a price:
    // the generic request goes as it did before.
    const ownSends = !!ownAsk && (freeform || ownResolved);
    // Nothing goes when Ben asked for nothing and a video ask does not fit: the call stays on the
    // case for the desk, with no card, since Ben was on it.
    const unasked = !benAsked && !ownSends && !videoAskFits(held.file);
    // The generic video ask after a call that named the job carries it (the founder, 26 Nov 2026):
    // in our own words inside the window, and outside it only once Meta has approved the template
    // and the business configured it; until then the approved `video_request` goes as before.
    const writing =
      unasked && !prepared.voicemail && !stopped && !humanFollowedUp && !!prepared.transcript.trim()
        ? await writePostCallFollowup(deps.client, {
            transcript: prepared.transcript,
            name: first,
            stage: held.file.stage,
            job: about.job,
            thread: held.file.turns
              .filter((turn) => turn.channel !== 'call')
              .slice(-8)
              .map((turn) => `${turn.direction}: ${turn.body}`),
          })
        : null;
    const writtenId = writing?.text
      ? writing.kind === 'quote'
        ? POST_CALL_QUOTE_TEMPLATE
        : POST_CALL_GENERAL_TEMPLATE
      : null;
    // Outside the window only an approved template goes, and a proposed one only once configured.
    const writtenSends =
      !!writtenId &&
      (freeform ||
        !!(
          await withBusiness(db, context, (scope) =>
            resolveApprovedTemplate(
              scope,
              { id: writtenId, variables: { '1': first, '2': jobPhrase(about.job) } },
              held.partyId,
            ),
          )
        )?.template);
    const quiet = unasked && !writtenSends;
    const title =
      !unasked && !ownSends && basePurpose === 'video_request' && !regulatedMatch(about.job)
        ? jobTitle(about.job)
        : null;
    const variant =
      title &&
      (freeform ||
        (await withBusiness(db, context, async (scope) => {
          const resolved = await resolveApprovedTemplate(
            scope,
            { id: VIDEO_REQUEST_JOB_TEMPLATE, variables: { '1': first, '2': jobPhrase(about.job) } },
            held.partyId,
          );
          return resolved?.template?.variables?.['2'] === jobPhrase(about.job);
        })));
    const templatePurpose = ownSends
      ? POST_CALL_BENS_ASK_TEMPLATE
      : writtenSends
        ? writtenId!
        : variant
          ? VIDEO_REQUEST_JOB_TEMPLATE
          : basePurpose;
    const body = ownSends
      ? freeform
        ? bensAskWords(ownAsk!, about.name, about.job)
        : PROPOSED_TEMPLATES[POST_CALL_BENS_ASK_TEMPLATE]!.body.replace('{{1}}', first || 'there').replace(
            '{{2}}',
            jobPhrase(about.job),
          )
      : writtenSends
        ? freeform
          ? withoutDashPunctuation(writing!.text)
          : PROPOSED_TEMPLATES[writtenId!]!.body.replace('{{1}}', first || 'there').replace(
              '{{2}}',
              jobPhrase(about.job),
            )
        : freeform
          ? followupWords(templatePurpose, about.name, about.job)
          : variant
            ? PROPOSED_TEMPLATES[VIDEO_REQUEST_JOB_TEMPLATE]!.body.replace('{{1}}', first || 'there').replace(
                '{{2}}',
                jobPhrase(about.job),
              )
            : APPROVED_TEMPLATES[templatePurpose]!.body.replace('{{1}}', first || 'there').replace(
                '{{2}}',
                jobPhrase(about.job),
              );
    const sent =
      control.control === 'human' || humanFollowedUp || missedFollowUp || stopped || quiet
        ? null
        : await sendMessage(
            db,
            context,
            {
              sender: 'system.call_bridge',
              preparedThrough: turnId,
              approver: ACTOR,
              toPartyId: held.partyId,
              body,
              ...(freeform
                ? { channel: 'whatsapp' as const, postCallFollowup: true }
                : {
                    template: {
                      id: templatePurpose,
                      variables: {
                        '1': first,
                        '2': jobPhrase(about.job),
                      },
                    },
                  }),
              idempotencyKey: runId,
              ...(held.jobId ? { jobId: held.jobId } : {}),
            },
            { providers: deps.providers, now: deps.now },
          );
    if (sent && (sent.outcome === 'pending' || sent.outcome === 'unknown' || sent.outcome === 'failed'))
      throw new Error('post-call acknowledgement not confirmed');
    await withBusiness(db, context, async (scope) => {
      await assertCurrent(scope);
      if (held.jobId)
        await scope.tx
          .select({ id: schema.jobs.id })
          .from(schema.jobs)
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, held.jobId)))
          .for('update');
      const [contact] = await scope.tx
        .select({ control: schema.conversations.control })
        .from(schema.conversations)
        .where(
          and(
            eq(schema.conversations.businessId, scope.businessId),
            eq(schema.conversations.id, held.conversationId),
          ),
        )
        .for('update');
      // A handyman holds only his own jobs: a call about another case is scoped beside him (WP2).
      const handymansJob =
        contact?.control === 'handyman' &&
        (!held.jobId || (await liveJobsOf(scope, held.partyId)).some((job) => job.jobId === held.jobId));
      const canScope =
        !!contact &&
        !handymansJob &&
        (sent?.outcome === 'sent' || humanFollowedUp || missedFollowUp || quiet);
      if (
        sent?.outcome === 'sent' &&
        !held.file.parties[0]!.channels.some((channel) => channel.kind === sent.channel)
      ) {
        const phone = held.file.parties[0]!.channels.find(
          (channel) => channel.kind === 'sms' || channel.kind === 'call',
        );
        if (phone)
          held.file.parties[0]!.channels.push({
            kind: sent.channel,
            address: phone.address,
            lastInboundAt: null,
          });
      }
      if (sent?.outcome === 'sent' && !held.file.turns.some((t) => t.id === sent.turnId)) {
        const landed = landPersonMessage(
          {
            file: held.file,
            partyId: held.partyId,
            approver: ACTOR,
            channel: sent.channel,
            window: { state: 'open', reason: 'approved post-call template', opensUntil: null },
            bubbles: [{ text: sent.duplicate ? sent.body : body, gapMs: 0 }],
            turnId: sent.turnId,
            sendId: runId,
          },
          { now: deps.now },
        );
        if (!landed.ok) throw new Error(landed.reason);
        if (!writtenSends && !askedUnanswered(held.file, 'media')) ask(held.file, 'media', { now: deps.now });
        const send = held.file.sends.find((s) => s.turnId === sent.turnId);
        if (send && !freeform) send.templateId = APPROVED_TEMPLATES[templatePurpose]?.id ?? templatePurpose;
      }
      if (writing?.calls.length)
        recordRun(held.file, {
          runId: `${runId}:followup`,
          turnId,
          kind: 'turn',
          decision: writtenSends ? 'send' : 'hold',
          calls: writing.calls,
          tools: [],
          summary: 'Post-call follow-up written',
          failures: [],
        });
      if (missedFollowUp && !askedUnanswered(held.file, 'media')) ask(held.file, 'media', { now: deps.now });
      // Not clear: the generic request went and the desk carries on in the chat, with no card for
      // Ben; he has one only when the request could not reach them and nothing else has been said.
      // Stopped: nothing is sent, and Ben has spoken to them. Neither is handed to scoping.
      const handOver = !generic && !stopped;
      if (generic) {
        const carriedOn =
          quiet ||
          sent?.outcome === 'sent' ||
          humanFollowedUp ||
          contact?.control === 'human' ||
          (await wroteSince(scope, held.conversationId, bridge.endedAt ?? bridge.occurredAt));
        if (carriedOn)
          await resolveException(scope, {
            key: `call_fit:${bridge.id}`,
            resolution: 'cleared',
            by: ACTOR,
            at: deps.now(),
          });
        else
          await raiseException(scope, {
            kind: 'held',
            reason: 'call_fit_uncertain',
            context: facts?.ringAt ? { ringNote: facts.ringAt } : {},
            key: `call_fit:${bridge.id}`,
            jobId: held.jobId,
            conversationId: held.conversationId,
            by: ACTOR,
            at: deps.now(),
          });
      }
      if (!handOver) held.file.waits = held.file.waits?.filter((w) => w.holder !== holder);
      else if (!canScope)
        await raiseException(scope, {
          kind: 'held',
          reason: 'post_call_follow_up_waiting',
          context: {},
          key: `post_call_follow_up:${bridge.id}`,
          jobId: held.jobId,
          conversationId: held.conversationId,
          by: ACTOR,
          at: deps.now(),
        });
      else {
        await resolveException(scope, {
          key: `call_fit:${bridge.id}`,
          resolution: 'cleared',
          by: ACTOR,
          at: deps.now(),
        });
        await resolveException(scope, {
          key: `post_call_follow_up:${bridge.id}`,
          resolution: 'cleared',
          by: ACTOR,
          at: deps.now(),
        });
        await resolveException(scope, {
          key: `call_handoff:${bridge.id}`,
          resolution: 'cleared',
          by: ACTOR,
          at: deps.now(),
        });
        setStage(
          held.file,
          'scoping',
          prepared.voicemail ? 'voicemail handed to scoping' : 'confirmed call handed to scoping',
          { now: deps.now },
        );
        held.file.turns.find((t) => t.id === turnId)!.handledBy = runId;
      }
      held.file.waits = held.file.waits?.filter((w) => w.holder !== holder);
      const saved = await saveCaseFile(scope, held, { by: ACTOR, runId, now: deps.now() });
      if (canScope && handOver) await noteScopingBegun(scope, saved, ACTOR);
      // The request waits on the customer as a written ask does.
      if (sent?.outcome === 'sent')
        await enqueueJob(
          scope,
          {
            type: 'lead.nudges.start',
            payload: { caseFileId: saved.file.id, fromTurnId: sent.turnId },
            dedupeKey: `lead.nudges.start:${sent.turnId}`,
          },
          deps.now(),
        );
    });
    return { outcome: 'skipped', reason: 'call' };
  } catch (error) {
    if (error instanceof StaleDeskInputError) {
      await withBusiness(db, context, async (scope) => {
        await deps.claim?.assertCurrent(scope);
        const current = await loadCaseFile(scope, held.file.id);
        if (current?.file.waits?.some((w) => w.holder === holder)) {
          current.file.waits = current.file.waits.filter((w) => w.holder !== holder);
          await saveCaseFile(scope, current, { by: ACTOR, now: deps.now() });
        }
      });
      return { outcome: 'skipped', reason: 'call' };
    }
    // No card yet (the founder's decision of 18 Nov 2026): the error goes back to the desk's queue,
    // which runs the turn again and, once its attempts are spent, sends the holding line, pages
    // engineering and cards Ben two hours on if the customer is still unanswered.
    await withBusiness(db, context, async (scope) => {
      await deps.claim?.assertCurrent(scope);
      const current = await loadCaseFile(scope, held.file.id);
      if (current?.file.waits?.some((w) => w.holder === holder)) {
        current.file.waits = current.file.waits.filter((w) => w.holder !== holder);
        await saveCaseFile(scope, current, { by: ACTOR, now: deps.now() });
      }
    });
    throw error;
  }
}

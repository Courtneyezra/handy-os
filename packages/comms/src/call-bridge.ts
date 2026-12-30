import {
  BEN_MISSED_YOU_TEMPLATE,
  greetingFirstName,
  HANDYMAN_MISSED_CALL_TEMPLATE,
  MISSED_CALL_TEMPLATE_V2,
  MISSED_CALL_TEMPLATE_V3,
} from '@handy-os/contracts';
import { isSpamParty } from './spam-tags';
import { customerInputSequence, hasNewerInbound } from './inbound-currentness';
/**
 * Calls through business-owned numbers; masking policy is owned by ../README.md.
 *
 * The assigned handyman's bridged calls show his masked number; Ben's show a business line. A call is
 * recorded and the transcript lands on the job. Nothing is said to anyone before a phone rings or a
 * call is joined (the founder, 23 Nov 2026): no recording notice unless the business sets one
 * (`call.recording_notice`, empty by default), and no whisper to the office.
 *
 * The rules that are settings, read from `call.*` (`loadCallSettings`): recording is on unless
 * `call.recording` is false. The office handset is `call.business_fallback_e164`, unset until
 * configured. Ben is `call.ben_e164`, falling back to that handset. `call.office_sip`, when set, is
 * rung instead of either: a softphone on the business's own Twilio SIP domain (`settings.officeLeg`
 * is the one target every office leg dials). The number the customer already called is never used as
 * that leg. The one text after a missed inbound call is Ben's line inside the WhatsApp window, else
 * the approved missed-call template; `call.customer_missed_text` is the one for a call the handyman
 * placed. `call.bridge_enabled` defaults on. The voice is `call.voice`.
 *
 * The office answering is the acceptance, on every call it takes (the founder, 23 Nov 2026): it hears
 * no whisper and presses no key. An inbound call is joined the moment the office leg answers
 * (`onOfficeAnswered`); on a call the system places for the office (a call-now, a booked callback, a
 * card's call) the customer is dialled the moment it answers (`onAssigneeAnswered`). Who is calling is
 * told by a push alert as the office leg starts ringing (`call.alert`, ./call-alert.ts), not spoken.
 * A call the system places for the office waits for Ready first: it is warned by an emergency-priority
 * heads-up and the leg is placed only when the office taps Acknowledge or Ring me now (`ringWaitingCall`,
 * ./call-ready.ts); no tap in `call.heads_up_seconds` is a miss, told to the customer at once.
 * A softphone (`call.office_sip`) has no voicemail, so its answer is a person's. An office handset
 * may have one, so a call the system places to a handset is placed with answering-machine detection
 * and only a person's answer dials the customer.
 *
 * On an inbound call the two are joined on answer, so the office handset's leg carries background
 * detection too: a voicemail's reading (`onOfficeMachine`) makes the bridge a miss, hangs the
 * greeting's leg up, and the caller gets what any miss gets. The greeting is not read as the call's
 * recording (`officeVoicemailAnswered`). The reading follows the answer, so the caller may hear the
 * greeting's start, and one that lands after the call has ended changes nothing.
 *
 * A handyman's mobile does have a voicemail. On a call he places from the app, his leg is placed with
 * answering-machine detection and only a person's answer dials the customer; he hears nothing before
 * their phone rings. On an inbound call to him he is still screened: he hears which job it is and
 * presses 1 (`onBridgeWhisper`, `onBridgeAccepted`), because detection on a dialled leg only reports
 * after the two are joined, so without the key his voicemail would take the customer.
 *
 * Who an inbound call rings: Ben until a handyman holds the job, then that handyman, and nobody else
 * if he does not take it: the call does not go on to the office (the founder, 23 Nov 2026). The caller
 * gets the missed-call text and the voicemail, he is told she rang (`customer_rang`), and the office
 * a push alert. A handyman already on another call through the system is the same miss, without his
 * phone being rung (the founder, 24 Nov 2026): she hears that he is on another call and will ring
 * her back, and nothing goes to the office but the alert. A call back within
 * `call.ringback_minutes` of the office ringing that customer rings the office first, whoever holds
 * the job. While the office is on a call (`benBusy`) a second inbound call does not ring it: the
 * caller is told the line is busy and that we will ring back, Ben has the call-back card, and the
 * office a push alert.
 *
 * The rules that are one named behaviour: a handyman-placed call is not limited to office hours. An
 * inbound call outside call hours rings nobody: the caller is told when we will ring back, asked for a
 * voicemail, and a call task is raised for the morning (the captain, 26 Oct 2026). One open bridge
 * per assigned handyman; a lost callback older than an hour (four hours once connected) is closed as
 * failed. The customer's leg is a `<Dial><Number>` from Ben's or the handyman's open leg, with
 * detection that Twilio always runs in the background on a dialled noun: a voicemail's reading
 * (`onCustomerMachine`) makes the bridge the customer's miss, so no greeting is taken for a
 * conversation. A call-now gets one attempt; any way it fails, the next free callback is booked and
 * named to the customer in one message (apps/worker/src/call-first.ts). Missed-call delivery follows
 * the policy in ../README.md through `sendMessage`. A stop covers messages only: the caller is still
 * put through, and the gate sends them no text (the captain, 26 Oct 2026). A customer who does not
 * answer a call the handyman placed is sent `call.customer_missed_text` instead; when the handyman
 * hangs up before they could answer, nothing is sent. The inbound assignee must be the live lead from
 * an accepted offer on the same customer party's open job. Different eligible contractors go to Ben.
 * A withheld caller is a party of their own with no address, so the call and any voicemail land
 * somewhere Ben sees them; they cannot be texted. No phone number is ever spoken.
 *
 * A call is a conversation only once it has lasted (`call.min_talk_seconds`, 20 by default): the call
 * cards on its conversation close when the call completes having lasted that long, never at the
 * moment of pick-up (`closeTalkedCallCards`).
 *
 * A call Ben dials himself from the office softphone (`beginOfficeDial`, the founder, 20 Nov 2026) is
 * the same kind of call as one he places from a card, entered at the point his leg is already up: the
 * customer is dialled from the business's main number, recorded, and the call ends through the same
 * paths. A number nobody on record holds is connected and recorded on a party of its own, as an
 * unknown caller's inbound call is, and is never texted. A colleague's number (staff, a handyman) is
 * connected and logged as a call, with no recording and no conversation.
 */
import { randomUUID } from 'node:crypto';
import {
  callHoursReopen,
  callTaskDue,
  outOfCallHours,
  raiseCallTask,
  scheduleCallbackFollowUp,
} from '@handy-os/scheduling';
import {
  ensureBridgeTurn,
  noteHandymanCallOnFile,
  storedCallFile,
  reconcileInboundCallCard,
} from './call-facts';
import {
  exceptionKey,
  systemActor,
  type BridgeRecording,
  type BridgeStatus,
  type CallStatus,
} from '@handy-os/contracts';
import {
  jobInvolves,
  jobContactPartyId,
  appendEvent,
  enqueueJob,
  notLandlordJoin,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  addIdentifier,
  addressesOfParty,
  can,
  createParty,
  loadPrincipal,
  optOutBarring,
  parsePhone,
  partyArrivedFrom,
  findPartyByAddress,
  type Principal,
} from '@handy-os/identity';
import {
  callbackOfRun,
  CaseFileConflictError,
  clearCallCardsOnConnect,
  customerMissedLine,
  INBOUND_MISSED_LINE,
  raiseException,
  raiseCallToReconcile,
  recordCustomerMissed,
  resolveException,
  saveCaseFile,
} from '@handy-os/desk';
import { and, asc, desc, eq, gt, gte, inArray, isNull, like, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import { benRetryRun, callbackFollowUpRun, isCallbackFollowUpRun, isCallNowRun } from './call-runs';
export { benRetryRun, callbackFollowUpRun, isCallNowRun };
import { queueCallAlert, READY_POLL_SECONDS, startHeadsUp } from './call-alert';
import { callContentAllowed } from './call-content';
import {
  HANDSET_RING_SECONDS,
  loadCallSettings,
  MAX_LINE_WAIT_MINUTES,
  type CallSettings,
} from './call-settings';
import { nextInboundLeg } from './call-routing';
import {
  ASSIGNEE_RING_SECONDS,
  CUSTOMER_RING_SECONDS,
  HANGUP_TWIML,
  MISSED_AND_TEXTED_LINE,
  MISSED_LINE,
  handymanBusyLine,
  handymanMissedLine,
  handymanNamed,
  NO_ANSWER_LINE,
  OFFICE_BUSY_LINE,
  REFUSED_LINE,
  VOICEMAIL_PROMPT,
  bridgeScreen,
  closedAndTextedLine,
  closedLine,
  dialTwiml,
  emptyTwiml,
  sayThenHangup,
  sayTwiml,
  screenTwiml,
  voicemailTwiml,
} from './call-twiml';
import {
  conversationControl,
  conversationOf,
  ensureConversation,
  linkConversationJob,
} from './conversations';
import { customerWhatsappWindowOpen, lineTypeOf, sendMessage } from './gate';
import { resolveApprovedTemplate } from './approved-templates';
import { placeOnMaskedLine, USE_THE_APP_CALL_LINE } from './masked-relay';
import { assignedMaskedLine, businessLineFor, businessLines, handymanOnLine } from './masked-numbers';
import type { CallTranscriber } from './providers/deepgram';
import type { Providers } from './providers/types';
import type { VoiceProvider } from './providers/voice';
import { senderIdentityFor } from './sender-identities';
import { isOfficeSip, sipDialledNumber } from './sip-address';

const {
  assignments,
  bridgeCalls,
  businesses,
  conversations,
  calls,
  events,
  jobs,
  objectives,
  parties,
  properties,
  turns,
} = schema;

const BRIDGE = systemActor('call_bridge');
const OPEN: readonly BridgeStatus[] = ['ringing_assignee', 'ringing_business', 'connecting', 'connected'];
const TERMINAL: readonly BridgeStatus[] = [
  'completed',
  'assignee_missed',
  'customer_missed',
  'missed',
  'refused',
  'failed',
];
const FINISHED_STAGES = ['done', 'closed', 'cancelled', 'not_serviceable'] as const;
/** A ringing or connecting bridge with no callback for this long is closed, so it cannot block the next call. */
const OPEN_STALE_MS = 60 * 60 * 1000;
/** A connected bridge with no callback for this long is closed the same way. */
const CONNECTED_STALE_MS = 4 * 60 * 60 * 1000;
/**
 * Whether a call is ringing or being spoken on now. A bridge left open past its stale limit lost its
 * last callback and is not a call any more, though nothing has closed its row yet.
 */
export const callUnderWay = (bridge: { status: BridgeStatus; updatedAt: Date }, now: Date): boolean =>
  OPEN.includes(bridge.status) &&
  now.getTime() - bridge.updatedAt.getTime() <
    (bridge.status === 'connected' ? CONNECTED_STALE_MS : OPEN_STALE_MS);
/** The name a withheld caller's own party is given: there is nothing else to call them. */
export const WITHHELD_CALLER_NAME = 'Withheld number';
/** Ben missed a booked callback: he is rung once more after this long (ruling 250). A call-now is not retried. */
const BEN_RETRY_MS = 5 * 60 * 1000;
/** The customer's leg was answered by their voicemail (or a fax), by the provider's background reading. */
const CUSTOMER_MACHINE = 'customer_machine';
/** The office's handset on an inbound call was answered by its voicemail (or a fax): nobody took the call. */
export const OFFICE_MACHINE = 'office_machine';
/**
 * The office's leg of a call the system placed ended answered, with the customer never dialled. The
 * code predates the office answering being the acceptance, and is kept so the record reads the same.
 */
export const BEN_NO_PRESS = 'no_press';
/** An inbound call that arrived while the office was on another call: nobody was rung. */
export const OFFICE_BUSY = 'office_busy';
/** An inbound call for a handyman who was already on another call through the system: his phone was not rung. */
export const HANDYMAN_BUSY = 'handyman_busy';
/**
 * A ringing or connecting office leg with no reported end stops holding the line busy after this long
 * (ruling 250). A call waiting for Ready holds nothing: attaching the office leg restarts this clock.
 */
const OFFICE_RINGING_BUSY_MS = 3 * 60 * 1000;
/** Why a call we place became a miss: nobody tapped Ready in time. */
export const NO_READY = 'no_ready';
/**
 * A connected office call whose end was never reported stops holding the line busy after this long
 * (the founder, 24 Nov 2026: one hour, not four). The bridge itself is closed on its own, longer clock
 * (`CONNECTED_STALE_MS`), so a real call that runs past the hour keeps its record.
 */
const OFFICE_CONNECTED_BUSY_MS = 60 * 60 * 1000;
const UNANSWERED = new Set(['no-answer', 'busy', 'failed', 'canceled', 'completed']);
const ENDED_CALL: readonly CallStatus[] = ['completed', 'busy', 'no_answer', 'failed', 'canceled'];
/** The handyman hung up while the customer's phone was still ringing: a miss with no text. */
const ASSIGNEE_HUNG_UP = 'assignee_hung_up';
const DIAL_CONNECTED = new Set(['completed', 'answered']);
const CODE = /^[a-z0-9_]{1,40}$/;

type Bridge = typeof bridgeCalls.$inferSelect;

export interface BridgeDeps {
  assertCurrent?: (scope: BusinessScope) => Promise<void>;
  publicBaseUrl: string;
  now?: () => Date;
  transcriber?: CallTranscriber;
  /** What the missed-call text is sent through. Absent, the text waits. */
  providers?: Providers;
  /** What places the assignee's leg. The inbound ladder does not use it. */
  voice?: VoiceProvider;
  /**
   * Whether a number may be dialled. Absent, any number may. Staging hands in its allowlist. The
   * office's SIP address is asked about whole, like a number: staging refuses it unless it is listed.
   */
  dialAllowed?: (phone: string) => boolean;
}

export type PlaceCallRefusal =
  | 'forbidden'
  | 'not_found'
  | 'unassigned'
  | 'no_customer_phone'
  | 'no_assignee_phone'
  | 'no_business_number'
  | 'no_pool_number'
  | 'switched_off'
  | 'do_not_contact'
  | 'assignee_busy'
  | 'dial_failed';

export type PlaceCallResult =
  | { ok: true; bridgeId: string; status: BridgeStatus; duplicate: boolean }
  | { ok: false; reason: PlaceCallRefusal };

export interface AssigneeAnswer {
  /** What answered. Only `human` connects the customer. */
  answeredBy: string | null;
  /** The provider's id for the leg we placed. */
  callSid: string | null;
}

export interface BridgeLegStatus {
  /** The provider's call status, as it names it (`no-answer`, `in-progress`, `completed`). */
  callStatus: string;
  callSid: string | null;
  durationSeconds: number | null;
}

export interface CustomerDialEnd {
  dialStatus: string;
  /** The status of the leg that dialled, as the provider names it. `completed` is that leg gone. */
  callStatus?: string | null;
  dialCallSid: string | null;
  durationSeconds: number | null;
}

const clock = (deps: { now?: () => Date }) => (deps.now ?? (() => new Date()))();

/** The URLs Twilio is told to call for one bridge. The query string is part of the signed URL. */
export function bridgeUrls(baseUrl: string, businessId: string, bridgeId: string) {
  const base = baseUrl.replace(/\/+$/, '');
  const root = `${base}/webhooks/twilio/${businessId}/bridge/${bridgeId}`;
  return {
    answer: `${root}/answer`,
    status: `${root}/status`,
    customer: `${root}/customer`,
    amd: `${root}/amd`,
    dialled: `${root}/dialled`,
    accept: `${root}/accept`,
    inboundResult: `${root}/inbound-result`,
    notice: `${root}/notice`,
    whisper: `${root}/whisper`,
    direct: `${root}/direct`,
    voicemail: `${root}/voicemail`,
    recordingStatus: `${base}/webhooks/twilio/${businessId}/recording-status`,
  };
}

const own = (scope: BusinessScope, id: string) =>
  and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.id, id));

/**
 * Ben's own call to a customer: placed from a card (`placeBenCall`: the office is rung first, and its
 * answer dials the customer), or dialled himself from the office softphone (`beginOfficeDial`).
 */
const isBen = (row: Pick<Bridge, 'direction' | 'runId'>): boolean =>
  row.direction === 'outbound' && !!row.runId?.startsWith('ben:');

/** The run of a call Ben dialled himself from the office softphone: the softphone's call sid follows. */
const DIALLED = 'ben:dialled:';
/** The same, to a number nobody on record held when he dialled it. */
const DIALLED_NEW = `${DIALLED}new:`;
const isDialled = (row: Pick<Bridge, 'runId'>): boolean => !!row.runId?.startsWith(DIALLED);
const isDialledNew = (row: Pick<Bridge, 'runId'>): boolean => !!row.runId?.startsWith(DIALLED_NEW);
/** What the softphone hears when it is not the office's own, or the office has no softphone set. */
export const NOT_OFFICE_LINE = 'Sorry, this phone is not set up to make calls on this line.';
/** What Ben hears when what he dialled is not a phone number we can ring. */
export const NOT_A_NUMBER_LINE = 'Sorry, that number is not recognised. Check it and dial again.';

/**
 * The number Ben's call shows: a business line (a pool number no handyman holds), the same for the
 * job, or the customer when there is none yet, every time (TECHNICAL-DECISIONS 11).
 */
function benLine(
  scope: BusinessScope,
  row: Pick<Bridge, 'jobId' | 'customerPartyId' | 'id'>,
): Promise<string | null> {
  return businessLineFor(scope, row.jobId ?? row.customerPartyId ?? row.id);
}

/** `call.ended`, once, when a bridge reaches an end: what the post-call clock is timed from. */
async function noteCallEnded(
  scope: BusinessScope,
  row: Pick<Bridge, 'id' | 'direction' | 'durationSeconds' | 'jobId' | 'customerPartyId'>,
  outcome: BridgeStatus,
  now: Date,
): Promise<void> {
  await appendEvent(scope, {
    type: 'call.ended',
    actor: BRIDGE,
    subjectId: row.id,
    payload: {
      direction: row.direction,
      outcome,
      durationSeconds: row.durationSeconds ?? null,
    },
    idempotencyKey: `call.ended:${row.id}`,
    occurredAt: now,
    channel: 'call',
    ...(row.jobId ? { jobId: row.jobId } : {}),
    ...(row.customerPartyId ? { partyId: row.customerPartyId } : {}),
  });
}

async function lockBridgeContact(
  scope: BusinessScope,
  row: Pick<Bridge, 'jobId' | 'customerPartyId' | 'conversationId'>,
): Promise<void> {
  if (row.jobId)
    await scope.tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, row.jobId)))
      .for('no key update');
  if (row.customerPartyId)
    await scope.tx
      .select({ id: parties.id })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, row.customerPartyId)))
      .for('update');
  if (row.conversationId)
    await scope.tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, row.conversationId)))
      .for('update');
}

async function lockBridge(scope: BusinessScope, id: string): Promise<Bridge | null> {
  const [row] = await scope.tx.select().from(bridgeCalls).where(own(scope, id)).limit(1);
  if (!row) return null;
  await lockBridgeContact(scope, row);
  const [current] = await scope.tx.select().from(bridgeCalls).where(own(scope, id)).for('update').limit(1);
  return current ?? null;
}

async function bridgeContactAllowed(scope: BusinessScope, row: Bridge): Promise<boolean> {
  if (!row.contractorPartyId) return true;
  if (!row.jobId || !row.customerPartyId || !row.conversationId) return false;
  const [job] = await scope.tx
    .select({ customerPartyId: jobContactPartyId, stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, row.jobId)));
  if (!job || job.customerPartyId !== row.customerPartyId) return false;
  if (job.closedAt || FINISHED_STAGES.some((stage) => stage === job.stage)) {
    if (
      row.direction !== 'inbound' ||
      !(await assignedMaskedLine(scope, row.jobId, row.contractorPartyId, row.occurredAt))
    )
      return false;
  }
  return (
    (await (row.direction === 'inbound' ? acceptedLead(scope, row.jobId) : liveLead(scope, row.jobId))) ===
      row.contractorPartyId && (await conversationOf(scope, row.customerPartyId))?.control !== 'human'
  );
}

async function bridgeByParent(scope: BusinessScope, sid: string): Promise<Bridge | null> {
  const [row] = await scope.tx
    .select()
    .from(bridgeCalls)
    .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.parentCallSid, sid)))
    .limit(1);
  return row ?? null;
}

/** A Ben call the system placed: the desk's call-now with its retry, and a booked callback. Ben's own call is his. */
function systemBenCall(row: Pick<Bridge, 'runId'>): boolean {
  return !!row.runId && (row.runId.startsWith('ben:desk:') || row.runId.startsWith('ben:callback:'));
}

/** The `error` of a call-now the customer took back; nothing is told or retried for it. */
export const WITHDRAWN = 'withdrawn';

/**
 * The one writer that ends a call-now the customer has withdrawn or moved: the desk turn reads their
 * message (`readCallReply`), and this ends the call as `refused` (`withdrawn`) while it still waits or
 * rings and the customer has not been dialled. Unlike any other refusal no unconnected line follows,
 * since the desk answers their own message. The heads-up is cancelled by its next read
 * (`checkReady`). An office leg already ringing is hung up through the voice provider, so the handset
 * stops and the line is free for the next caller. True when the call was ended.
 */
export async function withdrawCallNow(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  now: Date,
  voice?: VoiceProvider,
): Promise<boolean> {
  const leg = await withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, bridgeId);
    if (!row || !isBen(row) || !isCallNowRun(row.runId) || row.status !== 'ringing_assignee') return null;
    await advance(scope, row, ['ringing_assignee'], 'refused', { error: WITHDRAWN }, now);
    return { sid: row.parentCallSid };
  });
  if (!leg) return false;
  // The row is already refused, so a failed hang-up leaves a handset that rings out and is then
  // answered with a hang-up; it cannot dial the customer.
  if (leg.sid && voice) await voice.endCall(leg.sid).catch(() => undefined);
  return true;
}

/** Whether a call-now still waits for Ready or rings the office, so the customer's next message can still withdraw it. */
export async function callNowLive(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
): Promise<boolean> {
  return withBusiness(db, context, async (scope) => {
    const [row] = await scope.tx
      .select()
      .from(bridgeCalls)
      .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.id, bridgeId)));
    return !!row && isBen(row) && isCallNowRun(row.runId) && row.status === 'ringing_assignee';
  });
}

/**
 * The desk's currentness rule for a call the system placed for Ben: a takeover, or customer input
 * recorded after authorization, supersedes it, so the customer is not dialled on it. Callbacks
 * retain the booking exception's boundary through retries; call-now uses the bridge opening.
 * `afterReady` is set where a call-now is waiting or ringing: later input then does not count, because
 * the desk's own reading of it decides (`withdrawCallNow` ends the call when it takes the call back),
 * and only a takeover supersedes it here. A message the desk is still reading when the office taps
 * Ready or answers does not stop that ring.
 */
export async function benCallSuperseded(
  scope: BusinessScope,
  row: Pick<Bridge, 'id' | 'runId' | 'conversationId'>,
  afterReady = false,
): Promise<boolean> {
  if (!row.conversationId || !systemBenCall(row)) return false;
  if ((await conversationControl(scope, row.conversationId)).control === 'human') return true;
  const callbackId = row.runId?.startsWith('ben:callback:')
    ? row.runId.slice('ben:callback:'.length).replace(/(?::follow-up)?(?::retry)?$/, '')
    : null;
  const [opened] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, callbackId ?? row.id),
        eq(events.type, callbackId ? 'exception.raised' : 'bridge.opened'),
      ),
    )
    .limit(1);
  if (!opened) return true;
  if (
    !(afterReady && isCallNowRun(row.runId)) &&
    (await hasNewerInbound(scope, row.conversationId, opened.seq))
  )
    return true;
  const [changed] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, row.conversationId),
        eq(events.type, 'conversation.control_changed'),
        gt(events.seq, opened.seq),
      ),
    )
    .limit(1);
  return !!changed;
}

function priorCallResult(
  row: Bridge,
):
  | { ok: false; reason: 'dial_failed' }
  | { ok: true; duplicate: true; bridgeId: string; status: BridgeStatus } {
  if (row.status === 'failed' && row.error === 'stale' && !row.parentCallSid)
    return { ok: false, reason: 'dial_failed' };
  return { ok: true, duplicate: true, bridgeId: row.id, status: row.status };
}

async function bridgeByRun(scope: BusinessScope, runId: string): Promise<Bridge | null> {
  const [row] = await scope.tx
    .select()
    .from(bridgeCalls)
    .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.runId, runId)))
    .limit(1);
  return row ?? null;
}

async function phoneOf(scope: BusinessScope, partyId: string): Promise<string | null> {
  const addresses = await addressesOfParty(scope, partyId);
  return addresses.find((address) => address.kind === 'phone_e164')?.value ?? null;
}

async function phoneIdentifier(scope: BusinessScope, partyId: string): Promise<string | null> {
  const addresses = await addressesOfParty(scope, partyId);
  return addresses.find((address) => address.kind === 'phone_e164')?.identifierId ?? null;
}

async function businessLine(scope: BusinessScope): Promise<{ number: string; name: string } | null> {
  const identity = await senderIdentityFor(scope, 'call');
  if (!identity) return null;
  const [business] = await scope.tx
    .select({ tradingName: businesses.tradingName })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId))
    .limit(1);
  return { number: identity.address, name: business?.tradingName.trim() || identity.label };
}

async function liveLead(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ contractorPartyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    )
    .limit(1);
  return row?.contractorPartyId ?? null;
}

/**
 * The handyman who takes the job's inbound calls: its live lead. Under customer picks a payment
 * booked him, he claimed it, the customer picked him, or Ben placed him; every way is his to answer.
 */
const acceptedLead = liveLead;

/** Working minutes a caller who was texted has to answer before Ben is asked to ring them. */
const MISSED_REPLY_MINUTES = 120;

/** Whether the missed-call text goes after a call that ended like this (`ensureMissedText`). */
const textFollowsMiss = (row: Pick<Bridge, 'status' | 'error'>): boolean =>
  (row.status === 'missed' || row.status === 'customer_missed') &&
  (!row.error ||
    row.error === CUSTOMER_MACHINE ||
    row.error === HANDYMAN_BUSY ||
    row.error === OFFICE_MACHINE);

/**
 * What a missed inbound call leaves for Ben (the captain's "text first", 5 Dec 2026). A withheld
 * caller gets a line in Activity: there is no number to ring back. An open call task already says
 * ring them. Where the missed-call text goes to them, Ben has "Call back now." only once two working
 * hours pass with no word from them (`checkMissedCall`); where none goes, or it cannot reach them
 * (`ensureMissedText`), at once.
 */
async function raiseInboundMissCard(
  scope: BusinessScope,
  row: Pick<Bridge, 'id' | 'jobId' | 'customerPartyId' | 'turnId' | 'status' | 'error' | 'occurredAt'> & {
    conversationId: string;
  },
  now: Date,
): Promise<void> {
  if (row.customerPartyId && (await isSpamParty(scope, row.customerPartyId))) return;
  if (row.customerPartyId && !(await phoneOf(scope, row.customerPartyId))) {
    await raiseWithheldCard(scope, row, now);
    return;
  }
  if (!textFollowsMiss(row)) {
    await raiseCallBackNow(scope, row, now);
    return;
  }
  await enqueueJob(
    scope,
    {
      type: 'call.missed_check',
      payload: { bridgeId: row.id },
      dedupeKey: `call.missed_check:${row.id}`,
      runAt: callTaskDue(now, MISSED_REPLY_MINUTES),
    },
    now,
  );
}

/**
 * Whether the caller has been heard from since their call was missed: a message in writing, or a
 * call that lasted `call.min_talk_seconds`. Their voicemail is part of the missed call, not a reply, and
 * a landlord's join message is nothing Ben reads.
 */
export async function heardFromSince(
  scope: BusinessScope,
  row: { conversationId: string; customerPartyId: string | null; occurredAt: Date },
): Promise<boolean> {
  const [wrote] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, row.conversationId),
        eq(turns.direction, 'inbound'),
        ne(turns.channel, 'call'),
        notLandlordJoin,
        gt(turns.occurredAt, row.occurredAt),
      ),
    )
    .limit(1);
  if (wrote) return true;
  if (!row.customerPartyId) return false;
  const [talked] = await scope.tx
    .select({ id: bridgeCalls.id })
    .from(bridgeCalls)
    .where(
      and(
        eq(bridgeCalls.businessId, scope.businessId),
        eq(bridgeCalls.customerPartyId, row.customerPartyId),
        eq(bridgeCalls.status, 'completed'),
        gt(bridgeCalls.endedAt, row.occurredAt),
        gte(bridgeCalls.durationSeconds, (await loadCallSettings(scope)).minTalkSeconds),
      ),
    )
    .limit(1);
  return !!talked;
}

/**
 * "Call back now." for a missed inbound call, unless the caller has been heard from since, or a card
 * already on the conversation asks Ben to ring them (the captain, 26 Oct 2026: one card, not three).
 */
async function raiseCallBackNow(
  scope: BusinessScope,
  row: Pick<Bridge, 'id' | 'jobId' | 'customerPartyId' | 'occurredAt'> & { conversationId: string },
  now: Date,
): Promise<void> {
  const [ringing] = await scope.tx
    .select({ id: schema.exceptions.id })
    .from(schema.exceptions)
    .where(
      and(
        eq(schema.exceptions.businessId, scope.businessId),
        eq(schema.exceptions.conversationId, row.conversationId),
        eq(schema.exceptions.kind, 'held'),
        inArray(schema.exceptions.reason, ['call_task', 'call_back_now']),
        isNull(schema.exceptions.resolvedAt),
      ),
    )
    .limit(1);
  if (ringing || (await heardFromSince(scope, row))) return;
  if (row.customerPartyId && (await isSpamParty(scope, row.customerPartyId))) return;
  await raiseException(scope, {
    kind: 'held',
    reason: 'call_back_now',
    context: {},
    key: `call_back_now:${row.id}`,
    jobId: row.jobId,
    conversationId: row.conversationId,
    urgency: 95,
    by: BRIDGE,
    at: now,
  });
}

/** A missed inbound call whose text cannot reach the caller: Ben is asked to ring them now. */
async function raiseUnreachedMiss(scope: BusinessScope, bridgeId: string, now: Date): Promise<void> {
  const [row] = await scope.tx.select().from(bridgeCalls).where(own(scope, bridgeId));
  if (!row || row.direction !== 'inbound' || row.contractorPartyId || !row.conversationId) return;
  await raiseCallBackNow(scope, { ...row, conversationId: row.conversationId }, now);
}

/**
 * "Call back now." for the missed inbound call this turn records, once its caller is no longer
 * ignored. Nothing for a call that connected.
 */
export async function raiseCardForMissedCall(scope: BusinessScope, turnId: string, now: Date): Promise<void> {
  const [row] = await scope.tx
    .select()
    .from(bridgeCalls)
    .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.turnId, turnId)));
  if (!row || (row.status !== 'missed' && row.status !== 'customer_missed')) return;
  await raiseUnreachedMiss(scope, row.id, now);
}

/** The queued look at a missed inbound call two working hours on (`raiseInboundMissCard`). */
export async function checkMissedCall(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  deps: Pick<BridgeDeps, 'now'>,
): Promise<void> {
  const now = clock(deps);
  await withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, bridgeId);
    if (!row || row.redactedAt || !row.conversationId) return;
    await raiseCallBackNow(scope, { ...row, conversationId: row.conversationId }, now);
  });
}

/** A withheld number rang: Ben's card for the call, with its words once they are in. */
async function raiseWithheldCard(
  scope: BusinessScope,
  row: Pick<Bridge, 'id' | 'jobId' | 'turnId'> & { conversationId: string },
  now: Date,
): Promise<void> {
  await raiseException(scope, {
    kind: 'held',
    reason: 'withheld_call',
    context: row.turnId ? { callTurnId: row.turnId } : {},
    key: `withheld_call:${row.id}`,
    jobId: row.jobId,
    conversationId: row.conversationId,
    urgency: 60,
    by: BRIDGE,
    at: now,
  });
}

/** Close this handyman's open bridges whose callback never came, so the next call can start. */
async function closeStale(
  scope: BusinessScope,
  contractorPartyId: string,
  now: Date,
  jobId?: string,
): Promise<void> {
  const rows = await scope.tx
    .select()
    .from(bridgeCalls)
    .where(
      and(
        eq(bridgeCalls.businessId, scope.businessId),
        eq(bridgeCalls.contractorPartyId, contractorPartyId),
        inArray(bridgeCalls.status, [...OPEN]),
      ),
    );
  const jobIds = [
    ...new Set([...(jobId ? [jobId] : []), ...rows.flatMap((row) => (row.jobId ? [row.jobId] : []))]),
  ];
  if (jobIds.length)
    await scope.tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, jobIds)))
      .orderBy(asc(jobs.id))
      .for('no key update');
  for (const row of rows) {
    const limit = row.status === 'connected' ? CONNECTED_STALE_MS : OPEN_STALE_MS;
    if (now.getTime() - row.updatedAt.getTime() < limit) continue;
    const current = await lockBridge(scope, row.id);
    if (!current || now.getTime() - current.updatedAt.getTime() < limit) continue;
    await advance(scope, current, OPEN, 'failed', { error: 'stale' }, now);
  }
}

async function openFor(scope: BusinessScope, contractorPartyId: string): Promise<Bridge | null> {
  const [row] = await scope.tx
    .select()
    .from(bridgeCalls)
    .where(
      and(
        eq(bridgeCalls.businessId, scope.businessId),
        eq(bridgeCalls.contractorPartyId, contractorPartyId),
        inArray(bridgeCalls.status, [...OPEN]),
      ),
    )
    .limit(1);
  return row ?? null;
}

interface Patch {
  error?: string | null;
  recording?: BridgeRecording | null;
  recordingDocumentId?: string | null;
  transcriptDocumentId?: string | null;
  callId?: string | null;
  parentCallSid?: string | null;
  turnId?: string | null;
  missedTextTurnId?: string | null;
  customerCallSid?: string | null;
  conversationId?: string | null;
  contractorPartyId?: string | null;
  assigneeTried?: boolean;
  businessTried?: boolean;
  durationSeconds?: number | null;
}

/** Move a bridge forward. A status it has already left is left as it is, and nothing is recorded. */
async function advance(
  scope: BusinessScope,
  row: Bridge,
  from: readonly BridgeStatus[],
  to: BridgeStatus,
  patch: Patch,
  now: Date,
): Promise<Bridge> {
  if (!from.includes(row.status)) return row;
  const next = {
    ...patch,
    status: to,
    updatedAt: now,
    ...(TERMINAL.includes(to) ? { endedAt: now } : {}),
  };
  await scope.tx.update(bridgeCalls).set(next).where(own(scope, row.id));
  const ended = endedCall(to, patch.error ?? row.error);
  if (ended) await closeCall(scope, row, ended, now);
  await appendEvent(scope, {
    type: 'bridge.advanced',
    actor: BRIDGE,
    subjectId: row.id,
    payload: { from: row.status, to },
    idempotencyKey: `bridge.advanced:${row.id}:${to}`,
    occurredAt: now,
    channel: 'call',
    ...(row.jobId ? { jobId: row.jobId } : {}),
    ...(row.customerPartyId ? { partyId: row.customerPartyId } : {}),
  });
  if (TERMINAL.includes(to)) await noteCallEnded(scope, { ...row, ...next }, to, now);
  const moved = { ...row, ...next };
  // The office hears of a call we placed for it that nobody took, or that the customer did not answer.
  // Ben's own softphone call is not one: he is on it.
  if (isBen(row) && !isDialled(row)) {
    if (to === 'assignee_missed') await queueCallAlert(scope, row.id, 'office_missed', now);
    if (to === 'customer_missed' && patch.error !== ASSIGNEE_HUNG_UP) {
      await queueCallAlert(scope, row.id, 'customer_no_answer', now);
      // A callback they booked stays open, and Ben is rung for it once more a minute after this call
      // was placed (rule C17). The booking holds one follow-up, so one they miss is not followed up.
      const booked = row.runId ? callbackOfRun(row.runId) : null;
      if (booked)
        await scheduleCallbackFollowUp(scope, {
          exceptionId: booked,
          bridgeId: row.id,
          placedAt: row.occurredAt,
          at: now,
        });
    }
  }
  if (
    (to === 'assignee_missed' ||
      (to === 'failed' && row.parentCallSid) ||
      (to === 'refused' && isCallNowRun(row.runId) && patch.error !== WITHDRAWN)) &&
    // A call-now falls back only while the customer has not been dialled: once they were, it is theirs.
    (!isCallNowRun(row.runId) || row.status === 'ringing_assignee') &&
    row.direction === 'outbound' &&
    row.runId?.startsWith('ben:') &&
    // Ben dialled this one himself: there is nobody to ring again and no offer to answer.
    !isDialled(row) &&
    row.conversationId
  ) {
    // A call-now is never retried: the customer is told at once that the chat carries on.
    const retry = isCallNowRun(row.runId) ? null : benRetryRun(row.runId);
    await enqueueJob(
      scope,
      {
        type: 'call.ben_missed',
        payload: { bridgeId: row.id },
        dedupeKey: `call.ben_missed:${row.id}`,
        runAt: new Date(now.getTime() + (retry ? BEN_RETRY_MS : 0)),
      },
      now,
    );
  } else if (
    (to === 'assignee_missed' || to === 'failed' || to === 'missed') &&
    row.direction === 'inbound' &&
    !row.contractorPartyId &&
    row.conversationId
  ) {
    await raiseInboundMissCard(scope, { ...moved, conversationId: row.conversationId }, now);
  }
  if (to === 'failed' && (moved.jobId || moved.conversationId)) {
    const callId = await ensureFailedCall(scope, moved, now);
    if (callId) {
      await raiseCallToReconcile(scope, {
        jobId: moved.jobId,
        conversationId: moved.conversationId,
        callId,
        by: BRIDGE,
        at: now,
      });
      return { ...moved, callId };
    }
  }
  return moved;
}

/**
 * The call a failed bridge is reconciled against. A dial that never reached the provider has no call
 * row yet: one is recorded as failed, so the card has a call to point at.
 */
async function ensureFailedCall(scope: BusinessScope, row: Bridge, now: Date): Promise<string | null> {
  if (row.callId) return row.callId;
  const providerCallId = row.parentCallSid ?? `bridge:${row.id}`;
  const [known] = await scope.tx
    .select({ id: calls.id })
    .from(calls)
    .where(and(eq(calls.businessId, scope.businessId), eq(calls.providerCallId, providerCallId)))
    .limit(1);
  const callId = known?.id ?? randomUUID();
  if (!known) {
    await scope.tx.insert(calls).values({
      id: callId,
      businessId: scope.businessId,
      providerCallId,
      direction: row.direction,
      status: 'failed',
      partyId: row.customerPartyId,
      conversationId: row.conversationId,
      occurredAt: row.occurredAt,
      endedAt: now,
    });
    await appendEvent(scope, {
      type: 'call.recorded',
      actor: BRIDGE,
      subjectId: callId,
      payload: { direction: row.direction, status: 'failed' },
      idempotencyKey: `call.recorded:${providerCallId}`,
      occurredAt: now,
      channel: 'call',
      ...(row.jobId ? { jobId: row.jobId } : {}),
      ...(row.customerPartyId ? { partyId: row.customerPartyId } : {}),
    });
  } else {
    await closeCall(scope, { callId }, 'failed', now);
  }
  await note(scope, row, { callId }, `bridge.noted:${row.id}:failed-call`, now);
  return callId;
}

/** What the provider leg became when the bridge ended without a conversation. */
function endedCall(to: BridgeStatus, error: string | null): CallStatus | null {
  if (to === 'assignee_missed' && (error === 'busy' || error === 'failed' || error === 'canceled'))
    return error;
  if (to === 'assignee_missed' || to === 'customer_missed' || to === 'missed') return 'no_answer';
  if (to === 'refused') return 'canceled';
  if (to === 'failed') return 'failed';
  return null;
}

/** End the provider leg's call row. A row already ended is left as it is. */
async function closeCall(
  scope: BusinessScope,
  row: Pick<Bridge, 'callId'>,
  status: CallStatus,
  now: Date,
): Promise<void> {
  if (!row.callId) return;
  const [call] = await scope.tx
    .select({ status: calls.status })
    .from(calls)
    .where(and(eq(calls.businessId, scope.businessId), eq(calls.id, row.callId)))
    .for('update')
    .limit(1);
  if (!call || ENDED_CALL.includes(call.status)) return;
  await scope.tx
    .update(calls)
    .set({ status, endedAt: now })
    .where(and(eq(calls.businessId, scope.businessId), eq(calls.id, row.callId)));
  await appendEvent(scope, {
    type: 'call.status_changed',
    actor: BRIDGE,
    subjectId: row.callId,
    payload: { from: call.status, to: status },
    idempotencyKey: `call.status_changed:${row.callId}:${status}`,
    occurredAt: now,
    channel: 'call',
  });
}

async function note(scope: BusinessScope, row: Bridge, patch: Patch, key: string, now: Date): Promise<void> {
  await scope.tx
    .update(bridgeCalls)
    .set({ ...patch, updatedAt: now })
    .where(own(scope, row.id));
  await appendEvent(scope, {
    type: 'bridge.noted',
    actor: BRIDGE,
    subjectId: row.id,
    payload: {},
    idempotencyKey: key,
    occurredAt: now,
    channel: 'call',
    ...(row.jobId ? { jobId: row.jobId } : {}),
    ...(row.customerPartyId ? { partyId: row.customerPartyId } : {}),
  });
}

/** The provider leg, recorded once its sid is known, so a recording callback can find it. */
async function attachParentCall(scope: BusinessScope, row: Bridge, sid: string, now: Date): Promise<Bridge> {
  if (!sid || (row.parentCallSid === sid && row.callId)) return row;
  const [existing] = await scope.tx
    .select({ id: calls.id })
    .from(calls)
    .where(and(eq(calls.businessId, scope.businessId), eq(calls.providerCallId, sid)))
    .limit(1);
  let callId = existing?.id ?? null;
  if (!callId) {
    callId = randomUUID();
    await scope.tx.insert(calls).values({
      id: callId,
      businessId: scope.businessId,
      providerCallId: sid,
      direction: row.direction,
      status: 'ringing',
      partyId: row.customerPartyId,
      conversationId: row.conversationId,
      occurredAt: row.occurredAt,
    });
    await appendEvent(scope, {
      type: 'call.recorded',
      actor: BRIDGE,
      subjectId: callId,
      payload: { direction: row.direction, status: 'ringing' },
      idempotencyKey: `call.recorded:${sid}`,
      occurredAt: now,
      channel: 'call',
      ...(row.jobId ? { jobId: row.jobId } : {}),
      ...(row.customerPartyId ? { partyId: row.customerPartyId } : {}),
    });
  }
  if (row.parentCallSid === sid && row.callId === callId) return { ...row, callId };
  await note(scope, row, { parentCallSid: sid, callId }, `bridge.noted:${row.id}:parent`, now);
  return { ...row, parentCallSid: sid, callId };
}

function constraintText(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const record = current as {
      message?: unknown;
      constraint?: unknown;
      constraint_name?: unknown;
      cause?: unknown;
    };
    if (typeof record.message === 'string') parts.push(record.message);
    if (typeof record.constraint === 'string') parts.push(record.constraint);
    if (typeof record.constraint_name === 'string') parts.push(record.constraint_name);
    current = record.cause;
  }
  return parts.join(' ');
}

/**
 * Ring the assigned handyman from the masked pool number. The customer is dialled only once a person
 * answers. The same run rings once.
 */
export async function placeAssignedCall(
  db: Database,
  principal: Principal,
  input: { jobId: string; runId?: string },
  deps: BridgeDeps,
): Promise<PlaceCallResult> {
  const now = clock(deps);
  const runId = input.runId?.trim() || randomUUID();
  if (!deps.voice) return { ok: false, reason: 'dial_failed' };

  let prepared:
    | { ok: false; reason: PlaceCallRefusal }
    | { ok: true; duplicate: true; bridgeId: string; status: BridgeStatus }
    | { ok: true; duplicate: false; bridgeId: string; to: string; from: string };
  try {
    prepared = await withBusiness(db, principal, async (scope) => {
      const staff = can(principal, 'desk.reply');
      if (!staff && !can(principal, 'customers.contact_assigned')) return { ok: false, reason: 'forbidden' };
      const [job] = await scope.tx
        .select({ id: jobs.id, customerPartyId: jobContactPartyId })
        .from(jobs)
        .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
        .limit(1);
      if (!job) return { ok: false, reason: 'not_found' };
      if (!staff && (await conversationOf(scope, job.customerPartyId))?.control === 'human')
        return { ok: false, reason: 'forbidden' };
      const lead = await liveLead(scope, job.id);
      if (!lead) return { ok: false, reason: 'unassigned' };
      if (!staff && principal.partyId !== lead) return { ok: false, reason: 'forbidden' };
      const line = await businessLine(scope);
      if (!line) return { ok: false, reason: 'no_business_number' };
      const poolNumber = await assignedMaskedLine(scope, job.id, lead, now);
      if (!poolNumber) return { ok: false, reason: 'no_pool_number' };
      const settings = await loadCallSettings(scope);
      if (!settings.enabled) return { ok: false, reason: 'switched_off' };
      const customerPhone = await phoneOf(scope, job.customerPartyId);
      if (!customerPhone) return { ok: false, reason: 'no_customer_phone' };
      if (await optOutBarring(scope, job.customerPartyId, 'service_reply', { channel: 'call' }))
        return { ok: false, reason: 'do_not_contact' };
      const assigneePhone = await phoneOf(scope, lead);
      if (!assigneePhone || assigneePhone === line.number || assigneePhone === poolNumber)
        return { ok: false, reason: 'no_assignee_phone' };

      await closeStale(scope, lead, now, job.id);
      const prior = await bridgeByRun(scope, runId);
      if (prior) return priorCallResult(prior);
      if (await openFor(scope, lead)) return { ok: false, reason: 'assignee_busy' };

      const existingConversation = await conversationOf(scope, job.customerPartyId);
      await lockBridgeContact(scope, {
        jobId: job.id,
        customerPartyId: job.customerPartyId,
        conversationId: existingConversation?.conversationId ?? null,
      });
      const conversation = await ensureConversation(scope, job.customerPartyId, BRIDGE);
      await linkConversationJob(scope, {
        conversationId: conversation.conversationId,
        jobId: job.id,
        by: BRIDGE,
      });
      const bridgeId = randomUUID();
      await scope.tx.insert(bridgeCalls).values({
        id: bridgeId,
        businessId: scope.businessId,
        jobId: job.id,
        conversationId: conversation.conversationId,
        customerPartyId: job.customerPartyId,
        contractorPartyId: lead,
        direction: 'outbound',
        status: 'ringing_assignee',
        // He placed the call himself: nothing is said to him before the customer's phone rings.
        whisper: '',
        runId,
        occurredAt: now,
        updatedAt: now,
      });
      await appendEvent(scope, {
        type: 'bridge.opened',
        actor: BRIDGE,
        subjectId: bridgeId,
        payload: { direction: 'outbound', status: 'ringing_assignee' },
        idempotencyKey: `bridge.opened:${bridgeId}`,
        occurredAt: now,
        channel: 'call',
        jobId: job.id,
        partyId: job.customerPartyId,
      });
      return { ok: true, duplicate: false, bridgeId, to: assigneePhone, from: poolNumber };
    });
  } catch (error) {
    const constraint = constraintText(error);
    if (!/bridge_calls_(run_key|open_contractor_key)|duplicate key|unique/i.test(constraint)) throw error;
    return withBusiness(db, principal, async (scope) => {
      const prior = await bridgeByRun(scope, runId);
      if (prior) return priorCallResult(prior);
      return { ok: false, reason: 'assignee_busy' };
    });
  }
  if (!prepared.ok || prepared.duplicate) return prepared;

  return dialPrepared(db, principal, prepared, deps, true);
}

/**
 * Place the first leg. `machineDetection` is for a leg that may have a voicemail (a handyman's mobile,
 * an office handset): only a person's answer dials the customer. The office softphone has none, so its
 * leg is placed without it and is spared the seconds of silence detection costs after an answer.
 */
async function dialPrepared(
  db: Database,
  context: BusinessContext,
  prepared: { bridgeId: string; to: string; from: string },
  deps: BridgeDeps,
  machineDetection: boolean,
  ringSeconds: number = ASSIGNEE_RING_SECONDS,
): Promise<PlaceCallResult> {
  const now = clock(deps);
  if (!deps.voice) return { ok: false, reason: 'dial_failed' };
  const urls = bridgeUrls(deps.publicBaseUrl, context.businessId, prepared.bridgeId);
  let sid: string;
  let attempted = false;
  try {
    const dial = () => {
      attempted = true;
      return deps.voice!.placeCall({
        to: prepared.to,
        from: prepared.from,
        answerUrl: urls.answer,
        statusCallbackUrl: urls.status,
        timeoutSeconds: ringSeconds,
        machineDetection,
      });
    };
    sid = (
      await (deps.assertCurrent
        ? withBusiness(db, context, async (scope) => {
            await deps.assertCurrent!(scope);
            return dial();
          })
        : dial())
    ).sid;
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === 'LostQueueClaimError' || ('code' in error && error.code === 'stale_desk_input'))
    ) {
      if (!attempted)
        await withBusiness(db, context, async (scope) => {
          const row = await lockBridge(scope, prepared.bridgeId);
          if (row && !row.parentCallSid && row.status === 'ringing_assignee')
            await advance(scope, row, ['ringing_assignee'], 'failed', { error: 'stale' }, now);
        });
      throw error;
    }
    await withBusiness(db, context, async (scope) => {
      const row = await lockBridge(scope, prepared.bridgeId);
      if (!row || row.parentCallSid || row.status !== 'ringing_assignee') return;
      await advance(scope, row, ['ringing_assignee'], 'failed', { error: 'dial_failed' }, now);
    });
    return { ok: false, reason: 'dial_failed' };
  }
  await withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, prepared.bridgeId);
    if (row) await attachParentCall(scope, row, sid, now);
  });
  return { ok: true, duplicate: false, bridgeId: prepared.bridgeId, status: 'ringing_assignee' };
}

/**
 * The worker's call-first act, and a card's call: the office is rung first, and its answer dials the
 * customer. The office is warned first by an emergency-priority push (`office_heads_up`) and rung
 * only once it taps Ready, or the desk's Ring me now (the captain, HAO-711); no Ready within
 * `call.heads_up_seconds` is a miss, told to the customer at once as any miss of a call-now is. An
 * `immediate` call (an emergency, or Ben clicking Call himself), and a heads-up that cannot be sent,
 * ring at once with the push alert as the office's only word.
 */
export async function placeBenCall(
  db: Database,
  context: BusinessContext,
  input: { conversationId: string; runId: string; jobId?: string | null; immediate?: boolean },
  deps: BridgeDeps,
): Promise<PlaceCallResult> {
  if (!deps.voice) return { ok: false, reason: 'dial_failed' };
  const now = clock(deps);
  const runId = `ben:${input.runId}`;
  const prepared = await withBusiness(db, context, async (scope) => {
    const receipt = await bridgeByRun(scope, runId);
    if (receipt) return priorCallResult(receipt);
    await deps.assertCurrent?.(scope);
    const [conversation] = await scope.tx
      .select()
      .from(conversations)
      .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, input.conversationId)));
    if (!conversation) return { ok: false as const, reason: 'not_found' as const };
    const jobId = input.jobId === undefined ? conversation.jobId : input.jobId;
    await lockBridgeContact(scope, {
      jobId,
      customerPartyId: conversation.partyId,
      conversationId: conversation.id,
    });
    // Serialize Ben's claims even though he is not a job's assigned contractor.
    await scope.tx
      .select({ id: businesses.id })
      .from(businesses)
      .where(eq(businesses.id, scope.businessId))
      .for('no key update');
    const prior = await bridgeByRun(scope, runId);
    if (prior) return priorCallResult(prior);
    const settings = await loadCallSettings(scope);
    if (!settings.enabled) return { ok: false as const, reason: 'switched_off' as const };
    const line = await businessLine(scope);
    if (!line) return { ok: false as const, reason: 'no_business_number' as const };
    if (!(await businessLines(scope)).length) {
      await raiseException(scope, {
        kind: 'held',
        reason: 'call_pool_unconfigured',
        context: {},
        key: `call_pool:${conversation.id}`,
        conversationId: conversation.id,
        jobId: null,
        by: BRIDGE,
        at: now,
      });
      return { ok: false as const, reason: 'no_pool_number' as const };
    }
    if (!settings.officeLeg || settings.officeLeg === line.number)
      return { ok: false as const, reason: 'no_assignee_phone' as const };
    // A call at once finds a live call on the line busy; any other call we place waits its turn in line.
    if (input.immediate && (await benBusy(scope, now)))
      return { ok: false as const, reason: 'assignee_busy' as const };
    if (jobId) {
      const [job] = await scope.tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(
          and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId), jobInvolves(conversation.partyId)),
        );
      if (!job) return { ok: false as const, reason: 'not_found' as const };
    }
    const customerPhone = await phoneOf(scope, conversation.partyId);
    if (!customerPhone || customerPhone === line.number)
      return { ok: false as const, reason: 'no_customer_phone' as const };
    if (await optOutBarring(scope, conversation.partyId, 'service_reply', { channel: 'call' }))
      return { ok: false as const, reason: 'do_not_contact' as const };
    const bridgeId = randomUUID();
    await scope.tx.insert(bridgeCalls).values({
      id: bridgeId,
      businessId: scope.businessId,
      conversationId: conversation.id,
      customerPartyId: conversation.partyId,
      jobId,
      direction: 'outbound',
      status: 'ringing_assignee',
      runId,
      // The office is not spoken to: the push alert says who this is.
      whisper: '',
      occurredAt: now,
      updatedAt: now,
    });
    await appendEvent(scope, {
      type: 'bridge.opened',
      actor: BRIDGE,
      subjectId: bridgeId,
      payload: { direction: 'outbound', status: 'ringing_assignee' },
      idempotencyKey: `bridge.opened:${bridgeId}`,
      occurredAt: now,
      channel: 'call',
      partyId: conversation.partyId,
    });
    if (input.immediate) await queueCallAlert(scope, bridgeId, 'office_ringing', now);
    else if (
      // At the front of the line with the line free, the heads-up goes now; otherwise it waits its turn.
      !(await benBusy(scope, now, { except: bridgeId })) &&
      !(await waitingAhead(scope, { id: bridgeId, occurredAt: now }, now))
    )
      await startHeadsUp(scope, bridgeId, 0, now, settings.headsUpSeconds);
    else
      await enqueueJob(
        scope,
        {
          type: 'call.line_check',
          payload: { bridgeId, round: 0, attempt: 0 },
          dedupeKey: `call.line_check:${bridgeId}:0:0`,
          runAt: new Date(now.getTime() + READY_POLL_SECONDS * 1000),
        },
        now,
      );
    return {
      ok: true as const,
      duplicate: false as const,
      waiting: !input.immediate,
      ringSeconds: officeRingSeconds(settings, settings.officeLeg),
      bridgeId,
      to: settings.officeLeg,
      // Operative-first from the pool (TECHNICAL-DECISIONS 11): Ben's leg shows the pool number too.
      from: (await benLine(scope, { id: bridgeId, jobId, customerPartyId: conversation.partyId }))!,
    };
  });
  if (!prepared.ok || prepared.duplicate) return prepared;
  if (prepared.waiting)
    return { ok: true, duplicate: false, bridgeId: prepared.bridgeId, status: 'ringing_assignee' };
  return dialPrepared(db, context, prepared, deps, !isSip(prepared.to), prepared.ringSeconds);
}

/**
 * Ben's Call on a desk card about a job: his own call (`placeBenCall`) to the job's contact, rung on
 * the office at once and kept on the job. It is not the job's own call (`placeAssignedCall`), which
 * rings the job's handyman from his Handy number and is refused while he holds none.
 */
export async function placeBenJobCall(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; runId: string },
  deps: BridgeDeps,
): Promise<PlaceCallResult> {
  const conversationId = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({ contactPartyId: jobContactPartyId })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
      .limit(1);
    if (!job) return null;
    return (await ensureConversation(scope, job.contactPartyId, BRIDGE)).conversationId;
  });
  if (!conversationId) return { ok: false, reason: 'not_found' };
  return placeBenCall(
    db,
    context,
    { conversationId, runId: input.runId, jobId: input.jobId, immediate: true },
    deps,
  );
}

/**
 * The queue's `call.ring`: the one decision on a heads-up of a call waiting for Ready. `expired` is
 * the end of the wait with no Ready, or of the line's wait: the bridge becomes a miss, so the customer
 * is told at once. `back` and a Ready that finds a live call on the line put the call back in the
 * line, to be sent a new heads-up when its turn comes. Any other way rings the office, unless a
 * customer's newer message or Ben's takeover has superseded the call. A call that cannot be placed is
 * a miss too, so the customer is never left waiting.
 */
export async function ringWaitingCall(
  db: Database,
  context: BusinessContext,
  work: { bridgeId: string; via: 'ready' | 'button' | 'direct' | 'expired' | 'back'; attempt?: number },
  deps: BridgeDeps,
): Promise<'rang' | 'missed' | 'refused' | 'gone' | 'stepped_back' | 'failed'> {
  const now = clock(deps);
  const step = await withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, work.bridgeId);
    if (!row || row.direction !== 'outbound' || !isBen(row) || !waitingForReady(row))
      return { kind: 'gone' as const };
    if (work.via === 'expired') {
      await advance(scope, row, ['ringing_assignee'], 'assignee_missed', { error: NO_READY }, now);
      return { kind: 'missed' as const };
    }
    if (await benCallSuperseded(scope, row, true)) {
      await advance(scope, row, ['ringing_assignee'], 'refused', { error: 'superseded' }, now);
      return { kind: 'refused' as const };
    }
    const settings = await loadCallSettings(scope);
    if (!settings.officeLeg || !deps.voice) {
      await advance(
        scope,
        row,
        ['ringing_assignee'],
        'assignee_missed',
        { error: !settings.officeLeg ? 'no_assignee_phone' : 'dial_failed' },
        now,
      );
      return { kind: 'missed' as const };
    }
    if (work.via === 'back' || (await benBusy(scope, now, { except: row.id }))) {
      const attempt = (work.attempt ?? 0) + 1;
      await enqueueJob(
        scope,
        {
          type: 'call.line_check',
          payload: { bridgeId: row.id, round: 0, attempt },
          dedupeKey: `call.line_check:${row.id}:${attempt}:0`,
          runAt: new Date(now.getTime() + READY_POLL_SECONDS * 1000),
        },
        now,
      );
      return { kind: 'stepped_back' as const };
    }
    return {
      kind: 'dial' as const,
      to: settings.officeLeg,
      from: (await benLine(scope, row))!,
      ringSeconds: officeRingSeconds(settings, settings.officeLeg),
    };
  });
  if (step.kind !== 'dial') return step.kind;
  const rung = await dialPrepared(
    db,
    context,
    { bridgeId: work.bridgeId, to: step.to, from: step.from },
    deps,
    !isSip(step.to),
    step.ringSeconds,
  );
  if (rung.ok) return 'rang';
  // The leg could not be placed: the customer was told to expect a call, so they are told it did not come.
  await withBusiness(db, context, async (scope) => {
    await enqueueJob(
      scope,
      {
        type: 'call.ben_missed',
        payload: { bridgeId: work.bridgeId },
        dedupeKey: `call.ben_missed:${work.bridgeId}`,
      },
      now,
    );
    await queueCallAlert(scope, work.bridgeId, 'office_missed', now);
  });
  return 'failed';
}

const isSip = (target: string): boolean => target.startsWith('sip:');

/**
 * How long the office leg rings. A softphone has no voicemail; a handset may, and its voicemail
 * would answer before a long ring ends, so a handset keeps the shorter ring.
 */
const officeRingSeconds = (settings: CallSettings, target: string): number =>
  isSip(target) ? settings.officeRingSeconds : Math.min(settings.officeRingSeconds, HANDSET_RING_SECONDS);

/** A call we place that has not rung the office yet: it is waiting for Ready, or its turn in line. */
export const waitingForReady = (row: Pick<Bridge, 'status' | 'parentCallSid' | 'runId'>): boolean =>
  row.status === 'ringing_assignee' && !row.parentCallSid && !!row.runId?.startsWith('ben:');

/**
 * Whether the office is on a bridged call, or being rung for one: a call the system placed for it,
 * one dialled by hand from the softphone, or an inbound call it is taking. A second live call is not
 * put to it meanwhile. A call we placed that still waits for Ready or its turn has rung nobody, so it
 * is not on the line: a live caller is rung ahead of it. A bridge whose callback never came stops
 * counting once it is stale: a ringing one after three minutes (`OFFICE_RINGING_BUSY_MS`), a
 * connected one after an hour (`OFFICE_CONNECTED_BUSY_MS`), or as soon as the provider has separately
 * reported its call ended. `except` leaves one bridge out of the count: the one being rung.
 */
export async function benBusy(
  scope: BusinessScope,
  now: Date,
  options: { except?: string } = {},
): Promise<boolean> {
  const rows = await scope.tx
    .select({
      id: bridgeCalls.id,
      status: bridgeCalls.status,
      updatedAt: bridgeCalls.updatedAt,
      parentCallSid: bridgeCalls.parentCallSid,
      runId: bridgeCalls.runId,
      call: calls.status,
    })
    .from(bridgeCalls)
    .leftJoin(calls, and(eq(calls.businessId, bridgeCalls.businessId), eq(calls.id, bridgeCalls.callId)))
    .where(
      and(
        eq(bridgeCalls.businessId, scope.businessId),
        inArray(bridgeCalls.status, [...OPEN]),
        or(
          like(bridgeCalls.runId, 'ben:%'),
          and(eq(bridgeCalls.direction, 'inbound'), isNull(bridgeCalls.contractorPartyId)),
        ),
      ),
    );
  return rows.some(
    (row) =>
      row.id !== options.except &&
      !waitingForReady(row) &&
      !(row.call && ENDED_CALL.includes(row.call)) &&
      now.getTime() - row.updatedAt.getTime() <
        (row.status === 'connected' ? OFFICE_CONNECTED_BUSY_MS : OFFICE_RINGING_BUSY_MS),
  );
}

/**
 * Whether a call we placed is waiting in line ahead of this one: placed earlier, still waiting for
 * Ready or its turn, and not older than the longest the line waits (a row whose job died does not
 * hold the line for ever).
 */
export async function waitingAhead(
  scope: BusinessScope,
  row: { id: string; occurredAt: Date },
  now: Date,
): Promise<boolean> {
  const since = new Date(now.getTime() - MAX_LINE_WAIT_MINUTES * 60_000);
  const [ahead] = await scope.tx
    .select({ id: bridgeCalls.id })
    .from(bridgeCalls)
    .where(
      and(
        eq(bridgeCalls.businessId, scope.businessId),
        eq(bridgeCalls.status, 'ringing_assignee'),
        isNull(bridgeCalls.parentCallSid),
        like(bridgeCalls.runId, 'ben:%'),
        ne(bridgeCalls.id, row.id),
        gt(bridgeCalls.occurredAt, since),
        or(
          lt(bridgeCalls.occurredAt, row.occurredAt),
          and(eq(bridgeCalls.occurredAt, row.occurredAt), lt(bridgeCalls.id, row.id)),
        ),
      ),
    )
    .limit(1);
  return !!ahead;
}

/**
 * Whether the office rang this customer in the last `call.ringback_minutes`: a call the system placed
 * for it or one dialled by hand from the softphone, on which their phone was rung. Their call back is
 * to the office, whoever holds their job.
 */
async function officeRangLately(
  scope: BusinessScope,
  customerPartyId: string,
  settings: CallSettings,
  now: Date,
): Promise<boolean> {
  if (!settings.ringbackMinutes) return false;
  const since = new Date(now.getTime() - settings.ringbackMinutes * 60_000);
  const [rang] = await scope.tx
    .select({ id: bridgeCalls.id })
    .from(bridgeCalls)
    .where(
      and(
        eq(bridgeCalls.businessId, scope.businessId),
        eq(bridgeCalls.customerPartyId, customerPartyId),
        eq(bridgeCalls.direction, 'outbound'),
        like(bridgeCalls.runId, 'ben:%'),
        // Their phone rang: the office's own leg missing it reached nobody.
        inArray(bridgeCalls.status, ['connecting', 'connected', 'completed', 'customer_missed']),
        or(gt(bridgeCalls.occurredAt, since), gt(bridgeCalls.endedAt, since)),
      ),
    )
    .limit(1);
  return !!rang;
}

/** Whether the provider read a machine (a voicemail or a fax) rather than a person, or nothing. */
function isMachine(answeredBy: string | null): boolean {
  const reading = (answeredBy ?? '').trim().toLowerCase();
  return reading.startsWith('machine') || reading === 'fax';
}

function dialAllowed(deps: BridgeDeps, phone: string): boolean {
  return deps.dialAllowed ? deps.dialAllowed(phone) : true;
}

function recordingOn(row: Bridge): boolean {
  return row.recording !== null;
}

function customerDial(
  settings: CallSettings,
  row: Bridge,
  to: string,
  callerId: string,
  baseUrl: string,
  businessId: string,
): string {
  const urls = bridgeUrls(baseUrl, businessId, row.id);
  const recorded = recordingOn(row);
  // Nothing is said before their phone rings, and nothing as they answer, unless the business has
  // set a recording notice: then both legs hear it, as before.
  const notice = recorded ? settings.recordingNotice : '';
  return dialTwiml({
    voice: settings.voice,
    before: notice ? [notice] : [],
    callerId,
    timeoutSeconds: CUSTOMER_RING_SECONDS,
    actionUrl: urls.dialled,
    recordingStatusUrl: recorded ? urls.recordingStatus : null,
    to,
    numberUrl: notice ? urls.notice : null,
    statusCallbackUrl: urls.customer,
    // Background detection on the customer's leg: no dead air, but a voicemail is recorded as a miss
    // (`onCustomerMachine`), never as a conversation that earns a "good to speak" follow-up.
    amdStatusCallbackUrl: urls.amd,
  });
}

/** The leg Ben or the handyman is on: connect the customer, or say why not. */
async function connectCustomer(
  scope: BusinessScope,
  row: Bridge,
  deps: Pick<BridgeDeps, 'publicBaseUrl' | 'dialAllowed'>,
  now: Date,
): Promise<string> {
  const settings = await loadCallSettings(scope);
  const line = await businessLine(scope);
  const customerPhone = row.customerPartyId ? await phoneOf(scope, row.customerPartyId) : null;
  const barred = row.customerPartyId
    ? await optOutBarring(scope, row.customerPartyId, 'service_reply', { channel: 'call' })
    : null;
  const callerId = isBen(row)
    ? await benLine(scope, row)
    : row.jobId
      ? await assignedMaskedLine(scope, row.jobId, row.contractorPartyId, now)
      : null;
  if (!callerId) {
    await raiseException(scope, {
      kind: 'held',
      reason: 'call_pool_unconfigured',
      context: {},
      key: `call_pool:${row.conversationId}`,
      conversationId: row.conversationId,
      jobId: row.jobId,
      by: BRIDGE,
      at: now,
    });
    await advance(scope, row, ['ringing_assignee'], 'refused', { error: 'no_pool_number' }, now);
    return sayThenHangup(settings.voice, REFUSED_LINE);
  }
  const refusedDial = !!customerPhone && !dialAllowed(deps, customerPhone);
  const superseded = isBen(row) && (await benCallSuperseded(scope, row, true));
  if (
    !settings.enabled ||
    !line ||
    !customerPhone ||
    customerPhone === line.number ||
    customerPhone === callerId ||
    barred ||
    superseded ||
    refusedDial
  ) {
    const error = !settings.enabled
      ? 'switched_off'
      : barred
        ? 'do_not_contact'
        : superseded
          ? 'superseded'
          : refusedDial
            ? 'not_allowed'
            : 'no_customer_phone';
    await advance(scope, row, ['ringing_assignee'], 'refused', { error }, now);
    return sayThenHangup(settings.voice, REFUSED_LINE);
  }
  const recording: BridgeRecording | null = settings.recording ? 'pending' : null;
  const next = await advance(scope, row, ['ringing_assignee'], 'connecting', { recording }, now);
  return customerDial(settings, next, customerPhone, callerId!, deps.publicBaseUrl, scope.businessId);
}

/**
 * The leg we placed was answered, and the answer is the acceptance: the customer is dialled at once,
 * with nothing said first. A leg placed with detection (a handyman's mobile, an office handset) must
 * be answered by a person: a machine is a miss and the customer is not rung. The office softphone is
 * placed without detection and has no voicemail, so whatever answers it is the office.
 */
export async function onAssigneeAnswered(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  answer: AssigneeAnswer,
  deps: BridgeDeps,
): Promise<string> {
  const now = clock(deps);
  return withBusiness(db, context, async (scope) => {
    let row = await lockBridge(scope, bridgeId);
    if (!row || row.direction !== 'outbound' || !(await bridgeContactAllowed(scope, row)))
      return HANGUP_TWIML;
    if (answer.callSid) row = await attachParentCall(scope, row, answer.callSid, now);
    if (row.status === 'connecting' || row.status === 'connected') {
      const settings = await loadCallSettings(scope);
      const line = await businessLine(scope);
      const customerPhone = row.customerPartyId ? await phoneOf(scope, row.customerPartyId) : null;
      const callerId = isBen(row)
        ? await benLine(scope, row)
        : row.jobId
          ? await assignedMaskedLine(scope, row.jobId, row.contractorPartyId, now)
          : null;
      if (!callerId) {
        await raiseException(scope, {
          kind: 'held',
          reason: 'call_pool_unconfigured',
          context: {},
          key: `call_pool:${row.conversationId}`,
          conversationId: row.conversationId,
          jobId: row.jobId,
          by: BRIDGE,
          at: now,
        });
        return HANGUP_TWIML;
      }
      if (
        !line ||
        !customerPhone ||
        customerPhone === line.number ||
        customerPhone === callerId ||
        !dialAllowed(deps, customerPhone)
      )
        return HANGUP_TWIML;
      return customerDial(settings, row, customerPhone, callerId, deps.publicBaseUrl, scope.businessId);
    }
    if (row.status !== 'ringing_assignee') return HANGUP_TWIML;
    const softphone = isBen(row) && isSip((await loadCallSettings(scope)).officeLeg ?? '');
    if (!softphone && (answer.answeredBy ?? '').trim().toLowerCase() !== 'human') {
      await advance(scope, row, ['ringing_assignee'], 'assignee_missed', { error: 'machine' }, now);
      return HANGUP_TWIML;
    }
    return connectCustomer(scope, row, deps, now);
  });
}

/**
 * The leg we placed changed state. Unanswered, the customer is not rung and not texted. Once the
 * customer was being dialled, the parent ending is the handyman hanging up before they answered, and
 * they are not texted; once they were on the line, it is the end of the call.
 */
export async function onAssigneeStatus(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  status: BridgeLegStatus,
  deps: BridgeDeps,
): Promise<void> {
  const now = clock(deps);
  const follow = await withBusiness(db, context, async (scope) => {
    let row = await lockBridge(scope, bridgeId);
    if (!row) return null;
    if (status.callSid) row = await attachParentCall(scope, row, status.callSid, now);
    const callStatus = status.callStatus.toLowerCase();
    if (row.status === 'ringing_assignee' && UNANSWERED.has(callStatus)) {
      // A leg of the office's that completed while still ringing_assignee was answered and ended
      // before the customer could be dialled.
      const error =
        callStatus === 'no-answer'
          ? 'no_answer'
          : callStatus === 'canceled'
            ? 'canceled'
            : callStatus === 'completed' && isBen(row)
              ? BEN_NO_PRESS
              : callStatus;
      await advance(scope, row, ['ringing_assignee'], 'assignee_missed', { error }, now);
      return null;
    }
    if (row.status === 'connecting' && callStatus === 'completed') {
      await advance(scope, row, ['connecting'], 'customer_missed', { error: ASSIGNEE_HUNG_UP }, now);
      return null;
    }
    if (row.status === 'connected' && callStatus === 'completed') return 'finish' as const;
    return null;
  });
  if (follow === 'finish')
    await finishConnected(db, context, bridgeId, ['connected'], status.durationSeconds, deps);
}

/**
 * The customer's phone was answered on a call we placed. Nothing closes yet: an answer is not a
 * conversation, and the call cards wait for the call to have lasted (`closeTalkedCallCards`).
 */
export async function onCustomerAnswered(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  status: BridgeLegStatus,
  deps: BridgeDeps,
): Promise<void> {
  const callStatus = status.callStatus.toLowerCase();
  if (callStatus !== 'in-progress' && callStatus !== 'answered') return;
  const now = clock(deps);
  await withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, bridgeId);
    if (!row || row.direction !== 'outbound' || !(await bridgeContactAllowed(scope, row))) return;
    await advance(
      scope,
      row,
      ['connecting'],
      'connected',
      status.callSid ? { customerCallSid: status.callSid } : {},
      now,
    );
  });
}

/**
 * How long the two were on the line, in seconds. Our own clock from the moment the bridge was
 * connected to now, and the provider's report of the call's length: the shorter of the two, since a
 * leg's own duration counts the time it spent waiting for the other phone to be answered. A call the
 * bridge never saw connected has only the provider's word.
 */
async function talkSeconds(
  scope: BusinessScope,
  row: Bridge,
  reported: number | null,
  now: Date,
): Promise<number> {
  const [connected] = await scope.tx
    .select({ at: events.occurredAt })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, row.id),
        eq(events.type, 'bridge.advanced'),
        sql`${events.payload}->>'to' = 'connected'`,
      ),
    )
    .limit(1);
  if (!connected) return reported ?? 0;
  const measured = Math.max(0, Math.floor((now.getTime() - connected.at.getTime()) / 1000));
  return reported === null ? measured : Math.min(measured, reported);
}

/**
 * The customer has spoken with someone: the call cards that asked for it are done. With Ben or the
 * office, a new lead's call task (PRD requirement 5), "Call back now.", a booked callback and a failed
 * dial's card all close. With their handyman, "Call back now." and a failed dial's card close; a call
 * task and a callback booked with Ben are the office's own call and stand. The one place a call
 * closes Ben's cards, for a call we placed and a call that came in, and only for a call that lasted
 * `call.min_talk_seconds`: a pick-up that ends within seconds is not the conversation the card asked
 * for (the founder, 23 Nov 2026), so its cards stay.
 */
async function closeTalkedCallCards(
  scope: BusinessScope,
  row: Bridge,
  talkedSeconds: number,
  now: Date,
): Promise<void> {
  if (talkedSeconds < (await loadCallSettings(scope)).minTalkSeconds) return;
  const office = isBen(row) || !row.contractorPartyId;
  if (office && row.conversationId)
    await resolveException(scope, {
      key: exceptionKey.callTask(row.conversationId),
      resolution: 'cleared',
      by: BRIDGE,
      at: now,
    });
  await clearCallCardsOnConnect(scope, {
    conversationId: row.conversationId,
    jobId: row.jobId,
    connectedWith: office ? 'office' : 'handyman',
    by: BRIDGE,
    at: now,
  });
}

/**
 * The provider's answering-machine reading of the customer's leg, posted in the background once they
 * have been connected. A machine or a fax means Ben or the handyman reached a voicemail, not the
 * customer: the bridge is the customer's miss, so the dial's end sends the missed-call text and
 * reopens the call offer, and nothing reads the greeting as a call that happened. A person, or no
 * reading, leaves the call as it is.
 */
export async function onCustomerMachine(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  answer: AssigneeAnswer,
  deps: Pick<BridgeDeps, 'now'>,
): Promise<void> {
  if (!isMachine(answer.answeredBy)) return;
  const now = clock(deps);
  await withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, bridgeId);
    if (!row || row.direction !== 'outbound') return;
    await advance(
      scope,
      row,
      ['connecting', 'connected'],
      'customer_missed',
      { error: CUSTOMER_MACHINE },
      now,
    );
  });
}

/**
 * The office softphone dialled a number itself. Only the business's own softphone (`call.office_sip`)
 * is served; anything else, and a number that does not parse, is told so and hung up. The number is
 * rung from the business's main number, recorded with the notice as a call placed from a card is, on
 * the customer who holds it, their conversation and its job. The softphone's leg is the bridge's
 * parent, so the dial's answer, its end, the recording and the transcript take the bridge's own
 * paths. The same call asked about again is given the same dial.
 */
export async function beginOfficeDial(
  db: Database,
  context: BusinessContext,
  dialled: { callSid: string; from: string; to: string },
  deps: BridgeDeps,
): Promise<string> {
  const now = clock(deps);
  if (!dialled.callSid) return HANGUP_TWIML;
  return withBusiness(db, context, async (scope) => {
    const settings = await loadCallSettings(scope);
    if (
      !settings.officeSip ||
      !isOfficeSip(settings.officeSip, dialled.from) ||
      !dialAllowed(deps, settings.officeSip)
    )
      return sayThenHangup(settings.voice, NOT_OFFICE_LINE);
    const to = sipDialledNumber(dialled.to);
    if (!to) return sayThenHangup(settings.voice, NOT_A_NUMBER_LINE);
    const line = await businessLine(scope);
    // One of our own numbers is not a customer, and staging rings nobody off its list: nothing is kept.
    if (
      !settings.enabled ||
      !line ||
      to === line.number ||
      settings.poolNumbers.includes(to) ||
      !dialAllowed(deps, to)
    )
      return sayThenHangup(settings.voice, REFUSED_LINE);
    const again = async () => {
      const existing = await bridgeByParent(scope, dialled.callSid);
      if (!existing) return null;
      const current = await lockBridge(scope, existing.id);
      if (
        !current ||
        !isDialled(current) ||
        (current.status !== 'connecting' && current.status !== 'connected')
      )
        return HANGUP_TWIML;
      return customerDial(settings, current, to, line.number, deps.publicBaseUrl, scope.businessId);
    };
    const repeated = await again();
    if (repeated) return repeated;

    const known = await findPartyByAddress(scope, { kind: 'phone_e164', value: to });
    // Staff and handymen are not customers: asked of `can`, never read from a role's name.
    const principal = known ? await loadPrincipal(scope, known.partyId) : null;
    const colleague = !!principal && (can(principal, 'desk.view_all') || can(principal, 'offers.respond'));
    const prior = known && !colleague ? await conversationOf(scope, known.partyId) : null;
    await lockBridgeContact(scope, {
      jobId: prior?.jobId ?? null,
      customerPartyId: colleague ? null : (known?.partyId ?? null),
      conversationId: prior?.conversationId ?? null,
    });
    // One softphone, one call at a time: a retried request waits here and finds the first one's bridge.
    await scope.tx
      .select({ id: businesses.id })
      .from(businesses)
      .where(eq(businesses.id, scope.businessId))
      .for('no key update');
    const raced = await again();
    if (raced) return raced;

    let customerPartyId: string | null = null;
    let conversationId: string | null = null;
    let jobId: string | null = null;
    if (!colleague) {
      if (known && (await optOutBarring(scope, known.partyId, 'service_reply', { channel: 'call' })))
        return sayThenHangup(settings.voice, REFUSED_LINE);
      customerPartyId = known?.partyId ?? null;
      if (!customerPartyId) {
        // Nobody on record holds it: a party of its own, as an unknown caller's inbound call gets, so
        // the call has somewhere to land. Ben dialled it, so the address is not proven on any channel.
        customerPartyId = await createParty(scope, { createdFrom: 'call', by: BRIDGE });
        await addIdentifier(scope, {
          partyId: customerPartyId,
          address: { kind: 'phone_e164', value: to },
          source: 'call',
          at: now,
          by: BRIDGE,
        });
      }
      const conversation = await ensureConversation(scope, customerPartyId, BRIDGE);
      conversationId = conversation.conversationId;
      if (conversation.jobId) {
        const [job] = await scope.tx
          .select({ id: jobs.id })
          .from(jobs)
          .where(
            and(
              eq(jobs.businessId, scope.businessId),
              eq(jobs.id, conversation.jobId),
              jobInvolves(customerPartyId),
            ),
          );
        jobId = job?.id ?? null;
      }
    }
    const bridgeId = randomUUID();
    await scope.tx.insert(bridgeCalls).values({
      id: bridgeId,
      businessId: scope.businessId,
      conversationId,
      customerPartyId,
      jobId,
      direction: 'outbound',
      status: 'connecting',
      runId: `${known ? DIALLED : DIALLED_NEW}${dialled.callSid}`,
      parentCallSid: dialled.callSid,
      // Nobody is screened: Ben chose the number himself.
      whisper: '',
      recording: settings.recording && customerPartyId ? 'pending' : null,
      occurredAt: now,
      updatedAt: now,
    });
    await appendEvent(scope, {
      type: 'bridge.opened',
      actor: BRIDGE,
      subjectId: bridgeId,
      payload: { direction: 'outbound', status: 'connecting' },
      idempotencyKey: `bridge.opened:${bridgeId}`,
      occurredAt: now,
      channel: 'call',
      ...(jobId ? { jobId } : {}),
      ...(customerPartyId ? { partyId: customerPartyId } : {}),
    });
    const opened = await lockBridge(scope, bridgeId);
    if (!opened) return HANGUP_TWIML;
    const row = await attachParentCall(scope, opened, dialled.callSid, now);
    return customerDial(settings, row, to, line.number, deps.publicBaseUrl, scope.businessId);
  });
}

/**
 * The dial to the customer ended. No answer is said to the assignee, and the customer is texted
 * once. When the assignee had already hung up, the customer is not texted.
 */
export async function onCustomerDialEnded(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  ended: CustomerDialEnd,
  deps: BridgeDeps,
): Promise<string> {
  const now = clock(deps);
  const outcome = await withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, bridgeId);
    const settings = await loadCallSettings(scope);
    if (!row) return { kind: 'hangup' as const, voice: settings.voice };
    if (row.status === 'customer_missed') return { kind: 'no-answer' as const, voice: settings.voice };
    if (row.status === 'completed' || row.status === 'failed' || row.status === 'refused')
      return { kind: 'hangup' as const, voice: settings.voice };
    const success = DIAL_CONNECTED.has(ended.dialStatus.toLowerCase()) || row.status === 'connected';
    if ((row.status === 'connecting' || row.status === 'connected') && success) {
      if (ended.dialCallSid && !row.customerCallSid)
        await note(
          scope,
          row,
          { customerCallSid: ended.dialCallSid },
          `bridge.noted:${row.id}:customer`,
          now,
        );
      return { kind: 'finish' as const, voice: settings.voice };
    }
    if (row.status === 'connecting') {
      const gone = ended.callStatus?.toLowerCase() === 'completed';
      await advance(
        scope,
        row,
        ['connecting'],
        'customer_missed',
        gone ? { error: ASSIGNEE_HUNG_UP } : {},
        now,
      );
      return gone
        ? { kind: 'hangup' as const, voice: settings.voice }
        : { kind: 'no-answer' as const, voice: settings.voice };
    }
    return { kind: 'hangup' as const, voice: settings.voice };
  });
  if (outcome.kind === 'finish') {
    await finishConnected(db, context, bridgeId, ['connecting', 'connected'], ended.durationSeconds, deps);
    return HANGUP_TWIML;
  }
  if (outcome.kind === 'no-answer') {
    await ensureMissedText(db, context, bridgeId, deps);
    await reopenOfferAfterCustomerMiss(db, context, bridgeId, deps);
    return withBusiness(db, context, async (scope) => {
      const row = await lockBridge(scope, bridgeId);
      const settings = await loadCallSettings(scope);
      if (
        !row ||
        !isBen(row) ||
        isDialledNew(row) ||
        !recordingOn(row) ||
        row.redactedAt ||
        row.error === ASSIGNEE_HUNG_UP
      )
        return sayThenHangup(outcome.voice, NO_ANSWER_LINE);
      const urls = bridgeUrls(deps.publicBaseUrl, scope.businessId, row.id);
      return voicemailTwiml({
        voice: settings.voice,
        prompt: [settings.recordingNotice, NO_ANSWER_LINE, 'Please leave a note after the tone.']
          .filter(Boolean)
          .join(' '),
        actionUrl: urls.voicemail,
        recordingStatusUrl: urls.recordingStatus,
      });
    });
  }
  return HANGUP_TWIML;
}

/** Who is on channel 0 and channel 1 of the recording: the leg already on the call comes first. */
const speakersFor = (row: Pick<Bridge, 'direction' | 'runId' | 'contractorPartyId'>): [string, string] =>
  row.direction === 'inbound'
    ? ['Customer', row.contractorPartyId ? 'Handyman' : 'Ben']
    : isBen(row)
      ? ['Ben', 'Customer']
      : ['Handyman', 'Customer'];

const enqueueCallSummary = (scope: BusinessScope, turnId: string, now: Date) =>
  enqueueJob(
    scope,
    { type: 'call.summarise', payload: { turnId }, dedupeKey: `call.summarise:${turnId}` },
    now,
  );

async function rememberTranscript(
  scope: BusinessScope,
  row: Bridge,
  text: string | null,
  now: Date,
): Promise<void> {
  if (row.redactedAt) return;
  if (row.callId) {
    const [call] = await scope.tx
      .select()
      .from(calls)
      .where(and(eq(calls.businessId, scope.businessId), eq(calls.id, row.callId)));
    if (call && !(await callContentAllowed(scope, call))) return;
  }
  if (row.customerPartyId) {
    const [party] = await scope.tx
      .select({ erasedAt: parties.erasedAt })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, row.customerPartyId)))
      .for('update');
    if (party?.erasedAt) return;
  }
  const said = text?.trim() || '';
  let turnId = row.turnId;
  if (!turnId && row.callId) {
    const [call] = await scope.tx
      .select({ turnId: calls.turnId })
      .from(calls)
      .where(and(eq(calls.businessId, scope.businessId), eq(calls.id, row.callId)))
      .limit(1);
    turnId = call?.turnId ?? null;
  }
  const [existingTurn] = turnId
    ? await scope.tx
        .select({ body: turns.body, redactedAt: turns.redactedAt })
        .from(turns)
        .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)))
        .for('update')
    : [];
  if (existingTurn?.redactedAt) return;
  let conversationId = row.conversationId;
  if (!conversationId && row.customerPartyId) {
    const conversation = await ensureConversation(scope, row.customerPartyId, BRIDGE);
    conversationId = conversation.conversationId;
    if (row.jobId) await linkConversationJob(scope, { conversationId, jobId: row.jobId, by: BRIDGE });
  }
  // The transcript's words are kept on the call's turn (and the case file's copy), which is where
  // retention and erasure remove them. No `voice_note_transcript` document is recorded for them: no
  // file is ever written, so the row would stand for nothing. A bridge transcribed before this
  // carries its old row's id, which its events go on naming.
  const documentId = row.transcriptDocumentId ?? null;
  if (turnId && said) {
    if (existingTurn && !existingTurn.body.trim()) {
      await scope.tx
        .update(turns)
        .set({ body: said, jobId: row.jobId })
        .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
      await appendEvent(scope, {
        type: 'turn.transcript_recorded',
        actor: BRIDGE,
        subjectId: turnId,
        payload: documentId ? { documentId } : {},
        idempotencyKey: `turn.transcript_recorded:${row.id}`,
        occurredAt: now,
        channel: 'call',
        ...(row.jobId ? { jobId: row.jobId } : {}),
        ...(row.customerPartyId ? { partyId: row.customerPartyId } : {}),
      });
      await enqueueCallSummary(scope, turnId, now);
    }
  } else if (!turnId && conversationId) {
    turnId = randomUUID();
    const partyIdentifierId = row.customerPartyId ? await phoneIdentifier(scope, row.customerPartyId) : null;
    await scope.tx.insert(turns).values({
      id: turnId,
      businessId: scope.businessId,
      conversationId,
      direction: 'inbound',
      channel: 'call',
      partyIdentifierId,
      status: 'received',
      body: said,
      deliveryId: `bridge:${row.id}`,
      jobId: row.jobId,
      retentionClass: 'conversation',
      occurredAt: now,
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      actor: BRIDGE,
      subjectId: turnId,
      payload: { conversationId, direction: 'inbound', channel: 'call' },
      idempotencyKey: `turn.recorded:bridge:${row.id}`,
      occurredAt: now,
      channel: 'call',
      ...(row.jobId ? { jobId: row.jobId } : {}),
      ...(row.customerPartyId ? { partyId: row.customerPartyId } : {}),
    });
    if (said) await enqueueCallSummary(scope, turnId, now);
  }
  if (row.callId && turnId) await pointCallAtTurn(scope, row, turnId, documentId, now);
  // The handyman's call: what was agreed goes on the job's file, for the desk's next reply to her.
  if (turnId && said) await noteHandymanCallOnFile(scope, row, turnId, said, now);
  const recording: BridgeRecording | null = row.recording
    ? said
      ? 'transcribed'
      : row.recording === 'transcribed'
        ? 'transcribed'
        : 'untranscribed'
    : null;
  await scope.tx
    .update(bridgeCalls)
    .set({
      ...(conversationId && conversationId !== row.conversationId ? { conversationId } : {}),
      ...(turnId && turnId !== row.turnId ? { turnId } : {}),
      ...(recording !== row.recording ? { recording } : {}),
      updatedAt: now,
    })
    .where(own(scope, row.id));
  await appendEvent(scope, {
    type: 'bridge.transcribed',
    actor: BRIDGE,
    subjectId: row.id,
    payload: documentId ? { documentId } : {},
    idempotencyKey: `bridge.transcribed:${row.id}${said ? '' : ':empty'}`,
    occurredAt: now,
    channel: 'call',
    ...(row.jobId ? { jobId: row.jobId } : {}),
    ...(row.customerPartyId ? { partyId: row.customerPartyId } : {}),
  });
  // No words is no card: a copy or a transcription that fails is retried, and only the queue giving
  // up puts the call on Ben's desk (`escalateCallRecordingInScope`).
  if (recording === 'transcribed' && row.recording === 'untranscribed' && row.callId)
    await resolveException(scope, {
      key: exceptionKey.callToReconcile(row.callId),
      resolution: 'reconciled',
      by: BRIDGE,
      at: now,
    });
}

async function pointCallAtTurn(
  scope: BusinessScope,
  row: Bridge,
  turnId: string,
  documentId: string | null,
  now: Date,
): Promise<void> {
  if (!row.callId) return;
  const [call] = await scope.tx
    .select({ status: calls.status, turnId: calls.turnId })
    .from(calls)
    .where(and(eq(calls.businessId, scope.businessId), eq(calls.id, row.callId)))
    .for('update')
    .limit(1);
  // A voicemail is on a call nobody answered: it gets its words, and stays a missed call.
  const ends = row.status === 'completed' && call?.status !== 'completed';
  if (!call || (call.turnId === turnId && (call.status === 'completed' || !ends))) return;
  await scope.tx
    .update(calls)
    .set({
      turnId,
      ...(ends ? { status: 'completed' satisfies CallStatus, endedAt: now } : {}),
    })
    .where(and(eq(calls.businessId, scope.businessId), eq(calls.id, row.callId)));
  if (call.turnId !== turnId) {
    await appendEvent(scope, {
      type: 'call.transcript_attached',
      actor: BRIDGE,
      subjectId: row.callId,
      payload: documentId ? { turnId, documentId } : { turnId },
      idempotencyKey: `call.transcript_attached:${row.callId}`,
      occurredAt: now,
      channel: 'call',
      ...(row.jobId ? { jobId: row.jobId } : {}),
      ...(row.customerPartyId ? { partyId: row.customerPartyId } : {}),
    });
  }
  if (ends) {
    await appendEvent(scope, {
      type: 'call.status_changed',
      actor: BRIDGE,
      subjectId: row.callId,
      payload: { from: call.status, to: 'completed' },
      idempotencyKey: `call.status_changed:${row.callId}:completed`,
      occurredAt: now,
      channel: 'call',
    });
  }
}

/** The handyman's first name, as a customer is told it, or null when he has none on record. */
async function handymanFirstName(
  scope: BusinessScope,
  contractorPartyId: string | null,
): Promise<string | null> {
  if (!contractorPartyId) return null;
  const [handyman] = await scope.tx
    .select({ name: parties.displayName, erasedAt: parties.erasedAt })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, contractorPartyId)));
  return handyman && !handyman.erasedAt ? greetingFirstName(handyman.name) : null;
}

/**
 * Her call did not reach the handyman on her job: he did not take it, or was on another call. He is
 * told she rang, with a link to the job, where his Call is (`customer_rang`). Never her words or her
 * number. The customer's text says he has been told, so this is queued in the transaction that made
 * the call a miss.
 */
async function tellHandymanCustomerRang(
  scope: BusinessScope,
  bridge: { id: string; jobId: string; contractorPartyId: string },
  now: Date,
): Promise<void> {
  await enqueueJob(
    scope,
    {
      type: 'handyman.notify',
      payload: {
        jobId: bridge.jobId,
        contractorPartyId: bridge.contractorPartyId,
        kind: 'customer_rang',
        subjectId: bridge.id,
      },
      dedupeKey: `handyman.customer_rang:${bridge.id}`,
    },
    now,
  );
}

/** How long after the call his ping waits, so the words are usually on his chat when he opens it. */
const OFFICE_CALL_NOTICE_DELAY_MS = 3 * 60_000;

/**
 * Her call to the business number on a job a handyman holds, answered by the office: he is told, with
 * a link to the job's chat, where the call and what was said are (`office_took_call`). Never her words
 * or her number. A recorded call waits a few minutes for its transcript; an unrecorded one goes now.
 */
async function tellHandymanOfficeTook(scope: BusinessScope, bridge: Bridge, now: Date): Promise<void> {
  if (bridge.direction !== 'inbound' || bridge.contractorPartyId || !bridge.jobId) return;
  const [lead] = await scope.tx
    .select({ contractorPartyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, bridge.jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    )
    .limit(1);
  if (!lead) return;
  await enqueueJob(
    scope,
    {
      type: 'handyman.notify',
      payload: {
        jobId: bridge.jobId,
        contractorPartyId: lead.contractorPartyId,
        kind: 'office_took_call',
        subjectId: bridge.id,
      },
      dedupeKey: `handyman.office_took_call:${bridge.id}`,
      ...(bridge.recording ? { runAt: new Date(now.getTime() + OFFICE_CALL_NOTICE_DELAY_MS) } : {}),
    },
    now,
  );
}

async function finishConnected(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  from: readonly BridgeStatus[],
  durationSeconds: number | null,
  deps: BridgeDeps,
): Promise<void> {
  const now = clock(deps);
  await withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, bridgeId);
    if (!row || !from.includes(row.status)) return;
    const duration = durationSeconds !== null && durationSeconds >= 0 ? Math.floor(durationSeconds) : null;
    const talked = await talkSeconds(scope, row, duration, now);
    const finished = await advance(
      scope,
      row,
      from,
      'completed',
      duration !== null ? { durationSeconds: duration } : {},
      now,
    );
    // The call is over and its length is known: only now is it the call a card asked for, or not.
    await closeTalkedCallCards(scope, finished, talked, now);
    await rememberTranscript(scope, finished, null, now);
    const [completed] = await scope.tx
      .select({ turnId: bridgeCalls.turnId })
      .from(bridgeCalls)
      .where(own(scope, finished.id));
    if (
      finished.direction === 'inbound' &&
      finished.conversationId &&
      finished.customerPartyId &&
      !(await phoneOf(scope, finished.customerPartyId))
    )
      await raiseWithheldCard(
        scope,
        { ...finished, conversationId: finished.conversationId, turnId: completed?.turnId ?? null },
        now,
      );
    if (completed?.turnId) await reconcileInboundCallCard(scope, completed.turnId, finished.jobId, now);
    await tellHandymanOfficeTook(scope, finished, now);
    if (completed?.turnId)
      await appendEvent(scope, {
        type: 'turn.call_completed',
        actor: BRIDGE,
        subjectId: completed.turnId,
        payload: {},
        idempotencyKey: `turn.call_completed:${finished.id}`,
        occurredAt: now,
        channel: 'call',
        ...(finished.jobId ? { jobId: finished.jobId } : {}),
        ...(finished.customerPartyId ? { partyId: finished.customerPartyId } : {}),
      });
  });
}

/**
 * The one text after a call did not connect: the missed-call text for an inbound call, the
 * customer-missed text for a call Ben or the handyman placed. A retry finds it and does not send it
 * again.
 *
 * WP2 and PRD requirement 4: the line type is read first, and a number that is not a mobile gets
 * nothing (Ben's card still stands). An inbound miss and Ben's missed call go as free text in Ben's
 * own words while the customer's WhatsApp window is open (the captain, 23 Oct 2026: "if we are
 * already within the 24 hour window we can send freeform"). With it shut they go as the approved
 * utility template naming the call, by WhatsApp, with the gate falling back to the same words by SMS
 * only when the number is not on WhatsApp. Until that template is approved and configured
 * (`PROPOSED_TEMPLATES`), nothing is sent and a held item is raised for Ben.
 */
async function ensureMissedText(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  deps: BridgeDeps,
): Promise<boolean> {
  const now = clock(deps);
  const cue = await withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, bridgeId);
    if (!row) return { send: false as const, sent: false };
    if (row.missedTextTurnId) return { send: false as const, sent: true };
    // A booked callback's follow-up call: they were texted when they missed the call it follows, a
    // minute ago, and the same text again would say nothing new (rule C17).
    if (isCallbackFollowUpRun(row.runId)) return { send: false as const, sent: true };
    // Their voicemail answering is a miss like no answer: they are texted (`onCustomerMachine`).
    if (!textFollowsMiss(row) || !row.customerPartyId) return { send: false as const, sent: false };
    if (await isSpamParty(scope, row.customerPartyId)) return { send: false as const, sent: false };
    // A number Ben dialled that nobody on record held: we do not know who they are, so no text.
    if (isDialledNew(row)) return { send: false as const, sent: false };
    const settings = await loadCallSettings(scope);
    const phone = await phoneOf(scope, row.customerPartyId);
    // A withheld caller has no number to text: their card says so.
    if (!phone) return { send: false as const, sent: false };
    const [person] = await scope.tx
      .select({ name: parties.displayName })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, row.customerPartyId)));
    const [job] = row.jobId
      ? await scope.tx
          .select({ title: objectives.title })
          .from(jobs)
          .innerJoin(
            objectives,
            and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
          )
          .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, row.jobId)))
      : [];
    const name = person?.name.trim();
    // Her call was to the handyman on her job: the text says he has been told, and promises no
    // call from the office, which holds no card for it.
    const handymans = row.direction === 'inbound' && !!row.contractorPartyId;
    const purpose = isBen(row)
      ? BEN_MISSED_YOU_TEMPLATE
      : handymans
        ? HANDYMAN_MISSED_CALL_TEMPLATE
        : row.direction === 'inbound'
          ? MISSED_CALL_TEMPLATE_V2
          : null;
    const variables: Record<string, string> = handymans
      ? { '1': handymanNamed(await handymanFirstName(scope, row.contractorPartyId)) }
      : {
          '1': greetingFirstName(name) ?? '',
          '2': job?.title.trim().slice(0, 60) ?? '',
        };
    // v2 keeps sending until v3, the "we" wording, is approved and configured.
    const utilityId =
      purpose === MISSED_CALL_TEMPLATE_V2
        ? (await resolveApprovedTemplate(scope, { id: MISSED_CALL_TEMPLATE_V3, variables }))
          ? MISSED_CALL_TEMPLATE_V3
          : purpose
        : purpose;
    const utility = utilityId ? await resolveApprovedTemplate(scope, { id: utilityId, variables }) : null;
    // A call does not open the window: only the customer's own WhatsApp message does.
    const windowOpen = purpose ? await customerWhatsappWindowOpen(scope, row.customerPartyId, now) : false;
    const sentMedia = row.conversationId
      ? await scope.tx
          .select({ media: turns.media })
          .from(turns)
          .where(
            and(
              eq(turns.businessId, scope.businessId),
              eq(turns.conversationId, row.conversationId),
              eq(turns.direction, 'inbound'),
            ),
          )
      : [];
    return {
      windowOpen,
      hasMedia: sentMedia.some((t) => Array.isArray(t.media) && t.media.length > 0),
      send: true as const,
      partyId: row.customerPartyId,
      preparedThrough: await customerInputSequence(scope, row.customerPartyId),
      phone,
      jobId: row.jobId,
      conversationId: row.conversationId,
      purpose,
      utility: utility && utilityId ? { id: utilityId, body: utility.body ?? '', variables } : null,
      body: settings.customerMissedText,
      handymanLine: handymans ? handymanMissedLine(variables['1'] ?? null) : null,
    };
  });
  if (!cue.send) return cue.sent;
  const unreached = () => withBusiness(db, context, (scope) => raiseUnreachedMiss(scope, bridgeId, now));
  if (!deps.providers) {
    await unreached();
    return false;
  }
  const noteError = (code: string) =>
    withBusiness(db, context, async (scope) => {
      const row = await lockBridge(scope, bridgeId);
      if (!row || row.error || row.missedTextTurnId) return;
      await note(scope, row, { error: code }, `bridge.noted:${bridgeId}:error:${code}`, now);
    });
  // The line type first: a landline takes no WhatsApp and no SMS.
  if (cue.phone && ['landline', 'voip'].includes(await lineTypeOf(deps.providers, cue.phone))) {
    await noteError('not_mobile');
    await unreached();
    return false;
  }
  if (cue.purpose && !cue.windowOpen && !cue.utility) {
    // A missed inbound call has its one card ("Call back now."): the template not yet configured is
    // noted on the bridge, not raised as a second card.
    if (cue.purpose !== BEN_MISSED_YOU_TEMPLATE) {
      await noteError('template_unconfigured');
      await unreached();
      return false;
    }
    await withBusiness(db, context, async (scope) => {
      await raiseException(scope, {
        kind: 'held',
        reason: 'call_template_unconfigured',
        context: {},
        key: `call_template:${bridgeId}`,
        jobId: cue.jobId,
        conversationId: cue.conversationId,
        by: BRIDGE,
        at: now,
      });
    });
    return false;
  }
  const message = cue.windowOpen
    ? {
        channel: 'whatsapp' as const,
        body:
          cue.handymanLine ??
          (cue.purpose === BEN_MISSED_YOU_TEMPLATE ? customerMissedLine(cue.hasMedia) : INBOUND_MISSED_LINE),
      }
    : cue.utility
      ? {
          channel: 'whatsapp' as const,
          body: cue.utility.body,
          template: { id: cue.utility.id, variables: cue.utility.variables },
        }
      : { channel: 'sms' as const, body: cue.body };
  const result = await sendMessage(
    db,
    context,
    {
      sender: 'system.call_bridge',
      preparedThrough: cue.preparedThrough,
      approver: BRIDGE,
      toPartyId: cue.partyId,
      ...message,
      idempotencyKey: `call.missed_text:${bridgeId}`,
      ...(cue.jobId ? { jobId: cue.jobId } : {}),
    },
    { providers: deps.providers, ...(deps.now ? { now: deps.now } : {}) },
  );
  if (result.outcome === 'sent') {
    await withBusiness(db, context, async (scope) => {
      const row = await lockBridge(scope, bridgeId);
      if (!row || row.missedTextTurnId) return;
      await note(
        scope,
        row,
        { missedTextTurnId: result.turnId },
        `bridge.noted:${bridgeId}:missed-text`,
        now,
      );
    });
    return true;
  }
  if (result.outcome === 'refused' || result.outcome === 'failed') {
    const code = result.outcome === 'refused' ? result.reason : 'send_failed';
    if (CODE.test(code)) await noteError(code);
    await unreached();
  }
  return false;
}

/**
 * What tells a customer that Ben missed their call-first call and its retry: his own words while
 * their WhatsApp window is open, else the approved `ben_missed_you_v3` template (the captain,
 * 23 Oct 2026). With the window shut and the template not yet approved and configured, nothing can
 * go: a held item is raised for Ben and null returned.
 */
export async function benMissedMessage(
  scope: BusinessScope,
  bridge: Pick<Bridge, 'id' | 'customerPartyId' | 'jobId' | 'conversationId'>,
  words: string,
  now: Date,
): Promise<{
  channel: 'whatsapp';
  body: string;
  template?: { id: string; variables: Record<string, string> };
} | null> {
  if (!bridge.customerPartyId) return null;
  if (await customerWhatsappWindowOpen(scope, bridge.customerPartyId, now))
    return { channel: 'whatsapp', body: words };
  const [person] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, bridge.customerPartyId)));
  const [job] = bridge.jobId
    ? await scope.tx
        .select({ title: objectives.title })
        .from(jobs)
        .innerJoin(
          objectives,
          and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
        )
        .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, bridge.jobId)))
    : [];
  const name = person?.name.trim();
  const variables = {
    '1': greetingFirstName(name) ?? '',
    '2': job?.title.trim().slice(0, 60) ?? '',
  };
  const utility = await resolveApprovedTemplate(scope, { id: BEN_MISSED_YOU_TEMPLATE, variables });
  if (utility)
    return {
      channel: 'whatsapp',
      body: utility.body ?? '',
      template: { id: BEN_MISSED_YOU_TEMPLATE, variables },
    };
  await raiseException(scope, {
    kind: 'held',
    reason: 'call_template_unconfigured',
    context: {},
    key: `call_template:${bridge.id}`,
    jobId: bridge.jobId,
    conversationId: bridge.conversationId,
    by: BRIDGE,
    at: now,
  });
  return null;
}

/**
 * The customer did not answer Ben's call: the offer on their conversation stands again, so "ring me
 * now" in their reply is read, as `recordBenMissed` does when Ben missed it. A concurrent save of
 * the conversation is retried once.
 */
async function reopenOfferAfterCustomerMiss(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  deps: BridgeDeps,
): Promise<void> {
  const now = clock(deps);
  const reopen = () =>
    withBusiness(db, context, async (scope) => {
      const row = await lockBridge(scope, bridgeId);
      if (!row || !isBen(row) || row.status !== 'customer_missed') return;
      const held = await storedCallFile(scope, row);
      if (!held?.file.callOffer) return;
      const offer = held.file.callOffer;
      let offeredBridgeId = row.id;
      if (offer.takenAs === 'now' && offer.bridgeId && offer.bridgeId !== row.id) {
        const original = await lockBridge(scope, offer.bridgeId);
        if (!original?.runId || !row.runId || benRetryRun(original.runId) !== row.runId.slice(4)) return;
        offeredBridgeId = original.id;
      }
      if (!recordCustomerMissed(offer, now, offeredBridgeId)) return;
      await saveCaseFile(scope, held, { by: BRIDGE, now });
    });
  try {
    await reopen();
  } catch (error) {
    if (!(error instanceof CaseFileConflictError)) throw error;
    await reopen();
  }
}

/** Whether an inbound call at `at` rings nobody because the line is closed. */
function closedFor(settings: CallSettings, at: Date): boolean {
  return settings.inboundHours === 'office' && outOfCallHours(at);
}

/** What a caller nobody answered hears: when we will ring back if we are closed, and whether a message went. */
function missedWords(
  settings: CallSettings,
  sent: boolean,
  startedAt: Date | null,
  handyman: { firstName: string | null; busy: boolean } | null = null,
): string {
  // Her handyman's miss: he is told and the call back is his, whether or not a message could go.
  if (handyman) return (handyman.busy ? handymanBusyLine : handymanMissedLine)(handyman.firstName);
  if (startedAt && closedFor(settings, startedAt)) {
    const opens = callHoursReopen(startedAt);
    return sent ? closedAndTextedLine(opens) : closedLine(opens);
  }
  return sent ? MISSED_AND_TEXTED_LINE : MISSED_LINE;
}

/**
 * Dial one leg of an inbound call. The office leg is joined the moment it answers (`onOfficeAnswered`)
 * and is told who is calling by a push alert as it starts ringing; a handyman's leg is screened
 * (`onBridgeWhisper`), since his mobile's voicemail would otherwise take the caller. The caller hears
 * ringing straight away: nothing is said first unless a recording notice is set.
 */
async function inboundDial(
  scope: BusinessScope,
  row: Bridge,
  leg: 'assignee' | 'business',
  to: string,
  deps: BridgeDeps,
): Promise<string | null> {
  const settings = await loadCallSettings(scope);
  const line = await businessLine(scope);
  if (!line || to === line.number || !dialAllowed(deps, to)) return null;
  const urls = bridgeUrls(deps.publicBaseUrl, scope.businessId, row.id);
  const recorded = recordingOn(row);
  const notice = recorded ? settings.recordingNotice : '';
  if (leg === 'business') await queueCallAlert(scope, row.id, 'office_ringing', clock(deps));
  return dialTwiml({
    voice: settings.voice,
    before: notice ? [notice] : [],
    callerId: line.number,
    timeoutSeconds: leg === 'business' ? officeRingSeconds(settings, to) : ASSIGNEE_RING_SECONDS,
    actionUrl: `${urls.inboundResult}?leg=${leg}`,
    recordingStatusUrl: recorded ? urls.recordingStatus : null,
    to,
    numberUrl: leg === 'business' ? urls.direct : urls.whisper,
    statusCallbackUrl: null,
    // The office presses no key, so a handset's voicemail answering reads as the office's answer:
    // background detection tells them apart (`onOfficeMachine`). A softphone has no voicemail.
    amdStatusCallbackUrl: leg === 'business' && !to.startsWith('sip:') ? urls.amd : null,
  });
}

/** What to say or dial for a bridge that is already where it is. */
async function inboundNow(scope: BusinessScope, row: Bridge, deps: BridgeDeps): Promise<string | 'miss'> {
  if (row.status === 'missed' || row.status === 'customer_missed') return 'miss';
  if (row.status !== 'ringing_assignee' && row.status !== 'ringing_business') return HANGUP_TWIML;
  if (!(await bridgeContactAllowed(scope, row))) return HANGUP_TWIML;
  const settings = await loadCallSettings(scope);
  const leg: 'assignee' | 'business' = row.status === 'ringing_assignee' ? 'assignee' : 'business';
  const to =
    leg === 'assignee' && row.contractorPartyId
      ? await phoneOf(scope, row.contractorPartyId)
      : settings.officeLeg;
  if (!to) return HANGUP_TWIML;
  return (await inboundDial(scope, row, leg, to, deps)) ?? HANGUP_TWIML;
}

/**
 * An inbound call to the business number. It rings the office until a handyman holds the job, then
 * that handyman and nobody after him; the caller is told and texted once on a miss. A call back soon
 * after the office rang them rings the office whoever holds the job, and a call that arrives while
 * the office is on another rings nobody: the caller is told the line is busy. A call we have already
 * started returns the same instruction.
 */
export async function beginInboundCall(
  db: Database,
  context: BusinessContext,
  inbound: { callSid: string; from: string; to: string },
  deps: BridgeDeps,
): Promise<string> {
  const now = clock(deps);
  const begun = await withBusiness(db, context, async (scope) => {
    const line = await businessLine(scope);
    if (!line) return { kind: 'hangup' as const };
    const to = parsePhone(inbound.to);
    const from = parsePhone(inbound.from);
    // A call to a pool number, a business line or a handyman's masked number, is a call to the business.
    const pool = (await loadCallSettings(scope)).poolNumbers;
    const ours = (phone: string | null) => !!phone && (phone === line.number || pool.includes(phone));
    if (!ours(to) || ours(from)) return { kind: 'hangup' as const };
    const knownCustomer = from ? await findPartyByAddress(scope, { kind: 'phone_e164', value: from }) : null;
    // A handyman's masked number (PRD requirement 18): from a customer of his live job, the call is
    // about that job, and rings him first. He rings customers from the app, not his own number.
    const place =
      to && knownCustomer
        ? await placeOnMaskedLine(scope, { to, fromPartyId: knownCustomer.partyId }, now)
        : null;
    if (place?.from === 'handyman')
      return {
        kind: 'twiml' as const,
        twiml: sayThenHangup((await loadCallSettings(scope)).voice, USE_THE_APP_CALL_LINE),
      };
    const pinned = place?.from === 'customer' ? place.session : null;
    const existing = inbound.callSid ? await bridgeByParent(scope, inbound.callSid) : null;
    if (existing) {
      const current = await lockBridge(scope, existing.id);
      if (!current) return { kind: 'hangup' as const };
      if (current.status === 'missed' && current.error === OFFICE_BUSY)
        return {
          kind: 'twiml' as const,
          twiml: sayThenHangup((await loadCallSettings(scope)).voice, OFFICE_BUSY_LINE),
        };
      const instruction = await inboundNow(scope, current, deps);
      return instruction === 'miss'
        ? { kind: 'miss' as const, bridgeId: existing.id }
        : { kind: 'twiml' as const, twiml: instruction };
    }
    const settings = await loadCallSettings(scope);
    if (!settings.enabled) {
      await openInbound(scope, {
        callSid: inbound.callSid,
        now,
        settings: { ...settings, recording: false },
        line,
        customerPartyId: null,
        area: null,
        jobId: null,
        jobTitle: null,
        contractorPartyId: null,
        conversationId: null,
        status: 'failed',
        error: 'switched_off',
        assigneeTried: false,
        businessTried: false,
        closed: false,
        withheld: !parsePhone(inbound.from),
      });
      return { kind: 'hangup' as const };
    }

    let customerPartyId: string | null = knownCustomer?.partyId ?? null;
    const customerJobs = customerPartyId
      ? await scope.tx
          .select({
            id: jobs.id,
            title: objectives.title,
            address: properties.address,
            postcode: properties.postcode,
            acceptedContractorPartyId: assignments.contractorPartyId,
          })
          .from(jobs)
          .innerJoin(
            objectives,
            and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
          )
          .leftJoin(
            properties,
            and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)),
          )
          .leftJoin(
            assignments,
            and(
              eq(assignments.businessId, jobs.businessId),
              eq(assignments.jobId, jobs.id),
              eq(assignments.role, 'lead'),
              isNull(assignments.releasedAt),
            ),
          )
          .where(
            and(
              eq(jobs.businessId, scope.businessId),
              isNull(jobs.closedAt),
              eq(jobContactPartyId, customerPartyId),
              notInArray(jobs.stage, [...FINISHED_STAGES]),
            ),
          )
          .orderBy(desc(jobs.createdAt), desc(jobs.id))
      : [];
    const acceptedJobs = customerJobs.filter((candidate) => candidate.acceptedContractorPartyId);
    const unambiguous =
      new Set(acceptedJobs.map((candidate) => candidate.acceptedContractorPartyId)).size === 1;
    const calledHandyman = await handymanOnLine(scope, to!);
    const [maskedJob] =
      customerPartyId && calledHandyman
        ? await scope.tx
            .select({
              id: jobs.id,
              title: objectives.title,
              address: properties.address,
              postcode: properties.postcode,
            })
            .from(jobs)
            .innerJoin(
              objectives,
              and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
            )
            .leftJoin(
              properties,
              and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)),
            )
            .innerJoin(
              assignments,
              and(
                eq(assignments.businessId, jobs.businessId),
                eq(assignments.jobId, jobs.id),
                eq(assignments.role, 'lead'),
                eq(assignments.contractorPartyId, calledHandyman),
              ),
            )
            .where(
              and(
                eq(jobs.businessId, scope.businessId),
                eq(jobContactPartyId, customerPartyId),
                ...(pinned ? [eq(jobs.id, pinned.jobId)] : []),
              ),
            )
            .orderBy(desc(jobs.createdAt), desc(jobs.id))
            .limit(1)
        : [];
    const job = calledHandyman
      ? maskedJob
      : unambiguous
        ? acceptedJobs[0]
        : customerJobs.length === 1
          ? customerJobs[0]
          : undefined;
    const ringsLead = pinned
      ? !!job && (await acceptedLead(scope, job.id)) === pinned.contractorPartyId
      : !pool.includes(to!) && unambiguous && !!job;
    const priorLead = ringsLead && job ? await acceptedLead(scope, job.id) : null;
    if (priorLead) await closeStale(scope, priorLead, now, job!.id);
    const priorConversation = customerPartyId ? await conversationOf(scope, customerPartyId) : null;
    await lockBridgeContact(scope, {
      jobId: job?.id ?? null,
      customerPartyId,
      conversationId: priorConversation?.conversationId ?? null,
    });
    // A stop covers messages, not a call they make to us (the captain, 26 Oct 2026): they are put
    // through, and the gate sends them no text afterwards.
    if (from) {
      const arrived = await partyArrivedFrom(scope, {
        address: { kind: 'phone_e164', value: from },
        channel: 'call',
        createdFrom: 'call',
        at: now,
        by: BRIDGE,
      });
      customerPartyId = arrived.partyId;
    } else {
      // A withheld number: a party of its own with no address, so the call has somewhere to land.
      customerPartyId = await createParty(scope, {
        displayName: WITHHELD_CALLER_NAME,
        createdFrom: 'call',
        by: BRIDGE,
      });
    }

    let contractorPartyId = ringsLead && job ? await acceptedLead(scope, job.id) : null;
    if (customerPartyId && (await conversationOf(scope, customerPartyId))?.control === 'human')
      contractorPartyId = null;
    // A call back: the office rang them minutes ago, showing a business number, so this call is to the
    // office, whoever holds the job. A call to a handyman's own masked number is still to him.
    if (
      contractorPartyId &&
      customerPartyId &&
      !calledHandyman &&
      (await officeRangLately(scope, customerPartyId, settings, now))
    )
      contractorPartyId = null;
    const assigneePhone = contractorPartyId ? await phoneOf(scope, contractorPartyId) : null;
    // He is already on another call through the system (his one open bridge): hers does not ring him
    // and does not go to the office (the founder, 24 Nov 2026). It is his miss, like any other.
    const handymanBusy = !!contractorPartyId && !!(await openFor(scope, contractorPartyId));
    // Outside call hours nobody is rung: straight to the missed-call text, the voicemail and the
    // call task. With `call.inbound_hours` at `always` there is no outside.
    const closed = closedFor(settings, now);
    // A number tagged as spam rings nobody: it goes to voicemail, with no text and no card.
    const spam = !!customerPartyId && (await isSpamParty(scope, customerPartyId));
    const route =
      closed || spam
        ? ('text' as const)
        : nextInboundLeg(
            { assignee: assigneePhone, business: settings.officeLeg },
            { assignee: false, business: false },
            line.number,
            deps.dialAllowed,
          );
    // No barging: the office is on a call, so this one does not ring it.
    // A call we placed that is still waiting for Ready has rung nobody: a live caller is rung ahead of it.
    const busy = route === 'business' && (await benBusy(scope, now));
    const hisBusy = route === 'assignee' && handymanBusy;
    const leg = busy || hisBusy ? ('text' as const) : route;
    let conversationId: string | null = null;
    if (customerPartyId) {
      const existingConversation = await conversationOf(scope, customerPartyId);
      await lockBridgeContact(scope, {
        jobId: job?.id ?? null,
        customerPartyId,
        conversationId: existingConversation?.conversationId ?? null,
      });
      const conversation = await ensureConversation(scope, customerPartyId, BRIDGE);
      conversationId = conversation.conversationId;
      if (job) await linkConversationJob(scope, { conversationId, jobId: job.id, by: BRIDGE });
    }
    const status: BridgeStatus =
      leg === 'assignee' ? 'ringing_assignee' : leg === 'business' ? 'ringing_business' : 'missed';
    const bridgeId = await openInbound(scope, {
      callSid: inbound.callSid,
      now,
      settings,
      line,
      customerPartyId,
      area: job ? areaOf(job.address, job.postcode) : null,
      jobId: job?.id ?? null,
      jobTitle: job?.title ?? null,
      contractorPartyId: leg === 'assignee' || hisBusy ? contractorPartyId : null,
      conversationId,
      status,
      error: busy ? OFFICE_BUSY : hisBusy ? HANDYMAN_BUSY : null,
      assigneeTried: leg !== 'assignee',
      businessTried: leg === 'text',
      closed,
      withheld: !from,
    });
    if (!bridgeId) return { kind: 'hangup' as const };
    if (busy) {
      // They are told we will ring back, Ben has the card (`openInbound`), and the office is told now.
      await queueCallAlert(scope, bridgeId, 'office_busy', now);
      return { kind: 'twiml' as const, twiml: sayThenHangup(settings.voice, OFFICE_BUSY_LINE) };
    }
    if (hisBusy && contractorPartyId && job) {
      // The same miss as an unanswered ring: he is told she rang, and the office by the alert.
      await tellHandymanCustomerRang(scope, { id: bridgeId, jobId: job.id, contractorPartyId }, now);
      await queueCallAlert(scope, bridgeId, 'handyman_missed', now);
    }
    if (leg === 'text') return { kind: 'miss' as const, bridgeId };
    const row = await lockBridge(scope, bridgeId);
    if (!row) return { kind: 'hangup' as const };
    const dialTo = leg === 'assignee' ? assigneePhone : settings.officeLeg;
    const twiml = dialTo ? await inboundDial(scope, row, leg, dialTo, deps) : null;
    if (twiml) return { kind: 'twiml' as const, twiml };
    if (row.status === 'ringing_assignee' || row.status === 'ringing_business') {
      await advance(scope, row, [row.status], 'missed', {}, now);
    }
    return { kind: 'miss' as const, bridgeId };
  });
  if (begun.kind === 'miss') return missedInbound(db, context, begun.bridgeId, deps, false);
  return begun.kind === 'twiml' ? begun.twiml : HANGUP_TWIML;
}

/**
 * An inbound call nobody answered (WP2): the one missed-call text, then the caller's voicemail when
 * the call is recorded and they are still on the line. The voicemail takes the call's recording path
 * to its transcript (`noteBridgeRecording`), so it lands on their case as the call's words.
 */
async function missedInbound(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  deps: BridgeDeps,
  callerGone: boolean,
): Promise<string> {
  const sent = await ensureMissedText(db, context, bridgeId, deps);
  return withBusiness(db, context, async (scope) => {
    const settings = await loadCallSettings(scope);
    const row = await lockBridge(scope, bridgeId);
    // No call back is promised to a number tagged as spam.
    const spam = !!row?.customerPartyId && (await isSpamParty(scope, row.customerPartyId));
    const words = spam
      ? MISSED_LINE
      : missedWords(
          settings,
          sent,
          row?.occurredAt ?? null,
          row?.direction === 'inbound' && row.contractorPartyId
            ? {
                firstName: await handymanFirstName(scope, row.contractorPartyId),
                busy: row.error === HANDYMAN_BUSY,
              }
            : null,
        );
    if (callerGone || !row || !recordingOn(row) || row.redactedAt || !row.callId || !row.conversationId)
      return sayThenHangup(settings.voice, words);
    const urls = bridgeUrls(deps.publicBaseUrl, scope.businessId, row.id);
    return voicemailTwiml({
      voice: settings.voice,
      prompt: [settings.recordingNotice, words, VOICEMAIL_PROMPT].filter(Boolean).join(' '),
      actionUrl: urls.voicemail,
      recordingStatusUrl: urls.recordingStatus,
    });
  });
}

/** The caller has left their voicemail, or hung up during it. */
export async function onVoicemailLeft(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
): Promise<string> {
  return withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, bridgeId);
    if (!row) return HANGUP_TWIML;
    return sayThenHangup((await loadCallSettings(scope)).voice, 'Thank you. Goodbye.');
  });
}

/** Where a job is, coarsely: the town and the outward half of the postcode. Never the door. */
function areaOf(address: unknown, postcode: string | null): string | null {
  const town = address && typeof address === 'object' ? (address as { town?: unknown }).town : null;
  const outward = postcode?.trim().split(/\s+/)[0] ?? null;
  return [typeof town === 'string' ? town.trim() : null, outward].filter(Boolean).join(' ') || null;
}

interface OpenInbound {
  callSid: string;
  now: Date;
  settings: CallSettings;
  line: { number: string; name: string };
  customerPartyId: string | null;
  area: string | null;
  jobId: string | null;
  jobTitle: string | null;
  contractorPartyId: string | null;
  conversationId: string | null;
  status: BridgeStatus;
  error: string | null;
  assigneeTried: boolean;
  businessTried: boolean;
  /** Outside call hours: nobody was rung; numbered callers get the morning's call task. */
  closed: boolean;
  /** A withheld number: there is nobody to ring back, so no call task. */
  withheld: boolean;
}

async function openInbound(scope: BusinessScope, open: OpenInbound): Promise<string | null> {
  if (!open.callSid) return null;
  await lockBridgeContact(scope, open);
  const bridgeId = randomUUID();
  const callId = randomUUID();
  const whisper = bridgeScreen({ businessName: open.line.name, area: open.area, jobTitle: open.jobTitle });
  const [known] = await scope.tx
    .select({ id: calls.id })
    .from(calls)
    .where(and(eq(calls.businessId, scope.businessId), eq(calls.providerCallId, open.callSid)))
    .limit(1);
  let recordedCallId = known?.id ?? null;
  if (!recordedCallId) {
    recordedCallId = callId;
    await scope.tx.insert(calls).values({
      id: callId,
      businessId: scope.businessId,
      providerCallId: open.callSid,
      direction: 'inbound',
      status: 'in_progress',
      partyId: open.customerPartyId,
      conversationId: open.conversationId,
      occurredAt: open.now,
    });
    await appendEvent(scope, {
      type: 'call.recorded',
      actor: BRIDGE,
      subjectId: callId,
      payload: { direction: 'inbound', status: 'in_progress' },
      idempotencyKey: `call.recorded:${open.callSid}`,
      occurredAt: open.now,
      channel: 'call',
      ...(open.jobId ? { jobId: open.jobId } : {}),
      ...(open.customerPartyId ? { partyId: open.customerPartyId } : {}),
    });
  }
  await scope.tx.insert(bridgeCalls).values({
    id: bridgeId,
    businessId: scope.businessId,
    jobId: open.jobId,
    conversationId: open.conversationId,
    customerPartyId: open.customerPartyId,
    contractorPartyId: open.contractorPartyId,
    direction: 'inbound',
    status: open.status,
    parentCallSid: open.callSid,
    whisper,
    recording: open.settings.recording ? 'pending' : null,
    callId: recordedCallId,
    assigneeTried: open.assigneeTried,
    businessTried: open.businessTried,
    error: open.error,
    occurredAt: open.now,
    updatedAt: open.now,
    ...(TERMINAL.includes(open.status) ? { endedAt: open.now } : {}),
  });
  const ended = endedCall(open.status, open.error);
  if (ended) await closeCall(scope, { callId: recordedCallId }, ended, open.now);
  if (TERMINAL.includes(open.status))
    await noteCallEnded(
      scope,
      {
        id: bridgeId,
        direction: 'inbound',
        durationSeconds: null,
        jobId: open.jobId,
        customerPartyId: open.customerPartyId,
      },
      open.status,
      open.now,
    );
  await appendEvent(scope, {
    type: 'bridge.opened',
    actor: BRIDGE,
    subjectId: bridgeId,
    payload: { direction: 'inbound', status: open.status },
    idempotencyKey: `bridge.opened:${bridgeId}`,
    occurredAt: open.now,
    channel: 'call',
    ...(open.jobId ? { jobId: open.jobId } : {}),
    ...(open.customerPartyId ? { partyId: open.customerPartyId } : {}),
  });
  if (
    (!open.jobId || open.closed) &&
    open.customerPartyId &&
    open.conversationId &&
    !open.error &&
    !open.withheld &&
    !(await isSpamParty(scope, open.customerPartyId))
  ) {
    const [firstEnabled] = await scope.tx
      .select({ value: schema.settings.value })
      .from(schema.settings)
      .where(
        and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, 'call.first_enabled')),
      );
    if (open.closed || firstEnabled?.value !== false) {
      const row = await lockBridge(scope, bridgeId);
      const withTurn = row && (await ensureBridgeTurn(scope, row));
      if (withTurn?.turnId)
        await raiseCallTask(scope, {
          conversationId: open.conversationId,
          jobId: open.jobId,
          firstTurnId: withTurn.turnId,
          turnIds: [withTurn.turnId],
          mediaCount: 0,
          at: open.now,
          by: BRIDGE,
        });
    }
  }
  // Missed before anyone was rung (closed, no handset set, or the office on another call). A call
  // that was her handyman's (he was on another call) is his to return: nothing for Ben.
  if (open.status === 'missed' && open.conversationId && !open.contractorPartyId) {
    const [opened] = await scope.tx
      .select({ turnId: bridgeCalls.turnId })
      .from(bridgeCalls)
      .where(own(scope, bridgeId));
    await raiseInboundMissCard(
      scope,
      {
        id: bridgeId,
        jobId: open.jobId,
        customerPartyId: open.customerPartyId,
        conversationId: open.conversationId,
        turnId: opened?.turnId ?? null,
        status: open.status,
        error: open.error,
        occurredAt: open.now,
      },
      open.now,
    );
  }
  if (open.status === 'failed' && (open.jobId || open.conversationId))
    await raiseCallToReconcile(scope, {
      jobId: open.jobId,
      conversationId: open.conversationId,
      callId: recordedCallId,
      by: BRIDGE,
      at: open.now,
    });
  return bridgeId;
}

/** The inbound leg a bridge is on: the one ringing, or the one connected. */
function inboundLeg(row: Bridge): 'assignee' | 'business' | null {
  if (row.direction !== 'inbound') return null;
  if (row.status === 'ringing_assignee') return 'assignee';
  if (row.status === 'ringing_business') return 'business';
  if (row.status === 'connected') return row.contractorPartyId ? 'assignee' : 'business';
  return null;
}

/**
 * The inbound leg ended. It connected only if the office answered it or the handyman pressed 1;
 * otherwise the call is a miss and the one text is sent. No second leg is dialled: a handyman who does
 * not take his customer's call is not followed by the office (the founder, 23 Nov 2026), which is told
 * by a push alert instead. A result for a leg we have already left returns the current instruction,
 * so a retried callback cannot send the text twice.
 */
export async function onInboundDialEnded(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  leg: string,
  ended: CustomerDialEnd,
  deps: BridgeDeps,
): Promise<string> {
  const now = clock(deps);
  const outcome = await withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, bridgeId);
    const settings = await loadCallSettings(scope);
    if (!row) return { kind: 'hangup' as const, voice: settings.voice };
    const expected = inboundLeg(row);
    if (expected === null || leg !== expected) {
      const instruction = await inboundNow(scope, row, deps);
      return instruction === 'miss'
        ? { kind: 'miss' as const, bridgeId: row.id, voice: settings.voice }
        : { kind: 'twiml' as const, twiml: instruction, voice: settings.voice };
    }
    // The office's answer (`onOfficeAnswered`) or the handyman's press of 1 (`onBridgeAccepted`)
    // connected the bridge. A dial that ended without either was not taken, and is a miss.
    if (row.status === 'connected') return { kind: 'finish' as const, voice: settings.voice };
    const missed = await advance(
      scope,
      row,
      [row.status],
      'missed',
      {
        assigneeTried: row.assigneeTried || leg === 'assignee',
        businessTried: row.businessTried || leg === 'business',
      },
      now,
    );
    if (leg === 'assignee' && missed.status === 'missed') {
      if (missed.jobId && missed.contractorPartyId)
        await tellHandymanCustomerRang(
          scope,
          { id: missed.id, jobId: missed.jobId, contractorPartyId: missed.contractorPartyId },
          now,
        );
      await queueCallAlert(scope, row.id, 'handyman_missed', now);
    }
    if (leg === 'business' && missed.status === 'missed')
      await queueCallAlert(scope, row.id, 'office_missed', now);
    return { kind: 'miss' as const, bridgeId: row.id, voice: settings.voice };
  });
  if (outcome.kind === 'finish') {
    await finishConnected(
      db,
      context,
      bridgeId,
      ['ringing_business', 'connected'],
      ended.durationSeconds,
      deps,
    );
    return HANGUP_TWIML;
  }
  if (outcome.kind === 'miss')
    return missedInbound(
      db,
      context,
      outcome.bridgeId,
      deps,
      ended.callStatus?.toLowerCase() === 'completed',
    );
  return outcome.kind === 'twiml' ? outcome.twiml : HANGUP_TWIML;
}

/**
 * The recording notice, said on the dialled leg before the parties are joined, when the business has
 * set one. With none set, the default, the leg is not asked to fetch this and nothing is said.
 */
export async function onBridgeNotice(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
): Promise<string> {
  return withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, bridgeId);
    if (row && !(await bridgeContactAllowed(scope, row))) return HANGUP_TWIML;
    if (!row || !recordingOn(row)) return emptyTwiml();
    const settings = await loadCallSettings(scope);
    return settings.recordingNotice ? sayTwiml(settings.voice, settings.recordingNotice) : emptyTwiml();
  });
}

/** What a leg that has just been joined hears: the recording notice when one is set, else nothing. */
function joinedTwiml(row: Bridge, settings: CallSettings): string {
  return recordingOn(row) && settings.recordingNotice
    ? sayTwiml(settings.voice, settings.recordingNotice)
    : emptyTwiml();
}

/**
 * The office has the caller: its answer is the acceptance. The bridge is connected, and nothing is
 * closed yet (`closeTalkedCallCards` judges the call when it ends). A leg the call has already left
 * is hung up.
 */
async function officeAnswered(scope: BusinessScope, row: Bridge, now: Date): Promise<string> {
  if (row.direction !== 'inbound' || row.contractorPartyId) return HANGUP_TWIML;
  if (row.status !== 'ringing_business' && row.status !== 'connected') return HANGUP_TWIML;
  if (!(await bridgeContactAllowed(scope, row))) return HANGUP_TWIML;
  await advance(scope, row, ['ringing_business'], 'connected', {}, now);
  return joinedTwiml(row, await loadCallSettings(scope));
}

/**
 * The screen on a handyman's inbound leg: he hears which job it is and where, and presses 1 to take
 * it. His mobile has a voicemail, and a voicemail cannot press 1. The office is never screened: a
 * call still asking for its screen (one that was ringing as this was deployed) is joined on answer.
 * A leg the call has already left is hung up.
 */
export async function onBridgeWhisper(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  deps: Pick<BridgeDeps, 'publicBaseUrl' | 'now'>,
): Promise<string> {
  const now = clock(deps);
  return withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, bridgeId);
    if (!row) return emptyTwiml();
    if (row.direction !== 'inbound') return HANGUP_TWIML;
    if (row.status === 'ringing_business') return officeAnswered(scope, row, now);
    if (row.status !== 'ringing_assignee') return HANGUP_TWIML;
    if (!(await bridgeContactAllowed(scope, row))) return HANGUP_TWIML;
    const settings = await loadCallSettings(scope);
    const urls = bridgeUrls(deps.publicBaseUrl, scope.businessId, row.id);
    return screenTwiml(settings.voice, row.whisper, urls.accept);
  });
}

/**
 * The office leg answered an inbound call. Twilio fetches this on the office leg before the two are
 * joined, so the answer itself is the acceptance, for every caller (the founder, 23 Nov 2026): no
 * whisper and no key. The office hears nothing, or the recording notice when one is set.
 */
export async function onOfficeAnswered(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  deps: Pick<BridgeDeps, 'now'>,
): Promise<string> {
  const now = clock(deps);
  return withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, bridgeId);
    return row ? officeAnswered(scope, row, now) : HANGUP_TWIML;
  });
}

/**
 * The provider's reading of who answered the office's handset on an inbound call, made in the
 * background after the two were joined. A voicemail is not the office taking the call: the bridge is
 * a miss, with its card, and the greeting's leg is hung up, so the dial's end gives the caller what
 * any miss gives (`missedInbound`). Only that end sends the text when the hang-up works, so the two
 * cannot send it at once. A person, or no reading, or a call already over, is left as it is.
 */
export async function onOfficeMachine(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  answer: AssigneeAnswer,
  deps: BridgeDeps,
): Promise<void> {
  if (!isMachine(answer.answeredBy)) return;
  const now = clock(deps);
  const missed = await withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, bridgeId);
    if (!row || row.direction !== 'inbound' || row.contractorPartyId) return null;
    const moved = await advance(
      scope,
      row,
      ['ringing_business', 'connected'],
      'missed',
      { error: OFFICE_MACHINE, businessTried: true },
      now,
    );
    return moved.status === 'missed' && moved.error === OFFICE_MACHINE ? moved : null;
  });
  if (!missed) return;
  // The caller's own leg is never hung up: they are still to hear the miss and leave a message.
  const greeting = answer.callSid === missed.parentCallSid ? null : answer.callSid;
  if (!greeting || !deps.voice) {
    await ensureMissedText(db, context, bridgeId, deps);
    return;
  }
  try {
    await deps.voice.endCall(greeting);
  } catch (error) {
    await ensureMissedText(db, context, bridgeId, deps);
    throw error;
  }
}

/**
 * Whether the office's voicemail answered this call. The dial's recording is then of the greeting,
 * and the caller's own message is the recording made after it.
 */
export async function officeVoicemailAnswered(scope: BusinessScope, parentCallSid: string): Promise<boolean> {
  return (await bridgeByParent(scope, parentCallSid))?.error === OFFICE_MACHINE;
}

/**
 * A key was pressed on a handyman's inbound screen. A 1 connects him; anything else hangs his leg up
 * and the call is a miss. The office's legs have no screen: a press from a call that was at one as
 * this was deployed is taken as its answer.
 */
export async function onBridgeAccepted(
  db: Database,
  context: BusinessContext,
  bridgeId: string,
  digits: string,
  deps: Pick<BridgeDeps, 'now'> & Partial<Pick<BridgeDeps, 'publicBaseUrl' | 'dialAllowed'>>,
): Promise<string> {
  const now = clock(deps);
  return withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, bridgeId);
    if (!row || digits.trim() !== '1') return HANGUP_TWIML;
    if (isBen(row)) {
      if (row.status !== 'ringing_assignee' || deps.publicBaseUrl === undefined) return HANGUP_TWIML;
      if (!(await bridgeContactAllowed(scope, row))) return HANGUP_TWIML;
      return connectCustomer(
        scope,
        row,
        { publicBaseUrl: deps.publicBaseUrl, ...(deps.dialAllowed ? { dialAllowed: deps.dialAllowed } : {}) },
        now,
      );
    }
    if (row.direction !== 'inbound') return HANGUP_TWIML;
    if (!row.contractorPartyId) return officeAnswered(scope, row, now);
    if (row.status !== 'ringing_assignee' && row.status !== 'connected') return HANGUP_TWIML;
    if (!(await bridgeContactAllowed(scope, row))) return HANGUP_TWIML;
    await advance(scope, row, ['ringing_assignee'], 'connected', {}, now);
    return joinedTwiml(row, await loadCallSettings(scope));
  });
}

/**
 * Attach the provider leg's recording document to the bridge. With a transcriber, require bridge
 * completion before filling an empty turn; throw while waiting or on provider failure so the
 * recording worker retries. The callback attaches without a transcriber, before storage completes.
 */
export async function noteBridgeRecording(
  db: Database,
  context: BusinessContext,
  providerCallId: string,
  deps: BridgeDeps,
): Promise<void> {
  const now = clock(deps);
  const plan = await withBusiness(db, context, async (scope) => {
    const [call] = await scope.tx
      .select({ id: calls.id, recordingDocumentId: calls.recordingDocumentId })
      .from(calls)
      .where(and(eq(calls.businessId, scope.businessId), eq(calls.providerCallId, providerCallId)))
      .limit(1);
    if (!call?.recordingDocumentId) return null;
    const [found] = await scope.tx
      .select()
      .from(bridgeCalls)
      .where(
        and(
          eq(bridgeCalls.businessId, scope.businessId),
          or(
            eq(bridgeCalls.parentCallSid, providerCallId),
            eq(bridgeCalls.customerCallSid, providerCallId),
            eq(bridgeCalls.callId, call.id),
          ),
        ),
      )
      .limit(1);
    if (!found) return null;
    let row = await lockBridge(scope, found.id);
    if (!row || row.redactedAt) return null;
    if (row.recording === 'pending' || row.recordingDocumentId !== call.recordingDocumentId) {
      await note(
        scope,
        row,
        {
          recordingDocumentId: call.recordingDocumentId,
          ...(row.recording === 'pending' ? { recording: 'recorded' as const } : {}),
          ...(row.callId ? {} : { callId: call.id }),
        },
        `bridge.noted:${row.id}:recording`,
        now,
      );
      row = {
        ...row,
        recordingDocumentId: call.recordingDocumentId,
        recording: row.recording === 'pending' ? 'recorded' : row.recording,
        callId: row.callId ?? call.id,
      };
    }
    if (!row.recording || row.recording === 'transcribed') return null;
    // A missed inbound call's recording is the caller's voicemail: its words are read the same way.
    const voicemail =
      (row.direction === 'inbound' && row.status === 'missed') ||
      (isBen(row) && row.status === 'customer_missed');
    if (row.status !== 'completed' && !voicemail) {
      if (deps.transcriber) throw new Error('recording bridge has not completed');
      return null;
    }
    const body = row.turnId
      ? (
          await scope.tx
            .select({ body: turns.body })
            .from(turns)
            .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, row.turnId)))
            .limit(1)
        )[0]?.body
      : '';
    if (body?.trim()) return null;
    return { ...row, keyterms: (await loadCallSettings(scope)).keyterms };
  });
  if (!plan || !deps.transcriber) return;
  const text = await deps.transcriber.transcribe({
    bridgeId: plan.id,
    recordingDocumentId: plan.recordingDocumentId,
    speakers: speakersFor(plan),
    keyterms: plan.keyterms,
  });
  const said = text?.trim() ? text : null;
  await withBusiness(db, context, async (scope) => {
    const row = await lockBridge(scope, plan.id);
    if (!row || row.recording === 'transcribed' || (!said && row.recording === 'untranscribed')) return;
    await rememberTranscript(scope, { ...row, recordingDocumentId: plan.recordingDocumentId }, said, now);
  });
}

/**
 * THE CALL ALERT: a push notification to the office about a call, in place of a whisper (the founder,
 * 23 Nov 2026). Nobody is spoken to before a call is connected, so who is ringing is told here.
 *
 *   office_ringing   the office leg of a call has started ringing (a call that came in, or one the
 *                    system placed for the office)
 *   handyman_missed  a customer rang the handyman on their job and he did not take it, or was already
 *                    on another call; the call does not go on to the office, so this is how the
 *                    office knows
 *   office_busy      a caller rang while the office was on another call and was told we will ring back
 *   office_heads_up  a call the system will place for the office: it rings only after Ready (the
 *                    emergency-priority push acknowledged, or the desk's Ring me now), and a heads-up
 *                    nobody taps in `call.heads_up_seconds` is a miss (the captain, HAO-711)
 *   office_missed    the office did not take a call: no Ready in time, or the ring went unanswered
 *   customer_no_answer  the customer did not answer a call we placed for the office
 *
 * The alert says who is calling (their name, or "New caller"), the job in one line, where the job
 * has got to, the chat so far (their last message for the kinds where no call is starting at the
 * office), and a link that opens them on the desk (`app.public_origin`): the
 * job's page when they have a job, else their newest open card, else the desk.
 *
 * It is a queue job (`call.alert`), put on the queue in the transaction that changed the call, so it
 * never delays the instructions the phone network is waiting for, and one bridge and kind is sent
 * once. A ringing alert also raises Ben's `call_thread` card: the same chat on the desk (HAO-503 H6). Who is told is the setting `call.alert_pushover_keys`; the provider's token is the host's
 * (`PUSHOVER_APP_TOKEN`). With no provider or nobody to tell it does nothing.
 *
 * This is the one door a push leaves through: the lint refuses `sendPush` anywhere else. It is not
 * the outbound gate, which sends a party a message on their channel under consent and window rules;
 * a push goes to staff devices and is on no conversation. The alert's words are personal data sent
 * to the provider (docs/compliance/processors.md) and are kept nowhere here: the event records the
 * kind and the counts only.
 *
 * Proved by call-alert.test.ts.
 */
import {
  knownName,
  greetingFirstName,
  systemActor,
  type CallAlertKind,
  type JobStage,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { raiseException } from '@handy-os/desk';
import { addressesOfParty } from '@handy-os/identity';
import { and, desc, eq, isNull, ne } from 'drizzle-orm';
import { chatSoFar } from './call-thread';
import { loadCallSettings } from './call-settings';
import { originOf } from './handyman-notice';
import type { PushMessage, PushProvider } from './providers/pushover';

const { bridgeCalls, conversations, events, exceptions, jobs, objectives, parties, properties, turns } =
  schema;

const ALERT = systemActor('call_alert');

/** Pushover repeats an unacknowledged heads-up this often; 30 s is the least it allows. */
const HEADS_UP_REPEAT_SECONDS = 30;
/** How often a waiting call's heads-up is read for its acknowledgement. */
export const READY_POLL_SECONDS = 5;

/** The longest quote of the customer's last message an alert carries. */
const LAST_MESSAGE_MAX = 240;

/** The longest one message of the chat is quoted in a ringing alert, and all of them together (Pushover's body is 1,024). */
const THREAD_LINE_MAX = 160;
const THREAD_TOTAL_MAX = 640;

/** The chat as short lines, the newest kept first when it does not all fit, shown oldest first. */
function threadLines(thread: Array<{ from: 'customer' | 'us'; text: string }>): string[] {
  const lines: string[] = [];
  let used = 0;
  for (const message of [...thread].reverse()) {
    const line = `${message.from === 'customer' ? 'Customer' : 'We'}: ${oneLine(message.text, THREAD_LINE_MAX)}`;
    if (used + line.length > THREAD_TOTAL_MAX && lines.length) break;
    lines.push(line);
    used += line.length;
  }
  return lines.reverse();
}

/** Where a job has got to, as the office would say it. */
const STAGE_WORDS: Record<JobStage, string> = {
  enquiry: 'New enquiry',
  scoping: 'Being scoped',
  chat_scoping: 'Being scoped',
  quoted: 'Quoted',
  accepted: 'Accepted',
  scheduled: 'Booked',
  in_progress: 'In progress',
  verifying: 'Being checked',
  done: 'Done',
  closed: 'Closed',
  cancelled: 'Cancelled',
  not_serviceable: 'Not serviceable',
};

export interface CallAlertDeps {
  /** The push provider. Absent or null (no token configured), nothing is sent. */
  push?: PushProvider | null;
  now?: () => Date;
}

export type CallAlertResult =
  | { outcome: 'sent'; recipients: number; delivered: number }
  | {
      outcome: 'skipped';
      reason: 'no_provider' | 'no_recipients' | 'no_bridge' | 'already_sent' | 'unreachable';
    };

const alertKey = (bridgeId: string, kind: CallAlertKind) => `call.alert:${bridgeId}:${kind}`;

/** Put the alert on the queue, in the caller's transaction. The same bridge and kind is queued once. */
export async function queueCallAlert(
  scope: BusinessScope,
  bridgeId: string,
  kind: CallAlertKind,
  now: Date,
): Promise<void> {
  await enqueueJob(
    scope,
    { type: 'call.alert', payload: { bridgeId, kind }, dedupeKey: alertKey(bridgeId, kind) },
    now,
  );
  // A heads-up's card carries the Ring me now button, so it goes up even when there is no chat.
  if (kind === 'office_ringing' || kind === 'office_heads_up')
    await raiseCallThreadCard(scope, bridgeId, now, kind === 'office_heads_up');
}

/**
 * Claim the one ring of a call that waits for Ready. The first to enqueue it decides: the phone
 * rings, or the call is a miss (`expired`). A later claim finds the key taken and returns false.
 */
export async function claimRing(
  scope: BusinessScope,
  bridgeId: string,
  via: 'ready' | 'button' | 'direct' | 'expired',
  now: Date,
): Promise<boolean> {
  const { enqueued } = await enqueueJob(
    scope,
    { type: 'call.ring', payload: { bridgeId, via }, dedupeKey: `call.ring:${bridgeId}` },
    now,
  );
  return enqueued;
}

/**
 * Ben's card for a call that is starting: the chat so far, on his desk beside the push. A call with
 * no chat before it has nothing to show, so no card. One call is one card (its key names the bridge).
 */
async function raiseCallThreadCard(
  scope: BusinessScope,
  bridgeId: string,
  now: Date,
  always: boolean,
): Promise<void> {
  const [bridge] = await scope.tx
    .select({
      conversationId: bridgeCalls.conversationId,
      jobId: bridgeCalls.jobId,
      occurredAt: bridgeCalls.occurredAt,
    })
    .from(bridgeCalls)
    .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.id, bridgeId)));
  if (!bridge?.conversationId) return;
  if (!always && !(await chatSoFar(scope, bridge.conversationId, bridge.occurredAt, 1)).length) return;
  await raiseException(scope, {
    kind: 'held',
    reason: 'call_thread',
    context: {},
    key: `call_thread:${bridgeId}`,
    jobId: bridge.jobId,
    conversationId: bridge.conversationId,
    urgency: 90,
    by: ALERT,
    at: now,
  });
}

/** Where a job is, coarsely: the town and the outward half of the postcode. Never the door. */
function areaOf(address: unknown, postcode: string | null): string | null {
  const town = address && typeof address === 'object' ? (address as { town?: unknown }).town : null;
  const outward = postcode?.trim().split(/\s+/)[0] ?? null;
  return [typeof town === 'string' ? town.trim() : null, outward].filter(Boolean).join(' ') || null;
}

const oneLine = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/** The alert's words for one bridge, read from the record. Null when the bridge is not there. */
export async function callAlertWords(
  scope: BusinessScope,
  bridgeId: string,
  kind: CallAlertKind,
): Promise<Omit<PushMessage, 'userKey'> | null> {
  const [bridge] = await scope.tx
    .select()
    .from(bridgeCalls)
    .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.id, bridgeId)));
  if (!bridge) return null;
  const [conversation] = bridge.conversationId
    ? await scope.tx
        .select({ jobId: conversations.jobId })
        .from(conversations)
        .where(
          and(eq(conversations.businessId, scope.businessId), eq(conversations.id, bridge.conversationId)),
        )
    : [];
  const jobId = bridge.jobId ?? conversation?.jobId ?? null;
  const [customer] = bridge.customerPartyId
    ? await scope.tx
        .select({ name: parties.displayName })
        .from(parties)
        .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, bridge.customerPartyId)))
    : [];
  const numbered =
    !!bridge.customerPartyId &&
    (await addressesOfParty(scope, bridge.customerPartyId)).some((address) => address.kind === 'phone_e164');
  const caller = !numbered ? 'Withheld number' : (knownName(customer?.name) ?? 'New caller');
  const [job] = jobId
    ? await scope.tx
        .select({
          title: objectives.title,
          stage: jobs.stage,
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
        .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    : [];
  const [handyman] =
    kind === 'handyman_missed' && bridge.contractorPartyId
      ? await scope.tx
          .select({ name: parties.displayName })
          .from(parties)
          .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, bridge.contractorPartyId)))
      : [];
  // Their last written message: a call's own turn is this call, or a transcript, not a message.
  const [last] = bridge.conversationId
    ? await scope.tx
        .select({ body: turns.body })
        .from(turns)
        .where(
          and(
            eq(turns.businessId, scope.businessId),
            eq(turns.conversationId, bridge.conversationId),
            eq(turns.direction, 'inbound'),
            ne(turns.channel, 'call'),
            ne(turns.body, ''),
            isNull(turns.redactedAt),
          ),
        )
        .orderBy(desc(turns.occurredAt), desc(turns.id))
        .limit(1)
    : [];
  // A call starting is the moment Ben most needs the chat before it; the others keep the last line.
  const thread =
    (kind === 'office_ringing' || kind === 'office_heads_up') && bridge.conversationId
      ? await chatSoFar(scope, bridge.conversationId, bridge.occurredAt)
      : [];
  const [card] =
    !jobId && bridge.conversationId
      ? await scope.tx
          .select({ id: exceptions.id })
          .from(exceptions)
          .where(
            and(
              eq(exceptions.businessId, scope.businessId),
              eq(exceptions.conversationId, bridge.conversationId),
              isNull(exceptions.resolvedAt),
            ),
          )
          .orderBy(desc(exceptions.raisedAt), desc(exceptions.id))
          .limit(1)
      : [];
  const origin = await originOf(scope);
  const path = jobId ? `/jobs/${jobId}` : card ? `/desk/item/${card.id}` : '/desk';

  const settings = await loadCallSettings(scope);
  const title =
    kind === 'office_ringing'
      ? bridge.direction === 'inbound'
        ? `Call: ${caller}`
        : `Calling: ${caller}`
      : kind === 'office_heads_up'
        ? `Ready to call ${caller}?`
        : kind === 'office_missed'
          ? `Missed: ${caller}`
          : kind === 'customer_no_answer'
            ? `No answer: ${caller}`
            : kind === 'handyman_missed'
              ? `${greetingFirstName(handyman?.name) ?? 'The handyman'} missed a call: ${caller}`
              : `Line busy: ${caller} rang`;
  const jobTitle = job?.title.trim();
  const area = job ? areaOf(job.address, job.postcode) : null;
  const lines = [
    ...(kind === 'office_heads_up'
      ? [
          `Tap Acknowledge when you are ready. Your phone rings then. No tap in ${settings.headsUpSeconds} seconds and the call is missed.`,
        ]
      : []),
    job
      ? oneLine(
          [jobTitle && !/^new enquiry$/i.test(jobTitle) ? jobTitle : null, area].filter(Boolean).join(', ') ||
            'New enquiry',
          120,
        )
      : 'No job on record',
    ...(job ? [STAGE_WORDS[job.stage]] : []),
    ...(thread.length
      ? ['Chat so far:', ...threadLines(thread)]
      : last?.body.trim()
        ? [`Last message: "${oneLine(last.body, LAST_MESSAGE_MAX)}"`]
        : []),
    ...(kind === 'office_busy' ? ['They were told we will ring back.'] : []),
    ...(kind === 'office_missed' ? ['Nobody took the call. The customer has been told.'] : []),
    ...(kind === 'customer_no_answer' ? ['Their phone rang out. They have been told.'] : []),
    ...(kind === 'handyman_missed' ? ['The call did not come to the office.'] : []),
  ];
  return {
    title: oneLine(title, 120),
    body: lines.join('\n'),
    ...(origin ? { url: `${origin}${path}`, urlTitle: 'Open on the desk' } : {}),
    // A live caller is ringing now, so it sounds through quiet hours too.
    urgent: kind !== 'customer_no_answer',
    ...(kind === 'office_heads_up'
      ? { emergency: { retrySeconds: HEADS_UP_REPEAT_SECONDS, expireSeconds: settings.headsUpSeconds } }
      : {}),
  };
}

/**
 * Send one call alert: the queue's handler. The read is one transaction and the sends are outside
 * it. Every recipient is tried; with none delivered it throws, so the queue tries again, and once one
 * has it the event is recorded and a retry sends nothing more.
 */
export async function sendCallAlert(
  db: Database,
  context: BusinessContext,
  alert: { bridgeId: string; kind: CallAlertKind },
  deps: CallAlertDeps,
): Promise<CallAlertResult> {
  const headsUp = alert.kind === 'office_heads_up';
  // A heads-up nobody can be sent rings the office at once: Ready is only asked for where it can be given.
  const ringAtOnce = async (reason: 'no_provider' | 'no_recipients' | 'unreachable') => {
    await withBusiness(db, context, async (scope) => {
      await claimRing(scope, alert.bridgeId, 'direct', (deps.now ?? (() => new Date()))());
    });
    return { outcome: 'skipped' as const, reason };
  };
  if (!deps.push) return headsUp ? ringAtOnce('no_provider') : { outcome: 'skipped', reason: 'no_provider' };
  const push = deps.push;
  const key = `call.alert_sent:${alert.bridgeId}:${alert.kind}`;
  const prepared = await withBusiness(db, context, async (scope) => {
    const recipients = (await loadCallSettings(scope)).alertPushoverKeys;
    if (!recipients.length) return { ok: false as const, reason: 'no_recipients' as const };
    const [sent] = await scope.tx
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.subjectId, alert.bridgeId),
          eq(events.type, 'call.alert_sent'),
          eq(events.idempotencyKey, key),
        ),
      )
      .limit(1);
    if (sent) return { ok: false as const, reason: 'already_sent' as const };
    const words = await callAlertWords(scope, alert.bridgeId, alert.kind);
    return words
      ? { ok: true as const, recipients, words }
      : { ok: false as const, reason: 'no_bridge' as const };
  });
  if (!prepared.ok) {
    if (headsUp && prepared.reason === 'no_recipients') return ringAtOnce('no_recipients');
    return { outcome: 'skipped', reason: prepared.reason };
  }
  const results = await Promise.allSettled(
    prepared.recipients.map((userKey) => push.sendPush({ ...prepared.words, userKey })),
  );
  const delivered = results.filter((result) => result.status === 'fulfilled').length;
  const receipts = results.flatMap((result) =>
    result.status === 'fulfilled' && result.value.receipt ? [result.value.receipt] : [],
  );
  if (headsUp && !receipts.length) return ringAtOnce('unreachable');
  if (!delivered) {
    const failed = results.find((result) => result.status === 'rejected');
    throw new Error('the call alert reached nobody', { cause: failed?.reason });
  }
  const now = (deps.now ?? (() => new Date()))();
  await withBusiness(db, context, async (scope) => {
    const [bridge] = await scope.tx
      .select({ jobId: bridgeCalls.jobId, customerPartyId: bridgeCalls.customerPartyId })
      .from(bridgeCalls)
      .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.id, alert.bridgeId)));
    await appendEvent(scope, {
      type: 'call.alert_sent',
      actor: ALERT,
      subjectId: alert.bridgeId,
      payload: { kind: alert.kind, recipients: prepared.recipients.length, delivered },
      idempotencyKey: key,
      occurredAt: now,
      channel: 'call',
      ...(bridge?.jobId ? { jobId: bridge.jobId } : {}),
      ...(bridge?.customerPartyId ? { partyId: bridge.customerPartyId } : {}),
    });
    // The wait for Ready starts here: the receipts are read until one is acknowledged or time is up.
    if (headsUp)
      await enqueueJob(
        scope,
        {
          type: 'call.ready_check',
          payload: { bridgeId: alert.bridgeId, receipts, round: 0 },
          dedupeKey: `call.ready_check:${alert.bridgeId}:0`,
          runAt: new Date(now.getTime() + READY_POLL_SECONDS * 1000),
        },
        now,
      );
  });
  return { outcome: 'sent', recipients: prepared.recipients.length, delivered };
}

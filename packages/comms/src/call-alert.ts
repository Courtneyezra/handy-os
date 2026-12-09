/**
 * THE CALL ALERT, and the one door a push to the office leaves through: a push notification about a call, in place of a whisper (the founder,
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
 * Two other pushes leave through this same door and belong to no call: the balance watch's backup
 * (`sendBalanceAlert`, below), about a prepaid service running low, and the office's push that a
 * night make-safe visit nobody on call took is Ben's to staff (`sendNightVisitAlert`, below).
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
  type BalanceService,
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
import { and, desc, eq, isNull, like, ne } from 'drizzle-orm';
import { benRetryRun } from './call-runs';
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

/** A heads-up sent again after stepping back for a live call has its own key; the first has none. */
const attemptSuffix = (attempt: number) => (attempt > 0 ? `:${attempt}` : '');
const alertKey = (bridgeId: string, kind: CallAlertKind, attempt = 0) =>
  `call.alert:${bridgeId}:${kind}${attemptSuffix(attempt)}`;

/** Put the alert on the queue, in the caller's transaction. The same bridge and kind is queued once. */
export async function queueCallAlert(
  scope: BusinessScope,
  bridgeId: string,
  kind: CallAlertKind,
  now: Date,
  attempt = 0,
): Promise<void> {
  await enqueueJob(
    scope,
    {
      type: 'call.alert',
      payload: { bridgeId, kind, ...(attempt > 0 ? { attempt } : {}) },
      dedupeKey: alertKey(bridgeId, kind, attempt),
    },
    now,
  );
  // A heads-up's card carries the Ring me now button, so it goes up even when there is no chat.
  if (kind === 'office_ringing' || kind === 'office_heads_up')
    await raiseCallThreadCard(scope, bridgeId, now, kind === 'office_heads_up');
}

/** Seconds past a heads-up's wait that the backstop read waits, so the real read, sent a little later, ends it first. */
const BACKSTOP_GRACE_SECONDS = 15;

/**
 * Begin a heads-up (the `attempt`th of the call): queue its push, and a read that ends the wait even
 * if the push never goes out. In the caller's transaction.
 */
export async function startHeadsUp(
  scope: BusinessScope,
  bridgeId: string,
  attempt: number,
  now: Date,
  headsUpSeconds: number,
): Promise<void> {
  await queueCallAlert(scope, bridgeId, 'office_heads_up', now, attempt);
  const until = new Date(now.getTime() + (headsUpSeconds + BACKSTOP_GRACE_SECONDS) * 1000);
  await enqueueJob(
    scope,
    {
      type: 'call.ready_check',
      payload: { bridgeId, receipts: [], round: 0, attempt, until: until.toISOString() },
      dedupeKey: `call.ready_check:${bridgeId}:${attempt}:backstop`,
      runAt: new Date(until.getTime() + 1000),
    },
    now,
  );
}

/**
 * Claim the one decision on a heads-up: the phone rings (`ready`, `button`, `direct`), the call is a
 * miss (`expired`), or it steps back into the line for a live call (`back`). The first to enqueue it
 * decides for that heads-up (`attempt`); a later claim finds the key taken and returns false.
 */
export async function claimRing(
  scope: BusinessScope,
  bridgeId: string,
  via: 'ready' | 'button' | 'direct' | 'expired' | 'back',
  now: Date,
  attempt = 0,
): Promise<boolean> {
  const { enqueued } = await enqueueJob(
    scope,
    {
      type: 'call.ring',
      payload: { bridgeId, via, attempt },
      dedupeKey: `call.ring:${bridgeId}:${attempt}`,
    },
    now,
  );
  return enqueued;
}

/**
 * Which heads-up of a call was sent last (0 is the first), or null when none has been sent. Ring me
 * now decides that one; a heads-up already decided finds its claim taken.
 */
export async function latestHeadsUp(scope: BusinessScope, bridgeId: string): Promise<number | null> {
  const rows = await scope.tx
    .select({ key: events.idempotencyKey })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, bridgeId),
        eq(events.type, 'call.alert_sent'),
        like(events.idempotencyKey, `call.alert_sent:${bridgeId}:office_heads_up%`),
      ),
    );
  if (!rows.length) return null;
  return Math.max(...rows.map((row) => Number(row.key.split(':')[3] ?? 0) || 0));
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
    ...(kind === 'office_missed'
      ? [
          // A booked callback's first miss is rung once more in five minutes; the customer hears nothing yet.
          bridge.runId && benRetryRun(bridge.runId)
            ? 'Nobody took the call. It is tried again in five minutes.'
            : 'Nobody took the call.',
        ]
      : []),
    ...(kind === 'customer_no_answer' ? ['Their phone rang out.'] : []),
    ...(kind === 'handyman_missed' ? ['The call did not come to the office.'] : []),
  ];
  return {
    title: oneLine(title, 120),
    body: lines.join('\n'),
    ...(origin ? { url: `${origin}${path}`, urlTitle: 'Open on the desk' } : {}),
    // Every call alert sounds through quiet hours: a caller is ringing now, or a call was just lost.
    urgent: true,
    ...(kind === 'office_heads_up'
      ? { emergency: { retrySeconds: HEADS_UP_REPEAT_SECONDS, expireSeconds: settings.headsUpSeconds } }
      : {}),
  };
}

/** The heads-up as a normal push for anyone but the handler: no alarm, and no tap asked of them. */
function normalCopy(words: Omit<PushMessage, 'userKey'>): Omit<PushMessage, 'userKey'> {
  return {
    ...words,
    emergency: undefined,
    urgent: false,
    title: words.title.replace(/^Ready to call (.*)\?$/, 'About to call $1'),
    body: words.body.split('\n').slice(1).join('\n'),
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
  alert: { bridgeId: string; kind: CallAlertKind; attempt?: number },
  deps: CallAlertDeps,
): Promise<CallAlertResult> {
  const headsUp = alert.kind === 'office_heads_up';
  const attempt = alert.attempt ?? 0;
  // A heads-up nobody can be sent rings the office at once: Ready is only asked for where it can be given.
  const ringAtOnce = async (reason: 'no_provider' | 'no_recipients' | 'unreachable') => {
    await withBusiness(db, context, async (scope) => {
      await claimRing(scope, alert.bridgeId, 'direct', (deps.now ?? (() => new Date()))(), attempt);
    });
    return { outcome: 'skipped' as const, reason };
  };
  if (!deps.push) return headsUp ? ringAtOnce('no_provider') : { outcome: 'skipped', reason: 'no_provider' };
  const push = deps.push;
  const key = `call.alert_sent:${alert.bridgeId}:${alert.kind}${attemptSuffix(attempt)}`;
  const prepared = await withBusiness(db, context, async (scope) => {
    const settings = await loadCallSettings(scope);
    const recipients = settings.alertPushoverKeys;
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
      ? { ok: true as const, recipients, words, headsUpSeconds: settings.headsUpSeconds }
      : { ok: false as const, reason: 'no_bridge' as const };
  });
  if (!prepared.ok) {
    if (headsUp && prepared.reason === 'no_recipients') return ringAtOnce('no_recipients');
    return { outcome: 'skipped', reason: prepared.reason };
  }
  // The heads-up alarms the handler alone (the first key); anyone else listed gets a normal copy,
  // and only the handler's Acknowledge counts as Ready.
  const results = await Promise.allSettled(
    prepared.recipients.map((userKey, index) =>
      push.sendPush(
        headsUp && index > 0 ? { ...normalCopy(prepared.words), userKey } : { ...prepared.words, userKey },
      ),
    ),
  );
  const delivered = results.filter((result) => result.status === 'fulfilled').length;
  const handler = results[0];
  const receipts = handler?.status === 'fulfilled' && handler.value.receipt ? [handler.value.receipt] : [];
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
          payload: {
            bridgeId: alert.bridgeId,
            receipts,
            round: 0,
            attempt,
            until: new Date(now.getTime() + prepared.headsUpSeconds * 1000).toISOString(),
          },
          dedupeKey: `call.ready_check:${alert.bridgeId}:${attempt}:0`,
          runAt: new Date(now.getTime() + READY_POLL_SECONDS * 1000),
        },
        now,
      );
  });
  return { outcome: 'sent', recipients: prepared.recipients.length, delivered };
}

export interface BalanceAlert {
  service: BalanceService;
  /** The level that was passed, or 0 when the service is out. */
  level: number;
  /** The business day (see ./alarm-send.ts), so the backup repeats each morning. */
  day: string;
  title: string;
  body: string;
  urgent: boolean;
}

export type BalanceAlertResult = 'sent' | 'already_sent' | 'skipped' | 'failed';

/**
 * The backup for a balance warning that WhatsApp may not carry (./alarm-send.ts): Twilio carries
 * every WhatsApp, so a Twilio that is out cannot warn about itself. A push goes to the same keys as
 * a call alert, once per service, level and day, and the event records that it went, so a deploy
 * does not repeat it. A push that reached nobody is recorded nowhere and is tried on the next pass.
 */
export async function sendBalanceAlert(
  db: Database,
  context: BusinessContext,
  alert: BalanceAlert,
  deps: CallAlertDeps,
): Promise<BalanceAlertResult> {
  if (!deps.push) return 'skipped';
  const push = deps.push;
  const key = `service.balance_alert_sent:${alert.service}:${alert.day}:${alert.level}`;
  const prepared = await withBusiness(db, context, async (scope) => {
    const recipients = (await loadCallSettings(scope)).alertPushoverKeys;
    if (!recipients.length) return 'skipped' as const;
    const [sent] = await scope.tx
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, 'service.balance_alert_sent'),
          eq(events.idempotencyKey, key),
        ),
      )
      .limit(1);
    return sent ? ('already_sent' as const) : recipients;
  });
  if (typeof prepared === 'string') return prepared;
  const results = await Promise.allSettled(
    prepared.map((userKey) =>
      push.sendPush({ userKey, title: alert.title, body: alert.body, urgent: alert.urgent }),
    ),
  );
  const delivered = results.filter((result) => result.status === 'fulfilled').length;
  if (!delivered) return 'failed';
  const now = (deps.now ?? (() => new Date()))();
  await withBusiness(db, context, (scope) =>
    appendEvent(scope, {
      type: 'service.balance_alert_sent',
      actor: ALERT,
      subjectId: scope.businessId,
      payload: {
        service: alert.service,
        level: alert.level,
        recipients: prepared.length,
        delivered,
      },
      idempotencyKey: key,
      occurredAt: now,
    }),
  );
  return 'sent';
}

/**
 * Push the office that a night make-safe visit nobody on call took is Ben's to staff: the same door
 * and the same recipients as a call alert, sent once for a visit. The words name the area, never the door.
 */
export async function sendNightVisitAlert(
  db: Database,
  context: BusinessContext,
  alert: { visitId: string },
  deps: CallAlertDeps,
): Promise<CallAlertResult> {
  if (!deps.push) return { outcome: 'skipped', reason: 'no_provider' };
  const push = deps.push;
  const key = `night_visit.alert_sent:${alert.visitId}`;
  const prepared = await withBusiness(db, context, async (scope) => {
    const recipients = (await loadCallSettings(scope)).alertPushoverKeys;
    if (!recipients.length) return { ok: false as const, reason: 'no_recipients' as const };
    const [sent] = await scope.tx
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.subjectId, alert.visitId),
          eq(events.type, 'night_visit.alerted'),
          eq(events.idempotencyKey, key),
        ),
      )
      .limit(1);
    if (sent) return { ok: false as const, reason: 'already_sent' as const };
    const [visit] = await scope.tx
      .select({ visitJobId: schema.nightVisits.visitJobId, propertyId: schema.nightVisits.propertyId })
      .from(schema.nightVisits)
      .where(
        and(eq(schema.nightVisits.businessId, scope.businessId), eq(schema.nightVisits.id, alert.visitId)),
      );
    if (!visit) return { ok: false as const, reason: 'no_bridge' as const };
    const [home] = await scope.tx
      .select({ address: properties.address, postcode: properties.postcode })
      .from(properties)
      .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, visit.propertyId)));
    const origin = await originOf(scope);
    return {
      ok: true as const,
      recipients,
      visitJobId: visit.visitJobId,
      words: {
        title: 'Night emergency: nobody on call took it',
        body: `A make-safe visit in ${areaOf(home?.address ?? null, home?.postcode ?? null)} needs a handyman now. Ring one on call and have them accept it in the app.`,
        ...(origin ? { url: `${origin}/jobs/${visit.visitJobId}`, urlTitle: 'Open on the desk' } : {}),
        urgent: true,
      },
    };
  });
  if (!prepared.ok) return { outcome: 'skipped', reason: prepared.reason };
  const results = await Promise.allSettled(
    prepared.recipients.map((userKey) => push.sendPush({ ...prepared.words, userKey })),
  );
  const delivered = results.filter((result) => result.status === 'fulfilled').length;
  if (!delivered) {
    const failed = results.find((result) => result.status === 'rejected');
    throw new Error('the night visit alert reached nobody', { cause: failed?.reason });
  }
  const now = (deps.now ?? (() => new Date()))();
  await withBusiness(db, context, async (scope) => {
    await appendEvent(scope, {
      type: 'night_visit.alerted',
      actor: ALERT,
      subjectId: alert.visitId,
      payload: { recipients: prepared.recipients.length, delivered },
      idempotencyKey: key,
      occurredAt: now,
      jobId: prepared.visitJobId,
    });
  });
  return { outcome: 'sent', recipients: prepared.recipients.length, delivered };
}

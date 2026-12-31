/**
 * The bench's checks counted over real chats (HAO-952 part 2). Once a night the desk reads the day's
 * stored messages, its logged decisions and its held items, per chat, with no model, and keeps one
 * row of numbers for the day. A message's words are read in memory to tell its shape (a quote, a
 * notice, a holding line) and are never stored: the row holds counts and nothing a customer wrote.
 *
 * The counts are the production half of the same facts `tools/conversations/checks.ts` holds a
 * scripted chat to; both read a message's shape through `chat-shapes.ts`.
 */
import {
  DESK_SCORE_COUNTS,
  DESK_SCORE_DAYS,
  systemActor,
  type DeskScoreCount,
  type DeskScoreCounts,
  type DeskScoreView,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { approvedKnowledge, MISSING_FOR } from '@handy-os/desk';
import { and, desc, eq, gte, inArray, lt, lte, sql } from 'drizzle-orm';
import {
  availabilityNotice,
  HOLDING_LINES,
  isQuoteFallback,
  NO_DETAIL,
  PLAIN_MISSED_LINES,
  squeezed,
} from './chat-shapes';

const { calls, caseFiles, conversations, deskScoreDays, events, spamTags, turns } = schema;

const BY = systemActor('desk_score');
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** A holding line is kept: a call that connects this long after it still came of it. */
const CALL_AFTER_HOLDING_MS = 30 * MINUTE_MS;
/** The missed-call line is the plain one only when it follows the holding line this closely. */
const MISSED_LINE_WITHIN_MS = 2 * MINUTE_MS;
/** A quote message and the reply that came right after it are one turn's sends. */
const SAME_TURN_MS = 2 * MINUTE_MS;
const SLOW_WAIT_MS = 30 * MINUTE_MS;
/**
 * A staff message holds the chat for this long in the count. A held chat has no expiry in the desk
 * today, so a day is the longest a reply is read as one that came after staff wrote.
 */
const STAFF_HOLD_MS = DAY_MS;

/** What the score reads of one message. The words are used to tell its shape and dropped. */
export interface ScoredTurn {
  direction: 'inbound' | 'outbound';
  channel: string;
  /** Who stood behind a send: `agent:`, `party:` (staff) or `system:`; null on an inbound message. */
  approver: string | null;
  body: string;
  /** The kinds of fixed line the send carried are not needed: shapes are read off the words. */
  at: number;
}

/** What the score reads of one chat, up to the end of the day counted. */
export interface ScoredChat {
  turns: ScoredTurn[];
  /** When staff gave the chat back to the AI (`human.released_thread`). */
  releasedAt: number[];
  /** When a call to the customer connected (`calls`: completed, with a duration). */
  connectedCallAt: number[];
  /** Messages from an address the desk tagged as spam: they are not customers waiting. */
  spam: boolean;
}

export type ScoreCounts = Record<DeskScoreCount, number>;

const zero = (): ScoreCounts => Object.fromEntries(DESK_SCORE_COUNTS.map((k) => [k, 0])) as ScoreCounts;

const isDeskReply = (t: ScoredTurn) => t.direction === 'outbound' && !!t.approver?.startsWith('agent:');
const isStaff = (t: ScoredTurn) => t.direction === 'outbound' && !!t.approver?.startsWith('party:');
const isQuoteMessage = (t: ScoredTurn) => t.direction === 'outbound' && t.approver === systemActor('quote');
const isFollowUp = (t: ScoredTurn) =>
  t.direction === 'outbound' && t.approver === systemActor('quote_followup');

/**
 * One chat's counts for the messages sent in [from, until), reading the chat's earlier messages as
 * context (a quote sent last week still makes this week's second one a resend).
 */
export function scoreChat(
  chat: ScoredChat,
  window: { from: number; until: number },
  approvedWords: readonly string[],
): { counts: ScoreCounts; waits: number[] } {
  const counts = zero();
  const inWindow = (t: ScoredTurn) => t.at >= window.from && t.at < window.until;
  const all = [...chat.turns].sort((a, b) => a.at - b.at);
  const outbound = all.filter((t) => t.direction === 'outbound');

  const staffHolds = (t: ScoredTurn): boolean => {
    const staff = [...all].reverse().find((s) => isStaff(s) && s.at < t.at && t.at - s.at <= STAFF_HOLD_MS);
    return !!staff && !chat.releasedAt.some((r) => r > staff.at && r <= t.at);
  };

  const approved = approvedWords.map(squeezed).filter((w) => w.length >= 20);
  const lineSeen = new Set<string>();
  let noDetailSeen = false;
  const noticesSeen = new Set<string>();
  let quotesSeen = 0;

  for (const [i, t] of outbound.entries()) {
    const counted = inWindow(t);
    if (isDeskReply(t)) {
      if (counted) {
        counts.replies_sent++;
        if (staffHolds(t)) counts.ai_after_staff++;
      }
      const words = squeezed(t.body);
      let again = false;
      for (const line of approved) {
        if (!words.includes(line)) continue;
        if (lineSeen.has(line)) again = true;
        lineSeen.add(line);
      }
      if (NO_DETAIL.test(t.body)) {
        if (noDetailSeen) again = true;
        noDetailSeen = true;
      }
      if (counted && again) counts.same_line_twice++;
    }
    if (isQuoteMessage(t)) {
      if (counted) {
        counts.quote_messages++;
        if (quotesSeen > 0) counts.quote_resent++;
        if (isQuoteFallback(t.body)) counts.quote_backup_words++;
        const next = outbound[i + 1];
        if (next && isDeskReply(next) && next.at - t.at <= SAME_TURN_MS) counts.quote_before_reply++;
      }
      quotesSeen++;
    }
    if (isFollowUp(t) && counted && staffHolds(t)) counts.follow_up_after_staff++;
    const notice = availabilityNotice(t.body);
    if (notice && t.direction === 'outbound') {
      if (counted) {
        counts.notices_sent++;
        if (noticesSeen.has(notice)) counts.notices_repeated++;
      }
      noticesSeen.add(notice);
    }
    if (counted && HOLDING_LINES.some((line) => t.body.includes(line))) {
      counts.holding_lines++;
      const connected = chat.connectedCallAt.some((c) => c >= t.at && c - t.at <= CALL_AFTER_HOLDING_MS);
      const missedLine = outbound
        .slice(i + 1)
        .some(
          (later) =>
            later.at - t.at <= MISSED_LINE_WITHIN_MS &&
            PLAIN_MISSED_LINES.some((l) => later.body.includes(l)),
        );
      if (!connected && !missedLine) counts.holding_without_call++;
    }
  }

  // A customer's written message waits until the business sends anything back. A phone call is not a wait.
  const waits: number[] = [];
  if (!chat.spam) {
    for (const t of all) {
      if (t.direction !== 'inbound' || t.channel === 'call' || !inWindow(t)) continue;
      counts.customer_messages++;
      const answer = outbound.find((o) => o.at > t.at);
      if (answer) waits.push(answer.at - t.at);
      else waits.push(window.until - t.at);
    }
    counts.waits_over_30_minutes = waits.filter((w) => w > SLOW_WAIT_MS).length;
  }
  if (all.some(inWindow)) counts.chats = 1;
  return { counts, waits };
}

const median = (values: number[]): number => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
};

/** Add chats' counts into one day's; the median reply time is taken over every wait. */
export function scoreDay(
  chats: readonly ScoredChat[],
  window: { from: number; until: number },
  approvedWords: readonly string[],
  extra: { sendsRefused: number; handedOverByRefusal: number },
): ScoreCounts {
  const total = zero();
  const waits: number[] = [];
  for (const chat of chats) {
    const scored = scoreChat(chat, window, approvedWords);
    for (const k of DESK_SCORE_COUNTS) if (k !== 'median_reply_seconds') total[k] += scored.counts[k];
    waits.push(...scored.waits);
  }
  total.sends_refused = extra.sendsRefused;
  total.handed_over_by_refusal = extra.handedOverByRefusal;
  total.median_reply_seconds = Math.round(median(waits) / 1000);
  return total;
}

/** The day `day` (`YYYY-MM-DD`) as the UTC instants it spans. */
export const dayWindow = (day: string): { from: number; until: number } => {
  const from = Date.parse(`${day}T00:00:00.000Z`);
  return { from, until: from + DAY_MS };
};

/** The UTC day before `now`: the one the nightly run counts. */
export const dayBefore = (now: Date): string => new Date(now.getTime() - DAY_MS).toISOString().slice(0, 10);

/**
 * Read the chats that had a message in the day, with their earlier messages, and count them. `readUntil`
 * is when the run reads: a customer who was answered after midnight but before the run was answered.
 */
export async function readDayChats(
  scope: BusinessScope,
  day: string,
  readUntil: Date,
): Promise<{ chats: ScoredChat[]; sendsRefused: number; handedOverByRefusal: number }> {
  const { from, until } = dayWindow(day);
  const active = await scope.tx
    .selectDistinct({ id: turns.conversationId })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        gte(turns.occurredAt, new Date(from)),
        lt(turns.occurredAt, new Date(until)),
      ),
    );
  const ids = active.map((r) => r.id);
  const chats: ScoredChat[] = [];
  if (ids.length) {
    const rows = await scope.tx
      .select({
        conversationId: turns.conversationId,
        direction: turns.direction,
        channel: turns.channel,
        approver: turns.approver,
        body: turns.body,
        occurredAt: turns.occurredAt,
        partyId: conversations.partyId,
      })
      .from(turns)
      .innerJoin(
        conversations,
        and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
      )
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          inArray(turns.conversationId, ids),
          lte(turns.occurredAt, readUntil),
        ),
      );
    const releases = await scope.tx
      .select({ conversationId: events.subjectId, at: events.occurredAt })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, 'human.released_thread'),
          // A failed send's rollback is recorded as a release but gives the chat to nobody.
          sql`${events.idempotencyKey} not like 'human.released_thread:undo:%'`,
          inArray(events.subjectId, ids),
        ),
      );
    const connected = await scope.tx
      .select({ conversationId: calls.conversationId, at: calls.occurredAt })
      .from(calls)
      .where(
        and(
          eq(calls.businessId, scope.businessId),
          eq(calls.status, 'completed'),
          sql`${calls.durationSeconds} > 0`,
          inArray(calls.conversationId, ids),
        ),
      );
    const spamParties = new Set(
      (
        await scope.tx
          .select({ partyId: spamTags.partyId })
          .from(spamTags)
          .where(
            and(eq(spamTags.businessId, scope.businessId), inArray(spamTags.status, ['tagged', 'checked'])),
          )
      ).map((r) => r.partyId),
    );
    for (const id of ids) {
      const mine = rows.filter((r) => r.conversationId === id);
      chats.push({
        turns: mine.map((r) => ({
          direction: r.direction,
          channel: r.channel,
          approver: r.approver,
          body: r.body,
          at: r.occurredAt.getTime(),
        })),
        releasedAt: releases.filter((r) => r.conversationId === id).map((r) => r.at.getTime()),
        connectedCallAt: connected.filter((r) => r.conversationId === id).map((r) => r.at.getTime()),
        spam: !!mine[0] && spamParties.has(mine[0].partyId),
      });
    }
  }

  const refused = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'agent.decided'),
        sql`${events.payload}->>'action' = 'send_message.refused'`,
        gte(events.occurredAt, new Date(from)),
        lt(events.occurredAt, new Date(until)),
      ),
    );
  const files = await scope.tx
    .select({ record: caseFiles.record })
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), gte(caseFiles.updatedAt, new Date(from))));
  const refusalName = MISSING_FOR.send_refused.name;
  let handedOverByRefusal = 0;
  for (const file of files) {
    const held = (file.record as { held?: { since?: string; missing?: { name?: string } }[] }).held ?? [];
    for (const item of held) {
      const since = item.since ? Date.parse(item.since) : NaN;
      if (item.missing?.name === refusalName && since >= from && since < until) handedOverByRefusal++;
    }
  }
  return { chats, sendsRefused: refused[0]?.n ?? 0, handedOverByRefusal };
}

/**
 * Count `day` and keep the row. A day already counted is left as it is, so a second delivery of the
 * night's job changes nothing; returns whether this call wrote it.
 */
export async function recordDeskScore(scope: BusinessScope, day: string, now: Date): Promise<boolean> {
  const [have] = await scope.tx
    .select({ id: deskScoreDays.id })
    .from(deskScoreDays)
    .where(and(eq(deskScoreDays.businessId, scope.businessId), eq(deskScoreDays.day, day)));
  if (have) return false;
  const window = dayWindow(day);
  const read = await readDayChats(scope, day, now);
  const approvedWords = (await approvedKnowledge(scope, now)).map((entry) => entry.words);
  const counts = scoreDay(read.chats, window, approvedWords, read);
  const [row] = await scope.tx
    .insert(deskScoreDays)
    .values({ businessId: scope.businessId, day, counts })
    .returning({ id: deskScoreDays.id });
  await appendEvent(scope, {
    type: 'desk_score.recorded',
    actor: BY,
    subjectId: row!.id,
    payload: { day },
    idempotencyKey: `desk_score.recorded:${day}`,
    occurredAt: now,
  });
  return true;
}

/** The last days counted, newest first. */
export async function deskScoreView(scope: BusinessScope): Promise<DeskScoreView> {
  const rows = await scope.tx
    .select({ day: deskScoreDays.day, counts: deskScoreDays.counts })
    .from(deskScoreDays)
    .where(eq(deskScoreDays.businessId, scope.businessId))
    .orderBy(desc(deskScoreDays.day))
    .limit(DESK_SCORE_DAYS);
  return { days: rows.map((r) => ({ day: r.day, counts: r.counts as DeskScoreCounts })) };
}

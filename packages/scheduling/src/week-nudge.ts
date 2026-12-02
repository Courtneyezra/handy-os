/**
 * The weekly question that keeps standing weeks live: on the business's day and time (Sunday 18:00
 * UK unless set otherwise, ./availability-settings.ts) each vetted handyman is asked on WhatsApp
 * whether his usual days still stand, and his Yes vouches for them again.
 *
 * The clock is the queue row, as the booking reminder's is: an `availability.nudge_run` job named
 * for its day queues one `availability.nudge` per handyman and puts the next week's run on the clock.
 * The question goes as its approved template, which carries a Yes button, once configured; until
 * then in the same words as free text, which WhatsApp takes only inside the 24 hours after he wrote.
 */
import { originOf, sendInSlots, sendMessage, slotKey, type GateDeps } from '@handy-os/comms';
import {
  greetingFirstName,
  isUuid,
  partyActor,
  systemActor,
  WEEK_CONFIRM_TEMPLATE,
} from '@handy-os/contracts';
import {
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { and, desc, eq, gte, like, lte, ne } from 'drizzle-orm';
import { availabilityVouchDays, nudgeClock } from './availability-settings';
import { setStandingDay } from './availability';
import { isEngaged } from './resolver';
import { addDays, ukDay, ukInstant, weekdayOf } from './uk-time';
import { vettedHandymen } from './vetting';

const { availabilityPatterns, events, parties, turns } = schema;

/** The app page where a handyman changes his days. */
export const WEEK_NUDGE_PAGE = '/days';
/** How long after the question a Yes still answers it: until the next week's. */
export const WEEK_REPLY_DAYS = 7;
/** How many keyed tries one handyman's question can take. */
export const WEEK_NUDGE_SLOTS = 4;

const NOTIFIER = systemActor('handyman_notice');
const nudgeKey = (partyId: string, day: string) => `availability.nudge:${partyId}:${day}`;

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** Monday first, as a working week is said. */
const fromMonday = (dayOfWeek: number) => (dayOfWeek + 6) % 7;

export interface UsualDay {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

/** A standing week on one line, runs of days with the same hours said together. */
export function usualDaysWords(days: readonly UsualDay[]): string {
  const runs: { first: number; last: number; hours: string }[] = [];
  for (const day of [...days].sort((a, b) => fromMonday(a.dayOfWeek) - fromMonday(b.dayOfWeek))) {
    const hours = `${day.startTime} to ${day.endTime}`;
    const run = runs.at(-1);
    if (run && run.hours === hours && fromMonday(run.last) + 1 === fromMonday(day.dayOfWeek))
      run.last = day.dayOfWeek;
    else runs.push({ first: day.dayOfWeek, last: day.dayOfWeek, hours });
  }
  return runs
    .map(({ first, last, hours }) => {
      const length = fromMonday(last) - fromMonday(first);
      const names =
        length === 0
          ? WEEKDAY_NAMES[first]
          : `${WEEKDAY_NAMES[first]}${length === 1 ? ' and ' : ' to '}${WEEKDAY_NAMES[last]}`;
      return `${names} ${hours}`;
    })
    .join('; ');
}

export const weekNudgeText = (firstName: string, days: string, link: string): string =>
  `Hi ${firstName}, are these still your usual working days? ${days}. Reply YES and customers can keep booking them. If any date is different, mark it at ${link} first, then reply YES.`;

/** The days of his standing week that are on: what he is asked about, and what his Yes vouches for. */
async function usualDays(scope: BusinessScope, partyId: string) {
  const rows = await scope.tx
    .select()
    .from(availabilityPatterns)
    .where(
      and(
        eq(availabilityPatterns.businessId, scope.businessId),
        eq(availabilityPatterns.partyId, partyId),
        eq(availabilityPatterns.isActive, true),
      ),
    );
  return rows.flatMap((row) =>
    row.dayOfWeek !== null && row.startTime && row.endTime
      ? [{ ...row, dayOfWeek: row.dayOfWeek, startTime: row.startTime, endTime: row.endTime }]
      : [],
  );
}

/** The first day from `from` that falls on the weekday the question goes. */
const nextOn = (from: string, weekday: number): string => addDays(from, (weekday - weekdayOf(from) + 7) % 7);

async function enqueueNudgeRun(scope: BusinessScope, from: string, now: Date) {
  const clock = await nudgeClock(scope);
  const day = nextOn(from, clock.weekday);
  const { enqueued } = await enqueueJob(
    scope,
    {
      type: 'availability.nudge_run',
      payload: { day },
      dedupeKey: `availability.nudge_run:${day}`,
      runAt: ukInstant(day, clock.ukTime),
    },
    now,
  );
  return { day, enqueued };
}

/** Put the next question on the clock, as the worker does when it starts. */
export async function scheduleWeekNudges(db: Database, business: BusinessContext, now: Date) {
  return withBusiness(db, business, (scope) => enqueueNudgeRun(scope, ukDay(now), now));
}

export type WeekNudgeRunOutcome =
  { outcome: 'queued'; nudges: number; next: string } | { outcome: 'not_today'; next: string };

/**
 * The run for one week. One that comes round after its day, or on a day the business no longer
 * asks, asks nobody; either way the next run goes on the clock.
 */
export async function runWeekNudges(
  db: Database,
  business: BusinessContext,
  day: string,
  now: Date,
): Promise<WeekNudgeRunOutcome> {
  return withBusiness(db, business, async (scope) => {
    const next = (await enqueueNudgeRun(scope, addDays(ukDay(now), 1), now)).day;
    if (ukDay(now) !== day || weekdayOf(day) !== (await nudgeClock(scope)).weekday)
      return { outcome: 'not_today', next };
    let nudges = 0;
    for (const { partyId } of await vettedHandymen(scope, now)) {
      if (!(await usualDays(scope, partyId)).length) continue;
      await enqueueJob(
        scope,
        { type: 'availability.nudge', payload: { partyId, day }, dedupeKey: nudgeKey(partyId, day) },
        now,
      );
      nudges++;
    }
    return { outcome: 'queued', nudges, next };
  });
}

export type WeekNudgeOutcome = 'sent' | 'not_sendable' | 'no_app_origin' | 'refused' | 'retry' | 'exhausted';

/**
 * Ask one handyman about his week, once however often it is called for, and only on its own day.
 * `retry` means it has not gone and should be tried again later.
 */
export async function sendWeekNudge(
  db: Database,
  context: BusinessContext,
  nudge: { partyId: string; day: string },
  deps: GateDeps & { publicSiteOrigin?: string | null },
): Promise<WeekNudgeOutcome> {
  const now = (deps.now ?? (() => new Date()))();
  if (ukDay(now) !== nudge.day || !isUuid(nudge.partyId)) return 'not_sendable';
  const prepared = await withBusiness(db, context, async (scope) => {
    if (!(await isEngaged(scope, nudge.partyId))) return 'not_sendable' as const;
    const days = await usualDays(scope, nudge.partyId);
    const [party] = await scope.tx
      .select({ name: parties.displayName })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, nudge.partyId)));
    if (!party || !days.length) return 'not_sendable' as const;
    const origin = (await originOf(scope)) ?? deps.publicSiteOrigin?.replace(/\/+$/, '');
    if (!origin) return 'no_app_origin' as const;
    return {
      firstName: greetingFirstName(party.name) || 'there',
      days: usualDaysWords(days),
      link: `${origin}${WEEK_NUDGE_PAGE}`,
    };
  });
  if (typeof prepared === 'string') return prepared;
  const { firstName, days, link } = prepared;
  return sendInSlots(WEEK_NUDGE_SLOTS, (slot) =>
    sendMessage(
      db,
      context,
      {
        sender: 'system.handyman_notice',
        approver: NOTIFIER,
        toPartyId: nudge.partyId,
        channel: 'whatsapp',
        body: weekNudgeText(firstName, days, link),
        template: { id: WEEK_CONFIRM_TEMPLATE, variables: { '1': firstName, '2': days, '3': link } },
        idempotencyKey: slotKey(nudgeKey(nudge.partyId, nudge.day), slot),
      },
      deps,
    ),
  );
}

/** A Yes and nothing else: the button's own word, or the same typed. */
const isYes = (body: string) => /^\s*yes\s*[.!]?\s*$/i.test(body);

/**
 * A handyman's inbound message that may answer the weekly question. A Yes within a week of one he
 * was sent vouches, in his name and at the moment he sent it, for every day of his usual week that
 * is on, and queues the line telling him so. Anything else changes nothing and answers null.
 * Asked again of the same message it writes nothing new.
 */
export async function confirmWeekFromReply(
  scope: BusinessScope,
  turnId: string,
  now: Date,
): Promise<{ partyId: string; days: number } | null> {
  const [reply] = await scope.tx
    .select({
      body: turns.body,
      at: turns.occurredAt,
      direction: turns.direction,
      channel: turns.channel,
      partyId: schema.partyIdentifiers.partyId,
    })
    .from(turns)
    .innerJoin(
      schema.partyIdentifiers,
      and(
        eq(schema.partyIdentifiers.businessId, turns.businessId),
        eq(schema.partyIdentifiers.id, turns.partyIdentifierId),
      ),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!reply || reply.direction !== 'inbound' || reply.channel !== 'whatsapp' || !isYes(reply.body))
    return null;
  if (!(await isEngaged(scope, reply.partyId))) return null;
  const [asked] = await scope.tx
    .select({ id: turns.id })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.recorded'),
        eq(events.partyId, reply.partyId),
        like(events.idempotencyKey, `turn.recorded:send:${nudgeKey(reply.partyId, '')}%`),
        ne(turns.status, 'failed'),
        lte(turns.occurredAt, reply.at),
        gte(turns.occurredAt, new Date(reply.at.getTime() - WEEK_REPLY_DAYS * 86_400_000)),
      ),
    )
    .orderBy(desc(turns.occurredAt))
    .limit(1);
  if (!asked) return null;
  const days = await usualDays(scope, reply.partyId);
  if (!days.length) return null;
  for (const day of days) {
    // A day written since he tapped is the newer word on it.
    if (day.confirmedAt && day.confirmedAt >= reply.at) continue;
    await setStandingDay(
      scope,
      {
        partyId: reply.partyId,
        dayOfWeek: day.dayOfWeek,
        startTime: day.startTime,
        endTime: day.endTime,
        isActive: true,
        by: partyActor(reply.partyId),
      },
      reply.at,
    );
  }
  await enqueueJob(
    scope,
    {
      type: 'availability.week_confirmed',
      payload: { partyId: reply.partyId, turnId },
      dedupeKey: `availability.week_confirmed:${turnId}`,
    },
    now,
  );
  return { partyId: reply.partyId, days: days.length };
}

/** The one line back to a handyman whose Yes was recorded; his own message keeps the window open. */
export async function sendWeekConfirmed(
  db: Database,
  context: BusinessContext,
  confirmed: { partyId: string; turnId: string },
  deps: GateDeps,
): Promise<'sent' | 'refused' | 'retry' | 'exhausted'> {
  const vouchDays = await withBusiness(db, context, availabilityVouchDays);
  return sendInSlots(WEEK_NUDGE_SLOTS, (slot) =>
    sendMessage(
      db,
      context,
      {
        sender: 'system.handyman_notice',
        approver: NOTIFIER,
        toPartyId: confirmed.partyId,
        channel: 'whatsapp',
        body: `Thanks, your usual days are confirmed for the next ${vouchDays} days.`,
        idempotencyKey: slotKey(`availability.week_confirmed:${confirmed.turnId}`, slot),
      },
      deps,
    ),
  );
}

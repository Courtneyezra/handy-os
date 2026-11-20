/**
 * Ben's 8am brief, read for the desk. The lines are the same words the morning message would carry.
 * This read sends nothing: a message leaves only through the outbound gate.
 *
 * The morning note is the desk's agent's, written by the worker and never here: this read calls no
 * model. The first read of an open brief with no note asks the worker for one, handing it these
 * figures on the queue (one job per business per London day). The note is shown only while the
 * brief's figures are still the ones it was written from; once the day has moved on it is left out
 * and the screen falls back to its own phrasing.
 */
import {
  briefNoteFigures,
  isWatchItem,
  sameBriefFigures,
  type BriefNote,
  type BriefNoteFigures,
  type DeskBriefView,
  type ExceptionKind,
} from '@handy-os/contracts';
import { enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { readBriefNote } from '@handy-os/desk';
import { and, arrayContains, eq, gte, inArray, isNull, lt } from 'drizzle-orm';
import { exceptionsQueue, type ExceptionSource } from './desk';
import { briefWindow } from './london';

const { assignments, bookings, jobs, parties } = schema;

const SCOPED: ReadonlySet<string> = new Set([
  'scoping',
  'quoted',
  'accepted',
  'scheduled',
  'in_progress',
  'verifying',
  'done',
  'closed',
]);

const PHRASE: Record<ExceptionKind, [string, string]> = {
  complaint: ['1 complaint', 'complaints'],
  unassigned: ['1 job nobody has taken', 'jobs nobody has taken'],
  outside_guardrails: ['1 quote outside the limits', 'quotes outside the limits'],
  refund: ['1 refund', 'refunds'],
  unallocated_payment: ['1 payment to place', 'payments to place'],
  paid_without_date: ['1 paid job with no date', 'paid jobs with no date'],
  receipt_to_check: ['1 receipt to check', 'receipts to check'],
  message_unsent: ['1 message that was not sent', 'messages that were not sent'],
  call_to_reconcile: ['1 call to reconcile', 'calls to reconcile'],
  below_paid: ['1 job priced below what was paid', 'jobs priced below what was paid'],
  payout_failed: ['1 handyman payment the bank did not make', 'handyman payments the bank did not make'],
  escalation: ['1 message sent to you first', 'messages sent to you first'],
  payment_failed: ['1 customer payment that failed', 'customer payments that failed'],
  anomaly: ['1 job whose money does not add up', 'jobs whose money does not add up'],
  held: ['1 thing held for a person', 'things held for a person'],
};

const LONG_DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

const countPhrase = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function joinAnd(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The brief for this morning. Before 08:00 London it has not opened. */
export async function deskBrief(
  scope: BusinessScope,
  now: Date,
  partyId: string,
  extras: readonly ExceptionSource[] = [],
): Promise<DeskBriefView> {
  const window = briefWindow(now);
  const queue = await exceptionsQueue(scope, now, extras);
  // A watch (a late start) clears itself: the brief lists what needs Ben.
  const items = queue.items
    .filter((item) => !isWatchItem({ kind: item.kind, reason: 'reason' in item ? item.reason : null }))
    .map((item) => ({
      id: item.id,
      kind: item.kind,
      title: item.job?.title ?? 'No job yet',
      assignee: item.assignee,
    }));
  const base = {
    day: window.day,
    needsYou: items.filter((item) => item.assignee === 'desk').length,
    runningFine: queue.runningFine ?? 0,
    overnight: { enquiries: 0, scoped: 0, waiting: 0 },
    today: { jobs: 0, everyOneHasAHandyman: true },
    items,
  };
  if (!window.open) {
    return { ...base, available: false, opensAt: window.opensAt.toISOString(), lines: [] };
  }

  const [person] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  const name = person?.name.trim() ?? '';

  const created = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        gte(jobs.createdAt, window.overnightStart),
        lt(jobs.createdAt, window.overnightEnd),
      ),
    );
  const scoped = created.filter((row) => SCOPED.has(row.stage)).length;
  const waiting = created.filter((row) => row.stage === 'enquiry').length;
  const overnight = { enquiries: scoped + waiting, scoped, waiting };

  const booked = await scope.tx
    .select({ jobId: bookings.jobId })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.status, 'confirmed'),
        arrayContains(bookings.days, [window.day]),
      ),
    );
  const todayIds = [...new Set(booked.map((row) => row.jobId))];
  const leads = todayIds.length
    ? await scope.tx
        .select({ jobId: assignments.jobId })
        .from(assignments)
        .where(
          and(
            eq(assignments.businessId, scope.businessId),
            inArray(assignments.jobId, todayIds),
            eq(assignments.role, 'lead'),
            isNull(assignments.releasedAt),
          ),
        )
    : [];
  const held = new Set(leads.map((row) => row.jobId));
  const today = {
    jobs: todayIds.length,
    everyOneHasAHandyman: todayIds.every((jobId) => held.has(jobId)),
  };

  const note = await morningNote(
    scope,
    window.day,
    briefNoteFigures({ needsYou: base.needsYou, items, overnight, today }),
    name,
    now,
  );
  return {
    ...base,
    available: true,
    overnight,
    today,
    lines: linesOf({ name, now, needsYou: base.needsYou, items, overnight, today }),
    ...(note ? { note } : {}),
  };
}

export const BRIEF_NOTE_DEDUPE = (day: string) => `brief.note:${day}`;

/** The day's note while the figures still stand; with none written, the worker is asked for it once. */
async function morningNote(
  scope: BusinessScope,
  day: string,
  figures: BriefNoteFigures,
  name: string,
  now: Date,
): Promise<BriefNote | null> {
  const stored = await readBriefNote(scope, day);
  if (!stored) {
    await enqueueJob(
      scope,
      { type: 'brief.note', payload: { day, figures }, dedupeKey: BRIEF_NOTE_DEDUPE(day) },
      now,
    );
    return null;
  }
  if (!sameBriefFigures(stored.figures, figures)) return null;
  const first = name.split(/\s+/)[0] ?? '';
  return { greeting: first ? `Morning, ${first}` : 'Morning', sentences: stored.sentences };
}

function linesOf(input: {
  name: string;
  now: Date;
  needsYou: number;
  items: DeskBriefView['items'];
  overnight: DeskBriefView['overnight'];
  today: DeskBriefView['today'];
}): string[] {
  const date = LONG_DATE.format(input.now).replace(',', '');
  const greeting = input.name ? `Morning ${input.name}. ${date}.` : `Morning. ${date}.`;
  const counts = new Map<ExceptionKind, number>();
  const order: ExceptionKind[] = [];
  for (const item of input.items) {
    if (item.assignee !== 'desk') continue;
    if (!counts.has(item.kind)) order.push(item.kind);
    counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  }
  const phrases = order.map((kind) => {
    const count = counts.get(kind) ?? 0;
    const [one, many] = PHRASE[kind];
    return count === 1 ? one : `${count} ${many}`;
  });
  const needs =
    input.needsYou === 0
      ? 'Nothing needs you.'
      : `${countPhrase(input.needsYou, 'thing needs you', 'things need you')}: ${joinAnd(phrases)}.`;
  const overnight =
    input.overnight.enquiries === 0
      ? 'Overnight: no new enquiries.'
      : `Overnight: ${countPhrase(input.overnight.enquiries, 'new enquiry', 'new enquiries')}. ${countPhrase(input.overnight.scoped, 'was answered and scoped', 'were answered and scoped')}, ${countPhrase(input.overnight.waiting, 'is waiting for you', 'are waiting for you')}.`;
  const today =
    input.today.jobs === 0
      ? 'No jobs are on today.'
      : input.today.everyOneHasAHandyman
        ? `${countPhrase(input.today.jobs, 'job is', 'jobs are')} on today, and every one has a handyman.`
        : `${countPhrase(input.today.jobs, 'job is', 'jobs are')} on today. Not every one has a handyman.`;
  return [greeting, needs, overnight, today];
}

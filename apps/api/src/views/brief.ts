/**
 * Ben's 8am brief, read for the desk. The lines are the same words the morning message would carry.
 * This read sends nothing: a message leaves only through the outbound gate.
 */
import { unreachableNotices, liveSpamTags } from '@handy-os/comms';
import {
  INSURANCE_WARNING_DAYS,
  PAPERWORK_ITEM_WORDS,
  PAPERWORK_STATES,
  scoreStands,
  isNoteItem,
  isWatchItem,
  QUOTE_REACHES,
  type DeskBriefView,
  type ExceptionItem,
  type PaperworkState,
  type ExceptionKind,
  type QuoteReach,
  type WaitingNoticeStep,
  exceptionTitle,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { keptTeamRecords, type KeptTeamRecord } from '@handy-os/orchestration';
import { callbackList, ringList, unbookedQuotesSent } from '@handy-os/quoting';
import {
  availabilityVouchDays,
  heldExtraVisits,
  heldHomeVisits,
  onCallForNight,
  onCallRotaInUse,
  standingWeek,
  vettedHandymen,
  type VettedHandyman,
} from '@handy-os/scheduling';
import { and, arrayContains, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { pounds } from '../quote-preview';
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
  found_work: ['1 extra on site waiting for a price', 'extras on site waiting for a price'],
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

/**
 * What a card is counted as in the brief. A hand-over that is a complaint or a refund is counted as
 * one, each apart from the other (the founder, 24 Nov 2026), not as a message sent to Ben first.
 */
const countedAs = (item: ExceptionItem): ExceptionKind =>
  item.kind === 'escalation' && (item.reason === 'complaint' || item.reason === 'refund')
    ? item.reason
    : item.kind;

const LONG_DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

const DAY_AND_MONTH = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long' });

const countPhrase = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function joinAnd(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * What the brief says of who can take work: that nobody can, or whose insurance runs out within
 * `INSURANCE_WARNING_DAYS` of `day`, soonest first. Nothing when neither is so.
 */
function coverLines(vetted: readonly VettedHandyman[], day: string): string[] {
  if (!vetted.length) return ['No handyman can take work: none is approved and insured today.'];
  const ending = vetted
    .map((handyman) => ({
      ...handyman,
      daysLeft: Math.round((Date.parse(handyman.insuredUntil) - Date.parse(day)) / 86_400_000),
    }))
    .filter((handyman) => handyman.daysLeft <= INSURANCE_WARNING_DAYS)
    .sort((a, b) => a.daysLeft - b.daysLeft || a.name.localeCompare(b.name))
    .map(({ name, daysLeft, insuredUntil }) =>
      daysLeft === 0
        ? `${name} today`
        : daysLeft === 1
          ? `${name} tomorrow`
          : `${name} on ${DAY_AND_MONTH.format(new Date(insuredUntil))}`,
    );
  return ending.length
    ? [`Insurance runs out within ${INSURANCE_WARNING_DAYS} days: ${joinAnd(ending)}.`]
    : [];
}

/**
 * Who is on call tonight, for the out-of-hours emergencies. Silent until a handyman has marked a
 * night at all, so a business that has not started a rota is not nagged about one.
 */
async function onCallLines(scope: BusinessScope, day: string): Promise<string[]> {
  const on = await onCallForNight(scope, day);
  if (on.length) return [`On call tonight: ${joinAnd(on.map((handyman) => handyman.name))}.`];
  return (await onCallRotaInUse(scope, day)) ? ['Nobody is on call tonight.'] : [];
}

/**
 * That nobody is told on WhatsApp when a customer is kept waiting, and whose phone is missing: a
 * notice with nobody to go to is skipped, and is seen nowhere else.
 */
function noticeLines(unreachable: readonly WaitingNoticeStep[]): string[] {
  if (!unreachable.length) return [];
  if (unreachable.length > 1)
    return [
      'Nobody gets a WhatsApp when a customer is waiting on you: no phone is set up for you or the owner.',
    ];
  return unreachable[0] === 'approver'
    ? ['You get no WhatsApp when a customer is waiting on you: no phone is set up for you.']
    : [
        'The owner gets no WhatsApp when a customer is still waiting on you: no phone is set up for the owner.',
      ];
}

const REACH_PHRASE: Record<QuoteReach, string> = {
  unopened: 'never opened',
  opened: 'opened',
  book: 'stopped at Book',
};

/**
 * The vetted handymen with usual days shut because nobody has confirmed them lately. Nothing when
 * every diary is live.
 */
async function lapsedLines(
  scope: BusinessScope,
  vetted: readonly VettedHandyman[],
  now: Date,
): Promise<string[]> {
  const lapsed: string[] = [];
  for (const { partyId, name } of vetted)
    if ((await standingWeek(scope, partyId, now)).lapsedDays.length) lapsed.push(name);
  if (!lapsed.length) return [];
  const days = await availabilityVouchDays(scope);
  return [
    `Usual days not confirmed in the last ${days} days, so closed to customers: ${joinAnd(lapsed.sort((a, b) => a.localeCompare(b)))}.`,
  ];
}

/** Who Ben is to ring: one line, with the biggest quote first so the one worth the call is named. */
function ringLines(rings: readonly { title: string; totalPence: number }[]): string[] {
  if (!rings.length) return [];
  const [biggest] = [...rings].sort((a, b) => b.totalPence - a.totalPence);
  return [
    `${countPhrase(rings.length, 'customer to ring', 'customers to ring')} about a big quote, the largest ${pounds(biggest!.totalPence)} for ${biggest!.title}. The list is on your Today screen.`,
  ];
}

function callbackLines(owed: number): string[] {
  return owed
    ? [
        `${countPhrase(owed, 'customer', 'customers')} to ring back after a call went untaken. The list is on your Today screen.`,
      ]
    : [];
}

/**
 * The quotes sent since the last brief and not booked, by how far each customer got: something for
 * Ben to know, with nothing for him to do. Nothing when there are none.
 */
function unbookedLines(unbooked: readonly { reach: QuoteReach }[]): string[] {
  if (!unbooked.length) return [];
  const howFar = QUOTE_REACHES.flatMap((reach) => {
    const count = unbooked.filter((quote) => quote.reach === reach).length;
    return count ? [`${count} ${REACH_PHRASE[reach]}`] : [];
  });
  return [`${countPhrase(unbooked.length, 'quote', 'quotes')} not booked: ${howFar.join(', ')}.`];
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
  // The brief lists what needs Ben: neither a watch, which clears itself, nor a note.
  const listed = queue.items.filter(
    (item) =>
      !isWatchItem({ kind: item.kind, reason: 'reason' in item ? item.reason : null }) && !isNoteItem(item),
  );
  const items = listed.map((item) => ({
    id: item.id,
    kind: item.kind,
    title: exceptionTitle(item) ?? 'No job yet',
    assignee: item.assignee,
  }));
  const counted = listed.filter((item) => item.assignee === 'desk').map(countedAs);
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
  const later = (await heldExtraVisits(scope)).filter((visit) => visit.days.includes(window.day));
  const todayIds = [...new Set([...booked, ...later].map((row) => row.jobId))];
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
  const homeVisits = (await heldHomeVisits(scope)).filter((visit) => visit.day === window.day);
  const today = {
    jobs: todayIds.length,
    everyOneHasAHandyman: todayIds.every((jobId) => held.has(jobId)),
    ...(homeVisits.length ? { homeVisits: homeVisits.length } : {}),
  };

  const unbooked = await unbookedQuotesSent(scope, { from: window.lastOpenedAt, until: window.opensAt });

  const vetted = await vettedHandymen(scope, now);
  return {
    ...base,
    available: true,
    overnight,
    today,
    lines: [
      ...linesOf({ name, now, needsYou: base.needsYou, counted, overnight, today }),
      ...spamLines((await liveSpamTags(scope)).filter((tag) => tag.status === 'tagged').length),
      ...noticeLines(await unreachableNotices(scope)),
      ...coverLines(vetted, window.day),
      ...(await onCallLines(scope, window.day)),
      ...(await lapsedLines(scope, vetted, now)),
      ...ringLines(await ringList(scope, now)),
      ...callbackLines((await callbackList(scope, now)).length),
      ...unbookedLines(unbooked),
      ...(await watchLines(scope, { from: window.lastOpenedAt, until: window.opensAt })),
      ...teamLines(await keptTeamRecords(scope), now),
    ],
  };
}

/** What the watch skill did since the last brief, from its recorded decisions, for Ben to review. */
async function watchLines(scope: BusinessScope, span: { from: Date; until: Date }): Promise<string[]> {
  const rows = await scope.tx
    .select({ tool: sql<string>`${schema.events.payload}->>'tool'`, n: sql<number>`count(*)::int` })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'agent.decided'),
        sql`${schema.events.payload}->>'skill' = 'watch'`,
        gte(schema.events.occurredAt, span.from),
        lt(schema.events.occurredAt, span.until),
      ),
    )
    .groupBy(sql`${schema.events.payload}->>'tool'`);
  const count = (tool: string) => rows.find((row) => row.tool === tool)?.n ?? 0;
  const done = [
    count('close_quiet_chat') &&
      `closed ${countPhrase(count('close_quiet_chat'), 'quiet chat', 'quiet chats')}`,
    count('clear_moot_hold') &&
      `cleared ${countPhrase(count('clear_moot_hold'), 'held card', 'held cards')} whose job had ended`,
  ].filter((part): part is string => !!part);
  return done.length ? [`The watch ${joinAnd(done)}.`] : [];
}

/**
 * Each working handyman's paperwork status and quality score as the team skill last kept them
 * (HAO-2038): whose paperwork is not clear, worst first with the papers, and how many are clear; then
 * every score that still stands, lowest first. Nothing before the skill has kept a status, and no
 * score line while no score stands.
 */
function teamLines(records: readonly KeptTeamRecord[], now: Date): string[] {
  const lines: string[] = [];
  const checked = records.flatMap((r) => (r.paperwork ? [{ name: r.name, ...r.paperwork }] : []));
  const unchecked = records.length - checked.length;
  if (checked.length) {
    const rank = (status: PaperworkState) => PAPERWORK_STATES.indexOf(status);
    const notClear = checked
      .filter((r) => r.status !== 'clear')
      .sort((a, b) => rank(b.status) - rank(a.status) || a.name.localeCompare(b.name))
      .map(
        (r) =>
          `${r.name} (${r.items
            .filter((one) => one.state !== 'clear')
            .map((one) => `${PAPERWORK_ITEM_WORDS[one.item]} ${one.state}`)
            .join(', ')})`,
      );
    const clear = checked.length - notClear.length;
    const said = notClear.length
      ? `Paperwork not clear: ${joinAnd(notClear)}.${clear ? ` ${countPhrase(clear, 'other is', 'others are')} clear.` : ''}`
      : `Paperwork clear for ${countPhrase(clear, 'handyman', 'handymen')}.`;
    lines.push(
      unchecked ? `${said} ${countPhrase(unchecked, 'handyman is', 'handymen are')} not checked yet.` : said,
    );
  }
  const scored = records
    .flatMap((r) =>
      r.quality && scoreStands(r.quality.scoredAt, now) ? [{ name: r.name, ...r.quality }] : [],
    )
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  if (scored.length) {
    const unscored = records.length - scored.length;
    const scores = joinAnd(
      scored.map((r) => `${r.name} ${r.score}${r.band === 'watch' ? ' (to watch)' : ''}`),
    );
    lines.push(
      `Quality scores: ${scores}.${unscored ? ` ${countPhrase(unscored, 'handyman has', 'handymen have')} no current score.` : ''}`,
    );
  }
  return lines;
}

const spamLines = (waiting: number): string[] =>
  waiting ? [`${countPhrase(waiting, 'sender', 'senders')} tagged as spam to check.`] : [];

function linesOf(input: {
  name: string;
  now: Date;
  needsYou: number;
  /** What each card that needs Ben is counted as, in the queue's order. */
  counted: readonly ExceptionKind[];
  overnight: DeskBriefView['overnight'];
  today: DeskBriefView['today'];
}): string[] {
  const date = LONG_DATE.format(input.now).replace(',', '');
  const greeting = input.name ? `Morning ${input.name}. ${date}.` : `Morning. ${date}.`;
  const counts = new Map<ExceptionKind, number>();
  const order: ExceptionKind[] = [];
  for (const kind of input.counted) {
    if (!counts.has(kind)) order.push(kind);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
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
  const homes = input.today.homeVisits
    ? ` ${countPhrase(input.today.homeVisits, 'home visit is', 'home visits are')} booked today.`
    : '';
  return [greeting, needs, overnight, `${today}${homes}`];
}

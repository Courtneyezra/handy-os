/**
 * The founder's week of allocation (HAO-876, Part 1): the approved measures of the days actually
 * worked in a week, each with the jobs counted so a number can be opened, and the strategy that stood at
 * the end of that week, because a week under one strategy is not comparable with a week under another.
 *
 * A day is worked when the handyman tapped arrived on it, read in London time. A job's payout is shared
 * equally over the days it was worked, so a multi-day job is paid once, never once for each day. A
 * handyman day counts toward a pay measure only when every job worked on it has a payout statement; a
 * measure with no such day is null, never an estimate. Drive is not
 * measured: only a permitted trip from one job to the next would be one.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, gte, inArray, isNotNull, lt, lte } from 'drizzle-orm';
import { readDayPlanSettings } from './settings';

const { bookings, events, extraWork, jobClaims, payments, payouts, settingVersions } = schema;
/** A lone visit this short or shorter is the small visit the plan's floor guards against: three hours. */
export const LONE_VISIT_MINUTES = 180;

const LONDON_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/London',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
/** The UK calendar date of an instant: a Monday that starts at 23:00 UTC in summer is still that Monday. */
export const londonDay = (at: Date): string => LONDON_DAY.format(at);
const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

export interface AllocationMeasure {
  key:
    | 'pay_per_handyman_day'
    | 'small_lone_visits'
    | 'drive_minutes'
    | 'days_to_first_date'
    | 'lowest_weekly_pay'
    | 'full_days'
    | 'nobody_could_take'
    | 'handed_back';
  label: string;
  value: number | null;
  unit: 'pence' | 'days' | 'jobs' | 'minutes';
  jobIds: string[];
  /** Why the value is null or partial, in the founder's words. */
  note: string | null;
}

export interface AllocationWeek {
  /** The strategy standing at the end of the week; as_built when none was ever saved. */
  strategy: string;
  /** The £200 aim a full day's pay is read against, in pence. */
  aimPence: number;
  measures: AllocationMeasure[];
  /** The week's jobs nobody could take, by sub-category and postcode district, from the durable record. */
  recruiting: Array<{ subCategory: string; area: string; jobs: number; jobIds: string[] }>;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const unique = (ids: string[]) => [...new Set(ids)];

async function strategyAt(scope: BusinessScope, end: Date): Promise<string> {
  const rows = await scope.tx
    .select({ value: settingVersions.value })
    .from(settingVersions)
    .where(
      and(
        eq(settingVersions.businessId, scope.businessId),
        eq(settingVersions.key, 'allocation.strategy'),
        lte(settingVersions.changedAt, end),
      ),
    )
    .orderBy(settingVersions.changedAt);
  const last = rows[rows.length - 1]?.value;
  return typeof last === 'string' ? last : 'as_built';
}

export async function allocationWeek(
  scope: BusinessScope,
  week: { start: Date; end: Date },
  _now: Date,
): Promise<AllocationWeek> {
  const strategy = await strategyAt(scope, week.end);
  const { dayAimPence } = await readDayPlanSettings(scope);
  const startDay = londonDay(week.start);
  const endDay = londonDay(week.end);
  const inWeek = (day: string) => day >= startDay && day < endDay;

  // Taps of the visits that began in or near the week; a job's earlier or later days share its pay.
  const taps = await scope.tx
    .select({
      jobId: events.jobId,
      actor: events.actor,
      step: events.payload,
      occurredAt: events.occurredAt,
      type: events.type,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'job.progress_reported'),
        isNotNull(events.jobId),
        lt(events.occurredAt, new Date(week.end.getTime() + 14 * 86_400_000)),
        gte(events.occurredAt, new Date(week.start.getTime() - 14 * 86_400_000)),
      ),
    );
  // The handset records the handyman in the actor, not in the event's party column.
  type Tap = { jobId: string; partyId: string; at: Date; day: string; step: string };
  const all: Tap[] = taps.flatMap((t) =>
    t.actor.startsWith('party:')
      ? [
          {
            jobId: t.jobId!,
            partyId: t.actor.slice('party:'.length),
            at: t.occurredAt,
            day: londonDay(t.occurredAt),
            step: (t.step as { step?: string }).step ?? '',
          },
        ]
      : [],
  );
  // One worked day: a handyman's arrival on a job on a date. The handset records one arrival for an
  // assignment, so the later days of a job he stayed on are its booked days between that arrival and
  // his completion tap.
  const arrivals = new Map<string, Tap>();
  for (const t of all)
    if (t.step === 'arrived') {
      const key = `${t.jobId}:${t.partyId}:${t.day}`;
      if (!arrivals.has(key) || t.at < arrivals.get(key)!.at) arrivals.set(key, t);
    }
  const firstArrivalOf = new Map<string, Tap>();
  for (const t of arrivals.values()) {
    const key = `${t.jobId}:${t.partyId}`;
    if (!firstArrivalOf.has(key) || t.at < firstArrivalOf.get(key)!.at) firstArrivalOf.set(key, t);
  }
  // The days each handyman was to work a job, to tell whether every one of them was observed: his
  // booked days and the later visits he accepted extra work for.
  const expectedDaysOf = new Map<string, Set<string>>();
  if (firstArrivalOf.size) {
    const jobsSeen = [...new Set([...firstArrivalOf.values()].map((t) => t.jobId))];
    const booked = await scope.tx
      .select({ jobId: bookings.jobId, partyId: bookings.contractorPartyId, days: bookings.days })
      .from(bookings)
      .where(
        and(
          eq(bookings.businessId, scope.businessId),
          eq(bookings.status, 'confirmed'),
          inArray(bookings.jobId, jobsSeen),
        ),
      );
    const later = await scope.tx
      .select({ jobId: extraWork.jobId, days: extraWork.visitDays })
      .from(extraWork)
      .where(
        and(
          eq(extraWork.businessId, scope.businessId),
          eq(extraWork.status, 'accepted'),
          inArray(extraWork.jobId, jobsSeen),
        ),
      );
    const planned = booked.map((b) => ({ ...b, days: [...b.days] }));
    for (const visit of later)
      for (const b of booked.filter((x) => x.jobId === visit.jobId))
        planned.push({ jobId: b.jobId, partyId: b.partyId, days: visit.days ?? [] });
    for (const b of planned) {
      const first = firstArrivalOf.get(`${b.jobId}:${b.partyId}`);
      if (!first) continue;
      const payee = `${b.jobId}:${b.partyId}`;
      const expected = expectedDaysOf.get(payee) ?? new Set<string>();
      for (const day of b.days) expected.add(day);
      expectedDaysOf.set(payee, expected);
      const done = all.find(
        (t) =>
          t.step === 'complete' &&
          t.jobId === b.jobId &&
          t.partyId === b.partyId &&
          t.at >= first.at &&
          b.days.includes(t.day),
      );
      // Only the day he tapped complete is observed work after the one arrival; the days between are
      // not evidence he attended, so they are left out rather than invented.
      if (!done) continue;
      for (const day of b.days) {
        if (day <= first.day || day !== done.day) continue;
        const key = `${b.jobId}:${b.partyId}:${day}`;
        if (!arrivals.has(key)) arrivals.set(key, { ...first, day, at: done.at });
      }
    }
  }
  const workedDaysOf = new Map<string, string[]>();
  for (const [key] of arrivals) {
    const [jobId, partyId, day] = key.split(':') as [string, string, string];
    workedDaysOf.set(jobId, [...(workedDaysOf.get(jobId) ?? []), day]);
    const payee = `${jobId}:${partyId}`;
    workedDaysOf.set(payee, [...(workedDaysOf.get(payee) ?? []), day]);
  }
  const jobIds = [...new Set([...arrivals.values()].filter((t) => inWeek(t.day)).map((t) => t.jobId))];
  const minutesOf = new Map<string, number>();
  // A job can pay more than one handyman: keyed by job and payee.
  const statementOf = new Map<string, number>();
  const firstPaid = new Map<string, Date>();
  if (jobIds.length) {
    const rows = await scope.tx
      .select({ jobId: bookings.jobId, minutes: bookings.minutes })
      .from(bookings)
      .where(
        and(
          eq(bookings.businessId, scope.businessId),
          eq(bookings.status, 'confirmed'),
          inArray(bookings.jobId, jobIds),
        ),
      );
    for (const r of rows) minutesOf.set(r.jobId, (minutesOf.get(r.jobId) ?? 0) + r.minutes);
    const paid = await scope.tx
      .select({ jobId: payouts.jobId, partyId: payouts.contractorPartyId, netPence: payouts.netPence })
      .from(payouts)
      .where(and(eq(payouts.businessId, scope.businessId), inArray(payouts.jobId, jobIds)));
    for (const s of paid)
      if (s.jobId && s.netPence !== null) {
        const key = `${s.jobId}:${s.partyId}`;
        statementOf.set(key, (statementOf.get(key) ?? 0) + s.netPence);
      }
    const received = await scope.tx
      .select({ jobId: payments.jobId, receivedAt: payments.receivedAt })
      .from(payments)
      .where(and(eq(payments.businessId, scope.businessId), inArray(payments.jobId, jobIds)));
    for (const p of received)
      if (!firstPaid.has(p.jobId) || p.receivedAt < firstPaid.get(p.jobId)!)
        firstPaid.set(p.jobId, p.receivedAt);
  }

  // A handyman day: one handyman on one date with every job he arrived at. A job's payout is spread
  // equally over the dates it was worked, whoever the statement is for must be the one who worked it.
  const dayRows = new Map<string, { partyId: string; jobIds: string[] }>();
  for (const t of arrivals.values()) {
    const day = t.day;
    if (!inWeek(day)) continue;
    const key = `${t.partyId}:${day}`;
    const row = dayRows.get(key) ?? { partyId: t.partyId, jobIds: [] };
    row.jobIds.push(t.jobId);
    dayRows.set(key, row);
  }
  const days = [...dayRows.values()].map((d) => {
    const share = (jobId: string) => {
      const statement = statementOf.get(`${jobId}:${d.partyId}`);
      if (statement === undefined) return null;
      const worked = workedDaysOf.get(`${jobId}:${d.partyId}`)?.length || 1;
      // A booked day with no arrival or completion tap is not known to be worked or not: the payout
      // cannot be shared out over the days seen, so the day has no measured pay.
      const seen = new Set(workedDaysOf.get(`${jobId}:${d.partyId}`));
      if ([...(expectedDaysOf.get(`${jobId}:${d.partyId}`) ?? [])].some((day) => !seen.has(day))) return null;
      return statement / worked;
    };
    const shares = d.jobIds.map(share);
    return {
      ...d,
      measured: shares.every((n) => n !== null),
      pay: Math.round(shares.reduce<number>((sum, n) => sum + (n ?? 0), 0)),
    };
  });
  const measuredDays = days.filter((d) => d.measured);
  const unmeasured = days.length - measuredDays.length;
  const partial = unmeasured
    ? `${unmeasured} of ${days.length} days have no measured pay (no payout statement yet, or a booked day with no recorded attendance).`
    : null;

  const lone = days.filter(
    (d) => d.jobIds.length === 1 && (minutesOf.get(d.jobIds[0]!) ?? Infinity) <= LONE_VISIT_MINUTES,
  );
  const full = measuredDays.filter((d) => d.pay >= dayAimPence);

  // Payment to the first visit, on UK dates, for jobs first visited in the week.
  const visits = jobIds.filter((jobId) => {
    const first = [...(workedDaysOf.get(jobId) ?? [])].sort()[0];
    // A payment taken after the visit is no lead time to the visit.
    const arrival = [...arrivals.values()]
      .filter((t) => t.jobId === jobId && t.day === first)
      .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
    return first && inWeek(first) && firstPaid.has(jobId) && !!arrival && firstPaid.get(jobId)! <= arrival.at;
  });
  const lag = visits.map((jobId) =>
    daysBetween(londonDay(firstPaid.get(jobId)!), [...workedDaysOf.get(jobId)!].sort()[0]!),
  );

  const weekly = new Map<string, number>();
  // A handyman with a day still unpaid is not ranked: his partial pay would read as the team's lowest.
  const incomplete = new Set(days.filter((d) => !d.measured).map((d) => d.partyId));
  for (const d of measuredDays)
    if (!incomplete.has(d.partyId)) weekly.set(d.partyId, (weekly.get(d.partyId) ?? 0) + d.pay);
  const lowest = weekly.size ? Math.min(...weekly.values()) : null;
  const lowestParty = lowest === null ? null : [...weekly].find(([, pay]) => pay === lowest)![0];

  const stuckRows = await scope.tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote.nobody_could_take'),
        gte(events.occurredAt, week.start),
        lt(events.occurredAt, week.end),
      ),
    );
  const stuck = stuckRows.map((r) => r.payload as { jobId: string; subCategories: string[]; area: string });
  const recruitingMap = new Map<
    string,
    { subCategory: string; area: string; jobs: number; jobIds: string[] }
  >();
  for (const e of stuck)
    for (const subCategory of e.subCategories) {
      const key = `${subCategory}\u0000${e.area}`;
      const row = recruitingMap.get(key) ?? { subCategory, area: e.area, jobs: 0, jobIds: [] };
      if (!row.jobIds.includes(e.jobId)) {
        row.jobs += 1;
        row.jobIds.push(e.jobId);
      }
      recruitingMap.set(key, row);
    }
  const stuckIds = unique(stuck.map((e) => e.jobId));

  const handedBack = await scope.tx
    .select({ jobId: jobClaims.jobId })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        isNotNull(jobClaims.droppedAt),
        gte(jobClaims.droppedAt, week.start),
        lt(jobClaims.droppedAt, week.end),
      ),
    );
  const handedIds = unique(handedBack.map((c) => c.jobId));
  return {
    strategy,
    aimPence: dayAimPence,
    recruiting: [...recruitingMap.values()].sort(
      (a, b) => b.jobs - a.jobs || a.subCategory.localeCompare(b.subCategory) || a.area.localeCompare(b.area),
    ),
    measures: [
      {
        key: 'pay_per_handyman_day',
        label: 'Pay per handyman day, against the aim',
        value: measuredDays.length
          ? Math.round(measuredDays.reduce((sum, d) => sum + d.pay, 0) / measuredDays.length)
          : null,
        unit: 'pence',
        jobIds: unique(measuredDays.flatMap((d) => d.jobIds)),
        note: measuredDays.length ? partial : (partial ?? 'No handyman day worked this week.'),
      },
      {
        key: 'full_days',
        label: 'Handyman days paid at the aim or more',
        value: measuredDays.length ? full.length : null,
        unit: 'days',
        jobIds: unique(full.flatMap((d) => d.jobIds)),
        note: partial,
      },
      {
        key: 'small_lone_visits',
        label: 'Small visits that were a handyman’s only job of the day',
        value: lone.length,
        unit: 'jobs',
        jobIds: unique(lone.flatMap((d) => d.jobIds)),
        note: null,
      },
      {
        key: 'drive_minutes',
        label: 'Drive minutes per visit',
        value: null,
        unit: 'minutes',
        jobIds: [],
        note: 'Not measured: a permitted trip from one job to the next is not recorded yet, and a first commute is not a drive between jobs.',
      },
      {
        key: 'days_to_first_date',
        label: 'Days from payment to the visit',
        value: lag.length ? round1(lag.reduce((a, b) => a + b, 0) / lag.length) : null,
        unit: 'days',
        jobIds: visits,
        note: visits.length
          ? null
          : 'No payment on record before the first visit of a job first visited this week.',
      },
      {
        key: 'lowest_weekly_pay',
        label: 'Lowest weekly pay of a handyman who worked',
        value: lowest,
        unit: 'pence',
        jobIds: lowestParty
          ? unique(measuredDays.filter((d) => d.partyId === lowestParty).flatMap((d) => d.jobIds))
          : [],
        note: partial,
      },
      {
        key: 'nobody_could_take',
        label: 'Jobs nobody could take this week',
        value: stuckIds.length,
        unit: 'jobs',
        jobIds: stuckIds,
        note: null,
      },
      {
        key: 'handed_back',
        label: 'Jobs handed back',
        value: handedIds.length,
        unit: 'jobs',
        jobIds: handedIds,
        note: null,
      },
    ],
  };
}
